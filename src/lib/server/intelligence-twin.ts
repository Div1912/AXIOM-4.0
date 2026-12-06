import "server-only";
import { StoreError } from "@/lib/server/db";
import { computeOperationCriticalPath } from "@/lib/server/world-temporal";
import {
  applyBpsCeil,
  applyBpsFloor,
  exactAdd,
  exactSubFloorZero,
  nullableSubFloorZero,
} from "@/lib/server/world-model-math";
import type {
  BaseUnits,
  IsoTimestamp,
  NetworkId,
  ObjectiveRecord,
  ObligationRecord,
} from "@/types/finance";
import type {
  CandidateStrategyPlan,
  DynamicLiquidityHorizonResult,
  ReverseStressBoundary,
  StrategySimulationReport,
  TypedFinancialAction,
} from "@/types/intelligence";
import type {
  CriticalPathAssessment,
  LiquidityBucketBreakdown,
  LiquidityTimelinePoint,
  OperationTimingNode,
  RouteRiskAssessment,
  ScenarioEvaluation,
  SharedRiskDependency,
  StressScenarioId,
  TemporalHorizonSnapshot,
  UnifiedFinancialWorldSnapshot,
} from "@/types/world-model";

const ZERO: BaseUnits = "0";
const ZERO_BI = BigInt(0);
const BPS_DENOM_BI = BigInt(10_000);
const ONE_BI = BigInt(1);

function normalizeAssetId(assetId: string): string {
  return assetId.trim().toLowerCase();
}

const STRESS_SCENARIO_ORDER: StressScenarioId[] = [
  "adverse_price_movement",
  "liquidity_deterioration",
  "increased_fees",
  "delayed_settlement",
  "network_interruption",
  "evidence_failure",
  "partial_capital_availability",
];

const TIMELINE_EVENT_ORDER: Record<LiquidityTimelinePoint["eventKind"], number> = {
  now: 0,
  quote_expiry: 1,
  evidence_expiry: 2,
  transfer_eta: 3,
  obligation_due: 4,
  objective_deadline: 5,
};

function toBi(units: BaseUnits): bigint {
  return BigInt(exactAdd(units, ZERO));
}

function maxBi(a: bigint, b: bigint): bigint {
  return a >= b ? a : b;
}

function minBi(a: bigint, b: bigint): bigint {
  return a <= b ? a : b;
}

function maxUnits(a: BaseUnits, b: BaseUnits): BaseUnits {
  return maxBi(toBi(a), toBi(b)).toString();
}

function minUnits(a: BaseUnits, b: BaseUnits): BaseUnits {
  return minBi(toBi(a), toBi(b)).toString();
}

function parseIsoMs(iso: string, label: string): number {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) {
    throw new StoreError("invalid", `Invalid ${label} timestamp.`);
  }
  return ms;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function ratioPercentBigInt(numerator: bigint, denominator: bigint): number | null {
  if (denominator <= ZERO_BI) return null;
  const scaled = (numerator * BPS_DENOM_BI) / denominator;
  return Number(scaled) / 100;
}

function resolveObjective(snapshot: UnifiedFinancialWorldSnapshot): ObjectiveRecord | null {
  const objectives = snapshot.state.objectives ?? [];
  if (snapshot.objectiveId) {
    const exact = objectives.find((o) => o.id === snapshot.objectiveId);
    if (exact) return exact;
  }
  const active = objectives.filter(
    (o) => o.status !== "completed" && o.status !== "failed" && o.status !== "cancelled"
  );
  return active.length === 1 ? active[0] : objectives[0] ?? null;
}

function resolvePolicyLimits(snapshot: UnifiedFinancialWorldSnapshot, objective: ObjectiveRecord | null) {
  const policy = snapshot.state.policy;
  const pickMinBi = (a: BaseUnits | null | undefined, b: BaseUnits | null | undefined): bigint | null => {
    const vals: bigint[] = [];
    if (a !== null && a !== undefined) vals.push(toBi(a));
    if (b !== null && b !== undefined) vals.push(toBi(b));
    if (vals.length === 0) return null;
    return vals.reduce((acc, v) => (v < acc ? v : acc));
  };
  const pickMaxBi = (a: BaseUnits | null | undefined, b: BaseUnits | null | undefined): bigint | null => {
    const vals: bigint[] = [];
    if (a !== null && a !== undefined) vals.push(toBi(a));
    if (b !== null && b !== undefined) vals.push(toBi(b));
    if (vals.length === 0) return null;
    return vals.reduce((acc, v) => (v > acc ? v : acc));
  };
  const pickMinNum = (a: number | null | undefined, b: number | null | undefined): number | null => {
    const vals: number[] = [];
    if (typeof a === "number" && Number.isFinite(a)) vals.push(a);
    if (typeof b === "number" && Number.isFinite(b)) vals.push(b);
    if (vals.length === 0) return null;
    return Math.min(...vals);
  };

  return {
    maxExecutionCostBi: pickMinBi(objective?.maxExecutionCostUsdc, policy.maxExecutionCostUsdc),
    maxCapitalExpenditureBi: pickMinBi(
      objective?.maxCapitalExpenditureUsdc,
      policy.maxCapitalExpenditureUsdc
    ),
    maxDailySpendBi: toBi(policy.maxDailySpendUsdc),
    minTreasuryReserveBi: pickMaxBi(objective?.minTreasuryReserveUsdc, policy.minTreasuryReserveUsdc) ?? ZERO_BI,
    maxSlippageBps: pickMinNum(objective?.maxSlippageBps, policy.maxSlippageBps),
  };
}

function isUsdcAssetId(snapshot: UnifiedFinancialWorldSnapshot, assetId: string): boolean {
  const normalized = assetId.trim().toLowerCase();
  const settleAsset = snapshot.state.settlementAsset;
  if (
    settleAsset.symbol.toUpperCase() === "USDC" &&
    normalized === settleAsset.assetId.trim().toLowerCase()
  ) {
    return true;
  }
  for (const ledger of snapshot.state.ledgers) {
    if (
      ledger.asset.decimals === 6 &&
      (ledger.asset.symbol.toUpperCase() === "USDC" || ledger.asset.symbol.toUpperCase() === "USDT0") &&
      ledger.asset.assetId.trim().toLowerCase() === normalized
    ) {
      return true;
    }
  }
  return normalized === "usdc" || normalized === "usdt0";
}

function computeStrategyCapitalOutlayBi(
  snapshot: UnifiedFinancialWorldSnapshot,
  strategy: CandidateStrategyPlan
): bigint {
  let usdcAllocBi = ZERO_BI;
  for (const alloc of strategy.allocations) {
    if (isUsdcAssetId(snapshot, alloc.assetId)) {
      usdcAllocBi += toBi(alloc.amount);
    }
  }
  const incrementalBi = toBi(strategy.incrementalFundingRequired);
  return maxBi(usdcAllocBi, incrementalBi);
}

function buildTimingNodesFromStrategy(strategy: CandidateStrategyPlan): OperationTimingNode[] {
  const nodes = strategy.actionGraph.nodes;
  if (nodes.length === 0) {
    if (strategy.expectedDurationSeconds > 0 || strategy.conservativeDurationSeconds > 0) {
      return [
        {
          nodeId: `${strategy.strategyId}::aggregate`,
          label: strategy.label,
          dependsOn: [],
          expectedSeconds: Math.max(0, strategy.expectedDurationSeconds),
          conservativeSeconds: Math.max(0, strategy.conservativeDurationSeconds),
          expiresAt: null,
        },
      ];
    }
    return [];
  }

  const nodeIds = new Set(nodes.map((n) => n.actionId.trim()));
  const incomingByTarget = new Map<string, string[]>();
  for (const edge of strategy.actionGraph.edges) {
    const from = edge.from.trim();
    const to = edge.to.trim();
    if (!nodeIds.has(to)) continue;
    const list = incomingByTarget.get(to) ?? [];
    list.push(from);
    incomingByTarget.set(to, list);
  }

  return nodes.map((node) => {
    const id = node.actionId.trim();
    const mergedDeps = Array.from(
      new Set([...node.dependsOn.map((d) => d.trim()), ...(incomingByTarget.get(id) ?? [])])
    ).filter(Boolean);
    return {
      nodeId: id,
      label: `${node.kind}:${node.protocol}:${node.network}`,
      dependsOn: mergedDeps,
      expectedSeconds: node.expectedDurationSeconds,
      conservativeSeconds: node.conservativeDurationSeconds,
      expiresAt: node.expiresAt,
    };
  });
}

function computeNodeStartOffsets(nodes: OperationTimingNode[]): {
  esExp: Map<string, number>;
  esCons: Map<string, number>;
} {
  const esExp = new Map<string, number>();
  const esCons = new Map<string, number>();
  if (nodes.length === 0) return { esExp, esCons };

  const nodeMap = new Map<string, OperationTimingNode>();
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();

  for (const node of nodes) {
    nodeMap.set(node.nodeId, node);
    dependents.set(node.nodeId, []);
  }
  for (const node of nodes) {
    const deps = Array.from(new Set(node.dependsOn));
    inDegree.set(node.nodeId, deps.length);
    for (const dep of deps) {
      dependents.get(dep)?.push(node.nodeId);
    }
  }

  const queue: string[] = [];
  for (const node of nodes) {
    if (inDegree.get(node.nodeId) === 0) queue.push(node.nodeId);
  }

  for (let head = 0; head < queue.length; head++) {
    const id = queue[head];
    const node = nodeMap.get(id)!;
    const deps = Array.from(new Set(node.dependsOn));
    const startExp = deps.length === 0 ? 0 : Math.max(...deps.map((d) => (esExp.get(d) ?? 0) + nodeMap.get(d)!.expectedSeconds));
    const startCons =
      deps.length === 0
        ? 0
        : Math.max(
            ...deps.map((d) => {
              const depNode = nodeMap.get(d)!;
              return (esCons.get(d) ?? 0) + Math.max(depNode.expectedSeconds, depNode.conservativeSeconds);
            })
          );
    esExp.set(id, startExp);
    esCons.set(id, startCons);

    for (const child of dependents.get(id) ?? []) {
      const next = (inDegree.get(child) ?? 0) - 1;
      inDegree.set(child, next);
      if (next === 0) queue.push(child);
    }
  }

  return { esExp, esCons };
}

interface StrategyTimingEvaluation {
  assessment: CriticalPathAssessment;
  latestSafeExecutionMs: number;
  safetyMarginSeconds: number;
  minExpiryMarginSeconds: number | null;
}

