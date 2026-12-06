import "server-only";
import {
  HEDERA_NETWORKS,
  SAUCERSWAP_V2_MAINNET,
  UNICHAIN_PROTOCOL_CONTRACTS,
  USDT0_CONTRACTS,
} from "@/lib/networks";
import {
  applyBpsFloor,
  exactAdd,
  exactSubFloorZero,
  rescaleDecimalsFloor,
  worldRevisionHash,
} from "@/lib/server/world-model-math";
import type {
  BaseUnits,
  ExecutionOperationKind,
  FinancialEnvironment,
  NetworkId,
  ObjectiveRecord,
} from "@/types/finance";
import type {
  ActionDependencyGraph,
  ActionPrimitiveKind,
  CandidateStrategyPlan,
  CapabilityQualification,
  EvsiAnalysisResult,
  ObjectiveInterpretation,
  StrategySearchResult,
  TypedFinancialAction,
} from "@/types/intelligence";
import type {
  AssetCapitalLedger,
  EpistemicState,
  ExecutableRouteCandidate,
  FinancialStateSnapshot,
  UnifiedFinancialWorldSnapshot,
} from "@/types/world-model";

const ZERO = BigInt(0);
const ONE = BigInt(1);
const VALID_NETWORKS: readonly NetworkId[] = [
  "hedera-testnet",
  "hedera-mainnet",
  "unichain-sepolia",
  "unichain-mainnet",
];
const VALID_PRIORITIES: readonly ObjectiveInterpretation["priority"][] = [
  "balanced",
  "deadline",
  "lowest_cost",
  "lowest_risk",
];

function isValidBaseUnits(value: unknown): value is BaseUnits {
  return typeof value === "string" && /^\d+$/.test(value);
}

function toBigIntSafe(value: BaseUnits): bigint {
  return BigInt(value);
}

function cmpUnits(a: BaseUnits, b: BaseUnits): number {
  const ba = BigInt(a);
  const bb = BigInt(b);
  return ba < bb ? -1 : ba > bb ? 1 : 0;
}

function minUnits(a: BaseUnits, b: BaseUnits): BaseUnits {
  return cmpUnits(a, b) <= 0 ? a : b;
}

function maxUnits(a: BaseUnits, b: BaseUnits): BaseUnits {
  return cmpUnits(a, b) >= 0 ? a : b;
}

function divCeil(num: bigint, den: bigint): bigint {
  if (den <= ZERO) return ZERO;
  return (num + den - ONE) / den;
}

function normalizeAsset(assetId: string): string {
  const trimmed = assetId.trim();
  return trimmed.startsWith("0x") ? trimmed.toLowerCase() : trimmed;
}

function sameAsset(a: string, b: string): boolean {
  return normalizeAsset(a) === normalizeAsset(b);
}

function isKnownNetwork(value: string): value is NetworkId {
  return (VALID_NETWORKS as readonly string[]).includes(value);
}

function networkFamilyOf(value: string): string {
  const v = value.trim().toLowerCase();
  if (v === "hedera" || v.startsWith("hedera-")) return "hedera";
  if (v === "unichain" || v.startsWith("unichain-")) return "unichain";
  return v;
}

function isKnownNetworkOrFamily(value: string): boolean {
  return isKnownNetwork(value) || value === "hedera" || value === "unichain";
}

function networkMatchesAllowedList(net: string, allowedList: readonly string[]): boolean {
  const fam = networkFamilyOf(net);
  return allowedList.some((a) => a === net || networkFamilyOf(a) === fam);
}

function parseIsoMs(ts: string | null | undefined): number | null {
  if (!ts) return null;
  const ms = Date.parse(ts);
  return Number.isFinite(ms) ? ms : null;
}

function getNetworkPair(
  environment: FinancialEnvironment,
  settlementNetwork: NetworkId
): { hederaNetwork: "hedera-testnet" | "hedera-mainnet"; unichainNetwork: "unichain-sepolia" | "unichain-mainnet" } {
  const isMainnet = settlementNetwork === "hedera-mainnet" || environment === "mainnet";
  return isMainnet
    ? { hederaNetwork: "hedera-mainnet", unichainNetwork: "unichain-mainnet" }
    : { hederaNetwork: "hedera-testnet", unichainNetwork: "unichain-sepolia" };
}

function readStringArrayConstraint(constraints: Record<string, unknown>, keys: string[]): string[] | null {
  for (const key of keys) {
    const raw = constraints[key];
    if (Array.isArray(raw)) {
      return raw.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((s) => s.trim());
    }
  }
  return null;
}

function collectKnownAssetsForState(state: FinancialStateSnapshot): Set<string> {
  const known = new Set<string>([
    normalizeAsset(state.settlementAsset.assetId),
    state.settlementAsset.symbol.toUpperCase(),
    "HBAR",
    "ETH",
    "USDC",
    "USDT0",
    "WETH",
    normalizeAsset(HEDERA_NETWORKS.testnet.usdcAsset.identifier),
    normalizeAsset(HEDERA_NETWORKS.mainnet.usdcAsset.identifier),
    normalizeAsset(USDT0_CONTRACTS.mainnet.hedera.tokenId),
    normalizeAsset(UNICHAIN_PROTOCOL_CONTRACTS["unichain-sepolia"].weth),
    normalizeAsset(UNICHAIN_PROTOCOL_CONTRACTS["unichain-sepolia"].usdc),
    normalizeAsset(UNICHAIN_PROTOCOL_CONTRACTS["unichain-mainnet"].weth),
    normalizeAsset(UNICHAIN_PROTOCOL_CONTRACTS["unichain-mainnet"].usdc),
    normalizeAsset(UNICHAIN_PROTOCOL_CONTRACTS["unichain-mainnet"].usdt0 ?? ""),
  ]);
  known.delete("");
  for (const ledger of state.ledgers) {
    known.add(normalizeAsset(ledger.asset.assetId));
    known.add(ledger.asset.symbol.toUpperCase());
    known.add(`${ledger.asset.network}::${normalizeAsset(ledger.asset.assetId)}`);
  }
  return known;
}

function verifiedSymbolOfAssetId(assetId: string): string | null {
  const norm = normalizeAsset(assetId);
  const upper = norm.toUpperCase();
  if (upper === "HBAR" || upper === "ETH" || upper === "USDC" || upper === "USDT0" || upper === "WETH") {
    return upper;
  }
  if (
    norm === normalizeAsset(HEDERA_NETWORKS.testnet.usdcAsset.identifier) ||
    norm === normalizeAsset(HEDERA_NETWORKS.mainnet.usdcAsset.identifier) ||
    norm === normalizeAsset(UNICHAIN_PROTOCOL_CONTRACTS["unichain-sepolia"].usdc) ||
    norm === normalizeAsset(UNICHAIN_PROTOCOL_CONTRACTS["unichain-mainnet"].usdc)
  ) {
    return "USDC";
  }
  if (
    norm === normalizeAsset(USDT0_CONTRACTS.mainnet.hedera.tokenId) ||
    norm === normalizeAsset(UNICHAIN_PROTOCOL_CONTRACTS["unichain-mainnet"].usdt0 ?? "")
  ) {
    return "USDT0";
  }
  if (
    norm === normalizeAsset(UNICHAIN_PROTOCOL_CONTRACTS["unichain-sepolia"].weth) ||
    norm === normalizeAsset(UNICHAIN_PROTOCOL_CONTRACTS["unichain-mainnet"].weth)
  ) {
    return "WETH";
  }
  return null;
}

function inferPriority(
  objective: ObjectiveRecord,
  llmPriority?: ObjectiveInterpretation["priority"]
): ObjectiveInterpretation["priority"] {
  const rawConstraint = objective.constraints?.priority;
  if (typeof rawConstraint === "string" && (VALID_PRIORITIES as readonly string[]).includes(rawConstraint)) {
    return rawConstraint as ObjectiveInterpretation["priority"];
  }
  if (llmPriority && (VALID_PRIORITIES as readonly string[]).includes(llmPriority)) {
    return llmPriority;
  }
  const text = `${objective.name} ${objective.description}`.toLowerCase();
  if (/lowest[_\s-]*cost|cheapest|min(?:imize)?\s+(?:fee|cost)/.test(text)) return "lowest_cost";
  if (/lowest[_\s-]*risk|safest|conservative|min(?:imize)?\s+risk/.test(text)) return "lowest_risk";
  if (/urgent|asap|fastest|deadline|immediately|time[_\s-]*critical/.test(text)) return "deadline";
  return "balanced";
}

/** 1. Deterministic objective interpreter separating target total balance, available balance, and incremental shortfall. */
export function interpretObjectiveDeterministic(
  objective: ObjectiveRecord,
  state: FinancialStateSnapshot,
  llmResult?: {
    usedLlm?: boolean;
    modelId?: string | null;
    priority?: ObjectiveInterpretation["priority"];
    ambiguities?: string[];
    summary?: string | null;
  }
): ObjectiveInterpretation {
  const validationErrors: string[] = [];
  const ambiguities: string[] = [...(llmResult?.ambiguities ?? [])];
  const constraints = objective.constraints ?? {};

  if (objective.workspaceId !== state.workspaceId) {
    validationErrors.push(`Objective workspaceId (${objective.workspaceId}) does not match state workspaceId (${state.workspaceId}).`);
  }
  if (objective.objectiveType !== "target_settlement_balance") {
    validationErrors.push(`Unsupported objectiveType: ${String(objective.objectiveType)}.`);
  }
  if (!objective.destinationAccountId || objective.destinationAccountId.trim().length === 0) {
    validationErrors.push("Objective destinationAccountId is required.");
  }

  if (!isValidBaseUnits(objective.targetAmount) || BigInt(objective.targetAmount) <= ZERO) {
    validationErrors.push("Objective targetAmount must be a positive integer in base units.");
  }
  const budgetChecks: Array<[string, unknown]> = [
    ["maxExecutionCostUsdc", objective.maxExecutionCostUsdc],
    ["maxIntelligenceBudgetUsdc", objective.maxIntelligenceBudgetUsdc],
    ["maxCapitalExpenditureUsdc", objective.maxCapitalExpenditureUsdc],
    ["minTreasuryReserveUsdc", objective.minTreasuryReserveUsdc],
  ];
  for (const [label, val] of budgetChecks) {
    if (!isValidBaseUnits(val)) {
      validationErrors.push(`Objective ${label} must be a non-negative integer in base units.`);
    }
  }
  if (!Number.isInteger(objective.maxSlippageBps) || objective.maxSlippageBps < 0 || objective.maxSlippageBps > 10_000) {
    validationErrors.push("Objective maxSlippageBps must be an integer in [0, 10000].");
  }

  const deadlineMs = parseIsoMs(objective.deadline);
  const capturedMs = parseIsoMs(state.capturedAt);
  if (deadlineMs === null) {
    validationErrors.push("Objective deadline is not a valid ISO-8601 timestamp.");
  } else if (capturedMs !== null && deadlineMs <= capturedMs) {
    validationErrors.push(`Objective deadline (${objective.deadline}) has already passed as of ${state.capturedAt}.`);
  }

  if (!isKnownNetwork(objective.network)) {
    validationErrors.push(`Objective network (${objective.network}) is unsupported.`);
  } else {
    if (objective.network !== state.settlementNetwork) {
      validationErrors.push(
        `Objective network (${objective.network}) does not match workspace settlement network (${state.settlementNetwork}).`
      );
    }
    const policyNetworks = state.policy.allowedNetworks as readonly string[];
    if (policyNetworks.length > 0 && !networkMatchesAllowedList(objective.network, policyNetworks)) {
      validationErrors.push(`Objective network (${objective.network}) is not permitted by financial policy.`);
    }
  }

  if (!objective.assetId || objective.assetId.trim().length === 0) {
    validationErrors.push("Objective assetId is required.");
  } else if (!sameAsset(objective.assetId, state.settlementAsset.assetId)) {
    validationErrors.push(
      `Objective asset (${objective.assetId}) is not approved for settlement (${state.settlementAsset.assetId}).`
    );
  }

  const explicitNetworks = readStringArrayConstraint(constraints, ["allowedFundingNetworks", "allowedNetworks"]);
  const allowedFundingNetworks: string[] = explicitNetworks
    ? explicitNetworks
    : state.policy.allowedNetworks.length > 0
      ? [...state.policy.allowedNetworks]
      : [state.settlementNetwork];

  for (const net of allowedFundingNetworks) {
    if (!isKnownNetworkOrFamily(net)) {
      validationErrors.push(`Funding network (${net}) is unsupported.`);
    } else if (
      state.policy.allowedNetworks.length > 0 &&
      !networkMatchesAllowedList(net, state.policy.allowedNetworks as readonly string[])
    ) {
      validationErrors.push(`Funding network (${net}) is not permitted by financial policy.`);
    }
  }

  const explicitAssets = readStringArrayConstraint(constraints, ["allowedFundingAssets", "allowedAssets"]);
  const ledgerAssets = Array.from(
    new Set(
      state.ledgers
        .filter((l) => l.walletRole !== "read_only")
        .map((l) => normalizeAsset(l.asset.assetId))
    )
  );
  const allowedFundingAssets: string[] = explicitAssets
    ? explicitAssets.map(normalizeAsset)
    : Array.from(new Set([normalizeAsset(state.settlementAsset.assetId), ...ledgerAssets]));

  if (explicitAssets) {
    const knownAssets = collectKnownAssetsForState(state);
    if (explicitAssets.length === 0) {
      validationErrors.push("Objective allowedFundingAssets cannot be empty when explicitly specified.");
    }
    for (const asset of explicitAssets) {
      if (!knownAssets.has(normalizeAsset(asset))) {
        validationErrors.push(`Funding asset (${asset}) is unrecognized or unapproved.`);
      }
    }
  }

  const explicitSources = readStringArrayConstraint(constraints, ["allowedFundingSources", "fundingSources"]);
  const allowedFundingSources: string[] = explicitSources
    ? explicitSources
    : Array.from(
        new Set([
          "settlement_treasury",
          ...state.policy.allowedOperations.map((op) => String(op)),
          ...state.ledgers
            .filter((l) => l.walletRole !== "read_only")
            .map((l) => `${l.asset.network}:${l.walletId}`),
        ])
      );

  const hasObservedSettlement =
    state.settlementTotals.observedBalance !== null && state.settlementTotals.availableCapital !== null;
  const currentlyAvailable: BaseUnits | null = hasObservedSettlement ? state.settlementTotals.availableCapital : null;

  let alreadyCovered: BaseUnits | null = null;
  let incrementalShortfall: BaseUnits | null = null;
  if (currentlyAvailable !== null && isValidBaseUnits(objective.targetAmount)) {
    alreadyCovered = minUnits(objective.targetAmount, currentlyAvailable);
    incrementalShortfall = exactSubFloorZero(objective.targetAmount, currentlyAvailable);
  } else if (currentlyAvailable === null) {
    ambiguities.push("Observed unencumbered settlement balance is missing; incremental shortfall cannot be computed.");
  }

  if (state.settlementTotals.epistemic !== "observed") {
    ambiguities.push(`Settlement balance epistemic state is "${state.settlementTotals.epistemic}" rather than "observed".`);
  }
  if (
    state.policy.maxExecutionCostUsdc !== null &&
    isValidBaseUnits(objective.maxExecutionCostUsdc) &&
    cmpUnits(objective.maxExecutionCostUsdc, state.policy.maxExecutionCostUsdc) > 0
  ) {
    ambiguities.push(
      `Objective maxExecutionCostUsdc (${objective.maxExecutionCostUsdc}) exceeds policy limit (${state.policy.maxExecutionCostUsdc}); policy cap governs execution.`
    );
  }

  const priority = inferPriority(objective, llmResult?.priority);
  const interpretationMode = llmResult?.usedLlm ? "llm_verified" : "deterministic";
  const modelId = llmResult?.usedLlm ? (llmResult.modelId ?? null) : null;

  const objectiveRevision = worldRevisionHash({
    id: objective.id,
    updatedAt: objective.updatedAt,
    network: objective.network,
    destinationAccountId: objective.destinationAccountId,
    assetId: normalizeAsset(objective.assetId),
    targetAmount: objective.targetAmount,
    deadline: objective.deadline,
    maxExecutionCostUsdc: objective.maxExecutionCostUsdc,
    maxIntelligenceBudgetUsdc: objective.maxIntelligenceBudgetUsdc,
    maxCapitalExpenditureUsdc: objective.maxCapitalExpenditureUsdc,
    minTreasuryReserveUsdc: objective.minTreasuryReserveUsdc,
    maxSlippageBps: objective.maxSlippageBps,
    constraints,
  });

  const summary =
    llmResult?.summary && llmResult.summary.trim().length > 0
      ? llmResult.summary.trim()
      : incrementalShortfall === null
        ? `Target balance ${objective.targetAmount} (${objective.assetId}) on ${objective.network}; available balance unobserved (incremental shortfall unknown).`
        : `Target balance ${objective.targetAmount}, currently available ${currentlyAvailable}, incremental shortfall ${incrementalShortfall} (${objective.assetId} on ${objective.network}), priority=${priority}.`;

  return {
    objectiveId: objective.id,
    objectiveRevision,
    name: objective.name,
    description: objective.description,
    network: objective.network,
    destinationAccountId: objective.destinationAccountId,
    assetId: normalizeAsset(objective.assetId),
    targetBalance: objective.targetAmount,
    currentlyAvailable,
    alreadyCovered,
    incrementalShortfall,
    deadline: objective.deadline,
    maxExecutionCostUsdc: objective.maxExecutionCostUsdc,
    maxIntelligenceBudgetUsdc: objective.maxIntelligenceBudgetUsdc,
    maxCapitalExpenditureUsdc: objective.maxCapitalExpenditureUsdc,
    minTreasuryReserveUsdc: objective.minTreasuryReserveUsdc,
    maxSlippageBps: objective.maxSlippageBps,
    allowedFundingSources,
    allowedFundingNetworks,
    allowedFundingAssets,
    priority,
    ambiguities: Array.from(new Set(ambiguities)),
    extractedConstraints: {
      ...constraints,
      policyVersion: state.policy.version,
      settlementNetwork: state.settlementNetwork,
      settlementAsset: state.settlementAsset.assetId,
      inFlightIncomingExcluded: state.settlementTotals.inFlightIncomingExcluded,
    },
    interpretationMode,
    modelId,
    summary,
    valid: validationErrors.length === 0,
    validationErrors,
  };
}

function getLedgersForNetwork(
  state: FinancialStateSnapshot,
  network: NetworkId,
  assetId?: string
): AssetCapitalLedger[] {
  return state.ledgers.filter(
    (l) => l.asset.network === network && (!assetId || sameAsset(l.asset.assetId, assetId))
  );
}

function findPrimaryWallet(
  state: FinancialStateSnapshot,
  network: NetworkId,
  assetId: string | undefined,
  options?: { walletIdsByNetwork?: Partial<Record<NetworkId, string>> }
): AssetCapitalLedger | null {
  const preferredId = options?.walletIdsByNetwork?.[network];
  const candidates = getLedgersForNetwork(state, network, assetId);
  if (preferredId) {
    const exact = candidates.find((l) => l.walletId === preferredId);
    if (exact) return exact;
  }
  return (
    candidates.find((l) => l.walletRole === "settlement") ??
    candidates.find((l) => l.walletRole === "funding") ??
    candidates[0] ??
    null
  );
}

function hasSigningAuthorityOnNetwork(
  state: FinancialStateSnapshot,
  network: NetworkId,
  options?: { hasSigningAuthority?: boolean; walletIdsByNetwork?: Partial<Record<NetworkId, string>> }
): boolean {
  if (options?.hasSigningAuthority === false) return false;
  const networkLedgers = getLedgersForNetwork(state, network);
  if (networkLedgers.length === 0) {
    return options?.hasSigningAuthority === true && Boolean(options.walletIdsByNetwork?.[network]);
  }
  const preferredId = options?.walletIdsByNetwork?.[network];
  if (preferredId) {
    const preferred = networkLedgers.find((l) => l.walletId === preferredId);
    if (preferred) return preferred.walletRole !== "read_only";
  }
  return networkLedgers.some((l) => l.walletRole !== "read_only");
}

