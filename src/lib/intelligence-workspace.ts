import { HEDERA_NETWORKS, UNICHAIN_NETWORKS } from "@/lib/networks";
import {
  getObjectivesForWorkspace,
  type StoredFinancialObjective,
} from "@/lib/objectives";
import {
  computeLiquidityShortfallMicro,
  formatMicroUsd,
  formatObjectiveAmount,
  formatObjectiveDeadline,
  parseBaseUnits,
  toFinancialObjective,
  type FinancialObjective,
} from "@/lib/treasury-overview";
import type {
  ConnectedWallet,
  HederaAccountInspection,
  QueryDataStatus,
  TreasuryWorkspace,
  UnichainAccountInspection,
} from "@/types/onboarding";

const ZERO = BigInt(0);

export type AgentBackendAvailability =
  | "backend_unavailable"
  | "simulated_preview"
  | "live_ready";

export type LifecycleStageId =
  | "anticipate"
  | "investigate"
  | "construct"
  | "challenge"
  | "verify"
  | "execute"
  | "recover"
  | "evaluate"
  | "improve";

export type TimelineNodeStatus =
  | "completed"
  | "active"
  | "pending"
  | "blocked"
  | "failed";

export interface IntelligenceTimelineEvent {
  id: string;
  stage: LifecycleStageId;
  stageLabel: string;
  title: string;
  description: string;
  timestampIso: string | null;
  status: TimelineNodeStatus;
  objectiveId: string | null;
  modules: string[];
  evidenceRefs: string[];
}

export interface AgentMessage {
  id: string;
  role: "user" | "agent" | "system";
  content: string;
  timestampIso: string;
  objectiveId: string | null;
  simulated?: boolean;
  evidenceRefs?: string[];
  action?: { label: string; href: string };
}

export interface DecisionSummary {
  strategyId: string;
  strategyName: string;
  objectiveId: string;
  justification: string;
  constraints: string[];
  estimatedCostLabel: string;
  estimatedDeliveryLabel: string;
  uncertainty: string;
  verificationStatus: "verified" | "unverified" | "pending" | "simulated";
  invalidationConditions: string[];
  isEstimate: boolean;
  modules: string[];
}

export interface StrategyCandidatePreview {
  id: string;
  kind: "hedera_local" | "cross_chain_sourcing" | "mixed";
  label: string;
  status: "eligible" | "blocked" | "not_configured" | "standby" | "simulated";
  estimatedCostLabel: string;
  estimatedTimeLabel: string;
  constraints: string[];
}

export interface EvidenceReference {
  id: string;
  source: string;
  providerIdentity: string;
  ensStatus: "unverified" | "not_checked" | "verified" | "simulated";
  timestampIso: string;
  freshnessLabel: string;
  verificationStatus: "verified" | "unverified" | "pending" | "simulated";
  applicability: string;
  relatedDecisionId: string | null;
}

export interface InformationAcquisitionItem {
  id: string;
  informationGap: string;
  proposedProvider: string;
  purchaseCostUsdc: string;
  expectedValueUsdc: string;
  assumptions: string[];
  remainingBudgetUsdc: string;
  status: "pending_backend" | "simulated_acquired" | "skipped";
  simulated?: boolean;
}

export type ExecutionLifecycleStatus =
  | "awaiting_authorization"
  | "authorized"
  | "submitted"
  | "pending_settlement"
  | "partially_completed"
  | "recovering"
  | "completed"
  | "failed";

export interface ExecutionSummary {
  objectiveId: string | null;
  status: ExecutionLifecycleStatus;
  txReferences: string[];
  hcsAuditRef: string | null;
  committedCapitalLocation: string;
  verifiedDestinationSettlementMicro: bigint | null;
  actualCostLabel: string | null;
  recoveryStatus: string | null;
  destinationSettled: boolean;
}

export interface AuthorizationRequest {
  id: string;
  objectiveId: string;
  proposedAction: string;
  estimatedSpendUsdc: string;
  constraints: string[];
  canAuthorizeInClient: false;
  unavailableReason: string;
}

