import assert from "node:assert/strict";
import test from "node:test";
import { PrivateKey } from "@hiero-ledger/sdk";
import { sqlState, testDb } from "./helpers/pglite.mjs";
import { loadSource } from "./helpers/test-env.mjs";

const store = await loadSource("src/lib/server/store.ts");
const agent = await loadSource("src/lib/server/agent.ts");
const memory = await loadSource("src/lib/server/memory.ts");
const monitoring = await loadSource("src/lib/server/monitoring.ts");
const { HEDERA_NETWORKS } = await loadSource("src/lib/networks.ts");
const { DEFAULT_FINANCIAL_POLICY } = await loadSource("src/lib/workspace-storage.ts");

const { db, sql } = await testDb();
const USDC = HEDERA_NETWORKS.testnet.usdcAsset.identifier;
const owner = await store.ensureUser(db, "supabase:p406-owner");
const operator = await store.ensureUser(db, "supabase:p406-operator");
const viewer = await store.ensureUser(db, "supabase:p406-viewer");
const outsider = await store.ensureUser(db, "supabase:p406-outsider");

async function verify(userId, accountId) {
  const key = PrivateKey.generateED25519();
  const c = await store.createWalletChallenge(db, userId, { network: "hedera-testnet", accountId, domain: "axiom.test" });
  await store.verifyWalletChallenge(db, userId, { challengeId: c.id,
    signature: Buffer.from(key.sign(Buffer.from(`\x19Hedera Signed Message:\n${c.message.length}${c.message}`))).toString("hex") },
  async () => ({ _type: "ED25519", key: key.publicKey.toStringRaw() }));
}
const policy = { ...DEFAULT_FINANCIAL_POLICY, maxIntelligenceBudgetUsdc: 2, maxCapitalExpenditureUsdc: 200 };
const workspace = async (userId, account, name) => {
  await verify(userId, account);
  const ws = await store.createWorkspace(db, userId, { name, environment: "testnet", settlementAccountId: account, settlementAsset: "USDC",
    displayCurrency: "USD", policy });
  await store.addWorkspaceWallet(db, userId, ws.id, { network: "hedera-testnet", address: account, role: "settlement" });
  return ws;
};
const ws = await workspace(owner, "0.0.7001", "Phase 04.06");
const other = await workspace(outsider, "0.0.7002", "Other 04.06");
const demo = await store.createWorkspace(db, owner, { name: "Demo 04.06", environment: "demo", settlementAccountId: null, settlementAsset: "USDC", policy });
await sql("insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'operator'), ($1, $3, 'viewer')", [ws.id, operator, viewer]);

const balances = { "0.0.7001": 50_000_000, "0.0.7002": 9_000_000 };
let mirrorUp = true;
globalThis.fetch = async (input) => {
  const url = String(input instanceof Request ? input.url : input);
  if (!mirrorUp) return new Response("unavailable", { status: 503 });
  const account = url.match(/accounts\/(0\.0\.\d+)/)?.[1];
  if (url.includes("/tokens")) return Response.json({ tokens: [{ token_id: USDC, balance: balances[account] ?? 0 }] });
  if (account) return Response.json({ account, balance: { balance: 100_000_000 } });
  return Response.json({ transactions: [] });
};

const constraints = { maxExecutionCostUsdc: 5, maxIntelligenceBudgetUsdc: 1, maxCapitalExpenditureUsdc: 100, maxSlippageBps: 50, minTreasuryReserveUsdc: 0,
  allowCrossChainFunding: false, requireHumanApproval: true, allowedFundingSources: ["hedera_local"], allowedFundingNetworks: ["hedera"],
  allowedFundingAssets: ["USDC"], executionRestrictions: "" };
const objective = await store.createObjective(db, owner, ws.id, { name: "Payroll float", destinationAccountId: "0.0.7001", asset: "USDC",
  targetAmount: "80000000", deadline: new Date(Date.now() + 7_200_000).toISOString(), constraints });

const due = () => sql("update workspace_monitoring set next_check_at = now() where enabled");
const sweep = async (dispatchId = null) => {
  await due();
  return monitoring.runSweep(db, dispatchId);
};
const open = async () => (await monitoring.getMonitoring(db, owner, ws.id)).conditions;
const events = async (type) => (await sql("select * from agent_events where workspace_id = $1 and event_type = $2 order by occurred_at", [ws.id, type])).rows;

