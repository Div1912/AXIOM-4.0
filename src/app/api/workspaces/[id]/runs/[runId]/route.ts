import { ok, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { getAgentRun } from "@/lib/server/agent";

export const GET = route(async (req: Request, ctx: RouteContext<"/api/workspaces/[id]/runs/[runId]">) => {
  const { db, userId } = await requireUser(req);
  const { id, runId } = await ctx.params;
  return ok(await getAgentRun(db, userId, id, runId));
});
