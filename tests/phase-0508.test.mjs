import assert from "node:assert/strict";
import test from "node:test";
import { PrivateKey } from "@hiero-ledger/sdk";
import { testDb } from "./helpers/pglite.mjs";
import { loadSource } from "./helpers/test-env.mjs";

const ecPriv = PrivateKey.generateECDSA();
const edPriv = PrivateKey.generateED25519();
const ecPriv2 = PrivateKey.generateECDSA();

Object.assign(process.env, {
  HEDERA_AGENT_EXECUTION: "testnet",
  HEDERA_OPERATOR_ID: "0.0.7001",
  HEDERA_OPERATOR_KEY: ecPriv.toStringDer(),
});
delete process.env.AXIOM_ENVIRONMENT;
delete process.env.UNISWAP_API_KEY;
delete process.env.X402_FACILITATOR_URL;
delete process.env.ENS_RPC_URL;
delete process.env.HCS_TOPIC_ID;

const store = await loadSource("src/lib/server/store.ts");
const agentIdentity = await loadSource("src/lib/server/agent-identity.ts");
const { ERC8004_REGISTRIES } = await loadSource("src/lib/networks.ts");
const { DEFAULT_FINANCIAL_POLICY } = await loadSource("src/lib/workspace-storage.ts");

const { db, sql } = await testDb();

const owner = await store.ensureUser(db, "supabase:0508-owner");
const operator = await store.ensureUser(db, "supabase:0508-operator");
const approver = await store.ensureUser(db, "supabase:0508-approver");
const viewer = await store.ensureUser(db, "supabase:0508-viewer");
const intruder = await store.ensureUser(db, "supabase:0508-intruder");

const policy = {
  ...DEFAULT_FINANCIAL_POLICY,
  allowedOperations: ["balance-read", "quote-discovery", "local-swap", "audit-anchor"],
  allowedNetworks: ["hedera"],
  maxIntelligenceBudgetUsdc: 2,
  maxCapitalExpenditureUsdc: 200,
};

const ws = await store.createWorkspace(db, owner, {
  name: "Phase 05.08 Testnet",
  environment: "testnet",
  settlementAccountId: "0.0.7001",
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy,
});

const demoWs = await store.createWorkspace(db, owner, {
  name: "Phase 05.08 Demo",
  environment: "demo",
  settlementAccountId: null,
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy,
});

await sql(
  "insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'operator'), ($1, $3, 'approver'), ($1, $4, 'viewer')",
  [ws.id, operator, approver, viewer]
);

await store.createWorkspace(db, intruder, {
  name: "Intruder Workspace",
  environment: "testnet",
  settlementAccountId: "0.0.7009",
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy,
});

test("HCS-14 UAID and DID generation is deterministic across Hedera and EIP-155 namespaces", () => {
  const digest = "a".repeat(64);
  const h1 = agentIdentity.buildHcs14Uaid({
    namespace: "hedera",
    network: "hedera-testnet",
    subjectId: "0.0.7001",
    manifestDigest: digest,
  });
  const h2 = agentIdentity.buildHcs14Uaid({
    namespace: "hedera",
    network: "testnet",
    subjectId: "0.0.7001",
    manifestDigest: digest.toUpperCase(),
  });
  assert.equal(h1.did, "did:hedera:testnet:0.0.7001");
  assert.equal(h1.uaid, `uaid:did:hedera:testnet:0.0.7001;hash=${"a".repeat(16)}`);
  assert.deepEqual(h1, h2);

  const e1 = agentIdentity.buildHcs14Uaid({
    namespace: "eip155",
    network: "130",
    subjectId: "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432",
    manifestDigest: digest,
  });
  const e2 = agentIdentity.buildHcs14Uaid({
    namespace: "eip155",
    network: "unichain-mainnet",
    subjectId: "0x8004a169fb4a3325136eb29fa0ceb6d2e539a432",
    manifestDigest: digest,
  });
  assert.equal(e1.did, "did:pkh:eip155:130:0x8004a169fb4a3325136eb29fa0ceb6d2e539a432");
  assert.equal(
    e1.uaid,
    `uaid:did:eip155:130:0x8004a169fb4a3325136eb29fa0ceb6d2e539a432;hash=${"a".repeat(16)}`
  );
  assert.deepEqual(e1, e2);

  assert.throws(
    () =>
      agentIdentity.buildHcs14Uaid({
        namespace: "hedera",
        network: "hedera-testnet",
        subjectId: "0.0.7001",
        manifestDigest: "not-a-sha256",
      }),
    /64-character SHA-256/
  );
});

