import "server-only";
import { createPublicClient, decodeFunctionResult, encodeFunctionData, http, isAddress, padHex, parseAbi } from "viem";
import {
  HEDERA_NETWORKS,
  SAUCERSWAP_V2_MAINNET,
  UNICHAIN_PROTOCOL_CONTRACTS,
  USDT0_CONTRACTS,
  isValidHederaAccountId,
} from "@/lib/networks";
import { readServerConfig } from "@/lib/server/config";
import { parseExactBaseUnits } from "@/lib/server/contracts";
import { ALL_MEMBERS, StoreError, requireRole, requireUuid, toRecord, transaction, type Database, type Tx } from "@/lib/server/db";
import {
  contractCall,
  evmAddress,
  inspectTokenAccess as hederaInspectTokenAccess,
  mirror,
  type HederaNet,
} from "@/lib/server/hedera";
import { liquidity as saucerV1Liquidity, quoteSwap as saucerV1QuoteSwap } from "@/lib/server/saucerswap";
import { quoteUnichainSwap, resolveUnichainRpcUrl } from "@/lib/server/uniswap";
import { exactAdd, exactSubFloorZero, resolveAssetIdentity } from "@/lib/server/world-model-math";
import type {
  BaseUnits,
  ExecutionOperationKind,
  FinancialEnvironment,
  FinancialPolicyRecord,
  IsoTimestamp,
  NetworkId,
  ObjectiveRecord,
  WalletRecord,
} from "@/types/finance";
import type { UnichainEnvironment } from "@/types/onboarding";
import type {
  AssetIdentity,
  EpistemicState,
  ExecutableRouteCandidate,
  FinancialStateSnapshot,
  MarketLiquiditySnapshot,
  RouteCostBreakdown,
  RouteFeasibilityStatus,
} from "@/types/world-model";

// 06.02 Market & Executable Liquidity Model
// Evaluates executable market funding routes without mutating state or selecting a final strategy.

const ZERO_BI = BigInt(0);
const ONE_BI = BigInt(1);
const BPS_BI = BigInt(10_000);
const FEE_DENOM_BI = BigInt(1_000_000);
const WEI_PER_ETH = BigInt(10) ** BigInt(18);
const TINYBAR_PER_HBAR = BigInt(10) ** BigInt(8);
const Q96 = BigInt(2) ** BigInt(96);
const ZERO_ADDRESS = `0x${"0".repeat(40)}` as `0x${string}`;
const SNAPSHOT_MAX_AGE_MS = 5 * 60_000;
const QUOTE_TTL_MS = 60_000;
const DEFAULT_HEDERA_LOCAL_SECONDS = 5;
const DEFAULT_CROSS_CHAIN_SECONDS = 180;
const SAUCERSWAP_V2_POOL_FEE = 500;
const UNISWAP_V3_STABLE_POOL_FEE = 100;
const DEFAULT_LOCAL_GAS_TINYBARS = "5000000";
const DEFAULT_V2_GAS_TINYBARS = "5000000";
const LIVE_OBJECTIVE_STATUSES = new Set([
  "created",
  "investigating",
  "planning",
  "verifying",
  "awaiting_authorization",
  "executing",
  "recovering",
]);

const TESTNET_UNSUPPORTED_REASON =
  "USDT0 LayerZero OFT has no official Unichain Sepolia / Hedera Testnet deployment; official USDT0 OFT + SaucerSwap V2 operate on Mainnet only.";
const DEMO_UNAVAILABLE_REASON =
  "Demo environment is simulated and unsupported for live on-chain swap and cross-chain USDT0 execution.";

const USDT0_OFT_ABI = parseAbi([
  "function peers(uint32 eid) view returns (bytes32)",
  "function token() view returns (address)",
  "function quoteSend((uint32 dstEid, bytes32 to, uint256 amountLD, uint256 minAmountLD, bytes extraOptions, bytes composeMsg, bytes oftCmd) _sendParam, bool _payInLzToken) view returns ((uint256 nativeFee, uint256 lzTokenFee) msgFee)",
]);

const SAUCERSWAP_V2_FACTORY_ABI = parseAbi(["function getPool(address tokenA, address tokenB, uint24 fee) view returns (address pool)"]);
const SAUCERSWAP_V2_QUOTER_ABI = parseAbi([
  "function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
]);
const SAUCERSWAP_V2_POOL_ABI = parseAbi([
  "function token0() view returns (address)",
  "function fee() view returns (uint24)",
  "function tickSpacing() view returns (int24)",
  "function liquidity() view returns (uint128)",
  "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)",
]);

export interface SaucerV1PoolQuote {
  available: boolean;
  pool: string | null;
  reserveIn: BaseUnits;
  reserveOut: BaseUnits;
  feeBps: number;
}

export interface SaucerV1SwapQuoteResult {
  mode: "exact_input" | "exact_output";
  amountIn: BaseUnits;
  maxAmountIn: BaseUnits;
  expectedOut: BaseUnits;
  minOut: BaseUnits;
  priceImpactBps: number;
  maxLossBps?: number;
  spotValueOut: BaseUnits;
  protocolFeeBps?: number;
  protocolFee: BaseUnits;
  estimatedNetworkFee: BaseUnits;
  maxNetworkFee?: BaseUnits;
  association: { required: boolean; satisfied: boolean; detail: string };
  simulation?: { status: "succeeded" | "failed"; detail: string };
  quotedAt: IsoTimestamp;
  expiresAt: IsoTimestamp;
  epistemic?: EpistemicState;
}

export interface HederaTokenAccessResult {
  exists: boolean;
  associated: boolean;
  autoAssociation: boolean;
  allowance?: BaseUnits;
  evmAddress?: string | null;
}

export interface UnichainQuoteAdapterResult {
  protocol: "uniswap-v3" | "uniswap-v4" | "uniswap-trading-api";
  router: string;
  pool: string | null;
  feeTier: number | null;
  mode: "exact_input" | "exact_output";
  tokenIn: string;
  tokenOut: string;
  amountIn: BaseUnits;
  maxAmountIn: BaseUnits;
  expectedOut: BaseUnits;
  minOut: BaseUnits;
  priceImpactBps: number;
  estimatedNetworkFeeWei: BaseUnits;
  allowanceRequired: boolean;
  currentAllowance: BaseUnits;
  simulationStatus: "succeeded" | "failed" | "unavailable";
  quotedAt: IsoTimestamp;
  expiresAt: IsoTimestamp;
  epistemic?: EpistemicState;
}

export interface OftBridgeQuoteResult {
  supported?: boolean;
  peersVerified: boolean;
  hederaPeerBytes32: string | null;
  amountSentLD: BaseUnits;
  amountReceivedLD: BaseUnits;
  minAmountLD: BaseUnits;
  nativeFeeWei: BaseUnits;
  lzTokenFeeWei?: BaseUnits;
  oftFeeLD?: BaseUnits;
  estimatedGasFeeWei?: BaseUnits;
  estimatedDeliverySeconds?: number;
  detail?: string;
}

export interface SaucerV2Usdt0QuoteResult {
  available: boolean;
  pool: string | null;
  feeTier?: number;
  amountIn: BaseUnits;
  amountOut: BaseUnits;
  priceImpactBps?: number;
  estimatedGasFeeTinybars?: BaseUnits;
  quoteSource?: "quoter_v2" | "pool_slot0_fallback";
  detail?: string;
}

export interface LiquidityQuoteAdapters {
  saucerV1?: {
    getPool?: (input: { network: "hedera-testnet" | "hedera-mainnet"; tokenOut: string }) => Promise<SaucerV1PoolQuote>;
    quoteSwap?: (input: {
      network: "hedera-testnet" | "hedera-mainnet";
      tokenOut: string;
      amountIn?: BaseUnits;
      amountOut?: BaseUnits;
      slippageBps: number;
      sender: string;
      recipient: string;
    }) => Promise<SaucerV1SwapQuoteResult>;
  };
  hederaAccess?: {
    inspectTokenAccess?: (
      net: "testnet" | "mainnet",
      accountId: string,
      tokenId: string,
      spender?: string
    ) => Promise<HederaTokenAccessResult>;
  };
  uniswap?: {
    quoteSwap?: (input: {
      environment: UnichainEnvironment;
      tokenIn: string;
      tokenOut: string;
      amountIn?: BaseUnits;
      amountOut?: BaseUnits;
      slippageBps: number;
      sender: string;
      recipient?: string;
    }) => Promise<UnichainQuoteAdapterResult>;
    inspectTokenAccess?: (input: {
      environment: UnichainEnvironment;
      owner: string;
      tokenAddress: string;
    }) => Promise<{ balance: BaseUnits; effectiveRouterAllowance: BaseUnits }>;
  };
  crossChain?: {
    quoteOftBridge?: (input: {
      environment: FinancialEnvironment;
      amountUsdt0: BaseUnits;
      slippageBps: number;
      recipientAccountId: string;
      senderAddress: string;
    }) => Promise<OftBridgeQuoteResult>;
    quoteSaucerV2Usdt0ToUsdc?: (input: { amountUsdt0: BaseUnits }) => Promise<SaucerV2Usdt0QuoteResult>;
  };
  pricing?: {
    /** Settlement USDC (6 decimals) per 1 ETH (10^18 wei). */
    usdcPerEth?: BaseUnits;
    /** Settlement USDC (6 decimals) per 1 HBAR (10^8 tinybars). */
    usdcPerHbar?: BaseUnits;
  };
  includeWethCrossChain?: boolean;
  timingSeconds?: {
    hederaLocal?: number;
    crossChain?: number;
    mixed?: number;
  };
}

type Row = Record<string, unknown>;

interface SnapshotBalanceRow {
  walletId: string;
  network: NetworkId;
  assetId: string;
  amount: BaseUnits;
  observedAt: IsoTimestamp;
  heldAmount: BaseUnits;
}

interface LiquidityDbContext {
  workspace: {
    id: string;
    environment: FinancialEnvironment;
    settlementNetwork: NetworkId;
    settlementAccountId: string | null;
    settlementAsset: "USDC" | "HBAR";
  };
  policy: FinancialPolicyRecord;
  wallets: WalletRecord[];
  objective: ObjectiveRecord | null;
  dailyUsedUsdc: bigint;
  snapshots: SnapshotBalanceRow[];
}

interface SourceCapitalState {
  wallet: WalletRecord | null;
  address: string;
  availableCapital: bigint | null;
  observationStatus: "verified_fresh" | "unverified_or_stale" | "not_provided";
  readOnlyOnly: boolean;
  ownershipUnverified: boolean;
}

const ceilDiv = (a: bigint, b: bigint): bigint => (a <= ZERO_BI ? ZERO_BI : (a + b - ONE_BI) / b);

function minBigInt(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}

function networkMatchesEnvironment(network: NetworkId, environment: FinancialEnvironment): boolean {
  return (network === "hedera-mainnet" || network === "unichain-mainnet") === (environment === "mainnet");
}

function getAmmAmountOut(amountIn: bigint, reserveIn: bigint, reserveOut: bigint, feeBps: number): bigint {
  if (amountIn <= ZERO_BI || reserveIn <= ZERO_BI || reserveOut <= ZERO_BI) return ZERO_BI;
  const feeFactor = BPS_BI - BigInt(feeBps);
  const amountInWithFee = amountIn * feeFactor;
  const numerator = amountInWithFee * reserveOut;
  const denominator = reserveIn * BPS_BI + amountInWithFee;
  return numerator / denominator;
}

function getAmmAmountIn(amountOut: bigint, reserveIn: bigint, reserveOut: bigint, feeBps: number): bigint | null {
  if (amountOut <= ZERO_BI || reserveIn <= ZERO_BI || reserveOut <= ZERO_BI || amountOut >= reserveOut) {
    return null;
  }
  const feeFactor = BPS_BI - BigInt(feeBps);
  const numerator = reserveIn * amountOut * BPS_BI;
  const denominator = (reserveOut - amountOut) * feeFactor;
  if (denominator <= ZERO_BI) return null;
  return numerator / denominator + ONE_BI;
}

function computePoolImpactBps(amountIn: bigint, reserveIn: bigint, reserveOut: bigint): number {
  if (amountIn <= ZERO_BI || reserveIn <= ZERO_BI || reserveOut <= ZERO_BI) return 10_000;
  const spotAtIn = (amountIn * reserveOut) / reserveIn;
  if (spotAtIn <= ZERO_BI) return 10_000;
  const noFeeOut = (amountIn * reserveOut) / (reserveIn + amountIn);
  if (noFeeOut >= spotAtIn) return 0;
  return Number(((spotAtIn - noFeeOut) * BPS_BI) / spotAtIn);
}

function combineImpactBps(bpsA: number, bpsB: number): number {
  const a = Math.max(0, Math.min(10_000, bpsA));
  const b = Math.max(0, Math.min(10_000, bpsB));
  return 10_000 - Math.floor(((10_000 - a) * (10_000 - b)) / 10_000);
}

function convertNativeFeeToUsdc(amountBase: bigint, unitDivisor: bigint, usdcPerUnit: bigint | null): bigint | null {
  if (amountBase <= ZERO_BI) return ZERO_BI;
  if (usdcPerUnit === null || usdcPerUnit <= ZERO_BI) return null;
  return ceilDiv(amountBase * usdcPerUnit, unitDivisor);
}

function convertTinybarsWithPool(tinybars: bigint, reserveIn: bigint, reserveOut: bigint, usdcPerHbar: bigint | null): bigint | null {
  if (tinybars <= ZERO_BI) return ZERO_BI;
  if (usdcPerHbar !== null && usdcPerHbar > ZERO_BI) {
    return ceilDiv(tinybars * usdcPerHbar, TINYBAR_PER_HBAR);
  }
  if (reserveIn > ZERO_BI && reserveOut > ZERO_BI) {
    return ceilDiv(tinybars * reserveOut, reserveIn);
  }
  return null;
}

function buildFeasibility(flags: Omit<Record<RouteFeasibilityStatus, boolean>, "unavailable">): {
  feasibility: Record<RouteFeasibilityStatus, boolean>;
  primaryStatus: RouteFeasibilityStatus;
} {
  const unavailable = !flags.supported || !flags.available;
  const feasibility: Record<RouteFeasibilityStatus, boolean> = {
    ...flags,
    unavailable,
  };

  let primaryStatus: RouteFeasibilityStatus;
  if (unavailable) {
    primaryStatus = flags.unverified && flags.supported ? "unverified" : "unavailable";
  } else if (flags.unverified) {
    primaryStatus = "unverified";
  } else if (flags.authorized && flags.economically_feasible && flags.temporally_feasible && flags.recoverable) {
    primaryStatus = "available";
  } else {
    primaryStatus = "supported";
  }

  return { feasibility, primaryStatus };
}

/**
 * Loads all workspace, policy, wallet, objective, and snapshot data inside one short read-only transaction,
 * releasing the database connection before any external DEX / RPC / Mirror Node call occurs.
 */
async function loadLiquidityDbContext(
  db: Database,
  userId: string,
  workspaceId: string,
  objectiveId: string | undefined,
  includeDbSnapshots: boolean
): Promise<LiquidityDbContext> {
  return transaction(db, userId, async (tx: Tx) => {
    await requireRole(tx, userId, workspaceId, ALL_MEMBERS);

    const wsRow = (
      await tx.query<Row>(
        "select id, environment, settlement_network, settlement_account_id, settlement_asset from workspaces where id = $1",
        [workspaceId]
      )
    ).rows[0];
    if (!wsRow) throw new StoreError("not_found", "Workspace not found.");

    const policyRow = (
      await tx.query<Row>(
        "select * from financial_policies where workspace_id = $1 order by version desc limit 1",
        [workspaceId]
      )
    ).rows[0];
    if (!policyRow) throw new StoreError("invalid", "Workspace financial policy missing.");

    const walletRows = (
      await tx.query<Row>(
        `select * from wallets
         where workspace_id = $1 and disabled_at is null
         order by (role = 'settlement') desc, (role = 'funding') desc, created_at asc`,
        [workspaceId]
      )
    ).rows;

    let objective: ObjectiveRecord | null = null;
    if (objectiveId !== undefined) {
      const validObjId = requireUuid(objectiveId, "objective");
      const objRow = (
        await tx.query<Row>("select * from objectives where workspace_id = $1 and id = $2", [workspaceId, validObjId])
      ).rows[0];
      if (!objRow) throw new StoreError("not_found", "Objective not found in this workspace.");
      objective = toRecord<ObjectiveRecord>(objRow);
    }

    const authDailyRow = await tx.query<{ used: string }>(
      `select coalesce(sum(max_amount_usdc), 0)::text as used from authorizations
       where workspace_id = $1 and revoked_at is null and created_at > now() - interval '24 hours'`,
      [workspaceId]
    );
    const ccUnlinkedRow = await tx.query<{ used: string }>(
      `select coalesce(sum(amount_in), 0)::text as used from cross_chain_transfers
       where workspace_id = $1 and execution_id is null
         and status not in ('failed', 'cancelled') and created_at > now() - interval '24 hours'`,
      [workspaceId]
    );

    const snapshots: SnapshotBalanceRow[] = [];
    if (includeDbSnapshots && walletRows.length > 0) {
      const snapRows = (
        await tx.query<Row>(
          `with latest as (
             select distinct on (wallet_id, network, asset_id)
               wallet_id, network, asset_id, amount, observed_at
             from asset_snapshots
             where workspace_id = $1
             order by wallet_id, network, asset_id, observed_at desc
           )
           select l.wallet_id, l.network, l.asset_id, l.amount::text as amount, l.observed_at,
             coalesce((
               select sum(a.amount)
               from capital_allocations a
               where a.workspace_id = $1
                 and a.wallet_id = l.wallet_id
                 and a.network = l.network
                 and a.asset_id = l.asset_id
                 and (
                   a.state in ('reserved', 'committed', 'in_flight')
                   or (a.state = 'finalized' and a.updated_at >= l.observed_at)
                 )
             ), 0)::text as held_amount
           from latest l`,
          [workspaceId]
        )
      ).rows;

      for (const r of snapRows) {
        snapshots.push({
          walletId: String(r.wallet_id),
          network: String(r.network) as NetworkId,
          assetId: String(r.asset_id),
          amount: String(r.amount),
          observedAt: r.observed_at instanceof Date ? r.observed_at.toISOString() : String(r.observed_at),
          heldAmount: String(r.held_amount),
        });
      }
    }

    const dailyUsedUsdc =
      BigInt(authDailyRow.rows[0]?.used ?? "0") + BigInt(ccUnlinkedRow.rows[0]?.used ?? "0");

    return {
      workspace: {
        id: String(wsRow.id),
        environment: wsRow.environment as FinancialEnvironment,
        settlementNetwork: wsRow.settlement_network as NetworkId,
        settlementAccountId: (wsRow.settlement_account_id as string | null) ?? null,
        settlementAsset: wsRow.settlement_asset as "USDC" | "HBAR",
      },
      policy: toRecord<FinancialPolicyRecord>(policyRow),
      wallets: walletRows.map((r) => toRecord<WalletRecord>(r)),
      objective,
      dailyUsedUsdc,
      snapshots,
    };
  });
}

