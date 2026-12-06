import "server-only";
import {
  createPublicClient,
  decodeEventLog,
  http,
  parseAbi,
  TransactionReceiptNotFoundError,
  type Chain,
  type Hex,
  type PublicClient,
} from "viem";
import {
  HEDERA_NETWORKS,
  SAUCERSWAP_V2_MAINNET,
  UNICHAIN_NETWORKS,
  UNICHAIN_PROTOCOL_CONTRACTS,
  USDT0_CONTRACTS,
  isValidHederaAccountId,
} from "@/lib/networks";
import { readServerConfig } from "@/lib/server/config";
import { parseExactBaseUnits } from "@/lib/server/contracts";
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
import { verifyAnchorAgainstMirror } from "@/lib/server/hcs";
import {
  evmAddress,
  hashscan,
  hederaNet,
  mirror,
  type HederaNet,
} from "@/lib/server/hedera";
import { SAUCERSWAP } from "@/lib/server/saucerswap";
import { appendAuditInTx } from "@/lib/server/store";
import { exactAdd, exactSubFloorZero } from "@/lib/server/world-model-math";
import type {
  ExecutionPlanOperationRecord,
  ExecutionPlanRecord,
  PlanOperationKind,
  PlanOperationStatus,
  ReconciliationResult,
  ReconciliationStageStatus,
  SettlementProof,
  TransactionReferenceEvidence,
} from "@/types/execution";
import type { BaseUnits, NetworkId } from "@/types/finance";

type Row = Record<string, unknown>;

const ZERO = BigInt(0);
const ONE = BigInt(1);
const HEDERA_DEFAULT_TX_VALIDITY_MS = 120_000;

export const DEFAULT_HISTORICAL_HEDERA_SWAP_TX_ID = "0.0.11746090@1796478490.550733161";

const EVM_TX_HASH_RE = /^0x[0-9a-f]{64}$/i;
const HEDERA_SDK_TX_RE = /^(\d+\.\d+\.\d+)@(\d+)\.(\d{1,9})$/;
const HEDERA_MIRROR_TX_RE = /^(\d+\.\d+\.\d+)-(\d+)-(\d{1,9})$/;

const EVM_RECONCILE_ABI = parseAbi([
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "event Approval(address indexed owner, address indexed spender, uint256 value)",
  "event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)",
  "event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)",
  "event OFTSent(bytes32 indexed guid, uint32 dstEid, address indexed fromAddress, uint256 amountSentLD, uint256 amountReceivedLD)",
]);

const DESTINATION_SETTLEMENT_KINDS = new Set<PlanOperationKind>([
  "local-swap",
  "saucerswap-v2-swap",
  "settlement-transfer",
  "destination-verify",
]);

const TERMINAL_CONFIRMED_RECONCILIATION_STAGES = new Set<ReconciliationStageStatus>([
  "settlement_verified",
  "confirmed_final",
]);

const USDC_AND_STABLE_FEE_ASSETS = new Set<string>(
  [
    HEDERA_NETWORKS.testnet.usdcAsset.identifier,
    HEDERA_NETWORKS.mainnet.usdcAsset.identifier,
    USDT0_CONTRACTS.mainnet.hedera.tokenId,
    UNICHAIN_PROTOCOL_CONTRACTS["unichain-sepolia"].usdc?.toLowerCase(),
    UNICHAIN_PROTOCOL_CONTRACTS["unichain-mainnet"].usdc?.toLowerCase(),
    UNICHAIN_PROTOCOL_CONTRACTS["unichain-mainnet"].usdt0?.toLowerCase(),
  ].filter((x): x is string => Boolean(x))
);

export interface HederaMirrorTxTransfer {
  account: string;
  amount: string;
}

export interface HederaMirrorTokenTransfer {
  token_id: string;
  account: string;
  amount: string;
}

export interface HederaMirrorTransaction {
  transaction_id?: string;
  nonce?: string | number;
  result?: string;
  name?: string;
  entity_id?: string | null;
  consensus_timestamp?: string;
  charged_tx_fee?: string | number;
  transfers?: HederaMirrorTxTransfer[];
  token_transfers?: HederaMirrorTokenTransfer[];
}

export interface HederaMirrorContractResult {
  contract_id?: string | null;
  from?: string | null;
  to?: string | null;
  amount?: string | number | null;
  gas_used?: string | number | null;
  result?: string | null;
  error_message?: string | null;
}

export interface HederaMirrorAccountInfo {
  account?: string;
  evm_address?: string | null;
  deleted?: boolean;
  max_automatic_token_associations?: string | number;
}

export interface HederaTxLookupResult {
  found?: boolean;
  transactions: HederaMirrorTransaction[];
  contractResult?: HederaMirrorContractResult | null;
  senderAccount?: HederaMirrorAccountInfo | null;
  recipientAccount?: HederaMirrorAccountInfo | null;
}

export interface EvmLogInput {
  address: string;
  topics: string[];
  data: string;
  eventName?: string;
  args?: Record<string, unknown>;
}

export interface EvmReceiptLookupResult {
  receipt: {
    status: "success" | "reverted" | number | string;
    transactionHash?: string;
    blockNumber: bigint | number | string;
    from: string;
    to: string | null;
    gasUsed: bigint | number | string;
    effectiveGasPrice?: bigint | number | string | null;
    logs?: EvmLogInput[];
  } | null;
  currentBlockNumber: bigint | number | string | null;
}

export interface BridgeDeliveryLookupResult {
  found: boolean;
  sourceConfirmed?: boolean;
  sourceReverted?: boolean;
  guid?: string | null;
  arrived?: boolean;
  reverted?: boolean;
  destinationTxId?: string | null;
  consensusTimestamp?: string | null;
  recipient?: string | null;
  tokenId?: string | null;
  deliveredAmount?: string | null;
  feeAmount?: string | null;
  feeAssetId?: string | null;
  reason?: string | null;
}

export interface X402ReceiptVerificationResult {
  verified: boolean;
  status: "settled" | "pending" | "uncertain" | "failed" | "mismatch";
  txHash?: string | null;
  payTo?: string | null;
  amount?: string | null;
  asset?: string | null;
  network?: string | null;
  evidenceId?: string | null;
  settledAt?: string | null;
  reason: string;
}

export interface HcsMessageVerificationResult {
  verified: boolean;
  status: "verified" | "pending_mirror" | "mismatch" | "unanchored" | "unavailable";
  topicId?: string | null;
  sequenceNumber?: string | null;
  consensusTimestamp?: string | null;
  payloadHash?: string | null;
  expectedPayloadHash?: string | null;
  transactionId?: string | null;
  reason: string;
}

export interface ReconcileAdapters {
  fetchHederaTx?: (input: {
    network: NetworkId;
    transactionId: string;
    sender?: string | null;
    recipient?: string | null;
  }) => Promise<HederaTxLookupResult | null>;
  fetchEvmReceipt?: (input: {
    network: NetworkId;
    txHash: string;
  }) => Promise<EvmReceiptLookupResult | null>;
  fetchBridgeDelivery?: (input: {
    network: NetworkId;
    transferId?: string | null;
    txReference?: string | null;
    guid?: string | null;
    recipient?: string | null;
    expectedTokenId?: string | null;
    minAmountOut?: string | null;
  }) => Promise<BridgeDeliveryLookupResult | null>;
  verifyX402Receipt?: (input: {
    paymentId?: string | null;
    txReference?: string | null;
    expectedPayTo?: string | null;
    expectedAmount?: string | null;
    expectedAsset?: string | null;
  }) => Promise<X402ReceiptVerificationResult | null>;
  verifyHcsMessage?: (input: {
    network: NetworkId;
    topicId?: string | null;
    sequenceNumber?: string | null;
    auditRecordId?: string | null;
    expectedPayloadHash?: string | null;
    txReference?: string | null;
  }) => Promise<HcsMessageVerificationResult | null>;
}

interface LoadedOperationContext {
  workspaceEnvironment: string;
  operation: ExecutionPlanOperationRecord;
  plan: ExecutionPlanRecord;
  objective: {
    id: string;
    network: NetworkId;
    destinationAccountId: string;
    assetId: string;
    targetAmount: BaseUnits;
    status: string;
  };
  walletAddress: string | null;
  authScope: Record<string, unknown>;
  crossChainTransfer: {
    id: string;
    lzGuid: string | null;
    recipientAddress: string;
    destinationToken: string;
    destinationTxId: string | null;
    minAmountOut: BaseUnits;
    status: string;
  } | null;
  x402Payment: {
    id: string;
    status: string;
    payTo: string;
    amount: BaseUnits;
    asset: string;
    network: string;
    txHash: string | null;
    evidenceId: string | null;
    paymentResponse: Record<string, unknown> | null;
    updatedAt: string;
  } | null;
  effectiveTxRef: string | null;
}

interface ReconcileDecision {
  proof: SettlementProof;
  nextStatus: PlanOperationStatus;
  manualInterventionRequired: boolean;
  pastTimeout: boolean;
  discoveredGuid?: string | null;
  discoveredDestTxId?: string | null;
  feeUsdcEquivalent?: BaseUnits | null;
}

export interface ObjectiveSettlementStatus {
  targetAmount: BaseUnits;
  objectiveType: "target_settlement_balance";
  currentConfirmedBalance: BaseUnits | null;
  confirmedAcquiredByExecutions: BaseUnits;
  remainingShortfall: BaseUnits | null;
  completed: boolean;
  detail: string;
}

function asObj(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function strOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function bigIntOrZero(value: unknown): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isFinite(value)) return BigInt(Math.trunc(value));
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) return BigInt(value.trim());
  return ZERO;
}

function parseExactOptionalBaseUnits(value: unknown): BaseUnits | null {
  if (typeof value === "bigint") return value >= ZERO ? value.toString() : null;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) return BigInt(value.trim()).toString();
  return null;
}

function normalizeHederaTxId(raw: string): { sdkId: string; mirrorId: string; payerAccountId: string } | null {
  const trimmed = raw.trim();
  const sdkMatch = HEDERA_SDK_TX_RE.exec(trimmed);
  if (sdkMatch) {
    const [, account, sec, nanos] = sdkMatch;
    return {
      sdkId: `${account}@${sec}.${nanos}`,
      mirrorId: `${account}-${sec}-${nanos}`,
      payerAccountId: account,
    };
  }
  const mirrorMatch = HEDERA_MIRROR_TX_RE.exec(trimmed);
  if (mirrorMatch) {
    const [, account, sec, nanos] = mirrorMatch;
    return {
      sdkId: `${account}@${sec}.${nanos}`,
      mirrorId: `${account}-${sec}-${nanos}`,
      payerAccountId: account,
    };
  }
  return null;
}

function txReferencesEqual(a: string, b: string): boolean {
  const na = a.trim();
  const nb = b.trim();
  if (EVM_TX_HASH_RE.test(na) && EVM_TX_HASH_RE.test(nb)) {
    return na.toLowerCase() === nb.toLowerCase();
  }
  const ha = normalizeHederaTxId(na);
  const hb = normalizeHederaTxId(nb);
  if (ha && hb) {
    return ha.mirrorId === hb.mirrorId;
  }
  return na === nb;
}

function networkMatchesEnvironment(network: NetworkId, env: string): boolean {
  if (env === "mainnet") {
    return network === "hedera-mainnet" || network === "unichain-mainnet";
  }
  if (env === "testnet") {
    return network === "hedera-testnet" || network === "unichain-sepolia";
  }
  return false;
}

function resolveEvmRpcUrl(network: NetworkId): string {
  if (network !== "unichain-sepolia" && network !== "unichain-mainnet") {
    throw new StoreError("invalid", `Network ${network} is not an EVM Unichain network.`);
  }
  const specific =
    network === "unichain-mainnet"
      ? process.env.UNICHAIN_MAINNET_RPC_URL?.trim()
      : process.env.UNICHAIN_SEPOLIA_RPC_URL?.trim();
  if (specific && /^https?:\/\//.test(specific) && URL.canParse(specific)) {
    return specific;
  }
  const cfg = readServerConfig().unichain;
  if (cfg.network === network && process.env.UNICHAIN_RPC_URL?.trim()) {
    return cfg.rpcUrl;
  }
  return UNICHAIN_NETWORKS[network].rpcOrMirrorUrl;
}

function createEvmPublicClient(network: "unichain-sepolia" | "unichain-mainnet"): PublicClient {
  const net = UNICHAIN_NETWORKS[network];
  const rpcUrl = resolveEvmRpcUrl(network);
  const chain: Chain = {
    id: net.numericChainId!,
    name: net.name,
    nativeCurrency: net.nativeCurrency,
    rpcUrls: { default: { http: [rpcUrl] } },
  };
  return createPublicClient({
    chain,
    transport: http(rpcUrl, { timeout: 12_000, retryCount: 0, batch: { wait: 10 } }),
  });
}

function resolveExplorerUrl(network: NetworkId, txReference: string | null): string | null {
  if (!txReference) return null;
  if (network.startsWith("hedera-")) {
    const parsed = normalizeHederaTxId(txReference);
    if (!parsed) return null;
    return hashscan(hederaNet(network), parsed.sdkId);
  }
  if (EVM_TX_HASH_RE.test(txReference) && (network === "unichain-sepolia" || network === "unichain-mainnet")) {
    return `${UNICHAIN_NETWORKS[network].explorerUrl}/tx/${txReference.toLowerCase()}`;
  }
  return null;
}

function hederaEntityMatches(actual: string | null | undefined, expected: string): boolean {
  if (!actual) return false;
  const cleanActual = actual.trim().toLowerCase();
  const cleanExpected = expected.trim().toLowerCase();
  if (cleanActual === cleanExpected) return true;
  if (isValidHederaAccountId(expected) && cleanActual.startsWith("0x")) {
    try {
      return cleanActual === evmAddress(expected).toLowerCase();
    } catch {
      return false;
    }
  }
  return false;
}

function parseConsensusIso(consensusTs: string | null | undefined, fallbackIso: string): string {
  if (!consensusTs) return fallbackIso;
  // Match Hedera consensus timestamps (epoch_seconds.nanoseconds), never plain EVM block heights.
  const match = /^(\d{9,})\.(\d{1,9})$/.exec(consensusTs.trim());
  if (!match) return fallbackIso;
  const sec = Number(match[1]);
  const ms = Number(match[2].slice(0, 3).padEnd(3, "0"));
  const epochMs = sec * 1000 + ms;
  return Number.isFinite(epochMs) && epochMs > 0 ? new Date(epochMs).toISOString() : fallbackIso;
}

function isErrorLikeTransportFailure(err: unknown): string {
  return err instanceof Error ? err.message : "External verification endpoint unreachable.";
}

async function fetchLiveHederaTx(
  network: NetworkId,
  sdkId: string,
  mirrorId: string,
  sender: string | null,
  recipient: string | null,
  fetchContractResult: boolean
): Promise<HederaTxLookupResult | null> {
  const net: HederaNet = hederaNet(network);
  const txPayload = await mirror<{ transactions?: HederaMirrorTransaction[] }>(
    net,
    `/api/v1/transactions/${mirrorId}`
  );
  const transactions = txPayload?.transactions ?? [];
  if (transactions.length === 0) {
    return null;
  }
  const [contractResult, senderAccount, recipientAccount] = await Promise.all([
    fetchContractResult
      ? mirror<HederaMirrorContractResult>(net, `/api/v1/contracts/results/${mirrorId}`).catch(() => null)
      : Promise.resolve(null),
    sender && isValidHederaAccountId(sender)
      ? mirror<HederaMirrorAccountInfo>(net, `/api/v1/accounts/${sender}`).catch(() => null)
      : Promise.resolve(null),
    recipient && isValidHederaAccountId(recipient) && recipient !== sender
      ? mirror<HederaMirrorAccountInfo>(net, `/api/v1/accounts/${recipient}`).catch(() => null)
      : Promise.resolve(null),
  ]);
  void sdkId;
  return {
    found: true,
    transactions,
    contractResult,
    senderAccount,
    recipientAccount,
  };
}

