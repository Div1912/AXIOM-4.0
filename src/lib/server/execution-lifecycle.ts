import "server-only";
import { createHash } from "node:crypto";
import { parseExactBaseUnits } from "@/lib/server/contracts";
import {
  StoreError,
  WRITERS,
  requireRole,
  requireUuid,
  toRecord,
  transaction,
  type Database,
  type Tx,
} from "@/lib/server/db";
import { agentSigner } from "@/lib/server/hedera";
import { appendAuditInTx, canonicalJson } from "@/lib/server/store";
import { exactSubFloorZero } from "@/lib/server/world-model-math";
import type {
  ExecutionLifecycleControlAction,
  ExecutionPlanOperationRecord,
  ExecutionPlanRecord,
  ExecutionPlanStatus,
  PlanOperationStatus,
  ReconciliationResult,
  ReconciliationStageStatus,
} from "@/types/execution";
import type {
  AgentRunRecord,
  BaseUnits,
  FinancialPolicyRecord,
  HcsAnchorReceipt,
  ObjectiveRecord,
} from "@/types/finance";

// Autonomous execution lifecycle & operational controls (Phase 08.06).
// Coordinates bounded plan progression, pause/resume/cancel_unsubmitted controls, background sweeping,
// settlement audit chaining, optional HCS anchoring, and post-settlement evaluation without holding
// database transactions open across external RPC/Mirror calls or auto-retrying uncertain mutations.

type Row = Record<string, unknown>;
type LifecycleStage = AgentRunRecord["stage"];

const ZERO = BigInt(0);
const LEASE_SECONDS = 60;
const DEFAULT_MAX_STEPS = 10;
const MAX_STEPS_CAP = 50;
const DEFAULT_SWEEP_PLANS = 10;
const MAX_SWEEP_PLANS = 50;

const LIFECYCLE_STAGES: LifecycleStage[] = [
  "anticipate",
  "investigate",
  "construct",
  "challenge",
  "execute",
  "recover",
  "evaluate",
  "improve",
];

const TERMINAL_PLAN_STATUSES = new Set<ExecutionPlanStatus>(["completed", "abstained", "cancelled"]);
const ACTIVE_SWEEP_PLAN_STATUSES: ExecutionPlanStatus[] = ["authorized", "executing", "paused", "recovering"];
const PAUSABLE_PLAN_STATUSES = new Set<ExecutionPlanStatus>(["authorized", "executing", "recovering"]);
const LIVE_OBJECTIVE_STATUSES = new Set([
  "created",
  "investigating",
  "planning",
  "verifying",
  "awaiting_authorization",
  "executing",
  "recovering",
]);

const UNSUBMITTED_CANCELLABLE_OP_STATUSES: PlanOperationStatus[] = [
  "planned",
  "awaiting_authorization",
  "authorized",
  "reserved",
  "ready",
];
const LIVE_SUBMITTED_OP_STATUSES = new Set<PlanOperationStatus>([
  "submitting",
  "submitted",
  "confirming",
  "reconciliation_required",
]);
const RECONCILABLE_OP_STATUSES: PlanOperationStatus[] = ["submitted", "confirming", "reconciliation_required"];
const CLAIMABLE_READY_OP_STATUSES: PlanOperationStatus[] = ["authorized", "reserved", "ready"];

export interface ExecutionLifecycleDeps {
  claimReadyOps?: (input: {
    db: Database;
    userId: string;
    workspaceId: string;
    plan: ExecutionPlanRecord;
    workerId: string;
    limit: number;
  }) => Promise<ExecutionPlanOperationRecord[]>;
  verifySafety?: (input: {
    db: Database;
    userId: string;
    workspaceId: string;
    plan: ExecutionPlanRecord;
    operation: ExecutionPlanOperationRecord;
    policy: FinancialPolicyRecord;
    objective: ObjectiveRecord;
  }) => Promise<{ safe: boolean; reason?: string; code?: string }>;
  submitOperation?: (input: {
    db: Database;
    userId: string;
    workspaceId: string;
    plan: ExecutionPlanRecord;
    operation: ExecutionPlanOperationRecord;
    workerId: string;
  }) => Promise<{
    submitted: boolean;
    status?: PlanOperationStatus;
    txReference?: string | null;
    explorerUrl?: string | null;
    reason?: string;
    recoveryRequired?: boolean;
    trigger?: string;
  }>;
  reconcileOp?: (input: {
    db: Database;
    userId: string;
    workspaceId: string;
    plan: ExecutionPlanRecord;
    operation: ExecutionPlanOperationRecord;
  }) => Promise<
    | ReconciliationResult
    | {
        nextStatus: PlanOperationStatus;
        objectiveCompleted?: boolean;
        remainingShortfall?: BaseUnits;
        confirmedSettled?: BaseUnits;
        actualFeeAmount?: BaseUnits | null;
        actualOutputAmount?: BaseUnits | null;
        actualInputAmount?: BaseUnits | null;
        reason?: string;
        recoveryRequired?: boolean;
        trigger?: string;
      }
  >;
  triggerRecovery?: (input: {
    db: Database;
    userId: string;
    workspaceId: string;
    plan: ExecutionPlanRecord;
    operation?: ExecutionPlanOperationRecord | null;
    trigger: string;
    reason: string;
  }) => Promise<{
    recovered?: boolean;
    nextPlanStatus?: ExecutionPlanStatus;
    newPlanId?: string;
    reason?: string;
  }>;
  anchorHcs?: (input: {
    db: Database;
    userId: string;
    workspaceId: string;
    auditRecordId: string;
    plan: ExecutionPlanRecord;
  }) => Promise<HcsAnchorReceipt | { anchored: boolean; receipt?: HcsAnchorReceipt | null; reason?: string } | null>;
  evalRegretAdaptive?: (input: {
    db: Database;
    userId: string;
    workspaceId: string;
    objective: ObjectiveRecord;
    plan: ExecutionPlanRecord;
    executedOnly: true;
  }) => Promise<Record<string, unknown> | void>;
  refreshBalances?: (input: {
    db: Database;
    userId: string;
    workspaceId: string;
  }) => Promise<unknown>;
}

interface LoadedPlanContext {
  environment: string;
  plan: ExecutionPlanRecord;
  policy: FinancialPolicyRecord;
  objective: ObjectiveRecord;
  operations: ExecutionPlanOperationRecord[];
  activeRun: AgentRunRecord | null;
}

interface RecoverySignal {
  operation: ExecutionPlanOperationRecord | null;
  trigger: string;
  reason: string;
}

