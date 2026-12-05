import assert from "node:assert/strict";
import test from "node:test";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { asApp, testDb } from "./helpers/pglite.mjs";
import { loadSource } from "./helpers/test-env.mjs";

const store = await loadSource("src/lib/server/store.ts");
const ens = await loadSource("src/lib/server/ens.ts");
const contracts = await loadSource("src/lib/server/contracts.ts");
const providersRoute = await loadSource("src/app/api/workspaces/[id]/providers/route.ts");
const providerDetailRoute = await loadSource("src/app/api/workspaces/[id]/providers/[providerId]/route.ts");
const { DEFAULT_FINANCIAL_POLICY } = await loadSource("src/lib/workspace-storage.ts");

const { db, sql } = await testDb();
await sql(`
  create schema if not exists realtime;
  create table if not exists realtime.sent (payload jsonb, event text, topic text, private boolean);
  create or replace function realtime.send(payload jsonb, event text, topic text, private boolean)
    returns void language sql as $$ insert into realtime.sent values (payload, event, topic, private) $$;
  create schema if not exists auth;
  create or replace function auth.uid() returns uuid language sql stable
    as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
`);

const owner = await store.ensureUser(db, "supabase:0505-owner");
const operator = await store.ensureUser(db, "supabase:0505-operator");
const approver = await store.ensureUser(db, "supabase:0505-approver");
const viewer = await store.ensureUser(db, "supabase:0505-viewer");
const intruder = await store.ensureUser(db, "supabase:0505-intruder");

const ws = await store.createWorkspace(db, owner, {
  name: "Phase 05.05 ENS Trust",
  environment: "testnet",
  settlementAccountId: "0.0.6001",
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy: {
    ...DEFAULT_FINANCIAL_POLICY,
    maxIntelligenceBudgetUsdc: 5,
    maxCapitalExpenditureUsdc: 200,
    allowCrossChainFunding: true,
    allowedExecutionNetworks: ["hedera", "unichain"],
  },
});

await sql(
  `insert into workspace_members (workspace_id, user_id, role)
   values ($1, $2, 'operator'), ($1, $3, 'approver'), ($1, $4, 'viewer')`,
  [ws.id, operator, approver, viewer]
);

function makeMockEnsClient(recordsByName) {
  return {
    async getEnsAddress({ name }) {
      const entry = recordsByName[name];
      if (!entry) return null;
      if (entry.rpcError) throw new Error(entry.rpcError);
      return entry.address ?? null;
    },
    async getEnsName({ address }) {
      const match = Object.values(recordsByName).find(
        (entry) => entry.address && entry.address.toLowerCase() === address.toLowerCase()
      );
      return match?.reverseName ?? null;
    },
    async getEnsResolver({ name }) {
      return recordsByName[name]?.resolver ?? null;
    },
    async getEnsText({ name, key }) {
      return recordsByName[name]?.texts?.[key] ?? null;
    },
  };
}

function futureIso(minutes = 30) {
  return new Date(Date.now() + minutes * 60_000).toISOString();
}

function pastIso(minutes = 30) {
  return new Date(Date.now() - minutes * 60_000).toISOString();
}

test("live Ethereum L1 ENS resolution reads real records and explicitly distinguishes Draft ENSIP-25/26/31", async () => {
  const ensRes = await ens.resolveProviderEns("ens.eth");
  assert.equal(ensRes.normalizedName, "ens.eth");
  assert.equal(ensRes.ensStatus, "resolved");
  assert.ok(ensRes.resolvedAddress && /^0x[0-9a-fA-F]{40}$/.test(ensRes.resolvedAddress));
  assert.equal(ensRes.reverseMatch, false, "ens.eth resolves to wallet.ensdao.eth in reverse");
  assert.equal(ensRes.reverseName, "wallet.ensdao.eth");
  assert.equal(ensRes.endpoint, "https://ens.domains/");
  assert.match(ensRes.ensVersionNote, /ENSv2/i);
  assert.match(ensRes.ensVersionNote, /ENSIP-25/);
  assert.match(ensRes.ensVersionNote, /ENSIP-26/);
  assert.match(ensRes.ensVersionNote, /ENSIP-31/);
  assert.match(ensRes.standardsNote, /draft/i);
  assert.deepEqual(
    ensRes.draftStandards.map((d) => [d.standard, d.status]),
    [
      ["ENSIP-25", "draft"],
      ["ENSIP-26", "draft"],
      ["ENSIP-31", "draft"],
    ]
  );

  const vitalikRes = await ens.resolveProviderEns("VITALIK.ETH");
  assert.equal(vitalikRes.normalizedName, "vitalik.eth");
  assert.equal(vitalikRes.ensStatus, "resolved");
  assert.equal(
    vitalikRes.resolvedAddress?.toLowerCase(),
    "0xd8da6bf26964af9d7eed9e03e53415d37aa96045"
  );
  assert.equal(vitalikRes.reverseMatch, true);
  assert.equal(vitalikRes.reverseName, "vitalik.eth");
});

