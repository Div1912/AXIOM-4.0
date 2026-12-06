import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { testDb } from "./helpers/pglite.mjs";
import { loadSource } from "./helpers/test-env.mjs";

const store = await loadSource("src/lib/server/store.ts");
const {
  MAX_RECOVERY_REVISIONS,
  handleExecutionRecoveryTrigger,
  handleLateArrivalReconciliation,
} = await loadSource("src/lib/server/execution-recovery.ts");
const { resolveAssetIdentity } = await loadSource("src/lib/server/world-model-math.ts");
const { HEDERA_NETWORKS, UNICHAIN_NETWORKS } = await loadSource("src/lib/networks.ts");
const { DEFAULT_FINANCIAL_POLICY } = await loadSource("src/lib/workspace-storage.ts");

const { db, sql } = await testDb();

const owner = await store.ensureUser(db, "hedera:testnet:0.0.1001");
const viewer = await store.ensureUser(db, "hedera:testnet:0.0.1002");
const intruder = await store.ensureUser(db, "hedera:testnet:0.0.9999");

const HEDERA_USDC = resolveAssetIdentity(
  "hedera-testnet",
  HEDERA_NETWORKS.testnet.usdcAsset.identifier
);
const UNICHAIN_USDC = resolveAssetIdentity(
  "unichain-sepolia",
  UNICHAIN_NETWORKS["unichain-sepolia"].usdcAsset.identifier
);

const baseMs = Date.now();
const nowIso = new Date(baseMs).toISOString();
const atSec = (seconds) => new Date(baseMs + seconds * 1000).toISOString();
const atMin = (minutes) => new Date(baseMs + minutes * 60_000).toISOString();

function emptySearchStats() {
  return {
    expandedStates: 2,
    maxStates: 64,
    prunedCount: 0,
    cyclePreventedCount: 0,
    optimalWithinSearchBound: true,
    globallyOptimal: false,
    limitReached: false,
  };
}

async function setupWorkspace(name, policyOverrides = {}) {
  const ws = await store.createWorkspace(db, owner, {
    name,
    environment: "testnet",
    settlementAccountId: "0.0.1001",
    settlementAsset: "USDC",
    policy: {
      ...DEFAULT_FINANCIAL_POLICY,
      boundAccountId: "0.0.1001",
      minTreasuryReserveUsdc: 0,
      maxPerOperationUsdc: 200,
      maxDailySpendUsdc: 500,
      maxCapitalExpenditureUsdc: 200,
      maxExecutionCostUsdc: 10,
      maxIntelligenceBudgetUsdc: 5,
      maxSlippageBps: 250,
      requireHumanApproval: true,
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
      ...policyOverrides,
    },
  });

  await sql("insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'viewer')", [
    ws.id,
    viewer,
  ]);

  const policy = (await store.listPolicyVersions(db, owner, ws.id))[0];
  const wSettlement = (
    await sql(
      "insert into wallets (workspace_id, environment, network, address, role, ownership_verified_at) values ($1, 'testnet', 'hedera-testnet', '0.0.1001', 'settlement', now()) returning id",
      [ws.id]
    )
  ).rows[0].id;
  const wFunding = (
    await sql(
      "insert into wallets (workspace_id, environment, network, address, role, ownership_verified_at) values ($1, 'testnet', 'unichain-sepolia', '0x1111111111111111111111111111111111111111', 'funding', now()) returning id",
      [ws.id]
    )
  ).rows[0].id;

  return { ws, policy, wSettlement, wFunding };
}

async function seedPlanGraph({
  wsId,
  policy,
  objective,
  category = "cross_chain",
  strategyRev = "rev-0",
  worldRevisionHash = "a".repeat(64),
  confirmedSettled = "0",
  remainingShortfall = objective.targetAmount,
  actualFeesUsdc = "0",
  recoveryBudgetRemainingUsdc = "5000000",
  recoveryRevision = 0,
  status = "executing",
}) {
  const stratId = (
    await sql(
      `insert into strategies (
         workspace_id, objective_id, category, allocations, operations,
         estimated_settlement, estimated_cost_usdc, estimated_delivery_seconds, verification
       ) values ($1, $2, $3, $4::jsonb, $5::jsonb, $6::numeric, 500000, 120, 'passed')
       returning id`,
      [
        wsId,
        objective.id,
        category,
        JSON.stringify([{ network: "unichain-sepolia", assetId: UNICHAIN_USDC.assetId, amount: objective.targetAmount }]),
        JSON.stringify([{ kind: "cross-chain-transfer", network: "unichain-sepolia", assetId: UNICHAIN_USDC.assetId, amount: objective.targetAmount }]),
        objective.targetAmount,
      ]
    )
  ).rows[0].id;

  const decisionId = randomUUID();
  await sql(
    `insert into financial_decisions (
       id, workspace_id, environment, objective_id, run_id, objective_revision, world_revision_hash,
       policy_version, model_version, status, selected_strategy_id, selected_tradeoff_reason,
       revisit_count, verification_passed, execution_eligible, payload
     ) values ($1, $2, 'testnet', $3, null, $4, $5, $6, 'deterministic-symbolic-v1', 'selected', $7, 'Initial plan', 0, true, true, '{}'::jsonb)`,
    [decisionId, wsId, objective.id, "b".repeat(64), worldRevisionHash, policy.version, stratId]
  );

  const planId = (
    await sql(
      `insert into execution_plans (
         workspace_id, environment, objective_id, objective_revision, decision_id,
         strategy_id, strategy_revision, world_revision_hash, policy_version,
         recovery_revision, status, remaining_shortfall, confirmed_settled,
         actual_fees_usdc, recovery_budget_remaining_usdc, expires_at
       ) values ($1, 'testnet', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::numeric, $12::numeric, $13::numeric, $14::numeric, $15::timestamptz)
       returning id`,
      [
        wsId,
        objective.id,
        "b".repeat(64),
        decisionId,
        stratId,
        strategyRev,
        worldRevisionHash,
        policy.version,
        recoveryRevision,
        status,
        remainingShortfall,
        confirmedSettled,
        actualFeesUsdc,
        recoveryBudgetRemainingUsdc,
        atMin(45),
      ]
    )
  ).rows[0].id;

  return { stratId, decisionId, planId };
}

