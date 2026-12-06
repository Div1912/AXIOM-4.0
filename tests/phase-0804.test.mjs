import assert from "node:assert/strict";
import test from "node:test";
import { encodeAbiParameters, encodeEventTopics, getAbiItem, parseAbi } from "viem";
import { testDb } from "./helpers/pglite.mjs";
import { loadSource } from "./helpers/test-env.mjs";

const store = await loadSource("src/lib/server/store.ts");
const {
  DEFAULT_HISTORICAL_HEDERA_SWAP_TX_ID,
  verifyHistoricalHederaSwapEvidence,
  reconcileOperationOutcome,
  evaluateObjectiveSettlementStatus,
} = await loadSource("src/lib/server/execution-reconcile.ts");
const { HEDERA_NETWORKS, UNICHAIN_PROTOCOL_CONTRACTS } = await loadSource("src/lib/networks.ts");
const { SAUCERSWAP } = await loadSource("src/lib/server/saucerswap.ts");
const { evmAddress } = await loadSource("src/lib/server/hedera.ts");
const { DEFAULT_FINANCIAL_POLICY } = await loadSource("src/lib/workspace-storage.ts");

const { db, sql } = await testDb();

const owner = await store.ensureUser(db, "hedera:testnet:0.0.1001");
const viewer = await store.ensureUser(db, "hedera:testnet:0.0.1002");
const intruder = await store.ensureUser(db, "hedera:testnet:0.0.9999");

const TESTNET_USDC = HEDERA_NETWORKS.testnet.usdcAsset.identifier;
const SEPOLIA_USDC = UNICHAIN_PROTOCOL_CONTRACTS["unichain-sepolia"].usdc.toLowerCase();
const SEPOLIA_WETH = UNICHAIN_PROTOCOL_CONTRACTS["unichain-sepolia"].weth.toLowerCase();
const SEPOLIA_ROUTER = UNICHAIN_PROTOCOL_CONTRACTS["unichain-sepolia"].swapRouter02.toLowerCase();

const baseMs = Date.now();
const atMin = (minutes) => new Date(baseMs + minutes * 60_000).toISOString();
const revHash = "a".repeat(64);
const worldHash = "b".repeat(64);

const EVM_LOG_ABI = parseAbi([
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "event Approval(address indexed owner, address indexed spender, uint256 value)",
  "event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)",
  "event OFTSent(bytes32 indexed guid, uint32 dstEid, address indexed fromAddress, uint256 amountSentLD, uint256 amountReceivedLD)",
]);

function encodeEventLog({ abi, eventName, args }) {
  const item = getAbiItem({ abi, name: eventName });
  const topics = encodeEventTopics({ abi, eventName, args });
  const nonIndexed = item.inputs.filter((inp) => !inp.indexed);
  const data = encodeAbiParameters(
    nonIndexed,
    nonIndexed.map((inp) => args[inp.name])
  );
  return { topics, data };
}

function makeEncodedTransferLog(token, from, to, value) {
  const encoded = encodeEventLog({
    abi: EVM_LOG_ABI,
    eventName: "Transfer",
    args: { from, to, value: BigInt(value) },
  });
  return { address: token, topics: encoded.topics, data: encoded.data };
}

function makeEncodedSwapLog(pool, sender, recipient, amount0, amount1) {
  const encoded = encodeEventLog({
    abi: EVM_LOG_ABI,
    eventName: "Swap",
    args: {
      sender,
      recipient,
      amount0: BigInt(amount0),
      amount1: BigInt(amount1),
      sqrtPriceX96: BigInt("79228162514264337593543950336"),
      liquidity: BigInt(1_000_000),
      tick: 0,
    },
  });
  return { address: pool, topics: encoded.topics, data: encoded.data };
}

function makeEncodedApprovalLog(token, ownerAddr, spender, value) {
  const encoded = encodeEventLog({
    abi: EVM_LOG_ABI,
    eventName: "Approval",
    args: { owner: ownerAddr, spender, value: BigInt(value) },
  });
  return { address: token, topics: encoded.topics, data: encoded.data };
}

function makeEncodedOftSentLog(oft, guid, dstEid, fromAddress, amountSentLD, amountReceivedLD) {
  const encoded = encodeEventLog({
    abi: EVM_LOG_ABI,
    eventName: "OFTSent",
    args: {
      guid,
      dstEid,
      fromAddress,
      amountSentLD: BigInt(amountSentLD),
      amountReceivedLD: BigInt(amountReceivedLD),
    },
  });
  return { address: oft, topics: encoded.topics, data: encoded.data };
}

