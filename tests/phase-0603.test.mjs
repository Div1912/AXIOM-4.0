import assert from "node:assert/strict";
import test from "node:test";
import { PrivateKey } from "@hiero-ledger/sdk";
import { testDb } from "./helpers/pglite.mjs";
import { loadSource } from "./helpers/test-env.mjs";

const store = await loadSource("src/lib/server/store.ts");
const math = await loadSource("src/lib/server/world-model-math.ts");
const uncertainty = await loadSource("src/lib/server/world-uncertainty.ts");
const { HEDERA_NETWORKS, UNICHAIN_PROTOCOL_CONTRACTS } = await loadSource("src/lib/networks.ts");
const { DEFAULT_FINANCIAL_POLICY } = await loadSource("src/lib/workspace-storage.ts");

const { db, sql } = await testDb();

const TESTNET_USDC = HEDERA_NETWORKS.testnet.usdcAsset.identifier;
const MAINNET_USDC = HEDERA_NETWORKS.mainnet.usdcAsset.identifier;
const UNICHAIN_SEPOLIA_USDC = UNICHAIN_PROTOCOL_CONTRACTS["unichain-sepolia"].usdc;

const owner = await store.ensureUser(db, "supabase:p603-owner");
const outsider = await store.ensureUser(db, "supabase:p603-outsider");

async function verifyHederaWallet(userId, network, accountId) {
  const key = PrivateKey.generateED25519();
  const challenge = await store.createWalletChallenge(db, userId, { network, accountId, domain: "axiom.test" });
  const signature = Buffer.from(
    key.sign(Buffer.from(`\x19Hedera Signed Message:\n${challenge.message.length}${challenge.message}`))
  ).toString("hex");
  await store.verifyWalletChallenge(db, userId, { challengeId: challenge.id, signature }, async () => ({
    _type: "ED25519",
    key: key.publicKey.toStringRaw(),
  }));
}

const basePolicy = {
  ...DEFAULT_FINANCIAL_POLICY,
  maxExecutionCostUsdc: 5,
  maxIntelligenceBudgetUsdc: 5,
  maxCapitalExpenditureUsdc: 500,
  minTreasuryReserveUsdc: 10,
  maxSlippageBps: 400,
  allowCrossChainFunding: true,
};

await verifyHederaWallet(owner, "hedera-testnet", "0.0.8101");
const wsTest = await store.createWorkspace(db, owner, {
  name: "Phase 06.03 Testnet",
  environment: "testnet",
  settlementAccountId: "0.0.8101",
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy: basePolicy,
});
const walletTest = await store.addWorkspaceWallet(db, owner, wsTest.id, {
  network: "hedera-testnet",
  address: "0.0.8101",
  role: "settlement",
});
const walletUnichainTest = await store.addWorkspaceWallet(db, owner, wsTest.id, {
  network: "unichain-sepolia",
  address: "0x1111111111111111111111111111111111111111",
  role: "read_only",
});

await verifyHederaWallet(owner, "hedera-mainnet", "0.0.8201");
const wsMain = await store.createWorkspace(db, owner, {
  name: "Phase 06.03 Mainnet",
  environment: "mainnet",
  settlementAccountId: "0.0.8201",
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy: basePolicy,
});
const walletMain = await store.addWorkspaceWallet(db, owner, wsMain.id, {
  network: "hedera-mainnet",
  address: "0.0.8201",
  role: "settlement",
});

const constraints = {
  maxExecutionCostUsdc: 3,
  maxIntelligenceBudgetUsdc: 2,
  maxCapitalExpenditureUsdc: 500,
  maxSlippageBps: 400,
  minTreasuryReserveUsdc: 10,
  allowCrossChainFunding: true,
  requireHumanApproval: true,
  allowedFundingSources: ["hedera_local", "cross_chain"],
  allowedFundingNetworks: ["hedera", "unichain"],
  allowedFundingAssets: ["USDC", "HBAR"],
  executionRestrictions: "",
};

const baseMs = Date.now();
const nowIso = new Date(baseMs).toISOString();
const deadlineIso = new Date(baseMs + 3_600_000).toISOString();

const objectiveTest = await store.createObjective(db, owner, wsTest.id, {
  name: "Testnet Settlement Target",
  destinationAccountId: "0.0.8101",
  asset: "USDC",
  targetAmount: "100000000",
  deadline: deadlineIso,
  constraints,
});