function makeCrossChainCandidate({
  strategyId,
  strategyRevision = "rev-rec-1",
  label,
  walletId,
  amount,
  costUsdc = "500000",
  expiresAt = atMin(45),
  durationSec = 180,
}) {
  const minOut = ((BigInt(amount) * BigInt(9900)) / BigInt(10_000)).toString();
  return {
    strategyId,
    strategyRevision,
    label,
    category: "cross_chain",
    fundingMode: "external",
    allocations: [
      { network: "unichain-sepolia", assetId: UNICHAIN_USDC.assetId, amount, role: "funding" },
    ],
    operations: [
      { kind: "cross-chain-transfer", network: "unichain-sepolia", assetId: UNICHAIN_USDC.assetId, amount },
    ],
    actionGraph: {
      nodes: [
        {
          actionId: `act-cc-${strategyId}`,
          kind: "transfer_cross_chain",
          capabilityId: "cap-usdt0",
          network: "unichain-sepolia",
          protocol: "usdt0-oft-v2",
          assetId: UNICHAIN_USDC.assetId,
          outputAssetId: HEDERA_USDC.assetId,
          preconditions: ["source_balance_available"],
          inputs: { amount, assetId: UNICHAIN_USDC.assetId, walletId },
          outputs: { expectedAmount: amount, minAmount: minOut, assetId: HEDERA_USDC.assetId },
          stateTransition: "bridge_to_settlement",
          requiredCapitalBaseUnits: amount,
          estimatedCostUsdc: costUsdc,
          expectedDurationSeconds: Math.max(30, Math.floor(durationSec / 2)),
          conservativeDurationSeconds: durationSec,
          failureConditions: ["bridge_timeout"],
          dependsOn: [],
          authorizationRequired: true,
          approvedOperationKind: "cross-chain-transfer",
          settlementVerification: "verify_hedera_mirror_balance",
          expiresAt,
        },
      ],
      edges: [],
      criticalPathIds: [`act-cc-${strategyId}`],
    },
    incrementalFundingRequired: amount,
    estimatedSettlement: amount,
    estimatedCostUsdc: costUsdc,
    expectedDurationSeconds: Math.max(30, Math.floor(durationSec / 2)),
    conservativeDurationSeconds: durationSec,
    evidenceDependencies: [],
    prerequisites: [],
    paretoOptimal: true,
    dominatedBy: null,
    tradeoffSummary: label,
    feasible: true,
    prunedReason: null,
  };
}

function makeLocalHbarCandidate({
  strategyId,
  strategyRevision = "rev-local-1",
  label,
  walletId,
  hbarAmount = "25000000000",
  expectedUsdc,
  costUsdc = "400000",
  expiresAt = atMin(45),
  durationSec = 20,
}) {
  const minOut = ((BigInt(expectedUsdc) * BigInt(9900)) / BigInt(10_000)).toString();
  return {
    strategyId,
    strategyRevision,
    label,
    category: "hedera_local",
    fundingMode: "local",
    allocations: [
      { network: "hedera-testnet", assetId: "HBAR", amount: hbarAmount, role: "funding" },
    ],
    operations: [
      { kind: "local-swap", network: "hedera-testnet", assetId: "HBAR", amount: hbarAmount },
    ],
    actionGraph: {
      nodes: [
        {
          actionId: `act-local-${strategyId}`,
          kind: "execute_local_conversion",
          capabilityId: "cap-saucer-v1",
          network: "hedera-testnet",
          protocol: "saucerswap-v1",
          assetId: "HBAR",
          outputAssetId: HEDERA_USDC.assetId,
          preconditions: ["hbar_available"],
          inputs: { amount: hbarAmount, assetId: "HBAR", walletId },
          outputs: { expectedAmount: expectedUsdc, minAmount: minOut, assetId: HEDERA_USDC.assetId },
          stateTransition: "swap_hbar_to_usdc",
          requiredCapitalBaseUnits: hbarAmount,
          estimatedCostUsdc: costUsdc,
          expectedDurationSeconds: Math.max(5, Math.floor(durationSec / 2)),
          conservativeDurationSeconds: durationSec,
          failureConditions: ["slippage_exceeded"],
          dependsOn: [],
          authorizationRequired: true,
          approvedOperationKind: "local-swap",
          settlementVerification: "verify_hedera_mirror_balance",
          expiresAt,
        },
      ],
      edges: [],
      criticalPathIds: [`act-local-${strategyId}`],
    },
    incrementalFundingRequired: expectedUsdc,
    estimatedSettlement: expectedUsdc,
    estimatedCostUsdc: costUsdc,
    expectedDurationSeconds: Math.max(5, Math.floor(durationSec / 2)),
    conservativeDurationSeconds: durationSec,
    evidenceDependencies: [],
    prerequisites: [],
    paretoOptimal: true,
    dominatedBy: null,
    tradeoffSummary: label,
    feasible: true,
    prunedReason: null,
  };
}

