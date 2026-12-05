import { buildIntelligenceWorkspaceModel } from "@/lib/intelligence-workspace";
import { HEDERA_NETWORKS, UNICHAIN_NETWORKS } from "@/lib/networks";
import type { StoredFinancialObjective } from "@/lib/objectives";
import {
  buildStrategyLabModel,
  type StrategyCandidate,
  type StrategyCategory,
} from "@/lib/strategy-lab";
import {
  formatMicroUsd,
  formatObjectiveAmount,
  formatObjectiveDeadline,
  type FinancialObjective,
} from "@/lib/treasury-overview";
import type {
  ConnectedWallet,
  HederaAccountInspection,
  TreasuryWorkspace,
  UnichainAccountInspection,
} from "@/types/onboarding";

const ZERO = BigInt(0);

export type ExecutionStepStatus =
  | "Pending"
  | "Awaiting authorization"
  | "Submitted"
  | "Confirmed"
  | "In transit"
  | "Settled"
  | "Failed"
  | "Recovering"
  | "Unknown";

export interface CapitalFlowNode {
  id: string;
  label: string;
  network: string;
  role: string;
  statusNote: string;
  kind: "source" | "dex" | "transfer" | "destination";
}

export interface ExecutionTimelineStep {
  id: string;
  title: string;
  status: ExecutionStepStatus;
  summary: string;
  details: {
    sourceNetwork: string;
    destinationNetwork: string;
    assetAndAmount: string;
    transactionId: string | null;
    submittedAt: string | null;
    confirmationStatus: string;
    actualCostLabel: string | null;
    explorerUrl: string | null;
  };
}

export interface ExecutionCostLine {
  id: string;
  label: string;
  estimatedLabel: string;
  actualLabel: string;
}

export interface ExecutionModel {
  isDemo: boolean;
  executionEngineAvailable: boolean;
  statusLabel: "Backend Offline" | "Simulated (Awaiting Auth)" | "No Objective Selected";
  objectives: FinancialObjective[];
  selectedObjective: FinancialObjective | null;
  candidates: StrategyCandidate[];
  selectedStrategy: StrategyCandidate | null;
  metrics: {
    requiredSettlementLabel: string;
    verifiedSettlementLabel: string;
    shortfallLabel: string;
    committedCapitalLabel: string;
    remainingExecutionBudgetLabel: string;
    remainingIntelBudgetLabel: string;
    deadlineLabel: string;
    isVerifiedIncomplete: boolean;
  };
  capitalFlow: {
    category: StrategyCategory | null;
    nodes: CapitalFlowNode[];
    routeDisclaimer: string;
  };
  timeline: ExecutionTimelineStep[];
  authorization: {
    approvedOperations: string[];
    maxSpendLabel: string;
    destinationAccountId: string;
    restrictions: string[];
    expiryLabel: string;
    canAuthorizeLocally: false;
    statusLabel: string;
  };
  recovery: {
    failedOperation: string | null;
    committedLocation: string;
    remainingGapLabel: string;
    remainingDeadlineLabel: string;
    proposedStrategy: string;
    additionalAuthRequired: string;
    guardNote: string;
  };
  settlementRecord: {
    targetBalanceLabel: string;
    verifiedBalanceLabel: string;
    destinationAccountId: string;
    assetAndNetwork: string;
    actualCostLabel: string;
    completedAtLabel: string;
    txReferences: string[];
    hcsAuditRef: string | null;
    completed: boolean;
  };
  costs: ExecutionCostLine[];
}

