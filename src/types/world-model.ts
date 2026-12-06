import type {
  BaseUnits,
  ExecutionOperationKind,
  FinancialEnvironment,
  FinancialPolicyRecord,
  IsoTimestamp,
  NetworkId,
  ObjectiveRecord,
  ObligationRecord,
} from "@/types/finance";

// Frozen shared contracts for Phase 06 (Financial World Model) and Phase 07 (Core Intelligence Engine).

export type EpistemicState = "observed" | "derived" | "estimated" | "simulated" | "unknown";

export type FreshnessStatus = "fresh" | "stale" | "expired" | "missing";

/** Canonical asset identity: always bound to verified network + token identifier, never symbol alone. */
export interface AssetIdentity {
  key: `${NetworkId}::${string}`;
  network: NetworkId;
  assetId: string;
  symbol: string;
  decimals: number;
}

export interface StampedObservationMeta {
  epistemic: EpistemicState;
  source: string;
  observedAt: IsoTimestamp | null;
  freshness: FreshnessStatus;
  ageMs: number | null;
  verified: boolean;
  blockOrConsensusRef: string | null;
}

// 06.01 Financial State Representation ---------------------------------------------------------------------------

export interface AssetCapitalLedger {
  asset: AssetIdentity;
  walletId: string;
  walletAddress: string;
  walletRole: "settlement" | "funding" | "read_only";
  /** Null when balance has never been observed or observation failed — NEVER coerced to "0". */
  observedTotal: BaseUnits | null;
  availableCapital: BaseUnits | null;
  reservedCapital: BaseUnits;
  committedCapital: BaseUnits;
  inFlightCapital: BaseUnits;
  finalizedCapital: BaseUnits;
  tokenAssociated: boolean | null;
  allowances: Record<string, BaseUnits>;
  meta: StampedObservationMeta;
}

export interface StateInconsistency {
  code:
    | "conflicting_observations"
    | "over_allocated_wallet"
    | "inflight_counted_on_destination"
    | "stale_settlement_observation"
    | "missing_wallet_observation"
    | "network_unavailable";
  severity: "warning" | "blocking";
  subject: string;
  detail: string;
}

export interface FinancialStateSnapshot {
  snapshotId: string;
  revisionHash: string;
  workspaceId: string;
  environment: FinancialEnvironment;
  capturedAt: IsoTimestamp;
  settlementNetwork: NetworkId;
  settlementAsset: AssetIdentity;
  policy: FinancialPolicyRecord;
  ledgers: AssetCapitalLedger[];
  /** Aggregate across verified settlement wallets; null if any settlement wallet lacks a valid observation. */
  settlementTotals: {
    observedBalance: BaseUnits | null;
    availableCapital: BaseUnits | null;
    reservedCapital: BaseUnits;
    committedCapital: BaseUnits;
    inFlightIncomingExcluded: BaseUnits;
    finalizedCapital: BaseUnits;
    epistemic: EpistemicState;
  };
  obligations: ObligationRecord[];
  objectives: ObjectiveRecord[];
  pendingOperationsCount: number;
  pendingCrossChainCount: number;
  activeAuthorizationsCount: number;
  networkAvailability: Record<NetworkId, { status: "available" | "unavailable" | "unverified"; detail: string }>;
  inconsistencies: StateInconsistency[];
}

// 06.02 Market & Executable Liquidity Model ----------------------------------------------------------------------

export type RouteFeasibilityStatus =
  | "supported"
  | "available"
  | "authorized"
  | "economically_feasible"
  | "temporally_feasible"
  | "recoverable"
  | "unverified"
  | "unavailable";

export interface RouteCostBreakdown {
  protocolFeeBaseUnits: BaseUnits;
  protocolFeeAsset: AssetIdentity;
  networkFeeBaseUnits: BaseUnits;
  networkFeeAsset: AssetIdentity;
  bridgeFeeBaseUnits: BaseUnits;
  bridgeFeeAsset: AssetIdentity | null;
  /** Total estimated execution cost in settlement USDC base units when convertible; null when unpriced (never double counted). */
  totalEstimatedCostUsdc: BaseUnits | null;
}

