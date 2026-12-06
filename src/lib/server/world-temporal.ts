import "server-only";
import { ALL_MEMBERS, type Database, requireRole, StoreError, toRecord, transaction } from "@/lib/server/db";
import {
  exactAdd,
  exactSubFloorZero,
  nullableSubFloorZero,
  rescaleDecimalsFloor,
  resolveAssetIdentity,
} from "@/lib/server/world-model-math";
import type {
  BaseUnits,
  ExecutionOperationKind,
  IsoTimestamp,
  NetworkId,
  ObjectiveRecord,
  ObligationRecord,
} from "@/types/finance";
import type {
  CriticalPathAssessment,
  EvidenceIntelligenceSnapshot,
  ExecutableRouteCandidate,
  FinancialRiskSnapshot,
  FinancialStateSnapshot,
  FundingTimingComparison,
  FundingTimingMode,
  FundingTimingModeEvaluation,
  LiquidityBucketBreakdown,
  LiquidityTimelinePoint,
  MarketLiquiditySnapshot,
  OperationTimingNode,
  PrioritizedObligationAllocation,
  PrioritySchedulingSummary,
  RouteRiskAssessment,
  ScheduledFundingTranche,
  TemporalHorizonSnapshot,
} from "@/types/world-model";

const ZERO: BaseUnits = "0";
const ZERO_BI = BigInt(0);
const ONE_BI = BigInt(1);
const BPS_DENOM_BI = BigInt(10_000);
const SECONDS_PER_YEAR_BI = BigInt(31_536_000);
export const DEFAULT_OBLIGATION_PRIORITY = 50;
export const DEFAULT_CONTENTION_WINDOW_SECONDS = 300;
export const DEFAULT_SAFETY_BUFFER_SECONDS = 120;
export const DEFAULT_ANNUAL_OPPORTUNITY_RATE_BPS = 500;
export const DEFAULT_PREMATURE_LIQUIDATION_SPREAD_BPS = 15;

const PENDING_INCOMING_STATUSES = new Set([
  "source_submitted",
  "source_confirmed",
  "in_flight",
  "destination_confirmed",
]);

const INACTIVE_OBJECTIVE_STATUSES = new Set(["draft", "completed", "failed", "cancelled"]);

const TIMELINE_EVENT_ORDER: Record<LiquidityTimelinePoint["eventKind"], number> = {
  now: 0,
  quote_expiry: 1,
  evidence_expiry: 2,
  transfer_eta: 3,
  obligation_due: 4,
  objective_deadline: 5,
};

interface DbAllocationRow {
  id: string;
  walletId: string;
  walletRole: "settlement" | "funding" | "read_only";
  network: NetworkId;
  assetId: string;
  amount: BaseUnits;
  state: "reserved" | "committed" | "in_flight";
  obligationId: string | null;
  objectiveId: string | null;
  executionId: string | null;
}

interface DbTransferRow {
  id: string;
  objectiveId: string;
  sourceNetwork: NetworkId;
  destinationNetwork: NetworkId;
  sourceToken: string;
  destinationToken: string;
  amountIn: BaseUnits;
  minAmountOut: BaseUnits;
  status: string;
  quotePayload: Record<string, unknown>;
  recoveryContext: Record<string, unknown>;
  sourceConfirmedAt: IsoTimestamp | null;
  destinationConfirmedAt: IsoTimestamp | null;
  createdAt: IsoTimestamp;
}

interface DbAuthRow {
  id: string;
  objectiveId: string;
  strategyId: string;
  approvedOperations: ExecutionOperationKind[];
  maxAmountUsdc: BaseUnits;
  expiresAt: IsoTimestamp;
  revokedAt: IsoTimestamp | null;
}

