import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ApiResponse } from "@/lib/server/api";

// Public by design (publishable key); privileged Supabase keys are never read by this application.
export const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
export const SUPABASE_KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "";
export const AUTH_COOKIE_OPTIONS = { path: "/", sameSite: "lax", secure: process.env.NODE_ENV === "production" } as const;

let browserClient: SupabaseClient | null = null;
let runtimeUrl = "";
let runtimeKey = "";

export function initSupabase(url?: string | null, publishableKey?: string | null): SupabaseClient | null {
  const effectiveUrl = (SUPABASE_URL || url?.trim() || runtimeUrl).trim();
  const candidateKey = (SUPABASE_KEY || publishableKey?.trim() || runtimeKey).trim();
  const effectiveKey = candidateKey && !candidateKey.startsWith("sb_secret_") ? candidateKey : "";
  if (!effectiveUrl || !effectiveKey) return null;
  runtimeUrl = effectiveUrl;
  runtimeKey = effectiveKey;
  return (browserClient ??= createBrowserClient(effectiveUrl, effectiveKey, { cookieOptions: AUTH_COOKIE_OPTIONS }));
}

/** Single browser client: it owns session cookies and refreshes tokens automatically. Null when not configured. */
export const getSupabase = () => initSupabase();

const inflightGets = new Map<string, Promise<ApiResponse<unknown>>>();

function describeTimeoutError(path: string, isRead: boolean): string {
  if (/\/runs(\/|$)/.test(path)) {
    return "Agent analysis wait window elapsed; any persisted run continues on the server and will sync automatically.";
  }
  if (/\/(execution-plans|executions|x402|cross-chain|swaps)(\/|$)/.test(path)) {
    return "Transaction or settlement check timed out before confirmation. Verify reconciliation status before retrying.";
  }
  if (/\/(world-model|intelligence)(\/|$|\?)/.test(path)) {
    return "Financial intelligence request timed out waiting for external network quotes. Retry to refresh.";
  }
  if (/\/treasury(\/|$|\?)/.test(path)) {
    return isRead
      ? "Treasury workspace read timed out while waiting for the server. Retry shortly."
      : "Treasury balance refresh timed out waiting for Mirror Node or RPC. Retry shortly.";
  }
  return isRead
    ? "Read request was interrupted before the server responded. Retry shortly."
    : "Request timed out before confirmation. Refresh workspace state before retrying.";
}

function fallbackHttpStatusError(status: number): ApiResponse<never> {
  const code =
    status === 401
      ? "unauthorized"
      : status === 403
        ? "forbidden"
        : status === 404
          ? "not_found"
          : status === 429
            ? "rate_limited"
            : status >= 500
              ? "unavailable"
              : "internal";
  const message =
    status === 502 || status === 504
      ? "Server gateway timed out while waiting for an upstream service. Retry shortly."
      : `AXIOM server returned HTTP ${status}.`;
  return { error: { code, message } };
}

/** Same-origin JSON call to an AXIOM API route; concurrent identical GETs coalesce and network failures resolve cleanly. */
export async function apiRequest<T>(
  path: string,
  body?: unknown,
  method: "GET" | "POST" | "PATCH" | "DELETE" = "POST",
  timeoutMs = 15_000
): Promise<ApiResponse<T>> {
  const isGet = body === undefined;
  if (isGet) {
    const existing = inflightGets.get(path) as Promise<ApiResponse<T>> | undefined;
    if (existing) return existing;
  }

  const run = async (): Promise<ApiResponse<T>> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(
        path,
        isGet
          ? { cache: "no-store", signal: controller.signal }
          : {
              method,
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
              signal: controller.signal,
            }
      );
      try {
        return (await res.json()) as ApiResponse<T>;
      } catch {
        return fallbackHttpStatusError(res.status);
      }
    } catch (err) {
      const timedOut = err instanceof Error && err.name === "AbortError";
      return {
        error: {
          code: "unavailable",
          message: timedOut
            ? describeTimeoutError(path, isGet)
            : "Unable to reach the AXIOM server. Check your connection and retry.",
        },
      };
    } finally {
      clearTimeout(timer);
    }
  };

  if (!isGet) return run();
  const promise = run().finally(() => {
    inflightGets.delete(path);
  });
  inflightGets.set(path, promise);
  return promise;
}
