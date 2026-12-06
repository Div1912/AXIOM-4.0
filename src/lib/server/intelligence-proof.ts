import "server-only";
import type { Database } from "@/lib/server/db";
import { challengeStrategyWithLlm } from "@/lib/server/llm";
import { appendAuditRecord } from "@/lib/server/store";
import { applyBpsCeil, rescaleDecimalsFloor, resolveAssetIdentity } from "@/lib/server/world-model-math";
import type {
  BaseUnits,
  ExecutionOperationKind,
  FinancialEnvironment,
  FinancialPolicyRecord,
  NetworkId,
  ObjectiveRecord,
} from "@/types/finance";
import type {
  ActionDependencyGraph,
  CandidateStrategyPlan,
  ChallengerFinding,
  FinancialDebateAndProofResult,
  IndependentVerificationResult,
  ObjectiveInterpretation,
  StrategySearchResult,
  StrategySimulationReport,
  TypedFinancialAction,
} from "@/types/intelligence";
import type { AllowedExecutionNetwork } from "@/types/onboarding";
import type {
  AssetCapitalLedger,
  AssetIdentity,
  UnifiedFinancialWorldSnapshot,
  ValidatedEvidenceRecord,
} from "@/types/world-model";

const ZERO = BigInt(0);
const BPS_DENOM = BigInt(10_000);

function safeBigInt(raw: unknown): bigint | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  return BigInt(trimmed);
}

function normalizeAssetId(assetId: string): string {
  const clean = assetId.trim();
  return /^0x/i.test(clean) ? clean.toLowerCase() : clean;
}

function networkFamily(network: NetworkId): AllowedExecutionNetwork {
  return network.startsWith("hedera-") ? "hedera" : "unichain";
}

function networkMatchesEnvironment(network: NetworkId, env: FinancialEnvironment): boolean {
  if (env === "mainnet") {
    return network === "hedera-mainnet" || network === "unichain-mainnet";
  }
  if (env === "testnet" || env === "demo") {
    return network === "hedera-testnet" || network === "unichain-sepolia";
  }
  return false;
}

function isUsdStablecoin(symbol: string): boolean {
  const upper = symbol.toUpperCase();
  return upper === "USDC" || upper === "USDT0" || upper === "USDT";
}

function assetKey(network: NetworkId, assetId: string): string {
  return `${network}::${normalizeAssetId(assetId)}`;
}

function tryResolveAsset(
  network: NetworkId,
  assetId: string,
  ledgers: AssetCapitalLedger[]
): AssetIdentity | null {
  const clean = normalizeAssetId(assetId);
  if (!clean) return null;
  const ledger = ledgers.find(
    (l) => l.asset.network === network && normalizeAssetId(l.asset.assetId) === clean
  );
  const fallback = ledger ? { symbol: ledger.asset.symbol, decimals: ledger.asset.decimals } : undefined;
  try {
    return resolveAssetIdentity(network, clean, fallback);
  } catch {
    return null;
  }
}

function isOperationAllowed(
  kind: ExecutionOperationKind,
  network: NetworkId,
  policy: FinancialPolicyRecord
): { ok: boolean; reason?: string } {
  const fam = networkFamily(network);
  if (!policy.allowedNetworks.includes(fam)) {
    return { ok: false, reason: `Network family '${fam}' (${network}) is not permitted by policy.allowedNetworks.` };
  }
  if (kind === "local-swap") {
    return policy.allowedOperations.includes("local-swap")
      ? { ok: true }
      : { ok: false, reason: "Operation 'local-swap' is disallowed by policy.allowedOperations." };
  }
  if (kind === "settlement-transfer") {
    return policy.allowedOperations.includes("settlement-transfer")
      ? { ok: true }
      : { ok: false, reason: "Operation 'settlement-transfer' is disallowed by policy.allowedOperations." };
  }
  if (kind === "cross-chain-transfer") {
    if (!policy.allowedOperations.includes("cross-chain-transfer")) {
      return { ok: false, reason: "Operation 'cross-chain-transfer' is disallowed by policy.allowedOperations." };
    }
    if (policy.permissions?.allowCrossChainFunding === false) {
      return { ok: false, reason: "Cross-chain funding is disabled by policy.permissions.allowCrossChainFunding." };
    }
    return { ok: true };
  }
  // uniswap-swap executes on Unichain and must pass Unichain network, allowUniswapSourcing, and swap/cross-chain policy
  if (fam !== "unichain") {
    return { ok: false, reason: `Operation 'uniswap-swap' is invalid on non-Unichain network '${network}'.` };
  }
  if (policy.permissions?.allowUniswapSourcing === false) {
    return { ok: false, reason: "Uniswap sourcing is disabled by policy.permissions.allowUniswapSourcing." };
  }
  const opStrs = policy.allowedOperations as string[];
  if (
    !policy.allowedOperations.includes("local-swap") &&
    !policy.allowedOperations.includes("cross-chain-transfer") &&
    !opStrs.includes("uniswap-swap")
  ) {
    return { ok: false, reason: "Operation 'uniswap-swap' requires swap or cross-chain allowance in policy.allowedOperations." };
  }
  return { ok: true };
}

function checkActionPrimitiveAllowed(
  node: TypedFinancialAction,
  policy: FinancialPolicyRecord
): { ok: boolean; reason?: string } {
  if (node.approvedOperationKind) {
    const res = isOperationAllowed(node.approvedOperationKind, node.network, policy);
    if (!res.ok) return res;
  }
  if (node.kind === "execute_local_conversion" || node.kind === "convert_destination_asset") {
    return isOperationAllowed("local-swap", node.network, policy);
  }
  if (node.kind === "execute_external_conversion") {
    return isOperationAllowed("uniswap-swap", node.network, policy);
  }
  if (node.kind === "transfer_cross_chain") {
    return isOperationAllowed("cross-chain-transfer", node.network, policy);
  }
  if (node.kind === "acquire_evidence") {
    const cost = safeBigInt(node.estimatedCostUsdc) ?? ZERO;
    if (cost > ZERO) {
      if (!policy.allowedOperations.includes("evidence-purchase")) {
        return { ok: false, reason: "Paid evidence purchase is disallowed by policy.allowedOperations." };
      }
      if (policy.permissions?.paidEvidencePaused === true || policy.permissions?.allowX402Evidence === false) {
        return { ok: false, reason: "Paid evidence acquisition is disabled by policy emergency/x402 controls." };
      }
    }
  }
  return { ok: true };
}

interface DagValidationResult {
  valid: boolean;
  errors: string[];
  criticalPathConservativeSeconds: number;
  earliestStartSeconds: Map<string, number>;
  earliestFinishSeconds: Map<string, number>;
  downstreamNodes: Set<string>;
  nodeMap: Map<string, TypedFinancialAction>;
}

function validateActionGraphDag(graph: ActionDependencyGraph): DagValidationResult {
  const errors: string[] = [];
  const nodeMap = new Map<string, TypedFinancialAction>();
  const earliestStartSeconds = new Map<string, number>();
  const earliestFinishSeconds = new Map<string, number>();
  const downstreamNodes = new Set<string>();

  for (const node of graph.nodes) {
    const id = node.actionId?.trim();
    if (!id) {
      errors.push("actionGraph contains a node with an empty actionId.");
      continue;
    }
    if (nodeMap.has(id)) {
      errors.push(`actionGraph contains duplicate actionId '${id}'.`);
      continue;
    }
    nodeMap.set(id, node);
  }

  if (graph.nodes.length === 0) {
    if (graph.edges.length > 0) {
      errors.push("actionGraph has edges referencing missing nodes.");
    }
    return {
      valid: errors.length === 0,
      errors,
      criticalPathConservativeSeconds: 0,
      earliestStartSeconds,
      earliestFinishSeconds,
      downstreamNodes,
      nodeMap,
    };
  }

  const adj = new Map<string, Set<string>>();
  const preds = new Map<string, Set<string>>();
  const inDegree = new Map<string, number>();
  for (const id of nodeMap.keys()) {
    adj.set(id, new Set());
    preds.set(id, new Set());
    inDegree.set(id, 0);
  }

  const addEdge = (from: string, to: string, label: string) => {
    if (!nodeMap.has(from)) {
      errors.push(`${label}: dependency '${from}' does not exist in actionGraph.nodes.`);
      return;
    }
    if (!nodeMap.has(to)) {
      errors.push(`${label}: target '${to}' does not exist in actionGraph.nodes.`);
      return;
    }
    if (from === to) {
      errors.push(`${label}: self-dependency on '${from}' creates a cycle.`);
      return;
    }
    const targets = adj.get(from)!;
    if (!targets.has(to)) {
      targets.add(to);
      preds.get(to)!.add(from);
      inDegree.set(to, (inDegree.get(to) ?? 0) + 1);
      downstreamNodes.add(to);
    }
  };

  for (const node of graph.nodes) {
    if (!nodeMap.has(node.actionId)) continue;
    for (const dep of node.dependsOn) {
      addEdge(dep, node.actionId, `dependsOn(${node.actionId})`);
    }
  }
  for (const edge of graph.edges) {
    addEdge(edge.from, edge.to, "edge");
  }
  for (const cpId of graph.criticalPathIds) {
    if (!nodeMap.has(cpId)) {
      errors.push(`criticalPathIds references unknown actionId '${cpId}'.`);
    }
  }

  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }

  let visited = 0;
  let criticalPathConservativeSeconds = 0;

  while (queue.length > 0) {
    const id = queue.shift()!;
    visited++;
    const node = nodeMap.get(id)!;
    let start = 0;
    for (const p of preds.get(id) ?? []) {
      const pFinish = earliestFinishSeconds.get(p) ?? 0;
      if (pFinish > start) start = pFinish;
    }
    const dur = Number.isFinite(node.conservativeDurationSeconds) && node.conservativeDurationSeconds >= 0
      ? node.conservativeDurationSeconds
      : 0;
    if (!Number.isFinite(node.conservativeDurationSeconds) || node.conservativeDurationSeconds < 0) {
      errors.push(`action '${id}' has invalid conservativeDurationSeconds.`);
    }
    const finish = start + dur;
    earliestStartSeconds.set(id, start);
    earliestFinishSeconds.set(id, finish);
    if (finish > criticalPathConservativeSeconds) {
      criticalPathConservativeSeconds = finish;
    }

    for (const next of adj.get(id) ?? []) {
      const nextDeg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) queue.push(next);
    }
  }

  if (visited !== nodeMap.size) {
    errors.push("actionGraph contains a dependency cycle.");
  }

  return {
    valid: errors.length === 0,
    errors,
    criticalPathConservativeSeconds,
    earliestStartSeconds,
    earliestFinishSeconds,
    downstreamNodes,
    nodeMap,
  };
}

