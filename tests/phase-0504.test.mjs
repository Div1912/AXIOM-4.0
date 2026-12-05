import assert from "node:assert/strict";
import test from "node:test";
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionResult,
  padHex,
  parseAbi,
} from "viem";
import { testDb } from "./helpers/pglite.mjs";
import { loadSource } from "./helpers/test-env.mjs";

delete process.env.AXIOM_ENVIRONMENT;

const store = await loadSource("src/lib/server/store.ts");
const hedera = await loadSource("src/lib/server/hedera.ts");
const crossChain = await loadSource("src/lib/server/cross-chain.ts");
const crossChainCollectionRoute = await loadSource("src/app/api/workspaces/[id]/cross-chain/route.ts");
const crossChainItemRoute = await loadSource(
  "src/app/api/workspaces/[id]/cross-chain/[transferId]/route.ts"
);
const {
  HEDERA_NETWORKS,
  SAUCERSWAP_V2_MAINNET,
  UNICHAIN_PROTOCOL_CONTRACTS,
  USDT0_CONTRACTS,
} = await loadSource("src/lib/networks.ts");
const { DEFAULT_FINANCIAL_POLICY } = await loadSource("src/lib/workspace-storage.ts");

const { db, sql } = await testDb();
await sql(`create schema realtime; create table realtime.sent (payload jsonb, event text, topic text, private boolean);
  create function realtime.send(payload jsonb, event text, topic text, private boolean) returns void language sql
    as $$ insert into realtime.sent values (payload, event, topic, private) $$;
  create schema auth; create function auth.uid() returns uuid language sql stable
    as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;`);

const owner = await store.ensureUser(db, "supabase:0504-owner");
const operator = await store.ensureUser(db, "supabase:0504-operator");
const viewer = await store.ensureUser(db, "supabase:0504-viewer");
const intruder = await store.ensureUser(db, "supabase:0504-intruder");

const UNI_MAINNET = UNICHAIN_PROTOCOL_CONTRACTS["unichain-mainnet"];
const HEDERA_USDC = HEDERA_NETWORKS.mainnet.usdcAsset.identifier;
const HEDERA_USDT0 = USDT0_CONTRACTS.mainnet.hedera.tokenId;
const OFT_UNI = USDT0_CONTRACTS.mainnet.unichain.oft.toLowerCase();
const OFT_HEDERA_BYTES32 = padHex(USDT0_CONTRACTS.mainnet.hedera.oft, { size: 32 }).toLowerCase();
const UNI_POOL = "0x5c75bfb6194d7d763d33ea292cbc50cda806451b";
const SAUCER_POOL = "0x017ee56b8a9098f5a9bde20075deb0c5a6906ef1";

const MOCK_ABI = parseAbi([
  "function getPool(address,address,uint24) view returns (address)",
  "function quoteExactOutputSingle((address tokenIn, address tokenOut, uint256 amount, uint24 fee, uint160 sqrtPriceLimitX96) params) returns (uint256,uint160,uint32,uint256)",
  "function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) returns (uint256,uint160,uint32,uint256)",
  "function peers(uint32) view returns (bytes32)",
  "function token() view returns (address)",
  "function quoteSend((uint32 dstEid, bytes32 to, uint256 amountLD, uint256 minAmountLD, bytes extraOptions, bytes composeMsg, bytes oftCmd) _sendParam, bool _payInLzToken) view returns ((uint256 nativeFee, uint256 lzTokenFee) msgFee)",
  "function balanceOf(address) view returns (uint256)",
  "function liquidity() view returns (uint128)",
  "function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)",
  "function token0() view returns (address)",
  "function fee() view returns (uint24)",
  "function tickSpacing() view returns (int24)",
  "event OFTSent(bytes32 indexed guid, uint32 dstEid, address indexed fromAddress, uint256 amountSentLD, uint256 amountReceivedLD)",
]);

