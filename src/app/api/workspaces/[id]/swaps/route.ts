import { jsonBody, ok, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { quoteObjectiveSwap } from "@/lib/server/execution";

type Ctx = RouteContext<"/api/workspaces/[id]/swaps">;
const str = (v: unknown) => (typeof v === "string" ? v : undefined);

/** Executable SaucerSwap quote for an objective; persisted as an unexecuted strategy. */
export const POST = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  const b = await jsonBody(req, 1024);
  return ok(await quoteObjectiveSwap(db, userId, (await ctx.params).id, { objectiveId: str(b.objectiveId) ?? "", walletId: str(b.walletId) ?? "",
    amountIn: str(b.amountIn), amountOut: str(b.amountOut), slippageBps: typeof b.slippageBps === "number" ? b.slippageBps : -1 }));
});