test("ENS validation rejects malformed names, handles RPC failures honestly, parses draft ENSIPs, and blocks SSRF TXT endpoints", async () => {
  await assert.rejects(ens.resolveProviderEns(""), { code: "invalid" });
  await assert.rejects(ens.resolveProviderEns("singlelabel"), { code: "invalid" });
  await assert.rejects(ens.resolveProviderEns("bad name.eth"), { code: "invalid" });
  await assert.rejects(ens.resolveProviderEns("..eth"), { code: "invalid" });

  const providerSigner = privateKeyToAccount(generatePrivateKey()).address;
  const payoutSigner = privateKeyToAccount(generatePrivateKey()).address;

  const mockClient = makeMockEnsClient({
    "rpcfail.eth": { rpcError: "upstream timeout" },
    "missing.eth": { address: null },
    "mismatch.eth": {
      address: providerSigner,
      reverseName: "different-name.eth",
      resolver: "0x4976fb03C32e5B8cfe2b6cCB31c09Ba78EBaBa41",
      texts: {
        "com.axiom.endpoint": "https://ens.domains/api/v1/evidence",
        "agent-context": "axiom-treasury-risk-v1",
        "agent-registration": "eip155:1:0x1111111111111111111111111111111111111111#42",
        "payment-preferences": JSON.stringify({ address: payoutSigner, network: "eip155:8453" }),
      },
    },
    "ssrf-loopback.eth": {
      address: providerSigner,
      reverseName: "ssrf-loopback.eth",
      texts: {
        "com.axiom.endpoint": "https://127.0.0.1/evil",
      },
    },
    "ssrf-localhost.eth": {
      address: providerSigner,
      reverseName: "ssrf-localhost.eth",
      texts: {
        url: "https://localhost:8443/steal",
      },
    },
    "ssrf-http.eth": {
      address: providerSigner,
      reverseName: "ssrf-http.eth",
      texts: {
        "agent-endpoint": "http://ens.domains/insecure",
      },
    },
  });

  const rpcFailed = await ens.resolveProviderEns("rpcfail.eth", { client: mockClient });
  assert.equal(rpcFailed.ensStatus, "unresolved");
  assert.equal(rpcFailed.resolvedAddress, null);
  assert.equal(rpcFailed.endpoint, null);
  assert.match(rpcFailed.rpcError ?? "", /upstream timeout/);

  const missing = await ens.resolveProviderEns("missing.eth", { client: mockClient });
  assert.equal(missing.ensStatus, "unresolved");
  assert.equal(missing.resolvedAddress, null);

  const mismatch = await ens.resolveProviderEns("mismatch.eth", { client: mockClient });
  assert.equal(mismatch.ensStatus, "resolved");
  assert.equal(mismatch.reverseMatch, false);
  assert.equal(mismatch.reverseName, "different-name.eth");
  assert.equal(mismatch.endpoint, "https://ens.domains/api/v1/evidence");
  assert.equal(mismatch.paymentDestination, payoutSigner);
  assert.equal(mismatch.paymentNetwork, "eip155:8453");
  assert.equal(mismatch.agentContext, "axiom-treasury-risk-v1");
  assert.equal(
    mismatch.agentRegistryRef,
    "eip155:1:0x1111111111111111111111111111111111111111#42"
  );
  assert.deepEqual(mismatch.draftStandardsUsed, [
    "ENSIP-25 (draft)",
    "ENSIP-26 (draft)",
    "ENSIP-31 (draft)",
  ]);

  await assert.rejects(
    ens.resolveProviderEns("ssrf-loopback.eth", { client: mockClient }),
    { code: "forbidden" }
  );
  await assert.rejects(
    ens.resolveProviderEns("ssrf-localhost.eth", { client: mockClient }),
    { code: "forbidden" }
  );
  await assert.rejects(
    ens.resolveProviderEns("ssrf-http.eth", { client: mockClient }),
    { code: "invalid" }
  );
});

