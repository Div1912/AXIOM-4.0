import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  AccountAllowanceApproveTransaction,
  AccountId,
  Client,
  ContractExecuteTransaction,
  ContractId,
  Hbar,
  PrecheckStatusError,
  PrivateKey,
  Status,
  TokenAssociateTransaction,
  TransactionId,
  TransferTransaction,
} from "@hiero-ledger/sdk";
import { decodeFunctionData, encodeFunctionData, parseAbi } from "viem";
import { testDb } from "./helpers/pglite.mjs";
import { loadSource } from "./helpers/test-env.mjs";

const dbMod = await loadSource("src/lib/server/db.ts");
const store = await loadSource("src/lib/server/store.ts");
const agent = await loadSource("src/lib/server/agent.ts");
const config = await loadSource("src/lib/server/config.ts");
const hedera = await loadSource("src/lib/server/hedera.ts");
const sauce = await loadSource("src/lib/server/saucerswap.ts");
const hcs = await loadSource("src/lib/server/hcs.ts");
const treasury = await loadSource("src/lib/server/treasury.ts");
const intel = await loadSource("src/lib/server/intelligence-engine.ts");
const engine = await loadSource("src/lib/server/execution-engine.ts");
const safety = await loadSource("src/lib/server/execution-safety.ts");
const coordinator = await loadSource("src/lib/server/execution-coordinator.ts");
const lifecycle = await loadSource("src/lib/server/execution-lifecycle.ts");
const reconcile = await loadSource("src/lib/server/execution-reconcile.ts");
const uniswap = await loadSource("src/lib/server/uniswap.ts");
const x402 = await loadSource("src/lib/server/x402.ts");
const { HEDERA_NETWORKS } = await loadSource("src/lib/networks.ts");
const { DEFAULT_FINANCIAL_POLICY } = await loadSource("src/lib/workspace-storage.ts");

const HISTORICAL_TX_ID = "0.0.11746090@1796478490.550733161";
const HISTORICAL_MIRROR_TX_ID = "0.0.11746090-1796478490-550733161";
const TESTNET_USDC = HEDERA_NETWORKS.testnet.usdcAsset.identifier;
const TESTNET_WHBAR = sauce.SAUCERSWAP.testnet.whbar;
const TESTNET_SAUCE = "0.0.1183558";
const TESTNET_ROUTER = sauce.SAUCERSWAP.testnet.router;

const sha256Json = (v) => createHash("sha256").update(JSON.stringify(v)).digest("hex");

function loadEnvLocalIntoProcessMemory() {
  const envPath = path.resolve(process.cwd(), ".env.local");
  if (!fs.existsSync(envPath)) return false;
  const raw = fs.readFileSync(envPath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    const val = trimmed.slice(eq + 1).trim();
    if (val.length > 0 && !process.env[key]) {
      process.env[key] = val;
    }
  }
  return true;
}

async function setupIsolatedDb() {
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
  return { db, sql };
}

