import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  AccountId,
  ContractExecuteTransaction,
  ContractId,
  Hbar,
  PrivateKey,
  TransactionId,
} from "@hiero-ledger/sdk";
import { asApp, sqlState, testDb } from "./helpers/pglite.mjs";
import { loadSource } from "./helpers/test-env.mjs";

const agentKey = PrivateKey.generateECDSA();
const walletEdKey = PrivateKey.generateED25519();
const attackerKey = PrivateKey.generateED25519();

Object.assign(process.env, {
  HEDERA_AGENT_EXECUTION: "testnet",
  HEDERA_OPERATOR_ID: "0.0.8201",
  HEDERA_OPERATOR_KEY: agentKey.toStringDer(),
});
delete process.env.AXIOM_ENVIRONMENT;

const store = await loadSource("src/lib/server/store.ts");
const agent = await loadSource("src/lib/server/agent.ts");
const safety = await loadSource("src/lib/server/execution-safety.ts");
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
const ROUTER_TESTNET = "0.0.19264";
const ROUTER_OTHER = "0.0.99999";

const sha256 = (val) => createHash("sha256").update(JSON.stringify(val)).digest("hex");
const b64Tx = (tx) => Buffer.from(tx.toBytes()).toString("base64");

const owner = await store.ensureUser(db, "supabase:p0802-owner");
const operator = await store.ensureUser(db, "supabase:p0802-operator");
const approver = await store.ensureUser(db, "supabase:p0802-approver");
const viewer = await store.ensureUser(db, "supabase:p0802-viewer");
const outsider = await store.ensureUser(db, "supabase:p0802-outsider");

const hederaKeys = {
  "0.0.8201": { _type: "ECDSA_SECP256K1", key: agentKey.publicKey.toStringRaw() },
  "0.0.8202": { _type: "ED25519", key: walletEdKey.publicKey.toStringRaw() },
  "0.0.8299": { _type: "ED25519", key: PrivateKey.generateED25519().publicKey.toStringRaw() },
};

async function verifyHederaWallet(userId, network, accountId, privKey) {
  const ch = await store.createWalletChallenge(db, userId, {
    network,
    accountId,
    domain: "axiom.test",
  });
  const prefixed = Buffer.from(`\x19Hedera Signed Message:\n${ch.message.length}${ch.message}`);
  const sig = Buffer.from(privKey.sign(prefixed)).toString("hex");
  await store.verifyWalletChallenge(db, userId, { challengeId: ch.id, signature: sig }, async () => {
    if (network === "hedera-mainnet") {
      return { _type: "ED25519", key: privKey.publicKey.toStringRaw() };
    }
    return hederaKeys[accountId];
  });
}

await verifyHederaWallet(owner, "hedera-testnet", "0.0.8201", agentKey);
await verifyHederaWallet(owner, "hedera-testnet", "0.0.8202", walletEdKey);
const mainnetKey = PrivateKey.generateED25519();
await verifyHederaWallet(owner, "hedera-mainnet", "0.0.8203", mainnetKey);

const basePolicy = {
  ...DEFAULT_FINANCIAL_POLICY,
  maxPerOperationUsdc: 500,
  maxDailySpendUsdc: 2000,
  maxCapitalExpenditureUsdc: 2000,
  maxExecutionCostUsdc: 50,
  maxIntelligenceBudgetUsdc: 10,
  minTreasuryReserveUsdc: 0,
  maxSlippageBps: 250,
  allowedExecutionNetworks: ["hedera", "unichain"],
  allowedOperations: [
    "balance-read",
    "quote-discovery",
    "local-swap",
    "settlement-transfer",
    "cross-chain-transfer",
  ],
  allowCrossChainFunding: true,
  allowUniswapSourcing: true,
};

const wsTest = await store.createWorkspace(db, owner, {
  name: "Phase 08.02 Testnet",
  environment: "testnet",
  settlementAccountId: "0.0.8201",
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy: basePolicy,
});

await sql(
  "insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'operator'), ($1, $3, 'approver'), ($1, $4, 'viewer')",
  [wsTest.id, operator, approver, viewer]
);

const wAgent = await store.addWorkspaceWallet(db, owner, wsTest.id, {
  network: "hedera-testnet",
  address: "0.0.8201",
  role: "settlement",
});
const wFunding = await store.addWorkspaceWallet(db, owner, wsTest.id, {
  network: "hedera-testnet",
  address: "0.0.8202",
  role: "funding",
});

const wsMain = await store.createWorkspace(db, owner, {
  name: "Phase 08.02 Mainnet",
  environment: "mainnet",
  settlementAccountId: "0.0.8203",
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy: basePolicy,
});
const wMain = await store.addWorkspaceWallet(db, owner, wsMain.id, {
  network: "hedera-mainnet",
  address: "0.0.8203",
  role: "settlement",
});

async function seedSnapshot(walletId, network, assetId, amount) {
  await sql(
    `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at)
     select workspace_id, id, $2, $3, $4::numeric, 'mirror_node', now()
     from wallets where id = $1`,
    [walletId, network, assetId, amount]
  );
}