function resolveSourceWalletState(
  dbCtx: LiquidityDbContext,
  stateSnapshot: FinancialStateSnapshot | undefined,
  network: NetworkId,
  assetId: string,
  nowMs: number,
  fallbackAddress: string
): SourceCapitalState {
  const cleanAsset = assetId.startsWith("0x") ? assetId.toLowerCase() : assetId;
  const networkWallets = dbCtx.wallets.filter((w) => w.network === network);
  const spendWallets = networkWallets.filter((w) => w.role === "funding" || w.role === "settlement");
  const readOnlyOnly = networkWallets.length > 0 && spendWallets.length === 0;

  if (stateSnapshot) {
    const matchingLedgers = stateSnapshot.ledgers.filter(
      (l) =>
        l.asset.network === network &&
        l.asset.assetId.toLowerCase() === cleanAsset.toLowerCase() &&
        (l.walletRole === "settlement" || l.walletRole === "funding")
    );
    if (matchingLedgers.length > 0) {
      let bestVerified: (typeof matchingLedgers)[number] | null = null;
      let anyUnverified = false;
      for (const l of matchingLedgers) {
        const isValid = l.availableCapital !== null && l.meta.verified && l.meta.freshness === "fresh";
        if (isValid) {
          if (!bestVerified || BigInt(l.availableCapital!) > BigInt(bestVerified.availableCapital!)) {
            bestVerified = l;
          }
        } else {
          anyUnverified = true;
        }
      }
      if (bestVerified) {
        const matchedWallet = spendWallets.find((w) => w.id === bestVerified.walletId) ?? spendWallets[0] ?? null;
        return {
          wallet: matchedWallet,
          address: bestVerified.walletAddress,
          availableCapital: BigInt(bestVerified.availableCapital!),
          observationStatus: "verified_fresh",
          readOnlyOnly,
          ownershipUnverified: matchedWallet ? network.startsWith("hedera-") && !matchedWallet.ownershipVerifiedAt : false,
        };
      }
      if (anyUnverified) {
        const first = matchingLedgers[0];
        const matchedWallet = spendWallets.find((w) => w.id === first.walletId) ?? spendWallets[0] ?? null;
        return {
          wallet: matchedWallet,
          address: first.walletAddress,
          availableCapital: null,
          observationStatus: "unverified_or_stale",
          readOnlyOnly,
          ownershipUnverified: matchedWallet ? network.startsWith("hedera-") && !matchedWallet.ownershipVerifiedAt : false,
        };
      }
    }
  }

  if (spendWallets.length > 0) {
    let bestSnap: { wallet: WalletRecord; available: bigint } | null = null;
    let sawStale = false;
    for (const w of spendWallets) {
      const snap = dbCtx.snapshots.find(
        (s) => s.walletId === w.id && s.network === network && s.assetId.toLowerCase() === cleanAsset.toLowerCase()
      );
      if (!snap) continue;
      const obsMs = Date.parse(snap.observedAt);
      if (!Number.isFinite(obsMs) || nowMs - obsMs > SNAPSHOT_MAX_AGE_MS) {
        sawStale = true;
        continue;
      }
      const avail = BigInt(exactSubFloorZero(snap.amount, snap.heldAmount));
      if (!bestSnap || avail > bestSnap.available) {
        bestSnap = { wallet: w, available: avail };
      }
    }
    if (bestSnap) {
      return {
        wallet: bestSnap.wallet,
        address: bestSnap.wallet.address,
        availableCapital: bestSnap.available,
        observationStatus: "verified_fresh",
        readOnlyOnly: false,
        ownershipUnverified: network.startsWith("hedera-") && !bestSnap.wallet.ownershipVerifiedAt,
      };
    }
    const primary = spendWallets[0];
    return {
      wallet: primary,
      address: primary.address,
      availableCapital: null,
      observationStatus: sawStale ? "unverified_or_stale" : "not_provided",
      readOnlyOnly: false,
      ownershipUnverified: network.startsWith("hedera-") && !primary.ownershipVerifiedAt,
    };
  }

  return {
    wallet: null,
    address: fallbackAddress,
    availableCapital: null,
    observationStatus: "not_provided",
    readOnlyOnly,
    ownershipUnverified: false,
  };
}

function checkObjectiveTemporal(objective: ObjectiveRecord | null, nowMs: number, estimatedSeconds: number | null, expiresAt: IsoTimestamp | null): {
  feasible: boolean;
  reasons: string[];
} {
  const reasons: string[] = [];
  if (expiresAt !== null) {
    const expMs = Date.parse(expiresAt);
    if (!Number.isFinite(expMs) || expMs <= nowMs) {
      reasons.push("Route quote has already expired.");
    }
  }
  if (objective) {
    const deadlineMs = Date.parse(objective.deadline);
    if (!Number.isFinite(deadlineMs) || deadlineMs <= nowMs) {
      reasons.push("Objective deadline has already passed.");
    } else if (estimatedSeconds !== null && nowMs + estimatedSeconds * 1000 > deadlineMs) {
      reasons.push(
        `Estimated settlement duration (${estimatedSeconds}s) exceeds remaining time before objective deadline.`
      );
    }
  }
  if (estimatedSeconds === null) {
    reasons.push("Estimated settlement duration is unavailable.");
  }
  return { feasible: reasons.length === 0, reasons };
}

function evaluateLocalAuthorization(
  dbCtx: LiquidityDbContext,
  trancheUsdc: bigint,
  sourceState: SourceCapitalState
): { authorized: boolean; blockers: string[] } {
  const { policy, objective, dailyUsedUsdc } = dbCtx;
  const perms = (policy.permissions ?? {}) as Record<string, unknown>;
  const blockers: string[] = [];

  if (perms.executionPaused) blockers.push("Workspace execution is paused by emergency controls.");
  if (!policy.allowedNetworks.includes("hedera")) blockers.push("Policy does not permit Hedera execution.");
  if (!policy.allowedOperations.includes("local-swap")) blockers.push("Policy does not permit local-swap operations.");
  if (sourceState.readOnlyOnly) blockers.push("Only read-only Hedera wallets are registered; no spending wallet is available.");

  const capExLimit = BigInt(policy.maxCapitalExpenditureUsdc ?? policy.maxDailySpendUsdc);
  if (trancheUsdc > BigInt(policy.maxPerOperationUsdc)) {
    blockers.push(`Amount (${trancheUsdc}) exceeds policy maxPerOperationUsdc (${policy.maxPerOperationUsdc}).`);
  }
  if (trancheUsdc > capExLimit) {
    blockers.push(`Amount (${trancheUsdc}) exceeds policy maxCapitalExpenditureUsdc (${capExLimit}).`);
  }
  if (dailyUsedUsdc + trancheUsdc > BigInt(policy.maxDailySpendUsdc)) {
    blockers.push(`Amount plus 24h usage (${dailyUsedUsdc}) exceeds policy maxDailySpendUsdc (${policy.maxDailySpendUsdc}).`);
  }

  if (objective) {
    if (!LIVE_OBJECTIVE_STATUSES.has(objective.status)) {
      blockers.push(`Objective status '${objective.status}' is not active for execution.`);
    }
    if (trancheUsdc > BigInt(objective.maxCapitalExpenditureUsdc)) {
      blockers.push(`Amount (${trancheUsdc}) exceeds objective maxCapitalExpenditureUsdc (${objective.maxCapitalExpenditureUsdc}).`);
    }
    const c = (objective.constraints ?? {}) as {
      allowedFundingSources?: string[];
      allowedFundingNetworks?: string[];
      allowedFundingAssets?: string[];
    };
    if (Array.isArray(c.allowedFundingSources) && c.allowedFundingSources.length > 0) {
      if (!c.allowedFundingSources.includes("hedera_local") && !c.allowedFundingSources.includes("hedera")) {
        blockers.push("Objective constraints disallow hedera_local funding.");
      }
    }
    if (Array.isArray(c.allowedFundingNetworks) && c.allowedFundingNetworks.length > 0 && !c.allowedFundingNetworks.includes("hedera")) {
      blockers.push("Objective constraints disallow Hedera network funding.");
    }
    if (Array.isArray(c.allowedFundingAssets) && c.allowedFundingAssets.length > 0 && !c.allowedFundingAssets.includes("HBAR")) {
      blockers.push("Objective constraints disallow HBAR funding.");
    }
  }

  return { authorized: blockers.length === 0, blockers };
}

function evaluateCrossChainAuthorization(
  dbCtx: LiquidityDbContext,
  trancheUsdc: bigint,
  sourceSymbol: "USDC" | "WETH",
  sourceState: SourceCapitalState
): { authorized: boolean; blockers: string[] } {
  const { policy, objective, dailyUsedUsdc } = dbCtx;
  const perms = (policy.permissions ?? {}) as Record<string, unknown>;
  const blockers: string[] = [];

  if (perms.executionPaused) blockers.push("Workspace execution is paused by emergency controls.");
  if (!policy.allowedNetworks.includes("hedera") || !policy.allowedNetworks.includes("unichain")) {
    blockers.push("Policy must permit both Unichain and Hedera execution networks.");
  }
  if (!policy.allowedOperations.includes("cross-chain-transfer")) {
    blockers.push("Policy does not permit cross-chain-transfer operations.");
  }
  if (!perms.allowCrossChainFunding) {
    blockers.push("Policy permission allowCrossChainFunding is disabled.");
  }
  if (sourceState.readOnlyOnly) {
    blockers.push("Only read-only Unichain wallets are registered; no funding wallet is available.");
  }

  const capExLimit = BigInt(policy.maxCapitalExpenditureUsdc ?? policy.maxDailySpendUsdc);
  if (trancheUsdc > BigInt(policy.maxPerOperationUsdc)) {
    blockers.push(`Amount (${trancheUsdc}) exceeds policy maxPerOperationUsdc (${policy.maxPerOperationUsdc}).`);
  }
  if (trancheUsdc > capExLimit) {
    blockers.push(`Amount (${trancheUsdc}) exceeds policy maxCapitalExpenditureUsdc (${capExLimit}).`);
  }
  if (dailyUsedUsdc + trancheUsdc > BigInt(policy.maxDailySpendUsdc)) {
    blockers.push(`Amount plus 24h usage (${dailyUsedUsdc}) exceeds policy maxDailySpendUsdc (${policy.maxDailySpendUsdc}).`);
  }

  if (objective) {
    if (!LIVE_OBJECTIVE_STATUSES.has(objective.status)) {
      blockers.push(`Objective status '${objective.status}' is not active for execution.`);
    }
    if (trancheUsdc > BigInt(objective.maxCapitalExpenditureUsdc)) {
      blockers.push(`Amount (${trancheUsdc}) exceeds objective maxCapitalExpenditureUsdc (${objective.maxCapitalExpenditureUsdc}).`);
    }
    const c = (objective.constraints ?? {}) as {
      allowCrossChainFunding?: boolean;
      allowedFundingSources?: string[];
      allowedFundingNetworks?: string[];
      allowedFundingAssets?: string[];
    };
    const objAllowsCrossChain =
      c.allowCrossChainFunding !== false &&
      Boolean(
        c.allowCrossChainFunding ||
          c.allowedFundingNetworks?.includes("unichain") ||
          c.allowedFundingSources?.includes("unichain") ||
          c.allowedFundingSources?.includes("mixed")
      );
    if (!objAllowsCrossChain) {
      blockers.push("Objective constraints disallow Unichain cross-chain funding.");
    }
    if (Array.isArray(c.allowedFundingAssets) && c.allowedFundingAssets.length > 0 && !c.allowedFundingAssets.includes(sourceSymbol)) {
      blockers.push(`Objective constraints disallow ${sourceSymbol} funding asset.`);
    }
  }

  return { authorized: blockers.length === 0, blockers };
}

function evaluateMixedAuthorization(
  dbCtx: LiquidityDbContext,
  localTrancheUsdc: bigint,
  crossChainTrancheUsdc: bigint,
  totalUsdc: bigint,
  hederaSource: SourceCapitalState,
  unichainSource: SourceCapitalState
): { authorized: boolean; blockers: string[] } {
  const { policy, objective, dailyUsedUsdc } = dbCtx;
  const perms = (policy.permissions ?? {}) as Record<string, unknown>;
  const blockers: string[] = [];

  if (perms.executionPaused) blockers.push("Workspace execution is paused by emergency controls.");
  if (!policy.allowedNetworks.includes("hedera") || !policy.allowedNetworks.includes("unichain")) {
    blockers.push("Policy must permit both Hedera and Unichain networks for mixed funding.");
  }
  if (!policy.allowedOperations.includes("local-swap") || !policy.allowedOperations.includes("cross-chain-transfer")) {
    blockers.push("Policy must permit both local-swap and cross-chain-transfer for mixed funding.");
  }
  if (!perms.allowCrossChainFunding || !perms.allowMixedFunding) {
    blockers.push("Policy permissions allowCrossChainFunding and allowMixedFunding must both be enabled.");
  }
  if (hederaSource.readOnlyOnly || unichainSource.readOnlyOnly) {
    blockers.push("Mixed funding requires active funding/settlement wallets rather than read-only wallets.");
  }

  const perOpCap = BigInt(policy.maxPerOperationUsdc);
  if (localTrancheUsdc > perOpCap || crossChainTrancheUsdc > perOpCap) {
    blockers.push(`Mixed tranche exceeds policy maxPerOperationUsdc (${policy.maxPerOperationUsdc}).`);
  }
  const capExLimit = BigInt(policy.maxCapitalExpenditureUsdc ?? policy.maxDailySpendUsdc);
  if (totalUsdc > capExLimit) {
    blockers.push(`Combined mixed funding (${totalUsdc}) exceeds policy maxCapitalExpenditureUsdc (${capExLimit}).`);
  }
  if (dailyUsedUsdc + totalUsdc > BigInt(policy.maxDailySpendUsdc)) {
    blockers.push(`Combined mixed funding plus 24h usage exceeds policy maxDailySpendUsdc (${policy.maxDailySpendUsdc}).`);
  }

  if (objective) {
    if (!LIVE_OBJECTIVE_STATUSES.has(objective.status)) {
      blockers.push(`Objective status '${objective.status}' is not active for execution.`);
    }
    if (totalUsdc > BigInt(objective.maxCapitalExpenditureUsdc)) {
      blockers.push(`Combined mixed funding (${totalUsdc}) exceeds objective maxCapitalExpenditureUsdc (${objective.maxCapitalExpenditureUsdc}).`);
    }
    const c = (objective.constraints ?? {}) as {
      allowCrossChainFunding?: boolean;
      allowedFundingSources?: string[];
      allowedFundingNetworks?: string[];
      allowedFundingAssets?: string[];
    };
    const allowsMixed =
      c.allowCrossChainFunding !== false &&
      (!Array.isArray(c.allowedFundingSources) ||
        c.allowedFundingSources.length === 0 ||
        c.allowedFundingSources.includes("mixed") ||
        ((c.allowedFundingSources.includes("hedera_local") || c.allowedFundingSources.includes("hedera")) &&
          c.allowedFundingSources.includes("unichain")));
    if (!allowsMixed) {
      blockers.push("Objective constraints disallow mixed funding.");
    }
    if (
      Array.isArray(c.allowedFundingNetworks) &&
      c.allowedFundingNetworks.length > 0 &&
      (!c.allowedFundingNetworks.includes("hedera") || !c.allowedFundingNetworks.includes("unichain"))
    ) {
      blockers.push("Objective constraints must allow both Hedera and Unichain networks for mixed funding.");
    }
    if (
      Array.isArray(c.allowedFundingAssets) &&
      c.allowedFundingAssets.length > 0 &&
      (!c.allowedFundingAssets.includes("HBAR") || !c.allowedFundingAssets.includes("USDC"))
    ) {
      blockers.push("Objective constraints must permit both HBAR and USDC for mixed funding.");
    }
  }

  return { authorized: blockers.length === 0, blockers };
}