function buildCapitalFlowNodes(
  strategy: StrategyCandidate | null,
  hederaName: string,
  unichainName: string
): { nodes: CapitalFlowNode[]; routeDisclaimer: string } {
  if (!strategy) {
    return {
      nodes: [
        {
          id: "flow-none-src",
          label: "Source Capital Standby",
          network: hederaName,
          role: "No authorized route",
          statusNote: "Awaiting strategy & execution engine",
          kind: "source",
        },
        {
          id: "flow-none-dst",
          label: "Hedera USDC Target",
          network: hederaName,
          role: "Destination verification",
          statusNote: "Unsettled",
          kind: "destination",
        },
      ],
      routeDisclaimer:
        "No active execution path selected. Cross-chain adapters and autonomous signing are offline in Phase 03.09.",
    };
  }

  if (strategy.category === "hedera_local") {
    return {
      nodes: [
        {
          id: "flow-hl-src",
          label: "Hedera Treasury Assets",
          network: hederaName,
          role: "Local HBAR reserve",
          statusNote: "Standby (Simulated)",
          kind: "source",
        },
        {
          id: "flow-hl-dex",
          label: "Approved DeFi Swap",
          network: "SaucerSwap",
          role: "Local HTS swap",
          statusNote: "Proposed route",
          kind: "dex",
        },
        {
          id: "flow-hl-dst",
          label: "Hedera Circle USDC",
          network: hederaName,
          role: "Destination settlement",
          statusNote: "Unsettled",
          kind: "destination",
        },
      ],
      routeDisclaimer:
        "Single-chain Hedera path proposed; destination settlement is verified only on Hedera HTS.",
    };
  }

  if (strategy.category === "cross_chain") {
    return {
      nodes: [
        {
          id: "flow-cc-src",
          label: "Unichain Assets",
          network: unichainName,
          role: "Source capital",
          statusNote: "External (not Hedera settlement)",
          kind: "source",
        },
        {
          id: "flow-cc-uni",
          label: "Uniswap Swap",
          network: unichainName,
          role: "Capital sourcing DEX only (not a bridge)",
          statusNote: "Proposed leg",
          kind: "dex",
        },
        {
          id: "flow-cc-trf",
          label: "Transfer Route",
          network: "Cross-Chain Adapter",
          role: "Relay / bridge step",
          statusNote: "Unverified end-to-end",
          kind: "transfer",
        },
        {
          id: "flow-cc-conv",
          label: "Hedera Conversion",
          network: hederaName,
          role: "Inbound HTS conversion",
          statusNote: "Pending bridge integration",
          kind: "dex",
        },
        {
          id: "flow-cc-dst",
          label: "Hedera Circle USDC",
          network: hederaName,
          role: "Final settlement verification",
          statusNote: "Unsettled",
          kind: "destination",
        },
      ],
      routeDisclaimer:
        "Uniswap performs source-chain swaps only (not cross-chain bridging). Transfer route to Hedera is unverified until Phase 04+ integration.",
    };
  }

  return {
    nodes: [
      {
        id: "flow-mx-local",
        label: "Hedera Local Split (40%)",
        network: hederaName,
        role: "HBAR -> SaucerSwap USDC",
        statusNote: "Proposed local leg",
        kind: "source",
      },
      {
        id: "flow-mx-uni",
        label: "Unichain Split (60%)",
        network: unichainName,
        role: "Uniswap swap (not bridge) -> Transfer",
        statusNote: "Transfer route unverified end-to-end",
        kind: "transfer",
      },
      {
        id: "flow-mx-dst",
        label: "Hedera USDC Settlement",
        network: hederaName,
        role: "Combined final verification",
        statusNote: "Unsettled",
        kind: "destination",
      },
    ],
    routeDisclaimer:
      "Mixed route combines local SaucerSwap liquidity with Uniswap sourcing + unverified transfer adapter; external transfers do not count toward Hedera settled balance until finalized.",
  };
}

