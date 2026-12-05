import test from "node:test";
import assert from "node:assert/strict";
import {
  interpretObjectiveDeterministic,
  qualifyCapabilities,
  buildActionPrimitives,
  searchCandidateStrategies,
} from "@/lib/server/intelligence-planner";
import { HEDERA_NETWORKS, UNICHAIN_PROTOCOL_CONTRACTS, USDT0_CONTRACTS } from "@/lib/networks";

const NOW = "2026-12-05T12:00:00.000Z";
const DEADLINE_FUTURE = "2026-12-05T13:00:00.000Z"; // +3600s
const DEADLINE_PAST = "2026-12-05T11:30:00.000Z";

const HEDERA_USDC = HEDERA_NETWORKS.mainnet.usdcAsset.identifier; // 0.0.456858
const HEDERA_USDT0 = USDT0_CONTRACTS.mainnet.hedera.tokenId; // 0.0.10282787
const UNICHAIN_USDC = UNICHAIN_PROTOCOL_CONTRACTS["unichain-mainnet"].usdc;

function assetId(network, id, symbol, decimals) {
  return { key: `${network}::${id}`, network, assetId: id, symbol, decimals };
}

function makeObjective(overrides = {}) {
  return {
    id: "obj-1",
    workspaceId: "ws-1",
    createdAt: NOW,
    network: "hedera-mainnet",
    name: "Fund Settlement Treasury",
    description: "Ensure 50 USDC available in Hedera settlement account",
    objectiveType: "target_settlement_balance",
    destinationAccountId: "0.0.10001",
    assetId: HEDERA_USDC,
    targetAmount: "50000000", // 50 USDC
    deadline: DEADLINE_FUTURE,
    maxExecutionCostUsdc: "5000000", // 5 USDC
    maxIntelligenceBudgetUsdc: "2000000", // 2 USDC
    maxCapitalExpenditureUsdc: "60000000", // 60 USDC
    minTreasuryReserveUsdc: "0",
    maxSlippageBps: 100,
    constraints: {},
    status: "active",
    updatedAt: NOW,
    ...overrides,
  };
}

