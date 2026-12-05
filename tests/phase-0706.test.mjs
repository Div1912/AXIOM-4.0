import assert from "node:assert/strict";
import test from "node:test";
import { testDb } from "./helpers/pglite.mjs";
import { loadSource } from "./helpers/test-env.mjs";

const store = await loadSource("src/lib/server/store.ts");
const { reconstructRecoveryState, planObjectiveRecovery } = await loadSource(
  "src/lib/server/intelligence-recovery.ts"
);
const { resolveAssetIdentity } = await loadSource("src/lib/server/world-model-math.ts");
const { HEDERA_NETWORKS, UNICHAIN_NETWORKS } = await loadSource("src/lib/networks.ts");
const { DEFAULT_FINANCIAL_POLICY } = await loadSource("src/lib/workspace-storage.ts");

const { db, sql } = await testDb();
const owner = await store.ensureUser(db, "hedera:testnet:0.0.1001");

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

function makeMeta(overrides = {}) {
  return {
    epistemic: "observed",
    source: "mirror_node",
    observedAt: nowIso,
    freshness: "fresh",
    ageMs: 0,
    verified: true,
    blockOrConsensusRef: "1700000000.000000001",
    ...overrides,
  };
}

function makeLedger(overrides = {}) {
  return {
    asset: HEDERA_USDC,
    walletId: "w-settlement",
    walletAddress: "0.0.1001",
    walletRole: "settlement",
    observedTotal: "0",
    availableCapital: "0",
    reservedCapital: "0",
    committedCapital: "0",
    inFlightCapital: "0",
    finalizedCapital: "0",
    tokenAssociated: true,
    allowances: {},
    meta: makeMeta(),
    ...overrides,
  };
}

function makeWorldSnapshot({
  workspaceId,
  objectiveId,
  policy,
  settlementTotals = {},
  ledgers = [],
  obligations = [],
  objectives = [],
  inconsistencies = [],
  evidenceRecords = [],
  networkAvailability = {},
  capturedAt = nowIso,
}) {
  return {
    snapshotId: `snap-${workspaceId}`,
    revisionHash: "a".repeat(64),
    workspaceId,
    environment: "testnet",
    objectiveId,
    capturedAt,
    policyVersion: policy.version,
    freshness: {
      overall: "fresh",
      staleDomains: [],
    },
    state: {
      snapshotId: `state-${workspaceId}`,
      revisionHash: "b".repeat(64),
      workspaceId,
      environment: "testnet",
      capturedAt,
      settlementNetwork: "hedera-testnet",
      settlementAsset: HEDERA_USDC,
      policy,
      ledgers,
      settlementTotals: {
        observedBalance: "0",
        availableCapital: "0",
        reservedCapital: "0",
        committedCapital: "0",
        inFlightIncomingExcluded: "0",
        finalizedCapital: "0",
        epistemic: "observed",
        ...settlementTotals,
      },
      obligations,
      objectives,
      pendingOperationsCount: 0,
      pendingCrossChainCount: 0,
      activeAuthorizationsCount: 0,
      networkAvailability: {
        "hedera-testnet": { status: "available", detail: "Mirror node healthy" },
        "hedera-mainnet": { status: "available", detail: "Mirror node healthy" },
        "unichain-sepolia": { status: "available", detail: "RPC healthy" },
        "unichain-mainnet": { status: "available", detail: "RPC healthy" },
        ...networkAvailability,
      },
      inconsistencies,
    },
    liquidity: null,
    temporal: {
      workspaceId,
      environment: "testnet",
      objectiveId,
      evaluatedAt: capturedAt,
      deadline: atMin(60),
      timeRemainingSeconds: 3600,
      buckets: {
        currentlyAvailable: settlementTotals.availableCapital ?? "0",
        confirmedFutureCommitments: "0",
        estimatedIncoming: "0",
        conditionalLiquidity: "0",
        uncertainLiquidity: "0",
        unavailableLiquidity: "0",
      },
      currentShortfall: null,
      peakProjectedShortfall: null,
      potentialDeadlineViolation: false,
      timeline: [],
      routeCriticalPaths: [],
      limitations: [],
    },
    evidence: {
      workspaceId,
      environment: "testnet",
      objectiveId,
      evaluatedAt: capturedAt,
      records: evidenceRecords,
      validEvidenceIds: evidenceRecords
        .filter((r) => r.eligibleForNewDecisions && r.currentStatus === "valid")
        .map((r) => r.evidenceId),
      conflictingClaimsDetected: evidenceRecords.some((r) => r.currentStatus === "conflicting"),
      overlapClusters: [],
      invalidatedDependencyCount: evidenceRecords.filter((r) => !r.eligibleForNewDecisions).length,
      evsiInputs: {
        remainingIntelligenceBudgetUsdc: "500000",
        unresolvedUncertaintyDimensions: [],
        eligibleCandidateProviders: [],
      },
      limitations: [],
    },
    risk: null,
    adaptive: {
      workspaceId,
      environment: "testnet",
      evaluatedAt: capturedAt,
      activeCalibrations: [],
      quarantinedObservationCount: 0,
      calibrationVersionMap: {},
      limitations: [],
    },
    dependencies: [],
    limitations: [],
  };
}

function makeObjectiveInput(name, overrides = {}) {
  return {
    name,
    destinationAccountId: "0.0.1001",
    asset: "USDC",
    targetAmount: "100000000",
    deadline: atMin(60),
    constraints: {
      maxExecutionCostUsdc: 3,
      maxIntelligenceBudgetUsdc: 0.5,
      maxCapitalExpenditureUsdc: 150,
      maxSlippageBps: 50,
      minTreasuryReserveUsdc: 0,
      allowCrossChainFunding: true,
      requireHumanApproval: true,
      allowedFundingSources: ["hedera_local", "cross_chain"],
      allowedFundingNetworks: ["hedera", "unichain"],
      allowedFundingAssets: ["USDC"],
      executionRestrictions: "",
    },
    ...overrides,
  };
}