function evaluateStrategyTiming(input: {
  snapshot: UnifiedFinancialWorldSnapshot;
  strategy: CandidateStrategyPlan;
  deadlineIso: string;
  nowIso: string;
  overrideNodes?: OperationTimingNode[];
}): StrategyTimingEvaluation {
  const nowMs = parseIsoMs(input.nowIso, "nowIso");
  const deadlineMs = parseIsoMs(input.deadlineIso, "deadlineIso");
  const nodes = input.overrideNodes ?? buildTimingNodesFromStrategy(input.strategy);

  const cpa = computeOperationCriticalPath({
    routeId: input.strategy.strategyId,
    nodes,
    deadlineIso: input.deadlineIso,
    nowIso: input.nowIso,
  });

  const { esExp, esCons } = computeNodeStartOffsets(nodes);
  const expiredSet = new Set<string>(cpa.expiredInputsAtExecution);
  let temporallyFeasibleExpected = cpa.temporallyFeasibleExpected;
  let temporallyFeasibleConservative = cpa.temporallyFeasibleConservative;

  const candidateSafeStartMs: number[] = [
    deadlineMs - cpa.conservativeCriticalPathSeconds * 1000,
    parseIsoMs(cpa.latestSafeStartAt, "latestSafeStartAt"),
  ];
  const expiryMargins: number[] = [];

  for (const node of nodes) {
    if (!node.expiresAt) continue;
    const expMs = parseIsoMs(node.expiresAt, `node ${node.nodeId} expiresAt`);
    const startExpMs = nowMs + (esExp.get(node.nodeId) ?? 0) * 1000;
    const startConsMs = nowMs + (esCons.get(node.nodeId) ?? 0) * 1000;
    const marginSec = (expMs - startConsMs) / 1000;
    expiryMargins.push(marginSec);
    candidateSafeStartMs.push(expMs - (esCons.get(node.nodeId) ?? 0) * 1000);

    if (expMs <= startConsMs || expMs <= nowMs) {
      expiredSet.add(node.nodeId);
      temporallyFeasibleConservative = false;
    }
    if (expMs <= startExpMs || expMs <= nowMs) {
      temporallyFeasibleExpected = false;
    }
  }

  const evidenceMap = new Map(input.snapshot.evidence.records.map((r) => [r.evidenceId, r]));
  for (const evId of input.strategy.evidenceDependencies) {
    const rec = evidenceMap.get(evId);
    if (!rec) continue;
    if (rec.currentStatus !== "valid" || !rec.eligibleForNewDecisions) {
      expiredSet.add(evId);
      temporallyFeasibleConservative = false;
      temporallyFeasibleExpected = false;
    }
    if (rec.expiresAt) {
      const evExpMs = parseIsoMs(rec.expiresAt, `evidence ${evId} expiresAt`);
      const marginSec = (evExpMs - nowMs) / 1000;
      expiryMargins.push(marginSec);
      candidateSafeStartMs.push(evExpMs);
      if (evExpMs <= nowMs) {
        expiredSet.add(evId);
        temporallyFeasibleConservative = false;
        temporallyFeasibleExpected = false;
      }
    }
  }

  const latestSafeExecutionMs = Math.min(...candidateSafeStartMs);
  const safetyMarginSeconds = (latestSafeExecutionMs - nowMs) / 1000;
  if (safetyMarginSeconds < 0) {
    temporallyFeasibleConservative = false;
  }

  return {
    assessment: {
      ...cpa,
      latestSafeStartAt: new Date(latestSafeExecutionMs).toISOString(),
      temporallyFeasibleExpected,
      temporallyFeasibleConservative,
      expiredInputsAtExecution: Array.from(expiredSet),
    },
    latestSafeExecutionMs,
    safetyMarginSeconds,
    minExpiryMarginSeconds: expiryMargins.length > 0 ? Math.min(...expiryMargins) : null,
  };
}

function computeConfirmedSpendableLiquidity(snapshot: UnifiedFinancialWorldSnapshot): BaseUnits | null {
  const st = snapshot.state.settlementTotals;
  if (st.observedBalance === null || st.availableCapital === null) {
    return null;
  }
  const encumbered = exactAdd(st.reservedCapital, st.committedCapital);
  let baseSpendable = exactSubFloorZero(st.observedBalance, encumbered);
  baseSpendable = minUnits(baseSpendable, st.availableCapital);

  const hasInflightCountedInconsistency = snapshot.state.inconsistencies.some(
    (inc) => inc.code === "inflight_counted_on_destination"
  );
  if (hasInflightCountedInconsistency) {
    baseSpendable = exactSubFloorZero(baseSpendable, st.inFlightIncomingExcluded);
  }

  if (snapshot.temporal.buckets.currentlyAvailable !== null) {
    baseSpendable = minUnits(baseSpendable, snapshot.temporal.buckets.currentlyAvailable);
  }

  return baseSpendable;
}

function getActiveSettlementObligations(
  snapshot: UnifiedFinancialWorldSnapshot,
  deadlineMs: number | null
): ObligationRecord[] {
  const settleNet = snapshot.state.settlementAsset.network;
  const settleAsset = snapshot.state.settlementAsset.assetId.trim().toLowerCase();

  return snapshot.state.obligations.filter((ob) => {
    if (ob.status !== "active") return false;
    if (ob.network !== settleNet) return false;
    if (ob.assetId.trim().toLowerCase() !== settleAsset) return false;
    if (deadlineMs !== null) {
      const obMs = Date.parse(ob.deadline);
      if (Number.isFinite(obMs) && obMs > deadlineMs) return false;
    }
    return true;
  });
}

function buildUpdatedTimeline(input: {
  snapshot: UnifiedFinancialWorldSnapshot;
  strategies: CandidateStrategyPlan[];
  nowIso: IsoTimestamp;
  deadlineIso: IsoTimestamp | null;
  currentlyAvailable: BaseUnits | null;
  targetBalance: BaseUnits | null;
  activeObligations: ObligationRecord[];
}): {
  timeline: LiquidityTimelinePoint[];
  peakProjectedShortfall: BaseUnits | null;
  currentShortfall: BaseUnits | null;
  confirmedFutureCommitments: BaseUnits;
} {
  const { snapshot, strategies, nowIso, deadlineIso, currentlyAvailable, targetBalance, activeObligations } =
    input;
  const nowMs = parseIsoMs(nowIso, "nowIso");
  const deadlineMs = deadlineIso ? parseIsoMs(deadlineIso, "deadlineIso") : null;

  interface TimelineSeed {
    timestamp: IsoTimestamp;
    ms: number;
    label: string;
    eventKind: LiquidityTimelinePoint["eventKind"];
    obligationDelta: BaseUnits;
    expiredQuoteIds: string[];
    expiredEvidenceIds: string[];
  }

  const seeds: TimelineSeed[] = [
    {
      timestamp: new Date(nowMs).toISOString(),
      ms: nowMs,
      label: "Evaluation baseline (now)",
      eventKind: "now",
      obligationDelta: ZERO,
      expiredQuoteIds: [],
      expiredEvidenceIds: [],
    },
  ];

  let obligationsTotal = ZERO;
  if (activeObligations.length > 0) {
    for (const ob of activeObligations) {
      const obMs = parseIsoMs(ob.deadline, `obligation ${ob.id} deadline`);
      obligationsTotal = exactAdd(obligationsTotal, ob.amount);
      seeds.push({
        timestamp: new Date(obMs).toISOString(),
        ms: obMs,
        label: `Obligation due: ${ob.name}`,
        eventKind: "obligation_due",
        obligationDelta: exactAdd(ob.amount, ZERO),
        expiredQuoteIds: [],
        expiredEvidenceIds: [],
      });
    }
  } else {
    // Preserve pre-computed obligation_due deltas from snapshot.temporal.timeline if state.obligations was empty.
    const existingPts = [...snapshot.temporal.timeline].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
    let prevCum = ZERO;
    for (const pt of existingPts) {
      const cum = exactAdd(pt.cumulativeCommitmentsDue, ZERO);
      if (pt.eventKind === "obligation_due") {
        const delta = exactSubFloorZero(cum, prevCum);
        obligationsTotal = exactAdd(obligationsTotal, delta);
        seeds.push({
          timestamp: pt.timestamp,
          ms: parseIsoMs(pt.timestamp, "timeline timestamp"),
          label: pt.label,
          eventKind: "obligation_due",
          obligationDelta: delta,
          expiredQuoteIds: [...pt.expiredQuoteIds],
          expiredEvidenceIds: [...pt.expiredEvidenceIds],
        });
      }
      prevCum = maxUnits(prevCum, cum);
    }
  }

  for (const pt of snapshot.temporal.timeline) {
    if (pt.eventKind === "transfer_eta") {
      seeds.push({
        timestamp: pt.timestamp,
        ms: parseIsoMs(pt.timestamp, "transfer_eta timestamp"),
        label: pt.label,
        eventKind: "transfer_eta",
        obligationDelta: ZERO,
        expiredQuoteIds: [],
        expiredEvidenceIds: [],
      });
    }
  }

  const seenQuoteExpiries = new Set<string>();
  for (const strat of strategies) {
    for (const node of strat.actionGraph.nodes) {
      if (!node.expiresAt) continue;
      const key = `${node.actionId}::${node.expiresAt}`;
      if (seenQuoteExpiries.has(key)) continue;
      seenQuoteExpiries.add(key);
      const qMs = parseIsoMs(node.expiresAt, `action ${node.actionId} expiresAt`);
      if (deadlineMs === null || qMs <= deadlineMs) {
        seeds.push({
          timestamp: new Date(qMs).toISOString(),
          ms: qMs,
          label: `Action/quote expiry: ${node.actionId}`,
          eventKind: "quote_expiry",
          obligationDelta: ZERO,
          expiredQuoteIds: [node.actionId],
          expiredEvidenceIds: [],
        });
      }
    }
  }

  for (const ev of snapshot.evidence.records) {
    if (!ev.expiresAt) continue;
    const evMs = parseIsoMs(ev.expiresAt, `evidence ${ev.evidenceId} expiresAt`);
    if (deadlineMs === null || evMs <= deadlineMs) {
      seeds.push({
        timestamp: new Date(evMs).toISOString(),
        ms: evMs,
        label: `Evidence expiry: ${ev.evidenceId}`,
        eventKind: "evidence_expiry",
        obligationDelta: ZERO,
        expiredQuoteIds: [],
        expiredEvidenceIds: [ev.evidenceId],
      });
    }
  }

  if (deadlineMs !== null) {
    seeds.push({
      timestamp: new Date(deadlineMs).toISOString(),
      ms: deadlineMs,
      label: "Objective deadline",
      eventKind: "objective_deadline",
      obligationDelta: ZERO,
      expiredQuoteIds: [],
      expiredEvidenceIds: [],
    });
  }

  seeds.sort((a, b) => {
    if (a.ms !== b.ms) return a.ms - b.ms;
    return TIMELINE_EVENT_ORDER[a.eventKind] - TIMELINE_EVENT_ORDER[b.eventKind];
  });

  const confirmedFutureCommitments = maxUnits(
    snapshot.temporal.buckets.confirmedFutureCommitments,
    obligationsTotal
  );

  const settleSym = snapshot.state.settlementAsset.symbol.toUpperCase();
  const effectiveReserve: BaseUnits =
    settleSym === "USDC" || settleSym === "USDT" || settleSym === "USDT0"
      ? (snapshot.state.policy.minTreasuryReserveUsdc ?? ZERO)
      : ZERO;

  // Overdue obligations (due <= now) reduce projected balance right from now without double-counting at nowMs; never add incoming/uncertain funds.
  let overdueAcc = ZERO;
  let postNowAcc = ZERO;
  let reachedNow = false;
  const overdueTotal = seeds
    .filter((s) => s.eventKind === "obligation_due" && s.ms <= nowMs)
    .reduce((acc, s) => exactAdd(acc, s.obligationDelta), ZERO);

  const timeline: LiquidityTimelinePoint[] = [];
  let peakProjectedShortfall: BaseUnits | null = currentlyAvailable === null ? null : ZERO;
  let currentShortfall: BaseUnits | null = null;

  for (const seed of seeds) {
    if (seed.eventKind === "now") {
      reachedNow = true;
    } else if (seed.eventKind === "obligation_due") {
      if (seed.ms <= nowMs) {
        overdueAcc = exactAdd(overdueAcc, seed.obligationDelta);
      } else {
        postNowAcc = exactAdd(postNowAcc, seed.obligationDelta);
      }
    }
    const cumulativeCommitments = exactAdd(reachedNow ? overdueTotal : overdueAcc, postNowAcc);

    const effectiveCommitments =
      seed.eventKind === "objective_deadline"
        ? maxUnits(cumulativeCommitments, confirmedFutureCommitments)
        : cumulativeCommitments;

    const confirmedProjectedAvailable = nullableSubFloorZero(currentlyAvailable, effectiveCommitments);
    let projectedShortfall: BaseUnits | null = null;

    if (currentlyAvailable !== null) {
      if (targetBalance !== null) {
        const totalNeeded = exactAdd(targetBalance, effectiveCommitments);
        projectedShortfall = exactSubFloorZero(totalNeeded, currentlyAvailable);
      } else {
        const totalNeeded = exactAdd(effectiveReserve, effectiveCommitments);
        projectedShortfall = exactSubFloorZero(totalNeeded, currentlyAvailable);
      }
      if (peakProjectedShortfall === null || toBi(projectedShortfall) > toBi(peakProjectedShortfall)) {
        peakProjectedShortfall = projectedShortfall;
      }
      if (seed.eventKind === "now") {
        currentShortfall = projectedShortfall;
      }
    }

    timeline.push({
      timestamp: seed.timestamp,
      label: seed.label,
      eventKind: seed.eventKind,
      confirmedProjectedAvailable,
      cumulativeCommitmentsDue: effectiveCommitments,
      projectedShortfall,
      expiredQuoteIds: seed.expiredQuoteIds,
      expiredEvidenceIds: seed.expiredEvidenceIds,
    });
  }

  return {
    timeline,
    peakProjectedShortfall,
    currentShortfall: currentShortfall ?? snapshot.temporal.currentShortfall,
    confirmedFutureCommitments,
  };
}