export interface ExecutableRouteCandidate {
  routeId: string;
  category: "hedera_local" | "cross_chain" | "mixed";
  protocols: string[];
  operations: ExecutionOperationKind[];
  sourceAsset: AssetIdentity;
  destinationAsset: AssetIdentity;
  mode: "exact_input" | "exact_output";
  requestedAmount: BaseUnits;
  /** Spot reference only — never treated as proof that requestedAmount can be acquired. */
  spotReferenceOut: BaseUnits | null;
  /** Executable quote output/input; null when route is unavailable or size exceeds pool depth. */
  executableAmountIn: BaseUnits | null;
  executableExpectedOut: BaseUnits | null;
  executableMinOut: BaseUnits | null;
  priceImpactBps: number | null;
  maxSlippageBps: number;
  poolReserves: { reserveIn: BaseUnits; reserveOut: BaseUnits } | null;
  minimumTransactionAmount: BaseUnits;
  approvalRequired: boolean;
  associationSatisfied: boolean;
  destinationCompatible: boolean;
  estimatedSettlementSeconds: number | null;
  quotedAt: IsoTimestamp | null;
  expiresAt: IsoTimestamp | null;
  costs: RouteCostBreakdown;
  feasibility: Record<RouteFeasibilityStatus, boolean>;
  primaryStatus: RouteFeasibilityStatus;
  blockers: string[];
  epistemic: EpistemicState;
}

export interface MarketLiquiditySnapshot {
  workspaceId: string;
  environment: FinancialEnvironment;
  objectiveId: string | null;
  evaluatedAt: IsoTimestamp;
  targetAsset: AssetIdentity;
  requiredAmount: BaseUnits;
  candidates: ExecutableRouteCandidate[];
  limitations: string[];
}

// 06.03 Financial Uncertainty & Risk Model -----------------------------------------------------------------------

export interface WilsonInterval {
  successes: number;
  trials: number;
  pointEstimate: number | null;
  lower: number;
  upper: number;
  confidenceLevel: number;
}

export interface QuantileSummary {
  sampleSize: number;
  min: number;
  p10: number;
  p25: number;
  p50: number;
  p75: number;
  p90: number;
  max: number;
  unit: string;
}

export type StressScenarioId =
  | "liquidity_deterioration"
  | "increased_fees"
  | "adverse_price_movement"
  | "delayed_settlement"
  | "network_interruption"
  | "evidence_failure"
  | "partial_capital_availability";

export interface ScenarioEvaluation {
  scenarioId: StressScenarioId;
  description: string;
  conservativeCostUsdc: BaseUnits | null;
  conservativeSettlementOut: BaseUnits | null;
  conservativeDurationSeconds: number | null;
  feasibleUnderScenario: boolean;
  shortfallUnderScenario: BaseUnits;
  violatesDeadline: boolean;
  assumptions: string[];
}

export interface SharedRiskDependency {
  dependencyType: "network" | "bridge" | "liquidity_pool" | "evidence_provider";
  identifier: string;
  affectedRouteIds: string[];
  correlationNote: string;
}

export interface RouteRiskAssessment {
  routeId: string;
  estimationMode: "empirical" | "conservative_scenario_fallback";
  sampleSize: number;
  minRequiredSamples: number;
  quoteToFillBpsQuantiles: QuantileSummary | null;
  durationSecondsQuantiles: QuantileSummary | null;
  failureRateWilson: WilsonInterval | null;
  scenarios: ScenarioEvaluation[];
  minimaxWorstCaseRegretUsdc: BaseUnits | null;
  robustFeasible: boolean;
  observationsUsed: string[];
  assumptions: string[];
  limitations: string[];
  applicableConditions: Record<string, unknown>;
}

export interface FinancialRiskSnapshot {
  workspaceId: string;
  environment: FinancialEnvironment;
  objectiveId: string | null;
  evaluatedAt: IsoTimestamp;
  routeAssessments: RouteRiskAssessment[];
  sharedDependencies: SharedRiskDependency[];
  insufficientHistoryFallbackActive: boolean;
  limitations: string[];
}

// 06.04 Contextual Evidence Intelligence -------------------------------------------------------------------------

export type EvidenceValidationCheck =
  | "signature_validity"
  | "approved_provider"
  | "asset_network_match"
  | "timestamp_consistency"
  | "freshness"
  | "completeness"
  | "contextual_relevance"
  | "no_conflicting_claims"
  | "not_duplicate"
  | "provider_not_revoked";

export interface ValidatedEvidenceRecord {
  evidenceId: string;
  providerId: string;
  providerEns: string;
  /** Signature authenticity does NOT imply factual accuracy. */
  authenticityVerified: boolean;
  /** Factual/contextual usability for new decisions after all 10 validation checks. */
  eligibleForNewDecisions: boolean;
  validityAtAcquisition: "valid" | "unverified" | "conflicting";
  currentStatus: "valid" | "expired" | "provider_revoked" | "superseded" | "conflicting" | "unverified" | "context_mismatch";
  checks: Record<EvidenceValidationCheck, boolean>;
  signalType: string;
  applicableNetworks: NetworkId[];
  applicableAssets: string[];
  acquiredAt: IsoTimestamp;
  observedAt: IsoTimestamp | null;
  expiresAt: IsoTimestamp | null;
  costUsdc: BaseUnits;
  contentHash: string | null;
  /** Null when historical provider accuracy observations are insufficient — never invented. */
  historicalReliability: {
    verifiedSampleSize: number;
    accurateCount: number;
    wilson95: WilsonInterval | null;
    status: "empirical" | "insufficient_data";
  };
  sanitizedClaims: Record<string, unknown>;
  rejectionReasons: string[];
}