function isPolicyOperationAllowed(
  state: FinancialStateSnapshot,
  operation: ExecutionOperationKind | "evidence-purchase" | "read_only" | "prerequisite",
  networks: NetworkId[]
): { permitted: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const policy = state.policy;
  const perms = policy.permissions ?? {};
  if (perms.paused === true || perms.executionPaused === true) {
    reasons.push("Financial policy execution is paused.");
  }
  if (operation === "read_only") {
    return { permitted: reasons.length === 0, reasons };
  }
  for (const net of networks) {
    if (policy.allowedNetworks.length > 0 && !networkMatchesAllowedList(net, policy.allowedNetworks as readonly string[])) {
      reasons.push(`Network ${net} is not allowed by policy.`);
    }
  }
  if (operation === "prerequisite") {
    if (perms.allowPrerequisites === false) {
      reasons.push("Policy disallows prerequisite association/allowance transactions.");
    }
    return { permitted: reasons.length === 0, reasons };
  }
  const allowedOps = policy.allowedOperations as readonly string[];
  const operationPermitted =
    operation === "uniswap-swap"
      ? allowedOps.includes("uniswap-swap") ||
        allowedOps.includes("cross-chain-transfer") ||
        allowedOps.includes("local-swap")
      : allowedOps.includes(operation);
  if (!operationPermitted) {
    reasons.push(`Operation ${operation} is not permitted by financial policy.`);
  }
  if (operation === "local-swap" && perms.allowLocalSwap === false) {
    reasons.push("Policy permission allowLocalSwap is false.");
  }
  if (operation === "uniswap-swap" && (perms.allowExternalSwap === false || perms.allowUniswapSourcing === false)) {
    reasons.push("Policy permission allowExternalSwap/allowUniswapSourcing is false.");
  }
  if (operation === "cross-chain-transfer" && (perms.allowCrossChain === false || perms.allowCrossChainFunding === false)) {
    reasons.push("Policy permission allowCrossChain is false.");
  }
  if (operation === "evidence-purchase" && perms.allowEvidencePurchase === false) {
    reasons.push("Policy permission allowEvidencePurchase is false.");
  }
  return { permitted: reasons.length === 0, reasons };
}

function effectiveMaxExecutionCost(interpretation: ObjectiveInterpretation, state: FinancialStateSnapshot): BaseUnits {
  if (state.policy.maxExecutionCostUsdc === null) return interpretation.maxExecutionCostUsdc;
  return minUnits(interpretation.maxExecutionCostUsdc, state.policy.maxExecutionCostUsdc);
}

function effectiveMaxCapitalExpenditure(interpretation: ObjectiveInterpretation, state: FinancialStateSnapshot): BaseUnits {
  if (state.policy.maxCapitalExpenditureUsdc === null) return interpretation.maxCapitalExpenditureUsdc;
  return minUnits(interpretation.maxCapitalExpenditureUsdc, state.policy.maxCapitalExpenditureUsdc);
}

function checkConservativeDeadline(
  snapshot: UnifiedFinancialWorldSnapshot,
  interpretation: ObjectiveInterpretation,
  route: ExecutableRouteCandidate | null,
  conservativeDurationSeconds: number | null
): { feasible: boolean; reason: string | null } {
  const nowMs = parseIsoMs(snapshot.capturedAt);
  const deadlineMs = parseIsoMs(interpretation.deadline);
  if (nowMs === null || deadlineMs === null || deadlineMs <= nowMs) {
    return { feasible: false, reason: "Objective deadline has passed or is invalid." };
  }
  const remainingSeconds = Math.floor((deadlineMs - nowMs) / 1000);
  if (route?.expiresAt) {
    const expMs = parseIsoMs(route.expiresAt);
    if (expMs !== null && expMs <= nowMs) {
      return { feasible: false, reason: `Route quote ${route.routeId} expired at ${route.expiresAt}.` };
    }
  }
  if (conservativeDurationSeconds === null) {
    return { feasible: false, reason: "Estimated settlement duration is unavailable." };
  }
  if (conservativeDurationSeconds > remainingSeconds) {
    return {
      feasible: false,
      reason: `Conservative duration (${conservativeDurationSeconds}s) exceeds remaining deadline window (${remainingSeconds}s).`,
    };
  }
  if (route) {
    const cp = snapshot.temporal.routeCriticalPaths.find((item) => item.routeId === route.routeId);
    if (cp && !cp.temporallyFeasibleConservative) {
      return {
        feasible: false,
        reason: `Temporal critical path (${cp.conservativeCriticalPathSeconds}s) violates deadline slack.`,
      };
    }
  }
  return { feasible: true, reason: null };
}

function estimateRouteDurations(
  snapshot: UnifiedFinancialWorldSnapshot,
  route: ExecutableRouteCandidate | null,
  fallbackExpected: number | null
): { expected: number | null; conservative: number | null } {
  const cp = route ? snapshot.temporal.routeCriticalPaths.find((item) => item.routeId === route.routeId) : undefined;
  const risk = route ? snapshot.risk?.routeAssessments.find((item) => item.routeId === route.routeId) : undefined;
  const expected = route?.estimatedSettlementSeconds ?? cp?.expectedCriticalPathSeconds ?? fallbackExpected;
  if (expected === null) return { expected: null, conservative: null };
  let conservative = Math.floor((expected * 125 + 99) / 100) + 15;
  if (cp && cp.conservativeCriticalPathSeconds > conservative) {
    conservative = cp.conservativeCriticalPathSeconds;
  }
  if (risk?.durationSecondsQuantiles && Math.ceil(risk.durationSecondsQuantiles.p90) > conservative) {
    conservative = Math.ceil(risk.durationSecondsQuantiles.p90);
  }
  return { expected, conservative };
}

function checkHederaAssociationsForAsset(
  state: FinancialStateSnapshot,
  hederaNetwork: NetworkId,
  assetId: string,
  route: ExecutableRouteCandidate | null
): { ready: boolean; reason: string | null } {
  const ledger = findPrimaryWallet(state, hederaNetwork, assetId);
  if (route && !route.associationSatisfied) {
    return { ready: false, reason: `Route ${route.routeId} reports Hedera token association unsatisfied for ${assetId}.` };
  }
  if (sameAsset(assetId, "HBAR")) {
    return { ready: true, reason: null };
  }
  if (!ledger) {
    if (route?.associationSatisfied) return { ready: true, reason: null };
    return { ready: false, reason: `No Hedera ledger record for token ${assetId} to verify association.` };
  }
  if (ledger.tokenAssociated !== true) {
    return { ready: false, reason: `Hedera wallet ${ledger.walletId} is not associated with token ${assetId}.` };
  }
  return { ready: true, reason: null };
}

function checkAllowancesForLedger(
  ledger: AssetCapitalLedger | null,
  requiredAmount: BaseUnits | null,
  route: ExecutableRouteCandidate | null,
  spenderHint: string
): { ready: boolean; reason: string | null } {
  if (route && !route.approvalRequired) return { ready: true, reason: null };
  if (!ledger) {
    return { ready: false, reason: `Source ledger unavailable to verify allowance for ${spenderHint}.` };
  }
  if (sameAsset(ledger.asset.assetId, "HBAR") || sameAsset(ledger.asset.assetId, "ETH")) {
    return { ready: true, reason: null };
  }
  const needed = requiredAmount !== null && isValidBaseUnits(requiredAmount) ? BigInt(requiredAmount) : ONE;
  const maxAllowance = Object.values(ledger.allowances ?? {}).reduce((acc, v) => {
    if (!isValidBaseUnits(v)) return acc;
    const bv = BigInt(v);
    return bv > acc ? bv : acc;
  }, ZERO);
  if (maxAllowance >= needed && needed > ZERO) {
    return { ready: true, reason: null };
  }
  if (route?.approvalRequired) {
    return {
      ready: false,
      reason: `Allowance approval required for ${ledger.asset.symbol} (${ledger.asset.assetId}) on ${ledger.asset.network}.`,
    };
  }
  return { ready: true, reason: null };
}

function buildCapabilityRecord(params: {
  capabilityId: string;
  actionKind: ActionPrimitiveKind;
  protocol: string;
  networks: NetworkId[];
  assets: string[];
  checks: CapabilityQualification["checks"];
  epistemic: EpistemicState;
  executableOut: BaseUnits | null;
  estimatedCostUsdc: BaseUnits | null;
  estimatedDurationSeconds: number | null;
  requiredCapitalBaseUnits: BaseUnits | null;
  recoveryCharacteristics: CapabilityQualification["recoveryCharacteristics"];
  rejectionReasons: string[];
}): CapabilityQualification {
  const qualified = Object.values(params.checks).every(Boolean);
  return {
    capabilityId: params.capabilityId,
    actionKind: params.actionKind,
    protocol: params.protocol,
    networks: params.networks,
    assets: params.assets,
    checks: params.checks,
    qualified,
    epistemic: params.epistemic,
    executableOut: params.executableOut,
    estimatedCostUsdc: params.estimatedCostUsdc,
    estimatedDurationSeconds: params.estimatedDurationSeconds,
    requiredCapitalBaseUnits: params.requiredCapitalBaseUnits,
    recoveryCharacteristics: params.recoveryCharacteristics,
    rejectionReasons: Array.from(new Set(params.rejectionReasons)),
  };
}

function networksMatchObjectiveFunding(
  networks: NetworkId[],
  interpretation: ObjectiveInterpretation
): boolean {
  return networks.every(
    (net) =>
      net === interpretation.network ||
      networkMatchesAllowedList(net, interpretation.allowedFundingNetworks)
  );
}

function assetAllowedInObjective(assetId: string, interpretation: ObjectiveInterpretation): boolean {
  const verifiedSym = verifiedSymbolOfAssetId(assetId);
  return (
    sameAsset(assetId, interpretation.assetId) ||
    interpretation.allowedFundingAssets.some(
      (allowed) =>
        sameAsset(allowed, assetId) ||
        (verifiedSym !== null && allowed.trim().toUpperCase() === verifiedSym)
    )
  );
}

function computeCapitalCheckForRoute(
  state: FinancialStateSnapshot,
  interpretation: ObjectiveInterpretation,
  route: ExecutableRouteCandidate | null
): { ok: boolean; required: BaseUnits | null; available: BaseUnits | null; reason: string | null } {
  if (!route) {
    return { ok: false, required: null, available: null, reason: "No verified executable route candidate available." };
  }
  const ledger = findPrimaryWallet(state, route.sourceAsset.network, route.sourceAsset.assetId);
  if (!ledger || ledger.availableCapital === null) {
    return {
      ok: false,
      required: route.executableAmountIn,
      available: null,
      reason: `Unencumbered capital unobserved for ${route.sourceAsset.symbol} on ${route.sourceAsset.network}.`,
    };
  }
  const available = ledger.availableCapital;
  const required = route.executableAmountIn;
  if (required === null || !isValidBaseUnits(required) || BigInt(required) <= ZERO) {
    return {
      ok: false,
      required,
      available,
      reason: `Route ${route.routeId} does not report executable input amount.`,
    };
  }
  let spendable = available;
  if (
    route.sourceAsset.network === state.settlementNetwork &&
    sameAsset(route.sourceAsset.assetId, state.settlementAsset.assetId)
  ) {
    const reserve = maxUnits(interpretation.minTreasuryReserveUsdc, state.policy.minTreasuryReserveUsdc ?? "0");
    spendable = exactSubFloorZero(available, reserve);
  }
  if (BigInt(spendable) < BigInt(required)) {
    return {
      ok: false,
      required,
      available: spendable,
      reason: `Insufficient ${route.sourceAsset.symbol} on ${route.sourceAsset.network}: spendable ${spendable} < required ${required}.`,
    };
  }
  if (BigInt(spendable) < BigInt(route.minimumTransactionAmount)) {
    return {
      ok: false,
      required,
      available: spendable,
      reason: `Spendable ${route.sourceAsset.symbol} (${spendable}) is below minimum transaction amount (${route.minimumTransactionAmount}).`,
    };
  }
  return { ok: true, required, available: spendable, reason: null };
}

function computeLiquidityCheck(
  route: ExecutableRouteCandidate | null,
  interpretation: ObjectiveInterpretation,
  requirePoolReserves: boolean
): { ok: boolean; reason: string | null } {
  if (!route) {
    return { ok: false, reason: "No market liquidity route candidate exists." };
  }
  if (route.primaryStatus === "unavailable" || route.primaryStatus === "unverified") {
    return { ok: false, reason: `Route ${route.routeId} status is ${route.primaryStatus}.` };
  }
  if (!route.feasibility.available) {
    return { ok: false, reason: `Route ${route.routeId} liquidity is marked unavailable.` };
  }
  if (route.executableExpectedOut === null || !isValidBaseUnits(route.executableExpectedOut) || BigInt(route.executableExpectedOut) <= ZERO) {
    return { ok: false, reason: `Route ${route.routeId} lacks an executable output quote (spot reference alone is insufficient).` };
  }
  if (route.executableMinOut === null || !isValidBaseUnits(route.executableMinOut) || BigInt(route.executableMinOut) <= ZERO) {
    return { ok: false, reason: `Route ${route.routeId} lacks a slippage-protected executable minimum output.` };
  }
  if (requirePoolReserves && (!route.poolReserves || BigInt(route.poolReserves.reserveIn) <= ZERO || BigInt(route.poolReserves.reserveOut) <= ZERO)) {
    return { ok: false, reason: `Route ${route.routeId} lacks non-zero verified pool reserves.` };
  }
  if (route.priceImpactBps !== null && route.priceImpactBps > interpretation.maxSlippageBps) {
    return {
      ok: false,
      reason: `Route ${route.routeId} price impact (${route.priceImpactBps} bps) exceeds maxSlippageBps (${interpretation.maxSlippageBps} bps).`,
    };
  }
  return { ok: true, reason: null };
}