test("canonical capability manifest enforces authority boundary and deterministic SHA-256 digest", () => {
  const claimA = {
    capabilityId: "hedera",
    status: "configured",
    networks: ["hedera-testnet"],
    mutation: true,
    requiresAuthorization: true,
    detail: "Testnet agent configured.",
  };
  const claimB = {
    capabilityId: "ens",
    status: "available",
    networks: [],
    mutation: false,
    requiresAuthorization: false,
    detail: "ENS lookup ready.",
  };

  const m1 = agentIdentity.buildCanonicalCapabilityManifest({
    workspaceId: ws.id,
    environment: "testnet",
    claims: [claimA, claimB],
  });
  const m2 = agentIdentity.buildCanonicalCapabilityManifest({
    workspaceId: ws.id,
    environment: "testnet",
    claims: [claimB, claimA],
  });

  assert.equal(m1.manifestDigest, m2.manifestDigest);
  assert.match(m1.manifestDigest, /^[0-9a-f]{64}$/);
  assert.equal(m1.authorityBoundary.canSignTreasuryFunds, false);
  assert.equal(m1.authorityBoundary.canBypassPolicy, false);
  assert.equal(m1.authorityBoundary.canBypassHumanApproval, false);
  assert.equal(m1.authorityBoundary.spendingAuthorityModel, "explicit_workspace_policy_and_approval");
  assert.equal(m1.authorityBoundary.identityProves, "capability_and_provenance_only");
  assert.deepEqual(m1.manifest.authorityBoundary, m1.authorityBoundary);
});

test("raw private keys, PEM blocks, mnemonics, and secret tokens are rejected fail-closed", async () => {
  const badCommitments = [
    ecPriv.toStringDer(),
    edPriv.toStringDer(),
    `0x${"ab".repeat(32)}`, // 32-byte EVM private key
    "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC\n-----END PRIVATE KEY-----",
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    "xprv9s21ZrQH143K3QTDL4LXw2F7HEK3wJUD2nW2nRk4stbPy6cq3jPPqjiChkVvvNKmPGJxWUtg6LnF5kejMRNNU3TGtRBeJgk33yuGBxrMPHi",
    "sk_live_51N9x8s2abc1234567890",
    "not-a-valid-key",
    "",
  ];

  for (const secret of badCommitments) {
    assert.throws(
      () => agentIdentity.validatePublicKeyCommitment(secret),
      (err) => err?.code === "invalid",
      `Expected secret/invalid input to be rejected: ${secret.slice(0, 24)}`
    );
    await assert.rejects(
      agentIdentity.registerOrVerifyAgentIdentity(db, owner, ws.id, {
        publicKeyCommitment: secret,
      }),
      (err) => err?.code === "invalid"
    );
  }

  // Valid public commitments succeed validation.
  const validCommitments = [
    ecPriv.publicKey.toStringDer(),
    edPriv.publicKey.toStringDer(),
    ecPriv.publicKey.toStringRaw(),
    `0x${ecPriv.publicKey.toEvmAddress()}`,
    `sha256:${"f".repeat(64)}`,
  ];
  for (const pub of validCommitments) {
    const validated = agentIdentity.validatePublicKeyCommitment(pub);
    assert.ok(validated.commitment.length > 0);
    assert.match(validated.fingerprint, /^[0-9a-f]{64}$/);
  }
});

