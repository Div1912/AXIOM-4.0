import { ok, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { workspaceHedera } from "@/lib/server/execution";

type Ctx = RouteContext<"/api/workspaces/[id]/hedera">;

export const GET = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  return ok(await workspaceHedera(db, userId, (await ctx.params).id));
});
