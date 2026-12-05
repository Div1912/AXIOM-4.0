import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { testDb } from "./helpers/pglite.mjs";
import {
  evaluateDecisionRegret,
  runAdaptiveUpdateWithAttribution,
} from "@/lib/server/intelligence-regret";

function makeObjective(overrides = {}) {
  return {
    id: randomUUID(),
    workspaceId: randomUUID(),
    network: "hedera-testnet",
    name: "Treasury Settlement Objective",
    description: "Ensure 1000 USDC settlement liquidity before deadline",
    objectiveType: "target_settlement_balance",
    destinationAccountId: "0.0.100001",
    assetId: "0.0.429274",
    targetAmount: "1000000000",
    deadline: "2026-12-06T00:00:00.000Z",
    maxExecutionCostUsdc: "5000000",
    maxIntelligenceBudgetUsdc: "1000000",
    maxCapitalExpenditureUsdc: "1050000000",
    minTreasuryReserveUsdc: "100000000",
    maxSlippageBps: 100,
    constraints: {},
    status: "planning",
    createdAt: "2026-12-05T12:00:00.000Z",
    updatedAt: "2026-12-05T12:00:00.000Z",
    ...overrides,
  };
}

function makeStrategy(strategyId, label, feasible = true) {
  return {
    strategyId,
    strategyRevision: `rev-${strategyId}`,
    label,
    category: "hedera_local",
    fundingMode: "local",
    allocations: [],
    operations: [],
    actionGraph: { nodes: [], edges: [], criticalPathIds: [] },
    incrementalFundingRequired: "1000000000",
    estimatedSettlement: "1000000000",
    estimatedCostUsdc: "100000",
    expectedDurationSeconds: 12,
    conservativeDurationSeconds: 25,
    evidenceDependencies: [],
    prerequisites: [],
    paretoOptimal: true,
    dominatedBy: null,
    tradeoffSummary: label,
    feasible,
    prunedReason: feasible ? null : "infeasible_for_test",
  };
}

function makeSimulation(strategyId, scenarioPairs, empiricalMode = "empirical") {
  return {
    strategyId,
    worldRevisionHash: "a".repeat(64),
    scenarios: scenarioPairs.map(([scenarioId, conservativeCostUsdc, shortfallUnderScenario, feasible = true]) => ({
      scenarioId,
      description: scenarioId,
      conservativeCostUsdc,
      conservativeSettlementOut: "1000000000",
      conservativeDurationSeconds: 20,
      feasibleUnderScenario: feasible,
      shortfallUnderScenario,
      violatesDeadline: false,
      assumptions: [],
    })),
    worstCaseLossUsdc: null,
    worstCaseShortfallUsdc: "0",
    robustFeasible: true,
    empiricalMode,
    reverseStressBoundaries: [],
    failureBoundaries: [],
    assumptions: [],
    limitations: [],
  };
}

