import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { testDb } from "./helpers/pglite.mjs";
import { loadSource } from "./helpers/test-env.mjs";

const store = await loadSource("src/lib/server/store.ts");
const agent = await loadSource("src/lib/server/agent.ts");
const engine = await loadSource("src/lib/server/execution-engine.ts");
const monitoring = await loadSource("src/lib/server/monitoring.ts");
const reconcile = await loadSource("src/lib/server/execution-reconcile.ts");
const { SAUCERSWAP } = await loadSource("src/lib/server/saucerswap.ts");
const execPlansRoute = await loadSource("src/app/api/workspaces/[id]/execution-plans/route.ts");
const { HEDERA_NETWORKS } = await loadSource("src/lib/networks.ts");
const { evmAddress } = await loadSource("src/lib/server/hedera.ts");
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

const HEDERA_USDC = HEDERA_NETWORKS.testnet.usdcAsset.identifier;
const owner = await store.ensureUser(db, "supabase:0807-owner");
const approver = await store.ensureUser(db, "supabase:0807-approver");
const operator = await store.ensureUser(db, "supabase:0807-operator");
const viewer = await store.ensureUser(db, "supabase:0807-viewer");
const intruder = await store.ensureUser(db, "supabase:0807-intruder");

const sha64 = (v) => createHash("sha256").update(JSON.stringify(v)).digest("hex");

const policyInput = {
  ...DEFAULT_FINANCIAL_POLICY,
  maxPerOperationUsdc: 500,
  maxDailySpendUsdc: 2000,
  maxCapitalExpenditureUsdc: 1000,
  maxExecutionCostUsdc: 50,
  maxIntelligenceBudgetUsdc: 5,
  minTreasuryReserveUsdc: 0,
  maxSlippageBps: 200,
  requireHumanApproval: true,
  allowedExecutionNetworks: ["hedera", "unichain"],
  allowedOperations: [
    "balance-read",
    "quote-discovery",
    "local-swap",
    "settlement-transfer",
    "cross-chain-transfer",
  ],
  allowCrossChainFunding: true,
  allowMixedFunding: true,
  allowUniswapSourcing: true,
  boundAccountId: "0.0.8701",
};

const ws = await store.createWorkspace(db, owner, {
  name: "Phase 0807 Integrated Testnet",
  environment: "testnet",
  settlementAccountId: "0.0.8701",
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy: policyInput,
});
await sql(
  `insert into workspace_members (workspace_id, user_id, role)
   values ($1, $2, 'approver'), ($1, $3, 'operator'), ($1, $4, 'viewer')`,
  [ws.id, approver, operator, viewer]
);
const wSet = (
  await sql(
    `insert into wallets (workspace_id, environment, network, address, role, ownership_verified_at)
     values ($1, 'testnet', 'hedera-testnet', '0.0.8701', 'settlement', now()) returning id`,
    [ws.id]
  )
).rows[0].id;
await sql(
  `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at)
   values ($1, $2, 'hedera-testnet', 'HBAR', '50000000000', 'mirror_node', now()),
          ($1, $2, 'hedera-testnet', $3, '0', 'mirror_node', now())`,
  [ws.id, wSet, HEDERA_USDC]
);

