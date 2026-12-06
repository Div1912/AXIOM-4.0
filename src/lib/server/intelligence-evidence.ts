import "server-only";
import { parseExactBaseUnits } from "@/lib/server/contracts";
import {
  ALL_MEMBERS,
  StoreError,
  requireRole,
  requireUuid,
  transaction,
  type Database,
} from "@/lib/server/db";
import { registerEvidenceDependency } from "@/lib/server/world-evidence";
import { exactAdd, exactSubFloorZero } from "@/lib/server/world-model-math";
import { executeApprovedX402Payment, probeAndChallengeX402 } from "@/lib/server/x402";
import type { BaseUnits, ObjectiveRecord } from "@/types/finance";
import type {
  CandidateStrategyPlan,
  EvidencePortfolioPlan,
  EvsiAnalysisResult,
  InformationGap,
  StrategySimulationReport,
} from "@/types/intelligence";
import type { EvidenceOverlapCluster, UnifiedFinancialWorldSnapshot } from "@/types/world-model";

// Exact rational arithmetic ----------------------------------------------------------------------------------------

interface Rational {
  num: bigint;
  den: bigint;
}

const ZERO = BigInt(0);
const ONE = BigInt(1);
const TWO = BigInt(2);
const TEN = BigInt(10);
const ZERO_R: Rational = { num: ZERO, den: ONE };
const ONE_R: Rational = { num: ONE, den: ONE };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function absBigInt(x: bigint): bigint {
  return x < ZERO ? -x : x;
}

function gcdBigInt(a: bigint, b: bigint): bigint {
  let x = absBigInt(a);
  let y = absBigInt(b);
  while (y !== ZERO) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === ZERO ? ONE : x;
}

function makeRational(num: bigint, den: bigint): Rational {
  if (den === ZERO) {
    throw new StoreError("invalid", "Rational denominator cannot be zero.");
  }
  if (num === ZERO) return ZERO_R;
  const sign = den < ZERO ? -ONE : ONE;
  const g = gcdBigInt(num, den);
  return { num: (num * sign) / g, den: (den * sign) / g };
}

function addR(a: Rational, b: Rational): Rational {
  if (a.num === ZERO) return b;
  if (b.num === ZERO) return a;
  return makeRational(a.num * b.den + b.num * a.den, a.den * b.den);
}

function subR(a: Rational, b: Rational): Rational {
  if (b.num === ZERO) return a;
  return makeRational(a.num * b.den - b.num * a.den, a.den * b.den);
}

function mulR(a: Rational, b: Rational): Rational {
  if (a.num === ZERO || b.num === ZERO) return ZERO_R;
  return makeRational(a.num * b.num, a.den * b.den);
}

function mulBigIntR(r: Rational, k: bigint): Rational {
  if (r.num === ZERO || k === ZERO) return ZERO_R;
  return makeRational(r.num * k, r.den);
}

function divR(a: Rational, b: Rational): Rational {
  if (b.num === ZERO) {
    throw new StoreError("invalid", "Division by zero in Bayesian computation.");
  }
  if (a.num === ZERO) return ZERO_R;
  return makeRational(a.num * b.den, a.den * b.num);
}

function cmpR(a: Rational, b: Rational): -1 | 0 | 1 {
  const diff = a.num * b.den - b.num * a.den;
  if (diff < ZERO) return -1;
  if (diff > ZERO) return 1;
  return 0;
}

function rationalToNumber(r: Rational): number {
  if (r.num === ZERO) return 0;
  // Scale to 18 decimal digits before converting so JS float precision is maximized cleanly.
  const SCALE = BigInt(10) ** BigInt(18);
  const scaled = (r.num * SCALE) / r.den;
  return Number(scaled) / 1e18;
}

function roundRationalToBigInt(r: Rational): bigint {
  if (r.den === ONE) return r.num;
  if (r.num < ZERO) {
    return -roundRationalToBigInt({ num: -r.num, den: r.den });
  }
  return (TWO * r.num + r.den) / (TWO * r.den);
}

function parseProbability(value: number, label: string): Rational {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new StoreError("invalid", `${label} must be a finite probability in [0, 1].`);
  }
  if (value === 0) return ZERO_R;
  if (value === 1) return ONE_R;
  const str = value.toString().toLowerCase();
  const [mantissaRaw, expRaw] = str.split("e");
  const exp = expRaw !== undefined ? Number.parseInt(expRaw, 10) : 0;
  const dotIdx = mantissaRaw.indexOf(".");
  const digitsStr = dotIdx >= 0 ? mantissaRaw.slice(0, dotIdx) + mantissaRaw.slice(dotIdx + 1) : mantissaRaw;
  const fracDigits = dotIdx >= 0 ? mantissaRaw.length - dotIdx - 1 : 0;
  const shift = exp - fracDigits;
  const num = BigInt(digitsStr);
  if (shift >= 0) {
    return makeRational(num * TEN ** BigInt(shift), ONE);
  }
  return makeRational(num, TEN ** BigInt(-shift));
}

function parseNonNegativeCost(value: BaseUnits | undefined, label: string): bigint {
  if (value === undefined) return ZERO;
  return BigInt(parseExactBaseUnits(value, label, true));
}

// Public EVSI contracts --------------------------------------------------------------------------------------------

export interface TwoStateStrategyOutcome {
  strategyId: string;
  label?: string;
  normalLoss: BaseUnits;
  adverseLoss: BaseUnits;
  isAbstention?: boolean;
}

export interface MultiSignalStatePrior {
  stateId: string;
  priorProbability: number;
}

export interface MultiSignalStrategyOutcome {
  strategyId: string;
  label?: string;
  isAbstention?: boolean;
  lossesByState: Record<string, BaseUnits>;
}

export interface MultiSignalOutcomeModel {
  states: MultiSignalStatePrior[];
  /** Conditional likelihood P(signal | state), keyed as signalLikelihoods[signalId][stateId]. */
  signalLikelihoods: Record<string, Record<string, number>>;
  strategyLosses: MultiSignalStrategyOutcome[];
}

export interface EvpiBounds {
  lower: BaseUnits;
  upper: BaseUnits;
  expectedLossWithoutInfo?: BaseUnits | null;
}

export interface EvsiModelInput {
  gapId?: string;
  providerId?: string | null;
  providerEns?: string | null;
  unit?: "usd_cents" | "usdc_base_units";
  /** Two-state prior probability of adverse state in [0, 1]. */
  adversePriorProbability?: number | null;
  /** P(adverse_signal | adverse_state) in [0, 1]. */
  signalSensitivity?: number | null;
  /** P(normal_signal | normal_state) in [0, 1]. */
  signalSpecificity?: number | null;
  /** Two-state strategy loss outcomes (including execution and abstention/no-action strategies). */
  strategyOutcomes?:
    | TwoStateStrategyOutcome[]
    | Record<string, { normalLoss: BaseUnits; adverseLoss: BaseUnits; label?: string; isAbstention?: boolean }>;
  /** General discrete multi-state / multi-signal model. */
  multiSignalOutcomes?: MultiSignalOutcomeModel | null;
  acquisitionCost?: BaseUnits;
  delayCost?: BaseUnits;
  additionalCosts?: BaseUnits;
  evpiBounds?: EvpiBounds | null;
  signalLabels?: { adverse?: string; normal?: string };
  overlapClusterKey?: string | null;
  isFreeSource?: boolean;
  withinBudget?: boolean;
  withinDeadline?: boolean;
  redundantOverlap?: boolean;
  affectsDecision?: boolean;
  estimatedDelaySeconds?: number;
}