export interface EvidenceOverlapCluster {
  clusterKey: string;
  signalType: string;
  providerIds: string[];
  evidenceIds: string[];
  redundantAcquisitionBlocked: boolean;
  reason: string;
}

export interface EvidenceIntelligenceSnapshot {
  workspaceId: string;
  environment: FinancialEnvironment;
  objectiveId: string | null;
  evaluatedAt: IsoTimestamp;
  records: ValidatedEvidenceRecord[];
  validEvidenceIds: string[];
  conflictingClaimsDetected: boolean;
  overlapClusters: EvidenceOverlapCluster[];
  invalidatedDependencyCount: number;
  evsiInputs: {
    remainingIntelligenceBudgetUsdc: BaseUnits;
    unresolvedUncertaintyDimensions: string[];
    eligibleCandidateProviders: Array<{
      providerId: string;
      ensName: string;
      serviceCategory: string;
      maxPriceUsdc: BaseUnits;
      redundantWithActiveEvidence: boolean;
    }>;
  };
  limitations: string[];
}

// 06.05 Temporal Financial Model & Dynamic Liquidity Horizon -----------------------------------------------------

export interface LiquidityBucketBreakdown {
  currentlyAvailable: BaseUnits | null;
  confirmedFutureCommitments: BaseUnits;
  estimatedIncoming: BaseUnits;
  conditionalLiquidity: BaseUnits;
  uncertainLiquidity: BaseUnits;
  unavailableLiquidity: BaseUnits;
}

export interface LiquidityTimelinePoint {
  timestamp: IsoTimestamp;
  label: string;
  eventKind: "now" | "obligation_due" | "transfer_eta" | "quote_expiry" | "evidence_expiry" | "objective_deadline";
  /** Confirmed available settlement balance minus prior due commitments; NEVER includes expected/in-flight incoming funds. */
  confirmedProjectedAvailable: BaseUnits | null;
  cumulativeCommitmentsDue: BaseUnits;
  projectedShortfall: BaseUnits | null;
  expiredQuoteIds: string[];
  expiredEvidenceIds: string[];
}

export interface OperationTimingNode {
  nodeId: string;
  label: string;
  dependsOn: string[];
  expectedSeconds: number;
  conservativeSeconds: number;
  expiresAt?: IsoTimestamp | null;
}

export interface CriticalPathAssessment {
  routeId: string;
  expectedCriticalPathSeconds: number;
  conservativeCriticalPathSeconds: number;
  remainingTimeSeconds: number;
  latestSafeStartAt: IsoTimestamp;
  expectedRemainingSlackSeconds: number;
  conservativeRemainingSlackSeconds: number;
  temporallyFeasibleExpected: boolean;
  temporallyFeasibleConservative: boolean;
  expiredInputsAtExecution: string[];
  criticalNodeIds: string[];
}

export type FundingTimingMode = "fund_immediately" | "staged_funding" | "wait_and_defer";

export interface ScheduledFundingTranche {
  trancheId: string;
  obligationIds: string[];
  includesObjectiveTarget: boolean;
  amountUsdc: BaseUnits;
  dueAt: IsoTimestamp;
  latestSafeStartAt: IsoTimestamp;
  leadTimeSeconds: number;
  safetyBufferSeconds: number;
  deferrableSeconds: number;
  executeImmediately: boolean;
  priority: number;
}

export interface FundingTimingModeEvaluation {
  mode: FundingTimingMode;
  feasible: boolean;
  immediateFundingAmountUsdc: BaseUnits;
  deferredFundingAmountUsdc: BaseUnits;
  executionFeeUsdc: BaseUnits;
  estimatedSlippageUsdc: BaseUnits;
  holdingYieldOrSlippageCostUsdc: BaseUnits;
  opportunityCostUsdc: BaseUnits;
  expectedCostUsdc: BaseUnits;
  avoidedPrematureLiquidationUsdc: BaseUnits;
  trancheCount: number;
  tranches: ScheduledFundingTranche[];
  infeasibilityReasons: string[];
  rationale: string;
}

