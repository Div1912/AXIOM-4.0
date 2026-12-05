import "server-only";
import { parseExactBaseUnits } from "@/lib/server/contracts";
import { ALL_MEMBERS, StoreError, requireRole, requireUuid, transaction, type Database } from "@/lib/server/db";
import { calibrateAdaptiveWorldModel, getAdaptiveModelSnapshot } from "@/lib/server/world-adaptive";
import { exactAdd } from "@/lib/server/world-model-math";
import type { BaseUnits, ObjectiveRecord } from "@/types/finance";
import type {
  AdaptiveUpdateAttribution,
  CandidateStrategyPlan,
  DecisionRegretEvaluation,
  RegretComparisonEntry,
  StrategySimulationReport,
} from "@/types/intelligence";
import type {
  AdaptiveModelSnapshot,
  CalibratedEstimateRecord,
  ScenarioEvaluation,
  StressScenarioId,
} from "@/types/world-model";

const ZERO = BigInt(0);
const WEIGHT_SCALE = 1_000_000_000;
const PRIOR_SUM_TOLERANCE = 1e-6;

type PriorValidation =
  | { valid: true; scaledWeights: Map<StressScenarioId, bigint>; weightTotal: bigint }
  | { valid: false; reason: string | null };

interface DbCalibrationRow {
  id: string;
  cohortKey: string;
  metricKind: string;
  version: number;
  status: string;
  sampleSize: number;
  eligibleObservationIds: string[];
  quarantinedObservationIds: string[];
  pointEstimate: number | null;
  calibratedAtMs: number;
}

function validatePriorWeights(
  weights: Partial<Record<StressScenarioId, number>> | null | undefined,
  commonScenarioIds: StressScenarioId[]
): PriorValidation {
  if (weights === undefined || weights === null) {
    return {
      valid: false,
      reason:
        "No calibrated scenario prior weights provided; expectedLossUsdc and decisionTimeExpectedRegretUsdc withheld as null.",
    };
  }
  if (commonScenarioIds.length === 0) {
    return {
      valid: false,
      reason: "Cannot evaluate prior-weighted expected regret without common scenarios across eligible strategies.",
    };
  }

  const commonSet = new Set<StressScenarioId>(commonScenarioIds);
  let sumAll = 0;
  for (const [key, value] of Object.entries(weights)) {
    if (value === undefined) continue;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
      return {
        valid: false,
        reason: `Invalid calibrated prior weight for scenario "${key}"; expected regret withheld as null.`,
      };
    }
    if (!commonSet.has(key as StressScenarioId) && value > 0) {
      return {
        valid: false,
        reason: `Calibrated prior assigns positive weight to non-common scenario "${key}"; expected regret withheld as null.`,
      };
    }
    sumAll += value;
  }

  let sumCommon = 0;
  const scaledWeights = new Map<StressScenarioId, bigint>();
  let weightTotal = ZERO;

  for (const scenarioId of commonScenarioIds) {
    const w = weights[scenarioId];
    if (typeof w !== "number" || !Number.isFinite(w) || w < 0 || w > 1) {
      return {
        valid: false,
        reason: `Missing or invalid calibrated prior weight for common scenario "${scenarioId}"; expected regret withheld as null.`,
      };
    }
    sumCommon += w;
    const scaled = BigInt(Math.round(w * WEIGHT_SCALE));
    scaledWeights.set(scenarioId, scaled);
    weightTotal += scaled;
  }

  if (Math.abs(sumCommon - 1) > PRIOR_SUM_TOLERANCE || Math.abs(sumAll - 1) > PRIOR_SUM_TOLERANCE || weightTotal <= ZERO) {
    return {
      valid: false,
      reason: `Calibrated prior weights must sum to 1 across common scenarios (got ${sumCommon.toFixed(6)}); expected regret withheld as null.`,
    };
  }

  return { valid: true, scaledWeights, weightTotal };
}

function computeWeightedBigInt(
  valuesByScenario: Map<StressScenarioId, bigint>,
  commonScenarioIds: StressScenarioId[],
  scaledWeights: Map<StressScenarioId, bigint>,
  weightTotal: bigint
): BaseUnits {
  let weightedSum = ZERO;
  for (const scenarioId of commonScenarioIds) {
    const val = valuesByScenario.get(scenarioId) ?? ZERO;
    const w = scaledWeights.get(scenarioId) ?? ZERO;
    weightedSum += val * w;
  }
  return (weightedSum / weightTotal).toString();
}

