import "server-only";
import { randomUUID } from "node:crypto";
import {
  createPublicClient,
  decodeEventLog,
  decodeFunctionResult,
  encodeFunctionData,
  encodePacked,
  erc20Abi,
  http,
  isAddress,
  padHex,
  parseAbi,
} from "viem";
import {
  HEDERA_NETWORKS,
  SAUCERSWAP_V2_MAINNET,
  UNICHAIN_NETWORKS,
  UNICHAIN_PROTOCOL_CONTRACTS,
  USDT0_CONTRACTS,
  isValidHederaAccountId,
} from "@/lib/networks";
import { objectiveRevision } from "@/lib/server/agent";
import { readServerConfig } from "@/lib/server/config";
import {
  parseExactBaseUnits,
  type CrossChainServiceContract,
  type UniswapServiceContract,
} from "@/lib/server/contracts";
import {
  ALL_MEMBERS,
  StoreError,
  WRITERS,
  requireRole,
  requireUuid,
  toRecord,
  transaction,
  type Database,
  type Tx,
} from "@/lib/server/db";
import {
  contractCall,
  evmAddress,
  hashscan,
  inspectTokenAccess,
  mirror,
  mirrorTransactionId,
  type Capability,
} from "@/lib/server/hedera";
import { appendAuditInTx, reserveInTx } from "@/lib/server/store";
import type {
  BaseUnits,
  CrossChainRouteLeg,
  CrossChainRouteQuote,
  CrossChainTransferRecord,
  CrossChainTransferStatus,
  FinancialEnvironment,
  FinancialPolicyRecord,
  NetworkId,
  ObjectiveRecord,
  WalletRecord,
} from "@/types/finance";

type Row = Record<string, unknown>;

const ZERO = BigInt(0);
const BPS = BigInt(10_000);
const ONE_MILLION = BigInt(1_000_000);
const Q96 = BigInt(2) ** BigInt(96);
const QUOTE_TTL_MS = 60_000;
const ESTIMATED_DELIVERY_SECONDS = 180;
const SAUCERSWAP_V2_POOL_FEE = 500;
const UNISWAP_V3_STABLE_POOL_FEE = 100;
const ZERO_ADDRESS = `0x${"0".repeat(40)}` as `0x${string}`;
const TX_HASH_RE = /^0x[0-9a-fA-F]{64}$/;
const LIVE_OBJECTIVE_STATUSES = [
  "created",
  "investigating",
  "planning",
  "verifying",
  "awaiting_authorization",
  "executing",
  "recovering",
];

const TESTNET_UNSUPPORTED_REASON =
  "USDT0 LayerZero OFT has no official Unichain Sepolia / Hedera Testnet deployment; official USDT0 OFT + SaucerSwap V2 pool operate on mainnet only.";
const DEMO_UNAVAILABLE_REASON =
  "Demo environment is simulated and unavailable for live cross-chain USDT0 transfers.";

const UNICHAIN_V3_ABI = parseAbi([
  "function getPool(address tokenA, address tokenB, uint24 fee) view returns (address)",
  "function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) view returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
  "function quoteExactOutputSingle((address tokenIn, address tokenOut, uint256 amount, uint24 fee, uint160 sqrtPriceLimitX96) params) view returns (uint256 amountIn, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
]);

const UNICHAIN_SWAP_ROUTER02_ABI = parseAbi([
  "function exactOutputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountOut, uint256 amountInMaximum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountIn)",
  "function multicall(uint256 deadline, bytes[] data) payable returns (bytes[] results)",
]);

const USDT0_OFT_ABI = parseAbi([
  "function peers(uint32 eid) view returns (bytes32)",
  "function token() view returns (address)",
  "function sharedDecimals() view returns (uint8)",
  "function quoteOFT((uint32 dstEid, bytes32 to, uint256 amountLD, uint256 minAmountLD, bytes extraOptions, bytes composeMsg, bytes oftCmd) _sendParam) view returns ((uint256 minAmountLD, uint256 maxAmountLD) oftLimit, (int256 feeAmountLD, string description)[] oftFeeDetails, (uint256 amountSentLD, uint256 amountReceivedLD) oftReceipt)",
  "function quoteSend((uint32 dstEid, bytes32 to, uint256 amountLD, uint256 minAmountLD, bytes extraOptions, bytes composeMsg, bytes oftCmd) _sendParam, bool _payInLzToken) view returns ((uint256 nativeFee, uint256 lzTokenFee) msgFee)",
  "function send((uint32 dstEid, bytes32 to, uint256 amountLD, uint256 minAmountLD, bytes extraOptions, bytes composeMsg, bytes oftCmd) _sendParam, (uint256 nativeFee, uint256 lzTokenFee) _fee, address _refundAddress) payable returns ((bytes32 guid, uint64 nonce, (uint256 nativeFee, uint256 lzTokenFee) fee) msgReceipt, (uint256 amountSentLD, uint256 amountReceivedLD) oftReceipt)",
  "event OFTSent(bytes32 indexed guid, uint32 dstEid, address indexed fromAddress, uint256 amountSentLD, uint256 amountReceivedLD)",
]);

const SAUCERSWAP_V2_FACTORY_ABI = parseAbi([
  "function getPool(address tokenA, address tokenB, uint24 fee) view returns (address)",
]);

const SAUCERSWAP_V2_POOL_ABI = parseAbi([
  "function token0() view returns (address)",
  "function token1() view returns (address)",
  "function fee() view returns (uint24)",
  "function tickSpacing() view returns (int24)",
  "function liquidity() view returns (uint128)",
  "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)",
]);

const SAUCERSWAP_V2_QUOTER_ABI = parseAbi([
  "function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
  "function quoteExactInput(bytes path, uint256 amountIn) returns (uint256 amountOut, uint160[] sqrtPriceX96AfterList, uint32[] initializedTicksCrossedList, uint256 gasEstimate)",
]);

const SAUCERSWAP_V2_ROUTER_ABI = parseAbi([
  "function exactInput((bytes path, address recipient, uint256 deadline, uint256 amountIn, uint256 amountOutMinimum) params) payable returns (uint256 amountOut)",
]);

export interface CrossChainOptions {
  uniswap?: UniswapServiceContract;
  unichainRpcUrl?: string;
  hederaJsonRpcUrl?: string;
}

export interface PolicyCheck {
  check: string;
  passed: boolean;
  detail: string;
}

export interface EncodedCallMetadata {
  network: NetworkId;
  to: string;
  functionName: string;
  calldata: `0x${string}`;
  valueWei: BaseUnits;
  description: string;
}

export interface CrossChainQuoteDetails extends CrossChainRouteQuote {
  environment: FinancialEnvironment;
  status: "supported" | "unsupported" | "unavailable";
  objectiveId: string;
  recipientHederaAccount: string;
  recipientEvmBytes32: `0x${string}` | null;
  senderEvmAddress: string | null;
  sourceWalletId: string | null;
  peersVerified: boolean;
  hederaPeerBytes32: string | null;
  lzTokenFeeWei: BaseUnits;
  sourceSwap: {
    protocol: "uniswap-v3" | "uniswap-v4" | "uniswap-trading-api";
    router: string;
    pool: string | null;
    feeTier: number;
    tokenIn: string;
    tokenOut: string;
    amountIn: BaseUnits;
    maxAmountIn: BaseUnits;
    expectedOut: BaseUnits;
    approveTx: EncodedCallMetadata;
    swapTx: EncodedCallMetadata;
  } | null;
  oftBridge: {
    oftAddress: `0x${string}`;
    tokenAddress: `0x${string}`;
    sourceEid: number;
    destinationEid: number;
    amountLD: BaseUnits;
    minAmountLD: BaseUnits;
    nativeFeeWei: BaseUnits;
    lzTokenFeeWei: BaseUnits;
    approveTx: EncodedCallMetadata;
    sendTx: EncodedCallMetadata;
  } | null;
  destinationSwap: {
    protocol: "saucerswap-v2";
    router: string;
    quoter: string;
    pool: string | null;
    feeTier: number;
    tokenInId: string;
    tokenOutId: string;
    amountIn: BaseUnits;
    expectedOut: BaseUnits;
    minOut: BaseUnits;
    quoteSource: "quoter_v2" | "pool_slot0_fallback";
    approveSpenderContract: string;
    swapTx: EncodedCallMetadata | null;
  } | null;
  policyChecks: PolicyCheck[];
}

export interface CrossChainTransferView extends CrossChainTransferRecord {
  failureReason: string | null;
  recoveryNeeded: boolean;
  bridgeGuid: string | null;
  destinationTxHash: string | null;
}

export interface CreateCrossChainTransferInput {
  objectiveId: string;
  amountUsdt0?: string;
  slippageBps?: number;
  recipientHederaAccount?: string;
  sourceWalletId?: string;
  sourceToken?: "USDC" | "USDT0";
  sourceTxHash?: string;
  executionId?: string;
  operationId?: string;
}

export interface AdvanceCrossChainTransferInput {
  sourceTxHash?: string;
  bridgeGuid?: string;
  destinationTxHash?: string;
  action?: "submit_source" | "verify_bridge" | "recover_destination_swap" | "mark_uncertain" | "cancel";
  reason?: string;
  arrivedAmount?: string;
  destinationSwapFailed?: boolean;
  destinationSwapError?: string;
}

const ceilDiv = (a: bigint, b: bigint) => (a + b - BigInt(1)) / b;

function resolveMainnetRpcUrls(options?: CrossChainOptions) {
  const cfg = readServerConfig();
  return {
    unichainRpcUrl:
      options?.unichainRpcUrl ??
      (cfg.unichain.network === "unichain-mainnet"
        ? cfg.unichain.rpcUrl
        : UNICHAIN_NETWORKS["unichain-mainnet"].rpcOrMirrorUrl),
    hederaJsonRpcUrl:
      options?.hederaJsonRpcUrl ??
      (cfg.hedera.network === "mainnet" ? cfg.hedera.jsonRpcUrl : "https://mainnet.hashio.io/api"),
  };
}

function unichainPublicClient(rpcUrl: string) {
  return createPublicClient({ transport: http(rpcUrl, { timeout: 6_000, retryCount: 0 }) });
}

function hederaMainnetRpcClient(rpcUrl: string) {
  return createPublicClient({ transport: http(rpcUrl, { timeout: 6_000, retryCount: 0 }) });
}

function expectedHederaPeerBytes32(): `0x${string}` {
  return padHex(USDT0_CONTRACTS.mainnet.hedera.oft, { size: 32 }).toLowerCase() as `0x${string}`;
}

function toCrossChainTransferView(row: Row): CrossChainTransferView {
  const rec = toRecord<CrossChainTransferRecord>(row);
  const recovery = (rec.recoveryContext ?? {}) as Record<string, unknown>;
  const failureReason = typeof recovery.failureReason === "string" ? recovery.failureReason : null;
  return {
    ...rec,
    failureReason,
    recoveryNeeded: rec.status === "reconciliation_required",
    bridgeGuid: rec.lzGuid,
    destinationTxHash: rec.destinationTxId,
  };
}

function assertMainnetTokenAvailabilityError(err: unknown, fallback: string): string {
  if (err instanceof StoreError) return err.message;
  if (err instanceof Error) return err.message.slice(0, 180);
  return fallback;
}

interface SaucerSwapV2QuoteOutcome {
  available: boolean;
  pool: string | null;
  amountOut: bigint;
  gasEstimate: bigint;
  quoteSource: "quoter_v2" | "pool_slot0_fallback";
  detail: string;
}

/**
 * Quotes SaucerSwap V2 USDT0 -> USDC (fee 500) on Hedera Mainnet.
 * Queries QuoterV2 (0.0.3949424) via Mirror Node / JSON-RPC first, and falls back strictly to
 * live on-chain Factory.getPool + Pool.slot0/liquidity single-tick BigInt math if public RPCs throttle QuoterV2.
 */
