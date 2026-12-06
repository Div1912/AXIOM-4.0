import assert from "node:assert/strict";
import test from "node:test";
import { createHash, randomUUID } from "node:crypto";
import { PrivateKey } from "@hiero-ledger/sdk";
import { testDb } from "./helpers/pglite.mjs";
import { loadSource } from "./helpers/test-env.mjs";

const store = await loadSource("src/lib/server/store.ts");
const lifecycle = await loadSource("src/lib/server/execution-lifecycle.ts");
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

const hex64 = (label) => createHash("sha256").update(label).digest("hex");

const owner = await store.ensureUser(db, "supabase:p806-owner");
const operator = await store.ensureUser(db, "supabase:p806-operator");
const viewer = await store.ensureUser(db, "supabase:p806-viewer");
const outsider = await store.ensureUser(db, "supabase:p806-outsider");

async function verifyHedera(userId, network, accountId) {
  const key = PrivateKey.generateED25519();
  const ch = await store.createWalletChallenge(db, userId, { network, accountId, domain: "axiom.test" });
  const sig = Buffer.from(
    key.sign(Buffer.from(`\x19Hedera Signed Message:\n${ch.message.length}${ch.message}`))
  ).toString("hex");
  await store.verifyWalletChallenge(db, userId, { challengeId: ch.id, signature: sig }, async () => ({
    _type: "ED25519",
    key: key.publicKey.toStringRaw(),
  }));
}

await verifyHedera(owner, "hedera-testnet", "0.0.9801");
await verifyHedera(owner, "hedera-mainnet", "0.0.9802");

const basePolicy = {
  ...DEFAULT_FINANCIAL_POLICY,
  maxPerOperationUsdc: 100,
  maxDailySpendUsdc: 500,
  maxExecutionCostUsdc: 25,
  maxIntelligenceBudgetUsdc: 10,
  maxCapitalExpenditureUsdc: 500,
  minTreasuryReserveUsdc: 0,
  maxSlippageBps: 250,
  allowCrossChainFunding: true,
};

const wsTest = await store.createWorkspace(db, owner, {
  name: "Phase 08.06 Testnet",
  environment: "testnet",
  settlementAccountId: "0.0.9801",
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy: basePolicy,
});
await sql(
  "insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'operator'), ($1, $3, 'viewer')",
  [wsTest.id, operator, viewer]
);
const wTest = await store.addWorkspaceWallet(db, owner, wsTest.id, {
  network: "hedera-testnet",
  address: "0.0.9801",
  role: "settlement",
});

const wsMain = await store.createWorkspace(db, owner, {
  name: "Phase 08.06 Mainnet",
  environment: "mainnet",
  settlementAccountId: "0.0.9802",
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy: basePolicy,
});
const wMain = await store.addWorkspaceWallet(db, owner, wsMain.id, {
  network: "hedera-mainnet",
  address: "0.0.9802",
  role: "settlement",
});

