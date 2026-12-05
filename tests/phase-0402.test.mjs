import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { migrate } from "../db/migrate.mjs";
import { loadSource } from "./helpers/test-env.mjs";

const store = await loadSource("src/lib/server/store.ts");
const { HEDERA_NETWORKS, UNICHAIN_NETWORKS } = await loadSource("src/lib/networks.ts");
const { DEFAULT_FINANCIAL_POLICY } = await loadSource("src/lib/workspace-storage.ts");

// PGlite is a single in-process Postgres connection. connect() hands out exclusive access like a pool client and
// runs as the restricted axiom_app role, so store calls are subject to grants and RLS. sql() is the schema owner.
async function testDb() {
  const pg = new PGlite();
  const run = (text, params) => (params ? pg.query(text, params) : pg.exec(text).then((r) => r.at(-1) ?? { rows: [] }));
  let queue = Promise.resolve();
  const db = {
    query: run,
    connect: async () => {
      let unlock;
      const previous = queue;
      queue = new Promise((resolve) => (unlock = resolve));
      await previous;
      await pg.exec("set role axiom_app");
      return { query: run, release: () => pg.exec("reset role").then(unlock) };
    },
  };
  assert.deepEqual(await migrate(db), ["0001_core_schema.sql", "0002_runtime_security.sql", "0003_pin_search_path.sql"]);
  return { db, sql: run };
}

const { db, sql } = await testDb();
const owner = await store.ensureUser(db, "hedera:testnet:0.0.1001");
const outsider = await store.ensureUser(db, "hedera:testnet:0.0.2002");
const viewer = await store.ensureUser(db, "hedera:testnet:0.0.3003");
const USDC = HEDERA_NETWORKS.testnet.usdcAsset.identifier;
const future = (minutes) => new Date(Date.now() + minutes * 60_000).toISOString();
const sqlState = (code) => (err) => err.code === code;

const ws = await store.createWorkspace(db, owner, {
  name: "Treasury A",
  environment: "testnet",
  settlementAccountId: "0.0.1001",
  settlementAsset: "USDC",
  policy: { ...DEFAULT_FINANCIAL_POLICY, boundAccountId: "0.0.1001" },
});
const other = await store.createWorkspace(db, outsider, {
  name: "Treasury B",
  environment: "testnet",
  settlementAccountId: "0.0.2002",
  settlementAsset: "USDC",
  policy: DEFAULT_FINANCIAL_POLICY,
});
await sql("insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'viewer')", [ws.id, viewer]);

const objectiveInput = (overrides = {}) => ({
  name: "Vendor settlement",
  destinationAccountId: "0.0.5005",
  asset: "USDC",
  targetAmount: "100000000",
  deadline: future(30),
  constraints: {
    maxExecutionCostUsdc: 2,
    maxIntelligenceBudgetUsdc: 0.5,
    maxCapitalExpenditureUsdc: 100,
    maxSlippageBps: 50,
    minTreasuryReserveUsdc: 10,
    allowCrossChainFunding: false,
    requireHumanApproval: true,
    allowedFundingSources: ["hedera_local"],
    allowedFundingNetworks: ["hedera"],
    allowedFundingAssets: ["USDC"],
    executionRestrictions: "",
  },
  ...overrides,
});

// All fixtures are created before any test runs; tests share one database sequentially.
const wallet = (await sql(
  "insert into wallets (workspace_id, environment, network, address, role) values ($1, 'testnet', 'hedera-testnet', '0.0.1001', 'settlement') returning id",
  [ws.id]
)).rows[0].id;
const snapshot = (amount, observedAt = new Date().toISOString()) =>
  sql("insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at) values ($1, $2, 'hedera-testnet', $3, $4, 'mirror_node', $5)",
    [ws.id, wallet, USDC, amount, observedAt]);

