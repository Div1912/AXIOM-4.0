import { jsonBody, ok, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { ALL_MEMBERS, StoreError, requireRole, requireUuid, transaction } from "@/lib/server/db";
import {
  authorizePlan,
  compileExecutionPlan,
  controlPlan,
  getWorkspaceExecutionSummary,
  reconcilePlanLateArrival,
  reconcilePlanOperation,
  runPhase08Demonstrations,
  stepPlan,
  triggerPlanRecovery,
} from "@/lib/server/execution-engine";
import {
  handleCrossChainTransferEvent,
  prepareCrossChainExecutionStep,
  type CrossChainTransferEventName,
} from "@/lib/server/execution-cross-chain";
import type { ExecutionLifecycleControlAction } from "@/types/execution";
import type { RecoveryTrigger } from "@/lib/server/intelligence-recovery";
import type { NetworkId } from "@/types/finance";

type Ctx = RouteContext<"/api/workspaces/[id]/execution-plans">;

const optStr = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

const CONTROL_ACTIONS = new Set<ExecutionLifecycleControlAction>([
  "start",
  "pause",
  "resume",
  "cancel_unsubmitted",
  "retry_safe",
  "request_reconcile",
  "trigger_reassessment",
]);

/** Lists workspace execution plans, active overview, objective settlement status, or Phase 08 demos. */
export const GET = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  const { id } = await ctx.params;
  const validWsId = requireUuid(id, "workspace");
  const sp = new URL(req.url).searchParams;

  if (optStr(sp.get("mode")) === "demonstrations") {
    await transaction(db, userId, (tx) => requireRole(tx, userId, validWsId, ALL_MEMBERS));
    return ok(await runPhase08Demonstrations());
  }

  return ok(
    await getWorkspaceExecutionSummary(db, userId, validWsId, {
      planId: optStr(sp.get("planId")),
      objectiveId: optStr(sp.get("objectiveId")),
      includeHistoricalProof: sp.get("historical") === "1",
    })
  );
});

