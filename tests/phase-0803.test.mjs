import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { encodeFunctionData, erc20Abi, maxUint256 } from "viem";
import { testDb } from "./helpers/pglite.mjs";
import { loadSource } from "./helpers/test-env.mjs";

const store = await loadSource("src/lib/server/store.ts");
const execCross = await loadSource("src/lib/server/execution-cross-chain.ts");
const { HEDERA_NETWORKS, SAUCERSWAP_V2_MAINNET, UNICHAIN_PROTOCOL_CONTRACTS, USDT0_CONTRACTS } =
  await loadSource("src/lib/networks.ts");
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

const owner = await store.ensureUser(db, "supabase:0803-owner");
const UNI_MAINNET = UNICHAIN_PROTOCOL_CONTRACTS["unichain-mainnet"];
const UNI_SEPOLIA = UNICHAIN_PROTOCOL_CONTRACTS["unichain-sepolia"];
const HEDERA_MAINNET_USDC = HEDERA_NETWORKS.mainnet.usdcAsset.identifier;
const HEDERA_MAINNET_USDT0 = USDT0_CONTRACTS.mainnet.hedera.tokenId;
const HEDERA_TESTNET_USDC = HEDERA_NETWORKS.testnet.usdcAsset.identifier;

const basePolicy = {
  ...DEFAULT_FINANCIAL_POLICY,
  maxPerOperationUsdc: 500,
  maxDailySpendUsdc: 2000,
  maxCapitalExpenditureUsdc: 2000,
  maxExecutionCostUsdc: 50,
  maxIntelligenceBudgetUsdc: 5,
  maxSlippageBps: 100,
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
};

const testnetWs = await store.createWorkspace(db, owner, {
  name: "Phase 08.03 Testnet",
  environment: "testnet",
  settlementAccountId: "0.0.8031",
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy: basePolicy,
});

const mainnetWs = await store.createWorkspace(db, owner, {
  name: "Phase 08.03 Mainnet",
  environment: "mainnet",
  settlementAccountId: "0.0.8032",
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy: basePolicy,
});

const UNI_SENDER = "0x1111111111111111111111111111111111111111";
const uniMainWallet = (
  await sql(
    `insert into wallets (workspace_id, environment, network, address, role, ownership_verified_at)
     values ($1, 'mainnet', 'unichain-mainnet', $2, 'funding', now()) returning id`,
    [mainnetWs.id, UNI_SENDER]
  )
).rows[0];
await sql(
  `insert into wallets (workspace_id, environment, network, address, role, ownership_verified_at)
   values ($1, 'mainnet', 'hedera-mainnet', '0.0.8032', 'settlement', now())`,
  [mainnetWs.id]
);
const uniTestWallet = (
  await sql(
    `insert into wallets (workspace_id, environment, network, address, role, ownership_verified_at)
     values ($1, 'testnet', 'unichain-sepolia', $2, 'funding', now()) returning id`,
    [testnetWs.id, UNI_SENDER]
  )
).rows[0];

let snapSeq = 0;
async function refreshUnichainMainnetUsdcSnapshot(amount = "500000000") {
  const observedAt = new Date(Date.now() - 5000 + ++snapSeq * 50).toISOString();
  await sql(
    `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, valuation_usd, source, observed_at)
     values ($1, $2, 'unichain-mainnet', $3, $4, null, 'rpc', $5)`,
    [mainnetWs.id, uniMainWallet.id, UNI_MAINNET.usdc, amount, observedAt]
  );
}

const sha64 = (s) => createHash("sha256").update(s).digest("hex");