function buildStrategyTimeline(params: {
  strategy: StrategyCandidate | null;
  objective: FinancialObjective | null;
  workspace: TreasuryWorkspace;
  hederaName: string;
  unichainName: string;
}): ExecutionTimelineStep[] {
  const { strategy, objective, workspace, hederaName, unichainName } = params;
  if (!objective) return [];

  const targetAmt = formatObjectiveAmount(objective);
  const emptyTx = {
    transactionId: null,
    submittedAt: null,
    confirmationStatus: "Unsubmitted (Execution backend offline)",
    actualCostLabel: null,
    explorerUrl: null,
  };

  if (!strategy) {
    return [
      {
        id: "step-verify-offline",
        title: "Strategy Verification",
        status: "Unknown",
        summary: "No live strategy synthesized or authorized in Phase 03.09.",
        details: {
          sourceNetwork: hederaName,
          destinationNetwork: hederaName,
          assetAndAmount: targetAmt,
          ...emptyTx,
        },
      },
      {
        id: "step-auth-offline",
        title: "Financial Authorization",
        status: "Awaiting authorization",
        summary: `Policy caps (${workspace.policy.maxPerOperationUsdc} USDC/op) enforced; client cannot authorize spending.`,
        details: {
          sourceNetwork: hederaName,
          destinationNetwork: hederaName,
          assetAndAmount: targetAmt,
          ...emptyTx,
        },
      },
    ];
  }

  const steps: ExecutionTimelineStep[] = [
    {
      id: "step-strategy-verify",
      title: "Strategy Verification",
      status: strategy.verification === "Verified" ? "Confirmed" : "Pending",
      summary: `Path "${strategy.name}" currently flagged ${strategy.verification}.`,
      details: {
        sourceNetwork: strategy.category === "cross_chain" ? unichainName : hederaName,
        destinationNetwork: hederaName,
        assetAndAmount: targetAmt,
        ...emptyTx,
      },
    },
    {
      id: "step-financial-auth",
      title: "Financial Authorization",
      status: "Awaiting authorization",
      summary: strategy.authorizationLabel,
      details: {
        sourceNetwork: hederaName,
        destinationNetwork: hederaName,
        assetAndAmount: strategy.estimatedCostLabel,
        ...emptyTx,
      },
    },
  ];

  if (strategy.category === "hedera_local" || strategy.category === "mixed") {
    steps.push({
      id: "step-local-funding",
      title: "Local Funding (SaucerSwap)",
      status: "Pending",
      summary:
        strategy.category === "mixed"
          ? "Proposed 40% HBAR -> Circle USDC swap on Hedera."
          : "Proposed 100% HBAR -> Circle USDC swap on Hedera.",
      details: {
        sourceNetwork: hederaName,
        destinationNetwork: hederaName,
        assetAndAmount:
          strategy.category === "mixed" ? "40% local gap" : targetAmt,
        ...emptyTx,
      },
    });
  }

  if (strategy.category === "cross_chain" || strategy.category === "mixed") {
    steps.push(
      {
        id: "step-source-swap",
        title: "Source Swap (Uniswap on Unichain)",
        status: "Pending",
        summary:
          "Capital-sourcing swap only on Unichain (not a cross-chain bridge).",
        details: {
          sourceNetwork: unichainName,
          destinationNetwork: unichainName,
          assetAndAmount:
            strategy.category === "mixed" ? "60% external USDC prep" : targetAmt,
          ...emptyTx,
        },
      },
      {
        id: "step-bridge-transfer",
        title: "Cross-Chain Transfer",
        status: "Unknown",
        summary:
          "Proposed transfer route to Hedera — unverified end-to-end until bridge backend connects.",
        details: {
          sourceNetwork: unichainName,
          destinationNetwork: hederaName,
          assetAndAmount:
            strategy.category === "mixed" ? "60% USDC transfer" : targetAmt,
          ...emptyTx,
        },
      },
      {
        id: "step-dest-conversion",
        title: "Destination Conversion",
        status: "Pending",
        summary: `Receive and validate HTS settlement on ${hederaName}.`,
        details: {
          sourceNetwork: "Cross-Chain Adapter",
          destinationNetwork: hederaName,
          assetAndAmount: targetAmt,
          ...emptyTx,
        },
      }
    );
  }

  steps.push({
    id: "step-final-settlement",
    title: "Final Settlement Verification",
    status: "Pending",
    summary: `Objective settles only when ${workspace.settlementAccountId} holds verified ${objective.asset} >= ${targetAmt}.`,
    details: {
      sourceNetwork: hederaName,
      destinationNetwork: hederaName,
      assetAndAmount: targetAmt,
      ...emptyTx,
    },
  });

  return steps;
}