interface TrackedEvidenceItem {
  evidenceId: string;
  expiresAt: IsoTimestamp | null;
  applicableNetworks: NetworkId[];
  applicableAssets: string[];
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

function divCeilBi(num: bigint, den: bigint): bigint {
  if (num <= ZERO_BI || den <= ZERO_BI) return ZERO_BI;
  return (num + den - ONE_BI) / den;
}

export function resolveObligationPriority(priority?: number | null): number {
  if (priority === undefined || priority === null) return DEFAULT_OBLIGATION_PRIORITY;
  if (typeof priority !== "number" || !Number.isFinite(priority) || !Number.isInteger(priority)) {
    throw new StoreError("invalid", "Obligation priority must be an integer between 1 and 100.");
  }
  if (priority < 1 || priority > 100) {
    throw new StoreError("invalid", "Obligation priority must be between 1 and 100.");
  }
  return priority;
}

export function sortObligationsByDeadlineAndPriority(obligations: ObligationRecord[]): ObligationRecord[] {
  return [...obligations].sort((a, b) => {
    const da = parseIsoMs(a.deadline, "obligation.deadline");
    const db = parseIsoMs(b.deadline, "obligation.deadline");
    if (da !== db) return da - db;
    const pa = resolveObligationPriority(a.priority);
    const pb = resolveObligationPriority(b.priority);
    if (pa !== pb) return pb - pa;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/**
 * Deterministic priority-aware obligation scheduler (Group 15).
 * Orders obligations by deadlineMs ASC, priority DESC, and within tight contention windows
 * protects highest-priority obligations first while surfacing any displaced lower-priority obligations.
 */
export function scheduleObligationsByPriority(input: {
  obligations: ObligationRecord[];
  currentlyAvailable: BaseUnits | null;
  effectiveReserve?: BaseUnits;
  extraUndeductedAllocations?: BaseUnits;
  unreservedByObligation?: Map<string, BaseUnits>;
  contentionWindowSeconds?: number;
  horizonMs?: number;
}): PrioritySchedulingSummary {
  const horizonMs = input.horizonMs ?? Number.POSITIVE_INFINITY;
  const contentionWindowSeconds = Math.max(
    0,
    Math.round(input.contentionWindowSeconds ?? DEFAULT_CONTENTION_WINDOW_SECONDS)
  );
  const contentionWindowMs = contentionWindowSeconds * 1000;
  const effectiveReserve = exactAdd(input.effectiveReserve ?? ZERO, ZERO);
  const extraUndeducted = exactAdd(input.extraUndeductedAllocations ?? ZERO, ZERO);

  const withinHorizon = sortObligationsByDeadlineAndPriority(
    input.obligations.filter(
      (ob) => ob.status === "active" && parseIsoMs(ob.deadline, "obligation.deadline") <= horizonMs
    )
  );

  // Partition sorted obligations into contention windows: any obligations within contentionWindowMs
  // of the window's earliest deadline compete for the same non-replenishable pool slice.
  interface WindowGroup {
    windowId: string;
    startMs: number;
    items: ObligationRecord[];
  }
  const windows: WindowGroup[] = [];
  for (const ob of withinHorizon) {
    const obMs = parseIsoMs(ob.deadline, "obligation.deadline");
    const current = windows[windows.length - 1];
    if (current && obMs - current.startMs <= contentionWindowMs) {
      current.items.push(ob);
    } else {
      windows.push({
        windowId: `win-${windows.length + 1}`,
        startMs: obMs,
        items: [ob],
      });
    }
  }

  for (const win of windows) {
    win.items.sort((a, b) => {
      const pa = resolveObligationPriority(a.priority);
      const pb = resolveObligationPriority(b.priority);
      if (pa !== pb) return pb - pa;
      const da = parseIsoMs(a.deadline, "obligation.deadline");
      const db = parseIsoMs(b.deadline, "obligation.deadline");
      if (da !== db) return da - db;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
  }

  const orderedObligationIds: string[] = [];
  const protectedObligationIds: string[] = [];
  const displacedObligationIds: string[] = [];
  const allocations: PrioritizedObligationAllocation[] = [];

  let remainingPool =
    input.currentlyAvailable !== null
      ? exactSubFloorZero(input.currentlyAvailable, exactAdd(effectiveReserve, extraUndeducted))
      : null;

  for (const win of windows) {
    const allocatedHigherInWindow: Array<{ id: string; priority: number }> = [];
    for (const ob of win.items) {
      orderedObligationIds.push(ob.id);
      const priority = resolveObligationPriority(ob.priority);
      const totalAmount = exactAdd(ob.amount, ZERO);
      const unreservedRequired = exactAdd(
        input.unreservedByObligation?.get(ob.id) ?? totalAmount,
        ZERO
      );
      const preReservedAmount = exactSubFloorZero(totalAmount, unreservedRequired);

      if (remainingPool === null) {
        allocations.push({
          obligationId: ob.id,
          name: ob.name,
          deadline: ob.deadline,
          priority,
          windowId: win.windowId,
          totalAmount,
          preReservedAmount,
          unreservedRequired,
          allocatedFromAvailable: ZERO,
          shortfallAmount: unreservedRequired,
          protectionStatus: "unobserved_balance",
          displaced: false,
          displacedByObligationIds: [],
        });
        continue;
      }

      const allocatedFromAvailable = minUnits(remainingPool, unreservedRequired);
      remainingPool = exactSubFloorZero(remainingPool, allocatedFromAvailable);
      const shortfallAmount = exactSubFloorZero(unreservedRequired, allocatedFromAvailable);

      const hasShortfall = toBi(shortfallAmount) > ZERO_BI;
      const displacingPeers = hasShortfall
        ? allocatedHigherInWindow
            .filter((prev) => prev.priority > priority || prev.priority === priority)
            .map((prev) => prev.id)
        : [];
      const displaced = hasShortfall && displacingPeers.length > 0;

      let protectionStatus: PrioritizedObligationAllocation["protectionStatus"];
      if (!hasShortfall) {
        protectionStatus = "protected";
        protectedObligationIds.push(ob.id);
      } else if (toBi(allocatedFromAvailable) > ZERO_BI) {
        protectionStatus = "partially_covered";
      } else {
        protectionStatus = "displaced";
      }

      if (displaced) {
        displacedObligationIds.push(ob.id);
      }
      if (toBi(allocatedFromAvailable) > ZERO_BI) {
        allocatedHigherInWindow.push({ id: ob.id, priority });
      }

      allocations.push({
        obligationId: ob.id,
        name: ob.name,
        deadline: ob.deadline,
        priority,
        windowId: win.windowId,
        totalAmount,
        preReservedAmount,
        unreservedRequired,
        allocatedFromAvailable,
        shortfallAmount,
        protectionStatus,
        displaced,
        displacedByObligationIds: displacingPeers,
      });
    }
  }

  return {
    orderedObligationIds,
    contentionWindowSeconds,
    protectedObligationIds,
    displacedObligationIds,
    allocations,
  };
}

export interface EvaluateFundingTimingInput {
  nowIso: IsoTimestamp;
  currentlyAvailable: BaseUnits | null;
  effectiveReserve?: BaseUnits;
  extraUndeductedAllocations?: BaseUnits;
  estimatedIncoming?: BaseUnits;
  incomingEtaMs?: number | null;
  obligations?: ObligationRecord[];
  unreservedByObligation?: Map<string, BaseUnits>;
  objective?: {
    id?: string;
    targetAmount: BaseUnits;
    deadline: IsoTimestamp;
    matchesSettlement?: boolean;
  } | null;
  liquidity?: MarketLiquiditySnapshot | null;
  routeCriticalPaths?: CriticalPathAssessment[];
  policy?: {
    maxPerOperationUsdc?: BaseUnits | null;
    maxDailySpendUsdc?: BaseUnits | null;
    maxExecutionCostUsdc?: BaseUnits | null;
    maxCapitalExpenditureUsdc?: BaseUnits | null;
    maxSlippageBps?: number | null;
  } | null;
  annualOpportunityRateBps?: number;
  prematureLiquidationSpreadBps?: number;
  safetyBufferSeconds?: number;
  defaultConservativeLeadSeconds?: number;
  defaultFeePerTrancheUsdc?: BaseUnits;
  defaultSlippageBps?: number;
  prioritySummary?: PrioritySchedulingSummary;
}

/**
 * Deterministic Funding Timing & Opportunity Cost Comparison (Group 14).
 * Compares `fund_immediately` vs `staged_funding` vs `wait_and_defer` across obligations,
 * objective targets, route delivery times, conservative latestSafeStartAt bounds, and policy caps.
 */
export function evaluateFundingTimingComparison(
  input: EvaluateFundingTimingInput
): FundingTimingComparison {
  const nowMs = parseIsoMs(input.nowIso, "nowIso");
  const evaluatedAt = new Date(nowMs).toISOString();
  const effectiveReserve = exactAdd(input.effectiveReserve ?? ZERO, ZERO);
  const extraUndeducted = exactAdd(input.extraUndeductedAllocations ?? ZERO, ZERO);
  const estimatedIncoming = exactAdd(input.estimatedIncoming ?? ZERO, ZERO);

  const annualOpportunityRateBps = Math.max(
    0,
    Math.round(input.annualOpportunityRateBps ?? DEFAULT_ANNUAL_OPPORTUNITY_RATE_BPS)
  );
  const safetyBufferSeconds = Math.max(
    0,
    Math.round(input.safetyBufferSeconds ?? DEFAULT_SAFETY_BUFFER_SECONDS)
  );

  const availableCandidates = (input.liquidity?.candidates ?? []).filter(
    (c) =>
      c.primaryStatus !== "unavailable" &&
      c.primaryStatus !== "unverified" &&
      (c.expiresAt === null || Date.parse(c.expiresAt) > nowMs)
  );
  const cpByRoute = new Map((input.routeCriticalPaths ?? []).map((cp) => [cp.routeId, cp]));

  let bestRoute: ExecutableRouteCandidate | null = null;
  let bestRouteCost = BigInt("999999999999999999");
  for (const cand of availableCandidates) {
    const cost = toBi(cand.costs.totalEstimatedCostUsdc ?? ZERO);
    const cp = cpByRoute.get(cand.routeId);
    const cpOk = !cp || cp.temporallyFeasibleConservative;
    const bestCp = bestRoute ? cpByRoute.get(bestRoute.routeId) : undefined;
    const bestCpOk = !bestCp || bestCp.temporallyFeasibleConservative;
    if (!bestRoute || (cpOk && !bestCpOk) || (cpOk === bestCpOk && cost < bestRouteCost)) {
      bestRoute = cand;
      bestRouteCost = cost;
    }
  }

  const estimatedFeePerTrancheUsdc = bestRoute?.costs.totalEstimatedCostUsdc
    ? exactAdd(bestRoute.costs.totalEstimatedCostUsdc, ZERO)
    : exactAdd(input.defaultFeePerTrancheUsdc ?? ZERO, ZERO);
  const estimatedSlippageBps = Math.max(
    0,
    Math.min(10_000, Math.round(bestRoute?.priceImpactBps ?? input.defaultSlippageBps ?? 0))
  );
  const bestCp = bestRoute ? cpByRoute.get(bestRoute.routeId) : undefined;
  const conservativeLeadSeconds = Math.max(
    0,
    Math.round(
      bestCp?.conservativeCriticalPathSeconds ??
        (bestRoute?.estimatedSettlementSeconds !== null &&
        bestRoute?.estimatedSettlementSeconds !== undefined
          ? Math.max(bestRoute.estimatedSettlementSeconds * 2, bestRoute.estimatedSettlementSeconds + 60)
          : input.defaultConservativeLeadSeconds ?? 300)
    )
  );
  const prematureLiquidationSpreadBps = Math.max(
    0,
    Math.round(
      input.prematureLiquidationSpreadBps ??
        Math.max(DEFAULT_PREMATURE_LIQUIDATION_SPREAD_BPS, estimatedSlippageBps)
    )
  );

  const assumptions = {
    annualOpportunityRateBps,
    prematureLiquidationSpreadBps,
    conservativeLeadSeconds,
    safetyBufferSeconds,
    estimatedFeePerTrancheUsdc,
    estimatedSlippageBps,
  };

  const makeBlockedMode = (mode: FundingTimingMode, reason: string): FundingTimingModeEvaluation => ({
    mode,
    feasible: false,
    immediateFundingAmountUsdc: ZERO,
    deferredFundingAmountUsdc: ZERO,
    executionFeeUsdc: ZERO,
    estimatedSlippageUsdc: ZERO,
    holdingYieldOrSlippageCostUsdc: ZERO,
    opportunityCostUsdc: ZERO,
    expectedCostUsdc: ZERO,
    avoidedPrematureLiquidationUsdc: ZERO,
    trancheCount: 0,
    tranches: [],
    infeasibilityReasons: [reason],
    rationale: reason,
  });

  if (input.currentlyAvailable === null) {
    const msg =
      "Settlement balance observation is missing or unverified; cannot safely quantify shortfall or defer/execute conversion.";
    return {
      evaluatedAt,
      recommendedTimingMode: "wait_and_defer",
      recommendedRationale: `Fail-closed hold: ${msg}`,
      currentlyAvailableUsdc: null,
      effectiveReserveUsdc: effectiveReserve,
      cumulativeHorizonShortfallUsdc: null,
      deferralSafetyMarginSeconds: null,
      assumptions,
      modes: {
        fund_immediately: makeBlockedMode("fund_immediately", msg),
        staged_funding: makeBlockedMode("staged_funding", msg),
        wait_and_defer: makeBlockedMode("wait_and_defer", msg),
      },
    };
  }

  const currentlyAvailable = exactAdd(input.currentlyAvailable, ZERO);
  const objMatches = input.objective ? input.objective.matchesSettlement !== false : false;
  const horizonMs =
    input.objective && objMatches
      ? parseIsoMs(input.objective.deadline, "objective.deadline")
      : Number.POSITIVE_INFINITY;

  const prioritySummary =
    input.prioritySummary ??
    scheduleObligationsByPriority({
      obligations: input.obligations ?? [],
      currentlyAvailable,
      effectiveReserve,
      extraUndeductedAllocations: extraUndeducted,
      unreservedByObligation: input.unreservedByObligation,
      contentionWindowSeconds: Math.max(DEFAULT_CONTENTION_WINDOW_SECONDS, conservativeLeadSeconds),
      horizonMs,
    });

  // Track exact free spendable liquidity above reserve and extra encumbered allocations.
  const floorTotal = exactAdd(effectiveReserve, extraUndeducted);
  const immediateReserveDeficit = exactSubFloorZero(floorTotal, currentlyAvailable);
  let remainingFree = exactSubFloorZero(currentlyAvailable, floorTotal);

  interface RawDemandCheckpoint {
    dueAtMs: number;
    dueAtIso: IsoTimestamp;
    obligationIds: string[];
    includesObjectiveTarget: boolean;
    shortfallBi: bigint;
    priority: number;
  }

  const checkpointsByTs = new Map<number, RawDemandCheckpoint>();
  const addDemandCheckpoint = (
    dueAtMs: number,
    dueAtIso: IsoTimestamp,
    requiredAmount: BaseUnits,
    obligationId: string | null,
    includesObjectiveTarget: boolean,
    priority: number
  ) => {
    const reqBi = toBi(requiredAmount);
    if (reqBi <= ZERO_BI) return;
    const freeBi = toBi(remainingFree);
    const coveredBi = reqBi <= freeBi ? reqBi : freeBi;
    remainingFree = (freeBi - coveredBi).toString();
    const shortfallBi = reqBi - coveredBi;
    if (shortfallBi <= ZERO_BI) return;

    const existing = checkpointsByTs.get(dueAtMs);
    if (existing) {
      existing.shortfallBi += shortfallBi;
      if (obligationId && !existing.obligationIds.includes(obligationId)) {
        existing.obligationIds.push(obligationId);
      }
      if (includesObjectiveTarget) existing.includesObjectiveTarget = true;
      if (priority > existing.priority) existing.priority = priority;
    } else {
      checkpointsByTs.set(dueAtMs, {
        dueAtMs,
        dueAtIso,
        obligationIds: obligationId ? [obligationId] : [],
        includesObjectiveTarget,
        shortfallBi,
        priority,
      });
    }
  };

  if (toBi(immediateReserveDeficit) > ZERO_BI) {
    checkpointsByTs.set(nowMs, {
      dueAtMs: nowMs,
      dueAtIso: evaluatedAt,
      obligationIds: [],
      includesObjectiveTarget: false,
      shortfallBi: toBi(immediateReserveDeficit),
      priority: 100,
    });
  }

  for (const alloc of prioritySummary.allocations) {
    const obMs = parseIsoMs(alloc.deadline, "obligation.deadline");
    addDemandCheckpoint(
      obMs,
      new Date(obMs).toISOString(),
      alloc.unreservedRequired,
      alloc.obligationId,
      false,
      alloc.priority
    );
  }

  if (input.objective && objMatches) {
    const objMs = parseIsoMs(input.objective.deadline, "objective.deadline");
    addDemandCheckpoint(
      objMs,
      new Date(objMs).toISOString(),
      input.objective.targetAmount,
      null,
      true,
      100
    );
  }

  const sortedCheckpoints = Array.from(checkpointsByTs.values()).sort((a, b) => a.dueAtMs - b.dueAtMs);
  const cumulativeShortfallBi = sortedCheckpoints.reduce((acc, cp) => acc + cp.shortfallBi, ZERO_BI);
  const cumulativeShortfallUsdc = cumulativeShortfallBi.toString();

  const leadPlusBufferMs = (conservativeLeadSeconds + safetyBufferSeconds) * 1000;
  const tranches: ScheduledFundingTranche[] = sortedCheckpoints.map((cp, idx) => {
    const latestSafeStartMs = cp.dueAtMs - leadPlusBufferMs;
    const deferrableSeconds = Math.max(0, Math.floor((latestSafeStartMs - nowMs) / 1000));
    const executeImmediately = latestSafeStartMs <= nowMs;
    return {
      trancheId: `tranche-${idx + 1}`,
      obligationIds: cp.obligationIds,
      includesObjectiveTarget: cp.includesObjectiveTarget,
      amountUsdc: cp.shortfallBi.toString(),
      dueAt: cp.dueAtIso,
      latestSafeStartAt: new Date(latestSafeStartMs).toISOString(),
      leadTimeSeconds: conservativeLeadSeconds,
      safetyBufferSeconds,
      deferrableSeconds,
      executeImmediately,
      priority: cp.priority,
    };
  });

  const computePrematureOpportunityCost = (amountBi: bigint, deferrableSec: number): bigint => {
    if (amountBi <= ZERO_BI || deferrableSec <= 0) return ZERO_BI;
    const yieldCost = divCeilBi(
      amountBi * BigInt(annualOpportunityRateBps) * BigInt(deferrableSec),
      BPS_DENOM_BI * SECONDS_PER_YEAR_BI
    );
    const spreadCost = divCeilBi(amountBi * BigInt(prematureLiquidationSpreadBps), BPS_DENOM_BI);
    return yieldCost + spreadCost;
  };

  const computeSlippageCost = (amountBi: bigint): bigint =>
    divCeilBi(amountBi * BigInt(estimatedSlippageBps), BPS_DENOM_BI);

  const feePerTrancheBi = toBi(estimatedFeePerTrancheUsdc);
  const maxDailySpendBi = input.policy?.maxDailySpendUsdc ? toBi(input.policy.maxDailySpendUsdc) : null;
  const maxCapExBi = input.policy?.maxCapitalExpenditureUsdc
    ? toBi(input.policy.maxCapitalExpenditureUsdc)
    : null;
  const maxExecCostBi = input.policy?.maxExecutionCostUsdc
    ? toBi(input.policy.maxExecutionCostUsdc)
    : null;

  const anyUnreachableDeadline = tranches.some(
    (t) => nowMs + conservativeLeadSeconds * 1000 > Date.parse(t.dueAt)
  );
  const unreachableMsg =
    "Conservative execution lead time exceeds remaining time before at least one due commitment.";

  // Covered exposure (available liquidity protecting near-term/horizon obligations without unnecessary conversion).
  const coveredCommitmentTotalBi =
    prioritySummary.allocations.reduce((acc, a) => acc + toBi(a.allocatedFromAvailable), ZERO_BI) +
    (input.objective && objMatches ? minUnitsBi(toBi(input.objective.targetAmount), toBi(currentlyAvailable)) : ZERO_BI);

  // 1. Evaluate `fund_immediately`
  let fundImmEval: FundingTimingModeEvaluation;
  if (cumulativeShortfallBi === ZERO_BI) {
    fundImmEval = {
      mode: "fund_immediately",
      feasible: true,
      immediateFundingAmountUsdc: ZERO,
      deferredFundingAmountUsdc: ZERO,
      executionFeeUsdc: ZERO,
      estimatedSlippageUsdc: ZERO,
      holdingYieldOrSlippageCostUsdc: ZERO,
      opportunityCostUsdc: ZERO,
      expectedCostUsdc: ZERO,
      avoidedPrematureLiquidationUsdc: ZERO,
      trancheCount: 0,
      tranches: [],
      infeasibilityReasons: [],
      rationale: "Horizon shortfall is 0; immediate funding raises 0 additional capital.",
    };
  } else {
    const immInfeasible: string[] = [];
    if (anyUnreachableDeadline) immInfeasible.push(unreachableMsg);
    if (maxDailySpendBi !== null && cumulativeShortfallBi > maxDailySpendBi) {
      immInfeasible.push(
        `Immediate lump-sum funding (${cumulativeShortfallUsdc}) exceeds maxDailySpendUsdc (${maxDailySpendBi.toString()}).`
      );
    }
    if (maxCapExBi !== null && cumulativeShortfallBi > maxCapExBi) {
      immInfeasible.push(
        `Immediate lump-sum funding (${cumulativeShortfallUsdc}) exceeds maxCapitalExpenditureUsdc (${maxCapExBi.toString()}).`
      );
    }
    if (maxExecCostBi !== null && feePerTrancheBi > maxExecCostBi) {
      immInfeasible.push(
        `Estimated execution fee (${feePerTrancheBi.toString()}) exceeds maxExecutionCostUsdc (${maxExecCostBi.toString()}).`
      );
    }

    const immSlipBi = computeSlippageCost(cumulativeShortfallBi);
    const immOppBi = tranches.reduce(
      (acc, t) => acc + computePrematureOpportunityCost(toBi(t.amountUsdc), t.deferrableSeconds),
      ZERO_BI
    );
    const immTotalBi = feePerTrancheBi + immSlipBi + immOppBi;

    const earliestDue = tranches[0]?.dueAt ?? evaluatedAt;
    const immTranche: ScheduledFundingTranche = {
      trancheId: "tranche-immediate-all",
      obligationIds: Array.from(new Set(tranches.flatMap((t) => t.obligationIds))),
      includesObjectiveTarget: tranches.some((t) => t.includesObjectiveTarget),
      amountUsdc: cumulativeShortfallUsdc,
      dueAt: earliestDue,
      latestSafeStartAt: evaluatedAt,
      leadTimeSeconds: conservativeLeadSeconds,
      safetyBufferSeconds,
      deferrableSeconds: 0,
      executeImmediately: true,
      priority: Math.max(...tranches.map((t) => t.priority), DEFAULT_OBLIGATION_PRIORITY),
    };

    fundImmEval = {
      mode: "fund_immediately",
      feasible: immInfeasible.length === 0,
      immediateFundingAmountUsdc: cumulativeShortfallUsdc,
      deferredFundingAmountUsdc: ZERO,
      executionFeeUsdc: feePerTrancheBi.toString(),
      estimatedSlippageUsdc: immSlipBi.toString(),
      holdingYieldOrSlippageCostUsdc: immOppBi.toString(),
      opportunityCostUsdc: immOppBi.toString(),
      expectedCostUsdc: immTotalBi.toString(),
      avoidedPrematureLiquidationUsdc: ZERO,
      trancheCount: 1,
      tranches: [immTranche],
      infeasibilityReasons: immInfeasible,
      rationale:
        immInfeasible.length === 0
          ? `Raises full cumulative shortfall (${cumulativeShortfallUsdc}) at T=0; incurs immediate slippage (${immSlipBi.toString()}) + premature liquidation opportunity cost (${immOppBi.toString()}).`
          : immInfeasible.join(" "),
    };
  }

  // 2. Evaluate `staged_funding`
  let stagedEval: FundingTimingModeEvaluation;
  if (cumulativeShortfallBi === ZERO_BI) {
    stagedEval = {
      mode: "staged_funding",
      feasible: true,
      immediateFundingAmountUsdc: ZERO,
      deferredFundingAmountUsdc: ZERO,
      executionFeeUsdc: ZERO,
      estimatedSlippageUsdc: ZERO,
      holdingYieldOrSlippageCostUsdc: ZERO,
      opportunityCostUsdc: ZERO,
      expectedCostUsdc: ZERO,
      avoidedPrematureLiquidationUsdc: coveredCommitmentTotalBi.toString(),
      trancheCount: 0,
      tranches: [],
      infeasibilityReasons: [],
      rationale: "Existing liquid balance covers all within-horizon commitments without raising additional tranches.",
    };
  } else {
    const immTranches = tranches.filter((t) => t.executeImmediately);
    const defTranches = tranches.filter((t) => !t.executeImmediately);
    const immAmtBi = immTranches.reduce((acc, t) => acc + toBi(t.amountUsdc), ZERO_BI);
    const defAmtBi = defTranches.reduce((acc, t) => acc + toBi(t.amountUsdc), ZERO_BI);
    const stagedInfeasible: string[] = [];
    if (anyUnreachableDeadline) stagedInfeasible.push(unreachableMsg);
    if (maxExecCostBi !== null && feePerTrancheBi > maxExecCostBi) {
      stagedInfeasible.push(
        `Per-tranche execution fee (${feePerTrancheBi.toString()}) exceeds maxExecutionCostUsdc (${maxExecCostBi.toString()}).`
      );
    }
    // Check per-tranche daily spend limit if all deferred tranches fall into separate windows vs single day.
    if (maxDailySpendBi !== null && immAmtBi > maxDailySpendBi) {
      stagedInfeasible.push(
        `Immediate staged tranche (${immAmtBi.toString()}) exceeds maxDailySpendUsdc (${maxDailySpendBi.toString()}).`
      );
    }
    for (const tr of defTranches) {
      if (maxCapExBi !== null && toBi(tr.amountUsdc) > maxCapExBi) {
        stagedInfeasible.push(
          `Staged tranche ${tr.trancheId} (${tr.amountUsdc}) exceeds maxCapitalExpenditureUsdc (${maxCapExBi.toString()}).`
        );
      }
    }

    const stagedFeeBi = feePerTrancheBi * BigInt(tranches.length);
    const stagedSlipBi = computeSlippageCost(cumulativeShortfallBi);
    // Deferred tranches execute at their latestSafeStartAt, avoiding premature liquidation spread and limiting carry
    // only to the lead + safety buffer window before dueAt.
    const leadHoldSec = conservativeLeadSeconds + safetyBufferSeconds;
    const stagedOppBi = defTranches.reduce(
      (acc, t) =>
        acc +
        divCeilBi(
          toBi(t.amountUsdc) * BigInt(annualOpportunityRateBps) * BigInt(leadHoldSec),
          BPS_DENOM_BI * SECONDS_PER_YEAR_BI
        ),
      ZERO_BI
    );
    const stagedTotalBi = stagedFeeBi + stagedSlipBi + stagedOppBi;

    stagedEval = {
      mode: "staged_funding",
      feasible: stagedInfeasible.length === 0,
      immediateFundingAmountUsdc: immAmtBi.toString(),
      deferredFundingAmountUsdc: defAmtBi.toString(),
      executionFeeUsdc: stagedFeeBi.toString(),
      estimatedSlippageUsdc: stagedSlipBi.toString(),
      holdingYieldOrSlippageCostUsdc: stagedOppBi.toString(),
      opportunityCostUsdc: stagedOppBi.toString(),
      expectedCostUsdc: stagedTotalBi.toString(),
      avoidedPrematureLiquidationUsdc: defAmtBi.toString(),
      trancheCount: tranches.length,
      tranches,
      infeasibilityReasons: stagedInfeasible,
      rationale:
        stagedInfeasible.length === 0
          ? `Reserves liquid buffer for near-term obligations; executes ${immAmtBi.toString()} immediately and schedules ${defTranches.length} deferred tranche(s) totaling ${defAmtBi.toString()} before latestSafeStartAt, avoiding premature liquidation.`
          : stagedInfeasible.join(" "),
    };
  }

  // 3. Evaluate `wait_and_defer`
  const earliestTranche = tranches[0] ?? null;
  const deferralSafetyMarginSeconds = earliestTranche
    ? earliestTranche.deferrableSeconds
    : input.objective && objMatches
      ? Math.floor(
          (parseIsoMs(input.objective.deadline, "objective.deadline") - nowMs) / 1000 -
            (conservativeLeadSeconds + safetyBufferSeconds)
        )
      : null;

  let waitEval: FundingTimingModeEvaluation;
  if (cumulativeShortfallBi === ZERO_BI) {
    const avoidedCovered =
      toBi(currentlyAvailable) > ZERO_BI && coveredCommitmentTotalBi > ZERO_BI
        ? coveredCommitmentTotalBi
        : toBi(input.objective && objMatches ? input.objective.targetAmount : ZERO);
    waitEval = {
      mode: "wait_and_defer",
      feasible: true,
      immediateFundingAmountUsdc: ZERO,
      deferredFundingAmountUsdc: ZERO,
      executionFeeUsdc: ZERO,
      estimatedSlippageUsdc: ZERO,
      holdingYieldOrSlippageCostUsdc: ZERO,
      opportunityCostUsdc: ZERO,
      expectedCostUsdc: ZERO,
      avoidedPrematureLiquidationUsdc: avoidedCovered.toString(),
      trancheCount: 0,
      tranches: [],
      infeasibilityReasons: [],
      rationale:
        "currentlyAvailable fully covers near-term and horizon commitments plus reserve floor; deferring avoids zero-benefit conversion fees and slippage.",
    };
  } else {
    const waitReasons: string[] = [];
    if (toBi(immediateReserveDeficit) > ZERO_BI) {
      waitReasons.push("Immediate reserve/allocation deficit exists at T=0.");
    }
    if (earliestTranche && earliestTranche.executeImmediately) {
      waitReasons.push(
        `First uncovered shortfall (${earliestTranche.amountUsdc} due ${earliestTranche.dueAt}) has already reached or passed latestSafeStartAt (${earliestTranche.latestSafeStartAt}).`
      );
    }
    if (deferralSafetyMarginSeconds !== null && deferralSafetyMarginSeconds <= 0) {
      waitReasons.push("Remaining safety margin does not allow safe deferral without violating latestSafeStartAt.");
    }
    const waitFeasible = waitReasons.length === 0;
    const incomingCoversByStart =
      waitFeasible &&
      toBi(estimatedIncoming) >= cumulativeShortfallBi &&
      input.incomingEtaMs !== undefined &&
      input.incomingEtaMs !== null &&
      earliestTranche !== null &&
      input.incomingEtaMs <= Date.parse(earliestTranche.latestSafeStartAt);

    waitEval = {
      mode: "wait_and_defer",
      feasible: waitFeasible,
      immediateFundingAmountUsdc: ZERO,
      deferredFundingAmountUsdc: cumulativeShortfallUsdc,
      executionFeeUsdc: ZERO,
      estimatedSlippageUsdc: ZERO,
      holdingYieldOrSlippageCostUsdc: ZERO,
      opportunityCostUsdc: ZERO,
      expectedCostUsdc: ZERO,
      avoidedPrematureLiquidationUsdc: waitFeasible ? cumulativeShortfallUsdc : ZERO,
      trancheCount: 0,
      tranches: [],
      infeasibilityReasons: waitReasons,
      rationale: waitFeasible
        ? incomingCoversByStart
          ? `Immediate obligations covered and ${deferralSafetyMarginSeconds}s safety margin remains before latestSafeStartAt while estimated incoming transfer arrives in time; defer immediate conversion.`
          : `Immediate obligations covered with ${deferralSafetyMarginSeconds}s deferral margin before earliest latestSafeStartAt (${earliestTranche?.latestSafeStartAt}); safe to hold off immediate liquidation at T=0.`
        : waitReasons.join(" "),
    };
  }

  // Deterministic recommendation rule across the 3 modes:
  let recommendedTimingMode: FundingTimingMode;
  let recommendedRationale: string;

  if (cumulativeShortfallBi === ZERO_BI) {
    recommendedTimingMode = "wait_and_defer";
    recommendedRationale = waitEval.rationale;
  } else {
    const deferredCount = stagedEval.tranches.filter((t) => !t.executeImmediately).length;
    const incomingCoversBeforeStart =
      waitEval.feasible &&
      toBi(estimatedIncoming) >= cumulativeShortfallBi &&
      input.incomingEtaMs !== undefined &&
      input.incomingEtaMs !== null &&
      earliestTranche !== null &&
      input.incomingEtaMs <= Date.parse(earliestTranche.latestSafeStartAt);

    if (incomingCoversBeforeStart && deferredCount <= 1) {
      recommendedTimingMode = "wait_and_defer";
      recommendedRationale = waitEval.rationale;
    } else if (
      stagedEval.feasible &&
      deferredCount > 0 &&
      (!fundImmEval.feasible || toBi(stagedEval.expectedCostUsdc) <= toBi(fundImmEval.expectedCostUsdc))
    ) {
      recommendedTimingMode = "staged_funding";
      recommendedRationale = stagedEval.rationale;
    } else if (fundImmEval.feasible) {
      recommendedTimingMode = "fund_immediately";
      recommendedRationale = fundImmEval.rationale;
    } else if (stagedEval.feasible) {
      recommendedTimingMode = "staged_funding";
      recommendedRationale = stagedEval.rationale;
    } else if (waitEval.feasible) {
      recommendedTimingMode = "wait_and_defer";
      recommendedRationale = waitEval.rationale;
    } else {
      recommendedTimingMode = "fund_immediately";
      recommendedRationale =
        "No timing mode satisfies all conservative deadline and policy constraints; immediate remediation or abstention required.";
    }
  }

  return {
    evaluatedAt,
    recommendedTimingMode,
    recommendedRationale,
    currentlyAvailableUsdc: currentlyAvailable,
    effectiveReserveUsdc: effectiveReserve,
    cumulativeHorizonShortfallUsdc: cumulativeShortfallUsdc,
    deferralSafetyMarginSeconds,
    assumptions,
    modes: {
      fund_immediately: fundImmEval,
      staged_funding: stagedEval,
      wait_and_defer: waitEval,
    },
  };
}

function minUnitsBi(a: bigint, b: bigint): bigint {
  return a <= b ? a : b;
}

function parseIsoMs(iso: string, label: string): number {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) {
    throw new StoreError("invalid", `Invalid ${label} timestamp.`);
  }
  return ms;
}

/**
 * Topological longest-path Critical Path Method (CPM) over an arbitrary DAG of financial operations.
 * Parallel branches are resolved via max-predecessor finish times (never double-counted), while sequential
 * dependencies accumulate exact expected and conservative durations and validate input expiries at step start.
 */
export function computeOperationCriticalPath(input: {
  routeId: string;
  nodes: OperationTimingNode[];
  deadlineIso: string;
  nowIso: string;
}): CriticalPathAssessment {
  const routeId = input.routeId?.trim();
  if (!routeId) {
    throw new StoreError("invalid", "Route identifier is required for critical path calculation.");
  }
  const nowMs = parseIsoMs(input.nowIso, "nowIso");
  const deadlineMs = parseIsoMs(input.deadlineIso, "deadlineIso");
  const remainingTimeSeconds = (deadlineMs - nowMs) / 1000;

  if (input.nodes.length === 0) {
    return {
      routeId,
      expectedCriticalPathSeconds: 0,
      conservativeCriticalPathSeconds: 0,
      remainingTimeSeconds,
      latestSafeStartAt: new Date(deadlineMs).toISOString(),
      expectedRemainingSlackSeconds: remainingTimeSeconds,
      conservativeRemainingSlackSeconds: remainingTimeSeconds,
      temporallyFeasibleExpected: remainingTimeSeconds >= 0,
      temporallyFeasibleConservative: remainingTimeSeconds >= 0,
      expiredInputsAtExecution: [],
      criticalNodeIds: [],
    };
  }

  const nodeMap = new Map<string, OperationTimingNode>();
  const uniqueDeps = new Map<string, string[]>();
  const dependents = new Map<string, string[]>();
  const inDegree = new Map<string, number>();

  for (const node of input.nodes) {
    const id = node.nodeId?.trim();
    if (!id) throw new StoreError("invalid", "Operation timing nodeId is required.");
    if (nodeMap.has(id)) throw new StoreError("invalid", `Duplicate operation timing nodeId: ${id}.`);
    if (!Number.isFinite(node.expectedSeconds) || node.expectedSeconds < 0) {
      throw new StoreError("invalid", `Invalid expectedSeconds for node ${id}.`);
    }
    if (!Number.isFinite(node.conservativeSeconds) || node.conservativeSeconds < 0) {
      throw new StoreError("invalid", `Invalid conservativeSeconds for node ${id}.`);
    }
    if (node.expiresAt !== undefined && node.expiresAt !== null) {
      parseIsoMs(node.expiresAt, `node ${id} expiresAt`);
    }
    nodeMap.set(id, node);
    dependents.set(id, []);
  }

  for (const node of input.nodes) {
    const id = node.nodeId.trim();
    const deduped = Array.from(new Set(node.dependsOn.map((d) => d.trim())));
    for (const dep of deduped) {
      if (dep === id) throw new StoreError("invalid", `Self-dependency on node ${id}.`);
      if (!nodeMap.has(dep)) {
        throw new StoreError("invalid", `Unknown dependency ${dep} referenced by node ${id}.`);
      }
      dependents.get(dep)!.push(id);
    }
    uniqueDeps.set(id, deduped);
    inDegree.set(id, deduped.length);
  }

  const queue: string[] = [];
  for (const node of input.nodes) {
    const id = node.nodeId.trim();
    if (inDegree.get(id) === 0) queue.push(id);
  }

  const topoOrder: string[] = [];
  for (let head = 0; head < queue.length; head++) {
    const u = queue[head];
    topoOrder.push(u);
    for (const v of dependents.get(u)!) {
      const nextDeg = inDegree.get(v)! - 1;
      inDegree.set(v, nextDeg);
      if (nextDeg === 0) queue.push(v);
    }
  }

  if (topoOrder.length !== input.nodes.length) {
    throw new StoreError("invalid", `Operation timing graph for route ${routeId} contains a cycle.`);
  }

  const esExp = new Map<string, number>();
  const efExp = new Map<string, number>();
  const esCons = new Map<string, number>();
  const efCons = new Map<string, number>();
  const consDuration = new Map<string, number>();

  for (const id of topoOrder) {
    const node = nodeMap.get(id)!;
    const deps = uniqueDeps.get(id)!;
    const expDur = node.expectedSeconds;
    const consDur = Math.max(expDur, node.conservativeSeconds);

    const startExp = deps.length === 0 ? 0 : Math.max(...deps.map((d) => efExp.get(d)!));
    const startCons = deps.length === 0 ? 0 : Math.max(...deps.map((d) => efCons.get(d)!));

    esExp.set(id, startExp);
    efExp.set(id, startExp + expDur);
    esCons.set(id, startCons);
    efCons.set(id, startCons + consDur);
    consDuration.set(id, consDur);
  }

  const expectedCriticalPathSeconds = Math.max(0, ...topoOrder.map((id) => efExp.get(id)!));
  const conservativeCriticalPathSeconds = Math.max(0, ...topoOrder.map((id) => efCons.get(id)!));

  const lsCons = new Map<string, number>();
  for (let i = topoOrder.length - 1; i >= 0; i--) {
    const id = topoOrder[i];
    const outs = dependents.get(id)!;
    const lf =
      outs.length === 0
        ? conservativeCriticalPathSeconds
        : Math.min(...outs.map((child) => lsCons.get(child)!));
    lsCons.set(id, lf - consDuration.get(id)!);
  }

  const hasPositiveWork = topoOrder.some(
    (id) => consDuration.get(id)! > 0 || nodeMap.get(id)!.expectedSeconds > 0
  );
  const criticalNodeIds = topoOrder.filter((id) => {
    const floatSec = lsCons.get(id)! - esCons.get(id)!;
    if (Math.abs(floatSec) > 1e-9) return false;
    if (!hasPositiveWork) return true;
    return (
      consDuration.get(id)! > 0 ||
      (dependents.get(id)!.length > 0 && uniqueDeps.get(id)!.length > 0)
    );
  });

  const expiredInputsAtExecution: string[] = [];
  let anyExpiredExpected = false;
  for (const id of topoOrder) {
    const node = nodeMap.get(id)!;
    if (node.expiresAt === undefined || node.expiresAt === null) continue;
    const expMs = Date.parse(node.expiresAt);
    const scheduledExpectedStartMs = nowMs + esExp.get(id)! * 1000;
    const scheduledConservativeStartMs = nowMs + esCons.get(id)! * 1000;
    if (expMs <= scheduledExpectedStartMs) {
      anyExpiredExpected = true;
    }
    if (expMs <= scheduledConservativeStartMs) {
      expiredInputsAtExecution.push(id);
    }
  }

  const latestSafeStartAt = new Date(
    deadlineMs - Math.ceil(conservativeCriticalPathSeconds * 1000)
  ).toISOString();
  const expectedRemainingSlackSeconds = remainingTimeSeconds - expectedCriticalPathSeconds;
  const conservativeRemainingSlackSeconds = remainingTimeSeconds - conservativeCriticalPathSeconds;

  return {
    routeId,
    expectedCriticalPathSeconds,
    conservativeCriticalPathSeconds,
    remainingTimeSeconds,
    latestSafeStartAt,
    expectedRemainingSlackSeconds,
    conservativeRemainingSlackSeconds,
    temporallyFeasibleExpected: expectedRemainingSlackSeconds >= 0 && !anyExpiredExpected,
    temporallyFeasibleConservative:
      conservativeRemainingSlackSeconds >= 0 && expiredInputsAtExecution.length === 0,
    expiredInputsAtExecution,
    criticalNodeIds,
  };
}

function nominalOpDurations(kind: ExecutionOperationKind): { expected: number; conservative: number } {
  switch (kind) {
    case "local-swap":
      return { expected: 6, conservative: 15 };
    case "settlement-transfer":
      return { expected: 4, conservative: 10 };
    case "uniswap-swap":
      return { expected: 15, conservative: 35 };
    case "cross-chain-transfer":
      return { expected: 180, conservative: 420 };
  }
}

function buildRouteTimingNodes(
  candidate: ExecutableRouteCandidate,
  riskAssessment: RouteRiskAssessment | undefined,
  evidenceItems: TrackedEvidenceItem[],
  authorizations: DbAuthRow[]
): OperationTimingNode[] {
  const ops: ExecutionOperationKind[] =
    candidate.operations.length > 0
      ? candidate.operations
      : candidate.category === "hedera_local"
        ? ["local-swap"]
        : candidate.category === "mixed"
          ? ["local-swap", "uniswap-swap", "cross-chain-transfer", "settlement-transfer"]
          : ["uniswap-swap", "cross-chain-transfer", "local-swap"];

  const rawNodes: OperationTimingNode[] = [];
  let approvalNodeId: string | null = null;
  if (candidate.approvalRequired) {
    approvalNodeId = `${candidate.routeId}:preflight:approval`;
    rawNodes.push({
      nodeId: approvalNodeId,
      label: "Token allowance approval",
      dependsOn: [],
      expectedSeconds: 12,
      conservativeSeconds: 25,
    });
  }

  let associationNodeId: string | null = null;
  if (!candidate.associationSatisfied) {
    associationNodeId = `${candidate.routeId}:preflight:hts-association`;
    rawNodes.push({
      nodeId: associationNodeId,
      label: "Hedera HTS token association",
      dependsOn: [],
      expectedSeconds: 5,
      conservativeSeconds: 12,
    });
  }

  const isParallelMixed =
    candidate.category === "mixed" &&
    ops[0] === "local-swap" &&
    (ops.includes("uniswap-swap") || ops.includes("cross-chain-transfer"));

  const opNodeIds: string[] = [];
  let localBranchTail: string | null = null;
  let crossBranchTail: string | null = null;
  let approvalAttached = false;
  let associationAttached = false;

  ops.forEach((kind, idx) => {
    const nodeId = `${candidate.routeId}:op:${idx}:${kind}`;
    const nominal = nominalOpDurations(kind);
    const deps: string[] = [];

    if (isParallelMixed && idx === 0 && kind === "local-swap") {
      if (associationNodeId) {
        deps.push(associationNodeId);
        associationAttached = true;
      }
      localBranchTail = nodeId;
    } else if (isParallelMixed && kind === "settlement-transfer" && idx === ops.length - 1) {
      if (localBranchTail) deps.push(localBranchTail);
      if (crossBranchTail) deps.push(crossBranchTail);
    } else {
      const prevTail = isParallelMixed ? crossBranchTail : opNodeIds[idx - 1] ?? null;
      if (prevTail) deps.push(prevTail);
      if (!approvalAttached && approvalNodeId && (kind === "uniswap-swap" || idx === 0)) {
        deps.push(approvalNodeId);
        approvalAttached = true;
      }
      if (
        !associationAttached &&
        associationNodeId &&
        (kind === "local-swap" || kind === "settlement-transfer")
      ) {
        deps.push(associationNodeId);
        associationAttached = true;
      }
      crossBranchTail = nodeId;
    }

    rawNodes.push({
      nodeId,
      label: `Operation ${idx + 1}: ${kind}`,
      dependsOn: deps,
      expectedSeconds: nominal.expected,
      conservativeSeconds: nominal.conservative,
    });
    opNodeIds.push(nodeId);
  });

  if (associationNodeId && !associationAttached && opNodeIds.length > 0) {
    rawNodes[rawNodes.length - 1].dependsOn.push(associationNodeId);
  }
  if (approvalNodeId && !approvalAttached && opNodeIds.length > 0) {
    const firstOp = rawNodes.find((n) => n.nodeId === opNodeIds[0]);
    if (firstOp) firstOp.dependsOn.push(approvalNodeId);
  }

  const probe = computeOperationCriticalPath({
    routeId: candidate.routeId,
    nodes: rawNodes,
    nowIso: "2026-01-01T00:00:00.000Z",
    deadlineIso: "2026-01-02T00:00:00.000Z",
  });

  let targetExpected: number;
  let targetConservative: number;

  if (
    riskAssessment?.estimationMode === "empirical" &&
    riskAssessment.durationSecondsQuantiles !== null
  ) {
    targetExpected = riskAssessment.durationSecondsQuantiles.p50;
    targetConservative = Math.max(targetExpected, riskAssessment.durationSecondsQuantiles.p90);
  } else {
    targetExpected =
      candidate.estimatedSettlementSeconds !== null
        ? candidate.estimatedSettlementSeconds
        : probe.expectedCriticalPathSeconds;

    const scenarioDurations = (riskAssessment?.scenarios ?? [])
      .map((s) => s.conservativeDurationSeconds)
      .filter((d): d is number => typeof d === "number" && Number.isFinite(d) && d >= 0);

    if (scenarioDurations.length > 0) {
      targetConservative = Math.max(targetExpected, ...scenarioDurations);
    } else if (
      candidate.category === "cross_chain" ||
      candidate.category === "mixed" ||
      ops.includes("cross-chain-transfer")
    ) {
      targetConservative = Math.max(targetExpected * 2, targetExpected + 180);
    } else {
      targetConservative = Math.max(targetExpected * 2, targetExpected + 12);
    }
  }

  const expScale =
    probe.expectedCriticalPathSeconds > 0
      ? targetExpected / probe.expectedCriticalPathSeconds
      : 1;
  const consScale =
    probe.conservativeCriticalPathSeconds > 0
      ? targetConservative / probe.conservativeCriticalPathSeconds
      : 1;

  const scaledNodes: OperationTimingNode[] = rawNodes.map((n) => {
    const exp = n.expectedSeconds * expScale;
    const cons = Math.max(exp, n.conservativeSeconds * consScale);
    return { ...n, expectedSeconds: exp, conservativeSeconds: cons };
  });

  // Eliminate floating-point drift on the terminal critical operation node so critical path matches target exactly.
  if (scaledNodes.length > 0 && probe.criticalNodeIds.length > 0) {
    const scaledProbe = computeOperationCriticalPath({
      routeId: candidate.routeId,
      nodes: scaledNodes,
      nowIso: "2026-01-01T00:00:00.000Z",
      deadlineIso: "2026-01-02T00:00:00.000Z",
    });
    const lastCritId = probe.criticalNodeIds[probe.criticalNodeIds.length - 1];
    const lastCritNode = scaledNodes.find((n) => n.nodeId === lastCritId);
    if (lastCritNode) {
      const expDiff = targetExpected - scaledProbe.expectedCriticalPathSeconds;
      const consDiff = targetConservative - scaledProbe.conservativeCriticalPathSeconds;
      if (Math.abs(expDiff) > 0 && lastCritNode.expectedSeconds + expDiff >= 0) {
        lastCritNode.expectedSeconds += expDiff;
      }
      if (
        Math.abs(consDiff) > 0 &&
        lastCritNode.conservativeSeconds + consDiff >= lastCritNode.expectedSeconds
      ) {
        lastCritNode.conservativeSeconds += consDiff;
      }
    }
  }

  // Attach non-distorting 0-duration expiry gates at the exact execution step where each input is consumed.
  const quotedOpId =
    [...opNodeIds]
      .reverse()
      .find(
        (id) =>
          id.endsWith(":local-swap") ||
          id.endsWith(":uniswap-swap") ||
          id.endsWith(":cross-chain-transfer")
      ) ?? opNodeIds[opNodeIds.length - 1];
  const quotedOpNode = scaledNodes.find((n) => n.nodeId === quotedOpId);
  const quotedStepDeps = quotedOpNode ? [...quotedOpNode.dependsOn] : [];

  if (candidate.expiresAt !== null) {
    scaledNodes.push({
      nodeId: candidate.routeId,
      label: `Executable quote validity (${candidate.routeId})`,
      dependsOn: quotedStepDeps,
      expectedSeconds: 0,
      conservativeSeconds: 0,
      expiresAt: candidate.expiresAt,
    });
  }

  const routeNetworks = new Set<NetworkId>([
    candidate.sourceAsset.network,
    candidate.destinationAsset.network,
  ]);
  const routeAssetRefs = new Set<string>([
    candidate.sourceAsset.key,
    candidate.sourceAsset.assetId,
    candidate.sourceAsset.symbol,
    candidate.destinationAsset.key,
    candidate.destinationAsset.assetId,
    candidate.destinationAsset.symbol,
  ]);

  for (const ev of evidenceItems) {
    if (ev.expiresAt === null) continue;
    const netMatch =
      ev.applicableNetworks.length === 0 ||
      ev.applicableNetworks.some((n) => routeNetworks.has(n));
    const assetMatch =
      ev.applicableAssets.length === 0 ||
      ev.applicableAssets.some((a) => routeAssetRefs.has(a));
    if (!netMatch || !assetMatch) continue;

    scaledNodes.push({
      nodeId: ev.evidenceId,
      label: `Evidence validity (${ev.evidenceId})`,
      dependsOn: quotedStepDeps,
      expectedSeconds: 0,
      conservativeSeconds: 0,
      expiresAt: ev.expiresAt,
    });
  }

  const matchingAuths = authorizations.filter((auth) =>
    ops.every((op) => auth.approvedOperations.includes(op))
  );
  if (matchingAuths.length > 0) {
    const latestAuth = matchingAuths.reduce((best, cur) =>
      Date.parse(cur.expiresAt) >= Date.parse(best.expiresAt) ? cur : best
    );
    const finalOpNode = scaledNodes.find((n) => n.nodeId === opNodeIds[opNodeIds.length - 1]);
    scaledNodes.push({
      nodeId: latestAuth.id,
      label: `Authorization validity (${latestAuth.id})`,
      dependsOn: finalOpNode ? [...finalOpNode.dependsOn] : [],
      expectedSeconds: 0,
      conservativeSeconds: 0,
      expiresAt: latestAuth.expiresAt,
    });
  }

  return scaledNodes;
}

function convertTransferToSettlementUnits(
  transfer: DbTransferRow,
  state: FinancialStateSnapshot,
  limitations: Set<string>
): BaseUnits | null {
  if (transfer.destinationNetwork !== state.settlementNetwork) return null;
  if (transfer.destinationToken === state.settlementAsset.assetId) {
    return exactAdd(transfer.minAmountOut, ZERO);
  }
  try {
    const destAsset = resolveAssetIdentity(transfer.destinationNetwork, transfer.destinationToken);
    if (
      state.settlementAsset.symbol === "USDC" &&
      (destAsset.symbol === "USDC" || destAsset.symbol === "USDT0")
    ) {
      return rescaleDecimalsFloor(
        transfer.minAmountOut,
        destAsset.decimals,
        state.settlementAsset.decimals
      );
    }
  } catch {
    // Unrecognized destination token falls through to explicit limitation below.
  }
  limitations.add(
    `Pending cross-chain transfer ${transfer.id} targets non-settlement token ${transfer.destinationToken}; omitted from settlement-unit buckets without fabricated FX.`
  );
  return null;
}

function resolveTransferEtaMs(transfer: DbTransferRow, nowMs: number): number {
  for (const src of [transfer.quotePayload, transfer.recoveryContext]) {
    const rawEta = src?.etaIso ?? src?.estimatedArrivalAt;
    if (typeof rawEta === "string" && Number.isFinite(Date.parse(rawEta))) {
      return Date.parse(rawEta);
    }
  }
  const rawSeconds = transfer.quotePayload?.estimatedSettlementSeconds;
  const estSeconds =
    typeof rawSeconds === "number" && Number.isFinite(rawSeconds) && rawSeconds >= 0
      ? rawSeconds
      : transfer.status === "destination_confirmed"
        ? 15
        : 240;
  const anchorIso = transfer.sourceConfirmedAt ?? transfer.createdAt;
  const anchorMs = Number.isFinite(Date.parse(anchorIso)) ? Date.parse(anchorIso) : nowMs;
  return Math.max(nowMs, anchorMs + Math.round(estSeconds * 1000));
}

/**
 * Evaluates the Dynamic Liquidity Horizon (06.05) across a 6-way liquidity partition, multi-checkpoint
 * commitment/expiry timeline, and DAG critical-path feasibility for every candidate execution route.
 */
export async function evaluateTemporalHorizon(
  db: Database,
  userId: string,
  workspaceId: string,
  input: {
    objectiveId?: string;
    state: FinancialStateSnapshot;
    liquidity?: MarketLiquiditySnapshot | null;
    evidence?: EvidenceIntelligenceSnapshot | null;
    risk?: FinancialRiskSnapshot | null;
    nowIso?: string;
  }
): Promise<TemporalHorizonSnapshot> {
  const { state } = input;
  const evaluatedAt = input.nowIso ?? state.capturedAt;
  const nowMs = parseIsoMs(evaluatedAt, "nowIso");

  const dbData = await transaction(db, userId, async (tx) => {
    const member = await requireRole(tx, userId, workspaceId, ALL_MEMBERS);
    if (state.workspaceId !== workspaceId) {
      throw new StoreError("invalid", "Financial state snapshot workspaceId does not match workspace.");
    }
    if (state.environment !== member.environment) {
      throw new StoreError("invalid", "Financial state snapshot environment does not match workspace.");
    }

    const [obRows, objRows, allocRows, transferRows, authRows, uncertainX402Rows, dbEvidenceRows] =
      await Promise.all([
        tx.query(
          `select *, amount::text as amount_text
           from obligations
           where workspace_id = $1
           order by deadline asc, id asc`,
          [workspaceId]
        ),
        tx.query(
          `select id, workspace_id, network, name, description, objective_type, destination_account_id,
                  asset_id, target_amount::text as target_amount, deadline,
                  max_execution_cost_usdc::text as max_execution_cost_usdc,
                  max_intelligence_budget_usdc::text as max_intelligence_budget_usdc,
                  max_capital_expenditure_usdc::text as max_capital_expenditure_usdc,
                  min_treasury_reserve_usdc::text as min_treasury_reserve_usdc,
                  max_slippage_bps, constraints, status, created_at, updated_at
           from objectives
           where workspace_id = $1
           order by deadline asc, created_at desc`,
          [workspaceId]
        ),
        tx.query(
          `select ca.id, ca.wallet_id, w.role as wallet_role, ca.network, ca.asset_id,
                  ca.amount::text as amount, ca.state, ca.obligation_id, ca.objective_id, ca.execution_id
           from capital_allocations ca
           join wallets w on w.workspace_id = ca.workspace_id and w.id = ca.wallet_id
           where ca.workspace_id = $1 and ca.state in ('reserved', 'committed', 'in_flight')`,
          [workspaceId]
        ),
        tx.query(
          `select id, objective_id, source_network, destination_network, source_token, destination_token,
                  amount_in::text as amount_in, min_amount_out::text as min_amount_out, status,
                  quote_payload, recovery_context, source_confirmed_at, destination_confirmed_at, created_at
           from cross_chain_transfers
           where workspace_id = $1
             and status in (
               'source_submitted', 'source_confirmed', 'in_flight',
               'destination_confirmed', 'reconciliation_required'
             )
           order by created_at asc, id asc`,
          [workspaceId]
        ),
        tx.query(
          `select id, objective_id, strategy_id, approved_operations,
                  max_amount_usdc::text as max_amount_usdc, expires_at, revoked_at
           from authorizations
           where workspace_id = $1 and revoked_at is null
           order by expires_at asc`,
          [workspaceId]
        ),
        tx.query<{ network: string; asset: string; amount: string }>(
          `select network, asset, amount::text as amount
           from x402_payments
           where workspace_id = $1 and status = 'uncertain'`,
          [workspaceId]
        ),
        input.evidence
          ? Promise.resolve({ rows: [] as Record<string, unknown>[] })
          : tx.query(
              `select e.id, e.expires_at, e.verification_status, e.invalidated_at, p.revoked_at
               from evidence_records e
               join evidence_providers p on p.workspace_id = e.workspace_id and p.id = e.provider_id
               where e.workspace_id = $1
               order by e.expires_at asc nulls last`,
              [workspaceId]
            ),
      ]);

    return {
      obligations: obRows.rows.map((r) => {
        const rec = toRecord<ObligationRecord & { amountText?: string }>(r);
        const { amountText, ...rest } = rec;
        return {
          ...rest,
          amount: amountText ?? String(rec.amount),
          ...(rec.priority !== undefined && rec.priority !== null
            ? { priority: Number(rec.priority) }
            : {}),
        };
      }),
      objectives: objRows.rows.map((r) => toRecord<ObjectiveRecord>(r)),
      allocations: allocRows.rows.map((r) => toRecord<DbAllocationRow>(r)),
      transfers: transferRows.rows.map((r) => toRecord<DbTransferRow>(r)),
      authorizations: authRows.rows.map((r) => toRecord<DbAuthRow>(r)),
      uncertainX402: uncertainX402Rows.rows,
      dbEvidence: dbEvidenceRows.rows.map((r) =>
        toRecord<{
          id: string;
          expiresAt: IsoTimestamp | null;
          verificationStatus: string;
          invalidatedAt: IsoTimestamp | null;
          revokedAt: IsoTimestamp | null;
        }>(r)
      ),
    };
  });

  const limitations = new Set<string>();

  // Merge DB records with snapshot records (latest DB status takes precedence, preserving snapshot-only fixtures).
  const obligationMap = new Map<string, ObligationRecord>();
  for (const ob of state.obligations) obligationMap.set(ob.id, ob);
  for (const ob of dbData.obligations) {
    const prev = obligationMap.get(ob.id);
    obligationMap.set(ob.id, {
      ...ob,
      priority: ob.priority ?? prev?.priority,
    });
  }

  const objectiveMap = new Map<string, ObjectiveRecord>();
  for (const obj of state.objectives) objectiveMap.set(obj.id, obj);
  for (const obj of dbData.objectives) objectiveMap.set(obj.id, obj);

  let objective: ObjectiveRecord | null = null;
  const requestedObjectiveId =
    input.objectiveId ??
    input.liquidity?.objectiveId ??
    input.risk?.objectiveId ??
    input.evidence?.objectiveId ??
    null;

  if (input.objectiveId !== undefined) {
    objective = objectiveMap.get(input.objectiveId) ?? null;
    if (!objective) {
      throw new StoreError("not_found", "Objective not found in workspace.");
    }
  } else if (requestedObjectiveId !== null) {
    objective = objectiveMap.get(requestedObjectiveId) ?? null;
  } else {
    const liveObjectives = Array.from(objectiveMap.values())
      .filter((o) => !INACTIVE_OBJECTIVE_STATUSES.has(o.status))
      .sort((a, b) => Date.parse(a.deadline) - Date.parse(b.deadline));
    objective = liveObjectives[0] ?? null;
  }

  const allActiveObligations = sortObligationsByDeadlineAndPriority(
    Array.from(obligationMap.values()).filter((ob) => ob.status === "active")
  );

  const activeSettlementObligations: ObligationRecord[] = [];
  for (const ob of allActiveObligations) {
    if (ob.network === state.settlementNetwork && ob.assetId === state.settlementAsset.assetId) {
      activeSettlementObligations.push(ob);
    } else {
      limitations.add(
        `Active obligation ${ob.id} is denominated in ${ob.network}::${ob.assetId} rather than settlement asset ${state.settlementAsset.key}; omitted from settlement-unit commitment totals.`
      );
    }
  }

  const trackedEvidence: TrackedEvidenceItem[] = input.evidence
    ? input.evidence.records
        .filter(
          (r) =>
            r.eligibleForNewDecisions ||
            r.currentStatus === "valid" ||
            (r.validityAtAcquisition === "valid" && r.currentStatus === "expired")
        )
        .map((r) => ({
          evidenceId: r.evidenceId,
          expiresAt: r.expiresAt,
          applicableNetworks: r.applicableNetworks,
          applicableAssets: r.applicableAssets,
        }))
    : dbData.dbEvidence
        .filter(
          (r) =>
            r.verificationStatus === "valid" && r.invalidatedAt === null && r.revokedAt === null
        )
        .map((r) => ({
          evidenceId: r.id,
          expiresAt: r.expiresAt,
          applicableNetworks: [],
          applicableAssets: [],
        }));

  // Resolve horizon timestamp.
  const deadline: IsoTimestamp | null = objective ? objective.deadline : null;
  const timeRemainingSeconds =
    deadline !== null ? (parseIsoMs(deadline, "objective.deadline") - nowMs) / 1000 : null;
  const horizonMs: number =
    deadline !== null ? parseIsoMs(deadline, "objective.deadline") : Number.POSITIVE_INFINITY;

  // 1. Six-way liquidity bucket classification in exact settlement asset base units.
  const currentlyAvailable: BaseUnits | null = state.settlementTotals.availableCapital;
  if (currentlyAvailable === null) {
    limitations.add(
      "Settlement balance observation is missing or unverified; available liquidity and shortfalls remain null."
    );
  }

  // Compute reserved/committed allocations already deducted from settlementTotals vs undeducted allocations.
  const snapshotSettlementDeducted = exactAdd(
    state.settlementTotals.reservedCapital,
    state.settlementTotals.committedCapital
  );
  const settlementObDeductedRaw = new Map<string, BaseUnits>();
  let dbNonObSettlementReservedCommitted = ZERO;
  let dbFundingSettlementReservedCommitted = ZERO;

  for (const alloc of dbData.allocations) {
    if (
      alloc.network !== state.settlementNetwork ||
      alloc.assetId !== state.settlementAsset.assetId ||
      (alloc.state !== "reserved" && alloc.state !== "committed")
    ) {
      continue;
    }
    if (alloc.walletRole === "settlement") {
      if (alloc.obligationId) {
        settlementObDeductedRaw.set(
          alloc.obligationId,
          exactAdd(settlementObDeductedRaw.get(alloc.obligationId) ?? ZERO, alloc.amount)
        );
      } else {
        dbNonObSettlementReservedCommitted = exactAdd(
          dbNonObSettlementReservedCommitted,
          alloc.amount
        );
      }
    } else if (alloc.obligationId === null) {
      dbFundingSettlementReservedCommitted = exactAdd(
        dbFundingSettlementReservedCommitted,
        alloc.amount
      );
    }
  }

  let remainingSnapshotDeducted = snapshotSettlementDeducted;
  const unreservedByObligation = new Map<string, BaseUnits>();
  for (const ob of activeSettlementObligations) {
    const rawForOb = settlementObDeductedRaw.get(ob.id) ?? ZERO;
    const deductedForOb = minUnits(rawForOb, remainingSnapshotDeducted);
    remainingSnapshotDeducted = exactSubFloorZero(remainingSnapshotDeducted, deductedForOb);
    unreservedByObligation.set(ob.id, exactSubFloorZero(ob.amount, deductedForOb));
  }

  const unreflectedSettlementAllocations = exactSubFloorZero(
    dbNonObSettlementReservedCommitted,
    remainingSnapshotDeducted
  );
  const extraUndeductedAllocations = exactAdd(
    unreflectedSettlementAllocations,
    dbFundingSettlementReservedCommitted
  );

  let confirmedFutureCommitments = extraUndeductedAllocations;
  let postHorizonObligationCount = 0;
  for (const ob of activeSettlementObligations) {
    const obMs = parseIsoMs(ob.deadline, "obligation.deadline");
    if (obMs <= horizonMs) {
      confirmedFutureCommitments = exactAdd(
        confirmedFutureCommitments,
        unreservedByObligation.get(ob.id) ?? ob.amount
      );
    } else {
      postHorizonObligationCount += 1;
    }
  }
  if (postHorizonObligationCount > 0) {
    limitations.add(
      `${postHorizonObligationCount} active obligation(s) fall after the evaluated objective deadline and are excluded from within-horizon commitments.`
    );
  }

  // Pending incoming & reconciliation-required cross-chain transfers.
  let dbEstimatedIncoming = ZERO;
  let uncertainLiquidity = ZERO;
  const incomingEtaEvents: Array<{ timestampMs: number; id: string }> = [];

  for (const tr of dbData.transfers) {
    if (PENDING_INCOMING_STATUSES.has(tr.status)) {
      const units = convertTransferToSettlementUnits(tr, state, limitations);
      if (units !== null) {
        dbEstimatedIncoming = exactAdd(dbEstimatedIncoming, units);
        incomingEtaEvents.push({
          timestampMs: resolveTransferEtaMs(tr, nowMs),
          id: tr.id,
        });
      }
    } else if (tr.status === "reconciliation_required") {
      const units = convertTransferToSettlementUnits(tr, state, limitations);
      if (units !== null) {
        uncertainLiquidity = exactAdd(uncertainLiquidity, units);
      }
    }
  }

  // Preserve snapshot inFlightIncomingExcluded if constructed without DB transfer rows, without double-counting.
  const estimatedIncoming = maxUnits(
    dbEstimatedIncoming,
    state.settlementTotals.inFlightIncomingExcluded
  );
  if (toBi(estimatedIncoming) > ZERO_BI) {
    limitations.add(
      "In-flight cross-chain incoming funds are tracked strictly in estimatedIncoming and excluded from confirmed available projections."
    );
  }

  // Uncertain x402 payments on settlement asset.
  for (const pay of dbData.uncertainX402) {
    if (pay.network === state.settlementNetwork && pay.asset === state.settlementAsset.assetId) {
      uncertainLiquidity = exactAdd(uncertainLiquidity, pay.amount);
    }
  }

  // Conditional conversion capacity (executable quotes only; never spot, never double-counted per source asset).
  let conditionalLiquidity = ZERO;
  const quotedSourceKeys = new Set<string>();
  if (input.liquidity) {
    const bestBySourceKey = new Map<string, BaseUnits>();
    let bestMixedOut = ZERO;
    for (const cand of input.liquidity.candidates) {
      if (cand.destinationAsset.key !== state.settlementAsset.key) continue;
      if (cand.primaryStatus === "unavailable" || cand.primaryStatus === "unverified") continue;
      if (cand.expiresAt !== null && Date.parse(cand.expiresAt) <= nowMs) continue;
      const execOut = cand.executableMinOut ?? cand.executableExpectedOut;
      if (execOut === null) continue;
      quotedSourceKeys.add(cand.sourceAsset.key);
      if (cand.category === "mixed") {
        bestMixedOut = maxUnits(bestMixedOut, execOut);
      } else {
        const prev = bestBySourceKey.get(cand.sourceAsset.key) ?? ZERO;
        bestBySourceKey.set(cand.sourceAsset.key, maxUnits(prev, execOut));
      }
    }
    let disjointSourceSum = ZERO;
    for (const amount of bestBySourceKey.values()) {
      disjointSourceSum = exactAdd(disjointSourceSum, amount);
    }
    conditionalLiquidity = maxUnits(disjointSourceSum, bestMixedOut);
  } else {
    limitations.add(
      "Market liquidity snapshot not provided; executable conditional conversion capacity defaults to 0."
    );
  }

  // Inspect ledgers for funding-wallet conditional settlement capital, stale/conflicting observations, and unavailable capital.
  const conflictingSubjects = state.inconsistencies
    .filter((inc) => inc.code === "conflicting_observations" || inc.code === "stale_settlement_observation")
    .map((inc) => inc.subject);

  let settlementLedgerEncumbered = ZERO;
  let extraUnavailable = ZERO;

  for (const ledger of state.ledgers) {
    const netStatus = state.networkAvailability[ledger.asset.network]?.status ?? "available";
    const isSettlementAsset = ledger.asset.key === state.settlementAsset.key;
    const isParUsdStable =
      isSettlementAsset ||
      (state.settlementAsset.symbol === "USDC" &&
        (ledger.asset.symbol === "USDC" || ledger.asset.symbol === "USDT0"));

    const toSettlementScale = (amt: BaseUnits): BaseUnits =>
      isSettlementAsset
        ? exactAdd(amt, ZERO)
        : rescaleDecimalsFloor(amt, ledger.asset.decimals, state.settlementAsset.decimals);

    const ledgerEncumbered = exactAdd(
      ledger.reservedCapital,
      exactAdd(ledger.committedCapital, ledger.inFlightCapital)
    );

    if (isSettlementAsset) {
      settlementLedgerEncumbered = exactAdd(settlementLedgerEncumbered, ledgerEncumbered);
    } else if (isParUsdStable && toBi(ledgerEncumbered) > ZERO_BI) {
      extraUnavailable = exactAdd(extraUnavailable, toSettlementScale(ledgerEncumbered));
    } else if (!isParUsdStable && toBi(ledgerEncumbered) > ZERO_BI) {
      limitations.add(
        `Encumbered source capital on ${ledger.asset.key} is excluded from settlement-unit unavailableLiquidity without unquoted FX conversion.`
      );
    }

    const unencumbered =
      ledger.availableCapital ??
      (ledger.observedTotal !== null ? exactSubFloorZero(ledger.observedTotal, ledgerEncumbered) : null);

    const hasConflict = conflictingSubjects.some(
      (subj) =>
        subj.includes(ledger.walletId) ||
        subj.includes(ledger.walletAddress) ||
        subj.includes(ledger.asset.key)
    );
    const isStaleOrUnverified =
      ledger.meta.freshness === "stale" ||
      ledger.meta.freshness === "expired" ||
      !ledger.meta.verified ||
      hasConflict;

    if (netStatus === "unavailable" || ledger.walletRole === "read_only" || ledger.tokenAssociated === false) {
      if (unencumbered !== null && toBi(unencumbered) > ZERO_BI) {
        if (isParUsdStable) {
          extraUnavailable = exactAdd(extraUnavailable, toSettlementScale(unencumbered));
        } else {
          limitations.add(
            `Unavailable balance on ${ledger.asset.key} is excluded from settlement-unit unavailableLiquidity without unquoted FX conversion.`
          );
        }
      }
      continue;
    }

    if (isStaleOrUnverified && unencumbered !== null && toBi(unencumbered) > ZERO_BI) {
      if (isParUsdStable) {
        uncertainLiquidity = exactAdd(uncertainLiquidity, toSettlementScale(unencumbered));
      } else {
        limitations.add(
          `Stale or conflicting observation on ${ledger.asset.key} is noted outside settlement-unit uncertainLiquidity.`
        );
      }
      continue;
    }

    // Verified, fresh funding wallet holding the settlement asset directly requires an authorized transfer.
    if (
      isSettlementAsset &&
      ledger.walletRole === "funding" &&
      unencumbered !== null &&
      !quotedSourceKeys.has(ledger.asset.key)
    ) {
      conditionalLiquidity = exactAdd(conditionalLiquidity, unencumbered);
    }
  }

  let dbSettlementEncumbered = ZERO;
  for (const alloc of dbData.allocations) {
    if (
      alloc.network === state.settlementNetwork &&
      alloc.assetId === state.settlementAsset.assetId
    ) {
      dbSettlementEncumbered = exactAdd(dbSettlementEncumbered, alloc.amount);
    }
  }
  const baseSettlementUnavailable = maxUnits(
    settlementLedgerEncumbered,
    maxUnits(snapshotSettlementDeducted, dbSettlementEncumbered)
  );
  const unavailableLiquidity = exactAdd(baseSettlementUnavailable, extraUnavailable);

  const buckets: LiquidityBucketBreakdown = {
    currentlyAvailable,
    confirmedFutureCommitments,
    estimatedIncoming,
    conditionalLiquidity,
    uncertainLiquidity,
    unavailableLiquidity,
  };

  // 2. Dynamic multi-point liquidity timeline.
  interface RawEvent {
    timestampMs: number;
    timestamp: IsoTimestamp;
    label: string;
    eventKind: LiquidityTimelinePoint["eventKind"];
  }

  const rawEvents: RawEvent[] = [
    {
      timestampMs: nowMs,
      timestamp: new Date(nowMs).toISOString(),
      label: "Current treasury state",
      eventKind: "now",
    },
  ];

  for (const ob of activeSettlementObligations) {
    const obMs = parseIsoMs(ob.deadline, "obligation.deadline");
    if (obMs > nowMs && obMs <= horizonMs) {
      rawEvents.push({
        timestampMs: obMs,
        timestamp: new Date(obMs).toISOString(),
        label: `Obligation due: ${ob.name}`,
        eventKind: "obligation_due",
      });
    }
  }

  for (const tr of incomingEtaEvents) {
    if (tr.timestampMs > nowMs && tr.timestampMs <= horizonMs) {
      rawEvents.push({
        timestampMs: tr.timestampMs,
        timestamp: new Date(tr.timestampMs).toISOString(),
        label: `Estimated bridge ETA (${tr.id.slice(0, 8)}, unconfirmed)`,
        eventKind: "transfer_eta",
      });
    }
  }

  for (const cand of input.liquidity?.candidates ?? []) {
    if (cand.expiresAt === null) continue;
    const qMs = parseIsoMs(cand.expiresAt, "quote.expiresAt");
    if (qMs > nowMs && qMs <= horizonMs) {
      rawEvents.push({
        timestampMs: qMs,
        timestamp: new Date(qMs).toISOString(),
        label: `Quote expires: ${cand.routeId}`,
        eventKind: "quote_expiry",
      });
    }
  }

  for (const ev of trackedEvidence) {
    if (ev.expiresAt === null) continue;
    const evMs = parseIsoMs(ev.expiresAt, "evidence.expiresAt");
    if (evMs > nowMs && evMs <= horizonMs) {
      rawEvents.push({
        timestampMs: evMs,
        timestamp: new Date(evMs).toISOString(),
        label: `Evidence expires: ${ev.evidenceId}`,
        eventKind: "evidence_expiry",
      });
    }
  }

  if (objective) {
    const dlMs = parseIsoMs(objective.deadline, "objective.deadline");
    rawEvents.push({
      timestampMs: dlMs,
      timestamp: new Date(dlMs).toISOString(),
      label: `Objective deadline: ${objective.name}`,
      eventKind: "objective_deadline",
    });
  }

  rawEvents.sort((a, b) => {
    if (a.timestampMs !== b.timestampMs) return a.timestampMs - b.timestampMs;
    return TIMELINE_EVENT_ORDER[a.eventKind] - TIMELINE_EVENT_ORDER[b.eventKind];
  });

  const mergedEvents: RawEvent[] = [];
  for (const ev of rawEvents) {
    const prev = mergedEvents[mergedEvents.length - 1];
    if (prev && prev.timestampMs === ev.timestampMs && prev.eventKind === ev.eventKind) {
      prev.label = `${prev.label}; ${ev.label}`;
    } else {
      mergedEvents.push({ ...ev });
    }
  }

  const objectiveMatchesSettlement =
    objective !== null &&
    objective.network === state.settlementNetwork &&
    objective.assetId === state.settlementAsset.assetId;

  if (objective !== null && !objectiveMatchesSettlement) {
    limitations.add(
      `Objective ${objective.id} targets ${objective.network}::${objective.assetId} rather than workspace settlement asset ${state.settlementAsset.key}; objective target shortfall is unavailable in settlement units.`
    );
  }

  let effectiveReserve = ZERO;
  if (state.settlementAsset.symbol === "USDC") {
    const policyReserve = state.policy.minTreasuryReserveUsdc ?? ZERO;
    const objectiveReserve = objective ? objective.minTreasuryReserveUsdc : ZERO;
    effectiveReserve = maxUnits(policyReserve, objectiveReserve);
  } else if (
    toBi(state.policy.minTreasuryReserveUsdc ?? ZERO) > ZERO_BI ||
    (objective && toBi(objective.minTreasuryReserveUsdc) > ZERO_BI)
  ) {
    limitations.add(
      "USDC treasury reserve floor is not directly summed into non-USDC settlement asset units without FX conversion."
    );
  }

  const objectiveDeadlineMs = objective ? parseIsoMs(objective.deadline, "objective.deadline") : null;

  const computeUnreservedDueAt = (tMs: number): BaseUnits => {
    let sum = extraUndeductedAllocations;
    for (const ob of activeSettlementObligations) {
      if (Date.parse(ob.deadline) <= tMs) {
        sum = exactAdd(sum, unreservedByObligation.get(ob.id) ?? ob.amount);
      }
    }
    return sum;
  };

  const timeline: LiquidityTimelinePoint[] = mergedEvents.map((ev) => {
    const cumulativeCommitmentsDue = computeUnreservedDueAt(ev.timestampMs);
    // CRITICAL INVARIANT: confirmedProjectedAvailable NEVER includes estimatedIncoming!
    const confirmedProjectedAvailable = nullableSubFloorZero(
      currentlyAvailable,
      cumulativeCommitmentsDue
    );

    let projectedShortfall: BaseUnits | null = null;
    if (currentlyAvailable !== null) {
      if (objective !== null && !objectiveMatchesSettlement && ev.eventKind === "objective_deadline") {
        projectedShortfall = null;
      } else {
        const includeObjectiveTarget =
          objective !== null &&
          objectiveMatchesSettlement &&
          objectiveDeadlineMs !== null &&
          (ev.eventKind === "objective_deadline" || ev.timestampMs >= objectiveDeadlineMs);

        const requiredAtPoint =
          includeObjectiveTarget && objective !== null
            ? exactAdd(cumulativeCommitmentsDue, exactAdd(objective.targetAmount, effectiveReserve))
            : exactAdd(cumulativeCommitmentsDue, effectiveReserve);

        projectedShortfall = exactSubFloorZero(requiredAtPoint, currentlyAvailable);
      }
    }

    const expiredQuoteIds = Array.from(
      new Set(
        (input.liquidity?.candidates ?? [])
          .filter((c) => c.expiresAt !== null && Date.parse(c.expiresAt) <= ev.timestampMs)
          .map((c) => c.routeId)
      )
    );

    const expiredEvidenceIds = Array.from(
      new Set(
        trackedEvidence
          .filter((item) => item.expiresAt !== null && Date.parse(item.expiresAt) <= ev.timestampMs)
          .map((item) => item.evidenceId)
      )
    );

    return {
      timestamp: ev.timestamp,
      label: ev.label,
      eventKind: ev.eventKind,
      confirmedProjectedAvailable,
      cumulativeCommitmentsDue,
      projectedShortfall,
      expiredQuoteIds,
      expiredEvidenceIds,
    };
  });

  // Compute currentShortfall (at now against immediate obligations + objective target + reserve) and peakProjectedShortfall.
  let currentShortfall: BaseUnits | null = null;
  let peakProjectedShortfall: BaseUnits | null = null;

  if (currentlyAvailable !== null && (objective === null || objectiveMatchesSettlement)) {
    const dueNow = computeUnreservedDueAt(nowMs);
    const immediateRequired = objective
      ? exactAdd(dueNow, exactAdd(objective.targetAmount, effectiveReserve))
      : exactAdd(dueNow, effectiveReserve);
    currentShortfall = exactSubFloorZero(immediateRequired, currentlyAvailable);

    let peak = currentShortfall;
    for (const pt of timeline) {
      if (pt.projectedShortfall !== null) {
        peak = maxUnits(peak, pt.projectedShortfall);
      }
    }
    peakProjectedShortfall = peak;
  }

  // 3. Evaluate DAG critical paths for all candidate routes when a deadline exists.
  const latestObligationDeadline =
    activeSettlementObligations.length > 0
      ? activeSettlementObligations[activeSettlementObligations.length - 1].deadline
      : null;
  const routeDeadlineIso = deadline ?? latestObligationDeadline;

  const riskByRoute = new Map<string, RouteRiskAssessment>();
  for (const ra of input.risk?.routeAssessments ?? []) {
    riskByRoute.set(ra.routeId, ra);
  }

  const objectiveAuthorizations = objective
    ? dbData.authorizations.filter((a) => a.objectiveId === objective.id)
    : [];

  const routeCriticalPaths: CriticalPathAssessment[] = [];
  if (routeDeadlineIso !== null && input.liquidity) {
    for (const cand of input.liquidity.candidates) {
      const nodes = buildRouteTimingNodes(
        cand,
        riskByRoute.get(cand.routeId),
        trackedEvidence,
        objectiveAuthorizations
      );
      routeCriticalPaths.push(
        computeOperationCriticalPath({
          routeId: cand.routeId,
          nodes,
          deadlineIso: routeDeadlineIso,
          nowIso: evaluatedAt,
        })
      );
    }
  } else if (input.liquidity && input.liquidity.candidates.length > 0 && routeDeadlineIso === null) {
    limitations.add(
      "No objective or active obligation deadline is present; candidate route critical-path slack was not evaluated."
    );
  }

  // Determine potentialDeadlineViolation conservatively.
  let potentialDeadlineViolation = false;
  if (timeRemainingSeconds !== null && timeRemainingSeconds <= 0) {
    potentialDeadlineViolation = true;
  } else if (
    currentlyAvailable === null &&
    (objective !== null || toBi(confirmedFutureCommitments) > ZERO_BI)
  ) {
    potentialDeadlineViolation = true;
  } else if (peakProjectedShortfall !== null && toBi(peakProjectedShortfall) > ZERO_BI) {
    const firstShortfallPoint = timeline.find(
      (pt) => pt.projectedShortfall !== null && toBi(pt.projectedShortfall) > ZERO_BI
    );
    const mustSettleByMs = firstShortfallPoint
      ? Date.parse(firstShortfallPoint.timestamp)
      : routeDeadlineIso !== null
        ? Date.parse(routeDeadlineIso)
        : nowMs;

    const cpByRoute = new Map(routeCriticalPaths.map((cp) => [cp.routeId, cp]));
    const coveredByConservativeRoute = (input.liquidity?.candidates ?? []).some((cand) => {
      if (cand.destinationAsset.key !== state.settlementAsset.key) return false;
      if (cand.primaryStatus === "unavailable" || cand.primaryStatus === "unverified") return false;
      const execOut = cand.executableMinOut ?? cand.executableExpectedOut;
      if (execOut === null || toBi(execOut) < toBi(peakProjectedShortfall!)) return false;
      const cp = cpByRoute.get(cand.routeId);
      if (!cp || !cp.temporallyFeasibleConservative) return false;
      return nowMs + cp.conservativeCriticalPathSeconds * 1000 <= mustSettleByMs;
    });

    potentialDeadlineViolation = !coveredByConservativeRoute;
  }

  const positiveRouteLeads = routeCriticalPaths
    .map((cp) => cp.conservativeCriticalPathSeconds)
    .filter((sec) => Number.isFinite(sec) && sec > 0);
  const minConservativeLead =
    positiveRouteLeads.length > 0 ? Math.min(...positiveRouteLeads) : 300;

  const prioritySummary = scheduleObligationsByPriority({
    obligations: activeSettlementObligations,
    currentlyAvailable,
    effectiveReserve,
    extraUndeductedAllocations,
    unreservedByObligation,
    contentionWindowSeconds: Math.max(DEFAULT_CONTENTION_WINDOW_SECONDS, Math.min(1800, Math.round(minConservativeLead))),
    horizonMs,
  });

  if (prioritySummary.displacedObligationIds.length > 0) {
    limitations.add(
      `Priority contention displaced ${prioritySummary.displacedObligationIds.length} lower-priority obligation(s) (${prioritySummary.displacedObligationIds.join(", ")}) in favor of higher-priority obligations.`
    );
  }

  const earliestIncomingEtaMs =
    incomingEtaEvents.length > 0
      ? Math.min(...incomingEtaEvents.map((e) => e.timestampMs))
      : null;

  const fundingTimingComparison = evaluateFundingTimingComparison({
    nowIso: new Date(nowMs).toISOString(),
    currentlyAvailable,
    effectiveReserve,
    extraUndeductedAllocations,
    estimatedIncoming,
    incomingEtaMs: earliestIncomingEtaMs,
    obligations: activeSettlementObligations,
    unreservedByObligation,
    objective: objective
      ? {
          id: objective.id,
          targetAmount: objective.targetAmount,
          deadline: objective.deadline,
          matchesSettlement: objectiveMatchesSettlement,
        }
      : null,
    liquidity: input.liquidity ?? null,
    routeCriticalPaths,
    policy: state.policy,
    defaultConservativeLeadSeconds: Math.round(minConservativeLead),
    prioritySummary,
  });

  return {
    workspaceId,
    environment: state.environment,
    objectiveId: objective?.id ?? null,
    evaluatedAt: new Date(nowMs).toISOString(),
    deadline,
    timeRemainingSeconds,
    buckets,
    currentShortfall,
    peakProjectedShortfall,
    potentialDeadlineViolation,
    timeline,
    routeCriticalPaths,
    limitations: Array.from(limitations),
    prioritySummary,
    fundingTimingComparison,
  };
}
