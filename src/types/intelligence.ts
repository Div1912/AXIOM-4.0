import type { StrategyCategory } from "@/lib/strategy-lab";
import type {
  BaseUnits,
  ExecutionOperationKind,
  FinancialEnvironment,
  IsoTimestamp,
  NetworkId,
} from "@/types/finance";
import type {
  CriticalPathAssessment,
  EpistemicState,
  FundingTimingComparison,
  PrioritySchedulingSummary,
  ScenarioEvaluation,
  StressScenarioId,
  TemporalHorizonSnapshot,
} from "@/types/world-model";

// Shared frozen contracts for Phase 07 Core Intelligence Engine.

export type ActionPrimitiveKind =
  | "inspect_treasury"
  | "retrieve_quote"
  | "acquire_evidence"
  | "associate_token"
  | "approve_allowance"
  | "execute_local_conversion"
  | "execute_external_conversion"
  | "transfer_cross_chain"
  | "verify_destination_receipt"
  | "convert_destination_asset"
  | "reconcile_transaction";

export interface ObjectiveInterpretation {
  objectiveId: string;
  objectiveRevision: string;
  name: string;
  description: string;
  network: NetworkId;
  destinationAccountId: string;
  assetId: string;
  targetBalance: BaseUnits;
  currentlyAvailable: BaseUnits | null;
  alreadyCovered: BaseUnits | null;
  incrementalShortfall: BaseUnits | null;
  deadline: IsoTimestamp;
  maxExecutionCostUsdc: BaseUnits;
  maxIntelligenceBudgetUsdc: BaseUnits;
  maxCapitalExpenditureUsdc: BaseUnits;
  minTreasuryReserveUsdc: BaseUnits;
  maxSlippageBps: number;
  allowedFundingSources: string[];
  allowedFundingNetworks: string[];
  allowedFundingAssets: string[];
  priority: "balanced" | "deadline" | "lowest_cost" | "lowest_risk";
  ambiguities: string[];
  extractedConstraints: Record<string, unknown>;
  interpretationMode: "llm_verified" | "deterministic";
  modelId: string | null;
  summary: string;
  valid: boolean;
  validationErrors: string[];
}

export interface CapabilityQualification {
  capabilityId: string;
  actionKind: ActionPrimitiveKind;
  protocol: string;
  networks: NetworkId[];
  assets: string[];
  checks: {
    protocolCompatible: boolean;
    networkCompatible: boolean;
    assetCompatible: boolean;
    verifiedAvailable: boolean;
    associationsReady: boolean;
    allowancesReady: boolean;
    signingAuthorityPresent: boolean;
    policyPermitted: boolean;
    executableLiquidityReady: boolean;
    capitalAvailable: boolean;
    costWithinBudget: boolean;
    deadlineFeasible: boolean;
    recoverable: boolean;
  };
  qualified: boolean;
  epistemic: EpistemicState;
  executableOut: BaseUnits | null;
  estimatedCostUsdc: BaseUnits | null;
  estimatedDurationSeconds: number | null;
  requiredCapitalBaseUnits: BaseUnits | null;
  recoveryCharacteristics: {
    cancellableBeforeSubmit: boolean;
    recoverableInFlight: boolean;
    requiresDestinationReconciliation: boolean;
  };
  rejectionReasons: string[];
}

export interface TypedFinancialAction {
  actionId: string;
  kind: ActionPrimitiveKind;
  capabilityId: string;
  network: NetworkId;
  protocol: string;
  assetId: string;
  outputAssetId: string | null;
  preconditions: string[];
  inputs: {
    amount: BaseUnits;
    assetId: string;
    walletId?: string;
    sourceAddress?: string;
  };
  outputs: {
    expectedAmount: BaseUnits;
    minAmount?: BaseUnits;
    assetId: string;
  };
  stateTransition: string;
  requiredCapitalBaseUnits: BaseUnits;
  estimatedCostUsdc: BaseUnits;
  expectedDurationSeconds: number;
  conservativeDurationSeconds: number;
  failureConditions: string[];
  dependsOn: string[];
  authorizationRequired: boolean;
  approvedOperationKind?: ExecutionOperationKind;
  settlementVerification: string;
  expiresAt: IsoTimestamp | null;
}

export interface ActionDependencyGraph {
  nodes: TypedFinancialAction[];
  edges: Array<{
    from: string;
    to: string;
    kind: "sequential" | "parallel_join" | "conditional";
  }>;
  criticalPathIds: string[];
}

