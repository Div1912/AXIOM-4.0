import { HEDERA_NETWORKS, UNICHAIN_NETWORKS } from "@/lib/networks";
import type { StoredFinancialObjective } from "@/lib/objectives";
import { buildIntelligenceWorkspaceModel } from "@/lib/intelligence-workspace";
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

export type StrategyCategory = "hedera_local" | "cross_chain" | "mixed";
export type StrategyFeasibilityBadge =
  | "Feasible"
  | "Failed"
  | "Blocked"
  | "Pending"
  | "Unknown";
export type StrategyVerificationBadge =
  | "Simulated"
  | "Unverified"
  | "Pending"
  | "Verified"
  | "Rejected";
export type StrategySelectionBadge =
  | "Selected"
  | "Standby"
  | "Rejected"
  | "Not evaluated";
export type FeasibilityCheckStatus = "Passed" | "Failed" | "Pending" | "Unknown";

export interface StrategyAllocationSlice {
  label: string;
  network: string;
  asset: string;
  sharePct: number;
  amountLabel: string;
  tone: "ice" | "accent" | "muted";
}

export interface StrategyOperationStep {
  step: number;
  label: string;
  network: string;
  detail: string;
  routeKind: "proposed" | "verified";
}

export interface StrategyCostBreakdown {
  grossCapitalLabel: string;
  networkFeeLabel: string;
  swapFeeLabel: string;
  estimatedLossLabel: string;
  crossChainFeeLabel: string | null;
  totalExecutionCostLabel: string;
  estimatedCostMicro: number; // Used strictly for sorting simulated estimates
  intelligenceCostLabel: string;
  isEstimate: boolean;
}

export interface StrategyEvaluationSummary {
  whySelectedOrStatus: string;
  whyAlternativesRejected: string;
  deadlineFeasibility: string;
  policyCompliance: string;
  assumptions: string[];
  missingEvidence: string[];
  uncertaintyAndFailure: string[];
  recoveryConsiderations: string;
}

export interface StrategyFeasibilityCheck {
  id: string;
  label: string;
  status: FeasibilityCheckStatus;
  detail: string;
}

export interface StrategyEvsiRequirement {
  informationGap: string;
  proposedSource: string;
  acquisitionCostLabel: string;
  estimatedValueLabel: string;
  remainingBudgetLabel: string;
  decisionLabel: string;
}

export interface StrategyCandidate {
  id: string;
  objectiveId: string;
  category: StrategyCategory;
  name: string;
  fundingSource: string;
  expectedSettlementLabel: string;
  expectedSettlementMicro: bigint;
  estimatedCostLabel: string;
  estimatedDeliveryLabel: string;
  estimatedDeliverySec: number;
  feasibility: StrategyFeasibilityBadge;
  verification: StrategyVerificationBadge;
  selectionStatus: StrategySelectionBadge;
  simulated: boolean;
  allocations: StrategyAllocationSlice[];
  operations: StrategyOperationStep[];
  costs: StrategyCostBreakdown;
  evaluation: StrategyEvaluationSummary;
  checks: StrategyFeasibilityCheck[];
  evsi: StrategyEvsiRequirement | null;
  evidenceRefs: string[];
  authorizationLabel: string;
}

export interface StrategyLabModel {
  isDemo: boolean;
  plannerAvailable: boolean;
  objectives: FinancialObjective[];
  selectedObjective: FinancialObjective | null;
  eligibleHederaMicro: bigint | null;
  remainingShortfallMicro: bigint | null;
  executionBudgetLabel: string;
  candidates: StrategyCandidate[];
}

