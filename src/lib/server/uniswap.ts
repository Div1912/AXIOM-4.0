import "server-only";
import { randomUUID } from "node:crypto";
import {
  createPublicClient,
  decodeEventLog,
  encodeAbiParameters,
  encodeFunctionData,
  erc20Abi,
  getAddress,
  http,
  isAddress,
  keccak256,
  maxUint160,
  maxUint256,
  parseAbi,
  TransactionReceiptNotFoundError,
  type Address,
  type Chain,
  type PublicClient,
} from "viem";
import { UNICHAIN_NETWORKS, UNICHAIN_PROTOCOL_CONTRACTS } from "@/lib/networks";
import { readServerConfig } from "@/lib/server/config";
import {
  MAX_PROVIDER_RESPONSE_BYTES,
  assertExternalHttpsUrl,
  parseExactBaseUnits,
  type UniswapServiceContract,
} from "@/lib/server/contracts";
import {
  StoreError,
  WRITERS,
  requireRole,
  requireUuid,
  toRecord,
  transaction,
  type Database,
  type Tx,
} from "@/lib/server/db";
import type { Capability, CapabilityStatus } from "@/lib/server/hedera";
import { appendAuditInTx, reserveInTx } from "@/lib/server/store";
import type { BaseUnits, FinancialPolicyRecord, UniswapQuoteResult } from "@/types/finance";
import type { UnichainEnvironment } from "@/types/onboarding";

// Uniswap V3/V4 + Trading API integration on Unichain (Sepolia 1301 & Mainnet 130).
// Every token quantity uses BigInt / exact base-unit strings; approvals are strictly bounded (never MaxUint256).

const ZERO = BigInt(0);
const BPS = BigInt(10_000);
const FEE_DENOM = BigInt(1_000_000);
const Q192 = BigInt(1) << BigInt(192);
const ZERO_ADDRESS: Address = "0x0000000000000000000000000000000000000000";
const RPC_TIMEOUT_MS = 8_000;
const TRADING_API_TIMEOUT_MS = 4_000;

export const UNICHAIN_FEE_TIERS = [100, 500, 3000] as const;
export const UNICHAIN_QUOTE_TTL_MS = 60_000;
export const UNISWAP_TRADING_API_URL = "https://trade-api.gateway.uniswap.org/v1/quote";

const V4_TICK_SPACING: Record<(typeof UNICHAIN_FEE_TIERS)[number], number> = {
  100: 1,
  500: 10,
  3000: 60,
};

const QUOTER_V2_ABI = parseAbi([
  "function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) external returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
  "function quoteExactOutputSingle((address tokenIn, address tokenOut, uint256 amount, uint24 fee, uint160 sqrtPriceLimitX96) params) external returns (uint256 amountIn, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
]);

const V3_FACTORY_ABI = parseAbi([
  "function getPool(address tokenA, address tokenB, uint24 fee) view returns (address pool)",
]);

const V3_POOL_ABI = parseAbi([
  "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)",
  "function token0() view returns (address)",
]);

const V4_STATE_VIEW_ABI = parseAbi([
  "function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)",
  "function getLiquidity(bytes32 poolId) view returns (uint128 liquidity)",
]);

const PERMIT2_ABI = parseAbi([
  "function allowance(address user, address token, address spender) view returns (uint160 amount, uint48 expiration, uint48 nonce)",
]);

const SWAP_ROUTER_02_ABI = parseAbi([
  "function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)",
  "function exactOutputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountOut, uint256 amountInMaximum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountIn)",
  "function multicall(uint256 deadline, bytes[] data) payable returns (bytes[] results)",
]);

const EVENT_LOGS_ABI = parseAbi([
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)",
  "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)",
]);

type Row = Record<string, unknown>;

export interface UnichainTokenInfo {
  symbol: "WETH" | "USDC" | "USDT0";
  address: `0x${string}`;
  decimals: number;
}

export interface UnichainTokenAccess {
  environment: UnichainEnvironment;
  owner: `0x${string}`;
  token: `0x${string}`;
  symbol: "WETH" | "USDC" | "USDT0";
  decimals: number;
  balance: BaseUnits;
  erc20Permit2Allowance: BaseUnits;
  erc20RouterAllowance: BaseUnits;
  permit2Allowance: {
    amount: BaseUnits;
    expiration: number;
    nonce: number;
    expired: boolean;
  };
  effectiveRouterAllowance: BaseUnits;
}

export interface V4PoolState {
  feeTier: number;
  tickSpacing: number;
  poolId: `0x${string}`;
  initialized: boolean;
  sqrtPriceX96: string;
  tick: number;
  lpFee: number;
  liquidity: string;
}

export interface V4PoolCheckResult {
  checked: boolean;
  poolManager: `0x${string}` | null;
  stateView: `0x${string}` | null;
  pools: V4PoolState[];
  detail: string;
}

export interface FeeTierQuoteEntry {
  feeTier: number;
  pool: `0x${string}` | null;
  amountIn: BaseUnits;
  amountOut: BaseUnits;
  gasEstimate: BaseUnits;
  executable: boolean;
}

export interface UnichainQuoteResult extends UniswapQuoteResult {
  v4PoolChecked: boolean;
  v4PoolStatus: V4PoolCheckResult;
  feeTierQuotes: FeeTierQuoteEntry[];
  tradingApi: {
    enabled: boolean;
    used: boolean;
    routing: string | null;
    permitData: Record<string, unknown> | null;
    fallbackReason: string | null;
  };
  deadline: number;
}

export interface PrepareUniswapSwapInput {
  environment: UnichainEnvironment;
  tokenIn: string;
  tokenOut: string;
  amountIn?: string;
  amountOut?: string;
  slippageBps: number;
  sender: string;
  recipient?: string;
  objectiveId?: string;
  walletId?: string;
  approvalMode?: "erc20" | "permit2";
  deadlineSeconds?: number;
}

export interface BoundedApprovalTx {
  to: `0x${string}`;
  data: `0x${string}`;
  value: "0";
  chainId: 1301 | 130;
  spender: `0x${string}`;
  amount: BaseUnits;
}

export interface Permit2TypedDataMetadata {
  domain: {
    name: "Permit2";
    chainId: 1301 | 130;
    verifyingContract: `0x${string}`;
  };
  types: {
    PermitDetails: [
      { name: "token"; type: "address" },
      { name: "amount"; type: "uint160" },
      { name: "expiration"; type: "uint48" },
      { name: "nonce"; type: "uint48" },
    ];
    PermitSingle: [
      { name: "details"; type: "PermitDetails" },
      { name: "spender"; type: "address" },
      { name: "sigDeadline"; type: "uint256" },
    ];
  };
  primaryType: "PermitSingle";
  message: {
    details: {
      token: `0x${string}`;
      amount: BaseUnits;
      expiration: string;
      nonce: string;
    };
    spender: `0x${string}`;
    sigDeadline: string;
  };
}

export interface PreparedUniswapSwap {
  preparedId: string;
  environment: UnichainEnvironment;
  quote: UnichainQuoteResult;
  approvalRequired: boolean;
  approvalMode: "erc20" | "permit2";
  boundedApprovalTx?: BoundedApprovalTx;
  permit2TypedData?: Permit2TypedDataMetadata;
  swapTx: {
    to: `0x${string}`;
    data: `0x${string}`;
    value: BaseUnits;
    chainId: 1301 | 130;
    deadline: number;
    innerMethod: "exactInputSingle" | "exactOutputSingle";
    innerData: `0x${string}`;
  };
  senderBalance: BaseUnits;
  balanceSufficient: boolean;
  allocationId: string | null;
  auditRecordId: string;
  expiresAt: string;
}

export interface VerifyUniswapReceiptInput {
  preparedId?: string;
  txHash: string;
  environment: UnichainEnvironment;
  expectedRecipient?: string;
}

export interface VerifiedUniswapReceipt {
  txHash: `0x${string}`;
  environment: UnichainEnvironment;
  preparedId: string | null;
  status: "pending" | "reverted" | "mismatch" | "settled";
  verified: boolean;
  reason: string;
  blockNumber: string | null;
  gasUsed: string | null;
  effectiveGasPrice: string | null;
  feeWei: string | null;
  from: `0x${string}` | null;
  to: `0x${string}` | null;
  receivedAmount: BaseUnits | null;
  spentAmount: BaseUnits | null;
  transferLogs: Array<{ token: `0x${string}`; from: `0x${string}`; to: `0x${string}`; value: BaseUnits }>;
  swapLogs: Array<{ pool: `0x${string}`; sender: `0x${string}`; recipient?: `0x${string}`; amount0: string; amount1: string }>;
  checks: Array<{ check: string; passed: boolean; detail: string }>;
  explorerUrl: string;
  auditRecordId: string;
}

const ceilDiv = (a: bigint, b: bigint) => (a + b - BigInt(1)) / b;
const isZeroAddress = (addr: string) => /^0x0{40}$/i.test(addr);

export function assertUnichainEnvironment(env: string): UnichainEnvironment {
  if (env === "unichain-sepolia" || env === "unichain-mainnet") return env;
  throw new StoreError("invalid", "Environment must be unichain-sepolia or unichain-mainnet.");
}

export function unichainEnvironmentFromWorkspace(env: string): UnichainEnvironment {
  return env === "mainnet" ? "unichain-mainnet" : "unichain-sepolia";
}