test("1. Partial Settlement: 80 USDC target with 55 USDC confirmed targets ONLY 25 USDC and strictly excludes in_flight / reconciliation_required capital", async () => {
  const { ws, policy, wSettlement, wFunding } = await setupWorkspace("Partial Settlement 0805");

  // 55 USDC confirmed settled on Hedera; 40 USDC observed on Unichain with 15 USDC in_flight -> ONLY 25 USDC free!
  await sql(
    `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at)
     values ($1, $2, 'hedera-testnet', $3, 55000000, 'mirror_node', now() - interval '30 seconds'),
            ($1, $2, 'hedera-testnet', 'HBAR', 500000000, 'mirror_node', now() - interval '30 seconds'),
            ($1, $4, 'unichain-sepolia', $5, 40000000, 'rpc', now() - interval '30 seconds')`,
    [ws.id, wSettlement, HEDERA_USDC.assetId, wFunding, UNICHAIN_USDC.assetId]
  );

  // Separate obligation locking 15 USDC in_flight on wFunding so free capital on wFunding is strictly 25 USDC.
  const otherExecId = (
    await sql(
      `insert into obligations (workspace_id, network, name, asset_id, amount, destination_account_id, deadline, status)
       values ($1, 'hedera-testnet', 'Other Obligation', $2, 15000000, '0.0.7007', $3, 'active')
       returning id`,
      [ws.id, HEDERA_USDC.assetId, atMin(120)]
    )
  ).rows[0].id;

  const otherObj = await store.createObjective(db, owner, ws.id, {
    name: "Other Obligation Objective",
    destinationAccountId: "0.0.7007",
    asset: "USDC",
    targetAmount: "15000000",
    deadline: atMin(120),
    constraints: {
      maxExecutionCostUsdc: 5,
      maxIntelligenceBudgetUsdc: 2,
      maxCapitalExpenditureUsdc: 100,
      maxSlippageBps: 250,
      minTreasuryReserveUsdc: 0,
      allowCrossChainFunding: true,
      requireHumanApproval: true,
      allowedFundingSources: ["hedera_local", "cross_chain"],
      allowedFundingNetworks: ["hedera", "unichain"],
      allowedFundingAssets: ["USDC", "HBAR"],
      executionRestrictions: "",
    },
  });
  const otherStratId = (
    await sql(
      `insert into strategies (workspace_id, objective_id, category, allocations, operations, estimated_settlement, estimated_cost_usdc, verification)
       values ($1, $2, 'cross_chain', '[]'::jsonb, '[]'::jsonb, 15000000, 100000, 'passed') returning id`,
      [ws.id, otherObj.id]
    )
  ).rows[0].id;

  const obj = await store.createObjective(db, owner, ws.id, {
    name: "Partial Settlement 80 Target",
    destinationAccountId: "0.0.1001",
    asset: "USDC",
    targetAmount: "80000000",
    deadline: atMin(60),
    constraints: {
      maxExecutionCostUsdc: 10,
      maxIntelligenceBudgetUsdc: 2,
      maxCapitalExpenditureUsdc: 200,
      maxSlippageBps: 250,
      minTreasuryReserveUsdc: 0,
      allowCrossChainFunding: true,
      requireHumanApproval: true,
      allowedFundingSources: ["hedera_local", "cross_chain"],
      allowedFundingNetworks: ["hedera", "unichain"],
      allowedFundingAssets: ["USDC", "HBAR"],
      executionRestrictions: "",
    },
  });

  const { planId } = await seedPlanGraph({
    wsId: ws.id,
    policy,
    objective: obj,
    confirmedSettled: "55000000",
    remainingShortfall: "25000000",
    recoveryBudgetRemainingUsdc: "5000000",
    status: "recovering",
  });

  const otherAuth = (
    await sql(
      `insert into authorizations (workspace_id, policy_id, objective_id, strategy_id, approved_operations, max_amount_usdc, authorized_by, reference, expires_at)
       values ($1, $2, $3, $4, array['cross-chain-transfer'], 15000000, $5, 'auth-inflight-ob', $6)
       returning id`,
      [ws.id, policy.id, otherObj.id, otherStratId, owner, atMin(120)]
    )
  ).rows[0].id;
  const execForAlloc = (
    await sql(
      `insert into executions (workspace_id, objective_id, strategy_id, authorization_id, status, idempotency_key)
       values ($1, $2, $3, $4, 'executing', 'exec-inflight-ob')
       returning id`,
      [ws.id, otherObj.id, otherStratId, otherAuth]
    )
  ).rows[0].id;

  // Lock 15 USDC in_flight on wFunding (and back the obligation so it isn't subtracted from settlement balance).
  const inFlightAllocId = (
    await sql(
      `insert into capital_allocations (workspace_id, wallet_id, network, asset_id, amount, state, obligation_id, execution_id)
       values ($1, $2, 'unichain-sepolia', $3, 15000000, 'in_flight', $4, $5)
       returning id`,
      [ws.id, wFunding, UNICHAIN_USDC.assetId, otherExecId, execForAlloc]
    )
  ).rows[0].id;

  // Unused reserved allocation tied to old unsubmitted op (10 USDC on wFunding).
  const unusedAllocId = (
    await sql(
      `insert into capital_allocations (workspace_id, wallet_id, network, asset_id, amount, state, objective_id)
       values ($1, $2, 'unichain-sepolia', $3, 10000000, 'reserved', $4)
       returning id`,
      [ws.id, wFunding, UNICHAIN_USDC.assetId, obj.id]
    )
  ).rows[0].id;

  // Op 1: already confirmed 55 USDC with 0.5 USDC sunk fee.
  const confirmedOpId = (
    await sql(
      `insert into execution_plan_operations (
         workspace_id, plan_id, operation_key, sequence_order, kind, network, protocol,
         input_asset_id, output_asset_id, input_amount, actual_input_amount, actual_output_amount,
         actual_fee_amount, actual_fee_asset_id, status, submission_count, tx_reference,
         reconciliation_status, confirmed_at
       ) values (
         $1, $2, 'op-settled-55', 0, 'local-swap', 'hedera-testnet', 'saucerswap-v1',
         $3, $3, 55000000, 55000000, 55000000, 500000, $3, 'confirmed', 1, '0.0.1001@1700000001.000',
         'settlement_verified', now() - interval '20 seconds'
       ) returning id`,
      [ws.id, planId, HEDERA_USDC.assetId]
    )
  ).rows[0].id;

  // Op 2: unsubmitted old op targeting 80 USDC.
  const unsubmittedOpId = (
    await sql(
      `insert into execution_plan_operations (
         workspace_id, plan_id, operation_key, sequence_order, kind, network, protocol,
         input_asset_id, output_asset_id, input_amount, allocation_id, status
       ) values (
         $1, $2, 'op-old-unsubmitted-80', 1, 'cross-chain-transfer', 'unichain-sepolia', 'usdt0-oft-v2',
         $3, $4, 80000000, $5, 'ready'
       ) returning id`,
      [ws.id, planId, UNICHAIN_USDC.assetId, HEDERA_USDC.assetId, unusedAllocId]
    )
  ).rows[0].id;

  let seenShortfall = null;
  let seenFundingAvail = null;

  const res = await handleExecutionRecoveryTrigger(db, owner, ws.id, {
    planId,
    trigger: "partial_settlement",
    nowIso,
    plannerDeps: {
      searchFn: ({ snapshot, interpretation }) => {
        seenShortfall = interpretation.incrementalShortfall;
        const fundLedger = snapshot.state.ledgers.find(
          (l) => l.walletId === wFunding && l.asset.assetId === UNICHAIN_USDC.assetId
        );
        seenFundingAvail = fundLedger?.availableCapital ?? null;

        // Candidate A tries to use 30 USDC (which violates in_flight exclusion -> only 25 USDC is free!).
        const oversized30 = makeCrossChainCandidate({
          strategyId: "strat-invalid-30",
          label: "Invalid 30 USDC (would touch in_flight funds)",
          walletId: wFunding,
          amount: "30000000",
        });
        // Candidate B targets strictly 25 USDC (80 - 55 = 25).
        const exact25 = makeCrossChainCandidate({
          strategyId: "strat-valid-25",
          label: "Valid 25 USDC Partial Settlement Recovery",
          walletId: wFunding,
          amount: "25000000",
        });
        return {
          objectiveId: obj.id,
          worldRevisionHash: snapshot.revisionHash,
          policyVersion: policy.version,
          incrementalShortfall: interpretation.incrementalShortfall,
          candidates: [oversized30, exact25],
          paretoSet: [exact25],
          prunedAlternatives: [],
          infeasibilityReasons: [],
          minimumFeasibilityChanges: [],
          searchStats: emptySearchStats(),
        };
      },
    },
  });

  assert.equal(seenShortfall, "25000000", "Recovery planner must target ONLY remaining 25 USDC");
  assert.equal(seenFundingAvail, "25000000", "15 USDC in_flight must stay strictly excluded from free 40 USDC balance");
  assert.equal(res.abstained, false);
  assert.equal(res.remainingShortfall, "25000000");
  assert.equal(res.recoveryBudgetRemaining, "4500000", "0.5 USDC sunk fee deducted from 5 USDC recovery budget");
  assert.deepEqual(res.invalidatedOperationIds, [unsubmittedOpId]);
  assert.deepEqual(res.releasedAllocationIds, [unusedAllocId]);
  assert.ok(res.newDecisionId);
  assert.equal(res.revision.toRevision, 1);

  const opsAfter = (
    await sql("select id, status, input_amount::text as input_amount from execution_plan_operations where plan_id = $1 order by sequence_order asc", [planId])
  ).rows;
  assert.equal(opsAfter.find((o) => o.id === confirmedOpId).status, "confirmed", "confirmed op must stay untouched");
  assert.equal(opsAfter.find((o) => o.id === unsubmittedOpId).status, "cancelled", "old unsubmitted op cancelled");
  const newRecoveryOps = opsAfter.filter((o) => o.id !== confirmedOpId && o.id !== unsubmittedOpId);
  assert.equal(newRecoveryOps.length, 1);
  assert.equal(newRecoveryOps[0].input_amount, "25000000", "compiled recovery op targets ONLY 25 USDC");

  const allocState = (await sql("select state from capital_allocations where id = $1", [inFlightAllocId])).rows[0].state;
  assert.equal(allocState, "in_flight", "in_flight allocation must NEVER be released");

  // Sub-test 1b: reconciliation_required op prevents duplicate spending and pauses waiting settlement.
  const obj2 = await store.createObjective(db, owner, ws.id, {
    name: "Reconciliation Required Exclusion",
    destinationAccountId: "0.0.1001",
    asset: "USDC",
    targetAmount: "80000000",
    deadline: atMin(60),
    constraints: {
      maxExecutionCostUsdc: 10,
      maxIntelligenceBudgetUsdc: 2,
      maxCapitalExpenditureUsdc: 200,
      maxSlippageBps: 250,
      minTreasuryReserveUsdc: 0,
      allowCrossChainFunding: true,
      requireHumanApproval: true,
      allowedFundingSources: ["hedera_local", "cross_chain"],
      allowedFundingNetworks: ["hedera", "unichain"],
      allowedFundingAssets: ["USDC", "HBAR"],
      executionRestrictions: "",
    },
  });
  const { planId: plan2Id } = await seedPlanGraph({
    wsId: ws.id,
    policy,
    objective: obj2,
    confirmedSettled: "55000000",
    remainingShortfall: "25000000",
  });
  const reconOpId = (
    await sql(
      `insert into execution_plan_operations (
         workspace_id, plan_id, operation_key, sequence_order, kind, network, protocol,
         input_asset_id, output_asset_id, input_amount, status, submission_count, tx_reference, reconciliation_status
       ) values (
         $1, $2, 'op-recon-25', 0, 'cross-chain-transfer', 'unichain-sepolia', 'usdt0-oft-v2',
         $3, $4, 25000000, 'reconciliation_required', 1, '0xpending-recon', 'reconciliation_required'
       ) returning id`,
      [ws.id, plan2Id, UNICHAIN_USDC.assetId, HEDERA_USDC.assetId]
    )
  ).rows[0].id;

  const reconRes = await handleExecutionRecoveryTrigger(db, owner, ws.id, {
    planId: plan2Id,
    trigger: "unknown_tx_outcome",
    nowIso,
  });
  assert.equal(reconRes.remainingShortfall, "25000000");
  assert.equal(reconRes.abstained, true);
  assert.equal(reconRes.newPlanStatus, "paused");
  const reconOpAfter = (await sql("select status from execution_plan_operations where id = $1", [reconOpId])).rows[0];
  assert.equal(reconOpAfter.status, "reconciliation_required", "reconciliation_required op must NEVER be touched");
});