// 1. Exact Bayesian EVSI -------------------------------------------------------------------------------------------

interface NormalizedBayesianProblem {
  priors: Rational[];
  signals: Array<{ signalId: string; likelihoods: Rational[] }>;
  strategies: Array<{ strategyId: string; losses: bigint[] }>;
}

function normalizeStrategyOutcomes(
  outcomes: EvsiModelInput["strategyOutcomes"]
): TwoStateStrategyOutcome[] {
  if (!outcomes) return [];
  if (Array.isArray(outcomes)) return outcomes;
  return Object.entries(outcomes).map(([strategyId, entry]) => ({
    strategyId,
    label: entry.label,
    normalLoss: entry.normalLoss,
    adverseLoss: entry.adverseLoss,
    isAbstention: entry.isAbstention,
  }));
}

function validateAndNormalizeProblem(input: EvsiModelInput): NormalizedBayesianProblem | null {
  if (input.multiSignalOutcomes) {
    const model = input.multiSignalOutcomes;
    if (!Array.isArray(model.states) || model.states.length === 0) {
      throw new StoreError("invalid", "multiSignalOutcomes.states must be a non-empty array.");
    }
    if (!Array.isArray(model.strategyLosses) || model.strategyLosses.length === 0) {
      return null;
    }
    const signalEntries = Object.entries(model.signalLikelihoods ?? {});
    if (signalEntries.length === 0) {
      return null;
    }

    const rawPriors = model.states.map((s) => parseProbability(s.priorProbability, `prior(${s.stateId})`));
    const floatPriorSum = model.states.reduce((acc, s) => acc + s.priorProbability, 0);
    if (Math.abs(floatPriorSum - 1) > 1e-9) {
      throw new StoreError("invalid", `State priors must sum to 1 (got ${floatPriorSum}).`);
    }
    const priorSumR = rawPriors.reduce((acc, p) => addR(acc, p), ZERO_R);
    if (priorSumR.num === ZERO) {
      throw new StoreError("invalid", "State priors cannot all be zero.");
    }
    const priors = rawPriors.map((p) => divR(p, priorSumR));

    const stateIds = model.states.map((s) => s.stateId);
    const rawLikelihoodRows: Array<{ signalId: string; vals: Rational[]; floats: number[] }> = signalEntries.map(
      ([signalId, byState]) => {
        const floats = stateIds.map((stateId) => {
          const v = byState?.[stateId];
          if (v === undefined) {
            throw new StoreError("invalid", `Missing signal likelihood for signal ${signalId}, state ${stateId}.`);
          }
          return v;
        });
        const vals = floats.map((v, idx) =>
          parseProbability(v, `signalLikelihoods[${signalId}][${stateIds[idx]}]`)
        );
        return { signalId, vals, floats };
      }
    );

    const rowSumsR = stateIds.map((_, j) => {
      const floatColSum = rawLikelihoodRows.reduce((acc, row) => acc + row.floats[j], 0);
      if (Math.abs(floatColSum - 1) > 1e-9) {
        throw new StoreError(
          "invalid",
          `Signal likelihoods for state ${stateIds[j]} must sum to 1 (got ${floatColSum}).`
        );
      }
      return rawLikelihoodRows.reduce((acc, row) => addR(acc, row.vals[j]), ZERO_R);
    });

    const signals = rawLikelihoodRows.map((row) => ({
      signalId: row.signalId,
      likelihoods: row.vals.map((val, j) => divR(val, rowSumsR[j])),
    }));

    const strategies = model.strategyLosses.map((st) => ({
      strategyId: st.strategyId,
      losses: stateIds.map((stateId) => {
        const lossVal = st.lossesByState[stateId];
        if (lossVal === undefined) {
          throw new StoreError("invalid", `Missing loss for strategy ${st.strategyId}, state ${stateId}.`);
        }
        return parseNonNegativeCost(lossVal, `loss(${st.strategyId}, ${stateId})`);
      }),
    }));

    return { priors, signals, strategies };
  }

  // Validate any partially provided probabilities so bad numbers are always rejected.
  if (input.adversePriorProbability !== undefined && input.adversePriorProbability !== null) {
    parseProbability(input.adversePriorProbability, "adversePriorProbability");
  }
  if (input.signalSensitivity !== undefined && input.signalSensitivity !== null) {
    parseProbability(input.signalSensitivity, "signalSensitivity");
  }
  if (input.signalSpecificity !== undefined && input.signalSpecificity !== null) {
    parseProbability(input.signalSpecificity, "signalSpecificity");
  }

  const twoStateStrategies = normalizeStrategyOutcomes(input.strategyOutcomes);
  if (
    input.adversePriorProbability === undefined ||
    input.adversePriorProbability === null ||
    input.signalSensitivity === undefined ||
    input.signalSensitivity === null ||
    input.signalSpecificity === undefined ||
    input.signalSpecificity === null ||
    twoStateStrategies.length === 0
  ) {
    return null;
  }

  const pAdverse = parseProbability(input.adversePriorProbability, "adversePriorProbability");
  const pNormal = subR(ONE_R, pAdverse);
  const sens = parseProbability(input.signalSensitivity, "signalSensitivity");
  const spec = parseProbability(input.signalSpecificity, "signalSpecificity");
  const fnr = subR(ONE_R, sens);
  const fpr = subR(ONE_R, spec);

  return {
    priors: [pNormal, pAdverse],
    signals: [
      { signalId: input.signalLabels?.adverse ?? "adverse_signal", likelihoods: [fpr, sens] },
      { signalId: input.signalLabels?.normal ?? "normal_signal", likelihoods: [spec, fnr] },
    ],
    strategies: twoStateStrategies.map((st) => ({
      strategyId: st.strategyId,
      losses: [
        parseNonNegativeCost(st.normalLoss, `normalLoss(${st.strategyId})`),
        parseNonNegativeCost(st.adverseLoss, `adverseLoss(${st.strategyId})`),
      ],
    })),
  };
}

/**
 * Exact Bayesian Expected Value of Sample Information (EVSI) via loss minimization
 * using arbitrary-precision BigInt rational arithmetic (zero float rounding error).
 */
