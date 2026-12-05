import assert from "node:assert/strict";
import test from "node:test";
import { PrivateKey } from "@hiero-ledger/sdk";
import { asApp, testDb } from "./helpers/pglite.mjs";
import { loadSource } from "./helpers/test-env.mjs";

const store = await loadSource("src/lib/server/store.ts");
const treasury = await loadSource("src/lib/server/treasury.ts");
const api = await loadSource("src/lib/server/api.ts");
const authMod = await loadSource("src/lib/server/auth.ts");
const { HEDERA_NETWORKS } = await loadSource("src/lib/networks.ts");
const {
  DEFAULT_FINANCIAL_POLICY,
  purgeAuthenticatedLocalSessionData,
  upsertWorkspace,
  getWorkspacesSnapshot,
} = await loadSource("src/lib/workspace-storage.ts");
const {
  saveStoredObjective,
  getAllObjectivesSnapshot,
} = await loadSource("src/lib/objectives.ts");
const {
  saveStoredObligation,
  getAllStoredObligationsSnapshot,
} = await loadSource("src/lib/treasury-management.ts");

const { db, sql } = await testDb();
const owner = await store.ensureUser(db, "supabase:p404-owner");
const operator = await store.ensureUser(db, "supabase:p404-operator");
const viewer = await store.ensureUser(db, "supabase:p404-viewer");
const intruder = await store.ensureUser(db, "supabase:p404-intruder");

const edKey = PrivateKey.generateED25519();
const keyOf = (k) => async () => ({
  _type: "ED25519",
  key: k.publicKey.toStringRaw(),
});
const signMsg = (k, message) =>
  Buffer.from(
    k.sign(Buffer.from(`\x19Hedera Signed Message:\n${message.length}${message}`))
  ).toString("hex");

async function verifyHederaWallet(userId, accountId, key = edKey) {
  const challenge = await store.createWalletChallenge(db, userId, {
    network: "hedera-testnet",
    accountId,
    domain: "axiom.test",
  });
  return store.verifyWalletChallenge(
    db,
    userId,
    { challengeId: challenge.id, signature: signMsg(key, challenge.message) },
    keyOf(key)
  );
}

async function withMockedFetch(handler, fn) {
  const prev = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    return handler(url, init);
  };
  try {
    return await fn();
  } finally {
    globalThis.fetch = prev;
  }
}

function futureIso(minutes = 30) {
  return new Date(Date.now() + minutes * 60_000).toISOString();
}

function validConstraints(overrides = {}) {
  return {
    maxExecutionCostUsdc: 5,
    maxIntelligenceBudgetUsdc: 1,
    maxCapitalExpenditureUsdc: 100,
    maxSlippageBps: 50,
    minTreasuryReserveUsdc: 10,
    allowCrossChainFunding: false,
    requireHumanApproval: true,
    allowedFundingSources: ["hedera_local"],
    allowedFundingNetworks: ["hedera"],
    allowedFundingAssets: ["USDC"],
    executionRestrictions: "",
    ...overrides,
  };
}

function makeMirrorAndRpcHandler({
  hederaHbarTinybars = 100_000_000,
  hederaUsdcUnits = 50_000_000,
  unichainEthWei = BigInt("200000000000000000"),
  unichainUsdcUnits = BigInt(25_000_000),
  failHedera = false,
  failUnichain = false,
} = {}) {
  const usdcTokenId = HEDERA_NETWORKS.testnet.usdcAsset.identifier;
  return async (url, init) => {
    if (url.includes("/api/v1/accounts/")) {
      if (failHedera) {
        return new Response("upstream unavailable", { status: 503 });
      }
      if (url.includes("/tokens")) {
        return Response.json({
          tokens: [{ token_id: usdcTokenId, balance: hederaUsdcUnits }],
        });
      }
      return Response.json({
        account: "0.0.5001",
        evm_address: "0x0000000000000000000000000000000000005001",
        balance: { balance: hederaHbarTinybars },
      });
    }
    if (url.includes("/api/v1/transactions")) {
      return Response.json({ transactions: [] });
    }
    if (failUnichain) {
      return new Response("rpc unavailable", { status: 503 });
    }
    const raw = init?.body ? JSON.parse(String(init.body)) : {};
    const calls = Array.isArray(raw) ? raw : [raw];
    const results = calls.map((c) => {
      if (c.method === "eth_getBalance") {
        return { jsonrpc: "2.0", id: c.id, result: `0x${unichainEthWei.toString(16)}` };
      }
      return {
        jsonrpc: "2.0",
        id: c.id,
        result: `0x${unichainUsdcUnits.toString(16).padStart(64, "0")}`,
      };
    });
    return Response.json(Array.isArray(raw) ? results : results[0]);
  };
}