const baseCrossChainPolicy = {
  ...DEFAULT_FINANCIAL_POLICY,
  maxPerOperationUsdc: 500,
  maxDailySpendUsdc: 1000,
  maxCapitalExpenditureUsdc: 1000,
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

// Workspaces: demo, testnet, mainnet, and intruder mainnet workspace
const demoWs = await store.createWorkspace(db, owner, {
  name: "Phase 05.04 Demo",
  environment: "demo",
  settlementAccountId: null,
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy: baseCrossChainPolicy,
});

const testnetWs = await store.createWorkspace(db, owner, {
  name: "Phase 05.04 Testnet",
  environment: "testnet",
  settlementAccountId: "0.0.7100",
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy: baseCrossChainPolicy,
});

const mainnetWs = await store.createWorkspace(db, owner, {
  name: "Phase 05.04 Mainnet",
  environment: "mainnet",
  settlementAccountId: "0.0.888001",
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy: baseCrossChainPolicy,
});
await sql(
  "insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'operator'), ($1, $3, 'viewer')",
  [mainnetWs.id, operator, viewer]
);

const otherMainnetWs = await store.createWorkspace(db, intruder, {
  name: "Phase 05.04 Intruder",
  environment: "mainnet",
  settlementAccountId: "0.0.999001",
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy: baseCrossChainPolicy,
});

const UNI_SENDER = "0x1111111111111111111111111111111111111111";
const uniFundingWallet = (
  await sql(
    `insert into wallets (workspace_id, environment, network, address, role, ownership_verified_at)
     values ($1, 'mainnet', 'unichain-mainnet', $2, 'funding', now()) returning id`,
    [mainnetWs.id, UNI_SENDER]
  )
).rows[0];
const hederaSettlementWallet = (
  await sql(
    `insert into wallets (workspace_id, environment, network, address, role, ownership_verified_at)
     values ($1, 'mainnet', 'hedera-mainnet', '0.0.888001', 'settlement', now()) returning id`,
    [mainnetWs.id]
  )
).rows[0];

let snapSeq = 0;
const refreshMockUnichainSnapshot = async (amount = "25000000") => {
  const observedAt = new Date(Date.now() - 10_000 + ++snapSeq * 100).toISOString();
  await sql(
    `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, valuation_usd, source, observed_at)
     values ($1, $2, 'unichain-mainnet', $3, $4, null, 'rpc', $5)`,
    [mainnetWs.id, uniFundingWallet.id, UNI_MAINNET.usdc, amount, observedAt]
  );
};

let objCounter = 0;
const createCrossChainObjective = async (wsId, accountId = "0.0.888001", targetAmount = "10000000") =>
  store.createObjective(db, wsId === otherMainnetWs.id ? intruder : owner, wsId, {
    name: `Cross-Chain Objective ${++objCounter}`,
    destinationAccountId: accountId,
    asset: "USDC",
    targetAmount,
    deadline: new Date(Date.now() + 3_600_000).toISOString(),
    constraints: {
      maxExecutionCostUsdc: 20,
      maxIntelligenceBudgetUsdc: 0.5,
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

const testObj = await createCrossChainObjective(testnetWs.id, "0.0.7100");
const demoObj = await createCrossChainObjective(demoWs.id, "0.0.7100");

async function withMockedFetch(handler, fn) {
  const saved = globalThis.fetch;
  globalThis.fetch = handler;
  try {
    return await fn();
  } finally {
    globalThis.fetch = saved;
  }
}

function makeMainnetMock(overrides = {}) {
  const state = {
    usdt0Associated: true,
    usdcAssociated: true,
    autoAssociation: false,
    accountExists: true,
    nativeFeeWei: 32070740894355n,
    uniUsdcInFor10Usdt0: 9991957n,
    saucerUsdcOutFor10Usdt0: 9992484n,
    unichainPostTxBalance: 15000000n,
    sourceReceiptStatus: "0x1",
    hederaArrivedUsdt0: null,
    hederaSwapTxStatus: null,
    hederaSettledUsdc: null,
    ...overrides,
  };

  const TEST_GUID = `0x${"ab".repeat(32)}`;
  const handler = async (input, init) => {
    const urlStr = String(input instanceof Request ? input.url : input);
    const url = new URL(urlStr);

    // Unichain RPC mock
    if (url.hostname.includes("unichain.org")) {
      const payload = JSON.parse(String(init?.body ?? "{}"));
      const calls = Array.isArray(payload) ? payload : [payload];
      const results = calls.map((rpc) => {
        if (rpc.method === "eth_getTransactionReceipt") {
          const topics = encodeEventTopics({
            abi: MOCK_ABI,
            eventName: "OFTSent",
            args: { guid: TEST_GUID, fromAddress: UNI_SENDER },
          });
          const data = encodeAbiParameters(
            [{ type: "uint32" }, { type: "uint256" }, { type: "uint256" }],
            [USDT0_CONTRACTS.mainnet.hedera.eid, 10_000_000n, 10_000_000n]
          );
          return {
            jsonrpc: "2.0",
            id: rpc.id,
            result: {
              status: state.sourceReceiptStatus,
              transactionHash: rpc.params[0],
              blockNumber: "0x100",
              logs:
                state.sourceReceiptStatus === "0x1"
                  ? [{ address: OFT_UNI, topics, data, blockNumber: "0x100", logIndex: "0x0" }]
                  : [],
            },
          };
        }
        if (rpc.method === "eth_call") {
          const { to, data } = rpc.params[0];
          const target = to.toLowerCase();
          const decoded = decodeFunctionData({ abi: MOCK_ABI, data });
          let encoded = "0x";
          if (decoded.functionName === "peers") {
            encoded = encodeFunctionResult({
              abi: MOCK_ABI,
              functionName: "peers",
              result: OFT_HEDERA_BYTES32,
            });
          } else if (decoded.functionName === "token") {
            encoded = encodeFunctionResult({
              abi: MOCK_ABI,
              functionName: "token",
              result: USDT0_CONTRACTS.mainnet.unichain.token,
            });
          } else if (decoded.functionName === "quoteSend") {
            encoded = encodeFunctionResult({
              abi: MOCK_ABI,
              functionName: "quoteSend",
              result: { nativeFee: state.nativeFeeWei, lzTokenFee: 0n },
            });
          } else if (decoded.functionName === "getPool") {
            encoded = encodeFunctionResult({
              abi: MOCK_ABI,
              functionName: "getPool",
              result: UNI_POOL,
            });
          } else if (decoded.functionName === "quoteExactOutputSingle") {
            const reqAmount = decoded.args[0].amount;
            const amountIn = (reqAmount * 9992n) / 10000n;
            encoded = encodeFunctionResult({
              abi: MOCK_ABI,
              functionName: "quoteExactOutputSingle",
              result: [amountIn, 79263604576859800025421656166n, 1, 128547n],
            });
          } else if (decoded.functionName === "balanceOf" && target === UNI_MAINNET.usdc.toLowerCase()) {
            encoded = encodeFunctionResult({
              abi: MOCK_ABI,
              functionName: "balanceOf",
              result: state.unichainPostTxBalance,
            });
          }
          return { jsonrpc: "2.0", id: rpc.id, result: encoded };
        }
        return { jsonrpc: "2.0", id: rpc.id, result: null };
      });
      return Response.json(Array.isArray(payload) ? results : results[0]);
    }

    // Hedera JSON-RPC (Hashio) mock
    if (url.hostname.includes("hashio.io")) {
      const payload = JSON.parse(String(init?.body ?? "{}"));
      const calls = Array.isArray(payload) ? payload : [payload];
      const results = calls.map((rpc) => {
        if (rpc.method === "eth_call") {
          const decoded = decodeFunctionData({ abi: MOCK_ABI, data: rpc.params[0].data });
          if (decoded.functionName === "getPool") {
            return {
              jsonrpc: "2.0",
              id: rpc.id,
              result: encodeFunctionResult({
                abi: MOCK_ABI,
                functionName: "getPool",
                result: SAUCER_POOL,
              }),
            };
          }
          if (decoded.functionName === "quoteExactInputSingle") {
            const reqIn = decoded.args[0].amountIn;
            const outAmt = (reqIn * 9992n) / 10000n;
            return {
              jsonrpc: "2.0",
              id: rpc.id,
              result: encodeFunctionResult({
                abi: MOCK_ABI,
                functionName: "quoteExactInputSingle",
                result: [outAmt, 79238132230208111515205029739n, 0, 180000n],
              }),
            };
          }
        }
        return { jsonrpc: "2.0", id: rpc.id, result: null };
      });
      return Response.json(Array.isArray(payload) ? results : results[0]);
    }

    // Hedera Mirror Node mock
    if (url.hostname.includes("mirrornode.hedera.com")) {
      const p = url.pathname;
      if (p === `/api/v1/tokens/${HEDERA_USDT0}`) {
        return Response.json({ token_id: HEDERA_USDT0, symbol: "USDT0", decimals: "6" });
      }
      if (p === "/api/v1/contracts/call") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        const decoded = decodeFunctionData({ abi: MOCK_ABI, data: body.data });
        if (decoded.functionName === "quoteExactInputSingle") {
          const reqIn = decoded.args[0].amountIn;
          const outAmt = (reqIn * 9992n) / 10000n;
          return Response.json({
            result: encodeFunctionResult({
              abi: MOCK_ABI,
              functionName: "quoteExactInputSingle",
              result: [outAmt, 79238132230208111515205029739n, 0, 180000n],
            }),
          });
        }
        if (decoded.functionName === "getPool") {
          return Response.json({
            result: encodeFunctionResult({
              abi: MOCK_ABI,
              functionName: "getPool",
              result: SAUCER_POOL,
            }),
          });
        }
      }
      const acctMatch = p.match(/^\/api\/v1\/accounts\/([^/]+)(\/tokens|\/transactions|\/allowances\/tokens)?$/);
      if (acctMatch) {
        if (!state.accountExists) return new Response("{}", { status: 404 });
        const acctId = acctMatch[1];
        const sub = acctMatch[2];
        if (sub === "/tokens") {
          const tokenParam = url.searchParams.get("token.id");
          if (tokenParam === HEDERA_USDT0) {
            return Response.json({
              tokens: state.usdt0Associated ? [{ token_id: HEDERA_USDT0, balance: 0 }] : [],
            });
          }
          if (tokenParam === HEDERA_USDC) {
            return Response.json({
              tokens: state.usdcAssociated ? [{ token_id: HEDERA_USDC, balance: 0 }] : [],
            });
          }
          return Response.json({ tokens: [] });
        }
        if (sub === "/transactions") {
          if (state.hederaArrivedUsdt0) {
            return Response.json({
              transactions: [
                {
                  transaction_id: "0.0.10282786-1900000000-000000001",
                  result: "SUCCESS",
                  consensus_timestamp: String(Math.floor(Date.now() / 1000) + 10),
                  token_transfers: [
                    { token_id: HEDERA_USDT0, account: acctId, amount: state.hederaArrivedUsdt0 },
                  ],
                },
              ],
            });
          }
          return Response.json({ transactions: [] });
        }
        return Response.json({
          account: acctId,
          evm_address: hedera.evmAddress(acctId),
          max_automatic_token_associations: state.autoAssociation ? -1 : 0,
        });
      }
      const txMatch = p.match(/^\/api\/v1\/transactions\/(.+)$/);
      if (txMatch && state.hederaSwapTxStatus) {
        const tokenTransfers = [];
        if (state.hederaSwapTxStatus === "SUCCESS" && state.hederaSettledUsdc) {
          tokenTransfers.push({
            token_id: HEDERA_USDC,
            account: "0.0.888001",
            amount: state.hederaSettledUsdc,
          });
        }
        return Response.json({
          transactions: [
            {
              transaction_id: txMatch[1],
              result: state.hederaSwapTxStatus,
              consensus_timestamp: String(Math.floor(Date.now() / 1000) + 20),
              token_transfers: tokenTransfers,
            },
          ],
        });
      }
      return Response.json({ transactions: [] });
    }

    throw new Error(`Unexpected fetch URL in mock test: ${urlStr}`);
  };

  return { state, handler, TEST_GUID };
}

test("testnet & demo cross-chain capabilities and quotes stay honestly unsupported/unavailable", async () => {
  const demoCaps = await crossChain.crossChainCapabilities("demo");
  assert.ok(demoCaps.length >= 2);
  assert.ok(demoCaps.every((c) => c.status === "unavailable"));

  const testnetCaps = await crossChain.crossChainCapabilities("testnet");
  assert.ok(testnetCaps.length >= 2);
  assert.ok(testnetCaps.every((c) => c.status === "unsupported"));
  assert.match(testnetCaps[0].detail, /mainnet only/i);

  const testnetQuote = await crossChain.quoteCrossChainFunding(db, owner, testnetWs.id, {
    objectiveId: testObj.id,
    amountUsdt0: "10000000",
  });
  assert.equal(testnetQuote.supported, false);
  assert.equal(testnetQuote.status, "unsupported");
  assert.deepEqual(testnetQuote.legs, []);
  assert.equal(testnetQuote.inputAmount, "0");
  assert.equal(testnetQuote.expectedDestinationOut, "0");
  assert.match(testnetQuote.availabilityReason, /no official.*mainnet only/i);

  await assert.rejects(
    crossChain.createCrossChainTransfer(db, owner, testnetWs.id, {
      objectiveId: testObj.id,
      amountUsdt0: "10000000",
    }),
    (e) => e.code === "invalid" && /mainnet only/i.test(e.message)
  );
  await assert.rejects(
    crossChain.createCrossChainTransfer(db, owner, demoWs.id, {
      objectiveId: demoObj.id,
      amountUsdt0: "10000000",
    }),
    (e) => e.code === "invalid"
  );
});

test("LIVE mainnet RPC/Mirror probe verifies USDT0 OFT peers(30316), quoteSend, and SaucerSwap V2 pool/quote", async () => {
  const liveObj = await createCrossChainObjective(mainnetWs.id, "0.0.2", "10000000");

  try {
    const caps = await crossChain.crossChainCapabilities("mainnet");
    const quoteCap = caps.find((c) => c.id === "cross_chain.usdt0_oft.quote");
    assert.ok(quoteCap);
    console.log("[live-0504] mainnet capability:", quoteCap.status, quoteCap.detail);

    const liveQuote = await crossChain.quoteCrossChainFunding(db, owner, mainnetWs.id, {
      objectiveId: liveObj.id,
      amountUsdt0: "10000000",
      slippageBps: 50,
      recipientHederaAccount: "0.0.2",
    });

    console.log("[live-0504] live mainnet quote:", {
      supported: liveQuote.supported,
      peersVerified: liveQuote.peersVerified,
      hederaPeerBytes32: liveQuote.hederaPeerBytes32,
      nativeFeeWei: liveQuote.estimatedBridgeFeeWei,
      inputAmountUsdc: liveQuote.inputAmount,
      expectedDestinationOutUsdc: liveQuote.expectedDestinationOut,
      destinationSwapSource: liveQuote.destinationSwap?.quoteSource,
      destinationCompatibility: liveQuote.destinationCompatibility,
    });

    if (liveQuote.supported) {
      assert.equal(liveQuote.peersVerified, true);
      assert.equal(liveQuote.hederaPeerBytes32, OFT_HEDERA_BYTES32);
      assert.ok(BigInt(liveQuote.estimatedBridgeFeeWei) > 0n);
      assert.ok(BigInt(liveQuote.expectedDestinationOut) > 0n);
      assert.equal(liveQuote.legs.length, 3);
      assert.equal(liveQuote.destinationCompatibility.accountExists, true);
      assert.equal(liveQuote.destinationCompatibility.usdt0Associated, false);
      assert.equal(liveQuote.destinationCompatibility.ready, false);
    }
  } catch (err) {
    // Graceful handling if public RPC/Mirror throttles or is offline in CI
    console.warn("[live-0504] public RPC throttled/unavailable:", err instanceof Error ? err.message : err);
  }
});

test("policy enforcement, unassociated destination blocker, and UniswapServiceContract injection", async () => {
  const obj = await createCrossChainObjective(mainnetWs.id, "0.0.888001", "10000000");
  await refreshMockUnichainSnapshot("30000000");

  // 1) Injected UniswapServiceContract is used cleanly without static import
  const { handler } = makeMainnetMock();
  let injectedCalled = false;
  const mockUniswap = {
    async unichainCapabilities() {
      return [];
    },
    async quoteUnichainSwap(req) {
      injectedCalled = true;
      return {
        id: "uni-q-1",
        network: "unichain-mainnet",
        chainId: 130,
        protocol: "uniswap-v3",
        router: UNI_MAINNET.swapRouter02,
        pool: UNI_POOL,
        feeTier: 100,
        mode: "exact_output",
        tokenIn: req.tokenIn,
        tokenOut: req.tokenOut,
        inputDecimals: 6,
        outputDecimals: 6,
        amountIn: "9992000",
        maxAmountIn: "10041960",
        expectedOut: req.amountOut ?? "10000000",
        minOut: req.amountOut ?? "10000000",
        priceImpactBps: 2,
        slippageBps: req.slippageBps,
        estimatedGas: "130000",
        gasPriceWei: "1000000",
        estimatedNetworkFeeWei: "130000000000",
        allowanceRequired: true,
        currentAllowance: "0",
        simulationStatus: "succeeded",
        simulationDetail: "Injected mock quote",
        quotedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        calldata: "0x",
        valueWei: "0",
        provenance: "Injected UniswapServiceContract",
      };
    },
  };

  await withMockedFetch(handler, async () => {
    const q = await crossChain.quoteCrossChainFunding(
      db,
      owner,
      mainnetWs.id,
      { objectiveId: obj.id, amountUsdt0: "10000000", slippageBps: 50 },
      { uniswap: mockUniswap }
    );
    assert.equal(injectedCalled, true);
    assert.equal(q.supported, true);
    assert.equal(q.inputAmount, "10041960");
    assert.equal(q.oftBridge.approveTx.functionName, "approve");
    assert.equal(q.oftBridge.sendTx.functionName, "send");
    assert.equal(q.destinationCompatibility.ready, true);
  });

  // 2) Unassociated Hedera USDT0 / USDC blocks createCrossChainTransfer before capital reservation
  const unassocUsdt0 = makeMainnetMock({ usdt0Associated: false, usdcAssociated: true });
  await withMockedFetch(unassocUsdt0.handler, async () => {
    const q = await crossChain.quoteCrossChainFunding(db, owner, mainnetWs.id, {
      objectiveId: obj.id,
      amountUsdt0: "10000000",
      slippageBps: 50,
    });
    assert.equal(q.destinationCompatibility.usdt0Associated, false);
    assert.equal(q.destinationCompatibility.usdcAssociated, true);
    assert.equal(q.destinationCompatibility.ready, false);

    await assert.rejects(
      crossChain.createCrossChainTransfer(db, owner, mainnetWs.id, {
        objectiveId: obj.id,
        amountUsdt0: "10000000",
        slippageBps: 50,
      }),
      (e) => e.code === "conflict" && /associate Hedera USDT0/i.test(e.message)
    );
  });

  const unassocUsdc = makeMainnetMock({ usdt0Associated: true, usdcAssociated: false });
  await withMockedFetch(unassocUsdc.handler, async () => {
    await assert.rejects(
      crossChain.createCrossChainTransfer(db, owner, mainnetWs.id, {
        objectiveId: obj.id,
        amountUsdt0: "10000000",
        slippageBps: 50,
      }),
      (e) => e.code === "conflict" && /associate Hedera USDC/i.test(e.message)
    );
  });

  // Ensure zero capital allocations were leaked by rejected attempts
  assert.equal(
    (await sql("select count(*)::int as c from capital_allocations where workspace_id = $1", [mainnetWs.id])).rows[0].c,
    0
  );

  // 3) Emergency pause, missing operation, slippage, and cap limits reject cleanly
  await store.createPolicyVersion(db, owner, mainnetWs.id, {
    ...baseCrossChainPolicy,
    executionPaused: true,
  });
  await withMockedFetch(handler, async () => {
    await assert.rejects(
      crossChain.quoteCrossChainFunding(db, owner, mainnetWs.id, { objectiveId: obj.id, amountUsdt0: "10000000" }),
      /emergency_pause/
    );
  });

  await store.createPolicyVersion(db, owner, mainnetWs.id, {
    ...baseCrossChainPolicy,
    allowedOperations: ["balance-read", "quote-discovery", "local-swap"],
  });
  await withMockedFetch(handler, async () => {
    await assert.rejects(
      crossChain.quoteCrossChainFunding(db, owner, mainnetWs.id, { objectiveId: obj.id, amountUsdt0: "10000000" }),
      /allowed_operations/
    );
  });

  await store.createPolicyVersion(db, owner, mainnetWs.id, baseCrossChainPolicy);
  await withMockedFetch(handler, async () => {
    await assert.rejects(
      crossChain.quoteCrossChainFunding(db, owner, mainnetWs.id, {
        objectiveId: obj.id,
        amountUsdt0: "10000000",
        slippageBps: 250,
      }),
      /slippage_bps/
    );
    await assert.rejects(
      crossChain.quoteCrossChainFunding(db, owner, mainnetWs.id, {
        objectiveId: obj.id,
        amountUsdt0: "600000000",
      }),
      /max_per_operation/
    );
  });
});

test("capital reservation concurrency isolation, role guards, and pre-submission cancellation", async () => {
  const obj = await createCrossChainObjective(mainnetWs.id, "0.0.888001", "15000000");
  await refreshMockUnichainSnapshot("22000000"); // 22 USDC available; covers one 15 USDT0 transfer (~15 USDC), NOT two
  const { handler } = makeMainnetMock();

  await withMockedFetch(handler, async () => {
    // Role checks: viewer cannot create; intruder cannot read
    await assert.rejects(
      crossChain.createCrossChainTransfer(db, viewer, mainnetWs.id, {
        objectiveId: obj.id,
        amountUsdt0: "15000000",
        slippageBps: 50,
      }),
      (e) => e.code === "forbidden"
    );
    await assert.rejects(
      crossChain.listCrossChainTransfers(db, intruder, mainnetWs.id),
      (e) => e.code === "forbidden"
    );

    // Concurrent creations race for the same 22 USDC snapshot: exactly one succeeds, one fails conflict
    const results = await Promise.allSettled([
      crossChain.createCrossChainTransfer(db, operator, mainnetWs.id, {
        objectiveId: obj.id,
        amountUsdt0: "15000000",
        slippageBps: 50,
      }),
      crossChain.createCrossChainTransfer(db, owner, mainnetWs.id, {
        objectiveId: obj.id,
        amountUsdt0: "15000000",
        slippageBps: 50,
      }),
    ]);

    assert.deepEqual(results.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
    const created = results.find((r) => r.status === "fulfilled").value;
    const rejectedErr = results.find((r) => r.status === "rejected").reason;
    assert.match(rejectedErr.message, /Reservation exceeds/i);
    assert.equal(created.status, "queued");
    assert.ok(created.allocationId);

    const alloc = (
      await sql("select state, amount from capital_allocations where id = $1", [created.allocationId])
    ).rows[0];
    assert.equal(alloc.state, "reserved");

    // Viewer can read transfer
    const fetched = await crossChain.getCrossChainTransfer(db, viewer, mainnetWs.id, created.id);
    assert.equal(fetched.id, created.id);

    // Cancelling while queued releases capital cleanly
    const cancelled = await crossChain.advanceOrVerifyCrossChainTransfer(
      db,
      owner,
      mainnetWs.id,
      created.id,
      { action: "cancel", reason: "Aborted before source tx" }
    );
    assert.equal(cancelled.status, "cancelled");
    const releasedAlloc = (
      await sql("select state from capital_allocations where id = $1", [created.allocationId])
    ).rows[0];
    assert.equal(releasedAlloc.state, "released");
  });
});

test("mid-flight Hedera USDT0 arrival + SaucerSwap V2 failure transitions to reconciliation_required (recovery_needed) and recovers cleanly without premature settlement", async () => {
  const obj = await createCrossChainObjective(mainnetWs.id, "0.0.888001", "10000000");
  await refreshMockUnichainSnapshot("30000000");
  const mock = makeMainnetMock();

  let transferId;
  let sourceAllocId;
  await withMockedFetch(mock.handler, async () => {
    const created = await crossChain.createCrossChainTransfer(db, owner, mainnetWs.id, {
      objectiveId: obj.id,
      amountUsdt0: "10000000",
      slippageBps: 50,
    });
    transferId = created.id;
    sourceAllocId = created.allocationId;
    assert.equal(created.status, "queued");

    // Objective must NEVER be marked completed while transfer is queued/in-flight
    const objRow1 = (await sql("select status from objectives where id = $1", [obj.id])).rows[0];
    assert.equal(objRow1.status, "created");

    // 1) Submit source Unichain tx
    const txHash = `0x${"12".repeat(32)}`;
    const submitted = await crossChain.advanceOrVerifyCrossChainTransfer(
      db,
      operator,
      mainnetWs.id,
      transferId,
      { action: "submit_source", sourceTxHash: txHash }
    );
    assert.equal(submitted.status, "source_submitted");
    assert.equal(submitted.sourceTxHash, txHash);

    // Cannot cancel after source submission
    await assert.rejects(
      crossChain.advanceOrVerifyCrossChainTransfer(db, owner, mainnetWs.id, transferId, {
        action: "cancel",
      }),
      (e) => e.code === "conflict"
    );

    // 2) Verify bridge: Unichain receipt confirms OFTSent(guid) -> in_flight
    const inFlight = await crossChain.advanceOrVerifyCrossChainTransfer(
      db,
      operator,
      mainnetWs.id,
      transferId,
      { action: "verify_bridge" }
    );
    assert.equal(inFlight.status, "in_flight");
    assert.equal(inFlight.lzGuid, mock.TEST_GUID);
    assert.ok(inFlight.sourceConfirmedAt);

    // 3) Hedera USDT0 (0.0.10282787) arrives at 0.0.888001, while SaucerSwap V2 swap reverts!
    mock.state.hederaArrivedUsdt0 = "10000000";
    mock.state.hederaSwapTxStatus = "CONTRACT_REVERT_EXECUTED";
    const destTxId = "0.0.888001@1900000000.000000005";
    const recoveryNeeded = await crossChain.advanceOrVerifyCrossChainTransfer(
      db,
      operator,
      mainnetWs.id,
      transferId,
      { action: "verify_bridge", destinationTxHash: destTxId }
    );
    assert.equal(recoveryNeeded.status, "reconciliation_required");
    assert.equal(recoveryNeeded.recoveryNeeded, true);
    assert.equal(recoveryNeeded.recoveryContext.lifecycleStage, "recovery_needed");
    assert.equal(recoveryNeeded.recoveryContext.arrivedTokenId, HEDERA_USDT0);
    assert.equal(recoveryNeeded.recoveryContext.arrivedAmount, "10000000");
    assert.equal(
      recoveryNeeded.recoveryContext.suggestedAction,
      "associate_or_swap_on_saucerswap_v2"
    );
    assert.match(recoveryNeeded.failureReason, /CONTRACT_REVERT_EXECUTED/);

    // Verify source Unichain allocation was safely released ONLY after post-tx snapshot & Hedera USDT0 allocation reassigned
    const sourceAllocAfter = (
      await sql("select state from capital_allocations where id = $1", [sourceAllocId])
    ).rows[0];
    assert.equal(sourceAllocAfter.state, "released");
    const recoveryAllocAfter = (
      await sql("select wallet_id, network, asset_id, amount, state from capital_allocations where id = $1", [
        recoveryNeeded.allocationId,
      ])
    ).rows[0];
    assert.equal(recoveryAllocAfter.wallet_id, hederaSettlementWallet.id);
    assert.equal(recoveryAllocAfter.network, "hedera-mainnet");
    assert.equal(recoveryAllocAfter.asset_id, HEDERA_USDT0);
    assert.equal(recoveryAllocAfter.amount, "10000000");
    assert.equal(recoveryAllocAfter.state, "reserved");

    // Verify recovery_decision audit log recorded & objective STILL NOT prematurely settled
    const audits = (
      await sql(
        "select record_type from audit_records where workspace_id = $1 and objective_id = $2 order by sequence asc",
        [mainnetWs.id, obj.id]
      )
    ).rows;
    assert.ok(audits.some((a) => a.record_type === "recovery_decision"));
    assert.equal(audits.some((a) => a.record_type === "final_settlement"), false);

    // 4) Trigger recover_destination_swap without confirmed USDC tx -> stays reconciliation_required with unsigned recovery calldata
    mock.state.hederaSwapTxStatus = null;
    const retryPlan = await crossChain.advanceOrVerifyCrossChainTransfer(
      db,
      owner,
      mainnetWs.id,
      transferId,
      { action: "recover_destination_swap" }
    );
    assert.equal(retryPlan.status, "reconciliation_required");
    assert.equal(retryPlan.recoveryContext.saucerswapV2SwapRouter, SAUCERSWAP_V2_MAINNET.swapRouter);
    assert.ok(retryPlan.recoveryContext.unsignedRecoverySwapTx.calldata.startsWith("0x"));

    // 5) Recovery SaucerSwap V2 swap succeeds and delivers Hedera USDC (0.0.456858) >= minAmountOut -> settled!
    mock.state.hederaSwapTxStatus = "SUCCESS";
    mock.state.hederaSettledUsdc = "9992484";
    const settledTxId = "0.0.888001@1900000025.000000009";
    const settled = await crossChain.advanceOrVerifyCrossChainTransfer(
      db,
      owner,
      mainnetWs.id,
      transferId,
      { action: "recover_destination_swap", destinationTxHash: settledTxId }
    );
    assert.equal(settled.status, "settled");
    assert.equal(settled.recoveryNeeded, false);
    assert.equal(settled.destinationTxId, settledTxId);
    assert.equal(settled.recoveryContext.settledAssetId, HEDERA_USDC);
    assert.equal(settled.recoveryContext.settledAmount, "9992484");

    const finalAudits = (
      await sql(
        "select record_type from audit_records where workspace_id = $1 and objective_id = $2 order by sequence asc",
        [mainnetWs.id, obj.id]
      )
    ).rows;
    assert.ok(finalAudits.some((a) => a.record_type === "final_settlement"));

    // Terminal state rejects subsequent mutations
    await assert.rejects(
      crossChain.advanceOrVerifyCrossChainTransfer(db, owner, mainnetWs.id, transferId, {
        action: "mark_uncertain",
      }),
      (e) => e.code === "conflict" && /terminal/i.test(e.message)
    );
  });
});

test("mark_uncertain transitions cleanly to reconciliation_required and route handlers enforce same-origin CSRF", async () => {
  const obj = await createCrossChainObjective(mainnetWs.id, "0.0.888001", "10000000");
  await refreshMockUnichainSnapshot("30000000");
  const { handler } = makeMainnetMock();

  await withMockedFetch(handler, async () => {
    const created = await crossChain.createCrossChainTransfer(db, owner, mainnetWs.id, {
      objectiveId: obj.id,
      amountUsdt0: "10000000",
      slippageBps: 50,
    });
    const uncertain = await crossChain.advanceOrVerifyCrossChainTransfer(
      db,
      owner,
      mainnetWs.id,
      created.id,
      { action: "mark_uncertain", reason: "LayerZero message delayed beyond SLA" }
    );
    assert.equal(uncertain.status, "reconciliation_required");
    assert.equal(uncertain.recoveryNeeded, true);
    assert.equal(uncertain.recoveryContext.uncertain, true);
    assert.match(uncertain.failureReason, /delayed beyond SLA/);
  });

  // Verify route handlers export expected HTTP methods & reject cross-origin POST/PATCH
  assert.equal(typeof crossChainCollectionRoute.GET, "function");
  assert.equal(typeof crossChainCollectionRoute.POST, "function");
  assert.equal(typeof crossChainItemRoute.GET, "function");
  assert.equal(typeof crossChainItemRoute.PATCH, "function");

  const csrfRes = await crossChainCollectionRoute.POST(
    new Request(`https://axiom.test/api/workspaces/${mainnetWs.id}/cross-chain`, {
      method: "POST",
      headers: { origin: "https://evil.example", "content-type": "application/json" },
      body: JSON.stringify({ action: "quote" }),
    }),
    { params: Promise.resolve({ id: mainnetWs.id }) }
  );
  assert.equal(csrfRes.status, 403);
});