let fixtureCounter = 0;
async function createCrossChainPlanFixture(ws, opts = {}) {
  const idx = ++fixtureCounter;
  const env = ws.environment;
  const isMain = env === "mainnet";
  const destAcc = isMain ? "0.0.8032" : "0.0.8031";
  const targetAmount = opts.targetAmount ?? "100000000";
  const obj = await store.createObjective(db, owner, ws.id, {
    name: `0803 Cross-Chain Plan ${idx}`,
    destinationAccountId: destAcc,
    asset: "USDC",
    targetAmount,
    deadline: new Date(Date.now() + 3_600_000).toISOString(),
    constraints: {
      maxExecutionCostUsdc: 25,
      maxIntelligenceBudgetUsdc: 1,
      maxCapitalExpenditureUsdc: 500,
      maxSlippageBps: 100,
      minTreasuryReserveUsdc: 0,
      allowCrossChainFunding: true,
      requireHumanApproval: true,
      allowedFundingSources: ["unichain", "mixed"],
      allowedFundingNetworks: ["hedera", "unichain"],
      allowedFundingAssets: ["USDC"],
      executionRestrictions: "",
    },
  });

  const strategyId = (
    await sql(
      `insert into strategies (workspace_id, objective_id, category, allocations, operations, estimated_settlement, estimated_cost_usdc, estimated_delivery_seconds, verification)
       values ($1, $2, 'cross_chain', '[]'::jsonb, '[]'::jsonb, $3, '100000', 180, 'passed') returning id`,
      [ws.id, obj.id, targetAmount]
    )
  ).rows[0].id;

  const objRev = sha64(`obj:${obj.id}:${idx}`);
  const worldHash = sha64(`world:${obj.id}:${idx}`);
  const decisionId = (
    await sql(
      `insert into financial_decisions (
         workspace_id, environment, objective_id, objective_revision, world_revision_hash,
         policy_version, model_version, status, selected_strategy_id, verification_passed,
         execution_eligible, payload
       ) values ($1, $2, $3, $4, $5, 1, 'axiom-test-v1', 'selected', $6, true, true, '{}'::jsonb) returning id`,
      [ws.id, env, obj.id, objRev, worldHash, strategyId]
    )
  ).rows[0].id;

  let authId = null;
  if (opts.withAuthorization) {
    authId = (
      await sql(
        `insert into authorizations (
           workspace_id, policy_id, objective_id, strategy_id, approved_operations,
           max_amount_usdc, authorized_by, reference, expires_at
         ) values (
           $1, (select id from financial_policies where workspace_id = $1 order by version desc limit 1),
           $2, $3, array['local-swap', 'cross-chain-transfer', 'uniswap-swap', 'allowance-approval', 'saucerswap-v2-swap', 'destination-verify'],
           '500000000', $4, $5, now() + interval '1 hour'
         ) returning id`,
        [ws.id, obj.id, strategyId, owner, `auth-0803-${idx}-${randomUUID()}`]
      )
    ).rows[0].id;
  }

  let executionId = null;
  if (opts.withExecution && authId) {
    executionId = (
      await sql(
        `insert into executions (workspace_id, objective_id, strategy_id, authorization_id, status, idempotency_key, decision_id)
         values ($1, $2, $3, $4, 'executing', $5, $6) returning id`,
        [ws.id, obj.id, strategyId, authId, `exec-0803-${idx}-${randomUUID()}`, decisionId]
      )
    ).rows[0].id;
  }

  const planId = (
    await sql(
      `insert into execution_plans (
         workspace_id, environment, objective_id, objective_revision, decision_id,
         strategy_id, strategy_revision, world_revision_hash, policy_version,
         status, remaining_shortfall, confirmed_settled, expires_at, payload
       ) values (
         $1, $2, $3, $4, $5, $6, 'strat-rev-1', $7, 1, 'executing', $8, '0', now() + interval '1 hour', '{}'::jsonb
       ) returning id`,
      [ws.id, env, obj.id, objRev, decisionId, strategyId, worldHash, targetAmount]
    )
  ).rows[0].id;

  const uniNet = isMain ? "unichain-mainnet" : "unichain-sepolia";
  const hederaNet = isMain ? "hedera-mainnet" : "hedera-testnet";
  const uniUsdc = isMain ? UNI_MAINNET.usdc : UNI_SEPOLIA.usdc;
  const uniUsdt0 = isMain ? UNI_MAINNET.usdt0 : "0x000000000000000000000000000000000000dead";
  const hedUsdt0 = isMain ? HEDERA_MAINNET_USDT0 : "0.0.9999999";
  const hedUsdc = isMain ? HEDERA_MAINNET_USDC : HEDERA_TESTNET_USDC;
  const uniWalletId = isMain ? uniMainWallet.id : uniTestWallet.id;

  const opsToCreate = [
    {
      key: "step-1-allowance",
      seq: 1,
      kind: "allowance-approval",
      network: uniNet,
      protocol: "erc20",
      inAsset: uniUsdc,
      outAsset: uniUsdc,
      inAmt: "100500000",
      expOut: "100500000",
      minOut: "100500000",
      deps: [],
      walletId: uniWalletId,
    },
    {
      key: "step-2-uniswap",
      seq: 2,
      kind: "uniswap-swap",
      network: uniNet,
      protocol: "uniswap-v3",
      inAsset: uniUsdc,
      outAsset: uniUsdt0,
      inAmt: "100500000",
      expOut: targetAmount,
      minOut: targetAmount,
      deps: ["step-1-allowance"],
      walletId: uniWalletId,
    },
    {
      key: "step-3-bridge",
      seq: 3,
      kind: "cross-chain-transfer",
      network: uniNet,
      protocol: "usdt0-oft-v2",
      inAsset: uniUsdt0,
      outAsset: hedUsdt0,
      inAmt: targetAmount,
      expOut: targetAmount,
      minOut: "99000000",
      deps: ["step-2-uniswap"],
      walletId: uniWalletId,
    },
    {
      key: "step-4-verify",
      seq: 4,
      kind: "destination-verify",
      network: hederaNet,
      protocol: "usdt0-oft-v2",
      inAsset: hedUsdt0,
      outAsset: hedUsdt0,
      inAmt: targetAmount,
      expOut: targetAmount,
      minOut: "99000000",
      deps: ["step-3-bridge"],
      walletId: null,
    },
    {
      key: "step-5-saucer",
      seq: 5,
      kind: "saucerswap-v2-swap",
      network: hederaNet,
      protocol: "saucerswap-v2",
      inAsset: hedUsdt0,
      outAsset: hedUsdc,
      inAmt: targetAmount,
      expOut: targetAmount,
      minOut: "99000000",
      deps: ["step-4-verify"],
      walletId: null,
    },
  ];

  const ops = {};
  for (const item of opsToCreate) {
    const row = (
      await sql(
        `insert into execution_plan_operations (
           workspace_id, plan_id, execution_id, operation_key, sequence_order, kind, network, protocol,
           input_asset_id, output_asset_id, input_amount, expected_output_amount, min_output_amount,
           depends_on_keys, wallet_id, authorization_id, status
         ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, 'planned')
         returning id`,
        [
          ws.id,
          planId,
          executionId,
          item.key,
          item.seq,
          item.kind,
          item.network,
          item.protocol,
          item.inAsset,
          item.outAsset,
          item.inAmt,
          item.expOut,
          item.minOut,
          item.deps,
          item.walletId,
          authId,
        ]
      )
    ).rows[0];
    ops[item.kind] = row.id;
  }

  return { objective: obj, planId, executionId, authId, ops };
}

