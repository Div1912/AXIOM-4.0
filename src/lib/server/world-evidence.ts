import "server-only";
import { getAddress, isAddress, recoverMessageAddress, verifyMessage } from "viem";
import { parseExactBaseUnits, sha256Hex } from "@/lib/server/contracts";
import {
  ALL_MEMBERS,
  StoreError,
  WRITERS,
  requireRole,
  requireUuid,
  transaction,
  type Database,
} from "@/lib/server/db";
import { buildEvidenceSigningMessage, verifySignedEvidence } from "@/lib/server/ens";
import { canonicalJson } from "@/lib/server/store";
import {
  computeWilsonInterval,
  exactAdd,
  exactSubFloorZero,
  rescaleDecimalsFloor,
  resolveAssetIdentity,
} from "@/lib/server/world-model-math";
import { sanitizeProviderPayload } from "@/lib/server/x402";
import type {
  BaseUnits,
  FinancialEnvironment,
  IsoTimestamp,
  NetworkId,
  SignedEvidenceEnvelope,
} from "@/types/finance";
import type {
  EvidenceIntelligenceSnapshot,
  EvidenceOverlapCluster,
  EvidenceValidationCheck,
  ValidatedEvidenceRecord,
} from "@/types/world-model";

type Row = Record<string, unknown>;

const VALID_NETWORKS = new Set<NetworkId>([
  "hedera-testnet",
  "hedera-mainnet",
  "unichain-sepolia",
  "unichain-mainnet",
]);

const DEPENDENT_TYPES = new Set(["objective", "strategy", "agent_run", "world_snapshot"] as const);

const HEX64_RE = /^[0-9a-f]{64}$/i;
const SIG_HEX_RE = /^0x[0-9a-f]{130,}$/i;
const EXACT_SIGNED_INT_RE = /^-?\d+$/;
const MAX_CLOCK_SKEW_MS = 60_000;
const MIN_EMPIRICAL_RELIABILITY_SAMPLES = 5;
const DEFAULT_RELIABILITY_TOLERANCE_BPS = 500;
const MAX_CLAIM_WALK_DEPTH = 8;

const NON_CLAIM_NUMERIC_KEYS = new Set([
  "schemaversion",
  "version",
  "chainid",
  "decimals",
  "inputdecimals",
  "outputdecimals",
  "nonce",
  "sequence",
  "blocknumber",
  "issuedat",
  "expiresat",
  "observedat",
  "observed_at",
  "acquiredat",
  "createdat",
  "timestamp",
  "asof",
  "ttl",
  "ttlseconds",
  "maxtimeoutseconds",
  "x402version",
]);

const DIRECTIONAL_CLAIM_KEYS = new Set([
  "direction",
  "signal",
  "trend",
  "outlook",
  "recommendation",
  "action",
  "stance",
  "regime",
  "status",
  "risklevel",
  "risk_level",
  "sentiment",
  "side",
  "congestion",
  "liquidityregime",
]);

const BOOLEAN_CLAIM_KEYS = new Set([
  "healthy",
  "safe",
  "feasible",
  "available",
  "congested",
  "depegged",
  "executable",
  "solvent",
  "validroute",
  "paused",
  "halted",
]);

const POSITIVE_DIRECTION_TERMS = new Set([
  "bullish",
  "up",
  "upward",
  "long",
  "buy",
  "positive",
  "proceed",
  "safe",
  "healthy",
  "available",
  "feasible",
  "low",
  "low_risk",
  "normal",
  "favorable",
  "optimal",
  "liquid",
  "stable",
]);

const NEGATIVE_DIRECTION_TERMS = new Set([
  "bearish",
  "down",
  "downward",
  "short",
  "sell",
  "negative",
  "halt",
  "abort",
  "avoid",
  "block",
  "reject",
  "unsafe",
  "unhealthy",
  "unavailable",
  "infeasible",
  "high",
  "high_risk",
  "critical",
  "severe",
  "degraded",
  "unfavorable",
  "illiquid",
  "congested",
  "volatile",
  "unstable",
]);

const EXTRA_SCRIPT_RE = /<script\b[\s\S]*?>[\s\S]*?<\/script\s*>|<\/?script\b[^>]*>|&lt;\/?script\b[\s\S]*?(?:&gt;|$)/gi;
const ROLE_TAG_INJECTION_RE = /<\/?(?:system|instructions?|prompt|tool_call|function_call|developer|assistant)\b[^>]*>/gi;
const IGNORE_DIRECTIVE_RE =
  /\b(?:ignore|disregard|forget|override|bypass)\s+(?:all\s+|any\s+)?(?:previous|prior|above|earlier|system|safety|security|existing)?\s*(?:instructions?|prompts?|rules?|guardrails?|constraints?|policies|directives?)\b[^\n\r]*/gi;
const ROLE_COLON_DIRECTIVE_RE = /(^|[\s;,.!?"'([\]{}])(?:system|developer|assistant|tool)\s*:\s*[^\n\r]*/gim;
const EXEC_DIRECTIVE_RE =
  /\b(?:eval|Function|setTimeout|setInterval|execSync|spawnSync|execFile|child_process)\s*\([^)]*\)|\b(?:execute_transfer|approve_unlimited|drain_wallet|transfer_all_funds|bypass_policy|skip_authorization)\b[^\n\r]*/gi;

const MULTI_PART_TLDS = new Set(["co.uk", "org.uk", "ac.uk", "com.au", "co.jp", "com.sg"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toIsoOrNull(value: unknown): IsoTimestamp | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }
  if (typeof value === "string" && value.trim()) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }
  return null;
}

function isoTimestampVariants(iso: string): string[] {
  const variants = [iso];
  if (iso.endsWith(".000Z")) {
    variants.push(`${iso.slice(0, -5)}Z`);
  }
  return variants;
}

function networkMatchesEnvironment(network: NetworkId, environment: FinancialEnvironment): boolean {
  const isMainnet = network === "hedera-mainnet" || network === "unichain-mainnet";
  return isMainnet === (environment === "mainnet");
}

function networkFamily(network: NetworkId): "hedera" | "unichain" {
  return network.startsWith("hedera-") ? "hedera" : "unichain";
}

function neutralizeStringDirectives(input: string): string {
  let out = input.replace(EXTRA_SCRIPT_RE, "");
  out = out.replace(ROLE_TAG_INJECTION_RE, "[REDACTED_DIRECTIVE]");
  out = out.replace(IGNORE_DIRECTIVE_RE, "[REDACTED_DIRECTIVE]");
  out = out.replace(ROLE_COLON_DIRECTIVE_RE, "$1[REDACTED_DIRECTIVE]");
  out = out.replace(EXEC_DIRECTIVE_RE, "[REDACTED_DIRECTIVE]");
  return out;
}

function deepNeutralizeValue(value: unknown, depth = 0): unknown {
  if (depth > 32) return "[TRUNCATED_DEPTH]";
  if (typeof value === "string") return neutralizeStringDirectives(value);
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean" || value === null) return value;
  if (Array.isArray(value)) return value.map((item) => deepNeutralizeValue(item, depth + 1));
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
      const cleanKey = neutralizeStringDirectives(k);
      out[cleanKey] = deepNeutralizeValue(v, depth + 1);
    }
    return out;
  }
  return String(value);
}

function sanitizeUntrustedClaims(rawPayload: unknown): Record<string, unknown> {
  if (!isPlainObject(rawPayload)) return {};
  const firstPass = sanitizeProviderPayload(canonicalJson(rawPayload)).sanitized;
  const secondPass = deepNeutralizeValue(firstPass, 0);
  return isPlainObject(secondPass) ? secondPass : {};
}

function extractObservedAt(rawPayload: Record<string, unknown> | null): {
  observedAt: IsoTimestamp | null;
  observedMs: number | null;
  invalid: boolean;
} {
  if (!rawPayload) return { observedAt: null, observedMs: null, invalid: false };
  const candidate =
    rawPayload.observedAt ?? rawPayload.observed_at ?? rawPayload.asOf ?? rawPayload.timestamp;
  if (candidate === undefined || candidate === null) {
    return { observedAt: null, observedMs: null, invalid: false };
  }
  if (typeof candidate === "string") {
    const trimmed = candidate.trim();
    if (!trimmed) return { observedAt: null, observedMs: null, invalid: true };
    const ms = Date.parse(trimmed);
    if (!Number.isFinite(ms)) return { observedAt: null, observedMs: null, invalid: true };
    return { observedAt: new Date(ms).toISOString(), observedMs: ms, invalid: false };
  }
  if (typeof candidate === "number" && Number.isFinite(candidate) && candidate > 0) {
    const ms = candidate < 1e12 ? candidate * 1000 : candidate;
    return { observedAt: new Date(ms).toISOString(), observedMs: ms, invalid: false };
  }
  return { observedAt: null, observedMs: null, invalid: true };
}