function makeSnapshot(overrides = {}) {
  const hederaUsdcLedger = {
    asset: assetId("hedera-mainnet", HEDERA_USDC, "USDC", 6),
    walletId: "w-hedera-settle",
    walletAddress: "0.0.10001",
    walletRole: "settlement",
    observedTotal: "50000000", // 50 USDC total, but 15 USDC is reserved
    availableCapital: "35000000", // 35 USDC unencumbered
    reservedCapital: "15000000",
    committedCapital: "0",
    inFlightCapital: "0",
    finalizedCapital: "50000000",
    tokenAssociated: true,
    allowances: { "0.0.3949434": "100000000" },
    meta: {
      epistemic: "observed",
      source: "mirror_node",
      observedAt: NOW,
      freshness: "fresh",
      ageMs: 1000,
      verified: true,
      blockOrConsensusRef: "1764936000.000000000",
    },
  };

  const hederaHbarLedger = {
    asset: assetId("hedera-mainnet", "HBAR", "HBAR", 8),
    walletId: "w-hedera-settle",
    walletAddress: "0.0.10001",
    walletRole: "settlement",
    observedTotal: "5000000000", // 50 HBAR
    availableCapital: "5000000000",
    reservedCapital: "0",
    committedCapital: "0",
    inFlightCapital: "0",
    finalizedCapital: "5000000000",
    tokenAssociated: true,
    allowances: {},
    meta: {
      epistemic: "observed",
      source: "mirror_node",
      observedAt: NOW,
      freshness: "fresh",
      ageMs: 1000,
      verified: true,
      blockOrConsensusRef: "1764936000.000000000",
    },
  };

  const unichainUsdcLedger = {
    asset: assetId("unichain-mainnet", UNICHAIN_USDC, "USDC", 6),
    walletId: "w-unichain-fund",
    walletAddress: "0x1111111111111111111111111111111111111111",
    walletRole: "funding",
    observedTotal: "40000000", // 40 USDC
    availableCapital: "40000000",
    reservedCapital: "0",
    committedCapital: "0",
    inFlightCapital: "0",
    finalizedCapital: "40000000",
    tokenAssociated: null,
    allowances: { [UNICHAIN_PROTOCOL_CONTRACTS["unichain-mainnet"].swapRouter02]: "100000000" },
    meta: {
      epistemic: "observed",
      source: "rpc",
      observedAt: NOW,
      freshness: "fresh",
      ageMs: 1000,
      verified: true,
      blockOrConsensusRef: "1000001",
    },
  };

  const unichainEthLedger = {
    asset: assetId("unichain-mainnet", "ETH", "ETH", 18),
    walletId: "w-unichain-fund",
    walletAddress: "0x1111111111111111111111111111111111111111",
    walletRole: "funding",
    observedTotal: "100000000000000000",
    availableCapital: "100000000000000000",
    reservedCapital: "0",
    committedCapital: "0",
    inFlightCapital: "0",
    finalizedCapital: "100000000000000000",
    tokenAssociated: null,
    allowances: {},
    meta: {
      epistemic: "observed",
      source: "rpc",
      observedAt: NOW,
      freshness: "fresh",
      ageMs: 1000,
      verified: true,
      blockOrConsensusRef: "1000001",
    },
  };

  const localRoute = {
    routeId: "route-local-hbar-usdc",
    category: "hedera_local",
    protocols: ["saucerswap-v2"],
    operations: ["local-swap"],
    sourceAsset: assetId("hedera-mainnet", "HBAR", "HBAR", 8),
    destinationAsset: assetId("hedera-mainnet", HEDERA_USDC, "USDC", 6),
    mode: "exact_output",
    requestedAmount: "15000000",
    spotReferenceOut: "15000000",
    executableAmountIn: "1500000000", // 15 HBAR -> 15 USDC
    executableExpectedOut: "15000000",
    executableMinOut: "14850000",
    priceImpactBps: 20,
    maxSlippageBps: 100,
    poolReserves: { reserveIn: "500000000000", reserveOut: "5000000000" },
    minimumTransactionAmount: "100000000", // 1 HBAR
    approvalRequired: false,
    associationSatisfied: true,
    destinationCompatible: true,
    estimatedSettlementSeconds: 20,
    quotedAt: NOW,
    expiresAt: DEADLINE_FUTURE,
    costs: {
      protocolFeeBaseUnits: "50000",
      protocolFeeAsset: assetId("hedera-mainnet", HEDERA_USDC, "USDC", 6),
      networkFeeBaseUnits: "50000",
      networkFeeAsset: assetId("hedera-mainnet", HEDERA_USDC, "USDC", 6),
      bridgeFeeBaseUnits: "0",
      bridgeFeeAsset: null,
      totalEstimatedCostUsdc: "100000", // 0.10 USDC
    },
    feasibility: {
      supported: true,
      available: true,
      authorized: true,
      economically_feasible: true,
      temporally_feasible: true,
      recoverable: true,
      unverified: false,
      unavailable: false,
    },
    primaryStatus: "available",
    blockers: [],
    epistemic: "observed",
  };

  const crossRoute = {
    routeId: "route-unichain-usdt0-hedera",
    category: "cross_chain",
    protocols: ["uniswap-v3", "usdt0-oft-v2", "saucerswap-v2"],
    operations: ["uniswap-swap", "cross-chain-transfer", "local-swap"],
    sourceAsset: assetId("unichain-mainnet", UNICHAIN_USDC, "USDC", 6),
    destinationAsset: assetId("hedera-mainnet", HEDERA_USDC, "USDC", 6),
    mode: "exact_output",
    requestedAmount: "15000000",
    spotReferenceOut: "15000000",
    executableAmountIn: "15500000", // 15.50 USDC
    executableExpectedOut: "15000000",
    executableMinOut: "14850000",
    priceImpactBps: 25,
    maxSlippageBps: 100,
    poolReserves: { reserveIn: "1000000000", reserveOut: "1000000000" },
    minimumTransactionAmount: "1000000", // 1 USDC
    approvalRequired: false,
    associationSatisfied: true,
    destinationCompatible: true,
    estimatedSettlementSeconds: 180,
    quotedAt: NOW,
    expiresAt: DEADLINE_FUTURE,
    costs: {
      protocolFeeBaseUnits: "200000",
      protocolFeeAsset: assetId("unichain-mainnet", UNICHAIN_USDC, "USDC", 6),
      networkFeeBaseUnits: "300000",
      networkFeeAsset: assetId("unichain-mainnet", UNICHAIN_USDC, "USDC", 6),
      bridgeFeeBaseUnits: "1000000",
      bridgeFeeAsset: assetId("unichain-mainnet", UNICHAIN_USDC, "USDC", 6),
      totalEstimatedCostUsdc: "1500000", // 1.50 USDC
    },
    feasibility: {
      supported: true,
      available: true,
      authorized: true,
      economically_feasible: true,
      temporally_feasible: true,
      recoverable: true,
      unverified: false,
      unavailable: false,
    },
    primaryStatus: "available",
    blockers: [],
    epistemic: "observed",
  };

  const base = {
    snapshotId: "snap-1",
    revisionHash: "rev-hash-1",
    workspaceId: "ws-1",
    environment: "mainnet",
    objectiveId: "obj-1",
    capturedAt: NOW,
    policyVersion: 1,
    freshness: { overall: "fresh", staleDomains: [] },
    state: {
      snapshotId: "state-1",
      revisionHash: "rev-hash-1",
      workspaceId: "ws-1",
      environment: "mainnet",
      capturedAt: NOW,
      settlementNetwork: "hedera-mainnet",
      settlementAsset: assetId("hedera-mainnet", HEDERA_USDC, "USDC", 6),
      policy: {
        id: "pol-1",
        workspaceId: "ws-1",
        createdAt: NOW,
        version: 1,
        maxPerOperationUsdc: "50000000",
        maxDailySpendUsdc: "100000000",
        maxCapitalExpenditureUsdc: "60000000",
        maxExecutionCostUsdc: "5000000",
        maxIntelligenceBudgetUsdc: "2000000",
        minTreasuryReserveUsdc: "0",
        maxSlippageBps: 100,
        requireHumanApproval: true,
        allowedNetworks: ["hedera-mainnet", "unichain-mainnet"],
        allowedOperations: ["local-swap", "settlement-transfer", "cross-chain-transfer", "uniswap-swap", "evidence-purchase"],
        permissions: {},
        boundAccountId: "0.0.10001",
        createdBy: "user-1",
      },
      ledgers: [hederaUsdcLedger, hederaHbarLedger, unichainUsdcLedger, unichainEthLedger],
      settlementTotals: {
        observedBalance: "50000000",
        availableCapital: "35000000", // 35 USDC unencumbered
        reservedCapital: "15000000",
        committedCapital: "0",
        inFlightIncomingExcluded: "10000000", // in-flight must NOT be counted as available!
        finalizedCapital: "50000000",
        epistemic: "observed",
      },
      obligations: [],
      objectives: [],
      pendingOperationsCount: 0,
      pendingCrossChainCount: 0,
      activeAuthorizationsCount: 0,
      networkAvailability: {
        "hedera-mainnet": { status: "available", detail: "ok" },
        "hedera-testnet": { status: "unavailable", detail: "unused" },
        "unichain-mainnet": { status: "available", detail: "ok" },
        "unichain-sepolia": { status: "unavailable", detail: "unused" },
      },
      inconsistencies: [],
    },
    liquidity: {
      workspaceId: "ws-1",
      environment: "mainnet",
      objectiveId: "obj-1",
      evaluatedAt: NOW,
      targetAsset: assetId("hedera-mainnet", HEDERA_USDC, "USDC", 6),
      requiredAmount: "15000000",
      candidates: [localRoute, crossRoute],
      limitations: [],
    },
    temporal: {
      workspaceId: "ws-1",
      environment: "mainnet",
      objectiveId: "obj-1",
      evaluatedAt: NOW,
      deadline: DEADLINE_FUTURE,
      timeRemainingSeconds: 3600,
      buckets: {
        currentlyAvailable: "35000000",
        confirmedFutureCommitments: "0",
        estimatedIncoming: "10000000",
        conditionalLiquidity: "0",
        uncertainLiquidity: "0",
        unavailableLiquidity: "0",
      },
      currentShortfall: "15000000",
      peakProjectedShortfall: "15000000",
      potentialDeadlineViolation: false,
      timeline: [],
      routeCriticalPaths: [],
      limitations: [],
    },
    evidence: {
      workspaceId: "ws-1",
      environment: "mainnet",
      objectiveId: "obj-1",
      evaluatedAt: NOW,
      records: [],
      validEvidenceIds: [],
      conflictingClaimsDetected: false,
      overlapClusters: [],
      invalidatedDependencyCount: 0,
      evsiInputs: {
        remainingIntelligenceBudgetUsdc: "2000000",
        unresolvedUncertaintyDimensions: ["cross_chain_relayer_delay"],
        eligibleCandidateProviders: [
          {
            providerId: "prov-1",
            ensName: "oracle.axiom.eth",
            serviceCategory: "bridge_telemetry",
            maxPriceUsdc: "250000", // 0.25 USDC
            redundantWithActiveEvidence: false,
          },
        ],
      },
      limitations: [],
    },
    risk: null,
    adaptive: {
      workspaceId: "ws-1",
      environment: "mainnet",
      evaluatedAt: NOW,
      activeCalibrations: [],
      quarantinedObservationCount: 0,
      calibrationVersionMap: {},
      limitations: [],
    },
    dependencies: [],
    limitations: [],
  };

  return { ...base, ...overrides };
}