test("monitoring is opt-in, writer-controlled, interval-bounded and never runs for demo workspaces", async () => {
  assert.equal((await monitoring.getMonitoring(db, viewer, ws.id)).settings.enabled, false);
  await assert.rejects(monitoring.updateMonitoring(db, viewer, ws.id, { enabled: true }), { code: "forbidden" });
  await assert.rejects(monitoring.updateMonitoring(db, outsider, ws.id, { enabled: true }), { code: "forbidden" });
  await assert.rejects(monitoring.updateMonitoring(db, owner, ws.id, { enabled: true, intervalMinutes: 1 }), { code: "invalid" });
  await assert.rejects(monitoring.updateMonitoring(db, owner, demo.id, { enabled: true }), { message: "Monitoring requires a testnet or mainnet workspace." });
  const on = await monitoring.updateMonitoring(db, operator, ws.id, { enabled: true, intervalMinutes: 5 });
  assert.deepEqual([on.enabled, on.intervalMinutes, on.enabledBy], [true, 5, operator]);
  assert.ok(on.nextCheckAt);
});

test("a sweep observes genuine balances, persists them as verified memory and detects a shortfall once", async () => {
  const result = await sweep();
  assert.deepEqual([result.checked, result.failures], [1, 0]);
  const conditions = await open();
  const shortfall = conditions.find((c) => c.kind === "liquidity_shortfall");
  assert.deepEqual([shortfall.subject, shortfall.detail.amount, shortfall.detail.decimals, shortfall.detail.message],
    [objective.id, "30000000", 6, "Liquidity shortfall detected."]);
  assert.ok(shortfall.basis.evaluatedAt && shortfall.basis.policyVersion);
  const settings = (await monitoring.getMonitoring(db, owner, ws.id)).settings;
  assert.ok(settings.lastSucceededAt && Date.parse(settings.nextCheckAt) > Date.now() + 4 * 60_000, "next check follows the interval");

  await sweep();
  await sweep();
  assert.equal((await events("condition_detected")).filter((e) => e.detail.kind === "liquidity_shortfall").length, 1, "no duplicate alerts");
  const again = (await open()).find((c) => c.kind === "liquidity_shortfall");
  assert.equal(again.id, shortfall.id);
  assert.ok(Date.parse(again.lastObservedAt) > Date.parse(shortfall.lastObservedAt), "continued conditions advance last_observed_at");

  balances["0.0.7001"] = 60_000_000;
  await sweep();
  const changed = (await open()).find((c) => c.kind === "liquidity_shortfall");
  assert.equal(changed.detail.amount, "20000000");
  assert.equal((await events("condition_changed")).length, 1, "material change emits one event");
});

test("provider failures report stale data and network outages without resolving or inventing balance conditions", async () => {
  mirrorUp = false;
  const before = await sql("select count(*)::int as n from asset_snapshots where workspace_id = $1", [ws.id]);
  // Test-only clock shift: snapshots are append-only, so the owner briefly lifts the trigger to age them past 5 minutes.
  await sql(`alter table asset_snapshots disable trigger asset_snapshots_append_only;
    update asset_snapshots set observed_at = observed_at - interval '10 minutes' where workspace_id = '${ws.id}';
    alter table asset_snapshots enable trigger asset_snapshots_append_only;`);
  await sweep();
  const kinds = (await open()).map((c) => c.kind).sort();
  assert.ok(kinds.includes("observation_stale") && kinds.includes("network_unavailable"));
  assert.ok(kinds.includes("liquidity_shortfall"), "an unknown balance never clears a shortfall");
  assert.equal((await sql("select count(*)::int as n from asset_snapshots where workspace_id = $1", [ws.id])).rows[0].n, before.rows[0].n,
    "no snapshot is fabricated when the provider fails");
  assert.equal((await open()).find((c) => c.kind === "network_unavailable").subject, "hedera-testnet");

  mirrorUp = true;
  balances["0.0.7001"] = 90_000_000;
  await sweep();
  const after = (await open()).map((c) => c.kind);
  assert.ok(!after.includes("observation_stale") && !after.includes("network_unavailable") && !after.includes("liquidity_shortfall"));
  const cleared = (await events("condition_resolved")).map((e) => e.detail.message);
  assert.ok(cleared.includes("Liquidity shortfall cleared.") && cleared.includes("Balance observation stale cleared."));
  assert.equal((await sql("select count(*)::int as n from monitoring_conditions where workspace_id = $1 and resolved_at is not null", [ws.id])).rows[0].n >= 3, true);
});

