import { jsonBody, ok, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { StoreError } from "@/lib/server/db";
import { createHcsTopic, listHcsTopics } from "@/lib/server/hcs";

type Ctx = RouteContext<"/api/workspaces/[id]/audit/topics">;

export const GET = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  return ok(await listHcsTopics(db, userId, (await ctx.params).id));
});

export const POST = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  const body = await jsonBody(req, 4096);
  if (body.memo !== undefined && typeof body.memo !== "string") {
    throw new StoreError("invalid", "HCS topic memo must be a string.");
  }
  return ok(await createHcsTopic(db, userId, (await ctx.params).id, { memo: body.memo }));
});
