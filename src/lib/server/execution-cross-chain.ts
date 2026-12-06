import "server-only";
import { createHash } from "node:crypto";
import {
  decodeFunctionData,
  encodeFunctionData,
  encodePacked,
  erc20Abi,
  isAddress,
  maxUint160,
  maxUint256,
  padHex,
  parseAbi,
} from "viem";
import {
  HEDERA_NETWORKS,
  SAUCERSWAP_V2_MAINNET,
  UNICHAIN_PROTOCOL_CONTRACTS,
  USDT0_CONTRACTS,
  isValidHederaAccountId,
} from "@/lib/networks";
import { parseExactBaseUnits } from "@/lib/server/contracts";
import { quoteCrossChainFunding } from "@/lib/server/cross-chain";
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
import { evmAddress, hashscan, inspectTokenAccess } from "@/lib/server/hedera";
import type { RecoveryTrigger } from "@/lib/server/intelligence-recovery";
import { appendAuditInTx, canonicalJson, reserveInTx } from "@/lib/server/store";
import {
  inspectUnichainTokenAccess,
  quoteUnichainSwap,
} from "@/lib/server/uniswap";
import { exactAdd, exactSubFloorZero } from "@/lib/server/world-model-math";
import type {
  ExecutionPlanOperationRecord,
  ExecutionPlanRecord,
  PlanOperationStatus,
  ReconciliationStageStatus,
} from "@/types/execution";
import type {
  BaseUnits,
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
const DEFAULT_SAUCER_POOL_FEE = 500;
const DEFAULT_UNISWAP_STABLE_FEE = 100;
const DEFAULT_HEDERA_MIN_GAS_TINYBARS = BigInt(10_000_000); // 0.1 HBAR conservative floor
const ZERO_ADDRESS = `0x${"0".repeat(40)}` as `0x${string}`;
const TX_HASH_RE = /^0x[0-9a-fA-F]{64}$/;

const TESTNET_UNSUPPORTED_REASON =
  "USDT0 LayerZero OFT has no official deployment on unichain-sepolia or hedera-testnet; official USDT0 OFT + SaucerSwap V2 pool operate on mainnet only.";
const DEMO_UNAVAILABLE_REASON =
  "Demo environment is simulated and unavailable for live cross-chain USDT0 transfers.";

const UNICHAIN_SWAP_ROUTER02_ABI = parseAbi([
  "function exactOutputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountOut, uint256 amountInMaximum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountIn)",
  "function multicall(uint256 deadline, bytes[] data) payable returns (bytes[] results)",
]);

const USDT0_OFT_ABI = parseAbi([
  "function send((uint32 dstEid, bytes32 to, uint256 amountLD, uint256 minAmountLD, bytes extraOptions, bytes composeMsg, bytes oftCmd) _sendParam, (uint256 nativeFee, uint256 lzTokenFee) _fee, address _refundAddress) payable returns ((bytes32 guid, uint64 nonce, (uint256 nativeFee, uint256 lzTokenFee) fee) msgReceipt, (uint256 amountSentLD, uint256 amountReceivedLD) oftReceipt)",
]);

const SAUCERSWAP_V2_ROUTER_ABI = parseAbi([
  "function exactInput((bytes path, address recipient, uint256 deadline, uint256 amountIn, uint256 amountOutMinimum) params) payable returns (uint256 amountOut)",
]);

export type CrossChainTransferEventName =
  | "source_submitted"
  | "source_confirmed"
  | "bridge_delayed"
  | "partial_receipt"
  | "destination_arrived"
  | "destination_quote_expired"
  | "insufficient_gas"
  | "destination_failed"
  | "unknown_outcome"
  | "destination_settled";

export interface CrossChainSourceQuoteInput {
  environment: "unichain-mainnet" | "unichain-sepolia";
  tokenIn: string;
  tokenOut: string;
  amountIn?: BaseUnits;
  amountOut?: BaseUnits;
  slippageBps: number;
  sender: string;
  recipient: string;
}

export interface CrossChainSourceQuoteResult {
  protocol: "uniswap-v3" | "uniswap-v4" | "uniswap-trading-api";
  router: string;
  pool: string | null;
  feeTier?: number;
  tokenIn: string;
  tokenOut: string;
  amountIn: BaseUnits;
  maxAmountIn: BaseUnits;
  expectedOut: BaseUnits;
  minOut: BaseUnits;
  deadline?: number;
  quotedAt?: string;
  expiresAt?: string;
  calldata?: `0x${string}`;
  valueWei?: BaseUnits;
}

export interface CrossChainBridgeQuoteInput {
  sourceNetwork: NetworkId;
  destinationNetwork: NetworkId;
  sourceEid: number;
  destinationEid: number;
  oftAddress: string;
  tokenAddress: string;
  sender: string;
  recipientHederaAccount: string;
  recipientBytes32: `0x${string}`;
  amountLD: BaseUnits;
  minAmountLD: BaseUnits;
  slippageBps: number;
}

export interface CrossChainBridgeQuoteResult {
  peersVerified: boolean;
  hederaPeerBytes32: string | null;
  nativeFeeWei: BaseUnits;
  lzTokenFeeWei: BaseUnits;
  amountLD: BaseUnits;
  minAmountLD: BaseUnits;
  quotedAt?: string;
  expiresAt?: string;
  approveTx?: Record<string, unknown>;
  sendTx?: Record<string, unknown>;
}

export interface CrossChainDestinationQuoteInput {
  network: NetworkId;
  tokenInId: string;
  tokenOutId: string;
  amountIn: BaseUnits;
  slippageBps: number;
  recipientHederaAccount: string;
}

export interface CrossChainDestinationQuoteResult {
  available: boolean;
  protocol?: "saucerswap-v2";
  router?: string;
  quoter?: string;
  pool?: string | null;
  feeTier?: number;
  amountIn?: BaseUnits;
  expectedOut?: BaseUnits;
  amountOut?: BaseUnits;
  minOut?: BaseUnits;
  estimatedGasTinybars?: BaseUnits;
  quotedAt?: string;
  expiresAt?: string;
  expired?: boolean;
  detail?: string;
  swapTx?: Record<string, unknown> | null;
}

export interface CrossChainDestinationAccessResult {
  accountExists: boolean;
  usdt0Associated: boolean;
  usdcAssociated: boolean;
  autoAssociationEnabled: boolean;
  usdt0Balance?: BaseUnits;
  usdcBalance?: BaseUnits;
  hbarBalanceTinybars?: BaseUnits;
  requiredGasTinybars?: BaseUnits;
  evmAddress?: string | null;
  detail?: string;
}

export interface CrossChainBoundedAllowanceInput {
  network: NetworkId;
  tokenAddress: string;
  spender: string;
  owner: string;
  amount: BaseUnits;
  approvalMode?: "erc20" | "permit2";
}

export interface CrossChainBoundedAllowanceResult {
  to: string;
  data: `0x${string}`;
  value: BaseUnits;
  chainId?: number;
  spender: string;
  amount: BaseUnits;
  approvalMode?: "erc20" | "permit2";
  currentAllowance?: BaseUnits;
  approvalRequired?: boolean;
}

export interface CrossChainSubmitOrVerifySourceInput {
  planId: string;
  operationId: string;
  transferId: string | null;
  mode: "agent" | "wallet";
  txReference?: string;
  unsignedTransactions?: Array<Record<string, unknown>>;
}

export interface CrossChainSubmitOrVerifySourceResult {
  submitted: boolean;
  confirmed: boolean;
  reverted?: boolean;
  uncertain?: boolean;
  txReference?: string | null;
  bridgeGuid?: string | null;
  actualInputAmount?: BaseUnits | null;
  actualOutputAmount?: BaseUnits | null;
  detail?: string;
}

export interface CrossChainVerifyBridgeDeliveryInput {
  planId: string;
  operationId: string;
  transferId: string;
  bridgeGuid?: string | null;
  sourceTxHash?: string | null;
  recipientHederaAccount: string;
  expectedAmountUsdt0: BaseUnits;
}

export interface CrossChainVerifyBridgeDeliveryResult {
  delivered: boolean;
  delayed?: boolean;
  partial?: boolean;
  uncertain?: boolean;
  failed?: boolean;
  arrivedAmount?: BaseUnits | null;
  bridgeGuid?: string | null;
  destinationTxId?: string | null;
  detail?: string;
}

export interface CrossChainExecuteDestinationSwapInput {
  planId: string;
  operationId: string;
  transferId: string;
  mode: "agent" | "wallet";
  recipientHederaAccount: string;
  amountInUsdt0: BaseUnits;
  minOutUsdc: BaseUnits;
  expectedOutUsdc: BaseUnits;
  quote: CrossChainDestinationQuoteResult;
}

export interface CrossChainExecuteDestinationSwapResult {
  executed: boolean;
  settled: boolean;
  insufficientGas?: boolean;
  quoteExpired?: boolean;
  uncertain?: boolean;
  failed?: boolean;
  txReference?: string | null;
  actualOutUsdc?: BaseUnits | null;
  feeAmount?: BaseUnits | null;
  detail?: string;
}

export interface CrossChainExecAdapters {
  controlledSimulation?: boolean;
  simulationLabel?: string;
  quoteSourceUniswap?: (input: CrossChainSourceQuoteInput) => Promise<CrossChainSourceQuoteResult>;
  quoteBridgeOft?: (input: CrossChainBridgeQuoteInput) => Promise<CrossChainBridgeQuoteResult>;
  quoteDestinationSaucerV2?: (
    input: CrossChainDestinationQuoteInput
  ) => Promise<CrossChainDestinationQuoteResult>;
  inspectDestinationAccess?: (input: {
    network: NetworkId;
    recipientHederaAccount: string;
    usdt0TokenId: string;
    usdcTokenId: string;
  }) => Promise<CrossChainDestinationAccessResult>;
  prepareBoundedAllowance?: (
    input: CrossChainBoundedAllowanceInput
  ) => Promise<CrossChainBoundedAllowanceResult>;
  submitOrVerifySource?: (
    input: CrossChainSubmitOrVerifySourceInput
  ) => Promise<CrossChainSubmitOrVerifySourceResult>;
  verifyBridgeDelivery?: (
    input: CrossChainVerifyBridgeDeliveryInput
  ) => Promise<CrossChainVerifyBridgeDeliveryResult>;
  executeDestinationSwap?: (
    input: CrossChainExecuteDestinationSwapInput
  ) => Promise<CrossChainExecuteDestinationSwapResult>;
}

interface AuthorizationRow {
  id: string;
  approvedOperations: string[];
  maxAmountUsdc: BaseUnits;
  expiresAt: string;
  revokedAt: string | null;
}

interface LoadedPlanContext {
  environment: FinancialEnvironment;
  plan: ExecutionPlanRecord;
  operation: ExecutionPlanOperationRecord;
  planOperations: ExecutionPlanOperationRecord[];
  objective: ObjectiveRecord;
  policy: FinancialPolicyRecord;
  sourceWallet: WalletRecord | null;
  authorization: AuthorizationRow | null;
  transfer: CrossChainTransferRecord | null;
}

interface HandleEventResult {
  status: PlanOperationStatus;
  transferStatus: string;
  requiresReconciliation: boolean;
  recoveryTrigger: string | null;
  retryPermitted: false | boolean;
  detail: string;
}

function toBaseUnitsString(value: unknown, fallback = "0"): BaseUnits {
  if (typeof value === "string" && /^\d+$/.test(value.trim())) return value.trim();
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return String(value);
  if (typeof value === "bigint" && value >= ZERO) return value.toString();
  return fallback;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function normalizeHederaNetwork(environment: FinancialEnvironment): "hedera-mainnet" | "hedera-testnet" {
  return environment === "mainnet" ? "hedera-mainnet" : "hedera-testnet";
}

function normalizeUnichainNetwork(environment: FinancialEnvironment): "unichain-mainnet" | "unichain-sepolia" {
  return environment === "mainnet" ? "unichain-mainnet" : "unichain-sepolia";
}

function isTestnetOrDemoCrossChain(
  environment: FinancialEnvironment,
  opNetwork: NetworkId
): boolean {
  return (
    environment === "testnet" ||
    environment === "demo" ||
    opNetwork === "unichain-sepolia" ||
    opNetwork === "hedera-testnet"
  );
}

/** Rejects MaxUint256 / MaxUint160 unbounded allowances and validates encoded ERC-20 approve calldata. */
function assertStrictlyBoundedAllowance(
  amountStr: BaseUnits,
  data?: `0x${string}`,
  label = "allowance"
): BaseUnits {
  const clean = parseExactBaseUnits(amountStr, label, false);
  const amount = BigInt(clean);
  if (amount >= maxUint256 || amount === maxUint160) {
    throw new StoreError(
      "conflict",
      `${label} must be strictly bounded; MaxUint256 and MaxUint160 approvals are forbidden.`
    );
  }
  if (data && data.toLowerCase().startsWith("0x095ea7b3")) {
    const decoded = decodeFunctionData({ abi: erc20Abi, data });
    if (decoded.functionName === "approve" && Array.isArray(decoded.args)) {
      const encodedAmount = BigInt(decoded.args[1] as bigint);
      if (encodedAmount <= ZERO || encodedAmount >= maxUint256 || encodedAmount === maxUint160) {
        throw new StoreError(
          "conflict",
          `${label} calldata encodes an unbounded or non-positive approval amount.`
        );
      }
      if (encodedAmount !== amount) {
        throw new StoreError(
          "conflict",
          `${label} calldata amount (${encodedAmount.toString()}) mismatches bounded allowance (${amount.toString()}).`
        );
      }
    }
  }
  return clean;
}

function resolveEffectiveSlippageBps(
  requested: number | undefined,
  policy: FinancialPolicyRecord,
  objective: ObjectiveRecord
): { ok: true; slippageBps: number } | { ok: false; reason: string } {
  const maxAllowed = Math.min(policy.maxSlippageBps ?? 10_000, objective.maxSlippageBps);
  const effective = requested ?? maxAllowed;
  if (!Number.isInteger(effective) || effective < 0 || effective > 1000) {
    return { ok: false, reason: "Slippage must be an integer between 0 and 1000 bps." };
  }
  if (effective > maxAllowed) {
    return {
      ok: false,
      reason: `Requested slippage ${effective} bps exceeds policy/objective limit of ${maxAllowed} bps.`,
    };
  }
  return { ok: true, slippageBps: effective };
}

function checkPolicyPermissions(
  policy: FinancialPolicyRecord,
  kind: string,
  opNetwork: NetworkId
): string | null {
  const perms = (policy.permissions ?? {}) as Record<string, unknown>;
  if (perms.executionPaused || perms.emergencyPause || perms.emergency_pause) {
    return "Execution is paused by workspace emergency controls.";
  }
  const family = opNetwork.startsWith("hedera-") ? "hedera" : "unichain";
  if (!policy.allowedNetworks.includes(family)) {
    return `Workspace policy does not permit ${family} network operations.`;
  }
  const ops = policy.allowedOperations as string[];
  if (kind === "saucerswap-v2-swap" || kind === "local-swap") {
    if (!ops.includes("local-swap") && !ops.includes("cross-chain-transfer")) {
      return "Workspace policy does not permit destination SaucerSwap conversion.";
    }
  } else if (kind === "uniswap-swap" || kind === "allowance-approval") {
    if (!ops.includes("cross-chain-transfer") && !ops.includes("uniswap-swap")) {
      return "Workspace policy does not permit Uniswap / bounded approval operations.";
    }
  } else if (kind === "cross-chain-transfer") {
    if (!ops.includes("cross-chain-transfer")) {
      return "Workspace policy does not permit cross-chain-transfer operations.";
    }
  }
  return null;
}

async function loadPlanContextInTx(
  tx: Tx,
  userId: string,
  workspaceId: string,
  planId: string,
  operationId: string,
  objectiveId: string,
  sourceWalletId?: string,
  transferIdHint?: string,
  forUpdate = false
): Promise<LoadedPlanContext> {
  const { environment } = await requireRole(tx, userId, workspaceId, WRITERS);
  const validPlanId = requireUuid(planId, "plan");
  const validOpId = requireUuid(operationId, "operation");
  const validObjId = requireUuid(objectiveId, "objective");
  const lockSql = forUpdate ? " for update" : "";

  const planRow = (
    await tx.query<Row>(
      `select * from execution_plans where workspace_id = $1 and id = $2${lockSql}`,
      [workspaceId, validPlanId]
    )
  ).rows[0];
  if (!planRow) throw new StoreError("not_found", "Execution plan not found in this workspace.");
  const plan = toRecord<ExecutionPlanRecord>(planRow);
  if (plan.objectiveId !== validObjId) {
    throw new StoreError("conflict", "Execution plan does not belong to the specified objective.");
  }

  const opRows = (
    await tx.query<Row>(
      `select * from execution_plan_operations where workspace_id = $1 and plan_id = $2 order by sequence_order asc${lockSql}`,
      [workspaceId, validPlanId]
    )
  ).rows;
  const planOperations = opRows.map((r) => toRecord<ExecutionPlanOperationRecord>(r));
  const operation = planOperations.find((o) => o.id === validOpId);
  if (!operation) {
    throw new StoreError("not_found", "Execution plan operation not found in this plan.");
  }

  const objectiveRow = (
    await tx.query<Row>(
      "select * from objectives where workspace_id = $1 and id = $2",
      [workspaceId, validObjId]
    )
  ).rows[0];
  if (!objectiveRow) throw new StoreError("not_found", "Objective not found in this workspace.");
  const objective = toRecord<ObjectiveRecord>(objectiveRow);

  const policyRow = (
    await tx.query<Row>(
      "select * from financial_policies where workspace_id = $1 order by version desc limit 1",
      [workspaceId]
    )
  ).rows[0];
  if (!policyRow) throw new StoreError("not_found", "Workspace financial policy not found.");
  const policy = toRecord<FinancialPolicyRecord>(policyRow);

  const preferredWalletId = sourceWalletId
    ? requireUuid(sourceWalletId, "sourceWallet")
    : operation.walletId && operation.network.startsWith("unichain-")
      ? operation.walletId
      : null;

  let sourceWalletRow: Row | undefined;
  if (preferredWalletId) {
    sourceWalletRow = (
      await tx.query<Row>(
        "select * from wallets where workspace_id = $1 and id = $2",
        [workspaceId, preferredWalletId]
      )
    ).rows[0];
  } else {
    sourceWalletRow = (
      await tx.query<Row>(
        `select * from wallets
         where workspace_id = $1 and network like 'unichain-%' and role in ('funding', 'settlement')
         order by created_at asc limit 1`,
        [workspaceId]
      )
    ).rows[0];
  }
  const sourceWallet = sourceWalletRow ? toRecord<WalletRecord>(sourceWalletRow) : null;

  let authRow: Row | undefined;
  if (operation.authorizationId) {
    authRow = (
      await tx.query<Row>(
        "select * from authorizations where workspace_id = $1 and id = $2",
        [workspaceId, operation.authorizationId]
      )
    ).rows[0];
  } else {
    authRow = (
      await tx.query<Row>(
        `select * from authorizations
         where workspace_id = $1 and objective_id = $2 and strategy_id = $3 and revoked_at is null
         order by created_at desc limit 1`,
        [workspaceId, validObjId, plan.strategyId]
      )
    ).rows[0];
  }
  const authorization = authRow ? toRecord<AuthorizationRow>(authRow) : null;

  const resolvedTransferId =
    transferIdHint ??
    operation.crossChainTransferId ??
    planOperations.find((o) => Boolean(o.crossChainTransferId))?.crossChainTransferId ??
    (typeof asRecord(plan.payload).crossChainTransferId === "string"
      ? (asRecord(plan.payload).crossChainTransferId as string)
      : null);

  let transferRow: Row | undefined;
  if (resolvedTransferId) {
    transferRow = (
      await tx.query<Row>(
        `select * from cross_chain_transfers where workspace_id = $1 and id = $2${lockSql}`,
        [workspaceId, requireUuid(resolvedTransferId, "transfer")]
      )
    ).rows[0];
  }
  const transfer = transferRow ? toRecord<CrossChainTransferRecord>(transferRow) : null;

  return {
    environment,
    plan,
    operation,
    planOperations,
    objective,
    policy,
    sourceWallet,
    authorization,
    transfer,
  };
}

async function blockOperationInTx(
  tx: Tx,
  workspaceId: string,
  operation: ExecutionPlanOperationRecord,
  objectiveId: string,
  reason: string,
  evidencePatch: Record<string, unknown>,
  status: PlanOperationStatus = "blocked",
  eventType = "cross_chain_step_blocked"
) {
  const mergedEvidence = {
    ...asRecord(operation.reconciliationEvidence),
    ...evidencePatch,
    reason,
    updatedAt: new Date().toISOString(),
  };
  await tx.query(
    `update execution_plan_operations
     set status = $3, reconciliation_evidence = $4::jsonb, updated_at = now()
     where workspace_id = $1 and id = $2`,
    [workspaceId, operation.id, status, JSON.stringify(mergedEvidence)]
  );
  await tx.query(
    `insert into agent_events (workspace_id, objective_id, stage, event_type, entity_type, entity_id, detail)
     values ($1, $2, 'execute', $3, 'operation', $4, $5::jsonb)`,
    [
      workspaceId,
      objectiveId,
      eventType,
      operation.id,
      JSON.stringify({ planId: operation.planId, kind: operation.kind, status, reason }),
    ]
  );
}

async function emitRecoveryRevisionInTx(
  tx: Tx,
  input: {
    workspaceId: string;
    objectiveId: string;
    plan: ExecutionPlanRecord;
    trigger: RecoveryTrigger | string;
    remainingShortfall: BaseUnits;
    status: "proposed" | "verified" | "abstained" | "blocked" | "superseded";
    nextPlanStatus: ExecutionPlanRecord["status"];
    recoveredAllocationActions: Array<Record<string, unknown>>;
    payload: Record<string, unknown>;
  }
) {
  const maxRow = (
    await tx.query<{ max_rev: number }>(
      "select coalesce(max(to_revision), 0) as max_rev from execution_recovery_revisions where plan_id = $1",
      [input.plan.id]
    )
  ).rows[0];
  const fromRev = Number(input.plan.recoveryRevision ?? 0);
  const toRev = Math.max(fromRev, Number(maxRow?.max_rev ?? 0)) + 1;

  await tx.query(
    `insert into execution_recovery_revisions (
       workspace_id, objective_id, plan_id, from_revision, to_revision, trigger,
       remaining_shortfall, recovered_allocation_actions, late_arrival_handled, status, payload
     ) values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, false, $9, $10::jsonb)`,
    [
      input.workspaceId,
      input.objectiveId,
      input.plan.id,
      fromRev,
      toRev,
      input.trigger,
      input.remainingShortfall,
      JSON.stringify(input.recoveredAllocationActions),
      input.status,
      JSON.stringify(input.payload),
    ]
  );

  await tx.query(
    `update execution_plans
     set recovery_revision = $3, status = $4, pause_reason = $5, updated_at = now()
     where workspace_id = $1 and id = $2`,
    [
      input.workspaceId,
      input.plan.id,
      toRev,
      input.nextPlanStatus,
      typeof input.payload.reason === "string" ? input.payload.reason : input.plan.pauseReason,
    ]
  );
}

async function inspectDestinationAccessSafe(
  environment: FinancialEnvironment,
  recipientHederaAccount: string,
  adapters?: CrossChainExecAdapters
): Promise<CrossChainDestinationAccessResult> {
  const hederaUsdt0Id = USDT0_CONTRACTS.mainnet.hedera.tokenId;
  const hederaNet = normalizeHederaNetwork(environment);
  const hederaUsdcId = HEDERA_NETWORKS[hederaNet === "hedera-mainnet" ? "mainnet" : "testnet"].usdcAsset.identifier;

  if (adapters?.inspectDestinationAccess) {
    return adapters.inspectDestinationAccess({
      network: hederaNet,
      recipientHederaAccount,
      usdt0TokenId: hederaUsdt0Id,
      usdcTokenId: hederaUsdcId,
    });
  }

  if (environment !== "mainnet") {
    return {
      accountExists: false,
      usdt0Associated: false,
      usdcAssociated: false,
      autoAssociationEnabled: false,
      detail: TESTNET_UNSUPPORTED_REASON,
    };
  }

  const [usdt0Access, usdcAccess] = await Promise.all([
    inspectTokenAccess("mainnet", recipientHederaAccount, hederaUsdt0Id),
    inspectTokenAccess("mainnet", recipientHederaAccount, hederaUsdcId),
  ]);

  const accountExists = usdt0Access.exists && usdcAccess.exists;
  const canUsdt0 = accountExists && (usdt0Access.associated || usdt0Access.autoAssociation);
  const canUsdc = accountExists && (usdcAccess.associated || usdcAccess.autoAssociation);

  let detail = `Recipient ${recipientHederaAccount} ready for Hedera USDT0 (${hederaUsdt0Id}) and USDC (${hederaUsdcId}).`;
  if (!accountExists) {
    detail = `Recipient Hedera account ${recipientHederaAccount} does not exist on mainnet.`;
  } else if (!canUsdt0) {
    detail = `Recipient ${recipientHederaAccount} must associate Hedera USDT0 (${hederaUsdt0Id}) before OFT delivery.`;
  } else if (!canUsdc) {
    detail = `Recipient ${recipientHederaAccount} must associate Hedera USDC (${hederaUsdcId}) before SaucerSwap V2 conversion.`;
  }

  return {
    accountExists,
    usdt0Associated: usdt0Access.associated,
    usdcAssociated: usdcAccess.associated,
    autoAssociationEnabled: usdt0Access.autoAssociation || usdcAccess.autoAssociation,
    evmAddress: usdt0Access.evmAddress ?? usdcAccess.evmAddress ?? null,
    detail,
  };
}

function normalizeSaucerQuote(raw: CrossChainDestinationQuoteResult) {
  const expectedOut = toBaseUnitsString(raw.expectedOut ?? raw.amountOut, "0");
  const minOut = toBaseUnitsString(raw.minOut, "0");
  const amountIn = toBaseUnitsString(raw.amountIn, "0");
  const estimatedGasTinybars = toBaseUnitsString(
    raw.estimatedGasTinybars ?? DEFAULT_HEDERA_MIN_GAS_TINYBARS.toString(),
    DEFAULT_HEDERA_MIN_GAS_TINYBARS.toString()
  );
  const expired =
    raw.expired === true ||
    (typeof raw.expiresAt === "string" && Number.isFinite(Date.parse(raw.expiresAt)) && Date.parse(raw.expiresAt) <= Date.now());
  return {
    ...raw,
    protocol: raw.protocol ?? "saucerswap-v2",
    router: raw.router ?? SAUCERSWAP_V2_MAINNET.swapRouter,
    quoter: raw.quoter ?? SAUCERSWAP_V2_MAINNET.quoterV2,
    pool: raw.pool ?? null,
    feeTier: raw.feeTier ?? DEFAULT_SAUCER_POOL_FEE,
    amountIn,
    expectedOut,
    minOut,
    estimatedGasTinybars,
    expired,
  };
}

function resolveTransferExpectedUsdt0(
  operation: ExecutionPlanOperationRecord,
  planOperations: ExecutionPlanOperationRecord[],
  transfer: CrossChainTransferRecord | null
): BaseUnits {
  if (transfer) {
    const qp = asRecord(transfer.quotePayload);
    const oft = asRecord(qp.oftBridge);
    if (typeof oft.amountLD === "string" && /^\d+$/.test(oft.amountLD) && BigInt(oft.amountLD) > ZERO) {
      return oft.amountLD;
    }
    if (BigInt(toBaseUnitsString(transfer.amountIn)) > ZERO) {
      return toBaseUnitsString(transfer.amountIn);
    }
  }
  const bridgeOp = planOperations.find((o) => o.kind === "cross-chain-transfer");
  if (bridgeOp && BigInt(toBaseUnitsString(bridgeOp.inputAmount)) > ZERO) {
    return toBaseUnitsString(bridgeOp.inputAmount);
  }
  return toBaseUnitsString(operation.inputAmount, "1");
}

function buildUnsignedBoundedApproveTx(params: {
  network: NetworkId;
  tokenAddress: `0x${string}`;
  spender: `0x${string}`;
  amount: bigint;
  description: string;
}) {
  const data = encodeFunctionData({
    abi: erc20Abi,
    functionName: "approve",
    args: [params.spender, params.amount],
  });
  const boundedAmount = assertStrictlyBoundedAllowance(params.amount.toString(), data, "ERC-20 approval");
  return {
    kind: "allowance-approval",
    network: params.network,
    to: params.tokenAddress,
    functionName: "approve",
    data,
    value: "0",
    spender: params.spender,
    amount: boundedAmount,
    bounded: true,
    description: params.description,
  };
}

/**
 * Prepares a single step in the 5-step cross-chain execution route:
 *   1. `allowance-approval` (strictly bounded ERC-20/Permit2 approval, never MaxUint256)
 *   2. `uniswap-swap` (Unichain USDC -> USDT0 via Uniswap V3/V4)
 *   3. `cross-chain-transfer` (Unichain USDT0 -> Hedera USDT0 via LayerZero OFT v2)
 *   4. `destination-verify` (Hedera USDT0 receipt & token association verification)
 *   5. `saucerswap-v2-swap` (Hedera USDT0 -> Hedera USDC via SaucerSwap V2 after arrival + fresh requote + gas)
 *
 * Refuses testnet/demo bridge claims honestly (`unsupported: true`, `status: 'blocked'`) unless
 * `adapters.controlledSimulation === true`, never submits unauthorized mainnet transactions,
 * and blocks premature destination swaps before verified bridge receipt.
 */
export async function prepareCrossChainExecutionStep(
  db: Database,
  userId: string,
  workspaceId: string,
  input: {
    planId: string;
    operationId: string;
    objectiveId: string;
    mode: "agent" | "wallet";
    slippageBps?: number;
    recipientHederaAccount?: string;
    sourceWalletId?: string;
    adapters?: CrossChainExecAdapters;
  }
): Promise<{
  operationId: string;
  transferId: string | null;
  status: PlanOperationStatus;
  unsupported: boolean;
  unsignedTransactions: Array<Record<string, unknown>>;
  detail: string;
}> {
  if (input.mode !== "agent" && input.mode !== "wallet") {
    throw new StoreError("invalid", "Execution mode must be 'agent' or 'wallet'.");
  }

  // Phase 1: Short DB read transaction to validate access, policy, plan, dependencies, and existing transfer.
  const ctx = await transaction(db, userId, (tx) =>
    loadPlanContextInTx(
      tx,
      userId,
      workspaceId,
      input.planId,
      input.operationId,
      input.objectiveId,
      input.sourceWalletId
    )
  );

  const { environment, plan, operation, planOperations, objective, policy, sourceWallet, authorization, transfer } =
    ctx;
  const controlledSim = input.adapters?.controlledSimulation === true;

  // 1. Testnet / Demo honesty guard (never invent a testnet USDT0 OFT deployment).
  if (isTestnetOrDemoCrossChain(environment, operation.network) && !controlledSim) {
    const reason = environment === "demo" ? DEMO_UNAVAILABLE_REASON : TESTNET_UNSUPPORTED_REASON;
    await transaction(db, userId, async (tx) => {
      await requireRole(tx, userId, workspaceId, WRITERS);
      await blockOperationInTx(
        tx,
        workspaceId,
        operation,
        objective.id,
        reason,
        { unsupported: true, network: operation.network, environment },
        "blocked",
        "cross_chain_unsupported_testnet"
      );
    });
    return {
      operationId: operation.id,
      transferId: transfer?.id ?? null,
      status: "blocked",
      unsupported: true,
      unsignedTransactions: [],
      detail: reason,
    };
  }

  // 2. Plan & terminal / reconciliation state guards.
  if (operation.status === "cancelled" || ["cancelled", "abstained", "failed"].includes(plan.status)) {
    const reason = `Operation cannot be prepared because plan is '${plan.status}' and operation is '${operation.status}'.`;
    return {
      operationId: operation.id,
      transferId: transfer?.id ?? null,
      status: operation.status === "cancelled" ? "cancelled" : "blocked",
      unsupported: false,
      unsignedTransactions: [],
      detail: reason,
    };
  }

  const transferRecovery = asRecord(transfer?.recoveryContext);
  if (
    operation.kind !== "saucerswap-v2-swap" &&
    (operation.status === "reconciliation_required" ||
      (transfer?.status === "reconciliation_required" && transferRecovery.unknownOutcomeBlocked === true))
  ) {
    const reason =
      "Blocked: cross-chain transfer has an uncertain outcome in reconciliation_required; automatic bridge resubmit is forbidden.";
    return {
      operationId: operation.id,
      transferId: transfer?.id ?? null,
      status: "reconciliation_required",
      unsupported: false,
      unsignedTransactions: [],
      detail: reason,
    };
  }

  // 3. Policy & slippage verification.
  const policyErr = checkPolicyPermissions(policy, operation.kind, operation.network);
  if (policyErr) {
    await transaction(db, userId, async (tx) => {
      await requireRole(tx, userId, workspaceId, WRITERS);
      await blockOperationInTx(tx, workspaceId, operation, objective.id, policyErr, { policyBlocked: true });
    });
    return {
      operationId: operation.id,
      transferId: transfer?.id ?? null,
      status: "blocked",
      unsupported: false,
      unsignedTransactions: [],
      detail: policyErr,
    };
  }

  const slipRes = resolveEffectiveSlippageBps(input.slippageBps, policy, objective);
  if (!slipRes.ok) {
    await transaction(db, userId, async (tx) => {
      await requireRole(tx, userId, workspaceId, WRITERS);
      await blockOperationInTx(tx, workspaceId, operation, objective.id, slipRes.reason, { slippageBlocked: true });
    });
    return {
      operationId: operation.id,
      transferId: transfer?.id ?? null,
      status: "blocked",
      unsupported: false,
      unsignedTransactions: [],
      detail: slipRes.reason,
    };
  }
  const slippageBps = slipRes.slippageBps;

  // 4. Authorization boundary (agent mode on mainnet requires valid non-revoked, unexpired authorization).
  const authExpired =
    authorization !== null && Number.isFinite(Date.parse(authorization.expiresAt))
      ? Date.parse(authorization.expiresAt) <= Date.now()
      : false;
  if (authorization && (authorization.revokedAt !== null || authExpired)) {
    const reason = "Scoped authorization is revoked or expired.";
    await transaction(db, userId, async (tx) => {
      await requireRole(tx, userId, workspaceId, WRITERS);
      await blockOperationInTx(tx, workspaceId, operation, objective.id, reason, { authorizationInvalid: true });
    });
    return {
      operationId: operation.id,
      transferId: transfer?.id ?? null,
      status: "blocked",
      unsupported: false,
      unsignedTransactions: [],
      detail: reason,
    };
  }
  if (input.mode === "agent" && !controlledSim && !authorization) {
    const reason =
      "Unauthorized: agent execution mode requires an active scoped authorization before preparing or submitting mainnet transactions.";
    await transaction(db, userId, async (tx) => {
      await requireRole(tx, userId, workspaceId, WRITERS);
      await blockOperationInTx(
        tx,
        workspaceId,
        operation,
        objective.id,
        reason,
        { authorizationMissing: true },
        "awaiting_authorization"
      );
    });
    return {
      operationId: operation.id,
      transferId: transfer?.id ?? null,
      status: "awaiting_authorization",
      unsupported: false,
      unsignedTransactions: [],
      detail: reason,
    };
  }

  // 5. Dependency graph & premature destination execution checks.
  for (const depKey of operation.dependsOnKeys) {
    const depOp = planOperations.find((o) => o.operationKey === depKey);
    if (!depOp) {
      const reason = `Missing dependency operation '${depKey}' in execution plan.`;
      await transaction(db, userId, async (tx) => {
        await requireRole(tx, userId, workspaceId, WRITERS);
        await blockOperationInTx(tx, workspaceId, operation, objective.id, reason, { missingDependency: depKey });
      });
      return {
        operationId: operation.id,
        transferId: transfer?.id ?? null,
        status: "blocked",
        unsupported: false,
        unsignedTransactions: [],
        detail: reason,
      };
    }

    if (operation.kind === "destination-verify") {
      if (!["submitted", "confirming", "confirmed"].includes(depOp.status)) {
        const reason = `Cannot verify destination receipt before bridge step '${depKey}' is submitted (current: '${depOp.status}').`;
        await transaction(db, userId, async (tx) => {
          await requireRole(tx, userId, workspaceId, WRITERS);
          await blockOperationInTx(tx, workspaceId, operation, objective.id, reason, { dependencyNotSubmitted: depKey });
        });
        return {
          operationId: operation.id,
          transferId: transfer?.id ?? null,
          status: "blocked",
          unsupported: false,
          unsignedTransactions: [],
          detail: reason,
        };
      }
    } else if (depOp.status !== "confirmed") {
      const reason = `Precondition unmet: dependency '${depKey}' is '${depOp.status}', expected 'confirmed'.`;
      await transaction(db, userId, async (tx) => {
        await requireRole(tx, userId, workspaceId, WRITERS);
        await blockOperationInTx(tx, workspaceId, operation, objective.id, reason, { unmetDependency: depKey });
      });
      return {
        operationId: operation.id,
        transferId: transfer?.id ?? null,
        status: "blocked",
        unsupported: false,
        unsignedTransactions: [],
        detail: reason,
      };
    }
  }

  if (operation.kind === "saucerswap-v2-swap") {
    const verifyOp = planOperations.find((o) => o.kind === "destination-verify");
    if (verifyOp && verifyOp.status !== "confirmed") {
      const reason = `Premature destination swap blocked: destination verification '${verifyOp.operationKey}' is '${verifyOp.status}', not 'confirmed'.`;
      await transaction(db, userId, async (tx) => {
        await requireRole(tx, userId, workspaceId, WRITERS);
        await blockOperationInTx(tx, workspaceId, operation, objective.id, reason, { prematureDestinationSwap: true });
      });
      return {
        operationId: operation.id,
        transferId: transfer?.id ?? null,
        status: "blocked",
        unsupported: false,
        unsignedTransactions: [],
        detail: reason,
      };
    }

    const arrivedAmtFromCtx =
      typeof transferRecovery.arrivedAmount === "string" && /^\d+$/.test(transferRecovery.arrivedAmount)
        ? BigInt(transferRecovery.arrivedAmount)
        : ZERO;
    const transferArrived =
      transfer !== null &&
      (transfer.status === "destination_confirmed" ||
        (transfer.status === "reconciliation_required" &&
          transferRecovery.unknownOutcomeBlocked !== true &&
          arrivedAmtFromCtx > ZERO));

    if (!transferArrived) {
      const reason = `Premature destination swap blocked: Hedera USDT0 arrival has not been verified (transfer status: '${transfer?.status ?? "none"}').`;
      await transaction(db, userId, async (tx) => {
        await requireRole(tx, userId, workspaceId, WRITERS);
        await blockOperationInTx(tx, workspaceId, operation, objective.id, reason, {
          prematureDestinationSwap: true,
          transferStatus: transfer?.status ?? null,
        });
      });
      return {
        operationId: operation.id,
        transferId: transfer?.id ?? null,
        status: "blocked",
        unsupported: false,
        unsignedTransactions: [],
        detail: reason,
      };
    }
  }

  const recipientAccount = (input.recipientHederaAccount ?? objective.destinationAccountId).trim();
  if (!isValidHederaAccountId(recipientAccount)) {
    throw new StoreError("invalid", "Recipient Hedera account ID must match 0.0.x format.");
  }

  const unichainNet = normalizeUnichainNetwork(environment);
  const hederaNet = normalizeHederaNetwork(environment);
  const uniContracts = UNICHAIN_PROTOCOL_CONTRACTS[unichainNet];
  const senderAddress = (
    sourceWallet && isAddress(sourceWallet.address) ? sourceWallet.address : ZERO_ADDRESS
  ).toLowerCase() as `0x${string}`;
  const hederaUsdt0Id = USDT0_CONTRACTS.mainnet.hedera.tokenId;
  const hederaUsdcId = HEDERA_NETWORKS[hederaNet === "hedera-mainnet" ? "mainnet" : "testnet"].usdcAsset.identifier;
  const recipientEvm = evmAddress(recipientAccount).toLowerCase() as `0x${string}`;
  const recipientBytes32 = padHex(recipientEvm, { size: 32 }).toLowerCase() as `0x${string}`;

  // Phase 2: External reads / quotes / access checks OUTSIDE any DB transaction.
  const destAccess = await inspectDestinationAccessSafe(environment, recipientAccount, input.adapters);
  const canReceiveUsdt0 =
    destAccess.accountExists && (destAccess.usdt0Associated || destAccess.autoAssociationEnabled);
  const canReceiveUsdc =
    destAccess.accountExists && (destAccess.usdcAssociated || destAccess.autoAssociationEnabled);

  const unsignedTransactions: Array<Record<string, unknown>> = [];
  let nextStatus: PlanOperationStatus = "ready";
  let nextReconciliationStatus: ReconciliationStageStatus = "prepared";
  let detail = "";
  let quotePayloadToPersist: Record<string, unknown> | null = null;
  let recoveryPatch: Record<string, unknown> = {};
  let nextExpectedOut: BaseUnits | null = operation.expectedOutputAmount;
  let nextMinOut: BaseUnits | null = operation.minOutputAmount;
  let nextTransferStatus: CrossChainTransferStatus | null = null;
  let nextBridgeGuid: string | null = null;
  let arrivedAmountForTransfer: BaseUnits | null = null;
  let sourceSwapAmountUsdt0: BaseUnits = resolveTransferExpectedUsdt0(operation, planOperations, transfer);

  if (operation.kind === "token-association") {
    if (canReceiveUsdt0 && canReceiveUsdc) {
      nextStatus = "confirmed";
      nextReconciliationStatus = "settlement_verified";
      detail = `Destination account ${recipientAccount} already satisfies Hedera USDT0 and USDC token associations.`;
    } else {
      const missing: string[] = [];
      if (!canReceiveUsdt0) missing.push(hederaUsdt0Id);
      if (!canReceiveUsdc) missing.push(hederaUsdcId);
      unsignedTransactions.push({
        kind: "token-association",
        network: hederaNet,
        accountId: recipientAccount,
        tokenIds: missing,
        description: `Associate Hedera account ${recipientAccount} with ${missing.join(", ")}.`,
      });
      detail = `Prepared Hedera token association transaction for ${recipientAccount} (${missing.join(", ")}).`;
    }
  } else if (operation.kind === "allowance-approval") {
    if (!destAccess.accountExists || !canReceiveUsdt0 || !canReceiveUsdc) {
      const reason =
        destAccess.detail ??
        `Destination compatibility check failed for ${recipientAccount} (usdt0Associated=${destAccess.usdt0Associated}, usdcAssociated=${destAccess.usdcAssociated}).`;
      await transaction(db, userId, async (tx) => {
        await requireRole(tx, userId, workspaceId, WRITERS);
        await blockOperationInTx(tx, workspaceId, operation, objective.id, reason, {
          destinationAccess: destAccess,
        });
      });
      return {
        operationId: operation.id,
        transferId: transfer?.id ?? null,
        status: "blocked",
        unsupported: false,
        unsignedTransactions: [],
        detail: reason,
      };
    }

    const uniswapOp = planOperations.find((o) => o.kind === "uniswap-swap");
    const targetToken = (
      operation.inputAssetId ||
      (uniswapOp ? uniContracts.usdc : USDT0_CONTRACTS.mainnet.unichain.token)
    ).toLowerCase() as `0x${string}`;
    const spender = (
      uniswapOp ? uniContracts.swapRouter02 : USDT0_CONTRACTS.mainnet.unichain.oft
    ).toLowerCase() as `0x${string}`;

    let boundedAmountStr = toBaseUnitsString(operation.inputAmount, "0");
    if (uniswapOp && input.adapters?.quoteSourceUniswap) {
      const uniQuote = await input.adapters.quoteSourceUniswap({
        environment: unichainNet,
        tokenIn: uniContracts.usdc,
        tokenOut: (uniContracts.usdt0 ?? USDT0_CONTRACTS.mainnet.unichain.token),
        amountOut: toBaseUnitsString(uniswapOp.expectedOutputAmount ?? sourceSwapAmountUsdt0, sourceSwapAmountUsdt0),
        slippageBps,
        sender: senderAddress,
        recipient: senderAddress,
      });
      boundedAmountStr = toBaseUnitsString(uniQuote.maxAmountIn, boundedAmountStr);
      sourceSwapAmountUsdt0 = toBaseUnitsString(uniQuote.expectedOut, sourceSwapAmountUsdt0);
    } else if (!controlledSim && environment === "mainnet" && uniswapOp) {
      const uniQuote = await quoteUnichainSwap({
        environment: "unichain-mainnet",
        tokenIn: uniContracts.usdc,
        tokenOut: USDT0_CONTRACTS.mainnet.unichain.token,
        amountOut: toBaseUnitsString(uniswapOp.expectedOutputAmount ?? sourceSwapAmountUsdt0, sourceSwapAmountUsdt0),
        slippageBps,
        sender: senderAddress,
      });
      boundedAmountStr = uniQuote.maxAmountIn;
      sourceSwapAmountUsdt0 = uniQuote.expectedOut;
    }

    if (BigInt(boundedAmountStr) <= ZERO) {
      throw new StoreError("invalid", "Bounded allowance amount must be greater than zero.");
    }

    if (input.adapters?.prepareBoundedAllowance) {
      const prep = await input.adapters.prepareBoundedAllowance({
        network: operation.network,
        tokenAddress: targetToken,
        spender,
        owner: senderAddress,
        amount: boundedAmountStr,
        approvalMode: "erc20",
      });
      const safeAmount = assertStrictlyBoundedAllowance(prep.amount, prep.data, "boundedAllowance");
      unsignedTransactions.push({
        kind: "allowance-approval",
        network: operation.network,
        to: prep.to,
        data: prep.data,
        value: prep.value ?? "0",
        spender: prep.spender,
        amount: safeAmount,
        bounded: true,
        approvalMode: prep.approvalMode ?? "erc20",
        description: `Bounded ERC-20 approval of ${safeAmount} units for spender ${prep.spender}.`,
      });
    } else {
      if (!controlledSim && environment === "mainnet" && isAddress(senderAddress) && senderAddress !== ZERO_ADDRESS) {
        await inspectUnichainTokenAccess("unichain-mainnet", senderAddress, targetToken).catch(() => null);
      }
      unsignedTransactions.push(
        buildUnsignedBoundedApproveTx({
          network: operation.network,
          tokenAddress: targetToken,
          spender,
          amount: BigInt(boundedAmountStr),
          description: `Bounded ERC-20 approval of ${boundedAmountStr} units for spender ${spender}.`,
        })
      );
    }
    detail = `Prepared strictly bounded allowance approval (${boundedAmountStr} base units) and verified Hedera destination associations.`;
  } else if (operation.kind === "uniswap-swap") {
    const tokenIn = (operation.inputAssetId || uniContracts.usdc).toLowerCase() as `0x${string}`;
    const tokenOut = (
      operation.outputAssetId ||
      uniContracts.usdt0 ||
      USDT0_CONTRACTS.mainnet.unichain.token
    ).toLowerCase() as `0x${string}`;
    const desiredUsdt0Out = toBaseUnitsString(
      operation.expectedOutputAmount ?? operation.inputAmount,
      sourceSwapAmountUsdt0
    );

    let swapQuote: CrossChainSourceQuoteResult;
    if (input.adapters?.quoteSourceUniswap) {
      swapQuote = await input.adapters.quoteSourceUniswap({
        environment: unichainNet,
        tokenIn,
        tokenOut,
        amountOut: desiredUsdt0Out,
        slippageBps,
        sender: senderAddress,
        recipient: senderAddress,
      });
    } else {
      const liveQuote = await quoteUnichainSwap({
        environment: "unichain-mainnet",
        tokenIn,
        tokenOut,
        amountOut: desiredUsdt0Out,
        slippageBps,
        sender: senderAddress,
        recipient: senderAddress,
      });
      swapQuote = {
        protocol: liveQuote.protocol,
        router: liveQuote.router,
        pool: liveQuote.pool,
        feeTier: liveQuote.feeTier ?? DEFAULT_UNISWAP_STABLE_FEE,
        tokenIn: liveQuote.tokenIn,
        tokenOut: liveQuote.tokenOut,
        amountIn: liveQuote.amountIn,
        maxAmountIn: liveQuote.maxAmountIn,
        expectedOut: liveQuote.expectedOut,
        minOut: liveQuote.minOut,
        deadline: liveQuote.deadline,
        quotedAt: liveQuote.quotedAt,
        expiresAt: liveQuote.expiresAt,
      };
    }

    const maxIn = BigInt(parseExactBaseUnits(swapQuote.maxAmountIn, "maxAmountIn"));
    const expOut = BigInt(parseExactBaseUnits(swapQuote.expectedOut, "expectedOut"));
    const minOut = BigInt(parseExactBaseUnits(swapQuote.minOut, "minOut"));
    if (maxIn <= ZERO || expOut <= ZERO || minOut <= ZERO) {
      throw new StoreError("conflict", "Uniswap quote returned zero output or max input.");
    }
    if (swapQuote.expiresAt && Date.parse(swapQuote.expiresAt) <= Date.now()) {
      const reason = "Source Uniswap quote expired before swap preparation.";
      await transaction(db, userId, async (tx) => {
        await requireRole(tx, userId, workspaceId, WRITERS);
        await blockOperationInTx(tx, workspaceId, operation, objective.id, reason, { sourceQuoteExpired: true });
      });
      return {
        operationId: operation.id,
        transferId: transfer?.id ?? null,
        status: "blocked",
        unsupported: false,
        unsignedTransactions: [],
        detail: reason,
      };
    }

    const deadlineSec = BigInt(swapQuote.deadline ?? Math.floor(Date.now() / 1000) + 300);
    const feeTier = swapQuote.feeTier ?? DEFAULT_UNISWAP_STABLE_FEE;
    const swapCalldata =
      swapQuote.calldata ??
      encodeFunctionData({
        abi: UNICHAIN_SWAP_ROUTER02_ABI,
        functionName: "multicall",
        args: [
          deadlineSec,
          [
            encodeFunctionData({
              abi: UNICHAIN_SWAP_ROUTER02_ABI,
              functionName: "exactOutputSingle",
              args: [
                {
                  tokenIn: tokenIn,
                  tokenOut: tokenOut,
                  fee: feeTier,
                  recipient: senderAddress,
                  amountOut: expOut,
                  amountInMaximum: maxIn,
                  sqrtPriceLimitX96: ZERO,
                },
              ],
            }),
          ],
        ],
      });

    unsignedTransactions.push({
      kind: "uniswap-swap",
      network: operation.network,
      protocol: swapQuote.protocol,
      to: swapQuote.router,
      functionName: "multicall",
      data: swapCalldata,
      value: swapQuote.valueWei ?? "0",
      tokenIn,
      tokenOut,
      maxAmountIn: maxIn.toString(),
      expectedOut: expOut.toString(),
      minOut: minOut.toString(),
      description: `Swap up to ${maxIn.toString()} USDC for ${expOut.toString()} USDT0 on Unichain (${swapQuote.protocol}).`,
    });
    nextExpectedOut = expOut.toString();
    nextMinOut = minOut.toString();
    sourceSwapAmountUsdt0 = expOut.toString();
    quotePayloadToPersist = { sourceSwap: swapQuote };
    detail = `Prepared Unichain ${swapQuote.protocol} swap (${maxIn.toString()} max in -> ${expOut.toString()} USDT0).`;
  } else if (operation.kind === "cross-chain-transfer") {
    if (!destAccess.accountExists || !canReceiveUsdt0 || !canReceiveUsdc) {
      const reason =
        destAccess.detail ??
        `Destination Hedera account ${recipientAccount} failed token association check (usdt0Associated=${destAccess.usdt0Associated}, usdcAssociated=${destAccess.usdcAssociated}).`;
      await transaction(db, userId, async (tx) => {
        await requireRole(tx, userId, workspaceId, WRITERS);
        await blockOperationInTx(tx, workspaceId, operation, objective.id, reason, {
          destinationAccess: destAccess,
        });
      });
      return {
        operationId: operation.id,
        transferId: transfer?.id ?? null,
        status: "blocked",
        unsupported: false,
        unsignedTransactions: [],
        detail: reason,
      };
    }

    const amountUsdt0Str = parseExactBaseUnits(sourceSwapAmountUsdt0, "amountUsdt0");
    const amountUsdt0 = BigInt(amountUsdt0Str);
    const minAmountLD = (amountUsdt0 * (BPS - BigInt(slippageBps))) / BPS;
    if (minAmountLD <= ZERO) {
      throw new StoreError("conflict", "Bridge minAmountLD rounded to zero under slippage.");
    }

    let bridgeQuote: CrossChainBridgeQuoteResult;
    let liveCrossQuote: Awaited<ReturnType<typeof quoteCrossChainFunding>> | null = null;
    if (input.adapters?.quoteBridgeOft) {
      bridgeQuote = await input.adapters.quoteBridgeOft({
        sourceNetwork: unichainNet,
        destinationNetwork: hederaNet,
        sourceEid: USDT0_CONTRACTS.mainnet.unichain.eid,
        destinationEid: USDT0_CONTRACTS.mainnet.hedera.eid,
        oftAddress: USDT0_CONTRACTS.mainnet.unichain.oft,
        tokenAddress: uniContracts.usdt0 ?? USDT0_CONTRACTS.mainnet.unichain.token,
        sender: senderAddress,
        recipientHederaAccount: recipientAccount,
        recipientBytes32,
        amountLD: amountUsdt0Str,
        minAmountLD: minAmountLD.toString(),
        slippageBps,
      });
    } else {
      liveCrossQuote = await quoteCrossChainFunding(db, userId, workspaceId, {
        objectiveId: objective.id,
        amountUsdt0: amountUsdt0Str,
        slippageBps,
        recipientHederaAccount: recipientAccount,
        sourceWalletId: sourceWallet?.id,
      });
      if (!liveCrossQuote.supported || !liveCrossQuote.oftBridge) {
        const reason = liveCrossQuote.availabilityReason;
        await transaction(db, userId, async (tx) => {
          await requireRole(tx, userId, workspaceId, WRITERS);
          await blockOperationInTx(tx, workspaceId, operation, objective.id, reason, {
            liveQuoteUnsupported: true,
          });
        });
        return {
          operationId: operation.id,
          transferId: transfer?.id ?? null,
          status: "blocked",
          unsupported: environment !== "mainnet",
          unsignedTransactions: [],
          detail: reason,
        };
      }
      bridgeQuote = {
        peersVerified: liveCrossQuote.peersVerified,
        hederaPeerBytes32: liveCrossQuote.hederaPeerBytes32,
        nativeFeeWei: liveCrossQuote.oftBridge.nativeFeeWei,
        lzTokenFeeWei: liveCrossQuote.oftBridge.lzTokenFeeWei,
        amountLD: liveCrossQuote.oftBridge.amountLD,
        minAmountLD: liveCrossQuote.oftBridge.minAmountLD,
        approveTx: liveCrossQuote.oftBridge.approveTx as unknown as Record<string, unknown>,
        sendTx: liveCrossQuote.oftBridge.sendTx as unknown as Record<string, unknown>,
      };
    }

    if (!bridgeQuote.peersVerified) {
      const reason = "LayerZero USDT0 OFT peer verification failed for Hedera EID 30316.";
      await transaction(db, userId, async (tx) => {
        await requireRole(tx, userId, workspaceId, WRITERS);
        await blockOperationInTx(tx, workspaceId, operation, objective.id, reason, {
          peersVerified: false,
          hederaPeerBytes32: bridgeQuote.hederaPeerBytes32,
        });
      });
      return {
        operationId: operation.id,
        transferId: transfer?.id ?? null,
        status: "blocked",
        unsupported: false,
        unsignedTransactions: [],
        detail: reason,
      };
    }

    const nativeFeeWei = parseExactBaseUnits(bridgeQuote.nativeFeeWei, "nativeFeeWei", true);
    const lzTokenFeeWei = parseExactBaseUnits(bridgeQuote.lzTokenFeeWei, "lzTokenFeeWei", true);

    if (input.adapters?.prepareBoundedAllowance) {
      const prep = await input.adapters.prepareBoundedAllowance({
        network: operation.network,
        tokenAddress: uniContracts.usdt0 ?? USDT0_CONTRACTS.mainnet.unichain.token,
        spender: USDT0_CONTRACTS.mainnet.unichain.oft,
        owner: senderAddress,
        amount: amountUsdt0Str,
        approvalMode: "erc20",
      });
      if (prep.approvalRequired !== false) {
        const safeAmt = assertStrictlyBoundedAllowance(prep.amount, prep.data, "OFT allowance");
        unsignedTransactions.push({
          kind: "allowance-approval",
          network: operation.network,
          to: prep.to,
          data: prep.data,
          value: prep.value ?? "0",
          spender: prep.spender,
          amount: safeAmt,
          bounded: true,
        });
      }
    } else if (bridgeQuote.approveTx) {
      const approveData = bridgeQuote.approveTx.calldata as `0x${string}` | undefined;
      assertStrictlyBoundedAllowance(amountUsdt0Str, approveData, "OFT allowance");
      unsignedTransactions.push({
        kind: "allowance-approval",
        ...bridgeQuote.approveTx,
        bounded: true,
      });
    } else {
      unsignedTransactions.push(
        buildUnsignedBoundedApproveTx({
          network: operation.network,
          tokenAddress: (uniContracts.usdt0 ?? USDT0_CONTRACTS.mainnet.unichain.token) as `0x${string}`,
          spender: USDT0_CONTRACTS.mainnet.unichain.oft,
          amount: amountUsdt0,
          description: `Bounded approval of ${amountUsdt0Str} USDT0 for LayerZero OFT.`,
        })
      );
    }

    const sendCalldata =
      (bridgeQuote.sendTx?.calldata as `0x${string}` | undefined) ??
      (bridgeQuote.sendTx?.data as `0x${string}` | undefined) ??
      encodeFunctionData({
        abi: USDT0_OFT_ABI,
        functionName: "send",
        args: [
          {
            dstEid: USDT0_CONTRACTS.mainnet.hedera.eid,
            to: recipientBytes32,
            amountLD: amountUsdt0,
            minAmountLD: BigInt(bridgeQuote.minAmountLD),
            extraOptions: "0x" as `0x${string}`,
            composeMsg: "0x" as `0x${string}`,
            oftCmd: "0x" as `0x${string}`,
          },
          { nativeFee: BigInt(nativeFeeWei), lzTokenFee: BigInt(lzTokenFeeWei) },
          senderAddress,
        ],
      });

    unsignedTransactions.push({
      kind: "cross-chain-transfer",
      network: operation.network,
      protocol: "usdt0-oft-v2",
      to: (bridgeQuote.sendTx?.to as string | undefined) ?? USDT0_CONTRACTS.mainnet.unichain.oft,
      functionName: "send",
      data: sendCalldata,
      value: nativeFeeWei,
      nativeFeeWei,
      lzTokenFeeWei,
      sourceEid: USDT0_CONTRACTS.mainnet.unichain.eid,
      destinationEid: USDT0_CONTRACTS.mainnet.hedera.eid,
      amountLD: amountUsdt0Str,
      minAmountLD: bridgeQuote.minAmountLD,
      recipientHederaAccount: recipientAccount,
      description: `Bridge ${amountUsdt0Str} USDT0 via LayerZero OFT v2 to Hedera EID 30316 (${recipientAccount}).`,
    });

    nextExpectedOut = bridgeQuote.amountLD;
    nextMinOut = bridgeQuote.minAmountLD;
    quotePayloadToPersist = {
      oftBridge: {
        oftAddress: USDT0_CONTRACTS.mainnet.unichain.oft,
        tokenAddress: uniContracts.usdt0 ?? USDT0_CONTRACTS.mainnet.unichain.token,
        sourceEid: USDT0_CONTRACTS.mainnet.unichain.eid,
        destinationEid: USDT0_CONTRACTS.mainnet.hedera.eid,
        amountLD: amountUsdt0Str,
        minAmountLD: bridgeQuote.minAmountLD,
        nativeFeeWei,
        lzTokenFeeWei,
      },
      destinationCompatibility: destAccess,
      ...(liveCrossQuote?.destinationSwap ? { destinationSwap: liveCrossQuote.destinationSwap } : {}),
    };
    detail = `Prepared LayerZero USDT0 OFT send (${amountUsdt0Str} USDT0, nativeFee=${nativeFeeWei} wei) to ${recipientAccount}.`;
  } else if (operation.kind === "destination-verify") {
    if (!transfer) {
      const reason = "Cannot verify destination arrival: no linked cross-chain transfer record exists.";
      await transaction(db, userId, async (tx) => {
        await requireRole(tx, userId, workspaceId, WRITERS);
        await blockOperationInTx(tx, workspaceId, operation, objective.id, reason, { missingTransfer: true });
      });
      return {
        operationId: operation.id,
        transferId: null,
        status: "blocked",
        unsupported: false,
        unsignedTransactions: [],
        detail: reason,
      };
    }

    const expectedUsdt0 = resolveTransferExpectedUsdt0(operation, planOperations, transfer);
    if (input.adapters?.verifyBridgeDelivery) {
      const delivery = await input.adapters.verifyBridgeDelivery({
        planId: plan.id,
        operationId: operation.id,
        transferId: transfer.id,
        bridgeGuid: transfer.lzGuid,
        sourceTxHash: transfer.sourceTxHash,
        recipientHederaAccount: recipientAccount,
        expectedAmountUsdt0: expectedUsdt0,
      });

      if (delivery.bridgeGuid) nextBridgeGuid = delivery.bridgeGuid;

      if (delivery.uncertain) {
        nextStatus = "reconciliation_required";
        nextReconciliationStatus = "reconciliation_required";
        nextTransferStatus = "reconciliation_required";
        recoveryPatch = {
          uncertain: true,
          unknownOutcomeBlocked: true,
          recoveryNeeded: true,
          failureReason: delivery.detail ?? "Bridge delivery outcome uncertain.",
        };
        detail = delivery.detail ?? "Bridge delivery status uncertain; reconciliation required.";
      } else if (delivery.failed) {
        nextStatus = "reconciliation_required";
        nextReconciliationStatus = "reconciliation_required";
        nextTransferStatus = "reconciliation_required";
        recoveryPatch = {
          recoveryNeeded: true,
          failureReason: delivery.detail ?? "Bridge delivery failed on destination check.",
        };
        detail = delivery.detail ?? "Bridge delivery failed; reconciliation required.";
      } else if (delivery.delayed || !delivery.delivered) {
        nextStatus = "confirming";
        nextReconciliationStatus = "broadcast";
        nextTransferStatus = transfer.status === "queued" ? "source_submitted" : "in_flight";
        detail = delivery.detail ?? "LayerZero USDT0 bridge delivery still in flight; awaiting Hedera arrival.";
      } else {
        const arrivedStr = parseExactBaseUnits(delivery.arrivedAmount ?? expectedUsdt0, "arrivedAmount");
        const isPartial = delivery.partial === true || BigInt(arrivedStr) < BigInt(expectedUsdt0);
        arrivedAmountForTransfer = arrivedStr;
        if (isPartial) {
          nextStatus = "reconciliation_required";
          nextReconciliationStatus = "reconciliation_required";
          nextTransferStatus = "reconciliation_required";
          recoveryPatch = {
            recoveryNeeded: true,
            partialSettlement: true,
            arrivedAmount: arrivedStr,
            expectedAmount: expectedUsdt0,
            shortfallAmount: exactSubFloorZero(expectedUsdt0, arrivedStr),
          };
          detail =
            delivery.detail ??
            `Partial Hedera USDT0 arrival verified (${arrivedStr} of ${expectedUsdt0}); partial_settlement recovery required.`;
        } else {
          nextStatus = "confirmed";
          nextReconciliationStatus = "confirmed_final";
          nextTransferStatus = "destination_confirmed";
          recoveryPatch = {
            lifecycleStage: "destination_arrived",
            arrivedNetwork: hederaNet,
            arrivedTokenId: hederaUsdt0Id,
            arrivedAmount: arrivedStr,
          };
          detail =
            delivery.detail ??
            `Verified Hedera USDT0 arrival (${arrivedStr} base units) and token associations for ${recipientAccount}.`;
        }
      }
    } else if (transfer.status === "destination_confirmed" || transfer.status === "settled") {
      nextStatus = "confirmed";
      nextReconciliationStatus = "confirmed_final";
      detail = `Destination Hedera USDT0 receipt already verified (${transfer.status}).`;
    } else {
      nextStatus = "confirming";
      nextReconciliationStatus = "broadcast";
      detail = `Awaiting LayerZero USDT0 bridge arrival on Hedera (${recipientAccount}).`;
    }
  } else if (operation.kind === "saucerswap-v2-swap") {
    // All 4 destination conversion invariants must pass:
    // (1) USDT0 arrived, (2) USDT0 + USDC associations, (3) fresh SaucerSwap V2 requote, (4) sufficient HBAR gas.
    if (!destAccess.accountExists || !canReceiveUsdt0 || !canReceiveUsdc) {
      const reason =
        destAccess.detail ??
        `Destination SaucerSwap V2 blocked: recipient ${recipientAccount} lacks USDT0/USDC token association.`;
      await transaction(db, userId, async (tx) => {
        await requireRole(tx, userId, workspaceId, WRITERS);
        await blockOperationInTx(tx, workspaceId, operation, objective.id, reason, {
          destinationAccess: destAccess,
        });
      });
      return {
        operationId: operation.id,
        transferId: transfer?.id ?? null,
        status: "blocked",
        unsupported: false,
        unsignedTransactions: [],
        detail: reason,
      };
    }

    const expectedUsdt0 = resolveTransferExpectedUsdt0(operation, planOperations, transfer);
    const arrivedAmtStr =
      typeof transferRecovery.arrivedAmount === "string" && /^\d+$/.test(transferRecovery.arrivedAmount)
        ? transferRecovery.arrivedAmount
        : expectedUsdt0;
    const arrivedAmt = BigInt(arrivedAmtStr);

    if (destAccess.usdt0Balance !== undefined) {
      const observedBal = BigInt(parseExactBaseUnits(destAccess.usdt0Balance, "usdt0Balance", true));
      if (observedBal <= ZERO || observedBal < arrivedAmt) {
        const reason = `Premature destination swap blocked: Hedera USDT0 balance (${observedBal.toString()}) is below required ${arrivedAmt.toString()}.`;
        await transaction(db, userId, async (tx) => {
          await requireRole(tx, userId, workspaceId, WRITERS);
          await blockOperationInTx(tx, workspaceId, operation, objective.id, reason, {
            observedUsdt0Balance: observedBal.toString(),
          });
        });
        return {
          operationId: operation.id,
          transferId: transfer?.id ?? null,
          status: "blocked",
          unsupported: false,
          unsignedTransactions: [],
          detail: reason,
        };
      }
    }

    let rawSaucerQuote: CrossChainDestinationQuoteResult;
    if (input.adapters?.quoteDestinationSaucerV2) {
      rawSaucerQuote = await input.adapters.quoteDestinationSaucerV2({
        network: hederaNet,
        tokenInId: hederaUsdt0Id,
        tokenOutId: hederaUsdcId,
        amountIn: arrivedAmtStr,
        slippageBps,
        recipientHederaAccount: recipientAccount,
      });
    } else {
      const liveQuote = await quoteCrossChainFunding(db, userId, workspaceId, {
        objectiveId: objective.id,
        amountUsdt0: arrivedAmtStr,
        slippageBps,
        recipientHederaAccount: recipientAccount,
        sourceWalletId: sourceWallet?.id,
      });
      if (!liveQuote.supported || !liveQuote.destinationSwap) {
        rawSaucerQuote = {
          available: false,
          detail: liveQuote.availabilityReason,
        };
      } else {
        rawSaucerQuote = {
          available: true,
          protocol: "saucerswap-v2",
          router: liveQuote.destinationSwap.router,
          quoter: liveQuote.destinationSwap.quoter,
          pool: liveQuote.destinationSwap.pool,
          feeTier: liveQuote.destinationSwap.feeTier,
          amountIn: liveQuote.destinationSwap.amountIn,
          expectedOut: liveQuote.destinationSwap.expectedOut,
          minOut: liveQuote.destinationSwap.minOut,
          quotedAt: liveQuote.quotedAt,
          expiresAt: liveQuote.expiresAt,
          swapTx: liveQuote.destinationSwap.swapTx as unknown as Record<string, unknown> | null,
        };
      }
    }

    const saucerQuote = normalizeSaucerQuote(rawSaucerQuote);
    if (!saucerQuote.available || saucerQuote.expired || BigInt(saucerQuote.expectedOut) <= ZERO) {
      const reason = saucerQuote.expired
        ? "Destination SaucerSwap V2 quote expired; fresh requote is required before execution."
        : saucerQuote.detail ?? "Destination SaucerSwap V2 liquidity or fresh quote is unavailable.";
      await transaction(db, userId, async (tx) => {
        await requireRole(tx, userId, workspaceId, WRITERS);
        await blockOperationInTx(tx, workspaceId, operation, objective.id, reason, {
          quoteExpired: saucerQuote.expired,
          quoteAvailable: saucerQuote.available,
        });
      });
      return {
        operationId: operation.id,
        transferId: transfer?.id ?? null,
        status: "blocked",
        unsupported: false,
        unsignedTransactions: [],
        detail: reason,
      };
    }

    const minGasNeeded = BigInt(
      toBaseUnitsString(
        destAccess.requiredGasTinybars ?? saucerQuote.estimatedGasTinybars,
        DEFAULT_HEDERA_MIN_GAS_TINYBARS.toString()
      )
    );
    if (destAccess.hbarBalanceTinybars !== undefined) {
      const hbarBal = BigInt(parseExactBaseUnits(destAccess.hbarBalanceTinybars, "hbarBalanceTinybars", true));
      if (hbarBal < minGasNeeded) {
        const reason = `Insufficient Hedera HBAR gas for SaucerSwap V2 swap (available=${hbarBal.toString()} tinybars, required=${minGasNeeded.toString()} tinybars).`;
        await transaction(db, userId, async (tx) => {
          await requireRole(tx, userId, workspaceId, WRITERS);
          await blockOperationInTx(tx, workspaceId, operation, objective.id, reason, {
            insufficientGas: true,
            hbarBalanceTinybars: hbarBal.toString(),
            requiredGasTinybars: minGasNeeded.toString(),
          });
        });
        return {
          operationId: operation.id,
          transferId: transfer?.id ?? null,
          status: "blocked",
          unsupported: false,
          unsignedTransactions: [],
          detail: reason,
        };
      }
    }

    const minOutUsdc =
      BigInt(saucerQuote.minOut) > ZERO
        ? BigInt(saucerQuote.minOut)
        : (BigInt(saucerQuote.expectedOut) * (BPS - BigInt(slippageBps))) / BPS;
    if (minOutUsdc <= ZERO) {
      throw new StoreError("conflict", "SaucerSwap V2 minimum USDC output rounded to zero.");
    }

    if (input.adapters?.prepareBoundedAllowance) {
      const prep = await input.adapters.prepareBoundedAllowance({
        network: hederaNet,
        tokenAddress: USDT0_CONTRACTS.mainnet.hedera.tokenEvm,
        spender: SAUCERSWAP_V2_MAINNET.swapRouter,
        owner: recipientAccount,
        amount: arrivedAmtStr,
        approvalMode: "erc20",
      });
      if (prep.approvalRequired !== false) {
        const safeAmt = assertStrictlyBoundedAllowance(prep.amount, prep.data, "SaucerSwap allowance");
        unsignedTransactions.push({
          kind: "allowance-approval",
          network: hederaNet,
          to: prep.to,
          data: prep.data,
          value: prep.value ?? "0",
          spender: prep.spender,
          amount: safeAmt,
          bounded: true,
        });
      }
    }

    const saucerPath = encodePacked(
      ["address", "uint24", "address"],
      [
        USDT0_CONTRACTS.mainnet.hedera.tokenEvm.toLowerCase() as `0x${string}`,
        saucerQuote.feeTier,
        evmAddress(hederaUsdcId).toLowerCase() as `0x${string}`,
      ]
    );
    const saucerSwapData =
      (saucerQuote.swapTx?.calldata as `0x${string}` | undefined) ??
      (saucerQuote.swapTx?.data as `0x${string}` | undefined) ??
      encodeFunctionData({
        abi: SAUCERSWAP_V2_ROUTER_ABI,
        functionName: "exactInput",
        args: [
          {
            path: saucerPath,
            recipient: recipientEvm,
            deadline: BigInt(Math.floor(Date.now() / 1000) + 600),
            amountIn: arrivedAmt,
            amountOutMinimum: minOutUsdc,
          },
        ],
      });

    unsignedTransactions.push({
      kind: "saucerswap-v2-swap",
      network: hederaNet,
      protocol: "saucerswap-v2",
      to: (saucerQuote.swapTx?.to as string | undefined) ?? evmAddress(SAUCERSWAP_V2_MAINNET.swapRouter),
      routerId: SAUCERSWAP_V2_MAINNET.swapRouter,
      functionName: "exactInput",
      data: saucerSwapData,
      value: "0",
      tokenInId: hederaUsdt0Id,
      tokenOutId: hederaUsdcId,
      amountIn: arrivedAmtStr,
      expectedOut: saucerQuote.expectedOut,
      minOut: minOutUsdc.toString(),
      description: `Swap ${arrivedAmtStr} Hedera USDT0 to at least ${minOutUsdc.toString()} Hedera USDC via SaucerSwap V2.`,
    });

    nextExpectedOut = saucerQuote.expectedOut;
    nextMinOut = minOutUsdc.toString();
    quotePayloadToPersist = { destinationSwap: saucerQuote };
    detail = `Prepared SaucerSwap V2 destination swap (${arrivedAmtStr} USDT0 -> ${saucerQuote.expectedOut} expected USDC, minOut=${minOutUsdc.toString()}) after arrival, association, fresh requote, and gas checks.`;
  } else {
    detail = `Prepared cross-chain operation '${operation.kind}'.`;
  }

  // Phase 3: Short DB write transaction to persist transfer linkage, capital reservation, and operation state.
  const persisted = await transaction(db, userId, async (tx) => {
    const locked = await loadPlanContextInTx(
      tx,
      userId,
      workspaceId,
      input.planId,
      input.operationId,
      input.objectiveId,
      input.sourceWalletId,
      transfer?.id,
      true
    );

    let effectiveTransferId = locked.transfer?.id ?? null;
    let effectiveAllocationId = locked.operation.allocationId ?? locked.transfer?.allocationId ?? null;

    if (
      !effectiveTransferId &&
      ["allowance-approval", "uniswap-swap", "cross-chain-transfer"].includes(locked.operation.kind)
    ) {
      const amountInUsdt0 = parseExactBaseUnits(sourceSwapAmountUsdt0, "amountUsdt0");
      const minOutUsdt0 =
        (BigInt(amountInUsdt0) * (BPS - BigInt(slippageBps))) / BPS > ZERO
          ? ((BigInt(amountInUsdt0) * (BPS - BigInt(slippageBps))) / BPS).toString()
          : "1";
      const nativeFee =
        typeof asRecord(quotePayloadToPersist?.oftBridge).nativeFeeWei === "string"
          ? (asRecord(quotePayloadToPersist?.oftBridge).nativeFeeWei as string)
          : "0";

      // Reserve source capital atomically when an active source wallet with fresh snapshot exists.
      if (!effectiveAllocationId && locked.sourceWallet) {
        const candidateAsset =
          locked.sourceWallet.network === "unichain-mainnet"
            ? uniContracts.usdc
            : UNICHAIN_PROTOCOL_CONTRACTS["unichain-sepolia"].usdc;
        const hasFreshSnap = (
          await tx.query<{ ok: boolean }>(
            `select exists(
               select 1 from asset_snapshots
               where wallet_id = $1 and asset_id = $2 and observed_at > now() - interval '5 minutes'
                 and amount >= $3::numeric
             ) as ok`,
            [locked.sourceWallet.id, candidateAsset, locked.operation.inputAmount]
          )
        ).rows[0]?.ok;

        if (hasFreshSnap) {
          const alloc = await reserveInTx(tx, workspaceId, {
            walletId: locked.sourceWallet.id,
            assetId: candidateAsset,
            amount: locked.operation.inputAmount,
            objectiveId: locked.objective.id,
          });
          effectiveAllocationId = alloc.id;
        }
      }

      const initialQuotePayload = {
        planId: locked.plan.id,
        objectiveId: locked.objective.id,
        controlledSimulation: controlledSim,
        ...(quotePayloadToPersist ?? {}),
      };
      const initialRecoveryCtx = {
        lifecycleStage: "queued",
        recoveryNeeded: false,
        controlledSimulation: controlledSim,
        sourceWalletId: locked.sourceWallet?.id ?? null,
        sourceAllocationId: effectiveAllocationId,
        processedEventKeys: [],
      };

      const { rows: trRows } = await tx.query<Row>(
        `insert into cross_chain_transfers (
           workspace_id, objective_id, execution_id, operation_id, allocation_id, protocol,
           source_network, destination_network, source_eid, destination_eid,
           source_token, destination_token, sender_address, recipient_address,
           amount_in, min_amount_out, native_fee_wei, status, quote_payload, recovery_context
         ) values (
           $1, $2, $3, $4, $5, 'usdt0-oft-v2',
           $6, $7, $8, $9,
           $10, $11, $12, $13,
           $14, $15, $16, 'queued', $17::jsonb, $18::jsonb
         ) returning *`,
        [
          workspaceId,
          locked.objective.id,
          locked.operation.executionId ?? null,
          locked.operation.id,
          effectiveAllocationId,
          unichainNet,
          hederaNet,
          USDT0_CONTRACTS.mainnet.unichain.eid,
          USDT0_CONTRACTS.mainnet.hedera.eid,
          locked.operation.inputAssetId,
          hederaUsdcId,
          senderAddress,
          recipientAccount,
          amountInUsdt0,
          minOutUsdt0,
          nativeFee,
          JSON.stringify(initialQuotePayload),
          JSON.stringify(initialRecoveryCtx),
        ]
      );
      effectiveTransferId = String(trRows[0].id);

      // Link transfer ID across cross-chain operations in this plan so every leg references the same transfer.
      await tx.query(
        `update execution_plan_operations
         set cross_chain_transfer_id = $3, updated_at = now()
         where workspace_id = $1 and plan_id = $2 and cross_chain_transfer_id is null
           and kind in ('allowance-approval', 'uniswap-swap', 'cross-chain-transfer', 'destination-verify', 'saucerswap-v2-swap')`,
        [workspaceId, locked.plan.id, effectiveTransferId]
      );
    } else if (locked.transfer) {
      const existingQp = asRecord(locked.transfer.quotePayload);
      const existingRc = asRecord(locked.transfer.recoveryContext);
      const mergedQp = quotePayloadToPersist ? { ...existingQp, ...quotePayloadToPersist } : existingQp;
      const mergedRc = { ...existingRc, ...recoveryPatch };
      const targetTrStatus = nextTransferStatus ?? locked.transfer.status;

      await tx.query(
        `update cross_chain_transfers
         set status = $3,
             lz_guid = coalesce($4, lz_guid),
             quote_payload = $5::jsonb,
             recovery_context = $6::jsonb,
             destination_confirmed_at = case when $3 = 'destination_confirmed' and destination_confirmed_at is null then now() else destination_confirmed_at end,
             updated_at = now()
         where workspace_id = $1 and id = $2`,
        [
          workspaceId,
          locked.transfer.id,
          targetTrStatus,
          nextBridgeGuid,
          JSON.stringify(mergedQp),
          JSON.stringify(mergedRc),
        ]
      );
      effectiveTransferId = locked.transfer.id;
    }

    const mergedOpEvidence = {
      ...asRecord(locked.operation.reconciliationEvidence),
      ...(quotePayloadToPersist ?? {}),
      destinationAccess: destAccess,
      controlledSimulation: controlledSim,
      preparedAt: new Date().toISOString(),
      unsignedCount: unsignedTransactions.length,
    };

    await tx.query(
      `update execution_plan_operations
       set status = $3,
           reconciliation_status = $4,
           cross_chain_transfer_id = coalesce($5, cross_chain_transfer_id),
           allocation_id = coalesce($6, allocation_id),
           expected_output_amount = coalesce($7, expected_output_amount),
           min_output_amount = coalesce($8, min_output_amount),
           actual_output_amount = coalesce($9, actual_output_amount),
           reconciliation_evidence = $10::jsonb,
           confirmed_at = case when $3 = 'confirmed' and confirmed_at is null then now() else confirmed_at end,
           updated_at = now()
       where workspace_id = $1 and id = $2`,
      [
        workspaceId,
        locked.operation.id,
        nextStatus,
        nextReconciliationStatus,
        effectiveTransferId,
        effectiveAllocationId,
        nextExpectedOut,
        nextMinOut,
        arrivedAmountForTransfer,
        JSON.stringify(mergedOpEvidence),
      ]
    );

    if (locked.operation.kind === "destination-verify" && nextStatus === "confirmed") {
      await tx.query(
        `update execution_plan_operations
         set status = 'confirmed',
             reconciliation_status = 'confirmed_final',
             confirmed_at = coalesce(confirmed_at, now()),
             updated_at = now()
         where workspace_id = $1 and plan_id = $2 and kind = 'cross-chain-transfer'
           and status in ('submitted', 'confirming')`,
        [workspaceId, locked.plan.id]
      );
    }

    await appendAuditInTx(tx, workspaceId, {
      recordType: locked.operation.kind === "destination-verify" ? "independent_verification" : "execution_result",
      objectiveId: locked.objective.id,
      payload: {
        planId: locked.plan.id,
        operationId: locked.operation.id,
        kind: locked.operation.kind,
        transferId: effectiveTransferId,
        status: nextStatus,
        controlledSimulation: controlledSim,
        unsignedTransactionCount: unsignedTransactions.length,
        detail,
      },
    });

    await tx.query(
      `insert into agent_events (workspace_id, objective_id, stage, event_type, entity_type, entity_id, detail)
       values ($1, $2, 'execute', $3, 'operation', $4, $5::jsonb)`,
      [
        workspaceId,
        locked.objective.id,
        `cross_chain_step_${nextStatus}`,
        locked.operation.id,
        JSON.stringify({
          planId: locked.plan.id,
          kind: locked.operation.kind,
          transferId: effectiveTransferId,
          status: nextStatus,
        }),
      ]
    );

    return { transferId: effectiveTransferId };
  });

  return {
    operationId: operation.id,
    transferId: persisted.transferId,
    status: nextStatus,
    unsupported: false,
    unsignedTransactions,
    detail,
  };
}

/**
 * Deterministic event processor for cross-chain bridge & destination conversion lifecycle:
 * - Idempotent against duplicate status notifications (never duplicates observations or recovery revisions)
 * - Keeps source capital encumbered during `bridge_delayed` (`submitted`/`confirming`, `retryPermitted: false`)
 * - Blocks automatic bridge resubmit after `unknown_outcome` (`reconciliation_required`, `retryPermitted: false`)
 * - Emits `partial_settlement`, `quote_expiration`, `insufficient_gas`, `failed_tx`, `unknown_tx_outcome`, `bridge_delay` triggers.
 */
export async function handleCrossChainTransferEvent(
  db: Database,
  userId: string,
  workspaceId: string,
  input: {
    planId: string;
    operationId: string;
    transferId: string;
    event: CrossChainTransferEventName;
    txReference?: string;
    bridgeGuid?: string;
    arrivedAmount?: BaseUnits;
    expectedOutUsdc?: BaseUnits;
    reason?: string;
    adapters?: CrossChainExecAdapters;
    nowIso?: string;
  }
): Promise<HandleEventResult> {
  if (input.txReference !== undefined && input.txReference.trim().length === 0) {
    throw new StoreError("invalid", "txReference cannot be blank.");
  }
  if (input.bridgeGuid !== undefined && !TX_HASH_RE.test(input.bridgeGuid.trim())) {
    throw new StoreError("invalid", "bridgeGuid must be a 32-byte 0x hex LayerZero GUID.");
  }
  if (input.arrivedAmount !== undefined) {
    parseExactBaseUnits(input.arrivedAmount, "arrivedAmount", true);
  }
  if (input.expectedOutUsdc !== undefined) {
    parseExactBaseUnits(input.expectedOutUsdc, "expectedOutUsdc");
  }

  const validTransferId = requireUuid(input.transferId, "transfer");
  const nowIso = input.nowIso ?? new Date().toISOString();

  // Compute canonical fingerprint excluding nowIso so replayed notifications are idempotent.
  const eventFingerprint = createHash("sha256")
    .update(
      canonicalJson({
        planId: input.planId,
        operationId: input.operationId,
        transferId: validTransferId,
        event: input.event,
        txReference: input.txReference?.trim().toLowerCase() ?? null,
        bridgeGuid: input.bridgeGuid?.trim().toLowerCase() ?? null,
        arrivedAmount: input.arrivedAmount ?? null,
        expectedOutUsdc: input.expectedOutUsdc ?? null,
        reason: input.reason ?? null,
      })
    )
    .digest("hex");

  // Short read check first; execute external adapters (if any) outside DB transaction.
  const pre = await transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, WRITERS);
    const validPlanId = requireUuid(input.planId, "plan");
    const planRow = (
      await tx.query<Row>("select objective_id from execution_plans where workspace_id = $1 and id = $2", [
        workspaceId,
        validPlanId,
      ])
    ).rows[0];
    if (!planRow) throw new StoreError("not_found", "Execution plan not found in this workspace.");
    return loadPlanContextInTx(
      tx,
      userId,
      workspaceId,
      validPlanId,
      input.operationId,
      String(planRow.objective_id),
      undefined,
      validTransferId
    );
  });

  if (!pre.transfer) {
    throw new StoreError("not_found", "Cross-chain transfer not found in this workspace.");
  }

  const preRc = asRecord(pre.transfer.recoveryContext);
  const processedList = Array.isArray(preRc.processedEventKeys)
    ? (preRc.processedEventKeys as Array<Record<string, unknown>>)
    : [];
  const priorReplay = processedList.find((entry) => entry.key === eventFingerprint);
  if (priorReplay && typeof priorReplay.result === "object" && priorReplay.result) {
    const prevRes = priorReplay.result as HandleEventResult;
    return {
      ...prevRes,
      detail: `Idempotent replay ignored (no duplicate observations): ${prevRes.detail}`,
    };
  }

  // Optional external adapter inspection outside transaction.
  let adapterSourceVerify: CrossChainSubmitOrVerifySourceResult | null = null;
  if (
    (input.event === "source_submitted" || input.event === "source_confirmed") &&
    input.adapters?.submitOrVerifySource &&
    pre.transfer.status !== "reconciliation_required" &&
    preRc.unknownOutcomeBlocked !== true
  ) {
    adapterSourceVerify = await input.adapters.submitOrVerifySource({
      planId: pre.plan.id,
      operationId: pre.operation.id,
      transferId: pre.transfer.id,
      mode: "wallet",
      txReference: input.txReference,
    });
  }

  let adapterDelivery: CrossChainVerifyBridgeDeliveryResult | null = null;
  if (input.event === "destination_arrived" && input.adapters?.verifyBridgeDelivery) {
    adapterDelivery = await input.adapters.verifyBridgeDelivery({
      planId: pre.plan.id,
      operationId: pre.operation.id,
      transferId: pre.transfer.id,
      bridgeGuid: input.bridgeGuid ?? pre.transfer.lzGuid,
      sourceTxHash: input.txReference ?? pre.transfer.sourceTxHash,
      recipientHederaAccount: pre.transfer.recipientAddress,
      expectedAmountUsdt0: resolveTransferExpectedUsdt0(pre.operation, pre.planOperations, pre.transfer),
    });
  }

  let adapterDestExec: CrossChainExecuteDestinationSwapResult | null = null;
  if (
    input.event === "destination_settled" &&
    input.adapters?.executeDestinationSwap &&
    ["destination_confirmed", "reconciliation_required"].includes(pre.transfer.status)
  ) {
    const arrivedAmt =
      input.arrivedAmount ??
      (typeof preRc.arrivedAmount === "string"
        ? preRc.arrivedAmount
        : resolveTransferExpectedUsdt0(pre.operation, pre.planOperations, pre.transfer));
    adapterDestExec = await input.adapters.executeDestinationSwap({
      planId: pre.plan.id,
      operationId: pre.operation.id,
      transferId: pre.transfer.id,
      mode: "wallet",
      recipientHederaAccount: pre.transfer.recipientAddress,
      amountInUsdt0: arrivedAmt,
      minOutUsdc: toBaseUnitsString(pre.operation.minOutputAmount, "1"),
      expectedOutUsdc: input.expectedOutUsdc ?? toBaseUnitsString(pre.operation.expectedOutputAmount, arrivedAmt),
      quote: {
        available: true,
        expectedOut: input.expectedOutUsdc ?? toBaseUnitsString(pre.operation.expectedOutputAmount, arrivedAmt),
        minOut: toBaseUnitsString(pre.operation.minOutputAmount, "1"),
      },
    });
  }

  // Authoritative state transition inside single atomic transaction.
  return transaction(db, userId, async (tx) => {
    const locked = await loadPlanContextInTx(
      tx,
      userId,
      workspaceId,
      input.planId,
      input.operationId,
      pre.objective.id,
      undefined,
      validTransferId,
      true
    );
    const transfer = locked.transfer;
    if (!transfer) {
      throw new StoreError("not_found", "Cross-chain transfer not found in this workspace.");
    }

    const op = locked.operation;
    const rc = asRecord(transfer.recoveryContext);
    const processed = Array.isArray(rc.processedEventKeys)
      ? (rc.processedEventKeys as Array<Record<string, unknown>>)
      : [];
    const existingReplay = processed.find((entry) => entry.key === eventFingerprint);
    if (existingReplay && typeof existingReplay.result === "object" && existingReplay.result) {
      const prevRes = existingReplay.result as HandleEventResult;
      return {
        ...prevRes,
        detail: `Idempotent replay ignored (no duplicate observations): ${prevRes.detail}`,
      };
    }

    // Never regress terminal settled state on stale late notifications.
    if (transfer.status === "settled") {
      const settledResult: HandleEventResult = {
        status: op.status === "confirmed" ? "confirmed" : op.status,
        transferStatus: "settled",
        requiresReconciliation: false,
        recoveryTrigger: null,
        retryPermitted: false,
        detail:
          input.event === "destination_settled"
            ? "Idempotent replay: transfer is already settled."
            : `Ignored stale event '${input.event}' because transfer is already settled.`,
      };
      return settledResult;
    }

    const expectedUsdt0 = resolveTransferExpectedUsdt0(op, locked.planOperations, transfer);
    const txRef = input.txReference?.trim() ?? null;
    const guid = input.bridgeGuid?.trim().toLowerCase() ?? transfer.lzGuid;
    const hederaNet = normalizeHederaNetwork(locked.environment);
    const hederaUsdcId =
      HEDERA_NETWORKS[hederaNet === "hedera-mainnet" ? "mainnet" : "testnet"].usdcAsset.identifier;
    const executionId = op.executionId ?? transfer.executionId ?? null;

    let nextOpStatus: PlanOperationStatus = op.status;
    let nextRecStatus: ReconciliationStageStatus = op.reconciliationStatus;
    let nextTransferStatus: CrossChainTransferStatus = transfer.status;
    let requiresReconciliation = false;
    let recoveryTrigger: string | null = null;
    const retryPermitted = false;
    let detail = "";
    let incrementSubmission = false;
    let nextSourceTx = transfer.sourceTxHash;
    let nextDestTx = transfer.destinationTxId;
    let nextRc: Record<string, unknown> = { ...rc };
    let auditType: "execution_result" | "recovery_decision" | "final_settlement" = "execution_result";
    let emitRevision: {
      trigger: string;
      remainingShortfall: BaseUnits;
      status: "proposed" | "verified" | "abstained" | "blocked" | "superseded";
      nextPlanStatus: ExecutionPlanRecord["status"];
      payload: Record<string, unknown>;
    } | null = null;
    let observation: {
      kind: "settlement_outcome" | "liquidity_condition";
      estimatedAmount: BaseUnits | null;
      observedAmount: BaseUnits | null;
      detail: Record<string, unknown>;
    } | null = null;

    // Unknown-outcome lock: never permit automatic bridge resubmit via source_submitted once blocked.
    if (
      input.event === "source_submitted" &&
      (transfer.status === "reconciliation_required" || rc.unknownOutcomeBlocked === true)
    ) {
      return {
        status: "reconciliation_required",
        transferStatus: "reconciliation_required",
        requiresReconciliation: true,
        recoveryTrigger: "unknown_tx_outcome",
        retryPermitted: false,
        detail:
          "Blocked: transfer has an uncertain outcome in reconciliation_required; automatic bridge resubmit is forbidden.",
      };
    }

    switch (input.event) {
      case "source_submitted": {
        if (adapterSourceVerify?.uncertain) {
          nextTransferStatus = "reconciliation_required";
          nextOpStatus = "reconciliation_required";
          nextRecStatus = "reconciliation_required";
          requiresReconciliation = true;
          recoveryTrigger = "unknown_tx_outcome";
          auditType = "recovery_decision";
          detail = adapterSourceVerify.detail ?? "Source submission outcome uncertain; automatic resubmit blocked.";
          nextRc = {
            ...rc,
            lifecycleStage: "recovery_needed",
            recoveryNeeded: true,
            uncertain: true,
            unknownOutcomeBlocked: true,
            sourceCapitalEncumbered: true,
            failureReason: detail,
          };
          emitRevision = {
            trigger: "unknown_tx_outcome",
            remainingShortfall: toBaseUnitsString(locked.plan.remainingShortfall, expectedUsdt0),
            status: "proposed",
            nextPlanStatus: "recovering",
            payload: { reason: detail, transferId: transfer.id, retryPermitted: false },
          };
          break;
        }
        if (adapterSourceVerify?.reverted) {
          nextTransferStatus = "failed";
          nextOpStatus = "failed";
          nextRecStatus = "failed";
          requiresReconciliation = false;
          recoveryTrigger = "failed_tx";
          detail = adapterSourceVerify.detail ?? "Source transaction reverted prior to bridge broadcast.";
          nextRc = { ...rc, lifecycleStage: "failed", failureReason: detail };
          break;
        }
        const resolvedTxRef = adapterSourceVerify?.txReference ?? txRef ?? transfer.sourceTxHash;
        if (!resolvedTxRef) {
          throw new StoreError("invalid", "txReference is required for source_submitted.");
        }
        nextSourceTx = resolvedTxRef.toLowerCase();
        nextTransferStatus = "source_submitted";
        nextOpStatus = "submitted";
        nextRecStatus = "broadcast";
        incrementSubmission = true;
        nextRc = {
          ...rc,
          lifecycleStage: "source_submitted",
          recoveryNeeded: false,
          sourceCapitalEncumbered: true,
        };
        detail = `Recorded source submission (${nextSourceTx}); source capital remains encumbered.`;
        break;
      }

      case "source_confirmed": {
        if (adapterSourceVerify?.uncertain) {
          nextTransferStatus = "reconciliation_required";
          nextOpStatus = "reconciliation_required";
          nextRecStatus = "reconciliation_required";
          requiresReconciliation = true;
          recoveryTrigger = "unknown_tx_outcome";
          auditType = "recovery_decision";
          detail = adapterSourceVerify.detail ?? "Source confirmation uncertain; automatic resubmit blocked.";
          nextRc = {
            ...rc,
            lifecycleStage: "recovery_needed",
            recoveryNeeded: true,
            uncertain: true,
            unknownOutcomeBlocked: true,
            sourceCapitalEncumbered: true,
            failureReason: detail,
          };
          emitRevision = {
            trigger: "unknown_tx_outcome",
            remainingShortfall: toBaseUnitsString(locked.plan.remainingShortfall, expectedUsdt0),
            status: "proposed",
            nextPlanStatus: "recovering",
            payload: { reason: detail, transferId: transfer.id, retryPermitted: false },
          };
          break;
        }
        if (adapterSourceVerify?.reverted) {
          nextTransferStatus = "failed";
          nextOpStatus = "failed";
          nextRecStatus = "failed";
          recoveryTrigger = "failed_tx";
          detail = adapterSourceVerify.detail ?? "Source Unichain transaction reverted on-chain.";
          nextRc = { ...rc, lifecycleStage: "failed", failureReason: detail };
          break;
        }
        const resolvedTxRef = adapterSourceVerify?.txReference ?? txRef;
        if (resolvedTxRef) nextSourceTx = resolvedTxRef.toLowerCase();
        nextTransferStatus = "source_confirmed";
        nextOpStatus = op.kind === "uniswap-swap" ? "confirmed" : "confirming";
        nextRecStatus = op.kind === "uniswap-swap" ? "confirmed_final" : "included";
        nextRc = {
          ...rc,
          lifecycleStage: "source_confirmed",
          recoveryNeeded: false,
          sourceCapitalEncumbered: true,
          sourceConfirmedAt: rc.sourceConfirmedAt ?? nowIso,
        };
        detail = `Source transaction confirmed on Unichain; LayerZero USDT0 transfer is in flight (${guid ?? "pending GUID"}).`;
        break;
      }

      case "bridge_delayed": {
        // Keep source capital encumbered; remain in submitted or confirming with retryPermitted: false.
        nextOpStatus = op.status === "submitted" || transfer.status === "source_submitted" ? "submitted" : "confirming";
        nextTransferStatus =
          transfer.status === "source_submitted" ? "source_submitted" : "in_flight";
        nextRecStatus = "included";
        requiresReconciliation = false;
        recoveryTrigger = "bridge_delay";
        auditType = "recovery_decision";
        const delayReason =
          input.reason ??
          "LayerZero USDT0 bridge delivery is delayed beyond nominal ETA; source capital remains encumbered and retry is blocked.";
        nextRc = {
          ...rc,
          lifecycleStage: "bridge_in_flight",
          bridgeDelayed: true,
          sourceCapitalEncumbered: true,
          failureReason: delayReason,
        };
        emitRevision = {
          trigger: "bridge_delay",
          remainingShortfall: toBaseUnitsString(locked.plan.remainingShortfall, expectedUsdt0),
          status: "proposed",
          nextPlanStatus: "recovering",
          payload: { reason: delayReason, transferId: transfer.id, bridgeGuid: guid },
        };
        observation = {
          kind: "liquidity_condition",
          estimatedAmount: null,
          observedAmount: null,
          detail: { event: "bridge_delayed", transferId: transfer.id, eventFingerprint, reason: delayReason },
        };
        detail = delayReason;
        break;
      }

      case "partial_receipt": {
        const arrivedAmt = parseExactBaseUnits(input.arrivedAmount ?? "0", "arrivedAmount");
        const shortfall = exactSubFloorZero(expectedUsdt0, arrivedAmt);
        nextTransferStatus = "reconciliation_required";
        nextOpStatus = "reconciliation_required";
        nextRecStatus = "reconciliation_required";
        requiresReconciliation = true;
        recoveryTrigger = "partial_settlement";
        auditType = "recovery_decision";
        const partialReason =
          input.reason ??
          `Partial Hedera USDT0 receipt (${arrivedAmt} of ${expectedUsdt0}); shortfall ${shortfall} triggers partial_settlement recovery.`;
        nextRc = {
          ...rc,
          lifecycleStage: "recovery_needed",
          recoveryNeeded: true,
          partialSettlement: true,
          arrivedNetwork: hederaNet,
          arrivedTokenId: USDT0_CONTRACTS.mainnet.hedera.tokenId,
          arrivedAmount: arrivedAmt,
          expectedAmount: expectedUsdt0,
          shortfallAmount: shortfall,
          failureReason: partialReason,
          suggestedAction: "swap_arrived_partial_and_reassess_shortfall",
        };
        emitRevision = {
          trigger: "partial_settlement",
          remainingShortfall: shortfall,
          status: "proposed",
          nextPlanStatus: "recovering",
          payload: {
            reason: partialReason,
            arrivedAmount: arrivedAmt,
            expectedAmount: expectedUsdt0,
            shortfall,
          },
        };
        observation = {
          kind: "liquidity_condition",
          estimatedAmount: expectedUsdt0,
          observedAmount: arrivedAmt,
          detail: { event: "partial_receipt", transferId: transfer.id, eventFingerprint, shortfall },
        };
        detail = partialReason;
        break;
      }

      case "destination_arrived": {
        if (["queued", "cancelled", "failed"].includes(transfer.status)) {
          return {
            status: "blocked",
            transferStatus: transfer.status,
            requiresReconciliation: true,
            recoveryTrigger: null,
            retryPermitted: false,
            detail: `Cannot mark destination arrived before source submission (current transfer status: '${transfer.status}').`,
          };
        }
        if (adapterDelivery?.uncertain) {
          nextTransferStatus = "reconciliation_required";
          nextOpStatus = "reconciliation_required";
          nextRecStatus = "reconciliation_required";
          requiresReconciliation = true;
          recoveryTrigger = "unknown_tx_outcome";
          auditType = "recovery_decision";
          detail = adapterDelivery.detail ?? "Bridge arrival verification uncertain; reconciliation required.";
          nextRc = {
            ...rc,
            lifecycleStage: "recovery_needed",
            recoveryNeeded: true,
            uncertain: true,
            unknownOutcomeBlocked: true,
            failureReason: detail,
          };
          break;
        }

        const arrivedAmt = parseExactBaseUnits(
          input.arrivedAmount ?? adapterDelivery?.arrivedAmount ?? expectedUsdt0,
          "arrivedAmount"
        );
        if (BigInt(arrivedAmt) < BigInt(expectedUsdt0)) {
          const shortfall = exactSubFloorZero(expectedUsdt0, arrivedAmt);
          nextTransferStatus = "reconciliation_required";
          nextOpStatus = "reconciliation_required";
          nextRecStatus = "reconciliation_required";
          requiresReconciliation = true;
          recoveryTrigger = "partial_settlement";
          auditType = "recovery_decision";
          detail = `Destination arrived with partial amount (${arrivedAmt} < ${expectedUsdt0}); triggers partial_settlement.`;
          nextRc = {
            ...rc,
            lifecycleStage: "recovery_needed",
            recoveryNeeded: true,
            partialSettlement: true,
            arrivedAmount: arrivedAmt,
            expectedAmount: expectedUsdt0,
            shortfallAmount: shortfall,
            failureReason: detail,
          };
          emitRevision = {
            trigger: "partial_settlement",
            remainingShortfall: shortfall,
            status: "proposed",
            nextPlanStatus: "recovering",
            payload: { reason: detail, arrivedAmount: arrivedAmt, expectedAmount: expectedUsdt0, shortfall },
          };
          break;
        }

        nextTransferStatus = "destination_confirmed";
        nextOpStatus = "confirmed";
        nextRecStatus = "confirmed_final";
        requiresReconciliation = false;
        recoveryTrigger = null;
        if (txRef) nextDestTx = txRef;
        nextRc = {
          ...rc,
          lifecycleStage: "destination_arrived",
          recoveryNeeded: false,
          arrivedNetwork: hederaNet,
          arrivedTokenId: USDT0_CONTRACTS.mainnet.hedera.tokenId,
          arrivedAmount: arrivedAmt,
          destinationConfirmedAt: nowIso,
        };
        detail = `Hedera USDT0 arrived (${arrivedAmt} base units) at ${transfer.recipientAddress}; ready for SaucerSwap V2 requote and conversion.`;
        break;
      }

      case "destination_quote_expired": {
        nextOpStatus = "blocked";
        nextRecStatus = "pending";
        requiresReconciliation = false;
        recoveryTrigger = "quote_expiration";
        auditType = "recovery_decision";
        const expReason =
          input.reason ?? "SaucerSwap V2 destination quote expired before execution; fresh requote required.";
        nextRc = {
          ...rc,
          quoteExpired: true,
          failureReason: expReason,
          suggestedAction: "requote_saucerswap_v2",
        };
        emitRevision = {
          trigger: "quote_expiration",
          remainingShortfall: toBaseUnitsString(locked.plan.remainingShortfall, expectedUsdt0),
          status: "proposed",
          nextPlanStatus: "recovering",
          payload: { reason: expReason, transferId: transfer.id },
        };
        observation = {
          kind: "liquidity_condition",
          estimatedAmount: null,
          observedAmount: null,
          detail: { event: "destination_quote_expired", transferId: transfer.id, eventFingerprint, reason: expReason },
        };
        detail = expReason;
        break;
      }

      case "insufficient_gas": {
        nextOpStatus = "blocked";
        nextRecStatus = "pending";
        requiresReconciliation = false;
        recoveryTrigger = "insufficient_gas";
        auditType = "recovery_decision";
        const gasReason =
          input.reason ??
          "Insufficient Hedera HBAR gas to execute destination SaucerSwap V2 conversion; HBAR top-up required.";
        nextRc = {
          ...rc,
          insufficientGas: true,
          failureReason: gasReason,
          suggestedAction: "fund_hedera_hbar_gas_and_requote",
        };
        emitRevision = {
          trigger: "insufficient_gas",
          remainingShortfall: toBaseUnitsString(locked.plan.remainingShortfall, expectedUsdt0),
          status: "proposed",
          nextPlanStatus: "recovering",
          payload: { reason: gasReason, canonicalRecoveryTrigger: "increased_fees", transferId: transfer.id },
        };
        observation = {
          kind: "liquidity_condition",
          estimatedAmount: null,
          observedAmount: null,
          detail: { event: "insufficient_gas", transferId: transfer.id, eventFingerprint, reason: gasReason },
        };
        detail = gasReason;
        break;
      }

      case "destination_failed": {
        nextTransferStatus = "reconciliation_required";
        nextOpStatus = "reconciliation_required";
        nextRecStatus = "reconciliation_required";
        requiresReconciliation = true;
        recoveryTrigger = "failed_tx";
        auditType = "recovery_decision";
        if (txRef) nextDestTx = txRef;
        const failReason =
          input.reason ??
          "Destination SaucerSwap V2 swap reverted or failed on Hedera; arrived USDT0 remains held for reconciliation.";
        nextRc = {
          ...rc,
          lifecycleStage: "recovery_needed",
          recoveryNeeded: true,
          destinationFailed: true,
          failureReason: failReason,
          suggestedAction: "reconcile_arrived_usdt0_and_requote_saucerswap_v2",
        };
        emitRevision = {
          trigger: "failed_tx",
          remainingShortfall: toBaseUnitsString(locked.plan.remainingShortfall, expectedUsdt0),
          status: "proposed",
          nextPlanStatus: "recovering",
          payload: { reason: failReason, transferId: transfer.id, txReference: nextDestTx },
        };
        detail = failReason;
        break;
      }

      case "unknown_outcome": {
        nextTransferStatus = "reconciliation_required";
        nextOpStatus = "reconciliation_required";
        nextRecStatus = "reconciliation_required";
        requiresReconciliation = true;
        recoveryTrigger = "unknown_tx_outcome";
        auditType = "recovery_decision";
        if (txRef) nextSourceTx = nextSourceTx ?? txRef.toLowerCase();
        const unkReason =
          input.reason ??
          "Cross-chain bridge submission outcome is unknown/uncertain; automatic bridge resubmit is blocked pending reconciliation.";
        nextRc = {
          ...rc,
          lifecycleStage: "recovery_needed",
          recoveryNeeded: true,
          uncertain: true,
          unknownOutcomeBlocked: true,
          sourceCapitalEncumbered: true,
          failureReason: unkReason,
          suggestedAction: "verify_on_chain_receipt_and_lz_guid_before_any_recovery",
        };
        emitRevision = {
          trigger: "unknown_tx_outcome",
          remainingShortfall: toBaseUnitsString(locked.plan.remainingShortfall, expectedUsdt0),
          status: "proposed",
          nextPlanStatus: "recovering",
          payload: { reason: unkReason, transferId: transfer.id, retryPermitted: false },
        };
        detail = unkReason;
        break;
      }

      case "destination_settled": {
        if (!["destination_confirmed", "reconciliation_required"].includes(transfer.status)) {
          return {
            status: "blocked",
            transferStatus: transfer.status,
            requiresReconciliation: true,
            recoveryTrigger: null,
            retryPermitted: false,
            detail: `Cannot mark destination settled before Hedera USDT0 receipt is verified (current transfer status: '${transfer.status}').`,
          };
        }
        if (adapterDestExec && (adapterDestExec.failed || adapterDestExec.uncertain || !adapterDestExec.settled)) {
          const isPrecheckBlock = Boolean(adapterDestExec.insufficientGas || adapterDestExec.quoteExpired);
          nextTransferStatus = isPrecheckBlock ? transfer.status : "reconciliation_required";
          nextOpStatus = isPrecheckBlock ? "blocked" : "reconciliation_required";
          nextRecStatus = isPrecheckBlock ? "pending" : "reconciliation_required";
          requiresReconciliation = !isPrecheckBlock;
          recoveryTrigger = adapterDestExec.uncertain
            ? "unknown_tx_outcome"
            : adapterDestExec.insufficientGas
              ? "insufficient_gas"
              : adapterDestExec.quoteExpired
                ? "quote_expiration"
                : "failed_tx";
          auditType = "recovery_decision";
          detail = adapterDestExec.detail ?? "Destination SaucerSwap V2 settlement did not complete.";
          nextRc = { ...rc, recoveryNeeded: true, failureReason: detail };
          emitRevision = {
            trigger: recoveryTrigger,
            remainingShortfall: toBaseUnitsString(locked.plan.remainingShortfall, expectedUsdt0),
            status: "proposed",
            nextPlanStatus: "recovering",
            payload: { reason: detail, transferId: transfer.id },
          };
          break;
        }

        const settledUsdc = parseExactBaseUnits(
          adapterDestExec?.actualOutUsdc ?? input.expectedOutUsdc ?? op.expectedOutputAmount ?? expectedUsdt0,
          "settledUsdc"
        );
        nextDestTx = adapterDestExec?.txReference ?? txRef ?? nextDestTx;
        nextTransferStatus = "settled";
        nextOpStatus = "confirmed";
        nextRecStatus = "settlement_verified";
        requiresReconciliation = false;
        recoveryTrigger = null;
        auditType = "final_settlement";
        nextRc = {
          ...rc,
          lifecycleStage: "settled",
          recoveryNeeded: false,
          unknownOutcomeBlocked: false,
          failureReason: null,
          settledAssetId: hederaUsdcId,
          settledAmount: settledUsdc,
          explorerUrl: nextDestTx && nextDestTx.startsWith("0.0.") ? hashscan("mainnet", nextDestTx) : null,
          settledAt: nowIso,
        };

        const finalExecId = transfer.executionId ?? op.executionId ?? null;
        const targetAllocState = finalExecId ? "finalized" : "released";
        const allocIds = [
          typeof rc.sourceAllocationId === "string" ? rc.sourceAllocationId : null,
          transfer.allocationId,
          op.allocationId,
          typeof rc.hederaRecoveryAllocationId === "string" ? rc.hederaRecoveryAllocationId : null,
        ].filter((id): id is string => Boolean(id));
        if (allocIds.length > 0) {
          await tx.query(
            `update capital_allocations
             set state = case when coalesce(execution_id, $4) is not null then $2 else 'released' end,
                 execution_id = case when $2 = 'finalized' then coalesce(execution_id, $4) else execution_id end,
                 updated_at = now()
             where workspace_id = $1 and id = any($3::uuid[]) and state in ('reserved', 'committed', 'in_flight')`,
            [workspaceId, targetAllocState, allocIds, finalExecId]
          );
        }

        const newConfirmedSettled = exactAdd(
          toBaseUnitsString(locked.plan.confirmedSettled, "0"),
          settledUsdc
        );
        const newShortfall = exactSubFloorZero(
          toBaseUnitsString(locked.plan.remainingShortfall, "0"),
          settledUsdc
        );
        const completed = BigInt(newShortfall) === ZERO;
        await tx.query(
          `update execution_plans
           set confirmed_settled = $3,
               remaining_shortfall = $4,
               status = case when $5 then 'completed' else status end,
               completed_at = case when $5 and completed_at is null then now() else completed_at end,
               updated_at = now()
           where workspace_id = $1 and id = $2`,
          [workspaceId, locked.plan.id, newConfirmedSettled, newShortfall, completed]
        );

        if (executionId) {
          observation = {
            kind: "settlement_outcome",
            estimatedAmount: toBaseUnitsString(op.expectedOutputAmount, settledUsdc),
            observedAmount: settledUsdc,
            detail: { event: "destination_settled", transferId: transfer.id, eventFingerprint, txReference: nextDestTx },
          };
        }
        detail = `Destination USDC settlement confirmed (${settledUsdc} base units, tx=${nextDestTx ?? "verified"}).`;
        break;
      }
    }

    const resultPayload: HandleEventResult = {
      status: nextOpStatus,
      transferStatus: nextTransferStatus,
      requiresReconciliation,
      recoveryTrigger,
      retryPermitted,
      detail,
    };

    const nextProcessed = [
      ...processed,
      { key: eventFingerprint, event: input.event, recordedAt: nowIso, result: resultPayload },
    ];
    nextRc.processedEventKeys = nextProcessed;

    await tx.query(
      `update cross_chain_transfers
       set status = $3,
           source_tx_hash = coalesce($4, source_tx_hash),
           lz_guid = coalesce($5, lz_guid),
           destination_tx_id = coalesce($6, destination_tx_id),
           recovery_context = $7::jsonb,
           source_confirmed_at = case when $3 in ('source_confirmed', 'in_flight', 'destination_confirmed', 'settled') and source_confirmed_at is null then $8::timestamptz else source_confirmed_at end,
           destination_confirmed_at = case when $3 in ('destination_confirmed', 'settled') and destination_confirmed_at is null then $8::timestamptz else destination_confirmed_at end,
           updated_at = now()
       where workspace_id = $1 and id = $2`,
      [
        workspaceId,
        transfer.id,
        nextTransferStatus,
        nextSourceTx,
        guid,
        nextDestTx,
        JSON.stringify(nextRc),
        nowIso,
      ]
    );

    const opEvidence = {
      ...asRecord(op.reconciliationEvidence),
      lastEvent: input.event,
      lastEventFingerprint: eventFingerprint,
      recoveryTrigger,
      detail,
    };

    await tx.query(
      `update execution_plan_operations
       set status = $3,
           reconciliation_status = $4,
           submission_count = submission_count + $5,
           tx_reference = coalesce($6, tx_reference),
           actual_output_amount = coalesce($7, actual_output_amount),
           reconciliation_evidence = $8::jsonb,
           submitted_at = case when $3 in ('submitted', 'confirming', 'confirmed') and submitted_at is null then $9::timestamptz else submitted_at end,
           confirmed_at = case when $3 = 'confirmed' and confirmed_at is null then $9::timestamptz else confirmed_at end,
           updated_at = now()
       where workspace_id = $1 and id = $2`,
      [
        workspaceId,
        op.id,
        nextOpStatus,
        nextRecStatus,
        incrementSubmission ? 1 : 0,
        input.event === "destination_settled" ? nextDestTx : nextSourceTx,
        input.event === "destination_settled"
          ? typeof nextRc.settledAmount === "string"
            ? nextRc.settledAmount
            : null
          : input.event === "destination_arrived" || input.event === "partial_receipt"
            ? typeof nextRc.arrivedAmount === "string"
              ? nextRc.arrivedAmount
              : null
            : input.arrivedAmount ?? null,
        JSON.stringify(opEvidence),
        nowIso,
      ]
    );

    // If destination_verify confirms arrival, also mark any in-flight cross-chain-transfer sibling confirmed.
    if (input.event === "destination_arrived" && nextOpStatus === "confirmed" && op.kind === "destination-verify") {
      await tx.query(
        `update execution_plan_operations
         set status = 'confirmed', reconciliation_status = 'confirmed_final',
             confirmed_at = coalesce(confirmed_at, $3::timestamptz), updated_at = now()
         where workspace_id = $1 and plan_id = $2 and kind = 'cross-chain-transfer'
           and status in ('submitted', 'confirming')`,
        [workspaceId, locked.plan.id, nowIso]
      );
    }

    if (emitRevision) {
      await emitRecoveryRevisionInTx(tx, {
        workspaceId,
        objectiveId: locked.objective.id,
        plan: locked.plan,
        trigger: emitRevision.trigger,
        remainingShortfall: emitRevision.remainingShortfall,
        status: emitRevision.status,
        nextPlanStatus: emitRevision.nextPlanStatus,
        recoveredAllocationActions: [
          {
            operationId: op.id,
            transferId: transfer.id,
            event: input.event,
            retryPermitted,
          },
        ],
        payload: emitRevision.payload,
      });
    }

    if (observation) {
      let hasConfirmedLegacyOp = false;
      if (executionId) {
        const legacyCheck = await tx.query(
          "select 1 from execution_operations where execution_id = $1 and status = 'confirmed' and transaction_id is not null limit 1",
          [executionId]
        );
        hasConfirmedLegacyOp = legacyCheck.rows.length > 0;
        const syncTxRef = nextDestTx ?? nextSourceTx;
        if (!hasConfirmedLegacyOp && input.event === "destination_settled" && syncTxRef) {
          const fallbackWalletId =
            op.walletId ??
            (
              await tx.query<{ id: string }>(
                `select id from wallets
                 where workspace_id = $1 and network = $2 and role = 'settlement'
                 order by ownership_verified_at desc nulls last, created_at asc limit 1`,
                [workspaceId, hederaNet]
              )
            ).rows[0]?.id ??
            null;
          const destAssetExists = (
            await tx.query("select 1 from assets where network = $1 and asset_id = $2", [hederaNet, hederaUsdcId])
          ).rows[0];
          const outAmt = observation.observedAmount ?? op.expectedOutputAmount ?? op.inputAmount;
          if (fallbackWalletId && destAssetExists && BigInt(outAmt) > ZERO) {
            await tx.query("savepoint ensure_cc_exec_op");
            try {
              await tx.query(
                `insert into execution_operations (
                   workspace_id, execution_id, wallet_id, network, sequence, kind, asset_id, amount,
                   idempotency_key, transaction_id, status, submitted_at, confirmed_at
                 ) values ($1, $2, $3, $4, $5, 'settlement-transfer', $6, $7, $8, $9, 'confirmed', $10::timestamptz, $10::timestamptz)
                 on conflict do nothing`,
                [
                  workspaceId,
                  executionId,
                  fallbackWalletId,
                  hederaNet,
                  op.sequenceOrder,
                  hederaUsdcId,
                  outAmt,
                  `cc-settle:${op.id}`,
                  syncTxRef,
                  nowIso,
                ]
              );
              await tx.query("release savepoint ensure_cc_exec_op");
              hasConfirmedLegacyOp = true;
            } catch {
              await tx.query("rollback to savepoint ensure_cc_exec_op");
            }
          }
        }
      }

      const obsKind =
        observation.kind === "settlement_outcome" && !executionId
          ? "liquidity_condition"
          : observation.kind;
      const obsSource = locked.operation.network.startsWith("hedera-") ? "mirror_node" : "rpc";
      const obsVerification =
        obsKind === "settlement_outcome" && executionId && !hasConfirmedLegacyOp
          ? "unverified"
          : "verified";
      await tx.query(
        `insert into financial_observations (
           workspace_id, kind, execution_id, network, asset_id,
           estimated_amount, observed_amount, detail, observed_at, source, verification
         ) values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::timestamptz, $10, $11)`,
        [
          workspaceId,
          obsKind,
          obsKind === "settlement_outcome" ? executionId : null,
          hederaNet,
          hederaUsdcId,
          observation.estimatedAmount,
          observation.observedAmount,
          JSON.stringify(observation.detail),
          nowIso,
          obsSource,
          obsVerification,
        ]
      );
    }

    await appendAuditInTx(tx, workspaceId, {
      recordType: auditType,
      objectiveId: locked.objective.id,
      payload: {
        planId: locked.plan.id,
        operationId: op.id,
        transferId: transfer.id,
        event: input.event,
        eventFingerprint,
        ...resultPayload,
      },
    });

    await tx.query(
      `insert into agent_events (workspace_id, objective_id, stage, event_type, entity_type, entity_id, detail)
       values ($1, $2, $3, $4, 'operation', $5, $6::jsonb)`,
      [
        workspaceId,
        locked.objective.id,
        requiresReconciliation || recoveryTrigger ? "recover" : "execute",
        `cross_chain_event_${input.event}`,
        op.id,
        JSON.stringify({
          planId: locked.plan.id,
          transferId: transfer.id,
          eventFingerprint,
          ...resultPayload,
        }),
      ]
    );

    return resultPayload;
  });
}