function makeInterpretation(obj, overrides = {}) {
  return {
    objectiveId: obj.id,
    objectiveRevision: "c".repeat(64),
    name: obj.name,
    description: obj.description,
    network: obj.network,
    destinationAccountId: obj.destinationAccountId,
    assetId: obj.assetId,
    targetBalance: obj.targetAmount,
    currentlyAvailable: "0",
    alreadyCovered: "0",
    incrementalShortfall: obj.targetAmount,
    deadline: obj.deadline,
    maxExecutionCostUsdc: obj.maxExecutionCostUsdc,
    maxIntelligenceBudgetUsdc: obj.maxIntelligenceBudgetUsdc,
    maxCapitalExpenditureUsdc: obj.maxCapitalExpenditureUsdc,
    minTreasuryReserveUsdc: obj.minTreasuryReserveUsdc,
    maxSlippageBps: obj.maxSlippageBps,
    allowedFundingSources: ["hedera_local", "cross_chain"],
    allowedFundingNetworks: ["hedera-testnet", "unichain-sepolia"],
    allowedFundingAssets: ["USDC"],
    priority: "balanced",
    ambiguities: [],
    extractedConstraints: {},
    interpretationMode: "deterministic",
    modelId: null,
    summary: obj.name,
    valid: true,
    validationErrors: [],
    ...overrides,
  };
}

function makeCandidateStrategy({
  strategyId = "strat-1",
  label = "Hedera Local Recovery",
  category = "hedera_local",
  fundingMode = "local",
  operations = [
    { kind: "local-swap", network: "hedera-testnet", assetId: HEDERA_USDC.assetId, amount: "50000000" },
  ],
  allocations = [
    { network: "hedera-testnet", assetId: HEDERA_USDC.assetId, amount: "50000000", role: "settlement" },
  ],
  incrementalFundingRequired = "50000000",
  estimatedSettlement = "50000000",
  estimatedCostUsdc = "500000",
  expectedDurationSeconds = 10,
  conservativeDurationSeconds = 20,
  evidenceDependencies = [],
  expiresAt = null,
  feasible = true,
  paretoOptimal = true,
} = {}) {
  return {
    strategyId,
    strategyRevision: `rev-${strategyId}`,
    label,
    category,
    fundingMode,
    allocations,
    operations,
    actionGraph: {
      nodes: [
        {
          actionId: `${strategyId}-n1`,
          kind: operations[0]?.kind === "cross-chain-transfer" ? "transfer_cross_chain" : "execute_local_conversion",
          capabilityId: "cap-1",
          network: operations[0]?.network ?? "hedera-testnet",
          protocol: category === "hedera_local" ? "saucerswap-v2" : "usdt0-oft-v2",
          assetId: operations[0]?.assetId ?? HEDERA_USDC.assetId,
          outputAssetId: HEDERA_USDC.assetId,
          preconditions: [],
          inputs: {
            amount: incrementalFundingRequired,
            assetId: operations[0]?.assetId ?? HEDERA_USDC.assetId,
          },
          outputs: {
            expectedAmount: estimatedSettlement,
            minAmount: estimatedSettlement,
            assetId: HEDERA_USDC.assetId,
          },
          stateTransition: "settle",
          requiredCapitalBaseUnits: incrementalFundingRequired,
          estimatedCostUsdc,
          expectedDurationSeconds,
          conservativeDurationSeconds,
          failureConditions: [],
          dependsOn: [],
          authorizationRequired: true,
          approvedOperationKind: operations[0]?.kind,
          settlementVerification: "mirror_node",
          expiresAt,
        },
      ],
      edges: [],
      criticalPathIds: [`${strategyId}-n1`],
    },
    incrementalFundingRequired,
    estimatedSettlement,
    estimatedCostUsdc,
    expectedDurationSeconds,
    conservativeDurationSeconds,
    evidenceDependencies,
    prerequisites: [],
    paretoOptimal,
    dominatedBy: null,
    tradeoffSummary: label,
    feasible,
    prunedReason: feasible ? null : "pruned",
  };
}

function makePassingVerifier(snapshot, overrides = {}) {
  return ({ strategy, nowIso: verifiedAt }) => ({
    strategyId: strategy.strategyId,
    strategyRevision: strategy.strategyRevision,
    worldRevisionHash: snapshot.revisionHash,
    policyVersion: snapshot.policyVersion,
    evidenceDependencies: strategy.evidenceDependencies,
    verifiedConstraints: ["capital_available", "budget_within_limit", "deadline_feasible"],
    failedConstraints: [],
    recalculatedTotals: {
      requiredCapitalUsdc: strategy.incrementalFundingRequired,
      estimatedSettlement: strategy.estimatedSettlement,
      estimatedCostUsdc: strategy.estimatedCostUsdc,
      shortfallCoveredUsdc: strategy.estimatedSettlement,
      worstCaseDurationSeconds: strategy.conservativeDurationSeconds,
      worstCaseLossUsdc: strategy.estimatedCostUsdc,
    },
    verifiedAt: verifiedAt ?? nowIso,
    executionEligible: true,
    limitations: [],
    ...overrides,
  });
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
      ...policyOverrides,
    },
  });
  const policy = (await store.listPolicyVersions(db, owner, ws.id))[0];
  const wSettlement = (
    await sql(
      "insert into wallets (workspace_id, environment, network, address, role) values ($1, 'testnet', 'hedera-testnet', '0.0.1001', 'settlement') returning id",
      [ws.id]
    )
  ).rows[0].id;
  const wFunding = (
    await sql(
      "insert into wallets (workspace_id, environment, network, address, role) values ($1, 'testnet', 'unichain-sepolia', '0x1111111111111111111111111111111111111111', 'funding') returning id",
      [ws.id]
    )
  ).rows[0].id;
  return { ws, policy, wSettlement, wFunding };
}

