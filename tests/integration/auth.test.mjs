// End-to-end Supabase Auth tests against the production build (`npm run build` first) and the real Supabase project.
// Throwaway Ethereum keys sign real SIWE messages; no private key, approval or transaction is ever sent anywhere.
// Test users and test-tagged records persist by design (auth users need the admin API to delete; history is append-only).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import path from "node:path";
import test from "node:test";
import pg from "pg";
import { createServerClient } from "@supabase/ssr";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createSiweMessage, generateSiweNonce } from "viem/siwe";

const { DATABASE_MIGRATION_URL, DATABASE_CA_CERT, NEXT_PUBLIC_SUPABASE_URL: URL_, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: KEY } = process.env;
const web3 = URL_ && KEY
  ? await fetch(`${URL_}/auth/v1/token?grant_type=web3`, { method: "POST", headers: { apikey: KEY, "content-type": "application/json" }, body: "{}" })
      .then((r) => r.json()).then((b) => b.error_code !== "web3_provider_disabled")
  : false;
const skip = !DATABASE_MIGRATION_URL || !URL_ || !KEY ? "Supabase and database variables are required" : false;
const siweUri = process.env.TEST_SIWE_URI || "http://localhost:3000";

async function siwe(supabase) {
  const account = privateKeyToAccount(generatePrivateKey());
  const message = createSiweMessage({ domain: new URL(siweUri).host, uri: siweUri, address: account.address, version: "1", chainId: 1,
    nonce: generateSiweNonce(), issuedAt: new Date(), statement: "Sign in to AXIOM. This authorizes no transaction." });
  return supabase.auth.signInWithWeb3({ chain: "ethereum", message, signature: await account.signMessage({ message }) });
}
const memoryClient = (jar = new Map()) => createServerClient(URL_, KEY, {
  cookies: {
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    setAll: (list) => list.forEach(({ name, value }) => (value ? jar.set(name, value) : jar.delete(name))),
  },
});
const siweRefused = !skip && web3 ? (await siwe(memoryClient())).error?.message : null;
const skipWeb3 = skip || (!web3 && "Enable Authentication > Providers > Web3 Wallet (Ethereum) in Supabase")
  || (siweRefused && `Supabase refused SIWE for ${siweUri} (${siweRefused}); add it to Auth > URL Configuration or set TEST_SIWE_URI`);
// Session-based tests fall back to auto-confirmed email users (no email is sent) when SIWE is unavailable.
const autoconfirm = skip ? false : await fetch(`${URL_}/auth/v1/settings`, { headers: { apikey: KEY } }).then((r) => r.json()).then((b) => b.mailer_autoconfirm);
const skipSession = skipWeb3 && !autoconfirm ? skipWeb3 : skip;

const root = path.resolve(import.meta.dirname, "../..");
const port = 3198;
const base = `http://localhost:${port}`;
const run = randomBytes(4).toString("hex");
const admin = skip ? null : new pg.Client({ connectionString: DATABASE_MIGRATION_URL, ssl: { ca: DATABASE_CA_CERT?.replace(/\\n/g, "\n"), rejectUnauthorized: true } });
let server;
let logs = "";

/** A browser-equivalent cookie jar driven by @supabase/ssr, signed in as a fresh throwaway user. */
async function signIn() {
  const jar = new Map();
  const supabase = memoryClient(jar);
  const { data, error } = skipWeb3
    ? await supabase.auth.signUp({ email: `axiom-test-${run}-${randomBytes(4).toString("hex")}@example.com`, password: randomBytes(18).toString("base64url") })
    : await siwe(supabase);
  assert.equal(error, null, error?.message);
  const cookie = () => [...jar].map(([n, v]) => `${n}=${v}`).join("; ");
  return { supabase, jar, cookie, authId: data.user.id };
}

