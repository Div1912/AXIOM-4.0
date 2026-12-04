export type ScenarioId =
  | "normal"
  | "reduced-liquidity"
  | "delayed-delivery"
  | "revoked-provider";

export type StrategyId = "local" | "cross-chain" | "mixed";

export type ExecutionStatus =
  | "SELECTED"
  | "STANDBY"
  | "REJECTED"
  | "SAFELY HALTED";

export interface CostBreakdownItem {
  label: string;
  amountUsdc: number;
}

export interface StrategyEvaluation {
  strategyId: StrategyId;
  name: string;
  shortLabel: string;
  routeSummary: string;
  status: ExecutionStatus;
  executionCostUsdc: number;
  costBreakdown: CostBreakdownItem[];
  deliverySeconds: number;
  deliveryLabel: string;
  slippagePct: number;
  shortfallCoveredUsdc: number;
  localAllocationUsdc: number;
  crossChainAllocationUsdc: number;
  x402QueryCostUsdc: number;
  evsiGainUsdc: number;
  infoRequirement: string;
  constraints: {
    slippagePass: boolean;
    deadlinePass: boolean;
    authPass: boolean;
    budgetPass: boolean;
  };
  ensProvider: {
    name: string;
    status: "ACTIVE" | "REVOKED";
  };
  decisionReason: string;
  trajectoryUsdc: number[]; // 21 deterministic points from T-10m (index 0) to T-0m (index 20)
}

export interface LifecycleStageTrace {
  step: string;
  state: "COMPLETE" | "WARNING" | "HALTED";
  summary: string;
}

export interface ScenarioDefinition {
  id: ScenarioId;
  label: string;
  tag: string;
  conditionSummary: string;
  recommendedStrategy: StrategyId;
  decisionExplanation: string;
  lifecycleTrace: LifecycleStageTrace[];
  strategies: Record<StrategyId, StrategyEvaluation>;
}

export const TREASURY_OBJECTIVE = {
  targetNetwork: "Hedera",
  requiredBalanceUsdc: 100.0,
  existingBalanceUsdc: 20.0,
  shortfallUsdc: 80.0,
  deadlineSeconds: 600,
  deadlineLabel: "10m 00s",
  maxSlippagePct: 1.5,
  maxTotalSpendUsdc: 102.0,
} as const;

