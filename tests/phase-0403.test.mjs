import assert from "node:assert/strict";
import test from "node:test";
import { PrivateKey } from "@hiero-ledger/sdk";
import { proto } from "@hiero-ledger/proto";
import { asApp, sqlState, testDb } from "./helpers/pglite.mjs";
import { loadSource } from "./helpers/test-env.mjs";

const { prefixMessageToSign, signatureMapToBase64String, base64StringToSignatureMap } = await import(
  "../node_modules/@hashgraph/hedera-wallet-connect/dist/lib/shared/utils.js"
);

const store = await loadSource("src/lib/server/store.ts");
const api = await loadSource("src/lib/server/api.ts");
const { StoreError } = await loadSource("src/lib/server/db.ts");
const { DEFAULT_FINANCIAL_POLICY } = await loadSource("src/lib/workspace-storage.ts");

const { db, sql } = await testDb();
const alice = await store.ensureUser(db, "supabase:alice");
const bob = await store.ensureUser(db, "supabase:bob");

// Real Hedera keys sign real challenges; only the Mirror Node lookup is replaced by the key it would return.
const edKey = PrivateKey.generateED25519();
const ecKey = PrivateKey.generateECDSA();
const keyOf = (k) => async () => ({ _type: k.type === "ED25519" ? "ED25519" : "ECDSA_SECP256K1", key: k.publicKey.toStringRaw() });
const sign = (k, message) => Buffer.from(k.sign(Buffer.from(`\x19Hedera Signed Message:\n${message.length}${message}`))).toString("hex");
const challenge = (userId, accountId) => store.createWalletChallenge(db, userId, { network: "hedera-testnet", accountId, domain: "axiom.test" });
const verify = (userId, c, signature, key = keyOf(edKey)) => store.verifyWalletChallenge(db, userId, { challengeId: c.id, signature }, key);

test("challenges are random and bound to domain, account, network and a short expiry", async () => {
  const [a, b] = [await challenge(alice, "0.0.4004"), await challenge(alice, "0.0.4004")];
  assert.notEqual(a.message, b.message);
  assert.match(a.message, /^axiom\.test asks you to prove ownership of Hedera account 0\.0\.4004 on hedera-testnet\./);
  assert.match(a.message, /authorizes no transaction/);
  assert.match(a.message, /Nonce: [0-9a-f]{32}\n/);
  assert.ok(Date.parse(a.expiresAt) - Date.now() <= 5 * 60_000);
  await assert.rejects(store.createWalletChallenge(db, alice, { network: "unichain-sepolia", accountId: "0.0.1", domain: "x" }), { code: "invalid" });
  await assert.rejects(store.createWalletChallenge(db, alice, { network: "hedera-testnet", accountId: "0x12", domain: "x" }), { code: "invalid" });
});

test("a valid signature from the account key verifies ownership once; replays are rejected", async () => {
  const c = await challenge(alice, "0.0.4004");
  const record = await verify(alice, c, sign(edKey, c.message));
  assert.deepEqual([record.accountId, record.userId, record.keyType, record.publicKey], ["0.0.4004", alice, "ED25519", edKey.publicKey.toStringRaw()]);
  await assert.rejects(verify(alice, c, sign(edKey, c.message)), { code: "invalid", message: /already used/ });
  assert.deepEqual((await store.listVerifiedWallets(db, alice)).map((w) => w.accountId), ["0.0.4004"]);

  const ec = await challenge(alice, "0.0.4005");
  assert.equal((await verify(alice, ec, sign(ecKey, ec.message), keyOf(ecKey))).keyType, "ECDSA_SECP256K1");

  // Confirm HashPack / @hashgraph/hedera-wallet-connect SignatureMap base64 roundtrip matches store.verifyWalletChallenge.
  const grace = await store.ensureUser(db, "supabase:grace");
  const cMapEd = await challenge(grace, "0.0.4014");
  const edSig = edKey.sign(Buffer.from(prefixMessageToSign(cMapEd.message)));
  const edB64 = signatureMapToBase64String(proto.SignatureMap.create({ sigPair: [{ ed25519: edSig }] }));
  const edDecoded = base64StringToSignatureMap(edB64).sigPair[0].ed25519;
  assert.equal((await verify(grace, cMapEd, Buffer.from(edDecoded).toString("hex"), keyOf(edKey))).keyType, "ED25519");

  const cMapEc = await challenge(grace, "0.0.4015");
  const ecSig = ecKey.sign(Buffer.from(prefixMessageToSign(cMapEc.message)));
  const ecB64 = signatureMapToBase64String(proto.SignatureMap.create({ sigPair: [{ ECDSASecp256k1: ecSig }] }));
  const ecDecoded = base64StringToSignatureMap(ecB64).sigPair[0].ECDSASecp256k1;
  assert.equal((await verify(grace, cMapEc, Buffer.from(ecDecoded).toString("hex"), keyOf(ecKey))).keyType, "ECDSA_SECP256K1");
});