async function seedPlanFixture({
  workspace,
  wallet,
  planStatus = "authorized",
  planExpiresOffsetMs = 3_600_000,
  objectiveDeadlineOffsetMs = 3_600_000,
  targetAmount = "10000000",
  withAuth = true,
  authRevoked = false,
  authExpired = false,
  mode = "agent",
  planPayload = {},
  operations = [],
}) {
  const network = workspace.settlementNetwork;
  const usdcAsset = network === "hedera-mainnet" ? MAINNET_USDC : TESTNET_USDC;
  const objId = randomUUID();
  const stratId = randomUUID();
  const decId = randomUUID();
  const planId = randomUUID();
  const runId = randomUUID();
  const objRev = hex64(`obj:${objId}`);
  const worldRev = hex64(`world:${planId}`);
  const deadline = new Date(Date.now() + objectiveDeadlineOffsetMs).toISOString();
  const planExpires = new Date(Date.now() + planExpiresOffsetMs).toISOString();

  const policyRow = (
    await sql("select id, version from financial_policies where workspace_id = $1 order by version desc limit 1", [
      workspace.id,
    ])
  ).rows[0];

  await sql(
    `insert into objectives
     (id, workspace_id, network, name, destination_account_id, asset_id, target_amount, deadline,
      max_execution_cost_usdc, max_intelligence_budget_usdc, max_capital_expenditure_usdc,
      min_treasury_reserve_usdc, max_slippage_bps, constraints, status)
     values ($1, $2, $3, $4, $5, $6, $7, $8, 25000000, 10000000, 500000000, 0, 250, '{}', 'executing')`,
    [
      objId,
      workspace.id,
      network,
      `Obj ${objId.slice(0, 8)}`,
      wallet.address,
      usdcAsset,
      targetAmount,
      deadline,
    ]
  );

  await sql(
    `insert into strategies
     (id, workspace_id, objective_id, category, allocations, operations, estimated_settlement, estimated_cost_usdc, verification)
     values ($1, $2, $3, 'hedera_local', '[]', '[]', $4, 100000, 'passed')`,
    [stratId, workspace.id, objId, targetAmount]
  );

  await sql(
    `insert into agent_runs
     (id, workspace_id, objective_id, initiated_by, policy_version, objective_revision, stage, status, deadline)
     values ($1, $2, $3, $4, $5, $6, 'execute', 'running', $7)`,
    [runId, workspace.id, objId, owner, policyRow.version, objRev, deadline]
  );

  await sql(
    `insert into financial_decisions
     (id, workspace_id, environment, objective_id, run_id, objective_revision, world_revision_hash,
      policy_version, model_version, status, selected_strategy_id, verification_passed, execution_eligible, payload)
     values ($1, $2, $3, $4, $5, $6, $7, $8, 'axiom-test', 'selected', $9, true, true, '{}')`,
    [
      decId,
      workspace.id,
      workspace.environment,
      objId,
      runId,
      objRev,
      worldRev,
      policyRow.version,
      stratId,
    ]
  );

  await sql(
    `insert into execution_plans
     (id, workspace_id, environment, objective_id, objective_revision, decision_id, strategy_id,
      strategy_revision, world_revision_hash, policy_version, recovery_revision, status,
      remaining_shortfall, confirmed_settled, actual_fees_usdc, recovery_budget_remaining_usdc, expires_at, payload)
     values ($1, $2, $3, $4, $5, $6, $7, 'rev-1', $8, $9, 0, $10, $11, 0, 0, 5000000, $12, $13)`,
    [
      planId,
      workspace.id,
      workspace.environment,
      objId,
      objRev,
      decId,
      stratId,
      worldRev,
      policyRow.version,
      planStatus,
      targetAmount,
      planExpires,
      JSON.stringify({ mode, ...planPayload }),
    ]
  );

  let authId = null;
  if (withAuth) {
    authId = randomUUID();
    const createdAt = new Date(Date.now() - 120_000).toISOString();
    const expiresAt = authExpired
      ? new Date(Date.now() - 10_000).toISOString()
      : new Date(Date.now() + 3_600_000).toISOString();
    await sql(
      `insert into authorizations
       (id, workspace_id, policy_id, objective_id, strategy_id, plan_id, approved_operations, max_amount_usdc,
        authorized_by, reference, created_at, expires_at, revoked_at, scope_payload)
       values ($1, $2, $3, $4, $5, $6, array['local-swap','settlement-transfer','token-association','saucerswap-v2-swap'],
               100000000, $7, $8, $9, $10, $11, $12)`,
      [
        authId,
        workspace.id,
        policyRow.id,
        objId,
        stratId,
        planId,
        owner,
        `auth-${authId.slice(0, 8)}`,
        createdAt,
        expiresAt,
        authRevoked ? new Date().toISOString() : null,
        JSON.stringify({ mode, signerAccount: wallet.address }),
      ]
    );
  }

  const opIds = [];
  for (let i = 0; i < operations.length; i++) {
    const op = operations[i];
    const opId = randomUUID();
    opIds.push(opId);
    await sql(
      `insert into execution_plan_operations
       (id, workspace_id, plan_id, operation_key, sequence_order, kind, network, protocol,
        input_asset_id, output_asset_id, input_amount, expected_output_amount, min_output_amount,
        max_fee_usdc, depends_on_keys, wallet_id, authorization_id, allocation_id, status,
        submission_count, tx_reference, reconciliation_status, expected_effects)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23)`,
      [
        opId,
        workspace.id,
        planId,
        op.operationKey ?? `op-${i + 1}`,
        op.sequenceOrder ?? i,
        op.kind ?? "local-swap",
        op.network ?? network,
        op.protocol ?? "saucerswap-v1",
        op.inputAssetId ?? "HBAR",
        op.outputAssetId === undefined ? usdcAsset : op.outputAssetId,
        op.inputAmount ?? "500000000",
        op.expectedOutputAmount === undefined ? targetAmount : op.expectedOutputAmount,
        op.minOutputAmount === undefined ? targetAmount : op.minOutputAmount,
        op.maxFeeUsdc ?? "100000",
        op.dependsOnKeys ?? [],
        wallet.id,
        op.authorizationId === undefined ? authId : op.authorizationId,
        op.allocationId ?? null,
        op.status ?? "ready",
        op.submissionCount ?? 0,
        op.txReference ?? null,
        op.reconciliationStatus ?? "pending",
        JSON.stringify(op.expectedEffects ?? { mode, signerAccount: wallet.address }),
      ]
    );
  }

  return { objId, stratId, decId, planId, runId, authId, opIds, usdcAsset };
}

