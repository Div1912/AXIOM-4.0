import assert from "node:assert/strict";
import test from "node:test";
import { PrivateKey } from "@hiero-ledger/sdk";
import { asApp, testDb } from "./helpers/pglite.mjs";
import { loadSource } from "./helpers/test-env.mjs";

const store = await loadSource("src/lib/server/store.ts");
const worldState = await loadSource("src/lib/server/world-state.ts");
const { HEDERA_NETWORKS, UNICHAIN_PROTOCOL_CONTRACTS, USDT0_CONTRACTS } = await loadSource("src/lib/networks.ts");
const { DEFAULT_FINANCIAL_POLICY } = await loadSource("src/lib/workspace-storage.ts");

const { db, sql } = await testDb();
await sql(`
  create schema if not exists realtime;
  create table if not exists realtime.sent (payload jsonb, event text, topic text, private boolean);
  create or replace function realtime.send(payload jsonb, event text, topic text, private boolean) returns void language sql
    as $$ insert into realtime.sent values (payload, event, topic, private) $$;
  create schema if not exists auth;
  create or replace function auth.uid() returns uuid language sql stable
    as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
`);

const owner = await store.ensureUser(db, "supabase:0601-owner");
const operator = await store.ensureUser(db, "supabase:0601-operator");
const viewer = await store.ensureUser(db, "supabase:0601-viewer");
const intruder = await store.ensureUser(db, "supabase:0601-intruder");

const keyA = PrivateKey.generateED25519();
const keyB = PrivateKey.generateED25519();

async function verifyHederaWallet(userId, accountId, key, network = "hedera-testnet") {
  const challenge = await store.createWalletChallenge(db, userId, {
    network,
    accountId,
    domain: "axiom.test",
  });
  const prefixed = Buffer.from(`\x19Hedera Signed Message:\n${challenge.message.length}${challenge.message}`);
  const sigHex = Buffer.from(key.sign(prefixed)).toString("hex");
  return store.verifyWalletChallenge(db, userId, { challengeId: challenge.id, signature: sigHex }, async () => ({
    _type: "ED25519",
    key: key.publicKey.toStringRaw(),
  }));
}

await verifyHederaWallet(owner, "0.0.6101", keyA, "hedera-testnet");
await verifyHederaWallet(owner, "0.0.6102", keyB, "hedera-mainnet");
await verifyHederaWallet(intruder, "0.0.6999", keyA, "hedera-testnet");

const TESTNET_USDC = HEDERA_NETWORKS.testnet.usdcAsset.identifier;
const MAINNET_USDC = HEDERA_NETWORKS.mainnet.usdcAsset.identifier;
const MAINNET_USDT0 = USDT0_CONTRACTS.mainnet.hedera.tokenId;
const UNICHAIN_MAINNET_USDT0 = UNICHAIN_PROTOCOL_CONTRACTS["unichain-mainnet"].usdt0;

const basePolicy = {
  ...DEFAULT_FINANCIAL_POLICY,
  maxPerOperationUsdc: 500,
  maxDailySpendUsdc: 2000,
  maxCapitalExpenditureUsdc: 2000,
  maxExecutionCostUsdc: 25,
  maxIntelligenceBudgetUsdc: 10,
  minTreasuryReserveUsdc: 10,
  maxSlippageBps: 75,
  allowedExecutionNetworks: ["hedera", "unichain"],
  allowedOperations: ["balance-read", "quote-discovery", "local-swap", "settlement-transfer", "cross-chain-transfer"],
  allowCrossChainFunding: true,
  allowMixedFunding: true,
  allowUniswapSourcing: true,
};

const T0_MS = Date.now();
const isoAt = (offsetMs = 0) => new Date(T0_MS + offsetMs).toISOString();

const objectiveConstraints = {
  maxExecutionCostUsdc: 10,
  maxIntelligenceBudgetUsdc: 2,
  maxCapitalExpenditureUsdc: 500,
  maxSlippageBps: 50,
  minTreasuryReserveUsdc: 10,
  allowCrossChainFunding: true,
  requireHumanApproval: true,
  allowedFundingSources: ["hedera_local", "cross_chain"],
  allowedFundingNetworks: ["hedera", "unichain"],
  allowedFundingAssets: ["USDC", "HBAR"],
  executionRestrictions: "",
};

