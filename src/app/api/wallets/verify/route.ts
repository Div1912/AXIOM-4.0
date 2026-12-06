import { jsonBody, ok, route } from "@/lib/server/api";
import {
  WALLET_CHALLENGE_COOKIE,
  WALLET_SESSION_COOKIE,
  buildClearCookie,
  buildSetCookie,
  canonicalHederaRef,
  optionalUser,
  readCookieFromRequest,
  signWalletSessionToken,
  verifyWalletChallengeToken,
} from "@/lib/server/auth";
import { StoreError, getDb } from "@/lib/server/db";
import { ensureUser, verifyWalletChallenge } from "@/lib/server/store";

/**
 * Verifies a signed challenge against the account key on the Hedera Mirror Node.
 * When unauthenticated, binds to a valid server-signed challenge token and establishes an HTTP-only session cookie.
 */
export const POST = route(async (req) => {
  const body = await jsonBody(req);
  const challengeId = String(body.challengeId ?? "").trim();
  const signature = String(body.signature ?? "").trim();

  const existingUser = await optionalUser(req);
  if (existingUser) {
    const record = await verifyWalletChallenge(existingUser.db, existingUser.userId, {
      challengeId,
      signature,
    });
    return ok({ ...record, sessionEstablished: true });
  }

  const rawToken =
    typeof body.challengeToken === "string" && body.challengeToken.trim()
      ? body.challengeToken.trim()
      : readCookieFromRequest(req, WALLET_CHALLENGE_COOKIE);
  const parsedToken = verifyWalletChallengeToken(rawToken);
  if (!parsedToken || parsedToken.id !== challengeId) {
    throw new StoreError("unauthorized", "Verification challenge expired or missing. Retry connecting your wallet.");
  }

  const db = getDb();
  if (!db) throw new StoreError("unavailable", "Database is not configured.");

  const ref = canonicalHederaRef(parsedToken.network, parsedToken.accountId);
  const userId = await ensureUser(db, ref);

  let record;
  try {
    record = await verifyWalletChallenge(db, userId, {
      challengeId: parsedToken.id,
      signature,
    });
  } catch (err) {
    if (err instanceof StoreError && err.code === "conflict") {
      throw new StoreError(
        "conflict",
        "This Hedera account is linked to another AXIOM sign-in. Sign in with that linked account or connect a different Hedera wallet."
      );
    }
    throw err;
  }

  const sessionToken = signWalletSessionToken({
    sub: userId,
    ref,
    network: parsedToken.network,
    accountId: parsedToken.accountId,
  });

  const headers = new Headers();
  headers.append(
    "Set-Cookie",
    buildSetCookie(WALLET_SESSION_COOKIE, sessionToken, { req, maxAgeSeconds: 7 * 24 * 60 * 60 })
  );
  headers.append("Set-Cookie", buildClearCookie(WALLET_CHALLENGE_COOKIE, req));

  return ok({ ...record, sessionEstablished: true }, headers);
});
