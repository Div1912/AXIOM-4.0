import assert from "node:assert/strict";
import test from "node:test";
import { PrivateKey } from "@hiero-ledger/sdk";
import { privateKeyToAccount } from "viem/accounts";
import { testDb } from "./helpers/pglite.mjs";
import { loadSource } from "./helpers/test-env.mjs";

const store = await loadSource("src/lib/server/store.ts");
const agent = await loadSource("src/lib/server/agent.ts");
const worldModel = await loadSource("src/lib/server/world-model.ts");
const routeHandler = await loadSource("src/app/api/workspaces/[id]/world-model/route.ts");
const { HEDERA_NETWORKS } = await loadSource("src/lib/networks.ts");
const { DEFAULT_FINANCIAL_POLICY } = await loadSource("src/lib/workspace-storage.ts");

const { db, sql } = await testDb();
await sql(`
  create schema if not exists realtime;
  create table if not exists realtime.sent (payload jsonb, event text, topic text, private boolean);
  create or replace function realtime.send(payload jsonb, event text, topic text, private boolean) returns void language sql
    as $$ insert into realtime.sent values (payload, event, topic, private) $$;
  create schema if not exists auth;
  create or replace function auth.uid() returns uuid language sql stable
    as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
`);

const TESTNET_USDC = HEDERA_NETWORKS.testnet.usdcAsset.identifier;
const MAINNET_USDC = HEDERA_NETWORKS.mainnet.usdcAsset.identifier;

const owner = await store.ensureUser(db, "supabase:p607-owner");
const viewer = await store.ensureUser(db, "supabase:p607-viewer");
const outsider = await store.ensureUser(db, "supabase:p607-outsider");

async function verifyHedera(userId, network, accountId) {
  const key = PrivateKey.generateED25519();
  const ch = await store.createWalletChallenge(db, userId, { network, accountId, domain: "axiom.test" });
  const sig = Buffer.from(key.sign(Buffer.from(`\x19Hedera Signed Message:\n${ch.message.length}${ch.message}`))).toString("hex");
  await store.verifyWalletChallenge(db, userId, { challengeId: ch.id, signature: sig }, async () => ({
    _type: "ED25519",
    key: key.publicKey.toStringRaw(),
  }));
}

await verifyHedera(owner, "hedera-testnet", "0.0.9101");
const policy = {
  ...DEFAULT_FINANCIAL_POLICY,
  maxExecutionCostUsdc: 20,
  maxIntelligenceBudgetUsdc: 5,
  maxCapitalExpenditureUsdc: 500,
  minTreasuryReserveUsdc: 0,
  maxSlippageBps: 300,
  allowCrossChainFunding: true,
};

const wsTest = await store.createWorkspace(db, owner, {
  name: "Phase 06.11 Testnet",
  environment: "testnet",
  settlementAccountId: "0.0.9101",
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy,
});
await sql("insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'viewer')", [wsTest.id, viewer]);
const wTest = await store.addWorkspaceWallet(db, owner, wsTest.id, {
  network: "hedera-testnet",
  address: "0.0.9101",
  role: "settlement",
});

await verifyHedera(owner, "hedera-mainnet", "0.0.9201");
const wsMain = await store.createWorkspace(db, owner, {
  name: "Phase 06.11 Mainnet",
  environment: "mainnet",
  settlementAccountId: "0.0.9201",
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy,
});
const wMain = await store.addWorkspaceWallet(db, owner, wsMain.id, {
  network: "hedera-mainnet",
  address: "0.0.9201",
  role: "settlement",
});