test("1. Target balance vs incremental funding requirement and validation", () => {
  const snapshot = makeSnapshot();
  const objective = makeObjective();
  const interp = interpretObjectiveDeterministic(objective, snapshot.state);

  assert.equal(interp.valid, true);
  assert.equal(interp.targetBalance, "50000000");
  assert.equal(interp.currentlyAvailable, "35000000");
  assert.equal(interp.alreadyCovered, "35000000");
  assert.equal(interp.incrementalShortfall, "15000000"); // 50 - 35 = 15 USDC!

  // Target already met => incrementalShortfall = "0" and no_action strategy
  const metObj = makeObjective({ targetAmount: "30000000" });
  const metInterp = interpretObjectiveDeterministic(metObj, snapshot.state);
  assert.equal(metInterp.incrementalShortfall, "0");
  assert.equal(metInterp.alreadyCovered, "30000000");
  const metSearch = searchCandidateStrategies({ snapshot, interpretation: metInterp });
  assert.equal(metSearch.paretoSet.length, 1);
  assert.equal(metSearch.paretoSet[0].category, "no_action");
  assert.equal(metSearch.paretoSet[0].operations.length, 0);
  assert.equal(metSearch.paretoSet[0].estimatedCostUsdc, "0");

  // Missing observed balance => currentlyAvailable null, incrementalShortfall null, never coerced to 0
  const missingState = structuredClone(snapshot.state);
  missingState.settlementTotals.observedBalance = null;
  missingState.settlementTotals.availableCapital = null;
  const missingInterp = interpretObjectiveDeterministic(objective, missingState);
  assert.equal(missingInterp.currentlyAvailable, null);
  assert.equal(missingInterp.incrementalShortfall, null);
  const missingSnap = makeSnapshot({ state: missingState });
  const missingSearch = searchCandidateStrategies({ snapshot: missingSnap, interpretation: missingInterp });
  assert.equal(missingSearch.paretoSet.length, 0);
  assert.equal(missingSearch.candidates.length, 0);
  assert.ok(missingSearch.infeasibilityReasons.length > 0);

  // Validation errors: deadline passed, invalid amount, unapproved asset/network
  const invalidObj = makeObjective({
    deadline: DEADLINE_PAST,
    targetAmount: "0",
    assetId: "0.0.999999",
    network: "hedera-testnet",
  });
  const invalidInterp = interpretObjectiveDeterministic(invalidObj, snapshot.state);
  assert.equal(invalidInterp.valid, false);
  assert.ok(invalidInterp.validationErrors.length >= 4);
});