const call = (path, { cookie, body, origin = base, method = body ? "POST" : "GET", headers = {} } = {}) =>
  fetch(base + path, {
    method,
    headers: { ...headers, ...(cookie ? { cookie } : {}), ...(body ? { "content-type": "application/json", origin } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    redirect: "manual",
  }).then(async (res) => ({ status: res.status, body: await res.json().catch(() => null), setCookie: res.headers.getSetCookie() }));

/** Rewrites the stored session (possibly chunked) and returns a cookie header with it. */
function editSession(jar, edit) {
  const names = [...jar.keys()].filter((n) => /-auth-token(\.\d+)?$/.test(n)).sort();
  const session = JSON.parse(Buffer.from(names.map((n) => jar.get(n)).join("").replace(/^base64-/, ""), "base64url").toString());
  return `${names[0].replace(/\.\d+$/, "")}=base64-${Buffer.from(JSON.stringify(edit(session))).toString("base64url")}`;
}

test.before(async () => {
  if (skip) return;
  await admin.connect();
  server = spawn(process.execPath, [path.join(root, "node_modules/next/dist/bin/next"), "start", "-p", String(port)], { cwd: root });
  server.stdout.on("data", (d) => (logs += d));
  server.stderr.on("data", (d) => (logs += d));
  for (let i = 0; i < 60; i++) {
    if (await fetch(`${base}/api/health`).then((r) => r.ok, () => false)) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`next start did not become ready:\n${logs}`);
});
test.after(async () => {
  server?.kill();
  await admin?.end();
});

test("unauthenticated, cross-origin and forged requests are refused", { skip }, async () => {
  for (const path of ["/api/auth/session", "/api/workspaces", "/api/workspaces/00000000-0000-0000-0000-000000000000"]) {
    const res = await call(path);
    assert.equal(res.status, 401, path);
    assert.deepEqual(res.body, { error: { code: "unauthorized", message: "Sign in to continue." } });
  }
  assert.equal((await call("/api/wallets/challenge", { body: {} })).status, 401);
  assert.equal((await call("/api/wallets/challenge", { body: {}, origin: "https://evil.example" })).status, 403);
  const forged = `sb-${new URL(URL_).hostname.split(".")[0]}-auth-token=base64-${Buffer.from(JSON.stringify({
    access_token: "eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJhdHRhY2tlciJ9.c2ln", refresh_token: "forged", expires_at: 4102444800 })).toString("base64url")}`;
  assert.equal((await call("/api/auth/session", { cookie: forged })).status, 401);
});

test("Web3 sign-in creates exactly one AXIOM user and the session restores on every request", { skip: skipWeb3 }, async () => {
  const a = await signIn();
  const results = await Promise.all(Array.from({ length: 6 }, () => call("/api/auth/session", { cookie: a.cookie() })));
  assert.deepEqual([...new Set(results.map((r) => r.status))], [200]);
  assert.equal(new Set(results.map((r) => r.body.data.user.userId)).size, 1);
  assert.equal(results[0].body.data.user.id, a.authId);
  assert.equal(results[0].body.data.user.provider, "web3");
  const { rows } = await admin.query("select count(*)::int as n from users where identity_ref = $1", [`supabase:${a.authId}`]);
  assert.equal(rows[0].n, 1);
});

test("expired access tokens refresh automatically; revoked access tokens (without refresh tokens) fail all reads & writes", { skip: skipSession }, async () => {
  const a = await signIn();
  const expired = await call("/api/auth/session", { cookie: editSession(a.jar, (s) => ({ ...s, expires_at: Math.floor(Date.now() / 1000) - 60 })) });
  assert.equal(expired.status, 200, "refreshed with the refresh token");
  assert.ok(expired.setCookie.some((c) => c.includes("-auth-token")), "refreshed session is written back to cookies");

  const tampered = editSession(a.jar, (s) => ({ ...s, access_token: s.access_token.replace(/\.[^.]+$/, ".AAAA"), refresh_token: "invalid" }));
  assert.equal((await call("/api/auth/session", { cookie: tampered })).status, 401);
  const dead = editSession(a.jar, (s) => ({ ...s, expires_at: 1, refresh_token: "invalid" }));
  assert.equal((await call("/api/auth/session", { cookie: dead })).status, 401);

  // Isolate the unexpired access token without a valid refresh token before revoking the session.
  const revokedAccessOnly = editSession(a.jar, (s) => ({ ...s, refresh_token: "revoked", expires_at: 4102444800 }));
  await a.supabase.auth.signOut({ scope: "local" });
  assert.equal(a.cookie(), "", "sign-out clears the session cookies");
  assert.equal((await call("/api/auth/session", { cookie: revokedAccessOnly })).status, 401, "revoked access token rejected on /api/auth/session");
  assert.equal((await call("/api/workspaces", { cookie: revokedAccessOnly })).status, 401, "revoked access token rejected on GET /api/workspaces");
  assert.equal((await call("/api/workspaces/00000000-0000-0000-0000-000000000000", { cookie: revokedAccessOnly })).status, 401, "revoked access token rejected on GET /api/workspaces/[id]");
  assert.equal((await call("/api/wallets/challenge", { cookie: revokedAccessOnly, body: { network: "hedera-testnet", accountId: "0.0.2" } })).status, 401, "revoked access token rejected on challenge write");
  assert.equal((await call("/api/workspaces", { cookie: revokedAccessOnly, body: { workspace: {} } })).status, 401, "revoked access token rejected on workspace write");
});

test("email callback rejects invalid or expired codes and prevents open redirects", { skip }, async () => {
  for (const query of [
    "",
    "?error=access_denied&error_code=otp_expired",
    "?code=invalid-expired-pkce-code",
    "?code=invalid-code&next=https://evil.example",
    "?next=//evil.example&redirect_to=https://evil.example",
  ]) {
    const res = await fetch(`${base}/auth/callback${query}`, { redirect: "manual" });
    assert.equal(res.status, 307, query);
    const location = res.headers.get("location");
    assert.ok(location, "Location header present");
    const target = new URL(location, base);
    assert.equal(target.origin, base, "Redirect must stay same-origin");
    assert.equal(`${target.pathname}${target.search}`, "/app/onboarding?auth=failed", query);
  }
});

test("workspace access is limited to members and body identity fields are ignored", { skip: skipSession }, async () => {
  const [a, b] = [await signIn(), await signIn()];
  const aId = (await call("/api/auth/session", { cookie: a.cookie() })).body.data.user.userId;
  const account = `0.0.99${Date.now() % 1e8}`;
  // Fixture: stands in for a completed Hedera challenge (covered with real signatures in tests/phase-0403.test.mjs).
  await admin.query("insert into verified_wallets (network, account_id, user_id, key_type, public_key) values ('hedera-testnet', $1, $2, 'ED25519', $3)",
    [account, aId, "ab".repeat(32)]);
  const now = new Date().toISOString();
  const workspace = { id: `axiom_ws_${run}`, name: `[test ${run}] Auth`, environment: "testnet", settlementNetwork: "hedera", settlementAccountId: account,
    defaultSettlementAsset: "USDC", displayCurrency: "USD", mode: "wallet", completedOnboarding: true, createdAt: now, updatedAt: now,
    policy: { maxPerOperationUsdc: 100, maxDailySpendUsdc: 500, maxIntelligenceBudgetUsdc: 0.5, requireHumanApproval: true,
      allowedExecutionNetworks: ["hedera"], allowedOperations: ["balance-read"], allowCrossChainFunding: false, boundAccountId: account } };

  assert.equal((await call("/api/workspaces", { cookie: b.cookie(), body: { workspace } })).status, 403, "not the verified wallet owner");
  assert.equal((await call("/api/workspaces", { cookie: a.cookie(), body: { workspace: { ...workspace, mode: "demo" } } })).status, 400);
  const created = await call("/api/workspaces", { cookie: a.cookie(), body: { workspace, ownerId: "attacker", userId: "attacker" } });
  assert.equal(created.status, 200);
  const id = created.body.data.workspace.id;
  assert.equal(created.body.data.workspace.ownerId, aId);

  assert.equal((await call(`/api/workspaces/${id}`, { cookie: a.cookie() })).body.data.role, "owner");
  assert.equal((await call(`/api/workspaces/${id}`, { cookie: b.cookie() })).status, 403);
  assert.equal((await call("/api/workspaces/not-a-uuid", { cookie: a.cookie() })).status, 400);
  assert.ok((await call("/api/workspaces", { cookie: a.cookie() })).body.data.some((w) => w.id === workspace.id), "restorable for the owner");
  assert.equal((await call("/api/workspaces", { cookie: b.cookie() })).body.data.length, 0);
});

test("concurrent requests through the shared pool never leak identity or workspaces", { skip: skipSession }, async () => {
  const users = [await signIn(), await signIn()];
  const expected = await Promise.all(users.map(async (u) => (await call("/api/auth/session", { cookie: u.cookie() })).body.data.user.userId));
  const account = `0.0.88${Date.now() % 1e8}`;
  await admin.query("insert into verified_wallets (network, account_id, user_id, key_type, public_key) values ('hedera-testnet', $1, $2, 'ED25519', $3)",
    [account, expected[0], "cd".repeat(32)]);
  const now = new Date().toISOString();
  const wsInput = { id: `axiom_ws_pool_${run}`, name: `[test ${run}] Pool Isolation`, environment: "testnet", settlementNetwork: "hedera",
    settlementAccountId: account, defaultSettlementAsset: "USDC", displayCurrency: "USD", mode: "wallet", completedOnboarding: true, createdAt: now, updatedAt: now,
    policy: { maxPerOperationUsdc: 100, maxDailySpendUsdc: 500, maxIntelligenceBudgetUsdc: 0.5, requireHumanApproval: true,
      allowedExecutionNetworks: ["hedera"], allowedOperations: ["balance-read"], allowCrossChainFunding: false, boundAccountId: account } };
  const created = await call("/api/workspaces", { cookie: users[0].cookie(), body: { workspace: wsInput } });
  assert.equal(created.status, 200);
  const wsId = created.body.data.workspace.id;

  const sessionReqs = Array.from({ length: 24 }, (_, i) => call("/api/auth/session", { cookie: users[i % 2].cookie() }));
  const wsReqs = Array.from({ length: 16 }, (_, i) => call(`/api/workspaces/${wsId}`, { cookie: users[i % 2].cookie() }));
  const [sessionRes, wsRes] = await Promise.all([Promise.all(sessionReqs), Promise.all(wsReqs)]);
  // A non-200 here is pool exhaustion (availability), reported as such; identity must never cross between users.
  sessionRes.forEach((r, i) => assert.equal(r.status === 200 ? r.body.data.user.userId : `${r.status} ${JSON.stringify(r.body)}`, expected[i % 2]));
  wsRes.forEach((r, i) => assert.equal(r.status, i % 2 === 0 ? 200 : 403, JSON.stringify(r.body)));
});

test("wallet challenges are bound to this host; bad signatures and replays fail against the real Mirror Node", { skip: skipSession }, async () => {
  const a = await signIn();
  const challenge = await call("/api/wallets/challenge", { cookie: a.cookie(), body: { network: "hedera-testnet", accountId: "0.0.2" } });
  assert.equal(challenge.status, 200);
  assert.match(challenge.body.data.message, new RegExp(`^localhost:${port} asks you to prove ownership of Hedera account 0\\.0\\.2 on hedera-testnet\\.`));
  const attempt = { challengeId: challenge.body.data.id, signature: "00".repeat(64) };
  const bad = await call("/api/wallets/verify", { cookie: a.cookie(), body: attempt });
  assert.deepEqual([bad.status, bad.body.error.message], [400, "Signature does not match the account key."]);
  assert.match((await call("/api/wallets/verify", { cookie: a.cookie(), body: attempt })).body.error.message, /already used/);
});

test("agent runs are member-only over the API and private Realtime, and committed events arrive as cursor signals", { skip: skipSession }, async () => {
  const [a, b] = [await signIn(), await signIn()];
  const aId = (await call("/api/auth/session", { cookie: a.cookie() })).body.data.user.userId;
  const account = `0.0.77${Date.now() % 1e8}`;
  await admin.query("insert into verified_wallets (network, account_id, user_id, key_type, public_key) values ('hedera-testnet', $1, $2, 'ED25519', $3)",
    [account, aId, "ef".repeat(32)]);
  const now = new Date().toISOString();
  const workspace = { id: `axiom_ws_rt_${run}`, name: `[test ${run}] Realtime`, environment: "testnet", settlementNetwork: "hedera", settlementAccountId: account,
    defaultSettlementAsset: "USDC", displayCurrency: "USD", mode: "wallet", completedOnboarding: true, createdAt: now, updatedAt: now,
    policy: { maxPerOperationUsdc: 100, maxDailySpendUsdc: 500, maxIntelligenceBudgetUsdc: 0.5, requireHumanApproval: true,
      allowedExecutionNetworks: ["hedera"], allowedOperations: ["balance-read"], allowCrossChainFunding: false, boundAccountId: account } };
  const wsId = (await call("/api/workspaces", { cookie: a.cookie(), body: { workspace } })).body.data.workspace.id;
  const objective = await call(`/api/workspaces/${wsId}/objectives`, { cookie: a.cookie(), body: { name: `[test ${run}] Realtime`,
    destinationAccountId: account, asset: "USDC", targetAmount: "1000000", deadline: new Date(Date.now() + 3_600_000).toISOString(),
    constraints: { maxExecutionCostUsdc: 1, maxIntelligenceBudgetUsdc: 0.1, maxCapitalExpenditureUsdc: 50, maxSlippageBps: 50, minTreasuryReserveUsdc: 0,
      allowCrossChainFunding: false, requireHumanApproval: true, allowedFundingSources: ["hedera_local"], allowedFundingNetworks: ["hedera"],
      allowedFundingAssets: ["USDC"], executionRestrictions: "" } } });
  assert.equal(objective.status, 200, JSON.stringify(objective.body));
  const runs = `/api/workspaces/${wsId}/objectives/${objective.body.data.id}/runs`;
  assert.equal((await call(runs, { body: {} })).status, 401);
  assert.equal((await call(runs, { cookie: b.cookie(), body: {} })).status, 403);
  assert.equal((await call(runs, { cookie: a.cookie(), body: {}, origin: "https://evil.example" })).status, 403);
  const created = await call(runs, { cookie: a.cookie(), body: {} });
  assert.equal(created.status, 200);
  const runId = created.body.data.run.id;
  assert.equal((await call(`/api/workspaces/${wsId}/runs/${runId}`, { cookie: b.cookie() })).status, 403);
  assert.equal((await call(`/api/workspaces/${wsId}/runs/${runId}/events`, { cookie: b.cookie() })).status, 403);
  assert.equal((await call("/api/agent/process", { method: "POST" })).status, 401, "internal sweep needs the shared secret");

  const subscribe = async ({ supabase }) => {
    await supabase.realtime.setAuth();
    const received = [];
    const channel = supabase.channel(`run:${runId}`, { config: { private: true } })
      .on("broadcast", { event: "agent_event" }, ({ payload }) => received.push(payload));
    const [status, reason] = await new Promise((resolve) => channel.subscribe((s, err) => s !== "CLOSED" && resolve([s, err?.message])));
    return { supabase, received, status, reason };
  };
  const [member, outsider] = [await subscribe(a), await subscribe(b)];
  try {
    assert.equal(member.status, "SUBSCRIBED", member.reason);
    assert.equal(outsider.status, "CHANNEL_ERROR", "non-members cannot join the run topic");
    assert.equal((await call(`/api/workspaces/${wsId}/runs/${runId}/cancel`, { cookie: a.cookie(), body: {} })).status, 200);
    for (let i = 0; i < 40 && !member.received.some((p) => p.eventType === "run_cancelled"); i++) await new Promise((r) => setTimeout(r, 250));
    const signal = member.received.find((p) => p.eventType === "run_cancelled");
    assert.ok(signal, "the member receives the committed event");
    // Realtime adds its own message id; the application payload is the cursor only.
    assert.deepEqual(Object.keys(signal).sort(), ["eventType", "id", "runId", "seq", "stage"], "signals carry no financial detail");
    const replay = (await call(`/api/workspaces/${wsId}/runs/${runId}/events?after=0`, { cookie: a.cookie() })).body.data;
    assert.equal(replay.events.find((e) => e.runSeq === signal.seq)?.eventType, "run_cancelled", "the database is the source of truth");
    assert.deepEqual(replay.events.map((e) => e.runSeq), replay.events.map((_, i) => i + 1));
    assert.equal(outsider.received.length, 0);
  } finally {
    await Promise.all([member, outsider].map((s) => s.supabase.removeAllChannels()));
  }
});

/** Test workspace owned by a fresh user whose (fixture) verified wallet is an unfunded account. */
async function testWorkspace(user, label) {
  const userId = (await call("/api/auth/session", { cookie: user.cookie() })).body.data.user.userId;
  const account = `0.0.66${randomBytes(3).readUIntBE(0, 3)}`;
  await admin.query("insert into verified_wallets (network, account_id, user_id, key_type, public_key) values ('hedera-testnet', $1, $2, 'ED25519', $3)",
    [account, userId, randomBytes(32).toString("hex")]);
  const now = new Date().toISOString();
  const res = await call("/api/workspaces", { cookie: user.cookie(), body: { workspace: { id: `axiom_ws_${label}_${run}`, name: `[test ${run}] ${label}`,
    environment: "testnet", settlementNetwork: "hedera", settlementAccountId: account, defaultSettlementAsset: "USDC", displayCurrency: "USD", mode: "wallet",
    completedOnboarding: true, createdAt: now, updatedAt: now, policy: { maxPerOperationUsdc: 100, maxDailySpendUsdc: 500, maxIntelligenceBudgetUsdc: 0.5,
      requireHumanApproval: true, allowedExecutionNetworks: ["hedera"], allowedOperations: ["balance-read"], allowCrossChainFunding: false, boundAccountId: account } } } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return { id: res.body.data.workspace.id, account, userId };
}
const sweep = (headers = {}) => call("/api/agent/process", { method: "POST", headers: { "content-type": "application/json", ...headers } });
const skipSweep = skipSession || (!process.env.CRON_SECRET && "CRON_SECRET is required for the background sweep");

test("the background sweep accepts only the shared secret, refuses overlap, advances runs and monitors genuine testnet balances", { skip: skipSweep }, async () => {
  const secretHeader = { authorization: `Bearer ${process.env.CRON_SECRET}` };
  assert.equal((await sweep()).status, 401);
  assert.equal((await sweep({ authorization: "Bearer guess", origin: "https://evil.example" })).status, 401);
  assert.equal((await call("/api/agent/process")).status, 405, "state-changing sweeps are POST only");

  const a = await signIn();
  const ws = await testWorkspace(a, "Monitor");
  // 0.0.2 is the public Hedera testnet treasury account: a genuine, funded, read-only observation target.
  const wallet = await call(`/api/workspaces/${ws.id}/wallets`, { cookie: a.cookie(), body: { network: "hedera-testnet", address: "0.0.2", role: "read_only" } });
  assert.equal(wallet.status, 200, JSON.stringify(wallet.body));
  const objective = await call(`/api/workspaces/${ws.id}/objectives`, { cookie: a.cookie(), body: { name: `[test ${run}] Background`,
    destinationAccountId: ws.account, asset: "USDC", targetAmount: "1000000", deadline: new Date(Date.now() + 3_600_000).toISOString(),
    constraints: { maxExecutionCostUsdc: 1, maxIntelligenceBudgetUsdc: 0.1, maxCapitalExpenditureUsdc: 50, maxSlippageBps: 50, minTreasuryReserveUsdc: 0,
      allowCrossChainFunding: false, requireHumanApproval: true, allowedFundingSources: ["hedera_local"], allowedFundingNetworks: ["hedera"],
      allowedFundingAssets: ["USDC"], executionRestrictions: "" } } });
  assert.equal(objective.status, 200, JSON.stringify(objective.body));
  const runId = (await call(`/api/workspaces/${ws.id}/objectives/${objective.body.data.id}/runs`, { cookie: a.cookie(), body: {} })).body.data.run.id;
  const monitoringPath = `/api/workspaces/${ws.id}/monitoring`;
  const enabled = await call(monitoringPath, { cookie: a.cookie(), method: "PATCH", body: { enabled: true, intervalMinutes: 5 } });
  assert.equal(enabled.status, 200, JSON.stringify(enabled.body));
  try {
    // The creating request's after() makes the first attempt; the unfunded settlement account cannot be observed, so it backs off.
    const task = async () => (await call(`/api/workspaces/${ws.id}/runs/${runId}`, { cookie: a.cookie() })).body.data.tasks.find((t) => t.key === "load_treasury_context");
    for (let i = 0; i < 60; i++) {
      const t = await task();
      if (t.attempts >= 1 && t.status !== "running") break;
      await new Promise((r) => setTimeout(r, 500));
    }
    const before = await task();
    assert.equal(before.status, "pending", JSON.stringify(before));
    await new Promise((r) => setTimeout(r, Math.max(0, Date.parse(before.notBefore) - Date.now()) + 500));

    const [first, second] = await Promise.all([sweep(secretHeader), sweep(secretHeader)]);
    assert.deepEqual([first.status, second.status], [200, 200], JSON.stringify([first.body, second.body]));
    assert.ok([first, second].some((r) => r.body.data.skipped), "concurrent sweeps never overlap");
    const ran = [first, second].find((r) => !r.body.data.skipped).body.data;
    assert.equal(ran.scheduled, false, "a manual call is not counted as a scheduled Cron success");
    // Claims are oldest-first within a bounded budget, so older due tasks may be served first; later sweeps reach this one.
    let after = await task();
    for (let i = 0; i < 6 && after.attempts === before.attempts; i++) {
      assert.equal((await sweep(secretHeader)).status, 200);
      after = await task();
    }
    assert.ok(after.attempts > before.attempts, `the sweep advanced the run with no client attached: ${JSON.stringify({ before, after, ran })}`);

    const state = (await call(monitoringPath, { cookie: a.cookie() })).body.data;
    assert.ok(state.settings.lastSucceededAt, state.settings.lastError ?? "monitoring check ran");
    assert.ok(state.conditions.some((c) => c.kind === "observation_stale"), "an unobservable settlement balance is reported, never zeroed");
    assert.ok(!state.conditions.some((c) => c.kind === "network_unavailable"), "a missing account is not a network outage");
    const memory = (await call(`/api/workspaces/${ws.id}/memory?kind=balance&classification=verified&network=hedera-testnet`, { cookie: a.cookie() })).body.data;
    const hbar = memory.records.find((r) => r.source === "mirror_node" && r.decimals === 8);
    assert.ok(hbar && BigInt(hbar.amount) > BigInt(0) && memory.environment === "testnet", `genuine testnet observation persisted: ${JSON.stringify(memory)}`);
    assert.ok(Date.now() - Date.parse(hbar.observedAt) < 120_000);
  } finally {
    await call(monitoringPath, { cookie: a.cookie(), method: "PATCH", body: { enabled: false } });
    await call(`/api/workspaces/${ws.id}/runs/${runId}/cancel`, { cookie: a.cookie(), body: {} });
  }
  assert.equal((await call(monitoringPath, { cookie: a.cookie() })).body.data.settings.enabled, false);
});

test("revoked members lose API access at once and cannot rejoin private topics; public channels carry nothing", { skip: skipSession }, async () => {
  const [a, b] = [await signIn(), await signIn()];
  const ws = await testWorkspace(a, "Revocation");
  const bId = (await call("/api/auth/session", { cookie: b.cookie() })).body.data.user.userId;
  // Fixture: stands in for an accepted invitation (membership management has no API yet).
  await admin.query("insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'viewer')", [ws.id, bId]);
  const join = async (topic, isPrivate = true) => {
    await b.supabase.realtime.setAuth();
    const received = [];
    const channel = b.supabase.channel(topic, { config: { private: isPrivate } }).on("broadcast", { event: "agent_event" }, ({ payload }) => received.push(payload));
    const [status, reason] = await new Promise((resolve) => {
      setTimeout(() => resolve(["NO_REPLY", "no join reply within 15 s"]), 15_000);
      channel.subscribe((st, err) => st !== "CLOSED" && resolve([st, err?.message]));
    });
    return { channel, received, status, reason };
  };
  try {
    const live = await join(`workspace:${ws.id}`);
    assert.equal(live.status, "SUBSCRIBED", live.reason);
    assert.equal((await call(`/api/workspaces/${ws.id}/monitoring`, { cookie: b.cookie() })).status, 200);
    await admin.query("delete from workspace_members where workspace_id = $1 and user_id = $2", [ws.id, bId]);
    assert.equal((await call(`/api/workspaces/${ws.id}/monitoring`, { cookie: b.cookie() })).status, 403, "API access ends immediately");
    await b.supabase.removeChannel(live.channel);
    const rejoin = await join(`workspace:${ws.id}`);
    assert.equal(rejoin.status, "CHANNEL_ERROR", "a revoked member cannot rejoin");
    const open = await join(`workspace:${ws.id}`, false);
    assert.notEqual(open.status, "SUBSCRIBED", "Realtime public access must be disabled (Dashboard → Realtime → Settings)");
    // An isolated test event on this throwaway workspace's topic.
    await admin.query("insert into agent_events (workspace_id, stage, event_type, detail) values ($1, 'anticipate', 'condition_detected', '{}')", [ws.id]);
    await new Promise((r) => setTimeout(r, 2000));
    assert.equal(open.received.length + rejoin.received.length, 0, "private broadcasts never reach public or revoked subscribers");
  } finally {
    await b.supabase.removeAllChannels();
  }
});

test("server logs contain no tokens, cookies or credentials", { skip }, () => {
  for (const secret of [new URL(DATABASE_MIGRATION_URL).password, process.env.CRON_SECRET, "access_token", "refresh_token", "-auth-token=", "BEGIN CERTIFICATE"].filter(Boolean)) {
    assert.equal(logs.includes(secret), false);
  }
});