async function quoteSaucerSwapV2Usdt0ToUsdc(
  amountUsdt0: bigint,
  hederaJsonRpcUrl: string
): Promise<SaucerSwapV2QuoteOutcome> {
  const usdt0Evm = USDT0_CONTRACTS.mainnet.hedera.tokenEvm.toLowerCase() as `0x${string}`;
  const usdcEvm = evmAddress(HEDERA_NETWORKS.mainnet.usdcAsset.identifier) as `0x${string}`;
  const factoryEvm = evmAddress(SAUCERSWAP_V2_MAINNET.factory) as `0x${string}`;
  const quoterEvm = evmAddress(SAUCERSWAP_V2_MAINNET.quoterV2) as `0x${string}`;
  const rpcClient = hederaMainnetRpcClient(hederaJsonRpcUrl);

  let pool: `0x${string}` | null = null;
  try {
    const rawPool = await rpcClient.readContract({
      address: factoryEvm,
      abi: SAUCERSWAP_V2_FACTORY_ABI,
      functionName: "getPool",
      args: [usdt0Evm, usdcEvm, SAUCERSWAP_V2_POOL_FEE],
    });
    if (rawPool && rawPool.toLowerCase() !== ZERO_ADDRESS) {
      pool = rawPool.toLowerCase() as `0x${string}`;
    }
  } catch {
    try {
      const data = encodeFunctionData({
        abi: SAUCERSWAP_V2_FACTORY_ABI,
        functionName: "getPool",
        args: [usdt0Evm, usdcEvm, SAUCERSWAP_V2_POOL_FEE],
      });
      const res = await contractCall("mainnet", { to: factoryEvm, data });
      const decoded = decodeFunctionResult({
        abi: SAUCERSWAP_V2_FACTORY_ABI,
        functionName: "getPool",
        data: res,
      }) as `0x${string}`;
      if (decoded && decoded.toLowerCase() !== ZERO_ADDRESS) {
        pool = decoded.toLowerCase() as `0x${string}`;
      }
    } catch (err) {
      return {
        available: false,
        pool: null,
        amountOut: ZERO,
        gasEstimate: ZERO,
        quoteSource: "quoter_v2",
        detail: `SaucerSwap V2 Factory unavailable: ${assertMainnetTokenAvailabilityError(err, "RPC error")}`,
      };
    }
  }

  if (!pool) {
    return {
      available: false,
      pool: null,
      amountOut: ZERO,
      gasEstimate: ZERO,
      quoteSource: "quoter_v2",
      detail: `No SaucerSwap V2 USDT0/USDC pool exists at fee ${SAUCERSWAP_V2_POOL_FEE}.`,
    };
  }

  // 1) Try QuoterV2 via Mirror Node /api/v1/contracts/call (official SaucerSwap V2 quoting endpoint)
  const quoteCalldata = encodeFunctionData({
    abi: SAUCERSWAP_V2_QUOTER_ABI,
    functionName: "quoteExactInputSingle",
    args: [
      {
        tokenIn: usdt0Evm,
        tokenOut: usdcEvm,
        amountIn: amountUsdt0,
        fee: SAUCERSWAP_V2_POOL_FEE,
        sqrtPriceLimitX96: ZERO,
      },
    ],
  });

  try {
    const raw = await contractCall("mainnet", { to: quoterEvm, data: quoteCalldata });
    const [amountOut, , , gasEstimate] = decodeFunctionResult({
      abi: SAUCERSWAP_V2_QUOTER_ABI,
      functionName: "quoteExactInputSingle",
      data: raw,
    }) as [bigint, bigint, number, bigint];
    return {
      available: amountOut > ZERO,
      pool,
      amountOut,
      gasEstimate,
      quoteSource: "quoter_v2",
      detail: `SaucerSwap V2 QuoterV2 (${SAUCERSWAP_V2_MAINNET.quoterV2}) quoteExactInputSingle via Hedera Mirror Node (pool ${pool}, fee ${SAUCERSWAP_V2_POOL_FEE}).`,
    };
  } catch {
    // Try configured Hedera JSON-RPC (succeeds on non-blacklisted RPCs or mocked test providers)
    try {
      const [amountOut, , , gasEstimate] = (await rpcClient.readContract({
        address: quoterEvm,
        abi: SAUCERSWAP_V2_QUOTER_ABI,
        functionName: "quoteExactInputSingle",
        args: [
          {
            tokenIn: usdt0Evm,
            tokenOut: usdcEvm,
            amountIn: amountUsdt0,
            fee: SAUCERSWAP_V2_POOL_FEE,
            sqrtPriceLimitX96: ZERO,
          },
        ],
      })) as [bigint, bigint, number, bigint];
      return {
        available: amountOut > ZERO,
        pool,
        amountOut,
        gasEstimate,
        quoteSource: "quoter_v2",
        detail: `SaucerSwap V2 QuoterV2 (${SAUCERSWAP_V2_MAINNET.quoterV2}) quoteExactInputSingle via Hedera JSON-RPC (pool ${pool}, fee ${SAUCERSWAP_V2_POOL_FEE}).`,
      };
    } catch {
      // Fallback: live pool slot0() + liquidity() BigInt single-tick math if QuoterV2 is throttled/blacklisted
    }
  }

  try {
    const [token0, fee, tickSpacing, liquidity, slot0] = await Promise.all([
      rpcClient.readContract({ address: pool, abi: SAUCERSWAP_V2_POOL_ABI, functionName: "token0" }),
      rpcClient.readContract({ address: pool, abi: SAUCERSWAP_V2_POOL_ABI, functionName: "fee" }),
      rpcClient.readContract({ address: pool, abi: SAUCERSWAP_V2_POOL_ABI, functionName: "tickSpacing" }),
      rpcClient.readContract({ address: pool, abi: SAUCERSWAP_V2_POOL_ABI, functionName: "liquidity" }),
      rpcClient.readContract({ address: pool, abi: SAUCERSWAP_V2_POOL_ABI, functionName: "slot0" }),
    ]);

    const sqrtP = slot0[0];
    const tick = Number(slot0[1]);
    const unlocked = Boolean(slot0[6]);
    const spacing = Number(tickSpacing);
    if (!unlocked || liquidity <= ZERO || sqrtP <= ZERO || spacing <= 0) {
      return {
        available: false,
        pool,
        amountOut: ZERO,
        gasEstimate: ZERO,
        quoteSource: "pool_slot0_fallback",
        detail: `SaucerSwap V2 pool ${pool} has zero active liquidity or is locked.`,
      };
    }

    const amountInAfterFee = (amountUsdt0 * (ONE_MILLION - BigInt(fee))) / ONE_MILLION;
    const zeroForOne = token0.toLowerCase() === usdt0Evm;

    let amountOut = ZERO;
    if (zeroForOne) {
      // token0 -> token1: sqrtP decreases, must remain above tickLower
      const tickLower = Math.floor(tick / spacing) * spacing;
      const ticksAvail = Math.max(0, tick - tickLower);
      const maxDrop = (sqrtP * BigInt(ticksAvail) * BigInt(499)) / BigInt(10_000_000);
      const denom = liquidity * Q96 + amountInAfterFee * sqrtP;
      const nextSqrtP = (liquidity * Q96 * sqrtP) / denom;
      if (ticksAvail === 0 || sqrtP - nextSqrtP > maxDrop) {
        return {
          available: false,
          pool,
          amountOut: ZERO,
          gasEstimate: ZERO,
          quoteSource: "pool_slot0_fallback",
          detail: "SaucerSwap V2 QuoterV2 throttled and trade crosses initialized tick boundary.",
        };
      }
      amountOut = (liquidity * (sqrtP - nextSqrtP)) / Q96;
    } else {
      // token1 (USDT0) -> token0 (USDC): sqrtP increases, must remain below tickUpper
      const tickUpper = (Math.floor(tick / spacing) + 1) * spacing;
      const ticksAvail = Math.max(0, tickUpper - tick);
      const maxRise = (sqrtP * BigInt(ticksAvail) * BigInt(499)) / BigInt(10_000_000);
      const deltaSqrtP = (amountInAfterFee * Q96) / liquidity;
      if (ticksAvail === 0 || deltaSqrtP > maxRise) {
        return {
          available: false,
          pool,
          amountOut: ZERO,
          gasEstimate: ZERO,
          quoteSource: "pool_slot0_fallback",
          detail: "SaucerSwap V2 QuoterV2 throttled and trade crosses initialized tick boundary.",
        };
      }
      const nextSqrtP = sqrtP + deltaSqrtP;
      amountOut = (liquidity * (nextSqrtP - sqrtP) * Q96) / (nextSqrtP * sqrtP);
    }

    return {
      available: amountOut > ZERO,
      pool,
      amountOut,
      gasEstimate: BigInt(180_000),
      quoteSource: "pool_slot0_fallback",
      detail: `SaucerSwap V2 Pool ${pool} (fee ${fee}) live slot0/liquidity quote (QuoterV2 throttled by public RPC).`,
    };
  } catch (err) {
    return {
      available: false,
      pool,
      amountOut: ZERO,
      gasEstimate: ZERO,
      quoteSource: "pool_slot0_fallback",
      detail: `SaucerSwap V2 quote unavailable: ${assertMainnetTokenAvailabilityError(err, "Hedera RPC error")}`,
    };
  }
}

/**
 * Capability matrix for Unichain -> USDT0 LayerZero OFT -> Hedera USDT0 -> SaucerSwap V2 -> Hedera USDC.
 * Explicitly marks testnet unsupported and demo unavailable; verifies live mainnet contracts on mainnet.
 */
export async function crossChainCapabilities(
  environment: FinancialEnvironment,
  options?: CrossChainOptions
): Promise<Capability[]> {
  const baseNetworks: NetworkId[] =
    environment === "mainnet"
      ? ["unichain-mainnet", "hedera-mainnet"]
      : ["unichain-sepolia", "hedera-testnet"];
  const assets =
    environment === "mainnet"
      ? [
          UNICHAIN_PROTOCOL_CONTRACTS["unichain-mainnet"].usdc,
          USDT0_CONTRACTS.mainnet.unichain.token,
          USDT0_CONTRACTS.mainnet.hedera.tokenId,
          HEDERA_NETWORKS.mainnet.usdcAsset.identifier,
        ]
      : [
          UNICHAIN_PROTOCOL_CONTRACTS["unichain-sepolia"].usdc,
          HEDERA_NETWORKS.testnet.usdcAsset.identifier,
        ];

  if (environment === "demo") {
    return [
      {
        id: "cross_chain.usdt0_oft.quote",
        networks: baseNetworks,
        inputs: ["objectiveId", "amountUsdt0", "slippageBps"],
        assets,
        credentials: [],
        signing: "none",
        mutation: false,
        verification: "Disabled in demo environment",
        limitations: DEMO_UNAVAILABLE_REASON,
        status: "unavailable",
        detail: DEMO_UNAVAILABLE_REASON,
      },
      {
        id: "cross_chain.usdt0_oft.bridge",
        networks: baseNetworks,
        inputs: ["objectiveId", "amountUsdt0", "sourceWalletId"],
        assets,
        credentials: [],
        signing: "wallet",
        mutation: true,
        verification: "Disabled in demo environment",
        limitations: DEMO_UNAVAILABLE_REASON,
        status: "unavailable",
        detail: DEMO_UNAVAILABLE_REASON,
      },
      {
        id: "cross_chain.hedera_usdt0_to_usdc.quote",
        networks: ["hedera-testnet"],
        inputs: ["amountUsdt0"],
        assets,
        credentials: [],
        signing: "none",
        mutation: false,
        verification: "Disabled in demo environment",
        limitations: DEMO_UNAVAILABLE_REASON,
        status: "unavailable",
        detail: DEMO_UNAVAILABLE_REASON,
      },
    ];
  }

  if (environment === "testnet") {
    return [
      {
        id: "cross_chain.usdt0_oft.quote",
        networks: baseNetworks,
        inputs: ["objectiveId", "amountUsdt0", "slippageBps"],
        assets,
        credentials: [],
        signing: "none",
        mutation: false,
        verification: "No official testnet deployment for USDT0 LayerZero OFT",
        limitations: TESTNET_UNSUPPORTED_REASON,
        status: "unsupported",
        detail: TESTNET_UNSUPPORTED_REASON,
      },
      {
        id: "cross_chain.usdt0_oft.bridge",
        networks: baseNetworks,
        inputs: ["objectiveId", "amountUsdt0", "sourceWalletId"],
        assets,
        credentials: [],
        signing: "wallet",
        mutation: true,
        verification: "No official testnet deployment for USDT0 LayerZero OFT",
        limitations: TESTNET_UNSUPPORTED_REASON,
        status: "unsupported",
        detail: TESTNET_UNSUPPORTED_REASON,
      },
      {
        id: "cross_chain.hedera_usdt0_to_usdc.quote",
        networks: ["hedera-testnet"],
        inputs: ["amountUsdt0"],
        assets,
        credentials: [],
        signing: "none",
        mutation: false,
        verification: "SaucerSwap V2 USDT0/USDC pool operates on mainnet only",
        limitations: TESTNET_UNSUPPORTED_REASON,
        status: "unsupported",
        detail: TESTNET_UNSUPPORTED_REASON,
      },
    ];
  }

  const { unichainRpcUrl, hederaJsonRpcUrl } = resolveMainnetRpcUrls(options);
  const uniClient = unichainPublicClient(unichainRpcUrl);
  const hederaRpc = hederaMainnetRpcClient(hederaJsonRpcUrl);

  const expectedPeer = expectedHederaPeerBytes32();
  const [peerRes, oftTokenRes, uniPoolRes, hederaTokenRes, saucerPoolRes] = await Promise.allSettled([
    uniClient.readContract({
      address: USDT0_CONTRACTS.mainnet.unichain.oft,
      abi: USDT0_OFT_ABI,
      functionName: "peers",
      args: [USDT0_CONTRACTS.mainnet.hedera.eid],
    }),
    uniClient.readContract({
      address: USDT0_CONTRACTS.mainnet.unichain.oft,
      abi: USDT0_OFT_ABI,
      functionName: "token",
    }),
    uniClient.readContract({
      address: UNICHAIN_PROTOCOL_CONTRACTS["unichain-mainnet"].v3Factory,
      abi: UNICHAIN_V3_ABI,
      functionName: "getPool",
      args: [
        UNICHAIN_PROTOCOL_CONTRACTS["unichain-mainnet"].usdc,
        USDT0_CONTRACTS.mainnet.unichain.token,
        UNISWAP_V3_STABLE_POOL_FEE,
      ],
    }),
    mirror<{ token_id?: string; symbol?: string; decimals?: string }>(
      "mainnet",
      `/api/v1/tokens/${USDT0_CONTRACTS.mainnet.hedera.tokenId}`
    ),
    hederaRpc.readContract({
      address: evmAddress(SAUCERSWAP_V2_MAINNET.factory) as `0x${string}`,
      abi: SAUCERSWAP_V2_FACTORY_ABI,
      functionName: "getPool",
      args: [
        USDT0_CONTRACTS.mainnet.hedera.tokenEvm,
        evmAddress(HEDERA_NETWORKS.mainnet.usdcAsset.identifier) as `0x${string}`,
        SAUCERSWAP_V2_POOL_FEE,
      ],
    }),
  ]);

  const peerOk =
    peerRes.status === "fulfilled" &&
    String(peerRes.value).toLowerCase() === expectedPeer &&
    oftTokenRes.status === "fulfilled" &&
    String(oftTokenRes.value).toLowerCase() === USDT0_CONTRACTS.mainnet.unichain.token.toLowerCase();

  const uniPoolOk =
    uniPoolRes.status === "fulfilled" && String(uniPoolRes.value).toLowerCase() !== ZERO_ADDRESS;
  const hederaUsdt0Ok =
    hederaTokenRes.status === "fulfilled" &&
    hederaTokenRes.value?.token_id === USDT0_CONTRACTS.mainnet.hedera.tokenId;
  const saucerPoolOk =
    saucerPoolRes.status === "fulfilled" && String(saucerPoolRes.value).toLowerCase() !== ZERO_ADDRESS;

  return [
    {
      id: "cross_chain.usdt0_oft.quote",
      networks: ["unichain-mainnet", "hedera-mainnet"],
      inputs: ["objectiveId", "amountUsdt0", "slippageBps"],
      assets,
      credentials: [],
      signing: "none",
      mutation: false,
      verification:
        "Live Unichain OFT peers(30316) & quoteSend, Uniswap V3 QuoterV2, Hedera Mirror Node USDT0 token, and SaucerSwap V2 pool/QuoterV2",
      limitations: "Mainnet quote only; wallet signatures required for source and destination swaps.",
      status: peerOk && uniPoolOk && hederaUsdt0Ok && saucerPoolOk ? "available" : "unavailable",
      detail: peerOk
        ? `OFT peer 30316 verified (${USDT0_CONTRACTS.mainnet.hedera.oft}); Unichain V3 pool ${uniPoolOk ? String((uniPoolRes as PromiseFulfilledResult<string>).value) : "unavailable"}; Hedera USDT0 ${USDT0_CONTRACTS.mainnet.hedera.tokenId} ${hederaUsdt0Ok ? "verified" : "unverified"}.`
        : "Unichain USDT0 OFT peer verification unavailable.",
    },
    {
      id: "cross_chain.usdt0_oft.bridge",
      networks: ["unichain-mainnet", "hedera-mainnet"],
      inputs: ["objectiveId", "amountUsdt0", "sourceWalletId", "recipientHederaAccount"],
      assets,
      credentials: [],
      signing: "wallet",
      mutation: true,
      verification:
        "Atomic source capital reservation, Unichain receipt & OFTSent guid verification, Mirror Node USDT0 + USDC arrival verification",
      limitations:
        "Requires connected EVM & Hedera wallets (no custodial server key). Recipient must associate both Hedera USDT0 and USDC first.",
      status: peerOk && hederaUsdt0Ok && saucerPoolOk ? "available" : "unavailable",
      detail:
        peerOk && hederaUsdt0Ok && saucerPoolOk
          ? "Prepares unsigned ERC-20 approve, Uniswap V3 swap, OFT send, and SaucerSwap V2 recovery/settlement tracking."
          : "Cross-chain bridge preparation unavailable while mainnet RPC/Mirror verification fails.",
    },
    {
      id: "cross_chain.hedera_usdt0_to_usdc.quote",
      networks: ["hedera-mainnet"],
      inputs: ["amountUsdt0"],
      assets: [USDT0_CONTRACTS.mainnet.hedera.tokenId, HEDERA_NETWORKS.mainnet.usdcAsset.identifier],
      credentials: [],
      signing: "none",
      mutation: false,
      verification: `SaucerSwap V2 Factory ${SAUCERSWAP_V2_MAINNET.factory} + QuoterV2 ${SAUCERSWAP_V2_MAINNET.quoterV2}`,
      limitations: "Fee tier 500 (0.05%) pool; falls back to live pool slot0/liquidity if public QuoterV2 throttles.",
      status: saucerPoolOk && hederaUsdt0Ok ? "available" : "unavailable",
      detail: saucerPoolOk
        ? `SaucerSwap V2 USDT0/USDC pool ${String((saucerPoolRes as PromiseFulfilledResult<string>).value)} (fee ${SAUCERSWAP_V2_POOL_FEE}).`
        : "SaucerSwap V2 USDT0/USDC pool unavailable.",
    },
  ];
}