function computeScenarioLoss(sc: ScenarioEvaluation): bigint | null {
  if (sc.conservativeCostUsdc === null || sc.conservativeCostUsdc === undefined) {
    return null;
  }
  const cost = parseExactBaseUnits(sc.conservativeCostUsdc, `conservativeCostUsdc(${sc.scenarioId})`, true);
  const shortfall = parseExactBaseUnits(sc.shortfallUnderScenario, `shortfallUnderScenario(${sc.scenarioId})`, true);
  return BigInt(exactAdd(cost, shortfall));
}

/**
 * Computes scenario-based minimax regret and optional prior-weighted expected regret
 * strictly across feasible, policy-authorized candidates and their common scenarios.
 */
export function evaluateDecisionRegret(input: {
  objective: ObjectiveRecord;
  chosenStrategyId: string | null;
  strategies: CandidateStrategyPlan[];
  simulations: StrategySimulationReport[];
  authorizationStatusByStrategy?: Record<string, boolean>;
  realizedExecution?: { outcomeUsdc: BaseUnits | null; status: "settled" | "failed" | "unexecuted" };
  calibratedPriorWeights?: Partial<Record<StressScenarioId, number>> | null;
  dataStatus?: "empirical" | "insufficient_data" | "synthetic_demo";
}): DecisionRegretEvaluation {
  const limitations: string[] = [];

  const eligibleStrategies: CandidateStrategyPlan[] = [];
  const excludedStrategyIds: string[] = [];
  const seenStrategies = new Set<string>();

  for (const strategy of input.strategies) {
    if (seenStrategies.has(strategy.strategyId)) continue;
    seenStrategies.add(strategy.strategyId);
    const authorized = input.authorizationStatusByStrategy?.[strategy.strategyId] ?? true;
    if (strategy.feasible && authorized) {
      eligibleStrategies.push(strategy);
    } else {
      excludedStrategyIds.push(strategy.strategyId);
    }
  }

  if (excludedStrategyIds.length > 0) {
    limitations.push(
      `Excluded ${excludedStrategyIds.length} infeasible or policy-unauthorized candidate strategy(ies) (${excludedStrategyIds.join(", ")}) from counterfactual regret comparison.`
    );
  }

  const simByStrategy = new Map<string, StrategySimulationReport>();
  for (const sim of input.simulations) {
    if (!simByStrategy.has(sim.strategyId)) {
      simByStrategy.set(sim.strategyId, sim);
    }
  }

  const missingSimIds = eligibleStrategies
    .filter((s) => !simByStrategy.has(s.strategyId))
    .map((s) => s.strategyId);
  if (missingSimIds.length > 0) {
    limitations.push(
      `Eligible strategy candidate(s) missing simulation report (${missingSimIds.join(", ")}); common scenario intersection withheld.`
    );
  }

  const scenarioMaps = new Map<string, Map<StressScenarioId, ScenarioEvaluation>>();
  let commonScenarioIds: StressScenarioId[] = [];

  if (eligibleStrategies.length > 0 && missingSimIds.length === 0) {
    for (const s of eligibleStrategies) {
      const sim = simByStrategy.get(s.strategyId)!;
      const map = new Map<StressScenarioId, ScenarioEvaluation>();
      for (const sc of sim.scenarios) {
        if (!map.has(sc.scenarioId)) {
          map.set(sc.scenarioId, sc);
        }
      }
      scenarioMaps.set(s.strategyId, map);
    }

    const firstMap = scenarioMaps.get(eligibleStrategies[0].strategyId)!;
    commonScenarioIds = Array.from(firstMap.keys()).filter((scenarioId) =>
      eligibleStrategies.every((s) => scenarioMaps.get(s.strategyId)!.has(scenarioId))
    );

    const droppedNonCommon = eligibleStrategies.some(
      (s) => scenarioMaps.get(s.strategyId)!.size > commonScenarioIds.length
    );
    if (droppedNonCommon) {
      limitations.push(
        `Evaluated regret strictly across ${commonScenarioIds.length} common scenario(s) shared by all ${eligibleStrategies.length} eligible strategies.`
      );
    }
    if (commonScenarioIds.length === 0) {
      limitations.push("No common stress scenarios evaluated across all eligible strategies; counterfactual metrics withheld.");
    }
  } else if (eligibleStrategies.length === 0) {
    limitations.push("No feasible, policy-authorized strategies available for counterfactual regret evaluation.");
  }

  const lossesByStrategy = new Map<string, Map<StressScenarioId, bigint | null>>();
  for (const s of eligibleStrategies) {
    const map = new Map<StressScenarioId, bigint | null>();
    const sScenarios = scenarioMaps.get(s.strategyId);
    for (const scenarioId of commonScenarioIds) {
      const sc = sScenarios?.get(scenarioId);
      const loss = sc ? computeScenarioLoss(sc) : null;
      if (loss === null) {
        limitations.push(
          `Scenario "${scenarioId}" lacked conservativeCostUsdc for strategy "${s.strategyId}"; scenario minimax regret withheld as null.`
        );
      }
      map.set(scenarioId, loss);
    }
    lossesByStrategy.set(s.strategyId, map);
  }

  const bestLossByScenario = new Map<StressScenarioId, bigint | null>();
  for (const scenarioId of commonScenarioIds) {
    let best: bigint | null = null;
    let missing = false;
    for (const s of eligibleStrategies) {
      const loss = lossesByStrategy.get(s.strategyId)?.get(scenarioId) ?? null;
      if (loss === null) {
        missing = true;
        break;
      }
      if (best === null || loss < best) {
        best = loss;
      }
    }
    bestLossByScenario.set(scenarioId, missing ? null : best);
  }

  const allCommonPriced =
    commonScenarioIds.length > 0 && commonScenarioIds.every((id) => bestLossByScenario.get(id) !== null);

  const priorValidation = validatePriorWeights(input.calibratedPriorWeights, commonScenarioIds);
  if (!priorValidation.valid && priorValidation.reason && commonScenarioIds.length > 0) {
    limitations.push(priorValidation.reason);
  }

  const entries: RegretComparisonEntry[] = eligibleStrategies.map((strategy) => {
    if (commonScenarioIds.length === 0) {
      return {
        strategyId: strategy.strategyId,
        label: strategy.label,
        feasibleInCommonScenarios: false,
        expectedLossUsdc: null,
        worstCaseOutcomeUsdc: null,
        scenarioMinimaxRegretUsdc: null,
        decisionTimeExpectedRegretUsdc: null,
        hindsightCounterfactualUsdc: null,
        isCounterfactualEstimate: true,
      };
    }

    const sScenarios = scenarioMaps.get(strategy.strategyId)!;
    const sLosses = lossesByStrategy.get(strategy.strategyId)!;

    const feasibleInCommonScenarios = commonScenarioIds.every((scenarioId) => {
      const sc = sScenarios.get(scenarioId)!;
      return sc.feasibleUnderScenario && !sc.violatesDeadline;
    });

    const ownAllPriced = commonScenarioIds.every((scenarioId) => sLosses.get(scenarioId) !== null);
    let worstCaseOutcomeUsdc: BaseUnits | null = null;
    let expectedLossUsdc: BaseUnits | null = null;

    if (ownAllPriced) {
      const ownLosses = new Map<StressScenarioId, bigint>();
      let worst = ZERO;
      for (const scenarioId of commonScenarioIds) {
        const loss = sLosses.get(scenarioId)!;
        ownLosses.set(scenarioId, loss);
        if (loss > worst) worst = loss;
      }
      worstCaseOutcomeUsdc = worst.toString();

      if (priorValidation.valid) {
        expectedLossUsdc = computeWeightedBigInt(
          ownLosses,
          commonScenarioIds,
          priorValidation.scaledWeights,
          priorValidation.weightTotal
        );
      }
    }

    let scenarioMinimaxRegretUsdc: BaseUnits | null = null;
    let decisionTimeExpectedRegretUsdc: BaseUnits | null = null;

    if (allCommonPriced) {
      const regrets = new Map<StressScenarioId, bigint>();
      let minimax = ZERO;
      for (const scenarioId of commonScenarioIds) {
        const loss = sLosses.get(scenarioId)!;
        const best = bestLossByScenario.get(scenarioId)!;
        const regret = loss - best;
        regrets.set(scenarioId, regret);
        if (regret > minimax) minimax = regret;
      }
      scenarioMinimaxRegretUsdc = minimax.toString();

      if (priorValidation.valid) {
        decisionTimeExpectedRegretUsdc = computeWeightedBigInt(
          regrets,
          commonScenarioIds,
          priorValidation.scaledWeights,
          priorValidation.weightTotal
        );
      }
    }

    const hindsightCounterfactualUsdc = expectedLossUsdc ?? worstCaseOutcomeUsdc;

    return {
      strategyId: strategy.strategyId,
      label: strategy.label,
      feasibleInCommonScenarios,
      expectedLossUsdc,
      worstCaseOutcomeUsdc,
      scenarioMinimaxRegretUsdc,
      decisionTimeExpectedRegretUsdc,
      hindsightCounterfactualUsdc,
      isCounterfactualEstimate: true,
    };
  });

  let chosenMinimaxRegretUsdc: BaseUnits | null = null;
  if (input.chosenStrategyId !== null) {
    const chosenEntry = entries.find((e) => e.strategyId === input.chosenStrategyId);
    if (chosenEntry) {
      chosenMinimaxRegretUsdc = chosenEntry.scenarioMinimaxRegretUsdc;
    } else {
      limitations.push(
        `Chosen strategy "${input.chosenStrategyId}" was not among eligible candidates and has no valid minimax regret.`
      );
    }
  }

  const realizedStatus: DecisionRegretEvaluation["realizedStatus"] = input.realizedExecution?.status ?? "unexecuted";
  let realizedOutcomeUsdc: BaseUnits | null = null;

  if (realizedStatus === "settled" || realizedStatus === "failed") {
    const rawOutcome = input.realizedExecution?.outcomeUsdc;
    if (rawOutcome !== null && rawOutcome !== undefined) {
      realizedOutcomeUsdc = parseExactBaseUnits(rawOutcome, "realizedExecution.outcomeUsdc", true);
    } else {
      limitations.push(
        `Execution status is "${realizedStatus}" without a verified outcomeUsdc; realizedOutcomeUsdc retained as null.`
      );
    }
  } else if (
    input.realizedExecution?.outcomeUsdc !== null &&
    input.realizedExecution?.outcomeUsdc !== undefined
  ) {
    limitations.push(
      'Execution status is "unexecuted"; realizedOutcomeUsdc forced to null to preserve observed vs counterfactual separation.'
    );
  }

  const allSimsEmpirical =
    eligibleStrategies.length > 0 &&
    missingSimIds.length === 0 &&
    eligibleStrategies.every((s) => simByStrategy.get(s.strategyId)?.empiricalMode === "empirical");

  let dataStatus: DecisionRegretEvaluation["dataStatus"];
  if (!allCommonPriced) {
    dataStatus = "insufficient_data";
  } else if (input.dataStatus !== undefined) {
    dataStatus = input.dataStatus;
  } else {
    dataStatus = allSimsEmpirical ? "empirical" : "insufficient_data";
  }

  if (dataStatus === "empirical" && !allSimsEmpirical) {
    limitations.push("One or more eligible simulations used conservative_scenario_fallback instead of empirical distributions.");
  }

  return {
    objectiveId: input.objective.id,
    chosenStrategyId: input.chosenStrategyId,
    commonScenarioIds,
    realizedOutcomeUsdc,
    realizedStatus,
    chosenMinimaxRegretUsdc,
    entries,
    adaptiveUpdates: [],
    dataStatus,
    limitations: Array.from(new Set(limitations)),
  };
}