async function defaultQuoteOftBridgeMainnet(input: {
  amountUsdt0: BaseUnits;
  slippageBps: number;
  recipientAccountId: string;
  senderAddress: string;
  hederaEvmAddress: string | null;
}): Promise<OftBridgeQuoteResult> {
  const unichainRpcUrl = resolveUnichainRpcUrl("unichain-mainnet");
  const uniClient = createPublicClient({ transport: http(unichainRpcUrl, { timeout: 8_000, retryCount: 0 }) });

  const recipientEvm = (input.hederaEvmAddress ?? evmAddress(input.recipientAccountId)).toLowerCase() as `0x${string}`;
  const recipientBytes32 = padHex(recipientEvm, { size: 32 }).toLowerCase() as `0x${string}`;
  const expectedPeer = padHex(USDT0_CONTRACTS.mainnet.hedera.oft, { size: 32 }).toLowerCase();
  const amountLD = BigInt(input.amountUsdt0);
  const minAmountLD = (amountLD * (BPS_BI - BigInt(input.slippageBps))) / BPS_BI;

  const sendParam = {
    dstEid: USDT0_CONTRACTS.mainnet.hedera.eid,
    to: recipientBytes32,
    amountLD,
    minAmountLD,
    extraOptions: "0x" as `0x${string}`,
    composeMsg: "0x" as `0x${string}`,
    oftCmd: "0x" as `0x${string}`,
  };

  const [peerRaw, oftTokenRaw, msgFeeRaw, gasPrice] = await Promise.all([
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
    uniClient.getGasPrice().catch(() => BigInt(0)),
  ]);

  const peerHex = String(peerRaw).toLowerCase();
  const peersVerified =
    peerHex === expectedPeer &&
    String(oftTokenRaw).toLowerCase() === USDT0_CONTRACTS.mainnet.unichain.token.toLowerCase();
  const feeTuple = msgFeeRaw as { nativeFee?: bigint; lzTokenFee?: bigint } | [bigint, bigint];
  const nativeFeeWei = Array.isArray(feeTuple) ? feeTuple[0] : (feeTuple.nativeFee ?? ZERO_BI);
  const lzTokenFeeWei = Array.isArray(feeTuple) ? feeTuple[1] : (feeTuple.lzTokenFee ?? ZERO_BI);
  const estimatedGasFeeWei = gasPrice > ZERO_BI ? gasPrice * BigInt(300_000) : ZERO_BI;

  return {
    supported: true,
    peersVerified,
    hederaPeerBytes32: peerHex,
    amountSentLD: amountLD.toString(),
    amountReceivedLD: amountLD.toString(),
    minAmountLD: minAmountLD.toString(),
    nativeFeeWei: nativeFeeWei.toString(),
    lzTokenFeeWei: lzTokenFeeWei.toString(),
    oftFeeLD: "0",
    estimatedGasFeeWei: estimatedGasFeeWei.toString(),
    estimatedDeliverySeconds: DEFAULT_CROSS_CHAIN_SECONDS,
  };
}

async function defaultQuoteSaucerV2Mainnet(amountUsdt0Str: BaseUnits): Promise<SaucerV2Usdt0QuoteResult> {
  const amountUsdt0 = BigInt(amountUsdt0Str);
  const usdt0Evm = USDT0_CONTRACTS.mainnet.hedera.tokenEvm.toLowerCase() as `0x${string}`;
  const usdcEvm = evmAddress(HEDERA_NETWORKS.mainnet.usdcAsset.identifier) as `0x${string}`;
  const factoryEvm = evmAddress(SAUCERSWAP_V2_MAINNET.factory) as `0x${string}`;
  const quoterEvm = evmAddress(SAUCERSWAP_V2_MAINNET.quoterV2) as `0x${string}`;
  const cfg = readServerConfig();
  const hederaJsonRpcUrl = cfg.hedera.network === "mainnet" ? cfg.hedera.jsonRpcUrl : "https://mainnet.hashio.io/api";
  const rpcClient = createPublicClient({ transport: http(hederaJsonRpcUrl, { timeout: 8_000, retryCount: 0 }) });

  let pool: `0x${string}` | null = null;
  try {
    const rawPool = await rpcClient.readContract({
      address: factoryEvm,
      abi: SAUCERSWAP_V2_FACTORY_ABI,
      functionName: "getPool",
      args: [usdt0Evm, usdcEvm, SAUCERSWAP_V2_POOL_FEE],
    });
    if (rawPool && rawPool.toLowerCase() !== ZERO_ADDRESS) pool = rawPool.toLowerCase() as `0x${string}`;
  } catch {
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
    if (decoded && decoded.toLowerCase() !== ZERO_ADDRESS) pool = decoded.toLowerCase() as `0x${string}`;
  }

  if (!pool) {
    return { available: false, pool: null, amountIn: amountUsdt0Str, amountOut: "0", detail: "No SaucerSwap V2 USDT0/USDC pool found." };
  }

  const fees = await mirror<{ fees: { gas: string; transaction_type: string }[] }>("mainnet", "/api/v1/network/fees").catch(() => null);
  const gasPriceTinybars = BigInt(fees?.fees.find((f) => f.transaction_type === "ContractCall")?.gas ?? "0");

  const quoteCalldata = encodeFunctionData({
    abi: SAUCERSWAP_V2_QUOTER_ABI,
    functionName: "quoteExactInputSingle",
    args: [{ tokenIn: usdt0Evm, tokenOut: usdcEvm, amountIn: amountUsdt0, fee: SAUCERSWAP_V2_POOL_FEE, sqrtPriceLimitX96: ZERO_BI }],
  });

  try {
    const raw = await contractCall("mainnet", { to: quoterEvm, data: quoteCalldata });
    const [amountOut, , , gasEstimate] = decodeFunctionResult({
      abi: SAUCERSWAP_V2_QUOTER_ABI,
      functionName: "quoteExactInputSingle",
      data: raw,
    }) as [bigint, bigint, number, bigint];
    const gasTinybars = gasPriceTinybars > ZERO_BI ? gasEstimate * gasPriceTinybars : ZERO_BI;
    return {
      available: amountOut > ZERO_BI,
      pool,
      feeTier: SAUCERSWAP_V2_POOL_FEE,
      amountIn: amountUsdt0Str,
      amountOut: amountOut.toString(),
      estimatedGasFeeTinybars: gasTinybars.toString(),
      quoteSource: "quoter_v2",
    };
  } catch {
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
    if (!unlocked || liquidity <= ZERO_BI || sqrtP <= ZERO_BI || spacing <= 0) {
      return { available: false, pool, amountIn: amountUsdt0Str, amountOut: "0", quoteSource: "pool_slot0_fallback", detail: "Pool locked or zero liquidity." };
    }
    const amountInAfterFee = (amountUsdt0 * (FEE_DENOM_BI - BigInt(fee))) / FEE_DENOM_BI;
    const zeroForOne = token0.toLowerCase() === usdt0Evm;
    let amountOut = ZERO_BI;
    if (zeroForOne) {
      const tickLower = Math.floor(tick / spacing) * spacing;
      const ticksAvail = Math.max(0, tick - tickLower);
      const maxDrop = (sqrtP * BigInt(ticksAvail) * BigInt(499)) / BigInt(10_000_000);
      const denom = liquidity * Q96 + amountInAfterFee * sqrtP;
      const nextSqrtP = (liquidity * Q96 * sqrtP) / denom;
      if (ticksAvail === 0 || sqrtP - nextSqrtP > maxDrop) {
        return { available: false, pool, amountIn: amountUsdt0Str, amountOut: "0", quoteSource: "pool_slot0_fallback", detail: "Crosses tick boundary." };
      }
      amountOut = (liquidity * (sqrtP - nextSqrtP)) / Q96;
    } else {
      const tickUpper = (Math.floor(tick / spacing) + 1) * spacing;
      const ticksAvail = Math.max(0, tickUpper - tick);
      const maxRise = (sqrtP * BigInt(ticksAvail) * BigInt(499)) / BigInt(10_000_000);
      const deltaSqrtP = (amountInAfterFee * Q96) / liquidity;
      if (ticksAvail === 0 || deltaSqrtP > maxRise) {
        return { available: false, pool, amountIn: amountUsdt0Str, amountOut: "0", quoteSource: "pool_slot0_fallback", detail: "Crosses tick boundary." };
      }
      const nextSqrtP = sqrtP + deltaSqrtP;
      amountOut = (liquidity * (nextSqrtP - sqrtP) * Q96) / (nextSqrtP * sqrtP);
    }
    const gasTinybars = gasPriceTinybars > ZERO_BI ? BigInt(180_000) * gasPriceTinybars : ZERO_BI;
    return {
      available: amountOut > ZERO_BI,
      pool,
      feeTier: Number(fee),
      amountIn: amountUsdt0Str,
      amountOut: amountOut.toString(),
      estimatedGasFeeTinybars: gasTinybars.toString(),
      quoteSource: "pool_slot0_fallback",
    };
  }
}

interface LocalEvaluation {
  candidate: ExecutableRouteCandidate;
  pool: SaucerV1PoolQuote | null;
  hbarUsdcRate: bigint | null;
  estimatedGasTinybars: bigint;
  recipientAccess: HederaTokenAccessResult | null;
}