test("1. partial settlement recalculates exact remaining shortfall & accounts for sunk cost without double spending", async () => {
  const { ws, policy, wSettlement } = await setupWorkspace("Partial Settlement 0706");
  const obj = await store.createObjective(
    db,
    owner,
    ws.id,
    makeObjectiveInput("Partial Target 100", { targetAmount: "100000000" })
  );

  // Prior full-size strategy (100 USDC) with an active authorization and an execution that settled 40 USDC + spent 1 USDC fee.
  const oldStratId = (
    await sql(
      `insert into strategies
        (workspace_id, objective_id, category, allocations, operations, estimated_settlement, estimated_cost_usdc, estimated_delivery_seconds, verification)
       values ($1, $2, 'hedera_local', $3::jsonb, $4::jsonb, 100000000, 1500000, 20, 'passed')
       returning id`,
      [
        ws.id,
        obj.id,
        JSON.stringify([{ network: "hedera-testnet", assetId: HEDERA_USDC.assetId, amount: "100000000" }]),
        JSON.stringify([{ kind: "local-swap", network: "hedera-testnet", assetId: HEDERA_USDC.assetId, amount: "100000000" }]),
      ]
    )
  ).rows[0].id;

  const authId = (
    await sql(
      `insert into authorizations
        (workspace_id, policy_id, objective_id, strategy_id, approved_operations, max_amount_usdc, authorized_by, reference, expires_at)
       values ($1, $2, $3, $4, array['local-swap'], 100000000, $5, 'auth-partial-1', $6)
       returning id`,
      [ws.id, policy.id, obj.id, oldStratId, owner, atMin(120)]
    )
  ).rows[0].id;

  const execId = (
    await sql(
      `insert into executions
        (workspace_id, objective_id, strategy_id, authorization_id, status, idempotency_key, started_at, finished_at)
       values ($1, $2, $3, $4, 'recovering', 'exec-partial-1', $5, $6)
       returning id`,
      [ws.id, obj.id, oldStratId, authId, atSec(-60), atSec(10)]
    )
  ).rows[0].id;

  // Operation settled 40 USDC AFTER snapshot observation (atSec(-30) snapshot vs atSec(10) confirmation) with 1 USDC fee.
  await sql(
    `insert into execution_operations
      (workspace_id, execution_id, wallet_id, network, sequence, kind, asset_id, amount, fee_asset_id, fee_amount, idempotency_key, transaction_id, status, submitted_at, confirmed_at)
     values ($1, $2, $3, 'hedera-testnet', 0, 'local-swap', $4, 40000000, $4, 1000000, 'op-partial-1', '0.0.1001@1700000010.000', 'confirmed', $5, $6)`,
    [ws.id, execId, wSettlement, HEDERA_USDC.assetId, atSec(-20), atSec(10)]
  );

  // Also record matching verified execution_cost observation to verify zero double-counting of sunkCostUsdc.
  await sql(
    `insert into financial_observations
      (workspace_id, kind, execution_id, network, asset_id, estimated_amount, observed_amount, source, verification, observed_at)
     values ($1, 'execution_cost', $2, 'hedera-testnet', $3, 900000, 1000000, 'execution_receipt', 'verified', $4)`,
    [ws.id, execId, HEDERA_USDC.assetId, atSec(10)]
  );

  // Snapshot taken BEFORE the 40 USDC settled tranche: verified balance = 10 USDC.
  const snapshotBeforeSettlement = makeWorldSnapshot({
    workspaceId: ws.id,
    objectiveId: obj.id,
    policy,
    capturedAt: atSec(-30),
    settlementTotals: {
      observedBalance: "10000000",
      availableCapital: "10000000",
      reservedCapital: "0",
      committedCapital: "0",
    },
    ledgers: [
      makeLedger({
        walletId: wSettlement,
        observedTotal: "10000000",
        availableCapital: "10000000",
        meta: makeMeta({ observedAt: atSec(-30) }),
      }),
    ],
  });

  let plannerInputSeen = null;
  const recoveryPlan = await planObjectiveRecovery(
    db,
    owner,
    ws.id,
    {
      objective: obj,
      policy,
      snapshot: snapshotBeforeSettlement,
      interpretation: makeInterpretation(obj),
      triggers: ["partial_settlement"],
      nowIso: atSec(20),
    },
    {
      plannerFn: ({ interpretation }) => {
        plannerInputSeen = interpretation;
        const partialRecovery = makeCandidateStrategy({
          strategyId: "strat-rem-50",
          label: "Remaining 50 USDC Local Top-Up",
          category: "hedera_local",
          fundingMode: "local",
          incrementalFundingRequired: "50000000",
          estimatedSettlement: "50000000",
          estimatedCostUsdc: "600000",
        });
        return {
          objectiveId: obj.id,
          worldRevisionHash: snapshotBeforeSettlement.revisionHash,
          policyVersion: policy.version,
          incrementalShortfall: interpretation.incrementalShortfall,
          candidates: [partialRecovery],
          paretoSet: [partialRecovery],
          prunedAlternatives: [],
          infeasibilityReasons: [],
          minimumFeasibilityChanges: [],
          searchStats: {
            expandedStates: 2,
            maxStates: 20,
            prunedCount: 0,
            cyclePreventedCount: 0,
            optimalWithinSearchBound: true,
            globallyOptimal: false,
            limitReached: false,
          },
        };
      },
      verifierFn: makePassingVerifier(snapshotBeforeSettlement),
    }
  );

  assert.equal(recoveryPlan.reconstruction.verifiedSettlementBalance, "10000000");
  assert.equal(recoveryPlan.reconstruction.finalizedSettlement, "40000000");
  assert.equal(recoveryPlan.reconstruction.sunkCostUsdc, "1000000");
  assert.equal(recoveryPlan.reconstruction.remainingObjectiveShortfall, "50000000");
  assert.equal(plannerInputSeen.incrementalShortfall, "50000000");
  // Sunk cost 1 USDC deducted from 3 USDC maxExecutionCostUsdc -> 2 USDC remaining budget (never added to target shortfall).
  assert.equal(plannerInputSeen.maxExecutionCostUsdc, "2000000");
  assert.equal(recoveryPlan.recoveryMode, "replan_route");
  assert.equal(recoveryPlan.selectedRecoveryOption?.strategyId, "strat-rem-50");
  assert.ok(recoveryPlan.invalidatedStrategyIds.includes(oldStratId));

  // Verify that when snapshot ALREADY includes the 40 USDC (observedBalance = 50 USDC atSec(15) > confirmedAt atSec(10)),
  // finalizedSettlement does NOT double-count the 40 USDC tranche!
  const snapshotAfterSettlement = makeWorldSnapshot({
    workspaceId: ws.id,
    objectiveId: obj.id,
    policy,
    capturedAt: atSec(15),
    settlementTotals: {
      observedBalance: "50000000",
      availableCapital: "50000000",
    },
    ledgers: [
      makeLedger({
        walletId: wSettlement,
        observedTotal: "50000000",
        availableCapital: "50000000",
        meta: makeMeta({ observedAt: atSec(15) }),
      }),
    ],
  });

  const postSnapshotRecon = await reconstructRecoveryState(
    db,
    owner,
    ws.id,
    obj,
    snapshotAfterSettlement,
    { nowIso: atSec(20) }
  );
  assert.equal(postSnapshotRecon.verifiedSettlementBalance, "50000000");
  assert.equal(postSnapshotRecon.finalizedSettlement, "0");
  assert.equal(postSnapshotRecon.sunkCostUsdc, "1000000");
  assert.equal(postSnapshotRecon.remainingObjectiveShortfall, "50000000");
});