function assertUnichainRpcSyntax(rawUrl: string, env: UnichainEnvironment): string {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new StoreError("invalid", `Configured RPC URL for ${env} is invalid.`);
  }
  if (url.protocol !== "https:") {
    throw new StoreError("invalid", `Configured RPC URL for ${env} must use HTTPS.`);
  }
  if (url.username || url.password) {
    throw new StoreError("invalid", `Configured RPC URL for ${env} must not contain credentials.`);
  }
  const bareHost = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (
    !bareHost ||
    bareHost === "localhost" ||
    bareHost.endsWith(".localhost") ||
    bareHost.endsWith(".local") ||
    bareHost.endsWith(".internal") ||
    bareHost.endsWith(".arpa") ||
    /^\d+$/.test(bareHost) ||
    /^0x[0-9a-f]+$/i.test(bareHost) ||
    /^\d{1,3}(?:\.\d{1,3}){3}$/.test(bareHost) ||
    bareHost.includes(":")
  ) {
    throw new StoreError(
      "forbidden",
      `Configured RPC URL for ${env} targets an internal or direct-IP host blocked by SSRF protection.`
    );
  }
  return url.toString();
}

export function resolveUnichainRpcUrl(env: UnichainEnvironment): string {
  assertUnichainEnvironment(env);
  const specific =
    env === "unichain-mainnet"
      ? process.env.UNICHAIN_MAINNET_RPC_URL?.trim()
      : process.env.UNICHAIN_SEPOLIA_RPC_URL?.trim();
  if (specific) {
    return assertUnichainRpcSyntax(specific, env);
  }
  const cfg = readServerConfig().unichain;
  if (cfg.network === env && process.env.UNICHAIN_RPC_URL?.trim()) {
    return assertUnichainRpcSyntax(cfg.rpcUrl, env);
  }
  return assertUnichainRpcSyntax(UNICHAIN_NETWORKS[env].rpcOrMirrorUrl, env);
}

async function validatedUnichainClient(env: UnichainEnvironment): Promise<PublicClient> {
  const net = UNICHAIN_NETWORKS[env];
  const rawRpcUrl = resolveUnichainRpcUrl(env);
  const validated = await assertExternalHttpsUrl(rawRpcUrl);
  const rpcUrl = validated.toString();
  const chain: Chain = {
    id: net.numericChainId!,
    name: net.name,
    nativeCurrency: net.nativeCurrency,
    rpcUrls: { default: { http: [rpcUrl] } },
  };
  return createPublicClient({
    chain,
    transport: http(rpcUrl, {
      timeout: RPC_TIMEOUT_MS,
      retryCount: 0,
      batch: { wait: 10 },
      fetchOptions: { redirect: "manual" },
      onFetchResponse: async (res) => {
        if (res.status >= 300 && res.status < 400) {
          await res.body?.cancel().catch(() => {});
          throw new StoreError(
            "forbidden",
            "HTTP redirects from external Unichain RPC endpoints are blocked by SSRF policy."
          );
        }
      },
    }),
  });
}

export function getAllowlistedUnichainTokens(env: UnichainEnvironment): UnichainTokenInfo[] {
  assertUnichainEnvironment(env);
  const c = UNICHAIN_PROTOCOL_CONTRACTS[env];
  const tokens: UnichainTokenInfo[] = [
    { symbol: "WETH", address: c.weth.toLowerCase() as `0x${string}`, decimals: 18 },
    { symbol: "USDC", address: c.usdc.toLowerCase() as `0x${string}`, decimals: 6 },
  ];
  if (c.usdt0) {
    tokens.push({ symbol: "USDT0", address: c.usdt0.toLowerCase() as `0x${string}`, decimals: 6 });
  }
  return tokens;
}

export function resolveAllowlistedToken(env: UnichainEnvironment, rawAddress: string, label = "token"): UnichainTokenInfo {
  const trimmed = rawAddress.trim();
  if (!isAddress(trimmed, { strict: false })) {
    throw new StoreError("invalid", `${label} must be a valid 0x EVM token address.`);
  }
  const lower = trimmed.toLowerCase();
  const match = getAllowlistedUnichainTokens(env).find((t) => t.address === lower);
  if (!match) {
    throw new StoreError("invalid", `${label} (${trimmed}) is not in the allowlisted ${env} token set.`);
  }
  return match;
}

function normalizeEvmAddress(raw: string, label = "address"): `0x${string}` {
  const trimmed = raw.trim();
  if (!isAddress(trimmed, { strict: false })) {
    throw new StoreError("invalid", `${label} must be a valid 0x EVM address.`);
  }
  return getAddress(trimmed) as `0x${string}`;
}

async function hasContractCode(client: PublicClient, address: `0x${string}` | null): Promise<boolean> {
  if (!address) return false;
  const code = await client.getCode({ address }).catch(() => null);
  return Boolean(code && code !== "0x" && code.length > 2);
}

/** Live Unichain RPC, protocol contract deployment, and Trading API capability assessment. */
export async function unichainCapabilities(env: UnichainEnvironment): Promise<Capability[]> {
  assertUnichainEnvironment(env);
  const contracts = UNICHAIN_PROTOCOL_CONTRACTS[env];
  const tokens = getAllowlistedUnichainTokens(env);
  const assets = tokens.map((t) => t.symbol);
  const apiKey = process.env.UNISWAP_API_KEY?.trim() || "";
  const client = await validatedUnichainClient(env);

  const [chainRes, p2, sr, q2, pm, sv] = await Promise.all([
    client.getChainId().catch(() => null),
    hasContractCode(client, contracts.permit2),
    hasContractCode(client, contracts.swapRouter02),
    hasContractCode(client, contracts.quoterV2),
    hasContractCode(client, contracts.v4PoolManager),
    hasContractCode(client, contracts.v4StateView),
  ]);
  const rpcUp = chainRes === contracts.chainId;
  const permit2Up = rpcUp && p2;
  const swapRouterUp = rpcUp && sr;
  const quoterUp = rpcUp && q2;
  const v4PoolManagerUp = rpcUp && pm;
  const v4StateViewUp = rpcUp && sv;

  const base = {
    networks: [env] as UnichainEnvironment[],
    assets,
    credentials: [] as string[],
    signing: "none" as const,
    mutation: false,
  };

  const v4Status: CapabilityStatus =
    !contracts.v4PoolManager || !contracts.v4StateView
      ? "unsupported"
      : !rpcUp
        ? "unverified"
        : v4PoolManagerUp && v4StateViewUp
          ? "available"
          : "unavailable";

  return [
    {
      ...base,
      id: "unichain.rpc",
      inputs: ["environment"],
      verification: `eth_chainId === ${contracts.chainId} against ${UNICHAIN_NETWORKS[env].name}`,
      limitations: "Read-only RPC check.",
      status: rpcUp ? "available" : "unavailable",
      detail: rpcUp ? `Unichain RPC responded for chain ${contracts.chainId}.` : `Unichain RPC for ${env} is unreachable or returned wrong chain ID.`,
    },
    {
      ...base,
      id: "unichain.token_access",
      inputs: ["owner", "tokenAddress"],
      verification: "ERC-20 balanceOf / allowance and Permit2 allowance(owner, token, swapRouter02)",
      limitations: "Inspects allowlisted ERC-20 tokens only.",
      status: rpcUp && permit2Up ? "available" : "unavailable",
      detail: rpcUp && permit2Up ? "ERC-20 and Permit2 contract state readable." : "RPC or Permit2 contract unavailable.",
    },
    {
      ...base,
      id: "uniswap.v3.quote",
      inputs: ["tokenIn", "tokenOut", "amountIn | amountOut", "slippageBps"],
      verification: "QuoterV2 quoteExactInputSingle / quoteExactOutputSingle across fee tiers [100, 500, 3000]",
      limitations: "Quotes expire after 60 s; execution uses bounded SwapRouter02 calldata.",
      status: rpcUp && quoterUp ? "available" : "unavailable",
      detail: rpcUp && quoterUp ? `QuoterV2 deployed at ${contracts.quoterV2}.` : "QuoterV2 unavailable on configured RPC.",
    },
    {
      ...base,
      id: "uniswap.v4.state",
      inputs: ["tokenIn", "tokenOut"],
      verification: "V4 PoolManager and StateView getSlot0 / getLiquidity",
      limitations: env === "unichain-sepolia" ? "V4 PoolManager/StateView addresses are not configured on unichain-sepolia." : "Read-only V4 pool state verification.",
      status: v4Status,
      detail:
        v4Status === "unsupported"
          ? "Uniswap V4 PoolManager/StateView are not configured on unichain-sepolia."
          : v4Status === "available"
            ? `V4 PoolManager (${contracts.v4PoolManager}) and StateView (${contracts.v4StateView}) verified.`
            : "V4 PoolManager/StateView unreachable or missing bytecode.",
    },
    {
      ...base,
      id: "uniswap.trading_api",
      inputs: ["tokenIn", "tokenOut", "amount", "swapper"],
      credentials: ["UNISWAP_API_KEY"],
      verification: "Uniswap Trading API /v1/quote verified with on-chain QuoterV2 fallback",
      limitations: "Falls back transparently to on-chain QuoterV2 when key is missing or API fails.",
      status: apiKey ? "configured" : "unavailable",
      detail: apiKey ? "UNISWAP_API_KEY configured; Trading API active with QuoterV2 verification/fallback." : "UNISWAP_API_KEY not set; on-chain QuoterV2 fallback active.",
    },
    {
      ...base,
      id: "uniswap.swap.prepare",
      inputs: ["tokenIn", "tokenOut", "amountIn | amountOut", "slippageBps", "sender"],
      signing: "wallet",
      mutation: true,
      verification: "Fresh quote + policy validation + bounded ERC-20/Permit2 approval + SwapRouter02 multicall(deadline, ...)",
      limitations: "Non-custodial only: builds unsigned calldata for connected user wallet signature.",
      status: rpcUp && swapRouterUp && permit2Up && quoterUp ? "available" : "unavailable",
      detail: rpcUp && swapRouterUp && permit2Up && quoterUp ? `SwapRouter02 ready at ${contracts.swapRouter02}.` : "SwapRouter02, Permit2, or QuoterV2 unavailable.",
    },
    {
      ...base,
      id: "unichain.transaction.verify",
      inputs: ["txHash", "preparedId?"],
      verification: "eth_getTransactionReceipt and decoded Transfer/Swap logs",
      limitations: "Classifies pending, reverted, mismatch, or settled strictly from live RPC receipts.",
      status: rpcUp ? "available" : "unavailable",
      detail: rpcUp ? "Live Unichain receipt verification available." : "Unichain RPC unavailable.",
    },
  ];
}