test("2. Reject capabilities when pool/liquidity/association/policy/authority/capital fails despite SDK presence", () => {
  const baseSnap = makeSnapshot();
  const interp = interpretObjectiveDeterministic(makeObjective(), baseSnap.state);

  // Baseline: all qualified
  const baselineCaps = qualifyCapabilities(baseSnap, interp, { hasSigningAuthority: true });
  const localCap = baselineCaps.find((c) => c.capabilityId === "saucerswap-local-swap");
  const bridgeCap = baselineCaps.find((c) => c.capabilityId === "layerzero-usdt0-bridge");
  assert.ok(localCap?.qualified);
  assert.ok(bridgeCap?.qualified);

  // A. Pool missing (only spotReferenceOut, executableExpectedOut null & poolReserves null)
  const noPoolSnap = makeSnapshot();
  noPoolSnap.liquidity.candidates[0].executableExpectedOut = null;
  noPoolSnap.liquidity.candidates[0].poolReserves = null;
  const noPoolCaps = qualifyCapabilities(noPoolSnap, interp, { hasSigningAuthority: true });
  const noPoolLocal = noPoolCaps.find((c) => c.capabilityId === "saucerswap-local-swap");
  assert.equal(noPoolLocal.checks.executableLiquidityReady, false);
  assert.equal(noPoolLocal.qualified, false);

  // B. Liquidity unavailable
  const noLiqSnap = makeSnapshot();
  noLiqSnap.liquidity.candidates[0].feasibility.available = false;
  const noLiqCaps = qualifyCapabilities(noLiqSnap, interp, { hasSigningAuthority: true });
  assert.equal(noLiqCaps.find((c) => c.capabilityId === "saucerswap-local-swap").qualified, false);

  // C. Hedera token association missing
  const noAssocSnap = makeSnapshot();
  noAssocSnap.state.ledgers[0].tokenAssociated = false;
  noAssocSnap.liquidity.candidates[0].associationSatisfied = false;
  const noAssocCaps = qualifyCapabilities(noAssocSnap, interp, { hasSigningAuthority: true });
  const noAssocLocal = noAssocCaps.find((c) => c.capabilityId === "saucerswap-local-swap");
  assert.equal(noAssocLocal.checks.associationsReady, false);
  assert.equal(noAssocLocal.qualified, false);

  // D. Policy forbids cross-chain-transfer
  const noPolicySnap = makeSnapshot();
  noPolicySnap.state.policy.allowedOperations = ["local-swap"];
  const noPolicyCaps = qualifyCapabilities(noPolicySnap, interp, { hasSigningAuthority: true });
  const noPolicyBridge = noPolicyCaps.find((c) => c.capabilityId === "layerzero-usdt0-bridge");
  assert.equal(noPolicyBridge.checks.policyPermitted, false);
  assert.equal(noPolicyBridge.qualified, false);

  // E. Signing authority missing
  const noAuthCaps = qualifyCapabilities(baseSnap, interp, { hasSigningAuthority: false });
  assert.equal(noAuthCaps.find((c) => c.capabilityId === "saucerswap-local-swap").checks.signingAuthorityPresent, false);
  assert.equal(noAuthCaps.find((c) => c.capabilityId === "saucerswap-local-swap").qualified, false);

  // F. Capital insufficient
  const lowCapSnap = makeSnapshot();
  lowCapSnap.state.ledgers[1].availableCapital = "100000000"; // 1 HBAR < 15 HBAR required
  const lowCapCaps = qualifyCapabilities(lowCapSnap, interp, { hasSigningAuthority: true });
  assert.equal(lowCapCaps.find((c) => c.capabilityId === "saucerswap-local-swap").checks.capitalAvailable, false);
  assert.equal(lowCapCaps.find((c) => c.capabilityId === "saucerswap-local-swap").qualified, false);
});

