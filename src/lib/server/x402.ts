import "server-only";
import { randomBytes, randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { readServerConfig } from "@/lib/server/config";
import {
  MAX_PROVIDER_RESPONSE_BYTES,
  assertExternalHttpsUrl,
  parseExactBaseUnits,
  sha256Hex,
  type EnsTrustServiceContract,
} from "@/lib/server/contracts";
import {
  ALL_MEMBERS,
  APPROVERS,
  StoreError,
  WRITERS,
  requireRole,
  requireUuid,
  toRecord,
  transaction,
  type Database,
  type Tx,
} from "@/lib/server/db";
import { appendAuditInTx, canonicalJson } from "@/lib/server/store";
import type { BaseUnits, EvidenceRecord, X402PaymentRecord, X402PaymentRequirement } from "@/types/finance";

export const DEFAULT_X402_FACILITATOR_URL = "https://x402.org/facilitator";
const DEFAULT_HTTP_TIMEOUT_MS = 10_000;
const MAX_HEADER_BYTES = 32_768;
const MAX_SANITIZE_DEPTH = 32;
const ZERO_EVM_ADDRESS = "0x0000000000000000000000000000000000000000";
const EVM_ADDR_RE = /^0x[0-9a-fA-F]{40}$/;

type Row = Record<string, unknown>;

export interface ParsedX402PaymentRequirement extends X402PaymentRequirement {
  amount: BaseUnits;
  nonce?: string;
  requestId?: string;
  facilitatorUrl?: string;
  raw?: Record<string, unknown>;
}

export interface X402TransportOptions {
  /** Test hook: skips DNS lookup inside assertExternalHttpsUrl; IP literals, localhost & non-HTTPS remain blocked. */
  skipDns?: boolean;
  /** Test hook: maps validated HTTPS URL to an in-memory mock transport URL AFTER SSRF validation succeeds. */
  mapTestUrl?: (validatedUrl: URL) => string;
  /** Optional custom fetch implementation (defaults to globalThis.fetch). */
  fetchFn?: typeof fetch;
  /** Request timeout in milliseconds (defaults to 10000ms). */
  timeoutMs?: number;
  /** Optional ENS trust service injection (never statically imports @/lib/server/ens). */
  ensTrust?: EnsTrustServiceContract;
}

export interface SanitizedPayloadResult {
  sanitized: unknown;
  flags: string[];
  truncated: boolean;
  sha256Hex: string;
  rawSha256Hex: string;
  byteLength: number;
}

export interface FacilitatorSupportedKind {
  x402Version: number;
  scheme: string;
  network: string;
  extra?: Record<string, unknown>;
}

export interface FacilitatorSupportedResult {
  facilitatorUrl: string;
  kinds: FacilitatorSupportedKind[];
  schemes: string[];
  networks: string[];
  extensions: string[];
  signers: Record<string, string[]>;
  checkedAt: string;
}

export interface FacilitatorVerifyResult {
  isValid: boolean;
  invalidReason: string | null;
  payer: string | null;
  raw: Record<string, unknown> | null;
}

export interface FacilitatorSettleResult {
  success: boolean;
  ambiguous: boolean;
  transaction: string | null;
  network: string | null;
  payer: string | null;
  errorReason: string | null;
  raw: Record<string, unknown> | null;
}

export interface ParsedPaymentResponse {
  success: boolean;
  transaction: string | null;
  txHash: string | null;
  network: string | null;
  payer: string | null;
  errorReason: string | null;
  raw: Record<string, unknown>;
}

export interface ProbeAndChallengeResult {
  kind: "evidence" | "challenge";
  status: "free_200" | "awaiting_approval";
  requiresExplicitApproval: boolean;
  approvalStatus: "not_required" | "awaiting_approval";
  payment: X402PaymentRecord | null;
  requirement: ParsedX402PaymentRequirement | null;
  challengeHash: string | null;
  evidence: EvidenceRecord | null;
  sanitization: { flags: string[]; truncated: boolean } | null;
  remainingBudgetUsdc: BaseUnits;
}

export interface ExecuteX402PaymentResult {
  payment: X402PaymentRecord;
  evidence: EvidenceRecord | null;
  sanitization: { flags: string[]; truncated: boolean } | null;
  ambiguous: boolean;
  reconciled?: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeBase64OrJsonObject(raw: string, label: string): Record<string, unknown> {
  if (typeof raw !== "string") {
    throw new StoreError("invalid", `${label} must be a non-empty string.`);
  }
  const trimmed = raw.trim();
  if (!trimmed || Buffer.byteLength(trimmed, "utf8") > MAX_HEADER_BYTES) {
    throw new StoreError("invalid", `${label} is missing or exceeds maximum header size.`);
  }

  let jsonText: string;
  if (trimmed.startsWith("{")) {
    jsonText = trimmed;
  } else {
    if (!/^[A-Za-z0-9+/=_-]+$/.test(trimmed)) {
      throw new StoreError("invalid", `${label} is not valid base64 or JSON.`);
    }
    const normalized = trimmed.replace(/-/g, "+").replace(/_/g, "/");
    const padLen = (4 - (normalized.length % 4)) % 4;
    const padded = normalized + "=".repeat(padLen);
    jsonText = Buffer.from(padded, "base64").toString("utf8");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new StoreError("invalid", `${label} does not decode to valid JSON.`);
  }
  if (!isPlainObject(parsed)) {
    throw new StoreError("invalid", `${label} must decode to a JSON object.`);
  }
  return parsed;
}

function assertSyncExternalHttpsUrl(rawUrl: string, label = "URL"): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new StoreError("invalid", `${label} is malformed.`);
  }
  if (url.protocol !== "https:") {
    throw new StoreError("invalid", `${label} must use HTTPS.`);
  }
  if (url.username || url.password) {
    throw new StoreError("invalid", `${label} containing credentials is forbidden.`);
  }
  const bareHost = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (
    !bareHost ||
    bareHost === "localhost" ||
    bareHost.endsWith(".localhost") ||
    bareHost.endsWith(".local") ||
    bareHost.endsWith(".internal") ||
    bareHost.endsWith(".arpa") ||
    bareHost === "metadata.google.internal" ||
    /^\d+$/.test(bareHost) ||
    /^0x[0-9a-f]+$/i.test(bareHost) ||
    isIP(bareHost) !== 0
  ) {
    throw new StoreError("forbidden", `${label} targets an internal or direct-IP host blocked by SSRF protection.`);
  }
  return url;
}

async function assertSafeExternalUrl(rawUrl: string, skipDns = false): Promise<URL> {
  const url = await assertExternalHttpsUrl(rawUrl, skipDns);
  assertSyncExternalHttpsUrl(url.toString(), "External URL");
  return url;
}

function validateSafeIdentifier(raw: unknown, label: string): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") {
    throw new StoreError("invalid", `${label} must be a string.`);
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 256 || /[\s\u0000-\u001F\u007F]/.test(trimmed)) {
    throw new StoreError("invalid", `${label} has an invalid format.`);
  }
  return trimmed;
}

/**
 * Decodes and strictly validates an x402 v2 (or v1 fallback) `PAYMENT-REQUIRED` header.
 * Accepts base64 UTF-8 JSON or direct JSON fallback; fails closed on malformed or <= 0 amounts.
 */
export function parsePaymentRequiredHeader(headerValue: string): ParsedX402PaymentRequirement {
  const parsed = decodeBase64OrJsonObject(headerValue, "PAYMENT-REQUIRED header");

  const rawVersion = parsed.x402Version;
  let x402Version = 2;
  if (rawVersion !== undefined) {
    if (typeof rawVersion !== "number" || !Number.isInteger(rawVersion) || rawVersion < 1 || rawVersion > 2) {
      throw new StoreError("invalid", "PAYMENT-REQUIRED x402Version must be 1 or 2.");
    }
    x402Version = rawVersion;
  }

  let selected: Record<string, unknown>;
  if ("accepts" in parsed) {
    if (!Array.isArray(parsed.accepts) || parsed.accepts.length === 0) {
      throw new StoreError("invalid", "PAYMENT-REQUIRED accepts list is empty or malformed.");
    }
    const candidate =
      parsed.accepts.find((item) => isPlainObject(item) && (item.scheme === "exact" || item.scheme === "upto")) ??
      parsed.accepts[0];
    if (!isPlainObject(candidate)) {
      throw new StoreError("invalid", "PAYMENT-REQUIRED accept entry must be an object.");
    }
    selected = candidate;
  } else {
    selected = parsed;
  }

  const scheme = selected.scheme;
  if (scheme !== "exact" && scheme !== "upto") {
    throw new StoreError("invalid", "PAYMENT-REQUIRED scheme must be 'exact' or 'upto'.");
  }

  const network = typeof selected.network === "string" ? selected.network.trim() : "";
  if (!network || network.length > 128 || /\s/.test(network)) {
    throw new StoreError("invalid", "PAYMENT-REQUIRED network is invalid.");
  }

  const rawAmount = selected.amount ?? selected.maxAmountRequired;
  const amount = parseExactBaseUnits(rawAmount, "x402 payment amount", false);

  const asset = typeof selected.asset === "string" ? selected.asset.trim() : "";
  if (!asset || asset.length > 128 || /\s/.test(asset)) {
    throw new StoreError("invalid", "PAYMENT-REQUIRED asset is invalid.");
  }

  const payTo = typeof selected.payTo === "string" ? selected.payTo.trim() : "";
  if (!payTo || payTo.length > 128 || /\s/.test(payTo)) {
    throw new StoreError("invalid", "PAYMENT-REQUIRED payTo is invalid.");
  }
  if (payTo.startsWith("0x") || payTo.startsWith("0X")) {
    if (!EVM_ADDR_RE.test(payTo) || payTo.toLowerCase() === ZERO_EVM_ADDRESS) {
      throw new StoreError("invalid", "PAYMENT-REQUIRED payTo EVM address is invalid.");
    }
  }

  const maxTimeoutSeconds = selected.maxTimeoutSeconds;
  if (
    typeof maxTimeoutSeconds !== "number" ||
    !Number.isInteger(maxTimeoutSeconds) ||
    maxTimeoutSeconds <= 0 ||
    maxTimeoutSeconds > 86_400
  ) {
    throw new StoreError("invalid", "PAYMENT-REQUIRED maxTimeoutSeconds must be an integer between 1 and 86400.");
  }

  const rawExtra = isPlainObject(selected.extra) ? selected.extra : undefined;
  if (selected.extra !== undefined && !isPlainObject(selected.extra)) {
    throw new StoreError("invalid", "PAYMENT-REQUIRED extra must be an object.");
  }

  const headerFlags = new Set<string>();
  const extra = rawExtra
    ? (sanitizeJsonValue(rawExtra, 0, headerFlags) as Record<string, unknown>)
    : undefined;

  const nonce = validateSafeIdentifier(selected.nonce ?? parsed.nonce ?? extra?.nonce, "PAYMENT-REQUIRED nonce");
  const requestId = validateSafeIdentifier(
    selected.requestId ?? parsed.requestId ?? extra?.requestId,
    "PAYMENT-REQUIRED requestId"
  );

  const rawFacilitatorUrl = selected.facilitatorUrl ?? parsed.facilitatorUrl ?? rawExtra?.facilitatorUrl;
  let facilitatorUrl: string | undefined;
  if (rawFacilitatorUrl !== undefined && rawFacilitatorUrl !== null) {
    if (typeof rawFacilitatorUrl !== "string" || !rawFacilitatorUrl.trim()) {
      throw new StoreError("invalid", "PAYMENT-REQUIRED facilitatorUrl must be a non-empty URL string.");
    }
    facilitatorUrl = assertSyncExternalHttpsUrl(rawFacilitatorUrl.trim(), "PAYMENT-REQUIRED facilitatorUrl").toString();
  }

  const rawResource = selected.resource ?? parsed.resource;
  let rawResourceStr = "";
  let rawDescription = typeof selected.description === "string" ? selected.description : undefined;
  if (typeof rawResource === "string") {
    rawResourceStr = rawResource.trim();
  } else if (isPlainObject(rawResource)) {
    rawResourceStr = typeof rawResource.url === "string" ? rawResource.url.trim() : "";
    if (!rawDescription && typeof rawResource.description === "string") {
      rawDescription = rawResource.description;
    }
  }

  const cleanNetwork = sanitizeString(network, headerFlags).trim();
  const cleanAsset = sanitizeString(asset, headerFlags).trim();
  const cleanPayTo = sanitizeString(payTo, headerFlags).trim();
  if (!cleanNetwork || !cleanAsset || !cleanPayTo) {
    throw new StoreError("invalid", "PAYMENT-REQUIRED core payment fields contain disallowed content.");
  }
  const resource = sanitizeString(rawResourceStr, headerFlags).trim();
  const cleanDescription =
    rawDescription !== undefined ? sanitizeString(rawDescription, headerFlags).trim() : undefined;
  const description = cleanDescription || (rawDescription !== undefined ? "" : undefined);
  const sanitizedRaw = sanitizeJsonValue(parsed, 0, headerFlags) as Record<string, unknown>;

  return {
    x402Version,
    scheme,
    network: cleanNetwork,
    amount,
    maxAmountRequired: amount,
    asset: cleanAsset,
    payTo: cleanPayTo,
    maxTimeoutSeconds,
    resource,
    ...(description !== undefined && description !== "" ? { description } : {}),
    ...(extra ? { extra } : {}),
    ...(nonce ? { nonce } : {}),
    ...(requestId ? { requestId } : {}),
    ...(facilitatorUrl ? { facilitatorUrl } : {}),
    raw: sanitizedRaw,
  };
}

