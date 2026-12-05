import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  evaluateDebateAndProof,
  runFinancialDebate,
  verifyStrategyIndependently,
} from "@/lib/server/intelligence-proof";
import { createObjective, createWorkspace, ensureUser } from "@/lib/server/store";
import { asApp, testDb } from "./helpers/pglite.mjs";

const NOW_ISO = "2026-12-05T18:00:00.000Z";
const DEADLINE_ISO = "2026-12-05T19:00:00.000Z";
const FUTURE_QUOTE_ISO = "2026-12-05T18:45:00.000Z";
const PAST_ISO = "2026-12-05T17:30:00.000Z";
const HEDERA_USDC = "0.0.429274";
const UNICHAIN_USDC = "0x31d0220469e10c4e71834a79b1f276d740d3768f";

function makeSnapshot(overrides = {}) {
  const base = {
    snapshotId: "snap-1",
    revisionHash: "rev-hash-1",
    workspaceId: "ws-1",
    environment: "testnet",
    objectiveId: "obj-1",
    capturedAt: NOW_ISO,
    policyVersion: 1,
    freshness: { overall: "fresh", staleDomains: [] },
    state: {
      snapshotId: "snap-1",
      revisionHash: "rev-hash-1",
      workspaceId: "ws-1",
      environment: "testnet",
      capturedAt: NOW_ISO,
      settlementNetwork: "hedera-testnet",
      settlementAsset: {
        key: `hedera-testnet::${HEDERA_USDC}`,
        network: "hedera-testnet",
        assetId: HEDERA_USDC,
        symbol: "USDC",
        decimals: 6,
      },
      policy: {
        id: "pol-1",
        workspaceId: "ws-1",
        createdAt: NOW_ISO,
        version: 1,
        maxPerOperationUsdc: "150000000",
        maxDailySpendUsdc: "300000000",
        maxCapitalExpenditureUsdc: "250000000",
        maxExecutionCostUsdc: "5000000",
        maxIntelligenceBudgetUsdc: "5000000",
        minTreasuryReserveUsdc: "20000000",
        maxSlippageBps: 100,
        requireHumanApproval: true,
        allowedNetworks: ["hedera", "unichain"],
        allowedOperations: ["balance-read", "quote-discovery", "local-swap", "settlement-transfer", "cross-chain-transfer", "evidence-purchase"],
        permissions: {
          executionPaused: false,
          allowCrossChainFunding: true,
          allowUniswapSourcing: true,
          allowX402Evidence: true,
          paidEvidencePaused: false,
        },
        boundAccountId: "0.0.1001",
        createdBy: "user-1",
      },
      ledgers: [
        {
          asset: {
            key: `hedera-testnet::${HEDERA_USDC}`,
            network: "hedera-testnet",
            assetId: HEDERA_USDC,
            symbol: "USDC",
            decimals: 6,
          },
          walletId: "wal-hedera-settle",
          walletAddress: "0.0.1001",
          walletRole: "settlement",
          observedTotal: "20000000",
          availableCapital: "20000000",
          reservedCapital: "0",
          committedCapital: "0",
          inFlightCapital: "0",
          finalizedCapital: "20000000",
          tokenAssociated: true,
          allowances: {},
          meta: {
            epistemic: "observed",
            source: "mirror_node",
            observedAt: NOW_ISO,
            freshness: "fresh",
            ageMs: 1000,
            verified: true,
            blockOrConsensusRef: "100",
          },
        },
        {
          asset: {
            key: `hedera-testnet::${HEDERA_USDC}`,
            network: "hedera-testnet",
            assetId: HEDERA_USDC,
            symbol: "USDC",
            decimals: 6,
          },
          walletId: "wal-hedera-fund",
          walletAddress: "0.0.2002",
          walletRole: "funding",
          observedTotal: "150000000",
          availableCapital: "150000000",
          reservedCapital: "0",
          committedCapital: "0",
          inFlightCapital: "0",
          finalizedCapital: "150000000",
          tokenAssociated: true,
          allowances: {},
          meta: {
            epistemic: "observed",
            source: "mirror_node",
            observedAt: NOW_ISO,
            freshness: "fresh",
            ageMs: 1000,
            verified: true,
            blockOrConsensusRef: "100",
          },
        },
        {
          asset: {
            key: `unichain-sepolia::${UNICHAIN_USDC}`,
            network: "unichain-sepolia",
            assetId: UNICHAIN_USDC,
            symbol: "USDC",
            decimals: 6,
          },
          walletId: "wal-uni-fund",
          walletAddress: "0xabc0000000000000000000000000000000000001",
          walletRole: "funding",
          observedTotal: "150000000",
          availableCapital: "150000000",
          reservedCapital: "0",
          committedCapital: "0",
          inFlightCapital: "0",
          finalizedCapital: "150000000",
          tokenAssociated: null,
          allowances: { "0x000000000022d473030f116ddee9f6b43ac78ba3": "200000000" },
          meta: {
            epistemic: "observed",
            source: "rpc",
            observedAt: NOW_ISO,
            freshness: "fresh",
            ageMs: 1000,
            verified: true,
            blockOrConsensusRef: "200",
          },
        },
      ],
      settlementTotals: {
        observedBalance: "20000000",
        availableCapital: "20000000",
        reservedCapital: "0",
        committedCapital: "0",
        inFlightIncomingExcluded: "0",
        finalizedCapital: "20000000",
        epistemic: "observed",
      },
      obligations: [],
      objectives: [],
      pendingOperationsCount: 0,
      pendingCrossChainCount: 0,
      activeAuthorizationsCount: 0,
      networkAvailability: {
        "hedera-testnet": { status: "available", detail: "ok" },
        "hedera-mainnet": { status: "available", detail: "ok" },
        "unichain-sepolia": { status: "available", detail: "ok" },
        "unichain-mainnet": { status: "available", detail: "ok" },
      },
      inconsistencies: [],
    },
    liquidity: {
      workspaceId: "ws-1",
      environment: "testnet",
      objectiveId: "obj-1",
      evaluatedAt: NOW_ISO,
      targetAsset: {
        key: `hedera-testnet::${HEDERA_USDC}`,
        network: "hedera-testnet",
        assetId: HEDERA_USDC,
        symbol: "USDC",
        decimals: 6,
      },
      requiredAmount: "100000000",
      candidates: [],
      limitations: [],
    },
    temporal: {
      workspaceId: "ws-1",
      environment: "testnet",
      objectiveId: "obj-1",
      evaluatedAt: NOW_ISO,
      deadline: DEADLINE_ISO,
      timeRemainingSeconds: 3600,
      buckets: {
        currentlyAvailable: "20000000",
        confirmedFutureCommitments: "0",
        estimatedIncoming: "0",
        conditionalLiquidity: "0",
        uncertainLiquidity: "0",
        unavailableLiquidity: "0",
      },
      currentShortfall: "100000000",
      peakProjectedShortfall: "100000000",
      potentialDeadlineViolation: false,
      timeline: [],
      routeCriticalPaths: [],
      limitations: [],
    },
    evidence: {
      workspaceId: "ws-1",
      environment: "testnet",
      objectiveId: "obj-1",
      evaluatedAt: NOW_ISO,
      records: [
        {
          evidenceId: "ev-valid",
          providerId: "prov-1",
          providerEns: "oracle.axiom.eth",
          authenticityVerified: true,
          eligibleForNewDecisions: true,
          validityAtAcquisition: "valid",
          currentStatus: "valid",
          checks: {
            signature_validity: true,
            approved_provider: true,
            asset_network_match: true,
            timestamp_consistency: true,
            freshness: true,
            completeness: true,
            contextual_relevance: true,
            no_conflicting_claims: true,
            not_duplicate: true,
            provider_not_revoked: true,
          },
          signalType: "liquidity_depth",
          applicableNetworks: ["hedera-testnet"],
          applicableAssets: [HEDERA_USDC],
          acquiredAt: NOW_ISO,
          observedAt: NOW_ISO,
          expiresAt: FUTURE_QUOTE_ISO,
          costUsdc: "100000",
          contentHash: "0xabc",
          historicalReliability: { verifiedSampleSize: 0, accurateCount: 0, wilson95: null, status: "insufficient_data" },
          sanitizedClaims: {},
          rejectionReasons: [],
        },
      ],
      validEvidenceIds: ["ev-valid"],
      conflictingClaimsDetected: false,
      overlapClusters: [],
      invalidatedDependencyCount: 0,
      evsiInputs: {
        remainingIntelligenceBudgetUsdc: "5000000",
        unresolvedUncertaintyDimensions: [],
        eligibleCandidateProviders: [],
      },
      limitations: [],
    },
    risk: {
      workspaceId: "ws-1",
      environment: "testnet",
      objectiveId: "obj-1",
      evaluatedAt: NOW_ISO,
      routeAssessments: [],
      sharedDependencies: [],
      insufficientHistoryFallbackActive: false,
      limitations: [],
    },
    adaptive: {
      workspaceId: "ws-1",
      environment: "testnet",
      evaluatedAt: NOW_ISO,
      activeCalibrations: [],
      quarantinedObservationCount: 0,
      calibrationVersionMap: {},
      limitations: [],
    },
    dependencies: [],
    limitations: [],
  };
  return {
    ...base,
    ...overrides,
    state: {
      ...base.state,
      ...(overrides.state ?? {}),
      policy: { ...base.state.policy, ...(overrides.state?.policy ?? {}) },
      settlementTotals: { ...base.state.settlementTotals, ...(overrides.state?.settlementTotals ?? {}) },
    },
    evidence: { ...base.evidence, ...(overrides.evidence ?? {}) },
    temporal: { ...base.temporal, ...(overrides.temporal ?? {}) },
    risk: { ...base.risk, ...(overrides.risk ?? {}) },
  };
}