async function setupWorkspaceAndPlan(name, opts = {}) {
  const environment = opts.environment ?? "testnet";
  const targetAmount = opts.targetAmount ?? "10000000";
  const ws = await store.createWorkspace(db, owner, {
    name,
    environment,
    settlementAccountId: opts.settlementAccountId ?? "0.0.1001",
    settlementAsset: "USDC",
    displayCurrency: "USD",
    policy: {
      ...DEFAULT_FINANCIAL_POLICY,
      boundAccountId: opts.settlementAccountId ?? "0.0.1001",
      minTreasuryReserveUsdc: 0,
      maxPerOperationUsdc: 200,
      maxDailySpendUsdc: 500,
      maxCapitalExpenditureUsdc: 200,
      maxExecutionCostUsdc: 5,
      allowCrossChainFunding: true,
      allowMixedFunding: true,
      allowUniswapSourcing: true,
      allowedExecutionNetworks: ["hedera", "unichain"],
      allowedOperations: [
        "balance-read",
        "quote-discovery",
        "local-swap",
        "settlement-transfer",
        "cross-chain-transfer",
      ],
    },
  });

  if (environment !== "demo") {
    await sql("insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'viewer') on conflict do nothing", [
      ws.id,
      viewer,
    ]);
  }

  const policy = (await store.listPolicyVersions(db, owner, ws.id))[0];
  const hederaNet = environment === "mainnet" ? "hedera-mainnet" : "hedera-testnet";
  const uniNet = environment === "mainnet" ? "unichain-mainnet" : "unichain-sepolia";

  let wSettlement = null;
  let wFunding = null;
  let wOtherHedera = null;
  if (environment !== "demo") {
    wSettlement = (
      await sql(
        "insert into wallets (workspace_id, environment, network, address, role) values ($1, $2, $3, '0.0.1001', 'settlement') returning id",
        [ws.id, environment, hederaNet]
      )
    ).rows[0].id;
    wOtherHedera = (
      await sql(
        "insert into wallets (workspace_id, environment, network, address, role) values ($1, $2, $3, '0.0.2002', 'funding') returning id",
        [ws.id, environment, hederaNet]
      )
    ).rows[0].id;
    wFunding = (
      await sql(
        "insert into wallets (workspace_id, environment, network, address, role) values ($1, $2, $3, '0x1111111111111111111111111111111111111111', 'funding') returning id",
        [ws.id, environment, uniNet]
      )
    ).rows[0].id;
  }

  const obj = await store.createObjective(db, owner, ws.id, {
    name: `${name} Objective`,
    destinationAccountId: opts.settlementAccountId ?? "0.0.1001",
    asset: "USDC",
    targetAmount,
    deadline: atMin(60),
    constraints: {
      maxExecutionCostUsdc: 3,
      maxIntelligenceBudgetUsdc: 0.5,
      maxCapitalExpenditureUsdc: 150,
      maxSlippageBps: 50,
      minTreasuryReserveUsdc: 0,
      allowCrossChainFunding: environment !== "demo",
      requireHumanApproval: true,
      allowedFundingSources: environment === "demo" ? ["hedera_local"] : ["hedera_local", "cross_chain"],
      allowedFundingNetworks: environment === "demo" ? ["hedera"] : ["hedera", "unichain"],
      allowedFundingAssets: ["USDC", "HBAR"],
      executionRestrictions: "",
    },
  });

  const stratId = (
    await sql(
      `insert into strategies (workspace_id, objective_id, category, allocations, operations, estimated_settlement, estimated_cost_usdc, estimated_delivery_seconds, verification)
       values ($1, $2, 'hedera_local', '[]'::jsonb, '[]'::jsonb, $3, 500000, 15, 'passed') returning id`,
      [ws.id, obj.id, targetAmount]
    )
  ).rows[0].id;

  const decisionId = (
    await sql(
      `insert into financial_decisions
        (workspace_id, environment, objective_id, objective_revision, world_revision_hash, policy_version, model_version, status, selected_strategy_id, verification_passed, execution_eligible, payload)
       values ($1, $2, $3, $4, $5, $6, 'phase-07-v1', 'selected', $7, true, true, '{}'::jsonb) returning id`,
      [ws.id, environment, obj.id, revHash, worldHash, policy.version, stratId]
    )
  ).rows[0].id;

  const authId = (
    await sql(
      `insert into authorizations
        (workspace_id, policy_id, objective_id, strategy_id, approved_operations, max_amount_usdc, authorized_by, reference, expires_at, scope_payload)
       values ($1, $2, $3, $4, array['local-swap', 'settlement-transfer', 'uniswap-swap', 'allowance-approval', 'cross-chain-transfer', 'destination-verify', 'evidence-purchase', 'hcs-anchor'], 200000000, $5, $6, $7, $8::jsonb)
       returning id`,
      [
        ws.id,
        policy.id,
        obj.id,
        stratId,
        owner,
        `auth-${name}-${Math.random().toString(16).slice(2, 10)}`,
        atMin(120),
        JSON.stringify({ recipient: "0.0.1001" }),
      ]
    )
  ).rows[0].id;

  const execId = (
    await sql(
      `insert into executions (workspace_id, objective_id, strategy_id, authorization_id, status, idempotency_key)
       values ($1, $2, $3, $4, 'executing', $5) returning id`,
      [ws.id, obj.id, stratId, authId, `exec-${name}-${Math.random().toString(16).slice(2, 10)}`]
    )
  ).rows[0].id;

  const planId = (
    await sql(
      `insert into execution_plans
        (workspace_id, environment, objective_id, objective_revision, decision_id, strategy_id, strategy_revision, world_revision_hash, policy_version, recovery_revision, status, remaining_shortfall, confirmed_settled, expires_at)
       values ($1, $2, $3, $4, $5, $6, 's-rev-1', $7, $8, 0, 'executing', $9, 0, $10)
       returning id`,
      [ws.id, environment, obj.id, revHash, decisionId, stratId, worldHash, policy.version, targetAmount, atMin(45)]
    )
  ).rows[0].id;

  return { ws, policy, obj, stratId, decisionId, authId, execId, planId, wSettlement, wOtherHedera, wFunding };
}

async function insertPlanOp(params) {
  return (
    await sql(
      `insert into execution_plan_operations
        (workspace_id, plan_id, execution_id, operation_key, sequence_order, kind, network, protocol,
         input_asset_id, output_asset_id, input_amount, expected_output_amount, min_output_amount, max_fee_usdc,
         expected_effects, settlement_verification, wallet_id, authorization_id, allocation_id, cross_chain_transfer_id,
         status, tx_reference, expires_at, submitted_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb, $16::jsonb, $17, $18, $19, $20, $21, $22, $23, $24)
       returning *`,
      [
        params.workspaceId,
        params.planId,
        params.executionId ?? null,
        params.operationKey,
        params.sequenceOrder ?? 0,
        params.kind,
        params.network,
        params.protocol,
        params.inputAssetId,
        params.outputAssetId ?? null,
        params.inputAmount,
        params.expectedOutputAmount ?? null,
        params.minOutputAmount ?? null,
        params.maxFeeUsdc ?? "1000000",
        JSON.stringify(params.expectedEffects ?? {}),
        JSON.stringify(params.settlementVerification ?? {}),
        params.walletId ?? null,
        params.authorizationId ?? null,
        params.allocationId ?? null,
        params.crossChainTransferId ?? null,
        params.status ?? "submitted",
        params.txReference ?? null,
        params.expiresAt ?? atMin(30),
        params.submittedAt ?? new Date(baseMs - 5_000).toISOString(),
      ]
    )
  ).rows[0];
}

