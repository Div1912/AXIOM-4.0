import "server-only";
import { parseExactBaseUnits } from "@/lib/server/contracts";
import { ALL_MEMBERS, StoreError, requireRole, requireUuid, transaction, type Database } from "@/lib/server/db";
import {
  applyBpsCeil,
  applyBpsFloor,
  computeEmpiricalQuantiles,
  computeWilsonInterval,
  exactAdd,
  exactSubFloorZero,
  nullableAdd,
  rescaleDecimalsFloor,
} from "@/lib/server/world-model-math";
import type { BaseUnits, FinancialEnvironment, IsoTimestamp, NetworkId } from "@/types/finance";
import type {
  CalibratedEstimateRecord,
  CalibrationMetricKind,
  ExecutableRouteCandidate,
  FinancialRiskSnapshot,
  FinancialStateSnapshot,
  MarketLiquiditySnapshot,
  QuantileSummary,
  RouteRiskAssessment,
  ScenarioEvaluation,
  SharedRiskDependency,
  StressScenarioId,
  WilsonInterval,
} from "@/types/world-model";

export const DEFAULT_MIN_EMPIRICAL_SAMPLES = 10;

const ZERO = BigInt(0);
const TEN = BigInt(10);
const BPS_SCALE_100X = BigInt(1_000_000);

const BRIDGE_PROTOCOL_KEYWORDS = ["layerzero", "usdt0", "oft", "wormhole", "stargate", "cctp", "across", "ccip", "hyperlane", "bridge"];
const SWAP_PROTOCOL_KEYWORDS = ["saucerswap", "uniswap", "swap", "amm", "dex"];

const STRESS_SCENARIO_ORDER: StressScenarioId[] = [
  "liquidity_deterioration",
  "increased_fees",
  "adverse_price_movement",
  "delayed_settlement",
  "network_interruption",
  "evidence_failure",
  "partial_capital_availability",
];

type SizeBucket = "small" | "medium" | "large";

interface ObservationRow {
  id: string;
  kind: string;
  execution_id: string | null;
  provider_id: string | null;
  network: string | null;
  asset_id: string | null;
  estimated_amount: string | null;
  observed_amount: string | null;
  estimated_seconds: number | null;
  observed_seconds: number | null;
  detail: Record<string, unknown> | null;
  observed_at: string | Date;
  source: string;
  verification: string;
  asset_decimals: number | null;
  asset_symbol: string | null;
  execution_status: string | null;
  strategy_category: string | null;
  strategy_estimated_settlement: string | null;
}

interface CalibrationRow {
  id: string;
  cohort_key: string;
  metric_kind: CalibrationMetricKind;
  version: number;
  status: CalibratedEstimateRecord["status"];
  sample_size: number;
  min_required_samples: number;
  quarantined_observation_ids: string[] | null;
  parameters: Record<string, unknown> | null;
  held_out_metrics: Record<string, unknown> | null;
  assumptions: unknown;
  limitations: unknown;
  calibrated_at: string | Date;
}

export interface DigitalTwinAndRegretInputs {
  workspaceId: string;
  environment: FinancialEnvironment;
  objectiveId: string | null;
  evaluatedAt: IsoTimestamp;
  targetAsset: MarketLiquiditySnapshot["targetAsset"];
  requiredAmount: BaseUnits;
  insufficientHistoryFallbackActive: boolean;
  digitalTwin: {
    sharedDependencies: SharedRiskDependency[];
    routeStressProfiles: Array<{
      routeId: string;
      estimationMode: RouteRiskAssessment["estimationMode"];
      sampleSize: number;
      minRequiredSamples: number;
      robustFeasible: boolean;
      empiricalQuoteToFillBps: QuantileSummary | null;
      empiricalDurationSeconds: QuantileSummary | null;
      failureRateWilson: WilsonInterval | null;
      scenarioMatrix: Record<StressScenarioId, Omit<ScenarioEvaluation, "scenarioId" | "description" | "assumptions">>;
    }>;
  };
  decisionRegret: {
    candidates: Array<{
      routeId: string;
      robustFeasible: boolean;
      estimationMode: RouteRiskAssessment["estimationMode"];
      minimaxWorstCaseRegretUsdc: BaseUnits | null;
      worstCaseShortfallUsdc: BaseUnits;
      worstCaseCostUsdc: BaseUnits | null;
      failedScenarios: StressScenarioId[];
      deadlineViolatingScenarios: StressScenarioId[];
    }>;
  };
  evsi: {
    insufficientHistoryRoutes: string[];
    unresolvedUncertaintyDimensions: string[];
    sharedRiskClusters: SharedRiskDependency[];
  };
  debateAndProof: {
    evidenceClaims: Array<{
      routeId: string;
      estimationMode: RouteRiskAssessment["estimationMode"];
      sampleSize: number;
      minRequiredSamples: number;
      observationsUsedCount: number;
      observationsUsed: string[];
      assumptions: string[];
      limitations: string[];
      applicableConditions: Record<string, unknown>;
      robustFeasible: boolean;
    }>;
    sharedDependencies: SharedRiskDependency[];
    globalLimitations: string[];
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0) : [];
}