function parseUuidArray(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw === "string" && raw.startsWith("{") && raw.endsWith("}")) {
    const inner = raw.slice(1, -1).trim();
    return inner
      ? inner
          .split(",")
          .map((s) => s.replace(/^"|"$/g, "").trim())
          .filter(Boolean)
      : [];
  }
  return [];
}

function parseDbCalibrationRow(row: Record<string, unknown>): DbCalibrationRow {
  const params =
    row.parameters !== null && typeof row.parameters === "object" && !Array.isArray(row.parameters)
      ? (row.parameters as Record<string, unknown>)
      : {};
  const rawPoint = params.pointEstimate;
  const pointEstimate = typeof rawPoint === "number" && Number.isFinite(rawPoint) ? rawPoint : null;
  const calibratedAtMs =
    row.calibrated_at instanceof Date ? row.calibrated_at.getTime() : Date.parse(String(row.calibrated_at));

  return {
    id: String(row.id),
    cohortKey: String(row.cohort_key),
    metricKind: String(row.metric_kind),
    version: Number(row.version),
    status: String(row.status),
    sampleSize: Number(row.sample_size),
    eligibleObservationIds: parseUuidArray(row.eligible_observation_ids),
    quarantinedObservationIds: parseUuidArray(row.quarantined_observation_ids),
    pointEstimate,
    calibratedAtMs: Number.isFinite(calibratedAtMs) ? calibratedAtMs : 0,
  };
}