/**
 * Evaluates the dynamic liquidity horizon across a unified financial world snapshot and candidate strategies.
 * Strictly excludes uncertain/conditional/in-flight incoming funds from spendable liquidity, and computes
 * DAG critical paths with quote/evidence/authorization expirations via `computeOperationCriticalPath`.
 */
export function analyzeDynamicLiquidityHorizon(
  snapshot: UnifiedFinancialWorldSnapshot,
  strategies: CandidateStrategyPlan[],
  nowIso?: string
): DynamicLiquidityHorizonResult {
  const evaluatedAtIso = nowIso ?? snapshot.temporal.evaluatedAt ?? snapshot.capturedAt;
  const nowMs = parseIsoMs(evaluatedAtIso, "nowIso");
  const objective = resolveObjective(snapshot);
  const deadlineIso = snapshot.temporal.deadline ?? objective?.deadline ?? null;
  const deadlineMs = deadlineIso ? parseIsoMs(deadlineIso, "deadline") : null;
  const timeRemainingSeconds = deadlineMs !== null ? (deadlineMs - nowMs) / 1000 : null;

  const currentlyAvailable = computeConfirmedSpendableLiquidity(snapshot);
  const activeObligations = getActiveSettlementObligations(snapshot, deadlineMs);

  const st = snapshot.state.settlementTotals;
  const unavailableLiquidity = maxUnits(
    snapshot.temporal.buckets.unavailableLiquidity,
    exactAdd(st.reservedCapital, st.committedCapital)
  );
  const estimatedIncoming = maxUnits(
    snapshot.temporal.buckets.estimatedIncoming,
    st.inFlightIncomingExcluded
  );
  const conditionalLiquidity = exactAdd(snapshot.temporal.buckets.conditionalLiquidity, ZERO);
  const uncertainLiquidity = exactAdd(snapshot.temporal.buckets.uncertainLiquidity, ZERO);
  const conditionalIncomingExcludedUsdc = exactAdd(
    estimatedIncoming,
    exactAdd(conditionalLiquidity, uncertainLiquidity)
  );

  const timelineResult = buildUpdatedTimeline({
    snapshot,
    strategies,
    nowIso: new Date(nowMs).toISOString(),
    deadlineIso,
    currentlyAvailable,
    targetBalance: objective ? objective.targetAmount : null,
    activeObligations,
  });

  const buckets: LiquidityBucketBreakdown = {
    currentlyAvailable,
    confirmedFutureCommitments: timelineResult.confirmedFutureCommitments,
    estimatedIncoming,
    conditionalLiquidity,
    uncertainLiquidity,
    unavailableLiquidity,
  };

  const limitations = [...snapshot.temporal.limitations];
  if (currentlyAvailable === null) {
    limitations.push(
      "Missing verified settlement balance observation; spendable settlement liquidity remains null."
    );
  }
  if (toBi(conditionalIncomingExcludedUsdc) > ZERO_BI) {
    limitations.push(
      `Excluded ${conditionalIncomingExcludedUsdc} base units of in-flight/conditional/uncertain incoming funds from confirmed spendable liquidity.`
    );
  }

  const criticalPaths: CriticalPathAssessment[] = [];
  const strategySafeStartsMs: number[] = [];
  const strategyMarginsSec: number[] = [];

  if (deadlineIso !== null) {
    for (const strategy of strategies) {
      const timing = evaluateStrategyTiming({
        snapshot,
        strategy,
        deadlineIso,
        nowIso: new Date(nowMs).toISOString(),
      });
      criticalPaths.push(timing.assessment);
      strategySafeStartsMs.push(timing.latestSafeExecutionMs);
      strategyMarginsSec.push(timing.safetyMarginSeconds);
    }
  } else {
    limitations.push("No objective deadline present; critical path and safety margin cannot be bounded.");
  }

  let latestSafeExecutionAt: IsoTimestamp | null = null;
  let remainingSafetyMarginSeconds: number | null = null;

  if (strategySafeStartsMs.length > 0) {
    const minStartMs = Math.min(...strategySafeStartsMs);
    latestSafeExecutionAt = new Date(minStartMs).toISOString();
    remainingSafetyMarginSeconds = Math.min(...strategyMarginsSec);
  } else if (deadlineMs !== null) {
    const existingRoutes = snapshot.temporal.routeCriticalPaths;
    if (existingRoutes.length > 0) {
      const minStartMs = Math.min(...existingRoutes.map((r) => parseIsoMs(r.latestSafeStartAt, "route latestSafeStartAt")));
      latestSafeExecutionAt = new Date(minStartMs).toISOString();
      remainingSafetyMarginSeconds = (minStartMs - nowMs) / 1000;
    } else {
      latestSafeExecutionAt = new Date(deadlineMs).toISOString();
      remainingSafetyMarginSeconds = timeRemainingSeconds;
    }
  }

  const obligationShortfall =
    currentlyAvailable !== null &&
    toBi(timelineResult.confirmedFutureCommitments) > toBi(currentlyAvailable);
  const allCriticalPathsInfeasible =
    criticalPaths.length > 0 && criticalPaths.every((cp) => !cp.temporallyFeasibleConservative);
  const potentialDeadlineViolation =
    (timeRemainingSeconds !== null && timeRemainingSeconds < 0) ||
    obligationShortfall ||
    allCriticalPathsInfeasible ||
    (snapshot.temporal.potentialDeadlineViolation && criticalPaths.length === 0);

  const temporal: TemporalHorizonSnapshot = {
    workspaceId: snapshot.workspaceId,
    environment: snapshot.environment,
    objectiveId: snapshot.objectiveId ?? objective?.id ?? null,
    evaluatedAt: new Date(nowMs).toISOString(),
    deadline: deadlineIso,
    timeRemainingSeconds,
    buckets,
    currentShortfall: timelineResult.currentShortfall,
    peakProjectedShortfall: timelineResult.peakProjectedShortfall,
    potentialDeadlineViolation,
    timeline: timelineResult.timeline,
    routeCriticalPaths: criticalPaths.length > 0 ? criticalPaths : snapshot.temporal.routeCriticalPaths,
    limitations: Array.from(new Set(limitations)),
  };

  return {
    snapshotRevisionHash: snapshot.revisionHash,
    temporal,
    criticalPaths,
    latestSafeExecutionAt,
    remainingSafetyMarginSeconds,
    conditionalIncomingExcludedUsdc,
  };
}

// ------------------------------------------------------------------------------------------------------------------
// Dependency & Route Matching Helpers
// ------------------------------------------------------------------------------------------------------------------

function matchRouteAssessments(
  snapshot: UnifiedFinancialWorldSnapshot,
  strategy: CandidateStrategyPlan
): RouteRiskAssessment[] {
  const assessments = snapshot.risk?.routeAssessments ?? [];
  if (assessments.length === 0) return [];

  const direct = assessments.filter((ra) => ra.routeId === strategy.strategyId);
  if (direct.length > 0) return direct;

  const nodeCaps = new Set(strategy.actionGraph.nodes.map((n) => n.capabilityId));
  const byCapability = assessments.filter((ra) => nodeCaps.has(ra.routeId));
  if (byCapability.length > 0) return byCapability;

  const strategyNets = new Set(strategy.actionGraph.nodes.map((n) => n.network));
  const strategyProts = new Set(strategy.actionGraph.nodes.map((n) => n.protocol.toLowerCase()));
  const candidates = snapshot.liquidity?.candidates ?? [];
  const matchingCandidateRouteIds = new Set(
    candidates
      .filter(
        (c) =>
          (strategyNets.has(c.sourceAsset.network) || strategyNets.has(c.destinationAsset.network)) &&
          c.protocols.some((p) => strategyProts.has(p.toLowerCase()))
      )
      .map((c) => c.routeId)
  );
  return assessments.filter((ra) => matchingCandidateRouteIds.has(ra.routeId));
}

function getActionLegs(strategy: CandidateStrategyPlan): TypedFinancialAction[] {
  const execNodes = strategy.actionGraph.nodes.filter(
    (n) => n.kind !== "inspect_treasury" && n.kind !== "reconcile_transaction"
  );
  if (execNodes.length > 0) return execNodes;
  return strategy.actionGraph.nodes;
}

function getAffectedNodesForDependency(
  snapshot: UnifiedFinancialWorldSnapshot,
  strategy: CandidateStrategyPlan,
  dep: SharedRiskDependency
): TypedFinancialAction[] {
  const legs = getActionLegs(strategy);
  const depIdLower = dep.identifier.toLowerCase();
  const routeMatch =
    dep.affectedRouteIds.includes(strategy.strategyId) ||
    legs.some((n) => dep.affectedRouteIds.includes(n.capabilityId));

  if (dep.dependencyType === "network") {
    const netNodes = legs.filter((n) => n.network === dep.identifier);
    if (netNodes.length > 0) return netNodes;
    return routeMatch ? legs : [];
  }

  if (dep.dependencyType === "bridge") {
    const bridgeNodes = legs.filter((n) => {
      const pLower = n.protocol.toLowerCase();
      if (pLower.includes(depIdLower) || depIdLower.includes(pLower)) return true;
      if (n.kind === "transfer_cross_chain") return true;
      return false;
    });
    if (bridgeNodes.length > 0) return bridgeNodes;
    return routeMatch ? legs : [];
  }

  if (dep.dependencyType === "liquidity_pool") {
    const parts = depIdLower.split("::");
    const poolNet = parts[0] ?? "";
    const poolProt = parts[1] ?? "";
    const swapNodes = legs.filter((n) => {
      const isSwap =
        n.kind === "execute_local_conversion" ||
        n.kind === "execute_external_conversion" ||
        n.kind === "convert_destination_asset";
      if (!isSwap) return false;
      const netMatch = !poolNet || n.network.toLowerCase() === poolNet;
      const protMatch =
        !poolProt ||
        n.protocol.toLowerCase().includes(poolProt) ||
        poolProt.includes(n.protocol.toLowerCase());
      return netMatch && protMatch;
    });
    if (swapNodes.length > 0) return swapNodes;
    return routeMatch ? legs : [];
  }

  if (dep.dependencyType === "evidence_provider") {
    const evMatches = snapshot.evidence.records.some(
      (r) => r.providerId === dep.identifier && strategy.evidenceDependencies.includes(r.evidenceId)
    );
    if (evMatches || routeMatch) return legs;
    return [];
  }

  return [];
}