export const SCENARIOS: Record<ScenarioId, ScenarioDefinition> = {
  normal: {
    id: "normal",
    label: "Normal market",
    tag: "BASELINE",
    conditionSummary:
      "SaucerSwap HBAR/USDC pool depth is deep; Unichain Uniswap quotes are tight; ENSv2 evidence providers carry valid attestations.",
    recommendedStrategy: "local",
    decisionExplanation:
      "AXIOM selects Local Hedera Funding (0.44 USDC total cost, 42s settlement). Because local pool reserves are fresh and EVSI for external telemetry (0.04 USDC) falls below the 0.12 USDC x402 query fee, AXIOM rationally skips paid information acquisition.",
    lifecycleTrace: [
      {
        step: "Discover capital",
        state: "COMPLETE",
        summary: "Found 20.00 USDC on Hedera + HBAR reserve + Unichain USDC.",
      },
      {
        step: "Identify uncertainty",
        state: "COMPLETE",
        summary: "Local depth variance +/- 0.11%; relay variance +/- 35s.",
      },
      {
        step: "Evaluate information",
        state: "COMPLETE",
        summary: "EVSI (0.04 USDC) < x402 fee (0.12 USDC): skip paid probe.",
      },
      {
        step: "Construct strategy",
        state: "COMPLETE",
        summary: "Local SaucerSwap path minimizes cost & clears 10m window.",
      },
      {
        step: "Verify",
        state: "COMPLETE",
        summary: "Adversarial Twin confirms 0.23% slippage <= 1.50% guardrail.",
      },
      {
        step: "Execute or safely stop",
        state: "COMPLETE",
        summary: "Simulated settlement ready for HCS record & execution.",
      },
    ],
    strategies: {
      local: {
        strategyId: "local",
        name: "Local Hedera Funding",
        shortLabel: "Local (Hedera)",
        routeSummary: "Hedera HBAR -> SaucerSwap -> 80.00 USDC",
        status: "SELECTED",
        executionCostUsdc: 0.44,
        costBreakdown: [
          { label: "SaucerSwap pool fee (0.30%)", amountUsdc: 0.24 },
          { label: "Simulated price impact (0.23%)", amountUsdc: 0.18 },
          { label: "Hedera network fee", amountUsdc: 0.02 },
          { label: "x402 EVSI query (skipped)", amountUsdc: 0.0 },
        ],
        deliverySeconds: 42,
        deliveryLabel: "42s",
        slippagePct: 0.23,
        shortfallCoveredUsdc: 80.0,
        localAllocationUsdc: 80.0,
        crossChainAllocationUsdc: 0.0,
        x402QueryCostUsdc: 0.0,
        evsiGainUsdc: 0.04,
        infoRequirement: "On-ledger reserve quote sufficient (EVSI < 0.12 USDC)",
        constraints: {
          slippagePass: true,
          deadlinePass: true,
          authPass: true,
          budgetPass: true,
        },
        ensProvider: { name: "oracle.liquidity.hedera.eth", status: "ACTIVE" },
        decisionReason:
          "Lowest total execution cost (0.44 USDC) and single-network finality in 42s.",
        trajectoryUsdc: [
          20, 20, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100,
          100, 100, 100, 100, 100, 100, 100,
        ],
      },
      "cross-chain": {
        strategyId: "cross-chain",
        name: "Cross-Chain Funding",
        shortLabel: "Cross-Chain (Unichain)",
        routeSummary: "Unichain Uniswap -> Proposed Transfer Route -> Hedera USDC",
        status: "STANDBY",
        executionCostUsdc: 1.06,
        costBreakdown: [
          { label: "Unichain Uniswap swap + gas", amountUsdc: 0.09 },
          { label: "Proposed cross-chain transfer fee", amountUsdc: 0.85 },
          { label: "x402 relay latency probe", amountUsdc: 0.12 },
        ],
        deliverySeconds: 285,
        deliveryLabel: "4m 45s",
        slippagePct: 0.08,
        shortfallCoveredUsdc: 80.0,
        localAllocationUsdc: 0.0,
        crossChainAllocationUsdc: 80.0,
        x402QueryCostUsdc: 0.12,
        evsiGainUsdc: 0.28,
        infoRequirement: "x402 relay congestion & finalization attestation",
        constraints: {
          slippagePass: true,
          deadlinePass: true,
          authPass: true,
          budgetPass: true,
        },
        ensProvider: { name: "relay-telemetry.axiom.eth", status: "ACTIVE" },
        decisionReason:
          "Passes all constraints within 4m 45s, held on standby due to higher transfer fee.",
        trajectoryUsdc: [
          20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 100, 100, 100, 100, 100, 100,
          100, 100, 100, 100, 100,
        ],
      },
      mixed: {
        strategyId: "mixed",
        name: "Mixed Dual-Network",
        shortLabel: "Mixed (30 + 50 USDC)",
        routeSummary: "30 USDC SaucerSwap + 50 USDC Unichain Proposed Route",
        status: "STANDBY",
        executionCostUsdc: 0.99,
        costBreakdown: [
          { label: "Local 30 USDC SaucerSwap leg", amountUsdc: 0.16 },
          { label: "Cross-chain 50 USDC Unichain leg", amountUsdc: 0.71 },
          { label: "x402 dual-path telemetry", amountUsdc: 0.12 },
        ],
        deliverySeconds: 285,
        deliveryLabel: "4m 45s",
        slippagePct: 0.14,
        shortfallCoveredUsdc: 80.0,
        localAllocationUsdc: 30.0,
        crossChainAllocationUsdc: 50.0,
        x402QueryCostUsdc: 0.12,
        evsiGainUsdc: 0.19,
        infoRequirement: "x402 relay latency probe + local quote check",
        constraints: {
          slippagePass: true,
          deadlinePass: true,
          authPass: true,
          budgetPass: true,
        },
        ensProvider: { name: "oracle.liquidity.hedera.eth", status: "ACTIVE" },
        decisionReason:
          "Viable split route, unnecessary overhead while local liquidity stays deep.",
        trajectoryUsdc: [
          20, 20, 50, 50, 50, 50, 50, 50, 50, 50, 100, 100, 100, 100, 100, 100,
          100, 100, 100, 100, 100,
        ],
      },
    },
  },

  "reduced-liquidity": {
    id: "reduced-liquidity",
    label: "Reduced liquidity",
    tag: "DEPTH SHOCK",
    conditionSummary:
      "SaucerSwap HBAR/USDC pool depth contracted by 68%. Routing the full 80 USDC shortfall locally breaches the 1.50% slippage guardrail.",
    recommendedStrategy: "mixed",
    decisionExplanation:
      "Local-only funding violates the 1.50% slippage constraint (2.35%). AXIOM pays 0.12 USDC via x402 (EVSI +1.00 USDC net gain) for fresh Unichain depth and splits execution: 30 USDC locally under the slippage knee + 50 USDC via Unichain.",
    lifecycleTrace: [
      {
        step: "Discover capital",
        state: "COMPLETE",
        summary: "Detected 68% depth contraction on Hedera SaucerSwap pool.",
      },
      {
        step: "Identify uncertainty",
        state: "WARNING",
        summary: "80 USDC local swap impact spikes to 2.35% (>1.50% limit).",
      },
      {
        step: "Evaluate information",
        state: "COMPLETE",
        summary: "EVSI (1.12 USDC) > x402 fee (0.12 USDC): purchase Unichain quote.",
      },
      {
        step: "Construct strategy",
        state: "COMPLETE",
        summary: "Synthesized Mixed Split (30 USDC local + 50 USDC cross-chain).",
      },
      {
        step: "Verify",
        state: "COMPLETE",
        summary: "Blended slippage drops to 0.21%; settles in 4m 00s.",
      },
      {
        step: "Execute or safely stop",
        state: "COMPLETE",
        summary: "Local 30 USDC settles first; 50 USDC dispatched with HCS log.",
      },
    ],
    strategies: {
      local: {
        strategyId: "local",
        name: "Local Hedera Funding",
        shortLabel: "Local (Hedera)",
        routeSummary: "Hedera HBAR -> SaucerSwap -> 80.00 USDC",
        status: "REJECTED",
        executionCostUsdc: 2.14,
        costBreakdown: [
          { label: "SaucerSwap pool fee (0.30%)", amountUsdc: 0.24 },
          { label: "Simulated price impact (2.35%)", amountUsdc: 1.88 },
          { label: "Hedera network fee", amountUsdc: 0.02 },
        ],
        deliverySeconds: 42,
        deliveryLabel: "42s",
        slippagePct: 2.35,
        shortfallCoveredUsdc: 80.0,
        localAllocationUsdc: 80.0,
        crossChainAllocationUsdc: 0.0,
        x402QueryCostUsdc: 0.0,
        evsiGainUsdc: 1.12,
        infoRequirement: "Local quote breached 1.50% slippage limit",
        constraints: {
          slippagePass: false,
          deadlinePass: true,
          authPass: true,
          budgetPass: false,
        },
        ensProvider: { name: "oracle.liquidity.hedera.eth", status: "ACTIVE" },
        decisionReason:
          "Rejected by Proof Engine: 2.35% simulated slippage exceeds 1.50% policy bound.",
        trajectoryUsdc: [
          20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20,
          20, 20, 20, 20,
        ],
      },
      "cross-chain": {
        strategyId: "cross-chain",
        name: "Cross-Chain Funding",
        shortLabel: "Cross-Chain (Unichain)",
        routeSummary: "Unichain Uniswap -> Proposed Transfer Route -> Hedera USDC",
        status: "STANDBY",
        executionCostUsdc: 1.06,
        costBreakdown: [
          { label: "Unichain Uniswap swap + gas", amountUsdc: 0.09 },
          { label: "Proposed cross-chain transfer fee", amountUsdc: 0.85 },
          { label: "x402 depth & latency quote", amountUsdc: 0.12 },
        ],
        deliverySeconds: 285,
        deliveryLabel: "4m 45s",
        slippagePct: 0.08,
        shortfallCoveredUsdc: 80.0,
        localAllocationUsdc: 0.0,
        crossChainAllocationUsdc: 80.0,
        x402QueryCostUsdc: 0.12,
        evsiGainUsdc: 1.12,
        infoRequirement: "x402 Unichain tick depth + relay confirmation",
        constraints: {
          slippagePass: true,
          deadlinePass: true,
          authPass: true,
          budgetPass: true,
        },
        ensProvider: { name: "relay-telemetry.axiom.eth", status: "ACTIVE" },
        decisionReason:
          "Passes all guardrails, but carries 0.10 USDC higher fee than Mixed split.",
        trajectoryUsdc: [
          20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 100, 100, 100, 100, 100, 100,
          100, 100, 100, 100, 100,
        ],
      },
      mixed: {
        strategyId: "mixed",
        name: "Mixed Dual-Network",
        shortLabel: "Mixed (30 + 50 USDC)",
        routeSummary: "30 USDC SaucerSwap + 50 USDC Unichain Proposed Route",
        status: "SELECTED",
        executionCostUsdc: 0.96,
        costBreakdown: [
          { label: "Local 30 USDC SaucerSwap leg", amountUsdc: 0.23 },
          { label: "Cross-chain 50 USDC Unichain leg", amountUsdc: 0.61 },
          { label: "x402 depth & latency proof", amountUsdc: 0.12 },
        ],
        deliverySeconds: 240,
        deliveryLabel: "4m 00s",
        slippagePct: 0.21,
        shortfallCoveredUsdc: 80.0,
        localAllocationUsdc: 30.0,
        crossChainAllocationUsdc: 50.0,
        x402QueryCostUsdc: 0.12,
        evsiGainUsdc: 1.12,
        infoRequirement: "x402 depth proof acquired (0.12 USDC; net EVSI +1.00 USDC)",
        constraints: {
          slippagePass: true,
          deadlinePass: true,
          authPass: true,
          budgetPass: true,
        },
        ensProvider: { name: "oracle.liquidity.hedera.eth", status: "ACTIVE" },
        decisionReason:
          "Optimal response: keeps local leg below slippage knee and lowers relay fee.",
        trajectoryUsdc: [
          20, 20, 50, 50, 50, 50, 50, 50, 100, 100, 100, 100, 100, 100, 100,
          100, 100, 100, 100, 100, 100,
        ],
      },
    },
  },

  "delayed-delivery": {
    id: "delayed-delivery",
    label: "Delayed cross-chain delivery",
    tag: "LATENCY RISK",
    conditionSummary:
      "Proposed cross-chain transfer relay backlog pushes estimated arrival to 13m 10s (790s), breaching the 10-minute (600s) treasury obligation deadline.",
    recommendedStrategy: "local",
    decisionExplanation:
      "x402 queue telemetry (0.12 USDC query, EVSI +2.40 USDC penalty avoidance) catches relay congestion before dispatch. AXIOM rejects both cross-chain and mixed routes on deadline grounds and locks Local Hedera Funding (42s).",
    lifecycleTrace: [
      {
        step: "Discover capital",
        state: "COMPLETE",
        summary: "Unichain quote favorable, but relay queue depth elevated.",
      },
      {
        step: "Identify uncertainty",
        state: "WARNING",
        summary: "Transfer ETA variance expands to [540s, 860s] (tail risk > 600s).",
      },
      {
        step: "Evaluate information",
        state: "COMPLETE",
        summary: "x402 queue probe (0.12 USDC) confirms 790s median finality.",
      },
      {
        step: "Construct strategy",
        state: "COMPLETE",
        summary: "Eliminated cross-chain dependent routes; prioritized local finality.",
      },
      {
        step: "Verify",
        state: "COMPLETE",
        summary: "Local Hedera execution clears 42s << 600s deadline.",
      },
      {
        step: "Execute or safely stop",
        state: "COMPLETE",
        summary: "Dispatched Local Hedera swap; zero deadline miss exposure.",
      },
    ],
    strategies: {
      local: {
        strategyId: "local",
        name: "Local Hedera Funding",
        shortLabel: "Local (Hedera)",
        routeSummary: "Hedera HBAR -> SaucerSwap -> 80.00 USDC",
        status: "SELECTED",
        executionCostUsdc: 0.44,
        costBreakdown: [
          { label: "SaucerSwap pool fee (0.30%)", amountUsdc: 0.24 },
          { label: "Simulated price impact (0.23%)", amountUsdc: 0.18 },
          { label: "Hedera network fee", amountUsdc: 0.02 },
        ],
        deliverySeconds: 42,
        deliveryLabel: "42s",
        slippagePct: 0.23,
        shortfallCoveredUsdc: 80.0,
        localAllocationUsdc: 80.0,
        crossChainAllocationUsdc: 0.0,
        x402QueryCostUsdc: 0.12,
        evsiGainUsdc: 2.4,
        infoRequirement: "x402 relay probe verified cross-chain congestion (0.12 USDC)",
        constraints: {
          slippagePass: true,
          deadlinePass: true,
          authPass: true,
          budgetPass: true,
        },
        ensProvider: { name: "oracle.liquidity.hedera.eth", status: "ACTIVE" },
        decisionReason:
          "Only strategy guaranteeing deterministic arrival well inside the 10m deadline.",
        trajectoryUsdc: [
          20, 20, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100,
          100, 100, 100, 100, 100, 100, 100,
        ],
      },
      "cross-chain": {
        strategyId: "cross-chain",
        name: "Cross-Chain Funding",
        shortLabel: "Cross-Chain (Unichain)",
        routeSummary: "Unichain Uniswap -> Proposed Transfer Route -> Hedera USDC",
        status: "REJECTED",
        executionCostUsdc: 1.06,
        costBreakdown: [
          { label: "Unichain Uniswap swap + gas", amountUsdc: 0.09 },
          { label: "Proposed cross-chain transfer fee", amountUsdc: 0.85 },
          { label: "x402 relay queue probe", amountUsdc: 0.12 },
        ],
        deliverySeconds: 790,
        deliveryLabel: "13m 10s",
        slippagePct: 0.08,
        shortfallCoveredUsdc: 0.0,
        localAllocationUsdc: 0.0,
        crossChainAllocationUsdc: 80.0,
        x402QueryCostUsdc: 0.12,
        evsiGainUsdc: 2.4,
        infoRequirement: "Relay arrival 790s exceeds 600s deadline",
        constraints: {
          slippagePass: true,
          deadlinePass: false,
          authPass: true,
          budgetPass: true,
        },
        ensProvider: { name: "relay-telemetry.axiom.eth", status: "ACTIVE" },
        decisionReason:
          "Rejected before execution: 790s arrival breaches hard 600s settlement constraint.",
        trajectoryUsdc: [
          20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20,
          20, 20, 20, 20,
        ],
      },
      mixed: {
        strategyId: "mixed",
        name: "Mixed Dual-Network",
        shortLabel: "Mixed (30 + 50 USDC)",
        routeSummary: "30 USDC SaucerSwap + 50 USDC Unichain Proposed Route",
        status: "REJECTED",
        executionCostUsdc: 0.99,
        costBreakdown: [
          { label: "Local 30 USDC SaucerSwap leg", amountUsdc: 0.16 },
          { label: "Cross-chain 50 USDC Unichain leg", amountUsdc: 0.71 },
          { label: "x402 relay queue probe", amountUsdc: 0.12 },
        ],
        deliverySeconds: 790,
        deliveryLabel: "13m 10s",
        slippagePct: 0.14,
        shortfallCoveredUsdc: 30.0,
        localAllocationUsdc: 30.0,
        crossChainAllocationUsdc: 50.0,
        x402QueryCostUsdc: 0.12,
        evsiGainUsdc: 2.4,
        infoRequirement: "50 USDC leg fails 600s settlement deadline",
        constraints: {
          slippagePass: true,
          deadlinePass: false,
          authPass: true,
          budgetPass: true,
        },
        ensProvider: { name: "relay-telemetry.axiom.eth", status: "ACTIVE" },
        decisionReason:
          "Rejected: partial 50 USDC coverage would still leave Hedera treasury short at T-0m.",
        trajectoryUsdc: [
          20, 20, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50,
          50, 50, 50, 50,
        ],
      },
    },
  },

  "revoked-provider": {
    id: "revoked-provider",
    label: "Revoked evidence provider",
    tag: "ENSv2 REVOKED",
    conditionSummary:
      "ENSv2 resolver returns REVOKED status on the authorized liquidity & telemetry attestor key. Execution cannot verify fresh quotes against tampering or staleness.",
    recommendedStrategy: "local",
    decisionExplanation:
      "AXIOM refuses blind execution. When ENSv2 provider authorization is revoked and no secondary attested feed exists within policy, the Financial Debate and Proof Engine triggers a deterministic SAFELY HALTED state and escalates for human approval.",
    lifecycleTrace: [
      {
        step: "Discover capital",
        state: "COMPLETE",
        summary: "Capital located on Hedera (20 USDC + HBAR) and Unichain.",
      },
      {
        step: "Identify uncertainty",
        state: "WARNING",
        summary: "ENSv2 record check flags primary evidence key REVOKED.",
      },
      {
        step: "Evaluate information",
        state: "HALTED",
        summary: "x402 query blocked: provider unauthorized in ENSv2 registry.",
      },
      {
        step: "Construct strategy",
        state: "WARNING",
        summary: "Candidate strategies marked unverified under missing proof.",
      },
      {
        step: "Verify",
        state: "HALTED",
        summary: "Proof Engine fails authPass constraint across all routes.",
      },
      {
        step: "Execute or safely stop",
        state: "HALTED",
        summary: "SAFELY HALTED — HCS incident logged; awaiting provider rotation.",
      },
    ],
    strategies: {
      local: {
        strategyId: "local",
        name: "Local Hedera Funding",
        shortLabel: "Local (Hedera)",
        routeSummary: "Hedera HBAR -> SaucerSwap -> 80.00 USDC [UNVERIFIED]",
        status: "SAFELY HALTED",
        executionCostUsdc: 0.44,
        costBreakdown: [
          { label: "Estimated SaucerSwap fee", amountUsdc: 0.24 },
          { label: "Unverified impact estimate", amountUsdc: 0.18 },
          { label: "Hedera network fee", amountUsdc: 0.02 },
        ],
        deliverySeconds: 42,
        deliveryLabel: "Halted pre-sign",
        slippagePct: 0.23,
        shortfallCoveredUsdc: 0.0,
        localAllocationUsdc: 0.0,
        crossChainAllocationUsdc: 0.0,
        x402QueryCostUsdc: 0.0,
        evsiGainUsdc: 0.0,
        infoRequirement: "ENSv2 attestation REVOKED; fresh signature required",
        constraints: {
          slippagePass: true,
          deadlinePass: true,
          authPass: false,
          budgetPass: true,
        },
        ensProvider: { name: "oracle.liquidity.hedera.eth", status: "REVOKED" },
        decisionReason:
          "Deterministic safety stop: ENSv2 authorization revoked prior to quote verification.",
        trajectoryUsdc: [
          20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20,
          20, 20, 20, 20,
        ],
      },
      "cross-chain": {
        strategyId: "cross-chain",
        name: "Cross-Chain Funding",
        shortLabel: "Cross-Chain (Unichain)",
        routeSummary: "Unichain Uniswap -> Proposed Transfer Route [UNVERIFIED]",
        status: "SAFELY HALTED",
        executionCostUsdc: 1.06,
        costBreakdown: [
          { label: "Estimated Unichain swap", amountUsdc: 0.09 },
          { label: "Estimated transfer fee", amountUsdc: 0.85 },
          { label: "x402 probe blocked (revoked)", amountUsdc: 0.12 },
        ],
        deliverySeconds: 285,
        deliveryLabel: "Halted pre-sign",
        slippagePct: 0.08,
        shortfallCoveredUsdc: 0.0,
        localAllocationUsdc: 0.0,
        crossChainAllocationUsdc: 0.0,
        x402QueryCostUsdc: 0.0,
        evsiGainUsdc: 0.0,
        infoRequirement: "ENSv2 provider trust root revoked",
        constraints: {
          slippagePass: true,
          deadlinePass: true,
          authPass: false,
          budgetPass: true,
        },
        ensProvider: { name: "relay-telemetry.axiom.eth", status: "REVOKED" },
        decisionReason:
          "Safe halt: cross-chain relay status cannot be verified without active ENSv2 attestation.",
        trajectoryUsdc: [
          20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20,
          20, 20, 20, 20,
        ],
      },
      mixed: {
        strategyId: "mixed",
        name: "Mixed Dual-Network",
        shortLabel: "Mixed (30 + 50 USDC)",
        routeSummary: "Dual-network route [HALTED BY AUTH GUARDRAIL]",
        status: "SAFELY HALTED",
        executionCostUsdc: 0.99,
        costBreakdown: [
          { label: "Estimated local leg", amountUsdc: 0.16 },
          { label: "Estimated cross-chain leg", amountUsdc: 0.71 },
          { label: "x402 probe blocked (revoked)", amountUsdc: 0.12 },
        ],
        deliverySeconds: 285,
        deliveryLabel: "Halted pre-sign",
        slippagePct: 0.14,
        shortfallCoveredUsdc: 0.0,
        localAllocationUsdc: 0.0,
        crossChainAllocationUsdc: 0.0,
        x402QueryCostUsdc: 0.0,
        evsiGainUsdc: 0.0,
        infoRequirement: "Policy enforces hard stop on revoked ENSv2 evidence root",
        constraints: {
          slippagePass: true,
          deadlinePass: true,
          authPass: false,
          budgetPass: true,
        },
        ensProvider: { name: "oracle.liquidity.hedera.eth", status: "REVOKED" },
        decisionReason:
          "Safe halt: escalates to human signer rather than dispatching capital unverified.",
        trajectoryUsdc: [
          20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20,
          20, 20, 20, 20,
        ],
      },
    },
  },
};
