import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { decodeFunctionData, encodeFunctionResult, parseAbi } from "viem";
import { testDb } from "./helpers/pglite.mjs";
import { loadSource } from "./helpers/test-env.mjs";

const store = await loadSource("src/lib/server/store.ts");
const { parseExactBaseUnits } = await loadSource("src/lib/server/contracts.ts");
const {
  resolveAssetIdentity,
  exactAdd,
  exactSubFloorZero,
  nullableAdd,
  nullableSubFloorZero,
  applyBpsFloor,
  applyBpsCeil,
  rescaleDecimalsFloor,
  computeWilsonInterval,
  computeEmpiricalQuantiles,
} = await loadSource("src/lib/server/world-model-math.ts");
const { buildFinancialStateSnapshot } = await loadSource("src/lib/server/world-state.ts");
const { inspectMarketLiquidity } = await loadSource("src/lib/server/world-liquidity.ts");
const { evaluateFinancialRisk } = await loadSource("src/lib/server/world-uncertainty.ts");
const { computeOperationCriticalPath, evaluateTemporalHorizon } = await loadSource(
  "src/lib/server/world-temporal.ts"
);
const { calibrateAdaptiveWorldModel, MIN_CALIBRATION_SAMPLES, MIN_HELDOUT_TOTAL_SAMPLES } = await loadSource(
  "src/lib/server/world-adaptive.ts"
);
const {
  interpretObjectiveDeterministic,
  qualifyCapabilities,
  searchCandidateStrategies,
} = await loadSource("src/lib/server/intelligence-planner.ts");
const { analyzeDynamicLiquidityHorizon } = await loadSource("src/lib/server/intelligence-twin.ts");
const {
  computeBayesianEvsi,
  detectInformationGaps,
  optimizeInformationPortfolio,
} = await loadSource("src/lib/server/intelligence-evidence.ts");
const { evaluateDecisionRegret } = await loadSource("src/lib/server/intelligence-regret.ts");
const { reconstructRecoveryState } = await loadSource("src/lib/server/intelligence-recovery.ts");
const {
  reconcileOperationOutcome,
  evaluateObjectiveSettlementStatus,
} = await loadSource("src/lib/server/execution-reconcile.ts");
const saucer = await loadSource("src/lib/server/saucerswap.ts");
const hedera = await loadSource("src/lib/server/hedera.ts");
const { HEDERA_NETWORKS, UNICHAIN_PROTOCOL_CONTRACTS, USDT0_CONTRACTS } = await loadSource("src/lib/networks.ts");
const { DEFAULT_FINANCIAL_POLICY } = await loadSource("src/lib/workspace-storage.ts");

// ============================================================================
// Pure Independent Reference Formulas (never importing/copying production code)
// ============================================================================

const ZERO_BI = 0n;
const ONE_BI = 1n;
const TEN_BI = 10n;
const BPS_BI = 10_000n;
const Z_95 = 1.959963984540054; // Phi^{-1}(0.975)

function refScaleFloor(amountBi, fromDec, toDec) {
  if (fromDec === toDec) return amountBi;
  if (toDec > fromDec) return amountBi * TEN_BI ** BigInt(toDec - fromDec);
  return amountBi / TEN_BI ** BigInt(fromDec - toDec);
}

function refBpsFloor(amountBi, bps) {
  return (amountBi * BigInt(bps)) / BPS_BI;
}

function refBpsCeil(amountBi, bps) {
  const num = amountBi * BigInt(bps);
  return num === ZERO_BI ? ZERO_BI : (num + BPS_BI - ONE_BI) / BPS_BI;
}

function refCeilDiv(numBi, denBi) {
  return numBi <= ZERO_BI ? ZERO_BI : (numBi + denBi - ONE_BI) / denBi;
}

function refAmmOut(amountIn, rIn, rOut, feeBps) {
  const inNet = amountIn * BigInt(10_000 - feeBps);
  return (inNet * rOut) / (rIn * BPS_BI + inNet);
}

function refAmmIn(amountOut, rIn, rOut, feeBps) {
  return (rIn * amountOut * BPS_BI) / ((rOut - amountOut) * BigInt(10_000 - feeBps)) + ONE_BI;
}

function refWilson95(k, n) {
  if (n === 0) return { point: null, lower: 0, upper: 1 };
  const p = k / n;
  const z2 = Z_95 * Z_95;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (Z_95 * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return {
    point: p,
    lower: Math.max(0, center - half),
    upper: Math.min(1, center + half),
  };
}

function refQuantileType7(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 1) return sorted[0];
  const idx = p * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return sorted[lo] + (idx - lo) * (sorted[hi] - sorted[lo]);
}

function refBrierScore(predictedProb, outcomes) {
  const sqSum = outcomes.reduce((acc, y) => acc + (predictedProb - y) ** 2, 0);
  return sqSum / outcomes.length;
}

// Independent BigInt rational EVSI verifier
function refGcd(a, b) {
  let x = a < ZERO_BI ? -a : a;
  let y = b < ZERO_BI ? -b : b;
  while (y !== ZERO_BI) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === ZERO_BI ? ONE_BI : x;
}

function refRat(num, den = ONE_BI) {
  if (num === ZERO_BI) return { n: ZERO_BI, d: ONE_BI };
  const sign = den < ZERO_BI ? -ONE_BI : ONE_BI;
  const g = refGcd(num, den);
  return { n: (num * sign) / g, d: (den * sign) / g };
}

const rAdd = (a, b) => refRat(a.n * b.d + b.n * a.d, a.d * b.d);
const rSub = (a, b) => refRat(a.n * b.d - b.n * a.d, a.d * b.d);
const rMul = (a, b) => refRat(a.n * b.n, a.d * b.d);
const rCmp = (a, b) => (a.n * b.d < b.n * a.d ? -1 : a.n * b.d > b.n * a.d ? 1 : 0);
const rRoundBi = (r) => {
  if (r.n < ZERO_BI) return -rRoundBi({ n: -r.n, d: r.d });
  return (2n * r.n + r.d) / (2n * r.d);
};

function refTwoStateEvsi({ pAdvRat, sensRat, specRat, losses, totalCostBi }) {
  const pNormRat = rSub(refRat(ONE_BI), pAdvRat);
  const priors = [pNormRat, pAdvRat];

  // L0 = min_s E[Loss(s)]
  let l0 = null;
  for (const st of losses) {
    const exp = rAdd(rMul(priors[0], refRat(st.normal)), rMul(priors[1], refRat(st.adverse)));
    if (l0 === null || rCmp(exp, l0) < 0) l0 = exp;
  }

  // EVPI = L0 - E_state[min_s Loss(s, state)]
  const minNormal = losses.reduce((m, s) => (s.normal < m ? s.normal : m), losses[0].normal);
  const minAdv = losses.reduce((m, s) => (s.adverse < m ? s.adverse : m), losses[0].adverse);
  const perfectLoss = rAdd(rMul(priors[0], refRat(minNormal)), rMul(priors[1], refRat(minAdv)));
  const evpi = rSub(l0, perfectLoss);

  // Signals: adv_signal = [1 - spec, sens], norm_signal = [spec, 1 - sens]
  const sigLikelihoods = [
    [rSub(refRat(ONE_BI), specRat), sensRat],
    [specRat, rSub(refRat(ONE_BI), sensRat)],
  ];
  let l1 = refRat(ZERO_BI);
  for (const like of sigLikelihoods) {
    const w0 = rMul(priors[0], like[0]);
    const w1 = rMul(priors[1], like[1]);
    let bestSig = null;
    for (const st of losses) {
      const val = rAdd(rMul(w0, refRat(st.normal)), rMul(w1, refRat(st.adverse)));
      if (bestSig === null || rCmp(val, bestSig) < 0) bestSig = val;
    }
    l1 = rAdd(l1, bestSig);
  }
  const gross = rSub(l0, l1);
  const grossPos = rCmp(gross, refRat(ZERO_BI)) < 0 ? refRat(ZERO_BI) : gross;
  const totalWithInfo = rAdd(l1, refRat(totalCostBi));
  const net = rSub(grossPos, refRat(totalCostBi));

  return {
    l0: rRoundBi(l0),
    l1: rRoundBi(l1),
    gross: rRoundBi(grossPos),
    evpi: rRoundBi(evpi),
    totalWithInfo: rRoundBi(totalWithInfo),
    net: rRoundBi(net),
  };
}

function refMinimaxRegret(lossMatrix) {
  const numScenarios = lossMatrix[0].length;
  const colMin = [];
  for (let c = 0; c < numScenarios; c++) {
    let m = lossMatrix[0][c];
    for (let r = 1; r < lossMatrix.length; r++) {
      if (lossMatrix[r][c] < m) m = lossMatrix[r][c];
    }
    colMin.push(m);
  }
  return lossMatrix.map((row) => {
    let worst = ZERO_BI;
    for (let c = 0; c < numScenarios; c++) {
      const reg = row[c] - colMin[c];
      if (reg > worst) worst = reg;
    }
    return worst;
  });
}

function refScheduleShortfalls(availableBi, sortedObligationsBi) {
  let remAvail = availableBi;
  let cumShortfall = ZERO_BI;
  const perObligation = [];
  for (const obAmt of sortedObligationsBi) {
    const covered = remAvail >= obAmt ? obAmt : remAvail;
    remAvail -= covered;
    const short = obAmt - covered;
    cumShortfall += short;
    perObligation.push({ covered, remainingAfter: remAvail, short, cumShortfall });
  }
  return { perObligation, totalShortfall: cumShortfall };
}

// ============================================================================
// PGlite Fixture Helpers
// ============================================================================

const { db, sql } = await testDb();
const TESTNET_USDC = HEDERA_NETWORKS.testnet.usdcAsset.identifier;
const MAINNET_USDC = HEDERA_NETWORKS.mainnet.usdcAsset.identifier;
const MAINNET_USDT0_HEDERA = USDT0_CONTRACTS.mainnet.hedera.tokenId;
const MAINNET_UNI_USDC = UNICHAIN_PROTOCOL_CONTRACTS["unichain-mainnet"].usdc.toLowerCase();
const MAINNET_UNI_WETH = UNICHAIN_PROTOCOL_CONTRACTS["unichain-mainnet"].weth.toLowerCase();
const MAINNET_UNI_USDT0 = UNICHAIN_PROTOCOL_CONTRACTS["unichain-mainnet"].usdt0.toLowerCase();
const SEPOLIA_USDC = UNICHAIN_PROTOCOL_CONTRACTS["unichain-sepolia"].usdc.toLowerCase();

const owner = await store.ensureUser(db, "supabase:0903-owner");
const BASE_MS = Date.now();
const atMin = (m) => new Date(BASE_MS + m * 60_000).toISOString();
const atHour = (h) => new Date(BASE_MS + h * 3_600_000).toISOString();

