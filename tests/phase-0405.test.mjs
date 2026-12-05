import assert from "node:assert/strict";
import test from "node:test";
import { PrivateKey } from "@hiero-ledger/sdk";
import { sqlState, testDb } from "./helpers/pglite.mjs";
import { loadSource } from "./helpers/test-env.mjs";

const store = await loadSource("src/lib/server/store.ts");
const agent = await loadSource("src/lib/server/agent.ts");
const { HEDERA_NETWORKS } = await loadSource("src/lib/networks.ts");
const { DEFAULT_FINANCIAL_POLICY } = await loadSource("src/lib/workspace-storage.ts");

const { db, sql } = await testDb();
// Stand-ins for Supabase's realtime/auth schemas so the broadcast trigger and channel policy run for real.
await sql(`create schema realtime; create table realtime.sent (payload jsonb, event text, topic text, private boolean);
  create function realtime.send(payload jsonb, event text, topic text, private boolean) returns void language sql
    as $$ insert into realtime.sent values (payload, event, topic, private) $$;
  create schema auth; create function auth.uid() returns uuid language sql stable
    as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;`);

const USDC = HEDERA_NETWORKS.testnet.usdcAsset.identifier;
const owner = await store.ensureUser(db, "supabase:11111111-1111-4111-8111-111111111111");
const operator = await store.ensureUser(db, "supabase:p405-operator");
const viewer = await store.ensureUser(db, "supabase:p405-viewer");
const intruder = await store.ensureUser(db, "supabase:22222222-2222-4222-8222-222222222222");

const key = PrivateKey.generateED25519();
const challenge = await store.createWalletChallenge(db, owner, { network: "hedera-testnet", accountId: "0.0.6001", domain: "axiom.test" });
await store.verifyWalletChallenge(db, owner, { challengeId: challenge.id,
  signature: Buffer.from(key.sign(Buffer.from(`\x19Hedera Signed Message:\n${challenge.message.length}${challenge.message}`))).toString("hex") },
async () => ({ _type: "ED25519", key: key.publicKey.toStringRaw() }));
const policy = { ...DEFAULT_FINANCIAL_POLICY, maxIntelligenceBudgetUsdc: 2, maxCapitalExpenditureUsdc: 200 };
const ws = await store.createWorkspace(db, owner, { name: "Phase 04.05", environment: "testnet", settlementAccountId: "0.0.6001",
  settlementAsset: "USDC", displayCurrency: "USD", policy });
await sql("insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'operator'), ($1, $3, 'viewer')", [ws.id, operator, viewer]);
await store.addWorkspaceWallet(db, owner, ws.id, { network: "hedera-testnet", address: "0.0.6001", role: "settlement" });

let usdcBalance = 50_000_000;
let mirrorUp = true;
globalThis.fetch = async (input) => {
  const url = String(input instanceof Request ? input.url : input);
  if (!mirrorUp) return new Response("unavailable", { status: 503 });
  if (url.includes("/tokens")) return Response.json({ tokens: [{ token_id: USDC, balance: usdcBalance }] });
  if (url.includes("/api/v1/accounts/")) return Response.json({ account: "0.0.6001", balance: { balance: 100_000_000 } });
  return Response.json({ transactions: [] });
};