test("2. unknown/timed-out transfer keeps unknownOutcomeTxCount > 0, inFlightCapitalExcluded > 0, and selects wait_settlement", async () => {
  const { ws, policy, wSettlement, wFunding } = await setupWorkspace("Unknown Outcome 0706");
  const obj = await store.createObjective(
    db,
    owner,
    ws.id,
    makeObjectiveInput("Bridge Recovery 100", { targetAmount: "100000000" })
  );

  const stratId = (
    await sql(
      `insert into strategies
        (workspace_id, objective_id, category, allocations, operations, estimated_settlement, estimated_cost_usdc, estimated_delivery_seconds, verification)
       values ($1, $2, 'cross_chain', $3::jsonb, $4::jsonb, 80000000, 1000000, 300, 'passed')
       returning id`,
      [
        ws.id,
        obj.id,
        JSON.stringify([{ network: "unichain-sepolia", assetId: UNICHAIN_USDC.assetId, amount: "81000000" }]),
        JSON.stringify([{ kind: "cross-chain-transfer", network: "unichain-sepolia", assetId: UNICHAIN_USDC.assetId, amount: "81000000" }]),
      ]
    )
  ).rows[0].id;

  const authId = (
    await sql(
      `insert into authorizations
        (workspace_id, policy_id, objective_id, strategy_id, approved_operations, max_amount_usdc, authorized_by, reference, expires_at)
       values ($1, $2, $3, $4, array['cross-chain-transfer'], 85000000, $5, 'auth-unknown-1', $6)
       returning id`,
      [ws.id, policy.id, obj.id, stratId, owner, atMin(120)]
    )
  ).rows[0].id;

  const execId = (
    await sql(
      `insert into executions
        (workspace_id, objective_id, strategy_id, authorization_id, status, idempotency_key, started_at)
       values ($1, $2, $3, $4, 'executing', 'exec-unknown-1', $5)
       returning id`,
      [ws.id, obj.id, stratId, authId, atMin(-25)]
    )
  ).rows[0].id;

  const opId = (
    await sql(
      `insert into execution_operations
        (workspace_id, execution_id, wallet_id, network, sequence, kind, asset_id, amount, idempotency_key, transaction_id, status, submitted_at)
       values ($1, $2, $3, 'unichain-sepolia', 0, 'cross-chain-transfer', $4, 81000000, 'op-unknown-1', '0xabc123', 'submitted', $5)
       returning id`,
      [ws.id, execId, wFunding, UNICHAIN_USDC.assetId, atMin(-25)]
    )
  ).rows[0].id;

  const allocId = (
    await sql(
      `insert into capital_allocations
        (workspace_id, wallet_id, network, asset_id, amount, state, objective_id, execution_id)
       values ($1, $2, 'unichain-sepolia', $3, 81000000, 'in_flight', $4, $5)
       returning id`,
      [ws.id, wFunding, UNICHAIN_USDC.assetId, obj.id, execId]
    )
  ).rows[0].id;

  // Linked transfer timed out & requires reconciliation (80 USDC expected output, never assumed failed!).
  await sql(
    `insert into cross_chain_transfers
      (workspace_id, objective_id, execution_id, operation_id, allocation_id, protocol,
       source_network, destination_network, source_eid, destination_eid,
       source_token, destination_token, sender_address, recipient_address,
       amount_in, min_amount_out, native_fee_wei, source_tx_hash, status, quote_payload, recovery_context, source_confirmed_at)
     values ($1, $2, $3, $4, $5, 'usdt0-oft-v2',
             'unichain-sepolia', 'hedera-testnet', 40362, 40285,
             $6, $7, '0x1111111111111111111111111111111111111111', '0.0.1001',
             81000000, 80000000, 100000000000000, '0xabc123', 'reconciliation_required', $8::jsonb, $9::jsonb, $10)`,
    [
      ws.id,
      obj.id,
      execId,
      opId,
      allocId,
      UNICHAIN_USDC.assetId,
      HEDERA_USDC.assetId,
      JSON.stringify({ estimatedSettlementSeconds: 240 }),
      JSON.stringify({ timedOut: true }),
      atMin(-24),
    ]
  );

  const snapshot = makeWorldSnapshot({
    workspaceId: ws.id,
    objectiveId: obj.id,
    policy,
    settlementTotals: {
      observedBalance: "20000000",
      availableCapital: "20000000",
      inFlightIncomingExcluded: "80000000",
    },
    ledgers: [
      makeLedger({
        walletId: wSettlement,
        observedTotal: "20000000",
        availableCapital: "20000000",
        inFlightCapital: "0",
      }),
    ],
  });

  let plannerCalled = false;
  const plan = await planObjectiveRecovery(
    db,
    owner,
    ws.id,
    {
      objective: obj,
      policy,
      snapshot,
      interpretation: makeInterpretation(obj),
      triggers: ["bridge_delay", "unknown_tx_outcome"],
      nowIso,
    },
    {
      plannerFn: () => {
        plannerCalled = true;
        throw new Error("plannerFn must NOT be called to submit duplicate transfer while unknownOutcomeTxCount > 0");
      },
    }
  );

  assert.equal(plannerCalled, false);
  assert.ok(plan.reconstruction.unknownOutcomeTxCount > 0);
  assert.equal(plan.reconstruction.outstandingTxCount, 1);
  // Deduplicated: 80 USDC minAmountOut (not 80+81+81 = 242 USDC!).
  assert.equal(plan.reconstruction.inFlightCapitalExcluded, "80000000");
  assert.equal(plan.reconstruction.verifiedSettlementBalance, "20000000");
  assert.equal(plan.reconstruction.remainingObjectiveShortfall, "80000000");
  assert.equal(plan.recoveryMode, "wait_settlement");
  assert.equal(plan.selectedRecoveryOption, null);
  assert.ok(plan.actionableGuidance.some((g) => g.toLowerCase().includes("duplicate")));
});