/** 2. Qualifies every candidate financial capability strictly against all 13 operational, policy, liquidity, and safety checks. */
export function qualifyCapabilities(
  snapshot: UnifiedFinancialWorldSnapshot,
  interpretation: ObjectiveInterpretation,
  options?: {
    hasSigningAuthority?: boolean;
    walletIdsByNetwork?: Partial<Record<NetworkId, string>>;
  }
): CapabilityQualification[] {
  const { state, liquidity, evidence } = snapshot;
  const { hederaNetwork, unichainNetwork } = getNetworkPair(snapshot.environment, state.settlementNetwork);
  const candidates = liquidity?.candidates ?? [];
  const maxCost = effectiveMaxExecutionCost(interpretation, state);
  const maxCapEx = effectiveMaxCapitalExpenditure(interpretation, state);
  const hederaUsdc = HEDERA_NETWORKS[hederaNetwork === "hedera-mainnet" ? "mainnet" : "testnet"].usdcAsset.identifier;
  const unichainContracts = UNICHAIN_PROTOCOL_CONTRACTS[unichainNetwork];
  const results: CapabilityQualification[] = [];

  // 1. Hedera settlement inspect
  {
    const reasons: string[] = [];
    const hederaAvail = state.networkAvailability[hederaNetwork]?.status === "available";
    if (!hederaAvail) reasons.push(`Network ${hederaNetwork} is not available.`);
    const observed = state.settlementTotals.observedBalance !== null;
    if (!observed) reasons.push("Settlement balance observation is missing.");
    const policyRes = isPolicyOperationAllowed(state, "read_only", [hederaNetwork]);
    reasons.push(...policyRes.reasons);
    const deadlineCheck = checkConservativeDeadline(snapshot, interpretation, null, 2);
    if (!deadlineCheck.feasible && deadlineCheck.reason) reasons.push(deadlineCheck.reason);

    results.push(
      buildCapabilityRecord({
        capabilityId: "hedera-settlement-inspect",
        actionKind: "inspect_treasury",
        protocol: "hedera-mirror-node",
        networks: [hederaNetwork],
        assets: [state.settlementAsset.assetId],
        checks: {
          protocolCompatible: hederaNetwork.startsWith("hedera-"),
          networkCompatible: interpretation.network === hederaNetwork,
          assetCompatible: sameAsset(interpretation.assetId, state.settlementAsset.assetId),
          verifiedAvailable: hederaAvail && observed,
          associationsReady: true,
          allowancesReady: true,
          signingAuthorityPresent: true,
          policyPermitted: policyRes.permitted,
          executableLiquidityReady: true,
          capitalAvailable: true,
          costWithinBudget: true,
          deadlineFeasible: deadlineCheck.feasible,
          recoverable: true,
        },
        epistemic: state.settlementTotals.epistemic,
        executableOut: state.settlementTotals.availableCapital,
        estimatedCostUsdc: "0",
        estimatedDurationSeconds: 2,
        requiredCapitalBaseUnits: "0",
        recoveryCharacteristics: {
          cancellableBeforeSubmit: true,
          recoverableInFlight: true,
          requiresDestinationReconciliation: false,
        },
        rejectionReasons: reasons,
      })
    );
  }

  const localRoutes = candidates.filter((c) => c.category === "hedera_local");
  const crossChainRoutes = candidates.filter((c) => c.category === "cross_chain" || c.category === "mixed");

  // 2. SaucerSwap quote
  {
    const primaryLocal = localRoutes[0] ?? null;
    const reasons: string[] = [];
    const hasSaucerSdkOrRoute =
      hederaNetwork === "hedera-mainnet" ||
      (primaryLocal !== null && primaryLocal.feasibility.supported);
    if (!hasSaucerSdkOrRoute) {
      reasons.push(`SaucerSwap v2 factory is unverified/unsupported on ${hederaNetwork} without a supported route.`);
    }
    const hederaAvail = state.networkAvailability[hederaNetwork]?.status === "available";
    if (!hederaAvail) reasons.push(`Network ${hederaNetwork} is not available.`);
    const netOk = networksMatchObjectiveFunding([hederaNetwork], interpretation);
    if (!netOk) reasons.push(`Network ${hederaNetwork} is excluded by objective funding constraints.`);
    const policyRes = isPolicyOperationAllowed(state, "read_only", [hederaNetwork]);
    reasons.push(...policyRes.reasons);
    const deadlineCheck = checkConservativeDeadline(snapshot, interpretation, primaryLocal, 5);
    if (!deadlineCheck.feasible && deadlineCheck.reason) reasons.push(deadlineCheck.reason);

    results.push(
      buildCapabilityRecord({
        capabilityId: "saucerswap-quote",
        actionKind: "retrieve_quote",
        protocol: primaryLocal?.protocols[0] ?? "saucerswap-v2",
        networks: [hederaNetwork],
        assets: primaryLocal ? [primaryLocal.sourceAsset.assetId, primaryLocal.destinationAsset.assetId] : [hederaUsdc],
        checks: {
          protocolCompatible: hasSaucerSdkOrRoute,
          networkCompatible: netOk,
          assetCompatible: sameAsset(interpretation.assetId, hederaUsdc),
          verifiedAvailable: hederaAvail && (liquidity !== null || hederaNetwork === "hedera-mainnet"),
          associationsReady: true,
          allowancesReady: true,
          signingAuthorityPresent: true,
          policyPermitted: policyRes.permitted,
          executableLiquidityReady: hederaAvail,
          capitalAvailable: true,
          costWithinBudget: true,
          deadlineFeasible: deadlineCheck.feasible,
          recoverable: true,
        },
        epistemic: primaryLocal?.epistemic ?? "derived",
        executableOut: primaryLocal?.executableExpectedOut ?? null,
        estimatedCostUsdc: "0",
        estimatedDurationSeconds: 3,
        requiredCapitalBaseUnits: "0",
        recoveryCharacteristics: {
          cancellableBeforeSubmit: true,
          recoverableInFlight: true,
          requiresDestinationReconciliation: false,
        },
        rejectionReasons: reasons,
      })
    );
  }

  // 3. SaucerSwap local swap (evaluate each local route, or one canonical capability if none exist)
  const localTargets: Array<{ route: ExecutableRouteCandidate | null; suffix: string }> =
    localRoutes.length === 0
      ? [{ route: null, suffix: "" }]
      : localRoutes.length === 1
        ? [{ route: localRoutes[0], suffix: "" }]
        : localRoutes.map((r) => ({ route: r, suffix: `::${r.sourceAsset.symbol}` }));

  for (const { route, suffix } of localTargets) {
    const reasons: string[] = [];
    const protocol = route?.protocols[0] ?? "saucerswap-v2";
    const opKind: ExecutionOperationKind = route?.operations.includes("settlement-transfer") && !route.operations.includes("local-swap")
      ? "settlement-transfer"
      : "local-swap";
    const protocolOk =
      route !== null
        ? route.feasibility.supported
        : hederaNetwork === "hedera-mainnet" && Boolean(SAUCERSWAP_V2_MAINNET.swapRouter);
    if (!protocolOk) reasons.push(`Local swap protocol (${protocol}) is unsupported on ${hederaNetwork}.`);

    const netOk = networksMatchObjectiveFunding([hederaNetwork], interpretation);
    if (!netOk) reasons.push(`Network ${hederaNetwork} is not in allowed funding networks.`);

    const srcAsset = route?.sourceAsset.assetId ?? "HBAR";
    const dstAsset = route?.destinationAsset.assetId ?? interpretation.assetId;
    const assetOk =
      sameAsset(dstAsset, interpretation.assetId) &&
      assetAllowedInObjective(srcAsset, interpretation);
    if (!assetOk) reasons.push(`Local swap assets (${srcAsset} -> ${dstAsset}) are incompatible with objective.`);

    const hederaAvail = state.networkAvailability[hederaNetwork]?.status === "available";
    const verifiedOk = hederaAvail && route !== null && route.epistemic !== "unknown";
    if (!verifiedOk) reasons.push(route === null ? "No verified local liquidity route observed." : `Network ${hederaNetwork} or route is unverified.`);

    const assocRes = checkHederaAssociationsForAsset(state, hederaNetwork, dstAsset, route);
    if (!assocRes.ready && assocRes.reason) reasons.push(assocRes.reason);

    const srcLedger = findPrimaryWallet(state, hederaNetwork, srcAsset, options);
    const allowRes = checkAllowancesForLedger(srcLedger, route?.executableAmountIn ?? null, route, protocol);
    if (!allowRes.ready && allowRes.reason) reasons.push(allowRes.reason);

    const sigOk = hasSigningAuthorityOnNetwork(state, hederaNetwork, options);
    if (!sigOk) reasons.push(`No signing authority on ${hederaNetwork}.`);

    const policyRes = isPolicyOperationAllowed(state, opKind, [hederaNetwork]);
    reasons.push(...policyRes.reasons);
    let policySizeOk = policyRes.permitted;
    if (
      route?.executableExpectedOut &&
      isValidBaseUnits(route.executableExpectedOut) &&
      BigInt(route.executableExpectedOut) > BigInt(state.policy.maxPerOperationUsdc)
    ) {
      policySizeOk = false;
      reasons.push(
        `Route output (${route.executableExpectedOut}) exceeds single-operation policy cap (${state.policy.maxPerOperationUsdc}).`
      );
    }

    const liqRes = computeLiquidityCheck(route, interpretation, opKind === "local-swap");
    if (!liqRes.ok && liqRes.reason) reasons.push(liqRes.reason);

    const capRes = computeCapitalCheckForRoute(state, interpretation, route);
    if (!capRes.ok && capRes.reason) reasons.push(capRes.reason);

    const costUsdc = route?.costs.totalEstimatedCostUsdc ?? null;
    const costOk = costUsdc !== null && isValidBaseUnits(costUsdc) && cmpUnits(costUsdc, maxCost) <= 0;
    if (!costOk) {
      reasons.push(
        costUsdc === null
          ? "Local swap execution cost is unpriced in USDC."
          : `Local swap cost (${costUsdc}) exceeds budget (${maxCost}).`
      );
    }

    const durations = estimateRouteDurations(snapshot, route, null);
    const deadlineRes = checkConservativeDeadline(snapshot, interpretation, route, durations.conservative);
    if (!deadlineRes.feasible && deadlineRes.reason) reasons.push(deadlineRes.reason);

    results.push(
      buildCapabilityRecord({
        capabilityId: `saucerswap-local-swap${suffix}`,
        actionKind: "execute_local_conversion",
        protocol,
        networks: [hederaNetwork],
        assets: [srcAsset, dstAsset],
        checks: {
          protocolCompatible: protocolOk,
          networkCompatible: netOk,
          assetCompatible: assetOk,
          verifiedAvailable: verifiedOk,
          associationsReady: assocRes.ready,
          allowancesReady: allowRes.ready,
          signingAuthorityPresent: sigOk,
          policyPermitted: policySizeOk,
          executableLiquidityReady: liqRes.ok,
          capitalAvailable: capRes.ok,
          costWithinBudget: costOk,
          deadlineFeasible: deadlineRes.feasible,
          recoverable: hederaAvail,
        },
        epistemic: route?.epistemic ?? "unknown",
        executableOut: route?.executableExpectedOut ?? null,
        estimatedCostUsdc: costUsdc,
        estimatedDurationSeconds: durations.conservative,
        requiredCapitalBaseUnits: capRes.required,
        recoveryCharacteristics: {
          cancellableBeforeSubmit: true,
          recoverableInFlight: true,
          requiresDestinationReconciliation: false,
        },
        rejectionReasons: reasons,
      })
    );
  }

  // 4. Unichain quote
  const primaryCross = crossChainRoutes[0] ?? null;
  const uniQuoteRoute =
    crossChainRoutes.find((r) => r.protocols.some((p) => p.startsWith("uniswap")) && r.executableExpectedOut !== null) ??
    primaryCross;
  {
    const reasons: string[] = [];
    const unichainAvail = state.networkAvailability[unichainNetwork]?.status === "available";
    if (!unichainAvail) reasons.push(`Network ${unichainNetwork} is not available.`);
    const netOk = networksMatchObjectiveFunding([unichainNetwork], interpretation);
    if (!netOk) reasons.push(`Network ${unichainNetwork} is not in allowed funding networks.`);
    const protocolOk = Boolean(unichainContracts.quoterV2 && unichainContracts.swapRouter02);
    const policyRes = isPolicyOperationAllowed(state, "read_only", [unichainNetwork]);
    reasons.push(...policyRes.reasons);
    const deadlineRes = checkConservativeDeadline(snapshot, interpretation, uniQuoteRoute, 5);
    if (!deadlineRes.feasible && deadlineRes.reason) reasons.push(deadlineRes.reason);

    results.push(
      buildCapabilityRecord({
        capabilityId: "unichain-uniswap-quote",
        actionKind: "retrieve_quote",
        protocol: uniQuoteRoute?.protocols.find((p) => p.startsWith("uniswap")) ?? "uniswap-v3",
        networks: [unichainNetwork],
        assets: uniQuoteRoute ? [uniQuoteRoute.sourceAsset.assetId, unichainContracts.usdc] : [unichainContracts.usdc],
        checks: {
          protocolCompatible: protocolOk,
          networkCompatible: netOk,
          assetCompatible: true,
          verifiedAvailable: unichainAvail,
          associationsReady: true,
          allowancesReady: true,
          signingAuthorityPresent: true,
          policyPermitted: policyRes.permitted,
          executableLiquidityReady: unichainAvail,
          capitalAvailable: true,
          costWithinBudget: true,
          deadlineFeasible: deadlineRes.feasible,
          recoverable: true,
        },
        epistemic: uniQuoteRoute?.epistemic ?? "derived",
        executableOut: uniQuoteRoute?.executableExpectedOut ?? null,
        estimatedCostUsdc: "0",
        estimatedDurationSeconds: 3,
        requiredCapitalBaseUnits: "0",
        recoveryCharacteristics: {
          cancellableBeforeSubmit: true,
          recoverableInFlight: true,
          requiresDestinationReconciliation: false,
        },
        rejectionReasons: reasons,
      })
    );
  }

  // 5. Unichain swap (execute_external_conversion)
  const swapCross =
    crossChainRoutes.find(
      (r) =>
        r.operations.includes("uniswap-swap") &&
        (unichainNetwork === "unichain-sepolia" ? !r.operations.includes("cross-chain-transfer") : true)
    ) ??
    crossChainRoutes.find((r) => r.operations.includes("uniswap-swap")) ??
    primaryCross;
  {
    const reasons: string[] = [];
    const protocol = swapCross?.protocols.find((p) => p.startsWith("uniswap")) ?? "uniswap-v3";
    const protocolOk =
      Boolean(unichainContracts.swapRouter02) &&
      (swapCross === null || swapCross.feasibility.supported);
    if (!protocolOk) reasons.push(`Uniswap swap protocol (${protocol}) is unsupported on ${unichainNetwork}.`);

    const netOk = networksMatchObjectiveFunding([unichainNetwork], interpretation);
    if (!netOk) reasons.push(`Network ${unichainNetwork} is not permitted by objective funding constraints.`);

    const srcAsset = swapCross?.sourceAsset.assetId ?? unichainContracts.usdc;
    const outAsset = unichainContracts.usdt0 ?? unichainContracts.usdc;
    const assetOk =
      assetAllowedInObjective(srcAsset, interpretation) &&
      (unichainContracts.usdt0 !== null || Boolean(swapCross?.feasibility.supported));
    if (!assetOk) reasons.push(`Unichain conversion output asset is unsupported or unapproved on ${unichainNetwork}.`);

    const unichainAvail = state.networkAvailability[unichainNetwork]?.status === "available";
    const verifiedOk = unichainAvail && swapCross !== null && swapCross.epistemic !== "unknown";
    if (!verifiedOk) reasons.push(swapCross === null ? "No verified Unichain swap route observed." : `Network ${unichainNetwork} is unavailable.`);

    const srcLedger = findPrimaryWallet(state, unichainNetwork, srcAsset, options);
    const allowRes = checkAllowancesForLedger(srcLedger, swapCross?.executableAmountIn ?? null, swapCross, protocol);
    if (!allowRes.ready && allowRes.reason) reasons.push(allowRes.reason);

    const sigOk = hasSigningAuthorityOnNetwork(state, unichainNetwork, options);
    if (!sigOk) reasons.push(`No signing authority on ${unichainNetwork}.`);

    const policyRes = isPolicyOperationAllowed(state, "uniswap-swap", [unichainNetwork]);
    reasons.push(...policyRes.reasons);
    let policySizeOk = policyRes.permitted;
    if (
      swapCross?.executableExpectedOut &&
      cmpUnits(swapCross.executableExpectedOut, state.policy.maxPerOperationUsdc) > 0
    ) {
      policySizeOk = false;
      reasons.push(`Swap output (${swapCross.executableExpectedOut}) exceeds single-operation policy cap.`);
    }

    const liqRes = computeLiquidityCheck(swapCross, interpretation, true);
    if (!liqRes.ok && liqRes.reason) reasons.push(liqRes.reason);

    const capRes = computeCapitalCheckForRoute(state, interpretation, swapCross);
    if (!capRes.ok && capRes.reason) reasons.push(capRes.reason);

    const costUsdc = swapCross?.costs.totalEstimatedCostUsdc ?? null;
    const costOk = costUsdc !== null && cmpUnits(costUsdc, maxCost) <= 0;
    if (!costOk) reasons.push(costUsdc === null ? "Unichain swap cost is unpriced." : `Cost (${costUsdc}) exceeds budget (${maxCost}).`);

    const durations = estimateRouteDurations(snapshot, swapCross, null);
    const deadlineRes = checkConservativeDeadline(snapshot, interpretation, swapCross, durations.conservative);
    if (!deadlineRes.feasible && deadlineRes.reason) reasons.push(deadlineRes.reason);

    results.push(
      buildCapabilityRecord({
        capabilityId: "unichain-uniswap-swap",
        actionKind: "execute_external_conversion",
        protocol,
        networks: [unichainNetwork],
        assets: [srcAsset, outAsset],
        checks: {
          protocolCompatible: protocolOk,
          networkCompatible: netOk,
          assetCompatible: assetOk,
          verifiedAvailable: verifiedOk,
          associationsReady: true,
          allowancesReady: allowRes.ready,
          signingAuthorityPresent: sigOk,
          policyPermitted: policySizeOk,
          executableLiquidityReady: liqRes.ok,
          capitalAvailable: capRes.ok,
          costWithinBudget: costOk,
          deadlineFeasible: deadlineRes.feasible,
          recoverable: unichainAvail,
        },
        epistemic: swapCross?.epistemic ?? "unknown",
        executableOut: swapCross?.executableExpectedOut ?? null,
        estimatedCostUsdc: costUsdc,
        estimatedDurationSeconds: durations.conservative,
        requiredCapitalBaseUnits: capRes.required,
        recoveryCharacteristics: {
          cancellableBeforeSubmit: true,
          recoverableInFlight: true,
          requiresDestinationReconciliation: false,
        },
        rejectionReasons: reasons,
      })
    );
  }

  // 6. LayerZero USDT0 cross-chain bridge (transfer_cross_chain)
  const usdt0Configured =
    unichainNetwork === "unichain-mainnet" &&
    hederaNetwork === "hedera-mainnet" &&
    Boolean(USDT0_CONTRACTS.mainnet.unichain.oft && USDT0_CONTRACTS.mainnet.hedera.oft);
  {
    const reasons: string[] = [];
    const bridgeRoute = crossChainRoutes.find((r) => r.operations.includes("cross-chain-transfer")) ?? primaryCross;
    const protocolOk =
      usdt0Configured && (bridgeRoute === null || bridgeRoute.feasibility.supported);
    if (!protocolOk) {
      reasons.push(`LayerZero USDT0 bridge is not supported on (${unichainNetwork} -> ${hederaNetwork}).`);
    }

    const netOk = networksMatchObjectiveFunding([unichainNetwork, hederaNetwork], interpretation);
    if (!netOk) reasons.push(`Cross-chain networks (${unichainNetwork} -> ${hederaNetwork}) are not permitted by objective.`);

    const usdt0Unichain = UNICHAIN_PROTOCOL_CONTRACTS[unichainNetwork].usdt0;
    const usdt0Hedera = hederaNetwork === "hedera-mainnet" ? USDT0_CONTRACTS.mainnet.hedera.tokenId : null;
    const assetOk = usdt0Unichain !== null && usdt0Hedera !== null && (bridgeRoute?.destinationCompatible ?? true);
    if (!assetOk) reasons.push("USDT0 token pair or destination compatibility is missing.");

    const unichainAvail = state.networkAvailability[unichainNetwork]?.status === "available";
    const hederaAvail = state.networkAvailability[hederaNetwork]?.status === "available";
    const verifiedOk = unichainAvail && hederaAvail && bridgeRoute !== null && bridgeRoute.epistemic !== "unknown";
    if (!verifiedOk) reasons.push("Cross-chain bridge route or network availability is unverified.");

    const assocRes = checkHederaAssociationsForAsset(
      state,
      hederaNetwork,
      usdt0Hedera ?? interpretation.assetId,
      bridgeRoute
    );
    if (!assocRes.ready && assocRes.reason) reasons.push(assocRes.reason);

    const destUsdcAssoc = checkHederaAssociationsForAsset(state, hederaNetwork, interpretation.assetId, bridgeRoute);
    if (!destUsdcAssoc.ready && destUsdcAssoc.reason) reasons.push(destUsdcAssoc.reason);

    const srcLedger = findPrimaryWallet(state, unichainNetwork, bridgeRoute?.sourceAsset.assetId ?? unichainContracts.usdc, options);
    const allowRes = checkAllowancesForLedger(srcLedger, bridgeRoute?.executableAmountIn ?? null, bridgeRoute, "usdt0-oft-v2");
    if (!allowRes.ready && allowRes.reason) reasons.push(allowRes.reason);

    const sigOk =
      hasSigningAuthorityOnNetwork(state, unichainNetwork, options) &&
      hasSigningAuthorityOnNetwork(state, hederaNetwork, options);
    if (!sigOk) reasons.push("Signing authority missing on Unichain source or Hedera destination.");

    const policyRes = isPolicyOperationAllowed(state, "cross-chain-transfer", [unichainNetwork, hederaNetwork]);
    reasons.push(...policyRes.reasons);
    let policySizeOk = policyRes.permitted;
    if (
      bridgeRoute?.executableExpectedOut &&
      cmpUnits(bridgeRoute.executableExpectedOut, state.policy.maxPerOperationUsdc) > 0
    ) {
      policySizeOk = false;
      reasons.push(`Bridge amount (${bridgeRoute.executableExpectedOut}) exceeds single-operation policy cap.`);
    }

    const liqRes = computeLiquidityCheck(bridgeRoute, interpretation, false);
    if (!liqRes.ok && liqRes.reason) reasons.push(liqRes.reason);

    const capRes = computeCapitalCheckForRoute(state, interpretation, bridgeRoute);
    if (!capRes.ok && capRes.reason) reasons.push(capRes.reason);

    const costUsdc = bridgeRoute?.costs.totalEstimatedCostUsdc ?? null;
    const costOk = costUsdc !== null && cmpUnits(costUsdc, maxCost) <= 0;
    if (!costOk) reasons.push(costUsdc === null ? "Cross-chain bridge cost is unpriced." : `Bridge cost (${costUsdc}) exceeds budget (${maxCost}).`);

    const durations = estimateRouteDurations(snapshot, bridgeRoute, null);
    const deadlineRes = checkConservativeDeadline(snapshot, interpretation, bridgeRoute, durations.conservative);
    if (!deadlineRes.feasible && deadlineRes.reason) reasons.push(deadlineRes.reason);

    const recoverable = unichainAvail && hederaAvail && (bridgeRoute?.destinationCompatible ?? false);
    if (!recoverable) reasons.push("Cross-chain destination reconciliation cannot be guaranteed.");

    results.push(
      buildCapabilityRecord({
        capabilityId: "layerzero-usdt0-bridge",
        actionKind: "transfer_cross_chain",
        protocol: "usdt0-oft-v2",
        networks: [unichainNetwork, hederaNetwork],
        assets: [usdt0Unichain ?? "USDT0", usdt0Hedera ?? "USDT0"],
        checks: {
          protocolCompatible: protocolOk,
          networkCompatible: netOk,
          assetCompatible: assetOk,
          verifiedAvailable: verifiedOk,
          associationsReady: assocRes.ready && destUsdcAssoc.ready,
          allowancesReady: allowRes.ready,
          signingAuthorityPresent: sigOk,
          policyPermitted: policySizeOk,
          executableLiquidityReady: liqRes.ok,
          capitalAvailable: capRes.ok,
          costWithinBudget: costOk,
          deadlineFeasible: deadlineRes.feasible,
          recoverable,
        },
        epistemic: bridgeRoute?.epistemic ?? "unknown",
        executableOut: bridgeRoute?.executableExpectedOut ?? null,
        estimatedCostUsdc: costUsdc,
        estimatedDurationSeconds: durations.conservative,
        requiredCapitalBaseUnits: capRes.required,
        recoveryCharacteristics: {
          cancellableBeforeSubmit: true,
          recoverableInFlight: true,
          requiresDestinationReconciliation: true,
        },
        rejectionReasons: reasons,
      })
    );
  }

  // 7. LayerZero destination verify (verify_destination_receipt)
  {
    const reasons: string[] = [];
    const hederaAvail = state.networkAvailability[hederaNetwork]?.status === "available";
    if (!usdt0Configured) reasons.push(`USDT0 destination verification unsupported on ${hederaNetwork}.`);
    if (!hederaAvail) reasons.push(`Destination network ${hederaNetwork} is unavailable.`);
    const policyRes = isPolicyOperationAllowed(state, "read_only", [hederaNetwork]);
    reasons.push(...policyRes.reasons);
    const deadlineRes = checkConservativeDeadline(snapshot, interpretation, primaryCross, 15);
    if (!deadlineRes.feasible && deadlineRes.reason) reasons.push(deadlineRes.reason);

    results.push(
      buildCapabilityRecord({
        capabilityId: "layerzero-destination-verify",
        actionKind: "verify_destination_receipt",
        protocol: "usdt0-oft-v2",
        networks: [hederaNetwork],
        assets: [hederaNetwork === "hedera-mainnet" ? USDT0_CONTRACTS.mainnet.hedera.tokenId : "USDT0"],
        checks: {
          protocolCompatible: usdt0Configured,
          networkCompatible: interpretation.network === hederaNetwork,
          assetCompatible: usdt0Configured,
          verifiedAvailable: hederaAvail && usdt0Configured,
          associationsReady: true,
          allowancesReady: true,
          signingAuthorityPresent: true,
          policyPermitted: policyRes.permitted,
          executableLiquidityReady: usdt0Configured,
          capitalAvailable: true,
          costWithinBudget: true,
          deadlineFeasible: deadlineRes.feasible,
          recoverable: true,
        },
        epistemic: "derived",
        executableOut: primaryCross?.executableExpectedOut ?? null,
        estimatedCostUsdc: "0",
        estimatedDurationSeconds: 15,
        requiredCapitalBaseUnits: "0",
        recoveryCharacteristics: {
          cancellableBeforeSubmit: true,
          recoverableInFlight: true,
          requiresDestinationReconciliation: true,
        },
        rejectionReasons: reasons,
      })
    );
  }

  // 8. Hedera destination convert (USDT0 -> USDC)
  {
    const reasons: string[] = [];
    const destRoute =
      localRoutes.find((r) => sameAsset(r.sourceAsset.assetId, USDT0_CONTRACTS.mainnet.hedera.tokenId)) ??
      crossChainRoutes.find((r) => r.operations.includes("local-swap") && sameAsset(r.destinationAsset.assetId, interpretation.assetId)) ??
      null;
    const protocolOk = usdt0Configured && (destRoute === null || destRoute.feasibility.supported);
    if (!protocolOk) reasons.push(`Destination USDT0->USDC conversion is unsupported on ${hederaNetwork}.`);

    const netOk = networksMatchObjectiveFunding([hederaNetwork], interpretation);
    const assetOk = sameAsset(interpretation.assetId, hederaUsdc) && usdt0Configured;
    const hederaAvail = state.networkAvailability[hederaNetwork]?.status === "available";
    const verifiedOk = hederaAvail && destRoute !== null && destRoute.epistemic !== "unknown";
    if (!verifiedOk) reasons.push("Destination USDT0->USDC conversion route is unverified.");

    const assocRes = checkHederaAssociationsForAsset(state, hederaNetwork, interpretation.assetId, destRoute);
    if (!assocRes.ready && assocRes.reason) reasons.push(assocRes.reason);

    const sigOk = hasSigningAuthorityOnNetwork(state, hederaNetwork, options);
    if (!sigOk) reasons.push(`Signing authority missing on ${hederaNetwork}.`);

    const policyRes = isPolicyOperationAllowed(state, "local-swap", [hederaNetwork]);
    reasons.push(...policyRes.reasons);

    const liqRes = computeLiquidityCheck(destRoute, interpretation, true);
    if (!liqRes.ok && liqRes.reason) reasons.push(liqRes.reason);

    const costUsdc = destRoute?.costs.totalEstimatedCostUsdc ?? null;
    const costOk = costUsdc !== null && cmpUnits(costUsdc, maxCost) <= 0;
    if (!costOk) reasons.push(costUsdc === null ? "Destination conversion cost unpriced." : "Destination conversion cost exceeds budget.");

    const durations = estimateRouteDurations(snapshot, destRoute, null);
    const deadlineRes = checkConservativeDeadline(snapshot, interpretation, destRoute, durations.conservative);
    if (!deadlineRes.feasible && deadlineRes.reason) reasons.push(deadlineRes.reason);

    results.push(
      buildCapabilityRecord({
        capabilityId: "hedera-destination-convert",
        actionKind: "convert_destination_asset",
        protocol: "saucerswap-v2",
        networks: [hederaNetwork],
        assets: [USDT0_CONTRACTS.mainnet.hedera.tokenId, interpretation.assetId],
        checks: {
          protocolCompatible: protocolOk,
          networkCompatible: netOk,
          assetCompatible: assetOk,
          verifiedAvailable: verifiedOk,
          associationsReady: assocRes.ready,
          allowancesReady: true,
          signingAuthorityPresent: sigOk,
          policyPermitted: policyRes.permitted,
          executableLiquidityReady: liqRes.ok,
          capitalAvailable: destRoute !== null && destRoute.executableExpectedOut !== null,
          costWithinBudget: costOk,
          deadlineFeasible: deadlineRes.feasible,
          recoverable: hederaAvail,
        },
        epistemic: destRoute?.epistemic ?? "unknown",
        executableOut: destRoute?.executableExpectedOut ?? null,
        estimatedCostUsdc: costUsdc,
        estimatedDurationSeconds: durations.conservative,
        requiredCapitalBaseUnits: destRoute?.executableAmountIn ?? null,
        recoveryCharacteristics: {
          cancellableBeforeSubmit: true,
          recoverableInFlight: true,
          requiresDestinationReconciliation: false,
        },
        rejectionReasons: reasons,
      })
    );
  }

  // 9. Hedera token association
  {
    const reasons: string[] = [];
    const hederaAvail = state.networkAvailability[hederaNetwork]?.status === "available";
    if (!hederaAvail) reasons.push(`Network ${hederaNetwork} is unavailable.`);
    const sigOk = hasSigningAuthorityOnNetwork(state, hederaNetwork, options);
    if (!sigOk) reasons.push(`Signing authority missing on ${hederaNetwork} for token association.`);
    const policyRes = isPolicyOperationAllowed(state, "prerequisite", [hederaNetwork]);
    reasons.push(...policyRes.reasons);
    const hbarLedger = findPrimaryWallet(state, hederaNetwork, "HBAR", options);
    const hasGas = hbarLedger ? hbarLedger.availableCapital !== null && BigInt(hbarLedger.availableCapital) > ZERO : sigOk;
    if (!hasGas) reasons.push("Insufficient HBAR balance for Hedera token association fee.");
    const assocCost: BaseUnits = "50000";
    const costOk = cmpUnits(assocCost, maxCost) <= 0;
    if (!costOk) reasons.push(`Token association fee (${assocCost}) exceeds execution budget (${maxCost}).`);
    const deadlineRes = checkConservativeDeadline(snapshot, interpretation, null, 15);
    if (!deadlineRes.feasible && deadlineRes.reason) reasons.push(deadlineRes.reason);

    results.push(
      buildCapabilityRecord({
        capabilityId: "hedera-token-associate",
        actionKind: "associate_token",
        protocol: "hedera-hts",
        networks: [hederaNetwork],
        assets: usdt0Configured ? [interpretation.assetId, USDT0_CONTRACTS.mainnet.hedera.tokenId] : [interpretation.assetId],
        checks: {
          protocolCompatible: hederaNetwork.startsWith("hedera-"),
          networkCompatible: interpretation.network === hederaNetwork,
          assetCompatible: !sameAsset(interpretation.assetId, "HBAR"),
          verifiedAvailable: hederaAvail,
          associationsReady: true,
          allowancesReady: true,
          signingAuthorityPresent: sigOk,
          policyPermitted: policyRes.permitted,
          executableLiquidityReady: true,
          capitalAvailable: hasGas,
          costWithinBudget: costOk,
          deadlineFeasible: deadlineRes.feasible,
          recoverable: true,
        },
        epistemic: "observed",
        executableOut: "0",
        estimatedCostUsdc: assocCost,
        estimatedDurationSeconds: 15,
        requiredCapitalBaseUnits: "0",
        recoveryCharacteristics: {
          cancellableBeforeSubmit: true,
          recoverableInFlight: true,
          requiresDestinationReconciliation: false,
        },
        rejectionReasons: reasons,
      })
    );
  }

  // 10. Allowance approval (Unichain / EVM)
  {
    const reasons: string[] = [];
    const unichainAvail = state.networkAvailability[unichainNetwork]?.status === "available";
    if (!unichainAvail) reasons.push(`Network ${unichainNetwork} is unavailable.`);
    const sigOk = hasSigningAuthorityOnNetwork(state, unichainNetwork, options);
    if (!sigOk) reasons.push(`Signing authority missing on ${unichainNetwork} for allowance approval.`);
    const policyRes = isPolicyOperationAllowed(state, "prerequisite", [unichainNetwork]);
    reasons.push(...policyRes.reasons);
    const ethLedger = findPrimaryWallet(state, unichainNetwork, "ETH", options);
    const hasGas = ethLedger
      ? ethLedger.availableCapital !== null && BigInt(ethLedger.availableCapital) > ZERO
      : getLedgersForNetwork(state, unichainNetwork).some((l) => l.walletRole !== "read_only" && l.availableCapital !== null && BigInt(l.availableCapital) > ZERO);
    if (!hasGas) reasons.push(`No native gas or active capital on ${unichainNetwork} to submit allowance approval.`);
    const approveCost: BaseUnits = "50000";
    const costOk = cmpUnits(approveCost, maxCost) <= 0;
    if (!costOk) reasons.push(`Allowance approval fee (${approveCost}) exceeds execution budget (${maxCost}).`);
    const deadlineRes = checkConservativeDeadline(snapshot, interpretation, null, 15);
    if (!deadlineRes.feasible && deadlineRes.reason) reasons.push(deadlineRes.reason);

    results.push(
      buildCapabilityRecord({
        capabilityId: "erc20-allowance-approve",
        actionKind: "approve_allowance",
        protocol: "erc20-permit2",
        networks: [unichainNetwork],
        assets: [unichainContracts.usdc, ...(unichainContracts.usdt0 ? [unichainContracts.usdt0] : [])],
        checks: {
          protocolCompatible: Boolean(unichainContracts.permit2),
          networkCompatible: networksMatchObjectiveFunding([unichainNetwork], interpretation),
          assetCompatible: true,
          verifiedAvailable: unichainAvail,
          associationsReady: true,
          allowancesReady: true,
          signingAuthorityPresent: sigOk,
          policyPermitted: policyRes.permitted,
          executableLiquidityReady: true,
          capitalAvailable: hasGas,
          costWithinBudget: costOk,
          deadlineFeasible: deadlineRes.feasible,
          recoverable: true,
        },
        epistemic: "observed",
        executableOut: "0",
        estimatedCostUsdc: approveCost,
        estimatedDurationSeconds: 15,
        requiredCapitalBaseUnits: "0",
        recoveryCharacteristics: {
          cancellableBeforeSubmit: true,
          recoverableInFlight: true,
          requiresDestinationReconciliation: false,
        },
        rejectionReasons: reasons,
      })
    );
  }

  // 11. x402 evidence acquisition
  {
    const reasons: string[] = [];
    const eligibleProviders = evidence.evsiInputs.eligibleCandidateProviders.filter((p) => !p.redundantWithActiveEvidence);
    const hasProvider = eligibleProviders.length > 0;
    if (!hasProvider) reasons.push("No non-redundant eligible ENS/x402 evidence providers available.");

    const minProviderPrice = hasProvider
      ? eligibleProviders.reduce((min, p) => (cmpUnits(p.maxPriceUsdc, min) < 0 ? p.maxPriceUsdc : min), eligibleProviders[0].maxPriceUsdc)
      : null;

    const intelBudget = minUnits(interpretation.maxIntelligenceBudgetUsdc, state.policy.maxIntelligenceBudgetUsdc);
    const costOk = minProviderPrice !== null && cmpUnits(minProviderPrice, intelBudget) <= 0;
    if (!costOk) {
      reasons.push(
        minProviderPrice === null
          ? "No provider price available for x402 acquisition."
          : `Provider price (${minProviderPrice}) exceeds intelligence budget (${intelBudget}).`
      );
    }

    const sigOk =
      hasSigningAuthorityOnNetwork(state, unichainNetwork, options) ||
      hasSigningAuthorityOnNetwork(state, hederaNetwork, options);
    if (!sigOk) reasons.push("No signing authority to authorize x402 micropayment.");

    const policyRes = isPolicyOperationAllowed(state, "evidence-purchase", [state.settlementNetwork]);
    reasons.push(...policyRes.reasons);

    const settlementAvail = state.settlementTotals.availableCapital;
    const unichainUsdcLedger = findPrimaryWallet(state, unichainNetwork, unichainContracts.usdc, options);
    const availablePay = unichainUsdcLedger?.availableCapital ?? settlementAvail;
    const capOk =
      availablePay !== null &&
      minProviderPrice !== null &&
      BigInt(availablePay) >= BigInt(minProviderPrice);
    if (!capOk) reasons.push("Insufficient available USDC balance to pay for x402 evidence.");

    const deadlineRes = checkConservativeDeadline(snapshot, interpretation, null, 20);
    if (!deadlineRes.feasible && deadlineRes.reason) reasons.push(deadlineRes.reason);

    results.push(
      buildCapabilityRecord({
        capabilityId: "x402-evidence-acquire",
        actionKind: "acquire_evidence",
        protocol: "x402-ens",
        networks: [unichainNetwork],
        assets: [unichainContracts.usdc],
        checks: {
          protocolCompatible: hasProvider,
          networkCompatible: true,
          assetCompatible: true,
          verifiedAvailable: hasProvider,
          associationsReady: true,
          allowancesReady: true,
          signingAuthorityPresent: sigOk,
          policyPermitted: policyRes.permitted,
          executableLiquidityReady: hasProvider,
          capitalAvailable: capOk,
          costWithinBudget: costOk,
          deadlineFeasible: deadlineRes.feasible,
          recoverable: true,
        },
        epistemic: "derived",
        executableOut: "0",
        estimatedCostUsdc: minProviderPrice,
        estimatedDurationSeconds: 15,
        requiredCapitalBaseUnits: minProviderPrice,
        recoveryCharacteristics: {
          cancellableBeforeSubmit: true,
          recoverableInFlight: false,
          requiresDestinationReconciliation: false,
        },
        rejectionReasons: reasons,
      })
    );
  }

  // 12. Reconcile transaction
  {
    const reasons: string[] = [];
    const hederaAvail = state.networkAvailability[hederaNetwork]?.status === "available";
    if (!hederaAvail) reasons.push(`Network ${hederaNetwork} unavailable for settlement reconciliation.`);
    const policyRes = isPolicyOperationAllowed(state, "read_only", [hederaNetwork]);
    reasons.push(...policyRes.reasons);
    const deadlineRes = checkConservativeDeadline(snapshot, interpretation, null, 5);
    if (!deadlineRes.feasible && deadlineRes.reason) reasons.push(deadlineRes.reason);

    results.push(
      buildCapabilityRecord({
        capabilityId: "transaction-reconcile",
        actionKind: "reconcile_transaction",
        protocol: "axiom-reconciliation",
        networks: [hederaNetwork],
        assets: [interpretation.assetId],
        checks: {
          protocolCompatible: true,
          networkCompatible: interpretation.network === hederaNetwork,
          assetCompatible: sameAsset(interpretation.assetId, state.settlementAsset.assetId),
          verifiedAvailable: hederaAvail,
          associationsReady: true,
          allowancesReady: true,
          signingAuthorityPresent: true,
          policyPermitted: policyRes.permitted,
          executableLiquidityReady: true,
          capitalAvailable: true,
          costWithinBudget: true,
          deadlineFeasible: deadlineRes.feasible,
          recoverable: true,
        },
        epistemic: "derived",
        executableOut: "0",
        estimatedCostUsdc: "0",
        estimatedDurationSeconds: 5,
        requiredCapitalBaseUnits: "0",
        recoveryCharacteristics: {
          cancellableBeforeSubmit: true,
          recoverableInFlight: true,
          requiresDestinationReconciliation: false,
        },
        rejectionReasons: reasons,
      })
    );
  }

  // Touch maxCapEx so linter never flags unused if used in planner
  void maxCapEx;
  return results;
}

