import assert from "node:assert/strict";
import test from "node:test";
import {
  PrivateKey,
  Timestamp,
  TopicCreateTransaction,
  TopicMessageSubmitTransaction,
  Transaction,
} from "@hiero-ledger/sdk";
import { asApp, testDb } from "./helpers/pglite.mjs";
import { loadSource } from "./helpers/test-env.mjs";

const realFetch = globalThis.fetch;

const agentKey = PrivateKey.generateECDSA();
const edKey = PrivateKey.generateED25519();

function setTestnetSignerEnv(enabled = true) {
  if (enabled) {
    process.env.HEDERA_AGENT_EXECUTION = "testnet";
    process.env.HEDERA_OPERATOR_ID = "0.0.7001";
    process.env.HEDERA_OPERATOR_KEY = agentKey.toStringDer();
  } else {
    delete process.env.HEDERA_AGENT_EXECUTION;
    delete process.env.HEDERA_OPERATOR_ID;
    delete process.env.HEDERA_OPERATOR_KEY;
  }
}

setTestnetSignerEnv(true);
delete process.env.AXIOM_ENVIRONMENT;
delete process.env.HEDERA_ALLOW_MAINNET;
delete process.env.HCS_TOPIC_ID;

const store = await loadSource("src/lib/server/store.ts");
const hedera = await loadSource("src/lib/server/hedera.ts");
const contracts = await loadSource("src/lib/server/contracts.ts");
const hcs = await loadSource("src/lib/server/hcs.ts");
const topicsRoute = await loadSource("src/app/api/workspaces/[id]/audit/topics/route.ts");
const anchorRoute = await loadSource("src/app/api/workspaces/[id]/audit/anchor/route.ts");
const { DEFAULT_FINANCIAL_POLICY } = await loadSource("src/lib/workspace-storage.ts");

const { db, sql } = await testDb();
await sql(`create schema realtime; create table realtime.sent (payload jsonb, event text, topic text, private boolean);
  create function realtime.send(payload jsonb, event text, topic text, private boolean) returns void language sql
    as $$ insert into realtime.sent values (payload, event, topic, private) $$;
  create schema auth; create function auth.uid() returns uuid language sql stable
    as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;`);

const owner = await store.ensureUser(db, "supabase:0507-owner");
const approver = await store.ensureUser(db, "supabase:0507-approver");
const operator = await store.ensureUser(db, "supabase:0507-operator");
const viewer = await store.ensureUser(db, "supabase:0507-viewer");
const intruder = await store.ensureUser(db, "supabase:0507-intruder");

const keyMap = {
  "0.0.7001": { _type: "ECDSA_SECP256K1", key: agentKey.publicKey.toStringRaw() },
  "0.0.7002": { _type: "ED25519", key: edKey.publicKey.toStringRaw() },
};
const prefixed = (m) => Buffer.from(`\x19Hedera Signed Message:\n${m.length}${m}`);

async function verifyWallet(userId, accountId, key) {
  const c = await store.createWalletChallenge(db, userId, {
    network: "hedera-testnet",
    accountId,
    domain: "axiom.test",
  });
  await store.verifyWalletChallenge(
    db,
    userId,
    { challengeId: c.id, signature: Buffer.from(key.sign(prefixed(c.message))).toString("hex") },
    async () => keyMap[accountId]
  );
}

await verifyWallet(owner, "0.0.7001", agentKey);
await verifyWallet(owner, "0.0.7002", edKey);

const policy = {
  ...DEFAULT_FINANCIAL_POLICY,
  allowedOperations: ["balance-read", "quote-discovery", "local-swap", "audit-anchor"],
  allowedNetworks: ["hedera"],
};

const ws = await store.createWorkspace(db, owner, {
  name: "Phase 05.07 Testnet",
  environment: "testnet",
  settlementAccountId: "0.0.7001",
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy,
});
await sql(
  "insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'approver'), ($1, $3, 'operator'), ($1, $4, 'viewer')",
  [ws.id, approver, operator, viewer]
);

const demoWs = await store.createWorkspace(db, owner, {
  name: "Phase 05.07 Demo",
  environment: "demo",
  settlementAccountId: null,
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy,
});

const mainnetWs = await store.createWorkspace(db, owner, {
  name: "Phase 05.07 Mainnet",
  environment: "mainnet",
  settlementAccountId: "0.0.8001",
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy,
});

const otherWs = await store.createWorkspace(db, intruder, {
  name: "Phase 05.07 Intruder",
  environment: "testnet",
  settlementAccountId: "0.0.9001",
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy,
});

