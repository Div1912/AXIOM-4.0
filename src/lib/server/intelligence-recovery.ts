import "server-only";
import {
  ALL_MEMBERS,
  type Database,
  requireRole,
  StoreError,
  toRecord,
  transaction,
  type Tx,
} from "@/lib/server/db";
import {
  exactAdd,
  exactSubFloorZero,
  nullableSubFloorZero,
  rescaleDecimalsFloor,
  resolveAssetIdentity,
} from "@/lib/server/world-model-math";
import type {
  BaseUnits,
  CrossChainTransferRecord,
  ExecutionOperationKind,
  ExecutionOperationRecord,
  ExecutionRecord,
  FinancialObservationRecord,
  FinancialPolicyRecord,
  IsoTimestamp,
  NetworkId,
  ObjectiveRecord,
  ObligationRecord,
  StrategyRecord,
} from "@/types/finance";
import type {
  CandidateStrategyPlan,
  IndependentVerificationResult,
  ObjectiveInterpretation,
  RecoveryPlan,
  RecoveryStateReconstruction,
  StrategySearchResult,
} from "@/types/intelligence";
import type { AssetIdentity, UnifiedFinancialWorldSnapshot } from "@/types/world-model";
import type { AllowedExecutionNetwork, AllowedFinancialOperation } from "@/types/onboarding";

const ZERO: BaseUnits = "0";
const ZERO_BI = BigInt(0);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ACTIVE_CROSS_CHAIN_STATUSES = new Set<CrossChainTransferRecord["status"]>([
  "source_submitted",
  "source_confirmed",
  "in_flight",
  "destination_confirmed",
  "reconciliation_required",
]);

const UNKNOWN_OUTCOME_TRANSFER_STATUSES = new Set<CrossChainTransferRecord["status"]>([
  "source_submitted",
  "reconciliation_required",
]);

const IN_FLIGHT_TRANSFER_STATUSES = new Set<CrossChainTransferRecord["status"]>([
  "source_confirmed",
  "in_flight",
  "destination_confirmed",
]);

export type RecoveryTrigger =
  | "quote_expiration"
  | "liquidity_deterioration"
  | "increased_fees"
  | "bridge_delay"
  | "failed_tx"
  | "unknown_tx_outcome"
  | "partial_settlement"
  | "evidence_revocation"
  | "provider_unavailability"
  | "policy_changes"
  | "reduced_remaining_deadline"
  | "new_incoming_capital";

export interface RecoveryPlannerDeps {
  plannerFn?: (input: {
    snapshot: UnifiedFinancialWorldSnapshot;
    interpretation: ObjectiveInterpretation;
  }) => StrategySearchResult | Promise<StrategySearchResult>;
  verifierFn?: (input: {
    strategy: CandidateStrategyPlan;
    snapshot: UnifiedFinancialWorldSnapshot;
    interpretation: ObjectiveInterpretation;
    nowIso?: string;
  }) => IndependentVerificationResult | Promise<IndependentVerificationResult>;
}

interface DbAllocationRow {
  id: string;
  walletId: string;
  walletRole: "settlement" | "funding" | "read_only";
  network: NetworkId;
  assetId: string;
  amount: BaseUnits;
  state: "reserved" | "committed" | "in_flight" | "finalized";
  obligationId: string | null;
  objectiveId: string | null;
  executionId: string | null;
  createdAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
}

interface DbAuthorizationRow {
  id: string;
  policyId: string;
  objectiveId: string;
  strategyId: string;
  approvedOperations: ExecutionOperationKind[];
  maxAmountUsdc: BaseUnits;
  authorizedBy: string;
  reference: string;
  expiresAt: IsoTimestamp;
  revokedAt: IsoTimestamp | null;
  createdAt: IsoTimestamp;
}

interface DbX402Row {
  id: string;
  network: string;
  asset: string;
  amount: BaseUnits;
  status: string;
}

interface DbEvidenceStatusRow {
  id: string;
  providerId: string;
  verificationStatus: string;
  expiresAt: IsoTimestamp | null;
  invalidatedAt: IsoTimestamp | null;
  revokedAt: IsoTimestamp | null;
}

interface DbStrategyDependencyRow {
  strategyId: string;
  evidenceId: string;
}

interface RecoveryDbContext {
  executions: ExecutionRecord[];
  operations: ExecutionOperationRecord[];
  transfers: CrossChainTransferRecord[];
  allocations: DbAllocationRow[];
  authorizations: DbAuthorizationRow[];
  observations: FinancialObservationRecord[];
  obligations: ObligationRecord[];
  uncertainX402: DbX402Row[];
  strategies: StrategyRecord[];
  evidenceStatuses: DbEvidenceStatusRow[];
  strategyEvidenceDeps: DbStrategyDependencyRow[];
}

function toBi(units: BaseUnits): bigint {
  return BigInt(exactAdd(units, ZERO));
}

function maxUnits(a: BaseUnits, b: BaseUnits): BaseUnits {
  return toBi(a) >= toBi(b) ? exactAdd(a, ZERO) : exactAdd(b, ZERO);
}

function minUnits(a: BaseUnits, b: BaseUnits): BaseUnits {
  return toBi(a) <= toBi(b) ? exactAdd(a, ZERO) : exactAdd(b, ZERO);
}

function parseIsoMs(iso: string, label: string): number {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) {
    throw new StoreError("invalid", `Invalid ${label} timestamp.`);
  }
  return ms;
}

function isUuid(value: string): boolean {
  return UUID_RE.test(value.trim());
}

function normalizeNetworkFamily(network: NetworkId): AllowedExecutionNetwork {
  return network.startsWith("hedera-") ? "hedera" : "unichain";
}

function safeResolveAsset(network: NetworkId, assetId: string): AssetIdentity | null {
  try {
    return resolveAssetIdentity(network, assetId);
  } catch {
    return null;
  }
}

function convertToSettlementOrUsdcUnits(
  network: NetworkId,
  assetId: string,
  amount: BaseUnits,
  targetAsset: AssetIdentity
): BaseUnits | null {
  const cleanId = assetId.startsWith("0x") ? assetId.toLowerCase() : assetId.trim();
  if (network === targetAsset.network && cleanId === targetAsset.assetId) {
    return exactAdd(amount, ZERO);
  }
  const resolved = safeResolveAsset(network, cleanId);
  if (!resolved) return null;
  if (
    targetAsset.symbol === "USDC" &&
    (resolved.symbol === "USDC" || resolved.symbol === "USDT0")
  ) {
    return rescaleDecimalsFloor(amount, resolved.decimals, targetAsset.decimals);
  }
  return null;
}

function convertToUsdcBaseUnits(network: NetworkId | null, assetId: string | null, amount: BaseUnits): BaseUnits | null {
  if (!network || !assetId) return null;
  const resolved = safeResolveAsset(network, assetId);
  if (!resolved) return null;
  if (resolved.symbol !== "USDC" && resolved.symbol !== "USDT0") return null;
  return rescaleDecimalsFloor(amount, resolved.decimals, 6);
}

function resolveTransferSettlementUnits(
  tr: CrossChainTransferRecord,
  settlementAsset: AssetIdentity
): BaseUnits | null {
  const destUnits = convertToSettlementOrUsdcUnits(
    tr.destinationNetwork,
    tr.destinationToken,
    tr.minAmountOut,
    settlementAsset
  );
  if (destUnits !== null) return destUnits;
  return convertToSettlementOrUsdcUnits(
    tr.sourceNetwork,
    tr.sourceToken,
    tr.amountIn,
    settlementAsset
  );
}

function resolveTransferEtaMs(tr: CrossChainTransferRecord, fallbackNowMs: number): number {
  for (const src of [tr.quotePayload, tr.recoveryContext]) {
    const rawEta = src?.etaIso ?? src?.estimatedArrivalAt;
    if (typeof rawEta === "string" && Number.isFinite(Date.parse(rawEta))) {
      return Date.parse(rawEta);
    }
  }
  const rawSeconds = tr.quotePayload?.estimatedSettlementSeconds;
  const estSeconds =
    typeof rawSeconds === "number" && Number.isFinite(rawSeconds) && rawSeconds >= 0
      ? rawSeconds
      : tr.status === "destination_confirmed"
        ? 15
        : 240;
  const anchorIso = tr.sourceConfirmedAt ?? tr.createdAt;
  const anchorMs = Number.isFinite(Date.parse(anchorIso)) ? Date.parse(anchorIso) : fallbackNowMs;
  return anchorMs + Math.round(estSeconds * 1000);
}

function transferIsTimedOutOrUncertain(
  tr: CrossChainTransferRecord,
  nowMs: number,
  normalizedTriggers: Set<string>
): boolean {
  if (UNKNOWN_OUTCOME_TRANSFER_STATUSES.has(tr.status)) return true;
  if (!IN_FLIGHT_TRANSFER_STATUSES.has(tr.status)) return false;
  if (tr.recoveryContext?.timedOut === true || tr.recoveryContext?.uncertain === true) {
    return true;
  }
  if (
    normalizedTriggers.has("unknown_tx_outcome") ||
    normalizedTriggers.has("tx_timeout") ||
    normalizedTriggers.has("reconciliation_required")
  ) {
    return true;
  }
  return nowMs > resolveTransferEtaMs(tr, nowMs);
}

function normalizeTriggerName(raw: string): string {
  const clean = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  switch (clean) {
    case "quote_expired":
    case "quote_expiration":
      return "quote_expiration";
    case "liquidity_deterioration":
    case "insufficient_liquidity":
      return "liquidity_deterioration";
    case "increased_fees":
    case "fee_increase":
    case "higher_fees":
      return "increased_fees";
    case "bridge_delay":
    case "delayed_settlement":
      return "bridge_delay";
    case "failed_tx":
    case "execution_failed":
    case "tx_failed":
      return "failed_tx";
    case "unknown_tx_outcome":
    case "tx_timeout":
    case "uncertain_tx":
    case "reconciliation_required":
      return "unknown_tx_outcome";
    case "partial_settlement":
      return "partial_settlement";
    case "evidence_revocation":
    case "evidence_expired":
    case "provider_revoked":
      return "evidence_revocation";
    case "provider_unavailability":
    case "network_unavailable":
    case "provider_unavailable":
      return "provider_unavailability";
    case "policy_changes":
    case "policy_changed":
    case "policy_update":
      return "policy_changes";
    case "reduced_remaining_deadline":
    case "deadline_tightened":
    case "deadline_pressure":
      return "reduced_remaining_deadline";
    case "new_incoming_capital":
    case "late_arriving_capital":
    case "late_arrival":
      return "new_incoming_capital";
    default:
      return clean;
  }
}