async function evaluateHederaLocalCandidate(params: {
  dbCtx: LiquidityDbContext;
  stateSnapshot: FinancialStateSnapshot | undefined;
  targetNetwork: NetworkId;
  targetAsset: AssetIdentity;
  requiredAmount: BaseUnits;
  effectiveMaxSlippageBps: number;
  effectiveMaxExecutionCostUsdc: bigint | null;
  nowMs: number;
  nowIso: IsoTimestamp;
  recipientAccount: string;
  hederaSource: SourceCapitalState;
  hasMockedAdapters: boolean;
  adapters?: LiquidityQuoteAdapters;
  limitations: Set<string>;
}): Promise<LocalEvaluation> {
  const {
    dbCtx,
    stateSnapshot,
    targetNetwork,
    targetAsset,
    requiredAmount,
    effectiveMaxSlippageBps,
    effectiveMaxExecutionCostUsdc,
    nowMs,
    nowIso,
    recipientAccount,
    hederaSource,
    hasMockedAdapters,
    adapters,
    limitations,
  } = params;

  const env = dbCtx.workspace.environment;
  const hNet: HederaNet = targetNetwork === "hedera-mainnet" ? "mainnet" : "testnet";
  const hbarAsset = resolveAssetIdentity(
    targetNetwork.startsWith("hedera-") ? targetNetwork : env === "mainnet" ? "hedera-mainnet" : "hedera-testnet",
    "HBAR"
  );
  const expectedUsdcId = HEDERA_NETWORKS[env === "mainnet" ? "mainnet" : "testnet"].usdcAsset.identifier;
  const routeId = "hedera_local:saucerswap_v1:hbar_to_usdc";
  const requestedBi = BigInt(requiredAmount);
  const authCheck = evaluateLocalAuthorization(dbCtx, requestedBi, hederaSource);
  const usdcPerHbarOverride = adapters?.pricing?.usdcPerHbar ? BigInt(parseExactBaseUnits(adapters.pricing.usdcPerHbar, "usdcPerHbar", false)) : null;

  const zeroCosts: RouteCostBreakdown = {
    protocolFeeBaseUnits: "0",
    protocolFeeAsset: hbarAsset,
    networkFeeBaseUnits: "0",
    networkFeeAsset: hbarAsset,
    bridgeFeeBaseUnits: "0",
    bridgeFeeAsset: null,
    totalEstimatedCostUsdc: null,
  };

  if (env === "demo" || !targetNetwork.startsWith("hedera-") || targetAsset.assetId !== expectedUsdcId) {
    const reason =
      env === "demo"
        ? DEMO_UNAVAILABLE_REASON
        : `SaucerSwap V1 local route targets settlement USDC (${expectedUsdcId}) on Hedera; received ${targetAsset.key}.`;
    const { feasibility, primaryStatus } = buildFeasibility({
      supported: false,
      available: false,
      authorized: authCheck.authorized,
      economically_feasible: false,
      temporally_feasible: false,
      recoverable: false,
      unverified: false,
    });
    return {
      candidate: {
        routeId,
        category: "hedera_local",
        protocols: ["saucerswap-v1"],
        operations: ["local-swap"],
        sourceAsset: hbarAsset,
        destinationAsset: targetAsset,
        mode: "exact_output",
        requestedAmount: requiredAmount,
        spotReferenceOut: null,
        executableAmountIn: null,
        executableExpectedOut: null,
        executableMinOut: null,
        priceImpactBps: null,
        maxSlippageBps: effectiveMaxSlippageBps,
        poolReserves: null,
        minimumTransactionAmount: "1",
        approvalRequired: false,
        associationSatisfied: false,
        destinationCompatible: false,
        estimatedSettlementSeconds: null,
        quotedAt: null,
        expiresAt: null,
        costs: zeroCosts,
        feasibility,
        primaryStatus,
        blockers: [reason, ...authCheck.blockers],
        epistemic: "observed",
      },
      pool: null,
      hbarUsdcRate: usdcPerHbarOverride,
      estimatedGasTinybars: ZERO_BI,
      recipientAccess: null,
    };
  }

  const blockers: string[] = [...authCheck.blockers];

  let cachedRecipientAccess: HederaTokenAccessResult | null = null;
  if (!adapters?.hederaAccess?.inspectTokenAccess && stateSnapshot) {
    const destLedger = stateSnapshot.ledgers.find(
      (l) =>
        l.asset.network === targetNetwork &&
        l.asset.assetId === targetAsset.assetId &&
        l.walletAddress === recipientAccount &&
        l.tokenAssociated !== null
    );
    if (destLedger) {
      cachedRecipientAccess = { exists: true, associated: Boolean(destLedger.tokenAssociated), autoAssociation: false };
    }
  }

  const [poolOutcome, accessOutcome] = await Promise.all([
    (async (): Promise<{ pool: SaucerV1PoolQuote | null; poolReadError: string | null }> => {
      try {
        if (adapters?.saucerV1?.getPool) {
          return {
            pool: await adapters.saucerV1.getPool({
              network: targetNetwork as "hedera-testnet" | "hedera-mainnet",
              tokenOut: targetAsset.assetId,
            }),
            poolReadError: null,
          };
        }
        if (!adapters?.saucerV1?.quoteSwap) {
          const livePool = await saucerV1Liquidity(hNet, targetAsset.assetId);
          return {
            pool: {
              available: livePool.available,
              pool: livePool.pool,
              reserveIn: livePool.reserveIn,
              reserveOut: livePool.reserveOut,
              feeBps: livePool.feeBps,
            },
            poolReadError: null,
          };
        }
        return { pool: null, poolReadError: null };
      } catch (err) {
        return {
          pool: null,
          poolReadError: err instanceof Error ? err.message : "SaucerSwap V1 pool query failed.",
        };
      }
    })(),
    (async (): Promise<{
      recipientAccess: HederaTokenAccessResult | null;
      accessUnverified: boolean;
      errorMsg: string | null;
    }> => {
      if (adapters?.hederaAccess?.inspectTokenAccess) {
        try {
          return {
            recipientAccess: await adapters.hederaAccess.inspectTokenAccess(hNet, recipientAccount, targetAsset.assetId),
            accessUnverified: false,
            errorMsg: null,
          };
        } catch (err) {
          return {
            recipientAccess: null,
            accessUnverified: true,
            errorMsg: `Destination USDC token access check failed: ${err instanceof Error ? err.message : "unavailable"}.`,
          };
        }
      }
      if (cachedRecipientAccess) {
        return { recipientAccess: cachedRecipientAccess, accessUnverified: false, errorMsg: null };
      }
      if (!hasMockedAdapters) {
        try {
          return {
            recipientAccess: await hederaInspectTokenAccess(hNet, recipientAccount, targetAsset.assetId),
            accessUnverified: false,
            errorMsg: null,
          };
        } catch (err) {
          return {
            recipientAccess: null,
            accessUnverified: true,
            errorMsg: `Destination USDC token access check failed: ${err instanceof Error ? err.message : "unavailable"}.`,
          };
        }
      }
      return {
        recipientAccess: null,
        accessUnverified: true,
        errorMsg: "Destination Hedera USDC token association was not verified by adapters or stateSnapshot.",
      };
    })(),
  ]);

  const { pool, poolReadError } = poolOutcome;
  if (poolReadError) blockers.push(poolReadError);
  const { recipientAccess, accessUnverified, errorMsg: accessErrorMsg } = accessOutcome;
  if (accessErrorMsg) blockers.push(accessErrorMsg);

  const associationSatisfied = Boolean(
    recipientAccess && recipientAccess.exists && (recipientAccess.associated || recipientAccess.autoAssociation)
  );
  if (recipientAccess && !associationSatisfied) {
    blockers.push(
      !recipientAccess.exists
        ? `Destination Hedera account ${recipientAccount} does not exist.`
        : `Destination Hedera account ${recipientAccount} is not associated with USDC (${targetAsset.assetId}) and auto-association is disabled.`
    );
  }

  const rIn = pool ? BigInt(pool.reserveIn) : ZERO_BI;
  const rOut = pool ? BigInt(pool.reserveOut) : ZERO_BI;
  const poolReserves = pool?.available && rIn > ZERO_BI && rOut > ZERO_BI ? { reserveIn: pool.reserveIn, reserveOut: pool.reserveOut } : null;
  const derivedHbarRate = rIn > ZERO_BI && rOut > ZERO_BI ? (rOut * TINYBAR_PER_HBAR) / rIn : null;
  const hbarUsdcRate = usdcPerHbarOverride ?? derivedHbarRate;
  const estimatedSettlementSeconds = adapters?.timingSeconds?.hederaLocal ?? DEFAULT_HEDERA_LOCAL_SECONDS;

  if (hederaSource.observationStatus === "unverified_or_stale") {
    blockers.push("Hedera HBAR balance observation is missing, stale, or unverified.");
  } else if (hederaSource.observationStatus === "not_provided") {
    limitations.add("Hedera source wallet HBAR balance observation was not supplied; local liquidity reflects pool depth and association state.");
  }
  if (hederaSource.ownershipUnverified) {
    blockers.push("Hedera source wallet ownership has not been cryptographically verified.");
  }

  // Pool unavailable or transport failure
  if (poolReadError || (pool && (!pool.available || rIn <= ZERO_BI || rOut <= ZERO_BI))) {
    if (pool && !pool.available) {
      blockers.push("SaucerSwap V1 WHBAR/USDC pool has zero active liquidity.");
    }
    const { feasibility, primaryStatus } = buildFeasibility({
      supported: true,
      available: false,
      authorized: authCheck.authorized,
      economically_feasible: false,
      temporally_feasible: checkObjectiveTemporal(dbCtx.objective, nowMs, estimatedSettlementSeconds, null).feasible,
      recoverable: false,
      unverified: Boolean(poolReadError) || accessUnverified || hederaSource.observationStatus === "unverified_or_stale" || hederaSource.ownershipUnverified,
    });
    return {
      candidate: {
        routeId,
        category: "hedera_local",
        protocols: ["saucerswap-v1"],
        operations: ["local-swap"],
        sourceAsset: hbarAsset,
        destinationAsset: targetAsset,
        mode: "exact_output",
        requestedAmount: requiredAmount,
        spotReferenceOut: null,
        executableAmountIn: null,
        executableExpectedOut: null,
        executableMinOut: null,
        priceImpactBps: null,
        maxSlippageBps: effectiveMaxSlippageBps,
        poolReserves,
        minimumTransactionAmount: "1",
        approvalRequired: false,
        associationSatisfied,
        destinationCompatible: associationSatisfied,
        estimatedSettlementSeconds,
        quotedAt: null,
        expiresAt: null,
        costs: zeroCosts,
        feasibility,
        primaryStatus,
        blockers,
        epistemic: poolReadError ? "unknown" : "observed",
      },
      pool,
      hbarUsdcRate,
      estimatedGasTinybars: ZERO_BI,
      recipientAccess,
    };
  }

  // Oversized swap exceeding pool depth — never treat spot price as proof of acquisition!
  if (pool && requestedBi >= rOut) {
    const spotRef =
      hederaSource.availableCapital !== null && hederaSource.availableCapital > ZERO_BI
        ? ((hederaSource.availableCapital * rOut) / rIn).toString()
        : requiredAmount;
    blockers.push(
      `Requested output (${requiredAmount}) meets or exceeds SaucerSwap V1 pool reserveOut (${pool.reserveOut}); pool depth cannot satisfy swap regardless of spot reference.`
    );
    const { feasibility, primaryStatus } = buildFeasibility({
      supported: true,
      available: false,
      authorized: authCheck.authorized,
      economically_feasible: false,
      temporally_feasible: checkObjectiveTemporal(dbCtx.objective, nowMs, estimatedSettlementSeconds, null).feasible,
      recoverable: associationSatisfied,
      unverified: accessUnverified || hederaSource.observationStatus === "unverified_or_stale" || hederaSource.ownershipUnverified,
    });
    return {
      candidate: {
        routeId,
        category: "hedera_local",
        protocols: ["saucerswap-v1"],
        operations: ["local-swap"],
        sourceAsset: hbarAsset,
        destinationAsset: targetAsset,
        mode: "exact_output",
        requestedAmount: requiredAmount,
        spotReferenceOut: spotRef,
        executableAmountIn: null,
        executableExpectedOut: null,
        executableMinOut: null,
        priceImpactBps: null,
        maxSlippageBps: effectiveMaxSlippageBps,
        poolReserves,
        minimumTransactionAmount: getAmmAmountIn(ONE_BI, rIn, rOut, pool.feeBps)?.toString() ?? "1",
        approvalRequired: false,
        associationSatisfied,
        destinationCompatible: associationSatisfied,
        estimatedSettlementSeconds,
        quotedAt: nowIso,
        expiresAt: null,
        costs: zeroCosts,
        feasibility,
        primaryStatus,
        blockers,
        epistemic: "derived",
      },
      pool,
      hbarUsdcRate,
      estimatedGasTinybars: BigInt(DEFAULT_LOCAL_GAS_TINYBARS),
      recipientAccess,
    };
  }

  // Obtain executable SaucerSwap V1 quote
  let quote: SaucerV1SwapQuoteResult | null = null;
  let quoteError: string | null = null;
  const boundedSlippageBps = Math.min(effectiveMaxSlippageBps, 1000);

  try {
    if (adapters?.saucerV1?.quoteSwap) {
      quote = await adapters.saucerV1.quoteSwap({
        network: targetNetwork as "hedera-testnet" | "hedera-mainnet",
        tokenOut: targetAsset.assetId,
        amountOut: requiredAmount,
        slippageBps: boundedSlippageBps,
        sender: hederaSource.address,
        recipient: recipientAccount,
      });
    } else if (pool) {
      const amountInBi = getAmmAmountIn(requestedBi, rIn, rOut, pool.feeBps);
      if (amountInBi === null) {
        quoteError = "Insufficient SaucerSwap V1 pool depth for exact output swap.";
      } else {
        const slipBi = BigInt(boundedSlippageBps);
        const maxAmountInBi = ceilDiv(amountInBi * (BPS_BI + slipBi), BPS_BI);
        const spotValueOutBi = (maxAmountInBi * rOut) / rIn;
        const protocolFeeBi = ceilDiv(amountInBi * BigInt(pool.feeBps), BPS_BI);
        const impact = computePoolImpactBps(amountInBi, rIn, rOut);
        quote = {
          mode: "exact_output",
          amountIn: amountInBi.toString(),
          maxAmountIn: maxAmountInBi.toString(),
          expectedOut: requiredAmount,
          minOut: requiredAmount,
          priceImpactBps: impact,
          spotValueOut: spotValueOutBi.toString(),
          protocolFeeBps: pool.feeBps,
          protocolFee: protocolFeeBi.toString(),
          estimatedNetworkFee: DEFAULT_LOCAL_GAS_TINYBARS,
          association: {
            required: !associationSatisfied,
            satisfied: associationSatisfied,
            detail: associationSatisfied ? "Recipient associated." : "Recipient requires USDC association.",
          },
          simulation: { status: "succeeded", detail: "Derived from SaucerSwap V1 constant-product reserves." },
          quotedAt: nowIso,
          expiresAt: new Date(nowMs + QUOTE_TTL_MS).toISOString(),
          epistemic: "derived",
        };
      }
    } else {
      const liveRes = await saucerV1QuoteSwap(hNet, {
        tokenOut: targetAsset.assetId,
        amountOut: requiredAmount,
        slippageBps: boundedSlippageBps,
        sender: hederaSource.address,
        recipient: recipientAccount,
      });
      quote = {
        mode: liveRes.quote.mode,
        amountIn: liveRes.quote.amountIn,
        maxAmountIn: liveRes.quote.maxAmountIn,
        expectedOut: liveRes.quote.expectedOut,
        minOut: liveRes.quote.minOut,
        priceImpactBps: liveRes.quote.priceImpactBps,
        maxLossBps: liveRes.quote.maxLossBps,
        spotValueOut: liveRes.quote.spotValueOut,
        protocolFeeBps: liveRes.quote.protocolFeeBps,
        protocolFee: liveRes.quote.protocolFee,
        estimatedNetworkFee: liveRes.quote.estimatedNetworkFee,
        maxNetworkFee: liveRes.quote.maxNetworkFee,
        association: liveRes.quote.association,
        simulation: liveRes.quote.simulation,
        quotedAt: liveRes.quote.quotedAt,
        expiresAt: liveRes.quote.expiresAt,
        epistemic: "observed",
      };
    }
  } catch (err) {
    quoteError = err instanceof Error ? err.message : "SaucerSwap V1 quote failed.";
  }

  if (!quote || quoteError) {
    blockers.push(quoteError ?? "SaucerSwap V1 quote unavailable.");
    const { feasibility, primaryStatus } = buildFeasibility({
      supported: true,
      available: false,
      authorized: authCheck.authorized,
      economically_feasible: false,
      temporally_feasible: checkObjectiveTemporal(dbCtx.objective, nowMs, estimatedSettlementSeconds, null).feasible,
      recoverable: false,
      unverified: Boolean(quoteError) || accessUnverified || hederaSource.observationStatus === "unverified_or_stale" || hederaSource.ownershipUnverified,
    });
    return {
      candidate: {
        routeId,
        category: "hedera_local",
        protocols: ["saucerswap-v1"],
        operations: ["local-swap"],
        sourceAsset: hbarAsset,
        destinationAsset: targetAsset,
        mode: "exact_output",
        requestedAmount: requiredAmount,
        spotReferenceOut: null,
        executableAmountIn: null,
        executableExpectedOut: null,
        executableMinOut: null,
        priceImpactBps: null,
        maxSlippageBps: effectiveMaxSlippageBps,
        poolReserves,
        minimumTransactionAmount: pool ? (getAmmAmountIn(ONE_BI, rIn, rOut, pool.feeBps)?.toString() ?? "1") : "1",
        approvalRequired: false,
        associationSatisfied,
        destinationCompatible: associationSatisfied,
        estimatedSettlementSeconds,
        quotedAt: null,
        expiresAt: null,
        costs: zeroCosts,
        feasibility,
        primaryStatus,
        blockers,
        epistemic: "unknown",
      },
      pool,
      hbarUsdcRate,
      estimatedGasTinybars: ZERO_BI,
      recipientAccess,
    };
  }

  const amountInBi = BigInt(quote.amountIn);
  const maxAmountInBi = BigInt(quote.maxAmountIn);
  const expectedOutBi = BigInt(quote.expectedOut);
  const minOutBi = BigInt(quote.minOut);
  const estNetFeeBi = BigInt(quote.estimatedNetworkFee);
  const protocolFeeBi = BigInt(quote.protocolFee);
  const spotRefBi = rIn > ZERO_BI && rOut > ZERO_BI ? (amountInBi * rOut) / rIn : BigInt(quote.spotValueOut);
  const computedImpact = rIn > ZERO_BI && rOut > ZERO_BI ? computePoolImpactBps(amountInBi, rIn, rOut) : quote.priceImpactBps;
  const priceImpactBps = Math.max(quote.priceImpactBps, computedImpact);

  const effectiveAssoc = recipientAccess ? associationSatisfied : quote.association.satisfied;
  if (!recipientAccess && !quote.association.satisfied) {
    blockers.push(quote.association.detail);
  }
  if (quote.simulation?.status === "failed") {
    blockers.push(`SaucerSwap V1 simulation failed: ${quote.simulation.detail}`);
  }

  const withinPoolOutput = expectedOutBi >= requestedBi && minOutBi > ZERO_BI;
  if (!withinPoolOutput) {
    blockers.push(`Executable quote output (${quote.expectedOut}) is below required amount (${requiredAmount}).`);
  }

  const withinSlippage = priceImpactBps <= effectiveMaxSlippageBps;
  if (!withinSlippage) {
    blockers.push(`Nonlinear AMM price impact (${priceImpactBps} bps) exceeds max slippage (${effectiveMaxSlippageBps} bps).`);
  }

  const hbarRequired = maxAmountInBi + estNetFeeBi;
  const walletSufficient = hederaSource.availableCapital === null || hederaSource.availableCapital >= hbarRequired;
  if (!walletSufficient) {
    blockers.push(
      `Available unencumbered HBAR (${hederaSource.availableCapital}) is below required executable input + gas (${hbarRequired}).`
    );
  }

  const totalHbarFees = protocolFeeBi + estNetFeeBi;
  const fallbackPoolRateNumerator = BigInt(quote.spotValueOut);
  const fallbackPoolRateDenom = maxAmountInBi > ZERO_BI ? maxAmountInBi : ONE_BI;
  const totalCostUsdcBi =
    convertTinybarsWithPool(totalHbarFees, rIn, rOut, usdcPerHbarOverride) ??
    (fallbackPoolRateNumerator > ZERO_BI ? ceilDiv(totalHbarFees * fallbackPoolRateNumerator, fallbackPoolRateDenom) : null);

  const costs: RouteCostBreakdown = {
    protocolFeeBaseUnits: quote.protocolFee,
    protocolFeeAsset: hbarAsset,
    networkFeeBaseUnits: quote.estimatedNetworkFee,
    networkFeeAsset: hbarAsset,
    bridgeFeeBaseUnits: "0",
    bridgeFeeAsset: null,
    totalEstimatedCostUsdc: totalCostUsdcBi !== null ? totalCostUsdcBi.toString() : null,
  };

  let withinCostCap = true;
  if (totalCostUsdcBi !== null) {
    if (effectiveMaxExecutionCostUsdc !== null && totalCostUsdcBi > effectiveMaxExecutionCostUsdc) {
      withinCostCap = false;
      blockers.push(
        `Estimated execution cost (${totalCostUsdcBi} USDC units) exceeds maxExecutionCostUsdc (${effectiveMaxExecutionCostUsdc}).`
      );
    }
    if (totalCostUsdcBi >= expectedOutBi) {
      withinCostCap = false;
      blockers.push("Estimated execution cost meets or exceeds expected USDC output.");
    }
  }

  const temporal = checkObjectiveTemporal(dbCtx.objective, nowMs, estimatedSettlementSeconds, quote.expiresAt);
  if (!temporal.feasible) blockers.push(...temporal.reasons);

  const simOk = quote.simulation ? quote.simulation.status === "succeeded" : true;
  const available = withinPoolOutput && withinSlippage && effectiveAssoc && simOk && walletSufficient;
  const economicallyFeasible = withinPoolOutput && withinSlippage && withinCostCap;
  const unverified =
    accessUnverified ||
    hederaSource.observationStatus === "unverified_or_stale" ||
    hederaSource.ownershipUnverified ||
    quote.epistemic === "unknown" ||
    quote.epistemic === "simulated";

  const { feasibility, primaryStatus } = buildFeasibility({
    supported: true,
    available,
    authorized: authCheck.authorized,
    economically_feasible: economicallyFeasible,
    temporally_feasible: temporal.feasible,
    recoverable: effectiveAssoc && simOk,
    unverified,
  });

  const minTxAmount = pool ? (getAmmAmountIn(ONE_BI, rIn, rOut, pool.feeBps)?.toString() ?? "1") : "1";

  return {
    candidate: {
      routeId,
      category: "hedera_local",
      protocols: ["saucerswap-v1"],
      operations: ["local-swap"],
      sourceAsset: hbarAsset,
      destinationAsset: targetAsset,
      mode: quote.mode,
      requestedAmount: requiredAmount,
      spotReferenceOut: spotRefBi.toString(),
      executableAmountIn: quote.amountIn,
      executableExpectedOut: quote.expectedOut,
      executableMinOut: quote.minOut,
      priceImpactBps,
      maxSlippageBps: effectiveMaxSlippageBps,
      poolReserves,
      minimumTransactionAmount: minTxAmount,
      approvalRequired: false,
      associationSatisfied: effectiveAssoc,
      destinationCompatible: effectiveAssoc,
      estimatedSettlementSeconds,
      quotedAt: quote.quotedAt,
      expiresAt: quote.expiresAt,
      costs,
      feasibility,
      primaryStatus,
      blockers,
      epistemic: quote.epistemic ?? (adapters?.saucerV1?.quoteSwap ? "observed" : "derived"),
    },
    pool,
    hbarUsdcRate,
    estimatedGasTinybars: estNetFeeBi,
    recipientAccess,
  };
}

interface CrossChainEvaluation {
  candidate: ExecutableRouteCandidate;
  hederaV2GasTinybars: bigint;
  unichainGasWei: bigint;
  bridgeFeeWei: bigint;
  protocolFeeUsdc: bigint | null;
  usdcPerEth: bigint | null;
  recipientUsdt0Access: HederaTokenAccessResult | null;
  recipientUsdcAccess: HederaTokenAccessResult | null;
  quotedMaxSourceIn: bigint | null;
}