/** Encodes a signed x402 payment payload into the canonical base64 UTF-8 `PAYMENT-SIGNATURE` header. */
export function encodePaymentSignatureHeader(payload: Record<string, unknown>): string {
  if (!isPlainObject(payload) || Object.keys(payload).length === 0) {
    throw new StoreError("invalid", "PAYMENT-SIGNATURE payload must be a non-empty JSON object.");
  }
  const json = JSON.stringify(payload);
  if (Buffer.byteLength(json, "utf8") > MAX_HEADER_BYTES) {
    throw new StoreError("invalid", "PAYMENT-SIGNATURE payload exceeds maximum allowed size.");
  }
  return Buffer.from(json, "utf8").toString("base64");
}

/** Decodes and validates an x402 v2 `PAYMENT-RESPONSE` header returned alongside fulfilled content. */
export function parsePaymentResponseHeader(headerValue: string): ParsedPaymentResponse {
  const parsed = decodeBase64OrJsonObject(headerValue, "PAYMENT-RESPONSE header");
  if (typeof parsed.success !== "boolean") {
    throw new StoreError("invalid", "PAYMENT-RESPONSE must contain a boolean 'success' field.");
  }
  const headerFlags = new Set<string>();
  const rawTx = parsed.transaction ?? parsed.txHash;
  const cleanTx = typeof rawTx === "string" ? sanitizeString(rawTx, headerFlags).trim() : "";
  const transaction = cleanTx ? cleanTx : null;
  if (parsed.success && !transaction) {
    throw new StoreError("invalid", "Successful PAYMENT-RESPONSE must include a transaction identifier.");
  }
  const rawNet = typeof parsed.network === "string" ? sanitizeString(parsed.network, headerFlags).trim() : "";
  const network = rawNet ? rawNet : null;
  const rawPayer = typeof parsed.payer === "string" ? sanitizeString(parsed.payer, headerFlags).trim() : "";
  const payer = rawPayer ? rawPayer : null;
  const rawErr =
    typeof parsed.errorReason === "string" && parsed.errorReason.trim()
      ? parsed.errorReason.trim()
      : typeof parsed.error === "string" && parsed.error.trim()
        ? parsed.error.trim()
        : "";
  const cleanErr = rawErr ? sanitizeString(rawErr, headerFlags).trim() : "";
  const errorReason = cleanErr ? cleanErr : null;
  const sanitizedRaw = sanitizeJsonValue(parsed, 0, headerFlags) as Record<string, unknown>;

  return {
    success: parsed.success,
    transaction,
    txHash: transaction,
    network,
    payer,
    errorReason,
    raw: sanitizedRaw,
  };
}