let objSeq = 0;
async function seedExecutablePlan({
  wsId = wsTest.id,
  environment = "testnet",
  network = "hedera-testnet",
  walletId = wFunding.id,
  destinationAccountId = "0.0.8201",
  targetAmount = "5000000",
  policyVersion,
  verificationPassed = true,
  executionEligible = true,
  operations,
  evidenceId = null,
}) {
  objSeq += 1;
  const obj = await store.createObjective(db, owner, wsId, {
    name: `Phase 08.02 Objective ${objSeq}`,
    destinationAccountId,
    asset: "USDC",
    targetAmount,
    deadline: new Date(Date.now() + 3_600_000).toISOString(),
    constraints: {
      maxExecutionCostUsdc: 25,
      maxIntelligenceBudgetUsdc: 5,
      maxCapitalExpenditureUsdc: 1000,
      maxSlippageBps: 200,
      minTreasuryReserveUsdc: 0,
      allowCrossChainFunding: true,
      requireHumanApproval: true,
      allowedFundingSources: ["hedera_local"],
      allowedFundingNetworks: ["hedera", "unichain"],
      allowedFundingAssets: ["USDC", "HBAR"],
      executionRestrictions: "",
    },
  });

  const pol =
    policyVersion !== undefined
      ? { version: policyVersion }
      : (
          await sql(
            "select version from financial_policies where workspace_id = $1 order by version desc limit 1",
            [wsId]
          )
        ).rows[0];

  const objRev = agent.objectiveRevision(obj);
  const worldHash = sha256({ wsId, objId: obj.id, objSeq });
  const stratRev = sha256({ strat: objSeq, worldHash });

  const stratRow = (
    await sql(
      `insert into strategies (
         workspace_id, objective_id, category, allocations, operations,
         estimated_settlement, estimated_cost_usdc, estimated_delivery_seconds, verification, verified_at
       ) values ($1, $2, 'hedera_local', $3, $4, $5, '100000', 10, 'passed', now())
       returning id`,
      [
        wsId,
        obj.id,
        JSON.stringify([{ network, assetId: "HBAR", amount: operations[0].inputAmount }]),
        JSON.stringify(
          operations.map((o) => ({
            kind: o.kind === "saucerswap-v2-swap" ? "local-swap" : o.kind,
            network: o.network ?? network,
            assetId: o.inputAssetId,
            amount: o.inputAmount,
          }))
        ),
        String(targetAmount),
      ]
    )
  ).rows[0];

  if (evidenceId) {
    await sql(
      "insert into strategy_evidence (workspace_id, strategy_id, evidence_id) values ($1, $2, $3)",
      [wsId, stratRow.id, evidenceId]
    );
  }

  const decRow = (
    await sql(
      `insert into financial_decisions (
         workspace_id, environment, objective_id, objective_revision, world_revision_hash,
         policy_version, model_version, status, selected_strategy_id, selected_tradeoff_reason,
         revisit_count, verification_passed, execution_eligible, payload
       ) values ($1, $2, $3, $4, $5, $6, 'deterministic-test', 'selected', $7, 'Best verified route', 0, $8, $9, '{}')
       returning id`,
      [
        wsId,
        environment,
        obj.id,
        objRev,
        worldHash,
        pol.version,
        stratRow.id,
        verificationPassed,
        executionEligible,
      ]
    )
  ).rows[0];

  const planRow = (
    await sql(
      `insert into execution_plans (
         workspace_id, environment, objective_id, objective_revision, decision_id,
         strategy_id, strategy_revision, world_revision_hash, policy_version, recovery_revision,
         status, remaining_shortfall, confirmed_settled, actual_fees_usdc, recovery_budget_remaining_usdc,
         expires_at, payload
       ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 0, 'awaiting_authorization', $10, 0, 0, '1000000', $11, $12)
       returning id`,
      [
        wsId,
        environment,
        obj.id,
        objRev,
        decRow.id,
        stratRow.id,
        stratRev,
        worldHash,
        pol.version,
        String(targetAmount),
        new Date(Date.now() + 1_800_000).toISOString(),
        JSON.stringify({ slippageBps: 150 }),
      ]
    )
  ).rows[0];

  const opIds = [];
  for (let i = 0; i < operations.length; i++) {
    const op = operations[i];
    const opRow = (
      await sql(
        `insert into execution_plan_operations (
           workspace_id, plan_id, operation_key, sequence_order, kind, network, protocol,
           input_asset_id, output_asset_id, input_amount, expected_output_amount, min_output_amount,
           max_fee_usdc, depends_on_keys, preconditions, expected_effects, settlement_verification,
           wallet_id, status, expires_at
         ) values (
           $1, $2, $3, $4, $5, $6, $7,
           $8, $9, $10, $11, $12,
           $13, $14, '[]', $15, $16,
           $17, 'awaiting_authorization', $18
         ) returning id`,
        [
          wsId,
          planRow.id,
          op.operationKey ?? `op-${i}`,
          i,
          op.kind,
          op.network ?? network,
          op.protocol ?? "saucerswap-v1",
          op.inputAssetId,
          op.outputAssetId ?? null,
          op.inputAmount,
          op.expectedOutputAmount ?? null,
          op.minOutputAmount ?? null,
          op.maxFeeUsdc ?? "100000",
          op.dependsOnKeys ?? [],
          JSON.stringify(op.expectedEffects ?? {}),
          JSON.stringify(op.settlementVerification ?? {}),
          op.walletId === undefined ? walletId : op.walletId,
          op.expiresAt ?? new Date(Date.now() + 900_000).toISOString(),
        ]
      )
    ).rows[0];
    opIds.push(opRow.id);
  }

  return {
    objective: obj,
    strategyId: stratRow.id,
    decisionId: decRow.id,
    planId: planRow.id,
    operationIds: opIds,
  };
}

