import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { AUTH_COOKIE_OPTIONS, SUPABASE_KEY, SUPABASE_URL } from "@/lib/supabase";

/** Refreshes expiring Supabase sessions into cookies. Authorization is still enforced inside every API route. */
export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request });
  if (!SUPABASE_URL || !SUPABASE_KEY) return response;
  const supabase = createServerClient(SUPABASE_URL, SUPABASE_KEY, {
    cookieOptions: AUTH_COOKIE_OPTIONS,
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(list, headers) {
        list.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        list.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
        Object.entries(headers).forEach(([key, value]) => response.headers.set(key, value));
      },
    },
  });
  try {
    await supabase.auth.getClaims();
  } catch {
    // Allow routes to handle transient Supabase Auth failures cleanly without crashing middleware.
  }
  return response;
}

export const config = { matcher: ["/app/:path*", "/api/((?!health).*)", "/auth/:path*"] };