// Mock Mirror Node + Hedera Transaction.prototype.execute for offline deterministic tests.
const mockState = {
  mirrorUp: true,
  topics: new Map(), // topicId -> { memo, messages: Map<seqStr, { messageB64, consensusTimestamp }> }
  nextTopicNum: 810001,
  nextSeqByTopic: new Map(),
  submittedTxs: [],
  autoPublishMirror: false,
  includeGetRecord: true,
};

function installMockChain() {
  globalThis.fetch = async (input) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const p = url.pathname;
    if (!mockState.mirrorUp) return new Response("mirror unavailable", { status: 503 });
    if (p === "/api/v1/network/nodes") return Response.json({ nodes: [{ node_id: 0 }] });

    const singleMsg = p.match(/^\/api\/v1\/topics\/(\d+\.\d+\.\d+)\/messages\/(\d+)$/);
    if (singleMsg) {
      const topic = mockState.topics.get(singleMsg[1]);
      const msg = topic?.messages.get(singleMsg[2]);
      if (!msg) return new Response("{}", { status: 404 });
      return Response.json({
        topic_id: singleMsg[1],
        sequence_number: Number(singleMsg[2]),
        consensus_timestamp: msg.consensusTimestamp,
        message: msg.messageB64,
        payer_account_id: "0.0.7001",
        running_hash_version: 3,
      });
    }

    const topicMatch = p.match(/^\/api\/v1\/topics\/(\d+\.\d+\.\d+)$/);
    if (topicMatch) {
      const topic = mockState.topics.get(topicMatch[1]);
      if (!topic) return new Response("{}", { status: 404 });
      return Response.json({ topic_id: topicMatch[1], memo: topic.memo });
    }

    return new Response("{}", { status: 404 });
  };

  Transaction.prototype.execute = async function () {
    mockState.submittedTxs.push(this);

    if (this instanceof TopicCreateTransaction) {
      const newTopicId = `0.0.${mockState.nextTopicNum++}`;
      const memo = this.topicMemo ?? "";
      mockState.topics.set(newTopicId, { memo, messages: new Map() });
      return {
        transactionId: this.transactionId,
        getReceipt: async () => ({
          status: "SUCCESS",
          topicId: { toString: () => newTopicId },
        }),
      };
    }

    if (this instanceof TopicMessageSubmitTransaction) {
      const topicId = this.topicId.toString();
      const prevSeq = mockState.nextSeqByTopic.get(topicId) ?? 0;
      const seq = String(prevSeq + 1);
      mockState.nextSeqByTopic.set(topicId, prevSeq + 1);
      const consensusTimestamp = `${Math.floor(Date.now() / 1000)}.${String(100000000 + Number(seq)).padStart(9, "0")}`;
      const rawBytes = this.message ?? new Uint8Array();
      const messageB64 = Buffer.from(rawBytes).toString("base64");

      if (mockState.autoPublishMirror) {
        if (!mockState.topics.has(topicId)) {
          mockState.topics.set(topicId, { memo: "env-topic", messages: new Map() });
        }
        mockState.topics.get(topicId).messages.set(seq, { messageB64, consensusTimestamp });
      }

      const [secsStr, nanosStr] = consensusTimestamp.split(".");
      const res = {
        transactionId: this.transactionId,
        getReceipt: async () => ({
          status: "SUCCESS",
          topicSequenceNumber: { toString: () => seq },
        }),
      };
      if (mockState.includeGetRecord) {
        res.getRecord = async () => ({
          consensusTimestamp: new Timestamp(Number(secsStr), Number(nanosStr)),
        });
      }
      return res;
    }

    throw new Error(`Unexpected transaction type in phase-0507 test: ${this.constructor?.name ?? "unknown"}`);
  };
}

function resetMocks() {
  mockState.mirrorUp = true;
  mockState.submittedTxs.length = 0;
  mockState.autoPublishMirror = false;
  mockState.includeGetRecord = true;
  delete process.env.AXIOM_ENVIRONMENT;
  delete process.env.HEDERA_ALLOW_MAINNET;
  delete process.env.HCS_TOPIC_ID;
  setTestnetSignerEnv(true);
}

installMockChain();