test("3. late incoming capital fulfills remaining target -> reconciledLateArrival: true & cancels/abstains instead of re-running old plan", async () => {
  const { ws, policy, wSettlement } = await setupWorkspace("Late Arrival 0706");
  const obj = await store.createObjective(
    db,
    owner,
    ws.id,
    makeObjectiveInput("Late Capital 100", { targetAmount: "100000000" })
  );

  const oldStratId = (
    await sql(
      `insert into strategies
        (workspace_id, objective_id, category, allocations, operations, estimated_settlement, estimated_cost_usdc, estimated_delivery_seconds, verification)
       values ($1, $2, 'cross_chain', $3::jsonb, $4::jsonb, 100000000, 1200000, 300, 'passed')
       returning id`,
      [
        ws.id,
        obj.id,
        JSON.stringify([{ network: "unichain-sepolia", assetId: UNICHAIN_USDC.assetId, amount: "100000000" }]),
        JSON.stringify([{ kind: "cross-chain-transfer", network: "unichain-sepolia", assetId: UNICHAIN_USDC.assetId, amount: "100000000" }]),
      ]
    )
  ).rows[0].id;

  const authId = (
    await sql(
      `insert into authorizations
        (workspace_id, policy_id, objective_id, strategy_id, approved_operations, max_amount_usdc, authorized_by, reference, expires_at)
       values ($1, $2, $3, $4, array['cross-chain-transfer'], 100000000, $5, 'auth-late-1', $6)
       returning id`,
      [ws.id, policy.id, obj.id, oldStratId, owner, atMin(120)]
    )
  ).rows[0].id;

  const execId = (
    await sql(
      `insert into executions
        (workspace_id, objective_id, strategy_id, authorization_id, status, idempotency_key)
       values ($1, $2, $3, $4, 'pending', 'exec-late-1')
       returning id`,
      [ws.id, obj.id, oldStratId, authId]
    )
  ).rows[0].id;

  await sql(
    `insert into execution_operations
      (workspace_id, execution_id, wallet_id, network, sequence, kind, asset_id, amount, idempotency_key, status)
     values ($1, $2, $3, 'hedera-testnet', 0, 'settlement-transfer', $4, 100000000, 'op-late-1', 'pending')`,
    [ws.id, execId, wSettlement, HEDERA_USDC.assetId]
  );

  // Late external deposit arrived on settlement account -> verified balance is now 105 USDC (>= 100 USDC target).
  const snapshot = makeWorldSnapshot({
    workspaceId: ws.id,
    objectiveId: obj.id,
    policy,
    settlementTotals: {
      observedBalance: "105000000",
      availableCapital: "105000000",
    },
    ledgers: [
      makeLedger({
        walletId: wSettlement,
        observedTotal: "105000000",
        availableCapital: "105000000",
      }),
    ],
  });

  let plannerCalled = false;
  const plan = await planObjectiveRecovery(
    db,
    owner,
    ws.id,
    {
      objective: obj,
      policy,
      snapshot,
      interpretation: makeInterpretation(obj),
      priorStrategies: [
        makeCandidateStrategy({
          strategyId: oldStratId,
          label: "Old Full 100 USDC Cross-Chain Plan",
          category: "cross_chain",
          fundingMode: "external",
          operations: [
            { kind: "cross-chain-transfer", network: "unichain-sepolia", assetId: UNICHAIN_USDC.assetId, amount: "100000000" },
          ],
          incrementalFundingRequired: "100000000",
          estimatedSettlement: "100000000",
        }),
      ],
      triggers: ["new_incoming_capital"],
      persistInvalidations: true,
      nowIso,
    },
    {
      plannerFn: () => {
        plannerCalled = true;
        throw new Error("plannerFn must not run old plan when target is already covered");
      },
    }
  );

  assert.equal(plannerCalled, false);
  assert.equal(plan.reconstruction.remainingObjectiveShortfall, "0");
  assert.equal(plan.reconciledLateArrival, true);
  assert.ok(plan.recoveryMode === "cancel_unsubmitted" || plan.recoveryMode === "safe_abstention");
  assert.equal(plan.selectedRecoveryOption, null);
  assert.ok(plan.invalidatedStrategyIds.includes(oldStratId));
  assert.ok(plan.invalidatedAuthorizationIds.includes(authId));

  const afterRecon = await reconstructRecoveryState(db, owner, ws.id, obj, snapshot, { nowIso });
  assert.deepEqual(afterRecon.activeAuthorizationIds, []);
});