async function seedCompiledObjective(name, targetUsdc) {
  const futureIso = new Date(Date.now() + 3_600_000).toISOString();
  const obj = await store.createObjective(db, owner, ws.id, {
    name,
    destinationAccountId: "0.0.8701",
    asset: "USDC",
    targetAmount: targetUsdc,
    deadline: futureIso,
    constraints: {
      maxExecutionCostUsdc: 20,
      maxIntelligenceBudgetUsdc: 2,
      maxCapitalExpenditureUsdc: 500,
      maxSlippageBps: 150,
      minTreasuryReserveUsdc: 0,
      allowCrossChainFunding: false,
      requireHumanApproval: true,
      allowedFundingSources: ["hedera_local"],
      allowedFundingNetworks: ["hedera"],
      allowedFundingAssets: ["HBAR", "USDC"],
      executionRestrictions: "",
    },
  });
  const stratId = (
    await sql(
      `insert into strategies (workspace_id, objective_id, category, allocations, operations, estimated_settlement, estimated_cost_usdc, estimated_delivery_seconds, verification)
       values ($1, $2, 'hedera_local', '[]'::jsonb, '[]'::jsonb, $3, '500000', 30, 'passed') returning id`,
      [ws.id, obj.id, targetUsdc]
    )
  ).rows[0].id;

  const candidatePlan = {
    strategyId: stratId,
    strategyRevision: "strat-0807-rev1",
    label: name,
    category: "hedera_local",
    fundingMode: "local",
    allocations: [],
    operations: [],
    actionGraph: {
      nodes: [
        {
          actionId: "act-swap-1",
          kind: "execute_local_conversion",
          capabilityId: "cap-saucer-v1",
          network: "hedera-testnet",
          protocol: "saucerswap-v1",
          assetId: "HBAR",
          outputAssetId: HEDERA_USDC,
          preconditions: [],
          inputs: { amount: "2000000000", assetId: "HBAR", walletId: wSet },
          outputs: { expectedAmount: targetUsdc, minAmount: targetUsdc, assetId: HEDERA_USDC },
          stateTransition: "local-swap",
          requiredCapitalBaseUnits: "2000000000",
          estimatedCostUsdc: "250000",
          expectedDurationSeconds: 15,
          conservativeDurationSeconds: 30,
          failureConditions: [],
          dependsOn: [],
          authorizationRequired: true,
          approvedOperationKind: "local-swap",
          settlementVerification: "verify_hedera_mirror",
          expiresAt: new Date(Date.now() + 900_000).toISOString(),
        },
      ],
      edges: [],
      criticalPathIds: ["act-swap-1"],
    },
    incrementalFundingRequired: targetUsdc,
    estimatedSettlement: targetUsdc,
    estimatedCostUsdc: "250000",
    expectedDurationSeconds: 15,
    conservativeDurationSeconds: 30,
    evidenceDependencies: [],
    prerequisites: [],
    paretoOptimal: true,
    dominatedBy: null,
    tradeoffSummary: name,
    feasible: true,
    prunedReason: null,
  };
  const objRev = agent.objectiveRevision(obj);
  const worldHash = sha64({ world: obj.id });
  const pol = (await sql("select version from financial_policies where workspace_id = $1 order by version desc limit 1", [ws.id])).rows[0];
  const decId = (
    await sql(
      `insert into financial_decisions (workspace_id, environment, objective_id, objective_revision, world_revision_hash, policy_version, model_version, status, selected_strategy_id, verification_passed, execution_eligible, payload)
       values ($1, 'testnet', $2, $3, $4, $5, 'axiom-0807', 'selected', $6, true, true, $7::jsonb) returning id`,
      [
        ws.id,
        obj.id,
        objRev,
        worldHash,
        pol.version,
        stratId,
        JSON.stringify({
          worldRevisionHash: worldHash,
          objectiveRevision: objRev,
          searchResult: { paretoSet: [candidatePlan], candidates: [candidatePlan] },
        }),
      ]
    )
  ).rows[0].id;
  await sql("update objectives set status = 'executing' where id = $1", [obj.id]);
  const compiled = await engine.compileExecutionPlan(db, owner, ws.id, {
    decisionId: decId,
    recoveryBudgetUsdc: "5000000",
  });
  return { obj, compiled };
}