async function queryRecoveryDbContext(
  tx: Tx,
  workspaceId: string,
  objectiveId: string
): Promise<RecoveryDbContext> {
  const [
    execRes,
    opRes,
    trRes,
    allocRes,
    authRes,
    obsRes,
    obRes,
    x402Res,
    stratRes,
    evRes,
    stratEvRes,
    evDepRes,
  ] = await Promise.all([
    tx.query<Record<string, unknown>>(
      `select id, workspace_id, objective_id, strategy_id, authorization_id, status,
              idempotency_key, started_at, finished_at, created_at, updated_at
       from executions
       where workspace_id = $1 and objective_id = $2
       order by created_at asc, id asc`,
      [workspaceId, objectiveId]
    ),
    tx.query<Record<string, unknown>>(
      `select eo.id, eo.workspace_id, eo.execution_id, eo.wallet_id, eo.network, eo.sequence,
              eo.kind, eo.asset_id, eo.amount::text as amount, eo.fee_asset_id,
              eo.fee_amount::text as fee_amount, eo.idempotency_key, eo.transaction_id,
              eo.status, eo.submitted_at, eo.confirmed_at, eo.created_at, eo.updated_at
       from execution_operations eo
       join executions e on e.workspace_id = eo.workspace_id and e.id = eo.execution_id
       where eo.workspace_id = $1 and e.objective_id = $2
       order by eo.sequence asc, eo.created_at asc, eo.id asc`,
      [workspaceId, objectiveId]
    ),
    tx.query<Record<string, unknown>>(
      `select id, workspace_id, objective_id, execution_id, operation_id, allocation_id,
              protocol, source_network, destination_network, source_token, destination_token,
              amount_in::text as amount_in, min_amount_out::text as min_amount_out,
              native_fee_wei::text as native_fee_wei, lz_guid, source_tx_hash,
              destination_tx_id, status, quote_payload, recovery_context,
              source_confirmed_at, destination_confirmed_at, created_at, updated_at
       from cross_chain_transfers
       where workspace_id = $1 and objective_id = $2
       order by created_at asc, id asc`,
      [workspaceId, objectiveId]
    ),
    tx.query<Record<string, unknown>>(
      `select ca.id, ca.wallet_id, w.role as wallet_role, ca.network, ca.asset_id,
              ca.amount::text as amount, ca.state, ca.obligation_id, ca.objective_id,
              ca.execution_id, ca.created_at, ca.updated_at
       from capital_allocations ca
       join wallets w on w.workspace_id = ca.workspace_id and w.id = ca.wallet_id
       where ca.workspace_id = $1
         and ca.state in ('reserved', 'committed', 'in_flight', 'finalized')
       order by ca.created_at asc, ca.id asc`,
      [workspaceId]
    ),
    tx.query<Record<string, unknown>>(
      `select id, policy_id, objective_id, strategy_id, approved_operations,
              max_amount_usdc::text as max_amount_usdc, authorized_by, reference,
              expires_at, revoked_at, created_at
       from authorizations
       where workspace_id = $1 and objective_id = $2
       order by created_at asc, id asc`,
      [workspaceId, objectiveId]
    ),
    tx.query<Record<string, unknown>>(
      `select fo.id, fo.workspace_id, fo.kind, fo.execution_id, fo.provider_id,
              fo.network, fo.asset_id, fo.estimated_amount::text as estimated_amount,
              fo.observed_amount::text as observed_amount, fo.estimated_seconds,
              fo.observed_seconds, fo.detail, fo.source, fo.verification, fo.observed_at,
              fo.created_at
       from financial_observations fo
       join executions e on e.workspace_id = fo.workspace_id and e.id = fo.execution_id
       where fo.workspace_id = $1 and e.objective_id = $2
       order by fo.observed_at asc, fo.id asc`,
      [workspaceId, objectiveId]
    ),
    tx.query<Record<string, unknown>>(
      `select id, workspace_id, network, name, asset_id, amount::text as amount,
              destination_account_id, deadline, status, objective_id, created_at, updated_at
       from obligations
       where workspace_id = $1 and status = 'active'
       order by deadline asc, id asc`,
      [workspaceId]
    ),
    tx.query<Record<string, unknown>>(
      `select id, network, asset, amount::text as amount, status
       from x402_payments
       where workspace_id = $1
         and (objective_id = $2 or objective_id is null)
         and status in ('settling', 'uncertain')`,
      [workspaceId, objectiveId]
    ),
    tx.query<Record<string, unknown>>(
      `select id, workspace_id, objective_id, category, allocations, operations,
              estimated_settlement::text as estimated_settlement,
              estimated_cost_usdc::text as estimated_cost_usdc,
              estimated_delivery_seconds, verification, verified_at, created_at
       from strategies
       where workspace_id = $1 and objective_id = $2
       order by created_at asc, id asc`,
      [workspaceId, objectiveId]
    ),
    tx.query<Record<string, unknown>>(
      `select e.id, e.provider_id, e.verification_status, e.expires_at,
              e.invalidated_at, p.revoked_at
       from evidence_records e
       join evidence_providers p on p.workspace_id = e.workspace_id and p.id = e.provider_id
       where e.workspace_id = $1`,
      [workspaceId]
    ),
    tx.query<Record<string, unknown>>(
      `select se.strategy_id, se.evidence_id
       from strategy_evidence se
       join strategies s on s.workspace_id = se.workspace_id and s.id = se.strategy_id
       where se.workspace_id = $1 and s.objective_id = $2`,
      [workspaceId, objectiveId]
    ),
    tx.query<Record<string, unknown>>(
      `select ed.dependent_id as strategy_id, ed.evidence_id
       from evidence_dependencies ed
       join strategies s on s.workspace_id = ed.workspace_id and s.id = ed.dependent_id
       where ed.workspace_id = $1 and ed.dependent_type = 'strategy' and s.objective_id = $2`,
      [workspaceId, objectiveId]
    ),
  ]);

  const seenDeps = new Set<string>();
  const strategyEvidenceDeps: DbStrategyDependencyRow[] = [];
  for (const row of [...stratEvRes.rows, ...evDepRes.rows]) {
    const rec = toRecord<DbStrategyDependencyRow>(row);
    const key = `${rec.strategyId}::${rec.evidenceId}`;
    if (!seenDeps.has(key)) {
      seenDeps.add(key);
      strategyEvidenceDeps.push(rec);
    }
  }

  return {
    executions: execRes.rows.map((r) => toRecord<ExecutionRecord>(r)),
    operations: opRes.rows.map((r) => toRecord<ExecutionOperationRecord>(r)),
    transfers: trRes.rows.map((r) => toRecord<CrossChainTransferRecord>(r)),
    allocations: allocRes.rows.map((r) => toRecord<DbAllocationRow>(r)),
    authorizations: authRes.rows.map((r) => toRecord<DbAuthorizationRow>(r)),
    observations: obsRes.rows.map((r) => toRecord<FinancialObservationRecord>(r)),
    obligations: obRes.rows.map((r) => toRecord<ObligationRecord>(r)),
    uncertainX402: x402Res.rows.map((r) => toRecord<DbX402Row>(r)),
    strategies: stratRes.rows.map((r) => toRecord<StrategyRecord>(r)),
    evidenceStatuses: evRes.rows.map((r) => toRecord<DbEvidenceStatusRow>(r)),
    strategyEvidenceDeps,
  };
}

function emptyDbContext(): RecoveryDbContext {
  return {
    executions: [],
    operations: [],
    transfers: [],
    allocations: [],
    authorizations: [],
    observations: [],
    obligations: [],
    uncertainX402: [],
    strategies: [],
    evidenceStatuses: [],
    strategyEvidenceDeps: [],
  };
}