test("4. policy/evidence change invalidates affected prior strategies & authorizations cleanly", async () => {
  const { ws, policy: policyV1, wSettlement } = await setupWorkspace("Policy Evidence 0706");
  const obj = await store.createObjective(
    db,
    owner,
    ws.id,
    makeObjectiveInput("Policy Evidence Target", { targetAmount: "60000000" })
  );

  const providerId = (
    await sql(
      `insert into evidence_providers
        (workspace_id, ens_name, service_category, endpoint, max_price_usdc, revoked_at)
       values ($1, 'oracle-revoked.axiom.eth', 'Liquidity Oracle', 'https://oracle.example', 100000, $2)
       returning id`,
      [ws.id, atSec(-5)]
    )
  ).rows[0].id;

  const revokedEvId = (
    await sql(
      `insert into evidence_records
        (workspace_id, provider_id, objective_id, evidence_type, provenance, content_hash, cost_usdc, acquired_at, expires_at, verification_status, invalidated_at, invalidation_reason)
       values ($1, $2, $3, 'cross_chain_quote_depth', 'oracle-revoked.axiom.eth', $4, 50000, $5, $6, 'valid', $7, 'provider_revoked')
       returning id`,
      [ws.id, providerId, obj.id, "d".repeat(64), atMin(-10), atMin(30), atSec(-5)]
    )
  ).rows[0].id;

  const affectedStratId = (
    await sql(
      `insert into strategies
        (workspace_id, objective_id, category, allocations, operations, estimated_settlement, estimated_cost_usdc, estimated_delivery_seconds, verification)
       values ($1, $2, 'cross_chain', $3::jsonb, $4::jsonb, 60000000, 1200000, 240, 'passed')
       returning id`,
      [
        ws.id,
        obj.id,
        JSON.stringify([{ network: "unichain-sepolia", assetId: UNICHAIN_USDC.assetId, amount: "60000000" }]),
        JSON.stringify([{ kind: "cross-chain-transfer", network: "unichain-sepolia", assetId: UNICHAIN_USDC.assetId, amount: "60000000" }]),
      ]
    )
  ).rows[0].id;

  await sql(
    "insert into strategy_evidence (workspace_id, strategy_id, evidence_id) values ($1, $2, $3)",
    [ws.id, affectedStratId, revokedEvId]
  );

  const authV1Id = (
    await sql(
      `insert into authorizations
        (workspace_id, policy_id, objective_id, strategy_id, approved_operations, max_amount_usdc, authorized_by, reference, expires_at)
       values ($1, $2, $3, $4, array['cross-chain-transfer'], 60000000, $5, 'auth-v1-1', $6)
       returning id`,
      [ws.id, policyV1.id, obj.id, affectedStratId, owner, atMin(120)]
    )
  ).rows[0].id;

  // Policy updated to v2: only hedera network allowed (unichain cross-chain disallowed!).
  await store.createPolicyVersion(db, owner, ws.id, {
    ...DEFAULT_FINANCIAL_POLICY,
    boundAccountId: "0.0.1001",
    minTreasuryReserveUsdc: 0,
    maxPerOperationUsdc: 200,
    maxDailySpendUsdc: 500,
    maxCapitalExpenditureUsdc: 200,
    maxExecutionCostUsdc: 5,
    allowCrossChainFunding: false,
    allowMixedFunding: false,
    allowUniswapSourcing: false,
    allowedExecutionNetworks: ["hedera"],
    allowedOperations: [
      "balance-read",
      "quote-discovery",
      "local-swap",
      "settlement-transfer",
    ],
    requireHumanApproval: true,
  });
  const policyV2 = (await store.listPolicyVersions(db, owner, ws.id))[0];

  const snapshot = makeWorldSnapshot({
    workspaceId: ws.id,
    objectiveId: obj.id,
    policy: policyV1,
    settlementTotals: {
      observedBalance: "0",
      availableCapital: "0",
    },
    ledgers: [
      makeLedger({
        walletId: wSettlement,
        observedTotal: "0",
        availableCapital: "0",
      }),
    ],
    evidenceRecords: [
      {
        evidenceId: revokedEvId,
        providerId,
        providerEns: "oracle-revoked.axiom.eth",
        authenticityVerified: true,
        eligibleForNewDecisions: false,
        validityAtAcquisition: "valid",
        currentStatus: "provider_revoked",
        checks: {
          signature_validity: true,
          approved_provider: true,
          asset_network_match: true,
          timestamp_consistency: true,
          freshness: true,
          completeness: true,
          contextual_relevance: true,
          no_conflicting_claims: true,
          not_duplicate: true,
          provider_not_revoked: false,
        },
        signalType: "cross_chain_quote_depth",
        applicableNetworks: ["unichain-sepolia", "hedera-testnet"],
        applicableAssets: [UNICHAIN_USDC.assetId, HEDERA_USDC.assetId],
        acquiredAt: atMin(-10),
        observedAt: atMin(-10),
        expiresAt: atMin(30),
        costUsdc: "50000",
        contentHash: "d".repeat(64),
        historicalReliability: {
          verifiedSampleSize: 0,
          accurateCount: 0,
          wilson95: null,
          status: "insufficient_data",
        },
        sanitizedClaims: {},
        rejectionReasons: ["provider_revoked"],
      },
    ],
  });

  const hederaCompliantStrat = makeCandidateStrategy({
    strategyId: "strat-hedera-v2",
    label: "Hedera Local Compliant Strategy",
    category: "hedera_local",
    fundingMode: "local",
    operations: [
      { kind: "local-swap", network: "hedera-testnet", assetId: HEDERA_USDC.assetId, amount: "60000000" },
    ],
    allocations: [
      { network: "hedera-testnet", assetId: HEDERA_USDC.assetId, amount: "60000000", role: "settlement" },
    ],
    incrementalFundingRequired: "60000000",
    estimatedSettlement: "60000000",
    estimatedCostUsdc: "300000",
  });
  const staleCrossChainStrat = makeCandidateStrategy({
    strategyId: "strat-cross-stale",
    label: "Stale Cross-Chain Using Revoked Evidence",
    category: "cross_chain",
    fundingMode: "external",
    operations: [
      { kind: "cross-chain-transfer", network: "unichain-sepolia", assetId: UNICHAIN_USDC.assetId, amount: "60000000" },
    ],
    allocations: [
      { network: "unichain-sepolia", assetId: UNICHAIN_USDC.assetId, amount: "60000000", role: "funding" },
    ],
    incrementalFundingRequired: "60000000",
    estimatedSettlement: "60000000",
    evidenceDependencies: [revokedEvId],
  });

  const plan = await planObjectiveRecovery(
    db,
    owner,
    ws.id,
    {
      objective: obj,
      policy: policyV2,
      snapshot,
      interpretation: makeInterpretation(obj),
      priorStrategies: [
        makeCandidateStrategy({
          strategyId: affectedStratId,
          label: "Prior Authorized Cross-Chain Strategy",
          category: "cross_chain",
          fundingMode: "external",
          operations: [
            { kind: "cross-chain-transfer", network: "unichain-sepolia", assetId: UNICHAIN_USDC.assetId, amount: "60000000" },
          ],
          allocations: [
            { network: "unichain-sepolia", assetId: UNICHAIN_USDC.assetId, amount: "60000000", role: "funding" },
          ],
          incrementalFundingRequired: "60000000",
          estimatedSettlement: "60000000",
          evidenceDependencies: [revokedEvId],
        }),
      ],
      triggers: ["policy_changes", "evidence_revocation"],
      persistInvalidations: true,
      nowIso,
    },
    {
      plannerFn: ({ interpretation }) => ({
        objectiveId: obj.id,
        worldRevisionHash: snapshot.revisionHash,
        policyVersion: policyV2.version,
        incrementalShortfall: interpretation.incrementalShortfall,
        candidates: [staleCrossChainStrat, hederaCompliantStrat],
        paretoSet: [staleCrossChainStrat, hederaCompliantStrat],
        prunedAlternatives: [],
        infeasibilityReasons: [],
        minimumFeasibilityChanges: [],
        searchStats: {
          expandedStates: 3,
          maxStates: 20,
          prunedCount: 0,
          cyclePreventedCount: 0,
          optimalWithinSearchBound: true,
          globallyOptimal: false,
          limitReached: false,
        },
      }),
      verifierFn: makePassingVerifier({ ...snapshot, policyVersion: policyV2.version }),
    }
  );

  assert.ok(plan.invalidatedStrategyIds.includes(affectedStratId));
  assert.ok(plan.invalidatedAuthorizationIds.includes(authV1Id));
  assert.equal(plan.selectedRecoveryOption?.strategyId, "strat-hedera-v2");
  assert.equal(plan.recoveryMode, "request_authorization");

  // Confirm DB persisted invalidation of both strategy and authorization.
  const stratRow = (await sql("select verification from strategies where id = $1", [affectedStratId])).rows[0];
  const authRow = (await sql("select revoked_at from authorizations where id = $1", [authV1Id])).rows[0];
  assert.equal(stratRow.verification, "failed");
  assert.ok(authRow.revoked_at !== null);
});

