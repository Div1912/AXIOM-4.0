import assert from "node:assert/strict";
import test from "node:test";
import { testDb } from "./helpers/pglite.mjs";
import { loadSource } from "./helpers/test-env.mjs";

const store = await loadSource("src/lib/server/store.ts");
const { computeOperationCriticalPath, evaluateTemporalHorizon } = await loadSource(
  "src/lib/server/world-temporal.ts"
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
const HEDERA_HBAR = resolveAssetIdentity("hedera-testnet", "HBAR");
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

function makeLedger(overrides) {
  return {
    asset: HEDERA_USDC,
    walletId: "w-default",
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

function makeStateSnapshot({
  workspaceId,
  policy,
  settlementTotals,
  ledgers = [],
  obligations = [],
  objectives = [],
  inconsistencies = [],
}) {
  return {
    snapshotId: `snap-${workspaceId}`,
    revisionHash: `rev-${workspaceId}`,
    workspaceId,
    environment: "testnet",
    capturedAt: nowIso,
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
    },
    inconsistencies,
  };
}

function makeRouteCandidate(overrides = {}) {
  return {
    routeId: "route-default",
    category: "cross_chain",
    protocols: ["uniswap-v4", "usdt0-oft-v2", "saucerswap-v2"],
    operations: ["uniswap-swap", "cross-chain-transfer", "local-swap"],
    sourceAsset: UNICHAIN_USDC,
    destinationAsset: HEDERA_USDC,
    mode: "exact_input",
    requestedAmount: "50000000",
    spotReferenceOut: "50000000",
    executableAmountIn: "50000000",
    executableExpectedOut: "49500000",
    executableMinOut: "49000000",
    priceImpactBps: 20,
    maxSlippageBps: 50,
    poolReserves: null,
    minimumTransactionAmount: "1000000",
    approvalRequired: false,
    associationSatisfied: true,
    destinationCompatible: true,
    estimatedSettlementSeconds: 200,
    quotedAt: nowIso,
    expiresAt: atMin(15),
    costs: {
      protocolFeeBaseUnits: "50000",
      protocolFeeAsset: UNICHAIN_USDC,
      networkFeeBaseUnits: "100000",
      networkFeeAsset: HEDERA_HBAR,
      bridgeFeeBaseUnits: "150000",
      bridgeFeeAsset: UNICHAIN_USDC,
      totalEstimatedCostUsdc: "200000",
    },
    feasibility: {
      supported: true,
      available: true,
      authorized: true,
      economically_feasible: true,
      temporally_feasible: true,
      recoverable: true,
      unverified: false,
      unavailable: false,
    },
    primaryStatus: "economically_feasible",
    blockers: [],
    epistemic: "estimated",
    ...overrides,
  };
}

function makeObjectiveInput(name, overrides = {}) {
  return {
    name,
    destinationAccountId: "0.0.5005",
    asset: "USDC",
    targetAmount: "50000000",
    deadline: atMin(60),
    constraints: {
      maxExecutionCostUsdc: 2,
      maxIntelligenceBudgetUsdc: 0.5,
      maxCapitalExpenditureUsdc: 100,
      maxSlippageBps: 50,
      minTreasuryReserveUsdc: 10,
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

async function setupWorkspace(name, minTreasuryReserveUsdc = 10) {
  const ws = await store.createWorkspace(db, owner, {
    name,
    environment: "testnet",
    settlementAccountId: "0.0.1001",
    settlementAsset: "USDC",
    policy: {
      ...DEFAULT_FINANCIAL_POLICY,
      boundAccountId: "0.0.1001",
      minTreasuryReserveUsdc,
      allowCrossChainFunding: true,
      allowMixedFunding: true,
      allowUniswapSourcing: true,
      allowedExecutionNetworks: ["hedera", "unichain"],
    },
  });
  const policy = (await store.listPolicyVersions(db, owner, ws.id))[0];
  const wSettlement = (
    await sql(
      "insert into wallets (workspace_id, environment, network, address, role) values ($1, 'testnet', 'hedera-testnet', '0.0.1001', 'settlement') returning id",
      [ws.id]
    )
  ).rows[0].id;
  return { ws, policy, wSettlement };
}

test("1. six-way liquidity bucket separation isolates available, committed, incoming, conditional, uncertain, and unavailable capital", async () => {
  const { ws, policy, wSettlement } = await setupWorkspace("Temporal Buckets 0605");
  const wReadOnly = (
    await sql(
      "insert into wallets (workspace_id, environment, network, address, role) values ($1, 'testnet', 'hedera-testnet', '0.0.1009', 'read_only') returning id",
      [ws.id]
    )
  ).rows[0].id;
  const wFunding = (
    await sql(
      "insert into wallets (workspace_id, environment, network, address, role) values ($1, 'testnet', 'hedera-testnet', '0.0.1008', 'funding') returning id",
      [ws.id]
    )
  ).rows[0].id;

  const obj = await store.createObjective(
    db,
    owner,
    ws.id,
    makeObjectiveInput("Bucket Objective", { targetAmount: "50000000", deadline: atMin(60) })
  );

  // Active obligations: 30 USDC (20 already reserved) + 12 USDC unreserved + 50 USDC post-horizon (excluded).
  const ob1 = (
    await sql(
      "insert into obligations (workspace_id, network, name, asset_id, amount, destination_account_id, deadline, status) values ($1, 'hedera-testnet', 'Vendor 1', $2, 30000000, '0.0.6001', $3, 'active') returning id",
      [ws.id, HEDERA_USDC.assetId, atMin(20)]
    )
  ).rows[0].id;
  await sql(
    "insert into obligations (workspace_id, network, name, asset_id, amount, destination_account_id, deadline, status) values ($1, 'hedera-testnet', 'Vendor 2', $2, 12000000, '0.0.6002', $3, 'active')",
    [ws.id, HEDERA_USDC.assetId, atMin(40)]
  );
  await sql(
    "insert into obligations (workspace_id, network, name, asset_id, amount, destination_account_id, deadline, status) values ($1, 'hedera-testnet', 'Post Horizon', $2, 50000000, '0.0.6003', $3, 'active')",
    [ws.id, HEDERA_USDC.assetId, atMin(120)]
  );

  await sql(
    "insert into capital_allocations (workspace_id, wallet_id, network, asset_id, amount, state, obligation_id) values ($1, $2, 'hedera-testnet', $3, 20000000, 'reserved', $4)",
    [ws.id, wSettlement, HEDERA_USDC.assetId, ob1]
  );

  // Pending incoming bridge transfer (25 USDC) + reconciliation_required transfer (9 USDC uncertain).
  await sql(
    `insert into cross_chain_transfers
      (workspace_id, objective_id, protocol, source_network, destination_network, source_eid, destination_eid,
       source_token, destination_token, sender_address, recipient_address, amount_in, min_amount_out,
       native_fee_wei, status, quote_payload, source_confirmed_at)
     values
      ($1, $2, 'usdt0-oft-v2', 'unichain-sepolia', 'hedera-testnet', 40362, 40285,
       $3, $4, '0x1111111111111111111111111111111111111111', '0.0.1001', 26000000, 25000000,
       '100000000000000', 'in_flight', $5, $6),
      ($1, $2, 'usdt0-oft-v2', 'unichain-sepolia', 'hedera-testnet', 40362, 40285,
       $3, $4, '0x1111111111111111111111111111111111111111', '0.0.1001', 9500000, 9000000,
       '100000000000000', 'reconciliation_required', '{}', $6)`,
    [
      ws.id,
      obj.id,
      UNICHAIN_USDC.assetId,
      HEDERA_USDC.assetId,
      JSON.stringify({ etaIso: atMin(15) }),
      nowIso,
    ]
  );

  // Uncertain x402 payment (3 USDC uncertain).
  const providerId = (
    await sql(
      "insert into evidence_providers (workspace_id, ens_name, service_category, endpoint, max_price_usdc) values ($1, 'buckets.axiom.eth', 'Liquidity Probe', 'https://probe.example', 50000) returning id",
      [ws.id]
    )
  ).rows[0].id;
  await sql(
    `insert into x402_payments
      (workspace_id, provider_id, objective_id, endpoint, scheme, network, asset, amount, pay_to,
       nonce, idempotency_key, status, expires_at)
     values
      ($1, $2, $3, 'https://probe.example/pay', 'exact', 'hedera-testnet', $4, 3000000,
       '0x2222222222222222222222222222222222222222', 'nonce-1', 'idem-1', 'uncertain', $5)`,
    [ws.id, providerId, obj.id, HEDERA_USDC.assetId, atMin(30)]
  );

  const state = makeStateSnapshot({
    workspaceId: ws.id,
    policy,
    settlementTotals: {
      observedBalance: "100000000",
      availableCapital: "80000000",
      reservedCapital: "20000000",
      committedCapital: "0",
    },
    ledgers: [
      makeLedger({
        walletId: wSettlement,
        walletAddress: "0.0.1001",
        walletRole: "settlement",
        observedTotal: "100000000",
        availableCapital: "80000000",
        reservedCapital: "20000000",
      }),
      makeLedger({
        walletId: wReadOnly,
        walletAddress: "0.0.1009",
        walletRole: "read_only",
        observedTotal: "15000000",
        availableCapital: "15000000",
      }),
      makeLedger({
        walletId: wFunding,
        walletAddress: "0.0.1008",
        walletRole: "funding",
        observedTotal: "7000000",
        availableCapital: "7000000",
        meta: makeMeta({ freshness: "stale" }),
      }),
    ],
  });

  const liquidity = {
    workspaceId: ws.id,
    environment: "testnet",
    objectiveId: obj.id,
    evaluatedAt: nowIso,
    targetAsset: HEDERA_USDC,
    requiredAmount: "50000000",
    candidates: [
      makeRouteCandidate({
        routeId: "route-exec",
        executableMinOut: "40000000",
        executableExpectedOut: "40500000",
      }),
      // Spot-only unavailable quote must NEVER inflate conditionalLiquidity.
      makeRouteCandidate({
        routeId: "route-spot-only",
        category: "hedera_local",
        operations: ["local-swap"],
        sourceAsset: HEDERA_HBAR,
        spotReferenceOut: "999999999",
        executableAmountIn: null,
        executableExpectedOut: null,
        executableMinOut: null,
        primaryStatus: "unavailable",
      }),
    ],
    limitations: [],
  };

  const horizon = await evaluateTemporalHorizon(db, owner, ws.id, {
    objectiveId: obj.id,
    state,
    liquidity,
    nowIso,
  });

  assert.deepEqual(horizon.buckets, {
    currentlyAvailable: "80000000",
    confirmedFutureCommitments: "22000000", // (30M - 20M reserved) + 12M within horizon
    estimatedIncoming: "25000000",
    conditionalLiquidity: "40000000",
    uncertainLiquidity: "19000000", // 7M stale ledger + 9M reconciliation_required + 3M uncertain x402
    unavailableLiquidity: "35000000", // 20M settlement reserved + 15M read-only wallet
  });
});

test("2. in-flight incoming cross-chain bridge transfers populate estimatedIncoming and never increase currentlyAvailable or confirmedProjectedAvailable", async () => {
  const { ws, policy, wSettlement } = await setupWorkspace("Temporal InFlight 0605");
  const obj = await store.createObjective(
    db,
    owner,
    ws.id,
    makeObjectiveInput("InFlight Objective", { targetAmount: "70000000", deadline: atMin(30) })
  );
  await sql(
    "insert into obligations (workspace_id, network, name, asset_id, amount, destination_account_id, deadline, status) values ($1, 'hedera-testnet', 'Due Before Deadline', $2, 15000000, '0.0.6010', $3, 'active')",
    [ws.id, HEDERA_USDC.assetId, atMin(20)]
  );
  await sql(
    `insert into cross_chain_transfers
      (workspace_id, objective_id, protocol, source_network, destination_network, source_eid, destination_eid,
       source_token, destination_token, sender_address, recipient_address, amount_in, min_amount_out,
       native_fee_wei, status, quote_payload, source_confirmed_at)
     values
      ($1, $2, 'usdt0-oft-v2', 'unichain-sepolia', 'hedera-testnet', 40362, 40285,
       $3, $4, '0x1111111111111111111111111111111111111111', '0.0.1001', 41000000, 40000000,
       '100000000000000', 'in_flight', $5, $6)`,
    [
      ws.id,
      obj.id,
      UNICHAIN_USDC.assetId,
      HEDERA_USDC.assetId,
      JSON.stringify({ etaIso: atMin(10) }),
      nowIso,
    ]
  );

  const state = makeStateSnapshot({
    workspaceId: ws.id,
    policy,
    settlementTotals: {
      observedBalance: "50000000",
      availableCapital: "50000000",
      inFlightIncomingExcluded: "40000000",
    },
    ledgers: [
      makeLedger({
        walletId: wSettlement,
        observedTotal: "50000000",
        availableCapital: "50000000",
      }),
    ],
  });

  const horizon = await evaluateTemporalHorizon(db, owner, ws.id, {
    objectiveId: obj.id,
    state,
    nowIso,
  });

  assert.equal(horizon.buckets.currentlyAvailable, "50000000");
  assert.equal(horizon.buckets.estimatedIncoming, "40000000");

  const etaPoint = horizon.timeline.find((p) => p.eventKind === "transfer_eta");
  assert.ok(etaPoint, "expected transfer_eta checkpoint on timeline");
  assert.equal(etaPoint.confirmedProjectedAvailable, "50000000");

  for (const pt of horizon.timeline) {
    assert.ok(
      BigInt(pt.confirmedProjectedAvailable) <= BigInt(horizon.buckets.currentlyAvailable),
      `confirmedProjectedAvailable at ${pt.eventKind} must never exceed currentlyAvailable`
    );
  }
  assert.equal(horizon.peakProjectedShortfall, "45000000"); // 15M due + 70M target + 10M reserve - 50M available
  assert.equal(horizon.potentialDeadlineViolation, true);
});

test("3. missing balance (null) stays null on currentlyAvailable and confirmedProjectedAvailable without coercion to 0", async () => {
  const { ws, policy, wSettlement } = await setupWorkspace("Temporal Missing Balance 0605");
  const obj = await store.createObjective(
    db,
    owner,
    ws.id,
    makeObjectiveInput("Missing Balance Objective", { targetAmount: "25000000", deadline: atMin(30) })
  );
  await sql(
    "insert into obligations (workspace_id, network, name, asset_id, amount, destination_account_id, deadline, status) values ($1, 'hedera-testnet', 'Payroll', $2, 10000000, '0.0.6020', $3, 'active')",
    [ws.id, HEDERA_USDC.assetId, atMin(15)]
  );

  const state = makeStateSnapshot({
    workspaceId: ws.id,
    policy,
    settlementTotals: {
      observedBalance: null,
      availableCapital: null,
      epistemic: "unknown",
    },
    ledgers: [
      makeLedger({
        walletId: wSettlement,
        observedTotal: null,
        availableCapital: null,
        meta: makeMeta({
          epistemic: "unknown",
          observedAt: null,
          freshness: "missing",
          ageMs: null,
          verified: false,
          blockOrConsensusRef: null,
        }),
      }),
    ],
  });

  const horizon = await evaluateTemporalHorizon(db, owner, ws.id, {
    objectiveId: obj.id,
    state,
    nowIso,
  });

  assert.equal(horizon.buckets.currentlyAvailable, null);
  assert.equal(horizon.buckets.confirmedFutureCommitments, "10000000");
  assert.equal(horizon.currentShortfall, null);
  assert.equal(horizon.peakProjectedShortfall, null);
  assert.equal(horizon.potentialDeadlineViolation, true);
  assert.ok(horizon.timeline.length >= 3);
  for (const pt of horizon.timeline) {
    assert.equal(pt.confirmedProjectedAvailable, null);
    assert.equal(pt.projectedShortfall, null);
  }
});

test("4. dynamic multi-checkpoint timeline captures intermediate obligation_due, quote_expiry, evidence_expiry, and peakProjectedShortfall", async () => {
  const { ws, policy, wSettlement } = await setupWorkspace("Temporal Timeline 0605");
  const obj = await store.createObjective(
    db,
    owner,
    ws.id,
    makeObjectiveInput("Timeline Objective", { targetAmount: "60000000", deadline: atMin(60) })
  );
  await sql(
    "insert into obligations (workspace_id, network, name, asset_id, amount, destination_account_id, deadline, status) values ($1, 'hedera-testnet', 'Mid-Horizon Invoice', $2, 50000000, '0.0.6030', $3, 'active')",
    [ws.id, HEDERA_USDC.assetId, atMin(15)]
  );

  const state = makeStateSnapshot({
    workspaceId: ws.id,
    policy,
    settlementTotals: {
      observedBalance: "100000000",
      availableCapital: "100000000",
    },
    ledgers: [
      makeLedger({
        walletId: wSettlement,
        observedTotal: "100000000",
        availableCapital: "100000000",
      }),
    ],
  });

  const liquidity = {
    workspaceId: ws.id,
    environment: "testnet",
    objectiveId: obj.id,
    evaluatedAt: nowIso,
    targetAsset: HEDERA_USDC,
    requiredAmount: "20000000",
    candidates: [
      makeRouteCandidate({
        routeId: "route-mid-quote",
        executableMinOut: "25000000",
        executableExpectedOut: "25500000",
        expiresAt: atMin(25),
      }),
    ],
    limitations: [],
  };

  const evidence = {
    workspaceId: ws.id,
    environment: "testnet",
    objectiveId: obj.id,
    evaluatedAt: nowIso,
    records: [
      {
        evidenceId: "ev-mid-1",
        providerId: "prov-1",
        providerEns: "probe.axiom.eth",
        authenticityVerified: true,
        eligibleForNewDecisions: true,
        validityAtAcquisition: "valid",
        currentStatus: "valid",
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
          provider_not_revoked: true,
        },
        signalType: "liquidity_depth",
        applicableNetworks: ["hedera-testnet"],
        applicableAssets: [HEDERA_USDC.key],
        acquiredAt: nowIso,
        observedAt: nowIso,
        expiresAt: atMin(40),
        costUsdc: "20000",
        contentHash: "0xabc",
        historicalReliability: { verifiedSampleSize: 0, accurateCount: 0, wilson95: null, status: "insufficient_data" },
        sanitizedClaims: {},
        rejectionReasons: [],
      },
    ],
    validEvidenceIds: ["ev-mid-1"],
    conflictingClaimsDetected: false,
    overlapClusters: [],
    invalidatedDependencyCount: 0,
    evsiInputs: {
      remainingIntelligenceBudgetUsdc: "480000",
      unresolvedUncertaintyDimensions: [],
      eligibleCandidateProviders: [],
    },
    limitations: [],
  };

  const horizon = await evaluateTemporalHorizon(db, owner, ws.id, {
    objectiveId: obj.id,
    state,
    liquidity,
    evidence,
    nowIso,
  });

  assert.deepEqual(
    horizon.timeline.map((p) => p.eventKind),
    ["now", "obligation_due", "quote_expiry", "evidence_expiry", "objective_deadline"]
  );
  // At now: 60M target + 10M reserve <= 100M available -> currentShortfall = 0.
  assert.equal(horizon.currentShortfall, "0");
  // After 50M obligation at +15m: 50M + 60M + 10M - 100M = 20M peakProjectedShortfall.
  assert.equal(horizon.peakProjectedShortfall, "20000000");

  const obPt = horizon.timeline[1];
  assert.equal(obPt.confirmedProjectedAvailable, "50000000");
  assert.equal(obPt.cumulativeCommitmentsDue, "50000000");

  const quotePt = horizon.timeline[2];
  assert.deepEqual(quotePt.expiredQuoteIds, ["route-mid-quote"]);
  assert.deepEqual(quotePt.expiredEvidenceIds, []);

  const evPt = horizon.timeline[3];
  assert.deepEqual(evPt.expiredQuoteIds, ["route-mid-quote"]);
  assert.deepEqual(evPt.expiredEvidenceIds, ["ev-mid-1"]);
});

test("5. DAG critical-path computation avoids double-counting parallel prep, accumulates sequential legs, and rejects infeasible conservative bridge delay", async () => {
  const fixedNow = "2026-12-01T12:00:00.000Z";
  const fixedDeadline = "2026-12-01T12:06:00.000Z"; // 360 seconds remaining

  const cp = computeOperationCriticalPath({
    routeId: "route-dag-oft",
    nowIso: fixedNow,
    deadlineIso: fixedDeadline,
    nodes: [
      {
        nodeId: "prep_approval",
        label: "Approve ERC20 spend",
        dependsOn: [],
        expectedSeconds: 20,
        conservativeSeconds: 40,
      },
      {
        nodeId: "prep_association",
        label: "Associate HTS token",
        dependsOn: [],
        expectedSeconds: 10,
        conservativeSeconds: 25,
      },
      {
        nodeId: "source_swap",
        label: "Uniswap v4 source swap",
        dependsOn: ["prep_approval", "prep_association"],
        expectedSeconds: 15,
        conservativeSeconds: 30,
      },
      {
        nodeId: "bridge_usdt0_oft",
        label: "USDT0 OFT v2 bridge",
        dependsOn: ["source_swap"],
        expectedSeconds: 180,
        conservativeSeconds: 420,
      },
      {
        nodeId: "saucerswap_v2",
        label: "SaucerSwap V2 settlement swap",
        dependsOn: ["bridge_usdt0_oft"],
        expectedSeconds: 10,
        conservativeSeconds: 20,
      },
    ],
  });

  // Parallel prep takes max(20,10)=20 expected and max(40,25)=40 conservative; sequential legs sum.
  assert.equal(cp.expectedCriticalPathSeconds, 225);
  assert.equal(cp.conservativeCriticalPathSeconds, 510);
  assert.equal(cp.remainingTimeSeconds, 360);
  assert.equal(cp.expectedRemainingSlackSeconds, 135);
  assert.equal(cp.conservativeRemainingSlackSeconds, -150);
  assert.equal(cp.temporallyFeasibleExpected, true);
  assert.equal(cp.temporallyFeasibleConservative, false);
  assert.equal(cp.latestSafeStartAt, "2026-12-01T11:57:30.000Z");
  assert.deepEqual(cp.criticalNodeIds, [
    "prep_approval",
    "source_swap",
    "bridge_usdt0_oft",
    "saucerswap_v2",
  ]);

  // Verify end-to-end route assessment via evaluateTemporalHorizon when expected fits 300s but conservative (420s) does not.
  const { ws, policy, wSettlement } = await setupWorkspace("Temporal Critical Path 0605");
  const obj = await store.createObjective(
    db,
    owner,
    ws.id,
    makeObjectiveInput("Tight Deadline Bridge", { targetAmount: "100000000", deadline: atSec(300) })
  );
  const state = makeStateSnapshot({
    workspaceId: ws.id,
    policy,
    settlementTotals: { observedBalance: "40000000", availableCapital: "40000000" },
    ledgers: [makeLedger({ walletId: wSettlement, observedTotal: "40000000", availableCapital: "40000000" })],
  });
  const liquidity = {
    workspaceId: ws.id,
    environment: "testnet",
    objectiveId: obj.id,
    evaluatedAt: nowIso,
    targetAsset: HEDERA_USDC,
    requiredAmount: "70000000",
    candidates: [
      makeRouteCandidate({
        routeId: "route-bridge-oft",
        approvalRequired: true,
        associationSatisfied: false,
        estimatedSettlementSeconds: 210,
        executableMinOut: "80000000",
        executableExpectedOut: "81000000",
        expiresAt: atMin(30),
      }),
    ],
    limitations: [],
  };

  const horizon = await evaluateTemporalHorizon(db, owner, ws.id, {
    objectiveId: obj.id,
    state,
    liquidity,
    nowIso,
  });
  const assessed = horizon.routeCriticalPaths.find((r) => r.routeId === "route-bridge-oft");
  assert.ok(assessed);
  assert.equal(assessed.expectedCriticalPathSeconds, 210);
  assert.equal(assessed.conservativeCriticalPathSeconds, 420);
  assert.equal(assessed.temporallyFeasibleExpected, true);
  assert.equal(assessed.temporallyFeasibleConservative, false);
  assert.equal(
    assessed.latestSafeStartAt,
    new Date(Date.parse(obj.deadline) - 420 * 1000).toISOString()
  );
  assert.equal(horizon.potentialDeadlineViolation, true);
});

test("6. quotes or evidence expiring before scheduled future step execution are flagged in expiredInputsAtExecution", async () => {
  const fixedNow = "2026-12-01T12:00:00.000Z";
  const fixedDeadline = "2026-12-01T12:30:00.000Z"; // 1800s slack

  const cp = computeOperationCriticalPath({
    routeId: "route-expiring-inputs",
    nowIso: fixedNow,
    deadlineIso: fixedDeadline,
    nodes: [
      {
        nodeId: "leg_source_swap",
        label: "Source swap",
        dependsOn: [],
        expectedSeconds: 15,
        conservativeSeconds: 30,
      },
      {
        nodeId: "leg_bridge",
        label: "Bridge transfer",
        dependsOn: ["leg_source_swap"],
        expectedSeconds: 180,
        conservativeSeconds: 420,
      },
      {
        nodeId: "leg_dest_swap",
        label: "Destination swap (quote expires at +240s)",
        dependsOn: ["leg_bridge"],
        expectedSeconds: 10,
        conservativeSeconds: 20,
        expiresAt: "2026-12-01T12:04:00.000Z", // > +195s expected start, < +450s conservative start
      },
      {
        nodeId: "evidence_gate",
        label: "Evidence validity (+120s)",
        dependsOn: ["leg_bridge"],
        expectedSeconds: 0,
        conservativeSeconds: 0,
        expiresAt: "2026-12-01T12:02:00.000Z", // < +195s expected start and < +450s conservative start
      },
    ],
  });

  assert.equal(cp.conservativeRemainingSlackSeconds, 1330);
  assert.equal(cp.temporallyFeasibleExpected, false);
  assert.equal(cp.temporallyFeasibleConservative, false);
  assert.deepEqual(new Set(cp.expiredInputsAtExecution), new Set(["evidence_gate", "leg_dest_swap"]));

  // Verify end-to-end via evaluateTemporalHorizon: valid at now, yet expires before downstream step starts.
  const { ws, policy, wSettlement } = await setupWorkspace("Temporal Expiring Inputs 0605");
  const obj = await store.createObjective(
    db,
    owner,
    ws.id,
    makeObjectiveInput("Expiring Quote Objective", { targetAmount: "50000000", deadline: atMin(30) })
  );
  const state = makeStateSnapshot({
    workspaceId: ws.id,
    policy,
    settlementTotals: { observedBalance: "20000000", availableCapital: "20000000" },
    ledgers: [makeLedger({ walletId: wSettlement, observedTotal: "20000000", availableCapital: "20000000" })],
  });
  const liquidity = {
    workspaceId: ws.id,
    environment: "testnet",
    objectiveId: obj.id,
    evaluatedAt: nowIso,
    targetAsset: HEDERA_USDC,
    requiredAmount: "40000000",
    candidates: [
      makeRouteCandidate({
        routeId: "route-expiring-quote",
        estimatedSettlementSeconds: 220,
        expiresAt: atSec(120), // valid at now, expires before op:2:local-swap conservative start
      }),
    ],
    limitations: [],
  };
  const evidence = {
    workspaceId: ws.id,
    environment: "testnet",
    objectiveId: obj.id,
    evaluatedAt: nowIso,
    records: [
      {
        evidenceId: "ev-expiring-before-swap",
        providerId: "prov-2",
        providerEns: "depth.axiom.eth",
        authenticityVerified: true,
        eligibleForNewDecisions: true,
        validityAtAcquisition: "valid",
        currentStatus: "valid",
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
          provider_not_revoked: true,
        },
        signalType: "pool_depth",
        applicableNetworks: ["hedera-testnet"],
        applicableAssets: [HEDERA_USDC.key],
        acquiredAt: nowIso,
        observedAt: nowIso,
        expiresAt: atSec(90),
        costUsdc: "20000",
        contentHash: "0xdef",
        historicalReliability: { verifiedSampleSize: 0, accurateCount: 0, wilson95: null, status: "insufficient_data" },
        sanitizedClaims: {},
        rejectionReasons: [],
      },
    ],
    validEvidenceIds: ["ev-expiring-before-swap"],
    conflictingClaimsDetected: false,
    overlapClusters: [],
    invalidatedDependencyCount: 0,
    evsiInputs: {
      remainingIntelligenceBudgetUsdc: "480000",
      unresolvedUncertaintyDimensions: [],
      eligibleCandidateProviders: [],
    },
    limitations: [],
  };

  const horizon = await evaluateTemporalHorizon(db, owner, ws.id, {
    objectiveId: obj.id,
    state,
    liquidity,
    evidence,
    nowIso,
  });

  assert.equal(horizon.buckets.conditionalLiquidity, "49000000");
  const routeCp = horizon.routeCriticalPaths.find((r) => r.routeId === "route-expiring-quote");
  assert.ok(routeCp);
  assert.ok(routeCp.conservativeRemainingSlackSeconds > 0);
  assert.equal(routeCp.temporallyFeasibleConservative, false);
  assert.ok(routeCp.expiredInputsAtExecution.includes("route-expiring-quote"));
  assert.ok(routeCp.expiredInputsAtExecution.includes("ev-expiring-before-swap"));
});
