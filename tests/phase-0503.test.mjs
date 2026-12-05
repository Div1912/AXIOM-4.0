import assert from "node:assert/strict";
import test from "node:test";
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  encodeFunctionResult,
  erc20Abi,
  maxUint160,
  maxUint256,
  parseAbi,
} from "viem";
import { testDb } from "./helpers/pglite.mjs";
import { loadSource } from "./helpers/test-env.mjs";

const store = await loadSource("src/lib/server/store.ts");
const uniswap = await loadSource("src/lib/server/uniswap.ts");
const uniswapRoute = await loadSource("src/app/api/workspaces/[id]/uniswap/route.ts");
const prepareRoute = await loadSource("src/app/api/workspaces/[id]/uniswap/prepare/route.ts");
const { UNICHAIN_PROTOCOL_CONTRACTS } = await loadSource("src/lib/networks.ts");
const { DEFAULT_FINANCIAL_POLICY } = await loadSource("src/lib/workspace-storage.ts");

const { db, sql } = await testDb();
await sql(`create schema realtime; create table realtime.sent (payload jsonb, event text, topic text, private boolean);
  create function realtime.send(payload jsonb, event text, topic text, private boolean) returns void language sql
    as $$ insert into realtime.sent values (payload, event, topic, private) $$;
  create schema auth; create function auth.uid() returns uuid language sql stable
    as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;`);

const SEPOLIA = UNICHAIN_PROTOCOL_CONTRACTS["unichain-sepolia"];
const MAINNET = UNICHAIN_PROTOCOL_CONTRACTS["unichain-mainnet"];
const SENDER = "0x1111111111111111111111111111111111111111";
const RECIPIENT = "0x2222222222222222222222222222222222222222";
const POOL_100 = "0x3333333333333333333333333333333333333331";
const POOL_500 = "0x3333333333333333333333333333333333333332";
const POOL_3000 = "0x3333333333333333333333333333333333333333";
const ZERO_ADDR = "0x0000000000000000000000000000000000000000";

const QUOTER_ABI = parseAbi([
  "function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) external returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
  "function quoteExactOutputSingle((address tokenIn, address tokenOut, uint256 amount, uint24 fee, uint160 sqrtPriceLimitX96) params) external returns (uint256 amountIn, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
]);
const FACTORY_ABI = parseAbi(["function getPool(address,address,uint24) view returns (address)"]);
const POOL_ABI = parseAbi([
  "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)",
]);
const PERMIT2_ABI = parseAbi([
  "function allowance(address user, address token, address spender) view returns (uint160 amount, uint48 expiration, uint48 nonce)",
]);
const STATE_VIEW_ABI = parseAbi([
  "function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)",
  "function getLiquidity(bytes32 poolId) view returns (uint128 liquidity)",
]);
const ROUTER_ABI = parseAbi([
  "function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)",
  "function exactOutputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountOut, uint256 amountInMaximum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountIn)",
  "function multicall(uint256 deadline, bytes[] data) payable returns (bytes[] results)",
]);
const EVENTS_ABI = parseAbi([
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)",
]);

const REAL_FETCH = globalThis.fetch;

const mockState = {
  rpcUp: true,
  gasPriceWei: 1_000_000n,
  balance: 100_000_000_000_000_000_000n,
  erc20Permit2Allowance: 0n,
  erc20RouterAllowance: 0n,
  permit2Amount: 0n,
  permit2Expiration: 0,
  permit2Nonce: 7,
  // Fee tier output overrides for exact_input (out) and exact_output (in)
  exactInByFee: { 100: 29_500_000n, 500: 30_200_000n, 3000: 29_100_000n },
  exactOutByFee: { 100: 330_000_000_000_000n, 500: 335_000_000_000_000n, 3000: 340_000_000_000_000n },
  revertFees: new Set(),
  sqrtPriceX96: 4339505179874779489431521n,
  v4Liquidity: 44_801_423_431_630n,
  tradingApiMode: "ok", // "ok" | "error"
  receipt: null,
};

function resetMock() {
  Object.assign(mockState, {
    rpcUp: true,
    gasPriceWei: 1_000_000n,
    balance: 100_000_000_000_000_000_000n,
    erc20Permit2Allowance: 0n,
    erc20RouterAllowance: 0n,
    permit2Amount: 0n,
    permit2Expiration: 0,
    permit2Nonce: 7,
    exactInByFee: { 100: 29_500_000n, 500: 30_200_000n, 3000: 29_100_000n },
    exactOutByFee: { 100: 330_000_000_000_000n, 500: 335_000_000_000_000n, 3000: 340_000_000_000_000n },
    revertFees: new Set(),
    sqrtPriceX96: 4339505179874779489431521n,
    v4Liquidity: 44_801_423_431_630n,
    tradingApiMode: "ok",
    receipt: null,
  });
}