test("1. Historical Hedera swap verification (live graceful fallback + full Mirror evidence proof)", async () => {
  assert.equal(DEFAULT_HISTORICAL_HEDERA_SWAP_TX_ID, "0.0.11746090@1796478490.550733161");

  // Live or offline graceful execution: never throws and always yields a valid SettlementProof
  const liveOrGraceful = await verifyHistoricalHederaSwapEvidence();
  assert.equal(typeof liveOrGraceful.verified, "boolean");
  assert.ok(Array.isArray(liveOrGraceful.checks) && liveOrGraceful.checks.length > 0);
  assert.ok(
    ["settlement_verified", "reconciliation_required", "failed"].includes(liveOrGraceful.stageStatus)
  );

  // Full Mirror Node response verification for 0.0.11746090@1796478490.550733161
  const historicalProof = await verifyHistoricalHederaSwapEvidence(undefined, {
    adapters: {
      fetchHederaTx: async ({ transactionId }) => {
        assert.equal(transactionId, DEFAULT_HISTORICAL_HEDERA_SWAP_TX_ID);
        return {
          found: true,
          transactions: [
            {
              transaction_id: "0.0.11746090-1796478490-550733161",
              nonce: "0",
              result: "SUCCESS",
              name: "CONTRACTCALL",
              entity_id: SAUCERSWAP.testnet.router,
              consensus_timestamp: "1796478495.123456789",
              charged_tx_fee: "1450000",
              transfers: [
                { account: "0.0.11746090", amount: "-101450000" },
                { account: SAUCERSWAP.testnet.router, amount: "100000000" },
                { account: "0.0.98", amount: "1450000" },
              ],
              token_transfers: [
                { token_id: TESTNET_USDC, account: "0.0.11746090", amount: "5250000" },
              ],
            },
          ],
          contractResult: {
            contract_id: SAUCERSWAP.testnet.router,
            from: evmAddress("0.0.11746090"),
            gas_used: "185000",
            result: "SUCCESS",
          },
        };
      },
    },
  });

  assert.equal(historicalProof.verified, true);
  assert.equal(historicalProof.stageStatus, "settlement_verified");
  assert.equal(historicalProof.evidence?.actualInputAmount, "100000000");
  assert.equal(historicalProof.evidence?.actualOutputAmount, "5250000");
  assert.equal(historicalProof.evidence?.actualFeeAmount, "1450000");
  assert.equal(historicalProof.evidence?.contractAddressOrId, SAUCERSWAP.testnet.router);
  assert.ok(historicalProof.checks.every((c) => c.passed));
});

test("2. EVM reorg/confirmation gating: 1 confirmation => included (not confirmed_final), >= 2 => confirmed_final", async () => {
  const { ws, authId, execId, planId, wFunding } = await setupWorkspaceAndPlan("EVM Reorg Depth");

  await sql(
    `insert into assets (network, asset_id, symbol, decimals) values ('unichain-sepolia', $1, 'WETH', 18) on conflict do nothing`,
    [SEPOLIA_WETH]
  );

  const allocId = (
    await sql(
      `insert into capital_allocations (workspace_id, wallet_id, network, asset_id, amount, state, objective_id, execution_id)
       values ($1, $2, 'unichain-sepolia', $3, 50000000000000000, 'in_flight', (select objective_id from execution_plans where id = $4), $5)
       returning id`,
      [ws.id, wFunding, SEPOLIA_WETH, planId, execId]
    )
  ).rows[0].id;

  const sender = "0x1111111111111111111111111111111111111111";
  const txHash = "0x" + "12".repeat(32);
  const op = await insertPlanOp({
    workspaceId: ws.id,
    planId,
    executionId: execId,
    operationKey: "uni-swap-1",
    kind: "uniswap-swap",
    network: "unichain-sepolia",
    protocol: "uniswap-v3",
    inputAssetId: SEPOLIA_WETH,
    outputAssetId: SEPOLIA_USDC,
    inputAmount: "50000000000000000",
    expectedOutputAmount: "10000000",
    minOutputAmount: "9500000",
    walletId: wFunding,
    authorizationId: authId,
    allocationId: allocId,
    status: "submitted",
    txReference: txHash,
    settlementVerification: { sender, recipient: sender, router: SEPOLIA_ROUTER },
  });

  const receiptBody = {
    status: "success",
    transactionHash: txHash,
    blockNumber: 5000n,
    from: sender,
    to: SEPOLIA_ROUTER,
    gasUsed: 150_000n,
    effectiveGasPrice: 1_000_000_000n,
    logs: [
      makeEncodedTransferLog(SEPOLIA_WETH, sender, SEPOLIA_ROUTER, "50000000000000000"),
      makeEncodedTransferLog(SEPOLIA_USDC, SEPOLIA_ROUTER, sender, "9800000"),
      makeEncodedSwapLog(
        "0x2222222222222222222222222222222222222222",
        SEPOLIA_ROUTER,
        sender,
        "50000000000000000",
        "-9800000"
      ),
    ],
  };

  // Block height == 5000 => 1 confirmation (< minEvmConfirmations = 2)
  const res1 = await reconcileOperationOutcome(db, owner, ws.id, {
    operationId: op.id,
    minEvmConfirmations: 2,
    adapters: {
      fetchEvmReceipt: async () => ({ receipt: receiptBody, currentBlockNumber: 5000n }),
    },
  });
  assert.equal(res1.proof.verified, false);
  assert.equal(res1.proof.stageStatus, "included");
  assert.equal(res1.nextStatus, "confirming");
  assert.equal(res1.proof.evidence?.confirmations, 1);
  assert.equal(res1.proof.evidence?.reorgSafe, false);

  const allocAfter1 = (await sql("select state from capital_allocations where id = $1", [allocId])).rows[0];
  assert.equal(allocAfter1.state, "in_flight");
  const obsAfter1 = (await sql("select count(*)::int as c from financial_observations where workspace_id = $1", [ws.id]))
    .rows[0].c;
  assert.equal(obsAfter1, 0);

  // Block height == 5001 => 2 confirmations (>= 2) => confirmed_final!
  const res2 = await reconcileOperationOutcome(db, owner, ws.id, {
    operationId: op.id,
    minEvmConfirmations: 2,
    adapters: {
      fetchEvmReceipt: async () => ({ receipt: receiptBody, currentBlockNumber: 5001n }),
    },
  });
  assert.equal(res2.proof.verified, true);
  assert.equal(res2.proof.stageStatus, "confirmed_final");
  assert.equal(res2.nextStatus, "confirmed");
  assert.equal(res2.proof.evidence?.confirmations, 2);
  assert.equal(res2.proof.evidence?.reorgSafe, true);
  assert.equal(res2.proof.evidence?.actualOutputAmount, "9800000");

  // Intermediate Unichain swap MUST NOT satisfy Hedera USDC objective!
  assert.equal(res2.objectiveCompleted, false);

  const allocAfter2 = (await sql("select state from capital_allocations where id = $1", [allocId])).rows[0];
  assert.equal(allocAfter2.state, "finalized");
});