test("deadlines, expired evidence, revoked providers and emergency pause are detected deterministically", async () => {
  await store.createObligation(db, owner, ws.id, { name: "Vendor", asset: "USDC", amount: "1000000",
    destinationAccountId: "0.0.7003", deadline: new Date(Date.now() + 3_600_000).toISOString() });
  const late = await store.createObjective(db, owner, ws.id, { name: "Late", destinationAccountId: "0.0.7001", asset: "USDC", targetAmount: "1000000",
    deadline: new Date(Date.now() + 60_000).toISOString(), constraints });
  await sql("update objectives set deadline = now() - interval '1 minute' where id = $1", [late.id]);
  const [{ id: provider }] = (await sql(`insert into evidence_providers (workspace_id, ens_name, service_category, endpoint, max_price_usdc, revoked_at)
    values ($1, 'probe.axiom.eth', 'liquidity', 'https://probe.example', 1000, now()) returning id`, [ws.id])).rows;
  await sql(`insert into evidence_records (workspace_id, provider_id, evidence_type, provenance, cost_usdc, acquired_at, expires_at, verification_status)
    values ($1, $2, 'liquidity', 'https://probe.example/q', 100, now() - interval '2 hours', now() - interval '1 hour', 'valid')`, [ws.id, provider]);
  await store.createPolicyVersion(db, owner, ws.id, { ...policy, executionPaused: true });
  try {
    await sweep();
    const kinds = new Set((await open()).map((c) => c.kind));
    for (const k of ["obligation_due", "objective_expired", "evidence_expired", "provider_revoked", "execution_paused"]) assert.ok(kinds.has(k), k);
    assert.equal((await open()).find((c) => c.kind === "objective_expired").objectiveId, late.id);
  } finally {
    await store.createPolicyVersion(db, owner, ws.id, { ...policy, executionPaused: false });
  }
  await sweep();
  assert.ok(!(await open()).some((c) => c.kind === "execution_paused"), "lifting the pause resolves the condition");
});

test("financial memory is classified, bounded, paginated and isolated by workspace and environment", async () => {
  const [{ id: strategy }] = (await sql(`insert into strategies (workspace_id, objective_id, category, allocations, operations, estimated_settlement,
    estimated_cost_usdc) values ($1, $2, 'hedera_local', '[]', '[]', 80000000, 20000) returning id`, [ws.id, objective.id])).rows;
  await sql(`insert into simulations (workspace_id, strategy_id, scenario, conditions, feasible, expected_settlement, expected_cost_usdc)
    values ($1, $2, 'congestion', '{}', true, 79000000, 25000)`, [ws.id, strategy]);

  const all = await memory.queryFinancialMemory(db, viewer, ws.id, { limit: 200 });
  assert.equal(all.environment, "testnet");
  const byKind = (k) => all.records.filter((r) => r.kind === k);
  assert.ok(byKind("balance").length >= 2 && byKind("balance").every((r) => r.classification === "verified" && r.source === "mirror_node"));
  assert.equal(byKind("balance").find((r) => r.assetId === USDC).decimals, 6);
  assert.deepEqual(byKind("simulation").map((r) => r.classification), ["simulation"], "simulations are never verified experience");
  assert.deepEqual(byKind("strategy").map((r) => r.classification), ["estimate"]);
  assert.ok(byKind("configuration").length >= 3 && byKind("condition").length > 0);
  assert.ok(all.records.every((r) => r.workspaceId === ws.id && r.environment === "testnet"));

  const verified = await memory.queryFinancialMemory(db, owner, ws.id, { classifications: ["verified"], kinds: ["balance"], assetId: USDC, network: "hedera-testnet" });
  assert.ok(verified.records.length && verified.records.every((r) => r.assetId === USDC));
  const shortfalls = await memory.queryFinancialMemory(db, owner, ws.id, { kinds: ["condition"], match: { kind: "liquidity_shortfall" } });
  assert.ok(shortfalls.records.length && shortfalls.records.every((r) => r.detail.kind === "liquidity_shortfall" && r.amount));
  assert.deepEqual((await memory.queryFinancialMemory(db, owner, ws.id, { from: new Date(Date.now() + 60_000).toISOString() })).records, []);
  assert.deepEqual((await memory.queryFinancialMemory(db, owner, ws.id, { environment: "mainnet" })).records, [], "no cross-environment mixing");

  const seen = [];
  let cursor;
  do {
    const page = await memory.queryFinancialMemory(db, owner, ws.id, { limit: 3, cursor });
    seen.push(...page.records.map((r) => r.id));
    cursor = page.nextCursor;
  } while (cursor);
  assert.deepEqual(seen, all.records.map((r) => r.id), "keyset pages neither skip nor repeat");

  await monitoring.updateMonitoring(db, outsider, other.id, { enabled: true });
  await sweep();
  assert.ok((await memory.queryFinancialMemory(db, outsider, other.id)).records.every((r) => r.workspaceId === other.id));
  assert.ok(!(await memory.queryFinancialMemory(db, owner, ws.id, { limit: 200 })).records.some((r) => r.workspaceId === other.id));
  await assert.rejects(memory.queryFinancialMemory(db, outsider, ws.id), { code: "forbidden" });
  await assert.rejects(memory.queryFinancialMemory(db, owner, ws.id, { kinds: ["vectors"] }), { code: "invalid" });
  const dlh = await memory.moduleMemory(db, owner, ws.id, "dynamic-liquidity-horizon");
  assert.ok(dlh.records.every((r) => ["balance", "condition", "configuration"].includes(r.kind) && r.classification !== "simulation"));
  await assert.rejects(memory.moduleMemory(db, owner, ws.id, "unknown-module"), { code: "invalid" });
  await monitoring.updateMonitoring(db, outsider, other.id, { enabled: false });
});

