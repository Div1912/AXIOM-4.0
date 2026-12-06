import "server-only";
import { createHash, randomUUID } from "node:crypto";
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
import { parseExactBaseUnits } from "@/lib/server/contracts";
import { appendAuditInTx, canonicalJson } from "@/lib/server/store";
import {
  buildUnifiedFinancialWorldModel,
  type BuildWorldModelOptions,
} from "@/lib/server/world-model";
import {
  exactAdd,
  exactSubFloorZero,
  rescaleDecimalsFloor,
  resolveAssetIdentity,
} from "@/lib/server/world-model-math";
import {
  interpretObjectiveDeterministic,
  searchCandidateStrategies,
} from "@/lib/server/intelligence-planner";
import { verifyStrategyIndependently } from "@/lib/server/intelligence-proof";
import {
  planObjectiveRecovery,
  type RecoveryTrigger,
} from "@/lib/server/intelligence-recovery";
import {
  analyzeDynamicLiquidityHorizon,
  simulateStrategiesAdversarialTwin,
} from "@/lib/server/intelligence-twin";
import type {
  ExecutionPlanOperationRecord,
  ExecutionPlanRecord,
  ExecutionPlanStatus,
  PlanOperationKind,
  PlanOperationStatus,
  RecoveryRevisionRecord,
} from "@/types/execution";
import type {
  BaseUnits,
  CrossChainTransferRecord,
  ExecutionOperationKind,
  FinancialPolicyRecord,
  IsoTimestamp,
  NetworkId,
  ObjectiveRecord,
} from "@/types/finance";
import type {
  CandidateStrategyPlan,
  DecisionStatus,
  DynamicLiquidityHorizonResult,
  FinancialDecisionRecord,
  IndependentVerificationResult,
  ObjectiveInterpretation,
  RecoveryPlan,
  StrategySearchResult,
  StrategySimulationReport,
  TypedFinancialAction,
} from "@/types/intelligence";
import type { AssetIdentity, UnifiedFinancialWorldSnapshot } from "@/types/world-model";

export const MAX_RECOVERY_REVISIONS = 5;

const ZERO: BaseUnits = "0";
const ZERO_BI = BigInt(0);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const UNSUBMITTED_OP_STATUSES = new Set<PlanOperationStatus>([
  "planned",
  "awaiting_authorization",
  "authorized",
  "reserved",
  "ready",
]);

const LIVE_SUBMITTED_OP_STATUSES = new Set<PlanOperationStatus>([
  "submitting",
  "submitted",
  "confirming",
  "reconciliation_required",
]);

const PROTECTED_TRANSFER_STATUSES = new Set<CrossChainTransferRecord["status"]>([
  "source_submitted",
  "source_confirmed",
  "in_flight",
  "destination_confirmed",
  "settled",
  "reconciliation_required",
]);

export interface ExecutionRecoveryPlannerDeps {
  searchFn?: (input: {
    snapshot: UnifiedFinancialWorldSnapshot;
    interpretation: ObjectiveInterpretation;
  }) => StrategySearchResult | Promise<StrategySearchResult>;
  verifierFn?: (input: {
    strategy: CandidateStrategyPlan;
    snapshot: UnifiedFinancialWorldSnapshot;
    interpretation: ObjectiveInterpretation;
    simulation?: StrategySimulationReport | null;
    nowIso?: string;
  }) => IndependentVerificationResult | Promise<IndependentVerificationResult>;
  worldOptions?: BuildWorldModelOptions;
}

export interface ExecutionRecoveryTriggerInput {
  planId: string;
  trigger: RecoveryTrigger | "authorization_expired";
  reason?: string;
  observedPartialSettled?: BaseUnits;
  nowIso?: string;
  plannerDeps?: ExecutionRecoveryPlannerDeps;
}

export interface ExecutionRecoveryTriggerResult {
  revision: RecoveryRevisionRecord;
  remainingShortfall: BaseUnits;
  recoveryBudgetRemaining: BaseUnits;
  invalidatedOperationIds: string[];
  releasedAllocationIds: string[];
  newDecisionId: string | null;
  newPlanStatus: ExecutionPlanStatus;
  abstained: boolean;
  requiresNewAuthorization: boolean;
  actionSummary: string;
}

export interface LateArrivalReconciliationInput {
  planId: string;
  arrivedAmount: BaseUnits;
  arrivedAssetId: string;
  network: NetworkId;
  txReference: string;
  sourceTransferId?: string;
  nowIso?: string;
}

export interface LateArrivalReconciliationResult {
  remainingShortfall: BaseUnits;
  cancelledRecoveryOps: string[];
  releasedAllocationIds: string[];
  objectiveCompleted: boolean;
  preventedOverfunding: boolean;
  detail: string;
}

interface DbAuthScopeRow {
  id: string;
  policyId: string;
  objectiveId: string;
  strategyId: string;
  approvedOperations: PlanOperationKind[];
  maxAmountUsdc: BaseUnits;
  expiresAt: IsoTimestamp;
  revokedAt: IsoTimestamp | null;
  planId: string | null;
  strategyRevision: string | null;
  worldRevisionHash: string | null;
  recoveryBudgetUsdc: BaseUnits;
  slippageBps: number | null;
  scopePayload: Record<string, unknown>;
}

interface DbAllocationRow {
  id: string;
  walletId: string;
  network: NetworkId;
  assetId: string;
  amount: BaseUnits;
  state: "reserved" | "committed" | "in_flight" | "finalized" | "released";
  obligationId: string | null;
  objectiveId: string | null;
  executionId: string | null;
}

interface CapitalPartitionSummary {
  confirmedSettled: BaseUnits;
  reserved: BaseUnits;
  committed: BaseUnits;
  inFlight: BaseUnits;
  released: BaseUnits;
  sunkFeesUsdc: BaseUnits;
  recoveryBudgetRemaining: BaseUnits;
  remainingShortfall: BaseUnits;
  remainingDeadlineSeconds: number;
  activeObligationsUsdc: BaseUnits;
}

type Row = Record<string, unknown>;

function toBi(units: BaseUnits): bigint {
  return BigInt(parseExactBaseUnits(units, "units", true));
}

function maxUnits(a: BaseUnits, b: BaseUnits): BaseUnits {
  return toBi(a) >= toBi(b) ? exactAdd(a, ZERO) : exactAdd(b, ZERO);
}

function minUnits(a: BaseUnits, b: BaseUnits): BaseUnits {
  return toBi(a) <= toBi(b) ? exactAdd(a, ZERO) : exactAdd(b, ZERO);
}

function normalizeAssetId(assetId: string): string {
  const clean = assetId.trim();
  return /^0x/i.test(clean) ? clean.toLowerCase() : clean;
}

function parseIsoOrNow(raw: string | undefined, label: string): string {
  if (raw === undefined) return new Date().toISOString();
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) {
    throw new StoreError("invalid", `Invalid ${label} timestamp.`);
  }
  return new Date(ms).toISOString();
}

function safeResolveAsset(network: NetworkId, assetId: string): AssetIdentity | null {
  try {
    return resolveAssetIdentity(network, assetId);
  } catch {
    return null;
  }
}

function convertToTargetSettlementUnits(
  network: NetworkId,
  assetId: string,
  amount: BaseUnits,
  targetAsset: AssetIdentity
): BaseUnits | null {
  const clean = normalizeAssetId(assetId);
  if (network === targetAsset.network && clean === normalizeAssetId(targetAsset.assetId)) {
    return exactAdd(amount, ZERO);
  }
  const resolved = safeResolveAsset(network, clean);
  if (!resolved) return null;
  if (
    targetAsset.symbol === "USDC" &&
    (resolved.symbol === "USDC" || resolved.symbol === "USDT0")
  ) {
    return rescaleDecimalsFloor(amount, resolved.decimals, targetAsset.decimals);
  }
  return null;
}

function convertToUsdcBaseUnits(
  network: NetworkId,
  assetId: string | null,
  amount: BaseUnits | null
): BaseUnits | null {
  if (!assetId || amount === null) return null;
  const resolved = safeResolveAsset(network, assetId);
  if (!resolved) return null;
  if (resolved.symbol !== "USDC" && resolved.symbol !== "USDT0") return null;
  return rescaleDecimalsFloor(amount, resolved.decimals, 6);
}

function computeObjectiveRevision(o: ObjectiveRecord): string {
  return createHash("sha256")
    .update(
      canonicalJson({
        network: o.network,
        destinationAccountId: o.destinationAccountId,
        assetId: o.assetId,
        targetAmount: o.targetAmount,
        deadline: o.deadline,
        maxExecutionCostUsdc: o.maxExecutionCostUsdc,
        maxIntelligenceBudgetUsdc: o.maxIntelligenceBudgetUsdc,
        maxCapitalExpenditureUsdc: o.maxCapitalExpenditureUsdc,
        minTreasuryReserveUsdc: o.minTreasuryReserveUsdc,
        maxSlippageBps: o.maxSlippageBps,
        constraints: o.constraints,
      })
    )
    .digest("hex");
}

function parseExecutionPlanRow(row: Row): ExecutionPlanRecord {
  const rec = toRecord<ExecutionPlanRecord>(row);
  return {
    ...rec,
    policyVersion: Number(rec.policyVersion),
    recoveryRevision: Number(rec.recoveryRevision),
    remainingShortfall: String(rec.remainingShortfall),
    confirmedSettled: String(rec.confirmedSettled),
    actualFeesUsdc: String(rec.actualFeesUsdc),
    recoveryBudgetRemainingUsdc: String(rec.recoveryBudgetRemainingUsdc),
    payload: (rec.payload ?? {}) as Record<string, unknown>,
  };
}

function parsePlanOperationRow(row: Row): ExecutionPlanOperationRecord {
  const rec = toRecord<ExecutionPlanOperationRecord>(row);
  return {
    ...rec,
    sequenceOrder: Number(rec.sequenceOrder),
    submissionCount: Number(rec.submissionCount),
    inputAmount: String(rec.inputAmount),
    expectedOutputAmount: rec.expectedOutputAmount !== null ? String(rec.expectedOutputAmount) : null,
    minOutputAmount: rec.minOutputAmount !== null ? String(rec.minOutputAmount) : null,
    maxFeeUsdc: String(rec.maxFeeUsdc),
    actualInputAmount: rec.actualInputAmount !== null ? String(rec.actualInputAmount) : null,
    actualOutputAmount: rec.actualOutputAmount !== null ? String(rec.actualOutputAmount) : null,
    actualFeeAmount: rec.actualFeeAmount !== null ? String(rec.actualFeeAmount) : null,
    fence: String(rec.fence),
    dependsOnKeys: Array.isArray(rec.dependsOnKeys) ? rec.dependsOnKeys : [],
    preconditions: Array.isArray(rec.preconditions) ? rec.preconditions : [],
    expectedEffects: (rec.expectedEffects ?? {}) as Record<string, unknown>,
    settlementVerification: (rec.settlementVerification ?? {}) as Record<string, unknown>,
    reconciliationEvidence: (rec.reconciliationEvidence ?? {}) as Record<string, unknown>,
  };
}

function parseRecoveryRevisionRow(row: Row): RecoveryRevisionRecord {
  const rec = toRecord<RecoveryRevisionRecord>(row);
  return {
    ...rec,
    fromRevision: Number(rec.fromRevision),
    toRevision: Number(rec.toRevision),
    remainingShortfall: String(rec.remainingShortfall),
    recoveredAllocationActions: Array.isArray(rec.recoveredAllocationActions)
      ? rec.recoveredAllocationActions
      : [],
    lateArrivalHandled: Boolean(rec.lateArrivalHandled),
    payload: (rec.payload ?? {}) as Record<string, unknown>,
  };
}

const PLAN_SELECT_SQL = `
  select id, workspace_id, environment, objective_id, objective_revision, decision_id,
         strategy_id, strategy_revision, world_revision_hash, policy_version,
         recovery_revision, parent_plan_id, status,
         remaining_shortfall::text as remaining_shortfall,
         confirmed_settled::text as confirmed_settled,
         actual_fees_usdc::text as actual_fees_usdc,
         recovery_budget_remaining_usdc::text as recovery_budget_remaining_usdc,
         expires_at, paused_at, pause_reason, completed_at, payload, created_at, updated_at
  from execution_plans
`;