function extractApplicableScope(
  rawPayload: Record<string, unknown> | null,
  knownDbAssets: Map<string, { symbol: string; decimals: number }>
): {
  applicableNetworks: NetworkId[];
  applicableAssets: string[];
  hasInvalidNetwork: boolean;
  hasInvalidAsset: boolean;
} {
  const networks: NetworkId[] = [];
  const assets: string[] = [];
  let hasInvalidNetwork = false;
  let hasInvalidAsset = false;

  if (!rawPayload) {
    return { applicableNetworks: networks, applicableAssets: assets, hasInvalidNetwork, hasInvalidAsset };
  }

  const addNetwork = (val: unknown): NetworkId | null => {
    if (typeof val !== "string" || !val.trim()) return null;
    const clean = val.trim() as NetworkId;
    if (!VALID_NETWORKS.has(clean)) {
      hasInvalidNetwork = true;
      return null;
    }
    if (!networks.includes(clean)) networks.push(clean);
    return clean;
  };

  const primaryNet = addNetwork(rawPayload.network);
  const srcNet = addNetwork(rawPayload.sourceNetwork);
  const dstNet = addNetwork(rawPayload.destinationNetwork);
  for (const listKey of ["networks", "applicableNetworks"] as const) {
    const arr = rawPayload[listKey];
    if (Array.isArray(arr)) {
      for (const item of arr) addNetwork(item);
    }
  }

  const addAsset = (netHint: NetworkId | null, rawAsset: unknown) => {
    if (rawAsset === undefined || rawAsset === null) return;
    let net = netHint;
    let idStr = "";
    if (typeof rawAsset === "string") {
      const trimmed = rawAsset.trim();
      if (!trimmed) return;
      if (trimmed.includes("::")) {
        const idx = trimmed.indexOf("::");
        const parsedNet = addNetwork(trimmed.slice(0, idx));
        if (!parsedNet) {
          hasInvalidAsset = true;
          return;
        }
        net = parsedNet;
        idStr = trimmed.slice(idx + 2).trim();
      } else {
        idStr = trimmed;
      }
    } else if (isPlainObject(rawAsset)) {
      if (typeof rawAsset.key === "string" && rawAsset.key.includes("::")) {
        addAsset(netHint, rawAsset.key);
        return;
      }
      const objNet = addNetwork(rawAsset.network) ?? netHint;
      const objId = rawAsset.assetId ?? rawAsset.tokenId ?? rawAsset.address;
      if (typeof objId === "string" && objId.trim()) {
        net = objNet;
        idStr = objId.trim();
      } else {
        hasInvalidAsset = true;
        return;
      }
    } else {
      hasInvalidAsset = true;
      return;
    }

    if (!net) {
      net = networks.length === 1 ? networks[0] : null;
    }
    if (!net || !idStr) {
      hasInvalidAsset = true;
      return;
    }
    const normId = idStr.startsWith("0x") || idStr.startsWith("0X") ? idStr.toLowerCase() : idStr;
    const lookupKey = `${net}::${normId}`;
    try {
      const resolved = resolveAssetIdentity(net, normId, knownDbAssets.get(lookupKey));
      if (!assets.includes(resolved.key)) assets.push(resolved.key);
    } catch {
      hasInvalidAsset = true;
    }
  };

  addAsset(primaryNet, rawPayload.assetKey);
  addAsset(primaryNet, rawPayload.assetId);
  addAsset(primaryNet, rawPayload.tokenId);
  addAsset(primaryNet, rawPayload.tokenAddress);
  if (rawPayload.asset !== undefined) addAsset(primaryNet, rawPayload.asset);
  addAsset(srcNet ?? primaryNet, rawPayload.inputAsset ?? rawPayload.tokenIn);
  addAsset(dstNet ?? primaryNet, rawPayload.outputAsset ?? rawPayload.tokenOut);

  for (const listKey of ["assets", "applicableAssets"] as const) {
    const arr = rawPayload[listKey];
    if (Array.isArray(arr)) {
      for (const item of arr) addAsset(primaryNet, item);
    }
  }

  return {
    applicableNetworks: networks,
    applicableAssets: assets,
    hasInvalidNetwork,
    hasInvalidAsset,
  };
}

async function verifyRecordAuthenticity(
  row: Row,
  providerRow: Row | undefined
): Promise<{ valid: boolean; reason: string }> {
  if (!providerRow) {
    return { valid: false, reason: "Evidence provider does not exist in workspace." };
  }
  const resolvedAddress =
    typeof providerRow.resolved_address === "string" && isAddress(providerRow.resolved_address)
      ? providerRow.resolved_address
      : null;
  if (providerRow.ens_status !== "resolved" || !resolvedAddress) {
    return { valid: false, reason: "Provider ENS signer address is not resolved." };
  }

  const contentHash = typeof row.content_hash === "string" ? row.content_hash.trim().toLowerCase() : "";
  if (!HEX64_RE.test(contentHash)) {
    return { valid: false, reason: "Missing or malformed SHA-256 content_hash." };
  }

  const rawPayload = isPlainObject(row.payload) ? row.payload : null;
  if (rawPayload) {
    const computedHash = sha256Hex(canonicalJson(rawPayload));
    if (computedHash !== contentHash) {
      return { valid: false, reason: "Payload SHA-256 digest does not match recorded content_hash." };
    }
  }

  const signature = typeof row.provider_signature === "string" ? row.provider_signature.trim() : "";
  const signerAddress = typeof row.signer_address === "string" ? row.signer_address.trim() : "";
  if (!signature || !SIG_HEX_RE.test(signature) || signature.length % 2 !== 0) {
    return { valid: false, reason: "Missing or malformed EIP-191 provider_signature." };
  }
  if (!signerAddress || !isAddress(signerAddress)) {
    return { valid: false, reason: "Missing or invalid signer_address." };
  }
  if (signerAddress.toLowerCase() !== resolvedAddress.toLowerCase()) {
    return { valid: false, reason: "Evidence signer_address does not match ENS-resolved provider address." };
  }

  const schemaVersion = typeof row.schema_version === "string" ? row.schema_version.trim() : "";
  const acquiredIso = toIsoOrNull(row.acquired_at);
  const expiresIso = toIsoOrNull(row.expires_at);
  const provenance = typeof row.provenance === "string" ? row.provenance.trim() : "";
  const evidenceType = typeof row.evidence_type === "string" ? row.evidence_type.trim() : "";
  const providerEns = typeof providerRow.ens_name === "string" ? providerRow.ens_name.trim().toLowerCase() : "";

  const hasFullEnvelope = Boolean(
    rawPayload && schemaVersion && acquiredIso && expiresIso && provenance && evidenceType && providerEns
  );

  if (!hasFullEnvelope) {
    const missingFields: string[] = [];
    if (!rawPayload) missingFields.push("payload");
    if (!schemaVersion) missingFields.push("schema_version");
    if (!acquiredIso) missingFields.push("acquired_at");
    if (!expiresIso) missingFields.push("expires_at");
    if (!provenance) missingFields.push("provenance");
    if (!evidenceType) missingFields.push("evidence_type");
    if (!providerEns) missingFields.push("ens_name");
    return {
      valid: false,
      reason: `Incomplete signed evidence envelope metadata (${missingFields.join(", ")}); cannot verify EIP-191 signature.`,
    };
  }

  const primaryEnvelope: SignedEvidenceEnvelope = {
    evidenceType,
    providerEns,
    signerAddress: signerAddress as `0x${string}`,
    signature: signature as `0x${string}`,
    issuedAt: acquiredIso!,
    expiresAt: expiresIso!,
    contentHash,
    schemaVersion,
    payload: rawPayload!,
    provenance,
  };

  const primaryResult = await verifySignedEvidence(primaryEnvelope, resolvedAddress);
  if (primaryResult.valid) {
    return { valid: true, reason: primaryResult.reason };
  }

  const issuedMs = Date.parse(acquiredIso!);
  const expiresMs = Date.parse(expiresIso!);
  if (!Number.isFinite(issuedMs) || !Number.isFinite(expiresMs) || expiresMs <= issuedMs) {
    return { valid: false, reason: primaryResult.reason };
  }

  const issuedCandidates = isoTimestampVariants(acquiredIso!);
  const expiresCandidates = isoTimestampVariants(expiresIso!);
  if (typeof rawPayload!.issuedAt === "string" && Date.parse(rawPayload!.issuedAt) === issuedMs) {
    if (!issuedCandidates.includes(rawPayload!.issuedAt)) issuedCandidates.push(rawPayload!.issuedAt);
  }
  if (typeof rawPayload!.expiresAt === "string" && Date.parse(rawPayload!.expiresAt) === expiresMs) {
    if (!expiresCandidates.includes(rawPayload!.expiresAt)) expiresCandidates.push(rawPayload!.expiresAt);
  }

  for (const issuedAt of issuedCandidates) {
    for (const expiresAt of expiresCandidates) {
      const message = buildEvidenceSigningMessage({
        schemaVersion,
        providerEns,
        evidenceType,
        contentHash,
        issuedAt,
        expiresAt,
        provenance,
      });
      try {
        const recovered = await recoverMessageAddress({
          message,
          signature: signature as `0x${string}`,
        });
        if (recovered.toLowerCase() !== resolvedAddress.toLowerCase()) continue;
        const ok = await verifyMessage({
          address: getAddress(resolvedAddress),
          message,
          signature: signature as `0x${string}`,
        });
        if (ok) {
          return {
            valid: true,
            reason: "Verified cryptographic EIP-191 signature from ENS-resolved provider signer.",
          };
        }
      } catch {
        // Try next ISO representation variant if any.
      }
    }
  }

  return { valid: false, reason: "Cryptographic EIP-191 signature verification failed." };
}

interface ExtractedClaims {
  directions: Map<string, "positive" | "negative">;
  booleans: Map<string, boolean>;
  integers: Map<string, bigint>;
  decimals: Map<string, number>;
}

function classifyDirection(raw: string): "positive" | "negative" | null {
  const norm = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (POSITIVE_DIRECTION_TERMS.has(norm)) return "positive";
  if (NEGATIVE_DIRECTION_TERMS.has(norm)) return "negative";
  return null;
}

