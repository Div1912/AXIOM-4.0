import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { PrivateKey } from "@hiero-ledger/sdk";
import { asApp, sqlState, testDb } from "./helpers/pglite.mjs";
import { loadSource } from "./helpers/test-env.mjs";

// Set synthetic non-live agent key strictly for local testnet policy/binding evaluation.
const syntheticAgentKey = PrivateKey.generateECDSA();
const syntheticWalletKey = PrivateKey.generateED25519();
const syntheticMainnetKey = PrivateKey.generateED25519();

const prevEnv = {
  HEDERA_AGENT_EXECUTION: process.env.HEDERA_AGENT_EXECUTION,
  HEDERA_OPERATOR_ID: process.env.HEDERA_OPERATOR_ID,
  HEDERA_OPERATOR_KEY: process.env.HEDERA_OPERATOR_KEY,
  CRON_SECRET: process.env.CRON_SECRET,
  DATABASE_URL: process.env.DATABASE_URL,
  NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  AXIOM_ENVIRONMENT: process.env.AXIOM_ENVIRONMENT,
};

Object.assign(process.env, {
  HEDERA_AGENT_EXECUTION: "testnet",
  HEDERA_OPERATOR_ID: "0.0.9101",
  HEDERA_OPERATOR_KEY: syntheticAgentKey.toStringDer(),
});
delete process.env.AXIOM_ENVIRONMENT;
delete process.env.DATABASE_URL;
delete process.env.NEXT_PUBLIC_SUPABASE_URL;
delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

const store = await loadSource("src/lib/server/store.ts");
const safety = await loadSource("src/lib/server/execution-safety.ts");
const coordinator = await loadSource("src/lib/server/execution-coordinator.ts");
const lifecycle = await loadSource("src/lib/server/execution-lifecycle.ts");
const engine = await loadSource("src/lib/server/execution-engine.ts");
const execution = await loadSource("src/lib/server/execution.ts");
const x402 = await loadSource("src/lib/server/x402.ts");
const crossChain = await loadSource("src/lib/server/cross-chain.ts");
const executionCrossChain = await loadSource("src/lib/server/execution-cross-chain.ts");
const agentMod = await loadSource("src/lib/server/agent.ts");
const { HEDERA_NETWORKS, UNICHAIN_PROTOCOL_CONTRACTS } = await loadSource("src/lib/networks.ts");
const { DEFAULT_FINANCIAL_POLICY } = await loadSource("src/lib/workspace-storage.ts");

const processRoute = await loadSource("src/app/api/agent/process/route.ts");
const workspacesRoute = await loadSource("src/app/api/workspaces/route.ts");
const policiesRoute = await loadSource("src/app/api/workspaces/[id]/policies/route.ts");
const objectivesRoute = await loadSource("src/app/api/workspaces/[id]/objectives/route.ts");
const plansRoute = await loadSource("src/app/api/workspaces/[id]/execution-plans/route.ts");
const swapsRoute = await loadSource("src/app/api/workspaces/[id]/swaps/route.ts");
const x402Route = await loadSource("src/app/api/workspaces/[id]/x402/route.ts");
const crossChainRoute = await loadSource("src/app/api/workspaces/[id]/cross-chain/route.ts");
const walletsRoute = await loadSource("src/app/api/workspaces/[id]/wallets/route.ts");

const { db, sql } = await testDb();

// PGlite stubs for Supabase Realtime & Auth helpers referenced by triggers/policies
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
const UNI_SEPOLIA_USDC = UNICHAIN_PROTOCOL_CONTRACTS["unichain-sepolia"].usdc.toLowerCase();
const sha256Hex = (val) => createHash("sha256").update(typeof val === "string" ? val : JSON.stringify(val)).digest("hex");

// Independent USDC conversion helper (does not import store/objectives helpers)
const independentUsdcUnits = (humanUsdc) => BigInt(Math.round(humanUsdc * 1_000_000));

const owner = await store.ensureUser(db, "supabase:p0901-owner");
const approver = await store.ensureUser(db, "supabase:p0901-approver");
const operator = await store.ensureUser(db, "supabase:p0901-operator");
const viewer = await store.ensureUser(db, "supabase:p0901-viewer");
const removedUser = await store.ensureUser(db, "supabase:p0901-removed");
const outsider = await store.ensureUser(db, "supabase:p0901-outsider");

async function verifyWalletChallenge(userId, network, accountId, privKey) {
  const ch = await store.createWalletChallenge(db, userId, {
    network,
    accountId,
    domain: "axiom.local.test",
  });
  const prefixed = Buffer.from(`\x19Hedera Signed Message:\n${ch.message.length}${ch.message}`);
  const sig = Buffer.from(privKey.sign(prefixed)).toString("hex");
  await store.verifyWalletChallenge(db, userId, { challengeId: ch.id, signature: sig }, async () => ({
    _type: privKey.publicKey.toStringRaw().length > 64 ? "ECDSA_SECP256K1" : "ED25519",
    key: privKey.publicKey.toStringRaw(),
  }));
}

await verifyWalletChallenge(owner, "hedera-testnet", "0.0.9101", syntheticAgentKey);
await verifyWalletChallenge(owner, "hedera-testnet", "0.0.9102", syntheticWalletKey);
await verifyWalletChallenge(owner, "hedera-mainnet", "0.0.9103", syntheticMainnetKey);

const basePolicy = {
  ...DEFAULT_FINANCIAL_POLICY,
  maxPerOperationUsdc: 100,
  maxDailySpendUsdc: 200,
  maxCapitalExpenditureUsdc: 200,
  maxExecutionCostUsdc: 25,
  maxIntelligenceBudgetUsdc: 10,
  minTreasuryReserveUsdc: 0,
  maxSlippageBps: 250,
  requireHumanApproval: true,
  allowedExecutionNetworks: ["hedera", "unichain"],
  allowedOperations: [
    "balance-read",
    "quote-discovery",
    "local-swap",
    "settlement-transfer",
    "cross-chain-transfer",
  ],
  executionPaused: false,
  allowCrossChainFunding: true,
  allowMixedFunding: true,
  allowUniswapSourcing: true,
  allowX402Evidence: true,
  paidEvidencePaused: false,
  boundAccountId: "0.0.9101",
};

const wsTest = await store.createWorkspace(db, owner, {
  name: "Phase 09.01 Testnet Target",
  environment: "testnet",
  settlementAccountId: "0.0.9101",
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy: basePolicy,
});
await sql(
  `insert into workspace_members (workspace_id, user_id, role)
   values ($1, $2, 'approver'), ($1, $3, 'operator'), ($1, $4, 'viewer'), ($1, $5, 'operator')`,
  [wsTest.id, approver, operator, viewer, removedUser]
);
const wTestSet = await store.addWorkspaceWallet(db, owner, wsTest.id, {
  network: "hedera-testnet",
  address: "0.0.9101",
  role: "settlement",
});
const wTestFund = await store.addWorkspaceWallet(db, owner, wsTest.id, {
  network: "hedera-testnet",
  address: "0.0.9102",
  role: "funding",
});

// Remove removedUser from workspace_members to verify post-removal denial
await sql("delete from workspace_members where workspace_id = $1 and user_id = $2", [wsTest.id, removedUser]);

await sql(
  `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at)
   values ($1, $2, 'hedera-testnet', 'HBAR', '500000000000', 'mirror_node', now()),
          ($1, $2, 'hedera-testnet', $3, '1000000000', 'mirror_node', now()),
          ($1, $4, 'hedera-testnet', 'HBAR', '500000000000', 'mirror_node', now()),
          ($1, $4, 'hedera-testnet', $3, '1000000000', 'mirror_node', now())`,
  [wsTest.id, wTestSet.id, TESTNET_USDC, wTestFund.id]
);

const wsVictim = await store.createWorkspace(db, outsider, {
  name: "Victim Workspace",
  environment: "testnet",
  settlementAccountId: "0.0.9102",
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy: basePolicy,
});
// Verify wallet 0.0.9102 for outsider only on wallets table via owner-free path
const wVictimSet = (
  await sql(
    `insert into wallets (workspace_id, environment, network, address, role, ownership_verified_at)
     values ($1, 'testnet', 'hedera-testnet', '0.0.9102', 'settlement', now()) returning id`,
    [wsVictim.id]
  )
).rows[0].id;

const wsDemo = await store.createWorkspace(db, owner, {
  name: "Demo Guard Workspace",
  environment: "demo",
  settlementAccountId: null,
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy: basePolicy,
});

const wsMain = await store.createWorkspace(db, owner, {
  name: "Mainnet Guard Workspace",
  environment: "mainnet",
  settlementAccountId: "0.0.9103",
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy: basePolicy,
});
const wMainSet = await store.addWorkspaceWallet(db, owner, wsMain.id, {
  network: "hedera-mainnet",
  address: "0.0.9103",
  role: "settlement",
});

