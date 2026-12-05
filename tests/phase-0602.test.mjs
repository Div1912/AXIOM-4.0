import assert from "node:assert/strict";
import test from "node:test";
import { testDb } from "./helpers/pglite.mjs";
import { loadSource } from "./helpers/test-env.mjs";

const store = await loadSource("src/lib/server/store.ts");
const { inspectMarketLiquidity } = await loadSource("src/lib/server/world-liquidity.ts");
const { resolveAssetIdentity } = await loadSource("src/lib/server/world-model-math.ts");
const { HEDERA_NETWORKS, UNICHAIN_PROTOCOL_CONTRACTS, USDT0_CONTRACTS } = await loadSource("src/lib/networks.ts");
const { DEFAULT_FINANCIAL_POLICY } = await loadSource("src/lib/workspace-storage.ts");

const { db, sql } = await testDb();
await sql(`create schema realtime; create table realtime.sent (payload jsonb, event text, topic text, private boolean);
  create function realtime.send(payload jsonb, event text, topic text, private boolean) returns void language sql
    as $$ insert into realtime.sent values (payload, event, topic, private) $$;
  create schema auth; create function auth.uid() returns uuid language sql stable
    as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;`);

const owner = await store.ensureUser(db, "supabase:0602-owner");
const viewer = await store.ensureUser(db, "supabase:0602-viewer");
const intruder = await store.ensureUser(db, "supabase:0602-intruder");

const UNI_MAINNET = UNICHAIN_PROTOCOL_CONTRACTS["unichain-mainnet"];
const HEDERA_TESTNET_USDC = HEDERA_NETWORKS.testnet.usdcAsset.identifier;
const HEDERA_MAINNET_USDC = HEDERA_NETWORKS.mainnet.usdcAsset.identifier;
const HEDERA_MAINNET_USDT0 = USDT0_CONTRACTS.mainnet.hedera.tokenId;