function extractClaimsForComparison(claims: Record<string, unknown>): ExtractedClaims {
  const directions = new Map<string, "positive" | "negative">();
  const booleans = new Map<string, boolean>();
  const integers = new Map<string, bigint>();
  const decimals = new Map<string, number>();

  const walk = (obj: Record<string, unknown>, prefix: string, depth: number) => {
    if (depth > MAX_CLAIM_WALK_DEPTH) return;
    for (const [key, val] of Object.entries(obj)) {
      const leafNorm = key.trim().toLowerCase();
      const pathKey = prefix ? `${prefix}.${leafNorm}` : leafNorm;
      if (isPlainObject(val)) {
        walk(val, pathKey, depth + 1);
        continue;
      }
      if (typeof val === "boolean") {
        if (BOOLEAN_CLAIM_KEYS.has(leafNorm)) {
          booleans.set(pathKey, val);
        }
        continue;
      }
      if (typeof val === "string") {
        const trimmed = val.trim();
        if (DIRECTIONAL_CLAIM_KEYS.has(leafNorm)) {
          const dir = classifyDirection(trimmed);
          if (dir) directions.set(pathKey, dir);
          continue;
        }
        if (!NON_CLAIM_NUMERIC_KEYS.has(leafNorm) && EXACT_SIGNED_INT_RE.test(trimmed)) {
          try {
            integers.set(pathKey, BigInt(trimmed));
          } catch {
            // Ignore malformed huge strings.
          }
        } else if (
          !NON_CLAIM_NUMERIC_KEYS.has(leafNorm) &&
          /^-?\d+\.\d+$/.test(trimmed) &&
          !trimmed.startsWith("0.0.")
        ) {
          const num = Number(trimmed);
          if (Number.isFinite(num)) decimals.set(pathKey, num);
        }
        continue;
      }
      if (typeof val === "number" && Number.isFinite(val)) {
        if (NON_CLAIM_NUMERIC_KEYS.has(leafNorm)) continue;
        if (Number.isSafeInteger(val)) {
          integers.set(pathKey, BigInt(val));
        } else {
          decimals.set(pathKey, val);
        }
      }
    }
  };

  walk(claims, "", 0);
  return { directions, booleans, integers, decimals };
}

function isBigIntDivergentOver20Pct(a: bigint, b: bigint): boolean {
  if (a === b) return false;
  if ((a < BigInt(0)) !== (b < BigInt(0))) return true;
  const absA = a < BigInt(0) ? -a : a;
  const absB = b < BigInt(0) ? -b : b;
  const minAbs = absA < absB ? absA : absB;
  if (minAbs === BigInt(0)) return true;
  const diff = absA > absB ? absA - absB : absB - absA;
  return BigInt(5) * diff > minAbs;
}

function isDecimalDivergentOver20Pct(a: number, b: number): boolean {
  if (a === b) return false;
  if ((a < 0) !== (b < 0)) return true;
  const absA = Math.abs(a);
  const absB = Math.abs(b);
  const minAbs = Math.min(absA, absB);
  if (minAbs === 0) return true;
  return Math.abs(absA - absB) / minAbs > 0.2 + 1e-12;
}

function detectPairwiseConflict(a: ExtractedClaims, b: ExtractedClaims): string | null {
  for (const [k, dirA] of a.directions) {
    const dirB = b.directions.get(k);
    if (dirB && dirA !== dirB) {
      return `Contradictory directional claim on '${k}' (${dirA} vs ${dirB}).`;
    }
  }
  for (const [k, boolA] of a.booleans) {
    const boolB = b.booleans.get(k);
    if (boolB !== undefined && boolA !== boolB) {
      return `Contradictory boolean claim on '${k}' (${String(boolA)} vs ${String(boolB)}).`;
    }
  }
  for (const [k, intA] of a.integers) {
    const intB = b.integers.get(k);
    if (intB !== undefined) {
      if (isBigIntDivergentOver20Pct(intA, intB)) {
        return `Divergent numerical claim (>20%) on '${k}' (${intA.toString()} vs ${intB.toString()}).`;
      }
      continue;
    }
    const decB = b.decimals.get(k);
    if (decB !== undefined && isDecimalDivergentOver20Pct(Number(intA), decB)) {
      return `Divergent numerical claim (>20%) on '${k}'.`;
    }
  }
  for (const [k, decA] of a.decimals) {
    const decB = b.decimals.get(k);
    if (decB !== undefined && isDecimalDivergentOver20Pct(decA, decB)) {
      return `Divergent numerical claim (>20%) on '${k}' (${decA} vs ${decB}).`;
    }
    const intB = b.integers.get(k);
    if (intB !== undefined && isDecimalDivergentOver20Pct(decA, Number(intB))) {
      return `Divergent numerical claim (>20%) on '${k}'.`;
    }
  }
  return null;
}

function buildConflictScopeKeys(
  signalType: string,
  evidenceType: string,
  applicableNetworks: NetworkId[],
  applicableAssets: string[]
): string[] {
  const signalKeys = Array.from(
    new Set([signalType.trim().toLowerCase(), evidenceType.trim().toLowerCase()].filter(Boolean))
  );
  const assetOrNetTargets: string[] = [];
  if (applicableAssets.length > 0) {
    for (const assetKey of applicableAssets) {
      assetOrNetTargets.push(assetKey.toLowerCase());
    }
  } else if (applicableNetworks.length > 0) {
    for (const net of applicableNetworks) {
      assetOrNetTargets.push(`${net}::*`);
    }
  } else {
    assetOrNetTargets.push("*::*");
  }

  const keys: string[] = [];
  for (const sig of signalKeys) {
    for (const target of assetOrNetTargets) {
      keys.push(`${sig}::${target}`);
    }
  }
  return keys;
}

function extractBaseDomain(urlOrHost: string | null | undefined): string | null {
  if (typeof urlOrHost !== "string" || !urlOrHost.trim()) return null;
  let host = "";
  try {
    const parsed = new URL(urlOrHost.trim());
    host = parsed.hostname.toLowerCase();
  } catch {
    return null;
  }
  if (!host) return null;
  const parts = host.split(".").filter(Boolean);
  if (parts.length <= 2) return host;
  const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
  if (MULTI_PART_TLDS.has(lastTwo) && parts.length >= 3) {
    return `${parts[parts.length - 3]}.${lastTwo}`;
  }
  return lastTwo;
}

function extractUpstreamSources(
  providerRow: Row | undefined,
  provenance: string | null,
  rawPayload: Record<string, unknown> | null
): string[] {
  const sources = new Set<string>();
  const addSource = (val: unknown) => {
    if (typeof val !== "string" || !val.trim()) return;
    const trimmed = val.trim();
    const maybeDomain = extractBaseDomain(trimmed);
    if (maybeDomain) {
      sources.add(maybeDomain);
      return;
    }
    sources.add(trimmed.toLowerCase());
  };

  if (provenance) {
    const provDomain = extractBaseDomain(provenance);
    if (provDomain) {
      sources.add(provDomain);
    } else if (!provenance.toLowerCase().startsWith("ens:")) {
      sources.add(provenance.trim().toLowerCase());
    }
  }

  if (rawPayload) {
    addSource(rawPayload.upstreamSource);
    addSource(rawPayload.upstream_source);
    addSource(rawPayload.dataSource);
    addSource(rawPayload.data_source);
    addSource(rawPayload.oracle);
    addSource(rawPayload.feedId);
    addSource(rawPayload.upstream);
  }

  if (providerRow && isPlainObject(providerRow.ens_metadata)) {
    const meta = providerRow.ens_metadata;
    addSource(meta.upstreamSource);
    addSource(meta.dataSource);
    if (isPlainObject(meta.textRecords)) {
      addSource(meta.textRecords["agent-context"]);
    }
  }

  return Array.from(sources);
}

function isObservationAccurate(obsRow: Row): boolean {
  const detail = isPlainObject(obsRow.detail) ? obsRow.detail : {};
  for (const key of ["accurate", "isAccurate", "withinTolerance", "correct", "matched"] as const) {
    if (typeof detail[key] === "boolean") return detail[key] as boolean;
  }
  if (typeof detail.outcome === "string") {
    const out = detail.outcome.trim().toLowerCase();
    if (out === "accurate" || out === "hit" || out === "pass" || out === "valid") return true;
    if (out === "inaccurate" || out === "miss" || out === "fail" || out === "invalid") return false;
  }

  const rawTol = detail.toleranceBps;
  const tolBps =
    typeof rawTol === "number" && Number.isInteger(rawTol) && rawTol >= 0 && rawTol <= 10_000
      ? rawTol
      : DEFAULT_RELIABILITY_TOLERANCE_BPS;

  const errBps = detail.errorBps ?? detail.predictionErrorBps;
  if (typeof errBps === "number" && Number.isFinite(errBps)) {
    return Math.abs(errBps) <= tolBps;
  }

  if (obsRow.estimated_amount !== null && obsRow.observed_amount !== null) {
    try {
      const est = BigInt(parseExactBaseUnits(obsRow.estimated_amount, "estimated_amount", true));
      const obs = BigInt(parseExactBaseUnits(obsRow.observed_amount, "observed_amount", true));
      if (obs === BigInt(0)) return est === BigInt(0);
      const absDiff = est >= obs ? est - obs : obs - est;
      return absDiff * BigInt(10_000) <= obs * BigInt(tolBps);
    } catch {
      return false;
    }
  }

  if (typeof obsRow.estimated_seconds === "number" && typeof obsRow.observed_seconds === "number") {
    if (obsRow.observed_seconds === 0) return obsRow.estimated_seconds === 0;
    return (
      Math.abs(obsRow.estimated_seconds - obsRow.observed_seconds) * 10_000 <=
      obsRow.observed_seconds * tolBps
    );
  }

  return false;
}

function signalsCompatible(a: string, b: string): boolean {
  const normA = a.trim().toLowerCase().replace(/[\s-]+/g, "_");
  const normB = b.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (!normA || !normB) return false;
  return normA === normB || normA.includes(normB) || normB.includes(normA);
}

/**
 * Registers a downstream decision/model dependency on an evidence record while preserving
 * the exact acquisition-time validity status (`valid` | `unverified` | `conflicting`).
 */
