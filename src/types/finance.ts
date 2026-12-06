import type { LifecycleStageId } from "@/lib/intelligence-workspace";
import type { ObjectiveStatus } from "@/lib/objectives";
import type { StrategyCategory } from "@/lib/strategy-lab";
import type {
  AllowedExecutionNetwork,
  AllowedFinancialOperation,
  DisplayCurrency,
  HederaEnvironment,
  SettlementAsset,
} from "@/types/onboarding";

// Persisted contracts: camelCase mirrors of db/migrations. Local-storage shapes in src/lib stay as import sources.

/** Integer amount in the referenced asset's smallest unit, as a decimal string. Never a float. */
export type BaseUnits = string;
/** ISO 8601 UTC timestamp. */
export type IsoTimestamp = string;
export type FinancialEnvironment = "demo" | HederaEnvironment;
/** Matches `NetworkConfiguration.id` in `@/lib/networks`. */
export type NetworkId = "hedera-testnet" | "hedera-mainnet" | "unichain-sepolia" | "unichain-mainnet";
export type WorkspaceRole = "owner" | "operator" | "approver" | "viewer";
export type ExecutionOperationKind = "local-swap" | "settlement-transfer" | "cross-chain-transfer" | "uniswap-swap";
export type CapitalState = "reserved" | "committed" | "in_flight" | "finalized" | "released";
/** Snake-case keys of the HCS record types shown in the activity audit view. */
export type AuditRecordType =
  | "objective_definition"
  | "financial_state_snapshot"
  | "evidence_acquisition"
  | "strategy_selection"
  | "independent_verification"
  | "financial_authorization"
  | "execution_result"
  | "recovery_decision"
  | "final_settlement"
  | "post_execution_evaluation";
export type EvidenceStatus = "valid" | "unverified" | "conflicting";
export type EvidenceInvalidation = "expired" | "provider_revoked" | "superseded" | "conflicting";

interface Owned {
  id: string;
  workspaceId: string;
  createdAt: IsoTimestamp;
}

export interface WorkspaceRecord {
  id: string;
  ownerId: string;
  name: string;
  environment: FinancialEnvironment;
  settlementNetwork: NetworkId;
  settlementAccountId: string | null;
  settlementAsset: SettlementAsset;
  displayCurrency: DisplayCurrency;
  createdAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
}

/** Proven key ownership of a Hedera account by one user; never spending authority. */
export interface VerifiedWalletRecord {
  network: NetworkId;
  accountId: string;
  userId: string;
  keyType: "ED25519" | "ECDSA_SECP256K1";
  publicKey: string;
  verifiedAt: IsoTimestamp;
}

export interface WalletRecord extends Owned {
  environment: FinancialEnvironment;
  network: NetworkId;
  address: string;
  role: "settlement" | "funding" | "read_only";
  label?: string | null;
  ownershipVerifiedAt: IsoTimestamp | null;
  disabledAt?: IsoTimestamp | null;
}

export interface AssetSnapshotRecord extends Owned {
  walletId: string;
  network: NetworkId;
  assetId: string;
  amount: BaseUnits;
  valuationUsd: string | null;
  source: "mirror_node" | "rpc";
  observedAt: IsoTimestamp;
}

export interface ObligationRecord extends Owned {
  network: NetworkId;
  name: string;
  assetId: string;
  amount: BaseUnits;
  destinationAccountId: string;
  deadline: IsoTimestamp;
  status: "active" | "settled" | "cancelled";
  objectiveId?: string | null;
  /** Optional obligation priority in [1, 100]; higher = higher priority (default 50). */
  priority?: number;
  updatedAt: IsoTimestamp;
}

export interface ObligationInput {
  name: string;
  asset: SettlementAsset;
  amount: BaseUnits;
  destinationAccountId: string;
  deadline: string;
  objectiveId?: string | null;
  /** Optional obligation priority in [1, 100]; higher = higher priority (default 50). */
  priority?: number;
}