test("verified execution outcomes require a confirmed on-chain operation", async () => {
  const [{ id: strategy }] = (await sql(`insert into strategies (workspace_id, objective_id, category, allocations, operations, estimated_settlement,
    estimated_cost_usdc) values ($1, $2, 'hedera_local', '[]', '[]', 1, 1) returning id`, [ws.id, objective.id])).rows;
  const [{ id: policyId }] = (await sql("select id from financial_policies where workspace_id = $1 order by version desc limit 1", [ws.id])).rows;
  const [{ id: authorization }] = (await sql(`insert into authorizations (workspace_id, policy_id, objective_id, strategy_id, approved_operations,
    max_amount_usdc, authorized_by, reference, expires_at) values ($1, $2, $3, $4, '{settlement-transfer}', 1, $5, 'ref-406', now() + interval '1 hour')
    returning id`, [ws.id, policyId, objective.id, strategy, owner])).rows;
  const [{ id: execution }] = (await sql(`insert into executions (workspace_id, objective_id, strategy_id, authorization_id, idempotency_key)
    values ($1, $2, $3, $4, 'exec-406') returning id`, [ws.id, objective.id, strategy, authorization])).rows;
  const insert = (verification) => sql(`insert into financial_observations (workspace_id, kind, execution_id, network, asset_id, observed_amount,
    observed_at, source, verification) values ($1, 'execution_cost', $2, 'hedera-testnet', $3, 100, now(), 'execution_receipt', $4)`, [ws.id, execution, USDC, verification]);
  await assert.rejects(insert("verified"), sqlState("23514"));
  await insert("unverified");
  const records = (await memory.queryFinancialMemory(db, owner, ws.id, { kinds: ["observation"] })).records;
  assert.deepEqual(records.map((r) => r.classification), ["unverified"]);
});

test("the sweep advances agent runs with no browser, prevents overlap and only scheduled dispatches count as successes", async () => {
  balances["0.0.7001"] = 90_000_000;
  const target = await store.createObjective(db, owner, ws.id, { name: "Background", destinationAccountId: "0.0.7001", asset: "USDC",
    targetAmount: "1000000", deadline: new Date(Date.now() + 3_600_000).toISOString(), constraints });
  const { run } = await agent.createAgentRun(db, owner, ws.id, target.id);
  const [claimedTask] = (await sql("update agent_tasks set status = 'running', fence = fence + 1, attempts = 1, lease_expires_at = now() - interval '1 second' where run_id = $1 and key = 'validate_objective' returning id", [run.id])).rows;
  assert.ok(claimedTask, "simulates a worker that died mid-task");

  assert.equal((await sql("select due_tasks from axiom_private.sweep_backlog()")).rows[0].due_tasks, 1, "dependency-blocked tasks are not counted as due");
  await sql("update scheduler_state set lease_until = now() + interval '30 seconds' where name = 'sweep'");
  assert.deepEqual(await monitoring.runSweep(db, null), { skipped: true }, "overlapping sweeps are refused");
  await sql("update scheduler_state set lease_until = null, dispatch_id = gen_random_uuid() where name = 'sweep'");

  const manual = await monitoring.runSweep(db, "00000000-0000-4000-8000-000000000000");
  assert.equal(manual.scheduled, false);
  assert.equal((await sql("select last_succeeded_at from scheduler_state")).rows[0].last_succeeded_at, null, "unscheduled sweeps are not proof of Cron");
  assert.equal((await agent.getAgentRun(db, owner, ws.id, run.id)).run.status, "completed", "progressed without any client");
  const log = (await agent.listRunEvents(db, owner, ws.id, run.id)).events;
  assert.ok(log.some((e) => e.detail.message === "Agent task resumed."));

  const [{ dispatch_id: dispatchId }] = (await sql("select dispatch_id from scheduler_state")).rows;
  const scheduled = await monitoring.runSweep(db, dispatchId);
  assert.equal(scheduled.scheduled, true);
  const state = (await sql("select * from scheduler_state")).rows[0];
  assert.ok(state.last_succeeded_at && state.last_duration_ms >= 0 && state.lease_until === null);
});