function handleJsonRpc(urlStr, req) {
  if (!mockState.rpcUp) {
    return { jsonrpc: "2.0", id: req.id, error: { code: -32000, message: "RPC down" } };
  }
  const isMainnet = urlStr.includes("mainnet");
  const chainId = isMainnet ? 130 : 1301;
  const contracts = isMainnet ? MAINNET : SEPOLIA;

  if (req.method === "eth_chainId") {
    return { jsonrpc: "2.0", id: req.id, result: `0x${chainId.toString(16)}` };
  }
  if (req.method === "eth_gasPrice") {
    return { jsonrpc: "2.0", id: req.id, result: `0x${mockState.gasPriceWei.toString(16)}` };
  }
  if (req.method === "eth_getCode") {
    return { jsonrpc: "2.0", id: req.id, result: "0x6080604052" };
  }
  if (req.method === "eth_getTransactionReceipt") {
    return { jsonrpc: "2.0", id: req.id, result: mockState.receipt };
  }
  if (req.method === "eth_call") {
    const call = req.params[0];
    const to = call.to.toLowerCase();
    const data = call.data;

    if (to === contracts.quoterV2.toLowerCase()) {
      const dec = decodeFunctionData({ abi: QUOTER_ABI, data });
      const fee = Number(dec.args[0].fee);
      if (mockState.revertFees.has(fee)) {
        return { jsonrpc: "2.0", id: req.id, error: { code: 3, message: "execution reverted: No pool" } };
      }
      if (dec.functionName === "quoteExactInputSingle") {
        const out = mockState.exactInByFee[fee] ?? 0n;
        return {
          jsonrpc: "2.0",
          id: req.id,
          result: encodeFunctionResult({
            abi: QUOTER_ABI,
            functionName: "quoteExactInputSingle",
            result: [out, mockState.sqrtPriceX96, 1, 95_000n + BigInt(fee)],
          }),
        };
      }
      const amtIn = mockState.exactOutByFee[fee] ?? 0n;
      return {
        jsonrpc: "2.0",
        id: req.id,
        result: encodeFunctionResult({
          abi: QUOTER_ABI,
          functionName: "quoteExactOutputSingle",
          result: [amtIn, mockState.sqrtPriceX96, 1, 92_000n + BigInt(fee)],
        }),
      };
    }

    if (to === contracts.v3Factory.toLowerCase()) {
      const dec = decodeFunctionData({ abi: FACTORY_ABI, data });
      const fee = Number(dec.args[2]);
      const pool = mockState.revertFees.has(fee)
        ? ZERO_ADDR
        : fee === 100
          ? POOL_100
          : fee === 500
            ? POOL_500
            : POOL_3000;
      return {
        jsonrpc: "2.0",
        id: req.id,
        result: encodeFunctionResult({ abi: FACTORY_ABI, functionName: "getPool", result: pool }),
      };
    }

    if ([POOL_100, POOL_500, POOL_3000].includes(to)) {
      return {
        jsonrpc: "2.0",
        id: req.id,
        result: encodeFunctionResult({
          abi: POOL_ABI,
          functionName: "slot0",
          result: [mockState.sqrtPriceX96, 200000, 0, 1, 1, 0, true],
        }),
      };
    }

    if (to === contracts.permit2.toLowerCase()) {
      return {
        jsonrpc: "2.0",
        id: req.id,
        result: encodeFunctionResult({
          abi: PERMIT2_ABI,
          functionName: "allowance",
          result: [mockState.permit2Amount, mockState.permit2Expiration, mockState.permit2Nonce],
        }),
      };
    }

    if (contracts.v4StateView && to === contracts.v4StateView.toLowerCase()) {
      const dec = decodeFunctionData({ abi: STATE_VIEW_ABI, data });
      if (dec.functionName === "getSlot0") {
        return {
          jsonrpc: "2.0",
          id: req.id,
          result: encodeFunctionResult({
            abi: STATE_VIEW_ABI,
            functionName: "getSlot0",
            result: [79268425186013097354239206829n, 10, 0, 100],
          }),
        };
      }
      return {
        jsonrpc: "2.0",
        id: req.id,
        result: encodeFunctionResult({
          abi: STATE_VIEW_ABI,
          functionName: "getLiquidity",
          result: mockState.v4Liquidity,
        }),
      };
    }

    if (to === contracts.swapRouter02.toLowerCase()) {
      return { jsonrpc: "2.0", id: req.id, result: "0x" };
    }

    // ERC-20 balanceOf / allowance
    const dec = decodeFunctionData({ abi: erc20Abi, data });
    if (dec.functionName === "balanceOf") {
      return {
        jsonrpc: "2.0",
        id: req.id,
        result: encodeFunctionResult({ abi: erc20Abi, functionName: "balanceOf", result: mockState.balance }),
      };
    }
    if (dec.functionName === "allowance") {
      const spender = dec.args[1].toLowerCase();
      const val =
        spender === contracts.permit2.toLowerCase()
          ? mockState.erc20Permit2Allowance
          : spender === contracts.swapRouter02.toLowerCase()
            ? mockState.erc20RouterAllowance
            : 0n;
      return {
        jsonrpc: "2.0",
        id: req.id,
        result: encodeFunctionResult({ abi: erc20Abi, functionName: "allowance", result: val }),
      };
    }
  }

  return { jsonrpc: "2.0", id: req.id, error: { code: -32601, message: `Unhandled RPC method ${req.method}` } };
}

