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
export type ExecutionOperationKind = "local-swap" | "settlement-transfer" | "cross-chain-transfer";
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
  updatedAt: IsoTimestamp;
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
  entityType: "objective" | "strategy" | "evidence" | "simulation" | "authorization" | "execution" | "operation" | null;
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
