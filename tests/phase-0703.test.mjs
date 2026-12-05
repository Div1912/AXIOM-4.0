import assert from "node:assert/strict";
import test from "node:test";
import {
  computeBayesianEvsi,
  detectInformationGaps,
  executePortfolioAcquisitions,
  optimizeInformationPortfolio,
} from "../src/lib/server/intelligence-evidence.ts";

const WORKSPACE_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const OBJECTIVE_ID = "33333333-3333-4333-8333-333333333333";
const EVIDENCE_ID = "44444444-4444-4444-8444-444444444444";

function makeObjective(overrides = {}) {
  return {
    id: OBJECTIVE_ID,
    workspaceId: WORKSPACE_ID,
    createdAt: "2026-12-05T00:00:00.000Z",
    updatedAt: "2026-12-05T00:00:00.000Z",
    network: "hedera-testnet",
    name: "Fund settlement USDC",
    description: "Ensure 1000 USDC on Hedera",
    objectiveType: "target_settlement_balance",
    destinationAccountId: "0.0.1001",
    assetId: "0.0.429274",
    targetAmount: "1000000000",
    deadline: "2026-12-06T00:00:00.000Z",
    maxExecutionCostUsdc: "25000000",
    maxIntelligenceBudgetUsdc: "20000000",
    maxCapitalExpenditureUsdc: "1200000000",
    minTreasuryReserveUsdc: "50000000",
    maxSlippageBps: 100,
    constraints: {},
    status: "active",
    ...overrides,
  };
}