/** Coordinates authorized Phase 08 compilation, authorization, stepping, reconciliation, recovery, and controls. */
export const POST = route(async (req: Request, ctx: Ctx) => {
  const { db, userId } = await requireUser(req);
  const { id } = await ctx.params;
  const validWsId = requireUuid(id, "workspace");
  const body = await jsonBody(req, 32_768);
  const action = optStr(body.action);

  if (!action) {
    throw new StoreError("invalid", "action is required.");
  }

  if (action === "compile") {
    const decisionId = optStr(body.decisionId);
    if (!decisionId) throw new StoreError("invalid", "decisionId is required to compile an execution plan.");
    return ok(
      await compileExecutionPlan(db, userId, validWsId, {
        decisionId,
        expirySeconds: typeof body.expirySeconds === "number" ? body.expirySeconds : undefined,
        recoveryBudgetUsdc: optStr(body.recoveryBudgetUsdc),
      })
    );
  }

  if (action === "authorize") {
    const planId = optStr(body.planId);
    const mode = body.mode === "agent" || body.mode === "wallet" ? body.mode : undefined;
    if (!planId || !mode) {
      throw new StoreError("invalid", "planId and mode ('agent' | 'wallet') are required to authorize a plan.");
    }
    const approvedContracts = Array.isArray(body.approvedContracts)
      ? body.approvedContracts.filter((v): v is string => typeof v === "string")
      : undefined;
    return ok(
      await authorizePlan(db, userId, validWsId, {
        planId,
        mode,
        signerAccount: optStr(body.signerAccount),
        approvedContracts,
        expirySeconds: typeof body.expirySeconds === "number" ? body.expirySeconds : undefined,
        walletId: optStr(body.walletId),
      })
    );
  }

  if (CONTROL_ACTIONS.has(action as ExecutionLifecycleControlAction)) {
    const planId = optStr(body.planId);
    if (!planId) throw new StoreError("invalid", "planId is required.");
    return ok(
      await controlPlan(db, userId, validWsId, {
        planId,
        action: action as ExecutionLifecycleControlAction,
        reason: optStr(body.reason),
        workerId: optStr(body.workerId),
      })
    );
  }

  if (action === "step") {
    const planId = optStr(body.planId);
    if (!planId) throw new StoreError("invalid", "planId is required.");
    return ok(
      await stepPlan(db, userId, validWsId, {
        planId,
        maxSteps: typeof body.maxSteps === "number" ? body.maxSteps : undefined,
        workerId: optStr(body.workerId),
      })
    );
  }

  if (action === "reconcile") {
    const operationId = optStr(body.operationId);
    if (!operationId) throw new StoreError("invalid", "operationId is required to reconcile.");
    return ok(
      await reconcilePlanOperation(db, userId, validWsId, {
        operationId,
        txReference: optStr(body.txReference),
        minEvmConfirmations:
          typeof body.minEvmConfirmations === "number" ? body.minEvmConfirmations : undefined,
      })
    );
  }

  if (action === "recover") {
    const planId = optStr(body.planId);
    const trigger = optStr(body.trigger) as RecoveryTrigger | "authorization_expired" | undefined;
    if (!planId || !trigger) throw new StoreError("invalid", "planId and trigger are required for recovery.");
    return ok(
      await triggerPlanRecovery(db, userId, validWsId, {
        planId,
        trigger,
        reason: optStr(body.reason),
        observedPartialSettled: optStr(body.observedPartialSettled),
      })
    );
  }

  if (action === "late_arrival") {
    const planId = optStr(body.planId);
    const arrivedAmount = optStr(body.arrivedAmount);
    const arrivedAssetId = optStr(body.arrivedAssetId);
    const network = optStr(body.network) as NetworkId | undefined;
    const txReference = optStr(body.txReference);
    if (!planId || !arrivedAmount || !arrivedAssetId || !network || !txReference) {
      throw new StoreError(
        "invalid",
        "planId, arrivedAmount, arrivedAssetId, network, and txReference are required for late_arrival."
      );
    }
    return ok(
      await reconcilePlanLateArrival(db, userId, validWsId, {
        planId,
        arrivedAmount,
        arrivedAssetId,
        network,
        txReference,
        sourceTransferId: optStr(body.sourceTransferId),
      })
    );
  }

  if (action === "cross_chain_step") {
    const planId = optStr(body.planId);
    const operationId = optStr(body.operationId);
    const objectiveId = optStr(body.objectiveId);
    const mode = body.mode === "agent" || body.mode === "wallet" ? body.mode : "wallet";
    if (!planId || !operationId || !objectiveId) {
      throw new StoreError("invalid", "planId, operationId, and objectiveId are required.");
    }
    return ok(
      await prepareCrossChainExecutionStep(db, userId, validWsId, {
        planId,
        operationId,
        objectiveId,
        mode,
        slippageBps: typeof body.slippageBps === "number" ? body.slippageBps : undefined,
        recipientHederaAccount: optStr(body.recipientHederaAccount),
        sourceWalletId: optStr(body.sourceWalletId),
      })
    );
  }

  if (action === "cross_chain_event") {
    const planId = optStr(body.planId);
    const operationId = optStr(body.operationId);
    const transferId = optStr(body.transferId);
    const event = optStr(body.event) as CrossChainTransferEventName | undefined;
    if (!planId || !operationId || !transferId || !event) {
      throw new StoreError("invalid", "planId, operationId, transferId, and event are required.");
    }
    return ok(
      await handleCrossChainTransferEvent(db, userId, validWsId, {
        planId,
        operationId,
        transferId,
        event,
        txReference: optStr(body.txReference),
        bridgeGuid: optStr(body.bridgeGuid),
        arrivedAmount: optStr(body.arrivedAmount),
        expectedOutUsdc: optStr(body.expectedOutUsdc),
        reason: optStr(body.reason),
      })
    );
  }

  if (action === "demonstrations") {
    await transaction(db, userId, (tx) => requireRole(tx, userId, validWsId, ALL_MEMBERS));
    return ok(await runPhase08Demonstrations());
  }

  throw new StoreError("invalid", "Unsupported execution-plans action.");
});
