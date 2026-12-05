import type {
  BaseUnits,
  ExecutionOperationKind,
  FinancialEnvironment,
  IsoTimestamp,
  NetworkId,
} from "@/types/finance";
import type { RecoveryTrigger } from "@/lib/server/intelligence-recovery";

// Frozen shared contracts for Phase 08 (Multi-Step Execution, Safety, Cross-Chain, Reconciliation, Recovery, Lifecycle).

export type PlanOperationKind =
  | ExecutionOperationKind
  | "token-association"
  | "allowance-approval"
  | "saucerswap-v2-swap"
  | "destination-verify"
  | "evidence-purchase"
  | "hcs-anchor"
  | "reconcile";

export type PlanOperationStatus =
  | "planned"
  | "awaiting_authorization"
  | "authorized"
  | "reserved"
  | "ready"
  | "submitting"
  | "submitted"
  | "confirming"
  | "confirmed"
  | "reconciliation_required"
  | "failed"
  | "blocked"
  | "cancelled";

export type ExecutionPlanStatus =
  | "planned"
  | "awaiting_authorization"
  | "authorized"
  | "executing"
  | "paused"
  | "recovering"
  | "completed"
  | "abstained"
  | "failed"
  | "cancelled";

export type ReconciliationStageStatus =
  | "pending"
  | "prepared"
  | "broadcast"
  | "included"
  | "confirmed_final"
  | "settlement_verified"
  | "reconciliation_required"
  | "failed";

export interface OperationDependencyNode {
  operationKey: string;
  sequenceOrder: number;
  kind: PlanOperationKind;
  network: NetworkId;
  protocol: string;
  inputAssetId: string;
  outputAssetId: string | null;
  inputAmount: BaseUnits;
  expectedOutputAmount: BaseUnits | null;
  minOutputAmount: BaseUnits | null;
  maxFeeUsdc: BaseUnits;
  dependsOnKeys: string[];
  preconditions: string[];
  expectedEffects: Record<string, unknown>;
  settlementVerification: Record<string, unknown>;
  expiresAt: IsoTimestamp | null;
}

export interface ExecutionPlanRecord {
  id: string;
  workspaceId: string;
  environment: FinancialEnvironment;
  objectiveId: string;
  objectiveRevision: string;
  decisionId: string;
  strategyId: string;
  strategyRevision: string;
  worldRevisionHash: string;
  policyVersion: number;
  recoveryRevision: number;
  parentPlanId: string | null;
  status: ExecutionPlanStatus;
  remainingShortfall: BaseUnits;
  confirmedSettled: BaseUnits;
  actualFeesUsdc: BaseUnits;
  recoveryBudgetRemainingUsdc: BaseUnits;
  expiresAt: IsoTimestamp;
  pausedAt: IsoTimestamp | null;
  pauseReason: string | null;
  completedAt: IsoTimestamp | null;
  payload: Record<string, unknown>;
  createdAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
}

export interface ExecutionPlanOperationRecord extends OperationDependencyNode {
  id: string;
  workspaceId: string;
  planId: string;
  executionId: string | null;
  walletId: string | null;
  authorizationId: string | null;
  allocationId: string | null;
  crossChainTransferId: string | null;
  status: PlanOperationStatus;
  submissionCount: number;
  txReference: string | null;
  explorerUrl: string | null;
  actualInputAmount: BaseUnits | null;
  actualOutputAmount: BaseUnits | null;
  actualFeeAmount: BaseUnits | null;
  actualFeeAssetId: string | null;
  reconciliationStatus: ReconciliationStageStatus;
  reconciliationEvidence: Record<string, unknown>;
  leaseOwner: string | null;
  leaseExpiresAt: IsoTimestamp | null;
  fence: string;
  submittedAt: IsoTimestamp | null;
  confirmedAt: IsoTimestamp | null;
  createdAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
}