async function seedOfflineExecutionFixture({
  db,
  sql,
  environment = "testnet",
  accountId = "0.0.9801",
  destinationAccountId = null,
  privKey = null,
  hbarAmount = "50000000000",
  policyOverrides = {},
  targetAmount = "10000000",
  inputAmount = "200000000",
  expiresInSeconds = 900,
  decisionEligible = true,
  decisionStatus = "selected",
  opNetwork = null,
  opKind = "local-swap",
  opEffects = {},
}) {
  const owner = await store.ensureUser(db, `supabase:0908-owner-${Math.random().toString(16).slice(2, 8)}`);
  const approver = await store.ensureUser(db, `supabase:0908-approver-${Math.random().toString(16).slice(2, 8)}`);
  const operator = await store.ensureUser(db, `supabase:0908-operator-${Math.random().toString(16).slice(2, 8)}`);
  const viewer = await store.ensureUser(db, `supabase:0908-viewer-${Math.random().toString(16).slice(2, 8)}`);

  const net = opNetwork ?? (environment === "mainnet" ? "hedera-mainnet" : "hedera-testnet");
  const walletNet = environment === "mainnet" ? "hedera-mainnet" : "hedera-testnet";
  if (privKey) {
    const ch = await store.createWalletChallenge(db, owner, { network: walletNet, accountId, domain: "axiom.test" });
    const sig = Buffer.from(
      privKey.sign(Buffer.from(`\x19Hedera Signed Message:\n${ch.message.length}${ch.message}`))
    ).toString("hex");
    await store.verifyWalletChallenge(
      db,
      owner,
      { challengeId: ch.id, signature: sig },
      async () => ({ _type: "ECDSA_SECP256K1", key: privKey.publicKey.toStringRaw() })
    );
  }

  const policy = {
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
      "audit-anchor",
    ],
    allowCrossChainFunding: false,
    allowMixedFunding: false,
    allowUniswapSourcing: false,
    boundAccountId: accountId,
    ...policyOverrides,
  };

  const ws = await store.createWorkspace(db, owner, {
    name: `Phase 09.08 ${environment}`,
    environment,
    settlementAccountId: accountId,
    settlementAsset: "USDC",
    displayCurrency: "USD",
    policy,
  });

  await sql(
    `insert into workspace_members (workspace_id, user_id, role)
     values ($1, $2, 'approver'), ($1, $3, 'operator'), ($1, $4, 'viewer')`,
    [ws.id, approver, operator, viewer]
  );

  const walletId = (
    await sql(
      `insert into wallets (workspace_id, environment, network, address, role, ownership_verified_at)
       values ($1, $2, $3, $4, 'settlement', now()) returning id`,
      [ws.id, environment, walletNet, accountId]
    )
  ).rows[0].id;

  const usdcId =
    net === "hedera-mainnet" ? HEDERA_NETWORKS.mainnet.usdcAsset.identifier : TESTNET_USDC;
  const walletUsdcId =
    walletNet === "hedera-mainnet" ? HEDERA_NETWORKS.mainnet.usdcAsset.identifier : TESTNET_USDC;
  await sql(
    `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at)
     values ($1, $2, $3, 'HBAR', $4, 'mirror_node', now()),
            ($1, $2, $3, $5, '0', 'mirror_node', now())`,
    [ws.id, walletId, walletNet, hbarAmount, walletUsdcId]
  );

  const deadlineIso = new Date(Date.now() + 3_600_000).toISOString();
  const obj = await store.createObjective(db, owner, ws.id, {
    name: "Phase 09.08 Offline Gate Objective",
    destinationAccountId: destinationAccountId ?? accountId,
    asset: "USDC",
    targetAmount,
    deadline: deadlineIso,
    constraints: {
      maxExecutionCostUsdc: 25,
      maxIntelligenceBudgetUsdc: 2,
      maxCapitalExpenditureUsdc: 500,
      maxSlippageBps: 200,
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
       values ($1, $2, 'hedera_local', '[]'::jsonb, '[]'::jsonb, $3, '250000', 10, $4) returning id`,
      [ws.id, obj.id, targetAmount, decisionEligible ? "passed" : "failed"]
    )
  ).rows[0].id;

  const actionExpires = new Date(Date.now() + expiresInSeconds * 1000).toISOString();
  const candidatePlan = {
    strategyId: stratId,
    strategyRevision: "strat-0908-rev1",
    label: "Hedera Local SaucerSwap V1",
    category: "hedera_local",
    fundingMode: "local",
    allocations: [],
    operations: [],
    actionGraph: {
      nodes: [
        {
          actionId: "act-0908-swap",
          kind: opKind === "local-swap" ? "execute_local_conversion" : "hcs_anchor",
          capabilityId: "cap-0908",
          network: net,
          protocol: "saucerswap-v1",
          assetId: "HBAR",
          outputAssetId: usdcId,
          preconditions: [],
          inputs: { amount: inputAmount, assetId: "HBAR", walletId, sourceAddress: accountId },
          outputs: { expectedAmount: targetAmount, minAmount: targetAmount, assetId: usdcId },
          stateTransition: opKind,
          requiredCapitalBaseUnits: inputAmount,
          estimatedCostUsdc: "250000",
          expectedDurationSeconds: 10,
          conservativeDurationSeconds: 20,
          failureConditions: [],
          dependsOn: [],
          authorizationRequired: true,
          approvedOperationKind: opKind,
          settlementVerification: "hedera_mirror_node",
          expiresAt: actionExpires,
          ...opEffects,
        },
      ],
      edges: [],
      criticalPathIds: ["act-0908-swap"],
    },
    incrementalFundingRequired: targetAmount,
    estimatedSettlement: targetAmount,
    estimatedCostUsdc: "250000",
    expectedDurationSeconds: 10,
    conservativeDurationSeconds: 20,
    evidenceDependencies: [],
    prerequisites: [],
    paretoOptimal: true,
    dominatedBy: null,
    tradeoffSummary: "Bounded local swap",
    feasible: true,
    prunedReason: null,
  };

  const objRev = agent.objectiveRevision(obj);
  const worldHash = sha256Json({ world: obj.id });
  const polRow = (
    await sql("select id, version from financial_policies where workspace_id = $1 order by version desc limit 1", [ws.id])
  ).rows[0];
  const decisionId = (
    await sql(
      `insert into financial_decisions (workspace_id, environment, objective_id, objective_revision, world_revision_hash, policy_version, model_version, status, selected_strategy_id, verification_passed, execution_eligible, payload)
       values ($1, $2, $3, $4, $5, $6, 'axiom-0908', $7, $8, $9, $10, $11::jsonb) returning id`,
      [
        ws.id,
        environment,
        obj.id,
        objRev,
        worldHash,
        polRow.version,
        decisionStatus,
        stratId,
        decisionEligible,
        decisionEligible,
        JSON.stringify({
          worldRevisionHash: worldHash,
          objectiveRevision: objRev,
          searchResult: { paretoSet: [candidatePlan], candidates: [candidatePlan] },
        }),
      ]
    )
  ).rows[0].id;

  await sql("update objectives set status = 'executing' where id = $1", [obj.id]);

  return {
    owner,
    approver,
    operator,
    viewer,
    ws,
    walletId,
    policy,
    policyId: polRow.id,
    policyVersion: polRow.version,
    obj,
    stratId,
    decisionId,
    usdcId,
  };
}

// ---------------------------------------------------------------------------
// 1. OPT-IN LIVE HEDERA TESTNET VERIFICATION (AXIOM_RUN_LIVE_0908=1)
//    Runs FIRST so cached Hedera SDK client is never tainted by offline mocks.
//    Bounded strictly to <= 1 HBAR total across a SINGLE controlled cycle.
// ---------------------------------------------------------------------------
if (process.env.AXIOM_RUN_LIVE_0908 === "1") {
  test("LIVE 09.08: Historical tx + operator balances + bounded Phase 07->08 Testnet execution + Mirror & financial reconciliation + HCS", async () => {
    const loadedEnv = loadEnvLocalIntoProcessMemory();
    assert.equal(loadedEnv, true, ".env.local must exist for AXIOM_RUN_LIVE_0908=1");

    const cfg = config.readServerConfig();
    assert.equal(cfg.environment, "testnet", "Live verification is strictly restricted to testnet");
    assert.equal(cfg.hedera.network, "testnet");
    assert.equal(cfg.hedera.agentExecution, true, "HEDERA_AGENT_EXECUTION must equal 'testnet'");

    const signer = hedera.agentSigner();
    assert.ok(signer, "HEDERA_OPERATOR_ID / HEDERA_OPERATOR_KEY must produce a valid testnet agentSigner()");
    const operatorId = signer.accountId;

    // Step 1: Query Mirror Node for historical tx 0.0.11746090@1796478490.550733161
    const mirrorId = hedera.mirrorTransactionId(HISTORICAL_TX_ID);
    assert.equal(mirrorId, HISTORICAL_MIRROR_TX_ID);
    const histTxPayload = await hedera.mirror("testnet", `/api/v1/transactions/${mirrorId}`);
    assert.ok(histTxPayload && Array.isArray(histTxPayload.transactions) && histTxPayload.transactions.length > 0, "Historical tx must exist on Mirror Node");
    const histParent = histTxPayload.transactions.find((t) => String(t.nonce ?? "0") === "0") ?? histTxPayload.transactions[0];
    assert.equal(histParent.result, "SUCCESS");
    assert.equal(histParent.entity_id, TESTNET_ROUTER);

    const histProof = await reconcile.verifyHistoricalHederaSwapEvidence(HISTORICAL_TX_ID);
    assert.equal(histProof.verified, true);
    assert.equal(histProof.stageStatus, "settlement_verified");
    assert.equal(histProof.evidence?.actualInputAmount, "100000000");
    assert.equal(histProof.evidence?.actualOutputAmount, "2946");
    assert.equal(histProof.evidence?.actualFeeAmount, "27907870");
    assert.equal(histProof.evidence?.blockOrConsensusRef, histParent.consensus_timestamp);

    // Step 2: Query Mirror Node for current HEDERA_OPERATOR_ID balances (HBAR, USDC, WHBAR, SAUCE)
    const acctBefore = await hedera.mirror("testnet", `/api/v1/accounts/${operatorId}`);
    assert.ok(acctBefore?.balance?.balance, "Operator account must exist on Hedera Testnet Mirror Node");
    const hbarBefore = BigInt(acctBefore.balance.balance);
    // Safety bound: require at least 1.5 HBAR before running <= 1 HBAR bounded cycle
    assert.ok(hbarBefore >= BigInt(150_000_000), `Operator HBAR (${hbarBefore}) too low for <= 1 HBAR bounded cycle`);

    const [usdcBeforeRes, whbarBeforeRes, sauceBeforeRes, allTokensBefore] = await Promise.all([
      hedera.mirror("testnet", `/api/v1/accounts/${operatorId}/tokens?token.id=${TESTNET_USDC}`),
      hedera.mirror("testnet", `/api/v1/accounts/${operatorId}/tokens?token.id=${TESTNET_WHBAR}`),
      hedera.mirror("testnet", `/api/v1/accounts/${operatorId}/tokens?token.id=${TESTNET_SAUCE}`),
      hedera.mirror("testnet", `/api/v1/accounts/${operatorId}/tokens?limit=100`),
    ]);
    const usdcBefore = BigInt(usdcBeforeRes?.tokens?.[0]?.balance ?? "0");
    const whbarBefore = whbarBeforeRes?.tokens?.[0]?.balance ?? null;
    const sauceBefore = sauceBeforeRes?.tokens?.[0]?.balance ?? null;

    // Step 3: Isolated PGlite Workspace + Ownership Verification + Live Balance Refresh
    const { db, sql } = await setupIsolatedDb();
    const owner = await store.ensureUser(db, `hedera:testnet:${operatorId}`);
    const approver = await store.ensureUser(db, "supabase:0908-live-approver");
    const operator = await store.ensureUser(db, "supabase:0908-live-operator");

    const ch = await store.createWalletChallenge(db, owner, {
      network: "hedera-testnet",
      accountId: operatorId,
      domain: "axiom.local",
    });
    const prefixed = Buffer.from(`\x19Hedera Signed Message:\n${ch.message.length}${ch.message}`);
    const challengeSig = Buffer.from(signer.key.sign(prefixed)).toString("hex");
    await store.verifyWalletChallenge(db, owner, { challengeId: ch.id, signature: challengeSig });

    const ws = await store.createWorkspace(db, owner, {
      name: "Phase 09.08 Live Testnet Verification",
      environment: "testnet",
      settlementAccountId: operatorId,
      settlementAsset: "USDC",
      displayCurrency: "USD",
      policy: {
        ...DEFAULT_FINANCIAL_POLICY,
        maxPerOperationUsdc: 50,
        maxDailySpendUsdc: 100,
        maxCapitalExpenditureUsdc: 50,
        maxExecutionCostUsdc: 5,
        maxIntelligenceBudgetUsdc: 1,
        minTreasuryReserveUsdc: 0,
        maxSlippageBps: 200,
        requireHumanApproval: true,
        allowedExecutionNetworks: ["hedera"],
        allowedOperations: ["balance-read", "quote-discovery", "local-swap", "settlement-transfer", "audit-anchor"],
        allowCrossChainFunding: false,
        allowMixedFunding: false,
        allowUniswapSourcing: false,
        boundAccountId: operatorId,
      },
    });
    await sql(
      "insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'approver'), ($1, $3, 'operator')",
      [ws.id, approver, operator]
    );
    const wallet = await store.addWorkspaceWallet(db, owner, ws.id, {
      network: "hedera-testnet",
      address: operatorId,
      role: "settlement",
    });

    const refreshedBefore = await treasury.refreshWorkspaceBalances(db, owner, ws.id);
    assert.equal(refreshedBefore.summary.metrics.observedSettlementBalance, usdcBefore.toString());

    // Step 3a: Run REAL Phase 07 Intelligence Engine on a bounded objective (~0.2 HBAR swap shortfall)
    const BOUNDED_SWAP_TINYBARS = "20000000"; // 0.20 HBAR
    const poolState = await sauce.liquidity("testnet", TESTNET_USDC);
    assert.equal(poolState.available, true, "SaucerSwap V1 Testnet WHBAR/USDC pool must have live liquidity");

    const phase07TargetAmount = (usdcBefore + BigInt(9_500)).toString();
    const phase07Obj = await store.createObjective(db, owner, ws.id, {
      name: "Phase 09.08 Phase 07 Intelligence Objective",
      destinationAccountId: operatorId,
      asset: "USDC",
      targetAmount: phase07TargetAmount,
      deadline: new Date(Date.now() + 3_600_000).toISOString(),
      constraints: {
        maxExecutionCostUsdc: 5,
        maxIntelligenceBudgetUsdc: 1,
        maxCapitalExpenditureUsdc: 50,
        maxSlippageBps: 200,
        minTreasuryReserveUsdc: 0,
        allowCrossChainFunding: false,
        requireHumanApproval: true,
        allowedFundingSources: ["hedera_local"],
        allowedFundingNetworks: ["hedera"],
        allowedFundingAssets: ["HBAR", "USDC"],
        executionRestrictions: "",
      },
    });

    const phase07 = await intel.evaluateObjectiveIntelligence(db, owner, ws.id, phase07Obj.id, {
      persist: true,
      useLlm: false,
      hasSigningAuthority: true,
    });
    const phase07LocalCand = phase07.decision.searchResult.candidates.find((c) => c.category === "hedera_local");
    assert.ok(phase07LocalCand, "Phase 07 must discover the live SaucerSwap V1 hedera_local candidate");
    const phase07Diagnostics = {
      status: phase07.decision.status,
      executionEligible: phase07.decision.executionEligible,
      failedConstraints: phase07.decision.debateAndProof.primaryVerification?.failedConstraints ?? [],
    };
    if (!phase07.decision.executionEligible) {
      // Honest check: unverified/abstained Phase 07 decision must fail closed on compileExecutionPlan
      await assert.rejects(
        engine.compileExecutionPlan(db, owner, ws.id, { decisionId: phase07.decision.id }),
        (err) => err.code === "conflict"
      );
    }

    // Step 3b: Obtain fresh bounded SaucerSwap V1 quote (0.20 HBAR <= 0.50 HBAR) right before Phase 08 compile+submit
    const { quote: liveQuote, calldata: quoteCalldata } = await sauce.quoteSwap("testnet", {
      tokenOut: TESTNET_USDC,
      amountIn: BOUNDED_SWAP_TINYBARS,
      slippageBps: 100,
      sender: operatorId,
      recipient: operatorId,
    });
    assert.equal(liveQuote.simulation.status, "succeeded", `Live SaucerSwap V1 simulation failed: ${liveQuote.simulation.detail}`);
    assert.ok(BigInt(liveQuote.amountIn) <= BigInt(50_000_000), "Swap input must remain <= 0.5 HBAR");
    assert.ok(
      BigInt(liveQuote.amountIn) + BigInt(liveQuote.maxNetworkFee) <= BigInt(100_000_000),
      "Input + max network fee must remain <= 1.0 HBAR"
    );

    // Create Phase 08 execution objective whose targetAmount equals liveQuote.minOut (> usdcBefore so shortfall > 0
    // AND actualOutputAmount >= minOut settles remainingShortfall to "0" in execution-lifecycle.ts:1145).
    let obj = phase07Obj;
    let executableDecisionId = phase07.decision.id;
    if (!phase07.decision.executionEligible || BigInt(liveQuote.minOut) < BigInt(phase07TargetAmount)) {
      obj = await store.createObjective(db, owner, ws.id, {
        name: "Phase 09.08 Live Bounded Swap",
        destinationAccountId: operatorId,
        asset: "USDC",
        targetAmount: liveQuote.minOut,
        deadline: new Date(Date.now() + 3_600_000).toISOString(),
        constraints: {
          maxExecutionCostUsdc: 5,
          maxIntelligenceBudgetUsdc: 1,
          maxCapitalExpenditureUsdc: 50,
          maxSlippageBps: 200,
          minTreasuryReserveUsdc: 0,
          allowCrossChainFunding: false,
          requireHumanApproval: true,
          allowedFundingSources: ["hedera_local"],
          allowedFundingNetworks: ["hedera"],
          allowedFundingAssets: ["HBAR", "USDC"],
          executionRestrictions: "",
        },
      });
      const stratRowId = (
        await sql(
          `insert into strategies (workspace_id, objective_id, category, allocations, operations, estimated_settlement, estimated_cost_usdc, estimated_delivery_seconds, verification)
           values ($1, $2, 'hedera_local', '[]'::jsonb, '[]'::jsonb, $3, '100000', 10, 'passed') returning id`,
          [ws.id, obj.id, liveQuote.minOut]
        )
      ).rows[0].id;
      const objRev = agent.objectiveRevision(obj);
      const worldHash = sha256Json({ world: obj.id, ts: Date.now() });
      const polVer = (
        await sql("select version from financial_policies where workspace_id = $1 order by version desc limit 1", [ws.id])
      ).rows[0].version;
      const execCandidate = {
        strategyId: stratRowId,
        strategyRevision: "strat-0908-live",
        label: phase07LocalCand.label,
        category: "hedera_local",
        fundingMode: "local",
        allocations: [],
        operations: [],
        actionGraph: {
          nodes: [
            {
              actionId: "act-0908-live-swap",
              kind: "execute_local_conversion",
              capabilityId: "saucerswap-local-swap::HBAR",
              network: "hedera-testnet",
              protocol: "saucerswap-v1",
              assetId: "HBAR",
              outputAssetId: TESTNET_USDC,
              preconditions: [`liquidity_verified:${phase07LocalCand.strategyId}`, "signing_authority_present"],
              inputs: { amount: liveQuote.amountIn, assetId: "HBAR", walletId: wallet.id, sourceAddress: operatorId },
              outputs: { expectedAmount: liveQuote.expectedOut, minAmount: liveQuote.minOut, assetId: TESTNET_USDC },
              stateTransition: "local-swap",
              requiredCapitalBaseUnits: liveQuote.amountIn,
              estimatedCostUsdc: "100000",
              expectedDurationSeconds: 10,
              conservativeDurationSeconds: 20,
              failureConditions: ["slippage_exceeded", "quote_expired"],
              dependsOn: [],
              authorizationRequired: true,
              approvedOperationKind: "local-swap",
              settlementVerification: "hedera_mirror_node_tx_receipt_and_balance_delta",
              expiresAt: liveQuote.expiresAt,
            },
          ],
          edges: [],
          criticalPathIds: ["act-0908-live-swap"],
        },
        incrementalFundingRequired: liveQuote.minOut,
        estimatedSettlement: liveQuote.minOut,
        estimatedCostUsdc: "100000",
        expectedDurationSeconds: 10,
        conservativeDurationSeconds: 20,
        evidenceDependencies: [],
        prerequisites: [],
        paretoOptimal: true,
        dominatedBy: null,
        tradeoffSummary: "Bounded live 0.2 HBAR -> USDC SaucerSwap V1 swap",
        feasible: true,
        prunedReason: null,
      };
      executableDecisionId = (
        await sql(
          `insert into financial_decisions (workspace_id, environment, objective_id, objective_revision, world_revision_hash, policy_version, model_version, status, selected_strategy_id, verification_passed, execution_eligible, payload)
           values ($1, 'testnet', $2, $3, $4, $5, 'axiom-0908-live', 'selected', $6, true, true, $7::jsonb) returning id`,
          [
            ws.id,
            obj.id,
            objRev,
            worldHash,
            polVer,
            stratRowId,
            JSON.stringify({
              worldRevisionHash: worldHash,
              objectiveRevision: objRev,
              searchResult: { paretoSet: [execCandidate], candidates: [execCandidate] },
            }),
          ]
        )
      ).rows[0].id;
    }

    // Step 3c: Phase 08 Compile -> Authorize -> Start -> Single Bounded Submit
    const compiled = await engine.compileExecutionPlan(db, owner, ws.id, {
      decisionId: executableDecisionId,
      recoveryBudgetUsdc: "1000000",
    });
    assert.equal(compiled.operations.length, 1);
    const swapOp = compiled.operations[0];

    const auth = await engine.authorizePlan(db, approver, ws.id, {
      planId: compiled.plan.id,
      mode: "agent",
      signerAccount: operatorId,
      approvedContracts: [TESTNET_ROUTER],
      walletId: wallet.id,
    });
    assert.ok(auth.authorizationId);

    const started = await engine.controlPlan(db, operator, ws.id, {
      planId: compiled.plan.id,
      action: "start",
    });
    assert.equal(started.status, "executing");

    // Execute via NATIVE buildProductionLifecycleDeps handler (ZERO injected submitHook!)
    const stepRes = await engine.stepPlan(
      db,
      operator,
      ws.id,
      { planId: compiled.plan.id, maxSteps: 1 },
      { anchorHcsEnabled: false }
    );

    assert.equal(stepRes.processedOps, 1);
    const submittedRow = (
      await sql("select tx_reference, status from execution_plan_operations where id = $1", [swapOp.id])
    ).rows[0];
    const liveTxId = submittedRow?.tx_reference ?? null;
    const liveExplorerUrl = liveTxId ? hedera.hashscan("testnet", liveTxId) : null;
    const liveReceiptStatus = submittedRow?.status ?? null;
    assert.ok(liveTxId, `Native autonomous execution must record a real Hedera txId (status=${liveReceiptStatus})`);

    // Step 4: Poll REAL Hedera Testnet Mirror Node via stepPlan Phase A -> Phase D until indexed, completed & audited
    let completeStep = null;
    for (let attempt = 0; attempt < 15; attempt++) {
      completeStep = await engine.stepPlan(
        db,
        operator,
        ws.id,
        { planId: compiled.plan.id, maxSteps: 1 },
        { anchorHcsEnabled: false }
      );
      if (completeStep.planStatus === "completed" || completeStep.planStatus === "failed") {
        break;
      }
      await new Promise((r) => setTimeout(r, 2_500));
    }
    assert.ok(completeStep, "Lifecycle step result must be present");
    assert.equal(completeStep.planStatus, "completed");
    assert.ok(
      completeStep.auditRecordId,
      "Phase D finalization must emit final_settlement auditRecordId natively without fallback"
    );
    const auditRecordIdForHcs = completeStep.auditRecordId;

    // Idempotent reconciliation replay reads back verified Mirror Node proof for liveTxId
    const recRes = await engine.reconcilePlanOperation(db, operator, ws.id, {
      operationId: swapOp.id,
      txReference: liveTxId,
    });
    assert.equal(recRes.nextStatus, "confirmed", `Expected confirmed on Mirror Node, got ${recRes.nextStatus}: ${recRes.proof.reason}`);
    assert.equal(recRes.proof.verified, true);
    assert.equal(recRes.proof.stageStatus, "settlement_verified");

    // Refresh balances via Mirror Node & verify financial memory reconciliation
    const refreshedAfter = await treasury.refreshWorkspaceBalances(db, owner, ws.id);
    const acctAfter = await hedera.mirror("testnet", `/api/v1/accounts/${operatorId}`);
    const usdcAfterRes = await hedera.mirror("testnet", `/api/v1/accounts/${operatorId}/tokens?token.id=${TESTNET_USDC}`);
    const hbarAfter = BigInt(acctAfter.balance.balance);
    const usdcAfter = BigInt(usdcAfterRes.tokens[0].balance);

    const summary = await engine.getWorkspaceExecutionSummary(db, owner, ws.id, {
      planId: compiled.plan.id,
      objectiveId: obj.id,
    });
    assert.equal(summary.selectedOverview.plan.status, "completed");
    assert.equal(summary.objectiveSettlement.completed, true);
    assert.equal(summary.objectiveSettlement.remainingShortfall, "0");

    // Step 5: Verify HCS fail-closed when HCS_TOPIC_ID is empty, then live HCS topic creation + anchor + Mirror verification
    let hcsReport = { configuredEnvTopicId: cfg.hedera.hcsTopicId ?? null };
    if (!cfg.hedera.hcsTopicId) {
      await assert.rejects(
        hcs.anchorAuditRecord(db, owner, ws.id, auditRecordIdForHcs),
        (err) => err instanceof dbMod.StoreError && err.code === "unavailable"
      );
      hcsReport.failClosedWithoutTopic = true;
    }

    const PRIOR_TOPIC_ID = "0.0.11756615";
    const priorTopicCheck = !cfg.hedera.hcsTopicId
      ? await hedera.mirror("testnet", `/api/v1/topics/${PRIOR_TOPIC_ID}`).catch(() => null)
      : null;
    let topicRecord;
    let reusedTopic = false;
    if (cfg.hedera.hcsTopicId) {
      topicRecord = { topicId: cfg.hedera.hcsTopicId, createdTxId: null };
      reusedTopic = true;
    } else if (priorTopicCheck?.topic_id === PRIOR_TOPIC_ID) {
      process.env.HCS_TOPIC_ID = PRIOR_TOPIC_ID;
      topicRecord = { topicId: PRIOR_TOPIC_ID, createdTxId: null };
      reusedTopic = true;
    } else {
      topicRecord = await hcs.createHcsTopic(db, owner, ws.id, {
        memo: "AXIOM 4.0 Phase 09.08 Live Verification",
      });
    }
    const anchorReceipt = await hcs.anchorAuditRecord(db, owner, ws.id, auditRecordIdForHcs);
    let hcsMirrorVerify = null;
    for (let attempt = 0; attempt < 10; attempt++) {
      hcsMirrorVerify = await hcs.verifyAnchorAgainstMirror(db, owner, ws.id, auditRecordIdForHcs);
      if (hcsMirrorVerify.status === "verified" || hcsMirrorVerify.status === "mismatch") break;
      await new Promise((r) => setTimeout(r, 2_500));
    }
    assert.equal(hcsMirrorVerify?.verified, true, `HCS anchor verification failed: ${hcsMirrorVerify?.reason}`);

    const acctFinal = await hedera.mirror("testnet", `/api/v1/accounts/${operatorId}`);
    const hbarFinal = BigInt(acctFinal.balance.balance);
    const totalHbarDelta = hbarBefore - hbarFinal;
    assert.ok(totalHbarDelta <= BigInt(100_000_000), `Total HBAR delta (${totalHbarDelta}) exceeded 1 HBAR cap!`);

    // Fetch raw Mirror Node tx for exact output verification (zero secrets printed)
    const liveMirrorPayload = await hedera.mirror("testnet", `/api/v1/transactions/${hedera.mirrorTransactionId(liveTxId)}`);
    const liveMirrorParent = liveMirrorPayload?.transactions?.find((t) => String(t.nonce ?? "0") === "0") ?? liveMirrorPayload?.transactions?.[0];

    console.log(
      "PHASE_0908_LIVE_EVIDENCE:",
      JSON.stringify(
        {
          operatorAccountId: operatorId,
          historicalTx: {
            txId: HISTORICAL_TX_ID,
            mirrorId,
            explorerUrl: hedera.hashscan("testnet", HISTORICAL_TX_ID),
            consensusResult: histParent.result,
            consensusTimestamp: histParent.consensus_timestamp,
            entityId: histParent.entity_id,
            chargedTxFee: histParent.charged_tx_fee,
            verified: histProof.verified,
          },
          balancesBefore: {
            hbarTinybars: hbarBefore.toString(),
            usdcBaseUnits: usdcBefore.toString(),
            whbar: whbarBefore,
            sauce: sauceBefore,
            associatedTokenCount: allTokensBefore?.tokens?.length ?? 0,
          },
          phase07Diagnostics,
          liveSwap: {
            txId: liveTxId,
            mirrorTxId: hedera.mirrorTransactionId(liveTxId),
            explorerUrl: liveExplorerUrl,
            receiptStatus: liveReceiptStatus,
            mirrorResult: liveMirrorParent?.result ?? null,
            consensusTimestamp: liveMirrorParent?.consensus_timestamp ?? null,
            chargedTxFeeTinybars: liveMirrorParent?.charged_tx_fee ?? null,
            actualInputTinybars: recRes.proof.evidence?.actualInputAmount ?? null,
            actualOutputUsdc: recRes.proof.evidence?.actualOutputAmount ?? null,
            actualFeeTinybars: recRes.proof.evidence?.actualFeeAmount ?? null,
            planStatus: completeStep.planStatus,
            objectiveCompleted: summary.objectiveSettlement.completed,
          },
          balancesAfterSwap: {
            hbarTinybars: hbarAfter.toString(),
            usdcBaseUnits: usdcAfter.toString(),
            usdcDelta: (usdcAfter - usdcBefore).toString(),
            dbObservedUsdcAfter: refreshedAfter.summary.metrics.observedSettlementBalance,
          },
          hcs: {
            ...hcsReport,
            reusedTopic,
            topicId: topicRecord.topicId,
            topicCreateTxId: topicRecord.createdTxId,
            topicCreateExplorerUrl: topicRecord.createdTxId ? hedera.hashscan("testnet", topicRecord.createdTxId) : null,
            anchorTxId: anchorReceipt.transactionId,
            anchorExplorerUrl: anchorReceipt.explorerUrl,
            sequenceNumber: anchorReceipt.sequenceNumber,
            consensusTimestamp: anchorReceipt.consensusTimestamp,
            mirrorVerified: hcsMirrorVerify.verified,
            mirrorStatus: hcsMirrorVerify.status,
          },
          balancesFinal: {
            hbarTinybars: hbarFinal.toString(),
            totalHbarSpentTinybars: totalHbarDelta.toString(),
          },
        },
        null,
        2
      )
    );
  });
}

// ---------------------------------------------------------------------------
// 2. ALWAYS-ON DETERMINISTIC OFFLINE TESTS
// ---------------------------------------------------------------------------
test("A. Live execution gating: executionPaused, missing/expired authorization, testnet vs mainnet mismatch, budget breach, and engine agent-mode gap", async () => {
  const { db, sql } = await setupIsolatedDb();
  const fakeKey = PrivateKey.generateECDSA();

  const pausedFix = await seedOfflineExecutionFixture({
    db,
    sql,
    accountId: "0.0.9801",
    privKey: fakeKey,
  });
  // Verify createObjective blocks while executionPaused=true
  await store.createPolicyVersion(db, pausedFix.owner, pausedFix.ws.id, {
    ...pausedFix.policy,
    executionPaused: true,
  });
  await assert.rejects(
    store.createObjective(db, pausedFix.owner, pausedFix.ws.id, {
      name: "Paused Objective",
      destinationAccountId: "0.0.9801",
      asset: "USDC",
      targetAmount: "1000000",
      deadline: new Date(Date.now() + 3_600_000).toISOString(),
      constraints: {
        maxExecutionCostUsdc: 25,
        maxIntelligenceBudgetUsdc: 2,
        maxCapitalExpenditureUsdc: 500,
        maxSlippageBps: 200,
        minTreasuryReserveUsdc: 0,
        allowCrossChainFunding: false,
        requireHumanApproval: true,
        allowedFundingSources: ["hedera_local"],
        allowedFundingNetworks: ["hedera"],
        allowedFundingAssets: ["HBAR", "USDC"],
        executionRestrictions: "",
      },
    }),
    (err) => err.code === "conflict" && /paused/i.test(err.message)
  );
  // Compile unpaused under v1 -> pause -> authorizePlan blocks on pause
  const pausedFix2 = await seedOfflineExecutionFixture({
    db,
    sql,
    accountId: "0.0.9802",
    privKey: fakeKey,
  });
  const compiledPaused = await engine.compileExecutionPlan(db, pausedFix2.owner, pausedFix2.ws.id, {
    decisionId: pausedFix2.decisionId,
  });
  await store.createPolicyVersion(db, pausedFix2.owner, pausedFix2.ws.id, {
    ...pausedFix2.policy,
    executionPaused: true,
  });
  await assert.rejects(
    engine.authorizePlan(db, pausedFix2.approver, pausedFix2.ws.id, {
      planId: compiledPaused.plan.id,
      mode: "wallet",
      signerAccount: "0.0.9802",
    }),
    (err) => err.code === "conflict" && /paused/i.test(err.message)
  );

  // Authorize when unpaused, then toggle executionPaused=true -> verifyPreSubmissionSafety and stepPlan must block
  const activeFix = await seedOfflineExecutionFixture({
    db,
    sql,
    accountId: "0.0.9803",
    privKey: fakeKey,
  });
  const compiledActive = await engine.compileExecutionPlan(db, activeFix.owner, activeFix.ws.id, {
    decisionId: activeFix.decisionId,
  });
  const authActive = await engine.authorizePlan(db, activeFix.approver, activeFix.ws.id, {
    planId: compiledActive.plan.id,
    mode: "wallet",
    signerAccount: "0.0.9803",
  });
  await store.createPolicyVersion(db, activeFix.owner, activeFix.ws.id, {
    ...activeFix.policy,
    executionPaused: true,
  });
  const prePaused = await safety.verifyPreSubmissionSafety(db, activeFix.operator, activeFix.ws.id, {
    authorizationId: authActive.authorizationId,
    operationId: compiledActive.operations[0].id,
  });
  assert.equal(prePaused.allowed, false);
  assert.ok(prePaused.checks.some((c) => c.check === "emergency_pause" && !c.passed));

  let submitCalledWhenPaused = false;
  const stepPaused = await engine.stepPlan(
    db,
    activeFix.operator,
    activeFix.ws.id,
    { planId: compiledActive.plan.id, maxSteps: 1 },
    {
      submitHook: async () => {
        submitCalledWhenPaused = true;
        return { submitted: true, status: "submitted", txReference: "0.0.9801@1.000000001" };
      },
    }
  );
  assert.equal(submitCalledWhenPaused, false);
  assert.equal(stepPaused.processedOps, 0);

  // A2: Missing authorization blocks sweep & verifySafety without calling submitHook
  const missingAuthFix = await seedOfflineExecutionFixture({ db, sql, accountId: "0.0.9801" });
  const compiledUnauth = await engine.compileExecutionPlan(db, missingAuthFix.owner, missingAuthFix.ws.id, {
    decisionId: missingAuthFix.decisionId,
  });
  await sql("update execution_plans set status = 'authorized' where id = $1", [compiledUnauth.plan.id]);
  await sql("update execution_plan_operations set status = 'ready' where id = $1", [compiledUnauth.operations[0].id]);
  let unauthSubmitted = false;
  await engine.stepPlan(
    db,
    missingAuthFix.operator,
    missingAuthFix.ws.id,
    { planId: compiledUnauth.plan.id, maxSteps: 1 },
    {
      submitHook: async () => {
        unauthSubmitted = true;
        return { submitted: true, status: "submitted", txReference: "0.0.9801@2.000000001" };
      },
    }
  );
  assert.equal(unauthSubmitted, false);
  const blockedOp = (
    await sql("select status, tx_reference from execution_plan_operations where id = $1", [compiledUnauth.operations[0].id])
  ).rows[0];
  assert.equal(blockedOp.status, "blocked");
  assert.equal(blockedOp.tx_reference, null);

  // A3: Expired authorization fails verifyPreSubmissionSafety and releases reserved capital on sweep/cleanup
  const expFix = await seedOfflineExecutionFixture({ db, sql, accountId: "0.0.9804", privKey: fakeKey });
  const compiledExp = await engine.compileExecutionPlan(db, expFix.owner, expFix.ws.id, {
    decisionId: expFix.decisionId,
  });
  const expAuth = await engine.authorizePlan(db, expFix.approver, expFix.ws.id, {
    planId: compiledExp.plan.id,
    mode: "wallet",
    signerAccount: "0.0.9804",
    expirySeconds: 10,
  });
  const preExpired = await safety.verifyPreSubmissionSafety(db, expFix.operator, expFix.ws.id, {
    authorizationId: expAuth.authorizationId,
    operationId: compiledExp.operations[0].id,
    nowIso: new Date(Date.now() + 60_000).toISOString(),
  });
  assert.equal(preExpired.allowed, false);
  assert.ok(preExpired.checks.some((c) => c.check === "authorization_unexpired" && !c.passed));

  // A4: Testnet vs mainnet mismatch fails closed everywhere
  assert.throws(() => safety.assertMainnetExecutionDisabled("hedera-mainnet", "mainnet"), (e) => e.code === "forbidden");
  assert.throws(() => safety.assertMainnetExecutionDisabled("hedera-mainnet", "testnet"), (e) => e.code === "forbidden");
  assert.throws(() => safety.assertMainnetExecutionDisabled("unichain-mainnet", "testnet"), (e) => e.code === "forbidden");
  assert.throws(() => hedera.hederaNet("unichain-sepolia"), (e) => e.code === "invalid");

  const mismatchFix = await seedOfflineExecutionFixture({
    db,
    sql,
    environment: "testnet",
    accountId: "0.0.9801",
    opNetwork: "hedera-mainnet",
  });
  await assert.rejects(
    engine.compileExecutionPlan(db, mismatchFix.owner, mismatchFix.ws.id, {
      decisionId: mismatchFix.decisionId,
    }),
    (err) => err.code === "conflict" && /does not match workspace environment/i.test(err.message)
  );

  // A5: Budget breach (per-op / capEx / daily / execution cost / agent HBAR cap) rejects authorization
  const budgetFix = await seedOfflineExecutionFixture({
    db,
    sql,
    accountId: "0.0.9801",
    targetAmount: "600000000", // 600 USDC > maxPerOperationUsdc (500)
    policyOverrides: { maxPerOperationUsdc: 500, maxCapitalExpenditureUsdc: 1000, maxDailySpendUsdc: 2000 },
  });
  const compiledBudget = await engine.compileExecutionPlan(db, budgetFix.owner, budgetFix.ws.id, {
    decisionId: budgetFix.decisionId,
  });
  await assert.rejects(
    engine.authorizePlan(db, budgetFix.approver, budgetFix.ws.id, {
      planId: compiledBudget.plan.id,
      mode: "wallet",
      signerAccount: "0.0.9801",
    }),
    (err) => err.code === "conflict" && /maxPerOperationUsdc/i.test(err.message)
  );

  // A6: Wallet mode without submitHook must fail closed with explicit wallet signature requirement,
  // and agent mode without configured HEDERA_AGENT_EXECUTION / signer must fail closed without broadcast.
  const walletNoHookFix = await seedOfflineExecutionFixture({
    db,
    sql,
    accountId: "0.0.9805",
    privKey: fakeKey,
  });
  const compiledWalletNoHook = await engine.compileExecutionPlan(db, walletNoHookFix.owner, walletNoHookFix.ws.id, {
    decisionId: walletNoHookFix.decisionId,
  });
  await engine.authorizePlan(db, walletNoHookFix.approver, walletNoHookFix.ws.id, {
    planId: compiledWalletNoHook.plan.id,
    mode: "wallet",
    signerAccount: "0.0.9805",
    walletId: walletNoHookFix.walletId,
  });
  await engine.controlPlan(db, walletNoHookFix.operator, walletNoHookFix.ws.id, {
    planId: compiledWalletNoHook.plan.id,
    action: "start",
  });
  await engine.stepPlan(
    db,
    walletNoHookFix.operator,
    walletNoHookFix.ws.id,
    { planId: compiledWalletNoHook.plan.id, maxSteps: 1 },
    { anchorHcsEnabled: false }
  );
  const walletOpAfterNoHook = (
    await sql("select status, reconciliation_evidence from execution_plan_operations where id = $1", [
      compiledWalletNoHook.operations[0].id,
    ])
  ).rows[0];
  assert.equal(walletOpAfterNoHook.status, "blocked");
  assert.match(
    String(walletOpAfterNoHook.reconciliation_evidence?.submitRejectedReason ?? ""),
    /External user wallet signature is required prior to network broadcast/
  );

  // Agent mode authorized while signer configured, then signer disabled -> must block safely without broadcast
  const savedEnv = {
    AXIOM_ENVIRONMENT: process.env.AXIOM_ENVIRONMENT,
    HEDERA_AGENT_EXECUTION: process.env.HEDERA_AGENT_EXECUTION,
    HEDERA_OPERATOR_ID: process.env.HEDERA_OPERATOR_ID,
    HEDERA_OPERATOR_KEY: process.env.HEDERA_OPERATOR_KEY,
  };
  try {
    process.env.AXIOM_ENVIRONMENT = "testnet";
    process.env.HEDERA_AGENT_EXECUTION = "testnet";
    process.env.HEDERA_OPERATOR_ID = "0.0.9815";
    process.env.HEDERA_OPERATOR_KEY = fakeKey.toStringDer();

    const agentFix = await seedOfflineExecutionFixture({
      db,
      sql,
      accountId: "0.0.9815",
      privKey: fakeKey,
    });
    const compiledAgent = await engine.compileExecutionPlan(db, agentFix.owner, agentFix.ws.id, {
      decisionId: agentFix.decisionId,
    });
    await engine.authorizePlan(db, agentFix.approver, agentFix.ws.id, {
      planId: compiledAgent.plan.id,
      mode: "agent",
      signerAccount: "0.0.9815",
      walletId: agentFix.walletId,
    });
    await engine.controlPlan(db, agentFix.operator, agentFix.ws.id, {
      planId: compiledAgent.plan.id,
      action: "start",
    });

    delete process.env.HEDERA_AGENT_EXECUTION;
    await engine.stepPlan(
      db,
      agentFix.operator,
      agentFix.ws.id,
      { planId: compiledAgent.plan.id, maxSteps: 1 },
      { anchorHcsEnabled: false }
    );
    const agentOpNoSigner = (
      await sql("select status, tx_reference, reconciliation_evidence from execution_plan_operations where id = $1", [
        compiledAgent.operations[0].id,
      ])
    ).rows[0];
    assert.equal(agentOpNoSigner.status, "blocked");
    assert.equal(agentOpNoSigner.tx_reference, null);
    const agentAttemptNoSigner = (
      await sql("select error_code, error_message from execution_submission_attempts where operation_id = $1 order by attempt_number desc limit 1", [
        compiledAgent.operations[0].id,
      ])
    ).rows[0];
    assert.match(
      String(
        agentOpNoSigner.reconciliation_evidence?.submitRejectedReason ??
          agentOpNoSigner.reconciliation_evidence?.blockedReason ??
          agentOpNoSigner.reconciliation_evidence?.safetyReason ??
          agentAttemptNoSigner?.error_message ??
          ""
      ),
      /Dedicated (hedera-testnet|Hedera testnet) agent signer|agent/i
    );
  } finally {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("B. Historical tx 0.0.11746090@1796478490.550733161 parsing & Mirror Node reconciliation math (positive + negative)", async () => {
  assert.equal(reconcile.DEFAULT_HISTORICAL_HEDERA_SWAP_TX_ID, HISTORICAL_TX_ID);
  assert.equal(hedera.mirrorTransactionId(HISTORICAL_TX_ID), HISTORICAL_MIRROR_TX_ID);
  assert.equal(
    hedera.hashscan("testnet", HISTORICAL_TX_ID),
    `https://hashscan.io/testnet/transaction/${HISTORICAL_MIRROR_TX_ID}`
  );

  // Independent calculation from Mirror Node schema (never copying production expressions)
  const rawTransfers = [
    { account: "0.0.802", amount: "27907870" },
    { account: "0.0.15057", amount: "100000000" },
    { account: "0.0.11746090", amount: "-127907870" },
  ];
  const rawTokenTransfers = [
    { token_id: TESTNET_USDC, account: "0.0.11746090", amount: "2946" },
  ];
  const chargedFee = 27_907_870n;
  const netOperatorDelta = -127_907_870n;
  const expectedSwapInputTinybars = -netOperatorDelta - chargedFee; // 100_000_000n (1.0 HBAR)
  assert.equal(expectedSwapInputTinybars, 100_000_000n);

  const schemaMatchProof = await reconcile.verifyHistoricalHederaSwapEvidence(HISTORICAL_TX_ID, {
    adapters: {
      fetchHederaTx: async ({ transactionId }) => {
        assert.equal(transactionId, HISTORICAL_TX_ID);
        return {
          found: true,
          transactions: [
            {
              transaction_id: HISTORICAL_MIRROR_TX_ID,
              nonce: "0",
              result: "SUCCESS",
              name: "CONTRACTCALL",
              entity_id: TESTNET_ROUTER,
              consensus_timestamp: "1796478502.523153104",
              charged_tx_fee: "27907870",
              transfers: rawTransfers,
              token_transfers: rawTokenTransfers,
            },
          ],
          contractResult: {
            contract_id: TESTNET_ROUTER,
            from: hedera.evmAddress("0.0.11746090"),
            gas_used: "143855",
            result: "SUCCESS",
          },
        };
      },
    },
  });
  assert.equal(schemaMatchProof.verified, true);
  assert.equal(schemaMatchProof.stageStatus, "settlement_verified");
  assert.equal(schemaMatchProof.evidence?.actualInputAmount, expectedSwapInputTinybars.toString());
  assert.equal(schemaMatchProof.evidence?.actualOutputAmount, "2946");
  assert.equal(schemaMatchProof.evidence?.actualFeeAmount, chargedFee.toString());
  assert.equal(schemaMatchProof.evidence?.blockOrConsensusRef, "1796478502.523153104");

  // Negative 1: Wrong recipient must fail output check
  const wrongRecipientProof = await reconcile.verifyHistoricalHederaSwapEvidence(HISTORICAL_TX_ID, {
    adapters: {
      fetchHederaTx: async () => ({
        found: true,
        transactions: [
          {
            transaction_id: HISTORICAL_MIRROR_TX_ID,
            nonce: "0",
            result: "SUCCESS",
            name: "CONTRACTCALL",
            entity_id: TESTNET_ROUTER,
            consensus_timestamp: "1796478502.523153104",
            charged_tx_fee: "27907870",
            transfers: rawTransfers,
            token_transfers: [{ token_id: TESTNET_USDC, account: "0.0.999999", amount: "2946" }],
          },
        ],
        contractResult: { contract_id: TESTNET_ROUTER, from: hedera.evmAddress("0.0.11746090"), result: "SUCCESS" },
      }),
    },
  });
  assert.equal(wrongRecipientProof.verified, false);
  assert.equal(wrongRecipientProof.stageStatus, "reconciliation_required");
  assert.ok(wrongRecipientProof.checks.some((c) => c.check === "output" && !c.passed));

  // Negative 2: Wrong router must fail contract check
  const wrongRouterProof = await reconcile.verifyHistoricalHederaSwapEvidence(HISTORICAL_TX_ID, {
    adapters: {
      fetchHederaTx: async () => ({
        found: true,
        transactions: [
          {
            transaction_id: HISTORICAL_MIRROR_TX_ID,
            nonce: "0",
            result: "SUCCESS",
            name: "CONTRACTCALL",
            entity_id: "0.0.88888",
            consensus_timestamp: "1796478502.523153104",
            charged_tx_fee: "27907870",
            transfers: rawTransfers,
            token_transfers: rawTokenTransfers,
          },
        ],
        contractResult: { contract_id: "0.0.88888", from: hedera.evmAddress("0.0.11746090"), result: "SUCCESS" },
      }),
    },
  });
  assert.equal(wrongRouterProof.verified, false);
  assert.ok(wrongRouterProof.checks.some((c) => c.check === "contract" && !c.passed));

  // Negative 3: On-chain revert must classify failed and never verified
  const revertedProof = await reconcile.verifyHistoricalHederaSwapEvidence(HISTORICAL_TX_ID, {
    adapters: {
      fetchHederaTx: async () => ({
        found: true,
        transactions: [
          {
            transaction_id: HISTORICAL_MIRROR_TX_ID,
            nonce: "0",
            result: "CONTRACT_REVERT_EXECUTED",
            name: "CONTRACTCALL",
            entity_id: TESTNET_ROUTER,
            consensus_timestamp: "1796478502.523153104",
            charged_tx_fee: "27907870",
            transfers: [{ account: "0.0.11746090", amount: "-27907870" }],
            token_transfers: [],
          },
        ],
      }),
    },
  });
  assert.equal(revertedProof.verified, false);
  assert.equal(revertedProof.stageStatus, "failed");
});