export interface TreasuryAssetObservation {
  walletId: string;
  walletAddress: string;
  walletRole: "settlement" | "funding" | "read_only";
  network: NetworkId;
  assetId: string;
  symbol: string;
  decimals: number;
  amount: BaseUnits | null;
  valuationUsd: string | null;
  valuationBasis: "usdc_par" | "unpriced";
  source: "mirror_node" | "rpc" | null;
  observedAt: IsoTimestamp | null;
  stale: boolean;
  availability: "ready" | "stale" | "unavailable";
  tokenAssociated?: boolean | null;
  reservedAmount: BaseUnits;
  committedAmount: BaseUnits;
  inFlightAmount: BaseUnits;
  finalizedAfterObservationAmount: BaseUnits;
  availableAmount: BaseUnits | null;
}

export interface TreasurySummary {
  workspace: WorkspaceRecord;
  policy: FinancialPolicyRecord;
  wallets: WalletRecord[];
  assets: TreasuryAssetObservation[];
  obligations: ObligationRecord[];
  objectives: ObjectiveRecord[];
  allocations: CapitalAllocationRecord[];
  calculationInputs: {
    snapshotMaxAgeMinutes: number;
    evaluatedAt: IsoTimestamp;
    policyVersion: number;
    settlementAssetId: string;
    settlementDecimals: number;
    observationStatus: "ready" | "stale" | "partial" | "unavailable";
    observationErrors: string[];
  };
  metrics: {
    totalValuationUsd: string | null;
    valuationPartial: boolean;
    observedSettlementBalance: BaseUnits | null;
    settlementBalanceStale: boolean;
    reservedCapital: BaseUnits;
    committedCapital: BaseUnits;
    inFlightCapital: BaseUnits;
    availableSettlementLiquidity: BaseUnits | null;
    outstandingObligationsTotal: BaseUnits;
    projectedShortfall: BaseUnits | null;
    externalLiquidityUsd: string;
    objectiveShortfalls: Record<string, BaseUnits | null>;
  };
}

/** USDC limits in base units (6 decimals). */
export interface FinancialPolicyRecord extends Owned {
  version: number;
  maxPerOperationUsdc: BaseUnits;
  maxDailySpendUsdc: BaseUnits;
  maxCapitalExpenditureUsdc: BaseUnits | null;
  maxExecutionCostUsdc: BaseUnits | null;
  maxIntelligenceBudgetUsdc: BaseUnits;
  minTreasuryReserveUsdc: BaseUnits | null;
  maxSlippageBps: number | null;
  requireHumanApproval: boolean;
  allowedNetworks: AllowedExecutionNetwork[];
  allowedOperations: AllowedFinancialOperation[];
  permissions: Record<string, boolean>;
  boundAccountId: string | null;
  createdBy: string | null;
}

export interface ObjectiveRecord extends Owned {
  network: NetworkId;
  name: string;
  description: string;
  objectiveType: "target_settlement_balance";
  destinationAccountId: string;
  assetId: string;
  targetAmount: BaseUnits;
  deadline: IsoTimestamp;
  maxExecutionCostUsdc: BaseUnits;
  maxIntelligenceBudgetUsdc: BaseUnits;
  maxCapitalExpenditureUsdc: BaseUnits;
  minTreasuryReserveUsdc: BaseUnits;
  maxSlippageBps: number;
  constraints: Record<string, unknown>;
  status: ObjectiveStatus;
  updatedAt: IsoTimestamp;
}

export interface StrategyRecord extends Owned {
  objectiveId: string;
  category: StrategyCategory;
  allocations: { network: NetworkId; assetId: string; amount: BaseUnits }[];
  operations: { kind: ExecutionOperationKind; network: NetworkId; assetId: string; amount: BaseUnits }[];
  estimatedSettlement: BaseUnits;
  estimatedCostUsdc: BaseUnits;
  estimatedDeliverySeconds: number | null;
  verification: "unverified" | "passed" | "failed";
  verifiedAt: IsoTimestamp | null;
}