export function buildStrategyLabModel(params: {
  workspace: TreasuryWorkspace;
  wallets: ConnectedWallet;
  hederaInspection: HederaAccountInspection | null;
  unichainInspection: UnichainAccountInspection | null;
  selectedObjectiveId: string | null;
  storedObjectives?: StoredFinancialObjective[];
  trustRevokedIdentities?: string[];
}): StrategyLabModel {
  const {
    workspace,
    wallets,
    hederaInspection,
    unichainInspection,
    selectedObjectiveId,
    storedObjectives = [],
    trustRevokedIdentities = [],
  } = params;

  const isX402Revoked = trustRevokedIdentities.some((id) =>
    id.toLowerCase().includes("ens-unverified.example")
  );

  const intel = buildIntelligenceWorkspaceModel({
    workspace,
    wallets,
    hederaInspection,
    unichainInspection,
    selectedObjectiveId,
    storedObjectives,
    trustRevokedIdentities,
  });

  const hederaNet = HEDERA_NETWORKS[workspace.environment];
  const unichainEnv = workspace.externalFundingEnvironment ?? "unichain-sepolia";
  const unichainNet = UNICHAIN_NETWORKS[unichainEnv];
  const hasUnichain = Boolean(workspace.externalFundingAccountAddress);
  const allowsCrossChain =
    hasUnichain &&
    workspace.policy.allowCrossChainFunding &&
    workspace.policy.allowedExecutionNetworks.includes("unichain");

  const execBudgetCap =
    intel.selectedObjective?.stored?.constraints.maxExecutionCostUsdc ??
    workspace.policy.maxPerOperationUsdc;
  const intelBudgetCap =
    intel.selectedObjective?.stored?.constraints.maxIntelligenceBudgetUsdc ??
    workspace.policy.maxIntelligenceBudgetUsdc;

  const executionBudgetLabel = `${execBudgetCap} USDC/op · ${
    intel.selectedObjective?.stored?.constraints.maxCapitalExpenditureUsdc ??
    workspace.policy.maxDailySpendUsdc
  } USDC cap`;

  // LIVE MODE: Do not synthesize fake candidates before Strategy Planner backend exists
  if (workspace.mode !== "demo" || !intel.selectedObjective) {
    return {
      isDemo: intel.isDemo,
      plannerAvailable: false,
      objectives: intel.objectives,
      selectedObjective: intel.selectedObjective,
      eligibleHederaMicro: intel.availableSettlementUsdcMicro,
      remainingShortfallMicro: intel.remainingShortfallMicro,
      executionBudgetLabel,
      candidates: [],
    };
  }

  // DEMO MODE: Explicitly labeled deterministic sample candidates illustrating AXIOM's non-cheapest selection logic
  const selected = intel.selectedObjective;
  const gapMicro = intel.remainingShortfallMicro ?? BigInt(60_000_000);
  const gapLabel =
    selected.asset === "HBAR"
      ? formatObjectiveAmount({ amountMicro: gapMicro, asset: "HBAR" })
      : `${formatMicroUsd(gapMicro)} USDC`;
  const targetLabel = formatObjectiveAmount(selected);

  const objectiveAllowsCross =
    allowsCrossChain &&
    (selected.stored?.constraints.allowCrossChainFunding ?? true);

  const mixedSelected = objectiveAllowsCross && gapMicro > BigInt(30_000_000);

  const localCandidate: StrategyCandidate = {
    id: `${selected.id}-hedera-local`,
    objectiveId: selected.id,
    category: "hedera_local",
    name: "Hedera-Local Settlement (SaucerSwap)",
    fundingSource: `${hederaNet.shortName} (HBAR Reserve)`,
    expectedSettlementLabel: `${targetLabel} (Est.)`,
    expectedSettlementMicro: selected.amountMicro,
    estimatedCostLabel: "~0.44 USDC (Est.)",
    estimatedDeliveryLabel: "~42s (Est.)",
    estimatedDeliverySec: 42,
    feasibility: gapMicro > BigInt(40_000_000) ? "Pending" : "Feasible",
    verification: "Simulated",
    selectionStatus: mixedSelected ? "Standby" : "Selected",
    simulated: true,
    allocations: [
      {
        label: `${hederaNet.shortName} Reserve`,
        network: hederaNet.name,
        asset: "HBAR -> USDC",
        sharePct: 100,
        amountLabel: `${gapLabel} gap`,
        tone: "ice",
      },
    ],
    operations: [
      {
        step: 1,
        label: "Verify Hedera Reserve",
        network: hederaNet.shortName,
        detail: `Allocate ${gapLabel} equivalent from Hedera HBAR reserve`,
        routeKind: "proposed",
      },
      {
        step: 2,
        label: "Approved DeFi Swap",
        network: "SaucerSwap",
        detail: "HBAR -> Circle USDC conversion within slippage ceiling",
        routeKind: "proposed",
      },
      {
        step: 3,
        label: "Hedera USDC Settlement",
        network: hederaNet.shortName,
        detail: `Credit finalized USDC to ${workspace.settlementAccountId}`,
        routeKind: "proposed",
      },
    ],
    costs: {
      grossCapitalLabel: `${gapLabel} equiv.`,
      networkFeeLabel: "~0.02 USDC (Est.)",
      swapFeeLabel: "~0.18 USDC (Est.)",
      estimatedLossLabel: "~0.24 USDC slippage (Est.)",
      crossChainFeeLabel: "N/A (Single chain)",
      totalExecutionCostLabel: "~0.44 USDC (Est.)",
      estimatedCostMicro: 440_000,
      intelligenceCostLabel: `$0.00 spent (${intelBudgetCap} USDC cap)`,
      isEstimate: true,
    },
    evaluation: {
      whySelectedOrStatus: mixedSelected
        ? "Placed on standby: although lowest nominal cost (~0.44 USDC), full local conversion stresses local Hedera pool depth for larger gaps."
        : "Selected (Simulated): cross-chain sourcing is disabled or shortfall fits cleanly inside single-chain SaucerSwap depth.",
      whyAlternativesRejected: mixedSelected
        ? "Lower estimated fee alone does not justify elevated local price impact vs split execution."
        : "External cross-chain legs remain disabled or unnecessary for this gap.",
      deadlineFeasibility: `Estimated ~42s fits inside deadline (${selected.deadlineIso}) pending live pool quote verification.`,
      policyCompliance: `Within ${execBudgetCap} USDC/op cap and Hedera allowlist.`,
      assumptions: [
        "SaucerSwap HBAR/USDC pool depth remains stable until execution",
        "Account holds verified Circle USDC HTS association",
      ],
      missingEvidence: ["Live SaucerSwap swap quote verification"],
      uncertaintyAndFailure: [
        "Sudden liquidity withdrawal on Hedera DEX increases slippage above threshold",
      ],
      recoveryConsiderations:
        "Single-chain atomic revert preserves original HBAR balance if slippage limit trips.",
    },
    checks: [
      { id: "c1", label: "Sufficient source capital", status: "Passed", detail: "Simulated HBAR reserve covers gap" },
      { id: "c2", label: "Required destination settlement", status: "Pending", detail: "Requires swap settlement on Hedera" },
      { id: "c3", label: "Deadline compatibility", status: "Passed", detail: "~42s estimate fits window" },
      { id: "c4", label: "Execution budget", status: "Passed", detail: `0.44 <= ${execBudgetCap} USDC` },
      { id: "c5", label: "Approved funding sources", status: "Passed", detail: "Hedera local authorized" },
      { id: "c6", label: "Financial authorization", status: "Pending", detail: "Awaiting authorization service" },
      { id: "c7", label: "Evidence freshness", status: "Unknown", detail: "Live quote probe unverified" },
      { id: "c8", label: "Route availability", status: "Pending", detail: "Executable router disabled in Phase 03.06" },
    ],
    evsi: null,
    evidenceRefs: ["demo-ev-mirror"],
    authorizationLabel: workspace.policy.requireHumanApproval
      ? "Human approval required before swap execution"
      : "Bounded policy limits apply",
  };

  const crossChainCandidate: StrategyCandidate = {
    id: `${selected.id}-cross-chain`,
    objectiveId: selected.id,
    category: "cross_chain",
    name: `Cross-Chain Sourcing (${unichainNet.shortName} -> Hedera)`,
    fundingSource: objectiveAllowsCross
      ? `${unichainNet.shortName} Reserve`
      : hasUnichain
        ? "Blocked by policy"
        : "Not configured",
    expectedSettlementLabel: objectiveAllowsCross
      ? `${targetLabel} (Est.)`
      : "Unavailable",
    expectedSettlementMicro: objectiveAllowsCross ? selected.amountMicro : ZERO,
    estimatedCostLabel: objectiveAllowsCross ? "~1.18 USDC (Est.)" : "Unavailable",
    estimatedDeliveryLabel: objectiveAllowsCross ? "~360s - 790s (Est.)" : "—",
    estimatedDeliverySec: 790,
    feasibility: !objectiveAllowsCross ? "Blocked" : "Pending",
    verification: !objectiveAllowsCross ? "Rejected" : "Simulated",
    selectionStatus: "Rejected",
    simulated: true,
    allocations: [
      {
        label: unichainNet.shortName,
        network: unichainNet.name,
        asset: "USDC / ETH",
        sharePct: 100,
        amountLabel: objectiveAllowsCross ? `${gapLabel} sourced` : "Unconfigured / Blocked",
        tone: "accent",
      },
    ],
    operations: [
      {
        step: 1,
        label: "Uniswap Liquidity Swap",
        network: unichainNet.shortName,
        detail: "Swap ERC-20 / ETH reserve to sourcing USDC (DEX swap leg only; not a bridge)",
        routeKind: "proposed",
      },
      {
        step: 2,
        label: "Supported Transfer Route",
        network: "Cross-Chain Adapter",
        detail: "Transfer sourced USDC toward Hedera via authorized transfer route",
        routeKind: "proposed",
      },
      {
        step: 3,
        label: "Hedera Conversion & Credit",
        network: hederaNet.shortName,
        detail: "Receive and verify destination Hedera USDC balance",
        routeKind: "proposed",
      },
    ],
    costs: {
      grossCapitalLabel: objectiveAllowsCross ? `${gapLabel} sourced` : "Unavailable",
      networkFeeLabel: objectiveAllowsCross ? "~0.14 USDC (Est.)" : "Unavailable",
      swapFeeLabel: objectiveAllowsCross ? "~0.18 USDC (Est.)" : "Unavailable",
      estimatedLossLabel: objectiveAllowsCross ? "~0.11 USDC slippage (Est.)" : "Unavailable",
      crossChainFeeLabel: objectiveAllowsCross ? "~0.75 USDC transfer fee (Est.)" : "Unavailable",
      totalExecutionCostLabel: objectiveAllowsCross ? "~1.18 USDC (Est.)" : "Unavailable",
      estimatedCostMicro: objectiveAllowsCross ? 1_180_000 : 9_999_999,
      intelligenceCostLabel: objectiveAllowsCross
        ? `0.12 USDC sample probe (${intelBudgetCap} USDC cap)`
        : "Not evaluated",
      isEstimate: true,
    },
    evaluation: {
      whySelectedOrStatus: !objectiveAllowsCross
        ? "Rejected: Cross-chain sourcing is disabled by workspace/objective policy or Unichain is not configured."
        : "Rejected (Simulated): High cross-chain relay latency tail (~790s) and higher combined bridge fee make single-leg cross-chain inferior.",
      whyAlternativesRejected: "Mixed funding captures lower slippage without relying 100% on slow cross-chain settlement.",
      deadlineFeasibility: !objectiveAllowsCross
        ? "Ineligible under current policy."
        : "Uncertain: tail relay delay approaches tight deadline threshold.",
      policyCompliance: objectiveAllowsCross
        ? "Within policy caps, subject to cross-chain confirmation"
        : "Blocked by workspace cross-chain restriction",
      assumptions: ["Transfer adapter maintains destination liquidity on Hedera"],
      missingEvidence: ["Verified relay finality distribution via x402 evidence"],
      uncertaintyAndFailure: [
        "Stalled relay leaves capital uncommitted on Hedera beyond deadline",
      ],
      recoveryConsiderations:
        "If transfer stalls, recovery tracks USDC on source/transfer adapter without marking Hedera settled.",
    },
    checks: [
      { id: "c1", label: "Sufficient source capital", status: hasUnichain ? "Passed" : "Failed", detail: hasUnichain ? "Unichain balance covers gap" : "No Unichain wallet configured" },
      { id: "c2", label: "Required destination settlement", status: "Pending", detail: "Requires multi-step cross-chain settlement" },
      { id: "c3", label: "Deadline compatibility", status: objectiveAllowsCross ? "Unknown" : "Failed", detail: "Relay tail delay uncertain" },
      { id: "c4", label: "Execution budget", status: "Passed", detail: `1.18 <= ${execBudgetCap} USDC` },
      { id: "c5", label: "Approved funding sources", status: objectiveAllowsCross ? "Passed" : "Failed", detail: objectiveAllowsCross ? "Cross-chain enabled" : "Cross-chain disallowed" },
      { id: "c6", label: "Financial authorization", status: "Pending", detail: "Requires user approval across both chains" },
      { id: "c7", label: "Evidence freshness", status: "Unknown", detail: "Relay ETA probe unverified" },
      { id: "c8", label: "Route availability", status: objectiveAllowsCross ? "Pending" : "Failed", detail: "Cross-chain bridge adapter unverified" },
    ],
    evsi: objectiveAllowsCross
      ? {
          informationGap: "Cross-chain relay p95 delay & destination liquidity",
          proposedSource: "Sample x402 Relay Probe (ENSv2 unverified)",
          acquisitionCostLabel: "0.12 USDC (Simulated)",
          estimatedValueLabel: "+2.40 USDC delay/slippage avoidance (Simulated)",
          remainingBudgetLabel: `${intelBudgetCap} USDC cap`,
          decisionLabel: "Simulated schema only",
        }
      : null,
    evidenceRefs: ["demo-ev-mirror", "demo-ev-x402"],
    authorizationLabel: objectiveAllowsCross
      ? "Requires sequential Unichain + Hedera authorization"
      : "Ineligible under current policy",
  };

  const mixedCandidate: StrategyCandidate = {
    id: `${selected.id}-mixed`,
    objectiveId: selected.id,
    category: "mixed",
    name: "Mixed Funding (Hedera Local + Unichain Split)",
    fundingSource: objectiveAllowsCross
      ? `${hederaNet.shortName} + ${unichainNet.shortName}`
      : "Blocked by policy",
    expectedSettlementLabel: objectiveAllowsCross
      ? `${targetLabel} (Est.)`
      : "Unavailable",
    expectedSettlementMicro: objectiveAllowsCross ? selected.amountMicro : ZERO,
    estimatedCostLabel: objectiveAllowsCross ? "~0.96 USDC (Est.)" : "Unavailable",
    estimatedDeliveryLabel: objectiveAllowsCross ? "~140s - 420s (Est.)" : "—",
    estimatedDeliverySec: 280,
    feasibility: objectiveAllowsCross ? "Pending" : "Blocked",
    verification: objectiveAllowsCross ? "Simulated" : "Rejected",
    selectionStatus: mixedSelected ? "Selected" : objectiveAllowsCross ? "Standby" : "Rejected",
    simulated: true,
    allocations: [
      {
        label: hederaNet.shortName,
        network: hederaNet.name,
        asset: "HBAR Reserve",
        sharePct: 40,
        amountLabel: "40% local leg",
        tone: "ice",
      },
      {
        label: unichainNet.shortName,
        network: unichainNet.name,
        asset: "Unichain USDC",
        sharePct: 60,
        amountLabel: "60% external leg",
        tone: "accent",
      },
    ],
    operations: [
      {
        step: 1,
        label: "Hedera Local Partial Swap",
        network: "SaucerSwap",
        detail: "Convert 40% local gap immediately on Hedera with minimal price impact",
        routeKind: "proposed",
      },
      {
        step: 2,
        label: "Uniswap Leg (Unichain)",
        network: unichainNet.shortName,
        detail: "Prepare remaining USDC on Unichain (DEX swap leg only; not a bridge)",
        routeKind: "proposed",
      },
      {
        step: 3,
        label: "Supported Transfer Route -> Hedera",
        network: "Cross-Chain Adapter",
        detail: "Deliver sourced USDC to Hedera and verify full destination target",
        routeKind: "proposed",
      },
    ],
    costs: {
      grossCapitalLabel: objectiveAllowsCross ? `${gapLabel} split` : "Unavailable",
      networkFeeLabel: objectiveAllowsCross ? "~0.16 USDC (Est.)" : "Unavailable",
      swapFeeLabel: objectiveAllowsCross ? "~0.18 USDC (Est.)" : "Unavailable",
      estimatedLossLabel: objectiveAllowsCross ? "~0.08 USDC slippage (Est.)" : "Unavailable",
      crossChainFeeLabel: objectiveAllowsCross ? "~0.54 USDC partial transfer (Est.)" : "Unavailable",
      totalExecutionCostLabel: objectiveAllowsCross ? "~0.96 USDC (Est.)" : "Unavailable",
      estimatedCostMicro: objectiveAllowsCross ? 960_000 : 9_999_999,
      intelligenceCostLabel: objectiveAllowsCross
        ? `0.12 USDC sample probe (${intelBudgetCap} USDC cap)`
        : "Not evaluated",
      isEstimate: true,
    },
    evaluation: {
      whySelectedOrStatus: mixedSelected
        ? "Selected (Simulated): Balances slippage minimization with bounded cross-chain sizing rather than relying on cheapest single-pool swap or slow 100% bridge."
        : "Standby / Blocked: Requires cross-chain policy enabled and larger liquidity gap.",
      whyAlternativesRejected:
        "Full Hedera-local incurred higher pool slippage; 100% cross-chain exposed entire gap to relay tail latency.",
      deadlineFeasibility: objectiveAllowsCross
        ? "40% local settles quickly (~42s); external leg requires relay monitoring."
        : "Ineligible.",
      policyCompliance: objectiveAllowsCross
        ? `Compliant with ${execBudgetCap} USDC/op and cross-chain rules`
        : "Cross-chain policy disabled",
      assumptions: [
        "Both local DEX pool and transfer route remain operational",
        "Partial local execution leaves remaining shortfall accurately tracked",
      ],
      missingEvidence: ["Live Digital Twin stress verification on transfer route"],
      uncertaintyAndFailure: [
        "Partial completion: local Hedera leg succeeds while Unichain transfer delays past deadline",
      ],
      recoveryConsiderations:
        "If external leg delays, Objective-Level Recovery recomputes around verified Hedera balance without double-spending settled funds.",
    },
    checks: [
      { id: "c1", label: "Sufficient source capital", status: hasUnichain ? "Passed" : "Failed", detail: "Combined Hedera + Unichain covers gap" },
      { id: "c2", label: "Required destination settlement", status: "Pending", detail: "Confirmed only after both legs settle on Hedera" },
      { id: "c3", label: "Deadline compatibility", status: objectiveAllowsCross ? "Unknown" : "Failed", detail: "Dependent on transfer finality probe" },
      { id: "c4", label: "Execution budget", status: "Passed", detail: `0.96 <= ${execBudgetCap} USDC` },
      { id: "c5", label: "Approved funding sources", status: objectiveAllowsCross ? "Passed" : "Failed", detail: objectiveAllowsCross ? "Mixed sourcing authorized" : "Requires cross-chain" },
      { id: "c6", label: "Financial authorization", status: "Pending", detail: "Human authorization required" },
      {
        id: "c7",
        label: "Evidence freshness",
        status: isX402Revoked ? "Failed" : "Unknown",
        detail: isX402Revoked
          ? "Provider authorization revoked in Trust Center"
          : "Relay route unverified on-chain",
      },
      { id: "c8", label: "Route availability", status: objectiveAllowsCross ? "Pending" : "Failed", detail: "Router adapters pending Phase 03.07+" },
    ],
    evsi: objectiveAllowsCross
      ? {
          informationGap: "Relay finality & local depth trade-off",
          proposedSource: "Sample x402 Probe (ENSv2 unverified)",
          acquisitionCostLabel: "0.12 USDC (Simulated)",
          estimatedValueLabel: "+2.40 USDC (Simulated EVSI)",
          remainingBudgetLabel: `${intelBudgetCap} USDC cap`,
          decisionLabel: "Simulated schema only",
        }
      : null,
    evidenceRefs: ["demo-ev-mirror", "demo-ev-x402"],
    authorizationLabel: "Requires human authorization before execution",
  };

  return {
    isDemo: true,
    plannerAvailable: false,
    objectives: intel.objectives,
    selectedObjective: selected,
    eligibleHederaMicro: intel.availableSettlementUsdcMicro,
    remainingShortfallMicro: intel.remainingShortfallMicro,
    executionBudgetLabel,
    candidates: [mixedCandidate, localCandidate, crossChainCandidate],
  };
}