function buildReconstructionFromContext(
  objective: ObjectiveRecord,
  snapshot: UnifiedFinancialWorldSnapshot,
  dbCtx: RecoveryDbContext,
  nowIso: string,
  callerTriggers: string[]
): {
  reconstruction: RecoveryStateReconstruction;
  effectiveSpendable: BaseUnits | null;
  pendingUnsubmittedCount: number;
} {
  const nowMs = parseIsoMs(nowIso, "nowIso");
  const deadlineMs = parseIsoMs(objective.deadline, "objective.deadline");
  const settlementAsset = snapshot.state.settlementAsset;
  const normalizedCallerTriggers = new Set(callerTriggers.map(normalizeTriggerName));

  // 1. Verified settlement balance: never coerce unverified/missing balances to 0.
  const settlementLedgers = snapshot.state.ledgers.filter(
    (l) => l.walletRole === "settlement" && l.asset.key === settlementAsset.key
  );
  const hasUnverifiedSettlementLedger = settlementLedgers.some(
    (l) => l.observedTotal === null || !l.meta.verified || l.meta.freshness === "missing"
  );
  const hasBlockingMissingSettlement = snapshot.state.inconsistencies.some(
    (inc) =>
      inc.severity === "blocking" &&
      (inc.code === "missing_wallet_observation" || inc.code === "conflicting_observations") &&
      (inc.subject === settlementAsset.key ||
        settlementLedgers.some((l) => inc.subject.includes(l.walletId) || inc.subject.includes(l.walletAddress)))
  );

  let verifiedSettlementBalance: BaseUnits | null = snapshot.state.settlementTotals.observedBalance;
  if (
    verifiedSettlementBalance === null ||
    snapshot.state.settlementTotals.epistemic === "unknown" ||
    hasUnverifiedSettlementLedger ||
    hasBlockingMissingSettlement
  ) {
    verifiedSettlementBalance = null;
  } else {
    verifiedSettlementBalance = exactAdd(verifiedSettlementBalance, ZERO);
  }

  // Determine observation anchor timestamp so finalized tranches already reflected in observedBalance are never double-counted.
  const ledgerObservedMs = settlementLedgers
    .map((l) => (l.meta.observedAt ? Date.parse(l.meta.observedAt) : NaN))
    .filter((ms) => Number.isFinite(ms));
  const observationAnchorMs =
    ledgerObservedMs.length > 0
      ? Math.max(...ledgerObservedMs)
      : parseIsoMs(snapshot.state.capturedAt, "snapshot.state.capturedAt");

  // 2. Reserved and committed capital (merge snapshot + DB settlement allocations without double-counting).
  let dbReserved = ZERO;
  let dbCommitted = ZERO;
  const dbReservedCommittedByOb = new Map<string, BaseUnits>();

  for (const alloc of dbCtx.allocations) {
    if (
      alloc.walletRole !== "settlement" ||
      alloc.network !== settlementAsset.network ||
      alloc.assetId !== settlementAsset.assetId
    ) {
      continue;
    }
    if (alloc.state === "reserved") {
      dbReserved = exactAdd(dbReserved, alloc.amount);
    } else if (alloc.state === "committed") {
      dbCommitted = exactAdd(dbCommitted, alloc.amount);
    }
    if ((alloc.state === "reserved" || alloc.state === "committed") && alloc.obligationId) {
      dbReservedCommittedByOb.set(
        alloc.obligationId,
        exactAdd(dbReservedCommittedByOb.get(alloc.obligationId) ?? ZERO, alloc.amount)
      );
    }
  }

  const reservedCapital = maxUnits(snapshot.state.settlementTotals.reservedCapital, dbReserved);
  const committedCapital = maxUnits(snapshot.state.settlementTotals.committedCapital, dbCommitted);

  // 3. Active obligations (merge snapshot + DB obligations) and unreserved within-horizon deduction.
  const obligationMap = new Map<string, ObligationRecord>();
  for (const ob of snapshot.state.obligations) obligationMap.set(ob.id, ob);
  for (const ob of dbCtx.obligations) obligationMap.set(ob.id, ob);

  let remainingObligationsUsdc = ZERO;
  let unreservedWithinHorizonObligations = ZERO;

  for (const ob of obligationMap.values()) {
    if (ob.status !== "active") continue;
    const obUnits = convertToSettlementOrUsdcUnits(ob.network, ob.assetId, ob.amount, settlementAsset);
    if (obUnits === null) continue;
    remainingObligationsUsdc = exactAdd(remainingObligationsUsdc, obUnits);
    const obDeadlineMs = Date.parse(ob.deadline);
    if (!Number.isFinite(obDeadlineMs) || obDeadlineMs <= deadlineMs) {
      const backed = dbReservedCommittedByOb.get(ob.id) ?? ZERO;
      unreservedWithinHorizonObligations = exactAdd(
        unreservedWithinHorizonObligations,
        exactSubFloorZero(obUnits, backed)
      );
    }
  }

  // 4. In-flight capital excluded & tx outcome counters (strictly deduplicated across transfers, ops, allocations).
  const objectiveExecutionIds = new Set(dbCtx.executions.map((e) => e.id));
  const execById = new Map(dbCtx.executions.map((e) => [e.id, e]));
  const opsById = new Map(dbCtx.operations.map((o) => [o.id, o]));
  const opsByExecId = new Map<string, ExecutionOperationRecord[]>();
  for (const op of dbCtx.operations) {
    const arr = opsByExecId.get(op.executionId) ?? [];
    arr.push(op);
    opsByExecId.set(op.executionId, arr);
  }

  let dbInFlight = ZERO;
  let outstandingTxCount = 0;
  let unknownOutcomeTxCount = 0;
  let pendingUnsubmittedCount = 0;

  const countedOpIds = new Set<string>();
  const countedAllocIds = new Set<string>();
  const countedInFlightExecIds = new Set<string>();

  for (const tr of dbCtx.transfers) {
    if (tr.status === "queued") {
      outstandingTxCount += 1;
      pendingUnsubmittedCount += 1;
      continue;
    }
    if (!ACTIVE_CROSS_CHAIN_STATUSES.has(tr.status)) continue;

    outstandingTxCount += 1;
    if (transferIsTimedOutOrUncertain(tr, nowMs, normalizedCallerTriggers)) {
      unknownOutcomeTxCount += 1;
    }

    if (tr.operationId) countedOpIds.add(tr.operationId);
    if (tr.allocationId) countedAllocIds.add(tr.allocationId);
    if (tr.executionId) {
      countedInFlightExecIds.add(tr.executionId);
      const execOps = opsByExecId.get(tr.executionId) ?? [];
      for (const eo of execOps) {
        if (eo.kind === "cross-chain-transfer" && eo.status === "submitted") {
          countedOpIds.add(eo.id);
        }
      }
    }

    const trUnits = resolveTransferSettlementUnits(tr, settlementAsset);
    if (trUnits !== null) {
      dbInFlight = exactAdd(dbInFlight, trUnits);
    }
  }

  for (const op of dbCtx.operations) {
    if (op.status === "pending") {
      outstandingTxCount += 1;
      pendingUnsubmittedCount += 1;
      continue;
    }
    if (op.status !== "submitted") continue;
    if (countedOpIds.has(op.id)) continue;

    outstandingTxCount += 1;
    unknownOutcomeTxCount += 1;
    countedInFlightExecIds.add(op.executionId);

    const opUnits = convertToSettlementOrUsdcUnits(op.network, op.assetId, op.amount, settlementAsset);
    if (opUnits !== null) {
      dbInFlight = exactAdd(dbInFlight, opUnits);
    }
  }

  for (const alloc of dbCtx.allocations) {
    if (alloc.state !== "in_flight") continue;
    const belongsToObjective =
      alloc.objectiveId === objective.id ||
      (alloc.executionId !== null && objectiveExecutionIds.has(alloc.executionId));
    if (!belongsToObjective) continue;
    if (countedAllocIds.has(alloc.id)) continue;
    if (alloc.executionId !== null && countedInFlightExecIds.has(alloc.executionId)) continue;

    const allocUnits = convertToSettlementOrUsdcUnits(
      alloc.network,
      alloc.assetId,
      alloc.amount,
      settlementAsset
    );
    if (allocUnits !== null) {
      dbInFlight = exactAdd(dbInFlight, allocUnits);
    }
  }

  for (const pay of dbCtx.uncertainX402) {
    outstandingTxCount += 1;
    if (pay.status === "uncertain") unknownOutcomeTxCount += 1;
    const payUnits = convertToSettlementOrUsdcUnits(
      pay.network as NetworkId,
      pay.asset,
      pay.amount,
      settlementAsset
    );
    if (payUnits !== null) {
      dbInFlight = exactAdd(dbInFlight, payUnits);
    }
  }

  for (const exec of dbCtx.executions) {
    if ((exec.status === "executing" || exec.status === "recovering") && !opsByExecId.has(exec.id)) {
      const hasTransfer = dbCtx.transfers.some((t) => t.executionId === exec.id);
      if (!hasTransfer) {
        outstandingTxCount += 1;
        unknownOutcomeTxCount += 1;
      }
    }
  }

  if (dbCtx.executions.length === 0 && dbCtx.operations.length === 0 && dbCtx.transfers.length === 0) {
    const snapPending = snapshot.state.pendingOperationsCount + snapshot.state.pendingCrossChainCount;
    if (snapPending > outstandingTxCount) {
      outstandingTxCount = snapPending;
    }
    if (
      unknownOutcomeTxCount === 0 &&
      (normalizedCallerTriggers.has("unknown_tx_outcome") ||
        normalizedCallerTriggers.has("tx_timeout") ||
        normalizedCallerTriggers.has("reconciliation_required")) &&
      (snapPending > 0 || toBi(snapshot.state.settlementTotals.inFlightIncomingExcluded) > ZERO_BI)
    ) {
      unknownOutcomeTxCount = Math.max(1, snapshot.state.pendingCrossChainCount);
    }
  }

  const inFlightCapitalExcluded = maxUnits(
    snapshot.state.settlementTotals.inFlightIncomingExcluded,
    dbInFlight
  );

  // 5. Finalized settlement after observation anchor (deduplicated per execution/item, never double-counting observedBalance).
  const finalizedByGroup = new Map<string, { obs?: BaseUnits; alloc?: BaseUnits; tr?: BaseUnits; op?: BaseUnits }>();

  const putGroup = (
    key: string,
    slot: "obs" | "alloc" | "tr" | "op",
    amount: BaseUnits
  ) => {
    const entry = finalizedByGroup.get(key) ?? {};
    entry[slot] = exactAdd(entry[slot] ?? ZERO, amount);
    finalizedByGroup.set(key, entry);
  };

  const INTERMEDIATE_OUTCOME_KINDS = new Set([
    "uniswap-swap",
    "associate-token",
    "token-association",
    "approve-allowance",
    "allowance-approval",
    "cross-chain-transfer",
    "hcs-anchor",
    "x402-evidence",
    "evidence-purchase",
    "reconcile",
  ]);
  const normalizeObsAsset = (raw: string): string => {
    const clean = raw.trim();
    return /^0x/i.test(clean) ? clean.toLowerCase() : clean;
  };
  const targetSettlementAssetNorm = normalizeObsAsset(settlementAsset.assetId);
  const targetDestAccount = objective.destinationAccountId.trim();

  for (const fo of dbCtx.observations) {
    if (fo.kind !== "settlement_outcome" || fo.verification !== "verified" || fo.observedAmount === null) {
      continue;
    }
    const obsMs = Date.parse(fo.observedAt);
    if (!Number.isFinite(obsMs) || obsMs <= observationAnchorMs) continue;
    if (fo.network !== settlementAsset.network || !fo.assetId) continue;
    if (normalizeObsAsset(fo.assetId) !== targetSettlementAssetNorm) continue;

    const foDetail =
      fo.detail && typeof fo.detail === "object" && !Array.isArray(fo.detail)
        ? (fo.detail as Record<string, unknown>)
        : {};
    const opKind =
      typeof foDetail.operationKind === "string" && foDetail.operationKind.trim()
        ? foDetail.operationKind.trim()
        : typeof foDetail.kind === "string" && foDetail.kind.trim()
          ? foDetail.kind.trim()
          : null;
    if (opKind && INTERMEDIATE_OUTCOME_KINDS.has(opKind)) continue;

    const obsRecipient =
      typeof foDetail.recipient === "string" && foDetail.recipient.trim()
        ? foDetail.recipient.trim()
        : null;
    if (obsRecipient !== null && obsRecipient !== targetDestAccount) continue;

    const units = convertToSettlementOrUsdcUnits(fo.network, fo.assetId, fo.observedAmount, settlementAsset);
    if (units !== null) {
      putGroup(fo.executionId ?? fo.id, "obs", units);
    }
  }

  for (const tr of dbCtx.transfers) {
    if (tr.status !== "settled") continue;
    const tsIso = tr.destinationConfirmedAt ?? tr.updatedAt;
    const tsMs = Date.parse(tsIso);
    if (!Number.isFinite(tsMs) || tsMs <= observationAnchorMs) continue;
    const trUnits = resolveTransferSettlementUnits(tr, settlementAsset);
    if (trUnits !== null) {
      putGroup(tr.executionId ?? tr.id, "tr", trUnits);
    }
  }

  for (const alloc of dbCtx.allocations) {
    if (alloc.state !== "finalized") continue;
    const belongs =
      alloc.objectiveId === objective.id ||
      (alloc.executionId !== null && objectiveExecutionIds.has(alloc.executionId));
    if (!belongs) continue;
    if (alloc.network !== settlementAsset.network || alloc.assetId !== settlementAsset.assetId) continue;

    const linkedExec = alloc.executionId ? execById.get(alloc.executionId) : undefined;
    const linkedOps = alloc.executionId ? opsByExecId.get(alloc.executionId) ?? [] : [];
    const confirmedOpMs = linkedOps
      .map((o) => (o.confirmedAt ? Date.parse(o.confirmedAt) : NaN))
      .filter((ms) => Number.isFinite(ms));
    const effectiveTsMs =
      confirmedOpMs.length > 0
        ? Math.max(...confirmedOpMs)
        : linkedExec?.finishedAt && Number.isFinite(Date.parse(linkedExec.finishedAt))
          ? Date.parse(linkedExec.finishedAt)
          : Date.parse(alloc.updatedAt);

    if (!Number.isFinite(effectiveTsMs) || effectiveTsMs <= observationAnchorMs) continue;
    putGroup(alloc.executionId ?? alloc.id, "alloc", alloc.amount);
  }

  for (const op of dbCtx.operations) {
    if (op.status !== "confirmed") continue;
    if (op.network !== settlementAsset.network || op.assetId !== settlementAsset.assetId) continue;
    if (op.kind !== "local-swap" && op.kind !== "settlement-transfer" && op.kind !== "cross-chain-transfer") {
      continue;
    }
    const tsMs = Date.parse(op.confirmedAt ?? op.updatedAt);
    if (!Number.isFinite(tsMs) || tsMs <= observationAnchorMs) continue;
    putGroup(op.executionId, "op", op.amount);
  }

  let dbFinalizedAfterAnchor = ZERO;
  for (const group of finalizedByGroup.values()) {
    const val = group.obs ?? group.alloc ?? group.tr ?? group.op ?? ZERO;
    dbFinalizedAfterAnchor = exactAdd(dbFinalizedAfterAnchor, val);
  }

  const finalizedSettlement = maxUnits(
    snapshot.state.settlementTotals.finalizedCapital,
    dbFinalizedAfterAnchor
  );

  // 6. Sunk cost USDC (confirmed prior operation fees without double-counting across ops & observations).
  const opsFeeByExec = new Map<string, BaseUnits>();
  for (const op of dbCtx.operations) {
    const settledFee =
      op.feeAmount !== null &&
      op.feeAssetId !== null &&
      (op.status === "confirmed" || (op.status === "failed" && op.transactionId !== null));
    if (!settledFee || op.feeAmount === null || op.feeAssetId === null) continue;
    const feeUsdc = convertToUsdcBaseUnits(op.network, op.feeAssetId, op.feeAmount);
    if (feeUsdc !== null) {
      opsFeeByExec.set(op.executionId, exactAdd(opsFeeByExec.get(op.executionId) ?? ZERO, feeUsdc));
    }
  }

  const obsCostByExec = new Map<string, BaseUnits>();
  for (const fo of dbCtx.observations) {
    if (fo.kind !== "execution_cost" || fo.verification !== "verified" || fo.observedAmount === null) {
      continue;
    }
    const costUsdc = convertToUsdcBaseUnits(fo.network, fo.assetId, fo.observedAmount);
    if (costUsdc !== null) {
      const key = fo.executionId ?? fo.id;
      obsCostByExec.set(key, exactAdd(obsCostByExec.get(key) ?? ZERO, costUsdc));
    }
  }

  const allCostExecKeys = new Set([...opsFeeByExec.keys(), ...obsCostByExec.keys()]);
  let sunkCostUsdc = ZERO;
  for (const key of allCostExecKeys) {
    sunkCostUsdc = exactAdd(
      sunkCostUsdc,
      maxUnits(opsFeeByExec.get(key) ?? ZERO, obsCostByExec.get(key) ?? ZERO)
    );
  }

  // 7. Active authorizations at reconstructedAt.
  const activeAuthorizationIds = dbCtx.authorizations
    .filter((auth) => auth.revokedAt === null && Date.parse(auth.expiresAt) > nowMs)
    .map((auth) => auth.id);

  // 8. Effective spendable settlement balance and exact remaining objective shortfall.
  const baseAvailable = nullableSubFloorZero(
    verifiedSettlementBalance,
    exactAdd(reservedCapital, committedCapital)
  );
  const effectiveSpendable = nullableSubFloorZero(baseAvailable, unreservedWithinHorizonObligations);

  let remainingObjectiveShortfall: BaseUnits | null = null;
  if (effectiveSpendable !== null) {
    const targetAmountForSettlement =
      objective.network === settlementAsset.network && objective.assetId === settlementAsset.assetId
        ? exactAdd(objective.targetAmount, ZERO)
        : exactAdd(
            convertToSettlementOrUsdcUnits(
              objective.network,
              objective.assetId,
              objective.targetAmount,
              settlementAsset
            ) ?? objective.targetAmount,
            ZERO
          );
    const coveredTotal = exactAdd(effectiveSpendable, finalizedSettlement);
    remainingObjectiveShortfall = exactSubFloorZero(targetAmountForSettlement, coveredTotal);
  }

  // Keep references to opsById suppressed if unused
  void opsById;

  // Auto-detect triggers from state and DB.
  const triggerList: string[] = [];
  const seenTriggers = new Set<string>();
  const addTrigger = (t: string) => {
    const norm = normalizeTriggerName(t);
    if (norm && !seenTriggers.has(norm)) {
      seenTriggers.add(norm);
      triggerList.push(norm);
    }
  };

  for (const t of callerTriggers) addTrigger(t);

  if (
    (snapshot.liquidity?.candidates ?? []).some(
      (c) => c.expiresAt !== null && Date.parse(c.expiresAt) <= nowMs
    ) ||
    snapshot.temporal.timeline.some((pt) => pt.expiredQuoteIds.length > 0)
  ) {
    addTrigger("quote_expiration");
  }
  if (
    (snapshot.liquidity?.candidates ?? []).some(
      (c) => c.primaryStatus === "unavailable" || c.executableExpectedOut === null
    )
  ) {
    addTrigger("liquidity_deterioration");
  }
  if (
    dbCtx.transfers.some((tr) => IN_FLIGHT_TRANSFER_STATUSES.has(tr.status)) ||
    snapshot.temporal.routeCriticalPaths.some((cp) => !cp.temporallyFeasibleConservative)
  ) {
    if (toBi(inFlightCapitalExcluded) > ZERO_BI) {
      addTrigger("bridge_delay");
    }
  }
  if (
    dbCtx.operations.some((op) => op.status === "failed") ||
    dbCtx.transfers.some((tr) => tr.status === "failed") ||
    dbCtx.executions.some((ex) => ex.status === "failed")
  ) {
    addTrigger("failed_tx");
  }
  if (unknownOutcomeTxCount > 0) {
    addTrigger("unknown_tx_outcome");
  }
  if (
    toBi(finalizedSettlement) > ZERO_BI ||
    (dbCtx.operations.some((op) => op.status === "confirmed") &&
      remainingObjectiveShortfall !== null &&
      toBi(remainingObjectiveShortfall) > ZERO_BI)
  ) {
    addTrigger("partial_settlement");
  }
  if (
    snapshot.evidence.records.some(
      (r) => !r.eligibleForNewDecisions || r.currentStatus !== "valid"
    ) ||
    snapshot.evidence.invalidatedDependencyCount > 0 ||
    snapshot.evidence.conflictingClaimsDetected ||
    dbCtx.evidenceStatuses.some(
      (ev) =>
        ev.invalidatedAt !== null ||
        ev.revokedAt !== null ||
        ev.verificationStatus !== "valid" ||
        (ev.expiresAt !== null && Date.parse(ev.expiresAt) <= nowMs)
    )
  ) {
    addTrigger("evidence_revocation");
  }
  if (
    Object.values(snapshot.state.networkAvailability).some((na) => na.status === "unavailable")
  ) {
    addTrigger("provider_unavailability");
  }
  if (deadlineMs <= nowMs || snapshot.temporal.potentialDeadlineViolation) {
    addTrigger("reduced_remaining_deadline");
  }
  if (remainingObjectiveShortfall === ZERO && verifiedSettlementBalance !== null) {
    addTrigger("new_incoming_capital");
  }

  return {
    reconstruction: {
      objectiveId: objective.id,
      reconstructedAt: nowIso,
      verifiedSettlementBalance,
      reservedCapital,
      committedCapital,
      inFlightCapitalExcluded,
      finalizedSettlement,
      sunkCostUsdc,
      outstandingTxCount,
      unknownOutcomeTxCount,
      activeAuthorizationIds,
      remainingObligationsUsdc,
      remainingObjectiveShortfall,
      triggers: triggerList,
    },
    effectiveSpendable,
    pendingUnsubmittedCount,
  };
}