test("EIP-191 signed evidence verification passes with valid viem key and fails closed on tamper, wrong signer, expiry, and malformation", async () => {
  const providerAccount = privateKeyToAccount(generatePrivateKey());
  const attackerAccount = privateKeyToAccount(generatePrivateKey());

  const payload = {
    liquidityUsd: "4250000",
    relayLatencyP95Sec: 48,
    nested: { z: 1, a: "ok" },
  };
  const contentHash = contracts.sha256Hex(store.canonicalJson(payload));
  const issuedAt = pastIso(5);
  const expiresAt = futureIso(30);

  const baseEnvelope = {
    evidenceType: "Bridge Relay Telemetry",
    providerEns: "relay-oracle.eth",
    signerAddress: providerAccount.address,
    issuedAt,
    expiresAt,
    contentHash,
    schemaVersion: "axiom.evidence.v1",
    payload,
    provenance: "x402 HTTPS telemetry attestation",
  };

  const signingMessage = ens.buildEvidenceSigningMessage(baseEnvelope);
  const signature = await providerAccount.signMessage({ message: signingMessage });
  const validEnvelope = { ...baseEnvelope, signature };

  const okCheck = await ens.verifySignedEvidence(
    validEnvelope,
    providerAccount.address.toLowerCase()
  );
  assert.equal(okCheck.valid, true);
  assert.equal(okCheck.contentHash, contentHash);

  // Tampered payload -> content hash mismatch
  const tamperedPayloadRes = await ens.verifySignedEvidence(
    { ...validEnvelope, payload: { ...payload, relayLatencyP95Sec: 999 } },
    providerAccount.address
  );
  assert.equal(tamperedPayloadRes.valid, false);
  assert.match(tamperedPayloadRes.reason, /hash mismatch/i);

  // Tampered expiry (without valid re-signature) -> EIP-191 signature mismatch
  const tamperedExpiryRes = await ens.verifySignedEvidence(
    { ...validEnvelope, expiresAt: futureIso(120) },
    providerAccount.address
  );
  assert.equal(tamperedExpiryRes.valid, false);
  assert.match(tamperedExpiryRes.reason, /signature|signer/i);

  // Wrong expected signer
  const wrongExpectedRes = await ens.verifySignedEvidence(
    validEnvelope,
    attackerAccount.address
  );
  assert.equal(wrongExpectedRes.valid, false);

  // Signed by wrong private key while claiming provider's address
  const wrongKeySig = await attackerAccount.signMessage({ message: signingMessage });
  const wrongKeyRes = await ens.verifySignedEvidence(
    { ...validEnvelope, signature: wrongKeySig },
    providerAccount.address
  );
  assert.equal(wrongKeyRes.valid, false);

  // Expired envelope (even with valid signature from provider)
  const expiredMeta = {
    ...baseEnvelope,
    issuedAt: pastIso(60),
    expiresAt: pastIso(10),
  };
  const expiredSig = await providerAccount.signMessage({
    message: ens.buildEvidenceSigningMessage(expiredMeta),
  });
  const expiredRes = await ens.verifySignedEvidence(
    { ...expiredMeta, signature: expiredSig },
    providerAccount.address
  );
  assert.equal(expiredRes.valid, false);
  assert.match(expiredRes.reason, /expired/i);

  // Malformed envelope
  const malformedRes = await ens.verifySignedEvidence(
    { ...validEnvelope, signature: "not-hex" },
    providerAccount.address
  );
  assert.equal(malformedRes.valid, false);
});