test("1. Mainnet safety lock fails closed on mainnet networks and mainnet environments", async () => {
  assert.throws(
    () => safety.assertMainnetExecutionDisabled("hedera-mainnet", "testnet"),
    (err) => err.code === "forbidden"
  );
  assert.throws(
    () => safety.assertMainnetExecutionDisabled("unichain-mainnet", "testnet"),
    (err) => err.code === "forbidden"
  );
  assert.throws(
    () => safety.assertMainnetExecutionDisabled("hedera-testnet", "mainnet"),
    (err) => err.code === "forbidden"
  );
  assert.doesNotThrow(() => safety.assertMainnetExecutionDisabled("hedera-testnet", "testnet"));
  assert.doesNotThrow(() => safety.assertMainnetExecutionDisabled("unichain-sepolia", "testnet"));

  await seedSnapshot(wMain.id, "hedera-mainnet", "HBAR", "1000000000");
  const mainPlan = await seedExecutablePlan({
    wsId: wsMain.id,
    environment: "mainnet",
    network: "hedera-mainnet",
    walletId: wMain.id,
    destinationAccountId: "0.0.8203",
    operations: [
      {
        kind: "local-swap",
        network: "hedera-mainnet",
        inputAssetId: "HBAR",
        outputAssetId: HEDERA_NETWORKS.mainnet.usdcAsset.identifier,
        inputAmount: "200000000",
        expectedOutputAmount: "5000000",
        minOutputAmount: "4900000",
      },
    ],
  });

  await assert.rejects(
    safety.authorizeExecutionPlan(db, owner, wsMain.id, {
      planId: mainPlan.planId,
      mode: "wallet",
    }),
    (err) => err.code === "forbidden"
  );
});

test("2. Strict role separation: operator/viewer/outsider cannot authorize; approver can authorize but cannot submit; unverified decision blocked", async () => {
  await seedSnapshot(wFunding.id, "hedera-testnet", "HBAR", "1000000000");
  const seeded = await seedExecutablePlan({
    operations: [
      {
        kind: "local-swap",
        inputAssetId: "HBAR",
        outputAssetId: TESTNET_USDC,
        inputAmount: "200000000",
        expectedOutputAmount: "5000000",
        minOutputAmount: "4900000",
        expectedEffects: { router: ROUTER_TESTNET, recipient: "0.0.8201", gasReserveAmount: "25000000" },
      },
    ],
  });

  for (const deniedUser of [operator, viewer, outsider]) {
    await assert.rejects(
      safety.authorizeExecutionPlan(db, deniedUser, wsTest.id, {
        planId: seeded.planId,
        mode: "wallet",
        approvedContracts: [ROUTER_TESTNET],
      }),
      (err) => err.code === "forbidden"
    );
  }

  // Unverified financial decision cannot be authorized even by owner/approver.
  const unverifiedSeed = await seedExecutablePlan({
    verificationPassed: false,
    executionEligible: false,
    operations: [
      {
        kind: "local-swap",
        inputAssetId: "HBAR",
        outputAssetId: TESTNET_USDC,
        inputAmount: "100000000",
        expectedOutputAmount: "2500000",
        minOutputAmount: "2400000",
      },
    ],
  });
  await assert.rejects(
    safety.authorizeExecutionPlan(db, approver, wsTest.id, {
      planId: unverifiedSeed.planId,
      mode: "wallet",
    }),
    (err) => err.code === "conflict"
  );

  // Approver authorizes valid plan; approver cannot submit, while operator can verifyPreSubmissionSafety.
  const auth = await safety.authorizeExecutionPlan(db, approver, wsTest.id, {
    planId: seeded.planId,
    mode: "wallet",
    approvedContracts: [ROUTER_TESTNET],
  });
  assert.equal(auth.allocationIds.length, 1);

  await assert.rejects(
    safety.verifyPreSubmissionSafety(db, approver, wsTest.id, {
      authorizationId: auth.authorizationId,
      operationId: seeded.operationIds[0],
    }),
    (err) => err.code === "forbidden"
  );

  const pre = await safety.verifyPreSubmissionSafety(db, operator, wsTest.id, {
    authorizationId: auth.authorizationId,
    operationId: seeded.operationIds[0],
  });
  assert.equal(pre.allowed, true);
  assert.equal(pre.intentHash, auth.intentHash);

  // Cleanly release reservation so subsequent tests start with exact balance.
  await sql("update authorizations set revoked_at = now() where id = $1", [auth.authorizationId]);
  await sql("update capital_allocations set state = 'released' where id = any($1::uuid[])", [auth.allocationIds]);
});