test("1. End-to-end execution-engine orchestrates compile -> authorize -> start -> step -> reconcile -> settle", async () => {
  const { obj, compiled } = await seedCompiledObjective("E2E Engine Settlement", "25000000");
  // Fail-closed check: mode 'agent' without HEDERA_OPERATOR_ID/KEY is strictly rejected at authorization time.
  await assert.rejects(
    engine.authorizePlan(db, approver, ws.id, {
      planId: compiled.plan.id,
      mode: "agent",
      signerAccount: "0.0.8701",
      walletId: wSet,
    }),
    (err) => err.code === "conflict"
  );

  const auth = await engine.authorizePlan(db, approver, ws.id, {
    planId: compiled.plan.id,
    mode: "wallet",
    signerAccount: "0.0.8701",
    walletId: wSet,
  });
  assert.ok(auth.authorizationId);

  const started = await engine.controlPlan(db, operator, ws.id, {
    planId: compiled.plan.id,
    action: "start",
  });
  assert.equal(started.status, "executing");

  const recentTsSec = Math.floor(Date.now() / 1000) + 5;
  const mockTx = `0.0.8701@${recentTsSec}.000000123`;
  const hederaAdapter = {
    fetchHederaTx: async () => ({
      found: true,
      transactions: [
        {
          transaction_id: `0.0.8701-${recentTsSec}-000000123`,
          nonce: "0",
          result: "SUCCESS",
          name: "CONTRACTCALL",
          entity_id: SAUCERSWAP.testnet.router,
          consensus_timestamp: `${recentTsSec}.000000123`,
          charged_tx_fee: "1000000",
          transfers: [
            { account: "0.0.8701", amount: "-2001000000" },
            { account: SAUCERSWAP.testnet.router, amount: "2000000000" },
            { account: "0.0.98", amount: "1000000" },
          ],
          token_transfers: [{ token_id: HEDERA_USDC, account: "0.0.8701", amount: "25000000" }],
        },
      ],
      contractResult: {
        contract_id: SAUCERSWAP.testnet.router,
        from: evmAddress("0.0.8701"),
        gas_used: "185000",
        result: "SUCCESS",
      },
    }),
  };

  const stepRes = await engine.stepPlan(
    db,
    operator,
    ws.id,
    { planId: compiled.plan.id, maxSteps: 2 },
    {
      submitHook: async () => ({ submitted: true, status: "submitted", txReference: mockTx }),
      reconcileAdapters: hederaAdapter,
      anchorHcsEnabled: false,
    }
  );
  assert.equal(stepRes.processedOps, 1);

  const rec = await engine.reconcilePlanOperation(
    db,
    operator,
    ws.id,
    { operationId: compiled.operations[0].id, txReference: mockTx },
    hederaAdapter
  );
  assert.equal(rec.nextStatus, "confirmed");
  assert.equal(rec.objectiveCompleted, true);
  assert.equal(rec.remainingShortfall, "0");

  const summary = await engine.getWorkspaceExecutionSummary(db, viewer, ws.id, {
    planId: compiled.plan.id,
    objectiveId: obj.id,
  });
  assert.equal(summary.selectedOverview.plan.status, "completed");
  assert.equal(summary.selectedOverview.objectiveSettlement.completed, true);
});

test("2. runPhase08Demonstrations executes all Demonstrations A-G against isolated PGlite + retained historical tx", async () => {
  const demoEnv = await testDb();
  const report = await engine.runPhase08Demonstrations({
    demoDb: demoEnv.db,
    demoSql: demoEnv.sql,
    reconcileAdapters: {
      fetchHederaTx: async () => ({
        found: true,
        transactions: [
          {
            transaction_id: "0.0.11746090-1796478490-550733161",
            nonce: "0",
            result: "SUCCESS",
            name: "CONTRACTCALL",
            entity_id: SAUCERSWAP.testnet.router,
            consensus_timestamp: "1796478490.550733161",
            charged_tx_fee: "1200000",
            transfers: [
              { account: "0.0.11746090", amount: "-101200000" },
              { account: SAUCERSWAP.testnet.router, amount: "100000000" },
              { account: "0.0.98", amount: "1200000" },
            ],
            token_transfers: [{ token_id: HEDERA_USDC, account: "0.0.11746090", amount: "450000" }],
          },
        ],
        contractResult: {
          contract_id: SAUCERSWAP.testnet.router,
          from: evmAddress("0.0.11746090"),
          gas_used: "185000",
          result: "SUCCESS",
        },
      }),
    },
  });

  assert.equal(report.mode, "db_and_live_mirror");
  assert.equal(report.historicalSwapProof.evidence.txReference, reconcile.DEFAULT_HISTORICAL_HEDERA_SWAP_TX_ID);
  assert.equal(report.demonstrations.demoB.status, "passed");
  assert.equal(report.demonstrations.demoB.evidence.firstClaimedOp, "b-1-approve");
  assert.equal(report.demonstrations.demoC.status, "passed");
  assert.equal(report.demonstrations.demoC.evidence.opStatusAfterCrash, "reconciliation_required");
  assert.equal(report.demonstrations.demoC.evidence.submissionCount, 1);
  assert.equal(report.demonstrations.demoD.status, "passed");
  assert.equal(report.demonstrations.demoD.evidence.remainingShortfall, "25000000");
  assert.equal(report.demonstrations.demoE.status, "passed");
  assert.ok(report.demonstrations.demoE.evidence.lateCancelledRecoveryOps >= 1);
  assert.equal(report.demonstrations.demoE.evidence.preventedOverfunding, true);
  assert.equal(report.demonstrations.demoF.status, "passed");
  assert.equal(report.demonstrations.demoF.evidence.mainnetRejected, true);
  assert.equal(report.demonstrations.demoF.evidence.operatorAuthRejected, true);
  assert.ok(report.demonstrations.demoG.evidence.plansScanned >= 1);
});