export function computeBayesianEvsi(input: EvsiModelInput): EvsiAnalysisResult {
  const gapId = input.gapId ?? "gap-unspecified";
  const providerId = input.providerId ?? null;
  const providerEns = input.providerEns ?? null;
  const unit = input.unit ?? "usdc_base_units";
  const overlapClusterKey = input.overlapClusterKey ?? null;

  const acqCost = parseNonNegativeCost(input.acquisitionCost, "acquisitionCost");
  const delayCost = parseNonNegativeCost(input.delayCost, "delayCost");
  const addCost = parseNonNegativeCost(input.additionalCosts, "additionalCosts");
  const totalCost = acqCost + delayCost + addCost;

  const problem = validateAndNormalizeProblem(input);

  if (!problem) {
    if (input.evpiBounds) {
      const lower = parseNonNegativeCost(input.evpiBounds.lower, "evpiBounds.lower");
      const upper = parseNonNegativeCost(input.evpiBounds.upper, "evpiBounds.upper");
      if (lower > upper) {
        throw new StoreError("invalid", "evpiBounds.lower cannot exceed evpiBounds.upper.");
      }
      const expectedLossWithoutInfo =
        input.evpiBounds.expectedLossWithoutInfo !== undefined &&
        input.evpiBounds.expectedLossWithoutInfo !== null
          ? parseNonNegativeCost(input.evpiBounds.expectedLossWithoutInfo, "evpiBounds.expectedLossWithoutInfo").toString()
          : null;
      return {
        gapId,
        providerId,
        providerEns,
        estimationMethod: "bounded_scenario_fallback",
        unit,
        expectedLossWithoutInfo,
        expectedLossWithInfoBeforeCost: null,
        grossEvsi: null,
        evpiUpperBound: upper.toString(),
        acquisitionCost: acqCost.toString(),
        delayCost: delayCost.toString(),
        additionalCosts: addCost.toString(),
        totalExpectedLossWithInfo: null,
        netInformationValue: null,
        decision: "insufficient_data_skip",
        reason: "Probability estimates unavailable; returning bounded EVPI fallback without inventing priors.",
        overlapClusterKey,
      };
    }

    return {
      gapId,
      providerId,
      providerEns,
      estimationMethod: "insufficient_probability_data",
      unit,
      expectedLossWithoutInfo: null,
      expectedLossWithInfoBeforeCost: null,
      grossEvsi: null,
      evpiUpperBound: null,
      acquisitionCost: acqCost.toString(),
      delayCost: delayCost.toString(),
      additionalCosts: addCost.toString(),
      totalExpectedLossWithInfo: null,
      netInformationValue: null,
      decision: "insufficient_data_skip",
      reason: "Missing prior or signal likelihood probabilities; priors are never fabricated.",
      overlapClusterKey,
    };
  }

  const { priors, signals, strategies } = problem;

  // L0 = min_s sum_theta P(theta) * loss(s, theta)
  let bestBaselineIdx = 0;
  let l0R: Rational | null = null;
  for (let sIdx = 0; sIdx < strategies.length; sIdx += 1) {
    let expectedR = ZERO_R;
    for (let tIdx = 0; tIdx < priors.length; tIdx += 1) {
      expectedR = addR(expectedR, mulBigIntR(priors[tIdx], strategies[sIdx].losses[tIdx]));
    }
    if (l0R === null || cmpR(expectedR, l0R) < 0) {
      l0R = expectedR;
      bestBaselineIdx = sIdx;
    }
  }
  const l0 = l0R!;

  // EVPI = L0 - sum_theta P(theta) * min_s loss(s, theta)
  let perfectLossR = ZERO_R;
  for (let tIdx = 0; tIdx < priors.length; tIdx += 1) {
    let minStateLoss = strategies[0].losses[tIdx];
    for (let sIdx = 1; sIdx < strategies.length; sIdx += 1) {
      if (strategies[sIdx].losses[tIdx] < minStateLoss) {
        minStateLoss = strategies[sIdx].losses[tIdx];
      }
    }
    perfectLossR = addR(perfectLossR, mulBigIntR(priors[tIdx], minStateLoss));
  }
  const rawEvpiR = subR(l0, perfectLossR);
  const evpiR = cmpR(rawEvpiR, ZERO_R) < 0 ? ZERO_R : rawEvpiR;

  // L1 = sum_{k: P(k)>0} P(k) * L(k)
  let l1R = ZERO_R;
  const signalBreakdown: NonNullable<EvsiAnalysisResult["signalBreakdown"]> = [];

  for (const sig of signals) {
    const jointWeights = priors.map((p, tIdx) => mulR(p, sig.likelihoods[tIdx]));
    const pSignal = jointWeights.reduce((acc, w) => addR(acc, w), ZERO_R);
    if (pSignal.num === ZERO) {
      // Impossible signal outcome P(k) = 0 contributes 0 without dividing by zero.
      continue;
    }

    // Prefer baseline strategy on exact tie so uninformative signals remain stable.
    let bestSigIdx = bestBaselineIdx;
    let minWeightedLossR: Rational | null = null;
    const evaluateStrategy = (sIdx: number) => {
      let weightedR = ZERO_R;
      for (let tIdx = 0; tIdx < priors.length; tIdx += 1) {
        weightedR = addR(weightedR, mulBigIntR(jointWeights[tIdx], strategies[sIdx].losses[tIdx]));
      }
      if (minWeightedLossR === null || cmpR(weightedR, minWeightedLossR) < 0) {
        minWeightedLossR = weightedR;
        bestSigIdx = sIdx;
      }
    };

    evaluateStrategy(bestBaselineIdx);
    for (let sIdx = 0; sIdx < strategies.length; sIdx += 1) {
      if (sIdx !== bestBaselineIdx) evaluateStrategy(sIdx);
    }

    const chosenWeightedR = minWeightedLossR!;
    const conditionalLossR = divR(chosenWeightedR, pSignal);
    l1R = addR(l1R, chosenWeightedR);
    signalBreakdown.push({
      signal: sig.signalId,
      signalProbability: rationalToNumber(pSignal),
      chosenStrategy: strategies[bestSigIdx].strategyId,
      conditionalExpectedLoss: rationalToNumber(conditionalLossR),
    });
  }

  const rawGrossR = subR(l0, l1R);
  const grossEvsiR = cmpR(rawGrossR, ZERO_R) < 0 ? ZERO_R : rawGrossR;
  const totalCostR = makeRational(totalCost, ONE);
  const acqCostR = makeRational(acqCost, ONE);
  const totalLossWithInfoR = addR(l1R, totalCostR);
  const netInfoValueR = subR(grossEvsiR, totalCostR);

  let decision: EvsiAnalysisResult["decision"];
  let reason: string;

  if (input.withinBudget === false && acqCost > ZERO && input.isFreeSource !== true) {
    decision = "skip_over_budget";
    reason = "Acquisition cost exceeds remaining intelligence budget.";
  } else if (input.redundantOverlap === true) {
    decision = "skip_redundant_overlap";
    reason = "Skipped due to redundant overlap with active evidence or selected cluster source.";
  } else if (input.affectsDecision === false || grossEvsiR.num === ZERO) {
    decision = "skip_no_decision_impact";
    reason =
      input.affectsDecision === false
        ? "Information gap does not alter optimal strategy selection."
        : "Signal has zero expected value of sample information (gross EVSI = 0).";
  } else if (cmpR(evpiR, acqCostR) < 0) {
    decision = "skip_negative_net_value";
    reason = "Acquisition cost exceeds EVPI upper bound; net information value is strictly negative.";
  } else if (netInfoValueR.num <= ZERO) {
    decision = "skip_negative_net_value";
    reason = "Gross EVSI does not exceed acquisition, delay, and operational costs.";
  } else if (input.withinDeadline === false) {
    decision = "skip_past_deadline";
    reason = "Information acquisition latency exceeds remaining deadline slack.";
  } else if (input.isFreeSource === true || acqCost === ZERO) {
    decision = "use_free_source";
    reason = "Free verifiable source provides positive net information value.";
  } else {
    decision = "acquire_x402";
    reason = "Positive net EVSI within intelligence budget and deadline slack.";
  }

  return {
    gapId,
    providerId,
    providerEns,
    estimationMethod: "bayesian_evsi",
    unit,
    expectedLossWithoutInfo: roundRationalToBigInt(l0).toString(),
    expectedLossWithInfoBeforeCost: roundRationalToBigInt(l1R).toString(),
    grossEvsi: roundRationalToBigInt(grossEvsiR).toString(),
    evpiUpperBound: roundRationalToBigInt(evpiR).toString(),
    acquisitionCost: acqCost.toString(),
    delayCost: delayCost.toString(),
    additionalCosts: addCost.toString(),
    totalExpectedLossWithInfo: roundRationalToBigInt(totalLossWithInfoR).toString(),
    netInformationValue: roundRationalToBigInt(netInfoValueR).toString(),
    signalBreakdown,
    decision,
    reason,
    overlapClusterKey,
  };
}