test("3. Action primitives and dynamic synthesis of local, external, mixed, sequential/parallel, partial, prerequisites & evidence DAGs", () => {
  const snap = makeSnapshot();
  const interp = interpretObjectiveDeterministic(makeObjective(), snap.state);
  const caps = qualifyCapabilities(snap, interp, { hasSigningAuthority: true });
  const actions = buildActionPrimitives(snap, interp, caps);

  // Verify core typed action primitives exist with preconditions, transition, bounds, verification
  const kinds = new Set(actions.map((a) => a.kind));
  for (const expectedKind of [
    "inspect_treasury",
    "retrieve_quote",
    "acquire_evidence",
    "associate_token",
    "approve_allowance",
    "execute_local_conversion",
    "execute_external_conversion",
    "transfer_cross_chain",
    "verify_destination_receipt",
    "convert_destination_asset",
    "reconcile_transaction",
  ]) {
    assert.ok(kinds.has(expectedKind), `Missing primitive kind: ${expectedKind}`);
  }

  // A. Mixed split + parallel vs sequential: 20 USDC shortfall, local capped at 12 USDC, external capped at 12 USDC
  const mixedObj = makeObjective({ targetAmount: "55000000" }); // 55 - 35 = 20 USDC shortfall
  const mixedSnap = makeSnapshot();
  mixedSnap.liquidity.candidates[0].executableAmountIn = "1200000000"; // 12 HBAR -> 12 USDC
  mixedSnap.liquidity.candidates[0].executableExpectedOut = "12000000";
  mixedSnap.liquidity.candidates[0].executableMinOut = "11880000";
  mixedSnap.liquidity.candidates[1].executableAmountIn = "12400000";
  mixedSnap.liquidity.candidates[1].executableExpectedOut = "12000000";
  mixedSnap.liquidity.candidates[1].executableMinOut = "11880000";

  const mixedInterp = interpretObjectiveDeterministic(mixedObj, mixedSnap.state);
  const mixedSearch = searchCandidateStrategies({ snapshot: mixedSnap, interpretation: mixedInterp });
  assert.ok(mixedSearch.paretoSet.some((s) => s.fundingMode === "mixed" && s.category === "mixed"));
  const parallelMixed = mixedSearch.candidates.find(
    (s) => s.fundingMode === "mixed" && s.actionGraph.edges.some((e) => e.kind === "parallel_join")
  );
  assert.ok(parallelMixed, "Should synthesize parallel multi-source mixed DAG with parallel_join");
  const seqMixed = mixedSearch.candidates.find(
    (s) => s.fundingMode === "mixed" && !s.actionGraph.edges.some((e) => e.kind === "parallel_join")
  );
  assert.ok(seqMixed, "Should also explore sequential multi-source mixed branch");
  assert.ok(parallelMixed.conservativeDurationSeconds <= seqMixed.conservativeDurationSeconds);

  // B. Sequential same-wallet chunking when maxPerOperationUsdc = 10 USDC < 15 USDC shortfall
  const splitSnap = makeSnapshot();
  splitSnap.state.policy.maxPerOperationUsdc = "10000000"; // 10 USDC per op
  splitSnap.liquidity.candidates = [splitSnap.liquidity.candidates[0]]; // local only (15 USDC capacity)
  const splitSearch = searchCandidateStrategies({ snapshot: splitSnap, interpretation: interp });
  assert.ok(splitSearch.paretoSet.length >= 1);
  assert.equal(splitSearch.paretoSet[0].operations.length, 2, "Should split 15 USDC shortfall into two sequential ops <= 10 USDC");
  assert.equal(splitSearch.paretoSet[0].estimatedSettlement, "15000000");

  // C. Partial funding when full 25 USDC shortfall cannot be met (only 10 USDC liquidity available)
  const partialObj = makeObjective({ targetAmount: "60000000" }); // 60 - 35 = 25 USDC shortfall
  const partialSnap = makeSnapshot();
  partialSnap.liquidity.candidates = [partialSnap.liquidity.candidates[0]];
  partialSnap.liquidity.candidates[0].executableAmountIn = "1000000000";
  partialSnap.liquidity.candidates[0].executableExpectedOut = "10000000";
  partialSnap.liquidity.candidates[0].executableMinOut = "9900000";
  const partialInterp = interpretObjectiveDeterministic(partialObj, partialSnap.state);
  const partialSearch = searchCandidateStrategies({ snapshot: partialSnap, interpretation: partialInterp });
  assert.equal(partialSearch.paretoSet.length, 0);
  assert.ok(partialSearch.candidates.some((c) => c.fundingMode === "partial" && c.feasible === false && c.estimatedSettlement === "10000000"));
  assert.ok(partialSearch.infeasibilityReasons.length > 0);
  assert.ok(partialSearch.minimumFeasibilityChanges.length > 0);

  // D. Token association prerequisite step wired when needed & authorized
  const assocSnap = makeSnapshot();
  assocSnap.state.ledgers[0].tokenAssociated = false;
  assocSnap.liquidity.candidates = [assocSnap.liquidity.candidates[0]];
  assocSnap.liquidity.candidates[0].associationSatisfied = false;
  const assocCaps = qualifyCapabilities(assocSnap, interp, { hasSigningAuthority: true });
  assert.equal(assocCaps.find((c) => c.capabilityId === "saucerswap-local-swap").qualified, false);
  assert.equal(assocCaps.find((c) => c.capabilityId === "hedera-token-associate").qualified, true);
  const assocSearch = searchCandidateStrategies({ snapshot: assocSnap, interpretation: interp, capabilities: assocCaps });
  assert.equal(assocSearch.paretoSet.length, 1);
  assert.ok(assocSearch.paretoSet[0].actionGraph.nodes.some((n) => n.kind === "associate_token"));
  assert.ok(assocSearch.paretoSet[0].prerequisites.some((p) => p.startsWith("associate_token")));

  // E. Conditional x402 evidence acquisition dependency
  const evSearch = searchCandidateStrategies({
    snapshot: snap,
    interpretation: interp,
    evidenceDecisions: [
      {
        gapId: "gap-bridge-delay",
        providerId: "prov-1",
        providerEns: "oracle.axiom.eth",
        estimationMethod: "bayesian_evsi",
        unit: "usdc_base_units",
        expectedLossWithoutInfo: "2000000",
        expectedLossWithInfoBeforeCost: "500000",
        grossEvsi: "1500000",
        evpiUpperBound: "1800000",
        acquisitionCost: "250000",
        delayCost: "0",
        additionalCosts: "0",
        totalExpectedLossWithInfo: "750000",
        netInformationValue: "1250000",
        decision: "acquire_x402",
        reason: "Positive net EVSI",
        overlapClusterKey: null,
      },
    ],
  });
  assert.ok(evSearch.paretoSet.length >= 1);
  const evStrat = evSearch.paretoSet[0];
  assert.deepEqual(evStrat.evidenceDependencies, ["prov-1"]);
  assert.ok(evStrat.actionGraph.nodes.some((n) => n.kind === "acquire_evidence"));
  assert.ok(evStrat.actionGraph.edges.some((e) => e.kind === "conditional"));
  assert.equal(evStrat.estimatedCostUsdc, "350000"); // 100000 swap + 250000 x402 evidence
});