function makeSnapshot(overrides = {}) {
  const base = {
    snapshotId: "snap-1",
    revisionHash: "hash-1",
    workspaceId: WORKSPACE_ID,
    environment: "testnet",
    objectiveId: OBJECTIVE_ID,
    capturedAt: "2026-12-05T12:00:00.000Z",
    policyVersion: 1,
    freshness: {
      overall: "fresh",
      staleDomains: [],
    },
    state: {
      snapshotId: "state-1",
      revisionHash: "state-hash-1",
      workspaceId: WORKSPACE_ID,
      environment: "testnet",
      capturedAt: "2026-12-05T12:00:00.000Z",
      settlementNetwork: "hedera-testnet",
      settlementAsset: {
        key: "hedera-testnet::0.0.429274",
        network: "hedera-testnet",
        assetId: "0.0.429274",
        symbol: "USDC",
        decimals: 6,
      },
      policy: {
        id: "pol-1",
        workspaceId: WORKSPACE_ID,
        createdAt: "2026-12-05T00:00:00.000Z",
        version: 1,
        maxPerOperationUsdc: "1000000000",
        maxDailySpendUsdc: "2000000000",
        maxCapitalExpenditureUsdc: "1200000000",
        maxExecutionCostUsdc: "25000000",
        maxIntelligenceBudgetUsdc: "20000000",
        minTreasuryReserveUsdc: "50000000",
        maxSlippageBps: 100,
        requireHumanApproval: false,
        allowedNetworks: ["hedera-testnet", "unichain-sepolia"],
        allowedOperations: ["local-swap", "cross-chain-transfer", "settlement-transfer"],
        permissions: {},
        boundAccountId: null,
        createdBy: USER_ID,
      },
      ledgers: [
        {
          asset: {
            key: "hedera-testnet::0.0.429274",
            network: "hedera-testnet",
            assetId: "0.0.429274",
            symbol: "USDC",
            decimals: 6,
          },
          walletId: "wal-1",
          walletAddress: "0.0.1001",
          walletRole: "settlement",
          observedTotal: "500000000",
          availableCapital: "500000000",
          reservedCapital: "0",
          committedCapital: "0",
          inFlightCapital: "0",
          finalizedCapital: "0",
          tokenAssociated: true,
          allowances: {},
          meta: {
            epistemic: "observed",
            source: "mirror_node",
            observedAt: "2026-12-05T12:00:00.000Z",
            freshness: "fresh",
            ageMs: 1000,
            verified: true,
            blockOrConsensusRef: "12345",
          },
        },
      ],
      settlementTotals: {
        observedBalance: "500000000",
        availableCapital: "500000000",
        reservedCapital: "0",
        committedCapital: "0",
        inFlightIncomingExcluded: "0",
        finalizedCapital: "0",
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
      workspaceId: WORKSPACE_ID,
      environment: "testnet",
      objectiveId: OBJECTIVE_ID,
      evaluatedAt: "2026-12-05T12:00:00.000Z",
      targetAsset: {
        key: "hedera-testnet::0.0.429274",
        network: "hedera-testnet",
        assetId: "0.0.429274",
        symbol: "USDC",
        decimals: 6,
      },
      requiredAmount: "500000000",
      candidates: [
        {
          routeId: "route-local",
          category: "hedera_local",
          protocols: ["saucerswap-v2"],
          operations: ["local-swap"],
          sourceAsset: {
            key: "hedera-testnet::HBAR",
            network: "hedera-testnet",
            assetId: "HBAR",
            symbol: "HBAR",
            decimals: 8,
          },
          destinationAsset: {
            key: "hedera-testnet::0.0.429274",
            network: "hedera-testnet",
            assetId: "0.0.429274",
            symbol: "USDC",
            decimals: 6,
          },
          mode: "exact_output",
          requestedAmount: "500000000",
          spotReferenceOut: "500000000",
          executableAmountIn: "10000000000",
          executableExpectedOut: "500000000",
          executableMinOut: "495000000",
          priceImpactBps: 20,
          maxSlippageBps: 100,
          poolReserves: { reserveIn: "1000000000000", reserveOut: "5000000000" },
          minimumTransactionAmount: "1000000",
          approvalRequired: false,
          associationSatisfied: true,
          destinationCompatible: true,
          estimatedSettlementSeconds: 10,
          quotedAt: "2026-12-05T12:00:00.000Z",
          expiresAt: "2026-12-05T12:05:00.000Z",
          costs: {
            protocolFeeBaseUnits: "1500000",
            protocolFeeAsset: {
              key: "hedera-testnet::0.0.429274",
              network: "hedera-testnet",
              assetId: "0.0.429274",
              symbol: "USDC",
              decimals: 6,
            },
            networkFeeBaseUnits: "500000",
            networkFeeAsset: {
              key: "hedera-testnet::HBAR",
              network: "hedera-testnet",
              assetId: "HBAR",
              symbol: "HBAR",
              decimals: 8,
            },
            bridgeFeeBaseUnits: "0",
            bridgeFeeAsset: null,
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
          primaryStatus: "available",
          blockers: [],
          epistemic: "observed",
        },
      ],
      limitations: [],
    },
    temporal: {
      workspaceId: WORKSPACE_ID,
      environment: "testnet",
      objectiveId: OBJECTIVE_ID,
      evaluatedAt: "2026-12-05T12:00:00.000Z",
      deadline: "2026-12-06T00:00:00.000Z",
      timeRemainingSeconds: 43200,
      buckets: {
        currentlyAvailable: "500000000",
        confirmedFutureCommitments: "0",
        estimatedIncoming: "0",
        conditionalLiquidity: "0",
        uncertainLiquidity: "0",
        unavailableLiquidity: "0",
      },
      currentShortfall: "500000000",
      peakProjectedShortfall: "500000000",
      potentialDeadlineViolation: false,
      timeline: [],
      routeCriticalPaths: [],
      limitations: [],
    },
    evidence: {
      workspaceId: WORKSPACE_ID,
      environment: "testnet",
      objectiveId: OBJECTIVE_ID,
      evaluatedAt: "2026-12-05T12:00:00.000Z",
      records: [],
      validEvidenceIds: [],
      conflictingClaimsDetected: false,
      overlapClusters: [],
      invalidatedDependencyCount: 0,
      evsiInputs: {
        remainingIntelligenceBudgetUsdc: "20000000",
        unresolvedUncertaintyDimensions: [],
        eligibleCandidateProviders: [],
      },
      limitations: [],
    },
    risk: {
      workspaceId: WORKSPACE_ID,
      environment: "testnet",
      objectiveId: OBJECTIVE_ID,
      evaluatedAt: "2026-12-05T12:00:00.000Z",
      routeAssessments: [
        {
          routeId: "route-local",
          estimationMode: "empirical",
          sampleSize: 20,
          minRequiredSamples: 10,
          quoteToFillBpsQuantiles: null,
          durationSecondsQuantiles: null,
          failureRateWilson: {
            successes: 19,
            trials: 20,
            pointEstimate: 0.95,
            lower: 0.76,
            upper: 0.99,
            confidenceLevel: 0.95,
          },
          scenarios: [],
          minimaxWorstCaseRegretUsdc: "5000000",
          robustFeasible: true,
          observationsUsed: [],
          assumptions: [],
          limitations: [],
          applicableConditions: {},
        },
      ],
      sharedDependencies: [],
      insufficientHistoryFallbackActive: false,
      limitations: [],
    },
    adaptive: {
      workspaceId: WORKSPACE_ID,
      environment: "testnet",
      evaluatedAt: "2026-12-05T12:00:00.000Z",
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
    state: { ...base.state, ...(overrides.state ?? {}) },
    evidence: {
      ...base.evidence,
      ...(overrides.evidence ?? {}),
      evsiInputs: {
        ...base.evidence.evsiInputs,
        ...(overrides.evidence?.evsiInputs ?? {}),
      },
    },
  };
}

function makeStrategy(id, category, costUsdc, settlement = "1000000000") {
  return {
    strategyId: id,
    strategyRevision: "rev-1",
    label: `Strategy ${id}`,
    category,
    fundingMode: category === "no_action" ? "none" : category === "cross_chain" ? "external" : "local",
    allocations: [],
    operations:
      category === "cross_chain"
        ? [{ kind: "cross-chain-transfer", network: "unichain-sepolia", assetId: "usdt0", amount: "500000000" }]
        : category === "no_action"
          ? []
          : [{ kind: "local-swap", network: "hedera-testnet", assetId: "HBAR", amount: "500000000" }],
    actionGraph: { nodes: [], edges: [], criticalPathIds: [] },
    incrementalFundingRequired: "500000000",
    estimatedSettlement: settlement,
    estimatedCostUsdc: costUsdc,
    expectedDurationSeconds: category === "cross_chain" ? 120 : 10,
    conservativeDurationSeconds: category === "cross_chain" ? 600 : 20,
    evidenceDependencies: [],
    prerequisites: [],
    paretoOptimal: true,
    dominatedBy: null,
    tradeoffSummary: "candidate",
    feasible: true,
    prunedReason: null,
  };
}

function makeSimulation(strategyId, worstCaseLossUsdc, overrides = {}) {
  return {
    strategyId,
    worldRevisionHash: "hash-1",
    scenarios: [],
    worstCaseLossUsdc,
    worstCaseShortfallUsdc: "0",
    robustFeasible: true,
    empiricalMode: "empirical",
    reverseStressBoundaries: [],
    failureBoundaries: [],
    assumptions: [],
    limitations: [],
    ...overrides,
  };
}

test("computeBayesianEvsi: exact mandatory scenario (100.00 / 52.40 / 47.60 / 57.40 / 42.60) with zero float error", () => {
  const res = computeBayesianEvsi({
    gapId: "gap-bridge",
    providerId: "prov-1",
    providerEns: "bridge.intel.eth",
    unit: "usd_cents",
    adversePriorProbability: 0.2,
    signalSensitivity: 0.9,
    signalSpecificity: 0.9,
    strategyOutcomes: [
      { strategyId: "A", normalLoss: "2000", adverseLoss: "60000" },
      { strategyId: "B", normalLoss: "10000", adverseLoss: "10000" },
    ],
    acquisitionCost: "500",
  });

  assert.equal(res.estimationMethod, "bayesian_evsi");
  assert.equal(res.unit, "usd_cents");
  assert.equal(res.expectedLossWithoutInfo, "10000");
  assert.equal(res.expectedLossWithInfoBeforeCost, "5240");
  assert.equal(res.grossEvsi, "4760");
  assert.equal(res.evpiUpperBound, "6400");
  assert.equal(res.acquisitionCost, "500");
  assert.equal(res.totalExpectedLossWithInfo, "5740");
  assert.equal(res.netInformationValue, "4260");
  assert.equal(res.decision, "acquire_x402");
  assert.equal(res.signalBreakdown?.length, 2);

  const adverseSig = res.signalBreakdown?.find((s) => s.signal === "adverse_signal");
  const normalSig = res.signalBreakdown?.find((s) => s.signal === "normal_signal");
  assert.equal(adverseSig?.chosenStrategy, "B");
  assert.ok(Math.abs((adverseSig?.signalProbability ?? 0) - 0.26) < 1e-12);
  assert.equal(adverseSig?.conditionalExpectedLoss, 10000);
  assert.equal(normalSig?.chosenStrategy, "A");
  assert.ok(Math.abs((normalSig?.signalProbability ?? 0) - 0.74) < 1e-12);
  assert.ok(Math.abs((normalSig?.conditionalExpectedLoss ?? 0) - 132000 / 37) < 1e-9);

  // Same exact scenario in 6-decimal USDC base units
  const usdcRes = computeBayesianEvsi({
    gapId: "gap-bridge",
    unit: "usdc_base_units",
    adversePriorProbability: 0.2,
    signalSensitivity: 0.9,
    signalSpecificity: 0.9,
    strategyOutcomes: {
      A: { normalLoss: "20000000", adverseLoss: "600000000" },
      B: { normalLoss: "100000000", adverseLoss: "100000000" },
    },
    acquisitionCost: "5000000",
  });
  assert.equal(usdcRes.expectedLossWithoutInfo, "100000000");
  assert.equal(usdcRes.expectedLossWithInfoBeforeCost, "52400000");
  assert.equal(usdcRes.grossEvsi, "47600000");
  assert.equal(usdcRes.totalExpectedLossWithInfo, "57400000");
  assert.equal(usdcRes.netInformationValue, "42600000");
  assert.equal(usdcRes.decision, "acquire_x402");
});

test("computeBayesianEvsi: zero-value info, expensive info (cost > EVPI), and perfect info", () => {
  // Zero-value info: Strategy B strictly dominates A in both states -> EVSI = 0
  const zeroValue = computeBayesianEvsi({
    unit: "usd_cents",
    adversePriorProbability: 0.2,
    signalSensitivity: 0.9,
    signalSpecificity: 0.9,
    strategyOutcomes: [
      { strategyId: "A", normalLoss: "20000", adverseLoss: "60000" },
      { strategyId: "B", normalLoss: "10000", adverseLoss: "10000" },
    ],
    acquisitionCost: "500",
  });
  assert.equal(zeroValue.expectedLossWithoutInfo, "10000");
  assert.equal(zeroValue.expectedLossWithInfoBeforeCost, "10000");
  assert.equal(zeroValue.grossEvsi, "0");
  assert.equal(zeroValue.evpiUpperBound, "0");
  assert.equal(zeroValue.decision, "skip_no_decision_impact");

  // Expensive info: EVPI = 40.00 (4000 cents), cost = 60.00 (6000 cents) -> cost > EVPI -> skip_negative_net_value
  const expensive = computeBayesianEvsi({
    unit: "usd_cents",
    adversePriorProbability: 0.2,
    signalSensitivity: 0.95,
    signalSpecificity: 0.95,
    strategyOutcomes: [
      { strategyId: "A", normalLoss: "5000", adverseLoss: "35000" },
      { strategyId: "B", normalLoss: "10000", adverseLoss: "10000" },
    ],
    acquisitionCost: "6000",
  });
  assert.equal(expensive.evpiUpperBound, "4000");
  assert.equal(expensive.decision, "skip_negative_net_value");
  assert.ok(BigInt(expensive.netInformationValue) < 0n);

  // Perfect info: sens = 1, spec = 1 -> L1 = 20*0.8 + 100*0.2 = 36.00 (3600), grossEVSI = 64.00 (6400)
  const perfect = computeBayesianEvsi({
    unit: "usd_cents",
    adversePriorProbability: 0.2,
    signalSensitivity: 1,
    signalSpecificity: 1,
    strategyOutcomes: [
      { strategyId: "A", normalLoss: "2000", adverseLoss: "60000" },
      { strategyId: "B", normalLoss: "10000", adverseLoss: "10000" },
    ],
    acquisitionCost: "500",
  });
  assert.equal(perfect.expectedLossWithInfoBeforeCost, "3600");
  assert.equal(perfect.grossEvsi, "6400");
  assert.equal(perfect.evpiUpperBound, "6400");
  assert.equal(perfect.netInformationValue, "5900");
  assert.equal(perfect.decision, "acquire_x402");
});

test("computeBayesianEvsi: uninformative signal, swapped signal, multi-signal + abstention + impossible signal (P=0)", () => {
  // Uninformative signal: sens = 0.5, spec = 0.5 -> EVSI = 0
  const uninformative = computeBayesianEvsi({
    unit: "usd_cents",
    adversePriorProbability: 0.2,
    signalSensitivity: 0.5,
    signalSpecificity: 0.5,
    strategyOutcomes: [
      { strategyId: "A", normalLoss: "2000", adverseLoss: "60000" },
      { strategyId: "B", normalLoss: "10000", adverseLoss: "10000" },
    ],
    acquisitionCost: "500",
  });
  assert.equal(uninformative.grossEvsi, "0");
  assert.equal(uninformative.expectedLossWithInfoBeforeCost, "10000");
  assert.equal(uninformative.decision, "skip_no_decision_impact");

  // Swapped signal (sens = 0.1, spec = 0.1): Bayesian inversion still yields exact EVSI = 47.60
  const swapped = computeBayesianEvsi({
    unit: "usd_cents",
    adversePriorProbability: 0.2,
    signalSensitivity: 0.1,
    signalSpecificity: 0.1,
    strategyOutcomes: [
      { strategyId: "A", normalLoss: "2000", adverseLoss: "60000" },
      { strategyId: "B", normalLoss: "10000", adverseLoss: "10000" },
    ],
    acquisitionCost: "500",
  });
  assert.equal(swapped.expectedLossWithInfoBeforeCost, "5240");
  assert.equal(swapped.grossEvsi, "4760");
  assert.equal(swapped.netInformationValue, "4260");
  assert.equal(swapped.decision, "acquire_x402");
  assert.equal(swapped.signalBreakdown?.find((s) => s.signal === "adverse_signal")?.chosenStrategy, "A");
  assert.equal(swapped.signalBreakdown?.find((s) => s.signal === "normal_signal")?.chosenStrategy, "B");

  // Multi-signal discrete model with abstention strategy + impossible P(signal)=0 outcome
  const multi = computeBayesianEvsi({
    unit: "usd_cents",
    multiSignalOutcomes: {
      states: [
        { stateId: "normal", priorProbability: 0.5 },
        { stateId: "stressed", priorProbability: 0.3 },
        { stateId: "severe", priorProbability: 0.2 },
      ],
      signalLikelihoods: {
        green: { normal: 0.8, stressed: 0.2, severe: 0.05 },
        red: { normal: 0.2, stressed: 0.8, severe: 0.95 },
        impossible: { normal: 0, stressed: 0, severe: 0 },
      },
      strategyLosses: [
        { strategyId: "execute_bridge", lossesByState: { normal: "1000", stressed: "12000", severe: "50000" } },
        { strategyId: "execute_local", lossesByState: { normal: "4000", stressed: "5000", severe: "9000" } },
        {
          strategyId: "abstain",
          isAbstention: true,
          lossesByState: { normal: "8000", stressed: "8000", severe: "8000" },
        },
      ],
    },
    acquisitionCost: "200",
  });
  assert.equal(multi.estimationMethod, "bayesian_evsi");
  assert.ok(BigInt(multi.grossEvsi) > 0n);
  assert.ok(BigInt(multi.netInformationValue) > 0n);
  assert.equal(multi.decision, "acquire_x402");
  assert.ok(multi.signalBreakdown?.every((s) => s.signal !== "impossible"));
  assert.ok(multi.signalBreakdown?.every((s) => Number.isFinite(s.conditionalExpectedLoss) && Number.isFinite(s.signalProbability)));
});

test("computeBayesianEvsi: missing probabilities never fabricated and invalid inputs throw", () => {
  const missing = computeBayesianEvsi({
    unit: "usd_cents",
    adversePriorProbability: null,
    signalSensitivity: 0.9,
    signalSpecificity: 0.9,
    strategyOutcomes: [
      { strategyId: "A", normalLoss: "2000", adverseLoss: "60000" },
      { strategyId: "B", normalLoss: "10000", adverseLoss: "10000" },
    ],
    acquisitionCost: "500",
  });
  assert.equal(missing.estimationMethod, "insufficient_probability_data");
  assert.equal(missing.grossEvsi, null);
  assert.equal(missing.netInformationValue, null);
  assert.equal(missing.decision, "insufficient_data_skip");

  const bounded = computeBayesianEvsi({
    unit: "usd_cents",
    adversePriorProbability: undefined,
    evpiBounds: { lower: "1000", upper: "5000", expectedLossWithoutInfo: "10000" },
    acquisitionCost: "500",
  });
  assert.equal(bounded.estimationMethod, "bounded_scenario_fallback");
  assert.equal(bounded.evpiUpperBound, "5000");
  assert.equal(bounded.expectedLossWithoutInfo, "10000");
  assert.equal(bounded.grossEvsi, null);
  assert.equal(bounded.netInformationValue, null);
  assert.equal(bounded.decision, "insufficient_data_skip");

  assert.throws(() =>
    computeBayesianEvsi({
      adversePriorProbability: 1.2,
      signalSensitivity: 0.9,
      signalSpecificity: 0.9,
      acquisitionCost: "0",
    })
  );
  assert.throws(() =>
    computeBayesianEvsi({
      adversePriorProbability: 0.2,
      signalSensitivity: 0.9,
      signalSpecificity: 0.9,
      acquisitionCost: "-5",
    })
  );
});

test("detectInformationGaps & optimizeInformationPortfolio: overlap clusters, free sources, budget & deadline stopping", () => {
  const objective = makeObjective();
  const sBridge = makeStrategy("s-bridge", "cross_chain", "20000000");
  const sLocal = makeStrategy("s-local", "hedera_local", "100000000");
  const sims = [
    makeSimulation("s-bridge", "600000000", {
      scenarios: [
        {
          scenarioId: "delayed_settlement",
          description: "delayed",
          conservativeCostUsdc: "600000000",
          conservativeSettlementOut: "1000000000",
          conservativeDurationSeconds: 1800,
          feasibleUnderScenario: false,
          shortfallUnderScenario: "0",
          violatesDeadline: true,
          assumptions: [],
        },
      ],
    }),
    makeSimulation("s-local", "100000000"),
  ];

  // 1. Overlapping correlated cluster blocks 2nd provider after 1st acquisition
  const overlapSnap = makeSnapshot({
    liquidity: {
      ...makeSnapshot().liquidity,
      candidates: [
        {
          ...makeSnapshot().liquidity.candidates[0],
          routeId: "route-cross",
          category: "cross_chain",
          estimatedSettlementSeconds: null,
          epistemic: "estimated",
        },
      ],
    },
    evidence: {
      overlapClusters: [
        {
          clusterKey: "cluster-bridge",
          signalType: "bridge_settlement_duration",
          providerIds: ["prov-fast", "prov-dup"],
          evidenceIds: [],
          redundantAcquisitionBlocked: false,
          reason: "Same underlying bridge feed",
        },
      ],
      evsiInputs: {
        remainingIntelligenceBudgetUsdc: "20000000",
        unresolvedUncertaintyDimensions: [],
        eligibleCandidateProviders: [
          {
            providerId: "prov-fast",
            ensName: "fast.bridge.eth",
            serviceCategory: "bridge_telemetry",
            maxPriceUsdc: "4000000",
            redundantWithActiveEvidence: false,
          },
          {
            providerId: "prov-dup",
            ensName: "dup.bridge.eth",
            serviceCategory: "bridge_telemetry",
            maxPriceUsdc: "6000000",
            redundantWithActiveEvidence: false,
          },
        ],
      },
    },
  });

  const gaps = detectInformationGaps(overlapSnap, [sBridge, sLocal], sims);
  const bridgeGap = gaps.find((g) => g.dimension === "bridge_settlement_duration");
  assert.ok(bridgeGap);
  assert.equal(bridgeGap.affectsStrategySelection, true);
  assert.equal(bridgeGap.resolvableFree, false);

  const overlapPlan = optimizeInformationPortfolio({
    objective,
    snapshot: overlapSnap,
    strategies: [sBridge, sLocal],
    simulations: sims,
    remainingIntelligenceBudgetUsdc: "20000000",
    providerSignalModels: {
      "prov-fast": { adversePriorProbability: 0.2, signalSensitivity: 0.9, signalSpecificity: 0.9 },
      "prov-dup": { adversePriorProbability: 0.2, signalSensitivity: 0.9, signalSpecificity: 0.9 },
    },
  });
  assert.equal(overlapPlan.recommendedAcquisitions.length, 1);
  assert.equal(overlapPlan.recommendedAcquisitions[0].providerId, "prov-fast");
  const dupEval = overlapPlan.evaluations.find((e) => e.providerId === "prov-dup");
  assert.equal(dupEval?.decision, "skip_redundant_overlap");
  assert.equal(dupEval?.overlapClusterKey, "cluster-bridge");

  // 2. Free source preferred over paid when equivalent
  const freeSnap = makeSnapshot({
    state: {
      ...makeSnapshot().state,
      settlementTotals: {
        ...makeSnapshot().state.settlementTotals,
        observedBalance: null,
        availableCapital: null,
        epistemic: "unknown",
      },
    },
    evidence: {
      overlapClusters: [],
      evsiInputs: {
        remainingIntelligenceBudgetUsdc: "20000000",
        unresolvedUncertaintyDimensions: [],
        eligibleCandidateProviders: [
          {
            providerId: "prov-paid-liq",
            ensName: "liq.eth",
            serviceCategory: "liquidity_oracle",
            maxPriceUsdc: "5000000",
            redundantWithActiveEvidence: false,
          },
        ],
      },
    },
  });

  const freePlan = optimizeInformationPortfolio({
    objective,
    snapshot: freeSnap,
    strategies: [sBridge, sLocal],
    simulations: sims,
    remainingIntelligenceBudgetUsdc: "20000000",
    providerSignalModels: {
      "prov-paid-liq": { adversePriorProbability: 0.2, signalSensitivity: 0.9, signalSpecificity: 0.9 },
    },
  });
  assert.equal(freePlan.recommendedAcquisitions.length, 1);
  assert.equal(freePlan.recommendedAcquisitions[0].decision, "use_free_source");
  assert.equal(freePlan.recommendedAcquisitions[0].acquisitionCost, "0");
  assert.equal(freePlan.remainingBudgetUsdc, "20000000");

  // 3. Budget & deadline stopping
  const multiGapSnap = makeSnapshot({
    liquidity: {
      ...makeSnapshot().liquidity,
      candidates: [
        {
          ...makeSnapshot().liquidity.candidates[0],
          routeId: "route-cross",
          category: "cross_chain",
          estimatedSettlementSeconds: null,
          epistemic: "estimated",
        },
      ],
    },
    risk: {
      ...makeSnapshot().risk,
      insufficientHistoryFallbackActive: true,
    },
    evidence: {
      overlapClusters: [],
      evsiInputs: {
        remainingIntelligenceBudgetUsdc: "7000000",
        unresolvedUncertaintyDimensions: [],
        eligibleCandidateProviders: [
          {
            providerId: "prov-b",
            ensName: "b.eth",
            serviceCategory: "bridge_telemetry",
            maxPriceUsdc: "5000000",
            redundantWithActiveEvidence: false,
          },
          {
            providerId: "prov-r",
            ensName: "r.eth",
            serviceCategory: "risk_oracle",
            maxPriceUsdc: "4000000",
            redundantWithActiveEvidence: false,
          },
        ],
      },
    },
  });

  const budgetStopped = optimizeInformationPortfolio({
    objective,
    snapshot: multiGapSnap,
    strategies: [sBridge, sLocal],
    simulations: sims,
    remainingIntelligenceBudgetUsdc: "7000000",
    providerSignalModels: {
      "prov-b": { adversePriorProbability: 0.2, signalSensitivity: 0.9, signalSpecificity: 0.9, estimatedDelaySeconds: 5 },
      "prov-r": { adversePriorProbability: 0.2, signalSensitivity: 0.85, signalSpecificity: 0.85, estimatedDelaySeconds: 5 },
    },
  });
  assert.equal(budgetStopped.recommendedAcquisitions.length, 1);
  assert.equal(budgetStopped.remainingBudgetUsdc, "2000000");
  assert.equal(budgetStopped.stoppedReason, "budget_exhausted");
  assert.equal(
    budgetStopped.evaluations.find((e) => e.providerId === "prov-r")?.decision,
    "skip_over_budget"
  );

  const deadlineStopped = optimizeInformationPortfolio({
    objective,
    snapshot: multiGapSnap,
    strategies: [sBridge, sLocal],
    simulations: sims,
    remainingIntelligenceBudgetUsdc: "20000000",
    deadlineSlackSeconds: 6,
    providerSignalModels: {
      "prov-b": { adversePriorProbability: 0.2, signalSensitivity: 0.9, signalSpecificity: 0.9, estimatedDelaySeconds: 5 },
      "prov-r": { adversePriorProbability: 0.2, signalSensitivity: 0.85, signalSpecificity: 0.85, estimatedDelaySeconds: 5 },
    },
  });
  assert.equal(deadlineStopped.recommendedAcquisitions.length, 1);
  assert.equal(deadlineStopped.stoppedReason, "deadline_slack_exhausted");
  assert.equal(
    deadlineStopped.evaluations.find((e) => e.providerId === "prov-r")?.decision,
    "skip_past_deadline"
  );
});

test("executePortfolioAcquisitions: registers dependency + reassessment flag & supports simulation fallback", async () => {
  const objective = makeObjective();
  const executedQueries = [];

  const mockDb = {
    async connect() {
      return {
        async query(sql, params) {
          const text = String(sql).toLowerCase();
          executedQueries.push({ text, params });
          if (text.includes("workspace_members")) {
            return { rows: [{ role: "owner" }] };
          }
          if (text.includes("from evidence_records")) {
            return { rows: [{ id: EVIDENCE_ID, verification_status: "valid" }] };
          }
          if (text.includes("from objectives")) {
            return { rows: [{ id: OBJECTIVE_ID }] };
          }
          if (text.includes("insert into evidence_dependencies")) {
            return { rows: [{ id: "55555555-5555-4555-8555-555555555555", validity_at_acquisition: "valid" }] };
          }
          if (text.includes("from authorizations") || text.includes("from evidence_providers")) {
            return { rows: [] };
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  };

  const basePortfolio = {
    objectiveId: OBJECTIVE_ID,
    remainingBudgetUsdc: "15000000",
    gaps: [],
    evaluations: [],
    recommendedAcquisitions: [
      computeBayesianEvsi({
        gapId: "gap-bridge_settlement_duration",
        providerId: "66666666-6666-4666-8666-666666666666",
        providerEns: "bridge.intel.eth",
        unit: "usdc_base_units",
        adversePriorProbability: 0.2,
        signalSensitivity: 0.9,
        signalSpecificity: 0.9,
        strategyOutcomes: [
          { strategyId: "A", normalLoss: "20000000", adverseLoss: "600000000" },
          { strategyId: "B", normalLoss: "100000000", adverseLoss: "100000000" },
        ],
        acquisitionCost: "5000000",
      }),
    ],
    acquiredEvidenceIds: [],
    x402ExecutionRefs: [],
    paymentSimulated: false,
    stoppedReason: "completed",
    reassessTriggered: false,
  };

  // Real acquisition callback + dependency registration
  const executed = await executePortfolioAcquisitions(mockDb, USER_ID, WORKSPACE_ID, objective, basePortfolio, {
    acquireFn: async () => ({
      evidenceId: EVIDENCE_ID,
      paymentRef: "0xrealx402tx",
      simulated: false,
    }),
  });
  assert.deepEqual(executed.acquiredEvidenceIds, [EVIDENCE_ID]);
  assert.deepEqual(executed.x402ExecutionRefs, ["0xrealx402tx"]);
  assert.equal(executed.paymentSimulated, false);
  assert.equal(executed.reassessTriggered, true);
  assert.ok(executedQueries.some((q) => q.text.includes("insert into evidence_dependencies")));

  // Simulation fallback when no infra/authorization exists and simulatePayments: true
  const simulated = await executePortfolioAcquisitions(mockDb, USER_ID, WORKSPACE_ID, objective, basePortfolio, {
    simulatePayments: true,
  });
  assert.equal(simulated.paymentSimulated, true);
  assert.equal(simulated.acquiredEvidenceIds.length, 1);
  assert.equal(simulated.x402ExecutionRefs.length, 1);
  assert.equal(simulated.reassessTriggered, true);

  // Without simulatePayments and without infra/auth, does not fabricate payments or trigger reassessment
  const unconfigured = await executePortfolioAcquisitions(mockDb, USER_ID, WORKSPACE_ID, objective, basePortfolio);
  assert.equal(unconfigured.paymentSimulated, false);
  assert.equal(unconfigured.acquiredEvidenceIds.length, 0);
  assert.equal(unconfigured.x402ExecutionRefs.length, 0);
  assert.equal(unconfigured.reassessTriggered, false);
  assert.equal(unconfigured.stoppedReason, "awaiting_x402_authorization_or_infra");

  // Empty recommendations does not trigger reassessment
  const emptyExecuted = await executePortfolioAcquisitions(mockDb, USER_ID, WORKSPACE_ID, objective, {
    ...basePortfolio,
    recommendedAcquisitions: [],
  });
  assert.equal(emptyExecuted.reassessTriggered, false);
});

test("computeBayesianEvsi & detectInformationGaps & optimizeInformationPortfolio: edge cases (delayCost, abstention, all 6 gap classes, pre-blocked cluster, marginal stopping)", () => {
  // 1. Delay cost + additional costs + abstention strategy in two-state mode
  const withDelays = computeBayesianEvsi({
    unit: "usd_cents",
    adversePriorProbability: 0.2,
    signalSensitivity: 0.9,
    signalSpecificity: 0.9,
    strategyOutcomes: [
      { strategyId: "A", normalLoss: "2000", adverseLoss: "60000" },
      { strategyId: "abstain", normalLoss: "10000", adverseLoss: "10000", isAbstention: true },
    ],
    acquisitionCost: "500",
    delayCost: "1000",
    additionalCosts: "200",
  });
  assert.equal(withDelays.grossEvsi, "4760");
  assert.equal(withDelays.totalExpectedLossWithInfo, "6940");
  assert.equal(withDelays.netInformationValue, "3060");
  assert.equal(withDelays.decision, "acquire_x402");
  assert.equal(withDelays.signalBreakdown?.find((s) => s.signal === "adverse_signal")?.chosenStrategy, "abstain");

  const delayTooHigh = computeBayesianEvsi({
    unit: "usd_cents",
    adversePriorProbability: 0.2,
    signalSensitivity: 0.9,
    signalSpecificity: 0.9,
    strategyOutcomes: [
      { strategyId: "A", normalLoss: "2000", adverseLoss: "60000" },
      { strategyId: "abstain", normalLoss: "10000", adverseLoss: "10000", isAbstention: true },
    ],
    acquisitionCost: "500",
    delayCost: "4500",
  });
  assert.equal(delayTooHigh.netInformationValue, "-240");
  assert.equal(delayTooHigh.decision, "skip_negative_net_value");

  // 2. Two-state impossible signal (P(adverse)=0, sens=1, spec=1 -> P(adverse_signal)=0) without NaN
  const twoStateZeroSignal = computeBayesianEvsi({
    unit: "usd_cents",
    adversePriorProbability: 0,
    signalSensitivity: 1,
    signalSpecificity: 1,
    strategyOutcomes: [
      { strategyId: "A", normalLoss: "2000", adverseLoss: "60000" },
      { strategyId: "B", normalLoss: "10000", adverseLoss: "10000" },
    ],
    acquisitionCost: "500",
  });
  assert.equal(twoStateZeroSignal.grossEvsi, "0");
  assert.equal(twoStateZeroSignal.signalBreakdown?.length, 1);
  assert.equal(twoStateZeroSignal.decision, "skip_no_decision_impact");

  // 3. Multi-signal with 1/3 + 2/3 priors and validation errors
  const rationalOneThird = computeBayesianEvsi({
    unit: "usd_cents",
    multiSignalOutcomes: {
      states: [
        { stateId: "normal", priorProbability: 2 / 3 },
        { stateId: "adverse", priorProbability: 1 / 3 },
      ],
      signalLikelihoods: {
        clear: { normal: 1, adverse: 0 },
        alert: { normal: 0, adverse: 1 },
      },
      strategyLosses: [
        { strategyId: "A", lossesByState: { normal: "3000", adverse: "30000" } },
        { strategyId: "B", lossesByState: { normal: "9000", adverse: "9000" } },
      ],
    },
    acquisitionCost: "500",
  });
  assert.equal(rationalOneThird.expectedLossWithoutInfo, "9000");
  assert.equal(rationalOneThird.expectedLossWithInfoBeforeCost, "5000");
  assert.equal(rationalOneThird.grossEvsi, "4000");
  assert.equal(rationalOneThird.netInformationValue, "3500");

  // 4. All 6 information gap classes detected simultaneously
  const allGapsSnap = makeSnapshot({
    state: {
      ...makeSnapshot().state,
      settlementTotals: {
        ...makeSnapshot().state.settlementTotals,
        observedBalance: null,
        availableCapital: null,
        epistemic: "unknown",
      },
      networkAvailability: {
        ...makeSnapshot().state.networkAvailability,
        "unichain-sepolia": { status: "unverified", detail: "rpc timeout" },
      },
    },
    liquidity: {
      ...makeSnapshot().liquidity,
      candidates: [
        {
          ...makeSnapshot().liquidity.candidates[0],
          routeId: "route-cross",
          category: "cross_chain",
          estimatedSettlementSeconds: null,
          epistemic: "estimated",
          costs: {
            ...makeSnapshot().liquidity.candidates[0].costs,
            totalEstimatedCostUsdc: null,
          },
        },
      ],
    },
    evidence: {
      conflictingClaimsDetected: true,
      overlapClusters: [],
      evsiInputs: {
        remainingIntelligenceBudgetUsdc: "20000000",
        unresolvedUncertaintyDimensions: [],
        eligibleCandidateProviders: [],
      },
    },
    risk: {
      ...makeSnapshot().risk,
      insufficientHistoryFallbackActive: true,
    },
  });

  const sBridge = makeStrategy("s-bridge", "cross_chain", "20000000");
  const sLocal = makeStrategy("s-local", "hedera_local", "100000000");
  const allGaps = detectInformationGaps(allGapsSnap, [sBridge, sLocal], [
    makeSimulation("s-bridge", "600000000"),
    makeSimulation("s-local", "100000000"),
  ]);
  const dims = new Set(allGaps.map((g) => g.dimension));
  assert.ok(dims.has("bridge_settlement_duration"));
  assert.ok(dims.has("executable_liquidity"));
  assert.ok(dims.has("conflicting_evidence"));
  assert.ok(dims.has("execution_fees"));
  assert.ok(dims.has("route_availability"));
  assert.ok(dims.has("risk_observations"));

  // Single no_action strategy -> affectsStrategySelection is false
  const noFlipGaps = detectInformationGaps(
    allGapsSnap,
    [makeStrategy("s-abstain", "no_action", "0", "0")],
    []
  );
  assert.ok(noFlipGaps.every((g) => g.affectsStrategySelection === false));

  // 5. Pre-blocked overlap cluster & marginal benefit <= cost stopping
  const preBlockedSnap = makeSnapshot({
    liquidity: {
      ...makeSnapshot().liquidity,
      candidates: [
        {
          ...makeSnapshot().liquidity.candidates[0],
          routeId: "route-cross",
          category: "cross_chain",
          estimatedSettlementSeconds: null,
          epistemic: "estimated",
        },
      ],
    },
    risk: {
      ...makeSnapshot().risk,
      insufficientHistoryFallbackActive: true,
    },
    evidence: {
      overlapClusters: [
        {
          clusterKey: "cluster-risk",
          signalType: "risk_observations",
          providerIds: ["prov-risk-blocked"],
          evidenceIds: ["ev-existing"],
          redundantAcquisitionBlocked: true,
          reason: "Already covered",
        },
      ],
      evsiInputs: {
        remainingIntelligenceBudgetUsdc: "50000000",
        unresolvedUncertaintyDimensions: [],
        eligibleCandidateProviders: [
          {
            providerId: "prov-risk-blocked",
            ensName: "blocked.eth",
            serviceCategory: "risk_oracle",
            maxPriceUsdc: "2000000",
            redundantWithActiveEvidence: false,
          },
          {
            providerId: "prov-bridge-expensive",
            ensName: "expensive.eth",
            serviceCategory: "bridge_telemetry",
            maxPriceUsdc: "90000000",
            redundantWithActiveEvidence: false,
          },
        ],
      },
    },
  });
  const blockedPlan = optimizeInformationPortfolio({
    objective: makeObjective(),
    snapshot: preBlockedSnap,
    strategies: [sBridge, sLocal],
    simulations: [makeSimulation("s-bridge", "600000000"), makeSimulation("s-local", "100000000")],
    remainingIntelligenceBudgetUsdc: "100000000",
    providerSignalModels: {
      "prov-risk-blocked": { adversePriorProbability: 0.2, signalSensitivity: 0.9, signalSpecificity: 0.9 },
      "prov-bridge-expensive": { adversePriorProbability: 0.2, signalSensitivity: 0.9, signalSpecificity: 0.9 },
    },
  });
  assert.equal(blockedPlan.recommendedAcquisitions.length, 0);
  assert.equal(
    blockedPlan.evaluations.find((e) => e.providerId === "prov-risk-blocked")?.decision,
    "skip_redundant_overlap"
  );
  assert.equal(
    blockedPlan.evaluations.find((e) => e.providerId === "prov-bridge-expensive")?.decision,
    "skip_negative_net_value"
  );
  assert.equal(blockedPlan.stoppedReason, "marginal_benefit_below_cost");
});