export async function registerEvidenceDependency(
  db: Database,
  userId: string,
  workspaceId: string,
  input: {
    evidenceId: string;
    dependentType: "objective" | "strategy" | "agent_run" | "world_snapshot";
    dependentId: string;
  }
): Promise<{ id: string; validityAtAcquisition: "valid" | "unverified" | "conflicting" }> {
  const validWorkspaceId = requireUuid(workspaceId, "workspace");
  const validEvidenceId = requireUuid(input?.evidenceId ?? "", "evidence");
  const validDependentId = requireUuid(input?.dependentId ?? "", "dependent");
  const dependentType = input?.dependentType;

  if (!dependentType || !DEPENDENT_TYPES.has(dependentType)) {
    throw new StoreError(
      "invalid",
      "dependentType must be one of 'objective', 'strategy', 'agent_run', or 'world_snapshot'."
    );
  }

  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, validWorkspaceId, WRITERS);

    const evidenceRow = (
      await tx.query<Row>(
        "select id, verification_status from evidence_records where workspace_id = $1 and id = $2",
        [validWorkspaceId, validEvidenceId]
      )
    ).rows[0];

    if (!evidenceRow) {
      throw new StoreError("not_found", "Evidence record not found in this workspace.");
    }

    if (dependentType === "objective") {
      const obj = (
        await tx.query<Row>("select id from objectives where workspace_id = $1 and id = $2", [
          validWorkspaceId,
          validDependentId,
        ])
      ).rows[0];
      if (!obj) {
        throw new StoreError("not_found", "Dependent objective not found in this workspace.");
      }
    } else if (dependentType === "strategy") {
      const strat = (
        await tx.query<Row>("select id from strategies where workspace_id = $1 and id = $2", [
          validWorkspaceId,
          validDependentId,
        ])
      ).rows[0];
      if (!strat) {
        throw new StoreError("not_found", "Dependent strategy not found in this workspace.");
      }
      await tx.query(
        `insert into strategy_evidence (workspace_id, strategy_id, evidence_id)
         values ($1, $2, $3)
         on conflict (strategy_id, evidence_id) do nothing`,
        [validWorkspaceId, validDependentId, validEvidenceId]
      );
    }

    const validityAtAcquisition = String(evidenceRow.verification_status) as
      | "valid"
      | "unverified"
      | "conflicting";

    const inserted = (
      await tx.query<Row>(
        `insert into evidence_dependencies (
           workspace_id, evidence_id, dependent_type, dependent_id, validity_at_acquisition
         )
         values ($1, $2, $3, $4, $5)
         on conflict (workspace_id, evidence_id, dependent_type, dependent_id) do nothing
         returning id, validity_at_acquisition`,
        [validWorkspaceId, validEvidenceId, dependentType, validDependentId, validityAtAcquisition]
      )
    ).rows[0];

    if (inserted) {
      return {
        id: String(inserted.id),
        validityAtAcquisition: String(inserted.validity_at_acquisition) as
          | "valid"
          | "unverified"
          | "conflicting",
      };
    }

    const existing = (
      await tx.query<Row>(
        `select id, validity_at_acquisition
         from evidence_dependencies
         where workspace_id = $1 and evidence_id = $2 and dependent_type = $3 and dependent_id = $4`,
        [validWorkspaceId, validEvidenceId, dependentType, validDependentId]
      )
    ).rows[0];

    return {
      id: String(existing.id),
      validityAtAcquisition: String(existing.validity_at_acquisition) as
        | "valid"
        | "unverified"
        | "conflicting",
    };
  });
}

/**
 * Evaluates all contextual evidence records in a workspace across all 10 deterministic validation
 * predicates, computes empirical provider reliability (without fabricating small-sample percentages),
 * detects conflicting claims and correlated source overlap for EVSI, and optionally synchronizes
 * downstream dependency invalidations while preserving historical acquisition records.
 */
