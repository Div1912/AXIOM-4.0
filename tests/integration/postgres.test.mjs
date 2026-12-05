// Real PostgreSQL (Supabase) integration tests: independent pooled connections, genuinely overlapping transactions.
// Run with `npm run test:db`. Every run creates its own users and demo-environment workspaces tagged with a run ID;
// no other records are read or modified. Financial history is append-only, so test records are retained by design.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { MIGRATIONS } from "../helpers/pglite.mjs";
import { loadSource } from "../helpers/test-env.mjs";

const { DATABASE_URL, DATABASE_MIGRATION_URL, NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY } = process.env;
const skip = !DATABASE_URL || !DATABASE_MIGRATION_URL ? "DATABASE_URL and DATABASE_MIGRATION_URL are required" : false;

const store = await loadSource("src/lib/server/store.ts");
const { createPool, transaction, SCHEMA_VERSION } = await loadSource("src/lib/server/db.ts");
const { readServerConfig } = await loadSource("src/lib/server/config.ts");
const { DEFAULT_FINANCIAL_POLICY } = await loadSource("src/lib/workspace-storage.ts");
const { HEDERA_NETWORKS } = await loadSource("src/lib/networks.ts");
const agent = await loadSource("src/lib/server/agent.ts");
const { migrate } = await import("../../db/migrate.mjs");

const run = randomUUID().slice(0, 8);
const USDC = HEDERA_NETWORKS.testnet.usdcAsset.identifier;
const ca = readServerConfig().database.caCert;
const pool = skip ? null : createPool(DATABASE_URL, ca, 10);
const as = (userId, text, params = []) => transaction(pool, userId, async (tx) => (await tx.query(text, params)).rows);
const future = (minutes) => new Date(Date.now() + minutes * 60_000).toISOString();
const statuses = (results) => results.map((r) => r.status).sort();

let owner, outsider, ws, other, wallet, objective;
const objectiveInput = (name) => ({
  name: `[test ${run}] ${name}`,
  destinationAccountId: "0.0.5005",
  asset: "USDC",
  targetAmount: "100000000",
  deadline: future(60),
  constraints: { maxExecutionCostUsdc: 2, maxIntelligenceBudgetUsdc: 0.5, maxCapitalExpenditureUsdc: 100, maxSlippageBps: 50,
    minTreasuryReserveUsdc: 10, allowCrossChainFunding: false, requireHumanApproval: true, allowedFundingSources: ["hedera_local"],
    allowedFundingNetworks: ["hedera"], allowedFundingAssets: ["USDC"], executionRestrictions: "" },
});
const workspace = (userId, name) => store.createWorkspace(pool, userId, {
  name: `[test ${run}] ${name}`, environment: "demo", settlementAccountId: null, settlementAsset: "USDC", policy: DEFAULT_FINANCIAL_POLICY,
});

test.before(async () => {
  if (skip) return;
  owner = await store.ensureUser(pool, `test:${run}:owner`);
  outsider = await store.ensureUser(pool, `test:${run}:outsider`);
  ws = await workspace(owner, "Treasury");
  other = await workspace(outsider, "Other");
  objective = await store.createObjective(pool, owner, ws.id, objectiveInput("Reservations"));
  [{ id: wallet }] = await as(owner,
    "insert into wallets (workspace_id, environment, network, address, role) values ($1, 'demo', 'hedera-testnet', $2, 'settlement') returning id",
    [ws.id, `0.0.${Date.now() % 1e9}`]);
});
test.after(() => pool?.end());

test("schema on the real server is current and every application table has RLS", { skip }, async () => {
  const [{ latest }] = await as(owner, "select max(version) as latest from schema_migrations");
  assert.equal(latest, SCHEMA_VERSION);
  const [{ unprotected }] = await as(owner,
    "select count(*)::int as unprotected from pg_tables where schemaname = 'public' and not rowsecurity");
  assert.equal(unprotected, 0);
});

test("1. concurrent reservations cannot exceed observed capital", { skip }, async () => {
  await as(owner, "insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at) values ($1, $2, 'hedera-testnet', $3, 100000000, 'mirror_node', now())", [ws.id, wallet, USDC]);
  const results = await Promise.allSettled(Array.from({ length: 6 }, () =>
    store.reserveCapital(pool, owner, ws.id, { walletId: wallet, assetId: USDC, amount: "30000000", objectiveId: objective.id })));
  assert.deepEqual(statuses(results), ["fulfilled", "fulfilled", "fulfilled", "rejected", "rejected", "rejected"]);
  assert.ok(results.filter((r) => r.status === "rejected").every((r) => r.reason.code === "conflict"));
  const [{ held }] = await as(owner, "select sum(amount)::text as held from capital_allocations where wallet_id = $1 and state = 'reserved'", [wallet]);
  assert.equal(held, "90000000");
});

