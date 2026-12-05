import { ok, readPagination, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { listWorkspaceActivity } from "@/lib/server/treasury";

export const GET = route(async (req: Request, ctx: RouteContext<"/api/workspaces/[id]/activity">) => {
  const { db, userId } = await requireUser(req);
  const { limit, offset } = readPagination(req);
  const includeTransactions = new URL(req.url).searchParams.get("transactions") !== "0";
  return ok(
    await listWorkspaceActivity(db, userId, (await ctx.params).id, {
      limit,
      offset,
      includeTransactions,
    })
  );
});