// Helper to create an objective, strategy, decision, and compiled execution plan
let seq = 0;
async function seedCompiledPlan({
  workspace = wsTest,
  user = owner,
  walletId = wTestSet.id,
  destinationAccountId = "0.0.9101",
  asset = "USDC",
  targetAmount = "50000000", // 50 USDC
  objectiveConstraints = {},
  objectiveId = null,
  ops = null,
  status = "created",
} = {}) {
  seq++;
  const futureIso = new Date(Date.now() + 3_600_000).toISOString();
  const shortIso = new Date(Date.now() + 900_000).toISOString();

  if (objectiveId) {
    await sql("update agent_runs set status = 'completed' where objective_id = $1 and status in ('queued','running','waiting','blocked')", [
      objectiveId,
    ]);
  }

  const obj = objectiveId
    ? await store.getObjective(db, user, workspace.id, objectiveId)
    : await store.createObjective(db, user, workspace.id, {
        name: `Sec Probe Objective #${seq}`,
        destinationAccountId,
        asset,
        targetAmount,
        deadline: futureIso,
        constraints: {
          maxExecutionCostUsdc: 20,
          maxIntelligenceBudgetUsdc: 2,
          maxCapitalExpenditureUsdc: 150,
          maxSlippageBps: 150,
          minTreasuryReserveUsdc: 0,
          allowCrossChainFunding: false,
          requireHumanApproval: true,
          allowedFundingSources: ["hedera_local"],
          allowedFundingNetworks: ["hedera"],
          allowedFundingAssets: ["HBAR", "USDC"],
          executionRestrictions: "",
          ...objectiveConstraints,
        },
        status,
      });

  const policyRow = (
    await sql("select version from financial_policies where workspace_id = $1 order by version desc limit 1", [
      workspace.id,
    ])
  ).rows[0];

  const stratId = (
    await sql(
      `insert into strategies
         (workspace_id, objective_id, category, allocations, operations, estimated_settlement, estimated_cost_usdc, estimated_delivery_seconds, verification)
       values ($1, $2, 'hedera_local', '[]'::jsonb, '[]'::jsonb, $3, '500000', 30, 'passed') returning id`,
      [workspace.id, obj.id, targetAmount]
    )
  ).rows[0].id;

  const opList = ops ?? [
    {
      actionId: `op-${seq}-1`,
      kind: "execute_local_conversion",
      approvedOperationKind: "local-swap",
      network: workspace.settlementNetwork,
      protocol: "saucerswap-v1",
      assetId: "HBAR",
      outputAssetId: workspace.settlementNetwork === "hedera-mainnet" ? MAINNET_USDC : TESTNET_USDC,
      amtIn: "500000000",
      expectedOut: targetAmount,
      maxFeeUsdc: "500000",
      walletId,
      dependsOn: [],
    },
  ];

  const candidatePlan = {
    strategyId: stratId,
    strategyRevision: `rev-${seq}`,
    label: `Plan #${seq}`,
    category: "hedera_local",
    fundingMode: "hedera_local",
    allocations: [],
    operations: [],
    actionGraph: {
      nodes: opList.map((o) => ({
        actionId: o.actionId,
        kind: o.kind ?? "execute_local_conversion",
        capabilityId: "cap-local",
        network: o.network ?? workspace.settlementNetwork,
        protocol: o.protocol ?? "saucerswap-v1",
        assetId: o.assetId ?? "HBAR",
        outputAssetId: o.outputAssetId === undefined ? TESTNET_USDC : o.outputAssetId,
        preconditions: [],
        inputs: { amount: o.amtIn ?? "500000000", assetId: o.assetId ?? "HBAR", walletId: o.walletId ?? walletId },
        outputs: {
          expectedAmount: o.expectedOut ?? targetAmount,
          minAmount: o.minOut ?? o.expectedOut ?? targetAmount,
          assetId: o.outputAssetId === undefined ? TESTNET_USDC : o.outputAssetId,
        },
        stateTransition: o.approvedOperationKind ?? "local-swap",
        requiredCapitalBaseUnits: o.amtIn ?? "500000000",
        estimatedCostUsdc: o.maxFeeUsdc ?? "500000",
        expectedDurationSeconds: 10,
        conservativeDurationSeconds: 20,
        failureConditions: [],
        dependsOn: o.dependsOn ?? [],
        authorizationRequired: true,
        approvedOperationKind: o.approvedOperationKind ?? "local-swap",
        settlementVerification: "verify",
        expiresAt: shortIso,
      })),
      edges: opList.flatMap((o) => (o.dependsOn ?? []).map((d) => ({ fromActionId: d, toActionId: o.actionId }))),
      criticalPathIds: opList.map((o) => o.actionId),
    },
    incrementalFundingRequired: targetAmount,
    estimatedSettlement: targetAmount,
    estimatedCostUsdc: "500000",
    expectedDurationSeconds: 30,
    conservativeDurationSeconds: 60,
    evidenceDependencies: [],
    prerequisites: [],
    paretoOptimal: true,
    dominatedBy: null,
    tradeoffSummary: `Plan #${seq}`,
    feasible: true,
    prunedReason: null,
  };

  const runId = randomUUID();
  const decId = randomUUID();
  const objRev = agentMod.objectiveRevision(obj);
  const worldRev = sha256Hex(`world:${decId}`);

  await sql(
    `insert into agent_runs (id, workspace_id, objective_id, initiated_by, policy_version, objective_revision, stage, status, deadline)
     values ($1, $2, $3, $4, $5, $6, 'execute', 'running', $7)`,
    [runId, workspace.id, obj.id, user, policyRow.version, objRev, futureIso]
  );

  await sql(
    `insert into financial_decisions
       (id, workspace_id, environment, objective_id, run_id, objective_revision, world_revision_hash,
        policy_version, model_version, status, selected_strategy_id, verification_passed, execution_eligible, payload)
     values ($1, $2, $3, $4, $5, $6, $7, $8, 'axiom-sec-probe', 'selected', $9, true, true, $10)`,
    [
      decId,
      workspace.id,
      workspace.environment,
      obj.id,
      runId,
      objRev,
      worldRev,
      policyRow.version,
      stratId,
      JSON.stringify({
        worldRevisionHash: worldRev,
        objectiveRevision: objRev,
        searchResult: { paretoSet: [candidatePlan], candidates: [candidatePlan] },
      }),
    ]
  );

  const overview = await engine.compileExecutionPlan(db, user, workspace.id, {
    decisionId: decId,
    recoveryBudgetUsdc: "1000000",
  });
  return { obj, stratId, runId, decId, overview };
}