test("1. controlExecutionPlan enforces WRITERS RBAC and validates start/pause/resume preconditions", async () => {
  const fixture = await seedPlanFixture({
    workspace: wsTest,
    wallet: wTest,
    planStatus: "authorized",
    operations: [{ operationKey: "swap-1", status: "ready" }],
  });

  await assert.rejects(
    () => lifecycle.controlExecutionPlan(db, viewer, wsTest.id, { planId: fixture.planId, action: "start" }),
    (err) => err.code === "forbidden"
  );
  await assert.rejects(
    () => lifecycle.controlExecutionPlan(db, outsider, wsTest.id, { planId: fixture.planId, action: "start" }),
    (err) => err.code === "forbidden"
  );

  const started = await lifecycle.controlExecutionPlan(db, operator, wsTest.id, {
    planId: fixture.planId,
    action: "start",
  });
  assert.equal(started.status, "executing");

  const paused = await lifecycle.controlExecutionPlan(db, operator, wsTest.id, {
    planId: fixture.planId,
    action: "pause",
    reason: "Manual risk pause",
  });
  assert.equal(paused.status, "paused");
  assert.ok(paused.pausedAt);
  assert.equal(paused.pauseReason, "Manual risk pause");

  // Policy emergency pause blocks resume
  await store.createPolicyVersion(db, owner, wsTest.id, {
    ...basePolicy,
    executionPaused: true,
  });
  await assert.rejects(
    () => lifecycle.controlExecutionPlan(db, operator, wsTest.id, { planId: fixture.planId, action: "resume" }),
    (err) => err.code === "conflict"
  );

  // Lifting policy pause permits resume
  await store.createPolicyVersion(db, owner, wsTest.id, {
    ...basePolicy,
    executionPaused: false,
  });
  const resumed = await lifecycle.controlExecutionPlan(db, operator, wsTest.id, {
    planId: fixture.planId,
    action: "resume",
  });
  assert.equal(resumed.status, "executing");
  assert.equal(resumed.pausedAt, null);
  assert.equal(resumed.pauseReason, null);
});

