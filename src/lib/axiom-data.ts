export type ArchitectureTheme =
  | "Foresight"
  | "Reasoning"
  | "Execution and recovery"
  | "Learning";

export interface IntelligenceModule {
  id: string;
  number: string;
  name: string;
  theme: ArchitectureTheme;
  summary: string;
  technicalDetail: string;
  inputs: string[];
  outputs: string[];
  connectedTo: string[];
}

export const ARCHITECTURE_THEMES: ArchitectureTheme[] = [
  "Foresight",
  "Reasoning",
  "Execution and recovery",
  "Learning",
];

export const INTELLIGENCE_MODULES: IntelligenceModule[] = [
  {
    id: "dynamic-liquidity-horizon",
    number: "01",
    name: "Dynamic Liquidity Horizon",
    theme: "Foresight",
    summary:
      "Anticipates upcoming financial obligations and identifies when capital should be mobilized.",
    technicalDetail:
      "Continuously forecasts destination treasury balances against scheduled payouts, invoice expiries, and settlement cutoff windows. Triggers liquidity mobilization early enough to avoid late-stage slippage or congested cross-chain relays.",
    inputs: ["Treasury obligations", "On-chain balances", "Settlement deadlines"],
    outputs: ["Shortfall forecast", "Urgency horizon", "Mobilization window"],
    connectedTo: ["02", "07"],
  },
  {
    id: "capability-qualification-engine",
    number: "02",
    name: "Capability Qualification Engine",
    theme: "Execution and recovery",
    summary:
      "Determines which authorized financial tools are suitable for the current objective.",
    technicalDetail:
      "Filters Hedera SaucerSwap pools, Uniswap/Unichain routing paths, and cross-chain transfer adapters against active policy allowlists, minimum depth constraints, and contract permission boundaries before strategy synthesis begins.",
    inputs: ["Policy allowlist", "Protocol adapters", "Token/chain requirements"],
    outputs: ["Qualified tool graph", "Route candidate set"],
    connectedTo: ["03", "06"],
  },
  {
    id: "adversarial-financial-digital-twin",
    number: "03",
    name: "Adversarial Financial Digital Twin",
    theme: "Reasoning",
    summary:
      "Simulates financial strategies and actively searches for conditions that could cause them to fail.",
    technicalDetail:
      "Injects adversarial perturbations—liquidity contraction, relay latency tails, gas spikes, and stale quotes—into candidate routes to expose failure modes before a single signature is produced.",
    inputs: ["Candidate strategies", "Depth distributions", "Latency bounds"],
    outputs: ["Worst-case bounds", "Stress failure flags"],
    connectedTo: ["04", "06"],
  },
  {
    id: "objective-level-recovery-engine",
    number: "04",
    name: "Objective-Level Recovery Engine",
    theme: "Execution and recovery",
    summary:
      "Reconstructs financial strategies after partial execution, delays, or unexpected failures.",
    technicalDetail:
      "Tracks remaining shortfall state idempotently across chains. If one leg stalls or reverts, it recomputes a minimal completion plan around residual balances without duplicating settled transfers.",
    inputs: ["Partial execution receipts", "Remaining shortfall", "Time-to-deadline"],
    outputs: ["Recovery delta plan", "Safe-stop signal"],
    connectedTo: ["01", "08"],
  },
  {
    id: "contextual-evidence-intelligence",
    number: "05",
    name: "Contextual Evidence Intelligence",
    theme: "Foresight",
    summary:
      "Tracks evidence provenance, freshness, reliability, applicability, and dependent decisions.",
    technicalDetail:
      "Verifies ENSv2 provider attestations, signature timestamps, and revocation records. Invalidates any dependent strategy immediately when an evidence source expires or gets revoked.",
    inputs: ["ENSv2 records", "x402 responses", "Timestamp TTLs"],
    outputs: ["Provenance graph", "Provider trust status"],
    connectedTo: ["06", "07"],
  },
  {
    id: "financial-debate-and-proof-engine",
    number: "06",
    name: "Financial Debate and Proof Engine",
    theme: "Reasoning",
    summary:
      "Challenges proposed strategies and independently verifies financial assumptions and constraints.",
    technicalDetail:
      "Applies neuro-symbolic constraint solving against policy limits (max slippage, budget ceiling, deadline, provider auth). Requires explicit constructive proof—or refuses execution with a deterministic halt.",
    inputs: ["Twin stress scenarios", "Evidence proofs", "Policy constraints"],
    outputs: ["Verified plan proof", "Rejection rationale"],
    connectedTo: ["02", "04"],
  },
  {
    id: "intelligence-portfolio-optimizer",
    number: "07",
    name: "Intelligence Portfolio Optimizer",
    theme: "Reasoning",
    summary:
      "Uses EVSI to determine whether additional information is economically worthwhile.",
    technicalDetail:
      "Computes Expected Value of Sample Information (EVSI) against x402 query pricing. Dispatches paid x402 micro-payments only when reduced uncertainty yields strictly positive expected net treasury savings.",
    inputs: ["Uncertainty variance", "x402 price quote", "Potential penalty/slippage"],
    outputs: ["EVSI net score", "x402 payment authorization"],
    connectedTo: ["05", "06"],
  },
  {
    id: "decision-regret-engine",
    number: "08",
    name: "Decision Regret Engine",
    theme: "Learning",
    summary:
      "Evaluates past financial decisions against feasible alternatives using properly qualified counterfactual analysis.",
    technicalDetail:
      "Reads immutable Hedera Consensus Service (HCS) decision records alongside post-settlement market states to isolate genuine execution regret from unavoidable exogenous shocks.",
    inputs: ["HCS decision log", "Realized gas/slippage", "Counterfactual quotes"],
    outputs: ["Qualified regret score", "Attribution report"],
    connectedTo: ["09"],
  },
  {
    id: "adaptive-financial-world-model",
    number: "09",
    name: "Adaptive Financial World Model",
    theme: "Learning",
    summary:
      "Updates financial estimates using verified execution outcomes and historical experience.",
    technicalDetail:
      "Refines Bayesian priors for bridge relay distributions, SaucerSwap/Uniswap slippage curves, and oracle reliability across market regimes so future EVSI and horizon models improve continuously.",
    inputs: ["Regret attributions", "Verified HCS receipts", "Observed latencies"],
    outputs: ["Updated latency priors", "Calibrated slippage curves"],
    connectedTo: ["01", "07"],
  },
];