/**
 * Coordinates disjoint local + external funding tranches for mixed-funding plans so that
 * `localTranche + externalTranche <= targetSettlementAmount` always holds, preventing
 * overfunding when the local Hedera tranche settles before the external cross-chain tranche.
 */
export async function coordinateMixedFundingPlan(
  db: Database,
  userId: string,
  workspaceId: string,
  input: {
    planId: string;
    objectiveId: string;
    targetSettlementAmount: BaseUnits;
    confirmedLocalAmount: BaseUnits;
    plannedExternalAmount: BaseUnits;
  }
): Promise<{
  localTranche: BaseUnits;
  externalTranche: BaseUnits;
  preventsOverfunding: boolean;
  detail: string;
}> {
  const validPlanId = requireUuid(input.planId, "plan");
  const validObjectiveId = requireUuid(input.objectiveId, "objective");

  const target = BigInt(parseExactBaseUnits(input.targetSettlementAmount, "targetSettlementAmount"));
  const confirmedLocal = BigInt(parseExactBaseUnits(input.confirmedLocalAmount, "confirmedLocalAmount", true));
  const plannedExternal = BigInt(parseExactBaseUnits(input.plannedExternalAmount, "plannedExternalAmount", true));

  const localTrancheBi = confirmedLocal <= target ? confirmedLocal : target;
  const remainingShortfallBi = target - localTrancheBi;
  const externalTrancheBi = plannedExternal <= remainingShortfallBi ? plannedExternal : remainingShortfallBi;
  const preventsOverfunding = localTrancheBi + externalTrancheBi <= target;

  const localTranche = localTrancheBi.toString();
  const externalTranche = externalTrancheBi.toString();

  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, WRITERS);

    const planRow = (
      await tx.query<Row>(
        "select * from execution_plans where workspace_id = $1 and id = $2 and objective_id = $3 for update",
        [workspaceId, validPlanId, validObjectiveId]
      )
    ).rows[0];
    if (!planRow) throw new StoreError("not_found", "Execution plan not found for this objective.");
    const plan = toRecord<ExecutionPlanRecord>(planRow);

    const opRows = (
      await tx.query<Row>(
        `select * from execution_plan_operations
         where workspace_id = $1 and plan_id = $2
         order by sequence_order asc for update`,
        [workspaceId, validPlanId]
      )
    ).rows;
    const ops = opRows.map((r) => toRecord<ExecutionPlanOperationRecord>(r));

    const externalOps = ops.filter(
      (o) =>
        o.network.startsWith("unichain-") ||
        ["allowance-approval", "uniswap-swap", "cross-chain-transfer", "destination-verify", "saucerswap-v2-swap"].includes(
          o.kind
        )
    );

    const cancelledUnsubmittedOps: string[] = [];
    const activeSubmittedExternalOps: string[] = [];
    const capAdjustedOps: string[] = [];

    if (externalTrancheBi === ZERO) {
      for (const extOp of externalOps) {
        if (["planned", "awaiting_authorization", "authorized", "reserved", "ready", "blocked"].includes(extOp.status)) {
          await tx.query(
            `update execution_plan_operations
             set status = 'cancelled',
                 reconciliation_evidence = reconciliation_evidence || $3::jsonb,
                 updated_at = now()
             where workspace_id = $1 and id = $2`,
            [
              workspaceId,
              extOp.id,
              JSON.stringify({ cancelledByMixedCoordination: true, confirmedLocalAmount: localTranche }),
            ]
          );
          cancelledUnsubmittedOps.push(extOp.id);
          if (extOp.allocationId) {
            await tx.query(
              "update capital_allocations set state = 'released', updated_at = now() where workspace_id = $1 and id = $2 and state = 'reserved'",
              [workspaceId, extOp.allocationId]
            );
          }
          if (extOp.crossChainTransferId) {
            await tx.query(
              `update cross_chain_transfers
               set status = 'cancelled',
                   recovery_context = recovery_context || $3::jsonb,
                   updated_at = now()
               where workspace_id = $1 and id = $2 and status = 'queued'`,
              [
                workspaceId,
                extOp.crossChainTransferId,
                JSON.stringify({ cancelledByMixedCoordination: true, localTranche }),
              ]
            );
          }
        } else if (["submitting", "submitted", "confirming", "confirmed"].includes(extOp.status)) {
          activeSubmittedExternalOps.push(extOp.id);
        }
      }
    } else if (externalTrancheBi < plannedExternal) {
      for (const extOp of externalOps) {
        if (["planned", "awaiting_authorization", "authorized", "reserved", "ready"].includes(extOp.status)) {
          const origIn = BigInt(toBaseUnitsString(extOp.inputAmount, "0"));
          const cappedIn = origIn > externalTrancheBi ? externalTrancheBi : origIn;
          const origExp = extOp.expectedOutputAmount ? BigInt(toBaseUnitsString(extOp.expectedOutputAmount, "0")) : null;
          const cappedExp =
            origExp !== null && origIn > ZERO ? ((origExp * cappedIn) / origIn).toString() : null;
          const origMin = extOp.minOutputAmount ? BigInt(toBaseUnitsString(extOp.minOutputAmount, "0")) : null;
          const cappedMin =
            origMin !== null && origIn > ZERO ? ((origMin * cappedIn) / origIn).toString() : null;

          await tx.query(
            `update execution_plan_operations
             set input_amount = $3,
                 expected_output_amount = coalesce($4, expected_output_amount),
                 min_output_amount = coalesce($5, min_output_amount),
                 expected_effects = expected_effects || $6::jsonb,
                 updated_at = now()
             where workspace_id = $1 and id = $2`,
            [
              workspaceId,
              extOp.id,
              cappedIn.toString(),
              cappedExp,
              cappedMin,
              JSON.stringify({ coordinatedExternalTranche: externalTranche }),
            ]
          );
          capAdjustedOps.push(extOp.id);
        }
      }
    }

    const updatedPayload = {
      ...asRecord(plan.payload),
      mixedFundingCoordination: {
        targetSettlementAmount: target.toString(),
        confirmedLocalAmount: confirmedLocal.toString(),
        plannedExternalAmount: plannedExternal.toString(),
        localTranche,
        externalTranche,
        preventsOverfunding,
        cancelledUnsubmittedOps,
        capAdjustedOps,
        activeSubmittedExternalOps,
        coordinatedAt: new Date().toISOString(),
      },
    };

    const nextConfirmed =
      BigInt(toBaseUnitsString(plan.confirmedSettled, "0")) >= localTrancheBi
        ? toBaseUnitsString(plan.confirmedSettled, "0")
        : localTranche;
    const planCompleted = remainingShortfallBi === ZERO && activeSubmittedExternalOps.length === 0;

    await tx.query(
      `update execution_plans
       set confirmed_settled = $3,
           remaining_shortfall = $4,
           status = case when $5 then 'completed' else status end,
           completed_at = case when $5 and completed_at is null then now() else completed_at end,
           payload = $6::jsonb,
           updated_at = now()
       where workspace_id = $1 and id = $2`,
      [
        workspaceId,
        validPlanId,
        nextConfirmed,
        remainingShortfallBi.toString(),
        planCompleted,
        JSON.stringify(updatedPayload),
      ]
    );

    const detail =
      externalTrancheBi === ZERO
        ? `Local tranche (${localTranche}) satisfied target (${target.toString()}); external tranche suppressed to 0 (cancelled ${cancelledUnsubmittedOps.length} unsubmitted ops) to prevent overfunding.`
        : externalTrancheBi < plannedExternal
          ? `Coordinated disjoint partition: localTranche=${localTranche}, externalTranche=${externalTranche} (capped from ${plannedExternal.toString()} to match remaining shortfall ${remainingShortfallBi.toString()} <= target ${target.toString()}).`
          : `Coordinated disjoint partition: localTranche=${localTranche}, externalTranche=${externalTranche} (sum=${(localTrancheBi + externalTrancheBi).toString()} <= target ${target.toString()}).`;

    await appendAuditInTx(tx, workspaceId, {
      recordType: "strategy_selection",
      objectiveId: validObjectiveId,
      payload: {
        planId: validPlanId,
        localTranche,
        externalTranche,
        targetSettlementAmount: target.toString(),
        preventsOverfunding,
        cancelledUnsubmittedOps,
        capAdjustedOps,
        detail,
      },
    });

    await tx.query(
      `insert into agent_events (workspace_id, objective_id, stage, event_type, entity_type, entity_id, detail)
       values ($1, $2, 'execute', 'mixed_funding_tranches_coordinated', 'objective', $2, $3::jsonb)`,
      [
        workspaceId,
        validObjectiveId,
        JSON.stringify({ planId: validPlanId, localTranche, externalTranche, preventsOverfunding }),
      ]
    );

    return {
      localTranche,
      externalTranche,
      preventsOverfunding,
      detail,
    };
  });
}