function isResolvableWithPrerequisites(
  state: FinancialStateSnapshot,
  cap: CapabilityQualification,
  associateCap: CapabilityQualification | undefined,
  approveCap: CapabilityQualification | undefined,
  opKind: ExecutionOperationKind | "prerequisite" | "read_only" | "evidence-purchase",
  route?: ExecutableRouteCandidate | null
): boolean {
  if (cap.qualified) return true;
  const c = cap.checks;
  const opPermitted = isPolicyOperationAllowed(state, opKind, cap.networks).permitted;
  let minTxUsdc = ZERO;
  if (route && isValidBaseUnits(route.minimumTransactionAmount)) {
    if (route.executableAmountIn && route.executableExpectedOut && BigInt(route.executableAmountIn) > ZERO) {
      minTxUsdc = divCeil(
        BigInt(route.minimumTransactionAmount) * BigInt(route.executableExpectedOut),
        BigInt(route.executableAmountIn)
      );
    } else if (route.sourceAsset.decimals >= 6) {
      minTxUsdc = BigInt(rescaleDecimalsFloor(route.minimumTransactionAmount, route.sourceAsset.decimals, 6));
    }
  }
  const sizeSplittable =
    opPermitted &&
    minTxUsdc <= BigInt(state.policy.maxPerOperationUsdc);
  const coreOk =
    c.protocolCompatible &&
    c.networkCompatible &&
    c.assetCompatible &&
    c.verifiedAvailable &&
    c.signingAuthorityPresent &&
    (c.policyPermitted || sizeSplittable) &&
    c.executableLiquidityReady &&
    c.costWithinBudget &&
    c.deadlineFeasible &&
    c.recoverable;
  if (!coreOk) return false;
  if (!c.associationsReady && !(associateCap && associateCap.qualified)) return false;
  if (!c.allowancesReady && !(approveCap && approveCap.qualified)) return false;
  return true;
}

function splitTotalCostExact(totalCost: BaseUnits, parts: number): BaseUnits[] {
  if (parts <= 1) return [totalCost];
  const total = toBigIntSafe(totalCost);
  const n = BigInt(parts);
  const base = total / n;
  const rem = total - base * n;
  return Array.from({ length: parts }, (_, idx) => (idx === parts - 1 ? base + rem : base).toString());
}

function splitDurationExact(totalSec: number, parts: number): number[] {
  if (parts <= 1) return [totalSec];
  const base = Math.max(1, Math.floor(totalSec / parts));
  const arr = Array.from({ length: parts }, () => base);
  const sum = base * parts;
  arr[parts - 1] = Math.max(1, arr[parts - 1] + (totalSec - sum));
  return arr;
}

