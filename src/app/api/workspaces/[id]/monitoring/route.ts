import { jsonBody, ok, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { getMonitoring, updateMonitoring } from "@/lib/server/monitoring";

type Ctx = RouteContext<"/api/workspaces/[id]/monitoring">;

export const GET = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  return ok(await getMonitoring(db, userId, (await ctx.params).id));
});

export const PATCH = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  const body = await jsonBody(req, 1024);
  return ok(await updateMonitoring(db, userId, (await ctx.params).id, {
    enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
    intervalMinutes: typeof body.intervalMinutes === "number" ? body.intervalMinutes : undefined,
  }));
});