await verifyHederaWallet(owner, "0.0.5001");
const basePolicy = {
  ...DEFAULT_FINANCIAL_POLICY,
  maxPerOperationUsdc: 25,
  maxDailySpendUsdc: 250,
  maxCapitalExpenditureUsdc: 200,
  maxExecutionCostUsdc: 10,
  maxIntelligenceBudgetUsdc: 2,
  minTreasuryReserveUsdc: 10,
  maxSlippageBps: 75,
  requireHumanApproval: true,
  allowCrossChainFunding: false,
  delegatedExecutionRequested: false,
};

const ws = await store.createWorkspace(db, owner, {
  name: "Phase 04.04 Treasury",
  environment: "testnet",
  settlementAccountId: "0.0.5001",
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy: basePolicy,
});
await sql("insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'operator'), ($1, $3, 'viewer')", [
  ws.id,
  operator,
  viewer,
]);
const settlementWallet = await store.addWorkspaceWallet(db, owner, ws.id, {
  network: "hedera-testnet",
  address: "0.0.5001",
  role: "settlement",
});
const unichainWallet = await store.addWorkspaceWallet(db, owner, ws.id, {
  network: "unichain-sepolia",
  address: "0x1111111111111111111111111111111111111111",
  role: "read_only",
});

test("balance observation persists asset_snapshots + audit hash, computes exact BigInt math, handles unavailable & stale", async () => {
  // Missing snapshots -> unavailable, never fabricated zero
  const unavailable = await treasury.buildWorkspaceTreasurySummary(db, owner, ws.id);
  assert.equal(unavailable.metrics.observedSettlementBalance, null);
  assert.equal(unavailable.metrics.availableSettlementLiquidity, null);
  assert.equal(unavailable.calculationInputs.observationStatus, "unavailable");

  // Upstream failure on both chains records error and keeps null (unavailable)
  await withMockedFetch(makeMirrorAndRpcHandler({ failHedera: true, failUnichain: true }), async () => {
    const bothFailed = await treasury.refreshWorkspaceBalances(db, owner, ws.id);
    assert.ok(bothFailed.observationErrors.length >= 2);
    assert.equal(bothFailed.summary.metrics.observedSettlementBalance, null);
    assert.equal(bothFailed.summary.calculationInputs.observationStatus, "unavailable");
  });

  // Upstream failure on Hedera while Unichain succeeds -> partial status, settlement still null (never zero)
  await withMockedFetch(makeMirrorAndRpcHandler({ failHedera: true }), async () => {
    const failed = await treasury.refreshWorkspaceBalances(db, owner, ws.id);
    assert.ok(failed.observationErrors.length > 0);
    assert.equal(failed.summary.metrics.observedSettlementBalance, null);
    assert.equal(failed.summary.calculationInputs.observationStatus, "partial");
  });

  // Live query records authoritative Mirror + Unichain snapshots; Hedera liquidity is NOT inflated by Unichain
  await withMockedFetch(makeMirrorAndRpcHandler(), async () => {
    const res = await treasury.refreshWorkspaceBalances(db, owner, ws.id);
    assert.equal(res.snapshotsRecorded, 4);
    assert.equal(res.observationErrors.length, 0);
    assert.equal(res.summary.metrics.observedSettlementBalance, "50000000");
    assert.equal(res.summary.metrics.availableSettlementLiquidity, "50000000");
    assert.equal(res.summary.metrics.externalLiquidityUsd, "25.000000");
    assert.equal(res.summary.metrics.totalValuationUsd, "75.000000");
    assert.equal(res.summary.metrics.valuationPartial, true);
    assert.equal(res.summary.calculationInputs.observationStatus, "ready");
    assert.equal(res.summary.metrics.settlementBalanceStale, false);
  });

  const auditCount = (
    await sql("select count(*)::int as n from audit_records where workspace_id = $1 and record_type = 'financial_state_snapshot'", [
      ws.id,
    ])
  ).rows[0].n;
  assert.equal(auditCount, 2);

  // Stale threshold (>5 min) is flagged deterministically without hiding observed amounts
  const staleCheck = await treasury.buildWorkspaceTreasurySummary(db, owner, ws.id, {
    nowMs: Date.now() + 6 * 60_000,
  });
  assert.equal(staleCheck.calculationInputs.observationStatus, "stale");
  assert.equal(staleCheck.metrics.settlementBalanceStale, true);
});