test("2. Delayed bridge late arrival reconciles transfer, cancels unsubmitted recovery, releases surplus without overfunding, and preserves tx/attempt history", async () => {
  const { ws, policy, wSettlement, wFunding } = await setupWorkspace("Late Arrival 0805");
  await sql(
    `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at)
     values ($1, $2, 'hedera-testnet', $3, 30000000, 'mirror_node', now() - interval '30 seconds'),
            ($1, $4, 'unichain-sepolia', $5, 120000000, 'rpc', now() - interval '30 seconds')`,
    [ws.id, wSettlement, HEDERA_USDC.assetId, wFunding, UNICHAIN_USDC.assetId]
  );

  const obj = await store.createObjective(db, owner, ws.id, {
    name: "Delayed Bridge Objective 80",
    destinationAccountId: "0.0.1001",
    asset: "USDC",
    targetAmount: "80000000",
    deadline: atMin(60),
    constraints: {
      maxExecutionCostUsdc: 10,
      maxIntelligenceBudgetUsdc: 2,
      maxCapitalExpenditureUsdc: 200,
      maxSlippageBps: 250,
      minTreasuryReserveUsdc: 0,
      allowCrossChainFunding: true,
      requireHumanApproval: true,
      allowedFundingSources: ["hedera_local", "cross_chain"],
      allowedFundingNetworks: ["hedera", "unichain"],
      allowedFundingAssets: ["USDC"],
      executionRestrictions: "",
    },
  });

  const { planId, stratId } = await seedPlanGraph({
    wsId: ws.id,
    policy,
    objective: obj,
    confirmedSettled: "30000000",
    remainingShortfall: "50000000",
    recoveryRevision: 1,
    status: "awaiting_authorization",
  });

  const authId = (
    await sql(
      `insert into authorizations (workspace_id, policy_id, objective_id, strategy_id, approved_operations, max_amount_usdc, authorized_by, reference, expires_at, plan_id)
       values ($1, $2, $3, $4, array['cross-chain-transfer'], 50000000, $5, 'auth-late-1', $6, $7)
       returning id`,
      [ws.id, policy.id, obj.id, stratId, owner, atMin(120), planId]
    )
  ).rows[0].id;
  const execId = (
    await sql(
      `insert into executions (workspace_id, objective_id, strategy_id, authorization_id, status, idempotency_key)
       values ($1, $2, $3, $4, 'recovering', 'exec-late-1')
       returning id`,
      [ws.id, obj.id, stratId, authId]
    )
  ).rows[0].id;

  const allocInFlightBridgeId = (
    await sql(
      `insert into capital_allocations (workspace_id, wallet_id, network, asset_id, amount, state, objective_id, execution_id)
       values ($1, $2, 'unichain-sepolia', $3, 50000000, 'in_flight', $4, $5)
       returning id`,
      [ws.id, wFunding, UNICHAIN_USDC.assetId, obj.id, execId]
    )
  ).rows[0].id;

  const surplusReservedAllocId = (
    await sql(
      `insert into capital_allocations (workspace_id, wallet_id, network, asset_id, amount, state, objective_id)
       values ($1, $2, 'unichain-sepolia', $3, 50000000, 'reserved', $4)
       returning id`,
      [ws.id, wFunding, UNICHAIN_USDC.assetId, obj.id]
    )
  ).rows[0].id;

  // Prior submitted op (for 30 USDC) + immutable submission attempt record that MUST remain preserved.
  const submittedOpId = (
    await sql(
      `insert into execution_plan_operations (
         workspace_id, plan_id, execution_id, operation_key, sequence_order, kind, network, protocol,
         input_asset_id, output_asset_id, input_amount, status, submission_count, tx_reference, submitted_at
       ) values (
         $1, $2, $3, 'op-submitted-prior', 0, 'settlement-transfer', 'hedera-testnet', 'hedera-hts',
         $4, $4, 30000000, 'submitted', 1, '0.0.1001@prior-tx', now() - interval '2 minutes'
       ) returning id`,
      [ws.id, planId, execId, HEDERA_USDC.assetId]
    )
  ).rows[0].id;

  await sql(
    `insert into execution_submission_attempts (
       workspace_id, plan_id, operation_id, attempt_number, mode, signer_account, intent_hash, tx_reference, outcome
     ) values ($1, $2, $3, 1, 'agent', '0.0.1001', $4, '0.0.1001@prior-tx', 'submitted')`,
    [ws.id, planId, submittedOpId, "d".repeat(64)]
  );

  // Unsubmitted recovery op prepared for 50 USDC (would overfund if allowed to run after late arrival).
  const recoveryOpId = (
    await sql(
      `insert into execution_plan_operations (
         workspace_id, plan_id, operation_key, sequence_order, kind, network, protocol,
         input_asset_id, output_asset_id, input_amount, allocation_id, status
       ) values (
         $1, $2, 'rec-r1-0-cc', 1, 'cross-chain-transfer', 'unichain-sepolia', 'usdt0-oft-v2',
         $3, $4, 50000000, $5, 'awaiting_authorization'
       ) returning id`,
      [ws.id, planId, UNICHAIN_USDC.assetId, HEDERA_USDC.assetId, surplusReservedAllocId]
    )
  ).rows[0].id;

  const transferId = (
    await sql(
      `insert into cross_chain_transfers (
         workspace_id, objective_id, execution_id, allocation_id, protocol,
         source_network, destination_network, source_eid, destination_eid,
         source_token, destination_token, sender_address, recipient_address,
         amount_in, min_amount_out, native_fee_wei, source_tx_hash, status
       ) values (
         $1, $2, $3, $4, 'usdt0-oft-v2',
         'unichain-sepolia', 'hedera-testnet', 40362, 40285,
         $5, $6, '0x1111111111111111111111111111111111111111', '0.0.1001',
         50500000, 50000000, 100000000000000, '0xbridge-late-src', 'in_flight'
       ) returning id`,
      [ws.id, obj.id, execId, allocInFlightBridgeId, UNICHAIN_USDC.assetId, HEDERA_USDC.assetId]
    )
  ).rows[0].id;

  const lateRes = await handleLateArrivalReconciliation(db, owner, ws.id, {
    planId,
    arrivedAmount: "50000000",
    arrivedAssetId: HEDERA_USDC.assetId,
    network: "hedera-testnet",
    txReference: "0.0.1001@late-bridge-50",
    sourceTransferId: transferId,
    nowIso,
  });

  assert.equal(lateRes.remainingShortfall, "0");
  assert.equal(lateRes.objectiveCompleted, true);
  assert.equal(lateRes.preventedOverfunding, true);
  assert.deepEqual(lateRes.cancelledRecoveryOps, [recoveryOpId]);
  assert.deepEqual(lateRes.releasedAllocationIds, [surplusReservedAllocId]);

  // Submitted history and attempts must NEVER be reversed or modified.
  const priorOp = (await sql("select status from execution_plan_operations where id = $1", [submittedOpId])).rows[0];
  assert.equal(priorOp.status, "submitted");
  const attempts = (await sql("select outcome, tx_reference from execution_submission_attempts where operation_id = $1", [submittedOpId])).rows;
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].outcome, "submitted");

  const recOp = (await sql("select status from execution_plan_operations where id = $1", [recoveryOpId])).rows[0];
  assert.equal(recOp.status, "cancelled");
  const trRow = (await sql("select status, destination_tx_id from cross_chain_transfers where id = $1", [transferId])).rows[0];
  assert.equal(trRow.status, "settled");
  assert.equal(trRow.destination_tx_id, "0.0.1001@late-bridge-50");
  const allocFinal = (await sql("select state from capital_allocations where id = $1", [allocInFlightBridgeId])).rows[0];
  assert.equal(allocFinal.state, "finalized");
  const allocSurplus = (await sql("select state from capital_allocations where id = $1", [surplusReservedAllocId])).rows[0];
  assert.equal(allocSurplus.state, "released");
  const authRevoked = (await sql("select revoked_at from authorizations where id = $1", [authId])).rows[0];
  assert.ok(authRevoked.revoked_at !== null);
  const objRow = (await sql("select status from objectives where id = $1", [obj.id])).rows[0];
  assert.equal(objRow.status, "completed");

  // Idempotent replay with same txReference must NEVER double-add 50 USDC.
  const replayRes = await handleLateArrivalReconciliation(db, owner, ws.id, {
    planId,
    arrivedAmount: "50000000",
    arrivedAssetId: HEDERA_USDC.assetId,
    network: "hedera-testnet",
    txReference: "0.0.1001@late-bridge-50",
    sourceTransferId: transferId,
    nowIso,
  });
  assert.equal(replayRes.remainingShortfall, "0");
  const planAfterReplay = (await sql("select confirmed_settled::text as confirmed_settled from execution_plans where id = $1", [planId])).rows[0];
  assert.equal(planAfterReplay.confirmed_settled, "80000000");

  // Partial late arrival (30 settled + 25 arrives -> 55 settled, 25 remaining) still cancels oversized 50 recovery op.
  const objPartial = await store.createObjective(db, owner, ws.id, {
    name: "Partial Late Arrival 80",
    destinationAccountId: "0.0.1001",
    asset: "USDC",
    targetAmount: "80000000",
    deadline: atMin(60),
    constraints: {
      maxExecutionCostUsdc: 10,
      maxIntelligenceBudgetUsdc: 2,
      maxCapitalExpenditureUsdc: 200,
      maxSlippageBps: 250,
      minTreasuryReserveUsdc: 0,
      allowCrossChainFunding: true,
      requireHumanApproval: true,
      allowedFundingSources: ["hedera_local", "cross_chain"],
      allowedFundingNetworks: ["hedera", "unichain"],
      allowedFundingAssets: ["USDC"],
      executionRestrictions: "",
    },
  });
  const { planId: p2Id } = await seedPlanGraph({
    wsId: ws.id,
    policy,
    objective: objPartial,
    confirmedSettled: "30000000",
    remainingShortfall: "50000000",
    status: "awaiting_authorization",
  });
  const oversizedAlloc = (
    await sql(
      `insert into capital_allocations (workspace_id, wallet_id, network, asset_id, amount, state, objective_id)
       values ($1, $2, 'unichain-sepolia', $3, 50000000, 'reserved', $4) returning id`,
      [ws.id, wFunding, UNICHAIN_USDC.assetId, objPartial.id]
    )
  ).rows[0].id;
  const oversizedOp = (
    await sql(
      `insert into execution_plan_operations (
         workspace_id, plan_id, operation_key, sequence_order, kind, network, protocol,
         input_asset_id, output_asset_id, input_amount, allocation_id, status
       ) values (
         $1, $2, 'rec-oversized-50', 0, 'cross-chain-transfer', 'unichain-sepolia', 'usdt0-oft-v2',
         $3, $4, 50000000, $5, 'ready'
       ) returning id`,
      [ws.id, p2Id, UNICHAIN_USDC.assetId, HEDERA_USDC.assetId, oversizedAlloc]
    )
  ).rows[0].id;

  const partialLate = await handleLateArrivalReconciliation(db, owner, ws.id, {
    planId: p2Id,
    arrivedAmount: "25000000",
    arrivedAssetId: HEDERA_USDC.assetId,
    network: "hedera-testnet",
    txReference: "0.0.1001@partial-late-25",
    nowIso,
  });
  assert.equal(partialLate.remainingShortfall, "25000000");
  assert.equal(partialLate.objectiveCompleted, false);
  assert.equal(partialLate.preventedOverfunding, true);
  assert.deepEqual(partialLate.cancelledRecoveryOps, [oversizedOp]);
  assert.deepEqual(partialLate.releasedAllocationIds, [oversizedAlloc]);
});