// Strategy -> authorization -> execution chain for execution and evidence tests.
const chainObjective = await store.createObjective(db, owner, ws.id, objectiveInput({ name: "Chain" }));
const strategy = (await sql(
  "insert into strategies (workspace_id, objective_id, category, allocations, operations, estimated_settlement, estimated_cost_usdc) values ($1, $2, 'hedera_local', '[]', '[]', 100000000, 20000) returning id",
  [ws.id, chainObjective.id]
)).rows[0].id;
const policy = (await sql("select id from financial_policies where workspace_id = $1 and version = 1", [ws.id])).rows[0].id;
const authorization = (await sql(
  "insert into authorizations (workspace_id, policy_id, objective_id, strategy_id, approved_operations, max_amount_usdc, authorized_by, reference, expires_at) values ($1, $2, $3, $4, '{settlement-transfer}', 100000000, $5, 'sig-1', now() + interval '1 hour') returning id",
  [ws.id, policy, chainObjective.id, strategy, owner]
)).rows[0].id;
const execution = (await sql(
  "insert into executions (workspace_id, objective_id, strategy_id, authorization_id, idempotency_key) values ($1, $2, $3, $4, 'exec-1') returning id",
  [ws.id, chainObjective.id, strategy, authorization]
)).rows[0].id;

test("migrations are versioned, repeatable, and lock every table down by default", async () => {
  assert.deepEqual(await migrate(db), []);
  const { rows } = await sql("select count(*)::int as n from pg_tables where schemaname = 'public' and not rowsecurity", []);
  assert.equal(rows[0].n, 0);
  await sql("create role anon_reader nologin", []);
  await sql("grant select on all tables in schema public to anon_reader", []);
  await sql("set role anon_reader", []);
  try {
    assert.equal((await sql("select * from workspaces", [])).rows.length, 0);
  } finally {
    await sql("reset role", []);
  }
});

test("seeded assets match the verified network constants", async () => {
  const { rows } = await sql("select network, asset_id, decimals from assets where symbol = 'USDC' order by network", []);
  const expected = [...Object.values(HEDERA_NETWORKS), ...Object.values(UNICHAIN_NETWORKS)]
    .map((n) => ({ network: n.id, asset_id: n.usdcAsset.identifier.toLowerCase(), decimals: n.usdcAsset.decimals }))
    .sort((a, b) => a.network.localeCompare(b.network));
  assert.deepEqual(rows, expected);
});

test("workspace creation is atomic and policies are exact, versioned and immutable", async () => {
  const { rows } = await sql("select * from financial_policies where workspace_id = $1", [ws.id]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].version, 1);
  assert.equal(rows[0].max_intelligence_budget_usdc, "500000");
  assert.equal(rows[0].max_daily_spend_usdc, "500000000");
  await assert.rejects(sql("update financial_policies set max_daily_spend_usdc = 1 where workspace_id = $1", [ws.id]), sqlState("23001"));

  const v2 = await store.createPolicyVersion(db, owner, ws.id, { ...DEFAULT_FINANCIAL_POLICY, maxPerOperationUsdc: 12.345678 });
  assert.equal(v2.version, 2);
  assert.equal(v2.maxPerOperationUsdc, "12345678");
  await assert.rejects(store.createPolicyVersion(db, viewer, ws.id, DEFAULT_FINANCIAL_POLICY), { code: "forbidden" });
  await assert.rejects(store.createPolicyVersion(db, owner, ws.id, { ...DEFAULT_FINANCIAL_POLICY, maxDailySpendUsdc: -1 }), { code: "invalid" });
});

test("financial amounts are exact integers; fractions, negatives and floats are rejected", async () => {
  const huge = "123456789012345678901234567890123456789";
  const created = await store.createObjective(db, owner, ws.id, objectiveInput({ name: "Precision", targetAmount: huge }));
  assert.equal(created.targetAmount, huge);
  assert.equal(created.assetId, USDC);
  assert.equal(created.network, "hedera-testnet");
  for (const targetAmount of ["1.5", "-5", "0", "1e6"]) {
    await assert.rejects(store.createObjective(db, owner, ws.id, objectiveInput({ name: `Bad ${targetAmount}`, targetAmount })), { code: "invalid" });
  }
  await assert.rejects(store.createObjective(db, owner, ws.id, objectiveInput({ name: "Past", deadline: future(-1) })), { code: "invalid" });
});