/**
 * Reconstructs objective-level recovery state from the world-model snapshot and persisted
 * execution, transfer, allocation, authorization, and financial observation records without
 * double-counting settled tranches or counting in-flight capital as spendable.
 */
export async function reconstructRecoveryState(
  db: Database | null,
  userId: string | null,
  workspaceId: string,
  objective: ObjectiveRecord,
  snapshot: UnifiedFinancialWorldSnapshot,
  options?: { triggers?: string[]; nowIso?: string }
): Promise<RecoveryStateReconstruction> {
  if (!workspaceId?.trim()) {
    throw new StoreError("invalid", "Workspace identifier is required.");
  }
  if (snapshot.workspaceId !== workspaceId) {
    throw new StoreError("invalid", "World snapshot workspaceId does not match workspaceId.");
  }
  if (objective.workspaceId !== workspaceId) {
    throw new StoreError("invalid", "Objective workspaceId does not match workspaceId.");
  }

  const nowIso = options?.nowIso ?? snapshot.capturedAt;
  parseIsoMs(nowIso, "nowIso");

  const dbCtx =
    db && userId
      ? await transaction(db, userId, async (tx) => {
          await requireRole(tx, userId, workspaceId, ALL_MEMBERS);
          return queryRecoveryDbContext(tx, workspaceId, objective.id);
        })
      : emptyDbContext();

  return buildReconstructionFromContext(
    objective,
    snapshot,
    dbCtx,
    nowIso,
    options?.triggers ?? []
  ).reconstruction;
}

function isOperationAllowedByPolicy(
  kind: ExecutionOperationKind,
  allowedOperations: AllowedFinancialOperation[]
): boolean {
  if (kind === "uniswap-swap") {
    return (
      allowedOperations.includes("local-swap") ||
      allowedOperations.includes("cross-chain-transfer")
    );
  }
  return allowedOperations.includes(kind);
}