function makeControlledAdapters(overrides = {}) {
  const futureIso = new Date(Date.now() + 60_000).toISOString();
  return {
    controlledSimulation: true,
    inspectDestinationAccess: async () => ({
      accountExists: true,
      usdt0Associated: true,
      usdcAssociated: true,
      autoAssociationEnabled: false,
      usdt0Balance: "100000000",
      hbarBalanceTinybars: "500000000",
      requiredGasTinybars: "10000000",
    }),
    quoteSourceUniswap: async (q) => ({
      protocol: "uniswap-v3",
      router: UNI_MAINNET.swapRouter02,
      pool: "0x5c75bfb6194d7d763d33ea292cbc50cda806451b",
      feeTier: 100,
      tokenIn: q.tokenIn,
      tokenOut: q.tokenOut,
      amountIn: "100100000",
      maxAmountIn: "100500000",
      expectedOut: "100000000",
      minOut: "99500000",
      expiresAt: futureIso,
    }),
    quoteBridgeOft: async (q) => ({
      peersVerified: true,
      hederaPeerBytes32: `0x${"0".repeat(24)}e3119e23fc2371d1e6b01775ba312035425a53d6`,
      nativeFeeWei: "32070740894355",
      lzTokenFeeWei: "0",
      amountLD: q.amountLD,
      minAmountLD: q.minAmountLD,
      expiresAt: futureIso,
    }),
    quoteDestinationSaucerV2: async (q) => ({
      available: true,
      protocol: "saucerswap-v2",
      router: SAUCERSWAP_V2_MAINNET.swapRouter,
      quoter: SAUCERSWAP_V2_MAINNET.quoterV2,
      pool: "0x017ee56b8a9098f5a9bde20075deb0c5a6906ef1",
      feeTier: 500,
      amountIn: q.amountIn,
      expectedOut: "100000000",
      minOut: "99000000",
      estimatedGasTinybars: "10000000",
      expiresAt: futureIso,
    }),
    prepareBoundedAllowance: async (a) => {
      const spenderHex = a.spender.startsWith("0x") ? a.spender : evmAddress(a.spender);
      return {
        to: a.tokenAddress,
        data: encodeFunctionData({
          abi: erc20Abi,
          functionName: "approve",
          args: [spenderHex, BigInt(a.amount)],
        }),
        value: "0",
        spender: spenderHex,
        amount: a.amount,
        approvalMode: "erc20",
        approvalRequired: true,
      };
    },
    verifyBridgeDelivery: async (v) => ({
      delivered: true,
      arrivedAmount: v.expectedAmountUsdt0,
      bridgeGuid: v.bridgeGuid ?? `0x${"ab".repeat(32)}`,
    }),
    executeDestinationSwap: async (e) => ({
      executed: true,
      settled: true,
      txReference: "0.0.8032@1733443200.123456789",
      actualOutUsdc: e.expectedOutUsdc,
    }),
    ...overrides,
  };
}

