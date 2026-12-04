import { buildIntelligenceWorkspaceModel } from "@/lib/intelligence-workspace";
import {
  buildStrategyLabModel,
  type StrategyCandidate,
  type StrategyCategory,
} from "@/lib/strategy-lab";
import type { StoredFinancialObjective } from "@/lib/objectives";
import {
  formatMicroUsd,
  formatObjectiveAmount,
  type FinancialObjective,
} from "@/lib/treasury-overview";
import type {
  ConnectedWallet,
  HederaAccountInspection,
  TreasuryWorkspace,
  UnichainAccountInspection,
} from "@/types/onboarding";

const ZERO = BigInt(0);
const TEN_THOUSAND = BigInt(10_000);
const ONE_HUNDRED = BigInt(100);

export type StressScenarioPreset =
  | "baseline"
  | "reduced_liquidity"
  | "bridge_delay"
  | "high_execution_cost"
  | "revoked_evidence"
  | "partial_failure"
  | "custom";

export type TwinConditionStatus = "Passed" | "Failed" | "Pending" | "Unknown";

export interface StressConditions {
  preset: StressScenarioPreset;
  crossChainDelaySec: number;
  swapSlippageBps: number;
  liquidityReductionPct: number;
  executionCostIncreasePct: number;
  localFundingAvailable: boolean;
  evidenceValid: boolean;
  partialExecutionFailure: boolean;
}

export const SCENARIO_PRESETS: Array<{
  id: StressScenarioPreset;
  label: string;
}> = [
  { id: "baseline", label: "Baseline" },
  { id: "reduced_liquidity", label: "Reduced Liquidity" },
  { id: "bridge_delay", label: "Bridge Delay" },
  { id: "high_execution_cost", label: "High Execution Cost" },
  { id: "revoked_evidence", label: "Revoked Evidence" },
  { id: "partial_failure", label: "Partial Failure" },
  { id: "custom", label: "Custom" },
];

export function getScenarioPresetConditions(
  preset: Exclude<StressScenarioPreset, "custom">
): StressConditions {
  switch (preset) {
    case "reduced_liquidity":
      return {
        preset,
        crossChainDelaySec: 45,
        swapSlippageBps: 140,
        liquidityReductionPct: 35,
        executionCostIncreasePct: 30,
        localFundingAvailable: true,
        evidenceValid: true,
        partialExecutionFailure: false,
      };
    case "bridge_delay":
      return {
        preset,
        crossChainDelaySec: 14400,
        swapSlippageBps: 25,
        liquidityReductionPct: 0,
        executionCostIncreasePct: 15,
        localFundingAvailable: true,
        evidenceValid: true,
        partialExecutionFailure: false,
      };
    case "high_execution_cost":
      return {
        preset,
        crossChainDelaySec: 60,
        swapSlippageBps: 180,
        liquidityReductionPct: 10,
        executionCostIncreasePct: 280,
        localFundingAvailable: true,
        evidenceValid: true,
        partialExecutionFailure: false,
      };
    case "revoked_evidence":
      return {
        preset,
        crossChainDelaySec: 0,
        swapSlippageBps: 0,
        liquidityReductionPct: 0,
        executionCostIncreasePct: 0,
        localFundingAvailable: true,
        evidenceValid: false,
        partialExecutionFailure: false,
      };
    case "partial_failure":
      return {
        preset,
        crossChainDelaySec: 180,
        swapSlippageBps: 75,
        liquidityReductionPct: 20,
        executionCostIncreasePct: 50,
        localFundingAvailable: true,
        evidenceValid: true,
        partialExecutionFailure: true,
      };
    case "baseline":
    default:
      return {
        preset: "baseline",
        crossChainDelaySec: 0,
        swapSlippageBps: 0,
        liquidityReductionPct: 0,
        executionCostIncreasePct: 0,
        localFundingAvailable: true,
        evidenceValid: true,
        partialExecutionFailure: false,
      };
  }
}

export interface ThresholdAnalysis {
  criticalFailureCondition: string;
  maxTolerableDelayLabel: string;
  maxTolerableLossLabel: string;
  minRequiredLiquidityLabel: string;
  budgetBreachThresholdLabel: string;
  evidenceInvalidationCondition: string;
  modelBasisLabel: string;
}

export interface RecoveryAlternative {
  id: string;
  title: string;
  alternativeAllocation: string;
  additionalBufferLabel: string;
  replacementRoute: string;
  remainingDeadlineLabel: string;
  remainingGapLabel: string;
  requiredAuthorization: string;
  status: "Pending" | "Simulated";
}