async function evaluateCrossChainCandidate(params: {
  dbCtx: LiquidityDbContext;
  stateSnapshot: FinancialStateSnapshot | undefined;
  targetNetwork: NetworkId;
  targetAsset: AssetIdentity;
  requiredAmount: BaseUnits;
  sourceSymbol: "USDC" | "WETH";
  effectiveMaxSlippageBps: number;
  effectiveMaxExecutionCostUsdc: bigint | null;
  nowMs: number;
  nowIso: IsoTimestamp;
  recipientAccount: string;
  unichainSource: SourceCapitalState;
  unichainEthState: SourceCapitalState;
  hbarUsdcRate: bigint | null;
  usdcPerEthInit: bigint | null;
  hasMockedAdapters: boolean;
  adapters?: LiquidityQuoteAdapters;
  limitations: Set<string>;
}): Promise<CrossChainEvaluation> {
  const {
    dbCtx,
    stateSnapshot,
    targetNetwork,
    targetAsset,
    requiredAmount,
    sourceSymbol,
    effectiveMaxSlippageBps,
    effectiveMaxExecutionCostUsdc,
    nowMs,
    nowIso,
    recipientAccount,
    unichainSource,
    unichainEthState,
    hbarUsdcRate,
    usdcPerEthInit,
    hasMockedAdapters,
    adapters,
    limitations,
  } = params;

  const env = dbCtx.workspace.environment;
  const uniEnv: UnichainEnvironment = env === "mainnet" ? "unichain-mainnet" : "unichain-sepolia";
  const uniContracts = UNICHAIN_PROTOCOL_CONTRACTS[uniEnv];
  const sourceAsset = resolveAssetIdentity(uniEnv, sourceSymbol === "WETH" ? uniContracts.weth : uniContracts.usdc);
  const uniEthAsset = resolveAssetIdentity(uniEnv, "ETH");
  const routeId =
    sourceSymbol === "WETH"
      ? "cross_chain:unichain_weth_to_hedera_usdc"
      : "cross_chain:unichain_usdc_to_hedera_usdc";
  const requestedBi = BigInt(requiredAmount);
  const authCheck = evaluateCrossChainAuthorization(dbCtx, requestedBi, sourceSymbol, unichainSource);

  const emptyCosts: RouteCostBreakdown = {
    protocolFeeBaseUnits: "0",
    protocolFeeAsset: targetAsset,
    networkFeeBaseUnits: "0",
    networkFeeAsset: uniEthAsset,
    bridgeFeeBaseUnits: "0",
    bridgeFeeAsset: null,
    totalEstimatedCostUsdc: null,
  };

  const expectedMainnetUsdcId = HEDERA_NETWORKS.mainnet.usdcAsset.identifier;
  if (env === "testnet" || env === "demo") {
    const reason = env === "testnet" ? TESTNET_UNSUPPORTED_REASON : DEMO_UNAVAILABLE_REASON;
    const { feasibility, primaryStatus } = buildFeasibility({
      supported: false,
      available: false,
      authorized: authCheck.authorized,
      economically_feasible: false,
      temporally_feasible: false,
      recoverable: false,
      unverified: false,
    });
    return {
      candidate: {
        routeId,
        category: "cross_chain",
        protocols: ["uniswap-v3", "usdt0-oft-v2", "saucerswap-v2"],
        operations: ["uniswap-swap", "cross-chain-transfer", "local-swap"],
        sourceAsset,
        destinationAsset: targetAsset,
        mode: "exact_output",
        requestedAmount: requiredAmount,
        spotReferenceOut: null,
        executableAmountIn: null,
        executableExpectedOut: null,
        executableMinOut: null,
        priceImpactBps: null,
        maxSlippageBps: effectiveMaxSlippageBps,
        poolReserves: null,
        minimumTransactionAmount: "1",
        approvalRequired: true,
        associationSatisfied: false,
        destinationCompatible: false,
        estimatedSettlementSeconds: null,
        quotedAt: null,
        expiresAt: null,
        costs: emptyCosts,
        feasibility,
        primaryStatus,
        blockers: [reason, ...authCheck.blockers],
        epistemic: "observed",
      },
      hederaV2GasTinybars: ZERO_BI,
      unichainGasWei: ZERO_BI,
      bridgeFeeWei: ZERO_BI,
      protocolFeeUsdc: null,
      usdcPerEth: usdcPerEthInit,
      recipientUsdt0Access: null,
      recipientUsdcAccess: null,
      quotedMaxSourceIn: null,
    };
  }

  if (targetNetwork !== "hedera-mainnet" || targetAsset.assetId !== expectedMainnetUsdcId) {
    const reason = `Cross-chain USDT0 OFT + SaucerSwap V2 settles in Hedera Mainnet USDC (${expectedMainnetUsdcId}); requested ${targetAsset.key}.`;
    const { feasibility, primaryStatus } = buildFeasibility({
      supported: false,
      available: false,
      authorized: authCheck.authorized,
      economically_feasible: false,
      temporally_feasible: false,
      recoverable: false,
      unverified: false,
    });
    return {
      candidate: {
        routeId,
        category: "cross_chain",
        protocols: ["uniswap-v3", "usdt0-oft-v2", "saucerswap-v2"],
        operations: ["uniswap-swap", "cross-chain-transfer", "local-swap"],
        sourceAsset,
        destinationAsset: targetAsset,
        mode: "exact_output",
        requestedAmount: requiredAmount,
        spotReferenceOut: null,
        executableAmountIn: null,
        executableExpectedOut: null,
        executableMinOut: null,
        priceImpactBps: null,
        maxSlippageBps: effectiveMaxSlippageBps,
        poolReserves: null,
        minimumTransactionAmount: "1",
        approvalRequired: true,
        associationSatisfied: false,
        destinationCompatible: false,
        estimatedSettlementSeconds: null,
        quotedAt: null,
        expiresAt: null,
        costs: emptyCosts,
        feasibility,
        primaryStatus,
        blockers: [reason, ...authCheck.blockers],
        epistemic: "observed",
      },
      hederaV2GasTinybars: ZERO_BI,
      unichainGasWei: ZERO_BI,
      bridgeFeeWei: ZERO_BI,
      protocolFeeUsdc: null,
      usdcPerEth: usdcPerEthInit,
      recipientUsdt0Access: null,
      recipientUsdcAccess: null,
      quotedMaxSourceIn: null,
    };
  }

  const blockers: string[] = [...authCheck.blockers];
  const hederaUsdt0Id = USDT0_CONTRACTS.mainnet.hedera.tokenId;
  const hederaUsdcId = HEDERA_NETWORKS.mainnet.usdcAsset.identifier;
  const boundedSlippageBps = Math.min(effectiveMaxSlippageBps, 1000);

  // 1) Check destination Hedera USDT0 & USDC token associations
  let recipientUsdt0Access: HederaTokenAccessResult | null = null;
  let recipientUsdcAccess: HederaTokenAccessResult | null = null;
  let accessUnverified = false;

  if (adapters?.hederaAccess?.inspectTokenAccess) {
    try {
      [recipientUsdt0Access, recipientUsdcAccess] = await Promise.all([
        adapters.hederaAccess.inspectTokenAccess("mainnet", recipientAccount, hederaUsdt0Id),
        adapters.hederaAccess.inspectTokenAccess("mainnet", recipientAccount, hederaUsdcId),
      ]);
    } catch (err) {
      accessUnverified = true;
      blockers.push(`Hedera mainnet token association check failed: ${err instanceof Error ? err.message : "unavailable"}.`);
    }
  } else if (stateSnapshot) {
    const usdt0L = stateSnapshot.ledgers.find(
      (l) => l.asset.network === "hedera-mainnet" && l.asset.assetId === hederaUsdt0Id && l.walletAddress === recipientAccount && l.tokenAssociated !== null
    );
    const usdcL = stateSnapshot.ledgers.find(
      (l) => l.asset.network === "hedera-mainnet" && l.asset.assetId === hederaUsdcId && l.walletAddress === recipientAccount && l.tokenAssociated !== null
    );
    if (usdt0L && usdcL) {
      recipientUsdt0Access = { exists: true, associated: Boolean(usdt0L.tokenAssociated), autoAssociation: false };
      recipientUsdcAccess = { exists: true, associated: Boolean(usdcL.tokenAssociated), autoAssociation: false };
    }
  }

  if ((!recipientUsdt0Access || !recipientUsdcAccess) && !accessUnverified) {
    if (!hasMockedAdapters) {
      try {
        [recipientUsdt0Access, recipientUsdcAccess] = await Promise.all([
          hederaInspectTokenAccess("mainnet", recipientAccount, hederaUsdt0Id),
          hederaInspectTokenAccess("mainnet", recipientAccount, hederaUsdcId),
        ]);
      } catch (err) {
        accessUnverified = true;
        blockers.push(`Hedera mainnet token association check failed: ${err instanceof Error ? err.message : "unavailable"}.`);
      }
    } else {
      accessUnverified = true;
      blockers.push("Destination Hedera USDT0 and USDC token associations were not verified by adapters or stateSnapshot.");
    }
  }

  const accountExists = Boolean(recipientUsdt0Access?.exists && recipientUsdcAccess?.exists);
  const canReceiveUsdt0 = Boolean(accountExists && (recipientUsdt0Access?.associated || recipientUsdt0Access?.autoAssociation));
  const canReceiveUsdc = Boolean(accountExists && (recipientUsdcAccess?.associated || recipientUsdcAccess?.autoAssociation));
  const destinationCompatible = canReceiveUsdt0 && canReceiveUsdc;
  if (recipientUsdt0Access && recipientUsdcAccess && !destinationCompatible) {
    if (!accountExists) {
      blockers.push(`Recipient Hedera account ${recipientAccount} does not exist on Mainnet.`);
    } else {
      if (!canReceiveUsdt0) blockers.push(`Recipient ${recipientAccount} must associate Hedera USDT0 (${hederaUsdt0Id}) before OFT delivery.`);
      if (!canReceiveUsdc) blockers.push(`Recipient ${recipientAccount} must associate Hedera USDC (${hederaUsdcId}) before SaucerSwap V2 settlement.`);
    }
  }

  // 2) Leg 2: SaucerSwap V2 USDT0 -> USDC (compute USDT0 input needed to net >= requiredAmount)
  const quoteSaucerV2 =
    adapters?.crossChain?.quoteSaucerV2Usdt0ToUsdc ??
    (async ({ amountUsdt0 }: { amountUsdt0: BaseUnits }) => defaultQuoteSaucerV2Mainnet(amountUsdt0));

  let saucerQuote: SaucerV2Usdt0QuoteResult | null = null;
  let saucerAmountUsdt0 = requestedBi;
  let saucerReadError: string | null = null;
  try {
    const first = await quoteSaucerV2({ amountUsdt0: requiredAmount });
    saucerQuote = first;
    const firstOut = BigInt(first.amountOut);
    if (first.available && firstOut > ZERO_BI && firstOut < requestedBi) {
      const adjusted = ceilDiv(requestedBi * requestedBi, firstOut) + ONE_BI;
      const second = await quoteSaucerV2({ amountUsdt0: adjusted.toString() });
      if (second.available && BigInt(second.amountOut) >= requestedBi) {
        saucerQuote = second;
        saucerAmountUsdt0 = adjusted;
      }
    }
  } catch (err) {
    saucerReadError = `SaucerSwap V2 USDT0->USDC quote failed: ${err instanceof Error ? err.message : "unavailable"}.`;
    blockers.push(saucerReadError);
  }

  // 3) Leg 1: LayerZero USDT0 OFT Bridge (Unichain -> Hedera EID 30316)
  let oftQuote: OftBridgeQuoteResult | null = null;
  let oftReadError: string | null = null;
  try {
    if (adapters?.crossChain?.quoteOftBridge) {
      oftQuote = await adapters.crossChain.quoteOftBridge({
        environment: "mainnet",
        amountUsdt0: saucerAmountUsdt0.toString(),
        slippageBps: boundedSlippageBps,
        recipientAccountId: recipientAccount,
        senderAddress: unichainSource.address,
      });
    } else {
      oftQuote = await defaultQuoteOftBridgeMainnet({
        amountUsdt0: saucerAmountUsdt0.toString(),
        slippageBps: boundedSlippageBps,
        recipientAccountId: recipientAccount,
        senderAddress: unichainSource.address,
        hederaEvmAddress: recipientUsdt0Access?.evmAddress ?? null,
      });
    }
  } catch (err) {
    oftReadError = `LayerZero USDT0 OFT quoteSend failed: ${err instanceof Error ? err.message : "unavailable"}.`;
    blockers.push(oftReadError);
  }

  if (oftQuote && oftQuote.supported === false) {
    blockers.push(oftQuote.detail ?? "USDT0 OFT bridge reported unsupported.");
  }
  if (oftQuote && !oftQuote.peersVerified) {
    blockers.push(oftQuote.detail ?? "USDT0 OFT peer verification failed on Unichain Mainnet.");
  }

  // 4) Leg 0: Unichain Uniswap V3/V4 swap (USDC or WETH -> Unichain USDT0)
  const oftRequiredSent = oftQuote ? BigInt(oftQuote.amountSentLD) : saucerAmountUsdt0;
  let uniQuote: UnichainQuoteAdapterResult | null = null;
  let uniReadError: string | null = null;
  try {
    if (adapters?.uniswap?.quoteSwap) {
      uniQuote = await adapters.uniswap.quoteSwap({
        environment: "unichain-mainnet",
        tokenIn: sourceAsset.assetId,
        tokenOut: USDT0_CONTRACTS.mainnet.unichain.token,
        amountOut: oftRequiredSent.toString(),
        slippageBps: boundedSlippageBps,
        sender: unichainSource.address,
        recipient: unichainSource.address,
      });
    } else {
      const liveUni = await quoteUnichainSwap({
        environment: "unichain-mainnet",
        tokenIn: sourceAsset.assetId,
        tokenOut: USDT0_CONTRACTS.mainnet.unichain.token,
        amountOut: oftRequiredSent.toString(),
        slippageBps: boundedSlippageBps,
        sender: unichainSource.address,
        recipient: unichainSource.address,
      });
      uniQuote = {
        protocol: liveUni.protocol,
        router: liveUni.router,
        pool: liveUni.pool,
        feeTier: liveUni.feeTier,
        mode: liveUni.mode,
        tokenIn: liveUni.tokenIn,
        tokenOut: liveUni.tokenOut,
        amountIn: liveUni.amountIn,
        maxAmountIn: liveUni.maxAmountIn,
        expectedOut: liveUni.expectedOut,
        minOut: liveUni.minOut,
        priceImpactBps: liveUni.priceImpactBps,
        estimatedNetworkFeeWei: liveUni.estimatedNetworkFeeWei,
        allowanceRequired: liveUni.allowanceRequired,
        currentAllowance: liveUni.currentAllowance,
        simulationStatus: liveUni.simulationStatus,
        quotedAt: liveUni.quotedAt,
        expiresAt: liveUni.expiresAt,
        epistemic: "observed",
      };
    }
  } catch (err) {
    uniReadError = `Unichain Uniswap quote failed: ${err instanceof Error ? err.message : "unavailable"}.`;
    blockers.push(uniReadError);
  }

  // Optional adapter token access check if stateSnapshot/DB didn't provide Unichain source balance
  let effectiveUniSourceAvail = unichainSource.availableCapital;
  let effectiveUniObsStatus = unichainSource.observationStatus;
  if (effectiveUniSourceAvail === null && adapters?.uniswap?.inspectTokenAccess && unichainSource.address !== ZERO_ADDRESS) {
    try {
      const acc = await adapters.uniswap.inspectTokenAccess({
        environment: "unichain-mainnet",
        owner: unichainSource.address,
        tokenAddress: sourceAsset.assetId,
      });
      effectiveUniSourceAvail = BigInt(acc.balance);
      effectiveUniObsStatus = "verified_fresh";
    } catch {
      effectiveUniObsStatus = "unverified_or_stale";
    }
  }

  if (effectiveUniObsStatus === "unverified_or_stale") {
    blockers.push(`Unichain ${sourceSymbol} balance observation is missing, stale, or unverified.`);
  } else if (effectiveUniObsStatus === "not_provided") {
    limitations.add(`Unichain ${sourceSymbol} wallet balance observation was not supplied; cross-chain liquidity reflects DEX/bridge depth and destination readiness.`);
  }

  const protocols = [
    uniQuote?.protocol ?? "uniswap-v3",
    "usdt0-oft-v2",
    "saucerswap-v2",
  ];
  const operations: ExecutionOperationKind[] = ["uniswap-swap", "cross-chain-transfer", "local-swap"];
  const estimatedSettlementSeconds =
    adapters?.timingSeconds?.crossChain ?? oftQuote?.estimatedDeliverySeconds ?? DEFAULT_CROSS_CHAIN_SECONDS;

  if (!saucerQuote || !oftQuote || !uniQuote || saucerReadError || oftReadError || uniReadError) {
    const anyTransportError = Boolean(saucerReadError || oftReadError || uniReadError);
    const { feasibility, primaryStatus } = buildFeasibility({
      supported: oftQuote?.supported !== false,
      available: false,
      authorized: authCheck.authorized,
      economically_feasible: false,
      temporally_feasible: checkObjectiveTemporal(dbCtx.objective, nowMs, estimatedSettlementSeconds, uniQuote?.expiresAt ?? null).feasible,
      recoverable: false,
      unverified: anyTransportError || accessUnverified || effectiveUniObsStatus === "unverified_or_stale",
    });
    return {
      candidate: {
        routeId,
        category: "cross_chain",
        protocols,
        operations,
        sourceAsset,
        destinationAsset: targetAsset,
        mode: "exact_output",
        requestedAmount: requiredAmount,
        spotReferenceOut: null,
        executableAmountIn: null,
        executableExpectedOut: null,
        executableMinOut: null,
        priceImpactBps: null,
        maxSlippageBps: effectiveMaxSlippageBps,
        poolReserves: null,
        minimumTransactionAmount: "1",
        approvalRequired: true,
        associationSatisfied: destinationCompatible,
        destinationCompatible,
        estimatedSettlementSeconds,
        quotedAt: uniQuote?.quotedAt ?? nowIso,
        expiresAt: uniQuote?.expiresAt ?? null,
        costs: emptyCosts,
        feasibility,
        primaryStatus,
        blockers,
        epistemic: anyTransportError ? "unknown" : "observed",
      },
      hederaV2GasTinybars: ZERO_BI,
      unichainGasWei: ZERO_BI,
      bridgeFeeWei: ZERO_BI,
      protocolFeeUsdc: null,
      usdcPerEth: usdcPerEthInit,
      recipientUsdt0Access,
      recipientUsdcAccess,
      quotedMaxSourceIn: null,
    };
  }

  // Compute exact non-double-counted amounts and costs
  const uniAmountInBi = BigInt(uniQuote.amountIn);
  const uniMaxAmountInBi = BigInt(uniQuote.maxAmountIn);
  const uniExpectedOutBi = BigInt(uniQuote.expectedOut);
  const saucerExpectedOutBi = BigInt(saucerQuote.amountOut);
  const saucerMinOutBi = (saucerExpectedOutBi * (BPS_BI - BigInt(boundedSlippageBps))) / BPS_BI;

  const leg0FeeTier = uniQuote.feeTier ?? UNISWAP_V3_STABLE_POOL_FEE;
  const leg0FeeInSource = ceilDiv(uniAmountInBi * BigInt(leg0FeeTier), FEE_DENOM_BI);
  const leg2FeeTier = saucerQuote.feeTier ?? SAUCERSWAP_V2_POOL_FEE;
  const leg2FeeUsdt0 = ceilDiv(saucerAmountUsdt0 * BigInt(leg2FeeTier), FEE_DENOM_BI);
  const leg2FeeUsdc =
    saucerAmountUsdt0 > ZERO_BI && saucerExpectedOutBi > ZERO_BI
      ? ceilDiv(leg2FeeUsdt0 * saucerExpectedOutBi, saucerAmountUsdt0)
      : leg2FeeUsdt0;
  const oftFeeUsdt0 = BigInt(oftQuote.oftFeeLD ?? "0");
  const oftFeeUsdc =
    saucerAmountUsdt0 > ZERO_BI && saucerExpectedOutBi > ZERO_BI
      ? ceilDiv(oftFeeUsdt0 * saucerExpectedOutBi, saucerAmountUsdt0)
      : oftFeeUsdt0;

  // Derive WETH->USDC rate if sourceSymbol === "WETH" and no override was passed
  let usdcPerEth = usdcPerEthInit;
  if (sourceSymbol === "WETH" && usdcPerEth === null && uniAmountInBi > ZERO_BI && saucerExpectedOutBi > ZERO_BI) {
    usdcPerEth = (saucerExpectedOutBi * WEI_PER_ETH) / uniAmountInBi;
  }

  const leg0FeeUsdc =
    sourceSymbol === "USDC"
      ? leg0FeeInSource
      : convertNativeFeeToUsdc(leg0FeeInSource, WEI_PER_ETH, usdcPerEth);

  const protocolFeeUsdc = leg0FeeUsdc !== null ? leg0FeeUsdc + leg2FeeUsdc + oftFeeUsdc : null;
  const unichainGasWei = BigInt(uniQuote.estimatedNetworkFeeWei) + BigInt(oftQuote.estimatedGasFeeWei ?? "0");
  const bridgeFeeWei = BigInt(oftQuote.nativeFeeWei);
  const hederaV2GasTinybars = BigInt(saucerQuote.estimatedGasFeeTinybars ?? DEFAULT_V2_GAS_TINYBARS);

  const unichainGasUsdc = convertNativeFeeToUsdc(unichainGasWei, WEI_PER_ETH, usdcPerEth);
  const bridgeFeeUsdc = convertNativeFeeToUsdc(bridgeFeeWei, WEI_PER_ETH, usdcPerEth);
  const hederaGasUsdc = convertTinybarsWithPool(hederaV2GasTinybars, ZERO_BI, ZERO_BI, hbarUsdcRate);

  let totalCostUsdcBi: bigint | null = null;
  if (protocolFeeUsdc !== null && unichainGasUsdc !== null && bridgeFeeUsdc !== null && hederaGasUsdc !== null) {
    totalCostUsdcBi = protocolFeeUsdc + unichainGasUsdc + bridgeFeeUsdc + hederaGasUsdc;
  } else {
    limitations.add(
      `Cross-chain native gas/bridge fees for ${routeId} include unpriced ETH/HBAR components without observed conversion rates; totalEstimatedCostUsdc remains null.`
    );
  }

  const costs: RouteCostBreakdown = {
    protocolFeeBaseUnits: protocolFeeUsdc !== null ? protocolFeeUsdc.toString() : leg0FeeInSource.toString(),
    protocolFeeAsset: protocolFeeUsdc !== null ? targetAsset : sourceAsset,
    networkFeeBaseUnits: unichainGasWei.toString(),
    networkFeeAsset: uniEthAsset,
    bridgeFeeBaseUnits: bridgeFeeWei.toString(),
    bridgeFeeAsset: uniEthAsset,
    totalEstimatedCostUsdc: totalCostUsdcBi !== null ? totalCostUsdcBi.toString() : null,
  };

  const totalPriceImpactBps = combineImpactBps(uniQuote.priceImpactBps, saucerQuote.priceImpactBps ?? 0);
  const withinSlippage = totalPriceImpactBps <= effectiveMaxSlippageBps;
  if (!withinSlippage) {
    blockers.push(`Combined cross-chain price impact (${totalPriceImpactBps} bps) exceeds max slippage (${effectiveMaxSlippageBps} bps).`);
  }

  const routeOutputSufficient =
    saucerQuote.available &&
    saucerExpectedOutBi >= requestedBi &&
    saucerMinOutBi > ZERO_BI &&
    uniExpectedOutBi >= oftRequiredSent &&
    BigInt(oftQuote.amountReceivedLD) >= saucerAmountUsdt0 &&
    oftQuote.peersVerified;

  if (!saucerQuote.available || saucerExpectedOutBi < requestedBi) {
    blockers.push(`SaucerSwap V2 USDT0->USDC output (${saucerQuote.amountOut}) does not cover required amount (${requiredAmount}).`);
  }
  if (BigInt(oftQuote.amountReceivedLD) < saucerAmountUsdt0) {
    blockers.push(`USDT0 OFT received amount (${oftQuote.amountReceivedLD}) is below required SaucerSwap V2 input (${saucerAmountUsdt0}).`);
  }
  if (uniQuote.simulationStatus === "failed") {
    blockers.push("Unichain Uniswap swap simulation failed.");
  }

  const uniSourceSufficient = effectiveUniSourceAvail === null || effectiveUniSourceAvail >= uniMaxAmountInBi;
  if (!uniSourceSufficient) {
    blockers.push(
      `Available Unichain ${sourceSymbol} (${effectiveUniSourceAvail}) is below required executable input (${uniMaxAmountInBi}).`
    );
  }

  const totalEthRequired = unichainGasWei + bridgeFeeWei;
  const uniEthSufficient = unichainEthState.availableCapital === null || unichainEthState.availableCapital >= totalEthRequired;
  if (!uniEthSufficient) {
    blockers.push(
      `Available Unichain ETH (${unichainEthState.availableCapital}) is below required gas + LayerZero bridge fee (${totalEthRequired}).`
    );
  }

  let withinCostCap = true;
  if (totalCostUsdcBi !== null) {
    if (effectiveMaxExecutionCostUsdc !== null && totalCostUsdcBi > effectiveMaxExecutionCostUsdc) {
      withinCostCap = false;
      blockers.push(`Total estimated cross-chain cost (${totalCostUsdcBi}) exceeds maxExecutionCostUsdc (${effectiveMaxExecutionCostUsdc}).`);
    }
    if (totalCostUsdcBi >= saucerExpectedOutBi) {
      withinCostCap = false;
      blockers.push("Total estimated cross-chain cost meets or exceeds expected destination USDC output.");
    }
  } else if (protocolFeeUsdc !== null && effectiveMaxExecutionCostUsdc !== null && protocolFeeUsdc > effectiveMaxExecutionCostUsdc) {
    withinCostCap = false;
    blockers.push(`Cross-chain protocol fees alone (${protocolFeeUsdc}) exceed maxExecutionCostUsdc (${effectiveMaxExecutionCostUsdc}).`);
  }

  const temporal = checkObjectiveTemporal(dbCtx.objective, nowMs, estimatedSettlementSeconds, uniQuote.expiresAt);
  if (!temporal.feasible) blockers.push(...temporal.reasons);

  const spotReferenceOut =
    sourceSymbol === "USDC"
      ? uniAmountInBi.toString()
      : usdcPerEth !== null
        ? ((uniAmountInBi * usdcPerEth) / WEI_PER_ETH).toString()
        : null;

  const simOk = uniQuote.simulationStatus !== "failed";
  const supported = oftQuote.supported !== false;
  const available =
    supported &&
    routeOutputSufficient &&
    withinSlippage &&
    destinationCompatible &&
    simOk &&
    uniSourceSufficient &&
    uniEthSufficient;
  const economicallyFeasible = routeOutputSufficient && withinSlippage && withinCostCap;
  const unverified =
    accessUnverified ||
    !oftQuote.peersVerified ||
    effectiveUniObsStatus === "unverified_or_stale" ||
    uniQuote.epistemic === "unknown" ||
    uniQuote.epistemic === "simulated";
  const recoverable = supported && oftQuote.peersVerified && accountExists && canReceiveUsdt0;

  const { feasibility, primaryStatus } = buildFeasibility({
    supported,
    available,
    authorized: authCheck.authorized,
    economically_feasible: economicallyFeasible,
    temporally_feasible: temporal.feasible,
    recoverable,
    unverified,
  });

  return {
    candidate: {
      routeId,
      category: "cross_chain",
      protocols,
      operations,
      sourceAsset,
      destinationAsset: targetAsset,
      mode: "exact_output",
      requestedAmount: requiredAmount,
      spotReferenceOut,
      executableAmountIn: uniQuote.amountIn,
      executableExpectedOut: saucerExpectedOutBi.toString(),
      executableMinOut: saucerMinOutBi.toString(),
      priceImpactBps: totalPriceImpactBps,
      maxSlippageBps: effectiveMaxSlippageBps,
      poolReserves: null,
      minimumTransactionAmount: "1",
      approvalRequired: true,
      associationSatisfied: destinationCompatible,
      destinationCompatible,
      estimatedSettlementSeconds,
      quotedAt: uniQuote.quotedAt,
      expiresAt: uniQuote.expiresAt,
      costs,
      feasibility,
      primaryStatus,
      blockers,
      epistemic: uniQuote.epistemic ?? "observed",
    },
    hederaV2GasTinybars,
    unichainGasWei,
    bridgeFeeWei,
    protocolFeeUsdc,
    usdcPerEth,
    recipientUsdt0Access,
    recipientUsdcAccess,
    quotedMaxSourceIn: uniMaxAmountInBi,
  };
}