test("1. Testnet USDT0 bridge returns unsupported: true and status: blocked honestly; unauthorized agent mainnet mode is refused", async () => {
  const testFixture = await createCrossChainPlanFixture(testnetWs);
  const res = await execCross.prepareCrossChainExecutionStep(db, owner, testnetWs.id, {
    planId: testFixture.planId,
    operationId: testFixture.ops["cross-chain-transfer"],
    objectiveId: testFixture.objective.id,
    mode: "wallet",
  });

  assert.equal(res.unsupported, true);
  assert.equal(res.status, "blocked");
  assert.equal(res.transferId, null);
  assert.equal(res.unsignedTransactions.length, 0);
  assert.match(res.detail, /unichain-sepolia|hedera-testnet|no official deployment/i);

  const opRow = (
    await sql("select status from execution_plan_operations where id = $1", [
      testFixture.ops["cross-chain-transfer"],
    ])
  ).rows[0];
  assert.equal(opRow.status, "blocked");

  // Unauthorized mainnet agent mode without authorization record must block / await authorization.
  const mainNoAuth = await createCrossChainPlanFixture(mainnetWs, { withAuthorization: false });
  const unauthRes = await execCross.prepareCrossChainExecutionStep(db, owner, mainnetWs.id, {
    planId: mainNoAuth.planId,
    operationId: mainNoAuth.ops["allowance-approval"],
    objectiveId: mainNoAuth.objective.id,
    mode: "agent",
  });
  assert.equal(unauthRes.status, "awaiting_authorization");
  assert.equal(unauthRes.unsignedTransactions.length, 0);
  assert.match(unauthRes.detail, /authorization/i);
});

test("2. Rejects unbounded MaxUint256 allowance approvals", async () => {
  const fixture = await createCrossChainPlanFixture(mainnetWs, { withAuthorization: true });
  await assert.rejects(
    () =>
      execCross.prepareCrossChainExecutionStep(db, owner, mainnetWs.id, {
        planId: fixture.planId,
        operationId: fixture.ops["allowance-approval"],
        objectiveId: fixture.objective.id,
        mode: "wallet",
        adapters: makeControlledAdapters({
          prepareBoundedAllowance: async (a) => ({
            to: a.tokenAddress,
            data: encodeFunctionData({
              abi: erc20Abi,
              functionName: "approve",
              args: [a.spender, maxUint256],
            }),
            value: "0",
            spender: a.spender,
            amount: maxUint256.toString(),
          }),
        }),
      }),
    (err) => err?.code === "conflict" && /MaxUint256/i.test(err.message)
  );
});

test("3. Controlled End-to-End 5-step Unichain -> Uniswap V3 -> USDT0 OFT -> Destination Verify -> SaucerSwap V2 progression", async () => {
  await refreshUnichainMainnetUsdcSnapshot("500000000");
  const fixture = await createCrossChainPlanFixture(mainnetWs, {
    withAuthorization: true,
    withExecution: true,
  });
  const adapters = makeControlledAdapters();

  // Step 1: Bounded allowance approval
  const step1 = await execCross.prepareCrossChainExecutionStep(db, owner, mainnetWs.id, {
    planId: fixture.planId,
    operationId: fixture.ops["allowance-approval"],
    objectiveId: fixture.objective.id,
    mode: "wallet",
    adapters,
  });
  assert.equal(step1.status, "ready");
  assert.equal(step1.unsupported, false);
  assert.ok(step1.transferId);
  assert.equal(step1.unsignedTransactions.length, 1);
  assert.equal(step1.unsignedTransactions[0].bounded, true);
  assert.notEqual(step1.unsignedTransactions[0].amount, maxUint256.toString());

  await sql("update execution_plan_operations set status = 'confirmed' where id = $1", [
    fixture.ops["allowance-approval"],
  ]);

  // Step 2: Uniswap source swap USDC -> USDT0
  const step2 = await execCross.prepareCrossChainExecutionStep(db, owner, mainnetWs.id, {
    planId: fixture.planId,
    operationId: fixture.ops["uniswap-swap"],
    objectiveId: fixture.objective.id,
    mode: "wallet",
    adapters,
  });
  assert.equal(step2.status, "ready");
  assert.equal(step2.transferId, step1.transferId);
  assert.equal(step2.unsignedTransactions[0].kind, "uniswap-swap");

  await sql("update execution_plan_operations set status = 'confirmed' where id = $1", [
    fixture.ops["uniswap-swap"],
  ]);

  // Step 3: LayerZero USDT0 OFT bridge send
  const step3 = await execCross.prepareCrossChainExecutionStep(db, owner, mainnetWs.id, {
    planId: fixture.planId,
    operationId: fixture.ops["cross-chain-transfer"],
    objectiveId: fixture.objective.id,
    mode: "wallet",
    adapters,
  });
  assert.equal(step3.status, "ready");
  assert.equal(step3.transferId, step1.transferId);
  assert.equal(step3.unsignedTransactions.length, 2);
  assert.equal(step3.unsignedTransactions[1].kind, "cross-chain-transfer");

  const srcSubmitted = await execCross.handleCrossChainTransferEvent(db, owner, mainnetWs.id, {
    planId: fixture.planId,
    operationId: fixture.ops["cross-chain-transfer"],
    transferId: step1.transferId,
    event: "source_submitted",
    txReference: `0x${"11".repeat(32)}`,
  });
  assert.equal(srcSubmitted.status, "submitted");
  assert.equal(srcSubmitted.transferStatus, "source_submitted");
  assert.equal(srcSubmitted.retryPermitted, false);

  const srcConfirmed = await execCross.handleCrossChainTransferEvent(db, owner, mainnetWs.id, {
    planId: fixture.planId,
    operationId: fixture.ops["cross-chain-transfer"],
    transferId: step1.transferId,
    event: "source_confirmed",
    txReference: `0x${"11".repeat(32)}`,
    bridgeGuid: `0x${"ab".repeat(32)}`,
  });
  assert.equal(srcConfirmed.status, "confirming");
  assert.equal(srcConfirmed.transferStatus, "source_confirmed");

  // Step 4: Destination verification on Hedera
  const step4 = await execCross.prepareCrossChainExecutionStep(db, owner, mainnetWs.id, {
    planId: fixture.planId,
    operationId: fixture.ops["destination-verify"],
    objectiveId: fixture.objective.id,
    mode: "wallet",
    adapters,
  });
  assert.equal(step4.status, "confirmed");

  // Step 5: SaucerSwap V2 destination USDT0 -> USDC swap after arrival + fresh requote + gas
  const step5 = await execCross.prepareCrossChainExecutionStep(db, owner, mainnetWs.id, {
    planId: fixture.planId,
    operationId: fixture.ops["saucerswap-v2-swap"],
    objectiveId: fixture.objective.id,
    mode: "wallet",
    adapters,
  });
  assert.equal(step5.status, "ready");
  assert.ok(step5.unsignedTransactions.some((t) => t.kind === "saucerswap-v2-swap"));

  const settled = await execCross.handleCrossChainTransferEvent(db, owner, mainnetWs.id, {
    planId: fixture.planId,
    operationId: fixture.ops["saucerswap-v2-swap"],
    transferId: step1.transferId,
    event: "destination_settled",
    expectedOutUsdc: "100000000",
    adapters,
  });
  assert.equal(settled.status, "confirmed");
  assert.equal(settled.transferStatus, "settled");
  assert.equal(settled.requiresReconciliation, false);

  const planAfter = (
    await sql("select status, confirmed_settled, remaining_shortfall from execution_plans where id = $1", [
      fixture.planId,
    ])
  ).rows[0];
  assert.equal(planAfter.status, "completed");
  assert.equal(planAfter.confirmed_settled, "100000000");
  assert.equal(planAfter.remaining_shortfall, "0");
});