const PLAN_OP_SELECT_SQL = `
  select id, workspace_id, plan_id, execution_id, operation_key, sequence_order, kind,
         network, protocol, input_asset_id, output_asset_id,
         input_amount::text as input_amount,
         expected_output_amount::text as expected_output_amount,
         min_output_amount::text as min_output_amount,
         max_fee_usdc::text as max_fee_usdc,
         depends_on_keys, preconditions, expected_effects, settlement_verification,
         wallet_id, authorization_id, allocation_id, cross_chain_transfer_id,
         status, submission_count, tx_reference, explorer_url,
         actual_input_amount::text as actual_input_amount,
         actual_output_amount::text as actual_output_amount,
         actual_fee_amount::text as actual_fee_amount,
         actual_fee_asset_id, reconciliation_status, reconciliation_evidence,
         lease_owner, lease_expires_at, fence::text as fence, expires_at,
         submitted_at, confirmed_at, created_at, updated_at
  from execution_plan_operations
`;

/**
 * Safely cancels ONLY unsubmitted operations (`planned | awaiting_authorization | authorized | reserved | ready`)
 * on `planId` and releases genuinely unused `reserved` / `committed` allocations without touching live/submitted
 * or in-flight/finalized assets.
 */
async function cancelUnsubmittedAndReleaseInTx(
  tx: Tx,
  workspaceId: string,
  plan: ExecutionPlanRecord,
  nowIso: string
): Promise<{
  cancelledOpIds: string[];
  releasedAllocationIds: string[];
  allocationActions: Array<Record<string, unknown>>;
  allPlanOps: ExecutionPlanOperationRecord[];
}> {
  const opRows = (
    await tx.query<Row>(
      `${PLAN_OP_SELECT_SQL} where workspace_id = $1 and plan_id = $2 order by sequence_order asc, id asc for update`,
      [workspaceId, plan.id]
    )
  ).rows;
  const allPlanOps = opRows.map(parsePlanOperationRow);

  const trRows = (
    await tx.query<Row>(
      `select id, status, allocation_id, execution_id, operation_id
       from cross_chain_transfers
       where workspace_id = $1 and objective_id = $2
       for update`,
      [workspaceId, plan.objectiveId]
    )
  ).rows;
  const transferById = new Map<string, { id: string; status: CrossChainTransferRecord["status"]; allocationId: string | null; executionId: string | null }>();
  for (const r of trRows) {
    const tr = toRecord<{ id: string; status: CrossChainTransferRecord["status"]; allocationId: string | null; executionId: string | null }>(r);
    transferById.set(tr.id, tr);
  }

  const cancelledOpIds: string[] = [];
  const cancelledOpAllocationIds = new Set<string>();
  const cancelledOpExecutionIds = new Set<string>();
  const queuedTransferIdsToCancel: string[] = [];
  const allocationActions: Array<Record<string, unknown>> = [];

  for (const op of allPlanOps) {
    if (!UNSUBMITTED_OP_STATUSES.has(op.status)) continue;
    if (op.submissionCount > 0 || op.txReference !== null || op.submittedAt !== null) continue;
    if (op.crossChainTransferId) {
      const linkedTr = transferById.get(op.crossChainTransferId);
      if (linkedTr && PROTECTED_TRANSFER_STATUSES.has(linkedTr.status)) continue;
      if (linkedTr && linkedTr.status === "queued") {
        queuedTransferIdsToCancel.push(linkedTr.id);
      }
    }

    cancelledOpIds.push(op.id);
    if (op.allocationId) cancelledOpAllocationIds.add(op.allocationId);
    if (op.executionId) cancelledOpExecutionIds.add(op.executionId);
    allocationActions.push({
      action: "cancel_unsubmitted_operation",
      operationId: op.id,
      operationKey: op.operationKey,
      kind: op.kind,
      previousStatus: op.status,
      inputAmount: op.inputAmount,
      inputAssetId: op.inputAssetId,
    });
    op.status = "cancelled";
  }

  if (cancelledOpIds.length > 0) {
    await tx.query(
      `update execution_plan_operations
       set status = 'cancelled', lease_owner = null, lease_expires_at = null, updated_at = $3::timestamptz
       where workspace_id = $1 and id = any($2::uuid[])`,
      [workspaceId, cancelledOpIds, nowIso]
    );
  }

  if (queuedTransferIdsToCancel.length > 0) {
    await tx.query(
      `update cross_chain_transfers
       set status = 'cancelled', updated_at = $3::timestamptz
       where workspace_id = $1 and id = any($2::uuid[]) and status = 'queued'`,
      [workspaceId, queuedTransferIdsToCancel, nowIso]
    );
  }

  // Gather protected allocations & executions across active plans, submitted ops, transfers, and legacy executions.
  const otherActiveOps = (
    await tx.query<Row>(
      `select o.id, o.plan_id, o.allocation_id, o.execution_id, o.status
       from execution_plan_operations o
       join execution_plans p on p.workspace_id = o.workspace_id and p.id = o.plan_id
       where o.workspace_id = $1
         and p.objective_id = $2
         and o.status not in ('cancelled', 'failed')`,
      [workspaceId, plan.objectiveId]
    )
  ).rows.map((r) =>
    toRecord<{ id: string; planId: string; allocationId: string | null; executionId: string | null; status: PlanOperationStatus }>(r)
  );

  const protectedAllocIds = new Set<string>();
  const protectedExecIds = new Set<string>();

  for (const op of otherActiveOps) {
    if (op.allocationId) protectedAllocIds.add(op.allocationId);
    if (op.executionId && (LIVE_SUBMITTED_OP_STATUSES.has(op.status) || op.status === "confirmed" || op.planId !== plan.id)) {
      protectedExecIds.add(op.executionId);
    }
  }
  for (const tr of transferById.values()) {
    if (PROTECTED_TRANSFER_STATUSES.has(tr.status)) {
      if (tr.allocationId) protectedAllocIds.add(tr.allocationId);
      if (tr.executionId) protectedExecIds.add(tr.executionId);
    }
  }

  const legacyActiveExecs = (
    await tx.query<Row>(
      `select eo.execution_id
       from execution_operations eo
       join executions e on e.workspace_id = eo.workspace_id and e.id = eo.execution_id
       where eo.workspace_id = $1 and e.objective_id = $2 and eo.status in ('submitted', 'confirmed')`,
      [workspaceId, plan.objectiveId]
    )
  ).rows;
  for (const r of legacyActiveExecs) {
    const execId = r.execution_id as string | null;
    if (execId) protectedExecIds.add(execId);
  }

  const releasableCandidates = (
    await tx.query<Row>(
      `select id, wallet_id, network, asset_id, amount::text as amount, state,
              obligation_id, objective_id, execution_id
       from capital_allocations
       where workspace_id = $1
         and state in ('reserved', 'committed')
         and obligation_id is null
       order by created_at asc, id asc
       for update`,
      [workspaceId]
    )
  ).rows.map((r) => toRecord<DbAllocationRow>(r));

  const releasedAllocationIds: string[] = [];
  for (const alloc of releasableCandidates) {
    if (protectedAllocIds.has(alloc.id)) continue;
    if (alloc.executionId && protectedExecIds.has(alloc.executionId)) continue;
    const belongsToThisCleanup =
      cancelledOpAllocationIds.has(alloc.id) ||
      (alloc.executionId !== null && cancelledOpExecutionIds.has(alloc.executionId)) ||
      (alloc.objectiveId === plan.objectiveId && alloc.executionId === null);
    if (!belongsToThisCleanup) continue;

    releasedAllocationIds.push(alloc.id);
    allocationActions.push({
      action: "release_allocation",
      allocationId: alloc.id,
      network: alloc.network,
      assetId: alloc.assetId,
      amount: alloc.amount,
      previousState: alloc.state,
    });
  }

  if (releasedAllocationIds.length > 0) {
    await tx.query(
      `update capital_allocations
       set state = 'released', updated_at = $3::timestamptz
       where workspace_id = $1 and id = any($2::uuid[]) and state in ('reserved', 'committed')`,
      [workspaceId, releasedAllocationIds, nowIso]
    );
  }

  return { cancelledOpIds, releasedAllocationIds, allocationActions, allPlanOps };
}

/**
 * Loads DB context needed for partition math, sunk fee accounting, policy checks, and authorization scoping.
 */
async function loadPlanRecoveryDbContext(
  tx: Tx,
  workspaceId: string,
  plan: ExecutionPlanRecord
): Promise<{
  objective: ObjectiveRecord;
  policy: FinancialPolicyRecord;
  allocations: DbAllocationRow[];
  authorizations: DbAuthScopeRow[];
  maxRevisionInTable: number;
  planOps: ExecutionPlanOperationRecord[];
}> {
  const objRow = (
    await tx.query<Row>(
      "select * from objectives where workspace_id = $1 and id = $2",
      [workspaceId, plan.objectiveId]
    )
  ).rows[0];
  if (!objRow) throw new StoreError("not_found", "Objective not found for execution plan.");
  const objective = toRecord<ObjectiveRecord>(objRow);

  const polRow = (
    await tx.query<Row>(
      "select * from financial_policies where workspace_id = $1 order by version desc limit 1",
      [workspaceId]
    )
  ).rows[0];
  if (!polRow) throw new StoreError("invalid", "Workspace financial policy missing.");
  const policy = toRecord<FinancialPolicyRecord>(polRow);

  const allocations = (
    await tx.query<Row>(
      `select id, wallet_id, network, asset_id, amount::text as amount, state,
              obligation_id, objective_id, execution_id
       from capital_allocations
       where workspace_id = $1
         and (
           objective_id = $2
           or obligation_id is not null
           or execution_id in (
             select distinct execution_id from execution_plan_operations
             where workspace_id = $1 and plan_id = $3 and execution_id is not null
           )
         )`,
      [workspaceId, plan.objectiveId, plan.id]
    )
  ).rows.map((r) => toRecord<DbAllocationRow>(r));

  const authorizations = (
    await tx.query<Row>(
      `select id, policy_id, objective_id, strategy_id, approved_operations,
              max_amount_usdc::text as max_amount_usdc, expires_at, revoked_at,
              plan_id, strategy_revision, world_revision_hash,
              recovery_budget_usdc::text as recovery_budget_usdc,
              slippage_bps, scope_payload
       from authorizations
       where workspace_id = $1 and objective_id = $2
       order by created_at asc, id asc`,
      [workspaceId, plan.objectiveId]
    )
  ).rows.map((r) => {
    const rec = toRecord<DbAuthScopeRow>(r);
    return {
      ...rec,
      maxAmountUsdc: String(rec.maxAmountUsdc),
      recoveryBudgetUsdc: String(rec.recoveryBudgetUsdc ?? ZERO),
      scopePayload: (rec.scopePayload ?? {}) as Record<string, unknown>,
    };
  });

  const maxRevRow = (
    await tx.query<{ max_rev: number | string }>(
      "select coalesce(max(to_revision), 0) as max_rev from execution_recovery_revisions where plan_id = $1",
      [plan.id]
    )
  ).rows[0];

  const planOps = (
    await tx.query<Row>(
      `${PLAN_OP_SELECT_SQL} where workspace_id = $1 and plan_id = $2 order by sequence_order asc, id asc`,
      [workspaceId, plan.id]
    )
  ).rows.map(parsePlanOperationRow);

  return {
    objective,
    policy,
    allocations,
    authorizations,
    maxRevisionInTable: Number(maxRevRow?.max_rev ?? 0),
    planOps,
  };
}