function makeInterpretation(overrides = {}) {
  return {
    objectiveId: "obj-1",
    objectiveRevision: "obj-rev-1",
    name: "Top up Hedera settlement",
    description: "Ensure 120 USDC on Hedera settlement account",
    network: "hedera-testnet",
    destinationAccountId: "0.0.1001",
    assetId: HEDERA_USDC,
    targetBalance: "120000000",
    currentlyAvailable: "20000000",
    alreadyCovered: "20000000",
    incrementalShortfall: "100000000",
    deadline: DEADLINE_ISO,
    maxExecutionCostUsdc: "5000000",
    maxIntelligenceBudgetUsdc: "5000000",
    maxCapitalExpenditureUsdc: "250000000",
    minTreasuryReserveUsdc: "20000000",
    maxSlippageBps: 100,
    allowedFundingSources: ["hedera_local", "unichain"],
    allowedFundingNetworks: ["hedera", "unichain"],
    allowedFundingAssets: ["USDC"],
    priority: "balanced",
    ambiguities: [],
    extractedConstraints: {},
    interpretationMode: "deterministic",
    modelId: null,
    summary: "Cover 100 USDC shortfall before deadline",
    valid: true,
    validationErrors: [],
    ...overrides,
  };
}

function makeLocalStrategy(overrides = {}) {
  return {
    strategyId: "strat-local",
    strategyRevision: "srev-1",
    label: "Hedera Local Treasury Transfer",
    category: "hedera_local",
    fundingMode: "local",
    allocations: [
      { network: "hedera-testnet", assetId: HEDERA_USDC, amount: "101000000", role: "funding" },
    ],
    operations: [
      { kind: "settlement-transfer", network: "hedera-testnet", assetId: HEDERA_USDC, amount: "101000000" },
    ],
    actionGraph: {
      nodes: [
        {
          actionId: "act-settle-1",
          kind: "execute_local_conversion",
          capabilityId: "hedera-settlement-transfer",
          network: "hedera-testnet",
          protocol: "hedera-hts",
          assetId: HEDERA_USDC,
          outputAssetId: HEDERA_USDC,
          preconditions: [],
          inputs: { amount: "101000000", assetId: HEDERA_USDC, walletId: "wal-hedera-fund" },
          outputs: { expectedAmount: "100000000", minAmount: "99500000", assetId: HEDERA_USDC },
          stateTransition: "transfer 100 USDC to settlement",
          requiredCapitalBaseUnits: "101000000",
          estimatedCostUsdc: "1000000",
          expectedDurationSeconds: 15,
          conservativeDurationSeconds: 30,
          failureConditions: [],
          dependsOn: [],
          authorizationRequired: true,
          approvedOperationKind: "settlement-transfer",
          settlementVerification: "mirror_node_balance",
          expiresAt: FUTURE_QUOTE_ISO,
        },
      ],
      edges: [],
      criticalPathIds: ["act-settle-1"],
    },
    incrementalFundingRequired: "101000000",
    estimatedSettlement: "100000000",
    estimatedCostUsdc: "1000000",
    expectedDurationSeconds: 15,
    conservativeDurationSeconds: 30,
    evidenceDependencies: ["ev-valid"],
    prerequisites: [],
    paretoOptimal: true,
    dominatedBy: null,
    tradeoffSummary: "Low-cost local Hedera transfer",
    feasible: true,
    prunedReason: null,
    ...overrides,
  };
}