test("workspaces and environments stay isolated", async () => {
  assert.deepEqual(await store.listObjectives(db, outsider, ws.id), []);
  await assert.rejects(store.createObjective(db, outsider, ws.id, objectiveInput()), { code: "forbidden" });
  assert.deepEqual((await store.listWorkspaces(db, outsider)).map((w) => w.id), [other.id]);

  await assert.rejects(
    sql("insert into wallets (workspace_id, environment, network, address, role) values ($1, 'testnet', 'hedera-mainnet', '0.0.9', 'settlement')", [ws.id]),
    sqlState("23514")
  );
  await assert.rejects(
    sql("insert into wallets (workspace_id, environment, network, address, role) values ($1, 'mainnet', 'hedera-mainnet', '0.0.9', 'settlement')", [ws.id]),
    sqlState("23503")
  );
  const theirs = await store.createObjective(db, outsider, other.id, objectiveInput({ name: "Theirs" }));
  await assert.rejects(
    sql("insert into strategies (workspace_id, objective_id, category, allocations, operations, estimated_settlement, estimated_cost_usdc) values ($1, $2, 'hedera_local', '[]', '[]', 1, 1)", [ws.id, theirs.id]),
    sqlState("23503")
  );
});

test("wallets store public identifiers only", async () => {
  const privateKey = `0x${"ab".repeat(32)}`;
  await assert.rejects(
    sql("insert into wallets (workspace_id, environment, network, address, role) values ($1, 'testnet', 'unichain-sepolia', $2, 'funding')", [ws.id, privateKey]),
    sqlState("23514")
  );
});

test("duplicate live objectives are prevented and lifecycle transitions are enforced", async () => {
  const input = objectiveInput({ name: "Payroll" });
  const first = await store.createObjective(db, owner, ws.id, input);
  await assert.rejects(store.createObjective(db, owner, ws.id, { ...input, name: "  payroll " }), { code: "conflict" });

  await assert.rejects(store.transitionObjective(db, owner, ws.id, first.id, "completed"), { code: "conflict" });
  assert.equal((await store.transitionObjective(db, owner, ws.id, first.id, "cancelled")).status, "cancelled");
  await assert.rejects(store.transitionObjective(db, owner, ws.id, first.id, "created"), { code: "conflict" });
  assert.ok(await store.createObjective(db, owner, ws.id, input));
});

