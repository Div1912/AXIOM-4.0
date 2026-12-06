import "server-only";
import { unstable_rethrow } from "next/navigation";
import { StoreError } from "@/lib/server/db";

const STATUS = {
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  rate_limited: 429,
  unavailable: 503,
  internal: 500,
} as const;

export type ApiErrorCode = keyof typeof STATUS;
export type ApiResponse<T> = { data: T } | { error: { code: ApiErrorCode; message: string } };

// Responses can carry identity-bound data, so no shared cache may store them.
const NO_STORE = { "Cache-Control": "private, no-store" };
const SAFE_METHODS = ["GET", "HEAD"];

export const ok = <T>(data: T, extraHeaders?: HeadersInit) => {
  const headers = new Headers(NO_STORE);
  if (extraHeaders) {
    new Headers(extraHeaders).forEach((value, key) => {
      if (key.toLowerCase() === "set-cookie") headers.append(key, value);
      else headers.set(key, value);
    });
  }
  return Response.json({ data } satisfies ApiResponse<T>, { headers });
};

export const fail = (code: ApiErrorCode, message: string) =>
  Response.json({ error: { code, message } } satisfies ApiResponse<never>, {
    status: STATUS[code],
    headers: NO_STORE,
  });

/**
 * Wraps a handler: state-changing requests must come from this origin (CSRF), StoreErrors become their status code,
 * and unexpected errors never leak messages (which may embed RPC keys) to clients or logs. Only handlers authenticated
 * by a bearer secret instead of cookies may opt out of the origin check.
 */
export function route<A extends unknown[]>(handler: (req: Request, ...args: A) => Promise<Response>, { sameOrigin = true } = {}) {
  return async (req: Request, ...args: A) => {
    if (sameOrigin && !SAFE_METHODS.includes(req.method) && req.headers.get("origin") !== new URL(req.url).origin) {
      return fail("forbidden", "Cross-origin request rejected.");
    }
    try {
      return await handler(req, ...args);
    } catch (err) {
      unstable_rethrow(err);
      if (err instanceof StoreError) return fail(err.code === "invalid" ? "bad_request" : err.code, err.message);
      const code = (err as { code?: unknown })?.code;
      console.error(`[api] ${req.method} ${new URL(req.url).pathname} failed: ${err instanceof Error ? err.name : "unknown"}${typeof code === "string" ? ` (${code})` : ""}`);
      return fail("internal", "Unexpected server error.");
    }
  };
}

const MAX_BODY_BYTES = 65_536;

/** Parses a bounded JSON object body; anything else is a 400. */
export async function jsonBody(req: Request, maxBytes = MAX_BODY_BYTES): Promise<Record<string, unknown>> {
  const lenHeader = req.headers.get("content-length");
  if (lenHeader && Number(lenHeader) > maxBytes) {
    throw new StoreError("invalid", "Request payload exceeds maximum allowed size.");
  }
  const raw = await req.text().catch(() => "");
  if (Buffer.byteLength(raw, "utf8") > maxBytes) {
    throw new StoreError("invalid", "Request payload exceeds maximum allowed size.");
  }
  let body: unknown = null;
  try {
    body = JSON.parse(raw);
  } catch {
    body = null;
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new StoreError("invalid", "Request body must be a JSON object.");
  }
  return body as Record<string, unknown>;
}

/** Clamps limit/offset query params safely for paginated list endpoints. */
export function readPagination(req: Request, defaultLimit = 50): { limit: number; offset: number } {
  const sp = new URL(req.url).searchParams;
  const rawLimit = Number.parseInt(sp.get("limit") ?? String(defaultLimit), 10);
  const rawOffset = Number.parseInt(sp.get("offset") ?? "0", 10);
  return {
    limit: Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 100) : defaultLimit,
    offset: Number.isFinite(rawOffset) ? Math.max(rawOffset, 0) : 0,
  };
}