function toIsoString(value: string | Date): IsoTimestamp {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function networkMatchesEnvironment(network: string | null | undefined, environment: FinancialEnvironment): boolean {
  if (!network) return false;
  const isMainnetNetwork = network === "hedera-mainnet" || network === "unichain-mainnet";
  const isTestNetwork = network === "hedera-testnet" || network === "unichain-sepolia";
  if (!isMainnetNetwork && !isTestNetwork) return false;
  return environment === "mainnet" ? isMainnetNetwork : isTestNetwork;
}

function isUsdcEquivalentSymbol(symbol: string): boolean {
  const upper = symbol.trim().toUpperCase();
  return upper === "USDC" || upper === "USDT0" || upper === "USDT";
}

function normalizeToken(value: string): string {
  return value.trim().toLowerCase();
}

function protocolsMatch(candidateProtocols: string[], observedProtocols: string[]): boolean {
  if (candidateProtocols.length === 0 || observedProtocols.length === 0) return false;
  for (const rawCand of candidateProtocols) {
    const cand = normalizeToken(rawCand);
    if (!cand) continue;
    for (const rawObs of observedProtocols) {
      const obs = normalizeToken(rawObs);
      if (!obs) continue;
      if (cand === obs) return true;
      // Allow generic family matching only when one side omits a version suffix (e.g. "uniswap" vs "uniswap-v3").
      if ((cand === "uniswap" && obs.startsWith("uniswap-")) || (obs === "uniswap" && cand.startsWith("uniswap-"))) return true;
      if ((cand === "saucerswap" && obs.startsWith("saucerswap-")) || (obs === "saucerswap" && cand.startsWith("saucerswap-"))) return true;
    }
  }
  return false;
}

function classifySizeBucket(amount: BaseUnits, decimals: number, symbol?: string): SizeBucket {
  const val = BigInt(parseExactBaseUnits(amount, "amount", true));
  const unit = TEN ** BigInt(Math.max(0, decimals));
  const sym = (symbol ?? "").trim().toUpperCase();
  if (sym === "ETH" || sym === "WETH") {
    if (val < unit) return "small";
    if (val <= BigInt(10) * unit) return "medium";
    return "large";
  }
  if (sym === "HBAR") {
    if (val < BigInt(10_000) * unit) return "small";
    if (val <= BigInt(250_000) * unit) return "medium";
    return "large";
  }
  if (val < BigInt(1_000) * unit) return "small";
  if (val <= BigInt(25_000) * unit) return "medium";
  return "large";
}

function candidateSizeBucket(candidate: ExecutableRouteCandidate): SizeBucket {
  if (isUsdcEquivalentSymbol(candidate.destinationAsset.symbol)) {
    const amt = candidate.executableExpectedOut ?? (candidate.mode === "exact_output" ? candidate.requestedAmount : null);
    if (amt !== null) return classifySizeBucket(amt, candidate.destinationAsset.decimals, candidate.destinationAsset.symbol);
  }
  if (isUsdcEquivalentSymbol(candidate.sourceAsset.symbol)) {
    const amt = candidate.executableAmountIn ?? candidate.requestedAmount;
    return classifySizeBucket(amt, candidate.sourceAsset.decimals, candidate.sourceAsset.symbol);
  }
  if (candidate.mode === "exact_output") {
    return classifySizeBucket(
      candidate.executableExpectedOut ?? candidate.requestedAmount,
      candidate.destinationAsset.decimals,
      candidate.destinationAsset.symbol
    );
  }
  return classifySizeBucket(
    candidate.executableAmountIn ?? candidate.requestedAmount,
    candidate.sourceAsset.decimals,
    candidate.sourceAsset.symbol
  );
}

/** Exact BigInt quote-to-fill deviation in bps: positive means received less than quoted. */
function computeQuoteToFillBps(estimated: BaseUnits, observed: BaseUnits): number | null {
  const est = BigInt(parseExactBaseUnits(estimated, "estimatedAmount", true));
  if (est <= ZERO) return null;
  const obs = BigInt(parseExactBaseUnits(observed, "observedAmount", true));
  const scaled100x = ((est - obs) * BPS_SCALE_100X) / est;
  return Number(scaled100x) / 100;
}

function isValidSizeBucket(v: unknown): v is SizeBucket {
  return v === "small" || v === "medium" || v === "large";
}

function extractObservationProtocols(row: ObservationRow): string[] {
  const detail = asRecord(row.detail);
  const found: string[] = [];
  if (typeof detail.protocol === "string" && detail.protocol.trim()) found.push(detail.protocol.trim());
  for (const p of asStringArray(detail.protocols)) found.push(p);
  if (typeof detail.cohortKey === "string") {
    const parts = detail.cohortKey.split(/[:|/]/).map((s) => s.trim()).filter(Boolean);
    for (const part of parts) {
      if (SWAP_PROTOCOL_KEYWORDS.some((kw) => part.toLowerCase().includes(kw)) || BRIDGE_PROTOCOL_KEYWORDS.some((kw) => part.toLowerCase().includes(kw))) {
        found.push(part);
      }
    }
  }
  if (found.length === 0) {
    if (detail.kind === "uniswap_execution_outcome") {
      found.push("uniswap");
    } else if (typeof detail.router === "string" && row.network?.startsWith("hedera-") && row.strategy_category === "hedera_local") {
      found.push("saucerswap");
    }
  }
  return Array.from(new Set(found.map(normalizeToken)));
}

function buildExecutionSizeBuckets(rows: ObservationRow[]): Map<string, SizeBucket> {
  const map = new Map<string, SizeBucket>();
  for (const row of rows) {
    if (!row.execution_id) continue;
    const detail = asRecord(row.detail);
    if (isValidSizeBucket(detail.sizeBucket)) {
      map.set(row.execution_id, detail.sizeBucket);
      continue;
    }
    const amt = row.estimated_amount ?? row.observed_amount;
    if (amt !== null && row.asset_decimals !== null && row.kind !== "execution_cost") {
      map.set(row.execution_id, classifySizeBucket(amt, row.asset_decimals, row.asset_symbol ?? undefined));
      continue;
    }
    if (!map.has(row.execution_id) && row.strategy_estimated_settlement !== null) {
      map.set(row.execution_id, classifySizeBucket(row.strategy_estimated_settlement, 6, "USDC"));
    }
  }
  return map;
}

function observationSizeBucket(row: ObservationRow, execBuckets: Map<string, SizeBucket>): SizeBucket | null {
  const detail = asRecord(row.detail);
  if (isValidSizeBucket(detail.sizeBucket)) return detail.sizeBucket;
  if (row.execution_id && execBuckets.has(row.execution_id)) return execBuckets.get(row.execution_id)!;
  const amt = row.estimated_amount ?? row.observed_amount;
  if (amt !== null && row.asset_decimals !== null && row.kind !== "execution_cost") {
    return classifySizeBucket(amt, row.asset_decimals, row.asset_symbol ?? undefined);
  }
  if (row.strategy_estimated_settlement !== null) {
    return classifySizeBucket(row.strategy_estimated_settlement, 6, "USDC");
  }
  return null;
}

function mapDbCalibration(row: CalibrationRow): CalibratedEstimateRecord {
  const params = asRecord(row.parameters);
  const held = row.held_out_metrics ? asRecord(row.held_out_metrics) : null;
  return {
    calibrationId: row.id,
    cohortKey: row.cohort_key,
    metricKind: row.metric_kind,
    version: row.version,
    status: row.status,
    sampleSize: row.sample_size,
    minRequiredSamples: row.min_required_samples,
    quarantinedCount: (row.quarantined_observation_ids ?? []).length,
    recencyHalfLifeHours: typeof params.recencyHalfLifeHours === "number" ? params.recencyHalfLifeHours : null,
    pointEstimate: typeof params.pointEstimate === "number" ? params.pointEstimate : null,
    lowerBound: typeof params.lowerBound === "number" ? params.lowerBound : null,
    upperBound: typeof params.upperBound === "number" ? params.upperBound : null,
    quantiles: (params.quantiles && typeof params.quantiles === "object" ? params.quantiles : null) as QuantileSummary | null,
    wilson: (params.wilson && typeof params.wilson === "object" ? params.wilson : null) as WilsonInterval | null,
    heldOutEvaluation: held
      ? {
          evaluatedCount: typeof held.evaluatedCount === "number" ? held.evaluatedCount : 0,
          candidateMaeOrBrier: typeof held.candidateMaeOrBrier === "number" ? held.candidateMaeOrBrier : 0,
          baselineMaeOrBrier: typeof held.baselineMaeOrBrier === "number" ? held.baselineMaeOrBrier : null,
          improvedOrEqual: Boolean(held.improvedOrEqual),
        }
      : null,
    assumptions: asStringArray(row.assumptions),
    limitations: asStringArray(row.limitations),
    calibratedAt: toIsoString(row.calibrated_at),
  };
}

function matchesCalibrationCohort(
  cohortKey: string,
  environment: FinancialEnvironment,
  candidate: ExecutableRouteCandidate,
  sizeBucket: SizeBucket
): boolean {
  const tokens = cohortKey
    .toLowerCase()
    .split(/[:|,/]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  if (tokens.length === 0) return false;

  const envTokens = tokens.filter((t) => t === "demo" || t === "testnet" || t === "mainnet");
  if (envTokens.some((t) => t !== environment)) return false;

  const networkTokens = tokens.filter(
    (t) => t === "hedera-testnet" || t === "hedera-mainnet" || t === "unichain-sepolia" || t === "unichain-mainnet"
  );
  const candidateNetworks = new Set<string>([candidate.sourceAsset.network, candidate.destinationAsset.network]);
  if (networkTokens.length === 0 || !networkTokens.some((n) => candidateNetworks.has(n) && networkMatchesEnvironment(n, environment))) {
    return false;
  }

  const bucketTokens = tokens.filter((t) => t === "small" || t === "medium" || t === "large");
  if (bucketTokens.length > 0 && !bucketTokens.includes(sizeBucket)) return false;

  return protocolsMatch(candidate.protocols, tokens);
}

function isTrialFailure(rows: ObservationRow[]): boolean {
  for (const row of rows) {
    if (row.execution_status === "failed") return true;
    const detail = asRecord(row.detail);
    const outcome = typeof detail.outcome === "string" ? detail.outcome.toLowerCase() : null;
    const status = typeof detail.status === "string" ? detail.status.toLowerCase() : null;
    if (
      outcome === "failed" ||
      outcome === "reverted" ||
      status === "failed" ||
      status === "reverted" ||
      status === "mismatch" ||
      detail.failed === true ||
      detail.success === false
    ) {
      return true;
    }
    if ((row.kind === "settlement_outcome" || row.kind === "quote_to_fill") && row.estimated_amount !== null && row.observed_amount !== null) {
      if (BigInt(parseExactBaseUnits(row.estimated_amount, "estimatedAmount", true)) > ZERO && BigInt(parseExactBaseUnits(row.observed_amount, "observedAmount", true)) === ZERO) {
        return true;
      }
    }
  }
  return false;
}

function resolveCandidateSourceAvailable(state: FinancialStateSnapshot, candidate: ExecutableRouteCandidate): BaseUnits | null {
  if (candidate.sourceAsset.key === state.settlementAsset.key) {
    return state.settlementTotals.availableCapital;
  }
  const matching = state.ledgers.filter((l) => l.asset.key === candidate.sourceAsset.key && l.walletRole !== "read_only");
  if (matching.length === 0) return null;
  let total: BaseUnits | null = "0";
  for (const ledger of matching) {
    total = nullableAdd(total, ledger.availableCapital);
    if (total === null) return null;
  }
  return total;
}

function normalizeRequiredTargetAmount(candidate: ExecutableRouteCandidate, liquidity: MarketLiquiditySnapshot): BaseUnits {
  if (candidate.destinationAsset.decimals === liquidity.targetAsset.decimals) {
    return parseExactBaseUnits(liquidity.requiredAmount, "requiredAmount", true);
  }
  if (
    candidate.destinationAsset.symbol.trim().toUpperCase() === liquidity.targetAsset.symbol.trim().toUpperCase() ||
    (isUsdcEquivalentSymbol(candidate.destinationAsset.symbol) && isUsdcEquivalentSymbol(liquidity.targetAsset.symbol))
  ) {
    return rescaleDecimalsFloor(liquidity.requiredAmount, liquidity.targetAsset.decimals, candidate.destinationAsset.decimals);
  }
  return parseExactBaseUnits(candidate.requestedAmount, "requestedAmount", true);
}

function isRouteBaselineExecutable(candidate: ExecutableRouteCandidate, state: FinancialStateSnapshot): boolean {
  if (candidate.executableExpectedOut === null || candidate.executableAmountIn === null) return false;
  if (candidate.primaryStatus === "unavailable" || candidate.primaryStatus === "unverified") return false;
  if (!candidate.feasibility.supported || !candidate.feasibility.available || !candidate.feasibility.authorized) return false;
  if (!candidate.associationSatisfied || !candidate.destinationCompatible) return false;
  const srcAvail = state.networkAvailability[candidate.sourceAsset.network];
  const dstAvail = state.networkAvailability[candidate.destinationAsset.network];
  if (srcAvail?.status === "unavailable" || dstAvail?.status === "unavailable") return false;
  return true;
}

function evaluateRouteScenarios(params: {
  candidate: ExecutableRouteCandidate;
  state: FinancialStateSnapshot;
  liquidity: MarketLiquiditySnapshot;
  remainingSeconds: number | null;
  quoteRemainingSeconds: number | null;
  evidenceValid: boolean;
  quoteToFillBpsQuantiles: QuantileSummary | null;
  durationSecondsQuantiles: QuantileSummary | null;
  calibrations: CalibratedEstimateRecord[];
  maxCostCapUsdc: BaseUnits | null;
  minTreasuryReserveUsdc: BaseUnits;
}): ScenarioEvaluation[] {
  const {
    candidate,
    state,
    liquidity,
    remainingSeconds,
    quoteRemainingSeconds,
    evidenceValid,
    quoteToFillBpsQuantiles,
    durationSecondsQuantiles,
    calibrations,
    maxCostCapUsdc,
    minTreasuryReserveUsdc,
  } = params;

  const requiredTargetAmount = normalizeRequiredTargetAmount(candidate, liquidity);
  const requiredTargetBig = BigInt(requiredTargetAmount);
  const baseOut = candidate.executableExpectedOut !== null ? parseExactBaseUnits(candidate.executableExpectedOut, "executableExpectedOut", true) : null;
  const minOut = candidate.executableMinOut !== null ? parseExactBaseUnits(candidate.executableMinOut, "executableMinOut", true) : baseOut;
  const baseIn = candidate.executableAmountIn !== null ? parseExactBaseUnits(candidate.executableAmountIn, "executableAmountIn", true) : null;
  const baseCostUsdc = candidate.costs.totalEstimatedCostUsdc !== null ? parseExactBaseUnits(candidate.costs.totalEstimatedCostUsdc, "totalEstimatedCostUsdc", true) : null;
  const minTxAmount = parseExactBaseUnits(candidate.minimumTransactionAmount, "minimumTransactionAmount", true);
  const baselineExecutable = isRouteBaselineExecutable(candidate, state);
  const sourceAvailable = resolveCandidateSourceAvailable(state, candidate);

  const calSlippageP90 = calibrations.find((c) => c.metricKind === "quote_to_fill_bps")?.quantiles?.p90 ?? null;
  const calDurationP90 = calibrations.find((c) => c.metricKind === "settlement_seconds")?.quantiles?.p90 ?? null;

  const baseDuration =
    durationSecondsQuantiles !== null
      ? Math.max(candidate.estimatedSettlementSeconds ?? 0, Math.ceil(durationSecondsQuantiles.p75))
      : calDurationP90 !== null
      ? Math.max(candidate.estimatedSettlementSeconds ?? 0, Math.ceil(calDurationP90))
      : candidate.estimatedSettlementSeconds;

  const checkDeadline = (durationSec: number | null): boolean => {
    if (remainingSeconds === null) return false;
    if (remainingSeconds <= 0) return true;
    if (durationSec === null) return true;
    return durationSec > remainingSeconds;
  };

  const checkCostCap = (costUsdc: BaseUnits | null): boolean => {
    if (maxCostCapUsdc === null || costUsdc === null) return true;
    return BigInt(costUsdc) <= BigInt(parseExactBaseUnits(maxCostCapUsdc, "maxCostCapUsdc", true));
  };

  const empiricalSlippageBps =
    quoteToFillBpsQuantiles !== null
      ? Math.max(0, Math.ceil(quoteToFillBpsQuantiles.p90), Math.ceil(quoteToFillBpsQuantiles.max))
      : calSlippageP90 !== null
      ? Math.max(0, Math.ceil(calSlippageP90))
      : 0;

  // 1. liquidity_deterioration
  const liqEval = ((): ScenarioEvaluation => {
    let stressedOut: BaseUnits | null = null;
    const assumptions: string[] = [];

    if (baseOut !== null) {
      if (candidate.poolReserves !== null && baseIn !== null) {
        const resIn = BigInt(parseExactBaseUnits(candidate.poolReserves.reserveIn, "reserveIn", true));
        const resOut = BigInt(parseExactBaseUnits(candidate.poolReserves.reserveOut, "reserveOut", true));
        const dx = BigInt(baseIn);
        const stressedResIn = resIn / BigInt(2);
        const stressedResOut = resOut / BigInt(2);
        if (stressedResIn > ZERO && stressedResOut > ZERO && dx > ZERO) {
          const ammOut = (stressedResOut * dx) / (stressedResIn + dx);
          const poolStressBps = clampInt(Math.max(200, (candidate.priceImpactBps ?? 50) * 2, empiricalSlippageBps), 200, 5_000);
          const boundedBaseOut = BigInt(applyBpsFloor(baseOut, 10_000 - poolStressBps));
          const ammAfterSlippage = BigInt(applyBpsFloor(ammOut.toString(), 10_000 - Math.min(candidate.maxSlippageBps, 200)));
          const effectiveOut = ammAfterSlippage < boundedBaseOut ? ammAfterSlippage : boundedBaseOut;
          stressedOut = effectiveOut.toString();
          assumptions.push(`Pool reserves halved (50% depth contraction) under exact BigInt AMM impact with ${poolStressBps} bps minimum stress floor.`);
        } else {
          stressedOut = "0";
          assumptions.push("Degraded pool reserves leave zero executable depth.");
        }
      } else {
        const fallbackBps = clampInt(Math.max(500, (candidate.priceImpactBps ?? 100) * 3, empiricalSlippageBps), 500, 5_000);
        stressedOut = applyBpsFloor(baseOut, 10_000 - fallbackBps);
        assumptions.push(`Applied ${fallbackBps} bps conservative output deterioration without verifiable pool depth.`);
      }
    } else {
      assumptions.push("Candidate lacks executable quote; spotReferenceOut is never treated as executable liquidity.");
    }

    const violatesDeadline = checkDeadline(baseDuration);
    const shortfall = stressedOut !== null ? exactSubFloorZero(requiredTargetAmount, stressedOut) : requiredTargetAmount;
    const feasible =
      baselineExecutable &&
      stressedOut !== null &&
      BigInt(stressedOut) >= requiredTargetBig &&
      BigInt(stressedOut) >= BigInt(minTxAmount) &&
      !violatesDeadline &&
      checkCostCap(baseCostUsdc);

    return {
      scenarioId: "liquidity_deterioration",
      description: "Pool depth and quote capacity deteriorate sharply before execution.",
      conservativeCostUsdc: baseCostUsdc,
      conservativeSettlementOut: stressedOut,
      conservativeDurationSeconds: baseDuration,
      feasibleUnderScenario: feasible,
      shortfallUnderScenario: shortfall,
      violatesDeadline,
      assumptions,
    };
  })();

  // 2. increased_fees
  const feeEval = ((): ScenarioEvaluation => {
    const feeMultBps = candidate.category === "hedera_local" ? 25_000 : 30_000;
    const stressedCostUsdc = baseCostUsdc !== null ? applyBpsCeil(baseCostUsdc, feeMultBps) : null;
    const assumptions = [`Execution costs stressed to ${(feeMultBps / 10_000).toFixed(1)}x baseline using exact BigInt ceiling rounding.`];

    let netOut = baseOut;
    if (netOut !== null) {
      let extraFeeInDest = "0";
      if (candidate.costs.protocolFeeAsset.key === candidate.destinationAsset.key) {
        const stressedProto = applyBpsCeil(candidate.costs.protocolFeeBaseUnits, feeMultBps);
        extraFeeInDest = exactAdd(extraFeeInDest, exactSubFloorZero(stressedProto, candidate.costs.protocolFeeBaseUnits));
      }
      if (candidate.costs.bridgeFeeAsset?.key === candidate.destinationAsset.key) {
        const stressedBridge = applyBpsCeil(candidate.costs.bridgeFeeBaseUnits, feeMultBps);
        extraFeeInDest = exactAdd(extraFeeInDest, exactSubFloorZero(stressedBridge, candidate.costs.bridgeFeeBaseUnits));
      }
      if (BigInt(extraFeeInDest) > ZERO) {
        netOut = exactSubFloorZero(netOut, extraFeeInDest);
        assumptions.push("Incremental fee drag denominated in destination asset deducted from net settlement output.");
      }
    }

    const withinCostCap = stressedCostUsdc !== null ? checkCostCap(stressedCostUsdc) : false;
    if (stressedCostUsdc === null) assumptions.push("Total USDC cost is unpriced; fee cap compliance cannot be verified.");
    if (stressedCostUsdc !== null && !withinCostCap) assumptions.push("Stressed fee exceeds maxExecutionCostUsdc policy cap.");

    const violatesDeadline = checkDeadline(baseDuration);
    const shortfall = netOut !== null ? exactSubFloorZero(requiredTargetAmount, netOut) : requiredTargetAmount;
    const feasible =
      baselineExecutable &&
      withinCostCap &&
      netOut !== null &&
      BigInt(netOut) >= requiredTargetBig &&
      !violatesDeadline;

    return {
      scenarioId: "increased_fees",
      description: "Network gas, protocol fees, and bridge tolls spike under congestion.",
      conservativeCostUsdc: stressedCostUsdc,
      conservativeSettlementOut: netOut,
      conservativeDurationSeconds: baseDuration,
      feasibleUnderScenario: feasible,
      shortfallUnderScenario: shortfall,
      violatesDeadline,
      assumptions,
    };
  })();

  // 3. adverse_price_movement
  const priceEval = ((): ScenarioEvaluation => {
    const adverseBps = clampInt(Math.max(250, empiricalSlippageBps), 200, 5_000);
    const stressedOut = baseOut !== null ? applyBpsFloor(baseOut, 10_000 - adverseBps) : null;
    const belowMinOut = stressedOut !== null && minOut !== null && BigInt(stressedOut) < BigInt(minOut);
    const assumptions = [`Adverse price/slippage move of ${adverseBps} bps applied to executableExpectedOut.`];
    if (belowMinOut) {
      assumptions.push("Stressed output falls below executableMinOut; on-chain minOut guard causes swap revert.");
    }
    const violatesDeadline = checkDeadline(baseDuration);
    const shortfall =
      stressedOut === null || belowMinOut ? requiredTargetAmount : exactSubFloorZero(requiredTargetAmount, stressedOut);
    const feasible =
      baselineExecutable &&
      stressedOut !== null &&
      !belowMinOut &&
      BigInt(stressedOut) >= requiredTargetBig &&
      !violatesDeadline &&
      checkCostCap(baseCostUsdc);

    return {
      scenarioId: "adverse_price_movement",
      description: "Spot exchange rate shifts adversely between quote and final confirmation.",
      conservativeCostUsdc: baseCostUsdc,
      conservativeSettlementOut: stressedOut,
      conservativeDurationSeconds: baseDuration,
      feasibleUnderScenario: feasible,
      shortfallUnderScenario: shortfall,
      violatesDeadline,
      assumptions,
    };
  })();

  // 4. delayed_settlement
  const delayEval = ((): ScenarioEvaluation => {
    const stressedDuration =
      baseDuration === null
        ? null
        : durationSecondsQuantiles !== null
        ? Math.max(Math.ceil(durationSecondsQuantiles.p90) * 2, Math.ceil(durationSecondsQuantiles.max), baseDuration * 2)
        : candidate.category === "hedera_local"
        ? Math.max(baseDuration * 4, baseDuration + 120)
        : Math.max(baseDuration * 3, baseDuration + 900);

    const violatesDeadline = checkDeadline(stressedDuration);
    const quoteExpiresDuringDelay =
      quoteRemainingSeconds !== null && stressedDuration !== null && stressedDuration > quoteRemainingSeconds;
    const assumptions: string[] = [];
    if (stressedDuration === null) {
      assumptions.push("Route lacks settlement duration estimate and verified duration history.");
    } else {
      assumptions.push(`Conservative settlement duration stressed to ${stressedDuration}s.`);
    }
    if (quoteExpiresDuringDelay) {
      assumptions.push("Settlement/submission delay exceeds quote expiry window.");
    }
    const feasible =
      baselineExecutable &&
      baseOut !== null &&
      BigInt(baseOut) >= requiredTargetBig &&
      !violatesDeadline &&
      !quoteExpiresDuringDelay &&
      checkCostCap(baseCostUsdc);
    const shortfall =
      !feasible && (violatesDeadline || quoteExpiresDuringDelay || baseOut === null)
        ? requiredTargetAmount
        : baseOut !== null
        ? exactSubFloorZero(requiredTargetAmount, baseOut)
        : requiredTargetAmount;

    return {
      scenarioId: "delayed_settlement",
      description: "Finality latency or cross-chain messaging delay stretches execution timeline.",
      conservativeCostUsdc: baseCostUsdc,
      conservativeSettlementOut: baseOut,
      conservativeDurationSeconds: stressedDuration,
      feasibleUnderScenario: feasible,
      shortfallUnderScenario: shortfall,
      violatesDeadline,
      assumptions,
    };
  })();

  // 5. network_interruption
  const netEval = ((): ScenarioEvaluation => {
    const srcStatus = state.networkAvailability[candidate.sourceAsset.network]?.status ?? "unverified";
    const dstStatus = state.networkAvailability[candidate.destinationAsset.network]?.status ?? "unverified";
    const assumptions = [
      "Assumes RPC/Mirror Node or consensus interruption blocks transaction confirmation on route networks.",
      `Current live availability: source=${srcStatus}, destination=${dstStatus}.`,
    ];
    return {
      scenarioId: "network_interruption",
      description: "Required network RPC, Mirror Node, or cross-chain relayer suffers an outage.",
      conservativeCostUsdc: baseCostUsdc,
      conservativeSettlementOut: null,
      conservativeDurationSeconds: null,
      feasibleUnderScenario: false,
      shortfallUnderScenario: requiredTargetAmount,
      violatesDeadline: remainingSeconds !== null,
      assumptions,
    };
  })();

  // 6. evidence_failure
  const evidenceEval = ((): ScenarioEvaluation => {
    const trustedEpistemic = candidate.epistemic === "observed" || candidate.epistemic === "derived";
    const requiresExternalEvidence = candidate.category !== "hedera_local" || !trustedEpistemic;
    const feasible =
      evidenceValid &&
      !requiresExternalEvidence &&
      baselineExecutable &&
      baseOut !== null &&
      BigInt(baseOut) >= requiredTargetBig &&
      !checkDeadline(baseDuration) &&
      checkCostCap(baseCostUsdc);
    const assumptions: string[] = [];
    if (!evidenceValid) {
      assumptions.push("Active workspace evidence is invalid, expired, conflicting, or revoked; execution is blocked.");
    } else if (requiresExternalEvidence) {
      assumptions.push("Cross-chain/estimated route depends on external attestations or provider signals that fail under evidence_failure.");
    } else {
      assumptions.push("Local Hedera route relies exclusively on direct on-chain Mirror Node state without external paid evidence.");
    }
    const shortfall = feasible && baseOut !== null ? exactSubFloorZero(requiredTargetAmount, baseOut) : requiredTargetAmount;
    return {
      scenarioId: "evidence_failure",
      description: "External intelligence evidence expires, conflicts, or its provider is revoked.",
      conservativeCostUsdc: baseCostUsdc,
      conservativeSettlementOut: feasible ? baseOut : "0",
      conservativeDurationSeconds: baseDuration,
      feasibleUnderScenario: feasible,
      shortfallUnderScenario: shortfall,
      violatesDeadline: checkDeadline(baseDuration),
      assumptions,
    };
  })();

  // 7. partial_capital_availability
  const capitalEval = ((): ScenarioEvaluation => {
    const assumptions: string[] = [];
    let stressedOut: BaseUnits | null = null;
    if (sourceAvailable === null) {
      assumptions.push("Source asset available balance is unobserved (null); never coerced to zero or assumed sufficient.");
    } else {
      const afterReserve =
        candidate.sourceAsset.key === state.settlementAsset.key
          ? exactSubFloorZero(sourceAvailable, parseExactBaseUnits(minTreasuryReserveUsdc, "minTreasuryReserveUsdc", true))
          : sourceAvailable;
      const deployable = applyBpsFloor(afterReserve, 7_500);
      assumptions.push("Deployable source capital stressed to 75% (7500 bps) after minimum treasury reserve.");

      if (baseOut !== null && baseIn !== null && BigInt(baseIn) > ZERO) {
        if (BigInt(deployable) >= BigInt(baseIn)) {
          stressedOut = baseOut;
        } else if (BigInt(deployable) < BigInt(minTxAmount)) {
          stressedOut = "0";
          assumptions.push("Deployable capital under stress falls below minimumTransactionAmount.");
        } else {
          stressedOut = ((BigInt(baseOut) * BigInt(deployable)) / BigInt(baseIn)).toString();
          assumptions.push("Proportional settlement output scaled down by exact BigInt deployable capital ratio.");
        }
      }
    }

    const violatesDeadline = checkDeadline(baseDuration);
    const shortfall = stressedOut !== null ? exactSubFloorZero(requiredTargetAmount, stressedOut) : requiredTargetAmount;
    const feasible =
      baselineExecutable &&
      stressedOut !== null &&
      BigInt(stressedOut) >= requiredTargetBig &&
      BigInt(stressedOut) >= BigInt(minTxAmount) &&
      !violatesDeadline &&
      checkCostCap(baseCostUsdc);

    return {
      scenarioId: "partial_capital_availability",
      description: "Only 75% of post-reserve source capital is reliably liquid at submission time.",
      conservativeCostUsdc: baseCostUsdc,
      conservativeSettlementOut: stressedOut,
      conservativeDurationSeconds: baseDuration,
      feasibleUnderScenario: feasible,
      shortfallUnderScenario: shortfall,
      violatesDeadline,
      assumptions,
    };
  })();

  const mapByScenario: Record<StressScenarioId, ScenarioEvaluation> = {
    liquidity_deterioration: liqEval,
    increased_fees: feeEval,
    adverse_price_movement: priceEval,
    delayed_settlement: delayEval,
    network_interruption: netEval,
    evidence_failure: evidenceEval,
    partial_capital_availability: capitalEval,
  };
  return STRESS_SCENARIO_ORDER.map((id) => mapByScenario[id]);
}

function computeMinimaxRegrets(
  candidates: ExecutableRouteCandidate[],
  scenariosByRoute: ScenarioEvaluation[][],
  liquidity: MarketLiquiditySnapshot
): (BaseUnits | null)[] {
  const targetIsUsdc = isUsdcEquivalentSymbol(liquidity.targetAsset.symbol);
  if (!targetIsUsdc) {
    return candidates.map(() => null);
  }

  const priceable = candidates.map((c, idx) => {
    if (c.costs.totalEstimatedCostUsdc === null) return false;
    if (!isUsdcEquivalentSymbol(c.destinationAsset.symbol)) {
      return scenariosByRoute[idx].every((s) => s.shortfallUnderScenario === "0" && s.conservativeCostUsdc !== null);
    }
    return scenariosByRoute[idx].every((s) => s.conservativeCostUsdc !== null);
  });

  const scenarioLoss = (routeIdx: number, scenarioIdx: number): bigint => {
    const c = candidates[routeIdx];
    const s = scenariosByRoute[routeIdx][scenarioIdx];
    const shortfallUsdc =
      s.shortfallUnderScenario === "0"
        ? ZERO
        : BigInt(rescaleDecimalsFloor(s.shortfallUnderScenario, c.destinationAsset.decimals, 6));
    const costUsdc = BigInt(parseExactBaseUnits(s.conservativeCostUsdc ?? "0", "conservativeCostUsdc", true));
    return shortfallUsdc + costUsdc;
  };

  const priceableIndices = priceable.map((ok, i) => (ok ? i : -1)).filter((i) => i >= 0);

  return candidates.map((c, routeIdx) => {
    if (!priceable[routeIdx]) return null;
    let worstRegret = ZERO;
    const baseCost = BigInt(parseExactBaseUnits(c.costs.totalEstimatedCostUsdc!, "totalEstimatedCostUsdc", true));

    for (let sIdx = 0; sIdx < STRESS_SCENARIO_ORDER.length; sIdx++) {
      const loss = scenarioLoss(routeIdx, sIdx);
      let benchmark: bigint;
      if (priceableIndices.length >= 2) {
        benchmark = scenarioLoss(priceableIndices[0], sIdx);
        for (let k = 1; k < priceableIndices.length; k++) {
          const otherLoss = scenarioLoss(priceableIndices[k], sIdx);
          if (otherLoss < benchmark) benchmark = otherLoss;
        }
      } else {
        benchmark = baseCost;
      }
      const regret = loss > benchmark ? loss - benchmark : ZERO;
      if (regret > worstRegret) worstRegret = regret;
    }
    return worstRegret.toString();
  });
}

/** Detects correlated route dependencies across shared networks, bridges, liquidity pools, and evidence providers. */
export function detectSharedRiskDependencies(
  candidates: ExecutableRouteCandidate[],
  evidenceProviderIds: string[] = []
): SharedRiskDependency[] {
  const byNetwork = new Map<string, Set<string>>();
  const byBridge = new Map<string, Set<string>>();
  const byPool = new Map<string, Set<string>>();

  for (const c of candidates) {
    const nets = new Set<string>([
      c.sourceAsset.network,
      c.destinationAsset.network,
      c.costs.protocolFeeAsset.network,
      c.costs.networkFeeAsset.network,
    ]);
    if (c.costs.bridgeFeeAsset) nets.add(c.costs.bridgeFeeAsset.network);
    for (const net of Array.from(nets)) {
      if (!byNetwork.has(net)) byNetwork.set(net, new Set());
      byNetwork.get(net)!.add(c.routeId);
    }

    const isCrossChain =
      c.category === "cross_chain" ||
      c.category === "mixed" ||
      c.operations.includes("cross-chain-transfer") ||
      c.sourceAsset.network !== c.destinationAsset.network;

    const bridgeProts = c.protocols
      .map(normalizeToken)
      .filter((p) => BRIDGE_PROTOCOL_KEYWORDS.some((kw) => p.includes(kw)));

    if (bridgeProts.length > 0) {
      for (const b of bridgeProts) {
        if (!byBridge.has(b)) byBridge.set(b, new Set());
        byBridge.get(b)!.add(c.routeId);
      }
    } else if (isCrossChain) {
      const corridor = `${c.sourceAsset.network}->${c.destinationAsset.network}`;
      if (!byBridge.has(corridor)) byBridge.set(corridor, new Set());
      byBridge.get(corridor)!.add(c.routeId);
    }

    const swapProts = c.protocols
      .map(normalizeToken)
      .filter((p) => SWAP_PROTOCOL_KEYWORDS.some((kw) => p.includes(kw)) && !BRIDGE_PROTOCOL_KEYWORDS.some((kw) => p.includes(kw)));
    const hasSwapOp = c.operations.includes("local-swap") || c.operations.includes("uniswap-swap") || c.poolReserves !== null;
    if (hasSwapOp && swapProts.length > 0) {
      const swapNet =
        c.sourceAsset.network === c.destinationAsset.network
          ? c.sourceAsset.network
          : c.operations.includes("uniswap-swap")
          ? c.sourceAsset.network
          : c.destinationAsset.network;
      const pair = [c.sourceAsset.assetId.toLowerCase(), c.destinationAsset.assetId.toLowerCase()].sort().join("/");
      for (const sp of swapProts) {
        const poolKey = `${swapNet}::${sp}::${pair}`;
        if (!byPool.has(poolKey)) byPool.set(poolKey, new Set());
        byPool.get(poolKey)!.add(c.routeId);
      }
    }
  }

  const dependencies: SharedRiskDependency[] = [];

  for (const [net, routes] of Array.from(byNetwork.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
    if (routes.size >= 2) {
      const affectedRouteIds = Array.from(routes).sort();
      dependencies.push({
        dependencyType: "network",
        identifier: net,
        affectedRouteIds,
        correlationNote: `${affectedRouteIds.length} routes depend on ${net}; network outage or congestion affects all simultaneously.`,
      });
    }
  }

  for (const [bridge, routes] of Array.from(byBridge.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
    if (routes.size >= 2) {
      const affectedRouteIds = Array.from(routes).sort();
      dependencies.push({
        dependencyType: "bridge",
        identifier: bridge,
        affectedRouteIds,
        correlationNote: `${affectedRouteIds.length} routes share bridge/relayer ${bridge}; message halt correlates failure risk.`,
      });
    }
  }

  for (const [pool, routes] of Array.from(byPool.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
    if (routes.size >= 2) {
      const affectedRouteIds = Array.from(routes).sort();
      dependencies.push({
        dependencyType: "liquidity_pool",
        identifier: pool,
        affectedRouteIds,
        correlationNote: `${affectedRouteIds.length} routes draw from liquidity pool ${pool}; concurrent execution compounds price impact.`,
      });
    }
  }

  const cleanProviders = Array.from(new Set(evidenceProviderIds.map((p) => p.trim()).filter(Boolean))).sort();
  if (candidates.length >= 2) {
    const allRouteIds = Array.from(new Set(candidates.map((c) => c.routeId))).sort();
    for (const providerId of cleanProviders) {
      dependencies.push({
        dependencyType: "evidence_provider",
        identifier: providerId,
        affectedRouteIds: allRouteIds,
        correlationNote: `${allRouteIds.length} candidate routes rely on evidence provider ${providerId}; revocation or bad data correlates risk.`,
      });
    }
  }

  return dependencies;
}

/**
 * Evaluates statistical risk and 7 deterministic stress scenarios per route candidate using strictly reconciled,
 * non-quarantined, environment-matched observations and exact BigInt math. Never invents probabilities when history is sparse.
 */
export async function evaluateFinancialRisk(
  db: Database,
  userId: string,
  workspaceId: string,
  input: {
    objectiveId?: string;
    state: FinancialStateSnapshot;
    liquidity: MarketLiquiditySnapshot;
    calibrations?: CalibratedEstimateRecord[];
    evidenceValid?: boolean;
    minRequiredSamples?: number;
    nowIso?: string;
  }
): Promise<FinancialRiskSnapshot> {
  const validWorkspaceId = requireUuid(workspaceId, "workspace");
  const objectiveId = input.objectiveId ? requireUuid(input.objectiveId, "objective") : input.liquidity.objectiveId ?? null;
  const minRequiredSamples = input.minRequiredSamples ?? DEFAULT_MIN_EMPIRICAL_SAMPLES;
  if (!Number.isInteger(minRequiredSamples) || minRequiredSamples < 1) {
    throw new StoreError("invalid", "minRequiredSamples must be a positive integer.");
  }
  const nowIso = input.nowIso ?? input.liquidity.evaluatedAt ?? input.state.capturedAt ?? new Date().toISOString();
  if (Number.isNaN(Date.parse(nowIso))) {
    throw new StoreError("invalid", "Invalid evaluation timestamp.");
  }
  if (input.state.workspaceId !== validWorkspaceId || input.liquidity.workspaceId !== validWorkspaceId) {
    throw new StoreError("invalid", "Snapshot workspaceId does not match target workspace.");
  }
  if (input.state.environment !== input.liquidity.environment) {
    throw new StoreError("invalid", "State and liquidity environments must match.");
  }

  const { environment, observations, dbCalibrations, activeProviderIds } = await transaction(db, userId, async (tx) => {
    const roleInfo = await requireRole(tx, userId, validWorkspaceId, ALL_MEMBERS);
    if (roleInfo.environment !== input.state.environment) {
      throw new StoreError("invalid", "Snapshot environment does not match workspace environment.");
    }

    const obsResult = await tx.query<ObservationRow>(
      `select
         fo.id,
         fo.kind,
         fo.execution_id,
         fo.provider_id,
         fo.network::text as network,
         fo.asset_id,
         fo.estimated_amount::text as estimated_amount,
         fo.observed_amount::text as observed_amount,
         fo.estimated_seconds,
         fo.observed_seconds,
         fo.detail,
         fo.observed_at,
         fo.source,
         fo.verification,
         a.decimals as asset_decimals,
         a.symbol as asset_symbol,
         ex.status as execution_status,
         st.category as strategy_category,
         st.estimated_settlement::text as strategy_estimated_settlement
       from financial_observations fo
       join workspaces w on w.id = fo.workspace_id
       left join assets a on a.network = fo.network and a.asset_id = fo.asset_id
       left join executions ex on ex.workspace_id = fo.workspace_id and ex.id = fo.execution_id
       left join strategies st on st.workspace_id = ex.workspace_id and st.id = ex.strategy_id
       where fo.workspace_id = $1
         and w.environment::text = $2
         and fo.verification = 'verified'
         and fo.kind in ('settlement_outcome', 'quote_to_fill', 'delivery_time', 'execution_cost', 'model_calibration', 'liquidity_condition')
         and not exists (
           select 1
           from observation_quarantine oq
           where oq.workspace_id = fo.workspace_id
             and oq.observation_id = fo.id
         )
         and (
           fo.execution_id is null
           or (
             coalesce(ex.status, 'settled') not in ('executing', 'recovering', 'cancelled')
             and exists (
               select 1
               from execution_operations op
               where op.workspace_id = fo.workspace_id
                 and op.execution_id = fo.execution_id
                 and op.status = 'confirmed'
                 and op.transaction_id is not null
             )
           )
         )
       order by fo.observed_at desc, fo.id asc`,
      [validWorkspaceId, roleInfo.environment]
    );

    const calResult = await tx.query<CalibrationRow>(
      `select
         id,
         cohort_key,
         metric_kind,
         version,
         status,
         sample_size,
         min_required_samples,
         quarantined_observation_ids,
         parameters,
         held_out_metrics,
         assumptions,
         limitations,
         calibrated_at
       from world_model_calibrations
       where workspace_id = $1
         and environment::text = $2
         and status = 'active'
       order by version desc`,
      [validWorkspaceId, roleInfo.environment]
    );

    const provResult = await tx.query<{ provider_id: string }>(
      `select distinct provider_id
       from evidence_records
       where workspace_id = $1
         and ($2::uuid is null or objective_id is null or objective_id = $2)
         and verification_status = 'valid'
         and invalidated_at is null`,
      [validWorkspaceId, objectiveId]
    );

    return {
      environment: roleInfo.environment,
      observations: obsResult.rows,
      dbCalibrations: calResult.rows.map(mapDbCalibration),
      activeProviderIds: provResult.rows.map((r) => r.provider_id),
    };
  });

  // Merge supplied active calibrations first, then DB active calibrations (never superseded/rejected/insufficient).
  const allActiveCalibrations: CalibratedEstimateRecord[] = [];
  const seenCalibrationKeys = new Set<string>();
  for (const cal of [...(input.calibrations ?? []), ...dbCalibrations]) {
    if (cal.status !== "active") continue;
    const dedupKey = `${cal.cohortKey}::${cal.metricKind}::${cal.version}`;
    if (seenCalibrationKeys.has(dedupKey)) continue;
    seenCalibrationKeys.add(dedupKey);
    allActiveCalibrations.push(cal);
  }

  // Strictly enforce environment isolation on observations in JS as defense-in-depth.
  const envCleanObservations = observations.filter((row) => {
    if (!networkMatchesEnvironment(row.network, environment)) return false;
    const detail = asRecord(row.detail);
    if (typeof detail.environment === "string" && detail.environment !== environment) return false;
    if (detail.simulated === true || detail.isSimulation === true || detail.simulation === true) return false;
    return true;
  });

  const execBuckets = buildExecutionSizeBuckets(envCleanObservations);
  const objective = objectiveId
    ? input.state.objectives.find((o) => o.id === objectiveId) ?? null
    : input.state.objectives[0] ?? null;
  const nowMs = Date.parse(nowIso);
  const deadlineMs = objective ? Date.parse(objective.deadline) : NaN;
  const remainingSeconds = Number.isFinite(deadlineMs) ? Math.floor((deadlineMs - nowMs) / 1000) : null;
  const maxCostCapUsdc = objective?.maxExecutionCostUsdc ?? input.state.policy.maxExecutionCostUsdc ?? null;
  const minTreasuryReserveUsdc = objective?.minTreasuryReserveUsdc ?? input.state.policy.minTreasuryReserveUsdc ?? "0";
  const evidenceValid = input.evidenceValid ?? true;

  const candidateStats = input.liquidity.candidates.map((candidate) => {
    const routeNetworks = new Set<NetworkId>([candidate.sourceAsset.network, candidate.destinationAsset.network]);
    const sizeBucket = candidateSizeBucket(candidate);

    const matchedObs = envCleanObservations.filter((row) => {
      if (!row.network || !routeNetworks.has(row.network as NetworkId)) return false;
      const obsProts = extractObservationProtocols(row);
      if (!protocolsMatch(candidate.protocols, obsProts)) return false;
      const obsBucket = observationSizeBucket(row, execBuckets);
      return obsBucket === sizeBucket;
    });

    const trialsMap = new Map<string, ObservationRow[]>();
    for (const row of matchedObs) {
      const key = row.execution_id ? `exec:${row.execution_id}` : `obs:${row.id}`;
      const list = trialsMap.get(key) ?? [];
      list.push(row);
      trialsMap.set(key, list);
    }

    const trials = trialsMap.size;
    let failures = 0;
    const quoteToFillSamples: number[] = [];
    const durationSamples: number[] = [];

    for (const rows of Array.from(trialsMap.values())) {
      const trialFailed = isTrialFailure(rows);
      if (trialFailed) failures++;

      // Pick at most one quote-to-fill measurement per filled execution trial (non-fills belong to failureRateWilson, not fill slippage).
      if (!trialFailed) {
        const orderedQtf = [...rows].sort((a, b) => {
          const rank = (k: string) => (k === "quote_to_fill" ? 0 : k === "settlement_outcome" ? 1 : k === "model_calibration" ? 2 : 3);
          return rank(a.kind) - rank(b.kind);
        });
        for (const row of orderedQtf) {
          const detail = asRecord(row.detail);
          if (typeof detail.quoteToFillBps === "number" && Number.isFinite(detail.quoteToFillBps)) {
            quoteToFillSamples.push(detail.quoteToFillBps);
            break;
          }
          if (
            (row.kind === "quote_to_fill" || row.kind === "settlement_outcome" || row.kind === "model_calibration") &&
            row.estimated_amount !== null &&
            row.observed_amount !== null
          ) {
            const bps = computeQuoteToFillBps(row.estimated_amount, row.observed_amount);
            if (bps !== null) {
              quoteToFillSamples.push(bps);
              break;
            }
          }
        }
      }

      // Pick at most one duration sample per execution trial.
      const orderedDur = [...rows].sort((a, b) => (a.kind === "delivery_time" ? 0 : 1) - (b.kind === "delivery_time" ? 0 : 1));
      for (const row of orderedDur) {
        const detail = asRecord(row.detail);
        const sec =
          row.observed_seconds !== null && Number.isFinite(Number(row.observed_seconds))
            ? Number(row.observed_seconds)
            : typeof detail.durationSeconds === "number" && Number.isFinite(detail.durationSeconds)
            ? detail.durationSeconds
            : typeof detail.observedSeconds === "number" && Number.isFinite(detail.observedSeconds)
            ? detail.observedSeconds
            : null;
        if (sec !== null && sec >= 0) {
          durationSamples.push(sec);
          break;
        }
      }
    }

    const matchedCalibrations = allActiveCalibrations.filter((cal) =>
      matchesCalibrationCohort(cal.cohortKey, environment, candidate, sizeBucket)
    );

    const sufficientCalQtf = matchedCalibrations.find(
      (c) => c.metricKind === "quote_to_fill_bps" && c.sampleSize >= Math.max(minRequiredSamples, c.minRequiredSamples) && c.quantiles !== null
    );
    const sufficientCalDur = matchedCalibrations.find(
      (c) => c.metricKind === "settlement_seconds" && c.sampleSize >= Math.max(minRequiredSamples, c.minRequiredSamples) && c.quantiles !== null
    );
    const sufficientCalFail = matchedCalibrations.find(
      (c) => c.metricKind === "failure_rate" && c.sampleSize >= Math.max(minRequiredSamples, c.minRequiredSamples) && c.wilson !== null
    );

    const hasEmpiricalFromObs = trials >= minRequiredSamples;
    const hasEmpiricalFromCal = Boolean(sufficientCalQtf || sufficientCalFail);
    const estimationMode: RouteRiskAssessment["estimationMode"] =
      hasEmpiricalFromObs || hasEmpiricalFromCal ? "empirical" : "conservative_scenario_fallback";

    const sampleSize = hasEmpiricalFromObs
      ? trials
      : hasEmpiricalFromCal
      ? Math.max(
          trials,
          sufficientCalQtf?.sampleSize ?? 0,
          sufficientCalDur?.sampleSize ?? 0,
          sufficientCalFail?.sampleSize ?? 0
        )
      : trials;

    const quoteToFillBpsQuantiles =
      estimationMode === "empirical"
        ? quoteToFillSamples.length > 0
          ? computeEmpiricalQuantiles(quoteToFillSamples, "bps")
          : sufficientCalQtf?.quantiles ?? null
        : null;

    const durationSecondsQuantiles =
      estimationMode === "empirical"
        ? durationSamples.length > 0
          ? computeEmpiricalQuantiles(durationSamples, "seconds")
          : sufficientCalDur?.quantiles ?? null
        : null;

    const failureRateWilson =
      hasEmpiricalFromObs
        ? computeWilsonInterval(failures, trials, 0.95)
        : estimationMode === "empirical" && sufficientCalFail?.wilson
        ? sufficientCalFail.wilson
        : computeWilsonInterval(failures, trials, 0.95);

    const quoteRemainingSeconds =
      candidate.expiresAt && Number.isFinite(Date.parse(candidate.expiresAt))
        ? Math.floor((Date.parse(candidate.expiresAt) - nowMs) / 1000)
        : null;

    const scenarios = evaluateRouteScenarios({
      candidate,
      state: input.state,
      liquidity: input.liquidity,
      remainingSeconds,
      quoteRemainingSeconds,
      evidenceValid,
      quoteToFillBpsQuantiles,
      durationSecondsQuantiles,
      calibrations: matchedCalibrations,
      maxCostCapUsdc,
      minTreasuryReserveUsdc,
    });

    const observationsUsed = Array.from(new Set(matchedObs.map((o) => o.id)));
    const assumptions: string[] = [
      `Strict cohort isolation: environment=${environment}, networks=[${Array.from(routeNetworks).join(",")}], protocols=[${candidate.protocols.join(",")}], sizeBucket=${sizeBucket}.`,
      "Only verified, non-quarantined, reconciled observations and active calibrations are included.",
      "robustFeasible requires baseline executability, healthy live networks, valid evidence when required, and feasibility across all operational/market stress scenarios (excluding total network_interruption halt).",
    ];
    if (estimationMode === "conservative_scenario_fallback") {
      assumptions.push(
        `Sample size (${sampleSize}) is below minRequiredSamples (${minRequiredSamples}); conservative scenario fallback active with zero fabricated quantiles or probabilities.`
      );
    }
    for (const cal of matchedCalibrations) {
      for (const a of cal.assumptions) assumptions.push(`Calibration(${cal.cohortKey}/${cal.metricKind}@v${cal.version}): ${a}`);
    }

    const limitations: string[] = [];
    if (estimationMode === "conservative_scenario_fallback") {
      limitations.push(`Insufficient verified cohort history (${sampleSize}/${minRequiredSamples} required trials); empirical quantiles suppressed.`);
    }
    if (durationSecondsQuantiles === null) {
      limitations.push("Empirical settlement duration quantiles unavailable.");
    }
    if (candidate.costs.totalEstimatedCostUsdc === null) {
      limitations.push("Route totalEstimatedCostUsdc is unpriced; minimax regret in USDC cannot be computed.");
    }
    if (candidate.poolReserves === null) {
      limitations.push("Pool reserves absent; liquidity_deterioration uses conservative basis-point haircut.");
    }
    if (resolveCandidateSourceAvailable(input.state, candidate) === null) {
      limitations.push(`Source asset ${candidate.sourceAsset.key} available balance is unobserved.`);
    }
    if (objective === null) {
      limitations.push("No active objective deadline supplied; deadline violation checks remain unconstrained.");
    }
    for (const cal of matchedCalibrations) {
      for (const l of cal.limitations) limitations.push(`Calibration(${cal.cohortKey}/${cal.metricKind}@v${cal.version}): ${l}`);
    }

    const operationalScenarios = scenarios.filter((s) => s.scenarioId !== "network_interruption" && s.scenarioId !== "evidence_failure");
    const evidenceScenario = scenarios.find((s) => s.scenarioId === "evidence_failure");
    const trustedEpistemic = candidate.epistemic === "observed" || candidate.epistemic === "derived";
    const robustFeasible =
      isRouteBaselineExecutable(candidate, input.state) &&
      trustedEpistemic &&
      evidenceValid &&
      operationalScenarios.every((s) => s.feasibleUnderScenario) &&
      (candidate.category !== "hedera_local" || Boolean(evidenceScenario?.feasibleUnderScenario));

    const applicableConditions: Record<string, unknown> = {
      environment,
      networks: Array.from(routeNetworks),
      protocols: candidate.protocols,
      sourceAsset: candidate.sourceAsset.key,
      destinationAsset: candidate.destinationAsset.key,
      sizeBucket,
      minRequiredSamples,
      activeCalibrations: matchedCalibrations.map((cal) => ({
        calibrationId: cal.calibrationId,
        cohortKey: cal.cohortKey,
        metricKind: cal.metricKind,
        version: cal.version,
        sampleSize: cal.sampleSize,
      })),
      empiricalCounts: {
        trials,
        failures,
        quoteToFillSamples: quoteToFillSamples.length,
        durationSamples: durationSamples.length,
      },
    };

    return {
      candidate,
      estimationMode,
      sampleSize,
      quoteToFillBpsQuantiles,
      durationSecondsQuantiles,
      failureRateWilson,
      scenarios,
      robustFeasible,
      observationsUsed,
      assumptions,
      limitations,
      applicableConditions,
    };
  });

  const minimaxRegrets = computeMinimaxRegrets(
    input.liquidity.candidates,
    candidateStats.map((s) => s.scenarios),
    input.liquidity
  );

  const routeAssessments: RouteRiskAssessment[] = candidateStats.map((s, idx) => ({
    routeId: s.candidate.routeId,
    estimationMode: s.estimationMode,
    sampleSize: s.sampleSize,
    minRequiredSamples,
    quoteToFillBpsQuantiles: s.quoteToFillBpsQuantiles,
    durationSecondsQuantiles: s.durationSecondsQuantiles,
    failureRateWilson: s.failureRateWilson,
    scenarios: s.scenarios,
    minimaxWorstCaseRegretUsdc: minimaxRegrets[idx],
    robustFeasible: s.robustFeasible,
    observationsUsed: s.observationsUsed,
    assumptions: Array.from(new Set(s.assumptions)),
    limitations: Array.from(new Set(s.limitations)),
    applicableConditions: s.applicableConditions,
  }));

  const obsProviders = envCleanObservations.map((o) => o.provider_id).filter((id): id is string => Boolean(id));
  const sharedDependencies = detectSharedRiskDependencies(
    input.liquidity.candidates,
    Array.from(new Set([...activeProviderIds, ...obsProviders]))
  );

  const insufficientHistoryFallbackActive =
    routeAssessments.length === 0 || routeAssessments.some((r) => r.estimationMode === "conservative_scenario_fallback");

  const globalLimitations = [...input.liquidity.limitations];
  if (routeAssessments.length === 0) {
    globalLimitations.push("No executable route candidates supplied; risk assessment cannot certify any execution path.");
  }
  if (insufficientHistoryFallbackActive) {
    globalLimitations.push("Conservative scenario fallback active for one or more routes due to insufficient verified empirical history.");
  }
  if (!evidenceValid) {
    globalLimitations.push("Workspace evidence validity check failed; external-evidence-gated routes are blocked.");
  }

  return {
    workspaceId: validWorkspaceId,
    environment,
    objectiveId,
    evaluatedAt: nowIso,
    routeAssessments,
    sharedDependencies,
    insufficientHistoryFallbackActive,
    limitations: Array.from(new Set(globalLimitations)),
  };
}

/**
 * Transforms FinancialRiskSnapshot and MarketLiquiditySnapshot into structured inputs for Adversarial Financial
 * Digital Twin, EVSI, Debate & Proof, and Decision Regret engines without inventing scores or selecting strategies.
 */
export function buildDigitalTwinAndRegretInputs(
  risk: FinancialRiskSnapshot,
  liquidity: MarketLiquiditySnapshot
): DigitalTwinAndRegretInputs {
  const unresolvedDimensions = new Set<string>();
  if (risk.insufficientHistoryFallbackActive) unresolvedDimensions.add("insufficient_empirical_route_history");
  if (risk.sharedDependencies.some((d) => d.dependencyType === "evidence_provider")) {
    unresolvedDimensions.add("shared_evidence_provider_correlation");
  }
  if (risk.sharedDependencies.some((d) => d.dependencyType === "bridge")) {
    unresolvedDimensions.add("shared_bridge_corridor_risk");
  }

  const routeStressProfiles = risk.routeAssessments.map((assessment) => {
    if (assessment.quoteToFillBpsQuantiles === null) unresolvedDimensions.add("quote_to_fill_distribution");
    if (assessment.durationSecondsQuantiles === null) unresolvedDimensions.add("settlement_duration_distribution");
    if (assessment.failureRateWilson === null || assessment.failureRateWilson.pointEstimate === null) {
      unresolvedDimensions.add("empirical_failure_rate");
    }
    if (assessment.minimaxWorstCaseRegretUsdc === null) unresolvedDimensions.add("unpriced_usdc_regret");

    const scenarioMatrix = {} as Record<
      StressScenarioId,
      Omit<ScenarioEvaluation, "scenarioId" | "description" | "assumptions">
    >;
    for (const s of assessment.scenarios) {
      scenarioMatrix[s.scenarioId] = {
        conservativeCostUsdc: s.conservativeCostUsdc,
        conservativeSettlementOut: s.conservativeSettlementOut,
        conservativeDurationSeconds: s.conservativeDurationSeconds,
        feasibleUnderScenario: s.feasibleUnderScenario,
        shortfallUnderScenario: s.shortfallUnderScenario,
        violatesDeadline: s.violatesDeadline,
      };
    }

    return {
      routeId: assessment.routeId,
      estimationMode: assessment.estimationMode,
      sampleSize: assessment.sampleSize,
      minRequiredSamples: assessment.minRequiredSamples,
      robustFeasible: assessment.robustFeasible,
      empiricalQuoteToFillBps: assessment.quoteToFillBpsQuantiles,
      empiricalDurationSeconds: assessment.durationSecondsQuantiles,
      failureRateWilson: assessment.failureRateWilson,
      scenarioMatrix,
    };
  });

  const regretCandidates = risk.routeAssessments.map((assessment) => {
    let worstCaseShortfall = ZERO;
    let worstCaseCost: bigint | null = null;
    const failedScenarios: StressScenarioId[] = [];
    const deadlineViolatingScenarios: StressScenarioId[] = [];

    for (const s of assessment.scenarios) {
      const sf = BigInt(parseExactBaseUnits(s.shortfallUnderScenario, "shortfallUnderScenario", true));
      if (sf > worstCaseShortfall) worstCaseShortfall = sf;
      if (s.conservativeCostUsdc !== null) {
        const cost = BigInt(parseExactBaseUnits(s.conservativeCostUsdc, "conservativeCostUsdc", true));
        if (worstCaseCost === null || cost > worstCaseCost) worstCaseCost = cost;
      }
      if (!s.feasibleUnderScenario) failedScenarios.push(s.scenarioId);
      if (s.violatesDeadline) deadlineViolatingScenarios.push(s.scenarioId);
    }

    return {
      routeId: assessment.routeId,
      robustFeasible: assessment.robustFeasible,
      estimationMode: assessment.estimationMode,
      minimaxWorstCaseRegretUsdc: assessment.minimaxWorstCaseRegretUsdc,
      worstCaseShortfallUsdc: worstCaseShortfall.toString(),
      worstCaseCostUsdc: worstCaseCost !== null ? worstCaseCost.toString() : null,
      failedScenarios,
      deadlineViolatingScenarios,
    };
  });

  return {
    workspaceId: risk.workspaceId,
    environment: risk.environment,
    objectiveId: risk.objectiveId,
    evaluatedAt: risk.evaluatedAt,
    targetAsset: liquidity.targetAsset,
    requiredAmount: liquidity.requiredAmount,
    insufficientHistoryFallbackActive: risk.insufficientHistoryFallbackActive,
    digitalTwin: {
      sharedDependencies: risk.sharedDependencies,
      routeStressProfiles,
    },
    decisionRegret: {
      candidates: regretCandidates,
    },
    evsi: {
      insufficientHistoryRoutes: risk.routeAssessments
        .filter((r) => r.estimationMode === "conservative_scenario_fallback")
        .map((r) => r.routeId),
      unresolvedUncertaintyDimensions: Array.from(unresolvedDimensions).sort(),
      sharedRiskClusters: risk.sharedDependencies,
    },
    debateAndProof: {
      evidenceClaims: risk.routeAssessments.map((r) => ({
        routeId: r.routeId,
        estimationMode: r.estimationMode,
        sampleSize: r.sampleSize,
        minRequiredSamples: r.minRequiredSamples,
        observationsUsedCount: r.observationsUsed.length,
        observationsUsed: r.observationsUsed,
        assumptions: r.assumptions,
        limitations: r.limitations,
        applicableConditions: r.applicableConditions,
        robustFeasible: r.robustFeasible,
      })),
      sharedDependencies: risk.sharedDependencies,
      globalLimitations: risk.limitations,
    },
  };
}
