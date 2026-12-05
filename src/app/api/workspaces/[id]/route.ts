import { ok, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { getWorkspace } from "@/lib/server/store";

/** One workspace with the caller's role; 403 for non-members. */
export const GET = route(async (req: Request, ctx: RouteContext<"/api/workspaces/[id]">) => {
  const { db, userId } = await requireUser(req);
  return ok(await getWorkspace(db, userId, (await ctx.params).id));
});