test("2. Pause and policy emergency_pause block ALL new submissions while still reconciling already-submitted ops", async () => {
  const fixture = await seedPlanFixture({
    workspace: wsTest,
    wallet: wTest,
    planStatus: "executing",
    operations: [
      {
        operationKey: "already-submitted",
        status: "submitted",
        submissionCount: 1,
        txReference: "0.0.9801@1700000000.000000001",
        reconciliationStatus: "broadcast",
      },
      {
        operationKey: "unsubmitted-ready",
        status: "ready",
        submissionCount: 0,
      },
    ],
  });

  await lifecycle.controlExecutionPlan(db, operator, wsTest.id, {
    planId: fixture.planId,
    action: "pause",
    reason: "Operator pause check",
  });

  let submittedCalled = 0;
  let reconciledKeys = [];
  const stepPaused = await lifecycle.stepExecutionLifecycle(db, operator, wsTest.id, {
    planId: fixture.planId,
    deps: {
      submitOperation: async () => {
        submittedCalled++;
        return { submitted: true, txReference: "should-never-happen" };
      },
      reconcileOp: async ({ operation }) => {
        reconciledKeys.push(operation.operationKey);
        return {
          nextStatus: "confirmed",
          actualOutputAmount: "10000000",
          actualFeeAmount: "50000",
        };
      },
    },
  });

  assert.equal(stepPaused.planStatus, "paused");
  assert.equal(submittedCalled, 0, "pause must block ALL new submissions");
  assert.deepEqual(reconciledKeys, ["already-submitted"]);
  assert.equal(stepPaused.reconciledOps, 1);

  const opsAfterPause = (
    await sql("select operation_key, status from execution_plan_operations where plan_id = $1 order by sequence_order", [
      fixture.planId,
    ])
  ).rows;
  assert.equal(opsAfterPause[0].status, "confirmed");
  assert.equal(opsAfterPause[1].status, "ready");

  // Also test policy-level emergency pause on an executing plan with reconciliation_required op
  const fixture2 = await seedPlanFixture({
    workspace: wsTest,
    wallet: wTest,
    planStatus: "executing",
    operations: [
      {
        operationKey: "in-flight-reconcile",
        status: "reconciliation_required",
        submissionCount: 1,
        txReference: "0.0.9801@1700000000.000000002",
        reconciliationStatus: "reconciliation_required",
      },
      {
        operationKey: "queued-ready",
        status: "ready",
        submissionCount: 0,
      },
    ],
  });

  await store.createPolicyVersion(db, owner, wsTest.id, {
    ...basePolicy,
    executionPaused: true,
  });

  let emergencySubmitCalled = 0;
  let emergencyReconciled = [];
  const stepEmergency = await lifecycle.stepExecutionLifecycle(db, operator, wsTest.id, {
    planId: fixture2.planId,
    deps: {
      submitOperation: async () => {
        emergencySubmitCalled++;
        return { submitted: true, txReference: "blocked" };
      },
      reconcileOp: async ({ operation }) => {
        emergencyReconciled.push(operation.operationKey);
        return { nextStatus: "confirmed", actualOutputAmount: "10000000" };
      },
    },
  });

  assert.equal(emergencySubmitCalled, 0, "policy emergency pause must block new submissions");
  assert.deepEqual(emergencyReconciled, ["in-flight-reconcile"]);
  assert.equal(stepEmergency.reconciledOps, 1);

  // Restore unpaused policy for subsequent tests
  await store.createPolicyVersion(db, owner, wsTest.id, {
    ...basePolicy,
    executionPaused: false,
  });
});