interface WorkspaceCrossChainContext {
  role: string;
  environment: FinancialEnvironment;
  settlementNetwork: NetworkId;
  objective: ObjectiveRecord;
  policy: FinancialPolicyRecord;
  sourceWallet: WalletRecord | null;
  dailyUsedUsdc: bigint;
}

async function loadCrossChainContext(
  tx: Tx,
  userId: string,
  workspaceId: string,
  objectiveId: string,
  sourceWalletId?: string,
  roles = ALL_MEMBERS
): Promise<WorkspaceCrossChainContext> {
  const { role, environment, settlement_network } = await requireRole(tx, userId, workspaceId, roles);
  const validObjectiveId = requireUuid(objectiveId, "objective");
  const objRow = (
    await tx.query<Row>("select * from objectives where workspace_id = $1 and id = $2", [
      workspaceId,
      validObjectiveId,
    ])
  ).rows[0];
  if (!objRow) throw new StoreError("not_found", "Objective not found in this workspace.");

  const policyRow = (
    await tx.query<Row>(
      "select * from financial_policies where workspace_id = $1 order by version desc limit 1",
      [workspaceId]
    )
  ).rows[0];
  if (!policyRow) throw new StoreError("invalid", "Workspace financial policy missing.");

  let sourceWallet: WalletRecord | null = null;
  const targetUnichainNet: NetworkId =
    environment === "mainnet" ? "unichain-mainnet" : "unichain-sepolia";
  if (sourceWalletId) {
    const validWalletId = requireUuid(sourceWalletId, "wallet");
    const wRow = (
      await tx.query<Row>(
        "select * from wallets where workspace_id = $1 and id = $2 and disabled_at is null",
        [workspaceId, validWalletId]
      )
    ).rows[0];
    if (!wRow) throw new StoreError("not_found", "Source wallet not found in this workspace.");
    sourceWallet = toRecord<WalletRecord>(wRow);
  } else {
    const wRow = (
      await tx.query<Row>(
        `select * from wallets
         where workspace_id = $1 and network = $2 and disabled_at is null
         order by (role = 'funding') desc, (role = 'settlement') desc, created_at asc limit 1`,
        [workspaceId, targetUnichainNet]
      )
    ).rows[0];
    if (wRow) sourceWallet = toRecord<WalletRecord>(wRow);
  }

  const dailyRow = (
    await tx.query<{ used: string }>(
      `select coalesce(sum(amount_in), 0) as used from cross_chain_transfers
       where workspace_id = $1 and status not in ('failed', 'cancelled') and created_at > now() - interval '24 hours'`,
      [workspaceId]
    )
  ).rows[0];

  const authDailyRow = (
    await tx.query<{ used: string }>(
      `select coalesce(sum(max_amount_usdc), 0) as used from authorizations
       where workspace_id = $1 and revoked_at is null and created_at > now() - interval '24 hours'`,
      [workspaceId]
    )
  ).rows[0];

  return {
    role,
    environment,
    settlementNetwork: settlement_network,
    objective: toRecord<ObjectiveRecord>(objRow),
    policy: toRecord<FinancialPolicyRecord>(policyRow),
    sourceWallet,
    dailyUsedUsdc: BigInt(dailyRow?.used ?? "0") + BigInt(authDailyRow?.used ?? "0"),
  };
}

function evaluateCrossChainPolicy(
  ctx: WorkspaceCrossChainContext,
  amountUsdt0: bigint,
  slippageBps: number
): PolicyCheck[] {
  const p = ctx.policy;
  const o = ctx.objective;
  const ops = p.allowedOperations as string[];
  const perms = (p.permissions ?? {}) as Record<string, unknown>;
  const constraints = (o.constraints ?? {}) as {
    allowCrossChainFunding?: boolean;
    allowedFundingSources?: string[];
    allowedFundingNetworks?: string[];
  };
  const maxAllowedSlip = Math.min(p.maxSlippageBps ?? 1000, o.maxSlippageBps);
  const capExLimit = BigInt(p.maxCapitalExpenditureUsdc ?? p.maxDailySpendUsdc);
  const objCapExLimit = BigInt(o.maxCapitalExpenditureUsdc);

  const checks: [string, boolean, string][] = [
    ["emergency_pause", !perms.executionPaused, "Workspace execution is not paused."],
    [
      "allowed_operations",
      ops.includes("cross-chain-transfer") || ops.includes("cross_chain_swap"),
      "Financial policy permits cross-chain-transfer operations.",
    ],
    [
      "cross_chain_permission",
      Boolean(perms.allowCrossChainFunding),
      "Financial policy enables cross-chain funding.",
    ],
    [
      "approved_networks",
      p.allowedNetworks.includes("unichain") && p.allowedNetworks.includes("hedera"),
      "Financial policy permits both Unichain and Hedera.",
    ],
    [
      "objective_constraints",
      Boolean(
        constraints.allowCrossChainFunding ||
          constraints.allowedFundingNetworks?.includes("unichain") ||
          constraints.allowedFundingSources?.includes("unichain") ||
          constraints.allowedFundingSources?.includes("mixed")
      ),
      "Objective allows cross-chain Unichain funding.",
    ],
    [
      "slippage_bps",
      Number.isInteger(slippageBps) && slippageBps >= 0 && slippageBps <= maxAllowedSlip,
      `Slippage ${slippageBps} bps is within limit (${maxAllowedSlip} bps).`,
    ],
    [
      "max_per_operation",
      amountUsdt0 <= BigInt(p.maxPerOperationUsdc),
      "Amount is within policy max per operation USDC cap.",
    ],
    [
      "max_capital_expenditure",
      amountUsdt0 <= capExLimit && amountUsdt0 <= objCapExLimit,
      "Amount is within policy and objective capital expenditure caps.",
    ],
    [
      "max_daily_spend",
      ctx.dailyUsedUsdc + amountUsdt0 <= BigInt(p.maxDailySpendUsdc),
      "Amount plus 24-hour usage is within daily spend cap.",
    ],
    [
      "objective_live",
      LIVE_OBJECTIVE_STATUSES.includes(o.status) && Date.parse(o.deadline) > Date.now(),
      "Objective is open and before its deadline.",
    ],
  ];

  return checks.map(([check, passed, detail]) => ({ check, passed, detail }));
}

function assertPolicyChecksPass(checks: PolicyCheck[]) {
  const failed = checks.filter((c) => !c.passed);
  if (failed.length === 0) return;
  const first = failed[0];
  const isInvalid =
    first.check === "slippage_bps" ||
    first.check === "max_per_operation" ||
    first.check === "max_capital_expenditure" ||
    first.check === "max_daily_spend";
  throw new StoreError(
    isInvalid ? "invalid" : "conflict",
    `Cross-chain policy check failed (${failed.map((f) => f.check).join(", ")}): ${first.detail}`
  );
}

/**
 * Quotes the end-to-end Unichain -> Uniswap V3 -> USDT0 LayerZero OFT -> Hedera USDT0 -> SaucerSwap V2 -> Hedera USDC route.
 * Honestly marks testnet unsupported (zero fake quotes) and demo unavailable.
 */
