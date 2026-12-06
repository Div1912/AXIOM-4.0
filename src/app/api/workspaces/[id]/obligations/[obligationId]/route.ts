import { jsonBody, ok, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { updateObligation } from "@/lib/server/store";
import type { SettlementAsset } from "@/types/onboarding";

export const PATCH = route(
  async (req: Request, ctx: RouteContext<"/api/workspaces/[id]/obligations/[obligationId]">) => {
    const { db, userId } = await requireUser(req);
    const { id, obligationId } = await ctx.params;
    const body = await jsonBody(req);
    return ok(
      await updateObligation(db, userId, id, obligationId, {
        name: typeof body.name === "string" ? body.name : undefined,
        asset: body.asset === "HBAR" || body.asset === "USDC" ? (body.asset as SettlementAsset) : undefined,
        amount: typeof body.amount === "string" ? body.amount : undefined,
        destinationAccountId: typeof body.destinationAccountId === "string" ? body.destinationAccountId : undefined,
        deadline: typeof body.deadline === "string" ? body.deadline : undefined,
        objectiveId: body.objectiveId === null || typeof body.objectiveId === "string" ? (body.objectiveId as string | null) : undefined,
        priority: body.priority !== undefined ? Number(body.priority) : undefined,
        status: typeof body.status === "string" ? (body.status as "active" | "settled" | "cancelled") : undefined,
      })
    );
  }
);