test("3. Scope-changed replanning invalidates old authorization, marks requiresNewAuthorization=true, and never reuses stale auth on new ops", async () => {
  const { ws, policy, wSettlement, wFunding } = await setupWorkspace("Auth Scope 0805");
  await sql(
    `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at, valuation_usd)
     values ($1, $2, 'hedera-testnet', $3, 55000000, 'mirror_node', now() - interval '30 seconds', 55.0),
            ($1, $2, 'hedera-testnet', 'HBAR', 500000000000, 'mirror_node', now() - interval '30 seconds', 500.0),
            ($1, $4, 'unichain-sepolia', $5, 80000000, 'rpc', now() - interval '30 seconds', 80.0)`,
    [ws.id, wSettlement, HEDERA_USDC.assetId, wFunding, UNICHAIN_USDC.assetId]
  );

  const obj = await store.createObjective(db, owner, ws.id, {
    name: "Auth Scope Replan 80",
    destinationAccountId: "0.0.1001",
    asset: "USDC",
    targetAmount: "80000000",
    deadline: atMin(60),
    constraints: {
      maxExecutionCostUsdc: 10,
      maxIntelligenceBudgetUsdc: 2,
      maxCapitalExpenditureUsdc: 200,
      maxSlippageBps: 250,
      minTreasuryReserveUsdc: 0,
      allowCrossChainFunding: true,
      requireHumanApproval: true,
      allowedFundingSources: ["hedera_local", "cross_chain"],
      allowedFundingNetworks: ["hedera", "unichain"],
      allowedFundingAssets: ["USDC", "HBAR"],
      executionRestrictions: "",
    },
  });

  const { planId, stratId } = await seedPlanGraph({
    wsId: ws.id,
    policy,
    objective: obj,
    category: "cross_chain",
    strategyRev: "rev-0-crosschain",
    worldRevisionHash: "c".repeat(64),
    confirmedSettled: "55000000",
    remainingShortfall: "25000000",
  });

  // Old authorization bound to cross-chain 80 USDC / contract usdt0-oft-v2 / rev-0.
  const oldAuthId = (
    await sql(
      `insert into authorizations (
         workspace_id, policy_id, objective_id, strategy_id, approved_operations,
         max_amount_usdc, authorized_by, reference, expires_at,
         plan_id, strategy_revision, world_revision_hash, scope_payload
       ) values (
         $1, $2, $3, $4, array['cross-chain-transfer'],
         80000000, $5, 'auth-old-scope-1', $6,
         $7, 'rev-0-crosschain', $8, $9::jsonb
       ) returning id`,
      [
        ws.id,
        policy.id,
        obj.id,
        stratId,
        owner,
        atMin(120),
        planId,
        "c".repeat(64),
        JSON.stringify({
          approvedContracts: ["usdt0-oft-v2"],
          maxInputAmount: "80000000",
          recoveryRevision: 0,
        }),
      ]
    )
  ).rows[0].id;

  const res = await handleExecutionRecoveryTrigger(db, owner, ws.id, {
    planId,
    trigger: "provider_unavailability",
    reason: "Unichain relayer degraded; switch to Hedera local SaucerSwap V1",
    nowIso,
    plannerDeps: {
      searchFn: ({ snapshot, interpretation }) => {
        const local25 = makeLocalHbarCandidate({
          strategyId: "strat-local-25",
          strategyRevision: "rev-local-25",
          label: "Hedera Local Swap 25 USDC",
          walletId: wSettlement,
          expectedUsdc: "25000000",
        });
        return {
          objectiveId: obj.id,
          worldRevisionHash: snapshot.revisionHash,
          policyVersion: policy.version,
          incrementalShortfall: interpretation.incrementalShortfall,
          candidates: [local25],
          paretoSet: [local25],
          prunedAlternatives: [],
          infeasibilityReasons: [],
          minimumFeasibilityChanges: [],
          searchStats: emptySearchStats(),
        };
      },
    },
  });

  assert.equal(res.abstained, false);
  assert.equal(res.requiresNewAuthorization, true);
  assert.equal(res.newPlanStatus, "awaiting_authorization");

  const oldAuthRow = (await sql("select revoked_at from authorizations where id = $1", [oldAuthId])).rows[0];
  assert.ok(oldAuthRow.revoked_at !== null, "old mismatched authorization must be revoked");

  const newOps = (
    await sql("select status, authorization_id, kind from execution_plan_operations where plan_id = $1", [planId])
  ).rows;
  assert.equal(newOps.length, 1);
  assert.equal(newOps[0].kind, "local-swap");
  assert.equal(newOps[0].status, "awaiting_authorization");
  assert.equal(newOps[0].authorization_id, null, "old authorization must NEVER be attached to new operations");
});