test("evaluateDecisionRegret: exact minimax regret across 3 strategies x 3 common scenarios excludes unauthorized/infeasible candidates", () => {
  const objective = makeObjective();
  const strategies = [
    makeStrategy("strat-a", "Local Swap A", true),
    makeStrategy("strat-b", "Bridge Route B", true),
    makeStrategy("strat-c", "Balanced Route C", true),
    makeStrategy("strat-d-unauth", "Unauthorized Low Cost D", true),
    makeStrategy("strat-e-infeasible", "Infeasible Low Cost E", false),
  ];

  const simulations = [
    makeSimulation("strat-a", [
      ["liquidity_deterioration", "100000", "0"],
      ["increased_fees", "300000", "0"],
      ["delayed_settlement", "200000", "50000"],
    ]),
    makeSimulation("strat-b", [
      ["liquidity_deterioration", "220000", "0"],
      ["increased_fees", "150000", "0"],
      ["delayed_settlement", "180000", "0"],
    ]),
    makeSimulation("strat-c", [
      ["liquidity_deterioration", "140000", "0"],
      ["increased_fees", "210000", "0"],
      ["delayed_settlement", "200000", "0"],
      // Extra scenario not present in strat-a / strat-b; must not enter commonScenarioIds.
      ["network_interruption", "10000", "0"],
    ]),
    // Hypothetical cheaper strategies that MUST be strictly excluded.
    makeSimulation("strat-d-unauth", [
      ["liquidity_deterioration", "1000", "0"],
      ["increased_fees", "1000", "0"],
      ["delayed_settlement", "1000", "0"],
    ]),
    makeSimulation("strat-e-infeasible", [
      ["liquidity_deterioration", "500", "0"],
      ["increased_fees", "500", "0"],
      ["delayed_settlement", "500", "0"],
    ]),
  ];

  const evaluation = evaluateDecisionRegret({
    objective,
    chosenStrategyId: "strat-c",
    strategies,
    simulations,
    authorizationStatusByStrategy: {
      "strat-a": true,
      "strat-b": true,
      "strat-c": true,
      "strat-d-unauth": false,
      "strat-e-infeasible": true,
    },
    calibratedPriorWeights: null,
  });

  assert.deepEqual(evaluation.commonScenarioIds, [
    "liquidity_deterioration",
    "increased_fees",
    "delayed_settlement",
  ]);
  assert.equal(evaluation.entries.length, 3);
  assert.deepEqual(
    evaluation.entries.map((e) => e.strategyId),
    ["strat-a", "strat-b", "strat-c"]
  );

  // Best losses across eligible [A, B, C]: [100000, 150000, 180000]
  // Regrets A: [0, 150000, 70000] => minimax = 150000, worst = 300000
  // Regrets B: [120000, 0, 0]     => minimax = 120000, worst = 220000
  // Regrets C: [40000, 60000, 20000] => minimax = 60000, worst = 210000
  const byId = Object.fromEntries(evaluation.entries.map((e) => [e.strategyId, e]));
  assert.equal(byId["strat-a"].scenarioMinimaxRegretUsdc, "150000");
  assert.equal(byId["strat-a"].worstCaseOutcomeUsdc, "300000");
  assert.equal(byId["strat-b"].scenarioMinimaxRegretUsdc, "120000");
  assert.equal(byId["strat-b"].worstCaseOutcomeUsdc, "220000");
  assert.equal(byId["strat-c"].scenarioMinimaxRegretUsdc, "60000");
  assert.equal(byId["strat-c"].worstCaseOutcomeUsdc, "210000");
  assert.equal(evaluation.chosenMinimaxRegretUsdc, "60000");

  // Without calibrated prior weights, expected metrics must be null.
  for (const entry of evaluation.entries) {
    assert.equal(entry.expectedLossUsdc, null);
    assert.equal(entry.decisionTimeExpectedRegretUsdc, null);
    assert.equal(entry.hindsightCounterfactualUsdc, entry.worstCaseOutcomeUsdc);
    assert.equal(entry.isCounterfactualEstimate, true);
  }

  // Unexecuted strict separation.
  assert.equal(evaluation.realizedOutcomeUsdc, null);
  assert.equal(evaluation.realizedStatus, "unexecuted");
  assert.equal(evaluation.dataStatus, "empirical");
});