test("concurrent capital reservations never exceed the observed balance", async () => {
  const objective = await store.createObjective(db, owner, ws.id, objectiveInput({ name: "Reserve" }));
  const reserve = (amount) => store.reserveCapital(db, owner, ws.id, { walletId: wallet, assetId: USDC, amount, objectiveId: objective.id });
  await assert.rejects(reserve("1"), { code: "conflict" });

  await snapshot("100000000");
  assert.equal((await reserve("60000000")).state, "reserved");
  const results = await Promise.allSettled([reserve("30000000"), reserve("30000000")]);
  assert.deepEqual(results.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
  assert.equal(results.find((r) => r.status === "rejected").reason.code, "conflict");

  const { rows } = await sql("select sum(amount)::text as held from capital_allocations where wallet_id = $1 and state = 'reserved'", [wallet]);
  assert.equal(rows[0].held, "90000000");
  await assert.rejects(store.reserveCapital(db, outsider, ws.id, { walletId: wallet, assetId: USDC, amount: "1", objectiveId: objective.id }), { code: "forbidden" });
  await assert.rejects(sql("delete from capital_allocations where wallet_id = $1", [wallet]), sqlState("23001"));
});

test("execution operations are idempotent and transaction references are unique", async () => {
  const op = { executionId: execution, walletId: wallet, network: "hedera-testnet", sequence: 0, kind: "settlement-transfer", assetId: USDC, amount: "100000000", idempotencyKey: "op-1" };
  const first = await store.recordExecutionOperation(db, owner, ws.id, op);
  assert.equal((await store.recordExecutionOperation(db, owner, ws.id, op)).id, first.id);
  await assert.rejects(store.recordExecutionOperation(db, owner, ws.id, { ...op, amount: "1" }), { code: "conflict" });
  await assert.rejects(store.recordExecutionOperation(db, owner, ws.id, { ...op, idempotencyKey: "op-other" }), { code: "conflict" });
  const second = await store.recordExecutionOperation(db, owner, ws.id, { ...op, sequence: 1, idempotencyKey: "op-2" });

  await assert.rejects(sql("update execution_operations set status = 'submitted' where id = $1", [first.id]), sqlState("23514"));
  await sql("update execution_operations set status = 'submitted', transaction_id = '0.0.1001@1700000000.000000001' where id = $1", [first.id]);
  await assert.rejects(sql("update execution_operations set transaction_id = '0.0.1001@1700000000.000000001' where id = $1", [second.id]), sqlState("23505"));
  await assert.rejects(sql("delete from executions where id = $1", [execution]), sqlState("23001"));
  await assert.rejects(sql("insert into executions (workspace_id, objective_id, strategy_id, authorization_id, idempotency_key) values ($1, $2, $3, $4, 'exec-1')", [ws.id, chainObjective.id, strategy, authorization]), sqlState("23505"));
});

test("finalized capital is not double counted against a stale observation", async () => {
  const ago = (seconds) => new Date(Date.now() - seconds * 1000).toISOString();
  await snapshot("200000000", ago(60));
  await snapshot("100000000", ago(30));
  await sql("insert into capital_allocations (workspace_id, wallet_id, network, asset_id, amount, state, execution_id) values ($1, $2, 'hedera-testnet', $3, 10000000, 'finalized', $4)", [ws.id, wallet, USDC, execution]);
  // Latest observation 100 USDC: 90 reserved + 10 finalized after it leaves nothing.
  await assert.rejects(store.reserveCapital(db, owner, ws.id, { walletId: wallet, assetId: USDC, amount: "1", objectiveId: chainObjective.id }), { code: "conflict" });
});

test("audit records form a verifiable append-only hash chain without fabricated anchors", async () => {
  const records = [];
  for (const recordType of ["objective_definition", "strategy_selection", "financial_authorization"]) {
    records.push(await store.appendAuditRecord(db, owner, ws.id, { recordType, objectiveId: chainObjective.id, payload: { amount: "100000000", note: recordType } }));
  }
  const { rows } = await sql("select * from audit_records where workspace_id = $1 order by sequence", [ws.id]);
  rows.forEach((row, i) => {
    assert.equal(String(row.sequence), String(i + 1));
    assert.equal(row.previous_hash, i ? rows[i - 1].record_hash : null);
    assert.equal(store.auditRecordHash({ workspaceId: row.workspace_id, sequence: row.sequence, objectiveId: row.objective_id, recordType: row.record_type, payload: row.payload, previousHash: row.previous_hash, createdAt: row.created_at.toISOString() }), row.record_hash);
    assert.equal(row.hcs_topic_id, null);
  });
  assert.equal(store.canonicalJson({ b: 1, a: { d: [2, { f: 1, e: 0 }], c: undefined } }), '{"a":{"d":[2,{"e":0,"f":1}]},"b":1}');

  const id = records[0].id;
  await assert.rejects(sql("update audit_records set payload = '{}' where id = $1", [id]), sqlState("23001"));
  await assert.rejects(sql("update audit_records set hcs_topic_id = '0.0.7' where id = $1", [id]), sqlState("23514"));
  await sql("update audit_records set hcs_topic_id = '0.0.7', hcs_sequence_number = 1, hcs_consensus_timestamp = '1700000000.000000001', anchored_at = now() where id = $1", [id]);
  await assert.rejects(sql("update audit_records set hcs_sequence_number = 2 where id = $1", [id]), sqlState("23001"));
  await assert.rejects(sql("delete from audit_records where id = $1", [id]), sqlState("23001"));
  await assert.rejects(store.appendAuditRecord(db, outsider, ws.id, { recordType: "execution_result", payload: {} }), { code: "forbidden" });
});

test("revoked providers and expired evidence flag only unexecuted decisions, preserving history", async () => {
  const provider = (await sql("insert into evidence_providers (workspace_id, ens_name, service_category, endpoint, max_price_usdc) values ($1, 'probe.axiom.eth', 'Liquidity Probe', 'https://probe.example', 50000) returning id", [ws.id])).rows[0].id;
  const evidence = async (expiresAt) => (await sql(
    "insert into evidence_records (workspace_id, provider_id, objective_id, evidence_type, provenance, cost_usdc, acquired_at, expires_at, verification_status, payment_ref) values ($1, $2, $3, 'liquidity', 'https://probe.example/q', 20000, now() - interval '2 minutes', $4, 'valid', gen_random_uuid()::text) returning id",
    [ws.id, provider, chainObjective.id, expiresAt]
  )).rows[0].id;
  const pending = (await sql("insert into strategies (workspace_id, objective_id, category, allocations, operations, estimated_settlement, estimated_cost_usdc) values ($1, $2, 'mixed', '[]', '[]', 1, 1) returning id", [ws.id, chainObjective.id])).rows[0].id;
  const fresh = await evidence(future(60));
  const stale = await evidence(new Date(Date.now() - 1000).toISOString());
  for (const [s, e] of [[pending, fresh], [pending, stale], [strategy, fresh]]) {
    await sql("insert into strategy_evidence (workspace_id, strategy_id, evidence_id) values ($1, $2, $3)", [ws.id, s, e]);
  }

  let affected = await store.findDecisionsAffectedByEvidence(db, owner, ws.id);
  assert.deepEqual(affected.map((a) => [a.strategyId, a.evidenceId, a.currentStatus]), [[pending, stale, "expired"]]);

  await sql("update evidence_providers set revoked_at = now() where id = $1", [provider]);
  affected = await store.findDecisionsAffectedByEvidence(db, owner, ws.id);
  assert.equal(affected.length, 2, "executed strategy stays untouched");
  assert.ok(affected.every((a) => a.strategyId === pending && a.originalStatus === "valid"));
  assert.deepEqual(await store.findDecisionsAffectedByEvidence(db, outsider, ws.id), []);

  await assert.rejects(sql("delete from evidence_records where id = $1", [fresh]), sqlState("23001"));
  await assert.rejects(sql("delete from evidence_providers where id = $1", [provider]), sqlState("23503"));
  await sql("update evidence_records set invalidated_at = now(), invalidation_reason = 'provider_revoked' where id = $1", [fresh]);
  await assert.rejects(sql("update evidence_records set invalidation_reason = 'superseded' where id = $1", [fresh]), sqlState("23001"));
  assert.equal((await sql("select verification_status from evidence_records where id = $1", [fresh])).rows[0].verification_status, "valid");
});

test("local storage import is idempotent and never imports demo or foreign records", async () => {
  const now = new Date().toISOString();
  const local = {
    workspace: { id: "axiom_ws_local", name: "Local Treasury", environment: "testnet", settlementNetwork: "hedera", settlementAccountId: "0.0.8008", defaultSettlementAsset: "USDC", displayCurrency: "USD", mode: "wallet", policy: DEFAULT_FINANCIAL_POLICY, completedOnboarding: true, createdAt: now, updatedAt: now },
    objectives: [
      { id: "obj_1", workspaceId: "axiom_ws_local", name: "Imported", description: "", objectiveType: "target_settlement_balance", settlementNetwork: "testnet", settlementAccountId: "0.0.5005", asset: "USDC", targetAmountBaseUnits: "25000000", targetAmountFormatted: "25.00", deadlinePreset: "1h", deadlineIso: future(60), constraints: objectiveInput().constraints, status: "executing", mode: "wallet", environment: "testnet", createdAt: now, updatedAt: now },
      { id: "obj_demo", workspaceId: "axiom_ws_local", name: "Demo", mode: "demo", environment: "testnet" },
      { id: "obj_foreign", workspaceId: "someone_else", name: "Foreign", mode: "wallet", environment: "testnet" },
      { id: "obj_bad", workspaceId: "axiom_ws_local", name: "Bad", description: "", settlementAccountId: "0.0.5005", asset: "USDC", targetAmountBaseUnits: "2.5", deadlineIso: future(60), constraints: objectiveInput().constraints, status: "created", mode: "wallet", environment: "testnet" },
    ],
    obligations: [{ id: "obl_1", workspaceId: "axiom_ws_local", mode: "wallet", environment: "testnet", name: "Rent", asset: "USDC", amountBaseUnits: "5000000", amountFormatted: "5.00", settlementNetwork: "hedera", destinationAccountId: "0.0.6006", deadlineIso: future(120), status: "active", createdAt: now, updatedAt: now }],
    providers: [{ id: "prov_1", workspaceId: "axiom_ws_local", mode: "wallet", environment: "testnet", ensName: "Oracle.Axiom.eth", resolvedAddress: "0xABCDEF0123456789ABCDEF0123456789ABCDEF01", serviceCategory: "Slippage Oracle", supportedEndpoint: "https://oracle.example", maxPurchasePriceUsdc: 0.05, authorizationScope: "quotes", authorizationStatus: "Authorized", ensResolutionStatus: "Resolved (Standard ENS)", ensStandardNote: "", lastVerifiedAt: now, createdAt: now, updatedAt: now }],
  };

  const first = await store.importLocalWorkspace(db, owner, local);
  assert.deepEqual([first.imported, first.existing, first.skipped], [3, 0, 1]);
  const again = await store.importLocalWorkspace(db, owner, local);
  assert.equal(again.workspace.id, first.workspace.id);
  assert.deepEqual([again.imported, again.existing, again.skipped], [0, 3, 1]);

  const [objective] = await store.listObjectives(db, owner, first.workspace.id);
  assert.deepEqual([objective.name, objective.status, objective.targetAmount, objective.maxIntelligenceBudgetUsdc], ["Imported", "created", "25000000", "500000"]);
  const provider = (await sql("select * from evidence_providers where workspace_id = $1", [first.workspace.id])).rows[0];
  assert.deepEqual([provider.ens_name, provider.ens_status, provider.verified_at, provider.authorization_status, provider.max_price_usdc], ["oracle.axiom.eth", "pending", null, "authorized", "50000"]);

  await assert.rejects(store.importLocalWorkspace(db, owner, { ...local, workspace: { ...local.workspace, mode: "demo" } }), { code: "invalid" });
});

const { SCHEMA_VERSION } = await loadSource("src/lib/server/db.ts");

// Runs one statement as the restricted runtime role for userId, then rolls back.
async function asApp(userId, text, params = []) {
  const client = await db.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('axiom.user_id', $1, true)", [userId ?? ""]);
    return (await client.query(text, params)).rows;
  } finally {
    await client.query("rollback");
    await client.release();
  }
}