test("3. Timeout/null receipt & RPC transport errors NEVER imply failure; capital remains in_flight in reconciliation_required", async () => {
  const { ws, authId, execId, planId, wSettlement } = await setupWorkspaceAndPlan("Unknown Outcome Safety");

  await sql(
    `insert into assets (network, asset_id, symbol, decimals) values ('unichain-sepolia', $1, 'WETH', 18) on conflict do nothing`,
    [SEPOLIA_WETH]
  );

  const allocId = (
    await sql(
      `insert into capital_allocations (workspace_id, wallet_id, network, asset_id, amount, state, objective_id, execution_id)
       values ($1, $2, 'hedera-testnet', 'HBAR', 100000000, 'in_flight', (select objective_id from execution_plans where id = $3), $4)
       returning id`,
      [ws.id, wSettlement, planId, execId]
    )
  ).rows[0].id;

  const txId = "0.0.1001@1796478000.111222333";
  const expiredAt = new Date(baseMs - 60_000).toISOString();
  const op = await insertPlanOp({
    workspaceId: ws.id,
    planId,
    executionId: execId,
    operationKey: "hedera-timeout-op",
    kind: "local-swap",
    network: "hedera-testnet",
    protocol: "saucerswap-v1",
    inputAssetId: "HBAR",
    outputAssetId: TESTNET_USDC,
    inputAmount: "100000000",
    minOutputAmount: "4500000",
    walletId: wSettlement,
    authorizationId: authId,
    allocationId: allocId,
    status: "submitted",
    txReference: txId,
    expiresAt: expiredAt,
  });

  // RPC/Mirror transport exception BEFORE or AFTER timeout
  const resErr = await reconcileOperationOutcome(db, owner, ws.id, {
    operationId: op.id,
    nowIso: new Date(baseMs).toISOString(),
    adapters: {
      fetchHederaTx: async () => {
        throw new Error("ETIMEDOUT: Hedera Mirror Node timeout");
      },
    },
  });

  assert.equal(resErr.proof.verified, false);
  assert.equal(resErr.proof.stageStatus, "reconciliation_required");
  assert.equal(resErr.nextStatus, "reconciliation_required");
  assert.match(resErr.proof.reason, /manual intervention/i);

  const opRow = (await sql("select status, tx_reference, reconciliation_evidence from execution_plan_operations where id = $1", [op.id])).rows[0];
  assert.equal(opRow.status, "reconciliation_required");
  assert.equal(opRow.tx_reference, txId);
  assert.equal(opRow.reconciliation_evidence.manualInterventionRequired, true);

  // Capital stays locked in_flight (NEVER released!)
  const allocRow = (await sql("select state from capital_allocations where id = $1", [allocId])).rows[0];
  assert.equal(allocRow.state, "in_flight");

  // Plan enters recovering, NOT failed or completed
  const planRow = (await sql("select status from execution_plans where id = $1", [planId])).rows[0];
  assert.equal(planRow.status, "recovering");

  // EVM null receipt also stays reconciliation_required with txReference preserved
  const evmTxHash = "0x" + "ab".repeat(32);
  const evmOp = await insertPlanOp({
    workspaceId: ws.id,
    planId,
    executionId: execId,
    operationKey: "evm-null-receipt",
    sequenceOrder: 1,
    kind: "allowance-approval",
    network: "unichain-sepolia",
    protocol: "erc20-approve",
    inputAssetId: SEPOLIA_WETH,
    inputAmount: "50000000000000000",
    status: "submitting",
    txReference: null,
    expiresAt: atMin(10),
  });
  const evmNullRes = await reconcileOperationOutcome(db, owner, ws.id, {
    operationId: evmOp.id,
    txReference: evmTxHash,
    nowIso: new Date(baseMs).toISOString(),
    adapters: {
      fetchEvmReceipt: async () => ({ receipt: null, currentBlockNumber: 5000n }),
    },
  });
  assert.equal(evmNullRes.nextStatus, "reconciliation_required");
  assert.equal(evmNullRes.proof.stageStatus, "reconciliation_required");
  const evmRow = (await sql("select tx_reference from execution_plan_operations where id = $1", [evmOp.id])).rows[0];
  assert.equal(evmRow.tx_reference, evmTxHash);
});