async function evaluateMixedCandidate(params: {
  dbCtx: LiquidityDbContext;
  stateSnapshot: FinancialStateSnapshot | undefined;
  targetNetwork: NetworkId;
  targetAsset: AssetIdentity;
  requiredAmount: BaseUnits;
  effectiveMaxSlippageBps: number;
  effectiveMaxExecutionCostUsdc: bigint | null;
  nowMs: number;
  nowIso: IsoTimestamp;
  recipientAccount: string;
  hederaSource: SourceCapitalState;
  unichainSource: SourceCapitalState;
  unichainEthState: SourceCapitalState;
  localEval: LocalEvaluation;
  crossChainEval: CrossChainEvaluation;
  hasMockedAdapters: boolean;
  adapters?: LiquidityQuoteAdapters;
  limitations: Set<string>;
}): Promise<ExecutableRouteCandidate> {
  const {
    dbCtx,
    stateSnapshot,
    targetNetwork,
    targetAsset,
    requiredAmount,
    effectiveMaxSlippageBps,
    effectiveMaxExecutionCostUsdc,
    nowMs,
    nowIso,
    recipientAccount,
    hederaSource,
    unichainSource,
    unichainEthState,
    localEval,
    crossChainEval,
    hasMockedAdapters,
    adapters,
  } = params;

  const env = dbCtx.workspace.environment;
  const uniEnv: UnichainEnvironment = env === "mainnet" ? "unichain-mainnet" : "unichain-sepolia";
  const uniContracts = UNICHAIN_PROTOCOL_CONTRACTS[uniEnv];
  const unichainUsdcAsset = resolveAssetIdentity(uniEnv, uniContracts.usdc);
  const uniEthAsset = resolveAssetIdentity(uniEnv, "ETH");
  const routeId = "mixed:hbar_and_unichain_usdc_to_hedera_usdc";
  const requestedBi = BigInt(requiredAmount);
  const boundedSlippageBps = Math.min(effectiveMaxSlippageBps, 1000);

  const emptyCosts: RouteCostBreakdown = {
    protocolFeeBaseUnits: "0",
    protocolFeeAsset: targetAsset,
    networkFeeBaseUnits: "0",
    networkFeeAsset: uniEthAsset,
    bridgeFeeBaseUnits: "0",
    bridgeFeeAsset: null,
    totalEstimatedCostUsdc: null,
  };

  if (env === "testnet" || env === "demo") {
    const reason =
      env === "testnet"
        ? `Mixed route requires cross-chain USDT0 OFT + SaucerSwap V2; ${TESTNET_UNSUPPORTED_REASON}`
        : DEMO_UNAVAILABLE_REASON;
    const authFail = evaluateMixedAuthorization(dbCtx, requestedBi / BigInt(2), requestedBi - requestedBi / BigInt(2), requestedBi, hederaSource, unichainSource);
    const { feasibility, primaryStatus } = buildFeasibility({
      supported: false,
      available: false,
      authorized: authFail.authorized,
      economically_feasible: false,
      temporally_feasible: false,
      recoverable: false,
      unverified: false,
    });
    return {
      routeId,
      category: "mixed",
      protocols: ["saucerswap-v1", "uniswap-v3", "usdt0-oft-v2", "saucerswap-v2"],
      operations: ["local-swap", "uniswap-swap", "cross-chain-transfer"],
      sourceAsset: unichainUsdcAsset,
      destinationAsset: targetAsset,
      mode: "exact_output",
      requestedAmount: requiredAmount,
      spotReferenceOut: null,
      executableAmountIn: null,
      executableExpectedOut: null,
      executableMinOut: null,
      priceImpactBps: null,
      maxSlippageBps: effectiveMaxSlippageBps,
      poolReserves: localEval.candidate.poolReserves,
      minimumTransactionAmount: "2",
      approvalRequired: true,
      associationSatisfied: false,
      destinationCompatible: false,
      estimatedSettlementSeconds: null,
      quotedAt: null,
      expiresAt: null,
      costs: emptyCosts,
      feasibility,
      primaryStatus,
      blockers: [reason, ...authFail.blockers],
      epistemic: "observed",
    };
  }

  // Partition requiredAmount into disjoint non-overlapping local HBAR tranche + cross-chain tranche.
  const pool = localEval.pool;
  const rIn = pool ? BigInt(pool.reserveIn) : ZERO_BI;
  const rOut = pool ? BigInt(pool.reserveOut) : ZERO_BI;

  if (requestedBi < BigInt(2) || !pool || !pool.available || rIn <= ZERO_BI || rOut <= ONE_BI) {
    const authFail = evaluateMixedAuthorization(dbCtx, ONE_BI, requestedBi > ONE_BI ? requestedBi - ONE_BI : ONE_BI, requestedBi, hederaSource, unichainSource);
    const { feasibility, primaryStatus } = buildFeasibility({
      supported: crossChainEval.candidate.feasibility.supported && localEval.candidate.feasibility.supported,
      available: false,
      authorized: authFail.authorized,
      economically_feasible: false,
      temporally_feasible: false,
      recoverable: false,
      unverified: localEval.candidate.feasibility.unverified || crossChainEval.candidate.feasibility.unverified,
    });
    return {
      routeId,
      category: "mixed",
      protocols: ["saucerswap-v1", "uniswap-v3", "usdt0-oft-v2", "saucerswap-v2"],
      operations: ["local-swap", "uniswap-swap", "cross-chain-transfer"],
      sourceAsset: unichainUsdcAsset,
      destinationAsset: targetAsset,
      mode: "exact_output",
      requestedAmount: requiredAmount,
      spotReferenceOut: null,
      executableAmountIn: null,
      executableExpectedOut: null,
      executableMinOut: null,
      priceImpactBps: null,
      maxSlippageBps: effectiveMaxSlippageBps,
      poolReserves: localEval.candidate.poolReserves,
      minimumTransactionAmount: "2",
      approvalRequired: true,
      associationSatisfied: localEval.candidate.associationSatisfied && crossChainEval.candidate.associationSatisfied,
      destinationCompatible: localEval.candidate.destinationCompatible && crossChainEval.candidate.destinationCompatible,
      estimatedSettlementSeconds: null,
      quotedAt: nowIso,
      expiresAt: null,
      costs: emptyCosts,
      feasibility,
      primaryStatus,
      blockers: ["Local SaucerSwap V1 pool cannot contribute a non-zero tranche for mixed funding.", ...authFail.blockers],
      epistemic: "derived",
    };
  }

  // Max local USDC within slippage bound and pool depth
  const maxInForImpact =
    effectiveMaxSlippageBps >= 10_000
      ? rIn * BigInt(10)
      : (rIn * BigInt(effectiveMaxSlippageBps)) / BigInt(Math.max(1, 10_000 - effectiveMaxSlippageBps));
  const maxOutForImpact = minBigInt(
    rOut - ONE_BI,
    getAmmAmountOut(maxInForImpact, rIn, rOut, pool.feeBps)
  );

  // Reserve Hedera gas for BOTH local swap and destination SaucerSwap V2 swap so HBAR is never double-counted
  const estLocalGas = localEval.estimatedGasTinybars > ZERO_BI ? localEval.estimatedGasTinybars : BigInt(DEFAULT_LOCAL_GAS_TINYBARS);
  const estDestV2Gas = crossChainEval.hederaV2GasTinybars > ZERO_BI ? crossChainEval.hederaV2GasTinybars : BigInt(DEFAULT_V2_GAS_TINYBARS);
  const reservedHederaGas = estLocalGas + estDestV2Gas;

  let maxOutFromWallet = requestedBi - ONE_BI;
  if (hederaSource.availableCapital !== null) {
    const swappableTotal = hederaSource.availableCapital > reservedHederaGas ? hederaSource.availableCapital - reservedHederaGas : ZERO_BI;
    // Account for slippage buffer on exact_output swap so maxAmountIn + reservedHederaGas <= availableCapital
    const swappableBeforeSlip = (swappableTotal * BPS_BI) / (BPS_BI + BigInt(boundedSlippageBps));
    maxOutFromWallet = getAmmAmountOut(swappableBeforeSlip, rIn, rOut, pool.feeBps);
  }

  const perOpCap = BigInt(dbCtx.policy.maxPerOperationUsdc);
  const cappedLocal = minBigInt(requestedBi - ONE_BI, minBigInt(maxOutForImpact, minBigInt(maxOutFromWallet, perOpCap)));
  const localTrancheBi = cappedLocal >= requestedBi - ONE_BI ? requestedBi / BigInt(2) : cappedLocal;

  if (localTrancheBi <= ZERO_BI || localTrancheBi >= requestedBi) {
    const authFail = evaluateMixedAuthorization(dbCtx, ONE_BI, requestedBi - ONE_BI, requestedBi, hederaSource, unichainSource);
    const { feasibility, primaryStatus } = buildFeasibility({
      supported: crossChainEval.candidate.feasibility.supported,
      available: false,
      authorized: authFail.authorized,
      economically_feasible: false,
      temporally_feasible: false,
      recoverable: false,
      unverified: hederaSource.observationStatus === "unverified_or_stale" || crossChainEval.candidate.feasibility.unverified,
    });
    return {
      routeId,
      category: "mixed",
      protocols: ["saucerswap-v1", "uniswap-v3", "usdt0-oft-v2", "saucerswap-v2"],
      operations: ["local-swap", "uniswap-swap", "cross-chain-transfer"],
      sourceAsset: unichainUsdcAsset,
      destinationAsset: targetAsset,
      mode: "exact_output",
      requestedAmount: requiredAmount,
      spotReferenceOut: null,
      executableAmountIn: null,
      executableExpectedOut: null,
      executableMinOut: null,
      priceImpactBps: null,
      maxSlippageBps: effectiveMaxSlippageBps,
      poolReserves: localEval.candidate.poolReserves,
      minimumTransactionAmount: "2",
      approvalRequired: true,
      associationSatisfied: crossChainEval.candidate.associationSatisfied,
      destinationCompatible: crossChainEval.candidate.destinationCompatible,
      estimatedSettlementSeconds: null,
      quotedAt: nowIso,
      expiresAt: null,
      costs: emptyCosts,
      feasibility,
      primaryStatus,
      blockers: [
        "Insufficient available unencumbered Hedera HBAR (after reserving Hedera swap + V2 gas) for a local tranche in mixed funding.",
        ...authFail.blockers,
      ],
      epistemic: "derived",
    };
  }

  const crossChainTrancheBi = requestedBi - localTrancheBi;
  const authCheck = evaluateMixedAuthorization(
    dbCtx,
    localTrancheBi,
    crossChainTrancheBi,
    requestedBi,
    hederaSource,
    unichainSource
  );

  // Evaluate the two disjoint sub-tranches independently (never quoting full requiredAmount on both!).
  const subLimitations = new Set<string>();
  const [subLocal, subCross] = await Promise.all([
    evaluateHederaLocalCandidate({
      dbCtx,
      stateSnapshot,
      targetNetwork,
      targetAsset,
      requiredAmount: localTrancheBi.toString(),
      effectiveMaxSlippageBps,
      effectiveMaxExecutionCostUsdc: null, // check combined total below without double-applying cap
      nowMs,
      nowIso,
      recipientAccount,
      hederaSource,
      hasMockedAdapters,
      adapters,
      limitations: subLimitations,
    }),
    evaluateCrossChainCandidate({
      dbCtx,
      stateSnapshot,
      targetNetwork,
      targetAsset,
      requiredAmount: crossChainTrancheBi.toString(),
      sourceSymbol: "USDC",
      effectiveMaxSlippageBps,
      effectiveMaxExecutionCostUsdc: null,
      nowMs,
      nowIso,
      recipientAccount,
      unichainSource,
      unichainEthState,
      hbarUsdcRate: localEval.hbarUsdcRate,
      usdcPerEthInit: crossChainEval.usdcPerEth,
      hasMockedAdapters,
      adapters,
      limitations: subLimitations,
    }),
  ]);

  const blockers = Array.from(new Set([...authCheck.blockers, ...subLocal.candidate.blockers.filter((b) => !b.includes("policy") && !b.includes("Policy") && !b.includes("Objective constraints")), ...subCross.candidate.blockers.filter((b) => !b.includes("policy") && !b.includes("Policy") && !b.includes("Objective constraints"))]));

  // Verify combined Hedera HBAR covers local maxAmountIn + localGas + crossChain V2 gas (no overlapping capital!)
  let combinedHbarSufficient = true;
  if (hederaSource.availableCapital !== null && subLocal.candidate.executableAmountIn !== null) {
    const localMaxIn = ceilDiv(BigInt(subLocal.candidate.executableAmountIn) * (BPS_BI + BigInt(boundedSlippageBps)), BPS_BI);
    const totalHbarNeeded = localMaxIn + subLocal.estimatedGasTinybars + subCross.hederaV2GasTinybars;
    if (hederaSource.availableCapital < totalHbarNeeded) {
      combinedHbarSufficient = false;
      blockers.push(
        `Combined Hedera HBAR requirement (${totalHbarNeeded} including local input + both Hedera gas fees) exceeds unencumbered HBAR (${hederaSource.availableCapital}).`
      );
    }
  }

  const localCostUsdc = subLocal.candidate.costs.totalEstimatedCostUsdc !== null ? BigInt(subLocal.candidate.costs.totalEstimatedCostUsdc) : null;
  const crossCostUsdc = subCross.candidate.costs.totalEstimatedCostUsdc !== null ? BigInt(subCross.candidate.costs.totalEstimatedCostUsdc) : null;
  const combinedTotalCostUsdc = localCostUsdc !== null && crossCostUsdc !== null ? localCostUsdc + crossCostUsdc : null;

  const localProtoUsdc = convertTinybarsWithPool(
    BigInt(subLocal.candidate.costs.protocolFeeBaseUnits),
    rIn,
    rOut,
    adapters?.pricing?.usdcPerHbar ? BigInt(adapters.pricing.usdcPerHbar) : null
  );
  const combinedProtoUsdc =
    localProtoUsdc !== null && subCross.protocolFeeUsdc !== null
      ? localProtoUsdc + subCross.protocolFeeUsdc
      : null;

  const costs: RouteCostBreakdown = {
    protocolFeeBaseUnits: combinedProtoUsdc !== null ? combinedProtoUsdc.toString() : subCross.candidate.costs.protocolFeeBaseUnits,
    protocolFeeAsset: combinedProtoUsdc !== null ? targetAsset : subCross.candidate.costs.protocolFeeAsset,
    networkFeeBaseUnits: subCross.unichainGasWei.toString(),
    networkFeeAsset: uniEthAsset,
    bridgeFeeBaseUnits: subCross.bridgeFeeWei.toString(),
    bridgeFeeAsset: uniEthAsset,
    totalEstimatedCostUsdc: combinedTotalCostUsdc !== null ? combinedTotalCostUsdc.toString() : null,
  };

  let withinCostCap = true;
  if (combinedTotalCostUsdc !== null) {
    if (effectiveMaxExecutionCostUsdc !== null && combinedTotalCostUsdc > effectiveMaxExecutionCostUsdc) {
      withinCostCap = false;
      blockers.push(`Combined mixed execution cost (${combinedTotalCostUsdc}) exceeds maxExecutionCostUsdc (${effectiveMaxExecutionCostUsdc}).`);
    }
    if (combinedTotalCostUsdc >= requestedBi) {
      withinCostCap = false;
      blockers.push("Combined mixed execution cost meets or exceeds requested USDC output.");
    }
  }

  const expectedOutCombined =
    subLocal.candidate.executableExpectedOut !== null && subCross.candidate.executableExpectedOut !== null
      ? exactAdd(subLocal.candidate.executableExpectedOut, subCross.candidate.executableExpectedOut)
      : null;
  const minOutCombined =
    subLocal.candidate.executableMinOut !== null && subCross.candidate.executableMinOut !== null
      ? exactAdd(subLocal.candidate.executableMinOut, subCross.candidate.executableMinOut)
      : null;
  const spotRefCombined =
    subLocal.candidate.spotReferenceOut !== null && subCross.candidate.spotReferenceOut !== null
      ? exactAdd(subLocal.candidate.spotReferenceOut, subCross.candidate.spotReferenceOut)
      : null;

  const maxImpact =
    subLocal.candidate.priceImpactBps !== null || subCross.candidate.priceImpactBps !== null
      ? Math.max(subLocal.candidate.priceImpactBps ?? 0, subCross.candidate.priceImpactBps ?? 0)
      : null;

  const mixedSeconds =
    adapters?.timingSeconds?.mixed ??
    Math.max(
      subLocal.candidate.estimatedSettlementSeconds ?? DEFAULT_HEDERA_LOCAL_SECONDS,
      subCross.candidate.estimatedSettlementSeconds ?? DEFAULT_CROSS_CHAIN_SECONDS
    );

  const earliestExpiry =
    subLocal.candidate.expiresAt && subCross.candidate.expiresAt
      ? Date.parse(subLocal.candidate.expiresAt) <= Date.parse(subCross.candidate.expiresAt)
        ? subLocal.candidate.expiresAt
        : subCross.candidate.expiresAt
      : subLocal.candidate.expiresAt ?? subCross.candidate.expiresAt;

  const temporal = checkObjectiveTemporal(dbCtx.objective, nowMs, mixedSeconds, earliestExpiry);
  if (!temporal.feasible) blockers.push(...temporal.reasons);

  const supported = subLocal.candidate.feasibility.supported && subCross.candidate.feasibility.supported;
  const available =
    supported &&
    subLocal.candidate.feasibility.available &&
    subCross.candidate.feasibility.available &&
    combinedHbarSufficient &&
    expectedOutCombined !== null &&
    BigInt(expectedOutCombined) >= requestedBi;
  const economicallyFeasible =
    subLocal.candidate.feasibility.economically_feasible &&
    subCross.candidate.feasibility.economically_feasible &&
    withinCostCap;
  const unverified = subLocal.candidate.feasibility.unverified || subCross.candidate.feasibility.unverified;
  const recoverable = subLocal.candidate.feasibility.recoverable && subCross.candidate.feasibility.recoverable;

  const { feasibility, primaryStatus } = buildFeasibility({
    supported,
    available,
    authorized: authCheck.authorized,
    economically_feasible: economicallyFeasible,
    temporally_feasible: temporal.feasible,
    recoverable,
    unverified,
  });

  const combinedProtocols = Array.from(new Set([...subLocal.candidate.protocols, ...subCross.candidate.protocols]));
  const combinedOps = Array.from(new Set<ExecutionOperationKind>([...subLocal.candidate.operations, ...subCross.candidate.operations]));

  return {
    routeId,
    category: "mixed",
    protocols: combinedProtocols,
    operations: combinedOps,
    sourceAsset: unichainUsdcAsset,
    destinationAsset: targetAsset,
    mode: "exact_output",
    requestedAmount: requiredAmount,
    spotReferenceOut: spotRefCombined,
    executableAmountIn: subCross.candidate.executableAmountIn,
    executableExpectedOut: expectedOutCombined,
    executableMinOut: minOutCombined,
    priceImpactBps: maxImpact,
    maxSlippageBps: effectiveMaxSlippageBps,
    poolReserves: localEval.candidate.poolReserves,
    minimumTransactionAmount: "2",
    approvalRequired: true,
    associationSatisfied: subLocal.candidate.associationSatisfied && subCross.candidate.associationSatisfied,
    destinationCompatible: subLocal.candidate.destinationCompatible && subCross.candidate.destinationCompatible,
    estimatedSettlementSeconds: mixedSeconds,
    quotedAt: subCross.candidate.quotedAt ?? subLocal.candidate.quotedAt ?? nowIso,
    expiresAt: earliestExpiry,
    costs,
    feasibility,
    primaryStatus,
    blockers,
    epistemic: subLocal.candidate.epistemic === "unknown" || subCross.candidate.epistemic === "unknown" ? "unknown" : "derived",
  };
}

