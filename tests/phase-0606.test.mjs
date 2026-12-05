import assert from "node:assert/strict";
import test from "node:test";
import { testDb } from "./helpers/pglite.mjs";
import { loadSource } from "./helpers/test-env.mjs";

const store = await loadSource("src/lib/server/store.ts");
const adaptive = await loadSource("src/lib/server/world-adaptive.ts");
const { HEDERA_NETWORKS } = await loadSource("src/lib/networks.ts");
const { DEFAULT_FINANCIAL_POLICY } = await loadSource("src/lib/workspace-storage.ts");

const { db, sql } = await testDb();

const TESTNET_USDC = HEDERA_NETWORKS.testnet.usdcAsset.identifier;
const MAINNET_USDC = HEDERA_NETWORKS.mainnet.usdcAsset.identifier;

const owner = await store.ensureUser(db, "supabase:0606-owner");
const operator = await store.ensureUser(db, "supabase:0606-operator");
const viewer = await store.ensureUser(db, "supabase:0606-viewer");
const outsider = await store.ensureUser(db, "supabase:0606-outsider");

const policy = {
  ...DEFAULT_FINANCIAL_POLICY,
  allowedOperations: ["balance-read", "quote-discovery", "local-swap", "settlement-transfer"],
  allowedNetworks: ["hedera"],
  maxIntelligenceBudgetUsdc: 5,
  maxCapitalExpenditureUsdc: 500,
};

const wsTestnet = await store.createWorkspace(db, owner, {
  name: "Phase 06.06 Testnet",
  environment: "testnet",
  settlementAccountId: "0.0.7001",
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy,
});

const wsMainnet = await store.createWorkspace(db, owner, {
  name: "Phase 06.06 Mainnet",
  environment: "mainnet",
  settlementAccountId: "0.0.8001",
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy,
});

const wsQuarantine = await store.createWorkspace(db, owner, {
  name: "Phase 06.06 Quarantine",
  environment: "testnet",
  settlementAccountId: "0.0.7002",
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy,
});

const wsLineage = await store.createWorkspace(db, owner, {
  name: "Phase 06.06 Lineage",
  environment: "testnet",
  settlementAccountId: "0.0.7003",
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy,
});

await sql(
  "insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'operator'), ($1, $3, 'viewer')",
  [wsLineage.id, operator, viewer]
);
await sql(
  "insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'viewer')",
  [wsTestnet.id, viewer]
);

async function seedExecutionChain(ws, environment, network, accountId, assetId, suffix, confirmed) {
  const [{ id: policyId }] = (
    await sql("select id from financial_policies where workspace_id = $1 order by version desc limit 1", [ws.id])
  ).rows;
  const [{ id: walletId }] = (
    await sql(
      `insert into wallets (workspace_id, environment, network, address, role)
       values ($1, $2, $3, $4, 'settlement')
       on conflict (workspace_id, network, address) do update set address = excluded.address
       returning id`,
      [ws.id, environment, network, accountId]
    )
  ).rows;
  const [{ id: objectiveId }] = (
    await sql(
      `insert into objectives (
         workspace_id, network, name, destination_account_id, asset_id, target_amount, deadline,
         max_execution_cost_usdc, max_intelligence_budget_usdc, max_capital_expenditure_usdc,
         min_treasury_reserve_usdc, max_slippage_bps, status
       ) values ($1, $2, $3, $4, $5, 10000000, now() + interval '1 day', 1000000, 1000000, 50000000, 0, 50, 'executing')
       returning id`,
      [ws.id, network, `Obj-${suffix}`, accountId, assetId]
    )
  ).rows;
  const [{ id: strategyId }] = (
    await sql(
      `insert into strategies (workspace_id, objective_id, category, allocations, operations, estimated_settlement, estimated_cost_usdc)
       values ($1, $2, 'hedera_local', '[]', '[]', 10000000, 100000) returning id`,
      [ws.id, objectiveId]
    )
  ).rows;
  const [{ id: authorizationId }] = (
    await sql(
      `insert into authorizations (workspace_id, policy_id, objective_id, strategy_id, approved_operations, max_amount_usdc, authorized_by, reference, expires_at)
       values ($1, $2, $3, $4, array['local-swap'], 50000000, $5, $6, now() + interval '1 day') returning id`,
      [ws.id, policyId, objectiveId, strategyId, owner, `auth-${suffix}`]
    )
  ).rows;
  const [{ id: executionId }] = (
    await sql(
      `insert into executions (workspace_id, objective_id, strategy_id, authorization_id, status, idempotency_key)
       values ($1, $2, $3, $4, $5, $6) returning id`,
      [ws.id, objectiveId, strategyId, authorizationId, confirmed ? "settled" : "executing", `exec-${suffix}`]
    )
  ).rows;
  await sql(
    `insert into execution_operations (
       workspace_id, execution_id, wallet_id, network, sequence, kind, asset_id, amount,
       idempotency_key, transaction_id, status, confirmed_at
     ) values ($1, $2, $3, $4, 0, 'local-swap', $5, 10000000, $6, $7, $8, $9)`,
    [
      ws.id,
      executionId,
      walletId,
      network,
      assetId,
      `op-${suffix}`,
      confirmed ? `0.0.7001@1700000000.${suffix}` : null,
      confirmed ? "confirmed" : "pending",
      confirmed ? new Date("2026-01-01T00:00:00.000Z") : null,
    ]
  );
  return { executionId, policyId, objectiveId };
}

