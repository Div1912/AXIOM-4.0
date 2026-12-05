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
const skipWeb3 = skip || (!web3 && "Enable Authentication > Providers > Web3 Wallet (Ethereum) in Supabase");

const root = path.resolve(import.meta.dirname, "../..");
const port = 3198;
const base = `http://localhost:${port}`;
const run = randomBytes(4).toString("hex");
const admin = skip ? null : new pg.Client({ connectionString: DATABASE_MIGRATION_URL, ssl: { ca: DATABASE_CA_CERT?.replace(/\\n/g, "\n"), rejectUnauthorized: true } });
let server;
let logs = "";

/** A browser-equivalent cookie jar driven by @supabase/ssr, signed in with a fresh SIWE key. */
async function signIn() {
  const jar = new Map();
  const supabase = createServerClient(URL_, KEY, {
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (list) => list.forEach(({ name, value }) => (value ? jar.set(name, value) : jar.delete(name))),
    },
  });
  const account = privateKeyToAccount(generatePrivateKey());
  const siweUri = process.env.TEST_SIWE_URI || "http://localhost:3000";
  const message = createSiweMessage({ domain: new URL(siweUri).host, uri: siweUri, address: account.address, version: "1", chainId: 1,
    nonce: generateSiweNonce(), issuedAt: new Date(), statement: "Sign in to AXIOM. This authorizes no transaction." });
  const { data, error } = await supabase.auth.signInWithWeb3({ chain: "ethereum", message, signature: await account.signMessage({ message }) });
  assert.equal(error, null, error?.message);
  const cookie = () => [...jar].map(([n, v]) => `${n}=${v}`).join("; ");
  return { supabase, jar, cookie, authId: data.user.id };
}

const call = (path, { cookie, body, origin = base } = {}) =>
  fetch(base + path, {
    method: body ? "POST" : "GET",
    headers: { ...(cookie ? { cookie } : {}), ...(body ? { "content-type": "application/json", origin } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    redirect: "manual",
  }).then(async (res) => ({ status: res.status, body: await res.json().catch(() => null), setCookie: res.headers.getSetCookie() }));

/** Rewrites the stored session (possibly chunked) and returns a cookie header with it. */
function editSession(jar, edit) {
  const names = [...jar.keys()].filter((n) => n.includes("-auth-token")).sort();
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

test("expired access tokens refresh automatically; revoked access tokens (without refresh tokens) fail all reads & writes", { skip: skipWeb3 }, async () => {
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

test("workspace access is limited to members and body identity fields are ignored", { skip: skipWeb3 }, async () => {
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

test("concurrent requests through the shared pool never leak identity or workspaces", { skip: skipWeb3 }, async () => {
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
  sessionRes.forEach((r, i) => assert.equal(r.body.data.user.userId, expected[i % 2]));
  wsRes.forEach((r, i) => assert.equal(r.status, i % 2 === 0 ? 200 : 403));
});

test("wallet challenges are bound to this host; bad signatures and replays fail against the real Mirror Node", { skip: skipWeb3 }, async () => {
  const a = await signIn();
  const challenge = await call("/api/wallets/challenge", { cookie: a.cookie(), body: { network: "hedera-testnet", accountId: "0.0.2" } });
  assert.equal(challenge.status, 200);
  assert.match(challenge.body.data.message, new RegExp(`^localhost:${port} asks you to prove ownership of Hedera account 0\\.0\\.2 on hedera-testnet\\.`));
  const attempt = { challengeId: challenge.body.data.id, signature: "00".repeat(64) };
  const bad = await call("/api/wallets/verify", { cookie: a.cookie(), body: attempt });
  assert.deepEqual([bad.status, bad.body.error.message], [400, "Signature does not match the account key."]);
  assert.match((await call("/api/wallets/verify", { cookie: a.cookie(), body: attempt })).body.error.message, /already used/);
});

test("server logs contain no tokens, cookies or credentials", { skip }, () => {
  for (const secret of [new URL(DATABASE_MIGRATION_URL).password, "access_token", "refresh_token", "-auth-token=", "BEGIN CERTIFICATE"]) {
    assert.equal(logs.includes(secret), false);
  }
});