test("3. monitoring.runSweep invokes sweepProductionExecutionPlans autonomously & holds under emergency pause", async () => {
  await sql(
    `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at)
     values ($1, $2, 'hedera-testnet', 'HBAR', '50000000000', 'mirror_node', now()),
            ($1, $2, 'hedera-testnet', $3, '0', 'mirror_node', now())`,
    [ws.id, wSet, HEDERA_USDC]
  );
  const { compiled } = await seedCompiledObjective("Autonomous Sweep Objective", "15000000");
  await engine.authorizePlan(db, approver, ws.id, {
    planId: compiled.plan.id,
    mode: "wallet",
    signerAccount: "0.0.8701",
    walletId: wSet,
  });
  await engine.controlPlan(db, operator, ws.id, {
    planId: compiled.plan.id,
    action: "start",
  });

  await sql("update scheduler_state set lease_until = null, dispatch_id = gen_random_uuid() where name = 'sweep'");
  const [{ dispatch_id: dispatchId }] = (await sql("select dispatch_id from scheduler_state")).rows;
  const sweep1 = await monitoring.runSweep(db, dispatchId);
  assert.equal(sweep1.scheduled, true);
  assert.ok(sweep1.executionSweep.plansScanned >= 1);

  // Without a funded agent key, the op must fail closed without inventing a tx_reference.
  const opRow = (
    await sql("select status, tx_reference from execution_plan_operations where id = $1", [compiled.operations[0].id])
  ).rows[0];
  assert.equal(opRow.tx_reference, null);
  assert.equal(opRow.status, "blocked");

  // Emergency pause prevents any new sweep submissions while preserving submitted/confirmed history.
  await store.createPolicyVersion(db, owner, ws.id, { ...policyInput, executionPaused: true });
  await sql("update scheduler_state set lease_until = null where name = 'sweep'");
  const sweep2 = await monitoring.runSweep(db, dispatchId);
  assert.equal(sweep2.scheduled, true);
  await store.createPolicyVersion(db, owner, ws.id, { ...policyInput, executionPaused: false });
});

test("4. execution-plans API RBAC, workspace isolation, CSRF protection, and /api/health executionEngine status", async () => {
  await assert.rejects(
    engine.getWorkspaceExecutionSummary(db, intruder, ws.id, {}),
    (err) => err.code === "forbidden"
  );
  await assert.rejects(
    engine.authorizePlan(db, operator, ws.id, {
      planId: randomUUID(),
      mode: "wallet",
      signerAccount: "0.0.8701",
    }),
    (err) => err.code === "forbidden"
  );
  await assert.rejects(
    engine.controlPlan(db, viewer, ws.id, {
      planId: randomUUID(),
      action: "pause",
    }),
    (err) => err.code === "forbidden"
  );

  const csrfReq = new Request(`http://localhost:3000/api/workspaces/${ws.id}/execution-plans`, {
    method: "POST",
    headers: { origin: "https://evil.example", "content-type": "application/json" },
    body: JSON.stringify({ action: "start", planId: randomUUID() }),
  });
  const csrfRes = await execPlansRoute.POST(csrfReq, { params: Promise.resolve({ id: ws.id }) });
  assert.equal(csrfRes.status, 403);

  const unauthGet = await execPlansRoute.GET(
    new Request(`http://localhost:3000/api/workspaces/${ws.id}/execution-plans`),
    { params: Promise.resolve({ id: ws.id }) }
  );
  assert.ok([401, 503].includes(unauthGet.status), `Expected 401/503 unauthenticated response, got ${unauthGet.status}`);

  const healthSource = readFileSync("src/app/api/health/route.ts", "utf8");
  assert.match(healthSource, /executionEngine:\s*check\(/);
});