test("evaluateDecisionRegret: calibrated prior weights, invalid priors, exact BigInt precision, and realized execution separation", () => {
  const objective = makeObjective();
  const strategies = [
    makeStrategy("strat-a", "A", true),
    makeStrategy("strat-b", "B", true),
    makeStrategy("strat-c", "C", true),
  ];

  const simulations = [
    makeSimulation("strat-a", [
      ["liquidity_deterioration", "100000", "0"],
      ["increased_fees", "300000", "0"],
      ["delayed_settlement", "200000", "50000"],
    ]),
    makeSimulation("strat-b", [
      ["liquidity_deterioration", "220000", "0"],
      ["increased_fees", "150000", "0"],
      ["delayed_settlement", "180000", "0"],
    ]),
    makeSimulation("strat-c", [
      ["liquidity_deterioration", "140000", "0"],
      ["increased_fees", "210000", "0"],
      ["delayed_settlement", "200000", "0"],
    ]),
  ];

  // Valid prior weights summing to 1: {0.5, 0.3, 0.2}
  const withValidPriors = evaluateDecisionRegret({
    objective,
    chosenStrategyId: "strat-c",
    strategies,
    simulations,
    calibratedPriorWeights: {
      liquidity_deterioration: 0.5,
      increased_fees: 0.3,
      delayed_settlement: 0.2,
    },
    realizedExecution: { outcomeUsdc: "999999", status: "unexecuted" },
  });

  const byId = Object.fromEntries(withValidPriors.entries.map((e) => [e.strategyId, e]));
  // A: E[loss] = 0.5*100000 + 0.3*300000 + 0.2*250000 = 190000; E[regret] = 0.5*0 + 0.3*150000 + 0.2*70000 = 59000
  assert.equal(byId["strat-a"].expectedLossUsdc, "190000");
  assert.equal(byId["strat-a"].decisionTimeExpectedRegretUsdc, "59000");
  assert.equal(byId["strat-a"].hindsightCounterfactualUsdc, "190000");
  // B: E[loss] = 0.5*220000 + 0.3*150000 + 0.2*180000 = 191000; E[regret] = 0.5*120000 + 0 + 0 = 60000
  assert.equal(byId["strat-b"].expectedLossUsdc, "191000");
  assert.equal(byId["strat-b"].decisionTimeExpectedRegretUsdc, "60000");
  // C: E[loss] = 0.5*140000 + 0.3*210000 + 0.2*200000 = 173000; E[regret] = 0.5*40000 + 0.3*60000 + 0.2*20000 = 42000
  assert.equal(byId["strat-c"].expectedLossUsdc, "173000");
  assert.equal(byId["strat-c"].decisionTimeExpectedRegretUsdc, "42000");

  // Unexecuted status must force realizedOutcomeUsdc === null even if an outcome string was supplied.
  assert.equal(withValidPriors.realizedOutcomeUsdc, null);
  assert.equal(withValidPriors.realizedStatus, "unexecuted");
  assert.ok(withValidPriors.entries.every((e) => e.isCounterfactualEstimate === true));

  // Unpriced scenario or excluded chosen strategy degrades cleanly to insufficient_data without inventing values.
  const unpricedOrExcluded = evaluateDecisionRegret({
    objective,
    chosenStrategyId: "strat-unauth",
    strategies: [...strategies, makeStrategy("strat-unauth", "Unauthorized", true)],
    simulations: [
      ...simulations.slice(0, 2),
      makeSimulation("strat-c", [
        ["liquidity_deterioration", null, "100000", false],
        ["increased_fees", "210000", "0"],
        ["delayed_settlement", "200000", "0"],
      ]),
    ],
    authorizationStatusByStrategy: { "strat-unauth": false },
  });
  assert.equal(unpricedOrExcluded.chosenMinimaxRegretUsdc, null);
  assert.equal(unpricedOrExcluded.dataStatus, "insufficient_data");
  assert.ok(unpricedOrExcluded.entries.every((e) => e.scenarioMinimaxRegretUsdc === null));

  // Invalid priors (sum != 1) must withhold expected regret as null (never silently renormalized).
  const withBadPriors = evaluateDecisionRegret({
    objective,
    chosenStrategyId: "strat-c",
    strategies,
    simulations,
    calibratedPriorWeights: {
      liquidity_deterioration: 0.5,
      increased_fees: 0.3,
      delayed_settlement: 0.1,
    },
    realizedExecution: { outcomeUsdc: "182500", status: "settled" },
  });
  for (const entry of withBadPriors.entries) {
    assert.equal(entry.expectedLossUsdc, null);
    assert.equal(entry.decisionTimeExpectedRegretUsdc, null);
    assert.equal(entry.isCounterfactualEstimate, true);
  }
  assert.equal(withBadPriors.realizedOutcomeUsdc, "182500");
  assert.equal(withBadPriors.realizedStatus, "settled");

  // Large BigInt base units exceeding Number.MAX_SAFE_INTEGER (exact precision test).
  const bigBase = "1000000000000000000"; // 10^18
  const bigPlus1 = "1000000000000000002";
  const bigEval = evaluateDecisionRegret({
    objective,
    chosenStrategyId: "strat-a",
    strategies: [makeStrategy("strat-a", "A", true), makeStrategy("strat-b", "B", true)],
    simulations: [
      makeSimulation("strat-a", [
        ["liquidity_deterioration", bigPlus1, "0"],
        ["increased_fees", bigBase, "0"],
      ]),
      makeSimulation("strat-b", [
        ["liquidity_deterioration", bigBase, "0"],
        ["increased_fees", bigPlus1, "0"],
      ]),
    ],
    calibratedPriorWeights: {
      liquidity_deterioration: 0.5,
      increased_fees: 0.5,
    },
  });
  const bigA = bigEval.entries.find((e) => e.strategyId === "strat-a");
  assert.equal(bigA.scenarioMinimaxRegretUsdc, "2");
  assert.equal(bigA.expectedLossUsdc, "1000000000000000001");
  assert.equal(bigA.decisionTimeExpectedRegretUsdc, "1");
});