function getStrategyMatchingSharedDependencies(
  snapshot: UnifiedFinancialWorldSnapshot,
  strategy: CandidateStrategyPlan
): Array<{ dep: SharedRiskDependency; affectedNodes: TypedFinancialAction[] }> {
  const deps = snapshot.risk?.sharedDependencies ?? [];
  const results: Array<{ dep: SharedRiskDependency; affectedNodes: TypedFinancialAction[] }> = [];
  for (const dep of deps) {
    const affectedNodes = getAffectedNodesForDependency(snapshot, strategy, dep);
    if (affectedNodes.length > 0) {
      results.push({ dep, affectedNodes });
    }
  }
  return results;
}

function estimateBaselinePriceImpactBps(
  snapshot: UnifiedFinancialWorldSnapshot,
  strategy: CandidateStrategyPlan
): number {
  const candidates = snapshot.liquidity?.candidates ?? [];
  const direct = candidates.find((c) => c.routeId === strategy.strategyId);
  if (direct && direct.priceImpactBps !== null) return direct.priceImpactBps;

  const nodeCaps = new Set(strategy.actionGraph.nodes.map((n) => n.capabilityId));
  const matching = candidates.filter((c) => nodeCaps.has(c.routeId) && c.priceImpactBps !== null);
  if (matching.length > 0) {
    return matching.reduce((sum, c) => sum + (c.priceImpactBps ?? 0), 0);
  }
  return 0;
}

// ------------------------------------------------------------------------------------------------------------------
// Adversarial Digital Twin Scenario Evaluator
// ------------------------------------------------------------------------------------------------------------------