export interface EvidenceProviderRecord extends Owned {
  ensName: string;
  resolvedAddress: string | null;
  serviceCategory: string;
  endpoint: string;
  authorizationScope: string;
  authorizationStatus: "pending" | "authorized" | "restricted";
  ensStatus: "pending" | "resolved" | "unresolved" | "unsupported";
  maxPriceUsdc: BaseUnits;
  verifiedAt: IsoTimestamp | null;
  revokedAt: IsoTimestamp | null;
  updatedAt: IsoTimestamp;
}

export interface EvidenceRecord extends Owned {
  providerId: string;
  objectiveId: string | null;
  evidenceType: string;
  provenance: string;
  contentHash: string | null;
  costUsdc: BaseUnits;
  paymentRef: string | null;
  acquiredAt: IsoTimestamp;
  expiresAt: IsoTimestamp | null;
  verificationStatus: EvidenceStatus;
  invalidatedAt: IsoTimestamp | null;
  invalidationReason: EvidenceInvalidation | null;
}

export interface SimulationRecord extends Owned {
  strategyId: string;
  scenario: string;
  conditions: Record<string, unknown>;
  feasible: boolean;
  expectedSettlement: BaseUnits;
  expectedCostUsdc: BaseUnits;
  failureThresholds: unknown[];
  assumptions: string[];
}

export interface AuthorizationRecord extends Owned {
  policyId: string;
  objectiveId: string;
  strategyId: string;
  approvedOperations: ExecutionOperationKind[];
  maxAmountUsdc: BaseUnits;
  authorizedBy: string;
  reference: string;
  expiresAt: IsoTimestamp;
  revokedAt: IsoTimestamp | null;
}

export interface ExecutionRecord extends Owned {
  objectiveId: string;
  strategyId: string;
  authorizationId: string;
  status: "pending" | "executing" | "recovering" | "settled" | "failed" | "cancelled";
  idempotencyKey: string;
  startedAt: IsoTimestamp | null;
  finishedAt: IsoTimestamp | null;
  updatedAt: IsoTimestamp;
}

export interface ExecutionOperationRecord extends Owned {
  executionId: string;
  walletId: string;
  network: NetworkId;
  sequence: number;
  kind: ExecutionOperationKind;
  assetId: string;
  amount: BaseUnits;
  feeAssetId: string | null;
  feeAmount: BaseUnits | null;
  idempotencyKey: string;
  transactionId: string | null;
  status: "pending" | "submitted" | "confirmed" | "failed";
  submittedAt: IsoTimestamp | null;
  confirmedAt: IsoTimestamp | null;
  updatedAt: IsoTimestamp;
}

export interface CapitalAllocationRecord extends Owned {
  walletId: string;
  network: NetworkId;
  assetId: string;
  amount: BaseUnits;
  state: CapitalState;
  obligationId: string | null;
  objectiveId: string | null;
  executionId: string | null;
  updatedAt: IsoTimestamp;
}

export interface AuditRecord extends Owned {
  sequence: string;
  objectiveId: string | null;
  recordType: AuditRecordType;
  payload: unknown;
  previousHash: string | null;
  recordHash: string;
  hcsTopicId: string | null;
  hcsSequenceNumber: string | null;
  hcsConsensusTimestamp: string | null;
  anchoredAt: IsoTimestamp | null;
  verifiedAt: IsoTimestamp | null;
}

export interface AgentEventRecord {
  id: string;
  workspaceId: string;
  objectiveId: string | null;
  /** Set for orchestration events; runSeq is the gap-free per-run replay cursor. */
  runId?: string | null;
  runSeq?: number | null;
  stage: LifecycleStageId;
  eventType: string;
  entityType: "objective" | "strategy" | "evidence" | "simulation" | "authorization" | "execution" | "operation" | "decision" | null;
  entityId: string | null;
  detail: Record<string, unknown>;
  occurredAt: IsoTimestamp;
}

