import { jsonBody, ok, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { verifyWalletChallenge } from "@/lib/server/store";

/** Verifies a signed challenge against the account key on the Hedera Mirror Node. */
export const POST = route(async (req) => {
  const { db, userId } = await requireUser(req);
  const { challengeId, signature } = await jsonBody(req);
  return ok(await verifyWalletChallenge(db, userId, { challengeId: String(challengeId), signature: String(signature) }));
});