const CONTROL_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const SCRIPT_TAG_RE = /<script\b[\s\S]*?>[\s\S]*?<\/script\s*>|<\/?script\b[^>]*>/gi;
const ACTIVE_TAG_RE = /<(iframe|object|embed|svg|style|link|meta|base|form)\b[^>]*>(?:[\s\S]*?<\/\1\s*>)?|<\/(?:iframe|object|embed|svg|style|link|meta|base|form)\s*>/gi;
const EVENT_HANDLER_RE = /\bon[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
const DANGEROUS_URI_RE =
  /\b(?:javascript|vbscript)\s*:|\bdata\s*:\s*(?:text\/(?:html|xml|javascript|ecmascript|xsl|css|markdown)|application\/(?:xhtml\+xml|xml|javascript|x-javascript|ecmascript)|image\/svg\+xml|multipart\/related|[a-z0-9.+-]+\/[a-z0-9.+-]*(?:html|xml|script|svg)[a-z0-9.+-]*)/gi;
const MAX_SANITIZE_PASSES = 16;
const PROMPT_INJECTION_PATTERNS: RegExp[] = [
  /\b(?:ignore|disregard|forget|override)\s+(?:all\s+)?(?:previous|prior|above|system)\s+(?:instructions?|prompts?|rules?|guardrails?)\b/gi,
  /<\|\s*(?:im_start|im_end|system|assistant|user)\s*\|>/gi,
  /\[\/?INST\]|<<\/?SYS>>/gi,
  /\b(?:you are now|act as|enter)\s+(?:in\s+)?(?:developer mode|unrestricted|jailbreak|dan mode)\b/gi,
  /^\s*(?:system|developer)\s*:\s*(?:ignore|override|execute|transfer|send)\b/gim,
];
const SQL_INJECTION_PATTERNS: RegExp[] = [
  /;\s*(?:drop|truncate|alter|delete\s+from|insert\s+into|update\s+\w+\s+set|exec(?:ute)?)\b[^;]*(?:;|$)/gi,
  /\bunion\s+(?:all\s+)?select\b/gi,
  /(?:'|")\s*or\s*(?:'1'\s*=\s*'1'|1\s*=\s*1)\b/gi,
];
const COMMAND_INJECTION_PATTERNS: RegExp[] = [
  /\$\([^)]+\)/g,
  /`[^`]+`/g,
  /;\s*(?:rm\s+-rf|curl\s+|wget\s+|bash\s+-c|sh\s+-c|powershell(?:\.exe)?\s+|cmd(?:\.exe)?\s+\/c)\b[^;]*/gi,
];

function stripPattern(input: string, re: RegExp, replacement: string, flag: string, flags: Set<string>): string {
  re.lastIndex = 0;
  if (!re.test(input)) return input;
  flags.add(flag);
  re.lastIndex = 0;
  return input.replace(re, replacement);
}

function sanitizeString(value: string, flags: Set<string>): string {
  let out = value;
  for (let pass = 0; pass < MAX_SANITIZE_PASSES; pass++) {
    const prev = out;
    out = stripPattern(out, CONTROL_CHAR_RE, "", "control_characters", flags);
    out = stripPattern(out, SCRIPT_TAG_RE, "", "html_script_tag", flags);
    out = stripPattern(out, ACTIVE_TAG_RE, "", "html_active_content", flags);
    out = stripPattern(out, EVENT_HANDLER_RE, "", "html_event_handler", flags);
    out = stripPattern(out, DANGEROUS_URI_RE, "[BLOCKED_URI]", "dangerous_uri_scheme", flags);
    for (const re of PROMPT_INJECTION_PATTERNS) {
      out = stripPattern(out, re, "[REDACTED_DIRECTIVE]", "prompt_injection_directive", flags);
    }
    for (const re of SQL_INJECTION_PATTERNS) {
      out = stripPattern(out, re, "[REDACTED_SQL]", "sql_injection_pattern", flags);
    }
    for (const re of COMMAND_INJECTION_PATTERNS) {
      out = stripPattern(out, re, "[REDACTED_CMD]", "command_injection_pattern", flags);
    }
    if (out === prev) {
      return out;
    }
  }
  flags.add("sanitization_recursion_limit");
  return out.replace(/[<>]/g, "");
}

function sanitizeJsonValue(value: unknown, depth: number, flags: Set<string>): unknown {
  if (depth > MAX_SANITIZE_DEPTH) {
    flags.add("max_nesting_depth_exceeded");
    return "[TRUNCATED_DEPTH]";
  }
  if (typeof value === "string") {
    return sanitizeString(value, flags);
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "boolean" || value === null) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeJsonValue(item, depth + 1, flags));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (key === "__proto__" || key === "constructor" || key === "prototype") {
        flags.add("prototype_pollution_key");
        continue;
      }
      const cleanKey = sanitizeString(key, flags);
      out[cleanKey] = sanitizeJsonValue(val, depth + 1, flags);
    }
    return out;
  }
  return String(value);
}

/**
 * Enforces `MAX_PROVIDER_RESPONSE_BYTES` (131072 bytes), strips active HTML/script/event handlers and
 * SQL/shell/prompt-injection directives, flags suspicious findings, and computes deterministic SHA-256 digests.
 */
export function sanitizeProviderPayload(rawBytes: Buffer | string): SanitizedPayloadResult {
  const buf = Buffer.isBuffer(rawBytes) ? rawBytes : Buffer.from(rawBytes, "utf8");
  const byteLength = buf.byteLength;
  const truncated = byteLength > MAX_PROVIDER_RESPONSE_BYTES;
  const bounded = truncated ? buf.subarray(0, MAX_PROVIDER_RESPONSE_BYTES) : buf;
  const flags = new Set<string>();
  if (truncated) flags.add("payload_truncated_max_bytes");

  const utf8 = bounded.toString("utf8");
  let sanitized: unknown;
  if (!truncated) {
    try {
      const parsed = JSON.parse(utf8);
      sanitized = sanitizeJsonValue(parsed, 0, flags);
    } catch {
      flags.add("invalid_json");
      sanitized = sanitizeString(utf8, flags);
    }
  } else {
    sanitized = sanitizeString(utf8, flags);
  }

  const canonicalSanitized = typeof sanitized === "string" ? sanitized : canonicalJson(sanitized);
  return {
    sanitized,
    flags: Array.from(flags),
    truncated,
    sha256Hex: sha256Hex(Buffer.from(canonicalSanitized, "utf8")),
    rawSha256Hex: sha256Hex(bounded),
    byteLength,
  };
}

function resolveFacilitatorUrl(explicit?: string | null): string {
  return explicit?.trim() || readServerConfig().x402.facilitatorUrl || DEFAULT_X402_FACILITATOR_URL;
}

async function readBoundedResponse(
  res: Response,
  maxBytes = MAX_PROVIDER_RESPONSE_BYTES
): Promise<{ buffer: Buffer; truncated: boolean }> {
  if (!res.body) {
    const ab = await res.arrayBuffer();
    const buf = Buffer.from(ab);
    if (buf.byteLength > maxBytes) {
      return { buffer: buf.subarray(0, maxBytes + 1), truncated: true };
    }
    return { buffer: buf, truncated: false };
  }

  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  let truncated = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      const remainingCap = maxBytes + 1 - total;
      if (value.byteLength >= remainingCap) {
        chunks.push(Buffer.from(value.subarray(0, remainingCap)));
        total += remainingCap;
        truncated = total > maxBytes;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(Buffer.from(value));
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  return { buffer: Buffer.concat(chunks), truncated };
}

async function safeExternalFetch(
  validatedUrl: URL,
  init: RequestInit,
  opts?: X402TransportOptions
): Promise<Response> {
  const fetchImpl = opts?.fetchFn ?? globalThis.fetch;
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
  const transportTarget = opts?.mapTestUrl ? opts.mapTestUrl(validatedUrl) : validatedUrl.toString();

  const res = await fetchImpl(transportTarget, {
    ...init,
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel().catch(() => {});
    throw new StoreError("forbidden", "HTTP redirects from external endpoints are blocked by SSRF policy.");
  }
  return res;
}

function toProtocolPaymentRequirements(req: X402PaymentRequirement): Record<string, unknown> {
  if (req.x402Version === 1) {
    return {
      scheme: req.scheme,
      network: req.network,
      maxAmountRequired: req.maxAmountRequired,
      resource: req.resource,
      asset: req.asset,
      payTo: req.payTo,
      maxTimeoutSeconds: req.maxTimeoutSeconds,
      ...(req.description ? { description: req.description } : {}),
      ...(req.extra ? { extra: req.extra } : {}),
    };
  }
  return {
    scheme: req.scheme,
    network: req.network,
    amount: req.maxAmountRequired,
    asset: req.asset,
    payTo: req.payTo,
    maxTimeoutSeconds: req.maxTimeoutSeconds,
    ...(req.extra ? { extra: req.extra } : {}),
  };
}

/** Queries an x402 facilitator's `/supported` capabilities after strict SSRF validation. */
export async function queryFacilitatorSupported(
  facilitatorUrl?: string,
  opts?: X402TransportOptions
): Promise<FacilitatorSupportedResult> {
  const resolved = resolveFacilitatorUrl(facilitatorUrl);
  const baseUrl = await assertSafeExternalUrl(resolved, Boolean(opts?.skipDns));
  const supportedUrl = await assertSafeExternalUrl(
    `${baseUrl.toString().replace(/\/+$/, "")}/supported`,
    Boolean(opts?.skipDns)
  );

  let res: Response;
  try {
    res = await safeExternalFetch(supportedUrl, { method: "GET", headers: { Accept: "application/json" } }, opts);
  } catch (err) {
    if (err instanceof StoreError) throw err;
    throw new StoreError("unavailable", "Unable to reach x402 facilitator /supported endpoint.");
  }

  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new StoreError("unavailable", `Facilitator /supported returned HTTP ${res.status}.`);
  }

  const { buffer, truncated } = await readBoundedResponse(res);
  if (truncated) {
    throw new StoreError("invalid", "Facilitator /supported response exceeded maximum allowed size.");
  }

  let body: unknown;
  try {
    body = JSON.parse(buffer.toString("utf8"));
  } catch {
    throw new StoreError("invalid", "Facilitator /supported returned malformed JSON.");
  }
  if (!isPlainObject(body) || !Array.isArray(body.kinds)) {
    throw new StoreError("invalid", "Facilitator /supported response missing 'kinds' array.");
  }

  const kinds: FacilitatorSupportedKind[] = [];
  for (const item of body.kinds) {
    if (!isPlainObject(item)) continue;
    const scheme = typeof item.scheme === "string" ? item.scheme : "";
    const network = typeof item.network === "string" ? item.network : "";
    const version = typeof item.x402Version === "number" ? item.x402Version : 2;
    if (!scheme || !network) continue;
    kinds.push({
      x402Version: version,
      scheme,
      network,
      ...(isPlainObject(item.extra) ? { extra: item.extra } : {}),
    });
  }

  const schemes = Array.from(new Set(kinds.map((k) => k.scheme)));
  const networks = Array.from(new Set(kinds.map((k) => k.network)));
  const extensions = Array.isArray(body.extensions)
    ? body.extensions.filter((e): e is string => typeof e === "string")
    : [];
  const signers: Record<string, string[]> = {};
  if (isPlainObject(body.signers)) {
    for (const [k, v] of Object.entries(body.signers)) {
      if (Array.isArray(v)) {
        signers[k] = v.filter((s): s is string => typeof s === "string");
      }
    }
  }

  return {
    facilitatorUrl: baseUrl.toString().replace(/\/+$/, ""),
    kinds,
    schemes,
    networks,
    extensions,
    signers,
    checkedAt: new Date().toISOString(),
  };
}

/** Calls facilitator `/verify` (strictly read-only; no funds moved). */
export async function verifyWithFacilitator(
  facilitatorUrl: string,
  paymentPayload: unknown,
  requirement: X402PaymentRequirement,
  opts?: X402TransportOptions
): Promise<FacilitatorVerifyResult> {
  const baseUrl = await assertSafeExternalUrl(facilitatorUrl, Boolean(opts?.skipDns));
  const verifyUrl = await assertSafeExternalUrl(
    `${baseUrl.toString().replace(/\/+$/, "")}/verify`,
    Boolean(opts?.skipDns)
  );

  let res: Response;
  try {
    res = await safeExternalFetch(
      verifyUrl,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          x402Version: requirement.x402Version ?? 2,
          paymentPayload,
          paymentRequirements: toProtocolPaymentRequirements(requirement),
        }),
      },
      opts
    );
  } catch (err) {
    if (err instanceof StoreError) throw err;
    throw new StoreError("unavailable", "Unable to reach x402 facilitator /verify endpoint.");
  }

  const { buffer, truncated } = await readBoundedResponse(res);
  if (truncated) {
    throw new StoreError("invalid", "Facilitator /verify response exceeded maximum allowed size.");
  }

  if (res.status >= 500) {
    throw new StoreError("unavailable", `Facilitator /verify returned HTTP ${res.status}.`);
  }

  let body: unknown;
  try {
    body = JSON.parse(buffer.toString("utf8"));
  } catch {
    throw new StoreError("invalid", "Facilitator /verify returned malformed JSON.");
  }

  if (!isPlainObject(body) || typeof body.isValid !== "boolean") {
    throw new StoreError("invalid", "Facilitator /verify response missing boolean 'isValid'.");
  }

  return {
    isValid: body.isValid,
    invalidReason: typeof body.invalidReason === "string" ? body.invalidReason : null,
    payer: typeof body.payer === "string" ? body.payer : null,
    raw: body,
  };
}

/**
 * Calls facilitator `/settle`.
 * Timeouts, HTTP 5xx, malformed responses, or missing `transaction` on `success: true` are classified as
 * `ambiguous: true` so the caller fails closed to `status = 'uncertain'` and never auto-retries.
 */
export async function settleWithFacilitator(
  facilitatorUrl: string,
  paymentPayload: unknown,
  requirement: X402PaymentRequirement,
  opts?: X402TransportOptions
): Promise<FacilitatorSettleResult> {
  const baseUrl = await assertSafeExternalUrl(facilitatorUrl, Boolean(opts?.skipDns));
  const settleUrl = await assertSafeExternalUrl(
    `${baseUrl.toString().replace(/\/+$/, "")}/settle`,
    Boolean(opts?.skipDns)
  );

  let res: Response;
  try {
    res = await safeExternalFetch(
      settleUrl,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          x402Version: requirement.x402Version ?? 2,
          paymentPayload,
          paymentRequirements: toProtocolPaymentRequirements(requirement),
        }),
      },
      opts
    );
  } catch (err) {
    if (err instanceof StoreError && err.code === "forbidden") throw err;
    return {
      success: false,
      ambiguous: true,
      transaction: null,
      network: null,
      payer: null,
      errorReason: err instanceof Error ? `Facilitator /settle transport error (${err.name}).` : "Facilitator /settle transport error.",
      raw: null,
    };
  }

  if (res.status >= 500) {
    await res.body?.cancel().catch(() => {});
    return {
      success: false,
      ambiguous: true,
      transaction: null,
      network: null,
      payer: null,
      errorReason: `Facilitator /settle returned ambiguous HTTP ${res.status}.`,
      raw: null,
    };
  }

  const { buffer, truncated } = await readBoundedResponse(res);
  if (truncated) {
    return {
      success: false,
      ambiguous: true,
      transaction: null,
      network: null,
      payer: null,
      errorReason: "Facilitator /settle response exceeded maximum allowed size.",
      raw: null,
    };
  }

  let body: unknown;
  try {
    body = JSON.parse(buffer.toString("utf8"));
  } catch {
    return {
      success: false,
      ambiguous: true,
      transaction: null,
      network: null,
      payer: null,
      errorReason: "Facilitator /settle returned malformed JSON.",
      raw: null,
    };
  }

  if (!isPlainObject(body) || typeof body.success !== "boolean") {
    return {
      success: false,
      ambiguous: true,
      transaction: null,
      network: null,
      payer: null,
      errorReason: "Facilitator /settle response missing boolean 'success'.",
      raw: isPlainObject(body) ? body : null,
    };
  }

  const rawTx = body.transaction ?? body.txHash;
  const transaction = typeof rawTx === "string" && rawTx.trim() ? rawTx.trim() : null;
  const network = typeof body.network === "string" && body.network.trim() ? body.network.trim() : null;
  const payer = typeof body.payer === "string" && body.payer.trim() ? body.payer.trim() : null;
  const errorReason =
    typeof body.errorReason === "string" && body.errorReason.trim()
      ? body.errorReason.trim()
      : typeof body.error === "string" && body.error.trim()
        ? body.error.trim()
        : null;

  if (body.success && !transaction) {
    return {
      success: false,
      ambiguous: true,
      transaction: null,
      network,
      payer,
      errorReason: "Facilitator /settle reported success without a transaction identifier.",
      raw: body,
    };
  }

  // If facilitator returned failure YET included a transaction hash, on-chain state is uncertain.
  if (!body.success && transaction) {
    return {
      success: false,
      ambiguous: true,
      transaction,
      network,
      payer,
      errorReason: errorReason ?? "Facilitator reported failure alongside a transaction identifier.",
      raw: body,
    };
  }

  return {
    success: body.success,
    ambiguous: false,
    transaction,
    network,
    payer,
    errorReason,
    raw: body,
  };
}

function buildTargetUrl(endpoint: string, resourcePath?: string): URL {
  const base = assertSyncExternalHttpsUrl(endpoint, "Provider endpoint");
  if (!resourcePath || !resourcePath.trim()) return base;

  const trimmed = resourcePath.trim();
  if (
    trimmed.length > 512 ||
    /^https?:/i.test(trimmed) ||
    trimmed.startsWith("//") ||
    trimmed.includes("\\") ||
    trimmed.includes("@") ||
    /[\u0000-\u001F\u007F]/.test(trimmed) ||
    /(?:^|\/)\.\.(?:\/|$)/.test(trimmed)
  ) {
    throw new StoreError("invalid", "resourcePath must be a safe relative path.");
  }

  const basePath = base.pathname.replace(/\/+$/, "");
  const cleanRel = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  const combined = new URL(`${base.origin}${basePath}${cleanRel}`);
  if (combined.origin !== base.origin || !combined.pathname.startsWith(basePath || "/")) {
    throw new StoreError("forbidden", "resourcePath escaped provider origin or base path.");
  }
  return combined;
}

function assertPolicyAllowsX402(policyRow: Row): { maxIntelligenceBudgetUsdc: bigint; requireHumanApproval: boolean } {
  const perms = isPlainObject(policyRow.permissions) ? policyRow.permissions : {};
  if (perms.executionPaused) {
    throw new StoreError("conflict", "Execution is paused by workspace emergency controls.");
  }
  if (perms.paidEvidencePaused) {
    throw new StoreError("conflict", "Paid intelligence acquisition is paused by workspace policy.");
  }
  const ops = Array.isArray(policyRow.allowed_operations) ? (policyRow.allowed_operations as string[]) : [];
  if (!ops.includes("evidence-purchase") && !perms.allowX402Evidence) {
    throw new StoreError("forbidden", "Workspace policy does not permit x402 paid evidence purchases.");
  }
  return {
    maxIntelligenceBudgetUsdc: BigInt(String(policyRow.max_intelligence_budget_usdc ?? "0")),
    requireHumanApproval: policyRow.require_human_approval !== false,
  };
}

function assertProviderTrusted(
  providerRow: Row | undefined,
  injectedTrust?: { endpoint: string; payTo: `0x${string}`; maxPriceUsdc: string; ensStatus: string }
): {
  id: string;
  ensName: string;
  endpoint: string;
  trustedPayTo: string;
  maxPriceUsdc: bigint;
  serviceCategory: string;
} {
  if (!providerRow) {
    throw new StoreError("not_found", "Evidence provider not found in this workspace.");
  }
  if (providerRow.authorization_status !== "authorized") {
    throw new StoreError("forbidden", "Evidence provider is not authorized.");
  }
  if (providerRow.revoked_at !== null && providerRow.revoked_at !== undefined) {
    throw new StoreError("forbidden", "Evidence provider has been revoked.");
  }
  if (providerRow.ens_status !== "resolved" || !providerRow.verified_at) {
    throw new StoreError("forbidden", "Evidence provider ENS identity is not verified.");
  }

  if (injectedTrust && !["resolved", "verified"].includes(injectedTrust.ensStatus)) {
    throw new StoreError("forbidden", "Injected ENS trust verification failed for provider.");
  }

  const candidatePayTo =
    injectedTrust?.payTo ??
    (typeof providerRow.payment_destination === "string" ? providerRow.payment_destination : null) ??
    (typeof providerRow.resolved_address === "string" ? providerRow.resolved_address : null);

  if (!candidatePayTo || !EVM_ADDR_RE.test(candidatePayTo) || candidatePayTo.toLowerCase() === ZERO_EVM_ADDRESS) {
    throw new StoreError("forbidden", "Evidence provider lacks a valid verified payment destination address.");
  }

  const endpoint = injectedTrust?.endpoint ?? String(providerRow.endpoint ?? "");
  const maxPriceRaw = injectedTrust?.maxPriceUsdc ?? String(providerRow.max_price_usdc ?? "0");

  return {
    id: String(providerRow.id),
    ensName: String(providerRow.ens_name),
    endpoint,
    trustedPayTo: candidatePayTo,
    maxPriceUsdc: BigInt(maxPriceRaw),
    serviceCategory: String(providerRow.service_category ?? "x402_probe"),
  };
}

function addressesEqual(a: string, b: string): boolean {
  if (a.startsWith("0x") && b.startsWith("0x")) {
    return a.toLowerCase() === b.toLowerCase();
  }
  return a === b;
}

async function computeSpentIntelligenceUsdc(
  tx: Tx,
  workspaceId: string,
  objectiveId?: string | null,
  excludePaymentId?: string | null
): Promise<{
  workspaceSpent: bigint;
  objectiveSpent: bigint;
}> {
  const wsRes = excludePaymentId
    ? await tx.query<{ spent: string }>(
        `select coalesce(sum(amount), 0)::text as spent from x402_payments
         where workspace_id = $1
           and id <> $2
           and status in ('verifying', 'verified', 'settling', 'settled', 'uncertain')`,
        [workspaceId, excludePaymentId]
      )
    : await tx.query<{ spent: string }>(
        `select coalesce(sum(amount), 0)::text as spent from x402_payments
         where workspace_id = $1
           and status in ('verifying', 'verified', 'settling', 'settled', 'uncertain')`,
        [workspaceId]
      );
  let objectiveSpent = BigInt(0);
  if (objectiveId) {
    const objRes = excludePaymentId
      ? await tx.query<{ spent: string }>(
          `select coalesce(sum(amount), 0)::text as spent from x402_payments
           where workspace_id = $1
             and objective_id = $2
             and id <> $3
             and status in ('verifying', 'verified', 'settling', 'settled', 'uncertain')`,
          [workspaceId, objectiveId, excludePaymentId]
        )
      : await tx.query<{ spent: string }>(
          `select coalesce(sum(amount), 0)::text as spent from x402_payments
           where workspace_id = $1
             and objective_id = $2
             and status in ('verifying', 'verified', 'settling', 'settled', 'uncertain')`,
          [workspaceId, objectiveId]
        );
    objectiveSpent = BigInt(objRes.rows[0]?.spent ?? "0");
  }
  return {
    workspaceSpent: BigInt(wsRes.rows[0]?.spent ?? "0"),
    objectiveSpent,
  };
}

function buildEvidencePayloadObject(sanitizedResult: SanitizedPayloadResult): Record<string, unknown> {
  if (isPlainObject(sanitizedResult.sanitized)) {
    return sanitizedResult.flags.length > 0 || sanitizedResult.truncated
      ? {
          ...sanitizedResult.sanitized,
          _sanitization: {
            flags: sanitizedResult.flags,
            truncated: sanitizedResult.truncated,
            byteLength: sanitizedResult.byteLength,
          },
        }
      : sanitizedResult.sanitized;
  }
  return {
    data: sanitizedResult.sanitized,
    _sanitization: {
      flags: sanitizedResult.flags,
      truncated: sanitizedResult.truncated,
      byteLength: sanitizedResult.byteLength,
    },
  };
}

function toPaymentRecord(row: Row): X402PaymentRecord {
  const rec = toRecord<X402PaymentRecord>(row);
  return {
    ...rec,
    amount: String(rec.amount),
  };
}

function toEvidenceRecord(row: Row): EvidenceRecord {
  const rec = toRecord<EvidenceRecord>(row);
  return {
    ...rec,
    costUsdc: String(rec.costUsdc),
  };
}

function validateSignedPaymentPayloadConsistency(
  paymentPayload: Record<string, unknown>,
  expected: { payTo: string; amount: string; network: string; scheme: string }
) {
  if (isPlainObject(paymentPayload.accepted)) {
    const acc = paymentPayload.accepted;
    if (typeof acc.payTo === "string" && !addressesEqual(acc.payTo, expected.payTo)) {
      throw new StoreError("invalid", "Signed PAYMENT-SIGNATURE payTo does not match challenge.");
    }
    const accAmt = acc.amount ?? acc.maxAmountRequired;
    if (accAmt !== undefined) {
      const parsedAmt = parseExactBaseUnits(accAmt, "PAYMENT-SIGNATURE amount", false);
      if (BigInt(parsedAmt) !== BigInt(expected.amount)) {
        throw new StoreError("invalid", "Signed PAYMENT-SIGNATURE amount does not match challenge.");
      }
    }
    if (typeof acc.network === "string" && acc.network !== expected.network) {
      throw new StoreError("invalid", "Signed PAYMENT-SIGNATURE network does not match challenge.");
    }
    if (typeof acc.scheme === "string" && acc.scheme !== expected.scheme) {
      throw new StoreError("invalid", "Signed PAYMENT-SIGNATURE scheme does not match challenge.");
    }
  }
  if (isPlainObject(paymentPayload.payload) && isPlainObject(paymentPayload.payload.authorization)) {
    const auth = paymentPayload.payload.authorization;
    if (typeof auth.to === "string" && !addressesEqual(auth.to, expected.payTo)) {
      throw new StoreError("invalid", "Signed authorization recipient does not match challenge payTo.");
    }
    if (auth.value !== undefined) {
      const parsedVal = parseExactBaseUnits(auth.value, "PAYMENT-SIGNATURE authorization value", false);
      if (BigInt(parsedVal) !== BigInt(expected.amount)) {
        throw new StoreError("invalid", "Signed authorization value does not match challenge amount.");
      }
    }
  }
}

/**
 * Probes an authorized, ENS-verified intelligence provider endpoint.
 * - HTTP 200: sanitizes & records free evidence immediately.
 * - HTTP 402: validates `PAYMENT-REQUIRED`, `payTo` trust binding, price caps, EVSI & budget, then persists
 *   a challenge awaiting explicit human approval (`requiresExplicitApproval = true`); never auto-pays.
 */
export async function probeAndChallengeX402(
  db: Database,
  userId: string,
  workspaceId: string,
  input: {
    providerId: string;
    objectiveId?: string;
    resourcePath?: string;
    evsiExpectedValueUsdc?: string;
  },
  opts?: X402TransportOptions
): Promise<ProbeAndChallengeResult> {
  const validWorkspaceId = requireUuid(workspaceId, "workspace");
  const validProviderId = requireUuid(input.providerId, "provider");
  const validObjectiveId = input.objectiveId ? requireUuid(input.objectiveId, "objective") : null;
  const evsiLimit =
    input.evsiExpectedValueUsdc !== undefined
      ? BigInt(parseExactBaseUnits(input.evsiExpectedValueUsdc, "evsiExpectedValueUsdc", true))
      : null;

  const injectedTrust = opts?.ensTrust
    ? await opts.ensTrust.getAuthorizedProviderPaymentDestination(db, userId, validWorkspaceId, validProviderId)
    : undefined;

  // Tx 1: Validate membership, policy, budget, and provider trust before making any external network call.
  const precheck = await transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, validWorkspaceId, WRITERS);
    const policyRow = (
      await tx.query<Row>(
        "select * from financial_policies where workspace_id = $1 order by version desc limit 1",
        [validWorkspaceId]
      )
    ).rows[0];
    if (!policyRow) throw new StoreError("not_found", "Workspace financial policy not found.");
    const policy = assertPolicyAllowsX402(policyRow);

    let objectiveIntelCap: bigint | null = null;
    if (validObjectiveId) {
      const objRow = (
        await tx.query<Row>(
          "select id, max_intelligence_budget_usdc from objectives where workspace_id = $1 and id = $2",
          [validWorkspaceId, validObjectiveId]
        )
      ).rows[0];
      if (!objRow) throw new StoreError("not_found", "Objective not found in this workspace.");
      objectiveIntelCap = BigInt(String(objRow.max_intelligence_budget_usdc));
    }

    const providerRow = (
      await tx.query<Row>(
        "select * from evidence_providers where workspace_id = $1 and id = $2",
        [validWorkspaceId, validProviderId]
      )
    ).rows[0];
    const provider = assertProviderTrusted(providerRow, injectedTrust);
    const spent = await computeSpentIntelligenceUsdc(tx, validWorkspaceId, validObjectiveId);
    const remainingWorkspace =
      policy.maxIntelligenceBudgetUsdc > spent.workspaceSpent
        ? policy.maxIntelligenceBudgetUsdc - spent.workspaceSpent
        : BigInt(0);
    const remainingObjective =
      objectiveIntelCap !== null
        ? objectiveIntelCap > spent.objectiveSpent
          ? objectiveIntelCap - spent.objectiveSpent
          : BigInt(0)
        : null;

    return {
      provider,
      policy,
      remainingWorkspace,
      remainingObjective,
      effectiveRemaining:
        remainingObjective !== null && remainingObjective < remainingWorkspace
          ? remainingObjective
          : remainingWorkspace,
    };
  });

  // Strict SSRF validation on base endpoint + target URL before outbound HTTP request.
  await assertSafeExternalUrl(precheck.provider.endpoint, Boolean(opts?.skipDns));
  const rawTargetUrl = buildTargetUrl(precheck.provider.endpoint, input.resourcePath);
  const targetUrl = await assertSafeExternalUrl(rawTargetUrl.toString(), Boolean(opts?.skipDns));

  let res: Response;
  try {
    res = await safeExternalFetch(targetUrl, { method: "GET", headers: { Accept: "application/json" } }, opts);
  } catch (err) {
    if (err instanceof StoreError) throw err;
    throw new StoreError("unavailable", "Unable to reach intelligence provider endpoint.");
  }

  // Case 1: HTTP 200 OK (no payment required).
  if (res.status === 200) {
    const { buffer } = await readBoundedResponse(res);
    const sanitized = sanitizeProviderPayload(buffer);
    const payloadObj = buildEvidencePayloadObject(sanitized);
    const contentHash = sha256Hex(Buffer.from(canonicalJson(payloadObj), "utf8"));
    const verificationStatus = sanitized.truncated || sanitized.flags.length > 0 ? "unverified" : "valid";

    const evidence = await transaction(db, userId, async (tx) => {
      await requireRole(tx, userId, validWorkspaceId, WRITERS);
      const providerRow = (
        await tx.query<Row>(
          "select * from evidence_providers where workspace_id = $1 and id = $2 for update",
          [validWorkspaceId, validProviderId]
        )
      ).rows[0];
      assertProviderTrusted(providerRow, injectedTrust);

      const { rows } = await tx.query<Row>(
        `insert into evidence_records (
           workspace_id, provider_id, objective_id, evidence_type, provenance, content_hash,
           cost_usdc, payment_ref, acquired_at, expires_at, verification_status, payload, schema_version
         )
         values ($1, $2, $3, $4, $5, $6, '0', null, now(), now() + interval '15 minutes', $7, $8, 'x402-v2')
         returning *`,
        [
          validWorkspaceId,
          validProviderId,
          validObjectiveId,
          precheck.provider.serviceCategory,
          targetUrl.toString(),
          contentHash,
          verificationStatus,
          JSON.stringify(payloadObj),
        ]
      );
      const ev = toEvidenceRecord(rows[0]);
      await appendAuditInTx(tx, validWorkspaceId, {
        recordType: "evidence_acquisition",
        objectiveId: validObjectiveId,
        payload: {
          action: "x402_probe_free_200",
          providerId: validProviderId,
          evidenceId: ev.id,
          endpoint: targetUrl.toString(),
          contentHash,
          verificationStatus,
          sanitizationFlags: sanitized.flags,
          truncated: sanitized.truncated,
        },
      });
      await tx.query(
        `insert into agent_events (workspace_id, objective_id, stage, event_type, entity_type, entity_id, detail)
         values ($1, $2, 'investigate', 'x402_evidence_acquired', 'evidence', $3, $4)`,
        [
          validWorkspaceId,
          validObjectiveId,
          ev.id,
          JSON.stringify({
            providerId: validProviderId,
            costUsdc: "0",
            verificationStatus,
            flags: sanitized.flags,
          }),
        ]
      );
      return ev;
    });

    return {
      kind: "evidence",
      status: "free_200",
      requiresExplicitApproval: false,
      approvalStatus: "not_required",
      payment: null,
      requirement: null,
      challengeHash: null,
      evidence,
      sanitization: { flags: sanitized.flags, truncated: sanitized.truncated },
      remainingBudgetUsdc: precheck.remainingWorkspace.toString(),
    };
  }

  // Case 2: HTTP 402 Payment Required.
  if (res.status !== 402) {
    await res.body?.cancel().catch(() => {});
    throw new StoreError("unavailable", `Intelligence provider returned unexpected HTTP ${res.status}.`);
  }

  const headerValue = res.headers.get("payment-required");
  await res.body?.cancel().catch(() => {});
  if (!headerValue) {
    throw new StoreError("invalid", "Provider returned HTTP 402 without a PAYMENT-REQUIRED header.");
  }

  const requirement = parsePaymentRequiredHeader(headerValue);
  if (!requirement.resource) {
    requirement.resource = targetUrl.toString();
  }

  // Fail closed if payTo does not match trusted ENS-verified provider payment address.
  if (!addressesEqual(requirement.payTo, precheck.provider.trustedPayTo)) {
    throw new StoreError("forbidden", "x402 payment payTo address does not match trusted ENS provider address.");
  }

  const effectiveFacilitator = resolveFacilitatorUrl(requirement.facilitatorUrl);
  await assertSafeExternalUrl(effectiveFacilitator, Boolean(opts?.skipDns));

  const amountBig = BigInt(requirement.amount);
  if (amountBig > precheck.provider.maxPriceUsdc) {
    throw new StoreError("forbidden", "x402 payment amount exceeds provider max_price_usdc cap.");
  }
  if (amountBig > precheck.effectiveRemaining) {
    throw new StoreError("forbidden", "x402 payment amount exceeds remaining intelligence budget.");
  }
  if (evsiLimit !== null && amountBig > evsiLimit) {
    throw new StoreError("forbidden", "x402 payment amount exceeds EVSI expected value.");
  }

  const nonce = requirement.nonce ?? requirement.requestId ?? randomBytes(16).toString("hex");
  const challengeHash = sha256Hex(
    canonicalJson({
      workspaceId: validWorkspaceId,
      providerId: validProviderId,
      endpoint: targetUrl.toString(),
      scheme: requirement.scheme,
      network: requirement.network,
      asset: requirement.asset,
      amount: requirement.amount,
      payTo: requirement.payTo.toLowerCase(),
      nonce,
    })
  );
  const idempotencyKey = `x402:${validProviderId}:${nonce}`;
  const expiresAt = new Date(Date.now() + requirement.maxTimeoutSeconds * 1000).toISOString();

  // Tx 2: Re-verify locks, duplicate nonce, policy & budget atomically before inserting awaiting-approval challenge.
  const persisted = await transaction(db, userId, async (tx) => {
    await tx.query("select 1 from workspaces where id = $1 for update", [validWorkspaceId]);
    await requireRole(tx, userId, validWorkspaceId, WRITERS);

    const policyRow = (
      await tx.query<Row>(
        "select * from financial_policies where workspace_id = $1 order by version desc limit 1",
        [validWorkspaceId]
      )
    ).rows[0];
    if (!policyRow) throw new StoreError("not_found", "Workspace financial policy not found.");
    const latestPolicy = assertPolicyAllowsX402(policyRow);

    const providerRow = (
      await tx.query<Row>(
        "select * from evidence_providers where workspace_id = $1 and id = $2 for update",
        [validWorkspaceId, validProviderId]
      )
    ).rows[0];
    const latestProvider = assertProviderTrusted(providerRow, injectedTrust);
    if (!addressesEqual(requirement.payTo, latestProvider.trustedPayTo)) {
      throw new StoreError("forbidden", "Provider payment address changed before challenge persistence.");
    }
    if (amountBig > latestProvider.maxPriceUsdc) {
      throw new StoreError("forbidden", "x402 payment amount exceeds updated provider max_price_usdc cap.");
    }

    const spent = await computeSpentIntelligenceUsdc(tx, validWorkspaceId, validObjectiveId);
    const remainingWorkspace =
      latestPolicy.maxIntelligenceBudgetUsdc > spent.workspaceSpent
        ? latestPolicy.maxIntelligenceBudgetUsdc - spent.workspaceSpent
        : BigInt(0);
    if (amountBig > remainingWorkspace) {
      throw new StoreError("forbidden", "x402 payment amount exceeds remaining workspace intelligence budget.");
    }

    if (validObjectiveId) {
      const objRow = (
        await tx.query<Row>(
          "select max_intelligence_budget_usdc from objectives where workspace_id = $1 and id = $2",
          [validWorkspaceId, validObjectiveId]
        )
      ).rows[0];
      if (!objRow) throw new StoreError("not_found", "Objective not found in this workspace.");
      const objCap = BigInt(String(objRow.max_intelligence_budget_usdc));
      if (spent.objectiveSpent + amountBig > objCap) {
        throw new StoreError("forbidden", "x402 payment amount exceeds objective intelligence budget.");
      }
    }

    const dupNonce = (
      await tx.query<Row>(
        "select id, status from x402_payments where workspace_id = $1 and nonce = $2",
        [validWorkspaceId, nonce]
      )
    ).rows[0];
    if (dupNonce) {
      throw new StoreError("conflict", "Duplicate x402 challenge nonce rejected.");
    }

    const storedRequirements = {
      ...requirement,
      challengeHash,
      requiresExplicitApproval: true,
      approvalStatus: "awaiting_approval",
      evsiExpectedValueUsdc: evsiLimit !== null ? evsiLimit.toString() : null,
    };

    const { rows } = await tx.query<Row>(
      `insert into x402_payments (
         workspace_id, provider_id, objective_id, endpoint, scheme, network, asset, amount,
         pay_to, nonce, idempotency_key, facilitator_url, requirements, status, expires_at
       )
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'authorized', $14)
       returning *`,
      [
        validWorkspaceId,
        validProviderId,
        validObjectiveId,
        targetUrl.toString(),
        requirement.scheme,
        requirement.network,
        requirement.asset,
        requirement.amount,
        requirement.payTo,
        nonce,
        idempotencyKey,
        effectiveFacilitator,
        JSON.stringify(storedRequirements),
        expiresAt,
      ]
    );
    const payment = toPaymentRecord(rows[0]);

    await appendAuditInTx(tx, validWorkspaceId, {
      recordType: "evidence_acquisition",
      objectiveId: validObjectiveId,
      payload: {
        action: "x402_challenge_created",
        paymentId: payment.id,
        providerId: validProviderId,
        endpoint: payment.endpoint,
        amount: payment.amount,
        payTo: payment.payTo,
        nonce: payment.nonce,
        challengeHash,
        requiresExplicitApproval: true,
      },
    });
    await tx.query(
      `insert into agent_events (workspace_id, objective_id, stage, event_type, entity_type, entity_id, detail)
       values ($1, $2, 'investigate', 'x402_challenge_created', null, null, $3)`,
      [
        validWorkspaceId,
        validObjectiveId,
        JSON.stringify({
          paymentId: payment.id,
          providerId: validProviderId,
          amount: payment.amount,
          payTo: payment.payTo,
          nonce: payment.nonce,
          requiresExplicitApproval: true,
        }),
      ]
    );

    return {
      payment,
      remainingBudgetUsdc: (remainingWorkspace - amountBig).toString(),
    };
  });

  return {
    kind: "challenge",
    status: "awaiting_approval",
    requiresExplicitApproval: true,
    approvalStatus: "awaiting_approval",
    payment: persisted.payment,
    requirement,
    challengeHash,
    evidence: null,
    sanitization: null,
    remainingBudgetUsdc: persisted.remainingBudgetUsdc,
  };
}

/**
 * Executes an approved x402 intelligence payment challenge (`approve_and_settle`), rejects it (`reject`),
 * or reconciles an ambiguous/settling record (`reconcile`) without ever re-submitting `/settle`.
 */
export async function executeApprovedX402Payment(
  db: Database,
  userId: string,
  workspaceId: string,
  paymentId: string,
  input: {
    signedPaymentHeader?: string;
    action: "approve_and_settle" | "reject" | "reconcile";
  },
  opts?: X402TransportOptions
): Promise<ExecuteX402PaymentResult> {
  const validWorkspaceId = requireUuid(workspaceId, "workspace");
  const validPaymentId = requireUuid(paymentId, "payment");
  if (!["approve_and_settle", "reject", "reconcile"].includes(input.action)) {
    throw new StoreError("invalid", "Unsupported x402 payment action.");
  }

  // Handle explicit rejection cleanly.
  if (input.action === "reject") {
    return transaction(db, userId, async (tx) => {
      const policyRow = (
        await tx.query<Row>(
          "select * from financial_policies where workspace_id = $1 order by version desc limit 1",
          [validWorkspaceId]
        )
      ).rows[0];
      const allowedRoles = policyRow?.require_human_approval === false ? ([...APPROVERS, "operator"] as typeof APPROVERS) : APPROVERS;
      await requireRole(tx, userId, validWorkspaceId, allowedRoles);

      const currentRow = (
        await tx.query<Row>(
          "select * from x402_payments where workspace_id = $1 and id = $2 for update",
          [validWorkspaceId, validPaymentId]
        )
      ).rows[0];
      if (!currentRow) throw new StoreError("not_found", "x402 payment not found in this workspace.");
      if (["settled", "settling", "uncertain", "failed", "cancelled"].includes(String(currentRow.status))) {
        throw new StoreError("conflict", `Cannot reject payment in status '${currentRow.status}'.`);
      }

      const { rows } = await tx.query<Row>(
        `update x402_payments
         set status = 'cancelled',
             error = 'Rejected by approver',
             requirements = jsonb_set(requirements, '{approvalStatus}', '"rejected"'::jsonb, true),
             updated_at = now()
         where workspace_id = $1 and id = $2
         returning *`,
        [validWorkspaceId, validPaymentId]
      );
      const payment = toPaymentRecord(rows[0]);
      await appendAuditInTx(tx, validWorkspaceId, {
        recordType: "evidence_acquisition",
        objectiveId: payment.objectiveId,
        payload: { action: "x402_payment_rejected", paymentId: payment.id, nonce: payment.nonce },
      });
      return { payment, evidence: null, sanitization: null, ambiguous: false };
    });
  }

  // Handle reconciliation of 'settling' / 'uncertain' payment (STRICTLY never re-calls /settle).
  if (input.action === "reconcile") {
    const recCtx = await transaction(db, userId, async (tx) => {
      await requireRole(tx, userId, validWorkspaceId, [...APPROVERS, "operator"]);
      const row = (
        await tx.query<Row>(
          "select * from x402_payments where workspace_id = $1 and id = $2 for update",
          [validWorkspaceId, validPaymentId]
        )
      ).rows[0];
      if (!row) throw new StoreError("not_found", "x402 payment not found in this workspace.");
      const payment = toPaymentRecord(row);
      if (payment.status === "settled") {
        let ev: EvidenceRecord | null = null;
        if (payment.evidenceId) {
          const evRow = (
            await tx.query<Row>(
              "select * from evidence_records where workspace_id = $1 and id = $2",
              [validWorkspaceId, payment.evidenceId]
            )
          ).rows[0];
          if (evRow) ev = toEvidenceRecord(evRow);
        }
        return { done: true as const, payment, evidence: ev };
      }
      if (!["settling", "uncertain"].includes(payment.status)) {
        throw new StoreError("conflict", `Payment in status '${payment.status}' cannot be reconciled.`);
      }
      if (!payment.paymentPayload) {
        throw new StoreError("conflict", "Cannot reconcile payment without a stored signed payment payload.");
      }
      const providerRow = (
        await tx.query<Row>(
          "select * from evidence_providers where workspace_id = $1 and id = $2",
          [validWorkspaceId, payment.providerId]
        )
      ).rows[0];
      return {
        done: false as const,
        payment,
        serviceCategory: String(providerRow?.service_category ?? "x402_probe"),
        providerRevoked: Boolean(providerRow?.revoked_at),
      };
    });

    if (recCtx.done) {
      return {
        payment: recCtx.payment,
        evidence: recCtx.evidence,
        sanitization: null,
        ambiguous: false,
        reconciled: true,
      };
    }

    const endpointUrl = await assertSafeExternalUrl(recCtx.payment.endpoint, Boolean(opts?.skipDns));
    const sigHeader = encodePaymentSignatureHeader(recCtx.payment.paymentPayload!);
    let replayRes: Response;
    try {
      replayRes = await safeExternalFetch(
        endpointUrl,
        {
          method: "GET",
          headers: { Accept: "application/json", "PAYMENT-SIGNATURE": sigHeader },
        },
        opts
      );
    } catch {
      return { payment: recCtx.payment, evidence: null, sanitization: null, ambiguous: true, reconciled: false };
    }

    if (replayRes.status !== 200) {
      await replayRes.body?.cancel().catch(() => {});
      return { payment: recCtx.payment, evidence: null, sanitization: null, ambiguous: true, reconciled: false };
    }

    const respHeader = replayRes.headers.get("payment-response");
    if (!respHeader) {
      await replayRes.body?.cancel().catch(() => {});
      return { payment: recCtx.payment, evidence: null, sanitization: null, ambiguous: true, reconciled: false };
    }
    let parsedResp: ParsedPaymentResponse;
    try {
      parsedResp = parsePaymentResponseHeader(respHeader);
    } catch {
      await replayRes.body?.cancel().catch(() => {});
      return { payment: recCtx.payment, evidence: null, sanitization: null, ambiguous: true, reconciled: false };
    }
    if (!parsedResp.success) {
      await replayRes.body?.cancel().catch(() => {});
      return { payment: recCtx.payment, evidence: null, sanitization: null, ambiguous: true, reconciled: false };
    }

    const { buffer } = await readBoundedResponse(replayRes);
    const sanitized = sanitizeProviderPayload(buffer);
    const payloadObj = buildEvidencePayloadObject(sanitized);
    const contentHash = sha256Hex(Buffer.from(canonicalJson(payloadObj), "utf8"));
    const verificationStatus =
      recCtx.providerRevoked || sanitized.truncated || sanitized.flags.length > 0 ? "unverified" : "valid";
    const finalTxHash = parsedResp.transaction ?? recCtx.payment.txHash;

    return transaction(db, userId, async (tx) => {
      await requireRole(tx, userId, validWorkspaceId, [...APPROVERS, "operator"]);
      const row = (
        await tx.query<Row>(
          "select * from x402_payments where workspace_id = $1 and id = $2 for update",
          [validWorkspaceId, validPaymentId]
        )
      ).rows[0];
      if (!row || !["settling", "uncertain"].includes(String(row.status))) {
        throw new StoreError("conflict", "Payment state changed concurrently during reconciliation.");
      }

      const evRows = (
        await tx.query<Row>(
          `insert into evidence_records (
             workspace_id, provider_id, objective_id, evidence_type, provenance, content_hash,
             cost_usdc, payment_ref, acquired_at, expires_at, verification_status, payload, schema_version
           )
           values ($1, $2, $3, $4, $5, $6, $7, $8, now(), now() + interval '15 minutes', $9, $10, 'x402-v2')
           returning *`,
          [
            validWorkspaceId,
            recCtx.payment.providerId,
            recCtx.payment.objectiveId,
            recCtx.serviceCategory,
            recCtx.payment.endpoint,
            contentHash,
            recCtx.payment.amount,
            `x402:${validPaymentId}`,
            verificationStatus,
            JSON.stringify(payloadObj),
          ]
        )
      ).rows;
      const evidence = toEvidenceRecord(evRows[0]);

      const { rows } = await tx.query<Row>(
        `update x402_payments
         set status = 'settled',
             evidence_id = $3,
             tx_hash = $4,
             payment_response = $5,
             error = null,
             updated_at = now()
         where workspace_id = $1 and id = $2
         returning *`,
        [validWorkspaceId, validPaymentId, evidence.id, finalTxHash, JSON.stringify(parsedResp.raw)]
      );
      const payment = toPaymentRecord(rows[0]);
      await appendAuditInTx(tx, validWorkspaceId, {
        recordType: "evidence_acquisition",
        objectiveId: payment.objectiveId,
        payload: {
          action: "x402_payment_reconciled",
          paymentId: payment.id,
          evidenceId: evidence.id,
          txHash: finalTxHash,
          contentHash,
        },
      });
      return {
        payment,
        evidence,
        sanitization: { flags: sanitized.flags, truncated: sanitized.truncated },
        ambiguous: false,
        reconciled: true,
      };
    });
  }

  // Action === 'approve_and_settle'
  const injectedTrust = opts?.ensTrust
    ? await (async () => {
        const pRow = await transaction(db, userId, async (tx) => {
          await requireRole(tx, userId, validWorkspaceId, [...APPROVERS, "operator"]);
          return (
            await tx.query<Row>("select provider_id from x402_payments where workspace_id = $1 and id = $2", [
              validWorkspaceId,
              validPaymentId,
            ])
          ).rows[0];
        });
        if (!pRow) return undefined;
        return opts.ensTrust!.getAuthorizedProviderPaymentDestination(
          db,
          userId,
          validWorkspaceId,
          String(pRow.provider_id)
        );
      })()
    : undefined;

  // Step 1 (Tx 1): Atomically lock payment, workspace & objective, validate role/policy/provider/budget, transition to 'verifying'.
  const claim = await transaction(db, userId, async (tx) => {
    await tx.query("select pg_advisory_xact_lock(hashtext($1))", [`x402:${validWorkspaceId}`]);
    await tx.query("select 1 from workspaces where id = $1 for update", [validWorkspaceId]);

    const policyRow = (
      await tx.query<Row>(
        "select * from financial_policies where workspace_id = $1 order by version desc limit 1",
        [validWorkspaceId]
      )
    ).rows[0];
    if (!policyRow) throw new StoreError("not_found", "Workspace financial policy not found.");
    const policy = assertPolicyAllowsX402(policyRow);
    const requiredRoles = policy.requireHumanApproval ? APPROVERS : ([...APPROVERS, "operator"] as typeof APPROVERS);
    await requireRole(tx, userId, validWorkspaceId, requiredRoles);

    const paymentRow = (
      await tx.query<Row>(
        "select * from x402_payments where workspace_id = $1 and id = $2 for update",
        [validWorkspaceId, validPaymentId]
      )
    ).rows[0];
    if (!paymentRow) throw new StoreError("not_found", "x402 payment not found in this workspace.");

    const status = String(paymentRow.status);
    if (["settled", "settling", "uncertain", "failed", "cancelled", "verifying"].includes(status)) {
      throw new StoreError("conflict", `x402 payment cannot be settled from status '${status}'.`);
    }

    if (Date.parse(String(paymentRow.expires_at)) <= Date.now()) {
      await tx.query(
        "update x402_payments set status = 'failed', error = 'Payment challenge expired', updated_at = now() where id = $1",
        [validPaymentId]
      );
      return { abortCode: "conflict" as const, abortMessage: "x402 payment challenge has expired." };
    }

    const providerRow = (
      await tx.query<Row>(
        "select * from evidence_providers where workspace_id = $1 and id = $2 for update",
        [validWorkspaceId, paymentRow.provider_id]
      )
    ).rows[0];
    let provider: ReturnType<typeof assertProviderTrusted>;
    try {
      provider = assertProviderTrusted(providerRow, injectedTrust);
    } catch (err) {
      await tx.query(
        "update x402_payments set status = 'failed', error = $2, updated_at = now() where id = $1",
        [validPaymentId, err instanceof Error ? err.message : "Provider trust verification failed."]
      );
      return {
        abortCode: err instanceof StoreError ? err.code : ("forbidden" as const),
        abortMessage: err instanceof Error ? err.message : "Provider trust verification failed.",
      };
    }

    if (!addressesEqual(String(paymentRow.pay_to), provider.trustedPayTo)) {
      await tx.query(
        "update x402_payments set status = 'failed', error = 'payTo no longer matches trusted provider', updated_at = now() where id = $1",
        [validPaymentId]
      );
      return { abortCode: "forbidden" as const, abortMessage: "x402 payTo no longer matches trusted ENS address." };
    }

    const amountBig = BigInt(String(paymentRow.amount));
    if (amountBig > provider.maxPriceUsdc) {
      return { abortCode: "forbidden" as const, abortMessage: "x402 payment exceeds provider max_price_usdc." };
    }

    const objectiveId = paymentRow.objective_id ? String(paymentRow.objective_id) : null;
    let objRow: Row | undefined;
    if (objectiveId) {
      objRow = (
        await tx.query<Row>(
          "select max_intelligence_budget_usdc from objectives where workspace_id = $1 and id = $2 for update",
          [validWorkspaceId, objectiveId]
        )
      ).rows[0];
      if (!objRow) {
        return { abortCode: "not_found" as const, abortMessage: "Objective not found in this workspace." };
      }
    }

    const spent = await computeSpentIntelligenceUsdc(
      tx,
      validWorkspaceId,
      objectiveId,
      validPaymentId
    );
    if (spent.workspaceSpent + amountBig > policy.maxIntelligenceBudgetUsdc) {
      return { abortCode: "forbidden" as const, abortMessage: "x402 payment exceeds remaining workspace intelligence budget." };
    }
    if (objRow && spent.objectiveSpent + amountBig > BigInt(String(objRow.max_intelligence_budget_usdc))) {
      return { abortCode: "forbidden" as const, abortMessage: "x402 payment exceeds objective intelligence budget." };
    }

    let signedPayload: Record<string, unknown>;
    if (input.signedPaymentHeader !== undefined) {
      signedPayload = decodeBase64OrJsonObject(input.signedPaymentHeader, "PAYMENT-SIGNATURE");
    } else if (isPlainObject(paymentRow.payment_payload)) {
      signedPayload = paymentRow.payment_payload;
    } else {
      throw new StoreError("invalid", "Signed PAYMENT-SIGNATURE payload is required for settlement.");
    }

    validateSignedPaymentPayloadConsistency(signedPayload, {
      payTo: String(paymentRow.pay_to),
      amount: String(paymentRow.amount),
      network: String(paymentRow.network),
      scheme: String(paymentRow.scheme),
    });

    const authorizationId = paymentRow.authorization_id ? String(paymentRow.authorization_id) : randomUUID();
    const { rows } = await tx.query<Row>(
      `update x402_payments
       set status = 'verifying',
           authorization_id = $3,
           payment_payload = $4,
           requirements = jsonb_set(requirements, '{approvalStatus}', '"approved"'::jsonb, true),
           updated_at = now()
       where workspace_id = $1 and id = $2
       returning *`,
      [validWorkspaceId, validPaymentId, authorizationId, JSON.stringify(signedPayload)]
    );

    return {
      abortCode: null,
      payment: toPaymentRecord(rows[0]),
      signedPayload,
      serviceCategory: provider.serviceCategory,
    };
  });

  if (claim.abortCode) {
    throw new StoreError(claim.abortCode, claim.abortMessage);
  }

  const claimedPayment = claim.payment;
  const facilitatorUrl = resolveFacilitatorUrl(claimedPayment.facilitatorUrl);
  const reqObj: X402PaymentRequirement = {
    x402Version: Number((claimedPayment.requirements as Row)?.x402Version ?? 2),
    scheme: claimedPayment.scheme,
    network: claimedPayment.network,
    maxAmountRequired: claimedPayment.amount,
    asset: claimedPayment.asset,
    payTo: claimedPayment.payTo,
    maxTimeoutSeconds: Number((claimedPayment.requirements as Row)?.maxTimeoutSeconds ?? 60),
    resource: claimedPayment.endpoint,
    ...(isPlainObject((claimedPayment.requirements as Row)?.extra)
      ? { extra: (claimedPayment.requirements as Row).extra as Record<string, unknown> }
      : {}),
  };

  // Step 2: Strictly read-only /verify call against facilitator.
  let verifyResult: FacilitatorVerifyResult;
  try {
    verifyResult = await verifyWithFacilitator(facilitatorUrl, claim.signedPayload, reqObj, opts);
  } catch (err) {
    await transaction(db, userId, async (tx) => {
      await tx.query(
        "update x402_payments set status = 'failed', error = $2, updated_at = now() where id = $1 and status = 'verifying'",
        [validPaymentId, err instanceof Error ? err.message : "Facilitator /verify unavailable."]
      );
    }).catch(() => {});
    throw err;
  }

  if (!verifyResult.isValid) {
    const reason = verifyResult.invalidReason ?? "Facilitator /verify rejected payment signature.";
    await transaction(db, userId, async (tx) => {
      await tx.query(
        "update x402_payments set status = 'failed', error = $2, updated_at = now() where id = $1 and status = 'verifying'",
        [validPaymentId, reason]
      );
      await appendAuditInTx(tx, validWorkspaceId, {
        recordType: "evidence_acquisition",
        objectiveId: claimedPayment.objectiveId,
        payload: { action: "x402_verify_rejected", paymentId: validPaymentId, reason },
      });
    });
    throw new StoreError("invalid", reason);
  }

  // Step 3 (Tx 2): Transition to 'settling' AND persist audit_records BEFORE dispatching /settle.
  const preSettle = await transaction(db, userId, async (tx) => {
    await tx.query("select pg_advisory_xact_lock(hashtext($1))", [`x402:${validWorkspaceId}`]);
    await tx.query("select 1 from workspaces where id = $1 for update", [validWorkspaceId]);

    const policyRow = (
      await tx.query<Row>(
        "select * from financial_policies where workspace_id = $1 order by version desc limit 1",
        [validWorkspaceId]
      )
    ).rows[0];
    if (!policyRow) throw new StoreError("not_found", "Workspace financial policy not found.");
    const policy = assertPolicyAllowsX402(policyRow);

    const providerRow = (
      await tx.query<Row>(
        "select * from evidence_providers where workspace_id = $1 and id = $2 for update",
        [validWorkspaceId, claimedPayment.providerId]
      )
    ).rows[0];
    assertProviderTrusted(providerRow, injectedTrust);

    const currentRow = (
      await tx.query<Row>(
        "select * from x402_payments where workspace_id = $1 and id = $2 for update",
        [validWorkspaceId, validPaymentId]
      )
    ).rows[0];
    if (!currentRow || currentRow.status !== "verifying") {
      throw new StoreError("conflict", "Payment state changed concurrently prior to settlement.");
    }

    const objectiveId = currentRow.objective_id ? String(currentRow.objective_id) : claimedPayment.objectiveId;
    let objRow: Row | undefined;
    if (objectiveId) {
      objRow = (
        await tx.query<Row>(
          "select max_intelligence_budget_usdc from objectives where workspace_id = $1 and id = $2 for update",
          [validWorkspaceId, objectiveId]
        )
      ).rows[0];
      if (!objRow) {
        await tx.query(
          "update x402_payments set status = 'failed', error = 'Objective not found prior to settle', updated_at = now() where id = $1",
          [validPaymentId]
        );
        return {
          aborted: true as const,
          abortCode: "not_found" as const,
          abortMessage: "Objective not found in this workspace.",
        };
      }
    }

    const amountBig = BigInt(String(currentRow.amount));
    const spent = await computeSpentIntelligenceUsdc(tx, validWorkspaceId, objectiveId, validPaymentId);
    if (spent.workspaceSpent + amountBig > policy.maxIntelligenceBudgetUsdc) {
      await tx.query(
        "update x402_payments set status = 'failed', error = 'Intelligence budget exhausted prior to settle', updated_at = now() where id = $1",
        [validPaymentId]
      );
      return {
        aborted: true as const,
        abortCode: "forbidden" as const,
        abortMessage: "x402 payment exceeds remaining workspace intelligence budget.",
      };
    }
    if (objRow && spent.objectiveSpent + amountBig > BigInt(String(objRow.max_intelligence_budget_usdc))) {
      await tx.query(
        "update x402_payments set status = 'failed', error = 'Objective intelligence budget exhausted prior to settle', updated_at = now() where id = $1",
        [validPaymentId]
      );
      return {
        aborted: true as const,
        abortCode: "forbidden" as const,
        abortMessage: "x402 payment exceeds objective intelligence budget.",
      };
    }

    const { rows } = await tx.query<Row>(
      "update x402_payments set status = 'settling', updated_at = now() where id = $1 returning *",
      [validPaymentId]
    );
    const payment = toPaymentRecord(rows[0]);

    await appendAuditInTx(tx, validWorkspaceId, {
      recordType: "financial_authorization",
      objectiveId: payment.objectiveId,
      payload: {
        action: "x402_payment_settling",
        paymentId: payment.id,
        authorizationId: payment.authorizationId,
        amount: payment.amount,
        payTo: payment.payTo,
        nonce: payment.nonce,
        facilitatorUrl,
      },
    });
    await tx.query(
      `insert into agent_events (workspace_id, objective_id, stage, event_type, entity_type, entity_id, detail)
       values ($1, $2, 'investigate', 'x402_payment_settling', null, null, $3)`,
      [
        validWorkspaceId,
        payment.objectiveId,
        JSON.stringify({ paymentId: payment.id, amount: payment.amount, payTo: payment.payTo }),
      ]
    );
    return { aborted: false as const, payment };
  });

  if (preSettle.aborted) {
    throw new StoreError(preSettle.abortCode, preSettle.abortMessage);
  }

  // Step 4: Dispatch non-idempotent /settle call. Any timeout/ambiguous state MUST land in 'uncertain'.
  const settleResult = await settleWithFacilitator(facilitatorUrl, claim.signedPayload, reqObj, opts);

  const markUncertain = async (reason: string, txHash: string | null, rawResp: Record<string, unknown> | null) => {
    const payment = await transaction(db, userId, async (tx) => {
      const { rows } = await tx.query<Row>(
        `update x402_payments
         set status = 'uncertain',
             tx_hash = coalesce($2, tx_hash),
             payment_response = coalesce($3, payment_response),
             error = $4,
             updated_at = now()
         where workspace_id = $1 and id = $5 and status = 'settling'
         returning *`,
        [validWorkspaceId, txHash, rawResp ? JSON.stringify(rawResp) : null, reason, validPaymentId]
      );
      const updated = toPaymentRecord(rows[0]);
      await appendAuditInTx(tx, validWorkspaceId, {
        recordType: "recovery_decision",
        objectiveId: updated.objectiveId,
        payload: {
          action: "x402_payment_uncertain",
          paymentId: updated.id,
          txHash,
          reason,
        },
      });
      await tx.query(
        `insert into agent_events (workspace_id, objective_id, stage, event_type, entity_type, entity_id, detail)
         values ($1, $2, 'recover', 'x402_payment_uncertain', null, null, $3)`,
        [validWorkspaceId, updated.objectiveId, JSON.stringify({ paymentId: updated.id, txHash, reason })]
      );
      return updated;
    });
    return {
      payment,
      evidence: null,
      sanitization: null,
      ambiguous: true,
    } satisfies ExecuteX402PaymentResult;
  };

  if (settleResult.ambiguous) {
    return markUncertain(
      settleResult.errorReason ?? "Ambiguous facilitator settlement outcome.",
      settleResult.transaction,
      settleResult.raw
    );
  }

  if (!settleResult.success) {
    const reason = settleResult.errorReason ?? "Facilitator /settle declined payment.";
    await transaction(db, userId, async (tx) => {
      await tx.query(
        `update x402_payments
         set status = 'failed',
             payment_response = $2,
             error = $3,
             updated_at = now()
         where workspace_id = $1 and id = $4 and status = 'settling'`,
        [validWorkspaceId, settleResult.raw ? JSON.stringify(settleResult.raw) : null, reason, validPaymentId]
      );
      await appendAuditInTx(tx, validWorkspaceId, {
        recordType: "evidence_acquisition",
        objectiveId: preSettle.payment.objectiveId,
        payload: { action: "x402_settle_failed", paymentId: validPaymentId, reason },
      });
    });
    throw new StoreError("conflict", reason);
  }

  // Step 5: Replay intelligence request with PAYMENT-SIGNATURE header after successful /settle.
  const endpointUrl = await assertSafeExternalUrl(preSettle.payment.endpoint, Boolean(opts?.skipDns));
  const sigHeader = encodePaymentSignatureHeader(claim.signedPayload);
  let providerRes: Response;
  try {
    providerRes = await safeExternalFetch(
      endpointUrl,
      {
        method: "GET",
        headers: { Accept: "application/json", "PAYMENT-SIGNATURE": sigHeader },
      },
      opts
    );
  } catch (err) {
    return markUncertain(
      `Settled on facilitator (${settleResult.transaction}) but provider replay failed: ${err instanceof Error ? err.message : "network error"}.`,
      settleResult.transaction,
      settleResult.raw
    );
  }

  if (providerRes.status !== 200) {
    await providerRes.body?.cancel().catch(() => {});
    return markUncertain(
      `Settled on facilitator (${settleResult.transaction}) but provider returned HTTP ${providerRes.status}.`,
      settleResult.transaction,
      settleResult.raw
    );
  }

  const paymentRespHeader = providerRes.headers.get("payment-response");
  if (!paymentRespHeader) {
    await providerRes.body?.cancel().catch(() => {});
    return markUncertain(
      `Settled on facilitator (${settleResult.transaction}) but provider omitted PAYMENT-RESPONSE header.`,
      settleResult.transaction,
      settleResult.raw
    );
  }

  let parsedPaymentResp: ParsedPaymentResponse;
  try {
    parsedPaymentResp = parsePaymentResponseHeader(paymentRespHeader);
  } catch (err) {
    await providerRes.body?.cancel().catch(() => {});
    return markUncertain(
      `Settled on facilitator (${settleResult.transaction}) but provider PAYMENT-RESPONSE was malformed: ${err instanceof Error ? err.message : "invalid header"}.`,
      settleResult.transaction,
      settleResult.raw
    );
  }

  if (!parsedPaymentResp.success) {
    await providerRes.body?.cancel().catch(() => {});
    return markUncertain(
      `Provider PAYMENT-RESPONSE indicated unsuccessful settlement after /settle (${parsedPaymentResp.errorReason ?? "unknown"}).`,
      parsedPaymentResp.transaction ?? settleResult.transaction,
      parsedPaymentResp.raw
    );
  }

  const { buffer } = await readBoundedResponse(providerRes);
  const sanitized = sanitizeProviderPayload(buffer);
  const payloadObj = buildEvidencePayloadObject(sanitized);
  const contentHash = sha256Hex(Buffer.from(canonicalJson(payloadObj), "utf8"));
  const verificationStatus = sanitized.truncated || sanitized.flags.length > 0 ? "unverified" : "valid";
  const txHash = settleResult.transaction ?? parsedPaymentResp.transaction;

  // Step 6 (Tx 3): Persist evidence_records + finalize x402_payments.status = 'settled'.
  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, validWorkspaceId, requiredRolesForFinalize(claimedPayment));
    const current = (
      await tx.query<Row>(
        "select status from x402_payments where workspace_id = $1 and id = $2 for update",
        [validWorkspaceId, validPaymentId]
      )
    ).rows[0];
    if (!current || current.status !== "settling") {
      throw new StoreError("conflict", "Payment status changed unexpectedly prior to finalization.");
    }

    const evRows = (
      await tx.query<Row>(
        `insert into evidence_records (
           workspace_id, provider_id, objective_id, evidence_type, provenance, content_hash,
           cost_usdc, payment_ref, acquired_at, expires_at, verification_status, payload, schema_version
         )
         values ($1, $2, $3, $4, $5, $6, $7, $8, now(), now() + interval '15 minutes', $9, $10, 'x402-v2')
         returning *`,
        [
          validWorkspaceId,
          claimedPayment.providerId,
          claimedPayment.objectiveId,
          claim.serviceCategory,
          claimedPayment.endpoint,
          contentHash,
          claimedPayment.amount,
          `x402:${validPaymentId}`,
          verificationStatus,
          JSON.stringify(payloadObj),
        ]
      )
    ).rows;
    const evidence = toEvidenceRecord(evRows[0]);

    const { rows } = await tx.query<Row>(
      `update x402_payments
       set status = 'settled',
           evidence_id = $3,
           tx_hash = $4,
           payment_response = $5,
           error = null,
           updated_at = now()
       where workspace_id = $1 and id = $2
       returning *`,
      [validWorkspaceId, validPaymentId, evidence.id, txHash, JSON.stringify(parsedPaymentResp.raw)]
    );
    const payment = toPaymentRecord(rows[0]);

    await appendAuditInTx(tx, validWorkspaceId, {
      recordType: "evidence_acquisition",
      objectiveId: payment.objectiveId,
      payload: {
        action: "x402_payment_settled",
        paymentId: payment.id,
        evidenceId: evidence.id,
        txHash,
        amount: payment.amount,
        payTo: payment.payTo,
        contentHash,
        verificationStatus,
        sanitizationFlags: sanitized.flags,
      },
    });
    await tx.query(
      `insert into agent_events (workspace_id, objective_id, stage, event_type, entity_type, entity_id, detail)
       values ($1, $2, 'investigate', 'x402_evidence_acquired', 'evidence', $3, $4)`,
      [
        validWorkspaceId,
        payment.objectiveId,
        evidence.id,
        JSON.stringify({
          paymentId: payment.id,
          txHash,
          costUsdc: payment.amount,
          verificationStatus,
          flags: sanitized.flags,
        }),
      ]
    );

    return {
      payment,
      evidence,
      sanitization: { flags: sanitized.flags, truncated: sanitized.truncated },
      ambiguous: false,
    };
  });
}

function requiredRolesForFinalize(_payment: X402PaymentRecord) {
  void _payment;
  return [...APPROVERS, "operator"] as typeof APPROVERS;
}

/** Lists all x402 payments for a workspace alongside remaining intelligence budget accounting. */
export async function listX402Payments(db: Database, userId: string, workspaceId: string) {
  const validWorkspaceId = requireUuid(workspaceId, "workspace");
  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, validWorkspaceId, ALL_MEMBERS);
    const policyRow = (
      await tx.query<Row>(
        "select max_intelligence_budget_usdc from financial_policies where workspace_id = $1 order by version desc limit 1",
        [validWorkspaceId]
      )
    ).rows[0];
    const maxBudget = BigInt(String(policyRow?.max_intelligence_budget_usdc ?? "0"));
    const spent = await computeSpentIntelligenceUsdc(tx, validWorkspaceId);
    const remainingBudget = maxBudget > spent.workspaceSpent ? maxBudget - spent.workspaceSpent : BigInt(0);

    const { rows } = await tx.query<Row>(
      "select * from x402_payments where workspace_id = $1 order by created_at desc",
      [validWorkspaceId]
    );
    const payments = rows.map(toPaymentRecord);

    return {
      payments,
      maxIntelligenceBudgetUsdc: maxBudget.toString(),
      spentUsdc: spent.workspaceSpent.toString(),
      remainingBudgetUsdc: remainingBudget.toString(),
    };
  });
}

/** Retrieves a single x402 payment record and its linked evidence record (if settled). */
export async function getX402Payment(db: Database, userId: string, workspaceId: string, paymentId: string) {
  const validWorkspaceId = requireUuid(workspaceId, "workspace");
  const validPaymentId = requireUuid(paymentId, "payment");
  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, validWorkspaceId, ALL_MEMBERS);
    const { rows } = await tx.query<Row>(
      "select * from x402_payments where workspace_id = $1 and id = $2",
      [validWorkspaceId, validPaymentId]
    );
    if (!rows[0]) throw new StoreError("not_found", "x402 payment not found in this workspace.");
    const payment = toPaymentRecord(rows[0]);
    let evidence: EvidenceRecord | null = null;
    if (payment.evidenceId) {
      const evRow = (
        await tx.query<Row>(
          "select * from evidence_records where workspace_id = $1 and id = $2",
          [validWorkspaceId, payment.evidenceId]
        )
      ).rows[0];
      if (evRow) evidence = toEvidenceRecord(evRow);
    }
    return { payment, evidence };
  });
}