test("4. Changing snapshot liquidity/balances changes generated Pareto strategies dynamically", () => {
  const interp = interpretObjectiveDeterministic(makeObjective(), makeSnapshot().state);

  // Case A: Local is cheaper (0.10 USDC) AND faster (20s) AND lower risk -> dominates external (1.50 USDC, 180s)
  const snapA = makeSnapshot();
  const resA = searchCandidateStrategies({ snapshot: snapA, interpretation: interp });
  assert.equal(resA.paretoSet.length, 1);
  assert.equal(resA.paretoSet[0].fundingMode, "local");

  // Case B: Local HBAR balance drops to 0 -> Pareto dynamically shifts to external cross-chain
  const snapB = makeSnapshot();
  snapB.state.ledgers[1].availableCapital = "0";
  const resB = searchCandidateStrategies({ snapshot: snapB, interpretation: interp });
  assert.equal(resB.paretoSet.length, 1);
  assert.equal(resB.paretoSet[0].fundingMode, "external");
  assert.equal(resB.paretoSet[0].category, "cross_chain");

  // Case C: External is cheaper (0.05 USDC, 180s, tier 3), Local is faster & lower risk (0.80 USDC, 20s, tier 1) -> BOTH Pareto-optimal
  const snapC = makeSnapshot();
  snapC.liquidity.candidates[0].costs.totalEstimatedCostUsdc = "800000";
  snapC.liquidity.candidates[1].costs.totalEstimatedCostUsdc = "50000";
  const resC = searchCandidateStrategies({ snapshot: snapC, interpretation: interp });
  const modesC = new Set(resC.paretoSet.map((p) => p.fundingMode));
  assert.ok(modesC.has("local"));
  assert.ok(modesC.has("external"));
});