test("deterministic summary avoids double counting obligation-backed allocations", async () => {
  const obl1 = await store.createObligation(db, owner, ws.id, {
    name: "Settlement Tranche A",
    asset: "USDC",
    amount: "30000000",
    destinationAccountId: "0.0.5001",
    deadline: futureIso(45),
  });
  const obj = await store.createObjective(db, owner, ws.id, {
    name: "Shortfall Coverage",
    destinationAccountId: "0.0.5001",
    asset: "USDC",
    targetAmount: "40000000",
    deadline: futureIso(40),
    constraints: validConstraints(),
  });

  const usdcAssetId = HEDERA_NETWORKS.testnet.usdcAsset.identifier;
  // Obligation-backed reservation must NOT be double counted against obligations total
  await store.reserveCapital(db, owner, ws.id, {
    walletId: settlementWallet.id,
    assetId: usdcAssetId,
    amount: "30000000",
    obligationId: obl1.id,
  });
  // Unlinked reservation reduces available settlement liquidity (without double counting obligation)
  await store.reserveCapital(db, owner, ws.id, {
    walletId: settlementWallet.id,
    assetId: usdcAssetId,
    amount: "2000000",
    objectiveId: obj.id,
  });

  const summaryA = await treasury.buildWorkspaceTreasurySummary(db, owner, ws.id);
  assert.equal(summaryA.metrics.reservedCapital, "32000000");
  assert.equal(summaryA.metrics.availableSettlementLiquidity, "18000000");
  assert.equal(summaryA.metrics.outstandingObligationsTotal, "30000000");
  assert.equal(summaryA.metrics.projectedShortfall, "0");

  // Adding a second 60 USDC obligation creates 42 USDC net gap against 48 USDC available liquidity
  const obl2 = await store.createObligation(db, owner, ws.id, {
    name: "Settlement Tranche B",
    asset: "USDC",
    amount: "60000000",
    destinationAccountId: "0.0.5001",
    deadline: futureIso(60),
    objectiveId: obj.id,
  });
  const summaryB = await treasury.buildWorkspaceTreasurySummary(db, owner, ws.id);
  assert.equal(summaryB.metrics.outstandingObligationsTotal, "90000000");
  assert.equal(summaryB.metrics.projectedShortfall, "42000000");

  // Cleanup reservations/obligations/objectives created in this test cleanly
  await store.updateObligation(db, owner, ws.id, obl2.id, { status: "cancelled" });
  await store.updateObligation(db, owner, ws.id, obl1.id, { status: "cancelled" });
  await store.updateObjective(db, owner, ws.id, obj.id, { status: "cancelled" });
  await sql("update capital_allocations set state = 'released' where workspace_id = $1", [ws.id]);
});

