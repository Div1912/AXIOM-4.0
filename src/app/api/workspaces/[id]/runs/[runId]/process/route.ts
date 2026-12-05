import { ok, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { processRun } from "@/lib/server/agent";

export const POST = route(async (req: Request, ctx: RouteContext<"/api/workspaces/[id]/runs/[runId]/process">) => {
  const { db, userId } = await requireUser(req);
  const { id, runId } = await ctx.params;
  return ok(await processRun(db, userId, id, runId));
});