const objectiveMain = await store.createObjective(db, owner, wsMain.id, {
  name: "Mainnet Settlement Target",
  destinationAccountId: "0.0.8201",
  asset: "USDC",
  targetAmount: "100000000",
  deadline: deadlineIso,
  constraints,
});

const hederaUsdcTest = math.resolveAssetIdentity("hedera-testnet", TESTNET_USDC);
const hederaHbarTest = math.resolveAssetIdentity("hedera-testnet", "HBAR");
const unichainUsdcTest = math.resolveAssetIdentity("unichain-sepolia", UNICHAIN_SEPOLIA_USDC);

function makeStateSnapshot({ availableUsdc = "1000000000", availableHbar = "100000000000", objectiveOverride = null } = {}) {
  const obj = objectiveOverride ?? {
    ...objectiveTest,
    maxExecutionCostUsdc: "3000000",
    maxCapitalExpenditureUsdc: "500000000",
    minTreasuryReserveUsdc: "10000000",
    maxSlippageBps: 400,
    deadline: deadlineIso,
  };
  return {
    snapshotId: "snap-1",
    revisionHash: "a".repeat(64),
    workspaceId: wsTest.id,
    environment: "testnet",
    capturedAt: nowIso,
    settlementNetwork: "hedera-testnet",
    settlementAsset: hederaUsdcTest,
    policy: {
      id: "pol-1",
      workspaceId: wsTest.id,
      createdAt: nowIso,
      version: 1,
      maxPerOperationUsdc: "500000000",
      maxDailySpendUsdc: "1000000000",
      maxCapitalExpenditureUsdc: "500000000",
      maxExecutionCostUsdc: "3000000",
      maxIntelligenceBudgetUsdc: "5000000",
      minTreasuryReserveUsdc: "10000000",
      maxSlippageBps: 400,
      requireHumanApproval: true,
      allowedNetworks: ["hedera-testnet", "unichain-sepolia"],
      allowedOperations: ["local-swap", "settlement-transfer", "cross-chain-transfer"],
      permissions: {},
      boundAccountId: "0.0.8101",
      createdBy: owner,
    },
    ledgers: [
      {
        asset: hederaUsdcTest,
        walletId: walletTest.id,
        walletAddress: "0.0.8101",
        walletRole: "settlement",
        observedTotal: availableUsdc,
        availableCapital: availableUsdc,
        reservedCapital: "0",
        committedCapital: "0",
        inFlightCapital: "0",
        finalizedCapital: "0",
        tokenAssociated: true,
        allowances: {},
        meta: {
          epistemic: availableUsdc === null ? "unknown" : "observed",
          source: "mirror_node",
          observedAt: nowIso,
          freshness: "fresh",
          ageMs: 1000,
          verified: availableUsdc !== null,
          blockOrConsensusRef: "1764957600.000000000",
        },
      },
      {
        asset: hederaHbarTest,
        walletId: walletTest.id,
        walletAddress: "0.0.8101",
        walletRole: "settlement",
        observedTotal: availableHbar,
        availableCapital: availableHbar,
        reservedCapital: "0",
        committedCapital: "0",
        inFlightCapital: "0",
        finalizedCapital: "0",
        tokenAssociated: true,
        allowances: {},
        meta: {
          epistemic: availableHbar === null ? "unknown" : "observed",
          source: "mirror_node",
          observedAt: nowIso,
          freshness: "fresh",
          ageMs: 1000,
          verified: availableHbar !== null,
          blockOrConsensusRef: "1764957600.000000000",
        },
      },
      {
        asset: unichainUsdcTest,
        walletId: walletUnichainTest.id,
        walletAddress: walletUnichainTest.address,
        walletRole: "funding",
        observedTotal: availableUsdc,
        availableCapital: availableUsdc,
        reservedCapital: "0",
        committedCapital: "0",
        inFlightCapital: "0",
        finalizedCapital: "0",
        tokenAssociated: true,
        allowances: {},
        meta: {
          epistemic: availableUsdc === null ? "unknown" : "observed",
          source: "rpc",
          observedAt: nowIso,
          freshness: "fresh",
          ageMs: 1000,
          verified: availableUsdc !== null,
          blockOrConsensusRef: "100",
        },
      },
    ],
    settlementTotals: {
      observedBalance: availableUsdc,
      availableCapital: availableUsdc,
      reservedCapital: "0",
      committedCapital: "0",
      inFlightIncomingExcluded: "0",
      finalizedCapital: "0",
      epistemic: availableUsdc === null ? "unknown" : "observed",
    },
    obligations: [],
    objectives: [obj],
    pendingOperationsCount: 0,
    pendingCrossChainCount: 0,
    activeAuthorizationsCount: 0,
    networkAvailability: {
      "hedera-testnet": { status: "available", detail: "ok" },
      "unichain-sepolia": { status: "available", detail: "ok" },
      "hedera-mainnet": { status: "available", detail: "ok" },
      "unichain-mainnet": { status: "available", detail: "ok" },
    },
    inconsistencies: [],
  };
}

