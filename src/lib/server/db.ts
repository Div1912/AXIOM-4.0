import "server-only";
import { Pool, type PoolClient } from "pg";
import { readServerConfig } from "@/lib/server/config";
import type { FinancialEnvironment, NetworkId, WorkspaceRole } from "@/types/finance";

export type Database = Pick<Pool, "connect" | "query">;
export type Tx = Pick<PoolClient, "query">;

export class StoreError extends Error {
  code: "unauthorized" | "forbidden" | "not_found" | "conflict" | "invalid" | "rate_limited" | "unavailable";
  constructor(code: StoreError["code"], message: string) {
    super(message);
    this.name = "StoreError";
    this.code = code;
  }
}

// Postgres SQLSTATEs and driver/TLS/network codes mapped to safe messages; raw driver text never surfaces.
const PG_ERRORS: Record<string, [StoreError["code"], string]> = {
  "23505": ["conflict", "A matching record already exists."],
  "23001": ["conflict", "Financial history cannot be modified or deleted."],
  "23503": ["invalid", "A referenced record does not exist in this workspace."],
  "23514": ["invalid", "The record violates a financial constraint."],
  "23502": ["invalid", "A required field is missing."],
  "22P02": ["invalid", "A field has an invalid format."],
  "42501": ["forbidden", "Workspace access denied."],
  "42P01": ["unavailable", "Database schema migrations are missing; run npm run db:migrate."],
  "28P01": ["unavailable", "Database rejected runtime credentials; check DATABASE_URL."],
  "28000": ["unavailable", "Database rejected runtime credentials; check DATABASE_URL."],
  "08001": ["unavailable", "Database connection failed; check DATABASE_URL."],
  "08006": ["unavailable", "Database connection closed; retry shortly."],
  "57P01": ["unavailable", "Database is restarting; retry shortly."],
  "53300": ["unavailable", "Database has too many active connections; use Supabase pooler (:6543)."],
  XX000: ["unavailable", "Database pooler error; check DATABASE_URL."],
  SELF_SIGNED_CERT_IN_CHAIN: ["unavailable", "Database TLS verification failed; check DATABASE_CA_CERT."],
  ERR_TLS_CERT_ALTNAME_INVALID: ["unavailable", "Database TLS hostname verification failed; check DATABASE_URL."],
  ENETUNREACH: ["unavailable", "Database host unreachable over IPv4; use Supabase Transaction Pooler (:6543) in DATABASE_URL."],
  ENOTFOUND: ["unavailable", "Database hostname not found; check DATABASE_URL."],
  EAI_AGAIN: ["unavailable", "Database DNS lookup failed; retry shortly."],
  ECONNREFUSED: ["unavailable", "Database refused connection; check DATABASE_URL."],
  ETIMEDOUT: ["unavailable", "Database connection timed out; check DATABASE_URL and network access."],
  ECONNRESET: ["unavailable", "Database connection was reset; retry shortly."],
};

/** Latest migration the application requires; a test keeps it equal to the newest file in db/migrations. */
export const SCHEMA_VERSION = "0013_security_hardening.sql";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function requireUuid(value: string, label = "workspace"): string {
  if (!UUID_RE.test(value.trim())) throw new StoreError("invalid", `Invalid ${label} identifier.`);
  return value.trim();
}

/** TLS always verifies chain and hostname; Supabase needs its private root CA in DATABASE_CA_CERT. */
export function createPool(connectionString: string, ca: string | undefined, max: number) {
  const pool = new Pool({
    connectionString,
    ssl: { ca, rejectUnauthorized: true },
    max,
    connectionTimeoutMillis: 15_000,
    query_timeout: 15_000,
    idleTimeoutMillis: 30_000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
  });
  pool.on("error", (err) => console.error(`[db] idle connection error: ${(err as { code?: string }).code ?? err.name}`));
  return pool;
}

let pool: Pool | undefined;
export const POOL_TIMEOUT = /timeout exceeded when trying to connect/;

function resolveRuntimePoolMax(): number {
  const raw = Number.parseInt(process.env.DATABASE_POOL_MAX ?? "", 10);
  return Number.isFinite(raw) ? Math.min(Math.max(raw, 3), 20) : 6;
}