function evaluateHederaTransactionProof(params: {
  network: NetworkId;
  protocol: string;
  kind: PlanOperationKind;
  txId: string;
  lookup: HederaTxLookupResult | null;
  expectedSender: string | null;
  expectedRecipient: string | null;
  expectedRouter: string | null;
  inputAssetId: string;
  outputAssetId: string | null;
  maxInputAmount: bigint | null;
  minOutputAmount: bigint | null;
  maxFeeTinybars: bigint | null;
  verifiedAtIso: string;
  requireContractRouter: boolean;
}): SettlementProof {
  const parsed = normalizeHederaTxId(params.txId);
  if (!parsed) {
    return {
      verified: false,
      stageStatus: "failed",
      checks: [{ check: "tx_reference", passed: false, detail: `Invalid Hedera transaction ID: ${params.txId}` }],
      evidence: null,
      verifiedAt: params.verifiedAtIso,
      reason: "Invalid Hedera transaction ID format.",
    };
  }

  const explorerUrl = hashscan(hederaNet(params.network), parsed.sdkId);
  const txs = params.lookup?.transactions ?? [];
  if (!params.lookup || params.lookup.found === false || txs.length === 0) {
    return {
      verified: false,
      stageStatus: "reconciliation_required",
      checks: [
        {
          check: "mirror_record",
          passed: false,
          detail: `Mirror Node returned no record yet for ${parsed.sdkId}.`,
        },
      ],
      evidence: null,
      verifiedAt: params.verifiedAtIso,
      reason: `Hedera Mirror Node has no record yet for ${parsed.sdkId}; outcome unknown.`,
    };
  }

  const parent = txs.find((t) => String(t.nonce ?? "0") === "0") ?? txs[0];
  const consensusResult = String(parent.result ?? "UNKNOWN");
  const consensusSuccess = consensusResult === "SUCCESS";
  const fee = bigIntOrZero(parent.charged_tx_fee);
  const consensusRef = parent.consensus_timestamp ? String(parent.consensus_timestamp) : null;
  const sender = params.expectedSender ?? parsed.payerAccountId;
  const recipient = params.expectedRecipient;

  if (!consensusSuccess) {
    return {
      verified: false,
      stageStatus: "failed",
      checks: [
        { check: "consensus", passed: false, detail: `Consensus result ${consensusResult} (reverted/failed).` },
      ],
      evidence: {
        network: params.network,
        protocol: params.protocol,
        txReference: parsed.sdkId,
        explorerUrl,
        sender,
        recipient,
        contractAddressOrId: params.lookup.contractResult?.contract_id ?? parent.entity_id ?? null,
        inputAssetId: params.inputAssetId,
        actualInputAmount: ZERO.toString(),
        outputAssetId: params.outputAssetId,
        actualOutputAmount: ZERO.toString(),
        feeAssetId: "HBAR",
        actualFeeAmount: fee.toString(),
        blockOrConsensusRef: consensusRef,
        confirmations: 1,
        reorgSafe: true,
      },
      verifiedAt: params.verifiedAtIso,
      reason: `Hedera transaction ${parsed.sdkId} failed at consensus with result ${consensusResult}.`,
    };
  }

  const checks: SettlementProof["checks"] = [
    { check: "consensus", passed: true, detail: `Consensus result ${consensusResult}.` },
  ];

  const contractRes = params.lookup.contractResult ?? null;
  const observedContractId = contractRes?.contract_id ?? parent.entity_id ?? null;

  if (params.requireContractRouter) {
    const routerOk = params.expectedRouter
      ? hederaEntityMatches(parent.entity_id, params.expectedRouter) &&
        (!contractRes?.contract_id || hederaEntityMatches(contractRes.contract_id, params.expectedRouter))
      : Boolean(observedContractId);
    checks.push({
      check: "contract",
      passed: routerOk,
      detail: routerOk
        ? `Executed against authorized router/contract ${observedContractId}.`
        : `Executed contract (${parent.entity_id ?? "none"} / ${contractRes?.contract_id ?? "none"}) does not match expected router ${params.expectedRouter ?? "unspecified"}.`,
    });
  }

  let senderOk = parsed.payerAccountId === sender;
  if (senderOk && contractRes?.from && isValidHederaAccountId(sender)) {
    const validSenderEvms = [
      evmAddress(sender).toLowerCase(),
      params.lookup.senderAccount?.evm_address?.toLowerCase(),
    ].filter((v): v is string => Boolean(v));
    senderOk = validSenderEvms.includes(contractRes.from.toLowerCase());
  }
  checks.push({
    check: "sender",
    passed: senderOk,
    detail: senderOk
      ? `Confirmed sender/payer ${sender}.`
      : `Transaction payer (${parsed.payerAccountId}) or contract caller (${contractRes?.from ?? "none"}) does not match ${sender}.`,
  });

  if (params.kind === "token-association") {
    const opNameOk = !parent.name || parent.name.toUpperCase() === "TOKENASSOCIATE";
    const entityOk = !params.expectedSender || !parent.entity_id || parent.entity_id === params.expectedSender;
    checks.push({
      check: "association",
      passed: opNameOk && entityOk,
      detail:
        opNameOk && entityOk
          ? `Confirmed HTS token association for account ${sender}.`
          : `Unexpected transaction name (${parent.name ?? "unknown"}) or target account (${parent.entity_id ?? "none"}).`,
    });
    const feeOk = params.maxFeeTinybars === null || fee <= params.maxFeeTinybars;
    checks.push({
      check: "fee",
      passed: feeOk,
      detail: feeOk ? `Network fee ${fee} tinybars within authorized limit.` : `Fee ${fee} exceeds max ${params.maxFeeTinybars}.`,
    });
    const verified = checks.every((c) => c.passed);
    return {
      verified,
      stageStatus: verified ? "confirmed_final" : "reconciliation_required",
      checks,
      evidence: {
        network: params.network,
        protocol: params.protocol,
        txReference: parsed.sdkId,
        explorerUrl,
        sender,
        recipient: sender,
        contractAddressOrId: parent.entity_id ?? null,
        inputAssetId: params.inputAssetId,
        actualInputAmount: "0",
        outputAssetId: null,
        actualOutputAmount: null,
        feeAssetId: "HBAR",
        actualFeeAmount: fee.toString(),
        blockOrConsensusRef: consensusRef,
        confirmations: 1,
        reorgSafe: true,
      },
      verifiedAt: params.verifiedAtIso,
      reason: verified
        ? `Token association ${parsed.sdkId} confirmed on Hedera Mirror Node.`
        : `Token association ${parsed.sdkId} failed independent verification checks.`,
    };
  }

  let spent: bigint;
  if (params.inputAssetId === "HBAR") {
    const senderDelta = txs
      .flatMap((t) => t.transfers ?? [])
      .filter((t) => t.account === sender)
      .reduce((sum, t) => sum + bigIntOrZero(t.amount), ZERO);
    spent = -senderDelta - fee;
  } else {
    const senderTokenDelta = txs
      .flatMap((t) => t.token_transfers ?? [])
      .filter((t) => t.token_id === params.inputAssetId && t.account === sender)
      .reduce((sum, t) => sum + bigIntOrZero(t.amount), ZERO);
    spent = -senderTokenDelta;
  }

  const inputOk =
    spent > ZERO && (params.maxInputAmount === null || spent <= params.maxInputAmount);
  checks.push({
    check: "input",
    passed: inputOk,
    detail: inputOk
      ? `Sender spent ${spent} base units of ${params.inputAssetId}${params.maxInputAmount !== null ? ` (<= max ${params.maxInputAmount})` : ""}.`
      : `Sender spent ${spent} of ${params.inputAssetId}, outside authorized bound (0, ${params.maxInputAmount ?? "unbounded"}].`,
  });

  const outAsset = params.outputAssetId ?? params.inputAssetId;
  let received = ZERO;
  let otherRecipients: string[] = [];
  if (recipient) {
    if (outAsset === "HBAR") {
      const credits = txs
        .flatMap((t) => t.transfers ?? [])
        .filter((t) => bigIntOrZero(t.amount) > ZERO && t.account !== "0.0.98");
      received = credits
        .filter((t) => t.account === recipient)
        .reduce((sum, t) => sum + bigIntOrZero(t.amount), ZERO);
      if (received === ZERO) {
        otherRecipients = credits.map((t) => t.account);
      }
    } else {
      const tokenCredits = txs
        .flatMap((t) => t.token_transfers ?? [])
        .filter((t) => t.token_id === outAsset && bigIntOrZero(t.amount) > ZERO);
      received = tokenCredits
        .filter((t) => t.account === recipient)
        .reduce((sum, t) => sum + bigIntOrZero(t.amount), ZERO);
      if (received === ZERO) {
        otherRecipients = tokenCredits.map((t) => t.account);
      }
    }
  }

  const recipientOk = Boolean(recipient) && received > ZERO;
  const minOutOk = params.minOutputAmount === null || received >= params.minOutputAmount;
  const outputOk = recipientOk && minOutOk;
  checks.push({
    check: "output",
    passed: outputOk,
    detail: outputOk
      ? `Exact intended recipient ${recipient} received ${received} base units of ${outAsset}${params.minOutputAmount !== null ? ` (>= min ${params.minOutputAmount})` : ""}.`
      : !recipient
        ? "Intended recipient account is missing; cannot verify settlement delivery."
        : otherRecipients.length > 0
          ? `Intended recipient ${recipient} received 0 of ${outAsset}; transaction delivered to unrelated account(s): ${otherRecipients.join(", ")}.`
          : `Recipient ${recipient} received ${received} of ${outAsset}, expected >= ${params.minOutputAmount ?? ONE}.`,
  });

  const feeOk = params.maxFeeTinybars === null || fee <= params.maxFeeTinybars;
  checks.push({
    check: "fee",
    passed: feeOk,
    detail: feeOk
      ? `Charged fee ${fee} tinybars${params.maxFeeTinybars !== null ? ` <= max ${params.maxFeeTinybars}` : ""}.`
      : `Charged fee ${fee} tinybars exceeds authorized max ${params.maxFeeTinybars}.`,
  });

  const verified = checks.every((c) => c.passed);
  return {
    verified,
    stageStatus: verified ? "settlement_verified" : "reconciliation_required",
    checks,
    evidence: {
      network: params.network,
      protocol: params.protocol,
      txReference: parsed.sdkId,
      explorerUrl,
      sender,
      recipient,
      contractAddressOrId: observedContractId,
      inputAssetId: params.inputAssetId,
      actualInputAmount: spent > ZERO ? spent.toString() : ZERO.toString(),
      outputAssetId: outAsset,
      actualOutputAmount: received.toString(),
      feeAssetId: "HBAR",
      actualFeeAmount: fee.toString(),
      blockOrConsensusRef: consensusRef,
      confirmations: 1,
      reorgSafe: true,
    },
    verifiedAt: params.verifiedAtIso,
    reason: verified
      ? `Hedera transaction ${parsed.sdkId} settled and passed all Mirror Node checks.`
      : `Hedera transaction ${parsed.sdkId} reached consensus SUCCESS, but independent verification checks failed (${checks
          .filter((c) => !c.passed)
          .map((c) => c.check)
          .join(", ")}).`,
  };
}

/**
 * Independently verifies the historical (or caller-specified) Hedera SaucerSwap transaction
 * against the Hedera testnet Mirror Node (`/api/v1/transactions/{id}` + `/api/v1/contracts/results/{id}`).
 * Handles unreachable / 404 Mirror Node states gracefully without throwing or fabricating success.
 */
export async function verifyHistoricalHederaSwapEvidence(
  transactionId: string = DEFAULT_HISTORICAL_HEDERA_SWAP_TX_ID,
  opts?: { adapters?: ReconcileAdapters }
): Promise<SettlementProof> {
  const verifiedAtIso = new Date().toISOString();
  const parsed = normalizeHederaTxId(transactionId);
  if (!parsed) {
    return {
      verified: false,
      stageStatus: "failed",
      checks: [{ check: "tx_reference", passed: false, detail: `Invalid Hedera transaction ID: ${transactionId}` }],
      evidence: null,
      verifiedAt: verifiedAtIso,
      reason: "Invalid Hedera transaction ID format.",
    };
  }

  let lookup: HederaTxLookupResult | null = null;
  try {
    if (opts?.adapters?.fetchHederaTx) {
      lookup = await opts.adapters.fetchHederaTx({
        network: "hedera-testnet",
        transactionId: parsed.sdkId,
        sender: parsed.payerAccountId,
        recipient: parsed.payerAccountId,
      });
    } else {
      lookup = await fetchLiveHederaTx(
        "hedera-testnet",
        parsed.sdkId,
        parsed.mirrorId,
        parsed.payerAccountId,
        parsed.payerAccountId,
        true
      );
    }
  } catch (err) {
    return {
      verified: false,
      stageStatus: "reconciliation_required",
      checks: [
        {
          check: "mirror_reachability",
          passed: false,
          detail: `Hedera testnet Mirror Node lookup failed gracefully: ${isErrorLikeTransportFailure(err)}`,
        },
      ],
      evidence: null,
      verifiedAt: verifiedAtIso,
      reason: `Hedera testnet Mirror Node unreachable for ${parsed.sdkId}; verification deferred.`,
    };
  }

  if (!lookup || lookup.found === false || !lookup.transactions?.length) {
    return {
      verified: false,
      stageStatus: "reconciliation_required",
      checks: [
        {
          check: "mirror_record",
          passed: false,
          detail: `Historical transaction ${parsed.sdkId} was not found on Hedera testnet Mirror Node.`,
        },
      ],
      evidence: null,
      verifiedAt: verifiedAtIso,
      reason: `Transaction ${parsed.sdkId} not found on Hedera testnet Mirror Node.`,
    };
  }

  const txs = lookup.transactions;
  const parent = txs.find((t) => String(t.nonce ?? "0") === "0") ?? txs[0];
  const testnetUsdc = HEDERA_NETWORKS.testnet.usdcAsset.identifier;
  const hasUsdcCredit = txs.some((t) =>
    (t.token_transfers ?? []).some(
      (tt) => tt.token_id === testnetUsdc && tt.account === parsed.payerAccountId && bigIntOrZero(tt.amount) > ZERO
    )
  );
  const fallbackToken = txs
    .flatMap((t) => t.token_transfers ?? [])
    .find((tt) => tt.account === parsed.payerAccountId && bigIntOrZero(tt.amount) > ZERO)?.token_id;
  const outputAssetId = hasUsdcCredit ? testnetUsdc : (fallbackToken ?? testnetUsdc);

  const hbarDelta = txs
    .flatMap((t) => t.transfers ?? [])
    .filter((t) => t.account === parsed.payerAccountId)
    .reduce((sum, t) => sum + bigIntOrZero(t.amount), ZERO);
  const fee = bigIntOrZero(parent?.charged_tx_fee);
  const hbarSpent = -hbarDelta - fee;
  const tokenInput = txs
    .flatMap((t) => t.token_transfers ?? [])
    .find((tt) => tt.account === parsed.payerAccountId && bigIntOrZero(tt.amount) < ZERO)?.token_id;
  const inputAssetId = hbarSpent > ZERO ? "HBAR" : (tokenInput ?? "HBAR");

  const expectedRouter = SAUCERSWAP.testnet.router;

  return evaluateHederaTransactionProof({
    network: "hedera-testnet",
    protocol: "saucerswap-v1",
    kind: "local-swap",
    txId: parsed.sdkId,
    lookup,
    expectedSender: parsed.payerAccountId,
    expectedRecipient: parsed.payerAccountId,
    expectedRouter,
    inputAssetId,
    outputAssetId,
    maxInputAmount: null,
    minOutputAmount: ONE,
    maxFeeTinybars: null,
    verifiedAtIso,
    requireContractRouter: true,
  });
}

function decodeEvmReceiptLogs(logs: EvmLogInput[] | undefined) {
  const transfers: Array<{ token: string; from: string; to: string; value: bigint }> = [];
  const approvals: Array<{ token: string; owner: string; spender: string; value: bigint }> = [];
  const swaps: Array<{ pool: string; sender: string; recipient?: string; amount0: bigint; amount1: bigint }> = [];
  const oftSents: Array<{
    oft: string;
    guid: string;
    dstEid: number;
    fromAddress: string;
    amountSentLD: bigint;
    amountReceivedLD: bigint;
  }> = [];

  for (const log of logs ?? []) {
    const addr = log.address.toLowerCase();
    if (log.eventName && log.args) {
      if (log.eventName === "Transfer") {
        transfers.push({
          token: addr,
          from: String(log.args.from ?? "").toLowerCase(),
          to: String(log.args.to ?? "").toLowerCase(),
          value: bigIntOrZero(log.args.value),
        });
      } else if (log.eventName === "Approval") {
        approvals.push({
          token: addr,
          owner: String(log.args.owner ?? "").toLowerCase(),
          spender: String(log.args.spender ?? "").toLowerCase(),
          value: bigIntOrZero(log.args.value),
        });
      } else if (log.eventName === "Swap") {
        swaps.push({
          pool: addr,
          sender: String(log.args.sender ?? "").toLowerCase(),
          ...(log.args.recipient ? { recipient: String(log.args.recipient).toLowerCase() } : {}),
          amount0: bigIntOrZero(log.args.amount0),
          amount1: bigIntOrZero(log.args.amount1),
        });
      } else if (log.eventName === "OFTSent") {
        oftSents.push({
          oft: addr,
          guid: String(log.args.guid ?? "").toLowerCase(),
          dstEid: Number(log.args.dstEid ?? 0),
          fromAddress: String(log.args.fromAddress ?? "").toLowerCase(),
          amountSentLD: bigIntOrZero(log.args.amountSentLD),
          amountReceivedLD: bigIntOrZero(log.args.amountReceivedLD),
        });
      }
      continue;
    }

    if (!log.topics?.length) continue;
    try {
      const decoded = decodeEventLog({
        abi: EVM_RECONCILE_ABI,
        data: log.data as Hex,
        topics: log.topics as [Hex, ...Hex[]],
      });
      if (decoded.eventName === "Transfer") {
        transfers.push({
          token: addr,
          from: String(decoded.args.from).toLowerCase(),
          to: String(decoded.args.to).toLowerCase(),
          value: BigInt(decoded.args.value),
        });
      } else if (decoded.eventName === "Approval") {
        approvals.push({
          token: addr,
          owner: String(decoded.args.owner).toLowerCase(),
          spender: String(decoded.args.spender).toLowerCase(),
          value: BigInt(decoded.args.value),
        });
      } else if (decoded.eventName === "Swap") {
        const args = decoded.args as {
          sender: string;
          recipient?: string;
          amount0: bigint;
          amount1: bigint;
        };
        swaps.push({
          pool: addr,
          sender: String(args.sender).toLowerCase(),
          ...(args.recipient ? { recipient: String(args.recipient).toLowerCase() } : {}),
          amount0: BigInt(args.amount0),
          amount1: BigInt(args.amount1),
        });
      } else if (decoded.eventName === "OFTSent") {
        const args = decoded.args as {
          guid: string;
          dstEid: number;
          fromAddress: string;
          amountSentLD: bigint;
          amountReceivedLD: bigint;
        };
        oftSents.push({
          oft: addr,
          guid: String(args.guid).toLowerCase(),
          dstEid: Number(args.dstEid),
          fromAddress: String(args.fromAddress).toLowerCase(),
          amountSentLD: BigInt(args.amountSentLD),
          amountReceivedLD: BigInt(args.amountReceivedLD),
        });
      }
    } catch {
      // Unrecognized event signature from another contract
    }
  }

  return { transfers, approvals, swaps, oftSents };
}