function makeCandidate(overrides = {}) {
  return {
    routeId: "route-hedera-saucerswap",
    category: "hedera_local",
    protocols: ["saucerswap-v2"],
    operations: ["local-swap"],
    sourceAsset: hederaHbarTest,
    destinationAsset: hederaUsdcTest,
    mode: "exact_input",
    requestedAmount: "5000000000",
    spotReferenceOut: "100000000",
    executableAmountIn: "5000000000",
    executableExpectedOut: "105000000",
    executableMinOut: "96000000",
    priceImpactBps: 50,
    maxSlippageBps: 400,
    poolReserves: { reserveIn: "1000000000000", reserveOut: "25000000000" },
    minimumTransactionAmount: "1000000",
    approvalRequired: false,
    associationSatisfied: true,
    destinationCompatible: true,
    estimatedSettlementSeconds: 5,
    quotedAt: nowIso,
    expiresAt: new Date(baseMs + 600_000).toISOString(),
    costs: {
      protocolFeeBaseUnits: "150000",
      protocolFeeAsset: hederaUsdcTest,
      networkFeeBaseUnits: "10000000",
      networkFeeAsset: hederaHbarTest,
      bridgeFeeBaseUnits: "0",
      bridgeFeeAsset: null,
      totalEstimatedCostUsdc: "500000",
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
    primaryStatus: "recoverable",
    blockers: [],
    epistemic: "observed",
    ...overrides,
  };
}

function makeLiquiditySnapshot(candidates = [makeCandidate()]) {
  return {
    workspaceId: wsTest.id,
    environment: "testnet",
    objectiveId: objectiveTest.id,
    evaluatedAt: nowIso,
    targetAsset: hederaUsdcTest,
    requiredAmount: "100000000",
    candidates,
    limitations: [],
  };
}

let seqCounter = 0;
async function insertObservationWithExecution({
  workspaceId,
  objectiveId,
  walletId,
  network,
  assetId,
  kind = "settlement_outcome",
  estimatedAmount = "100000000",
  observedAmount = "99800000",
  observedSeconds = 5,
  verification = "verified",
  execStatus = "settled",
  detail = { protocol: "saucerswap-v2", sizeBucket: "small" },
  quarantineReason = null,
}) {
  seqCounter++;
  const [{ id: strategyId }] = (
    await sql(
      `insert into strategies (workspace_id, objective_id, category, allocations, operations, estimated_settlement, estimated_cost_usdc)
       values ($1, $2, 'hedera_local', '[]', '[]', $3, 500000) returning id`,
      [workspaceId, objectiveId, estimatedAmount ?? "100000000"]
    )
  ).rows;
  const [{ id: policyId }] = (
    await sql("select id from financial_policies where workspace_id = $1 order by version desc limit 1", [workspaceId])
  ).rows;
  const [{ id: authId }] = (
    await sql(
      `insert into authorizations (workspace_id, policy_id, objective_id, strategy_id, approved_operations, max_amount_usdc, authorized_by, reference, expires_at)
       values ($1, $2, $3, $4, '{local-swap}', 500000000, $5, $6, now() + interval '2 hours') returning id`,
      [workspaceId, policyId, objectiveId, strategyId, owner, `ref-p603-${seqCounter}`]
    )
  ).rows;
  const [{ id: executionId }] = (
    await sql(
      `insert into executions (workspace_id, objective_id, strategy_id, authorization_id, status, idempotency_key)
       values ($1, $2, $3, $4, $5, $6) returning id`,
      [workspaceId, objectiveId, strategyId, authId, execStatus, `idem-p603-${seqCounter}`]
    )
  ).rows;
  await sql(
    `insert into execution_operations (workspace_id, execution_id, wallet_id, network, sequence, kind, asset_id, amount, idempotency_key, transaction_id, status)
     values ($1, $2, $3, $4, 0, 'local-swap', $5, 1000000, $7, $6, 'confirmed')`,
    [workspaceId, executionId, walletId, network, assetId, `0.0.8101@1764957600.${String(seqCounter).padStart(9, "0")}`, `op-idem-p603-${seqCounter}`]
  );

  const [{ id: obsId }] = (
    await sql(
      `insert into financial_observations (workspace_id, kind, execution_id, network, asset_id, estimated_amount, observed_amount, observed_seconds, detail, observed_at, source, verification)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, now() - ($10 * interval '1 minute'), 'mirror_node', $11) returning id`,
      [workspaceId, kind, executionId, network, assetId, estimatedAmount, observedAmount, observedSeconds, JSON.stringify(detail), seqCounter, verification]
    )
  ).rows;

  if (quarantineReason) {
    const env = network.endsWith("mainnet") ? "mainnet" : "testnet";
    await sql(
      `insert into observation_quarantine (workspace_id, observation_id, environment, reason_code, detail)
       values ($1, $2, $3, $4, '{"note":"quarantined in test"}')`,
      [workspaceId, obsId, env, quarantineReason]
    );
  }
  return { executionId, obsId };
}

test("exact Wilson intervals match analytical bounds for 0/0, 0/15, 3/20, and 20/20", () => {
  const w00 = math.computeWilsonInterval(0, 0, 0.95);
  assert.deepEqual(w00, {
    successes: 0,
    trials: 0,
    pointEstimate: null,
    lower: 0,
    upper: 1,
    confidenceLevel: 0.95,
  });

  const w015 = math.computeWilsonInterval(0, 15, 0.95);
  assert.equal(w015.pointEstimate, 0);
  assert.equal(w015.lower, 0);
  assert.ok(Math.abs(w015.upper - 0.20388) < 1e-3);

  const w320 = math.computeWilsonInterval(3, 20, 0.95);
  assert.equal(w320.pointEstimate, 0.15);
  assert.ok(Math.abs(w320.lower - 0.0524) < 1e-3);
  assert.ok(Math.abs(w320.upper - 0.3604) < 1e-3);

  const w2020 = math.computeWilsonInterval(20, 20, 0.95);
  assert.equal(w2020.pointEstimate, 1);
  assert.equal(w2020.upper, 1);
  assert.ok(Math.abs(w2020.lower - 0.8389) < 1e-3);
});

test("insufficient sample conservative fallback activates below minRequiredSamples without fabricating quantiles", async () => {
  assert.equal(uncertainty.DEFAULT_MIN_EMPIRICAL_SAMPLES, 10);

  // 0 observations -> 0/0 Wilson interval & conservative_scenario_fallback
  const state = makeStateSnapshot();
  const liquidity = makeLiquiditySnapshot([makeCandidate()]);
  const emptyRisk = await uncertainty.evaluateFinancialRisk(db, owner, wsTest.id, {
    objectiveId: objectiveTest.id,
    state,
    liquidity,
    nowIso,
  });
  assert.equal(emptyRisk.insufficientHistoryFallbackActive, true);
  assert.equal(emptyRisk.routeAssessments[0].estimationMode, "conservative_scenario_fallback");
  assert.equal(emptyRisk.routeAssessments[0].sampleSize, 0);
  assert.equal(emptyRisk.routeAssessments[0].quoteToFillBpsQuantiles, null);
  assert.equal(emptyRisk.routeAssessments[0].durationSecondsQuantiles, null);
  assert.deepEqual(emptyRisk.routeAssessments[0].failureRateWilson, {
    successes: 0,
    trials: 0,
    pointEstimate: null,
    lower: 0,
    upper: 1,
    confidenceLevel: 0.95,
  });

  // Insert 6 verified matching observations + noise that MUST be excluded (quarantined, unverified, mainnet)
  for (let i = 0; i < 6; i++) {
    await insertObservationWithExecution({
      workspaceId: wsTest.id,
      objectiveId: objectiveTest.id,
      walletId: walletTest.id,
      network: "hedera-testnet",
      assetId: TESTNET_USDC,
      observedAmount: "99500000",
      observedSeconds: 6,
    });
  }
  for (let i = 0; i < 5; i++) {
    await insertObservationWithExecution({
      workspaceId: wsTest.id,
      objectiveId: objectiveTest.id,
      walletId: walletTest.id,
      network: "hedera-testnet",
      assetId: TESTNET_USDC,
      verification: "unverified",
      observedAmount: "50000000",
    });
    await insertObservationWithExecution({
      workspaceId: wsTest.id,
      objectiveId: objectiveTest.id,
      walletId: walletTest.id,
      network: "hedera-testnet",
      assetId: TESTNET_USDC,
      quarantineReason: "statistical_anomaly",
      observedAmount: "10000000",
    });
    await insertObservationWithExecution({
      workspaceId: wsMain.id,
      objectiveId: objectiveMain.id,
      walletId: walletMain.id,
      network: "hedera-mainnet",
      assetId: MAINNET_USDC,
      observedAmount: "99900000",
    });
  }

  // Rejected/insufficient calibrations must NOT override conservative fallback
  const sparseRisk = await uncertainty.evaluateFinancialRisk(db, owner, wsTest.id, {
    objectiveId: objectiveTest.id,
    state,
    liquidity,
    calibrations: [
      {
        calibrationId: "cal-bad",
        cohortKey: "testnet:hedera-testnet:saucerswap-v2:small",
        metricKind: "quote_to_fill_bps",
        version: 1,
        status: "rejected_degraded",
        sampleSize: 25,
        minRequiredSamples: 10,
        quarantinedCount: 0,
        recencyHalfLifeHours: 72,
        pointEstimate: 10,
        lowerBound: 5,
        upperBound: 20,
        quantiles: { sampleSize: 25, min: 0, p10: 5, p25: 8, p50: 10, p75: 15, p90: 20, max: 25, unit: "bps" },
        wilson: null,
        heldOutEvaluation: null,
        assumptions: [],
        limitations: [],
        calibratedAt: nowIso,
      },
    ],
    nowIso,
  });

  const a = sparseRisk.routeAssessments[0];
  assert.equal(sparseRisk.insufficientHistoryFallbackActive, true);
  assert.equal(a.estimationMode, "conservative_scenario_fallback");
  assert.equal(a.sampleSize, 6);
  assert.equal(a.quoteToFillBpsQuantiles, null);
  assert.equal(a.durationSecondsQuantiles, null);
  assert.equal(a.failureRateWilson.trials, 6);
  assert.equal(a.failureRateWilson.successes, 0);
  assert.equal(a.failureRateWilson.pointEstimate, 0);
});

test("empirical quantiles and Wilson rates use >= 10 verified observations while isolating cohort, quarantine, and environment", async () => {
  // Add 14 more verified observations on testnet (total 20 verified matching trials, with 3 failures -> 3/20 Wilson)
  // Include multi-row execution (settlement_outcome + delivery_time sharing execution_id) and mismatched cohort rows.
  for (let i = 0; i < 14; i++) {
    const failed = i < 3;
    const obsAmt = failed ? "0" : String(100_000_000 - (i + 1) * 100_000);
    const { executionId } = await insertObservationWithExecution({
      workspaceId: wsTest.id,
      objectiveId: objectiveTest.id,
      walletId: walletTest.id,
      network: "hedera-testnet",
      assetId: TESTNET_USDC,
      estimatedAmount: "100000000",
      observedAmount: obsAmt,
      observedSeconds: null,
      execStatus: failed ? "failed" : "settled",
      detail: { protocol: "saucerswap-v2", sizeBucket: "small" },
    });
    // Add a sibling delivery_time row on the SAME execution_id (must NOT double-count trials!)
    await sql(
      `insert into financial_observations (workspace_id, kind, execution_id, network, asset_id, observed_seconds, detail, observed_at, source, verification)
       values ($1, 'delivery_time', $2, 'hedera-testnet', null, $3, '{"protocol":"saucerswap-v2","sizeBucket":"small"}', now(), 'mirror_node', 'verified')`,
      [wsTest.id, executionId, 4 + i]
    );
  }

  // Insert mismatched sizeBucket & mismatched protocol rows that MUST NOT enter small/saucerswap-v2 cohort
  await insertObservationWithExecution({
    workspaceId: wsTest.id,
    objectiveId: objectiveTest.id,
    walletId: walletTest.id,
    network: "hedera-testnet",
    assetId: TESTNET_USDC,
    observedAmount: "10000000",
    detail: { protocol: "saucerswap-v2", sizeBucket: "large" },
  });
  await insertObservationWithExecution({
    workspaceId: wsTest.id,
    objectiveId: objectiveTest.id,
    walletId: walletUnichainTest.id,
    network: "unichain-sepolia",
    assetId: UNICHAIN_SEPOLIA_USDC,
    observedAmount: "10000000",
    detail: { protocol: "uniswap-v3", sizeBucket: "small" },
  });

  const risk = await uncertainty.evaluateFinancialRisk(db, owner, wsTest.id, {
    objectiveId: objectiveTest.id,
    state: makeStateSnapshot(),
    liquidity: makeLiquiditySnapshot([makeCandidate()]),
    calibrations: [
      {
        calibrationId: "cal-active-1",
        cohortKey: "testnet:hedera-testnet:saucerswap-v2:small",
        metricKind: "network_fee",
        version: 2,
        status: "active",
        sampleSize: 20,
        minRequiredSamples: 10,
        quarantinedCount: 5,
        recencyHalfLifeHours: 72,
        pointEstimate: 450000,
        lowerBound: 400000,
        upperBound: 600000,
        quantiles: null,
        wilson: null,
        heldOutEvaluation: { evaluatedCount: 5, candidateMaeOrBrier: 0.02, baselineMaeOrBrier: 0.05, improvedOrEqual: true },
        assumptions: ["Active fee cohort applied."],
        limitations: [],
        calibratedAt: nowIso,
      },
      {
        calibrationId: "cal-cross-env",
        cohortKey: "mainnet:hedera-mainnet:saucerswap-v2:small",
        metricKind: "quote_to_fill_bps",
        version: 1,
        status: "active",
        sampleSize: 30,
        minRequiredSamples: 10,
        quarantinedCount: 0,
        recencyHalfLifeHours: 72,
        pointEstimate: 5,
        lowerBound: 1,
        upperBound: 10,
        quantiles: null,
        wilson: null,
        heldOutEvaluation: null,
        assumptions: ["Should never cross into testnet."],
        limitations: [],
        calibratedAt: nowIso,
      },
    ],
    nowIso,
  });

  assert.equal(risk.insufficientHistoryFallbackActive, false);
  const a = risk.routeAssessments[0];
  assert.equal(a.estimationMode, "empirical");
  assert.equal(a.sampleSize, 20);
  assert.equal(a.failureRateWilson.trials, 20);
  assert.equal(a.failureRateWilson.successes, 3);
  assert.equal(a.failureRateWilson.pointEstimate, 0.15);
  assert.ok(a.quoteToFillBpsQuantiles !== null);
  assert.equal(a.quoteToFillBpsQuantiles.sampleSize, 17);
  assert.equal(a.quoteToFillBpsQuantiles.unit, "bps");
  assert.equal(a.observationsUsed.length, 34);
  assert.ok(a.durationSecondsQuantiles !== null);
  assert.equal(a.durationSecondsQuantiles.sampleSize, 20);
  assert.equal(a.durationSecondsQuantiles.unit, "seconds");
  assert.ok(a.assumptions.some((line) => line.includes("Active fee cohort applied.")));
  assert.ok(!a.assumptions.some((line) => line.includes("Should never cross into testnet.")));
});

test("detectSharedRiskDependencies identifies network, bridge, liquidity_pool, and evidence_provider correlations", () => {
  const c1 = makeCandidate({ routeId: "r1", protocols: ["saucerswap-v2"] });
  const c2 = makeCandidate({ routeId: "r2", protocols: ["saucerswap-v2"] });
  const c3 = makeCandidate({
    routeId: "r3",
    category: "cross_chain",
    protocols: ["uniswap-v3", "layerzero-usdt0"],
    operations: ["uniswap-swap", "cross-chain-transfer"],
    sourceAsset: unichainUsdcTest,
    destinationAsset: hederaUsdcTest,
    poolReserves: null,
  });
  const c4 = makeCandidate({
    routeId: "r4",
    category: "cross_chain",
    protocols: ["uniswap-v4", "layerzero-usdt0"],
    operations: ["uniswap-swap", "cross-chain-transfer"],
    sourceAsset: unichainUsdcTest,
    destinationAsset: hederaUsdcTest,
    poolReserves: null,
  });

  const deps = uncertainty.detectSharedRiskDependencies([c1, c2, c3, c4], ["prov-1"]);
  const hederaNetDep = deps.find((d) => d.dependencyType === "network" && d.identifier === "hedera-testnet");
  const unichainNetDep = deps.find((d) => d.dependencyType === "network" && d.identifier === "unichain-sepolia");
  const bridgeDep = deps.find((d) => d.dependencyType === "bridge" && d.identifier === "layerzero-usdt0");
  const poolDep = deps.find((d) => d.dependencyType === "liquidity_pool");
  const provDep = deps.find((d) => d.dependencyType === "evidence_provider" && d.identifier === "prov-1");

  assert.deepEqual(hederaNetDep.affectedRouteIds, ["r1", "r2", "r3", "r4"]);
  assert.deepEqual(unichainNetDep.affectedRouteIds, ["r3", "r4"]);
  assert.deepEqual(bridgeDep.affectedRouteIds, ["r3", "r4"]);
  assert.deepEqual(poolDep.affectedRouteIds, ["r1", "r2"]);
  assert.deepEqual(provDep.affectedRouteIds, ["r1", "r2", "r3", "r4"]);
});

test("all 7 stress scenarios, exact BigInt spot-exclusion, minimax regret, and digital twin inputs behave accurately", async () => {
  const robust = makeCandidate({
    routeId: "route-robust",
    category: "hedera_local",
    protocols: ["saucerswap-v2"],
    executableAmountIn: "500000000",
    executableExpectedOut: "108000000",
    executableMinOut: "96000000",
    maxSlippageBps: 400,
    estimatedSettlementSeconds: 5,
    poolReserves: { reserveIn: "100000000000", reserveOut: "22000000000" },
    costs: {
      protocolFeeBaseUnits: "100000",
      protocolFeeAsset: hederaUsdcTest,
      networkFeeBaseUnits: "10000000",
      networkFeeAsset: hederaHbarTest,
      bridgeFeeBaseUnits: "0",
      bridgeFeeAsset: null,
      totalEstimatedCostUsdc: "400000",
    },
  });

  const fragile = makeCandidate({
    routeId: "route-fragile",
    category: "cross_chain",
    protocols: ["uniswap-v3", "layerzero-usdt0"],
    operations: ["uniswap-swap", "cross-chain-transfer"],
    sourceAsset: unichainUsdcTest,
    destinationAsset: hederaUsdcTest,
    requestedAmount: "100000000",
    executableAmountIn: "101000000",
    executableExpectedOut: "100500000",
    executableMinOut: "99500000",
    maxSlippageBps: 100,
    priceImpactBps: 150,
    poolReserves: null,
    estimatedSettlementSeconds: 1800,
    costs: {
      protocolFeeBaseUnits: "500000",
      protocolFeeAsset: unichainUsdcTest,
      networkFeeBaseUnits: "500000",
      networkFeeAsset: unichainUsdcTest,
      bridgeFeeBaseUnits: "1000000",
      bridgeFeeAsset: hederaUsdcTest,
      totalEstimatedCostUsdc: "2000000",
    },
  });

  const spotOnly = makeCandidate({
    routeId: "route-spot-only",
    executableAmountIn: null,
    executableExpectedOut: null,
    executableMinOut: null,
    spotReferenceOut: "100000000",
    primaryStatus: "unavailable",
  });

  const state = makeStateSnapshot();
  const liquidity = makeLiquiditySnapshot([robust, fragile, spotOnly]);
  const risk = await uncertainty.evaluateFinancialRisk(db, owner, wsTest.id, {
    objectiveId: objectiveTest.id,
    state,
    liquidity,
    minRequiredSamples: 100, // keep conservative scenario fallback active for deterministic scenario check
    nowIso,
  });

  const robustEval = risk.routeAssessments.find((r) => r.routeId === "route-robust");
  const fragileEval = risk.routeAssessments.find((r) => r.routeId === "route-fragile");
  const spotEval = risk.routeAssessments.find((r) => r.routeId === "route-spot-only");

  assert.deepEqual(
    robustEval.scenarios.map((s) => s.scenarioId),
    [
      "liquidity_deterioration",
      "increased_fees",
      "adverse_price_movement",
      "delayed_settlement",
      "network_interruption",
      "evidence_failure",
      "partial_capital_availability",
    ]
  );

  assert.equal(robustEval.robustFeasible, true);
  assert.equal(fragileEval.robustFeasible, false);
  assert.equal(spotEval.robustFeasible, false);

  // Spot-only candidate must NEVER pass any scenario or treat spotReferenceOut as executable liquidity
  for (const s of spotEval.scenarios) {
    assert.equal(s.feasibleUnderScenario, false);
    assert.equal(s.shortfallUnderScenario, "100000000");
  }

  // Fragile route triggers increased_fees cap (> 3,000,000), delayed_settlement (> 3600s deadline), and adverse_price_movement revert
  const fragileFee = fragileEval.scenarios.find((s) => s.scenarioId === "increased_fees");
  const fragileDelay = fragileEval.scenarios.find((s) => s.scenarioId === "delayed_settlement");
  const fragileAdv = fragileEval.scenarios.find((s) => s.scenarioId === "adverse_price_movement");
  assert.equal(fragileFee.feasibleUnderScenario, false);
  assert.equal(fragileDelay.violatesDeadline, true);
  assert.equal(fragileDelay.feasibleUnderScenario, false);
  assert.equal(fragileAdv.feasibleUnderScenario, false);

  // Minimax worst-case regret strictly prefers route-robust over route-fragile and route-spot-only
  assert.equal(robustEval.minimaxWorstCaseRegretUsdc, "0");
  assert.ok(BigInt(fragileEval.minimaxWorstCaseRegretUsdc) > BigInt(robustEval.minimaxWorstCaseRegretUsdc));
  assert.ok(BigInt(spotEval.minimaxWorstCaseRegretUsdc) >= BigInt("100000000"));

  // Evidence failure blocks robustFeasible when evidenceValid = false
  const invalidEvidenceRisk = await uncertainty.evaluateFinancialRisk(db, owner, wsTest.id, {
    objectiveId: objectiveTest.id,
    state,
    liquidity: makeLiquiditySnapshot([robust]),
    evidenceValid: false,
    nowIso,
  });
  assert.equal(invalidEvidenceRisk.routeAssessments[0].robustFeasible, false);
  assert.equal(
    invalidEvidenceRisk.routeAssessments[0].scenarios.find((s) => s.scenarioId === "evidence_failure").feasibleUnderScenario,
    false
  );

  // Unobserved capital stays null (never coerced to "0") and blocks partial_capital_availability
  const unobservedRisk = await uncertainty.evaluateFinancialRisk(db, owner, wsTest.id, {
    objectiveId: objectiveTest.id,
    state: makeStateSnapshot({ availableUsdc: null, availableHbar: null }),
    liquidity: makeLiquiditySnapshot([robust]),
    nowIso,
  });
  const partialCap = unobservedRisk.routeAssessments[0].scenarios.find((s) => s.scenarioId === "partial_capital_availability");
  assert.equal(partialCap.conservativeSettlementOut, null);
  assert.equal(partialCap.feasibleUnderScenario, false);

  // Digital Twin & Regret inputs build cleanly without fabricating confidence scores or selecting strategies
  const twinInputs = uncertainty.buildDigitalTwinAndRegretInputs(risk, liquidity);
  assert.equal(twinInputs.digitalTwin.routeStressProfiles.length, 3);
  assert.equal(twinInputs.decisionRegret.candidates.length, 3);
  assert.equal(twinInputs.evsi.insufficientHistoryRoutes.length, 3);
  assert.equal(twinInputs.debateAndProof.evidenceClaims.length, 3);
  assert.equal("selectedStrategyId" in twinInputs, false);
  assert.equal("confidenceScore" in twinInputs, false);
});

test("workspace authorization and environment isolation are strictly enforced", async () => {
  await assert.rejects(
    uncertainty.evaluateFinancialRisk(db, outsider, wsTest.id, {
      objectiveId: objectiveTest.id,
      state: makeStateSnapshot(),
      liquidity: makeLiquiditySnapshot(),
      nowIso,
    }),
    { code: "forbidden" }
  );

  await assert.rejects(
    uncertainty.evaluateFinancialRisk(db, owner, wsMain.id, {
      objectiveId: objectiveMain.id,
      state: makeStateSnapshot(), // testnet snapshot passed for mainnet workspace
      liquidity: makeLiquiditySnapshot(),
      nowIso,
    }),
    { code: "invalid" }
  );
});
