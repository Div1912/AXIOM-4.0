import { isValidHederaAccountId } from "@/lib/networks";
import { jsonBody, ok, route } from "@/lib/server/api";
import {
  WALLET_CHALLENGE_COOKIE,
  buildSetCookie,
  canonicalHederaRef,
  optionalUser,
  signWalletChallengeToken,
} from "@/lib/server/auth";
import { StoreError, getDb } from "@/lib/server/db";
import { createWalletChallenge, ensureUser } from "@/lib/server/store";

/**
 * Issues a single-use Hedera ownership challenge bound to the caller's session (or the deterministic
 * Hedera account identity for passwordless single-signature wallet login), account, network and domain.
 */
export const POST = route(async (req) => {
  const body = await jsonBody(req);
  const network = String(body.network ?? "").trim();
  const accountId = String(body.accountId ?? "").trim();

  if (network !== "hedera-testnet" && network !== "hedera-mainnet") {
    throw new StoreError("invalid", "Unsupported Hedera network for ownership verification.");
  }
  if (!isValidHederaAccountId(accountId)) {
    throw new StoreError("invalid", "Invalid Hedera account ID format.");
  }

  const existingUser = await optionalUser(req);
  const db = existingUser?.db ?? getDb();
  if (!db) throw new StoreError("unavailable", "Database is not configured.");

  const targetUserId = existingUser
    ? existingUser.userId
    : await ensureUser(db, canonicalHederaRef(network, accountId));

  const challenge = await createWalletChallenge(db, targetUserId, {
    network,
    accountId,
    domain: new URL(req.url).host,
  });

  if (existingUser) {
    return ok(challenge);
  }

  const challengeToken = signWalletChallengeToken({
    id: challenge.id,
    network,
    accountId,
    exp: Date.parse(challenge.expiresAt),
  });
  const headers = new Headers();
  headers.append(
    "Set-Cookie",
    buildSetCookie(WALLET_CHALLENGE_COOKIE, challengeToken, { req, maxAgeSeconds: 600 })
  );
  return ok({ ...challenge, challengeToken }, headers);
});