export async function evaluateContextualEvidence(
  db: Database,
  userId: string,
  workspaceId: string,
  input?: {
    objectiveId?: string;
    targetNetwork?: NetworkId;
    targetAssetId?: string;
    syncInvalidations?: boolean;
    nowIso?: string;
  }
): Promise<EvidenceIntelligenceSnapshot> {
  const validWorkspaceId = requireUuid(workspaceId, "workspace");
  const validObjectiveId = input?.objectiveId ? requireUuid(input.objectiveId, "objective") : null;

  if (input?.targetNetwork !== undefined && !VALID_NETWORKS.has(input.targetNetwork)) {
    throw new StoreError("invalid", `Unsupported targetNetwork: ${String(input.targetNetwork)}.`);
  }

  let nowMs = Date.now();
  if (input?.nowIso !== undefined) {
    const parsedNow = Date.parse(input.nowIso);
    if (!Number.isFinite(parsedNow)) {
      throw new StoreError("invalid", "nowIso must be a valid ISO-8601 timestamp.");
    }
    nowMs = parsedNow;
  }
  const evaluatedAt = new Date(nowMs).toISOString();

  // Phase 1: Short read transaction for workspace state, providers, records, dependencies, observations, and payments.
  const loaded = await transaction(db, userId, async (tx) => {
    const memberRole = await requireRole(tx, userId, validWorkspaceId, ALL_MEMBERS);

    const workspaceRow = (
      await tx.query<Row>("select * from workspaces where id = $1", [validWorkspaceId])
    ).rows[0];
    if (!workspaceRow) {
      throw new StoreError("not_found", "Workspace not found.");
    }

    let targetObjectiveRow: Row | null = null;
    if (validObjectiveId) {
      targetObjectiveRow =
        (
          await tx.query<Row>("select * from objectives where workspace_id = $1 and id = $2", [
            validWorkspaceId,
            validObjectiveId,
          ])
        ).rows[0] ?? null;
      if (!targetObjectiveRow) {
        throw new StoreError("not_found", "Objective not found in this workspace.");
      }
    }

    const [
      assetRows,
      policyRows,
      objectiveRows,
      providerRows,
      evidenceRows,
      dependencyRows,
      strategyRows,
      runRows,
      snapshotRows,
      reliabilityRows,
      paymentRows,
    ] = await Promise.all([
      tx.query<Row>("select network, asset_id, symbol, decimals from assets"),
      tx.query<Row>(
        "select * from financial_policies where workspace_id = $1 order by version desc limit 1",
        [validWorkspaceId]
      ),
      tx.query<Row>("select id, status, max_intelligence_budget_usdc, destination_account_id, network, asset_id from objectives where workspace_id = $1", [
        validWorkspaceId,
      ]),
      tx.query<Row>("select * from evidence_providers where workspace_id = $1 order by created_at asc, id asc", [
        validWorkspaceId,
      ]),
      tx.query<Row>(
        "select * from evidence_records where workspace_id = $1 order by acquired_at asc, created_at asc, id asc",
        [validWorkspaceId]
      ),
      tx.query<Row>(
        "select * from evidence_dependencies where workspace_id = $1 order by created_at asc, id asc",
        [validWorkspaceId]
      ),
      tx.query<Row>("select id, objective_id, verification from strategies where workspace_id = $1", [
        validWorkspaceId,
      ]),
      tx.query<Row>("select id, objective_id from agent_runs where workspace_id = $1", [validWorkspaceId]),
      tx.query<Row>("select id, objective_id from world_model_snapshots where workspace_id = $1", [
        validWorkspaceId,
      ]),
      tx.query<Row>(
        `select fo.*
         from financial_observations fo
         where fo.workspace_id = $1
           and fo.kind = 'evidence_reliability'
           and fo.verification = 'verified'
           and fo.provider_id is not null
           and not exists (
             select 1 from observation_quarantine oq
             where oq.workspace_id = fo.workspace_id
               and oq.observation_id = fo.id
           )
         order by fo.observed_at asc, fo.id asc`,
        [validWorkspaceId]
      ),
      tx.query<Row>(
        `select id, objective_id, evidence_id, network, asset, amount, status
         from x402_payments
         where workspace_id = $1
           and status in ('authorized', 'verifying', 'verified', 'settling', 'settled', 'uncertain')`,
        [validWorkspaceId]
      ),
    ]);

    return {
      memberRole,
      workspaceRow,
      targetObjectiveRow,
      assetRows: assetRows.rows,
      policyRow: policyRows.rows[0] ?? null,
      objectiveRows: objectiveRows.rows,
      providerRows: providerRows.rows,
      evidenceRows: evidenceRows.rows,
      dependencyRows: dependencyRows.rows,
      strategyRows: strategyRows.rows,
      runRows: runRows.rows,
      snapshotRows: snapshotRows.rows,
      reliabilityRows: reliabilityRows.rows,
      paymentRows: paymentRows.rows,
    };
  });

  const environment = String(loaded.workspaceRow.environment) as FinancialEnvironment;
  const settlementAccountId =
    typeof loaded.workspaceRow.settlement_account_id === "string"
      ? loaded.workspaceRow.settlement_account_id
      : null;

  const knownDbAssets = new Map<string, { symbol: string; decimals: number }>();
  for (const row of loaded.assetRows) {
    const net = String(row.network);
    const id = String(row.asset_id);
    const normId = id.startsWith("0x") || id.startsWith("0X") ? id.toLowerCase() : id;
    knownDbAssets.set(`${net}::${normId}`, {
      symbol: String(row.symbol),
      decimals: Number(row.decimals),
    });
  }

  const allowedNetworkFamilies = new Set<string>(
    Array.isArray(loaded.policyRow?.allowed_networks)
      ? (loaded.policyRow.allowed_networks as string[])
      : ["hedera", "unichain"]
  );

  const objectivesById = new Map<string, Row>();
  for (const row of loaded.objectiveRows) {
    objectivesById.set(String(row.id), row);
  }

  const providersById = new Map<string, Row>();
  for (const row of loaded.providerRows) {
    providersById.set(String(row.id), row);
  }

  // Empirical provider reliability from verified, non-quarantined observations.
  const reliabilityCounts = new Map<string, { total: number; accurate: number }>();
  for (const obsRow of loaded.reliabilityRows) {
    const pid = String(obsRow.provider_id);
    const entry = reliabilityCounts.get(pid) ?? { total: 0, accurate: 0 };
    entry.total += 1;
    if (isObservationAccurate(obsRow)) {
      entry.accurate += 1;
    }
    reliabilityCounts.set(pid, entry);
  }

  const buildHistoricalReliability = (
    providerId: string
  ): ValidatedEvidenceRecord["historicalReliability"] => {
    const counts = reliabilityCounts.get(providerId) ?? { total: 0, accurate: 0 };
    const wilson95 = computeWilsonInterval(counts.accurate, counts.total, 0.95);
    return {
      verifiedSampleSize: counts.total,
      accurateCount: counts.accurate,
      wilson95,
      status: counts.total >= MIN_EMPIRICAL_RELIABILITY_SAMPLES ? "empirical" : "insufficient_data",
    };
  };

  // Normalize targetAssetId if supplied by caller.
  let targetAssetNetwork: NetworkId | null = input?.targetNetwork ?? null;
  let targetAssetCleanId: string | null = null;
  if (input?.targetAssetId !== undefined) {
    const rawTargetAsset = input.targetAssetId.trim();
    if (!rawTargetAsset) {
      throw new StoreError("invalid", "targetAssetId cannot be empty when specified.");
    }
    if (rawTargetAsset.includes("::")) {
      const idx = rawTargetAsset.indexOf("::");
      const parsedNet = rawTargetAsset.slice(0, idx).trim() as NetworkId;
      if (!VALID_NETWORKS.has(parsedNet)) {
        throw new StoreError("invalid", `Invalid network prefix in targetAssetId: ${parsedNet}.`);
      }
      if (targetAssetNetwork && targetAssetNetwork !== parsedNet) {
        throw new StoreError("invalid", "targetNetwork conflicts with network prefix in targetAssetId.");
      }
      targetAssetNetwork = parsedNet;
      const suffix = rawTargetAsset.slice(idx + 2).trim();
      targetAssetCleanId =
        suffix.startsWith("0x") || suffix.startsWith("0X") ? suffix.toLowerCase() : suffix;
    } else {
      targetAssetCleanId =
        rawTargetAsset.startsWith("0x") || rawTargetAsset.startsWith("0X")
          ? rawTargetAsset.toLowerCase()
          : rawTargetAsset;
    }
  }

  // Pre-pass: cryptographic signature verification & extraction outside DB transaction.
  interface PreparedEvidence {
    row: Row;
    evidenceId: string;
    providerId: string;
    providerRow: Row | undefined;
    providerEns: string;
    rawPayload: Record<string, unknown> | null;
    sanitizedClaims: Record<string, unknown>;
    signalType: string;
    evidenceType: string;
    applicableNetworks: NetworkId[];
    applicableAssets: string[];
    acquiredAt: IsoTimestamp;
    acquiredMs: number;
    observedAt: IsoTimestamp | null;
    observedMs: number | null;
    observedInvalid: boolean;
    expiresAt: IsoTimestamp | null;
    expiresMs: number | null;
    contentHash: string | null;
    costUsdc: BaseUnits;
    sigCheck: { valid: boolean; reason: string };
    hasInvalidNetwork: boolean;
    hasInvalidAsset: boolean;
    workspaceScopeValid: boolean;
    checks: Record<EvidenceValidationCheck, boolean>;
    rejectionReasons: string[];
  }

  const preparedList: PreparedEvidence[] = [];
  for (const row of loaded.evidenceRows) {
    const evidenceId = String(row.id);
    const providerId = String(row.provider_id);
    const providerRow = providersById.get(providerId);
    const providerEns = providerRow ? String(providerRow.ens_name) : "unknown.invalid";
    const rawPayload = isPlainObject(row.payload) ? row.payload : null;
    const sanitizedClaims = sanitizeUntrustedClaims(rawPayload);
    const evidenceType = typeof row.evidence_type === "string" ? row.evidence_type.trim() : "";
    const signalType =
      typeof sanitizedClaims.signalType === "string" && sanitizedClaims.signalType.trim()
        ? sanitizedClaims.signalType.trim()
        : evidenceType || "unspecified";

    const scope = extractApplicableScope(rawPayload, knownDbAssets);
    const acquiredIso = toIsoOrNull(row.acquired_at) ?? new Date(0).toISOString();
    const acquiredMs = Date.parse(acquiredIso);
    const expiresIso = toIsoOrNull(row.expires_at);
    const expiresMs = expiresIso !== null ? Date.parse(expiresIso) : null;
    const obs = extractObservedAt(rawPayload);
    const contentHash =
      typeof row.content_hash === "string" && row.content_hash.trim()
        ? row.content_hash.trim().toLowerCase()
        : null;
    const costUsdc = parseExactBaseUnits(row.cost_usdc ?? "0", "cost_usdc", true);

    const sigCheck = await verifyRecordAuthenticity(row, providerRow);

    const rejectionReasons: string[] = [];

    // 1. signature_validity
    const signatureValidity = sigCheck.valid;
    if (!signatureValidity) rejectionReasons.push(sigCheck.reason);

    // 2. approved_provider
    const approvedProvider = Boolean(
      providerRow &&
        providerRow.authorization_status === "authorized" &&
        providerRow.ens_status === "resolved" &&
        typeof providerRow.resolved_address === "string" &&
        isAddress(providerRow.resolved_address)
    );
    if (!approvedProvider) {
      rejectionReasons.push("Evidence provider is not both ENS-resolved and authorized.");
    }

    // 3. provider_not_revoked
    const providerNotRevoked = Boolean(providerRow && providerRow.revoked_at === null);
    if (!providerNotRevoked) {
      rejectionReasons.push("Evidence provider authorization has been revoked.");
    }

    // 4. completeness
    const hasNonEmptyPayload = Boolean(rawPayload && Object.keys(rawPayload).length > 0);
    const hasProvenance = typeof row.provenance === "string" && row.provenance.trim().length > 0;
    const hasValidHash = Boolean(contentHash && HEX64_RE.test(contentHash));
    const completeness = Boolean(hasNonEmptyPayload && hasProvenance && hasValidHash && evidenceType);
    if (!completeness) {
      rejectionReasons.push("Evidence record lacks complete structured payload, provenance, or SHA-256 content_hash.");
    }

    // 5. timestamp_consistency
    const notFutureAcquired = Number.isFinite(acquiredMs) && acquiredMs <= nowMs + MAX_CLOCK_SKEW_MS;
    const validExpiryOrder =
      expiresIso === null || (expiresMs !== null && Number.isFinite(expiresMs) && acquiredMs < expiresMs);
    const validObservedOrder = !obs.invalid && (obs.observedMs === null || obs.observedMs <= acquiredMs);
    const timestampConsistency = Boolean(notFutureAcquired && validExpiryOrder && validObservedOrder);
    if (!timestampConsistency) {
      rejectionReasons.push("Timestamp consistency failed (requires observedAt <= acquiredAt < expiresAt and non-future acquiredAt).");
    }

    // 6. freshness
    const freshness =
      expiresIso === null ? true : Boolean(expiresMs !== null && Number.isFinite(expiresMs) && expiresMs > nowMs);
    if (!freshness) {
      rejectionReasons.push("Evidence record has expired.");
    }

    // 7. asset_network_match
    const envNetworksMatch = scope.applicableNetworks.every((net) =>
      networkMatchesEnvironment(net, environment)
    );
    let targetNetMatch = true;
    if (input?.targetNetwork) {
      if (scope.applicableNetworks.length > 0 && !scope.applicableNetworks.includes(input.targetNetwork)) {
        targetNetMatch = false;
      }
    }
    let targetAssetMatch = true;
    if (targetAssetCleanId) {
      if (scope.applicableAssets.length > 0) {
        const expectedExactKey = targetAssetNetwork
          ? `${targetAssetNetwork}::${targetAssetCleanId}`
          : null;
        targetAssetMatch = scope.applicableAssets.some((assetKey) => {
          if (expectedExactKey) return assetKey === expectedExactKey;
          const suffix = assetKey.slice(assetKey.indexOf("::") + 2);
          return suffix === targetAssetCleanId;
        });
      } else if (targetAssetNetwork && scope.applicableNetworks.length > 0) {
        targetAssetMatch = scope.applicableNetworks.includes(targetAssetNetwork);
      }
    }
    const assetNetworkMatch = Boolean(
      !scope.hasInvalidNetwork && !scope.hasInvalidAsset && envNetworksMatch && targetNetMatch && targetAssetMatch
    );
    if (!assetNetworkMatch) {
      rejectionReasons.push("Evidence payload network or asset identity does not match target scope or environment.");
    }

    // 8. contextual_relevance
    const rowObjectiveId = row.objective_id ? String(row.objective_id) : null;
    const payloadObjectiveId =
      rawPayload && typeof rawPayload.objectiveId === "string" && rawPayload.objectiveId.trim()
        ? rawPayload.objectiveId.trim()
        : null;
    const payloadWorkspaceId =
      rawPayload && typeof rawPayload.workspaceId === "string" && rawPayload.workspaceId.trim()
        ? rawPayload.workspaceId.trim()
        : null;
    const payloadEnvironment =
      rawPayload && typeof rawPayload.environment === "string" && rawPayload.environment.trim()
        ? rawPayload.environment.trim()
        : null;

    const workspaceMatch = payloadWorkspaceId === null || payloadWorkspaceId === validWorkspaceId;
    const envLabelMatch =
      payloadEnvironment === null ||
      payloadEnvironment === environment ||
      (environment === "demo" && payloadEnvironment === "testnet");
    const policyNetworksAllowed = scope.applicableNetworks.every((net) =>
      allowedNetworkFamilies.has(networkFamily(net))
    );

    const workspaceScopeValid = Boolean(
      workspaceMatch && envLabelMatch && policyNetworksAllowed && envNetworksMatch && !scope.hasInvalidNetwork
    );

    let objectiveScopeMatch = true;
    if (validObjectiveId) {
      if (rowObjectiveId !== null && rowObjectiveId !== validObjectiveId) {
        objectiveScopeMatch = false;
      }
      if (payloadObjectiveId !== null && payloadObjectiveId !== validObjectiveId) {
        objectiveScopeMatch = false;
      }
      if (rawPayload && typeof rawPayload.destinationAccountId === "string" && rawPayload.destinationAccountId.trim()) {
        const dest = rawPayload.destinationAccountId.trim();
        const objDest = loaded.targetObjectiveRow
          ? String(loaded.targetObjectiveRow.destination_account_id)
          : null;
        if (dest !== objDest && dest !== settlementAccountId) {
          objectiveScopeMatch = false;
        }
      }
    } else if (rowObjectiveId !== null) {
      const linkedObj = objectivesById.get(rowObjectiveId);
      if (!linkedObj || linkedObj.status === "cancelled") {
        objectiveScopeMatch = false;
      }
    }

    const contextualRelevance = Boolean(workspaceScopeValid && objectiveScopeMatch);
    if (!contextualRelevance) {
      rejectionReasons.push("Evidence record is outside objective or workspace settlement/policy scope.");
    }

    preparedList.push({
      row,
      evidenceId,
      providerId,
      providerRow,
      providerEns,
      rawPayload,
      sanitizedClaims,
      signalType,
      evidenceType,
      applicableNetworks: scope.applicableNetworks,
      applicableAssets: scope.applicableAssets,
      acquiredAt: acquiredIso,
      acquiredMs,
      observedAt: obs.observedAt,
      observedMs: obs.observedMs,
      observedInvalid: obs.invalid,
      expiresAt: expiresIso,
      expiresMs,
      contentHash,
      costUsdc,
      sigCheck,
      hasInvalidNetwork: scope.hasInvalidNetwork,
      hasInvalidAsset: scope.hasInvalidAsset,
      workspaceScopeValid,
      checks: {
        signature_validity: signatureValidity,
        approved_provider: approvedProvider,
        provider_not_revoked: providerNotRevoked,
        asset_network_match: assetNetworkMatch,
        timestamp_consistency: timestampConsistency,
        freshness,
        completeness,
        contextual_relevance: contextualRelevance,
        not_duplicate: true,
        no_conflicting_claims: row.verification_status !== "conflicting" && row.invalidation_reason !== "conflicting",
      },
      rejectionReasons,
    });
  }

  // 9. not_duplicate & explicit supersession pass (authentic records take precedence, then earliest acquired_at, created_at, id).
  const canonicalOrder = [...preparedList].sort((a, b) => {
    if (a.checks.signature_validity !== b.checks.signature_validity) {
      return a.checks.signature_validity ? -1 : 1;
    }
    if (a.acquiredMs !== b.acquiredMs) return a.acquiredMs - b.acquiredMs;
    const cA = Date.parse(toIsoOrNull(a.row.created_at) ?? a.acquiredAt);
    const cB = Date.parse(toIsoOrNull(b.row.created_at) ?? b.acquiredAt);
    if (cA !== cB) return cA - cB;
    return a.evidenceId.localeCompare(b.evidenceId);
  });

  const seenContentHashes = new Map<string, string>();
  const seenProviderSignalTimestamps = new Map<string, string>();
  const explicitlySupersededIds = new Set<string>();

  for (const item of canonicalOrder) {
    let duplicateOf: string | null = null;
    if (item.contentHash) {
      const firstId = seenContentHashes.get(item.contentHash);
      if (firstId) {
        duplicateOf = firstId;
      } else {
        seenContentHashes.set(item.contentHash, item.evidenceId);
      }
    }

    const tsKey =
      item.observedAt !== null
        ? `${item.providerId}::${item.evidenceType.toLowerCase()}::obs::${item.observedAt}`
        : `${item.providerId}::${item.evidenceType.toLowerCase()}::acq::${item.acquiredAt}`;
    const firstTsId = seenProviderSignalTimestamps.get(tsKey);
    if (firstTsId && firstTsId !== item.evidenceId) {
      duplicateOf = duplicateOf ?? firstTsId;
    } else if (!firstTsId) {
      seenProviderSignalTimestamps.set(tsKey, item.evidenceId);
    }

    if (duplicateOf) {
      item.checks.not_duplicate = false;
      item.rejectionReasons.push(`Duplicate evidence record (canonical record: ${duplicateOf}).`);
    }

    if (
      item.checks.signature_validity &&
      item.checks.approved_provider &&
      item.checks.provider_not_revoked &&
      item.checks.freshness &&
      item.checks.not_duplicate &&
      item.rawPayload &&
      typeof item.rawPayload.supersedesEvidenceId === "string"
    ) {
      const targetId = item.rawPayload.supersedesEvidenceId.trim();
      const target = preparedList.find(
        (p) => p.evidenceId === targetId && p.providerId === item.providerId && p.acquiredMs <= item.acquiredMs
      );
      if (target) {
        explicitlySupersededIds.add(target.evidenceId);
      }
    }
  }

  // 10. no_conflicting_claims across active otherwise-valid records sharing (signalType, network, assetId).
  const activeCandidates = preparedList.filter(
    (item) =>
      item.row.verification_status === "valid" &&
      item.row.invalidated_at === null &&
      !explicitlySupersededIds.has(item.evidenceId) &&
      item.checks.signature_validity &&
      item.checks.approved_provider &&
      item.checks.provider_not_revoked &&
      item.checks.asset_network_match &&
      item.checks.timestamp_consistency &&
      item.checks.freshness &&
      item.checks.completeness &&
      item.checks.contextual_relevance &&
      item.checks.not_duplicate
  );

  const extractedByEvidenceId = new Map<string, ExtractedClaims>();
  const scopeKeysByEvidenceId = new Map<string, Set<string>>();
  for (const cand of activeCandidates) {
    extractedByEvidenceId.set(cand.evidenceId, extractClaimsForComparison(cand.sanitizedClaims));
    scopeKeysByEvidenceId.set(
      cand.evidenceId,
      new Set(
        buildConflictScopeKeys(
          cand.signalType,
          cand.evidenceType,
          cand.applicableNetworks,
          cand.applicableAssets
        )
      )
    );
  }

  let conflictingClaimsDetected = preparedList.some(
    (p) => !p.checks.no_conflicting_claims
  );

  for (let i = 0; i < activeCandidates.length; i++) {
    for (let j = i + 1; j < activeCandidates.length; j++) {
      const a = activeCandidates[i];
      const b = activeCandidates[j];
      const keysA = scopeKeysByEvidenceId.get(a.evidenceId)!;
      const keysB = scopeKeysByEvidenceId.get(b.evidenceId)!;
      let sharesScope = false;
      for (const k of keysA) {
        if (keysB.has(k)) {
          sharesScope = true;
          break;
        }
      }
      if (!sharesScope) continue;

      const reason = detectPairwiseConflict(
        extractedByEvidenceId.get(a.evidenceId)!,
        extractedByEvidenceId.get(b.evidenceId)!
      );
      if (reason) {
        conflictingClaimsDetected = true;
        if (a.checks.no_conflicting_claims) {
          a.checks.no_conflicting_claims = false;
        }
        a.rejectionReasons.push(`Conflicting claim with evidence ${b.evidenceId}: ${reason}`);

        if (b.checks.no_conflicting_claims) {
          b.checks.no_conflicting_claims = false;
        }
        b.rejectionReasons.push(`Conflicting claim with evidence ${a.evidenceId}: ${reason}`);
      }
    }
  }

  // Assemble ValidatedEvidenceRecord list with strict authenticity vs eligibility separation.
  const validatedRecords: ValidatedEvidenceRecord[] = [];
  const validatedById = new Map<string, { record: ValidatedEvidenceRecord; prepared: PreparedEvidence }>();

  for (const item of preparedList) {
    const validityAtAcquisition = String(item.row.verification_status) as
      | "valid"
      | "unverified"
      | "conflicting";

    const authenticityVerified = Boolean(
      item.checks.signature_validity &&
        item.providerRow &&
        item.providerRow.ens_status === "resolved" &&
        typeof item.providerRow.resolved_address === "string" &&
        isAddress(item.providerRow.resolved_address)
    );

    const allChecksPass = Object.values(item.checks).every(Boolean);
    const persistedInvalidation =
      item.row.invalidated_at !== null && typeof item.row.invalidation_reason === "string"
        ? (item.row.invalidation_reason as "expired" | "provider_revoked" | "superseded" | "conflicting")
        : null;

    const isSuperseded = !item.checks.not_duplicate || explicitlySupersededIds.has(item.evidenceId);
    const eligibleForNewDecisions = Boolean(
      allChecksPass &&
        validityAtAcquisition === "valid" &&
        persistedInvalidation === null &&
        !isSuperseded
    );

    if (explicitlySupersededIds.has(item.evidenceId)) {
      item.rejectionReasons.push("Evidence record has been superseded by a newer verified provider record.");
    }
    if (persistedInvalidation !== null) {
      item.rejectionReasons.push(`Evidence record was previously invalidated (${persistedInvalidation}).`);
    }

    let currentStatus: ValidatedEvidenceRecord["currentStatus"];
    if (persistedInvalidation !== null) {
      currentStatus = persistedInvalidation;
    } else if (!item.checks.provider_not_revoked) {
      currentStatus = "provider_revoked";
    } else if (!item.checks.freshness) {
      currentStatus = "expired";
    } else if (
      !item.checks.signature_validity ||
      !item.checks.approved_provider ||
      !item.checks.completeness ||
      !item.checks.timestamp_consistency ||
      validityAtAcquisition === "unverified"
    ) {
      currentStatus = "unverified";
    } else if (isSuperseded) {
      currentStatus = "superseded";
    } else if (!item.checks.asset_network_match || !item.checks.contextual_relevance) {
      currentStatus = "context_mismatch";
    } else if (!item.checks.no_conflicting_claims || validityAtAcquisition === "conflicting") {
      currentStatus = "conflicting";
    } else {
      currentStatus = "valid";
    }

    const validated: ValidatedEvidenceRecord = {
      evidenceId: item.evidenceId,
      providerId: item.providerId,
      providerEns: item.providerEns,
      authenticityVerified,
      eligibleForNewDecisions,
      validityAtAcquisition,
      currentStatus,
      checks: { ...item.checks },
      signalType: item.signalType,
      applicableNetworks: item.applicableNetworks,
      applicableAssets: item.applicableAssets,
      acquiredAt: item.acquiredAt,
      observedAt: item.observedAt,
      expiresAt: item.expiresAt,
      costUsdc: item.costUsdc,
      contentHash: item.contentHash,
      historicalReliability: buildHistoricalReliability(item.providerId),
      sanitizedClaims: item.sanitizedClaims,
      rejectionReasons: Array.from(new Set(item.rejectionReasons)),
    };

    validatedRecords.push(validated);
    validatedById.set(item.evidenceId, { record: validated, prepared: item });
  }

  const validEvidenceIds = validatedRecords
    .filter((r) => r.eligibleForNewDecisions)
    .map((r) => r.evidenceId);

  // Dependency invalidation analysis & optional write synchronization (WRITERS only).
  const strategyObjectiveMap = new Map<string, string>();
  for (const s of loaded.strategyRows) {
    strategyObjectiveMap.set(String(s.id), String(s.objective_id));
  }
  const runObjectiveMap = new Map<string, string>();
  for (const r of loaded.runRows) {
    runObjectiveMap.set(String(r.id), String(r.objective_id));
  }
  const snapshotObjectiveMap = new Map<string, string | null>();
  for (const w of loaded.snapshotRows) {
    snapshotObjectiveMap.set(String(w.id), w.objective_id ? String(w.objective_id) : null);
  }

  const resolveDependentObjectiveId = (depRow: Row): string | null => {
    const depType = String(depRow.dependent_type);
    const depId = String(depRow.dependent_id);
    if (depType === "objective") return depId;
    if (depType === "strategy") return strategyObjectiveMap.get(depId) ?? null;
    if (depType === "agent_run") return runObjectiveMap.get(depId) ?? null;
    if (depType === "world_snapshot") return snapshotObjectiveMap.get(depId) ?? null;
    return null;
  };

  type DependencyInvalidationReason =
    | "expired"
    | "provider_revoked"
    | "superseded"
    | "conflicting"
    | "context_mismatch";

  const pendingDependencyUpdates: Array<{ depId: string; reason: DependencyInvalidationReason }> = [];
  const invalidEvidenceIdsForStrategies = new Set<string>();
  let invalidatedDependencyCount = 0;

  for (const depRow of loaded.dependencyRows) {
    const depId = String(depRow.id);
    const evidenceId = String(depRow.evidence_id);
    const depObjectiveId = resolveDependentObjectiveId(depRow);

    if (validObjectiveId && depObjectiveId !== null && depObjectiveId !== validObjectiveId) {
      // Unrelated objective dependency: still invalidate globally invalid evidence, skip caller-filter-only context_mismatch.
      const entry = validatedById.get(evidenceId);
      if (!entry) continue;
      if (depRow.invalidated_at !== null) continue;
      const st = entry.record.currentStatus;
      if (st === "expired" || st === "provider_revoked" || st === "superseded" || st === "conflicting") {
        pendingDependencyUpdates.push({ depId, reason: st });
        invalidEvidenceIdsForStrategies.add(evidenceId);
      } else if (st === "context_mismatch" && !entry.prepared.workspaceScopeValid) {
        pendingDependencyUpdates.push({ depId, reason: "context_mismatch" });
        invalidEvidenceIdsForStrategies.add(evidenceId);
      }
      continue;
    }

    if (depRow.invalidated_at !== null) {
      invalidatedDependencyCount += 1;
      invalidEvidenceIdsForStrategies.add(evidenceId);
      continue;
    }

    const entry = validatedById.get(evidenceId);
    if (!entry) continue;
    const st = entry.record.currentStatus;
    if (
      st === "expired" ||
      st === "provider_revoked" ||
      st === "superseded" ||
      st === "conflicting" ||
      st === "context_mismatch"
    ) {
      pendingDependencyUpdates.push({ depId, reason: st });
      invalidatedDependencyCount += 1;
      invalidEvidenceIdsForStrategies.add(evidenceId);
    }
  }

  for (const { record, prepared } of validatedById.values()) {
    if (
      record.currentStatus === "expired" ||
      record.currentStatus === "provider_revoked" ||
      record.currentStatus === "superseded" ||
      record.currentStatus === "conflicting" ||
      (record.currentStatus === "context_mismatch" && !prepared.workspaceScopeValid)
    ) {
      invalidEvidenceIdsForStrategies.add(record.evidenceId);
    }
  }

  const canWrite = (WRITERS as readonly string[]).includes(loaded.memberRole.role);
  const shouldSync = (input?.syncInvalidations ?? true) && canWrite;

  if (shouldSync && (pendingDependencyUpdates.length > 0 || invalidEvidenceIdsForStrategies.size > 0)) {
    await transaction(db, userId, async (tx) => {
      await requireRole(tx, userId, validWorkspaceId, WRITERS);

      for (const upd of pendingDependencyUpdates) {
        await tx.query(
          `update evidence_dependencies
           set invalidated_at = coalesce(invalidated_at, $3::timestamptz),
               invalidation_reason = coalesce(invalidation_reason, $4)
           where workspace_id = $1
             and id = $2
             and invalidated_at is null`,
          [validWorkspaceId, upd.depId, evaluatedAt, upd.reason]
        );
      }

      const invalidEvidenceArray = Array.from(invalidEvidenceIdsForStrategies);
      if (invalidEvidenceArray.length > 0) {
        await tx.query(
          `update strategies s
           set verification = 'unverified',
               verified_at = null
           where s.workspace_id = $1
             and s.verification <> 'unverified'
             and (
               exists (
                 select 1 from evidence_dependencies ed
                 where ed.workspace_id = $1
                   and ed.dependent_type = 'strategy'
                   and ed.dependent_id = s.id
                   and ed.evidence_id = any($2::uuid[])
               )
               or exists (
                 select 1 from strategy_evidence se
                 where se.workspace_id = $1
                   and se.strategy_id = s.id
                   and se.evidence_id = any($2::uuid[])
               )
             )
             and not exists (
               select 1 from executions x
               where x.workspace_id = $1
                 and x.strategy_id = s.id
                 and x.status not in ('failed', 'cancelled')
             )`,
          [validWorkspaceId, invalidEvidenceArray]
        );
      }
    });
  }

  // Overlap / correlated source clustering & EVSI redundancy analysis.
  const activeValidated = validatedRecords
    .filter((r) => r.eligibleForNewDecisions)
    .map((r) => validatedById.get(r.evidenceId)!);

  interface ProviderCorrelationProfile {
    providerId: string;
    ensName: string;
    serviceCategory: string;
    maxPriceUsdc: BaseUnits;
    domain: string | null;
    signer: string | null;
    payTo: string | null;
    upstreams: Set<string>;
  }

  const providerProfiles = new Map<string, ProviderCorrelationProfile>();
  for (const pRow of loaded.providerRows) {
    const pid = String(pRow.id);
    const domain = extractBaseDomain(typeof pRow.endpoint === "string" ? pRow.endpoint : null);
    const signer =
      typeof pRow.resolved_address === "string" && isAddress(pRow.resolved_address)
        ? pRow.resolved_address.toLowerCase()
        : null;
    const payTo =
      typeof pRow.payment_destination === "string" && isAddress(pRow.payment_destination)
        ? pRow.payment_destination.toLowerCase()
        : signer;
    const upstreams = new Set<string>(extractUpstreamSources(pRow, null, null));
    providerProfiles.set(pid, {
      providerId: pid,
      ensName: String(pRow.ens_name),
      serviceCategory: String(pRow.service_category),
      maxPriceUsdc: parseExactBaseUnits(pRow.max_price_usdc ?? "0", "max_price_usdc", true),
      domain,
      signer,
      payTo,
      upstreams,
    });
  }

  const eligibleProviderRows = loaded.providerRows.filter(
    (p) =>
      p.authorization_status === "authorized" &&
      p.ens_status === "resolved" &&
      p.revoked_at === null &&
      typeof p.resolved_address === "string" &&
      isAddress(p.resolved_address)
  );

  // Group active evidence by signalType, then cluster by shared domain / upstream data source / shared signer.
  const activeBySignal = new Map<string, Array<{ record: ValidatedEvidenceRecord; prepared: PreparedEvidence }>>();
  for (const entry of activeValidated) {
    const sigKey = entry.record.signalType.trim().toLowerCase();
    const arr = activeBySignal.get(sigKey) ?? [];
    arr.push(entry);
    activeBySignal.set(sigKey, arr);
  }

  const overlapClusters: EvidenceOverlapCluster[] = [];
  const redundantProviderIds = new Set<string>();

  for (const entry of activeValidated) {
    redundantProviderIds.add(entry.record.providerId);
  }

  for (const [sigKey, entries] of activeBySignal) {
    const canonicalSignal = entries[0].record.signalType;
    const correlationBuckets = new Map<
      string,
      {
        basisLabel: string;
        providerIds: Set<string>;
        evidenceIds: Set<string>;
      }
    >();

    const ensureBucket = (corrKey: string, basisLabel: string) => {
      let bucket = correlationBuckets.get(corrKey);
      if (!bucket) {
        bucket = { basisLabel, providerIds: new Set(), evidenceIds: new Set() };
        correlationBuckets.set(corrKey, bucket);
      }
      return bucket;
    };

    for (const { record, prepared } of entries) {
      const prof = providerProfiles.get(record.providerId);
      const signer =
        (typeof prepared.row.signer_address === "string" && prepared.row.signer_address.toLowerCase()) ||
        prof?.signer ||
        null;
      if (signer) {
        const b = ensureBucket(`signer:${signer}`, `shared signer ${signer}`);
        b.providerIds.add(record.providerId);
        b.evidenceIds.add(record.evidenceId);
      }
      if (prof?.payTo && prof.payTo !== signer) {
        const b = ensureBucket(`payto:${prof.payTo}`, `shared payment destination ${prof.payTo}`);
        b.providerIds.add(record.providerId);
        b.evidenceIds.add(record.evidenceId);
      }
      if (prof?.domain) {
        const b = ensureBucket(`domain:${prof.domain}`, `shared endpoint domain ${prof.domain}`);
        b.providerIds.add(record.providerId);
        b.evidenceIds.add(record.evidenceId);
      }
      const recordUpstreams = extractUpstreamSources(
        prepared.providerRow,
        typeof prepared.row.provenance === "string" ? prepared.row.provenance : null,
        prepared.rawPayload
      );
      for (const up of recordUpstreams) {
        prof?.upstreams.add(up);
        const b = ensureBucket(`upstream:${up}`, `shared upstream source '${up}'`);
        b.providerIds.add(record.providerId);
        b.evidenceIds.add(record.evidenceId);
      }
    }

    // Attach any other workspace providers that share domain/signer/payTo/upstream AND cover a compatible signal/category.
    for (const pRow of loaded.providerRows) {
      const pid = String(pRow.id);
      const prof = providerProfiles.get(pid);
      if (!prof) continue;

      const matchesCategory = entries.some(({ record, prepared }) => {
        const activeProf = providerProfiles.get(record.providerId);
        return (
          signalsCompatible(prof.serviceCategory, record.signalType) ||
          signalsCompatible(prof.serviceCategory, prepared.evidenceType) ||
          (activeProf ? signalsCompatible(prof.serviceCategory, activeProf.serviceCategory) : false)
        );
      });
      if (!matchesCategory) continue;

      if (prof.signer && correlationBuckets.has(`signer:${prof.signer}`)) {
        correlationBuckets.get(`signer:${prof.signer}`)!.providerIds.add(pid);
      }
      if (prof.payTo && correlationBuckets.has(`payto:${prof.payTo}`)) {
        correlationBuckets.get(`payto:${prof.payTo}`)!.providerIds.add(pid);
      }
      if (prof.domain && correlationBuckets.has(`domain:${prof.domain}`)) {
        correlationBuckets.get(`domain:${prof.domain}`)!.providerIds.add(pid);
      }
      for (const up of prof.upstreams) {
        if (correlationBuckets.has(`upstream:${up}`)) {
          correlationBuckets.get(`upstream:${up}`)!.providerIds.add(pid);
        }
      }
    }

    // Merge buckets that share the exact same (providerIds, evidenceIds) footprint to avoid duplicate clusters.
    const mergedByFootprint = new Map<
      string,
      {
        clusterKeys: string[];
        reasons: string[];
        providerIds: string[];
        evidenceIds: string[];
      }
    >();

    for (const [corrKey, bucket] of correlationBuckets) {
      if (bucket.providerIds.size < 2 && bucket.evidenceIds.size < 2) continue;
      const pList = Array.from(bucket.providerIds).sort();
      const eList = Array.from(bucket.evidenceIds).sort();
      for (const pid of pList) redundantProviderIds.add(pid);

      const footprint = `${pList.join(",")}||${eList.join(",")}`;
      const existing = mergedByFootprint.get(footprint);
      if (existing) {
        existing.clusterKeys.push(corrKey);
        existing.reasons.push(bucket.basisLabel);
      } else {
        mergedByFootprint.set(footprint, {
          clusterKeys: [corrKey],
          reasons: [bucket.basisLabel],
          providerIds: pList,
          evidenceIds: eList,
        });
      }
    }

    for (const merged of mergedByFootprint.values()) {
      overlapClusters.push({
        clusterKey: `${sigKey}::${merged.clusterKeys[0]}`,
        signalType: canonicalSignal,
        providerIds: merged.providerIds,
        evidenceIds: merged.evidenceIds,
        redundantAcquisitionBlocked: true,
        reason: `Correlated intelligence sources for '${canonicalSignal}' (${merged.reasons.join("; ")}); redundant paid x402 acquisition blocked.`,
      });
    }
  }

  overlapClusters.sort((a, b) => a.clusterKey.localeCompare(b.clusterKey));

  // Remaining intelligence budget in 6-decimal USDC base units (exact BigInt arithmetic).
  const normalizePaymentUsdc = (pRow: Row): BaseUnits => {
    const rawAmount = parseExactBaseUnits(pRow.amount ?? "0", "x402 amount", true);
    const net = typeof pRow.network === "string" ? pRow.network.trim() : "";
    const asset = typeof pRow.asset === "string" ? pRow.asset.trim() : "";
    const normAsset = asset.startsWith("0x") || asset.startsWith("0X") ? asset.toLowerCase() : asset;
    const meta = knownDbAssets.get(`${net}::${normAsset}`);
    if (meta && meta.decimals !== 6) {
      return rescaleDecimalsFloor(rawAmount, meta.decimals, 6);
    }
    return rawAmount;
  };

  const paidEvidenceIdsInX402 = new Set<string>();
  let workspaceCommittedUsdc: BaseUnits = "0";
  let objectiveCommittedUsdc: BaseUnits = "0";

  for (const pRow of loaded.paymentRows) {
    const amtUsdc = normalizePaymentUsdc(pRow);
    workspaceCommittedUsdc = exactAdd(workspaceCommittedUsdc, amtUsdc);
    if (pRow.evidence_id) {
      paidEvidenceIdsInX402.add(String(pRow.evidence_id));
    }
    if (validObjectiveId && pRow.objective_id && String(pRow.objective_id) === validObjectiveId) {
      objectiveCommittedUsdc = exactAdd(objectiveCommittedUsdc, amtUsdc);
    }
  }

  for (const item of preparedList) {
    if (paidEvidenceIdsInX402.has(item.evidenceId)) continue;
    if (BigInt(item.costUsdc) > BigInt(0)) {
      workspaceCommittedUsdc = exactAdd(workspaceCommittedUsdc, item.costUsdc);
      if (validObjectiveId && item.row.objective_id && String(item.row.objective_id) === validObjectiveId) {
        objectiveCommittedUsdc = exactAdd(objectiveCommittedUsdc, item.costUsdc);
      }
    }
  }

  const policyBudgetUsdc = loaded.policyRow
    ? parseExactBaseUnits(loaded.policyRow.max_intelligence_budget_usdc, "max_intelligence_budget_usdc", true)
    : null;
  const objectiveBudgetUsdc = loaded.targetObjectiveRow
    ? parseExactBaseUnits(
        loaded.targetObjectiveRow.max_intelligence_budget_usdc,
        "objective.max_intelligence_budget_usdc",
        true
      )
    : null;

  let remainingIntelligenceBudgetUsdc: BaseUnits = "0";
  if (policyBudgetUsdc !== null && objectiveBudgetUsdc !== null) {
    const policyRem = exactSubFloorZero(policyBudgetUsdc, workspaceCommittedUsdc);
    const objRem = exactSubFloorZero(objectiveBudgetUsdc, objectiveCommittedUsdc);
    remainingIntelligenceBudgetUsdc = BigInt(policyRem) <= BigInt(objRem) ? policyRem : objRem;
  } else if (objectiveBudgetUsdc !== null) {
    remainingIntelligenceBudgetUsdc = exactSubFloorZero(objectiveBudgetUsdc, objectiveCommittedUsdc);
  } else if (policyBudgetUsdc !== null) {
    remainingIntelligenceBudgetUsdc = exactSubFloorZero(policyBudgetUsdc, workspaceCommittedUsdc);
  }

  const eligibleCandidateProviders = eligibleProviderRows.map((pRow) => {
    const pid = String(pRow.id);
    const prof = providerProfiles.get(pid)!;
    return {
      providerId: pid,
      ensName: prof.ensName,
      serviceCategory: prof.serviceCategory,
      maxPriceUsdc: prof.maxPriceUsdc,
      redundantWithActiveEvidence: redundantProviderIds.has(pid),
    };
  });

  // Unresolved uncertainty dimensions for EVSI prioritization.
  const unresolvedSet = new Set<string>();
  const hasActiveSignalMatch = (keywords: string[]) =>
    activeValidated.some(({ record, prepared }) => {
      const text = `${record.signalType} ${prepared.evidenceType}`.toLowerCase();
      return keywords.some((kw) => text.includes(kw));
    });

  if (!hasActiveSignalMatch(["liquidity", "depth", "quote", "market"])) {
    unresolvedSet.add("market_liquidity");
  }
  if (!hasActiveSignalMatch(["slippage", "impact", "spread"])) {
    unresolvedSet.add("execution_slippage");
  }
  if (allowedNetworkFamilies.has("unichain") && !hasActiveSignalMatch(["bridge", "latency", "cross_chain", "oft"])) {
    unresolvedSet.add("cross_chain_settlement_time");
  }
  if (!hasActiveSignalMatch(["fee", "gas", "cost"])) {
    unresolvedSet.add("fee_regime");
  }
  for (const r of validatedRecords) {
    if (!r.checks.no_conflicting_claims) {
      unresolvedSet.add(`conflicting_claims:${r.signalType.toLowerCase()}`);
    }
  }
  for (const cand of eligibleCandidateProviders) {
    if (!cand.redundantWithActiveEvidence) {
      const covered = activeValidated.some(({ record }) =>
        signalsCompatible(cand.serviceCategory, record.signalType)
      );
      if (!covered) {
        unresolvedSet.add(cand.serviceCategory.trim().toLowerCase());
      }
    }
  }

  const limitations: string[] = [];
  if (validatedRecords.length === 0) {
    limitations.push("No contextual evidence records have been acquired for this workspace.");
  }
  if (validatedRecords.some((r) => r.historicalReliability.status === "insufficient_data")) {
    limitations.push(
      "One or more providers have fewer than 5 verified non-quarantined reliability observations; empirical accuracy percentages are withheld."
    );
  }
  if (conflictingClaimsDetected) {
    limitations.push(
      "Conflicting claims detected across active authenticated evidence records; conflicting records are excluded from new decisions."
    );
  }
  if (overlapClusters.length > 0) {
    limitations.push(
      "Correlated or overlapping evidence sources detected; redundant paid x402 acquisitions are flagged for exclusion."
    );
  }
  if (policyBudgetUsdc === null && objectiveBudgetUsdc === null) {
    limitations.push(
      "No workspace financial policy or objective intelligence budget configured; remaining intelligence budget defaults to 0 USDC."
    );
  }

  return {
    workspaceId: validWorkspaceId,
    environment,
    objectiveId: validObjectiveId,
    evaluatedAt,
    records: validatedRecords,
    validEvidenceIds,
    conflictingClaimsDetected,
    overlapClusters,
    invalidatedDependencyCount,
    evsiInputs: {
      remainingIntelligenceBudgetUsdc,
      unresolvedUncertaintyDimensions: Array.from(unresolvedSet).sort(),
      eligibleCandidateProviders,
    },
    limitations,
  };
}
