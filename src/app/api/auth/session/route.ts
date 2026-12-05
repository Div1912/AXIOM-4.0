import { ok, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { listVerifiedWallets } from "@/lib/server/store";

/** Current verified user and their proven wallets; 401 when signed out or the session is invalid. */
export const GET = route(async (req) => {
  const { db, identity, userId } = await requireUser(req);
  return ok({ user: { ...identity, userId }, wallets: await listVerifiedWallets(db, userId) });
});