test("4. Strict 3x idempotent replay produces exactly 1 observation set, 1 audit entry, and single capital finalization", async () => {
  const { ws, authId, execId, planId, wSettlement } = await setupWorkspaceAndPlan("Idempotent 3x Replay", {
    targetAmount: "5000000",
  });

  await sql(
    "insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at) values ($1, $2, 'hedera-testnet', $3, 0, 'mirror_node', $4)",
    [ws.id, wSettlement, TESTNET_USDC, new Date(baseMs - 30_000).toISOString()]
  );

  await sql(
    `insert into assets (network, asset_id, symbol, decimals) values ('unichain-sepolia', $1, 'WETH', 18) on conflict do nothing`,
    [SEPOLIA_WETH]
  );

  const allocId = (
    await sql(
      `insert into capital_allocations (workspace_id, wallet_id, network, asset_id, amount, state, objective_id, execution_id)
       values ($1, $2, 'hedera-testnet', 'HBAR', 120000000, 'in_flight', (select objective_id from execution_plans where id = $3), $4)
       returning id`,
      [ws.id, wSettlement, planId, execId]
    )
  ).rows[0].id;

  const txId = "0.0.1001@1796478500.000000001";
  const op = await insertPlanOp({
    workspaceId: ws.id,
    planId,
    executionId: execId,
    operationKey: "hedera-swap-idem",
    kind: "local-swap",
    network: "hedera-testnet",
    protocol: "saucerswap-v1",
    inputAssetId: "HBAR",
    outputAssetId: TESTNET_USDC,
    inputAmount: "120000000",
    expectedOutputAmount: "5200000",
    minOutputAmount: "5000000",
    walletId: wSettlement,
    authorizationId: authId,
    allocationId: allocId,
    status: "submitted",
    txReference: txId,
    settlementVerification: {
      sender: "0.0.1001",
      recipient: "0.0.1001",
      router: SAUCERSWAP.testnet.router,
      maxTransactionFeeTinybars: "2000000",
    },
  });

  let fetchCalls = 0;
  const adapters = {
    fetchHederaTx: async () => {
      fetchCalls += 1;
      return {
        found: true,
        transactions: [
          {
            transaction_id: "0.0.1001-1796478500-000000001",
            nonce: "0",
            result: "SUCCESS",
            name: "CONTRACTCALL",
            entity_id: SAUCERSWAP.testnet.router,
            consensus_timestamp: String(Math.floor(baseMs / 1000) + 10) + ".123456789",
            charged_tx_fee: "1000000",
            transfers: [
              { account: "0.0.1001", amount: "-101000000" },
              { account: SAUCERSWAP.testnet.router, amount: "100000000" },
              { account: "0.0.98", amount: "1000000" },
            ],
            token_transfers: [{ token_id: TESTNET_USDC, account: "0.0.1001", amount: "5250000" }],
          },
        ],
        contractResult: {
          contract_id: SAUCERSWAP.testnet.router,
          from: evmAddress("0.0.1001"),
          gas_used: "170000",
          result: "SUCCESS",
        },
      };
    },
  };

  const r1 = await reconcileOperationOutcome(db, owner, ws.id, { operationId: op.id, adapters });
  const r2 = await reconcileOperationOutcome(db, owner, ws.id, { operationId: op.id, adapters });
  const r3 = await reconcileOperationOutcome(db, owner, ws.id, { operationId: op.id, adapters });

  assert.equal(r1.idempotentReplay, false);
  assert.equal(r1.nextStatus, "confirmed");
  assert.equal(r1.proof.stageStatus, "settlement_verified");
  assert.equal(r1.objectiveCompleted, true);
  assert.equal(r1.remainingShortfall, "0");

  assert.equal(r2.idempotentReplay, true);
  assert.equal(r3.idempotentReplay, true);
  assert.equal(r2.nextStatus, "confirmed");
  assert.equal(r3.nextStatus, "confirmed");
  assert.equal(fetchCalls, 1, "Terminal confirmed operation must replay without extra Mirror RPC calls");

  const obsRows = (
    await sql(
      "select kind, observed_amount from financial_observations where workspace_id = $1 and detail->>'operationId' = $2 order by kind",
      [ws.id, op.id]
    )
  ).rows;
  assert.deepEqual(
    obsRows.map((r) => r.kind),
    ["delivery_time", "execution_cost", "settlement_outcome"]
  );

  const auditCount = (
    await sql(
      "select count(*)::int as c from audit_records where workspace_id = $1 and payload->>'kind' = 'operation_reconciliation' and payload->>'operationId' = $2",
      [ws.id, op.id]
    )
  ).rows[0].c;
  assert.equal(auditCount, 1);

  const allocRow = (await sql("select state, amount from capital_allocations where id = $1", [allocId])).rows[0];
  assert.equal(allocRow.state, "finalized");
  assert.equal(allocRow.amount, "101000000"); // 100_000_000 spent + 1_000_000 fee
});