export type AgentRunStatus = "queued" | "running" | "waiting" | "blocked" | "completed" | "failed" | "cancelled";
export type AgentTaskStatus = "pending" | "running" | "completed" | "skipped" | "blocked" | "failed" | "cancelled";
export interface AgentFailure {
  code: string;
  message: string;
  retryable: boolean;
}

/** Orchestration state only: a completed run means analysis finished, never that funds settled. */
export interface AgentRunRecord extends Owned {
  objectiveId: string;
  initiatedBy: string;
  policyVersion: number;
  objectiveRevision: string;
  stage: Exclude<LifecycleStageId, "verify">;
  status: AgentRunStatus;
  deadline: IsoTimestamp;
  result: Record<string, unknown>;
  failure: AgentFailure | null;
  cancelledAt: IsoTimestamp | null;
  eventCount: number;
  updatedAt: IsoTimestamp;
}

export interface AgentTaskRecord {
  id: string;
  runId: string;
  key: string;
  stage: AgentRunRecord["stage"];
  position: number;
  dependsOn: string[];
  status: AgentTaskStatus;
  attempts: number;
  maxAttempts: number;
  notBefore: IsoTimestamp;
  result: Record<string, unknown> | null;
  error: AgentFailure | null;
  updatedAt: IsoTimestamp;
}

export type MemoryKind = "balance" | "condition" | "observation" | "evidence" | "strategy" | "simulation" | "execution" | "configuration";
export type MemoryClassification = "verified" | "unverified" | "estimate" | "simulation" | "execution_outcome" | "configuration";

/** One classified historical record; amount is in base units of (network, assetId) with decimals when known. */
export interface MemoryRecord {
  id: string;
  workspaceId: string;
  environment: FinancialEnvironment;
  kind: MemoryKind;
  classification: MemoryClassification;
  network: string | null;
  assetId: string | null;
  decimals: number | null;
  objectiveId: string | null;
  amount: BaseUnits | null;
  source: string;
  observedAt: IsoTimestamp;
  detail: Record<string, unknown>;
}

export type ConditionKind = "liquidity_shortfall" | "obligation_shortfall" | "obligation_due" | "objective_expired" | "observation_stale"
  | "network_unavailable" | "evidence_expired" | "provider_revoked" | "tasks_interrupted" | "execution_paused";

export interface MonitoringConditionRecord {
  id: string;
  workspaceId: string;
  objectiveId: string | null;
  kind: ConditionKind;
  subject: string;
  detail: Record<string, unknown>;
  basis: Record<string, unknown>;
  firstDetectedAt: IsoTimestamp;
  lastObservedAt: IsoTimestamp;
  resolvedAt: IsoTimestamp | null;
}

export type SchedulerStatus = "configured" | "operational" | "unavailable" | "disabled" | "unverified";

export interface WorkspaceMonitoringRecord {
  workspaceId: string;
  enabled: boolean;
  intervalMinutes: 5 | 15 | 30 | 60;
  enabledBy: string | null;
  nextCheckAt: IsoTimestamp | null;
  lastCheckedAt: IsoTimestamp | null;
  lastSucceededAt: IsoTimestamp | null;
  lastError: string | null;
  updatedAt: IsoTimestamp;
}

export interface FinancialObservationRecord extends Owned {
  kind: "execution_cost" | "delivery_time" | "settlement_outcome" | "evidence_reliability" | "model_calibration";
  executionId: string | null;
  providerId: string | null;
  network: NetworkId | null;
  assetId: string | null;
  estimatedAmount: BaseUnits | null;
  observedAmount: BaseUnits | null;
  estimatedSeconds: number | null;
  observedSeconds: number | null;
  detail: Record<string, unknown>;
  source: "mirror_node" | "rpc" | "execution_receipt" | "evidence_provider" | "user";
  verification: "verified" | "unverified" | "estimate";
  observedAt: IsoTimestamp;
}