export interface FundingTimingComparison {
  evaluatedAt: IsoTimestamp;
  recommendedTimingMode: FundingTimingMode;
  recommendedRationale: string;
  currentlyAvailableUsdc: BaseUnits | null;
  effectiveReserveUsdc: BaseUnits;
  cumulativeHorizonShortfallUsdc: BaseUnits | null;
  deferralSafetyMarginSeconds: number | null;
  assumptions: {
    annualOpportunityRateBps: number;
    prematureLiquidationSpreadBps: number;
    conservativeLeadSeconds: number;
    safetyBufferSeconds: number;
    estimatedFeePerTrancheUsdc: BaseUnits;
    estimatedSlippageBps: number;
  };
  modes: Record<FundingTimingMode, FundingTimingModeEvaluation>;
}

export interface PrioritizedObligationAllocation {
  obligationId: string;
  name: string;
  deadline: IsoTimestamp;
  priority: number;
  windowId: string;
  totalAmount: BaseUnits;
  preReservedAmount: BaseUnits;
  unreservedRequired: BaseUnits;
  allocatedFromAvailable: BaseUnits;
  shortfallAmount: BaseUnits;
  protectionStatus: "protected" | "partially_covered" | "displaced" | "unobserved_balance";
  displaced: boolean;
  displacedByObligationIds: string[];
}

export interface PrioritySchedulingSummary {
  orderedObligationIds: string[];
  contentionWindowSeconds: number;
  protectedObligationIds: string[];
  displacedObligationIds: string[];
  allocations: PrioritizedObligationAllocation[];
}

export interface TemporalHorizonSnapshot {
  workspaceId: string;
  environment: FinancialEnvironment;
  objectiveId: string | null;
  evaluatedAt: IsoTimestamp;
  deadline: IsoTimestamp | null;
  timeRemainingSeconds: number | null;
  buckets: LiquidityBucketBreakdown;
  currentShortfall: BaseUnits | null;
  peakProjectedShortfall: BaseUnits | null;
  potentialDeadlineViolation: boolean;
  timeline: LiquidityTimelinePoint[];
  routeCriticalPaths: CriticalPathAssessment[];
  limitations: string[];
  prioritySummary?: PrioritySchedulingSummary;
  fundingTimingComparison?: FundingTimingComparison;
}

// 06.06 Adaptive Financial World Model ---------------------------------------------------------------------------

export type CalibrationMetricKind =
  | "quote_to_fill_bps"
  | "network_fee"
  | "protocol_fee"
  | "settlement_seconds"
  | "failure_rate"
  | "provider_prediction_error";

export interface CalibrationCohortSpec {
  environment: FinancialEnvironment;
  network: NetworkId;
  protocol: string;
  routeKind: string;
  assetPair: string;
  sizeBucket: "small" | "medium" | "large";
  regime: string;
}

export interface CalibratedEstimateRecord {
  calibrationId: string | null;
  cohortKey: string;
  metricKind: CalibrationMetricKind;
  version: number;
  status: "active" | "superseded" | "rejected_degraded" | "insufficient_data";
  sampleSize: number;
  minRequiredSamples: number;
  quarantinedCount: number;
  recencyHalfLifeHours: number | null;
  pointEstimate: number | null;
  lowerBound: number | null;
  upperBound: number | null;
  quantiles: QuantileSummary | null;
  wilson: WilsonInterval | null;
  heldOutEvaluation: {
    evaluatedCount: number;
    candidateMaeOrBrier: number;
    baselineMaeOrBrier: number | null;
    improvedOrEqual: boolean;
  } | null;
  assumptions: string[];
  limitations: string[];
  calibratedAt: IsoTimestamp;
}

export interface AdaptiveModelSnapshot {
  workspaceId: string;
  environment: FinancialEnvironment;
  evaluatedAt: IsoTimestamp;
  activeCalibrations: CalibratedEstimateRecord[];
  quarantinedObservationCount: number;
  calibrationVersionMap: Record<string, number>;
  limitations: string[];
}

// 06.11 Unified Financial World Model ----------------------------------------------------------------------------

export interface DependencyEdge {
  fromObservationId: string;
  toDerivedSection: "state" | "liquidity" | "temporal" | "evidence" | "risk" | "adaptive";
  invalidatesOnChange: boolean;
}

export interface UnifiedFinancialWorldSnapshot {
  snapshotId: string;
  revisionHash: string;
  workspaceId: string;
  environment: FinancialEnvironment;
  objectiveId: string | null;
  capturedAt: IsoTimestamp;
  policyVersion: number;
  freshness: {
    overall: FreshnessStatus;
    staleDomains: string[];
  };
  state: FinancialStateSnapshot;
  liquidity: MarketLiquiditySnapshot | null;
  temporal: TemporalHorizonSnapshot;
  evidence: EvidenceIntelligenceSnapshot;
  risk: FinancialRiskSnapshot | null;
  adaptive: AdaptiveModelSnapshot;
  dependencies: DependencyEdge[];
  limitations: string[];
}