function makeCrossChainStrategy(overrides = {}) {
  return {
    strategyId: "strat-cross",
    strategyRevision: "srev-cross-1",
    label: "Unichain -> Hedera Cross-Chain Bridge",
    category: "cross_chain",
    fundingMode: "external",
    allocations: [
      { network: "unichain-sepolia", assetId: UNICHAIN_USDC, amount: "102000000", role: "funding" },
    ],
    operations: [
      { kind: "uniswap-swap", network: "unichain-sepolia", assetId: UNICHAIN_USDC, amount: "102000000" },
      { kind: "cross-chain-transfer", network: "unichain-sepolia", assetId: UNICHAIN_USDC, amount: "101500000" },
    ],
    actionGraph: {
      nodes: [
        {
          actionId: "act-uni-swap",
          kind: "execute_external_conversion",
          capabilityId: "uniswap-v3",
          network: "unichain-sepolia",
          protocol: "uniswap-v3",
          assetId: UNICHAIN_USDC,
          outputAssetId: UNICHAIN_USDC,
          preconditions: [],
          inputs: { amount: "102000000", assetId: UNICHAIN_USDC, walletId: "wal-uni-fund" },
          outputs: { expectedAmount: "101500000", minAmount: "101000000", assetId: UNICHAIN_USDC },
          stateTransition: "uniswap swap",
          requiredCapitalBaseUnits: "102000000",
          estimatedCostUsdc: "500000",
          expectedDurationSeconds: 20,
          conservativeDurationSeconds: 60,
          failureConditions: [],
          dependsOn: [],
          authorizationRequired: true,
          approvedOperationKind: "uniswap-swap",
          settlementVerification: "rpc_receipt",
          expiresAt: FUTURE_QUOTE_ISO,
        },
        {
          actionId: "act-bridge",
          kind: "transfer_cross_chain",
          capabilityId: "usdt0-oft-v2",
          network: "unichain-sepolia",
          protocol: "usdt0-oft-v2",
          assetId: UNICHAIN_USDC,
          outputAssetId: HEDERA_USDC,
          preconditions: [],
          inputs: { amount: "101500000", assetId: UNICHAIN_USDC, walletId: "wal-uni-fund" },
          outputs: { expectedAmount: "100000000", minAmount: "99500000", assetId: HEDERA_USDC },
          stateTransition: "bridge to hedera",
          requiredCapitalBaseUnits: "101500000",
          estimatedCostUsdc: "1500000",
          expectedDurationSeconds: 180,
          conservativeDurationSeconds: 420,
          failureConditions: [],
          dependsOn: ["act-uni-swap"],
          authorizationRequired: true,
          approvedOperationKind: "cross-chain-transfer",
          settlementVerification: "mirror_node_balance",
          expiresAt: FUTURE_QUOTE_ISO,
        },
      ],
      edges: [{ from: "act-uni-swap", to: "act-bridge", kind: "sequential" }],
      criticalPathIds: ["act-uni-swap", "act-bridge"],
    },
    incrementalFundingRequired: "102000000",
    estimatedSettlement: "100000000",
    estimatedCostUsdc: "2000000",
    expectedDurationSeconds: 200,
    conservativeDurationSeconds: 480,
    evidenceDependencies: ["ev-valid"],
    prerequisites: [],
    paretoOptimal: true,
    dominatedBy: null,
    tradeoffSummary: "Cross-chain sourcing via Unichain",
    feasible: true,
    prunedReason: null,
    ...overrides,
  };
}