/** 3. Builds typed, dependency-wired financial actions from qualified & prerequisite-resolvable capabilities. */
export function buildActionPrimitives(
  snapshot: UnifiedFinancialWorldSnapshot,
  interpretation: ObjectiveInterpretation,
  capabilities: CapabilityQualification[]
): TypedFinancialAction[] {
  const actions: TypedFinancialAction[] = [];
  const { state, liquidity, evidence } = snapshot;
  const { hederaNetwork, unichainNetwork } = getNetworkPair(snapshot.environment, state.settlementNetwork);
  const capByKind = (kind: ActionPrimitiveKind) => capabilities.filter((c) => c.actionKind === kind);

  const inspectCap = capByKind("inspect_treasury")[0];
  const associateCap = capByKind("associate_token")[0];
  const approveCap = capByKind("approve_allowance")[0];
  const evidenceCap = capByKind("acquire_evidence")[0];
  const reconcileCap = capByKind("reconcile_transaction")[0];
  const verifyDestCap = capByKind("verify_destination_receipt")[0];
  const destConvertCap = capByKind("convert_destination_asset")[0];

  let inspectActionId: string | null = null;
  if (inspectCap?.qualified) {
    inspectActionId = `act-inspect-${hederaNetwork}`;
    const ledger = findPrimaryWallet(state, hederaNetwork, interpretation.assetId);
    actions.push({
      actionId: inspectActionId,
      kind: "inspect_treasury",
      capabilityId: inspectCap.capabilityId,
      network: hederaNetwork,
      protocol: inspectCap.protocol,
      assetId: interpretation.assetId,
      outputAssetId: interpretation.assetId,
      preconditions: [`network_available:${hederaNetwork}`],
      inputs: {
        amount: "0",
        assetId: interpretation.assetId,
        walletId: ledger?.walletId,
        sourceAddress: ledger?.walletAddress,
      },
      outputs: {
        expectedAmount: state.settlementTotals.availableCapital ?? "0",
        assetId: interpretation.assetId,
      },
      stateTransition: `verify_settlement_balance:${interpretation.assetId}`,
      requiredCapitalBaseUnits: "0",
      estimatedCostUsdc: "0",
      expectedDurationSeconds: 2,
      conservativeDurationSeconds: 4,
      failureConditions: ["mirror_node_unreachable", "observation_stale"],
      dependsOn: [],
      authorizationRequired: false,
      settlementVerification: "hedera_mirror_node_balance_query",
      expiresAt: interpretation.deadline,
    });
  }

  let associateActionId: string | null = null;
  if (associateCap?.qualified) {
    associateActionId = `act-associate-${hederaNetwork}`;
    const ledger = findPrimaryWallet(state, hederaNetwork, interpretation.assetId);
    actions.push({
      actionId: associateActionId,
      kind: "associate_token",
      capabilityId: associateCap.capabilityId,
      network: hederaNetwork,
      protocol: associateCap.protocol,
      assetId: interpretation.assetId,
      outputAssetId: null,
      preconditions: [`network_available:${hederaNetwork}`, "signing_authority_present"],
      inputs: {
        amount: "0",
        assetId: interpretation.assetId,
        walletId: ledger?.walletId,
        sourceAddress: ledger?.walletAddress,
      },
      outputs: { expectedAmount: "0", assetId: interpretation.assetId },
      stateTransition: `token_associated:${hederaNetwork}::${interpretation.assetId}=true`,
      requiredCapitalBaseUnits: "0",
      estimatedCostUsdc: associateCap.estimatedCostUsdc ?? "50000",
      expectedDurationSeconds: 8,
      conservativeDurationSeconds: 15,
      failureConditions: ["hts_association_rejected", "insufficient_hbar_fee"],
      dependsOn: inspectActionId ? [inspectActionId] : [],
      authorizationRequired: true,
      settlementVerification: "hedera_mirror_node_token_relationship",
      expiresAt: interpretation.deadline,
    });
  }

  let approveActionId: string | null = null;
  if (approveCap?.qualified) {
    approveActionId = `act-approve-${unichainNetwork}`;
    const unichainContracts = UNICHAIN_PROTOCOL_CONTRACTS[unichainNetwork];
    const ledger = findPrimaryWallet(state, unichainNetwork, unichainContracts.usdc);
    actions.push({
      actionId: approveActionId,
      kind: "approve_allowance",
      capabilityId: approveCap.capabilityId,
      network: unichainNetwork,
      protocol: approveCap.protocol,
      assetId: unichainContracts.usdc,
      outputAssetId: null,
      preconditions: [`network_available:${unichainNetwork}`, "signing_authority_present"],
      inputs: {
        amount: interpretation.incrementalShortfall ?? interpretation.targetBalance,
        assetId: unichainContracts.usdc,
        walletId: ledger?.walletId,
        sourceAddress: ledger?.walletAddress,
      },
      outputs: { expectedAmount: "0", assetId: unichainContracts.usdc },
      stateTransition: `allowance_approved:${unichainNetwork}::${unichainContracts.usdc}`,
      requiredCapitalBaseUnits: "0",
      estimatedCostUsdc: approveCap.estimatedCostUsdc ?? "50000",
      expectedDurationSeconds: 8,
      conservativeDurationSeconds: 15,
      failureConditions: ["erc20_approve_reverted", "insufficient_eth_gas"],
      dependsOn: inspectActionId ? [inspectActionId] : [],
      authorizationRequired: true,
      settlementVerification: "unichain_erc20_approval_receipt",
      expiresAt: interpretation.deadline,
    });
  }

  if (evidenceCap?.qualified) {
    const provider = evidence.evsiInputs.eligibleCandidateProviders.find((p) => !p.redundantWithActiveEvidence);
    if (provider) {
      const ledger = findPrimaryWallet(state, unichainNetwork, UNICHAIN_PROTOCOL_CONTRACTS[unichainNetwork].usdc);
      actions.push({
        actionId: `act-evidence-${provider.providerId}`,
        kind: "acquire_evidence",
        capabilityId: evidenceCap.capabilityId,
        network: unichainNetwork,
        protocol: evidenceCap.protocol,
        assetId: UNICHAIN_PROTOCOL_CONTRACTS[unichainNetwork].usdc,
        outputAssetId: null,
        preconditions: ["intelligence_budget_available", `provider_eligible:${provider.ensName}`],
        inputs: {
          amount: provider.maxPriceUsdc,
          assetId: UNICHAIN_PROTOCOL_CONTRACTS[unichainNetwork].usdc,
          walletId: ledger?.walletId,
          sourceAddress: ledger?.walletAddress,
        },
        outputs: { expectedAmount: "0", assetId: UNICHAIN_PROTOCOL_CONTRACTS[unichainNetwork].usdc },
        stateTransition: `evidence_acquired:${provider.providerId}`,
        requiredCapitalBaseUnits: provider.maxPriceUsdc,
        estimatedCostUsdc: provider.maxPriceUsdc,
        expectedDurationSeconds: 10,
        conservativeDurationSeconds: 15,
        failureConditions: ["x402_payment_failed", "evidence_signature_invalid", "provider_timeout"],
        dependsOn: inspectActionId ? [inspectActionId] : [],
        authorizationRequired: true,
        settlementVerification: "x402_payment_settlement_and_eip712_signature",
        expiresAt: interpretation.deadline,
      });
    }
  }

  const localQuoteCap = capabilities.find((c) => c.capabilityId === "saucerswap-quote");
  const unichainQuoteCap = capabilities.find((c) => c.capabilityId === "unichain-uniswap-quote");

  if (localQuoteCap?.qualified) {
    actions.push({
      actionId: `act-quote-${hederaNetwork}`,
      kind: "retrieve_quote",
      capabilityId: localQuoteCap.capabilityId,
      network: hederaNetwork,
      protocol: localQuoteCap.protocol,
      assetId: interpretation.assetId,
      outputAssetId: interpretation.assetId,
      preconditions: [`network_available:${hederaNetwork}`],
      inputs: { amount: "0", assetId: interpretation.assetId },
      outputs: { expectedAmount: localQuoteCap.executableOut ?? "0", assetId: interpretation.assetId },
      stateTransition: `quote_verified:${hederaNetwork}`,
      requiredCapitalBaseUnits: "0",
      estimatedCostUsdc: "0",
      expectedDurationSeconds: 2,
      conservativeDurationSeconds: 3,
      failureConditions: ["quoter_unavailable", "no_pool_liquidity"],
      dependsOn: inspectActionId ? [inspectActionId] : [],
      authorizationRequired: false,
      settlementVerification: "saucerswap_quoterv2_static_call",
      expiresAt: interpretation.deadline,
    });
  }

  if (unichainQuoteCap?.qualified) {
    actions.push({
      actionId: `act-quote-${unichainNetwork}`,
      kind: "retrieve_quote",
      capabilityId: unichainQuoteCap.capabilityId,
      network: unichainNetwork,
      protocol: unichainQuoteCap.protocol,
      assetId: UNICHAIN_PROTOCOL_CONTRACTS[unichainNetwork].usdc,
      outputAssetId: UNICHAIN_PROTOCOL_CONTRACTS[unichainNetwork].usdt0 ?? UNICHAIN_PROTOCOL_CONTRACTS[unichainNetwork].usdc,
      preconditions: [`network_available:${unichainNetwork}`],
      inputs: {
        amount: interpretation.incrementalShortfall ?? interpretation.targetBalance,
        assetId: UNICHAIN_PROTOCOL_CONTRACTS[unichainNetwork].usdc,
      },
      outputs: { expectedAmount: unichainQuoteCap.executableOut ?? "0", assetId: UNICHAIN_PROTOCOL_CONTRACTS[unichainNetwork].usdc },
      stateTransition: `quote_verified:${unichainNetwork}`,
      requiredCapitalBaseUnits: "0",
      estimatedCostUsdc: "0",
      expectedDurationSeconds: 2,
      conservativeDurationSeconds: 3,
      failureConditions: ["rpc_unavailable", "pool_depth_insufficient"],
      dependsOn: inspectActionId ? [inspectActionId] : [],
      authorizationRequired: false,
      settlementVerification: "uniswap_quoter_simulation",
      expiresAt: interpretation.deadline,
    });
  }

  // Local routes
  const localCaps = capByKind("execute_local_conversion");
  for (const route of (liquidity?.candidates ?? []).filter((c) => c.category === "hedera_local")) {
    const cap =
      localCaps.find((c) => c.capabilityId === `saucerswap-local-swap::${route.sourceAsset.symbol}`) ??
      localCaps[0];
    if (!cap) continue;
    const spendableLedger = findPrimaryWallet(state, route.sourceAsset.network, route.sourceAsset.assetId);
    const hasMinCap =
      spendableLedger?.availableCapital !== null &&
      spendableLedger !== null &&
      BigInt(spendableLedger.availableCapital) >= BigInt(route.minimumTransactionAmount);
    const opKind: ExecutionOperationKind = route.operations.includes("settlement-transfer") && !route.operations.includes("local-swap")
      ? "settlement-transfer"
      : "local-swap";
    const usable =
      cap.qualified ||
      (isResolvableWithPrerequisites(state, cap, associateCap, approveCap, opKind, route) &&
        hasMinCap);
    if (!usable || route.executableAmountIn === null || route.executableExpectedOut === null) continue;

    const deps: string[] = [];
    if (localQuoteCap?.qualified) deps.push(`act-quote-${hederaNetwork}`);
    else if (inspectActionId) deps.push(inspectActionId);
    if (!cap.checks.associationsReady && associateActionId) deps.push(associateActionId);
    if (!cap.checks.allowancesReady && approveActionId) deps.push(approveActionId);

    const durations = estimateRouteDurations(snapshot, route, 25);

    actions.push({
      actionId: `act-local-${route.routeId}`,
      kind: "execute_local_conversion",
      capabilityId: cap.capabilityId,
      network: route.sourceAsset.network,
      protocol: route.protocols[0] ?? cap.protocol,
      assetId: route.sourceAsset.assetId,
      outputAssetId: route.destinationAsset.assetId,
      preconditions: [
        `liquidity_verified:${route.routeId}`,
        `token_associated:${route.destinationAsset.key}`,
        "signing_authority_present",
      ],
      inputs: {
        amount: route.executableAmountIn,
        assetId: route.sourceAsset.assetId,
        walletId: spendableLedger?.walletId,
        sourceAddress: spendableLedger?.walletAddress,
      },
      outputs: {
        expectedAmount: route.executableExpectedOut,
        minAmount: route.executableMinOut ?? undefined,
        assetId: route.destinationAsset.assetId,
      },
      stateTransition: `settlement_balance:+${route.executableExpectedOut}(${route.destinationAsset.assetId})`,
      requiredCapitalBaseUnits: route.executableAmountIn,
      estimatedCostUsdc: route.costs.totalEstimatedCostUsdc ?? "0",
      expectedDurationSeconds: durations.expected ?? 25,
      conservativeDurationSeconds: durations.conservative ?? 45,
      failureConditions: ["slippage_exceeded", "quote_expired", "pool_liquidity_changed"],
      dependsOn: deps,
      authorizationRequired: true,
      approvedOperationKind: opKind,
      settlementVerification: "hedera_mirror_node_tx_receipt_and_balance_delta",
      expiresAt: route.expiresAt,
    });
  }

  // External + Cross-chain routes
  const extCap = capByKind("execute_external_conversion")[0];
  const bridgeCap = capByKind("transfer_cross_chain")[0];
  for (const route of (liquidity?.candidates ?? []).filter((c) => c.category === "cross_chain" || c.category === "mixed")) {
    const needsSwap = route.operations.includes("uniswap-swap");
    const needsDestConvert = route.operations.includes("local-swap") && !sameAsset(route.destinationAsset.assetId, USDT0_CONTRACTS.mainnet.hedera.tokenId);
    const spendableLedger = findPrimaryWallet(state, route.sourceAsset.network, route.sourceAsset.assetId);
    const hasMinCap =
      spendableLedger?.availableCapital !== null &&
      spendableLedger !== null &&
      BigInt(spendableLedger.availableCapital) >= BigInt(route.minimumTransactionAmount);

    const bridgeUsable =
      bridgeCap &&
      (bridgeCap.qualified ||
        (isResolvableWithPrerequisites(
          state,
          bridgeCap,
          associateCap,
          approveCap,
          "cross-chain-transfer",
          route
        ) &&
          hasMinCap));
    const swapUsable =
      !needsSwap ||
      (extCap &&
        (extCap.qualified ||
          (isResolvableWithPrerequisites(
            state,
            extCap,
            associateCap,
            approveCap,
            "uniswap-swap",
            route
          ) &&
            hasMinCap)));
    const destUsable =
      !needsDestConvert ||
      (destConvertCap &&
        (destConvertCap.qualified ||
          isResolvableWithPrerequisites(
            state,
            destConvertCap,
            associateCap,
            approveCap,
            "local-swap",
            route
          )));
    if (!bridgeUsable || !swapUsable || !destUsable || !verifyDestCap?.qualified) continue;
    if (route.executableAmountIn === null || route.executableExpectedOut === null) continue;

    const totalCost = route.costs.totalEstimatedCostUsdc ?? "0";
    const totalExpectedSec = route.estimatedSettlementSeconds ?? 180;
    const totalConservativeSec = estimateRouteDurations(snapshot, route, totalExpectedSec).conservative ?? 240;
    const legsCount = 1 + (needsSwap ? 1 : 0) + (needsDestConvert ? 1 : 0);
    const legCosts = splitTotalCostExact(totalCost, legsCount);
    const legExpected = splitDurationExact(totalExpectedSec, legsCount + 1);
    const legConservative = splitDurationExact(totalConservativeSec, legsCount + 1);
    let costIdx = 0;
    let timeIdx = 0;

    const usdt0Unichain = UNICHAIN_PROTOCOL_CONTRACTS[unichainNetwork].usdt0 ?? "USDT0";
    const usdt0Hedera = USDT0_CONTRACTS.mainnet.hedera.tokenId;
    let prevId: string | null = unichainQuoteCap?.qualified ? `act-quote-${unichainNetwork}` : inspectActionId;

    if (needsSwap && extCap) {
      const swapDeps = prevId ? [prevId] : [];
      if (!extCap.checks.allowancesReady && approveActionId) swapDeps.push(approveActionId);
      const swapId = `act-ext-swap-${route.routeId}`;
      actions.push({
        actionId: swapId,
        kind: "execute_external_conversion",
        capabilityId: extCap.capabilityId,
        network: unichainNetwork,
        protocol: route.protocols.find((p) => p.startsWith("uniswap")) ?? extCap.protocol,
        assetId: route.sourceAsset.assetId,
        outputAssetId: usdt0Unichain,
        preconditions: [`liquidity_verified:${route.routeId}`, "allowance_ready", "signing_authority_present"],
        inputs: {
          amount: route.executableAmountIn,
          assetId: route.sourceAsset.assetId,
          walletId: spendableLedger?.walletId,
          sourceAddress: spendableLedger?.walletAddress,
        },
        outputs: {
          expectedAmount: route.executableExpectedOut,
          minAmount: route.executableMinOut ?? undefined,
          assetId: usdt0Unichain,
        },
        stateTransition: `unichain_usdt0:+${route.executableExpectedOut}`,
        requiredCapitalBaseUnits: route.executableAmountIn,
        estimatedCostUsdc: legCosts[costIdx++],
        expectedDurationSeconds: legExpected[timeIdx],
        conservativeDurationSeconds: legConservative[timeIdx++],
        failureConditions: ["uniswap_revert", "slippage_exceeded", "quote_expired"],
        dependsOn: swapDeps,
        authorizationRequired: true,
        approvedOperationKind: "uniswap-swap",
        settlementVerification: "unichain_rpc_swap_receipt",
        expiresAt: route.expiresAt,
      });
      prevId = swapId;
    }

    const bridgeDeps = prevId ? [prevId] : [];
    if (!needsSwap && !bridgeCap.checks.allowancesReady && approveActionId) bridgeDeps.push(approveActionId);
    if (!bridgeCap.checks.associationsReady && associateActionId) bridgeDeps.push(associateActionId);
    const bridgeId = `act-bridge-${route.routeId}`;
    actions.push({
      actionId: bridgeId,
      kind: "transfer_cross_chain",
      capabilityId: bridgeCap.capabilityId,
      network: unichainNetwork,
      protocol: "usdt0-oft-v2",
      assetId: usdt0Unichain,
      outputAssetId: usdt0Hedera,
      preconditions: ["source_usdt0_available", "destination_compatible", "signing_authority_present"],
      inputs: {
        amount: needsSwap ? route.executableExpectedOut : route.executableAmountIn,
        assetId: usdt0Unichain,
        walletId: spendableLedger?.walletId,
        sourceAddress: spendableLedger?.walletAddress,
      },
      outputs: {
        expectedAmount: route.executableExpectedOut,
        minAmount: route.executableMinOut ?? undefined,
        assetId: usdt0Hedera,
      },
      stateTransition: `bridge_in_flight:${unichainNetwork}->${hederaNetwork}(${usdt0Hedera})`,
      requiredCapitalBaseUnits: needsSwap ? "0" : route.executableAmountIn,
      estimatedCostUsdc: legCosts[costIdx++],
      expectedDurationSeconds: legExpected[timeIdx],
      conservativeDurationSeconds: legConservative[timeIdx++],
      failureConditions: ["layerzero_send_reverted", "bridge_fee_spike", "relayer_timeout"],
      dependsOn: bridgeDeps,
      authorizationRequired: true,
      approvedOperationKind: "cross-chain-transfer",
      settlementVerification: "layerzero_guid_cross_chain_attestation",
      expiresAt: route.expiresAt,
    });

    const verifyId = `act-verify-dest-${route.routeId}`;
    actions.push({
      actionId: verifyId,
      kind: "verify_destination_receipt",
      capabilityId: verifyDestCap.capabilityId,
      network: hederaNetwork,
      protocol: "usdt0-oft-v2",
      assetId: usdt0Hedera,
      outputAssetId: usdt0Hedera,
      preconditions: [`bridge_submitted:${bridgeId}`],
      inputs: { amount: route.executableExpectedOut, assetId: usdt0Hedera },
      outputs: { expectedAmount: route.executableExpectedOut, assetId: usdt0Hedera },
      stateTransition: `destination_receipt_verified:${hederaNetwork}::${usdt0Hedera}`,
      requiredCapitalBaseUnits: "0",
      estimatedCostUsdc: "0",
      expectedDurationSeconds: legExpected[timeIdx],
      conservativeDurationSeconds: legConservative[timeIdx++],
      failureConditions: ["lz_delivery_delayed", "mirror_node_lag"],
      dependsOn: [bridgeId],
      authorizationRequired: false,
      settlementVerification: "hedera_mirror_node_usdt0_credit_confirmed",
      expiresAt: interpretation.deadline,
    });

    if (needsDestConvert && destConvertCap) {
      const destDeps = [verifyId];
      if (!destConvertCap.checks.associationsReady && associateActionId) destDeps.push(associateActionId);
      const destLedger = findPrimaryWallet(state, hederaNetwork, interpretation.assetId);
      actions.push({
        actionId: `act-dest-convert-${route.routeId}`,
        kind: "convert_destination_asset",
        capabilityId: destConvertCap.capabilityId,
        network: hederaNetwork,
        protocol: "saucerswap-v2",
        assetId: usdt0Hedera,
        outputAssetId: route.destinationAsset.assetId,
        preconditions: [`destination_receipt_verified:${verifyId}`, `token_associated:${route.destinationAsset.key}`],
        inputs: {
          amount: route.executableExpectedOut,
          assetId: usdt0Hedera,
          walletId: destLedger?.walletId,
          sourceAddress: destLedger?.walletAddress,
        },
        outputs: {
          expectedAmount: route.executableExpectedOut,
          minAmount: route.executableMinOut ?? undefined,
          assetId: route.destinationAsset.assetId,
        },
        stateTransition: `settlement_balance:+${route.executableExpectedOut}(${route.destinationAsset.assetId})`,
        requiredCapitalBaseUnits: "0",
        estimatedCostUsdc: legCosts[costIdx++],
        expectedDurationSeconds: legExpected[timeIdx],
        conservativeDurationSeconds: legConservative[timeIdx++],
        failureConditions: ["destination_pool_slippage", "token_association_missing"],
        dependsOn: destDeps,
        authorizationRequired: true,
        approvedOperationKind: "local-swap",
        settlementVerification: "hedera_mirror_node_usdc_credit_confirmed",
        expiresAt: route.expiresAt,
      });
    }
  }

  if (reconcileCap?.qualified) {
    actions.push({
      actionId: `act-reconcile-${hederaNetwork}`,
      kind: "reconcile_transaction",
      capabilityId: reconcileCap.capabilityId,
      network: hederaNetwork,
      protocol: reconcileCap.protocol,
      assetId: interpretation.assetId,
      outputAssetId: interpretation.assetId,
      preconditions: ["execution_completed"],
      inputs: { amount: "0", assetId: interpretation.assetId },
      outputs: { expectedAmount: interpretation.targetBalance, assetId: interpretation.assetId },
      stateTransition: `reconciled_settlement:${hederaNetwork}::${interpretation.assetId}`,
      requiredCapitalBaseUnits: "0",
      estimatedCostUsdc: "0",
      expectedDurationSeconds: 5,
      conservativeDurationSeconds: 5,
      failureConditions: ["finality_pending"],
      dependsOn: [],
      authorizationRequired: false,
      settlementVerification: "hcs_audit_and_mirror_node_finality",
      expiresAt: interpretation.deadline,
    });
  }

  return actions;
}