function installMockFetch() {
  globalThis.fetch = async (input, init) => {
    const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (urlStr.startsWith("https://trade-api.gateway.uniswap.org/")) {
      if (mockState.tradingApiMode === "error") {
        return new Response("upstream error", { status: 503 });
      }
      const reqBody = JSON.parse(String(init?.body ?? "{}"));
      return Response.json({
        routing: "CLASSIC",
        quote: {
          input: { token: reqBody.tokenIn, amount: reqBody.type === "EXACT_INPUT" ? reqBody.amount : "331000000000000" },
          output: { token: reqBody.tokenOut, amount: reqBody.type === "EXACT_INPUT" ? "30500000" : reqBody.amount },
          gasUseEstimate: "110000",
        },
        permitData: {
          domain: { name: "Permit2", chainId: reqBody.tokenInChainId },
          types: { PermitSingle: [] },
          values: { spender: SEPOLIA.swapRouter02 },
        },
      });
    }

    if (!mockState.rpcUp) {
      return new Response("rpc unavailable", { status: 503 });
    }
    const raw = JSON.parse(String(init?.body ?? "{}"));
    const out = Array.isArray(raw) ? raw.map((r) => handleJsonRpc(urlStr, r)) : handleJsonRpc(urlStr, raw);
    return Response.json(out);
  };
}

function makeReceipt({ status = "0x1", from = SENDER, to = SEPOLIA.swapRouter02, tokenIn = SEPOLIA.weth, tokenOut = SEPOLIA.usdc, amountIn = "10000000000000000", amountOut = "30050000", recipient = SENDER, includeSwapLog = true }) {
  const logs = [];
  if (includeSwapLog) {
    logs.push({
      address: POOL_500,
      topics: encodeEventTopics({
        abi: EVENTS_ABI,
        eventName: "Swap",
        args: { sender: to, recipient },
      }),
      data: encodeAbiParameters(
        [
          { type: "int256" },
          { type: "int256" },
          { type: "uint160" },
          { type: "uint128" },
          { type: "int24" },
        ],
        [BigInt(amountIn), -BigInt(amountOut), 4339505179874779489431521n, 1000000n, 200000]
      ),
      blockNumber: "0x100",
      transactionHash: "0x" + "ab".repeat(32),
      transactionIndex: "0x0",
      blockHash: "0x" + "cd".repeat(32),
      logIndex: "0x0",
      removed: false,
    });
  }
  logs.push({
    address: tokenIn,
    topics: encodeEventTopics({
      abi: EVENTS_ABI,
      eventName: "Transfer",
      args: { from, to: POOL_500 },
    }),
    data: encodeAbiParameters([{ type: "uint256" }], [BigInt(amountIn)]),
    blockNumber: "0x100",
    transactionHash: "0x" + "ab".repeat(32),
    transactionIndex: "0x0",
    blockHash: "0x" + "cd".repeat(32),
    logIndex: "0x1",
    removed: false,
  });
  logs.push({
    address: tokenOut,
    topics: encodeEventTopics({
      abi: EVENTS_ABI,
      eventName: "Transfer",
      args: { from: POOL_500, to: recipient },
    }),
    data: encodeAbiParameters([{ type: "uint256" }], [BigInt(amountOut)]),
    blockNumber: "0x100",
    transactionHash: "0x" + "ab".repeat(32),
    transactionIndex: "0x0",
    blockHash: "0x" + "cd".repeat(32),
    logIndex: "0x2",
    removed: false,
  });

  return {
    transactionHash: "0x" + "ab".repeat(32),
    transactionIndex: "0x0",
    blockHash: "0x" + "cd".repeat(32),
    blockNumber: "0x100",
    from,
    to,
    cumulativeGasUsed: "0x186a0",
    gasUsed: "0x186a0",
    effectiveGasPrice: "0xf4240",
    contractAddress: null,
    logs,
    logsBloom: "0x" + "00".repeat(256),
    type: "0x2",
    status,
  };
}

// Workspace & test identity fixtures
const owner = await store.ensureUser(db, "supabase:0503-owner");
const viewer = await store.ensureUser(db, "supabase:0503-viewer");
const intruder = await store.ensureUser(db, "supabase:0503-intruder");

const unichainPolicy = {
  ...DEFAULT_FINANCIAL_POLICY,
  maxPerOperationUsdc: 500,
  maxDailySpendUsdc: 2000,
  maxCapitalExpenditureUsdc: 1000,
  maxSlippageBps: 100,
  allowedExecutionNetworks: ["hedera", "unichain"],
  allowedOperations: ["balance-read", "quote-discovery", "local-swap", "cross-chain-transfer"],
  allowCrossChainFunding: true,
  allowUniswapSourcing: true,
};

const ws = await store.createWorkspace(db, owner, {
  name: "Phase 05.03 Unichain",
  environment: "testnet",
  settlementAccountId: "0.0.8001",
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy: unichainPolicy,
});
await sql("insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'viewer')", [ws.id, viewer]);

const demoWs = await store.createWorkspace(db, owner, {
  name: "Phase 05.03 Demo",
  environment: "demo",
  settlementAccountId: null,
  settlementAsset: "USDC",
  displayCurrency: "USD",
  policy: unichainPolicy,
});