test("5. impossible remaining deadline or exhausted capital returns recoveryMode: 'blocked' with actionable guidance", async () => {
  const { ws, policy, wSettlement } = await setupWorkspace("Blocked Cases 0706");
  const tightObj = await store.createObjective(
    db,
    owner,
    ws.id,
    makeObjectiveInput("Tight Deadline Objective", {
      targetAmount: "50000000",
      deadline: atSec(25),
    })
  );

  const snapshot = makeWorldSnapshot({
    workspaceId: ws.id,
    objectiveId: tightObj.id,
    policy,
    settlementTotals: {
      observedBalance: "0",
      availableCapital: "0",
    },
    ledgers: [
      makeLedger({
        walletId: wSettlement,
        observedTotal: "0",
        availableCapital: "0",
      }),
    ],
  });

  // 5a: Only candidate takes 420s while remaining deadline is 25s -> blocked.
  const slowBridgeStrategy = makeCandidateStrategy({
    strategyId: "strat-too-slow",
    label: "Slow Cross-Chain Bridge",
    category: "cross_chain",
    fundingMode: "external",
    operations: [
      { kind: "cross-chain-transfer", network: "unichain-sepolia", assetId: UNICHAIN_USDC.assetId, amount: "50000000" },
    ],
    allocations: [
      { network: "unichain-sepolia", assetId: UNICHAIN_USDC.assetId, amount: "50000000", role: "funding" },
    ],
    incrementalFundingRequired: "50000000",
    estimatedSettlement: "50000000",
    expectedDurationSeconds: 180,
    conservativeDurationSeconds: 420,
  });

  const deadlineBlocked = await planObjectiveRecovery(
    db,
    owner,
    ws.id,
    {
      objective: tightObj,
      policy,
      snapshot,
      interpretation: makeInterpretation(tightObj),
      triggers: ["reduced_remaining_deadline", "quote_expiration"],
      nowIso,
    },
    {
      plannerFn: ({ interpretation }) => ({
        objectiveId: tightObj.id,
        worldRevisionHash: snapshot.revisionHash,
        policyVersion: policy.version,
        incrementalShortfall: interpretation.incrementalShortfall,
        candidates: [slowBridgeStrategy],
        paretoSet: [slowBridgeStrategy],
        prunedAlternatives: [],
        infeasibilityReasons: [],
        minimumFeasibilityChanges: [],
        searchStats: {
          expandedStates: 1,
          maxStates: 20,
          prunedCount: 0,
          cyclePreventedCount: 0,
          optimalWithinSearchBound: true,
          globallyOptimal: false,
          limitReached: false,
        },
      }),
      verifierFn: makePassingVerifier(snapshot),
    }
  );

  assert.equal(deadlineBlocked.recoveryMode, "blocked");
  assert.equal(deadlineBlocked.selectedRecoveryOption, null);
  assert.ok(deadlineBlocked.blockedReason && deadlineBlocked.blockedReason.length > 0);
  assert.ok(deadlineBlocked.actionableGuidance.length > 0);
  assert.ok(
    deadlineBlocked.actionableGuidance.some((g) => g.toLowerCase().includes("deadline"))
  );

  // 5b: Exhausted capital / planner infeasibility -> blocked with capital guidance.
  const normalObj = await store.createObjective(
    db,
    owner,
    ws.id,
    makeObjectiveInput("Exhausted Capital Objective", {
      targetAmount: "90000000",
      deadline: atMin(45),
    })
  );

  const capitalBlocked = await planObjectiveRecovery(
    db,
    owner,
    ws.id,
    {
      objective: normalObj,
      policy,
      snapshot: { ...snapshot, objectiveId: normalObj.id },
      interpretation: makeInterpretation(normalObj),
      triggers: ["liquidity_deterioration", "increased_fees"],
      nowIso,
    },
    {
      plannerFn: ({ interpretation }) => ({
        objectiveId: normalObj.id,
        worldRevisionHash: snapshot.revisionHash,
        policyVersion: policy.version,
        incrementalShortfall: interpretation.incrementalShortfall,
        candidates: [],
        paretoSet: [],
        prunedAlternatives: [
          { label: "Exhausted Pool", category: "hedera_local", reason: "Insufficient capital across allowed wallets" },
        ],
        infeasibilityReasons: ["Available capital is exhausted across all allowed funding sources."],
        minimumFeasibilityChanges: ["Replenish at least 90000000 USDC base units on eligible wallets."],
        searchStats: {
          expandedStates: 1,
          maxStates: 20,
          prunedCount: 1,
          cyclePreventedCount: 0,
          optimalWithinSearchBound: false,
          globallyOptimal: false,
          limitReached: false,
        },
      }),
    }
  );

  assert.equal(capitalBlocked.recoveryMode, "blocked");
  assert.equal(capitalBlocked.selectedRecoveryOption, null);
  assert.ok(capitalBlocked.blockedReason?.includes("exhausted"));
  assert.ok(capitalBlocked.actionableGuidance.length >= 2);

  // 5c: Missing settlement observation -> null shortfall & fail-closed blocked state.
  const unverifiedSnapshot = makeWorldSnapshot({
    workspaceId: ws.id,
    objectiveId: normalObj.id,
    policy,
    settlementTotals: {
      observedBalance: null,
      availableCapital: null,
      epistemic: "unknown",
    },
  });
  const missingObsPlan = await planObjectiveRecovery(db, owner, ws.id, {
    objective: normalObj,
    policy,
    snapshot: unverifiedSnapshot,
    interpretation: makeInterpretation(normalObj),
    nowIso,
  });
  assert.equal(missingObsPlan.reconstruction.verifiedSettlementBalance, null);
  assert.equal(missingObsPlan.reconstruction.remainingObjectiveShortfall, null);
  assert.equal(missingObsPlan.recoveryMode, "blocked");
  assert.equal(missingObsPlan.reconciledLateArrival, false);
  assert.ok(missingObsPlan.actionableGuidance.length > 0);
});