export async function quoteCrossChainFunding(
  db: Database,
  userId: string,
  workspaceId: string,
  input: {
    objectiveId: string;
    amountUsdt0?: string;
    slippageBps?: number;
    recipientHederaAccount?: string;
    sourceWalletId?: string;
  },
  options?: CrossChainOptions
): Promise<CrossChainQuoteDetails> {
  const ctx = await transaction(db, userId, (tx) =>
    loadCrossChainContext(tx, userId, workspaceId, input.objectiveId, input.sourceWalletId, ALL_MEMBERS)
  );

  const recipientAccount = (input.recipientHederaAccount ?? ctx.objective.destinationAccountId).trim();
  if (!isValidHederaAccountId(recipientAccount)) {
    throw new StoreError("invalid", "Recipient Hedera account ID must match 0.0.x format.");
  }

  const maxSlip = Math.min(ctx.policy.maxSlippageBps ?? 1000, ctx.objective.maxSlippageBps);
  const slippageBps = input.slippageBps ?? maxSlip;
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > 1000) {
    throw new StoreError("invalid", "Slippage must be an integer between 0 and 1000 bps.");
  }

  const amountUsdt0Str = parseExactBaseUnits(
    input.amountUsdt0 ?? ctx.objective.targetAmount,
    "amountUsdt0"
  );
  const amountUsdt0 = BigInt(amountUsdt0Str);
  const now = new Date();
  const quotedAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + QUOTE_TTL_MS).toISOString();

  if (ctx.environment === "testnet" || ctx.environment === "demo") {
    const reason = ctx.environment === "testnet" ? TESTNET_UNSUPPORTED_REASON : DEMO_UNAVAILABLE_REASON;
    return {
      id: randomUUID(),
      environment: ctx.environment,
      status: ctx.environment === "testnet" ? "unsupported" : "unavailable",
      objectiveId: ctx.objective.id,
      sourceNetwork: "unichain-sepolia",
      destinationNetwork: "hedera-testnet",
      supported: false,
      availabilityReason: reason,
      routeKind: "cross_chain",
      legs: [],
      inputAmount: "0",
      expectedDestinationOut: "0",
      minDestinationOut: "0",
      estimatedBridgeFeeWei: "0",
      estimatedDeliverySeconds: 0,
      destinationCompatibility: {
        accountExists: false,
        usdt0Associated: false,
        usdcAssociated: false,
        autoAssociationEnabled: false,
        ready: false,
        detail: reason,
      },
      quotedAt,
      expiresAt,
      recipientHederaAccount: recipientAccount,
      recipientEvmBytes32: null,
      senderEvmAddress: ctx.sourceWallet?.address ?? null,
      sourceWalletId: ctx.sourceWallet?.id ?? null,
      peersVerified: false,
      hederaPeerBytes32: null,
      lzTokenFeeWei: "0",
      sourceSwap: null,
      oftBridge: null,
      destinationSwap: null,
      policyChecks: [],
    };
  }

  const policyChecks = evaluateCrossChainPolicy(ctx, amountUsdt0, slippageBps);
  assertPolicyChecksPass(policyChecks);

  const { unichainRpcUrl, hederaJsonRpcUrl } = resolveMainnetRpcUrls(options);
  const uniClient = unichainPublicClient(unichainRpcUrl);
  const uniContracts = UNICHAIN_PROTOCOL_CONTRACTS["unichain-mainnet"];
  const senderAddress = (
    ctx.sourceWallet && isAddress(ctx.sourceWallet.address) ? ctx.sourceWallet.address : ZERO_ADDRESS
  ).toLowerCase() as `0x${string}`;

  const hederaUsdt0Id = USDT0_CONTRACTS.mainnet.hedera.tokenId;
  const hederaUsdcId = HEDERA_NETWORKS.mainnet.usdcAsset.identifier;

  // 1) Inspect destination Hedera account & both token associations (USDT0 + USDC)
  const [usdt0Access, usdcAccess] = await Promise.all([
    inspectTokenAccess("mainnet", recipientAccount, hederaUsdt0Id),
    inspectTokenAccess("mainnet", recipientAccount, hederaUsdcId),
  ]);

  const accountExists = usdt0Access.exists && usdcAccess.exists;
  const usdt0Associated = usdt0Access.associated;
  const usdcAssociated = usdcAccess.associated;
  const autoAssociationEnabled = usdt0Access.autoAssociation;
  const canReceiveUsdt0 = accountExists && (usdt0Associated || autoAssociationEnabled);
  const canReceiveUsdc = accountExists && (usdcAssociated || autoAssociationEnabled);
  const destinationReady = canReceiveUsdt0 && canReceiveUsdc;

  let compatibilityDetail: string;
  if (!accountExists) {
    compatibilityDetail = `Recipient Hedera account ${recipientAccount} does not exist on Hedera Mainnet.`;
  } else if (!canReceiveUsdt0 && !canReceiveUsdc) {
    compatibilityDetail = `Recipient account ${recipientAccount} is not associated with Hedera USDT0 (${hederaUsdt0Id}) or USDC (${hederaUsdcId}) and unlimited auto-association is disabled.`;
  } else if (!canReceiveUsdt0) {
    compatibilityDetail = `Recipient account ${recipientAccount} must associate Hedera USDT0 (${hederaUsdt0Id}) before LayerZero OFT delivery.`;
  } else if (!canReceiveUsdc) {
    compatibilityDetail = `Recipient account ${recipientAccount} must associate Hedera USDC (${hederaUsdcId}) before SaucerSwap V2 settlement.`;
  } else if (usdt0Associated && usdcAssociated) {
    compatibilityDetail = `Recipient account ${recipientAccount} is associated with both Hedera USDT0 (${hederaUsdt0Id}) and USDC (${hederaUsdcId}).`;
  } else {
    compatibilityDetail = `Recipient account ${recipientAccount} has unlimited auto-association (-1) enabled for Hedera USDT0 and USDC.`;
  }

  const recipientEvm = (usdt0Access.evmAddress ?? evmAddress(recipientAccount)).toLowerCase() as `0x${string}`;
  const recipientBytes32 = padHex(recipientEvm, { size: 32 }).toLowerCase() as `0x${string}`;

  // 2) Leg 0: Unichain USDC -> USDT0 quote (injected UniswapServiceContract or direct QuoterV2)
  let sourceSwapProtocol: "uniswap-v3" | "uniswap-v4" | "uniswap-trading-api" = "uniswap-v3";
  let sourceRouter: string = uniContracts.swapRouter02;
  let sourcePool: string | null = null;
  let sourceFeeTier = UNISWAP_V3_STABLE_POOL_FEE;
  let usdcAmountIn = ZERO;
  let maxUsdcAmountIn = ZERO;
  let sourceSwapAvailable = false;
  let sourceSwapDetail = "";

  if (options?.uniswap) {
    try {
      const uniQuote = await options.uniswap.quoteUnichainSwap({
        environment: "unichain-mainnet",
        tokenIn: uniContracts.usdc,
        tokenOut: USDT0_CONTRACTS.mainnet.unichain.token,
        amountOut: amountUsdt0Str,
        slippageBps,
        sender: senderAddress,
        recipient: senderAddress,
      });
      sourceSwapProtocol = uniQuote.protocol;
      sourceRouter = uniQuote.router;
      sourcePool = uniQuote.pool;
      sourceFeeTier = uniQuote.feeTier ?? UNISWAP_V3_STABLE_POOL_FEE;
      usdcAmountIn = BigInt(uniQuote.amountIn);
      maxUsdcAmountIn = BigInt(uniQuote.maxAmountIn);
      sourceSwapAvailable = usdcAmountIn > ZERO;
      sourceSwapDetail = uniQuote.provenance;
    } catch (err) {
      sourceSwapDetail = `Unichain Uniswap quote failed: ${assertMainnetTokenAvailabilityError(err, "RPC error")}`;
    }
  } else {
    try {
      const [poolAddr, quoterRes] = await Promise.all([
        uniClient.readContract({
          address: uniContracts.v3Factory,
          abi: UNICHAIN_V3_ABI,
          functionName: "getPool",
          args: [uniContracts.usdc, USDT0_CONTRACTS.mainnet.unichain.token, UNISWAP_V3_STABLE_POOL_FEE],
        }),
        uniClient.readContract({
          address: uniContracts.quoterV2,
          abi: UNICHAIN_V3_ABI,
          functionName: "quoteExactOutputSingle",
          args: [
            {
              tokenIn: uniContracts.usdc,
              tokenOut: USDT0_CONTRACTS.mainnet.unichain.token,
              amount: amountUsdt0,
              fee: UNISWAP_V3_STABLE_POOL_FEE,
              sqrtPriceLimitX96: ZERO,
            },
          ],
        }),
      ]);
      sourcePool = poolAddr.toLowerCase();
      usdcAmountIn = quoterRes[0];
      maxUsdcAmountIn = ceilDiv(usdcAmountIn * (BPS + BigInt(slippageBps)), BPS);
      sourceSwapAvailable = sourcePool !== ZERO_ADDRESS && usdcAmountIn > ZERO;
      sourceSwapDetail = `Uniswap V3 QuoterV2 (${uniContracts.quoterV2}) quoteExactOutputSingle fee=${UNISWAP_V3_STABLE_POOL_FEE} pool=${sourcePool}.`;
    } catch (err) {
      sourceSwapDetail = `Unichain V3 QuoterV2 unavailable: ${assertMainnetTokenAvailabilityError(err, "RPC error")}`;
    }
  }

  // 3) Leg 1: LayerZero USDT0 OFT on Unichain (peers(30316) + quoteSend + send calldata)
  const expectedPeer = expectedHederaPeerBytes32();
  const minUsdt0BridgeOut = (amountUsdt0 * (BPS - BigInt(slippageBps))) / BPS;
  const sendParam = {
    dstEid: USDT0_CONTRACTS.mainnet.hedera.eid,
    to: recipientBytes32,
    amountLD: amountUsdt0,
    minAmountLD: minUsdt0BridgeOut,
    extraOptions: "0x" as `0x${string}`,
    composeMsg: "0x" as `0x${string}`,
    oftCmd: "0x" as `0x${string}`,
  };

  let hederaPeerBytes32: string | null = null;
  let peersVerified = false;
  let nativeFeeWei = ZERO;
  let lzTokenFeeWei = ZERO;
  let oftAvailable = false;
  let oftDetail = "";

  try {
    const [peerRaw, oftTokenRaw, msgFeeRaw] = await Promise.all([
      uniClient.readContract({
        address: USDT0_CONTRACTS.mainnet.unichain.oft,
        abi: USDT0_OFT_ABI,
        functionName: "peers",
        args: [USDT0_CONTRACTS.mainnet.hedera.eid],
      }),
      uniClient.readContract({
        address: USDT0_CONTRACTS.mainnet.unichain.oft,
        abi: USDT0_OFT_ABI,
        functionName: "token",
      }),
      uniClient.readContract({
        address: USDT0_CONTRACTS.mainnet.unichain.oft,
        abi: USDT0_OFT_ABI,
        functionName: "quoteSend",
        args: [sendParam, false],
      }),
    ]);

    hederaPeerBytes32 = String(peerRaw).toLowerCase();
    const tokenMatches =
      String(oftTokenRaw).toLowerCase() === USDT0_CONTRACTS.mainnet.unichain.token.toLowerCase();
    peersVerified = hederaPeerBytes32 === expectedPeer && tokenMatches;

    const feeTuple = msgFeeRaw as { nativeFee?: bigint; lzTokenFee?: bigint } | [bigint, bigint];
    nativeFeeWei = Array.isArray(feeTuple) ? feeTuple[0] : (feeTuple.nativeFee ?? ZERO);
    lzTokenFeeWei = Array.isArray(feeTuple) ? feeTuple[1] : (feeTuple.lzTokenFee ?? ZERO);
    oftAvailable = peersVerified && nativeFeeWei > ZERO;
    oftDetail = peersVerified
      ? `LayerZero USDT0 OFT (${USDT0_CONTRACTS.mainnet.unichain.oft}) peer(30316)=${hederaPeerBytes32} verified; quoteSend nativeFee=${nativeFeeWei.toString()} wei.`
      : `USDT0 OFT peer mismatch on Unichain: expected ${expectedPeer}, got ${hederaPeerBytes32}.`;
  } catch (err) {
    oftDetail = `LayerZero USDT0 OFT quoteSend unavailable: ${assertMainnetTokenAvailabilityError(err, "Unichain RPC error")}`;
  }

  // 4) Leg 2: SaucerSwap V2 USDT0 (0.0.10282787) -> USDC (0.0.456858)
  const saucerQuote = await quoteSaucerSwapV2Usdt0ToUsdc(amountUsdt0, hederaJsonRpcUrl);
  const expectedDestUsdc = saucerQuote.amountOut;
  const minDestUsdc = (expectedDestUsdc * (BPS - BigInt(slippageBps))) / BPS;
  const saucerPoolFeeUsdt0 = ceilDiv(amountUsdt0 * BigInt(SAUCERSWAP_V2_POOL_FEE), ONE_MILLION);

  // Build unsigned executable calldata metadata for each leg
  const deadlineSec = BigInt(Math.floor(Date.now() / 1000) + 600);
  const sourceApproveCalldata = encodeFunctionData({
    abi: erc20Abi,
    functionName: "approve",
    args: [sourceRouter as `0x${string}`, maxUsdcAmountIn],
  });
  const innerSwapCalldata = encodeFunctionData({
    abi: UNICHAIN_SWAP_ROUTER02_ABI,
    functionName: "exactOutputSingle",
    args: [
      {
        tokenIn: uniContracts.usdc,
        tokenOut: USDT0_CONTRACTS.mainnet.unichain.token,
        fee: UNISWAP_V3_STABLE_POOL_FEE,
        recipient: senderAddress,
        amountOut: amountUsdt0,
        amountInMaximum: maxUsdcAmountIn,
        sqrtPriceLimitX96: ZERO,
      },
    ],
  });
  const sourceSwapCalldata = encodeFunctionData({
    abi: UNICHAIN_SWAP_ROUTER02_ABI,
    functionName: "multicall",
    args: [deadlineSec, [innerSwapCalldata]],
  });

  const oftApproveCalldata = encodeFunctionData({
    abi: erc20Abi,
    functionName: "approve",
    args: [USDT0_CONTRACTS.mainnet.unichain.oft, amountUsdt0],
  });
  const oftSendCalldata = encodeFunctionData({
    abi: USDT0_OFT_ABI,
    functionName: "send",
    args: [sendParam, { nativeFee: nativeFeeWei, lzTokenFee: lzTokenFeeWei }, senderAddress],
  });

  const saucerPath = encodePacked(
    ["address", "uint24", "address"],
    [
      USDT0_CONTRACTS.mainnet.hedera.tokenEvm.toLowerCase() as `0x${string}`,
      SAUCERSWAP_V2_POOL_FEE,
      evmAddress(hederaUsdcId) as `0x${string}`,
    ]
  );
  const saucerRouterEvm = evmAddress(SAUCERSWAP_V2_MAINNET.swapRouter) as `0x${string}`;
  const saucerSwapCalldata =
    saucerQuote.available && minDestUsdc > ZERO
      ? encodeFunctionData({
          abi: SAUCERSWAP_V2_ROUTER_ABI,
          functionName: "exactInput",
          args: [
            {
              path: saucerPath,
              recipient: recipientEvm,
              deadline: deadlineSec,
              amountIn: amountUsdt0,
              amountOutMinimum: minDestUsdc,
            },
          ],
        })
      : null;

  const legs: CrossChainRouteLeg[] = [
    {
      legIndex: 0,
      network: "unichain-mainnet",
      protocol: sourceSwapProtocol === "uniswap-v4" ? "uniswap-v4" : "uniswap-v3",
      kind: "uniswap-swap",
      inputAsset: uniContracts.usdc,
      outputAsset: USDT0_CONTRACTS.mainnet.unichain.token,
      amountIn: usdcAmountIn.toString(),
      expectedOut: amountUsdt0Str,
      minOut: amountUsdt0Str,
      estimatedFee: ceilDiv(usdcAmountIn * BigInt(sourceFeeTier), ONE_MILLION).toString(),
      feeAsset: uniContracts.usdc,
      available: sourceSwapAvailable,
      detail: sourceSwapDetail,
    },
    {
      legIndex: 1,
      network: "unichain-mainnet",
      protocol: "usdt0-oft-v2",
      kind: "cross-chain-transfer",
      inputAsset: USDT0_CONTRACTS.mainnet.unichain.token,
      outputAsset: hederaUsdt0Id,
      amountIn: amountUsdt0Str,
      expectedOut: amountUsdt0Str,
      minOut: minUsdt0BridgeOut.toString(),
      estimatedFee: nativeFeeWei.toString(),
      feeAsset: "ETH",
      available: oftAvailable,
      detail: oftDetail,
    },
    {
      legIndex: 2,
      network: "hedera-mainnet",
      protocol: "saucerswap-v2",
      kind: "local-swap",
      inputAsset: hederaUsdt0Id,
      outputAsset: hederaUsdcId,
      amountIn: amountUsdt0Str,
      expectedOut: expectedDestUsdc.toString(),
      minOut: minDestUsdc.toString(),
      estimatedFee: saucerPoolFeeUsdt0.toString(),
      feeAsset: hederaUsdt0Id,
      available: saucerQuote.available,
      detail: saucerQuote.detail,
    },
  ];

  const routeSupported = sourceSwapAvailable && oftAvailable && saucerQuote.available && minDestUsdc > ZERO;
  const availabilityReason = !routeSupported
    ? legs
        .filter((l) => !l.available)
        .map((l) => l.detail)
        .join(" | ") || "Cross-chain route liquidity or RPC quote is currently unavailable."
    : !destinationReady
      ? `Mainnet route quoted; execution blocked until destination compatibility passes: ${compatibilityDetail}`
      : "Live Unichain V3 + LayerZero USDT0 OFT + SaucerSwap V2 mainnet route quoted and ready.";

  return {
    id: randomUUID(),
    environment: ctx.environment,
    status: routeSupported ? "supported" : "unavailable",
    objectiveId: ctx.objective.id,
    sourceNetwork: "unichain-mainnet",
    destinationNetwork: "hedera-mainnet",
    supported: routeSupported,
    availabilityReason,
    routeKind: "cross_chain",
    legs,
    inputAmount: maxUsdcAmountIn.toString(),
    expectedDestinationOut: expectedDestUsdc.toString(),
    minDestinationOut: minDestUsdc.toString(),
    estimatedBridgeFeeWei: nativeFeeWei.toString(),
    estimatedDeliverySeconds: ESTIMATED_DELIVERY_SECONDS,
    destinationCompatibility: {
      accountExists,
      usdt0Associated,
      usdcAssociated,
      autoAssociationEnabled,
      ready: destinationReady,
      detail: compatibilityDetail,
    },
    quotedAt,
    expiresAt,
    recipientHederaAccount: recipientAccount,
    recipientEvmBytes32: recipientBytes32,
    senderEvmAddress: senderAddress === ZERO_ADDRESS ? null : senderAddress,
    sourceWalletId: ctx.sourceWallet?.id ?? null,
    peersVerified,
    hederaPeerBytes32,
    lzTokenFeeWei: lzTokenFeeWei.toString(),
    sourceSwap: {
      protocol: sourceSwapProtocol,
      router: sourceRouter,
      pool: sourcePool,
      feeTier: sourceFeeTier,
      tokenIn: uniContracts.usdc,
      tokenOut: USDT0_CONTRACTS.mainnet.unichain.token,
      amountIn: usdcAmountIn.toString(),
      maxAmountIn: maxUsdcAmountIn.toString(),
      expectedOut: amountUsdt0Str,
      approveTx: {
        network: "unichain-mainnet",
        to: uniContracts.usdc,
        functionName: "approve",
        calldata: sourceApproveCalldata,
        valueWei: "0",
        description: `Approve Unichain SwapRouter02 (${sourceRouter}) to spend up to ${maxUsdcAmountIn.toString()} USDC.`,
      },
      swapTx: {
        network: "unichain-mainnet",
        to: sourceRouter,
        functionName: "multicall",
        calldata: sourceSwapCalldata,
        valueWei: "0",
        description: `Swap up to ${maxUsdcAmountIn.toString()} USDC for exact ${amountUsdt0Str} USDT0 on Unichain.`,
      },
    },
    oftBridge: {
      oftAddress: USDT0_CONTRACTS.mainnet.unichain.oft,
      tokenAddress: USDT0_CONTRACTS.mainnet.unichain.token,
      sourceEid: USDT0_CONTRACTS.mainnet.unichain.eid,
      destinationEid: USDT0_CONTRACTS.mainnet.hedera.eid,
      amountLD: amountUsdt0Str,
      minAmountLD: minUsdt0BridgeOut.toString(),
      nativeFeeWei: nativeFeeWei.toString(),
      lzTokenFeeWei: lzTokenFeeWei.toString(),
      approveTx: {
        network: "unichain-mainnet",
        to: USDT0_CONTRACTS.mainnet.unichain.token,
        functionName: "approve",
        calldata: oftApproveCalldata,
        valueWei: "0",
        description: `Approve USDT0 OFT (${USDT0_CONTRACTS.mainnet.unichain.oft}) to transfer ${amountUsdt0Str} USDT0.`,
      },
      sendTx: {
        network: "unichain-mainnet",
        to: USDT0_CONTRACTS.mainnet.unichain.oft,
        functionName: "send",
        calldata: oftSendCalldata,
        valueWei: nativeFeeWei.toString(),
        description: `Send ${amountUsdt0Str} USDT0 via LayerZero OFT to Hedera EID 30316 (${recipientAccount}).`,
      },
    },
    destinationSwap: {
      protocol: "saucerswap-v2",
      router: SAUCERSWAP_V2_MAINNET.swapRouter,
      quoter: SAUCERSWAP_V2_MAINNET.quoterV2,
      pool: saucerQuote.pool,
      feeTier: SAUCERSWAP_V2_POOL_FEE,
      tokenInId: hederaUsdt0Id,
      tokenOutId: hederaUsdcId,
      amountIn: amountUsdt0Str,
      expectedOut: expectedDestUsdc.toString(),
      minOut: minDestUsdc.toString(),
      quoteSource: saucerQuote.quoteSource,
      approveSpenderContract: SAUCERSWAP_V2_MAINNET.swapRouter,
      swapTx: saucerSwapCalldata
        ? {
            network: "hedera-mainnet",
            to: saucerRouterEvm,
            functionName: "exactInput",
            calldata: saucerSwapCalldata,
            valueWei: "0",
            description: `Swap ${amountUsdt0Str} Hedera USDT0 (${hederaUsdt0Id}) to at least ${minDestUsdc.toString()} USDC (${hederaUsdcId}) via SaucerSwap V2.`,
          }
        : null,
    },
    policyChecks,
  };
}