/**
 * 06.02 Market & Executable Liquidity Model.
 * Loads workspace, policy, wallets, and optional objective in a short DB transaction (closed before any
 * external DEX/Mirror/RPC read), then evaluates local Hedera, external cross-chain, and mixed routes
 * without selecting a final strategy.
 */
async function evaluateUnichainTestnetCandidate(params: {
  dbCtx: LiquidityDbContext;
  stateSnapshot: FinancialStateSnapshot | undefined;
  requiredAmount: BaseUnits;
  effectiveMaxSlippageBps: number;
  effectiveMaxExecutionCostUsdc: bigint | null;
  nowMs: number;
  nowIso: IsoTimestamp;
  unichainWethSource: SourceCapitalState;
  unichainEthState: SourceCapitalState;
  usdcPerEthInit: bigint | null;
  hasMockedAdapters: boolean;
  adapters?: LiquidityQuoteAdapters;
}): Promise<ExecutableRouteCandidate> {
  const {
    dbCtx,
    stateSnapshot,
    requiredAmount,
    effectiveMaxSlippageBps,
    effectiveMaxExecutionCostUsdc,
    nowMs,
    nowIso,
    unichainWethSource,
    unichainEthState,
    usdcPerEthInit,
    hasMockedAdapters,
    adapters,
  } = params;

  const uniEnv: UnichainEnvironment = "unichain-sepolia";
  const uniContracts = UNICHAIN_PROTOCOL_CONTRACTS[uniEnv];
  const sourceAsset = resolveAssetIdentity(uniEnv, uniContracts.weth);
  const destinationAsset = resolveAssetIdentity(uniEnv, uniContracts.usdc);
  const uniEthAsset = resolveAssetIdentity(uniEnv, "ETH");
  const boundedSlippageBps = Math.min(effectiveMaxSlippageBps, 1000);
  const requestedBi = BigInt(requiredAmount);
  const authCheck = evaluateCrossChainAuthorization(dbCtx, requestedBi, "WETH", unichainWethSource);
  const blockers: string[] = [...authCheck.blockers];
  const senderAddr =
    unichainWethSource.address !== ZERO_ADDRESS
      ? unichainWethSource.address
      : "0x0000000000000000000000000000000000000001";

  let uniQuote: UnichainQuoteAdapterResult | null = null;
  if (adapters?.uniswap?.quoteSwap) {
    try {
      uniQuote = await adapters.uniswap.quoteSwap({
        environment: uniEnv,
        tokenIn: uniContracts.weth,
        tokenOut: uniContracts.usdc,
        amountOut: requiredAmount,
        slippageBps: boundedSlippageBps,
        sender: senderAddr,
        recipient: senderAddr,
      });
    } catch (err) {
      blockers.push(`Unichain Sepolia Uniswap quote failed: ${err instanceof Error ? err.message : "unavailable"}.`);
    }
  } else if (!hasMockedAdapters) {
    try {
      const liveUni = await quoteUnichainSwap({
        environment: uniEnv,
        tokenIn: uniContracts.weth,
        tokenOut: uniContracts.usdc,
        amountOut: requiredAmount,
        slippageBps: boundedSlippageBps,
        sender: senderAddr,
        recipient: senderAddr,
      });
      uniQuote = {
        protocol: liveUni.protocol,
        router: liveUni.router,
        pool: liveUni.pool,
        feeTier: liveUni.feeTier,
        mode: liveUni.mode,
        tokenIn: liveUni.tokenIn,
        tokenOut: liveUni.tokenOut,
        amountIn: liveUni.amountIn,
        maxAmountIn: liveUni.maxAmountIn,
        expectedOut: liveUni.expectedOut,
        minOut: liveUni.minOut,
        priceImpactBps: liveUni.priceImpactBps,
        estimatedNetworkFeeWei: liveUni.estimatedNetworkFeeWei,
        allowanceRequired: liveUni.allowanceRequired,
        currentAllowance: liveUni.currentAllowance,
        simulationStatus: liveUni.simulationStatus,
        quotedAt: liveUni.quotedAt,
        expiresAt: liveUni.expiresAt,
        epistemic: "observed",
      };
    } catch (err) {
      blockers.push(`Unichain Sepolia Uniswap quote unavailable: ${err instanceof Error ? err.message : "unavailable"}.`);
    }
  }

  if (!uniQuote) {
    const { feasibility, primaryStatus } = buildFeasibility({
      supported: true,
      available: false,
      authorized: authCheck.authorized,
      economically_feasible: false,
      temporally_feasible: false,
      recoverable: true,
      unverified: true,
    });
    return {
      routeId: "unichain_testnet:weth_to_usdc",
      category: "cross_chain",
      protocols: ["uniswap-v3"],
      operations: ["uniswap-swap"],
      sourceAsset,
      destinationAsset,
      mode: "exact_output",
      requestedAmount: requiredAmount,
      spotReferenceOut: null,
      executableAmountIn: null,
      executableExpectedOut: null,
      executableMinOut: null,
      priceImpactBps: null,
      maxSlippageBps: effectiveMaxSlippageBps,
      poolReserves: null,
      minimumTransactionAmount: "1",
      approvalRequired: true,
      associationSatisfied: true,
      destinationCompatible: false,
      estimatedSettlementSeconds: null,
      quotedAt: null,
      expiresAt: null,
      costs: {
        protocolFeeBaseUnits: "0",
        protocolFeeAsset: destinationAsset,
        networkFeeBaseUnits: "0",
        networkFeeAsset: uniEthAsset,
        bridgeFeeBaseUnits: "0",
        bridgeFeeAsset: null,
        totalEstimatedCostUsdc: null,
      },
      feasibility,
      primaryStatus,
      blockers,
      epistemic: "unknown",
    };
  }

  const uniInBi = BigInt(uniQuote.amountIn);
  const uniMaxInBi = BigInt(uniQuote.maxAmountIn);
  const uniOutBi = BigInt(uniQuote.expectedOut);
  const gasWeiBi = BigInt(uniQuote.estimatedNetworkFeeWei);
  const inferredUsdcPerEth =
    usdcPerEthInit ??
    (uniInBi > ZERO_BI && uniOutBi > ZERO_BI ? (uniOutBi * WEI_PER_ETH) / uniInBi : null);
  const gasCostUsdc = inferredUsdcPerEth !== null ? (gasWeiBi * inferredUsdcPerEth) / WEI_PER_ETH : null;
  const withinCostCap =
    gasCostUsdc === null || effectiveMaxExecutionCostUsdc === null || gasCostUsdc <= effectiveMaxExecutionCostUsdc;
  if (!withinCostCap) {
    blockers.push(`Unichain Sepolia gas cost (${gasCostUsdc}) exceeds maxExecutionCostUsdc.`);
  }
  const sourceAvail = unichainWethSource.availableCapital;
  const sourceSufficient = sourceAvail === null || sourceAvail >= uniMaxInBi;
  if (!sourceSufficient) {
    blockers.push(`Available Unichain Sepolia WETH (${sourceAvail}) is below required input (${uniMaxInBi}).`);
  }
  const ethSufficient = unichainEthState.availableCapital === null || unichainEthState.availableCapital >= gasWeiBi;
  if (!ethSufficient) {
    blockers.push(`Available Unichain Sepolia ETH (${unichainEthState.availableCapital}) is below estimated gas (${gasWeiBi}).`);
  }
  const temporal = checkObjectiveTemporal(dbCtx.objective, nowMs, 15, uniQuote.expiresAt);
  if (!temporal.feasible) blockers.push(...temporal.reasons);
  const wethAllowance = stateSnapshot?.ledgers.find(
    (l) =>
      l.asset.network === uniEnv &&
      l.asset.assetId.toLowerCase() === uniContracts.weth.toLowerCase()
  )?.allowances?.[uniContracts.swapRouter02.toLowerCase()];
  const approvalRequired =
    wethAllowance !== undefined && BigInt(wethAllowance) >= uniMaxInBi
      ? false
      : uniQuote.allowanceRequired;

  const available =
    uniOutBi > ZERO_BI &&
    uniQuote.simulationStatus !== "failed" &&
    sourceSufficient &&
    ethSufficient;
  const { feasibility, primaryStatus } = buildFeasibility({
    supported: true,
    available,
    authorized: authCheck.authorized,
    economically_feasible: uniOutBi >= requestedBi && withinCostCap,
    temporally_feasible: temporal.feasible,
    recoverable: true,
    unverified: uniQuote.epistemic === "unknown" || uniQuote.epistemic === "simulated",
  });

  return {
    routeId: "unichain_testnet:weth_to_usdc",
    category: "cross_chain",
    protocols: [uniQuote.protocol],
    operations: ["uniswap-swap"],
    sourceAsset,
    destinationAsset,
    mode: uniQuote.mode,
    requestedAmount: requiredAmount,
    spotReferenceOut: uniQuote.expectedOut,
    executableAmountIn: uniQuote.amountIn,
    executableExpectedOut: uniQuote.expectedOut,
    executableMinOut: uniQuote.minOut,
    priceImpactBps: uniQuote.priceImpactBps,
    maxSlippageBps: effectiveMaxSlippageBps,
    poolReserves: null,
    minimumTransactionAmount: "1",
    approvalRequired,
    associationSatisfied: true,
    destinationCompatible: false,
    estimatedSettlementSeconds: 15,
    quotedAt: uniQuote.quotedAt ?? nowIso,
    expiresAt: uniQuote.expiresAt,
    costs: {
      protocolFeeBaseUnits: "0",
      protocolFeeAsset: destinationAsset,
      networkFeeBaseUnits: gasWeiBi.toString(),
      networkFeeAsset: uniEthAsset,
      bridgeFeeBaseUnits: "0",
      bridgeFeeAsset: null,
      totalEstimatedCostUsdc: gasCostUsdc !== null ? gasCostUsdc.toString() : null,
    },
    feasibility,
    primaryStatus,
    blockers,
    epistemic: uniQuote.epistemic ?? "observed",
  };
}