function isNetworkAllowedByPolicy(
  network: NetworkId,
  allowedNetworks: AllowedExecutionNetwork[]
): boolean {
  return allowedNetworks.includes(normalizeNetworkFamily(network));
}

function strategyViolatesPolicy(
  operations: Array<{ kind: ExecutionOperationKind; network: NetworkId; assetId: string; amount: BaseUnits }>,
  allocations: Array<{ network: NetworkId; assetId: string; amount: BaseUnits }>,
  incrementalFundingRequired: BaseUnits,
  estimatedCostUsdc: BaseUnits,
  policy: FinancialPolicyRecord
): string | null {
  for (const op of operations) {
    if (!isNetworkAllowedByPolicy(op.network, policy.allowedNetworks)) {
      return `Operation network ${op.network} is disallowed by policy version ${policy.version}.`;
    }
    if (!isOperationAllowedByPolicy(op.kind, policy.allowedOperations)) {
      return `Operation ${op.kind} is disallowed by policy version ${policy.version}.`;
    }
    const opUsdc = convertToUsdcBaseUnits(op.network, op.assetId, op.amount);
    if (opUsdc !== null && toBi(opUsdc) > toBi(policy.maxPerOperationUsdc)) {
      return `Operation amount ${opUsdc} exceeds policy maxPerOperationUsdc ${policy.maxPerOperationUsdc}.`;
    }
  }
  for (const alloc of allocations) {
    if (!isNetworkAllowedByPolicy(alloc.network, policy.allowedNetworks)) {
      return `Allocation network ${alloc.network} is disallowed by policy version ${policy.version}.`;
    }
  }
  if (
    policy.maxExecutionCostUsdc !== null &&
    toBi(estimatedCostUsdc) > toBi(policy.maxExecutionCostUsdc)
  ) {
    return `Estimated cost ${estimatedCostUsdc} exceeds policy maxExecutionCostUsdc ${policy.maxExecutionCostUsdc}.`;
  }
  if (
    policy.maxCapitalExpenditureUsdc !== null &&
    toBi(incrementalFundingRequired) > toBi(policy.maxCapitalExpenditureUsdc)
  ) {
    return `Funding ${incrementalFundingRequired} exceeds policy maxCapitalExpenditureUsdc ${policy.maxCapitalExpenditureUsdc}.`;
  }
  if (toBi(incrementalFundingRequired) > toBi(policy.maxDailySpendUsdc)) {
    return `Funding ${incrementalFundingRequired} exceeds policy maxDailySpendUsdc ${policy.maxDailySpendUsdc}.`;
  }
  if (
    (policy.permissions?.crossChain === false || policy.permissions?.allowCrossChainFunding === false) &&
    operations.some((op) => op.kind === "cross-chain-transfer")
  ) {
    return `Cross-chain transfers are disabled by policy permissions.`;
  }
  if (
    policy.permissions?.allowUniswapSourcing === false &&
    operations.some((op) => op.kind === "uniswap-swap")
  ) {
    return `Uniswap sourcing is disabled by policy permissions.`;
  }
  if (policy.permissions?.executionPaused === true) {
    return `Execution is paused by workspace policy controls.`;
  }
  return null;
}

function authorizationCoversStrategy(
  auth: DbAuthorizationRow,
  strategy: CandidateStrategyPlan,
  policy: FinancialPolicyRecord,
  nowMs: number,
  invalidatedAuthIds: Set<string>
): boolean {
  if (invalidatedAuthIds.has(auth.id)) return false;
  if (auth.revokedAt !== null || Date.parse(auth.expiresAt) <= nowMs) return false;
  if (auth.policyId !== policy.id) return false;
  if (auth.strategyId !== strategy.strategyId) return false;
  if (toBi(auth.maxAmountUsdc) < toBi(strategy.incrementalFundingRequired)) return false;
  return strategy.operations.every((op) => auth.approvedOperations.includes(op.kind));
}

function buildZeroActionStrategy(
  objective: ObjectiveRecord,
  category: "no_action" | "deferred_settlement",
  label: string,
  tradeoffSummary: string
): CandidateStrategyPlan {
  return {
    strategyId: `${objective.id}:${category}`,
    strategyRevision: `rev-${category}`,
    label,
    category,
    fundingMode: "none",
    allocations: [],
    operations: [],
    actionGraph: {
      nodes: [],
      edges: [],
      criticalPathIds: [],
    },
    incrementalFundingRequired: ZERO,
    estimatedSettlement: ZERO,
    estimatedCostUsdc: ZERO,
    expectedDurationSeconds: 0,
    conservativeDurationSeconds: 0,
    evidenceDependencies: [],
    prerequisites: [],
    paretoOptimal: true,
    dominatedBy: null,
    tradeoffSummary,
    feasible: true,
    prunedReason: null,
  };
}

function filterAndOrderCandidates(
  searchResult: StrategySearchResult,
  policy: FinancialPolicyRecord,
  remainingExecutionBudgetUsdc: BaseUnits,
  remainingTimeSeconds: number,
  invalidEvidenceIds: Set<string>,
  maxAllowedNewFunding: BaseUnits | null,
  networkAvailability: UnifiedFinancialWorldSnapshot["state"]["networkAvailability"],
  nowMs: number,
  priority: ObjectiveInterpretation["priority"],
  rejectionNotes: string[]
): CandidateStrategyPlan[] {
  const seen = new Set<string>();
  const combined: CandidateStrategyPlan[] = [];
  for (const cand of [...searchResult.paretoSet, ...searchResult.candidates]) {
    if (!seen.has(cand.strategyId)) {
      seen.add(cand.strategyId);
      combined.push(cand);
    }
  }

  const eligible: CandidateStrategyPlan[] = [];
  for (const cand of combined) {
    if (!cand.feasible) {
      rejectionNotes.push(`${cand.label}: ${cand.prunedReason ?? "marked infeasible by planner"}`);
      continue;
    }
    if (cand.category === "no_action" || cand.category === "deferred_settlement") {
      continue;
    }
    const policyErr = strategyViolatesPolicy(
      cand.operations,
      cand.allocations,
      cand.incrementalFundingRequired,
      cand.estimatedCostUsdc,
      policy
    );
    if (policyErr) {
      rejectionNotes.push(`${cand.label}: ${policyErr}`);
      continue;
    }
    if (toBi(cand.estimatedCostUsdc) > toBi(remainingExecutionBudgetUsdc)) {
      rejectionNotes.push(
        `${cand.label}: estimated cost ${cand.estimatedCostUsdc} exceeds remaining execution cost budget ${remainingExecutionBudgetUsdc} after sunk costs.`
      );
      continue;
    }
    if (cand.conservativeDurationSeconds > remainingTimeSeconds) {
      rejectionNotes.push(
        `${cand.label}: conservative duration ${cand.conservativeDurationSeconds}s exceeds remaining deadline ${Math.max(0, Math.floor(remainingTimeSeconds))}s.`
      );
      continue;
    }
    if (cand.evidenceDependencies.some((evId) => invalidEvidenceIds.has(evId))) {
      rejectionNotes.push(`${cand.label}: depends on revoked/expired/conflicting evidence.`);
      continue;
    }
    if (
      cand.actionGraph.nodes.some(
        (n) => n.expiresAt !== null && Number.isFinite(Date.parse(n.expiresAt)) && Date.parse(n.expiresAt) <= nowMs
      )
    ) {
      rejectionNotes.push(`${cand.label}: relies on an expired quote/action.`);
      continue;
    }
    if (
      cand.operations.some((op) => networkAvailability[op.network]?.status === "unavailable")
    ) {
      rejectionNotes.push(`${cand.label}: targets an unavailable execution network.`);
      continue;
    }
    if (
      maxAllowedNewFunding !== null &&
      toBi(cand.incrementalFundingRequired) > toBi(maxAllowedNewFunding)
    ) {
      rejectionNotes.push(
        `${cand.label}: funding ${cand.incrementalFundingRequired} overlaps in-flight capital (uncovered cap ${maxAllowedNewFunding}).`
      );
      continue;
    }
    eligible.push(cand);
  }

  eligible.sort((a, b) => {
    if (a.paretoOptimal !== b.paretoOptimal) return a.paretoOptimal ? -1 : 1;
    const setDiff = toBi(b.estimatedSettlement) - toBi(a.estimatedSettlement);
    if (priority === "deadline") {
      if (a.conservativeDurationSeconds !== b.conservativeDurationSeconds) {
        return a.conservativeDurationSeconds - b.conservativeDurationSeconds;
      }
      return setDiff > ZERO_BI ? 1 : setDiff < ZERO_BI ? -1 : 0;
    }
    if (priority === "lowest_cost") {
      const costDiff = toBi(a.estimatedCostUsdc) - toBi(b.estimatedCostUsdc);
      if (costDiff !== ZERO_BI) return costDiff > ZERO_BI ? 1 : -1;
      return setDiff > ZERO_BI ? 1 : setDiff < ZERO_BI ? -1 : 0;
    }
    if (setDiff !== ZERO_BI) return setDiff > ZERO_BI ? 1 : -1;
    const costDiff = toBi(a.estimatedCostUsdc) - toBi(b.estimatedCostUsdc);
    if (costDiff !== ZERO_BI) return costDiff > ZERO_BI ? 1 : -1;
    return a.conservativeDurationSeconds - b.conservativeDurationSeconds;
  });

  return eligible;
}