/**
 * Initiates a tracked cross-chain transfer after validating WRITERS role, mainnet environment,
 * policy limits, destination token associations, and atomically reserving source capital.
 * Never marks the Hedera USDC objective fulfilled until final destination settlement is verified.
 */
export async function createCrossChainTransfer(
  db: Database,
  userId: string,
  workspaceId: string,
  input: CreateCrossChainTransferInput,
  options?: CrossChainOptions
): Promise<CrossChainTransferView> {
  // Preliminary role & environment check before network reads
  const preCtx = await transaction(db, userId, (tx) =>
    loadCrossChainContext(tx, userId, workspaceId, input.objectiveId, input.sourceWalletId, WRITERS)
  );
  if (preCtx.environment === "testnet") {
    throw new StoreError("invalid", TESTNET_UNSUPPORTED_REASON);
  }
  if (preCtx.environment === "demo") {
    throw new StoreError("invalid", DEMO_UNAVAILABLE_REASON);
  }
  if (input.sourceTxHash !== undefined && !TX_HASH_RE.test(input.sourceTxHash.trim())) {
    throw new StoreError("invalid", "sourceTxHash must be a 32-byte 0x hex transaction hash.");
  }

  const quote = await quoteCrossChainFunding(
    db,
    userId,
    workspaceId,
    {
      objectiveId: input.objectiveId,
      amountUsdt0: input.amountUsdt0,
      slippageBps: input.slippageBps,
      recipientHederaAccount: input.recipientHederaAccount,
      sourceWalletId: input.sourceWalletId,
    },
    options
  );

  if (!quote.supported || !quote.oftBridge || !quote.destinationSwap) {
    throw new StoreError("conflict", quote.availabilityReason);
  }
  if (!quote.destinationCompatibility.ready) {
    throw new StoreError("conflict", quote.destinationCompatibility.detail);
  }

  const sourceTokenKind = input.sourceToken === "USDT0" ? "USDT0" : "USDC";
  const reserveAssetId =
    sourceTokenKind === "USDT0"
      ? USDT0_CONTRACTS.mainnet.unichain.token
      : UNICHAIN_PROTOCOL_CONTRACTS["unichain-mainnet"].usdc;
  const reserveAmount =
    sourceTokenKind === "USDT0" ? quote.oftBridge.amountLD : quote.inputAmount;

  const initialStatus: CrossChainTransferStatus = input.sourceTxHash ? "source_submitted" : "queued";
  const normalizedSourceTxHash = input.sourceTxHash ? input.sourceTxHash.trim().toLowerCase() : null;

  return transaction(db, userId, async (tx) => {
    const ctx = await loadCrossChainContext(
      tx,
      userId,
      workspaceId,
      input.objectiveId,
      input.sourceWalletId,
      WRITERS
    );
    if (ctx.environment !== "mainnet") {
      throw new StoreError("invalid", "Cross-chain USDT0 transfers require a mainnet workspace.");
    }
    if (!ctx.sourceWallet || ctx.sourceWallet.network !== "unichain-mainnet") {
      throw new StoreError(
        "not_found",
        "An active Unichain Mainnet funding wallet is required to reserve source capital."
      );
    }
    if (!["funding", "settlement"].includes(ctx.sourceWallet.role)) {
      throw new StoreError(
        "forbidden",
        "Source Unichain wallet must have role 'funding' or 'settlement' to reserve liquidity."
      );
    }

    const maxSlip = Math.min(ctx.policy.maxSlippageBps ?? 1000, ctx.objective.maxSlippageBps);
    const effectiveSlip = input.slippageBps ?? maxSlip;
    assertPolicyChecksPass(evaluateCrossChainPolicy(ctx, BigInt(quote.oftBridge!.amountLD), effectiveSlip));

    // Atomic non-reusable source capital reservation under wallet FOR UPDATE lock
    const allocation = await reserveInTx(tx, workspaceId, {
      walletId: ctx.sourceWallet.id,
      assetId: reserveAssetId,
      amount: reserveAmount,
      objectiveId: ctx.objective.id,
    });

    const quotePayload = {
      quoteId: quote.id,
      objectiveRevision: objectiveRevision(ctx.objective),
      allocationId: allocation.id,
      allocationRole: "allocated_for_liquidity",
      nonReusable: true,
      reservedAssetId: reserveAssetId,
      reservedAmount: reserveAmount,
      sourceSwap: quote.sourceSwap,
      oftBridge: quote.oftBridge,
      destinationSwap: quote.destinationSwap,
      destinationCompatibility: quote.destinationCompatibility,
      legs: quote.legs,
      quotedAt: quote.quotedAt,
      expiresAt: quote.expiresAt,
    };

    const recoveryContext = {
      lifecycleStage: initialStatus,
      recoveryNeeded: false,
      sourceWalletId: ctx.sourceWallet.id,
      sourceAllocationId: allocation.id,
      sourceAllocationRole: "allocated_for_liquidity",
      reservedAssetId: reserveAssetId,
      reservedAmount: reserveAmount,
      arrivedTokenId: null,
      arrivedAmount: null,
      suggestedAction: null,
      failureReason: null,
    };

    const { rows } = await tx.query<Row>(
      `insert into cross_chain_transfers (
         workspace_id, objective_id, execution_id, operation_id, allocation_id, protocol,
         source_network, destination_network, source_eid, destination_eid,
         source_token, destination_token, sender_address, recipient_address,
         amount_in, min_amount_out, native_fee_wei, source_tx_hash, status,
         quote_payload, recovery_context
       ) values (
         $1, $2, $3, $4, $5, 'usdt0-oft-v2',
         'unichain-mainnet', 'hedera-mainnet', $6, $7,
         $8, $9, $10, $11,
         $12, $13, $14, $15, $16,
         $17, $18
       ) returning *`,
      [
        workspaceId,
        ctx.objective.id,
        input.executionId ? requireUuid(input.executionId, "execution") : null,
        input.operationId ? requireUuid(input.operationId, "operation") : null,
        allocation.id,
        USDT0_CONTRACTS.mainnet.unichain.eid,
        USDT0_CONTRACTS.mainnet.hedera.eid,
        reserveAssetId,
        HEDERA_NETWORKS.mainnet.usdcAsset.identifier,
        ctx.sourceWallet.address.toLowerCase(),
        quote.recipientHederaAccount,
        reserveAmount,
        quote.minDestinationOut,
        quote.estimatedBridgeFeeWei,
        normalizedSourceTxHash,
        initialStatus,
        JSON.stringify(quotePayload),
        JSON.stringify(recoveryContext),
      ]
    );

    const created = toCrossChainTransferView(rows[0]);

    await appendAuditInTx(tx, workspaceId, {
      recordType: "strategy_selection",
      objectiveId: ctx.objective.id,
      payload: {
        crossChainTransferId: created.id,
        protocol: "usdt0-oft-v2",
        status: created.status,
        allocationId: allocation.id,
        allocationRole: "allocated_for_liquidity",
        nonReusable: true,
        sourceNetwork: created.sourceNetwork,
        destinationNetwork: created.destinationNetwork,
        sourceToken: created.sourceToken,
        destinationToken: created.destinationToken,
        amountIn: created.amountIn,
        minAmountOut: created.minAmountOut,
        nativeFeeWei: created.nativeFeeWei,
      },
    });

    await tx.query(
      `insert into agent_events (workspace_id, objective_id, stage, event_type, entity_type, entity_id, detail)
       values ($1, $2, 'execute', 'cross_chain_transfer_created', 'objective', $2, $3)`,
      [
        workspaceId,
        ctx.objective.id,
        JSON.stringify({
          transferId: created.id,
          allocationId: allocation.id,
          status: created.status,
          amountIn: created.amountIn,
          minAmountOut: created.minAmountOut,
        }),
      ]
    );

    return created;
  });
}