function evaluateSingleScenario(input: {
  snapshot: UnifiedFinancialWorldSnapshot;
  strategy: CandidateStrategyPlan;
  horizon: DynamicLiquidityHorizonResult;
  nowIso: string;
  deadlineIso: string | null;
  empiricalMode: "empirical" | "conservative_scenario_fallback";
  routeAssessments: RouteRiskAssessment[];
  sharedDeps: Array<{ dep: SharedRiskDependency; affectedNodes: TypedFinancialAction[] }>;
  scenarioId: StressScenarioId;
}): ScenarioEvaluation {
  const {
    snapshot,
    strategy,
    horizon,
    nowIso,
    deadlineIso,
    empiricalMode,
    routeAssessments,
    sharedDeps,
    scenarioId,
  } = input;

  const objective = resolveObjective(snapshot);
  const limits = resolvePolicyLimits(snapshot, objective);
  const availStr = horizon.temporal.buckets.currentlyAvailable;
  const availBi = availStr !== null ? toBi(availStr) : null;
  const commitmentsBi = toBi(horizon.temporal.buckets.confirmedFutureCommitments);
  const requiredBi = toBi(strategy.incrementalFundingRequired);
  const baseSettledBi = toBi(strategy.estimatedSettlement);
  const baseCostBi = toBi(strategy.estimatedCostUsdc);
  const capexBi = computeStrategyCapitalOutlayBi(snapshot, strategy);

  const nodes = strategy.actionGraph.nodes;
  const execLegs = getActionLegs(strategy);
  const isNoAction =
    strategy.category === "no_action" ||
    strategy.fundingMode === "none" ||
    (execLegs.length === 0 && baseSettledBi === ZERO_BI && baseCostBi === ZERO_BI);
  const actionableTxKinds = new Set<TypedFinancialAction["kind"]>([
    "execute_local_conversion",
    "execute_external_conversion",
    "transfer_cross_chain",
    "convert_destination_asset",
    "associate_token",
    "approve_allowance",
  ]);
  const isActionableTimingNode = (orig: TypedFinancialAction | undefined): boolean =>
    orig === undefined || actionableTxKinds.has(orig.kind);

  const assumptions: string[] = [];
  let conservativeCostBi = baseCostBi;
  let conservativeSettledBi = baseSettledBi;
  let effectiveSlippageBps = estimateBaselinePriceImpactBps(snapshot, strategy);
  let stressedAvailBi = availBi;
  let operationalBreak = false;
  let description = "";

  const timingNodes = buildTimingNodesFromStrategy(strategy);
  let stressedTimingNodes = timingNodes.map((n) => ({ ...n }));

  const qBpsQuantiles = routeAssessments.find((r) => r.quoteToFillBpsQuantiles !== null)?.quoteToFillBpsQuantiles ?? null;
  const durQuantiles = routeAssessments.find((r) => r.durationSecondsQuantiles !== null)?.durationSecondsQuantiles ?? null;

  // Compute per-leg dependency hit map so correlated failures impact every affected leg and compound.
  const depHitsByNodeId = new Map<string, SharedRiskDependency[]>();
  for (const { dep, affectedNodes } of sharedDeps) {
    for (const node of affectedNodes) {
      const arr = depHitsByNodeId.get(node.actionId) ?? [];
      arr.push(dep);
      depHitsByNodeId.set(node.actionId, arr);
    }
  }

  const computeNodeStressedSettlement = (
    perLegBpsLoss: (node: TypedFinancialAction) => number
  ): { totalOut: bigint; totalSlippageBps: number } => {
    if (execLegs.length === 0 || baseSettledBi === ZERO_BI) {
      return { totalOut: baseSettledBi, totalSlippageBps: 0 };
    }

    const isValueLeg = (leg: TypedFinancialAction): boolean =>
      leg.kind === "execute_local_conversion" ||
      leg.kind === "execute_external_conversion" ||
      leg.kind === "transfer_cross_chain" ||
      leg.kind === "convert_destination_asset";

    const valueLegs = execLegs.filter(isValueLeg);
    if (valueLegs.length === 0) {
      return { totalOut: baseSettledBi, totalSlippageBps: 0 };
    }

    const valueById = new Map(valueLegs.map((l) => [l.actionId.trim(), l]));
    const incomingValueDeps = new Map<string, string[]>();
    const outgoingValueDeps = new Map<string, string[]>();
    for (const leg of valueLegs) {
      const id = leg.actionId.trim();
      incomingValueDeps.set(id, []);
      outgoingValueDeps.set(id, []);
    }

    const allById = new Map(nodes.map((n) => [n.actionId.trim(), n]));
    const allDeps = new Map<string, string[]>();
    for (const n of nodes) {
      allDeps.set(n.actionId.trim(), [...n.dependsOn.map((d) => d.trim())]);
    }
    for (const e of strategy.actionGraph.edges) {
      const arr = allDeps.get(e.to.trim()) ?? [];
      arr.push(e.from.trim());
      allDeps.set(e.to.trim(), arr);
    }

    const findValueAncestors = (startId: string): string[] => {
      const found = new Set<string>();
      const visited = new Set<string>();
      const stack = [...(allDeps.get(startId) ?? [])];
      while (stack.length > 0) {
        const cur = stack.pop()!;
        if (visited.has(cur)) continue;
        visited.add(cur);
        if (valueById.has(cur)) {
          found.add(cur);
        } else if (allById.has(cur)) {
          for (const p of allDeps.get(cur) ?? []) stack.push(p);
        }
      }
      return Array.from(found);
    };

    for (const leg of valueLegs) {
      const id = leg.actionId.trim();
      const ancestors = findValueAncestors(id);
      incomingValueDeps.set(id, ancestors);
      for (const anc of ancestors) {
        outgoingValueDeps.get(anc)!.push(id);
      }
    }

    const inDeg = new Map<string, number>();
    const q: string[] = [];
    for (const leg of valueLegs) {
      const id = leg.actionId.trim();
      const deg = incomingValueDeps.get(id)!.length;
      inDeg.set(id, deg);
      if (deg === 0) q.push(id);
    }

    const FACTOR_SCALE = BPS_DENOM_BI * BPS_DENOM_BI;
    const retainedRatio = new Map<string, bigint>();
    for (let i = 0; i < q.length; i++) {
      const id = q[i];
      const leg = valueById.get(id)!;
      const preds = incomingValueDeps.get(id)!;
      let baseRatio = FACTOR_SCALE;
      if (preds.length === 1) {
        baseRatio = retainedRatio.get(preds[0]) ?? FACTOR_SCALE;
      } else if (preds.length > 1) {
        let sumWeight = ZERO_BI;
        let sumWeightedRatio = ZERO_BI;
        for (const p of preds) {
          const w = maxBi(ONE_BI, toBi(valueById.get(p)!.outputs.expectedAmount));
          sumWeight += w;
          sumWeightedRatio += w * (retainedRatio.get(p) ?? FACTOR_SCALE);
        }
        baseRatio = sumWeight > ZERO_BI ? sumWeightedRatio / sumWeight : FACTOR_SCALE;
      }
      const legBps = Math.min(10_000, Math.max(0, perLegBpsLoss(leg)));
      const ownFactor = BigInt(10_000 - legBps);
      retainedRatio.set(id, (baseRatio * ownFactor) / BPS_DENOM_BI);

      for (const nxt of outgoingValueDeps.get(id) ?? []) {
        const nd = inDeg.get(nxt)! - 1;
        inDeg.set(nxt, nd);
        if (nd === 0) q.push(nxt);
      }
    }

    const terminalLegs = valueLegs.filter((l) => (outgoingValueDeps.get(l.actionId.trim()) ?? []).length === 0);
    const terminals = terminalLegs.length > 0 ? terminalLegs : valueLegs;
    let totalWeight = ZERO_BI;
    let weightedRatioSum = ZERO_BI;
    for (const leg of terminals) {
      const w = maxBi(ONE_BI, toBi(leg.outputs.expectedAmount));
      const r = retainedRatio.get(leg.actionId.trim()) ?? FACTOR_SCALE;
      totalWeight += w;
      weightedRatioSum += w * r;
    }
    const avgRetainedRatio = totalWeight > ZERO_BI ? weightedRatioSum / totalWeight : FACTOR_SCALE;
    const totalOut = (baseSettledBi * avgRetainedRatio) / FACTOR_SCALE;
    const lossRatioBps = Number(((FACTOR_SCALE - avgRetainedRatio) * BPS_DENOM_BI) / FACTOR_SCALE);
    return { totalOut, totalSlippageBps: Math.min(10_000, Math.max(0, lossRatioBps)) };
  };

  const findMatchedCandidate = (leg: TypedFinancialAction) => {
    const candidates = snapshot.liquidity?.candidates ?? [];
    return (
      candidates.find((c) => leg.actionId.includes(c.routeId) || c.routeId === leg.capabilityId) ?? null
    );
  };

  const isStableAssetSymbol = (assetId: string, net: NetworkId): boolean => {
    const clean = normalizeAssetId(assetId);
    if (clean === "usdc" || clean === "usdt" || clean === "usdt0") return true;
    const matched = snapshot.state.ledgers.find(
      (l) => l.asset.network === net && normalizeAssetId(l.asset.assetId) === clean
    );
    if (!matched) return false;
    const sym = matched.asset.symbol.toUpperCase();
    return sym === "USDC" || sym === "USDT" || sym === "USDT0";
  };

  const checkVerifiedExactOutputBuffer = (
    leg: TypedFinancialAction,
    shockBps: number,
    requireHalfPoolDepth: boolean
  ): { absorbsInInput: boolean; effectiveBps: number } => {
    const cand = findMatchedCandidate(leg);
    if (!cand || cand.priceImpactBps === null) {
      return { absorbsInInput: false, effectiveBps: shockBps };
    }
    const legOutBi = toBi(leg.outputs.expectedAmount);
    const isSameStable =
      isStableAssetSymbol(cand.sourceAsset.assetId, cand.sourceAsset.network) &&
      isStableAssetSymbol(cand.destinationAsset.assetId, cand.destinationAsset.network);
    const hasPoolDepth =
      cand.poolReserves !== null &&
      toBi(cand.poolReserves.reserveOut) > ZERO_BI &&
      (!requireHalfPoolDepth || toBi(cand.poolReserves.reserveOut) / BigInt(2) > legOutBi);
    if (!isSameStable && !(cand.mode === "exact_output" && hasPoolDepth)) {
      return { absorbsInInput: false, effectiveBps: shockBps };
    }
    const stressedImpact = Math.max(
      cand.priceImpactBps,
      requireHalfPoolDepth ? cand.priceImpactBps * 2 : Math.ceil(cand.priceImpactBps * 1.5)
    );
    if (limits.maxSlippageBps !== null && stressedImpact > limits.maxSlippageBps) {
      return { absorbsInInput: false, effectiveBps: stressedImpact };
    }
    const srcClean = normalizeAssetId(cand.sourceAsset.assetId);
    const srcLedgers = snapshot.state.ledgers.filter(
      (l) => l.walletRole !== "read_only" && l.asset.network === cand.sourceAsset.network && normalizeAssetId(l.asset.assetId) === srcClean
    );
    if (srcLedgers.some((l) => l.availableCapital === null)) {
      return { absorbsInInput: false, effectiveBps: stressedImpact };
    }
    if (srcLedgers.length === 0) {
      return { absorbsInInput: false, effectiveBps: stressedImpact };
    }
    const srcAvail = srcLedgers.reduce(
      (sum, l) => sum + (l.availableCapital !== null ? toBi(l.availableCapital) : ZERO_BI),
      ZERO_BI
    );
    const allocSrc = strategy.allocations
      .filter((a) => !/fee|gas|cost/i.test(a.role) && a.network === cand.sourceAsset.network && normalizeAssetId(a.assetId) === srcClean)
      .reduce((sum, a) => sum + toBi(a.amount), ZERO_BI);
    const reqIn =
      allocSrc > ZERO_BI
        ? allocSrc
        : cand.executableAmountIn !== null
          ? toBi(cand.executableAmountIn)
          : null;
    if (reqIn === null) {
      return { absorbsInInput: false, effectiveBps: stressedImpact };
    }
    const worstIn = toBi(applyBpsCeil(reqIn.toString(), 10_000 + stressedImpact));
    if (srcAvail >= worstIn) {
      return { absorbsInInput: true, effectiveBps: stressedImpact };
    }
    return { absorbsInInput: false, effectiveBps: stressedImpact };
  };

  if (scenarioId === "adverse_price_movement") {
    description = "Adverse spot/quote price movement across conversion and transfer legs.";
    if (!isNoAction) {
      const baseBps =
        empiricalMode === "empirical" && qBpsQuantiles !== null
          ? Math.max(0, Math.ceil(qBpsQuantiles.p90))
          : 300;
      const poolDeps = sharedDeps.filter(
        (d) => d.dep.dependencyType === "liquidity_pool" || d.dep.dependencyType === "network"
      );
      let maxVerifiedSlippage = 0;
      const { totalOut, totalSlippageBps } = computeNodeStressedSettlement((leg) => {
        const hits = (depHitsByNodeId.get(leg.actionId) ?? []).filter(
          (d) => d.dependencyType === "liquidity_pool" || d.dependencyType === "network"
        );
        const corrMult = hits.some((d) => {
          const match = poolDeps.find((p) => p.dep.identifier === d.identifier);
          return (match?.affectedNodes.length ?? 0) >= 2;
        });
        const rawBps = corrMult ? Math.round(baseBps * 1.5) : baseBps;
        if (empiricalMode !== "empirical" && !corrMult) {
          const check = checkVerifiedExactOutputBuffer(leg, rawBps, false);
          maxVerifiedSlippage = Math.max(maxVerifiedSlippage, check.effectiveBps);
          if (check.absorbsInInput) return 0;
          return check.effectiveBps;
        }
        return rawBps;
      });
      conservativeSettledBi = totalOut;
      effectiveSlippageBps = Math.max(effectiveSlippageBps + totalSlippageBps, maxVerifiedSlippage);
      assumptions.push(
        empiricalMode === "empirical" && qBpsQuantiles
          ? `Applied empirical p90 quote-to-fill deterioration (${baseBps} bps baseline per value leg).`
          : maxVerifiedSlippage > 0 && totalSlippageBps === 0
            ? `Exact-output / 1:1 stablecoin buffer absorbs adverse spot move (${maxVerifiedSlippage} bps <= policy slippage limit).`
            : `Conservative fallback adverse price move of ${baseBps} bps per conversion/transfer leg.`
      );
      if (poolDeps.some((p) => p.affectedNodes.length >= 2)) {
        assumptions.push("Correlated shared network/pool dependency compounded price deterioration across multiple legs (1.5x per shared leg).");
      }
    } else {
      assumptions.push("No active conversion or transfer operations; price movement does not reduce existing settlement capital.");
    }
  } else if (scenarioId === "liquidity_deterioration") {
    description = "Order-book / AMM liquidity depth contraction causing elevated price impact.";
    if (!isNoAction) {
      const baseBps =
        empiricalMode === "empirical" && qBpsQuantiles !== null
          ? Math.max(0, Math.ceil(qBpsQuantiles.max))
          : 500;
      const poolDeps = sharedDeps.filter((d) => d.dep.dependencyType === "liquidity_pool");
      let maxVerifiedSlippage = 0;
      const { totalOut, totalSlippageBps } = computeNodeStressedSettlement((leg) => {
        const hits = (depHitsByNodeId.get(leg.actionId) ?? []).filter(
          (d) => d.dependencyType === "liquidity_pool"
        );
        const multiLegOnSamePool = hits.some((d) => {
          const match = poolDeps.find((p) => p.dep.identifier === d.identifier);
          return (match?.affectedNodes.length ?? 0) >= 2;
        });
        const rawBps = multiLegOnSamePool ? Math.round(baseBps * 1.5) : baseBps;
        if (empiricalMode !== "empirical" && !multiLegOnSamePool) {
          const check = checkVerifiedExactOutputBuffer(leg, rawBps, true);
          maxVerifiedSlippage = Math.max(maxVerifiedSlippage, check.effectiveBps);
          if (check.absorbsInInput) return 0;
          return check.effectiveBps;
        }
        return rawBps;
      });
      conservativeSettledBi = totalOut;
      effectiveSlippageBps = Math.max(effectiveSlippageBps + totalSlippageBps, maxVerifiedSlippage);
      assumptions.push(
        empiricalMode === "empirical" && qBpsQuantiles
          ? `Applied empirical max quote-to-fill deterioration (${baseBps} bps) for shallow liquidity stress.`
          : maxVerifiedSlippage > 0 && totalSlippageBps === 0
            ? `Verified 50% AMM pool depth & source buffer absorb liquidity stress (${maxVerifiedSlippage} bps) on exact-output route.`
            : `Conservative fallback liquidity contraction of ${baseBps} bps across swap/transfer legs.`
      );
      if (poolDeps.some((p) => p.affectedNodes.length >= 2)) {
        assumptions.push("Multiple legs draw from the same shared liquidity_pool dependency; compounded depth impact applied (1.5x).");
      }
    } else {
      assumptions.push("No active market liquidity conversion legs.");
    }
  } else if (scenarioId === "increased_fees") {
    description = "Gas, protocol, and cross-chain relayer fee surge across execution operations.";
    if (!isNoAction) {
      const infraDeps = sharedDeps.filter(
        (d) => d.dep.dependencyType === "network" || d.dep.dependencyType === "bridge"
      );
      const sumNodeCosts = nodes.reduce((acc, n) => acc + toBi(n.estimatedCostUsdc), ZERO_BI);
      if (sumNodeCosts > ZERO_BI) {
        let stressedNodesCost = ZERO_BI;
        for (const node of nodes) {
          const nodeCost = toBi(node.estimatedCostUsdc);
          if (nodeCost === ZERO_BI) continue;
          const hits = (depHitsByNodeId.get(node.actionId) ?? []).filter(
            (d) => d.dependencyType === "network" || d.dependencyType === "bridge"
          );
          const sharedMultiLeg = hits.some((d) => {
            const match = infraDeps.find((x) => x.dep.identifier === d.identifier);
            return (match?.affectedNodes.length ?? 0) >= 2;
          });
          const multBps = sharedMultiLeg ? 25_000 : 20_000;
          stressedNodesCost += toBi(applyBpsCeil(nodeCost.toString(), multBps));
        }
        const unattributed = baseCostBi > sumNodeCosts ? baseCostBi - sumNodeCosts : ZERO_BI;
        conservativeCostBi = stressedNodesCost + toBi(applyBpsCeil(unattributed.toString(), 20_000));
      } else {
        const hasSharedMultiLeg = infraDeps.some((d) => d.affectedNodes.length >= 2);
        conservativeCostBi = toBi(applyBpsCeil(baseCostBi.toString(), hasSharedMultiLeg ? 25_000 : 20_000));
      }
      assumptions.push("Execution fees stressed to 2.0x baseline across active operations (2.5x on correlated multi-leg network/bridge dependencies).");
    } else {
      assumptions.push("No active execution operations; zero fee shock.");
    }
  } else if (scenarioId === "delayed_settlement") {
    description = "Transaction confirmation and cross-chain relayer settlement latency spike.";
    if (!isNoAction && stressedTimingNodes.length > 0) {
      const infraDeps = sharedDeps.filter(
        (d) => d.dep.dependencyType === "network" || d.dep.dependencyType === "bridge"
      );
      const baseScale =
        empiricalMode === "empirical" && durQuantiles !== null && durQuantiles.p90 > 0
          ? Math.max(
              1.0,
              durQuantiles.p90 / Math.max(1, strategy.conservativeDurationSeconds || 1)
            )
          : 1.5;

      const nodeById = new Map(nodes.map((n) => [n.actionId.trim(), n]));
      stressedTimingNodes = stressedTimingNodes.map((tn) => {
        const orig = nodeById.get(tn.nodeId);
        if (!isActionableTimingNode(orig)) {
          return tn;
        }
        const hits = orig
          ? (depHitsByNodeId.get(orig.actionId) ?? []).filter(
              (d) => d.dependencyType === "network" || d.dependencyType === "bridge"
            )
          : [];
        const sharedMultiLeg = hits.some((d) => {
          const match = infraDeps.find((x) => x.dep.identifier === d.identifier);
          return (match?.affectedNodes.length ?? 0) >= 2;
        });
        const mult = sharedMultiLeg ? Math.max(2.0, baseScale * 1.25) : baseScale;
        const bridgeBonus = orig?.kind === "transfer_cross_chain" ? (sharedMultiLeg ? 120 : 60) : 0;
        const baseDur = Math.max(tn.expectedSeconds, tn.conservativeSeconds);
        const nextCons = Math.ceil(baseDur * mult) + bridgeBonus;
        return {
          ...tn,
          expectedSeconds: Math.ceil(tn.expectedSeconds * mult) + bridgeBonus,
          conservativeSeconds: nextCons,
        };
      });
      assumptions.push(
        empiricalMode === "empirical" && durQuantiles
          ? `Scaled operation durations using empirical duration quantiles (min ${round2(baseScale)}x, 2.0x+ on correlated multi-leg network/bridge dependencies).`
          : `Conservative fallback latency multiplier (${round2(baseScale)}x; 2.0x + bridge delay on correlated multi-leg dependencies).`
      );
    } else {
      assumptions.push("No active settlement timing nodes.");
    }
  } else if (scenarioId === "network_interruption") {
    description = "Temporary RPC/consensus or cross-chain bridge interruption across active infrastructure.";
    if (!isNoAction) {
      const infraDeps = sharedDeps.filter(
        (d) => d.dep.dependencyType === "network" || d.dep.dependencyType === "bridge"
      );
      const strategyNetworks = Array.from(new Set(execLegs.map((n) => n.network)));
      const anyNetAlreadyDown = strategyNetworks.some(
        (net: NetworkId) => snapshot.state.networkAvailability[net]?.status !== "available"
      );
      const hasCorrelatedInfra =
        infraDeps.length > 0 &&
        (execLegs.length > 1 || infraDeps.some((d) => d.dep.dependencyType === "bridge"));

      if (anyNetAlreadyDown || hasCorrelatedInfra) {
        operationalBreak = true;
        conservativeSettledBi = ZERO_BI;
        assumptions.push(
          hasCorrelatedInfra
            ? `Correlated network/bridge interruption hits all ${infraDeps.map((d) => `${d.dep.dependencyType}:${d.dep.identifier}`).join(", ")} legs simultaneously, halting settlement.`
            : "Unavailable network interruption prevents timely settlement."
        );
      } else {
        assumptions.push("Temporary network congestion applied causally to actionable transaction/bridge legs with 2.0x gas fee overhead.");
      }

      const nodeById = new Map(nodes.map((n) => [n.actionId.trim(), n]));
      stressedTimingNodes = stressedTimingNodes.map((tn) => {
        const orig = nodeById.get(tn.nodeId);
        if (!isActionableTimingNode(orig)) {
          return tn;
        }
        const baseDur = Math.max(tn.expectedSeconds, tn.conservativeSeconds);
        const hits = orig
          ? (depHitsByNodeId.get(orig.actionId) ?? []).filter(
              (d) => d.dependencyType === "network" || d.dependencyType === "bridge"
            )
          : [];
        const addSec = operationalBreak
          ? hits.length > 0
            ? 600 * hits.length
            : 600
          : orig?.kind === "transfer_cross_chain"
            ? 300
            : orig?.network.startsWith("hedera-")
              ? Math.min(120, Math.max(30, baseDur))
              : Math.min(180, Math.max(60, baseDur));
        return {
          ...tn,
          conservativeSeconds: baseDur + addSec,
        };
      });
      conservativeCostBi = toBi(applyBpsCeil(baseCostBi.toString(), hasCorrelatedInfra ? 25_000 : 20_000));
    } else {
      assumptions.push("No-action strategy requires no new network transactions.");
    }
  } else if (scenarioId === "evidence_failure") {
    description = "Evidence provider revocation, expiry, or conflicting contextual claims.";
    const evDeps = sharedDeps.filter((d) => d.dep.dependencyType === "evidence_provider");
    const reliesOnEvidence =
      strategy.evidenceDependencies.length > 0 ||
      evDeps.length > 0 ||
      snapshot.evidence.conflictingClaimsDetected ||
      snapshot.evidence.invalidatedDependencyCount > 0;

    if (reliesOnEvidence && !isNoAction) {
      operationalBreak = true;
      conservativeSettledBi = ZERO_BI;
      assumptions.push(
        evDeps.length > 0
          ? `Correlated evidence provider failure (${evDeps.map((d) => d.dep.identifier).join(", ")}) invalidates all dependent strategy operations.`
          : "Evidence dependency invalidation/conflict blocks safe execution under evidence failure."
      );
    } else {
      assumptions.push("Strategy does not rely on external paid evidence claims; unaffected by evidence failure.");
    }
  } else if (scenarioId === "partial_capital_availability") {
    description = "25% reduction in immediately deployable funding liquidity.";
    const keepBps = 7_500;
    if (isNoAction) {
      assumptions.push("No-action strategy requires zero incremental execution capital; confirmed settled balance remains intact.");
    } else {
      const settlementNet = snapshot.state.settlementNetwork;
      const settlementAssetClean = normalizeAssetId(snapshot.state.settlementAsset.assetId);

      // Sum non-fee funding allocations by (network, assetId)
      const fundingAllocs = new Map<string, { network: NetworkId; cleanId: string; amount: bigint }>();
      let settlementFundingSpentBi = ZERO_BI;
      for (const alloc of strategy.allocations) {
        if (/fee|gas|cost/i.test(alloc.role)) continue;
        const amt = toBi(alloc.amount);
        if (amt <= ZERO_BI) continue;
        const cleanId = normalizeAssetId(alloc.assetId);
        const key = `${alloc.network}::${cleanId}`;
        const cur = fundingAllocs.get(key);
        if (cur) {
          cur.amount += amt;
        } else {
          fundingAllocs.set(key, { network: alloc.network, cleanId, amount: amt });
        }
        if (alloc.network === settlementNet && cleanId === settlementAssetClean) {
          settlementFundingSpentBi += amt;
        }
      }

      if (availBi !== null && settlementFundingSpentBi > ZERO_BI) {
        const freeSettlementAboveReserve = availBi > limits.minTreasuryReserveBi ? availBi - limits.minTreasuryReserveBi : ZERO_BI;
        const stressedSpendable = toBi(applyBpsFloor(freeSettlementAboveReserve.toString(), keepBps));
        const unrecoveredSettlementCut = freeSettlementAboveReserve - stressedSpendable;
        stressedAvailBi = availBi > unrecoveredSettlementCut ? availBi - unrecoveredSettlementCut : ZERO_BI;
      }

      if (fundingAllocs.size === 0 && requiredBi > ZERO_BI) {
        if (availBi !== null) {
          const afterReserve = availBi > limits.minTreasuryReserveBi ? availBi - limits.minTreasuryReserveBi : ZERO_BI;
          const deployable = toBi(applyBpsFloor(afterReserve.toString(), keepBps));
          if (deployable < requiredBi) {
            conservativeSettledBi = (baseSettledBi * deployable) / requiredBi;
          }
        }
      } else if (fundingAllocs.size > 0) {
        // Compute genuine unallocated stablecoin cushion across non-settlement wallets & excess settlement reserve
        const isStableSym = (sym: string): boolean => {
          const u = sym.toUpperCase();
          return u === "USDC" || u === "USDT" || u === "USDT0";
        };
        let genuineBufferUsdc = ZERO_BI;
        for (const ledger of snapshot.state.ledgers) {
          if (ledger.walletRole === "read_only" || ledger.availableCapital === null) continue;
          if (!isStableSym(ledger.asset.symbol)) continue;
          const clean = normalizeAssetId(ledger.asset.assetId);
          if (ledger.asset.network === settlementNet && clean === settlementAssetClean) continue;
          const stressedStable = toBi(applyBpsFloor(ledger.availableCapital, keepBps));
          const usedOnAsset = fundingAllocs.get(`${ledger.asset.network}::${clean}`)?.amount ?? ZERO_BI;
          if (stressedStable > usedOnAsset) {
            genuineBufferUsdc += stressedStable - usedOnAsset;
          }
        }
        if (availBi !== null && objective) {
          const postSettle = availBi + baseSettledBi;
          const neededWithReserve = toBi(objective.targetAmount) + commitmentsBi + limits.minTreasuryReserveBi + conservativeCostBi;
          if (postSettle > neededWithReserve) {
            genuineBufferUsdc += postSettle - neededWithReserve;
          }
        }

        let minScaleNumerator = BPS_DENOM_BI;
        for (const { network, cleanId, amount } of fundingAllocs.values()) {
          const matchingLedgers = snapshot.state.ledgers.filter(
            (l) => l.walletRole !== "read_only" && l.asset.network === network && normalizeAssetId(l.asset.assetId) === cleanId
          );
          if (matchingLedgers.length === 0) continue;
          if (matchingLedgers.some((l) => l.availableCapital === null)) {
            minScaleNumerator = ZERO_BI;
            operationalBreak = true;
            assumptions.push(`Source wallet balance unobserved (null) for ${network}::${cleanId}.`);
            break;
          }
          const totalAvail = matchingLedgers.reduce(
            (sum, l) => sum + (l.availableCapital !== null ? toBi(l.availableCapital) : ZERO_BI),
            ZERO_BI
          );
          const isSettleAsset = network === settlementNet && cleanId === settlementAssetClean;
          const afterReserve = isSettleAsset
            ? totalAvail > limits.minTreasuryReserveBi
              ? totalAvail - limits.minTreasuryReserveBi
              : ZERO_BI
            : totalAvail;
          const stressedSourceAvail = toBi(applyBpsFloor(afterReserve.toString(), keepBps));
          if (stressedSourceAvail < amount) {
            const hasAtomicLocalExactOutput = execLegs.some(
              (n) => (n.kind === "execute_local_conversion" || n.kind === "convert_destination_asset") && n.network === network
            );
            const matchingLeg = execLegs.find(
              (n) => n.network === network && normalizeAssetId(n.inputs.assetId) === cleanId
            );
            const legOutUsdc = matchingLeg ? toBi(matchingLeg.outputs.expectedAmount) : baseSettledBi;
            const deficitUnits = amount - stressedSourceAvail;
            const deficitUsdc = amount > ZERO_BI ? (legOutUsdc * deficitUnits + amount - ONE_BI) / amount : ZERO_BI;
            if (hasAtomicLocalExactOutput && totalAvail >= amount && genuineBufferUsdc >= deficitUsdc + conservativeCostBi) {
              genuineBufferUsdc -= deficitUsdc;
            } else {
              const ratio = (stressedSourceAvail * BPS_DENOM_BI) / amount;
              if (ratio < minScaleNumerator) {
                minScaleNumerator = ratio;
              }
            }
          }
        }
        if (minScaleNumerator < BPS_DENOM_BI) {
          conservativeSettledBi = (baseSettledBi * minScaleNumerator) / BPS_DENOM_BI;
        }
      }
      assumptions.push("Conservative 25% availability haircut (2,500 bps) stressed against unencumbered source wallet funding capacity and reserves.");
    }
  }

  // Evaluate timing under stressed nodes
  let conservativeDurationSeconds: number | null = strategy.conservativeDurationSeconds;
  let violatesDeadline = false;
  if (deadlineIso !== null) {
    const timing = evaluateStrategyTiming({
      snapshot,
      strategy,
      deadlineIso,
      nowIso,
      overrideNodes: stressedTimingNodes,
    });
    conservativeDurationSeconds = timing.assessment.conservativeCriticalPathSeconds;
    violatesDeadline = !timing.assessment.temporallyFeasibleConservative;
  } else {
    // Without deadline, compute longest path duration if nodes exist
    if (stressedTimingNodes.length > 0) {
      const dummyDeadline = new Date(parseIsoMs(nowIso, "nowIso") + 86_400_000 * 365).toISOString();
      const timing = evaluateStrategyTiming({
        snapshot,
        strategy,
        deadlineIso: dummyDeadline,
        nowIso,
        overrideNodes: stressedTimingNodes,
      });
      conservativeDurationSeconds = timing.assessment.conservativeCriticalPathSeconds;
    }
  }

  // Compute shortfall under scenario
  const settlementShortfallBi = toBi(
    exactSubFloorZero(requiredBi.toString(), conservativeSettledBi.toString())
  );
  let targetShortfallBi = settlementShortfallBi;
  if (objective && stressedAvailBi !== null) {
    const totalNeeded = toBi(objective.targetAmount) + commitmentsBi;
    const totalAvailableWithStrategy = stressedAvailBi + conservativeSettledBi;
    const objGap =
      totalNeeded > totalAvailableWithStrategy ? totalNeeded - totalAvailableWithStrategy : ZERO_BI;
    targetShortfallBi = maxBi(settlementShortfallBi, objGap);
  } else if (availBi === null && strategy.fundingMode === "local") {
    assumptions.push("Settlement balance observation missing; local capital shortfall cannot be verified.");
  }

  // Check policy & reserve limits
  const exceedsCostCap =
    limits.maxExecutionCostBi !== null && conservativeCostBi > limits.maxExecutionCostBi;
  const exceedsCapexCap =
    limits.maxCapitalExpenditureBi !== null && capexBi > limits.maxCapitalExpenditureBi;
  const exceedsDailySpend = capexBi + conservativeCostBi > limits.maxDailySpendBi;
  const exceedsSlippageCap =
    limits.maxSlippageBps !== null && effectiveSlippageBps > limits.maxSlippageBps;

  let breachesReserve = false;
  if (availBi !== null && limits.minTreasuryReserveBi > ZERO_BI) {
    const basePostBalance = (stressedAvailBi ?? availBi) + conservativeSettledBi;
    const outflows = commitmentsBi + conservativeCostBi;
    const netReserve = basePostBalance > outflows ? basePostBalance - outflows : ZERO_BI;
    if (netReserve < limits.minTreasuryReserveBi) {
      breachesReserve = true;
    }
  }

  const unverifiedLocalBalance = availBi === null && strategy.fundingMode === "local";

  const feasibleUnderScenario =
    !operationalBreak &&
    !violatesDeadline &&
    targetShortfallBi === ZERO_BI &&
    !exceedsCostCap &&
    !exceedsCapexCap &&
    !exceedsDailySpend &&
    !exceedsSlippageCap &&
    !breachesReserve &&
    !unverifiedLocalBalance;

  return {
    scenarioId,
    description,
    conservativeCostUsdc: conservativeCostBi.toString(),
    conservativeSettlementOut: conservativeSettledBi.toString(),
    conservativeDurationSeconds,
    feasibleUnderScenario,
    shortfallUnderScenario: targetShortfallBi.toString(),
    violatesDeadline,
    assumptions,
  };
}