test("4. Bounded recovery exhaustion (MAX_RECOVERY_REVISIONS, zero budget, expired deadline, or cost > budget) triggers safe abstention", async () => {
  const { ws, policy, wSettlement, wFunding } = await setupWorkspace("Bounded Recovery 0805");
  await sql(
    `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at)
     values ($1, $2, 'hedera-testnet', $3, 55000000, 'mirror_node', now() - interval '30 seconds'),
            ($1, $4, 'unichain-sepolia', $5, 80000000, 'rpc', now() - interval '30 seconds')`,
    [ws.id, wSettlement, HEDERA_USDC.assetId, wFunding, UNICHAIN_USDC.assetId]
  );

  // 4a. Max revisions reached (recovery_revision === MAX_RECOVERY_REVISIONS === 5).
  assert.equal(MAX_RECOVERY_REVISIONS, 5);
  const objMaxRev = await store.createObjective(db, owner, ws.id, {
    name: "Max Rev Target",
    destinationAccountId: "0.0.1001",
    asset: "USDC",
    targetAmount: "80000000",
    deadline: atMin(60),
    constraints: {
      maxExecutionCostUsdc: 10,
      maxIntelligenceBudgetUsdc: 2,
      maxCapitalExpenditureUsdc: 200,
      maxSlippageBps: 250,
      minTreasuryReserveUsdc: 0,
      allowCrossChainFunding: true,
      requireHumanApproval: true,
      allowedFundingSources: ["cross_chain"],
      allowedFundingNetworks: ["hedera", "unichain"],
      allowedFundingAssets: ["USDC"],
      executionRestrictions: "",
    },
  });
  const { planId: maxRevPlanId } = await seedPlanGraph({
    wsId: ws.id,
    policy,
    objective: objMaxRev,
    confirmedSettled: "55000000",
    remainingShortfall: "25000000",
    recoveryRevision: MAX_RECOVERY_REVISIONS,
  });
  const unsubMaxRev = (
    await sql(
      `insert into execution_plan_operations (
         workspace_id, plan_id, operation_key, sequence_order, kind, network, protocol,
         input_asset_id, input_amount, status
       ) values ($1, $2, 'op-maxrev-unsub', 0, 'cross-chain-transfer', 'unichain-sepolia', 'usdt0-oft-v2', $3, 25000000, 'ready')
       returning id`,
      [ws.id, maxRevPlanId, UNICHAIN_USDC.assetId]
    )
  ).rows[0].id;

  const maxRevRes = await handleExecutionRecoveryTrigger(db, owner, ws.id, {
    planId: maxRevPlanId,
    trigger: "quote_expiration",
    nowIso,
  });
  assert.equal(maxRevRes.abstained, true);
  assert.equal(maxRevRes.newPlanStatus, "abstained");
  assert.equal(maxRevRes.revision.status, "abstained");
  assert.equal(maxRevRes.newDecisionId, null);
  assert.equal(maxRevRes.requiresNewAuthorization, false);
  assert.deepEqual(maxRevRes.invalidatedOperationIds, [unsubMaxRev]);

  // 4b. Zero recovery budget remaining -> safe abstention.
  const objZeroBudget = await store.createObjective(db, owner, ws.id, {
    name: "Zero Budget Target",
    destinationAccountId: "0.0.1001",
    asset: "USDC",
    targetAmount: "80000000",
    deadline: atMin(60),
    constraints: {
      maxExecutionCostUsdc: 10,
      maxIntelligenceBudgetUsdc: 2,
      maxCapitalExpenditureUsdc: 200,
      maxSlippageBps: 250,
      minTreasuryReserveUsdc: 0,
      allowCrossChainFunding: true,
      requireHumanApproval: true,
      allowedFundingSources: ["cross_chain"],
      allowedFundingNetworks: ["hedera", "unichain"],
      allowedFundingAssets: ["USDC"],
      executionRestrictions: "",
    },
  });
  const { planId: zeroBudgetPlanId } = await seedPlanGraph({
    wsId: ws.id,
    policy,
    objective: objZeroBudget,
    confirmedSettled: "55000000",
    remainingShortfall: "25000000",
    recoveryBudgetRemainingUsdc: "0",
  });
  const zeroBudgetRes = await handleExecutionRecoveryTrigger(db, owner, ws.id, {
    planId: zeroBudgetPlanId,
    trigger: "increased_fees",
    nowIso,
  });
  assert.equal(zeroBudgetRes.abstained, true);
  assert.equal(zeroBudgetRes.newPlanStatus, "abstained");
  assert.equal(zeroBudgetRes.recoveryBudgetRemaining, "0");

  // 4c. Remaining deadline <= 0 -> safe abstention.
  const objPastDeadline = await store.createObjective(db, owner, ws.id, {
    name: "Expired Deadline Target",
    destinationAccountId: "0.0.1001",
    asset: "USDC",
    targetAmount: "80000000",
    deadline: atMin(10),
    constraints: {
      maxExecutionCostUsdc: 10,
      maxIntelligenceBudgetUsdc: 2,
      maxCapitalExpenditureUsdc: 200,
      maxSlippageBps: 250,
      minTreasuryReserveUsdc: 0,
      allowCrossChainFunding: true,
      requireHumanApproval: true,
      allowedFundingSources: ["cross_chain"],
      allowedFundingNetworks: ["hedera", "unichain"],
      allowedFundingAssets: ["USDC"],
      executionRestrictions: "",
    },
  });
  const { planId: expiredDeadlinePlanId } = await seedPlanGraph({
    wsId: ws.id,
    policy,
    objective: objPastDeadline,
    confirmedSettled: "55000000",
    remainingShortfall: "25000000",
    recoveryBudgetRemainingUsdc: "5000000",
  });
  const expiredDeadlineRes = await handleExecutionRecoveryTrigger(db, owner, ws.id, {
    planId: expiredDeadlinePlanId,
    trigger: "reduced_remaining_deadline",
    nowIso: atMin(15),
  });
  assert.equal(expiredDeadlineRes.abstained, true);
  assert.equal(expiredDeadlineRes.newPlanStatus, "abstained");

  // 4d. Candidate recovery option cost (1 USDC) > remaining recovery budget (0.4 USDC) -> blocked/abstained.
  const objOverBudget = await store.createObjective(db, owner, ws.id, {
    name: "Over Recovery Budget Target",
    destinationAccountId: "0.0.1001",
    asset: "USDC",
    targetAmount: "80000000",
    deadline: atMin(60),
    constraints: {
      maxExecutionCostUsdc: 10,
      maxIntelligenceBudgetUsdc: 2,
      maxCapitalExpenditureUsdc: 200,
      maxSlippageBps: 250,
      minTreasuryReserveUsdc: 0,
      allowCrossChainFunding: true,
      requireHumanApproval: true,
      allowedFundingSources: ["cross_chain"],
      allowedFundingNetworks: ["hedera", "unichain"],
      allowedFundingAssets: ["USDC"],
      executionRestrictions: "",
    },
  });
  const { planId: overBudgetPlanId } = await seedPlanGraph({
    wsId: ws.id,
    policy,
    objective: objOverBudget,
    confirmedSettled: "55000000",
    remainingShortfall: "25000000",
    recoveryBudgetRemainingUsdc: "400000",
  });
  const overBudgetRes = await handleExecutionRecoveryTrigger(db, owner, ws.id, {
    planId: overBudgetPlanId,
    trigger: "increased_fees",
    nowIso,
    plannerDeps: {
      searchFn: ({ snapshot, interpretation }) => {
        const pricey = makeCrossChainCandidate({
          strategyId: "strat-pricey-25",
          label: "Expensive 1 USDC Fee Recovery",
          walletId: wFunding,
          amount: "25000000",
          costUsdc: "1000000",
        });
        return {
          objectiveId: objOverBudget.id,
          worldRevisionHash: snapshot.revisionHash,
          policyVersion: policy.version,
          incrementalShortfall: interpretation.incrementalShortfall,
          candidates: [pricey],
          paretoSet: [pricey],
          prunedAlternatives: [],
          infeasibilityReasons: [],
          minimumFeasibilityChanges: [],
          searchStats: emptySearchStats(),
        };
      },
    },
  });
  assert.equal(overBudgetRes.abstained, true);
  assert.equal(overBudgetRes.newPlanStatus, "abstained");
  assert.equal(overBudgetRes.revision.status, "blocked");
});