test("unified financial world model enforces determinism, freshness-aware caching, dependency invalidation, and calibration lineage", async () => {
  const baseMs = Date.now() - 700_000;
  const iso = (offsetSec) => new Date(baseMs + offsetSec * 1000).toISOString();

  await sql(
    `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at)
     values ($1, $2, 'hedera-testnet', $3, 15000000, 'mirror_node', $4),
            ($1, $2, 'hedera-testnet', 'HBAR', 5000000000, 'mirror_node', $4)`,
    [wsTest.id, wTest.id, TESTNET_USDC, iso(0)]
  );

  const signer = privateKeyToAccount("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
  const [{ id: providerId }] = (
    await sql(
      `insert into evidence_providers (
         workspace_id, ens_name, resolved_address, service_category, endpoint,
         authorization_status, ens_status, max_price_usdc, verified_at
       ) values ($1, 'oracle.axiom.eth', $2, 'Liquidity Probe', 'https://oracle.axiom.example/feed', 'authorized', 'resolved', 100000, $3)
       returning id`,
      [wsTest.id, signer.address.toLowerCase(), iso(-600)]
    )
  ).rows;
  await sql(
    `insert into evidence_records (
       workspace_id, provider_id, evidence_type, provenance, content_hash, cost_usdc,
       acquired_at, expires_at, verification_status, payload
     ) values ($1, $2, 'depth_probe', 'ens_oracle', repeat('a', 64), 10000, $3, $4, 'valid', '{"signal":"depth_ok"}'::jsonb)`,
    [wsTest.id, providerId, iso(-30), iso(1_800)]
  );

  const obj = await store.createObjective(db, owner, wsTest.id, {
    name: "Unified World Target",
    destinationAccountId: "0.0.9101",
    asset: "USDC",
    targetAmount: "40000000",
    deadline: iso(1_000),
    constraints: {
      maxExecutionCostUsdc: 10,
      maxIntelligenceBudgetUsdc: 2,
      maxCapitalExpenditureUsdc: 200,
      maxSlippageBps: 200,
      minTreasuryReserveUsdc: 0,
      allowCrossChainFunding: true,
      requireHumanApproval: true,
      allowedFundingSources: ["hedera_local", "cross_chain"],
      allowedFundingNetworks: ["hedera", "unichain"],
      allowedFundingAssets: ["USDC", "HBAR"],
      executionRestrictions: "",
    },
  });

  const mockAdapters = {
    getSaucerV1Pool: async () => ({
      available: true,
      poolId: "0.0.5001",
      hbarReserveTinybar: "20000000000",
      usdcReserveBaseUnits: "500000000",
      feeBps: 30,
      blockOrConsensusRef: "1764957600.000000001",
    }),
    quoteSaucerV1Swap: async ({ amountOut }) => ({
      expectedAmountInTinybar: "1200000000",
      expectedOutBaseUnits: amountOut ?? "25000000",
      minOutBaseUnits: "24500000",
      priceImpactBps: 45,
      estimatedGasTinybars: "5000000",
      quotedAt: iso(0),
      expiresAt: iso(90),
    }),
    inspectHederaTokenAccess: async () => ({
      exists: true,
      associated: true,
      autoAssociation: false,
    }),
  };

  // Viewer cannot persist snapshots or run calibration
  await assert.rejects(
    worldModel.buildUnifiedFinancialWorldModel(db, viewer, wsTest.id, { objectiveId: obj.id, persistSnapshot: true, quoteAdapters: mockAdapters }),
    { code: "forbidden" }
  );
  await assert.rejects(worldModel.readSnapshotLineage(db, outsider, wsTest.id, obj.id), { code: "forbidden" });

  // Deterministic revision hash & fresh cache hit
  const run1 = await worldModel.buildUnifiedFinancialWorldModel(db, owner, wsTest.id, {
    objectiveId: obj.id,
    persistSnapshot: true,
    useCache: true,
    nowIso: iso(10),
    quoteAdapters: mockAdapters,
  });
  const run2 = await worldModel.buildUnifiedFinancialWorldModel(db, viewer, wsTest.id, {
    objectiveId: obj.id,
    useCache: true,
    nowIso: iso(15),
    quoteAdapters: mockAdapters,
  });

  assert.equal(run1.snapshot.revisionHash, run2.snapshot.revisionHash);
  assert.equal(run1.snapshot.freshness.overall, "fresh");
  assert.equal(run1.snapshot.temporal.currentShortfall, "25000000");
  assert.ok(run1.digitalTwinInputs !== null);
  assert.ok(run1.snapshot.dependencies.length > 0);

  // Stale time (>5 min later) MUST bypass cache and report stale/expired rather than serving cached fresh output
  const staleRun = await worldModel.buildUnifiedFinancialWorldModel(db, viewer, wsTest.id, {
    objectiveId: obj.id,
    useCache: true,
    nowIso: iso(600),
    quoteAdapters: mockAdapters,
  });
  assert.notEqual(staleRun.snapshot.freshness.overall, "fresh");
  assert.ok(staleRun.snapshot.freshness.staleDomains.includes("settlement_balance"));

  // Mutating source state invalidates derived revisionHash automatically
  await sql(
    `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at)
     values ($1, $2, 'hedera-testnet', $3, 30000000, 'mirror_node', $4)`,
    [wsTest.id, wTest.id, TESTNET_USDC, iso(590)]
  );
  const afterTopup = await worldModel.buildUnifiedFinancialWorldModel(db, viewer, wsTest.id, {
    objectiveId: obj.id,
    useCache: true,
    nowIso: iso(600),
    quoteAdapters: mockAdapters,
  });
  assert.notEqual(afterTopup.snapshot.revisionHash, run1.snapshot.revisionHash);
  assert.equal(afterTopup.snapshot.temporal.currentShortfall, "10000000");

  // Historical calibration lineage is reproducible for persisted snapshotId
  const lineage = await worldModel.readSnapshotLineage(db, viewer, wsTest.id, run1.snapshot.snapshotId);
  assert.equal(lineage.snapshotId, run1.snapshot.snapshotId);
  assert.equal(lineage.policyVersion, run1.snapshot.policyVersion);
});

test("agent orchestration integrates all Financial World Model tasks while preserving safety gates", async () => {
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("/tokens")) return Response.json({ tokens: [{ token_id: TESTNET_USDC, balance: 20_000_000 }] });
    if (url.includes("/api/v1/accounts/")) return Response.json({ account: "0.0.9101", balance: { balance: 100_000_000 } });
    return Response.json({ transactions: [] });
  };

  try {
    const obj = await store.createObjective(db, owner, wsTest.id, {
      name: "Orchestrated World Run",
      destinationAccountId: "0.0.9101",
      asset: "USDC",
      targetAmount: "50000000",
      deadline: new Date(Date.now() + 3_600_000).toISOString(),
      constraints: {
        maxExecutionCostUsdc: 10,
        maxIntelligenceBudgetUsdc: 2,
        maxCapitalExpenditureUsdc: 200,
        maxSlippageBps: 200,
        minTreasuryReserveUsdc: 0,
        allowCrossChainFunding: false,
        requireHumanApproval: true,
        allowedFundingSources: ["hedera_local"],
        allowedFundingNetworks: ["hedera"],
        allowedFundingAssets: ["USDC"],
        executionRestrictions: "",
      },
    });
    const { run } = await agent.createAgentRun(db, owner, wsTest.id, obj.id);
    const processed = await agent.processRun(db, owner, wsTest.id, run.id, { maxDurationMs: 30_000 });

    const byKey = Object.fromEntries(processed.tasks.map((t) => [t.key, t]));
    assert.equal(byKey.load_treasury_context.status, "completed");
    assert.ok(byKey.load_treasury_context.result.worldStateRevisionHash);
    assert.equal(byKey["dynamic-liquidity-horizon"].status, "completed");
    assert.equal(byKey["dynamic-liquidity-horizon"].result.shortfall, "30000000");
    assert.equal(byKey.world_executable_liquidity.status, "completed");
    assert.equal(byKey.world_evidence_intelligence.status, "completed");
    assert.equal(byKey.world_uncertainty_and_calibration.status, "completed");
    // Phase 07 intelligence tasks run deterministically and block honestly at proof/selection when zero feasible routes exist
    assert.equal(byKey["contextual-evidence-intelligence"].status, "completed");
    assert.equal(byKey["intelligence-portfolio-optimizer"].status, "completed");
    assert.equal(byKey["capability-qualification-engine"].status, "completed");
    assert.equal(byKey["adversarial-financial-digital-twin"].status, "completed");
    assert.equal(byKey["financial-debate-and-proof-engine"].status, "blocked");
    assert.equal(byKey["financial-debate-and-proof-engine"].result.executionEligible, false);
    assert.equal(processed.run.status, "blocked");
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test("reproducible financial scenario demonstration combines LIVE public protocol observations with hypothetical urgent deadline", async () => {
  await sql(
    `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at)
     values ($1, $2, 'hedera-mainnet', $3, 5000000, 'mirror_node', now()),
            ($1, $2, 'hedera-mainnet', 'HBAR', 200000000, 'mirror_node', now())`,
    [wsMain.id, wMain.id, MAINNET_USDC]
  );
  const objMain = await store.createObjective(db, owner, wsMain.id, {
    name: "Live Protocol Urgent Target",
    destinationAccountId: "0.0.9201",
    asset: "USDC",
    targetAmount: "15000000",
    deadline: new Date(Date.now() + 120_000).toISOString(),
    constraints: {
      maxExecutionCostUsdc: 20,
      maxIntelligenceBudgetUsdc: 2,
      maxCapitalExpenditureUsdc: 100,
      maxSlippageBps: 300,
      minTreasuryReserveUsdc: 0,
      allowCrossChainFunding: true,
      requireHumanApproval: true,
      allowedFundingSources: ["hedera_local", "cross_chain"],
      allowedFundingNetworks: ["hedera", "unichain"],
      allowedFundingAssets: ["USDC", "HBAR"],
      executionRestrictions: "",
    },
  });
  assert.ok(objMain.id);

  // Live read-only demonstration across Mainnet Hedera/SaucerSwap/Unichain/USDT0/ENS/x402 with 120s tight deadline
  const demo = await worldModel.runFinancialScenarioDemonstration(db, owner, wsMain.id, {
    liveNetworkProbes: true,
    deadlineHorizonSeconds: 120,
  });

  console.log("[live-0611 demo]", JSON.stringify({
    shortfallUsdc: demo.hypotheticalObjective.calculatedShortfallUsdc,
    deadlineSeconds: demo.hypotheticalObjective.remainingDeadlineSeconds,
    ensStatus: demo.liveProtocolObservations.ensLiveSample.ensStatus,
    ensAddress: demo.liveProtocolObservations.ensLiveSample.resolvedAddress,
    x402Status: demo.liveProtocolObservations.x402FacilitatorSupported.facilitatorUrl ? "supported_read_ok" : demo.liveProtocolObservations.x402FacilitatorSupported,
    routes: demo.worldModelAssessment.routeComparisons,
    keyFinding: demo.worldModelAssessment.keyFinding,
  }));

  assert.equal(demo.mode, "live_reads_with_hypothetical_objective");
  assert.equal(demo.hypotheticalObjective.existingSettlementUsdc, "5000000");
  assert.equal(demo.hypotheticalObjective.calculatedShortfallUsdc, "10000000");
  assert.equal(demo.worldModelAssessment.strategySelected, false);
  assert.equal(demo.worldModelAssessment.executionPerformed, false);
  // Cross-chain bridge route takes >120s conservatively, so it must NOT be reported temporally feasible under a 120s deadline!
  const crossChain = demo.worldModelAssessment.routeComparisons.find((r) => r.category === "cross_chain");
  assert.ok(crossChain, "Mainnet cross-chain route should be evaluated");
  assert.equal(crossChain.temporallyFeasibleConservative, false);
  assert.equal(crossChain.estimationMode, "conservative_scenario_fallback");
  assert.ok(demo.worldModelAssessment.routeComparisons.length >= 2);
});

test("world-model API route exports GET and POST", () => {
  assert.equal(typeof routeHandler.GET, "function");
  assert.equal(typeof routeHandler.POST, "function");
});