export interface DigitalTwinStrategyEvaluation {
  candidate: StrategyCandidate;
  baselineSettlementLabel: string;
  baselineCostLabel: string;
  baselineDeliveryLabel: string;
  modeledSettlementMicro: bigint;
  modeledSettlementLabel: string;
  modeledShortfallMicro: bigint;
  modeledShortfallLabel: string;
  settlementProgressPct: number;
  modeledCostMicro: number;
  modeledCostLabel: string;
  modeledDeliverySec: number;
  modeledDeliveryLabel: string;
  deadlineCompliance: TwinConditionStatus;
  policyCompliance: TwinConditionStatus;
  overallFeasibility: TwinConditionStatus;
  failureCondition: string;
  thresholdAnalysis: ThresholdAnalysis;
  recoveryAlternatives: RecoveryAlternative[];
}

export interface DigitalTwinModel {
  isDemo: boolean;
  engineAvailable: boolean;
  objectives: FinancialObjective[];
  selectedObjective: FinancialObjective | null;
  candidates: StrategyCandidate[];
  selectedCandidate: StrategyCandidate | null;
  eligibleHederaMicro: bigint | null;
  remainingGapMicro: bigint | null;
  deadlineBudgetSec: number | null;
  evaluations: DigitalTwinStrategyEvaluation[];
  selectedEvaluation: DigitalTwinStrategyEvaluation | null;
  assumptions: string[];
  limitations: string[];
  evidenceRefs: string[];
  applicableControls: {
    crossChainDelay: boolean;
    swapSlippage: boolean;
    liquidityReduction: boolean;
    executionCostIncrease: boolean;
    localFundingToggle: boolean;
    evidenceToggle: boolean;
    partialFailureToggle: boolean;
  };
}

function getApplicableControls(candidate: StrategyCandidate | null) {
  if (!candidate) {
    return {
      crossChainDelay: false,
      swapSlippage: false,
      liquidityReduction: false,
      executionCostIncrease: false,
      localFundingToggle: false,
      evidenceToggle: false,
      partialFailureToggle: false,
    };
  }
  const hasCrossChain =
    candidate.category === "cross_chain" || candidate.category === "mixed";
  const hasLocalLeg =
    candidate.category === "hedera_local" || candidate.category === "mixed";
  return {
    crossChainDelay: hasCrossChain,
    swapSlippage: true,
    liquidityReduction: true,
    executionCostIncrease: true,
    localFundingToggle: hasLocalLeg,
    evidenceToggle: true,
    partialFailureToggle: candidate.operations.length > 1,
  };
}

function parseDeadlineBudgetSec(
  deadlineIso: string,
  referenceNowMs?: number,
  fallbackStartIso?: string
): number | null {
  const rel = /^T\+(\d+(?:\.\d+)?)([mh])/i.exec(deadlineIso.trim());
  if (rel) {
    const val = Number.parseFloat(rel[1]);
    if (!Number.isFinite(val)) return null;
    return rel[2].toLowerCase() === "h"
      ? Math.round(val * 3600)
      : Math.round(val * 60);
  }
  const deadlineMs = Date.parse(deadlineIso);
  if (!Number.isFinite(deadlineMs)) return null;
  const anchorMs =
    referenceNowMs ??
    (fallbackStartIso && Number.isFinite(Date.parse(fallbackStartIso))
      ? Date.parse(fallbackStartIso)
      : undefined);
  if (anchorMs === undefined) return null;
  return Math.max(0, Math.round((deadlineMs - anchorMs) / 1000));
}

function formatDurationSec(sec: number): string {
  if (sec <= 0) return "0s";
  if (sec < 120) return `${sec}s`;
  const mins = Math.round(sec / 60);
  if (mins < 120) return `~${mins}m (${sec}s)`;
  const hrs = (sec / 3600).toFixed(1);
  return `~${hrs}h (${sec}s)`;
}

