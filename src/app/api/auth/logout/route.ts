import { ok, route } from "@/lib/server/api";
import {
  WALLET_CHALLENGE_COOKIE,
  WALLET_SESSION_COOKIE,
  buildClearCookie,
} from "@/lib/server/auth";

/** Clears any wallet-issued HTTP-only session and pending challenge cookies. */
export const POST = route(async (req) => {
  const headers = new Headers();
  headers.append("Set-Cookie", buildClearCookie(WALLET_SESSION_COOKIE, req));
  headers.append("Set-Cookie", buildClearCookie(WALLET_CHALLENGE_COOKIE, req));
  return ok({ signedOut: true }, headers);
});