test("invalid, foreign, expired and unsupported-key challenges are rejected and stay consumed", async () => {
  const frank = await store.ensureUser(db, "supabase:frank");
  const wrong = await challenge(frank, "0.0.4006");
  await assert.rejects(verify(frank, wrong, sign(edKey, "a different message")), { message: /does not match/ });
  await assert.rejects(verify(frank, wrong, sign(edKey, wrong.message)), { message: /already used/ }, "consumed by the failed attempt");
  await assert.rejects(verify(frank, await challenge(frank, "0.0.4006"), sign(PrivateKey.generateED25519(), "x")), { message: /does not match/ }, "other key");
  await assert.rejects(verify(frank, await challenge(frank, "0.0.4006"), "zz"), { code: "invalid", message: /64 bytes/ });

  const bobs = await challenge(bob, "0.0.4006");
  await assert.rejects(verify(frank, bobs, sign(edKey, bobs.message)), { message: /already used/ }, "RLS hides other users' challenges");

  const expired = await challenge(bob, "0.0.4006");
  await sql("update wallet_challenges set expires_at = now() - interval '1 second' where id = $1", [expired.id]);
  await assert.rejects(verify(bob, expired, sign(edKey, expired.message)), { message: /expired/ });

  const keyList = await challenge(bob, "0.0.4007");
  await assert.rejects(verify(bob, keyList, sign(edKey, keyList.message), async () => ({ _type: "ProtobufEncoded", key: "0a0518c09fab03" })),
    { message: /not a single ED25519 or ECDSA/ });
  const deleted = await challenge(bob, "0.0.4007");
  await assert.rejects(verify(bob, deleted, sign(edKey, deleted.message), async () => null), { message: /not a single ED25519 or ECDSA/ });
});

test("a wallet verified by one user cannot be claimed by another, and challenges are rate limited", async () => {
  const c = await challenge(bob, "0.0.4004");
  await assert.rejects(verify(bob, c, sign(edKey, c.message)), { code: "conflict" });
  assert.equal((await store.listVerifiedWallets(db, bob)).length, 0);

  const carol = await store.ensureUser(db, "supabase:carol");
  for (let i = 0; i < 5; i++) await challenge(carol, "0.0.4010");
  await assert.rejects(challenge(carol, "0.0.4010"), { code: "rate_limited" });
});

test("identity mapping is idempotent under concurrent first requests", async () => {
  const ids = await Promise.all(Array.from({ length: 8 }, () => store.ensureUser(db, "supabase:dave")));
  assert.equal(new Set(ids).size, 1);
  assert.equal((await sql("select count(*)::int as n from users where identity_ref = 'supabase:dave'", [])).rows[0].n, 1);
});

test("members cannot take ownership, change roles or move a workspace between environments", async () => {
  const ws = await store.createWorkspace(db, alice, { name: "Alice Treasury", environment: "testnet", settlementAccountId: "0.0.4004",
    settlementAsset: "USDC", policy: DEFAULT_FINANCIAL_POLICY });
  await sql("insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'viewer')", [ws.id, bob]);
  await assert.rejects(asApp(db, bob, "update workspaces set owner_id = $2 where id = $1", [ws.id, bob]), sqlState("42501"));
  await assert.rejects(asApp(db, bob, "update workspace_members set role = 'owner' where user_id = $1", [bob]), sqlState("42501"));
  await assert.rejects(asApp(db, alice, "update workspaces set environment = 'mainnet' where id = $1", [ws.id]), sqlState("42501"));
  await assert.rejects(asApp(db, bob, "update workspaces set name = 'Taken' where id = $1", [ws.id]), sqlState("42501"), "viewer cannot rename");
  assert.equal((await asApp(db, alice, "update workspaces set name = 'Renamed' where id = $1 returning id", [ws.id])).length, 1);

  assert.equal((await store.getWorkspace(db, bob, ws.id)).role, "viewer");
  await assert.rejects(store.getWorkspace(db, await store.ensureUser(db, "supabase:eve"), ws.id), { code: "forbidden" });
  await assert.rejects(store.getWorkspace(db, alice, "not-a-uuid"), { code: "invalid" });
});