function formatPointEstimate(val: number | null): string {
  if (val === null) return "null";
  return Number.isInteger(val) ? String(val) : Number(val.toFixed(6)).toString();
}

function computeCausingObservationIds(
  beforeRow: DbCalibrationRow | null,
  afterRow: DbCalibrationRow | null
): string[] {
  if (!afterRow) return [];
  if (!beforeRow) return [...afterRow.eligibleObservationIds];

  const beforeSet = new Set(beforeRow.eligibleObservationIds);
  const added = afterRow.eligibleObservationIds.filter((id) => !beforeSet.has(id));
  if (added.length > 0) return added;

  const beforeQuarantinedSet = new Set(beforeRow.quarantinedObservationIds);
  const newlyQuarantined = afterRow.quarantinedObservationIds.filter((id) => !beforeQuarantinedSet.has(id));
  if (newlyQuarantined.length > 0) return newlyQuarantined;

  return [...afterRow.eligibleObservationIds];
}

/**
 * Captures pre-calibration baseline (unless supplied), executes adaptive calibration,
 * and attributes version bumps, metric deltas, and exact causing observation IDs per cohort metric.
 */
export async function runAdaptiveUpdateWithAttribution(
  db: Database,
  userId: string,
  workspaceId: string,
  beforeSnapshot?: AdaptiveModelSnapshot | null,
  options?: { minRequiredSamples?: number; nowIso?: string }
): Promise<{ afterSnapshot: AdaptiveModelSnapshot; updates: AdaptiveUpdateAttribution[] }> {
  const validWorkspaceId = requireUuid(workspaceId, "workspace");
  if (beforeSnapshot && beforeSnapshot.workspaceId !== validWorkspaceId) {
    throw new StoreError("invalid", "beforeSnapshot workspaceId does not match target workspaceId.");
  }

  const baseline =
    beforeSnapshot ??
    (await getAdaptiveModelSnapshot(
      db,
      userId,
      validWorkspaceId,
      options?.nowIso ? { nowIso: options.nowIso } : undefined
    ));

  const calOptions: { minRequiredSamples?: number; nowIso?: string } = {};
  if (options?.minRequiredSamples !== undefined) {
    calOptions.minRequiredSamples = options.minRequiredSamples;
  }
  if (options?.nowIso !== undefined) {
    calOptions.nowIso = options.nowIso;
  }

  const rawAfterSnapshot = await calibrateAdaptiveWorldModel(db, userId, validWorkspaceId, calOptions);

  const dbRows = await transaction(db, userId, async (tx) => {
    const { environment } = await requireRole(tx, userId, validWorkspaceId, ALL_MEMBERS);
    const res = await tx.query<Record<string, unknown>>(
      `select id, cohort_key, metric_kind, version, status, sample_size,
              eligible_observation_ids, quarantined_observation_ids, parameters, calibrated_at
       from world_model_calibrations
       where workspace_id = $1 and environment = $2
       order by cohort_key asc, metric_kind asc, version asc`,
      [validWorkspaceId, environment]
    );
    return res.rows.map(parseDbCalibrationRow);
  });

  const rowById = new Map<string, DbCalibrationRow>();
  const rowsByGroup = new Map<string, DbCalibrationRow[]>();
  for (const row of dbRows) {
    rowById.set(row.id, row);
    const gk = `${row.cohortKey}::${row.metricKind}`;
    const list = rowsByGroup.get(gk) ?? [];
    list.push(row);
    rowsByGroup.set(gk, list);
  }

  const beforeByGroup = new Map<string, CalibratedEstimateRecord>();
  for (const cal of baseline.activeCalibrations) {
    beforeByGroup.set(`${cal.cohortKey}::${cal.metricKind}`, cal);
  }

  const evaluatedAtMs = Date.parse(rawAfterSnapshot.evaluatedAt);
  const updates: AdaptiveUpdateAttribution[] = [];

  for (const afterCal of rawAfterSnapshot.activeCalibrations) {
    const gk = `${afterCal.cohortKey}::${afterCal.metricKind}`;
    const beforeCal = beforeByGroup.get(gk) ?? null;
    const beforeRow = beforeCal?.calibrationId ? rowById.get(beforeCal.calibrationId) ?? null : null;
    const afterRow = afterCal.calibrationId ? rowById.get(afterCal.calibrationId) ?? null : null;

    const changed =
      !beforeCal ||
      afterCal.version !== beforeCal.version ||
      afterCal.calibrationId !== beforeCal.calibrationId ||
      afterCal.status !== beforeCal.status ||
      afterCal.sampleSize !== beforeCal.sampleSize ||
      afterCal.pointEstimate !== beforeCal.pointEstimate;

    if (changed) {
      const prevStatus = beforeCal ? beforeCal.status : "none";
      const prevSamples = beforeCal ? beforeCal.sampleSize : 0;
      const prevPoint = formatPointEstimate(beforeCal?.pointEstimate ?? null);
      const nextPoint = formatPointEstimate(afterCal.pointEstimate);
      const insufficientTag =
        afterCal.status === "insufficient_data"
          ? `; dataStatus=insufficient_data (${afterCal.sampleSize} < ${afterCal.minRequiredSamples} required)`
          : "";

      updates.push({
        cohortKey: afterCal.cohortKey,
        metricKind: afterCal.metricKind,
        previousVersion: beforeCal ? beforeCal.version : null,
        newVersion: afterCal.version,
        status: afterCal.status,
        deltaSummary: `status ${prevStatus} -> ${afterCal.status}; pointEstimate ${prevPoint} -> ${nextPoint}; samples ${prevSamples} -> ${afterCal.sampleSize}${insufficientTag}`,
        causingObservationIds: computeCausingObservationIds(beforeRow, afterRow),
      });
      continue;
    }

    const groupRows = rowsByGroup.get(gk) ?? [];
    const rejectedInRun = [...groupRows]
      .reverse()
      .find(
        (r) =>
          r.status === "rejected_degraded" &&
          r.version > afterCal.version &&
          r.calibratedAtMs === evaluatedAtMs
      );
    if (rejectedInRun) {
      const prevPoint = formatPointEstimate(afterCal.pointEstimate);
      const rejectedPoint = formatPointEstimate(rejectedInRun.pointEstimate);
      updates.push({
        cohortKey: afterCal.cohortKey,
        metricKind: afterCal.metricKind,
        previousVersion: afterCal.version,
        newVersion: rejectedInRun.version,
        status: "rejected_degraded",
        deltaSummary: `status ${afterCal.status} -> rejected_degraded (active v${afterCal.version} preserved); pointEstimate ${prevPoint} -> ${rejectedPoint} (rejected); samples ${afterCal.sampleSize} -> ${rejectedInRun.sampleSize}`,
        causingObservationIds: computeCausingObservationIds(beforeRow ?? afterRow, rejectedInRun),
      });
    }
  }

  const limitations = [...rawAfterSnapshot.limitations];
  const hasActiveCalibration = rawAfterSnapshot.activeCalibrations.some((c) => c.status === "active");
  if (!hasActiveCalibration) {
    const insufficientNotice =
      "dataStatus=insufficient_data: verified observations are below minimum required sample threshold; live parameter learning withheld.";
    if (!limitations.some((l) => l.includes("dataStatus=insufficient_data"))) {
      limitations.push(insufficientNotice);
    }
  }

  return {
    afterSnapshot: {
      ...rawAfterSnapshot,
      limitations: Array.from(new Set(limitations)),
    },
    updates,
  };
}