export function buildExecutionModel(params: {
  workspace: TreasuryWorkspace;
  wallets: ConnectedWallet;
  hederaInspection: HederaAccountInspection | null;
  unichainInspection: UnichainAccountInspection | null;
  selectedObjectiveId: string | null;
  selectedStrategyId: string | null;
  storedObjectives?: StoredFinancialObjective[];
}): ExecutionModel {
  const {
    workspace,
    wallets,
    hederaInspection,
    unichainInspection,
    selectedObjectiveId,
    selectedStrategyId,
    storedObjectives = [],
  } = params;

  const isDemo = workspace.mode === "demo";
  const hederaNet = HEDERA_NETWORKS[workspace.environment];
  const unichainEnv = workspace.externalFundingEnvironment ?? "unichain-sepolia";
  const unichainNet = UNICHAIN_NETWORKS[unichainEnv];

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

  const selectedObjective = intel.selectedObjective;
  const selectedStrategy = isDemo
    ? lab.candidates.find((c) => c.id === selectedStrategyId) ??
      lab.candidates.find((c) => c.selectionStatus === "Selected") ??
      lab.candidates[0] ??
      null
    : null;

  const hederaUnavailable =
    !isDemo &&
    (hederaInspection?.status === "error" ||
      hederaInspection?.status === "unavailable");

  const verifiedSettlementMicro = intel.availableSettlementUsdcMicro;
  const shortfallMicro = intel.remainingShortfallMicro;

  const requiredSettlementLabel = selectedObjective
    ? formatObjectiveAmount(selectedObjective)
    : "No objective selected";

  const verifiedSettlementLabel = hederaUnavailable
    ? "Unavailable"
    : verifiedSettlementMicro !== null
      ? `${formatMicroUsd(verifiedSettlementMicro).slice(1)} USDC`
      : isDemo
        ? "20.00 USDC (Sim.)"
        : "Querying / Unavailable";

  const shortfallLabel = hederaUnavailable
    ? "Unavailable"
    : shortfallMicro !== null
      ? selectedObjective?.asset === "HBAR"
        ? formatObjectiveAmount({ amountMicro: shortfallMicro, asset: "HBAR" })
        : `${formatMicroUsd(shortfallMicro).slice(1)} USDC`
      : "Unavailable";

  const isExecuting =
    selectedObjective?.status === "executing" ||
    selectedObjective?.status === "recovering";

  const committedCapitalLabel =
    selectedObjective && isExecuting
      ? formatObjectiveAmount(selectedObjective)
      : "0.00 USDC (Unsubmitted)";

  const execCap =
    selectedObjective?.stored?.constraints.maxExecutionCostUsdc ??
    workspace.policy.maxPerOperationUsdc;
  const intelCap =
    selectedObjective?.stored?.constraints.maxIntelligenceBudgetUsdc ??
    workspace.policy.maxIntelligenceBudgetUsdc;

  const flow = buildCapitalFlowNodes(
    selectedStrategy,
    hederaNet.shortName,
    unichainNet.shortName
  );

  const timeline = buildStrategyTimeline({
    strategy: selectedStrategy,
    objective: selectedObjective,
    workspace,
    hederaName: hederaNet.name,
    unichainName: unichainNet.name,
  });

  // Objective is completed ONLY when verified destination Hedera balance satisfies target and no external step pending
  const isCompleted =
    Boolean(selectedObjective) &&
    verifiedSettlementMicro !== null &&
    shortfallMicro === ZERO &&
    selectedObjective?.status === "completed";

  const costs: ExecutionCostLine[] = [
    {
      id: "c-net",
      label: "Network Fees",
      estimatedLabel: selectedStrategy?.costs.networkFeeLabel ?? "Unknown",
      actualLabel: "Unknown (Unsubmitted)",
    },
    {
      id: "c-swap",
      label: "Swap Fees & Price Impact",
      estimatedLabel: selectedStrategy
        ? `${selectedStrategy.costs.swapFeeLabel} + ${selectedStrategy.costs.estimatedLossLabel}`
        : "Unknown",
      actualLabel: "Unknown (Unsubmitted)",
    },
    {
      id: "c-cross",
      label: "Cross-Chain Transfer Fees",
      estimatedLabel:
        selectedStrategy?.costs.crossChainFeeLabel ?? "N/A / Unknown",
      actualLabel:
        selectedStrategy?.category === "hedera_local"
          ? "N/A"
          : "Unknown (Unsubmitted)",
    },
    {
      id: "c-exec-total",
      label: "Total Execution Cost",
      estimatedLabel: selectedStrategy?.costs.totalExecutionCostLabel ?? "Unknown",
      actualLabel: "Unknown (Unsubmitted)",
    },
    {
      id: "c-intel",
      label: "Intelligence Acquisition Cost (Separate)",
      estimatedLabel:
        selectedStrategy?.costs.intelligenceCostLabel ??
        `$0.00 spent (${intelCap} USDC cap)`,
      actualLabel: "$0.00 spent",
    },
  ];

  return {
    isDemo,
    executionEngineAvailable: false,
    statusLabel: !selectedObjective
      ? "No Objective Selected"
      : isDemo
        ? "Simulated (Awaiting Auth)"
        : "Backend Offline",
    objectives: intel.objectives,
    selectedObjective,
    candidates: lab.candidates,
    selectedStrategy,
    metrics: {
      requiredSettlementLabel,
      verifiedSettlementLabel,
      shortfallLabel,
      committedCapitalLabel,
      remainingExecutionBudgetLabel: `${execCap} USDC max/op`,
      remainingIntelBudgetLabel: `${intelCap} USDC cap`,
      deadlineLabel: selectedObjective
        ? formatObjectiveDeadline(selectedObjective.deadlineIso)
        : "—",
      isVerifiedIncomplete: verifiedSettlementMicro === null,
    },
    capitalFlow: {
      category: selectedStrategy?.category ?? null,
      nodes: flow.nodes,
      routeDisclaimer: flow.routeDisclaimer,
    },
    timeline,
    authorization: {
      approvedOperations: workspace.policy.allowedOperations,
      maxSpendLabel: `${workspace.policy.maxPerOperationUsdc} USDC/op · ${workspace.policy.maxDailySpendUsdc} USDC/day`,
      destinationAccountId: workspace.settlementAccountId,
      restrictions: [
        `Allowed networks: ${workspace.policy.allowedExecutionNetworks.join(", ")}`,
        workspace.policy.allowCrossChainFunding
          ? "Cross-chain funding permitted by policy"
          : "Cross-chain funding restricted by policy",
        workspace.policy.requireHumanApproval
          ? "Explicit human signature required"
          : "Bounded treasury guardrails active",
      ],
      expiryLabel: selectedObjective
        ? `Window ends ${formatObjectiveDeadline(selectedObjective.deadlineIso)}`
        : "No active authorization window",
      canAuthorizeLocally: false,
      statusLabel:
        "Read-only — wallet connection alone never authorizes spending",
    },
    recovery: {
      failedOperation: null,
      committedLocation: intel.execution.committedCapitalLocation,
      remainingGapLabel: shortfallLabel,
      remainingDeadlineLabel: selectedObjective
        ? formatObjectiveDeadline(selectedObjective.deadlineIso)
        : "—",
      proposedStrategy:
        selectedStrategy?.evaluation.recoveryConsiderations ??
        "Objective-Level Recovery recomputes remaining shortfall from verified Hedera Mirror balance once active.",
      additionalAuthRequired:
        "No automatic retries or duplicate transfers; fresh signature required if recovery executes.",
      guardNote:
        "Route failures are isolated from objective completion: source transfers or stalled relays never mark an objective settled.",
    },
    settlementRecord: {
      targetBalanceLabel: requiredSettlementLabel,
      verifiedBalanceLabel: verifiedSettlementLabel,
      destinationAccountId: workspace.settlementAccountId,
      assetAndNetwork: `${
        selectedObjective?.asset ?? workspace.defaultSettlementAsset
      } on ${hederaNet.name}`,
      actualCostLabel: "Unknown (Execution pending)",
      completedAtLabel: isCompleted ? "Verified" : "Pending settlement",
      txReferences: [],
      hcsAuditRef: null,
      completed: isCompleted,
    },
    costs,
  };
}