test("3. cancel_unsubmitted cancels ONLY unsubmitted ops & reserved allocations, preserving submitted history without claiming on-chain reversal", async () => {
  const allocId = randomUUID();
  // Create a reserved allocation linked to an unsubmitted operation via seedPlanFixture
  const fixture = await seedPlanFixture({
    workspace: wsTest,
    wallet: wTest,
    planStatus: "executing",
    operations: [
      {
        operationKey: "live-submitted",
        status: "submitted",
        submissionCount: 1,
        txReference: "0.0.9801@1700000000.000000003",
        reconciliationStatus: "broadcast",
      },
      {
        operationKey: "unsubmitted-ready",
        status: "ready",
      },
      {
        operationKey: "unsubmitted-planned",
        status: "planned",
      },
    ],
  });

  await sql(
    `insert into capital_allocations (id, workspace_id, wallet_id, network, asset_id, amount, state, objective_id)
     values ($1, $2, $3, 'hedera-testnet', 'HBAR', 500000000, 'reserved', $4)`,
    [allocId, wsTest.id, wTest.id, fixture.objId]
  );
  await sql("update execution_plan_operations set allocation_id = $1 where id = $2", [allocId, fixture.opIds[1]]);

  const afterPartialCancel = await lifecycle.controlExecutionPlan(db, operator, wsTest.id, {
    planId: fixture.planId,
    action: "cancel_unsubmitted",
    reason: "Abort remaining legs",
  });

  // Plan must remain live (not cancelled) because op 0 is still submitted on-chain
  assert.notEqual(afterPartialCancel.status, "cancelled");
  assert.equal(afterPartialCancel.payload.onChainReversalAttempted, false);

  const ops = (
    await sql("select operation_key, status, tx_reference from execution_plan_operations where plan_id = $1 order by sequence_order", [
      fixture.planId,
    ])
  ).rows;
  assert.equal(ops[0].status, "submitted");
  assert.equal(ops[0].tx_reference, "0.0.9801@1700000000.000000003");
  assert.equal(ops[1].status, "cancelled");
  assert.equal(ops[2].status, "cancelled");

  const allocState = (await sql("select state from capital_allocations where id = $1", [allocId])).rows[0].state;
  assert.equal(allocState, "released");

  // When no live submitted ops exist, cancel_unsubmitted transitions the plan -> 'cancelled'
  const unsubmittedOnly = await seedPlanFixture({
    workspace: wsTest,
    wallet: wTest,
    planStatus: "authorized",
    operations: [
      { operationKey: "pending-1", status: "authorized" },
      { operationKey: "pending-2", status: "planned" },
    ],
  });
  const cancelledPlan = await lifecycle.controlExecutionPlan(db, operator, wsTest.id, {
    planId: unsubmittedOnly.planId,
    action: "cancel_unsubmitted",
  });
  assert.equal(cancelledPlan.status, "cancelled");
});