test("4. Rejects premature SaucerSwap V2 destination swap before bridge receipt or when association is missing", async () => {
  await refreshUnichainMainnetUsdcSnapshot("500000000");
  const fixture = await createCrossChainPlanFixture(mainnetWs, { withAuthorization: true });
  const adapters = makeControlledAdapters();

  // Prepare step 1 to create queued transfer, but bridge has NOT arrived yet.
  const step1 = await execCross.prepareCrossChainExecutionStep(db, owner, mainnetWs.id, {
    planId: fixture.planId,
    operationId: fixture.ops["allowance-approval"],
    objectiveId: fixture.objective.id,
    mode: "wallet",
    adapters,
  });
  assert.ok(step1.transferId);

  const premature = await execCross.prepareCrossChainExecutionStep(db, owner, mainnetWs.id, {
    planId: fixture.planId,
    operationId: fixture.ops["saucerswap-v2-swap"],
    objectiveId: fixture.objective.id,
    mode: "wallet",
    adapters,
  });
  assert.equal(premature.status, "blocked");
  assert.equal(premature.unsignedTransactions.length, 0);
  assert.match(premature.detail, /premature|unmet|not been verified|not 'confirmed'/i);

  const prematureSettle = await execCross.handleCrossChainTransferEvent(db, owner, mainnetWs.id, {
    planId: fixture.planId,
    operationId: fixture.ops["saucerswap-v2-swap"],
    transferId: step1.transferId,
    event: "destination_settled",
  });
  assert.equal(prematureSettle.status, "blocked");
  assert.equal(prematureSettle.requiresReconciliation, true);

  // Even if destination_verify was marked confirmed, missing USDC association must block SaucerSwap V2.
  await sql(
    "update execution_plan_operations set status = 'confirmed' where id = any($1::uuid[])",
    [[fixture.ops["allowance-approval"], fixture.ops["uniswap-swap"], fixture.ops["cross-chain-transfer"], fixture.ops["destination-verify"]]]
  );
  await sql("update cross_chain_transfers set status = 'destination_confirmed' where id = $1", [
    step1.transferId,
  ]);
  const missingAssoc = await execCross.prepareCrossChainExecutionStep(db, owner, mainnetWs.id, {
    planId: fixture.planId,
    operationId: fixture.ops["saucerswap-v2-swap"],
    objectiveId: fixture.objective.id,
    mode: "wallet",
    adapters: makeControlledAdapters({
      inspectDestinationAccess: async () => ({
        accountExists: true,
        usdt0Associated: true,
        usdcAssociated: false,
        autoAssociationEnabled: false,
      }),
    }),
  });
  assert.equal(missingAssoc.status, "blocked");
  assert.equal(missingAssoc.unsignedTransactions.length, 0);
});