function resolveAmountToUsdc(
  network: NetworkId,
  assetId: string,
  amount: bigint,
  strategy: CandidateStrategyPlan,
  snapshot: UnifiedFinancialWorldSnapshot
): bigint | null {
  const identity = tryResolveAsset(network, assetId, snapshot.state.ledgers);
  if (!identity) return null;
  if (isUsdStablecoin(identity.symbol)) {
    return BigInt(rescaleDecimalsFloor(amount.toString(), identity.decimals, 6));
  }
  const cleanId = normalizeAssetId(assetId);
  for (const node of strategy.actionGraph.nodes) {
    if (node.network !== network || normalizeAssetId(node.inputs.assetId) !== cleanId) continue;
    const outIdentity = tryResolveAsset(network, node.outputs.assetId, snapshot.state.ledgers);
    const inAmt = safeBigInt(node.inputs.amount);
    const outAmt = safeBigInt(node.outputs.expectedAmount);
    if (outIdentity && isUsdStablecoin(outIdentity.symbol) && inAmt && inAmt > ZERO && outAmt !== null) {
      const outUsdc = BigInt(rescaleDecimalsFloor(outAmt.toString(), outIdentity.decimals, 6));
      return (amount * outUsdc) / inAmt;
    }
  }
  for (const cand of snapshot.liquidity?.candidates ?? []) {
    if (
      cand.sourceAsset.network === network &&
      normalizeAssetId(cand.sourceAsset.assetId) === cleanId &&
      isUsdStablecoin(cand.destinationAsset.symbol) &&
      cand.executableAmountIn &&
      cand.executableExpectedOut
    ) {
      const inAmt = safeBigInt(cand.executableAmountIn);
      const outAmt = safeBigInt(cand.executableExpectedOut);
      if (inAmt && inAmt > ZERO && outAmt !== null) {
        const outUsdc = BigInt(rescaleDecimalsFloor(outAmt.toString(), cand.destinationAsset.decimals, 6));
        return (amount * outUsdc) / inAmt;
      }
    }
  }
  return null;
}

function isEvidenceRecordValid(rec: ValidatedEvidenceRecord, nowMs: number): { ok: boolean; reason?: string } {
  if (!rec.authenticityVerified) return { ok: false, reason: `evidence '${rec.evidenceId}' signature authenticity unverified` };
  if (!rec.eligibleForNewDecisions) return { ok: false, reason: `evidence '${rec.evidenceId}' is ineligible for new decisions (${rec.currentStatus})` };
  if (rec.currentStatus !== "valid") return { ok: false, reason: `evidence '${rec.evidenceId}' status is '${rec.currentStatus}'` };
  if (!rec.checks.provider_not_revoked) return { ok: false, reason: `evidence '${rec.evidenceId}' provider is revoked` };
  if (!rec.checks.freshness) return { ok: false, reason: `evidence '${rec.evidenceId}' failed freshness check` };
  if (!rec.checks.no_conflicting_claims) return { ok: false, reason: `evidence '${rec.evidenceId}' has conflicting claims` };
  if (!rec.checks.signature_validity) return { ok: false, reason: `evidence '${rec.evidenceId}' failed signature validity` };
  if (!rec.checks.approved_provider) return { ok: false, reason: `evidence '${rec.evidenceId}' provider is not approved` };
  if (rec.expiresAt !== null) {
    const expMs = Date.parse(rec.expiresAt);
    if (!Number.isFinite(expMs) || expMs <= nowMs) {
      return { ok: false, reason: `evidence '${rec.evidenceId}' expired at ${rec.expiresAt}` };
    }
  }
  return { ok: true };
}

function computeRequiredShortfall(
  snapshot: UnifiedFinancialWorldSnapshot,
  interpretation: ObjectiveInterpretation
): { available: bigint | null; shortfall: bigint | null } {
  const target = safeBigInt(interpretation.targetBalance);
  if (target === null) return { available: null, shortfall: null };

  const targetAssetNorm = normalizeAssetId(interpretation.assetId);
  const destLedger = snapshot.state.ledgers.find(
    (l) =>
      l.asset.network === interpretation.network &&
      normalizeAssetId(l.asset.assetId) === targetAssetNorm &&
      l.walletAddress.trim() === interpretation.destinationAccountId.trim()
  );

  let availableStr: BaseUnits | null = null;
  if (destLedger) {
    availableStr = destLedger.availableCapital;
  } else if (
    interpretation.network === snapshot.state.settlementNetwork &&
    targetAssetNorm === normalizeAssetId(snapshot.state.settlementAsset.assetId)
  ) {
    availableStr = snapshot.state.settlementTotals.availableCapital ?? interpretation.currentlyAvailable;
  } else {
    availableStr = interpretation.currentlyAvailable;
  }

  if (availableStr === null) return { available: null, shortfall: null };
  const avail = safeBigInt(availableStr);
  if (avail === null) return { available: null, shortfall: null };
  return { available: avail, shortfall: target > avail ? target - avail : ZERO };
}

function getStrategyNetworks(strategy: CandidateStrategyPlan): Set<NetworkId> {
  const nets = new Set<NetworkId>();
  for (const a of strategy.allocations) nets.add(a.network);
  for (const op of strategy.operations) nets.add(op.network);
  for (const n of strategy.actionGraph.nodes) nets.add(n.network);
  return nets;
}

function getStrategyProtocols(strategy: CandidateStrategyPlan): Set<string> {
  const protos = new Set<string>();
  for (const n of strategy.actionGraph.nodes) {
    if (n.protocol) protos.add(n.protocol.toLowerCase());
  }
  return protos;
}

function matchesSharedDependency(
  strategy: CandidateStrategyPlan,
  dep: NonNullable<UnifiedFinancialWorldSnapshot["risk"]>["sharedDependencies"][number],
  snapshot: UnifiedFinancialWorldSnapshot
): boolean {
  const idLower = dep.identifier.toLowerCase();
  const nets = getStrategyNetworks(strategy);
  const protos = getStrategyProtocols(strategy);

  if (dep.affectedRouteIds.some((r) => strategy.strategyId === r || strategy.strategyId.includes(r) || strategy.label.includes(r))) {
    return true;
  }
  if (dep.dependencyType === "network") {
    return [...nets].some((n) => n.toLowerCase() === idLower || networkFamily(n) === idLower);
  }
  if (dep.dependencyType === "bridge" || dep.dependencyType === "liquidity_pool") {
    if (protos.has(idLower)) return true;
    if (dep.dependencyType === "bridge" && strategy.operations.some((op) => op.kind === "cross-chain-transfer")) {
      return true;
    }
  }
  if (dep.dependencyType === "evidence_provider") {
    return strategy.evidenceDependencies.some((evId) => {
      const rec = snapshot.evidence.records.find((r) => r.evidenceId === evId);
      return rec ? rec.providerId.toLowerCase() === idLower || rec.providerEns.toLowerCase() === idLower : false;
    });
  }
  return false;
}

function selectLeadingStrategy(searchResult: StrategySearchResult): CandidateStrategyPlan | null {
  return (
    searchResult.paretoSet.find((c) => c.feasible) ??
    searchResult.candidates.find((c) => c.feasible) ??
    searchResult.paretoSet[0] ??
    searchResult.candidates[0] ??
    null
  );
}