/** Reads ERC-20 balance, ERC-20 allowances (to Permit2 & SwapRouter02), and Permit2 allowance (owner -> token -> SwapRouter02). */
export async function inspectUnichainTokenAccess(
  environment: UnichainEnvironment,
  owner: string,
  tokenAddress: string
): Promise<UnichainTokenAccess> {
  return inspectTokenAccessWithClient(await validatedUnichainClient(environment), environment, owner, tokenAddress);
}

async function inspectTokenAccessWithClient(
  client: PublicClient,
  environment: UnichainEnvironment,
  owner: string,
  tokenAddress: string
): Promise<UnichainTokenAccess> {
  assertUnichainEnvironment(environment);
  const ownerAddr = normalizeEvmAddress(owner, "owner");
  const tokenInfo = resolveAllowlistedToken(environment, tokenAddress, "tokenAddress");
  const tokenAddr = getAddress(tokenInfo.address) as `0x${string}`;
  const contracts = UNICHAIN_PROTOCOL_CONTRACTS[environment];

  const [balance, erc20Permit2Allowance, erc20RouterAllowance, permit2Raw] = await Promise.all([
    client.readContract({ address: tokenAddr, abi: erc20Abi, functionName: "balanceOf", args: [ownerAddr] }),
    client.readContract({ address: tokenAddr, abi: erc20Abi, functionName: "allowance", args: [ownerAddr, contracts.permit2] }),
    client.readContract({ address: tokenAddr, abi: erc20Abi, functionName: "allowance", args: [ownerAddr, contracts.swapRouter02] }),
    client
      .readContract({
        address: contracts.permit2,
        abi: PERMIT2_ABI,
        functionName: "allowance",
        args: [ownerAddr, tokenAddr, contracts.swapRouter02],
      })
      .catch(() => [ZERO, 0, 0] as const),
  ]).catch(() => {
    throw new StoreError("unavailable", `Unable to read token access state on ${environment}.`);
  });

  const p2Amount = BigInt(permit2Raw[0]);
  const p2Expiration = Number(permit2Raw[1]);
  const p2Nonce = Number(permit2Raw[2]);
  const nowSec = Math.floor(Date.now() / 1000);
  const p2Expired = p2Expiration === 0 || p2Expiration <= nowSec;
  const activeP2 = p2Expired ? ZERO : p2Amount < erc20Permit2Allowance ? p2Amount : erc20Permit2Allowance;
  const effective = erc20RouterAllowance > activeP2 ? erc20RouterAllowance : activeP2;

  return {
    environment,
    owner: ownerAddr.toLowerCase() as `0x${string}`,
    token: tokenInfo.address,
    symbol: tokenInfo.symbol,
    decimals: tokenInfo.decimals,
    balance: balance.toString(),
    erc20Permit2Allowance: erc20Permit2Allowance.toString(),
    erc20RouterAllowance: erc20RouterAllowance.toString(),
    permit2Allowance: {
      amount: p2Amount.toString(),
      expiration: p2Expiration,
      nonce: p2Nonce,
      expired: p2Expired,
    },
    effectiveRouterAllowance: effective.toString(),
  };
}

function computeV4PoolId(tokenA: Address, tokenB: Address, feeTier: number, tickSpacing: number): `0x${string}` {
  const [c0, c1] = tokenA.toLowerCase() < tokenB.toLowerCase() ? [tokenA, tokenB] : [tokenB, tokenA];
  return keccak256(
    encodeAbiParameters(
      [
        { type: "address" },
        { type: "address" },
        { type: "uint24" },
        { type: "int24" },
        { type: "address" },
      ],
      [c0, c1, feeTier, tickSpacing, ZERO_ADDRESS]
    )
  );
}

async function checkV4PoolState(
  client: PublicClient,
  env: UnichainEnvironment,
  tokenIn: Address,
  tokenOut: Address
): Promise<V4PoolCheckResult> {
  const contracts = UNICHAIN_PROTOCOL_CONTRACTS[env];
  if (!contracts.v4PoolManager || !contracts.v4StateView) {
    return {
      checked: false,
      poolManager: null,
      stateView: null,
      pools: [],
      detail: `Uniswap V4 PoolManager/StateView are not configured on ${env}.`,
    };
  }

  const results: V4PoolState[] = [];
  let anyReadSucceeded = false;

  for (const feeTier of UNICHAIN_FEE_TIERS) {
    const tickSpacing = V4_TICK_SPACING[feeTier];
    const poolId = computeV4PoolId(tokenIn, tokenOut, feeTier, tickSpacing);
    try {
      const [slot0, liquidity] = await Promise.all([
        client.readContract({
          address: contracts.v4StateView,
          abi: V4_STATE_VIEW_ABI,
          functionName: "getSlot0",
          args: [poolId],
        }),
        client.readContract({
          address: contracts.v4StateView,
          abi: V4_STATE_VIEW_ABI,
          functionName: "getLiquidity",
          args: [poolId],
        }),
      ]);
      anyReadSucceeded = true;
      results.push({
        feeTier,
        tickSpacing,
        poolId,
        initialized: BigInt(slot0[0]) > ZERO,
        sqrtPriceX96: BigInt(slot0[0]).toString(),
        tick: Number(slot0[1]),
        lpFee: Number(slot0[3]),
        liquidity: BigInt(liquidity).toString(),
      });
    } catch {
      // Pool check failed for this tier; continue checking remaining tiers.
    }
  }

  return {
    checked: anyReadSucceeded,
    poolManager: contracts.v4PoolManager,
    stateView: contracts.v4StateView,
    pools: results,
    detail: anyReadSucceeded
      ? `V4 StateView checked ${results.length} pool keys (${results.filter((p) => BigInt(p.liquidity) > ZERO).length} with active liquidity).`
      : "V4 StateView on-chain check failed.",
  };
}

interface TradingApiQuoteOutcome {
  used: boolean;
  routing: string | null;
  amountIn: bigint | null;
  amountOut: bigint | null;
  estimatedGas: bigint | null;
  permitData: Record<string, unknown> | null;
  fallbackReason: string | null;
}

async function fetchBoundedJson(url: URL, init: RequestInit, maxBytes: number): Promise<unknown> {
  const res = await fetch(url, {
    ...init,
    redirect: "manual",
    signal: init.signal ?? AbortSignal.timeout(TRADING_API_TIMEOUT_MS),
  });
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel().catch(() => {});
    throw new StoreError("forbidden", "HTTP redirects from external Uniswap API endpoints are blocked by SSRF policy.");
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const len = res.headers.get("content-length");
  if (len && Number(len) > maxBytes) {
    throw new Error("Response exceeded maximum allowed size.");
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.byteLength > maxBytes) {
    throw new Error("Response exceeded maximum allowed size.");
  }
  return JSON.parse(buf.toString("utf8"));
}

async function queryUniswapTradingApi(params: {
  chainId: number;
  tokenIn: `0x${string}`;
  tokenOut: `0x${string}`;
  amount: string;
  mode: "exact_input" | "exact_output";
  swapper: `0x${string}`;
  slippageBps: number;
}): Promise<TradingApiQuoteOutcome> {
  const apiKey = process.env.UNISWAP_API_KEY?.trim();
  if (!apiKey) {
    return { used: false, routing: null, amountIn: null, amountOut: null, estimatedGas: null, permitData: null, fallbackReason: null };
  }

  try {
    const validatedUrl = await assertExternalHttpsUrl(UNISWAP_TRADING_API_URL);
    const data = (await fetchBoundedJson(
      validatedUrl,
      {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          "x-api-key": apiKey,
        },
        body: JSON.stringify({
          tokenInChainId: params.chainId,
          tokenOutChainId: params.chainId,
          tokenIn: params.tokenIn,
          tokenOut: params.tokenOut,
          amount: params.amount,
          type: params.mode === "exact_input" ? "EXACT_INPUT" : "EXACT_OUTPUT",
          swapper: params.swapper,
          slippageTolerance: params.slippageBps / 100,
          protocols: ["V3", "V4"],
        }),
        signal: AbortSignal.timeout(TRADING_API_TIMEOUT_MS),
      },
      MAX_PROVIDER_RESPONSE_BYTES
    )) as Record<string, unknown>;

    const routing = typeof data.routing === "string" ? data.routing : null;
    const quoteObj = data.quote && typeof data.quote === "object" ? (data.quote as Record<string, unknown>) : null;
    const inputObj = quoteObj?.input && typeof quoteObj.input === "object" ? (quoteObj.input as Record<string, unknown>) : null;
    const outputObj = quoteObj?.output && typeof quoteObj.output === "object" ? (quoteObj.output as Record<string, unknown>) : null;

    const rawIn = typeof inputObj?.amount === "string" && /^\d+$/.test(inputObj.amount) ? BigInt(inputObj.amount) : null;
    const rawOut = typeof outputObj?.amount === "string" && /^\d+$/.test(outputObj.amount) ? BigInt(outputObj.amount) : null;
    const rawGas =
      typeof quoteObj?.gasUseEstimate === "string" && /^\d+$/.test(quoteObj.gasUseEstimate)
        ? BigInt(quoteObj.gasUseEstimate)
        : null;
    const permitData =
      data.permitData && typeof data.permitData === "object" && !Array.isArray(data.permitData)
        ? (data.permitData as Record<string, unknown>)
        : null;

    if (!routing || !rawIn || !rawOut || rawIn <= ZERO || rawOut <= ZERO) {
      return {
        used: false,
        routing,
        amountIn: null,
        amountOut: null,
        estimatedGas: null,
        permitData,
        fallbackReason: "Trading API returned incomplete quote fields; falling back to on-chain QuoterV2.",
      };
    }

    return {
      used: true,
      routing,
      amountIn: rawIn,
      amountOut: rawOut,
      estimatedGas: rawGas,
      permitData,
      fallbackReason: null,
    };
  } catch (err) {
    return {
      used: false,
      routing: null,
      amountIn: null,
      amountOut: null,
      estimatedGas: null,
      permitData: null,
      fallbackReason: err instanceof Error ? `Trading API unavailable (${err.message}); using on-chain QuoterV2.` : "Trading API unavailable; using on-chain QuoterV2.",
    };
  }
}