async function verifyEvmOperation(
  ctx: LoadedOperationContext,
  minEvmConfirmations: number,
  verifiedAtIso: string,
  adapters?: ReconcileAdapters
): Promise<ReconcileDecision> {
  const op = ctx.operation;
  const txHashRaw = ctx.effectiveTxRef;
  const settleSpec = asObj(op.settlementVerification);
  const effects = asObj(op.expectedEffects);
  const nowMs = Date.parse(verifiedAtIso);
  const expiryMs = resolveOperationExpiryMs(op, ctx.plan);
  const pastTimeout = expiryMs !== null && nowMs > expiryMs;

  if (!txHashRaw) {
    if (["submitting", "submitted", "confirming", "reconciliation_required"].includes(op.status)) {
      return {
        proof: {
          verified: false,
          stageStatus: "reconciliation_required",
          checks: [
            {
              check: "tx_reference",
              passed: false,
              detail: "Missing EVM transaction hash after submission/crash window; duplicate submission blocked.",
            },
          ],
          evidence: null,
          verifiedAt: verifiedAtIso,
          reason: pastTimeout
            ? "Missing EVM transaction hash past operation timeout; manual intervention required."
            : "Missing EVM transaction hash after submission; reconciliation required.",
        },
        nextStatus: "reconciliation_required",
        manualInterventionRequired: pastTimeout,
        pastTimeout,
      };
    }
    return {
      proof: {
        verified: false,
        stageStatus: "pending",
        checks: [{ check: "tx_reference", passed: false, detail: "Operation has not been submitted yet." }],
        evidence: null,
        verifiedAt: verifiedAtIso,
        reason: "Operation has not been submitted; no EVM transaction hash to reconcile.",
      },
      nextStatus: op.status,
      manualInterventionRequired: false,
      pastTimeout,
    };
  }

  if (!EVM_TX_HASH_RE.test(txHashRaw)) {
    return {
      proof: {
        verified: false,
        stageStatus: "reconciliation_required",
        checks: [{ check: "tx_reference", passed: false, detail: `Malformed EVM tx hash: ${txHashRaw}` }],
        evidence: null,
        verifiedAt: verifiedAtIso,
        reason: "Malformed EVM transaction hash; manual intervention required.",
      },
      nextStatus: "reconciliation_required",
      manualInterventionRequired: true,
      pastTimeout,
    };
  }

  const txHash = txHashRaw.toLowerCase();
  const explorerUrl = resolveExplorerUrl(op.network, txHash);

  let lookup: EvmReceiptLookupResult | null = null;
  try {
    if (adapters?.fetchEvmReceipt) {
      lookup = await adapters.fetchEvmReceipt({ network: op.network, txHash });
    } else {
      const env = op.network === "unichain-mainnet" ? "unichain-mainnet" : "unichain-sepolia";
      const client = createEvmPublicClient(env);
      let receipt: Awaited<ReturnType<PublicClient["getTransactionReceipt"]>> | null = null;
      try {
        receipt = await client.getTransactionReceipt({ hash: txHash as `0x${string}` });
      } catch (err) {
        if (
          err instanceof TransactionReceiptNotFoundError ||
          (err instanceof Error && err.name === "TransactionReceiptNotFoundError")
        ) {
          receipt = null;
        } else {
          throw err;
        }
      }
      const currentBlockNumber = await client.getBlockNumber();
      lookup = {
        receipt: receipt
          ? {
              status: receipt.status,
              transactionHash: receipt.transactionHash,
              blockNumber: receipt.blockNumber,
              from: receipt.from,
              to: receipt.to,
              gasUsed: receipt.gasUsed,
              effectiveGasPrice: receipt.effectiveGasPrice ?? null,
              logs: receipt.logs.map((l) => ({
                address: l.address,
                topics: [...l.topics],
                data: l.data,
              })),
            }
          : null,
        currentBlockNumber,
      };
    }
  } catch (err) {
    return {
      proof: {
        verified: false,
        stageStatus: "reconciliation_required",
        checks: [
          {
            check: "rpc_reachability",
            passed: false,
            detail: `RPC error while querying EVM receipt: ${isErrorLikeTransportFailure(err)}`,
          },
        ],
        evidence: {
          network: op.network,
          protocol: op.protocol,
          txReference: txHash,
          explorerUrl,
          sender: null,
          recipient: null,
          contractAddressOrId: null,
          inputAssetId: op.inputAssetId,
          actualInputAmount: null,
          outputAssetId: op.outputAssetId,
          actualOutputAmount: null,
          feeAssetId: "ETH",
          actualFeeAmount: null,
          blockOrConsensusRef: null,
          confirmations: 0,
          reorgSafe: false,
        },
        verifiedAt: verifiedAtIso,
        reason: pastTimeout
          ? "EVM RPC unreachable past timeout; tx preserved in reconciliation_required — manual intervention required."
          : "EVM RPC error/timeout; outcome unknown (never assumed failed) and capital kept in_flight.",
      },
      nextStatus: "reconciliation_required",
      manualInterventionRequired: pastTimeout,
      pastTimeout,
    };
  }

  if (!lookup || !lookup.receipt) {
    return {
      proof: {
        verified: false,
        stageStatus: "reconciliation_required",
        checks: [
          {
            check: "receipt_present",
            passed: false,
            detail: `Transaction receipt is null on ${op.network} (pending or unknown outcome).`,
          },
        ],
        evidence: {
          network: op.network,
          protocol: op.protocol,
          txReference: txHash,
          explorerUrl,
          sender: null,
          recipient: null,
          contractAddressOrId: null,
          inputAssetId: op.inputAssetId,
          actualInputAmount: null,
          outputAssetId: op.outputAssetId,
          actualOutputAmount: null,
          feeAssetId: "ETH",
          actualFeeAmount: null,
          blockOrConsensusRef: null,
          confirmations: 0,
          reorgSafe: false,
        },
        verifiedAt: verifiedAtIso,
        reason: pastTimeout
          ? "EVM receipt remained null past timeout; preserved txReference and requesting manual intervention."
          : "EVM receipt is null (unknown outcome); moved to reconciliation_required with capital kept in_flight.",
      },
      nextStatus: "reconciliation_required",
      manualInterventionRequired: pastTimeout,
      pastTimeout,
    };
  }

  const receipt = lookup.receipt;
  const txBlock = bigIntOrZero(receipt.blockNumber);
  const currentBlock =
    lookup.currentBlockNumber !== null && lookup.currentBlockNumber !== undefined
      ? bigIntOrZero(lookup.currentBlockNumber)
      : null;
  const confirmations =
    currentBlock !== null && currentBlock >= txBlock ? Number(currentBlock - txBlock + ONE) : 0;
  const reorgSafe = confirmations >= minEvmConfirmations;

  const gasUsed = bigIntOrZero(receipt.gasUsed);
  const gasPrice = receipt.effectiveGasPrice ? bigIntOrZero(receipt.effectiveGasPrice) : null;
  const feeWei = gasPrice !== null ? (gasUsed * gasPrice).toString() : null;
  const fromAddr = receipt.from.toLowerCase();
  const toAddr = receipt.to ? receipt.to.toLowerCase() : null;
  const isReverted =
    receipt.status === "reverted" ||
    receipt.status === 0 ||
    receipt.status === "0" ||
    receipt.status === "0x0";

  const expectedSender = (
    strOrNull(settleSpec.sender) ??
    strOrNull(effects.sender) ??
    strOrNull(ctx.authScope.signerAccount) ??
    ctx.walletAddress
  )?.toLowerCase() ?? null;
  const expectedRecipient = (
    strOrNull(settleSpec.recipient) ??
    strOrNull(effects.recipient) ??
    strOrNull(ctx.authScope.recipient) ??
    expectedSender
  )?.toLowerCase() ?? null;

  const decoded = decodeEvmReceiptLogs(receipt.logs);

  if (isReverted) {
    if (!reorgSafe) {
      return {
        proof: {
          verified: false,
          stageStatus: "included",
          checks: [
            {
              check: "confirmation_depth",
              passed: false,
              detail: `Reverted receipt has ${confirmations} confirmation(s); waiting for >= ${minEvmConfirmations} before finality.`,
            },
          ],
          evidence: {
            network: op.network,
            protocol: op.protocol,
            txReference: txHash,
            explorerUrl,
            sender: fromAddr,
            recipient: expectedRecipient,
            contractAddressOrId: toAddr,
            inputAssetId: op.inputAssetId,
            actualInputAmount: ZERO.toString(),
            outputAssetId: op.outputAssetId,
            actualOutputAmount: ZERO.toString(),
            feeAssetId: "ETH",
            actualFeeAmount: feeWei,
            blockOrConsensusRef: txBlock.toString(),
            confirmations,
            reorgSafe: false,
          },
          verifiedAt: verifiedAtIso,
          reason: `Transaction reverted in block ${txBlock} with ${confirmations}/${minEvmConfirmations} confirmations; awaiting finality depth.`,
        },
        nextStatus: "confirming",
        manualInterventionRequired: pastTimeout,
        pastTimeout,
      };
    }

    return {
      proof: {
        verified: false,
        stageStatus: "failed",
        checks: [{ check: "execution_status", passed: false, detail: "EVM transaction reverted with final confirmation depth." }],
        evidence: {
          network: op.network,
          protocol: op.protocol,
          txReference: txHash,
          explorerUrl,
          sender: fromAddr,
          recipient: expectedRecipient,
          contractAddressOrId: toAddr,
          inputAssetId: op.inputAssetId,
          actualInputAmount: ZERO.toString(),
          outputAssetId: op.outputAssetId,
          actualOutputAmount: ZERO.toString(),
          feeAssetId: "ETH",
          actualFeeAmount: feeWei,
          blockOrConsensusRef: txBlock.toString(),
          confirmations,
          reorgSafe: true,
        },
        verifiedAt: verifiedAtIso,
        reason: "EVM transaction reverted on-chain after reorg-safe confirmation depth.",
      },
      nextStatus: "failed",
      manualInterventionRequired: false,
      pastTimeout,
    };
  }

  // Receipt status succeeded; gate finality on minEvmConfirmations BEFORE checking logs/settlement!
  const checks: SettlementProof["checks"] = [
    { check: "execution_status", passed: true, detail: "EVM transaction receipt status = success." },
    {
      check: "confirmation_depth",
      passed: reorgSafe,
      detail: reorgSafe
        ? `Confirmed at depth ${confirmations} (>= required ${minEvmConfirmations} confirmations).`
        : `Only ${confirmations} confirmation(s) observed; requires >= ${minEvmConfirmations} confirmations for reorg safety.`,
    },
  ];

  const senderOk = !expectedSender || fromAddr === expectedSender;
  checks.push({
    check: "sender",
    passed: senderOk,
    detail: senderOk
      ? `Confirmed EVM sender ${fromAddr}.`
      : `Transaction sender ${fromAddr} does not match expected ${expectedSender}.`,
  });

  let actualInputAmount: BaseUnits | null = null;
  let actualOutputAmount: BaseUnits | null = null;
  let discoveredGuid: string | null = null;

  if (op.kind === "allowance-approval") {
    const expectedToken = op.inputAssetId.toLowerCase();
    const expectedSpender = (
      strOrNull(settleSpec.spender) ??
      strOrNull(effects.spender) ??
      strOrNull(effects.router)
    )?.toLowerCase() ?? null;
    const minApproval = BigInt(op.inputAmount);
    const tokenOk = !expectedToken.startsWith("0x") || toAddr === expectedToken;
    checks.push({
      check: "token_contract",
      passed: tokenOk,
      detail: tokenOk ? `Approved token contract ${toAddr}.` : `Target ${toAddr} does not match token ${expectedToken}.`,
    });

    const matchingApprovals = decoded.approvals.filter(
      (a) =>
        (!expectedToken.startsWith("0x") || a.token === expectedToken) &&
        (!expectedSender || a.owner === expectedSender) &&
        (!expectedSpender || a.spender === expectedSpender)
    );
    const maxApproved = matchingApprovals.reduce((m, a) => (a.value > m ? a.value : m), ZERO);
    const approvalOk = matchingApprovals.length > 0 && maxApproved >= minApproval;
    checks.push({
      check: "approval_log",
      passed: approvalOk,
      detail: approvalOk
        ? `Decoded Approval log granting ${maxApproved} (>= ${minApproval}) to ${expectedSpender ?? matchingApprovals[0].spender}.`
        : `Missing expected Approval log for spender ${expectedSpender ?? "any"} >= ${minApproval}.`,
    });
    actualInputAmount = ZERO.toString();
    actualOutputAmount = null;
  } else if (op.kind === "cross-chain-transfer") {
    const defaultOft =
      op.network === "unichain-mainnet" ? USDT0_CONTRACTS.mainnet.unichain.oft.toLowerCase() : null;
    const expectedOft = (
      strOrNull(settleSpec.contract) ??
      strOrNull(settleSpec.oft) ??
      strOrNull(effects.oft) ??
      strOrNull(effects.contract) ??
      defaultOft
    )?.toLowerCase() ?? null;

    const oftContractOk = !expectedOft || toAddr === expectedOft;
    checks.push({
      check: "oft_contract",
      passed: oftContractOk,
      detail: oftContractOk ? `Executed against OFT contract ${toAddr}.` : `Target ${toAddr} != expected OFT ${expectedOft}.`,
    });

    const oftEvent = decoded.oftSents.find((e) => !expectedOft || e.oft === expectedOft) ?? decoded.oftSents[0];
    const expectedDstEid = Number(settleSpec.dstEid ?? effects.dstEid ?? USDT0_CONTRACTS.mainnet.hedera.eid);
    const eidOk = !oftEvent || !Number.isFinite(expectedDstEid) || expectedDstEid <= 0 || oftEvent.dstEid === expectedDstEid;
    const maxIn = BigInt(parseExactOptionalBaseUnits(settleSpec.maxInputAmount) ?? op.inputAmount);
    const minOut = op.minOutputAmount ? BigInt(op.minOutputAmount) : ZERO;
    const amountsOk =
      Boolean(oftEvent) &&
      oftEvent!.amountSentLD > ZERO &&
      oftEvent!.amountSentLD <= maxIn &&
      oftEvent!.amountReceivedLD >= minOut;

    if (oftEvent) {
      discoveredGuid = oftEvent.guid;
      actualInputAmount = oftEvent.amountSentLD.toString();
      actualOutputAmount = oftEvent.amountReceivedLD.toString();
    }

    checks.push({
      check: "oft_sent_log",
      passed: Boolean(oftEvent) && eidOk && amountsOk,
      detail: oftEvent && eidOk && amountsOk
        ? `Decoded OFTSent guid=${oftEvent.guid} dstEid=${oftEvent.dstEid} sent=${oftEvent.amountSentLD} receivedLD=${oftEvent.amountReceivedLD}.`
        : !oftEvent
          ? "Missing OFTSent event log on Unichain transaction receipt."
          : !eidOk
            ? `OFTSent dstEid ${oftEvent.dstEid} != expected ${expectedDstEid}.`
            : `OFTSent amounts (${oftEvent.amountSentLD} -> ${oftEvent.amountReceivedLD}) violate bounds [<= ${maxIn}, >= ${minOut}].`,
    });
  } else {
    // uniswap-swap
    const env = op.network === "unichain-mainnet" ? "unichain-mainnet" : "unichain-sepolia";
    const contracts = UNICHAIN_PROTOCOL_CONTRACTS[env];
    const explicitRouter = (strOrNull(settleSpec.router) ?? strOrNull(effects.router))?.toLowerCase() ?? null;
    const allowedRouters = explicitRouter
      ? [explicitRouter]
      : [contracts.swapRouter02.toLowerCase(), contracts.universalRouter.toLowerCase()];
    const routerOk = Boolean(toAddr && allowedRouters.includes(toAddr));
    checks.push({
      check: "router",
      passed: routerOk,
      detail: routerOk ? `Executed against authorized Uniswap router ${toAddr}.` : `Target ${toAddr ?? "null"} not in allowed routers.`,
    });

    const hasSwapAndTransfer = decoded.swaps.length > 0 && decoded.transfers.length > 0;
    checks.push({
      check: "swap_and_transfer_logs",
      passed: hasSwapAndTransfer,
      detail: hasSwapAndTransfer
        ? `Decoded ${decoded.swaps.length} Swap log(s) and ${decoded.transfers.length} Transfer log(s).`
        : "Missing expected Uniswap Swap and ERC-20 Transfer logs.",
    });

    if (op.inputAssetId.toLowerCase().startsWith("0x") && expectedSender) {
      const inSum = decoded.transfers
        .filter((l) => l.token === op.inputAssetId.toLowerCase() && l.from === expectedSender)
        .reduce((s, l) => s + l.value, ZERO);
      actualInputAmount = inSum.toString();
      const maxIn = BigInt(parseExactOptionalBaseUnits(settleSpec.maxInputAmount) ?? op.inputAmount);
      const inOk = inSum > ZERO && inSum <= maxIn;
      checks.push({
        check: "input_amount",
        passed: inOk,
        detail: inOk ? `Spent ${inSum} <= max ${maxIn}.` : `Input transfer ${inSum} violates (0, ${maxIn}].`,
      });
    }

    if (op.outputAssetId && op.outputAssetId.toLowerCase().startsWith("0x") && expectedRecipient) {
      const outSum = decoded.transfers
        .filter((l) => l.token === op.outputAssetId!.toLowerCase() && l.to === expectedRecipient)
        .reduce((s, l) => s + l.value, ZERO);
      actualOutputAmount = outSum.toString();
      const minOut = op.minOutputAmount ? BigInt(op.minOutputAmount) : ONE;
      const outOk = outSum > ZERO && outSum >= minOut;
      checks.push({
        check: "output_amount",
        passed: outOk,
        detail: outOk
          ? `Recipient ${expectedRecipient} received ${outSum} >= min ${minOut}.`
          : `Recipient ${expectedRecipient} received ${outSum} < min ${minOut}.`,
      });
    }
  }

  const evidence: TransactionReferenceEvidence = {
    network: op.network,
    protocol: op.protocol,
    txReference: txHash,
    explorerUrl,
    sender: fromAddr,
    recipient: expectedRecipient,
    contractAddressOrId: toAddr,
    inputAssetId: op.inputAssetId,
    actualInputAmount,
    outputAssetId: op.outputAssetId,
    actualOutputAmount,
    feeAssetId: "ETH",
    actualFeeAmount: feeWei,
    blockOrConsensusRef: txBlock.toString(),
    confirmations,
    reorgSafe,
  };

  if (!reorgSafe) {
    return {
      proof: {
        verified: false,
        stageStatus: "included",
        checks,
        evidence,
        verifiedAt: verifiedAtIso,
        reason: `Transaction ${txHash} is included (${confirmations}/${minEvmConfirmations} confirmations) and awaiting reorg-safe confirmation depth.`,
      },
      nextStatus: "confirming",
      manualInterventionRequired: pastTimeout,
      pastTimeout,
      discoveredGuid,
    };
  }

  const allPassed = checks.every((c) => c.passed);
  if (allPassed) {
    return {
      proof: {
        verified: true,
        stageStatus: "confirmed_final",
        checks,
        evidence,
        verifiedAt: verifiedAtIso,
        reason: `EVM transaction ${txHash} confirmed_final at depth ${confirmations} (>= ${minEvmConfirmations}).`,
      },
      nextStatus: "confirmed",
      manualInterventionRequired: false,
      pastTimeout,
      discoveredGuid,
    };
  }

  return {
    proof: {
      verified: false,
      stageStatus: "reconciliation_required",
      checks,
      evidence,
      verifiedAt: verifiedAtIso,
      reason: `EVM receipt succeeded at depth ${confirmations}, but log/bound checks failed (${checks
        .filter((c) => !c.passed)
        .map((c) => c.check)
        .join(", ")}).`,
    },
    nextStatus: "reconciliation_required",
    manualInterventionRequired: true,
    pastTimeout,
    discoveredGuid,
  };
}