export interface AuthorizationBindingSpec {
  workspaceId: string;
  objectiveId: string;
  objectiveRevision: string;
  decisionId: string;
  strategyId: string;
  strategyRevision: string;
  worldRevisionHash: string;
  planId: string;
  operationId?: string;
  policyId: string;
  policyVersion: number;
  approvedOperations: PlanOperationKind[];
  approvedNetworks: NetworkId[];
  approvedAssets: string[];
  approvedContracts: string[];
  recipient: string;
  maxInputAmount: BaseUnits;
  minOutputAmount: BaseUnits;
  maxTotalFeesUsdc: BaseUnits;
  intelligenceBudgetUsdc: BaseUnits;
  recoveryBudgetUsdc: BaseUnits;
  slippageBps: number;
  mode: "agent" | "wallet";
  signerAccount: string;
  expiresAt: IsoTimestamp;
}

export interface ScopedAuthorizationRecord {
  authorizationId: string;
  intentHash: string;
  reference: string;
  binding: AuthorizationBindingSpec;
  allocationIds: string[];
  expiresAt: IsoTimestamp;
  revokedAt: IsoTimestamp | null;
}

export interface CapitalReservationRequest {
  walletId: string;
  network: NetworkId;
  assetId: string;
  amount: BaseUnits;
  objectiveId: string;
  executionId?: string;
  planId?: string;
  operationId?: string;
}

export interface SubmissionAttemptRecord {
  id: string;
  workspaceId: string;
  planId: string;
  operationId: string;
  attemptNumber: number;
  mode: "agent" | "wallet";
  signerAccount: string;
  intentHash: string;
  txReference: string | null;
  outcome:
    | "precheck_rejected"
    | "submitted"
    | "confirmed"
    | "reverted"
    | "timeout_uncertain"
    | "cancelled_before_submit"
    | "duplicate_blocked";
  errorCode: string | null;
  errorMessage: string | null;
  rawEvidence: Record<string, unknown>;
  createdAt: IsoTimestamp;
}

export interface TransactionReferenceEvidence {
  network: NetworkId;
  protocol: string;
  txReference: string;
  explorerUrl: string | null;
  sender: string | null;
  recipient: string | null;
  contractAddressOrId: string | null;
  inputAssetId: string | null;
  actualInputAmount: BaseUnits | null;
  outputAssetId: string | null;
  actualOutputAmount: BaseUnits | null;
  feeAssetId: string | null;
  actualFeeAmount: BaseUnits | null;
  blockOrConsensusRef: string | null;
  confirmations: number;
  reorgSafe: boolean;
}

export interface SettlementProof {
  verified: boolean;
  stageStatus: ReconciliationStageStatus;
  checks: Array<{ check: string; passed: boolean; detail: string }>;
  evidence: TransactionReferenceEvidence | null;
  verifiedAt: IsoTimestamp;
  reason: string;
}

export interface ReconciliationResult {
  operationId: string;
  planId: string;
  previousStatus: PlanOperationStatus;
  nextStatus: PlanOperationStatus;
  proof: SettlementProof;
  idempotentReplay: boolean;
  objectiveCompleted: boolean;
  remainingShortfall: BaseUnits;
}

export interface RecoveryRevisionRecord {
  id: string;
  workspaceId: string;
  objectiveId: string;
  planId: string;
  fromRevision: number;
  toRevision: number;
  trigger: RecoveryTrigger | string;
  remainingShortfall: BaseUnits;
  recoveredAllocationActions: Array<Record<string, unknown>>;
  lateArrivalHandled: boolean;
  status: "proposed" | "verified" | "abstained" | "blocked" | "superseded";
  decisionId: string | null;
  payload: Record<string, unknown>;
  createdAt: IsoTimestamp;
}

export type ExecutionLifecycleControlAction =
  | "start"
  | "pause"
  | "resume"
  | "cancel_unsubmitted"
  | "retry_safe"
  | "request_reconcile"
  | "trigger_reassessment";

export interface ExecutionOverviewSnapshot {
  plan: ExecutionPlanRecord;
  operations: ExecutionPlanOperationRecord[];
  attempts: SubmissionAttemptRecord[];
  recoveryRevisions: RecoveryRevisionRecord[];
  capitalSummary: {
    reserved: BaseUnits;
    committed: BaseUnits;
    inFlight: BaseUnits;
    finalized: BaseUnits;
    released: BaseUnits;
  };
  objectiveSettlement: {
    targetAmount: BaseUnits;
    confirmedSettled: BaseUnits;
    remainingShortfall: BaseUnits;
    completed: boolean;
  };
}
