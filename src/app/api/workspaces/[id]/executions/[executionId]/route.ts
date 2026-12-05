import { jsonBody, ok, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { executeSwap, getExecution } from "@/lib/server/execution";

type Ctx = RouteContext<"/api/workspaces/[id]/executions/[executionId]">;

/** Status with independent settlement verification; submitted operations are reconciled, never resubmitted. */
export const GET = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  const { id, executionId } = await ctx.params;
  return ok(await getExecution(db, userId, id, executionId));
});

/** Submits an authorized swap once; repeats return the existing execution. */
export const POST = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  const { id, executionId } = await ctx.params;
  const b = await jsonBody(req, 16_384);
  return ok(await executeSwap(db, userId, id, executionId, typeof b.signedTransaction === "string" ? b.signedTransaction : undefined));
});