describe("Phase 07.04 Financial Debate and Independent Proof Engine", () => {
  it("accepts a valid compliant strategy and independently recalculates exact totals", () => {
    const snapshot = makeSnapshot();
    const interpretation = makeInterpretation();
    const strategy = makeLocalStrategy();

    const res = verifyStrategyIndependently({
      strategy,
      snapshot,
      interpretation,
      nowIso: NOW_ISO,
    });

    assert.equal(res.executionEligible, true);
    assert.deepEqual(res.failedConstraints, []);
    assert.equal(res.recalculatedTotals.requiredCapitalUsdc, "101000000");
    assert.equal(res.recalculatedTotals.estimatedSettlement, "100000000");
    assert.equal(res.recalculatedTotals.estimatedCostUsdc, "1000000");
    assert.equal(res.recalculatedTotals.shortfallCoveredUsdc, "100000000");
    assert.equal(res.recalculatedTotals.worstCaseDurationSeconds, 30);
    assert.equal(res.recalculatedTotals.worstCaseLossUsdc, null);
  });

  it("rejects strategy where planner claims compliance while raw actionGraph/operations/allocations violate cost, per-op limit, or capital conservation", () => {
    const snapshot = makeSnapshot();
    const interpretation = makeInterpretation();

    // Case 1: Planner claims estimatedCostUsdc = 1 USDC while raw actionGraph costs sum to 15 USDC (> 5 USDC maxExecutionCostUsdc)
    const sneakyCostStrategy = makeLocalStrategy({
      estimatedCostUsdc: "1000000",
      actionGraph: {
        ...makeLocalStrategy().actionGraph,
        nodes: [
          {
            ...makeLocalStrategy().actionGraph.nodes[0],
            estimatedCostUsdc: "15000000",
          },
        ],
      },
    });
    const costRes = verifyStrategyIndependently({
      strategy: sneakyCostStrategy,
      snapshot,
      interpretation,
      nowIso: NOW_ISO,
    });
    assert.equal(costRes.executionEligible, false);
    assert.equal(costRes.recalculatedTotals.estimatedCostUsdc, "15000000");
    assert.ok(costRes.failedConstraints.some((c) => c.startsWith("max_execution_cost")));

    // Case 2: Planner claims compliance while raw operation exceeds maxPerOperationUsdc (policy limit 90 USDC, op spends 101 USDC)
    const tightPerOpSnap = makeSnapshot({
      state: { policy: { maxPerOperationUsdc: "90000000" } },
    });
    const perOpRes = verifyStrategyIndependently({
      strategy: makeLocalStrategy(),
      snapshot: tightPerOpSnap,
      interpretation,
      nowIso: NOW_ISO,
    });
    assert.equal(perOpRes.executionEligible, false);
    assert.ok(perOpRes.failedConstraints.some((c) => c.startsWith("max_per_operation_limit")));

    // Case 3: Capital conservation violation — raw allocations (160 USDC) exceed verified available (150 USDC)
    const overAllocStrategy = makeLocalStrategy({
      incrementalFundingRequired: "100000000",
      allocations: [
        { network: "hedera-testnet", assetId: HEDERA_USDC, amount: "160000000", role: "funding" },
      ],
    });
    const capRes = verifyStrategyIndependently({
      strategy: overAllocStrategy,
      snapshot,
      interpretation,
      nowIso: NOW_ISO,
    });
    assert.equal(capRes.executionEligible, false);
    assert.ok(capRes.failedConstraints.some((c) => c.startsWith("capital_conservation")));

    // Case 4: Planner inflates estimatedSettlement (100 USDC) while raw node only outputs 40 USDC (< 100 USDC shortfall)
    const inflatedSettlementStrategy = makeLocalStrategy({
      estimatedSettlement: "100000000",
      actionGraph: {
        ...makeLocalStrategy().actionGraph,
        nodes: [
          {
            ...makeLocalStrategy().actionGraph.nodes[0],
            outputs: { expectedAmount: "40000000", minAmount: "39800000", assetId: HEDERA_USDC },
          },
        ],
      },
    });
    const settleRes = verifyStrategyIndependently({
      strategy: inflatedSettlementStrategy,
      snapshot,
      interpretation,
      nowIso: NOW_ISO,
    });
    assert.equal(settleRes.executionEligible, false);
    assert.equal(settleRes.recalculatedTotals.estimatedSettlement, "40000000");
    assert.ok(settleRes.failedConstraints.some((c) => c.startsWith("shortfall_covered")));
  });

  it("rejects executionPaused, expired quotes, revoked/expired evidence, cyclic actionGraph, deadline breaches, and disallowed operations", () => {
    const baseSnapshot = makeSnapshot();
    const baseInterp = makeInterpretation();
    const baseStrat = makeLocalStrategy();

    // 1. executionPaused: true
    const pausedRes = verifyStrategyIndependently({
      strategy: baseStrat,
      snapshot: makeSnapshot({
        state: { policy: { permissions: { ...baseSnapshot.state.policy.permissions, executionPaused: true } } },
      }),
      interpretation: baseInterp,
      nowIso: NOW_ISO,
    });
    assert.equal(pausedRes.executionEligible, false);
    assert.ok(pausedRes.failedConstraints.some((c) => c.startsWith("execution_not_paused")));

    // 2. Expired quote
    const expiredQuoteStrat = makeLocalStrategy({
      actionGraph: {
        ...baseStrat.actionGraph,
        nodes: [{ ...baseStrat.actionGraph.nodes[0], expiresAt: PAST_ISO }],
      },
    });
    const quoteRes = verifyStrategyIndependently({
      strategy: expiredQuoteStrat,
      snapshot: baseSnapshot,
      interpretation: baseInterp,
      nowIso: NOW_ISO,
    });
    assert.equal(quoteRes.executionEligible, false);
    assert.ok(quoteRes.failedConstraints.some((c) => c.startsWith("quotes_not_expired")));

    // 3. Revoked & expired evidence dependencies
    const revokedSnap = makeSnapshot({
      evidence: {
        records: [
          {
            ...baseSnapshot.evidence.records[0],
            evidenceId: "ev-revoked",
            currentStatus: "provider_revoked",
            eligibleForNewDecisions: false,
            checks: { ...baseSnapshot.evidence.records[0].checks, provider_not_revoked: false },
          },
          {
            ...baseSnapshot.evidence.records[0],
            evidenceId: "ev-expired",
            expiresAt: PAST_ISO,
          },
        ],
      },
    });
    const evRes = verifyStrategyIndependently({
      strategy: makeLocalStrategy({ evidenceDependencies: ["ev-revoked", "ev-expired"] }),
      snapshot: revokedSnap,
      interpretation: baseInterp,
      nowIso: NOW_ISO,
    });
    assert.equal(evRes.executionEligible, false);
    assert.ok(evRes.failedConstraints.some((c) => c.startsWith("evidence_dependencies_valid")));

    // 4. Cyclic actionGraph
    const nodeA = { ...baseStrat.actionGraph.nodes[0], actionId: "a1", dependsOn: ["a2"] };
    const nodeB = { ...baseStrat.actionGraph.nodes[0], actionId: "a2", dependsOn: ["a1"] };
    const cyclicStrat = makeLocalStrategy({
      actionGraph: {
        nodes: [nodeA, nodeB],
        edges: [{ from: "a1", to: "a2", kind: "sequential" }, { from: "a2", to: "a1", kind: "sequential" }],
        criticalPathIds: ["a1", "a2"],
      },
    });
    const cycleRes = verifyStrategyIndependently({
      strategy: cyclicStrat,
      snapshot: baseSnapshot,
      interpretation: baseInterp,
      nowIso: NOW_ISO,
    });
    assert.equal(cycleRes.executionEligible, false);
    assert.ok(cycleRes.failedConstraints.some((c) => c.startsWith("action_graph_valid_dag")));

    // 5. Deadline breach
    const tightDeadlineInterp = makeInterpretation({
      deadline: "2026-12-05T18:00:15.000Z", // 15s left while conservative duration is 30s
    });
    const deadlineRes = verifyStrategyIndependently({
      strategy: baseStrat,
      snapshot: baseSnapshot,
      interpretation: tightDeadlineInterp,
      nowIso: NOW_ISO,
    });
    assert.equal(deadlineRes.executionEligible, false);
    assert.ok(deadlineRes.failedConstraints.some((c) => c.startsWith("deadline_feasible")));

    // 6. Disallowed uniswap-swap when allowUniswapSourcing is false
    const noUniSnap = makeSnapshot({
      state: { policy: { permissions: { ...baseSnapshot.state.policy.permissions, allowUniswapSourcing: false } } },
    });
    const uniRes = verifyStrategyIndependently({
      strategy: makeCrossChainStrategy(),
      snapshot: noUniSnap,
      interpretation: baseInterp,
      nowIso: NOW_ISO,
    });
    assert.equal(uniRes.executionEligible, false);
    assert.ok(uniRes.failedConstraints.some((c) => c.startsWith("supported_operations_and_policy")));
  });

  it("adversarial challenger catches underestimated cost, correlated dependency, and missing prerequisite and proposes verified alternative", async () => {
    const crossStrat = makeCrossChainStrategy({
      prerequisites: ["unichain_allowance_missing"],
    });
    const localStrat = makeLocalStrategy();

    const snapshot = makeSnapshot({
      state: {
        ledgers: [
          ...makeSnapshot().state.ledgers.slice(0, 2),
          {
            ...makeSnapshot().state.ledgers[2],
            allowances: {}, // Missing Unichain allowance!
          },
        ],
      },
      liquidity: {
        workspaceId: "ws-1",
        environment: "testnet",
        objectiveId: "obj-1",
        evaluatedAt: NOW_ISO,
        targetAsset: {
          key: `hedera-testnet::${HEDERA_USDC}`,
          network: "hedera-testnet",
          assetId: HEDERA_USDC,
          symbol: "USDC",
          decimals: 6,
        },
        requiredAmount: "100000000",
        candidates: [
          {
            routeId: "strat-cross",
            category: "cross_chain",
            protocols: ["uniswap-v3", "usdt0-oft-v2"],
            operations: ["uniswap-swap", "cross-chain-transfer"],
            sourceAsset: {
              key: `unichain-sepolia::${UNICHAIN_USDC}`,
              network: "unichain-sepolia",
              assetId: UNICHAIN_USDC,
              symbol: "USDC",
              decimals: 6,
            },
            destinationAsset: {
              key: `hedera-testnet::${HEDERA_USDC}`,
              network: "hedera-testnet",
              assetId: HEDERA_USDC,
              symbol: "USDC",
              decimals: 6,
            },
            mode: "exact_input",
            requestedAmount: "102000000",
            spotReferenceOut: "100000000",
            executableAmountIn: "102000000",
            executableExpectedOut: "100000000",
            executableMinOut: "99500000",
            priceImpactBps: 25,
            maxSlippageBps: 100,
            poolReserves: null,
            minimumTransactionAmount: "1000000",
            approvalRequired: true,
            associationSatisfied: true,
            destinationCompatible: true,
            estimatedSettlementSeconds: 480,
            quotedAt: NOW_ISO,
            expiresAt: FUTURE_QUOTE_ISO,
            costs: {
              protocolFeeBaseUnits: "500000",
              protocolFeeAsset: { key: `unichain-sepolia::${UNICHAIN_USDC}`, network: "unichain-sepolia", assetId: UNICHAIN_USDC, symbol: "USDC", decimals: 6 },
              networkFeeBaseUnits: "500000",
              networkFeeAsset: { key: `unichain-sepolia::${UNICHAIN_USDC}`, network: "unichain-sepolia", assetId: UNICHAIN_USDC, symbol: "USDC", decimals: 6 },
              bridgeFeeBaseUnits: "1000000",
              bridgeFeeAsset: { key: `unichain-sepolia::${UNICHAIN_USDC}`, network: "unichain-sepolia", assetId: UNICHAIN_USDC, symbol: "USDC", decimals: 6 },
              totalEstimatedCostUsdc: "2000000",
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
            primaryStatus: "supported",
            blockers: [],
            epistemic: "estimated",
          },
        ],
        limitations: [],
      },
      risk: {
        workspaceId: "ws-1",
        environment: "testnet",
        objectiveId: "obj-1",
        evaluatedAt: NOW_ISO,
        routeAssessments: [],
        sharedDependencies: [
          {
            dependencyType: "bridge",
            identifier: "usdt0-oft-v2",
            affectedRouteIds: ["strat-cross", "route-cross-alt"],
            correlationNote: "Single OFT bridge corridor shared across cross-chain routes",
          },
        ],
        insufficientHistoryFallbackActive: true,
        limitations: [],
      },
    });

    const interpretation = makeInterpretation({
      interpretationMode: "llm_verified",
      modelId: "claude-sonnet-4-test",
    });

    const simulations = [
      {
        strategyId: "strat-cross",
        worldRevisionHash: snapshot.revisionHash,
        scenarios: [
          {
            scenarioId: "increased_fees",
            description: "Bridge gas spike",
            conservativeCostUsdc: "12000000",
            conservativeSettlementOut: "96000000",
            conservativeDurationSeconds: 700,
            feasibleUnderScenario: false,
            shortfallUnderScenario: "4000000",
            violatesDeadline: false,
            assumptions: ["conservative_fallback"],
          },
        ],
        worstCaseLossUsdc: "12000000",
        worstCaseShortfallUsdc: "4000000",
        robustFeasible: false,
        empiricalMode: "conservative_scenario_fallback",
        reverseStressBoundaries: [],
        failureBoundaries: ["increased_fees"],
        assumptions: [],
        limitations: [],
      },
      {
        strategyId: "strat-local",
        worldRevisionHash: snapshot.revisionHash,
        scenarios: [
          {
            scenarioId: "increased_fees",
            description: "Minor HTS fee fluctuation",
            conservativeCostUsdc: "1500000",
            conservativeSettlementOut: "100000000",
            conservativeDurationSeconds: 45,
            feasibleUnderScenario: true,
            shortfallUnderScenario: "0",
            violatesDeadline: false,
            assumptions: [],
          },
        ],
        worstCaseLossUsdc: "1500000",
        worstCaseShortfallUsdc: "0",
        robustFeasible: true,
        empiricalMode: "empirical",
        reverseStressBoundaries: [],
        failureBoundaries: [],
        assumptions: [],
        limitations: [],
      },
    ];

    const searchResult = {
      objectiveId: "obj-1",
      worldRevisionHash: snapshot.revisionHash,
      policyVersion: 1,
      incrementalShortfall: "100000000",
      candidates: [crossStrat, localStrat],
      paretoSet: [crossStrat, localStrat],
      prunedAlternatives: [],
      infeasibilityReasons: [],
      minimumFeasibilityChanges: [],
      searchStats: {
        expandedStates: 4,
        maxStates: 25,
        prunedCount: 0,
        cyclePreventedCount: 0,
        optimalWithinSearchBound: true,
        globallyOptimal: false,
        limitReached: false,
      },
    };

    const debate = await runFinancialDebate({
      snapshot,
      interpretation,
      searchResult,
      simulations,
      useLlmChallenger: true,
      llmChallengeFn: async (_payload, targetId) => ({
        usedLlm: true,
        modelId: "claude-sonnet-4-test",
        findings: [
          {
            findingId: "llm-1",
            targetStrategyId: targetId,
            category: "correlated_risk",
            severity: "warning",
            description: "Bridge liquidity depends on single LayerZero corridor.",
            source: "llm_challenger",
            evidenceRef: null,
          },
        ],
      }),
    });

    assert.equal(debate.leadingStrategyId, "strat-cross");
    assert.equal(debate.sameModelDisclosed, true);
    assert.equal(debate.modelId, "claude-sonnet-4-test");
    assert.equal(debate.debateRounds, 2);
    assert.ok(debate.findings.some((f) => f.category === "cost_underestimated" && f.severity === "blocking"));
    assert.ok(debate.findings.some((f) => f.category === "correlated_risk"));
    assert.ok(debate.findings.some((f) => f.category === "prerequisite_missing" && f.severity === "blocking"));
    assert.ok(debate.findings.some((f) => f.category === "assumption_unsupported"));
    assert.ok(debate.findings.some((f) => f.category === "alternative_proposed"));
    assert.equal(debate.challengerAlternativeStrategy?.strategyId, "strat-local");

    // Verify both through independent proof engine
    const primaryProof = verifyStrategyIndependently({
      strategy: crossStrat,
      snapshot,
      interpretation,
      simulation: simulations[0],
      nowIso: NOW_ISO,
    });
    const altProof = verifyStrategyIndependently({
      strategy: debate.challengerAlternativeStrategy,
      snapshot,
      interpretation,
      simulation: simulations[1],
      nowIso: NOW_ISO,
    });
    assert.equal(primaryProof.executionEligible, false);
    assert.equal(altProof.executionEligible, true);
  });

  it("persists independent_verification audit record in pglite with hcsTopicId: null and never fabricates HCS anchors", async () => {
    const { db } = await testDb();
    const userId = await ensureUser(db, "test-user-0704");
    const ws = await createWorkspace(db, userId, {
      name: "Proof Audit Treasury",
      environment: "testnet",
      settlementAccountId: "0.0.1001",
      settlementAsset: "USDC",
      displayCurrency: "USD",
      policy: {
        maxPerOperationUsdc: 150,
        maxDailySpendUsdc: 300,
        maxCapitalExpenditureUsdc: 250,
        maxExecutionCostUsdc: 5,
        maxIntelligenceBudgetUsdc: 5,
        maxSlippageBps: 100,
        minTreasuryReserveUsdc: 20,
        requireHumanApproval: true,
        allowedExecutionNetworks: ["hedera", "unichain"],
        allowedOperations: ["balance-read", "quote-discovery", "local-swap", "settlement-transfer", "cross-chain-transfer", "evidence-purchase"],
        allowCrossChainFunding: true,
        allowUniswapSourcing: true,
        allowX402Evidence: true,
        boundAccountId: "0.0.1001",
      },
    });

    const futureDeadline = new Date(Date.now() + 3600_000).toISOString();
    const objective = await createObjective(db, userId, ws.id, {
      name: "Maintain 120 USDC settlement",
      description: "Fund Hedera settlement account safely",
      destinationAccountId: "0.0.1001",
      asset: "USDC",
      targetAmount: "120000000",
      deadline: futureDeadline,
      constraints: {
        maxExecutionCostUsdc: 5,
        maxIntelligenceBudgetUsdc: 5,
        maxCapitalExpenditureUsdc: 250,
        maxSlippageBps: 100,
        minTreasuryReserveUsdc: 20,
        allowCrossChainFunding: true,
        requireHumanApproval: true,
        allowedFundingSources: ["hedera_local", "unichain"],
        allowedFundingNetworks: ["hedera", "unichain"],
        allowedFundingAssets: ["USDC"],
        executionRestrictions: "",
      },
    });

    const snapshot = makeSnapshot({
      workspaceId: ws.id,
      objectiveId: objective.id,
      temporal: { deadline: futureDeadline },
    });
    const interpretation = makeInterpretation({
      objectiveId: objective.id,
      deadline: futureDeadline,
    });
    const crossStrat = makeCrossChainStrategy();
    const localStrat = makeLocalStrategy();
    const simulations = [
      {
        strategyId: "strat-cross",
        worldRevisionHash: snapshot.revisionHash,
        scenarios: [],
        worstCaseLossUsdc: "15000000",
        worstCaseShortfallUsdc: "0",
        robustFeasible: false,
        empiricalMode: "conservative_scenario_fallback",
        reverseStressBoundaries: [],
        failureBoundaries: ["max_loss"],
        assumptions: [],
        limitations: [],
      },
      {
        strategyId: "strat-local",
        worldRevisionHash: snapshot.revisionHash,
        scenarios: [],
        worstCaseLossUsdc: "1000000",
        worstCaseShortfallUsdc: "0",
        robustFeasible: true,
        empiricalMode: "empirical",
        reverseStressBoundaries: [],
        failureBoundaries: [],
        assumptions: [],
        limitations: [],
      },
    ];
    const searchResult = {
      objectiveId: objective.id,
      worldRevisionHash: snapshot.revisionHash,
      policyVersion: 1,
      incrementalShortfall: "100000000",
      candidates: [crossStrat, localStrat],
      paretoSet: [crossStrat],
      prunedAlternatives: [],
      infeasibilityReasons: [],
      minimumFeasibilityChanges: [],
      searchStats: {
        expandedStates: 2,
        maxStates: 25,
        prunedCount: 0,
        cyclePreventedCount: 0,
        optimalWithinSearchBound: true,
        globallyOptimal: false,
        limitReached: false,
      },
    };

    const result = await evaluateDebateAndProof(db, userId, {
      workspaceId: ws.id,
      objective,
      snapshot,
      interpretation,
      searchResult,
      simulations,
      persistAudit: true,
      useLlmChallenger: false,
      nowIso: NOW_ISO,
    });

    assert.equal(result.leadingStrategyId, "strat-cross");
    assert.equal(result.primaryVerification?.executionEligible, false);
    assert.equal(result.challengerAlternativeStrategy?.strategyId, "strat-local");
    assert.equal(result.alternativeVerification?.executionEligible, true);
    assert.ok(result.auditRecordId);

    const rows = await asApp(
      db,
      userId,
      "select id, record_type, objective_id, previous_hash, record_hash, hcs_topic_id, hcs_sequence_number, hcs_consensus_timestamp, anchored_at, payload from audit_records where id = $1",
      [result.auditRecordId]
    );
    assert.equal(rows.length, 1);
    const row = rows[0];
    assert.equal(row.record_type, "independent_verification");
    assert.equal(row.objective_id, objective.id);
    assert.match(row.record_hash, /^[0-9a-f]{64}$/);
    assert.equal(row.hcs_topic_id, null);
    assert.equal(row.hcs_sequence_number, null);
    assert.equal(row.hcs_consensus_timestamp, null);
    assert.equal(row.anchored_at, null);
    assert.equal(row.payload.leadingStrategyId, "strat-cross");
    assert.equal(row.payload.challengerAlternativeStrategyId, "strat-local");
    assert.equal(row.payload.alternativeVerification.executionEligible, true);
  });

  it("handles no_action, partial funding disclosure, minTreasuryReserveUsdc, maxSlippageBps, duplicate capital, cross-chain pass, and LLM model disclosure/fallback", async () => {
    const snapshot = makeSnapshot();

    // 1. no_action when shortfall is zero
    const zeroShortfallInterp = makeInterpretation({
      targetBalance: "20000000",
      incrementalShortfall: "0",
    });
    const noActionRes = verifyStrategyIndependently({
      strategy: makeLocalStrategy({
        strategyId: "strat-noop",
        category: "no_action",
        fundingMode: "none",
        allocations: [],
        operations: [],
        actionGraph: { nodes: [], edges: [], criticalPathIds: [] },
        incrementalFundingRequired: "0",
        estimatedSettlement: "0",
        estimatedCostUsdc: "0",
        expectedDurationSeconds: 0,
        conservativeDurationSeconds: 0,
        evidenceDependencies: [],
      }),
      snapshot,
      interpretation: zeroShortfallInterp,
      nowIso: NOW_ISO,
    });
    assert.equal(noActionRes.executionEligible, true);
    assert.equal(noActionRes.recalculatedTotals.shortfallCoveredUsdc, "0");

    // 2. partial funding mode discloses partial settlement cleanly
    const partialRes = verifyStrategyIndependently({
      strategy: makeLocalStrategy({
        strategyId: "strat-partial",
        fundingMode: "partial",
        allocations: [{ network: "hedera-testnet", assetId: HEDERA_USDC, amount: "60000000", role: "funding" }],
        operations: [{ kind: "settlement-transfer", network: "hedera-testnet", assetId: HEDERA_USDC, amount: "60000000" }],
        actionGraph: {
          nodes: [
            {
              ...makeLocalStrategy().actionGraph.nodes[0],
              inputs: { amount: "60000000", assetId: HEDERA_USDC, walletId: "wal-hedera-fund" },
              outputs: { expectedAmount: "59000000", minAmount: "58800000", assetId: HEDERA_USDC },
              requiredCapitalBaseUnits: "60000000",
            },
          ],
          edges: [],
          criticalPathIds: ["act-settle-1"],
        },
        estimatedSettlement: "59000000",
      }),
      snapshot,
      interpretation: makeInterpretation(),
      nowIso: NOW_ISO,
    });
    assert.equal(partialRes.executionEligible, true);
    assert.ok(partialRes.verifiedConstraints.includes("partial_shortfall_disclosed"));
    assert.equal(partialRes.recalculatedTotals.shortfallCoveredUsdc, "59000000");

    // 3. minTreasuryReserveUsdc violation
    const highReserveRes = verifyStrategyIndependently({
      strategy: makeLocalStrategy(),
      snapshot,
      interpretation: makeInterpretation({ minTreasuryReserveUsdc: "250000000" }),
      nowIso: NOW_ISO,
    });
    assert.equal(highReserveRes.executionEligible, false);
    assert.ok(highReserveRes.failedConstraints.some((c) => c.startsWith("min_treasury_reserve")));

    // 4. maxSlippageBps violation
    const highSlipStrat = makeLocalStrategy({
      actionGraph: {
        ...makeLocalStrategy().actionGraph,
        nodes: [
          {
            ...makeLocalStrategy().actionGraph.nodes[0],
            outputs: { expectedAmount: "100000000", minAmount: "95000000", assetId: HEDERA_USDC }, // 500 bps > 100 bps
          },
        ],
      },
    });
    const slipRes = verifyStrategyIndependently({
      strategy: highSlipStrat,
      snapshot,
      interpretation: makeInterpretation(),
      nowIso: NOW_ISO,
    });
    assert.equal(slipRes.executionEligible, false);
    assert.ok(slipRes.failedConstraints.some((c) => c.startsWith("max_slippage_bps")));

    // 5. duplicate allocation role rejected by both verifier and debate
    const dupAllocStrat = makeLocalStrategy({
      allocations: [
        { network: "hedera-testnet", assetId: HEDERA_USDC, amount: "50500000", role: "funding" },
        { network: "hedera-testnet", assetId: HEDERA_USDC, amount: "50500000", role: "funding" },
      ],
    });
    const dupRes = verifyStrategyIndependently({
      strategy: dupAllocStrat,
      snapshot,
      interpretation: makeInterpretation(),
      nowIso: NOW_ISO,
    });
    assert.equal(dupRes.executionEligible, false);
    assert.ok(dupRes.failedConstraints.some((c) => c.startsWith("no_duplicate_allocations")));

    // 6. Valid cross-chain strategy passes when policy permits Unichain + Uniswap + bridge
    const validCrossRes = verifyStrategyIndependently({
      strategy: makeCrossChainStrategy(),
      snapshot,
      interpretation: makeInterpretation(),
      nowIso: NOW_ISO,
    });
    assert.equal(validCrossRes.executionEligible, true);
    assert.equal(validCrossRes.recalculatedTotals.estimatedCostUsdc, "2000000");

    // 7. Distinct modelId sets sameModelDisclosed: false; throwing llmChallengeFn falls back cleanly
    const searchRes = {
      objectiveId: "obj-1",
      worldRevisionHash: snapshot.revisionHash,
      policyVersion: 1,
      incrementalShortfall: "100000000",
      candidates: [makeLocalStrategy()],
      paretoSet: [makeLocalStrategy()],
      prunedAlternatives: [],
      infeasibilityReasons: [],
      minimumFeasibilityChanges: [],
      searchStats: {
        expandedStates: 1,
        maxStates: 25,
        prunedCount: 0,
        cyclePreventedCount: 0,
        optimalWithinSearchBound: true,
        globallyOptimal: false,
        limitReached: false,
      },
    };
    const diffModelDebate = await runFinancialDebate({
      snapshot,
      interpretation: makeInterpretation({ modelId: "claude-opus-4-1" }),
      searchResult: searchRes,
      simulations: [],
      useLlmChallenger: true,
      llmChallengeFn: async () => ({
        usedLlm: true,
        modelId: "claude-sonnet-4-5",
        findings: [],
      }),
    });
    assert.equal(diffModelDebate.sameModelDisclosed, false);
    assert.equal(diffModelDebate.modelId, "claude-sonnet-4-5");
    assert.equal(diffModelDebate.debateRounds, 2);

    const errDebate = await runFinancialDebate({
      snapshot,
      interpretation: makeInterpretation(),
      searchResult: searchRes,
      simulations: [],
      useLlmChallenger: true,
      llmChallengeFn: async () => {
        throw new Error("network timeout");
      },
    });
    assert.equal(errDebate.debateRounds, 1);
    assert.equal(errDebate.modelId, null);
  });
});