test("3. Concurrent objective double-spend blocking (including gas reserve fee) and multi-op produced balance chaining", async () => {
  // Wallet holds exactly 10 HBAR (1_000_000_000 tinybars).
  // Plan A requires 5.5 HBAR + 0.5 HBAR gas reserve = 6.0 HBAR.
  // Plan B requires 4.5 HBAR + 0.5 HBAR gas reserve = 5.0 HBAR (or even 4.5 HBAR alone exceeds remaining 4.0 HBAR).
  await seedSnapshot(wFunding.id, "hedera-testnet", "HBAR", "1000000000");

  const planA = await seedExecutablePlan({
    operations: [
      {
        kind: "local-swap",
        inputAssetId: "HBAR",
        outputAssetId: TESTNET_USDC,
        inputAmount: "550000000",
        expectedOutputAmount: "5000000",
        minOutputAmount: "4900000",
        expectedEffects: { router: ROUTER_TESTNET, recipient: "0.0.8201", gasReserveAmount: "50000000" },
      },
    ],
  });

  const planB = await seedExecutablePlan({
    operations: [
      {
        kind: "local-swap",
        inputAssetId: "HBAR",
        outputAssetId: TESTNET_USDC,
        inputAmount: "450000000",
        expectedOutputAmount: "4000000",
        minOutputAmount: "3900000",
        expectedEffects: { router: ROUTER_TESTNET, recipient: "0.0.8201" },
      },
    ],
  });

  const results = await Promise.allSettled([
    safety.authorizeExecutionPlan(db, owner, wsTest.id, {
      planId: planA.planId,
      mode: "wallet",
      approvedContracts: [ROUTER_TESTNET],
    }),
    safety.authorizeExecutionPlan(db, owner, wsTest.id, {
      planId: planB.planId,
      mode: "wallet",
      approvedContracts: [ROUTER_TESTNET],
    }),
  ]);

  const fulfilled = results.filter((r) => r.status === "fulfilled");
  const rejected = results.filter((r) => r.status === "rejected");
  assert.equal(fulfilled.length, 1, "Only one simultaneous objective may reserve the shared balance");
  assert.equal(rejected.length, 1, "Second simultaneous objective must fail closed");
  assert.equal(rejected[0].reason.code, "conflict");

  const totalHeldRow = (
    await sql(
      `select coalesce(sum(amount), 0)::text as total
       from capital_allocations
       where wallet_id = $1 and asset_id = 'HBAR' and state in ('reserved', 'committed', 'in_flight')`,
      [wFunding.id]
    )
  ).rows[0];
  assert.ok(BigInt(totalHeldRow.total) <= BigInt("1000000000"), "Reserved capital must never exceed snapshot");

  // Clean up winner reservation for next scenario.
  await sql("update authorizations set revoked_at = now() where id = $1", [fulfilled[0].value.authorizationId]);
  await sql("update capital_allocations set state = 'released' where id = any($1::uuid[])", [
    fulfilled[0].value.allocationIds,
  ]);

  // Multi-step dependent plan: Op 0 swaps 3 HBAR (+ 0.2 HBAR gas) -> 5 USDC; Op 1 transfers produced 5 USDC (+ 0.1 HBAR gas).
  // Wallet has 0 USDC snapshot, yet authorization succeeds because Op 1 consumes Op 0's produced USDC!
  const multiPlan = await seedExecutablePlan({
    operations: [
      {
        operationKey: "swap-hbar",
        kind: "local-swap",
        inputAssetId: "HBAR",
        outputAssetId: TESTNET_USDC,
        inputAmount: "300000000",
        expectedOutputAmount: "5000000",
        minOutputAmount: "5000000",
        expectedEffects: { router: ROUTER_TESTNET, recipient: "0.0.8202", gasReserveAmount: "20000000" },
      },
      {
        operationKey: "settle-usdc",
        kind: "settlement-transfer",
        inputAssetId: TESTNET_USDC,
        outputAssetId: TESTNET_USDC,
        inputAmount: "5000000",
        expectedOutputAmount: "5000000",
        minOutputAmount: "5000000",
        dependsOnKeys: ["swap-hbar"],
        expectedEffects: { recipient: "0.0.8201", gasReserveAmount: "10000000", gasAssetId: "HBAR" },
      },
    ],
  });

  const multiAuth = await safety.authorizeExecutionPlan(db, owner, wsTest.id, {
    planId: multiPlan.planId,
    mode: "wallet",
    approvedContracts: [ROUTER_TESTNET],
  });
  assert.equal(multiAuth.allocationIds.length, 2, "Reserves swap HBAR+gas and transfer HBAR gas cleanly");

  const multiTotalRow = (
    await sql(
      `select coalesce(sum(amount), 0)::text as total
       from capital_allocations where id = any($1::uuid[])`,
      [multiAuth.allocationIds]
    )
  ).rows[0];
  assert.equal(multiTotalRow.total, "330000000");

  await sql("update authorizations set revoked_at = now() where id = $1", [multiAuth.authorizationId]);
  await sql("update capital_allocations set state = 'released' where id = any($1::uuid[])", [multiAuth.allocationIds]);
});

test("4. Capital allocation lifecycle transitions enforce reserved -> committed -> in_flight -> finalized | released", async () => {
  await seedSnapshot(wFunding.id, "hedera-testnet", "HBAR", "1000000000");
  const seeded = await seedExecutablePlan({
    operations: [
      {
        kind: "local-swap",
        inputAssetId: "HBAR",
        outputAssetId: TESTNET_USDC,
        inputAmount: "200000000",
        expectedOutputAmount: "5000000",
        minOutputAmount: "4900000",
        expectedEffects: { router: ROUTER_TESTNET, recipient: "0.0.8201" },
      },
    ],
  });
  const auth = await safety.authorizeExecutionPlan(db, owner, wsTest.id, {
    planId: seeded.planId,
    mode: "wallet",
    approvedContracts: [ROUTER_TESTNET],
  });
  const allocId = auth.allocationIds[0];

  const execRow = (
    await sql(
      `insert into executions (workspace_id, objective_id, strategy_id, authorization_id, status, idempotency_key, plan_id, decision_id)
       values ($1, $2, $3, $4, 'pending', $5, $6, $7) returning id`,
      [
        wsTest.id,
        seeded.objective.id,
        seeded.strategyId,
        auth.authorizationId,
        `exec:${auth.authorizationId}`,
        seeded.planId,
        seeded.decisionId,
      ]
    )
  ).rows[0];

  const client = await db.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('axiom.user_id', $1, true)", [owner]);

    // Invalid skips must fail.
    await assert.rejects(
      safety.transitionCapitalAllocationState(client, wsTest.id, allocId, ["reserved"], "in_flight", undefined, execRow.id),
      (err) => err.code === "conflict"
    );
    await assert.rejects(
      safety.transitionCapitalAllocationState(client, wsTest.id, allocId, ["reserved"], "committed"),
      (err) => err.code === "invalid"
    );

    // Valid chain: reserved -> committed -> in_flight -> finalized.
    await safety.transitionCapitalAllocationState(client, wsTest.id, allocId, ["reserved"], "committed", undefined, execRow.id);
    await safety.transitionCapitalAllocationState(client, wsTest.id, allocId, ["committed"], "in_flight");
    await safety.transitionCapitalAllocationState(client, wsTest.id, allocId, ["in_flight"], "finalized", "195000000");

    // Terminal state cannot transition again.
    await assert.rejects(
      safety.transitionCapitalAllocationState(client, wsTest.id, allocId, ["in_flight"], "released"),
      (err) => err.code === "conflict"
    );
    await client.query("commit");
  } finally {
    await client.release();
  }

  const finalAlloc = (await sql("select state, amount::text from capital_allocations where id = $1", [allocId])).rows[0];
  assert.equal(finalAlloc.state, "finalized");
  assert.equal(finalAlloc.amount, "195000000");
});