test("sanitizeAuditCommitmentPayload strips all PII, IPs, private keys, bearer tokens, and session cookies", () => {
  const input = {
    id: "11111111-1111-4111-8111-111111111111",
    workspaceId: "22222222-2222-4222-8222-222222222222",
    eventType: "financial_authorization",
    summary: "User alice.treasury@example.com from 192.168.10.42 authorized swap with Bearer super-secret-token",
    payload: {
      email: "alice.treasury@example.com",
      ipAddress: "192.168.10.42",
      sourceIp: "10.20.30.40",
      privateKey: "0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      derKey: "302e020100300506032b657004220420abcdef",
      authorization: "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyMSJ9.signaturepart",
      cookie: "sb-axiom-auth-token=secret-session-cookie-value",
      amount: "10000000",
    },
    createdAt: "2026-12-05T15:15:24.000Z",
  };

  const c1 = hcs.sanitizeAuditCommitmentPayload(input);
  const c2 = hcs.sanitizeAuditCommitmentPayload(input);
  assert.deepEqual(c1, c2, "commitment must be deterministic");

  assert.deepEqual(
    Object.keys(c1).sort(),
    ["auditRecordId", "createdAt", "eventType", "payloadHash", "schemaVersion", "summaryHash", "workspaceHash"]
  );
  assert.equal(c1.workspaceHash, contracts.sha256Hex(input.workspaceId));
  assert.equal(c1.summaryHash, contracts.sha256Hex(input.summary));
  assert.equal(c1.auditRecordId, input.id);
  assert.equal(c1.eventType, input.eventType);
  assert.equal(c1.createdAt, input.createdAt);
  assert.match(c1.payloadHash, /^[0-9a-f]{64}$/);

  const wire = JSON.stringify(c1);
  for (const forbidden of [
    "alice.treasury@example.com",
    "192.168.10.42",
    "10.20.30.40",
    "0123456789abcdef0123456789abcdef",
    "302e02010030",
    "Bearer",
    "super-secret-token",
    "eyJhbGci",
    "sb-axiom-auth-token",
    "secret-session-cookie-value",
    input.workspaceId,
    input.summary,
  ]) {
    assert.equal(wire.includes(forbidden), false, `HCS wire commitment must never include ${forbidden}`);
  }

  // Tampering any field in payload must alter payloadHash
  const cChanged = hcs.sanitizeAuditCommitmentPayload({
    ...input,
    payload: { ...input.payload, amount: "10000001" },
  });
  assert.notEqual(cChanged.payloadHash, c1.payloadHash);

  // Pure recursive scrubber redacts PII/secrets directly as well
  const scrubbed = hcs.redactSensitiveValue(input.payload);
  assert.equal(scrubbed.email, "[REDACTED]");
  assert.equal(scrubbed.ipAddress, "[REDACTED]");
  assert.equal(scrubbed.privateKey, "[REDACTED]");
  assert.equal(scrubbed.authorization, "[REDACTED]");
  assert.equal(scrubbed.cookie, "[REDACTED]");
  assert.equal(scrubbed.amount, "10000000");

  // Scrubbing also protects against accidental PII embedded inside eventType
  const scrubbedEvent = hcs.sanitizeAuditCommitmentPayload({
    ...input,
    eventType: "user alice@evil.com token Bearer secret123 from 172.16.0.5",
  });
  assert.equal(scrubbedEvent.eventType.includes("alice@evil.com"), false);
  assert.equal(scrubbedEvent.eventType.includes("secret123"), false);
  assert.equal(scrubbedEvent.eventType.includes("172.16.0.5"), false);
});