async function verifyHederaOperation(
  ctx: LoadedOperationContext,
  verifiedAtIso: string,
  adapters?: ReconcileAdapters
): Promise<ReconcileDecision> {
  const op = ctx.operation;
  const txRef = ctx.effectiveTxRef;
  const settleSpec = asObj(op.settlementVerification);
  const effects = asObj(op.expectedEffects);
  const nowMs = Date.parse(verifiedAtIso);
  const expiryMs = resolveOperationExpiryMs(op, ctx.plan);
  const pastTimeout = expiryMs !== null && nowMs > expiryMs;

  if (!txRef) {
    if (["submitting", "submitted", "confirming", "reconciliation_required"].includes(op.status)) {
      return {
        proof: {
          verified: false,
          stageStatus: "reconciliation_required",
          checks: [
            {
              check: "tx_reference",
              passed: false,
              detail: "Missing Hedera transaction ID after submission/crash window; duplicate submission blocked.",
            },
          ],
          evidence: null,
          verifiedAt: verifiedAtIso,
          reason: pastTimeout
            ? "Missing Hedera transaction ID past timeout; manual intervention required."
            : "Missing Hedera transaction ID after submission; reconciliation required.",
        },
        nextStatus: "reconciliation_required",
        manualInterventionRequired: pastTimeout,
        pastTimeout,
      };
    }
    return {
      proof: {
        verified: false,
        stageStatus: "pending",
        checks: [{ check: "tx_reference", passed: false, detail: "Operation has not been submitted yet." }],
        evidence: null,
        verifiedAt: verifiedAtIso,
        reason: "Operation has not been submitted; no Hedera transaction ID to reconcile.",
      },
      nextStatus: op.status,
      manualInterventionRequired: false,
      pastTimeout,
    };
  }

  const parsed = normalizeHederaTxId(txRef);
  if (!parsed) {
    return {
      proof: {
        verified: false,
        stageStatus: "reconciliation_required",
        checks: [{ check: "tx_reference", passed: false, detail: `Malformed Hedera transaction ID: ${txRef}` }],
        evidence: null,
        verifiedAt: verifiedAtIso,
        reason: "Malformed Hedera transaction ID; manual intervention required.",
      },
      nextStatus: "reconciliation_required",
      manualInterventionRequired: true,
      pastTimeout,
    };
  }

  const expectedSender =
    strOrNull(settleSpec.sender) ??
    strOrNull(effects.sender) ??
    strOrNull(ctx.authScope.signerAccount) ??
    ctx.walletAddress ??
    parsed.payerAccountId;

  const authBinding = asObj(ctx.authScope.binding);
  const expectedRecipient =
    strOrNull(settleSpec.recipient) ??
    strOrNull(effects.recipient) ??
    strOrNull(authBinding.recipient) ??
    strOrNull(ctx.authScope.recipient) ??
    (op.kind === "settlement-transfer" || op.kind === "local-swap"
      ? ctx.objective.destinationAccountId
      : ctx.walletAddress ?? ctx.objective.destinationAccountId);

  const isSwap = op.kind === "local-swap" || op.kind === "saucerswap-v2-swap";
  const net = hederaNet(op.network);
  const defaultRouter =
    op.kind === "saucerswap-v2-swap"
      ? op.network === "hedera-mainnet"
        ? SAUCERSWAP_V2_MAINNET.swapRouter
        : null
      : op.kind === "local-swap"
        ? SAUCERSWAP[net].router
        : null;
  const authContracts = Array.isArray(ctx.authScope.approvedContracts)
    ? (ctx.authScope.approvedContracts as unknown[]).filter((c): c is string => typeof c === "string")
    : [];
  const expectedRouter =
    strOrNull(settleSpec.router) ??
    strOrNull(settleSpec.contract) ??
    strOrNull(effects.router) ??
    strOrNull(effects.contractId) ??
    authContracts[0] ??
    defaultRouter;

  const maxInputStr =
    parseExactOptionalBaseUnits(settleSpec.maxInputAmount) ??
    parseExactOptionalBaseUnits(effects.maxInputAmount) ??
    op.inputAmount;
  const minOutStr =
    parseExactOptionalBaseUnits(op.minOutputAmount) ??
    parseExactOptionalBaseUnits(settleSpec.minOutputAmount) ??
    parseExactOptionalBaseUnits(effects.minOutputAmount) ??
    parseExactOptionalBaseUnits(op.expectedOutputAmount);
  const maxFeeTinybarsStr =
    parseExactOptionalBaseUnits(settleSpec.maxTransactionFeeTinybars) ??
    parseExactOptionalBaseUnits(settleSpec.maxFeeTinybars) ??
    parseExactOptionalBaseUnits(effects.maxTransactionFee) ??
    parseExactOptionalBaseUnits(effects.maxFeeTinybars);

  let lookup: HederaTxLookupResult | null = null;
  try {
    if (adapters?.fetchHederaTx) {
      lookup = await adapters.fetchHederaTx({
        network: op.network,
        transactionId: parsed.sdkId,
        sender: expectedSender,
        recipient: expectedRecipient,
      });
    } else {
      lookup = await fetchLiveHederaTx(
        op.network,
        parsed.sdkId,
        parsed.mirrorId,
        expectedSender,
        expectedRecipient,
        isSwap
      );
    }
  } catch (err) {
    return {
      proof: {
        verified: false,
        stageStatus: "reconciliation_required",
        checks: [
          {
            check: "mirror_reachability",
            passed: false,
            detail: `Hedera Mirror Node transport error: ${isErrorLikeTransportFailure(err)}`,
          },
        ],
        evidence: {
          network: op.network,
          protocol: op.protocol,
          txReference: parsed.sdkId,
          explorerUrl: hashscan(net, parsed.sdkId),
          sender: expectedSender,
          recipient: expectedRecipient,
          contractAddressOrId: expectedRouter,
          inputAssetId: op.inputAssetId,
          actualInputAmount: null,
          outputAssetId: op.outputAssetId,
          actualOutputAmount: null,
          feeAssetId: "HBAR",
          actualFeeAmount: null,
          blockOrConsensusRef: null,
          confirmations: 0,
          reorgSafe: false,
        },
        verifiedAt: verifiedAtIso,
        reason: pastTimeout
          ? "Hedera Mirror Node unreachable past timeout; manual intervention required."
          : "Hedera Mirror Node unreachable; outcome unknown (never assumed failed) and capital kept in_flight.",
      },
      nextStatus: "reconciliation_required",
      manualInterventionRequired: pastTimeout,
      pastTimeout,
    };
  }

  const proof = evaluateHederaTransactionProof({
    network: op.network,
    protocol: op.protocol,
    kind: op.kind,
    txId: parsed.sdkId,
    lookup,
    expectedSender,
    expectedRecipient,
    expectedRouter,
    inputAssetId: op.inputAssetId,
    outputAssetId: op.outputAssetId,
    maxInputAmount: BigInt(maxInputStr),
    minOutputAmount: minOutStr !== null ? BigInt(minOutStr) : null,
    maxFeeTinybars: maxFeeTinybarsStr !== null ? BigInt(maxFeeTinybarsStr) : null,
    verifiedAtIso,
    requireContractRouter: isSwap,
  });

  if (proof.verified) {
    return {
      proof,
      nextStatus: "confirmed",
      manualInterventionRequired: false,
      pastTimeout,
    };
  }
  if (proof.stageStatus === "failed") {
    return {
      proof,
      nextStatus: "failed",
      manualInterventionRequired: false,
      pastTimeout,
    };
  }
  const manual =
    pastTimeout || (Boolean(lookup && lookup.found !== false && lookup.transactions?.length) && !proof.verified);
  return {
    proof: {
      ...proof,
      reason:
        pastTimeout && !proof.reason.toLowerCase().includes("manual intervention")
          ? `${proof.reason} Past timeout — manual intervention required.`
          : proof.reason,
    },
    nextStatus: "reconciliation_required",
    manualInterventionRequired: manual,
    pastTimeout,
  };
}

async function verifyBridgeDestinationOperation(
  ctx: LoadedOperationContext,
  verifiedAtIso: string,
  adapters?: ReconcileAdapters
): Promise<ReconcileDecision> {
  const op = ctx.operation;
  const settleSpec = asObj(op.settlementVerification);
  const effects = asObj(op.expectedEffects);
  const nowMs = Date.parse(verifiedAtIso);
  const expiryMs = resolveOperationExpiryMs(op, ctx.plan);
  const pastTimeout = expiryMs !== null && nowMs > expiryMs;

  const expectedRecipient =
    strOrNull(settleSpec.recipient) ??
    strOrNull(effects.recipient) ??
    ctx.crossChainTransfer?.recipientAddress ??
    ctx.objective.destinationAccountId;
  const expectedTokenId =
    op.outputAssetId ??
    strOrNull(settleSpec.tokenId) ??
    strOrNull(effects.tokenId) ??
    ctx.crossChainTransfer?.destinationToken ??
    USDT0_CONTRACTS.mainnet.hedera.tokenId;
  const expectedGuid =
    strOrNull(settleSpec.guid) ??
    strOrNull(effects.guid) ??
    ctx.crossChainTransfer?.lzGuid ??
    (ctx.effectiveTxRef && EVM_TX_HASH_RE.test(ctx.effectiveTxRef) ? ctx.effectiveTxRef.toLowerCase() : null);
  const minOut = BigInt(
    parseExactOptionalBaseUnits(op.minOutputAmount) ??
      parseExactOptionalBaseUnits(settleSpec.minOutputAmount) ??
      ctx.crossChainTransfer?.minAmountOut ??
      op.inputAmount
  );

  let delivery: BridgeDeliveryLookupResult | null = null;
  try {
    if (adapters?.fetchBridgeDelivery) {
      delivery = await adapters.fetchBridgeDelivery({
        network: op.network,
        transferId: op.crossChainTransferId,
        txReference: ctx.effectiveTxRef,
        guid: expectedGuid,
        recipient: expectedRecipient,
        expectedTokenId,
        minAmountOut: minOut.toString(),
      });
    } else {
      const net = hederaNet(op.network);
      const destTxCandidate =
        (ctx.effectiveTxRef && normalizeHederaTxId(ctx.effectiveTxRef) ? ctx.effectiveTxRef : null) ??
        ctx.crossChainTransfer?.destinationTxId ??
        null;
      if (destTxCandidate) {
        const parsed = normalizeHederaTxId(destTxCandidate);
        if (parsed) {
          const res = await mirror<{ transactions?: HederaMirrorTransaction[] }>(
            net,
            `/api/v1/transactions/${parsed.mirrorId}`
          );
          const txs = res?.transactions ?? [];
          if (txs.length > 0) {
            const parent = txs.find((t) => String(t.nonce ?? "0") === "0") ?? txs[0];
            if (parent.result && parent.result !== "SUCCESS") {
              delivery = {
                found: true,
                reverted: true,
                arrived: false,
                destinationTxId: parsed.sdkId,
                consensusTimestamp: parent.consensus_timestamp ?? null,
                reason: `Destination Hedera tx ${parsed.sdkId} failed with ${parent.result}.`,
              };
            } else if (parent.result === "SUCCESS") {
              const delivered = txs
                .flatMap((t) => t.token_transfers ?? [])
                .filter((tt) => tt.token_id === expectedTokenId && tt.account === expectedRecipient)
                .reduce((sum, tt) => sum + bigIntOrZero(tt.amount), ZERO);
              delivery = {
                found: true,
                arrived: delivered >= minOut,
                destinationTxId: parsed.sdkId,
                consensusTimestamp: parent.consensus_timestamp ?? null,
                recipient: expectedRecipient,
                tokenId: expectedTokenId,
                deliveredAmount: delivered.toString(),
                feeAmount: parent.charged_tx_fee ? String(parent.charged_tx_fee) : null,
                feeAssetId: "HBAR",
              };
            }
          }
        }
      } else if (isValidHederaAccountId(expectedRecipient)) {
        const feed = await mirror<{ transactions?: HederaMirrorTransaction[] }>(
          net,
          `/api/v1/accounts/${expectedRecipient}/transactions?limit=15&order=desc`
        );
        const createdMs = Date.parse(op.createdAt);
        for (const item of feed?.transactions ?? []) {
          if (item.result !== "SUCCESS") continue;
          const consensusMs = item.consensus_timestamp ? Number(item.consensus_timestamp) * 1000 : 0;
          if (Number.isFinite(createdMs) && consensusMs > 0 && consensusMs + 5_000 < createdMs) continue;
          const arrivedAmt = (item.token_transfers ?? [])
            .filter((tt) => tt.token_id === expectedTokenId && tt.account === expectedRecipient)
            .reduce((sum, tt) => sum + bigIntOrZero(tt.amount), ZERO);
          if (arrivedAmt >= minOut) {
            delivery = {
              found: true,
              arrived: true,
              destinationTxId: item.transaction_id ?? null,
              consensusTimestamp: item.consensus_timestamp ?? null,
              recipient: expectedRecipient,
              tokenId: expectedTokenId,
              deliveredAmount: arrivedAmt.toString(),
            };
            break;
          }
        }
      }
    }
  } catch (err) {
    return {
      proof: {
        verified: false,
        stageStatus: "reconciliation_required",
        checks: [
          {
            check: "bridge_reachability",
            passed: false,
            detail: `Bridge/Mirror lookup error: ${isErrorLikeTransportFailure(err)}`,
          },
        ],
        evidence: null,
        verifiedAt: verifiedAtIso,
        reason: pastTimeout
          ? "Bridge delivery verification unreachable past timeout; manual intervention required."
          : "Bridge delivery verification unavailable; keeping capital in_flight.",
      },
      nextStatus: "reconciliation_required",
      manualInterventionRequired: pastTimeout,
      pastTimeout,
    };
  }

  if (!delivery || !delivery.found) {
    return {
      proof: {
        verified: false,
        stageStatus: "reconciliation_required",
        checks: [
          {
            check: "bridge_arrival",
            passed: false,
            detail: `Destination ${expectedTokenId} arrival at ${expectedRecipient} not yet observed.`,
          },
        ],
        evidence: null,
        verifiedAt: verifiedAtIso,
        reason: pastTimeout
          ? "Cross-chain bridge arrival not observed past timeout; manual intervention required."
          : "Cross-chain bridge delivery still in flight; reconciliation required.",
      },
      nextStatus: "reconciliation_required",
      manualInterventionRequired: pastTimeout,
      pastTimeout,
    };
  }

  if (delivery.reverted || delivery.sourceReverted) {
    return {
      proof: {
        verified: false,
        stageStatus: "failed",
        checks: [
          {
            check: "bridge_delivery_status",
            passed: false,
            detail: delivery.reason ?? "Bridge delivery reported reverted on destination.",
          },
        ],
        evidence: null,
        verifiedAt: verifiedAtIso,
        reason: delivery.reason ?? "Bridge delivery failed/reverted.",
      },
      nextStatus: "failed",
      manualInterventionRequired: false,
      pastTimeout,
    };
  }

  const deliveredAmt = bigIntOrZero(delivery.deliveredAmount ?? "0");
  const recipientOk = !delivery.recipient || delivery.recipient === expectedRecipient;
  const tokenOk = !delivery.tokenId || delivery.tokenId === expectedTokenId;
  const guidOk = !expectedGuid || !delivery.guid || delivery.guid.toLowerCase() === expectedGuid.toLowerCase();
  const amountOk = Boolean(delivery.arrived) && deliveredAmt > ZERO && deliveredAmt >= minOut;

  const checks: SettlementProof["checks"] = [
    {
      check: "bridge_arrival",
      passed: amountOk,
      detail: amountOk
        ? `Delivered ${deliveredAmt} of ${expectedTokenId} (>= min ${minOut}).`
        : `Delivered amount ${deliveredAmt} did not meet min ${minOut} or arrival unconfirmed.`,
    },
    {
      check: "recipient",
      passed: recipientOk,
      detail: recipientOk
        ? `Destination recipient matches ${expectedRecipient}.`
        : `Delivered recipient ${delivery.recipient} != expected ${expectedRecipient}.`,
    },
    {
      check: "token",
      passed: tokenOk,
      detail: tokenOk
        ? `Destination token matches ${expectedTokenId}.`
        : `Delivered token ${delivery.tokenId} != expected ${expectedTokenId}.`,
    },
    {
      check: "guid",
      passed: guidOk,
      detail: guidOk
        ? `OFT GUID ${delivery.guid ?? expectedGuid ?? "verified"} matched.`
        : `OFT GUID ${delivery.guid} != expected ${expectedGuid}.`,
    },
  ];

  const verified = checks.every((c) => c.passed);
  const destTxRef = delivery.destinationTxId ?? ctx.effectiveTxRef ?? expectedGuid ?? "";
  return {
    proof: {
      verified,
      stageStatus: verified ? "settlement_verified" : "reconciliation_required",
      checks,
      evidence: {
        network: op.network,
        protocol: op.protocol,
        txReference: destTxRef,
        explorerUrl: resolveExplorerUrl(op.network, destTxRef),
        sender: null,
        recipient: expectedRecipient,
        contractAddressOrId: expectedGuid,
        inputAssetId: op.inputAssetId,
        actualInputAmount: op.inputAmount,
        outputAssetId: expectedTokenId,
        actualOutputAmount: deliveredAmt.toString(),
        feeAssetId: delivery.feeAssetId ?? null,
        actualFeeAmount: delivery.feeAmount ?? null,
        blockOrConsensusRef: delivery.consensusTimestamp ?? null,
        confirmations: verified ? 1 : 0,
        reorgSafe: verified,
      },
      verifiedAt: verifiedAtIso,
      reason: verified
        ? `Bridge delivery verified on ${op.network} for recipient ${expectedRecipient} (${deliveredAmt} ${expectedTokenId}).`
        : "Bridge delivery mismatch detected; manual intervention required.",
    },
    nextStatus: verified ? "confirmed" : "reconciliation_required",
    manualInterventionRequired: !verified,
    pastTimeout,
    discoveredGuid: delivery.guid ?? expectedGuid,
    discoveredDestTxId: delivery.destinationTxId ?? null,
  };
}

