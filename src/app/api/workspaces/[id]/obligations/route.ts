import { jsonBody, ok, readPagination, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { createObligation, listObligations } from "@/lib/server/store";
import type { SettlementAsset } from "@/types/onboarding";

export const GET = route(async (req: Request, ctx: RouteContext<"/api/workspaces/[id]/obligations">) => {
  const { db, userId } = await requireUser(req);
  const { limit, offset } = readPagination(req);
  const status = new URL(req.url).searchParams.get("status") as "active" | "settled" | "cancelled" | "all" | null;
  return ok(await listObligations(db, userId, (await ctx.params).id, { status: status ?? "all", limit, offset }));
});

export const POST = route(async (req: Request, ctx: RouteContext<"/api/workspaces/[id]/obligations">) => {
  const { db, userId } = await requireUser(req);
  const body = await jsonBody(req);
  return ok(
    await createObligation(db, userId, (await ctx.params).id, {
      name: String(body.name ?? ""),
      asset: (body.asset === "HBAR" ? "HBAR" : "USDC") as SettlementAsset,
      amount: String(body.amount ?? ""),
      destinationAccountId: String(body.destinationAccountId ?? ""),
      deadline: String(body.deadline ?? ""),
      objectiveId: typeof body.objectiveId === "string" ? body.objectiveId : undefined,
      priority: body.priority !== undefined ? Number(body.priority) : undefined,
    })
  );
});