test("5. Duplicate status notifications are idempotent without duplicating observations; bridge_delayed keeps capital encumbered", async () => {
  await refreshUnichainMainnetUsdcSnapshot("500000000");
  const fixture = await createCrossChainPlanFixture(mainnetWs, { withAuthorization: true });
  const adapters = makeControlledAdapters();

  const step1 = await execCross.prepareCrossChainExecutionStep(db, owner, mainnetWs.id, {
    planId: fixture.planId,
    operationId: fixture.ops["allowance-approval"],
    objectiveId: fixture.objective.id,
    mode: "wallet",
    adapters,
  });
  const transferId = step1.transferId;
  const bridgeOpId = fixture.ops["cross-chain-transfer"];

  const sub1 = await execCross.handleCrossChainTransferEvent(db, owner, mainnetWs.id, {
    planId: fixture.planId,
    operationId: bridgeOpId,
    transferId,
    event: "source_submitted",
    txReference: `0x${"22".repeat(32)}`,
    nowIso: "2026-12-05T20:00:00.000Z",
  });
  const sub2 = await execCross.handleCrossChainTransferEvent(db, owner, mainnetWs.id, {
    planId: fixture.planId,
    operationId: bridgeOpId,
    transferId,
    event: "source_submitted",
    txReference: `0x${"22".repeat(32)}`,
    nowIso: "2026-12-05T20:01:00.000Z",
  });
  assert.equal(sub1.status, "submitted");
  assert.equal(sub2.status, "submitted");
  assert.match(sub2.detail, /idempotent replay/i);

  const subCount = (
    await sql("select submission_count from execution_plan_operations where id = $1", [bridgeOpId])
  ).rows[0].submission_count;
  assert.equal(subCount, 1);

  const delay1 = await execCross.handleCrossChainTransferEvent(db, owner, mainnetWs.id, {
    planId: fixture.planId,
    operationId: bridgeOpId,
    transferId,
    event: "bridge_delayed",
    reason: "LayerZero DVN confirmation delayed",
    nowIso: "2026-12-05T20:05:00.000Z",
  });
  const delay2 = await execCross.handleCrossChainTransferEvent(db, owner, mainnetWs.id, {
    planId: fixture.planId,
    operationId: bridgeOpId,
    transferId,
    event: "bridge_delayed",
    reason: "LayerZero DVN confirmation delayed",
    nowIso: "2026-12-05T20:06:00.000Z",
  });
  assert.ok(["submitted", "confirming"].includes(delay1.status));
  assert.equal(delay1.retryPermitted, false);
  assert.equal(delay1.recoveryTrigger, "bridge_delay");
  assert.equal(delay2.status, delay1.status);
  assert.equal(delay2.retryPermitted, false);

  const obsCount = (
    await sql(
      "select count(*)::int as cnt from financial_observations where workspace_id = $1 and detail->>'transferId' = $2",
      [mainnetWs.id, transferId]
    )
  ).rows[0].cnt;
  assert.equal(obsCount, 1);

  const revCount = (
    await sql("select count(*)::int as cnt from execution_recovery_revisions where plan_id = $1", [
      fixture.planId,
    ])
  ).rows[0].cnt;
  assert.equal(revCount, 1);

  // Source capital allocation remains encumbered ('reserved'), never released during bridge delay!
  const allocState = (
    await sql(
      "select a.state from capital_allocations a join cross_chain_transfers t on t.allocation_id = a.id where t.id = $1",
      [transferId]
    )
  ).rows[0].state;
  assert.equal(allocState, "reserved");
});