const setPolicy = (changes) => store.createPolicyVersion(db, owner, ws.id, { ...unichainPolicy, ...changes });

test("capabilities reflect live RPC, V4 support, and UNISWAP_API_KEY state", async () => {
  resetMock();
  installMockFetch();
  delete process.env.UNISWAP_API_KEY;
  try {
    const sepCaps = Object.fromEntries((await uniswap.unichainCapabilities("unichain-sepolia")).map((c) => [c.id, c]));
    assert.equal(sepCaps["unichain.rpc"].status, "available");
    assert.equal(sepCaps["uniswap.v3.quote"].status, "available");
    assert.equal(sepCaps["uniswap.v4.state"].status, "unsupported");
    assert.equal(sepCaps["uniswap.trading_api"].status, "unavailable");
    assert.equal(sepCaps["uniswap.swap.prepare"].status, "available");

    process.env.UNISWAP_API_KEY = "test-api-key";
    const mainCaps = Object.fromEntries((await uniswap.unichainCapabilities("unichain-mainnet")).map((c) => [c.id, c]));
    assert.equal(mainCaps["uniswap.v4.state"].status, "available");
    assert.equal(mainCaps["uniswap.trading_api"].status, "configured");

    mockState.rpcUp = false;
    const downCaps = Object.fromEntries((await uniswap.unichainCapabilities("unichain-mainnet")).map((c) => [c.id, c]));
    assert.equal(downCaps["unichain.rpc"].status, "unavailable");
    assert.equal(downCaps["uniswap.v3.quote"].status, "unavailable");
    assert.equal(downCaps["uniswap.v4.state"].status, "unverified");
  } finally {
    delete process.env.UNISWAP_API_KEY;
    globalThis.fetch = REAL_FETCH;
  }
});

test("quoteUnichainSwap validates allowlisted tokens, BigInt amounts, slippage & multi-fee-tier selection", async () => {
  resetMock();
  installMockFetch();
  delete process.env.UNISWAP_API_KEY;
  try {
    // Rejections
    await assert.rejects(
      uniswap.quoteUnichainSwap({
        environment: "unichain-sepolia",
        tokenIn: MAINNET.usdt0, // USDT0 is mainnet-only, not on Sepolia!
        tokenOut: SEPOLIA.usdc,
        amountIn: "1000000",
        slippageBps: 50,
        sender: SENDER,
      }),
      /not in the allowlisted/
    );
    await assert.rejects(
      uniswap.quoteUnichainSwap({
        environment: "unichain-sepolia",
        tokenIn: SEPOLIA.weth,
        tokenOut: SEPOLIA.weth,
        amountIn: "1000",
        slippageBps: 50,
        sender: SENDER,
      }),
      /different allowlisted/
    );
    await assert.rejects(
      uniswap.quoteUnichainSwap({
        environment: "unichain-sepolia",
        tokenIn: SEPOLIA.weth,
        tokenOut: SEPOLIA.usdc,
        amountIn: "1.5",
        slippageBps: 50,
        sender: SENDER,
      }),
      /integer base-unit/
    );
    await assert.rejects(
      uniswap.quoteUnichainSwap({
        environment: "unichain-sepolia",
        tokenIn: SEPOLIA.weth,
        tokenOut: SEPOLIA.usdc,
        amountIn: "100",
        amountOut: "100",
        slippageBps: 50,
        sender: SENDER,
      }),
      /exactly one/
    );
    await assert.rejects(
      uniswap.quoteUnichainSwap({
        environment: "unichain-sepolia",
        tokenIn: SEPOLIA.weth,
        tokenOut: SEPOLIA.usdc,
        amountIn: "100",
        slippageBps: 1001,
        sender: SENDER,
      }),
      /0 and 1000/
    );

    // Exact input picks fee tier 500 (30_200_000 > 29_500_000 > 29_100_000), exact BigInt math
    const bigInput = "123456789012345678901"; // > Number.MAX_SAFE_INTEGER
    const qIn = await uniswap.quoteUnichainSwap({
      environment: "unichain-sepolia",
      tokenIn: SEPOLIA.weth,
      tokenOut: SEPOLIA.usdc,
      amountIn: bigInput,
      slippageBps: 50,
      sender: SENDER,
      recipient: RECIPIENT,
    });
    assert.equal(qIn.feeTier, 500);
    assert.equal(qIn.pool, POOL_500);
    assert.equal(qIn.amountIn, bigInput);
    assert.equal(qIn.maxAmountIn, bigInput);
    assert.equal(qIn.expectedOut, "30200000");
    assert.equal(qIn.minOut, String((30_200_000n * 9950n) / 10_000n));
    assert.equal(qIn.v4PoolChecked, false, "unichain-sepolia has no V4 StateView configured");
    assert.equal(qIn.feeTierQuotes.length, 3);

    // Exact output picks fee tier 100 (330e12 < 335e12 < 340e12), ceilDiv maxAmountIn
    const qOut = await uniswap.quoteUnichainSwap({
      environment: "unichain-mainnet",
      tokenIn: MAINNET.usdc,
      tokenOut: MAINNET.usdt0,
      amountOut: "10000000",
      slippageBps: 50,
      sender: SENDER,
    });
    assert.equal(qOut.feeTier, 100);
    assert.equal(qOut.expectedOut, "10000000");
    assert.equal(qOut.minOut, "10000000");
    assert.equal(qOut.amountIn, "330000000000000");
    assert.equal(qOut.maxAmountIn, String((330_000_000_000_000n * 10_050n + 9_999n) / 10_000n));
    assert.equal(qOut.v4PoolChecked, true, "unichain-mainnet executes V4 StateView getSlot0/getLiquidity");
    assert.equal(qOut.v4PoolStatus.pools.length, 3);

    // Graceful failure if no fee tier has liquidity
    mockState.revertFees = new Set([100, 500, 3000]);
    await assert.rejects(
      uniswap.quoteUnichainSwap({
        environment: "unichain-sepolia",
        tokenIn: SEPOLIA.weth,
        tokenOut: SEPOLIA.usdc,
        amountIn: "10000000000000000",
        slippageBps: 50,
        sender: SENDER,
      }),
      /No executable Uniswap V3 pool/
    );
  } finally {
    globalThis.fetch = REAL_FETCH;
  }
});