test("hcsCapabilities fails closed on demo, unconfigured operator, missing topic, and mainnet rules", async () => {
  resetMocks();

  // Demo never reports live HCS readiness
  const demoCaps = Object.fromEntries((await hcs.hcsCapabilities("demo")).map((c) => [c.id, c]));
  assert.equal(demoCaps["hcs.topic.create"].status, "unavailable");
  assert.equal(demoCaps["hcs.audit.anchor"].status, "unavailable");
  assert.equal(demoCaps["hcs.audit.verify"].status, "unavailable");

  // Mainnet disabled by default (never ready)
  const mainCaps = Object.fromEntries((await hcs.hcsCapabilities("mainnet")).map((c) => [c.id, c]));
  assert.equal(mainCaps["hcs.topic.create"].status, "unsupported");
  assert.equal(mainCaps["hcs.audit.anchor"].status, "unsupported");
  assert.equal(mainCaps["hcs.audit.verify"].status, "available");

  // Even with HEDERA_ALLOW_MAINNET=true, agentSigner is testnet-only so mainnet mutation stays unavailable
  process.env.HEDERA_ALLOW_MAINNET = "true";
  const mainAllowed = Object.fromEntries((await hcs.hcsCapabilities("mainnet")).map((c) => [c.id, c]));
  assert.notEqual(mainAllowed["hcs.topic.create"].status, "configured");
  assert.notEqual(mainAllowed["hcs.topic.create"].status, "available");
  assert.notEqual(mainAllowed["hcs.audit.anchor"].status, "configured");
  assert.notEqual(mainAllowed["hcs.audit.anchor"].status, "available");
  delete process.env.HEDERA_ALLOW_MAINNET;

  // Missing operator credentials on testnet -> unavailable (never configured/available)
  setTestnetSignerEnv(false);
  const noCreds = Object.fromEntries((await hcs.hcsCapabilities("testnet")).map((c) => [c.id, c]));
  assert.equal(noCreds["hcs.topic.create"].status, "unavailable");
  assert.equal(noCreds["hcs.audit.anchor"].status, "unavailable");
  assert.equal(noCreds["hcs.audit.verify"].status, "available");

  // Configured operator + reachable Mirror Node + missing HCS_TOPIC_ID on Mirror Node -> anchor unavailable
  setTestnetSignerEnv(true);
  process.env.HCS_TOPIC_ID = "0.0.999888";
  const missingTopicCaps = Object.fromEntries((await hcs.hcsCapabilities("testnet")).map((c) => [c.id, c]));
  assert.equal(missingTopicCaps["hcs.topic.create"].status, "configured");
  assert.equal(missingTopicCaps["hcs.audit.anchor"].status, "unavailable");

  // Reachable configured HCS_TOPIC_ID on Mirror Node -> configured
  mockState.topics.set("0.0.999888", { memo: "AXIOM Audit", messages: new Map() });
  const readyCaps = Object.fromEntries((await hcs.hcsCapabilities("testnet")).map((c) => [c.id, c]));
  assert.equal(readyCaps["hcs.topic.create"].status, "configured");
  assert.equal(readyCaps["hcs.audit.anchor"].status, "configured");
  assert.equal(readyCaps["hcs.audit.verify"].status, "available");

  // Mirror Node down -> all unavailable
  mockState.mirrorUp = false;
  const downCaps = Object.fromEntries((await hcs.hcsCapabilities("testnet")).map((c) => [c.id, c]));
  assert.equal(downCaps["hcs.topic.create"].status, "unavailable");
  assert.equal(downCaps["hcs.audit.anchor"].status, "unavailable");
  assert.equal(downCaps["hcs.audit.verify"].status, "unavailable");

  mockState.topics.clear();
  resetMocks();
});