test("workspace identity registration, capability claims, HCS optional anchoring, rotation, revocation, and RBAC", async () => {
  // Viewer and outsider cannot register.
  await assert.rejects(
    agentIdentity.registerOrVerifyAgentIdentity(db, viewer, ws.id, {
      publicKeyCommitment: ecPriv.publicKey.toStringDer(),
    }),
    (err) => err?.code === "forbidden"
  );
  await assert.rejects(
    agentIdentity.registerOrVerifyAgentIdentity(db, intruder, ws.id, {
      publicKeyCommitment: ecPriv.publicKey.toStringDer(),
    }),
    (err) => err?.code === "forbidden"
  );

  // Environment mismatch fails closed.
  await assert.rejects(
    agentIdentity.registerOrVerifyAgentIdentity(db, owner, demoWs.id, {
      publicKeyCommitment: ecPriv.publicKey.toStringDer(),
      environment: "mainnet",
    }),
    /does not match workspace environment/
  );

  // Operator (WRITERS) can register with mocked funded HCS audit service.
  const mockHcsService = {
    async hcsCapabilities() {
      return [
        {
          id: "hedera.hcs.audit_anchor",
          networks: ["hedera-testnet"],
          inputs: ["recordId"],
          assets: ["HBAR"],
          credentials: ["HEDERA_OPERATOR_ID"],
          signing: "wallet_or_testnet_agent",
          mutation: true,
          verification: "Mirror Node",
          limitations: "Testnet",
          status: "configured",
          detail: "HCS testnet submitter configured.",
        },
      ];
    },
    async anchorAuditRecord() {
      throw new Error("unused");
    },
    async submitCustomHcsMessage(network, topicId) {
      return {
        topicId,
        transactionId: `0.0.7001@${Math.floor(Date.now() / 1000)}.000000001`,
        sequenceNumber: "42",
        consensusTimestamp: `${Math.floor(Date.now() / 1000)}.000000001`,
        messageHash: "c".repeat(64),
        mirrorVerified: true,
        explorerUrl: `https://hashscan.io/${network}/topic/${topicId}`,
        anchoredAt: new Date().toISOString(),
      };
    },
  };

  const reg1 = await agentIdentity.registerOrVerifyAgentIdentity(db, operator, ws.id, {
    publicKeyCommitment: ecPriv.publicKey.toStringDer(),
    profileLabel: "Primary Treasury Agent",
    hcsTopicId: "0.0.990011",
    hcsService: mockHcsService,
  });

  assert.equal(reg1.identity.status, "active");
  assert.equal(reg1.identity.registrationState, "hcs_anchored");
  assert.equal(reg1.identity.hcsTopicId, "0.0.990011");
  assert.equal(reg1.identity.hcsSequenceNumber, "42");
  assert.equal(reg1.authorityBoundary.canSignTreasuryFunds, false);
  assert.equal(reg1.identity.capabilityManifest.authorityBoundary.canSignTreasuryFunds, false);

  // Active identity capability verification ALWAYS keeps grantsSpendingAuthority === false.
  const hederaVerify = agentIdentity.verifyAgentCapabilityClaim(reg1.identity, "hedera");
  assert.equal(hederaVerify.allowedIdentity, true);
  assert.equal(hederaVerify.verifiedCapability, true);
  assert.equal(hederaVerify.grantsSpendingAuthority, false);

  // USDT0 is unsupported on testnet, X402 is unavailable without facilitator URL -> verifiedCapability must be false!
  const usdt0Verify = agentIdentity.verifyAgentCapabilityClaim(reg1.identity, "usdt0");
  assert.equal(usdt0Verify.allowedIdentity, true);
  assert.equal(usdt0Verify.verifiedCapability, false);
  assert.equal(usdt0Verify.grantsSpendingAuthority, false);

  const x402Verify = agentIdentity.verifyAgentCapabilityClaim(reg1.identity, "x402");
  assert.equal(x402Verify.allowedIdentity, true);
  assert.equal(x402Verify.verifiedCapability, false);
  assert.equal(x402Verify.grantsSpendingAuthority, false);

  // Tampered manifest fails verification fail-closed.
  const tampered = {
    ...reg1.identity,
    capabilityManifest: { ...reg1.identity.capabilityManifest, tampered: true },
  };
  const tamperedVerify = agentIdentity.verifyAgentCapabilityClaim(tampered, "hedera");
  assert.equal(tamperedVerify.allowedIdentity, false);
  assert.equal(tamperedVerify.verifiedCapability, false);
  assert.equal(tamperedVerify.grantsSpendingAuthority, false);

  // Operator cannot rotate or revoke (APPROVERS required).
  await assert.rejects(
    agentIdentity.rotateOrRevokeAgentIdentity(db, operator, ws.id, reg1.identity.id, {
      action: "rotate",
      newPublicKeyCommitment: ecPriv2.publicKey.toStringDer(),
    }),
    (err) => err?.code === "forbidden"
  );

  // Rotating to identical commitment is rejected.
  await assert.rejects(
    agentIdentity.rotateOrRevokeAgentIdentity(db, approver, ws.id, reg1.identity.id, {
      action: "rotate",
      newPublicKeyCommitment: ecPriv.publicKey.toStringDer(),
    }),
    (err) => err?.code === "invalid"
  );

  // Approver rotates key -> old becomes 'rotated', new becomes 'active' linked via rotatedFromId.
  const rotated = await agentIdentity.rotateOrRevokeAgentIdentity(db, approver, ws.id, reg1.identity.id, {
    action: "rotate",
    newPublicKeyCommitment: ecPriv2.publicKey.toStringDer(),
    reason: "Scheduled quarterly key rotation",
  });

  assert.equal(rotated.previousIdentity.status, "rotated");
  assert.ok(rotated.previousIdentity.revokedAt !== null);
  assert.equal(rotated.identity.status, "active");
  assert.equal(rotated.identity.rotatedFromId, reg1.identity.id);
  assert.notEqual(rotated.identity.hcs14Uaid, reg1.identity.hcs14Uaid);
  assert.notEqual(rotated.identity.manifestHash, reg1.identity.manifestHash);

  // Old rotated identity is blocked from capability verification.
  const oldCheck = agentIdentity.verifyAgentCapabilityClaim(rotated.previousIdentity, "hedera");
  assert.equal(oldCheck.allowedIdentity, false);
  assert.equal(oldCheck.verifiedCapability, false);
  assert.equal(oldCheck.grantsSpendingAuthority, false);

  // New rotated identity passes capability verification while still granting zero spending authority.
  const newCheck = agentIdentity.verifyAgentCapabilityClaim(rotated.identity, "hedera");
  assert.equal(newCheck.allowedIdentity, true);
  assert.equal(newCheck.verifiedCapability, true);
  assert.equal(newCheck.grantsSpendingAuthority, false);

  // Revoke the new active identity -> subsequent capability checks return false!
  const revoked = await agentIdentity.rotateOrRevokeAgentIdentity(db, owner, ws.id, rotated.identity.id, {
    action: "revoke",
    reason: "Compromise drill revocation",
  });
  assert.equal(revoked.identity.status, "revoked");
  assert.ok(revoked.identity.revokedAt !== null);
  assert.equal(revoked.identity.revocationReason, "Compromise drill revocation");

  const revokedCheck = agentIdentity.verifyAgentCapabilityClaim(revoked.identity, "hedera");
  assert.equal(revokedCheck.allowedIdentity, false);
  assert.equal(revokedCheck.verifiedCapability, false);
  assert.equal(revokedCheck.grantsSpendingAuthority, false);

  // Double-revoking fails cleanly with conflict.
  await assert.rejects(
    agentIdentity.rotateOrRevokeAgentIdentity(db, owner, ws.id, revoked.identity.id, { action: "revoke" }),
    (err) => err?.code === "conflict"
  );

  // List under RLS + verify audit trail recorded all 3 lifecycle events.
  const listed = await agentIdentity.listAgentIdentities(db, viewer, ws.id);
  assert.equal(listed.identities.length, 2);
  assert.equal(listed.activeIdentity, null);
  assert.equal(listed.authorityBoundary.canSignTreasuryFunds, false);

  const audits = (
    await sql("select record_type, payload from audit_records where workspace_id = $1 order by sequence", [ws.id])
  ).rows;
  assert.deepEqual(
    audits.map((a) => a.payload.event),
    ["agent_identity_registered", "agent_identity_rotated", "agent_identity_revoked"]
  );
  assert.ok(audits.every((a) => a.record_type === "independent_verification"));
});

