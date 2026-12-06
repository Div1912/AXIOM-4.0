import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { PrivateKey } from "@hiero-ledger/sdk";
import { testDb } from "./helpers/pglite.mjs";
import { loadSource } from "./helpers/test-env.mjs";

const store = await loadSource("src/lib/server/store.ts");
const agent = await loadSource("src/lib/server/agent.ts");
const coordinator = await loadSource("src/lib/server/execution-coordinator.ts");
const { HEDERA_NETWORKS, UNICHAIN_PROTOCOL_CONTRACTS } = await loadSource("src/lib/networks.ts");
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

const MAINNET_USDC = HEDERA_NETWORKS.mainnet.usdcAsset.identifier;
const MAINNET_USDT0_HEDERA = "0.0.10282787";
const MAINNET_USDC_UNICHAIN = UNICHAIN_PROTOCOL_CONTRACTS["unichain-mainnet"].usdc;
const MAINNET_USDT0_UNICHAIN = UNICHAIN_PROTOCOL_CONTRACTS["unichain-mainnet"].usdt0;

const owner = await store.ensureUser(db, "supabase:p801-owner");
const viewer = await store.ensureUser(db, "supabase:p801-viewer");
const intruder = await store.ensureUser(db, "supabase:p801-intruder");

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

await verifyHedera(owner, "hedera-mainnet", "0.0.9801");
await verifyHedera(owner, "hedera-mainnet", "0.0.9802");

const basePolicy = {
  ...DEFAULT_FINANCIAL_POLICY,
  maxPerOperationUsdc: 500,
  maxDailySpendUsdc: 2000,
  maxExecutionCostUsdc: 50,
  maxIntelligenceBudgetUsdc: 20,
  maxCapitalExpenditureUsdc: 1500,
  minTreasuryReserveUsdc: 0,
  maxSlippageBps: 250,
  allowCrossChainFunding: true,
  allowMixedFunding: true,
  allowUniswapSourcing: true,
  allowX402Evidence: true,
  allowedExecutionNetworks: ["hedera", "unichain"],
  allowedOperations: [
    "balance-read",
    "quote-discovery",
    "local-swap",
    "settlement-transfer",
    "cross-chain-transfer",
    "evidence-purchase",
    "audit-anchor",
  ],
};

const wsMain = await store.createWorkspace(db, owner, {
  name: "Phase 08.01 Mainnet Workspace",
  environment: "mainnet",
  settlementAccountId: "0.0.9801",
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy: basePolicy,
});
await sql("insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'viewer')", [
  wsMain.id,
  viewer,
]);
const wHedera = await store.addWorkspaceWallet(db, owner, wsMain.id, {
  network: "hedera-mainnet",
  address: "0.0.9801",
  role: "settlement",
});
const wUnichain = (
  await sql(
    `insert into wallets (workspace_id, environment, network, address, role, ownership_verified_at)
     values ($1, 'mainnet', 'unichain-mainnet', $2, 'funding', now())
     returning *`,
    [wsMain.id, "0x1111111111111111111111111111111111111111"]
  )
).rows[0];

const wsOther = await store.createWorkspace(db, owner, {
  name: "Phase 08.01 Isolated Workspace",
  environment: "mainnet",
  settlementAccountId: "0.0.9802",
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy: basePolicy,
});
await store.addWorkspaceWallet(db, owner, wsOther.id, {
  network: "hedera-mainnet",
  address: "0.0.9802",
  role: "settlement",
});

function sha256Hex(value) {
  return createHash("sha256").update(store.canonicalJson(value)).digest("hex");
}