/** Runs deterministic adversarial challenge plus optional bounded single-round LLM critique. */
export async function runFinancialDebate(input: {
  snapshot: UnifiedFinancialWorldSnapshot;
  interpretation: ObjectiveInterpretation;
  searchResult: StrategySearchResult;
  simulations: StrategySimulationReport[];
  useLlmChallenger?: boolean;
  llmChallengeFn?: (
    payload: Record<string, unknown>,
    targetId: string
  ) => Promise<{ usedLlm: boolean; modelId: string | null; findings: ChallengerFinding[] }>;
}): Promise<{
  leadingStrategyId: string | null;
  findings: ChallengerFinding[];
  challengerAlternativeStrategy: CandidateStrategyPlan | null;
  sameModelDisclosed: boolean;
  modelId: string | null;
  debateRounds: number;
}> {
  const { snapshot, interpretation, searchResult, simulations } = input;
  const leading = selectLeadingStrategy(searchResult);

  if (!leading) {
    return {
      leadingStrategyId: null,
      findings: [],
      challengerAlternativeStrategy: null,
      sameModelDisclosed: false,
      modelId: null,
      debateRounds: 0,
    };
  }

  const findings: ChallengerFinding[] = [];
  let seq = 0;
  const pushFinding = (
    category: ChallengerFinding["category"],
    severity: ChallengerFinding["severity"],
    description: string,
    evidenceRef: string | null = null
  ) => {
    seq++;
    findings.push({
      findingId: `det_${leading.strategyId}_${seq}`,
      targetStrategyId: leading.strategyId,
      category,
      severity,
      description,
      source: "deterministic_challenger",
      evidenceRef,
    });
  };

  const sim = simulations.find((s) => s.strategyId === leading.strategyId) ?? null;
  const nowMs = Date.parse(snapshot.temporal.evaluatedAt || snapshot.capturedAt);
  const policy = snapshot.state.policy;
  const maxCostBudget = (() => {
    const objCost = safeBigInt(interpretation.maxExecutionCostUsdc) ?? ZERO;
    const polCost = policy.maxExecutionCostUsdc ? safeBigInt(policy.maxExecutionCostUsdc) : null;
    return polCost !== null && polCost < objCost ? polCost : objCost;
  })();

  // 1. Unsupported assumptions & empirical fallback checks
  if (!sim) {
    pushFinding(
      "assumption_unsupported",
      leading.operations.length > 0 ? "blocking" : "warning",
      `No simulation report exists for leading strategy '${leading.strategyId}'; failure boundaries remain unverified.`
    );
  } else if (sim.empiricalMode === "conservative_scenario_fallback") {
    pushFinding(
      "assumption_unsupported",
      "warning",
      `Strategy '${leading.strategyId}' relies on conservative_scenario_fallback due to insufficient empirical execution history.`
    );
  }
  if (snapshot.risk?.insufficientHistoryFallbackActive && (!sim || sim.empiricalMode !== "conservative_scenario_fallback")) {
    pushFinding(
      "assumption_unsupported",
      "warning",
      "Workspace risk model is operating in insufficient-history fallback mode."
    );
  }
  for (const inc of snapshot.state.inconsistencies) {
    if (inc.code === "conflicting_observations" || inc.code === "missing_wallet_observation") {
      pushFinding("assumption_unsupported", inc.severity === "blocking" ? "blocking" : "warning", `State inconsistency (${inc.code}): ${inc.detail}`);
    } else if (inc.code === "stale_settlement_observation") {
      pushFinding("assumption_unsupported", "warning", `Stale settlement observation: ${inc.detail}`);
    }
  }
  if (interpretation.ambiguities.length > 0) {
    pushFinding(
      "assumption_unsupported",
      "info",
      `Objective interpretation includes ${interpretation.ambiguities.length} unresolved ambiguity note(s): ${interpretation.ambiguities[0]}`
    );
  }

  // 2. Underestimated cost checks
  const plannerCost = safeBigInt(leading.estimatedCostUsdc) ?? ZERO;
  let sumNodeCosts = ZERO;
  for (const node of leading.actionGraph.nodes) {
    sumNodeCosts += safeBigInt(node.estimatedCostUsdc) ?? ZERO;
  }
  if (sumNodeCosts > plannerCost) {
    pushFinding(
      "cost_underestimated",
      sumNodeCosts > maxCostBudget ? "blocking" : "warning",
      `Raw actionGraph node costs (${sumNodeCosts.toString()}) exceed planner-reported estimatedCostUsdc (${plannerCost.toString()}).`
    );
  }
  if (sim) {
    let maxScenarioCost = ZERO;
    for (const sc of sim.scenarios) {
      const c = safeBigInt(sc.conservativeCostUsdc);
      if (c !== null && c > maxScenarioCost) maxScenarioCost = c;
    }
    if (maxScenarioCost > plannerCost) {
      pushFinding(
        "cost_underestimated",
        maxScenarioCost > maxCostBudget ? "blocking" : "warning",
        `Stressed scenario conservative cost (${maxScenarioCost.toString()}) exceeds planner estimatedCostUsdc (${plannerCost.toString()}).`
      );
    }
    const wcl = sim.worstCaseLossUsdc !== null ? safeBigInt(sim.worstCaseLossUsdc) : null;
    if (wcl !== null && wcl > plannerCost) {
      pushFinding(
        "cost_underestimated",
        wcl > maxCostBudget ? "blocking" : "warning",
        `Simulated worstCaseLossUsdc (${wcl.toString()}) exceeds planner estimatedCostUsdc (${plannerCost.toString()})${wcl > maxCostBudget ? ` and maxExecutionCostUsdc (${maxCostBudget.toString()})` : ""}.`
      );
    }
  }

  // 3. Missing prerequisites (emergency pause, signing authority, token associations, approvals)
  if (policy.permissions?.executionPaused === true) {
    pushFinding("prerequisite_missing", "blocking", "Workspace emergency control executionPaused is active.");
  }
  for (const net of getStrategyNetworks(leading)) {
    const netAvail = snapshot.state.networkAvailability[net];
    if (netAvail?.status === "unavailable") {
      pushFinding("prerequisite_missing", "blocking", `Network '${net}' is currently unavailable: ${netAvail.detail}`);
    }
  }
  const hasAssociateAction = (net: NetworkId, assetId: string) =>
    leading.actionGraph.nodes.some(
      (n) => n.kind === "associate_token" && n.network === net && normalizeAssetId(n.assetId) === normalizeAssetId(assetId)
    );
  const hasApproveAction = (net: NetworkId, assetId: string) =>
    leading.actionGraph.nodes.some(
      (n) => n.kind === "approve_allowance" && n.network === net && normalizeAssetId(n.assetId) === normalizeAssetId(assetId)
    );

  for (const alloc of leading.allocations) {
    const cleanId = normalizeAssetId(alloc.assetId);
    const matchingLedgers = snapshot.state.ledgers.filter(
      (l) => l.asset.network === alloc.network && normalizeAssetId(l.asset.assetId) === cleanId
    );
    if (matchingLedgers.length === 0) {
      pushFinding("prerequisite_missing", "blocking", `Missing verified ledger observation for ${alloc.assetId} on ${alloc.network}.`);
      continue;
    }
    const writable = matchingLedgers.filter((l) => l.walletRole !== "read_only");
    if (writable.length === 0) {
      pushFinding("prerequisite_missing", "blocking", `Signing authority missing: all observed wallets for ${alloc.assetId} on ${alloc.network} are read_only.`);
    }
    if (
      alloc.network.startsWith("hedera-") &&
      cleanId.toUpperCase() !== "HBAR" &&
      writable.some((l) => l.tokenAssociated === false) &&
      !hasAssociateAction(alloc.network, cleanId)
    ) {
      pushFinding("prerequisite_missing", "blocking", `Token association missing for ${alloc.assetId} on ${alloc.network} with no associate_token action.`);
    }
  }

  for (const route of snapshot.liquidity?.candidates ?? []) {
    const routeMatches =
      leading.strategyId.includes(route.routeId) ||
      leading.operations.some(
        (op) =>
          op.network === route.sourceAsset.network &&
          normalizeAssetId(op.assetId) === normalizeAssetId(route.sourceAsset.assetId) &&
          route.operations.includes(op.kind)
      );
    if (!routeMatches) continue;
    if (!route.associationSatisfied && !hasAssociateAction(route.destinationAsset.network, route.destinationAsset.assetId)) {
      pushFinding("prerequisite_missing", "blocking", `Destination token association is unsatisfied for route '${route.routeId}'.`);
    }
    if (!route.destinationCompatible) {
      pushFinding("prerequisite_missing", "blocking", `Destination account compatibility check failed for route '${route.routeId}'.`);
    }
    if (route.approvalRequired) {
      const reqAmt = safeBigInt(route.executableAmountIn ?? route.requestedAmount) ?? ZERO;
      const ledgerHasAllowance = snapshot.state.ledgers.some(
        (l) =>
          l.walletRole !== "read_only" &&
          l.asset.network === route.sourceAsset.network &&
          normalizeAssetId(l.asset.assetId) === normalizeAssetId(route.sourceAsset.assetId) &&
          Object.values(l.allowances).some((a) => (safeBigInt(a) ?? ZERO) >= reqAmt)
      );
      if (!ledgerHasAllowance && !hasApproveAction(route.sourceAsset.network, route.sourceAsset.assetId)) {
        pushFinding("prerequisite_missing", "blocking", `Token spender approval is required for route '${route.routeId}' but neither allowance nor approve_allowance step is present.`);
      }
    }
  }

  for (const prereq of leading.prerequisites) {
    const low = prereq.toLowerCase();
    if (/missing|unassociated|unapproved|blocked|insufficient|unauthorized/.test(low)) {
      pushFinding("prerequisite_missing", "blocking", `Unmet strategy prerequisite flagged: ${prereq}`);
    } else if (/association/.test(low) && !leading.actionGraph.nodes.some((n) => n.kind === "associate_token")) {
      const targetLedger = snapshot.state.ledgers.find(
        (l) => l.asset.network === interpretation.network && normalizeAssetId(l.asset.assetId) === normalizeAssetId(interpretation.assetId)
      );
      if (targetLedger && targetLedger.tokenAssociated !== true) {
        pushFinding("prerequisite_missing", "blocking", `Required token association prerequisite '${prereq}' is not satisfied on observed ledger.`);
      }
    } else if (/approval|allowance/.test(low) && !leading.actionGraph.nodes.some((n) => n.kind === "approve_allowance")) {
      const hasAnyAllowance = snapshot.state.ledgers.some((l) =>
        Object.values(l.allowances).some((val) => (safeBigInt(val) ?? ZERO) > ZERO)
      );
      if (!hasAnyAllowance) {
        pushFinding("prerequisite_missing", "blocking", `Required approval prerequisite '${prereq}' is missing in ledger allowances and actionGraph.`);
      }
    }
  }

  // 4. Optimistic settlement vs horizon / conservative simulation
  const { shortfall: requiredShortfall } = computeRequiredShortfall(snapshot, interpretation);
  const plannerSettlement = safeBigInt(leading.estimatedSettlement) ?? ZERO;
  if (requiredShortfall !== null && requiredShortfall > ZERO && plannerSettlement < requiredShortfall && leading.fundingMode !== "partial") {
    pushFinding(
      "settlement_optimistic",
      "blocking",
      `Planner estimatedSettlement (${plannerSettlement.toString()}) falls below required shortfall (${requiredShortfall.toString()}).`
    );
  }
  if (sim) {
    const worstShortfall = safeBigInt(sim.worstCaseShortfallUsdc) ?? ZERO;
    if (worstShortfall > ZERO) {
      pushFinding(
        "settlement_optimistic",
        sim.robustFeasible ? "warning" : "blocking",
        `Simulation projects worst-case settlement shortfall of ${worstShortfall.toString()} base units under adverse scenarios.`
      );
    }
    const minScenarioOut = sim.scenarios.reduce<bigint | null>((minVal, sc) => {
      const out = safeBigInt(sc.conservativeSettlementOut);
      if (out === null) return minVal;
      return minVal === null || out < minVal ? out : minVal;
    }, null);
    if (minScenarioOut !== null && minScenarioOut < plannerSettlement) {
      pushFinding(
        "settlement_optimistic",
        requiredShortfall !== null && minScenarioOut < requiredShortfall && !sim.robustFeasible ? "blocking" : "warning",
        `Conservative scenario settlement (${minScenarioOut.toString()}) is lower than planner estimatedSettlement (${plannerSettlement.toString()}).`
      );
    }
  }
  if (
    safeBigInt(snapshot.state.settlementTotals.inFlightIncomingExcluded) !== null &&
    BigInt(snapshot.state.settlementTotals.inFlightIncomingExcluded) > ZERO &&
    leading.category === "no_action" &&
    requiredShortfall !== null &&
    requiredShortfall > ZERO
  ) {
    pushFinding(
      "settlement_optimistic",
      "blocking",
      "In-flight incoming funds are excluded until finalized; no_action cannot assume unfinalized liquidity covers shortfall."
    );
  }

  // 5. Deadline feasibility & slack checks
  const deadlineMs = Date.parse(interpretation.deadline);
  const remainingSeconds =
    snapshot.temporal.timeRemainingSeconds !== null
      ? snapshot.temporal.timeRemainingSeconds
      : Number.isFinite(deadlineMs) && Number.isFinite(nowMs)
        ? Math.floor((deadlineMs - nowMs) / 1000)
        : 0;
  const dagCheck = validateActionGraphDag(leading.actionGraph);
  const simWorstDuration = sim
    ? sim.scenarios.reduce((maxD, sc) => Math.max(maxD, sc.conservativeDurationSeconds ?? 0), 0)
    : 0;
  const matchingCp = snapshot.temporal.routeCriticalPaths.find((cp) => leading.strategyId.includes(cp.routeId));
  const effectiveConservativeDuration = Math.max(
    leading.conservativeDurationSeconds,
    dagCheck.criticalPathConservativeSeconds,
    simWorstDuration,
    matchingCp?.conservativeCriticalPathSeconds ?? 0
  );
  if (remainingSeconds <= 0 && (leading.operations.length > 0 || (requiredShortfall !== null && requiredShortfall > ZERO))) {
    pushFinding("deadline_infeasible", "blocking", `Objective deadline (${interpretation.deadline}) has expired or has zero remaining time.`);
  } else if (effectiveConservativeDuration > remainingSeconds) {
    pushFinding(
      "deadline_infeasible",
      "blocking",
      `Conservative duration (${effectiveConservativeDuration}s) exceeds remaining deadline window (${remainingSeconds}s).`
    );
  } else if (sim?.scenarios.some((sc) => sc.violatesDeadline)) {
    pushFinding(
      "deadline_infeasible",
      sim.robustFeasible ? "warning" : "blocking",
      "Adverse settlement delay scenario violates objective deadline."
    );
  } else if (
    effectiveConservativeDuration > 0 &&
    (remainingSeconds - effectiveConservativeDuration < 60 ||
      (remainingSeconds - effectiveConservativeDuration) * 10 < effectiveConservativeDuration ||
      snapshot.temporal.potentialDeadlineViolation)
  ) {
    pushFinding(
      "deadline_infeasible",
      "warning",
      `Deadline safety slack is tight (${remainingSeconds - effectiveConservativeDuration}s remaining above conservative duration).`
    );
  }

  // 6. Duplicate capital allocation checks
  const seenAllocRole = new Set<string>();
  const allocSums = new Map<string, bigint>();
  for (const alloc of leading.allocations) {
    const roleKey = `${assetKey(alloc.network, alloc.assetId)}::${alloc.role.trim().toLowerCase()}`;
    if (seenAllocRole.has(roleKey)) {
      pushFinding(
        "duplicate_capital",
        "blocking",
        `Duplicate allocation entry for ${alloc.assetId} on ${alloc.network} with role '${alloc.role}'.`
      );
    }
    seenAllocRole.add(roleKey);
    const amt = safeBigInt(alloc.amount) ?? ZERO;
    const key = assetKey(alloc.network, alloc.assetId);
    allocSums.set(key, (allocSums.get(key) ?? ZERO) + amt);
  }
  for (const [key, sumAlloc] of allocSums.entries()) {
    const [net, cleanId] = key.split("::");
    const availableSum = snapshot.state.ledgers
      .filter((l) => l.walletRole !== "read_only" && l.asset.network === net && normalizeAssetId(l.asset.assetId) === cleanId)
      .reduce<bigint | null>((acc, l) => {
        const avail = safeBigInt(l.availableCapital);
        if (avail === null) return acc;
        return (acc ?? ZERO) + avail;
      }, null);
    if (availableSum !== null && sumAlloc > availableSum) {
      pushFinding(
        "duplicate_capital",
        "blocking",
        `Allocated capital (${sumAlloc.toString()}) for ${key} exceeds verified available capital (${availableSum.toString()}).`
      );
    }
  }
  // Check parallel root funding nodes in actionGraph exceeding allocations
  const rootAssetDemand = new Map<string, bigint>();
  for (const node of leading.actionGraph.nodes) {
    if (!dagCheck.downstreamNodes.has(node.actionId)) {
      const reqCap = safeBigInt(node.requiredCapitalBaseUnits) ?? safeBigInt(node.inputs.amount) ?? ZERO;
      if (reqCap > ZERO) {
        const k = assetKey(node.network, node.inputs.assetId);
        rootAssetDemand.set(k, (rootAssetDemand.get(k) ?? ZERO) + reqCap);
      }
    }
  }
  for (const [k, demand] of rootAssetDemand.entries()) {
    const allocated = allocSums.get(k) ?? ZERO;
    if (demand > allocated) {
      pushFinding(
        "duplicate_capital",
        "blocking",
        `Parallel/root actionGraph capital demand (${demand.toString()}) for ${k} exceeds allocated capital (${allocated.toString()}).`
      );
    }
  }

  // 7. Invalid / revoked / expired / conflicting evidence dependencies
  for (const evId of leading.evidenceDependencies) {
    const rec = snapshot.evidence.records.find((r) => r.evidenceId === evId);
    if (!rec) {
      pushFinding("evidence_invalid", "blocking", `Strategy depends on missing evidence record '${evId}'.`, evId);
      continue;
    }
    const evCheck = isEvidenceRecordValid(rec, nowMs);
    if (!evCheck.ok) {
      pushFinding("evidence_invalid", "blocking", `Evidence dependency invalid: ${evCheck.reason}.`, evId);
    }
  }
  if (snapshot.evidence.conflictingClaimsDetected && leading.evidenceDependencies.length > 0) {
    pushFinding("evidence_invalid", "warning", "Workspace evidence snapshot contains conflicting claims.");
  }

  // 8. Correlated shared dependencies
  const matchedSharedDeps = (snapshot.risk?.sharedDependencies ?? []).filter((dep) =>
    matchesSharedDependency(leading, dep, snapshot)
  );
  for (const dep of matchedSharedDeps) {
    pushFinding(
      "correlated_risk",
      dep.affectedRouteIds.length >= 2 ? "warning" : "info",
      `Shared ${dep.dependencyType} dependency '${dep.identifier}' affects ${dep.affectedRouteIds.length} route(s): ${dep.correlationNote}`
    );
  }
  if (matchedSharedDeps.length === 0 && leading.operations.filter((o) => o.kind === "cross-chain-transfer").length >= 2) {
    pushFinding(
      "correlated_risk",
      "warning",
      "Multiple cross-chain operations depend on the same bridge settlement corridor."
    );
  }

  // 9. Bounded optional single-round LLM challenger critique
  let sameModelDisclosed = false;
  let modelId: string | null = null;
  let debateRounds = 1;
  const shouldInvokeLlm =
    input.useLlmChallenger === true || (input.useLlmChallenger !== false && Boolean(input.llmChallengeFn));

  if (shouldInvokeLlm) {
    const summaryPayload: Record<string, unknown> = {
      objectiveId: interpretation.objectiveId,
      network: interpretation.network,
      targetBalance: interpretation.targetBalance,
      deadline: interpretation.deadline,
      leadingStrategy: {
        strategyId: leading.strategyId,
        label: leading.label,
        category: leading.category,
        fundingMode: leading.fundingMode,
        estimatedSettlement: leading.estimatedSettlement,
        estimatedCostUsdc: leading.estimatedCostUsdc,
        expectedDurationSeconds: leading.expectedDurationSeconds,
        conservativeDurationSeconds: leading.conservativeDurationSeconds,
        evidenceDependencies: leading.evidenceDependencies,
        prerequisites: leading.prerequisites,
      },
      simulationSummary: sim
        ? {
            empiricalMode: sim.empiricalMode,
            robustFeasible: sim.robustFeasible,
            worstCaseLossUsdc: sim.worstCaseLossUsdc,
            worstCaseShortfallUsdc: sim.worstCaseShortfallUsdc,
          }
        : null,
      deterministicFindingsCount: findings.length,
    };

    try {
      const llmRes = input.llmChallengeFn
        ? await input.llmChallengeFn(summaryPayload, leading.strategyId)
        : await challengeStrategyWithLlm(summaryPayload, leading.strategyId);
      if (llmRes.usedLlm) {
        debateRounds = 2;
        modelId = llmRes.modelId;
        sameModelDisclosed = Boolean(
          interpretation.modelId && llmRes.modelId && interpretation.modelId === llmRes.modelId
        );
        for (let i = 0; i < llmRes.findings.length; i++) {
          const f = llmRes.findings[i];
          findings.push({
            ...f,
            findingId: f.findingId || `llm_${leading.strategyId}_${i + 1}`,
            targetStrategyId: leading.strategyId,
            source: "llm_challenger",
          });
        }
      }
    } catch {
      // Deterministic challenger findings remain intact if LLM transport throws.
    }
  }

  // 10. Propose genuinely distinct feasible alternative with lower risk / faster deadline / unshared dependency
  const leadingNets = getStrategyNetworks(leading);
  const leadingProtos = getStrategyProtocols(leading);
  const leadingOps = new Set(leading.operations.map((o) => o.kind));
  const leadingWcl = sim?.worstCaseLossUsdc ? safeBigInt(sim.worstCaseLossUsdc) : null;
  const leadingHasBlocking = findings.some((f) => f.severity === "blocking");

  const distinctFeasible = searchResult.candidates.filter((cand) => {
    if (cand.strategyId === leading.strategyId || !cand.feasible) return false;
    const cNets = getStrategyNetworks(cand);
    const cProtos = getStrategyProtocols(cand);
    const cOps = new Set(cand.operations.map((o) => o.kind));
    const diffCategory = cand.category !== leading.category || cand.fundingMode !== leading.fundingMode;
    const diffNets = cNets.size !== leadingNets.size || [...cNets].some((n) => !leadingNets.has(n));
    const diffProtos = cProtos.size !== leadingProtos.size || [...cProtos].some((p) => !leadingProtos.has(p));
    const diffOps = cOps.size !== leadingOps.size || [...cOps].some((k) => !leadingOps.has(k));
    return diffCategory || diffNets || diffProtos || diffOps;
  });

  let bestAlt: CandidateStrategyPlan | null = null;
  let bestAltScore = -1;
  let bestAltReasons: string[] = [];

  for (const cand of distinctFeasible) {
    const altSim = simulations.find((s) => s.strategyId === cand.strategyId) ?? null;
    const altDeps = (snapshot.risk?.sharedDependencies ?? []).filter((d) => matchesSharedDependency(cand, d, snapshot));
    const avoidsSharedDep = matchedSharedDeps.length > 0 && altDeps.length < matchedSharedDeps.length;
    const altWcl = altSim?.worstCaseLossUsdc ? safeBigInt(altSim.worstCaseLossUsdc) : null;
    const lowerRisk =
      Boolean(altSim?.robustFeasible && !sim?.robustFeasible) ||
      (altWcl !== null && leadingWcl !== null && altWcl < leadingWcl) ||
      (altSim !== null && sim !== null && (safeBigInt(altSim.worstCaseShortfallUsdc) ?? ZERO) < (safeBigInt(sim.worstCaseShortfallUsdc) ?? ZERO));
    const fasterDeadline = cand.conservativeDurationSeconds < leading.conservativeDurationSeconds;
    const lowerCost = (safeBigInt(cand.estimatedCostUsdc) ?? ZERO) < plannerCost;

    if (!avoidsSharedDep && !lowerRisk && !fasterDeadline && !(leadingHasBlocking && cand.feasible)) {
      continue;
    }

    const reasons: string[] = [];
    let score = 0;
    if (leadingHasBlocking && (!altSim || altSim.robustFeasible)) {
      score += 50;
      reasons.push("avoids leading strategy blocking failures");
    }
    if (avoidsSharedDep) {
      score += 30;
      reasons.push("avoids correlated shared dependency");
    }
    if (lowerRisk) {
      score += 25;
      reasons.push("achieves lower simulated worst-case risk");
    }
    if (fasterDeadline) {
      score += 15;
      reasons.push(`faster conservative duration (${cand.conservativeDurationSeconds}s vs ${leading.conservativeDurationSeconds}s)`);
    }
    if (lowerCost) {
      score += 10;
      reasons.push("lower execution cost");
    }

    if (score > bestAltScore) {
      bestAltScore = score;
      bestAlt = cand;
      bestAltReasons = reasons;
    }
  }

  if (bestAlt) {
    pushFinding(
      "alternative_proposed",
      "info",
      `Challenger proposes distinct alternative '${bestAlt.strategyId}' (${bestAlt.label}): ${bestAltReasons.join("; ")}.`,
      bestAlt.strategyId
    );
  }

  return {
    leadingStrategyId: leading.strategyId,
    findings,
    challengerAlternativeStrategy: bestAlt,
    sameModelDisclosed,
    modelId,
    debateRounds,
  };
}