interface FundingChannel {
  channelId: string;
  route: ExecutableRouteCandidate;
  kind: "local" | "external";
  walletKey: string;
  walletId: string;
  walletAddress: string;
  sourceNetwork: NetworkId;
  sourceAssetId: string;
  sourceDecimals: number;
  destDecimals: number;
  maxOutputUsdc: BaseUnits;
  fullInputRequired: BaseUnits;
  fullCostUsdc: BaseUnits;
  fixedCostUsdc: BaseUnits;
  expectedSeconds: number;
  conservativeSeconds: number;
  riskTier: number;
  requiresAssociate: boolean;
  requiresApprove: boolean;
  needsExternalSwap: boolean;
  needsDestConvert: boolean;
  prerequisiteCostUsdc: BaseUnits;
  prerequisiteSeconds: number;
  templates: {
    quoteAction?: TypedFinancialAction;
    associateAction?: TypedFinancialAction;
    approveAction?: TypedFinancialAction;
    localAction?: TypedFinancialAction;
    extSwapAction?: TypedFinancialAction;
    bridgeAction?: TypedFinancialAction;
    verifyAction?: TypedFinancialAction;
    destConvertAction?: TypedFinancialAction;
  };
}

interface AppliedStep {
  channel: FundingChannel;
  chunkIndex: number;
  outputUsdc: BaseUnits;
  inputBaseUnits: BaseUnits;
  costUsdc: BaseUnits;
  expectedSeconds: number;
  conservativeSeconds: number;
  includeAssociate: boolean;
  includeApprove: boolean;
}

interface SearchStateNode {
  steps: AppliedStep[];
  remainingCapital: Map<string, bigint>;
  remainingRouteOut: Map<string, bigint>;
  associatedTokens: boolean;
  approvedAllowance: boolean;
  coveredUsdc: bigint;
  totalCostUsdc: bigint;
  totalCapitalUsdc: bigint;
  expectedSeconds: number;
  conservativeSeconds: number;
  riskTier: number;
  mode: "sequential" | "parallel";
}

function walletCapitalKey(walletId: string, network: NetworkId, assetId: string): string {
  return `${walletId}::${network}::${normalizeAsset(assetId)}`;
}

function estimateUsdcCostForInput(
  route: ExecutableRouteCandidate,
  inputBaseUnits: BaseUnits,
  outputUsdc: BaseUnits
): BaseUnits {
  // Convert input amount to USDC-equivalent conservatively using route's input/output ratio if needed
  if (sameAsset(route.sourceAsset.assetId, route.destinationAsset.assetId)) {
    return outputUsdc;
  }
  if (route.sourceAsset.symbol === "USDC" || route.sourceAsset.symbol === "USDT0") {
    return rescaleDecimalsFloor(inputBaseUnits, route.sourceAsset.decimals, route.destinationAsset.decimals);
  }
  if (route.executableAmountIn && route.executableExpectedOut && BigInt(route.executableAmountIn) > ZERO) {
    return divCeil(BigInt(inputBaseUnits) * BigInt(route.executableExpectedOut), BigInt(route.executableAmountIn)).toString();
  }
  return outputUsdc;
}

function scaleChannelForOutput(
  channel: FundingChannel,
  desiredOutUsdc: bigint,
  availableInWallet: bigint,
  maxPerOpUsdc: bigint
): {
  outputUsdc: BaseUnits;
  inputBaseUnits: BaseUnits;
  costUsdc: BaseUnits;
  capitalUsdc: BaseUnits;
} | null {
  const maxRouteOut = BigInt(channel.maxOutputUsdc);
  const fullIn = BigInt(channel.fullInputRequired);
  if (maxRouteOut <= ZERO || fullIn <= ZERO) return null;

  let targetOut = desiredOutUsdc;
  if (targetOut > maxRouteOut) targetOut = maxRouteOut;
  if (targetOut > maxPerOpUsdc) targetOut = maxPerOpUsdc;

  const minTx = BigInt(channel.route.minimumTransactionAmount);
  // Check how much output the wallet's available balance can back
  const maxOutFromWallet = (availableInWallet * maxRouteOut) / fullIn;
  if (maxOutFromWallet < targetOut) {
    targetOut = maxOutFromWallet;
  }
  if (targetOut <= ZERO || availableInWallet < minTx) return null;

  const capCostCheck = (outAmt: bigint, inAmt: bigint) =>
    BigInt(estimateUsdcCostForInput(channel.route, inAmt.toString(), outAmt.toString()));

  let actualOut = targetOut;
  let requiredIn =
    actualOut === maxRouteOut ? fullIn : divCeil(actualOut * fullIn, maxRouteOut);
  if (requiredIn > availableInWallet) requiredIn = availableInWallet;
  if (requiredIn < minTx) return null;

  // Enforce maxPerOperationUsdc on BOTH output and USDC-denominated input capital
  let capitalUsdc = capCostCheck(actualOut, requiredIn);
  if (capitalUsdc > maxPerOpUsdc && capitalUsdc > ZERO) {
    actualOut = (actualOut * maxPerOpUsdc) / capitalUsdc;
    if (actualOut <= ZERO) return null;
    requiredIn = actualOut === maxRouteOut ? fullIn : divCeil(actualOut * fullIn, maxRouteOut);
    if (requiredIn > availableInWallet) requiredIn = availableInWallet;
    if (requiredIn < minTx) return null;
    capitalUsdc = capCostCheck(actualOut, requiredIn);
    while (capitalUsdc > maxPerOpUsdc && actualOut > ONE) {
      actualOut -= ONE;
      requiredIn = divCeil(actualOut * fullIn, maxRouteOut);
      if (requiredIn < minTx) return null;
      capitalUsdc = capCostCheck(actualOut, requiredIn);
    }
    if (capitalUsdc > maxPerOpUsdc) return null;
  }

  // Ensure output never exceeds verified pool reserve depth
  if (channel.route.poolReserves && actualOut < maxRouteOut) {
    const resOut = BigInt(channel.route.poolReserves.reserveOut);
    if (resOut > ZERO && actualOut >= resOut) {
      actualOut = resOut - ONE;
    }
  }
  if (actualOut <= ZERO) return null;

  const fullCost = BigInt(channel.fullCostUsdc);
  const fixedCost = BigInt(channel.fixedCostUsdc);
  let scaledCost = fullCost;
  if (actualOut < maxRouteOut) {
    const variablePart = fullCost > fixedCost ? fullCost - fixedCost : ZERO;
    const scaledVar = divCeil(variablePart * actualOut, maxRouteOut);
    scaledCost = fixedCost + scaledVar;
    if (scaledCost > fullCost) scaledCost = fullCost;
  }
  capitalUsdc = capCostCheck(actualOut, requiredIn);
  if (capitalUsdc > maxPerOpUsdc) return null;

  return {
    outputUsdc: actualOut.toString(),
    inputBaseUnits: requiredIn.toString(),
    costUsdc: scaledCost.toString(),
    capitalUsdc: capitalUsdc.toString(),
  };
}

function hasDagCycle(graph: ActionDependencyGraph): boolean {
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const node of graph.nodes) {
    inDegree.set(node.actionId, 0);
    adj.set(node.actionId, []);
  }
  for (const edge of graph.edges) {
    if (!adj.has(edge.from) || !inDegree.has(edge.to)) continue;
    adj.get(edge.from)!.push(edge.to);
    inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
  }
  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }
  let visited = 0;
  while (queue.length > 0) {
    const cur = queue.shift()!;
    visited++;
    for (const nxt of adj.get(cur) ?? []) {
      const d = (inDegree.get(nxt) ?? 0) - 1;
      inDegree.set(nxt, d);
      if (d === 0) queue.push(nxt);
    }
  }
  return visited !== graph.nodes.length;
}

function computeCriticalPathIds(nodes: TypedFinancialAction[], edges: ActionDependencyGraph["edges"]): string[] {
  if (nodes.length === 0) return [];
  const nodeMap = new Map(nodes.map((n) => [n.actionId, n]));
  const longest = new Map<string, { dist: number; prev: string | null }>();
  for (const n of nodes) {
    longest.set(n.actionId, { dist: n.conservativeDurationSeconds, prev: null });
  }
  // Relax edges up to |V| times (DAG guaranteed)
  for (let i = 0; i < nodes.length; i++) {
    for (const e of edges) {
      const u = longest.get(e.from);
      const vNode = nodeMap.get(e.to);
      if (!u || !vNode) continue;
      const cand = u.dist + vNode.conservativeDurationSeconds;
      const cur = longest.get(e.to)!;
      if (cand > cur.dist) {
        longest.set(e.to, { dist: cand, prev: e.from });
      }
    }
  }
  let bestId = nodes[0].actionId;
  let bestDist = -1;
  for (const [id, info] of longest.entries()) {
    if (info.dist > bestDist) {
      bestDist = info.dist;
      bestId = id;
    }
  }
  const path: string[] = [];
  let cursor: string | null = bestId;
  const seen = new Set<string>();
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    path.unshift(cursor);
    cursor = longest.get(cursor)?.prev ?? null;
  }
  return path;
}

function buildStrategyPlanFromState(params: {
  stateNode: SearchStateNode;
  snapshot: UnifiedFinancialWorldSnapshot;
  interpretation: ObjectiveInterpretation;
  shortfall: BaseUnits;
  evidenceStep: { evidenceAction: TypedFinancialAction; decision: EvsiAnalysisResult } | null;
  inspectAction: TypedFinancialAction | undefined;
  reconcileAction: TypedFinancialAction | undefined;
  strategyIndex: number;
}): { plan: CandidateStrategyPlan; riskTier: number; dagCycleDetected: boolean } {
  const { stateNode, snapshot, interpretation, shortfall, evidenceStep, inspectAction, reconcileAction, strategyIndex } = params;
  const nodes: TypedFinancialAction[] = [];
  const edges: ActionDependencyGraph["edges"] = [];
  const allocations: CandidateStrategyPlan["allocations"] = [];
  const operations: CandidateStrategyPlan["operations"] = [];
  const prerequisites: string[] = [];
  const evidenceDependencies: string[] = [];

  let entryNodeId: string | null = null;
  if (inspectAction) {
    const cloneInspect: TypedFinancialAction = { ...inspectAction, dependsOn: [] };
    nodes.push(cloneInspect);
    entryNodeId = cloneInspect.actionId;
  }

  if (evidenceStep) {
    const evNode: TypedFinancialAction = {
      ...evidenceStep.evidenceAction,
      dependsOn: entryNodeId ? [entryNodeId] : [],
    };
    nodes.push(evNode);
    if (entryNodeId) {
      edges.push({ from: entryNodeId, to: evNode.actionId, kind: "conditional" });
    }
    entryNodeId = evNode.actionId;
    evidenceDependencies.push(evidenceStep.decision.providerId ?? evidenceStep.decision.gapId);
    prerequisites.push(`acquire_evidence:${evidenceStep.decision.gapId}`);
  }

  const branchTailIds: string[] = [];
  let prevBranchTailId: string | null = entryNodeId;

  const upsertAllocation = (entry: CandidateStrategyPlan["allocations"][number]) => {
    const cleanAsset = entry.assetId.trim().toLowerCase();
    const cleanRole = entry.role.trim().toLowerCase();
    const existing = allocations.find(
      (a) =>
        a.network === entry.network &&
        a.assetId.trim().toLowerCase() === cleanAsset &&
        a.role.trim().toLowerCase() === cleanRole
    );
    if (existing) {
      existing.amount = exactAdd(existing.amount, entry.amount);
    } else {
      allocations.push({ ...entry });
    }
  };

  for (const step of stateNode.steps) {
    const ch = step.channel;
    const tag = `${ch.channelId}-${step.chunkIndex}`;
    let stepHeadId: string | null = stateNode.mode === "parallel" ? entryNodeId : prevBranchTailId;

    if (step.includeAssociate && ch.templates.associateAction) {
      const assocNode: TypedFinancialAction = {
        ...ch.templates.associateAction,
        actionId: `${ch.templates.associateAction.actionId}-${tag}`,
        dependsOn: stepHeadId ? [stepHeadId] : [],
      };
      nodes.push(assocNode);
      if (stepHeadId) {
        edges.push({ from: stepHeadId, to: assocNode.actionId, kind: evidenceStep && stepHeadId === evidenceStep.evidenceAction.actionId ? "conditional" : "sequential" });
      }
      stepHeadId = assocNode.actionId;
      prerequisites.push(`associate_token:${ch.sourceNetwork}`);
    }

    if (step.includeApprove && ch.templates.approveAction) {
      const approveNode: TypedFinancialAction = {
        ...ch.templates.approveAction,
        actionId: `${ch.templates.approveAction.actionId}-${tag}`,
        inputs: { ...ch.templates.approveAction.inputs, amount: step.inputBaseUnits },
        dependsOn: stepHeadId ? [stepHeadId] : [],
      };
      nodes.push(approveNode);
      if (stepHeadId) {
        edges.push({ from: stepHeadId, to: approveNode.actionId, kind: evidenceStep && stepHeadId === evidenceStep.evidenceAction.actionId ? "conditional" : "sequential" });
      }
      stepHeadId = approveNode.actionId;
      prerequisites.push(`approve_allowance:${ch.sourceNetwork}`);
    }

    upsertAllocation({
      network: ch.sourceNetwork,
      assetId: ch.sourceAssetId,
      amount: step.inputBaseUnits,
      role: ch.kind === "local" ? "local_funding" : "external_funding",
    });

    if (ch.kind === "local" && ch.templates.localAction) {
      const opKind = ch.templates.localAction.approvedOperationKind ?? "local-swap";
      const minOut = applyBpsFloor(
        step.outputUsdc,
        Math.max(0, Math.min(10_000, 10_000 - interpretation.maxSlippageBps))
      );
      const localNode: TypedFinancialAction = {
        ...ch.templates.localAction,
        actionId: `${ch.templates.localAction.actionId}-${tag}`,
        inputs: { ...ch.templates.localAction.inputs, amount: step.inputBaseUnits },
        outputs: { ...ch.templates.localAction.outputs, expectedAmount: step.outputUsdc, minAmount: minOut },
        requiredCapitalBaseUnits: step.inputBaseUnits,
        estimatedCostUsdc: step.costUsdc,
        expectedDurationSeconds: step.expectedSeconds,
        conservativeDurationSeconds: step.conservativeSeconds,
        dependsOn: stepHeadId ? [stepHeadId] : [],
      };
      nodes.push(localNode);
      if (stepHeadId) {
        edges.push({
          from: stepHeadId,
          to: localNode.actionId,
          kind: evidenceStep && stepHeadId === evidenceStep.evidenceAction.actionId ? "conditional" : "sequential",
        });
      }
      operations.push({
        kind: opKind,
        network: ch.sourceNetwork,
        assetId: ch.sourceAssetId,
        amount: step.inputBaseUnits,
      });
      branchTailIds.push(localNode.actionId);
      prevBranchTailId = localNode.actionId;
    } else {
      const legCount = (ch.needsExternalSwap ? 1 : 0) + 1 + (ch.needsDestConvert ? 1 : 0);
      const legCosts = splitTotalCostExact(step.costUsdc, legCount);
      const legExp = splitDurationExact(step.expectedSeconds, legCount + 1);
      const legCons = splitDurationExact(step.conservativeSeconds, legCount + 1);
      let cIdx = 0;
      let tIdx = 0;
      const minOut = applyBpsFloor(
        step.outputUsdc,
        Math.max(0, Math.min(10_000, 10_000 - interpretation.maxSlippageBps))
      );

      if (ch.needsExternalSwap && ch.templates.extSwapAction) {
        const swapNode: TypedFinancialAction = {
          ...ch.templates.extSwapAction,
          actionId: `${ch.templates.extSwapAction.actionId}-${tag}`,
          inputs: { ...ch.templates.extSwapAction.inputs, amount: step.inputBaseUnits },
          outputs: { ...ch.templates.extSwapAction.outputs, expectedAmount: step.outputUsdc, minAmount: minOut },
          requiredCapitalBaseUnits: step.inputBaseUnits,
          estimatedCostUsdc: legCosts[cIdx++],
          expectedDurationSeconds: legExp[tIdx],
          conservativeDurationSeconds: legCons[tIdx++],
          dependsOn: stepHeadId ? [stepHeadId] : [],
        };
        nodes.push(swapNode);
        if (stepHeadId) {
          edges.push({
            from: stepHeadId,
            to: swapNode.actionId,
            kind: evidenceStep && stepHeadId === evidenceStep.evidenceAction.actionId ? "conditional" : "sequential",
          });
        }
        operations.push({
          kind: "uniswap-swap",
          network: ch.sourceNetwork,
          assetId: ch.sourceAssetId,
          amount: step.inputBaseUnits,
        });
        stepHeadId = swapNode.actionId;
      }

      if (ch.templates.bridgeAction) {
        const bridgeAmount = ch.needsExternalSwap ? step.outputUsdc : step.inputBaseUnits;
        const bridgeNode: TypedFinancialAction = {
          ...ch.templates.bridgeAction,
          actionId: `${ch.templates.bridgeAction.actionId}-${tag}`,
          inputs: { ...ch.templates.bridgeAction.inputs, amount: bridgeAmount },
          outputs: { ...ch.templates.bridgeAction.outputs, expectedAmount: step.outputUsdc, minAmount: minOut },
          requiredCapitalBaseUnits: ch.needsExternalSwap ? "0" : step.inputBaseUnits,
          estimatedCostUsdc: legCosts[cIdx++],
          expectedDurationSeconds: legExp[tIdx],
          conservativeDurationSeconds: legCons[tIdx++],
          dependsOn: stepHeadId ? [stepHeadId] : [],
        };
        nodes.push(bridgeNode);
        if (stepHeadId) {
          edges.push({ from: stepHeadId, to: bridgeNode.actionId, kind: "sequential" });
        }
        operations.push({
          kind: "cross-chain-transfer",
          network: ch.sourceNetwork,
          assetId: bridgeNode.assetId,
          amount: bridgeAmount,
        });
        stepHeadId = bridgeNode.actionId;
      }

      if (ch.templates.verifyAction) {
        const verifyNode: TypedFinancialAction = {
          ...ch.templates.verifyAction,
          actionId: `${ch.templates.verifyAction.actionId}-${tag}`,
          inputs: { ...ch.templates.verifyAction.inputs, amount: step.outputUsdc },
          outputs: { ...ch.templates.verifyAction.outputs, expectedAmount: step.outputUsdc },
          expectedDurationSeconds: legExp[tIdx],
          conservativeDurationSeconds: legCons[tIdx++],
          dependsOn: stepHeadId ? [stepHeadId] : [],
        };
        nodes.push(verifyNode);
        if (stepHeadId) {
          edges.push({ from: stepHeadId, to: verifyNode.actionId, kind: "sequential" });
        }
        stepHeadId = verifyNode.actionId;
      }

      if (ch.needsDestConvert && ch.templates.destConvertAction) {
        const destNode: TypedFinancialAction = {
          ...ch.templates.destConvertAction,
          actionId: `${ch.templates.destConvertAction.actionId}-${tag}`,
          inputs: { ...ch.templates.destConvertAction.inputs, amount: step.outputUsdc },
          outputs: { ...ch.templates.destConvertAction.outputs, expectedAmount: step.outputUsdc, minAmount: minOut },
          estimatedCostUsdc: legCosts[cIdx++],
          expectedDurationSeconds: legExp[tIdx],
          conservativeDurationSeconds: legCons[tIdx++],
          dependsOn: stepHeadId ? [stepHeadId] : [],
        };
        nodes.push(destNode);
        if (stepHeadId) {
          edges.push({ from: stepHeadId, to: destNode.actionId, kind: "sequential" });
        }
        operations.push({
          kind: "local-swap",
          network: interpretation.network,
          assetId: destNode.assetId,
          amount: step.outputUsdc,
        });
        stepHeadId = destNode.actionId;
      }

      if (stepHeadId) {
        branchTailIds.push(stepHeadId);
        prevBranchTailId = stepHeadId;
      }
    }
  }

  if (reconcileAction && branchTailIds.length > 0) {
    const tailDeps = stateNode.mode === "parallel" ? branchTailIds : [branchTailIds[branchTailIds.length - 1]];
    const recNode: TypedFinancialAction = {
      ...reconcileAction,
      actionId: `${reconcileAction.actionId}-${strategyIndex}`,
      dependsOn: tailDeps,
    };
    nodes.push(recNode);
    for (const tail of tailDeps) {
      edges.push({
        from: tail,
        to: recNode.actionId,
        kind: stateNode.mode === "parallel" && tailDeps.length > 1 ? "parallel_join" : "sequential",
      });
    }
  }

  const graph: ActionDependencyGraph = {
    nodes,
    edges,
    criticalPathIds: [],
  };
  const dagCycleDetected = hasDagCycle(graph);
  if (!dagCycleDetected) {
    graph.criticalPathIds = computeCriticalPathIds(nodes, edges);
  }

  const hasLocal = stateNode.steps.some((s) => s.channel.kind === "local");
  const hasExternal = stateNode.steps.some((s) => s.channel.kind === "external");
  const coversFull = stateNode.coveredUsdc >= BigInt(shortfall);

  const fundingMode: CandidateStrategyPlan["fundingMode"] = !coversFull
    ? "partial"
    : hasLocal && hasExternal
      ? "mixed"
      : hasLocal
        ? "local"
        : "external";

  const category: CandidateStrategyPlan["category"] =
    hasLocal && hasExternal ? "mixed" : hasLocal ? "hedera_local" : "cross_chain";

  const modeLabel = stateNode.steps.length > 1 ? ` (${stateNode.mode})` : "";
  const sourceLabel =
    hasLocal && hasExternal
      ? "Mixed Hedera + Unichain Split"
      : hasLocal
        ? stateNode.steps.length > 1
          ? "Sequential Hedera Local Split"
          : "Direct Hedera Local Conversion"
        : "Unichain + LayerZero USDT0 Cross-Chain";
  const prefix = coversFull ? "" : "Partial ";
  const evidenceTag = evidenceStep ? " + x402 Evidence" : "";
  const label = `${prefix}${sourceLabel}${modeLabel}${evidenceTag}`;

  const totalCost = exactAdd(
    stateNode.totalCostUsdc.toString(),
    evidenceStep ? evidenceStep.decision.acquisitionCost : "0"
  );
  const evExpSec = evidenceStep ? evidenceStep.evidenceAction.expectedDurationSeconds : 0;
  const evConsSec = evidenceStep ? evidenceStep.evidenceAction.conservativeDurationSeconds : 0;
  const recSec = reconcileAction ? reconcileAction.conservativeDurationSeconds : 0;
  const totalExpected = stateNode.expectedSeconds + evExpSec + (reconcileAction ? reconcileAction.expectedDurationSeconds : 0);
  const totalConservative = stateNode.conservativeSeconds + evConsSec + recSec;

  const strategyId = `strat-${worldRevisionHash({
    objectiveId: interpretation.objectiveId,
    worldRevisionHash: snapshot.revisionHash,
    steps: stateNode.steps.map((s) => [s.channel.channelId, s.outputUsdc, s.inputBaseUnits]),
    mode: stateNode.mode,
    evidence: evidenceDependencies,
  }).slice(0, 12)}`;

  const strategyRevision = worldRevisionHash({
    strategyId,
    allocations,
    operations,
    totalCost,
    totalConservative,
  });

  const incrementalFundingRequired = coversFull ? shortfall : stateNode.coveredUsdc.toString();

  const plan: CandidateStrategyPlan = {
    strategyId,
    strategyRevision,
    label,
    category,
    fundingMode,
    allocations,
    operations,
    actionGraph: graph,
    incrementalFundingRequired,
    estimatedSettlement: stateNode.coveredUsdc.toString(),
    estimatedCostUsdc: totalCost,
    expectedDurationSeconds: totalExpected,
    conservativeDurationSeconds: totalConservative,
    evidenceDependencies,
    prerequisites: Array.from(new Set(prerequisites)),
    paretoOptimal: false,
    dominatedBy: null,
    tradeoffSummary: coversFull
      ? `Covers ${shortfall} shortfall at cost ${totalCost} USDC, conservative ETA ${totalConservative}s (risk tier ${stateNode.riskTier}).`
      : `Partial coverage ${stateNode.coveredUsdc} of ${shortfall} shortfall at cost ${totalCost} USDC.`,
    feasible: coversFull && !dagCycleDetected,
    prunedReason: coversFull ? null : `Partial funding covers ${stateNode.coveredUsdc} of ${shortfall} required shortfall.`,
  };

  return { plan, riskTier: stateNode.riskTier, dagCycleDetected };
}