const VALID_TRANSITIONS: Record<CrossChainTransferStatus, CrossChainTransferStatus[]> = {
  queued: ["source_submitted", "reconciliation_required", "failed", "cancelled"],
  source_submitted: ["source_confirmed", "in_flight", "reconciliation_required", "failed"],
  source_confirmed: ["in_flight", "destination_confirmed", "reconciliation_required", "failed"],
  in_flight: ["destination_confirmed", "reconciliation_required", "failed"],
  destination_confirmed: ["settled", "reconciliation_required", "failed"],
  reconciliation_required: ["settled", "failed"],
  settled: [],
  failed: [],
  cancelled: [],
};

interface ExternalVerificationEvidence {
  sourceConfirmed: boolean;
  sourceReverted: boolean;
  sourceGuid: string | null;
  sourceAmountDeliveredLd: string | null;
  unichainPostTxBalance: string | null;
  usdt0Arrived: boolean;
  usdt0ArrivedAmount: string | null;
  usdcSettled: boolean;
  usdcSettledAmount: string | null;
  destinationReverted: boolean;
  destinationRevertReason: string | null;
  destinationTxNormalized: string | null;
  usdcAssociated: boolean;
  autoAssociation: boolean;
  recoverySwapQuote: SaucerSwapV2QuoteOutcome | null;
}

type HederaMirrorTx = {
  transaction_id?: string;
  result?: string;
  consensus_timestamp?: string;
  token_transfers?: { token_id: string; account: string; amount: string }[];
};

async function inspectExternalTransferEvidence(
  transfer: CrossChainTransferView,
  input: AdvanceCrossChainTransferInput,
  options?: CrossChainOptions
): Promise<ExternalVerificationEvidence> {
  const { unichainRpcUrl, hederaJsonRpcUrl } = resolveMainnetRpcUrls(options);
  const uniClient = unichainPublicClient(unichainRpcUrl);
  const txHash = (input.sourceTxHash ?? transfer.sourceTxHash)?.trim();
  const quotePayload = (transfer.quotePayload ?? {}) as Record<string, unknown>;
  const oftBridge = (quotePayload.oftBridge ?? {}) as Record<string, unknown>;
  const expectedAmountUsdt0 = String(oftBridge.amountLD ?? transfer.amountIn);

  let sourceConfirmed = Boolean(transfer.sourceConfirmedAt);
  let sourceReverted = false;
  let sourceGuid: string | null = input.bridgeGuid ?? transfer.lzGuid;
  let sourceAmountDeliveredLd: string | null = null;
  let unichainPostTxBalance: string | null = null;

  if (txHash && TX_HASH_RE.test(txHash)) {
    try {
      const receipt = await uniClient.getTransactionReceipt({ hash: txHash as `0x${string}` });
      if (receipt.status === "reverted") {
        sourceReverted = true;
      } else if (receipt.status === "success") {
        sourceConfirmed = true;
        for (const log of receipt.logs ?? []) {
          if (log.address.toLowerCase() !== USDT0_CONTRACTS.mainnet.unichain.oft.toLowerCase()) continue;
          try {
            const decoded = decodeEventLog({
              abi: USDT0_OFT_ABI,
              data: log.data,
              topics: log.topics,
            });
            if (decoded.eventName === "OFTSent") {
              const args = decoded.args as {
                guid?: `0x${string}`;
                amountReceivedLD?: bigint;
              };
              if (args.guid) sourceGuid = args.guid.toLowerCase();
              if (args.amountReceivedLD !== undefined) {
                sourceAmountDeliveredLd = args.amountReceivedLD.toString();
              }
            }
          } catch {
            // Non-OFTSent log on OFT contract
          }
        }
        if (isAddress(transfer.senderAddress) && isAddress(transfer.sourceToken)) {
          try {
            const bal = await uniClient.readContract({
              address: transfer.sourceToken as `0x${string}`,
              abi: erc20Abi,
              functionName: "balanceOf",
              args: [transfer.senderAddress as `0x${string}`],
            });
            unichainPostTxBalance = bal.toString();
          } catch {
            // Leave null if balanceOf read fails; caller won't prematurely release stale snapshot
          }
        }
      }
    } catch {
      // Receipt not yet mined or RPC temporarily unavailable
    }
  }

  const hederaUsdt0Id = USDT0_CONTRACTS.mainnet.hedera.tokenId;
  const hederaUsdcId = HEDERA_NETWORKS.mainnet.usdcAsset.identifier;
  const transferRecovery = (transfer.recoveryContext ?? {}) as Record<string, unknown>;
  const previouslyArrived =
    transfer.status === "destination_confirmed" || transfer.status === "reconciliation_required";

  let usdt0Arrived = previouslyArrived;
  let usdt0ArrivedAmount: string | null = input.arrivedAmount
    ? parseExactBaseUnits(input.arrivedAmount, "arrivedAmount")
    : typeof transferRecovery.arrivedAmount === "string"
      ? transferRecovery.arrivedAmount
      : null;
  let usdcSettled = false;
  let usdcSettledAmount: string | null = null;
  let destinationReverted = Boolean(input.destinationSwapFailed);
  let destinationRevertReason: string | null = input.destinationSwapError ?? null;
  const destinationTxNormalized: string | null = input.destinationTxHash?.trim() ?? transfer.destinationTxId;

  const [usdt0Access, usdcAccess] = await Promise.all([
    inspectTokenAccess("mainnet", transfer.recipientAddress, hederaUsdt0Id).catch(() => ({
      exists: true,
      associated: false,
      autoAssociation: false,
      allowance: "0",
      evmAddress: null,
      key: null,
    })),
    inspectTokenAccess("mainnet", transfer.recipientAddress, hederaUsdcId).catch(() => ({
      exists: true,
      associated: false,
      autoAssociation: false,
      allowance: "0",
      evmAddress: null,
      key: null,
    })),
  ]);

  if (destinationTxNormalized) {
    const mirrorId = destinationTxNormalized.startsWith("0.0.")
      ? mirrorTransactionId(destinationTxNormalized)
      : destinationTxNormalized;
    const txRes = await mirror<{ transactions?: HederaMirrorTx[] }>(
      "mainnet",
      `/api/v1/transactions/${mirrorId}`
    ).catch(() => null);
    const txs = txRes?.transactions ?? [];
    if (txs.length > 0) {
      const parent = txs[0];
      if (parent.result && parent.result !== "SUCCESS") {
        destinationReverted = true;
        destinationRevertReason = destinationRevertReason ?? `Hedera transaction failed with result ${parent.result}.`;
      } else if (parent.result === "SUCCESS") {
        const usdcDelta = txs
          .flatMap((t) => t.token_transfers ?? [])
          .filter((tt) => tt.token_id === hederaUsdcId && tt.account === transfer.recipientAddress)
          .reduce((sum, tt) => sum + BigInt(tt.amount), ZERO);
        if (usdcDelta >= BigInt(transfer.minAmountOut)) {
          usdcSettled = true;
          usdcSettledAmount = usdcDelta.toString();
        } else if (usdcDelta > ZERO) {
          destinationReverted = true;
          destinationRevertReason = `Delivered Hedera USDC (${usdcDelta.toString()}) is below authorized minimum (${transfer.minAmountOut}).`;
        }
        const usdt0Delta = txs
          .flatMap((t) => t.token_transfers ?? [])
          .filter((tt) => tt.token_id === hederaUsdt0Id && tt.account === transfer.recipientAddress)
          .reduce((sum, tt) => sum + BigInt(tt.amount), ZERO);
        if (usdt0Delta > ZERO) {
          usdt0Arrived = true;
          usdt0ArrivedAmount = usdt0Delta.toString();
        }
      }
    }
  }

  // Also check recent recipient Mirror Node transactions for Hedera USDT0 arrival if not yet observed
  if (!usdt0Arrived && !usdcSettled) {
    const feed = await mirror<{ transactions?: HederaMirrorTx[] }>(
      "mainnet",
      `/api/v1/accounts/${transfer.recipientAddress}/transactions?limit=10&order=desc`
    ).catch(() => null);
    const createdMs = Date.parse(transfer.createdAt);
    for (const item of feed?.transactions ?? []) {
      if (item.result !== "SUCCESS") continue;
      const consensusMs = item.consensus_timestamp ? Number(item.consensus_timestamp) * 1000 : 0;
      if (consensusMs > 0 && consensusMs + 5_000 < createdMs) continue;
      const incomingUsdt0 = (item.token_transfers ?? [])
        .filter((tt) => tt.token_id === hederaUsdt0Id && tt.account === transfer.recipientAddress)
        .reduce((sum, tt) => sum + BigInt(tt.amount), ZERO);
      if (incomingUsdt0 > ZERO) {
        usdt0Arrived = true;
        usdt0ArrivedAmount = usdt0ArrivedAmount ?? incomingUsdt0.toString();
        break;
      }
    }
  }

  if (usdt0Arrived && !usdt0ArrivedAmount) {
    usdt0ArrivedAmount = sourceAmountDeliveredLd ?? expectedAmountUsdt0;
  }

  let recoverySwapQuote: SaucerSwapV2QuoteOutcome | null = null;
  if (
    input.action === "recover_destination_swap" ||
    destinationReverted ||
    (usdt0Arrived && !usdcSettled)
  ) {
    const quoteAmount = BigInt(usdt0ArrivedAmount ?? expectedAmountUsdt0);
    recoverySwapQuote = await quoteSaucerSwapV2Usdt0ToUsdc(quoteAmount, hederaJsonRpcUrl);
  }

  void usdt0Access;
  return {
    sourceConfirmed,
    sourceReverted,
    sourceGuid,
    sourceAmountDeliveredLd,
    unichainPostTxBalance,
    usdt0Arrived,
    usdt0ArrivedAmount,
    usdcSettled,
    usdcSettledAmount,
    destinationReverted,
    destinationRevertReason,
    destinationTxNormalized,
    usdcAssociated: usdcAccess.associated,
    autoAssociation: usdcAccess.autoAssociation,
    recoverySwapQuote,
  };
}

/**
 * Advances or verifies a cross-chain transfer through its deterministic state machine.
 * Transitions to `reconciliation_required` (recovery_needed) with full recovery_context if Hedera USDT0
 * arrives while SaucerSwap V2 swap fails, reverts, or is blocked by missing token association.
 * Never marks `settled` without confirmed Hedera USDC arrival >= minAmountOut.
 */