/**
 * Completely independent proof engine: ignores planner-reported totals and recalculates
 * capital conservation, shortfall, DAG validity, policy limits, evidence validity, and deadline feasibility.
 */
export function verifyStrategyIndependently(input: {
  strategy: CandidateStrategyPlan;
  snapshot: UnifiedFinancialWorldSnapshot;
  interpretation: ObjectiveInterpretation;
  simulation?: StrategySimulationReport | null;
  nowIso?: string;
}): IndependentVerificationResult {
  const { strategy, snapshot, interpretation, simulation } = input;
  const policy = snapshot.state.policy;
  const verifiedAt = input.nowIso ?? snapshot.capturedAt;
  const nowMs = Date.parse(verifiedAt);

  const verifiedConstraints: string[] = [];
  const failedConstraints: string[] = [];
  const limitations: string[] = [];

  const recordCheck = (ok: boolean, name: string, failDetail?: string) => {
    if (ok) {
      verifiedConstraints.push(name);
    } else {
      failedConstraints.push(failDetail ? `${name}: ${failDetail}` : name);
    }
  };

  recordCheck(Number.isFinite(nowMs), "valid_verification_timestamp", `invalid timestamp '${verifiedAt}'`);
  recordCheck(policy.permissions?.executionPaused !== true, "execution_not_paused", "workspace execution is paused");
  recordCheck(
    interpretation.valid,
    "objective_interpretation_valid",
    interpretation.validationErrors.join("; ") || "interpretation marked invalid"
  );

  // 1. Validate DAG independently
  const dag = validateActionGraphDag(strategy.actionGraph);
  recordCheck(dag.valid, "action_graph_valid_dag", dag.errors.join("; "));

  // 2. Environment, networks, assets, and operations policy checks
  const networkFailures: string[] = [];
  const assetFailures: string[] = [];
  const operationFailures: string[] = [];
  const authAssocFailures: string[] = [];

  const checkNetworkAndAsset = (net: NetworkId, rawAssetId: string, contextLabel: string, checkFundingAllowList = false) => {
    if (!networkMatchesEnvironment(net, snapshot.environment)) {
      networkFailures.push(`${contextLabel} network '${net}' incompatible with environment '${snapshot.environment}'`);
    }
    if (!policy.allowedNetworks.includes(networkFamily(net))) {
      networkFailures.push(`${contextLabel} network '${net}' not in policy.allowedNetworks`);
    }
    if (snapshot.state.networkAvailability[net]?.status === "unavailable") {
      networkFailures.push(`${contextLabel} network '${net}' is unavailable`);
    }
    const resolved = tryResolveAsset(net, rawAssetId, snapshot.state.ledgers);
    if (!resolved) {
      assetFailures.push(`${contextLabel} asset '${rawAssetId}' unrecognized on '${net}'`);
    } else if (checkFundingAllowList) {
      if (interpretation.allowedFundingNetworks.length > 0) {
        const fam = networkFamily(net);
        const allowed = interpretation.allowedFundingNetworks.some(
          (n) => n.toLowerCase() === net.toLowerCase() || n.toLowerCase() === fam
        );
        if (!allowed) {
          networkFailures.push(`${contextLabel} network '${net}' excluded by interpretation.allowedFundingNetworks`);
        }
      }
      if (interpretation.allowedFundingAssets.length > 0) {
        const cleanId = normalizeAssetId(resolved.assetId);
        const allowed = interpretation.allowedFundingAssets.some(
          (a) => a.toUpperCase() === resolved.symbol.toUpperCase() || normalizeAssetId(a) === cleanId
        );
        if (!allowed) {
          assetFailures.push(`${contextLabel} asset '${resolved.symbol}' excluded by interpretation.allowedFundingAssets`);
        }
      }
    }
    return resolved;
  };

  for (const alloc of strategy.allocations) {
    checkNetworkAndAsset(alloc.network, alloc.assetId, "allocation", true);
  }
  for (const op of strategy.operations) {
    checkNetworkAndAsset(op.network, op.assetId, `operation(${op.kind})`, false);
    const opPerm = isOperationAllowed(op.kind, op.network, policy);
    if (!opPerm.ok && opPerm.reason) operationFailures.push(opPerm.reason);
  }
  for (const node of strategy.actionGraph.nodes) {
    checkNetworkAndAsset(node.network, node.assetId, `action(${node.actionId})`, false);
    const outNet = node.kind === "transfer_cross_chain" ? interpretation.network : node.network;
    if (node.outputAssetId) {
      checkNetworkAndAsset(outNet, node.outputAssetId, `action_output(${node.actionId})`, false);
    }
    checkNetworkAndAsset(node.network, node.inputs.assetId, `action_input(${node.actionId})`, false);
    checkNetworkAndAsset(outNet, node.outputs.assetId, `action_expected_output(${node.actionId})`, false);
    const actPerm = checkActionPrimitiveAllowed(node, policy);
    if (!actPerm.ok && actPerm.reason) operationFailures.push(actPerm.reason);
  }

  recordCheck(networkFailures.length === 0, "supported_networks_and_environment", networkFailures.join("; "));
  recordCheck(assetFailures.length === 0, "supported_assets", assetFailures.join("; "));
  recordCheck(operationFailures.length === 0, "supported_operations_and_policy", operationFailures.join("; "));

  // Token association & signing authority checks
  const hasAssociateStep = (net: NetworkId, aid: string) =>
    strategy.actionGraph.nodes.some(
      (n) => n.kind === "associate_token" && n.network === net && normalizeAssetId(n.assetId) === normalizeAssetId(aid)
    );
  for (const alloc of strategy.allocations) {
    const cleanId = normalizeAssetId(alloc.assetId);
    const matching = snapshot.state.ledgers.filter(
      (l) => l.asset.network === alloc.network && normalizeAssetId(l.asset.assetId) === cleanId
    );
    if (matching.length > 0 && matching.every((l) => l.walletRole === "read_only")) {
      authAssocFailures.push(`only read_only wallet available for ${alloc.assetId} on ${alloc.network}`);
    }
    if (
      alloc.network.startsWith("hedera-") &&
      cleanId.toUpperCase() !== "HBAR" &&
      matching.some((l) => l.walletRole !== "read_only" && l.tokenAssociated === false) &&
      !hasAssociateStep(alloc.network, cleanId)
    ) {
      authAssocFailures.push(`token association missing for ${alloc.assetId} on ${alloc.network}`);
    }
  }
  for (const node of strategy.actionGraph.nodes) {
    if (node.inputs.walletId) {
      const ledger = snapshot.state.ledgers.find((l) => l.walletId === node.inputs.walletId);
      if (ledger?.walletRole === "read_only") {
        authAssocFailures.push(`action '${node.actionId}' references read_only wallet '${node.inputs.walletId}'`);
      }
    }
  }
  recordCheck(authAssocFailures.length === 0, "signing_authority_and_associations", authAssocFailures.join("; "));

  // 3. Capital conservation, duplicate allocations, and policy spend limits (ignoring planner totals!)
  const allocRoleKeys = new Set<string>();
  let duplicateAllocFound = false;
  let invalidAmountFound = false;
  const allocByAsset = new Map<string, bigint>();
  let allocTotalUsdc = ZERO;
  let usdcAllocOutlay = ZERO;
  let feeAllocUsdc = ZERO;
  let unpricedAllocationExists = false;

  for (const alloc of strategy.allocations) {
    const amt = safeBigInt(alloc.amount);
    if (amt === null) {
      invalidAmountFound = true;
      continue;
    }
    const roleKey = `${assetKey(alloc.network, alloc.assetId)}::${alloc.role.trim().toLowerCase()}`;
    if (allocRoleKeys.has(roleKey)) duplicateAllocFound = true;
    allocRoleKeys.add(roleKey);

    const k = assetKey(alloc.network, alloc.assetId);
    allocByAsset.set(k, (allocByAsset.get(k) ?? ZERO) + amt);

    const usdcAmt = resolveAmountToUsdc(alloc.network, alloc.assetId, amt, strategy, snapshot);
    const allocIdentity = tryResolveAsset(alloc.network, alloc.assetId, snapshot.state.ledgers);
    const isStableAlloc = allocIdentity ? isUsdStablecoin(allocIdentity.symbol) : false;
    if (usdcAmt === null) {
      unpricedAllocationExists = true;
      limitations.push(`Unable to convert non-USDC allocation (${alloc.assetId} on ${alloc.network}) to USDC without verified quote.`);
    } else {
      allocTotalUsdc += usdcAmt;
      if (isStableAlloc) {
        usdcAllocOutlay += usdcAmt;
      }
      if (/fee|gas|cost/i.test(alloc.role)) {
        feeAllocUsdc += usdcAmt;
      }
    }
  }

  recordCheck(!duplicateAllocFound && !invalidAmountFound, "no_duplicate_allocations", duplicateAllocFound ? "duplicate allocation role on same asset" : "invalid allocation amount");

  const conservationErrors: string[] = [];
  const targetDestNorm = normalizeAssetId(interpretation.assetId);
  const fundingAllocByAsset = new Map<string, bigint>();
  for (const alloc of strategy.allocations) {
    const amt = safeBigInt(alloc.amount);
    if (amt === null) continue;
    if (!/fee|gas|cost/i.test(alloc.role)) {
      const k = assetKey(alloc.network, alloc.assetId);
      fundingAllocByAsset.set(k, (fundingAllocByAsset.get(k) ?? ZERO) + amt);
    }
  }
  for (const [k, sumAlloc] of allocByAsset.entries()) {
    if (sumAlloc === ZERO) continue;
    const [net, cleanId] = k.split("::");
    const writableLedgers = snapshot.state.ledgers.filter(
      (l) => l.walletRole !== "read_only" && l.asset.network === net && normalizeAssetId(l.asset.assetId) === cleanId
    );
    if (writableLedgers.length === 0) {
      conservationErrors.push(`no writable ledger observed for allocated ${k}`);
      continue;
    }
    let observedAvailSum: bigint | null = null;
    let nonDestAvailSum: bigint | null = null;
    const isTargetSettlementAsset = net === interpretation.network && cleanId === targetDestNorm;
    for (const l of writableLedgers) {
      const avail = safeBigInt(l.availableCapital);
      if (avail === null || l.observedTotal === null) continue;
      const obs = safeBigInt(l.observedTotal);
      const res = safeBigInt(l.reservedCapital) ?? ZERO;
      const com = safeBigInt(l.committedCapital) ?? ZERO;
      if (obs === null) continue;
      const netFree = obs > res + com ? obs - res - com : ZERO;
      const effectiveAvail = avail < netFree ? avail : netFree;
      observedAvailSum = (observedAvailSum ?? ZERO) + effectiveAvail;
      if (!isTargetSettlementAsset || l.walletAddress.trim() !== interpretation.destinationAccountId.trim()) {
        nonDestAvailSum = (nonDestAvailSum ?? ZERO) + effectiveAvail;
      }
    }
    if (observedAvailSum === null) {
      conservationErrors.push(`balance for ${k} is unobserved (null)`);
    } else if (sumAlloc > observedAvailSum) {
      conservationErrors.push(`allocated ${sumAlloc.toString()} exceeds available ${observedAvailSum.toString()} for ${k}`);
    } else if (isTargetSettlementAsset) {
      const fundingAlloc = fundingAllocByAsset.get(k) ?? ZERO;
      if (fundingAlloc > (nonDestAvailSum ?? ZERO)) {
        conservationErrors.push(
          `funding allocation ${fundingAlloc.toString()} exceeds non-destination available ${ (nonDestAvailSum ?? ZERO).toString() } for ${k}`
        );
      }
    }
  }

  // Check actionGraph node wallet-level capital and root funding conservation
  for (const node of strategy.actionGraph.nodes) {
    const reqAmt = safeBigInt(node.requiredCapitalBaseUnits);
    const inAmt = safeBigInt(node.inputs.amount);
    if (reqAmt === null || inAmt === null) {
      conservationErrors.push(`invalid numeric amounts on action '${node.actionId}'`);
      continue;
    }
    if (node.inputs.walletId && reqAmt > ZERO) {
      const wLedger = snapshot.state.ledgers.find(
        (l) =>
          l.walletId === node.inputs.walletId &&
          l.asset.network === node.network &&
          normalizeAssetId(l.asset.assetId) === normalizeAssetId(node.inputs.assetId)
      );
      if (!wLedger || wLedger.availableCapital === null) {
        conservationErrors.push(`wallet '${node.inputs.walletId}' lacks observed available capital for action '${node.actionId}'`);
      } else {
        const wAvail = safeBigInt(wLedger.availableCapital) ?? ZERO;
        if (reqAmt > wAvail) {
          conservationErrors.push(`action '${node.actionId}' requires ${reqAmt.toString()} exceeding wallet '${node.inputs.walletId}' available ${wAvail.toString()}`);
        }
      }
    }
  }

  // Check raw operations against allocations (accounting for upstream conversions producing intermediate outputs)
  const producedAssets = new Set<string>();
  for (const node of strategy.actionGraph.nodes) {
    if (
      node.kind === "execute_local_conversion" ||
      node.kind === "execute_external_conversion" ||
      node.kind === "transfer_cross_chain" ||
      node.kind === "convert_destination_asset"
    ) {
      const targetNet = node.kind === "transfer_cross_chain" ? interpretation.network : node.network;
      producedAssets.add(assetKey(targetNet, node.outputs.assetId));
      if (node.outputAssetId) producedAssets.add(assetKey(targetNet, node.outputAssetId));
    }
  }
  const perOpErrors: string[] = [];
  const maxPerOp = safeBigInt(policy.maxPerOperationUsdc) ?? ZERO;
  const rootOpByAsset = new Map<string, bigint>();
  let totalRootOpsUsdc = ZERO;
  let usdcRootOpsOutlay = ZERO;

  for (let i = 0; i < strategy.operations.length; i++) {
    const op = strategy.operations[i];
    const opAmt = safeBigInt(op.amount);
    if (opAmt === null) {
      perOpErrors.push(`operation[${i}] (${op.kind}) has invalid BaseUnits amount`);
      continue;
    }
    const k = assetKey(op.network, op.assetId);
    const isProducedByEarlierOp = strategy.operations.slice(0, i).some((prev) => {
      if (prev.kind === "local-swap" || prev.kind === "uniswap-swap") {
        return prev.network === op.network && normalizeAssetId(prev.assetId) !== normalizeAssetId(op.assetId);
      }
      if (prev.kind === "cross-chain-transfer") {
        return op.network === interpretation.network && prev.network !== op.network;
      }
      return false;
    });
    const isDownstream = producedAssets.has(k) || isProducedByEarlierOp;
    if (!isDownstream) {
      rootOpByAsset.set(k, (rootOpByAsset.get(k) ?? ZERO) + opAmt);
    }
    const opUsdc = resolveAmountToUsdc(op.network, op.assetId, opAmt, strategy, snapshot);
    const opIdentity = tryResolveAsset(op.network, op.assetId, snapshot.state.ledgers);
    const isStableOp = opIdentity ? isUsdStablecoin(opIdentity.symbol) : false;
    if (opUsdc !== null) {
      if (opUsdc > maxPerOp) {
        perOpErrors.push(`operation[${i}] (${op.kind}) amount ${opUsdc.toString()} exceeds maxPerOperationUsdc ${maxPerOp.toString()}`);
      }
      if (!isDownstream) {
        totalRootOpsUsdc += opUsdc;
        if (isStableOp) {
          usdcRootOpsOutlay += opUsdc;
        }
      }
    }
  }
  for (const [k, rootAmt] of rootOpByAsset.entries()) {
    const allocated = allocByAsset.get(k) ?? ZERO;
    if (rootAmt > allocated) {
      conservationErrors.push(`root operations spend ${rootAmt.toString()} of ${k} exceeding allocated ${allocated.toString()}`);
    }
  }
  const readOnlyNodeKinds = new Set([
    "inspect_treasury",
    "retrieve_quote",
    "reconcile_transaction",
    "verify_destination_receipt",
  ]);
  for (const node of strategy.actionGraph.nodes) {
    if (readOnlyNodeKinds.has(node.kind)) continue;
    const inAmt = safeBigInt(node.inputs.amount);
    if (inAmt !== null && inAmt > ZERO) {
      const inUsdc = resolveAmountToUsdc(node.network, node.inputs.assetId, inAmt, strategy, snapshot);
      if (inUsdc !== null && inUsdc > maxPerOp) {
        perOpErrors.push(`action '${node.actionId}' input ${inUsdc.toString()} exceeds maxPerOperationUsdc ${maxPerOp.toString()}`);
      }
    }
  }

  const requiredCapitalUsdc = allocTotalUsdc > totalRootOpsUsdc ? allocTotalUsdc : totalRootOpsUsdc;
  const maxCapEx = (() => {
    const objCap = safeBigInt(interpretation.maxCapitalExpenditureUsdc) ?? ZERO;
    const polCap = policy.maxCapitalExpenditureUsdc ? safeBigInt(policy.maxCapitalExpenditureUsdc) : null;
    return polCap !== null && polCap < objCap ? polCap : objCap;
  })();
  const maxDailySpend = safeBigInt(policy.maxDailySpendUsdc) ?? ZERO;

  if (requiredCapitalUsdc > maxCapEx) {
    conservationErrors.push(`required capital ${requiredCapitalUsdc.toString()} exceeds maxCapitalExpenditureUsdc ${maxCapEx.toString()}`);
  }
  if (requiredCapitalUsdc > maxDailySpend) {
    conservationErrors.push(`required capital ${requiredCapitalUsdc.toString()} exceeds maxDailySpendUsdc ${maxDailySpend.toString()}`);
  }

  recordCheck(conservationErrors.length === 0, "capital_conservation", conservationErrors.join("; "));
  recordCheck(perOpErrors.length === 0, "max_per_operation_limit", perOpErrors.join("; "));

  // 4. Minimum treasury reserve floor
  const effectiveMinReserve = (() => {
    const objRes = safeBigInt(interpretation.minTreasuryReserveUsdc) ?? ZERO;
    const polRes = policy.minTreasuryReserveUsdc ? safeBigInt(policy.minTreasuryReserveUsdc) : ZERO;
    const p = polRes ?? ZERO;
    return objRes > p ? objRes : p;
  })();

  let totalTreasuryUsdc: bigint | null = null;
  for (const ledger of snapshot.state.ledgers) {
    if (ledger.walletRole === "read_only") continue;
    if (!isUsdStablecoin(ledger.asset.symbol)) continue;
    const avail = safeBigInt(ledger.availableCapital);
    if (avail === null) continue;
    const usdcAvail = BigInt(rescaleDecimalsFloor(avail.toString(), ledger.asset.decimals, 6));
    totalTreasuryUsdc = (totalTreasuryUsdc ?? ZERO) + usdcAvail;
  }
  if (totalTreasuryUsdc === null && snapshot.state.settlementTotals.availableCapital !== null) {
    const setAvail = safeBigInt(snapshot.state.settlementTotals.availableCapital);
    if (setAvail !== null && isUsdStablecoin(snapshot.state.settlementAsset.symbol)) {
      totalTreasuryUsdc = BigInt(rescaleDecimalsFloor(setAvail.toString(), snapshot.state.settlementAsset.decimals, 6));
    }
  }
  const requiredUsdcReserveOutlay =
    strategy.allocations.length > 0 ? usdcAllocOutlay : usdcRootOpsOutlay;
  if (totalTreasuryUsdc === null) {
    recordCheck(
      requiredUsdcReserveOutlay === ZERO && effectiveMinReserve === ZERO,
      "min_treasury_reserve",
      "treasury reserve balance is unobserved (null)"
    );
  } else {
    const remainingReserve =
      totalTreasuryUsdc >= requiredUsdcReserveOutlay
        ? totalTreasuryUsdc - requiredUsdcReserveOutlay
        : BigInt(-1);
    recordCheck(
      remainingReserve >= effectiveMinReserve,
      "min_treasury_reserve",
      `remaining treasury reserve (${remainingReserve.toString()}) falls below floor (${effectiveMinReserve.toString()})`
    );
  }

  // 5. Independent cost, intelligence budget, and slippage recalculation
  let sumNodeCosts = ZERO;
  let sumIntelCosts = ZERO;
  const costErrors: string[] = [];
  const slippageErrors: string[] = [];

  const effectiveMaxSlippageBps =
    policy.maxSlippageBps !== null ? Math.min(policy.maxSlippageBps, interpretation.maxSlippageBps) : interpretation.maxSlippageBps;

  for (const node of strategy.actionGraph.nodes) {
    const nCost = safeBigInt(node.estimatedCostUsdc);
    if (nCost === null) {
      costErrors.push(`action '${node.actionId}' has invalid estimatedCostUsdc`);
      continue;
    }
    let effectiveNodeCost = nCost;
    const inIdentity = tryResolveAsset(node.network, node.inputs.assetId, snapshot.state.ledgers);
    const outIdentity = tryResolveAsset(
      node.kind === "transfer_cross_chain" ? interpretation.network : node.network,
      node.outputs.assetId,
      snapshot.state.ledgers
    );
    const inAmt = safeBigInt(node.inputs.amount);
    const expOut = safeBigInt(node.outputs.expectedAmount);
    if (inIdentity && outIdentity && isUsdStablecoin(inIdentity.symbol) && isUsdStablecoin(outIdentity.symbol) && inAmt !== null && expOut !== null) {
      const inUsdc = BigInt(rescaleDecimalsFloor(inAmt.toString(), inIdentity.decimals, 6));
      const outUsdc = BigInt(rescaleDecimalsFloor(expOut.toString(), outIdentity.decimals, 6));
      if (inUsdc > outUsdc && inUsdc - outUsdc > effectiveNodeCost) {
        effectiveNodeCost = inUsdc - outUsdc;
      }
    }
    sumNodeCosts += effectiveNodeCost;
    if (node.kind === "acquire_evidence") {
      sumIntelCosts += nCost;
    }

    const minOut = node.outputs.minAmount !== undefined ? safeBigInt(node.outputs.minAmount) : null;
    if (expOut !== null && expOut > ZERO && minOut !== null) {
      if (minOut > expOut) {
        slippageErrors.push(`action '${node.actionId}' minAmount exceeds expectedAmount`);
      } else {
        const slipBps = ((expOut - minOut) * BPS_DENOM) / expOut;
        if (slipBps > BigInt(effectiveMaxSlippageBps)) {
          slippageErrors.push(`action '${node.actionId}' slippage (${slipBps.toString()} bps) exceeds maxSlippageBps (${effectiveMaxSlippageBps})`);
        }
      }
    }
  }

  // Match liquidity route cost & slippage if nodes did not already sum non-zero costs
  const matchingLiquidityCandidates = (snapshot.liquidity?.candidates ?? []).filter(
    (c) =>
      strategy.strategyId.includes(c.routeId) ||
      (strategy.operations.length > 0 &&
        strategy.operations.every((op) => c.operations.includes(op.kind)) &&
        strategy.allocations.some(
          (a) => a.network === c.sourceAsset.network && normalizeAssetId(a.assetId) === normalizeAssetId(c.sourceAsset.assetId)
        ))
  );
  let matchedRouteCost = ZERO;
  for (const cand of matchingLiquidityCandidates) {
    const rc = safeBigInt(cand.costs.totalEstimatedCostUsdc);
    if (rc !== null && rc > matchedRouteCost) matchedRouteCost = rc;
    if (cand.maxSlippageBps > effectiveMaxSlippageBps) {
      slippageErrors.push(`liquidity candidate '${cand.routeId}' maxSlippageBps (${cand.maxSlippageBps}) exceeds policy limit (${effectiveMaxSlippageBps})`);
    }
    if (cand.priceImpactBps !== null && cand.priceImpactBps > effectiveMaxSlippageBps) {
      slippageErrors.push(`liquidity candidate '${cand.routeId}' priceImpactBps (${cand.priceImpactBps}) exceeds limit (${effectiveMaxSlippageBps})`);
    }
  }

  // Compute terminal settlement independently
  const targetAssetNorm = normalizeAssetId(interpretation.assetId);
  let recalculatedEstimatedSettlement = ZERO;

  if (strategy.category !== "no_action") {
    const valueProducingNodes = strategy.actionGraph.nodes.filter((n) => {
      const outMatches =
        normalizeAssetId(n.outputs.assetId) === targetAssetNorm ||
        (n.outputAssetId !== null && normalizeAssetId(n.outputAssetId) === targetAssetNorm);
      const isDeliveryOrConversion =
        n.kind === "execute_local_conversion" ||
        n.kind === "execute_external_conversion" ||
        n.kind === "transfer_cross_chain" ||
        n.kind === "convert_destination_asset" ||
        n.approvedOperationKind === "settlement-transfer";
      return outMatches && isDeliveryOrConversion;
    });
    const terminalDeliveryNodes = valueProducingNodes.filter(
      (n) =>
        !valueProducingNodes.some(
          (other) =>
            other.actionId !== n.actionId &&
            other.dependsOn.includes(n.actionId) &&
            (n.network !== interpretation.network ||
              normalizeAssetId(other.inputs.assetId) === normalizeAssetId(n.outputs.assetId))
        )
    );
    if (terminalDeliveryNodes.length > 0) {
      for (const n of terminalDeliveryNodes) {
        recalculatedEstimatedSettlement += safeBigInt(n.outputs.expectedAmount) ?? ZERO;
      }
    } else {
      const settlementVerifyNodes = strategy.actionGraph.nodes.filter(
        (n) =>
          (n.kind === "verify_destination_receipt" || n.kind === "reconcile_transaction") &&
          normalizeAssetId(n.outputs.assetId) === targetAssetNorm &&
          !strategy.actionGraph.nodes.some((other) => other.dependsOn.includes(n.actionId))
      );
      if (settlementVerifyNodes.length > 0) {
        for (const n of settlementVerifyNodes) {
          recalculatedEstimatedSettlement += safeBigInt(n.outputs.expectedAmount) ?? ZERO;
        }
      } else if (strategy.operations.length > 0) {
        const terminalOps = strategy.operations.filter(
          (op) =>
            (op.network === interpretation.network && normalizeAssetId(op.assetId) === targetAssetNorm) ||
            op.kind === "cross-chain-transfer" ||
            op.kind === "settlement-transfer"
        );
        if (terminalOps.length > 0) {
          const lastOp = terminalOps[terminalOps.length - 1];
          recalculatedEstimatedSettlement = safeBigInt(lastOp.amount) ?? ZERO;
        }
      }
    }
  }

  let recalculatedEstimatedCostUsdc = sumNodeCosts;
  if (feeAllocUsdc > recalculatedEstimatedCostUsdc) recalculatedEstimatedCostUsdc = feeAllocUsdc;
  if (recalculatedEstimatedCostUsdc === ZERO && matchedRouteCost > ZERO) {
    recalculatedEstimatedCostUsdc = matchedRouteCost;
  }
  if (strategy.actionGraph.nodes.length === 0 && recalculatedEstimatedCostUsdc === ZERO) {
    const plannerFallbackCost = safeBigInt(strategy.estimatedCostUsdc);
    if (plannerFallbackCost !== null) recalculatedEstimatedCostUsdc = plannerFallbackCost;
  }

  const maxExecCost = (() => {
    const objCost = safeBigInt(interpretation.maxExecutionCostUsdc) ?? ZERO;
    const polCost = policy.maxExecutionCostUsdc ? safeBigInt(policy.maxExecutionCostUsdc) : null;
    return polCost !== null && polCost < objCost ? polCost : objCost;
  })();
  if (recalculatedEstimatedCostUsdc > maxExecCost) {
    costErrors.push(
      `recalculated execution cost (${recalculatedEstimatedCostUsdc.toString()}) exceeds maxExecutionCostUsdc (${maxExecCost.toString()})`
    );
  }
  const maxIntelBudget = (() => {
    const objIntel = safeBigInt(interpretation.maxIntelligenceBudgetUsdc) ?? ZERO;
    const polIntel = safeBigInt(policy.maxIntelligenceBudgetUsdc) ?? ZERO;
    return objIntel < polIntel ? objIntel : polIntel;
  })();
  if (sumIntelCosts > maxIntelBudget) {
    costErrors.push(`intelligence cost (${sumIntelCosts.toString()}) exceeds maxIntelligenceBudgetUsdc (${maxIntelBudget.toString()})`);
  }

  recordCheck(costErrors.length === 0, "max_execution_cost", costErrors.join("; "));
  recordCheck(slippageErrors.length === 0, "max_slippage_bps", slippageErrors.join("; "));

  // 6. Exact shortfall coverage check
  const { available: observedSettlementAvail, shortfall: requiredShortfall } = computeRequiredShortfall(
    snapshot,
    interpretation
  );

  // Conservation sanity: same-asset strategy cannot invent settlement larger than allocated capital
  if (
    !unpricedAllocationExists &&
    allocTotalUsdc > ZERO &&
    recalculatedEstimatedSettlement > allocTotalUsdc &&
    strategy.actionGraph.nodes.every((n) => {
      const inId = tryResolveAsset(n.network, n.inputs.assetId, snapshot.state.ledgers);
      return inId ? isUsdStablecoin(inId.symbol) : false;
    })
  ) {
    failedConstraints.push(
      `capital_conservation_settlement: recalculated settlement (${recalculatedEstimatedSettlement.toString()}) exceeds allocated capital (${allocTotalUsdc.toString()})`
    );
  }

  let shortfallCoveredUsdc = ZERO;
  if (observedSettlementAvail === null || requiredShortfall === null) {
    recordCheck(false, "settlement_balance_observed", "settlement available balance is unobserved (null)");
  } else {
    verifiedConstraints.push("settlement_balance_observed");
    shortfallCoveredUsdc =
      recalculatedEstimatedSettlement < requiredShortfall ? recalculatedEstimatedSettlement : requiredShortfall;

    if (requiredShortfall === ZERO) {
      verifiedConstraints.push("shortfall_covered");
    } else if (recalculatedEstimatedSettlement >= requiredShortfall) {
      verifiedConstraints.push("shortfall_covered");
    } else if ((strategy.fundingMode === "partial" || strategy.category === "deferred_settlement") && recalculatedEstimatedSettlement > ZERO) {
      verifiedConstraints.push("partial_shortfall_disclosed");
      limitations.push(
        `Partial settlement disclosed: delivers ${recalculatedEstimatedSettlement.toString()} of ${requiredShortfall.toString()} required shortfall.`
      );
    } else {
      failedConstraints.push(
        `shortfall_covered: recalculated settlement (${recalculatedEstimatedSettlement.toString()}) does not cover required shortfall (${requiredShortfall.toString()})`
      );
    }
  }

  // 7. Evidence dependencies validation
  const evidenceErrors: string[] = [];
  for (const evId of strategy.evidenceDependencies) {
    const rec = snapshot.evidence.records.find((r) => r.evidenceId === evId);
    if (!rec) {
      evidenceErrors.push(`missing evidence dependency '${evId}'`);
      continue;
    }
    const evCheck = isEvidenceRecordValid(rec, nowMs);
    if (!evCheck.ok && evCheck.reason) {
      evidenceErrors.push(evCheck.reason);
    }
  }
  recordCheck(evidenceErrors.length === 0, "evidence_dependencies_valid", evidenceErrors.join("; "));

  // 8. Quote expiries & conservative deadline feasibility
  const quoteErrors: string[] = [];
  for (const node of strategy.actionGraph.nodes) {
    if (node.expiresAt !== null) {
      const expMs = Date.parse(node.expiresAt);
      const startSec = dag.earliestStartSeconds.get(node.actionId) ?? 0;
      if (!Number.isFinite(expMs) || expMs <= nowMs) {
        quoteErrors.push(`quote/action '${node.actionId}' expired at ${node.expiresAt}`);
      } else if (expMs - nowMs < startSec * 1000) {
        quoteErrors.push(`quote/action '${node.actionId}' expires before its scheduled start (${startSec}s)`);
      }
    }
  }
  if (matchingLiquidityCandidates.length > 0) {
    const nonExpiredMatch = matchingLiquidityCandidates.some(
      (c) => c.expiresAt === null || (Number.isFinite(Date.parse(c.expiresAt)) && Date.parse(c.expiresAt) > nowMs)
    );
    if (!nonExpiredMatch) {
      quoteErrors.push("all matching liquidity route quotes have expired");
    }
  }
  recordCheck(quoteErrors.length === 0, "quotes_not_expired", quoteErrors.join("; "));

  const simWorstDuration = simulation
    ? simulation.scenarios.reduce((maxD, sc) => Math.max(maxD, sc.conservativeDurationSeconds ?? 0), 0)
    : 0;
  const worstCaseDurationSeconds = Math.max(
    dag.criticalPathConservativeSeconds,
    simWorstDuration,
    strategy.actionGraph.nodes.length === 0 ? strategy.conservativeDurationSeconds : 0
  );

  const deadlineMs = Date.parse(interpretation.deadline);
  const remainingSeconds = Number.isFinite(deadlineMs) && Number.isFinite(nowMs)
    ? Math.floor((deadlineMs - nowMs) / 1000)
    : -1;
  const needsExecution =
    strategy.operations.length > 0 ||
    strategy.actionGraph.nodes.length > 0 ||
    (requiredShortfall !== null && requiredShortfall > ZERO);

  if (!Number.isFinite(deadlineMs)) {
    recordCheck(false, "deadline_feasible", `invalid deadline '${interpretation.deadline}'`);
  } else if (needsExecution && (remainingSeconds <= 0 || worstCaseDurationSeconds > remainingSeconds)) {
    recordCheck(
      false,
      "deadline_feasible",
      `worstCaseDurationSeconds (${worstCaseDurationSeconds}s) exceeds remainingSeconds (${remainingSeconds}s)`
    );
  } else {
    verifiedConstraints.push("deadline_feasible");
  }

  // 9. Simulation robust feasibility & worst-case loss check
  let worstCaseLossUsdc: BaseUnits | null = null;
  if (simulation) {
    if (simulation.worstCaseLossUsdc !== null) {
      const parsedWcl = safeBigInt(simulation.worstCaseLossUsdc);
      if (parsedWcl !== null) worstCaseLossUsdc = parsedWcl.toString();
    } else {
      let maxCost: bigint | null = null;
      for (const sc of simulation.scenarios) {
        const scCost = safeBigInt(sc.conservativeCostUsdc);
        if (scCost !== null && (maxCost === null || scCost > maxCost)) maxCost = scCost;
      }
      if (maxCost !== null) worstCaseLossUsdc = maxCost.toString();
    }

    const lossTolerance =
      maxExecCost + BigInt(applyBpsCeil(requiredCapitalUsdc.toString(), Math.min(50_000, Math.max(0, effectiveMaxSlippageBps))));
    const wclBig = worstCaseLossUsdc !== null ? BigInt(worstCaseLossUsdc) : ZERO;
    recordCheck(
      simulation.robustFeasible && (worstCaseLossUsdc === null || wclBig <= lossTolerance),
      "simulation_robust_feasible",
      !simulation.robustFeasible
        ? "simulation marked robustFeasible=false"
        : `worstCaseLossUsdc (${wclBig.toString()}) exceeds cost+slippage tolerance (${lossTolerance.toString()})`
    );
  } else {
    limitations.push("No StrategySimulationReport provided; worstCaseLossUsdc could not be independently evaluated.");
  }

  return {
    strategyId: strategy.strategyId,
    strategyRevision: strategy.strategyRevision,
    worldRevisionHash: snapshot.revisionHash,
    policyVersion: snapshot.policyVersion,
    evidenceDependencies: [...strategy.evidenceDependencies],
    verifiedConstraints,
    failedConstraints,
    recalculatedTotals: {
      requiredCapitalUsdc: requiredCapitalUsdc.toString(),
      estimatedSettlement: recalculatedEstimatedSettlement.toString(),
      estimatedCostUsdc: recalculatedEstimatedCostUsdc.toString(),
      shortfallCoveredUsdc: shortfallCoveredUsdc.toString(),
      worstCaseDurationSeconds,
      worstCaseLossUsdc,
    },
    verifiedAt,
    executionEligible: failedConstraints.length === 0 && verifiedConstraints.length > 0,
    limitations,
  };
}