function strictlyDominates(
  a: { plan: CandidateStrategyPlan; riskTier: number },
  b: { plan: CandidateStrategyPlan; riskTier: number }
): boolean {
  const aSettle = BigInt(a.plan.estimatedSettlement);
  const bSettle = BigInt(b.plan.estimatedSettlement);
  const aCost = BigInt(a.plan.estimatedCostUsdc);
  const bCost = BigInt(b.plan.estimatedCostUsdc);
  const aFund = BigInt(a.plan.incrementalFundingRequired);
  const bFund = BigInt(b.plan.incrementalFundingRequired);
  const aDur = a.plan.conservativeDurationSeconds;
  const bDur = b.plan.conservativeDurationSeconds;

  const noWorse =
    aCost <= bCost &&
    aDur <= bDur &&
    a.riskTier <= b.riskTier &&
    aSettle >= bSettle &&
    aFund <= bFund;
  if (!noWorse) return false;
  return (
    aCost < bCost ||
    aDur < bDur ||
    a.riskTier < b.riskTier ||
    aSettle > bSettle ||
    aFund < bFund
  );
}

/** 4. Goal-directed bounded symbolic planner synthesizing Pareto-optimal strategies from qualified primitives. */
export function searchCandidateStrategies(input: {
  snapshot: UnifiedFinancialWorldSnapshot;
  interpretation: ObjectiveInterpretation;
  capabilities?: CapabilityQualification[];
  evidenceDecisions?: EvsiAnalysisResult[];
  maxStates?: number;
}): StrategySearchResult {
  const maxStates = Math.max(1, Math.floor(input.maxStates ?? 64));
  const { snapshot, interpretation } = input;
  const capabilities = input.capabilities ?? qualifyCapabilities(snapshot, interpretation);
  const { state } = snapshot;

  if (!interpretation.valid || interpretation.incrementalShortfall === null) {
    const reasons = [...interpretation.validationErrors];
    const changes: string[] = [];
    if (interpretation.incrementalShortfall === null) {
      reasons.push("Observed unencumbered settlement balance is unavailable; cannot determine incremental shortfall.");
      changes.push(`Observe and verify settlement balance for ${interpretation.assetId} on ${interpretation.network}.`);
    }
    for (const err of interpretation.validationErrors) {
      changes.push(`Resolve objective validation error: ${err}`);
    }
    return {
      objectiveId: interpretation.objectiveId,
      worldRevisionHash: snapshot.revisionHash,
      policyVersion: snapshot.policyVersion,
      incrementalShortfall: interpretation.incrementalShortfall,
      candidates: [],
      paretoSet: [],
      prunedAlternatives: [],
      infeasibilityReasons: Array.from(new Set(reasons)),
      minimumFeasibilityChanges: Array.from(new Set(changes)),
      searchStats: {
        expandedStates: 1,
        maxStates,
        prunedCount: 0,
        cyclePreventedCount: 0,
        optimalWithinSearchBound: true,
        globallyOptimal: false,
        limitReached: false,
      },
    };
  }

  const actions = buildActionPrimitives(snapshot, interpretation, capabilities);
  const inspectAction = actions.find((a) => a.kind === "inspect_treasury");
  const reconcileAction = actions.find((a) => a.kind === "reconcile_transaction");

  // Shortfall already satisfied
  if (BigInt(interpretation.incrementalShortfall) === ZERO) {
    const noActionPlan: CandidateStrategyPlan = {
      strategyId: `strat-no-action-${worldRevisionHash({ id: interpretation.objectiveId, rev: snapshot.revisionHash }).slice(0, 12)}`,
      strategyRevision: worldRevisionHash({ id: interpretation.objectiveId, kind: "no_action", rev: snapshot.revisionHash }),
      label: "No Action Required (Settlement Target Already Met)",
      category: "no_action",
      fundingMode: "none",
      allocations: [],
      operations: [],
      actionGraph: {
        nodes: inspectAction ? [inspectAction] : [],
        edges: [],
        criticalPathIds: inspectAction ? [inspectAction.actionId] : [],
      },
      incrementalFundingRequired: "0",
      estimatedSettlement: "0",
      estimatedCostUsdc: "0",
      expectedDurationSeconds: inspectAction ? inspectAction.expectedDurationSeconds : 0,
      conservativeDurationSeconds: inspectAction ? inspectAction.conservativeDurationSeconds : 0,
      evidenceDependencies: [],
      prerequisites: [],
      paretoOptimal: true,
      dominatedBy: null,
      tradeoffSummary: "Settlement balance already meets or exceeds target; 0 incremental funding required.",
      feasible: true,
      prunedReason: null,
    };
    return {
      objectiveId: interpretation.objectiveId,
      worldRevisionHash: snapshot.revisionHash,
      policyVersion: snapshot.policyVersion,
      incrementalShortfall: "0",
      candidates: [noActionPlan],
      paretoSet: [noActionPlan],
      prunedAlternatives: [],
      infeasibilityReasons: [],
      minimumFeasibilityChanges: [],
      searchStats: {
        expandedStates: 1,
        maxStates,
        prunedCount: 0,
        cyclePreventedCount: 0,
        optimalWithinSearchBound: true,
        globallyOptimal: false,
        limitReached: false,
      },
    };
  }

  const baseShortfall = BigInt(interpretation.incrementalShortfall);
  const maxCost = BigInt(effectiveMaxExecutionCost(interpretation, state));
  const maxCapEx = BigInt(effectiveMaxCapitalExpenditure(interpretation, state));
  const maxDaily = BigInt(state.policy.maxDailySpendUsdc);
  const maxPerOp = BigInt(state.policy.maxPerOperationUsdc);
  const effectiveCapBudget = maxCapEx < maxDaily ? maxCapEx : maxDaily;
  const nowMs = parseIsoMs(snapshot.capturedAt) ?? 0;
  const deadlineMs = parseIsoMs(interpretation.deadline) ?? 0;
  const remainingSeconds = Math.max(0, Math.floor((deadlineMs - nowMs) / 1000));

  // Include active unreserved settlement-asset obligations falling due inside objective deadline window
  const unreservedWithinDeadline = state.obligations
    .filter(
      (ob) =>
        ob.status === "active" &&
        ob.network === state.settlementNetwork &&
        sameAsset(ob.assetId, state.settlementAsset.assetId) &&
        (parseIsoMs(ob.deadline) ?? Number.MAX_SAFE_INTEGER) <= deadlineMs
    )
    .reduce((sum, ob) => {
      const obAmt = isValidBaseUnits(ob.amount) ? BigInt(ob.amount) : ZERO;
      return sum + obAmt;
    }, ZERO);
  const shortfall = baseShortfall + unreservedWithinDeadline;

  const associateCap = capabilities.find((c) => c.actionKind === "associate_token");
  const approveCap = capabilities.find((c) => c.actionKind === "approve_allowance");
  const associateAction = actions.find((a) => a.kind === "associate_token");
  const approveAction = actions.find((a) => a.kind === "approve_allowance");
  const evidenceCap = capabilities.find((c) => c.actionKind === "acquire_evidence");
  const evidenceAction = actions.find((a) => a.kind === "acquire_evidence");

  const recommendedEvsi = (input.evidenceDecisions ?? []).find((d) => d.decision === "acquire_x402") ?? null;
  const evidenceStep =
    recommendedEvsi && evidenceCap?.qualified && evidenceAction
      ? { evidenceAction, decision: recommendedEvsi }
      : null;

  // Build available funding channels dynamically from snapshot liquidity + capabilities
  const channels: FundingChannel[] = [];
  const routes = snapshot.liquidity?.candidates ?? [];
  const { hederaNetwork, unichainNetwork } = getNetworkPair(snapshot.environment, state.settlementNetwork);

  for (const route of routes) {
    if (route.executableAmountIn === null || route.executableExpectedOut === null || route.costs.totalEstimatedCostUsdc === null) {
      continue;
    }
    if (!route.feasibility.available || !route.feasibility.supported) continue;

    if (route.category === "hedera_local") {
      const cap =
        capabilities.find((c) => c.capabilityId === `saucerswap-local-swap::${route.sourceAsset.symbol}`) ??
        capabilities.find((c) => c.capabilityId === "saucerswap-local-swap");
      if (!cap) continue;
      const opKind: ExecutionOperationKind =
        route.operations.includes("settlement-transfer") && !route.operations.includes("local-swap")
          ? "settlement-transfer"
          : "local-swap";
      if (
        !cap.qualified &&
        !isResolvableWithPrerequisites(state, cap, associateCap, approveCap, opKind, route)
      ) {
        continue;
      }
      const ledger = findPrimaryWallet(state, route.sourceAsset.network, route.sourceAsset.assetId);
      if (!ledger || ledger.availableCapital === null || BigInt(ledger.availableCapital) < BigInt(route.minimumTransactionAmount)) continue;
      const localAction = actions.find((a) => a.actionId === `act-local-${route.routeId}`);
      if (!localAction) continue;

      const durations = estimateRouteDurations(snapshot, route, 25);
      const reqAssoc = !cap.checks.associationsReady;
      const reqAppr = !cap.checks.allowancesReady;
      const preCost = exactAdd(reqAssoc ? (associateCap?.estimatedCostUsdc ?? "50000") : "0", reqAppr ? (approveCap?.estimatedCostUsdc ?? "50000") : "0");
      const preSec = (reqAssoc ? 15 : 0) + (reqAppr ? 15 : 0);
      const fixedFee = exactAdd(route.costs.networkFeeBaseUnits, route.costs.bridgeFeeBaseUnits);

      channels.push({
        channelId: `ch-local-${route.routeId}`,
        route,
        kind: "local",
        walletKey: walletCapitalKey(ledger.walletId, ledger.asset.network, ledger.asset.assetId),
        walletId: ledger.walletId,
        walletAddress: ledger.walletAddress,
        sourceNetwork: route.sourceAsset.network,
        sourceAssetId: route.sourceAsset.assetId,
        sourceDecimals: route.sourceAsset.decimals,
        destDecimals: route.destinationAsset.decimals,
        maxOutputUsdc: route.executableExpectedOut,
        fullInputRequired: route.executableAmountIn,
        fullCostUsdc: route.costs.totalEstimatedCostUsdc,
        fixedCostUsdc: cmpUnits(fixedFee, route.costs.totalEstimatedCostUsdc) <= 0 ? fixedFee : "0",
        expectedSeconds: durations.expected ?? 25,
        conservativeSeconds: durations.conservative ?? 45,
        riskTier: 1 + (reqAssoc || reqAppr ? 1 : 0),
        requiresAssociate: reqAssoc,
        requiresApprove: reqAppr,
        needsExternalSwap: false,
        needsDestConvert: false,
        prerequisiteCostUsdc: preCost,
        prerequisiteSeconds: preSec,
        templates: {
          quoteAction: actions.find((a) => a.actionId === `act-quote-${hederaNetwork}`),
          associateAction,
          approveAction,
          localAction,
        },
      });
    } else if (route.category === "cross_chain" || route.category === "mixed") {
      const bridgeCap = capabilities.find((c) => c.actionKind === "transfer_cross_chain");
      const extCap = capabilities.find((c) => c.actionKind === "execute_external_conversion");
      const destCap = capabilities.find((c) => c.actionKind === "convert_destination_asset");
      const verifyCap = capabilities.find((c) => c.actionKind === "verify_destination_receipt");
      if (!bridgeCap || !verifyCap?.qualified) continue;
      if (
        !bridgeCap.qualified &&
        !isResolvableWithPrerequisites(
          state,
          bridgeCap,
          associateCap,
          approveCap,
          "cross-chain-transfer",
          route
        )
      ) {
        continue;
      }
      const needsSwap = route.operations.includes("uniswap-swap");
      const needsDest = route.operations.includes("local-swap") && !sameAsset(route.destinationAsset.assetId, USDT0_CONTRACTS.mainnet.hedera.tokenId);
      if (
        needsSwap &&
        (!extCap ||
          (!extCap.qualified &&
            !isResolvableWithPrerequisites(
              state,
              extCap,
              associateCap,
              approveCap,
              "uniswap-swap",
              route
            )))
      ) {
        continue;
      }
      if (
        needsDest &&
        (!destCap ||
          (!destCap.qualified &&
            !isResolvableWithPrerequisites(
              state,
              destCap,
              associateCap,
              approveCap,
              "local-swap",
              route
            )))
      ) {
        continue;
      }

      const ledger = findPrimaryWallet(state, route.sourceAsset.network, route.sourceAsset.assetId);
      if (!ledger || ledger.availableCapital === null || BigInt(ledger.availableCapital) < BigInt(route.minimumTransactionAmount)) continue;
      const bridgeAction = actions.find((a) => a.actionId === `act-bridge-${route.routeId}`);
      const verifyAction = actions.find((a) => a.actionId === `act-verify-dest-${route.routeId}`);
      if (!bridgeAction || !verifyAction) continue;

      const durations = estimateRouteDurations(snapshot, route, 180);
      const reqAssoc = !bridgeCap.checks.associationsReady || (needsDest && destCap !== undefined && !destCap.checks.associationsReady);
      const reqAppr = !bridgeCap.checks.allowancesReady || (needsSwap && extCap !== undefined && !extCap.checks.allowancesReady);
      const preCost = exactAdd(reqAssoc ? (associateCap?.estimatedCostUsdc ?? "50000") : "0", reqAppr ? (approveCap?.estimatedCostUsdc ?? "50000") : "0");
      const preSec = (reqAssoc ? 15 : 0) + (reqAppr ? 15 : 0);
      const fixedFee = route.costs.totalEstimatedCostUsdc;

      channels.push({
        channelId: `ch-ext-${route.routeId}`,
        route,
        kind: "external",
        walletKey: walletCapitalKey(ledger.walletId, ledger.asset.network, ledger.asset.assetId),
        walletId: ledger.walletId,
        walletAddress: ledger.walletAddress,
        sourceNetwork: route.sourceAsset.network,
        sourceAssetId: route.sourceAsset.assetId,
        sourceDecimals: route.sourceAsset.decimals,
        destDecimals: route.destinationAsset.decimals,
        maxOutputUsdc: route.executableExpectedOut,
        fullInputRequired: route.executableAmountIn,
        fullCostUsdc: route.costs.totalEstimatedCostUsdc,
        fixedCostUsdc: fixedFee,
        expectedSeconds: durations.expected ?? 180,
        conservativeSeconds: durations.conservative ?? 240,
        riskTier: 3 + (reqAssoc || reqAppr ? 1 : 0),
        requiresAssociate: reqAssoc,
        requiresApprove: reqAppr,
        needsExternalSwap: needsSwap,
        needsDestConvert: needsDest,
        prerequisiteCostUsdc: preCost,
        prerequisiteSeconds: preSec,
        templates: {
          quoteAction: actions.find((a) => a.actionId === `act-quote-${unichainNetwork}`),
          associateAction,
          approveAction,
          extSwapAction: actions.find((a) => a.actionId === `act-ext-swap-${route.routeId}`),
          bridgeAction,
          verifyAction,
          destConvertAction: actions.find((a) => a.actionId === `act-dest-convert-${route.routeId}`),
        },
      });
    }
  }

  // Initial capital map conserving exact available balances across all ledgers
  const initialCapital = new Map<string, bigint>();
  const settlementReserve = maxUnits(interpretation.minTreasuryReserveUsdc, state.policy.minTreasuryReserveUsdc ?? "0");
  for (const ledger of state.ledgers) {
    if (ledger.walletRole === "read_only" || ledger.availableCapital === null) continue;
    let avail = BigInt(ledger.availableCapital);
    if (ledger.asset.network === state.settlementNetwork && sameAsset(ledger.asset.assetId, state.settlementAsset.assetId)) {
      avail = BigInt(exactSubFloorZero(ledger.availableCapital, settlementReserve));
    }
    initialCapital.set(walletCapitalKey(ledger.walletId, ledger.asset.network, ledger.asset.assetId), avail);
  }

  const initialRouteOut = new Map<string, bigint>();
  for (const ch of channels) {
    initialRouteOut.set(ch.route.routeId, BigInt(ch.maxOutputUsdc));
  }

  const rootState: SearchStateNode = {
    steps: [],
    remainingCapital: initialCapital,
    remainingRouteOut: initialRouteOut,
    associatedTokens: false,
    approvedAllowance: false,
    coveredUsdc: ZERO,
    totalCostUsdc: ZERO,
    totalCapitalUsdc: ZERO,
    expectedSeconds: inspectAction ? inspectAction.expectedDurationSeconds : 0,
    conservativeSeconds: inspectAction ? inspectAction.conservativeDurationSeconds : 0,
    riskTier: 1,
    mode: "sequential",
  };

  const frontier: SearchStateNode[] = [rootState];
  const visitedStateKeys = new Set<string>();
  const completeNodes: SearchStateNode[] = [];
  const partialNodes: SearchStateNode[] = [];
  const prunedAlternatives: StrategySearchResult["prunedAlternatives"] = [];

  let expandedStates = 0;
  let prunedCount = 0;
  let cyclePreventedCount = 0;
  let limitReached = false;

  const scoreNode = (n: SearchStateNode): number => {
    const gapPenalty = Number(shortfall > n.coveredUsdc ? shortfall - n.coveredUsdc : ZERO) / 1_000_000;
    const costNum = Number(n.totalCostUsdc) / 1_000_000;
    if (interpretation.priority === "lowest_cost") return gapPenalty * 100 + costNum * 10 + n.conservativeSeconds * 0.01;
    if (interpretation.priority === "deadline") return gapPenalty * 100 + n.conservativeSeconds + costNum * 0.1;
    if (interpretation.priority === "lowest_risk") return gapPenalty * 100 + n.riskTier * 50 + costNum;
    return gapPenalty * 100 + costNum * 5 + n.conservativeSeconds * 0.1 + n.riskTier * 5;
  };

  while (frontier.length > 0) {
    if (expandedStates >= maxStates) {
      limitReached = true;
      break;
    }
    frontier.sort((a, b) => scoreNode(a) - scoreNode(b));
    const current = frontier.shift()!;
    expandedStates++;

    const remainingNeed = shortfall > current.coveredUsdc ? shortfall - current.coveredUsdc : ZERO;
    if (remainingNeed === ZERO && current.steps.length > 0) {
      completeNodes.push(current);
      continue;
    }

    if (current.steps.length > 0) {
      partialNodes.push(current);
    }
    if (current.steps.length >= 4) continue;

    for (const channel of channels) {
      const availableInWallet = current.remainingCapital.get(channel.walletKey) ?? ZERO;
      const availableInRoute = current.remainingRouteOut.get(channel.route.routeId) ?? ZERO;
      if (availableInWallet < BigInt(channel.route.minimumTransactionAmount) || availableInRoute <= ZERO) continue;

      // Determine candidate chunk sizes: remaining need (bounded by route depth & per-op cap), plus half split
      const maxRouteSlice = remainingNeed < availableInRoute ? remainingNeed : availableInRoute;
      const scaledFull = scaleChannelForOutput(channel, maxRouteSlice, availableInWallet, maxPerOp);
      if (!scaledFull) continue;

      const chunkCandidates = [scaledFull];
      if (current.steps.length === 0 && channels.length >= 2 && remainingNeed > BigInt(2)) {
        const halfNeed = divCeil(remainingNeed, BigInt(2));
        if (halfNeed < BigInt(scaledFull.outputUsdc)) {
          const scaledHalf = scaleChannelForOutput(channel, halfNeed, availableInWallet, maxPerOp);
          if (scaledHalf && scaledHalf.outputUsdc !== scaledFull.outputUsdc) {
            chunkCandidates.push(scaledHalf);
          }
        }
      }

      for (const scaledChunk of chunkCandidates) {
      const candidateModes: Array<"sequential" | "parallel"> =
        current.steps.length === 0
          ? ["sequential"]
          : current.steps.some((s) => s.channel.walletKey === channel.walletKey || s.channel.sourceNetwork === channel.sourceNetwork)
            ? ["sequential"]
            : ["parallel", "sequential"];

      for (const nextMode of candidateModes) {
        const includeAssoc = channel.requiresAssociate && !current.associatedTokens;
        const includeAppr = channel.requiresApprove && !current.approvedAllowance;
        const extraPreCost =
          (includeAssoc ? BigInt(associateCap?.estimatedCostUsdc ?? "50000") : ZERO) +
          (includeAppr ? BigInt(approveCap?.estimatedCostUsdc ?? "50000") : ZERO);
        const extraPreSec = (includeAssoc ? 15 : 0) + (includeAppr ? 15 : 0);

        const stepCost = BigInt(scaledChunk.costUsdc) + extraPreCost;
        const nextTotalCost = current.totalCostUsdc + stepCost;
        const nextTotalCapital = current.totalCapitalUsdc + BigInt(scaledChunk.capitalUsdc);
        const evSec = evidenceStep ? evidenceStep.evidenceAction.conservativeDurationSeconds : 0;
        const recSec = reconcileAction ? reconcileAction.conservativeDurationSeconds : 0;

        if (nextTotalCost > maxCost) {
          prunedCount++;
          prunedAlternatives.push({
            label: `${channel.channelId} (${nextMode})`,
            category: channel.kind === "local" ? "hedera_local" : "cross_chain",
            reason: `Cumulative execution cost (${nextTotalCost}) exceeds maxExecutionCostUsdc (${maxCost}).`,
          });
          continue;
        }
        if (nextTotalCapital > effectiveCapBudget) {
          prunedCount++;
          prunedAlternatives.push({
            label: `${channel.channelId} (${nextMode})`,
            category: channel.kind === "local" ? "hedera_local" : "cross_chain",
            reason: `Cumulative capital expenditure (${nextTotalCapital}) exceeds policy/objective cap (${effectiveCapBudget}).`,
          });
          continue;
        }

        const nextExpected =
          nextMode === "parallel"
            ? Math.max(current.expectedSeconds, channel.expectedSeconds + extraPreSec)
            : current.expectedSeconds + channel.expectedSeconds + extraPreSec;
        const nextConservative =
          nextMode === "parallel"
            ? Math.max(current.conservativeSeconds, channel.conservativeSeconds + extraPreSec)
            : current.conservativeSeconds + channel.conservativeSeconds + extraPreSec;

        if (nextConservative + evSec + recSec > remainingSeconds) {
          prunedCount++;
          prunedAlternatives.push({
            label: `${channel.channelId} (${nextMode})`,
            category: channel.kind === "local" ? "hedera_local" : "cross_chain",
            reason: `Conservative duration (${nextConservative + evSec + recSec}s) exceeds remaining deadline (${remainingSeconds}s).`,
          });
          continue;
        }

        const nextStep: AppliedStep = {
          channel,
          chunkIndex: current.steps.length,
          outputUsdc: scaledChunk.outputUsdc,
          inputBaseUnits: scaledChunk.inputBaseUnits,
          costUsdc: scaledChunk.costUsdc,
          expectedSeconds: channel.expectedSeconds,
          conservativeSeconds: channel.conservativeSeconds,
          includeAssociate: includeAssoc,
          includeApprove: includeAppr,
        };

        const nextSteps = [...current.steps, nextStep];
        // Canonical cycle & permutation key to prevent duplicate state expansion
        const sigParts = nextSteps.map((s) => `${s.channel.channelId}:${s.outputUsdc}`);
        const canonicalKey =
          nextMode === "parallel"
            ? `P|${[...sigParts].sort().join("+")}`
            : `S|${sigParts.join("->")}`;

        if (visitedStateKeys.has(canonicalKey)) {
          cyclePreventedCount++;
          continue;
        }
        visitedStateKeys.add(canonicalKey);

        const nextRemaining = new Map(current.remainingCapital);
        nextRemaining.set(channel.walletKey, availableInWallet - BigInt(scaledChunk.inputBaseUnits));
        const nextRouteOut = new Map(current.remainingRouteOut);
        nextRouteOut.set(channel.route.routeId, availableInRoute - BigInt(scaledChunk.outputUsdc));

        const nextRisk =
          current.steps.length === 0
            ? channel.riskTier
            : Math.max(current.riskTier, channel.riskTier);

        const nextCovered = current.coveredUsdc + BigInt(scaledChunk.outputUsdc);
        const childNode: SearchStateNode = {
          steps: nextSteps,
          remainingCapital: nextRemaining,
          remainingRouteOut: nextRouteOut,
          associatedTokens: current.associatedTokens || includeAssoc,
          approvedAllowance: current.approvedAllowance || includeAppr,
          coveredUsdc: nextCovered,
          totalCostUsdc: nextTotalCost,
          totalCapitalUsdc: nextTotalCapital,
          expectedSeconds: nextExpected,
          conservativeSeconds: nextConservative,
          riskTier: nextRisk,
          mode: nextMode,
        };

        if (nextCovered >= shortfall) {
          completeNodes.push(childNode);
        } else {
          frontier.push(childNode);
        }
      }
      }
    }
  }

  // Convert complete goal-satisfying nodes into CandidateStrategyPlan and compute Pareto frontier
  const builtComplete: Array<{ plan: CandidateStrategyPlan; riskTier: number }> = [];
  for (let i = 0; i < completeNodes.length; i++) {
    const built = buildStrategyPlanFromState({
      stateNode: completeNodes[i],
      snapshot,
      interpretation,
      shortfall: shortfall.toString(),
      evidenceStep,
      inspectAction,
      reconcileAction,
      strategyIndex: i,
    });
    if (built.dagCycleDetected) {
      cyclePreventedCount++;
      continue;
    }
    builtComplete.push({ plan: built.plan, riskTier: built.riskTier });
  }

  if (builtComplete.length > 0) {
    // Prune partial alternatives since full shortfall can be met
    for (const p of partialNodes) {
      prunedCount++;
      prunedAlternatives.push({
        label: p.steps.map((s) => s.channel.channelId).join(" + "),
        category: p.steps.some((s) => s.channel.kind === "external") ? "mixed" : "hedera_local",
        reason: `Partial coverage (${p.coveredUsdc}) superseded by full shortfall strategies.`,
      });
    }

    // Compute exact Pareto optimality over [estimatedCostUsdc, conservativeDurationSeconds, riskTier, incrementalFundingRequired]
    for (let i = 0; i < builtComplete.length; i++) {
      let dominatedById: string | null = null;
      for (let j = 0; j < builtComplete.length; j++) {
        if (i === j) continue;
        if (strictlyDominates(builtComplete[j], builtComplete[i])) {
          dominatedById = builtComplete[j].plan.strategyId;
          break;
        }
      }
      if (dominatedById) {
        builtComplete[i].plan.paretoOptimal = false;
        builtComplete[i].plan.dominatedBy = dominatedById;
        prunedCount++;
        prunedAlternatives.push({
          label: builtComplete[i].plan.label,
          category: builtComplete[i].plan.category,
          reason: `Pareto-dominated by strategy ${dominatedById}.`,
        });
      } else {
        builtComplete[i].plan.paretoOptimal = true;
        builtComplete[i].plan.dominatedBy = null;
      }
    }

    const candidates = builtComplete.map((b) => b.plan);
    const paretoSet = candidates.filter((c) => c.feasible && c.paretoOptimal);

    return {
      objectiveId: interpretation.objectiveId,
      worldRevisionHash: snapshot.revisionHash,
      policyVersion: snapshot.policyVersion,
      incrementalShortfall: interpretation.incrementalShortfall,
      candidates,
      paretoSet,
      prunedAlternatives,
      infeasibilityReasons: [],
      minimumFeasibilityChanges: [],
      searchStats: {
        expandedStates,
        maxStates,
        prunedCount,
        cyclePreventedCount,
        optimalWithinSearchBound: !limitReached,
        globallyOptimal: false,
        limitReached,
      },
    };
  }

  // Zero full strategies satisfied the objective -> surface best partial alternatives if any, plus infeasibility diagnostics
  const partialPlans: CandidateStrategyPlan[] = [];
  if (partialNodes.length > 0) {
    partialNodes.sort((a, b) => (b.coveredUsdc > a.coveredUsdc ? 1 : b.coveredUsdc < a.coveredUsdc ? -1 : Number(a.totalCostUsdc - b.totalCostUsdc)));
    const bestPartial = partialNodes.slice(0, 3);
    for (let i = 0; i < bestPartial.length; i++) {
      const built = buildStrategyPlanFromState({
        stateNode: bestPartial[i],
        snapshot,
        interpretation,
        shortfall: interpretation.incrementalShortfall,
        evidenceStep,
        inspectAction,
        reconcileAction,
        strategyIndex: i,
      });
      if (built.dagCycleDetected) {
        cyclePreventedCount++;
        continue;
      }
      partialPlans.push(built.plan);
      prunedAlternatives.push({
        label: built.plan.label,
        category: built.plan.category,
        reason: built.plan.prunedReason ?? "Partial funding only.",
      });
    }
  }

  const infeasibilityReasons: string[] = [];
  const minimumFeasibilityChanges: string[] = [];
  const maxReachable = partialPlans.reduce(
    (max, p) => (BigInt(p.estimatedSettlement) > max ? BigInt(p.estimatedSettlement) : max),
    ZERO
  );

  if (channels.length === 0) {
    infeasibilityReasons.push("No funding capability passed qualification or prerequisite resolution.");
    for (const cap of capabilities) {
      if (!cap.qualified && cap.rejectionReasons.length > 0 && (cap.actionKind.startsWith("execute_") || cap.actionKind === "transfer_cross_chain")) {
        infeasibilityReasons.push(`${cap.capabilityId}: ${cap.rejectionReasons[0]}`);
      }
    }
  } else if (maxReachable < shortfall) {
    const gap = (shortfall - maxReachable).toString();
    infeasibilityReasons.push(
      `Maximum reachable funding (${maxReachable.toString()}) within liquidity, capital, and policy limits is below incremental shortfall (${shortfall.toString()}).`
    );
    minimumFeasibilityChanges.push(
      `Add at least ${gap} USDC-equivalent unencumbered funding/executable liquidity or raise capital/per-operation policy caps to reach ${shortfall.toString()}.`
    );
  }

  for (const cap of capabilities) {
    if (cap.qualified) continue;
    if (!cap.checks.signingAuthorityPresent) {
      minimumFeasibilityChanges.push(`Provide execution signing authority on ${cap.networks.join(", ")}.`);
    }
    if (!cap.checks.associationsReady) {
      minimumFeasibilityChanges.push(`Associate destination token(s) on ${cap.networks.join(", ")}.`);
    }
    if (!cap.checks.allowancesReady) {
      minimumFeasibilityChanges.push(`Approve token spending allowance on ${cap.networks.join(", ")}.`);
    }
    if (!cap.checks.policyPermitted) {
      minimumFeasibilityChanges.push(`Update financial policy permissions/caps for ${cap.capabilityId}.`);
    }
    if (!cap.checks.deadlineFeasible) {
      minimumFeasibilityChanges.push(`Extend objective deadline to exceed conservative execution duration (${cap.estimatedDurationSeconds ?? "unknown"}s).`);
    }
    if (!cap.checks.costWithinBudget) {
      minimumFeasibilityChanges.push(`Increase maxExecutionCostUsdc above ${cap.estimatedCostUsdc ?? "required route fee"}.`);
    }
    if (!cap.checks.executableLiquidityReady) {
      minimumFeasibilityChanges.push(`Ensure verified executable pool liquidity exists for ${cap.capabilityId}.`);
    }
  }

  if (infeasibilityReasons.length === 0) {
    infeasibilityReasons.push("No strategy satisfied all objective constraints within the bounded search limit.");
  }
  if (minimumFeasibilityChanges.length === 0) {
    minimumFeasibilityChanges.push(`Increase available liquidity or relax cost/deadline/policy constraints for ${interpretation.objectiveId}.`);
  }

  return {
    objectiveId: interpretation.objectiveId,
    worldRevisionHash: snapshot.revisionHash,
    policyVersion: snapshot.policyVersion,
    incrementalShortfall: interpretation.incrementalShortfall,
    candidates: partialPlans,
    paretoSet: [],
    prunedAlternatives,
    infeasibilityReasons: Array.from(new Set(infeasibilityReasons)),
    minimumFeasibilityChanges: Array.from(new Set(minimumFeasibilityChanges)),
    searchStats: {
      expandedStates,
      maxStates,
      prunedCount,
      cyclePreventedCount,
      optimalWithinSearchBound: !limitReached,
      globallyOptimal: false,
      limitReached,
    },
  };
}