function computePlanOpsMetrics(
  planOps: ExecutionPlanOperationRecord[],
  settlementAsset: AssetIdentity
): {
  planOpsInFlightSettlement: BaseUnits;
  planOpsUnknownOutcomeCount: number;
  planOpsSunkFeesUsdc: BaseUnits;
  confirmedDeliveredSettlement: BaseUnits;
  maxSequenceOrder: number;
} {
  let planOpsInFlightSettlement = ZERO;
  let planOpsUnknownOutcomeCount = 0;
  let planOpsSunkFeesUsdc = ZERO;
  let confirmedDeliveredSettlement = ZERO;
  let maxSequenceOrder = -1;

  for (const op of planOps) {
    if (op.sequenceOrder > maxSequenceOrder) maxSequenceOrder = op.sequenceOrder;

    if (LIVE_SUBMITTED_OP_STATUSES.has(op.status)) {
      if (!op.crossChainTransferId) {
        planOpsUnknownOutcomeCount += 1;
        const inAmt =
          convertToTargetSettlementUnits(op.network, op.inputAssetId, op.inputAmount, settlementAsset) ??
          (op.expectedOutputAmount && op.outputAssetId
            ? convertToTargetSettlementUnits(settlementAsset.network, op.outputAssetId, op.expectedOutputAmount, settlementAsset)
            : null);
        if (inAmt !== null && op.allocationId === null) {
          planOpsInFlightSettlement = exactAdd(planOpsInFlightSettlement, inAmt);
        }
      }
    }

    const incurredFee =
      op.actualFeeAmount !== null &&
      op.actualFeeAssetId !== null &&
      (op.status === "confirmed" ||
        ((op.status === "failed" || op.status === "reconciliation_required") && op.txReference !== null));
    if (incurredFee) {
      const feeUsdc = convertToUsdcBaseUnits(op.network, op.actualFeeAssetId, op.actualFeeAmount);
      if (feeUsdc !== null) {
        planOpsSunkFeesUsdc = exactAdd(planOpsSunkFeesUsdc, feeUsdc);
      }
    }

    if (
      op.status === "confirmed" &&
      (op.kind === "local-swap" ||
        op.kind === "saucerswap-v2-swap" ||
        op.kind === "settlement-transfer" ||
        op.kind === "cross-chain-transfer")
    ) {
      const outId = op.outputAssetId ?? op.inputAssetId;
      const outNet = op.kind === "cross-chain-transfer" ? settlementAsset.network : op.network;
      const outAmt = op.actualOutputAmount ?? op.expectedOutputAmount ?? op.inputAmount;
      const delivered = convertToTargetSettlementUnits(outNet, outId, outAmt, settlementAsset);
      if (delivered !== null) {
        confirmedDeliveredSettlement = exactAdd(confirmedDeliveredSettlement, delivered);
      }
    }
  }

  return {
    planOpsInFlightSettlement,
    planOpsUnknownOutcomeCount,
    planOpsSunkFeesUsdc,
    confirmedDeliveredSettlement,
    maxSequenceOrder,
  };
}

/**
 * Synchronizes confirmed partial settlements and plan-operation in-flight state onto a snapshot clone
 * so `planObjectiveRecovery` and `verifyStrategyIndependently` reason over identical non-overlapping totals.
 */
function buildSynchronizedSnapshotForRecovery(
  baseSnapshot: UnifiedFinancialWorldSnapshot,
  objective: ObjectiveRecord,
  confirmedSettled: BaseUnits,
  planOpsInFlightSettlement: BaseUnits
): UnifiedFinancialWorldSnapshot {
  const targetNorm = normalizeAssetId(objective.assetId);
  const currentObs = baseSnapshot.state.settlementTotals.observedBalance;
  const currentAvail = baseSnapshot.state.settlementTotals.availableCapital;
  const currentInFlight = baseSnapshot.state.settlementTotals.inFlightIncomingExcluded;

  let nextObs = currentObs;
  let nextAvail = currentAvail;
  let nextLedgers = baseSnapshot.state.ledgers;

  if (currentObs !== null && toBi(confirmedSettled) > toBi(currentObs)) {
    const delta = exactSubFloorZero(confirmedSettled, currentObs);
    nextObs = exactAdd(currentObs, delta);
    nextAvail = currentAvail !== null ? exactAdd(currentAvail, delta) : exactAdd(confirmedSettled, ZERO);

    let destUpdated = false;
    nextLedgers = baseSnapshot.state.ledgers.map((ledger) => {
      const matchesDest =
        ledger.asset.network === objective.network &&
        normalizeAssetId(ledger.asset.assetId) === targetNorm &&
        ledger.walletAddress.trim() === objective.destinationAccountId.trim();
      if (!matchesDest || destUpdated) return ledger;
      destUpdated = true;
      const lObs = ledger.observedTotal !== null ? exactAdd(ledger.observedTotal, delta) : confirmedSettled;
      const lAvail = ledger.availableCapital !== null ? exactAdd(ledger.availableCapital, delta) : confirmedSettled;
      return {
        ...ledger,
        observedTotal: lObs,
        availableCapital: lAvail,
        meta: {
          ...ledger.meta,
          verified: true,
        },
      };
    });
  }

  return {
    ...baseSnapshot,
    state: {
      ...baseSnapshot.state,
      ledgers: nextLedgers,
      settlementTotals: {
        ...baseSnapshot.state.settlementTotals,
        observedBalance: nextObs,
        availableCapital: nextAvail,
        inFlightIncomingExcluded: maxUnits(currentInFlight, planOpsInFlightSettlement),
      },
    },
  };
}

function summarizeCapitalPartition(
  plan: ExecutionPlanRecord,
  objective: ObjectiveRecord,
  snapshot: UnifiedFinancialWorldSnapshot,
  allocations: DbAllocationRow[],
  planOps: ExecutionPlanOperationRecord[],
  nowIso: string,
  observedPartialSettled?: BaseUnits
): CapitalPartitionSummary {
  const settlementAsset = snapshot.state.settlementAsset;
  const { planOpsInFlightSettlement, planOpsSunkFeesUsdc, confirmedDeliveredSettlement } = computePlanOpsMetrics(
    planOps,
    settlementAsset
  );

  const planExecIds = new Set(
    planOps.map((op) => op.executionId).filter((id): id is string => id !== null)
  );
  let reserved = ZERO;
  let committed = ZERO;
  let inFlightAlloc = ZERO;
  let released = ZERO;
  for (const a of allocations) {
    const settlementUnits = convertToTargetSettlementUnits(a.network, a.assetId, a.amount, settlementAsset);
    if (settlementUnits === null) continue;
    const belongsToObjective =
      a.objectiveId === objective.id || (a.executionId !== null && planExecIds.has(a.executionId));
    if (a.state === "reserved" && (belongsToObjective || a.obligationId !== null)) {
      reserved = exactAdd(reserved, settlementUnits);
    } else if (a.state === "committed" && (belongsToObjective || a.obligationId !== null)) {
      committed = exactAdd(committed, settlementUnits);
    } else if (a.state === "in_flight" && belongsToObjective) {
      inFlightAlloc = exactAdd(inFlightAlloc, settlementUnits);
    } else if (a.state === "released" && belongsToObjective) {
      released = exactAdd(released, settlementUnits);
    }
  }

  void confirmedDeliveredSettlement;
  const worldObserved = snapshot.state.settlementTotals.observedBalance;
  const worldAvailable = snapshot.state.settlementTotals.availableCapital;
  const hasBaselineSnapshot = worldAvailable !== null || worldObserved !== null;
  const baselineWorldSettled = worldAvailable ?? worldObserved ?? ZERO;

  const targetNorm = normalizeAssetId(objective.assetId);
  const matchingSettlementLedgers = snapshot.state.ledgers.filter(
    (l) =>
      l.walletRole === "settlement" &&
      l.asset.network === objective.network &&
      normalizeAssetId(l.asset.assetId) === targetNorm &&
      l.walletAddress.trim() === objective.destinationAccountId.trim()
  );
  const settlementLedgers =
    matchingSettlementLedgers.length > 0
      ? matchingSettlementLedgers
      : snapshot.state.ledgers.filter(
          (l) => l.walletRole === "settlement" && l.asset.key === settlementAsset.key
        );
  const ledgerObservedMs = settlementLedgers
    .map((l) => (l.meta.observedAt ? Date.parse(l.meta.observedAt) : NaN))
    .filter((ms) => Number.isFinite(ms));
  const snapshotObservedMs =
    ledgerObservedMs.length > 0
      ? Math.max(...ledgerObservedMs)
      : Number.isFinite(Date.parse(snapshot.state.capturedAt))
        ? Date.parse(snapshot.state.capturedAt)
        : 0;

  const deadlineMs = Date.parse(objective.deadline);
  const hasValidDeadline = Number.isFinite(deadlineMs);
  const destinationAccount = objective.destinationAccountId.trim();
  const countedTxRefs = new Set<string>();
  let timelyConfirmedByPlanOps = ZERO;
  let acquiredAfterSnapshot = ZERO;

  for (const op of planOps) {
    if (op.status !== "confirmed") continue;
    if (op.reconciliationStatus !== "settlement_verified" && op.reconciliationStatus !== "confirmed_final") continue;
    if (
      op.kind !== "local-swap" &&
      op.kind !== "saucerswap-v2-swap" &&
      op.kind !== "settlement-transfer" &&
      op.kind !== "destination-verify"
    ) {
      continue;
    }
    if (op.network !== objective.network) continue;
    const deliveredAsset = normalizeAssetId(op.outputAssetId ?? op.inputAssetId);
    if (deliveredAsset !== targetNorm) continue;

    const ev = (op.reconciliationEvidence ?? {}) as Record<string, unknown>;
    const proof = (ev.proof && typeof ev.proof === "object" ? ev.proof : ev) as Record<string, unknown>;
    const proofEv = (
      proof.evidence && typeof proof.evidence === "object" ? proof.evidence : {}
    ) as Record<string, unknown>;
    const settleSpec = (op.settlementVerification ?? {}) as Record<string, unknown>;
    const effects = (op.expectedEffects ?? {}) as Record<string, unknown>;
    const rawRecipient = proofEv.recipient ?? settleSpec.recipient ?? effects.recipient ?? null;
    const recipient =
      typeof rawRecipient === "string" && rawRecipient.trim().length > 0 ? rawRecipient.trim() : null;
    if (recipient !== destinationAccount) continue;
    if (!op.actualOutputAmount || toBi(op.actualOutputAmount) <= ZERO_BI) continue;

    if (op.txReference) {
      const refKey = `${op.network}::${op.txReference}`;
      if (countedTxRefs.has(refKey)) continue;
      countedTxRefs.add(refKey);
    }

    const confirmedMs = op.confirmedAt ? Date.parse(op.confirmedAt) : Date.parse(op.updatedAt);
    if (hasValidDeadline && (!Number.isFinite(confirmedMs) || confirmedMs > deadlineMs)) {
      continue;
    }

    timelyConfirmedByPlanOps = exactAdd(timelyConfirmedByPlanOps, op.actualOutputAmount);
    if (hasBaselineSnapshot && Number.isFinite(confirmedMs) && confirmedMs > snapshotObservedMs) {
      acquiredAfterSnapshot = exactAdd(acquiredAfterSnapshot, op.actualOutputAmount);
    }
  }

  const worldPlusPostSnapshot = hasBaselineSnapshot
    ? exactAdd(baselineWorldSettled, acquiredAfterSnapshot)
    : ZERO;
  const explicitConfirmed = maxUnits(
    plan.confirmedSettled,
    maxUnits(observedPartialSettled ?? ZERO, timelyConfirmedByPlanOps)
  );
  const confirmedSettled = maxUnits(worldPlusPostSnapshot, explicitConfirmed);

  // Never double-subtract obligations if worldAvailable already deducted unreserved obligations.
  let activeObligationsUsdc = ZERO;
  let unreservedWithinHorizonObligations = ZERO;
  for (const ob of snapshot.state.obligations) {
    if (ob.status !== "active") continue;
    const obUnits = convertToTargetSettlementUnits(ob.network, ob.assetId, ob.amount, settlementAsset);
    if (obUnits === null) continue;
    activeObligationsUsdc = exactAdd(activeObligationsUsdc, obUnits);
    const obMs = Date.parse(ob.deadline);
    if (!Number.isFinite(obMs) || !Number.isFinite(deadlineMs) || obMs <= deadlineMs) {
      let reservedForOb = ZERO;
      for (const a of allocations) {
        if ((a.state === "reserved" || a.state === "committed") && a.obligationId === ob.id) {
          reservedForOb = exactAdd(reservedForOb, a.amount);
        }
      }
      unreservedWithinHorizonObligations = exactAdd(
        unreservedWithinHorizonObligations,
        exactSubFloorZero(obUnits, reservedForOb)
      );
    }
  }

  const effectiveCovered = exactSubFloorZero(confirmedSettled, unreservedWithinHorizonObligations);
  const remainingShortfall = exactSubFloorZero(objective.targetAmount, effectiveCovered);
  const totalInFlight = maxUnits(
    snapshot.state.settlementTotals.inFlightIncomingExcluded,
    exactAdd(inFlightAlloc, planOpsInFlightSettlement)
  );

  const totalSunkFeesUsdc = maxUnits(plan.actualFeesUsdc, planOpsSunkFeesUsdc);
  const sunkFeeDelta = exactSubFloorZero(totalSunkFeesUsdc, plan.actualFeesUsdc);
  const recoveryBudgetRemaining = exactSubFloorZero(plan.recoveryBudgetRemainingUsdc, sunkFeeDelta);

  const nowMs = Date.parse(nowIso);
  const remainingDeadlineSeconds = Number.isFinite(deadlineMs) && Number.isFinite(nowMs)
    ? Math.floor((deadlineMs - nowMs) / 1000)
    : -1;

  return {
    confirmedSettled,
    reserved: maxUnits(snapshot.state.settlementTotals.reservedCapital, reserved),
    committed: maxUnits(snapshot.state.settlementTotals.committedCapital, committed),
    inFlight: totalInFlight,
    released,
    sunkFeesUsdc: totalSunkFeesUsdc,
    recoveryBudgetRemaining,
    remainingShortfall,
    remainingDeadlineSeconds,
    activeObligationsUsdc,
  };
}