test("4. sweepActiveExecutionPlans advances testnet DAG ops autonomously and fails safely on mainnet & unauthorized agent signing", async () => {
  // Isolate sweep test from earlier fixtures so exact sweep counters are deterministic
  await sql("update execution_plans set status = 'cancelled' where status in ('authorized', 'executing', 'paused', 'recovering')");

  // A. Testnet authorized plan (2-step DAG: token-association -> saucerswap-v2-swap)
  const testnetFixture = await seedPlanFixture({
    workspace: wsTest,
    wallet: wTest,
    planStatus: "authorized",
    operations: [
      {
        operationKey: "assoc-1",
        sequenceOrder: 0,
        kind: "token-association",
        inputAssetId: "HBAR",
        outputAssetId: TESTNET_USDC,
        inputAmount: "0",
        expectedOutputAmount: "0",
        minOutputAmount: "0",
        dependsOnKeys: [],
        status: "ready",
      },
      {
        operationKey: "swap-2",
        sequenceOrder: 1,
        kind: "saucerswap-v2-swap",
        inputAssetId: "HBAR",
        outputAssetId: TESTNET_USDC,
        inputAmount: "500000000",
        expectedOutputAmount: "10000000",
        minOutputAmount: "9800000",
        dependsOnKeys: ["assoc-1"],
        status: "ready",
      },
    ],
  });

  // B. Mainnet plan attempting agent mode -> MUST fail safely & never invoke submitOperation
  const mainnetFixture = await seedPlanFixture({
    workspace: wsMain,
    wallet: wMain,
    planStatus: "authorized",
    mode: "agent",
    operations: [
      {
        operationKey: "mainnet-agent-op",
        kind: "local-swap",
        network: "hedera-mainnet",
        inputAssetId: "HBAR",
        outputAssetId: MAINNET_USDC,
        status: "ready",
      },
    ],
  });

  // C. Testnet plan attempting agent mode WITHOUT authorization -> MUST fail safely
  const unauthorizedFixture = await seedPlanFixture({
    workspace: wsTest,
    wallet: wTest,
    planStatus: "authorized",
    withAuth: false,
    mode: "agent",
    operations: [
      {
        operationKey: "unauth-agent-op",
        kind: "local-swap",
        status: "ready",
        authorizationId: null,
      },
    ],
  });

  // D. Paused plan -> MUST be counted in pausedSkipped and never submitted
  await seedPlanFixture({
    workspace: wsTest,
    wallet: wTest,
    planStatus: "paused",
    operations: [{ operationKey: "paused-op", status: "ready" }],
  });

  const submittedKeys = [];
  const evalCalls = [];
  const anchorCalls = [];

  const deps = {
    submitOperation: async ({ operation }) => {
      submittedKeys.push(operation.operationKey);
      return {
        submitted: true,
        status: "confirmed",
        txReference: `0.0.9801@${operation.operationKey}`,
      };
    },
    anchorHcs: async ({ auditRecordId }) => {
      anchorCalls.push(auditRecordId);
      // Simulate HCS unavailable / failed anchor — must NOT invalidate settled completion!
      throw new Error("HCS topic offline");
    },
    evalRegretAdaptive: async (arg) => {
      evalCalls.push(arg);
      return { counterfactualsExcluded: true };
    },
  };

  // Sweep 1: executes assoc-1 (swap-2 blocked by dependency), blocks mainnet & unauthorized, skips paused
  const sweep1 = await lifecycle.sweepActiveExecutionPlans(db, { maxPlans: 10, deps });
  assert.ok(sweep1.plansScanned >= 4);
  assert.equal(sweep1.pausedSkipped, 1);
  assert.deepEqual(submittedKeys, ["assoc-1"]);

  // Verify mainnet & unauthorized operations were blocked & recorded precheck_rejected attempts
  const mainOp = (
    await sql("select status from execution_plan_operations where plan_id = $1", [mainnetFixture.planId])
  ).rows[0];
  assert.equal(mainOp.status, "blocked");
  const mainAttempt = (
    await sql("select outcome, error_code from execution_submission_attempts where plan_id = $1", [
      mainnetFixture.planId,
    ])
  ).rows[0];
  assert.equal(mainAttempt.outcome, "precheck_rejected");
  assert.equal(mainAttempt.error_code, "mainnet_agent_signing_forbidden");

  const unauthOp = (
    await sql("select status from execution_plan_operations where plan_id = $1", [unauthorizedFixture.planId])
  ).rows[0];
  assert.equal(unauthOp.status, "blocked");
  const unauthAttempt = (
    await sql("select outcome, error_code from execution_submission_attempts where plan_id = $1", [
      unauthorizedFixture.planId,
    ])
  ).rows[0];
  assert.equal(unauthAttempt.outcome, "precheck_rejected");
  assert.equal(unauthAttempt.error_code, "unauthorized_execution");

  // Sweep 2: swap-2 dependency (assoc-1) is now confirmed -> executes swap-2, completes plan, chains audit, attempts optional HCS & regret eval
  const sweep2 = await lifecycle.sweepActiveExecutionPlans(db, { maxPlans: 10, deps });
  assert.ok(sweep2.opsAdvanced >= 1);
  assert.deepEqual(submittedKeys, ["assoc-1", "swap-2"]);

  const completedPlan = (
    await sql("select status, confirmed_settled, remaining_shortfall, payload from execution_plans where id = $1", [
      testnetFixture.planId,
    ])
  ).rows[0];
  assert.equal(completedPlan.status, "completed", "HCS failure must NEVER undo verified settlement completion");
  assert.equal(String(completedPlan.confirmed_settled), "10000000");
  assert.equal(String(completedPlan.remaining_shortfall), "0");
  assert.ok(completedPlan.payload.completionAuditRecordId);

  // Verify hash-chained final_settlement audit record exists
  const auditRow = (
    await sql("select id, record_type, record_hash from audit_records where id = $1", [
      completedPlan.payload.completionAuditRecordId,
    ])
  ).rows[0];
  assert.equal(auditRow.record_type, "final_settlement");
  assert.match(auditRow.record_hash, /^[0-9a-f]{64}$/);
  assert.equal(anchorCalls.length, 1);
  assert.equal(anchorCalls[0], auditRow.id);

  // Verify evalRegretAdaptive received executedOnly: true & financial_observations only recorded executed outcome
  assert.equal(evalCalls.length, 1);
  assert.equal(evalCalls[0].executedOnly, true);
  const obsRows = (
    await sql("select kind, observed_amount, detail from financial_observations where workspace_id = $1", [wsTest.id])
  ).rows;
  assert.equal(obsRows.length, 1);
  assert.equal(obsRows[0].kind, "model_calibration");
  assert.equal(String(obsRows[0].observed_amount), "10000000");
  assert.equal(obsRows[0].detail.counterfactualsExcluded, true);
});