async function verifyX402Operation(
  ctx: LoadedOperationContext,
  verifiedAtIso: string,
  adapters?: ReconcileAdapters
): Promise<ReconcileDecision> {
  const op = ctx.operation;
  const settleSpec = asObj(op.settlementVerification);
  const effects = asObj(op.expectedEffects);
  const nowMs = Date.parse(verifiedAtIso);
  const expiryMs = resolveOperationExpiryMs(op, ctx.plan);
  const pastTimeout = expiryMs !== null && nowMs > expiryMs;

  const paymentId = strOrNull(settleSpec.paymentId) ?? strOrNull(effects.paymentId) ?? ctx.x402Payment?.id ?? null;
  const expectedPayTo = (
    strOrNull(settleSpec.payTo) ??
    strOrNull(effects.payTo) ??
    ctx.x402Payment?.payTo
  )?.toLowerCase() ?? null;
  const maxAmount = BigInt(op.inputAmount);

  let receipt: X402ReceiptVerificationResult | null = null;
  try {
    if (adapters?.verifyX402Receipt) {
      receipt = await adapters.verifyX402Receipt({
        paymentId,
        txReference: ctx.effectiveTxRef,
        expectedPayTo,
        expectedAmount: op.inputAmount,
        expectedAsset: op.inputAssetId,
      });
    } else if (ctx.x402Payment) {
      const p = ctx.x402Payment;
      const respTx = strOrNull(p.paymentResponse?.transaction);
      const txHash = p.txHash ?? respTx ?? ctx.effectiveTxRef;
      const respSuccess = p.paymentResponse?.success !== false;
      if (p.status === "settled" && p.evidenceId && respSuccess && txHash) {
        receipt = {
          verified: true,
          status: "settled",
          txHash,
          payTo: p.payTo,
          amount: p.amount,
          asset: p.asset,
          network: p.network,
          evidenceId: p.evidenceId,
          settledAt: p.updatedAt,
          reason: `x402 payment ${p.id} settled with persisted evidence ${p.evidenceId}.`,
        };
      } else if (p.status === "failed" || p.status === "cancelled") {
        receipt = {
          verified: false,
          status: "failed",
          txHash,
          payTo: p.payTo,
          amount: p.amount,
          asset: p.asset,
          network: p.network,
          evidenceId: p.evidenceId,
          reason: `x402 payment ${p.id} is in terminal status '${p.status}'.`,
        };
      } else {
        receipt = {
          verified: false,
          status: p.status === "uncertain" ? "uncertain" : "pending",
          txHash,
          payTo: p.payTo,
          amount: p.amount,
          asset: p.asset,
          network: p.network,
          evidenceId: p.evidenceId,
          reason: `x402 payment ${p.id} is in status '${p.status}'; settlement not finalized.`,
        };
      }
    }
  } catch (err) {
    return {
      proof: {
        verified: false,
        stageStatus: "reconciliation_required",
        checks: [
          {
            check: "x402_reachability",
            passed: false,
            detail: `x402 receipt verification error: ${isErrorLikeTransportFailure(err)}`,
          },
        ],
        evidence: null,
        verifiedAt: verifiedAtIso,
        reason: "x402 verification endpoint unreachable; reconciliation required.",
      },
      nextStatus: "reconciliation_required",
      manualInterventionRequired: pastTimeout,
      pastTimeout,
    };
  }

  if (!receipt) {
    return {
      proof: {
        verified: false,
        stageStatus: "reconciliation_required",
        checks: [{ check: "x402_record", passed: false, detail: "No x402 payment receipt found." }],
        evidence: null,
        verifiedAt: verifiedAtIso,
        reason: "x402 payment receipt missing; reconciliation required.",
      },
      nextStatus: "reconciliation_required",
      manualInterventionRequired: pastTimeout,
      pastTimeout,
    };
  }

  if (receipt.status === "failed") {
    return {
      proof: {
        verified: false,
        stageStatus: "failed",
        checks: [{ check: "x402_status", passed: false, detail: receipt.reason }],
        evidence: null,
        verifiedAt: verifiedAtIso,
        reason: receipt.reason,
      },
      nextStatus: "failed",
      manualInterventionRequired: false,
      pastTimeout,
    };
  }

  const paidAmt = bigIntOrZero(receipt.amount ?? op.inputAmount);
  const payToOk = !expectedPayTo || !receipt.payTo || receipt.payTo.toLowerCase() === expectedPayTo;
  const amountOk = paidAmt > ZERO && paidAmt <= maxAmount;
  const settledOk = receipt.verified && receipt.status === "settled";
  const checks: SettlementProof["checks"] = [
    { check: "x402_settled", passed: settledOk, detail: receipt.reason },
    {
      check: "x402_pay_to",
      passed: payToOk,
      detail: payToOk
        ? `PayTo ${receipt.payTo ?? expectedPayTo ?? "verified"} matched.`
        : `PayTo ${receipt.payTo} != expected ${expectedPayTo}.`,
    },
    {
      check: "x402_amount",
      passed: amountOk,
      detail: amountOk ? `Paid ${paidAmt} <= max ${maxAmount}.` : `Paid ${paidAmt} exceeds max ${maxAmount}.`,
    },
  ];
  const verified = checks.every((c) => c.passed);
  const txRef = receipt.txHash ?? ctx.effectiveTxRef ?? paymentId ?? "";

  if (!settledOk) {
    return {
      proof: {
        verified: false,
        stageStatus: "reconciliation_required",
        checks,
        evidence: txRef
          ? {
              network: op.network,
              protocol: op.protocol,
              txReference: txRef,
              explorerUrl: resolveExplorerUrl(op.network, txRef),
              sender: ctx.walletAddress,
              recipient: receipt.payTo ?? expectedPayTo,
              contractAddressOrId: paymentId,
              inputAssetId: op.inputAssetId,
              actualInputAmount: null,
              outputAssetId: null,
              actualOutputAmount: null,
              feeAssetId: null,
              actualFeeAmount: null,
              blockOrConsensusRef: receipt.settledAt ?? null,
              confirmations: 0,
              reorgSafe: false,
            }
          : null,
        verifiedAt: verifiedAtIso,
        reason: receipt.reason,
      },
      nextStatus: "reconciliation_required",
      manualInterventionRequired: pastTimeout,
      pastTimeout,
    };
  }

  return {
    proof: {
      verified,
      stageStatus: verified ? "confirmed_final" : "reconciliation_required",
      checks,
      evidence: {
        network: op.network,
        protocol: op.protocol,
        txReference: txRef,
        explorerUrl: resolveExplorerUrl(op.network, txRef),
        sender: ctx.walletAddress,
        recipient: receipt.payTo ?? expectedPayTo,
        contractAddressOrId: receipt.evidenceId ?? paymentId,
        inputAssetId: op.inputAssetId,
        actualInputAmount: paidAmt.toString(),
        outputAssetId: null,
        actualOutputAmount: null,
        feeAssetId: null,
        actualFeeAmount: null,
        blockOrConsensusRef: receipt.settledAt ?? null,
        confirmations: 1,
        reorgSafe: true,
      },
      verifiedAt: verifiedAtIso,
      reason: verified
        ? `x402 payment settled for evidence purchase (${paidAmt} ${op.inputAssetId}).`
        : "x402 payment settled, but payTo/amount bounds mismatched.",
    },
    nextStatus: verified ? "confirmed" : "reconciliation_required",
    manualInterventionRequired: !verified,
    pastTimeout,
  };
}

async function verifyHcsOperation(
  db: Database,
  userId: string,
  workspaceId: string,
  ctx: LoadedOperationContext,
  verifiedAtIso: string,
  adapters?: ReconcileAdapters
): Promise<ReconcileDecision> {
  const op = ctx.operation;
  const settleSpec = asObj(op.settlementVerification);
  const effects = asObj(op.expectedEffects);
  const nowMs = Date.parse(verifiedAtIso);
  const expiryMs = resolveOperationExpiryMs(op, ctx.plan);
  const pastTimeout = expiryMs !== null && nowMs > expiryMs;

  const auditRecordId = strOrNull(settleSpec.auditRecordId) ?? strOrNull(effects.auditRecordId);
  const topicId = strOrNull(settleSpec.topicId) ?? strOrNull(effects.topicId);
  const sequenceNumber =
    strOrNull(settleSpec.sequenceNumber) ??
    (typeof settleSpec.sequenceNumber === "number" ? String(settleSpec.sequenceNumber) : null) ??
    strOrNull(effects.sequenceNumber) ??
    (typeof effects.sequenceNumber === "number" ? String(effects.sequenceNumber) : null);
  const expectedPayloadHash =
    strOrNull(settleSpec.expectedPayloadHash) ??
    strOrNull(settleSpec.payloadHash) ??
    strOrNull(effects.expectedPayloadHash) ??
    strOrNull(effects.payloadHash);

  const nonFinancialNotice = "HCS anchor confirms audit commitment ONLY, never financial objective settlement.";

  let hcsRes: HcsMessageVerificationResult | null = null;
  try {
    if (adapters?.verifyHcsMessage) {
      hcsRes = await adapters.verifyHcsMessage({
        network: op.network,
        topicId,
        sequenceNumber,
        auditRecordId,
        expectedPayloadHash,
        txReference: ctx.effectiveTxRef,
      });
    } else if (auditRecordId) {
      const mirrorRes = await verifyAnchorAgainstMirror(db, userId, workspaceId, auditRecordId);
      hcsRes = {
        verified: mirrorRes.verified,
        status: mirrorRes.status,
        topicId: mirrorRes.topicId,
        sequenceNumber: mirrorRes.sequenceNumber,
        consensusTimestamp: mirrorRes.consensusTimestamp,
        payloadHash: mirrorRes.payloadHash,
        expectedPayloadHash: mirrorRes.expectedPayloadHash,
        transactionId: mirrorRes.transactionId,
        reason: mirrorRes.reason,
      };
    } else if (topicId && sequenceNumber) {
      const net = hederaNet(op.network);
      const mirrorResp = await mirror<{
        message?: string;
        consensus_timestamp?: string;
        topic_id?: string;
        sequence_number?: string | number;
      }>(net, `/api/v1/topics/${topicId}/messages/${sequenceNumber}`);
      if (!mirrorResp?.message) {
        hcsRes = {
          verified: false,
          status: "pending_mirror",
          topicId,
          sequenceNumber,
          reason: "HCS topic message is not yet available on the Hedera Mirror Node.",
        };
      } else {
        const decodedJson = JSON.parse(Buffer.from(mirrorResp.message, "base64").toString("utf8")) as Record<
          string,
          unknown
        >;
        const msgHash = strOrNull(decodedJson.payloadHash)?.toLowerCase() ?? null;
        const hashMatches = !expectedPayloadHash || msgHash === expectedPayloadHash.toLowerCase();
        const topicMatches = !mirrorResp.topic_id || String(mirrorResp.topic_id) === topicId;
        const seqMatches =
          mirrorResp.sequence_number === undefined || String(mirrorResp.sequence_number) === sequenceNumber;
        const matched = Boolean(msgHash) && hashMatches && topicMatches && seqMatches;
        hcsRes = {
          verified: matched,
          status: matched ? "verified" : "mismatch",
          topicId,
          sequenceNumber,
          consensusTimestamp: strOrNull(mirrorResp.consensus_timestamp),
          payloadHash: msgHash,
          expectedPayloadHash,
          transactionId: ctx.effectiveTxRef,
          reason: matched
            ? "HCS Mirror Node message matches expected sequence and commitment hash."
            : "HCS Mirror Node message hash/topic/sequence mismatch.",
        };
      }
    }
  } catch (err) {
    return {
      proof: {
        verified: false,
        stageStatus: "reconciliation_required",
        checks: [
          {
            check: "hcs_mirror_reachability",
            passed: false,
            detail: `HCS Mirror Node error: ${isErrorLikeTransportFailure(err)}`,
          },
          { check: "non_financial_scope", passed: true, detail: nonFinancialNotice },
        ],
        evidence: null,
        verifiedAt: verifiedAtIso,
        reason: `HCS Mirror verification unreachable; ${nonFinancialNotice}`,
      },
      nextStatus: "reconciliation_required",
      manualInterventionRequired: pastTimeout,
      pastTimeout,
    };
  }

  if (!hcsRes || hcsRes.status === "pending_mirror" || hcsRes.status === "unanchored" || hcsRes.status === "unavailable") {
    return {
      proof: {
        verified: false,
        stageStatus: "reconciliation_required",
        checks: [
          {
            check: "hcs_commitment",
            passed: false,
            detail: hcsRes?.reason ?? "HCS topic message not yet observable on Mirror Node.",
          },
          { check: "non_financial_scope", passed: true, detail: nonFinancialNotice },
        ],
        evidence: null,
        verifiedAt: verifiedAtIso,
        reason: `${hcsRes?.reason ?? "HCS message pending Mirror confirmation."} ${nonFinancialNotice}`,
      },
      nextStatus: "reconciliation_required",
      manualInterventionRequired: pastTimeout,
      pastTimeout,
    };
  }

  const verified = hcsRes.verified && hcsRes.status === "verified";
  const txRef = hcsRes.transactionId ?? ctx.effectiveTxRef ?? `${hcsRes.topicId ?? topicId}:${hcsRes.sequenceNumber ?? sequenceNumber}`;
  return {
    proof: {
      verified,
      stageStatus: verified ? "confirmed_final" : "reconciliation_required",
      checks: [
        {
          check: "hcs_commitment",
          passed: verified,
          detail: `${hcsRes.reason} (topic=${hcsRes.topicId ?? topicId ?? "unknown"}, seq=${hcsRes.sequenceNumber ?? sequenceNumber ?? "unknown"}).`,
        },
        {
          check: "non_financial_scope",
          passed: true,
          detail: nonFinancialNotice,
        },
      ],
      evidence: {
        network: op.network,
        protocol: op.protocol,
        txReference: txRef,
        explorerUrl: resolveExplorerUrl(op.network, hcsRes.transactionId ?? ctx.effectiveTxRef),
        sender: ctx.walletAddress,
        recipient: null,
        contractAddressOrId: hcsRes.topicId ?? topicId,
        inputAssetId: op.inputAssetId,
        actualInputAmount: "0",
        outputAssetId: null,
        actualOutputAmount: null,
        feeAssetId: null,
        actualFeeAmount: null,
        blockOrConsensusRef: hcsRes.consensusTimestamp ?? hcsRes.sequenceNumber ?? sequenceNumber,
        confirmations: verified ? 1 : 0,
        reorgSafe: verified,
      },
      verifiedAt: verifiedAtIso,
      reason: `${hcsRes.reason} ${nonFinancialNotice}`,
    },
    nextStatus: verified ? "confirmed" : "reconciliation_required",
    manualInterventionRequired: !verified,
    pastTimeout,
  };
}