function mapActionKindToPlanOperationKind(action: TypedFinancialAction): PlanOperationKind | null {
  if (action.approvedOperationKind) return action.approvedOperationKind;
  switch (action.kind) {
    case "inspect_treasury":
    case "retrieve_quote":
      return null;
    case "acquire_evidence":
      return "evidence-purchase";
    case "associate_token":
      return "token-association";
    case "approve_allowance":
      return "allowance-approval";
    case "execute_local_conversion":
    case "convert_destination_asset":
      return action.protocol.toLowerCase().includes("v2") ? "saucerswap-v2-swap" : "local-swap";
    case "execute_external_conversion":
      return "uniswap-swap";
    case "transfer_cross_chain":
      return "cross-chain-transfer";
    case "verify_destination_receipt":
      return "destination-verify";
    case "reconcile_transaction":
      return "reconcile";
    default:
      return null;
  }
}

function defaultProtocolForOpKind(kind: ExecutionOperationKind, network: NetworkId): string {
  switch (kind) {
    case "local-swap":
      return "saucerswap-v1";
    case "uniswap-swap":
      return "uniswap-v3";
    case "cross-chain-transfer":
      return "usdt0-oft-v2";
    case "settlement-transfer":
      return network.startsWith("hedera-") ? "hedera-hts" : "evm-erc20";
  }
}

function makeBoundedOpKey(revision: number, suffix: string, index: number): string {
  const clean = suffix.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  const raw = `rec-r${revision}-${index}-${clean || "op"}`;
  return raw.length <= 120 ? raw : raw.slice(0, 120);
}

interface CompiledRecoveryOperation {
  operationKey: string;
  sequenceOrder: number;
  kind: PlanOperationKind;
  network: NetworkId;
  protocol: string;
  inputAssetId: string;
  outputAssetId: string | null;
  inputAmount: BaseUnits;
  expectedOutputAmount: BaseUnits | null;
  minOutputAmount: BaseUnits | null;
  maxFeeUsdc: BaseUnits;
  dependsOnKeys: string[];
  preconditions: string[];
  expectedEffects: Record<string, unknown>;
  settlementVerification: Record<string, unknown>;
  walletId: string | null;
  expiresAt: IsoTimestamp | null;
}

function compileRecoveryOperations(
  strategy: CandidateStrategyPlan,
  objective: ObjectiveRecord,
  toRevision: number,
  startSequence: number
): CompiledRecoveryOperation[] {
  const compiled: CompiledRecoveryOperation[] = [];
  const executableNodes = strategy.actionGraph.nodes.filter((n) => mapActionKindToPlanOperationKind(n) !== null);

  if (executableNodes.length > 0) {
    const keyByActionId = new Map<string, string>();
    const nodeByActionId = new Map(strategy.actionGraph.nodes.map((n) => [n.actionId, n]));
    executableNodes.forEach((n, idx) => {
      keyByActionId.set(n.actionId, makeBoundedOpKey(toRevision, n.actionId, idx));
    });

    const resolveExecutableDeps = (actionId: string): string[] => {
      const seen = new Set<string>();
      const out = new Set<string>();
      const stack = [...(nodeByActionId.get(actionId)?.dependsOn ?? [])];
      while (stack.length > 0) {
        const dep = stack.pop()!;
        if (seen.has(dep)) continue;
        seen.add(dep);
        const mapped = keyByActionId.get(dep);
        if (mapped) {
          out.add(mapped);
        } else {
          for (const parent of nodeByActionId.get(dep)?.dependsOn ?? []) {
            stack.push(parent);
          }
        }
      }
      return Array.from(out);
    };

    executableNodes.forEach((node, idx) => {
      const kind = mapActionKindToPlanOperationKind(node)!;
      compiled.push({
        operationKey: keyByActionId.get(node.actionId)!,
        sequenceOrder: startSequence + idx,
        kind,
        network: node.network,
        protocol: node.protocol || defaultProtocolForOpKind(node.approvedOperationKind ?? "local-swap", node.network),
        inputAssetId: node.inputs.assetId,
        outputAssetId: node.outputAssetId ?? node.outputs.assetId ?? null,
        inputAmount: parseExactBaseUnits(node.inputs.amount, "node.inputs.amount", true),
        expectedOutputAmount: parseExactBaseUnits(node.outputs.expectedAmount, "node.outputs.expectedAmount", true),
        minOutputAmount: node.outputs.minAmount !== undefined
          ? parseExactBaseUnits(node.outputs.minAmount, "node.outputs.minAmount", true)
          : null,
        maxFeeUsdc: parseExactBaseUnits(node.estimatedCostUsdc, "node.estimatedCostUsdc", true),
        dependsOnKeys: resolveExecutableDeps(node.actionId),
        preconditions: node.preconditions,
        expectedEffects: {
          stateTransition: node.stateTransition,
          outputAssetId: node.outputs.assetId,
          expectedOutputAmount: node.outputs.expectedAmount,
        },
        settlementVerification: {
          description: node.settlementVerification,
          expectedOutputAsset: node.outputs.assetId,
        },
        walletId: node.inputs.walletId ?? null,
        expiresAt: node.expiresAt,
      });
    });
    return compiled;
  }

  strategy.operations.forEach((op, idx) => {
    const key = makeBoundedOpKey(toRevision, op.kind, idx);
    const isLast = idx === strategy.operations.length - 1;
    compiled.push({
      operationKey: key,
      sequenceOrder: startSequence + idx,
      kind: op.kind,
      network: op.network,
      protocol: defaultProtocolForOpKind(op.kind, op.network),
      inputAssetId: op.assetId,
      outputAssetId: isLast ? objective.assetId : null,
      inputAmount: parseExactBaseUnits(op.amount, "op.amount", true),
      expectedOutputAmount: isLast ? strategy.estimatedSettlement : null,
      minOutputAmount: null,
      maxFeeUsdc: idx === 0 ? strategy.estimatedCostUsdc : ZERO,
      dependsOnKeys: idx > 0 ? [compiled[idx - 1].operationKey] : [],
      preconditions: strategy.prerequisites,
      expectedEffects: {
        targetSettlement: isLast ? strategy.estimatedSettlement : null,
      },
      settlementVerification: {
        targetNetwork: objective.network,
        targetAssetId: objective.assetId,
      },
      walletId: null,
      expiresAt: null,
    });
  });

  return compiled;
}

function collectStrategyContractsAndAssets(
  strategy: CandidateStrategyPlan,
  ops: CompiledRecoveryOperation[]
): {
  networks: Set<NetworkId>;
  assets: Set<string>;
  contracts: Set<string>;
  operations: Set<PlanOperationKind>;
} {
  const networks = new Set<NetworkId>();
  const assets = new Set<string>();
  const contracts = new Set<string>();
  const operations = new Set<PlanOperationKind>();

  for (const op of ops) {
    networks.add(op.network);
    assets.add(normalizeAssetId(op.inputAssetId));
    if (op.outputAssetId) assets.add(normalizeAssetId(op.outputAssetId));
    contracts.add(op.protocol.trim().toLowerCase());
    operations.add(op.kind);
  }
  for (const op of strategy.operations) {
    networks.add(op.network);
    assets.add(normalizeAssetId(op.assetId));
    operations.add(op.kind);
  }
  return { networks, assets, contracts, operations };
}

/**
 * Strictly validates whether an existing unrevoked/unexpired authorization covers the EXACT new recovery scope.
 * Any change in strategy, revision, world state, policy, amounts, operations, networks, assets, or contracts
 * invalidates reuse and forces fresh scoped authorization.
 */
function doesAuthorizationMatchRecoveryScope(params: {
  auth: DbAuthScopeRow;
  oldPlan: ExecutionPlanRecord;
  objective: ObjectiveRecord;
  policy: FinancialPolicyRecord;
  strategy: CandidateStrategyPlan;
  compiledOps: CompiledRecoveryOperation[];
  worldRevisionHash: string;
  toRevision: number;
  trigger: string;
  nowMs: number;
}): boolean {
  const { auth, oldPlan, objective, policy, strategy, compiledOps, worldRevisionHash, toRevision, trigger, nowMs } = params;
  if (auth.revokedAt !== null) return false;
  if (!Number.isFinite(Date.parse(auth.expiresAt)) || Date.parse(auth.expiresAt) <= nowMs) return false;
  if (trigger === "authorization_expired" || trigger === "policy_changes") return false;
  if (auth.policyId !== policy.id) return false;
  if (auth.objectiveId !== objective.id) return false;
  if (auth.planId !== null && auth.planId !== oldPlan.id) return false;
  if (auth.strategyId !== oldPlan.strategyId && auth.strategyId !== strategy.strategyId) return false;
  if (auth.strategyRevision !== null && auth.strategyRevision !== strategy.strategyRevision) return false;
  if (auth.worldRevisionHash !== null && auth.worldRevisionHash !== worldRevisionHash) return false;
  if (oldPlan.worldRevisionHash !== worldRevisionHash) return false;
  if (oldPlan.policyVersion !== policy.version) return false;
  if (oldPlan.strategyRevision !== strategy.strategyRevision) return false;
  if (toBi(oldPlan.remainingShortfall) !== toBi(strategy.estimatedSettlement)) return false;
  if (
    typeof oldPlan.payload?.selectedStrategyPlanId === "string" &&
    oldPlan.payload.selectedStrategyPlanId !== strategy.strategyId
  ) {
    return false;
  }
  if (toBi(auth.maxAmountUsdc) !== toBi(strategy.incrementalFundingRequired)) return false;

  const scope = collectStrategyContractsAndAssets(strategy, compiledOps);
  for (const kind of scope.operations) {
    if (!auth.approvedOperations.includes(kind)) return false;
  }

  const sp = auth.scopePayload;
  if (sp.recoveryRevision !== undefined && Number(sp.recoveryRevision) !== toRevision) return false;
  if (sp.objectiveRevision !== undefined && String(sp.objectiveRevision) !== oldPlan.objectiveRevision) return false;
  if (sp.maxInputAmount !== undefined && toBi(String(sp.maxInputAmount)) !== toBi(strategy.incrementalFundingRequired)) {
    return false;
  }
  if (Array.isArray(sp.approvedNetworks)) {
    const allowedNets = new Set(sp.approvedNetworks.map(String));
    for (const net of scope.networks) {
      if (!allowedNets.has(net)) return false;
    }
  }
  if (Array.isArray(sp.approvedAssets)) {
    const allowedAssets = new Set(sp.approvedAssets.map((a) => normalizeAssetId(String(a))));
    for (const a of scope.assets) {
      if (!allowedAssets.has(a)) return false;
    }
  }
  if (Array.isArray(sp.approvedContracts)) {
    const allowedContracts = new Set(sp.approvedContracts.map((c) => String(c).trim().toLowerCase()));
    for (const c of scope.contracts) {
      if (!allowedContracts.has(c)) return false;
    }
  }
  if (sp.recipient !== undefined && String(sp.recipient).trim() !== objective.destinationAccountId.trim()) {
    return false;
  }

  return true;
}