async function createSampleObjective(workspaceId, name, targetAmount = "50000000") {
  return store.createObjective(db, owner, workspaceId, {
    name,
    destinationAccountId: workspaceId === wsOther.id ? "0.0.9802" : "0.0.9801",
    asset: "USDC",
    targetAmount,
    deadline: new Date(Date.now() + 7200_000).toISOString(),
    constraints: {
      maxExecutionCostUsdc: 25,
      maxIntelligenceBudgetUsdc: 10,
      maxCapitalExpenditureUsdc: 500,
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
}

async function seedStrategyAndDecision({
  workspaceId = wsMain.id,
  objective,
  candidatePlan,
  strategyVerification = "passed",
  decisionStatus = "selected",
  verificationPassed = true,
  executionEligible = true,
  policyVersion,
  alreadyCovered = "10000000",
  incrementalShortfall = "40000000",
  strategyBelongsToOtherObj = false,
}) {
  const objRev = agent.objectiveRevision(objective);
  const worldHash = sha256Hex({ objectiveId: objective.id, ts: Date.now(), nonce: randomUUID() });
  const polRow = (
    await sql("select version from financial_policies where workspace_id = $1 order by version desc limit 1", [
      workspaceId,
    ])
  ).rows[0];
  const effectivePolVersion = policyVersion ?? Number(polRow.version);

  let stratWorkspaceId = workspaceId;
  let stratObjectiveId = objective.id;
  if (strategyBelongsToOtherObj) {
    const otherObj = await createSampleObjective(wsOther.id, `Foreign Obj ${randomUUID().slice(0, 6)}`);
    stratWorkspaceId = wsOther.id;
    stratObjectiveId = otherObj.id;
  }

  const stratRow = (
    await sql(
      `insert into strategies (
         workspace_id, objective_id, category, allocations, operations,
         estimated_settlement, estimated_cost_usdc, estimated_delivery_seconds, verification, verified_at
       ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
       returning id`,
      [
        stratWorkspaceId,
        stratObjectiveId,
        candidatePlan.category === "mixed" || candidatePlan.category === "cross_chain"
          ? candidatePlan.category
          : "hedera_local",
        JSON.stringify(candidatePlan.allocations ?? []),
        JSON.stringify(candidatePlan.operations ?? []),
        candidatePlan.estimatedSettlement ?? "40000000",
        candidatePlan.estimatedCostUsdc ?? "1000000",
        candidatePlan.expectedDurationSeconds ?? 120,
        strategyVerification,
      ]
    )
  ).rows[0];

  const decisionId = randomUUID();
  const payload = {
    id: decisionId,
    workspaceId,
    environment: "mainnet",
    objectiveId: objective.id,
    runId: null,
    objectiveRevision: objRev,
    worldRevisionHash: worldHash,
    policyVersion: effectivePolVersion,
    modelVersion: "deterministic-symbolic-v1",
    status: decisionStatus,
    interpretation: {
      objectiveId: objective.id,
      objectiveRevision: objRev,
      alreadyCovered,
      incrementalShortfall,
      targetBalance: objective.targetAmount,
    },
    searchResult: {
      objectiveId: objective.id,
      worldRevisionHash: worldHash,
      policyVersion: effectivePolVersion,
      incrementalShortfall,
      candidates: [candidatePlan],
      paretoSet: [candidatePlan],
    },
    selectedStrategyId: candidatePlan.strategyId,
    persistedStrategyIds: {
      [candidatePlan.strategyId]: stratRow.id,
    },
    executionEligible,
  };

  // Bypass financial_decisions FK only if testing foreign strategy check explicitly
  if (strategyBelongsToOtherObj) {
    return { decisionId: null, strategyId: stratRow.id };
  }

  await sql(
    `insert into financial_decisions (
       id, workspace_id, environment, objective_id, run_id, objective_revision, world_revision_hash,
       policy_version, model_version, status, selected_strategy_id, selected_tradeoff_reason,
       revisit_count, verification_passed, execution_eligible, payload
     ) values ($1, $2, 'mainnet', $3, null, $4, $5, $6, 'deterministic-symbolic-v1', $7, $8, 'test fixture', 0, $9, $10, $11)`,
    [
      decisionId,
      workspaceId,
      objective.id,
      objRev,
      worldHash,
      effectivePolVersion,
      decisionStatus,
      stratRow.id,
      verificationPassed,
      executionEligible,
      JSON.stringify(payload),
    ]
  );

  return { decisionId, strategyId: stratRow.id };
}

function makeSimpleLocalPlan(nodesOverride) {
  const strategyId = `strat-local-${randomUUID().slice(0, 8)}`;
  const nodes = nodesOverride ?? [
    {
      actionId: "act-inspect",
      kind: "inspect_treasury",
      capabilityId: "hedera-mirror-balance",
      network: "hedera-mainnet",
      protocol: "mirror-node",
      assetId: MAINNET_USDC,
      outputAssetId: MAINNET_USDC,
      preconditions: [],
      inputs: { amount: "0", assetId: MAINNET_USDC, walletId: wHedera.id },
      outputs: { expectedAmount: "10000000", assetId: MAINNET_USDC },
      stateTransition: "inspect",
      requiredCapitalBaseUnits: "0",
      estimatedCostUsdc: "0",
      expectedDurationSeconds: 2,
      conservativeDurationSeconds: 4,
      failureConditions: [],
      dependsOn: [],
      authorizationRequired: false,
      settlementVerification: "mirror",
      expiresAt: null,
    },
    {
      actionId: "act-local-swap",
      kind: "execute_local_conversion",
      capabilityId: "saucerswap-local-swap",
      network: "hedera-mainnet",
      protocol: "saucerswap-v1",
      assetId: "HBAR",
      outputAssetId: MAINNET_USDC,
      preconditions: ["signing_authority_present"],
      inputs: { amount: "1000000000", assetId: "HBAR", walletId: wHedera.id, sourceAddress: "0.0.9801" },
      outputs: { expectedAmount: "40000000", minAmount: "39200000", assetId: MAINNET_USDC },
      stateTransition: "settlement:+40000000",
      requiredCapitalBaseUnits: "1000000000",
      estimatedCostUsdc: "250000",
      expectedDurationSeconds: 20,
      conservativeDurationSeconds: 40,
      failureConditions: ["slippage_exceeded"],
      dependsOn: ["act-inspect"],
      authorizationRequired: true,
      approvedOperationKind: "local-swap",
      settlementVerification: "hedera_mirror_node_tx_receipt_and_balance_delta",
      expiresAt: null,
    },
  ];
  return {
    strategyId,
    strategyRevision: sha256Hex({ strategyId, nodes }),
    label: "Local HBAR->USDC",
    category: "hedera_local",
    fundingMode: "local",
    allocations: [{ network: "hedera-mainnet", assetId: "HBAR", amount: "1000000000", role: "local_funding" }],
    operations: [{ kind: "local-swap", network: "hedera-mainnet", assetId: "HBAR", amount: "1000000000" }],
    actionGraph: { nodes, edges: [], criticalPathIds: nodes.map((n) => n.actionId) },
    incrementalFundingRequired: "1000000000",
    estimatedSettlement: "40000000",
    estimatedCostUsdc: "250000",
    expectedDurationSeconds: 22,
    conservativeDurationSeconds: 44,
    evidenceDependencies: [],
    prerequisites: [],
    paretoOptimal: true,
    dominatedBy: null,
    tradeoffSummary: "local",
    feasible: true,
    prunedReason: null,
  };
}

test("1. Fail-closed compilation rejects unverified/ineligible decisions, stale revisions, unsupported primitives, and unauthorized roles", async () => {
  const obj = await createSampleObjective(wsMain.id, "Compilation Validation Objective");

  // 1a. Non-selected status -> 409 conflict
  const abstained = await seedStrategyAndDecision({
    objective: obj,
    candidatePlan: makeSimpleLocalPlan(),
    decisionStatus: "abstained",
    verificationPassed: true,
    executionEligible: true,
  });
  await assert.rejects(
    coordinator.compileExecutionPlanFromDecision(db, owner, wsMain.id, { decisionId: abstained.decisionId }),
    (err) => err.code === "conflict"
  );

  // 1b. verification_passed = false -> 409 conflict
  const unverified = await seedStrategyAndDecision({
    objective: obj,
    candidatePlan: makeSimpleLocalPlan(),
    decisionStatus: "selected",
    verificationPassed: false,
    executionEligible: true,
  });
  await assert.rejects(
    coordinator.compileExecutionPlanFromDecision(db, owner, wsMain.id, { decisionId: unverified.decisionId }),
    (err) => err.code === "conflict"
  );

  // 1c. execution_eligible = false -> 409 conflict
  const ineligible = await seedStrategyAndDecision({
    objective: obj,
    candidatePlan: makeSimpleLocalPlan(),
    decisionStatus: "selected",
    verificationPassed: true,
    executionEligible: false,
  });
  await assert.rejects(
    coordinator.compileExecutionPlanFromDecision(db, owner, wsMain.id, { decisionId: ineligible.decisionId }),
    (err) => err.code === "conflict"
  );

  // 1d. Strategy failed verification -> 409 conflict
  const failedStrat = await seedStrategyAndDecision({
    objective: obj,
    candidatePlan: makeSimpleLocalPlan(),
    strategyVerification: "failed",
  });
  await assert.rejects(
    coordinator.compileExecutionPlanFromDecision(db, owner, wsMain.id, { decisionId: failedStrat.decisionId }),
    (err) => err.code === "conflict"
  );

  // 1e. Unsupported / unimplemented ActionPrimitiveKind -> 409 conflict
  const unsupportedPlan = makeSimpleLocalPlan([
    {
      actionId: "act-unsupported",
      kind: "arbitrary_flash_loan",
      capabilityId: "flash-loan",
      network: "hedera-mainnet",
      protocol: "unknown",
      assetId: MAINNET_USDC,
      outputAssetId: MAINNET_USDC,
      preconditions: [],
      inputs: { amount: "1000000", assetId: MAINNET_USDC },
      outputs: { expectedAmount: "1000000", assetId: MAINNET_USDC },
      stateTransition: "none",
      requiredCapitalBaseUnits: "1000000",
      estimatedCostUsdc: "0",
      expectedDurationSeconds: 1,
      conservativeDurationSeconds: 1,
      failureConditions: [],
      dependsOn: [],
      authorizationRequired: true,
      settlementVerification: "none",
      expiresAt: null,
    },
  ]);
  const unsupportedDec = await seedStrategyAndDecision({ objective: obj, candidatePlan: unsupportedPlan });
  await assert.rejects(
    coordinator.compileExecutionPlanFromDecision(db, owner, wsMain.id, { decisionId: unsupportedDec.decisionId }),
    (err) => err.code === "conflict"
  );

  // 1f. Policy version changed since decision verification -> 409 conflict
  const validBeforePolBump = await seedStrategyAndDecision({ objective: obj, candidatePlan: makeSimpleLocalPlan() });
  await store.createPolicyVersion(db, owner, wsMain.id, {
    ...basePolicy,
    maxExecutionCostUsdc: 45,
  });
  await assert.rejects(
    coordinator.compileExecutionPlanFromDecision(db, owner, wsMain.id, { decisionId: validBeforePolBump.decisionId }),
    (err) => err.code === "conflict"
  );

  // 1g. Objective revision changed after decision (both via direct term drift and store.updateObjective) -> 409 conflict
  const objForDrift = await createSampleObjective(wsMain.id, "Objective Revision Drift Check");
  const validBeforeDrift = await seedStrategyAndDecision({
    objective: objForDrift,
    candidatePlan: makeSimpleLocalPlan(),
  });
  await sql("update objectives set target_amount = 52000000 where id = $1", [objForDrift.id]);
  await assert.rejects(
    coordinator.compileExecutionPlanFromDecision(db, owner, wsMain.id, { decisionId: validBeforeDrift.decisionId }),
    (err) => err.code === "conflict"
  );

  const objForMutation = await createSampleObjective(wsMain.id, "Objective Mutation Check");
  const validBeforeObjEdit = await seedStrategyAndDecision({
    objective: objForMutation,
    candidatePlan: makeSimpleLocalPlan(),
  });
  await store.updateObjective(db, owner, wsMain.id, objForMutation.id, { targetAmount: "55000000" });
  await assert.rejects(
    coordinator.compileExecutionPlanFromDecision(db, owner, wsMain.id, { decisionId: validBeforeObjEdit.decisionId }),
    (err) => err.code === "conflict"
  );

  // 1h. RBAC check: viewer and intruder forbidden from compilation
  const validObj = await createSampleObjective(wsMain.id, "RBAC Compilation Check");
  const validDec = await seedStrategyAndDecision({ objective: validObj, candidatePlan: makeSimpleLocalPlan() });
  await assert.rejects(
    coordinator.compileExecutionPlanFromDecision(db, viewer, wsMain.id, { decisionId: validDec.decisionId }),
    (err) => err.code === "forbidden"
  );
  await assert.rejects(
    coordinator.compileExecutionPlanFromDecision(db, intruder, wsMain.id, { decisionId: validDec.decisionId }),
    (err) => err.code === "forbidden"
  );
});

test("2. Cross-chain DAG rejects destination swap without destination-verify and gates execution strictly until destination-verify confirms", async () => {
  const obj = await createSampleObjective(wsMain.id, "Cross-Chain + SaucerSwap V2 DAG");

  // 2a. Missing destination-verify before saucerswap-v2-swap -> must fail closed!
  const missingVerifyPlan = {
    strategyId: `strat-unsafe-${randomUUID().slice(0, 6)}`,
    strategyRevision: sha256Hex({ unsafe: true }),
    label: "Unsafe Bridge->DestSwap",
    category: "cross_chain",
    fundingMode: "external",
    allocations: [{ network: "unichain-mainnet", assetId: MAINNET_USDC_UNICHAIN, amount: "41000000", role: "external_funding" }],
    operations: [
      { kind: "uniswap-swap", network: "unichain-mainnet", assetId: MAINNET_USDC_UNICHAIN, amount: "41000000" },
      { kind: "cross-chain-transfer", network: "unichain-mainnet", assetId: MAINNET_USDT0_UNICHAIN, amount: "40500000" },
      { kind: "local-swap", network: "hedera-mainnet", assetId: MAINNET_USDT0_HEDERA, amount: "40500000" },
    ],
    actionGraph: {
      nodes: [
        {
          actionId: "op-uniswap",
          kind: "execute_external_conversion",
          capabilityId: "uniswap-v3",
          network: "unichain-mainnet",
          protocol: "uniswap-v3",
          assetId: MAINNET_USDC_UNICHAIN,
          outputAssetId: MAINNET_USDT0_UNICHAIN,
          preconditions: [],
          inputs: { amount: "41000000", assetId: MAINNET_USDC_UNICHAIN, walletId: wUnichain.id },
          outputs: { expectedAmount: "40500000", minAmount: "40000000", assetId: MAINNET_USDT0_UNICHAIN },
          stateTransition: "usdt0",
          requiredCapitalBaseUnits: "41000000",
          estimatedCostUsdc: "200000",
          expectedDurationSeconds: 15,
          conservativeDurationSeconds: 30,
          failureConditions: [],
          dependsOn: [],
          authorizationRequired: true,
          approvedOperationKind: "uniswap-swap",
          settlementVerification: "unichain_rpc",
          expiresAt: null,
        },
        {
          actionId: "op-bridge",
          kind: "transfer_cross_chain",
          capabilityId: "usdt0-oft",
          network: "unichain-mainnet",
          protocol: "usdt0-oft-v2",
          assetId: MAINNET_USDT0_UNICHAIN,
          outputAssetId: MAINNET_USDT0_HEDERA,
          preconditions: [],
          inputs: { amount: "40500000", assetId: MAINNET_USDT0_UNICHAIN, walletId: wUnichain.id },
          outputs: { expectedAmount: "40500000", minAmount: "40200000", assetId: MAINNET_USDT0_HEDERA },
          stateTransition: "bridge",
          requiredCapitalBaseUnits: "0",
          estimatedCostUsdc: "500000",
          expectedDurationSeconds: 90,
          conservativeDurationSeconds: 180,
          failureConditions: [],
          dependsOn: ["op-uniswap"],
          authorizationRequired: true,
          approvedOperationKind: "cross-chain-transfer",
          settlementVerification: "lz",
          expiresAt: null,
        },
        {
          actionId: "op-dest-swap",
          kind: "convert_destination_asset",
          capabilityId: "saucerswap-v2-dest",
          network: "hedera-mainnet",
          protocol: "saucerswap-v2",
          assetId: MAINNET_USDT0_HEDERA,
          outputAssetId: MAINNET_USDC,
          preconditions: [],
          inputs: { amount: "40500000", assetId: MAINNET_USDT0_HEDERA, walletId: wHedera.id },
          outputs: { expectedAmount: "40000000", minAmount: "39600000", assetId: MAINNET_USDC },
          stateTransition: "usdc",
          requiredCapitalBaseUnits: "0",
          estimatedCostUsdc: "200000",
          expectedDurationSeconds: 20,
          conservativeDurationSeconds: 40,
          failureConditions: [],
          dependsOn: ["op-bridge"],
          authorizationRequired: true,
          approvedOperationKind: "local-swap",
          settlementVerification: "hedera_mirror",
          expiresAt: null,
        },
      ],
      edges: [],
      criticalPathIds: [],
    },
    incrementalFundingRequired: "41000000",
    estimatedSettlement: "40000000",
    estimatedCostUsdc: "900000",
    expectedDurationSeconds: 125,
    conservativeDurationSeconds: 250,
    evidenceDependencies: [],
    prerequisites: [],
    paretoOptimal: true,
    dominatedBy: null,
    tradeoffSummary: "unsafe",
    feasible: true,
    prunedReason: null,
  };

  const unsafeDec = await seedStrategyAndDecision({ objective: obj, candidatePlan: missingVerifyPlan });
  await assert.rejects(
    coordinator.compileExecutionPlanFromDecision(db, owner, wsMain.id, { decisionId: unsafeDec.decisionId }),
    (err) => err.code === "conflict"
  );

  // 2b. Full verified multi-step cross-chain + destination-verify + saucerswap-v2-swap + reconcile DAG
  const fullNodes = [
    {
      actionId: "op-inspect",
      kind: "inspect_treasury",
      capabilityId: "hedera-mirror",
      network: "hedera-mainnet",
      protocol: "mirror-node",
      assetId: MAINNET_USDC,
      outputAssetId: MAINNET_USDC,
      preconditions: [],
      inputs: { amount: "0", assetId: MAINNET_USDC, walletId: wHedera.id },
      outputs: { expectedAmount: "10000000", assetId: MAINNET_USDC },
      stateTransition: "inspect",
      requiredCapitalBaseUnits: "0",
      estimatedCostUsdc: "0",
      expectedDurationSeconds: 2,
      conservativeDurationSeconds: 4,
      failureConditions: [],
      dependsOn: [],
      authorizationRequired: false,
      settlementVerification: "mirror",
      expiresAt: null,
    },
    {
      actionId: "op-evidence",
      kind: "acquire_evidence",
      capabilityId: "x402-probe",
      network: "unichain-mainnet",
      protocol: "x402",
      assetId: MAINNET_USDC_UNICHAIN,
      outputAssetId: null,
      preconditions: [],
      inputs: { amount: "100000", assetId: MAINNET_USDC_UNICHAIN, walletId: wUnichain.id },
      outputs: { expectedAmount: "0", assetId: MAINNET_USDC_UNICHAIN },
      stateTransition: "evidence",
      requiredCapitalBaseUnits: "100000",
      estimatedCostUsdc: "100000",
      expectedDurationSeconds: 5,
      conservativeDurationSeconds: 10,
      failureConditions: [],
      dependsOn: ["op-inspect"],
      authorizationRequired: true,
      settlementVerification: "x402",
      expiresAt: null,
    },
    ...missingVerifyPlan.actionGraph.nodes.slice(0, 2).map((n, idx) => ({
      ...n,
      dependsOn: idx === 0 ? ["op-evidence"] : ["op-uniswap"],
    })),
    {
      actionId: "op-verify-dest",
      kind: "verify_destination_receipt",
      capabilityId: "lz-dest-verify",
      network: "hedera-mainnet",
      protocol: "usdt0-oft-v2",
      assetId: MAINNET_USDT0_HEDERA,
      outputAssetId: MAINNET_USDT0_HEDERA,
      preconditions: ["bridge_submitted:op-bridge"],
      inputs: { amount: "40500000", assetId: MAINNET_USDT0_HEDERA },
      outputs: { expectedAmount: "40500000", assetId: MAINNET_USDT0_HEDERA },
      stateTransition: "dest_verified",
      requiredCapitalBaseUnits: "0",
      estimatedCostUsdc: "0",
      expectedDurationSeconds: 15,
      conservativeDurationSeconds: 30,
      failureConditions: [],
      dependsOn: ["op-bridge"],
      authorizationRequired: false,
      settlementVerification: "mirror_usdt0_credit",
      expiresAt: null,
    },
    {
      ...missingVerifyPlan.actionGraph.nodes[2],
      dependsOn: ["op-verify-dest"],
    },
    {
      actionId: "op-reconcile",
      kind: "reconcile_transaction",
      capabilityId: "reconcile",
      network: "hedera-mainnet",
      protocol: "axiom-reconcile",
      assetId: MAINNET_USDC,
      outputAssetId: MAINNET_USDC,
      preconditions: [],
      inputs: { amount: "40000000", assetId: MAINNET_USDC },
      outputs: { expectedAmount: "50000000", assetId: MAINNET_USDC },
      stateTransition: "reconciled",
      requiredCapitalBaseUnits: "0",
      estimatedCostUsdc: "0",
      expectedDurationSeconds: 5,
      conservativeDurationSeconds: 5,
      failureConditions: [],
      dependsOn: ["op-dest-swap"],
      authorizationRequired: false,
      settlementVerification: "hcs_and_mirror",
      expiresAt: null,
    },
  ];
  const validCrossChainPlan = {
    ...missingVerifyPlan,
    strategyId: `strat-xchain-${randomUUID().slice(0, 6)}`,
    strategyRevision: sha256Hex({ validCrossChain: true }),
    actionGraph: { nodes: fullNodes, edges: [], criticalPathIds: [] },
  };
  const safeDec = await seedStrategyAndDecision({ objective: obj, candidatePlan: validCrossChainPlan });

  const overview = await coordinator.compileExecutionPlanFromDecision(db, owner, wsMain.id, {
    decisionId: safeDec.decisionId,
    expirySeconds: 1200,
    recoveryBudgetUsdc: "5000000",
  });
  assert.equal(overview.plan.status, "planned");
  assert.equal(overview.plan.recoveryBudgetRemainingUsdc, "5000000");
  // inspect_treasury collapsed cleanly
  assert.equal(overview.operations.length, 6);
  const byKey = Object.fromEntries(overview.operations.map((o) => [o.operationKey, o]));
  assert.equal(byKey["op-evidence"].kind, "evidence-purchase");
  assert.deepEqual(byKey["op-evidence"].dependsOnKeys, []);
  assert.equal(byKey["op-uniswap"].kind, "uniswap-swap");
  assert.equal(byKey["op-bridge"].kind, "cross-chain-transfer");
  assert.equal(byKey["op-verify-dest"].kind, "destination-verify");
  assert.equal(byKey["op-dest-swap"].kind, "saucerswap-v2-swap");
  assert.deepEqual(byKey["op-dest-swap"].dependsOnKeys, ["op-verify-dest"]);
  assert.equal(byKey["op-reconcile"].kind, "reconcile");

  // Authorize/ready all operations
  for (const op of overview.operations) {
    await coordinator.transitionPlanOperationState(db, owner, wsMain.id, op.id, {
      expectedFence: op.fence,
      nextStatus: "ready",
    });
  }

  // Step 1: only op-evidence is eligible
  const c1 = await coordinator.claimEligiblePlanOperations(db, owner, wsMain.id, overview.plan.id, {
    workerId: "w-seq",
  });
  assert.deepEqual(
    c1.map((o) => o.operationKey),
    ["op-evidence"]
  );
  await coordinator.transitionPlanOperationState(db, owner, wsMain.id, c1[0].id, {
    expectedFence: c1[0].fence,
    nextStatus: "confirmed",
    updates: { txReference: "0xev1" },
  });

  // Step 2: op-uniswap
  const c2 = await coordinator.claimEligiblePlanOperations(db, owner, wsMain.id, overview.plan.id);
  assert.deepEqual(
    c2.map((o) => o.operationKey),
    ["op-uniswap"]
  );
  await coordinator.transitionPlanOperationState(db, owner, wsMain.id, c2[0].id, {
    expectedFence: c2[0].fence,
    nextStatus: "confirmed",
    updates: { txReference: "0xuni1", actualOutputAmount: "40500000" },
  });

  // Step 3: op-bridge -> submitted (not yet confirmed); verify-dest & dest-swap MUST stay blocked
  const c3 = await coordinator.claimEligiblePlanOperations(db, owner, wsMain.id, overview.plan.id);
  assert.deepEqual(
    c3.map((o) => o.operationKey),
    ["op-bridge"]
  );
  const bridgeSubmitted = await coordinator.transitionPlanOperationState(db, owner, wsMain.id, c3[0].id, {
    expectedFence: c3[0].fence,
    nextStatus: "submitted",
    updates: { txReference: "0xbridge1" },
  });
  assert.deepEqual(await coordinator.claimEligiblePlanOperations(db, owner, wsMain.id, overview.plan.id), []);

  // Even direct forced transition of op-dest-swap before destination-verify confirms MUST fail!
  const refreshedOps = (await coordinator.getExecutionPlanOverview(db, owner, wsMain.id, overview.plan.id)).operations;
  const destSwapOp = refreshedOps.find((o) => o.operationKey === "op-dest-swap");
  await assert.rejects(
    coordinator.transitionPlanOperationState(db, owner, wsMain.id, destSwapOp.id, {
      expectedFence: destSwapOp.fence,
      nextStatus: "submitting",
    }),
    (err) => err.code === "conflict"
  );

  // Confirm bridge -> now ONLY op-verify-dest is claimable (op-dest-swap STILL blocked!)
  await coordinator.transitionPlanOperationState(db, owner, wsMain.id, bridgeSubmitted.id, {
    expectedFence: bridgeSubmitted.fence,
    nextStatus: "confirmed",
  });
  const c4 = await coordinator.claimEligiblePlanOperations(db, owner, wsMain.id, overview.plan.id);
  assert.deepEqual(
    c4.map((o) => o.operationKey),
    ["op-verify-dest"]
  );
  await coordinator.transitionPlanOperationState(db, owner, wsMain.id, c4[0].id, {
    expectedFence: c4[0].fence,
    nextStatus: "confirmed",
    updates: { txReference: "0.0.9801@1700000000.000000001" },
  });

  // Step 5: NOW op-dest-swap (saucerswap-v2-swap) is claimable!
  const c5 = await coordinator.claimEligiblePlanOperations(db, owner, wsMain.id, overview.plan.id);
  assert.deepEqual(
    c5.map((o) => o.operationKey),
    ["op-dest-swap"]
  );
  await coordinator.transitionPlanOperationState(db, owner, wsMain.id, c5[0].id, {
    expectedFence: c5[0].fence,
    nextStatus: "confirmed",
    updates: {
      txReference: "0.0.9801@1700000010.000000002",
      actualOutputAmount: "40000000",
      actualFeeAmount: "150000",
      actualFeeAssetId: MAINNET_USDC,
    },
  });

  // Step 6: op-reconcile completes plan
  const c6 = await coordinator.claimEligiblePlanOperations(db, owner, wsMain.id, overview.plan.id);
  assert.deepEqual(
    c6.map((o) => o.operationKey),
    ["op-reconcile"]
  );
  await coordinator.transitionPlanOperationState(db, owner, wsMain.id, c6[0].id, {
    expectedFence: c6[0].fence,
    nextStatus: "confirmed",
  });

  const finalSnap = await coordinator.getExecutionPlanOverview(db, viewer, wsMain.id, overview.plan.id);
  assert.equal(finalSnap.plan.status, "completed");
  assert.equal(finalSnap.plan.confirmedSettled, "50000000");
  assert.equal(finalSnap.plan.remainingShortfall, "0");
  assert.equal(finalSnap.plan.actualFeesUsdc, "150000");
  assert.equal(finalSnap.objectiveSettlement.completed, true);
  // Cannot claim from completed plan
  await assert.rejects(
    coordinator.claimEligiblePlanOperations(db, owner, wsMain.id, overview.plan.id),
    (err) => err.code === "conflict"
  );
});

test("3. Parallel independent operation claiming with FOR UPDATE SKIP LOCKED, join barrier, and paused plan gate", async () => {
  const obj = await createSampleObjective(wsMain.id, "Parallel Branches Objective");
  const parallelPlan = {
    strategyId: `strat-par-${randomUUID().slice(0, 6)}`,
    strategyRevision: sha256Hex({ parallel: true }),
    label: "Parallel Mixed Plan",
    category: "mixed",
    fundingMode: "mixed",
    allocations: [],
    operations: [],
    actionGraph: {
      nodes: [
        {
          actionId: "branch-a",
          kind: "execute_local_conversion",
          capabilityId: "saucerswap-local-swap",
          network: "hedera-mainnet",
          protocol: "saucerswap-v1",
          assetId: "HBAR",
          outputAssetId: MAINNET_USDC,
          preconditions: [],
          inputs: { amount: "500000000", assetId: "HBAR", walletId: wHedera.id },
          outputs: { expectedAmount: "20000000", minAmount: "19500000", assetId: MAINNET_USDC },
          stateTransition: "a",
          requiredCapitalBaseUnits: "500000000",
          estimatedCostUsdc: "100000",
          expectedDurationSeconds: 20,
          conservativeDurationSeconds: 40,
          failureConditions: [],
          dependsOn: [],
          authorizationRequired: true,
          approvedOperationKind: "local-swap",
          settlementVerification: "mirror",
          expiresAt: null,
        },
        {
          actionId: "branch-b",
          kind: "execute_external_conversion",
          capabilityId: "uniswap-v3",
          network: "unichain-mainnet",
          protocol: "uniswap-v3",
          assetId: MAINNET_USDC_UNICHAIN,
          outputAssetId: MAINNET_USDT0_UNICHAIN,
          preconditions: [],
          inputs: { amount: "20500000", assetId: MAINNET_USDC_UNICHAIN, walletId: wUnichain.id },
          outputs: { expectedAmount: "20000000", minAmount: "19600000", assetId: MAINNET_USDT0_UNICHAIN },
          stateTransition: "b",
          requiredCapitalBaseUnits: "20500000",
          estimatedCostUsdc: "100000",
          expectedDurationSeconds: 15,
          conservativeDurationSeconds: 30,
          failureConditions: [],
          dependsOn: [],
          authorizationRequired: true,
          approvedOperationKind: "uniswap-swap",
          settlementVerification: "rpc",
          expiresAt: null,
        },
        {
          actionId: "join-reconcile",
          kind: "reconcile_transaction",
          capabilityId: "reconcile",
          network: "hedera-mainnet",
          protocol: "axiom-reconcile",
          assetId: MAINNET_USDC,
          outputAssetId: MAINNET_USDC,
          preconditions: [],
          inputs: { amount: "40000000", assetId: MAINNET_USDC },
          outputs: { expectedAmount: "50000000", assetId: MAINNET_USDC },
          stateTransition: "join",
          requiredCapitalBaseUnits: "0",
          estimatedCostUsdc: "0",
          expectedDurationSeconds: 5,
          conservativeDurationSeconds: 5,
          failureConditions: [],
          dependsOn: ["branch-a", "branch-b"],
          authorizationRequired: false,
          settlementVerification: "mirror",
          expiresAt: null,
        },
      ],
      edges: [],
      criticalPathIds: [],
    },
    incrementalFundingRequired: "20500000",
    estimatedSettlement: "40000000",
    estimatedCostUsdc: "200000",
    expectedDurationSeconds: 25,
    conservativeDurationSeconds: 45,
    evidenceDependencies: [],
    prerequisites: [],
    paretoOptimal: true,
    dominatedBy: null,
    tradeoffSummary: "parallel",
    feasible: true,
    prunedReason: null,
  };

  const dec = await seedStrategyAndDecision({ objective: obj, candidatePlan: parallelPlan });
  const snap = await coordinator.compileExecutionPlanFromDecision(db, owner, wsMain.id, { decisionId: dec.decisionId });
  for (const op of snap.operations) {
    await coordinator.transitionPlanOperationState(db, owner, wsMain.id, op.id, {
      expectedFence: op.fence,
      nextStatus: "authorized",
    });
  }

  // Two workers each claim maxConcurrent: 1 in parallel
  const w1Claim = await coordinator.claimEligiblePlanOperations(db, owner, wsMain.id, snap.plan.id, {
    workerId: "worker-1",
    maxConcurrent: 1,
  });
  const w2Claim = await coordinator.claimEligiblePlanOperations(db, owner, wsMain.id, snap.plan.id, {
    workerId: "worker-2",
    maxConcurrent: 1,
  });
  assert.equal(w1Claim.length, 1);
  assert.equal(w2Claim.length, 1);
  assert.equal(w1Claim[0].operationKey, "branch-a");
  assert.equal(w2Claim[0].operationKey, "branch-b");
  assert.equal(w1Claim[0].leaseOwner, "worker-1");
  assert.equal(w2Claim[0].leaseOwner, "worker-2");

  // Confirm branch-a; join-reconcile MUST still wait for branch-b!
  await coordinator.transitionPlanOperationState(db, owner, wsMain.id, w1Claim[0].id, {
    expectedFence: w1Claim[0].fence,
    nextStatus: "confirmed",
    updates: { actualOutputAmount: "20000000" },
  });
  assert.deepEqual(await coordinator.claimEligiblePlanOperations(db, owner, wsMain.id, snap.plan.id), []);

  // Confirm branch-b; if plan is paused, claiming join-reconcile is rejected
  await coordinator.transitionPlanOperationState(db, owner, wsMain.id, w2Claim[0].id, {
    expectedFence: w2Claim[0].fence,
    nextStatus: "confirmed",
  });
  await sql("update execution_plans set status = 'paused' where id = $1", [snap.plan.id]);
  await assert.rejects(
    coordinator.claimEligiblePlanOperations(db, owner, wsMain.id, snap.plan.id),
    (err) => err.code === "conflict"
  );
  await sql("update execution_plans set status = 'executing' where id = $1", [snap.plan.id]);

  // Now join-reconcile is claimed!
  const joinClaim = await coordinator.claimEligiblePlanOperations(db, owner, wsMain.id, snap.plan.id);
  assert.deepEqual(
    joinClaim.map((o) => o.operationKey),
    ["join-reconcile"]
  );
});

test("4. Lease expiry crash recovery before submission + stale worker fence rejection (conflict) + never re-claim submitted", async () => {
  const obj = await createSampleObjective(wsMain.id, "Lease Recovery & Fence Objective");
  const dec = await seedStrategyAndDecision({ objective: obj, candidatePlan: makeSimpleLocalPlan() });
  const snap = await coordinator.compileExecutionPlanFromDecision(db, owner, wsMain.id, { decisionId: dec.decisionId });
  const op = snap.operations[0];

  await coordinator.transitionPlanOperationState(db, owner, wsMain.id, op.id, {
    expectedFence: op.fence,
    nextStatus: "ready",
  });

  // Worker 1 claims op (fence becomes "2")
  const [claimed1] = await coordinator.claimEligiblePlanOperations(db, owner, wsMain.id, snap.plan.id, {
    workerId: "worker-alpha",
    leaseSeconds: 30,
  });
  assert.equal(claimed1.status, "submitting");
  assert.equal(claimed1.leaseOwner, "worker-alpha");
  const staleFence = claimed1.fence;

  // Active lease prevents duplicate claim
  assert.deepEqual(
    await coordinator.claimEligiblePlanOperations(db, owner, wsMain.id, snap.plan.id, { workerId: "worker-beta" }),
    []
  );

  // Simulate worker-alpha crash before submission: expire lease_expires_at
  await sql("update execution_plan_operations set lease_expires_at = now() - interval '5 seconds' where id = $1", [
    op.id,
  ]);

  // Worker 2 recovers expired pre-submit lease -> fence increments, leaseOwner changes
  const [recovered] = await coordinator.claimEligiblePlanOperations(db, owner, wsMain.id, snap.plan.id, {
    workerId: "worker-beta",
    leaseSeconds: 60,
  });
  assert.equal(recovered.id, op.id);
  assert.equal(recovered.status, "submitting");
  assert.equal(recovered.leaseOwner, "worker-beta");
  assert.equal(BigInt(recovered.fence), BigInt(staleFence) + BigInt(1));

  // Stale worker-alpha wakes up and attempts state transition with staleFence -> MUST fail with conflict!
  await assert.rejects(
    coordinator.transitionPlanOperationState(db, owner, wsMain.id, op.id, {
      expectedFence: staleFence,
      nextStatus: "submitted",
      updates: { txReference: "0xstale-double-submit" },
    }),
    (err) => err.code === "conflict"
  );

  // Worker 2 submits with current fence -> succeeds and clears lease
  const submitted = await coordinator.transitionPlanOperationState(db, owner, wsMain.id, op.id, {
    expectedFence: recovered.fence,
    nextStatus: "submitted",
    updates: { txReference: "0.0.9801@1700000099.000000001" },
  });
  assert.equal(submitted.status, "submitted");
  assert.equal(submitted.submissionCount, 1);
  assert.equal(submitted.leaseOwner, null);

  // Even if lease_expires_at were set, a 'submitted' or 'reconciliation_required' op is NEVER re-claimed!
  assert.deepEqual(
    await coordinator.claimEligiblePlanOperations(db, owner, wsMain.id, snap.plan.id, { workerId: "worker-gamma" }),
    []
  );

  const recon = await coordinator.transitionPlanOperationState(db, owner, wsMain.id, op.id, {
    expectedFence: submitted.fence,
    nextStatus: "reconciliation_required",
    reason: "Mirror node indexing lag",
  });
  assert.equal(recon.status, "reconciliation_required");
  assert.deepEqual(
    await coordinator.claimEligiblePlanOperations(db, owner, wsMain.id, snap.plan.id, { workerId: "worker-gamma" }),
    []
  );
});

test("5. cancelUnsubmittedPlanOperations cancels ONLY unsubmitted pre-execution ops and never touches submitted/confirming/confirmed/reconciliation_required", async () => {
  const obj = await createSampleObjective(wsMain.id, "Selective Cancellation Objective");

  // Build a 9-node independent graph to test all 9 statuses cleanly
  const kinds = [
    ["op-confirmed", "execute_local_conversion", "local-swap"],
    ["op-submitted", "execute_external_conversion", "uniswap-swap"],
    ["op-recon", "transfer_cross_chain", "cross-chain-transfer"],
    ["op-confirming", "verify_destination_receipt", undefined],
    ["op-planned", "associate_token", undefined],
    ["op-awaiting", "approve_allowance", undefined],
    ["op-authorized", "acquire_evidence", undefined],
    ["op-reserved", "execute_local_conversion", "settlement-transfer"],
    ["op-ready", "reconcile_transaction", undefined],
  ];
  const nodes = kinds.map(([actionId, kind, approved]) => ({
    actionId,
    kind,
    capabilityId: `cap-${actionId}`,
    network: "hedera-mainnet",
    protocol: kind === "execute_external_conversion" ? "uniswap-v3" : "hedera",
    assetId: MAINNET_USDC,
    outputAssetId: MAINNET_USDC,
    preconditions: [],
    inputs: { amount: "1000000", assetId: MAINNET_USDC },
    outputs: { expectedAmount: "1000000", assetId: MAINNET_USDC },
    stateTransition: actionId,
    requiredCapitalBaseUnits: "0",
    estimatedCostUsdc: "0",
    expectedDurationSeconds: 5,
    conservativeDurationSeconds: 10,
    failureConditions: [],
    dependsOn: [],
    authorizationRequired: false,
    ...(approved ? { approvedOperationKind: approved } : {}),
    settlementVerification: "test",
    expiresAt: null,
  }));

  const planSpec = makeSimpleLocalPlan(nodes);
  const dec = await seedStrategyAndDecision({ objective: obj, candidatePlan: planSpec });
  const snap = await coordinator.compileExecutionPlanFromDecision(db, owner, wsMain.id, { decisionId: dec.decisionId });
  const byKey = Object.fromEntries(snap.operations.map((o) => [o.operationKey, o]));

  // Advance operations to exact target statuses
  await sql(
    `update execution_plan_operations set status = 'confirmed', confirmed_at = now() where id = $1`,
    [byKey["op-confirmed"].id]
  );
  await sql(
    `update execution_plan_operations set status = 'submitted', submitted_at = now(), tx_reference = '0xsub' where id = $1`,
    [byKey["op-submitted"].id]
  );
  await sql(
    `update execution_plan_operations set status = 'reconciliation_required', submitted_at = now(), tx_reference = '0xrec' where id = $1`,
    [byKey["op-recon"].id]
  );
  await sql(
    `update execution_plan_operations set status = 'confirming', submitted_at = now(), tx_reference = '0xconf' where id = $1`,
    [byKey["op-confirming"].id]
  );
  await coordinator.transitionPlanOperationState(db, owner, wsMain.id, byKey["op-awaiting"].id, {
    expectedFence: byKey["op-awaiting"].fence,
    nextStatus: "awaiting_authorization",
  });
  await coordinator.transitionPlanOperationState(db, owner, wsMain.id, byKey["op-authorized"].id, {
    expectedFence: byKey["op-authorized"].fence,
    nextStatus: "authorized",
  });
  await coordinator.transitionPlanOperationState(db, owner, wsMain.id, byKey["op-reserved"].id, {
    expectedFence: byKey["op-reserved"].fence,
    nextStatus: "reserved",
  });
  await coordinator.transitionPlanOperationState(db, owner, wsMain.id, byKey["op-ready"].id, {
    expectedFence: byKey["op-ready"].fence,
    nextStatus: "ready",
  });

  const cancelRes = await coordinator.cancelUnsubmittedPlanOperations(
    db,
    owner,
    wsMain.id,
    snap.plan.id,
    "Abort remaining unsubmitted legs safely"
  );

  assert.deepEqual(
    new Set(cancelRes.cancelledOperationIds),
    new Set([
      byKey["op-planned"].id,
      byKey["op-awaiting"].id,
      byKey["op-authorized"].id,
      byKey["op-reserved"].id,
      byKey["op-ready"].id,
    ])
  );
  assert.deepEqual(
    new Set(cancelRes.skippedSubmittedIds),
    new Set([
      byKey["op-confirmed"].id,
      byKey["op-submitted"].id,
      byKey["op-recon"].id,
      byKey["op-confirming"].id,
    ])
  );

  const after = await coordinator.getExecutionPlanOverview(db, owner, wsMain.id, snap.plan.id);
  const afterByKey = Object.fromEntries(after.operations.map((o) => [o.operationKey, o]));
  assert.equal(afterByKey["op-confirmed"].status, "confirmed");
  assert.equal(afterByKey["op-submitted"].status, "submitted");
  assert.equal(afterByKey["op-recon"].status, "reconciliation_required");
  assert.equal(afterByKey["op-confirming"].status, "confirming");
  assert.equal(afterByKey["op-planned"].status, "cancelled");
  assert.equal(afterByKey["op-awaiting"].status, "cancelled");
  assert.equal(afterByKey["op-authorized"].status, "cancelled");
  assert.equal(afterByKey["op-reserved"].status, "cancelled");
  assert.equal(afterByKey["op-ready"].status, "cancelled");
  assert.equal(after.plan.status, "recovering");

  // Full cancellation when all ops are unsubmitted -> plan moves to 'cancelled'
  const objAllCancel = await createSampleObjective(wsMain.id, "All Unsubmitted Cancel Objective");
  const decAll = await seedStrategyAndDecision({ objective: objAllCancel, candidatePlan: makeSimpleLocalPlan() });
  const snapAll = await coordinator.compileExecutionPlanFromDecision(db, owner, wsMain.id, {
    decisionId: decAll.decisionId,
  });
  const resAll = await coordinator.cancelUnsubmittedPlanOperations(db, owner, wsMain.id, snapAll.plan.id, "Full abort");
  assert.equal(resAll.cancelledOperationIds.length, 1);
  assert.equal(resAll.skippedSubmittedIds.length, 0);
  const afterAll = await coordinator.getExecutionPlanOverview(db, owner, wsMain.id, snapAll.plan.id);
  assert.equal(afterAll.plan.status, "cancelled");
});

test("6. listWorkspaceExecutionPlans and getExecutionPlanOverview enforce workspace isolation and exact capitalSummary accounting", async () => {
  const obj = await createSampleObjective(wsMain.id, "Capital Summary & Isolation Objective");
  const dec = await seedStrategyAndDecision({ objective: obj, candidatePlan: makeSimpleLocalPlan() });
  const snap = await coordinator.compileExecutionPlanFromDecision(db, owner, wsMain.id, { decisionId: dec.decisionId });

  // Seed capital allocations in reserved + released states (committed/in_flight/finalized require execution_id)
  await sql(
    `insert into capital_allocations (workspace_id, wallet_id, network, asset_id, amount, state, objective_id)
     values ($1, $2, 'hedera-mainnet', 'HBAR', 250000000, 'reserved', $3),
            ($1, $2, 'hedera-mainnet', 'HBAR', 100000000, 'released', $3)`,
    [wsMain.id, wHedera.id, obj.id]
  );

  const overview = await coordinator.getExecutionPlanOverview(db, viewer, wsMain.id, snap.plan.id);
  assert.equal(overview.capitalSummary.reserved, "250000000");
  assert.equal(overview.capitalSummary.released, "100000000");
  assert.equal(overview.capitalSummary.committed, "0");
  assert.equal(overview.objectiveSettlement.targetAmount, "50000000");
  assert.equal(overview.objectiveSettlement.confirmedSettled, "10000000");
  assert.equal(overview.objectiveSettlement.remainingShortfall, "40000000");
  assert.equal(overview.objectiveSettlement.completed, false);

  const listedObj = await coordinator.listWorkspaceExecutionPlans(db, viewer, wsMain.id, obj.id);
  assert.equal(listedObj.length, 1);
  assert.equal(listedObj[0].id, snap.plan.id);

  // Other workspace sees 0 plans; intruder is blocked
  const otherPlans = await coordinator.listWorkspaceExecutionPlans(db, owner, wsOther.id);
  assert.equal(otherPlans.length, 0);
  await assert.rejects(
    coordinator.getExecutionPlanOverview(db, owner, wsOther.id, snap.plan.id),
    (err) => err.code === "not_found"
  );
  await assert.rejects(
    coordinator.listWorkspaceExecutionPlans(db, intruder, wsMain.id),
    (err) => err.code === "forbidden"
  );
});