let n = 0;
const objective = (targetAmount, extra = {}) => store.createObjective(db, owner, ws.id, {
  name: `Objective ${++n}`, destinationAccountId: "0.0.6001", asset: "USDC", targetAmount, deadline: new Date(Date.now() + 3_600_000).toISOString(),
  constraints: { maxExecutionCostUsdc: 5, maxIntelligenceBudgetUsdc: 1, maxCapitalExpenditureUsdc: 100, maxSlippageBps: 50, minTreasuryReserveUsdc: 0,
    allowCrossChainFunding: false, requireHumanApproval: true, allowedFundingSources: ["hedera_local"], allowedFundingNetworks: ["hedera"],
    allowedFundingAssets: ["USDC"], executionRestrictions: "" },
  ...extra,
});
const start = async (target, user = owner) => (await agent.createAgentRun(db, user, ws.id, (await objective(target)).id)).run;
const advance = (run, user = owner) => agent.processRun(db, user, ws.id, run.id);
const events = async (run, after = 0) => (await agent.listRunEvents(db, owner, ws.id, run.id, after)).events;
const statusOf = (view) => Object.fromEntries(view.tasks.map((t) => [t.key, t.status]));
const dueNow = (run) => sql("update agent_tasks set not_before = now() where run_id = $1", [run.id]);
const setPolicy = (changes) => store.createPolicyVersion(db, owner, ws.id, { ...policy, ...changes });

test("migration adds runs, leased tasks, ordered run events and the improve stage under RLS", async () => {
  const { rows } = await sql("select relname, relrowsecurity from pg_class where relname in ('agent_runs', 'agent_tasks') order by relname");
  assert.deepEqual(rows.map((r) => [r.relname, r.relrowsecurity]), [["agent_runs", true], ["agent_tasks", true]]);
  await sql("insert into agent_events (workspace_id, stage, event_type) values ($1, 'improve', 'probe')", [ws.id]);
  assert.equal(agent.canTransition("anticipate", "challenge"), true, "forward moves may skip stages");
  assert.equal(agent.canTransition("challenge", "anticipate"), true, "anticipate may be revisited for fresh context");
  assert.equal(agent.canTransition("evaluate", "construct"), false);
});

test("transient treasury failures retry with backoff, then fail retryably; retry revisits anticipate with fresh data", async () => {
  usdcBalance = 50_000_000;
  mirrorUp = false;
  const run = await start("1000000");
  let view = await advance(run);
  const load = view.tasks.find((t) => t.key === "load_treasury_context");
  assert.deepEqual([view.run.status, load.status, load.attempts], ["waiting", "pending", 1]);
  assert.ok(Date.parse(load.notBefore) > Date.now() + 3000, "backoff delays the next attempt");
  assert.equal(load.error.message, "Treasury observation unavailable.");
  assert.equal((await advance(run)).processed, 0, "not retried before backoff elapses");
  for (let i = 0; i < 2; i++) {
    await dueNow(run);
    view = await advance(run);
  }
  assert.equal(view.run.status, "failed");
  assert.deepEqual(view.run.failure, { code: "unavailable", message: "Treasury observation unavailable.", retryable: true });

  mirrorUp = true;
  await assert.rejects(agent.retryAgentRun(db, viewer, ws.id, run.id), { code: "forbidden" });
  await agent.retryAgentRun(db, owner, ws.id, run.id);
  view = await advance(run);
  assert.equal(view.run.status, "completed");
  const log = await events(run);
  assert.ok(log.some((e) => e.eventType === "run_retried"));
});