function buildBlockedGuidance(
  triggers: Set<string>,
  reconstruction: RecoveryStateReconstruction,
  remainingExecutionBudgetUsdc: BaseUnits,
  remainingTimeSeconds: number,
  policy: FinancialPolicyRecord,
  extraReasons: string[]
): string[] {
  const guidance: string[] = [];
  if (reconstruction.verifiedSettlementBalance === null) {
    guidance.push("Refresh verified settlement wallet observation before retrying objective recovery.");
  }
  if (remainingTimeSeconds <= 0 || triggers.has("reduced_remaining_deadline")) {
    guidance.push(
      `Extend objective deadline (remaining ${Math.max(0, Math.floor(remainingTimeSeconds))}s is insufficient for conservative settlement) or close the objective.`
    );
  }
  if (
    triggers.has("increased_fees") ||
    toBi(remainingExecutionBudgetUsdc) === ZERO_BI ||
    extraReasons.some((r) => r.toLowerCase().includes("cost") || r.toLowerCase().includes("budget"))
  ) {
    guidance.push(
      `Increase execution cost budget (sunk cost already spent: ${reconstruction.sunkCostUsdc}; remaining budget: ${remainingExecutionBudgetUsdc}).`
    );
  }
  if (triggers.has("liquidity_deterioration") || extraReasons.some((r) => r.toLowerCase().includes("capital") || r.toLowerCase().includes("liquidity"))) {
    guidance.push(
      `Replenish eligible liquidity or lower target shortfall (${reconstruction.remainingObjectiveShortfall ?? "unknown"}) to fit available executable depth.`
    );
  }
  if (triggers.has("quote_expiration")) {
    guidance.push("Fetch fresh executable quotes before re-running recovery planning.");
  }
  if (triggers.has("evidence_revocation")) {
    guidance.push("Acquire valid replacement evidence from an approved non-revoked provider.");
  }
  if (triggers.has("provider_unavailability")) {
    guidance.push("Wait for degraded network/provider recovery or permit alternative execution networks in policy.");
  }
  if (triggers.has("policy_changes")) {
    guidance.push(
      `Align objective parameters or request a policy update beyond version ${policy.version}.`
    );
  }
  if (reconstruction.unknownOutcomeTxCount > 0) {
    guidance.push(
      `Reconcile ${reconstruction.unknownOutcomeTxCount} unknown-outcome transaction(s) before releasing or re-routing capital.`
    );
  }
  for (const r of extraReasons) {
    if (guidance.length >= 6) break;
    if (!guidance.includes(r)) guidance.push(r);
  }
  if (guidance.length === 0) {
    guidance.push("Review objective constraints, available treasury capital, and policy limits before retrying recovery.");
  }
  return guidance;
}

/**
 * Evaluates all objective-level recovery triggers, prevents duplicate funding or duplicate
 * transactions, invalidates stale/affected strategies and authorizations, and returns a
 * verified recovery plan or an explicit fail-closed `blocked` state with actionable guidance.
 */