test("6. unknown_outcome moves to reconciliation_required with retryPermitted: false and blocks automatic bridge resubmit", async () => {
  await refreshUnichainMainnetUsdcSnapshot("500000000");
  const fixture = await createCrossChainPlanFixture(mainnetWs, { withAuthorization: true });
  const adapters = makeControlledAdapters();

  const step1 = await execCross.prepareCrossChainExecutionStep(db, owner, mainnetWs.id, {
    planId: fixture.planId,
    operationId: fixture.ops["allowance-approval"],
    objectiveId: fixture.objective.id,
    mode: "wallet",
    adapters,
  });
  const transferId = step1.transferId;
  const bridgeOpId = fixture.ops["cross-chain-transfer"];

  const unk = await execCross.handleCrossChainTransferEvent(db, owner, mainnetWs.id, {
    planId: fixture.planId,
    operationId: bridgeOpId,
    transferId,
    event: "unknown_outcome",
    reason: "RPC broadcast timed out before receipt hash returned",
  });
  assert.equal(unk.status, "reconciliation_required");
  assert.equal(unk.transferStatus, "reconciliation_required");
  assert.equal(unk.requiresReconciliation, true);
  assert.equal(unk.recoveryTrigger, "unknown_tx_outcome");
  assert.equal(unk.retryPermitted, false);

  // Automatic bridge resubmit via source_submitted MUST be blocked!
  const resubmitEvent = await execCross.handleCrossChainTransferEvent(db, owner, mainnetWs.id, {
    planId: fixture.planId,
    operationId: bridgeOpId,
    transferId,
    event: "source_submitted",
    txReference: `0x${"33".repeat(32)}`,
  });
  assert.equal(resubmitEvent.status, "reconciliation_required");
  assert.equal(resubmitEvent.retryPermitted, false);
  assert.equal(resubmitEvent.requiresReconciliation, true);

  // Re-preparing bridge operation MUST also refuse automatic resubmit!
  const reprepare = await execCross.prepareCrossChainExecutionStep(db, owner, mainnetWs.id, {
    planId: fixture.planId,
    operationId: bridgeOpId,
    objectiveId: fixture.objective.id,
    mode: "wallet",
    adapters,
  });
  assert.equal(reprepare.status, "reconciliation_required");
  assert.equal(reprepare.unsignedTransactions.length, 0);
});

test("7. Emits partial_settlement, insufficient_gas, quote_expiration, and failed_tx recovery triggers accurately", async () => {
  await refreshUnichainMainnetUsdcSnapshot("5000000000");
  const fixture = await createCrossChainPlanFixture(mainnetWs, { withAuthorization: true });
  const adapters = makeControlledAdapters();

  const step1 = await execCross.prepareCrossChainExecutionStep(db, owner, mainnetWs.id, {
    planId: fixture.planId,
    operationId: fixture.ops["allowance-approval"],
    objectiveId: fixture.objective.id,
    mode: "wallet",
    adapters,
  });
  const transferId = step1.transferId;

  await execCross.handleCrossChainTransferEvent(db, owner, mainnetWs.id, {
    planId: fixture.planId,
    operationId: fixture.ops["cross-chain-transfer"],
    transferId,
    event: "source_submitted",
    txReference: `0x${"44".repeat(32)}`,
  });

  // Partial receipt (60M arrived out of 100M expected)
  const partialRes = await execCross.handleCrossChainTransferEvent(db, owner, mainnetWs.id, {
    planId: fixture.planId,
    operationId: fixture.ops["destination-verify"],
    transferId,
    event: "partial_receipt",
    arrivedAmount: "60000000",
  });
  assert.equal(partialRes.status, "reconciliation_required");
  assert.equal(partialRes.requiresReconciliation, true);
  assert.equal(partialRes.recoveryTrigger, "partial_settlement");
  assert.equal(partialRes.retryPermitted, false);

  // Insufficient gas trigger
  const gasRes = await execCross.handleCrossChainTransferEvent(db, owner, mainnetWs.id, {
    planId: fixture.planId,
    operationId: fixture.ops["saucerswap-v2-swap"],
    transferId,
    event: "insufficient_gas",
  });
  assert.equal(gasRes.status, "blocked");
  assert.equal(gasRes.recoveryTrigger, "insufficient_gas");
  assert.equal(gasRes.retryPermitted, false);

  // Destination quote expired trigger
  const expRes = await execCross.handleCrossChainTransferEvent(db, owner, mainnetWs.id, {
    planId: fixture.planId,
    operationId: fixture.ops["saucerswap-v2-swap"],
    transferId,
    event: "destination_quote_expired",
  });
  assert.equal(expRes.status, "blocked");
  assert.equal(expRes.recoveryTrigger, "quote_expiration");
  assert.equal(expRes.retryPermitted, false);

  // Destination swap failure trigger
  const failRes = await execCross.handleCrossChainTransferEvent(db, owner, mainnetWs.id, {
    planId: fixture.planId,
    operationId: fixture.ops["saucerswap-v2-swap"],
    transferId,
    event: "destination_failed",
  });
  assert.equal(failRes.status, "reconciliation_required");
  assert.equal(failRes.transferStatus, "reconciliation_required");
  assert.equal(failRes.requiresReconciliation, true);
  assert.equal(failRes.recoveryTrigger, "failed_tx");
  assert.equal(failRes.retryPermitted, false);

  const revTriggers = (
    await sql(
      "select trigger, remaining_shortfall from execution_recovery_revisions where plan_id = $1 order by to_revision asc",
      [fixture.planId]
    )
  ).rows;
  assert.deepEqual(
    revTriggers.map((r) => r.trigger),
    ["partial_settlement", "insufficient_gas", "quote_expiration", "failed_tx"]
  );
  assert.equal(revTriggers[0].remaining_shortfall, "40000000");

  // Also check prepareCrossChainExecutionStep blocks on insufficient gas and expired SaucerSwap quote
  await sql(
    "update execution_plan_operations set status = 'confirmed' where id = any($1::uuid[])",
    [[fixture.ops["allowance-approval"], fixture.ops["uniswap-swap"], fixture.ops["cross-chain-transfer"], fixture.ops["destination-verify"]]]
  );
  await sql("update cross_chain_transfers set status = 'destination_confirmed' where id = $1", [
    transferId,
  ]);

  const prepGasBlocked = await execCross.prepareCrossChainExecutionStep(db, owner, mainnetWs.id, {
    planId: fixture.planId,
    operationId: fixture.ops["saucerswap-v2-swap"],
    objectiveId: fixture.objective.id,
    mode: "wallet",
    adapters: makeControlledAdapters({
      inspectDestinationAccess: async () => ({
        accountExists: true,
        usdt0Associated: true,
        usdcAssociated: true,
        autoAssociationEnabled: false,
        usdt0Balance: "100000000",
        hbarBalanceTinybars: "1000",
        requiredGasTinybars: "10000000",
      }),
    }),
  });
  assert.equal(prepGasBlocked.status, "blocked");
  assert.match(prepGasBlocked.detail, /insufficient hedera hbar gas/i);

  const prepExpiredBlocked = await execCross.prepareCrossChainExecutionStep(db, owner, mainnetWs.id, {
    planId: fixture.planId,
    operationId: fixture.ops["saucerswap-v2-swap"],
    objectiveId: fixture.objective.id,
    mode: "wallet",
    adapters: makeControlledAdapters({
      quoteDestinationSaucerV2: async (q) => ({
        available: true,
        amountIn: q.amountIn,
        expectedOut: "100000000",
        minOut: "99000000",
        expiresAt: new Date(Date.now() - 10_000).toISOString(),
        expired: true,
      }),
    }),
  });
  assert.equal(prepExpiredBlocked.status, "blocked");
  assert.match(prepExpiredBlocked.detail, /expired/i);
});