test("5. Cycle detection & preventing duplicate capital double-spend across parallel branches", () => {
  // Two routes sharing the SAME Hedera HBAR wallet with only 12 HBAR (12 USDC) against 20 USDC shortfall
  const snap = makeSnapshot();
  snap.state.ledgers[1].availableCapital = "1200000000"; // 12 HBAR total
  const r1 = structuredClone(snap.liquidity.candidates[0]);
  r1.routeId = "route-local-v2";
  r1.executableAmountIn = "1000000000"; // 10 HBAR -> 10 USDC
  r1.executableExpectedOut = "10000000";
  r1.executableMinOut = "9900000";
  const r2 = structuredClone(r1);
  r2.routeId = "route-local-v1";
  r2.protocols = ["saucerswap-v1"];
  snap.liquidity.candidates = [r1, r2]; // both draw from w-hedera-settle::HBAR (12 HBAR available!)

  const obj = makeObjective({ targetAmount: "55000000" }); // 20 USDC shortfall
  const interp = interpretObjectiveDeterministic(obj, snap.state);
  const res = searchCandidateStrategies({ snapshot: snap, interpretation: interp });

  // Neither route nor combination can spend 10 + 10 = 20 HBAR from a 12 HBAR wallet!
  assert.equal(res.paretoSet.length, 0);
  for (const cand of res.candidates) {
    const totalHbarSpent = cand.allocations
      .filter((a) => a.assetId === "HBAR")
      .reduce((acc, a) => acc + BigInt(a.amount), BigInt(0));
    assert.ok(totalHbarSpent <= BigInt("1200000000"), `Double spend detected: ${totalHbarSpent}`);
  }

  // Symmetric multi-source parallel search triggers cycle/permutation deduplication (cyclePreventedCount > 0)
  const symSnap = makeSnapshot();
  const symObj = makeObjective({ targetAmount: "55000000" }); // 20 USDC shortfall
  const symInterp = interpretObjectiveDeterministic(symObj, symSnap.state);
  const symRes = searchCandidateStrategies({ snapshot: symSnap, interpretation: symInterp });
  assert.ok(symRes.searchStats.cyclePreventedCount > 0, "Expected cycle/permutation deduplication count > 0");
});

test("6. Bounded search disclosure (globallyOptimal: false) and infeasibility diagnostics", () => {
  const snap = makeSnapshot();
  const interp = interpretObjectiveDeterministic(makeObjective({ targetAmount: "55000000" }), snap.state);

  // Tight maxStates bound triggers limitReached & optimalWithinSearchBound: false, always globallyOptimal: false
  const bounded = searchCandidateStrategies({ snapshot: snap, interpretation: interp, maxStates: 1 });
  assert.equal(bounded.searchStats.globallyOptimal, false);
  assert.equal(bounded.searchStats.limitReached, true);
  assert.equal(bounded.searchStats.optimalWithinSearchBound, false);

  // Completely impossible scenario (no authority, no liquidity) -> candidates: [], paretoSet: [], explicit reasons & changes
  const impossibleSnap = makeSnapshot({ liquidity: null });
  const impossibleCaps = qualifyCapabilities(impossibleSnap, interp, { hasSigningAuthority: false });
  const impossibleRes = searchCandidateStrategies({
    snapshot: impossibleSnap,
    interpretation: interp,
    capabilities: impossibleCaps,
  });
  assert.equal(impossibleRes.candidates.length, 0);
  assert.equal(impossibleRes.paretoSet.length, 0);
  assert.equal(impossibleRes.searchStats.globallyOptimal, false);
  assert.ok(impossibleRes.infeasibilityReasons.length > 0);
  assert.ok(impossibleRes.minimumFeasibilityChanges.some((m) => m.includes("signing authority") || m.includes("liquidity")));
});