async function insertQuoteObservation({
  workspaceId,
  executionId = null,
  network,
  assetId,
  estimatedAmount = "10000000",
  observedAmount = "9990000",
  detail = {},
  observedAt,
  createdAt = observedAt,
  source = "mirror_node",
  verification = "verified",
  kind = "settlement_outcome",
}) {
  const [{ id }] = (
    await sql(
      `insert into financial_observations (
         workspace_id, kind, execution_id, network, asset_id, estimated_amount, observed_amount,
         detail, observed_at, created_at, source, verification
       ) values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12)
       returning id`,
      [
        workspaceId,
        kind,
        executionId,
        network,
        assetId,
        estimatedAmount,
        observedAmount,
        JSON.stringify(detail),
        observedAt,
        createdAt,
        source,
        verification,
      ]
    )
  ).rows;
  return id;
}

test("buildCohortKey encodes environment isolation and RBAC enforces WRITERS vs ALL_MEMBERS", async () => {
  assert.equal(adaptive.MIN_CALIBRATION_SAMPLES, 8);
  assert.equal(adaptive.MIN_HELDOUT_TOTAL_SAMPLES, 12);

  const kTest = adaptive.buildCohortKey({
    environment: "testnet",
    network: "hedera-testnet",
    protocol: "saucerswap",
    routeKind: "local-swap",
    assetPair: `hedera-testnet::HBAR->hedera-testnet::${TESTNET_USDC}`,
    sizeBucket: "small",
    regime: "normal",
  });
  const kMain = adaptive.buildCohortKey({
    environment: "mainnet",
    network: "hedera-mainnet",
    protocol: "saucerswap",
    routeKind: "local-swap",
    assetPair: `hedera-mainnet::HBAR->hedera-mainnet::${MAINNET_USDC}`,
    sizeBucket: "small",
    regime: "normal",
  });
  assert.notEqual(kTest, kMain);
  assert.ok(kTest.startsWith("testnet|hedera-testnet|"));
  assert.ok(kMain.startsWith("mainnet|hedera-mainnet|"));

  await assert.rejects(adaptive.calibrateAdaptiveWorldModel(db, viewer, wsLineage.id), { code: "forbidden" });
  await assert.rejects(adaptive.calibrateAdaptiveWorldModel(db, outsider, wsLineage.id), { code: "forbidden" });
  await assert.rejects(adaptive.getAdaptiveModelSnapshot(db, outsider, wsLineage.id), { code: "forbidden" });

  const emptySnap = await adaptive.getAdaptiveModelSnapshot(db, viewer, wsLineage.id);
  assert.equal(emptySnap.environment, "testnet");
  assert.deepEqual(emptySnap.activeCalibrations, []);
  assert.deepEqual(emptySnap.calibrationVersionMap, {});
  assert.equal(emptySnap.quarantinedObservationCount, 0);
  assert.ok(emptySnap.limitations.length > 0);
});