test("5. Policy violation, Digital Twin quote-expiry failure, and RBAC/workspace isolation fail closed cleanly", async () => {
  const { ws, policy, wSettlement, wFunding } = await setupWorkspace("Policy Abstain 0805");
  await sql(
    `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at)
     values ($1, $2, 'hedera-testnet', $3, 55000000, 'mirror_node', now() - interval '30 seconds'),
            ($1, $4, 'unichain-sepolia', $5, 80000000, 'rpc', now() - interval '30 seconds')`,
    [ws.id, wSettlement, HEDERA_USDC.assetId, wFunding, UNICHAIN_USDC.assetId]
  );

  const obj = await store.createObjective(db, owner, ws.id, {
    name: "Policy Violation Target",
    destinationAccountId: "0.0.1001",
    asset: "USDC",
    targetAmount: "80000000",
    deadline: atMin(60),
    constraints: {
      maxExecutionCostUsdc: 10,
      maxIntelligenceBudgetUsdc: 2,
      maxCapitalExpenditureUsdc: 200,
      maxSlippageBps: 250,
      minTreasuryReserveUsdc: 0,
      allowCrossChainFunding: true,
      requireHumanApproval: true,
      allowedFundingSources: ["cross_chain"],
      allowedFundingNetworks: ["hedera", "unichain"],
      allowedFundingAssets: ["USDC"],
      executionRestrictions: "",
    },
  });
  const { planId } = await seedPlanGraph({
    wsId: ws.id,
    policy,
    objective: obj,
    confirmedSettled: "55000000",
    remainingShortfall: "25000000",
  });

  // 5a. Digital Twin + independent verifier reject an expired-quote recovery candidate.
  const expiredQuoteRes = await handleExecutionRecoveryTrigger(db, owner, ws.id, {
    planId,
    trigger: "quote_expiration",
    nowIso,
    plannerDeps: {
      searchFn: ({ snapshot, interpretation }) => {
        const staleQuote = makeCrossChainCandidate({
          strategyId: "strat-expired-quote",
          label: "Expired Quote Candidate",
          walletId: wFunding,
          amount: "25000000",
          expiresAt: atSec(-5),
        });
        return {
          objectiveId: obj.id,
          worldRevisionHash: snapshot.revisionHash,
          policyVersion: policy.version,
          incrementalShortfall: interpretation.incrementalShortfall,
          candidates: [staleQuote],
          paretoSet: [staleQuote],
          prunedAlternatives: [],
          infeasibilityReasons: [],
          minimumFeasibilityChanges: [],
          searchStats: emptySearchStats(),
        };
      },
    },
  });
  assert.equal(expiredQuoteRes.abstained, true);
  assert.equal(expiredQuoteRes.newPlanStatus, "abstained");
  assert.equal(expiredQuoteRes.revision.status, "blocked");
  assert.ok(Array.isArray(expiredQuoteRes.revision.payload.blockers));
  assert.ok(expiredQuoteRes.revision.payload.blockers.length > 0);

  // 5b. Policy v2 reduces maxPerOperationUsdc below 25 USDC and sets executionPaused=true -> blocks with actionable blockers.
  await store.createPolicyVersion(db, owner, ws.id, {
    ...DEFAULT_FINANCIAL_POLICY,
    boundAccountId: "0.0.1001",
    maxPerOperationUsdc: 10,
    maxDailySpendUsdc: 100,
    maxCapitalExpenditureUsdc: 100,
    maxExecutionCostUsdc: 5,
    executionPaused: true,
    allowCrossChainFunding: false,
    allowedExecutionNetworks: ["hedera"],
    allowedOperations: ["balance-read", "quote-discovery", "local-swap"],
  });

  const policyBlockedRes = await handleExecutionRecoveryTrigger(db, owner, ws.id, {
    planId,
    trigger: "policy_changes",
    nowIso,
    plannerDeps: {
      searchFn: ({ snapshot, interpretation }) => {
        const disallowed = makeCrossChainCandidate({
          strategyId: "strat-policy-violation",
          label: "Disallowed Cross-Chain 25 USDC",
          walletId: wFunding,
          amount: "25000000",
        });
        return {
          objectiveId: obj.id,
          worldRevisionHash: snapshot.revisionHash,
          policyVersion: snapshot.policyVersion,
          incrementalShortfall: interpretation.incrementalShortfall,
          candidates: [disallowed],
          paretoSet: [disallowed],
          prunedAlternatives: [],
          infeasibilityReasons: [],
          minimumFeasibilityChanges: [],
          searchStats: emptySearchStats(),
        };
      },
    },
  });
  assert.equal(policyBlockedRes.abstained, true);
  assert.equal(policyBlockedRes.newPlanStatus, "abstained");
  assert.equal(policyBlockedRes.revision.status, "blocked");
  assert.equal(policyBlockedRes.requiresNewAuthorization, false);
  assert.ok(policyBlockedRes.revision.payload.blockers.length > 0);

  // 5c. RBAC & cross-workspace isolation enforcement.
  await assert.rejects(
    () => handleExecutionRecoveryTrigger(db, viewer, ws.id, { planId, trigger: "failed_tx", nowIso }),
    (err) => err?.code === "forbidden"
  );
  await assert.rejects(
    () =>
      handleLateArrivalReconciliation(db, intruder, ws.id, {
        planId,
        arrivedAmount: "25000000",
        arrivedAssetId: HEDERA_USDC.assetId,
        network: "hedera-testnet",
        txReference: "0.0.1001@unauth",
        nowIso,
      }),
    (err) => err?.code === "forbidden"
  );
});