export interface CandidateStrategyPlan {
  strategyId: string;
  strategyRevision: string;
  label: string;
  category: StrategyCategory | "no_action" | "deferred_settlement";
  fundingMode: "local" | "external" | "mixed" | "partial" | "none";
  allocations: Array<{
    network: NetworkId;
    assetId: string;
    amount: BaseUnits;
    role: string;
  }>;
  operations: Array<{
    kind: ExecutionOperationKind;
    network: NetworkId;
    assetId: string;
    amount: BaseUnits;
  }>;
  actionGraph: ActionDependencyGraph;
  incrementalFundingRequired: BaseUnits;
  estimatedSettlement: BaseUnits;
  estimatedCostUsdc: BaseUnits;
  expectedDurationSeconds: number;
  conservativeDurationSeconds: number;
  evidenceDependencies: string[];
  prerequisites: string[];
  paretoOptimal: boolean;
  dominatedBy: string | null;
  tradeoffSummary: string;
  feasible: boolean;
  prunedReason: string | null;
}

export interface StrategySearchResult {
  objectiveId: string;
  worldRevisionHash: string;
  policyVersion: number;
  incrementalShortfall: BaseUnits | null;
  candidates: CandidateStrategyPlan[];
  paretoSet: CandidateStrategyPlan[];
  prunedAlternatives: Array<{
    label: string;
    category: string;
    reason: string;
  }>;
  infeasibilityReasons: string[];
  minimumFeasibilityChanges: string[];
  searchStats: {
    expandedStates: number;
    maxStates: number;
    prunedCount: number;
    cyclePreventedCount: number;
    optimalWithinSearchBound: boolean;
    globallyOptimal: false;
    limitReached: boolean;
  };
}

export interface DynamicLiquidityHorizonResult {
  snapshotRevisionHash: string;
  temporal: TemporalHorizonSnapshot;
  criticalPaths: CriticalPathAssessment[];
  latestSafeExecutionAt: IsoTimestamp | null;
  remainingSafetyMarginSeconds: number | null;
  conditionalIncomingExcludedUsdc: BaseUnits;
  prioritySummary?: PrioritySchedulingSummary;
  fundingTimingComparison?: FundingTimingComparison;
}

export interface ReverseStressBoundary {
  strategyId: string;
  dimension:
    | "deadline_slack"
    | "spending_policy"
    | "max_loss"
    | "settlement_capital"
    | "operational_feasibility";
  smallestAdversePerturbation: string;
  thresholdValue: string;
  headroomPercent: number | null;
  breaksAtScenario: StressScenarioId | null;
}

export interface StrategySimulationReport {
  strategyId: string;
  worldRevisionHash: string;
  scenarios: ScenarioEvaluation[];
  worstCaseLossUsdc: BaseUnits | null;
  worstCaseShortfallUsdc: BaseUnits;
  robustFeasible: boolean;
  empiricalMode: "empirical" | "conservative_scenario_fallback";
  reverseStressBoundaries: ReverseStressBoundary[];
  failureBoundaries: string[];
  assumptions: string[];
  limitations: string[];
}

export interface InformationGap {
  gapId: string;
  dimension: string;
  description: string;
  affectsStrategySelection: boolean;
  resolvableFree: boolean;
  freeSource?: string;
  candidateProviderIds: string[];
  uncertaintyImpactUsdc: BaseUnits | null;
}

export interface EvsiAnalysisResult {
  gapId: string;
  providerId: string | null;
  providerEns: string | null;
  estimationMethod:
    | "bayesian_evsi"
    | "bounded_scenario_fallback"
    | "insufficient_probability_data";
  unit: "usd_cents" | "usdc_base_units";
  expectedLossWithoutInfo: BaseUnits | null;
  expectedLossWithInfoBeforeCost: BaseUnits | null;
  grossEvsi: BaseUnits | null;
  evpiUpperBound: BaseUnits | null;
  acquisitionCost: BaseUnits;
  delayCost: BaseUnits;
  additionalCosts: BaseUnits;
  totalExpectedLossWithInfo: BaseUnits | null;
  netInformationValue: BaseUnits | null;
  signalBreakdown?: Array<{
    signal: string;
    signalProbability: number;
    chosenStrategy: string;
    conditionalExpectedLoss: number;
  }>;
  decision:
    | "acquire_x402"
    | "use_free_source"
    | "skip_negative_net_value"
    | "skip_over_budget"
    | "skip_past_deadline"
    | "skip_redundant_overlap"
    | "skip_no_decision_impact"
    | "insufficient_data_skip";
  reason: string;
  overlapClusterKey: string | null;
}

export interface EvidencePortfolioPlan {
  objectiveId: string;
  remainingBudgetUsdc: BaseUnits;
  gaps: InformationGap[];
  evaluations: EvsiAnalysisResult[];
  recommendedAcquisitions: EvsiAnalysisResult[];
  acquiredEvidenceIds: string[];
  x402ExecutionRefs: string[];
  paymentSimulated: boolean;
  stoppedReason: string;
  reassessTriggered: boolean;
}

export interface ChallengerFinding {
  findingId: string;
  targetStrategyId: string;
  category:
    | "assumption_unsupported"
    | "cost_underestimated"
    | "prerequisite_missing"
    | "settlement_optimistic"
    | "deadline_infeasible"
    | "duplicate_capital"
    | "evidence_invalid"
    | "correlated_risk"
    | "alternative_proposed";
  severity: "info" | "warning" | "blocking";
  description: string;
  source: "llm_challenger" | "deterministic_challenger";
  evidenceRef?: string | null;
}