function evaluateCandidateUnderStress(params: {
  candidate: StrategyCandidate;
  objective: FinancialObjective;
  workspace: TreasuryWorkspace;
  conditions: StressConditions;
  deadlineBudgetSec: number | null;
  eligibleHederaMicro: bigint;
}): DigitalTwinStrategyEvaluation {
  const {
    candidate,
    objective,
    workspace,
    conditions,
    deadlineBudgetSec,
    eligibleHederaMicro,
  } = params;

  const execCapUsdc =
    objective.stored?.constraints.maxExecutionCostUsdc ??
    Math.min(workspace.policy.maxPerOperationUsdc, 2.5);
  const maxSlippageBps =
    objective.stored?.constraints.maxSlippageBps ?? 75;
  const execCapMicro = Math.round(execCapUsdc * 1_000_000);

  const policyBlocked = candidate.feasibility === "Blocked";
  const targetMicro = objective.amountMicro;
  const gapMicro =
    targetMicro > eligibleHederaMicro ? targetMicro - eligibleHederaMicro : ZERO;

  // Baseline figures preserved for side-by-side comparison
  const baseDeliverySec = candidate.estimatedDeliverySec;
  const baseCostMicro = candidate.costs.estimatedCostMicro;

  const hasCrossChainLeg =
    candidate.category === "cross_chain" || candidate.category === "mixed";
  const usesLocalLeg =
    candidate.category === "hedera_local" || candidate.category === "mixed";

  // Modeled delivery latency (cross-chain delay applies only to cross-chain / mixed paths)
  const appliedDelaySec = hasCrossChainLeg ? conditions.crossChainDelaySec : 0;
  const modeledDeliverySec = baseDeliverySec + appliedDelaySec;

  // Modeled execution cost & swap slippage loss using deterministic demo multipliers
  const slippageCostMicro = Math.round(
    (Number(gapMicro) * conditions.swapSlippageBps) / 10_000
  );
  const inflatedBaseMicro = policyBlocked
    ? baseCostMicro
    : Math.round(baseCostMicro * (1 + conditions.executionCostIncreasePct / 100));
  const modeledCostMicro = inflatedBaseMicro + slippageCostMicro;

  // Modeled destination settlement on Hedera under liquidity / local / partial failure shocks
  let modeledGapFillMicro = gapMicro;
  const liquidityPctRemaining = Math.max(0, 100 - conditions.liquidityReductionPct);

  if (policyBlocked) {
    modeledGapFillMicro = ZERO;
  } else if (usesLocalLeg && !conditions.localFundingAvailable) {
    // Mixed falls back to 60% external leg; pure Hedera-local fills 0% of new swap
    modeledGapFillMicro =
      candidate.category === "mixed"
        ? (gapMicro * BigInt(60)) / ONE_HUNDRED
        : ZERO;
  } else {
    modeledGapFillMicro =
      (gapMicro * BigInt(liquidityPctRemaining)) / ONE_HUNDRED;
  }

  // Subtract modeled slippage loss in base units
  const slippageLossMicro =
    (modeledGapFillMicro * BigInt(conditions.swapSlippageBps)) / TEN_THOUSAND;
  modeledGapFillMicro =
    modeledGapFillMicro > slippageLossMicro
      ? modeledGapFillMicro - slippageLossMicro
      : ZERO;

  if (!policyBlocked && conditions.partialExecutionFailure) {
    if (candidate.category === "mixed") {
      // 40% Hedera local succeeds while 60% cross-chain stalls before deadline
      modeledGapFillMicro = (modeledGapFillMicro * BigInt(40)) / ONE_HUNDRED;
    } else if (candidate.category === "cross_chain") {
      modeledGapFillMicro = ZERO;
    } else {
      // Single-chain revert leaves only existing eligible liquidity
      modeledGapFillMicro = ZERO;
    }
  }

  const modeledSettlementMicro =
    policyBlocked
      ? eligibleHederaMicro
      : eligibleHederaMicro + modeledGapFillMicro > targetMicro
        ? targetMicro
        : eligibleHederaMicro + modeledGapFillMicro;

  const modeledShortfallMicro =
    targetMicro > modeledSettlementMicro
      ? targetMicro - modeledSettlementMicro
      : ZERO;

  const progressPct =
    targetMicro > ZERO
      ? Math.min(
          100,
          Number((modeledSettlementMicro * ONE_HUNDRED) / targetMicro)
        )
      : 0;

  // Determine deadline compliance
  let deadlineCompliance: TwinConditionStatus = "Unknown";
  if (policyBlocked) {
    deadlineCompliance = "Failed";
  } else if (conditions.partialExecutionFailure && candidate.category !== "hedera_local") {
    deadlineCompliance = "Failed";
  } else if (deadlineBudgetSec !== null) {
    if (deadlineBudgetSec <= 0) {
      deadlineCompliance = "Failed";
    } else {
      deadlineCompliance =
        modeledDeliverySec <= deadlineBudgetSec ? "Passed" : "Failed";
    }
  }

  // Determine policy compliance (cost cap, slippage cap, cross-chain rule, fresh evidence)
  let policyCompliance: TwinConditionStatus = "Unknown";
  if (policyBlocked) {
    policyCompliance = "Failed";
  } else if (!conditions.evidenceValid) {
    policyCompliance = "Failed";
  } else if (modeledCostMicro > execCapMicro) {
    policyCompliance = "Failed";
  } else if (conditions.swapSlippageBps > maxSlippageBps) {
    policyCompliance = "Failed";
  } else if (conditions.executionCostIncreasePct === 0 && candidate.feasibility === "Unknown") {
    policyCompliance = "Unknown";
  } else {
    policyCompliance = "Passed";
  }

  // Collect primary failure condition & overall feasibility (never mark Unknown as Passed)
  const failures: string[] = [];
  if (policyBlocked) {
    failures.push("Cross-chain policy disabled for objective/workspace");
  }
  if (!conditions.evidenceValid) {
    failures.push("Quote / route evidence expired or revoked");
  }
  if (usesLocalLeg && !conditions.localFundingAvailable) {
    failures.push("Local Hedera funding leg disabled/unavailable");
  }
  if (conditions.partialExecutionFailure) {
    failures.push(
      candidate.category === "mixed"
        ? "External cross-chain leg stalled after local 40% execution"
        : "Execution stalled / reverted prior to destination credit"
    );
  }
  if (modeledShortfallMicro > ZERO) {
    failures.push(
      `Destination settlement shortfall of ${formatObjectiveAmount({
        amountMicro: modeledShortfallMicro,
        asset: objective.asset,
      })}`
    );
  }
  if (modeledCostMicro > execCapMicro && !policyBlocked) {
    failures.push(
      `Execution cost (${formatObjectiveAmount({
        amountMicro: BigInt(modeledCostMicro),
        asset: "USDC",
      })}) exceeds ${execCapUsdc} USDC cap`
    );
  }
  if (conditions.swapSlippageBps > maxSlippageBps) {
    failures.push(
      `Swap slippage (${conditions.swapSlippageBps} bps) exceeds ${maxSlippageBps} bps policy limit`
    );
  }
  if (deadlineCompliance === "Failed" && deadlineBudgetSec !== null) {
    failures.push(
      `Delivery (${modeledDeliverySec}s) exceeds deadline budget (${deadlineBudgetSec}s)`
    );
  }

  const overallFeasibility: TwinConditionStatus =
    failures.length > 0
      ? "Failed"
      : deadlineCompliance === "Unknown" || policyCompliance === "Unknown"
        ? "Unknown"
        : "Passed";

  const failureCondition =
    failures[0] ??
    (overallFeasibility === "Unknown"
      ? "Unverified deadline window or off-chain probe freshness"
      : "No threshold breached under modeled inputs");

  const maxDelaySec =
    deadlineBudgetSec !== null ? Math.max(0, deadlineBudgetSec - baseDeliverySec) : null;

  const thresholdAnalysis: ThresholdAnalysis = {
    criticalFailureCondition: buildCriticalFailureHeadline(
      candidate.category,
      maxDelaySec,
      maxSlippageBps,
      execCapUsdc,
      policyBlocked
    ),
    maxTolerableDelayLabel:
      !hasCrossChainLeg
        ? "N/A (Single-chain Hedera path)"
        : maxDelaySec !== null
          ? `+${formatDurationSec(maxDelaySec)} added relay latency`
          : "Unknown (objective deadline elapsed or unparsed)",
    maxTolerableLossLabel: `${maxSlippageBps} bps slippage (${(
      maxSlippageBps / 100
    ).toFixed(2)}%)`,
    minRequiredLiquidityLabel: `${formatObjectiveAmount({
      amountMicro: targetMicro,
      asset: objective.asset,
    })} combined source depth`,
    budgetBreachThresholdLabel: `${execCapUsdc} USDC max execution cost/op`,
    evidenceInvalidationCondition:
      "Quote TTL expiry or ENSv2/Mirror verification revocation blocks signing",
    modelBasisLabel:
      "Deterministic demo threshold calculation from workspace policy & objective bounds (no fabricated probabilities)",
  };

  const remainingDeadlineLabel =
    deadlineBudgetSec !== null && deadlineBudgetSec > 0
      ? `${formatDurationSec(deadlineBudgetSec)} remaining`
      : "Window tight / elapsed";

  const recoveryAlternatives: RecoveryAlternative[] = buildRecoveryAlternatives({
    candidate,
    objective,
    modeledShortfallMicro,
    gapMicro,
    remainingDeadlineLabel,
    hasCrossChainLeg,
    policyBlocked,
    requireHumanApproval: workspace.policy.requireHumanApproval,
  });

  const formatAmt = (m: bigint) =>
    formatObjectiveAmount({ amountMicro: m, asset: objective.asset });

  return {
    candidate,
    baselineSettlementLabel: candidate.expectedSettlementLabel,
    baselineCostLabel: candidate.estimatedCostLabel,
    baselineDeliveryLabel: candidate.estimatedDeliveryLabel,
    modeledSettlementMicro,
    modeledSettlementLabel: policyBlocked
      ? "Blocked"
      : `${formatAmt(modeledSettlementMicro)} (Sim.)`,
    modeledShortfallMicro,
    modeledShortfallLabel:
      modeledShortfallMicro === ZERO
        ? `0.00 ${objective.asset}`
        : `${formatAmt(modeledShortfallMicro)} gap`,
    settlementProgressPct: progressPct,
    modeledCostMicro,
    modeledCostLabel: policyBlocked
      ? "Blocked"
      : `~${formatMicroUsd(BigInt(modeledCostMicro)).slice(1)} USDC (Sim.)`,
    modeledDeliverySec,
    modeledDeliveryLabel: policyBlocked
      ? "—"
      : `${formatDurationSec(modeledDeliverySec)} (Sim.)`,
    deadlineCompliance,
    policyCompliance,
    overallFeasibility,
    failureCondition,
    thresholdAnalysis,
    recoveryAlternatives,
  };
}

