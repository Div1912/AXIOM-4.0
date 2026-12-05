import { ok, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { buildWorkspaceTreasurySummary, refreshWorkspaceBalances } from "@/lib/server/treasury";

export const GET = route(async (req: Request, ctx: RouteContext<"/api/workspaces/[id]/treasury">) => {
  const { db, userId } = await requireUser(req);
  const { id } = await ctx.params;
  if (new URL(req.url).searchParams.get("refresh") === "1") {
    return ok((await refreshWorkspaceBalances(db, userId, id)).summary);
  }
  return ok(await buildWorkspaceTreasurySummary(db, userId, id));
});

/** Queries Mirror Node / Unichain RPC server-side, stores genuine snapshots, and returns updated summary. */
export const POST = route(async (req: Request, ctx: RouteContext<"/api/workspaces/[id]/treasury">) => {
  const { db, userId } = await requireUser(req);
  const { id } = await ctx.params;
  return ok(await refreshWorkspaceBalances(db, userId, id));
});