test("createHcsTopic enforces roles, demo/mainnet fail-closed, memo bounds, missing operator 503, and audit logging", async () => {
  resetMocks();

  // Demo rejected
  await assert.rejects(
    hcs.createHcsTopic(db, owner, demoWs.id, { memo: "demo" }),
    (e) => e.code === "invalid"
  );

  // Roles: viewer, operator, intruder rejected; approver/owner allowed
  await assert.rejects(
    hcs.createHcsTopic(db, viewer, ws.id, { memo: "viewer" }),
    (e) => e.code === "forbidden"
  );
  await assert.rejects(
    hcs.createHcsTopic(db, operator, ws.id, { memo: "operator" }),
    (e) => e.code === "forbidden"
  );
  await assert.rejects(
    hcs.createHcsTopic(db, intruder, ws.id, { memo: "intruder" }),
    (e) => e.code === "forbidden"
  );

  // Memo validation: non-ASCII or > 100 ASCII bytes rejected
  await assert.rejects(
    hcs.createHcsTopic(db, owner, ws.id, { memo: "AXIOM 🔒" }),
    (e) => e.code === "invalid"
  );
  await assert.rejects(
    hcs.createHcsTopic(db, owner, ws.id, { memo: "a".repeat(101) }),
    (e) => e.code === "invalid"
  );

  // Missing operator credentials fails closed with 503 (StoreError unavailable) and creates ZERO fake topics
  setTestnetSignerEnv(false);
  await assert.rejects(
    hcs.createHcsTopic(db, owner, ws.id, { memo: "AXIOM Fail Closed" }),
    (e) => e.code === "unavailable"
  );
  assert.equal(
    (await sql("select count(*)::int as c from hcs_topics where workspace_id = $1", [ws.id])).rows[0].c,
    0,
    "never invent fake topic IDs when operator credentials are missing"
  );
  assert.equal(mockState.submittedTxs.length, 0);

  // Mainnet fails closed cleanly
  setTestnetSignerEnv(true);
  await assert.rejects(
    hcs.createHcsTopic(db, owner, mainnetWs.id, { memo: "Mainnet Disallowed" }),
    (e) => e.code === "unavailable"
  );

  // Valid approver creates live topic cleanly
  const topic = await hcs.createHcsTopic(db, approver, ws.id, { memo: "AXIOM Testnet Trail" });
  assert.match(topic.topicId, /^\d+\.\d+\.\d+$/);
  assert.equal(topic.network, "hedera-testnet");
  assert.equal(topic.memo, "AXIOM Testnet Trail");
  assert.equal(topic.active, true);
  assert.ok(topic.createdTxId);
  assert.equal(mockState.submittedTxs.length, 1);
  assert.ok(agentKey.publicKey.verifyTransaction(mockState.submittedTxs[0]), "TopicCreateTransaction signed by operator");

  // Verify audit_records logged the topic creation
  const auditRows = (
    await sql("select * from audit_records where workspace_id = $1 and record_type = 'independent_verification'", [ws.id])
  ).rows;
  assert.equal(auditRows.length, 1);
  assert.equal(auditRows[0].payload.topicId, topic.topicId);
  assert.equal(auditRows[0].payload.operatorAccountId, "0.0.7001");
  assert.equal(auditRows[0].payload.createdBy, approver);

  // listHcsTopics enforces workspace isolation
  const listed = await hcs.listHcsTopics(db, viewer, ws.id);
  assert.equal(listed.topics.length, 1);
  assert.equal(listed.topics[0].topicId, topic.topicId);
  await assert.rejects(hcs.listHcsTopics(db, intruder, ws.id), (e) => e.code === "forbidden");

  // Clean up test-created topic row or keep for next tests? Use a fresh workspace or clear?
  // Remember hcs_topics_no_delete trigger prevents DELETE, so deactivate it before testing "no topic" fail-closed!
  await sql("update hcs_topics set active = false where id = $1", [topic.id]);
  resetMocks();
});