test("Trading API integration verifies permitData and falls back transparently to QuoterV2", async () => {
  resetMock();
  installMockFetch();
  try {
    process.env.UNISWAP_API_KEY = "test-key";
    mockState.tradingApiMode = "ok";
    const apiQuote = await uniswap.quoteUnichainSwap({
      environment: "unichain-sepolia",
      tokenIn: SEPOLIA.weth,
      tokenOut: SEPOLIA.usdc,
      amountIn: "10000000000000000",
      slippageBps: 50,
      sender: SENDER,
    });
    assert.equal(apiQuote.protocol, "uniswap-trading-api");
    assert.equal(apiQuote.expectedOut, "30500000");
    assert.equal(apiQuote.tradingApi.used, true);
    assert.equal(apiQuote.tradingApi.routing, "CLASSIC");
    assert.ok(apiQuote.tradingApi.permitData);

    // Fallback when Trading API errors
    mockState.tradingApiMode = "error";
    const fallbackQuote = await uniswap.quoteUnichainSwap({
      environment: "unichain-sepolia",
      tokenIn: SEPOLIA.weth,
      tokenOut: SEPOLIA.usdc,
      amountIn: "10000000000000000",
      slippageBps: 50,
      sender: SENDER,
    });
    assert.equal(fallbackQuote.protocol, "uniswap-v3");
    assert.equal(fallbackQuote.expectedOut, "30200000");
    assert.equal(fallbackQuote.tradingApi.used, false);
    assert.match(fallbackQuote.tradingApi.fallbackReason, /HTTP 503/);
  } finally {
    delete process.env.UNISWAP_API_KEY;
    globalThis.fetch = REAL_FETCH;
  }
});