test("5. Uncertain submit failure never auto-retries, retry_safe only retries pre-submit failures, and wallet mode requires signed bytes", async () => {
  // Wallet mode without signed bytes and without submitOperation must block safely
  const walletFixture = await seedPlanFixture({
    workspace: wsTest,
    wallet: wTest,
    planStatus: "authorized",
    mode: "wallet",
    operations: [
      {
        operationKey: "wallet-no-bytes",
        status: "ready",
        expectedEffects: { mode: "wallet", signerAccount: wTest.address },
      },
    ],
  });

  await lifecycle.stepExecutionLifecycle(db, operator, wsTest.id, { planId: walletFixture.planId });
  const walletAttempt = (
    await sql("select outcome, error_code from execution_submission_attempts where plan_id = $1", [
      walletFixture.planId,
    ])
  ).rows[0];
  assert.equal(walletAttempt.outcome, "precheck_rejected");
  assert.equal(walletAttempt.error_code, "wallet_signature_required");

  // Uncertain submit timeout triggers recovery & is NEVER reset by retry_safe
  const uncertainFixture = await seedPlanFixture({
    workspace: wsTest,
    wallet: wTest,
    planStatus: "authorized",
    operations: [
      { operationKey: "uncertain-op", sequenceOrder: 0, status: "ready" },
      { operationKey: "pre-submit-fail", sequenceOrder: 1, status: "failed", submissionCount: 0, txReference: null },
    ],
  });

  const stepUncertain = await lifecycle.stepExecutionLifecycle(db, operator, wsTest.id, {
    planId: uncertainFixture.planId,
    maxSteps: 1,
    deps: {
      submitOperation: async () => {
        throw new Error("RPC socket timeout after broadcast");
      },
      triggerRecovery: async () => ({ recovered: false, reason: "Awaiting reconciliation" }),
    },
  });
  assert.equal(stepUncertain.recoveryTriggered, true);
  assert.equal(stepUncertain.planStatus, "recovering");

  // retry_safe must ONLY reset pre-submit-fail (submission_count === 0) and leave uncertain-op in reconciliation_required
  await lifecycle.controlExecutionPlan(db, operator, wsTest.id, {
    planId: uncertainFixture.planId,
    action: "retry_safe",
  });
  const afterRetry = (
    await sql("select operation_key, status, submission_count from execution_plan_operations where plan_id = $1 order by sequence_order", [
      uncertainFixture.planId,
    ])
  ).rows;
  assert.equal(afterRetry[0].status, "reconciliation_required");
  assert.equal(afterRetry[0].submission_count, 1);
  assert.equal(afterRetry[1].status, "ready");
  assert.equal(afterRetry[1].submission_count, 0);

  // trigger_reassessment transitions plan -> recovering & records stage revisit event
  const reassessed = await lifecycle.controlExecutionPlan(db, operator, wsTest.id, {
    planId: uncertainFixture.planId,
    action: "trigger_reassessment",
    reason: "Liquidity shifted",
  });
  assert.equal(reassessed.status, "recovering");
  assert.equal(reassessed.payload.reassessmentReason, "Liquidity shifted");
});