test("quarantine isolates unverified, user, simulation, unreconciled, env-mismatched, timestamp-inverted, and MAD outliers without mutating raw observations", async () => {
  const confirmedExec = await seedExecutionChain(
    wsQuarantine,
    "testnet",
    "hedera-testnet",
    "0.0.7002",
    TESTNET_USDC,
    "q-confirmed",
    true
  );
  const unconfirmedExec = await seedExecutionChain(
    wsQuarantine,
    "testnet",
    "hedera-testnet",
    "0.0.7002",
    TESTNET_USDC,
    "q-unconfirmed",
    false
  );

  const baseDayMs = Date.parse("2026-02-01T12:00:00.000Z");
  const cleanBps = [10, 12, 11, 9, 13, 10, 11, 12, 10];
  const commonDetail = { protocol: "saucerswap", routeKind: "local-swap", sizeBucket: "small", regime: "normal" };

  for (let i = 0; i < cleanBps.length; i += 1) {
    const ts = new Date(baseDayMs + i * 3_600_000).toISOString();
    await insertQuoteObservation({
      workspaceId: wsQuarantine.id,
      executionId: confirmedExec.executionId,
      network: "hedera-testnet",
      assetId: TESTNET_USDC,
      detail: { ...commonDetail, quoteToFillBps: cleanBps[i] },
      observedAt: ts,
    });
  }

  const nowIso = new Date(baseDayMs + 12 * 3_600_000).toISOString();
  const validTs = new Date(baseDayMs + 10 * 3_600_000).toISOString();

  // 1. Unverified
  const idUnverified = await insertQuoteObservation({
    workspaceId: wsQuarantine.id,
    executionId: confirmedExec.executionId,
    network: "hedera-testnet",
    assetId: TESTNET_USDC,
    detail: { ...commonDetail, quoteToFillBps: 500 },
    observedAt: validTs,
    verification: "unverified",
  });

  // 2. source === 'user'
  const idUser = await insertQuoteObservation({
    workspaceId: wsQuarantine.id,
    executionId: confirmedExec.executionId,
    network: "hedera-testnet",
    assetId: TESTNET_USDC,
    detail: { ...commonDetail, quoteToFillBps: 600 },
    observedAt: validTs,
    source: "user",
  });

  // 3. detail.simulation === true
  const idSim = await insertQuoteObservation({
    workspaceId: wsQuarantine.id,
    executionId: confirmedExec.executionId,
    network: "hedera-testnet",
    assetId: TESTNET_USDC,
    detail: { ...commonDetail, quoteToFillBps: 700, simulation: true },
    observedAt: validTs,
  });

  // 4. execution_id without confirmed on-chain execution_operations row
  const idUnreconciled = await insertQuoteObservation({
    workspaceId: wsQuarantine.id,
    executionId: unconfirmedExec.executionId,
    network: "hedera-testnet",
    assetId: TESTNET_USDC,
    detail: { ...commonDetail, quoteToFillBps: 800 },
    observedAt: validTs,
    verification: "unverified",
  });

  // 5. environment_mismatch (mainnet network inside testnet workspace)
  const idEnvMismatch = await insertQuoteObservation({
    workspaceId: wsQuarantine.id,
    executionId: confirmedExec.executionId,
    network: "hedera-mainnet",
    assetId: MAINNET_USDC,
    detail: { ...commonDetail, quoteToFillBps: 15, environment: "mainnet" },
    observedAt: validTs,
  });

  // 6. timestamp_inversion (observed_at > created_at + 60s and future)
  const idTsInversion = await insertQuoteObservation({
    workspaceId: wsQuarantine.id,
    executionId: confirmedExec.executionId,
    network: "hedera-testnet",
    assetId: TESTNET_USDC,
    detail: { ...commonDetail, quoteToFillBps: 15 },
    observedAt: new Date(baseDayMs + 24 * 3_600_000).toISOString(),
    createdAt: validTs,
  });

  // 7. MAD statistical_anomaly outlier (verified, reconciled, valid timestamp, extreme value 4500 bps)
  const idMadOutlier = await insertQuoteObservation({
    workspaceId: wsQuarantine.id,
    executionId: confirmedExec.executionId,
    network: "hedera-testnet",
    assetId: TESTNET_USDC,
    detail: { ...commonDetail, quoteToFillBps: 4500 },
    observedAt: validTs,
  });

  const beforeObsCount = (
    await sql("select count(*)::int as cnt from financial_observations where workspace_id = $1", [wsQuarantine.id])
  ).rows[0].cnt;

  const snap = await adaptive.calibrateAdaptiveWorldModel(db, owner, wsQuarantine.id, {
    metricKinds: ["quote_to_fill_bps"],
    nowIso,
  });

  // Second call tests ON CONFLICT (workspace_id, observation_id) DO NOTHING idempotency.
  await adaptive.calibrateAdaptiveWorldModel(db, owner, wsQuarantine.id, {
    metricKinds: ["quote_to_fill_bps"],
    nowIso,
  });

  const afterObsCount = (
    await sql("select count(*)::int as cnt from financial_observations where workspace_id = $1", [wsQuarantine.id])
  ).rows[0].cnt;
  assert.equal(afterObsCount, beforeObsCount, "raw financial_observations must stay completely intact");

  const qRows = (
    await sql("select observation_id, reason_code from observation_quarantine where workspace_id = $1", [wsQuarantine.id])
  ).rows;
  const reasonById = new Map(qRows.map((r) => [r.observation_id, r.reason_code]));

  assert.equal(qRows.length, 7);
  assert.equal(reasonById.get(idUnverified), "missing_provenance");
  assert.equal(reasonById.get(idUser), "missing_provenance");
  assert.equal(reasonById.get(idSim), "simulation_record");
  assert.equal(reasonById.get(idUnreconciled), "unreconciled_execution");
  assert.equal(reasonById.get(idEnvMismatch), "environment_mismatch");
  assert.equal(reasonById.get(idTsInversion), "timestamp_inversion");
  assert.equal(reasonById.get(idMadOutlier), "statistical_anomaly");

  assert.equal(snap.quarantinedObservationCount, 7);
  assert.equal(snap.activeCalibrations.length, 1);
  const qtf = snap.activeCalibrations[0];
  assert.equal(qtf.status, "active");
  assert.equal(qtf.sampleSize, 9);
  assert.ok(qtf.pointEstimate !== null && qtf.pointEstimate < 15, "tainted/outlier values excluded from estimate");
  assert.ok(qtf.quantiles !== null && qtf.quantiles.max === 13);
});