test("wallet ownership rules, promotion, disabling preserving history, and conflict when holding funds", async () => {
  await assert.rejects(
    store.addWorkspaceWallet(db, owner, ws.id, {
      network: "hedera-testnet",
      address: "0.0.9901",
      role: "funding",
    }),
    { code: "forbidden" }
  );

  await assert.rejects(
    store.addWorkspaceWallet(db, owner, ws.id, {
      network: "hedera-mainnet",
      address: "0.0.9901",
      role: "read_only",
    }),
    { code: "invalid" }
  );

  const roHedera = await store.addWorkspaceWallet(db, owner, ws.id, {
    network: "hedera-testnet",
    address: "0.0.9902",
    role: "read_only",
    label: "Reserve Watch",
  });
  assert.equal(roHedera.ownershipVerifiedAt, null);

  await assert.rejects(
    store.updateWorkspaceWallet(db, owner, ws.id, roHedera.id, { role: "funding" }),
    { code: "forbidden" }
  );

  await verifyHederaWallet(owner, "0.0.9902");
  const promoted = await store.updateWorkspaceWallet(db, owner, ws.id, roHedera.id, {
    role: "funding",
    label: "Verified Funder",
  });
  assert.equal(promoted.role, "funding");
  assert.ok(promoted.ownershipVerifiedAt);

  // Disabling unused unichain wallet succeeds and keeps snapshots intact
  const disabledUni = await store.updateWorkspaceWallet(db, owner, ws.id, unichainWallet.id, {
    disabled: true,
  });
  assert.ok(disabledUni.disabledAt);
  const retainedSnaps = (
    await sql("select count(*)::int as n from asset_snapshots where wallet_id = $1", [unichainWallet.id])
  ).rows[0].n;
  assert.equal(retainedSnaps, 4);

  // Cleanly disable test funding wallet so workspace settlement observations remain complete
  await store.updateWorkspaceWallet(db, owner, ws.id, promoted.id, { disabled: true });

  // Re-adding reactivates without creating duplicate rows
  const reactivatedUni = await store.addWorkspaceWallet(db, owner, ws.id, {
    network: "unichain-sepolia",
    address: "0x1111111111111111111111111111111111111111",
    role: "read_only",
  });
  assert.equal(reactivatedUni.id, unichainWallet.id);
  assert.equal(reactivatedUni.disabledAt, null);

  // Wallet with active allocation cannot be disabled
  const holdObl = await store.createObligation(db, owner, ws.id, {
    name: "Hold Obligation",
    asset: "USDC",
    amount: "1000000",
    destinationAccountId: "0.0.5001",
    deadline: futureIso(20),
  });
  await store.reserveCapital(db, owner, ws.id, {
    walletId: settlementWallet.id,
    assetId: HEDERA_NETWORKS.testnet.usdcAsset.identifier,
    amount: "1000000",
    obligationId: holdObl.id,
  });
  await assert.rejects(
    store.updateWorkspaceWallet(db, owner, ws.id, settlementWallet.id, { disabled: true }),
    { code: "conflict" }
  );
  await store.updateObligation(db, owner, ws.id, holdObl.id, { status: "cancelled" });
  await sql("update capital_allocations set state = 'released' where workspace_id = $1", [ws.id]);
});

test("obligations CRUD validates inputs and rejects manual settled status", async () => {
  await assert.rejects(
    store.createObligation(db, owner, ws.id, {
      name: "Bad ID",
      asset: "USDC",
      amount: "1000000",
      destinationAccountId: "not-hedera",
      deadline: futureIso(30),
    }),
    { code: "invalid" }
  );
  await assert.rejects(
    store.createObligation(db, owner, ws.id, {
      name: "Expired",
      asset: "USDC",
      amount: "1000000",
      destinationAccountId: "0.0.5001",
      deadline: new Date(Date.now() - 60_000).toISOString(),
    }),
    { code: "invalid" }
  );

  const created = await store.createObligation(db, operator, ws.id, {
    name: "Vendor A",
    asset: "USDC",
    amount: "15000000",
    destinationAccountId: "0.0.5001",
    deadline: futureIso(90),
  });
  const edited = await store.updateObligation(db, operator, ws.id, created.id, {
    amount: "18000000",
  });
  assert.equal(edited.amount, "18000000");

  await assert.rejects(
    store.updateObligation(db, owner, ws.id, created.id, { status: "settled" }),
    { code: "conflict" }
  );

  const cancelled = await store.updateObligation(db, owner, ws.id, created.id, { status: "cancelled" });
  assert.equal(cancelled.status, "cancelled");
  await assert.rejects(
    store.updateObligation(db, owner, ws.id, created.id, { name: "Reopen" }),
    { code: "conflict" }
  );
});