export async function planObjectiveRecovery(
  db: Database | null,
  userId: string | null,
  workspaceId: string,
  input: {
    objective: ObjectiveRecord;
    policy: FinancialPolicyRecord;
    snapshot: UnifiedFinancialWorldSnapshot;
    interpretation: ObjectiveInterpretation;
    priorStrategies?: CandidateStrategyPlan[];
    triggers?: string[];
    persistInvalidations?: boolean;
    nowIso?: string;
  },
  deps?: RecoveryPlannerDeps
): Promise<RecoveryPlan> {
  if (!workspaceId?.trim()) {
    throw new StoreError("invalid", "Workspace identifier is required.");
  }
  if (input.snapshot.workspaceId !== workspaceId) {
    throw new StoreError("invalid", "World snapshot workspaceId does not match workspaceId.");
  }
  if (input.objective.workspaceId !== workspaceId) {
    throw new StoreError("invalid", "Objective workspaceId does not match workspaceId.");
  }
  if (input.policy.workspaceId !== workspaceId) {
    throw new StoreError("invalid", "Policy workspaceId does not match workspaceId.");
  }

  const nowIso = input.nowIso ?? input.snapshot.capturedAt;
  const nowMs = parseIsoMs(nowIso, "nowIso");
  const deadlineMs = parseIsoMs(input.objective.deadline, "objective.deadline");
  const remainingTimeSeconds = (deadlineMs - nowMs) / 1000;

  const dbCtx =
    db && userId
      ? await transaction(db, userId, async (tx) => {
          await requireRole(tx, userId, workspaceId, ALL_MEMBERS);
          return queryRecoveryDbContext(tx, workspaceId, input.objective.id);
        })
      : emptyDbContext();

  const { reconstruction, effectiveSpendable, pendingUnsubmittedCount } =
    buildReconstructionFromContext(
      input.objective,
      input.snapshot,
      dbCtx,
      nowIso,
      input.triggers ?? []
    );

  // Augment trigger set with policy-level / prior-strategy-level signals.
  const triggerSet = new Set(reconstruction.triggers);
  const addTrigger = (t: string) => {
    const norm = normalizeTriggerName(t);
    if (!triggerSet.has(norm)) {
      triggerSet.add(norm);
      reconstruction.triggers.push(norm);
    }
  };

  if (input.policy.version !== input.snapshot.policyVersion) {
    addTrigger("policy_changes");
  }
  for (const auth of dbCtx.authorizations) {
    if (auth.revokedAt === null && Date.parse(auth.expiresAt) > nowMs && auth.policyId !== input.policy.id) {
      addTrigger("policy_changes");
      break;
    }
  }

  const maxExecCostCap =
    input.policy.maxExecutionCostUsdc !== null
      ? minUnits(input.objective.maxExecutionCostUsdc, input.policy.maxExecutionCostUsdc)
      : exactAdd(input.objective.maxExecutionCostUsdc, ZERO);
  const remainingExecutionBudgetUsdc = exactSubFloorZero(maxExecCostCap, reconstruction.sunkCostUsdc);

  if (toBi(reconstruction.sunkCostUsdc) > ZERO_BI) {
    for (const ps of input.priorStrategies ?? []) {
      if (toBi(ps.estimatedCostUsdc) > toBi(remainingExecutionBudgetUsdc)) {
        addTrigger("increased_fees");
        break;
      }
    }
  }

  // Identify invalidated evidence records across snapshot + DB.
  const invalidEvidenceIds = new Set<string>();
  for (const ev of input.snapshot.evidence.records) {
    if (!ev.eligibleForNewDecisions || ev.currentStatus !== "valid") {
      invalidEvidenceIds.add(ev.evidenceId);
    }
  }
  for (const ev of dbCtx.evidenceStatuses) {
    const expired = ev.expiresAt !== null && Date.parse(ev.expiresAt) <= nowMs;
    if (ev.invalidatedAt !== null || ev.revokedAt !== null || ev.verificationStatus !== "valid" || expired) {
      invalidEvidenceIds.add(ev.id);
    }
  }

  const dbDepsByStrategy = new Map<string, string[]>();
  for (const dep of dbCtx.strategyEvidenceDeps) {
    const arr = dbDepsByStrategy.get(dep.strategyId) ?? [];
    arr.push(dep.evidenceId);
    dbDepsByStrategy.set(dep.strategyId, arr);
  }
  const failedExecutionStrategyIds = new Set(
    dbCtx.executions.filter((e) => e.status === "failed").map((e) => e.strategyId)
  );
  const settledExecutionStrategyIds = new Set(
    dbCtx.executions.filter((e) => e.status === "settled").map((e) => e.strategyId)
  );
  const inFlightExecutionAuthIds = new Set(
    dbCtx.executions
      .filter((e) => e.status === "executing" || e.status === "recovering")
      .map((e) => e.authorizationId)
  );

  // Compute invalidatedStrategyIds across input.priorStrategies + DB strategies.
  const invalidatedStrategySet = new Set<string>();
  const targetCovered = reconstruction.remainingObjectiveShortfall === ZERO;
  const partialOrNewCap =
    triggerSet.has("partial_settlement") ||
    triggerSet.has("new_incoming_capital") ||
    toBi(reconstruction.finalizedSettlement) > ZERO_BI;

  const evaluateStrategyInvalidation = (params: {
    id: string;
    category: string;
    operations: Array<{ kind: ExecutionOperationKind; network: NetworkId; assetId: string; amount: BaseUnits }>;
    allocations: Array<{ network: NetworkId; assetId: string; amount: BaseUnits }>;
    incrementalFundingRequired: BaseUnits;
    estimatedSettlement: BaseUnits;
    estimatedCostUsdc: BaseUnits;
    conservativeDurationSeconds: number;
    evidenceDependencies: string[];
    expiresAtNodes: Array<IsoTimestamp | null>;
  }) => {
    if (params.category === "no_action" || params.category === "deferred_settlement") return;
    if (targetCovered) {
      if (!settledExecutionStrategyIds.has(params.id)) {
        invalidatedStrategySet.add(params.id);
      }
      return;
    }
    if (failedExecutionStrategyIds.has(params.id)) {
      invalidatedStrategySet.add(params.id);
      return;
    }
    if (params.evidenceDependencies.some((evId) => invalidEvidenceIds.has(evId))) {
      invalidatedStrategySet.add(params.id);
      return;
    }
    if (
      strategyViolatesPolicy(
        params.operations,
        params.allocations,
        params.incrementalFundingRequired,
        params.estimatedCostUsdc,
        input.policy
      ) !== null
    ) {
      invalidatedStrategySet.add(params.id);
      return;
    }
    if (toBi(params.estimatedCostUsdc) > toBi(remainingExecutionBudgetUsdc)) {
      invalidatedStrategySet.add(params.id);
      return;
    }
    if (params.conservativeDurationSeconds > remainingTimeSeconds) {
      invalidatedStrategySet.add(params.id);
      return;
    }
    if (
      params.expiresAtNodes.some(
        (exp) => exp !== null && Number.isFinite(Date.parse(exp)) && Date.parse(exp) <= nowMs
      )
    ) {
      invalidatedStrategySet.add(params.id);
      return;
    }
    if (
      params.operations.some(
        (op) => input.snapshot.state.networkAvailability[op.network]?.status === "unavailable"
      )
    ) {
      invalidatedStrategySet.add(params.id);
      return;
    }
    if (
      reconstruction.remainingObjectiveShortfall !== null &&
      ((partialOrNewCap &&
        toBi(params.estimatedSettlement) > toBi(reconstruction.remainingObjectiveShortfall)) ||
        (toBi(reconstruction.remainingObjectiveShortfall) < toBi(input.objective.targetAmount) &&
          toBi(params.estimatedSettlement) * BigInt(10) >
            toBi(reconstruction.remainingObjectiveShortfall) * BigInt(11)))
    ) {
      invalidatedStrategySet.add(params.id);
    }
  };

  for (const ps of input.priorStrategies ?? []) {
    const mergedEvDeps = Array.from(
      new Set([...ps.evidenceDependencies, ...(dbDepsByStrategy.get(ps.strategyId) ?? [])])
    );
    evaluateStrategyInvalidation({
      id: ps.strategyId,
      category: ps.category,
      operations: ps.operations,
      allocations: ps.allocations,
      incrementalFundingRequired: ps.incrementalFundingRequired,
      estimatedSettlement: ps.estimatedSettlement,
      estimatedCostUsdc: ps.estimatedCostUsdc,
      conservativeDurationSeconds: ps.conservativeDurationSeconds,
      evidenceDependencies: mergedEvDeps,
      expiresAtNodes: ps.actionGraph.nodes.map((n) => n.expiresAt),
    });
  }

  for (const dbStrat of dbCtx.strategies) {
    let sumAlloc = ZERO;
    for (const a of dbStrat.allocations) sumAlloc = exactAdd(sumAlloc, a.amount);
    evaluateStrategyInvalidation({
      id: dbStrat.id,
      category: dbStrat.category,
      operations: dbStrat.operations,
      allocations: dbStrat.allocations,
      incrementalFundingRequired: sumAlloc,
      estimatedSettlement: dbStrat.estimatedSettlement,
      estimatedCostUsdc: dbStrat.estimatedCostUsdc,
      conservativeDurationSeconds: dbStrat.estimatedDeliverySeconds ?? 0,
      evidenceDependencies: dbDepsByStrategy.get(dbStrat.id) ?? [],
      expiresAtNodes: [],
    });
  }

  // Compute invalidatedAuthorizationIds across active authorizations in DB.
  const invalidatedAuthSet = new Set<string>();
  for (const auth of dbCtx.authorizations) {
    if (auth.revokedAt !== null || Date.parse(auth.expiresAt) <= nowMs) continue;
    const isInFlightAuth =
      inFlightExecutionAuthIds.has(auth.id) &&
      (reconstruction.unknownOutcomeTxCount > 0 || toBi(reconstruction.inFlightCapitalExcluded) > ZERO_BI);

    const violatesPolicy =
      auth.policyId !== input.policy.id ||
      toBi(auth.maxAmountUsdc) > toBi(input.policy.maxDailySpendUsdc) ||
      (input.policy.maxCapitalExpenditureUsdc !== null &&
        toBi(auth.maxAmountUsdc) > toBi(input.policy.maxCapitalExpenditureUsdc)) ||
      auth.approvedOperations.some((op) => !isOperationAllowedByPolicy(op, input.policy.allowedOperations));

    if (targetCovered) {
      invalidatedAuthSet.add(auth.id);
    } else if (violatesPolicy || invalidatedStrategySet.has(auth.strategyId)) {
      if (!isInFlightAuth || violatesPolicy || triggerSet.has("evidence_revocation")) {
        invalidatedAuthSet.add(auth.id);
      }
    }
  }

  const invalidatedStrategyIds = Array.from(invalidatedStrategySet);
  const invalidatedAuthorizationIds = Array.from(invalidatedAuthSet);

  // Persist explicit invalidations in DB only when requested (never creates authorizations or mutates funds).
  if (input.persistInvalidations && db && userId) {
    const dbAuthIds = invalidatedAuthorizationIds.filter(isUuid);
    const dbStratIds = invalidatedStrategyIds.filter(isUuid);
    if (dbAuthIds.length > 0 || dbStratIds.length > 0) {
      await transaction(db, userId, async (tx) => {
        await requireRole(tx, userId, workspaceId, ["owner", "operator", "approver"]);
        if (dbAuthIds.length > 0) {
          await tx.query(
            `update authorizations
             set revoked_at = $3
             where workspace_id = $1
               and id = any($2::uuid[])
               and revoked_at is null`,
            [workspaceId, dbAuthIds, nowIso]
          );
        }
        if (dbStratIds.length > 0) {
          await tx.query(
            `update strategies
             set verification = 'failed'
             where workspace_id = $1
               and objective_id = $2
               and id = any($3::uuid[])
               and verification <> 'failed'`,
            [workspaceId, input.objective.id, dbStratIds]
          );
        }
      });
    }
  }

  // Case 1: Late-arriving or already-settled capital fulfills the objective target completely.
  if (reconstruction.remainingObjectiveShortfall === ZERO) {
    const shouldCancel = invalidatedAuthorizationIds.length > 0 || pendingUnsubmittedCount > 0;
    const mode: RecoveryPlan["recoveryMode"] = shouldCancel ? "cancel_unsubmitted" : "safe_abstention";
    const noAction = buildZeroActionStrategy(
      input.objective,
      "no_action",
      "Safe abstention (target already covered)",
      "Remaining objective shortfall is 0 after verified settlement and finalized tranches; abstain from duplicate execution."
    );
    const guidance = [
      "Remaining objective shortfall is 0; late-arriving or settled capital covers the target balance.",
    ];
    if (invalidatedAuthorizationIds.length > 0) {
      guidance.push(
        `Cancel/revoke ${invalidatedAuthorizationIds.length} superseded authorization(s) and do not execute prior strategies.`
      );
    }
    if (invalidatedStrategyIds.length > 0) {
      guidance.push(
        `Invalidated ${invalidatedStrategyIds.length} prior unexecuted strategy plan(s) to prevent duplicate funding.`
      );
    }
    if (reconstruction.unknownOutcomeTxCount > 0 || toBi(reconstruction.inFlightCapitalExcluded) > ZERO_BI) {
      guidance.push(
        `Monitor and reconcile ${reconstruction.unknownOutcomeTxCount} pending/unknown transaction(s) (${reconstruction.inFlightCapitalExcluded} base units in flight).`
      );
    }

    return {
      reconstruction,
      recoveryMode: mode,
      reconciledLateArrival: true,
      invalidatedStrategyIds,
      invalidatedAuthorizationIds,
      options: [noAction],
      selectedRecoveryOption: null,
      verification: null,
      blockedReason: null,
      actionableGuidance: guidance,
    };
  }

  // Case 2: Unverified / missing settlement balance -> fail-closed blocked state.
  if (
    reconstruction.verifiedSettlementBalance === null ||
    reconstruction.remainingObjectiveShortfall === null
  ) {
    const blockedReason =
      "Verified settlement balance is unavailable; cannot determine remaining shortfall safely without risking duplicate funding.";
    return {
      reconstruction,
      recoveryMode: "blocked",
      reconciledLateArrival: false,
      invalidatedStrategyIds,
      invalidatedAuthorizationIds,
      options: [],
      selectedRecoveryOption: null,
      verification: null,
      blockedReason,
      actionableGuidance: buildBlockedGuidance(
        triggerSet,
        reconstruction,
        remainingExecutionBudgetUsdc,
        remainingTimeSeconds,
        input.policy,
        [blockedReason]
      ),
    };
  }

  // Case 3: Settlement network unavailable -> blocked.
  if (input.snapshot.state.networkAvailability[input.objective.network]?.status === "unavailable") {
    const blockedReason = `Settlement network ${input.objective.network} is currently unavailable.`;
    return {
      reconstruction,
      recoveryMode: "blocked",
      reconciledLateArrival: false,
      invalidatedStrategyIds,
      invalidatedAuthorizationIds,
      options: [],
      selectedRecoveryOption: null,
      verification: null,
      blockedReason,
      actionableGuidance: buildBlockedGuidance(
        triggerSet,
        reconstruction,
        remainingExecutionBudgetUsdc,
        remainingTimeSeconds,
        input.policy,
        [blockedReason]
      ),
    };
  }

  // Case 4: Duplicate-send prevention when unknown-outcome or in-flight capital exists.
  const shortfallBi = toBi(reconstruction.remainingObjectiveShortfall);
  const inFlightBi = toBi(reconstruction.inFlightCapitalExcluded);
  const uncoveredAfterInFlight = exactSubFloorZero(
    reconstruction.remainingObjectiveShortfall,
    reconstruction.inFlightCapitalExcluded
  );

  if (reconstruction.unknownOutcomeTxCount > 0) {
    if (remainingTimeSeconds <= 0) {
      const blockedReason = `Objective deadline elapsed while ${reconstruction.unknownOutcomeTxCount} transaction(s) remain in unknown outcome state; re-submitting is unsafe.`;
      return {
        reconstruction,
        recoveryMode: "blocked",
        reconciledLateArrival: false,
        invalidatedStrategyIds,
        invalidatedAuthorizationIds,
        options: [],
        selectedRecoveryOption: null,
        verification: null,
        blockedReason,
        actionableGuidance: buildBlockedGuidance(
          triggerSet,
          reconstruction,
          remainingExecutionBudgetUsdc,
          remainingTimeSeconds,
          input.policy,
          [blockedReason]
        ),
      };
    }

    const deferred = buildZeroActionStrategy(
      input.objective,
      "deferred_settlement",
      "Wait & reconcile unknown-outcome settlement",
      `Hold new capital movement until ${reconstruction.unknownOutcomeTxCount} unknown-outcome tx(s) (${reconstruction.inFlightCapitalExcluded} base units excluded) settle or reconcile.`
    );
    return {
      reconstruction,
      recoveryMode: "wait_settlement",
      reconciledLateArrival: false,
      invalidatedStrategyIds,
      invalidatedAuthorizationIds,
      options: [deferred],
      selectedRecoveryOption: null,
      verification: null,
      blockedReason: null,
      actionableGuidance: [
        `Do NOT submit a duplicate transfer: ${reconstruction.unknownOutcomeTxCount} transaction(s) have unknown outcome with ${reconstruction.inFlightCapitalExcluded} base units in flight.`,
        "Reconcile source transaction receipt and destination Mirror/RPC balance before releasing or re-planning funds.",
      ],
    };
  }

  if (inFlightBi > ZERO_BI && toBi(uncoveredAfterInFlight) === ZERO_BI) {
    if (remainingTimeSeconds <= 0) {
      const blockedReason =
        "Objective deadline elapsed while in-flight capital covers remaining target; reconcile settlement and extend deadline if needed.";
      return {
        reconstruction,
        recoveryMode: "blocked",
        reconciledLateArrival: false,
        invalidatedStrategyIds,
        invalidatedAuthorizationIds,
        options: [],
        selectedRecoveryOption: null,
        verification: null,
        blockedReason,
        actionableGuidance: buildBlockedGuidance(
          triggerSet,
          reconstruction,
          remainingExecutionBudgetUsdc,
          remainingTimeSeconds,
          input.policy,
          [blockedReason]
        ),
      };
    }

    const deferred = buildZeroActionStrategy(
      input.objective,
      "deferred_settlement",
      "Wait for in-flight settlement",
      `In-flight capital (${reconstruction.inFlightCapitalExcluded}) covers remaining shortfall (${reconstruction.remainingObjectiveShortfall}); wait rather than duplicating transfer.`
    );
    return {
      reconstruction,
      recoveryMode: "wait_settlement",
      reconciledLateArrival: false,
      invalidatedStrategyIds,
      invalidatedAuthorizationIds,
      options: [deferred],
      selectedRecoveryOption: null,
      verification: null,
      blockedReason: null,
      actionableGuidance: [
        `Wait for in-flight settlement (${reconstruction.inFlightCapitalExcluded} base units) which covers remaining shortfall ${reconstruction.remainingObjectiveShortfall}.`,
        "Avoid submitting duplicate transfers while cross-chain settlement is in progress.",
      ],
    };
  }

  // Case 5: Impossible remaining deadline before calling planner.
  if (remainingTimeSeconds <= 0) {
    const blockedReason =
      "Remaining time before objective deadline is exhausted; no new recovery execution can settle in time.";
    return {
      reconstruction,
      recoveryMode: "blocked",
      reconciledLateArrival: false,
      invalidatedStrategyIds,
      invalidatedAuthorizationIds,
      options: [],
      selectedRecoveryOption: null,
      verification: null,
      blockedReason,
      actionableGuidance: buildBlockedGuidance(
        triggerSet,
        reconstruction,
        remainingExecutionBudgetUsdc,
        remainingTimeSeconds,
        input.policy,
        [blockedReason]
      ),
    };
  }

  // Case 6: Plan & verify recovery strategies on the remaining (and non-overlapping) shortfall.
  const planningTargetShortfall =
    inFlightBi > ZERO_BI ? uncoveredAfterInFlight : reconstruction.remainingObjectiveShortfall;
  const maxAllowedNewFunding = inFlightBi > ZERO_BI ? uncoveredAfterInFlight : null;

  const allowedFundingNetworks = input.interpretation.allowedFundingNetworks.filter((net) => {
    const netId = net as NetworkId;
    const isNetwork =
      netId === "hedera-testnet" ||
      netId === "hedera-mainnet" ||
      netId === "unichain-sepolia" ||
      netId === "unichain-mainnet";
    if (!isNetwork) return true;
    return (
      isNetworkAllowedByPolicy(netId, input.policy.allowedNetworks) &&
      input.snapshot.state.networkAvailability[netId]?.status !== "unavailable"
    );
  });

  const policyMaxCapEx =
    input.policy.maxCapitalExpenditureUsdc !== null
      ? minUnits(input.objective.maxCapitalExpenditureUsdc, input.policy.maxCapitalExpenditureUsdc)
      : exactAdd(input.objective.maxCapitalExpenditureUsdc, ZERO);
  const policyReserve = input.policy.minTreasuryReserveUsdc ?? ZERO;
  const effectiveReserve = maxUnits(input.objective.minTreasuryReserveUsdc, policyReserve);
  const effectiveSlippageBps =
    input.policy.maxSlippageBps !== null
      ? Math.min(input.objective.maxSlippageBps, input.policy.maxSlippageBps)
      : input.objective.maxSlippageBps;

  const recoveryInterpretation: ObjectiveInterpretation = {
    ...input.interpretation,
    currentlyAvailable: effectiveSpendable,
    alreadyCovered: exactSubFloorZero(input.objective.targetAmount, planningTargetShortfall),
    incrementalShortfall: planningTargetShortfall,
    maxExecutionCostUsdc: remainingExecutionBudgetUsdc,
    maxCapitalExpenditureUsdc: policyMaxCapEx,
    minTreasuryReserveUsdc: effectiveReserve,
    maxSlippageBps: effectiveSlippageBps,
    allowedFundingNetworks,
  };

  const recoverySnapshot: UnifiedFinancialWorldSnapshot = {
    ...input.snapshot,
    capturedAt: nowIso,
    policyVersion: input.policy.version,
    state: {
      ...input.snapshot.state,
      capturedAt: nowIso,
      policy: input.policy,
      settlementTotals: {
        ...input.snapshot.state.settlementTotals,
        observedBalance: reconstruction.verifiedSettlementBalance,
        availableCapital: effectiveSpendable,
        reservedCapital: reconstruction.reservedCapital,
        committedCapital: reconstruction.committedCapital,
        inFlightIncomingExcluded: reconstruction.inFlightCapitalExcluded,
        finalizedCapital: reconstruction.finalizedSettlement,
      },
    },
    evidence: {
      ...input.snapshot.evidence,
      records: input.snapshot.evidence.records.filter(
        (ev) => !invalidEvidenceIds.has(ev.evidenceId) && ev.eligibleForNewDecisions
      ),
      validEvidenceIds: input.snapshot.evidence.validEvidenceIds.filter(
        (id) => !invalidEvidenceIds.has(id)
      ),
    },
  };

  const rejectionNotes: string[] = [];
  let candidatePool: CandidateStrategyPlan[] = [];

  if (deps?.plannerFn) {
    const searchResult = await deps.plannerFn({
      snapshot: recoverySnapshot,
      interpretation: recoveryInterpretation,
    });
    if (searchResult.infeasibilityReasons.length > 0) {
      rejectionNotes.push(...searchResult.infeasibilityReasons);
    }
    if (searchResult.minimumFeasibilityChanges.length > 0) {
      rejectionNotes.push(...searchResult.minimumFeasibilityChanges);
    }
    candidatePool = filterAndOrderCandidates(
      searchResult,
      input.policy,
      remainingExecutionBudgetUsdc,
      remainingTimeSeconds,
      invalidEvidenceIds,
      maxAllowedNewFunding,
      input.snapshot.state.networkAvailability,
      nowMs,
      input.interpretation.priority,
      rejectionNotes
    );
  } else {
    const survivingPriors = (input.priorStrategies ?? []).filter(
      (ps) =>
        !invalidatedStrategySet.has(ps.strategyId) &&
        ps.feasible &&
        ps.category !== "no_action" &&
        ps.category !== "deferred_settlement" &&
        (maxAllowedNewFunding === null ||
          toBi(ps.incrementalFundingRequired) <= toBi(maxAllowedNewFunding))
    );
    candidatePool = survivingPriors;
  }

  let selectedOption: CandidateStrategyPlan | null = null;
  let selectedVerification: IndependentVerificationResult | null = null;

  for (const cand of candidatePool) {
    if (deps?.verifierFn) {
      const verification = await deps.verifierFn({
        strategy: cand,
        snapshot: recoverySnapshot,
        interpretation: recoveryInterpretation,
        nowIso,
      });
      if (!verification.executionEligible || verification.failedConstraints.length > 0) {
        rejectionNotes.push(
          `${cand.label}: failed independent verification (${verification.failedConstraints.join("; ") || "not executionEligible"}).`
        );
        continue;
      }
      selectedOption = cand;
      selectedVerification = verification;
      break;
    } else {
      selectedOption = cand;
      selectedVerification = null;
      break;
    }
  }

  // If in-flight capital exists alongside an uncovered portion, and no safe non-overlapping leg succeeded, wait for settlement first.
  if (!selectedOption && inFlightBi > ZERO_BI && toBi(uncoveredAfterInFlight) > ZERO_BI) {
    const deferred = buildZeroActionStrategy(
      input.objective,
      "deferred_settlement",
      "Wait for in-flight settlement before partial top-up",
      `No safe non-overlapping leg passed verification for uncovered ${uncoveredAfterInFlight}; wait for ${reconstruction.inFlightCapitalExcluded} in-flight capital first.`
    );
    return {
      reconstruction,
      recoveryMode: "wait_settlement",
      reconciledLateArrival: false,
      invalidatedStrategyIds,
      invalidatedAuthorizationIds,
      options: [deferred],
      selectedRecoveryOption: null,
      verification: null,
      blockedReason: null,
      actionableGuidance: [
        `Wait for in-flight capital (${reconstruction.inFlightCapitalExcluded}) before re-attempting the remaining uncovered ${uncoveredAfterInFlight}.`,
        ...rejectionNotes.slice(0, 3),
      ],
    };
  }

  if (!selectedOption) {
    const blockedReason =
      rejectionNotes[0] ??
      `No verified recovery strategy can satisfy remaining shortfall ${planningTargetShortfall} within current capital, budget, policy, and deadline constraints.`;
    return {
      reconstruction,
      recoveryMode: "blocked",
      reconciledLateArrival: false,
      invalidatedStrategyIds,
      invalidatedAuthorizationIds,
      options: candidatePool,
      selectedRecoveryOption: null,
      verification: null,
      blockedReason,
      actionableGuidance: buildBlockedGuidance(
        triggerSet,
        reconstruction,
        remainingExecutionBudgetUsdc,
        remainingTimeSeconds,
        input.policy,
        rejectionNotes
      ),
    };
  }

  // Determine exact recovery mode for the verified strategy without authorizing execution.
  const hasCoveringAuth = dbCtx.authorizations.some((auth) =>
    authorizationCoversStrategy(auth, selectedOption, input.policy, nowMs, invalidatedAuthSet)
  );
  const isPartialLocal =
    selectedOption.fundingMode === "partial" ||
    (selectedOption.category === "hedera_local" &&
      (toBi(selectedOption.estimatedSettlement) < shortfallBi || inFlightBi > ZERO_BI));
  const needsFreshAuthorization =
    input.policy.requireHumanApproval &&
    !hasCoveringAuth &&
    (triggerSet.has("policy_changes") ||
      (invalidatedAuthorizationIds.length > 0 &&
        dbCtx.authorizations.some((a) => a.strategyId === selectedOption.strategyId)));

  const recoveryMode: RecoveryPlan["recoveryMode"] = isPartialLocal
    ? "partial_local"
    : needsFreshAuthorization
      ? "request_authorization"
      : "replan_route";

  const guidance: string[] = [];
  if (recoveryMode === "partial_local") {
    guidance.push(
      `Execute partial/local recovery option "${selectedOption.label}" for ${selectedOption.estimatedSettlement} base units without duplicating external/in-flight legs.`
    );
  } else if (recoveryMode === "request_authorization") {
    guidance.push(
      `Request fresh human authorization under policy v${input.policy.version} for recovery strategy "${selectedOption.label}" (${selectedOption.incrementalFundingRequired} base units).`
    );
  } else {
    guidance.push(
      `Proceed with replanned recovery strategy "${selectedOption.label}" covering ${selectedOption.estimatedSettlement} of remaining ${planningTargetShortfall} shortfall.`
    );
  }
  if (input.policy.requireHumanApproval && !hasCoveringAuth && recoveryMode !== "request_authorization") {
    guidance.push(
      `Obtain human approval before executing "${selectedOption.label}" (requires fresh authorization under policy v${input.policy.version}).`
    );
  }
  if (toBi(reconstruction.sunkCostUsdc) > ZERO_BI) {
    guidance.push(
      `Prior confirmed sunk costs (${reconstruction.sunkCostUsdc} USDC) deducted from remaining execution fee budget (${remainingExecutionBudgetUsdc} USDC remaining).`
    );
  }

  return {
    reconstruction,
    recoveryMode,
    reconciledLateArrival: false,
    invalidatedStrategyIds,
    invalidatedAuthorizationIds,
    options: candidatePool,
    selectedRecoveryOption: selectedOption,
    verification: selectedVerification,
    blockedReason: null,
    actionableGuidance: guidance,
  };
}