export interface LifecycleStage {
  index: number;
  title: string;
  moduleRef: string;
  headline: string;
  description: string;
  inputContract: string;
  outputContract: string;
}

export const LIFECYCLE_STAGES: LifecycleStage[] = [
  {
    index: 1,
    title: "Anticipate",
    moduleRef: "01 Dynamic Liquidity Horizon",
    headline: "Detect obligation before urgency turns into slippage.",
    description:
      "Scans destination treasury balances against upcoming obligations (e.g. 100 USDC due on Hedera in 10 minutes) and flags the exact 80 USDC shortfall early.",
    inputContract: "Obligation(100 USDC, Hedera, T-10m) - Balance(20 USDC)",
    outputContract: "ShortfallEvent(80.00 USDC, Horizon: 600s)",
  },
  {
    index: 2,
    title: "Investigate",
    moduleRef: "05 Contextual Evidence + 07 Portfolio Optimizer",
    headline: "Acquire paid telemetry only when EVSI exceeds query cost.",
    description:
      "Checks ENSv2 authorization on evidence feeds and computes EVSI. Pays via x402 only if deeper liquidity or relay telemetry lowers expected cost by more than the fee.",
    inputContract: "EVSI(route_uncertainty) vs x402_fee(0.12 USDC)",
    outputContract: "AttestedEvidence(ENSv2: ACTIVE, Freshness: 2s)",
  },
  {
    index: 3,
    title: "Construct",
    moduleRef: "02 Capability Qualification Engine",
    headline: "Synthesize local, cross-chain, and mixed paths.",
    description:
      "Generates candidate execution plans across qualified adapters: local SaucerSwap liquidity, external Uniswap/Unichain sourcing, or a bounded mixed split.",
    inputContract: "QualifiedAdapters[SaucerSwap, Uniswap/Unichain, Mixed]",
    outputContract: "CandidateSet(S1: Local, S2: Cross-Chain, S3: Mixed)",
  },
  {
    index: 4,
    title: "Challenge",
    moduleRef: "03 Digital Twin + 06 Debate & Proof Engine",
    headline: "Adversarially stress-test every assumption before signing.",
    description:
      "Simulates depth shock, relay tail latency, and provider revocation. Eliminates routes violating slippage or deadline bounds and verifies policy compliance.",
    inputContract: "StressMatrix(depth -68%, relay +500s, auth state)",
    outputContract: "ProofResult(Selected: S1 or S3 | Rejected | Safe Halt)",
  },
  {
    index: 5,
    title: "Execute",
    moduleRef: "Hedera Execution + HCS Evidence Log",
    headline: "Commit fresh-quote settlement with deterministic idempotency.",
    description:
      "Re-validates quote freshness immediately prior to dispatch, guards against duplicate nonces, executes authorized DeFi legs, and anchors rationale to HCS.",
    inputContract: "SignedPlan + FreshQuote(TTL < 15s) + NonceLock",
    outputContract: "SettlementReceipt + HCS_ConsensusTimestamp",
  },
  {
    index: 6,
    title: "Recover when necessary",
    moduleRef: "04 Objective-Level Recovery Engine",
    headline: "Adapt around partial fills or relay delays without panic.",
    description:
      "If an intermediate step partially executes or stalls, AXIOM recalculates remaining shortfall against remaining deadline—pivoting locally or halting safely.",
    inputContract: "PartialFill(30 USDC settled) + Residual(50 USDC)",
    outputContract: "RecoveryRoute(50 USDC remaining) or SafeStop",
  },
  {
    index: 7,
    title: "Evaluate",
    moduleRef: "08 Decision Regret Engine",
    headline: "Audit past judgment against feasible counterfactuals.",
    description:
      "Compares realized cost and timing stored in HCS against alternative routes that were actually feasible under policy constraints at decision time.",
    inputContract: "HCS_DecisionRecord + PostSettlementMarketState",
    outputContract: "QualifiedRegret(Delta_USDC, Attribution)",
  },
  {
    index: 8,
    title: "Improve",
    moduleRef: "09 Adaptive Financial World Model",
    headline: "Calibrate priors from verified on-chain experience.",
    description:
      "Feeds verified execution outcomes back into latency distributions, slippage curves, and provider reliability scores for future treasury cycles.",
    inputContract: "VerifiedOutcomes[] + ProviderReliabilityHistory",
    outputContract: "UpdatedPriors(SlippageModel_v4, RelayTail_v4)",
  },
];

