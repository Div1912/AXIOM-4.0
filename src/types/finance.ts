import type { HcsRecordType } from "@/lib/activity-audit";
import type { LifecycleStageId } from "@/lib/intelligence-workspace";
import type { StoredFinancialObjective } from "@/lib/objectives";
import type { StrategyCategory } from "@/lib/strategy-lab";
import type { StoredTreasuryObligation } from "@/lib/treasury-management";
import type { EvidenceValidityStatus } from "@/lib/trust-center";
import type {
  AllowedFinancialOperation,
  HederaEnvironment,
  OnboardingMode,
  SettlementAsset,
} from "@/types/onboarding";

export type { FinancialPolicy, TreasuryWorkspace } from "@/types/onboarding";
export type FinancialObjective = StoredFinancialObjective;
export type FinancialObligation = StoredTreasuryObligation;

/** Integer amount in the asset's smallest unit, as a decimal string (USDC: 6 decimals, HBAR: 8). */
export type BaseUnits = string;
/** ISO 8601 UTC timestamp. */
export type IsoTimestamp = string;
export type FinancialEnvironment = "demo" | HederaEnvironment;
/** Matches `NetworkConfiguration.id` in `@/lib/networks`. */
export type NetworkId = "hedera-testnet" | "hedera-mainnet" | "unichain-sepolia" | "unichain-mainnet";
export type OperationStatus = "pending" | "awaiting_authorization" | "submitted" | "succeeded" | "failed" | "cancelled";

/** Every persisted record is bound to one workspace and one environment; demo records never mix with live ones. */
export interface WorkspaceScoped {
  id: string;
  workspaceId: string;
  mode: OnboardingMode;
  environment: HederaEnvironment;
  createdAt: IsoTimestamp;
}

export interface WalletAccount extends WorkspaceScoped {
  network: NetworkId;
  address: string;
  role: "settlement" | "funding" | "read_only";
  ownershipVerified: boolean;
}

export interface AssetBalance {
  network: NetworkId;
  address: string;
  assetId: string;
  symbol: SettlementAsset | "ETH";
  decimals: number;
  amount: BaseUnits;
  source: "mirror_node" | "rpc" | "simulation";
  observedAt: IsoTimestamp;
}

export interface Strategy extends WorkspaceScoped {
  objectiveId: string;
  category: StrategyCategory;
  operations: { kind: AllowedFinancialOperation; network: NetworkId; asset: string; amount: BaseUnits }[];
  /** USDC base units. */
  estimatedCost: BaseUnits;
  verification: "unverified" | "passed" | "failed";
  simulated: boolean;
}

export interface Evidence extends WorkspaceScoped {
  providerId: string;
  objectiveId: string | null;
  evidenceType: string;
  contentHash: string | null;
  /** USDC base units. */
  cost: BaseUnits;
  expiresAt: IsoTimestamp | null;
  validity: EvidenceValidityStatus;
  simulated: boolean;
}

export interface SimulationResult extends WorkspaceScoped {
  strategyId: string;
  scenario: string;
  feasible: boolean;
  expectedSettlement: BaseUnits;
  /** USDC base units. */
  expectedCost: BaseUnits;
  failureReasons: string[];
}

export interface ExecutionOperation extends WorkspaceScoped {
  strategyId: string;
  kind: AllowedFinancialOperation;
  network: NetworkId;
  asset: string;
  amount: BaseUnits;
  status: OperationStatus;
  transactionId: string | null;
  authorizationRef: string | null;
  updatedAt: IsoTimestamp;
}

export interface AuditRecord extends WorkspaceScoped {
  recordType: HcsRecordType;
  objectiveId: string | null;
  payloadHash: string;
  hcsTopicId: string | null;
  sequenceNumber: number | null;
  consensusTimestamp: string | null;
}

export interface AgentEvent extends WorkspaceScoped {
  objectiveId: string | null;
  stage: LifecycleStageId;
  message: string;
}