test("5. Unrelated balance increase does NOT mark missing/wrong-recipient/intermediate tx settled", async () => {
  const { ws, obj, authId, execId, planId, wSettlement, wOtherHedera, wFunding } = await setupWorkspaceAndPlan(
    "Unrelated Topup Guard",
    { targetAmount: "10000000" }
  );

  // 1) Unrelated balance increase on funding wallet (0.0.2002) while destination (0.0.1001) has 0
  await sql(
    `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at)
     values
       ($1, $2, 'hedera-testnet', $4, 0, 'mirror_node', $5),
       ($1, $3, 'hedera-testnet', $4, 50000000, 'mirror_node', $5)`,
    [ws.id, wSettlement, wOtherHedera, TESTNET_USDC, new Date(baseMs - 10_000).toISOString()]
  );

  const beforeTopupEval = await evaluateObjectiveSettlementStatus(db, owner, ws.id, { objectiveId: obj.id, planId });
  assert.equal(beforeTopupEval.currentConfirmedBalance, "0");
  assert.equal(beforeTopupEval.remainingShortfall, "10000000");
  assert.equal(beforeTopupEval.completed, false);

  // 2) Even after an unrelated balance increase on destination wallet (0.0.1001), missing/wrong/intermediate txs are NOT settled!
  await sql(
    `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at)
     values ($1, $2, 'hedera-testnet', $3, 50000000, 'mirror_node', now())`,
    [ws.id, wSettlement, TESTNET_USDC]
  );

  // Missing-tx operation in submitted state: balance snapshot jump NEVER marks this tx settled!
  const missingTxOp = await insertPlanOp({
    workspaceId: ws.id,
    planId,
    executionId: execId,
    operationKey: "missing-tx-swap",
    kind: "local-swap",
    network: "hedera-testnet",
    protocol: "saucerswap-v1",
    inputAssetId: "HBAR",
    outputAssetId: TESTNET_USDC,
    inputAmount: "100000000",
    minOutputAmount: "5000000",
    walletId: wSettlement,
    authorizationId: authId,
    status: "submitted",
    txReference: null,
  });

  const missingRes = await reconcileOperationOutcome(db, owner, ws.id, { operationId: missingTxOp.id });
  assert.equal(missingRes.proof.verified, false);
  assert.equal(missingRes.nextStatus, "reconciliation_required");
  assert.notEqual(missingRes.proof.stageStatus, "settlement_verified");

  // Tx that delivered output to wrong recipient 0.0.2002 instead of intended 0.0.1001 MUST NOT verify!
  const wrongRecipientOp = await insertPlanOp({
    workspaceId: ws.id,
    planId,
    executionId: execId,
    operationKey: "wrong-recipient-transfer",
    sequenceOrder: 1,
    kind: "settlement-transfer",
    network: "hedera-testnet",
    protocol: "hts-transfer",
    inputAssetId: TESTNET_USDC,
    outputAssetId: TESTNET_USDC,
    inputAmount: "10000000",
    minOutputAmount: "10000000",
    walletId: wOtherHedera,
    authorizationId: authId,
    status: "submitted",
    txReference: "0.0.2002@1796478600.000000001",
    settlementVerification: { sender: "0.0.2002", recipient: "0.0.1001" },
  });

  const wrongRecRes = await reconcileOperationOutcome(db, owner, ws.id, {
    operationId: wrongRecipientOp.id,
    adapters: {
      fetchHederaTx: async () => ({
        found: true,
        transactions: [
          {
            transaction_id: "0.0.2002-1796478600-000000001",
            nonce: "0",
            result: "SUCCESS",
            name: "CRYPTOTRANSFER",
            consensus_timestamp: "1796478602.000000000",
            charged_tx_fee: "100000",
            token_transfers: [
              { token_id: TESTNET_USDC, account: "0.0.2002", amount: "-10000000" },
              { token_id: TESTNET_USDC, account: "0.0.9999", amount: "10000000" },
            ],
          },
        ],
      }),
    },
  });
  assert.equal(wrongRecRes.proof.verified, false);
  assert.equal(wrongRecRes.nextStatus, "reconciliation_required");
  assert.ok(wrongRecRes.proof.checks.some((c) => c.check === "output" && !c.passed));

  // Intermediate Unichain swap does not mark execution acquisition as destination settlement
  const sender = "0x1111111111111111111111111111111111111111";
  const uniOp = await insertPlanOp({
    workspaceId: ws.id,
    planId,
    executionId: execId,
    operationKey: "intermediate-uni",
    sequenceOrder: 2,
    kind: "uniswap-swap",
    network: "unichain-sepolia",
    protocol: "uniswap-v3",
    inputAssetId: SEPOLIA_WETH,
    outputAssetId: SEPOLIA_USDC,
    inputAmount: "50000000000000000",
    minOutputAmount: "10000000",
    walletId: wFunding,
    authorizationId: authId,
    status: "submitted",
    txReference: "0x" + "cd".repeat(32),
    settlementVerification: { sender, recipient: sender, router: SEPOLIA_ROUTER },
  });

  const uniRes = await reconcileOperationOutcome(db, owner, ws.id, {
    operationId: uniOp.id,
    adapters: {
      fetchEvmReceipt: async () => ({
        currentBlockNumber: 7005n,
        receipt: {
          status: "success",
          blockNumber: 7000n,
          from: sender,
          to: SEPOLIA_ROUTER,
          gasUsed: 120_000n,
          effectiveGasPrice: 1_000_000_000n,
          logs: [
            makeEncodedTransferLog(SEPOLIA_WETH, sender, SEPOLIA_ROUTER, "50000000000000000"),
            makeEncodedTransferLog(SEPOLIA_USDC, SEPOLIA_ROUTER, sender, "10000000"),
            makeEncodedSwapLog("0x3333333333333333333333333333333333333333", SEPOLIA_ROUTER, sender, "50000000000000000", "-10000000"),
          ],
        },
      }),
    },
  });
  assert.equal(uniRes.proof.verified, true);
  assert.equal(uniRes.proof.stageStatus, "confirmed_final");

  const evalStatus = await evaluateObjectiveSettlementStatus(db, owner, ws.id, { objectiveId: obj.id, planId });
  assert.equal(evalStatus.confirmedAcquiredByExecutions, "0");
  // Plan must remain non-completed while missingTxOp/wrongRecipientOp are reconciliation_required
  const planRow = (await sql("select status from execution_plans where id = $1", [planId])).rows[0];
  assert.notEqual(planRow.status, "completed");
});

