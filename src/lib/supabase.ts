import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ApiResponse } from "@/lib/server/api";

// Public by design (publishable key); privileged Supabase keys are never read by this application.
export const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
export const SUPABASE_KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "";
export const AUTH_COOKIE_OPTIONS = { path: "/", sameSite: "lax", secure: process.env.NODE_ENV === "production" } as const;

let browserClient: SupabaseClient | null = null;

/** Single browser client: it owns session cookies and refreshes tokens automatically. Null when not configured. */
export const getSupabase = () =>
  SUPABASE_URL && SUPABASE_KEY
    ? (browserClient ??= createBrowserClient(SUPABASE_URL, SUPABASE_KEY, { cookieOptions: AUTH_COOKIE_OPTIONS }))
    : null;

/** Same-origin JSON call to an AXIOM API route; network failures resolve to an error envelope. */
export async function apiRequest<T>(
  path: string,
  body?: unknown,
  method: "POST" | "PATCH" | "DELETE" = "POST"
): Promise<ApiResponse<T>> {
  try {
    const res = await fetch(
      path,
      body === undefined
        ? { cache: "no-store" }
        : {
            method,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }
    );
    return (await res.json()) as ApiResponse<T>;
  } catch {
    return { error: { code: "unavailable", message: "AXIOM server is unreachable." } };
  }
}
