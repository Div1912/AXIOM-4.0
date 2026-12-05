import { jsonBody, ok, readPagination, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { StoreError } from "@/lib/server/db";
import { assetDecimals, computeDeadlineIsoFromPreset, decimalToBaseUnits, extractObjectiveFromPrompt, type ObjectiveConstraints } from "@/lib/objectives";
import { createObjective, listObjectives } from "@/lib/server/store";
import type { SettlementAsset } from "@/types/onboarding";

export const GET = route(async (req: Request, ctx: RouteContext<"/api/workspaces/[id]/objectives">) => {
  const { db, userId } = await requireUser(req);
  const { limit, offset } = readPagination(req);
  const status = new URL(req.url).searchParams.get("status") ?? "all";
  return ok(await listObjectives(db, userId, (await ctx.params).id, { status, limit, offset }));
});

export const POST = route(async (req: Request, ctx: RouteContext<"/api/workspaces/[id]/objectives">) => {
  const { db, userId } = await requireUser(req);
  const body = await jsonBody(req);
  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  const extracted = prompt ? extractObjectiveFromPrompt(prompt) : null;

  const asset: SettlementAsset =
    body.asset === "HBAR" || body.asset === "USDC"
      ? body.asset
      : (extracted?.asset ?? "USDC");

  let targetAmount = typeof body.targetAmount === "string" ? body.targetAmount.trim() : "";
  if (!targetAmount && extracted?.targetAmount) {
    const units = decimalToBaseUnits(extracted.targetAmount, assetDecimals(asset));
    targetAmount = units?.toString() ?? "";
  }
  if (!targetAmount) {
    throw new StoreError("invalid", "Target amount in integer base units is required.");
  }

  let deadline = typeof body.deadline === "string" ? body.deadline.trim() : "";
  if (!deadline && extracted?.deadlinePreset) {
    deadline = computeDeadlineIsoFromPreset(extracted.deadlinePreset, "") ?? "";
  }

  if (!body.constraints || typeof body.constraints !== "object" || Array.isArray(body.constraints)) {
    throw new StoreError("invalid", "Objective constraints object is required.");
  }

  const status = body.status === "draft" ? "draft" : "created";
  const amountInterpretation =
    body.amountInterpretation === "additional_amount" ? "additional_amount" : "target_total_balance";

  return ok(
    await createObjective(
      db,
      userId,
      (await ctx.params).id,
      {
        name: typeof body.name === "string" ? body.name : (extracted?.name ?? ""),
        description: typeof body.description === "string" ? body.description : prompt,
        destinationAccountId: String(body.destinationAccountId ?? ""),
        asset,
        targetAmount,
        amountInterpretation,
        associatedObligationIds: Array.isArray(body.associatedObligationIds)
          ? body.associatedObligationIds.map(String)
          : undefined,
        deadlinePreset: typeof body.deadlinePreset === "string" ? body.deadlinePreset : extracted?.deadlinePreset,
        deadline,
        constraints: body.constraints as ObjectiveConstraints,
        status,
      },
      { recordAudit: true, prompt: prompt || undefined }
    )
  );
});