test("2. concurrent objective creation cannot create duplicates", { skip }, async () => {
  const input = objectiveInput("Duplicate race");
  const results = await Promise.allSettled(Array.from({ length: 6 }, () => store.createObjective(pool, owner, ws.id, input)));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.ok(results.filter((r) => r.status === "rejected").every((r) => r.reason.code === "conflict"));
  const [{ n }] = await as(owner, "select count(*)::int as n from objectives where workspace_id = $1 and name = $2", [ws.id, input.name]);
  assert.equal(n, 1);
});

test("3. concurrent replays of an execution operation record it exactly once", { skip }, async () => {
  const [{ id: strategy }] = await as(owner, "insert into strategies (workspace_id, objective_id, category, allocations, operations, estimated_settlement, estimated_cost_usdc) values ($1, $2, 'hedera_local', '[]', '[]', 100000000, 20000) returning id", [ws.id, objective.id]);
  const [{ id: policy }] = await as(owner, "select id from financial_policies where workspace_id = $1 and version = 1", [ws.id]);
  const [{ id: authorization }] = await as(owner, "insert into authorizations (workspace_id, policy_id, objective_id, strategy_id, approved_operations, max_amount_usdc, authorized_by, reference, expires_at) values ($1, $2, $3, $4, '{settlement-transfer}', 100000000, $5, $6, now() + interval '1 hour') returning id", [ws.id, policy, objective.id, strategy, owner, `sig-${run}`]);
  const [{ id: execution }] = await as(owner, "insert into executions (workspace_id, objective_id, strategy_id, authorization_id, idempotency_key) values ($1, $2, $3, $4, $5) returning id", [ws.id, objective.id, strategy, authorization, `exec-${run}`]);
  const op = { executionId: execution, walletId: wallet, network: "hedera-testnet", sequence: 0, kind: "settlement-transfer", assetId: USDC, amount: "100000000", idempotencyKey: `op-${run}` };

  const results = await Promise.all(Array.from({ length: 6 }, () => store.recordExecutionOperation(pool, owner, ws.id, op)));
  assert.equal(new Set(results.map((r) => r.id)).size, 1);
  const [{ n }] = await as(owner, "select count(*)::int as n from execution_operations where execution_id = $1", [execution]);
  assert.equal(n, 1);
  await assert.rejects(store.recordExecutionOperation(pool, owner, ws.id, { ...op, amount: "1" }), { code: "conflict" });
  await assert.rejects(store.recordExecutionOperation(pool, owner, ws.id, { ...op, idempotencyKey: `op-other-${run}` }), { code: "conflict" });
});

test("4. concurrent audit appends keep one contiguous, verifiable hash chain", { skip }, async () => {
  await Promise.all(Array.from({ length: 8 }, (_, i) =>
    store.appendAuditRecord(pool, owner, ws.id, { recordType: "strategy_selection", objectiveId: objective.id, payload: { step: i, amount: "100000000" } })));
  const rows = await as(owner, "select * from audit_records where workspace_id = $1 order by sequence", [ws.id]);
  assert.deepEqual(rows.map((r) => String(r.sequence)), ["1", "2", "3", "4", "5", "6", "7", "8"]);
  rows.forEach((r, i) => {
    assert.equal(r.previous_hash, i ? rows[i - 1].record_hash : null);
    assert.equal(store.auditRecordHash({ workspaceId: r.workspace_id, sequence: r.sequence, objectiveId: r.objective_id, recordType: r.record_type,
      payload: r.payload, previousHash: r.previous_hash, createdAt: r.created_at.toISOString() }), r.record_hash);
  });
});

test("5. failed transactions roll back completely", { skip }, async () => {
  const name = `[test ${run}] rollback`;
  await assert.rejects(transaction(pool, owner, async (tx) => {
    await tx.query("insert into obligations (workspace_id, network, name, asset_id, amount, destination_account_id, deadline) values ($1, 'hedera-testnet', $2, $3, 1, '0.0.9', now() + interval '1 hour')", [ws.id, name, USDC]);
    throw new Error("abort after insert");
  }), /abort after insert/);
  const before = (await store.listWorkspaces(pool, owner)).length;
  await assert.rejects(store.createWorkspace(pool, owner, { name, environment: "demo", settlementAccountId: null, settlementAsset: "USDC",
    policy: { ...DEFAULT_FINANCIAL_POLICY, maxDailySpendUsdc: -1 } }), { code: "invalid" });
  assert.equal((await store.listWorkspaces(pool, owner)).length, before);
  const [{ n }] = await as(owner, "select count(*)::int as n from obligations where workspace_id = $1 and name = $2", [ws.id, name]);
  assert.equal(n, 0);
});

