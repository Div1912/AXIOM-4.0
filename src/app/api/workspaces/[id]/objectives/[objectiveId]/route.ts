import { jsonBody, ok, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { StoreError } from "@/lib/server/db";
import type { ObjectiveConstraints, ObjectiveStatus } from "@/lib/objectives";
import { getObjective, updateObjective } from "@/lib/server/store";
import type { SettlementAsset } from "@/types/onboarding";

const USER_SETTABLE_STATUSES: ObjectiveStatus[] = ["created", "cancelled"];

export const GET = route(
  async (req: Request, ctx: RouteContext<"/api/workspaces/[id]/objectives/[objectiveId]">) => {
    const { db, userId } = await requireUser(req);
    const { id, objectiveId } = await ctx.params;
    return ok(await getObjective(db, userId, id, objectiveId));
  }
);

export const PATCH = route(
  async (req: Request, ctx: RouteContext<"/api/workspaces/[id]/objectives/[objectiveId]">) => {
    const { db, userId } = await requireUser(req);
    const { id, objectiveId } = await ctx.params;
    const body = await jsonBody(req);

    if (body.status !== undefined && !USER_SETTABLE_STATUSES.includes(body.status as ObjectiveStatus)) {
      throw new StoreError("conflict", "Objective lifecycle beyond created/cancelled requires orchestration.");
    }

    return ok(
      await updateObjective(
        db,
        userId,
        id,
        objectiveId,
        {
          name: typeof body.name === "string" ? body.name : undefined,
          description: typeof body.description === "string" ? body.description : undefined,
          destinationAccountId:
            typeof body.destinationAccountId === "string" ? body.destinationAccountId : undefined,
          asset:
            body.asset === "HBAR" || body.asset === "USDC" ? (body.asset as SettlementAsset) : undefined,
          targetAmount: typeof body.targetAmount === "string" ? body.targetAmount : undefined,
          amountInterpretation:
            body.amountInterpretation === "additional_amount" ||
            body.amountInterpretation === "target_total_balance"
              ? body.amountInterpretation
              : undefined,
          associatedObligationIds: Array.isArray(body.associatedObligationIds)
            ? body.associatedObligationIds.map(String)
            : undefined,
          deadline: typeof body.deadline === "string" ? body.deadline : undefined,
          constraints:
            body.constraints && typeof body.constraints === "object" && !Array.isArray(body.constraints)
              ? (body.constraints as ObjectiveConstraints)
              : undefined,
          status:
            typeof body.status === "string" ? (body.status as ObjectiveStatus) : undefined,
        },
        { recordAudit: true }
      )
    );
  }
);