export interface IntelligenceWorkspaceModel {
  isDemo: boolean;
  agentAvailability: AgentBackendAvailability;
  hederaStatus: QueryDataStatus | "simulated";
  unichainStatus: QueryDataStatus | "not_configured" | "simulated";
  availableSettlementUsdcMicro: bigint | null;
  availableHederaHbarTinybars?: bigint | null;
  availableNativeHbarLabel?: string | null;
  externalUnichainUsdcMicro: bigint | null;
  objectives: FinancialObjective[];
  selectedObjective: FinancialObjective | null;
  remainingShortfallMicro: bigint | null;
  timeline: IntelligenceTimelineEvent[];
  decision: DecisionSummary | null;
  strategies: StrategyCandidatePreview[];
  evidence: EvidenceReference[];
  acquisitions: InformationAcquisitionItem[];
  execution: ExecutionSummary;
  authorizationRequest: AuthorizationRequest | null;
  initialMessages: AgentMessage[];
}

export const DEMO_PROMPT_SUGGESTIONS = [
  "Why did AXIOM select this strategy?",
  "What information is missing?",
  "Why is additional information worth purchasing?",
  "What happens if the cross-chain transfer is delayed?",
  "Which financial constraints prevent execution?",
  "How will AXIOM recover if the selected strategy fails?",
] as const;

export function buildDemoObjectiveReply(params: {
  question: string;
  objective: FinancialObjective;
  shortfallMicro: bigint;
  availableMicro: bigint;
  workspace: TreasuryWorkspace;
}): Omit<AgentMessage, "id" | "timestampIso"> {
  const { question, objective, shortfallMicro, availableMicro, workspace } = params;
  const q = question.toLowerCase();
  const shortfall = formatMicroUsd(shortfallMicro);
  const avail = formatMicroUsd(availableMicro);
  const target = formatMicroUsd(objective.amountMicro);
  const hasUnichain = Boolean(workspace.externalFundingAccountAddress);

  if (q.includes("missing") || q.includes("information")) {
    return {
      role: "agent",
      objectiveId: objective.id,
      simulated: true,
      content: `Simulated Preview: For ${objective.name}, Hedera Mirror liquidity (${avail}) is verified, while real-time cross-chain relay latency variance on ${hasUnichain ? "Unichain -> Hedera" : "external pools"} requires an updated depth/relay quote before committing a multi-leg route.`,
      evidenceRefs: ["demo-ev-mirror", "demo-ev-x402"],
    };
  }

  if (q.includes("worth") || q.includes("purchasing") || q.includes("evsi")) {
    return {
      role: "agent",
      objectiveId: objective.id,
      simulated: true,
      content: `Simulated Preview: The Contextual Evidence Intelligence & EVSI sample compares a 0.12 USDC probe fee against an expected slippage/delay savings estimate of +2.40 USDC within your ${workspace.policy.maxIntelligenceBudgetUsdc} USDC intelligence cap. Note: EVSI does not settle tokens until backend execution is enabled.`,
      evidenceRefs: ["demo-ev-x402"],
      action: { label: "Inspect Evidence Tab", href: "/app/intelligence/evidence" },
    };
  }

  if (q.includes("delay") || q.includes("recover") || q.includes("fail")) {
    return {
      role: "agent",
      objectiveId: objective.id,
      simulated: true,
      content: `Simulated Preview: Under the Objective-Level Recovery Engine, only verified destination Hedera USDC counts toward the ${target} goal. If cross-chain delivery exceeds the ${objective.deadlineIso} window, committed external funds are tracked at their verified chain location and remaining ${shortfall} shortfall triggers Hedera-local fallback or safe-halt before signature.`,
      evidenceRefs: ["demo-ev-mirror"],
    };
  }

  if (q.includes("constraint") || q.includes("prevent")) {
    return {
      role: "agent",
      objectiveId: objective.id,
      simulated: true,
      content: `Simulated Preview: Workspace policy sets max ${workspace.policy.maxPerOperationUsdc} USDC/op, ${workspace.policy.maxDailySpendUsdc} USDC/day, networks [${workspace.policy.allowedExecutionNetworks.join(", ")}], and human approval = ${workspace.policy.requireHumanApproval ? "Required" : "Relaxed"}. Additionally, frontend signing is intentionally disabled in Phase 03.04.`,
      action: { label: "Review Trust Center", href: "/app/trust" },
    };
  }

  return {
    role: "agent",
    objectiveId: objective.id,
    simulated: true,
    content: `Simulated Preview: Against target ${target} on ${objective.targetNetwork}, eligible Hedera USDC is ${avail} leaving a ${shortfall} shortfall. ${
      hasUnichain
        ? "A Mixed route combines SaucerSwap local swap with bounded Unichain sourcing to reduce slippage; estimate only — awaits authorization."
        : "With Unichain unconfigured, Hedera-local SaucerSwap swap is the primary eligible path."
    }`,
    evidenceRefs: ["demo-ev-mirror"],
  };
}