function computeV3PriceImpactBps(params: {
  sqrtPriceX96: bigint;
  tokenIn: `0x${string}`;
  tokenOut: `0x${string}`;
  amountIn: bigint;
  expectedOut: bigint;
  feeTier: number;
}): number {
  if (params.sqrtPriceX96 <= ZERO || params.amountIn <= ZERO || params.expectedOut <= ZERO) return 0;
  const priceX192 = params.sqrtPriceX96 * params.sqrtPriceX96;
  if (priceX192 <= ZERO) return 0;
  const tokenInIsToken0 = params.tokenIn.toLowerCase() < params.tokenOut.toLowerCase();
  const grossSpotOut = tokenInIsToken0
    ? (params.amountIn * priceX192) / Q192
    : (params.amountIn * Q192) / priceX192;
  const netSpotOut = (grossSpotOut * (FEE_DENOM - BigInt(params.feeTier))) / FEE_DENOM;
  if (netSpotOut <= ZERO || params.expectedOut >= netSpotOut) return 0;
  const impact = ((netSpotOut - params.expectedOut) * BPS) / netSpotOut;
  return Number(impact > BPS ? BPS : impact);
}

function encodeSwapRouter02Multicall(params: {
  mode: "exact_input" | "exact_output";
  tokenIn: Address;
  tokenOut: Address;
  feeTier: number;
  recipient: Address;
  amountIn: bigint;
  amountOut: bigint;
  minOut: bigint;
  maxAmountIn: bigint;
  deadline: number;
}) {
  const innerMethod = params.mode === "exact_input" ? "exactInputSingle" : "exactOutputSingle";
  const innerData =
    params.mode === "exact_input"
      ? encodeFunctionData({
          abi: SWAP_ROUTER_02_ABI,
          functionName: "exactInputSingle",
          args: [
            {
              tokenIn: params.tokenIn,
              tokenOut: params.tokenOut,
              fee: params.feeTier,
              recipient: params.recipient,
              amountIn: params.amountIn,
              amountOutMinimum: params.minOut,
              sqrtPriceLimitX96: ZERO,
            },
          ],
        })
      : encodeFunctionData({
          abi: SWAP_ROUTER_02_ABI,
          functionName: "exactOutputSingle",
          args: [
            {
              tokenIn: params.tokenIn,
              tokenOut: params.tokenOut,
              fee: params.feeTier,
              recipient: params.recipient,
              amountOut: params.amountOut,
              amountInMaximum: params.maxAmountIn,
              sqrtPriceLimitX96: ZERO,
            },
          ],
        });

  const multicallData = encodeFunctionData({
    abi: SWAP_ROUTER_02_ABI,
    functionName: "multicall",
    args: [BigInt(params.deadline), [innerData]],
  });

  return { innerMethod, innerData, multicallData } as const;
}

/**
 * Quotes an allowlisted Unichain token swap using Trading API (when UNISWAP_API_KEY is configured)
 * verified/backed by live on-chain V3 QuoterV2 ([100, 500, 3000]) and V4 PoolManager/StateView checks.
 */
