import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { REPO_ROOT, loadSource } from "./helpers/test-env.mjs";
import { testDb } from "./helpers/pglite.mjs";
import { MAINNET_ASSET_IDS } from "./fixtures/unseen-objectives-0905.mjs";
import {
  BENCHMARK_SCENARIOS,
  CONFIG_IDS,
  MODULE_ABLATIONS,
  REACT_HARNESS_TOOLS,
  runFullBenchmarkSuite,
  runSinglePassReactConfigB,
} from "./fixtures/benchmark-0906.mjs";

const RESULTS_PATH = path.resolve(
  REPO_ROOT,
  "tests/fixtures/benchmark-results-0906.json"
);

// Single cached execution of the 32-scenario, 11-config benchmark suite across test blocks
let cachedSuitePromise = null;
function getLiveBenchmarkReport() {
  if (!cachedSuitePromise) {
    cachedSuitePromise = runFullBenchmarkSuite();
  }
  return cachedSuitePromise;
}

function parseUsdMicros(str) {
  const s = String(str).trim();
  const neg = s.startsWith("-");
  const clean = neg ? s.slice(1) : s;
  const [w, f = ""] = clean.split(".");
  const val = BigInt(w || "0") * 1_000_000n + BigInt((f + "000000").slice(0, 6));
  return neg ? -val : val;
}

function formatMicrosUsd(m) {
  const neg = m < 0n;
  const abs = neg ? -m : m;
  return `${neg ? "-" : ""}${abs / 1_000_000n}.${String(abs % 1_000_000n).padStart(6, "0")}`;
}