export interface IndependentVerificationResult {
  strategyId: string;
  strategyRevision: string;
  worldRevisionHash: string;
  policyVersion: number;
  evidenceDependencies: string[];
  verifiedConstraints: string[];
  failedConstraints: string[];
  recalculatedTotals: {
    requiredCapitalUsdc: BaseUnits;
    estimatedSettlement: BaseUnits;
    estimatedCostUsdc: BaseUnits;
    shortfallCoveredUsdc: BaseUnits;
    worstCaseDurationSeconds: number;
    worstCaseLossUsdc: BaseUnits | null;
  };
  verifiedAt: IsoTimestamp;
  executionEligible: boolean;
  limitations: string[];
}

export interface FinancialDebateAndProofResult {
  leadingStrategyId: string | null;
  findings: ChallengerFinding[];
  challengerAlternativeStrategy: CandidateStrategyPlan | null;
  alternativeVerification: IndependentVerificationResult | null;
  primaryVerification: IndependentVerificationResult | null;
  sameModelDisclosed: boolean;
  modelId: string | null;
  debateRounds: number;
  auditRecordId: string | null;
}

export interface RegretComparisonEntry {
  strategyId: string;
  label: string;
  feasibleInCommonScenarios: boolean;
  expectedLossUsdc: BaseUnits | null;
  worstCaseOutcomeUsdc: BaseUnits | null;
  scenarioMinimaxRegretUsdc: BaseUnits | null;
  decisionTimeExpectedRegretUsdc: BaseUnits | null;
  hindsightCounterfactualUsdc: BaseUnits | null;
  isCounterfactualEstimate: true;
}

export interface AdaptiveUpdateAttribution {
  cohortKey: string;
  metricKind: string;
  previousVersion: number | null;
  newVersion: number;
  status: string;
  deltaSummary: string;
  causingObservationIds: string[];
}

export interface DecisionRegretEvaluation {
  objectiveId: string;
  chosenStrategyId: string | null;
  commonScenarioIds: StressScenarioId[];
  realizedOutcomeUsdc: BaseUnits | null;
  realizedStatus: "settled" | "failed" | "unexecuted";
  chosenMinimaxRegretUsdc: BaseUnits | null;
  entries: RegretComparisonEntry[];
  adaptiveUpdates: AdaptiveUpdateAttribution[];
  dataStatus: "empirical" | "insufficient_data" | "synthetic_demo";
  limitations: string[];
}

export interface RecoveryStateReconstruction {
  objectiveId: string;
  reconstructedAt: IsoTimestamp;
  verifiedSettlementBalance: BaseUnits | null;
  reservedCapital: BaseUnits;
  committedCapital: BaseUnits;
  inFlightCapitalExcluded: BaseUnits;
  finalizedSettlement: BaseUnits;
  sunkCostUsdc: BaseUnits;
  outstandingTxCount: number;
  unknownOutcomeTxCount: number;
  activeAuthorizationIds: string[];
  remainingObligationsUsdc: BaseUnits;
  remainingObjectiveShortfall: BaseUnits | null;
  triggers: string[];
}

export interface RecoveryPlan {
  reconstruction: RecoveryStateReconstruction;
  recoveryMode:
    | "replan_route"
    | "partial_local"
    | "wait_settlement"
    | "cancel_unsubmitted"
    | "request_authorization"
    | "safe_abstention"
    | "blocked";
  reconciledLateArrival: boolean;
  invalidatedStrategyIds: string[];
  invalidatedAuthorizationIds: string[];
  options: CandidateStrategyPlan[];
  selectedRecoveryOption: CandidateStrategyPlan | null;
  verification: IndependentVerificationResult | null;
  blockedReason: string | null;
  actionableGuidance: string[];
}

export type DecisionStatus = "selected" | "abstained" | "blocked" | "recovering" | "evaluated";

export interface FinancialDecisionRecord {
  id: string;
  workspaceId: string;
  environment: FinancialEnvironment;
  objectiveId: string;
  runId: string | null;
  objectiveRevision: string;
  worldRevisionHash: string;
  policyVersion: number;
  modelVersion: string;
  status: DecisionStatus;
  interpretation: ObjectiveInterpretation;
  capabilities: CapabilityQualification[];
  evidencePortfolio: EvidencePortfolioPlan | null;
  searchResult: StrategySearchResult;
  simulations: StrategySimulationReport[];
  debateAndProof: FinancialDebateAndProofResult;
  selectedStrategyId: string | null;
  selectedTradeoffReason: string;
  recoveryPlan: RecoveryPlan | null;
  regretEvaluation: DecisionRegretEvaluation | null;
  revisitCount: number;
  executionEligible: boolean;
  auditRecordId: string | null;
  prioritySummary?: PrioritySchedulingSummary | null;
  fundingTimingComparison?: FundingTimingComparison | null;
  createdAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
}