test("5. Objective change, policy version change, emergency pause, and expiry/revocation invalidate authorization and release capital cleanly", async () => {
  // Use wAgent (0.0.8201) for agent mode checks as well (within 5 HBAR AGENT_MAX_TINYBARS).
  await seedSnapshot(wAgent.id, "hedera-testnet", "HBAR", "1000000000");

  // A. Objective revision change invalidates authorization at submission time.
  const objPlan = await seedExecutablePlan({
    walletId: wAgent.id,
    operations: [
      {
        kind: "local-swap",
        inputAssetId: "HBAR",
        outputAssetId: TESTNET_USDC,
        inputAmount: "200000000",
        expectedOutputAmount: "5000000",
        minOutputAmount: "4900000",
        expectedEffects: { router: ROUTER_TESTNET, recipient: "0.0.8201" },
      },
    ],
  });
  const objAuth = await safety.authorizeExecutionPlan(db, owner, wsTest.id, {
    planId: objPlan.planId,
    mode: "agent",
    walletId: wAgent.id,
    approvedContracts: [ROUTER_TESTNET],
  });
  // Even without revocation, objective term drift fails objective_revision check at submission time.
  await sql("update objectives set target_amount = '6000000' where id = $1", [objPlan.objective.id]);
  const objDriftCheck = await safety.verifyPreSubmissionSafety(db, operator, wsTest.id, {
    authorizationId: objAuth.authorizationId,
    operationId: objPlan.operationIds[0],
  });
  assert.equal(objDriftCheck.allowed, false);
  assert.equal(objDriftCheck.checks.find((c) => c.check === "objective_revision")?.passed, false);

  // Full store.updateObjective also revokes prior authorizations and changes revision.
  await store.updateObjective(db, owner, wsTest.id, objPlan.objective.id, { targetAmount: "7000000" });
  const objCheck = await safety.verifyPreSubmissionSafety(db, operator, wsTest.id, {
    authorizationId: objAuth.authorizationId,
    operationId: objPlan.operationIds[0],
  });
  assert.equal(objCheck.allowed, false);
  assert.equal(objCheck.checks.find((c) => c.check === "objective_revision")?.passed, false);
  assert.equal(objCheck.checks.find((c) => c.check === "authorization_unrevoked")?.passed, false);

  await sql("update capital_allocations set state = 'released' where id = any($1::uuid[])", [objAuth.allocationIds]);

  // B. Expiry & revocation block submission and cleanly release capital so a subsequent objective can reserve it.
  const expPlan = await seedExecutablePlan({
    walletId: wAgent.id,
    operations: [
      {
        kind: "local-swap",
        inputAssetId: "HBAR",
        outputAssetId: TESTNET_USDC,
        inputAmount: "450000000",
        expectedOutputAmount: "9000000",
        minOutputAmount: "8800000",
        expectedEffects: { router: ROUTER_TESTNET, recipient: "0.0.8201" },
      },
    ],
  });
  const expAuth = await safety.authorizeExecutionPlan(db, owner, wsTest.id, {
    planId: expPlan.planId,
    mode: "agent",
    walletId: wAgent.id,
    approvedContracts: [ROUTER_TESTNET],
    expirySeconds: 0.05,
  });

  // Synthetic clock past expiry immediately blocks pre-submission check.
  const futureCheck = await safety.verifyPreSubmissionSafety(db, operator, wsTest.id, {
    authorizationId: expAuth.authorizationId,
    operationId: expPlan.operationIds[0],
    nowIso: new Date(Date.now() + 60_000).toISOString(),
  });
  assert.equal(futureCheck.allowed, false);
  assert.equal(futureCheck.checks.find((c) => c.check === "authorization_unexpired")?.passed, false);

  // Wait for DB expiry (80ms > 50ms) and verify authorizing a second 450M+400M objective auto-releases expired capital!
  await new Promise((r) => setTimeout(r, 80));
  const followPlan = await seedExecutablePlan({
    walletId: wAgent.id,
    operations: [
      {
        kind: "local-swap",
        inputAssetId: "HBAR",
        outputAssetId: TESTNET_USDC,
        inputAmount: "450000000",
        expectedOutputAmount: "9000000",
        minOutputAmount: "8800000",
        expectedEffects: { router: ROUTER_TESTNET, recipient: "0.0.8201", gasReserveAmount: "400000000" },
      },
    ],
  });
  const followAuth = await safety.authorizeExecutionPlan(db, owner, wsTest.id, {
    planId: followPlan.planId,
    mode: "agent",
    walletId: wAgent.id,
    approvedContracts: [ROUTER_TESTNET],
  });
  const releasedOld = (
    await sql("select state from capital_allocations where id = $1", [expAuth.allocationIds[0]])
  ).rows[0];
  assert.equal(releasedOld.state, "released", "Expired unsubmitted authorization capital must be released cleanly");

  // Revocation blocks submission directly.
  await sql("update authorizations set revoked_at = now() where id = $1", [followAuth.authorizationId]);
  const revokedCheck = await safety.verifyPreSubmissionSafety(db, operator, wsTest.id, {
    authorizationId: followAuth.authorizationId,
    operationId: followPlan.operationIds[0],
  });
  assert.equal(revokedCheck.allowed, false);
  assert.equal(revokedCheck.checks.find((c) => c.check === "authorization_unrevoked")?.passed, false);

  // Release revoked capital via transitionCapitalAllocationState.
  const relClient = await db.connect();
  try {
    await relClient.query("begin");
    await relClient.query("select set_config('axiom.user_id', $1, true)", [owner]);
    await safety.transitionCapitalAllocationState(relClient, wsTest.id, followAuth.allocationIds[0], ["reserved"], "released");
    await relClient.query("commit");
  } finally {
    await relClient.release();
  }

  // C. Policy version change & Emergency Pause reject both submission and new authorizations.
  const polPlan = await seedExecutablePlan({
    walletId: wAgent.id,
    operations: [
      {
        kind: "local-swap",
        inputAssetId: "HBAR",
        outputAssetId: TESTNET_USDC,
        inputAmount: "150000000",
        expectedOutputAmount: "3000000",
        minOutputAmount: "2900000",
        expectedEffects: { router: ROUTER_TESTNET, recipient: "0.0.8201" },
      },
    ],
  });
  const polAuth = await safety.authorizeExecutionPlan(db, owner, wsTest.id, {
    planId: polPlan.planId,
    mode: "agent",
    walletId: wAgent.id,
    approvedContracts: [ROUTER_TESTNET],
  });
  const pausedPlan = await seedExecutablePlan({
    walletId: wAgent.id,
    operations: [
      {
        kind: "local-swap",
        inputAssetId: "HBAR",
        outputAssetId: TESTNET_USDC,
        inputAmount: "100000000",
        expectedOutputAmount: "2000000",
        minOutputAmount: "1950000",
      },
    ],
  });

  await store.createPolicyVersion(db, owner, wsTest.id, {
    ...basePolicy,
    executionPaused: true,
  });

  const pausedCheck = await safety.verifyPreSubmissionSafety(db, operator, wsTest.id, {
    authorizationId: polAuth.authorizationId,
    operationId: polPlan.operationIds[0],
  });
  assert.equal(pausedCheck.allowed, false);
  assert.equal(pausedCheck.checks.find((c) => c.check === "policy_version")?.passed, false);
  assert.equal(pausedCheck.checks.find((c) => c.check === "emergency_pause")?.passed, false);

  // Authorizing a pre-existing plan while emergency pause is active fails closed.
  await assert.rejects(
    safety.authorizeExecutionPlan(db, owner, wsTest.id, {
      planId: pausedPlan.planId,
      mode: "agent",
      walletId: wAgent.id,
    }),
    (err) => err.code === "conflict" && /paused/i.test(err.message)
  );

  // Restore unpaused policy for remaining tests and clean up allocations.
  await store.createPolicyVersion(db, owner, wsTest.id, { ...basePolicy, executionPaused: false });
  await sql("update authorizations set revoked_at = now() where id = $1", [polAuth.authorizationId]);
  await sql("update capital_allocations set state = 'released' where id = any($1::uuid[])", [polAuth.allocationIds]);
});