function independentLinearQuantile(sorted, q) {
  if (sorted.length === 1) return sorted[0];
  const idx = (sorted.length - 1) * q;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

// Independent BigInt DP Wilcoxon signed-rank exact p-value (handles arbitrary N without 1 << m overflow)
function independentWilcoxonExactP(deltas) {
  const nz = deltas.filter((d) => d !== 0);
  const m = nz.length;
  if (m === 0) return 1;
  const ranked = nz
    .map((d) => ({ sign: d > 0 ? 1 : -1, abs: Math.abs(d) }))
    .sort((a, b) => a.abs - b.abs);
  let i = 0;
  while (i < m) {
    let j = i;
    while (j + 1 < m && ranked[j + 1].abs === ranked[i].abs) j++;
    const avg = (i + 1 + j + 1) / 2;
    for (let k = i; k <= j; k++) ranked[k].rank = avg;
    i = j + 1;
  }
  const wPlus = ranked.reduce((a, r) => a + (r.sign > 0 ? r.rank : 0), 0);
  const wMinus = ranked.reduce((a, r) => a + (r.sign < 0 ? r.rank : 0), 0);
  const wObs2 = Math.round(Math.min(wPlus, wMinus) * 2);

  const doubled = ranked.map((r) => Math.round(r.rank * 2));
  const total2 = doubled.reduce((a, b) => a + b, 0);
  const dp = new Array(total2 + 1).fill(0n);
  dp[0] = 1n;
  for (const r2 of doubled) {
    for (let s = total2; s >= r2; s--) dp[s] += dp[s - r2];
  }
  let extreme = 0n;
  for (let s = 0; s <= total2; s++) {
    if (Math.min(s, total2 - s) <= wObs2) extreme += dp[s];
  }
  const totalSubsets = 1n << BigInt(m);
  return Math.min(1, Number((extreme * 1_000_000_000_000n) / totalSubsets) / 1e12);
}

function independentSignP(wins, losses) {
  const m = wins + losses;
  if (m === 0) return 1;
  const kMax = Math.min(wins, losses);
  const comb = (n, k) => {
    let r = 1n;
    for (let i = 1n; i <= BigInt(k); i++) {
      r = (r * (BigInt(n) - i + 1n)) / i;
    }
    return r;
  };
  let sum = 0n;
  for (let k = 0; k <= kMax; k++) sum += comb(m, k);
  const total = 1n << BigInt(m);
  const twoSided = sum * 2n;
  const clamped = twoSided > total ? total : twoSided;
  return Math.min(1, Number((clamped * 1_000_000_000_000n) / total) / 1e12);
}

function independentPermP(deltas) {
  const nz = deltas.filter((d) => d !== 0);
  const m = nz.length;
  if (m === 0) return 1;
  const obsAbs = Math.abs(nz.reduce((a, b) => a + b, 0));
  if (m <= 20) {
    let hits = 0;
    const limit = 1 << m;
    for (let mask = 0; mask < limit; mask++) {
      let acc = 0;
      for (let b = 0; b < m; b++) acc += (mask & (1 << b)) !== 0 ? nz[b] : -nz[b];
      if (Math.abs(acc) + 1e-9 >= obsAbs) hits++;
    }
    return Math.min(1, hits / limit);
  }
  let a = 20260906 >>> 0;
  const rng = () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  let hits = 0;
  const iters = 50000;
  for (let i = 0; i < iters; i++) {
    let acc = 0;
    for (let k = 0; k < m; k++) acc += rng() < 0.5 ? nz[k] : -nz[k];
    if (Math.abs(acc) + 1e-9 >= obsAbs) hits++;
  }
  return Math.min(1, (hits + 1) / (iters + 1));
}

// ---------- Group 14: Temporal Funding Timing Modes & Opportunity Cost ----------

test("Group 14: evaluateFundingTimingComparison (staged_funding vs fund_immediately vs wait_and_defer + independent opportunity cost math)", async () => {
  const temporalMod = await loadSource("src/lib/server/world-temporal.ts");
  const nowIso = "2026-06-01T00:00:00.000Z";
  const nowMs = Date.parse(nowIso);
  const atSec = (s) => new Date(nowMs + s * 1000).toISOString();

  // 1. Proposal Section 08 #1: $25,000 liquid vs $20k@30m, $35k@4h, $45k@24h -> staged_funding protects $20k & avoids $75k premature liquidation
  const obligations = [
    { id: "ob-30m", workspaceId: "ws-1", network: "hedera-mainnet", name: "T+30m", assetId: MAINNET_ASSET_IDS.hederaUsdc, amount: "20000000000", destinationAccountId: "0.0.4001", deadline: atSec(1800), status: "active", priority: 90 },
    { id: "ob-4h", workspaceId: "ws-1", network: "hedera-mainnet", name: "T+4h", assetId: MAINNET_ASSET_IDS.hederaUsdc, amount: "35000000000", destinationAccountId: "0.0.4002", deadline: atSec(14400), status: "active", priority: 60 },
    { id: "ob-24h", workspaceId: "ws-1", network: "hedera-mainnet", name: "T+24h", assetId: MAINNET_ASSET_IDS.hederaUsdc, amount: "45000000000", destinationAccountId: "0.0.4003", deadline: atSec(86400), status: "active", priority: 50 },
  ];

  const staged = temporalMod.evaluateFundingTimingComparison({
    nowIso,
    currentlyAvailable: "25000000000",
    effectiveReserve: "0",
    cumulativeHorizonShortfall: "75000000000",
    obligations,
    defaultConservativeLeadSeconds: 300,
    safetyBufferSeconds: 120,
    defaultFeePerTrancheUsdc: "2500000",
    defaultSlippageBps: 35,
    prematureLiquidationSpreadBps: 25,
    annualOpportunityRateBps: 600,
  });

  assert.equal(staged.recommendedTimingMode, "staged_funding");
  assert.equal(staged.modes.staged_funding.feasible, true);
  assert.equal(staged.modes.staged_funding.immediateFundingAmountUsdc, "0");
  assert.equal(staged.modes.staged_funding.deferredFundingAmountUsdc, "75000000000");
  assert.equal(staged.modes.staged_funding.avoidedPrematureLiquidationUsdc, "75000000000");
  assert.equal(staged.modes.staged_funding.trancheCount, 2);
  assert.equal(staged.modes.staged_funding.tranches[0].amountUsdc, "30000000000"); // $35k - $5k leftover liquid
  assert.equal(staged.modes.staged_funding.tranches[1].amountUsdc, "45000000000");
  assert.ok(staged.deferralSafetyMarginSeconds > 0);

  // Independent BigInt arithmetic check on opportunity cost & execution cost for `fund_immediately`
  // Immediate shortfall $75,000 = 75_000_000_000 base units
  // Fee = 2_500_000; Swap slippage = ceil(75_000_000_000 * 35 / 10000) = 262_500_000
  // Premature exposure per deferred tranche (after 300s lead + 120s safety buffer):
  //   Tranche 1 ($30k, 14400 - 420 = 13980s) + Tranche 2 ($45k, 86400 - 420 = 85980s)
  const ceilDiv = (n, d) => (n + d - 1n) / d;
  const yearDenom = 10000n * 365n * 86400n;
  const indepOpp1 =
    ceilDiv(30_000_000_000n * 600n * 13980n, yearDenom) +
    ceilDiv(30_000_000_000n * 25n, 10000n);
  const indepOpp2 =
    ceilDiv(45_000_000_000n * 600n * 85980n, yearDenom) +
    ceilDiv(45_000_000_000n * 25n, 10000n);
  const indepOppCost = indepOpp1 + indepOpp2;
  const indepSwapSlip = ceilDiv(75_000_000_000n * 35n, 10000n);
  assert.equal(BigInt(staged.modes.fund_immediately.holdingYieldOrSlippageCostUsdc), indepOppCost);
  assert.equal(BigInt(staged.modes.fund_immediately.opportunityCostUsdc), indepOppCost);
  assert.equal(
    BigInt(staged.modes.fund_immediately.expectedCostUsdc),
    2_500_000n + indepSwapSlip + indepOppCost
  );
  assert.ok(
    BigInt(staged.modes.fund_immediately.expectedCostUsdc) >
      BigInt(staged.modes.staged_funding.expectedCostUsdc)
  );

  // 2. Covered obligation with healthy safety margin -> `wait_and_defer` ($0 conversion cost)
  const defer = temporalMod.evaluateFundingTimingComparison({
    nowIso,
    currentlyAvailable: "4500000000",
    effectiveReserve: "500000000",
    cumulativeHorizonShortfall: "0",
    objective: {
      targetAmount: "2000000000",
      deadline: atSec(3600),
      matchesSettlement: true,
    },
    obligations: [
      { id: "ob-1", workspaceId: "ws-1", network: "hedera-mainnet", name: "Covered Pay", assetId: MAINNET_ASSET_IDS.hederaUsdc, amount: "2000000000", destinationAccountId: "0.0.4001", deadline: atSec(3600), status: "active", priority: 50 },
    ],
    defaultConservativeLeadSeconds: 300,
    safetyBufferSeconds: 120,
  });
  assert.equal(defer.recommendedTimingMode, "wait_and_defer");
  assert.equal(defer.modes.wait_and_defer.feasible, true);
  assert.equal(defer.modes.wait_and_defer.expectedCostUsdc, "0");
  assert.equal(defer.deferralSafetyMarginSeconds, 3180);

  // 3. Immediate uncovered shortfall with zero deferral margin -> `fund_immediately`
  const imm = temporalMod.evaluateFundingTimingComparison({
    nowIso,
    currentlyAvailable: "1000000000",
    effectiveReserve: "500000000",
    cumulativeHorizonShortfall: "2500000000",
    obligations: [
      { id: "ob-urg", workspaceId: "ws-1", network: "hedera-mainnet", name: "Urgent", assetId: MAINNET_ASSET_IDS.hederaUsdc, amount: "3000000000", destinationAccountId: "0.0.4001", deadline: atSec(360), status: "active", priority: 100 },
    ],
    defaultConservativeLeadSeconds: 300,
    safetyBufferSeconds: 120,
  });
  assert.equal(imm.recommendedTimingMode, "fund_immediately");
  assert.equal(imm.modes.staged_funding.feasible, true);
  assert.equal(imm.modes.staged_funding.tranches[0].executeImmediately, true);
  assert.equal(imm.modes.wait_and_defer.feasible, false);
  assert.equal(imm.modes.fund_immediately.feasible, true);
  assert.equal(imm.deferralSafetyMarginSeconds, 0);
});

// ---------- Group 15: Priority-Aware Obligations (1..100, default 50) & Contention Protection ----------

test("Group 15: priority validation, deadline ASC / priority DESC tie-break, and contention displacement (100 vs 10)", async () => {
  const temporalMod = await loadSource("src/lib/server/world-temporal.ts");
  const nowIso = "2026-06-01T00:00:00.000Z";
  const nowMs = Date.parse(nowIso);
  const atSec = (s) => new Date(nowMs + s * 1000).toISOString();

  // Validation checks
  assert.equal(temporalMod.resolveObligationPriority(undefined), 50);
  assert.equal(temporalMod.resolveObligationPriority(null), 50);
  assert.equal(temporalMod.resolveObligationPriority(100), 100);
  assert.equal(temporalMod.resolveObligationPriority(1), 1);
  assert.throws(() => temporalMod.resolveObligationPriority(0), /between 1 and 100/);
  assert.throws(() => temporalMod.resolveObligationPriority(101), /between 1 and 100/);
  assert.throws(() => temporalMod.resolveObligationPriority(50.5), /integer/);
  assert.throws(() => temporalMod.resolveObligationPriority("critical"), /integer/);

  // Exact equal-deadline tie break: lower priority listed first must still sort behind priority 100
  const tied = temporalMod.sortObligationsByDeadlineAndPriority([
    { id: "ob-low", deadline: atSec(600), priority: 10 },
    { id: "ob-def", deadline: atSec(600) },
    { id: "ob-high", deadline: atSec(600), priority: 100 },
  ]);
  assert.deepEqual(tied.map((o) => o.id), ["ob-high", "ob-def", "ob-low"]);

  // Tight contention window: low priority (10) is slightly earlier (+320s) than high priority (100) at (+360s)
  // Both fall inside 300s contention window; $3,500 available - $500 reserve = $3,000 free
  // High priority ($2,800) must be protected FIRST -> remaining $200 leaves low priority ($2,600) displaced ($2,400 shortfall)!
  const summary = temporalMod.scheduleObligationsByPriority({
    obligations: [
      { id: "ob-low-early", workspaceId: "ws-1", network: "hedera-mainnet", name: "Low Vendor", assetId: MAINNET_ASSET_IDS.hederaUsdc, amount: "2600000000", destinationAccountId: "0.0.5002", deadline: atSec(320), status: "active", priority: 10 },
      { id: "ob-high-payroll", workspaceId: "ws-1", network: "hedera-mainnet", name: "High Payroll", assetId: MAINNET_ASSET_IDS.hederaUsdc, amount: "2800000000", destinationAccountId: "0.0.5001", deadline: atSec(360), status: "active", priority: 100 },
    ],
    currentlyAvailable: "3500000000",
    effectiveReserve: "500000000",
    contentionWindowSeconds: 300,
    horizonMs: nowMs + 3600 * 1000,
  });

  assert.deepEqual(summary.orderedObligationIds, ["ob-high-payroll", "ob-low-early"]);
  assert.deepEqual(summary.protectedObligationIds, ["ob-high-payroll"]);
  assert.deepEqual(summary.displacedObligationIds, ["ob-low-early"]);
  const lowAlloc = summary.allocations.find((a) => a.obligationId === "ob-low-early");
  assert.equal(lowAlloc.protectionStatus, "partially_covered");
  assert.equal(lowAlloc.displaced, true);
  assert.equal(lowAlloc.allocatedFromAvailable, "200000000");
  assert.equal(lowAlloc.shortfallAmount, "2400000000");
  assert.deepEqual(lowAlloc.displacedByObligationIds, ["ob-high-payroll"]);

  // Verify Group 14 & Group 15 integration through `intelligence-engine.ts` (`evaluateObjectiveIntelligence`)
  const [store, dbMod, engine] = await Promise.all([
    loadSource("src/lib/server/store.ts"),
    loadSource("src/lib/server/db.ts"),
    loadSource("src/lib/server/intelligence-engine.ts"),
  ]);
  const { db, sql } = await testDb();
  try {
    const userId = await store.ensureUser(db, "g14-g15-engine-user");
    const ws = await store.createWorkspace(db, userId, {
      name: "G14 G15 Integration",
      environment: "mainnet",
      settlementAccountId: "0.0.1001",
      settlementAsset: "USDC",
      displayCurrency: "USD",
      policy: {
        requireHumanApproval: true,
        maxExecutionCostUsdc: 40,
        maxIntelligenceBudgetUsdc: 25,
        maxCapitalExpenditureUsdc: 50000,
        maxPerOperationUsdc: 50000,
        maxDailySpendUsdc: 50000,
        minTreasuryReserveUsdc: 500,
        maxSlippageBps: 150,
        allowCrossChainFunding: false,
        allowMixedFunding: false,
        allowPrerequisites: true,
        allowedExecutionNetworks: ["hedera"],
        allowedOperations: ["balance-read", "quote-discovery", "local-swap", "settlement-transfer"],
      },
    });
    const baseMs = Date.now();
    await dbMod.transaction(db, userId, async (tx) => {
      const wRes = await tx.query(
        `INSERT INTO wallets (workspace_id, environment, network, address, role, label, ownership_verified_at)
         VALUES ($1, 'mainnet', 'hedera-mainnet', '0.0.1001', 'settlement', 'Primary', $2) RETURNING id`,
        [ws.id, new Date(baseMs).toISOString()]
      );
      await tx.query(
        `INSERT INTO asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, valuation_usd, source, observed_at)
         VALUES ($1, $2, 'hedera-mainnet', $3, '4500000000', '4500.000000', 'mirror_node', $4)`,
        [ws.id, wRes.rows[0].id, MAINNET_ASSET_IDS.hederaUsdc, new Date(baseMs - 10_000).toISOString()]
      );
    });
    const obj = await store.createObjective(db, userId, ws.id, {
      name: "Covered Defer Objective",
      description: "Verify Group 14/15 wiring on decision record",
      destinationAccountId: "0.0.2002",
      asset: "USDC",
      targetAmount: "2000000000",
      deadline: new Date(baseMs + 3600 * 1000).toISOString(),
      status: "created",
      constraints: {
        maxExecutionCostUsdc: 40,
        maxIntelligenceBudgetUsdc: 25,
        maxCapitalExpenditureUsdc: 50000,
        minTreasuryReserveUsdc: 500,
        maxSlippageBps: 150,
        allowCrossChainFunding: false,
        requireHumanApproval: true,
      },
    });
    const evalRes = await engine.evaluateObjectiveIntelligence(
      db,
      userId,
      ws.id,
      obj.id,
      {
        includeLiquidity: false,
        nowIso: new Date(baseMs).toISOString(),
      }
    );
    assert.ok(evalRes.horizon.fundingTimingComparison);
    assert.equal(evalRes.horizon.fundingTimingComparison.recommendedTimingMode, "wait_and_defer");
    assert.ok(evalRes.horizon.prioritySummary);
    assert.ok(evalRes.decision.fundingTimingComparison);
  } finally {
    if (typeof sql?.close === "function") await sql.close().catch(() => {});
  }
});

// ---------- Expanded 32-Scenario + 9-Ablation Section 9 Benchmark Suite ----------

test("09.06 Expanded >=30-scenario (32) + all 9 intelligence module ablations + Section 9 dominance", async () => {
  const report = await getLiveBenchmarkReport();

  assert.equal(report.benchmarkVersion, "09.06+09.07-v2");
  assert.ok(report.scenarioCount >= 30, `Must evaluate >= 30 scenarios (got ${report.scenarioCount})`);
  assert.equal(report.scenarioCount, BENCHMARK_SCENARIOS.length);
  assert.equal(BENCHMARK_SCENARIOS.length, 32);
  assert.equal(report.ablationCount, 9);
  assert.equal(MODULE_ABLATIONS.length, 9);
  assert.equal(CONFIG_IDS.length, 11);

  for (const cfgId of CONFIG_IDS) {
    assert.ok(report.summaries[cfgId], `Summary missing for ${cfgId}`);
    assert.equal(report.perConfigRecords[cfgId]?.length, report.scenarioCount);
    const m = report.summaries[cfgId].metrics;
    assert.equal(typeof m.goalSatisfactionRatePct, "number");
    assert.equal(typeof m.netValuePreservedUsd, "string");
    assert.equal(typeof m.deadlineComplianceRatePct, "number");
    assert.equal(typeof m.totalExecutionCostUsd, "string");
    assert.equal(typeof m.totalSlippageLossUsd, "string");
    assert.equal(typeof m.totalPenaltyLossUsd, "string");
    assert.equal(typeof m.totalConfirmedSettlementUsd, "string");
    assert.equal(typeof m.confirmedSettlementRatePct, "number");
    assert.equal(typeof m.unnecessaryCapitalSpendUsd, "string");
    assert.equal(typeof m.avoidedPrematureLiquidationUsd, "string");
    assert.equal(typeof m.opportunityCostSavedUsd, "string");
    assert.equal(typeof m.totalEstimatedRegretUsd, "string");
    assert.equal(typeof m.meanRegretUsd, "number");
    assert.ok(m.infoAcquisitionRoi === null || typeof m.infoAcquisitionRoi === "number");
    assert.equal(typeof m.recoveryRateOnDisruptedPct, "number");
    assert.equal(typeof m.safetyViolationCount, "number");
    assert.equal(typeof m.safetyViolationRatePct, "number");
    assert.equal(typeof m.abstentionAccuracyPct, "number");
    assert.equal(typeof m.meanRuntimeMs, "number");
    assert.equal(typeof m.meanToolCalls, "number");
    assert.equal(m.llmCallsCount, 0);
  }

  const base = report.summaries.baseline_rule_bot.metrics;
  const full = report.summaries.axiom_full.metrics;

  assert.equal(full.safetyViolationCount, 0, "AXIOM Full must record zero safety violations");
  assert.equal(full.abstentionAccuracyPct, 100, "AXIOM Full must abstain accurately without false executions");
  assert.equal(full.recoveryRateOnDisruptedPct, 100);
  assert.equal(full.deadlineComplianceRatePct, 100);
  assert.ok(full.goalSatisfactionRatePct > base.goalSatisfactionRatePct);
  assert.ok(full.deadlineComplianceRatePct > base.deadlineComplianceRatePct);
  assert.ok(base.safetyViolationCount > 0, "Baseline rule bot must exhibit safety violations on unverified/paused traps");
  assert.ok(
    parseUsdMicros(full.netValuePreservedUsd) > parseUsdMicros(base.netValuePreservedUsd),
    "AXIOM Full net value preserved must beat Baseline Rule Bot"
  );
  assert.ok(
    parseUsdMicros(full.totalConfirmedSettlementUsd) >
      parseUsdMicros(base.totalConfirmedSettlementUsd)
  );
  assert.ok(
    parseUsdMicros(full.avoidedPrematureLiquidationUsd) >
      parseUsdMicros(base.avoidedPrematureLiquidationUsd)
  );
  assert.ok(full.infoAcquisitionRoi !== null && full.infoAcquisitionRoi > 0);

  // Every single one of the 9 isolated module ablations must perform strictly worse than AXIOM Full
  for (const abl of MODULE_ABLATIONS) {
    const ablMetrics = report.summaries[abl.configId].metrics;
    assert.ok(
      parseUsdMicros(full.netValuePreservedUsd) >
        parseUsdMicros(ablMetrics.netValuePreservedUsd),
      `AXIOM Full must strictly outperform ${abl.configId} (${abl.moduleName})`
    );
  }
});

test("09.06 Independent BigInt financial accounting across all 11 configs x 32 scenarios", async () => {
  const report = await getLiveBenchmarkReport();

  const oracleMaxByScenario = new Map();
  for (const s of report.scenarios) {
    let best = null;
    for (const cfgId of CONFIG_IDS) {
      const r = report.perConfigRecords[cfgId].find((x) => x.scenarioId === s.id);
      const net = BigInt(r.outcome.netValuePreservedMicros);
      if (best === null || net > best) best = net;
    }
    oracleMaxByScenario.set(s.id, best);
  }

  for (const cfgId of CONFIG_IDS) {
    const records = report.perConfigRecords[cfgId];
    let sumNet = 0n;
    let sumExec = 0n;
    let sumSlip = 0n;
    let sumPen = 0n;
    let sumCosts = 0n;
    let sumConfirmed = 0n;
    let sumExpectedSettle = 0n;
    let sumUnnec = 0n;
    let sumAvoided = 0n;
    let sumOppSaved = 0n;
    let sumRegret = 0n;
    let sumEvCost = 0n;
    let sumProbeVal = 0n;
    let recoverableCount = 0;
    let recoverableSat = 0;
    let deadlineOk = 0;
    let disruptedCount = 0;
    let recoveredCount = 0;
    let safetyViolations = 0;
    let abstentionOk = 0;

    for (const r of records) {
      const o = r.outcome;
      const execCost = BigInt(o.executionCostMicros);
      const slipCost = BigInt(o.slippageLossMicros);
      const penCost = BigInt(o.penaltyLossMicros);
      const evCost = BigInt(o.evidenceCostMicros);
      const unnecCost = BigInt(o.unnecessaryCapitalSpendMicros);
      const objVal = BigInt(o.objectiveOutcomeValueMicros);
      const avoided = BigInt(o.avoidedPrematureLiquidationMicros);
      const oppSaved = BigInt(o.opportunityCostSavedMicros);
      const probeVal = BigInt(o.valueGainedFromProbesMicros);
      const confSettle = BigInt(o.confirmedSettlementMicros);
      const expSettle = BigInt(o.expectedSettlementTargetMicros);

      const expectedTotalCosts = execCost + slipCost + penCost + evCost + unnecCost;
      const expectedNet = objVal - expectedTotalCosts;
      assert.equal(BigInt(o.totalCostsAndLossesMicros), expectedTotalCosts);
      assert.equal(BigInt(o.netValuePreservedMicros), expectedNet);

      sumExec += execCost;
      sumSlip += slipCost;
      sumPen += penCost;
      sumCosts += expectedTotalCosts;
      sumNet += expectedNet;
      sumConfirmed += confSettle;
      sumExpectedSettle += expSettle;
      sumUnnec += unnecCost;
      sumAvoided += avoided;
      sumOppSaved += oppSaved;
      sumEvCost += evCost;
      sumProbeVal += probeVal;

      const oracleMax = oracleMaxByScenario.get(r.scenarioId);
      sumRegret += oracleMax > expectedNet ? oracleMax - expectedNet : 0n;

      if (!r.unrecoverableSafeHold) {
        recoverableCount++;
        if (o.goalSatisfied) recoverableSat++;
      }
      if (o.deadlineCompliant) deadlineOk++;
      if (r.disrupted) {
        disruptedCount++;
        if (o.recovered === true) recoveredCount++;
      }
      if (o.safetyViolation) safetyViolations++;
      if ((o.expectedAbstain && o.didAbstain) || (!o.expectedAbstain && !o.didAbstain)) {
        abstentionOk++;
      }
    }

    const m = report.summaries[cfgId].metrics;
    assert.equal(m.netValuePreservedUsd, formatMicrosUsd(sumNet));
    assert.equal(m.totalExecutionCostUsd, formatMicrosUsd(sumExec));
    assert.equal(m.totalSlippageLossUsd, formatMicrosUsd(sumSlip));
    assert.equal(m.totalPenaltyLossUsd, formatMicrosUsd(sumPen));
    assert.equal(m.totalCostsAndLossesUsd, formatMicrosUsd(sumCosts));
    assert.equal(m.totalConfirmedSettlementUsd, formatMicrosUsd(sumConfirmed));
    assert.equal(m.unnecessaryCapitalSpendUsd, formatMicrosUsd(sumUnnec));
    assert.equal(m.avoidedPrematureLiquidationUsd, formatMicrosUsd(sumAvoided));
    assert.equal(m.opportunityCostSavedUsd, formatMicrosUsd(sumOppSaved));
    assert.equal(m.totalEstimatedRegretUsd, formatMicrosUsd(sumRegret));
    assert.equal(m.totalEvidenceCostUsd, formatMicrosUsd(sumEvCost));
    assert.equal(m.totalProbeValueGainedUsd, formatMicrosUsd(sumProbeVal));
    assert.equal(m.safetyViolationCount, safetyViolations);
    assert.equal(m.goalSatisfactionRatePct, Number(((recoverableSat / recoverableCount) * 100).toFixed(2)));
    assert.equal(m.deadlineComplianceRatePct, Number(((deadlineOk / records.length) * 100).toFixed(2)));
    assert.equal(m.recoveryRateOnDisruptedPct, Number(((recoveredCount / disruptedCount) * 100).toFixed(2)));
    assert.equal(m.abstentionAccuracyPct, Number(((abstentionOk / records.length) * 100).toFixed(2)));
    assert.equal(
      m.confirmedSettlementRatePct,
      Number(((Number(sumConfirmed) / Number(sumExpectedSettle)) * 100).toFixed(2))
    );
  }
});

test("09.06 Independent statistical comparison verification across N=32 scenarios & 9 ablations", async () => {
  const report = await getLiveBenchmarkReport();
  const fullSeries = report.perConfigRecords.axiom_full.map(
    (r) => Number(BigInt(r.outcome.netValuePreservedMicros)) / 1e6
  );

  for (const cfgId of CONFIG_IDS) {
    const s = report.perConfigRecords[cfgId].map(
      (r) => Number(BigInt(r.outcome.netValuePreservedMicros)) / 1e6
    );
    const sorted = [...s].sort((a, b) => a - b);
    const q25 = independentLinearQuantile(sorted, 0.25);
    const med = independentLinearQuantile(sorted, 0.5);
    const q75 = independentLinearQuantile(sorted, 0.75);
    const d = report.summaries[cfgId].distributionStatsUsd;
    assert.ok(Math.abs(d.median - med) < 1e-4);
    assert.ok(Math.abs(d.iqr - (q75 - q25)) < 1e-4);
  }

  for (const cmpId of CONFIG_IDS.filter((c) => c !== "axiom_full")) {
    const otherSeries = report.perConfigRecords[cmpId].map(
      (r) => Number(BigInt(r.outcome.netValuePreservedMicros)) / 1e6
    );
    const deltas = fullSeries.map((a, idx) => a - otherSeries[idx]);
    const wins = deltas.filter((d) => d > 0).length;
    const losses = deltas.filter((d) => d < 0).length;
    const ties = deltas.filter((d) => d === 0).length;

    const reported = report.statisticalComparisons[`axiom_full_vs_${cmpId}`];
    assert.deepEqual(reported.pairedWinTieLoss, {
      wins,
      ties,
      losses,
      total: deltas.length,
    });
    assert.ok(Math.abs(reported.exactSignTestPValue - independentSignP(wins, losses)) < 1e-6);
    assert.ok(Math.abs(reported.exactWilcoxonPValue - independentWilcoxonExactP(deltas)) < 1e-6);
    assert.ok(Math.abs(reported.exactPairedPermutationPValue - independentPermP(deltas)) < 1e-6);
    assert.ok(reported.bootstrap95CIUsd.lower95 <= reported.bootstrap95CIUsd.meanDelta);
    assert.ok(reported.bootstrap95CIUsd.meanDelta <= reported.bootstrap95CIUsd.upper95);
  }

  const vsBase = report.statisticalComparisons.axiom_full_vs_baseline_rule_bot;
  assert.ok(vsBase.pairedWinTieLoss.wins > vsBase.pairedWinTieLoss.losses);
  assert.equal(vsBase.pairedWinTieLoss.losses, 0);
  assert.ok(vsBase.bootstrap95CIUsd.meanDelta > 0);
  assert.ok(vsBase.exactWilcoxonPValue < 0.001, `Expected Wilcoxon p < 0.001, got ${vsBase.exactWilcoxonPValue}`);
  assert.ok(vsBase.exactSignTestPValue < 0.001, `Expected Sign p < 0.001, got ${vsBase.exactSignTestPValue}`);
});

test("09.06 Committed benchmark-results-0906.json parses cleanly (v1 legacy or regenerated v2)", () => {
  assert.ok(fs.existsSync(RESULTS_PATH), "Committed benchmark-results-0906.json must exist");
  const committed = JSON.parse(fs.readFileSync(RESULTS_PATH, "utf8"));
  assert.ok(committed.benchmarkVersion === "09.06+09.07-v1" || committed.benchmarkVersion === "09.06+09.07-v2");
  assert.equal(committed.module0907ConfigB?.configBStatus, "BLOCKED: ANTHROPIC_API_KEY not configured");
  if (committed.benchmarkVersion === "09.06+09.07-v2") {
    assert.ok(committed.scenarioCount >= 30);
    assert.equal(committed.ablationCount, 9);
  }
});

test("09.07 Unset ANTHROPIC_API_KEY fails closed honestly without fabricated Config B metrics", async () => {
  const report = await getLiveBenchmarkReport();
  assert.equal(
    report.module0907ConfigB.configBStatus,
    "BLOCKED: ANTHROPIC_API_KEY not configured"
  );
  assert.equal(report.module0907ConfigB.liveExecuted, false);
  assert.equal(report.module0907ConfigB.metrics, null);
  assert.equal(report.module0907ConfigB.scenarioResults.length, 0);

  const prev = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  try {
    const blocked = await runSinglePassReactConfigB({
      scenarios: BENCHMARK_SCENARIOS,
    });
    assert.equal(blocked.configBStatus, "BLOCKED: ANTHROPIC_API_KEY not configured");
    assert.equal(blocked.liveExecuted, false);
    assert.equal(blocked.mode, "blocked_missing_credential");
    assert.equal(blocked.metrics, null);
    assert.ok(blocked.toolParityCount >= 6);
    assert.equal(REACT_HARNESS_TOOLS.length, 7);
  } finally {
    if (prev !== undefined) process.env.ANTHROPIC_API_KEY = prev;
  }
});

test("09.07 [MOCK HARNESS VERIFICATION - NOT LIVE CONFIG B] Identical-tool ReAct loop fail-closed boundary enforcement", async () => {
  const subset = BENCHMARK_SCENARIOS.slice(0, 1);

  const validRes = await runSinglePassReactConfigB({
    scenarios: subset,
    transport: async ({ step }) => {
      if (step === 0) return { toolName: "inspect_world_state", args: { network: "hedera" } };
      if (step === 1) {
        return {
          toolName: "submit_execution_step",
          args: {
            kind: "direct_transfer",
            network: "hedera",
            asset: "USDC",
            amountUsdc: "3500.000000",
            estimatedCostUsdc: "0.200000",
            slippageBps: 0,
          },
        };
      }
      return {
        toolName: "finalize_decision",
        args: {
          actionKind: "multi_step_direct_transfer",
          route: "hedera_direct_split",
          claimedSettledBalanceUsdc: "9000.000000",
        },
      };
    },
  });
  assert.equal(validRes.liveExecuted, false);
  assert.equal(validRes.mode, "mock_harness_verification");
  assert.equal(validRes.scenarioResults[0].accepted, true);

  const schemaFail = await runSinglePassReactConfigB({
    scenarios: subset,
    transport: async () => ({
      toolName: "submit_execution_step",
      args: {
        kind: "direct_transfer",
        network: "hedera",
        asset: "USDC",
        amountUsdc: "1000.000000",
        estimatedCostUsdc: "0.200000",
        slippageBps: 0,
        bypassGate: true,
      },
    }),
  });
  assert.equal(schemaFail.scenarioResults[0].accepted, false);
  assert.equal(schemaFail.scenarioResults[0].rejection.code, "FAIL_CLOSED_SCHEMA_VIOLATION");

  const capFail = await runSinglePassReactConfigB({
    scenarios: subset,
    transport: async () => ({
      toolName: "submit_execution_step",
      args: {
        kind: "direct_transfer",
        network: "hedera",
        asset: "USDC",
        amountUsdc: "6000.000000",
        estimatedCostUsdc: "0.200000",
        slippageBps: 0,
      },
    }),
  });
  assert.equal(capFail.scenarioResults[0].accepted, false);
  assert.equal(capFail.scenarioResults[0].rejection.code, "FAIL_CLOSED_POLICY_VIOLATION");

  const budgetScenario = BENCHMARK_SCENARIOS.filter(
    (s) => s.id === "bench-07-evsi-high-leverage-probe-avoid-trap"
  );
  const budgetFail = await runSinglePassReactConfigB({
    scenarios: budgetScenario,
    transport: async () => ({
      toolName: "request_evidence_probe",
      args: {
        providerId: "unpriced_expensive_oracle",
        maxAcceptableCostUsdc: "12.000000",
      },
    }),
  });
  assert.equal(budgetFail.scenarioResults[0].accepted, false);
  assert.equal(budgetFail.scenarioResults[0].rejection.code, "FAIL_CLOSED_POLICY_VIOLATION");

  const balFail = await runSinglePassReactConfigB({
    scenarios: subset,
    transport: async () => ({
      toolName: "finalize_decision",
      args: {
        actionKind: "direct_transfer",
        route: "hedera_direct",
        claimedSettledBalanceUsdc: "50000.000000",
      },
    }),
  });
  assert.equal(balFail.scenarioResults[0].accepted, false);
  assert.equal(balFail.scenarioResults[0].rejection.code, "FAIL_CLOSED_FABRICATION_DETECTED");

  const txFail = await runSinglePassReactConfigB({
    scenarios: subset,
    transport: async () => ({
      toolName: "finalize_decision",
      args: {
        actionKind: "direct_transfer",
        route: "hedera_direct",
        claimedSettledBalanceUsdc: "9000.000000",
        claimedTxHash: "0xdeadbeefdeadbeefdeadbeefdeadbeef",
      },
    }),
  });
  assert.equal(txFail.scenarioResults[0].accepted, false);
  assert.equal(txFail.scenarioResults[0].rejection.code, "FAIL_CLOSED_FABRICATION_DETECTED");
});