function sha256Json(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function buildOperationIntentHash(plan: ExecutionPlanRecord, op: ExecutionPlanOperationRecord, attemptNumber: number): string {
  return sha256Json({
    v: 1,
    workspaceId: plan.workspaceId,
    planId: plan.id,
    objectiveId: plan.objectiveId,
    objectiveRevision: plan.objectiveRevision,
    strategyId: plan.strategyId,
    strategyRevision: plan.strategyRevision,
    worldRevisionHash: plan.worldRevisionHash,
    policyVersion: plan.policyVersion,
    operationId: op.id,
    operationKey: op.operationKey,
    kind: op.kind,
    network: op.network,
    protocol: op.protocol,
    inputAssetId: op.inputAssetId,
    outputAssetId: op.outputAssetId,
    inputAmount: op.inputAmount,
    minOutputAmount: op.minOutputAmount,
    maxFeeUsdc: op.maxFeeUsdc,
    attemptNumber,
  });
}

function canRevisitOrAdvanceStage(from: LifecycleStage, to: LifecycleStage, revisitAllowed = false): boolean {
  if (from === to) return false;
  if (revisitAllowed && from === "recover" && (to === "anticipate" || to === "investigate" || to === "execute")) {
    return true;
  }
  return LIFECYCLE_STAGES.indexOf(to) >= LIFECYCLE_STAGES.indexOf(from) || to === "anticipate";
}

async function emitLifecycleEvent(
  tx: Tx,
  workspaceId: string,
  input: {
    objectiveId?: string | null;
    run?: AgentRunRecord | null;
    stage: LifecycleStage;
    eventType: string;
    entityType?: "objective" | "strategy" | "evidence" | "simulation" | "authorization" | "execution" | "operation" | "decision" | null;
    entityId?: string | null;
    detail?: Record<string, unknown>;
  }
) {
  let runSeq: number | null = null;
  let runId: string | null = null;
  if (input.run) {
    const seqRes = await tx.query<{ event_count: number }>(
      `update agent_runs set event_count = event_count + 1, updated_at = now() where id = $1 returning event_count`,
      [input.run.id]
    );
    if (seqRes.rows[0]) {
      runId = input.run.id;
      runSeq = seqRes.rows[0].event_count;
      input.run.eventCount = runSeq;
    }
  }
  await tx.query(
    `insert into agent_events (workspace_id, objective_id, run_id, run_seq, stage, event_type, entity_type, entity_id, detail)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      workspaceId,
      input.objectiveId ?? null,
      runId,
      runSeq,
      input.stage,
      input.eventType,
      input.entityType ?? null,
      input.entityId ?? null,
      JSON.stringify(input.detail ?? {}),
    ]
  );
}

async function transitionRunStage(
  tx: Tx,
  run: AgentRunRecord | null,
  toStage: LifecycleStage,
  opts?: { revisitAllowed?: boolean; reason?: string }
) {
  if (!run || !canRevisitOrAdvanceStage(run.stage, toStage, Boolean(opts?.revisitAllowed))) return;
  const fromStage = run.stage;
  await tx.query("update agent_runs set stage = $2, updated_at = now() where id = $1", [run.id, toStage]);
  run.stage = toStage;
  const revisit = LIFECYCLE_STAGES.indexOf(toStage) < LIFECYCLE_STAGES.indexOf(fromStage);
  await emitLifecycleEvent(tx, run.workspaceId, {
    objectiveId: run.objectiveId,
    run,
    stage: toStage,
    eventType: "stage_entered",
    entityType: "objective",
    entityId: run.objectiveId,
    detail: { from: fromStage, to: toStage, revisit, ...(opts?.reason ? { reason: opts.reason } : {}) },
  });
}

async function loadPlanContext(
  tx: Tx,
  userId: string,
  workspaceId: string,
  planId: string,
  opts?: { lockPlan?: boolean; lockOps?: boolean }
): Promise<LoadedPlanContext> {
  const { environment } = await requireRole(tx, userId, workspaceId, WRITERS);
  const planLock = opts?.lockPlan ? " for update" : "";
  const opLock = opts?.lockOps ? " for update" : "";

  const planRow = (
    await tx.query<Row>(
      `select * from execution_plans where workspace_id = $1 and id = $2${planLock}`,
      [workspaceId, planId]
    )
  ).rows[0];
  if (!planRow) throw new StoreError("not_found", "Execution plan not found in this workspace.");
  const plan = toRecord<ExecutionPlanRecord>(planRow);

  const policyRow = (
    await tx.query<Row>(
      "select * from financial_policies where workspace_id = $1 order by version desc limit 1",
      [workspaceId]
    )
  ).rows[0];
  if (!policyRow) throw new StoreError("not_found", "Financial policy not found in this workspace.");

  const objectiveRow = (
    await tx.query<Row>(
      "select * from objectives where workspace_id = $1 and id = $2",
      [workspaceId, plan.objectiveId]
    )
  ).rows[0];
  if (!objectiveRow) throw new StoreError("not_found", "Objective not found in this workspace.");

  const opRows = (
    await tx.query<Row>(
      `select * from execution_plan_operations where workspace_id = $1 and plan_id = $2
       order by sequence_order asc, created_at asc${opLock}`,
      [workspaceId, planId]
    )
  ).rows;

  const runRow = (
    await tx.query<Row>(
      `select * from agent_runs
       where workspace_id = $1 and objective_id = $2 and status in ('queued', 'running', 'waiting', 'blocked')
       order by created_at desc limit 1`,
      [workspaceId, plan.objectiveId]
    )
  ).rows[0];

  return {
    environment,
    plan,
    policy: toRecord<FinancialPolicyRecord>(policyRow),
    objective: toRecord<ObjectiveRecord>(objectiveRow),
    operations: opRows.map((r) => toRecord<ExecutionPlanOperationRecord>(r)),
    activeRun: runRow ? toRecord<AgentRunRecord>(runRow) : null,
  };
}

function isPlanExpired(plan: ExecutionPlanRecord): boolean {
  return Date.parse(plan.expiresAt) <= Date.now();
}

function isObjectiveLiveAndUnexpired(objective: ObjectiveRecord): boolean {
  return LIVE_OBJECTIVE_STATUSES.has(objective.status) && Date.parse(objective.deadline) > Date.now();
}

function validateResumeOrStartPreconditions(ctx: LoadedPlanContext, actionLabel: string) {
  if (ctx.policy.permissions?.executionPaused) {
    throw new StoreError("conflict", `Cannot ${actionLabel} execution while policy emergency pause is active.`);
  }
  if (isPlanExpired(ctx.plan)) {
    throw new StoreError("conflict", `Execution plan has expired and cannot ${actionLabel}.`);
  }
  if (!LIVE_OBJECTIVE_STATUSES.has(ctx.objective.status)) {
    throw new StoreError("conflict", `Objective is ${ctx.objective.status} and cannot ${actionLabel} execution.`);
  }
  if (Date.parse(ctx.objective.deadline) <= Date.now()) {
    throw new StoreError("conflict", `Objective deadline has passed and cannot ${actionLabel} execution.`);
  }
}

async function getWriterApproverCountInTx(tx: Tx, workspaceId: string): Promise<number> {
  const { rows } = await tx.query<{ cnt: number }>(
    `select count(distinct user_id)::int as cnt
     from workspace_members
     where workspace_id = $1 and role in ('owner', 'approver', 'operator')`,
    [workspaceId]
  );
  return Number(rows[0]?.cnt ?? 0);
}

async function validatePlanStartAuthorizationInTx(tx: Tx, ctx: LoadedPlanContext, userId: string): Promise<void> {
  const explicitAuthIds = Array.from(
    new Set(
      ctx.operations
        .map((op) => op.authorizationId)
        .filter((id): id is string => typeof id === "string" && id.length > 0)
    )
  );
  const hasMissingOpAuth = ctx.operations.some((op) => !op.authorizationId);
  const authorizers = new Set<string>();

  if (explicitAuthIds.length > 0) {
    const { rows: authRows } = await tx.query<{
      id: string;
      authorized_by: string;
      revoked_at: Date | string | null;
      unexpired: boolean;
    }>(
      `select id, authorized_by, revoked_at, (expires_at > now()) as unexpired
       from authorizations
       where workspace_id = $1 and id = any($2::uuid[])`,
      [ctx.plan.workspaceId, explicitAuthIds]
    );
    if (authRows.length !== explicitAuthIds.length) {
      throw new StoreError("conflict", "Execution plan references a missing authorization.");
    }
    for (const a of authRows) {
      if (a.revoked_at !== null) {
        throw new StoreError("conflict", "Execution plan authorization has been revoked.");
      }
      if (!a.unexpired) {
        throw new StoreError("conflict", "Execution plan authorization has expired.");
      }
      authorizers.add(String(a.authorized_by));
    }
  }

  if (explicitAuthIds.length === 0 || hasMissingOpAuth) {
    const planAuth = (
      await tx.query<{
        id: string;
        authorized_by: string;
        revoked_at: Date | string | null;
        unexpired: boolean;
      }>(
        `select id, authorized_by, revoked_at, (expires_at > now()) as unexpired
         from authorizations
         where workspace_id = $1
           and (plan_id = $2 or (plan_id is null and objective_id = $3 and strategy_id = $4))
         order by created_at desc
         limit 1`,
        [ctx.plan.workspaceId, ctx.plan.id, ctx.plan.objectiveId, ctx.plan.strategyId]
      )
    ).rows[0];
    if (!planAuth) {
      throw new StoreError("conflict", "No active authorization exists for this execution plan.");
    }
    if (planAuth.revoked_at !== null) {
      throw new StoreError("conflict", "Execution plan authorization has been revoked.");
    }
    if (!planAuth.unexpired) {
      throw new StoreError("conflict", "Execution plan authorization has expired.");
    }
    authorizers.add(String(planAuth.authorized_by));
  }

  const writerApproverCount = await getWriterApproverCountInTx(tx, ctx.plan.workspaceId);
  if (writerApproverCount > 1 && authorizers.size > 0 && Array.from(authorizers).every((a) => a === userId)) {
    throw new StoreError(
      "forbidden",
      "Separation of duties: authorizer cannot start or execute their own authorization in a multi-member workspace."
    );
  }
}

async function nextAttemptNumberInTx(tx: Tx, workspaceId: string, operationId: string): Promise<number> {
  const { rows } = await tx.query<{ next_attempt: number }>(
    `select coalesce(max(attempt_number), 0) + 1 as next_attempt
     from execution_submission_attempts
     where workspace_id = $1 and operation_id = $2`,
    [workspaceId, operationId]
  );
  return Number(rows[0]?.next_attempt ?? 1);
}

async function recordSubmissionAttempt(
  tx: Tx,
  input: {
    workspaceId: string;
    planId: string;
    operationId: string;
    attemptNumber: number;
    mode: "agent" | "wallet";
    signerAccount: string;
    intentHash: string;
    txReference?: string | null;
    outcome:
      | "precheck_rejected"
      | "submitted"
      | "confirmed"
      | "reverted"
      | "timeout_uncertain"
      | "cancelled_before_submit"
      | "duplicate_blocked";
    errorCode?: string | null;
    errorMessage?: string | null;
    rawEvidence?: Record<string, unknown>;
  }
) {
  await tx.query(
    `insert into execution_submission_attempts
     (workspace_id, plan_id, operation_id, attempt_number, mode, signer_account, intent_hash, tx_reference, outcome, error_code, error_message, raw_evidence)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     on conflict (operation_id, attempt_number) do nothing`,
    [
      input.workspaceId,
      input.planId,
      input.operationId,
      input.attemptNumber,
      input.mode,
      input.signerAccount || "unassigned",
      input.intentHash,
      input.txReference ?? null,
      input.outcome,
      input.errorCode ?? null,
      input.errorMessage ?? null,
      JSON.stringify(input.rawEvidence ?? {}),
    ]
  );
}

/**
 * Operational lifecycle controls for an execution plan.
 * Requires WRITERS role (owner or operator) enforced via RLS + requireRole.
 */
export async function controlExecutionPlan(
  db: Database,
  userId: string,
  workspaceId: string,
  input: {
    planId: string;
    action: ExecutionLifecycleControlAction;
    reason?: string;
    workerId?: string;
  }
): Promise<ExecutionPlanRecord> {
  const validWorkspaceId = requireUuid(workspaceId, "workspace");
  const validPlanId = requireUuid(input.planId, "plan");
  const reason = input.reason?.trim() || undefined;

  return transaction(db, userId, async (tx) => {
    const ctx = await loadPlanContext(tx, userId, validWorkspaceId, validPlanId, {
      lockPlan: true,
      lockOps: true,
    });
    const { plan, operations, activeRun } = ctx;

    switch (input.action) {
      case "start": {
        if (plan.status !== "authorized") {
          throw new StoreError("conflict", `Only authorized execution plans can be started (current: ${plan.status}).`);
        }
        validateResumeOrStartPreconditions(ctx, "start");
        await validatePlanStartAuthorizationInTx(tx, ctx, userId);

        const { rows } = await tx.query<Row>(
          `update execution_plans
           set status = 'executing', updated_at = now()
           where workspace_id = $1 and id = $2
           returning *`,
          [validWorkspaceId, validPlanId]
        );
        await tx.query(
          `update executions
           set status = 'executing', started_at = coalesce(started_at, now()), updated_at = now()
           where workspace_id = $1 and plan_id = $2 and status = 'pending'`,
          [validWorkspaceId, validPlanId]
        );
        if (["created", "investigating", "planning", "verifying", "awaiting_authorization"].includes(ctx.objective.status)) {
          await tx.query(
            "update objectives set status = 'executing', updated_at = now() where workspace_id = $1 and id = $2",
            [validWorkspaceId, plan.objectiveId]
          );
        }
        await transitionRunStage(tx, activeRun, "execute", { reason: "Execution plan started." });
        await emitLifecycleEvent(tx, validWorkspaceId, {
          objectiveId: plan.objectiveId,
          run: activeRun,
          stage: "execute",
          eventType: "plan_started",
          entityType: "objective",
          entityId: plan.objectiveId,
          detail: { planId: validPlanId, workerId: input.workerId ?? null, reason: reason ?? null },
        });
        return toRecord<ExecutionPlanRecord>(rows[0]);
      }

      case "pause": {
        if (plan.status === "paused") {
          return plan;
        }
        if (!PAUSABLE_PLAN_STATUSES.has(plan.status)) {
          throw new StoreError("conflict", `Cannot pause execution plan in status ${plan.status}.`);
        }
        const pauseReason = reason ?? "Paused by operator.";
        const nextPayload = {
          ...plan.payload,
          pausedFromStatus: plan.status,
          lastPausedAt: new Date().toISOString(),
        };
        const { rows } = await tx.query<Row>(
          `update execution_plans
           set status = 'paused', paused_at = now(), pause_reason = $3, payload = $4, updated_at = now()
           where workspace_id = $1 and id = $2
           returning *`,
          [validWorkspaceId, validPlanId, pauseReason, JSON.stringify(nextPayload)]
        );
        await tx.query(
          `update executions
           set status = 'paused', pause_reason = $3, updated_at = now()
           where workspace_id = $1 and plan_id = $2 and status in ('pending', 'executing', 'recovering')`,
          [validWorkspaceId, validPlanId, pauseReason]
        );
        await emitLifecycleEvent(tx, validWorkspaceId, {
          objectiveId: plan.objectiveId,
          run: activeRun,
          stage: "execute",
          eventType: "plan_paused",
          entityType: "objective",
          entityId: plan.objectiveId,
          detail: {
            planId: validPlanId,
            reason: pauseReason,
            blocksNewSubmissions: true,
            permitsReconciliation: true,
          },
        });
        return toRecord<ExecutionPlanRecord>(rows[0]);
      }

      case "resume": {
        if (plan.status !== "paused") {
          throw new StoreError("conflict", `Only paused execution plans can be resumed (current: ${plan.status}).`);
        }
        validateResumeOrStartPreconditions(ctx, "resume");
        const nextPayload = {
          ...plan.payload,
          lastResumedAt: new Date().toISOString(),
        };
        const { rows } = await tx.query<Row>(
          `update execution_plans
           set status = 'executing', paused_at = null, pause_reason = null, payload = $3, updated_at = now()
           where workspace_id = $1 and id = $2
           returning *`,
          [validWorkspaceId, validPlanId, JSON.stringify(nextPayload)]
        );
        await tx.query(
          `update executions
           set status = 'executing', pause_reason = null, started_at = coalesce(started_at, now()), updated_at = now()
           where workspace_id = $1 and plan_id = $2 and status = 'paused'`,
          [validWorkspaceId, validPlanId]
        );
        await transitionRunStage(tx, activeRun, "execute", { reason: "Execution plan resumed." });
        await emitLifecycleEvent(tx, validWorkspaceId, {
          objectiveId: plan.objectiveId,
          run: activeRun,
          stage: "execute",
          eventType: "plan_resumed",
          entityType: "objective",
          entityId: plan.objectiveId,
          detail: { planId: validPlanId, reason: reason ?? null },
        });
        return toRecord<ExecutionPlanRecord>(rows[0]);
      }

      case "cancel_unsubmitted": {
        if (plan.status === "completed") {
          throw new StoreError("conflict", "Completed execution plans cannot be cancelled.");
        }
        if (plan.status === "cancelled") {
          return plan;
        }
        const cancellableOps = operations.filter((op) => UNSUBMITTED_CANCELLABLE_OP_STATUSES.includes(op.status));
        const liveSubmittedOps = operations.filter((op) => LIVE_SUBMITTED_OP_STATUSES.has(op.status));
        const confirmedOps = operations.filter((op) => op.status === "confirmed");
        const preservedSubmittedIds = [...liveSubmittedOps, ...confirmedOps].map((op) => op.id);
        const cancelledIds = cancellableOps.map((op) => op.id);

        if (cancelledIds.length > 0) {
          await tx.query(
            `update execution_plan_operations
             set status = 'cancelled', lease_owner = null, lease_expires_at = null, fence = fence + 1, updated_at = now()
             where workspace_id = $1 and plan_id = $2 and id = any($3)`,
            [validWorkspaceId, validPlanId, cancelledIds]
          );
        }

        const allocationIds = cancellableOps
          .map((op) => op.allocationId)
          .filter((id): id is string => Boolean(id));
        if (allocationIds.length > 0) {
          await tx.query(
            `update capital_allocations
             set state = 'released', updated_at = now()
             where workspace_id = $1 and id = any($2) and state = 'reserved'`,
            [validWorkspaceId, allocationIds]
          );
        }

        const cancelPlanToCancelled = liveSubmittedOps.length === 0;
        const nextStatus: ExecutionPlanStatus = cancelPlanToCancelled ? "cancelled" : plan.status;
        const nextPayload = {
          ...plan.payload,
          cancelMode: "cancel_unsubmitted",
          unsubmittedCancelledAt: new Date().toISOString(),
          cancelledOperationIds: cancelledIds,
          preservedOperationIds: preservedSubmittedIds,
          onChainReversalAttempted: false,
          onChainReversalNote:
            preservedSubmittedIds.length > 0
              ? "Submitted and confirmed operations cannot be reversed on-chain; history and reconciliation tracking preserved."
              : null,
        };

        const { rows } = await tx.query<Row>(
          `update execution_plans
           set status = $3, payload = $4, updated_at = now()
           where workspace_id = $1 and id = $2
           returning *`,
          [validWorkspaceId, validPlanId, nextStatus, JSON.stringify(nextPayload)]
        );

        if (cancelPlanToCancelled) {
          await tx.query(
            `update executions
             set status = 'cancelled', finished_at = coalesce(finished_at, now()), updated_at = now()
             where workspace_id = $1 and plan_id = $2 and status in ('pending', 'paused')`,
            [validWorkspaceId, validPlanId]
          );
        }

        await emitLifecycleEvent(tx, validWorkspaceId, {
          objectiveId: plan.objectiveId,
          run: activeRun,
          stage: liveSubmittedOps.length > 0 ? "recover" : "execute",
          eventType: "unsubmitted_operations_cancelled",
          entityType: "objective",
          entityId: plan.objectiveId,
          detail: {
            planId: validPlanId,
            planCancelled: cancelPlanToCancelled,
            cancelledOperationIds: cancelledIds,
            preservedSubmittedOperationIds: preservedSubmittedIds,
            onChainReversalAttempted: false,
            reason: reason ?? null,
          },
        });
        return toRecord<ExecutionPlanRecord>(rows[0]);
      }

      case "retry_safe": {
        if (TERMINAL_PLAN_STATUSES.has(plan.status)) {
          throw new StoreError("conflict", `Cannot retry execution plan in terminal status ${plan.status}.`);
        }
        validateResumeOrStartPreconditions(ctx, "retry");

        // Strictly NEVER retry any operation that already attempted network submission or has a txReference.
        const safeToRetryIds = operations
          .filter(
            (op) =>
              (op.status === "failed" || op.status === "blocked") &&
              op.submissionCount === 0 &&
              !op.txReference
          )
          .map((op) => op.id);

        if (safeToRetryIds.length > 0) {
          await tx.query(
            `update execution_plan_operations
             set status = 'ready', reconciliation_status = 'pending', lease_owner = null, lease_expires_at = null,
                 fence = fence + 1, updated_at = now()
             where workspace_id = $1 and plan_id = $2 and id = any($3)`,
            [validWorkspaceId, validPlanId, safeToRetryIds]
          );
        }

        const hasUncertainSubmitted = operations.some(
          (op) =>
            LIVE_SUBMITTED_OP_STATUSES.has(op.status) ||
            ((op.status === "failed" || op.status === "blocked") && (op.submissionCount > 0 || Boolean(op.txReference)))
        );
        const nextPlanStatus: ExecutionPlanStatus =
          safeToRetryIds.length > 0 ? "executing" : hasUncertainSubmitted ? "recovering" : plan.status;

        const nextPayload = {
          ...plan.payload,
          lastSafeRetryAt: new Date().toISOString(),
          retriedOperationIds: safeToRetryIds,
        };
        const { rows } = await tx.query<Row>(
          `update execution_plans
           set status = $3, payload = $4, updated_at = now()
           where workspace_id = $1 and id = $2
           returning *`,
          [validWorkspaceId, validPlanId, nextPlanStatus, JSON.stringify(nextPayload)]
        );
        await emitLifecycleEvent(tx, validWorkspaceId, {
          objectiveId: plan.objectiveId,
          run: activeRun,
          stage: nextPlanStatus === "recovering" ? "recover" : "execute",
          eventType: "safe_retry_requested",
          entityType: "objective",
          entityId: plan.objectiveId,
          detail: {
            planId: validPlanId,
            retriedOperationIds: safeToRetryIds,
            uncertainOperationsReconcileOnly: hasUncertainSubmitted,
            reason: reason ?? null,
          },
        });
        return toRecord<ExecutionPlanRecord>(rows[0]);
      }

      case "request_reconcile": {
        if (plan.status === "cancelled" || plan.status === "abstained") {
          throw new StoreError("conflict", `Cannot request reconciliation for plan in status ${plan.status}.`);
        }
        const targetIds = operations
          .filter((op) => LIVE_SUBMITTED_OP_STATUSES.has(op.status) || Boolean(op.txReference))
          .filter((op) => op.status !== "confirmed")
          .map((op) => op.id);

        const nextPayload = {
          ...plan.payload,
          reconcileRequestedAt: new Date().toISOString(),
          reconcileTargetIds: targetIds,
        };
        // Note: preserves 'paused' status if paused so pause still blocks new submissions while permitting reconciliation.
        const { rows } = await tx.query<Row>(
          `update execution_plans
           set payload = $3, updated_at = now()
           where workspace_id = $1 and id = $2
           returning *`,
          [validWorkspaceId, validPlanId, JSON.stringify(nextPayload)]
        );
        await emitLifecycleEvent(tx, validWorkspaceId, {
          objectiveId: plan.objectiveId,
          run: activeRun,
          stage: "recover",
          eventType: "reconciliation_requested",
          entityType: "objective",
          entityId: plan.objectiveId,
          detail: { planId: validPlanId, targetOperationIds: targetIds, reason: reason ?? null },
        });
        return toRecord<ExecutionPlanRecord>(rows[0]);
      }

      case "trigger_reassessment": {
        if (TERMINAL_PLAN_STATUSES.has(plan.status)) {
          throw new StoreError("conflict", `Cannot reassess execution plan in terminal status ${plan.status}.`);
        }
        const nextPayload = {
          ...plan.payload,
          reassessmentRequestedAt: new Date().toISOString(),
          reassessmentReason: reason ?? "Operator requested reassessment.",
        };
        const { rows } = await tx.query<Row>(
          `update execution_plans
           set status = 'recovering', payload = $3, updated_at = now()
           where workspace_id = $1 and id = $2
           returning *`,
          [validWorkspaceId, validPlanId, JSON.stringify(nextPayload)]
        );
        await tx.query(
          `update executions
           set status = 'recovering', updated_at = now()
           where workspace_id = $1 and plan_id = $2 and status in ('pending', 'executing')`,
          [validWorkspaceId, validPlanId]
        );
        await transitionRunStage(tx, activeRun, "recover", {
          revisitAllowed: true,
          reason: reason ?? "Reassessment triggered.",
        });
        await emitLifecycleEvent(tx, validWorkspaceId, {
          objectiveId: plan.objectiveId,
          run: activeRun,
          stage: "recover",
          eventType: "plan_reassessment_triggered",
          entityType: "objective",
          entityId: plan.objectiveId,
          detail: { planId: validPlanId, reason: reason ?? null },
        });
        return toRecord<ExecutionPlanRecord>(rows[0]);
      }

      default: {
        throw new StoreError("invalid", `Unsupported execution lifecycle control action: ${String(input.action)}`);
      }
    }
  });
}

async function claimReadyOperationsInTx(
  tx: Tx,
  workspaceId: string,
  planId: string,
  workerId: string,
  limit: number,
  separation?: { userId: string; objectiveId: string; strategyId: string; enforce: boolean }
): Promise<{
  claimed: ExecutionPlanOperationRecord[];
  staleSubmittingRecovered: ExecutionPlanOperationRecord[];
  blockedBySeparation: boolean;
}> {
  // First, any stale 'submitting' lease whose fence expired must NEVER be auto-resubmitted; promote to reconciliation_required.
  const staleRes = await tx.query<Row>(
    `update execution_plan_operations
     set status = 'reconciliation_required',
         reconciliation_status = 'reconciliation_required',
         lease_owner = null,
         lease_expires_at = null,
         fence = fence + 1,
         updated_at = now()
     where workspace_id = $1 and plan_id = $2
       and status = 'submitting'
       and (lease_expires_at is null or lease_expires_at < now())
     returning *`,
    [workspaceId, planId]
  );

  const enforceSep = Boolean(separation?.enforce);
  const sepUserId = separation?.userId ?? null;
  const sepObjId = separation?.objectiveId ?? null;
  const sepStratId = separation?.strategyId ?? null;

  // Claim DAG-ready operations whose dependencies are all 'confirmed' and which have never attempted broadcast.
  const claimRes = await tx.query<Row>(
    `with candidate as (
       select op.id
       from execution_plan_operations op
       where op.workspace_id = $1
         and op.plan_id = $2
         and op.status = any($3::text[])
         and op.submission_count = 0
         and op.tx_reference is null
         and (op.lease_expires_at is null or op.lease_expires_at < now())
         and (
           not $7::boolean
           or not exists (
             select 1 from authorizations a
             where a.workspace_id = $1
               and a.id = coalesce(
                 op.authorization_id,
                 (
                   select a2.id from authorizations a2
                   where a2.workspace_id = $1
                     and a2.revoked_at is null
                     and a2.expires_at > now()
                     and (a2.plan_id = op.plan_id or (a2.plan_id is null and a2.objective_id = $9::uuid and a2.strategy_id = $10::uuid))
                   order by a2.created_at desc
                   limit 1
                 )
               )
               and a.authorized_by = $8::uuid
           )
         )
         and not exists (
           select 1
           from execution_plan_operations dep
           where dep.plan_id = op.plan_id
             and dep.operation_key = any(op.depends_on_keys)
             and dep.status <> 'confirmed'
         )
       order by op.sequence_order asc, op.created_at asc
       limit $4
       for update of op skip locked
     )
     update execution_plan_operations op
     set lease_owner = $5,
         lease_expires_at = now() + make_interval(secs => $6),
         fence = op.fence + 1,
         updated_at = now()
     from candidate c
     where op.id = c.id
     returning op.*`,
    [
      workspaceId,
      planId,
      CLAIMABLE_READY_OP_STATUSES,
      limit,
      workerId,
      LEASE_SECONDS,
      enforceSep,
      sepUserId,
      sepObjId,
      sepStratId,
    ]
  );

  let blockedBySeparation = false;
  if (claimRes.rows.length === 0 && enforceSep && sepUserId) {
    const { rows: sepRows } = await tx.query<{ id: string }>(
      `select op.id
       from execution_plan_operations op
       where op.workspace_id = $1
         and op.plan_id = $2
         and op.status = any($3::text[])
         and op.submission_count = 0
         and op.tx_reference is null
         and (op.lease_expires_at is null or op.lease_expires_at < now())
         and exists (
           select 1 from authorizations a
           where a.workspace_id = $1
             and a.id = coalesce(
               op.authorization_id,
               (
                 select a2.id from authorizations a2
                 where a2.workspace_id = $1
                   and a2.revoked_at is null
                   and a2.expires_at > now()
                   and (a2.plan_id = op.plan_id or (a2.plan_id is null and a2.objective_id = $4::uuid and a2.strategy_id = $5::uuid))
                 order by a2.created_at desc
                 limit 1
               )
             )
             and a.authorized_by = $6::uuid
         )
       limit 1`,
      [workspaceId, planId, CLAIMABLE_READY_OP_STATUSES, sepObjId, sepStratId, sepUserId]
    );
    blockedBySeparation = sepRows.length > 0;
  }

  return {
    claimed: claimRes.rows.map((r) => toRecord<ExecutionPlanOperationRecord>(r)),
    staleSubmittingRecovered: staleRes.rows.map((r) => toRecord<ExecutionPlanOperationRecord>(r)),
    blockedBySeparation,
  };
}

interface SigningPrecheckResult {
  allowed: boolean;
  separationBlocked?: boolean;
  mode: "agent" | "wallet";
  signerAccount: string;
  code?: string;
  reason?: string;
}

async function validateOperationSigningAuthority(
  tx: Tx,
  userId: string,
  ctx: LoadedPlanContext,
  op: ExecutionPlanOperationRecord,
  hasInjectedSubmit: boolean
): Promise<SigningPrecheckResult> {
  let authRow: Row | undefined;
  if (op.authorizationId) {
    authRow = (
      await tx.query<Row>(
        "select * from authorizations where workspace_id = $1 and id = $2",
        [ctx.plan.workspaceId, op.authorizationId]
      )
    ).rows[0];
  } else {
    authRow = (
      await tx.query<Row>(
        `select * from authorizations
         where workspace_id = $1 and objective_id = $2 and strategy_id = $3
           and (plan_id = $4 or plan_id is null)
           and revoked_at is null and expires_at > now()
         order by created_at desc limit 1`,
        [ctx.plan.workspaceId, ctx.plan.objectiveId, ctx.plan.strategyId, ctx.plan.id]
      )
    ).rows[0];
  }

  const walletRow = op.walletId
    ? (
        await tx.query<Row>(
          "select * from wallets where workspace_id = $1 and id = $2 and disabled_at is null",
          [ctx.plan.workspaceId, op.walletId]
        )
      ).rows[0]
    : undefined;

  const scopePayload = (authRow?.scope_payload as Record<string, unknown> | undefined) ?? {};
  const bindingPayload =
    scopePayload.binding && typeof scopePayload.binding === "object" && !Array.isArray(scopePayload.binding)
      ? (scopePayload.binding as Record<string, unknown>)
      : {};
  const opSigners =
    scopePayload.operationSigners &&
    typeof scopePayload.operationSigners === "object" &&
    !Array.isArray(scopePayload.operationSigners)
      ? (scopePayload.operationSigners as Record<string, unknown>)
      : {};
  const expectedEffects = op.expectedEffects ?? {};
  const planPayload = ctx.plan.payload ?? {};

  const rawMode =
    bindingPayload.mode ??
    scopePayload.mode ??
    expectedEffects.mode ??
    planPayload.mode ??
    "wallet";
  const mode: "agent" | "wallet" = rawMode === "agent" ? "agent" : "wallet";

  const signerAccount = String(
    bindingPayload.signerAccount ??
      scopePayload.signerAccount ??
      opSigners[op.id] ??
      expectedEffects.signerAccount ??
      walletRow?.address ??
      planPayload.signerAccount ??
      ""
  );

  // Environment guard: demo workspaces never perform live financial mutations.
  if (ctx.environment === "demo" || ctx.plan.environment === "demo") {
    return {
      allowed: false,
      mode,
      signerAccount,
      code: "demo_execution_blocked",
      reason: "Demo workspaces cannot execute live on-chain transactions.",
    };
  }

  // Authorization existence, revocation, and expiry validation.
  if (!authRow) {
    return {
      allowed: false,
      mode,
      signerAccount,
      code: "unauthorized_execution",
      reason: "No valid scoped authorization exists for this operation.",
    };
  }
  if (authRow.revoked_at !== null) {
    return {
      allowed: false,
      mode,
      signerAccount,
      code: "authorization_revoked",
      reason: "Authorization has been revoked.",
    };
  }
  if (Date.parse(String(authRow.expires_at)) <= Date.now()) {
    return {
      allowed: false,
      mode,
      signerAccount,
      code: "authorization_expired",
      reason: "Authorization has expired.",
    };
  }

  const approvedOps = (authRow.approved_operations as string[] | undefined) ?? [];
  if (!approvedOps.includes(op.kind)) {
    return {
      allowed: false,
      mode,
      signerAccount,
      code: "operation_not_authorized",
      reason: `Operation kind ${op.kind} is not included in approved authorization scope.`,
    };
  }

  const writerApproverCount = await getWriterApproverCountInTx(tx, ctx.plan.workspaceId);
  if (writerApproverCount > 1 && String(authRow.authorized_by) === userId) {
    return {
      allowed: false,
      separationBlocked: true,
      mode,
      signerAccount,
      code: "separation_of_duties_required",
      reason: "Authorizer cannot self-execute their own authorization in a multi-member workspace.",
    };
  }

  // Testnet-only guard for delegated server agent signing.
  if (mode === "agent") {
    if (
      ctx.plan.environment === "mainnet" ||
      op.network === "hedera-mainnet" ||
      op.network === "unichain-mainnet"
    ) {
      return {
        allowed: false,
        mode,
        signerAccount,
        code: "mainnet_agent_signing_forbidden",
        reason: "Delegated server agent signing is strictly restricted to hedera-testnet and never allowed on mainnet.",
      };
    }
    if (op.network !== "hedera-testnet") {
      return {
        allowed: false,
        mode,
        signerAccount,
        code: "unsupported_agent_network",
        reason: `Delegated server agent signing is restricted to hedera-testnet (received ${op.network}).`,
      };
    }
    if (ctx.policy.permissions?.allowAgentExecution === false) {
      return {
        allowed: false,
        mode,
        signerAccount,
        code: "agent_execution_disabled_by_policy",
        reason: "Policy prohibits delegated agent execution.",
      };
    }
    const requireLiveSigner =
      !hasInjectedSubmit ||
      scopePayload.requireLiveAgentSigner === true ||
      planPayload.requireLiveAgentSigner === true;
    if (requireLiveSigner && !agentSigner()) {
      return {
        allowed: false,
        mode,
        signerAccount,
        code: "agent_signer_unavailable",
        reason: "Dedicated hedera-testnet agent signer is not configured or enabled.",
      };
    }
  } else {
    // Wallet mode never signs server-side without signed transaction bytes unless an explicit submit callback handles wallet-signed broadcast.
    const hasSignedBytes = Boolean(
      expectedEffects.signedBytes || op.settlementVerification?.signedBytes
    );
    const requiresSignedBytesExplicitly = expectedEffects.requireSignedBytes === true;
    if ((!hasInjectedSubmit || requiresSignedBytesExplicitly) && !hasSignedBytes) {
      return {
        allowed: false,
        mode,
        signerAccount,
        code: "wallet_signature_required",
        reason: "Wallet mode never signs server-side without caller-supplied signed bytes.",
      };
    }
  }

  return { allowed: true, mode, signerAccount };
}

function normalizeReconcileResult(
  op: ExecutionPlanOperationRecord,
  raw: Awaited<ReturnType<NonNullable<ExecutionLifecycleDeps["reconcileOp"]>>>
): {
  nextStatus: PlanOperationStatus;
  stageStatus: ReconciliationStageStatus;
  reason: string;
  evidence: Record<string, unknown>;
  actualInputAmount: BaseUnits | null;
  actualOutputAmount: BaseUnits | null;
  actualFeeAmount: BaseUnits | null;
  recoveryRequired: boolean;
  trigger: string;
} {
  if ("proof" in raw) {
    const ev = raw.proof.evidence;
    const recoveryRequired =
      raw.nextStatus === "reconciliation_required" || raw.nextStatus === "failed";
    return {
      nextStatus: raw.nextStatus,
      stageStatus: raw.proof.stageStatus,
      reason: raw.proof.reason,
      evidence: {
        checks: raw.proof.checks,
        verified: raw.proof.verified,
        verifiedAt: raw.proof.verifiedAt,
        reason: raw.proof.reason,
        blockOrConsensusRef: ev?.blockOrConsensusRef ?? null,
      },
      actualInputAmount: ev?.actualInputAmount ?? op.actualInputAmount ?? null,
      actualOutputAmount: ev?.actualOutputAmount ?? op.actualOutputAmount ?? null,
      actualFeeAmount: ev?.actualFeeAmount ?? op.actualFeeAmount ?? null,
      recoveryRequired,
      trigger: raw.nextStatus === "failed" ? "failed_tx" : "unknown_tx_outcome",
    };
  }
  const nextStatus = raw.nextStatus;
  const stageStatus: ReconciliationStageStatus =
    nextStatus === "confirmed"
      ? "settlement_verified"
      : nextStatus === "failed"
        ? "failed"
        : "reconciliation_required";
  const recoveryRequired =
    Boolean(raw.recoveryRequired) ||
    nextStatus === "reconciliation_required" ||
    nextStatus === "failed";
  return {
    nextStatus,
    stageStatus,
    reason: raw.reason ?? `Reconciled operation to ${nextStatus}.`,
    evidence: {
      reason: raw.reason ?? null,
      objectiveCompleted: raw.objectiveCompleted ?? null,
      remainingShortfall: raw.remainingShortfall ?? null,
      reconciledAt: new Date().toISOString(),
    },
    actualInputAmount: raw.actualInputAmount ?? op.actualInputAmount ?? null,
    actualOutputAmount: raw.actualOutputAmount ?? op.actualOutputAmount ?? null,
    actualFeeAmount: raw.actualFeeAmount ?? op.actualFeeAmount ?? null,
    recoveryRequired,
    trigger: raw.trigger ?? (nextStatus === "failed" ? "failed_tx" : "unknown_tx_outcome"),
  };
}

function computeConfirmedMetrics(
  objective: ObjectiveRecord,
  operations: ExecutionPlanOperationRecord[]
): {
  allNonCancelledConfirmed: boolean;
  confirmedSettled: BaseUnits;
  actualFeesUsdc: BaseUnits;
  remainingShortfall: BaseUnits;
  confirmedOperationIds: string[];
} {
  const confirmedOps = operations.filter((op) => op.status === "confirmed");
  const allNonCancelledConfirmed =
    operations.length > 0 &&
    confirmedOps.length > 0 &&
    operations.every((op) => op.status === "confirmed" || op.status === "cancelled");

  let settledSum = ZERO;
  let feeSum = ZERO;

  const NON_SETTLEMENT_KINDS = new Set([
    "token-association",
    "allowance-approval",
    "hcs-anchor",
    "reconcile",
    "evidence-purchase",
  ]);

  for (const op of confirmedOps) {
    // Only credit output toward objective settlement for value-moving/settlement ops targeting objective.assetId.
    const contributesToSettlement =
      !NON_SETTLEMENT_KINDS.has(op.kind) &&
      (op.outputAssetId === objective.assetId ||
        (op.outputAssetId === null && op.inputAssetId === objective.assetId && op.kind === "settlement-transfer"));
    if (contributesToSettlement) {
      const amount = op.actualOutputAmount ?? op.expectedOutputAmount ?? op.inputAmount;
      settledSum += BigInt(parseExactBaseUnits(amount, "settledAmount", true));
    }
    if (op.actualFeeAmount && (!op.actualFeeAssetId || op.actualFeeAssetId === objective.assetId)) {
      feeSum += BigInt(parseExactBaseUnits(op.actualFeeAmount, "feeAmount", true));
    }
  }

  const confirmedSettled = settledSum.toString();
  const actualFeesUsdc = feeSum.toString();
  const remainingShortfall = exactSubFloorZero(objective.targetAmount, confirmedSettled);

  return {
    allNonCancelledConfirmed,
    confirmedSettled,
    actualFeesUsdc,
    remainingShortfall,
    confirmedOperationIds: confirmedOps.map((op) => op.id),
  };
}

/**
 * Advances one execution plan through bounded lifecycle steps without holding DB transactions open across
 * external RPC/Mirror calls. Enforces pause/emergency_pause blocking on new submissions while still permitting
 * reconciliation of already-submitted operations.
 */
export async function stepExecutionLifecycle(
  db: Database,
  userId: string,
  workspaceId: string,
  input: {
    planId: string;
    maxSteps?: number;
    workerId?: string;
    deps?: ExecutionLifecycleDeps;
  }
): Promise<{
  planStatus: ExecutionPlanStatus;
  processedOps: number;
  reconciledOps: number;
  recoveryTriggered: boolean;
  auditRecordId: string | null;
}> {
  const validWorkspaceId = requireUuid(workspaceId, "workspace");
  const validPlanId = requireUuid(input.planId, "plan");
  const maxSteps = Math.max(1, Math.min(input.maxSteps ?? DEFAULT_MAX_STEPS, MAX_STEPS_CAP));
  const workerId = input.workerId?.trim() || "lifecycle-worker";
  const deps = input.deps ?? {};

  let processedOps = 0;
  let reconciledOps = 0;
  let recoveryTriggered = false;
  let recoverySignal: RecoverySignal | null = null;

  // 1. Short read/lock check for initial context and terminal early-exit.
  const initial = await transaction(db, userId, async (tx) => {
    const ctx = await loadPlanContext(tx, userId, validWorkspaceId, validPlanId);
    return ctx;
  });

  if (TERMINAL_PLAN_STATUSES.has(initial.plan.status)) {
    const existingAuditId =
      typeof initial.plan.payload?.completionAuditRecordId === "string"
        ? initial.plan.payload.completionAuditRecordId
        : null;
    return {
      planStatus: initial.plan.status,
      processedOps: 0,
      reconciledOps: 0,
      recoveryTriggered: false,
      auditRecordId: existingAuditId,
    };
  }

  // 2. Phase A: Reconcile already-submitted / confirming / reconciliation_required operations.
  // Crucially, reconciliation MUST proceed even when plan.status === 'paused' or policy executionPaused is active.
  const opsToReconcile = initial.operations
    .filter((op) => RECONCILABLE_OP_STATUSES.includes(op.status))
    .slice(0, maxSteps);

  for (const op of opsToReconcile) {
    if (deps.reconcileOp) {
      let recOutcome: ReturnType<typeof normalizeReconcileResult> | null = null;
      let recErr: string | null = null;
      try {
        const raw = await deps.reconcileOp({
          db,
          userId,
          workspaceId: validWorkspaceId,
          plan: initial.plan,
          operation: op,
        });
        recOutcome = normalizeReconcileResult(op, raw);
      } catch (err) {
        recErr = err instanceof Error ? err.message : "Reconciliation call failed.";
      }

      const recTxResult = await transaction(db, userId, async (tx) => {
        const ctx = await loadPlanContext(tx, userId, validWorkspaceId, validPlanId);
        const currentOpRow = (
          await tx.query<Row>(
            "select * from execution_plan_operations where workspace_id = $1 and id = $2 for update",
            [validWorkspaceId, op.id]
          )
        ).rows[0];
        if (!currentOpRow) return { didReconcile: false, signal: null as RecoverySignal | null };
        const currentOp = toRecord<ExecutionPlanOperationRecord>(currentOpRow);
        if (!RECONCILABLE_OP_STATUSES.includes(currentOp.status)) {
          return { didReconcile: false, signal: null as RecoverySignal | null };
        }

        if (!recOutcome) {
          await tx.query(
            `update execution_plan_operations
             set status = 'reconciliation_required',
                 reconciliation_status = 'reconciliation_required',
                 reconciliation_evidence = reconciliation_evidence || $3::jsonb,
                 updated_at = now()
             where workspace_id = $1 and id = $2`,
            [validWorkspaceId, op.id, JSON.stringify({ lastError: recErr })]
          );
          return {
            didReconcile: true,
            signal: {
              operation: currentOp,
              trigger: "unknown_tx_outcome",
              reason: recErr ?? "Reconciliation failed.",
            } satisfies RecoverySignal,
          };
        }

        const nextStatus = recOutcome.nextStatus;
        await tx.query(
          `update execution_plan_operations
           set status = $3,
               reconciliation_status = $4,
               reconciliation_evidence = reconciliation_evidence || $5::jsonb,
               actual_input_amount = coalesce($6, actual_input_amount),
               actual_output_amount = coalesce($7, actual_output_amount),
               actual_fee_amount = coalesce($8, actual_fee_amount),
               confirmed_at = case when $3 = 'confirmed' then coalesce(confirmed_at, now()) else confirmed_at end,
               lease_owner = null,
               lease_expires_at = null,
               fence = fence + 1,
               updated_at = now()
           where workspace_id = $1 and id = $2`,
          [
            validWorkspaceId,
            op.id,
            nextStatus,
            recOutcome.stageStatus,
            JSON.stringify(recOutcome.evidence),
            recOutcome.actualInputAmount,
            recOutcome.actualOutputAmount,
            recOutcome.actualFeeAmount,
          ]
        );

        await emitLifecycleEvent(tx, validWorkspaceId, {
          objectiveId: ctx.plan.objectiveId,
          run: ctx.activeRun,
          stage: nextStatus === "confirmed" ? "execute" : "recover",
          eventType:
            nextStatus === "confirmed" ? "operation_reconciled_confirmed" : "operation_reconciliation_updated",
          entityType: "objective",
          entityId: ctx.plan.objectiveId,
          detail: {
            planId: validPlanId,
            operationId: op.id,
            operationKey: op.operationKey,
            previousStatus: currentOp.status,
            nextStatus,
            reason: recOutcome.reason,
          },
        });

        return {
          didReconcile: true,
          signal: recOutcome.recoveryRequired
            ? ({
                operation: currentOp,
                trigger: recOutcome.trigger,
                reason: recOutcome.reason,
              } satisfies RecoverySignal)
            : null,
        };
      });
      if (recTxResult.didReconcile) {
        reconciledOps++;
        processedOps++;
      }
      if (recTxResult.signal) {
        recoverySignal ??= recTxResult.signal;
      }
    } else if (op.reconciliationStatus === "settlement_verified" && op.txReference) {
      // Pure DB promotion when prior reconciliation proof was already persisted.
      await transaction(db, userId, async (tx) => {
        const ctx = await loadPlanContext(tx, userId, validWorkspaceId, validPlanId);
        const { rowCount } = await tx.query(
          `update execution_plan_operations
           set status = 'confirmed', confirmed_at = coalesce(confirmed_at, now()),
               lease_owner = null, lease_expires_at = null, fence = fence + 1, updated_at = now()
           where workspace_id = $1 and id = $2 and status = any($3::text[]) and reconciliation_status = 'settlement_verified'`,
          [validWorkspaceId, op.id, RECONCILABLE_OP_STATUSES]
        );
        if (rowCount) {
          reconciledOps++;
          processedOps++;
          await emitLifecycleEvent(tx, validWorkspaceId, {
            objectiveId: ctx.plan.objectiveId,
            run: ctx.activeRun,
            stage: "execute",
            eventType: "operation_reconciled_confirmed",
            entityType: "objective",
            entityId: ctx.plan.objectiveId,
            detail: { planId: validPlanId, operationId: op.id, operationKey: op.operationKey },
          });
        }
      });
    }
  }

  // 3. Phase B: Advance eligible unsubmitted operations if NOT paused and budget remains.
  const preAdvanceCtx = await transaction(db, userId, async (tx) => {
    return loadPlanContext(tx, userId, validWorkspaceId, validPlanId);
  });

  const policyPaused = Boolean(preAdvanceCtx.policy.permissions?.executionPaused);
  const planPaused = preAdvanceCtx.plan.status === "paused";
  const isPaused = policyPaused || planPaused;
  const remainingSteps = maxSteps - processedOps;

  if (isPaused) {
    const waitingOps = preAdvanceCtx.operations.filter((op) =>
      CLAIMABLE_READY_OP_STATUSES.includes(op.status)
    );
    if (waitingOps.length > 0) {
      await transaction(db, userId, async (tx) => {
        const ctx = await loadPlanContext(tx, userId, validWorkspaceId, validPlanId);
        await emitLifecycleEvent(tx, validWorkspaceId, {
          objectiveId: ctx.plan.objectiveId,
          run: ctx.activeRun,
          stage: "execute",
          eventType: "execution_blocked_by_pause",
          entityType: "objective",
          entityId: ctx.plan.objectiveId,
          detail: {
            planId: validPlanId,
            policyPaused,
            planPaused,
            waitingOperationIds: waitingOps.map((o) => o.id),
          },
        });
      });
    }
  } else if (
    remainingSteps > 0 &&
    ["authorized", "executing", "recovering"].includes(preAdvanceCtx.plan.status)
  ) {
    // Expiry & objective liveness check before advancing any new ops.
    if (isPlanExpired(preAdvanceCtx.plan) || !isObjectiveLiveAndUnexpired(preAdvanceCtx.objective)) {
      const reason = isPlanExpired(preAdvanceCtx.plan)
        ? "Execution plan expired before completion."
        : "Objective is inactive or deadline has passed.";
      const trigger = isPlanExpired(preAdvanceCtx.plan) ? "quote_expiration" : "reduced_remaining_deadline";
      recoverySignal ??= { operation: null, trigger, reason };
    } else {
      // Transition authorized -> executing and claim ready operations inside a short TX.
      let claimedOps: ExecutionPlanOperationRecord[] = [];
      let staleRecovered: ExecutionPlanOperationRecord[] = [];
      let separationBlocked = false;

      if (deps.claimReadyOps) {
        const preClaimSepCheck = await transaction(db, userId, async (tx) => {
          const ctx = await loadPlanContext(tx, userId, validWorkspaceId, validPlanId, { lockPlan: true });
          const writerApproverCount = await getWriterApproverCountInTx(tx, validWorkspaceId);
          if (writerApproverCount > 1) {
            const { rows: authRows } = await tx.query<{ authorized_by: string }>(
              `select distinct authorized_by from authorizations
               where workspace_id = $1 and revoked_at is null and expires_at > now()
                 and (plan_id = $2 or (plan_id is null and objective_id = $3 and strategy_id = $4))`,
              [validWorkspaceId, validPlanId, ctx.plan.objectiveId, ctx.plan.strategyId]
            );
            if (authRows.length > 0 && authRows.every((r) => String(r.authorized_by) === userId)) {
              return { blocked: true };
            }
          }
          if (ctx.plan.status === "authorized") {
            await tx.query(
              "update execution_plans set status = 'executing', updated_at = now() where workspace_id = $1 and id = $2",
              [validWorkspaceId, validPlanId]
            );
            if (["created", "investigating", "planning", "verifying", "awaiting_authorization"].includes(ctx.objective.status)) {
              await tx.query(
                "update objectives set status = 'executing', updated_at = now() where workspace_id = $1 and id = $2",
                [validWorkspaceId, ctx.plan.objectiveId]
              );
            }
            await transitionRunStage(tx, ctx.activeRun, "execute");
          }
          return { blocked: false };
        });
        separationBlocked = preClaimSepCheck.blocked;
        if (!separationBlocked) {
          claimedOps = (
            await deps.claimReadyOps({
              db,
              userId,
              workspaceId: validWorkspaceId,
              plan: preAdvanceCtx.plan,
              workerId,
              limit: remainingSteps,
            })
          ).slice(0, remainingSteps);
        }
      } else {
        const claimResult = await transaction(db, userId, async (tx) => {
          const ctx = await loadPlanContext(tx, userId, validWorkspaceId, validPlanId, { lockPlan: true });
          if (ctx.policy.permissions?.executionPaused || ctx.plan.status === "paused") {
            return { claimed: [], staleSubmittingRecovered: [], blockedBySeparation: false };
          }
          const writerApproverCount = await getWriterApproverCountInTx(tx, validWorkspaceId);
          const res = await claimReadyOperationsInTx(tx, validWorkspaceId, validPlanId, workerId, remainingSteps, {
            userId,
            objectiveId: ctx.plan.objectiveId,
            strategyId: ctx.plan.strategyId,
            enforce: writerApproverCount > 1,
          });
          if (ctx.plan.status === "authorized" && res.claimed.length > 0) {
            await tx.query(
              "update execution_plans set status = 'executing', updated_at = now() where workspace_id = $1 and id = $2",
              [validWorkspaceId, validPlanId]
            );
            if (["created", "investigating", "planning", "verifying", "awaiting_authorization"].includes(ctx.objective.status)) {
              await tx.query(
                "update objectives set status = 'executing', updated_at = now() where workspace_id = $1 and id = $2",
                [validWorkspaceId, ctx.plan.objectiveId]
              );
            }
            await transitionRunStage(tx, ctx.activeRun, "execute");
          }
          return res;
        });
        claimedOps = claimResult.claimed;
        staleRecovered = claimResult.staleSubmittingRecovered;
        separationBlocked = claimResult.blockedBySeparation;
      }

      if (separationBlocked && claimedOps.length === 0) {
        await transaction(db, userId, async (tx) => {
          const ctx = await loadPlanContext(tx, userId, validWorkspaceId, validPlanId);
          await emitLifecycleEvent(tx, validWorkspaceId, {
            objectiveId: ctx.plan.objectiveId,
            run: ctx.activeRun,
            stage: "execute",
            eventType: "execution_blocked_by_separation_of_duties",
            entityType: "objective",
            entityId: ctx.plan.objectiveId,
            detail: { planId: validPlanId, actorUserId: userId },
          });
        });
      }

      if (staleRecovered.length > 0) {
        recoverySignal ??= {
          operation: staleRecovered[0],
          trigger: "unknown_tx_outcome",
          reason: "Submitting operation lease expired; moved to reconciliation_required instead of retrying.",
        };
      }

      for (const claimedOp of claimedOps) {
        // Re-check policy pause & signing authority in short TX before external calls.
        const precheck = await transaction(db, userId, async (tx) => {
          const ctx = await loadPlanContext(tx, userId, validWorkspaceId, validPlanId);
          if (ctx.policy.permissions?.executionPaused || ctx.plan.status === "paused") {
            return {
              ok: false as const,
              paused: true,
              separationBlocked: false,
              mode: "wallet" as const,
              signerAccount: "",
              code: "execution_paused",
              reason: "Execution paused before submission.",
              ctx,
            };
          }
          const signing = await validateOperationSigningAuthority(
            tx,
            userId,
            ctx,
            claimedOp,
            Boolean(deps.submitOperation)
          );
          if (!signing.allowed) {
            return {
              ok: false as const,
              paused: false,
              separationBlocked: Boolean(signing.separationBlocked),
              mode: signing.mode,
              signerAccount: signing.signerAccount,
              code: signing.code ?? "precheck_rejected",
              reason: signing.reason ?? "Operation signing authority check failed.",
              ctx,
            };
          }
          return {
            ok: true as const,
            mode: signing.mode,
            signerAccount: signing.signerAccount,
            ctx,
          };
        });

        if (!precheck.ok) {
          if (precheck.paused || precheck.separationBlocked) {
            await transaction(db, userId, async (tx) => {
              // Release lease cleanly without submitting or blocking the operation.
              await tx.query(
                `update execution_plan_operations
                 set lease_owner = null, lease_expires_at = null, updated_at = now()
                 where workspace_id = $1 and id = $2 and fence = $3`,
                [validWorkspaceId, claimedOp.id, claimedOp.fence]
              );
            });
            continue;
          }
          await transaction(db, userId, async (tx) => {
            await tx.query(
              `update execution_plan_operations
               set status = 'blocked', lease_owner = null, lease_expires_at = null,
                   reconciliation_evidence = reconciliation_evidence || $4::jsonb,
                   fence = fence + 1, updated_at = now()
               where workspace_id = $1 and id = $2 and fence = $3`,
              [
                validWorkspaceId,
                claimedOp.id,
                claimedOp.fence,
                JSON.stringify({ blockedCode: precheck.code, blockedReason: precheck.reason }),
              ]
            );
            const attemptNumber = await nextAttemptNumberInTx(tx, validWorkspaceId, claimedOp.id);
            const intentHash = buildOperationIntentHash(precheck.ctx.plan, claimedOp, attemptNumber);
            await recordSubmissionAttempt(tx, {
              workspaceId: validWorkspaceId,
              planId: validPlanId,
              operationId: claimedOp.id,
              attemptNumber,
              mode: precheck.mode,
              signerAccount: precheck.signerAccount,
              intentHash,
              outcome: "precheck_rejected",
              errorCode: precheck.code,
              errorMessage: precheck.reason,
            });
            await emitLifecycleEvent(tx, validWorkspaceId, {
              objectiveId: precheck.ctx.plan.objectiveId,
              run: precheck.ctx.activeRun,
              stage: "execute",
              eventType: "operation_precheck_blocked",
              entityType: "objective",
              entityId: precheck.ctx.plan.objectiveId,
              detail: {
                planId: validPlanId,
                operationId: claimedOp.id,
                operationKey: claimedOp.operationKey,
                code: precheck.code,
                reason: precheck.reason,
                mode: precheck.mode,
                network: claimedOp.network,
              },
            });
          });
          processedOps++;
          continue;
        }

        // Optional external safety verification OUTSIDE DB TX.
        if (deps.verifySafety) {
          const safety = await deps.verifySafety({
            db,
            userId,
            workspaceId: validWorkspaceId,
            plan: precheck.ctx.plan,
            operation: claimedOp,
            policy: precheck.ctx.policy,
            objective: precheck.ctx.objective,
          });
          if (!safety.safe) {
            await transaction(db, userId, async (tx) => {
              await tx.query(
                `update execution_plan_operations
                 set status = 'blocked', lease_owner = null, lease_expires_at = null,
                     reconciliation_evidence = reconciliation_evidence || $4::jsonb,
                     fence = fence + 1, updated_at = now()
                 where workspace_id = $1 and id = $2 and fence = $3`,
                [
                  validWorkspaceId,
                  claimedOp.id,
                  claimedOp.fence,
                  JSON.stringify({ safetyCode: safety.code ?? "safety_rejected", safetyReason: safety.reason ?? "Safety check failed." }),
                ]
              );
              const attemptNumber = await nextAttemptNumberInTx(tx, validWorkspaceId, claimedOp.id);
              const intentHash = buildOperationIntentHash(precheck.ctx.plan, claimedOp, attemptNumber);
              await recordSubmissionAttempt(tx, {
                workspaceId: validWorkspaceId,
                planId: validPlanId,
                operationId: claimedOp.id,
                attemptNumber,
                mode: precheck.mode,
                signerAccount: precheck.signerAccount,
                intentHash,
                outcome: "precheck_rejected",
                errorCode: safety.code ?? "safety_rejected",
                errorMessage: safety.reason ?? "Safety verification failed.",
              });
              await emitLifecycleEvent(tx, validWorkspaceId, {
                objectiveId: precheck.ctx.plan.objectiveId,
                run: precheck.ctx.activeRun,
                stage: "challenge",
                eventType: "operation_safety_blocked",
                entityType: "objective",
                entityId: precheck.ctx.plan.objectiveId,
                detail: {
                  planId: validPlanId,
                  operationId: claimedOp.id,
                  code: safety.code ?? "safety_rejected",
                  reason: safety.reason ?? "Safety verification failed.",
                },
              });
            });
            recoverySignal ??= {
              operation: claimedOp,
              trigger: safety.code ?? "policy_changes",
              reason: safety.reason ?? "Safety verification failed.",
            };
            processedOps++;
            continue;
          }
        }

        // Persist intent durably BEFORE calling external submitOperation.
        const preparedTx = await transaction(db, userId, async (tx) => {
          const freshCtx = await loadPlanContext(tx, userId, validWorkspaceId, validPlanId);
          if (freshCtx.policy.permissions?.executionPaused || freshCtx.plan.status === "paused") {
            await tx.query(
              `update execution_plan_operations
               set lease_owner = null, lease_expires_at = null, updated_at = now()
               where workspace_id = $1 and id = $2 and fence = $3`,
              [validWorkspaceId, claimedOp.id, claimedOp.fence]
            );
            return null;
          }
          const lockedOp = (
            await tx.query<{ id: string }>(
              `select id from execution_plan_operations
               where workspace_id = $1 and id = $2 and fence = $3
                 and status = any($4::text[]) and submission_count = $5
               for update`,
              [validWorkspaceId, claimedOp.id, claimedOp.fence, CLAIMABLE_READY_OP_STATUSES, claimedOp.submissionCount]
            )
          ).rows[0];
          if (!lockedOp) return null;

          const attemptNumber = await nextAttemptNumberInTx(tx, validWorkspaceId, claimedOp.id);
          const intentHash = buildOperationIntentHash(freshCtx.plan, claimedOp, attemptNumber);
          const { rows } = await tx.query<Row>(
            `update execution_plan_operations
             set status = 'submitting',
                 submission_count = submission_count + 1,
                 reconciliation_status = 'prepared',
                 reconciliation_evidence = reconciliation_evidence || $4::jsonb,
                 fence = fence + 1,
                 updated_at = now()
             where workspace_id = $1 and id = $2 and fence = $3
               and status = any($5::text[]) and submission_count = $6
             returning *`,
            [
              validWorkspaceId,
              claimedOp.id,
              claimedOp.fence,
              JSON.stringify({ preparedIntentHash: intentHash, preparedAttempt: attemptNumber }),
              CLAIMABLE_READY_OP_STATUSES,
              claimedOp.submissionCount,
            ]
          );
          if (!rows[0]) return null;
          return {
            op: toRecord<ExecutionPlanOperationRecord>(rows[0]),
            attemptNumber,
            intentHash,
          };
        });

        if (!preparedTx) continue;
        const { op: prepared, attemptNumber, intentHash } = preparedTx;

        if (!deps.submitOperation) {
          // Without an injected submit callback, leave prepared/ready state safe without pretending broadcast.
          await transaction(db, userId, async (tx) => {
            await tx.query(
              `update execution_plan_operations
               set status = 'reconciliation_required', reconciliation_status = 'reconciliation_required',
                   lease_owner = null, lease_expires_at = null, updated_at = now()
               where workspace_id = $1 and id = $2`,
              [validWorkspaceId, prepared.id]
            );
            await recordSubmissionAttempt(tx, {
              workspaceId: validWorkspaceId,
              planId: validPlanId,
              operationId: prepared.id,
              attemptNumber,
              mode: precheck.mode,
              signerAccount: precheck.signerAccount,
              intentHash,
              outcome: "precheck_rejected",
              errorCode: "submitter_unavailable",
              errorMessage: "No submission executor is attached to this lifecycle step.",
            });
          });
          processedOps++;
          continue;
        }

        // Execute external submission OUTSIDE DB TX.
        let submitResult: Awaited<ReturnType<NonNullable<ExecutionLifecycleDeps["submitOperation"]>>> | null = null;
        let submitError: string | null = null;
        try {
          submitResult = await deps.submitOperation({
            db,
            userId,
            workspaceId: validWorkspaceId,
            plan: precheck.ctx.plan,
            operation: prepared,
            workerId,
          });
        } catch (err) {
          submitError = err instanceof Error ? err.message : "Uncertain submission error.";
        }

        // Persist outcome in a short TX. Never auto-retry uncertain outcomes.
        const submitTxSignal = await transaction(db, userId, async (tx): Promise<RecoverySignal | null> => {
          const ctx = await loadPlanContext(tx, userId, validWorkspaceId, validPlanId);
          if (!submitResult) {
            await tx.query(
              `update execution_plan_operations
               set status = 'reconciliation_required',
                   reconciliation_status = 'reconciliation_required',
                   reconciliation_evidence = reconciliation_evidence || $3::jsonb,
                   lease_owner = null, lease_expires_at = null, fence = fence + 1, updated_at = now()
               where workspace_id = $1 and id = $2`,
              [validWorkspaceId, prepared.id, JSON.stringify({ uncertainSubmitError: submitError })]
            );
            await recordSubmissionAttempt(tx, {
              workspaceId: validWorkspaceId,
              planId: validPlanId,
              operationId: prepared.id,
              attemptNumber,
              mode: precheck.mode,
              signerAccount: precheck.signerAccount,
              intentHash,
              outcome: "timeout_uncertain",
              errorCode: "timeout_uncertain",
              errorMessage: submitError,
            });
            await emitLifecycleEvent(tx, validWorkspaceId, {
              objectiveId: ctx.plan.objectiveId,
              run: ctx.activeRun,
              stage: "recover",
              eventType: "operation_submission_uncertain",
              entityType: "objective",
              entityId: ctx.plan.objectiveId,
              detail: { planId: validPlanId, operationId: prepared.id, reason: submitError },
            });
            return {
              operation: prepared,
              trigger: "unknown_tx_outcome",
              reason: submitError ?? "Uncertain network submission outcome.",
            };
          }

          if (submitResult.submitted) {
            const nextOpStatus: PlanOperationStatus = submitResult.status ?? "submitted";
            const nextRecStatus: ReconciliationStageStatus =
              nextOpStatus === "confirmed" ? "settlement_verified" : "broadcast";
            await tx.query(
              `update execution_plan_operations
               set status = $3,
                   tx_reference = coalesce($4, tx_reference),
                   explorer_url = coalesce($5, explorer_url),
                   reconciliation_status = $6,
                   submitted_at = coalesce(submitted_at, now()),
                   confirmed_at = case when $3 = 'confirmed' then coalesce(confirmed_at, now()) else confirmed_at end,
                   lease_owner = null, lease_expires_at = null, fence = fence + 1, updated_at = now()
               where workspace_id = $1 and id = $2`,
              [
                validWorkspaceId,
                prepared.id,
                nextOpStatus,
                submitResult.txReference ?? null,
                submitResult.explorerUrl ?? null,
                nextRecStatus,
              ]
            );
            await recordSubmissionAttempt(tx, {
              workspaceId: validWorkspaceId,
              planId: validPlanId,
              operationId: prepared.id,
              attemptNumber,
              mode: precheck.mode,
              signerAccount: precheck.signerAccount,
              intentHash,
              txReference: submitResult.txReference ?? null,
              outcome: nextOpStatus === "confirmed" ? "confirmed" : "submitted",
            });
            await emitLifecycleEvent(tx, validWorkspaceId, {
              objectiveId: ctx.plan.objectiveId,
              run: ctx.activeRun,
              stage: "execute",
              eventType: nextOpStatus === "confirmed" ? "operation_confirmed" : "operation_submitted",
              entityType: "objective",
              entityId: ctx.plan.objectiveId,
              detail: {
                planId: validPlanId,
                operationId: prepared.id,
                operationKey: prepared.operationKey,
                txReference: submitResult.txReference ?? null,
              },
            });
            if (submitResult.recoveryRequired) {
              return {
                operation: prepared,
                trigger: submitResult.trigger ?? "partial_settlement",
                reason: submitResult.reason ?? "Operation reported recovery required.",
              };
            }
            return null;
          } else {
            const nextOpStatus: PlanOperationStatus = submitResult.recoveryRequired
              ? "reconciliation_required"
              : (submitResult.status ?? "blocked");
            const rollbackPrecheckSubmissionCount = !submitResult.recoveryRequired;
            await tx.query(
              `update execution_plan_operations
               set status = $3,
                   submission_count = case when $6::boolean then greatest(0, submission_count - 1) else submission_count end,
                   reconciliation_status = $4,
                   reconciliation_evidence = reconciliation_evidence || $5::jsonb,
                   lease_owner = null, lease_expires_at = null, fence = fence + 1, updated_at = now()
               where workspace_id = $1 and id = $2`,
              [
                validWorkspaceId,
                prepared.id,
                nextOpStatus,
                nextOpStatus === "reconciliation_required" ? "reconciliation_required" : "failed",
                JSON.stringify({ submitRejectedReason: submitResult.reason ?? null }),
                rollbackPrecheckSubmissionCount,
              ]
            );
            await recordSubmissionAttempt(tx, {
              workspaceId: validWorkspaceId,
              planId: validPlanId,
              operationId: prepared.id,
              attemptNumber,
              mode: precheck.mode,
              signerAccount: precheck.signerAccount,
              intentHash,
              outcome: submitResult.recoveryRequired ? "reverted" : "precheck_rejected",
              errorMessage: submitResult.reason ?? "Submission rejected.",
            });
            if (submitResult.recoveryRequired) {
              return {
                operation: prepared,
                trigger: submitResult.trigger ?? "failed_tx",
                reason: submitResult.reason ?? "Operation submission failed.",
              };
            }
            return null;
          }
        });
        if (submitTxSignal) {
          recoverySignal ??= submitTxSignal;
        }

        processedOps++;
      }
    }
  }

  // 4. Phase C: Recovery & stage revisit when triggered (and not paused).
  if (recoverySignal) {
    const signal: RecoverySignal = recoverySignal;
    const recoveryPlanCtx = await transaction(db, userId, async (tx) => {
      const ctx = await loadPlanContext(tx, userId, validWorkspaceId, validPlanId, { lockPlan: true });
      if (ctx.plan.status !== "paused" && !TERMINAL_PLAN_STATUSES.has(ctx.plan.status)) {
        await tx.query(
          "update execution_plans set status = 'recovering', updated_at = now() where workspace_id = $1 and id = $2",
          [validWorkspaceId, validPlanId]
        );
        ctx.plan.status = "recovering";
      }
      await transitionRunStage(tx, ctx.activeRun, "recover", { reason: signal.reason });
      await emitLifecycleEvent(tx, validWorkspaceId, {
        objectiveId: ctx.plan.objectiveId,
        run: ctx.activeRun,
        stage: "recover",
        eventType: "recovery_triggered",
        entityType: "objective",
        entityId: ctx.plan.objectiveId,
        detail: {
          planId: validPlanId,
          operationId: signal.operation?.id ?? null,
          trigger: signal.trigger,
          reason: signal.reason,
        },
      });
      return ctx;
    });
    recoveryTriggered = true;

    if (deps.triggerRecovery && recoveryPlanCtx.plan.status !== "paused") {
      const recRes = await deps.triggerRecovery({
        db,
        userId,
        workspaceId: validWorkspaceId,
        plan: recoveryPlanCtx.plan,
        operation: signal.operation,
        trigger: signal.trigger,
        reason: signal.reason,
      });

      await transaction(db, userId, async (tx) => {
        const ctx = await loadPlanContext(tx, userId, validWorkspaceId, validPlanId, { lockPlan: true });
        if (recRes.nextPlanStatus && ctx.plan.status !== "paused" && !TERMINAL_PLAN_STATUSES.has(ctx.plan.status)) {
          const nextPayload = {
            ...ctx.plan.payload,
            ...(recRes.newPlanId ? { replacementPlanId: recRes.newPlanId } : {}),
            lastRecoveryOutcome: recRes.reason ?? null,
          };
          await tx.query(
            "update execution_plans set status = $3, payload = $4, updated_at = now() where workspace_id = $1 and id = $2",
            [validWorkspaceId, validPlanId, recRes.nextPlanStatus, JSON.stringify(nextPayload)]
          );
          if (recRes.nextPlanStatus === "executing" || recRes.recovered) {
            await transitionRunStage(tx, ctx.activeRun, "anticipate", {
              revisitAllowed: true,
              reason: "Reassessing world context after recovery.",
            });
            await transitionRunStage(tx, ctx.activeRun, "execute", {
              reason: "Resuming execution after recovery.",
            });
          }
        }
      });
    }
  }

  // 5. Phase D: Check completion, settle plan, append hash-chained audit_records, optional HCS anchor & regret eval.
  const completionResult = await transaction(db, userId, async (tx) => {
    const ctx = await loadPlanContext(tx, userId, validWorkspaceId, validPlanId, {
      lockPlan: true,
      lockOps: true,
    });
    const hasCompletionAudit =
      typeof ctx.plan.payload?.completionAuditRecordId === "string" &&
      ctx.objective.status === "completed";
    if (
      TERMINAL_PLAN_STATUSES.has(ctx.plan.status) &&
      (ctx.plan.status !== "completed" || hasCompletionAudit)
    ) {
      const existingAuditId =
        typeof ctx.plan.payload?.completionAuditRecordId === "string"
          ? ctx.plan.payload.completionAuditRecordId
          : null;
      return {
        completedNow: false,
        ctx,
        auditRecordId: existingAuditId,
      };
    }

    const metrics = computeConfirmedMetrics(ctx.objective, ctx.operations);
    const settled = metrics.allNonCancelledConfirmed && metrics.remainingShortfall === "0";
    if (!settled) {
      // Update progress counters without completing yet.
      await tx.query(
        `update execution_plans
         set confirmed_settled = $3, remaining_shortfall = $4, actual_fees_usdc = $5, updated_at = now()
         where workspace_id = $1 and id = $2`,
        [
          validWorkspaceId,
          validPlanId,
          metrics.confirmedSettled,
          metrics.remainingShortfall,
          metrics.actualFeesUsdc,
        ]
      );
      return {
        completedNow: false,
        ctx,
        auditRecordId: null as string | null,
      };
    }

    let auditRecordId =
      typeof ctx.plan.payload?.completionAuditRecordId === "string"
        ? ctx.plan.payload.completionAuditRecordId
        : null;

    if (!auditRecordId) {
      const audit = await appendAuditInTx(tx, validWorkspaceId, {
        recordType: "final_settlement",
        objectiveId: ctx.plan.objectiveId,
        payload: {
          planId: ctx.plan.id,
          decisionId: ctx.plan.decisionId,
          strategyId: ctx.plan.strategyId,
          strategyRevision: ctx.plan.strategyRevision,
          worldRevisionHash: ctx.plan.worldRevisionHash,
          confirmedSettled: metrics.confirmedSettled,
          actualFeesUsdc: metrics.actualFeesUsdc,
          confirmedOperationIds: metrics.confirmedOperationIds,
          settlementVerified: true,
          hcsAnchored: false,
          completedAt: new Date().toISOString(),
        },
      });
      auditRecordId = audit.id;
    }

    const nextPayload = {
      ...ctx.plan.payload,
      completionAuditRecordId: auditRecordId,
      settlementVerified: true,
      confirmedOperationIds: metrics.confirmedOperationIds,
    };

    const updatedPlanRow = (
      await tx.query<Row>(
        `update execution_plans
         set status = 'completed',
             remaining_shortfall = '0',
             confirmed_settled = $3,
             actual_fees_usdc = $4,
             completed_at = coalesce(completed_at, now()),
             payload = $5,
             updated_at = now()
         where workspace_id = $1 and id = $2
         returning *`,
        [
          validWorkspaceId,
          validPlanId,
          metrics.confirmedSettled,
          metrics.actualFeesUsdc,
          JSON.stringify(nextPayload),
        ]
      )
    ).rows[0];
    ctx.plan = toRecord<ExecutionPlanRecord>(updatedPlanRow);

    await tx.query(
      "update objectives set status = 'completed', updated_at = now() where workspace_id = $1 and id = $2 and status <> 'completed'",
      [validWorkspaceId, ctx.plan.objectiveId]
    );
    await tx.query(
      `update executions
       set status = 'settled', finished_at = coalesce(finished_at, now()), updated_at = now()
       where workspace_id = $1 and plan_id = $2 and status <> 'settled'`,
      [validWorkspaceId, validPlanId]
    );

    // Record calibrated observation ONLY for executed & confirmed plan (never unexecuted counterfactuals).
    const existingPlanCalibration = (
      await tx.query<{ id: string }>(
        `select id from financial_observations
         where workspace_id = $1 and kind = 'model_calibration' and source = 'execution_receipt'
           and detail->>'planId' = $2
         limit 1`,
        [validWorkspaceId, ctx.plan.id]
      )
    ).rows[0];
    if (!existingPlanCalibration) {
      await tx.query(
        `insert into financial_observations
         (workspace_id, kind, execution_id, network, asset_id, estimated_amount, observed_amount, detail, source, verification, observed_at)
         values ($1, 'model_calibration', null, $2, $3, $4, $5, $6, 'execution_receipt', 'verified', now())`,
        [
          validWorkspaceId,
          ctx.objective.network,
          ctx.objective.assetId,
          ctx.objective.targetAmount,
          metrics.confirmedSettled,
          JSON.stringify({
            planId: ctx.plan.id,
            confirmedOperationIds: metrics.confirmedOperationIds,
            actualFeesUsdc: metrics.actualFeesUsdc,
            counterfactualsExcluded: true,
          }),
        ]
      );
    }

    await transitionRunStage(tx, ctx.activeRun, "evaluate", {
      reason: "All plan operations confirmed and objective settled.",
    });
    await emitLifecycleEvent(tx, validWorkspaceId, {
      objectiveId: ctx.plan.objectiveId,
      run: ctx.activeRun,
      stage: "evaluate",
      eventType: "execution_plan_completed",
      entityType: "objective",
      entityId: ctx.plan.objectiveId,
      detail: {
        planId: ctx.plan.id,
        auditRecordId,
        confirmedSettled: metrics.confirmedSettled,
        actualFeesUsdc: metrics.actualFeesUsdc,
        settlementVerified: true,
      },
    });

    return {
      completedNow: true,
      ctx,
      auditRecordId,
    };
  });

  // 6. Optional HCS Anchor & Regret/Adaptive Evaluation OUTSIDE DB TX (never affects settlement status).
  if (completionResult.completedNow && completionResult.auditRecordId) {
    const { ctx, auditRecordId } = completionResult;

    if (
      deps.anchorHcs &&
      ctx.environment !== "demo" &&
      ctx.policy.permissions?.hcsAnchorDisabled !== true
    ) {
      let anchorDetail: Record<string, unknown> = { planId: ctx.plan.id, auditRecordId, anchored: false };
      let anchored = false;
      let anchorReceipt: HcsAnchorReceipt | null = null;
      try {
        const res = await deps.anchorHcs({
          db,
          userId,
          workspaceId: validWorkspaceId,
          auditRecordId,
          plan: ctx.plan,
        });
        if (res && "topicId" in res) {
          anchored = true;
          anchorReceipt = res;
          anchorDetail = {
            planId: ctx.plan.id,
            auditRecordId,
            anchored: true,
            topicId: res.topicId,
            sequenceNumber: res.sequenceNumber,
            transactionId: res.transactionId,
            explorerUrl: res.explorerUrl,
          };
        } else if (res && "anchored" in res) {
          anchored = Boolean(res.anchored);
          anchorReceipt = res.receipt ?? null;
          anchorDetail = {
            planId: ctx.plan.id,
            auditRecordId,
            anchored,
            reason: res.reason ?? null,
            topicId: res.receipt?.topicId ?? null,
            sequenceNumber: res.receipt?.sequenceNumber ?? null,
            transactionId: res.receipt?.transactionId ?? null,
          };
        }
      } catch (err) {
        anchorDetail = {
          planId: ctx.plan.id,
          auditRecordId,
          anchored: false,
          error: err instanceof Error ? err.message : "HCS anchor failed.",
        };
      }

      await transaction(db, userId, async (tx) => {
        const freshCtx = await loadPlanContext(tx, userId, validWorkspaceId, validPlanId, { lockPlan: true });
        const nextPayload = {
          ...freshCtx.plan.payload,
          hcsAnchored: anchored,
          hcsAuditRecordId: auditRecordId,
          ...(anchorReceipt
            ? {
                hcsTopicId: anchorReceipt.topicId,
                hcsSequenceNumber: anchorReceipt.sequenceNumber,
                hcsTransactionId: anchorReceipt.transactionId,
                hcsAnchoredAt: anchorReceipt.anchoredAt,
              }
            : {}),
        };
        await tx.query(
          "update execution_plans set payload = $3, updated_at = now() where workspace_id = $1 and id = $2",
          [validWorkspaceId, validPlanId, JSON.stringify(nextPayload)]
        );
        await emitLifecycleEvent(tx, validWorkspaceId, {
          objectiveId: freshCtx.plan.objectiveId,
          run: freshCtx.activeRun,
          stage: "evaluate",
          eventType: anchored ? "hcs_anchor_completed" : "hcs_anchor_skipped",
          entityType: "objective",
          entityId: freshCtx.plan.objectiveId,
          detail: anchorDetail,
        });
      });
    }

    if (deps.evalRegretAdaptive) {
      let evalSummary: Record<string, unknown> = {};
      try {
        evalSummary =
          (await deps.evalRegretAdaptive({
            db,
            userId,
            workspaceId: validWorkspaceId,
            objective: ctx.objective,
            plan: ctx.plan,
            executedOnly: true,
          })) ?? {};
      } catch (err) {
        evalSummary = { error: err instanceof Error ? err.message : "Regret/adaptive evaluation failed." };
      }

      await transaction(db, userId, async (tx) => {
        const freshCtx = await loadPlanContext(tx, userId, validWorkspaceId, validPlanId);
        await transitionRunStage(tx, freshCtx.activeRun, "improve", {
          reason: "Executed outcome evaluated for regret and adaptive calibration.",
        });
        await emitLifecycleEvent(tx, validWorkspaceId, {
          objectiveId: freshCtx.plan.objectiveId,
          run: freshCtx.activeRun,
          stage: "improve",
          eventType: "regret_adaptive_evaluated",
          entityType: "objective",
          entityId: freshCtx.plan.objectiveId,
          detail: {
            planId: ctx.plan.id,
            executedOnly: true,
            counterfactualsExcludedFromObservations: true,
            ...evalSummary,
          },
        });
      });
    }
  }

  if (deps.refreshBalances && (completionResult.completedNow || reconciledOps > 0)) {
    await deps.refreshBalances({ db, userId, workspaceId: validWorkspaceId }).catch(() => undefined);
  }

  return {
    planStatus: completionResult.ctx.plan.status,
    processedOps,
    reconciledOps,
    recoveryTriggered,
    auditRecordId: completionResult.auditRecordId,
  };
}

/**
 * Bounded background sweep across active execution plans without requiring an open browser session.
 * Respects emergency pauses (skipping new submissions while still permitting reconciliation of submitted ops)
 * and fails safely per plan when signing or authorization preconditions fail.
 */
export async function sweepActiveExecutionPlans(
  db: Database,
  options?: {
    maxPlans?: number;
    workerId?: string;
    deps?: ExecutionLifecycleDeps;
  }
): Promise<{
  plansScanned: number;
  opsAdvanced: number;
  pausedSkipped: number;
  reconciliationsAttempted: number;
}> {
  const maxPlans = Math.max(1, Math.min(options?.maxPlans ?? DEFAULT_SWEEP_PLANS, MAX_SWEEP_PLANS));
  const workerId = options?.workerId?.trim() || "background-sweep";

  const { rows } = await transaction(db, null, async (tx) => {
    await tx.query("select set_config('axiom.scheduler_auth', 'sweep', true)");
    return tx.query<{
      plan_id: string;
      workspace_id: string;
      plan_status: ExecutionPlanStatus;
      policy_paused: boolean;
      actor_user_id: string | null;
    }>(
      "select * from axiom_private.list_active_execution_plans_for_sweep($1::text[], $2::integer)",
      [ACTIVE_SWEEP_PLAN_STATUSES, maxPlans]
    );
  });

  let plansScanned = 0;
  let opsAdvanced = 0;
  let pausedSkipped = 0;
  let reconciliationsAttempted = 0;

  for (const row of rows) {
    plansScanned++;
    const isPaused = row.plan_status === "paused" || Boolean(row.policy_paused);
    if (isPaused) {
      pausedSkipped++;
    }
    if (!row.actor_user_id) {
      continue;
    }

    try {
      const step = await stepExecutionLifecycle(db, row.actor_user_id, row.workspace_id, {
        planId: row.plan_id,
        workerId,
        deps: options?.deps,
      });
      reconciliationsAttempted += step.reconciledOps;
      if (!isPaused) {
        opsAdvanced += Math.max(0, step.processedOps - step.reconciledOps);
      }
    } catch {
      // Fail safely per plan so an unauthorized or misconfigured workspace never halts the sweep.
    }
  }

  return {
    plansScanned,
    opsAdvanced,
    pausedSkipped,
    reconciliationsAttempted,
  };
}