// ------------------------------------------------------------------------------------------------------------------
// 2. Reverse Stress Testing
// ------------------------------------------------------------------------------------------------------------------

/**
 * Deterministically computes the exact smallest adverse perturbation along all 5 risk dimensions
 * (`deadline_slack`, `spending_policy`, `max_loss`, `settlement_capital`, `operational_feasibility`)
 * that flips strategy feasibility, policy compliance, or deadline satisfaction.
 */
export function reverseStressTestStrategy(input: {
  snapshot: UnifiedFinancialWorldSnapshot;
  strategy: CandidateStrategyPlan;
  horizon: DynamicLiquidityHorizonResult;
  objectiveDeadline: string;
}): ReverseStressBoundary[] {
  const { snapshot, strategy, horizon, objectiveDeadline } = input;
  const nowIso = horizon.temporal.evaluatedAt ?? snapshot.capturedAt;
  const nowMs = parseIsoMs(nowIso, "evaluatedAt");
  const deadlineMs = parseIsoMs(objectiveDeadline, "objectiveDeadline");
  const remainingTimeSeconds = (deadlineMs - nowMs) / 1000;

  const objective = resolveObjective(snapshot);
  const limits = resolvePolicyLimits(snapshot, objective);
  const sharedDeps = getStrategyMatchingSharedDependencies(snapshot, strategy);

  const timing = evaluateStrategyTiming({
    snapshot,
    strategy,
    deadlineIso: new Date(deadlineMs).toISOString(),
    nowIso: new Date(nowMs).toISOString(),
  });
  const consDur = timing.assessment.conservativeCriticalPathSeconds;

  // 1. deadline_slack
  const deadlineSlackSeconds = remainingTimeSeconds - consDur;
  const deadlineBreached = deadlineSlackSeconds < 0;
  const smallestDelayToBreak = deadlineBreached ? 0 : Math.floor(deadlineSlackSeconds) + 1;
  const deadlineHeadroomPct =
    remainingTimeSeconds > 0 ? round2((deadlineSlackSeconds / remainingTimeSeconds) * 100) : null;
  const deadlineBoundary: ReverseStressBoundary = {
    strategyId: strategy.strategyId,
    dimension: "deadline_slack",
    smallestAdversePerturbation: deadlineBreached
      ? `0s delay (already exceeds deadline by ${round2(-deadlineSlackSeconds)}s)`
      : `+${smallestDelayToBreak}s delay (slack=${round2(deadlineSlackSeconds)}s before exceeding ${round2(remainingTimeSeconds)}s remaining window)`,
    thresholdValue: `${consDur}s <= ${round2(remainingTimeSeconds)}s`,
    headroomPercent: deadlineHeadroomPct,
    breaksAtScenario: "delayed_settlement",
  };

  // 2. spending_policy
  const currentCostBi = toBi(strategy.estimatedCostUsdc);
  const capexBi = computeStrategyCapitalOutlayBi(snapshot, strategy);
  const dailySpendBi = capexBi + currentCostBi;

  interface PolicyCandidate {
    label: string;
    current: bigint;
    limit: bigint;
    deltaToExceed: bigint;
    headroomBi: bigint;
  }
  const policyCandidates: PolicyCandidate[] = [];
  if (limits.maxExecutionCostBi !== null) {
    const headroom = limits.maxExecutionCostBi - currentCostBi;
    policyCandidates.push({
      label: "maxExecutionCostUsdc",
      current: currentCostBi,
      limit: limits.maxExecutionCostBi,
      deltaToExceed: headroom < ZERO_BI ? ZERO_BI : headroom + ONE_BI,
      headroomBi: headroom,
    });
  }
  if (limits.maxCapitalExpenditureBi !== null) {
    const headroom = limits.maxCapitalExpenditureBi - capexBi;
    policyCandidates.push({
      label: "maxCapitalExpenditureUsdc",
      current: capexBi,
      limit: limits.maxCapitalExpenditureBi,
      deltaToExceed: headroom < ZERO_BI ? ZERO_BI : headroom + ONE_BI,
      headroomBi: headroom,
    });
  }
  {
    const headroom = limits.maxDailySpendBi - dailySpendBi;
    policyCandidates.push({
      label: "maxDailySpendUsdc",
      current: dailySpendBi,
      limit: limits.maxDailySpendBi,
      deltaToExceed: headroom < ZERO_BI ? ZERO_BI : headroom + ONE_BI,
      headroomBi: headroom,
    });
  }

  policyCandidates.sort((a, b) => (a.deltaToExceed < b.deltaToExceed ? -1 : a.deltaToExceed > b.deltaToExceed ? 1 : 0));
  const bindingPolicy = policyCandidates[0];
  const policyPctIncrease = ratioPercentBigInt(bindingPolicy.deltaToExceed, bindingPolicy.current);
  const policyHeadroomPct = ratioPercentBigInt(bindingPolicy.headroomBi, bindingPolicy.limit);

  const spendingBoundary: ReverseStressBoundary = {
    strategyId: strategy.strategyId,
    dimension: "spending_policy",
    smallestAdversePerturbation:
      bindingPolicy.headroomBi < ZERO_BI
        ? `0 USDC base units (already exceeds ${bindingPolicy.label} by ${(-bindingPolicy.headroomBi).toString()} base units)`
        : `+${bindingPolicy.deltaToExceed.toString()} USDC base units (${policyPctIncrease !== null ? `+${policyPctIncrease}%` : "from 0"} increase on ${bindingPolicy.label})`,
    thresholdValue: `${bindingPolicy.limit.toString()} USDC base units (${bindingPolicy.label})`,
    headroomPercent: policyHeadroomPct,
    breaksAtScenario: "increased_fees",
  };

  // 3. max_loss
  const availStr = horizon.temporal.buckets.currentlyAvailable;
  const availBi = availStr !== null ? toBi(availStr) : null;
  const commitmentsBi = toBi(horizon.temporal.buckets.confirmedFutureCommitments);
  const settledBi = toBi(strategy.estimatedSettlement);
  const baseImpactBps = estimateBaselinePriceImpactBps(snapshot, strategy);

  let slippageDeltaBps: number | null = null;
  let slippageLimitDesc = "";
  let slippageHeadroomPct: number | null = null;
  if (limits.maxSlippageBps !== null) {
    const gap = limits.maxSlippageBps - baseImpactBps;
    slippageDeltaBps = gap < 0 ? 0 : gap + 1;
    slippageLimitDesc = `${limits.maxSlippageBps} bps maxSlippageBps`;
    slippageHeadroomPct = limits.maxSlippageBps > 0 ? round2((gap / limits.maxSlippageBps) * 100) : 0;
  }

  let reserveDeltaBps: number | null = null;
  let reserveLimitDesc = "";
  let reserveHeadroomPct: number | null = null;
  if (availBi !== null && limits.minTreasuryReserveBi > ZERO_BI) {
    const postBalance = availBi + settledBi - commitmentsBi - currentCostBi;
    const reserveHeadroomBi = postBalance - limits.minTreasuryReserveBi;
    if (reserveHeadroomBi < ZERO_BI) {
      reserveDeltaBps = 0;
      reserveLimitDesc = `${limits.minTreasuryReserveBi.toString()} USDC base units minTreasuryReserveUsdc`;
      reserveHeadroomPct = ratioPercentBigInt(reserveHeadroomBi, limits.minTreasuryReserveBi);
    } else if (settledBi > ZERO_BI && reserveHeadroomBi < settledBi) {
      const neededLossBi = reserveHeadroomBi + ONE_BI;
      reserveDeltaBps = Number((neededLossBi * BPS_DENOM_BI + settledBi - ONE_BI) / settledBi);
      reserveLimitDesc = `${limits.minTreasuryReserveBi.toString()} USDC base units minTreasuryReserveUsdc`;
      reserveHeadroomPct = ratioPercentBigInt(reserveHeadroomBi, settledBi);
    }
  }

  const useReserveBound =
    reserveDeltaBps !== null && (slippageDeltaBps === null || reserveDeltaBps < slippageDeltaBps);
  const bindingBps = useReserveBound ? reserveDeltaBps! : slippageDeltaBps;
  const maxLossHeadroomPct = useReserveBound ? reserveHeadroomPct : slippageHeadroomPct;
  const maxLossThreshold = useReserveBound
    ? reserveLimitDesc
    : slippageLimitDesc || `${limits.minTreasuryReserveBi.toString()} USDC base units minTreasuryReserveUsdc`;

  const maxLossBoundary: ReverseStressBoundary = {
    strategyId: strategy.strategyId,
    dimension: "max_loss",
    smallestAdversePerturbation:
      bindingBps === null
        ? "Unbounded (no maxSlippageBps or reachable minTreasuryReserveUsdc breach)"
        : bindingBps === 0
        ? `0 bps (already breaches ${maxLossThreshold})`
        : `+${bindingBps} bps adverse price/slippage deterioration`,
    thresholdValue: maxLossThreshold,
    headroomPercent: maxLossHeadroomPct,
    breaksAtScenario: bindingBps !== null ? "adverse_price_movement" : null,
  };

  // 4. settlement_capital
  const requiredBi = toBi(strategy.incrementalFundingRequired);
  let capCurrentBi: bigint | null = null;
  let capRequiredBi: bigint = requiredBi;
  let capLabel = "incrementalFundingRequired";

  if (requiredBi > ZERO_BI || settledBi > ZERO_BI) {
    capCurrentBi = settledBi;
    capRequiredBi = requiredBi;
  } else if (availBi !== null) {
    capCurrentBi = availBi;
    capRequiredBi = objective ? toBi(objective.targetAmount) + commitmentsBi : commitmentsBi;
    capLabel = objective ? "targetAmount + commitments" : "confirmedFutureCommitments";
  }

  let capPerturbation = "Insufficient verified balance data (currentlyAvailable is null)";
  let capHeadroomPct: number | null = null;
  if (capCurrentBi !== null) {
    const bufferBi = capCurrentBi - capRequiredBi;
    if (bufferBi < ZERO_BI) {
      capPerturbation = `0 USDC base units (already short by ${(-bufferBi).toString()} base units below ${capLabel})`;
      capHeadroomPct = ratioPercentBigInt(bufferBi, capCurrentBi > ZERO_BI ? capCurrentBi : capRequiredBi);
    } else {
      const deltaBi = bufferBi + ONE_BI;
      const pctReduction = ratioPercentBigInt(deltaBi, capCurrentBi);
      capHeadroomPct = ratioPercentBigInt(bufferBi, capCurrentBi);
      capPerturbation = `-${deltaBi.toString()} USDC base units (${pctReduction !== null ? `-${pctReduction}%` : "100%"} reduction in settled/available capital)`;
    }
  }

  const settlementBoundary: ReverseStressBoundary = {
    strategyId: strategy.strategyId,
    dimension: "settlement_capital",
    smallestAdversePerturbation: capPerturbation,
    thresholdValue: `${capRequiredBi.toString()} USDC base units (${capLabel})`,
    headroomPercent: capHeadroomPct,
    breaksAtScenario: "partial_capital_availability",
  };

  // 5. operational_feasibility
  const depCount = sharedDeps.length;
  const minExpiryMargin = timing.minExpiryMarginSeconds;
  const expiredInputs = timing.assessment.expiredInputsAtExecution;
  let opPerturbation: string;
  let opThreshold: string;
  let opHeadroomPct: number | null = null;
  let opBreaksAt: StressScenarioId | null = null;

  if (expiredInputs.length > 0 || (minExpiryMargin !== null && minExpiryMargin <= 0)) {
    const overdueSec = minExpiryMargin !== null && minExpiryMargin < 0 ? round2(-minExpiryMargin) : 0;
    opPerturbation = `0s (expired inputs [${expiredInputs.join(", ")}]${overdueSec > 0 ? ` by ${overdueSec}s` : ""}; ${depCount} shared infrastructure dependencies)`;
    opThreshold = `valid inputs before step start; ${depCount} shared dependencies`;
    opHeadroomPct = 0;
    opBreaksAt = strategy.evidenceDependencies.length > 0 ? "evidence_failure" : "delayed_settlement";
  } else if (minExpiryMargin !== null) {
    const expiryBreakSec = Math.ceil(minExpiryMargin);
    opPerturbation = `+${expiryBreakSec}s quote/evidence expiry delay (margin=${round2(minExpiryMargin)}s) OR 1 failure across ${Math.max(1, depCount)} shared infrastructure dependencies`;
    opThreshold = `${round2(minExpiryMargin)}s quote/evidence margin; ${depCount} shared dependencies`;
    opHeadroomPct =
      remainingTimeSeconds > 0
        ? round2(Math.min(100, Math.max(0, (minExpiryMargin / remainingTimeSeconds) * 100)))
        : null;
    opBreaksAt = depCount > 0 ? "network_interruption" : "delayed_settlement";
  } else {
    opPerturbation =
      depCount > 0
        ? `1 outage across ${depCount} shared infrastructure dependencies (${sharedDeps.map((d) => `${d.dep.dependencyType}:${d.dep.identifier}`).join(", ")})`
        : strategy.category === "no_action"
        ? "No active execution dependencies"
        : "1 critical execution leg failure";
    opThreshold = `${depCount} shared dependencies`;
    opHeadroomPct = depCount === 0 && strategy.category === "no_action" ? 100 : null;
    opBreaksAt = strategy.category === "no_action" && depCount === 0 ? null : "network_interruption";
  }

  const operationalBoundary: ReverseStressBoundary = {
    strategyId: strategy.strategyId,
    dimension: "operational_feasibility",
    smallestAdversePerturbation: opPerturbation,
    thresholdValue: opThreshold,
    headroomPercent: opHeadroomPct,
    breaksAtScenario: opBreaksAt,
  };

  return [
    deadlineBoundary,
    spendingBoundary,
    maxLossBoundary,
    settlementBoundary,
    operationalBoundary,
  ];
}

