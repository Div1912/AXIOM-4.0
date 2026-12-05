import { jsonBody, ok, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { createWalletChallenge } from "@/lib/server/store";

/** Issues a single-use Hedera ownership challenge bound to this user, account, network and domain. */
export const POST = route(async (req) => {
  const { db, userId } = await requireUser(req);
  const { network, accountId } = await jsonBody(req);
  return ok(await createWalletChallenge(db, userId, { network: String(network), accountId: String(accountId), domain: new URL(req.url).host }));
});