// 2. Information gap detection -------------------------------------------------------------------------------------

const CATEGORY_KEYWORDS: Record<string, string[]> = {
  bridge_settlement_duration: ["bridge", "settlement", "cross_chain", "duration", "latency", "layerzero", "lz", "telemetry", "general"],
  executable_liquidity: ["liquidity", "market", "dex", "pool", "quote", "depth", "slippage", "price", "general"],
  conflicting_evidence: ["evidence", "attestation", "verification", "audit", "conflict", "general"],
  execution_fees: ["fee", "gas", "cost", "general"],
  route_availability: ["route", "network", "availability", "health", "status", "uptime", "general"],
  risk_observations: ["risk", "reliability", "simulation", "historical", "general"],
};

const ALL_SPECIFIC_KEYWORDS = Array.from(
  new Set(Object.values(CATEGORY_KEYWORDS).flat().filter((k) => k !== "general"))
);

function matchCandidateProviders(
  snapshot: UnifiedFinancialWorldSnapshot,
  dimension: string
): string[] {
  const providers = snapshot.evidence.evsiInputs.eligibleCandidateProviders;
  const keywords =
    CATEGORY_KEYWORDS[dimension] ??
    dimension
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 3);
  return providers
    .filter((p) => {
      const cat = p.serviceCategory.toLowerCase();
      if (keywords.some((kw) => cat.includes(kw))) return true;
      const hasOtherSpecificKeyword = ALL_SPECIFIC_KEYWORDS.some((kw) => cat.includes(kw));
      return !hasOtherSpecificKeyword && (cat.includes("oracle") || cat.includes("intelligence"));
    })
    .map((p) => p.providerId);
}