test("7. Allowance approval prerequisites, unauthorized association rejection, and testnet USDT0 rejection", () => {
  // A. Allowance approval prerequisite wired into external cross-chain DAG when approvalRequired=true & allowances={}
  const apprSnap = makeSnapshot();
  apprSnap.liquidity.candidates = [apprSnap.liquidity.candidates[1]]; // external cross-chain only
  apprSnap.liquidity.candidates[0].approvalRequired = true;
  apprSnap.state.ledgers[2].allowances = {}; // empty Unichain USDC allowance
  const interp = interpretObjectiveDeterministic(makeObjective(), apprSnap.state);
  const apprCaps = qualifyCapabilities(apprSnap, interp, { hasSigningAuthority: true });
  assert.equal(apprCaps.find((c) => c.capabilityId === "unichain-uniswap-swap").checks.allowancesReady, false);
  assert.equal(apprCaps.find((c) => c.capabilityId === "erc20-allowance-approve").qualified, true);
  const apprSearch = searchCandidateStrategies({ snapshot: apprSnap, interpretation: interp, capabilities: apprCaps });
  assert.equal(apprSearch.paretoSet.length, 1);
  assert.ok(apprSearch.paretoSet[0].actionGraph.nodes.some((n) => n.kind === "approve_allowance"));
  assert.ok(apprSearch.paretoSet[0].prerequisites.some((p) => p.startsWith("approve_allowance")));

  // B. Missing association + missing signing authority => cannot synthesize associate_token => strictly infeasible
  const unauthAssocSnap = makeSnapshot();
  unauthAssocSnap.state.ledgers[0].tokenAssociated = false;
  unauthAssocSnap.liquidity.candidates[0].associationSatisfied = false;
  unauthAssocSnap.liquidity.candidates[1].associationSatisfied = false;
  const unauthCaps = qualifyCapabilities(unauthAssocSnap, interp, { hasSigningAuthority: false });
  assert.equal(unauthCaps.find((c) => c.capabilityId === "hedera-token-associate").qualified, false);
  const unauthSearch = searchCandidateStrategies({
    snapshot: unauthAssocSnap,
    interpretation: interp,
    capabilities: unauthCaps,
  });
  assert.equal(unauthSearch.paretoSet.length, 0);
  assert.equal(unauthSearch.candidates.length, 0);
  assert.ok(unauthSearch.infeasibilityReasons.length > 0);

  // C. Testnet environment rejects LayerZero USDT0 bridge even if route liquidity object is present
  const testSnap = makeSnapshot();
  const testnetUsdc = HEDERA_NETWORKS.testnet.usdcAsset.identifier;
  testSnap.environment = "testnet";
  testSnap.state.environment = "testnet";
  testSnap.state.settlementNetwork = "hedera-testnet";
  testSnap.state.settlementAsset = assetId("hedera-testnet", testnetUsdc, "USDC", 6);
  testSnap.state.policy.allowedNetworks = ["hedera-testnet", "unichain-sepolia"];
  testSnap.state.networkAvailability["hedera-testnet"] = { status: "available", detail: "ok" };
  testSnap.state.networkAvailability["unichain-sepolia"] = { status: "available", detail: "ok" };
  testSnap.state.ledgers[0].asset = assetId("hedera-testnet", testnetUsdc, "USDC", 6);
  testSnap.state.ledgers[1].asset = assetId("hedera-testnet", "HBAR", "HBAR", 8);
  testSnap.state.ledgers[2].asset = assetId("unichain-sepolia", UNICHAIN_PROTOCOL_CONTRACTS["unichain-sepolia"].usdc, "USDC", 6);
  testSnap.state.ledgers[3].asset = assetId("unichain-sepolia", "ETH", "ETH", 18);
  testSnap.liquidity.candidates = [testSnap.liquidity.candidates[1]];
  const testObj = makeObjective({ network: "hedera-testnet", assetId: testnetUsdc });
  const testInterp = interpretObjectiveDeterministic(testObj, testSnap.state);
  const testCaps = qualifyCapabilities(testSnap, testInterp, { hasSigningAuthority: true });
  const testBridge = testCaps.find((c) => c.capabilityId === "layerzero-usdt0-bridge");
  assert.equal(testBridge.checks.protocolCompatible, false);
  assert.equal(testBridge.qualified, false);
  assert.ok(HEDERA_USDT0.startsWith("0.0."));
});