export async function advanceOrVerifyCrossChainTransfer(
  db: Database,
  userId: string,
  workspaceId: string,
  transferId: string,
  input: AdvanceCrossChainTransferInput,
  options?: CrossChainOptions
): Promise<CrossChainTransferView> {
  const validTransferId = requireUuid(transferId, "cross-chain transfer");
  const action = input.action ?? "verify_bridge";
  if (
    !["submit_source", "verify_bridge", "recover_destination_swap", "mark_uncertain", "cancel"].includes(
      action
    )
  ) {
    throw new StoreError("invalid", "Unsupported cross-chain transfer action.");
  }
  if (input.sourceTxHash !== undefined && !TX_HASH_RE.test(input.sourceTxHash.trim())) {
    throw new StoreError("invalid", "sourceTxHash must be a 32-byte 0x hex transaction hash.");
  }
  if (input.bridgeGuid !== undefined && !TX_HASH_RE.test(input.bridgeGuid.trim())) {
    throw new StoreError("invalid", "bridgeGuid must be a 32-byte 0x hex LayerZero GUID.");
  }

  const initial = await transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, WRITERS);
    const row = (
      await tx.query<Row>("select * from cross_chain_transfers where workspace_id = $1 and id = $2", [
        workspaceId,
        validTransferId,
      ])
    ).rows[0];
    if (!row) throw new StoreError("not_found", "Cross-chain transfer not found in this workspace.");
    return toCrossChainTransferView(row);
  });

  if (["settled", "failed", "cancelled"].includes(initial.status)) {
    throw new StoreError("conflict", `Transfer is already in terminal state '${initial.status}'.`);
  }

  let evidence: ExternalVerificationEvidence | null = null;
  if (action === "verify_bridge" || action === "recover_destination_swap") {
    evidence = await inspectExternalTransferEvidence(initial, input, options);
  }

  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, WRITERS);
    const row = (
      await tx.query<Row>(
        "select * from cross_chain_transfers where workspace_id = $1 and id = $2 for update",
        [workspaceId, validTransferId]
      )
    ).rows[0];
    if (!row) throw new StoreError("not_found", "Cross-chain transfer not found in this workspace.");
    const current = toCrossChainTransferView(row);
    if (["settled", "failed", "cancelled"].includes(current.status)) {
      throw new StoreError("conflict", `Transfer is already in terminal state '${current.status}'.`);
    }

    const prevRecovery = (current.recoveryContext ?? {}) as Record<string, unknown>;
    const quotePayload = (current.quotePayload ?? {}) as Record<string, unknown>;
    const sourceAllocationId =
      (prevRecovery.sourceAllocationId as string | undefined) ?? current.allocationId;
    const oftBridge = (quotePayload.oftBridge ?? {}) as Record<string, unknown>;
    const expectedUsdt0Amount = String(oftBridge.amountLD ?? current.amountIn);

    let nextStatus: CrossChainTransferStatus = current.status;
    const nextSourceTxHash = input.sourceTxHash?.trim().toLowerCase() ?? current.sourceTxHash;
    let nextLzGuid = input.bridgeGuid?.trim().toLowerCase() ?? current.lzGuid;
    let nextDestTxId = current.destinationTxId;
    let nextAllocationId = current.allocationId;
    let sourceConfirmedAt = current.sourceConfirmedAt;
    let destConfirmedAt = current.destinationConfirmedAt;
    let nextRecoveryContext: Record<string, unknown> = { ...prevRecovery };
    let auditType: "execution_result" | "recovery_decision" | "final_settlement" = "execution_result";

    if (action === "cancel") {
      if (current.status !== "queued") {
        throw new StoreError(
          "conflict",
          "Cannot cancel cross-chain transfer after source transaction submission."
        );
      }
      nextStatus = "cancelled";
      nextRecoveryContext = {
        ...prevRecovery,
        lifecycleStage: "cancelled",
        recoveryNeeded: false,
        failureReason: input.reason ?? "Cancelled prior to source transaction submission.",
      };
      if (sourceAllocationId) {
        await tx.query(
          "update capital_allocations set state = 'released', updated_at = now() where id = $1 and state = 'reserved'",
          [sourceAllocationId]
        );
        nextRecoveryContext.sourceAllocationState = "released";
      }
    } else if (action === "submit_source") {
      if (!nextSourceTxHash) {
        throw new StoreError("invalid", "sourceTxHash is required for submit_source.");
      }
      if (!VALID_TRANSITIONS[current.status].includes("source_submitted")) {
        throw new StoreError(
          "conflict",
          `Cannot submit source transaction from state '${current.status}'.`
        );
      }
      nextStatus = "source_submitted";
      nextRecoveryContext = {
        ...prevRecovery,
        lifecycleStage: "source_submitted",
        recoveryNeeded: false,
      };
    } else if (action === "mark_uncertain") {
      if (!VALID_TRANSITIONS[current.status].includes("reconciliation_required")) {
        throw new StoreError("conflict", `Cannot mark uncertain from state '${current.status}'.`);
      }
      nextStatus = "reconciliation_required";
      auditType = "recovery_decision";
      nextRecoveryContext = {
        ...prevRecovery,
        lifecycleStage: "recovery_needed",
        recoveryNeeded: true,
        uncertain: true,
        failureReason:
          input.reason ??
          "Bridge or destination swap outcome is uncertain; manual reconciliation required before releasing capital.",
        suggestedAction: "verify_bridge_and_reconcile",
        detectedAt: new Date().toISOString(),
      };
    } else if (action === "verify_bridge") {
      if (!evidence) {
        throw new StoreError("unavailable", "External verification evidence unavailable.");
      }
      if (evidence.sourceGuid) nextLzGuid = evidence.sourceGuid;

      if (evidence.sourceReverted) {
        nextStatus = "failed";
        nextRecoveryContext = {
          ...prevRecovery,
          lifecycleStage: "failed",
          recoveryNeeded: false,
          failureReason: "Source Unichain transaction reverted on-chain; no funds bridged.",
          detectedAt: new Date().toISOString(),
        };
        if (sourceAllocationId) {
          await tx.query(
            "update capital_allocations set state = 'released', updated_at = now() where id = $1 and state = 'reserved'",
            [sourceAllocationId]
          );
          nextRecoveryContext.sourceAllocationState = "released";
        }
      } else if (evidence.usdcSettled && evidence.destinationTxNormalized) {
        if (!evidence.sourceConfirmed && current.status === "queued") {
          throw new StoreError(
            "conflict",
            "Cannot settle transfer before source Unichain transaction is confirmed."
          );
        }
        nextStatus = "settled";
        auditType = "final_settlement";
        nextDestTxId = evidence.destinationTxNormalized;
        sourceConfirmedAt = sourceConfirmedAt ?? new Date().toISOString();
        destConfirmedAt = new Date().toISOString();
        nextRecoveryContext = {
          ...prevRecovery,
          lifecycleStage: "settled",
          recoveryNeeded: false,
          failureReason: null,
          settledAssetId: HEDERA_NETWORKS.mainnet.usdcAsset.identifier,
          settledAmount: evidence.usdcSettledAmount,
          explorerUrl: nextDestTxId.startsWith("0.0.") ? hashscan("mainnet", nextDestTxId) : null,
          settledAt: destConfirmedAt,
        };
        await finalizeOrReleaseAllocationsInTx(
          tx,
          workspaceId,
          current,
          evidence,
          nextRecoveryContext
        );
      } else if (
        (evidence.usdt0Arrived &&
          (evidence.destinationReverted || (!evidence.usdcAssociated && !evidence.autoAssociation))) ||
        (evidence.destinationReverted &&
          ["source_confirmed", "in_flight", "destination_confirmed"].includes(current.status))
      ) {
        // Hedera USDT0 arrived, but SaucerSwap V2 swap failed/reverted or recipient lacks USDC association!
        nextStatus = "reconciliation_required";
        auditType = "recovery_decision";
        sourceConfirmedAt = sourceConfirmedAt ?? new Date().toISOString();
        destConfirmedAt = destConfirmedAt ?? new Date().toISOString();
        const arrivedAmt = evidence.usdt0ArrivedAmount ?? expectedUsdt0Amount;
        const blockerReason =
          evidence.destinationRevertReason ??
          (!evidence.usdcAssociated && !evidence.autoAssociation
            ? `Hedera USDT0 (${USDT0_CONTRACTS.mainnet.hedera.tokenId}) arrived, but recipient ${current.recipientAddress} is not associated with Hedera USDC (${HEDERA_NETWORKS.mainnet.usdcAsset.identifier}).`
            : "Hedera USDT0 arrived, but destination SaucerSwap V2 swap failed.");

        const reassignedId = await reassignToHederaRecoveryInTx(
          tx,
          workspaceId,
          current,
          arrivedAmt,
          evidence.unichainPostTxBalance,
          nextRecoveryContext
        );
        if (reassignedId) nextAllocationId = reassignedId;

        nextDestTxId = evidence.destinationTxNormalized ?? nextDestTxId;
        nextRecoveryContext = {
          ...nextRecoveryContext,
          lifecycleStage: "recovery_needed",
          recoveryNeeded: true,
          failureReason: blockerReason,
          arrivedNetwork: "hedera-mainnet",
          arrivedTokenId: USDT0_CONTRACTS.mainnet.hedera.tokenId,
          arrivedTokenSymbol: "USDT0",
          arrivedAmount: arrivedAmt,
          recipientAccountId: current.recipientAddress,
          suggestedAction:
            !evidence.usdcAssociated && !evidence.autoAssociation
              ? "associate_usdc_and_swap_on_saucerswap_v2"
              : "associate_or_swap_on_saucerswap_v2",
          saucerswapV2SwapRouter: SAUCERSWAP_V2_MAINNET.swapRouter,
          saucerswapV2PoolFee: SAUCERSWAP_V2_POOL_FEE,
          recoveryExpectedUsdcOut: evidence.recoverySwapQuote?.amountOut.toString() ?? null,
          destinationCompatibility: {
            usdcAssociated: evidence.usdcAssociated,
            autoAssociation: evidence.autoAssociation,
          },
          detectedAt: new Date().toISOString(),
        };
      } else if (evidence.usdt0Arrived) {
        // Hedera USDT0 arrived at recipient; awaiting destination SaucerSwap V2 swap to USDC
        nextStatus = "destination_confirmed";
        sourceConfirmedAt = sourceConfirmedAt ?? new Date().toISOString();
        destConfirmedAt = destConfirmedAt ?? new Date().toISOString();
        const arrivedAmt = evidence.usdt0ArrivedAmount ?? expectedUsdt0Amount;
        const reassignedId = await reassignToHederaRecoveryInTx(
          tx,
          workspaceId,
          current,
          arrivedAmt,
          evidence.unichainPostTxBalance,
          nextRecoveryContext
        );
        if (reassignedId) nextAllocationId = reassignedId;
        nextRecoveryContext = {
          ...nextRecoveryContext,
          lifecycleStage: "destination_arrived",
          recoveryNeeded: false,
          arrivedNetwork: "hedera-mainnet",
          arrivedTokenId: USDT0_CONTRACTS.mainnet.hedera.tokenId,
          arrivedAmount: arrivedAmt,
          recoveryExpectedUsdcOut: evidence.recoverySwapQuote?.amountOut.toString() ?? null,
          suggestedAction: "execute_saucerswap_v2_swap",
        };
      } else if (evidence.sourceConfirmed || nextLzGuid) {
        if (current.status === "queued" && !nextSourceTxHash) {
          throw new StoreError(
            "conflict",
            "Cannot mark bridge in_flight before source transaction hash is recorded."
          );
        }
        sourceConfirmedAt = sourceConfirmedAt ?? new Date().toISOString();
        nextStatus = evidence.sourceConfirmed ? "in_flight" : "source_confirmed";
        nextRecoveryContext = {
          ...prevRecovery,
          lifecycleStage: nextStatus === "in_flight" ? "bridge_in_flight" : "source_confirmed",
          recoveryNeeded: false,
        };
      }
    } else if (action === "recover_destination_swap") {
      if (!["destination_confirmed", "reconciliation_required"].includes(current.status)) {
        throw new StoreError(
          "conflict",
          `Recovery swap is only valid from 'destination_confirmed' or 'reconciliation_required' (current: '${current.status}').`
        );
      }
      if (!evidence) {
        throw new StoreError("unavailable", "Hedera verification evidence unavailable.");
      }

      const arrivedAmt =
        evidence.usdt0ArrivedAmount ??
        (typeof prevRecovery.arrivedAmount === "string" ? prevRecovery.arrivedAmount : expectedUsdt0Amount);

      if (evidence.usdcSettled && evidence.destinationTxNormalized) {
        nextStatus = "settled";
        auditType = "final_settlement";
        nextDestTxId = evidence.destinationTxNormalized;
        destConfirmedAt = destConfirmedAt ?? new Date().toISOString();
        nextRecoveryContext = {
          ...prevRecovery,
          lifecycleStage: "settled",
          recoveryNeeded: false,
          failureReason: null,
          settledAssetId: HEDERA_NETWORKS.mainnet.usdcAsset.identifier,
          settledAmount: evidence.usdcSettledAmount,
          explorerUrl: nextDestTxId.startsWith("0.0.") ? hashscan("mainnet", nextDestTxId) : null,
          recoveredAt: new Date().toISOString(),
        };
        await finalizeOrReleaseAllocationsInTx(
          tx,
          workspaceId,
          current,
          evidence,
          nextRecoveryContext
        );
      } else {
        // Stay in reconciliation_required with refreshed SaucerSwap V2 recovery plan
        nextStatus = "reconciliation_required";
        auditType = "recovery_decision";
        const canSwap = evidence.usdcAssociated || evidence.autoAssociation;
        const recoveryQuote = evidence.recoverySwapQuote;
        const minRecoveryUsdc = recoveryQuote?.available
          ? ((recoveryQuote.amountOut * BigInt(9900)) / BPS).toString()
          : current.minAmountOut;
        const recipientEvm = evmAddress(current.recipientAddress) as `0x${string}`;
        const recoveryCalldata =
          canSwap && recoveryQuote?.available
            ? encodeFunctionData({
                abi: SAUCERSWAP_V2_ROUTER_ABI,
                functionName: "exactInput",
                args: [
                  {
                    path: encodePacked(
                      ["address", "uint24", "address"],
                      [
                        USDT0_CONTRACTS.mainnet.hedera.tokenEvm.toLowerCase() as `0x${string}`,
                        SAUCERSWAP_V2_POOL_FEE,
                        evmAddress(HEDERA_NETWORKS.mainnet.usdcAsset.identifier) as `0x${string}`,
                      ]
                    ),
                    recipient: recipientEvm,
                    deadline: BigInt(Math.floor(Date.now() / 1000) + 600),
                    amountIn: BigInt(arrivedAmt),
                    amountOutMinimum: BigInt(minRecoveryUsdc),
                  },
                ],
              })
            : null;

        nextRecoveryContext = {
          ...prevRecovery,
          lifecycleStage: "recovery_needed",
          recoveryNeeded: true,
          arrivedNetwork: "hedera-mainnet",
          arrivedTokenId: USDT0_CONTRACTS.mainnet.hedera.tokenId,
          arrivedTokenSymbol: "USDT0",
          arrivedAmount: arrivedAmt,
          failureReason:
            evidence.destinationRevertReason ??
            (!canSwap
              ? `Recipient ${current.recipientAddress} must associate Hedera USDC (${HEDERA_NETWORKS.mainnet.usdcAsset.identifier}) before SaucerSwap V2 recovery swap.`
              : (prevRecovery.failureReason as string | null) ??
                "Destination SaucerSwap V2 swap has not settled USDC yet; execute recovery swap."),
          suggestedAction: !canSwap
            ? "associate_usdc_and_swap_on_saucerswap_v2"
            : "associate_or_swap_on_saucerswap_v2",
          saucerswapV2SwapRouter: SAUCERSWAP_V2_MAINNET.swapRouter,
          saucerswapV2PoolFee: SAUCERSWAP_V2_POOL_FEE,
          recoveryExpectedUsdcOut: recoveryQuote?.amountOut.toString() ?? null,
          recoveryMinUsdcOut: minRecoveryUsdc,
          unsignedRecoverySwapTx: recoveryCalldata
            ? {
                network: "hedera-mainnet",
                to: evmAddress(SAUCERSWAP_V2_MAINNET.swapRouter),
                functionName: "exactInput",
                calldata: recoveryCalldata,
                valueWei: "0",
              }
            : null,
          updatedAt: new Date().toISOString(),
        };
      }
    }

    const { rows: updatedRows } = await tx.query<Row>(
      `update cross_chain_transfers set
         allocation_id = $3,
         lz_guid = $4,
         source_tx_hash = $5,
         destination_tx_id = $6,
         status = $7,
         recovery_context = $8,
         source_confirmed_at = $9,
         destination_confirmed_at = $10,
         updated_at = now()
       where workspace_id = $1 and id = $2
       returning *`,
      [
        workspaceId,
        validTransferId,
        nextAllocationId,
        nextLzGuid,
        nextSourceTxHash,
        nextDestTxId,
        nextStatus,
        JSON.stringify(nextRecoveryContext),
        sourceConfirmedAt,
        destConfirmedAt,
      ]
    );

    const updated = toCrossChainTransferView(updatedRows[0]);

    await appendAuditInTx(tx, workspaceId, {
      recordType: auditType,
      objectiveId: updated.objectiveId,
      payload: {
        crossChainTransferId: updated.id,
        action,
        previousStatus: current.status,
        nextStatus: updated.status,
        lzGuid: updated.lzGuid,
        sourceTxHash: updated.sourceTxHash,
        destinationTxId: updated.destinationTxId,
        recoveryContext: updated.recoveryContext,
      },
    });

    await tx.query(
      `insert into agent_events (workspace_id, objective_id, stage, event_type, entity_type, entity_id, detail)
       values ($1, $2, $3, $4, 'objective', $2, $5)`,
      [
        workspaceId,
        updated.objectiveId,
        updated.status === "reconciliation_required" ? "recover" : "execute",
        `cross_chain_transfer_${updated.status}`,
        JSON.stringify({
          transferId: updated.id,
          action,
          previousStatus: current.status,
          status: updated.status,
          failureReason: updated.failureReason,
        }),
      ]
    );

    return updated;
  });
}