test("inspectUnichainTokenAccess and prepareUniswapSwap enforce bounded approvals (never MaxUint256) and valid SwapRouter02 calldata", async () => {
  resetMock();
  installMockFetch();
  delete process.env.UNISWAP_API_KEY;
  try {
    mockState.balance = 50_000_000_000_000_000n;
    mockState.erc20Permit2Allowance = 100n;
    mockState.erc20RouterAllowance = 500n;
    mockState.permit2Amount = 200n;
    mockState.permit2Expiration = Math.floor(Date.now() / 1000) + 3600;

    const access = await uniswap.inspectUnichainTokenAccess("unichain-sepolia", SENDER, SEPOLIA.weth);
    assert.equal(access.balance, "50000000000000000");
    assert.equal(access.erc20Permit2Allowance, "100");
    assert.equal(access.erc20RouterAllowance, "500");
    assert.equal(access.permit2Allowance.amount, "200");
    assert.equal(access.permit2Allowance.nonce, 7);

    // Bounded ERC-20 approval required (never MaxUint256)
    const prepErc20 = await uniswap.prepareUniswapSwap(db, owner, ws.id, {
      environment: "unichain-sepolia",
      tokenIn: SEPOLIA.weth,
      tokenOut: SEPOLIA.usdc,
      amountIn: "10000000000000000",
      slippageBps: 50,
      sender: SENDER,
      recipient: RECIPIENT,
    });
    assert.equal(prepErc20.approvalRequired, true);
    assert.ok(prepErc20.boundedApprovalTx);
    assert.equal(prepErc20.boundedApprovalTx.to, SEPOLIA.weth);
    const decodedApprove = decodeFunctionData({ abi: erc20Abi, data: prepErc20.boundedApprovalTx.data });
    assert.equal(decodedApprove.functionName, "approve");
    assert.equal(decodedApprove.args[0].toLowerCase(), SEPOLIA.swapRouter02.toLowerCase());
    assert.equal(decodedApprove.args[1], 10_000_000_000_000_000n);
    assert.notEqual(decodedApprove.args[1], maxUint256);

    // SwapRouter02 multicall(deadline, [exactInputSingle]) decoding
    assert.equal(prepErc20.swapTx.to, SEPOLIA.swapRouter02);
    assert.equal(prepErc20.swapTx.chainId, 1301);
    const decodedMulti = decodeFunctionData({ abi: ROUTER_ABI, data: prepErc20.swapTx.data });
    assert.equal(decodedMulti.functionName, "multicall");
    assert.ok(decodedMulti.args[0] > BigInt(Math.floor(Date.now() / 1000)));
    const inner = decodeFunctionData({ abi: ROUTER_ABI, data: decodedMulti.args[1][0] });
    assert.equal(inner.functionName, "exactInputSingle");
    assert.equal(inner.args[0].fee, 500);
    assert.equal(inner.args[0].recipient.toLowerCase(), RECIPIENT.toLowerCase());
    assert.equal(inner.args[0].amountOutMinimum, BigInt(prepErc20.quote.minOut));

    // Permit2 bounded mode with exact_output (verifies exactOutputSingle inside multicall)
    const prepPermit2 = await uniswap.prepareUniswapSwap(db, owner, ws.id, {
      environment: "unichain-sepolia",
      tokenIn: SEPOLIA.weth,
      tokenOut: SEPOLIA.usdc,
      amountOut: "10000000",
      slippageBps: 50,
      sender: SENDER,
      approvalMode: "permit2",
    });
    assert.equal(prepPermit2.approvalRequired, true);
    assert.ok(prepPermit2.boundedApprovalTx);
    assert.equal(prepPermit2.boundedApprovalTx.spender, SEPOLIA.permit2);
    assert.equal(prepPermit2.boundedApprovalTx.amount, prepPermit2.quote.maxAmountIn);
    assert.ok(prepPermit2.permit2TypedData);
    assert.equal(prepPermit2.permit2TypedData.message.details.amount, prepPermit2.quote.maxAmountIn);
    assert.ok(BigInt(prepPermit2.permit2TypedData.message.details.amount) < maxUint160);
    const decodedOutMulti = decodeFunctionData({ abi: ROUTER_ABI, data: prepPermit2.swapTx.data });
    const innerOut = decodeFunctionData({ abi: ROUTER_ABI, data: decodedOutMulti.args[1][0] });
    assert.equal(innerOut.functionName, "exactOutputSingle");
    assert.equal(innerOut.args[0].amountOut, 10_000_000n);
    assert.equal(innerOut.args[0].amountInMaximum, BigInt(prepPermit2.quote.maxAmountIn));

    // No approval needed when router allowance already covers maxAmountIn
    mockState.erc20RouterAllowance = 20_000_000_000_000_000n;
    const prepCovered = await uniswap.prepareUniswapSwap(db, owner, ws.id, {
      environment: "unichain-sepolia",
      tokenIn: SEPOLIA.weth,
      tokenOut: SEPOLIA.usdc,
      amountIn: "10000000000000000",
      slippageBps: 50,
      sender: SENDER,
    });
    assert.equal(prepCovered.approvalRequired, false);
    assert.equal(prepCovered.boundedApprovalTx, undefined);

    // Audit record persisted without fake txHash
    const audit = (
      await sql("select record_type, payload from audit_records where id = $1", [prepErc20.auditRecordId])
    ).rows[0];
    assert.equal(audit.record_type, "financial_authorization");
    assert.equal(audit.payload.preparedId, prepErc20.preparedId);
    assert.equal(audit.payload.txHash, undefined);
  } finally {
    globalThis.fetch = REAL_FETCH;
  }
});

test("prepareUniswapSwap enforces RBAC, emergency pause, max slippage, allowed_operations & USDC limits", async () => {
  resetMock();
  installMockFetch();
  delete process.env.UNISWAP_API_KEY;
  try {
    // RBAC
    await assert.rejects(
      uniswap.prepareUniswapSwap(db, viewer, ws.id, {
        environment: "unichain-sepolia",
        tokenIn: SEPOLIA.weth,
        tokenOut: SEPOLIA.usdc,
        amountIn: "10000000000000000",
        slippageBps: 50,
        sender: SENDER,
      }),
      (e) => e.code === "forbidden"
    );
    await assert.rejects(
      uniswap.prepareUniswapSwap(db, intruder, ws.id, {
        environment: "unichain-sepolia",
        tokenIn: SEPOLIA.weth,
        tokenOut: SEPOLIA.usdc,
        amountIn: "10000000000000000",
        slippageBps: 50,
        sender: SENDER,
      }),
      (e) => e.code === "forbidden"
    );

    // Demo workspace blocked
    await assert.rejects(
      uniswap.prepareUniswapSwap(db, owner, demoWs.id, {
        environment: "unichain-sepolia",
        tokenIn: SEPOLIA.weth,
        tokenOut: SEPOLIA.usdc,
        amountIn: "10000000000000000",
        slippageBps: 50,
        sender: SENDER,
      }),
      /Demo workspaces/
    );

    // Slippage exceeding policy maxSlippageBps (100)
    await assert.rejects(
      uniswap.prepareUniswapSwap(db, owner, ws.id, {
        environment: "unichain-sepolia",
        tokenIn: SEPOLIA.weth,
        tokenOut: SEPOLIA.usdc,
        amountIn: "10000000000000000",
        slippageBps: 200,
        sender: SENDER,
      }),
      /exceeds policy limit/
    );

    // Emergency pause
    await setPolicy({ executionPaused: true });
    await assert.rejects(
      uniswap.prepareUniswapSwap(db, owner, ws.id, {
        environment: "unichain-sepolia",
        tokenIn: SEPOLIA.weth,
        tokenOut: SEPOLIA.usdc,
        amountIn: "10000000000000000",
        slippageBps: 50,
        sender: SENDER,
      }),
      /emergency controls/
    );

    // Disallowed operation
    await setPolicy({ executionPaused: false, allowedOperations: ["balance-read", "quote-discovery"] });
    await assert.rejects(
      uniswap.prepareUniswapSwap(db, owner, ws.id, {
        environment: "unichain-sepolia",
        tokenIn: SEPOLIA.weth,
        tokenOut: SEPOLIA.usdc,
        amountIn: "10000000000000000",
        slippageBps: 50,
        sender: SENDER,
      }),
      /allowed_operations/
    );

    // Per-operation USDC limit (mock returns 30.2 USDC, policy capped at 10 USDC)
    await setPolicy({ maxPerOperationUsdc: 10, maxExecutionCostUsdc: 5 });
    await assert.rejects(
      uniswap.prepareUniswapSwap(db, owner, ws.id, {
        environment: "unichain-sepolia",
        tokenIn: SEPOLIA.weth,
        tokenOut: SEPOLIA.usdc,
        amountIn: "10000000000000000",
        slippageBps: 50,
        sender: SENDER,
      }),
      /per-operation USDC limit/
    );

    // Restore policy
    await setPolicy({});
  } finally {
    globalThis.fetch = REAL_FETCH;
  }
});