test("objectives enforce workspace policy (even with NL prompt), block duplicates, and invalidate approvals/strategies on edit", async () => {
  // NL prompt specifying cross-chain / high CapEx cannot bypass workspace limits
  await assert.rejects(
    store.createObjective(
      db,
      owner,
      ws.id,
      {
        prompt: "I need 500 USDC on Hedera in 10 minutes",
        name: "Over Limit Prompt",
        destinationAccountId: "0.0.5001",
        asset: "USDC",
        targetAmount: "10000000",
        deadline: futureIso(20),
        constraints: validConstraints({ maxCapitalExpenditureUsdc: 500 }),
      },
      { recordAudit: true, prompt: "I need 500 USDC on Hedera in 10 minutes" }
    ),
    { code: "invalid" }
  );

  // Additional amount interpretation preserves delta semantics in objective + shortfall
  const deadline = futureIso(35);
  const additional = await store.createObjective(
    db,
    owner,
    ws.id,
    {
      name: "Additional Liquidity",
      destinationAccountId: "0.0.5001",
      asset: "USDC",
      targetAmount: "10000000",
      amountInterpretation: "additional_amount",
      deadline,
      constraints: validConstraints(),
    },
    { recordAudit: true }
  );
  assert.equal(additional.targetAmount, "10000000");
  const addSummary = await treasury.buildWorkspaceTreasurySummary(db, owner, ws.id);
  assert.equal(addSummary.metrics.objectiveShortfalls[additional.id], "10000000");

  // Duplicate active objective (same name/asset/amount/deadline minute) -> conflict (409)
  await assert.rejects(
    store.createObjective(db, owner, ws.id, {
      name: "Additional Liquidity",
      destinationAccountId: "0.0.5001",
      asset: "USDC",
      targetAmount: "10000000",
      deadline,
      constraints: validConstraints(),
    }),
    { code: "conflict" }
  );

  // Simulate downstream verified strategy & active authorization and verify edit invalidates both
  const stratRow = (
    await sql(
      `insert into strategies (workspace_id, objective_id, category, allocations, operations, estimated_settlement, estimated_cost_usdc,
         verification, verified_at)
       values ($1, $2, 'hedera_local', '[]'::jsonb, '[]'::jsonb, 10000000, 100000, 'passed', now()) returning id`,
      [ws.id, additional.id]
    )
  ).rows[0];
  const pol = (await store.listPolicyVersions(db, owner, ws.id))[0];
  const authRow = (
    await sql(
      `insert into authorizations (workspace_id, policy_id, objective_id, strategy_id, approved_operations,
         max_amount_usdc, authorized_by, reference, expires_at)
       values ($1, $2, $3, $4, array['settlement-transfer']::text[], 1000000, $5, 'auth-ref-1', now() + interval '1 hour') returning id`,
      [ws.id, pol.id, additional.id, stratRow.id, owner]
    )
  ).rows[0];

  await store.updateObjective(
    db,
    owner,
    ws.id,
    additional.id,
    { targetAmount: "65000000" },
    { recordAudit: true }
  );

  const stratRowAfter = (await sql("select verification, verified_at from strategies where id = $1", [stratRow.id])).rows[0];
  const authRevoked = (await sql("select revoked_at from authorizations where id = $1", [authRow.id])).rows[0].revoked_at;
  assert.equal(stratRowAfter.verification, "failed");
  assert.equal(stratRowAfter.verified_at, null);
  assert.ok(authRevoked);

  // Direct jump from created -> executing or completed is rejected cleanly
  await assert.rejects(
    store.updateObjective(db, owner, ws.id, additional.id, { status: "executing" }),
    { code: "conflict" }
  );
  await store.updateObjective(db, owner, ws.id, additional.id, { status: "cancelled" });
});

