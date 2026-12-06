import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { isValidHederaAccountId } from "@/lib/networks";
import { readServerConfig } from "@/lib/server/config";
import { type Database, StoreError, getDb, transaction } from "@/lib/server/db";
import { ensureUser } from "@/lib/server/store";
import { AUTH_COOKIE_OPTIONS } from "@/lib/supabase";

export const WALLET_SESSION_COOKIE = "axiom_wallet_session";
export const WALLET_CHALLENGE_COOKIE = "axiom_wallet_challenge";

const WALLET_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type HederaNetworkId = "hedera-testnet" | "hedera-mainnet";

export interface WalletSessionPayload {
  sub: string;
  ref: string;
  network: HederaNetworkId;
  accountId: string;
  iat: number;
  exp: number;
}

export interface WalletChallengeTokenPayload {
  id: string;
  network: HederaNetworkId;
  accountId: string;
  iat: number;
  exp: number;
}

export async function serverSupabase() {
  const { url, publishableKey } = readServerConfig().auth;
  if (!url || !publishableKey) throw new StoreError("unavailable", "Authentication is not configured.");
  const store = await cookies();
  return createServerClient(url, publishableKey, {
    cookieOptions: AUTH_COOKIE_OPTIONS,
    cookies: {
      getAll: () => store.getAll(),
      setAll: (list) => {
        try {
          list.forEach(({ name, value, options }) => store.set(name, value, options));
        } catch {
          // Ignore cookie writes when running outside mutable header context
        }
      },
    },
  });
}

type Supabase = Awaited<ReturnType<typeof serverSupabase>>;
export interface Identity {
  id: string;
  email: string | null;
  provider: string | null;
}

export function identityFromUser(
  u: { id: string; email?: string | null; is_anonymous?: boolean; email_confirmed_at?: string | null; app_metadata?: Record<string, unknown> } | null | undefined
): Identity | null {
  if (!u || u.is_anonymous) return null;
  const provider = typeof u.app_metadata?.provider === "string" ? u.app_metadata.provider : null;
  if ((provider === "email" || (Boolean(u.email) && provider !== "web3")) && !u.email_confirmed_at) {
    return null;
  }
  return { id: u.id, email: u.email ?? null, provider };
}

function getSessionHmacKey(): Buffer | null {
  const cfg = readServerConfig();
  if (cfg.session.secret) {
    return createHmac("sha256", "axiom:wallet-session-explicit:v1").update(cfg.session.secret).digest();
  }
  const serverMaterials = [
    cfg.cron.secret,
    cfg.database.url,
    cfg.hedera.operatorKey,
    cfg.agent.apiKey,
    cfg.uniswap.apiKey,
  ].filter((value): value is string => typeof value === "string" && value.length > 0);
  if (serverMaterials.length === 0) return null;
  return createHmac("sha256", "axiom:wallet-session-kdf:v1").update(serverMaterials.join("\n")).digest();
}

function signToken(purpose: string, payload: object): string {
  const key = getSessionHmacKey();
  if (!key) throw new StoreError("unavailable", "Server session signing secret is not configured.");
  const encoded = Buffer.from(JSON.stringify({ ...payload, _p: purpose }), "utf8").toString("base64url");
  const sig = createHmac("sha256", key).update(`${purpose}.${encoded}`).digest("base64url");
  return `${encoded}.${sig}`;
}

function verifyToken<T extends Record<string, unknown>>(purpose: string, token: string | null | undefined): T | null {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;
  const key = getSessionHmacKey();
  if (!key) return null;
  const expectedSig = createHmac("sha256", key).update(`${purpose}.${encoded}`).digest("base64url");
  const actualBuf = Buffer.from(sig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || parsed._p !== purpose) return null;
    if (typeof parsed.exp !== "number" || !Number.isFinite(parsed.exp) || Date.now() > parsed.exp) return null;
    return parsed as T;
  } catch {
    return null;
  }
}

function isHederaNetworkId(value: unknown): value is HederaNetworkId {
  return value === "hedera-testnet" || value === "hedera-mainnet";
}

export function canonicalHederaRef(network: HederaNetworkId, accountId: string): string {
  return `hedera:${network === "hedera-mainnet" ? "mainnet" : "testnet"}:${accountId.trim()}`;
}

export function signWalletChallengeToken(payload: {
  id: string;
  network: HederaNetworkId;
  accountId: string;
  exp: number;
}): string {
  return signToken("challenge", {
    id: payload.id,
    network: payload.network,
    accountId: payload.accountId.trim(),
    iat: Date.now(),
    exp: payload.exp,
  });
}

export function verifyWalletChallengeToken(token: string | null | undefined): WalletChallengeTokenPayload | null {
  const parsed = verifyToken<Record<string, unknown>>("challenge", token);
  if (!parsed) return null;
  if (
    typeof parsed.id !== "string" ||
    !UUID_RE.test(parsed.id) ||
    !isHederaNetworkId(parsed.network) ||
    typeof parsed.accountId !== "string" ||
    !isValidHederaAccountId(parsed.accountId) ||
    typeof parsed.iat !== "number" ||
    typeof parsed.exp !== "number"
  ) {
    return null;
  }
  return {
    id: parsed.id,
    network: parsed.network,
    accountId: parsed.accountId,
    iat: parsed.iat,
    exp: parsed.exp,
  };
}

export function signWalletSessionToken(payload: {
  sub: string;
  ref: string;
  network: HederaNetworkId;
  accountId: string;
  ttlMs?: number;
}): string {
  const now = Date.now();
  return signToken("session", {
    sub: payload.sub,
    ref: payload.ref,
    network: payload.network,
    accountId: payload.accountId.trim(),
    iat: now,
    exp: now + (payload.ttlMs ?? WALLET_SESSION_TTL_MS),
  });
}