async function createTestnetWorkspace(name) {
  const ws = await store.createWorkspace(db, owner, {
    name,
    environment: "testnet",
    settlementAccountId: "0.0.6101",
    settlementAsset: "USDC",
    displayCurrency: "USD",
    policy: basePolicy,
  });
  await sql(
    "insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'operator'), ($1, $3, 'viewer')",
    [ws.id, operator, viewer]
  );
  const settWallet = await store.addWorkspaceWallet(db, owner, ws.id, {
    network: "hedera-testnet",
    address: "0.0.6101",
    role: "settlement",
  });
  const uniWallet = (
    await sql(
      `insert into wallets (workspace_id, environment, network, address, role)
       values ($1, 'testnet', 'unichain-sepolia', '0x1111111111111111111111111111111111116101', 'funding') returning *`,
      [ws.id]
    )
  ).rows[0];
  return { ws, settWallet, uniWallet };
}

async function insertSnapshot(wsId, walletId, network, assetId, amount, observedAt, source = "mirror_node") {
  await sql(
    `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at, created_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [wsId, walletId, network, assetId, amount, source, observedAt, observedAt]
  );
}

async function createChainScaffold(wsId, objectiveId, suffix) {
  const strategyId = (
    await sql(
      `insert into strategies (workspace_id, objective_id, category, allocations, operations, estimated_settlement, estimated_cost_usdc)
       values ($1, $2, 'hedera_local', '[]', '[]', 100000000, 10000) returning id`,
      [wsId, objectiveId]
    )
  ).rows[0].id;
  const policyId = (
    await sql("select id from financial_policies where workspace_id = $1 order by version desc limit 1", [wsId])
  ).rows[0].id;
  const authId = (
    await sql(
      `insert into authorizations (workspace_id, policy_id, objective_id, strategy_id, approved_operations, max_amount_usdc, authorized_by, reference, expires_at)
       values ($1, $2, $3, $4, '{settlement-transfer}', 100000000, $5, $6, $7) returning id`,
      [wsId, policyId, objectiveId, strategyId, owner, `ref-${suffix}`, isoAt(3_600_000)]
    )
  ).rows[0].id;
  const executionId = (
    await sql(
      `insert into executions (workspace_id, objective_id, strategy_id, authorization_id, idempotency_key)
       values ($1, $2, $3, $4, $5) returning id`,
      [wsId, objectiveId, strategyId, authId, `exec-${suffix}`]
    )
  ).rows[0].id;
  return { strategyId, policyId, authId, executionId };
}

test("missing snapshots preserve null (never coerced to '0') and emit missing_wallet_observation", async () => {
  const { ws, settWallet } = await createTestnetWorkspace("06.01 Missing Obs");

  const snap = await worldState.buildFinancialStateSnapshot(db, owner, ws.id, { nowIso: isoAt(0) });

  assert.equal(snap.settlementNetwork, "hedera-testnet");
  assert.equal(snap.settlementAsset.key, `hedera-testnet::${TESTNET_USDC}`);
  assert.equal(snap.settlementAsset.symbol, "USDC");
  assert.equal(snap.settlementAsset.decimals, 6);

  const settUsdcLedger = snap.ledgers.find(
    (l) => l.walletId === settWallet.id && l.asset.key === `hedera-testnet::${TESTNET_USDC}`
  );
  assert.ok(settUsdcLedger);
  assert.equal(settUsdcLedger.observedTotal, null);
  assert.equal(settUsdcLedger.availableCapital, null);
  assert.equal(settUsdcLedger.meta.epistemic, "unknown");
  assert.equal(settUsdcLedger.meta.freshness, "missing");
  assert.equal(settUsdcLedger.meta.observedAt, null);
  assert.equal(settUsdcLedger.meta.verified, false);

  assert.equal(snap.settlementTotals.observedBalance, null);
  assert.equal(snap.settlementTotals.availableCapital, null);
  assert.equal(snap.settlementTotals.epistemic, "unknown");
  assert.equal(snap.settlementTotals.inFlightIncomingExcluded, "0");

  const missing = snap.inconsistencies.find((i) => i.code === "missing_wallet_observation");
  assert.ok(missing);
  assert.equal(missing.severity, "blocking");
});

test("exact BigInt capital conservation and over_allocated_wallet blocking inconsistency", async () => {
  const { ws, settWallet, uniWallet } = await createTestnetWorkspace("06.01 BigInt Conservation");
  const obj = await store.createObjective(db, owner, ws.id, {
    name: "Conservation Objective",
    destinationAccountId: "0.0.6101",
    asset: "USDC",
    targetAmount: "100000000",
    deadline: isoAt(7_200_000),
    constraints: objectiveConstraints,
  });
  const { executionId } = await createChainScaffold(ws.id, obj.id, "conserve");

  await insertSnapshot(ws.id, settWallet.id, "hedera-testnet", TESTNET_USDC, "100000000", isoAt(0), "mirror_node");
  await insertSnapshot(ws.id, settWallet.id, "hedera-testnet", "HBAR", "2500000000", isoAt(0), "mirror_node");
  await insertSnapshot(
    ws.id,
    uniWallet.id,
    "unichain-sepolia",
    "ETH",
    "9007199254740993123456789",
    isoAt(0),
    "rpc"
  );

  await sql(
    `insert into capital_allocations (workspace_id, wallet_id, network, asset_id, amount, state, objective_id, execution_id)
     values
       ($1, $2, 'hedera-testnet', $3, 15000000, 'reserved', $4, null),
       ($1, $2, 'hedera-testnet', $3, 25000000, 'committed', $4, $5),
       ($1, $2, 'hedera-testnet', $3, 10000000, 'in_flight', $4, $5),
       ($1, $6, 'unichain-sepolia', 'ETH', 1000000000000000001, 'reserved', $4, null)`,
    [ws.id, settWallet.id, TESTNET_USDC, obj.id, executionId, uniWallet.id]
  );

  const snap = await worldState.buildFinancialStateSnapshot(db, owner, ws.id, { nowIso: isoAt(1_000) });

  const settUsdc = snap.ledgers.find(
    (l) => l.walletId === settWallet.id && l.asset.key === `hedera-testnet::${TESTNET_USDC}`
  );
  assert.equal(settUsdc.observedTotal, "100000000");
  assert.equal(settUsdc.reservedCapital, "15000000");
  assert.equal(settUsdc.committedCapital, "25000000");
  assert.equal(settUsdc.inFlightCapital, "10000000");
  assert.equal(settUsdc.finalizedCapital, "0");
  assert.equal(settUsdc.availableCapital, "50000000");

  const uniEth = snap.ledgers.find((l) => l.walletId === uniWallet.id && l.asset.key === "unichain-sepolia::ETH");
  assert.equal(uniEth.observedTotal, "9007199254740993123456789");
  assert.equal(uniEth.availableCapital, "9007198254740993123456788");

  assert.equal(snap.settlementTotals.observedBalance, "100000000");
  assert.equal(snap.settlementTotals.availableCapital, "50000000");
  assert.equal(snap.settlementTotals.reservedCapital, "15000000");
  assert.equal(snap.settlementTotals.committedCapital, "25000000");
  assert.equal(snap.settlementTotals.epistemic, "observed");
  assert.equal(snap.inconsistencies.some((i) => i.code === "over_allocated_wallet"), false);

  // Over-allocate by reserving another 60 USDC (total encumbrance 110 USDC > 100 USDC)
  await sql(
    `insert into capital_allocations (workspace_id, wallet_id, network, asset_id, amount, state, objective_id)
     values ($1, $2, 'hedera-testnet', $3, 60000000, 'reserved', $4)`,
    [ws.id, settWallet.id, TESTNET_USDC, obj.id]
  );

  const overSnap = await worldState.buildFinancialStateSnapshot(db, owner, ws.id, { nowIso: isoAt(2_000) });
  const overLedger = overSnap.ledgers.find(
    (l) => l.walletId === settWallet.id && l.asset.key === `hedera-testnet::${TESTNET_USDC}`
  );
  assert.equal(overLedger.availableCapital, "0");
  assert.equal(overSnap.settlementTotals.availableCapital, "0");
  const overInc = overSnap.inconsistencies.find((i) => i.code === "over_allocated_wallet");
  assert.ok(overInc);
  assert.equal(overInc.severity, "blocking");
});

test("finalized-after-snapshot deduction prevents double spend while ignoring earlier finalizations", async () => {
  const { ws, settWallet } = await createTestnetWorkspace("06.01 Finalized Deduction");
  const obj = await store.createObjective(db, owner, ws.id, {
    name: "Finalized Timing",
    destinationAccountId: "0.0.6101",
    asset: "USDC",
    targetAmount: "100000000",
    deadline: isoAt(7_200_000),
    constraints: objectiveConstraints,
  });
  const { executionId } = await createChainScaffold(ws.id, obj.id, "finalized");

  await insertSnapshot(ws.id, settWallet.id, "hedera-testnet", TESTNET_USDC, "100000000", isoAt(0), "mirror_node");

  // 1) Finalized strictly BEFORE snapshot -> already reflected on-chain, must NOT deduct
  // 2) Finalized AT exact snapshot timestamp -> NOT strictly greater, must NOT deduct
  // 3) Finalized strictly AFTER snapshot -> NOT yet reflected on-chain, MUST deduct
  await sql(
    `insert into capital_allocations (workspace_id, wallet_id, network, asset_id, amount, state, objective_id, execution_id, updated_at)
     values
       ($1, $2, 'hedera-testnet', $3, 20000000, 'finalized', $4, $5, $6),
       ($1, $2, 'hedera-testnet', $3, 5000000, 'finalized', $4, $5, $7),
       ($1, $2, 'hedera-testnet', $3, 30000000, 'finalized', $4, $5, $8)`,
    [ws.id, settWallet.id, TESTNET_USDC, obj.id, executionId, isoAt(-60_000), isoAt(0), isoAt(10_000)]
  );

  const snap = await worldState.buildFinancialStateSnapshot(db, owner, ws.id, { nowIso: isoAt(20_000) });
  const ledger = snap.ledgers.find(
    (l) => l.walletId === settWallet.id && l.asset.key === `hedera-testnet::${TESTNET_USDC}`
  );
  assert.equal(ledger.observedTotal, "100000000");
  assert.equal(ledger.finalizedCapital, "30000000");
  assert.equal(ledger.availableCapital, "70000000");
  assert.equal(snap.settlementTotals.finalizedCapital, "30000000");
  assert.equal(snap.settlementTotals.availableCapital, "70000000");
});

test("in-flight cross-chain transfers are tracked in inFlightIncomingExcluded and never increase destination liquidity", async () => {
  const mainnetWs = await store.createWorkspace(db, owner, {
    name: "06.01 Mainnet Cross-Chain",
    environment: "mainnet",
    settlementAccountId: "0.0.6102",
    settlementAsset: "USDC",
    displayCurrency: "USD",
    policy: basePolicy,
  });
  const settWallet = await store.addWorkspaceWallet(db, owner, mainnetWs.id, {
    network: "hedera-mainnet",
    address: "0.0.6102",
    role: "settlement",
  });
  await insertSnapshot(mainnetWs.id, settWallet.id, "hedera-mainnet", MAINNET_USDC, "50000000", isoAt(0), "mirror_node");

  const obj = await store.createObjective(db, owner, mainnetWs.id, {
    name: "Bridge Liquidity",
    destinationAccountId: "0.0.6102",
    asset: "USDC",
    targetAmount: "90000000",
    deadline: isoAt(7_200_000),
    constraints: objectiveConstraints,
  });

  const insertTransfer = (status, minAmountOut) =>
    sql(
      `insert into cross_chain_transfers (
         workspace_id, objective_id, protocol, source_network, destination_network,
         source_eid, destination_eid, source_token, destination_token,
         sender_address, recipient_address, amount_in, min_amount_out, native_fee_wei, status
       ) values ($1, $2, 'usdt0-oft-v2', 'unichain-mainnet', 'hedera-mainnet', 30320, 30316, $3, $4,
         '0x1111111111111111111111111111111111111111', '0.0.6102', $5, $5, 1000000000000000, $6)`,
      [mainnetWs.id, obj.id, UNICHAIN_MAINNET_USDT0, MAINNET_USDT0, minAmountOut, status]
    );

  await insertTransfer("in_flight", "25000000");
  await insertTransfer("source_submitted", "15000000");
  await insertTransfer("queued", "10000000");
  await insertTransfer("settled", "40000000");
  await insertTransfer("failed", "99000000");

  const snap = await worldState.buildFinancialStateSnapshot(db, owner, mainnetWs.id, { nowIso: isoAt(5_000) });

  assert.equal(snap.settlementTotals.observedBalance, "50000000");
  assert.equal(snap.settlementTotals.availableCapital, "50000000");
  assert.equal(snap.settlementTotals.inFlightIncomingExcluded, "40000000");
  assert.equal(snap.pendingCrossChainCount, 3);
});

test("stale balance flagging, authorizations, pending operations, and monitoring network availability", async () => {
  const { ws, settWallet } = await createTestnetWorkspace("06.01 Stale & Monitoring");
  await insertSnapshot(ws.id, settWallet.id, "hedera-testnet", TESTNET_USDC, "80000000", isoAt(0), "mirror_node");

  const obj = await store.createObjective(db, owner, ws.id, {
    name: "Freshness Check",
    destinationAccountId: "0.0.6101",
    asset: "USDC",
    targetAmount: "80000000",
    deadline: isoAt(7_200_000),
    constraints: objectiveConstraints,
  });
  const { strategyId, policyId, executionId } = await createChainScaffold(ws.id, obj.id, "stale");

  // Add an expired authorization and a revoked authorization; total active should be 1 (from createChainScaffold)
  await sql(
    `insert into authorizations (workspace_id, policy_id, objective_id, strategy_id, approved_operations, max_amount_usdc, authorized_by, reference, created_at, expires_at, revoked_at)
     values
       ($1, $2, $3, $4, '{settlement-transfer}', 50000000, $5, 'ref-expired', $6, $7, null),
       ($1, $2, $3, $4, '{settlement-transfer}', 50000000, $5, 'ref-revoked', $6, $8, $9)`,
    [ws.id, policyId, obj.id, strategyId, owner, isoAt(-120_000), isoAt(120_000), isoAt(3_600_000), isoAt(1_000)]
  );

  // Add pending, submitted, and confirmed operations -> pendingOperationsCount should be 2
  await sql(
    `insert into execution_operations (workspace_id, execution_id, wallet_id, network, sequence, kind, asset_id, amount, idempotency_key, transaction_id, status)
     values
       ($1, $2, $3, 'hedera-testnet', 0, 'settlement-transfer', $4, 1000000, 'op-0', null, 'pending'),
       ($1, $2, $3, 'hedera-testnet', 1, 'settlement-transfer', $4, 2000000, 'op-1', '0.0.6101@1.0', 'submitted'),
       ($1, $2, $3, 'hedera-testnet', 2, 'settlement-transfer', $4, 3000000, 'op-2', '0.0.6101@2.0', 'confirmed')`,
    [ws.id, executionId, settWallet.id, TESTNET_USDC]
  );

  await sql(
    `insert into monitoring_conditions (workspace_id, kind, subject, detail, basis)
     values ($1, 'network_unavailable', 'unichain-sepolia', '{"network":"unichain-sepolia","message":"RPC timeout"}', '{}')`,
    [ws.id]
  );

  // Fresh check at T0 + 4m
  const freshSnap = await worldState.buildFinancialStateSnapshot(db, owner, ws.id, { nowIso: isoAt(4 * 60_000) });
  const freshLedger = freshSnap.ledgers.find(
    (l) => l.walletId === settWallet.id && l.asset.key === `hedera-testnet::${TESTNET_USDC}`
  );
  assert.equal(freshLedger.meta.freshness, "fresh");
  assert.equal(freshSnap.inconsistencies.some((i) => i.code === "stale_settlement_observation"), false);
  assert.equal(freshSnap.activeAuthorizationsCount, 1);
  assert.equal(freshSnap.pendingOperationsCount, 2);
  assert.equal(freshSnap.networkAvailability["hedera-testnet"].status, "available");
  assert.equal(freshSnap.networkAvailability["unichain-sepolia"].status, "unavailable");

  // Stale check at T0 + 6m (> 5m default)
  const staleSnap = await worldState.buildFinancialStateSnapshot(db, owner, ws.id, { nowIso: isoAt(6 * 60_000) });
  const staleLedger = staleSnap.ledgers.find(
    (l) => l.walletId === settWallet.id && l.asset.key === `hedera-testnet::${TESTNET_USDC}`
  );
  assert.equal(staleLedger.meta.freshness, "stale");
  assert.equal(staleLedger.meta.ageMs, 360_000);
  assert.equal(staleLedger.observedTotal, "80000000");
  assert.ok(staleSnap.inconsistencies.some((i) => i.code === "stale_settlement_observation"));
  assert.ok(staleSnap.inconsistencies.some((i) => i.code === "network_unavailable" && i.subject === "unichain-sepolia"));
});

test("conflicting observations emit blocking inconsistency and refuse to silently pick a value", async () => {
  const { ws, settWallet } = await createTestnetWorkspace("06.01 Conflicting Observations");

  // Identical timestamp from differing sources with divergent amounts
  await insertSnapshot(ws.id, settWallet.id, "hedera-testnet", TESTNET_USDC, "100000000", isoAt(0), "mirror_node");
  await insertSnapshot(ws.id, settWallet.id, "hedera-testnet", TESTNET_USDC, "75000000", isoAt(0), "rpc");

  const snap = await worldState.buildFinancialStateSnapshot(db, owner, ws.id, { nowIso: isoAt(1_000) });
  const ledger = snap.ledgers.find(
    (l) => l.walletId === settWallet.id && l.asset.key === `hedera-testnet::${TESTNET_USDC}`
  );

  assert.equal(ledger.observedTotal, null);
  assert.equal(ledger.availableCapital, null);
  assert.equal(ledger.meta.epistemic, "unknown");
  assert.equal(ledger.meta.verified, false);
  assert.equal(snap.settlementTotals.observedBalance, null);
  assert.equal(snap.settlementTotals.availableCapital, null);
  assert.equal(snap.settlementTotals.epistemic, "unknown");

  const conflict = snap.inconsistencies.find((i) => i.code === "conflicting_observations");
  assert.ok(conflict);
  assert.equal(conflict.severity, "blocking");

  // Overlapping window (2 seconds apart) from differing sources with divergent amounts also conflicts
  const { ws: overlapWs, settWallet: overlapWallet } = await createTestnetWorkspace("06.01 Overlapping Conflict");
  await insertSnapshot(overlapWs.id, overlapWallet.id, "hedera-testnet", TESTNET_USDC, "95000000", isoAt(0), "mirror_node");
  await insertSnapshot(overlapWs.id, overlapWallet.id, "hedera-testnet", TESTNET_USDC, "82000000", isoAt(2_000), "rpc");

  const overlapSnap = await worldState.buildFinancialStateSnapshot(db, owner, overlapWs.id, { nowIso: isoAt(3_000) });
  assert.ok(overlapSnap.inconsistencies.some((i) => i.code === "conflicting_observations"));
  assert.equal(overlapSnap.settlementTotals.observedBalance, null);
  assert.equal(overlapSnap.settlementTotals.availableCapital, null);
});

test("deterministic revisionHash, persistence role enforcement, and RLS workspace isolation", async () => {
  const { ws, settWallet } = await createTestnetWorkspace("06.01 Determinism & RLS");
  await insertSnapshot(ws.id, settWallet.id, "hedera-testnet", TESTNET_USDC, "90000000", isoAt(0), "mirror_node");

  const obj = await store.createObjective(db, owner, ws.id, {
    name: "Determinism Obj",
    destinationAccountId: "0.0.6101",
    asset: "USDC",
    targetAmount: "90000000",
    deadline: isoAt(7_200_000),
    constraints: objectiveConstraints,
  });

  // Viewer can read non-persisted state; two calls within freshness window produce identical revisionHash
  const snapA = await worldState.buildFinancialStateSnapshot(db, viewer, ws.id, { nowIso: isoAt(10_000) });
  const snapB = await worldState.buildFinancialStateSnapshot(db, viewer, ws.id, { nowIso: isoAt(20_000) });
  assert.match(snapA.revisionHash, /^[0-9a-f]{64}$/);
  assert.equal(snapA.revisionHash, snapB.revisionHash);

  // Viewer CANNOT persist world_model_snapshots (WRITERS required)
  await assert.rejects(
    () => worldState.buildFinancialStateSnapshot(db, viewer, ws.id, { persistSnapshot: true, objectiveId: obj.id }),
    (err) => err.code === "forbidden"
  );

  // Operator CAN persist world_model_snapshots and receives persisted UUID as snapshotId
  const snapScoped = await worldState.buildFinancialStateSnapshot(db, viewer, ws.id, {
    objectiveId: obj.id,
    nowIso: isoAt(10_000),
  });
  const persisted = await worldState.buildFinancialStateSnapshot(db, operator, ws.id, {
    persistSnapshot: true,
    objectiveId: obj.id,
    nowIso: isoAt(20_000),
  });
  assert.notEqual(persisted.revisionHash, snapA.revisionHash);
  assert.equal(persisted.revisionHash, snapScoped.revisionHash);
  const rows = (
    await sql("select id, revision_hash, objective_id from world_model_snapshots where id = $1", [persisted.snapshotId])
  ).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].revision_hash, persisted.revisionHash);
  assert.equal(rows[0].objective_id, obj.id);

  // Override changes networkAvailability and deterministically changes revisionHash
  const overridden = await worldState.buildFinancialStateSnapshot(db, owner, ws.id, {
    nowIso: isoAt(20_000),
    networkStatusOverrides: {
      "hedera-testnet": { status: "unavailable", detail: "Manual maintenance override" },
    },
  });
  assert.notEqual(overridden.revisionHash, persisted.revisionHash);
  assert.ok(overridden.inconsistencies.some((i) => i.code === "network_unavailable" && i.severity === "blocking"));

  // Cross-workspace RLS isolation: intruder in another workspace cannot read or persist ws
  const intruderWs = await store.createWorkspace(db, intruder, {
    name: "06.01 Intruder WS",
    environment: "testnet",
    settlementAccountId: "0.0.6999",
    settlementAsset: "USDC",
    displayCurrency: "USD",
    policy: basePolicy,
  });

  // Foreign objectiveId in same workspace is rejected cleanly
  const intruderObj = await store.createObjective(db, intruder, intruderWs.id, {
    name: "Intruder Obj",
    destinationAccountId: "0.0.6999",
    asset: "USDC",
    targetAmount: "10000000",
    deadline: isoAt(7_200_000),
    constraints: objectiveConstraints,
  });
  await assert.rejects(
    () => worldState.buildFinancialStateSnapshot(db, owner, ws.id, { objectiveId: intruderObj.id }),
    (err) => err.code === "not_found"
  );

  await assert.rejects(
    () => worldState.buildFinancialStateSnapshot(db, intruder, ws.id),
    (err) => err.code === "forbidden"
  );
  await assert.rejects(
    () => worldState.buildFinancialStateSnapshot(db, owner, intruderWs.id),
    (err) => err.code === "forbidden"
  );
  const intruderRlsRows = await asApp(
    db,
    intruder,
    "select id from world_model_snapshots where workspace_id = $1",
    [ws.id]
  );
  assert.equal(intruderRlsRows.length, 0);
});