function computeUncertaintyImpactFromSimulations(
  strategies: CandidateStrategyPlan[],
  simulations: StrategySimulationReport[],
  filterFn?: (strategy: CandidateStrategyPlan) => boolean
): BaseUnits | null {
  const relevantIds = new Set(
    (filterFn ? strategies.filter(filterFn) : strategies).map((s) => s.strategyId)
  );
  const values: bigint[] = [];
  for (const rep of simulations) {
    if (relevantIds.size > 0 && !relevantIds.has(rep.strategyId)) continue;
    if (rep.worstCaseLossUsdc !== null) {
      values.push(BigInt(parseExactBaseUnits(rep.worstCaseLossUsdc, "worstCaseLossUsdc", true)));
    } else {
      for (const sc of rep.scenarios) {
        if (sc.conservativeCostUsdc !== null) {
          const total = exactAdd(sc.conservativeCostUsdc, sc.shortfallUnderScenario);
          values.push(BigInt(parseExactBaseUnits(total, "scenarioImpact", true)));
        }
      }
    }
  }
  for (const st of strategies) {
    if (relevantIds.size > 0 && !relevantIds.has(st.strategyId)) continue;
    values.push(BigInt(parseExactBaseUnits(st.estimatedCostUsdc, "estimatedCostUsdc", true)));
  }
  if (values.length < 2) return null;
  let minV = values[0];
  let maxV = values[0];
  for (const v of values) {
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  return (maxV - minV).toString();
}

function strategiesCanFlipSelection(
  strategies: CandidateStrategyPlan[],
  predicate?: (s: CandidateStrategyPlan) => boolean
): boolean {
  const active = strategies.filter((s) => s.feasible || s.category === "no_action" || s.category === "deferred_settlement");
  if (active.length >= 2) {
    return predicate ? active.some(predicate) : true;
  }
  // A single active execution strategy competes against implicit abstention unless it is already no_action.
  if (active.length === 1 && active[0].category !== "no_action") {
    return predicate ? predicate(active[0]) : true;
  }
  return false;
}

/**
 * Detects material financial information gaps from the unified world snapshot, candidate strategies,
 * and stress simulations, classifying strategy-selection impact and free on-chain resolvability.
 */
export function detectInformationGaps(
  snapshot: UnifiedFinancialWorldSnapshot,
  strategies: CandidateStrategyPlan[],
  simulations: StrategySimulationReport[]
): InformationGap[] {
  const gaps: InformationGap[] = [];
  const seenDimensions = new Set<string>();
  const simMap = new Map(simulations.map((r) => [r.strategyId, r]));
  const unresolvedList = snapshot.evidence.evsiInputs.unresolvedUncertaintyDimensions.map((d) =>
    d.toLowerCase()
  );

  const pushGap = (gap: InformationGap) => {
    if (seenDimensions.has(gap.dimension)) return;
    seenDimensions.add(gap.dimension);
    gaps.push(gap);
  };

  // 1. Unknown bridge settlement durations
  const hasUnknownBridgeDuration =
    Boolean(
      snapshot.liquidity?.candidates.some(
        (c) =>
          c.category !== "hedera_local" &&
          (c.estimatedSettlementSeconds === null || c.epistemic === "estimated" || c.epistemic === "unknown")
      )
    ) ||
    strategies.some(
      (s) =>
        s.operations.some((op) => op.kind === "cross-chain-transfer") &&
        (s.expectedDurationSeconds <= 0 ||
          (Boolean(
            simMap.get(s.strategyId)?.scenarios.some((sc) => sc.scenarioId === "delayed_settlement" && sc.violatesDeadline)
          ) &&
            s.conservativeDurationSeconds >= s.expectedDurationSeconds * 2))
    ) ||
    unresolvedList.some((d) => d.includes("bridge") || d.includes("settlement_duration") || d.includes("duration"));

  if (hasUnknownBridgeDuration) {
    const isCrossChain = (s: CandidateStrategyPlan) =>
      s.category === "cross_chain" ||
      s.category === "mixed" ||
      s.operations.some((o) => o.kind === "cross-chain-transfer");
    const deadlineSensitive = strategies.some(
      (s) =>
        isCrossChain(s) &&
        Boolean(simMap.get(s.strategyId)?.scenarios.some((sc) => sc.scenarioId === "delayed_settlement" && sc.violatesDeadline))
    );
    pushGap({
      gapId: "gap-bridge_settlement_duration",
      dimension: "bridge_settlement_duration",
      description: "Cross-chain bridge settlement duration is unverified or exhibits wide latency spread.",
      affectsStrategySelection: strategiesCanFlipSelection(strategies, isCrossChain) || deadlineSensitive,
      resolvableFree: false,
      candidateProviderIds: matchCandidateProviders(snapshot, "bridge_settlement_duration"),
      uncertaintyImpactUsdc: computeUncertaintyImpactFromSimulations(strategies, simulations, isCrossChain),
    });
  }

  // 2. Uncertain executable liquidity (distinguishing free on-chain state/reserve read vs off-chain depth)
  const hasMissingOnChainState =
    snapshot.state.settlementTotals.observedBalance === null ||
    snapshot.state.ledgers.some((l) => l.observedTotal === null || l.meta.freshness !== "fresh" || !l.meta.verified) ||
    snapshot.state.inconsistencies.some(
      (i) => i.code === "stale_settlement_observation" || i.code === "missing_wallet_observation"
    ) ||
    snapshot.freshness.staleDomains.includes("state");
  const hasUncertainMarketLiquidity =
    snapshot.liquidity === null ||
    snapshot.liquidity.candidates.some(
      (c) =>
        c.executableExpectedOut === null ||
        c.poolReserves === null ||
        c.epistemic === "estimated" ||
        c.epistemic === "unknown" ||
        c.primaryStatus === "unverified"
    ) ||
    unresolvedList.some((d) => d.includes("liquidity") || d.includes("depth") || d.includes("balance"));

  if (hasMissingOnChainState || hasUncertainMarketLiquidity) {
    const resolvableFree =
      hasMissingOnChainState ||
      Boolean(snapshot.liquidity?.candidates.some((c) => c.poolReserves === null || c.primaryStatus === "unverified"));
    pushGap({
      gapId: "gap-executable_liquidity",
      dimension: "executable_liquidity",
      description: resolvableFree
        ? "On-chain balance or pool reserve state is stale/unobserved and can be refreshed via Mirror Node or RPC."
        : "Executable DEX liquidity depth or slippage impact across routes is uncertain.",
      affectsStrategySelection: strategiesCanFlipSelection(strategies),
      resolvableFree,
      ...(resolvableFree ? { freeSource: "hedera_mirror_node_and_public_rpc" } : {}),
      candidateProviderIds: matchCandidateProviders(snapshot, "executable_liquidity"),
      uncertaintyImpactUsdc: computeUncertaintyImpactFromSimulations(strategies, simulations),
    });
  }

  // 3. Conflicting evidence
  const hasConflictingState = snapshot.state.inconsistencies.some((i) => i.code === "conflicting_observations");
  const hasConflictingEvidence =
    snapshot.evidence.conflictingClaimsDetected ||
    snapshot.evidence.records.some((r) => r.currentStatus === "conflicting" || !r.checks.no_conflicting_claims) ||
    unresolvedList.some((d) => d.includes("conflict"));

  if (hasConflictingState || hasConflictingEvidence) {
    const resolvableFree = hasConflictingState && !hasConflictingEvidence;
    pushGap({
      gapId: "gap-conflicting_evidence",
      dimension: "conflicting_evidence",
      description: resolvableFree
        ? "Conflicting on-chain observations detected; resolvable via canonical Mirror Node / RPC verification."
        : "Conflicting claims detected across contextual evidence records.",
      affectsStrategySelection:
        strategiesCanFlipSelection(strategies) ||
        strategies.some((s) => s.evidenceDependencies.length > 0),
      resolvableFree,
      ...(resolvableFree ? { freeSource: "hedera_mirror_node_and_public_rpc" } : {}),
      candidateProviderIds: matchCandidateProviders(snapshot, "conflicting_evidence"),
      uncertaintyImpactUsdc: computeUncertaintyImpactFromSimulations(strategies, simulations),
    });
  }

  // 4. Unverified execution fees
  const hasUnverifiedFees =
    Boolean(snapshot.liquidity?.candidates.some((c) => c.costs.totalEstimatedCostUsdc === null)) ||
    simulations.some((rep) =>
      rep.scenarios.some(
        (sc) => sc.scenarioId === "increased_fees" && (!sc.feasibleUnderScenario || sc.conservativeCostUsdc === null)
      )
    ) ||
    unresolvedList.some((d) => d.includes("fee") || d.includes("gas"));

  if (hasUnverifiedFees) {
    const bridgeFeesMissing = Boolean(
      snapshot.liquidity?.candidates.some(
        (c) => c.category !== "hedera_local" && c.costs.bridgeFeeAsset === null
      )
    );
    const resolvableFree = !bridgeFeesMissing;
    pushGap({
      gapId: "gap-execution_fees",
      dimension: "execution_fees",
      description: "Execution fee estimates are unpriced or sensitive to gas/relayer fee volatility.",
      affectsStrategySelection: strategiesCanFlipSelection(strategies),
      resolvableFree,
      ...(resolvableFree ? { freeSource: "hedera_mirror_node_and_public_rpc" } : {}),
      candidateProviderIds: matchCandidateProviders(snapshot, "execution_fees"),
      uncertaintyImpactUsdc: computeUncertaintyImpactFromSimulations(strategies, simulations),
    });
  }

  // 5. Route availability uncertainties
  const hasUnverifiedNetwork = Object.values(snapshot.state.networkAvailability).some(
    (n) => n.status === "unverified"
  );
  const hasRouteUncertainty =
    hasUnverifiedNetwork ||
    snapshot.state.inconsistencies.some((i) => i.code === "network_unavailable") ||
    Boolean(snapshot.liquidity?.candidates.some((c) => !c.feasibility.available || c.primaryStatus === "unverified")) ||
    simulations.some((rep) =>
      rep.scenarios.some((sc) => sc.scenarioId === "network_interruption" && !sc.feasibleUnderScenario)
    ) ||
    unresolvedList.some((d) => d.includes("route") || d.includes("availability"));

  if (hasRouteUncertainty) {
    const resolvableFree = hasUnverifiedNetwork;
    pushGap({
      gapId: "gap-route_availability",
      dimension: "route_availability",
      description: "Network or route execution availability is unverified or fragile under interruption stress.",
      affectsStrategySelection: strategiesCanFlipSelection(strategies),
      resolvableFree,
      ...(resolvableFree ? { freeSource: "hedera_mirror_node_and_public_rpc" } : {}),
      candidateProviderIds: matchCandidateProviders(snapshot, "route_availability"),
      uncertaintyImpactUsdc: computeUncertaintyImpactFromSimulations(strategies, simulations),
    });
  }

  // 6. Missing risk observations
  const hasMissingRiskObservations =
    snapshot.risk === null ||
    snapshot.risk.insufficientHistoryFallbackActive ||
    snapshot.risk.routeAssessments.some(
      (a) =>
        a.estimationMode === "conservative_scenario_fallback" ||
        a.sampleSize < a.minRequiredSamples ||
        a.failureRateWilson === null
    ) ||
    simulations.some((rep) => rep.empiricalMode === "conservative_scenario_fallback") ||
    snapshot.adaptive.activeCalibrations.some((c) => c.status === "insufficient_data") ||
    unresolvedList.some((d) => d.includes("risk") || d.includes("observation"));

  if (hasMissingRiskObservations) {
    pushGap({
      gapId: "gap-risk_observations",
      dimension: "risk_observations",
      description: "Historical execution reliability or calibrated risk observations are insufficient.",
      affectsStrategySelection: strategiesCanFlipSelection(strategies),
      resolvableFree: false,
      candidateProviderIds: matchCandidateProviders(snapshot, "risk_observations"),
      uncertaintyImpactUsdc: computeUncertaintyImpactFromSimulations(strategies, simulations),
    });
  }

  // 7. Any remaining custom unresolved dimensions declared in snapshot.evidence.evsiInputs
  for (const rawDim of snapshot.evidence.evsiInputs.unresolvedUncertaintyDimensions) {
    const normalized = rawDim.trim().toLowerCase().replace(/[^a-z0-9_]+/g, "_");
    if (!normalized || seenDimensions.has(normalized)) continue;
    const alreadyCovered = [...seenDimensions].some((d) => normalized.includes(d) || d.includes(normalized));
    if (alreadyCovered) continue;
    pushGap({
      gapId: `gap-${normalized}`,
      dimension: normalized,
      description: `Unresolved uncertainty dimension declared: ${rawDim}.`,
      affectsStrategySelection: strategiesCanFlipSelection(strategies),
      resolvableFree: false,
      candidateProviderIds: matchCandidateProviders(snapshot, normalized),
      uncertaintyImpactUsdc: computeUncertaintyImpactFromSimulations(strategies, simulations),
    });
  }

  return gaps;
}

// 3. Sequential Greedy Portfolio Optimizer -------------------------------------------------------------------------

function deriveStrategyOutcomesFromPlans(
  objective: ObjectiveRecord,
  strategies: CandidateStrategyPlan[],
  simulations: StrategySimulationReport[]
): TwoStateStrategyOutcome[] {
  const simMap = new Map(simulations.map((r) => [r.strategyId, r]));
  const targetAmount = BigInt(parseExactBaseUnits(objective.targetAmount, "targetAmount", true));

  return strategies.map((st) => {
    const rep = simMap.get(st.strategyId);
    const baseCost = parseExactBaseUnits(st.estimatedCostUsdc, "estimatedCostUsdc", true);
    const estSettlement = BigInt(parseExactBaseUnits(st.estimatedSettlement, "estimatedSettlement", true));
    const normalShortfall =
      st.category === "no_action" || estSettlement < targetAmount
        ? exactSubFloorZero(targetAmount.toString(), estSettlement.toString())
        : "0";
    const normalLoss = exactAdd(baseCost, normalShortfall);

    let adverseLoss = normalLoss;
    if (rep) {
      if (rep.worstCaseLossUsdc !== null) {
        adverseLoss = parseExactBaseUnits(rep.worstCaseLossUsdc, "worstCaseLossUsdc", true);
      } else {
        let maxScenarioCost = BigInt(baseCost);
        for (const sc of rep.scenarios) {
          if (sc.conservativeCostUsdc !== null) {
            const c = BigInt(parseExactBaseUnits(sc.conservativeCostUsdc, "conservativeCostUsdc", true));
            if (c > maxScenarioCost) maxScenarioCost = c;
          }
        }
        adverseLoss = exactAdd(maxScenarioCost.toString(), rep.worstCaseShortfallUsdc);
      }
    }

    return {
      strategyId: st.strategyId,
      label: st.label,
      normalLoss,
      adverseLoss,
      isAbstention: st.category === "no_action" || st.category === "deferred_settlement",
    };
  });
}

function findOverlapCluster(
  clusters: EvidenceOverlapCluster[],
  providerId: string | null,
  dimension: string
): EvidenceOverlapCluster | null {
  if (providerId) {
    const byProv = clusters.find((c) => c.providerIds.includes(providerId));
    if (byProv) return byProv;
  }
  const bySignal = clusters.find((c) => {
    const sig = c.signalType.toLowerCase();
    return sig === dimension.toLowerCase() || dimension.toLowerCase().includes(sig);
  });
  return bySignal ?? null;
}

interface CandidateOption {
  optionKey: string;
  gap: InformationGap;
  providerId: string | null;
  providerEns: string | null;
  priceUsdc: BaseUnits;
  isFreeSource: boolean;
  redundantWithActive: boolean;
  cluster: EvidenceOverlapCluster | null;
  modelOverride?: Partial<EvsiModelInput>;
}

/**
 * Sequential greedy EVSI portfolio optimizer honoring overlap clusters, free-source preference,
 * intelligence budget cap, and remaining deadline slack.
 */
export function optimizeInformationPortfolio(input: {
  objective: ObjectiveRecord;
  snapshot: UnifiedFinancialWorldSnapshot;
  strategies: CandidateStrategyPlan[];
  simulations: StrategySimulationReport[];
  remainingIntelligenceBudgetUsdc: BaseUnits;
  providerSignalModels?: Record<string, Partial<EvsiModelInput>>;
  deadlineSlackSeconds?: number | null;
}): EvidencePortfolioPlan {
  let remainingBudget = BigInt(
    parseExactBaseUnits(input.remainingIntelligenceBudgetUsdc, "remainingIntelligenceBudgetUsdc", true)
  );
  let remainingDeadlineSlack =
    input.deadlineSlackSeconds !== undefined && input.deadlineSlackSeconds !== null
      ? input.deadlineSlackSeconds
      : null;

  const gaps = detectInformationGaps(input.snapshot, input.strategies, input.simulations);
  if (gaps.length === 0) {
    return {
      objectiveId: input.objective.id,
      remainingBudgetUsdc: remainingBudget.toString(),
      gaps: [],
      evaluations: [],
      recommendedAcquisitions: [],
      acquiredEvidenceIds: [],
      x402ExecutionRefs: [],
      paymentSimulated: false,
      stoppedReason: "no_information_gaps_detected",
      reassessTriggered: false,
    };
  }

  const eligibleProviders = input.snapshot.evidence.evsiInputs.eligibleCandidateProviders;
  const providerMap = new Map(eligibleProviders.map((p) => [p.providerId, p]));
  const overlapClusters = input.snapshot.evidence.overlapClusters;
  const defaultStrategyOutcomes = deriveStrategyOutcomesFromPlans(
    input.objective,
    input.strategies,
    input.simulations
  );

  // Build candidate (gap, source) pairs; avoid duplicate candidate entries.
  const options: CandidateOption[] = [];
  const seenOptionKeys = new Set<string>();

  for (const gap of gaps) {
    const gapModel =
      input.providerSignalModels?.[gap.gapId] ?? input.providerSignalModels?.[gap.dimension];
    const providerOverrides = gap.candidateProviderIds
      .map((id) => input.providerSignalModels?.[id])
      .find((m) => m !== undefined);

    if (gap.resolvableFree) {
      const freeModel = input.providerSignalModels?.[`free:${gap.gapId}`] ?? gapModel ?? providerOverrides;
      const key = `${gap.gapId}::free`;
      if (!seenOptionKeys.has(key)) {
        seenOptionKeys.add(key);
        options.push({
          optionKey: key,
          gap,
          providerId: null,
          providerEns: null,
          priceUsdc: "0",
          isFreeSource: true,
          redundantWithActive: false,
          cluster: findOverlapCluster(overlapClusters, null, gap.dimension),
          modelOverride: freeModel,
        });
      }
    }

    for (const providerId of gap.candidateProviderIds) {
      const prov = providerMap.get(providerId);
      if (!prov) continue;
      const key = `${gap.gapId}::${providerId}`;
      if (seenOptionKeys.has(key)) continue;
      seenOptionKeys.add(key);
      options.push({
        optionKey: key,
        gap,
        providerId: prov.providerId,
        providerEns: prov.ensName,
        priceUsdc: prov.maxPriceUsdc,
        isFreeSource: false,
        redundantWithActive: prov.redundantWithActiveEvidence,
        cluster: findOverlapCluster(overlapClusters, prov.providerId, gap.dimension),
        modelOverride: input.providerSignalModels?.[prov.providerId] ?? gapModel,
      });
    }
  }

  // Also allow explicitly supplied provider models if a provider wasn't matched to any gap above.
  const matchedProviderIds = new Set(
    options.map((o) => o.providerId).filter((id): id is string => id !== null)
  );
  if (input.providerSignalModels) {
    for (const [modelKey, modelOverride] of Object.entries(input.providerSignalModels)) {
      const prov = providerMap.get(modelKey);
      if (!prov) continue;
      const explicitGap = modelOverride.gapId
        ? gaps.find((g) => g.gapId === modelOverride.gapId)
        : undefined;
      if (!explicitGap && matchedProviderIds.has(prov.providerId)) continue;
      const targetGap = explicitGap ?? gaps[0];
      const key = `${targetGap.gapId}::${prov.providerId}`;
      if (seenOptionKeys.has(key)) continue;
      seenOptionKeys.add(key);
      options.push({
        optionKey: key,
        gap: targetGap,
        providerId: prov.providerId,
        providerEns: prov.ensName,
        priceUsdc: prov.maxPriceUsdc,
        isFreeSource: false,
        redundantWithActive: prov.redundantWithActiveEvidence,
        cluster: findOverlapCluster(overlapClusters, prov.providerId, targetGap.dimension),
        modelOverride,
      });
    }
  }

  const coveredGapIds = new Set<string>();
  const coveredClusterKeys = new Set<string>(
    overlapClusters.filter((c) => c.redundantAcquisitionBlocked).map((c) => c.clusterKey)
  );
  const selectedOptionKeys = new Set<string>();
  const recommendedAcquisitions: EvsiAnalysisResult[] = [];
  const finalEvaluationsByOption = new Map<string, EvsiAnalysisResult>();

  const evaluateOption = (opt: CandidateOption): { result: EvsiAnalysisResult; delaySeconds: number } => {
    const override = opt.modelOverride;
    const acqCostStr = opt.isFreeSource
      ? "0"
      : override?.acquisitionCost ?? opt.priceUsdc;
    const acqCost = BigInt(parseExactBaseUnits(acqCostStr, "acquisitionCost", true));
    const delaySeconds = override?.estimatedDelaySeconds ?? 0;

    const clusterKey = override?.overlapClusterKey ?? opt.cluster?.clusterKey ?? null;
    const redundantOverlap =
      override?.redundantOverlap === true ||
      opt.redundantWithActive ||
      coveredGapIds.has(opt.gap.gapId) ||
      (clusterKey !== null && coveredClusterKeys.has(clusterKey));

    const withinBudget = acqCost <= remainingBudget;
    const withinDeadline =
      remainingDeadlineSlack === null
        ? true
        : remainingDeadlineSlack >= 0 &&
          delaySeconds <= remainingDeadlineSlack &&
          !(remainingDeadlineSlack === 0 && !opt.isFreeSource && delaySeconds === 0);

    const hasExplicitOutcomes =
      override?.strategyOutcomes !== undefined || override?.multiSignalOutcomes !== undefined;

    const result = computeBayesianEvsi({
      ...override,
      gapId: opt.gap.gapId,
      providerId: opt.providerId,
      providerEns: opt.providerEns,
      unit: override?.unit ?? "usdc_base_units",
      strategyOutcomes: hasExplicitOutcomes ? override?.strategyOutcomes : defaultStrategyOutcomes,
      acquisitionCost: acqCost.toString(),
      delayCost: override?.delayCost ?? "0",
      additionalCosts: override?.additionalCosts ?? "0",
      overlapClusterKey: clusterKey,
      isFreeSource: opt.isFreeSource,
      withinBudget,
      withinDeadline,
      redundantOverlap,
      affectsDecision: override?.affectsDecision ?? opt.gap.affectsStrategySelection,
      estimatedDelaySeconds: delaySeconds,
    });

    return { result, delaySeconds };
  };

  let stoppedReason = "completed";

  while (true) {
    const actionable: Array<{ opt: CandidateOption; result: EvsiAnalysisResult; delaySeconds: number }> = [];
    const roundNonActionable: Array<{ opt: CandidateOption; result: EvsiAnalysisResult }> = [];

    for (const opt of options) {
      if (selectedOptionKeys.has(opt.optionKey)) continue;
      const evaluated = evaluateOption(opt);
      finalEvaluationsByOption.set(opt.optionKey, evaluated.result);
      if (evaluated.result.decision === "use_free_source" || evaluated.result.decision === "acquire_x402") {
        actionable.push({ opt, ...evaluated });
      } else {
        roundNonActionable.push({ opt, result: evaluated.result });
      }
    }

    if (actionable.length === 0) {
      const decisions = new Set(roundNonActionable.map((x) => x.result.decision));
      if (decisions.has("skip_over_budget")) {
        stoppedReason = "budget_exhausted";
      } else if (decisions.has("skip_past_deadline")) {
        stoppedReason = "deadline_slack_exhausted";
      } else if (decisions.has("skip_negative_net_value")) {
        stoppedReason = "marginal_benefit_below_cost";
      } else if (decisions.has("skip_redundant_overlap")) {
        stoppedReason = "redundant_overlap_blocked";
      } else if (decisions.has("insufficient_data_skip")) {
        stoppedReason = "insufficient_probability_data";
      } else if (decisions.has("skip_no_decision_impact")) {
        stoppedReason = "no_decision_impact";
      } else if (recommendedAcquisitions.length > 0) {
        stoppedReason = "all_positive_value_acquisitions_selected";
      }
      break;
    }

    actionable.sort((a, b) => {
      const netA = BigInt(a.result.netInformationValue ?? "0");
      const netB = BigInt(b.result.netInformationValue ?? "0");
      if (netA !== netB) return netB > netA ? 1 : -1;
      if (a.result.decision !== b.result.decision) {
        return a.result.decision === "use_free_source" ? -1 : 1;
      }
      const costA = BigInt(a.result.acquisitionCost);
      const costB = BigInt(b.result.acquisitionCost);
      if (costA !== costB) return costA < costB ? -1 : 1;
      return a.opt.optionKey.localeCompare(b.opt.optionKey);
    });

    const chosen = actionable[0];
    selectedOptionKeys.add(chosen.opt.optionKey);
    recommendedAcquisitions.push(chosen.result);
    finalEvaluationsByOption.set(chosen.opt.optionKey, chosen.result);

    remainingBudget -= BigInt(chosen.result.acquisitionCost);
    if (remainingDeadlineSlack !== null) {
      remainingDeadlineSlack = Math.max(0, remainingDeadlineSlack - chosen.delaySeconds);
    }
    coveredGapIds.add(chosen.opt.gap.gapId);
    if (chosen.result.overlapClusterKey) {
      coveredClusterKeys.add(chosen.result.overlapClusterKey);
    }
    for (const cluster of overlapClusters) {
      if (chosen.opt.providerId && cluster.providerIds.includes(chosen.opt.providerId)) {
        coveredClusterKeys.add(cluster.clusterKey);
      }
    }
  }

  const evaluations = options
    .map((o) => finalEvaluationsByOption.get(o.optionKey))
    .filter((v): v is EvsiAnalysisResult => v !== undefined);

  return {
    objectiveId: input.objective.id,
    remainingBudgetUsdc: remainingBudget.toString(),
    gaps,
    evaluations,
    recommendedAcquisitions,
    acquiredEvidenceIds: [],
    x402ExecutionRefs: [],
    paymentSimulated: false,
    stoppedReason,
    reassessTriggered: false,
  };
}

// 4. Portfolio execution & evidence dependency registration --------------------------------------------------------

type Row = Record<string, unknown>;

function isValidUuid(value: string | null | undefined): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

/**
 * Executes recommended evidence acquisitions via real x402 payment flow (`probeAndChallengeX402`
 * and `executeApprovedX402Payment`) when configured + authorized, or injected `acquireFn`, or
 * explicit simulation fallback when `simulatePayments: true`. Registers downstream evidence
 * dependencies and sets `reassessTriggered` whenever new evidence is acquired.
 */
export async function executePortfolioAcquisitions(
  db: Database,
  userId: string,
  workspaceId: string,
  objective: ObjectiveRecord,
  portfolio: EvidencePortfolioPlan,
  deps?: {
    simulatePayments?: boolean;
    bestEffort?: boolean;
    signedPaymentHeaders?: Record<string, string>;
    acquireFn?: (evalItem: EvsiAnalysisResult) => Promise<{
      evidenceId: string;
      paymentRef?: string;
      simulated?: boolean;
    }>;
  }
): Promise<EvidencePortfolioPlan> {
  const validWorkspaceId = requireUuid(workspaceId, "workspace");
  const validObjectiveId = requireUuid(objective.id, "objective");

  const acquiredEvidenceIds = [...portfolio.acquiredEvidenceIds];
  const x402ExecutionRefs = [...portfolio.x402ExecutionRefs];
  let paymentSimulated = portfolio.paymentSimulated;
  let remainingBudgetUsdc = portfolio.remainingBudgetUsdc;
  let stoppedReason = portfolio.stoppedReason;

  const actionable = portfolio.recommendedAcquisitions.filter(
    (item) => item.decision === "acquire_x402" || item.decision === "use_free_source"
  );

  if (actionable.length === 0) {
    return {
      ...portfolio,
      acquiredEvidenceIds,
      x402ExecutionRefs,
      paymentSimulated,
      reassessTriggered: acquiredEvidenceIds.length > 0,
    };
  }

  let authRow: { id: string; maxAmountUsdc: BaseUnits } | null = null;
  const providerRowsById = new Map<string, { id: string; endpoint: string; authorized: boolean }>();

  if (!deps?.acquireFn) {
    const loaded = await transaction(db, userId, async (tx) => {
      await requireRole(tx, userId, validWorkspaceId, ALL_MEMBERS);
      const authRes = await tx.query<Row>(
        `select id, approved_operations, max_amount_usdc
         from authorizations
         where workspace_id = $1
           and objective_id = $2
           and revoked_at is null
           and expires_at > now()
         order by created_at desc`,
        [validWorkspaceId, validObjectiveId]
      );
      const matchedAuth = authRes.rows.find((r) => {
        const ops = Array.isArray(r.approved_operations) ? r.approved_operations.map(String) : [];
        return ops.includes("evidence-purchase");
      });

      const provRes = await tx.query<Row>(
        `select id, endpoint, authorization_status
         from evidence_providers
         where workspace_id = $1 and revoked_at is null`,
        [validWorkspaceId]
      );
      return {
        auth: matchedAuth
          ? { id: String(matchedAuth.id), maxAmountUsdc: String(matchedAuth.max_amount_usdc) }
          : null,
        providers: provRes.rows.map((r) => ({
          id: String(r.id),
          endpoint: String(r.endpoint ?? ""),
          authorized: String(r.authorization_status) === "authorized",
        })),
      };
    });
    authRow = loaded.auth;
    for (const p of loaded.providers) {
      providerRowsById.set(p.id, p);
    }
  }

  for (const item of actionable) {
    if (deps?.acquireFn) {
      const outcome = await deps.acquireFn(item);
      if (outcome.simulated) {
        paymentSimulated = true;
      }
      if (outcome.paymentRef) {
        x402ExecutionRefs.push(outcome.paymentRef);
      }
      acquiredEvidenceIds.push(outcome.evidenceId);
      if (!outcome.simulated && isValidUuid(outcome.evidenceId)) {
        await registerEvidenceDependency(db, userId, validWorkspaceId, {
          evidenceId: outcome.evidenceId,
          dependentType: "objective",
          dependentId: validObjectiveId,
        });
      }
      continue;
    }

    const prov = item.providerId ? providerRowsById.get(item.providerId) : undefined;
    const canExecuteRealFree =
      item.decision === "use_free_source" && Boolean(prov && prov.endpoint && isValidUuid(prov.id));
    const canExecuteRealPaid =
      item.decision === "acquire_x402" &&
      Boolean(prov && prov.endpoint && prov.authorized && isValidUuid(prov.id));

    if (canExecuteRealFree || canExecuteRealPaid) {
      try {
        const evsiExpectedValueUsdc =
          item.grossEvsi === null
            ? undefined
            : item.unit === "usd_cents"
              ? (BigInt(item.grossEvsi) * BigInt(10_000)).toString()
              : item.grossEvsi;
        const probe = await probeAndChallengeX402(db, userId, validWorkspaceId, {
          providerId: prov!.id,
          objectiveId: validObjectiveId,
          evsiExpectedValueUsdc,
        });
        remainingBudgetUsdc = probe.remainingBudgetUsdc;

        if (probe.status === "free_200" && probe.evidence) {
          acquiredEvidenceIds.push(probe.evidence.id);
          await registerEvidenceDependency(db, userId, validWorkspaceId, {
            evidenceId: probe.evidence.id,
            dependentType: "objective",
            dependentId: validObjectiveId,
          });
          continue;
        }

        if (probe.status === "awaiting_approval" && probe.payment) {
          const signedPaymentHeader = deps?.signedPaymentHeaders?.[prov!.id];
          if (authRow && signedPaymentHeader) {
            const settled = await executeApprovedX402Payment(
              db,
              userId,
              validWorkspaceId,
              probe.payment.id,
              { action: "approve_and_settle", signedPaymentHeader }
            );
            if (settled.payment.txHash || settled.payment.id) {
              x402ExecutionRefs.push(settled.payment.txHash ?? settled.payment.id);
            }
            if (settled.evidence) {
              acquiredEvidenceIds.push(settled.evidence.id);
              await registerEvidenceDependency(db, userId, validWorkspaceId, {
                evidenceId: settled.evidence.id,
                dependentType: "objective",
                dependentId: validObjectiveId,
              });
            }
          } else {
            x402ExecutionRefs.push(probe.payment.id);
            stoppedReason ??= "x402 payment challenge awaiting explicit approval and signature.";
          }
          continue;
        }
      } catch (err) {
        if (!deps?.simulatePayments && !deps?.bestEffort) {
          throw err;
        }
        if (deps?.bestEffort) {
          stoppedReason ??= err instanceof Error ? err.message : "Automated evidence probe paused safely.";
        }
      }
    }

    if (deps?.simulatePayments) {
      paymentSimulated = true;
      const suffix = item.providerId ?? item.gapId;
      acquiredEvidenceIds.push(`simulated-evidence:${suffix}`);
      if (item.decision === "acquire_x402") {
        x402ExecutionRefs.push(`simulated-x402:${suffix}`);
      }
    } else {
      stoppedReason = "awaiting_x402_authorization_or_infra";
    }
  }

  return {
    ...portfolio,
    remainingBudgetUsdc,
    acquiredEvidenceIds,
    x402ExecutionRefs,
    paymentSimulated,
    stoppedReason,
    reassessTriggered: acquiredEvidenceIds.length > 0,
  };
}