export async function quoteUnichainSwap(input: {
  environment: UnichainEnvironment;
  tokenIn: string;
  tokenOut: string;
  amountIn?: string;
  amountOut?: string;
  slippageBps: number;
  sender: string;
  recipient?: string;
}): Promise<UnichainQuoteResult> {
  const env = assertUnichainEnvironment(input.environment);
  const contracts = UNICHAIN_PROTOCOL_CONTRACTS[env];
  const tokenInInfo = resolveAllowlistedToken(env, input.tokenIn, "tokenIn");
  const tokenOutInfo = resolveAllowlistedToken(env, input.tokenOut, "tokenOut");
  if (tokenInInfo.address === tokenOutInfo.address) {
    throw new StoreError("invalid", "tokenIn and tokenOut must be different allowlisted assets.");
  }

  if (!Number.isInteger(input.slippageBps) || input.slippageBps < 0 || input.slippageBps > 1000) {
    throw new StoreError("invalid", "slippageBps must be an integer between 0 and 1000.");
  }
  if ((input.amountIn === undefined) === (input.amountOut === undefined)) {
    throw new StoreError("invalid", "Provide exactly one of amountIn or amountOut.");
  }

  const mode = input.amountIn !== undefined ? "exact_input" : "exact_output";
  const exactStr = parseExactBaseUnits(mode === "exact_input" ? input.amountIn : input.amountOut, mode === "exact_input" ? "amountIn" : "amountOut", false);
  const exactAmount = BigInt(exactStr);

  const senderAddr = normalizeEvmAddress(input.sender, "sender");
  const recipientAddr = normalizeEvmAddress(input.recipient ?? input.sender, "recipient");
  const tokenInAddr = getAddress(tokenInInfo.address) as `0x${string}`;
  const tokenOutAddr = getAddress(tokenOutInfo.address) as `0x${string}`;
  const client = await validatedUnichainClient(env);

  const tradingApiPromise = queryUniswapTradingApi({
    chainId: contracts.chainId,
    tokenIn: tokenInInfo.address,
    tokenOut: tokenOutInfo.address,
    amount: exactStr,
    mode,
    swapper: senderAddr.toLowerCase() as `0x${string}`,
    slippageBps: input.slippageBps,
  });

  const v4Promise = checkV4PoolState(client, env, tokenInAddr, tokenOutAddr);
  const accessPromise = inspectTokenAccessWithClient(client, env, senderAddr, tokenInInfo.address);
  const gasPricePromise = client.getGasPrice().catch(() => null);

  // Query all three V3 fee tiers [100, 500, 3000] against QuoterV2 and V3Factory.
  const feeTierResults = await Promise.all(
    UNICHAIN_FEE_TIERS.map(async (feeTier): Promise<FeeTierQuoteEntry> => {
      try {
        const [poolRaw, sim] = await Promise.all([
          client
            .readContract({
              address: contracts.v3Factory,
              abi: V3_FACTORY_ABI,
              functionName: "getPool",
              args: [tokenInAddr, tokenOutAddr, feeTier],
            })
            .catch(() => ZERO_ADDRESS),
          mode === "exact_input"
            ? client.simulateContract({
                address: contracts.quoterV2,
                abi: QUOTER_V2_ABI,
                functionName: "quoteExactInputSingle",
                args: [
                  {
                    tokenIn: tokenInAddr,
                    tokenOut: tokenOutAddr,
                    amountIn: exactAmount,
                    fee: feeTier,
                    sqrtPriceLimitX96: ZERO,
                  },
                ],
              })
            : client.simulateContract({
                address: contracts.quoterV2,
                abi: QUOTER_V2_ABI,
                functionName: "quoteExactOutputSingle",
                args: [
                  {
                    tokenIn: tokenInAddr,
                    tokenOut: tokenOutAddr,
                    amount: exactAmount,
                    fee: feeTier,
                    sqrtPriceLimitX96: ZERO,
                  },
                ],
              }),
        ]);

        const quotedAmount = BigInt(sim.result[0]);
        const gasEst = BigInt(sim.result[3]);
        const pool = isZeroAddress(poolRaw) ? null : (poolRaw.toLowerCase() as `0x${string}`);
        const amountIn = mode === "exact_input" ? exactAmount : quotedAmount;
        const amountOut = mode === "exact_input" ? quotedAmount : exactAmount;

        return {
          feeTier,
          pool,
          amountIn: amountIn.toString(),
          amountOut: amountOut.toString(),
          gasEstimate: gasEst.toString(),
          executable: amountIn > ZERO && amountOut > ZERO,
        };
      } catch {
        return {
          feeTier,
          pool: null,
          amountIn: "0",
          amountOut: "0",
          gasEstimate: "0",
          executable: false,
        };
      }
    })
  );

  const [tradingApi, v4PoolStatus, access, gasPriceWei] = await Promise.all([
    tradingApiPromise,
    v4Promise,
    accessPromise,
    gasPricePromise,
  ]);

  if (gasPriceWei === null || gasPriceWei <= ZERO) {
    throw new StoreError("unavailable", `Unable to fetch live gas price on ${env}.`);
  }

  const executableTiers = feeTierResults.filter((t) => t.executable);
  if (executableTiers.length === 0) {
    throw new StoreError("conflict", `No executable Uniswap V3 pool found for ${tokenInInfo.symbol}/${tokenOutInfo.symbol} on ${env}.`);
  }

  const bestTier = executableTiers.reduce((best, curr) => {
    if (mode === "exact_input") {
      const bOut = BigInt(best.amountOut);
      const cOut = BigInt(curr.amountOut);
      if (cOut > bOut) return curr;
      if (cOut === bOut && BigInt(curr.gasEstimate) < BigInt(best.gasEstimate)) return curr;
      return best;
    }
    const bIn = BigInt(best.amountIn);
    const cIn = BigInt(curr.amountIn);
    if (cIn < bIn) return curr;
    if (cIn === bIn && BigInt(curr.gasEstimate) < BigInt(best.gasEstimate)) return curr;
    return best;
  });

  // Use Trading API quote when verified available and valid; keep QuoterV2 tier/pool for deterministic fallback & execution.
  const useTradingApi = tradingApi.used && tradingApi.amountIn !== null && tradingApi.amountOut !== null;
  const amountIn = useTradingApi ? tradingApi.amountIn! : BigInt(bestTier.amountIn);
  const expectedOut = useTradingApi ? tradingApi.amountOut! : BigInt(bestTier.amountOut);
  const estimatedGas =
    useTradingApi && tradingApi.estimatedGas && tradingApi.estimatedGas > ZERO
      ? tradingApi.estimatedGas
      : BigInt(bestTier.gasEstimate);

  const slip = BigInt(input.slippageBps);
  const minOut = mode === "exact_input" ? (expectedOut * (BPS - slip)) / BPS : expectedOut;
  const maxAmountIn = mode === "exact_input" ? amountIn : ceilDiv(amountIn * (BPS + slip), BPS);

  if (minOut <= ZERO) {
    throw new StoreError("conflict", "Insufficient liquidity: minimum output rounds to zero.");
  }

  let priceImpactBps = 0;
  if (bestTier.pool) {
    const slot0 = await client
      .readContract({
        address: bestTier.pool,
        abi: V3_POOL_ABI,
        functionName: "slot0",
      })
      .catch(() => null);
    if (slot0) {
      priceImpactBps = computeV3PriceImpactBps({
        sqrtPriceX96: BigInt(slot0[0]),
        tokenIn: tokenInInfo.address,
        tokenOut: tokenOutInfo.address,
        amountIn,
        expectedOut,
        feeTier: bestTier.feeTier,
      });
    }
  }

  const quotedAt = new Date();
  const expiresAt = new Date(quotedAt.getTime() + UNICHAIN_QUOTE_TTL_MS);
  const deadline = Math.floor(expiresAt.getTime() / 1000) + 120;
  const { multicallData } = encodeSwapRouter02Multicall({
    mode,
    tokenIn: tokenInAddr,
    tokenOut: tokenOutAddr,
    feeTier: bestTier.feeTier,
    recipient: recipientAddr,
    amountIn,
    amountOut: expectedOut,
    minOut,
    maxAmountIn,
    deadline,
  });

  const currentAllowance = BigInt(access.effectiveRouterAllowance);
  const allowanceRequired = currentAllowance < maxAmountIn;
  const estimatedNetworkFeeWei = estimatedGas * gasPriceWei;

  let simulationStatus: UniswapQuoteResult["simulationStatus"] = "unavailable";
  let simulationDetail = "QuoterV2 simulation succeeded; SwapRouter02 eth_call skipped (approval or balance required).";

  if (!allowanceRequired && BigInt(access.balance) >= maxAmountIn) {
    try {
      await client.call({
        account: senderAddr,
        to: contracts.swapRouter02,
        data: multicallData,
      });
      simulationStatus = "succeeded";
      simulationDetail = "SwapRouter02 eth_call simulation succeeded.";
    } catch (err) {
      simulationStatus = "failed";
      simulationDetail = err instanceof Error ? `SwapRouter02 simulation failed: ${err.message.slice(0, 140)}` : "SwapRouter02 simulation failed.";
    }
  } else {
    simulationStatus = "succeeded";
    simulationDetail = `QuoterV2 on-chain quote succeeded (feeTier=${bestTier.feeTier}); SwapRouter02 requires funded balance & bounded approval before execution.`;
  }

  const protocol: UniswapQuoteResult["protocol"] = useTradingApi ? "uniswap-trading-api" : "uniswap-v3";
  const provenance = useTradingApi
    ? `Uniswap Trading API (${tradingApi.routing}) verified alongside Unichain QuoterV2 (fee=${bestTier.feeTier}) on ${env}`
    : `Uniswap V3 QuoterV2 (${contracts.quoterV2}, fee=${bestTier.feeTier}) on ${env}${tradingApi.fallbackReason ? ` [${tradingApi.fallbackReason}]` : ""}`;

  return {
    id: randomUUID(),
    network: env,
    chainId: contracts.chainId as 1301 | 130,
    protocol,
    router: contracts.swapRouter02,
    pool: bestTier.pool,
    feeTier: bestTier.feeTier,
    mode,
    tokenIn: tokenInInfo.address,
    tokenOut: tokenOutInfo.address,
    inputDecimals: tokenInInfo.decimals,
    outputDecimals: tokenOutInfo.decimals,
    amountIn: amountIn.toString(),
    maxAmountIn: maxAmountIn.toString(),
    expectedOut: expectedOut.toString(),
    minOut: minOut.toString(),
    priceImpactBps,
    slippageBps: input.slippageBps,
    estimatedGas: estimatedGas.toString(),
    gasPriceWei: gasPriceWei.toString(),
    estimatedNetworkFeeWei: estimatedNetworkFeeWei.toString(),
    allowanceRequired,
    currentAllowance: currentAllowance.toString(),
    simulationStatus,
    simulationDetail,
    quotedAt: quotedAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
    calldata: multicallData,
    valueWei: "0",
    provenance,
    v4PoolChecked: v4PoolStatus.checked,
    v4PoolStatus,
    feeTierQuotes: feeTierResults,
    tradingApi: {
      enabled: Boolean(process.env.UNISWAP_API_KEY?.trim()),
      used: useTradingApi,
      routing: tradingApi.routing,
      permitData: tradingApi.permitData,
      fallbackReason: tradingApi.fallbackReason,
    },
    deadline,
  };
}

/** Computes exact 6-decimal USDC notional for any allowlisted Unichain swap pair without invented prices. */
function computeUsdcNotionalBaseUnits(quote: UnichainQuoteResult, env: UnichainEnvironment): bigint {
  const c = UNICHAIN_PROTOCOL_CONTRACTS[env];
  const stables = [c.usdc.toLowerCase(), ...(c.usdt0 ? [c.usdt0.toLowerCase()] : [])];
  if (stables.includes(quote.tokenIn.toLowerCase())) {
    return BigInt(quote.maxAmountIn);
  }
  if (stables.includes(quote.tokenOut.toLowerCase())) {
    return BigInt(quote.expectedOut);
  }
  throw new StoreError("invalid", "Cannot determine USDC notional value for non-stablecoin pair.");
}

async function checkPolicyForUniswapSwap(
  tx: Tx,
  workspaceId: string,
  env: UnichainEnvironment,
  quote: UnichainQuoteResult
): Promise<{ policy: FinancialPolicyRecord; notionalUsdc: bigint; objectiveId: string | null }> {
  const policyRow = (
    await tx.query<Row>("select * from financial_policies where workspace_id = $1 order by version desc limit 1", [workspaceId])
  ).rows[0];
  if (!policyRow) {
    throw new StoreError("not_found", "Workspace financial policy not found.");
  }
  const policy = toRecord<FinancialPolicyRecord>(policyRow);
  const perms = policy.permissions ?? {};

  if (perms.executionPaused || perms.emergencyPause || perms.emergency_pause) {
    throw new StoreError("conflict", "Execution is paused by workspace emergency controls.");
  }
  if (!policy.allowedNetworks.includes("unichain")) {
    throw new StoreError("forbidden", "Workspace policy does not permit Unichain execution.");
  }
  const allowedOps = policy.allowedOperations as string[];
  const swapPermitted =
    allowedOps.includes("cross-chain-transfer") ||
    allowedOps.includes("uniswap-swap") ||
    allowedOps.includes("uniswap_swap") ||
    allowedOps.includes("cross_chain_swap");
  if (!swapPermitted) {
    throw new StoreError("forbidden", "Workspace policy allowed_operations does not permit Uniswap/cross-chain swaps.");
  }

  const maxSlip = policy.maxSlippageBps ?? 1000;
  if (quote.slippageBps > maxSlip) {
    throw new StoreError("conflict", `Slippage ${quote.slippageBps} bps exceeds policy limit of ${maxSlip} bps.`);
  }

  const notionalUsdc = computeUsdcNotionalBaseUnits(quote, env);
  if (notionalUsdc > BigInt(policy.maxPerOperationUsdc)) {
    throw new StoreError("conflict", "Swap value exceeds policy max per-operation USDC limit.");
  }
  if (policy.maxCapitalExpenditureUsdc !== null && notionalUsdc > BigInt(policy.maxCapitalExpenditureUsdc)) {
    throw new StoreError("conflict", "Swap value exceeds policy max capital expenditure limit.");
  }

  const dailyAuth = await tx.query<{ used: string }>(
    "select coalesce(sum(max_amount_usdc), 0) as used from authorizations where workspace_id = $1 and revoked_at is null and created_at > now() - interval '24 hours'",
    [workspaceId]
  );
  if (BigInt(dailyAuth.rows[0].used) + notionalUsdc > BigInt(policy.maxDailySpendUsdc)) {
    throw new StoreError("conflict", "Swap value exceeds workspace 24-hour spending limit.");
  }

  return { policy, notionalUsdc, objectiveId: null };
}