test("a covered objective completes the lifecycle with explicit skips, ordered events and no execution records", async () => {
  usdcBalance = 50_000_000;
  const run = await start("40000000");
  assert.equal(run.status, "queued");
  const view = await advance(run);
  assert.equal(view.run.status, "completed");
  assert.equal(view.run.stage, "anticipate", "skipped stages are never entered");
  assert.deepEqual(view.run.result, { settlement: "not_performed", waitingFor: [] });
  const s = statusOf(view);
  assert.deepEqual([s.validate_objective, s.load_treasury_context, s["dynamic-liquidity-horizon"]], ["completed", "completed", "completed"]);
  assert.ok(view.tasks.slice(3).every((t) => t.status === "skipped"));
  const ctx = view.tasks[1].result;
  assert.equal(ctx.observedSettlementBalance, "50000000");
  assert.equal(ctx.unit.decimals, 6);
  assert.ok(ctx.evaluatedAt && ctx.provenance[0].source === "mirror_node" && ctx.provenance[0].observedAt);
  assert.deepEqual(view.tasks[0].result.permissions, { analysis: true, execution: false });
  assert.equal(view.tasks[2].result.shortfall, "0");

  const log = await events(run);
  assert.deepEqual(log.map((e) => e.runSeq), log.map((_, i) => i + 1), "gap-free per-run cursor");
  assert.equal(log.at(-1).eventType, "run_completed");
  assert.ok(log.some((e) => e.detail.message === "Loading treasury context."));
  assert.ok(log.some((e) => e.detail.message === "Objective validated."));
  assert.deepEqual((await events(run, log.length - 2)).map((e) => e.runSeq), [log.length - 1, log.length]);
  const allowed = new Set(["task", "status", "attempt", "message", "notBefore", "recovered", "code", "from", "to", "revisit", "skipped", "policyVersion"]);
  assert.ok(log.every((e) => Object.keys(e.detail).every((k) => allowed.has(k))), "events carry structured status only");
  const [{ count }] = (await sql(`select (select count(*) from executions) + (select count(*) from authorizations)
    + (select count(*) from capital_allocations) + (select count(*) from execution_operations) as count`)).rows;
  assert.equal(Number(count), 0, "orchestration never authorizes, reserves or moves funds");
});

test("a shortfall blocks on unavailable modules instead of inventing results; duplicate runs are refused", async () => {
  usdcBalance = 10_000_000;
  const obj = await objective("40000000");
  const first = await agent.createAgentRun(db, owner, ws.id, obj.id);
  const again = await agent.createAgentRun(db, operator, ws.id, obj.id);
  assert.deepEqual([first.created, again.created, again.run.id], [true, false, first.run.id]);
  await assert.rejects(sql(`insert into agent_runs (workspace_id, objective_id, initiated_by, policy_version, objective_revision, deadline)
    select workspace_id, objective_id, initiated_by, policy_version, objective_revision, deadline from agent_runs where id = $1`, [first.run.id]),
  sqlState("23505"));

  const view = await advance(first.run);
  assert.equal(view.run.status, "blocked");
  assert.equal(view.run.stage, "investigate");
  assert.deepEqual(view.run.result.waitingFor, ["contextual-evidence-intelligence", "intelligence-portfolio-optimizer"]);
  const cei = view.tasks.find((t) => t.key === "contextual-evidence-intelligence");
  assert.deepEqual(cei.result, { availability: "unavailable", message: "Evidence unavailable." });
  assert.equal(view.tasks.find((t) => t.key === "intelligence-portfolio-optimizer").result.message, "Waiting for intelligence engine.");
  assert.equal(view.tasks.find((t) => t.key === "dynamic-liquidity-horizon").result.shortfall, "30000000");
  assert.ok(view.tasks.slice(5).every((t) => t.status === "pending"), "dependents wait; nothing is fabricated");
  assert.equal((await events(first.run)).at(-1).detail.message, "Evidence unavailable.");
});

test("non-transient failures are not retried and the run cannot be retried", async () => {
  const obj = await objective("1000000", { asset: "HBAR" });
  const { run } = await agent.createAgentRun(db, owner, ws.id, obj.id);
  const view = await advance(run);
  assert.equal(view.run.status, "failed");
  assert.deepEqual(view.run.failure, { code: "invalid", message: "Shortfall unavailable for this objective asset.", retryable: false });
  assert.equal(view.tasks.find((t) => t.key === "dynamic-liquidity-horizon").attempts, 1);
  await assert.rejects(agent.retryAgentRun(db, owner, ws.id, run.id), { code: "conflict" });
});