test("6. workspace isolation holds under RLS and the Data API exposes nothing", { skip }, async () => {
  assert.equal((await as(outsider, "select id from objectives where workspace_id = $1", [ws.id])).length, 0);
  assert.equal((await as(null, "select id from workspaces where id = any($1)", [[ws.id, other.id]])).length, 0);
  assert.deepEqual(await store.listObjectives(pool, outsider, ws.id), []);
  await assert.rejects(store.createObjective(pool, outsider, ws.id, objectiveInput("Intrusion")), { code: "forbidden" });
  await assert.rejects(as(outsider, "insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner')", [ws.id, outsider]), { code: "forbidden" });
  if (NEXT_PUBLIC_SUPABASE_URL && NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY) {
    for (const table of ["workspaces", "objectives", "audit_records", "evidence_validity"]) {
      const res = await fetch(`${NEXT_PUBLIC_SUPABASE_URL}/rest/v1/${table}?select=*&limit=1`, { headers: { apikey: NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY } });
      assert.equal(res.status, 401, `${table} must not be readable through the Data API`);
    }
  }
});

test("7. provider revocation flags only unexecuted strategies", { skip }, async () => {
  const [{ id: provider }] = await as(owner, "insert into evidence_providers (workspace_id, ens_name, service_category, endpoint, max_price_usdc) values ($1, $2, 'Liquidity Probe', 'https://probe.example', 50000) returning id", [ws.id, `probe-${run}.axiom.eth`]);
  const [{ id: evidence }] = await as(owner, "insert into evidence_records (workspace_id, provider_id, objective_id, evidence_type, provenance, cost_usdc, acquired_at, expires_at, verification_status, payment_ref) values ($1, $2, $3, 'liquidity', 'https://probe.example/q', 20000, now(), now() + interval '1 hour', 'valid', $4) returning id", [ws.id, provider, objective.id, `pay-${run}`]);
  const [{ id: pending }] = await as(owner, "insert into strategies (workspace_id, objective_id, category, allocations, operations, estimated_settlement, estimated_cost_usdc) values ($1, $2, 'mixed', '[]', '[]', 1, 1) returning id", [ws.id, objective.id]);
  const [{ id: executed }] = await as(owner, "select strategy_id as id from executions where workspace_id = $1 limit 1", [ws.id]);
  for (const s of [pending, executed]) await as(owner, "insert into strategy_evidence (workspace_id, strategy_id, evidence_id) values ($1, $2, $3)", [ws.id, s, evidence]);

  assert.deepEqual(await store.findDecisionsAffectedByEvidence(pool, owner, ws.id), []);
  await as(owner, "update evidence_providers set revoked_at = now() where id = $1", [provider]);
  const affected = await store.findDecisionsAffectedByEvidence(pool, owner, ws.id);
  assert.deepEqual(affected.map((a) => [a.strategyId, a.originalStatus, a.currentStatus]), [[pending, "valid", "provider_revoked"]]);
  assert.deepEqual(await store.findDecisionsAffectedByEvidence(pool, outsider, ws.id), []);
});

test("9. concurrent task claims on separate connections lease each task to exactly one worker", { skip }, async () => {
  const target = await store.createObjective(pool, owner, ws.id, objectiveInput("Agent Claims"));
  const { run: agentRun } = await agent.createAgentRun(pool, owner, ws.id, target.id);
  const claims = await Promise.all(Array.from({ length: 8 }, () =>
    as(owner, "select task_key, fence from axiom_private.claim_agent_task($1, 60)", [agentRun.id])));
  assert.deepEqual(claims.flat().map((c) => c.task_key), ["validate_objective"]);
  assert.deepEqual(await as(outsider, "select * from axiom_private.claim_agent_task($1, 60)", [agentRun.id]), []);
  assert.equal((await agent.cancelAgentRun(pool, owner, ws.id, agentRun.id)).status, "cancelled");
  const [{ fenced }] = await as(owner, "select count(*)::int as fenced from agent_tasks where run_id = $1 and status = 'cancelled'", [agentRun.id]);
  assert.equal(fenced, agent.PIPELINE.length); // every pipeline task, including world model & Phase 07 tasks
});

test("8. migration reruns are no-ops that preserve existing data", { skip }, async () => {
  const counts = () => as(owner, `select (select count(*) from objectives where workspace_id = $1)::int as objectives,
    (select count(*) from audit_records where workspace_id = $1)::int as audit, (select count(*) from capital_allocations where workspace_id = $1)::int as capital`, [ws.id]);
  const before = await counts();
  const { default: pg } = await import("pg");
  const admin = new pg.Client({ connectionString: DATABASE_MIGRATION_URL, ssl: { ca, rejectUnauthorized: true } });
  await admin.connect();
  try {
    assert.deepEqual(await migrate(admin), []);
    const [{ n }] = (await admin.query("select count(*)::int as n from schema_migrations")).rows;
    assert.equal(n, MIGRATIONS.length);
    assert.equal((await admin.query("select count(*)::int as n from assets")).rows[0].n, 11);
  } finally {
    await admin.end();
  }
  assert.deepEqual(await counts(), before);
});