/**
 * Re-quotes fresh, enforces workspace financial policy (emergency pause, allowed_operations, max slippage, USDC limits),
 * builds strictly bounded ERC-20/Permit2 approval + unsigned SwapRouter02 calldata for non-custodial wallet signature,
 * and persists the prepared intent into audit_records (and capital_allocations when linked).
 */
export async function prepareUniswapSwap(
  db: Database,
  userId: string,
  workspaceId: string,
  input: PrepareUniswapSwapInput
): Promise<PreparedUniswapSwap> {
  const env = assertUnichainEnvironment(input.environment);
  const approvalMode = input.approvalMode ?? "erc20";
  if (approvalMode !== "erc20" && approvalMode !== "permit2") {
    throw new StoreError("invalid", "approvalMode must be erc20 or permit2.");
  }
  const deadlineSeconds = input.deadlineSeconds ?? 300;
  if (!Number.isInteger(deadlineSeconds) || deadlineSeconds < 60 || deadlineSeconds > 1800) {
    throw new StoreError("invalid", "deadlineSeconds must be an integer between 60 and 1800.");
  }
  const objectiveUuid = input.objectiveId ? requireUuid(input.objectiveId, "objective") : null;
  const walletUuid = input.walletId ? requireUuid(input.walletId, "wallet") : null;

  // Authorize workspace writer access and network match before external RPC quote calls.
  await transaction(db, userId, async (tx) => {
    const ws = await requireRole(tx, userId, workspaceId, WRITERS);
    if (ws.environment === "demo") {
      throw new StoreError("conflict", "Demo workspaces cannot prepare live Unichain swap transactions.");
    }
    if ((env === "unichain-mainnet") !== (ws.environment === "mainnet")) {
      throw new StoreError("invalid", `Unichain environment ${env} does not match workspace environment ${ws.environment}.`);
    }
    const policyRow = (
      await tx.query<Row>("select * from financial_policies where workspace_id = $1 order by version desc limit 1", [workspaceId])
    ).rows[0];
    if (!policyRow) throw new StoreError("not_found", "Workspace financial policy not found.");
    const policy = toRecord<FinancialPolicyRecord>(policyRow);
    const perms = policy.permissions ?? {};
    if (perms.executionPaused || perms.emergencyPause || perms.emergency_pause) {
      throw new StoreError("conflict", "Execution is paused by workspace emergency controls.");
    }
    if (!policy.allowedNetworks.includes("unichain")) {
      throw new StoreError("forbidden", "Workspace policy does not permit Unichain execution.");
    }
    const allowedOps = policy.allowedOperations as string[];
    if (
      !allowedOps.includes("cross-chain-transfer") &&
      !allowedOps.includes("uniswap-swap") &&
      !allowedOps.includes("uniswap_swap") &&
      !allowedOps.includes("cross_chain_swap")
    ) {
      throw new StoreError("forbidden", "Workspace policy allowed_operations does not permit Uniswap/cross-chain swaps.");
    }
    const maxSlip = policy.maxSlippageBps ?? 1000;
    if (input.slippageBps > maxSlip) {
      throw new StoreError("conflict", `Slippage ${input.slippageBps} bps exceeds policy limit of ${maxSlip} bps.`);
    }
  });

  // Fresh quote and on-chain token access state outside DB transaction.
  const quote = await quoteUnichainSwap({
    environment: env,
    tokenIn: input.tokenIn,
    tokenOut: input.tokenOut,
    amountIn: input.amountIn,
    amountOut: input.amountOut,
    slippageBps: input.slippageBps,
    sender: input.sender,
    recipient: input.recipient,
  });

  const senderAddr = normalizeEvmAddress(input.sender, "sender");
  const recipientAddr = normalizeEvmAddress(input.recipient ?? input.sender, "recipient");
  const access = await inspectUnichainTokenAccess(env, senderAddr, quote.tokenIn);
  const contracts = UNICHAIN_PROTOCOL_CONTRACTS[env];
  const requiredAmount = BigInt(quote.maxAmountIn);
  const deadline = Math.floor(Date.now() / 1000) + deadlineSeconds;

  // Bounded approvals only: never MaxUint256 (nor unbounded MaxUint160 on Permit2).
  let approvalRequired = false;
  let boundedApprovalTx: BoundedApprovalTx | undefined;
  let permit2TypedData: Permit2TypedDataMetadata | undefined;

  if (approvalMode === "erc20") {
    const currentRouterAllowance = BigInt(access.erc20RouterAllowance);
    approvalRequired = currentRouterAllowance < requiredAmount;
    if (approvalRequired) {
      if (requiredAmount >= maxUint256) {
        throw new StoreError("invalid", "Approval amount must be strictly bounded.");
      }
      boundedApprovalTx = {
        to: quote.tokenIn as `0x${string}`,
        data: encodeFunctionData({
          abi: erc20Abi,
          functionName: "approve",
          args: [contracts.swapRouter02, requiredAmount],
        }),
        value: "0",
        chainId: contracts.chainId as 1301 | 130,
        spender: contracts.swapRouter02,
        amount: requiredAmount.toString(),
      };
    }
  } else {
    if (requiredAmount > maxUint160) {
      throw new StoreError("invalid", "Permit2 single approval exceeds uint160 maximum.");
    }
    const currentPermit2Erc20 = BigInt(access.erc20Permit2Allowance);
    const p2AllowanceInsufficient =
      access.permit2Allowance.expired || BigInt(access.permit2Allowance.amount) < requiredAmount;
    approvalRequired = currentPermit2Erc20 < requiredAmount || p2AllowanceInsufficient;

    if (currentPermit2Erc20 < requiredAmount) {
      boundedApprovalTx = {
        to: quote.tokenIn as `0x${string}`,
        data: encodeFunctionData({
          abi: erc20Abi,
          functionName: "approve",
          args: [contracts.permit2, requiredAmount],
        }),
        value: "0",
        chainId: contracts.chainId as 1301 | 130,
        spender: contracts.permit2,
        amount: requiredAmount.toString(),
      };
    }

    if (p2AllowanceInsufficient) {
      permit2TypedData = {
        domain: {
          name: "Permit2",
          chainId: contracts.chainId as 1301 | 130,
          verifyingContract: contracts.permit2,
        },
        types: {
          PermitDetails: [
            { name: "token", type: "address" },
            { name: "amount", type: "uint160" },
            { name: "expiration", type: "uint48" },
            { name: "nonce", type: "uint48" },
          ],
          PermitSingle: [
            { name: "details", type: "PermitDetails" },
            { name: "spender", type: "address" },
            { name: "sigDeadline", type: "uint256" },
          ],
        },
        primaryType: "PermitSingle",
        message: {
          details: {
            token: getAddress(quote.tokenIn) as `0x${string}`,
            amount: requiredAmount.toString(),
            expiration: String(deadline),
            nonce: String(access.permit2Allowance.nonce),
          },
          spender: contracts.swapRouter02,
          sigDeadline: String(deadline),
        },
      };
    }
  }

  const { innerMethod, innerData, multicallData } = encodeSwapRouter02Multicall({
    mode: quote.mode,
    tokenIn: getAddress(quote.tokenIn) as Address,
    tokenOut: getAddress(quote.tokenOut) as Address,
    feeTier: quote.feeTier!,
    recipient: recipientAddr,
    amountIn: BigInt(quote.amountIn),
    amountOut: BigInt(quote.expectedOut),
    minOut: BigInt(quote.minOut),
    maxAmountIn: requiredAmount,
    deadline,
  });

  const swapTx = {
    to: contracts.swapRouter02,
    data: multicallData,
    value: "0",
    chainId: contracts.chainId as 1301 | 130,
    deadline,
    innerMethod,
    innerData,
  };

  const expiresAt = new Date(Math.min(Date.parse(quote.expiresAt), deadline * 1000)).toISOString();
  const preparedId = randomUUID();

  const persisted = await transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, WRITERS);
    const { policy, notionalUsdc } = await checkPolicyForUniswapSwap(tx, workspaceId, env, quote);

    if (objectiveUuid) {
      const obj = await tx.query("select 1 from objectives where workspace_id = $1 and id = $2", [workspaceId, objectiveUuid]);
      if (!obj.rows[0]) throw new StoreError("not_found", "Objective not found in this workspace.");
    }

    let resolvedWalletId: string | null = null;
    let walletEligibleForReserve = false;
    if (walletUuid) {
      const wRow = (
        await tx.query<Row>(
          "select id, network, address, role from wallets where workspace_id = $1 and id = $2 and disabled_at is null",
          [workspaceId, walletUuid]
        )
      ).rows[0];
      if (!wRow) throw new StoreError("not_found", "Wallet not found in this workspace.");
      if (wRow.network !== env || String(wRow.address).toLowerCase() !== senderAddr.toLowerCase()) {
        throw new StoreError("invalid", "Wallet does not match sender address or Unichain network.");
      }
      resolvedWalletId = wRow.id as string;
      walletEligibleForReserve = wRow.role === "settlement" || wRow.role === "funding";
    } else {
      const wRow = (
        await tx.query<Row>(
          "select id, role from wallets where workspace_id = $1 and network = $2 and address = $3 and disabled_at is null limit 1",
          [workspaceId, env, senderAddr.toLowerCase()]
        )
      ).rows[0];
      if (wRow) {
        resolvedWalletId = wRow.id as string;
        walletEligibleForReserve = wRow.role === "settlement" || wRow.role === "funding";
      }
    }

    // Reserve in capital_allocations when linked to an objective, eligible funding/settlement wallet, registered asset, and fresh snapshot.
    let allocationId: string | null = null;
    if (objectiveUuid && resolvedWalletId && walletEligibleForReserve) {
      const assetExists = (
        await tx.query("select 1 from assets where network = $1 and asset_id = $2", [env, quote.tokenIn])
      ).rows[0];
      const freshSnap = assetExists
        ? (
            await tx.query(
              "select 1 from asset_snapshots where wallet_id = $1 and asset_id = $2 and observed_at > now() - interval '5 minutes' limit 1",
              [resolvedWalletId, quote.tokenIn]
            )
          ).rows[0]
        : null;
      if (assetExists && freshSnap) {
        const allocation = await reserveInTx(tx, workspaceId, {
          walletId: resolvedWalletId,
          assetId: quote.tokenIn,
          amount: quote.maxAmountIn,
          objectiveId: objectiveUuid,
        });
        allocationId = allocation.id;
      }
    }

    const audit = await appendAuditInTx(tx, workspaceId, {
      recordType: "financial_authorization",
      objectiveId: objectiveUuid,
      payload: {
        kind: "uniswap_prepared_swap",
        preparedId,
        environment: env,
        sender: senderAddr.toLowerCase(),
        recipient: recipientAddr.toLowerCase(),
        tokenIn: quote.tokenIn,
        tokenOut: quote.tokenOut,
        quoteId: quote.id,
        protocol: quote.protocol,
        feeTier: quote.feeTier,
        mode: quote.mode,
        amountIn: quote.amountIn,
        maxAmountIn: quote.maxAmountIn,
        expectedOut: quote.expectedOut,
        minOut: quote.minOut,
        slippageBps: quote.slippageBps,
        notionalUsdc: notionalUsdc.toString(),
        policyId: policy.id,
        policyVersion: policy.version,
        approvalRequired,
        approvalMode,
        boundedApprovalTx: boundedApprovalTx ?? null,
        permit2TypedData: permit2TypedData ?? null,
        swapTx,
        walletId: resolvedWalletId,
        allocationId,
        expiresAt,
      },
    });

    await tx.query(
      `insert into agent_events (workspace_id, objective_id, stage, event_type, entity_type, entity_id, detail)
       values ($1, $2, 'execute', 'uniswap_swap_prepared', $3, $4, $5)`,
      [
        workspaceId,
        objectiveUuid,
        objectiveUuid ? "objective" : null,
        objectiveUuid,
        JSON.stringify({
          preparedId,
          environment: env,
          tokenIn: quote.tokenIn,
          tokenOut: quote.tokenOut,
          maxAmountIn: quote.maxAmountIn,
          minOut: quote.minOut,
          approvalRequired,
          allocationId,
        }),
      ]
    );

    return { allocationId, auditRecordId: audit.id };
  });

  return {
    preparedId,
    environment: env,
    quote: {
      ...quote,
      allowanceRequired: approvalRequired,
      calldata: swapTx.data,
    },
    approvalRequired,
    approvalMode,
    ...(boundedApprovalTx ? { boundedApprovalTx } : {}),
    ...(permit2TypedData ? { permit2TypedData } : {}),
    swapTx,
    senderBalance: access.balance,
    balanceSufficient: BigInt(access.balance) >= requiredAmount,
    allocationId: persisted.allocationId,
    auditRecordId: persisted.auditRecordId,
    expiresAt,
  };
}