test("inspectErc8004Registries rejects SSRF/unsafe RPC URLs and invalid token IDs fail-closed", async () => {
  await assert.rejects(
    agentIdentity.inspectErc8004Registries({ network: "mainnet", rpcUrl: "http://ethereum-rpc.publicnode.com" }),
    /HTTPS/
  );
  await assert.rejects(
    agentIdentity.inspectErc8004Registries({ network: "mainnet", rpcUrl: "https://localhost:8545" }),
    /SSRF/
  );
  await assert.rejects(
    agentIdentity.inspectErc8004Registries({ network: "mainnet", rpcUrl: "https://169.254.169.254/latest" }),
    /SSRF/
  );
  await assert.rejects(
    agentIdentity.inspectErc8004Registries({ network: "mainnet", agentTokenId: "-5" }),
    /integer/
  );
});

test("live read-only ERC-8004 inspection reads Ethereum Mainnet IdentityRegistry & ReputationRegistry", async () => {
  const res = await agentIdentity.inspectErc8004Registries({
    network: "mainnet",
    agentTokenId: "1",
  });

  assert.equal(res.erc8004Status, "draft_erc8004_live_registry");
  assert.match(res.standardNotice, /Draft/i);
  assert.equal(res.network, "mainnet");
  assert.equal(res.chainId, 1);
  assert.equal(res.reachable, true);

  assert.equal(res.identityRegistry.address.toLowerCase(), ERC8004_REGISTRIES.mainnet.identityRegistry.toLowerCase());
  assert.equal(res.identityRegistry.bytecodePresent, true);
  assert.equal(res.identityRegistry.name, "AgentIdentity");
  assert.equal(res.identityRegistry.symbol, "AGENT");

  assert.equal(res.reputationRegistry.address.toLowerCase(), ERC8004_REGISTRIES.mainnet.reputationRegistry.toLowerCase());
  assert.equal(res.reputationRegistry.bytecodePresent, true);
  assert.equal(
    res.reputationRegistry.linkedIdentityRegistry?.toLowerCase(),
    ERC8004_REGISTRIES.mainnet.identityRegistry.toLowerCase()
  );

  assert.equal(res.validationRegistry.address, null);
  assert.equal(res.validationRegistry.deployed, false);

  assert.equal(res.tokenInspection?.tokenId, "1");
  assert.equal(res.tokenInspection?.exists, true);
  assert.match(res.tokenInspection?.owner ?? "", /^0x[0-9a-fA-F]{40}$/);

  // Nonexistent token ID must not throw; returns exists: false cleanly.
  const missing = await agentIdentity.inspectErc8004Registries({
    network: "mainnet",
    agentTokenId: "999999999999999",
  });
  assert.equal(missing.erc8004Status, "draft_erc8004_live_registry");
  assert.equal(missing.tokenInspection?.tokenId, "999999999999999");
  assert.equal(missing.tokenInspection?.exists, false);
  assert.equal(missing.tokenInspection?.owner, null);

  // Registering with a nonexistent ERC-8004 token ID fails closed with not_found;
  // registering with live token #1 persists verified ERC-8004 provenance with zero spending authority.
  await assert.rejects(
    agentIdentity.registerOrVerifyAgentIdentity(db, owner, ws.id, {
      publicKeyCommitment: edPriv.publicKey.toStringDer(),
      erc8004Network: "mainnet",
      erc8004TokenId: "999999999999999",
    }),
    (err) => err?.code === "not_found"
  );

  const regErc = await agentIdentity.registerOrVerifyAgentIdentity(db, owner, ws.id, {
    publicKeyCommitment: edPriv.publicKey.toStringDer(),
    profileLabel: "ERC-8004 Linked Agent",
    erc8004Network: "mainnet",
    erc8004TokenId: "1",
  });
  assert.equal(regErc.identity.registrationState, "erc8004_registered");
  assert.equal(regErc.identity.erc8004ChainId, 1);
  assert.equal(
    regErc.identity.erc8004Registry?.toLowerCase(),
    ERC8004_REGISTRIES.mainnet.identityRegistry.toLowerCase()
  );
  assert.equal(regErc.identity.erc8004AgentId, "1");
  assert.equal(regErc.erc8004?.erc8004Status, "draft_erc8004_live_registry");
  assert.equal(regErc.authorityBoundary.canSignTreasuryFunds, false);
});