test("runAdaptiveUpdateWithAttribution: PGlite progression from insufficient_data to v1->v2 with tail failures preserved and future/cross-env observations rejected", async () => {
  const { db, sql } = await testDb();

  const userId = randomUUID();
  const workspaceId = randomUUID();
  const walletId = randomUUID();
  const policyId = randomUUID();
  const objectiveId = randomUUID();
  const strategyId = randomUUID();
  const authId = randomUUID();
  const providerId = randomUUID();

  const baseNowIso = "2026-12-05T18:00:00.000Z";
  const baseMs = Date.parse(baseNowIso);

  await sql(`insert into users (id, identity_ref) values ($1, $2)`, [userId, "user-0705-regret"]);
  await sql(
    `insert into workspaces (id, owner_id, name, environment, settlement_network, settlement_account_id, settlement_asset)
     values ($1, $2, 'Adaptive Regret Lab', 'testnet', 'hedera-testnet', '0.0.100001', 'USDC')`,
    [workspaceId, userId]
  );
  await sql(`insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner')`, [
    workspaceId,
    userId,
  ]);
  await sql(
    `insert into wallets (id, workspace_id, environment, network, address, role, ownership_verified_at)
     values ($1, $2, 'testnet', 'hedera-testnet', '0.0.100001', 'settlement', $3)`,
    [walletId, workspaceId, baseNowIso]
  );
  await sql(
    `insert into financial_policies (
       id, workspace_id, version, max_per_operation_usdc, max_daily_spend_usdc,
       max_intelligence_budget_usdc, allowed_networks, allowed_operations, created_by
     ) values ($1, $2, 1, '5000000000', '10000000000', '10000000', array['hedera'], array['local-swap', 'settlement-transfer'], $3)`,
    [policyId, workspaceId, userId]
  );
  await sql(
    `insert into objectives (
       id, workspace_id, network, name, description, destination_account_id, asset_id, target_amount,
       deadline, max_execution_cost_usdc, max_intelligence_budget_usdc, max_capital_expenditure_usdc,
       min_treasury_reserve_usdc, max_slippage_bps, status
     ) values (
       $1, $2, 'hedera-testnet', 'Adaptive Calibration Test', 'Test objective', '0.0.100001', '0.0.429274',
       '1000000000', '2026-12-06T00:00:00.000Z', '5000000', '1000000', '1050000000', '100000000', 100, 'planning'
     )`,
    [objectiveId, workspaceId]
  );
  await sql(
    `insert into strategies (
       id, workspace_id, objective_id, category, allocations, operations,
       estimated_settlement, estimated_cost_usdc, estimated_delivery_seconds, verification, verified_at
     ) values ($1, $2, $3, 'hedera_local', '[]'::jsonb, '[]'::jsonb, '1000000000', '100000', 15, 'passed', $4)`,
    [strategyId, workspaceId, objectiveId, baseNowIso]
  );
  await sql(
    `insert into authorizations (
       id, workspace_id, policy_id, objective_id, strategy_id, approved_operations,
       max_amount_usdc, authorized_by, reference, expires_at, created_at
     ) values ($1, $2, $3, $4, $5, array['local-swap'], '1050000000', $6, 'auth-0705', '2026-12-06T00:00:00.000Z', $7)`,
    [authId, workspaceId, policyId, objectiveId, strategyId, userId, baseNowIso]
  );
  await sql(
    `insert into evidence_providers (
       id, workspace_id, ens_name, resolved_address, service_category, endpoint,
       authorization_status, ens_status, max_price_usdc, verified_at
     ) values ($1, $2, 'oracle.axiom.eth', '0x1111111111111111111111111111111111111111', 'liquidity', 'https://oracle.example.com/feed', 'authorized', 'resolved', '100000', $3)`,
    [providerId, workspaceId, baseNowIso]
  );

  let execSeq = 0;
  async function insertVerifiedSample({
    observedAtIso,
    estimatedOut,
    observedOut,
    networkFeeHbarBase,
    settlementSeconds,
    providerObservedOut,
    failed = false,
  }) {
    execSeq += 1;
    const execId = randomUUID();
    const txId = `0.0.100001@${1700000000 + execSeq}.000000000`;
    await sql(
      `insert into executions (id, workspace_id, objective_id, strategy_id, authorization_id, status, idempotency_key, started_at, finished_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $8)`,
      [execId, workspaceId, objectiveId, strategyId, authId, failed ? "failed" : "settled", `idem-${execSeq}`, observedAtIso]
    );
    await sql(
      `insert into execution_operations (
         workspace_id, execution_id, wallet_id, network, sequence, kind, asset_id, amount,
         idempotency_key, transaction_id, status, submitted_at, confirmed_at
       ) values ($1, $2, $3, 'hedera-testnet', 0, 'local-swap', '0.0.429274', '500000000', $4, $5, 'confirmed', $6, $6)`,
      [workspaceId, execId, walletId, `op-${execSeq}`, txId, observedAtIso]
    );

    const cohortDetail = {
      protocol: "saucerswap",
      routeKind: "local-swap",
      assetPair: "hedera-testnet::0.0.429274",
      sizeBucket: "medium",
      regime: "normal",
    };

    const settlementObsId = randomUUID();
    await sql(
      `insert into financial_observations (
         id, workspace_id, kind, execution_id, network, asset_id,
         estimated_amount, observed_amount, detail, source, verification, observed_at, created_at
       ) values ($1, $2, 'settlement_outcome', $3, 'hedera-testnet', '0.0.429274', $4, $5, $6::jsonb, 'execution_receipt', 'verified', $7, $7)`,
      [
        settlementObsId,
        workspaceId,
        execId,
        estimatedOut,
        observedOut,
        JSON.stringify({
          ...cohortDetail,
          status: failed ? "failed" : "settled",
          failed,
        }),
        observedAtIso,
      ]
    );

    const feeObsId = randomUUID();
    await sql(
      `insert into financial_observations (
         id, workspace_id, kind, execution_id, network, asset_id,
         estimated_amount, observed_amount, detail, source, verification, observed_at, created_at
       ) values ($1, $2, 'execution_cost', $3, 'hedera-testnet', 'HBAR', $4, $5, $6::jsonb, 'mirror_node', 'verified', $7, $7)`,
      [
        feeObsId,
        workspaceId,
        execId,
        networkFeeHbarBase,
        networkFeeHbarBase,
        JSON.stringify({
          ...cohortDetail,
          feeKind: "network",
          networkFeeBaseUnits: networkFeeHbarBase,
          networkFeeAssetId: "HBAR",
          status: failed ? "failed" : "settled",
          failed,
        }),
        observedAtIso,
      ]
    );

    const timeObsId = randomUUID();
    await sql(
      `insert into financial_observations (
         id, workspace_id, kind, execution_id, network, asset_id,
         estimated_seconds, observed_seconds, detail, source, verification, observed_at, created_at
       ) values ($1, $2, 'delivery_time', $3, 'hedera-testnet', '0.0.429274', 12, $4, $5::jsonb, 'execution_receipt', 'verified', $6, $6)`,
      [
        timeObsId,
        workspaceId,
        execId,
        settlementSeconds,
        JSON.stringify({
          ...cohortDetail,
          status: failed ? "failed" : "settled",
          failed,
        }),
        observedAtIso,
      ]
    );

    const providerObsId = randomUUID();
    await sql(
      `insert into financial_observations (
         id, workspace_id, kind, provider_id, network, asset_id,
         estimated_amount, observed_amount, detail, source, verification, observed_at, created_at
       ) values ($1, $2, 'evidence_reliability', $3, 'hedera-testnet', '0.0.429274', $4, $5, $6::jsonb, 'evidence_provider', 'verified', $7, $7)`,
      [
        providerObsId,
        workspaceId,
        providerId,
        estimatedOut,
        providerObservedOut,
        JSON.stringify(cohortDetail),
        observedAtIso,
      ]
    );

    return { settlementObsId, feeObsId, timeObsId, providerObsId };
  }

  // Step 0: Zero observations -> insufficient_data with honest limitations and zero updates.
  const run0 = await runAdaptiveUpdateWithAttribution(db, userId, workspaceId, null, {
    minRequiredSamples: 5,
    nowIso: baseNowIso,
  });
  assert.equal(run0.afterSnapshot.activeCalibrations.length, 0);
  assert.equal(run0.updates.length, 0);
  assert.ok(run0.afterSnapshot.limitations.some((l) => l.includes("insufficient_data")));

  // Step 1: Only 3 verified observations (< minRequiredSamples = 5) -> insufficient_data
  const batch1 = [];
  const batch1Specs = [
    { observedOut: "99920000", networkFeeHbarBase: "10000000", settlementSeconds: 10, providerObservedOut: "99850000" },
    { observedOut: "99900000", networkFeeHbarBase: "11000000", settlementSeconds: 11, providerObservedOut: "99800000" },
    { observedOut: "99880000", networkFeeHbarBase: "12000000", settlementSeconds: 13, providerObservedOut: "99750000" },
  ];
  for (let i = 0; i < batch1Specs.length; i += 1) {
    batch1.push(
      await insertVerifiedSample({
        observedAtIso: new Date(baseMs - (20 - i) * 3600_000).toISOString(),
        estimatedOut: "100000000",
        ...batch1Specs[i],
      })
    );
  }

  const run1 = await runAdaptiveUpdateWithAttribution(db, userId, workspaceId, null, {
    minRequiredSamples: 5,
    nowIso: baseNowIso,
  });

  assert.ok(run1.afterSnapshot.activeCalibrations.length >= 5);
  assert.ok(run1.afterSnapshot.activeCalibrations.every((c) => c.status === "insufficient_data" && c.pointEstimate === null));
  assert.ok(run1.afterSnapshot.limitations.some((l) => l.includes("insufficient_data")));
  assert.ok(run1.updates.every((u) => u.previousVersion === null && u.newVersion === 1 && u.status === "insufficient_data"));

  // Step 2: Insert 2 more verified observations (reaches 5 = active v2) PLUS 1 future-leaked AND 1 cross-environment observation!
  const batch2 = [];
  const batch2Specs = [
    { observedOut: "99850000", networkFeeHbarBase: "13000000", settlementSeconds: 15, providerObservedOut: "99700000" },
    { observedOut: "99830000", networkFeeHbarBase: "14000000", settlementSeconds: 16, providerObservedOut: "99650000" },
  ];
  for (let i = 0; i < batch2Specs.length; i += 1) {
    batch2.push(
      await insertVerifiedSample({
        observedAtIso: new Date(baseMs - (10 - i) * 3600_000).toISOString(),
        estimatedOut: "100000000",
        ...batch2Specs[i],
      })
    );
  }

  const futureLeakedId = randomUUID();
  const futureIso = new Date(baseMs + 2 * 3600_000).toISOString();
  await sql(
    `insert into financial_observations (
       id, workspace_id, kind, network, asset_id, detail, source, verification, observed_at, created_at
     ) values ($1, $2, 'model_calibration', 'hedera-testnet', '0.0.429274', $3::jsonb, 'execution_receipt', 'verified', $4, $4)`,
    [
      futureLeakedId,
      workspaceId,
      JSON.stringify({
        protocol: "saucerswap",
        routeKind: "local-swap",
        assetPair: "hedera-testnet::0.0.429274",
        sizeBucket: "medium",
        regime: "normal",
        metricKind: "quote_to_fill_bps",
        quoteToFillBps: 999,
      }),
      futureIso,
    ]
  );

  const crossEnvId = randomUUID();
  await sql(
    `insert into financial_observations (
       id, workspace_id, kind, network, asset_id, detail, source, verification, observed_at, created_at
     ) values ($1, $2, 'model_calibration', 'hedera-mainnet', '0.0.456858', $3::jsonb, 'execution_receipt', 'verified', $4, $4)`,
    [
      crossEnvId,
      workspaceId,
      JSON.stringify({
        environment: "mainnet",
        protocol: "saucerswap",
        routeKind: "local-swap",
        assetPair: "hedera-testnet::0.0.429274",
        sizeBucket: "medium",
        regime: "normal",
        metricKind: "quote_to_fill_bps",
        quoteToFillBps: 777,
      }),
      new Date(baseMs - 1800_000).toISOString(),
    ]
  );

  const run2 = await runAdaptiveUpdateWithAttribution(db, userId, workspaceId, run1.afterSnapshot, {
    minRequiredSamples: 5,
    nowIso: baseNowIso,
  });

  // Future-leaked and cross-environment observations must be quarantined & excluded!
  assert.ok(run2.afterSnapshot.quarantinedObservationCount >= 2);
  const run2UpdatesByMetric = Object.fromEntries(run2.updates.map((u) => [u.metricKind, u]));
  for (const metricKind of [
    "quote_to_fill_bps",
    "network_fee",
    "settlement_seconds",
    "failure_rate",
    "provider_prediction_error",
  ]) {
    const upd = run2UpdatesByMetric[metricKind];
    assert.ok(upd, `Missing update attribution for ${metricKind}`);
    assert.equal(upd.previousVersion, 1);
    assert.equal(upd.newVersion, 2);
    assert.equal(upd.status, "active");
    assert.ok(upd.deltaSummary.includes("insufficient_data -> active"));
    assert.ok(!upd.causingObservationIds.includes(futureLeakedId));
    assert.ok(!upd.causingObservationIds.includes(crossEnvId));
  }

  assert.deepEqual(
    new Set(run2UpdatesByMetric.quote_to_fill_bps.causingObservationIds),
    new Set(batch2.map((b) => b.settlementObsId))
  );
  assert.deepEqual(
    new Set(run2UpdatesByMetric.network_fee.causingObservationIds),
    new Set(batch2.map((b) => b.feeObsId))
  );
  assert.deepEqual(
    new Set(run2UpdatesByMetric.settlement_seconds.causingObservationIds),
    new Set(batch2.map((b) => b.timeObsId))
  );
  assert.deepEqual(
    new Set(run2UpdatesByMetric.provider_prediction_error.causingObservationIds),
    new Set(batch2.map((b) => b.providerObsId))
  );

  // Step 3: Add 1 verified tail-failure execution observation -> v3 active, failure_rate keeps tail failure intact!
  const tailFailure = await insertVerifiedSample({
    observedAtIso: new Date(baseMs - 600_000).toISOString(),
    estimatedOut: "100000000",
    observedOut: "0",
    networkFeeHbarBase: "15000000", // 0.15 HBAR
    settlementSeconds: 45,
    providerObservedOut: "99600000",
    failed: true,
  });

  const run3 = await runAdaptiveUpdateWithAttribution(db, userId, workspaceId, run2.afterSnapshot, {
    minRequiredSamples: 5,
    nowIso: baseNowIso,
  });

  const run3ByMetric = Object.fromEntries(run3.updates.map((u) => [u.metricKind, u]));
  const failUpd = run3ByMetric.failure_rate;
  assert.ok(failUpd, "Expected failure_rate update on tail failure");
  assert.equal(failUpd.previousVersion, 2);
  assert.equal(failUpd.newVersion, 3);
  assert.equal(failUpd.status, "active");
  assert.deepEqual(failUpd.causingObservationIds, [tailFailure.settlementObsId]);

  const afterFailCal = run3.afterSnapshot.activeCalibrations.find((c) => c.metricKind === "failure_rate");
  assert.ok(afterFailCal);
  assert.equal(afterFailCal.sampleSize, 6);
  assert.equal(afterFailCal.wilson?.successes, 1);
  assert.equal(afterFailCal.wilson?.trials, 6);
  assert.ok(Math.abs((afterFailCal.pointEstimate ?? 0) - 1 / 6) < 1e-9);

  assert.equal(run3ByMetric.network_fee.previousVersion, 2);
  assert.equal(run3ByMetric.network_fee.newVersion, 3);
  assert.deepEqual(run3ByMetric.network_fee.causingObservationIds, [tailFailure.feeObsId]);

  assert.equal(run3ByMetric.provider_prediction_error.previousVersion, 2);
  assert.equal(run3ByMetric.provider_prediction_error.newVersion, 3);
  assert.deepEqual(run3ByMetric.provider_prediction_error.causingObservationIds, [tailFailure.providerObsId]);
});