test("6. HCS anchor confirms audit commitment ONLY and NEVER marks objective settled; Bridge & x402 verify independently", async () => {
  const { ws, obj, authId, execId, planId, wSettlement, wFunding } = await setupWorkspaceAndPlan(
    "HCS Bridge x402",
    { targetAmount: "10000000" }
  );

  // Destination has 2 USDC (shortfall = 8 USDC)
  await sql(
    "insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at) values ($1, $2, 'hedera-testnet', $3, 2000000, 'mirror_node', $4)",
    [ws.id, wSettlement, TESTNET_USDC, new Date(baseMs - 20_000).toISOString()]
  );

  // 1) HCS anchor operation
  const hcsOp = await insertPlanOp({
    workspaceId: ws.id,
    planId,
    executionId: execId,
    operationKey: "hcs-anchor-1",
    sequenceOrder: 0,
    kind: "hcs-anchor",
    network: "hedera-testnet",
    protocol: "hedera-hcs",
    inputAssetId: "HBAR",
    inputAmount: "0",
    walletId: wSettlement,
    authorizationId: authId,
    status: "submitted",
    txReference: "0.0.1001@1796478700.000000001",
    settlementVerification: {
      topicId: "0.0.8888",
      sequenceNumber: "42",
      expectedPayloadHash: "c".repeat(64),
    },
  });

  const hcsRes = await reconcileOperationOutcome(db, owner, ws.id, {
    operationId: hcsOp.id,
    adapters: {
      verifyHcsMessage: async () => ({
        verified: true,
        status: "verified",
        topicId: "0.0.8888",
        sequenceNumber: "42",
        consensusTimestamp: "1796478701.000000000",
        payloadHash: "c".repeat(64),
        expectedPayloadHash: "c".repeat(64),
        transactionId: "0.0.1001@1796478700.000000001",
        reason: "HCS Mirror Node message matches audit commitment.",
      }),
    },
  });

  assert.equal(hcsRes.proof.verified, true);
  assert.equal(hcsRes.proof.stageStatus, "confirmed_final");
  assert.equal(hcsRes.nextStatus, "confirmed");
  assert.match(hcsRes.proof.reason, /HCS anchor confirms audit commitment ONLY, never financial objective settlement/);
  assert.equal(hcsRes.objectiveCompleted, false);
  assert.equal(hcsRes.remainingShortfall, "8000000");

  const statusAfterHcs = await evaluateObjectiveSettlementStatus(db, owner, ws.id, { objectiveId: obj.id, planId });
  assert.equal(statusAfterHcs.objectiveType, "target_settlement_balance");
  assert.equal(statusAfterHcs.confirmedAcquiredByExecutions, "0");
  assert.equal(statusAfterHcs.currentConfirmedBalance, "2000000");
  assert.equal(statusAfterHcs.remainingShortfall, "8000000");
  assert.equal(statusAfterHcs.completed, false);

  // 2) x402 evidence-purchase operation
  const x402Op = await insertPlanOp({
    workspaceId: ws.id,
    planId,
    executionId: execId,
    operationKey: "x402-ev-1",
    sequenceOrder: 1,
    kind: "evidence-purchase",
    network: "unichain-sepolia",
    protocol: "x402-v2",
    inputAssetId: SEPOLIA_USDC,
    inputAmount: "200000",
    walletId: wFunding,
    authorizationId: authId,
    status: "submitted",
    txReference: "0x" + "ef".repeat(32),
    settlementVerification: { payTo: "0x4444444444444444444444444444444444444444" },
  });
  const x402Res = await reconcileOperationOutcome(db, owner, ws.id, {
    operationId: x402Op.id,
    adapters: {
      verifyX402Receipt: async () => ({
        verified: true,
        status: "settled",
        txHash: "0x" + "ef".repeat(32),
        payTo: "0x4444444444444444444444444444444444444444",
        amount: "150000",
        asset: SEPOLIA_USDC,
        evidenceId: "ev-1",
        reason: "x402 payment receipt verified.",
      }),
    },
  });
  assert.equal(x402Res.proof.verified, true);
  assert.equal(x402Res.proof.stageStatus, "confirmed_final");
  assert.equal(x402Res.objectiveCompleted, false);

  // 3) Cross-chain OFT send + Bridge destination-verify + final destination settlement transfer
  const guid = "0x" + "99".repeat(32);
  const cctId = (
    await sql(
      `insert into cross_chain_transfers
        (workspace_id, objective_id, execution_id, protocol, source_network, destination_network, source_eid, destination_eid,
         source_token, destination_token, sender_address, recipient_address, amount_in, min_amount_out, native_fee_wei, status)
       values ($1, $2, $3, 'usdt0-oft-v2', 'unichain-sepolia', 'hedera-testnet', 40320, 30316, $4, $5, $6, '0.0.1001', 8000000, 8000000, 100000000000000, 'source_submitted')
       returning id`,
      [ws.id, obj.id, execId, SEPOLIA_USDC, TESTNET_USDC, "0x1111111111111111111111111111111111111111"]
    )
  ).rows[0].id;

  const sender = "0x1111111111111111111111111111111111111111";
  const oftAddr = "0x5555555555555555555555555555555555555555";
  const cctOp = await insertPlanOp({
    workspaceId: ws.id,
    planId,
    executionId: execId,
    operationKey: "oft-send-1",
    sequenceOrder: 2,
    kind: "cross-chain-transfer",
    network: "unichain-sepolia",
    protocol: "usdt0-oft-v2",
    inputAssetId: SEPOLIA_USDC,
    outputAssetId: TESTNET_USDC,
    inputAmount: "8000000",
    minOutputAmount: "8000000",
    walletId: wFunding,
    authorizationId: authId,
    crossChainTransferId: cctId,
    status: "submitted",
    txReference: "0x" + "77".repeat(32),
    settlementVerification: { sender, oft: oftAddr, dstEid: 30316 },
  });

  const cctRes = await reconcileOperationOutcome(db, owner, ws.id, {
    operationId: cctOp.id,
    adapters: {
      fetchEvmReceipt: async () => ({
        currentBlockNumber: 8005n,
        receipt: {
          status: "success",
          blockNumber: 8000n,
          from: sender,
          to: oftAddr,
          gasUsed: 180_000n,
          effectiveGasPrice: 1_000_000_000n,
          logs: [makeEncodedOftSentLog(oftAddr, guid, 30316, sender, "8000000", "8000000")],
        },
      }),
    },
  });
  assert.equal(cctRes.proof.verified, true);
  assert.equal(cctRes.proof.stageStatus, "confirmed_final");
  assert.equal(cctRes.objectiveCompleted, false);

  const cctAfterSrc = (await sql("select lz_guid, status from cross_chain_transfers where id = $1", [cctId])).rows[0];
  assert.equal(cctAfterSrc.lz_guid, guid);
  assert.equal(cctAfterSrc.status, "source_confirmed");

  // Bridge destination-verify delivering exact target settlement USDC to 0.0.1001 completes the objective!
  const destOp = await insertPlanOp({
    workspaceId: ws.id,
    planId,
    executionId: execId,
    operationKey: "bridge-dest-1",
    sequenceOrder: 3,
    kind: "destination-verify",
    network: "hedera-testnet",
    protocol: "usdt0-oft-v2",
    inputAssetId: TESTNET_USDC,
    outputAssetId: TESTNET_USDC,
    inputAmount: "8000000",
    minOutputAmount: "8000000",
    walletId: wSettlement,
    authorizationId: authId,
    crossChainTransferId: cctId,
    status: "submitted",
    settlementVerification: { recipient: "0.0.1001", tokenId: TESTNET_USDC, guid },
  });

  const destRes = await reconcileOperationOutcome(db, owner, ws.id, {
    operationId: destOp.id,
    adapters: {
      fetchBridgeDelivery: async ({ guid: qGuid }) => {
        assert.equal(qGuid, guid);
        return {
          found: true,
          arrived: true,
          guid,
          destinationTxId: "0.0.10282786@1796478800.000000001",
          consensusTimestamp: String(Math.floor(baseMs / 1000) + 20) + ".000000000",
          recipient: "0.0.1001",
          tokenId: TESTNET_USDC,
          deliveredAmount: "8000000",
        };
      },
    },
  });

  assert.equal(destRes.proof.verified, true);
  assert.equal(destRes.proof.stageStatus, "settlement_verified");
  assert.equal(destRes.objectiveCompleted, true);
  assert.equal(destRes.remainingShortfall, "0");

  const finalStatus = await evaluateObjectiveSettlementStatus(db, owner, ws.id, { objectiveId: obj.id, planId });
  assert.equal(finalStatus.currentConfirmedBalance, "10000000");
  assert.equal(finalStatus.confirmedAcquiredByExecutions, "8000000");
  assert.equal(finalStatus.remainingShortfall, "0");
  assert.equal(finalStatus.completed, true);
});