test("policies are immutable versions without expanding delegation, and roles isolate viewer vs writer vs intruder", async () => {
  const v2 = await store.createPolicyVersion(
    db,
    owner,
    ws.id,
    {
      ...basePolicy,
      maxExecutionCostUsdc: 4,
      delegatedExecutionRequested: true,
    },
    { recordEvent: true }
  );
  assert.equal(v2.version, 2);
  assert.equal(Boolean(v2.permissions.delegatedExecutionRequested), false, "delegated execution cannot be silently enabled");

  const versions = await store.listPolicyVersions(db, owner, ws.id);
  assert.deepEqual(
    versions.map((p) => p.version),
    [2, 1]
  );

  // Incompatible policy compatibility bounds are rejected when validated
  await assert.rejects(
    store.createPolicyVersion(
      db,
      owner,
      ws.id,
      { ...basePolicy, maxExecutionCostUsdc: 50 },
      { recordEvent: true, validate: true }
    ),
    { code: "invalid" }
  );

  // Viewer may read persisted treasury & activity, never write
  assert.equal((await treasury.buildWorkspaceTreasurySummary(db, viewer, ws.id)).workspace.id, ws.id);
  assert.ok(Array.isArray(await store.listObligations(db, viewer, ws.id)));
  await assert.rejects(
    store.createObligation(db, viewer, ws.id, {
      name: "Viewer Write",
      asset: "USDC",
      amount: "1000000",
      destinationAccountId: "0.0.5001",
      deadline: futureIso(20),
    }),
    { code: "forbidden" }
  );
  await assert.rejects(
    store.createPolicyVersion(db, operator, ws.id, basePolicy),
    { code: "forbidden" },
    "only approvers/owners can create policy versions"
  );

  // Intruder sees 0 rows via RLS & receives forbidden from services; bad UUID triggers invalid
  assert.equal((await asApp(db, intruder, "select id from objectives where workspace_id = $1", [ws.id])).length, 0);
  await assert.rejects(treasury.buildWorkspaceTreasurySummary(db, intruder, ws.id), { code: "forbidden" });
  await assert.rejects(treasury.listWorkspaceActivity(db, intruder, ws.id), { code: "forbidden" });
  await assert.rejects(() => store.getObjective(db, owner, ws.id, "not-a-uuid"), { code: "invalid" });
});

test("concurrent objective creation maintains monotonic hash-chained audit records with zero fake HCS anchors", async () => {
  await Promise.all([
    store.createObjective(
      db,
      owner,
      ws.id,
      {
        name: "Concurrent Alpha",
        destinationAccountId: "0.0.5001",
        asset: "USDC",
        targetAmount: "15000000",
        deadline: futureIso(50),
        constraints: validConstraints({ maxExecutionCostUsdc: 3 }),
      },
      { recordAudit: true }
    ),
    store.createObjective(
      db,
      operator,
      ws.id,
      {
        name: "Concurrent Beta",
        destinationAccountId: "0.0.5001",
        asset: "USDC",
        targetAmount: "20000000",
        deadline: futureIso(55),
        constraints: validConstraints({ maxExecutionCostUsdc: 3 }),
      },
      { recordAudit: true }
    ),
  ]);

  const rows = (
    await sql("select * from audit_records where workspace_id = $1 order by sequence asc", [ws.id])
  ).rows;
  assert.ok(rows.length >= 3);
  for (let i = 0; i < rows.length; i++) {
    const expectedPrev = i === 0 ? null : rows[i - 1].record_hash;
    assert.equal(rows[i].previous_hash, expectedPrev);
    assert.equal(rows[i].hcs_topic_id, null, "no fake HCS topic without consensus submission");
    assert.equal(rows[i].verified_at, null);
  }
});