/** Restricted runtime role only; null when DATABASE_URL is not configured. Credentials never reach the client. */
export function getDb(): Database | null {
  const { url, caCert } = readServerConfig().database;
  return url ? (pool ??= createPool(url, caCert, resolveRuntimePoolMax())) : null;
}

/** Runs fn in one transaction as userId. RLS reads axiom.user_id, which is transaction-local and pooler safe. */
export async function transaction<T>(db: Database, userId: string | null, fn: (tx: Tx) => Promise<T>): Promise<T> {
  // Every pooled connection busy past connectionTimeoutMillis is saturation, not an outage: a retryable 503.
  const client = await db.connect().catch((err) => {
    if (POOL_TIMEOUT.test(String(err?.message))) throw new StoreError("unavailable", "Database is busy; retry shortly.");
    throw toStoreError(err);
  });
  let broken = false;
  try {
    await client.query("begin");
    await client.query("select set_config('axiom.user_id', $1, true)", [userId ?? ""]);
    const result = await fn(client);
    await client.query("commit");
    return result;
  } catch (err) {
    // A connection whose transaction state is unknown (e.g. after a query timeout) is destroyed, never reused.
    broken = await client.query("rollback").then(() => false, () => true);
    throw toStoreError(err);
  } finally {
    client.release(broken);
  }
}

function extractErrorCode(err: unknown): string {
  if (!err || typeof err !== "object") return "";
  const direct = (err as { code?: unknown }).code;
  if (typeof direct === "string" && direct) return direct;
  const causeCode = (err as { cause?: { code?: unknown } }).cause?.code;
  if (typeof causeCode === "string" && causeCode) return causeCode;
  const nested = (err as { errors?: Array<{ code?: unknown }> }).errors;
  if (Array.isArray(nested)) {
    for (const item of nested) {
      if (typeof item?.code === "string" && item.code) return item.code;
    }
  }
  return "";
}

function toStoreError(err: unknown): unknown {
  if (err instanceof StoreError) return err;
  const code = extractErrorCode(err);
  const mapped = PG_ERRORS[code];
  if (mapped) return new StoreError(...mapped);
  const msg = String((err as { message?: unknown })?.message ?? "");
  if (code.startsWith("ERR_OSSL_") || /PEM routines|certificate/i.test(msg)) {
    return new StoreError("unavailable", "Database TLS certificate format is invalid; check DATABASE_CA_CERT.");
  }
  if (/AggregateError/i.test(String((err as { name?: unknown })?.name)) && /ECONN|ETIMEDOUT|ENETUNREACH/i.test(msg)) {
    return new StoreError("unavailable", "Database connection failed; verify DATABASE_URL uses Supabase Transaction Pooler (:6543) on Vercel.");
  }
  return err;
}

/** snake_case row to camelCase contract; timestamps become ISO strings, numerics stay exact strings. */
export const toRecord = <T>(row: Record<string, unknown>): T =>
  Object.fromEntries(
    Object.entries(row).map(([k, v]) => [k.replace(/_(\w)/g, (_, c: string) => c.toUpperCase()), v instanceof Date ? v.toISOString() : v])
  ) as T;

export const WRITERS: WorkspaceRole[] = ["owner", "operator"];
export const APPROVERS: WorkspaceRole[] = ["owner", "approver"];
export const ALL_MEMBERS: WorkspaceRole[] = ["owner", "operator", "approver", "viewer"];

/** Every workspace operation starts here; non-members get the same answer as a missing workspace. */
export async function requireRole(tx: Tx, userId: string, workspaceId: string, roles: WorkspaceRole[]) {
  const validId = requireUuid(workspaceId, "workspace");
  const { rows } = await tx.query<{ role: WorkspaceRole; environment: FinancialEnvironment; settlement_network: NetworkId }>(
    `select m.role, w.environment, w.settlement_network from workspace_members m
     join workspaces w on w.id = m.workspace_id where m.workspace_id = $1 and m.user_id = $2`,
    [validId, userId]
  );
  if (!rows[0] || !roles.includes(rows[0].role)) throw new StoreError("forbidden", "Workspace access denied.");
  return rows[0];
}