test("a monitoring owner who loses write access stops monitoring instead of acting with stale authority", async () => {
  await sql("update workspace_members set role = 'viewer' where workspace_id = $1 and user_id = $2", [ws.id, operator]);
  try {
    const result = await sweep();
    assert.equal(result.failures, 1);
    const { settings } = await monitoring.getMonitoring(db, owner, ws.id);
    assert.deepEqual([settings.enabled, settings.lastError], [false, "Monitoring stopped: the enabling member lost write access."]);
    assert.equal((await sweep()).checked + (await sweep()).failures, 0, "disabled monitoring produces no new work");
  } finally {
    await sql("update workspace_members set role = 'operator' where workspace_id = $1 and user_id = $2", [ws.id, operator]);
  }
  assert.ok((await memory.queryFinancialMemory(db, owner, ws.id, { kinds: ["balance"] })).records.length, "history is kept when monitoring stops");
});

test("scheduler status and the sweep endpoint enforce short-lived HMAC request binding, reject static Bearer tokens, and block replays", async () => {
  const { createHmac, randomUUID } = await import("node:crypto");
  assert.deepEqual(await monitoring.schedulerStatus(db), { status: "disabled", detail: "CRON_SECRET is not configured.", lastSucceededAt: null });
  const secret = "c".repeat(40);
  process.env.CRON_SECRET = secret;
  try {
    assert.equal((await monitoring.schedulerStatus(db)).status, "operational", "a scheduled success was just recorded");
    await sql("update scheduler_state set last_succeeded_at = now() - interval '1 hour'");
    assert.equal((await monitoring.schedulerStatus(db)).status, "unavailable");
    const route = await loadSource("src/app/api/agent/process/route.ts");
    assert.equal(route.GET, undefined, "state changes require POST");

    // Static Bearer tokens (including exact CRON_SECRET) are strictly rejected to keep pg_net queues secret-free.
    const callRaw = (headers = {}, body) =>
      route.POST(new Request("http://localhost/api/agent/process", { method: "POST", headers, body }));
    assert.equal((await callRaw()).status, 401);
    assert.equal((await callRaw({ authorization: `Bearer ${"c".repeat(39)}x` })).status, 401);
    assert.equal((await callRaw({ authorization: `Bearer ${secret}` })).status, 401);

    const sign = (dispatchId, ts, path = "/api/agent/process", s = secret) =>
      createHmac("sha256", s).update(`v1.${ts}.${dispatchId}.${path}`, "utf8").digest("hex");
    const nowSec = Math.floor(Date.now() / 1000);
    const id1 = randomUUID();
    const sig1 = sign(id1, nowSec);

    // Wrong path binding or stale timestamp fails closed (401)
    assert.equal((await callRaw({
      "content-type": "application/json",
      "x-axiom-dispatch-id": id1,
      "x-axiom-timestamp": String(nowSec - 300),
      "x-axiom-path": "/api/agent/process",
      "x-axiom-signature": sign(id1, nowSec - 300),
    }, JSON.stringify({ dispatchId: id1 }))).status, 401);
    assert.equal((await callRaw({
      "content-type": "application/json",
      "x-axiom-dispatch-id": id1,
      "x-axiom-timestamp": String(nowSec),
      "x-axiom-path": "/api/wrong",
      "x-axiom-signature": sign(id1, nowSec, "/api/wrong"),
    }, JSON.stringify({ dispatchId: id1 }))).status, 401);

    // Valid short-lived HMAC request passes auth without Origin header (reaches 503 because DATABASE_URL is unset in unit tests)
    const validHeaders = {
      "content-type": "application/json",
      "x-axiom-dispatch-id": id1,
      "x-axiom-timestamp": String(nowSec),
      "x-axiom-path": "/api/agent/process",
      "x-axiom-signature": sig1,
    };
    assert.equal((await callRaw(validHeaders, JSON.stringify({ dispatchId: id1 }))).status, 503);
    // Atomic replay protection rejects reusing the exact same signed request
    assert.equal((await callRaw(validHeaders, JSON.stringify({ dispatchId: id1 }))).status, 401);
  } finally {
    delete process.env.CRON_SECRET;
  }
});