/**
 * Checks hard policy & recovery-budget bounds + Digital Twin temporal/liquidity invariants
 * on top of `verifyStrategyIndependently`.
 */
function runPolicyAndDigitalTwinChecks(input: {
  strategy: CandidateStrategyPlan;
  snapshot: UnifiedFinancialWorldSnapshot;
  interpretation: ObjectiveInterpretation;
  policy: FinancialPolicyRecord;
  recoveryBudgetRemaining: BaseUnits;
  nowIso: string;
}): {
  passed: boolean;
  blockers: string[];
  horizon: DynamicLiquidityHorizonResult;
  simulation: StrategySimulationReport | null;
} {
  const { strategy, snapshot, interpretation, policy, recoveryBudgetRemaining, nowIso } = input;
  const blockers: string[] = [];

  if (policy.permissions?.executionPaused === true) {
    blockers.push("Workspace policy emergency control executionPaused is active.");
  }

  const effectiveBudget = minUnits(recoveryBudgetRemaining, interpretation.maxExecutionCostUsdc);
  if (toBi(strategy.estimatedCostUsdc) > toBi(effectiveBudget)) {
    blockers.push(
      `Recovery strategy estimatedCostUsdc (${strategy.estimatedCostUsdc}) exceeds remaining recovery/execution budget (${effectiveBudget}).`
    );
  }

  const horizon = analyzeDynamicLiquidityHorizon(snapshot, [strategy], nowIso);
  for (const cp of horizon.criticalPaths) {
    if (!cp.temporallyFeasibleConservative) {
      blockers.push(
        `Digital Twin critical path (${cp.conservativeCriticalPathSeconds}s) violates deadline or expires before execution (${cp.expiredInputsAtExecution.join(", ") || "deadline slack exhausted"}).`
      );
    }
  }

  const simulations = simulateStrategiesAdversarialTwin({
    snapshot,
    horizon,
    strategies: [strategy],
    nowIso,
  });
  const simulation = simulations[0] ?? null;

  if (simulation) {
    for (const sc of simulation.scenarios) {
      if (sc.scenarioId === "evidence_failure" && !sc.feasibleUnderScenario && strategy.evidenceDependencies.length > 0) {
        blockers.push(`Digital Twin detected evidence dependency failure (${sc.assumptions.join("; ")}).`);
      }
      if (
        sc.scenarioId === "network_interruption" &&
        !sc.feasibleUnderScenario &&
        strategy.operations.some((op) => snapshot.state.networkAvailability[op.network]?.status === "unavailable")
      ) {
        blockers.push("Digital Twin confirmed target execution network is unavailable.");
      }
    }
  }

  return {
    passed: blockers.length === 0,
    blockers,
    horizon,
    simulation,
  };
}

function buildAbstentionRevisionPayload(input: {
  trigger: string;
  reason?: string;
  blockers: string[];
  partition: CapitalPartitionSummary;
  recoveryPlan?: RecoveryPlan | null;
}): Record<string, unknown> {
  return {
    trigger: input.trigger,
    reason: input.reason ?? null,
    blockers: input.blockers,
    actionableGuidance: input.recoveryPlan?.actionableGuidance ?? input.blockers,
    recoveryMode: input.recoveryPlan?.recoveryMode ?? "safe_abstention",
    partition: input.partition,
  };
}

async function persistAbstentionOutcome(
  db: Database,
  userId: string,
  workspaceId: string,
  input: {
    plan: ExecutionPlanRecord;
    objective: ObjectiveRecord;
    fromRevision: number;
    toRevision: number;
    trigger: string;
    revisionStatus: "abstained" | "blocked";
    newPlanStatus: ExecutionPlanStatus;
    partition: CapitalPartitionSummary;
    cancelledOpIds: string[];
    releasedAllocationIds: string[];
    allocationActions: Array<Record<string, unknown>>;
    revokeAuthIds: string[];
    blockers: string[];
    actionSummary: string;
    nowIso: string;
    recoveryPlan?: RecoveryPlan | null;
  }
): Promise<ExecutionRecoveryTriggerResult> {
  const { plan, objective } = input;
  const revId = randomUUID();

  const persisted = await transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, WRITERS);

    if (input.revokeAuthIds.length > 0) {
      await tx.query(
        `update authorizations
         set revoked_at = $3::timestamptz
         where workspace_id = $1 and id = any($2::uuid[]) and revoked_at is null`,
        [workspaceId, input.revokeAuthIds, input.nowIso]
      );
    }

    await tx.query(
      `update execution_plans
       set status = $3,
           remaining_shortfall = $4::numeric,
           confirmed_settled = $5::numeric,
           actual_fees_usdc = $6::numeric,
           recovery_budget_remaining_usdc = $7::numeric,
           pause_reason = $8,
           paused_at = case when $3 = 'paused' then coalesce(paused_at, $9::timestamptz) else paused_at end,
           completed_at = case when $3 = 'completed' then coalesce(completed_at, $9::timestamptz) else completed_at end,
           payload = payload || $10::jsonb,
           updated_at = $9::timestamptz
       where workspace_id = $1 and id = $2`,
      [
        workspaceId,
        plan.id,
        input.newPlanStatus,
        input.partition.remainingShortfall,
        input.partition.confirmedSettled,
        input.partition.sunkFeesUsdc,
        input.partition.recoveryBudgetRemaining,
        input.blockers[0] ?? input.actionSummary,
        input.nowIso,
        JSON.stringify({
          lastRecoveryTrigger: input.trigger,
          lastRecoveryStatus: input.revisionStatus,
          lastBlockers: input.blockers,
        }),
      ]
    );

    const { rows: revRows } = await tx.query<Row>(
      `insert into execution_recovery_revisions (
         id, workspace_id, objective_id, plan_id, from_revision, to_revision, trigger,
         remaining_shortfall, recovered_allocation_actions, late_arrival_handled,
         status, decision_id, payload, created_at
       ) values ($1, $2, $3, $4, $5, $6, $7, $8::numeric, $9::jsonb, $10, $11, null, $12::jsonb, $13::timestamptz)
       returning id, workspace_id, objective_id, plan_id, from_revision, to_revision, trigger,
                 remaining_shortfall::text as remaining_shortfall,
                 recovered_allocation_actions, late_arrival_handled, status, decision_id, payload, created_at`,
      [
        revId,
        workspaceId,
        objective.id,
        plan.id,
        input.fromRevision,
        input.toRevision,
        input.trigger,
        input.partition.remainingShortfall,
        JSON.stringify(input.allocationActions),
        input.trigger === "new_incoming_capital",
        input.revisionStatus,
        JSON.stringify(
          buildAbstentionRevisionPayload({
            trigger: input.trigger,
            blockers: input.blockers,
            partition: input.partition,
            recoveryPlan: input.recoveryPlan,
          })
        ),
        input.nowIso,
      ]
    );

    await appendAuditInTx(tx, workspaceId, {
      recordType: "recovery_decision",
      objectiveId: objective.id,
      payload: {
        planId: plan.id,
        revisionId: revId,
        fromRevision: input.fromRevision,
        toRevision: input.toRevision,
        trigger: input.trigger,
        status: input.revisionStatus,
        newPlanStatus: input.newPlanStatus,
        abstained: true,
        remainingShortfall: input.partition.remainingShortfall,
        recoveryBudgetRemaining: input.partition.recoveryBudgetRemaining,
        invalidatedOperationIds: input.cancelledOpIds,
        releasedAllocationIds: input.releasedAllocationIds,
        revokedAuthorizationIds: input.revokeAuthIds,
        blockers: input.blockers,
      },
    });

    await tx.query(
      `insert into agent_events (workspace_id, objective_id, stage, event_type, entity_type, entity_id, detail)
       values ($1, $2, 'recover', 'recovery_abstained', 'objective', $2, $3::jsonb)`,
      [
        workspaceId,
        objective.id,
        JSON.stringify({
          planId: plan.id,
          revisionId: revId,
          trigger: input.trigger,
          revisionStatus: input.revisionStatus,
          newPlanStatus: input.newPlanStatus,
          blockers: input.blockers,
        }),
      ]
    );

    return parseRecoveryRevisionRow(revRows[0]);
  });

  return {
    revision: persisted,
    remainingShortfall: input.partition.remainingShortfall,
    recoveryBudgetRemaining: input.partition.recoveryBudgetRemaining,
    invalidatedOperationIds: input.cancelledOpIds,
    releasedAllocationIds: input.releasedAllocationIds,
    newDecisionId: null,
    newPlanStatus: input.newPlanStatus,
    abstained: true,
    requiresNewAuthorization: false,
    actionSummary: input.actionSummary,
  };
}

/**
 * Handles execution recovery & dynamic objective replanning cleanly under bounded revisions,
 * exact BigInt capital partitioning, Phase 07 verification/Digital Twin gates, and strict authorization scoping.
 */