test("only the verified settlement wallet owner can import a workspace, and it restores for returning users", async () => {
  const now = new Date().toISOString();
  const workspace = { id: "axiom_ws_alice", name: "Imported", environment: "testnet", settlementNetwork: "hedera", settlementAccountId: "0.0.4004",
    defaultSettlementAsset: "USDC", displayCurrency: "USD", mode: "wallet", policy: { ...DEFAULT_FINANCIAL_POLICY, boundAccountId: "0.0.4004" },
    completedOnboarding: true, createdAt: now, updatedAt: now };
  await assert.rejects(store.importLocalWorkspace(db, bob, { workspace }), { code: "forbidden" });
  await assert.rejects(store.importLocalWorkspace(db, alice, { workspace: { ...workspace, mode: "demo" } }), { code: "invalid" });
  await assert.rejects(store.importLocalWorkspace(db, alice, { workspace: { ...workspace, policy: undefined } }), { code: "invalid" });

  const { workspace: created } = await store.importLocalWorkspace(db, alice, { workspace, ownerId: bob, userId: bob });
  assert.equal(created.ownerId, alice, "body identity fields are ignored");
  const [settlement] = (await sql("select address, role, ownership_verified_at from wallets where workspace_id = $1", [created.id])).rows;
  assert.deepEqual([settlement.address, settlement.role, Boolean(settlement.ownership_verified_at)], ["0.0.4004", "settlement", true]);

  const restored = (await store.restorableWorkspaces(db, alice)).find((w) => w.id === "axiom_ws_alice");
  assert.deepEqual({ ...restored, createdAt: now, updatedAt: now }, workspace);
  assert.equal((await store.restorableWorkspaces(db, bob)).some((w) => w.id === "axiom_ws_alice"), false);
});

test("API errors map to status codes and cross-origin writes are refused", async () => {
  const handler = api.route(async (req) => {
    throw new StoreError(new URL(req.url).searchParams.get("code"), "Mapped.");
  });
  const status = async (code) => (await handler(new Request(`http://localhost/api/x?code=${code}`))).status;
  assert.deepEqual(await Promise.all(["unauthorized", "forbidden", "invalid", "conflict", "rate_limited", "unavailable"].map(status)),
    [401, 403, 400, 409, 429, 503]);

  const ok = api.route(async () => api.ok(true));
  const post = (origin) => ok(new Request("http://localhost/api/x", { method: "POST", headers: origin ? { origin } : {} }));
  assert.equal((await post("https://evil.example")).status, 403);
  assert.equal((await post(null)).status, 403);
  assert.equal((await post("http://localhost")).status, 200);
  assert.equal((await post("http://localhost")).headers.get("cache-control"), "private, no-store");
});

test("identityFromUser rejects anonymous and unverified email accounts", async () => {
  const { identityFromUser } = await import("@/lib/server/auth");
  assert.equal(identityFromUser(null), null);
  assert.equal(identityFromUser({ id: "u1", is_anonymous: true, email: "a@b.co", email_confirmed_at: "2026-01-01T00:00:00Z", app_metadata: { provider: "email" } }), null);
  assert.equal(identityFromUser({ id: "u2", email: "a@b.co", email_confirmed_at: null, app_metadata: { provider: "email" } }), null);
  assert.equal(identityFromUser({ id: "u3", email: "a@b.co", email_confirmed_at: null, app_metadata: { provider: "oauth" } }), null);
  assert.deepEqual(identityFromUser({ id: "u4", email: "a@b.co", email_confirmed_at: "2026-01-01T00:00:00Z", app_metadata: { provider: "email" } }),
    { id: "u4", email: "a@b.co", provider: "email" });
  assert.deepEqual(identityFromUser({ id: "u5", email: null, email_confirmed_at: null, app_metadata: { provider: "web3" } }),
    { id: "u5", email: null, provider: "web3" });
});