function resolveOperationExpiryMs(op: ExecutionPlanOperationRecord, plan: ExecutionPlanRecord): number | null {
  const opExp = op.expiresAt ? Date.parse(op.expiresAt) : NaN;
  if (Number.isFinite(opExp)) return opExp;
  const subMs = op.submittedAt ? Date.parse(op.submittedAt) : NaN;
  if (Number.isFinite(subMs) && op.network.startsWith("hedera-")) {
    return subMs + HEDERA_DEFAULT_TX_VALIDITY_MS;
  }
  const planExp = plan.expiresAt ? Date.parse(plan.expiresAt) : NaN;
  if (Number.isFinite(planExp)) return planExp;
  return null;
}

function reconstructProofFromOp(op: ExecutionPlanOperationRecord): SettlementProof {
  const ev = asObj(op.reconciliationEvidence);
  const rawProof = asObj(ev.proof ?? ev);
  const checks = Array.isArray(rawProof.checks)
    ? (rawProof.checks as SettlementProof["checks"])
    : [
        {
          check: "persisted_reconciliation",
          passed: op.status === "confirmed",
          detail: `Replayed persisted state (${op.status} / ${op.reconciliationStatus}).`,
        },
      ];
  const evidence = (rawProof.evidence as TransactionReferenceEvidence | null | undefined) ??
    (op.txReference
      ? {
          network: op.network,
          protocol: op.protocol,
          txReference: op.txReference,
          explorerUrl: op.explorerUrl,
          sender: null,
          recipient: null,
          contractAddressOrId: null,
          inputAssetId: op.inputAssetId,
          actualInputAmount: op.actualInputAmount,
          outputAssetId: op.outputAssetId,
          actualOutputAmount: op.actualOutputAmount,
          feeAssetId: op.actualFeeAssetId,
          actualFeeAmount: op.actualFeeAmount,
          blockOrConsensusRef: op.confirmedAt,
          confirmations: op.status === "confirmed" ? 1 : 0,
          reorgSafe: op.status === "confirmed",
        }
      : null);

  return {
    verified: op.status === "confirmed" && TERMINAL_CONFIRMED_RECONCILIATION_STAGES.has(op.reconciliationStatus),
    stageStatus: op.reconciliationStatus,
    checks,
    evidence,
    verifiedAt: strOrNull(rawProof.verifiedAt) ?? op.confirmedAt ?? op.updatedAt,
    reason:
      strOrNull(rawProof.reason) ??
      `Operation already in state '${op.status}' (${op.reconciliationStatus}); replayed idempotently.`,
  };
}

function extractRecipientFromOp(op: ExecutionPlanOperationRecord): string | null {
  const ev = asObj(op.reconciliationEvidence);
  const proof = asObj(ev.proof ?? ev);
  const evidence = asObj(proof.evidence);
  const settleSpec = asObj(op.settlementVerification);
  const effects = asObj(op.expectedEffects);
  return (
    strOrNull(evidence.recipient) ??
    strOrNull(settleSpec.recipient) ??
    strOrNull(effects.recipient) ??
    null
  );
}

async function evaluateObjectiveSettlementInTx(
  tx: Tx,
  workspaceId: string,
  objectiveId: string,
  planId?: string
): Promise<ObjectiveSettlementStatus> {
  const objRow = (
    await tx.query<Row>(
      "select * from objectives where workspace_id = $1 and id = $2",
      [workspaceId, objectiveId]
    )
  ).rows[0];
  if (!objRow) {
    throw new StoreError("not_found", "Objective not found in this workspace.");
  }

  if (planId) {
    const planRow = (
      await tx.query<Row>(
        "select id from execution_plans where workspace_id = $1 and id = $2 and objective_id = $3",
        [workspaceId, planId, objectiveId]
      )
    ).rows[0];
    if (!planRow) {
      throw new StoreError("not_found", "Execution plan not found for this objective in this workspace.");
    }
  }

  const targetAmount = String(objRow.target_amount);
  const destinationAccount = String(objRow.destination_account_id);
  const targetNetwork = String(objRow.network) as NetworkId;
  const targetAssetId = String(objRow.asset_id);
  const deadlineMs =
    objRow.deadline instanceof Date
      ? objRow.deadline.getTime()
      : objRow.deadline !== null && objRow.deadline !== undefined
        ? Date.parse(String(objRow.deadline))
        : NaN;
  const hasValidDeadline = Number.isFinite(deadlineMs);
  const deadlineIso = hasValidDeadline ? new Date(deadlineMs).toISOString() : null;

  const destWallet = (
    await tx.query<Row>(
      `select id from wallets
       where workspace_id = $1 and network = $2 and address = $3 and disabled_at is null
       limit 1`,
      [workspaceId, targetNetwork, destinationAccount]
    )
  ).rows[0];

  let snapshotBalance: BaseUnits | null = null;
  let snapshotObservedMs = 0;
  let postDeadlineSnapshotBalance: BaseUnits | null = null;
  if (destWallet) {
    const snapRow = (
      await tx.query<Row>(
        hasValidDeadline
          ? `select amount, observed_at from asset_snapshots
             where workspace_id = $1 and wallet_id = $2 and network = $3 and asset_id = $4
               and observed_at <= $5::timestamptz
             order by observed_at desc, created_at desc limit 1`
          : `select amount, observed_at from asset_snapshots
             where workspace_id = $1 and wallet_id = $2 and network = $3 and asset_id = $4
             order by observed_at desc, created_at desc limit 1`,
        hasValidDeadline
          ? [workspaceId, destWallet.id, targetNetwork, targetAssetId, deadlineIso]
          : [workspaceId, destWallet.id, targetNetwork, targetAssetId]
      )
    ).rows[0];
    if (snapRow) {
      snapshotBalance = parseExactBaseUnits(snapRow.amount, "snapshot.amount", true);
      snapshotObservedMs =
        snapRow.observed_at instanceof Date
          ? snapRow.observed_at.getTime()
          : Date.parse(String(snapRow.observed_at));
    } else if (hasValidDeadline) {
      const lateSnapRow = (
        await tx.query<Row>(
          `select amount from asset_snapshots
           where workspace_id = $1 and wallet_id = $2 and network = $3 and asset_id = $4
           order by observed_at desc, created_at desc limit 1`,
          [workspaceId, destWallet.id, targetNetwork, targetAssetId]
        )
      ).rows[0];
      if (lateSnapRow) {
        postDeadlineSnapshotBalance = parseExactBaseUnits(lateSnapRow.amount, "snapshot.amount", true);
      }
    }
  }

  // Only verified destination-settlement operations delivering targetAssetId on targetNetwork to destinationAccount at <= deadline count!
  const planOps = (
    await tx.query<Row>(
      `select o.*
       from execution_plan_operations o
       join execution_plans p on p.id = o.plan_id and p.workspace_id = o.workspace_id
       where o.workspace_id = $1 and p.objective_id = $2
         and ($3::uuid is null or o.plan_id = $3::uuid)
       order by o.sequence_order asc, o.created_at asc`,
      [workspaceId, objectiveId, planId ?? null]
    )
  ).rows.map((r) => toRecord<ExecutionPlanOperationRecord>(r));

  let confirmedAcquiredByExecutions: BaseUnits = "0";
  let acquiredAfterSnapshot: BaseUnits = "0";
  let lateSettledAmount: BaseUnits = "0";
  const countedTxRefs = new Set<string>();
  const countedOpIds = new Set<string>();

  for (const op of planOps) {
    if (op.status !== "confirmed") continue;
    if (!TERMINAL_CONFIRMED_RECONCILIATION_STAGES.has(op.reconciliationStatus)) continue;
    if (!DESTINATION_SETTLEMENT_KINDS.has(op.kind)) continue;
    if (op.network !== targetNetwork) continue;

    const deliveredAsset = op.outputAssetId ?? op.inputAssetId;
    if (deliveredAsset !== targetAssetId) continue;

    const recipient = extractRecipientFromOp(op);
    if (recipient !== destinationAccount) continue;
    if (!op.actualOutputAmount || BigInt(op.actualOutputAmount) <= ZERO) continue;

    if (op.txReference) {
      const refKey = `${op.network}::${op.txReference}`;
      if (countedTxRefs.has(refKey)) continue;
      countedTxRefs.add(refKey);
    }
    countedOpIds.add(op.id);

    const confirmedMs = op.confirmedAt ? Date.parse(op.confirmedAt) : Date.parse(op.updatedAt);
    if (hasValidDeadline && (!Number.isFinite(confirmedMs) || confirmedMs > deadlineMs)) {
      lateSettledAmount = exactAdd(lateSettledAmount, op.actualOutputAmount);
      continue;
    }

    confirmedAcquiredByExecutions = exactAdd(confirmedAcquiredByExecutions, op.actualOutputAmount);
    if (snapshotBalance !== null && Number.isFinite(confirmedMs) && confirmedMs > snapshotObservedMs) {
      acquiredAfterSnapshot = exactAdd(acquiredAfterSnapshot, op.actualOutputAmount);
    }
  }

  // Also include verified legacy execution settlement_outcome observations for this objective not already counted above.
  const obsRows = (
    await tx.query<Row>(
      `select fo.id, fo.network, fo.asset_id, fo.observed_amount, fo.observed_at, fo.detail
       from financial_observations fo
       join executions x on x.id = fo.execution_id and x.workspace_id = fo.workspace_id
       where fo.workspace_id = $1 and x.objective_id = $2
         and fo.kind = 'settlement_outcome' and fo.verification = 'verified'
         and fo.network = $3 and fo.asset_id = $4 and fo.observed_amount is not null`,
      [workspaceId, objectiveId, targetNetwork, targetAssetId]
    )
  ).rows;

  for (const row of obsRows) {
    const detail = asObj(row.detail);
    const opId = strOrNull(detail.operationId);
    const txId = strOrNull(detail.transactionId) ?? strOrNull(detail.txReference);
    if (opId && countedOpIds.has(opId)) continue;
    if (txId && countedTxRefs.has(`${targetNetwork}::${txId}`)) continue;
    const obsRecipient = strOrNull(detail.recipient);
    if (obsRecipient && obsRecipient !== destinationAccount) continue;
    const amt = parseExactOptionalBaseUnits(row.observed_amount);
    if (!amt || BigInt(amt) <= ZERO) continue;
    if (txId) countedTxRefs.add(`${targetNetwork}::${txId}`);

    const obsMs =
      row.observed_at instanceof Date ? row.observed_at.getTime() : Date.parse(String(row.observed_at));
    if (hasValidDeadline && (!Number.isFinite(obsMs) || obsMs > deadlineMs)) {
      lateSettledAmount = exactAdd(lateSettledAmount, amt);
      continue;
    }

    confirmedAcquiredByExecutions = exactAdd(confirmedAcquiredByExecutions, amt);
    if (snapshotBalance !== null && Number.isFinite(obsMs) && obsMs > snapshotObservedMs) {
      acquiredAfterSnapshot = exactAdd(acquiredAfterSnapshot, amt);
    }
  }

  const hasLateSettlement = BigInt(lateSettledAmount) > ZERO || postDeadlineSnapshotBalance !== null;
  const lateNote = hasLateSettlement
    ? ` Post-deadline settlement excluded from timely completion (lateSettledAmount=${lateSettledAmount}${postDeadlineSnapshotBalance !== null ? `, postDeadlineSnapshot=${postDeadlineSnapshotBalance}` : ""}).`
    : "";

  if (snapshotBalance === null) {
    const acquiredCoversTarget = BigInt(confirmedAcquiredByExecutions) >= BigInt(targetAmount);
    return {
      targetAmount,
      objectiveType: "target_settlement_balance",
      currentConfirmedBalance: null,
      confirmedAcquiredByExecutions,
      remainingShortfall: acquiredCoversTarget ? "0" : null,
      completed: acquiredCoversTarget,
      detail: (acquiredCoversTarget
        ? `Confirmed destination settlement acquisitions (${confirmedAcquiredByExecutions} ${targetAssetId} at ${destinationAccount}) satisfy targetAmount ${targetAmount} (no baseline snapshot recorded).`
        : `No confirmed balance snapshot for ${destinationAccount} (${targetNetwork} ${targetAssetId}); confirmed destination acquisitions=${confirmedAcquiredByExecutions}.`) + lateNote,
    };
  }

  const currentConfirmedBalance = exactAdd(snapshotBalance, acquiredAfterSnapshot);
  const remainingShortfall = exactSubFloorZero(targetAmount, currentConfirmedBalance);
  const completed = remainingShortfall === "0";

  return {
    targetAmount,
    objectiveType: "target_settlement_balance",
    currentConfirmedBalance,
    confirmedAcquiredByExecutions,
    remainingShortfall,
    completed,
    detail: (completed
      ? `Confirmed destination balance ${currentConfirmedBalance} of ${targetAssetId} at ${destinationAccount} meets targetAmount ${targetAmount} (shortfall 0).`
      : `Confirmed destination balance ${currentConfirmedBalance} of ${targetAssetId} at ${destinationAccount} leaves remaining shortfall ${remainingShortfall} toward target ${targetAmount} (intermediate swaps/bridges/HCS excluded).`) + lateNote,
  };
}

/**
 * Evaluates objective completion strictly under `target_settlement_balance` semantics:
 * total confirmed settlement asset balance at `objective.destination_account_id` vs `target_amount`.
 * Intermediate Unichain swaps, OFT sends, token associations, x402 purchases, and HCS anchors NEVER satisfy the objective.
 */
export async function evaluateObjectiveSettlementStatus(
  db: Database,
  userId: string,
  workspaceId: string,
  input: { objectiveId: string; planId?: string }
): Promise<ObjectiveSettlementStatus> {
  const validWorkspaceId = requireUuid(workspaceId, "workspace");
  const validObjectiveId = requireUuid(input.objectiveId, "objective");
  const validPlanId = input.planId ? requireUuid(input.planId, "plan") : undefined;

  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, validWorkspaceId, ALL_MEMBERS);
    return evaluateObjectiveSettlementInTx(tx, validWorkspaceId, validObjectiveId, validPlanId);
  });
}

async function ensureLegacyOperationConfirmed(
  tx: Tx,
  workspaceId: string,
  op: ExecutionPlanOperationRecord,
  txReference: string | null,
  confirmedAtIso: string,
  actualFeeAmount: BaseUnits | null,
  actualFeeAssetId: string | null
): Promise<boolean> {
  if (!op.executionId) return false;

  const existing = (
    await tx.query<Row>(
      `select id, status, transaction_id from execution_operations
       where workspace_id = $1 and execution_id = $2 and (sequence = $3 or transaction_id = $4)
       order by (sequence = $3) desc limit 1`,
      [workspaceId, op.executionId, op.sequenceOrder, txReference]
    )
  ).rows[0];

  if (existing) {
    const canConfirm = Boolean(existing.transaction_id || txReference);
    if (canConfirm && existing.status !== "confirmed") {
      await tx.query(
        `update execution_operations
         set status = 'confirmed',
             transaction_id = coalesce(transaction_id, $3),
             confirmed_at = coalesce(confirmed_at, $4::timestamptz),
             fee_asset_id = coalesce(fee_asset_id, $5),
             fee_amount = coalesce(fee_amount, $6),
             updated_at = now()
         where workspace_id = $1 and id = $2`,
        [
          workspaceId,
          existing.id,
          txReference,
          confirmedAtIso,
          actualFeeAssetId && actualFeeAmount ? actualFeeAssetId : null,
          actualFeeAssetId && actualFeeAmount ? actualFeeAmount : null,
        ]
      );
    }
    const check = await tx.query(
      "select 1 from execution_operations where execution_id = $1 and status = 'confirmed' and transaction_id is not null limit 1",
      [op.executionId]
    );
    return check.rows.length > 0;
  }

  if (op.walletId && txReference && BigInt(op.inputAmount) > ZERO) {
    const inputAssetExists = (
      await tx.query("select 1 from assets where network = $1 and asset_id = $2", [op.network, op.inputAssetId])
    ).rows[0];
    const feeAssetExists =
      actualFeeAssetId && actualFeeAmount
        ? (await tx.query("select 1 from assets where network = $1 and asset_id = $2", [op.network, actualFeeAssetId])).rows[0]
        : null;

    if (inputAssetExists) {
      await tx.query("savepoint ensure_exec_op");
      try {
        await tx.query(
          `insert into execution_operations (
             workspace_id, execution_id, wallet_id, network, sequence, kind, asset_id, amount,
             fee_asset_id, fee_amount, idempotency_key, transaction_id, status, submitted_at, confirmed_at
           ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'confirmed', $13::timestamptz, $14::timestamptz)
           on conflict do nothing`,
          [
            workspaceId,
            op.executionId,
            op.walletId,
            op.network,
            op.sequenceOrder,
            op.kind,
            op.inputAssetId,
            op.inputAmount,
            feeAssetExists ? actualFeeAssetId : null,
            feeAssetExists ? actualFeeAmount : null,
            `reconcile-op:${op.id}`,
            txReference,
            op.submittedAt ?? confirmedAtIso,
            confirmedAtIso,
          ]
        );
        await tx.query("release savepoint ensure_exec_op");
      } catch {
        await tx.query("rollback to savepoint ensure_exec_op");
      }
    }
  }

  const confirmedCheck = await tx.query(
    "select 1 from execution_operations where execution_id = $1 and status = 'confirmed' and transaction_id is not null limit 1",
    [op.executionId]
  );
  return confirmedCheck.rows.length > 0;
}

