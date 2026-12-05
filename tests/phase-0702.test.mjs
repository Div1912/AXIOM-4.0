import assert from "node:assert/strict";
import test from "node:test";
import {
  analyzeDynamicLiquidityHorizon,
  reverseStressTestStrategy,
  simulateStrategiesAdversarialTwin,
} from "../src/lib/server/intelligence-twin.ts";

const NOW_ISO = "2026-12-05T19:00:00.000Z";
const DEADLINE_ISO = "2026-12-05T19:10:00.000Z";

function makeWorldSnapshot(overrides = {}) {
  const base = {
    snapshotId: "snap-0702",
    revisionHash: "rev-0702-hash",
    workspaceId: "ws-0702",
    environment: "testnet",
    objectiveId: "obj-0702",
    capturedAt: NOW_ISO,
    policyVersion: 3,
    freshness: {
      overall: "fresh",
      staleDomains: [],
    },
    state: {
      snapshotId: "state-0702",
      revisionHash: "rev-0702-hash",
      workspaceId: "ws-0702",
      environment: "testnet",
      capturedAt: NOW_ISO,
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
        workspaceId: "ws-0702",
        createdAt: NOW_ISO,
        version: 3,
        maxPerOperationUsdc: "100000000",
        maxDailySpendUsdc: "150000000",
        maxCapitalExpenditureUsdc: "80000000",
        maxExecutionCostUsdc: "10000000",
        maxIntelligenceBudgetUsdc: "5000000",
        minTreasuryReserveUsdc: "10000000",
        maxSlippageBps: 250,
        requireHumanApproval: true,
        allowedNetworks: ["hedera-testnet", "unichain-sepolia"],
        allowedOperations: ["local-swap", "settlement-transfer", "cross-chain-transfer", "uniswap-swap"],
        permissions: {},
        boundAccountId: "0.0.1001",
        createdBy: "user-1",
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
          walletId: "wal-settle",
          walletAddress: "0.0.1001",
          walletRole: "settlement",
          observedTotal: "100000000",
          availableCapital: "75000000",
          reservedCapital: "15000000",
          committedCapital: "10000000",
          inFlightCapital: "0",
          finalizedCapital: "100000000",
          tokenAssociated: true,
          allowances: {},
          meta: {
            epistemic: "observed",
            source: "mirror_node",
            observedAt: NOW_ISO,
            freshness: "fresh",
            ageMs: 0,
            verified: true,
            blockOrConsensusRef: "12345",
          },
        },
      ],
      settlementTotals: {
        observedBalance: "100000000",
        availableCapital: "75000000",
        reservedCapital: "15000000",
        committedCapital: "10000000",
        inFlightIncomingExcluded: "50000000",
        finalizedCapital: "100000000",
        epistemic: "observed",
      },
      obligations: [
        {
          id: "ob-1",
          workspaceId: "ws-0702",
          createdAt: NOW_ISO,
          network: "hedera-testnet",
          name: "Vendor Invoice",
          assetId: "0.0.429274",
          amount: "30000000",
          destinationAccountId: "0.0.2002",
          deadline: "2026-12-05T19:05:00.000Z",
          status: "active",
          objectiveId: "obj-0702",
          updatedAt: NOW_ISO,
        },
      ],
      objectives: [
        {
          id: "obj-0702",
          workspaceId: "ws-0702",
          createdAt: NOW_ISO,
          network: "hedera-testnet",
          name: "Fund Settlement Buffer",
          description: "Reach 90 USDC settlement balance before obligation due",
          objectiveType: "target_settlement_balance",
          destinationAccountId: "0.0.1001",
          assetId: "0.0.429274",
          targetAmount: "90000000",
          deadline: DEADLINE_ISO,
          maxExecutionCostUsdc: "10000000",
          maxIntelligenceBudgetUsdc: "5000000",
          maxCapitalExpenditureUsdc: "60000000",
          minTreasuryReserveUsdc: "10000000",
          maxSlippageBps: 200,
          constraints: {},
          status: "active",
          updatedAt: NOW_ISO,
        },
      ],
      pendingOperationsCount: 0,
      pendingCrossChainCount: 1,
      activeAuthorizationsCount: 0,
      networkAvailability: {
        "hedera-testnet": { status: "available", detail: "OK" },
        "hedera-mainnet": { status: "available", detail: "OK" },
        "unichain-sepolia": { status: "available", detail: "OK" },
        "unichain-mainnet": { status: "available", detail: "OK" },
      },
      inconsistencies: [],
    },
    liquidity: {
      workspaceId: "ws-0702",
      environment: "testnet",
      objectiveId: "obj-0702",
      evaluatedAt: NOW_ISO,
      targetAsset: {
        key: "hedera-testnet::0.0.429274",
        network: "hedera-testnet",
        assetId: "0.0.429274",
        symbol: "USDC",
        decimals: 6,
      },
      requiredAmount: "45000000",
      candidates: [
        {
          routeId: "strat-balanced",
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
          requestedAmount: "45000000",
          spotReferenceOut: "45500000",
          executableAmountIn: "5000000000",
          executableExpectedOut: "45000000",
          executableMinOut: "44100000",
          priceImpactBps: 35,
          maxSlippageBps: 200,
          poolReserves: { reserveIn: "1000000000000", reserveOut: "5000000000" },
          minimumTransactionAmount: "1000000",
          approvalRequired: false,
          associationSatisfied: true,
          destinationCompatible: true,
          estimatedSettlementSeconds: 60,
          quotedAt: NOW_ISO,
          expiresAt: "2026-12-05T19:08:00.000Z",
          costs: {
            protocolFeeBaseUnits: "1000000",
            protocolFeeAsset: {
              key: "hedera-testnet::0.0.429274",
              network: "hedera-testnet",
              assetId: "0.0.429274",
              symbol: "USDC",
              decimals: 6,
            },
            networkFeeBaseUnits: "2000000",
            networkFeeAsset: {
              key: "hedera-testnet::0.0.429274",
              network: "hedera-testnet",
              assetId: "0.0.429274",
              symbol: "USDC",
              decimals: 6,
            },
            bridgeFeeBaseUnits: "0",
            bridgeFeeAsset: null,
            totalEstimatedCostUsdc: "3000000",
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
          epistemic: "observed",
        },
      ],
      limitations: [],
    },
    temporal: {
      workspaceId: "ws-0702",
      environment: "testnet",
      objectiveId: "obj-0702",
      evaluatedAt: NOW_ISO,
      deadline: DEADLINE_ISO,
      timeRemainingSeconds: 600,
      buckets: {
        currentlyAvailable: "75000000",
        confirmedFutureCommitments: "30000000",
        estimatedIncoming: "50000000",
        conditionalLiquidity: "20000000",
        uncertainLiquidity: "10000000",
        unavailableLiquidity: "25000000",
      },
      currentShortfall: "15000000",
      peakProjectedShortfall: "45000000",
      potentialDeadlineViolation: false,
      timeline: [
        {
          timestamp: "2026-12-05T19:03:00.000Z",
          label: "Pending bridge transfer ETA",
          eventKind: "transfer_eta",
          confirmedProjectedAvailable: "75000000",
          cumulativeCommitmentsDue: "0",
          projectedShortfall: "15000000",
          expiredQuoteIds: [],
          expiredEvidenceIds: [],
        },
      ],
      routeCriticalPaths: [],
      limitations: [],
    },
    evidence: {
      workspaceId: "ws-0702",
      environment: "testnet",
      objectiveId: "obj-0702",
      evaluatedAt: NOW_ISO,
      records: [],
      validEvidenceIds: [],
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
    risk: null,
    adaptive: {
      workspaceId: "ws-0702",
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
  };
}

function makeAction(overrides = {}) {
  return {
    actionId: "act-1",
    kind: "execute_local_conversion",
    capabilityId: "cap-local",
    network: "hedera-testnet",
    protocol: "saucerswap-v2",
    assetId: "HBAR",
    outputAssetId: "0.0.429274",
    preconditions: [],
    inputs: { amount: "5000000000", assetId: "HBAR" },
    outputs: { expectedAmount: "45000000", minAmount: "44100000", assetId: "0.0.429274" },
    stateTransition: "HBAR->USDC",
    requiredCapitalBaseUnits: "40000000",
    estimatedCostUsdc: "3000000",
    expectedDurationSeconds: 60,
    conservativeDurationSeconds: 120,
    failureConditions: [],
    dependsOn: [],
    authorizationRequired: true,
    approvedOperationKind: "local-swap",
    settlementVerification: "mirror_node",
    expiresAt: null,
    ...overrides,
  };
}

function makeStrategy(overrides = {}) {
  return {
    strategyId: "strat-balanced",
    strategyRevision: "r1",
    label: "Local HBAR to USDC Swap",
    category: "hedera_local",
    fundingMode: "local",
    allocations: [
      {
        network: "hedera-testnet",
        assetId: "0.0.429274",
        amount: "40000000",
        role: "funding",
      },
    ],
    operations: [
      {
        kind: "local-swap",
        network: "hedera-testnet",
        assetId: "0.0.429274",
        amount: "45000000",
      },
    ],
    actionGraph: {
      nodes: [makeAction()],
      edges: [],
      criticalPathIds: ["act-1"],
    },
    incrementalFundingRequired: "40000000",
    estimatedSettlement: "45000000",
    estimatedCostUsdc: "3000000",
    expectedDurationSeconds: 60,
    conservativeDurationSeconds: 120,
    evidenceDependencies: [],
    prerequisites: [],
    paretoOptimal: true,
    dominatedBy: null,
    tradeoffSummary: "Low cost local swap",
    feasible: true,
    prunedReason: null,
    ...overrides,
  };
}

test("1. Dynamic liquidity horizon strictly rejects uncertain/in-flight incoming funds and preserves null missing balances", () => {
  const snapshot = makeWorldSnapshot();
  const strategy = makeStrategy();
  const horizon = analyzeDynamicLiquidityHorizon(snapshot, [strategy], NOW_ISO);

  // Spendable = 100M observed - 15M reserved - 10M committed = 75M.
  // Never includes 50M inFlightIncomingExcluded, 20M conditional, or 10M uncertain.
  assert.equal(horizon.temporal.buckets.currentlyAvailable, "75000000");
  assert.equal(horizon.temporal.buckets.estimatedIncoming, "50000000");
  assert.equal(horizon.temporal.buckets.conditionalLiquidity, "20000000");
  assert.equal(horizon.temporal.buckets.uncertainLiquidity, "10000000");
  assert.equal(horizon.temporal.buckets.unavailableLiquidity, "25000000");
  assert.equal(horizon.conditionalIncomingExcludedUsdc, "80000000");

  // Current shortfall = 90M target - 75M spendable = 15M.
  // At obligation due (T+300s) for 30M: projected available = 45M, peak shortfall = (90M + 30M) - 75M = 45M.
  assert.equal(horizon.temporal.currentShortfall, "15000000");
  assert.equal(horizon.temporal.peakProjectedShortfall, "45000000");

  // Verify transfer_eta timeline point NEVER adds incoming 50M to confirmedProjectedAvailable
  const etaPoint = horizon.temporal.timeline.find((p) => p.eventKind === "transfer_eta");
  assert.ok(etaPoint);
  assert.equal(etaPoint.confirmedProjectedAvailable, "75000000");
  assert.equal(etaPoint.projectedShortfall, "15000000");

  // If inflight_counted_on_destination inconsistency is flagged, subtract inFlightIncomingExcluded
  const inconsistentSnapshot = makeWorldSnapshot({
    state: {
      ...snapshot.state,
      inconsistencies: [
        {
          code: "inflight_counted_on_destination",
          severity: "blocking",
          subject: "wal-settle",
          detail: "Pending bridge counted prematurely",
        },
      ],
    },
  });
  const corrected = analyzeDynamicLiquidityHorizon(inconsistentSnapshot, [strategy], NOW_ISO);
  assert.equal(corrected.temporal.buckets.currentlyAvailable, "25000000");

  // Missing settlement balance (null) must remain null (never coerced to "0")
  const missingBalanceSnapshot = makeWorldSnapshot({
    state: {
      ...snapshot.state,
      settlementTotals: {
        ...snapshot.state.settlementTotals,
        observedBalance: null,
        availableCapital: null,
      },
    },
  });
  const missingHorizon = analyzeDynamicLiquidityHorizon(missingBalanceSnapshot, [strategy], NOW_ISO);
  assert.equal(missingHorizon.temporal.buckets.currentlyAvailable, null);
  assert.equal(missingHorizon.temporal.peakProjectedShortfall, null);
});

test("2. Operation DAG critical path + quote expiry before step start flags temporal infeasibility and exact safety margins", () => {
  const snapshot = makeWorldSnapshot();

  // Parallel branches: step1a (120s cons) and step1b (45s cons) -> step2 (60s cons, expires at +90s)
  // step2 starts conservatively at +120s, which is 30s AFTER quote expiry (+90s)!
  const expiredQuoteStrat = makeStrategy({
    strategyId: "strat-expired-quote",
    actionGraph: {
      nodes: [
        makeAction({
          actionId: "step1a",
          expectedDurationSeconds: 60,
          conservativeDurationSeconds: 120,
          expiresAt: null,
        }),
        makeAction({
          actionId: "step1b",
          expectedDurationSeconds: 30,
          conservativeDurationSeconds: 45,
          expiresAt: null,
        }),
        makeAction({
          actionId: "step2",
          dependsOn: ["step1a", "step1b"],
          expectedDurationSeconds: 30,
          conservativeDurationSeconds: 60,
          expiresAt: "2026-12-05T19:01:30.000Z", // now + 90s
        }),
      ],
      edges: [
        { from: "step1a", to: "step2", kind: "parallel_join" },
        { from: "step1b", to: "step2", kind: "parallel_join" },
      ],
      criticalPathIds: ["step1a", "step2"],
    },
    expectedDurationSeconds: 90,
    conservativeDurationSeconds: 180,
  });

  const expiredHorizon = analyzeDynamicLiquidityHorizon(snapshot, [expiredQuoteStrat], NOW_ISO);
  assert.equal(expiredHorizon.criticalPaths.length, 1);
  const cpExpired = expiredHorizon.criticalPaths[0];
  assert.equal(cpExpired.expectedCriticalPathSeconds, 90);
  assert.equal(cpExpired.conservativeCriticalPathSeconds, 180);
  assert.equal(cpExpired.temporallyFeasibleConservative, false);
  assert.ok(cpExpired.expiredInputsAtExecution.includes("step2"));
  assert.equal(expiredHorizon.latestSafeExecutionAt, "2026-12-05T18:59:30.000Z");
  assert.equal(expiredHorizon.remainingSafetyMarginSeconds, -30);
  assert.equal(expiredHorizon.temporal.potentialDeadlineViolation, true);

  // Now shift step2 quote expiry to +240s (19:04:00Z).
  // Deadline safe start = +420s (600 - 180). Quote safe start = +240s - 120s = +120s (19:02:00Z).
  const validQuoteStrat = makeStrategy({
    strategyId: "strat-valid-quote",
    actionGraph: {
      nodes: [
        expiredQuoteStrat.actionGraph.nodes[0],
        expiredQuoteStrat.actionGraph.nodes[1],
        makeAction({
          actionId: "step2",
          dependsOn: ["step1a", "step1b"],
          expectedDurationSeconds: 30,
          conservativeDurationSeconds: 60,
          expiresAt: "2026-12-05T19:04:00.000Z", // now + 240s
        }),
      ],
      edges: expiredQuoteStrat.actionGraph.edges,
      criticalPathIds: ["step1a", "step2"],
    },
    expectedDurationSeconds: 90,
    conservativeDurationSeconds: 180,
  });

  const validHorizon = analyzeDynamicLiquidityHorizon(snapshot, [validQuoteStrat], NOW_ISO);
  assert.equal(validHorizon.criticalPaths[0].temporallyFeasibleConservative, true);
  assert.deepEqual(validHorizon.criticalPaths[0].expiredInputsAtExecution, []);
  assert.equal(validHorizon.latestSafeExecutionAt, "2026-12-05T19:02:00.000Z");
  assert.equal(validHorizon.remainingSafetyMarginSeconds, 120);
});

test("3. Multiple candidate strategies share identical immutable snapshot baseline and respect empiricalMode rules", () => {
  const snapshot = makeWorldSnapshot();
  const initialSnapshotJson = JSON.stringify(snapshot);

  const stratA = makeStrategy({ strategyId: "strat-a" });
  const stratB = makeStrategy({
    strategyId: "strat-b",
    label: "Well-buffered external transfer",
    category: "cross_chain",
    fundingMode: "external",
    estimatedSettlement: "70000000",
    estimatedCostUsdc: "2000000",
    actionGraph: {
      nodes: [
        makeAction({
          actionId: "b-1",
          kind: "execute_external_conversion",
          network: "unichain-sepolia",
          protocol: "uniswap-v3",
          estimatedCostUsdc: "2000000",
          expectedDurationSeconds: 40,
          conservativeDurationSeconds: 60,
        }),
      ],
      edges: [],
      criticalPathIds: ["b-1"],
    },
    expectedDurationSeconds: 40,
    conservativeDurationSeconds: 60,
  });
  const stratNoAction = makeStrategy({
    strategyId: "strat-none",
    label: "No Action",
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
  });

  const horizon = analyzeDynamicLiquidityHorizon(snapshot, [stratA, stratB, stratNoAction], NOW_ISO);
  const reports = simulateStrategiesAdversarialTwin({
    snapshot,
    horizon,
    strategies: [stratA, stratB, stratNoAction],
    nowIso: NOW_ISO,
  });

  // Snapshot was never mutated during simulation
  assert.equal(JSON.stringify(snapshot), initialSnapshotJson);
  assert.equal(reports.length, 3);
  for (const r of reports) {
    assert.equal(r.worldRevisionHash, snapshot.revisionHash);
    assert.equal(r.scenarios.length, 7);
    assert.equal(r.reverseStressBoundaries.length, 5);
    assert.equal(r.empiricalMode, "conservative_scenario_fallback");
  }

  // Empirical mode activates ONLY when routeAssessments has empirical mode and sufficient samples
  const empiricalSnapshot = makeWorldSnapshot({
    risk: {
      workspaceId: "ws-0702",
      environment: "testnet",
      objectiveId: "obj-0702",
      evaluatedAt: NOW_ISO,
      insufficientHistoryFallbackActive: false,
      sharedDependencies: [],
      limitations: [],
      routeAssessments: [
        {
          routeId: "strat-a",
          estimationMode: "empirical",
          sampleSize: 20,
          minRequiredSamples: 10,
          quoteToFillBpsQuantiles: {
            sampleSize: 20,
            min: 5,
            p10: 10,
            p25: 15,
            p50: 25,
            p75: 40,
            p90: 60,
            max: 110,
            unit: "bps",
          },
          durationSecondsQuantiles: {
            sampleSize: 20,
            min: 30,
            p10: 40,
            p25: 50,
            p50: 70,
            p75: 100,
            p90: 150,
            max: 210,
            unit: "seconds",
          },
          failureRateWilson: null,
          scenarios: [],
          minimaxWorstCaseRegretUsdc: "4000000",
          robustFeasible: true,
          observationsUsed: ["obs-1"],
          assumptions: [],
          limitations: [],
          applicableConditions: {},
        },
      ],
    },
  });

  const empHorizon = analyzeDynamicLiquidityHorizon(empiricalSnapshot, [stratA, stratB], NOW_ISO);
  const empReports = simulateStrategiesAdversarialTwin({
    snapshot: empiricalSnapshot,
    horizon: empHorizon,
    strategies: [stratA, stratB],
    nowIso: NOW_ISO,
  });

  assert.equal(empReports[0].empiricalMode, "empirical");
  assert.equal(empReports[1].empiricalMode, "conservative_scenario_fallback");
  // strat-a adverse_price_movement uses empirical p90 = 60 bps -> 45_000_000 * 9940 / 10000 = 44_730_000
  const advPriceEmp = empReports[0].scenarios.find((s) => s.scenarioId === "adverse_price_movement");
  assert.equal(advPriceEmp.conservativeSettlementOut, "44730000");
});

test("4. Correlated infrastructure failure hits both legs of a multi-leg strategy sharing a dependency", () => {
  const baseSnap = makeWorldSnapshot();

  const twoLegSequential = makeStrategy({
    strategyId: "strat-correlated",
    category: "mixed",
    fundingMode: "external",
    incrementalFundingRequired: "50000000",
    estimatedSettlement: "60000000",
    estimatedCostUsdc: "4000000",
    evidenceDependencies: ["ev-price-1"],
    actionGraph: {
      nodes: [
        makeAction({
          actionId: "leg-1",
          kind: "execute_external_conversion",
          network: "unichain-sepolia",
          protocol: "uniswap-v3",
          requiredCapitalBaseUnits: "60000000",
          estimatedCostUsdc: "2000000",
          expectedDurationSeconds: 40,
          conservativeDurationSeconds: 60,
          outputs: { expectedAmount: "60000000", assetId: "0.0.429274" },
        }),
        makeAction({
          actionId: "leg-2",
          kind: "transfer_cross_chain",
          network: "unichain-sepolia",
          protocol: "usdt0-oft-v2",
          dependsOn: ["leg-1"],
          requiredCapitalBaseUnits: "60000000",
          estimatedCostUsdc: "2000000",
          expectedDurationSeconds: 60,
          conservativeDurationSeconds: 100,
          outputs: { expectedAmount: "60000000", assetId: "0.0.429274" },
        }),
      ],
      edges: [{ from: "leg-1", to: "leg-2", kind: "sequential" }],
      criticalPathIds: ["leg-1", "leg-2"],
    },
    expectedDurationSeconds: 100,
    conservativeDurationSeconds: 160,
  });

  const correlatedSnapshot = makeWorldSnapshot({
    evidence: {
      ...baseSnap.evidence,
      records: [
        {
          evidenceId: "ev-price-1",
          providerId: "prov-oracle",
          providerEns: "oracle.eth",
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
          signalType: "pool_depth",
          applicableNetworks: ["unichain-sepolia"],
          applicableAssets: ["USDC"],
          acquiredAt: NOW_ISO,
          observedAt: NOW_ISO,
          expiresAt: "2026-12-05T19:09:00.000Z",
          costUsdc: "100000",
          contentHash: "0xabc",
          historicalReliability: {
            verifiedSampleSize: 0,
            accurateCount: 0,
            wilson95: null,
            status: "insufficient_data",
          },
          sanitizedClaims: {},
          rejectionReasons: [],
        },
      ],
    },
    risk: {
      workspaceId: "ws-0702",
      environment: "testnet",
      objectiveId: "obj-0702",
      evaluatedAt: NOW_ISO,
      insufficientHistoryFallbackActive: true,
      routeAssessments: [],
      sharedDependencies: [
        {
          dependencyType: "network",
          identifier: "unichain-sepolia",
          affectedRouteIds: ["strat-correlated"],
          correlationNote: "Both leg-1 and leg-2 execute on unichain-sepolia",
        },
        {
          dependencyType: "bridge",
          identifier: "usdt0-oft-v2",
          affectedRouteIds: ["strat-correlated"],
          correlationNote: "Bridge dependency",
        },
        {
          dependencyType: "evidence_provider",
          identifier: "prov-oracle",
          affectedRouteIds: ["strat-correlated"],
          correlationNote: "Shared evidence provider",
        },
      ],
      limitations: [],
    },
  });

  // Uncorrelated baseline (no shared dependencies, no evidence dependencies)
  const uncorrelatedSnapshot = makeWorldSnapshot({
    risk: {
      workspaceId: "ws-0702",
      environment: "testnet",
      objectiveId: "obj-0702",
      evaluatedAt: NOW_ISO,
      insufficientHistoryFallbackActive: true,
      routeAssessments: [],
      sharedDependencies: [],
      limitations: [],
    },
  });
  const uncorrStrategy = { ...twoLegSequential, evidenceDependencies: [] };

  const corrHorizon = analyzeDynamicLiquidityHorizon(correlatedSnapshot, [twoLegSequential], NOW_ISO);
  const uncorrHorizon = analyzeDynamicLiquidityHorizon(uncorrelatedSnapshot, [uncorrStrategy], NOW_ISO);

  const [corrReport] = simulateStrategiesAdversarialTwin({
    snapshot: correlatedSnapshot,
    horizon: corrHorizon,
    strategies: [twoLegSequential],
    nowIso: NOW_ISO,
  });
  const [uncorrReport] = simulateStrategiesAdversarialTwin({
    snapshot: uncorrelatedSnapshot,
    horizon: uncorrHorizon,
    strategies: [uncorrStrategy],
    nowIso: NOW_ISO,
  });

  // 1) Correlated network dependency compounds adverse_price_movement across BOTH legs:
  //    Each leg gets 300 * 1.5 = 450 bps -> (0.955 * 0.955) = 0.912025 -> 60_000_000 * 91202500 / 100000000 = 54_721_500
  //    Uncorrelated gets 300 bps per leg -> (0.97 * 0.97) = 0.9409 -> 60_000_000 * 94090000 / 100000000 = 56_454_000
  const corrPrice = corrReport.scenarios.find((s) => s.scenarioId === "adverse_price_movement");
  const uncorrPrice = uncorrReport.scenarios.find((s) => s.scenarioId === "adverse_price_movement");
  assert.equal(corrPrice.conservativeSettlementOut, "54721500");
  assert.equal(uncorrPrice.conservativeSettlementOut, "56454000");

  // 2) Correlated increased_fees hits BOTH legs with 2.5x: 2_000_000 * 2.5 + 2_000_000 * 2.5 = 10_000_000 (vs 8_000_000 uncorrelated)
  const corrFees = corrReport.scenarios.find((s) => s.scenarioId === "increased_fees");
  const uncorrFees = uncorrReport.scenarios.find((s) => s.scenarioId === "increased_fees");
  assert.equal(corrFees.conservativeCostUsdc, "10000000");
  assert.equal(uncorrFees.conservativeCostUsdc, "8000000");

  // 3) Correlated delayed_settlement hits BOTH legs (2.0x on leg-1 = 120s; 2.0x + 120s bridge = 320s -> total 440s vs 300s uncorrelated)
  const corrDelay = corrReport.scenarios.find((s) => s.scenarioId === "delayed_settlement");
  const uncorrDelay = uncorrReport.scenarios.find((s) => s.scenarioId === "delayed_settlement");
  assert.equal(corrDelay.conservativeDurationSeconds, 440);
  assert.equal(uncorrDelay.conservativeDurationSeconds, 300);

  // 4) Network interruption halts both legs and breaks feasibility, stranding cross-chain capital in worstCaseLoss
  const corrNet = corrReport.scenarios.find((s) => s.scenarioId === "network_interruption");
  assert.equal(corrNet.feasibleUnderScenario, false);
  assert.equal(corrNet.conservativeSettlementOut, "0");
  assert.equal(corrNet.shortfallUnderScenario, "50000000");

  // 5) Evidence failure breaks strategy with evidence_provider dependency while evidence-free strategy survives
  const corrEv = corrReport.scenarios.find((s) => s.scenarioId === "evidence_failure");
  const uncorrEv = uncorrReport.scenarios.find((s) => s.scenarioId === "evidence_failure");
  assert.equal(corrEv.feasibleUnderScenario, false);
  assert.equal(uncorrEv.feasibleUnderScenario, true);
});

test("5. Reverse stress boundaries compute exact smallest delta in seconds, bps, and USDC base units", () => {
  const snapshot = makeWorldSnapshot({
    risk: {
      workspaceId: "ws-0702",
      environment: "testnet",
      objectiveId: "obj-0702",
      evaluatedAt: NOW_ISO,
      insufficientHistoryFallbackActive: true,
      routeAssessments: [],
      sharedDependencies: [
        {
          dependencyType: "network",
          identifier: "hedera-testnet",
          affectedRouteIds: ["strat-balanced"],
          correlationNote: "Primary network",
        },
      ],
      limitations: [],
    },
  });

  // Strategy with 2 sequential steps: step1 (300s cons) -> step2 (120s cons, quote expires at +310s).
  // Total duration = 420s. Remaining deadline = 600s -> slack = 180s -> +181s delay breaks deadline!
  // step2 starts at +300s and expires at +310s -> expiry margin = 10s -> +10s delay reaches expiry at step start!
  const strategy = makeStrategy({
    actionGraph: {
      nodes: [
        makeAction({
          actionId: "s1",
          expectedDurationSeconds: 180,
          conservativeDurationSeconds: 300,
          estimatedCostUsdc: "1000000",
          expiresAt: null,
        }),
        makeAction({
          actionId: "s2",
          dependsOn: ["s1"],
          expectedDurationSeconds: 80,
          conservativeDurationSeconds: 120,
          estimatedCostUsdc: "2000000",
          expiresAt: "2026-12-05T19:05:10.000Z", // now + 310s (margin = 10s at conservative start +300s)
        }),
      ],
      edges: [{ from: "s1", to: "s2", kind: "sequential" }],
      criticalPathIds: ["s1", "s2"],
    },
    expectedDurationSeconds: 260,
    conservativeDurationSeconds: 420,
    incrementalFundingRequired: "40000000",
    estimatedSettlement: "45000000",
    estimatedCostUsdc: "3000000",
  });

  const horizon = analyzeDynamicLiquidityHorizon(snapshot, [strategy], NOW_ISO);
  const boundaries = reverseStressTestStrategy({
    snapshot,
    strategy,
    horizon,
    objectiveDeadline: DEADLINE_ISO,
  });

  const byDim = Object.fromEntries(boundaries.map((b) => [b.dimension, b]));

  // 1. deadline_slack: 600s - 420s = 180s -> +181s delay exceeds remaining 600s (30% headroom)
  assert.match(byDim.deadline_slack.smallestAdversePerturbation, /\+181s delay/);
  assert.equal(byDim.deadline_slack.headroomPercent, 30);

  // 2. spending_policy:
  //    maxExecutionCostUsdc = 10_000_000, current = 3_000_000 -> +7_000_001 USDC base units (+233.33% increase)
  //    maxCapitalExpenditureUsdc = 60_000_000, capex = 40_000_000 -> +20_000_001
  //    maxDailySpendUsdc = 150_000_000, spend = 43_000_000 -> +107_000_001
  //    Tightest = maxExecutionCostUsdc (+7000001)
  assert.match(byDim.spending_policy.smallestAdversePerturbation, /\+7000001 USDC base units/);
  assert.match(byDim.spending_policy.smallestAdversePerturbation, /maxExecutionCostUsdc/);
  assert.equal(byDim.spending_policy.headroomPercent, 70);

  // 3. max_loss:
  //    maxSlippageBps = 200, baseline priceImpactBps = 35 -> +166 bps (165/200 = 82.5% headroom)
  //    reserve cushion: 75M + 45M - 30M - 3M = 87M >> 10M minReserve (so slippage binds first!)
  assert.match(byDim.max_loss.smallestAdversePerturbation, /\+166 bps/);
  assert.equal(byDim.max_loss.headroomPercent, 82.5);

  // 4. settlement_capital:
  //    settled = 45_000_000, incrementalFundingRequired = 40_000_000 -> -5_000_001 USDC base units (-11.11%)
  assert.match(byDim.settlement_capital.smallestAdversePerturbation, /-5000001 USDC base units/);
  assert.equal(byDim.settlement_capital.headroomPercent, 11.11);

  // 5. operational_feasibility:
  //    expiry margin = 10s -> +10s quote/evidence expiry delay OR 1 failure across 1 shared dependency
  assert.match(byDim.operational_feasibility.smallestAdversePerturbation, /\+10s quote\/evidence expiry delay/);
  assert.match(byDim.operational_feasibility.smallestAdversePerturbation, /1 shared infrastructure dependencies/);
  assert.equal(byDim.operational_feasibility.headroomPercent, 1.67);

  // Verify minTreasuryReserveUsdc breach binds BEFORE maxSlippageBps when reserve cushion is tight:
  // Suppose avail = 0, commitments = 0, cost = 0, settled = 21_000_000, minReserve = 20_000_000, maxSlippageBps = 1000
  // Reserve headroom = 1_000_000 -> needed loss = 1_000_001 -> ceil(1_000_001 * 10_000 / 21_000_000) = 477 bps < 1001 bps!
  const tightReserveSnap = makeWorldSnapshot({
    liquidity: { ...snapshot.liquidity, candidates: [] },
    state: {
      ...snapshot.state,
      policy: {
        ...snapshot.state.policy,
        maxSlippageBps: 1000,
      },
      obligations: [],
      settlementTotals: {
        ...snapshot.state.settlementTotals,
        observedBalance: "0",
        availableCapital: "0",
        reservedCapital: "0",
        committedCapital: "0",
        inFlightIncomingExcluded: "0",
      },
      objectives: [
        {
          ...snapshot.state.objectives[0],
          targetAmount: "20000000",
          minTreasuryReserveUsdc: "20000000",
          maxSlippageBps: 1000,
        },
      ],
    },
    temporal: {
      ...snapshot.temporal,
      buckets: {
        currentlyAvailable: "0",
        confirmedFutureCommitments: "0",
        estimatedIncoming: "0",
        conditionalLiquidity: "0",
        uncertainLiquidity: "0",
        unavailableLiquidity: "0",
      },
      timeline: [],
    },
  });
  const reserveStrat = makeStrategy({
    incrementalFundingRequired: "20000000",
    estimatedSettlement: "21000000",
    estimatedCostUsdc: "0",
    actionGraph: { nodes: [], edges: [], criticalPathIds: [] },
    expectedDurationSeconds: 30,
    conservativeDurationSeconds: 60,
  });
  const reserveHorizon = analyzeDynamicLiquidityHorizon(tightReserveSnap, [reserveStrat], NOW_ISO);
  const reserveBoundaries = reverseStressTestStrategy({
    snapshot: tightReserveSnap,
    strategy: reserveStrat,
    horizon: reserveHorizon,
    objectiveDeadline: DEADLINE_ISO,
  });
  const reserveMaxLoss = reserveBoundaries.find((b) => b.dimension === "max_loss");
  assert.match(reserveMaxLoss.smallestAdversePerturbation, /\+477 bps/);
  assert.match(reserveMaxLoss.thresholdValue, /minTreasuryReserveUsdc/);

  // Verify exact flip: applying +10s delay to s1 hits s2 quote expiry at step start (300+10 === 310s)
  const delayedStep1Strat = {
    ...strategy,
    actionGraph: {
      ...strategy.actionGraph,
      nodes: [
        { ...strategy.actionGraph.nodes[0], conservativeDurationSeconds: 310 },
        strategy.actionGraph.nodes[1],
      ],
    },
  };
  const flippedHorizon = analyzeDynamicLiquidityHorizon(snapshot, [delayedStep1Strat], NOW_ISO);
  assert.equal(flippedHorizon.criticalPaths[0].temporallyFeasibleConservative, false);
  assert.ok(flippedHorizon.criticalPaths[0].expiredInputsAtExecution.includes("s2"));
});