function buildCriticalFailureHeadline(
  category: StrategyCategory,
  maxDelaySec: number | null,
  maxSlippageBps: number,
  execCapUsdc: number,
  policyBlocked: boolean
): string {
  if (policyBlocked) {
    return "Blocked by cross-chain funding policy prior to execution.";
  }
  if (category === "cross_chain") {
    return maxDelaySec !== null
      ? `+${maxDelaySec}s transfer delay or >${execCapUsdc} USDC relay cost causes deadline/budget failure.`
      : `>${execCapUsdc} USDC cost or stalled Unichain -> Hedera transfer triggers breach.`;
  }
  if (category === "mixed") {
    return `Local funding unavailability or >${maxSlippageBps} bps swap loss pushes mixed split short of settlement target.`;
  }
  return `>${maxSlippageBps} bps SaucerSwap slippage or depleted Hedera reserve breaches local settlement.`;
}

function buildRecoveryAlternatives(params: {
  candidate: StrategyCandidate;
  objective: FinancialObjective;
  modeledShortfallMicro: bigint;
  gapMicro: bigint;
  remainingDeadlineLabel: string;
  hasCrossChainLeg: boolean;
  policyBlocked: boolean;
  requireHumanApproval: boolean;
}): RecoveryAlternative[] {
  const {
    candidate,
    objective,
    modeledShortfallMicro,
    gapMicro,
    remainingDeadlineLabel,
    hasCrossChainLeg,
    policyBlocked,
    requireHumanApproval,
  } = params;

  const activeGap =
    modeledShortfallMicro > ZERO ? modeledShortfallMicro : gapMicro;
  const activeGapLabel = formatObjectiveAmount({
    amountMicro: activeGap,
    asset: objective.asset,
  });
  const authText = requireHumanApproval
    ? "Explicit user signature required (no auto-recovery)"
    : "Bounded treasury authorization required";

  if (policyBlocked) {
    return [
      {
        id: `${candidate.id}-rec-policy`,
        title: "Fallback to Hedera-Local Sourcing",
        alternativeAllocation: "100% Hedera reserve via SaucerSwap",
        additionalBufferLabel: "+0.5% slippage buffer (Simulated)",
        replacementRoute: "SaucerSwap HBAR -> Circle USDC",
        remainingDeadlineLabel,
        remainingGapLabel: activeGapLabel,
        requiredAuthorization: authText,
        status: "Simulated",
      },
    ];
  }

  return [
    {
      id: `${candidate.id}-rec-1`,
      title: hasCrossChainLeg
        ? "Recompute Remaining Shortfall on Hedera"
        : "Split Local Execution Tranches",
      alternativeAllocation: hasCrossChainLeg
        ? "Preserve verified Hedera balance; shift unpaid external remainder to standby local tranche"
        : "Two sequential SaucerSwap tranches with slippage guard",
      additionalBufferLabel: "+5% liquidity reserve buffer (Simulated)",
      replacementRoute: hasCrossChainLeg
        ? "Hedera SaucerSwap Fallback -> HTS USDC"
        : "Staged SaucerSwap HTS Settlement",
      remainingDeadlineLabel,
      remainingGapLabel: activeGapLabel,
      requiredAuthorization: authText,
      status: "Simulated",
    },
  ];
}