// ------------------------------------------------------------------------------------------------------------------
// 3. Adversarial Digital Twin Multi-Strategy Simulation
// ------------------------------------------------------------------------------------------------------------------

/**
 * Evaluates all candidate strategies fairly against the same initial `snapshot` baseline across all 7
 * coherent stress scenarios, modeling correlated multi-leg failures over `snapshot.risk.sharedDependencies`
 * and strictly avoiding fabricated probabilities when empirical history is unavailable.
 */
export function simulateStrategiesAdversarialTwin(input: {
  snapshot: UnifiedFinancialWorldSnapshot;
  horizon: DynamicLiquidityHorizonResult;
  strategies: CandidateStrategyPlan[];
  nowIso?: string;
}): StrategySimulationReport[] {
  const { snapshot, horizon, strategies } = input;
  const nowIso = input.nowIso ?? horizon.temporal.evaluatedAt ?? snapshot.capturedAt;
  parseIsoMs(nowIso, "nowIso");

  const objective = resolveObjective(snapshot);
  const deadlineIso = horizon.temporal.deadline ?? objective?.deadline ?? null;
  const reverseTestDeadline = deadlineIso ?? nowIso;

  return strategies.map((strategy) => {
    const routeAssessments = matchRouteAssessments(snapshot, strategy);
    const hasEmpiricalAssessment =
      !snapshot.risk?.insufficientHistoryFallbackActive &&
      routeAssessments.some(
        (ra) =>
          ra.estimationMode === "empirical" &&
          ra.sampleSize >= ra.minRequiredSamples &&
          (ra.quoteToFillBpsQuantiles !== null || ra.durationSecondsQuantiles !== null)
      );
    const empiricalMode: StrategySimulationReport["empiricalMode"] = hasEmpiricalAssessment
      ? "empirical"
      : "conservative_scenario_fallback";

    const sharedDeps = getStrategyMatchingSharedDependencies(snapshot, strategy);

    const scenarios: ScenarioEvaluation[] = STRESS_SCENARIO_ORDER.map((scenarioId) =>
      evaluateSingleScenario({
        snapshot,
        strategy,
        horizon,
        nowIso,
        deadlineIso,
        empiricalMode,
        routeAssessments,
        sharedDeps,
        scenarioId,
      })
    );

    const baseSettledBi = toBi(strategy.estimatedSettlement);
    const crossChainLegsBi = strategy.actionGraph.nodes
      .filter((n) => n.kind === "transfer_cross_chain")
      .reduce((acc, n) => acc + toBi(n.requiredCapitalBaseUnits), ZERO_BI);

    let worstCaseShortfallBi = ZERO_BI;
    let worstCaseLossBi: bigint | null = null;

    for (const sc of scenarios) {
      const scShortfall = toBi(sc.shortfallUnderScenario);
      if (scShortfall > worstCaseShortfallBi) {
        worstCaseShortfallBi = scShortfall;
      }

      if (sc.conservativeCostUsdc !== null && sc.conservativeSettlementOut !== null) {
        const scCost = toBi(sc.conservativeCostUsdc);
        const scOut = toBi(sc.conservativeSettlementOut);
        let valueLossBi = ZERO_BI;

        if (sc.scenarioId === "network_interruption" || sc.scenarioId === "evidence_failure") {
          // Cross-chain interruption risks stranding in-flight bridge capital; atomic local failure loses fees only.
          if (!sc.feasibleUnderScenario && sc.scenarioId === "network_interruption") {
            valueLossBi = crossChainLegsBi;
          }
        } else if (sc.scenarioId === "partial_capital_availability") {
          // Unfunded/unavailable portion is shortfall, not principal destruction
          valueLossBi = ZERO_BI;
        } else {
          valueLossBi = baseSettledBi > scOut ? baseSettledBi - scOut : ZERO_BI;
        }

        const totalScenarioLoss = scCost + valueLossBi;
        if (worstCaseLossBi === null || totalScenarioLoss > worstCaseLossBi) {
          worstCaseLossBi = totalScenarioLoss;
        }
      }
    }

    const reverseStressBoundaries = reverseStressTestStrategy({
      snapshot,
      strategy,
      horizon,
      objectiveDeadline: reverseTestDeadline,
    });

    const failureBoundaries: string[] = [];
    for (const sc of scenarios) {
      if (!sc.feasibleUnderScenario) {
        failureBoundaries.push(
          `${sc.scenarioId}: infeasible (shortfall=${sc.shortfallUnderScenario}, violatesDeadline=${sc.violatesDeadline})`
        );
      }
    }
    for (const boundary of reverseStressBoundaries) {
      failureBoundaries.push(
        `${boundary.dimension}: ${boundary.smallestAdversePerturbation} [threshold: ${boundary.thresholdValue}]`
      );
    }

    const assumptions: string[] = [
      `Evaluated against immutable world snapshot revision ${snapshot.revisionHash} at ${nowIso}.`,
      empiricalMode === "empirical"
        ? "Used empirical route quantiles from verified historical observations."
        : "Empirical history insufficient; applied deterministic conservative_scenario_fallback without fabricated probabilities.",
      `Excluded ${horizon.conditionalIncomingExcludedUsdc} base units of conditional/in-flight incoming funds from finalized spendable liquidity.`,
    ];
    if (sharedDeps.length > 0) {
      assumptions.push(
        `Modeled correlated failure exposure across ${sharedDeps.length} shared dependencies (${sharedDeps.map((d) => `${d.dep.dependencyType}:${d.dep.identifier} [${d.affectedNodes.length} legs]`).join("; ")}).`
      );
    }

    const limitations: string[] = [];
    if (empiricalMode === "conservative_scenario_fallback") {
      limitations.push(
        "Insufficient verified empirical observations; scenarios reflect deterministic conservative stress fallback rather than calibrated probability distributions."
      );
    }
    if (horizon.temporal.buckets.currentlyAvailable === null) {
      limitations.push(
        "Spendable settlement balance observation is missing (null); local reserve and capital sufficiency cannot be confirmed."
      );
    }
    if (deadlineIso === null) {
      limitations.push("No objective deadline present; deadline violation checks skipped.");
    }

    return {
      strategyId: strategy.strategyId,
      worldRevisionHash: snapshot.revisionHash,
      scenarios,
      worstCaseLossUsdc: worstCaseLossBi !== null ? worstCaseLossBi.toString() : null,
      worstCaseShortfallUsdc: worstCaseShortfallBi.toString(),
      robustFeasible: scenarios.every((sc) => sc.feasibleUnderScenario),
      empiricalMode,
      reverseStressBoundaries,
      failureBoundaries,
      assumptions,
      limitations,
    };
  });
}