test("provider lifecycle: RBAC, fail-closed payment destination, signed evidence persistence, and deterministic revocation invalidation", async () => {
  const oracleAccount = privateKeyToAccount(generatePrivateKey());
  const mockClient = makeMockEnsClient({
    "oracle-trust.eth": {
      address: oracleAccount.address,
      reverseName: "oracle-trust.eth",
      resolver: "0x4976fb03C32e5B8cfe2b6cCB31c09Ba78EBaBa41",
      texts: {
        "com.axiom.endpoint": "https://ens.domains/oracle-v1",
        "agent-context": "hedera-usdc-liquidity",
        "agent-registration": "eip155:1:0x2222222222222222222222222222222222222222#7",
        "payment-preferences": JSON.stringify({
          address: oracleAccount.address,
          network: "unichain-sepolia",
        }),
      },
    },
    "unresolved-oracle.eth": { address: null },
  });

  // Viewer & intruder cannot register providers
  await assert.rejects(
    ens.registerOrRefreshProvider(
      db,
      viewer,
      ws.id,
      { ensName: "oracle-trust.eth", maxPriceUsdc: "250000" },
      { client: mockClient }
    ),
    { code: "forbidden" }
  );
  await assert.rejects(
    ens.registerOrRefreshProvider(
      db,
      intruder,
      ws.id,
      { ensName: "oracle-trust.eth", maxPriceUsdc: "250000" },
      { client: mockClient }
    ),
    { code: "forbidden" }
  );

  // Reject SSRF explicit endpoint on registration
  await assert.rejects(
    ens.registerOrRefreshProvider(
      db,
      operator,
      ws.id,
      {
        ensName: "unresolved-oracle.eth",
        endpoint: "https://127.0.0.1/evil",
        maxPriceUsdc: "100000",
      },
      { client: mockClient }
    ),
    { code: "forbidden" }
  );

  // Operator registers resolved provider -> starts as 'pending'
  const registered = await ens.registerOrRefreshProvider(
    db,
    operator,
    ws.id,
    {
      ensName: "oracle-trust.eth",
      serviceCategory: "Liquidity Probe",
      authorizationScope: "Read-only liquidity quote verification",
      maxPriceUsdc: "250000",
    },
    { client: mockClient }
  );
  assert.equal(registered.ensName, "oracle-trust.eth");
  assert.equal(registered.authorizationStatus, "pending");
  assert.equal(registered.ensStatus, "resolved");
  assert.equal(registered.resolvedAddress, oracleAccount.address.toLowerCase());
  assert.equal(registered.reverseMatch, true);
  assert.equal(registered.paymentNetwork, "unichain-sepolia");

  // Unresolved provider cannot be authorized
  const unresolvedProv = await ens.registerOrRefreshProvider(
    db,
    operator,
    ws.id,
    {
      ensName: "unresolved-oracle.eth",
      endpoint: "https://ens.domains/fallback",
      maxPriceUsdc: "100000",
    },
    { client: mockClient }
  );
  await assert.rejects(
    ens.setProviderAuthorization(db, approver, ws.id, unresolvedProv.id, {
      status: "authorized",
    }),
    { code: "conflict" }
  );

  // RLS isolates workspace providers from intruder
  assert.equal(
    (await asApp(db, intruder, "select id from evidence_providers where workspace_id = $1", [ws.id]))
      .length,
    0
  );

  // Payment destination fails closed while pending
  await assert.rejects(
    ens.getAuthorizedProviderPaymentDestination(db, operator, ws.id, registered.id),
    { code: "forbidden" }
  );

  // Operator cannot authorize (APPROVERS required); approver can authorize
  await assert.rejects(
    ens.setProviderAuthorization(db, operator, ws.id, registered.id, {
      status: "authorized",
    }),
    { code: "forbidden" }
  );

  const authRes = await ens.setProviderAuthorization(db, approver, ws.id, registered.id, {
    status: "authorized",
    maxPriceUsdc: "300000",
  });
  assert.equal(authRes.provider.authorizationStatus, "authorized");
  assert.equal(authRes.provider.maxPriceUsdc, "300000");

  const dest = await ens.getAuthorizedProviderPaymentDestination(db, operator, ws.id, registered.id);
  assert.equal(dest.providerId, registered.id);
  assert.equal(dest.ensName, "oracle-trust.eth");
  assert.equal(dest.endpoint, "https://ens.domains/oracle-v1");
  assert.equal(dest.payTo.toLowerCase(), oracleAccount.address.toLowerCase());
  assert.equal(dest.maxPriceUsdc, "300000");
  assert.equal(dest.paymentNetwork, "unichain-sepolia");

  // Create objective + downstream unexecuted state tied to this provider
  const objective = await store.createObjective(db, owner, ws.id, {
    name: "ENS Revocation Propagation Check",
    destinationAccountId: "0.0.6001",
    asset: "USDC",
    targetAmount: "20000000",
    deadline: futureIso(90),
    constraints: {
      maxExecutionCostUsdc: 5,
      maxIntelligenceBudgetUsdc: 2,
      maxCapitalExpenditureUsdc: 100,
      maxSlippageBps: 50,
      minTreasuryReserveUsdc: 5,
      allowCrossChainFunding: true,
      requireHumanApproval: true,
      allowedFundingSources: ["hedera_local", "unichain"],
      allowedFundingNetworks: ["hedera", "unichain"],
      allowedFundingAssets: ["USDC"],
      executionRestrictions: "",
    },
  });

  // Record verified signed evidence
  const evPayload = { depthUsdc: "120000000", poolFeeBps: 5 };
  const evHash = contracts.sha256Hex(store.canonicalJson(evPayload));
  const evMeta = {
    evidenceType: "Liquidity Probe",
    providerEns: "oracle-trust.eth",
    signerAddress: oracleAccount.address,
    issuedAt: pastIso(2),
    expiresAt: futureIso(45),
    contentHash: evHash,
    schemaVersion: "axiom.evidence.v1",
    payload: evPayload,
    provenance: "https://ens.domains/oracle-v1",
  };
  const evSig = await oracleAccount.signMessage({
    message: ens.buildEvidenceSigningMessage(evMeta),
  });

  const savedEvidence = await ens.recordVerifiedProviderEvidence(db, operator, ws.id, {
    providerId: registered.id,
    objectiveId: objective.id,
    costUsdc: "120000",
    paymentRef: "x402-ref-0505-1",
    envelope: { ...evMeta, signature: evSig },
  });
  assert.equal(savedEvidence.verified, true);
  assert.equal(savedEvidence.contentHash, evHash);
  assert.equal(savedEvidence.signerAddress, oracleAccount.address.toLowerCase());

  // Unexecuted strategy, authorization, agent run/task, capital allocation, and x402 payment referencing this provider
  const pol = (await store.listPolicyVersions(db, owner, ws.id))[0];
  const stratId = (
    await sql(
      `insert into strategies (workspace_id, objective_id, category, allocations, operations, estimated_settlement, estimated_cost_usdc, verification, verified_at)
       values ($1, $2, 'cross_chain', '[]'::jsonb, '[]'::jsonb, 20000000, 100000, 'passed', now()) returning id`,
      [ws.id, objective.id]
    )
  ).rows[0].id;
  await sql(
    `insert into strategy_evidence (workspace_id, strategy_id, evidence_id) values ($1, $2, $3)`,
    [ws.id, stratId, savedEvidence.id]
  );
  const authRowId = (
    await sql(
      `insert into authorizations (workspace_id, policy_id, objective_id, strategy_id, approved_operations, max_amount_usdc, authorized_by, reference, expires_at)
       values ($1, $2, $3, $4, array['cross-chain-transfer']::text[], 20000000, $5, 'auth-0505-1', now() + interval '1 hour') returning id`,
      [ws.id, pol.id, objective.id, stratId, approver]
    )
  ).rows[0].id;

  const revHash = contracts.sha256Hex("rev-1");
  const runId = (
    await sql(
      `insert into agent_runs (workspace_id, objective_id, initiated_by, policy_version, objective_revision, stage, status, deadline, result)
       values ($1, $2, $3, $4, $5, 'investigate', 'waiting', now() + interval '1 hour', $6) returning id`,
      [
        ws.id,
        objective.id,
        operator,
        pol.version,
        revHash,
        JSON.stringify({ waitingOnProviderId: registered.id }),
      ]
    )
  ).rows[0].id;
  await sql(
    `insert into agent_tasks (workspace_id, run_id, key, stage, position, status)
     values ($1, $2, 'contextual-evidence-intelligence', 'investigate', 1, 'pending')`,
    [ws.id, runId]
  );

  const walletId = (
    await sql(
      `insert into wallets (workspace_id, environment, network, address, role)
       values ($1, 'testnet', 'hedera-testnet', '0.0.6001', 'settlement') returning id`,
      [ws.id]
    )
  ).rows[0].id;
  const allocId = (
    await sql(
      `insert into capital_allocations (workspace_id, wallet_id, network, asset_id, amount, state, objective_id)
       values ($1, $2, 'hedera-testnet', '0.0.429274', 20000000, 'reserved', $3) returning id`,
      [ws.id, walletId, objective.id]
    )
  ).rows[0].id;

  const paymentId = (
    await sql(
      `insert into x402_payments (workspace_id, provider_id, objective_id, endpoint, scheme, network, asset, amount, pay_to, nonce, idempotency_key, status, expires_at)
       values ($1, $2, $3, 'https://ens.domains/oracle-v1', 'exact', 'unichain-sepolia', '0x0000000000000000000000000000000000000001', 120000, $4, 'nonce-1', 'idem-1', 'authorized', now() + interval '10 minutes')
       returning id`,
      [ws.id, registered.id, objective.id, oracleAccount.address.toLowerCase()]
    )
  ).rows[0].id;

  // Revoke provider -> deterministic downstream invalidation without mutating signed evidence_records
  const revoked = await ens.setProviderAuthorization(db, operator, ws.id, registered.id, {
    status: "revoked",
    reason: "Oracle signing key compromised",
  });

  assert.equal(revoked.provider.isRevoked, true);
  assert.equal(revoked.provider.effectiveStatus, "revoked");
  assert.equal(revoked.provider.authorizationStatus, "restricted");
  assert.equal(revoked.provider.revocationReason, "Oracle signing key compromised");
  assert.ok(revoked.provider.revokedAt);

  assert.deepEqual(revoked.invalidation?.invalidatedStrategyIds, [stratId]);
  assert.deepEqual(revoked.invalidation?.revokedAuthorizationIds, [authRowId]);
  assert.deepEqual(revoked.invalidation?.blockedRunIds, [runId]);
  assert.deepEqual(revoked.invalidation?.cancelledX402PaymentIds, [paymentId]);
  assert.deepEqual(revoked.invalidation?.releasedAllocationIds, [allocId]);
  assert.equal(revoked.invalidation?.historicalEvidencePreserved, true);

  // Payment destination & evidence recording fail closed after revocation
  await assert.rejects(
    ens.getAuthorizedProviderPaymentDestination(db, operator, ws.id, registered.id),
    { code: "forbidden" }
  );
  await assert.rejects(
    ens.recordVerifiedProviderEvidence(db, operator, ws.id, {
      providerId: registered.id,
      envelope: { ...evMeta, signature: evSig },
    }),
    { code: "forbidden" }
  );

  // Verify downstream DB state
  const stratAfter = (await sql("select verification, verified_at from strategies where id = $1", [stratId])).rows[0];
  assert.equal(stratAfter.verification, "failed");
  assert.equal(stratAfter.verified_at, null);

  const authAfter = (await sql("select revoked_at from authorizations where id = $1", [authRowId])).rows[0];
  assert.ok(authAfter.revoked_at);

  const runAfter = (await sql("select status, failure from agent_runs where id = $1", [runId])).rows[0];
  assert.equal(runAfter.status, "blocked");
  assert.equal(runAfter.failure.code, "provider_revoked");

  const taskAfter = (await sql("select status, error from agent_tasks where run_id = $1", [runId])).rows[0];
  assert.equal(taskAfter.status, "blocked");
  assert.equal(taskAfter.error.code, "provider_revoked");

  const allocAfter = (await sql("select state from capital_allocations where id = $1", [allocId])).rows[0];
  assert.equal(allocAfter.state, "released");

  const paymentAfter = (await sql("select status, error from x402_payments where id = $1", [paymentId])).rows[0];
  assert.equal(paymentAfter.status, "cancelled");

  // Historical signed evidence record MUST remain intact while evidence_validity reflects provider_revoked
  const evRow = (await sql("select * from evidence_records where id = $1", [savedEvidence.id])).rows[0];
  assert.equal(evRow.verification_status, "valid");
  assert.equal(evRow.provider_signature, evSig);
  assert.equal(evRow.content_hash, evHash);
  const validityRow = (await sql("select current_status from evidence_validity where id = $1", [savedEvidence.id])).rows[0];
  assert.equal(validityRow.current_status, "provider_revoked");

  // Audit record & monitoring condition created
  const auditRow = (
    await sql("select record_type, payload from audit_records where id = $1", [
      revoked.invalidation.auditRecordId,
    ])
  ).rows[0];
  assert.equal(auditRow.record_type, "independent_verification");
  assert.equal(auditRow.payload.eventType, "provider_revoked");
  assert.equal(auditRow.payload.historicalEvidencePreserved, true);

  const detail = await ens.getProviderWithEvidence(db, viewer, ws.id, registered.id);
  assert.equal(detail.provider.isRevoked, true);
  assert.equal(detail.evidence.length, 1);
  assert.equal(detail.evidence[0].currentStatus, "provider_revoked");
});