test("testnet and mainnet cohorts stay strictly separated and insufficient_data is honest below 8 samples", async () => {
  const mainExec = await seedExecutionChain(wsMainnet, "mainnet", "hedera-mainnet", "0.0.8001", MAINNET_USDC, "m-iso", true);

  const baseMs = Date.parse("2026-02-05T00:00:00.000Z");
  const detail = { protocol: "saucerswap", routeKind: "local-swap", sizeBucket: "small", regime: "normal" };

  // Insert only 5 observations across 5 distinct confirmed testnet executions (< 8) -> insufficient_data
  for (let i = 0; i < 5; i += 1) {
    const tExec = await seedExecutionChain(wsTestnet, "testnet", "hedera-testnet", "0.0.7001", TESTNET_USDC, `t-iso-${i}`, true);
    await insertQuoteObservation({
      workspaceId: wsTestnet.id,
      executionId: tExec.executionId,
      network: "hedera-testnet",
      assetId: TESTNET_USDC,
      detail: { ...detail, quoteToFillBps: 14 + i },
      observedAt: new Date(baseMs + i * 3_600_000).toISOString(),
    });
  }

  // Insert 9 observations on mainnet around 40 bps (>= 8) -> active
  for (let i = 0; i < 9; i += 1) {
    await insertQuoteObservation({
      workspaceId: wsMainnet.id,
      executionId: mainExec.executionId,
      network: "hedera-mainnet",
      assetId: MAINNET_USDC,
      detail: { ...detail, quoteToFillBps: 38 + (i % 5) },
      observedAt: new Date(baseMs + i * 3_600_000).toISOString(),
    });
  }

  const nowIso = new Date(baseMs + 10 * 3_600_000).toISOString();
  const testSnap = await adaptive.calibrateAdaptiveWorldModel(db, owner, wsTestnet.id, {
    metricKinds: ["quote_to_fill_bps", "failure_rate"],
    nowIso,
  });
  const mainSnap = await adaptive.calibrateAdaptiveWorldModel(db, owner, wsMainnet.id, {
    metricKinds: ["quote_to_fill_bps"],
    nowIso,
  });

  const testQtf = testSnap.activeCalibrations.find((c) => c.metricKind === "quote_to_fill_bps");
  const testFail = testSnap.activeCalibrations.find((c) => c.metricKind === "failure_rate");
  assert.ok(testQtf && testFail);
  assert.equal(testQtf.status, "insufficient_data");
  assert.equal(testQtf.sampleSize, 5);
  assert.equal(testQtf.pointEstimate, null);
  assert.equal(testQtf.quantiles, null);
  assert.ok(testQtf.limitations.some((l) => l.includes("Insufficient")));

  assert.equal(testFail.status, "insufficient_data");
  assert.equal(testFail.pointEstimate, null);
  assert.equal(testFail.wilson, null);

  // Add 3 more distinct confirmed testnet executions (including 2 explicit failures) -> reaches 8 Bernoulli trials
  for (let i = 5; i < 8; i += 1) {
    const tExec = await seedExecutionChain(wsTestnet, "testnet", "hedera-testnet", "0.0.7001", TESTNET_USDC, `t-iso-${i}`, true);
    await insertQuoteObservation({
      workspaceId: wsTestnet.id,
      executionId: tExec.executionId,
      network: "hedera-testnet",
      assetId: TESTNET_USDC,
      detail: { ...detail, quoteToFillBps: 15, failed: i >= 6 },
      observedAt: new Date(baseMs + i * 3_600_000).toISOString(),
    });
  }

  const testSnap8 = await adaptive.calibrateAdaptiveWorldModel(db, owner, wsTestnet.id, {
    metricKinds: ["failure_rate"],
    nowIso,
  });
  const activeFail = testSnap8.activeCalibrations.find((c) => c.metricKind === "failure_rate");
  assert.ok(activeFail);
  assert.equal(activeFail.status, "active");
  assert.equal(activeFail.sampleSize, 8);
  assert.equal(activeFail.quantiles, null);
  assert.ok(activeFail.wilson !== null);
  assert.equal(activeFail.wilson.successes, 2);
  assert.equal(activeFail.wilson.trials, 8);
  assert.equal(activeFail.pointEstimate, 0.25);

  // Mainnet cohort stays completely isolated from testnet
  const mainQtf = mainSnap.activeCalibrations[0];
  assert.equal(mainSnap.environment, "mainnet");
  assert.ok(mainQtf.cohortKey.startsWith("mainnet|hedera-mainnet|"));
  assert.notEqual(mainQtf.cohortKey, testQtf.cohortKey);
  assert.ok(mainQtf.pointEstimate !== null && mainQtf.pointEstimate > 35 && mainQtf.pointEstimate < 45);
});