export function buildDigitalTwinModel(params: {
  workspace: TreasuryWorkspace;
  wallets: ConnectedWallet;
  hederaInspection: HederaAccountInspection | null;
  unichainInspection: UnichainAccountInspection | null;
  selectedObjectiveId: string | null;
  selectedStrategyId: string | null;
  storedObjectives?: StoredFinancialObjective[];
  conditions: StressConditions;
  referenceNowMs?: number;
}): DigitalTwinModel {
  const {
    workspace,
    wallets,
    hederaInspection,
    unichainInspection,
    selectedObjectiveId,
    selectedStrategyId,
    storedObjectives = [],
    conditions,
    referenceNowMs,
  } = params;

  const intel = buildIntelligenceWorkspaceModel({
    workspace,
    wallets,
    hederaInspection,
    unichainInspection,
    selectedObjectiveId,
    storedObjectives,
  });

  const lab = buildStrategyLabModel({
    workspace,
    wallets,
    hederaInspection,
    unichainInspection,
    selectedObjectiveId,
    storedObjectives,
  });

  const selectedObjective = lab.selectedObjective;
  const deadlineBudgetSec = selectedObjective
    ? parseDeadlineBudgetSec(
        selectedObjective.deadlineIso,
        referenceNowMs,
        selectedObjective.stored?.createdAt
      )
    : null;

  // Live mode honesty: Simulation engine is not wired in Phase 03.07
  if (workspace.mode !== "demo" || !selectedObjective) {
    return {
      isDemo: intel.isDemo,
      engineAvailable: false,
      objectives: lab.objectives,
      selectedObjective,
      candidates: [],
      selectedCandidate: null,
      eligibleHederaMicro: lab.eligibleHederaMicro,
      remainingGapMicro: lab.remainingShortfallMicro,
      deadlineBudgetSec,
      evaluations: [],
      selectedEvaluation: null,
      assumptions: [
        "No live simulation engine or fork environment is connected in Phase 03.07.",
      ],
      limitations: [
        "Stress scenarios require either the Phase 04.03 simulation service or Demo Simulation mode.",
        "No blockchain fork execution or live liquidity probing occurs on this route.",
      ],
      evidenceRefs: intel.evidence.map((e) => e.id),
      applicableControls: getApplicableControls(null),
    };
  }

  const eligibleHederaMicro = lab.eligibleHederaMicro ?? ZERO;
  const evaluations = lab.candidates.map((candidate) =>
    evaluateCandidateUnderStress({
      candidate,
      objective: selectedObjective,
      workspace,
      conditions,
      deadlineBudgetSec,
      eligibleHederaMicro,
    })
  );

  const selectedEvaluation =
    evaluations.find((ev) => ev.candidate.id === selectedStrategyId) ??
    evaluations.find((ev) => ev.candidate.selectionStatus === "Selected") ??
    evaluations[0] ??
    null;

  return {
    isDemo: true,
    engineAvailable: true,
    objectives: lab.objectives,
    selectedObjective,
    candidates: lab.candidates,
    selectedCandidate: selectedEvaluation?.candidate ?? null,
    eligibleHederaMicro: lab.eligibleHederaMicro,
    remainingGapMicro: lab.remainingShortfallMicro,
    deadlineBudgetSec,
    evaluations,
    selectedEvaluation,
    assumptions: selectedEvaluation
      ? [
          ...selectedEvaluation.candidate.evaluation.assumptions,
          "Stress deltas apply monotonically to simulated baseline cost, slippage, and delay inputs.",
        ]
      : [],
    limitations: [
      "Deterministic frontend demonstration model active — no live EVM/Hedera fork simulation performed.",
      "Outputs represent modeled stress bounds and never initiate real on-chain transactions.",
      "Probability distributions and EVSI oracle refresh await Phase 04.03–04.04 backends.",
    ],
    evidenceRefs: selectedEvaluation?.candidate.evidenceRefs ?? [],
    applicableControls: getApplicableControls(selectedEvaluation?.candidate ?? null),
  };
}