test("ENS binding change on refresh resets authorization to pending and status 'untrusted' revokes fail-closed", async () => {
  const initialSigner = privateKeyToAccount(generatePrivateKey()).address;
  const rotatedSigner = privateKeyToAccount(generatePrivateKey()).address;
  let currentSigner = initialSigner;

  const dynamicClient = {
    async getEnsAddress({ name }) {
      return name === "rotating-oracle.eth" ? currentSigner : null;
    },
    async getEnsName() {
      return "rotating-oracle.eth";
    },
    async getEnsResolver() {
      return "0x4976fb03C32e5B8cfe2b6cCB31c09Ba78EBaBa41";
    },
    async getEnsText({ key }) {
      return key === "com.axiom.endpoint" ? "https://ens.domains/rotating" : null;
    },
  };

  const prov = await ens.registerOrRefreshProvider(
    db,
    operator,
    ws.id,
    { ensName: "rotating-oracle.eth", maxPriceUsdc: "100000" },
    { client: dynamicClient }
  );
  await ens.setProviderAuthorization(db, approver, ws.id, prov.id, { status: "authorized" });

  // On-chain ENS address changes -> refresh MUST revoke/reset authorization to 'pending'
  currentSigner = rotatedSigner;
  const refreshed = await ens.refreshProviderEnsById(db, operator, ws.id, prov.id, {
    client: dynamicClient,
  });
  assert.equal(refreshed.resolvedAddress, rotatedSigner.toLowerCase());
  assert.equal(refreshed.authorizationStatus, "pending");
  await assert.rejects(
    ens.getAuthorizedProviderPaymentDestination(db, operator, ws.id, prov.id),
    { code: "forbidden" }
  );

  // Re-authorize, then transition to 'untrusted' -> sets revoked_at and fails closed
  await ens.setProviderAuthorization(db, approver, ws.id, prov.id, { status: "authorized" });
  const untrusted = await ens.setProviderAuthorization(db, approver, ws.id, prov.id, {
    status: "untrusted",
    reason: "Telemetry integrity alert",
  });
  assert.equal(untrusted.provider.isRevoked, true);
  assert.equal(untrusted.provider.authorizationStatus, "restricted");
  assert.equal(untrusted.provider.revocationReason, "Telemetry integrity alert");
  assert.ok(untrusted.invalidation?.auditRecordId);
  await assert.rejects(
    ens.getAuthorizedProviderPaymentDestination(db, operator, ws.id, prov.id),
    { code: "forbidden" }
  );
});

test("providers API routes enforce CSRF origin checks and authentication boundaries", async () => {
  const unauthGet = await providersRoute.GET(
    new Request(`https://axiom.test/api/workspaces/${ws.id}/providers`),
    { params: Promise.resolve({ id: ws.id }) }
  );
  assert.ok([401, 503].includes(unauthGet.status));

  const crossOriginPost = await providersRoute.POST(
    new Request(`https://axiom.test/api/workspaces/${ws.id}/providers`, {
      method: "POST",
      headers: { origin: "https://evil.example", "content-type": "application/json" },
      body: JSON.stringify({ ensName: "ens.eth" }),
    }),
    { params: Promise.resolve({ id: ws.id }) }
  );
  assert.equal(crossOriginPost.status, 403);

  const crossOriginPatch = await providerDetailRoute.PATCH(
    new Request(`https://axiom.test/api/workspaces/${ws.id}/providers/${ws.id}`, {
      method: "PATCH",
      headers: { origin: "https://evil.example", "content-type": "application/json" },
      body: JSON.stringify({ status: "revoked" }),
    }),
    { params: Promise.resolve({ id: ws.id, providerId: ws.id }) }
  );
  assert.equal(crossOriginPatch.status, 403);
});