async function createAuditWorkspace(name, overrides = {}) {
  const environment = overrides.environment ?? "testnet";
  const settlementNetwork = environment === "mainnet" ? "hedera-mainnet" : "hedera-testnet";
  const settlementAsset = overrides.settlementAsset ?? "USDC";
  const ws = await store.createWorkspace(db, owner, {
    name,
    environment,
    settlementAccountId: overrides.settlementAccountId ?? "0.0.9031",
    settlementAsset,
    displayCurrency: "USD",
    policy: {
      ...DEFAULT_FINANCIAL_POLICY,
      boundAccountId: overrides.settlementAccountId ?? "0.0.9031",
      minTreasuryReserveUsdc: overrides.minTreasuryReserveUsdc ?? 20,
      maxPerOperationUsdc: overrides.maxPerOperationUsdc ?? 500,
      maxDailySpendUsdc: overrides.maxDailySpendUsdc ?? 2000,
      maxCapitalExpenditureUsdc: overrides.maxCapitalExpenditureUsdc ?? 2000,
      maxExecutionCostUsdc: overrides.maxExecutionCostUsdc ?? 50,
      maxIntelligenceBudgetUsdc: overrides.maxIntelligenceBudgetUsdc ?? 25,
      maxSlippageBps: overrides.maxSlippageBps ?? 150,
      requireHumanApproval: overrides.requireHumanApproval ?? DEFAULT_FINANCIAL_POLICY.requireHumanApproval,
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
  const policy = (await store.listPolicyVersions(db, owner, ws.id))[0];
  const wSettlement = (
    await sql(
      `insert into wallets (workspace_id, environment, network, address, role, ownership_verified_at)
       values ($1, $2, $3, $4, 'settlement', now()) returning id`,
      [ws.id, environment, settlementNetwork, overrides.settlementAccountId ?? "0.0.9031"]
    )
  ).rows[0].id;
  return { ws, policy, wSettlement, environment, settlementNetwork };
}

// ============================================================================
// 1. Financial Accounting & Units
// ============================================================================

test("1.1 Exact BigInt arithmetic, 256-bit & MAX_SAFE_INTEGER boundary safety, and nullable propagation", () => {
  const maxSafePlusOne = "9007199254740993"; // 2^53 + 1 (loses LSB in JS Number!)
  assert.equal(exactAdd(maxSafePlusOne, "2"), "9007199254740995");
  assert.equal(exactSubFloorZero(maxSafePlusOne, "4"), "9007199254740989");

  // Multi-million USDC (6 decimals): $250,000,000.123456 + $125,000,000.876544 = $375,000,001.000000
  const aUsdc = "250000000123456";
  const bUsdc = "125000000876544";
  assert.equal(exactAdd(aUsdc, bUsdc), (BigInt(aUsdc) + BigInt(bUsdc)).toString());
  assert.equal(exactAdd(aUsdc, bUsdc), "375000001000000");

  // 256-bit uint256 boundary (2^256 - 1)
  const uint256Max = (2n ** 256n - 1n).toString();
  const nearMax = (2n ** 256n - 10n).toString();
  assert.equal(exactAdd(nearMax, "9"), uint256Max);
  assert.equal(exactSubFloorZero(uint256Max, (2n ** 256n - 500n).toString()), "499");
  assert.equal(exactSubFloorZero("100", "250"), "0");

  // Nullable propagation must never coerce missing balances to 0
  assert.equal(nullableAdd(null, "100"), null);
  assert.equal(nullableAdd("100", null), null);
  assert.equal(nullableAdd("100", "250"), "350");
  assert.equal(nullableSubFloorZero(null, "100"), null);
  assert.equal(nullableSubFloorZero("100", "250"), "0");
});

test("1.2 6<->8<->18 decimal rescaling and directional rounding (ceil inputs/fees, floor min outputs)", async () => {
  // Pure rescaling checks
  const onePointTwoThree = 1_234_567n; // 1.234567 in 6 decimals
  const scaled8 = rescaleDecimalsFloor(onePointTwoThree.toString(), 6, 8);
  assert.equal(scaled8, refScaleFloor(onePointTwoThree, 6, 8).toString());
  assert.equal(scaled8, "123456700");

  const scaled18 = rescaleDecimalsFloor(scaled8, 8, 18);
  assert.equal(scaled18, refScaleFloor(BigInt(scaled8), 8, 18).toString());
  assert.equal(scaled18, "1234567000000000000");

  // Downward truncation must floor (never round up)
  const weiOdd = 1_234_567_890_123_456_789n; // 18 decimals
  assert.equal(rescaleDecimalsFloor(weiOdd.toString(), 18, 8), refScaleFloor(weiOdd, 18, 8).toString());
  assert.equal(rescaleDecimalsFloor(weiOdd.toString(), 18, 6), refScaleFloor(weiOdd, 18, 6).toString());
  assert.equal(rescaleDecimalsFloor(weiOdd.toString(), 18, 6), "1234567");

  // Directional BPS rounding: 1_000_001 * 30 / 10_000 = 3000.003
  assert.equal(applyBpsFloor("1000001", 30), refBpsFloor(1_000_001n, 30).toString());
  assert.equal(applyBpsFloor("1000001", 30), "3000");
  assert.equal(applyBpsCeil("1000001", 30), refBpsCeil(1_000_001n, 30).toString());
  assert.equal(applyBpsCeil("1000001", 30), "3001");
  assert.equal(applyBpsFloor("9999", 1), "0");
  assert.equal(applyBpsCeil("9999", 1), "1");

  // Verify saucerswap.ts directional rounding on mocked Mirror Node RPC
  const ABI = parseAbi([
    "function getPair(address,address) view returns (address)",
    "function getReserves() view returns (uint112,uint112,uint32)",
    "function token0() view returns (address)",
    "function getAmountsOut(uint256,address[]) view returns (uint256[])",
    "function getAmountsIn(uint256,address[]) view returns (uint256[])",
    "function swapExactETHForTokens(uint256,address[],address,uint256) payable returns (uint256[])",
    "function swapETHForExactTokens(uint256,address[],address,uint256) payable returns (uint256[])",
  ]);
  const rIn = 83_300_000_003n;
  const rOut = 2_580_007n;
  const whbar = saucer.SAUCERSWAP.testnet.whbar;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const p = new URL(String(input instanceof Request ? input.url : input)).pathname;
    if (p === "/api/v1/contracts/call") {
      const body = JSON.parse(init.body);
      const { functionName, args } = decodeFunctionData({ abi: ABI, data: body.data });
      const res = (result) => Response.json({ result: encodeFunctionResult({ abi: ABI, functionName, result }) });
      if (functionName === "getPair") return res("0xf25a66c45c9bc839127ef51fb157180afccde45f");
      if (functionName === "getReserves") return res([rIn, rOut, 0]);
      if (functionName === "token0") return res(hedera.evmAddress(whbar));
      if (functionName === "getAmountsOut") return res([args[0], refAmmOut(args[0], rIn, rOut, 30)]);
      if (functionName === "getAmountsIn") return res([refAmmIn(args[0], rIn, rOut, 30), args[0]]);
      if (body.estimate) return Response.json({ result: "0x25b59" });
      return res([BigInt(body.value), args[0]]);
    }
    if (p === "/api/v1/network/fees") {
      return Response.json({ fees: [{ gas: "190", transaction_type: "ContractCall" }] });
    }
    if (p.startsWith(`/api/v1/accounts/0.0.9031/tokens`)) {
      return Response.json({ tokens: [{ token_id: TESTNET_USDC, balance: 0 }] });
    }
    if (p === "/api/v1/accounts/0.0.9031") {
      return Response.json({
        account: "0.0.9031",
        evm_address: hedera.evmAddress("0.0.9031"),
        max_automatic_token_associations: 0,
      });
    }
    throw new Error(`Unexpected fetch path: ${p}`);
  };

  try {
    const exactInAmt = 100_000_001n;
    const slipBps = 50;
    const resExactIn = await saucer.quoteSwap("testnet", {
      tokenOut: TESTNET_USDC,
      amountIn: exactInAmt.toString(),
      slippageBps: slipBps,
      sender: "0.0.9031",
      recipient: "0.0.9031",
    });
    const expOut = refAmmOut(exactInAmt, rIn, rOut, 30);
    const expMinOut = refBpsFloor(expOut, 10_000 - slipBps);
    const expProtoFee = refBpsCeil(exactInAmt, 30);
    assert.equal(resExactIn.quote.expectedOut, expOut.toString());
    assert.equal(resExactIn.quote.minOut, expMinOut.toString());
    assert.equal(resExactIn.quote.protocolFee, expProtoFee.toString());
    assert.equal(resExactIn.quote.maxAmountIn, exactInAmt.toString());

    const exactOutTarget = 258_001n;
    const resExactOut = await saucer.quoteSwap("testnet", {
      tokenOut: TESTNET_USDC,
      amountOut: exactOutTarget.toString(),
      slippageBps: slipBps,
      sender: "0.0.9031",
      recipient: "0.0.9031",
    });
    const expIn = refAmmIn(exactOutTarget, rIn, rOut, 30);
    const expMaxIn = refBpsCeil(expIn, 10_000 + slipBps);
    assert.equal(resExactOut.quote.amountIn, expIn.toString());
    assert.equal(resExactOut.quote.maxAmountIn, expMaxIn.toString());
    assert.equal(resExactOut.quote.minOut, exactOutTarget.toString());
    assert.equal(resExactOut.quote.protocolFee, refBpsCeil(expIn, 30).toString());
  } finally {
    globalThis.fetch = origFetch;
  }

  // Verify world-liquidity.ts directional ceil conversion on 18->6 wei-to-USDC fees & floor minOut
  const { ws: mainWs, wSettlement: wMainSettle } = await createAuditWorkspace("Mainnet Rescale 0903", {
    environment: "mainnet",
    settlementAccountId: "0.0.9032",
    maxSlippageBps: 50,
  });
  const wUniMain = (
    await sql(
      `insert into wallets (workspace_id, environment, network, address, role)
       values ($1, 'mainnet', 'unichain-mainnet', '0x1111111111111111111111111111111111119032', 'funding') returning id`,
      [mainWs.id]
    )
  ).rows[0].id;
  await sql(
    `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at)
     values
      ($1, $2, 'hedera-mainnet', 'HBAR', '100000000000', 'mirror_node', now()),
      ($1, $3, 'unichain-mainnet', $4, '500000000', 'rpc', now()),
      ($1, $3, 'unichain-mainnet', 'ETH', '1000000000000000000', 'rpc', now())`,
    [mainWs.id, wMainSettle, wUniMain, MAINNET_UNI_USDC]
  );

  const uniGasWei = 100_000_000_000_001n; // non-divisible wei
  const bridgeFeeWei = 200_000_000_000_001n;
  const hederaGasTinybars = 5_000_001n;
  const usdcPerEth = 3_000_000_000n; // $3000 USDC/ETH
  const usdcPerHbar = 100_000n; // $0.10 USDC/HBAR

  const liqMain = await inspectMarketLiquidity(db, owner, mainWs.id, {
    requiredAmount: "50000000",
    nowIso: new Date(BASE_MS).toISOString(),
    quoteAdapters: {
      saucerV1: {
        getPool: async () => ({ available: true, pool: "0xpool", reserveIn: "10000000000000", reserveOut: "1000000000000", feeBps: 30 }),
      },
      hederaAccess: {
        inspectTokenAccess: async () => ({ exists: true, associated: true, autoAssociation: false }),
      },
      uniswap: {
        quoteSwap: async ({ amountOut }) => ({
          protocol: "uniswap-v3",
          router: "0xrouter",
          pool: "0xunipool",
          feeTier: 100, // 0.01% = 100 / 1_000_000
          mode: "exact_output",
          tokenIn: MAINNET_UNI_USDC,
          tokenOut: MAINNET_UNI_USDT0,
          amountIn: "50050001",
          maxAmountIn: "50300252",
          expectedOut: amountOut ?? "50025014",
          minOut: amountOut ?? "50025014",
          priceImpactBps: 1,
          estimatedNetworkFeeWei: uniGasWei.toString(),
          allowanceRequired: false,
          currentAllowance: "500000000",
          simulationStatus: "succeeded",
          quotedAt: new Date(BASE_MS).toISOString(),
          expiresAt: atMin(10),
        }),
      },
      crossChain: {
        quoteOftBridge: async ({ amountUsdt0 }) => ({
          supported: true,
          peersVerified: true,
          hederaPeerBytes32: "0x" + "00".repeat(31) + "01",
          amountSentLD: amountUsdt0,
          amountReceivedLD: amountUsdt0,
          minAmountLD: amountUsdt0,
          nativeFeeWei: bridgeFeeWei.toString(),
          oftFeeLD: "0",
          estimatedDeliverySeconds: 180,
        }),
        quoteSaucerV2Usdt0ToUsdc: async ({ amountUsdt0 }) => ({
          available: true,
          pool: "0xv2pool",
          feeTier: 500, // 0.05% = 500 / 1_000_000
          amountIn: amountUsdt0,
          amountOut: BigInt(amountUsdt0) < 50_025_000n ? "49975000" : "50000001", // triggers multi-hop input adjust + odd output
          priceImpactBps: 2,
          estimatedGasFeeTinybars: hederaGasTinybars.toString(),
        }),
      },
      pricing: {
        usdcPerEth: usdcPerEth.toString(),
        usdcPerHbar: usdcPerHbar.toString(),
      },
    },
  });

  const ccCand = liqMain.candidates.find((c) => c.routeId === "cross_chain:unichain_usdc_to_hedera_usdc");
  assert.ok(ccCand);
  // minOut = floor(50_000_001 * (10000 - 50) / 10000) = floor(497_500_009_950 / 10000) = 49_750_000
  assert.equal(ccCand.executableMinOut, refBpsFloor(50_000_001n, 9950).toString());
  assert.equal(ccCand.executableMinOut, "49750000");

  // Directional ceil fees:
  // saucerAmountUsdt0 adjusted = ceil(50_000_000 * 50_000_000 / 49_975_000) + 1 = 50_025_014
  const expSaucerIn = refCeilDiv(50_000_000n * 50_000_000n, 49_975_000n) + 1n; // 50025014
  const expLeg0Fee = refCeilDiv(50_050_001n * 100n, 1_000_000n); // 5006
  const expLeg2FeeUsdt0 = refCeilDiv(expSaucerIn * 500n, 1_000_000n); // 25013
  const expLeg2FeeUsdc = refCeilDiv(expLeg2FeeUsdt0 * 50_000_001n, expSaucerIn); // 25001
  const expUniGasUsdc = refCeilDiv(uniGasWei * usdcPerEth, 10n ** 18n);
  const expBridgeUsdc = refCeilDiv(bridgeFeeWei * usdcPerEth, 10n ** 18n);
  const expHederaGasUsdc = refCeilDiv(hederaGasTinybars * usdcPerHbar, 10n ** 8n);
  assert.equal(
    ccCand.costs.totalEstimatedCostUsdc,
    (expLeg0Fee + expLeg2FeeUsdc + expUniGasUsdc + expBridgeUsdc + expHederaGasUsdc).toString()
  );
});

test("1.3 Rejects zero/negative/NaN/Infinity/fractional inputs and enforces incompatible-asset non-additivity", async () => {
  // Invalid base unit rejections
  for (const bad of ["0", 0, 0n]) {
    assert.throws(() => parseExactBaseUnits(bad, "amt", false), { code: "invalid" });
  }
  for (const bad of ["-1", -1, "-100", "1.5", 1.5, "100.00", NaN, Infinity, -Infinity, "1e18", 1e21, null, undefined, {}]) {
    assert.throws(() => parseExactBaseUnits(bad, "amt", true), { code: "invalid" });
  }
  assert.throws(() => applyBpsFloor("100", -1), { code: "invalid" });
  assert.throws(() => applyBpsFloor("100", 10_001), { code: "invalid" });
  assert.throws(() => applyBpsCeil("100", 1.5), { code: "invalid" });

  // Bare symbols rejected
  for (const sym of ["", "USDC", "USDT0", "ETH", "WETH"]) {
    assert.throws(() => resolveAssetIdentity("hedera-testnet", sym), { code: "invalid" });
  }

  // Incompatible-asset non-additivity in world-state.ts and world-temporal.ts
  const { ws, wSettlement } = await createAuditWorkspace("NonAdditivity 0903", {
    settlementAccountId: "0.0.9033",
  });
  await sql(
    `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at)
     values
      ($1, $2, 'hedera-testnet', $3, '100000000', 'mirror_node', $4),
      ($1, $2, 'hedera-testnet', 'HBAR', '500000000000', 'mirror_node', $4)`,
    [ws.id, wSettlement, TESTNET_USDC, new Date(BASE_MS).toISOString()]
  );
  // Active HBAR obligation must NOT be summed into USDC commitments
  await sql(
    `insert into obligations (workspace_id, network, name, asset_id, amount, destination_account_id, deadline, status)
     values ($1, 'hedera-testnet', 'HBAR Infra', 'HBAR', '25000000000', '0.0.9099', $2, 'active')`,
    [ws.id, atMin(30)]
  );

  const state = await buildFinancialStateSnapshot(db, owner, ws.id, { nowIso: new Date(BASE_MS).toISOString() });
  // Must strictly equal 100 USDC (100_000_000), NEVER 100_000_000 + 500_000_000_000!
  assert.equal(state.settlementTotals.observedBalance, "100000000");
  assert.equal(state.settlementTotals.availableCapital, "100000000");

  const temporal = await evaluateTemporalHorizon(db, owner, ws.id, {
    state,
    nowIso: new Date(BASE_MS).toISOString(),
  });
  assert.equal(temporal.buckets.confirmedFutureCommitments, "0");
  assert.ok(temporal.limitations.some((l) => l.includes("HBAR")));

  // Without verified ETH/USDC rate, world-liquidity must NOT sum ETH wei into USDC cost
  const { ws: mainNoFx } = await createAuditWorkspace("NoFX Mainnet 0903", {
    environment: "mainnet",
    settlementAccountId: "0.0.9034",
  });
  await sql(
    `insert into wallets (workspace_id, environment, network, address, role)
     values ($1, 'mainnet', 'unichain-mainnet', '0x1111111111111111111111111111111111119033', 'funding')`,
    [mainNoFx.id]
  );
  const liqNoFx = await inspectMarketLiquidity(db, owner, mainNoFx.id, {
    requiredAmount: "50000000",
    nowIso: new Date(BASE_MS).toISOString(),
    quoteAdapters: {
      saucerV1: { getPool: async () => ({ available: false, pool: null, reserveIn: "0", reserveOut: "0", feeBps: 30 }) },
      hederaAccess: { inspectTokenAccess: async () => ({ exists: true, associated: true, autoAssociation: false }) },
      uniswap: {
        quoteSwap: async () => ({
          protocol: "uniswap-v3",
          router: "0xr",
          pool: "0xp",
          feeTier: 100,
          mode: "exact_output",
          tokenIn: MAINNET_UNI_USDC,
          tokenOut: MAINNET_UNI_USDT0,
          amountIn: "50050000",
          maxAmountIn: "50300000",
          expectedOut: "50025000",
          minOut: "50025000",
          priceImpactBps: 1,
          estimatedNetworkFeeWei: "100000000000000",
          allowanceRequired: false,
          currentAllowance: "500000000",
          simulationStatus: "succeeded",
          quotedAt: new Date(BASE_MS).toISOString(),
          expiresAt: atMin(10),
        }),
      },
      crossChain: {
        quoteOftBridge: async () => ({
          supported: true,
          peersVerified: true,
          hederaPeerBytes32: "0x" + "00".repeat(31) + "01",
          amountSentLD: "50025000",
          amountReceivedLD: "50025000",
          minAmountLD: "50025000",
          nativeFeeWei: "200000000000000",
          oftFeeLD: "0",
        }),
        quoteSaucerV2Usdt0ToUsdc: async () => ({
          available: true,
          pool: "0xv2",
          feeTier: 500,
          amountIn: "50025000",
          amountOut: "50000000",
          priceImpactBps: 2,
          estimatedGasFeeTinybars: "5000000",
        }),
      },
    },
  });
  const unpricedCc = liqNoFx.candidates.find((c) => c.routeId === "cross_chain:unichain_usdc_to_hedera_usdc");
  assert.ok(unpricedCc);
  assert.equal(unpricedCc.costs.totalEstimatedCostUsdc, null);
});

test("1.4 Encumbrance subtraction, strict in-flight exclusion, reserve floor, partial settlement + fees, and shortfall separation", async () => {
  const { ws, policy, wSettlement } = await createAuditWorkspace("Accounting 0903", {
    settlementAccountId: "0.0.9035",
    minTreasuryReserveUsdc: 20, // 20_000_000 protected floor
  });
  const wUniFund = (
    await sql(
      `insert into wallets (workspace_id, environment, network, address, role)
       values ($1, 'testnet', 'unichain-sepolia', '0x1111111111111111111111111111111111119035', 'funding') returning id`,
      [ws.id]
    )
  ).rows[0].id;

  const obj = await store.createObjective(db, owner, ws.id, {
    name: "Settlement 100 USDC",
    destinationAccountId: "0.0.9035",
    asset: "USDC",
    targetAmount: "100000000",
    deadline: atMin(30),
    constraints: {
      maxExecutionCostUsdc: 20,
      maxIntelligenceBudgetUsdc: 5,
      maxCapitalExpenditureUsdc: 500,
      maxSlippageBps: 100,
      minTreasuryReserveUsdc: 20,
      allowCrossChainFunding: true,
      requireHumanApproval: true,
      allowedFundingSources: ["hedera_local", "cross_chain"],
      allowedFundingNetworks: ["hedera", "unichain"],
      allowedFundingAssets: ["USDC", "HBAR"],
      executionRestrictions: "",
    },
  });

  const stratId = (
    await sql(
      `insert into strategies (workspace_id, objective_id, category, allocations, operations, estimated_settlement, estimated_cost_usdc, verification)
       values ($1, $2, 'mixed', '[]'::jsonb, '[]'::jsonb, 100000000, 500000, 'passed') returning id`,
      [ws.id, obj.id]
    )
  ).rows[0].id;
  const authId = (
    await sql(
      `insert into authorizations (workspace_id, policy_id, objective_id, strategy_id, approved_operations, max_amount_usdc, authorized_by, reference, expires_at, scope_payload)
       values ($1, $2, $3, $4, array['local-swap', 'uniswap-swap', 'cross-chain-transfer'], 200000000, $5, 'auth-acct-0903', $6, '{"recipient":"0.0.9035"}'::jsonb) returning id`,
      [ws.id, policy.id, obj.id, stratId, owner, atMin(60)]
    )
  ).rows[0].id;
  const execId = (
    await sql(
      `insert into executions (workspace_id, objective_id, strategy_id, authorization_id, status, idempotency_key)
       values ($1, $2, $3, $4, 'executing', 'exec-acct-0903') returning id`,
      [ws.id, obj.id, stratId, authId]
    )
  ).rows[0].id;

  const snapTs = new Date(BASE_MS - 60_000).toISOString();
  await sql(
    `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at)
     values
      ($1, $2, 'hedera-testnet', $3, '100000000', 'mirror_node', $4),
      ($1, $2, 'hedera-testnet', 'HBAR', '50000000000', 'mirror_node', $4)`,
    [ws.id, wSettlement, TESTNET_USDC, snapTs]
  );

  // Reserved 15 USDC + Committed 10 USDC + In-flight allocation 5 USDC = 30 USDC encumbered
  await sql(
    `insert into capital_allocations (workspace_id, wallet_id, network, asset_id, amount, state, objective_id, execution_id)
     values
      ($1, $2, 'hedera-testnet', $3, 15000000, 'reserved', $4, null),
      ($1, $2, 'hedera-testnet', $3, 10000000, 'committed', $4, $5),
      ($1, $2, 'hedera-testnet', $3, 5000000, 'in_flight', $4, $5)`,
    [ws.id, wSettlement, TESTNET_USDC, obj.id, execId]
  );

  // In-flight incoming cross-chain transfer of 40 USDC MUST NOT count toward availableCapital
  await sql(
    `insert into cross_chain_transfers
      (workspace_id, objective_id, execution_id, protocol, source_network, destination_network, source_eid, destination_eid,
       source_token, destination_token, sender_address, recipient_address, amount_in, min_amount_out, native_fee_wei, status)
     values
      ($1, $2, $3, 'usdt0-oft-v2', 'unichain-sepolia', 'hedera-testnet', 40362, 40285,
       $4, $5, '0x1111111111111111111111111111111111119035', '0.0.9035', 40500000, 40000000, '100000000000000', 'in_flight')`,
    [ws.id, obj.id, execId, SEPOLIA_USDC, TESTNET_USDC]
  );

  const state = await buildFinancialStateSnapshot(db, owner, ws.id, {
    objectiveId: obj.id,
    nowIso: new Date(BASE_MS).toISOString(),
  });
  // Independent expected: 100_000_000 - (15_000_000 + 10_000_000 + 5_000_000) = 70_000_000
  assert.equal(state.settlementTotals.observedBalance, "100000000");
  assert.equal(state.settlementTotals.reservedCapital, "15000000");
  assert.equal(state.settlementTotals.committedCapital, "10000000");
  assert.equal(state.settlementTotals.inFlightIncomingExcluded, "40000000");
  assert.equal(state.settlementTotals.availableCapital, "70000000");

  // Target balance vs incremental shortfall
  const interp = interpretObjectiveDeterministic(obj, state);
  assert.equal(interp.targetBalance, "100000000");
  assert.equal(interp.currentlyAvailable, "70000000");
  assert.equal(interp.alreadyCovered, "70000000");
  assert.equal(interp.incrementalShortfall, "30000000");

  // Protected reserve floor: spendable from 70_000_000 minus 20_000_000 reserve = 50_000_000
  const decisionId = randomUUID();
  const planId = randomUUID();
  await sql(
    `insert into financial_decisions
      (id, workspace_id, environment, objective_id, objective_revision, world_revision_hash, policy_version, model_version, status, selected_strategy_id, verification_passed, execution_eligible, payload)
     values ($1, $2, 'testnet', $3, $4, $5, $6, 'v1', 'selected', $7, true, true, '{}'::jsonb)`,
    [decisionId, ws.id, obj.id, "a".repeat(64), "b".repeat(64), policy.version, stratId]
  );
  await sql(
    `insert into execution_plans
      (id, workspace_id, environment, objective_id, objective_revision, decision_id, strategy_id, strategy_revision, world_revision_hash, policy_version, recovery_revision, status, remaining_shortfall, confirmed_settled, expires_at)
     values ($1, $2, 'testnet', $3, $4, $5, $6, 's-rev', $7, $8, 0, 'executing', 80000000, 0, $9)`,
    [planId, ws.id, obj.id, "a".repeat(64), decisionId, stratId, "b".repeat(64), policy.version, atMin(25)]
  );

  // Reconcile 1 intermediate uniswap-swap (with ETH gas) + 1 partial local-swap (30 USDC out, HBAR gas)
  const swapOp = (
    await sql(
      `insert into execution_plan_operations
        (workspace_id, plan_id, execution_id, operation_key, sequence_order, kind, network, protocol,
         input_asset_id, output_asset_id, input_amount, expected_output_amount, min_output_amount, max_fee_usdc,
         expected_effects, settlement_verification, wallet_id, authorization_id, status, tx_reference, submitted_at)
       values ($1, $2, $3, 'uni-leg', 0, 'uniswap-swap', 'unichain-sepolia', 'uniswap-v3',
         $4, $4, 30000000, 30000000, 29500000, 5000000,
         '{"sender":"0x1111111111111111111111111111111111119035","recipient":"0x1111111111111111111111111111111111119035"}'::jsonb,
         '{"sender":"0x1111111111111111111111111111111111119035","recipient":"0x1111111111111111111111111111111111119035","router":"0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4"}'::jsonb,
         $5, $6, 'submitted', $7, $8) returning *`,
      [
        ws.id,
        planId,
        execId,
        SEPOLIA_USDC,
        wUniFund,
        authId,
        "0x" + "11".repeat(32),
        new Date(BASE_MS - 10_000).toISOString(),
      ]
    )
  ).rows[0];

  const { encodeAbiParameters, encodeEventTopics, getAbiItem } = await import("viem");
  const evmAbi = parseAbi([
    "event Transfer(address indexed from, address indexed to, uint256 value)",
    "event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)",
  ]);
  const mkLog = (address, eventName, args) => {
    const item = getAbiItem({ abi: evmAbi, name: eventName });
    const nonIdx = item.inputs.filter((x) => !x.indexed);
    return {
      address,
      topics: encodeEventTopics({ abi: evmAbi, eventName, args }),
      data: encodeAbiParameters(nonIdx, nonIdx.map((x) => args[x.name])),
    };
  };
  const uniAddr = "0x1111111111111111111111111111111111119035";
  const uniPoolAddr = "0xabababababababababababababababababababab";
  const uniRes = await reconcileOperationOutcome(db, owner, ws.id, {
    operationId: swapOp.id,
    nowIso: new Date(BASE_MS).toISOString(),
    adapters: {
      fetchEvmReceipt: async () => ({
        currentBlockNumber: 1005n,
        receipt: {
          status: "success",
          blockNumber: 1000n,
          from: uniAddr,
          to: "0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4",
          gasUsed: 120_000n,
          effectiveGasPrice: 1_000_000_000n,
          logs: [
            mkLog(uniPoolAddr, "Swap", {
              sender: uniAddr,
              recipient: uniAddr,
              amount0: 30_000_000n,
              amount1: -30_000_000n,
              sqrtPriceX96: 79228162514264337593543950336n,
              liquidity: 1_000_000n,
              tick: 0,
            }),
            mkLog(SEPOLIA_USDC, "Transfer", { from: uniAddr, to: uniPoolAddr, value: 30_000_000n }),
            mkLog(SEPOLIA_USDC, "Transfer", { from: uniPoolAddr, to: uniAddr, value: 30_000_000n }),
          ],
        },
      }),
    },
  });
  assert.equal(uniRes.proof.verified, true);
  // Intermediate swap MUST NOT advance destination settlement (snapshot 100 USDC > target 100? Wait: snapshot was 100 USDC on settlement, let's verify confirmedAcquiredByExecutions = 0!)
  const afterIntermediate = await evaluateObjectiveSettlementStatus(db, owner, ws.id, { objectiveId: obj.id, planId });
  assert.equal(afterIntermediate.confirmedAcquiredByExecutions, "0");

  // Reconcile partial local-swap with actual Hedera fee recorded in execution_operations
  const localRouter = saucer.SAUCERSWAP.testnet.router;
  const localOp = (
    await sql(
      `insert into execution_plan_operations
        (workspace_id, plan_id, execution_id, operation_key, sequence_order, kind, network, protocol,
         input_asset_id, output_asset_id, input_amount, expected_output_amount, min_output_amount, max_fee_usdc,
         expected_effects, settlement_verification, wallet_id, authorization_id, status, tx_reference, submitted_at)
       values ($1, $2, $3, 'local-leg', 1, 'local-swap', 'hedera-testnet', 'saucerswap-v1',
         'HBAR', $4, 1000000000, 30000000, 29500000, 5000000,
         $5::jsonb, $6::jsonb, $7, $8, 'submitted', '0.0.9035@1796478490.000000001', $9) returning *`,
      [
        ws.id,
        planId,
        execId,
        TESTNET_USDC,
        JSON.stringify({ sender: "0.0.9035", recipient: "0.0.9035", router: localRouter }),
        JSON.stringify({ sender: "0.0.9035", recipient: "0.0.9035", router: localRouter }),
        wSettlement,
        authId,
        new Date(BASE_MS - 5_000).toISOString(),
      ]
    )
  ).rows[0];

  const localRes = await reconcileOperationOutcome(db, owner, ws.id, {
    operationId: localOp.id,
    nowIso: new Date(BASE_MS + 10_000).toISOString(),
    adapters: {
      fetchHederaTx: async () => ({
        found: true,
        transactions: [
          {
            result: "SUCCESS",
            name: "CONTRACTCALL",
            entity_id: localRouter,
            nonce: "0",
            consensus_timestamp: String(Math.floor((BASE_MS + 5_000) / 1000)) + ".000000001",
            charged_tx_fee: "450000",
            transfers: [{ account: "0.0.9035", amount: "-1000450000" }],
            token_transfers: [{ token_id: TESTNET_USDC, account: "0.0.9035", amount: "30000000" }],
          },
        ],
        contractResult: { contract_id: localRouter, from: hedera.evmAddress("0.0.9035") },
      }),
    },
  });
  assert.equal(localRes.proof.verified, true);
  assert.equal(localRes.proof.evidence.actualFeeAmount, "450000");

  // Also test sunk cost & partial settlement reconstruction in recovery
  await sql(
    `insert into execution_operations
      (workspace_id, execution_id, wallet_id, network, sequence, kind, asset_id, amount, fee_asset_id, fee_amount, idempotency_key, transaction_id, status, confirmed_at)
     values ($1, $2, $3, 'hedera-testnet', 2, 'local-swap', $4, 30000000, $4, 250000, 'op-acct-0903', '0.0.9035@1796478490.000000002', 'confirmed', $5)`,
    [ws.id, execId, wSettlement, TESTNET_USDC, new Date(BASE_MS + 5_000).toISOString()]
  );

  const recSnap = {
    snapshotId: "snap-acct",
    revisionHash: state.revisionHash,
    workspaceId: ws.id,
    environment: "testnet",
    objectiveId: obj.id,
    capturedAt: new Date(BASE_MS).toISOString(),
    policyVersion: policy.version,
    freshness: { overall: "fresh", staleDomains: [] },
    state,
    liquidity: null,
    temporal: {
      workspaceId: ws.id,
      environment: "testnet",
      objectiveId: obj.id,
      evaluatedAt: new Date(BASE_MS).toISOString(),
      deadline: obj.deadline,
      timeRemainingSeconds: 1800,
      buckets: {
        currentlyAvailable: state.settlementTotals.availableCapital,
        confirmedFutureCommitments: "0",
        estimatedIncoming: "40000000",
        conditionalLiquidity: "0",
        uncertainLiquidity: "0",
        unavailableLiquidity: "30000000",
      },
      currentShortfall: "30000000",
      peakProjectedShortfall: "30000000",
      potentialDeadlineViolation: false,
      timeline: [],
      routeCriticalPaths: [],
      limitations: [],
    },
    evidence: {
      workspaceId: ws.id,
      environment: "testnet",
      objectiveId: obj.id,
      evaluatedAt: new Date(BASE_MS).toISOString(),
      records: [],
      validEvidenceIds: [],
      conflictingClaimsDetected: false,
      overlapClusters: [],
      invalidatedDependencyCount: 0,
      evsiInputs: {
        remainingIntelligenceBudgetUsdc: "5000000",
        unresolvedUncertaintyDimensions: [],
        eligibleCandidateProviders: [],
      },
      limitations: [],
    },
    risk: null,
    adaptive: {
      workspaceId: ws.id,
      environment: "testnet",
      evaluatedAt: new Date(BASE_MS).toISOString(),
      activeCalibrations: [],
      quarantinedObservationCount: 0,
      calibrationVersionMap: {},
      limitations: [],
    },
    dependencies: [],
    limitations: [],
  };

  const recon = await reconstructRecoveryState(db, owner, ws.id, obj, recSnap, {
    nowIso: new Date(BASE_MS + 10_000).toISOString(),
  });
  assert.equal(recon.sunkCostUsdc, "250000");
  assert.equal(recon.finalizedSettlement, "30000000");
  assert.equal(recon.inFlightCapitalExcluded, "40000000");
  // Available (70M) + finalized post-snapshot (30M) = 100M -> 0 shortfall without counting in-flight 40M
  assert.equal(recon.remainingObjectiveShortfall, "0");
});

// ============================================================================
// 2. Mandatory Original Treasury Scenario
// ============================================================================

let treasuryScenarioSeq = 0;

async function seedOriginalTreasuryScenario(name, externalOutAmount, externalConfirmedOffsetMin) {
  const seq = ++treasuryScenarioSeq;
  const { ws, policy, wSettlement } = await createAuditWorkspace(name, {
    settlementAccountId: "0.0.9036",
    minTreasuryReserveUsdc: 0,
  });
  const wUni = (
    await sql(
      `insert into wallets (workspace_id, environment, network, address, role)
       values ($1, 'testnet', 'unichain-sepolia', '0x2222222222222222222222222222222222229036', 'funding') returning id`,
      [ws.id]
    )
  ).rows[0].id;

  const deadlineIso = atMin(10); // 10-minute deadline
  const obj = await store.createObjective(db, owner, ws.id, {
    name: "Original Treasury 100 USDC",
    destinationAccountId: "0.0.9036",
    asset: "USDC",
    targetAmount: "100000000", // 100 USDC
    deadline: deadlineIso,
    constraints: {
      maxExecutionCostUsdc: 25,
      maxIntelligenceBudgetUsdc: 5,
      maxCapitalExpenditureUsdc: 500,
      maxSlippageBps: 150,
      minTreasuryReserveUsdc: 0,
      allowCrossChainFunding: true,
      requireHumanApproval: true,
      allowedFundingSources: ["hedera_local", "cross_chain"],
      allowedFundingNetworks: ["hedera", "unichain"],
      allowedFundingAssets: ["USDC", "HBAR"],
      executionRestrictions: "",
    },
  });

  // Initial Hedera snapshot = 20 USDC (20_000_000)
  await sql(
    `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at)
     values ($1, $2, 'hedera-testnet', $3, '20000000', 'mirror_node', $4)`,
    [ws.id, wSettlement, TESTNET_USDC, new Date(BASE_MS).toISOString()]
  );

  const state = await buildFinancialStateSnapshot(db, owner, ws.id, {
    objectiveId: obj.id,
    nowIso: new Date(BASE_MS + 1000).toISOString(),
  });
  const interp = interpretObjectiveDeterministic(obj, state);
  assert.equal(interp.targetBalance, "100000000");
  assert.equal(interp.currentlyAvailable, "20000000");
  assert.equal(interp.alreadyCovered, "20000000");
  assert.equal(interp.incrementalShortfall, "80000000"); // 100 - 20 = 80 USDC

  const stratId = (
    await sql(
      `insert into strategies (workspace_id, objective_id, category, allocations, operations, estimated_settlement, estimated_cost_usdc, verification)
       values ($1, $2, 'mixed', '[]'::jsonb, '[]'::jsonb, 80000000, 300000, 'passed') returning id`,
      [ws.id, obj.id]
    )
  ).rows[0].id;
  const authId = (
    await sql(
      `insert into authorizations (workspace_id, policy_id, objective_id, strategy_id, approved_operations, max_amount_usdc, authorized_by, reference, expires_at, scope_payload)
       values ($1, $2, $3, $4, array['local-swap', 'cross-chain-transfer', 'destination-verify'], 200000000, $5, $6, $7, '{"recipient":"0.0.9036"}'::jsonb) returning id`,
      [ws.id, policy.id, obj.id, stratId, owner, `auth-${randomUUID().slice(0, 8)}`, atMin(60)]
    )
  ).rows[0].id;
  const execId = (
    await sql(
      `insert into executions (workspace_id, objective_id, strategy_id, authorization_id, status, idempotency_key)
       values ($1, $2, $3, $4, 'executing', $5) returning id`,
      [ws.id, obj.id, stratId, authId, `exec-${randomUUID().slice(0, 8)}`]
    )
  ).rows[0].id;
  const decId = randomUUID();
  const planId = randomUUID();
  await sql(
    `insert into financial_decisions
      (id, workspace_id, environment, objective_id, objective_revision, world_revision_hash, policy_version, model_version, status, selected_strategy_id, verification_passed, execution_eligible, payload)
     values ($1, $2, 'testnet', $3, $4, $5, $6, 'v1', 'selected', $7, true, true, '{}'::jsonb)`,
    [decId, ws.id, obj.id, "c".repeat(64), "d".repeat(64), policy.version, stratId]
  );
  await sql(
    `insert into execution_plans
      (id, workspace_id, environment, objective_id, objective_revision, decision_id, strategy_id, strategy_revision, world_revision_hash, policy_version, recovery_revision, status, remaining_shortfall, confirmed_settled, expires_at)
     values ($1, $2, 'testnet', $3, $4, $5, $6, 's-rev', $7, $8, 0, 'executing', 80000000, 0, $9)`,
    [planId, ws.id, obj.id, "c".repeat(64), decId, stratId, "d".repeat(64), policy.version, deadlineIso]
  );

  // Local leg: 30 USDC settled at T0 + 5m (before 10m deadline)
  const localRouter = saucer.SAUCERSWAP.testnet.router;
  const localOp = (
    await sql(
      `insert into execution_plan_operations
        (workspace_id, plan_id, execution_id, operation_key, sequence_order, kind, network, protocol,
         input_asset_id, output_asset_id, input_amount, expected_output_amount, min_output_amount, max_fee_usdc,
         expected_effects, settlement_verification, wallet_id, authorization_id, status, tx_reference, submitted_at)
       values ($1, $2, $3, 'local-30', 0, 'local-swap', 'hedera-testnet', 'saucerswap-v1',
         'HBAR', $4, 1000000000, 30000000, 30000000, 5000000,
         $5::jsonb, $6::jsonb, $7, $8, 'submitted', $9, $10) returning *`,
      [
        ws.id,
        planId,
        execId,
        TESTNET_USDC,
        JSON.stringify({ sender: "0.0.9036", recipient: "0.0.9036", router: localRouter }),
        JSON.stringify({ sender: "0.0.9036", recipient: "0.0.9036", router: localRouter }),
        wSettlement,
        authId,
        `0.0.9036@${Math.floor(BASE_MS / 1000)}.${String(seq * 10 + 1).padStart(9, "0")}`,
        atMin(1),
      ]
    )
  ).rows[0];

  await reconcileOperationOutcome(db, owner, ws.id, {
    operationId: localOp.id,
    nowIso: atMin(5),
    adapters: {
      fetchHederaTx: async () => ({
        found: true,
        transactions: [
          {
            result: "SUCCESS",
            name: "CONTRACTCALL",
            entity_id: localRouter,
            nonce: "0",
            consensus_timestamp: `${Math.floor(Date.parse(atMin(5)) / 1000)}.${String(seq * 10 + 1).padStart(9, "0")}`,
            charged_tx_fee: "300000",
            transfers: [{ account: "0.0.9036", amount: "-1000300000" }],
            token_transfers: [{ token_id: TESTNET_USDC, account: "0.0.9036", amount: "30000000" }],
          },
        ],
        contractResult: { contract_id: localRouter, from: hedera.evmAddress("0.0.9036") },
      }),
    },
  });

  // External bridge destination leg
  const cctId = (
    await sql(
      `insert into cross_chain_transfers
        (workspace_id, objective_id, execution_id, protocol, source_network, destination_network, source_eid, destination_eid,
         source_token, destination_token, sender_address, recipient_address, amount_in, min_amount_out, native_fee_wei, status)
       values
        ($1, $2, $3, 'usdt0-oft-v2', 'unichain-sepolia', 'hedera-testnet', 40362, 40285,
         $4, $5, '0x2222222222222222222222222222222222229036', '0.0.9036', 50000000, $6, '100000000000000', 'in_flight')
       returning id`,
      [ws.id, obj.id, execId, SEPOLIA_USDC, TESTNET_USDC, externalOutAmount]
    )
  ).rows[0].id;

  const guid = "0x" + "aa".repeat(32);
  const extDestOp = (
    await sql(
      `insert into execution_plan_operations
        (workspace_id, plan_id, execution_id, operation_key, sequence_order, kind, network, protocol,
         input_asset_id, output_asset_id, input_amount, expected_output_amount, min_output_amount, max_fee_usdc,
         expected_effects, settlement_verification, wallet_id, authorization_id, cross_chain_transfer_id, status, expires_at, submitted_at)
       values ($1, $2, $3, 'ext-dest-50', 1, 'destination-verify', 'hedera-testnet', 'usdt0-oft-v2',
         $4, $4, 50000000, 50000000, $5, 5000000,
         '{"recipient":"0.0.9036"}'::jsonb, $6::jsonb, $7, $8, $9, 'submitted', $10, $11) returning *`,
      [
        ws.id,
        planId,
        execId,
        TESTNET_USDC,
        externalOutAmount,
        JSON.stringify({ recipient: "0.0.9036", tokenId: TESTNET_USDC, guid }),
        wSettlement,
        authId,
        cctId,
        atMin(20),
        atMin(1),
      ]
    )
  ).rows[0];

  await reconcileOperationOutcome(db, owner, ws.id, {
    operationId: extDestOp.id,
    nowIso: atMin(externalConfirmedOffsetMin),
    adapters: {
      fetchBridgeDelivery: async () => ({
        found: true,
        arrived: true,
        guid,
        destinationTxId: `0.0.9036@${Math.floor(Date.parse(atMin(externalConfirmedOffsetMin)) / 1000)}.${String(seq * 10 + 2).padStart(9, "0")}`,
        consensusTimestamp: `${Math.floor(Date.parse(atMin(externalConfirmedOffsetMin)) / 1000)}.${String(seq * 10 + 2).padStart(9, "0")}`,
        recipient: "0.0.9036",
        tokenId: TESTNET_USDC,
        deliveredAmount: externalOutAmount,
      }),
    },
  });

  void wUni;
  return { ws, obj, planId, state };
}

test("2.1 Mandatory Treasury Scenario: 20 + 30 + 50 = 100 settled, and 1% external reduction (49.50) leaves 500_000 shortfall", async () => {
  // Full mixed timely completion (20 existing + 30 local + 50 external = 100 USDC)
  const timely = await seedOriginalTreasuryScenario("Treasury Full 0903", "50000000", 8);
  const fullStatus = await evaluateObjectiveSettlementStatus(db, owner, timely.ws.id, {
    objectiveId: timely.obj.id,
    planId: timely.planId,
  });
  assert.equal(fullStatus.targetAmount, "100000000");
  assert.equal(fullStatus.confirmedAcquiredByExecutions, "80000000");
  assert.equal(fullStatus.currentConfirmedBalance, "100000000");
  assert.equal(fullStatus.remainingShortfall, "0");
  assert.equal(fullStatus.completed, true);

  // 1% reduction in external output: 50_000_000 * 9900 / 10000 = 49_500_000 -> total 99_500_000, shortfall 500_000
  const externalReduced = refBpsFloor(50_000_000n, 9900);
  assert.equal(externalReduced, 49_500_000n);
  const slippageCase = await seedOriginalTreasuryScenario("Treasury 1pct Reduced 0903", externalReduced.toString(), 8);
  const partialStatus = await evaluateObjectiveSettlementStatus(db, owner, slippageCase.ws.id, {
    objectiveId: slippageCase.obj.id,
    planId: slippageCase.planId,
  });
  assert.equal(partialStatus.confirmedAcquiredByExecutions, "79500000");
  assert.equal(partialStatus.currentConfirmedBalance, "99500000");
  assert.equal(partialStatus.remainingShortfall, "500000");
  assert.equal(partialStatus.completed, false);
});

test("2.2 Mandatory Treasury Scenario (Temporal/Twin): external 50 USDC ETA after 10m deadline is excluded from timely available capital", async () => {
  const { ws, wSettlement } = await createAuditWorkspace("Treasury Late ETA Temporal 0903", {
    settlementAccountId: "0.0.9037",
    minTreasuryReserveUsdc: 0,
  });
  const obj = await store.createObjective(db, owner, ws.id, {
    name: "Treasury 10m Deadline",
    destinationAccountId: "0.0.9037",
    asset: "USDC",
    targetAmount: "100000000",
    deadline: atMin(10),
    constraints: {
      maxExecutionCostUsdc: 25,
      maxIntelligenceBudgetUsdc: 5,
      maxCapitalExpenditureUsdc: 500,
      maxSlippageBps: 100,
      minTreasuryReserveUsdc: 0,
      allowCrossChainFunding: true,
      requireHumanApproval: true,
      allowedFundingSources: ["hedera_local", "cross_chain"],
      allowedFundingNetworks: ["hedera", "unichain"],
      allowedFundingAssets: ["USDC", "HBAR"],
      executionRestrictions: "",
    },
  });

  // 20 existing + 30 already settled locally = 50 USDC on settlement account
  await sql(
    `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at)
     values ($1, $2, 'hedera-testnet', $3, '50000000', 'mirror_node', $4)`,
    [ws.id, wSettlement, TESTNET_USDC, new Date(BASE_MS).toISOString()]
  );

  // External 50 USDC is in_flight with ETA = T0 + 12m (past 10m deadline)
  await sql(
    `insert into cross_chain_transfers
      (workspace_id, objective_id, protocol, source_network, destination_network, source_eid, destination_eid,
       source_token, destination_token, sender_address, recipient_address, amount_in, min_amount_out, native_fee_wei, status, quote_payload, source_confirmed_at)
     values
      ($1, $2, 'usdt0-oft-v2', 'unichain-sepolia', 'hedera-testnet', 40362, 40285,
       $3, $4, '0x2222222222222222222222222222222222229037', '0.0.9037', 50500000, 50000000, '100000000000000', 'in_flight', $5, $6)`,
    [ws.id, obj.id, SEPOLIA_USDC, TESTNET_USDC, JSON.stringify({ etaIso: atMin(12) }), new Date(BASE_MS).toISOString()]
  );

  const state = await buildFinancialStateSnapshot(db, owner, ws.id, {
    objectiveId: obj.id,
    nowIso: new Date(BASE_MS + 1000).toISOString(),
  });
  // Only 50 USDC (20 + 30) counts toward available; in-flight 50 USDC is strictly excluded
  assert.equal(state.settlementTotals.availableCapital, "50000000");
  assert.equal(state.settlementTotals.inFlightIncomingExcluded, "50000000");

  const temporal = await evaluateTemporalHorizon(db, owner, ws.id, {
    objectiveId: obj.id,
    state,
    nowIso: new Date(BASE_MS + 1000).toISOString(),
  });
  assert.equal(temporal.buckets.currentlyAvailable, "50000000");
  assert.equal(temporal.buckets.estimatedIncoming, "50000000");
  assert.equal(temporal.currentShortfall, "50000000");
  assert.equal(temporal.peakProjectedShortfall, "50000000");
  assert.equal(temporal.potentialDeadlineViolation, true);

  // Critical path with conservative duration 720s > 600s deadline must fail conservative temporal feasibility
  const lateRouteCp = computeOperationCriticalPath({
    routeId: "late-ext-50",
    nodes: [{ nodeId: "bridge", label: "Bridge 12m", dependsOn: [], expectedSeconds: 600, conservativeSeconds: 720 }],
    nowIso: new Date(BASE_MS).toISOString(),
    deadlineIso: atMin(10),
  });
  assert.equal(lateRouteCp.temporallyFeasibleConservative, false);
  assert.equal(lateRouteCp.conservativeRemainingSlackSeconds, -120);
});

test("2.3 [REGRESSION: execution-reconcile.ts#L2534-L2675] Post-deadline external arrival (T0+12m > T0+10m deadline) must NOT mark objective completed", async () => {
  // Local 30 USDC settled at T0+5m (timely); External 50 USDC arrives at T0+12m (AFTER 10m deadline!)
  const lateCase = await seedOriginalTreasuryScenario("Treasury PostDeadline Reg 0903", "50000000", 12);
  const status = await evaluateObjectiveSettlementStatus(db, owner, lateCase.ws.id, {
    objectiveId: lateCase.obj.id,
    planId: lateCase.planId,
  });
  // Only 20 + 30 = 50 USDC arrived before the 10-minute deadline; objective MUST NOT be completed!
  assert.equal(status.currentConfirmedBalance, "50000000");
  assert.equal(status.remainingShortfall, "50000000");
  assert.equal(status.completed, false);
});

// ============================================================================
// 3. Mandatory EVSI Mathematics
// ============================================================================

test("3.1 Mandatory EVSI Mathematics (A: $20/$600, B: $100/$100, P=0.2, TPR=0.9, TNR=0.9) against independent rational reference", () => {
  const outcomes = [
    { strategyId: "A", normalLoss: "2000", adverseLoss: "60000" },
    { strategyId: "B", normalLoss: "10000", adverseLoss: "10000" },
  ];

  // Independent check at $5.00 fee (500 cents)
  const ref5 = refTwoStateEvsi({
    pAdvRat: refRat(2n, 10n),
    sensRat: refRat(9n, 10n),
    specRat: refRat(9n, 10n),
    losses: [
      { normal: 2000n, adverse: 60_000n },
      { normal: 10_000n, adverse: 10_000n },
    ],
    totalCostBi: 500n,
  });
  assert.equal(ref5.l0, 10_000n); // E[Loss|A] = 0.8*2000 + 0.2*60000 = 13600, E[Loss|B] = 10000
  assert.equal(ref5.l1, 5_240n);
  assert.equal(ref5.gross, 4_760n);
  assert.equal(ref5.evpi, 6_400n);
  assert.equal(ref5.totalWithInfo, 5_740n);
  assert.equal(ref5.net, 4_260n);

  const evsi5 = computeBayesianEvsi({
    unit: "usd_cents",
    adversePriorProbability: 0.2,
    signalSensitivity: 0.9,
    signalSpecificity: 0.9,
    strategyOutcomes: outcomes,
    acquisitionCost: "500",
  });
  assert.equal(evsi5.expectedLossWithoutInfo, ref5.l0.toString());
  assert.equal(evsi5.expectedLossWithInfoBeforeCost, ref5.l1.toString());
  assert.equal(evsi5.grossEvsi, ref5.gross.toString());
  assert.equal(evsi5.evpiUpperBound, ref5.evpi.toString());
  assert.equal(evsi5.totalExpectedLossWithInfo, ref5.totalWithInfo.toString());
  assert.equal(evsi5.netInformationValue, ref5.net.toString());
  assert.equal(evsi5.decision, "acquire_x402");

  // Independent check at $60.00 fee (6000 cents)
  const ref60 = refTwoStateEvsi({
    pAdvRat: refRat(2n, 10n),
    sensRat: refRat(9n, 10n),
    specRat: refRat(9n, 10n),
    losses: [
      { normal: 2000n, adverse: 60_000n },
      { normal: 10_000n, adverse: 10_000n },
    ],
    totalCostBi: 6000n,
  });
  assert.equal(ref60.net, -1_240n);

  const evsi60 = computeBayesianEvsi({
    unit: "usd_cents",
    adversePriorProbability: 0.2,
    signalSensitivity: 0.9,
    signalSpecificity: 0.9,
    strategyOutcomes: outcomes,
    acquisitionCost: "6000",
  });
  assert.equal(evsi60.grossEvsi, "4760");
  assert.equal(evsi60.totalExpectedLossWithInfo, "11240");
  assert.equal(evsi60.netInformationValue, "-1240");
  assert.equal(evsi60.decision, "skip_negative_net_value");
});

test("3.2 EVSI edge cases: zero-value, perfect, misleading/flipped, missing priors, diminishing marginal EVSI, delay cost, overlap cluster", () => {
  const outcomes = [
    { strategyId: "A", normalLoss: "2000", adverseLoss: "60000" },
    { strategyId: "B", normalLoss: "10000", adverseLoss: "10000" },
  ];

  // 1. Zero-value signal (TPR = 0.5, TNR = 0.5 -> uninformative)
  const zeroSig = computeBayesianEvsi({
    unit: "usd_cents",
    adversePriorProbability: 0.2,
    signalSensitivity: 0.5,
    signalSpecificity: 0.5,
    strategyOutcomes: outcomes,
    acquisitionCost: "500",
  });
  assert.equal(zeroSig.grossEvsi, "0");
  assert.equal(zeroSig.decision, "skip_no_decision_impact");

  // 2. Perfect signal (TPR = 1, TNR = 1 -> grossEvsi === evpiUpperBound === 6400)
  const perfSig = computeBayesianEvsi({
    unit: "usd_cents",
    adversePriorProbability: 0.2,
    signalSensitivity: 1,
    signalSpecificity: 1,
    strategyOutcomes: outcomes,
    acquisitionCost: "500",
  });
  assert.equal(perfSig.grossEvsi, perfSig.evpiUpperBound);
  assert.equal(perfSig.grossEvsi, "6400");
  assert.equal(perfSig.netInformationValue, "5900");

  // 3. Misleading/flipped signal (TPR = 0.1, TNR = 0.1): Bayesian posterior inverts interpretation cleanly
  const flippedSig = computeBayesianEvsi({
    unit: "usd_cents",
    adversePriorProbability: 0.2,
    signalSensitivity: 0.1,
    signalSpecificity: 0.1,
    strategyOutcomes: outcomes,
    acquisitionCost: "500",
  });
  assert.equal(flippedSig.expectedLossWithInfoBeforeCost, "5240");
  assert.equal(flippedSig.grossEvsi, "4760");
  assert.equal(flippedSig.signalBreakdown?.find((s) => s.signal === "adverse_signal")?.chosenStrategy, "A");
  assert.equal(flippedSig.signalBreakdown?.find((s) => s.signal === "normal_signal")?.chosenStrategy, "B");

  // Weak noisy signal (TPR = 0.55, TNR = 0.55) does not flip baseline decision -> grossEvsi = 0
  const weakNoisy = computeBayesianEvsi({
    unit: "usd_cents",
    adversePriorProbability: 0.2,
    signalSensitivity: 0.55,
    signalSpecificity: 0.55,
    strategyOutcomes: outcomes,
    acquisitionCost: "500",
  });
  assert.equal(weakNoisy.grossEvsi, "0");
  assert.equal(weakNoisy.decision, "skip_no_decision_impact");

  // 4. Missing priors: refuses fabricated probability
  const missingPrior = computeBayesianEvsi({
    unit: "usd_cents",
    adversePriorProbability: null,
    signalSensitivity: 0.9,
    signalSpecificity: 0.9,
    strategyOutcomes: outcomes,
    acquisitionCost: "500",
  });
  assert.equal(missingPrior.estimationMethod, "insufficient_probability_data");
  assert.equal(missingPrior.grossEvsi, null);
  assert.equal(missingPrior.decision, "insufficient_data_skip");

  // 5. Diminishing marginal EVSI after prior acquisition:
  // Observing normal_signal on signal 1 updates P(adverse | norm_sig) = (0.2*0.1) / (0.2*0.1 + 0.8*0.9) = 0.02 / 0.74 = 1/37
  const posteriorAdv = 0.02 / 0.74;
  const refMarginal = refTwoStateEvsi({
    pAdvRat: refRat(1n, 37n),
    sensRat: refRat(9n, 10n),
    specRat: refRat(9n, 10n),
    losses: [
      { normal: 2000n, adverse: 60_000n },
      { normal: 10_000n, adverse: 10_000n },
    ],
    totalCostBi: 500n,
  });
  // L0 = 132000/37 ≈ 3568, L1 = 115800/37 ≈ 3130, gross EVSI = 16200/37 ≈ 438 (< 500 fee!)
  assert.equal(refMarginal.gross, 438n);
  assert.equal(refMarginal.net, -62n);

  const marginalSecond = computeBayesianEvsi({
    unit: "usd_cents",
    adversePriorProbability: posteriorAdv,
    signalSensitivity: 0.9,
    signalSpecificity: 0.9,
    strategyOutcomes: outcomes,
    acquisitionCost: "500",
  });
  assert.equal(marginalSecond.grossEvsi, refMarginal.gross.toString());
  assert.equal(marginalSecond.netInformationValue, refMarginal.net.toString());
  assert.equal(marginalSecond.decision, "skip_negative_net_value");

  // 6. Delay cost turns positive EVSI negative
  const delayExceeds = computeBayesianEvsi({
    unit: "usd_cents",
    adversePriorProbability: 0.2,
    signalSensitivity: 0.9,
    signalSpecificity: 0.9,
    strategyOutcomes: outcomes,
    acquisitionCost: "500",
    delayCost: "4500",
  });
  assert.equal(delayExceeds.totalExpectedLossWithInfo, "10240");
  assert.equal(delayExceeds.netInformationValue, "-240");
  assert.equal(delayExceeds.decision, "skip_negative_net_value");

  // 7. Overlapping cluster skip via optimizeInformationPortfolio
  const gapSnap = {
    snapshotId: "s-evsi",
    revisionHash: "r-evsi",
    workspaceId: "w-evsi",
    environment: "testnet",
    objectiveId: "obj-evsi",
    capturedAt: new Date(BASE_MS).toISOString(),
    policyVersion: 1,
    freshness: { overall: "fresh", staleDomains: [] },
    state: {
      snapshotId: "s-evsi",
      revisionHash: "r-evsi",
      workspaceId: "w-evsi",
      environment: "testnet",
      capturedAt: new Date(BASE_MS).toISOString(),
      settlementNetwork: "hedera-testnet",
      settlementAsset: resolveAssetIdentity("hedera-testnet", TESTNET_USDC),
      policy: {
        ...DEFAULT_FINANCIAL_POLICY,
        id: "pol",
        workspaceId: "w-evsi",
        createdAt: new Date(BASE_MS).toISOString(),
        version: 1,
        createdBy: owner,
      },
      ledgers: [
        {
          asset: resolveAssetIdentity("hedera-testnet", TESTNET_USDC),
          walletId: "w1",
          walletAddress: "0.0.1",
          walletRole: "settlement",
          observedTotal: "50000000",
          availableCapital: "50000000",
          reservedCapital: "0",
          committedCapital: "0",
          inFlightCapital: "0",
          finalizedCapital: "0",
          tokenAssociated: true,
          allowances: {},
          meta: {
            epistemic: "observed",
            source: "mirror_node",
            observedAt: new Date(BASE_MS).toISOString(),
            freshness: "fresh",
            ageMs: 0,
            verified: true,
            blockOrConsensusRef: "1",
          },
        },
      ],
      settlementTotals: {
        observedBalance: "50000000",
        availableCapital: "50000000",
        reservedCapital: "0",
        committedCapital: "0",
        inFlightIncomingExcluded: "0",
        finalizedCapital: "0",
        epistemic: "observed",
      },
      obligations: [],
      objectives: [],
      pendingOperationsCount: 0,
      pendingCrossChainCount: 0,
      activeAuthorizationsCount: 0,
      networkAvailability: {
        "hedera-testnet": { status: "available", detail: "ok" },
        "hedera-mainnet": { status: "available", detail: "ok" },
        "unichain-sepolia": { status: "available", detail: "ok" },
        "unichain-mainnet": { status: "available", detail: "ok" },
      },
      inconsistencies: [],
    },
    liquidity: {
      workspaceId: "w-evsi",
      environment: "testnet",
      objectiveId: "obj-evsi",
      evaluatedAt: new Date(BASE_MS).toISOString(),
      targetAsset: resolveAssetIdentity("hedera-testnet", TESTNET_USDC),
      requiredAmount: "50000000",
      candidates: [
        {
          routeId: "cc",
          category: "cross_chain",
          protocols: ["usdt0-oft-v2"],
          operations: ["cross-chain-transfer"],
          sourceAsset: resolveAssetIdentity("unichain-sepolia", SEPOLIA_USDC),
          destinationAsset: resolveAssetIdentity("hedera-testnet", TESTNET_USDC),
          mode: "exact_output",
          requestedAmount: "50000000",
          spotReferenceOut: "50000000",
          executableAmountIn: "50000000",
          executableExpectedOut: "50000000",
          executableMinOut: "49500000",
          priceImpactBps: 5,
          maxSlippageBps: 100,
          poolReserves: null,
          minimumTransactionAmount: "1",
          approvalRequired: false,
          associationSatisfied: true,
          destinationCompatible: true,
          estimatedSettlementSeconds: null,
          quotedAt: new Date(BASE_MS).toISOString(),
          expiresAt: atMin(30),
          costs: {
            protocolFeeBaseUnits: "0",
            protocolFeeAsset: resolveAssetIdentity("hedera-testnet", TESTNET_USDC),
            networkFeeBaseUnits: "0",
            networkFeeAsset: resolveAssetIdentity("hedera-testnet", "HBAR"),
            bridgeFeeBaseUnits: "0",
            bridgeFeeAsset: null,
            totalEstimatedCostUsdc: "100000",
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
          primaryStatus: "available",
          blockers: [],
          epistemic: "estimated",
        },
      ],
      limitations: [],
    },
    temporal: {
      workspaceId: "w-evsi",
      environment: "testnet",
      objectiveId: "obj-evsi",
      evaluatedAt: new Date(BASE_MS).toISOString(),
      deadline: atMin(60),
      timeRemainingSeconds: 3600,
      buckets: {
        currentlyAvailable: "50000000",
        confirmedFutureCommitments: "0",
        estimatedIncoming: "0",
        conditionalLiquidity: "0",
        uncertainLiquidity: "0",
        unavailableLiquidity: "0",
      },
      currentShortfall: "0",
      peakProjectedShortfall: "0",
      potentialDeadlineViolation: false,
      timeline: [],
      routeCriticalPaths: [],
      limitations: [],
    },
    evidence: {
      workspaceId: "w-evsi",
      environment: "testnet",
      objectiveId: "obj-evsi",
      evaluatedAt: new Date(BASE_MS).toISOString(),
      records: [],
      validEvidenceIds: [],
      conflictingClaimsDetected: false,
      overlapClusters: [
        {
          clusterKey: "cluster-lz-bridge",
          signalType: "bridge_settlement_duration",
          providerIds: ["p-cheap", "p-dup"],
          evidenceIds: [],
          redundantAcquisitionBlocked: false,
          reason: "Shared relayer telemetry source",
        },
      ],
      invalidatedDependencyCount: 0,
      evsiInputs: {
        remainingIntelligenceBudgetUsdc: "20000000",
        unresolvedUncertaintyDimensions: [],
        eligibleCandidateProviders: [
          { providerId: "p-cheap", ensName: "cheap.eth", serviceCategory: "bridge_telemetry", maxPriceUsdc: "500000", redundantWithActiveEvidence: false },
          { providerId: "p-dup", ensName: "dup.eth", serviceCategory: "bridge_telemetry", maxPriceUsdc: "1000000", redundantWithActiveEvidence: false },
        ],
      },
      limitations: [],
    },
    risk: null,
    adaptive: {
      workspaceId: "w-evsi",
      environment: "testnet",
      evaluatedAt: new Date(BASE_MS).toISOString(),
      activeCalibrations: [],
      quarantinedObservationCount: 0,
      calibrationVersionMap: {},
      limitations: [],
    },
    dependencies: [],
    limitations: [],
  };

  const stBridge = {
    strategyId: "A",
    strategyRevision: "r1",
    label: "Bridge",
    category: "cross_chain",
    fundingMode: "external",
    allocations: [],
    operations: [{ kind: "cross-chain-transfer", network: "unichain-sepolia", assetId: SEPOLIA_USDC, amount: "50000000" }],
    actionGraph: { nodes: [], edges: [], criticalPathIds: [] },
    incrementalFundingRequired: "50000000",
    estimatedSettlement: "50000000",
    estimatedCostUsdc: "2000000",
    expectedDurationSeconds: 180,
    conservativeDurationSeconds: 1800,
    evidenceDependencies: [],
    prerequisites: [],
    paretoOptimal: true,
    dominatedBy: null,
    tradeoffSummary: "",
    feasible: true,
    prunedReason: null,
  };
  const stLocal = {
    ...stBridge,
    strategyId: "B",
    label: "Local",
    category: "hedera_local",
    fundingMode: "local",
    operations: [{ kind: "local-swap", network: "hedera-testnet", assetId: "HBAR", amount: "50000000" }],
    estimatedCostUsdc: "10000000",
    conservativeDurationSeconds: 30,
  };
  const sims = [
    {
      strategyId: "A",
      worldRevisionHash: "r-evsi",
      scenarios: [
        {
          scenarioId: "delayed_settlement",
          description: "",
          conservativeCostUsdc: "60000000",
          conservativeSettlementOut: "50000000",
          conservativeDurationSeconds: 1800,
          feasibleUnderScenario: false,
          shortfallUnderScenario: "0",
          violatesDeadline: true,
          assumptions: [],
        },
      ],
      worstCaseLossUsdc: "60000000",
      worstCaseShortfallUsdc: "0",
      robustFeasible: false,
      empiricalMode: "conservative_scenario_fallback",
      reverseStressBoundaries: [],
      failureBoundaries: [],
      assumptions: [],
      limitations: [],
    },
    {
      strategyId: "B",
      worldRevisionHash: "r-evsi",
      scenarios: [],
      worstCaseLossUsdc: "10000000",
      worstCaseShortfallUsdc: "0",
      robustFeasible: true,
      empiricalMode: "conservative_scenario_fallback",
      reverseStressBoundaries: [],
      failureBoundaries: [],
      assumptions: [],
      limitations: [],
    },
  ];
  const objDummy = {
    id: "obj-evsi",
    workspaceId: "w-evsi",
    createdAt: new Date(BASE_MS).toISOString(),
    updatedAt: new Date(BASE_MS).toISOString(),
    network: "hedera-testnet",
    name: "Test",
    description: "",
    objectiveType: "target_settlement_balance",
    destinationAccountId: "0.0.1",
    assetId: TESTNET_USDC,
    targetAmount: "50000000",
    deadline: atMin(60),
    maxExecutionCostUsdc: "20000000",
    maxIntelligenceBudgetUsdc: "20000000",
    maxCapitalExpenditureUsdc: "200000000",
    minTreasuryReserveUsdc: "0",
    maxSlippageBps: 100,
    constraints: {},
    status: "active",
  };
  const gaps = detectInformationGaps(gapSnap, [stBridge, stLocal], sims);
  assert.ok(gaps.some((g) => g.dimension === "bridge_settlement_duration"));
  const portfolio = optimizeInformationPortfolio({
    objective: objDummy,
    snapshot: gapSnap,
    strategies: [stBridge, stLocal],
    simulations: sims,
    remainingIntelligenceBudgetUsdc: "20000000",
    providerSignalModels: {
      "p-cheap": { adversePriorProbability: 0.2, signalSensitivity: 0.9, signalSpecificity: 0.9 },
      "p-dup": { adversePriorProbability: 0.2, signalSensitivity: 0.9, signalSpecificity: 0.9 },
    },
  });
  assert.equal(portfolio.recommendedAcquisitions.length, 1);
  assert.equal(portfolio.recommendedAcquisitions[0].providerId, "p-cheap");
  assert.equal(portfolio.evaluations.find((e) => e.providerId === "p-dup")?.decision, "skip_redundant_overlap");
});

// ============================================================================
// 4. Statistical, Risk & Outlier Integrity
// ============================================================================

test("4.1 Analytical Wilson 95% intervals (0/0, 0/15, 3/20, 20/20) and linear quantiles", () => {
  for (const [k, n] of [[0, 0], [0, 15], [3, 20], [20, 20]]) {
    const got = computeWilsonInterval(k, n, 0.95);
    const exp = refWilson95(k, n);
    assert.equal(got.pointEstimate, exp.point);
    assert.ok(Math.abs(got.lower - exp.lower) < 1e-12, `Wilson lower mismatch for ${k}/${n}`);
    assert.ok(Math.abs(got.upper - exp.upper) < 1e-12, `Wilson upper mismatch for ${k}/${n}`);
  }
  assert.throws(() => computeWilsonInterval(-1, 5), { code: "invalid" });
  assert.throws(() => computeWilsonInterval(6, 5), { code: "invalid" });

  const raw = [42, 10, NaN, 25, 18, Infinity, 7, 31];
  const finite = [42, 10, 25, 18, 7, 31];
  const q = computeEmpiricalQuantiles(raw, "bps");
  assert.equal(q.sampleSize, 6);
  assert.equal(q.min, 7);
  assert.equal(q.max, 42);
  assert.ok(Math.abs(q.p10 - refQuantileType7(finite, 0.1)) < 1e-12);
  assert.ok(Math.abs(q.p25 - refQuantileType7(finite, 0.25)) < 1e-12);
  assert.ok(Math.abs(q.p50 - refQuantileType7(finite, 0.5)) < 1e-12);
  assert.ok(Math.abs(q.p75 - refQuantileType7(finite, 0.75)) < 1e-12);
  assert.ok(Math.abs(q.p90 - refQuantileType7(finite, 0.9)) < 1e-12);
  assert.equal(computeEmpiricalQuantiles([NaN], "bps"), null);
});

test("4.2 minRequiredSamples threshold fallback in world-uncertainty.ts (< 10 vs >= 10)", async () => {
  const { ws, policy, wSettlement } = await createAuditWorkspace("Threshold Risk 0903", {
    settlementAccountId: "0.0.9038",
    minTreasuryReserveUsdc: 0,
  });
  const obj = await store.createObjective(db, owner, ws.id, {
    name: "Risk Threshold",
    destinationAccountId: "0.0.9038",
    asset: "USDC",
    targetAmount: "10000000",
    deadline: atMin(60),
    constraints: {
      maxExecutionCostUsdc: 5,
      maxIntelligenceBudgetUsdc: 1,
      maxCapitalExpenditureUsdc: 100,
      maxSlippageBps: 100,
      minTreasuryReserveUsdc: 0,
      allowCrossChainFunding: false,
      requireHumanApproval: true,
      allowedFundingSources: ["hedera_local"],
      allowedFundingNetworks: ["hedera"],
      allowedFundingAssets: ["USDC", "HBAR"],
      executionRestrictions: "",
    },
  });
  const stratId = (
    await sql(
      `insert into strategies (workspace_id, objective_id, category, allocations, operations, estimated_settlement, estimated_cost_usdc, verification)
       values ($1, $2, 'hedera_local', '[]'::jsonb, '[]'::jsonb, 10000000, 100000, 'passed') returning id`,
      [ws.id, obj.id]
    )
  ).rows[0].id;
  const authId = (
    await sql(
      `insert into authorizations (workspace_id, policy_id, objective_id, strategy_id, approved_operations, max_amount_usdc, authorized_by, reference, expires_at)
       values ($1, $2, $3, $4, array['local-swap'], 100000000, $5, 'auth-risk-0903', $6) returning id`,
      [ws.id, policy.id, obj.id, stratId, owner, atMin(120)]
    )
  ).rows[0].id;

  const insertConfirmedTrial = async (idx, bps) => {
    const execId = (
      await sql(
        `insert into executions (workspace_id, objective_id, strategy_id, authorization_id, status, idempotency_key)
         values ($1, $2, $3, $4, 'settled', $5) returning id`,
        [ws.id, obj.id, stratId, authId, `exec-r-${idx}`]
      )
    ).rows[0].id;
    await sql(
      `insert into execution_operations (workspace_id, execution_id, wallet_id, network, sequence, kind, asset_id, amount, idempotency_key, transaction_id, status, confirmed_at)
       values ($1, $2, $3, 'hedera-testnet', 0, 'local-swap', $4, 10000000, $5, $6, 'confirmed', now())`,
      [ws.id, execId, wSettlement, TESTNET_USDC, `op-r-${idx}`, `0.0.9038@1700000000.${idx}`]
    );
    await sql(
      `insert into financial_observations (workspace_id, kind, execution_id, network, asset_id, estimated_amount, observed_amount, detail, observed_at, source, verification)
       values ($1, 'quote_to_fill', $2, 'hedera-testnet', $3, 10000000, 9990000, $4::jsonb, $5, 'mirror_node', 'verified')`,
      [
        ws.id,
        execId,
        TESTNET_USDC,
        JSON.stringify({ protocol: "saucerswap-v1", sizeBucket: "small", quoteToFillBps: bps }),
        new Date(BASE_MS - (20 - idx) * 60_000).toISOString(),
      ]
    );
  };

  for (let i = 0; i < 9; i++) await insertConfirmedTrial(i, 10 + i);

  await sql(
    `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at)
     values ($1, $2, 'hedera-testnet', $3, '10000000', 'mirror_node', $4),
            ($1, $2, 'hedera-testnet', 'HBAR', '50000000000', 'mirror_node', $4)`,
    [ws.id, wSettlement, TESTNET_USDC, new Date(BASE_MS).toISOString()]
  );

  const state = await buildFinancialStateSnapshot(db, owner, ws.id, { objectiveId: obj.id, nowIso: new Date(BASE_MS).toISOString() });
  const liq = {
    workspaceId: ws.id,
    environment: "testnet",
    objectiveId: obj.id,
    evaluatedAt: new Date(BASE_MS).toISOString(),
    targetAsset: resolveAssetIdentity("hedera-testnet", TESTNET_USDC),
    requiredAmount: "10000000",
    candidates: [
      {
        routeId: "hedera_local:saucerswap_v1:hbar_to_usdc",
        category: "hedera_local",
        protocols: ["saucerswap-v1"],
        operations: ["local-swap"],
        sourceAsset: resolveAssetIdentity("hedera-testnet", "HBAR"),
        destinationAsset: resolveAssetIdentity("hedera-testnet", TESTNET_USDC),
        mode: "exact_output",
        requestedAmount: "10000000",
        spotReferenceOut: "10000000",
        executableAmountIn: "1000000000",
        executableExpectedOut: "10000000",
        executableMinOut: "9900000",
        priceImpactBps: 10,
        maxSlippageBps: 100,
        poolReserves: { reserveIn: "1000000000000", reserveOut: "100000000000" },
        minimumTransactionAmount: "1",
        approvalRequired: false,
        associationSatisfied: true,
        destinationCompatible: true,
        estimatedSettlementSeconds: 5,
        quotedAt: new Date(BASE_MS).toISOString(),
        expiresAt: atMin(10),
        costs: {
          protocolFeeBaseUnits: "3000000",
          protocolFeeAsset: resolveAssetIdentity("hedera-testnet", "HBAR"),
          networkFeeBaseUnits: "5000000",
          networkFeeAsset: resolveAssetIdentity("hedera-testnet", "HBAR"),
          bridgeFeeBaseUnits: "0",
          bridgeFeeAsset: null,
          totalEstimatedCostUsdc: "100000",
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
        primaryStatus: "available",
        blockers: [],
        epistemic: "observed",
      },
    ],
    limitations: [],
  };

  // 9 trials < 10 -> fallback active, empirical quantiles withheld
  const risk9 = await evaluateFinancialRisk(db, owner, ws.id, { objectiveId: obj.id, state, liquidity: liq, nowIso: new Date(BASE_MS).toISOString() });
  assert.equal(risk9.insufficientHistoryFallbackActive, true);
  assert.equal(risk9.routeAssessments[0].estimationMode, "conservative_scenario_fallback");
  assert.equal(risk9.routeAssessments[0].quoteToFillBpsQuantiles, null);
  assert.equal(risk9.routeAssessments[0].sampleSize, 9);

  // Add 10th trial -> empirical mode activates
  await insertConfirmedTrial(9, 25);
  const risk10 = await evaluateFinancialRisk(db, owner, ws.id, { objectiveId: obj.id, state, liquidity: liq, nowIso: new Date(BASE_MS).toISOString() });
  assert.equal(risk10.insufficientHistoryFallbackActive, false);
  assert.equal(risk10.routeAssessments[0].estimationMode, "empirical");
  assert.equal(risk10.routeAssessments[0].sampleSize, 10);
  assert.ok(risk10.routeAssessments[0].quoteToFillBpsQuantiles !== null);
});

test("4.3 Brier score calculation, chronological 75%/25% train/held-out split (shuffled insert), and minimax regret separation", async () => {
  const { ws, policy, wSettlement } = await createAuditWorkspace("Brier Chronological 0903", {
    settlementAccountId: "0.0.9039",
  });
  const obj = await store.createObjective(db, owner, ws.id, {
    name: "Brier Obj",
    destinationAccountId: "0.0.9039",
    asset: "USDC",
    targetAmount: "10000000",
    deadline: atMin(60),
    constraints: {
      maxExecutionCostUsdc: 5,
      maxIntelligenceBudgetUsdc: 1,
      maxCapitalExpenditureUsdc: 100,
      maxSlippageBps: 100,
      minTreasuryReserveUsdc: 20,
      allowCrossChainFunding: false,
      requireHumanApproval: true,
      allowedFundingSources: ["hedera_local"],
      allowedFundingNetworks: ["hedera"],
      allowedFundingAssets: ["USDC", "HBAR"],
      executionRestrictions: "",
    },
  });
  const stratId = (
    await sql(
      `insert into strategies (workspace_id, objective_id, category, allocations, operations, estimated_settlement, estimated_cost_usdc, verification)
       values ($1, $2, 'hedera_local', '[]'::jsonb, '[]'::jsonb, 10000000, 100000, 'passed') returning id`,
      [ws.id, obj.id]
    )
  ).rows[0].id;
  const authId = (
    await sql(
      `insert into authorizations (workspace_id, policy_id, objective_id, strategy_id, approved_operations, max_amount_usdc, authorized_by, reference, expires_at)
       values ($1, $2, $3, $4, array['local-swap'], 100000000, $5, 'auth-brier-0903', $6) returning id`,
      [ws.id, policy.id, obj.id, stratId, owner, atMin(120)]
    )
  ).rows[0].id;

  // 16 chronological observations: first 12 (train = 75%) have 3 failures (p_train = 3/12 = 0.25),
  // last 4 (held-out = 25%) are [0, 1, 0, 1] -> Brier = ((0.25-0)^2 + (0.25-1)^2 + (0.25-0)^2 + (0.25-1)^2)/4 = 0.3125
  const chronologicalOutcomes = [0, 1, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1];
  assert.equal(MIN_CALIBRATION_SAMPLES, 8);
  assert.equal(MIN_HELDOUT_TOTAL_SAMPLES, 12);

  // Insert in shuffled reverse/interleaved order to prove chronological sorting by observed_at ASC!
  const shuffledIndices = [15, 2, 13, 0, 11, 7, 14, 4, 9, 1, 12, 6, 3, 10, 5, 8];
  const dayStart = BASE_MS - 48 * 3_600_000;
  for (const idx of shuffledIndices) {
    const failed = chronologicalOutcomes[idx] === 1;
    const trialExecId = (
      await sql(
        `insert into executions (workspace_id, objective_id, strategy_id, authorization_id, status, idempotency_key)
         values ($1, $2, $3, $4, 'settled', $5) returning id`,
        [ws.id, obj.id, stratId, authId, `exec-brier-0903-${idx}`]
      )
    ).rows[0].id;
    await sql(
      `insert into execution_operations (workspace_id, execution_id, wallet_id, network, sequence, kind, asset_id, amount, idempotency_key, transaction_id, status, confirmed_at)
       values ($1, $2, $3, 'hedera-testnet', 0, 'local-swap', $4, 10000000, $5, $6, 'confirmed', now())`,
      [ws.id, trialExecId, wSettlement, TESTNET_USDC, `op-brier-0903-${idx}`, `0.0.9039@1700000000.${idx}`]
    );
    await sql(
      `insert into financial_observations (workspace_id, kind, execution_id, network, asset_id, estimated_amount, observed_amount, detail, observed_at, created_at, source, verification)
       values ($1, 'model_calibration', $2, 'hedera-testnet', $3, 10000000, $4, $5::jsonb, $6, $7, 'mirror_node', 'verified')`,
      [
        ws.id,
        trialExecId,
        TESTNET_USDC,
        failed ? "0" : "10000000",
        JSON.stringify({
          metricKind: "failure_rate",
          failed,
          protocol: "saucerswap",
          routeKind: "local-swap",
          sizeBucket: "small",
          regime: "normal",
        }),
        new Date(dayStart + idx * 3_600_000).toISOString(),
        new Date(BASE_MS).toISOString(),
      ]
    );
  }

  const calSnap = await calibrateAdaptiveWorldModel(db, owner, ws.id, {
    metricKinds: ["failure_rate"],
    nowIso: new Date(BASE_MS + 1000).toISOString(),
  });
  const failCal = calSnap.activeCalibrations.find((c) => c.metricKind === "failure_rate");
  assert.ok(failCal);
  assert.equal(failCal.status, "active");
  assert.equal(failCal.sampleSize, 16);

  const trainSlice = chronologicalOutcomes.slice(0, 12);
  const heldOutSlice = chronologicalOutcomes.slice(12);
  const pTrain = trainSlice.reduce((a, b) => a + b, 0) / trainSlice.length; // 3/12 = 0.25
  const expBrier = refBrierScore(pTrain, heldOutSlice); // 0.3125
  assert.equal(failCal.heldOutEvaluation.evaluatedCount, 4);
  assert.ok(Math.abs(failCal.heldOutEvaluation.candidateMaeOrBrier - expBrier) < 1e-12);
  assert.ok(Math.abs(failCal.pointEstimate - 5 / 16) < 1e-12);

  // Minimax regret & realized vs counterfactual separation
  const stratA = {
    strategyId: "sA",
    strategyRevision: "1",
    label: "A",
    category: "hedera_local",
    fundingMode: "local",
    allocations: [],
    operations: [],
    actionGraph: { nodes: [], edges: [], criticalPathIds: [] },
    incrementalFundingRequired: "10000000",
    estimatedSettlement: "10000000",
    estimatedCostUsdc: "100000",
    expectedDurationSeconds: 10,
    conservativeDurationSeconds: 20,
    evidenceDependencies: [],
    prerequisites: [],
    paretoOptimal: true,
    dominatedBy: null,
    tradeoffSummary: "",
    feasible: true,
    prunedReason: null,
  };
  const stratB = { ...stratA, strategyId: "sB", label: "B" };
  const makeSc = (id, cost, shortfall) => ({
    scenarioId: id,
    description: id,
    conservativeCostUsdc: cost,
    conservativeSettlementOut: "10000000",
    conservativeDurationSeconds: 20,
    feasibleUnderScenario: shortfall === "0",
    shortfallUnderScenario: shortfall,
    violatesDeadline: false,
    assumptions: [],
  });
  const regretRes = evaluateDecisionRegret({
    objective: obj,
    chosenStrategyId: "sA",
    strategies: [stratA, stratB],
    simulations: [
      {
        strategyId: "sA",
        worldRevisionHash: "h",
        scenarios: [makeSc("adverse_price_movement", "100000", "0"), makeSc("increased_fees", "900000", "0")],
        worstCaseLossUsdc: "900000",
        worstCaseShortfallUsdc: "0",
        robustFeasible: true,
        empiricalMode: "empirical",
        reverseStressBoundaries: [],
        failureBoundaries: [],
        assumptions: [],
        limitations: [],
      },
      {
        strategyId: "sB",
        worldRevisionHash: "h",
        scenarios: [makeSc("adverse_price_movement", "400000", "0"), makeSc("increased_fees", "300000", "0")],
        worstCaseLossUsdc: "400000",
        worstCaseShortfallUsdc: "0",
        robustFeasible: true,
        empiricalMode: "empirical",
        reverseStressBoundaries: [],
        failureBoundaries: [],
        assumptions: [],
        limitations: [],
      },
    ],
    // Caller passes bogus outcome while status=unexecuted -> MUST force realizedOutcomeUsdc === null
    realizedExecution: { status: "unexecuted", outcomeUsdc: "999999" },
    calibratedPriorWeights: null,
  });
  const expReg = refMinimaxRegret([
    [100_000n, 900_000n],
    [400_000n, 300_000n],
  ]);
  assert.equal(regretRes.entries.find((e) => e.strategyId === "sA")?.scenarioMinimaxRegretUsdc, expReg[0].toString()); // 600000
  assert.equal(regretRes.entries.find((e) => e.strategyId === "sB")?.scenarioMinimaxRegretUsdc, expReg[1].toString()); // 300000
  assert.equal(regretRes.realizedOutcomeUsdc, null);
  assert.equal(regretRes.entries[0].expectedLossUsdc, null);
  assert.equal(regretRes.entries[0].decisionTimeExpectedRegretUsdc, null);
  assert.equal(regretRes.entries[0].hindsightCounterfactualUsdc, "900000");
});

test("4.4 [REGRESSION: world-adaptive.ts#L411-L414,L1155-L1158,L1298-L1355] Genuine verified reverted/delayed high-gas tail outcomes must NOT be quarantined or stripped from failure_rate", async () => {
  const { ws, policy, wSettlement } = await createAuditWorkspace("Tail Quarantine Audit 0903", {
    settlementAccountId: "0.0.9040",
  });
  const obj = await store.createObjective(db, owner, ws.id, {
    name: "Tail Audit Obj",
    destinationAccountId: "0.0.9040",
    asset: "USDC",
    targetAmount: "10000000",
    deadline: atMin(60),
    constraints: {
      maxExecutionCostUsdc: 5,
      maxIntelligenceBudgetUsdc: 1,
      maxCapitalExpenditureUsdc: 100,
      maxSlippageBps: 100,
      minTreasuryReserveUsdc: 20,
      allowCrossChainFunding: false,
      requireHumanApproval: true,
      allowedFundingSources: ["hedera_local"],
      allowedFundingNetworks: ["hedera"],
      allowedFundingAssets: ["USDC", "HBAR"],
      executionRestrictions: "",
    },
  });
  const stratId = (
    await sql(
      `insert into strategies (workspace_id, objective_id, category, allocations, operations, estimated_settlement, estimated_cost_usdc, verification)
       values ($1, $2, 'hedera_local', '[]'::jsonb, '[]'::jsonb, 10000000, 100000, 'passed') returning id`,
      [ws.id, obj.id]
    )
  ).rows[0].id;
  const authId = (
    await sql(
      `insert into authorizations (workspace_id, policy_id, objective_id, strategy_id, approved_operations, max_amount_usdc, authorized_by, reference, expires_at)
       values ($1, $2, $3, $4, array['local-swap'], 100000000, $5, 'auth-tail-0903', $6) returning id`,
      [ws.id, policy.id, obj.id, stratId, owner, atMin(120)]
    )
  ).rows[0].id;

  const commonDetail = {
    protocol: "saucerswap",
    routeKind: "local-swap",
    assetPair: `hedera-testnet::${TESTNET_USDC}`,
    sizeBucket: "small",
    regime: "normal",
  };
  const tStart = BASE_MS - 20 * 3_600_000;

  // 8 normal verified confirmed executions
  for (let i = 0; i < 8; i++) {
    const exId = (
      await sql(
        `insert into executions (workspace_id, objective_id, strategy_id, authorization_id, status, idempotency_key)
         values ($1, $2, $3, $4, 'settled', $5) returning id`,
        [ws.id, obj.id, stratId, authId, `exec-norm-${i}`]
      )
    ).rows[0].id;
    await sql(
      `insert into execution_operations (workspace_id, execution_id, wallet_id, network, sequence, kind, asset_id, amount, idempotency_key, transaction_id, status, confirmed_at)
       values ($1, $2, $3, 'hedera-testnet', 0, 'local-swap', $4, 10000000, $5, $6, 'confirmed', now())`,
      [ws.id, exId, wSettlement, TESTNET_USDC, `op-norm-${i}`, `0.0.9040@1700000100.${i}`]
    );
    await sql(
      `insert into financial_observations (workspace_id, kind, execution_id, network, asset_id, estimated_amount, observed_amount, observed_seconds, detail, observed_at, created_at, source, verification)
       values ($1, 'execution_cost', $2, 'hedera-testnet', 'HBAR', 5000000, $3, $4, $5::jsonb, $6, $7, 'mirror_node', 'verified')`,
      [
        ws.id,
        exId,
        String(4_800_000 + i * 50_000),
        8 + (i % 3),
        JSON.stringify({ ...commonDetail, networkFeeBaseUnits: String(4_800_000 + i * 50_000), networkFeeAssetId: "HBAR", failed: false }),
        new Date(tStart + i * 3_600_000).toISOString(),
        new Date(BASE_MS).toISOString(),
      ]
    );
  }

  // 1 genuine verified on-chain REVERTED trade with high gas (150_000_000 tinybars) recorded as reconciled failed outcome
  const revExecId = (
    await sql(
      `insert into executions (workspace_id, objective_id, strategy_id, authorization_id, status, idempotency_key)
       values ($1, $2, $3, $4, 'failed', 'exec-rev-tail') returning id`,
      [ws.id, obj.id, stratId, authId]
    )
  ).rows[0].id;
  await sql(
    `insert into execution_operations (workspace_id, execution_id, wallet_id, network, sequence, kind, asset_id, amount, idempotency_key, transaction_id, status)
     values ($1, $2, $3, 'hedera-testnet', 0, 'local-swap', $4, 10000000, 'op-rev-tail', '0.0.9040@1700000100.99', 'failed')`,
    [ws.id, revExecId, wSettlement, TESTNET_USDC]
  );
  // Recorded via model_calibration (as execution-reconcile.ts#L2976 does on confirmed revert) with verified Mirror Node provenance
  const revObsId = (
    await sql(
      `insert into financial_observations (workspace_id, kind, execution_id, network, asset_id, estimated_amount, observed_amount, detail, observed_at, created_at, source, verification)
       values ($1, 'model_calibration', null, 'hedera-testnet', 'HBAR', 5000000, 150000000, $2::jsonb, $3, $4, 'mirror_node', 'verified')
       returning id`,
      [
        ws.id,
        JSON.stringify({
          ...commonDetail,
          operationKind: "local-swap",
          assetPair: `hedera-testnet::${TESTNET_USDC}`,
          networkFeeBaseUnits: "150000000",
          networkFeeAssetId: "HBAR",
          failed: true,
          status: "reverted",
        }),
        new Date(tStart + 9 * 3_600_000).toISOString(),
        new Date(BASE_MS).toISOString(),
      ]
    )
  ).rows[0].id;

  // 1 genuine verified confirmed DELAYED trade (1200s vs 8..10s)
  const delayExecId = (
    await sql(
      `insert into executions (workspace_id, objective_id, strategy_id, authorization_id, status, idempotency_key)
       values ($1, $2, $3, $4, 'settled', 'exec-delay-tail') returning id`,
      [ws.id, obj.id, stratId, authId]
    )
  ).rows[0].id;
  await sql(
    `insert into execution_operations (workspace_id, execution_id, wallet_id, network, sequence, kind, asset_id, amount, idempotency_key, transaction_id, status, confirmed_at)
     values ($1, $2, $3, 'hedera-testnet', 0, 'local-swap', $4, 10000000, 'op-delay-tail', '0.0.9040@1700000100.100', 'confirmed', now())`,
    [ws.id, delayExecId, wSettlement, TESTNET_USDC]
  );
  const delayObsId = (
    await sql(
      `insert into financial_observations (workspace_id, kind, execution_id, network, asset_id, estimated_seconds, observed_seconds, detail, observed_at, created_at, source, verification)
       values ($1, 'delivery_time', $2, 'hedera-testnet', $3, 10, 1200, $4::jsonb, $5, $6, 'mirror_node', 'verified')
       returning id`,
      [
        ws.id,
        delayExecId,
        TESTNET_USDC,
        JSON.stringify({ ...commonDetail, observedSeconds: 1200, failed: false }),
        new Date(tStart + 10 * 3_600_000).toISOString(),
        new Date(BASE_MS).toISOString(),
      ]
    )
  ).rows[0].id;

  const snap = await calibrateAdaptiveWorldModel(db, owner, ws.id, {
    nowIso: new Date(BASE_MS + 1000).toISOString(),
  });
  const qIds = (
    await sql("select observation_id, reason_code from observation_quarantine where workspace_id = $1", [ws.id])
  ).rows;
  assert.equal(qIds.some((r) => r.observation_id === revObsId), false, "Genuine reverted high-gas outcome must NOT be quarantined");
  assert.equal(qIds.some((r) => r.observation_id === delayObsId), false, "Genuine verified delayed trade must NOT be quarantined");
  assert.equal(snap.quarantinedObservationCount, 0);

  const failCal = snap.activeCalibrations.find((c) => c.metricKind === "failure_rate");
  assert.ok(failCal);
  assert.ok(failCal.pointEstimate !== null && failCal.pointEstimate > 0, "Real reverted trade must remain visible in failure_rate");
});

// ============================================================================
// 5. Temporal & Economic Scheduling (Obligation Schedule Scenario + Section 11 Audit)
// ============================================================================

test("5.1 Obligation Schedule Scenario: $25k available vs $20k@30m, $35k@4h, $45k@24h -> $75k cumulative shortfall, no premature full liquidation", async (t) => {
  const { ws, wSettlement } = await createAuditWorkspace("Obligation Schedule 0903", {
    settlementAccountId: "0.0.9041",
    minTreasuryReserveUsdc: 0,
    maxDailySpendUsdc: 250000,
    maxCapitalExpenditureUsdc: 250000,
  });
  const wFunding = (
    await sql(
      `insert into wallets (workspace_id, environment, network, address, role)
       values ($1, 'testnet', 'hedera-testnet', '0.0.9042', 'funding') returning id`,
      [ws.id]
    )
  ).rows[0].id;

  // $25,000 available settlement capital (25_000_000_000 base units)
  await sql(
    `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, source, observed_at)
     values
      ($1, $2, 'hedera-testnet', $4, '25000000000', 'mirror_node', $5),
      ($1, $3, 'hedera-testnet', 'HBAR', '5000000000000', 'mirror_node', $5)`,
    [ws.id, wSettlement, wFunding, TESTNET_USDC, new Date(BASE_MS).toISOString()]
  );

  // Obligations: $20k @ 30m, $35k @ 4h, $45k @ 24h (total $100k)
  await sql(
    `insert into obligations (workspace_id, network, name, asset_id, amount, destination_account_id, deadline, status)
     values
      ($1, 'hedera-testnet', 'Obl 1 (30m)', $2, 20000000000, '0.0.9101', $3, 'active'),
      ($1, 'hedera-testnet', 'Obl 2 (4h)',  $2, 35000000000, '0.0.9102', $4, 'active'),
      ($1, 'hedera-testnet', 'Obl 3 (24h)', $2, 45000000000, '0.0.9103', $5, 'active')`,
    [ws.id, TESTNET_USDC, atMin(30), atHour(4), atHour(24)]
  );

  const avail = 25_000_000_000n;
  const obs = [20_000_000_000n, 35_000_000_000n, 45_000_000_000n];
  const refSched = refScheduleShortfalls(avail, obs);
  assert.equal(refSched.perObligation[0].remainingAfter, 5_000_000_000n); // $5k left after Obl 1
  assert.equal(refSched.perObligation[0].short, 0n);
  assert.equal(refSched.perObligation[1].short, 30_000_000_000n); // $30k short at Obl 2
  assert.equal(refSched.perObligation[2].short, 45_000_000_000n); // $45k short at Obl 3
  assert.equal(refSched.totalShortfall, 75_000_000_000n); // $75k cumulative remaining shortfall

  const state = await buildFinancialStateSnapshot(db, owner, ws.id, { nowIso: new Date(BASE_MS).toISOString() });
  const temporal = await evaluateTemporalHorizon(db, owner, ws.id, {
    state,
    nowIso: new Date(BASE_MS).toISOString(),
  });

  assert.equal(temporal.buckets.currentlyAvailable, avail.toString());
  assert.equal(temporal.buckets.confirmedFutureCommitments, "100000000000");
  assert.equal(temporal.peakProjectedShortfall, refSched.totalShortfall.toString());
  assert.equal(temporal.potentialDeadlineViolation, true);

  const ptNow = temporal.timeline.find((p) => p.eventKind === "now");
  const pt30m = temporal.timeline.find((p) => p.label.includes("Obl 1"));
  const pt4h = temporal.timeline.find((p) => p.label.includes("Obl 2"));
  const pt24h = temporal.timeline.find((p) => p.label.includes("Obl 3"));

  assert.equal(ptNow?.confirmedProjectedAvailable, "25000000000");
  assert.equal(ptNow?.projectedShortfall, "0");
  assert.equal(pt30m?.confirmedProjectedAvailable, refSched.perObligation[0].remainingAfter.toString());
  assert.equal(pt30m?.projectedShortfall, "0");
  assert.equal(pt4h?.confirmedProjectedAvailable, "0");
  assert.equal(pt4h?.projectedShortfall, refSched.perObligation[1].short.toString());
  assert.equal(pt24h?.confirmedProjectedAvailable, "0");
  assert.equal(pt24h?.projectedShortfall, refSched.totalShortfall.toString());

  // Also check analyzeDynamicLiquidityHorizon preserves exact timeline & buckets
  const dynSnap = {
    snapshotId: state.snapshotId,
    revisionHash: state.revisionHash,
    workspaceId: ws.id,
    environment: "testnet",
    objectiveId: null,
    capturedAt: state.capturedAt,
    policyVersion: 1,
    freshness: { overall: "fresh", staleDomains: [] },
    state,
    liquidity: null,
    temporal,
    evidence: {
      workspaceId: ws.id,
      environment: "testnet",
      objectiveId: null,
      evaluatedAt: state.capturedAt,
      records: [],
      validEvidenceIds: [],
      conflictingClaimsDetected: false,
      overlapClusters: [],
      invalidatedDependencyCount: 0,
      evsiInputs: {
        remainingIntelligenceBudgetUsdc: "0",
        unresolvedUncertaintyDimensions: [],
        eligibleCandidateProviders: [],
      },
      limitations: [],
    },
    risk: null,
    adaptive: {
      workspaceId: ws.id,
      environment: "testnet",
      evaluatedAt: state.capturedAt,
      activeCalibrations: [],
      quarantinedObservationCount: 0,
      calibrationVersionMap: {},
      limitations: [],
    },
    dependencies: [],
    limitations: [],
  };
  const dyn = analyzeDynamicLiquidityHorizon(dynSnap, [], new Date(BASE_MS).toISOString());

  await t.test("5.1a [DEFECT: intelligence-twin.ts#L604-L607] analyzeDynamicLiquidityHorizon preserves $75k net cumulative shortfall", () => {
    assert.equal(dyn.temporal.peakProjectedShortfall, "75000000000");
  });

  // Planner must NOT liquidate full portfolio upfront when current objective window (Obl 1 = $20k) is already covered by $25k!
  await t.test("5.1b Planner selects no_action for Obl 1 ($20k covered by $25k) without premature liquidation", async () => {
    const obl1Obj = await store.createObjective(db, owner, ws.id, {
      name: "Protect Obligation 1 Only",
      destinationAccountId: "0.0.9041",
      asset: "USDC",
      targetAmount: "20000000000",
      deadline: atMin(30),
      constraints: {
        maxExecutionCostUsdc: 50,
        maxIntelligenceBudgetUsdc: 5,
        maxCapitalExpenditureUsdc: 200000,
        maxSlippageBps: 100,
        minTreasuryReserveUsdc: 0,
        allowCrossChainFunding: false,
        requireHumanApproval: true,
        allowedFundingSources: ["hedera_local"],
        allowedFundingNetworks: ["hedera"],
        allowedFundingAssets: ["USDC", "HBAR"],
        executionRestrictions: "",
      },
    });
    const interpObl1 = interpretObjectiveDeterministic(obl1Obj, state);
    assert.equal(interpObl1.incrementalShortfall, "0");
    const searchObl1 = searchCandidateStrategies({
      snapshot: { ...dynSnap, objectiveId: obl1Obj.id },
      interpretation: interpObl1,
    });
    assert.equal(searchObl1.paretoSet.length, 1);
    assert.equal(searchObl1.paretoSet[0].category, "no_action");
    assert.equal(searchObl1.paretoSet[0].incrementalFundingRequired, "0");
  });
});

test("5.2 Critical path conservative latest safe initiation time & Section 11 compliance audit bounds", () => {
  // Verify computeOperationCriticalPath uses conservative path (not expected) for latestSafeStartAt
  const cp = computeOperationCriticalPath({
    routeId: "staged-route",
    nodes: [
      { nodeId: "prep", label: "Approve", dependsOn: [], expectedSeconds: 10, conservativeSeconds: 25 },
      { nodeId: "bridge", label: "Bridge", dependsOn: ["prep"], expectedSeconds: 180, conservativeSeconds: 420 },
      { nodeId: "local", label: "Local", dependsOn: ["prep"], expectedSeconds: 6, conservativeSeconds: 15 },
      { nodeId: "settle", label: "Settle", dependsOn: ["bridge", "local"], expectedSeconds: 5, conservativeSeconds: 15 },
    ],
    nowIso: new Date(BASE_MS).toISOString(),
    deadlineIso: atMin(10), // 600s
  });
  // Expected critical path: 10 + 180 + 5 = 195s; Conservative: 25 + 420 + 15 = 460s
  assert.equal(cp.expectedCriticalPathSeconds, 195);
  assert.equal(cp.conservativeCriticalPathSeconds, 460);
  assert.equal(cp.latestSafeStartAt, new Date(Date.parse(atMin(10)) - 460_000).toISOString());
  assert.equal(cp.expectedRemainingSlackSeconds, 405);
  assert.equal(cp.conservativeRemainingSlackSeconds, 140);
  assert.deepEqual(cp.criticalNodeIds, ["prep", "bridge", "settle"]);
});