/**
 * Runs adversarial debate + independent verification on primary and alternative strategies,
 * optionally persisting a hash-chained `independent_verification` audit record (without fabricating HCS anchors).
 */
export async function evaluateDebateAndProof(
  db: Database | null,
  userId: string | null,
  input: {
    workspaceId: string;
    objective: ObjectiveRecord;
    snapshot: UnifiedFinancialWorldSnapshot;
    interpretation: ObjectiveInterpretation;
    searchResult: StrategySearchResult;
    simulations: StrategySimulationReport[];
    persistAudit?: boolean;
    useLlmChallenger?: boolean;
    nowIso?: string;
  }
): Promise<FinancialDebateAndProofResult> {
  const debate = await runFinancialDebate({
    snapshot: input.snapshot,
    interpretation: input.interpretation,
    searchResult: input.searchResult,
    simulations: input.simulations,
    useLlmChallenger: input.useLlmChallenger ?? false,
  });

  const findStrategy = (id: string | null): CandidateStrategyPlan | null => {
    if (!id) return null;
    return (
      input.searchResult.candidates.find((c) => c.strategyId === id) ??
      input.searchResult.paretoSet.find((c) => c.strategyId === id) ??
      null
    );
  };

  const primaryStrategy = findStrategy(debate.leadingStrategyId);
  const primarySim = primaryStrategy
    ? input.simulations.find((s) => s.strategyId === primaryStrategy.strategyId) ?? null
    : null;
  const primaryVerification = primaryStrategy
    ? verifyStrategyIndependently({
        strategy: primaryStrategy,
        snapshot: input.snapshot,
        interpretation: input.interpretation,
        simulation: primarySim,
        nowIso: input.nowIso,
      })
    : null;

  const altStrategy = debate.challengerAlternativeStrategy;
  const altSim = altStrategy
    ? input.simulations.find((s) => s.strategyId === altStrategy.strategyId) ?? null
    : null;
  const alternativeVerification = altStrategy
    ? verifyStrategyIndependently({
        strategy: altStrategy,
        snapshot: input.snapshot,
        interpretation: input.interpretation,
        simulation: altSim,
        nowIso: input.nowIso,
      })
    : null;

  let auditRecordId: string | null = null;
  if (input.persistAudit && db && userId) {
    const audit = await appendAuditRecord(db, userId, input.workspaceId, {
      recordType: "independent_verification",
      objectiveId: input.objective.id,
      payload: {
        objectiveId: input.objective.id,
        objectiveRevision: input.interpretation.objectiveRevision,
        worldRevisionHash: input.snapshot.revisionHash,
        policyVersion: input.snapshot.policyVersion,
        leadingStrategyId: debate.leadingStrategyId,
        primaryVerification: primaryVerification
          ? {
              strategyId: primaryVerification.strategyId,
              strategyRevision: primaryVerification.strategyRevision,
              executionEligible: primaryVerification.executionEligible,
              verifiedConstraints: primaryVerification.verifiedConstraints,
              failedConstraints: primaryVerification.failedConstraints,
              recalculatedTotals: primaryVerification.recalculatedTotals,
              verifiedAt: primaryVerification.verifiedAt,
            }
          : null,
        challengerAlternativeStrategyId: altStrategy?.strategyId ?? null,
        alternativeVerification: alternativeVerification
          ? {
              strategyId: alternativeVerification.strategyId,
              strategyRevision: alternativeVerification.strategyRevision,
              executionEligible: alternativeVerification.executionEligible,
              verifiedConstraints: alternativeVerification.verifiedConstraints,
              failedConstraints: alternativeVerification.failedConstraints,
              recalculatedTotals: alternativeVerification.recalculatedTotals,
              verifiedAt: alternativeVerification.verifiedAt,
            }
          : null,
        findingsCount: debate.findings.length,
        blockingFindingsCount: debate.findings.filter((f) => f.severity === "blocking").length,
        sameModelDisclosed: debate.sameModelDisclosed,
        modelId: debate.modelId,
        debateRounds: debate.debateRounds,
      },
    });
    auditRecordId = audit.id;
  }

  return {
    leadingStrategyId: debate.leadingStrategyId,
    findings: debate.findings,
    challengerAlternativeStrategy: debate.challengerAlternativeStrategy,
    alternativeVerification,
    primaryVerification,
    sameModelDisclosed: debate.sameModelDisclosed,
    modelId: debate.modelId,
    debateRounds: debate.debateRounds,
    auditRecordId,
  };
}