test("6. Wallet mode Hedera swap verifies exact signed intent bytes and rejects amount/contract/calldata/txId/key tampering", async () => {
  await seedSnapshot(wFunding.id, "hedera-testnet", "HBAR", "1000000000");

  const txId = TransactionId.generate(AccountId.fromString("0.0.8202")).toString();
  const calldataHex = "0x7ff36ab500000000000000000000000000000000000000000000000000000000004c4b40";
  const gasLimit = "350000";
  const payableTinybars = "200000000";
  const maxFee = "50000000";

  const seeded = await seedExecutablePlan({
    walletId: wFunding.id,
    operations: [
      {
        kind: "local-swap",
        inputAssetId: "HBAR",
        outputAssetId: TESTNET_USDC,
        inputAmount: payableTinybars,
        expectedOutputAmount: "5000000",
        minOutputAmount: "4900000",
        expectedEffects: {
          router: ROUTER_TESTNET,
          recipient: "0.0.8201",
          transactionId: txId,
          gasLimit,
          payableTinybars,
          calldata: calldataHex,
          maxTransactionFee: maxFee,
          gasReserveAmount: maxFee,
        },
      },
    ],
  });

  const auth = await safety.authorizeExecutionPlan(db, owner, wsTest.id, {
    planId: seeded.planId,
    mode: "wallet",
    walletId: wFunding.id,
    approvedContracts: [ROUTER_TESTNET],
  });

  const buildSigned = async ({
    useTxId = txId,
    useRouter = ROUTER_TESTNET,
    usePayable = payableTinybars,
    useCalldata = calldataHex,
    useKey = walletEdKey,
  } = {}) => {
    const tx = new ContractExecuteTransaction()
      .setTransactionId(TransactionId.fromString(useTxId))
      .setContractId(ContractId.fromString(useRouter))
      .setGas(Number(gasLimit))
      .setPayableAmount(Hbar.fromTinybars(usePayable))
      .setFunctionParameters(Buffer.from(useCalldata.slice(2), "hex"))
      .setMaxTransactionFee(Hbar.fromTinybars(maxFee))
      .setNodeAccountIds([AccountId.fromString("0.0.3")])
      .freeze();
    await tx.sign(useKey);
    return b64Tx(tx);
  };

  // Valid signed intent passes all safety gates.
  const goodSigned = await buildSigned();
  const okRes = await safety.verifyPreSubmissionSafety(db, operator, wsTest.id, {
    authorizationId: auth.authorizationId,
    operationId: seeded.operationIds[0],
    signedTxBase64: goodSigned,
  });
  assert.equal(okRes.allowed, true);
  assert.equal(okRes.checks.find((c) => c.check === "wallet_signed_intent")?.passed, true);
  assert.equal(okRes.checks.find((c) => c.check === "wallet_signed_signature")?.passed, true);

  // Tamper 1: payable amount modified.
  const badAmt = await buildSigned({ usePayable: "150000000" });
  const badAmtRes = await safety.verifyPreSubmissionSafety(db, operator, wsTest.id, {
    authorizationId: auth.authorizationId,
    operationId: seeded.operationIds[0],
    signedTxBase64: badAmt,
  });
  assert.equal(badAmtRes.allowed, false);
  assert.equal(badAmtRes.checks.find((c) => c.check === "wallet_signed_intent")?.passed, false);

  // Tamper 2: router contract swapped to unauthorized contract.
  const badContract = await buildSigned({ useRouter: ROUTER_OTHER });
  const badContractRes = await safety.verifyPreSubmissionSafety(db, operator, wsTest.id, {
    authorizationId: auth.authorizationId,
    operationId: seeded.operationIds[0],
    signedTxBase64: badContract,
  });
  assert.equal(badContractRes.allowed, false);
  assert.equal(badContractRes.checks.find((c) => c.check === "wallet_signed_intent")?.passed, false);

  // Tamper 3: calldata bytes tampered.
  const badCalldata = await buildSigned({
    useCalldata: "0x7ff36ab50000000000000000000000000000000000000000000000000000000000000001",
  });
  const badCalldataRes = await safety.verifyPreSubmissionSafety(db, operator, wsTest.id, {
    authorizationId: auth.authorizationId,
    operationId: seeded.operationIds[0],
    signedTxBase64: badCalldata,
  });
  assert.equal(badCalldataRes.allowed, false);
  assert.equal(badCalldataRes.checks.find((c) => c.check === "wallet_signed_intent")?.passed, false);

  // Tamper 4: transactionId tampered.
  const badTxId = await buildSigned({
    useTxId: TransactionId.generate(AccountId.fromString("0.0.8202")).toString(),
  });
  const badTxIdRes = await safety.verifyPreSubmissionSafety(db, operator, wsTest.id, {
    authorizationId: auth.authorizationId,
    operationId: seeded.operationIds[0],
    signedTxBase64: badTxId,
  });
  assert.equal(badTxIdRes.allowed, false);
  assert.equal(badTxIdRes.checks.find((c) => c.check === "wallet_signed_intent")?.passed, false);

  // Tamper 5: signed by wrong private key.
  const badKeySigned = await buildSigned({ useKey: attackerKey });
  const badKeyRes = await safety.verifyPreSubmissionSafety(db, operator, wsTest.id, {
    authorizationId: auth.authorizationId,
    operationId: seeded.operationIds[0],
    signedTxBase64: badKeySigned,
  });
  assert.equal(badKeyRes.allowed, false);
  assert.equal(badKeyRes.checks.find((c) => c.check === "wallet_signed_signature")?.passed, false);

  // Tamper 6: malformed bytes.
  const badBytesRes = await safety.verifyPreSubmissionSafety(db, operator, wsTest.id, {
    authorizationId: auth.authorizationId,
    operationId: seeded.operationIds[0],
    signedTxBase64: "bm90IGEgdHJhbnNhY3Rpb24=",
  });
  assert.equal(badBytesRes.allowed, false);
  assert.equal(badBytesRes.checks.find((c) => c.check === "wallet_signed_intent")?.passed, false);

  // Record append-only submission attempts & verify submission_count + duplicate block.
  const attempt1 = await safety.recordSubmissionAttempt(db, operator, wsTest.id, {
    planId: seeded.planId,
    operationId: seeded.operationIds[0],
    mode: "wallet",
    signerAccount: "0.0.8202",
    intentHash: auth.intentHash,
    outcome: "precheck_rejected",
    errorCode: "tampered_intent",
    errorMessage: "Rejected tampered wallet tx before broadcast.",
    rawEvidence: { check: "wallet_signed_intent" },
  });
  assert.equal(attempt1.attemptNumber, 1);

  const countAfterReject = (
    await sql("select submission_count from execution_plan_operations where id = $1", [seeded.operationIds[0]])
  ).rows[0].submission_count;
  assert.equal(countAfterReject, 0, "Rejected precheck must not increment submission_count");

  const attempt2 = await safety.recordSubmissionAttempt(db, operator, wsTest.id, {
    planId: seeded.planId,
    operationId: seeded.operationIds[0],
    mode: "wallet",
    signerAccount: "0.0.8202",
    intentHash: auth.intentHash,
    outcome: "submitted",
    txReference: txId,
  });
  assert.equal(attempt2.attemptNumber, 2);

  const opAfterSubmit = (
    await sql("select submission_count, tx_reference from execution_plan_operations where id = $1", [
      seeded.operationIds[0],
    ])
  ).rows[0];
  assert.equal(opAfterSubmit.submission_count, 1);
  assert.equal(opAfterSubmit.tx_reference, txId);

  // Append-only trigger blocks mutating or deleting submission attempt records.
  await assert.rejects(
    asApp(db, operator, "update execution_submission_attempts set outcome = 'reverted' where id = $1", [attempt2.id]),
    sqlState("23001")
  );

  // Second submission safety check must block silent double submission.
  const dupCheck = await safety.verifyPreSubmissionSafety(db, operator, wsTest.id, {
    authorizationId: auth.authorizationId,
    operationId: seeded.operationIds[0],
    signedTxBase64: goodSigned,
  });
  assert.equal(dupCheck.allowed, false);
  assert.equal(dupCheck.checks.find((c) => c.check === "operation_not_submitted")?.passed, false);

  await sql("update authorizations set revoked_at = now() where id = $1", [auth.authorizationId]);
  await sql("update capital_allocations set state = 'released' where id = any($1::uuid[])", [auth.allocationIds]);
});