export async function handleExecutionRecoveryTrigger(
  db: Database,
  userId: string,
  workspaceId: string,
  input: ExecutionRecoveryTriggerInput
): Promise<ExecutionRecoveryTriggerResult> {
  const validWsId = requireUuid(workspaceId, "workspace");
  const validPlanId = requireUuid(input.planId, "plan");
  const nowIso = parseIsoOrNow(input.nowIso, "nowIso");
  const nowMs = Date.parse(nowIso);
  if (input.observedPartialSettled !== undefined) {
    parseExactBaseUnits(input.observedPartialSettled, "observedPartialSettled", true);
  }

  // Step 1: Lock plan, validate membership, cancel unsubmitted ops, release unused allocations in one short TX.
  const prep = await transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, validWsId, WRITERS);
    const planRow = (
      await tx.query<Row>(`${PLAN_SELECT_SQL} where workspace_id = $1 and id = $2 for update`, [validWsId, validPlanId])
    ).rows[0];
    if (!planRow) {
      throw new StoreError("not_found", "Execution plan not found in this workspace.");
    }
    const plan = parseExecutionPlanRow(planRow);
    if (plan.status === "cancelled") {
      throw new StoreError("conflict", "Cancelled execution plans cannot reconcile late arrivals.");
    }

    const cleanup = await cancelUnsubmittedAndReleaseInTx(tx, validWsId, plan, nowIso);
    const dbState = await loadPlanRecoveryDbContext(tx, validWsId, plan);
    return { plan, cleanup, dbState };
  });

  const { plan, cleanup, dbState } = prep;
  const { objective, policy, allocations, authorizations, maxRevisionInTable, planOps } = dbState;
  const fromRevision = Math.max(plan.recoveryRevision, maxRevisionInTable);
  const nextRevisionNumber = plan.recoveryRevision + 1;
  const nextRevisionRowNum = Math.max(fromRevision + 1, nextRevisionNumber);

  // Step 2: Build fresh Unified Financial World Model OUTSIDE any DB transaction.
  const { snapshot: rawSnapshot } = await buildUnifiedFinancialWorldModel(db, userId, validWsId, {
    objectiveId: objective.id,
    includeLiquidity: input.plannerDeps?.worldOptions?.includeLiquidity ?? !input.plannerDeps?.searchFn,
    persistSnapshot: false,
    useCache: false,
    nowIso,
    ...input.plannerDeps?.worldOptions,
  });

  const partition = summarizeCapitalPartition(
    plan,
    objective,
    rawSnapshot,
    allocations,
    planOps,
    nowIso,
    input.observedPartialSettled
  );

  // Check if objective is already completed / covered before checking further replans.
  if (plan.status === "completed" || toBi(partition.remainingShortfall) === ZERO_BI) {
    const hasLiveOps = planOps.some((op) => LIVE_SUBMITTED_OP_STATUSES.has(op.status));
    const revokeIds = authorizations
      .filter((a) => a.revokedAt === null && Date.parse(a.expiresAt) > nowMs)
      .map((a) => a.id);
    for (const authId of revokeIds) {
      cleanup.allocationActions.push({ action: "revoke_authorization", authorizationId: authId, reason: "objective_covered" });
    }
    return persistAbstentionOutcome(db, userId, validWsId, {
      plan,
      objective,
      fromRevision,
      toRevision: nextRevisionRowNum,
      trigger: input.trigger,
      revisionStatus: "abstained",
      newPlanStatus: hasLiveOps ? "recovering" : "completed",
      partition,
      cancelledOpIds: cleanup.cancelledOpIds,
      releasedAllocationIds: cleanup.releasedAllocationIds,
      allocationActions: cleanup.allocationActions,
      revokeAuthIds: revokeIds,
      blockers: ["Remaining objective shortfall is 0; abstained from redundant recovery execution."],
      actionSummary: hasLiveOps
        ? "Shortfall covered; abstained from new operations while live settlement finishes."
        : "Objective settlement target already covered (shortfall=0); completed cleanly.",
      nowIso,
    });
  }

  // Step 3: Enforce bounded recovery invariants (max revisions, zero budget, or expired deadline).
  const boundedBlockers: string[] = [];
  if (plan.recoveryRevision >= MAX_RECOVERY_REVISIONS) {
    boundedBlockers.push(
      `Recovery revision limit reached (${plan.recoveryRevision}/${MAX_RECOVERY_REVISIONS} max revisions); failing closed.`
    );
  }
  if (toBi(partition.recoveryBudgetRemaining) <= ZERO_BI) {
    boundedBlockers.push("Recovery fee budget exhausted (recoveryBudgetRemainingUsdc=0); failing closed.");
  }
  if (partition.remainingDeadlineSeconds <= 0) {
    boundedBlockers.push(
      `Objective deadline (${objective.deadline}) has elapsed as of ${nowIso}; remaining deadline <= 0.`
    );
  }

  if (boundedBlockers.length > 0) {
    const revokeIds = authorizations
      .filter((a) => a.revokedAt === null && Date.parse(a.expiresAt) > nowMs && (a.planId === plan.id || a.planId === null))
      .map((a) => a.id);
    for (const authId of revokeIds) {
      cleanup.allocationActions.push({ action: "revoke_authorization", authorizationId: authId, reason: "bounded_recovery_exhausted" });
    }
    return persistAbstentionOutcome(db, userId, validWsId, {
      plan,
      objective,
      fromRevision,
      toRevision: nextRevisionRowNum,
      trigger: input.trigger,
      revisionStatus: "abstained",
      newPlanStatus: "abstained",
      partition,
      cancelledOpIds: cleanup.cancelledOpIds,
      releasedAllocationIds: cleanup.releasedAllocationIds,
      allocationActions: cleanup.allocationActions,
      revokeAuthIds: revokeIds,
      blockers: boundedBlockers,
      actionSummary: `Abstained safely: ${boundedBlockers[0]}`,
      nowIso,
    });
  }

  // Step 4: Synchronize partial settlement & in-flight plan operations into snapshot, then delegate to Phase 07.
  const { planOpsInFlightSettlement, planOpsUnknownOutcomeCount, maxSequenceOrder } = computePlanOpsMetrics(
    planOps,
    rawSnapshot.state.settlementAsset
  );
  const syncedSnapshot = buildSynchronizedSnapshotForRecovery(
    rawSnapshot,
    objective,
    partition.confirmedSettled,
    planOpsInFlightSettlement
  );
  const interpretation = interpretObjectiveDeterministic(objective, syncedSnapshot.state);

  const effectiveTriggers: string[] = [input.trigger];
  if (planOpsUnknownOutcomeCount > 0 && !effectiveTriggers.includes("unknown_tx_outcome")) {
    effectiveTriggers.push("unknown_tx_outcome");
  }

  let digitalTwinResult: {
    passed: boolean;
    blockers: string[];
    horizon: DynamicLiquidityHorizonResult;
    simulation: StrategySimulationReport | null;
  } | null = null;
  let lastCustomVerifyBlockers: string[] = [];

  const recoveryPlan = await planObjectiveRecovery(
    db,
    userId,
    validWsId,
    {
      objective,
      policy,
      snapshot: syncedSnapshot,
      interpretation,
      triggers: effectiveTriggers,
      persistInvalidations: false,
      nowIso,
    },
    {
      plannerFn: input.plannerDeps?.searchFn ?? ((arg) => searchCandidateStrategies(arg)),
      verifierFn: async (vInput) => {
        const dt = runPolicyAndDigitalTwinChecks({
          strategy: vInput.strategy,
          snapshot: vInput.snapshot,
          interpretation: vInput.interpretation,
          policy,
          recoveryBudgetRemaining: partition.recoveryBudgetRemaining,
          nowIso,
        });

        const baseVerification = input.plannerDeps?.verifierFn
          ? await input.plannerDeps.verifierFn({
              ...vInput,
              simulation: dt.simulation,
            })
          : verifyStrategyIndependently({
              ...vInput,
            });

        const mergedFailed = [...baseVerification.failedConstraints];
        if (!dt.passed) {
          for (const b of dt.blockers) {
            if (!mergedFailed.includes(b)) mergedFailed.push(b);
          }
        }
        digitalTwinResult = dt;
        lastCustomVerifyBlockers = mergedFailed;

        return {
          ...baseVerification,
          failedConstraints: mergedFailed,
          executionEligible: baseVerification.executionEligible && mergedFailed.length === 0,
        };
      },
    }
  );

  // Step 5: Handle blocked / wait_settlement / safe_abstention outcomes from Phase 07.
  const selectedOption = recoveryPlan.selectedRecoveryOption;
  const verification = recoveryPlan.verification;

  if (
    !selectedOption ||
    !verification ||
    !verification.executionEligible ||
    verification.failedConstraints.length > 0 ||
    recoveryPlan.recoveryMode === "blocked" ||
    recoveryPlan.recoveryMode === "wait_settlement" ||
    recoveryPlan.recoveryMode === "safe_abstention" ||
    recoveryPlan.recoveryMode === "cancel_unsubmitted" ||
    selectedOption.category === "no_action" ||
    selectedOption.category === "deferred_settlement"
  ) {
    const isWaiting = recoveryPlan.recoveryMode === "wait_settlement";
    const blockers = Array.from(
      new Set([
        ...(recoveryPlan.blockedReason ? [recoveryPlan.blockedReason] : []),
        ...lastCustomVerifyBlockers,
        ...(isWaiting ? recoveryPlan.actionableGuidance : []),
      ])
    );
    if (blockers.length === 0) {
      blockers.push("No verified policy-compliant recovery strategy satisfied independent verification.");
    }

    const revStatus: RecoveryRevisionRecord["status"] = isWaiting ? "abstained" : "blocked";
    const nextPlanStatus: ExecutionPlanStatus = isWaiting ? "paused" : "abstained";

    const revokeIds = new Set<string>(recoveryPlan.invalidatedAuthorizationIds);
    for (const auth of authorizations) {
      if (auth.revokedAt === null && Date.parse(auth.expiresAt) > nowMs && (auth.planId === plan.id || !isWaiting)) {
        if (!isWaiting || input.trigger === "policy_changes" || input.trigger === "authorization_expired") {
          revokeIds.add(auth.id);
        }
      }
    }
    for (const authId of revokeIds) {
      cleanup.allocationActions.push({
        action: "revoke_authorization",
        authorizationId: authId,
        reason: isWaiting ? "paused_wait_settlement" : "recovery_blocked",
      });
    }

    return persistAbstentionOutcome(db, userId, validWsId, {
      plan,
      objective,
      fromRevision,
      toRevision: nextRevisionRowNum,
      trigger: input.trigger,
      revisionStatus: revStatus,
      newPlanStatus: nextPlanStatus,
      partition,
      cancelledOpIds: cleanup.cancelledOpIds,
      releasedAllocationIds: cleanup.releasedAllocationIds,
      allocationActions: cleanup.allocationActions,
      revokeAuthIds: Array.from(revokeIds),
      blockers,
      actionSummary: isWaiting
        ? `Paused waiting for in-flight/unknown settlement (${partition.inFlight} excluded).`
        : `Blocked/Abstained: ${blockers[0]}`,
      nowIso,
      recoveryPlan,
    });
  }

  // Step 6: Verified recovery strategy selected! Compile operations & verify authorization scope.
  const compiledOps = compileRecoveryOperations(
    selectedOption,
    objective,
    nextRevisionRowNum,
    maxSequenceOrder + 1
  );

  const matchingExistingAuth = authorizations.find((auth) =>
    doesAuthorizationMatchRecoveryScope({
      auth,
      oldPlan: plan,
      objective,
      policy,
      strategy: selectedOption,
      compiledOps,
      worldRevisionHash: syncedSnapshot.revisionHash,
      toRevision: nextRevisionRowNum,
      trigger: input.trigger,
      nowMs,
    })
  );

  const requiresNewAuthorization = !matchingExistingAuth;
  const newPlanStatus: ExecutionPlanStatus = requiresNewAuthorization ? "awaiting_authorization" : "planned";
  const newOpStatus: PlanOperationStatus = requiresNewAuthorization ? "awaiting_authorization" : "planned";

  const revokeIds = new Set<string>(recoveryPlan.invalidatedAuthorizationIds);
  if (requiresNewAuthorization) {
    for (const auth of authorizations) {
      if (auth.revokedAt === null && Date.parse(auth.expiresAt) > nowMs) {
        if (auth.planId === plan.id || auth.planId === null || auth.strategyId === plan.strategyId) {
          revokeIds.add(auth.id);
        }
      }
    }
  }
  for (const authId of revokeIds) {
    cleanup.allocationActions.push({
      action: "revoke_authorization",
      authorizationId: authId,
      reason: "scope_changed_on_replan",
    });
  }

  const dbCategory =
    selectedOption.category === "hedera_local" ||
    selectedOption.category === "cross_chain" ||
    selectedOption.category === "mixed"
      ? selectedOption.category
      : "mixed";

  const newDecisionId = randomUUID();
  const revId = randomUUID();
  const objectiveRevision = plan.objectiveRevision || computeObjectiveRevision(objective);

  // Persist new strategy, decision, plan update, compiled recovery operations, revision & audit atomically.
  const persisted = await transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, validWsId, WRITERS);

    const revokeArr = Array.from(revokeIds).filter((id) => UUID_RE.test(id));
    if (revokeArr.length > 0) {
      await tx.query(
        `update authorizations
         set revoked_at = $3::timestamptz
         where workspace_id = $1 and id = any($2::uuid[]) and revoked_at is null`,
        [validWsId, revokeArr, nowIso]
      );
    }

    const oldStratIds = recoveryPlan.invalidatedStrategyIds.filter((id) => UUID_RE.test(id));
    if (oldStratIds.length > 0) {
      await tx.query(
        `update strategies
         set verification = 'failed'
         where workspace_id = $1 and objective_id = $2 and id = any($3::uuid[]) and verification <> 'failed'`,
        [validWsId, objective.id, oldStratIds]
      );
    }

    const newStratRow = (
      await tx.query<{ id: string }>(
        `insert into strategies (
           workspace_id, objective_id, category, allocations, operations,
           estimated_settlement, estimated_cost_usdc, estimated_delivery_seconds,
           verification, verified_at
         ) values ($1, $2, $3, $4::jsonb, $5::jsonb, $6::numeric, $7::numeric, $8, 'passed', $9::timestamptz)
         returning id`,
        [
          validWsId,
          objective.id,
          dbCategory,
          JSON.stringify(selectedOption.allocations),
          JSON.stringify(selectedOption.operations),
          selectedOption.estimatedSettlement,
          selectedOption.estimatedCostUsdc,
          Math.max(0, Math.round(selectedOption.expectedDurationSeconds)),
          nowIso,
        ]
      )
    ).rows[0];
    const newDbStrategyId = newStratRow.id;

    const decisionAudit = await appendAuditInTx(tx, validWsId, {
      recordType: "recovery_decision",
      objectiveId: objective.id,
      payload: {
        planId: plan.id,
        revisionId: revId,
        fromRevision,
        toRevision: nextRevisionRowNum,
        trigger: input.trigger,
        reason: input.reason ?? null,
        newDecisionId,
        newStrategyId: newDbStrategyId,
        strategyRevision: selectedOption.strategyRevision,
        remainingShortfall: partition.remainingShortfall,
        recoveryBudgetRemaining: partition.recoveryBudgetRemaining,
        requiresNewAuthorization,
        invalidatedOperationIds: cleanup.cancelledOpIds,
        releasedAllocationIds: cleanup.releasedAllocationIds,
        revokedAuthorizationIds: revokeArr,
      },
    });

    const decisionStatus: DecisionStatus = "recovering";
    const tradeoffReason = `Recovery revision ${nextRevisionRowNum} (${recoveryPlan.recoveryMode}): ${selectedOption.label} targeting ${selectedOption.estimatedSettlement} base units of remaining ${partition.remainingShortfall} shortfall.`;

    const decisionPayload: FinancialDecisionRecord = {
      id: newDecisionId,
      workspaceId: validWsId,
      environment: plan.environment,
      objectiveId: objective.id,
      runId: null,
      objectiveRevision,
      worldRevisionHash: syncedSnapshot.revisionHash,
      policyVersion: policy.version,
      modelVersion: "deterministic-symbolic-recovery-v1",
      status: decisionStatus,
      interpretation,
      capabilities: [],
      evidencePortfolio: null,
      searchResult: {
        objectiveId: objective.id,
        worldRevisionHash: syncedSnapshot.revisionHash,
        policyVersion: policy.version,
        incrementalShortfall: partition.remainingShortfall,
        candidates: recoveryPlan.options,
        paretoSet: [selectedOption],
        prunedAlternatives: [],
        infeasibilityReasons: [],
        minimumFeasibilityChanges: [],
        searchStats: {
          expandedStates: recoveryPlan.options.length,
          maxStates: 64,
          prunedCount: 0,
          cyclePreventedCount: 0,
          optimalWithinSearchBound: true,
          globallyOptimal: false,
          limitReached: false,
        },
      },
      simulations: digitalTwinResult?.simulation ? [digitalTwinResult.simulation] : [],
      debateAndProof: {
        leadingStrategyId: selectedOption.strategyId,
        findings: [],
        challengerAlternativeStrategy: null,
        alternativeVerification: null,
        primaryVerification: verification,
        sameModelDisclosed: false,
        modelId: null,
        debateRounds: 1,
        auditRecordId: decisionAudit.id,
      },
      selectedStrategyId: selectedOption.strategyId,
      selectedTradeoffReason: tradeoffReason,
      recoveryPlan,
      regretEvaluation: null,
      revisitCount: nextRevisionNumber,
      executionEligible: true,
      auditRecordId: decisionAudit.id,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    await tx.query(
      `insert into financial_decisions (
         id, workspace_id, environment, objective_id, run_id, objective_revision, world_revision_hash,
         policy_version, model_version, status, selected_strategy_id, selected_tradeoff_reason,
         revisit_count, verification_passed, execution_eligible, audit_record_id, payload, created_at, updated_at
       ) values ($1, $2, $3, $4, null, $5, $6, $7, $8, $9, $10, $11, $12, true, true, $13, $14::jsonb, $15::timestamptz, $15::timestamptz)`,
      [
        newDecisionId,
        validWsId,
        plan.environment,
        objective.id,
        objectiveRevision,
        syncedSnapshot.revisionHash,
        policy.version,
        "deterministic-symbolic-recovery-v1",
        decisionStatus,
        newDbStrategyId,
        tradeoffReason,
        nextRevisionNumber,
        decisionAudit.id,
        JSON.stringify(decisionPayload),
        nowIso,
      ]
    );

    await tx.query(
      `update execution_plans
       set decision_id = $3,
           strategy_id = $4,
           strategy_revision = $5,
           world_revision_hash = $6,
           policy_version = $7,
           recovery_revision = $8,
           status = $9,
           remaining_shortfall = $10::numeric,
           confirmed_settled = $11::numeric,
           actual_fees_usdc = $12::numeric,
           recovery_budget_remaining_usdc = $13::numeric,
           pause_reason = null,
           payload = payload || $14::jsonb,
           updated_at = $15::timestamptz
       where workspace_id = $1 and id = $2`,
      [
        validWsId,
        plan.id,
        newDecisionId,
        newDbStrategyId,
        selectedOption.strategyRevision,
        syncedSnapshot.revisionHash,
        policy.version,
        nextRevisionNumber,
        newPlanStatus,
        partition.remainingShortfall,
        partition.confirmedSettled,
        partition.sunkFeesUsdc,
        partition.recoveryBudgetRemaining,
        JSON.stringify({
          lastRecoveryTrigger: input.trigger,
          lastRecoveryRevision: nextRevisionRowNum,
          requiresNewAuthorization,
          selectedStrategyPlanId: selectedOption.strategyId,
        }),
        nowIso,
      ]
    );

    for (const op of compiledOps) {
      await tx.query(
        `insert into execution_plan_operations (
           workspace_id, plan_id, execution_id, operation_key, sequence_order, kind,
           network, protocol, input_asset_id, output_asset_id, input_amount,
           expected_output_amount, min_output_amount, max_fee_usdc, depends_on_keys,
           preconditions, expected_effects, settlement_verification, wallet_id,
           authorization_id, allocation_id, status, expires_at, created_at, updated_at
         ) values (
           $1, $2, null, $3, $4, $5, $6, $7, $8, $9, $10::numeric,
           $11::numeric, $12::numeric, $13::numeric, $14::text[],
           $15::jsonb, $16::jsonb, $17::jsonb, $18,
           $19, null, $20, $21::timestamptz, $22::timestamptz, $22::timestamptz
         )`,
        [
          validWsId,
          plan.id,
          op.operationKey,
          op.sequenceOrder,
          op.kind,
          op.network,
          op.protocol,
          op.inputAssetId,
          op.outputAssetId,
          op.inputAmount,
          op.expectedOutputAmount,
          op.minOutputAmount,
          op.maxFeeUsdc,
          op.dependsOnKeys,
          JSON.stringify(op.preconditions),
          JSON.stringify(op.expectedEffects),
          JSON.stringify(op.settlementVerification),
          op.walletId,
          requiresNewAuthorization ? null : matchingExistingAuth?.id ?? null,
          newOpStatus,
          op.expiresAt,
          nowIso,
        ]
      );
    }

    const { rows: revRows } = await tx.query<Row>(
      `insert into execution_recovery_revisions (
         id, workspace_id, objective_id, plan_id, from_revision, to_revision, trigger,
         remaining_shortfall, recovered_allocation_actions, late_arrival_handled,
         status, decision_id, payload, created_at
       ) values ($1, $2, $3, $4, $5, $6, $7, $8::numeric, $9::jsonb, false, 'verified', $10, $11::jsonb, $12::timestamptz)
       returning id, workspace_id, objective_id, plan_id, from_revision, to_revision, trigger,
                 remaining_shortfall::text as remaining_shortfall,
                 recovered_allocation_actions, late_arrival_handled, status, decision_id, payload, created_at`,
      [
        revId,
        validWsId,
        objective.id,
        plan.id,
        fromRevision,
        nextRevisionRowNum,
        input.trigger,
        partition.remainingShortfall,
        JSON.stringify(cleanup.allocationActions),
        newDecisionId,
        JSON.stringify({
          reason: input.reason ?? null,
          recoveryMode: recoveryPlan.recoveryMode,
          requiresNewAuthorization,
          compiledOperationsCount: compiledOps.length,
          selectedStrategyPlanId: selectedOption.strategyId,
          selectedDbStrategyId: newDbStrategyId,
          partition,
        }),
        nowIso,
      ]
    );

    if (objective.status === "executing") {
      await tx.query(
        "update objectives set status = 'recovering', updated_at = $3::timestamptz where workspace_id = $1 and id = $2",
        [validWsId, objective.id, nowIso]
      );
    }

    await tx.query(
      `insert into agent_events (workspace_id, objective_id, stage, event_type, entity_type, entity_id, detail)
       values ($1, $2, 'recover', 'recovery_plan_verified', 'decision', $3, $4::jsonb)`,
      [
        validWsId,
        objective.id,
        newDecisionId,
        JSON.stringify({
          planId: plan.id,
          revisionId: revId,
          toRevision: nextRevisionRowNum,
          trigger: input.trigger,
          remainingShortfall: partition.remainingShortfall,
          requiresNewAuthorization,
        }),
      ]
    );

    return parseRecoveryRevisionRow(revRows[0]);
  });

  const summary = requiresNewAuthorization
    ? `Prepared verified recovery revision ${nextRevisionRowNum} (${selectedOption.label}) for remaining ${partition.remainingShortfall}; fresh scoped authorization required.`
    : `Prepared verified recovery revision ${nextRevisionRowNum} (${selectedOption.label}) for remaining ${partition.remainingShortfall}.`;

  return {
    revision: persisted,
    remainingShortfall: partition.remainingShortfall,
    recoveryBudgetRemaining: partition.recoveryBudgetRemaining,
    invalidatedOperationIds: cleanup.cancelledOpIds,
    releasedAllocationIds: cleanup.releasedAllocationIds,
    newDecisionId,
    newPlanStatus,
    abstained: false,
    requiresNewAuthorization,
    actionSummary: summary,
  };
}