test("chronological held-out split enforces 1.05x degradation guard and getDecisionCalibrationLineage reproduces historical snapshot versions", async () => {
  const exec = await seedExecutionChain(wsLineage, "testnet", "hedera-testnet", "0.0.7003", TESTNET_USDC, "lin-1", true);
  const startMs = Date.parse("2026-03-01T00:00:00.000Z");
  const dayMs = 24 * 3_600_000;
  const detail = { protocol: "saucerswap", routeKind: "local-swap", sizeBucket: "medium", regime: "normal" };

  // Phase 1: 8 baseline observations -> v1 active around ~12.8 bps
  const v1Values = [5, 10, 15, 20, 5, 10, 15, 20];
  for (let i = 0; i < v1Values.length; i += 1) {
    await insertQuoteObservation({
      workspaceId: wsLineage.id,
      executionId: exec.executionId,
      network: "hedera-testnet",
      assetId: TESTNET_USDC,
      detail: { ...detail, quoteToFillBps: v1Values[i] },
      observedAt: new Date(startMs + i * dayMs).toISOString(),
    });
  }

  const snap1 = await adaptive.calibrateAdaptiveWorldModel(db, operator, wsLineage.id, {
    metricKinds: ["quote_to_fill_bps"],
    recencyHalfLifeHours: 48,
    nowIso: new Date(startMs + 8 * dayMs).toISOString(),
  });
  const v1 = snap1.activeCalibrations[0];
  assert.equal(v1.version, 1);
  assert.equal(v1.status, "active");
  assert.ok(v1.pointEstimate !== null && v1.pointEstimate > 10 && v1.pointEstimate < 16);

  // Freeze a decision snapshot referencing v1
  const [{ id: snapshot1Id }] = (
    await sql(
      `insert into world_model_snapshots (
         workspace_id, environment, objective_id, revision_hash, policy_version,
         calibration_version_refs, state_summary, inconsistencies, captured_at
       ) values ($1, 'testnet', $2, $3, 1, $4::jsonb, '{}'::jsonb, '[]'::jsonb, $5)
       returning id`,
      [
        wsLineage.id,
        exec.objectiveId,
        "a".repeat(64),
        JSON.stringify(snap1.calibrationVersionMap),
        new Date(startMs + 8 * dayMs).toISOString(),
      ]
    )
  ).rows;

  // Phase 2: Add 8 observations (4 drifted in train [28,30,32,34], 4 reverted in held-out [10,12,10,11]) -> triggers rejected_degraded!
  const v2Extra = [28, 30, 32, 34, 10, 12, 10, 11];
  for (let i = 0; i < v2Extra.length; i += 1) {
    await insertQuoteObservation({
      workspaceId: wsLineage.id,
      executionId: exec.executionId,
      network: "hedera-testnet",
      assetId: TESTNET_USDC,
      detail: { ...detail, quoteToFillBps: v2Extra[i] },
      observedAt: new Date(startMs + (8 + i) * dayMs).toISOString(),
    });
  }

  const snap2 = await adaptive.calibrateAdaptiveWorldModel(db, operator, wsLineage.id, {
    metricKinds: ["quote_to_fill_bps"],
    recencyHalfLifeHours: 48,
    nowIso: new Date(startMs + 16 * dayMs).toISOString(),
  });

  // Active calibration MUST still be v1
  assert.equal(snap2.activeCalibrations[0].version, 1);
  assert.equal(snap2.activeCalibrations[0].status, "active");
  assert.equal(snap2.calibrationVersionMap[`${v1.cohortKey}::quote_to_fill_bps`], 1);
  assert.ok(snap2.limitations.some((l) => l.includes("kept prior active v1")));

  // Inspect DB row for v2 to confirm rejected_degraded + held_out_metrics persistence
  const dbRows2 = (
    await sql(
      "select version, status, held_out_metrics, previous_version_id from world_model_calibrations where workspace_id = $1 and cohort_key = $2 order by version asc",
      [wsLineage.id, v1.cohortKey]
    )
  ).rows;
  assert.equal(dbRows2.length, 2);
  assert.equal(dbRows2[0].status, "active");
  assert.equal(dbRows2[1].version, 2);
  assert.equal(dbRows2[1].status, "rejected_degraded");
  assert.equal(dbRows2[1].previous_version_id, v1.calibrationId);
  assert.equal(dbRows2[1].held_out_metrics.evaluatedCount, 4);
  assert.equal(dbRows2[1].held_out_metrics.improvedOrEqual, false);
  assert.ok(dbRows2[1].held_out_metrics.candidateMaeOrBrier > dbRows2[1].held_out_metrics.baselineMaeOrBrier * 1.05);

  // Phase 3: Persistent regime shift where train and held-out both stabilize near 30 bps -> v3 supersedes v1!
  const v3Extra = [30, 31, 29, 30, 30, 31, 29, 30];
  for (let i = 0; i < v3Extra.length; i += 1) {
    await insertQuoteObservation({
      workspaceId: wsLineage.id,
      executionId: exec.executionId,
      network: "hedera-testnet",
      assetId: TESTNET_USDC,
      detail: { ...detail, quoteToFillBps: v3Extra[i] },
      observedAt: new Date(startMs + (16 + i) * dayMs).toISOString(),
    });
  }

  const snap3 = await adaptive.calibrateAdaptiveWorldModel(db, operator, wsLineage.id, {
    metricKinds: ["quote_to_fill_bps"],
    recencyHalfLifeHours: 48,
    nowIso: new Date(startMs + 24 * dayMs).toISOString(),
  });
  const v3 = snap3.activeCalibrations[0];
  assert.equal(v3.version, 3);
  assert.equal(v3.status, "active");
  assert.equal(v3.sampleSize, 24);
  assert.ok(v3.heldOutEvaluation !== null && v3.heldOutEvaluation.improvedOrEqual === true);
  assert.ok(v3.pointEstimate !== null && v3.pointEstimate > 25);

  // Reproducing decision lineage for snap1 MUST return exact historical v1 (now superseded), NOT v3
  const lineage1 = await adaptive.getDecisionCalibrationLineage(db, viewer, wsLineage.id, snapshot1Id);
  assert.equal(lineage1.snapshotId, snapshot1Id);
  assert.equal(lineage1.policyVersion, 1);
  assert.equal(lineage1.calibrations.length, 1);
  assert.equal(lineage1.calibrations[0].calibrationId, v1.calibrationId);
  assert.equal(lineage1.calibrations[0].version, 1);
  assert.equal(lineage1.calibrations[0].status, "superseded");
  assert.equal(lineage1.calibrations[0].sampleSize, 8);
  assert.equal(lineage1.calibrations[0].pointEstimate, v1.pointEstimate);
});