async function insertDeduplicatedObservation(
  tx: Tx,
  params: {
    workspaceId: string;
    operationId: string;
    kind: "settlement_outcome" | "execution_cost" | "delivery_time" | "model_calibration";
    executionId: string | null;
    network: NetworkId;
    assetId: string | null;
    estimatedAmount: BaseUnits | null;
    observedAmount: BaseUnits | null;
    estimatedSeconds: number | null;
    observedSeconds: number | null;
    detail: Record<string, unknown>;
    observedAtIso: string;
    source: "mirror_node" | "rpc" | "execution_receipt" | "evidence_provider";
    verification: "verified" | "unverified";
  }
) {
  const existing = (
    await tx.query(
      `select 1 from financial_observations
       where workspace_id = $1 and kind = $2 and detail->>'operationId' = $3
       limit 1`,
      [params.workspaceId, params.kind, params.operationId]
    )
  ).rows[0];
  if (existing) return;

  let validAssetId: string | null = null;
  if (params.assetId) {
    const foundAsset = (
      await tx.query("select 1 from assets where network = $1 and asset_id = $2", [params.network, params.assetId])
    ).rows[0];
    if (foundAsset) {
      validAssetId = params.assetId;
    }
  }

  const estimatedAmt = validAssetId ? params.estimatedAmount : null;
  const observedAmt = validAssetId ? params.observedAmount : null;

  await tx.query(
    `insert into financial_observations (
       workspace_id, kind, execution_id, network, asset_id,
       estimated_amount, observed_amount, estimated_seconds, observed_seconds,
       detail, observed_at, source, verification
     ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::timestamptz, $12, $13)`,
    [
      params.workspaceId,
      params.kind,
      params.executionId,
      params.network,
      validAssetId,
      estimatedAmt,
      observedAmt,
      params.estimatedSeconds,
      params.observedSeconds,
      JSON.stringify(params.detail),
      params.observedAtIso,
      params.source,
      params.verification,
    ]
  );
}

async function persistObservationsIdempotently(
  tx: Tx,
  workspaceId: string,
  op: ExecutionPlanOperationRecord,
  proof: SettlementProof,
  observedAtIso: string
) {
  const source: "mirror_node" | "rpc" | "evidence_provider" =
    op.kind === "evidence-purchase"
      ? "evidence_provider"
      : op.network.startsWith("hedera-")
        ? "mirror_node"
        : "rpc";

  const ev = proof.evidence;
  const canAttachVerifiedExecution =
    proof.verified &&
    (await ensureLegacyOperationConfirmed(
      tx,
      workspaceId,
      op,
      ev?.txReference ?? op.txReference,
      observedAtIso,
      ev?.actualFeeAmount ?? null,
      ev?.feeAssetId ?? null
    ));

  const sharedDetail: Record<string, unknown> = {
    operationId: op.id,
    planId: op.planId,
    executionId: op.executionId,
    operationKey: op.operationKey,
    kind: op.kind,
    protocol: op.protocol,
    txReference: ev?.txReference ?? op.txReference,
    explorerUrl: ev?.explorerUrl ?? op.explorerUrl,
    sender: ev?.sender ?? null,
    recipient: ev?.recipient ?? null,
    stageStatus: proof.stageStatus,
    actualInputAmount: ev?.actualInputAmount ?? null,
    actualOutputAmount: ev?.actualOutputAmount ?? null,
    actualFeeAmount: ev?.actualFeeAmount ?? null,
    feeAssetId: ev?.feeAssetId ?? null,
  };

  let effectiveExecId = op.executionId;
  let attachedExecConfirmed = canAttachVerifiedExecution;
  if (proof.verified && !effectiveExecId) {
    effectiveExecId = await ensureDagExecutionIdInTx(tx, workspaceId, op, observedAtIso);
    if (effectiveExecId) {
      attachedExecConfirmed = await ensureLegacyOperationConfirmed(
        tx,
        workspaceId,
        { ...op, executionId: effectiveExecId },
        ev?.txReference ?? op.txReference,
        observedAtIso,
        ev?.actualFeeAmount ?? null,
        ev?.feeAssetId ?? null
      );
    }
  }

  const effectiveDetail =
    effectiveExecId && !sharedDetail.executionId
      ? { ...sharedDetail, executionId: effectiveExecId }
      : sharedDetail;

  if (attachedExecConfirmed && effectiveExecId) {
    if (ev?.actualOutputAmount !== null && ev?.actualOutputAmount !== undefined) {
      await insertDeduplicatedObservation(tx, {
        workspaceId,
        operationId: op.id,
        kind: "settlement_outcome",
        executionId: effectiveExecId,
        network: op.network,
        assetId: ev.outputAssetId ?? op.outputAssetId ?? op.inputAssetId,
        estimatedAmount: op.expectedOutputAmount,
        observedAmount: ev.actualOutputAmount,
        estimatedSeconds: null,
        observedSeconds: null,
        detail: effectiveDetail,
        observedAtIso,
        source,
        verification: "verified",
      });
    }

    if (ev?.actualFeeAmount !== null && ev?.actualFeeAmount !== undefined && ev.feeAssetId) {
      await insertDeduplicatedObservation(tx, {
        workspaceId,
        operationId: op.id,
        kind: "execution_cost",
        executionId: effectiveExecId,
        network: op.network,
        assetId: ev.feeAssetId,
        estimatedAmount: null,
        observedAmount: ev.actualFeeAmount,
        estimatedSeconds: null,
        observedSeconds: null,
        detail: effectiveDetail,
        observedAtIso,
        source,
        verification: "verified",
      });
    }

    if (op.submittedAt) {
      const submittedMs = Date.parse(op.submittedAt);
      const observedMs = Date.parse(observedAtIso);
      const observedSeconds =
        Number.isFinite(submittedMs) && Number.isFinite(observedMs)
          ? Math.max(0, Math.round((observedMs - submittedMs) / 1000))
          : 0;
      await insertDeduplicatedObservation(tx, {
        workspaceId,
        operationId: op.id,
        kind: "delivery_time",
        executionId: effectiveExecId,
        network: op.network,
        assetId: null,
        estimatedAmount: null,
        observedAmount: null,
        estimatedSeconds: 5,
        observedSeconds,
        detail: effectiveDetail,
        observedAtIso,
        source,
        verification: "verified",
      });
    }
    return;
  }

  // When no legacy execution_operations row exists (or on confirmed revert), model_calibration persists
  // the verified/unverified observation without violating financial_observations_evidence trigger.
  await insertDeduplicatedObservation(tx, {
    workspaceId,
    operationId: op.id,
    kind: "model_calibration",
    executionId: null,
    network: op.network,
    assetId: ev?.outputAssetId ?? op.outputAssetId ?? op.inputAssetId,
    estimatedAmount: op.expectedOutputAmount,
    observedAmount: ev?.actualOutputAmount ?? ev?.actualFeeAmount ?? null,
    estimatedSeconds: null,
    observedSeconds: null,
    detail: {
      ...effectiveDetail,
      observationCategory: proof.verified ? "reconciled_outcome" : "reverted_outcome",
    },
    observedAtIso,
    source,
    verification: proof.verified ? "verified" : "unverified",
  });
}

async function ensureDagExecutionIdInTx(
  tx: Tx,
  workspaceId: string,
  op: ExecutionPlanOperationRecord,
  fallbackStartedAtIso: string
): Promise<string | null> {
  if (op.executionId) return op.executionId;

  const existingRow = (
    await tx.query<{ op_exec_id: string | null; plan_exec_id: string | null }>(
      `select
         (select execution_id from execution_plan_operations where workspace_id = $1 and id = $2) as op_exec_id,
         (select id from executions where workspace_id = $1 and (plan_id = $3 or idempotency_key = $4) limit 1) as plan_exec_id`,
      [workspaceId, op.id, op.planId, `plan:${op.planId}`]
    )
  ).rows[0];

  const existingExecId = existingRow?.op_exec_id ?? existingRow?.plan_exec_id ?? null;
  if (existingExecId) {
    await tx.query(
      `update execution_plan_operations
       set execution_id = coalesce(execution_id, $3), updated_at = now()
       where workspace_id = $1 and id = $2`,
      [workspaceId, op.id, existingExecId]
    );
    return existingExecId;
  }

  const planRow = (
    await tx.query<{
      objective_id: string;
      strategy_id: string;
      decision_id: string;
      recovery_revision: number;
    }>(
      `select objective_id, strategy_id, decision_id, recovery_revision
       from execution_plans
       where workspace_id = $1 and id = $2`,
      [workspaceId, op.planId]
    )
  ).rows[0];
  if (!planRow) return null;

  const authRow = op.authorizationId
    ? (
        await tx.query<{ id: string; objective_id: string; strategy_id: string }>(
          `select id, objective_id, strategy_id
           from authorizations
           where workspace_id = $1 and id = $2`,
          [workspaceId, op.authorizationId]
        )
      ).rows[0]
    : (
        await tx.query<{ id: string; objective_id: string; strategy_id: string }>(
          `select id, objective_id, strategy_id
           from authorizations
           where workspace_id = $1 and plan_id = $2
           order by created_at desc
           limit 1`,
          [workspaceId, op.planId]
        )
      ).rows[0];

  if (
    !authRow ||
    String(authRow.objective_id) !== String(planRow.objective_id) ||
    String(authRow.strategy_id) !== String(planRow.strategy_id)
  ) {
    return null;
  }

  let createdExecId: string | null = null;
  await tx.query("savepoint ensure_dag_execution");
  try {
    const ins = await tx.query<{ id: string }>(
      `insert into executions (
         workspace_id, objective_id, strategy_id, authorization_id,
         decision_id, plan_id, recovery_revision, status, idempotency_key, started_at
       ) values ($1, $2, $3, $4, $5, $6, $7, 'executing', $8, coalesce($9::timestamptz, now()))
       on conflict (workspace_id, idempotency_key) do update set updated_at = now()
       returning id`,
      [
        workspaceId,
        planRow.objective_id,
        planRow.strategy_id,
        authRow.id,
        planRow.decision_id,
        op.planId,
        planRow.recovery_revision,
        `plan:${op.planId}`,
        op.submittedAt ?? fallbackStartedAtIso,
      ]
    );
    createdExecId = ins.rows[0]?.id ?? null;
    await tx.query("release savepoint ensure_dag_execution");
  } catch {
    await tx.query("rollback to savepoint ensure_dag_execution");
  }

  if (createdExecId) {
    await tx.query(
      `update execution_plan_operations
       set execution_id = coalesce(execution_id, $3), updated_at = now()
       where workspace_id = $1 and id = $2`,
      [workspaceId, op.id, createdExecId]
    );
  }
  return createdExecId;
}

async function updatePlanSummaryInTx(
  tx: Tx,
  workspaceId: string,
  planId: string,
  currentPlanStatus: ExecutionPlanRecord["status"],
  evalStatus: ObjectiveSettlementStatus
) {
  const ops = (
    await tx.query<Row>(
      "select status, actual_fee_amount, actual_fee_asset_id, reconciliation_evidence from execution_plan_operations where workspace_id = $1 and plan_id = $2",
      [workspaceId, planId]
    )
  ).rows;

  let totalFeesUsdc = ZERO;
  let hasReconciliationRequired = false;
  let hasInFlight = false;

  for (const row of ops) {
    const st = String(row.status);
    if (st === "reconciliation_required") hasReconciliationRequired = true;
    if (["submitting", "submitted", "confirming"].includes(st)) hasInFlight = true;
    const feeAsset = strOrNull(row.actual_fee_asset_id);
    const feeAmt = parseExactOptionalBaseUnits(row.actual_fee_amount);
    if (feeAsset && feeAmt && (USDC_AND_STABLE_FEE_ASSETS.has(feeAsset.toLowerCase()) || USDC_AND_STABLE_FEE_ASSETS.has(feeAsset))) {
      totalFeesUsdc += BigInt(feeAmt);
    } else {
      const ev = asObj(row.reconciliation_evidence);
      const eq = parseExactOptionalBaseUnits(ev.feeUsdcEquivalent);
      if (eq) totalFeesUsdc += BigInt(eq);
    }
  }

  const remainingShortfall =
    evalStatus.remainingShortfall ?? exactSubFloorZero(evalStatus.targetAmount, evalStatus.confirmedAcquiredByExecutions);

  // Never mark execution_plans.status = 'completed' prematurely before Phase D writes final_settlement
  // audit_records, updates objectives.status = 'completed', and triggers HCS/regret evaluation.
  let nextPlanStatus: ExecutionPlanRecord["status"] = currentPlanStatus;
  if (hasReconciliationRequired && ["executing", "authorized"].includes(currentPlanStatus)) {
    nextPlanStatus = "recovering";
  } else if (
    ["authorized", "recovering"].includes(currentPlanStatus) &&
    (hasInFlight || (evalStatus.completed && !hasReconciliationRequired))
  ) {
    nextPlanStatus = "executing";
  }

  await tx.query(
    `update execution_plans
     set confirmed_settled = $3,
         remaining_shortfall = $4,
         actual_fees_usdc = $5,
         status = $6,
         completed_at = case when $6 = 'completed' then coalesce(completed_at, now()) else completed_at end,
         updated_at = now()
     where workspace_id = $1 and id = $2`,
    [
      workspaceId,
      planId,
      evalStatus.confirmedAcquiredByExecutions,
      remainingShortfall,
      totalFeesUsdc.toString(),
      nextPlanStatus,
    ]
  );
}

/**
 * Reconciles an individual `execution_plan_operations` node across all 5 AXIOM protocol classes
 * (Hedera, EVM/Unichain, Cross-chain Bridge, x402, HCS) with strict crash-window safety and 3x idempotency.
 */