async function reassignToHederaRecoveryInTx(
  tx: Tx,
  workspaceId: string,
  transfer: CrossChainTransferView,
  arrivedUsdt0Amount: string,
  unichainPostTxBalance: string | null,
  recoveryContext: Record<string, unknown>
): Promise<string | null> {
  const sourceAllocationId =
    (recoveryContext.sourceAllocationId as string | undefined) ?? transfer.allocationId;
  const existingHederaAllocId = recoveryContext.hederaRecoveryAllocationId as string | undefined;

  // Record fresh Unichain post-bridge snapshot if observed on-chain, then safely release source reservation
  if (
    sourceAllocationId &&
    unichainPostTxBalance !== null &&
    /^\d+$/.test(unichainPostTxBalance) &&
    recoveryContext.sourceAllocationState !== "released"
  ) {
    const sourceWalletId = recoveryContext.sourceWalletId as string | undefined;
    if (sourceWalletId) {
      await tx.query(
        `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, valuation_usd, source, observed_at)
         values ($1, $2, 'unichain-mainnet', $3, $4, null, 'rpc', now())`,
        [workspaceId, sourceWalletId, transfer.sourceToken, unichainPostTxBalance]
      );
      await tx.query(
        "update capital_allocations set state = 'released', updated_at = now() where id = $1 and state = 'reserved'",
        [sourceAllocationId]
      );
      recoveryContext.sourceAllocationState = "released";
    }
  }

  if (existingHederaAllocId) {
    return existingHederaAllocId;
  }

  // If recipient Hedera account is registered as a settlement/funding wallet, reserve arrived Hedera USDT0
  const hederaWallet = (
    await tx.query<Row>(
      `select id from wallets
       where workspace_id = $1 and network = 'hedera-mainnet' and address = $2
         and disabled_at is null and role in ('settlement', 'funding')
       limit 1`,
      [workspaceId, transfer.recipientAddress]
    )
  ).rows[0];

  if (!hederaWallet) {
    recoveryContext.hederaRecoveryAllocationId = null;
    recoveryContext.capitalReassignmentDetail =
      "Source capital remains protected until destination settlement or Unichain balance refresh.";
    return null;
  }

  await tx.query(
    `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, valuation_usd, source, observed_at)
     values ($1, $2, 'hedera-mainnet', $3, $4, null, 'mirror_node', now())`,
    [workspaceId, hederaWallet.id, USDT0_CONTRACTS.mainnet.hedera.tokenId, arrivedUsdt0Amount]
  );

  const hederaAllocation = await reserveInTx(tx, workspaceId, {
    walletId: hederaWallet.id as string,
    assetId: USDT0_CONTRACTS.mainnet.hedera.tokenId,
    amount: arrivedUsdt0Amount,
    objectiveId: transfer.objectiveId,
  });

  recoveryContext.hederaRecoveryAllocationId = hederaAllocation.id;
  recoveryContext.hederaRecoveryAllocationState = hederaAllocation.state;
  recoveryContext.capitalReassignmentDetail =
    `Reassigned arrived Hedera USDT0 (${arrivedUsdt0Amount}) into non-reusable allocation ${hederaAllocation.id}.`;

  // If source Unichain allocation wasn't already released via fresh Unichain RPC observation, note it stays reserved
  // or is safe to release only when a newer Unichain snapshot exists after source confirmation.
  if (sourceAllocationId && recoveryContext.sourceAllocationState !== "released") {
    const sourceWalletId = recoveryContext.sourceWalletId as string | undefined;
    if (sourceWalletId) {
      const freshAfter = (
        await tx.query<{ ok: boolean }>(
          `select exists(
             select 1 from asset_snapshots
             where wallet_id = $1 and asset_id = $2 and observed_at > $3
           ) as ok`,
          [sourceWalletId, transfer.sourceToken, transfer.sourceConfirmedAt ?? transfer.createdAt]
        )
      ).rows[0]?.ok;
      if (freshAfter) {
        await tx.query(
          "update capital_allocations set state = 'released', updated_at = now() where id = $1 and state = 'reserved'",
          [sourceAllocationId]
        );
        recoveryContext.sourceAllocationState = "released";
      }
    }
  }

  return hederaAllocation.id;
}

async function finalizeOrReleaseAllocationsInTx(
  tx: Tx,
  workspaceId: string,
  transfer: CrossChainTransferView,
  evidence: ExternalVerificationEvidence,
  recoveryContext: Record<string, unknown>
) {
  const sourceAllocationId =
    (recoveryContext.sourceAllocationId as string | undefined) ?? transfer.allocationId;
  const hederaAllocationId = recoveryContext.hederaRecoveryAllocationId as string | undefined;
  const targetState = transfer.executionId ? "finalized" : "released";

  if (sourceAllocationId) {
    if (
      evidence.unichainPostTxBalance !== null &&
      /^\d+$/.test(evidence.unichainPostTxBalance) &&
      typeof recoveryContext.sourceWalletId === "string"
    ) {
      await tx.query(
        `insert into asset_snapshots (workspace_id, wallet_id, network, asset_id, amount, valuation_usd, source, observed_at)
         values ($1, $2, 'unichain-mainnet', $3, $4, null, 'rpc', now())`,
        [workspaceId, recoveryContext.sourceWalletId, transfer.sourceToken, evidence.unichainPostTxBalance]
      );
    }
    await tx.query(
      "update capital_allocations set state = $2, updated_at = now() where id = $1 and state in ('reserved', 'committed', 'in_flight')",
      [sourceAllocationId, targetState]
    );
    recoveryContext.sourceAllocationState = targetState;
  }

  if (hederaAllocationId) {
    await tx.query(
      "update capital_allocations set state = $2, updated_at = now() where id = $1 and state in ('reserved', 'committed', 'in_flight')",
      [hederaAllocationId, targetState]
    );
    recoveryContext.hederaRecoveryAllocationState = targetState;
  }
}

export async function listCrossChainTransfers(
  db: Database,
  userId: string,
  workspaceId: string,
  opts?: { objectiveId?: string; limit?: number; offset?: number }
): Promise<CrossChainTransferView[]> {
  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, ALL_MEMBERS);
    const objectiveFilter = opts?.objectiveId ? requireUuid(opts.objectiveId, "objective") : null;
    const limit = Math.min(Math.max(opts?.limit ?? 50, 1), 100);
    const offset = Math.max(opts?.offset ?? 0, 0);
    const { rows } = await tx.query<Row>(
      `select * from cross_chain_transfers
       where workspace_id = $1 and ($2::uuid is null or objective_id = $2)
       order by created_at desc
       limit $3 offset $4`,
      [workspaceId, objectiveFilter, limit, offset]
    );
    return rows.map(toCrossChainTransferView);
  });
}

export async function getCrossChainTransfer(
  db: Database,
  userId: string,
  workspaceId: string,
  transferId: string
): Promise<CrossChainTransferView> {
  const validId = requireUuid(transferId, "cross-chain transfer");
  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, ALL_MEMBERS);
    const { rows } = await tx.query<Row>(
      "select * from cross_chain_transfers where workspace_id = $1 and id = $2",
      [workspaceId, validId]
    );
    if (!rows[0]) {
      throw new StoreError("not_found", "Cross-chain transfer not found in this workspace.");
    }
    return toCrossChainTransferView(rows[0]);
  });
}

export async function workspaceCrossChainOverview(
  db: Database,
  userId: string,
  workspaceId: string,
  opts?: { objectiveId?: string; limit?: number; offset?: number }
) {
  const { environment } = await transaction(db, userId, (tx) =>
    requireRole(tx, userId, workspaceId, ALL_MEMBERS)
  );
  const [capabilities, transfers] = await Promise.all([
    crossChainCapabilities(environment),
    listCrossChainTransfers(db, userId, workspaceId, opts),
  ]);
  return { environment, capabilities, transfers };
}

// Compile-time check ensuring exact conformance with CrossChainServiceContract
export const crossChainService: CrossChainServiceContract = {
  crossChainCapabilities,
  quoteCrossChainFunding,
};