test("verifyUniswapReceipt classifies pending, reverted, mismatch, and settled honestly with capital allocation & observation updates", async () => {
  resetMock();
  installMockFetch();
  delete process.env.UNISWAP_API_KEY;
  try {
    // Link an objective + funding wallet + fresh snapshot for USDC -> WETH swap so capital_allocations is exercised
    const obj = await store.createObjective(db, owner, ws.id, {
      name: "Unichain USDC swap objective",
      destinationAccountId: "0.0.8001",
      asset: "USDC",
      targetAmount: "10000000",
      deadline: new Date(Date.now() + 3_600_000).toISOString(),
      constraints: {
        maxExecutionCostUsdc: 5,
        maxIntelligenceBudgetUsdc: 0.5,
        maxCapitalExpenditureUsdc: 500,
        maxSlippageBps: 100,
        minTreasuryReserveUsdc: 0,
        allowCrossChainFunding: true,
        requireHumanApproval: true,
        allowedFundingSources: ["unichain"],
        allowedFundingNetworks: ["unichain"],
        allowedFundingAssets: ["USDC"],
        executionRestrictions: "",
      },
    });
    const fundingWallet = (
      await sql(
        `insert into wallets (workspace_id, environment, network, address, role, ownership_verified_at)
         values ($1, 'testnet', 'unichain-sepolia', $2, 'funding', now()) returning id`,
        [ws.id, SENDER.toLowerCase()]
      )
    ).rows[0];
    await sql(
      `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, valuation_usd, source, observed_at)
       values ($1, $2, 'unichain-sepolia', $3, '50000000', '50.000000', 'rpc', now())`,
      [ws.id, fundingWallet.id, SEPOLIA.usdc]
    );

    const prep = await uniswap.prepareUniswapSwap(db, owner, ws.id, {
      environment: "unichain-sepolia",
      tokenIn: SEPOLIA.usdc,
      tokenOut: SEPOLIA.weth,
      amountIn: "10000000",
      slippageBps: 50,
      sender: SENDER,
      recipient: RECIPIENT,
      objectiveId: obj.id,
      walletId: fundingWallet.id,
    });
    assert.ok(prep.allocationId, "reserved USDC in capital_allocations");

    const txHash = "0x" + "12".repeat(32);

    // Invalid txHash rejected
    await assert.rejects(
      uniswap.verifyUniswapReceipt(db, owner, ws.id, { txHash: "0x1234", environment: "unichain-sepolia" }),
      /32-byte 0x-prefixed/
    );

    // 1. Pending (null receipt)
    mockState.receipt = null;
    const pendingRes = await uniswap.verifyUniswapReceipt(db, owner, ws.id, {
      preparedId: prep.preparedId,
      txHash,
      environment: "unichain-sepolia",
    });
    assert.equal(pendingRes.status, "pending");
    assert.equal(pendingRes.verified, false);

    // 2. Reverted (releases reserved allocation)
    mockState.receipt = makeReceipt({
      status: "0x0",
      tokenIn: SEPOLIA.usdc,
      tokenOut: SEPOLIA.weth,
      amountIn: "10000000",
      amountOut: "0",
      recipient: RECIPIENT,
    });
    const revertedRes = await uniswap.verifyUniswapReceipt(db, owner, ws.id, {
      preparedId: prep.preparedId,
      txHash,
      environment: "unichain-sepolia",
    });
    assert.equal(revertedRes.status, "reverted");
    assert.equal(revertedRes.verified, false);
    const releasedRow = (await sql("select state from capital_allocations where id = $1", [prep.allocationId])).rows[0];
    assert.equal(releasedRow.state, "released");

    // 3. Mismatch (wrong recipient or insufficient output < minOut)
    mockState.receipt = makeReceipt({
      status: "0x1",
      tokenIn: SEPOLIA.usdc,
      tokenOut: SEPOLIA.weth,
      amountIn: "10000000",
      amountOut: "1000", // way below minOut (30_049_000)
      recipient: RECIPIENT,
    });
    const mismatchRes = await uniswap.verifyUniswapReceipt(db, owner, ws.id, {
      preparedId: prep.preparedId,
      txHash,
      environment: "unichain-sepolia",
    });
    assert.equal(mismatchRes.status, "mismatch");
    assert.equal(mismatchRes.verified, false);
    assert.ok(mismatchRes.checks.some((c) => c.check === "output_amount" && !c.passed));

    // 4. Settled (verified logs, recipient, router, amounts >= minOut)
    mockState.receipt = makeReceipt({
      status: "0x1",
      tokenIn: SEPOLIA.usdc,
      tokenOut: SEPOLIA.weth,
      amountIn: "10000000",
      amountOut: prep.quote.minOut,
      recipient: RECIPIENT,
    });
    const settledRes = await uniswap.verifyUniswapReceipt(db, owner, ws.id, {
      preparedId: prep.preparedId,
      txHash,
      environment: "unichain-sepolia",
    });
    assert.equal(settledRes.status, "settled");
    assert.equal(settledRes.verified, true);
    assert.equal(settledRes.receivedAmount, prep.quote.minOut);
    assert.equal(settledRes.spentAmount, "10000000");

    const obs = (
      await sql(
        "select kind, source, verification, detail from financial_observations where workspace_id = $1 and detail->>'txHash' = $2",
        [ws.id, txHash]
      )
    ).rows;
    assert.ok(obs.some((o) => o.verification === "verified" && o.source === "rpc"));

    // 5. Standalone verifyUniswapReceipt without preparedId detects expectedRecipient mismatch
    const mismatchRecipient = await uniswap.verifyUniswapReceipt(db, owner, ws.id, {
      txHash,
      environment: "unichain-sepolia",
      expectedRecipient: "0x9999999999999999999999999999999999999999",
    });
    assert.equal(mismatchRecipient.status, "mismatch");
    assert.equal(mismatchRecipient.verified, false);
  } finally {
    globalThis.fetch = REAL_FETCH;
  }
});