export async function reconcileOperationOutcome(
  db: Database,
  userId: string,
  workspaceId: string,
  input: {
    operationId: string;
    txReference?: string;
    minEvmConfirmations?: number;
    nowIso?: string;
    adapters?: ReconcileAdapters;
  }
): Promise<ReconciliationResult> {
  const validWorkspaceId = requireUuid(workspaceId, "workspace");
  const validOperationId = requireUuid(input.operationId, "operation");

  const minEvmConfirmations =
    input.minEvmConfirmations !== undefined ? input.minEvmConfirmations : 2;
  if (!Number.isInteger(minEvmConfirmations) || minEvmConfirmations < 1) {
    throw new StoreError("invalid", "minEvmConfirmations must be an integer >= 1.");
  }

  const nowMs = input.nowIso !== undefined ? Date.parse(input.nowIso) : Date.now();
  if (!Number.isFinite(nowMs)) {
    throw new StoreError("invalid", "nowIso must be a valid ISO-8601 timestamp.");
  }
  const nowIso = new Date(nowMs).toISOString();

  // Tx 1: Load operation & execution plan context without holding any DB lock across RPC/Mirror calls.
  const preloaded = await transaction(db, userId, async (tx) => {
    const member = await requireRole(tx, userId, validWorkspaceId, WRITERS);
    const opRow = (
      await tx.query<Row>(
        "select * from execution_plan_operations where workspace_id = $1 and id = $2",
        [validWorkspaceId, validOperationId]
      )
    ).rows[0];
    if (!opRow) {
      throw new StoreError("not_found", "Execution plan operation not found in this workspace.");
    }
    const operation = toRecord<ExecutionPlanOperationRecord>(opRow);

    if (member.environment === "demo") {
      throw new StoreError("conflict", "Demo workspaces cannot reconcile live operations.");
    }
    if (!networkMatchesEnvironment(operation.network, member.environment)) {
      throw new StoreError(
        "invalid",
        `Operation network ${operation.network} does not match workspace environment ${member.environment}.`
      );
    }

    const planRow = (
      await tx.query<Row>(
        "select * from execution_plans where workspace_id = $1 and id = $2",
        [validWorkspaceId, operation.planId]
      )
    ).rows[0];
    if (!planRow) {
      throw new StoreError("not_found", "Execution plan not found in this workspace.");
    }
    const plan = toRecord<ExecutionPlanRecord>(planRow);

    const objRow = (
      await tx.query<Row>(
        "select id, network, destination_account_id, asset_id, target_amount, status from objectives where workspace_id = $1 and id = $2",
        [validWorkspaceId, plan.objectiveId]
      )
    ).rows[0];
    if (!objRow) {
      throw new StoreError("not_found", "Objective not found in this workspace.");
    }

    const attemptRow = (
      await tx.query<Row>(
        `select tx_reference from execution_submission_attempts
         where workspace_id = $1 and operation_id = $2 and tx_reference is not null
         order by attempt_number desc limit 1`,
        [validWorkspaceId, operation.id]
      )
    ).rows[0];

    const suppliedTxRef = input.txReference?.trim() || null;
    const storedTxRef = operation.txReference ?? strOrNull(attemptRow?.tx_reference);
    if (suppliedTxRef && storedTxRef && !txReferencesEqual(suppliedTxRef, storedTxRef)) {
      throw new StoreError(
        "conflict",
        "Provided txReference conflicts with the operation's recorded tx_reference."
      );
    }
    const effectiveTxRef = suppliedTxRef ?? storedTxRef ?? null;

    if (
      (operation.status === "confirmed" && TERMINAL_CONFIRMED_RECONCILIATION_STAGES.has(operation.reconciliationStatus)) ||
      (operation.status === "failed" && operation.reconciliationStatus === "failed") ||
      operation.status === "cancelled"
    ) {
      const evalStatus = await evaluateObjectiveSettlementInTx(tx, validWorkspaceId, plan.objectiveId, plan.id);
      return {
        alreadyTerminal: true as const,
        result: {
          operationId: operation.id,
          planId: operation.planId,
          previousStatus: operation.status,
          nextStatus: operation.status,
          proof: reconstructProofFromOp(operation),
          idempotentReplay: true,
          objectiveCompleted: evalStatus.completed,
          remainingShortfall:
            evalStatus.remainingShortfall ??
            exactSubFloorZero(evalStatus.targetAmount, evalStatus.confirmedAcquiredByExecutions),
        } satisfies ReconciliationResult,
      };
    }

    const walletRow = operation.walletId
      ? (
          await tx.query<Row>(
            "select address from wallets where workspace_id = $1 and id = $2",
            [validWorkspaceId, operation.walletId]
          )
        ).rows[0]
      : null;

    const authRow = operation.authorizationId
      ? (
          await tx.query<Row>(
            "select scope_payload from authorizations where workspace_id = $1 and id = $2",
            [validWorkspaceId, operation.authorizationId]
          )
        ).rows[0]
      : null;

    const cctRow = operation.crossChainTransferId
      ? (
          await tx.query<Row>(
            "select id, lz_guid, recipient_address, destination_token, destination_tx_id, min_amount_out, status from cross_chain_transfers where workspace_id = $1 and id = $2",
            [validWorkspaceId, operation.crossChainTransferId]
          )
        ).rows[0]
      : null;

    const settleSpec = asObj(operation.settlementVerification);
    const effects = asObj(operation.expectedEffects);
    const paymentId = strOrNull(settleSpec.paymentId) ?? strOrNull(effects.paymentId);
    const x402Row =
      operation.kind === "evidence-purchase"
        ? (
            await tx.query<Row>(
              `select id, status, pay_to, amount, asset, network, tx_hash, evidence_id, payment_response, updated_at
               from x402_payments
               where workspace_id = $1 and (($2::uuid is not null and id = $2::uuid) or ($3::text is not null and tx_hash = $3::text))
               order by created_at desc limit 1`,
              [validWorkspaceId, paymentId, effectiveTxRef]
            )
          ).rows[0]
        : null;

    return {
      alreadyTerminal: false as const,
      ctx: {
        workspaceEnvironment: member.environment,
        operation,
        plan,
        objective: {
          id: String(objRow.id),
          network: String(objRow.network) as NetworkId,
          destinationAccountId: String(objRow.destination_account_id),
          assetId: String(objRow.asset_id),
          targetAmount: String(objRow.target_amount),
          status: String(objRow.status),
        },
        walletAddress: strOrNull(walletRow?.address),
        authScope: asObj(authRow?.scope_payload),
        crossChainTransfer: cctRow
          ? {
              id: String(cctRow.id),
              lzGuid: strOrNull(cctRow.lz_guid),
              recipientAddress: String(cctRow.recipient_address),
              destinationToken: String(cctRow.destination_token),
              destinationTxId: strOrNull(cctRow.destination_tx_id),
              minAmountOut: String(cctRow.min_amount_out),
              status: String(cctRow.status),
            }
          : null,
        x402Payment: x402Row
          ? {
              id: String(x402Row.id),
              status: String(x402Row.status),
              payTo: String(x402Row.pay_to),
              amount: String(x402Row.amount),
              asset: String(x402Row.asset),
              network: String(x402Row.network),
              txHash: strOrNull(x402Row.tx_hash),
              evidenceId: strOrNull(x402Row.evidence_id),
              paymentResponse: asObj(x402Row.payment_response),
              updatedAt:
                x402Row.updated_at instanceof Date
                  ? x402Row.updated_at.toISOString()
                  : String(x402Row.updated_at),
            }
          : null,
        effectiveTxRef,
      } satisfies LoadedOperationContext,
    };
  });

  if (preloaded.alreadyTerminal) {
    return preloaded.result;
  }

  const ctx = preloaded.ctx;
  const op = ctx.operation;

  // External verification step (STRICTLY outside any SQL transaction).
  let decision: ReconcileDecision;
  switch (op.kind) {
    case "local-swap":
    case "saucerswap-v2-swap":
    case "settlement-transfer":
    case "token-association":
      decision = await verifyHederaOperation(ctx, nowIso, input.adapters);
      break;
    case "uniswap-swap":
    case "allowance-approval":
    case "cross-chain-transfer":
      decision = await verifyEvmOperation(ctx, minEvmConfirmations, nowIso, input.adapters);
      break;
    case "destination-verify":
      decision = await verifyBridgeDestinationOperation(ctx, nowIso, input.adapters);
      break;
    case "evidence-purchase":
      decision = await verifyX402Operation(ctx, nowIso, input.adapters);
      break;
    case "hcs-anchor":
      decision = await verifyHcsOperation(db, userId, validWorkspaceId, ctx, nowIso, input.adapters);
      break;
    case "reconcile": {
      const expiryMs = resolveOperationExpiryMs(op, ctx.plan);
      const pastTimeout = expiryMs !== null && nowMs > expiryMs;
      decision = {
        proof: {
          verified: true,
          stageStatus: "confirmed_final",
          checks: [
            {
              check: "reconcile_step",
              passed: true,
              detail: "Reconciliation checkpoint recorded; settlement evaluated against objective destination balance.",
            },
          ],
          evidence: null,
          verifiedAt: nowIso,
          reason: "Reconciliation node completed.",
        },
        nextStatus: "confirmed",
        manualInterventionRequired: false,
        pastTimeout,
      };
      break;
    }
    default:
      throw new StoreError("invalid", `Unsupported operation kind '${String(op.kind)}'.`);
  }

  // Tx 2: Lock row FOR UPDATE, re-check terminal idempotency, apply atomic state/capital/observation/audit updates.
  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, validWorkspaceId, WRITERS);
    const lockedRow = (
      await tx.query<Row>(
        "select * from execution_plan_operations where workspace_id = $1 and id = $2 for update",
        [validWorkspaceId, validOperationId]
      )
    ).rows[0];
    if (!lockedRow) {
      throw new StoreError("not_found", "Execution plan operation not found in this workspace.");
    }
    const lockedOp = toRecord<ExecutionPlanOperationRecord>(lockedRow);

    if (
      (lockedOp.status === "confirmed" && TERMINAL_CONFIRMED_RECONCILIATION_STAGES.has(lockedOp.reconciliationStatus)) ||
      (lockedOp.status === "failed" && lockedOp.reconciliationStatus === "failed") ||
      lockedOp.status === "cancelled"
    ) {
      const evalStatus = await evaluateObjectiveSettlementInTx(
        tx,
        validWorkspaceId,
        ctx.objective.id,
        lockedOp.planId
      );
      return {
        operationId: lockedOp.id,
        planId: lockedOp.planId,
        previousStatus: lockedOp.status,
        nextStatus: lockedOp.status,
        proof: reconstructProofFromOp(lockedOp),
        idempotentReplay: true,
        objectiveCompleted: evalStatus.completed,
        remainingShortfall:
          evalStatus.remainingShortfall ??
          exactSubFloorZero(evalStatus.targetAmount, evalStatus.confirmedAcquiredByExecutions),
      };
    }

    const previousStatus = lockedOp.status;
    const prevEvidence = asObj(lockedOp.reconciliationEvidence);
    const sameNonTerminalUnknown =
      previousStatus === decision.nextStatus &&
      lockedOp.reconciliationStatus === decision.proof.stageStatus &&
      previousStatus === "reconciliation_required" &&
      (lockedOp.txReference ?? null) === (decision.proof.evidence?.txReference ?? ctx.effectiveTxRef ?? null) &&
      Boolean(prevEvidence.manualInterventionRequired) === decision.manualInterventionRequired;

    if (sameNonTerminalUnknown) {
      const evalStatus = await evaluateObjectiveSettlementInTx(
        tx,
        validWorkspaceId,
        ctx.objective.id,
        lockedOp.planId
      );
      return {
        operationId: lockedOp.id,
        planId: lockedOp.planId,
        previousStatus,
        nextStatus: lockedOp.status,
        proof: decision.proof,
        idempotentReplay: true,
        objectiveCompleted: evalStatus.completed,
        remainingShortfall:
          evalStatus.remainingShortfall ??
          exactSubFloorZero(evalStatus.targetAmount, evalStatus.confirmedAcquiredByExecutions),
      };
    }

    const ev = decision.proof.evidence;
    const resolvedTxRef = ev?.txReference ?? ctx.effectiveTxRef ?? lockedOp.txReference;
    const resolvedExplorer = ev?.explorerUrl ?? resolveExplorerUrl(lockedOp.network, resolvedTxRef);
    const confirmedTimestampIso =
      decision.nextStatus === "confirmed"
        ? parseConsensusIso(ev?.blockOrConsensusRef, nowIso)
        : null;

    const evidencePayload = {
      proof: decision.proof,
      manualInterventionRequired: decision.manualInterventionRequired,
      pastTimeout: decision.pastTimeout,
      evaluatedAt: nowIso,
      ...(decision.discoveredGuid ? { guid: decision.discoveredGuid } : {}),
      ...(decision.discoveredDestTxId ? { destinationTxId: decision.discoveredDestTxId } : {}),
      ...(decision.feeUsdcEquivalent ? { feeUsdcEquivalent: decision.feeUsdcEquivalent } : {}),
    };

    await tx.query(
      `update execution_plan_operations
       set status = $3,
           tx_reference = coalesce(tx_reference, $4),
           explorer_url = coalesce(explorer_url, $5),
           actual_input_amount = coalesce($6, actual_input_amount),
           actual_output_amount = coalesce($7, actual_output_amount),
           actual_fee_amount = coalesce($8, actual_fee_amount),
           actual_fee_asset_id = coalesce($9, actual_fee_asset_id),
           reconciliation_status = $10,
           reconciliation_evidence = $11,
           confirmed_at = case when $3 = 'confirmed' then coalesce(confirmed_at, $12::timestamptz) else confirmed_at end,
           updated_at = now()
       where workspace_id = $1 and id = $2`,
      [
        validWorkspaceId,
        lockedOp.id,
        decision.nextStatus,
        resolvedTxRef,
        resolvedExplorer,
        ev?.actualInputAmount ?? null,
        ev?.actualOutputAmount ?? null,
        ev?.actualFeeAmount ?? null,
        ev?.feeAssetId ?? null,
        decision.proof.stageStatus,
        JSON.stringify(evidencePayload),
        confirmedTimestampIso ?? nowIso,
      ]
    );

    // Capital allocation state transitions: preserve encumbrance on unknown/confirming outcomes and respect execution_id check constraint!
    if (lockedOp.allocationId) {
      const execRef = lockedOp.executionId ?? null;
      if (decision.nextStatus === "reconciliation_required" || decision.nextStatus === "confirming") {
        await tx.query(
          `update capital_allocations
           set state = case when coalesce(execution_id, $3) is not null then 'in_flight' else state end,
               execution_id = coalesce(execution_id, $3),
               updated_at = now()
           where workspace_id = $1 and id = $2 and state in ('reserved', 'committed')`,
          [validWorkspaceId, lockedOp.allocationId, execRef]
        );
      } else if (decision.nextStatus === "failed") {
        // Only release capital on confirmed on-chain revert!
        await tx.query(
          `update capital_allocations
           set state = 'released', updated_at = now()
           where workspace_id = $1 and id = $2 and state in ('reserved', 'committed', 'in_flight')`,
          [validWorkspaceId, lockedOp.allocationId]
        );
      } else if (decision.nextStatus === "confirmed") {
        const finalizedExecRef =
          execRef ??
          (decision.proof.verified
            ? await ensureDagExecutionIdInTx(
                tx,
                validWorkspaceId,
                lockedOp,
                confirmedTimestampIso ?? nowIso
              )
            : null);
        const inputSpent = bigIntOrZero(ev?.actualInputAmount ?? "0");
        const feeSpent =
          ev?.feeAssetId && ev.feeAssetId === lockedOp.inputAssetId
            ? bigIntOrZero(ev.actualFeeAmount ?? "0")
            : ZERO;
        const totalFinalized = inputSpent + feeSpent;
        if (totalFinalized > ZERO) {
          await tx.query(
            `update capital_allocations
             set state = case when coalesce(execution_id, $4) is not null then 'finalized' else 'released' end,
                 execution_id = coalesce(execution_id, $4),
                 amount = $3,
                 updated_at = now()
             where workspace_id = $1 and id = $2 and state in ('reserved', 'committed', 'in_flight')`,
            [validWorkspaceId, lockedOp.allocationId, totalFinalized.toString(), finalizedExecRef]
          );
        } else {
          await tx.query(
            `update capital_allocations
             set state = case when coalesce(execution_id, $3) is not null then 'finalized' else 'released' end,
                 execution_id = coalesce(execution_id, $3),
                 updated_at = now()
             where workspace_id = $1 and id = $2 and state in ('reserved', 'committed', 'in_flight')`,
            [validWorkspaceId, lockedOp.allocationId, finalizedExecRef]
          );
        }
      }
    }

    // Update linked cross-chain transfer if applicable.
    if (lockedOp.crossChainTransferId) {
      if (lockedOp.kind === "cross-chain-transfer" && decision.nextStatus === "confirmed") {
        await tx.query(
          `update cross_chain_transfers
           set source_tx_hash = coalesce(source_tx_hash, $3),
               lz_guid = coalesce(lz_guid, $4),
               source_confirmed_at = coalesce(source_confirmed_at, now()),
               status = case when status in ('queued', 'source_submitted') then 'source_confirmed' else status end,
               updated_at = now()
           where workspace_id = $1 and id = $2`,
          [validWorkspaceId, lockedOp.crossChainTransferId, resolvedTxRef, decision.discoveredGuid ?? null]
        );
      } else if (lockedOp.kind === "destination-verify" && decision.nextStatus === "confirmed") {
        const dstStatus =
          lockedOp.outputAssetId === ctx.objective.assetId ? "settled" : "destination_confirmed";
        await tx.query(
          `update cross_chain_transfers
           set destination_tx_id = coalesce(destination_tx_id, $3),
               destination_confirmed_at = coalesce(destination_confirmed_at, now()),
               status = case when status <> 'settled' then $4 else status end,
               updated_at = now()
           where workspace_id = $1 and id = $2`,
          [validWorkspaceId, lockedOp.crossChainTransferId, decision.discoveredDestTxId ?? resolvedTxRef, dstStatus]
        );
      } else if (decision.nextStatus === "reconciliation_required") {
        await tx.query(
          `update cross_chain_transfers
           set status = 'reconciliation_required', updated_at = now()
           where workspace_id = $1 and id = $2 and status not in ('settled', 'failed', 'cancelled')`,
          [validWorkspaceId, lockedOp.crossChainTransferId]
        );
      }
    }

    // Persist deduplicated financial_observations only on terminal confirmed/failed outcomes (never unknown/included).
    if (decision.nextStatus === "confirmed" || decision.nextStatus === "failed") {
      await persistObservationsIdempotently(
        tx,
        validWorkspaceId,
        {
          ...lockedOp,
          txReference: resolvedTxRef,
          explorerUrl: resolvedExplorer,
        },
        decision.proof,
        confirmedTimestampIso ?? nowIso
      );
    }

    const planLockRow = (
      await tx.query<Row>(
        "select status from execution_plans where workspace_id = $1 and id = $2",
        [validWorkspaceId, lockedOp.planId]
      )
    ).rows[0];
    const currentPlanStatus = (planLockRow?.status as ExecutionPlanRecord["status"] | undefined) ?? ctx.plan.status;

    const evalStatus = await evaluateObjectiveSettlementInTx(
      tx,
      validWorkspaceId,
      ctx.objective.id,
      lockedOp.planId
    );
    await updatePlanSummaryInTx(tx, validWorkspaceId, lockedOp.planId, currentPlanStatus, evalStatus);

    const remainingShortfall =
      evalStatus.remainingShortfall ??
      exactSubFloorZero(evalStatus.targetAmount, evalStatus.confirmedAcquiredByExecutions);

    await appendAuditInTx(tx, validWorkspaceId, {
      recordType: "execution_result",
      objectiveId: ctx.objective.id,
      payload: {
        kind: "operation_reconciliation",
        operationId: lockedOp.id,
        planId: lockedOp.planId,
        operationKind: lockedOp.kind,
        previousStatus,
        nextStatus: decision.nextStatus,
        stageStatus: decision.proof.stageStatus,
        txReference: resolvedTxRef,
        manualInterventionRequired: decision.manualInterventionRequired,
        proof: decision.proof,
        objectiveCompleted: evalStatus.completed,
        remainingShortfall,
      },
    });

    await tx.query(
      `insert into agent_events (workspace_id, objective_id, stage, event_type, entity_type, entity_id, detail)
       values ($1, $2, $3, $4, 'operation', $5, $6)`,
      [
        validWorkspaceId,
        ctx.objective.id,
        decision.nextStatus === "reconciliation_required" ? "recover" : "execute",
        `operation_${decision.proof.stageStatus}`,
        lockedOp.id,
        JSON.stringify({
          planId: lockedOp.planId,
          kind: lockedOp.kind,
          previousStatus,
          nextStatus: decision.nextStatus,
          txReference: resolvedTxRef,
          manualInterventionRequired: decision.manualInterventionRequired,
          objectiveCompleted: evalStatus.completed,
          remainingShortfall,
        }),
      ]
    );

    return {
      operationId: lockedOp.id,
      planId: lockedOp.planId,
      previousStatus,
      nextStatus: decision.nextStatus,
      proof: decision.proof,
      idempotentReplay: false,
      objectiveCompleted: evalStatus.completed,
      remainingShortfall,
    };
  });
}