// Phase 05.03-05.08 Shared Web3 Infrastructure Contracts -------------------------------------------------------

export type ApprovedOperationKind =
  | ExecutionOperationKind
  | "evidence-purchase";

export interface UniswapQuoteResult {
  id: string;
  network: "unichain-sepolia" | "unichain-mainnet";
  chainId: 1301 | 130;
  protocol: "uniswap-v3" | "uniswap-v4" | "uniswap-trading-api";
  router: string;
  pool: string | null;
  feeTier: number | null;
  mode: "exact_input" | "exact_output";
  tokenIn: string;
  tokenOut: string;
  inputDecimals: number;
  outputDecimals: number;
  amountIn: BaseUnits;
  maxAmountIn: BaseUnits;
  expectedOut: BaseUnits;
  minOut: BaseUnits;
  priceImpactBps: number;
  slippageBps: number;
  estimatedGas: BaseUnits;
  gasPriceWei: BaseUnits;
  estimatedNetworkFeeWei: BaseUnits;
  allowanceRequired: boolean;
  currentAllowance: BaseUnits;
  simulationStatus: "succeeded" | "failed" | "unavailable";
  simulationDetail: string;
  quotedAt: IsoTimestamp;
  expiresAt: IsoTimestamp;
  calldata: `0x${string}` | null;
  valueWei: BaseUnits;
  provenance: string;
}

export type CrossChainTransferStatus =
  | "queued"
  | "source_submitted"
  | "source_confirmed"
  | "in_flight"
  | "destination_confirmed"
  | "settled"
  | "reconciliation_required"
  | "failed"
  | "cancelled";

export interface CrossChainRouteLeg {
  legIndex: number;
  network: NetworkId;
  protocol: "uniswap-v3" | "uniswap-v4" | "usdt0-oft-v2" | "saucerswap-v2" | "saucerswap-v1";
  kind: ExecutionOperationKind;
  inputAsset: string;
  outputAsset: string;
  amountIn: BaseUnits;
  expectedOut: BaseUnits;
  minOut: BaseUnits;
  estimatedFee: BaseUnits;
  feeAsset: string;
  available: boolean;
  detail: string;
}

export interface CrossChainRouteQuote {
  id: string;
  sourceNetwork: NetworkId;
  destinationNetwork: NetworkId;
  supported: boolean;
  availabilityReason: string;
  routeKind: "hedera_local" | "cross_chain" | "mixed";
  legs: CrossChainRouteLeg[];
  inputAmount: BaseUnits;
  expectedDestinationOut: BaseUnits;
  minDestinationOut: BaseUnits;
  estimatedBridgeFeeWei: BaseUnits;
  estimatedDeliverySeconds: number;
  destinationCompatibility: {
    accountExists: boolean;
    usdt0Associated: boolean;
    usdcAssociated: boolean;
    autoAssociationEnabled: boolean;
    ready: boolean;
    detail: string;
  };
  quotedAt: IsoTimestamp;
  expiresAt: IsoTimestamp;
}

export interface CrossChainTransferRecord extends Owned {
  objectiveId: string;
  executionId: string | null;
  operationId: string | null;
  allocationId: string | null;
  protocol: "usdt0-oft-v2";
  sourceNetwork: NetworkId;
  destinationNetwork: NetworkId;
  sourceEid: number;
  destinationEid: number;
  sourceToken: string;
  destinationToken: string;
  senderAddress: string;
  recipientAddress: string;
  amountIn: BaseUnits;
  minAmountOut: BaseUnits;
  nativeFeeWei: BaseUnits;
  lzGuid: string | null;
  sourceTxHash: string | null;
  destinationTxId: string | null;
  status: CrossChainTransferStatus;
  quotePayload: Record<string, unknown>;
  recoveryContext: Record<string, unknown>;
  sourceConfirmedAt: IsoTimestamp | null;
  destinationConfirmedAt: IsoTimestamp | null;
  updatedAt: IsoTimestamp;
}