test("8. coordinateMixedFundingPlan enforces disjoint local + external <= targetSettlementAmount and prevents overfunding", async () => {
  const partialMixed = await createCrossChainPlanFixture(mainnetWs, { targetAmount: "100000000" });
  const capped = await execCross.coordinateMixedFundingPlan(db, owner, mainnetWs.id, {
    planId: partialMixed.planId,
    objectiveId: partialMixed.objective.id,
    targetSettlementAmount: "100000000",
    confirmedLocalAmount: "60000000",
    plannedExternalAmount: "70000000",
  });
  assert.equal(capped.localTranche, "60000000");
  assert.equal(capped.externalTranche, "40000000");
  assert.equal(capped.preventsOverfunding, true);
  assert.ok(BigInt(capped.localTranche) + BigInt(capped.externalTranche) <= BigInt("100000000"));

  const cappedOp = (
    await sql("select input_amount from execution_plan_operations where id = $1", [
      partialMixed.ops["cross-chain-transfer"],
    ])
  ).rows[0];
  assert.equal(cappedOp.input_amount, "40000000");

  // Local settles full target first -> unsubmitted external tranche drops to 0 and cancels cleanly!
  await refreshUnichainMainnetUsdcSnapshot("5000000000");
  const fullLocalMixed = await createCrossChainPlanFixture(mainnetWs, { targetAmount: "100000000" });
  await execCross.prepareCrossChainExecutionStep(db, owner, mainnetWs.id, {
    planId: fullLocalMixed.planId,
    operationId: fullLocalMixed.ops["allowance-approval"],
    objectiveId: fullLocalMixed.objective.id,
    mode: "wallet",
    adapters: makeControlledAdapters(),
  });

  const suppressed = await execCross.coordinateMixedFundingPlan(db, owner, mainnetWs.id, {
    planId: fullLocalMixed.planId,
    objectiveId: fullLocalMixed.objective.id,
    targetSettlementAmount: "100000000",
    confirmedLocalAmount: "100000000",
    plannedExternalAmount: "50000000",
  });
  assert.equal(suppressed.localTranche, "100000000");
  assert.equal(suppressed.externalTranche, "0");
  assert.equal(suppressed.preventsOverfunding, true);

  const extStatuses = (
    await sql("select status from execution_plan_operations where plan_id = $1", [
      fullLocalMixed.planId,
    ])
  ).rows.map((r) => r.status);
  assert.ok(extStatuses.every((s) => s === "cancelled"));

  const planCompleted = (
    await sql("select status, remaining_shortfall, confirmed_settled from execution_plans where id = $1", [
      fullLocalMixed.planId,
    ])
  ).rows[0];
  assert.equal(planCompleted.status, "completed");
  assert.equal(planCompleted.remaining_shortfall, "0");
  assert.equal(planCompleted.confirmed_settled, "100000000");
});