test("expired leases are recovered, stale workers are fenced out, and claims are exclusive", async () => {
  const run = await start("1000000");
  const claim = async (user, runId = run.id) => {
    const client = await db.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('axiom.user_id', $1, true)", [user]);
      return (await client.query("select * from axiom_private.claim_agent_task($1, 60)", [runId])).rows;
    } finally {
      await client.query("commit");
      await client.release();
    }
  };
  const [first] = await claim(owner);
  assert.equal(first.task_key, "validate_objective");
  assert.deepEqual(await claim(owner), [], "dependents are not claimable while a lease is held");
  assert.deepEqual(await claim(intruder), [], "non-members cannot claim");
  assert.deepEqual(await claim(owner, null), [], "global claims are internal only");

  await sql("update agent_tasks set lease_expires_at = now() - interval '1 second' where id = $1", [first.task_id]);
  const view = await advance(run);
  assert.equal(view.run.status, "completed");
  const log = await events(run);
  assert.ok(log.some((e) => e.eventType === "task_started" && e.detail.recovered && e.detail.message === "Interrupted task resumed."));
  const stale = await sql("update agent_tasks set status = 'failed' where id = $1 and fence = $2 and status = 'running'", [first.task_id, first.fence]);
  assert.equal(stale.affectedRows ?? 0, 0, "the interrupted worker's fence no longer matches");
});

test("cancellation is idempotent, fences tasks and stops processing; viewers cannot cancel", async () => {
  usdcBalance = 10_000_000;
  const run = await start("40000000");
  await assert.rejects(agent.cancelAgentRun(db, viewer, ws.id, run.id), { code: "forbidden" });
  await assert.rejects(agent.cancelAgentRun(db, intruder, ws.id, run.id), { code: "forbidden" });
  const cancelled = await agent.cancelAgentRun(db, operator, ws.id, run.id);
  assert.equal(cancelled.status, "cancelled");
  assert.equal((await agent.cancelAgentRun(db, owner, ws.id, run.id)).status, "cancelled");
  const view = await advance(run);
  assert.equal(view.processed, 0);
  assert.ok(view.tasks.every((t) => t.status === "cancelled"));
  assert.equal((await events(run)).filter((e) => e.detail.message === "Run cancelled.").length, 1);
  assert.equal((await start("40000000")).status, "queued", "a cancelled run never blocks a new one");
});

test("objective edits, policy changes, deadlines and emergency pause invalidate or hold runs", async () => {
  usdcBalance = 10_000_000;
  const obj = await objective("40000000");
  const { run } = await agent.createAgentRun(db, owner, ws.id, obj.id);
  await store.updateObjective(db, owner, ws.id, obj.id, { targetAmount: "45000000" });
  let view = await advance(run);
  assert.deepEqual([view.run.status, view.run.failure.code], ["failed", "objective_changed"]);
  assert.ok(view.tasks.every((t) => t.status === "cancelled"));

  const held = await objective("40000000");
  const blocked = (await agent.createAgentRun(db, owner, ws.id, held.id)).run;
  assert.equal((await advance(blocked)).run.status, "blocked");
  await setPolicy({ maxIntelligenceBudgetUsdc: 1.5 });
  const fresh = (await agent.createAgentRun(db, owner, ws.id, held.id)).run;
  assert.notEqual(fresh.id, blocked.id);
  assert.equal((await agent.getAgentRun(db, owner, ws.id, blocked.id)).run.failure.code, "policy_changed", "new runs invalidate superseded ones");

  const pending = await objective("1000000");
  await setPolicy({ executionPaused: true });
  try {
    await assert.rejects(agent.createAgentRun(db, owner, ws.id, pending.id), { code: "conflict", message: "Paused by emergency controls." });
    view = await advance(fresh);
    assert.deepEqual([view.run.status, view.run.result.blockedBy], ["blocked", "execution_paused"]);
    assert.equal(view.tasks[0].attempts, 0, "a pause does not consume retry attempts");
    await assert.rejects(agent.retryAgentRun(db, owner, ws.id, fresh.id), { message: "Paused by emergency controls." });
  } finally {
    await setPolicy({ executionPaused: false });
  }

  const late = await start("1000000");
  await sql("update agent_runs set deadline = now() - interval '1 second' where id = $1", [late.id]);
  view = await advance(late);
  assert.deepEqual([view.run.status, view.run.failure.code, view.processed], ["failed", "deadline_passed", 0]);
});

