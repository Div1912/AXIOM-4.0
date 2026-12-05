import { ok, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { cancelAgentRun } from "@/lib/server/agent";

export const POST = route(async (req: Request, ctx: RouteContext<"/api/workspaces/[id]/runs/[runId]/cancel">) => {
  const { db, userId } = await requireUser(req);
  const { id, runId } = await ctx.params;
  return ok(await cancelAgentRun(db, userId, id, runId));
});