export function verifyWalletSessionToken(token: string | null | undefined): WalletSessionPayload | null {
  const parsed = verifyToken<Record<string, unknown>>("session", token);
  if (!parsed) return null;
  if (
    typeof parsed.sub !== "string" ||
    !UUID_RE.test(parsed.sub) ||
    typeof parsed.ref !== "string" ||
    !isHederaNetworkId(parsed.network) ||
    typeof parsed.accountId !== "string" ||
    !isValidHederaAccountId(parsed.accountId) ||
    typeof parsed.iat !== "number" ||
    typeof parsed.exp !== "number" ||
    parsed.ref !== canonicalHederaRef(parsed.network, parsed.accountId)
  ) {
    return null;
  }
  return {
    sub: parsed.sub,
    ref: parsed.ref,
    network: parsed.network,
    accountId: parsed.accountId,
    iat: parsed.iat,
    exp: parsed.exp,
  };
}

export function parseCookieHeader(header: string | null): Map<string, string> {
  const map = new Map<string, string>();
  if (!header) return map;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    if (!name) continue;
    try {
      map.set(name, decodeURIComponent(rawVal));
    } catch {
      map.set(name, rawVal);
    }
  }
  return map;
}

export function readCookieFromRequest(req: Request, name: string): string | null {
  return parseCookieHeader(req.headers.get("cookie")).get(name) ?? null;
}

function isSecureCookieContext(req: Request): boolean {
  const forwardedProto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  if (forwardedProto === "https") return true;
  try {
    const url = new URL(req.url);
    if (url.protocol === "https:") return true;
    const host = url.hostname.toLowerCase();
    if (host === "localhost" || host === "127.0.0.1" || host === "::1") return false;
  } catch {
    // Ignore malformed request URL
  }
  return process.env.NODE_ENV === "production";
}

export function buildSetCookie(name: string, value: string, { req, maxAgeSeconds }: { req: Request; maxAgeSeconds: number }): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
  ];
  if (isSecureCookieContext(req)) parts.push("Secure");
  return parts.join("; ");
}

export function buildClearCookie(name: string, req: Request): string {
  return buildSetCookie(name, "", { req, maxAgeSeconds: 0 });
}

async function readCookieFallback(req: Request, name: string): Promise<string | null> {
  const fromHeader = readCookieFromRequest(req, name);
  if (fromHeader !== null) return fromHeader;
  try {
    const store = await cookies();
    return store.get(name)?.value ?? null;
  } catch {
    return null;
  }
}

async function hasSupabaseSessionCookie(req: Request): Promise<boolean> {
  const headerCookies = parseCookieHeader(req.headers.get("cookie"));
  for (const key of headerCookies.keys()) {
    if (key.startsWith("sb-")) return true;
  }
  try {
    const store = await cookies();
    return store.getAll().some((c) => c.name.startsWith("sb-"));
  } catch {
    return false;
  }
}

/**
 * Validates the active session against the Supabase Auth server (getUser) for both reads and writes,
 * so signed-out or revoked sessions cannot access or modify records. getSession is never trusted.
 */
async function verifiedIdentity(supabase: Supabase): Promise<Identity | null> {
  try {
    const { data, error } = await supabase.auth.getUser();
    return error ? null : identityFromUser(data.user);
  } catch {
    throw new StoreError("unavailable", "Authentication service could not be reached; check NEXT_PUBLIC_SUPABASE_URL.");
  }
}

/**
 * Resolves the verified identity from either Supabase Auth or the cryptographic Hedera wallet session cookie,
 * returning null when unauthenticated while propagating infrastructure errors.
 */
export async function optionalUser(req: Request, dbOverride?: Database) {
  const cfg = readServerConfig();
  const hasSupabaseConfigured = Boolean(cfg.auth.url && cfg.auth.publishableKey);
  const walletCookie = await readCookieFallback(req, WALLET_SESSION_COOKIE);
  const hasSbCookie = await hasSupabaseSessionCookie(req);

  if (hasSupabaseConfigured && (hasSbCookie || !walletCookie)) {
    const identity = await verifiedIdentity(await serverSupabase());
    if (identity) {
      const db = dbOverride ?? getDb();
      if (!db) throw new StoreError("unavailable", "Database is not configured.");
      return { db, identity, userId: await ensureUser(db, `supabase:${identity.id}`) };
    }
  }

  const walletSession = verifyWalletSessionToken(walletCookie);
  if (!walletSession) return null;

  const db = dbOverride ?? getDb();
  if (!db) throw new StoreError("unavailable", "Database is not configured.");

  // Enforce DB-backed ownership proof in one RLS-scoped roundtrip (user_id = axiom_private.current_user_id()).
  const provenRows = await transaction(db, walletSession.sub, async (tx) => {
    const { rows } = await tx.query<{ ok: number }>(
      "select 1 as ok from public.verified_wallets where network = $1 and account_id = $2 limit 1",
      [walletSession.network, walletSession.accountId]
    );
    return rows;
  });
  if (provenRows.length === 0) return null;

  return {
    db,
    identity: { id: walletSession.ref, email: null, provider: "hedera" } satisfies Identity,
    userId: walletSession.sub,
  };
}

/** Every protected route starts here: identity comes only from the verified session, never from the request body. */
export async function requireUser(req: Request, dbOverride?: Database) {
  const user = await optionalUser(req, dbOverride);
  if (!user) throw new StoreError("unauthorized", "Sign in to continue.");
  return user;
}