test("API route handlers export GET/POST and reject cross-origin mutations", async () => {
  assert.equal(typeof uniswapRoute.GET, "function");
  assert.equal(typeof uniswapRoute.POST, "function");
  assert.equal(typeof prepareRoute.POST, "function");

  const csrfReq = new Request(`https://app.axiom.test/api/workspaces/${ws.id}/uniswap/prepare`, {
    method: "POST",
    headers: {
      origin: "https://evil.example",
      "content-type": "application/json",
    },
    body: JSON.stringify({}),
  });
  const res = await prepareRoute.POST(csrfReq, { params: Promise.resolve({ id: ws.id }) });
  assert.equal(res.status, 403);
});

test("live public Unichain Sepolia RPC check (capabilities + QuoterV2 real quote)", async (t) => {
  globalThis.fetch = REAL_FETCH;
  delete process.env.UNISWAP_API_KEY;
  try {
    const caps = await uniswap.unichainCapabilities("unichain-sepolia");
    const rpcCap = caps.find((c) => c.id === "unichain.rpc");
    if (!rpcCap || rpcCap.status !== "available") {
      t.skip("Public Unichain Sepolia RPC unreachable in current network environment.");
      return;
    }

    const q = await uniswap.quoteUnichainSwap({
      environment: "unichain-sepolia",
      tokenIn: SEPOLIA.weth,
      tokenOut: SEPOLIA.usdc,
      amountIn: "10000000000000000", // 0.01 WETH
      slippageBps: 50,
      sender: SENDER,
    });

    assert.equal(q.chainId, 1301);
    assert.equal(q.network, "unichain-sepolia");
    assert.equal(q.protocol, "uniswap-v3");
    assert.ok([100, 500, 3000].includes(q.feeTier));
    assert.ok(BigInt(q.expectedOut) > 0n, `Expected positive USDC output, got ${q.expectedOut}`);
    assert.ok(BigInt(q.minOut) > 0n && BigInt(q.minOut) < BigInt(q.expectedOut));
    assert.ok(BigInt(q.gasPriceWei) > 0n);
    assert.equal(q.v4PoolChecked, false);
    assert.ok(q.calldata && q.calldata.startsWith("0x5ae401dc"), "SwapRouter02 multicall(deadline, ...)");
    t.diagnostic(
      `Live Unichain Sepolia quote verified: pool=${q.pool}, feeTier=${q.feeTier}, expectedOut=${q.expectedOut}, minOut=${q.minOut}, gasPriceWei=${q.gasPriceWei}`
    );
  } catch (err) {
    if (err?.code === "unavailable") {
      t.skip(`Public Unichain Sepolia RPC unavailable: ${err.message}`);
      return;
    }
    throw err;
  }
});
