import { NextResponse } from "next/server";
import { serverSupabase } from "@/lib/server/auth";

/** Email sign-in link target: exchanges the one-time PKCE code for a session cookie, then resumes onboarding. */
export async function GET(req: Request) {
  const code = new URL(req.url).searchParams.get("code");
  const signedIn = code
    ? await serverSupabase().then((s) => s.auth.exchangeCodeForSession(code)).then(({ error }) => !error, () => false)
    : false;
  return NextResponse.redirect(new URL(signedIn ? "/app/onboarding" : "/app/onboarding?auth=failed", req.url));
}
