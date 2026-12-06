// End-to-end Supabase Auth tests against the production build (`npm run build` first) and the real Supabase project.
// Throwaway Ethereum keys sign real SIWE messages; no private key, approval or transaction is ever sent anywhere.
// Test users and test-tagged records persist by design (auth users need the admin API to delete; history is append-only).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import path from "node:path";
import test from "node:test";
import pg from "pg";
import { PrivateKey } from "@hiero-ledger/sdk";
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
  const hmacHeaders = () => {
    const dispatchId = randomUUID();
    const timestamp = String(Math.floor(Date.now() / 1000));
    const path = "/api/agent/process";
    const sig = createHmac("sha256", process.env.CRON_SECRET)
      .update(`v1.${timestamp}.${dispatchId}.${path}`, "utf8")
      .digest("hex");
    return {
      "x-axiom-dispatch-id": dispatchId,
      "x-axiom-timestamp": timestamp,
      "x-axiom-path": path,
      "x-axiom-signature": sig,
    };
  };
  assert.equal((await sweep()).status, 401);
  assert.equal((await sweep({ authorization: `Bearer ${process.env.CRON_SECRET}` })).status, 401, "static Bearer rejected fail-closed");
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

    const [first, second] = await Promise.all([sweep(hmacHeaders()), sweep(hmacHeaders())]);
    assert.deepEqual([first.status, second.status], [200, 200], JSON.stringify([first.body, second.body]));
    assert.ok([first, second].some((r) => r.body.data.skipped), "concurrent sweeps never overlap");
    const ran = [first, second].find((r) => !r.body.data.skipped).body.data;
    assert.equal(ran.scheduled, false, "a manual call is not counted as a scheduled Cron success");
    // Claims are oldest-first within a bounded budget, so older due tasks may be served first; later sweeps reach this one.
    let after = await task();
    for (let i = 0; i < 6 && after.attempts === before.attempts; i++) {
      assert.equal((await sweep(hmacHeaders())).status, 200);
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

// Genuine Hedera Testnet swap through the API, signed only by the dedicated, bounded testnet agent account (.env.local).
const { HEDERA_AGENT_EXECUTION, HEDERA_OPERATOR_ID: AGENT, HEDERA_OPERATOR_KEY } = process.env;
const MIRROR = "https://testnet.mirrornode.hedera.com/api/v1";
const agentFunds = AGENT ? await fetch(`${MIRROR}/accounts/${AGENT}`).then((r) => (r.ok ? r.json() : null), () => null) : null;
// Opt-in only: each run submits one real (bounded, testnet) swap, so routine test runs never move funds.
const skipSwap = skipSession || (process.env.AXIOM_LIVE_SWAP !== "1" ? "Set AXIOM_LIVE_SWAP=1 to run one real testnet swap" : false) || (HEDERA_AGENT_EXECUTION !== "testnet" || !AGENT || !HEDERA_OPERATOR_KEY ? "Dedicated testnet agent account is not configured"
  : Number(agentFunds?.balance?.balance ?? 0) < 300_000_000 ? `Agent account ${AGENT} needs at least 3 testnet HBAR` : false);

test("a genuine, explicitly authorized SaucerSwap testnet swap settles and is independently verified", { skip: skipSwap }, async () => {
  const a = await signIn();
  // One owner per account: release a previous run's verification of the dedicated agent account, only if a test user holds it.
  await admin.query(`delete from verified_wallets where network = 'hedera-testnet' and account_id = $1 and user_id in
    (select m.user_id from workspace_members m join workspaces w on w.id = m.workspace_id where w.name like '[test %')`, [AGENT]);
  // Genuine ownership proof: the server verifies this signature against the account key on the Mirror Node.
  const challenge = await call("/api/wallets/challenge", { cookie: a.cookie(), body: { network: "hedera-testnet", accountId: AGENT } });
  assert.equal(challenge.status, 200, JSON.stringify(challenge.body));
  const { id: challengeId, message } = challenge.body.data;
  const signature = Buffer.from(PrivateKey.fromStringDer(HEDERA_OPERATOR_KEY).sign(Buffer.from(`\x19Hedera Signed Message:\n${message.length}${message}`))).toString("hex");
  assert.equal((await call("/api/wallets/verify", { cookie: a.cookie(), body: { challengeId, signature } })).status, 200);

  const now = new Date().toISOString();
  const created = await call("/api/workspaces", { cookie: a.cookie(), body: { workspace: { id: `axiom_ws_Swap_${run}`, name: `[test ${run}] Swap`,
    environment: "testnet", settlementNetwork: "hedera", settlementAccountId: AGENT, defaultSettlementAsset: "USDC", displayCurrency: "USD", mode: "wallet",
    completedOnboarding: true, createdAt: now, updatedAt: now, policy: { maxPerOperationUsdc: 1, maxDailySpendUsdc: 2, maxIntelligenceBudgetUsdc: 0.1,
      requireHumanApproval: true, allowedExecutionNetworks: ["hedera"], allowedOperations: ["balance-read", "quote-discovery", "local-swap"],
      allowCrossChainFunding: false, boundAccountId: AGENT } } } });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const wsId = created.body.data.workspace.id;
  const objective = await call(`/api/workspaces/${wsId}/objectives`, { cookie: a.cookie(), body: { name: `[test ${run}] Acquire testnet USDC`,
    destinationAccountId: AGENT, asset: "USDC", targetAmount: "1000", deadline: new Date(Date.now() + 3_600_000).toISOString(),
    constraints: { maxExecutionCostUsdc: 0.1, maxIntelligenceBudgetUsdc: 0.1, maxCapitalExpenditureUsdc: 1, maxSlippageBps: 100, minTreasuryReserveUsdc: 0,
      allowCrossChainFunding: false, requireHumanApproval: true, allowedFundingSources: ["hedera_local"], allowedFundingNetworks: ["hedera"],
      allowedFundingAssets: ["USDC", "HBAR"], executionRestrictions: "" } } });
  assert.equal(objective.status, 200, JSON.stringify(objective.body));
  const summary = await call(`/api/workspaces/${wsId}/treasury?refresh=1`, { cookie: a.cookie() });
  const wallet = summary.body.data.wallets.find((w) => w.address === AGENT);
  assert.ok(wallet?.ownershipVerifiedAt, "agent account is a verified workspace wallet");

  const caps = await call(`/api/workspaces/${wsId}/hedera`, { cookie: a.cookie() });
  assert.equal(caps.body.data.capabilities.find((c) => c.mutation).status, "configured");
  const before = await fetch(`${MIRROR}/accounts/${AGENT}/tokens?token.id=0.0.429274`).then((r) => r.json());
  // 1 HBAR exact input, 50 bps slippage: a small, bounded amount.
  const quoted = await call(`/api/workspaces/${wsId}/swaps`, { cookie: a.cookie(), body: { objectiveId: objective.body.data.id, walletId: wallet.id,
    amountIn: "100000000", slippageBps: 50 } });
  assert.equal(quoted.status, 200, JSON.stringify(quoted.body));
  const { strategyId, quote, checks, eligible } = quoted.body.data;
  assert.equal(eligible, true, JSON.stringify(checks.filter((c) => !c.passed)));
  const auth = await call(`/api/workspaces/${wsId}/swaps/${strategyId}/authorize`, { cookie: a.cookie(), body: { mode: "agent" } });
  assert.equal(auth.status, 200, JSON.stringify(auth.body));
  const executed = await call(`/api/workspaces/${wsId}/executions/${auth.body.data.executionId}`, { cookie: a.cookie(), body: {} });
  assert.equal(executed.status, 200, JSON.stringify(executed.body));
  let view = executed.body.data;
  for (let i = 0; i < 12 && view.lifecycle !== "confirmed" && view.lifecycle !== "failed"; i++) {
    await new Promise((r) => setTimeout(r, 5_000));
    view = (await call(`/api/workspaces/${wsId}/executions/${view.executionId}`, { cookie: a.cookie() })).body.data;
  }
  console.log("SWAP EVIDENCE", JSON.stringify({ quote: { amountIn: quote.amountIn, expectedOut: quote.expectedOut, minOut: quote.minOut, priceImpactBps: quote.priceImpactBps,
    maxNetworkFee: quote.maxNetworkFee, quotedAt: quote.quotedAt, provenance: quote.provenance }, intentHash: auth.body.data.intentHash, execution: view }));
  assert.equal(view.lifecycle, "confirmed", view.message ?? "");

  // Independent check, outside AXIOM: the Mirror Node record of this exact transaction.
  const id = view.transactionId.replace("@", "-").replace(/\.(\d+)$/, "-$1");
  const record = (await fetch(`${MIRROR}/transactions/${id}`).then((r) => r.json())).transactions;
  const parent = record.find((t) => t.nonce === 0);
  assert.equal(parent.result, "SUCCESS");
  assert.equal(parent.entity_id, "0.0.19264");
  const received = record.flatMap((t) => t.token_transfers ?? []).filter((t) => t.account === AGENT && t.token_id === "0.0.429274").reduce((s, t) => s + BigInt(t.amount), 0n);
  assert.ok(received >= BigInt(quote.minOut), `received ${received} >= minOut ${quote.minOut}`);
  assert.equal(String(received), view.received);
  const after = await fetch(`${MIRROR}/accounts/${AGENT}/tokens?token.id=0.0.429274`).then((r) => r.json());
  console.log("BALANCE USDC", before.tokens[0]?.balance ?? 0, "->", after.tokens[0]?.balance, "consensus", parent.consensus_timestamp, "fee", parent.charged_tx_fee);
  const persisted = await admin.query("select kind, source, verification, observed_amount from financial_observations where execution_id = $1 order by kind", [view.executionId]);
  assert.deepEqual(persisted.rows.map((r) => [r.kind, r.verification]), [["delivery_time", "verified"], ["execution_cost", "verified"], ["settlement_outcome", "verified"]]);
});

test("server logs contain no tokens, cookies or credentials", { skip }, () => {
  for (const secret of [new URL(DATABASE_MIGRATION_URL).password, process.env.CRON_SECRET, process.env.HEDERA_OPERATOR_KEY, "access_token", "refresh_token", "-auth-token=", "BEGIN CERTIFICATE"].filter(Boolean)) {
    assert.equal(logs.includes(secret), false);
  }
});