test("HTTP route wrapper, size guard, pagination, and unauthenticated protection behave safely", async () => {
  const unauthHandler = api.route(async (req) => api.ok(await authMod.requireUser(req)));
  const res = await unauthHandler(new Request("https://axiom.test/api/workspaces"));
  assert.ok([401, 503].includes(res.status));

  await assert.rejects(
    api.jsonBody(
      new Request("https://axiom.test/api/test", {
        method: "POST",
        body: "x".repeat(70_000),
      })
    ),
    { code: "invalid" }
  );

  assert.deepEqual(
    api.readPagination(new Request("https://axiom.test/api/test?limit=500&offset=-3")),
    { limit: 100, offset: 0 }
  );
});

test("idempotent import + purgeAuthenticatedLocalSessionData keeps demo isolated and cleans wallet storage", async () => {
  const localObj = {
    id: "local-obj-1",
    workspaceId: "local-ws-1",
    name: "Local Goal",
    description: "",
    objectiveType: "target_settlement_balance",
    settlementNetwork: "testnet",
    settlementAccountId: "0.0.5001",
    asset: "USDC",
    targetAmountBaseUnits: "12000000",
    targetAmountFormatted: "12",
    deadlinePreset: "custom",
    deadlineIso: futureIso(40),
    constraints: validConstraints(),
    status: "created",
    mode: "wallet",
    environment: "testnet",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  const localExport = {
    workspace: {
      id: "local-ws-1",
      name: "Local Genuine",
      mode: "wallet",
      environment: "testnet",
      settlementNetwork: "hedera",
      settlementAccountId: "0.0.5001",
      defaultSettlementAsset: "USDC",
      displayCurrency: "USD",
      policy: basePolicy,
      completedOnboarding: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    objectives: [localObj],
    obligations: [],
  };
  const first = await store.importLocalWorkspace(db, owner, localExport);
  const second = await store.importLocalWorkspace(db, owner, localExport);
  assert.equal(first.imported, 1);
  assert.equal(second.existing, 1);

  // Mock browser localStorage to confirm session purge clears wallet items without erasing demo mode
  const backing = new Map();
  const prevWindow = globalThis.window;
  globalThis.window = {
    localStorage: {
      getItem: (k) => (backing.has(k) ? backing.get(k) : null),
      setItem: (k, v) => backing.set(k, String(v)),
      removeItem: (k) => backing.delete(k),
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
  };
  try {
    upsertWorkspace({
      ...localExport.workspace,
      id: "demo-ws-1",
      name: "Demo",
      mode: "demo",
      environment: "demo",
      settlementAccountId: "0.0.0001",
    });
    upsertWorkspace(localExport.workspace);
    saveStoredObjective({ ...localObj, id: "demo-obj", workspaceId: "demo-ws-1", mode: "demo", environment: "demo" });
    saveStoredObjective(localObj);
    saveStoredObligation({
      id: "wallet-obl",
      workspaceId: "local-ws-1",
      mode: "wallet",
      environment: "testnet",
      name: "Rent",
      asset: "USDC",
      amountBaseUnits: "5000000",
      amountFormatted: "5.00",
      settlementNetwork: "hedera",
      destinationAccountId: "0.0.5001",
      deadlineIso: futureIso(25),
      status: "active",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    purgeAuthenticatedLocalSessionData();

    assert.deepEqual(
      getWorkspacesSnapshot().map((w) => w.mode),
      ["demo"]
    );
    assert.deepEqual(
      getAllObjectivesSnapshot().map((o) => o.mode),
      ["demo"]
    );
    assert.equal(getAllStoredObligationsSnapshot().length, 0);
  } finally {
    globalThis.window = prevWindow;
  }
});