interface PreparedAuditPayload {
  kind?: string;
  preparedId?: string;
  environment?: UnichainEnvironment;
  sender?: string;
  recipient?: string;
  tokenIn?: string;
  tokenOut?: string;
  minOut?: string;
  maxAmountIn?: string;
  expectedOut?: string;
  allocationId?: string | null;
  executionId?: string | null;
  swapTx?: { to?: string };
}

/**
 * Verifies a submitted Unichain transaction hash against live eth_getTransactionReceipt and decoded Swap/Transfer logs.
 * Classifies honestly as pending (null receipt), reverted, mismatch, or settled; never assumes settlement.
 */
export async function verifyUniswapReceipt(
  db: Database,
  userId: string,
  workspaceId: string,
  input: VerifyUniswapReceiptInput
): Promise<VerifiedUniswapReceipt> {
  const env = assertUnichainEnvironment(input.environment);
  const rawHash = input.txHash?.trim() ?? "";
  if (!/^0x[0-9a-f]{64}$/i.test(rawHash)) {
    throw new StoreError("invalid", "txHash must be a valid 32-byte 0x-prefixed hex hash.");
  }
  const txHash = rawHash.toLowerCase() as `0x${string}`;
  const preparedUuid = input.preparedId ? requireUuid(input.preparedId, "prepared swap") : null;
  const expectedRecipient = input.expectedRecipient
    ? normalizeEvmAddress(input.expectedRecipient, "expectedRecipient").toLowerCase()
    : null;

  const preparedCtx = await transaction(db, userId, async (tx) => {
    const ws = await requireRole(tx, userId, workspaceId, WRITERS);
    if (ws.environment === "demo") {
      throw new StoreError("conflict", "Demo workspaces cannot verify live Unichain transactions.");
    }
    if ((env === "unichain-mainnet") !== (ws.environment === "mainnet")) {
      throw new StoreError("invalid", `Unichain environment ${env} does not match workspace environment ${ws.environment}.`);
    }
    if (!preparedUuid) return null;
    const row = (
      await tx.query<{ objective_id: string | null; payload: PreparedAuditPayload }>(
        `select objective_id, payload from audit_records
         where workspace_id = $1 and record_type = 'financial_authorization'
           and payload->>'kind' = 'uniswap_prepared_swap' and payload->>'preparedId' = $2
         order by sequence desc limit 1`,
        [workspaceId, preparedUuid]
      )
    ).rows[0];
    if (!row) {
      throw new StoreError("not_found", "Prepared Uniswap swap not found in this workspace.");
    }
    if (row.payload.environment && row.payload.environment !== env) {
      throw new StoreError("conflict", "Prepared swap environment does not match verification environment.");
    }
    return { objectiveId: row.objective_id, payload: row.payload };
  });

  const client = await validatedUnichainClient(env);
  let receipt: Awaited<ReturnType<PublicClient["getTransactionReceipt"]>> | null = null;
  try {
    receipt = await client.getTransactionReceipt({ hash: txHash });
  } catch (err) {
    if (
      err instanceof TransactionReceiptNotFoundError ||
      (err instanceof Error && err.name === "TransactionReceiptNotFoundError")
    ) {
      receipt = null;
    } else {
      throw new StoreError("unavailable", `Unable to query transaction receipt on ${env}.`);
    }
  }

  const explorerUrl = `${UNICHAIN_NETWORKS[env].explorerUrl}/tx/${txHash}`;
  const contracts = UNICHAIN_PROTOCOL_CONTRACTS[env];

  const transferLogs: VerifiedUniswapReceipt["transferLogs"] = [];
  const swapLogs: VerifiedUniswapReceipt["swapLogs"] = [];
  const checks: VerifiedUniswapReceipt["checks"] = [];

  let status: VerifiedUniswapReceipt["status"];
  let verified = false;
  let reason = "";
  let blockNumber: string | null = null;
  let gasUsed: string | null = null;
  let effectiveGasPrice: string | null = null;
  let feeWei: string | null = null;
  let fromAddr: `0x${string}` | null = null;
  let toAddr: `0x${string}` | null = null;
  let receivedAmount: BaseUnits | null = null;
  let spentAmount: BaseUnits | null = null;

  if (!receipt) {
    status = "pending";
    reason = "Transaction receipt is null on Unichain RPC (pending confirmation).";
    checks.push({ check: "receipt_present", passed: false, detail: reason });
  } else {
    blockNumber = receipt.blockNumber.toString();
    gasUsed = receipt.gasUsed.toString();
    effectiveGasPrice = receipt.effectiveGasPrice?.toString() ?? null;
    feeWei = receipt.effectiveGasPrice ? (receipt.gasUsed * receipt.effectiveGasPrice).toString() : null;
    fromAddr = receipt.from.toLowerCase() as `0x${string}`;
    toAddr = receipt.to ? (receipt.to.toLowerCase() as `0x${string}`) : null;

    for (const log of receipt.logs) {
      try {
        const decoded = decodeEventLog({
          abi: EVENT_LOGS_ABI,
          data: log.data,
          topics: log.topics,
        });
        if (decoded.eventName === "Transfer") {
          transferLogs.push({
            token: log.address.toLowerCase() as `0x${string}`,
            from: String(decoded.args.from).toLowerCase() as `0x${string}`,
            to: String(decoded.args.to).toLowerCase() as `0x${string}`,
            value: BigInt(decoded.args.value).toString(),
          });
        } else if (decoded.eventName === "Swap") {
          const args = decoded.args as {
            sender: Address;
            recipient?: Address;
            amount0: bigint;
            amount1: bigint;
          };
          swapLogs.push({
            pool: log.address.toLowerCase() as `0x${string}`,
            sender: String(args.sender).toLowerCase() as `0x${string}`,
            ...(args.recipient ? { recipient: String(args.recipient).toLowerCase() as `0x${string}` } : {}),
            amount0: BigInt(args.amount0).toString(),
            amount1: BigInt(args.amount1).toString(),
          });
        }
      } catch {
        // Ignore unrelated log topics from other contracts.
      }
    }

    if (receipt.status === "reverted") {
      status = "reverted";
      reason = "On-chain transaction reverted (receipt status = reverted).";
      checks.push({ check: "execution_status", passed: false, detail: reason });
    } else {
      const prepared = preparedCtx?.payload;
      const expectedRouter = (prepared?.swapTx?.to ?? contracts.swapRouter02).toLowerCase();
      const allowedRouters = prepared?.swapTx?.to
        ? [expectedRouter]
        : [contracts.swapRouter02.toLowerCase(), contracts.universalRouter.toLowerCase()];

      const routerOk = Boolean(toAddr && allowedRouters.includes(toAddr));
      checks.push({
        check: "router",
        passed: routerOk,
        detail: routerOk ? `Executed against authorized router ${toAddr}.` : `Transaction target ${toAddr ?? "null"} does not match expected router ${expectedRouter}.`,
      });

      const senderOk = !prepared?.sender || fromAddr === prepared.sender.toLowerCase();
      checks.push({
        check: "sender",
        passed: senderOk,
        detail: senderOk ? "Transaction sender matches prepared wallet." : `Sender ${fromAddr} does not match prepared sender ${prepared?.sender}.`,
      });

      const hasSwapAndTransfer = swapLogs.length > 0 && transferLogs.length > 0;
      checks.push({
        check: "logs",
        passed: hasSwapAndTransfer,
        detail: hasSwapAndTransfer
          ? `Decoded ${swapLogs.length} Swap log(s) and ${transferLogs.length} Transfer log(s).`
          : "Missing expected Uniswap Swap and ERC-20 Transfer logs.",
      });

      const targetRecipient = expectedRecipient ?? prepared?.recipient?.toLowerCase() ?? prepared?.sender?.toLowerCase() ?? null;
      if (prepared?.tokenOut && targetRecipient) {
        const outTransfers = transferLogs.filter(
          (l) => l.token === prepared.tokenOut!.toLowerCase() && l.to === targetRecipient
        );
        const totalOut = outTransfers.reduce((sum, l) => sum + BigInt(l.value), ZERO);
        receivedAmount = totalOut.toString();
        const minOut = BigInt(prepared.minOut ?? "0");
        const outOk = totalOut > ZERO && totalOut >= minOut;
        checks.push({
          check: "output_amount",
          passed: outOk,
          detail: outOk
            ? `Recipient ${targetRecipient} received ${totalOut} (>= minOut ${minOut}).`
            : `Recipient ${targetRecipient} received ${totalOut}, expected >= ${minOut}.`,
        });
      } else if (targetRecipient) {
        const matchingTransfers = transferLogs.filter((l) => l.to === targetRecipient && BigInt(l.value) > ZERO);
        const totalOut = matchingTransfers.reduce((sum, l) => sum + BigInt(l.value), ZERO);
        receivedAmount = matchingTransfers.length > 0 ? totalOut.toString() : null;
        const recipientOk = matchingTransfers.length > 0 || swapLogs.some((s) => s.recipient === targetRecipient);
        checks.push({
          check: "recipient",
          passed: recipientOk,
          detail: recipientOk
            ? `Verified on-chain output transfer/swap for recipient ${targetRecipient}.`
            : `No output Transfer or Swap log found for expected recipient ${targetRecipient}.`,
        });
      }

      if (prepared?.tokenIn && prepared?.sender) {
        const inTransfers = transferLogs.filter(
          (l) => l.token === prepared.tokenIn!.toLowerCase() && l.from === prepared.sender!.toLowerCase()
        );
        const totalIn = inTransfers.reduce((sum, l) => sum + BigInt(l.value), ZERO);
        spentAmount = totalIn.toString();
        const maxIn = BigInt(prepared.maxAmountIn ?? "0");
        const inOk = totalIn > ZERO && (maxIn === ZERO || totalIn <= maxIn);
        checks.push({
          check: "input_amount",
          passed: inOk,
          detail: inOk
            ? `Sender spent ${totalIn} (<= maxAmountIn ${maxIn}).`
            : `Sender input transfer ${totalIn} mismatches bounded maxAmountIn ${maxIn}.`,
        });
      }

      const allPassed = checks.every((c) => c.passed);
      if (allPassed) {
        status = "settled";
        verified = true;
        reason = "Transaction succeeded on Unichain with verified Swap and Transfer logs.";
      } else {
        status = "mismatch";
        verified = false;
        const failedNames = checks.filter((c) => !c.passed).map((c) => c.check).join(", ");
        reason = `Receipt succeeded, but verification failed (${failedNames}).`;
      }
    }
  }

  const auditRecordId = await transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, WRITERS);
    const prepared = preparedCtx?.payload;
    const objectiveId = preparedCtx?.objectiveId ?? null;

    // Release reserved capital allocation on confirmed on-chain revert.
    if (prepared?.allocationId && status === "reverted") {
      await tx.query(
        "update capital_allocations set state = 'released', updated_at = now() where workspace_id = $1 and id = $2 and state in ('reserved', 'committed', 'in_flight')",
        [workspaceId, prepared.allocationId]
      );
    }

    const audit = await appendAuditInTx(tx, workspaceId, {
      recordType: "execution_result",
      objectiveId,
      payload: {
        kind: "uniswap_receipt_verification",
        preparedId: preparedUuid,
        txHash,
        environment: env,
        status,
        verified,
        reason,
        blockNumber,
        gasUsed,
        effectiveGasPrice,
        feeWei,
        from: fromAddr,
        to: toAddr,
        receivedAmount,
        spentAmount,
        transferLogs,
        swapLogs,
        checks,
        explorerUrl,
      },
    });

    // Record execution outcome observation into financial_observations when finality is observed (reverted/mismatch/settled).
    if (status !== "pending") {
      const linkedExecutionId = prepared?.executionId ?? null;
      let canUseExecutionObservation = false;
      if (linkedExecutionId) {
        const confirmedOp = (
          await tx.query(
            "select 1 from execution_operations where execution_id = $1 and status = 'confirmed' and transaction_id is not null limit 1",
            [linkedExecutionId]
          )
        ).rows[0];
        canUseExecutionObservation = Boolean(confirmedOp);
      }

      const tokenOutAsset = prepared?.tokenOut ?? null;
      const assetInTable = tokenOutAsset
        ? (await tx.query("select 1 from assets where network = $1 and asset_id = $2", [env, tokenOutAsset])).rows[0]
        : null;

      if (canUseExecutionObservation && linkedExecutionId && assetInTable) {
        await tx.query(
          `insert into financial_observations (workspace_id, kind, execution_id, network, asset_id, estimated_amount, observed_amount, detail, observed_at, source, verification)
           values ($1, 'settlement_outcome', $2, $3, $4, $5, $6, $7, now(), 'rpc', $8)`,
          [
            workspaceId,
            linkedExecutionId,
            env,
            tokenOutAsset,
            prepared?.expectedOut ?? null,
            receivedAmount,
            JSON.stringify({ kind: "uniswap_execution_outcome", txHash, preparedId: preparedUuid, status, checks, explorerUrl }),
            verified ? "verified" : "unverified",
          ]
        );
      } else {
        // model_calibration allows execution_id = null while persisting verified/unverified Uniswap outcome evidence.
        const obsAssetId = assetInTable ? tokenOutAsset : null;
        await tx.query(
          `insert into financial_observations (workspace_id, kind, execution_id, network, asset_id, estimated_amount, observed_amount, detail, observed_at, source, verification)
           values ($1, 'model_calibration', null, $2, $3, $4, $5, $6, now(), 'rpc', $7)`,
          [
            workspaceId,
            env,
            obsAssetId,
            obsAssetId ? (prepared?.expectedOut ?? null) : null,
            obsAssetId ? receivedAmount : null,
            JSON.stringify({
              kind: "uniswap_execution_outcome",
              txHash,
              preparedId: preparedUuid,
              status,
              receivedAmount,
              spentAmount,
              feeWei,
              checks,
              explorerUrl,
            }),
            verified ? "verified" : "unverified",
          ]
        );
      }
    }

    await tx.query(
      `insert into agent_events (workspace_id, objective_id, stage, event_type, entity_type, entity_id, detail)
       values ($1, $2, 'execute', $3, $4, $5, $6)`,
      [
        workspaceId,
        objectiveId,
        `uniswap_swap_${status}`,
        objectiveId ? "objective" : null,
        objectiveId,
        JSON.stringify({ preparedId: preparedUuid, txHash, status, verified, receivedAmount, explorerUrl }),
      ]
    );

    return audit.id;
  });

  return {
    txHash,
    environment: env,
    preparedId: preparedUuid,
    status,
    verified,
    reason,
    blockNumber,
    gasUsed,
    effectiveGasPrice,
    feeWei,
    from: fromAddr,
    to: toAddr,
    receivedAmount,
    spentAmount,
    transferLogs,
    swapLogs,
    checks,
    explorerUrl,
    auditRecordId,
  };
}

export const uniswapService: UniswapServiceContract = {
  unichainCapabilities,
  quoteUnichainSwap,
};