const basePolicy = {
  ...DEFAULT_FINANCIAL_POLICY,
  maxPerOperationUsdc: 5000,
  maxDailySpendUsdc: 10000,
  maxCapitalExpenditureUsdc: 10000,
  maxExecutionCostUsdc: 25,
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

const demoWs = await store.createWorkspace(db, owner, {
  name: "Phase 06.02 Demo",
  environment: "demo",
  settlementAccountId: null,
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy: basePolicy,
});

const testnetWs = await store.createWorkspace(db, owner, {
  name: "Phase 06.02 Testnet",
  environment: "testnet",
  settlementAccountId: "0.0.7100",
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy: basePolicy,
});

const mainnetWs = await store.createWorkspace(db, owner, {
  name: "Phase 06.02 Mainnet",
  environment: "mainnet",
  settlementAccountId: "0.0.888001",
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy: basePolicy,
});

await sql(
  "insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'viewer')",
  [mainnetWs.id, viewer]
);

const mainnetHederaWallet = (
  await sql(
    `insert into wallets (workspace_id, environment, network, address, role, ownership_verified_at)
     values ($1, 'mainnet', 'hedera-mainnet', '0.0.888001', 'settlement', now()) returning id`,
    [mainnetWs.id]
  )
).rows[0];

const mainnetUniWallet = (
  await sql(
    `insert into wallets (workspace_id, environment, network, address, role, ownership_verified_at)
     values ($1, 'mainnet', 'unichain-mainnet', '0x1111111111111111111111111111111111111111', 'funding', now()) returning id`,
    [mainnetWs.id]
  )
).rows[0];

const testnetHederaWallet = (
  await sql(
    `insert into wallets (workspace_id, environment, network, address, role, ownership_verified_at)
     values ($1, 'testnet', 'hedera-testnet', '0.0.7100', 'settlement', now()) returning id`,
    [testnetWs.id]
  )
).rows[0];

let objSeq = 0;
async function createObj(wsId, accountId, targetAmount, overrides = {}) {
  return store.createObjective(db, owner, wsId, {
    name: `Liquidity Objective ${++objSeq}`,
    destinationAccountId: accountId,
    asset: "USDC",
    targetAmount,
    deadline: overrides.deadline ?? new Date(Date.now() + 3_600_000).toISOString(),
    constraints: {
      maxExecutionCostUsdc: 25,
      maxIntelligenceBudgetUsdc: 0.5,
      maxCapitalExpenditureUsdc: 5000,
      maxSlippageBps: 100,
      minTreasuryReserveUsdc: 0,
      allowCrossChainFunding: true,
      requireHumanApproval: true,
      allowedFundingSources: ["hedera_local", "unichain", "mixed"],
      allowedFundingNetworks: ["hedera", "unichain"],
      allowedFundingAssets: ["HBAR", "USDC", "WETH"],
      executionRestrictions: "",
      ...(overrides.constraints ?? {}),
    },
  });
}

function makeSnapshot({
  wsId,
  env,
  nowIso,
  hbarAvailable = "15000000000000", // 150,000 HBAR
  uniUsdcAvailable = "2000000000", // 2,000 USDC
  uniEthAvailable = "500000000000000000", // 0.5 ETH
  uniWethAvailable = null,
  usdcAssociated = true,
  usdt0Associated = true,
  hbarMeta = { epistemic: "observed", verified: true, freshness: "fresh" },
}) {
  const hederaNet = env === "mainnet" ? "hedera-mainnet" : "hedera-testnet";
  const uniNet = env === "mainnet" ? "unichain-mainnet" : "unichain-sepolia";
  const hederaAddr = env === "mainnet" ? "0.0.888001" : "0.0.7100";
  const uniAddr = "0x1111111111111111111111111111111111111111";
  const hederaWalletId = env === "mainnet" ? mainnetHederaWallet.id : testnetHederaWallet.id;
  const usdcAsset = resolveAssetIdentity(hederaNet, env === "mainnet" ? HEDERA_MAINNET_USDC : HEDERA_TESTNET_USDC);
  const hbarAsset = resolveAssetIdentity(hederaNet, "HBAR");
  const uniUsdcAsset = resolveAssetIdentity(uniNet, UNICHAIN_PROTOCOL_CONTRACTS[uniNet].usdc);
  const uniEthAsset = resolveAssetIdentity(uniNet, "ETH");
  const metaOk = {
    epistemic: "observed",
    source: "test_snapshot",
    observedAt: nowIso,
    freshness: "fresh",
    ageMs: 1000,
    verified: true,
    blockOrConsensusRef: "100",
  };
  const ledgers = [
    {
      asset: usdcAsset,
      walletId: hederaWalletId,
      walletAddress: hederaAddr,
      walletRole: "settlement",
      observedTotal: "0",
      availableCapital: "0",
      reservedCapital: "0",
      committedCapital: "0",
      inFlightCapital: "0",
      finalizedCapital: "0",
      tokenAssociated: usdcAssociated,
      allowances: {},
      meta: metaOk,
    },
    {
      asset: hbarAsset,
      walletId: hederaWalletId,
      walletAddress: hederaAddr,
      walletRole: "settlement",
      observedTotal: hbarAvailable,
      availableCapital: hbarAvailable,
      reservedCapital: "0",
      committedCapital: "0",
      inFlightCapital: "0",
      finalizedCapital: "0",
      tokenAssociated: null,
      allowances: {},
      meta: { ...metaOk, ...hbarMeta },
    },
    {
      asset: uniUsdcAsset,
      walletId: mainnetUniWallet.id,
      walletAddress: uniAddr,
      walletRole: "funding",
      observedTotal: uniUsdcAvailable,
      availableCapital: uniUsdcAvailable,
      reservedCapital: "0",
      committedCapital: "0",
      inFlightCapital: "0",
      finalizedCapital: "0",
      tokenAssociated: null,
      allowances: {},
      meta: metaOk,
    },
    {
      asset: uniEthAsset,
      walletId: mainnetUniWallet.id,
      walletAddress: uniAddr,
      walletRole: "funding",
      observedTotal: uniEthAvailable,
      availableCapital: uniEthAvailable,
      reservedCapital: "0",
      committedCapital: "0",
      inFlightCapital: "0",
      finalizedCapital: "0",
      tokenAssociated: null,
      allowances: {},
      meta: metaOk,
    },
  ];
  if (env === "mainnet") {
    ledgers.push({
      asset: resolveAssetIdentity("hedera-mainnet", HEDERA_MAINNET_USDT0),
      walletId: hederaWalletId,
      walletAddress: hederaAddr,
      walletRole: "settlement",
      observedTotal: "0",
      availableCapital: "0",
      reservedCapital: "0",
      committedCapital: "0",
      inFlightCapital: "0",
      finalizedCapital: "0",
      tokenAssociated: usdt0Associated,
      allowances: {},
      meta: metaOk,
    });
    if (uniWethAvailable !== null) {
      ledgers.push({
        asset: resolveAssetIdentity("unichain-mainnet", UNI_MAINNET.weth),
        walletId: mainnetUniWallet.id,
        walletAddress: uniAddr,
        walletRole: "funding",
        observedTotal: uniWethAvailable,
        availableCapital: uniWethAvailable,
        reservedCapital: "0",
        committedCapital: "0",
        inFlightCapital: "0",
        finalizedCapital: "0",
        tokenAssociated: null,
        allowances: {},
        meta: metaOk,
      });
    }
  }
  return {
    snapshotId: "snap-0602",
    revisionHash: "a".repeat(64),
    workspaceId: wsId,
    environment: env,
    capturedAt: nowIso,
    settlementNetwork: hederaNet,
    settlementAsset: usdcAsset,
    policy: basePolicy,
    ledgers,
    settlementTotals: {
      observedBalance: "0",
      availableCapital: "0",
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
  };
}

function makeMainnetAdapters({
  reserveIn = "10000000000000", // 100,000 HBAR
  reserveOut = "10000000000", // 10,000 USDC
  feeBps = 30,
  usdcAssociated = true,
  usdt0Associated = true,
  autoAssociation = false,
  peersVerified = true,
  nativeFeeWei = "100000000000000", // 0.0001 ETH ($0.30 at $3000/ETH)
  uniGasWei = "50000000000000", // 0.00005 ETH ($0.15)
  oftGasWei = "50000000000000", // 0.00005 ETH ($0.15)
  hederaV2GasTinybars = "5000000", // 0.05 HBAR ($0.005)
  usdcPerEth = "3000000000",
  onAdapterCall = () => {},
} = {}) {
  return {
    saucerV1: {
      getPool: async () => {
        onAdapterCall("saucerV1.getPool");
        return {
          available: true,
          pool: "0x000000000000000000000000000000000000aaaa",
          reserveIn,
          reserveOut,
          feeBps,
        };
      },
    },
    hederaAccess: {
      inspectTokenAccess: async (_net, _acct, tokenId) => {
        onAdapterCall(`hederaAccess.${tokenId}`);
        if (tokenId === HEDERA_MAINNET_USDT0) {
          return { exists: true, associated: usdt0Associated, autoAssociation, evmAddress: "0x00000000000000000000000000000000000d8cd1" };
        }
        return { exists: true, associated: usdcAssociated, autoAssociation, evmAddress: "0x00000000000000000000000000000000000d8cd1" };
      },
    },
    uniswap: {
      quoteSwap: async ({ tokenIn, tokenOut, amountOut, slippageBps }) => {
        onAdapterCall("uniswap.quoteSwap");
        const outBi = BigInt(amountOut);
        const isWeth = tokenIn.toLowerCase() === UNI_MAINNET.weth.toLowerCase();
        // 0.01% fee for USDC->USDT0, or 3000 USDC/WETH for WETH->USDT0
        const amountInBi = isWeth
          ? ((outBi * 10n ** 18n) / 3000_000_000n) + 1n
          : ((outBi * 1_000_000n) / 999_900n) + 1n;
        const maxAmountInBi = (amountInBi * BigInt(10_000 + slippageBps) + 9999n) / 10_000n;
        const now = Date.now();
        return {
          protocol: "uniswap-v3",
          router: UNI_MAINNET.swapRouter02,
          pool: "0x5c75bfb6194d7d763d33ea292cbc50cda806451b",
          feeTier: isWeth ? 500 : 100,
          mode: "exact_output",
          tokenIn,
          tokenOut,
          amountIn: amountInBi.toString(),
          maxAmountIn: maxAmountInBi.toString(),
          expectedOut: amountOut,
          minOut: amountOut,
          priceImpactBps: 2,
          estimatedNetworkFeeWei: uniGasWei,
          allowanceRequired: true,
          currentAllowance: "0",
          simulationStatus: "succeeded",
          quotedAt: new Date(now).toISOString(),
          expiresAt: new Date(now + 60_000).toISOString(),
          epistemic: "observed",
        };
      },
    },
    crossChain: {
      quoteOftBridge: async ({ amountUsdt0, slippageBps }) => {
        onAdapterCall("crossChain.quoteOftBridge");
        const amt = BigInt(amountUsdt0);
        const minAmt = (amt * BigInt(10_000 - slippageBps)) / 10_000n;
        return {
          supported: true,
          peersVerified,
          hederaPeerBytes32: "0x000000000000000000000000e3119e23fc2371d1e6b01775ba312035425a53d6",
          amountSentLD: amt.toString(),
          amountReceivedLD: amt.toString(),
          minAmountLD: minAmt.toString(),
          nativeFeeWei,
          lzTokenFeeWei: "0",
          oftFeeLD: "0",
          estimatedGasFeeWei: oftGasWei,
          estimatedDeliverySeconds: 180,
        };
      },
      quoteSaucerV2Usdt0ToUsdc: async ({ amountUsdt0 }) => {
        onAdapterCall("crossChain.quoteSaucerV2");
        const amt = BigInt(amountUsdt0);
        const out = (amt * 999_500n) / 1_000_000n;
        return {
          available: true,
          pool: "0x017ee56b8a9098f5a9bde20075deb0c5a6906ef1",
          feeTier: 500,
          amountIn: amountUsdt0,
          amountOut: out.toString(),
          priceImpactBps: 1,
          estimatedGasFeeTinybars: hederaV2GasTinybars,
          quoteSource: "quoter_v2",
        };
      },
    },
    ...(usdcPerEth !== null ? { pricing: { usdcPerEth } } : {}),
  };
}

test("DB transaction closes BEFORE external DEX/Mirror adapter reads and viewer/intruder RBAC holds", async () => {
  let activeConnections = 0;
  let maxConnectionsDuringAdapter = -1;
  const wrappedDb = {
    query: (...args) => db.query(...args),
    connect: async () => {
      const client = await db.connect();
      activeConnections += 1;
      return {
        query: (...args) => client.query(...args),
        release: async (...args) => {
          activeConnections -= 1;
          return client.release(...args);
        },
      };
    },
  };

  const nowIso = new Date().toISOString();
  const obj = await createObj(mainnetWs.id, "0.0.888001", "50000000"); // 50 USDC
  const snap = makeSnapshot({ wsId: mainnetWs.id, env: "mainnet", nowIso });

  // Intruder blocked
  await assert.rejects(
    inspectMarketLiquidity(wrappedDb, intruder, mainnetWs.id, { objectiveId: obj.id }),
    (err) => err.code === "forbidden"
  );
  assert.equal(activeConnections, 0);

  // Viewer succeeds and all adapter reads occur strictly after DB transaction closes
  const adapters = makeMainnetAdapters({
    onAdapterCall: () => {
      maxConnectionsDuringAdapter = Math.max(maxConnectionsDuringAdapter, activeConnections);
    },
  });
  const res = await inspectMarketLiquidity(wrappedDb, viewer, mainnetWs.id, {
    objectiveId: obj.id,
    stateSnapshot: snap,
    nowIso,
    quoteAdapters: adapters,
  });

  assert.equal(activeConnections, 0);
  assert.equal(maxConnectionsDuringAdapter, 0, "External DEX/Mirror reads must never hold a DB transaction open");
  assert.ok(res.candidates.length >= 3);
  // Preserves Capability Qualification Engine boundary (no strategy persisted)
  const strats = (await sql("select count(*)::int as cnt from strategies where objective_id = $1", [obj.id])).rows[0].cnt;
  assert.equal(strats, 0);
});

test("SaucerSwap V1 spot vs executable divergence, nonlinear AMM impact rejection, and oversized swap exceeding pool depth", async () => {
  const nowIso = new Date().toISOString();
  const snap = makeSnapshot({ wsId: mainnetWs.id, env: "mainnet", nowIso });

  // 1) Small swap (50 USDC against 100,000 HBAR / 10,000 USDC pool): executable within 100 bps slippage
  const smallObj = await createObj(mainnetWs.id, "0.0.888001", "50000000");
  const smallRes = await inspectMarketLiquidity(db, owner, mainnetWs.id, {
    objectiveId: smallObj.id,
    stateSnapshot: snap,
    nowIso,
    quoteAdapters: makeMainnetAdapters(),
  });
  const smallLocal = smallRes.candidates.find((c) => c.category === "hedera_local");
  assert.ok(smallLocal);
  assert.equal(smallLocal.primaryStatus, "available");
  assert.equal(smallLocal.feasibility.supported, true);
  assert.equal(smallLocal.feasibility.available, true);
  assert.equal(smallLocal.feasibility.authorized, true);
  assert.equal(smallLocal.feasibility.economically_feasible, true);
  assert.equal(smallLocal.feasibility.temporally_feasible, true);
  assert.equal(smallLocal.feasibility.recoverable, true);
  assert.equal(smallLocal.feasibility.unverified, false);
  assert.equal(smallLocal.feasibility.unavailable, false);
  assert.equal(smallLocal.executableExpectedOut, "50000000");
  // Spot value at executableAmountIn (~50.402 USDC) > executableExpectedOut (50.000 USDC)
  assert.ok(BigInt(smallLocal.spotReferenceOut) > BigInt(smallLocal.executableExpectedOut));
  assert.ok(smallLocal.priceImpactBps > 0 && smallLocal.priceImpactBps <= 100);
  assert.equal(smallLocal.costs.bridgeFeeBaseUnits, "0");
  assert.equal(smallLocal.costs.bridgeFeeAsset, null);
  assert.ok(BigInt(smallLocal.costs.totalEstimatedCostUsdc) > 0n);

  // 2) Large sub-reserve swap (3,000 USDC = 30% of pool): nonlinear AMM impact (~3,006 bps) violates 100 bps limit
  const highImpactObj = await createObj(mainnetWs.id, "0.0.888001", "3000000000");
  const highImpactRes = await inspectMarketLiquidity(db, owner, mainnetWs.id, {
    objectiveId: highImpactObj.id,
    stateSnapshot: snap,
    nowIso,
    quoteAdapters: makeMainnetAdapters(),
  });
  const highLocal = highImpactRes.candidates.find((c) => c.category === "hedera_local");
  assert.ok(highLocal);
  assert.ok(highLocal.priceImpactBps > 2500);
  assert.ok(BigInt(highLocal.spotReferenceOut) > 4_000_000_000n);
  assert.equal(highLocal.executableExpectedOut, "3000000000");
  assert.equal(highLocal.feasibility.economically_feasible, false);
  assert.equal(highLocal.feasibility.available, false);
  assert.equal(highLocal.feasibility.unavailable, true);
  assert.equal(highLocal.primaryStatus, "unavailable");

  // 3) Oversized swap (12,000 USDC > 10,000 USDC reserveOut) even though 150,000 HBAR spot looks like 15,000 USDC!
  const oversizedObj = await createObj(mainnetWs.id, "0.0.888001", "12000000000", {
    constraints: { maxCapitalExpenditureUsdc: 10000 },
  });
  const oversizedRes = await inspectMarketLiquidity(db, owner, mainnetWs.id, {
    objectiveId: oversizedObj.id,
    stateSnapshot: snap,
    nowIso,
    quoteAdapters: makeMainnetAdapters(),
  });
  const overLocal = oversizedRes.candidates.find((c) => c.category === "hedera_local");
  assert.ok(overLocal);
  assert.equal(overLocal.spotReferenceOut, "15000000000"); // 15,000 USDC spot reference!
  assert.equal(overLocal.executableAmountIn, null);
  assert.equal(overLocal.executableExpectedOut, null);
  assert.equal(overLocal.executableMinOut, null);
  assert.equal(overLocal.feasibility.economically_feasible, false);
  assert.equal(overLocal.feasibility.available, false);
  assert.equal(overLocal.feasibility.unavailable, true);
  assert.equal(overLocal.primaryStatus, "unavailable");

  // 4) Spot covers wallet HBAR (22,050 HBAR -> 2,205 USDC spot >= 2,200 USDC), yet AMM input needs ~22,115 HBAR + gas
  // On a deep 10,000,000 HBAR / 1,000,000 USDC pool, price impact is ~22 bps (<= 100 bps slippage!),
  // isolating wallet HBAR insufficiency despite favorable spot reference.
  const tightSnap = makeSnapshot({
    wsId: mainnetWs.id,
    env: "mainnet",
    nowIso,
    hbarAvailable: "2205000000000", // 22,050 HBAR (spot = 2,205 USDC >= 2,200 USDC)
  });
  const tightObj = await createObj(mainnetWs.id, "0.0.888001", "2200000000");
  const tightRes = await inspectMarketLiquidity(db, owner, mainnetWs.id, {
    objectiveId: tightObj.id,
    stateSnapshot: tightSnap,
    nowIso,
    quoteAdapters: makeMainnetAdapters({
      reserveIn: "1000000000000000", // 10,000,000 HBAR
      reserveOut: "1000000000000", // 1,000,000 USDC
    }),
  });
  const tightLocal = tightRes.candidates.find((c) => c.category === "hedera_local");
  assert.ok(tightLocal);
  assert.equal(tightLocal.feasibility.economically_feasible, true);
  assert.equal(tightLocal.feasibility.available, false);
  assert.equal(tightLocal.primaryStatus, "unavailable");
  assert.ok(tightLocal.blockers.some((b) => b.includes("unencumbered HBAR")));
});

test("Testnet and demo cross-chain honesty: supported=false and primaryStatus=unavailable with Mainnet-only explanation", async () => {
  const nowIso = new Date().toISOString();
  const testObj = await createObj(testnetWs.id, "0.0.7100", "50000000");
  const testSnap = makeSnapshot({ wsId: testnetWs.id, env: "testnet", nowIso });
  const testRes = await inspectMarketLiquidity(db, owner, testnetWs.id, {
    objectiveId: testObj.id,
    stateSnapshot: testSnap,
    nowIso,
    quoteAdapters: {
      saucerV1: {
        getPool: async () => ({
          available: true,
          pool: "0x000000000000000000000000000000000000bbbb",
          reserveIn: "10000000000000",
          reserveOut: "10000000000",
          feeBps: 30,
        }),
      },
      hederaAccess: {
        inspectTokenAccess: async () => ({ exists: true, associated: true, autoAssociation: false }),
      },
    },
  });

  const testLocal = testRes.candidates.find((c) => c.category === "hedera_local");
  const testCross = testRes.candidates.find((c) => c.category === "cross_chain");
  const testMixed = testRes.candidates.find((c) => c.category === "mixed");
  assert.equal(testLocal.primaryStatus, "available");
  assert.equal(testCross.feasibility.supported, false);
  assert.equal(testCross.feasibility.available, false);
  assert.equal(testCross.feasibility.unavailable, true);
  assert.equal(testCross.primaryStatus, "unavailable");
  assert.equal(testCross.executableExpectedOut, null);
  assert.ok(testCross.blockers.some((b) => /Mainnet only/i.test(b)));
  assert.equal(testMixed.feasibility.supported, false);
  assert.equal(testMixed.primaryStatus, "unavailable");

  const demoObj = await createObj(demoWs.id, "0.0.7100", "50000000");
  const demoRes = await inspectMarketLiquidity(db, owner, demoWs.id, {
    objectiveId: demoObj.id,
    nowIso,
  });
  const demoCross = demoRes.candidates.find((c) => c.category === "cross_chain");
  assert.equal(demoCross.feasibility.supported, false);
  assert.equal(demoCross.primaryStatus, "unavailable");
});

test("Mainnet cross-chain destination token association, WETH route, and unpriced ETH fee honesty", async () => {
  const nowIso = new Date().toISOString();
  const obj = await createObj(mainnetWs.id, "0.0.888001", "100000000"); // 100 USDC
  const snap = makeSnapshot({
    wsId: mainnetWs.id,
    env: "mainnet",
    nowIso,
    uniWethAvailable: "2000000000000000000", // 2 WETH
  });

  // Missing Hedera USDT0 association blocks cross-chain while local stays available
  const noUsdt0Res = await inspectMarketLiquidity(db, owner, mainnetWs.id, {
    objectiveId: obj.id,
    stateSnapshot: snap,
    nowIso,
    quoteAdapters: makeMainnetAdapters({ usdt0Associated: false, usdcAssociated: true }),
  });
  const ccNoUsdt0 = noUsdt0Res.candidates.find((c) => c.routeId === "cross_chain:unichain_usdc_to_hedera_usdc");
  assert.equal(ccNoUsdt0.destinationCompatible, false);
  assert.equal(ccNoUsdt0.associationSatisfied, false);
  assert.equal(ccNoUsdt0.feasibility.supported, true);
  assert.equal(ccNoUsdt0.feasibility.available, false);
  assert.equal(ccNoUsdt0.primaryStatus, "unavailable");
  assert.ok(ccNoUsdt0.blockers.some((b) => b.includes("USDT0")));

  // Associated USDT0 + USDC with WETH route + unpriced ETH native fee
  const unpricedRes = await inspectMarketLiquidity(db, owner, mainnetWs.id, {
    objectiveId: obj.id,
    stateSnapshot: snap,
    nowIso,
    quoteAdapters: makeMainnetAdapters({ usdcPerEth: null }),
  });
  const ccUsdcUnpriced = unpricedRes.candidates.find((c) => c.routeId === "cross_chain:unichain_usdc_to_hedera_usdc");
  const ccWeth = unpricedRes.candidates.find((c) => c.routeId === "cross_chain:unichain_weth_to_hedera_usdc");
  assert.equal(ccUsdcUnpriced.destinationCompatible, true);
  assert.equal(ccUsdcUnpriced.feasibility.available, true);
  assert.equal(ccUsdcUnpriced.primaryStatus, "available");
  assert.equal(ccUsdcUnpriced.costs.totalEstimatedCostUsdc, null); // honest null when ETH/USDC unpriced
  assert.ok(ccWeth);
  assert.equal(ccWeth.sourceAsset.symbol, "WETH");
  assert.equal(ccWeth.primaryStatus, "available");
  assert.ok(BigInt(ccWeth.costs.totalEstimatedCostUsdc) > 0n); // WETH->USDT0 swap priced ETH rate
});

test("Mixed route partitions partial local HBAR + external cross-chain WITHOUT double counting fees or HBAR gas", async () => {
  const nowIso = new Date().toISOString();
  const obj = await createObj(mainnetWs.id, "0.0.888001", "100000000"); // 100 USDC
  // Pool: 10,000 HBAR / 1,000 USDC -> 0.10 USDC/HBAR.
  // Wallet has 200 HBAR (20_000_000_000 tinybars), only enough for ~19.3 USDC locally, plus 500 Unichain USDC.
  const partialSnap = makeSnapshot({
    wsId: mainnetWs.id,
    env: "mainnet",
    nowIso,
    hbarAvailable: "20000000000", // 200 HBAR
    uniUsdcAvailable: "500000000", // 500 Unichain USDC
  });

  const res = await inspectMarketLiquidity(db, owner, mainnetWs.id, {
    objectiveId: obj.id,
    stateSnapshot: partialSnap,
    nowIso,
    quoteAdapters: makeMainnetAdapters({
      reserveIn: "1000000000000", // 10,000 HBAR
      reserveOut: "1000000000", // 1,000 USDC
      nativeFeeWei: "100000000000000",
      uniGasWei: "50000000000000",
      oftGasWei: "50000000000000",
      hederaV2GasTinybars: "5000000",
      usdcPerEth: "3000000000",
    }),
  });

  const local = res.candidates.find((c) => c.category === "hedera_local");
  const cross = res.candidates.find((c) => c.routeId === "cross_chain:unichain_usdc_to_hedera_usdc");
  const mixed = res.candidates.find((c) => c.category === "mixed");

  assert.equal(local.feasibility.available, false); // 200 HBAR alone cannot buy 100 USDC
  assert.equal(cross.feasibility.available, true);
  assert.equal(mixed.feasibility.available, true);
  assert.equal(mixed.primaryStatus, "available");
  assert.ok(BigInt(mixed.executableExpectedOut) >= 100_000_000n);

  // Verify non-double-counted costs:
  // Cross-chain protocol fee on full 100 USDC > cross-chain portion of mixed protocol fee,
  // and mixed bridgeFee equals one bridge execution (100000000000000 wei), never doubled.
  assert.equal(mixed.costs.bridgeFeeBaseUnits, "100000000000000");
  assert.equal(mixed.costs.networkFeeBaseUnits, "100000000000000"); // 50e12 + 50e12 once
  assert.ok(BigInt(mixed.costs.totalEstimatedCostUsdc) > 0n);
  // Confirm mixed total cost is strictly less than summing a full 100 USDC local + full 100 USDC cross-chain cost
  assert.ok(
    BigInt(mixed.costs.totalEstimatedCostUsdc) <
      BigInt(local.costs.totalEstimatedCostUsdc) + BigInt(cross.costs.totalEstimatedCostUsdc)
  );

  // Confirm mixed does NOT double-count HBAR gas vs swap input when HBAR equals only localGas + destV2Gas (0.10 HBAR)
  const gasOnlySnap = makeSnapshot({
    wsId: mainnetWs.id,
    env: "mainnet",
    nowIso,
    hbarAvailable: "10000000", // 0.10 HBAR = 5,000,000 local gas + 5,000,000 V2 gas
    uniUsdcAvailable: "500000000",
  });
  const gasOnlyRes = await inspectMarketLiquidity(db, owner, mainnetWs.id, {
    objectiveId: obj.id,
    stateSnapshot: gasOnlySnap,
    nowIso,
    quoteAdapters: makeMainnetAdapters({
      reserveIn: "1000000000000",
      reserveOut: "1000000000",
      hederaV2GasTinybars: "5000000",
    }),
  });
  const gasOnlyMixed = gasOnlyRes.candidates.find((c) => c.category === "mixed");
  assert.equal(gasOnlyMixed.feasibility.available, false);
  assert.equal(gasOnlyMixed.primaryStatus, "unavailable");
});

test("Policy authorization gating, missing/unverified observation honesty, and temporal feasibility", async () => {
  const nowIso = new Date().toISOString();
  const snap = makeSnapshot({ wsId: mainnetWs.id, env: "mainnet", nowIso });

  // 1) Restricted policy: cross-chain disabled, local-swap enabled, small cap
  const restrictedWs = await store.createWorkspace(db, owner, {
    name: "Phase 06.02 Restricted",
    environment: "mainnet",
    settlementAccountId: "0.0.888002",
    settlementAsset: "USDC",
    displayCurrency: "USD",
    policy: {
      ...basePolicy,
      maxPerOperationUsdc: 60,
      maxDailySpendUsdc: 100,
      maxCapitalExpenditureUsdc: 100,
      allowedExecutionNetworks: ["hedera"],
      allowedOperations: ["balance-read", "quote-discovery", "local-swap"],
      allowCrossChainFunding: false,
      allowMixedFunding: false,
      allowUniswapSourcing: false,
    },
  });
  const restrictedObj = await createObj(restrictedWs.id, "0.0.888002", "50000000", {
    constraints: {
      maxCapitalExpenditureUsdc: 100,
      allowCrossChainFunding: false,
      allowedFundingSources: ["hedera_local"],
      allowedFundingNetworks: ["hedera"],
      allowedFundingAssets: ["HBAR"],
    },
  });

  const restrictedRes = await inspectMarketLiquidity(db, owner, restrictedWs.id, {
    objectiveId: restrictedObj.id,
    nowIso,
    quoteAdapters: makeMainnetAdapters(),
  });
  const rLocal = restrictedRes.candidates.find((c) => c.category === "hedera_local");
  const rCross = restrictedRes.candidates.find((c) => c.category === "cross_chain");
  const rMixed = restrictedRes.candidates.find((c) => c.category === "mixed");
  assert.equal(rLocal.feasibility.authorized, true);
  assert.equal(rCross.feasibility.authorized, false);
  assert.equal(rMixed.feasibility.authorized, false);

  // 2) Short objective deadline (60s left): local (5s) temporally feasible, cross-chain (180s) temporally infeasible
  const shortObj = await createObj(mainnetWs.id, "0.0.888001", "50000000", {
    deadline: new Date(Date.parse(nowIso) + 60_000).toISOString(),
  });
  const shortRes = await inspectMarketLiquidity(db, owner, mainnetWs.id, {
    objectiveId: shortObj.id,
    stateSnapshot: snap,
    nowIso,
    quoteAdapters: makeMainnetAdapters(),
  });
  assert.equal(shortRes.candidates.find((c) => c.category === "hedera_local").feasibility.temporally_feasible, true);
  assert.equal(shortRes.candidates.find((c) => c.category === "cross_chain").feasibility.temporally_feasible, false);

  // 3) Unverified / null HBAR balance observation stays null (never coerced to "0") and marks unverified=true
  const unverifiedSnap = makeSnapshot({
    wsId: mainnetWs.id,
    env: "mainnet",
    nowIso,
    hbarAvailable: null,
    hbarMeta: { epistemic: "unknown", verified: false, freshness: "missing" },
  });
  const unvObj = await createObj(mainnetWs.id, "0.0.888001", "50000000");
  const unvRes = await inspectMarketLiquidity(db, owner, mainnetWs.id, {
    objectiveId: unvObj.id,
    stateSnapshot: unverifiedSnap,
    nowIso,
    quoteAdapters: makeMainnetAdapters(),
  });
  const unvLocal = unvRes.candidates.find((c) => c.category === "hedera_local");
  assert.equal(unvLocal.feasibility.unverified, true);
  assert.equal(unvLocal.primaryStatus, "unverified");

  // 4) Emergency pause blocks all route authorizations (isolated workspace)
  const pausedWs = await store.createWorkspace(db, owner, {
    name: "Phase 06.02 Paused",
    environment: "mainnet",
    settlementAccountId: "0.0.888003",
    settlementAsset: "USDC",
    displayCurrency: "USD",
    policy: basePolicy,
  });
  const pausedObj = await createObj(pausedWs.id, "0.0.888003", "50000000");
  await store.createPolicyVersion(db, owner, pausedWs.id, {
    ...basePolicy,
    executionPaused: true,
  });
  const pausedRes = await inspectMarketLiquidity(db, owner, pausedWs.id, {
    objectiveId: pausedObj.id,
    nowIso,
    quoteAdapters: makeMainnetAdapters(),
  });
  for (const c of pausedRes.candidates) {
    assert.equal(c.feasibility.authorized, false);
  }
});