test("the runtime role is confined by row level security and least-privilege grants", async () => {
  assert.ok((await asApp(owner, "select id from objectives where workspace_id = $1", [ws.id])).length > 0);
  assert.equal((await asApp(outsider, "select id from objectives where workspace_id = $1", [ws.id])).length, 0);
  assert.equal((await asApp(null, "select id from workspaces", [])).length, 0);
  assert.equal((await asApp(outsider, "select id from evidence_validity where workspace_id = $1", [ws.id])).length, 0, "view respects RLS");
  assert.equal((await asApp(outsider, "select id from users where id = $1", [owner])).length, 0);

  const obligation = "insert into obligations (workspace_id, network, name, asset_id, amount, destination_account_id, deadline) values ($1, 'hedera-testnet', 'x', $2, 1, '0.0.9', now() + interval '1 hour')";
  await assert.rejects(asApp(outsider, obligation, [ws.id, USDC]), sqlState("42501"));
  await assert.rejects(asApp(outsider, "insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner')", [ws.id, outsider]), sqlState("42501"));
  await assert.rejects(asApp(owner, "delete from objectives where workspace_id = $1", [ws.id]), sqlState("42501"));
  await assert.rejects(asApp(owner, "update financial_policies set version = 99 where workspace_id = $1", [ws.id]), sqlState("42501"));
  await assert.rejects(asApp(owner, "insert into users (identity_ref) values ('rogue:user')"), sqlState("42501"));
  await assert.rejects(asApp(owner, "update assets set decimals = 2"), sqlState("42501"));
});