test("an initiator who loses write access has their run aborted, not executed with stale authority", async () => {
  usdcBalance = 50_000_000;
  const run = await start("1000000", operator);
  await sql("update workspace_members set role = 'viewer' where workspace_id = $1 and user_id = $2", [ws.id, operator]);
  try {
    const view = await advance(run, owner);
    assert.deepEqual([view.run.status, view.run.failure.code], ["failed", "access_revoked"]);
    assert.ok(view.tasks.every((t) => t.status === "cancelled"));
  } finally {
    await sql("update workspace_members set role = 'operator' where workspace_id = $1 and user_id = $2", [ws.id, operator]);
  }
  await assert.rejects(agent.getAgentRun(db, intruder, ws.id, run.id), { code: "forbidden" });
  await assert.rejects(agent.listRunEvents(db, intruder, ws.id, run.id), { code: "forbidden" });
  await assert.rejects(agent.createAgentRun(db, viewer, ws.id, (await objective("1000000")).id), { code: "forbidden" });
});

test("the internal sweep advances due runs without a user context", async () => {
  usdcBalance = 50_000_000;
  const run = await start("1000000");
  const { processed } = await agent.processDueTasks(db);
  assert.ok(processed >= 3);
  assert.equal((await agent.getAgentRun(db, owner, ws.id, run.id)).run.status, "completed");
});

test("committed run events broadcast a cursor-only payload to private run and workspace topics", async () => {
  await sql("delete from realtime.sent");
  const run = await start("1000000");
  const { rows } = await sql("select * from realtime.sent order by topic");
  assert.deepEqual(rows.map((r) => [r.topic, r.event, r.private]), [[`run:${run.id}`, "agent_event", true], [`workspace:${ws.id}`, "agent_event", true]]);
  assert.deepEqual(Object.keys(rows[0].payload).sort(), ["eventType", "runId", "seq", "stage"]);
  await sql("insert into agent_events (workspace_id, stage, event_type) values ($1, 'anticipate', 'legacy')", [ws.id]);
  assert.equal((await sql("select count(*)::int as n from realtime.sent")).rows[0].n, 2, "non-run events are not broadcast");

  await sql("drop function realtime.send(jsonb, text, text, boolean)");
  await start("2000000");
  assert.ok((await sql("select count(*)::int as n from agent_events where event_type = 'run_created'")).rows[0].n > 0, "persistence never depends on Realtime");

  const canReceive = async (sub, topic) => {
    await sql("select set_config('request.jwt.claim.sub', $1, false)", [sub]);
    return (await sql("select axiom_private.can_receive_topic($1) as ok", [topic])).rows[0].ok;
  };
  assert.equal(await canReceive("11111111-1111-4111-8111-111111111111", `run:${run.id}`), true);
  assert.equal(await canReceive("11111111-1111-4111-8111-111111111111", `workspace:${ws.id}`), true);
  assert.equal(await canReceive("22222222-2222-4222-8222-222222222222", `run:${run.id}`), false, "non-members are refused");
  assert.equal(await canReceive("11111111-1111-4111-8111-111111111111", "public:anything"), false);
});

test("the internal processing endpoint requires the shared secret", async () => {
  process.env.CRON_SECRET = "s".repeat(40);
  const { GET } = await loadSource("src/app/api/agent/process/route.ts");
  const call = (authorization) => GET(new Request("http://localhost/api/agent/process", { headers: authorization ? { authorization } : {} }));
  assert.equal((await call()).status, 401);
  assert.equal((await call("Bearer wrong")).status, 401);
  assert.equal((await call(`Bearer ${"s".repeat(40)}`)).status, 503, "authorized; no DATABASE_URL in unit tests");
  delete process.env.CRON_SECRET;
});