export function buildIntelligenceWorkspaceModel(params: {
  workspace: TreasuryWorkspace;
  wallets: ConnectedWallet;
  hederaInspection: HederaAccountInspection | null;
  unichainInspection: UnichainAccountInspection | null;
  selectedObjectiveId: string | null;
  storedObjectives?: StoredFinancialObjective[];
  trustRevokedIdentities?: string[];
  serverReady?: boolean;
}): IntelligenceWorkspaceModel {
  const {
    workspace,
    wallets,
    hederaInspection,
    unichainInspection,
    selectedObjectiveId,
    storedObjectives = [],
    trustRevokedIdentities = [],
    serverReady = false,
  } = params;

  const isX402Revoked = trustRevokedIdentities.some(
    (id) => id.toLowerCase().includes("ens-unverified.example")
  );

  const userObjectives = getObjectivesForWorkspace(
    workspace,
    storedObjectives,
    false
  ).map(toFinancialObjective);

  const hederaNet = HEDERA_NETWORKS[workspace.environment];
  const unichainEnv = workspace.externalFundingEnvironment ?? "unichain-sepolia";
  const unichainNet = UNICHAIN_NETWORKS[unichainEnv];
  const hasUnichain = Boolean(workspace.externalFundingAccountAddress);
  const allowsCrossChain =
    hasUnichain &&
    workspace.policy.allowCrossChainFunding &&
    workspace.policy.allowedExecutionNetworks.includes("unichain");

  if (workspace.mode === "demo") {
    const availHederaMicro = BigInt(20_000_000); // $20.00 verified simulation settlement
    const extUnichainMicro = hasUnichain ? BigInt(240_000_000) : null;

    const objectives: FinancialObjective[] = [
      ...userObjectives,
      {
        id: "demo-obj-shortfall",
        name: "Cover 80.00 USDC Hedera Settlement Window",
        amountMicro: BigInt(80_000_000),
        asset: "USDC",
        targetNetwork: hederaNet.name,
        deadlineIso: "T+4h (Simulated)",
        status: "awaiting_authorization",
        progressLabel: "25% eligible settlement covered",
      },
      {
        id: "demo-obj-floor",
        name: "Replenish 100.00 USDC Reserve Floor",
        amountMicro: BigInt(100_000_000),
        asset: "USDC",
        targetNetwork: hederaNet.name,
        deadlineIso: "T+24h (Simulated)",
        status: "planning",
        progressLabel: "20% eligible settlement covered",
      },
    ];

    const selected =
      objectives.find((o) => o.id === selectedObjectiveId) ?? objectives[0];
    const shortfall =
      selected.asset === "USDC"
        ? (computeLiquidityShortfallMicro({
            availableMicro: availHederaMicro,
            reservedMicro: ZERO,
            obligationsMicro: selected.amountMicro,
          }) ?? ZERO)
        : ZERO;

    const timeline: IntelligenceTimelineEvent[] = [
      {
        id: "tl-anticipate",
        stage: "anticipate",
        stageLabel: "Anticipate",
        title: "Detected upcoming settlement shortfall",
        description: `Hedera eligible liquidity is ${formatMicroUsd(availHederaMicro)} against ${formatMicroUsd(selected.amountMicro)} obligation (${formatMicroUsd(shortfall)} gap).`,
        timestampIso: workspace.updatedAt,
        status: "completed",
        objectiveId: selected.id,
        modules: ["01 Dynamic Liquidity Horizon"],
        evidenceRefs: ["demo-ev-mirror"],
      },
      {
        id: "tl-investigate",
        stage: "investigate",
        stageLabel: "Investigate",
        title: "Evaluated cross-chain evidence economics",
        description: `Compared read-only pool depth vs intelligence budget cap (${workspace.policy.maxIntelligenceBudgetUsdc} USDC).`,
        timestampIso: workspace.updatedAt,
        status: "completed",
        objectiveId: selected.id,
        modules: ["05 Contextual Evidence Intelligence", "07 Intelligence Portfolio Optimizer"],
        evidenceRefs: ["demo-ev-x402"],
      },
      {
        id: "tl-construct",
        stage: "construct",
        stageLabel: "Construct",
        title: hasUnichain ? "Synthesized candidate Hedera + Unichain routes" : "Qualified Hedera-local liquidity routes",
        description: hasUnichain
          ? "Evaluated SaucerSwap local settlement, cross-chain Unichain sourcing, and split execution."
          : "Evaluated local Hedera HTS / SaucerSwap conversion within policy allowlist.",
        timestampIso: workspace.updatedAt,
        status: "completed",
        objectiveId: selected.id,
        modules: ["02 Capability Qualification Engine"],
        evidenceRefs: [],
      },
      {
        id: "tl-challenge",
        stage: "challenge",
        stageLabel: "Challenge",
        title: "Simulated worst-case slippage & relay stress",
        description: "Deterministic stress check highlights cross-chain relay latency tail risk against deadline.",
        timestampIso: workspace.updatedAt,
        status: "completed",
        objectiveId: selected.id,
        modules: ["03 Adversarial Financial Digital Twin", "06 Financial Debate & Proof Engine"],
        evidenceRefs: ["demo-ev-x402"],
      },
      {
        id: "tl-verify",
        stage: "verify",
        stageLabel: "Verify",
        title: "Checked hard spending & network boundaries",
        description: `Requires explicit authorization under ${workspace.policy.maxPerOperationUsdc} USDC/op cap.`,
        timestampIso: null,
        status: selected.status === "awaiting_authorization" ? "active" : "pending",
        objectiveId: selected.id,
        modules: ["06 Financial Debate & Proof Engine"],
        evidenceRefs: [],
      },
      {
        id: "tl-execute",
        stage: "execute",
        stageLabel: "Execute",
        title: "Awaiting backend signer & authorization",
        description: "No transactions submitted; Phase 03.04 interface operates in read-only simulation.",
        timestampIso: null,
        status: "pending",
        objectiveId: selected.id,
        modules: ["02 Capability Qualification Engine"],
        evidenceRefs: [],
      },
      {
        id: "tl-recover",
        stage: "recover",
        stageLabel: "Recover",
        title: "Recovery standby rule armed",
        description: "Monitors committed capital location; unsettled source swaps never count toward goal completion.",
        timestampIso: null,
        status: "pending",
        objectiveId: selected.id,
        modules: ["04 Objective-Level Recovery Engine"],
        evidenceRefs: [],
      },
      {
        id: "tl-evaluate",
        stage: "evaluate",
        stageLabel: "Evaluate",
        title: "Post-settlement regret & calibration",
        description: "Deferred until finalized Hedera destination receipt is verified.",
        timestampIso: null,
        status: "pending",
        objectiveId: selected.id,
        modules: ["08 Decision Regret Engine", "09 Adaptive Financial World Model"],
        evidenceRefs: [],
      },
    ];

    const decision: DecisionSummary = {
      strategyId: allowsCrossChain ? "strat-mixed" : "strat-hedera-local",
      strategyName: allowsCrossChain
        ? "Mixed Route: SaucerSwap + Unichain Split (Simulated Estimate)"
        : "Hedera-Local Settlement Route (Simulated Estimate)",
      objectiveId: selected.id,
      justification: allowsCrossChain
        ? `Sample evaluation selects split execution to limit single-pool price impact while closing the ${formatMicroUsd(shortfall)} Hedera shortfall before deadline.`
        : `Cross-chain sourcing is disabled or unconfigured; local ${hederaNet.shortName} funding keeps settlement atomic within one chain.`,
      constraints: [
        `Max per operation: ${workspace.policy.maxPerOperationUsdc} USDC`,
        `Max daily spend: ${workspace.policy.maxDailySpendUsdc} USDC`,
        workspace.policy.requireHumanApproval
          ? "Explicit human authorization required"
          : "Bounded policy limits",
        "Zero autonomous transactions permitted in Phase 03.04",
      ],
      estimatedCostLabel: allowsCrossChain ? "~0.96 USDC (Estimate)" : "~0.44 USDC (Estimate)",
      estimatedDeliveryLabel: allowsCrossChain ? "~140s - 420s (Estimate)" : "~42s (Estimate)",
      uncertainty: allowsCrossChain
        ? "Cross-chain relay finality variance could exceed tight settlement windows."
        : "SaucerSwap local pool depth fluctuation near deadline.",
      verificationStatus: "simulated",
      invalidationConditions: [
        "Hedera destination USDC shortfall drops to $0.00 before authorization",
        "Relay delay estimate exceeds remaining deadline margin",
        "Workspace settlement account changes or disconnects",
      ],
      isEstimate: true,
      modules: [
        "02 Capability Qualification Engine",
        "03 Adversarial Financial Digital Twin",
        "06 Financial Debate & Proof Engine",
      ],
    };

    const strategies: StrategyCandidatePreview[] = [
      {
        id: "strat-hedera-local",
        kind: "hedera_local",
        label: "Hedera-Local Funding (SaucerSwap)",
        status: "simulated",
        estimatedCostLabel: "~0.44 USDC (Estimate)",
        estimatedTimeLabel: "~42s (Estimate)",
        constraints: ["Atomic Hedera settlement", "Subject to local HBAR -> USDC depth"],
      },
      {
        id: "strat-cross-chain",
        kind: "cross_chain_sourcing",
        label: `Cross-Chain Sourcing (${unichainNet.shortName} -> Hedera)`,
        status: !hasUnichain
          ? "not_configured"
          : !allowsCrossChain
            ? "blocked"
            : "simulated",
        estimatedCostLabel: hasUnichain ? "~1.18 USDC (Estimate)" : "Unavailable",
        estimatedTimeLabel: hasUnichain ? "~360s - 790s (Estimate)" : "—",
        constraints: !hasUnichain
          ? ["No Unichain sourcing wallet configured"]
          : !allowsCrossChain
            ? ["Blocked by workspace cross-chain policy setting"]
            : ["Unconfirmed relay never counts as completed Hedera settlement"],
      },
      {
        id: "strat-mixed",
        kind: "mixed",
        label: "Mixed Funding (Hedera + Unichain Split)",
        status: allowsCrossChain ? "simulated" : "blocked",
        estimatedCostLabel: allowsCrossChain ? "~0.96 USDC (Estimate)" : "Blocked",
        estimatedTimeLabel: allowsCrossChain ? "~140s - 420s (Estimate)" : "—",
        constraints: allowsCrossChain
          ? ["Limits local slippage via partial sourcing"]
          : ["Requires cross-chain execution policy enabled"],
      },
    ];

    const evidence: EvidenceReference[] = [
      {
        id: "demo-ev-mirror",
        source: `Hedera Mirror Snapshot (${hederaNet.shortName})`,
        providerIdentity: workspace.settlementAccountId,
        ensStatus: "simulated",
        timestampIso: workspace.updatedAt,
        freshnessLabel: "Simulated baseline",
        verificationStatus: "simulated",
        applicability: `Confirms ${formatMicroUsd(availHederaMicro)} simulated eligible Hedera USDC`,
        relatedDecisionId: decision.strategyId,
      },
      {
        id: "demo-ev-x402",
        source: "Market Depth Probe (Sample Schema)",
        providerIdentity: "ens-unverified.example (Simulated)",
        ensStatus: "unverified",
        timestampIso: workspace.updatedAt,
        freshnessLabel: isX402Revoked
          ? "REVOKED in Trust Center"
          : "Sample · ENSv2 live check pending Phase 06",
        verificationStatus: isX402Revoked ? "unverified" : "simulated",
        applicability: isX402Revoked
          ? "Provider revoked — unexecuted cross-chain strategies require re-evaluation"
          : "Illustrates EVSI information acquisition schema without live x402 charge",
        relatedDecisionId: decision.strategyId,
      },
    ];

    const acquisitions: InformationAcquisitionItem[] = [
      {
        id: "demo-acq-1",
        informationGap: "Cross-chain relay delay tail distribution",
        proposedProvider: "Unverified Sample Probe (Simulated)",
        purchaseCostUsdc: "0.12 USDC (Simulated)",
        expectedValueUsdc: "+2.40 USDC (Simulated EVSI)",
        assumptions: [
          "Obligation deadline sensitivity under 15 minutes",
          "Alternative Hedera-local route remains solvent",
        ],
        remainingBudgetUsdc: `${workspace.policy.maxIntelligenceBudgetUsdc} USDC cap`,
        status: "simulated_acquired",
        simulated: true,
      },
    ];

    const execution: ExecutionSummary = {
      objectiveId: selected.id,
      status: "awaiting_authorization",
      txReferences: [],
      hcsAuditRef: null,
      committedCapitalLocation: `${hederaNet.shortName} (${workspace.settlementAccountId})`,
      verifiedDestinationSettlementMicro: availHederaMicro,
      actualCostLabel: null,
      recoveryStatus: "Standby — no execution initiated",
      destinationSettled: false,
    };

    const authorizationRequest: AuthorizationRequest = {
      id: `auth-${selected.id}`,
      objectiveId: selected.id,
      proposedAction: `Simulated preview only: Close ${formatMicroUsd(shortfall)} settlement gap for "${selected.name}"`,
      estimatedSpendUsdc: decision.estimatedCostLabel,
      constraints: decision.constraints,
      canAuthorizeInClient: false,
      unavailableReason:
        "Delegated execution & wallet signing authorization will be connected in later phases. Wallet connection alone cannot move funds.",
    };

    const initialMessages: AgentMessage[] = [
      {
        id: "msg-demo-1",
        role: "agent",
        objectiveId: selected.id,
        simulated: true,
        timestampIso: workspace.updatedAt,
        content: `Simulated Preview: Monitoring "${selected.name}" (${targetLabel(selected)} target on ${hederaNet.shortName}). Eligible Hedera liquidity is ${formatMicroUsd(availHederaMicro)}, leaving a ${formatMicroUsd(shortfall)} shortfall. Ask any objective question below to inspect deterministic explanations.`,
        evidenceRefs: ["demo-ev-mirror"],
      },
    ];

    return {
      isDemo: true,
      agentAvailability: "simulated_preview",
      hederaStatus: "simulated",
      unichainStatus: hasUnichain ? "simulated" : "not_configured",
      availableSettlementUsdcMicro: availHederaMicro,
      availableHederaHbarTinybars: BigInt("84250000000"),
      availableNativeHbarLabel: "842.50 HBAR",
      externalUnichainUsdcMicro: extUnichainMicro,
      objectives,
      selectedObjective: selected,
      remainingShortfallMicro: shortfall,
      timeline,
      decision,
      strategies,
      evidence,
      acquisitions,
      execution,
      authorizationRequest,
      initialMessages,
    };
  }

  // LIVE WALLET MODE — STRICT NON-FABRICATION STATE
  const hederaStatus: QueryDataStatus = hederaInspection?.status ?? "loading";
  const unichainStatus: QueryDataStatus | "not_configured" = !hasUnichain
    ? "not_configured"
    : unichainInspection?.status ?? "loading";

  const availHederaMicro =
    hederaInspection?.status === "ready"
      ? parseBaseUnits(hederaInspection.usdcBaseUnits)
      : null;

  const extUnichainMicro =
    hasUnichain && unichainInspection?.status === "ready"
      ? parseBaseUnits(unichainInspection.usdcBaseUnits)
      : null;

  const availHederaTinybars =
    hederaInspection?.status === "ready"
      ? parseBaseUnits(hederaInspection.hbarTinybars)
      : null;

  const objectives: FinancialObjective[] = userObjectives;
  const nowMs = Date.now();
  const isOpenUnexpired = (o: FinancialObjective) =>
    ["created", "investigating", "planning", "verifying", "awaiting_authorization", "executing", "recovering"].includes(o.status) &&
    Date.parse(o.deadlineIso) > nowMs;
  const selectedObjective =
    objectives.find((o) => o.id === selectedObjectiveId) ??
    objectives.find(isOpenUnexpired) ??
    objectives[0] ??
    null;

  const remainingShortfallMicro =
    selectedObjective === null
      ? null
      : computeLiquidityShortfallMicro({
          availableMicro:
            selectedObjective.asset === "HBAR"
              ? availHederaTinybars
              : availHederaMicro,
          reservedMicro: ZERO,
          obligationsMicro: selectedObjective.amountMicro,
        });

  const evidence: EvidenceReference[] = [];
  if (hederaInspection?.fetchedAt) {
    evidence.push({
      id: `live-ev-hedera-${hederaInspection.fetchedAt}`,
      source: `Hedera Mirror Node (${hederaNet.shortName})`,
      providerIdentity: workspace.settlementAccountId,
      ensStatus: "not_checked",
      timestampIso: hederaInspection.fetchedAt,
      freshnessLabel:
        hederaInspection.status === "ready"
          ? "Verified read-only snapshot"
          : "Query incomplete",
      verificationStatus:
        hederaInspection.status === "ready" ? "verified" : "unverified",
      applicability:
        availHederaMicro !== null
          ? `Observed ${formatMicroUsd(availHederaMicro)} finalized Hedera USDC`
          : hederaInspection.error ?? "Balance could not be verified",
      relatedDecisionId: null,
    });
  }

  if (hasUnichain && unichainInspection?.fetchedAt) {
    evidence.push({
      id: `live-ev-unichain-${unichainInspection.fetchedAt}`,
      source: `Unichain Public RPC (${unichainNet.shortName})`,
      providerIdentity: workspace.externalFundingAccountAddress ?? "",
      ensStatus: "not_checked",
      timestampIso: unichainInspection.fetchedAt,
      freshnessLabel:
        unichainInspection.status === "ready"
          ? "Verified read-only snapshot"
          : "RPC unavailable",
      verificationStatus:
        unichainInspection.status === "ready" ? "verified" : "unverified",
      applicability:
        extUnichainMicro !== null
          ? `Observed ${formatMicroUsd(extUnichainMicro)} on sourcing wallet (excludes Hedera liquidity)`
          : unichainInspection.error ?? "Sourcing balance unavailable",
      relatedDecisionId: null,
    });
  }

  const strategies: StrategyCandidatePreview[] = [
    {
      id: "live-strat-hedera-local",
      kind: "hedera_local",
      label: `Hedera-Local Funding (${hederaNet.shortName})`,
      status:
        workspace.policy.allowedExecutionNetworks.includes("hedera") &&
        hederaInspection?.status === "ready"
          ? "standby"
          : "blocked",
      estimatedCostLabel: "Requires Strategy Lab",
      estimatedTimeLabel: "Pending objective",
      constraints: [
        "Hedera enabled in workspace allowlist",
        hederaInspection?.usdcAssociated === false
          ? "Target account lacks HTS USDC association"
          : "Awaiting Phase 03.05 objective target",
      ],
    },
    {
      id: "live-strat-cross-chain",
      kind: "cross_chain_sourcing",
      label: `Cross-Chain Sourcing (${unichainNet.shortName} -> Hedera)`,
      status: !hasUnichain
        ? "not_configured"
        : !allowsCrossChain
          ? "blocked"
          : "standby",
      estimatedCostLabel: "Requires EVSI / quote",
      estimatedTimeLabel: "Pending objective",
      constraints: !hasUnichain
        ? ["Optional Unichain sourcing wallet not linked"]
        : !allowsCrossChain
          ? ["Cross-chain funding disabled in workspace policy"]
          : ["Requires objective & Digital Twin check"],
    },
    {
      id: "live-strat-mixed",
      kind: "mixed",
      label: "Mixed Funding (Local + Sourcing Split)",
      status: allowsCrossChain ? "standby" : "blocked",
      estimatedCostLabel: "Requires synthesis",
      estimatedTimeLabel: "Pending objective",
      constraints: [
        allowsCrossChain
          ? "Awaiting financial objective & routing backend"
          : "Requires cross-chain execution policy enabled",
      ],
    },
  ];

  // Honest genuine timeline for newly created live objectives (zero fabricated AI progress)
  const timeline: IntelligenceTimelineEvent[] = selectedObjective
    ? [
        {
          id: `live-tl-created-${selectedObjective.id}`,
          stage: "anticipate",
          stageLabel: "Created",
          title: `Objective "${selectedObjective.name}" persisted`,
          description: `Target: ${formatObjectiveAmount(selectedObjective)} on ${hederaNet.shortName} by ${formatObjectiveDeadline(selectedObjective.deadlineIso)}.`,
          timestampIso:
            selectedObjective.stored?.createdAt ?? workspace.updatedAt,
          status: "completed",
          objectiveId: selectedObjective.id,
          modules: ["01 Dynamic Liquidity Horizon"],
          evidenceRefs: evidence.map((e) => e.id),
        },
        {
          id: `live-tl-pending-${selectedObjective.id}`,
          stage: "investigate",
          stageLabel: "Investigate",
          title: "Awaiting agent reasoning backend",
          description:
            "Autonomous investigation and strategy generation activate once the backend reasoning service is connected.",
          timestampIso: null,
          status: "pending",
          objectiveId: selectedObjective.id,
          modules: ["05 Contextual Evidence Intelligence"],
          evidenceRefs: [],
        },
      ]
    : [];

  const initialMessages: AgentMessage[] = [
    {
      id: "live-sys-status",
      role: "system",
      objectiveId: selectedObjective?.id ?? null,
      timestampIso: workspace.updatedAt,
      content: `${
        serverReady
          ? selectedObjective
            ? `Intelligence Engine is ready for "${selectedObjective.name}". Run analysis or ask a question about strategies, risks, or execution.`
            : "Intelligence Engine is ready. Create a financial objective or describe your liquidity goal below to begin."
          : selectedObjective
            ? `Objective "${selectedObjective.name}" is saved and waiting on the backend reasoning service. `
            : "Autonomous agent reasoning backend is not yet connected. Create a financial objective to queue it for future investigation. "
      }${
        wallets.hedera.connected
          ? ` Read-only wallet session (${wallets.hedera.accountId}) grants zero execution authority.`
          : ""
      }`,
      action: { label: "New Objective", href: "/app/intelligence/objectives/new" },
    },
  ];

  const authorizationRequest: AuthorizationRequest | null = selectedObjective?.stored
    ? {
        id: `auth-req-${selectedObjective.id}`,
        objectiveId: selectedObjective.id,
        proposedAction: `Awaiting investigation before authorization (${formatObjectiveAmount(selectedObjective)})`,
        estimatedSpendUsdc: `Up to ${selectedObjective.stored.constraints.maxCapitalExpenditureUsdc} USDC cap`,
        constraints: [
          `Max execution cost: ${selectedObjective.stored.constraints.maxExecutionCostUsdc} USDC`,
          `Intel budget: ${selectedObjective.stored.constraints.maxIntelligenceBudgetUsdc} USDC`,
          selectedObjective.stored.constraints.requireHumanApproval
            ? "Human approval required"
            : "Policy-bounded",
        ],
        canAuthorizeInClient: false,
        unavailableReason:
          "Execution authorization unavailable until strategy verification and backend signing are active.",
      }
    : null;

  const availableNativeHbarLabel =
    hederaInspection?.status === "ready" && hederaInspection.hbarBalance !== null
      ? `${hederaInspection.hbarBalance} HBAR`
      : null;

  return {
    isDemo: false,
    agentAvailability: serverReady ? "live_ready" : "backend_unavailable",
    hederaStatus,
    unichainStatus,
    availableSettlementUsdcMicro: availHederaMicro,
    availableHederaHbarTinybars: availHederaTinybars,
    availableNativeHbarLabel,
    externalUnichainUsdcMicro: extUnichainMicro,
    objectives,
    selectedObjective,
    remainingShortfallMicro,
    timeline,
    decision: null,
    strategies,
    evidence,
    acquisitions: [],
    execution: {
      objectiveId: selectedObjective?.id ?? null,
      status: "awaiting_authorization",
      txReferences: [],
      hcsAuditRef: null,
      committedCapitalLocation: `${hederaNet.shortName} (${workspace.settlementAccountId})`,
      verifiedDestinationSettlementMicro: availHederaMicro,
      actualCostLabel: null,
      recoveryStatus: selectedObjective
        ? "Awaiting agent investigation"
        : "No active execution run",
      destinationSettled: false,
    },
    authorizationRequest,
    initialMessages,
  };
}

function targetLabel(obj: FinancialObjective): string {
  return `${formatMicroUsd(obj.amountMicro)} ${obj.asset}`;
}