test("7. Agent HBAR cap, evidence expiry, wallet disablement, and recipient/contract allowlist tampering are rejected", async () => {
  await seedSnapshot(wAgent.id, "hedera-testnet", "HBAR", "1000000000");

  // Agent mode > AGENT_MAX_TINYBARS (5 HBAR = 500_000_000 tinybars) is rejected.
  const overCapPlan = await seedExecutablePlan({
    walletId: wAgent.id,
    operations: [
      {
        kind: "local-swap",
        inputAssetId: "HBAR",
        outputAssetId: TESTNET_USDC,
        inputAmount: "500000001",
        expectedOutputAmount: "5000000",
        minOutputAmount: "4900000",
        expectedEffects: { router: ROUTER_TESTNET, recipient: "0.0.8201" },
      },
    ],
  });
  await assert.rejects(
    safety.authorizeExecutionPlan(db, owner, wsTest.id, {
      planId: overCapPlan.planId,
      mode: "agent",
      walletId: wAgent.id,
      approvedContracts: [ROUTER_TESTNET],
    }),
    (err) => err.code === "conflict" && /AGENT_MAX_TINYBARS/i.test(err.message)
  );

  // Linked evidence expiry, recipient tamper, and disabled wallet fail verifyPreSubmissionSafety.
  const provRow = (
    await sql(
      `insert into evidence_providers (workspace_id, ens_name, service_category, endpoint, max_price_usdc)
       values ($1, 'oracle-0802.eth', 'liquidity', 'https://oracle.example.com/v1', '100000')
       returning id`,
      [wsTest.id]
    )
  ).rows[0];
  const evRow = (
    await sql(
      `insert into evidence_records (
         workspace_id, provider_id, evidence_type, provenance, content_hash, cost_usdc,
         acquired_at, expires_at, verification_status
       ) values ($1, $2, 'liquidity_quote', 'oracle-0802.eth', $3, '0', now(), now() + interval '30 seconds', 'valid')
       returning id`,
      [wsTest.id, provRow.id, sha256({ ev: "0802" })]
    )
  ).rows[0];

  const guardedPlan = await seedExecutablePlan({
    walletId: wAgent.id,
    evidenceId: evRow.id,
    operations: [
      {
        kind: "local-swap",
        inputAssetId: "HBAR",
        outputAssetId: TESTNET_USDC,
        inputAmount: "100000000",
        expectedOutputAmount: "2000000",
        minOutputAmount: "1950000",
        expectedEffects: { router: ROUTER_TESTNET, recipient: "0.0.8201" },
      },
    ],
  });
  const guardedAuth = await safety.authorizeExecutionPlan(db, owner, wsTest.id, {
    planId: guardedPlan.planId,
    mode: "agent",
    walletId: wAgent.id,
    approvedContracts: [ROUTER_TESTNET],
  });

  // Synthetic clock past evidence expiry fails quote_and_evidence_valid.
  const expiredEvRes = await safety.verifyPreSubmissionSafety(db, operator, wsTest.id, {
    authorizationId: guardedAuth.authorizationId,
    operationId: guardedPlan.operationIds[0],
    nowIso: new Date(Date.now() + 45_000).toISOString(),
  });
  assert.equal(expiredEvRes.allowed, false);
  assert.equal(expiredEvRes.checks.find((c) => c.check === "quote_and_evidence_valid")?.passed, false);

  // Tamper operation recipient & contract outside binding allowlists.
  await sql(
    `update execution_plan_operations
     set expected_effects = jsonb_set(jsonb_set(expected_effects, '{recipient}', '"0.0.999999"'), '{router}', '"0.0.99999"')
     where id = $1`,
    [guardedPlan.operationIds[0]]
  );
  const scopeTamperRes = await safety.verifyPreSubmissionSafety(db, operator, wsTest.id, {
    authorizationId: guardedAuth.authorizationId,
    operationId: guardedPlan.operationIds[0],
  });
  assert.equal(scopeTamperRes.allowed, false);
  assert.equal(scopeTamperRes.checks.find((c) => c.check === "binding_scope_and_allowlists")?.passed, false);

  // Disable wallet after authorization.
  await sql("update wallets set disabled_at = now() where id = $1", [wAgent.id]);
  const disabledWalletRes = await safety.verifyPreSubmissionSafety(db, operator, wsTest.id, {
    authorizationId: guardedAuth.authorizationId,
    operationId: guardedPlan.operationIds[0],
  });
  assert.equal(disabledWalletRes.allowed, false);
  assert.equal(disabledWalletRes.checks.find((c) => c.check === "wallet_verified_and_enabled")?.passed, false);
});
