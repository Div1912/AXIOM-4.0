import { ok, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { listRunEvents } from "@/lib/server/agent";

export const GET = route(async (req: Request, ctx: RouteContext<"/api/workspaces/[id]/runs/[runId]/events">) => {
  const { db, userId } = await requireUser(req);
  const { id, runId } = await ctx.params;
  const sp = new URL(req.url).searchParams;
  const after = Math.max(Number.parseInt(sp.get("after") ?? "0", 10) || 0, 0);
  const limit = Math.min(Math.max(Number.parseInt(sp.get("limit") ?? "100", 10) || 100, 1), 200);
  return ok(await listRunEvents(db, userId, id, runId, after, limit));
});
