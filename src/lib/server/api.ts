import "server-only";
import { unstable_rethrow } from "next/navigation";

const STATUS = {
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  unavailable: 503,
  internal: 500,
} as const;

export type ApiErrorCode = keyof typeof STATUS;
export type ApiResponse<T> = { data: T } | { error: { code: ApiErrorCode; message: string } };

const NO_STORE = { "Cache-Control": "no-store" };

export const ok = <T>(data: T) => Response.json({ data } satisfies ApiResponse<T>, { headers: NO_STORE });

export const fail = (code: ApiErrorCode, message: string) =>
  Response.json({ error: { code, message } } satisfies ApiResponse<never>, {
    status: STATUS[code],
    headers: NO_STORE,
  });

/** Wraps a handler so unexpected errors never leak messages (which may embed RPC keys) to clients or logs. */
export function route<A extends unknown[]>(handler: (req: Request, ...args: A) => Promise<Response>) {
  return async (req: Request, ...args: A) => {
    try {
      return await handler(req, ...args);
    } catch (err) {
      unstable_rethrow(err);
      console.error(`[api] ${req.method} ${new URL(req.url).pathname} failed: ${err instanceof Error ? err.name : "unknown"}`);
      return fail("internal", "Unexpected server error.");
    }
  };
}
