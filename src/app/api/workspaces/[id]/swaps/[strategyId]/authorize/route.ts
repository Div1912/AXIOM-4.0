import { jsonBody, ok, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { authorizeSwap } from "@/lib/server/execution";

type Ctx = RouteContext<"/api/workspaces/[id]/swaps/[strategyId]/authorize">;

/** Approver authorization of the exact swap intent; reserves capital and fixes the transaction ID. */
export const POST = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  const { id, strategyId } = await ctx.params;
  const b = await jsonBody(req, 256);
  return ok(await authorizeSwap(db, userId, id, strategyId, b.mode as "agent" | "wallet"));
});
