import { after } from "next/server";
import { ok, readPagination, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { createAgentRun, listObjectiveRuns, processRun } from "@/lib/server/agent";

type Ctx = RouteContext<"/api/workspaces/[id]/objectives/[objectiveId]/runs">;

export const GET = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  const { id, objectiveId } = await ctx.params;
  return ok(await listObjectiveRuns(db, userId, id, objectiveId, readPagination(req, 20)));
});

export const POST = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  const { id, objectiveId } = await ctx.params;
  const result = await createAgentRun(db, userId, id, objectiveId);
  // Best-effort first invocation; durable state lets the client, or the cron sweep, continue it.
  after(() => processRun(db, userId, id, result.run.id, { maxDurationMs: 20_000 }).catch(() => undefined));
  return ok(result);
});