export interface EnsResolvedProvider {
  ensName: string;
  normalizedName: string;
  resolvedAddress: `0x${string}` | null;
  reverseName: string | null;
  reverseMatch: boolean;
  resolverAddress: `0x${string}` | null;
  ensStatus: "resolved" | "unresolved" | "unsupported";
  ensVersionNote: string;
  endpoint: string | null;
  paymentDestination: `0x${string}` | null;
  paymentNetwork: string | null;
  agentContext: string | null;
  agentRegistryRef: string | null;
  draftStandardsUsed: string[];
  applicationExtensions: string[];
  checkedAt: IsoTimestamp;
  detail: string;
}

export interface SignedEvidenceEnvelope {
  evidenceType: string;
  providerEns: string;
  signerAddress: `0x${string}`;
  signature: `0x${string}`;
  issuedAt: IsoTimestamp;
  expiresAt: IsoTimestamp;
  contentHash: string;
  schemaVersion: string;
  payload: Record<string, unknown>;
  provenance: string;
}

export interface X402PaymentRequirement {
  x402Version: number;
  scheme: "exact" | "upto";
  network: string;
  maxAmountRequired: BaseUnits;
  asset: string;
  payTo: string;
  maxTimeoutSeconds: number;
  resource: string;
  description?: string;
  extra?: Record<string, unknown>;
}

export interface X402PaymentRecord extends Owned {
  providerId: string;
  objectiveId: string | null;
  evidenceId: string | null;
  authorizationId: string | null;
  endpoint: string;
  scheme: "exact" | "upto";
  network: string;
  asset: string;
  amount: BaseUnits;
  payTo: string;
  nonce: string;
  idempotencyKey: string;
  facilitatorUrl: string | null;
  requirements: Record<string, unknown>;
  paymentPayload: Record<string, unknown> | null;
  paymentResponse: Record<string, unknown> | null;
  txHash: string | null;
  status: "authorized" | "verifying" | "verified" | "settling" | "settled" | "uncertain" | "failed" | "cancelled";
  error: string | null;
  expiresAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
}

export interface HcsTopicRecord extends Owned {
  network: NetworkId;
  topicId: string;
  memo: string;
  submitKeyRequired: boolean;
  createdTxId: string | null;
  verifiedAt: IsoTimestamp | null;
  active: boolean;
  updatedAt: IsoTimestamp;
}

export interface HcsAnchorReceipt {
  topicId: string;
  transactionId: string;
  sequenceNumber: string;
  consensusTimestamp: string;
  messageHash: string;
  mirrorVerified: boolean;
  explorerUrl: string;
  anchoredAt: IsoTimestamp;
}

export interface AgentCapabilityClaim {
  capabilityId: string;
  status: "configured" | "available" | "unavailable" | "unauthorized" | "unsupported" | "unverified";
  networks: NetworkId[];
  mutation: boolean;
  requiresAuthorization: boolean;
  detail: string;
}

export interface AgentIdentityRecord extends Owned {
  environment: FinancialEnvironment;
  controllerUserId: string;
  controllerAccount: string;
  hcs14Uaid: string;
  did: string;
  displayName: string;
  capabilityManifest: Record<string, unknown>;
  manifestHash: string;
  capabilityClaims: AgentCapabilityClaim[];
  status: "active" | "rotated" | "revoked";
  registrationState: "local_only" | "hcs_anchored" | "erc8004_registered";
  hcsTopicId: string | null;
  hcsSequenceNumber: string | null;
  hcsConsensusTimestamp: string | null;
  hcsTransactionId: string | null;
  erc8004ChainId: number | null;
  erc8004Registry: string | null;
  erc8004AgentId: string | null;
  erc8004TxHash: string | null;
  rotatedFromId: string | null;
  revokedAt: IsoTimestamp | null;
  revocationReason: string | null;
  updatedAt: IsoTimestamp;
}
