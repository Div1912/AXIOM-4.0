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

export const ok = <T>(data: T) => Response.json({ data } satisfies ApiResponse<T>, { headers: NO_STORE });

export const fail = (code: ApiErrorCode, message: string) =>
  Response.json({ error: { code, message } } satisfies ApiResponse<never>, {
    status: STATUS[code],
    headers: NO_STORE,
  });

/**
 * Wraps a handler: state-changing requests must come from this origin (CSRF), StoreErrors become their status code,
 * and unexpected errors never leak messages (which may embed RPC keys) to clients or logs.
 */
export function route<A extends unknown[]>(handler: (req: Request, ...args: A) => Promise<Response>) {
  return async (req: Request, ...args: A) => {
    if (!SAFE_METHODS.includes(req.method) && req.headers.get("origin") !== new URL(req.url).origin) {
      return fail("forbidden", "Cross-origin request rejected.");
    }
    try {
      return await handler(req, ...args);
    } catch (err) {
      unstable_rethrow(err);
      if (err instanceof StoreError) return fail(err.code === "invalid" ? "bad_request" : err.code, err.message);
      console.error(`[api] ${req.method} ${new URL(req.url).pathname} failed: ${err instanceof Error ? err.name : "unknown"}`);
      return fail("internal", "Unexpected server error.");
    }
  };
}

/** Parses a JSON object body; anything else is a 400. */
export async function jsonBody(req: Request): Promise<Record<string, unknown>> {
  const body: unknown = await req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new StoreError("invalid", "Request body must be a JSON object.");
  return body as Record<string, unknown>;
}