export async function inspectMarketLiquidity(
  db: Database,
  userId: string,
  workspaceId: string,
  input: {
    objectiveId?: string;
    targetNetwork?: NetworkId;
    targetAssetId?: string;
    requiredAmount?: BaseUnits;
    stateSnapshot?: FinancialStateSnapshot;
    nowIso?: string;
    quoteAdapters?: LiquidityQuoteAdapters;
  } = {}
): Promise<MarketLiquiditySnapshot> {
  const nowMs = input.nowIso !== undefined ? Date.parse(input.nowIso) : Date.now();
  if (!Number.isFinite(nowMs)) {
    throw new StoreError("invalid", "Invalid nowIso timestamp.");
  }
  const nowIso = new Date(nowMs).toISOString();

  // Step 1: Load DB state in one short transaction and close it BEFORE any network/adapter calls.
  const dbCtx = await loadLiquidityDbContext(db, userId, workspaceId, input.objectiveId, !input.stateSnapshot);

  const env = dbCtx.workspace.environment;
  if (input.stateSnapshot) {
    if (input.stateSnapshot.workspaceId !== workspaceId) {
      throw new StoreError("invalid", "stateSnapshot workspaceId does not match workspaceId.");
    }
    if (input.stateSnapshot.environment !== env) {
      throw new StoreError("invalid", "stateSnapshot environment does not match workspace environment.");
    }
  }

  const targetNetwork: NetworkId =
    input.targetNetwork ?? dbCtx.objective?.network ?? input.stateSnapshot?.settlementNetwork ?? dbCtx.workspace.settlementNetwork;
  if (!networkMatchesEnvironment(targetNetwork, env)) {
    throw new StoreError("invalid", `Target network ${targetNetwork} does not match workspace environment ${env}.`);
  }

  const defaultSettlementAssetId =
    dbCtx.workspace.settlementAsset === "HBAR"
      ? "HBAR"
      : HEDERA_NETWORKS[env === "mainnet" ? "mainnet" : "testnet"].usdcAsset.identifier;
  const targetAsset = input.targetAssetId
    ? resolveAssetIdentity(targetNetwork, input.targetAssetId)
    : dbCtx.objective
      ? resolveAssetIdentity(dbCtx.objective.network, dbCtx.objective.assetId)
      : input.stateSnapshot
        ? input.stateSnapshot.settlementAsset
        : resolveAssetIdentity(targetNetwork, defaultSettlementAssetId);

  const limitations = new Set<string>();
  let requiredAmount: BaseUnits;
  if (input.requiredAmount !== undefined) {
    requiredAmount = parseExactBaseUnits(input.requiredAmount, "requiredAmount", false);
  } else if (dbCtx.objective) {
    requiredAmount = parseExactBaseUnits(dbCtx.objective.targetAmount, "objective.targetAmount", false);
  } else {
    requiredAmount = (BigInt(10) ** BigInt(targetAsset.decimals)).toString();
    limitations.add(
      `No objectiveId or requiredAmount supplied; evaluated market routes for reference size ${requiredAmount} (${targetAsset.symbol}).`
    );
  }

  const effectiveMaxSlippageBps = Math.min(
    dbCtx.policy.maxSlippageBps ?? 1000,
    dbCtx.objective?.maxSlippageBps ?? 1000
  );
  const policyMaxExecCost = dbCtx.policy.maxExecutionCostUsdc !== null ? BigInt(dbCtx.policy.maxExecutionCostUsdc) : null;
  const objMaxExecCost = dbCtx.objective ? BigInt(dbCtx.objective.maxExecutionCostUsdc) : null;
  const effectiveMaxExecutionCostUsdc =
    policyMaxExecCost !== null && objMaxExecCost !== null
      ? minBigInt(policyMaxExecCost, objMaxExecCost)
      : policyMaxExecCost ?? objMaxExecCost;

  const hederaNetId: NetworkId = env === "mainnet" ? "hedera-mainnet" : "hedera-testnet";
  const unichainNetId: NetworkId = env === "mainnet" ? "unichain-mainnet" : "unichain-sepolia";
  const uniContracts = UNICHAIN_PROTOCOL_CONTRACTS[unichainNetId as UnichainEnvironment];

  const recipientAccount = (
    dbCtx.objective?.destinationAccountId ??
    dbCtx.wallets.find((w) => w.network === hederaNetId && w.role === "settlement")?.address ??
    dbCtx.workspace.settlementAccountId ??
    "0.0.0"
  ).trim();
  if (recipientAccount !== "0.0.0" && !isValidHederaAccountId(recipientAccount)) {
    throw new StoreError("invalid", "Destination Hedera account ID must match 0.0.x format.");
  }

  const hederaSource = resolveSourceWalletState(
    dbCtx,
    input.stateSnapshot,
    hederaNetId,
    "HBAR",
    nowMs,
    recipientAccount
  );
  const unichainUsdcSource = resolveSourceWalletState(
    dbCtx,
    input.stateSnapshot,
    unichainNetId,
    uniContracts.usdc,
    nowMs,
    ZERO_ADDRESS
  );
  const unichainWethSource = resolveSourceWalletState(
    dbCtx,
    input.stateSnapshot,
    unichainNetId,
    uniContracts.weth,
    nowMs,
    ZERO_ADDRESS
  );
  const unichainEthState = resolveSourceWalletState(
    dbCtx,
    input.stateSnapshot,
    unichainNetId,
    "ETH",
    nowMs,
    unichainUsdcSource.address
  );

  const adapters = input.quoteAdapters;
  const hasMockedAdapters = Boolean(
    adapters?.saucerV1 || adapters?.hederaAccess || adapters?.uniswap || adapters?.crossChain
  );
  const usdcPerEthInit = adapters?.pricing?.usdcPerEth
    ? BigInt(parseExactBaseUnits(adapters.pricing.usdcPerEth, "usdcPerEth", false))
    : null;

  const objConstraints = (dbCtx.objective?.constraints ?? {}) as { allowedFundingAssets?: string[] };
  const includeWeth =
    env === "mainnet" &&
    (Boolean(adapters?.includeWethCrossChain) ||
      Boolean(objConstraints.allowedFundingAssets?.includes("WETH")) ||
      (unichainWethSource.availableCapital !== null && unichainWethSource.availableCapital > ZERO_BI));

  // Step 2: Evaluate Hedera local and Cross-chain funding routes outside any DB transaction.
  const localEval = await evaluateHederaLocalCandidate({
    dbCtx,
    stateSnapshot: input.stateSnapshot,
    targetNetwork,
    targetAsset,
    requiredAmount,
    effectiveMaxSlippageBps,
    effectiveMaxExecutionCostUsdc,
    nowMs,
    nowIso,
    recipientAccount,
    hederaSource,
    hasMockedAdapters,
    adapters,
    limitations,
  });

  const [crossChainUsdcEval, crossChainWethEval, unichainTestnetCandidate] = await Promise.all([
    evaluateCrossChainCandidate({
      dbCtx,
      stateSnapshot: input.stateSnapshot,
      targetNetwork,
      targetAsset,
      requiredAmount,
      sourceSymbol: "USDC",
      effectiveMaxSlippageBps,
      effectiveMaxExecutionCostUsdc,
      nowMs,
      nowIso,
      recipientAccount,
      unichainSource: unichainUsdcSource,
      unichainEthState,
      hbarUsdcRate: localEval.hbarUsdcRate,
      usdcPerEthInit,
      hasMockedAdapters,
      adapters,
      limitations,
    }),
    includeWeth
      ? evaluateCrossChainCandidate({
          dbCtx,
          stateSnapshot: input.stateSnapshot,
          targetNetwork,
          targetAsset,
          requiredAmount,
          sourceSymbol: "WETH",
          effectiveMaxSlippageBps,
          effectiveMaxExecutionCostUsdc,
          nowMs,
          nowIso,
          recipientAccount,
          unichainSource: unichainWethSource,
          unichainEthState,
          hbarUsdcRate: localEval.hbarUsdcRate,
          usdcPerEthInit,
          hasMockedAdapters,
          adapters,
          limitations,
        })
      : Promise.resolve(null),
    env === "testnet"
      ? evaluateUnichainTestnetCandidate({
          dbCtx,
          stateSnapshot: input.stateSnapshot,
          requiredAmount,
          effectiveMaxSlippageBps,
          effectiveMaxExecutionCostUsdc,
          nowMs,
          nowIso,
          unichainWethSource,
          unichainEthState,
          usdcPerEthInit,
          hasMockedAdapters,
          adapters,
        })
      : Promise.resolve(null),
  ]);

  const mixedCandidate = await evaluateMixedCandidate({
    dbCtx,
    stateSnapshot: input.stateSnapshot,
    targetNetwork,
    targetAsset,
    requiredAmount,
    effectiveMaxSlippageBps,
    effectiveMaxExecutionCostUsdc,
    nowMs,
    nowIso,
    recipientAccount,
    hederaSource,
    unichainSource: unichainUsdcSource,
    unichainEthState,
    localEval,
    crossChainEval: crossChainUsdcEval,
    hasMockedAdapters,
    adapters,
    limitations,
  });

  const candidates: ExecutableRouteCandidate[] = [
    localEval.candidate,
    crossChainUsdcEval.candidate,
    ...(crossChainWethEval ? [crossChainWethEval.candidate] : []),
    ...(unichainTestnetCandidate ? [unichainTestnetCandidate] : []),
    mixedCandidate,
  ];

  // Ensure isAddress reference is valid for sender address validation if needed
  if (unichainUsdcSource.address !== ZERO_ADDRESS && !isAddress(unichainUsdcSource.address)) {
    limitations.add("Registered Unichain wallet address is not a valid EVM address.");
  }

  return {
    workspaceId: dbCtx.workspace.id,
    environment: env,
    objectiveId: dbCtx.objective?.id ?? null,
    evaluatedAt: nowIso,
    targetAsset,
    requiredAmount,
    candidates,
    limitations: Array.from(limitations),
  };
}