test("stale or future-dated balance observations cannot authorize reservations", async () => {
  const fresh = (await sql("insert into wallets (workspace_id, environment, network, address, role) values ($1, 'testnet', 'hedera-testnet', '0.0.1002', 'funding') returning id", [ws.id])).rows[0].id;
  const insertSnap = (offsetMinutes) => sql(
    "insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at) values ($1, $2, 'hedera-testnet', $3, 500000000, 'mirror_node', now() + make_interval(mins => $4))",
    [ws.id, fresh, USDC, offsetMinutes]
  );
  await assert.rejects(insertSnap(10), sqlState("23514"));
  await insertSnap(-10);
  await assert.rejects(store.reserveCapital(db, owner, ws.id, { walletId: fresh, assetId: USDC, amount: "1", objectiveId: chainObjective.id }), /refresh balances/);
  await insertSnap(0);
  assert.equal((await store.reserveCapital(db, owner, ws.id, { walletId: fresh, assetId: USDC, amount: "1", objectiveId: chainObjective.id })).amount, "1");
});

test("floating-point policy inputs convert to exact base units and the schema version tracks migrations", async () => {
  const policy = await store.createPolicyVersion(db, owner, ws.id, { ...DEFAULT_FINANCIAL_POLICY, maxPerOperationUsdc: 0.1 + 0.2, maxIntelligenceBudgetUsdc: 1e-7 });
  assert.deepEqual([policy.maxPerOperationUsdc, policy.maxIntelligenceBudgetUsdc], ["300000", "0"]);
  const { readdirSync } = await import("node:fs");
  assert.equal(SCHEMA_VERSION, readdirSync(new URL("../db/migrations", import.meta.url)).sort().at(-1));
});