export interface SecurityControl {
  id: string;
  title: string;
  mechanism: string;
  layer: "Authorization" | "Pre-Execution" | "Settlement & Audit";
}

export const SECURITY_CONTROLS: SecurityControl[] = [
  {
    id: "explicit-auth",
    title: "Explicit financial authorization",
    mechanism:
      "Scoped execution keys strictly constrained to pre-approved treasury vaults; zero unrestricted wallet access.",
    layer: "Authorization",
  },
  {
    id: "spending-limits",
    title: "Spending limits and intelligence budgets",
    mechanism:
      "Hard per-cycle capital caps (e.g. 100 USDC) and bounded x402 query allowances enforced independently of agent reasoning.",
    layer: "Authorization",
  },
  {
    id: "approved-contracts",
    title: "Approved smart contracts and capabilities",
    mechanism:
      "Only registered SaucerSwap, Uniswap/Unichain, and verified settlement adapters can enter candidate strategy graphs.",
    layer: "Authorization",
  },
  {
    id: "independent-verification",
    title: "Independent strategy verification",
    mechanism:
      "Neuro-symbolic Proof Engine evaluates strategies against deterministic policy invariants separately from synthesis.",
    layer: "Pre-Execution",
  },
  {
    id: "simulation-fresh-quote",
    title: "Transaction simulation and fresh quote validation",
    mechanism:
      "Pre-dispatch Digital Twin checks plus strict quote TTL verification block stale-price execution.",
    layer: "Pre-Execution",
  },
  {
    id: "ens-auth-revocation",
    title: "ENS provider authorization and revocation",
    mechanism:
      "ENSv2 resolution validates active attestor keys before trusting external telemetry; revoked feeds trigger an immediate stop.",
    layer: "Pre-Execution",
  },
  {
    id: "duplicate-prevention",
    title: "Duplicate transaction prevention",
    mechanism:
      "Objective-scoped idempotency keys and nonce locks ensure retries never double-spend across chains.",
    layer: "Settlement & Audit",
  },
  {
    id: "partial-recovery",
    title: "Partial execution recovery",
    mechanism:
      "Residual-aware state tracking reconciles completed legs before computing recovery actions or safe stops.",
    layer: "Settlement & Audit",
  },
  {
    id: "hcs-receipts",
    title: "HCS decision evidence and transaction receipts",
    mechanism:
      "Ordered Hedera Consensus Service logs capture constraints, alternatives considered, and settlement proofs.",
    layer: "Settlement & Audit",
  },
  {
    id: "human-approval",
    title: "Human approval for threshold overrides",
    mechanism:
      "Any operation breaching slippage, budget, or authorization boundaries halts cleanly for explicit human sign-off.",
    layer: "Settlement & Audit",
  },
];