test("anchorAuditRecord fails closed without topic/signer, anchors once with sanitized commitment, and blocks duplicate anchoring (409)", async () => {
  resetMocks();

  const auditRec = await store.appendAuditRecord(db, owner, ws.id, {
    recordType: "financial_authorization",
    payload: {
      authorizationId: "auth-0507-1",
      email: "sensitive.user@example.com",
      ip: "10.0.0.99",
      bearer: "Bearer secret-jwt-token",
      amount: "5000000",
    },
  });

  // 1. Fails closed when neither workspace hcs_topics nor HCS_TOPIC_ID exists
  await assert.rejects(
    hcs.anchorAuditRecord(db, owner, ws.id, auditRec.id),
    (e) => e.code === "unavailable"
  );
  const unanchoredCheck = (await sql("select hcs_topic_id, hcs_sequence_number from audit_records where id = $1", [auditRec.id])).rows[0];
  assert.equal(unanchoredCheck.hcs_topic_id, null);
  assert.equal(unanchoredCheck.hcs_sequence_number, null);

  // 2. Fails closed when operator credentials are missing (even if HCS_TOPIC_ID is set)
  process.env.HCS_TOPIC_ID = "0.0.777001";
  setTestnetSignerEnv(false);
  await assert.rejects(
    hcs.anchorAuditRecord(db, owner, ws.id, auditRec.id),
    (e) => e.code === "unavailable"
  );
  assert.equal(mockState.submittedTxs.length, 0);

  // 2b. Env fallback via HCS_TOPIC_ID when no active workspace hcs_topics row exists
  setTestnetSignerEnv(true);
  process.env.HCS_TOPIC_ID = "0.0.777001";
  const envFallbackRec = await store.appendAuditRecord(db, owner, ws.id, {
    recordType: "objective_definition",
    payload: { objectiveId: "obj-env-fallback", targetAmount: "1000000" },
  });
  const envReceipt = await hcs.anchorAuditRecord(db, owner, ws.id, envFallbackRec.id);
  assert.equal(envReceipt.topicId, "0.0.777001");
  delete process.env.HCS_TOPIC_ID;

  // 3. Create workspace topic; anchor prefers active workspace topic and submits ONLY sanitized commitment
  const topic = await hcs.createHcsTopic(db, owner, ws.id, { memo: "Audit Anchor Topic" });
  const txBefore = mockState.submittedTxs.length;

  // Intruder and viewer cannot anchor
  await assert.rejects(hcs.anchorAuditRecord(db, viewer, ws.id, auditRec.id), (e) => e.code === "forbidden");
  await assert.rejects(hcs.anchorAuditRecord(db, intruder, otherWs.id, auditRec.id), (e) => e.code === "not_found");

  // Concurrent anchor attempts: exactly ONE succeeds and the second fails with 409 Conflict!
  const results = await Promise.allSettled([
    hcs.anchorAuditRecord(db, owner, ws.id, auditRec.id),
    hcs.anchorAuditRecord(db, approver, ws.id, auditRec.id),
  ]);
  const fulfilled = results.filter((r) => r.status === "fulfilled");
  const rejected = results.filter((r) => r.status === "rejected");
  assert.equal(fulfilled.length, 1, "exactly one anchor call must succeed");
  assert.equal(rejected.length, 1, "concurrent duplicate anchor must fail");
  assert.equal(rejected[0].reason.code, "conflict");
  assert.match(rejected[0].reason.message, /already anchored/i);

  const receipt = fulfilled[0].value;
  assert.equal(receipt.topicId, topic.topicId);
  assert.equal(receipt.sequenceNumber, "1");
  assert.equal(receipt.mirrorVerified, false);
  assert.match(receipt.consensusTimestamp, /^\d+\.\d{9}$/);
  assert.match(receipt.explorerUrl, /^https:\/\/hashscan\.io\/testnet\/transaction\//);

  // Verify only ONE TopicMessageSubmitTransaction was sent and zero PII reached it
  assert.equal(mockState.submittedTxs.length, txBefore + 1);
  const sentTx = mockState.submittedTxs.at(-1);
  assert.ok(agentKey.publicKey.verifyTransaction(sentTx));
  const sentStr = Buffer.from(sentTx.message).toString("utf8");
  assert.equal(sentStr.includes("sensitive.user@example.com"), false);
  assert.equal(sentStr.includes("10.0.0.99"), false);
  assert.equal(sentStr.includes("secret-jwt-token"), false);
  const sentJson = JSON.parse(sentStr);
  assert.equal(sentJson.auditRecordId, auditRec.id);
  assert.equal(sentJson.workspaceHash, contracts.sha256Hex(ws.id));

  // Subsequent sequential duplicate anchor also fails with 409 Conflict
  await assert.rejects(
    hcs.anchorAuditRecord(db, owner, ws.id, auditRec.id),
    (e) => e.code === "conflict" && /already anchored/i.test(e.message)
  );

  // DB row must remain unverified until verifyAnchorAgainstMirror confirms Mirror Node match
  const dbRow = (await sql("select * from audit_records where id = $1", [auditRec.id])).rows[0];
  assert.equal(dbRow.hcs_topic_id, topic.topicId);
  assert.equal(String(dbRow.hcs_sequence_number), "1");
  assert.equal(dbRow.hcs_transaction_id, receipt.transactionId);
  assert.equal(dbRow.verified_at, null);
  assert.equal(dbRow.hcs_anchor_verification, null);

  // submitCustomHcsMessage works for HCS-14 registration and validates inputs
  const custom = await hcs.submitCustomHcsMessage("testnet", topic.topicId, {
    protocol: "hcs-14",
    uaid: "uaid:aid:test",
    manifestHash: contracts.sha256Hex("manifest"),
  });
  assert.equal(custom.topicId, topic.topicId);
  assert.equal(custom.sequenceNumber, "2");
  await assert.rejects(hcs.submitCustomHcsMessage("testnet", "bad-topic", { a: 1 }), (e) => e.code === "invalid");
  await assert.rejects(hcs.submitCustomHcsMessage("mainnet", topic.topicId, { a: 1 }), (e) => e.code === "unavailable");

  resetMocks();
});

test("verifyAnchorAgainstMirror handles unanchored, pending_mirror, mismatch (Mirror & DB tampering), and verified states", async () => {
  resetMocks();

  // Record 1: unanchored
  const unanchoredRec = await store.appendAuditRecord(db, owner, ws.id, {
    recordType: "strategy_selection",
    payload: { strategyId: "strat-1", note: "unanchored" },
  });
  const vUnanchored = await hcs.verifyAnchorAgainstMirror(db, viewer, ws.id, unanchoredRec.id);
  assert.deepEqual([vUnanchored.verified, vUnanchored.status], [false, "unanchored"]);

  // Record 2: anchor with Mirror Node lagging (no getRecord, no autoPublish -> tests pending_mirror)
  mockState.includeGetRecord = false;
  mockState.autoPublishMirror = false;
  const rec = await store.appendAuditRecord(db, owner, ws.id, {
    recordType: "execution_result",
    payload: { executionId: "exec-99", outcome: "settled", amount: "2500000" },
  });
  const existingTopicRow = (
    await sql("select topic_id from hcs_topics where workspace_id = $1 and active = true order by created_at desc limit 1", [ws.id])
  ).rows[0];
  const activeTopic = existingTopicRow ?? { topic_id: (await hcs.createHcsTopic(db, owner, ws.id, { memo: "Verify Topic" })).topicId };
  const anchorReceipt = await hcs.anchorAuditRecord(db, owner, ws.id, rec.id);
  assert.equal(anchorReceipt.topicId, activeTopic.topic_id);

  // Pending mirror (Mirror Node 404)
  const vPending = await hcs.verifyAnchorAgainstMirror(db, viewer, ws.id, rec.id);
  assert.equal(vPending.verified, false);
  assert.equal(vPending.status, "pending_mirror");

  // Tampered hash on Mirror Node -> mismatch & verified_at stays null
  const sentTx = mockState.submittedTxs.at(-1);
  const originalMsg = JSON.parse(Buffer.from(sentTx.message).toString("utf8"));
  const tamperedMirrorPayload = {
    ...originalMsg,
    payloadHash: "f".repeat(64),
  };
  mockState.topics.get(anchorReceipt.topicId).messages.set(anchorReceipt.sequenceNumber, {
    messageB64: Buffer.from(JSON.stringify(tamperedMirrorPayload), "utf8").toString("base64"),
    consensusTimestamp: anchorReceipt.consensusTimestamp,
  });
  const vMismatch = await hcs.verifyAnchorAgainstMirror(db, owner, ws.id, rec.id);
  assert.equal(vMismatch.verified, false);
  assert.equal(vMismatch.status, "mismatch");
  assert.equal((await sql("select verified_at from audit_records where id = $1", [rec.id])).rows[0].verified_at, null);

  // Malformed base64 / non-JSON on Mirror Node -> mismatch
  mockState.topics.get(anchorReceipt.topicId).messages.set(anchorReceipt.sequenceNumber, {
    messageB64: Buffer.from("not-json-at-all", "utf8").toString("base64"),
    consensusTimestamp: anchorReceipt.consensusTimestamp,
  });
  const vMalformed = await hcs.verifyAnchorAgainstMirror(db, owner, ws.id, rec.id);
  assert.equal(vMalformed.verified, false);
  assert.equal(vMalformed.status, "mismatch");

  // Authentic Mirror Node commitment -> verified & DB verified_at populated
  mockState.topics.get(anchorReceipt.topicId).messages.set(anchorReceipt.sequenceNumber, {
    messageB64: Buffer.from(sentTx.message).toString("base64"),
    consensusTimestamp: anchorReceipt.consensusTimestamp,
  });
  const vOk = await hcs.verifyAnchorAgainstMirror(db, viewer, ws.id, rec.id);
  assert.equal(vOk.verified, true);
  assert.equal(vOk.status, "verified");
  assert.equal(vOk.topicId, anchorReceipt.topicId);
  assert.equal(vOk.sequence, anchorReceipt.sequenceNumber);
  assert.equal(vOk.payloadHash, originalMsg.payloadHash);
  assert.equal(vOk.consensusTimestamp, anchorReceipt.consensusTimestamp);

  const verifiedRow = (await sql("select verified_at, hcs_anchor_verification from audit_records where id = $1", [rec.id])).rows[0];
  assert.ok(verifiedRow.verified_at !== null);
  assert.equal(verifiedRow.hcs_anchor_verification.status, "verified");

  // Re-verification remains idempotent without triggering append_only error
  const vRepeat = await hcs.verifyAnchorAgainstMirror(db, owner, ws.id, rec.id);
  assert.equal(vRepeat.verified, true);
  assert.equal(vRepeat.status, "verified");

  // If DB payload is tampered after anchoring (with trigger bypassed), Mirror verification detects mismatch
  await sql("alter table audit_records disable trigger audit_records_append_only");
  await sql("update audit_records set payload = '{\"tampered\":true}' where id = $1", [rec.id]);
  await sql("alter table audit_records enable trigger audit_records_append_only");
  const vDbTampered = await hcs.verifyAnchorAgainstMirror(db, owner, ws.id, rec.id);
  assert.equal(vDbTampered.verified, false);
  assert.equal(vDbTampered.status, "mismatch");

  // Intruder cannot verify another workspace's record
  await assert.rejects(hcs.verifyAnchorAgainstMirror(db, intruder, ws.id, rec.id), (e) => e.code === "forbidden");

  // Also test PGlite RLS isolation via asApp
  const intruderRows = await asApp(db, intruder, "select id from hcs_topics where workspace_id = $1", [ws.id]);
  assert.equal(intruderRows.length, 0);

  resetMocks();
});

test("API route handlers enforce origin checks and fail closed without leaking internals", async () => {
  const crossOriginPost = await topicsRoute.POST(
    new Request(`https://axiom.test/api/workspaces/${ws.id}/audit/topics`, {
      method: "POST",
      headers: { origin: "https://evil.example", "content-type": "application/json" },
      body: JSON.stringify({ memo: "evil" }),
    }),
    { params: Promise.resolve({ id: ws.id }) }
  );
  assert.equal(crossOriginPost.status, 403);

  const crossOriginAnchor = await anchorRoute.POST(
    new Request(`https://axiom.test/api/workspaces/${ws.id}/audit/anchor`, {
      method: "POST",
      headers: { origin: "https://evil.example", "content-type": "application/json" },
      body: JSON.stringify({ auditRecordId: "11111111-1111-4111-8111-111111111111" }),
    }),
    { params: Promise.resolve({ id: ws.id }) }
  );
  assert.equal(crossOriginAnchor.status, 403);

  const unauthTopicsGet = await topicsRoute.GET(
    new Request(`https://axiom.test/api/workspaces/${ws.id}/audit/topics`),
    { params: Promise.resolve({ id: ws.id }) }
  );
  assert.ok([401, 503].includes(unauthTopicsGet.status));

  const unauthAnchorGet = await anchorRoute.GET(
    new Request(`https://axiom.test/api/workspaces/${ws.id}/audit/anchor?auditRecordId=11111111-1111-4111-8111-111111111111`),
    { params: Promise.resolve({ id: ws.id }) }
  );
  assert.ok([401, 503].includes(unauthAnchorGet.status));
});

test("live read-only Hedera Testnet Mirror Node topic message query and base64 decoding", async () => {
  globalThis.fetch = realFetch;
  try {
    setTestnetSignerEnv(false);
    delete process.env.AXIOM_ENVIRONMENT;
    delete process.env.HCS_TOPIC_ID;

    // 1. Query live Mirror Node for a recent successful CONSENSUSSUBMITMESSAGE transaction on testnet
    const txFeed = await hedera.mirror(
      "testnet",
      "/api/v1/transactions?transactiontype=CONSENSUSSUBMITMESSAGE&result=success&limit=1"
    );
    const liveTopicId = txFeed?.transactions?.[0]?.entity_id ?? "0.0.7399331";
    assert.match(String(liveTopicId), /^\d+\.\d+\.\d+$/);

    // 2. Fetch live topic messages and decode base64 message payload
    const msgList = await hedera.mirror("testnet", `/api/v1/topics/${liveTopicId}/messages?limit=1`);
    assert.ok(Array.isArray(msgList?.messages) && msgList.messages.length > 0, "live topic has at least 1 message");
    const firstMsg = msgList.messages[0];
    assert.match(String(firstMsg.consensus_timestamp), /^\d+\.\d{9}$/);
    assert.match(String(firstMsg.sequence_number), /^\d+$/);
    assert.equal(typeof firstMsg.message, "string");

    const decoded = Buffer.from(firstMsg.message, "base64").toString("utf8");
    assert.ok(decoded.length > 0, "base64-decoded live HCS message is non-empty");

    // 3. Query single message endpoint used by verifyAnchorAgainstMirror
    const single = await hedera.mirror(
      "testnet",
      `/api/v1/topics/${liveTopicId}/messages/${firstMsg.sequence_number}`
    );
    assert.equal(String(single?.topic_id), String(liveTopicId));
    assert.equal(String(single?.sequence_number), String(firstMsg.sequence_number));
    assert.equal(single?.message, firstMsg.message);

    // 4. Verify hcsCapabilities against live Mirror Node without operator credentials
    const caps = Object.fromEntries((await hcs.hcsCapabilities("testnet")).map((c) => [c.id, c]));
    assert.equal(caps["hcs.audit.verify"].status, "available");
    assert.equal(caps["hcs.topic.create"].status, "unavailable");
    assert.equal(caps["hcs.audit.anchor"].status, "unavailable");
  } finally {
    installMockChain();
  }
});