test.after(() => {
  for (const [k, v] of Object.entries(prevEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

// =============================================================================
// 1. AUTHENTICATION, CSRF, IDOR, RBAC BOUNDARIES & REMOVED MEMBERS
// =============================================================================

test("1.1 API routes enforce CSRF same-origin check (403) and fail closed when unauthenticated (401/503)", async () => {
  const routes = [
    [workspacesRoute.POST, "http://localhost:3000/api/workspaces", {}],
    [policiesRoute.POST, `http://localhost:3000/api/workspaces/${wsTest.id}/policies`, {}],
    [objectivesRoute.POST, `http://localhost:3000/api/workspaces/${wsTest.id}/objectives`, {}],
    [plansRoute.POST, `http://localhost:3000/api/workspaces/${wsTest.id}/execution-plans`, {}],
    [swapsRoute.POST, `http://localhost:3000/api/workspaces/${wsTest.id}/swaps`, {}],
    [x402Route.POST, `http://localhost:3000/api/workspaces/${wsTest.id}/x402`, {}],
    [crossChainRoute.POST, `http://localhost:3000/api/workspaces/${wsTest.id}/cross-chain`, {}],
    [walletsRoute.POST, `http://localhost:3000/api/workspaces/${wsTest.id}/wallets`, {}],
  ];

  for (const [handler, url, body] of routes) {
    // Missing Origin on POST -> 403 CSRF rejected
    const resNoOrigin = await handler(
      new Request(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ id: wsTest.id }) }
    );
    assert.equal(resNoOrigin.status, 403, `Expected 403 for missing Origin on ${url}`);

    // Evil Origin on POST -> 403 CSRF rejected
    const resEvilOrigin = await handler(
      new Request(url, {
        method: "POST",
        headers: { origin: "https://attacker.invalid", "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ id: wsTest.id }) }
    );
    assert.equal(resEvilOrigin.status, 403, `Expected 403 for cross-origin on ${url}`);

    // Same-origin but unauthenticated -> never 200 (503 unavailable when Supabase unset / 401 when no session)
    const resUnauth = await handler(
      new Request(url, {
        method: "POST",
        headers: { origin: "http://localhost:3000", "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ id: wsTest.id }) }
    );
    assert.ok(resUnauth.status === 401 || resUnauth.status === 503, `Expected 401/503, got ${resUnauth.status}`);
  }

  // Unauthenticated GET endpoints fail closed
  const resGet = await plansRoute.GET(
    new Request(`http://localhost:3000/api/workspaces/${wsTest.id}/execution-plans`),
    { params: Promise.resolve({ id: wsTest.id }) }
  );
  assert.ok(resGet.status === 401 || resGet.status === 503);
});

test("1.2 /api/agent/process rejects missing/wrong/static-Bearer tokens and verifies short-lived HMAC headers + replay protection", async () => {
  const { createHmac } = await import("node:crypto");
  const savedCron = process.env.CRON_SECRET;
  const savedDb = process.env.DATABASE_URL;
  try {
    delete process.env.DATABASE_URL;

    // Short CRON_SECRET (<32 chars) disables cron endpoint in readServerConfig()
    process.env.CRON_SECRET = "too-short-secret";
    const resShort = await processRoute.POST(
      new Request("https://internal.cron.local/api/agent/process", {
        method: "POST",
        headers: { authorization: "Bearer too-short-secret" },
      })
    );
    assert.equal(resShort.status, 401);

    // Valid length synthetic CRON_SECRET (>=32 chars)
    const syntheticCron = "synthetic_test_only_cron_secret_32bytes_min";
    process.env.CRON_SECRET = syntheticCron;

    const resMissing = await processRoute.POST(
      new Request("https://internal.cron.local/api/agent/process", { method: "POST" })
    );
    assert.equal(resMissing.status, 401);

    // Static reusable Bearer tokens (including exact CRON_SECRET) are rejected per Group 4 hardening
    const resStaticBearer = await processRoute.POST(
      new Request("https://internal.cron.local/api/agent/process", {
        method: "POST",
        headers: { authorization: `Bearer ${syntheticCron}` },
        body: JSON.stringify({}),
      })
    );
    assert.equal(resStaticBearer.status, 401);

    const sign = (dispatchId, tsSec, reqPath = "/api/agent/process") =>
      createHmac("sha256", syntheticCron)
        .update(`v1.${tsSec}.${dispatchId}.${reqPath}`, "utf8")
        .digest("hex");
    const tsNow = Math.floor(Date.now() / 1000);
    const dispatchId = randomUUID();
    const validHeaders = {
      "content-type": "application/json",
      "x-axiom-dispatch-id": dispatchId,
      "x-axiom-timestamp": String(tsNow),
      "x-axiom-path": "/api/agent/process",
      "x-axiom-signature": sign(dispatchId, tsNow),
    };

    // Stale timestamp rejected (401)
    const resStale = await processRoute.POST(
      new Request("https://internal.cron.local/api/agent/process", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-axiom-dispatch-id": dispatchId,
          "x-axiom-timestamp": String(tsNow - 300),
          "x-axiom-path": "/api/agent/process",
          "x-axiom-signature": sign(dispatchId, tsNow - 300),
        },
        body: JSON.stringify({ dispatchId }),
      })
    );
    assert.equal(resStale.status, 401);

    // Valid short-lived HMAC passes auth check even without Origin (sameOrigin: false), reaches unavailable DB guard (503)
    const resValid = await processRoute.POST(
      new Request("https://internal.cron.local/api/agent/process", {
        method: "POST",
        headers: validHeaders,
        body: JSON.stringify({ dispatchId }),
      })
    );
    assert.equal(resValid.status, 503);

    // Replay of identical signed dispatch is rejected (401)
    const resReplay = await processRoute.POST(
      new Request("https://internal.cron.local/api/agent/process", {
        method: "POST",
        headers: validHeaders,
        body: JSON.stringify({ dispatchId }),
      })
    );
    assert.equal(resReplay.status, 401);
  } finally {
    if (savedCron === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = savedCron;
    if (savedDb === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = savedDb;
  }
});

test("1.3 Wrong-workspace IDOR and RBAC matrix (viewer/operator/approver/removedUser) enforced cleanly", async () => {
  const { obj, overview } = await seedCompiledPlan({ targetAmount: "20000000" });
  const planId = overview.plan.id;

  // Non-member (outsider) & removed member denied across workspace store/coordinator/engine/x402/cross-chain
  for (const actor of [outsider, removedUser]) {
    await assert.rejects(() => store.getWorkspace(db, actor, wsTest.id), (e) => e.code === "forbidden");
    await assert.rejects(() => store.getObjective(db, actor, wsTest.id, obj.id), (e) => e.code === "forbidden");
    await assert.rejects(() => engine.getWorkspaceExecutionSummary(db, actor, wsTest.id), (e) => e.code === "forbidden");
    await assert.rejects(
      () => coordinator.getExecutionPlanOverview(db, actor, wsTest.id, planId),
      (e) => e.code === "forbidden"
    );
    await assert.rejects(
      () =>
        engine.authorizePlan(db, actor, wsTest.id, {
          planId,
          mode: "wallet",
          signerAccount: "0.0.9101",
        }),
      (e) => e.code === "forbidden"
    );
    await assert.rejects(
      () => engine.controlPlan(db, actor, wsTest.id, { planId, action: "start" }),
      (e) => e.code === "forbidden"
    );
    await assert.rejects(() => x402.listX402Payments(db, actor, wsTest.id), (e) => e.code === "forbidden");
    await assert.rejects(() => crossChain.listCrossChainTransfers(db, actor, wsTest.id), (e) => e.code === "forbidden");
  }

  // Viewer cannot mutate policies, objectives, compile plans, authorize plans, control/step plans, reserve capital
  await assert.rejects(
    () => store.createPolicyVersion(db, viewer, wsTest.id, basePolicy, { validate: true }),
    (e) => e.code === "forbidden"
  );
  await assert.rejects(
    () =>
      store.createObjective(db, viewer, wsTest.id, {
        name: "Viewer Unauthorized Obj",
        destinationAccountId: "0.0.9101",
        asset: "USDC",
        targetAmount: "10000000",
        deadline: new Date(Date.now() + 3_600_000).toISOString(),
        constraints: {
          maxExecutionCostUsdc: 10,
          maxIntelligenceBudgetUsdc: 1,
          maxCapitalExpenditureUsdc: 50,
          maxSlippageBps: 100,
          minTreasuryReserveUsdc: 0,
          allowCrossChainFunding: false,
          requireHumanApproval: true,
          allowedFundingSources: ["hedera_local"],
          allowedFundingNetworks: ["hedera"],
          allowedFundingAssets: ["USDC"],
          executionRestrictions: "",
        },
      }),
    (e) => e.code === "forbidden"
  );
  await assert.rejects(
    () => engine.authorizePlan(db, viewer, wsTest.id, { planId, mode: "wallet", signerAccount: "0.0.9101" }),
    (e) => e.code === "forbidden"
  );
  await assert.rejects(
    () => engine.controlPlan(db, viewer, wsTest.id, { planId, action: "start" }),
    (e) => e.code === "forbidden"
  );
  await assert.rejects(
    () =>
      store.reserveCapital(db, viewer, wsTest.id, {
        walletId: wTestSet.id,
        assetId: TESTNET_USDC,
        amount: "1000000",
        objectiveId: obj.id,
      }),
    (e) => e.code === "forbidden"
  );

  // Operator cannot approve policies or authorize execution plans
  await assert.rejects(
    () => store.createPolicyVersion(db, operator, wsTest.id, basePolicy, { validate: true }),
    (e) => e.code === "forbidden"
  );
  await assert.rejects(
    () => engine.authorizePlan(db, operator, wsTest.id, { planId, mode: "wallet", signerAccount: "0.0.9101" }),
    (e) => e.code === "forbidden"
  );

  // Approver CAN authorize, CANNOT mutate workspace settings, create objectives, compile plans, control/step plans, or reserve capital
  await assert.rejects(
    () =>
      store.createObjective(db, approver, wsTest.id, {
        name: "Approver Objective Blocked",
        destinationAccountId: "0.0.9101",
        asset: "USDC",
        targetAmount: "10000000",
        deadline: new Date(Date.now() + 3_600_000).toISOString(),
        constraints: {
          maxExecutionCostUsdc: 10,
          maxIntelligenceBudgetUsdc: 1,
          maxCapitalExpenditureUsdc: 50,
          maxSlippageBps: 100,
          minTreasuryReserveUsdc: 0,
          allowCrossChainFunding: false,
          requireHumanApproval: true,
          allowedFundingSources: ["hedera_local"],
          allowedFundingNetworks: ["hedera"],
          allowedFundingAssets: ["USDC"],
          executionRestrictions: "",
        },
      }),
    (e) => e.code === "forbidden"
  );
  const auth = await engine.authorizePlan(db, approver, wsTest.id, {
    planId,
    mode: "wallet",
    signerAccount: "0.0.9101",
  });
  assert.ok(auth.authorizationId);
  await assert.rejects(
    () => engine.controlPlan(db, approver, wsTest.id, { planId, action: "start" }),
    (e) => e.code === "forbidden"
  );
  await assert.rejects(
    () => engine.stepPlan(db, approver, wsTest.id, { planId, maxSteps: 1 }, { anchorHcsEnabled: false }),
    (e) => e.code === "forbidden"
  );

  // Cross-workspace foreign objective / plan IDOR blocked even by owner of wsVictim
  await assert.rejects(
    () =>
      engine.authorizePlan(db, outsider, wsVictim.id, {
        planId,
        mode: "wallet",
        signerAccount: "0.0.9102",
      }),
    (e) => e.code === "not_found" || e.code === "forbidden"
  );
  await assert.rejects(
    () =>
      store.reserveCapital(db, outsider, wsVictim.id, {
        walletId: wTestSet.id, // wsTest wallet used inside wsVictim
        assetId: TESTNET_USDC,
        amount: "1000000",
      }),
    (e) => e.code === "not_found" || e.code === "invalid" || e.code === "forbidden"
  );
});

test("1.4 store.listObjectives returns [] for non-members (zero leak via membership join + RLS) and API route fails closed", async () => {
  assert.deepEqual(await store.listObjectives(db, outsider, wsTest.id), []);
  assert.deepEqual(await store.listObjectives(db, removedUser, wsTest.id), []);
  assert.deepEqual(await asApp(db, outsider, "select id from objectives where workspace_id = $1", [wsTest.id]), []);
  const resGet = await objectivesRoute.GET(
    new Request(`http://localhost:3000/api/workspaces/${wsTest.id}/objectives`),
    { params: Promise.resolve({ id: wsTest.id }) }
  );
  assert.ok(resGet.status === 401 || resGet.status === 503, `Expected 401/503 for unauthenticated GET, got ${resGet.status}`);
});

// =============================================================================
// 2. POLICY & OBJECTIVE CAP TAMPERING
// =============================================================================

test("2.1 validatePolicyInput, createPolicyVersion({validate:true}), and createObjective reject invalid/overflow/tampered bounds", async () => {
  const invalidPolicies = [
    { ...basePolicy, maxPerOperationUsdc: 0 },
    { ...basePolicy, maxPerOperationUsdc: -5 },
    { ...basePolicy, maxPerOperationUsdc: Number.NaN },
    { ...basePolicy, maxPerOperationUsdc: Number.POSITIVE_INFINITY },
    { ...basePolicy, maxDailySpendUsdc: 50, maxPerOperationUsdc: 100 }, // daily < perOp
    { ...basePolicy, maxCapitalExpenditureUsdc: 300, maxDailySpendUsdc: 200 }, // capEx > daily
    { ...basePolicy, maxExecutionCostUsdc: 150, maxPerOperationUsdc: 100 }, // execCost > perOp
    { ...basePolicy, maxIntelligenceBudgetUsdc: -1 },
    { ...basePolicy, minTreasuryReserveUsdc: -1 },
    { ...basePolicy, maxSlippageBps: -1 },
    { ...basePolicy, maxSlippageBps: 10001 },
    { ...basePolicy, allowedExecutionNetworks: [] },
    { ...basePolicy, allowedOperations: [] },
  ];

  for (const p of invalidPolicies) {
    assert.throws(() => store.validatePolicyInput(p), (e) => e.code === "invalid");
    await assert.rejects(
      () => store.createPolicyVersion(db, owner, wsTest.id, p, { validate: true }),
      (e) => e.code === "invalid"
    );
  }

  // Objective tampering: disabling requireHumanApproval, exceeding policy caps, enabling forbidden cross-chain
  const futureIso = new Date(Date.now() + 3_600_000).toISOString();
  const baseConstraints = {
    maxExecutionCostUsdc: 20,
    maxIntelligenceBudgetUsdc: 5,
    maxCapitalExpenditureUsdc: 150,
    maxSlippageBps: 200,
    minTreasuryReserveUsdc: 0,
    allowCrossChainFunding: false,
    requireHumanApproval: true,
    allowedFundingSources: ["hedera_local"],
    allowedFundingNetworks: ["hedera"],
    allowedFundingAssets: ["USDC"],
    executionRestrictions: "",
  };

  await assert.rejects(
    () =>
      store.createObjective(db, owner, wsTest.id, {
        name: "Bypass Approval Flag",
        destinationAccountId: "0.0.9101",
        asset: "USDC",
        targetAmount: "10000000",
        deadline: futureIso,
        constraints: { ...baseConstraints, requireHumanApproval: false },
      }),
    (e) => e.code === "invalid"
  );

  await assert.rejects(
    () =>
      store.createObjective(db, owner, wsTest.id, {
        name: "Exceed Capital Cap",
        destinationAccountId: "0.0.9101",
        asset: "USDC",
        targetAmount: "10000000",
        deadline: futureIso,
        constraints: { ...baseConstraints, maxCapitalExpenditureUsdc: 250 },
      }),
    (e) => e.code === "invalid"
  );

  await assert.rejects(
    () =>
      store.createObjective(db, owner, wsTest.id, {
        name: "Exceed Execution Cost Cap",
        destinationAccountId: "0.0.9101",
        asset: "USDC",
        targetAmount: "10000000",
        deadline: futureIso,
        constraints: { ...baseConstraints, maxExecutionCostUsdc: 30 },
      }),
    (e) => e.code === "invalid"
  );

  await assert.rejects(
    () =>
      store.createObjective(db, owner, wsTest.id, {
        name: "Exceed Intelligence Cap",
        destinationAccountId: "0.0.9101",
        asset: "USDC",
        targetAmount: "10000000",
        deadline: futureIso,
        constraints: { ...baseConstraints, maxIntelligenceBudgetUsdc: 15 },
      }),
    (e) => e.code === "invalid"
  );

  await assert.rejects(
    () =>
      store.createObjective(db, owner, wsTest.id, {
        name: "Non-integer Base Units",
        destinationAccountId: "0.0.9101",
        asset: "USDC",
        targetAmount: "1.5",
        deadline: futureIso,
        constraints: baseConstraints,
      }),
    (e) => e.code === "invalid"
  );

  await assert.rejects(
    () =>
      store.createObjective(db, owner, wsTest.id, {
        name: "Zero Target",
        destinationAccountId: "0.0.9101",
        asset: "USDC",
        targetAmount: "0",
        deadline: futureIso,
        constraints: baseConstraints,
      }),
    (e) => e.code === "invalid"
  );
});

test("[DEFECT] 2.2 store.validatePolicyInput allows sub-micro positive float (0.0000001) that rounds to 0 base units in DB", () => {
  assert.throws(
    () =>
      store.validatePolicyInput({
        ...basePolicy,
        maxPerOperationUsdc: 0.0000001,
        maxExecutionCostUsdc: 0.0000001,
      }),
    (e) => e.code === "invalid"
  );
});

test("[DEFECT] 2.3 store.importLocalWorkspace should reject invalid financial policy caps and policy-violating objectives", async () => {
  const importRefZeroPolicy = `local-bad-policy-${randomUUID()}`;
  await assert.rejects(
    () =>
      store.importLocalWorkspace(db, owner, {
        workspace: {
          id: importRefZeroPolicy,
          name: "Tampered Imported Policy",
          mode: "wallet",
          environment: "testnet",
          settlementAccountId: "0.0.9101",
          defaultSettlementAsset: "USDC",
          displayCurrency: "USD",
          policy: {
            ...basePolicy,
            maxPerOperationUsdc: 0,
            maxDailySpendUsdc: 0,
            allowedExecutionNetworks: [],
            allowedOperations: [],
          },
        },
        objectives: [],
        obligations: [],
        providers: [],
      }),
    (e) => e.code === "invalid"
  );

  const importRefBadObj = `local-bad-obj-${randomUUID()}`;
  const res = await store.importLocalWorkspace(db, owner, {
    workspace: {
      id: importRefBadObj,
      name: "Imported Workspace Strict Policy",
      mode: "wallet",
      environment: "testnet",
      settlementAccountId: "0.0.9101",
      defaultSettlementAsset: "USDC",
      displayCurrency: "USD",
      policy: { ...basePolicy, executionPaused: true, requireHumanApproval: true, maxCapitalExpenditureUsdc: 50 },
    },
    objectives: [
      {
        id: `obj-bypass-${randomUUID()}`,
        workspaceId: importRefBadObj,
        mode: "wallet",
        environment: "testnet",
        name: "Imported Bypass Objective",
        description: "Bypasses pause, requireHumanApproval, and maxCapitalExpenditureUsdc",
        settlementAccountId: "0.0.9101",
        asset: "USDC",
        targetAmountBaseUnits: "500000000",
        deadlineIso: new Date(Date.now() + 3_600_000).toISOString(),
        status: "created",
        constraints: {
          maxExecutionCostUsdc: 500,
          maxIntelligenceBudgetUsdc: 500,
          maxCapitalExpenditureUsdc: 5000,
          maxSlippageBps: 5000,
          minTreasuryReserveUsdc: 0,
          allowCrossChainFunding: true,
          requireHumanApproval: false,
          allowedFundingSources: ["hedera_local", "unichain", "mixed"],
          allowedFundingNetworks: ["hedera", "unichain"],
          allowedFundingAssets: ["HBAR", "USDC"],
          executionRestrictions: "",
        },
      },
    ],
    obligations: [],
    providers: [],
  });
  assert.equal(res.imported, 0, "Policy-violating imported objective must not be imported cleanly");
});

test("[DEFECT] 2.4 store.updateObjective status-only draft->created transition should revalidate against current financial policy & executionPaused", async () => {
  const wsPauseTest = await store.createWorkspace(db, owner, {
    name: "Draft Promotion Test",
    environment: "testnet",
    settlementAccountId: "0.0.9101",
    settlementAsset: "USDC",
    displayCurrency: "USD",
    policy: basePolicy,
  });
  const draftObj = await store.createObjective(db, owner, wsPauseTest.id, {
    name: "Draft Before Policy Pause",
    destinationAccountId: "0.0.9101",
    asset: "USDC",
    targetAmount: "50000000",
    deadline: new Date(Date.now() + 3_600_000).toISOString(),
    status: "draft",
    constraints: {
      maxExecutionCostUsdc: 20,
      maxIntelligenceBudgetUsdc: 5,
      maxCapitalExpenditureUsdc: 150,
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

  // Tighten policy + enable emergency stop AFTER draft was saved
  await store.createPolicyVersion(
    db,
    owner,
    wsPauseTest.id,
    {
      ...basePolicy,
      maxCapitalExpenditureUsdc: 10,
      executionPaused: true,
    },
    { validate: true }
  );

  // Promoting draft -> created without editing terms must be blocked by policy/pause checks
  await assert.rejects(
    () => store.updateObjective(db, owner, wsPauseTest.id, draftObj.id, { status: "created" }),
    (e) => e.code === "conflict" || e.code === "invalid"
  );
});

// =============================================================================
// 3. CUMULATIVE & SPLIT-OPERATION SPEND CAP BYPASSES
// =============================================================================

test("3.1 Multi-operation plan splitting under maxPerOperationUsdc still enforces maxCapitalExpenditureUsdc & maxDailySpendUsdc", async () => {
  const wsSplit = await store.createWorkspace(db, owner, {
    name: "Split Op Cap Test",
    environment: "testnet",
    settlementAccountId: "0.0.9101",
    settlementAsset: "USDC",
    displayCurrency: "USD",
    policy: {
      ...basePolicy,
      maxPerOperationUsdc: 100,
      maxCapitalExpenditureUsdc: 150,
      maxDailySpendUsdc: 150,
    },
  });
  await sql("insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'approver')", [
    wsSplit.id,
    approver,
  ]);
  const wSplit = await store.addWorkspaceWallet(db, owner, wsSplit.id, {
    network: "hedera-testnet",
    address: "0.0.9101",
    role: "settlement",
  });
  await sql(
    `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at)
     values ($1, $2, 'hedera-testnet', 'HBAR', '500000000000', 'mirror_node', now()),
            ($1, $2, 'hedera-testnet', $3, '1000000000', 'mirror_node', now())`,
    [wsSplit.id, wSplit.id, TESTNET_USDC]
  );

  // Independently expected: 90 + 90 = 180 USDC > 150 USDC capEx even though each op <= 100 USDC
  const expectedSplitTotal = independentUsdcUnits(90) + independentUsdcUnits(90);
  assert.ok(expectedSplitTotal > independentUsdcUnits(150));

  const { overview } = await seedCompiledPlan({
    workspace: wsSplit,
    walletId: wSplit.id,
    targetAmount: expectedSplitTotal.toString(),
    objectiveConstraints: { maxCapitalExpenditureUsdc: 150 },
    ops: [
      {
        actionId: "split-1",
        expectedOut: independentUsdcUnits(90).toString(),
        amtIn: "1000000000",
        maxFeeUsdc: "100000",
        walletId: wSplit.id,
      },
      {
        actionId: "split-2",
        expectedOut: independentUsdcUnits(90).toString(),
        amtIn: "1000000000",
        maxFeeUsdc: "100000",
        walletId: wSplit.id,
        dependsOn: ["split-1"],
      },
    ],
  });

  await assert.rejects(
    () =>
      engine.authorizePlan(db, approver, wsSplit.id, {
        planId: overview.plan.id,
        mode: "wallet",
        signerAccount: "0.0.9101",
      }),
    (e) => e.code === "conflict"
  );
});

test("[DEFECT] 3.2 authorizeExecutionPlan must enforce cumulative maxCapitalExpenditureUsdc across multiple plans for the same objective", async () => {
  const wsCumul = await store.createWorkspace(db, owner, {
    name: "Cumulative Obj CapEx Test",
    environment: "testnet",
    settlementAccountId: "0.0.9101",
    settlementAsset: "USDC",
    displayCurrency: "USD",
    policy: {
      ...basePolicy,
      maxPerOperationUsdc: 100,
      maxCapitalExpenditureUsdc: 100,
      maxDailySpendUsdc: 500, // daily high enough not to mask objective capEx failure
    },
  });
  await sql("insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'approver')", [
    wsCumul.id,
    approver,
  ]);
  const wCumul = await store.addWorkspaceWallet(db, owner, wsCumul.id, {
    network: "hedera-testnet",
    address: "0.0.9101",
    role: "settlement",
  });
  await sql(
    `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at)
     values ($1, $2, 'hedera-testnet', 'HBAR', '500000000000', 'mirror_node', now()),
            ($1, $2, 'hedera-testnet', $3, '1000000000', 'mirror_node', now())`,
    [wsCumul.id, wCumul.id, TESTNET_USDC]
  );

  // Objective has maxCapitalExpenditureUsdc = 100 USDC. Plan 1 authorizes 80 USDC.
  const first = await seedCompiledPlan({
    workspace: wsCumul,
    walletId: wCumul.id,
    targetAmount: independentUsdcUnits(80).toString(),
    objectiveConstraints: { maxCapitalExpenditureUsdc: 100 },
    ops: [
      {
        actionId: "cumul-1",
        expectedOut: independentUsdcUnits(80).toString(),
        amtIn: "1000000000",
        maxFeeUsdc: "100000",
        walletId: wCumul.id,
      },
    ],
  });
  await engine.authorizePlan(db, approver, wsCumul.id, {
    planId: first.overview.plan.id,
    mode: "wallet",
    signerAccount: "0.0.9101",
  });

  // Plan 2 on SAME objective tries to authorize another 80 USDC (total 160 USDC > 100 USDC cap!)
  const second = await seedCompiledPlan({
    workspace: wsCumul,
    objectiveId: first.obj.id,
    walletId: wCumul.id,
    targetAmount: independentUsdcUnits(80).toString(),
    ops: [
      {
        actionId: "cumul-2",
        expectedOut: independentUsdcUnits(80).toString(),
        amtIn: "1000000000",
        maxFeeUsdc: "100000",
        walletId: wCumul.id,
      },
    ],
  });
  await assert.rejects(
    () =>
      engine.authorizePlan(db, approver, wsCumul.id, {
        planId: second.overview.plan.id,
        mode: "wallet",
        signerAccount: "0.0.9101",
      }),
    (e) => e.code === "conflict"
  );
});

test("[DEFECT] 3.3 estimatePlanMaxAmountUsdc / authorizeExecutionPlan must not zero-value non-stablecoin operations without amountUsdc", async () => {
  const wsNonStable = await store.createWorkspace(db, owner, {
    name: "Non-Stablecoin Cap Bypass",
    environment: "testnet",
    settlementAccountId: "0.0.9101",
    settlementAsset: "HBAR",
    displayCurrency: "USD",
    policy: {
      ...basePolicy,
      maxPerOperationUsdc: 10,
      maxCapitalExpenditureUsdc: 10,
      maxDailySpendUsdc: 10,
      maxExecutionCostUsdc: 5,
    },
  });
  await sql("insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'approver')", [
    wsNonStable.id,
    approver,
  ]);
  const wNs = await store.addWorkspaceWallet(db, owner, wsNonStable.id, {
    network: "hedera-testnet",
    address: "0.0.9101",
    role: "settlement",
  });
  await sql(
    `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at)
     values ($1, $2, 'hedera-testnet', 'HBAR', '5000000000000', 'mirror_node', now())`,
    [wsNonStable.id, wNs.id]
  );

  // Objective & plan spending 10,000 HBAR (1e12 tinybars) with non-stablecoin assetId/outputAssetId & no amountUsdc
  const { overview } = await seedCompiledPlan({
    workspace: wsNonStable,
    walletId: wNs.id,
    asset: "HBAR",
    targetAmount: "1000000000000",
    objectiveConstraints: { maxCapitalExpenditureUsdc: 10, maxExecutionCostUsdc: 5 },
    ops: [
      {
        actionId: "hbar-blind-op",
        assetId: "HBAR",
        outputAssetId: "HBAR",
        amtIn: "1000000000000",
        expectedOut: "1000000000000",
        minOut: "1000000000000",
        maxFeeUsdc: "100000", // 0.10 USDC fee < 10 USDC cap
        walletId: wNs.id,
      },
    ],
  });

  // Authorization must fail or reject unpriced capital instead of recording max_amount_usdc = 100000 (0.10 USDC)
  await assert.rejects(
    () =>
      engine.authorizePlan(db, approver, wsNonStable.id, {
        planId: overview.plan.id,
        mode: "wallet",
        signerAccount: "0.0.9101",
      }),
    (e) => e.code === "conflict" || e.code === "invalid"
  );
});

test("[DEFECT] 3.4 authorizeExecutionPlan daily spend enforcement should account for settled x402_payments spend", async () => {
  const wsX402Daily = await store.createWorkspace(db, owner, {
    name: "Cross-Channel Daily Spend Test",
    environment: "testnet",
    settlementAccountId: "0.0.9101",
    settlementAsset: "USDC",
    displayCurrency: "USD",
    policy: {
      ...basePolicy,
      maxPerOperationUsdc: 100,
      maxCapitalExpenditureUsdc: 100,
      maxDailySpendUsdc: 100,
      maxIntelligenceBudgetUsdc: 80,
    },
  });
  await sql("insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'approver')", [
    wsX402Daily.id,
    approver,
  ]);
  const wDaily = await store.addWorkspaceWallet(db, owner, wsX402Daily.id, {
    network: "hedera-testnet",
    address: "0.0.9101",
    role: "settlement",
  });
  await sql(
    `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at)
     values ($1, $2, 'hedera-testnet', 'HBAR', '500000000000', 'mirror_node', now()),
            ($1, $2, 'hedera-testnet', $3, '1000000000', 'mirror_node', now())`,
    [wsX402Daily.id, wDaily.id, TESTNET_USDC]
  );

  // Record a settled 60 USDC x402 payment today (out of 100 USDC workspace daily cap -> 40 USDC left)
  const provId = (
    await sql(
      `insert into evidence_providers
         (workspace_id, ens_name, resolved_address, service_category, endpoint, authorization_scope, authorization_status, max_price_usdc)
       values ($1, 'feed.axiom-test.eth', '0x2222222222222222222222222222222222222222', 'market_quote', 'https://feed.invalid/x402', 'x402', 'authorized', 80000000)
       returning id`,
      [wsX402Daily.id]
    )
  ).rows[0].id;
  await sql(
    `insert into x402_payments
       (workspace_id, provider_id, endpoint, scheme, network, asset, amount, pay_to, nonce, idempotency_key, facilitator_url, requirements, status, expires_at)
     values ($1, $2, 'https://feed.invalid/x402', 'exact', 'eip155:84532', '0x036cbd53842c5426634e7929541ec2318f3dcf7e',
             60000000, '0x2222222222222222222222222222222222222222', 'nonce-daily-1', $3, 'https://facilitator.axiom.invalid', '{}', 'settled', now() + interval '1 hour')`,
    [wsX402Daily.id, provId, `idem-daily-${randomUUID()}`]
  );

  // Plan tries to authorize 60 USDC (60 x402 + 60 plan = 120 USDC > 100 USDC daily cap)
  const { overview } = await seedCompiledPlan({
    workspace: wsX402Daily,
    walletId: wDaily.id,
    targetAmount: independentUsdcUnits(60).toString(),
    objectiveConstraints: { maxCapitalExpenditureUsdc: 100 },
    ops: [
      {
        actionId: "daily-cross-1",
        expectedOut: independentUsdcUnits(60).toString(),
        amtIn: "1000000000",
        maxFeeUsdc: "100000",
        walletId: wDaily.id,
      },
    ],
  });
  await assert.rejects(
    () =>
      engine.authorizePlan(db, approver, wsX402Daily.id, {
        planId: overview.plan.id,
        mode: "wallet",
        signerAccount: "0.0.9101",
      }),
    (e) => e.code === "conflict"
  );
});

test("[DEFECT] 3.5 stepPlan directly from authorized + updateObjective must not revoke submitted authorization or erase 24h dailyUsed", async () => {
  const wsErase = await store.createWorkspace(db, owner, {
    name: "Daily Used Erasure Test",
    environment: "testnet",
    settlementAccountId: "0.0.9101",
    settlementAsset: "USDC",
    displayCurrency: "USD",
    policy: { ...basePolicy, maxPerOperationUsdc: 90, maxDailySpendUsdc: 100, maxCapitalExpenditureUsdc: 100 },
  });
  await sql(
    "insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'approver'), ($1, $3, 'operator')",
    [wsErase.id, approver, operator]
  );
  const wErase = await store.addWorkspaceWallet(db, owner, wsErase.id, {
    network: "hedera-testnet",
    address: "0.0.9101",
    role: "settlement",
  });
  await sql(
    `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at)
     values ($1, $2, 'hedera-testnet', 'HBAR', '500000000000', 'mirror_node', now()),
            ($1, $2, 'hedera-testnet', $3, '1000000000', 'mirror_node', now())`,
    [wsErase.id, wErase.id, TESTNET_USDC]
  );

  // Plan 1: 80 USDC authorized + stepped directly (without controlPlan('start'))
  const p1 = await seedCompiledPlan({
    workspace: wsErase,
    walletId: wErase.id,
    targetAmount: independentUsdcUnits(80).toString(),
    objectiveConstraints: { maxCapitalExpenditureUsdc: 90 },
    ops: [
      {
        actionId: "erase-1",
        expectedOut: independentUsdcUnits(80).toString(),
        amtIn: "500000000",
        maxFeeUsdc: "100000",
        walletId: wErase.id,
      },
    ],
  });
  await engine.authorizePlan(db, approver, wsErase.id, {
    planId: p1.overview.plan.id,
    mode: "agent",
    signerAccount: "0.0.9101",
    walletId: wErase.id,
  });

  // Step without calling controlPlan('start') — submits op on-chain
  await engine.stepPlan(
    db,
    operator,
    wsErase.id,
    { planId: p1.overview.plan.id, maxSteps: 1 },
    {
      anchorHcsEnabled: false,
      submitHook: async () => ({
        submitted: true,
        status: "submitted",
        txReference: `0.0.9101@${Date.now()}.000000001`,
      }),
    }
  );

  // Since plan is executing/submitted, mutating terms of Objective 1 must NOT succeed or revoke Plan 1's authorization
  await assert.rejects(
    () => store.updateObjective(db, owner, wsErase.id, p1.obj.id, { name: "Tampered Post-Submit Name" }),
    (e) => e.code === "conflict"
  );
});

// =============================================================================
// 4. SELF-APPROVAL, EXPIRED/REVOKED AUTHS, EXECUTION PAUSED STOP
// =============================================================================

test("4.1 Expired/revoked authorizations and executionPaused emergency stop enforcement", async () => {
  const wsPause = await store.createWorkspace(db, owner, {
    name: "Pause & Expiry Test",
    environment: "testnet",
    settlementAccountId: "0.0.9101",
    settlementAsset: "USDC",
    displayCurrency: "USD",
    policy: basePolicy,
  });
  await sql(
    "insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'approver'), ($1, $3, 'operator')",
    [wsPause.id, approver, operator]
  );
  const wP = await store.addWorkspaceWallet(db, owner, wsPause.id, {
    network: "hedera-testnet",
    address: "0.0.9101",
    role: "settlement",
  });
  await sql(
    `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at)
     values ($1, $2, 'hedera-testnet', 'HBAR', '500000000000', 'mirror_node', now()),
            ($1, $2, 'hedera-testnet', $3, '1000000000', 'mirror_node', now())`,
    [wsPause.id, wP.id, TESTNET_USDC]
  );

  const pRevoked = await seedCompiledPlan({
    workspace: wsPause,
    walletId: wP.id,
    targetAmount: independentUsdcUnits(20).toString(),
  });
  const authRev = await engine.authorizePlan(db, approver, wsPause.id, {
    planId: pRevoked.overview.plan.id,
    mode: "agent",
    signerAccount: "0.0.9101",
    walletId: wP.id,
  });
  // Revoke authorization directly
  await sql("update authorizations set revoked_at = now() where id = $1", [authRev.authorizationId]);

  const safetyRev = await safety.verifyPreSubmissionSafety(db, operator, wsPause.id, {
    authorizationId: authRev.authorizationId,
    operationId: pRevoked.overview.operations[0].id,
  });
  assert.equal(safetyRev.allowed, false);

  const stepRev = await engine.stepPlan(
    db,
    operator,
    wsPause.id,
    { planId: pRevoked.overview.plan.id, maxSteps: 1 },
    { anchorHcsEnabled: false, submitHook: async () => assert.fail("Revoked auth must never call submitHook") }
  );
  assert.equal(stepRev.auditRecordId, null);
  const revOp = (
    await sql("select status, submission_count from execution_plan_operations where id = $1", [
      pRevoked.overview.operations[0].id,
    ])
  ).rows[0];
  assert.equal(revOp.submission_count, 0);
  assert.equal(revOp.status, "blocked");

  // Test expired auth rejected by verifyPreSubmissionSafety & stepPlan
  const pExp = await seedCompiledPlan({
    workspace: wsPause,
    walletId: wP.id,
    targetAmount: independentUsdcUnits(20).toString(),
  });
  const authExp = await engine.authorizePlan(db, approver, wsPause.id, {
    planId: pExp.overview.plan.id,
    mode: "agent",
    signerAccount: "0.0.9101",
    walletId: wP.id,
    expirySeconds: 60,
  });
  const futureCheck = await safety.verifyPreSubmissionSafety(db, operator, wsPause.id, {
    authorizationId: authExp.authorizationId,
    operationId: pExp.overview.operations[0].id,
    nowIso: new Date(Date.now() + 120_000).toISOString(),
  });
  assert.equal(futureCheck.allowed, false);

  // Test executionPaused across createObjective, createAgentRun, authorizePlan, controlPlan, stepPlan
  const pLive = await seedCompiledPlan({
    workspace: wsPause,
    walletId: wP.id,
    targetAmount: independentUsdcUnits(20).toString(),
  });
  const authLive = await engine.authorizePlan(db, approver, wsPause.id, {
    planId: pLive.overview.plan.id,
    mode: "agent",
    signerAccount: "0.0.9101",
    walletId: wP.id,
  });

  // Pause workspace emergency stop
  await store.createPolicyVersion(
    db,
    approver,
    wsPause.id,
    { ...basePolicy, executionPaused: true },
    { validate: true }
  );

  // Blocked: createObjective, createAgentRun, authorizePlan, controlPlan('start'), verifyPreSubmissionSafety, stepPlan new submission
  await assert.rejects(
    () =>
      store.createObjective(db, owner, wsPause.id, {
        name: "Paused Obj",
        destinationAccountId: "0.0.9101",
        asset: "USDC",
        targetAmount: "10000000",
        deadline: new Date(Date.now() + 3_600_000).toISOString(),
        constraints: {
          maxExecutionCostUsdc: 10,
          maxIntelligenceBudgetUsdc: 1,
          maxCapitalExpenditureUsdc: 50,
          maxSlippageBps: 100,
          minTreasuryReserveUsdc: 0,
          allowCrossChainFunding: false,
          requireHumanApproval: true,
          allowedFundingSources: ["hedera_local"],
          allowedFundingNetworks: ["hedera"],
          allowedFundingAssets: ["USDC"],
          executionRestrictions: "",
        },
      }),
    (e) => e.code === "conflict"
  );
  await assert.rejects(
    () =>
      agentMod.createAgentRun(db, owner, wsPause.id, pLive.obj.id, {
        mode: "single_pass",
        stage: "investigate",
      }),
    (e) => e.code === "conflict" || e.code === "forbidden"
  );
  await assert.rejects(
    () => engine.controlPlan(db, operator, wsPause.id, { planId: pLive.overview.plan.id, action: "start" }),
    (e) => e.code === "conflict"
  );
  const pauseCheck = await safety.verifyPreSubmissionSafety(db, operator, wsPause.id, {
    authorizationId: authLive.authorizationId,
    operationId: pLive.overview.operations[0].id,
  });
  assert.equal(pauseCheck.allowed, false);

  const pausedStep = await engine.stepPlan(
    db,
    operator,
    wsPause.id,
    { planId: pLive.overview.plan.id, maxSteps: 1 },
    { anchorHcsEnabled: false, submitHook: async () => assert.fail("executionPaused must block submitHook") }
  );
  assert.equal(pausedStep.processedOps, 0);

  // Mainnet execution guard must always reject mainnet workspaces
  assert.throws(
    () => safety.assertMainnetExecutionDisabled("hedera-mainnet", "mainnet"),
    (e) => e.code === "forbidden"
  );
});

test("[DEFECT] 4.2 Self-approval: same user (owner) authorizing an execution plan must not be able to submit/execute it in a multi-member workspace", async () => {
  const { overview } = await seedCompiledPlan({ targetAmount: independentUsdcUnits(15).toString() });
  // Owner authorizes the plan (owner has approver permission)
  await engine.authorizePlan(db, owner, wsTest.id, {
    planId: overview.plan.id,
    mode: "agent",
    signerAccount: "0.0.9101",
    walletId: wTestSet.id,
  });

  // Same owner attempts to step/execute their own authorization while workspace has distinct operator members
  let hookCalled = false;
  const res = await engine.stepPlan(
    db,
    owner,
    wsTest.id,
    { planId: overview.plan.id, maxSteps: 1 },
    {
      anchorHcsEnabled: false,
      submitHook: async () => {
        hookCalled = true;
        return { submitted: true, status: "submitted", txReference: "0.0.9101@1700000000.000000001" };
      },
    }
  );
  assert.equal(hookCalled, false, "Authorizer must not be permitted to execute own financial authorization");
  assert.equal(res.processedOps, 0);

  // Distinct operator CAN still execute the plan after authorizer was blocked
  let opHookCalled = false;
  const opRes = await engine.stepPlan(
    db,
    operator,
    wsTest.id,
    { planId: overview.plan.id, maxSteps: 1 },
    {
      anchorHcsEnabled: false,
      submitHook: async () => {
        opHookCalled = true;
        return { submitted: true, status: "submitted", txReference: "0.0.9101@1700000000.000000002" };
      },
    }
  );
  assert.equal(opHookCalled, true, "Distinct operator must remain able to step plan");
  assert.equal(opRes.processedOps, 1);

  // Single-owner workspace (only 1 non-viewer writer/approver) preserves single-owner testnet usability
  const wsSolo = await store.createWorkspace(db, owner, {
    name: "Solo Testnet Owner Workspace",
    environment: "testnet",
    settlementAccountId: "0.0.9101",
    settlementAsset: "USDC",
    displayCurrency: "USD",
    policy: basePolicy,
  });
  const wSolo = await store.addWorkspaceWallet(db, owner, wsSolo.id, {
    network: "hedera-testnet",
    address: "0.0.9101",
    role: "settlement",
  });
  await sql(
    `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at)
     values ($1, $2, 'hedera-testnet', 'HBAR', '500000000000', 'mirror_node', now()),
            ($1, $2, 'hedera-testnet', $3, '1000000000', 'mirror_node', now())`,
    [wsSolo.id, wSolo.id, TESTNET_USDC]
  );
  const soloPlan = await seedCompiledPlan({
    workspace: wsSolo,
    user: owner,
    walletId: wSolo.id,
    targetAmount: independentUsdcUnits(15).toString(),
  });
  await engine.authorizePlan(db, owner, wsSolo.id, {
    planId: soloPlan.overview.plan.id,
    mode: "agent",
    signerAccount: "0.0.9101",
    walletId: wSolo.id,
  });
  let soloHookCalled = false;
  const soloStep = await engine.stepPlan(
    db,
    owner,
    wsSolo.id,
    { planId: soloPlan.overview.plan.id, maxSteps: 1 },
    {
      anchorHcsEnabled: false,
      submitHook: async () => {
        soloHookCalled = true;
        return { submitted: true, status: "submitted", txReference: "0.0.9101@1700000000.000000003" };
      },
    }
  );
  assert.equal(soloHookCalled, true, "Single-owner workspace must allow owner self-execution on testnet");
  assert.equal(soloStep.processedOps, 1);
});

test("[DEFECT] 4.3 controlExecutionPlan('start') and claimEligiblePlanOperations must reject plans whose authorization is already revoked or expired", async () => {
  const { overview } = await seedCompiledPlan({ targetAmount: independentUsdcUnits(15).toString() });
  const auth = await engine.authorizePlan(db, approver, wsTest.id, {
    planId: overview.plan.id,
    mode: "agent",
    signerAccount: "0.0.9101",
    walletId: wTestSet.id,
  });
  await sql("update authorizations set revoked_at = now() where id = $1", [auth.authorizationId]);

  await assert.rejects(
    () => engine.controlPlan(db, operator, wsTest.id, { planId: overview.plan.id, action: "start" }),
    (e) => e.code === "conflict" || e.code === "forbidden"
  );
  await assert.rejects(
    () => coordinator.claimEligiblePlanOperations(db, operator, wsTest.id, overview.plan.id),
    (e) => e.code === "conflict" || e.code === "forbidden"
  );

  // Also reject expired authorization on controlPlan('start') and claimEligiblePlanOperations
  const expPlan = await seedCompiledPlan({ targetAmount: independentUsdcUnits(15).toString() });
  await engine.authorizePlan(db, approver, wsTest.id, {
    planId: expPlan.overview.plan.id,
    mode: "agent",
    signerAccount: "0.0.9101",
    walletId: wTestSet.id,
    expirySeconds: 0.05,
  });
  await new Promise((r) => setTimeout(r, 150));
  await assert.rejects(
    () => engine.controlPlan(db, operator, wsTest.id, { planId: expPlan.overview.plan.id, action: "start" }),
    (e) => e.code === "conflict" || e.code === "forbidden"
  );
  await assert.rejects(
    () => coordinator.claimEligiblePlanOperations(db, operator, wsTest.id, expPlan.overview.plan.id),
    (e) => e.code === "conflict" || e.code === "forbidden"
  );
});

test("[DEFECT] 4.4 validateOperationSigningAuthority reads scope_payload.mode instead of scope_payload.binding.mode ('agent')", async () => {
  const { overview } = await seedCompiledPlan({
    targetAmount: independentUsdcUnits(12).toString(),
    ops: [
      {
        actionId: "mode-bug-1",
        expectedOut: independentUsdcUnits(12).toString(),
        amtIn: "500000000",
        maxFeeUsdc: "100000",
        walletId: wTestSet.id,
      },
    ],
  });
  await engine.authorizePlan(db, approver, wsTest.id, {
    planId: overview.plan.id,
    mode: "agent",
    signerAccount: "0.0.9101",
    walletId: wTestSet.id,
  });

  // Remove expected_effects.mode while leaving authentic scope_payload.binding.mode = 'agent'
  await sql("update execution_plan_operations set expected_effects = '{}'::jsonb where id = $1", [
    overview.operations[0].id,
  ]);
  let agentSubmitCalled = false;
  await engine.stepPlan(
    db,
    operator,
    wsTest.id,
    { planId: overview.plan.id, maxSteps: 1 },
    {
      anchorHcsEnabled: false,
      submitHook: async () => {
        agentSubmitCalled = true;
        return { submitted: true, status: "submitted", txReference: "0.0.9101@1700000011.000000001" };
      },
    }
  );
  assert.equal(agentSubmitCalled, true);
  const modeAttempt = (
    await sql("select mode from execution_submission_attempts where operation_id = $1 limit 1", [
      overview.operations[0].id,
    ])
  ).rows[0];
  assert.equal(
    modeAttempt?.mode,
    "agent",
    `validateOperationSigningAuthority misread mode as '${modeAttempt?.mode}' because it checks scope_payload.mode instead of scope_payload.binding.mode`
  );
});

// =============================================================================
// 5. CONCURRENT TOCTOU RACES, SLOTS & IDEMPOTENCY COLLISIONS
// =============================================================================

test("5.1 Concurrent reserveCapital and same-plan authorizePlan serialize safely; fencing & idempotency collisions block replays", async () => {
  // Concurrent reserveCapital on small balance
  const wsRace = await store.createWorkspace(db, owner, {
    name: "Race Serialization Test",
    environment: "testnet",
    settlementAccountId: "0.0.9101",
    settlementAsset: "USDC",
    displayCurrency: "USD",
    policy: basePolicy,
  });
  await sql("insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'approver')", [
    wsRace.id,
    approver,
  ]);
  const wRace = await store.addWorkspaceWallet(db, owner, wsRace.id, {
    network: "hedera-testnet",
    address: "0.0.9101",
    role: "settlement",
  });
  await sql(
    `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at)
     values ($1, $2, 'hedera-testnet', $3, '10000000', 'mirror_node', now()),
            ($1, $2, 'hedera-testnet', 'HBAR', '50000000000', 'mirror_node', now())`,
    [wsRace.id, wRace.id, TESTNET_USDC]
  );

  const reserveObj = await store.createObjective(db, owner, wsRace.id, {
    name: "Race Reserve Objective",
    destinationAccountId: "0.0.9101",
    asset: "USDC",
    targetAmount: "10000000",
    deadline: new Date(Date.now() + 3_600_000).toISOString(),
    constraints: {
      maxExecutionCostUsdc: 20,
      maxIntelligenceBudgetUsdc: 2,
      maxCapitalExpenditureUsdc: 150,
      maxSlippageBps: 150,
      minTreasuryReserveUsdc: 0,
      allowCrossChainFunding: false,
      requireHumanApproval: true,
      allowedFundingSources: ["hedera_local"],
      allowedFundingNetworks: ["hedera"],
      allowedFundingAssets: ["USDC"],
      executionRestrictions: "",
    },
  });

  // Two 6 USDC reservations against 10 USDC balance -> exactly 1 succeeds, 1 conflicts
  const reserveResults = await Promise.allSettled([
    store.reserveCapital(db, owner, wsRace.id, {
      walletId: wRace.id,
      assetId: TESTNET_USDC,
      amount: "6000000",
      objectiveId: reserveObj.id,
    }),
    store.reserveCapital(db, owner, wsRace.id, {
      walletId: wRace.id,
      assetId: TESTNET_USDC,
      amount: "6000000",
      objectiveId: reserveObj.id,
    }),
  ]);
  const resOk = reserveResults.filter((r) => r.status === "fulfilled");
  const resFail = reserveResults.filter((r) => r.status === "rejected");
  assert.equal(
    resOk.length,
    1,
    `Expected 1 fulfilled reserveCapital; failures=${JSON.stringify(
      resFail.map((f) => ({ name: f.reason?.name, code: f.reason?.code, msg: f.reason?.message }))
    )}`
  );
  assert.equal(resFail.length, 1);
  assert.equal(resFail[0].reason.code, "conflict");

  // Two concurrent authorizePlan calls on SAME plan -> exactly 1 succeeds
  const { overview } = await seedCompiledPlan({
    workspace: wsRace,
    walletId: wRace.id,
    targetAmount: "10000000",
    ops: [
      {
        actionId: "race-op-1",
        expectedOut: "10000000",
        amtIn: "100000000",
        maxFeeUsdc: "100000",
        walletId: wRace.id,
      },
    ],
  });
  const authRace = await Promise.allSettled([
    engine.authorizePlan(db, approver, wsRace.id, {
      planId: overview.plan.id,
      mode: "wallet",
      signerAccount: "0.0.9101",
      walletId: wRace.id,
    }),
    engine.authorizePlan(db, approver, wsRace.id, {
      planId: overview.plan.id,
      mode: "wallet",
      signerAccount: "0.0.9101",
      walletId: wRace.id,
    }),
  ]);
  assert.equal(authRace.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(authRace.filter((r) => r.status === "rejected").length, 1);

  // recordExecutionOperation idempotency collision rejects different payload with 409 conflict
  const execRow = (
    await sql(
      `insert into executions (workspace_id, objective_id, strategy_id, authorization_id, idempotency_key)
       values ($1, $2, $3, $4, $5) returning id`,
      [wsRace.id, overview.plan.objectiveId, overview.plan.strategyId, authRace.find((r) => r.status === "fulfilled").value.authorizationId, `exec-${randomUUID()}`]
    )
  ).rows[0];
  const idemKey = `op-idem-${randomUUID()}`;
  const op1 = await store.recordExecutionOperation(db, owner, wsRace.id, {
    executionId: execRow.id,
    walletId: wRace.id,
    network: "hedera-testnet",
    sequence: 0,
    kind: "local-swap",
    assetId: TESTNET_USDC,
    amount: "1000000",
    idempotencyKey: idemKey,
  });
  const opReplay = await store.recordExecutionOperation(db, owner, wsRace.id, {
    executionId: execRow.id,
    walletId: wRace.id,
    network: "hedera-testnet",
    sequence: 0,
    kind: "local-swap",
    assetId: TESTNET_USDC,
    amount: "1000000",
    idempotencyKey: idemKey,
  });
  assert.equal(opReplay.id, op1.id);
  await assert.rejects(
    () =>
      store.recordExecutionOperation(db, owner, wsRace.id, {
        executionId: execRow.id,
        walletId: wRace.id,
        network: "hedera-testnet",
        sequence: 0,
        kind: "local-swap",
        assetId: TESTNET_USDC,
        amount: "9999999", // tampered amount with same idempotencyKey
        idempotencyKey: idemKey,
      }),
    (e) => e.code === "conflict"
  );
});

test("[DEFECT] 5.2 authorizeExecutionPlan must acquire workspace FOR UPDATE lock BEFORE reading 24h dailyUsed and inserting authorization", async () => {
  const { overview } = await seedCompiledPlan({ targetAmount: independentUsdcUnits(15).toString() });
  const sqlLog = [];
  const tracedDb = {
    query: (text, params) => db.query(text, params),
    connect: async () => {
      const client = await db.connect();
      return {
        query: (text, params) => {
          sqlLog.push(String(text).replace(/\s+/g, " ").trim().toLowerCase());
          return client.query(text, params);
        },
        release: (err) => client.release(err),
      };
    },
  };

  await engine.authorizePlan(tracedDb, approver, wsTest.id, {
    planId: overview.plan.id,
    mode: "wallet",
    signerAccount: "0.0.9101",
    walletId: wTestSet.id,
  });

  const dailyUsedIdx = sqlLog.findIndex((s) => s.includes("sum(max_amount_usdc)") && s.includes("from authorizations"));
  const insertAuthIdx = sqlLog.findIndex((s) => s.includes("insert into authorizations"));
  const wsLockIdx = sqlLog.findIndex(
    (s) => s.includes("from workspaces") && s.includes("for update") && s.indexOf("from workspaces") < s.indexOf("for update")
  );
  assert.ok(dailyUsedIdx !== -1 && insertAuthIdx !== -1, "Expected dailyUsed query and authorization insert");
  assert.ok(
    wsLockIdx !== -1 && wsLockIdx < dailyUsedIdx && wsLockIdx < insertAuthIdx,
    `Workspace FOR UPDATE lock index (${wsLockIdx}) must precede dailyUsed (${dailyUsedIdx}) & insert (${insertAuthIdx})`
  );
});

test("[DEFECT] 5.3 Concurrent x402 approve_and_settle calls must not exceed objective max_intelligence_budget_usdc (TOCTOU)", async () => {
  const wsX = await store.createWorkspace(db, owner, {
    name: "x402 Objective TOCTOU",
    environment: "testnet",
    settlementAccountId: "0.0.9101",
    settlementAsset: "USDC",
    displayCurrency: "USD",
    policy: { ...basePolicy, maxIntelligenceBudgetUsdc: 10 }, // workspace 10 USDC
  });
  await sql("insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'approver')", [
    wsX.id,
    approver,
  ]);
  const objX = await store.createObjective(db, owner, wsX.id, {
    name: "Tight Intel Cap Obj",
    destinationAccountId: "0.0.9101",
    asset: "USDC",
    targetAmount: "10000000",
    deadline: new Date(Date.now() + 3_600_000).toISOString(),
    constraints: {
      maxExecutionCostUsdc: 20,
      maxIntelligenceBudgetUsdc: 2, // objective only allows 2 USDC
      maxCapitalExpenditureUsdc: 150,
      maxSlippageBps: 150,
      minTreasuryReserveUsdc: 0,
      allowCrossChainFunding: false,
      requireHumanApproval: true,
      allowedFundingSources: ["hedera_local"],
      allowedFundingNetworks: ["hedera"],
      allowedFundingAssets: ["USDC"],
      executionRestrictions: "",
    },
  });

  const payTo = "0x3333333333333333333333333333333333333333";
  const provId = (
    await sql(
      `insert into evidence_providers
         (workspace_id, ens_name, resolved_address, service_category, endpoint, authorization_scope, authorization_status, max_price_usdc, ens_status, verified_at)
       values ($1, 'intel.axiom-test.eth', $2, 'market_quote', 'https://intel.axiom.invalid/v1', 'x402', 'authorized', 5000000, 'resolved', now())
       returning id`,
      [wsX.id, payTo]
    )
  ).rows[0].id;

  const challengeReq = {
    x402Version: 2,
    accepts: [
      {
        scheme: "exact",
        network: "eip155:84532",
        amount: "1500000", // 1.5 USDC each; 1.5 + 1.5 = 3.0 USDC > 2.0 USDC obj cap!
        asset: "0x036cbd53842c5426634e7929541ec2318f3dcf7e",
        payTo,
        maxTimeoutSeconds: 600,
      },
    ],
  };

  const payIds = [];
  for (let i = 0; i < 2; i++) {
    const pid = (
      await sql(
        `insert into x402_payments
           (workspace_id, provider_id, objective_id, endpoint, scheme, network, asset, amount, pay_to, nonce, idempotency_key, facilitator_url, requirements, status, expires_at)
         values ($1, $2, $3, 'https://intel.axiom.invalid/v1/quote', 'exact', 'eip155:84532', '0x036cbd53842c5426634e7929541ec2318f3dcf7e',
                 1500000, $4, $5, $6, 'https://facilitator.axiom.invalid', $7, 'authorized', now() + interval '10 minutes')
         returning id`,
        [wsX.id, provId, objX.id, payTo, `nonce-race-${i}-${randomUUID()}`, `idem-x402-${i}-${randomUUID()}`, JSON.stringify(challengeReq)]
      )
    ).rows[0].id;
    payIds.push(pid);
  }

  // Barrier so both concurrent calls pass Step 1 (/claim) BEFORE either runs Step 3 (/preSettle)
  let verifyArrived = 0;
  let releaseVerify;
  const bothInVerify = new Promise((resolve) => {
    releaseVerify = resolve;
  });

  const mockFetch = async (url) => {
    const u = String(url);
    if (u.endsWith("/verify")) {
      verifyArrived++;
      if (verifyArrived >= 2) releaseVerify();
      await Promise.race([bothInVerify, new Promise((r) => setTimeout(r, 500))]);
      return new Response(JSON.stringify({ isValid: true, payer: payTo }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (u.endsWith("/settle")) {
      return new Response(JSON.stringify({ success: true, transaction: `0x${sha256Hex(randomUUID())}` }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ signal: "ok" }), {
      status: 200,
      headers: {
        "content-type": "application/json",
        "payment-response": Buffer.from(JSON.stringify({ success: true, transaction: `0x${sha256Hex("tx")}` })).toString(
          "base64"
        ),
      },
    });
  };

  const ensTrust = {
    getAuthorizedProviderPaymentDestination: async () => ({
      endpoint: "https://intel.axiom.invalid/v1",
      payTo,
      maxPriceUsdc: "5000000",
      ensStatus: "resolved",
    }),
  };

  const sigHeader = Buffer.from(
    JSON.stringify({
      x402Version: 2,
      accepted: challengeReq.accepts[0],
      payload: { authorization: { to: payTo, value: "1500000" } },
    })
  ).toString("base64");

  const x402Results = await Promise.allSettled(
    payIds.map((pid) =>
      x402.executeApprovedX402Payment(
        db,
        approver,
        wsX.id,
        pid,
        { action: "approve_and_settle", signedPaymentHeader: sigHeader },
        {
          skipDns: true,
          fetchFn: mockFetch,
          facilitatorUrl: "https://facilitator.axiom.invalid",
          ensTrust,
        }
      )
    )
  );

  const spentRow = (
    await sql(
      `select coalesce(sum(amount), 0) as total
       from x402_payments
       where workspace_id = $1 and objective_id = $2 and status in ('settling', 'settled', 'uncertain')`,
      [wsX.id, objX.id]
    )
  ).rows[0];

  assert.ok(
    BigInt(spentRow.total) >= 1_500_000n,
    `Expected at least one x402 settlement to complete; results=${JSON.stringify(
      x402Results.map((r) => (r.status === "rejected" ? `${r.reason?.code}:${r.reason?.message}` : r.value?.payment?.status))
    )}`
  );
  assert.ok(
    BigInt(spentRow.total) <= 2_000_000n,
    `Objective intelligence spend ${spentRow.total} exceeded cap 2000000 due to missing objective check in Step 3`
  );
});

test("[DEFECT] 5.4 stepExecutionLifecycle post-precheck retry drops submission_attempts row via attemptNumber collision", async () => {
  const { overview } = await seedCompiledPlan({ targetAmount: independentUsdcUnits(12).toString() });
  const planId = overview.plan.id;
  const opId = overview.operations[0].id;
  await engine.authorizePlan(db, approver, wsTest.id, {
    planId,
    mode: "agent",
    signerAccount: "0.0.9101",
    walletId: wTestSet.id,
  });

  // Cause attempt 1 to record precheck_rejected via blocked submitResult (leaving submission_count = 0),
  // then retry_safe, then submit real tx (attemptNumber = 0 + 1 = 1 collides with ON CONFLICT DO NOTHING!)
  await engine.stepPlan(
    db,
    operator,
    wsTest.id,
    { planId, maxSteps: 1 },
    {
      anchorHcsEnabled: false,
      submitHook: async () => ({
        submitted: false,
        status: "blocked",
        reason: "Simulated precheck failure before broadcast",
      }),
    }
  );
  await engine.controlPlan(db, operator, wsTest.id, { planId, action: "retry_safe" });

  await engine.stepPlan(
    db,
    operator,
    wsTest.id,
    { planId, maxSteps: 1 },
    {
      anchorHcsEnabled: false,
      submitHook: async () => ({
        submitted: true,
        status: "submitted",
        txReference: "0.0.9101@1700000099.000000001",
      }),
    }
  );

  const attempts = (
    await sql("select attempt_number, outcome from execution_submission_attempts where operation_id = $1 order by attempt_number", [
      opId,
    ])
  ).rows;
  assert.equal(attempts.length, 2, `Expected both precheck_rejected and submitted attempts, got ${JSON.stringify(attempts)}`);
  assert.equal(attempts[1].outcome, "submitted");
});

// =============================================================================
// 6. SUPABASE RLS, axiom_app ROLE, SECURITY DEFINER, search_path, pg_net / CRON
// =============================================================================

test("6.1 RLS cross-tenant isolation, append-only immutability triggers, axiom_app restrictions & SECURITY DEFINER search_path", async () => {
  // Outsider under axiom_app cannot select/insert/update victim workspace rows
  const resWs = await asApp(db, outsider, "select id from workspaces where id = $1", [wsTest.id]);
  assert.equal(resWs.length, 0);
  const resObj = await asApp(db, outsider, "select id from objectives where workspace_id = $1", [wsTest.id]);
  assert.equal(resObj.length, 0);
  const resPol = await asApp(db, outsider, "select id from financial_policies where workspace_id = $1", [wsTest.id]);
  assert.equal(resPol.length, 0);
  const resAuth = await asApp(db, outsider, "select id from authorizations where workspace_id = $1", [wsTest.id]);
  assert.equal(resAuth.length, 0);
  const resPlan = await asApp(db, outsider, "select id from execution_plans where workspace_id = $1", [wsTest.id]);
  assert.equal(resPlan.length, 0);

  // Outsider cannot insert authorization or objective into wsTest under axiom_app
  await assert.rejects(
    () =>
      asApp(
        db,
        outsider,
        `insert into authorizations (workspace_id, policy_id, objective_id, strategy_id, approved_operations, max_amount_usdc, authorized_by, reference, expires_at)
         select id, (select id from financial_policies where workspace_id = $1 limit 1), (select id from objectives where workspace_id = $1 limit 1),
                (select id from strategies where workspace_id = $1 limit 1), '{local-swap}', 1, $2, 'forged', now() + interval '1 hour'
         from (select $1::uuid as id) x`,
        [wsTest.id, outsider]
      ),
    (e) => e.code === "42501"
  );

  // Even owner cannot mutate immutable audit_records / financial_policies / workspaces.owner_id / workspace_members under axiom_app
  await assert.rejects(
    () => asApp(db, owner, "update workspaces set owner_id = $2 where id = $1", [wsTest.id, outsider]),
    (e) => e.code === "42501"
  );
  await assert.rejects(
    () => asApp(db, owner, "update workspace_members set role = 'owner' where workspace_id = $1", [wsTest.id]),
    (e) => e.code === "42501"
  );
  await assert.rejects(
    () => asApp(db, owner, "update financial_policies set max_daily_spend_usdc = 999999999 where workspace_id = $1", [wsTest.id]),
    (e) => e.code === "42501"
  );
  // Verify rows exist so row-level append_only triggers execute cleanly
  const hasAudit = (await sql("select 1 from audit_records where workspace_id = $1 limit 1", [wsTest.id])).rows[0];
  assert.ok(hasAudit, "Expected audit_records row in wsTest before immutability trigger check");
  const hasAuth = (await sql("select 1 from authorizations where workspace_id = $1 limit 1", [wsTest.id])).rows[0];
  assert.ok(hasAuth, "Expected authorizations row in wsTest before delete check");

  await assert.rejects(
    () => asApp(db, owner, "update audit_records set record_hash = 'tampered' where workspace_id = $1", [wsTest.id]),
    (e) => e.code === "42501" || e.code === "23001"
  );
  await assert.rejects(
    () => asApp(db, owner, "delete from authorizations where workspace_id = $1", [wsTest.id]),
    (e) => e.code === "42501" || e.code === "23001"
  );

  // Direct trigger check on execution_submission_attempts (0012 granted UPDATE to axiom_app, trigger must still block)
  const hasAttempt = (await sql("select 1 from execution_submission_attempts where workspace_id = $1 limit 1", [wsTest.id])).rows[0];
  assert.ok(hasAttempt, "Expected execution_submission_attempts row before trigger check");
  await assert.rejects(
    () => asApp(db, owner, "update execution_submission_attempts set outcome = 'confirmed' where workspace_id = $1", [wsTest.id]),
    (e) => e.code === "23001" || e.code === "42501"
  );

  // Non-owner (approver/operator) cannot escalate by inserting into workspace_members
  await assert.rejects(
    () =>
      asApp(db, operator, "insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner')", [
        wsTest.id,
        outsider,
      ]),
    (e) => e.code === "42501"
  );

  // Every SECURITY DEFINER function in axiom_private must pin search_path = '' (no search_path='' hijack)
  const { rows: secDefFns } = await sql(`
    select p.proname, p.proconfig
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'axiom_private' and p.prosecdef = true
  `);
  assert.ok(secDefFns.length > 0, "Expected axiom_private SECURITY DEFINER functions");
  for (const fn of secDefFns) {
    const cfg = Array.isArray(fn.proconfig) ? fn.proconfig : [];
    assert.ok(
      cfg.some((c) => c === "search_path=" || c === "search_path=''" || c === 'search_path=""'),
      `SECURITY DEFINER function axiom_private.${fn.proname} missing pinned empty search_path: ${JSON.stringify(cfg)}`
    );
  }
});

test("[DEFECT] 6.2 sweepProductionExecutionPlans fails under axiom_app role because db.query has null axiom.user_id against execution_plans RLS", async () => {
  const { overview } = await seedCompiledPlan({ targetAmount: independentUsdcUnits(15).toString() });
  await engine.authorizePlan(db, approver, wsTest.id, {
    planId: overview.plan.id,
    mode: "agent",
    signerAccount: "0.0.9101",
    walletId: wTestSet.id,
  });

  // Production pg.Pool connects as role axiom_app (whereas testDb().db.query uses superuser!).
  // Wrap db.query to execute inside role axiom_app with axiom.user_id = '', faithfully matching production getDb().
  const appPoolDb = {
    connect: () => db.connect(),
    query: async (text, params) => {
      const client = await db.connect();
      try {
        await client.query("begin");
        await client.query("select set_config('axiom.user_id', '', true)");
        const res = await client.query(text, params);
        await client.query("commit");
        return res;
      } catch (err) {
        await client.query("rollback").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
  };

  const sweepRes = await engine.sweepProductionExecutionPlans(appPoolDb, {
    maxPlans: 10,
    workerId: "sec-probe-sweep",
    engineDeps: { anchorHcsEnabled: false },
  });
  assert.ok(
    sweepRes.plansScanned >= 1,
    `Expected sweep to scan active plan ${overview.plan.id}, but RLS under axiom_app hid all rows (plansScanned=${sweepRes.plansScanned})`
  );
});

test("[DEFECT] 6.3 Migration 0007 axiom_private.dispatch_sweep embeds plaintext CRON Bearer secret into pg_net net.http_post headers", async () => {
  const { rows } = await sql("select pg_get_functiondef('axiom_private.dispatch_sweep'::regproc) as def");
  assert.ok(rows[0]?.def, "dispatch_sweep must exist");
  assert.doesNotMatch(
    rows[0].def,
    /'Authorization'\s*,\s*'Bearer '\s*\|\|\s*secret/i,
    "dispatch_sweep persists plaintext Bearer token inside pg_net HTTP queue headers"
  );
});

test("[DEFECT] 6.4 Migration 0006 axiom_private.expire_agent_runs leaks cross-tenant overdue run count to any axiom_app caller", async () => {
  // Ensure wsTest has an overdue running agent_run invisible to outsider
  await sql(
    `insert into agent_runs (workspace_id, objective_id, initiated_by, policy_version, objective_revision, stage, status, deadline)
     select $1, o.id, $2, 1, $3, 'investigate', 'running', now() - interval '10 minutes'
     from objectives o where o.workspace_id = $1 limit 1`,
    [wsTest.id, owner, sha256Hex("overdue-rev")]
  );

  // Outsider (not a member of wsTest) calls expire_agent_runs(null) as axiom_app
  const res = await asApp(db, outsider, "select axiom_private.expire_agent_runs(null) as n");
  assert.equal(
    Number(res[0]?.n ?? 0),
    0,
    "Non-member must not observe cross-workspace overdue agent run counts via expire_agent_runs"
  );
});