test("6. non-overlapping partial_local leg executes only uncovered shortfall when in-flight transfer has no unknown outcome", async () => {
  const { ws, policy, wSettlement } = await setupWorkspace("Partial Non-Overlapping 0706");
  const obj = await store.createObjective(
    db,
    owner,
    ws.id,
    makeObjectiveInput("Split Recovery 100", { targetAmount: "100000000" })
  );

  const stratId = (
    await sql(
      `insert into strategies
        (workspace_id, objective_id, category, allocations, operations, estimated_settlement, estimated_cost_usdc, estimated_delivery_seconds, verification)
       values ($1, $2, 'cross_chain', $3::jsonb, $4::jsonb, 60000000, 800000, 240, 'passed')
       returning id`,
      [
        ws.id,
        obj.id,
        JSON.stringify([{ network: "unichain-sepolia", assetId: UNICHAIN_USDC.assetId, amount: "60000000" }]),
        JSON.stringify([{ kind: "cross-chain-transfer", network: "unichain-sepolia", assetId: UNICHAIN_USDC.assetId, amount: "60000000" }]),
      ]
    )
  ).rows[0].id;

  const authId = (
    await sql(
      `insert into authorizations
        (workspace_id, policy_id, objective_id, strategy_id, approved_operations, max_amount_usdc, authorized_by, reference, expires_at)
       values ($1, $2, $3, $4, array['cross-chain-transfer'], 60000000, $5, 'auth-inflight-1', $6)
       returning id`,
      [ws.id, policy.id, obj.id, stratId, owner, atMin(120)]
    )
  ).rows[0].id;

  const execId = (
    await sql(
      `insert into executions
        (workspace_id, objective_id, strategy_id, authorization_id, status, idempotency_key, started_at)
       values ($1, $2, $3, $4, 'executing', 'exec-inflight-1', $5)
       returning id`,
      [ws.id, obj.id, stratId, authId, atSec(-30)]
    )
  ).rows[0].id;

  // Healthy in-flight transfer (ETA 5 min in the future, source confirmed -> unknownOutcomeTxCount === 0) for 60 USDC of 100 USDC target.
  await sql(
    `insert into cross_chain_transfers
      (workspace_id, objective_id, execution_id, protocol,
       source_network, destination_network, source_eid, destination_eid,
       source_token, destination_token, sender_address, recipient_address,
       amount_in, min_amount_out, native_fee_wei, source_tx_hash, status, quote_payload, source_confirmed_at)
     values ($1, $2, $3, 'usdt0-oft-v2',
             'unichain-sepolia', 'hedera-testnet', 40362, 40285,
             $4, $5, '0x1111111111111111111111111111111111111111', '0.0.1001',
             60500000, 60000000, 100000000000000, '0xdef456', 'in_flight', $6::jsonb, $7)`,
    [
      ws.id,
      obj.id,
      execId,
      UNICHAIN_USDC.assetId,
      HEDERA_USDC.assetId,
      JSON.stringify({ etaIso: atMin(5) }),
      atSec(-20),
    ]
  );

  // Also test failed_tx trigger on a separate failed operation + unreserved obligation (10 USDC) + 20 USDC observed -> effective 10 USDC, shortfall 90 USDC, uncovered after 60 in-flight = 30 USDC.
  await sql(
    `insert into obligations
      (workspace_id, network, name, asset_id, amount, destination_account_id, deadline, status)
     values ($1, 'hedera-testnet', 'Payroll', $2, 10000000, '0.0.6001', $3, 'active')`,
    [ws.id, HEDERA_USDC.assetId, atMin(30)]
  );
  await sql(
    `insert into execution_operations
      (workspace_id, execution_id, wallet_id, network, sequence, kind, asset_id, amount, idempotency_key, status)
     values ($1, $2, $3, 'hedera-testnet', 0, 'local-swap', $4, 30000000, 'op-failed-1', 'failed')`,
    [ws.id, execId, wSettlement, HEDERA_USDC.assetId]
  );

  const snapshot = makeWorldSnapshot({
    workspaceId: ws.id,
    objectiveId: obj.id,
    policy,
    settlementTotals: {
      observedBalance: "20000000",
      availableCapital: "20000000",
      inFlightIncomingExcluded: "60000000",
    },
    ledgers: [
      makeLedger({
        walletId: wSettlement,
        observedTotal: "20000000",
        availableCapital: "20000000",
      }),
    ],
  });

  const duplicateFullPlan = makeCandidateStrategy({
    strategyId: "strat-dup-90",
    label: "Duplicate Full 90 USDC Plan",
    category: "cross_chain",
    fundingMode: "external",
    operations: [
      { kind: "cross-chain-transfer", network: "unichain-sepolia", assetId: UNICHAIN_USDC.assetId, amount: "90000000" },
    ],
    allocations: [
      { network: "unichain-sepolia", assetId: UNICHAIN_USDC.assetId, amount: "90000000", role: "funding" },
    ],
    incrementalFundingRequired: "90000000",
    estimatedSettlement: "90000000",
  });

  const safePartialLocal = makeCandidateStrategy({
    strategyId: "strat-partial-30",
    label: "Safe Non-Overlapping 30 USDC Local Leg",
    category: "hedera_local",
    fundingMode: "partial",
    operations: [
      { kind: "local-swap", network: "hedera-testnet", assetId: HEDERA_USDC.assetId, amount: "30000000" },
    ],
    allocations: [
      { network: "hedera-testnet", assetId: HEDERA_USDC.assetId, amount: "30000000", role: "settlement" },
    ],
    incrementalFundingRequired: "30000000",
    estimatedSettlement: "30000000",
    estimatedCostUsdc: "250000",
  });

  let plannerSawShortfall = null;
  const plan = await planObjectiveRecovery(
    db,
    owner,
    ws.id,
    {
      objective: obj,
      policy,
      snapshot,
      interpretation: makeInterpretation(obj),
      triggers: ["provider_unavailability"],
      nowIso,
    },
    {
      plannerFn: ({ interpretation }) => {
        plannerSawShortfall = interpretation.incrementalShortfall;
        return {
          objectiveId: obj.id,
          worldRevisionHash: snapshot.revisionHash,
          policyVersion: policy.version,
          incrementalShortfall: interpretation.incrementalShortfall,
          candidates: [duplicateFullPlan, safePartialLocal],
          paretoSet: [duplicateFullPlan, safePartialLocal],
          prunedAlternatives: [],
          infeasibilityReasons: [],
          minimumFeasibilityChanges: [],
          searchStats: {
            expandedStates: 2,
            maxStates: 20,
            prunedCount: 0,
            cyclePreventedCount: 0,
            optimalWithinSearchBound: true,
            globallyOptimal: false,
            limitReached: false,
          },
        };
      },
      verifierFn: makePassingVerifier(snapshot),
    }
  );

  assert.equal(plan.reconstruction.unknownOutcomeTxCount, 0);
  assert.equal(plan.reconstruction.inFlightCapitalExcluded, "60000000");
  assert.equal(plan.reconstruction.remainingObligationsUsdc, "10000000");
  // 100 target - (20 observed - 10 unreserved obligation) = 90 remaining shortfall; minus 60 in-flight = 30 uncovered!
  assert.equal(plan.reconstruction.remainingObjectiveShortfall, "90000000");
  assert.equal(plannerSawShortfall, "30000000");
  assert.equal(plan.recoveryMode, "partial_local");
  assert.ok(plan.reconstruction.triggers.includes("failed_tx"));
  // Duplicate 90M plan was filtered out because it exceeded the 30M uncovered cap!
  assert.equal(plan.selectedRecoveryOption?.strategyId, "strat-partial-30");
});