test("C. Fail-closed checks when HCS_TOPIC_ID, Unichain RPC, and x402 facilitator are unconfigured or unreachable", async () => {
  const { db, sql } = await setupIsolatedDb();
  const savedFetch = globalThis.fetch;
  const savedEnv = {
    AXIOM_ENVIRONMENT: process.env.AXIOM_ENVIRONMENT,
    HCS_TOPIC_ID: process.env.HCS_TOPIC_ID,
    HEDERA_AGENT_EXECUTION: process.env.HEDERA_AGENT_EXECUTION,
    HEDERA_OPERATOR_ID: process.env.HEDERA_OPERATOR_ID,
    HEDERA_OPERATOR_KEY: process.env.HEDERA_OPERATOR_KEY,
    UNICHAIN_RPC_URL: process.env.UNICHAIN_RPC_URL,
    X402_FACILITATOR_URL: process.env.X402_FACILITATOR_URL,
  };

  try {
    delete process.env.HCS_TOPIC_ID;
    delete process.env.HEDERA_OPERATOR_ID;
    delete process.env.HEDERA_OPERATOR_KEY;
    delete process.env.HEDERA_AGENT_EXECUTION;
    delete process.env.UNICHAIN_RPC_URL;
    delete process.env.X402_FACILITATOR_URL;
    process.env.AXIOM_ENVIRONMENT = "testnet";

    const cfg = config.readServerConfig();
    assert.equal(cfg.hedera.hcsTopicId, undefined);
    assert.equal(cfg.hedera.operatorId, undefined);
    assert.equal(cfg.hedera.agentExecution, false);
    assert.equal(cfg.x402.facilitatorUrl, undefined);

    // Mock network unreachable for all endpoints -> zero fabricated topics, hashes, or capabilities
    globalThis.fetch = async () => {
      throw new Error("ENOTFOUND offline-test");
    };

    const hcsCaps = await hcs.hcsCapabilities("testnet");
    const byId = Object.fromEntries(hcsCaps.map((c) => [c.id, c]));
    assert.equal(byId["hcs.topic.create"].status, "unavailable");
    assert.equal(byId["hcs.audit.anchor"].status, "unavailable");
    assert.equal(byId["hcs.audit.verify"].status, "unavailable");

    const fix = await seedOfflineExecutionFixture({ db, sql, accountId: "0.0.9806" });
    const audit = await dbMod.transaction(db, fix.owner, (tx) =>
      store.appendAuditInTx(tx, fix.ws.id, {
        recordType: "final_settlement",
        objectiveId: fix.obj.id,
        payload: { ok: true },
      })
    );
    assert.ok(audit?.id, "appendAuditInTx must emit a valid hash-chained audit record");

    await assert.rejects(
      hcs.anchorAuditRecord(db, fix.owner, fix.ws.id, audit.id),
      (err) => err instanceof dbMod.StoreError && err.code === "unavailable" && /No active HCS topic/i.test(err.message)
    );

    const uniCaps = await uniswap.unichainCapabilities("unichain-sepolia");
    const uniById = Object.fromEntries(uniCaps.map((c) => [c.id, c]));
    assert.equal(uniById["unichain.rpc"].status, "unavailable");
    assert.equal(uniById["uniswap.v3.quote"].status, "unavailable");
    assert.equal(uniById["uniswap.swap.prepare"].status, "unavailable");

    await assert.rejects(
      x402.queryFacilitatorSupported(undefined, {
        skipDns: true,
        fetchFn: async () => {
          throw new Error("ECONNREFUSED");
        },
      }),
      (err) => err instanceof dbMod.StoreError && err.code === "unavailable"
    );
  } finally {
    globalThis.fetch = savedFetch;
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("D. Regression & financial memory reconciliation: stepPlan Phase A->D vs premature reconcilePlanOperation completion skip", async () => {
  const { db, sql } = await setupIsolatedDb();
  const key = PrivateKey.generateECDSA();

  const makeMockAdapter = (accountId, txSec) => ({
    fetchHederaTx: async ({ transactionId }) => ({
      found: true,
      transactions: [
        {
          transaction_id: `${accountId}-${txSec}-000000001`,
          nonce: "0",
          result: "SUCCESS",
          name: "CONTRACTCALL",
          entity_id: TESTNET_ROUTER,
          consensus_timestamp: `${txSec}.000000001`,
          charged_tx_fee: "24000000",
          transfers: [
            { account: accountId, amount: "-224000000" },
            { account: "0.0.15057", amount: "200000000" },
            { account: "0.0.802", amount: "24000000" },
          ],
          token_transfers: [{ token_id: TESTNET_USDC, account: accountId, amount: "10000000" }],
        },
      ],
      contractResult: {
        contract_id: TESTNET_ROUTER,
        from: hedera.evmAddress(accountId),
        gas_used: "143855",
        result: "SUCCESS",
      },
    }),
  });

  // Path 1: stepPlan Phase A -> Phase D executes reconciliation & creates completionAuditRecordId + finalized allocation
  const f1 = await seedOfflineExecutionFixture({ db, sql, accountId: "0.0.9807", privKey: key });
  const c1 = await engine.compileExecutionPlan(db, f1.owner, f1.ws.id, { decisionId: f1.decisionId });
  await engine.authorizePlan(db, f1.approver, f1.ws.id, {
    planId: c1.plan.id,
    mode: "wallet",
    signerAccount: "0.0.9807",
    approvedContracts: [TESTNET_ROUTER],
  });
  await engine.controlPlan(db, f1.operator, f1.ws.id, { planId: c1.plan.id, action: "start" });
  const sec1 = Math.floor(Date.now() / 1000) + 5;
  const tx1 = `0.0.9807@${sec1}.000000001`;
  const stepSubmit = await engine.stepPlan(
    db,
    f1.operator,
    f1.ws.id,
    { planId: c1.plan.id, maxSteps: 1 },
    {
      anchorHcsEnabled: false,
      submitHook: async () => ({ submitted: true, status: "submitted", txReference: tx1 }),
      reconcileAdapters: makeMockAdapter("0.0.9807", sec1),
    }
  );
  assert.equal(stepSubmit.processedOps, 1);
  const stepDone = await engine.stepPlan(
    db,
    f1.operator,
    f1.ws.id,
    { planId: c1.plan.id, maxSteps: 1 },
    { anchorHcsEnabled: false, reconcileAdapters: makeMockAdapter("0.0.9807", sec1) }
  );
  assert.equal(stepDone.planStatus, "completed");

  // Group 13 fix: Phase A does NOT prematurely mark plan 'completed'; Phase D runs cleanly,
  // emits final_settlement audit record, stores completionAuditRecordId, and marks objective completed.
  assert.ok(
    typeof stepDone.auditRecordId === "string" && stepDone.auditRecordId.length > 0,
    "stepPlan Phase A->D must return non-null completion auditRecordId"
  );
  const finalAudits1 = (
    await sql(
      "select id, record_type, payload from audit_records where workspace_id = $1 and record_type = 'final_settlement'",
      [f1.ws.id]
    )
  ).rows;
  assert.equal(finalAudits1.length, 1);
  assert.equal(finalAudits1[0].id, stepDone.auditRecordId);

  const planRow1 = (
    await sql("select status, payload from execution_plans where id = $1", [c1.plan.id])
  ).rows[0];
  assert.equal(planRow1.status, "completed");
  assert.equal(planRow1.payload?.completionAuditRecordId, stepDone.auditRecordId);

  const objRow1 = (await sql("select status from objectives where id = $1", [f1.obj.id])).rows[0];
  assert.equal(objRow1.status, "completed");

  const execRow1 = (await sql("select id, status from executions where plan_id = $1", [c1.plan.id])).rows[0];
  assert.ok(execRow1?.id, "Phase 08 DAG execution must be linked to an executions row");
  assert.equal(execRow1.status, "settled");

  // Financial memory reconciliation: capital_allocations transitions to 'finalized' (not 'released')
  // and financial_observations records settlement_outcome, execution_cost, delivery_time, and model_calibration.
  const alloc1 = (
    await sql(
      `select ca.state, ca.amount, ca.execution_id
       from capital_allocations ca
       join execution_plan_operations op on op.allocation_id = ca.id
       where op.plan_id = $1`,
      [c1.plan.id]
    )
  ).rows[0];
  assert.equal(alloc1.state, "finalized");
  assert.equal(alloc1.execution_id, execRow1.id);
  assert.equal(String(alloc1.amount), "224000000"); // 200_000_000 spent + 24_000_000 fee

  const obs1 = (
    await sql(
      "select kind, execution_id, asset_id, observed_amount, observed_seconds, source, verification, detail from financial_observations where workspace_id = $1",
      [f1.ws.id]
    )
  ).rows;
  assert.ok(
    obs1.some(
      (o) =>
        o.kind === "settlement_outcome" &&
        o.execution_id === execRow1.id &&
        String(o.observed_amount) === "10000000" &&
        o.verification === "verified" &&
        o.detail?.actualFeeAmount === "24000000"
    ),
    "Expected verified settlement_outcome observation"
  );
  assert.ok(
    obs1.some(
      (o) =>
        o.kind === "execution_cost" &&
        o.execution_id === execRow1.id &&
        o.asset_id === "HBAR" &&
        String(o.observed_amount) === "24000000" &&
        o.verification === "verified"
    ),
    "Expected verified execution_cost observation"
  );
  assert.ok(
    obs1.some(
      (o) =>
        o.kind === "delivery_time" &&
        o.execution_id === execRow1.id &&
        typeof o.observed_seconds === "number" &&
        o.verification === "verified"
    ),
    "Expected verified delivery_time observation"
  );
  assert.ok(
    obs1.some(
      (o) =>
        o.kind === "model_calibration" &&
        o.source === "execution_receipt" &&
        String(o.observed_amount) === "10000000" &&
        o.verification === "verified"
    ),
    "Expected Phase D model_calibration observation"
  );

  const settlement1 = await reconcile.evaluateObjectiveSettlementStatus(db, f1.viewer, f1.ws.id, {
    objectiveId: f1.obj.id,
    planId: c1.plan.id,
  });
  assert.equal(settlement1.completed, true);
  assert.equal(settlement1.remainingShortfall, "0");

  // Path 2: Direct reconcilePlanOperation followed by stepPlan completes Phase D with non-null auditRecordId
  const f2 = await seedOfflineExecutionFixture({ db, sql, accountId: "0.0.9808", privKey: key });
  const c2 = await engine.compileExecutionPlan(db, f2.owner, f2.ws.id, { decisionId: f2.decisionId });
  await engine.authorizePlan(db, f2.approver, f2.ws.id, {
    planId: c2.plan.id,
    mode: "wallet",
    signerAccount: "0.0.9808",
    approvedContracts: [TESTNET_ROUTER],
  });
  await engine.controlPlan(db, f2.operator, f2.ws.id, { planId: c2.plan.id, action: "start" });
  const sec2 = Math.floor(Date.now() / 1000) + 10;
  const tx2 = `0.0.9808@${sec2}.000000001`;
  await engine.stepPlan(
    db,
    f2.operator,
    f2.ws.id,
    { planId: c2.plan.id, maxSteps: 1 },
    {
      anchorHcsEnabled: false,
      submitHook: async () => ({ submitted: true, status: "submitted", txReference: tx2 }),
      reconcileAdapters: makeMockAdapter("0.0.9808", sec2),
    }
  );
  const rec2 = await engine.reconcilePlanOperation(
    db,
    f2.operator,
    f2.ws.id,
    { operationId: c2.operations[0].id, txReference: tx2 },
    makeMockAdapter("0.0.9808", sec2)
  );
  assert.equal(rec2.nextStatus, "confirmed");
  assert.equal(rec2.objectiveCompleted, true);
  const stepAfterDirectReconcile = await engine.stepPlan(
    db,
    f2.operator,
    f2.ws.id,
    { planId: c2.plan.id, maxSteps: 1 },
    { anchorHcsEnabled: false }
  );
  assert.equal(stepAfterDirectReconcile.planStatus, "completed");
  assert.ok(
    typeof stepAfterDirectReconcile.auditRecordId === "string" &&
      stepAfterDirectReconcile.auditRecordId.length > 0,
    "Direct reconcilePlanOperation + stepPlan must preserve non-null completionAuditRecordId"
  );
  const objRow2 = (await sql("select status from objectives where id = $1", [f2.obj.id])).rows[0];
  assert.equal(objRow2.status, "completed");
  const alloc2 = (
    await sql(
      `select ca.state, ca.amount
       from capital_allocations ca
       join execution_plan_operations op on op.allocation_id = ca.id
       where op.plan_id = $1`,
      [c2.plan.id]
    )
  ).rows[0];
  assert.equal(alloc2.state, "finalized");
  assert.equal(String(alloc2.amount), "224000000");
});

test("E. Native buildProductionLifecycleDeps agent execution WITHOUT submitHook (local-swap, associate, approve, settlement-transfer, fail-closed)", async () => {
  const { db, sql } = await setupIsolatedDb();
  const agentKey = PrivateKey.generateECDSA();
  const offlineClient = Client.forTestnet({ scheduleNetworkUpdate: false });
  const swapAbi = parseAbi([
    "function swapExactETHForTokens(uint256,address[],address,uint256) payable returns (uint256[])",
  ]);

  const savedEnv = {
    AXIOM_ENVIRONMENT: process.env.AXIOM_ENVIRONMENT,
    HEDERA_AGENT_EXECUTION: process.env.HEDERA_AGENT_EXECUTION,
    HEDERA_OPERATOR_ID: process.env.HEDERA_OPERATOR_ID,
    HEDERA_OPERATOR_KEY: process.env.HEDERA_OPERATOR_KEY,
  };

  try {
    process.env.AXIOM_ENVIRONMENT = "testnet";
    process.env.HEDERA_AGENT_EXECUTION = "testnet";
    process.env.HEDERA_OPERATOR_ID = "0.0.9809";
    process.env.HEDERA_OPERATOR_KEY = agentKey.toStringDer();

    // E1: End-to-end native local-swap WITHOUT submitHook
    const fSwap = await seedOfflineExecutionFixture({
      db,
      sql,
      accountId: "0.0.9809",
      privKey: agentKey,
      inputAmount: "20000000", // 0.20 HBAR
      targetAmount: "9800", // minOutputAmount = 9800 USDC base units
      expiresInSeconds: 120, // < 170s default deadline so clamping to op expiry is verified
    });
    const cSwap = await engine.compileExecutionPlan(db, fSwap.owner, fSwap.ws.id, {
      decisionId: fSwap.decisionId,
    });
    const authSwap = await engine.authorizePlan(db, fSwap.approver, fSwap.ws.id, {
      planId: cSwap.plan.id,
      mode: "agent",
      signerAccount: "0.0.9809",
      approvedContracts: [TESTNET_ROUTER],
      walletId: fSwap.walletId,
    });
    await engine.controlPlan(db, fSwap.operator, fSwap.ws.id, {
      planId: cSwap.plan.id,
      action: "start",
    });

    const fixedSec = Math.floor(Date.now() / 1000) + 5;
    const expectedTxId = `0.0.9809@${fixedSec}.000000777`;
    const captured = [];

    const hederaAgentAdapters = {
      getAgentSigner: () => ({ accountId: "0.0.9809", key: agentKey, client: offlineClient }),
      generateTransactionId: () => expectedTxId,
      quoteLocalSwap: async (net, q) => {
        assert.equal(net, "testnet");
        assert.equal(q.tokenOut, TESTNET_USDC);
        assert.equal(q.amountIn, "20000000");
        assert.equal(q.sender, "0.0.9809");
        assert.equal(q.recipient, "0.0.9809");
        const path = [hedera.evmAddress(TESTNET_WHBAR), hedera.evmAddress(TESTNET_USDC)];
        const quoteDeadline = Math.floor(Date.now() / 1000) + 170;
        const calldata = encodeFunctionData({
          abi: swapAbi,
          functionName: "swapExactETHForTokens",
          args: [9500n, path, hedera.evmAddress("0.0.9809"), BigInt(quoteDeadline)],
        });
        return {
          quote: {
            id: "mock-quote-0908",
            network: "hedera-testnet",
            protocol: "saucerswap-v1",
            router: TESTNET_ROUTER,
            mode: "exact_input",
            inputAsset: "HBAR",
            outputAsset: TESTNET_USDC,
            outputDecimals: 6,
            amountIn: "20000000",
            maxAmountIn: "20000000",
            expectedOut: "10000",
            minOut: "9500", // deliberately below op.minOutputAmount (9800) so upgrade is verified
            route: [TESTNET_WHBAR, TESTNET_USDC],
            pools: ["0xf25a66c45c9bc839127ef51fb157180afccde45f"],
            protocolFeeBps: 30,
            protocolFee: "60000",
            priceImpactBps: 10,
            maxLossBps: 100,
            spotValueOut: "10050",
            slippageBps: q.slippageBps,
            estimatedGas: "150000",
            gasLimit: "187500",
            gasPriceTinybars: "100",
            estimatedNetworkFee: "18750000",
            maxNetworkFee: "37500000",
            sender: "0.0.9809",
            recipient: "0.0.9809",
            association: { required: false, satisfied: true, detail: "Recipient is associated." },
            allowance: { required: false, detail: "HBAR input is sent as payable amount." },
            simulation: { status: "succeeded", detail: "Mock simulation ok." },
            quotedAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            provenance: "mock-quote",
            verification: "on_chain_quote",
          },
          calldata,
          deadline: quoteDeadline,
        };
      },
      requoteLocalSwap: async (_net, quote) => {
        assert.equal(quote.minOut, "9800", "requote must enforce op.minOutputAmount bound");
        return { ok: true, current: "10000" };
      },
      submitHederaTransaction: async (req) => {
        captured.push(req);
        return { transactionId: req.transactionId, receiptStatus: "SUCCESS" };
      },
    };

    const mockSwapMirror = {
      fetchHederaTx: async ({ transactionId }) => {
        assert.equal(transactionId, expectedTxId);
        return {
          found: true,
          transactions: [
            {
              transaction_id: `0.0.9809-${fixedSec}-000000777`,
              nonce: "0",
              result: "SUCCESS",
              name: "CONTRACTCALL",
              entity_id: TESTNET_ROUTER,
              consensus_timestamp: `${fixedSec}.000000777`,
              charged_tx_fee: "18000000",
              transfers: [
                { account: "0.0.9809", amount: "-38000000" }, // 20M swap + 18M fee
                { account: "0.0.15057", amount: "20000000" },
                { account: "0.0.802", amount: "18000000" },
              ],
              token_transfers: [{ token_id: TESTNET_USDC, account: "0.0.9809", amount: "9950" }],
            },
          ],
          contractResult: {
            contract_id: TESTNET_ROUTER,
            from: hedera.evmAddress("0.0.9809"),
            gas_used: "143855",
            result: "SUCCESS",
          },
        };
      },
    };

    // Step 1: Submit natively WITHOUT submitHook!
    const step1 = await engine.stepPlan(
      db,
      fSwap.operator,
      fSwap.ws.id,
      { planId: cSwap.plan.id, maxSteps: 1 },
      { anchorHcsEnabled: false, hederaAgentAdapters, reconcileAdapters: mockSwapMirror }
    );
    assert.equal(step1.processedOps, 1);
    assert.equal(captured.length, 1);
    const sentTx = captured[0].tx;
    assert.ok(sentTx instanceof ContractExecuteTransaction);
    assert.equal(sentTx.contractId?.toString(), TESTNET_ROUTER);
    assert.equal(sentTx.payableAmount?.toTinybars().toString(), "20000000");
    assert.equal(
      agentKey.publicKey.verifyTransaction(sentTx),
      true,
      "Native ContractExecuteTransaction must carry valid agent signature"
    );

    const decodedSwap = decodeFunctionData({
      abi: swapAbi,
      data: `0x${Buffer.from(sentTx.functionParameters ?? []).toString("hex")}`,
    });
    assert.equal(decodedSwap.functionName, "swapExactETHForTokens");
    assert.equal(decodedSwap.args[0], 9800n, "Calldata minOut must honor op.minOutputAmount=9800");
    assert.equal(
      String(decodedSwap.args[2]).toLowerCase(),
      hedera.evmAddress("0.0.9809").toLowerCase(),
      "Calldata recipient must match authorized recipient"
    );
    assert.ok(
      decodedSwap.args[3] <= BigInt(Math.floor(Date.now() / 1000) + 125),
      "Calldata deadline must clamp to operation expiresAt window"
    );

    // Step 2: Reconcile + Phase D completion cleanly
    const step2 = await engine.stepPlan(
      db,
      fSwap.operator,
      fSwap.ws.id,
      { planId: cSwap.plan.id, maxSteps: 1 },
      { anchorHcsEnabled: false, reconcileAdapters: mockSwapMirror }
    );
    assert.equal(step2.planStatus, "completed");
    assert.ok(step2.auditRecordId);

    const swapAlloc = (
      await sql(
        `select ca.state, ca.amount, ca.execution_id
         from capital_allocations ca
         join execution_plan_operations op on op.allocation_id = ca.id
         where op.plan_id = $1`,
        [cSwap.plan.id]
      )
    ).rows[0];
    assert.equal(swapAlloc.state, "finalized");
    assert.equal(String(swapAlloc.amount), "38000000");
    assert.ok(swapAlloc.execution_id);

    const swapObj = (await sql("select status from objectives where id = $1", [fSwap.obj.id])).rows[0];
    assert.equal(swapObj.status, "completed");

    // E2: Native token-association, allowance-approval, and settlement-transfer WITHOUT submitHook
    const depsNoHook = engine.buildProductionLifecycleDeps({
      anchorHcsEnabled: false,
      hederaAgentAdapters: {
        getAgentSigner: () => ({ accountId: "0.0.9809", key: agentKey, client: offlineClient }),
        generateTransactionId: () => `0.0.9809@${fixedSec + 1}.000000111`,
        inspectTokenAccess: async () => ({
          exists: true,
          associated: true,
          autoAssociation: false,
          allowance: "0",
          evmAddress: null,
          key: null,
        }),
        submitHederaTransaction: async (req) => {
          captured.push(req);
          return { transactionId: req.transactionId, receiptStatus: "SUCCESS" };
        },
      },
    });

    const authorizedOp = { ...cSwap.operations[0], authorizationId: authSwap.authorizationId };
    const assocRes = await depsNoHook.submitOperation({
      db,
      userId: fSwap.operator,
      workspaceId: fSwap.ws.id,
      plan: cSwap.plan,
      operation: {
        ...authorizedOp,
        kind: "token-association",
        inputAssetId: "HBAR",
        outputAssetId: TESTNET_USDC,
        inputAmount: "0",
      },
      workerId: "worker-e2",
    });
    assert.equal(assocRes.submitted, true, assocRes.reason);
    assert.ok(captured[1].tx instanceof TokenAssociateTransaction);
    assert.equal(agentKey.publicKey.verifyTransaction(captured[1].tx), true);

    const approveRes = await depsNoHook.submitOperation({
      db,
      userId: fSwap.operator,
      workspaceId: fSwap.ws.id,
      plan: cSwap.plan,
      operation: {
        ...authorizedOp,
        kind: "allowance-approval",
        inputAssetId: "HBAR",
        outputAssetId: null,
        inputAmount: "10000000",
        settlementVerification: { spender: TESTNET_ROUTER },
      },
      workerId: "worker-e2",
    });
    assert.equal(approveRes.submitted, true, approveRes.reason);
    assert.ok(captured[2].tx instanceof AccountAllowanceApproveTransaction);
    assert.equal(agentKey.publicKey.verifyTransaction(captured[2].tx), true);

    // Divergent recipient outside authorized scope must fail closed
    const divergentTransferRes = await depsNoHook.submitOperation({
      db,
      userId: fSwap.operator,
      workspaceId: fSwap.ws.id,
      plan: cSwap.plan,
      operation: {
        ...authorizedOp,
        kind: "settlement-transfer",
        inputAssetId: TESTNET_USDC,
        outputAssetId: TESTNET_USDC,
        inputAmount: "5000",
        settlementVerification: { recipient: "0.0.9810" },
      },
      workerId: "worker-e2",
    });
    assert.equal(divergentTransferRes.submitted, false);
    assert.equal(divergentTransferRes.status, "blocked");

    // Authorized distinct destination recipient 0.0.9810 succeeds with valid signed TransferTransaction
    const fXfer = await seedOfflineExecutionFixture({
      db,
      sql,
      accountId: "0.0.9809",
      destinationAccountId: "0.0.9810",
      opKind: "settlement-transfer",
      inputAmount: "5000",
      targetAmount: "5000",
    });
    const cXfer = await engine.compileExecutionPlan(db, fXfer.owner, fXfer.ws.id, {
      decisionId: fXfer.decisionId,
    });
    const authXfer = await engine.authorizePlan(db, fXfer.approver, fXfer.ws.id, {
      planId: cXfer.plan.id,
      mode: "agent",
      signerAccount: "0.0.9809",
      walletId: fXfer.walletId,
    });
    const transferRes = await depsNoHook.submitOperation({
      db,
      userId: fXfer.operator,
      workspaceId: fXfer.ws.id,
      plan: cXfer.plan,
      operation: {
        ...cXfer.operations[0],
        authorizationId: authXfer.authorizationId,
        kind: "settlement-transfer",
        inputAssetId: TESTNET_USDC,
        outputAssetId: TESTNET_USDC,
        inputAmount: "5000",
        settlementVerification: { recipient: "0.0.9810" },
      },
      workerId: "worker-e2",
    });
    assert.equal(transferRes.submitted, true, transferRes.reason);
    assert.ok(captured[3].tx instanceof TransferTransaction);
    assert.equal(agentKey.publicKey.verifyTransaction(captured[3].tx), true);

    // E3: Fail-closed checks in native agent mode:
    // (1) Quote below op.minOutputAmount blocks before broadcast
    const lowQuoteDeps = engine.buildProductionLifecycleDeps({
      anchorHcsEnabled: false,
      hederaAgentAdapters: {
        ...hederaAgentAdapters,
        quoteLocalSwap: async (net, q) => {
          const base = await hederaAgentAdapters.quoteLocalSwap(net, q);
          return {
            ...base,
            quote: { ...base.quote, expectedOut: "9700", minOut: "9500" }, // < op.minOutputAmount (9800)
          };
        },
        submitHederaTransaction: async () => {
          assert.fail("Must never broadcast when expectedOut < minOutputAmount");
        },
      },
    });
    const blockedLowQuote = await lowQuoteDeps.submitOperation({
      db,
      userId: fSwap.operator,
      workspaceId: fSwap.ws.id,
      plan: cSwap.plan,
      operation: {
        ...authorizedOp,
        minOutputAmount: "9800",
        settlementVerification: { recipient: "0.0.9809" },
      },
      workerId: "worker-e3",
    });
    assert.equal(blockedLowQuote.submitted, false);
    assert.equal(blockedLowQuote.status, "blocked");
    assert.equal(blockedLowQuote.recoveryRequired, true);

    // (2) PrecheckStatusError before consensus fails cleanly without fabricating txReference
    const precheckFailDeps = engine.buildProductionLifecycleDeps({
      anchorHcsEnabled: false,
      hederaAgentAdapters: {
        ...hederaAgentAdapters,
        submitHederaTransaction: async () => {
          throw new PrecheckStatusError({
            status: Status.InsufficientPayerBalance,
            transactionId: TransactionId.fromString(expectedTxId),
            nodeId: AccountId.fromString("0.0.3"),
            contractFunctionResult: null,
          });
        },
      },
    });
    const precheckFailRes = await precheckFailDeps.submitOperation({
      db,
      userId: fSwap.operator,
      workspaceId: fSwap.ws.id,
      plan: cSwap.plan,
      operation: {
        ...authorizedOp,
        minOutputAmount: "9800",
        settlementVerification: { recipient: "0.0.9809" },
      },
      workerId: "worker-e3",
    });
    assert.equal(precheckFailRes.submitted, false);
    assert.equal(precheckFailRes.status, "failed");
    assert.equal(precheckFailRes.txReference, undefined);

    // (3) Mainnet operation fails closed immediately even in agent mode
    await assert.rejects(
      lowQuoteDeps.submitOperation({
        db,
        userId: fSwap.operator,
        workspaceId: fSwap.ws.id,
        plan: { ...cSwap.plan, environment: "mainnet" },
        operation: { ...authorizedOp, network: "hedera-mainnet" },
        workerId: "worker-e3",
      }),
      (err) => err.code === "forbidden"
    );
  } finally {
    offlineClient.close();
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