/**
 * Reconciles delayed incoming capital (e.g. a late-arriving cross-chain bridge settlement) after recovery
 * was prepared: updates `confirmedSettled` and `remainingShortfall`, cancels unsubmitted recovery ops,
 * releases surplus unused allocations to prevent overfunding, and preserves all submitted tx/attempt history.
 */
export async function handleLateArrivalReconciliation(
  db: Database,
  userId: string,
  workspaceId: string,
  input: LateArrivalReconciliationInput
): Promise<LateArrivalReconciliationResult> {
  const validWsId = requireUuid(workspaceId, "workspace");
  const validPlanId = requireUuid(input.planId, "plan");
  const rawArrivedAmount = parseExactBaseUnits(input.arrivedAmount, "arrivedAmount", false);
  const txReference = input.txReference?.trim();
  if (!txReference) {
    throw new StoreError("invalid", "txReference is required for late arrival reconciliation.");
  }
  const sourceTransferId = input.sourceTransferId ? requireUuid(input.sourceTransferId, "sourceTransferId") : undefined;
  const nowIso = parseIsoOrNow(input.nowIso, "nowIso");
  const nowMs = Date.parse(nowIso);
  const arrivedAsset = resolveAssetIdentity(input.network, input.arrivedAssetId);

  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, validWsId, WRITERS);

    const planRow = (
      await tx.query<Row>(`${PLAN_SELECT_SQL} where workspace_id = $1 and id = $2 for update`, [validWsId, validPlanId])
    ).rows[0];
    if (!planRow) {
      throw new StoreError("not_found", "Execution plan not found in this workspace.");
    }
    const plan = parseExecutionPlanRow(planRow);
    if (plan.status === "cancelled") {
      throw new StoreError("conflict", "Cancelled execution plans cannot reconcile late arrivals.");
    }

    const objRow = (
      await tx.query<Row>(
        "select * from objectives where workspace_id = $1 and id = $2 for update",
        [validWsId, plan.objectiveId]
      )
    ).rows[0];
    if (!objRow) {
      throw new StoreError("not_found", "Objective not found for execution plan.");
    }
    const objective = toRecord<ObjectiveRecord>(objRow);
    const targetAsset = resolveAssetIdentity(objective.network, objective.assetId);

    const arrivedInTargetUnits = convertToTargetSettlementUnits(
      arrivedAsset.network,
      arrivedAsset.assetId,
      rawArrivedAmount,
      targetAsset
    );
    if (arrivedInTargetUnits === null) {
      throw new StoreError(
        "invalid",
        `Arrived asset ${arrivedAsset.key} cannot settle objective target asset ${targetAsset.key}.`
      );
    }

    // Idempotency guard: never credit the same txReference twice.
    const priorReconciled = Array.isArray(plan.payload?.reconciledLateArrivals)
      ? (plan.payload.reconciledLateArrivals as Array<{ txReference?: string }>)
      : [];
    if (priorReconciled.some((entry) => entry.txReference === txReference)) {
      const completed = toBi(plan.remainingShortfall) === ZERO_BI;
      return {
        remainingShortfall: plan.remainingShortfall,
        cancelledRecoveryOps: [],
        releasedAllocationIds: [],
        objectiveCompleted: completed,
        preventedOverfunding: true,
        detail: `Idempotent replay: late arrival ${txReference} was already reconciled on plan ${plan.id}.`,
      };
    }

    // Reconcile referenced cross-chain transfer or matching submitted/reconciliation_required op cleanly.
    if (sourceTransferId) {
      const trRow = (
        await tx.query<Row>(
          `select id, status, allocation_id, operation_id, execution_id
           from cross_chain_transfers
           where workspace_id = $1 and id = $2 and objective_id = $3
           for update`,
          [validWsId, sourceTransferId, objective.id]
        )
      ).rows[0];
      if (!trRow) {
        throw new StoreError("not_found", "Referenced sourceTransferId not found for this objective.");
      }
      const tr = toRecord<{
        id: string;
        status: CrossChainTransferRecord["status"];
        allocationId: string | null;
        operationId: string | null;
        executionId: string | null;
      }>(trRow);

      if (tr.status !== "settled") {
        await tx.query(
          `update cross_chain_transfers
           set status = 'settled',
               destination_tx_id = coalesce(destination_tx_id, $3),
               destination_confirmed_at = coalesce(destination_confirmed_at, $4::timestamptz),
               updated_at = $4::timestamptz
           where workspace_id = $1 and id = $2`,
          [validWsId, tr.id, txReference, nowIso]
        );
      }

      if (tr.allocationId) {
        await tx.query(
          `update capital_allocations
           set state = case when execution_id is not null then 'finalized' else 'released' end,
               updated_at = $3::timestamptz
           where workspace_id = $1 and id = $2 and state in ('reserved', 'committed', 'in_flight')`,
          [validWsId, tr.allocationId, nowIso]
        );
      }

      if (tr.operationId) {
        await tx.query(
          `update execution_plan_operations
           set status = 'confirmed',
               reconciliation_status = 'settlement_verified',
               tx_reference = coalesce(tx_reference, $3),
               actual_output_amount = coalesce(actual_output_amount, $4::numeric),
               confirmed_at = coalesce(confirmed_at, $5::timestamptz),
               updated_at = $5::timestamptz
           where workspace_id = $1 and id = $2
             and status in ('submitting', 'submitted', 'confirming', 'reconciliation_required')`,
          [validWsId, tr.operationId, txReference, arrivedInTargetUnits, nowIso]
        );
      }
    }

    await tx.query(
      `update execution_plan_operations
       set status = 'confirmed',
           reconciliation_status = 'settlement_verified',
           actual_output_amount = coalesce(actual_output_amount, $3::numeric),
           confirmed_at = coalesce(confirmed_at, $4::timestamptz),
           updated_at = $4::timestamptz
       where workspace_id = $1 and plan_id = $2 and tx_reference = $5
         and status in ('submitting', 'submitted', 'confirming', 'reconciliation_required')`,
      [validWsId, plan.id, arrivedInTargetUnits, nowIso, txReference]
    );

    // Recalculate confirmedSettled and remainingShortfall using exact BigInt arithmetic.
    const priorShortfall = plan.remainingShortfall;
    const newConfirmedSettled = exactAdd(plan.confirmedSettled, arrivedInTargetUnits);
    const newRemainingShortfall = exactSubFloorZero(objective.targetAmount, newConfirmedSettled);
    const objectiveCompleted = toBi(newRemainingShortfall) === ZERO_BI;

    // Cancel unsubmitted recovery operations & release surplus unused allocations without touching submitted txs.
    const cleanup = await cancelUnsubmittedAndReleaseInTx(tx, validWsId, plan, nowIso);

    // Revoke active authorizations invalidated by objective completion or shrunken remaining shortfall.
    const authRows = (
      await tx.query<Row>(
        `select id, plan_id, max_amount_usdc::text as max_amount_usdc, expires_at, revoked_at
         from authorizations
         where workspace_id = $1 and objective_id = $2 and revoked_at is null`,
        [validWsId, objective.id]
      )
    ).rows.map((r) =>
      toRecord<{ id: string; planId: string | null; maxAmountUsdc: BaseUnits; expiresAt: IsoTimestamp; revokedAt: IsoTimestamp | null }>(r)
    );

    const revokedAuthIds: string[] = [];
    for (const auth of authRows) {
      if (Date.parse(auth.expiresAt) <= nowMs) continue;
      const oversizedForRemaining = toBi(String(auth.maxAmountUsdc)) > toBi(newRemainingShortfall);
      if (objectiveCompleted || ((auth.planId === plan.id || auth.planId === null) && (cleanup.cancelledOpIds.length > 0 || oversizedForRemaining))) {
        revokedAuthIds.push(auth.id);
        cleanup.allocationActions.push({
          action: "revoke_authorization",
          authorizationId: auth.id,
          reason: objectiveCompleted ? "late_arrival_completed_objective" : "late_arrival_reduced_shortfall",
        });
      }
    }

    if (revokedAuthIds.length > 0) {
      await tx.query(
        `update authorizations
         set revoked_at = $3::timestamptz
         where workspace_id = $1 and id = any($2::uuid[]) and revoked_at is null`,
        [validWsId, revokedAuthIds, nowIso]
      );
    }

    const preventedOverfunding =
      cleanup.cancelledOpIds.length > 0 ||
      cleanup.releasedAllocationIds.length > 0 ||
      revokedAuthIds.length > 0 ||
      (objectiveCompleted && toBi(priorShortfall) > ZERO_BI);

    const remainingLiveOps = cleanup.allPlanOps.some((op) => LIVE_SUBMITTED_OP_STATUSES.has(op.status));
    const nextPlanStatus: ExecutionPlanStatus = objectiveCompleted
      ? remainingLiveOps
        ? "recovering"
        : "completed"
      : "abstained";

    const nextHistory = [
      ...priorReconciled,
      {
        txReference,
        sourceTransferId: sourceTransferId ?? null,
        arrivedAmount: rawArrivedAmount,
        arrivedAssetId: arrivedAsset.assetId,
        network: arrivedAsset.network,
        arrivedInTargetUnits,
        reconciledAt: nowIso,
      },
    ];

    await tx.query(
      `update execution_plans
       set status = $3,
           confirmed_settled = $4::numeric,
           remaining_shortfall = $5::numeric,
           completed_at = case when $3 = 'completed' then coalesce(completed_at, $6::timestamptz) else completed_at end,
           payload = payload || $7::jsonb,
           updated_at = $6::timestamptz
       where workspace_id = $1 and id = $2`,
      [
        validWsId,
        plan.id,
        nextPlanStatus,
        newConfirmedSettled,
        newRemainingShortfall,
        nowIso,
        JSON.stringify({
          reconciledLateArrivals: nextHistory,
          lastLateArrivalTxReference: txReference,
        }),
      ]
    );

    if (objectiveCompleted && !["completed", "failed", "cancelled"].includes(objective.status)) {
      await tx.query(
        "update objectives set status = 'completed', updated_at = $3::timestamptz where workspace_id = $1 and id = $2",
        [validWsId, objective.id, nowIso]
      );
    }

    const maxRevRow = (
      await tx.query<{ max_rev: number | string }>(
        "select coalesce(max(to_revision), 0) as max_rev from execution_recovery_revisions where plan_id = $1",
        [plan.id]
      )
    ).rows[0];
    const fromRevision = Math.max(plan.recoveryRevision, Number(maxRevRow?.max_rev ?? 0));
    const toRevision = fromRevision + 1;
    const revId = randomUUID();

    await tx.query(
      `insert into execution_recovery_revisions (
         id, workspace_id, objective_id, plan_id, from_revision, to_revision, trigger,
         remaining_shortfall, recovered_allocation_actions, late_arrival_handled,
         status, decision_id, payload, created_at
       ) values ($1, $2, $3, $4, $5, $6, 'new_incoming_capital', $7::numeric, $8::jsonb, true, $9, null, $10::jsonb, $11::timestamptz)`,
      [
        revId,
        validWsId,
        objective.id,
        plan.id,
        fromRevision,
        toRevision,
        newRemainingShortfall,
        JSON.stringify(cleanup.allocationActions),
        objectiveCompleted ? "verified" : "superseded",
        JSON.stringify({
          txReference,
          sourceTransferId: sourceTransferId ?? null,
          arrivedAmount: rawArrivedAmount,
          arrivedInTargetUnits,
          previousShortfall: priorShortfall,
          newConfirmedSettled,
          newRemainingShortfall,
          preventedOverfunding,
        }),
        nowIso,
      ]
    );

    await appendAuditInTx(tx, validWsId, {
      recordType: objectiveCompleted ? "final_settlement" : "recovery_decision",
      objectiveId: objective.id,
      payload: {
        planId: plan.id,
        revisionId: revId,
        txReference,
        sourceTransferId: sourceTransferId ?? null,
        arrivedAmount: rawArrivedAmount,
        arrivedInTargetUnits,
        confirmedSettled: newConfirmedSettled,
        remainingShortfall: newRemainingShortfall,
        cancelledRecoveryOps: cleanup.cancelledOpIds,
        releasedAllocationIds: cleanup.releasedAllocationIds,
        revokedAuthorizationIds: revokedAuthIds,
        objectiveCompleted,
        preventedOverfunding,
      },
    });

    await tx.query(
      `insert into agent_events (workspace_id, objective_id, stage, event_type, entity_type, entity_id, detail)
       values ($1, $2, 'recover', 'late_arrival_reconciled', 'objective', $2, $3::jsonb)`,
      [
        validWsId,
        objective.id,
        JSON.stringify({
          planId: plan.id,
          revisionId: revId,
          txReference,
          arrivedInTargetUnits,
          remainingShortfall: newRemainingShortfall,
          cancelledRecoveryOps: cleanup.cancelledOpIds,
          releasedAllocationIds: cleanup.releasedAllocationIds,
          objectiveCompleted,
          preventedOverfunding,
        }),
      ]
    );

    const detail = objectiveCompleted
      ? `Reconciled late arrival ${txReference} (${arrivedInTargetUnits} target units); confirmedSettled=${newConfirmedSettled}, remainingShortfall=0, cancelled ${cleanup.cancelledOpIds.length} unsubmitted recovery op(s) and released ${cleanup.releasedAllocationIds.length} unused allocation(s) while preserving submitted tx history.`
      : `Reconciled partial late arrival ${txReference} (${arrivedInTargetUnits} target units); remainingShortfall reduced from ${priorShortfall} to ${newRemainingShortfall}, cancelled ${cleanup.cancelledOpIds.length} oversized recovery op(s) and released ${cleanup.releasedAllocationIds.length} surplus allocation(s).`;

    return {
      remainingShortfall: newRemainingShortfall,
      cancelledRecoveryOps: cleanup.cancelledOpIds,
      releasedAllocationIds: cleanup.releasedAllocationIds,
      objectiveCompleted,
      preventedOverfunding,
      detail,
    };
  });
}