test("7. Authorization, RLS isolation, and confirmed EVM revert release behavior", async () => {
  const { ws, obj, authId, execId, planId, wFunding } = await setupWorkspaceAndPlan("Auth And Revert");
  const sender = "0x1111111111111111111111111111111111111111";

  await sql(
    `insert into assets (network, asset_id, symbol, decimals) values ('unichain-sepolia', $1, 'WETH', 18) on conflict do nothing`,
    [SEPOLIA_WETH]
  );

  const allocId = (
    await sql(
      `insert into capital_allocations (workspace_id, wallet_id, network, asset_id, amount, state, objective_id, execution_id)
       values ($1, $2, 'unichain-sepolia', $3, 10000000, 'in_flight', $4, $5) returning id`,
      [ws.id, wFunding, SEPOLIA_USDC, obj.id, execId]
    )
  ).rows[0].id;

  const op = await insertPlanOp({
    workspaceId: ws.id,
    planId,
    executionId: execId,
    operationKey: "revert-approve-1",
    kind: "allowance-approval",
    network: "unichain-sepolia",
    protocol: "erc20-approve",
    inputAssetId: SEPOLIA_USDC,
    inputAmount: "10000000",
    walletId: wFunding,
    authorizationId: authId,
    allocationId: allocId,
    status: "submitted",
    txReference: "0x" + "55".repeat(32),
    settlementVerification: { sender, spender: SEPOLIA_ROUTER },
  });

  // Viewer and intruder cannot mutate reconciliation
  await assert.rejects(
    () => reconcileOperationOutcome(db, viewer, ws.id, { operationId: op.id }),
    (err) => err.code === "forbidden"
  );
  await assert.rejects(
    () => reconcileOperationOutcome(db, intruder, ws.id, { operationId: op.id }),
    (err) => err.code === "forbidden"
  );

  // Viewer CAN read objective settlement status
  const viewerEval = await evaluateObjectiveSettlementStatus(db, viewer, ws.id, { objectiveId: obj.id, planId });
  assert.equal(viewerEval.objectiveType, "target_settlement_balance");

  // Confirmed EVM revert at depth >= 2 moves op to failed and releases capital_allocations
  const revRes = await reconcileOperationOutcome(db, owner, ws.id, {
    operationId: op.id,
    minEvmConfirmations: 2,
    adapters: {
      fetchEvmReceipt: async () => ({
        currentBlockNumber: 9002n,
        receipt: {
          status: "reverted",
          blockNumber: 9000n,
          from: sender,
          to: SEPOLIA_USDC,
          gasUsed: 40_000n,
          effectiveGasPrice: 1_000_000_000n,
          logs: [],
        },
      }),
    },
  });
  assert.equal(revRes.proof.verified, false);
  assert.equal(revRes.proof.stageStatus, "failed");
  assert.equal(revRes.nextStatus, "failed");

  const allocAfterRevert = (await sql("select state from capital_allocations where id = $1", [allocId])).rows[0];
  assert.equal(allocAfterRevert.state, "released");

  // Confirmed allowance-approval at depth >= 2 with Approval log confirms as confirmed_final
  const approveOp = await insertPlanOp({
    workspaceId: ws.id,
    planId,
    executionId: execId,
    operationKey: "confirm-approve-1",
    sequenceOrder: 1,
    kind: "allowance-approval",
    network: "unichain-sepolia",
    protocol: "erc20-approve",
    inputAssetId: SEPOLIA_USDC,
    inputAmount: "10000000",
    walletId: wFunding,
    authorizationId: authId,
    status: "submitted",
    txReference: "0x" + "66".repeat(32),
    settlementVerification: { sender, spender: SEPOLIA_ROUTER },
  });
  const approveRes = await reconcileOperationOutcome(db, owner, ws.id, {
    operationId: approveOp.id,
    minEvmConfirmations: 2,
    adapters: {
      fetchEvmReceipt: async () => ({
        currentBlockNumber: 9012n,
        receipt: {
          status: "success",
          blockNumber: 9010n,
          from: sender,
          to: SEPOLIA_USDC,
          gasUsed: 46_000n,
          effectiveGasPrice: 1_000_000_000n,
          logs: [makeEncodedApprovalLog(SEPOLIA_USDC, sender, SEPOLIA_ROUTER, "10000000")],
        },
      }),
    },
  });
  assert.equal(approveRes.proof.verified, true);
  assert.equal(approveRes.proof.stageStatus, "confirmed_final");
  assert.equal(approveRes.nextStatus, "confirmed");
  assert.equal(approveRes.objectiveCompleted, false);
});
