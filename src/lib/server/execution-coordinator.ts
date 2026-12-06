import "server-only";
import { createHash } from "node:crypto";
import { HEDERA_NETWORKS, UNICHAIN_PROTOCOL_CONTRACTS } from "@/lib/networks";
import { objectiveRevision } from "@/lib/server/agent";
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
import { appendAuditInTx, canonicalJson } from "@/lib/server/store";
import { exactAdd, exactSubFloorZero } from "@/lib/server/world-model-math";
import type {
  ExecutionOverviewSnapshot,
  ExecutionPlanOperationRecord,
  ExecutionPlanRecord,
  ExecutionPlanStatus,
  OperationDependencyNode,
  PlanOperationKind,
  PlanOperationStatus,
  ReconciliationStageStatus,
  RecoveryRevisionRecord,
  SubmissionAttemptRecord,
} from "@/types/execution";
import type {
  AgentEventRecord,
  AuditRecordType,
  BaseUnits,
  FinancialEnvironment,
  FinancialPolicyRecord,
  NetworkId,
  ObjectiveRecord,
} from "@/types/finance";
import type {
  ActionDependencyGraph,
  CandidateStrategyPlan,
  FinancialDecisionRecord,
  TypedFinancialAction,
} from "@/types/intelligence";

type Row = Record<string, unknown>;

const ZERO_BI = BigInt(0);
const DEFAULT_PLAN_EXPIRY_SECONDS = 1800;
const DEFAULT_LEASE_SECONDS = 60;
const DEFAULT_MAX_CONCURRENT = 20;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const VALID_NETWORKS = new Set<NetworkId>([
  "hedera-testnet",
  "hedera-mainnet",
  "unichain-sepolia",
  "unichain-mainnet",
]);

const VALID_OPERATION_STATUSES = new Set<PlanOperationStatus>([
  "planned",
  "awaiting_authorization",
  "authorized",
  "reserved",
  "ready",
  "submitting",
  "submitted",
  "confirming",
  "confirmed",
  "reconciliation_required",
  "failed",
  "blocked",
  "cancelled",
]);

const VALID_RECONCILIATION_STATUSES = new Set<ReconciliationStageStatus>([
  "pending",
  "prepared",
  "broadcast",
  "included",
  "confirmed_final",
  "settlement_verified",
  "reconciliation_required",
  "failed",
]);

const UNCLAIMABLE_PLAN_STATUSES = new Set<ExecutionPlanStatus>([
  "paused",
  "cancelled",
  "completed",
  "abstained",
  "failed",
]);

const UNSUBMITTED_CANCELLABLE_STATUSES: PlanOperationStatus[] = [
  "planned",
  "awaiting_authorization",
  "authorized",
  "reserved",
  "ready",
];

const PROTECTED_SUBMITTED_STATUSES = new Set<PlanOperationStatus>([
  "submitting",
  "submitted",
  "confirming",
  "confirmed",
  "reconciliation_required",
]);

const NON_EXECUTABLE_OBJECTIVE_STATUSES = new Set<string>([
  "draft",
  "completed",
  "failed",
  "cancelled",
]);

const USDC_ASSET_IDS = new Set<string>([
  "usdc",
  HEDERA_NETWORKS.testnet.usdcAsset.identifier.toLowerCase(),
  HEDERA_NETWORKS.mainnet.usdcAsset.identifier.toLowerCase(),
  UNICHAIN_PROTOCOL_CONTRACTS["unichain-sepolia"].usdc.toLowerCase(),
  UNICHAIN_PROTOCOL_CONTRACTS["unichain-mainnet"].usdc.toLowerCase(),
]);

const ALLOWED_OPERATION_TRANSITIONS: Record<PlanOperationStatus, readonly PlanOperationStatus[]> = {
  planned: ["awaiting_authorization", "authorized", "reserved", "ready", "blocked", "failed", "cancelled"],
  awaiting_authorization: ["authorized", "reserved", "ready", "blocked", "failed", "cancelled"],
  authorized: ["reserved", "ready", "submitting", "blocked", "failed", "cancelled"],
  reserved: ["authorized", "ready", "submitting", "blocked", "failed", "cancelled"],
  ready: ["reserved", "submitting", "blocked", "failed", "cancelled"],
  submitting: ["submitted", "confirming", "confirmed", "reconciliation_required", "failed", "blocked", "ready", "cancelled"],
  submitted: ["confirming", "confirmed", "reconciliation_required", "failed"],
  confirming: ["confirmed", "reconciliation_required", "failed"],
  confirmed: [],
  reconciliation_required: ["confirming", "confirmed", "failed"],
  failed: ["planned", "awaiting_authorization", "authorized", "reserved", "ready"],
  blocked: ["planned", "awaiting_authorization", "authorized", "reserved", "ready", "failed", "cancelled"],
  cancelled: [],
};

// Pure helpers ------------------------------------------------------------------------------------------------

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function toIsoNullable(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return toIso(value);
}

function asObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => String(item));
}

function isUsdcAsset(assetId: string | null | undefined): boolean {
  if (!assetId) return false;
  return USDC_ASSET_IDS.has(assetId.trim().toLowerCase());
}

function networkMatchesEnvironment(network: NetworkId, environment: FinancialEnvironment): boolean {
  const isMainnet = network === "hedera-mainnet" || network === "unichain-mainnet";
  return isMainnet === (environment === "mainnet");
}

function sameAsset(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const na = a.startsWith("0x") ? a.toLowerCase() : a.trim();
  const nb = b.startsWith("0x") ? b.toLowerCase() : b.trim();
  return na === nb;
}

function toExecutionPlanRecord(row: Row): ExecutionPlanRecord {
  return {
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    environment: row.environment as FinancialEnvironment,
    objectiveId: String(row.objective_id),
    objectiveRevision: String(row.objective_revision),
    decisionId: String(row.decision_id),
    strategyId: String(row.strategy_id),
    strategyRevision: String(row.strategy_revision),
    worldRevisionHash: String(row.world_revision_hash),
    policyVersion: Number(row.policy_version),
    recoveryRevision: Number(row.recovery_revision),
    parentPlanId: row.parent_plan_id ? String(row.parent_plan_id) : null,
    status: row.status as ExecutionPlanStatus,
    remainingShortfall: String(row.remaining_shortfall),
    confirmedSettled: String(row.confirmed_settled),
    actualFeesUsdc: String(row.actual_fees_usdc),
    recoveryBudgetRemainingUsdc: String(row.recovery_budget_remaining_usdc),
    expiresAt: toIso(row.expires_at),
    pausedAt: toIsoNullable(row.paused_at),
    pauseReason: row.pause_reason !== null && row.pause_reason !== undefined ? String(row.pause_reason) : null,
    completedAt: toIsoNullable(row.completed_at),
    payload: asObject(row.payload),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function toPlanOperationRecord(row: Row): ExecutionPlanOperationRecord {
  return {
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    planId: String(row.plan_id),
    executionId: row.execution_id ? String(row.execution_id) : null,
    operationKey: String(row.operation_key),
    sequenceOrder: Number(row.sequence_order),
    kind: row.kind as PlanOperationKind,
    network: row.network as NetworkId,
    protocol: String(row.protocol),
    inputAssetId: String(row.input_asset_id),
    outputAssetId: row.output_asset_id !== null && row.output_asset_id !== undefined ? String(row.output_asset_id) : null,
    inputAmount: String(row.input_amount),
    expectedOutputAmount:
      row.expected_output_amount !== null && row.expected_output_amount !== undefined
        ? String(row.expected_output_amount)
        : null,
    minOutputAmount:
      row.min_output_amount !== null && row.min_output_amount !== undefined ? String(row.min_output_amount) : null,
    maxFeeUsdc: String(row.max_fee_usdc),
    dependsOnKeys: asStringArray(row.depends_on_keys),
    preconditions: asStringArray(row.preconditions),
    expectedEffects: asObject(row.expected_effects),
    settlementVerification: asObject(row.settlement_verification),
    walletId: row.wallet_id ? String(row.wallet_id) : null,
    authorizationId: row.authorization_id ? String(row.authorization_id) : null,
    allocationId: row.allocation_id ? String(row.allocation_id) : null,
    crossChainTransferId: row.cross_chain_transfer_id ? String(row.cross_chain_transfer_id) : null,
    status: row.status as PlanOperationStatus,
    submissionCount: Number(row.submission_count),
    txReference: row.tx_reference !== null && row.tx_reference !== undefined ? String(row.tx_reference) : null,
    explorerUrl: row.explorer_url !== null && row.explorer_url !== undefined ? String(row.explorer_url) : null,
    actualInputAmount:
      row.actual_input_amount !== null && row.actual_input_amount !== undefined
        ? String(row.actual_input_amount)
        : null,
    actualOutputAmount:
      row.actual_output_amount !== null && row.actual_output_amount !== undefined
        ? String(row.actual_output_amount)
        : null,
    actualFeeAmount:
      row.actual_fee_amount !== null && row.actual_fee_amount !== undefined ? String(row.actual_fee_amount) : null,
    actualFeeAssetId:
      row.actual_fee_asset_id !== null && row.actual_fee_asset_id !== undefined
        ? String(row.actual_fee_asset_id)
        : null,
    reconciliationStatus: row.reconciliation_status as ReconciliationStageStatus,
    reconciliationEvidence: asObject(row.reconciliation_evidence),
    leaseOwner: row.lease_owner !== null && row.lease_owner !== undefined ? String(row.lease_owner) : null,
    leaseExpiresAt: toIsoNullable(row.lease_expires_at),
    fence: String(row.fence),
    expiresAt: toIsoNullable(row.expires_at),
    submittedAt: toIsoNullable(row.submitted_at),
    confirmedAt: toIsoNullable(row.confirmed_at),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function toSubmissionAttemptRecord(row: Row): SubmissionAttemptRecord {
  return {
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    planId: String(row.plan_id),
    operationId: String(row.operation_id),
    attemptNumber: Number(row.attempt_number),
    mode: row.mode as "agent" | "wallet",
    signerAccount: String(row.signer_account),
    intentHash: String(row.intent_hash),
    txReference: row.tx_reference !== null && row.tx_reference !== undefined ? String(row.tx_reference) : null,
    outcome: row.outcome as SubmissionAttemptRecord["outcome"],
    errorCode: row.error_code !== null && row.error_code !== undefined ? String(row.error_code) : null,
    errorMessage: row.error_message !== null && row.error_message !== undefined ? String(row.error_message) : null,
    rawEvidence: asObject(row.raw_evidence),
    createdAt: toIso(row.created_at),
  };
}

function toRecoveryRevisionRecord(row: Row): RecoveryRevisionRecord {
  return {
    id: String(row.id),
    workspaceId: String(row.workspace_id),
    objectiveId: String(row.objective_id),
    planId: String(row.plan_id),
    fromRevision: Number(row.from_revision),
    toRevision: Number(row.to_revision),
    trigger: String(row.trigger),
    remainingShortfall: String(row.remaining_shortfall),
    recoveredAllocationActions: Array.isArray(row.recovered_allocation_actions)
      ? (row.recovered_allocation_actions as Array<Record<string, unknown>>)
      : [],
    lateArrivalHandled: Boolean(row.late_arrival_handled),
    status: row.status as RecoveryRevisionRecord["status"],
    decisionId: row.decision_id ? String(row.decision_id) : null,
    payload: asObject(row.payload),
    createdAt: toIso(row.created_at),
  };
}

type DecisionPayloadWithMeta = FinancialDecisionRecord & {
  persistedStrategyIds?: Record<string, string>;
};

function findCandidatePlanInDecisionPayload(
  payload: DecisionPayloadWithMeta,
  selectedStrategyUuid: string
): CandidateStrategyPlan | null {
  const candidates: CandidateStrategyPlan[] = [];
  if (Array.isArray(payload.searchResult?.candidates)) {
    candidates.push(...payload.searchResult.candidates);
  }
  if (payload.debateAndProof?.challengerAlternativeStrategy) {
    candidates.push(payload.debateAndProof.challengerAlternativeStrategy);
  }
  if (payload.recoveryPlan?.selectedRecoveryOption) {
    candidates.push(payload.recoveryPlan.selectedRecoveryOption);
  }
  if (Array.isArray(payload.recoveryPlan?.options)) {
    candidates.push(...payload.recoveryPlan.options);
  }

  const persistedMap = payload.persistedStrategyIds ?? {};
  for (const cand of candidates) {
    if (persistedMap[cand.strategyId] === selectedStrategyUuid) {
      return cand;
    }
  }
  for (const cand of candidates) {
    if (cand.strategyId === payload.selectedStrategyId || cand.strategyId === selectedStrategyUuid) {
      return cand;
    }
  }
  return null;
}

function mapActionNodeToOperationKind(
  node: TypedFinancialAction
): { skip: true } | { skip: false; kind: PlanOperationKind } {
  const rawKind = String(node.kind);
  const approvedKind = node.approvedOperationKind as string | undefined;

  if (rawKind === "inspect_treasury" || rawKind === "retrieve_quote") {
    const cap = BigInt(parseExactBaseUnits(node.requiredCapitalBaseUnits ?? "0", "requiredCapitalBaseUnits", true));
    if (node.authorizationRequired || cap > ZERO_BI) {
      throw new StoreError(
        "conflict",
        `Read-only primitive '${rawKind}' cannot require capital or authorization during execution compilation.`
      );
    }
    return { skip: true };
  }

  if (rawKind === "associate_token") return { skip: false, kind: "token-association" };
  if (rawKind === "approve_allowance") return { skip: false, kind: "allowance-approval" };
  if (rawKind === "acquire_evidence") return { skip: false, kind: "evidence-purchase" };

  if (rawKind === "execute_local_conversion") {
    if (approvedKind === "settlement-transfer") return { skip: false, kind: "settlement-transfer" };
    if (approvedKind === "saucerswap-v2-swap" || node.protocol === "saucerswap-v2") {
      return { skip: false, kind: "saucerswap-v2-swap" };
    }
    if (!approvedKind || approvedKind === "local-swap") return { skip: false, kind: "local-swap" };
    throw new StoreError("conflict", `Unsupported local conversion operation kind '${approvedKind}'.`);
  }

  if (rawKind === "execute_external_conversion") {
    if (!approvedKind || approvedKind === "uniswap-swap") return { skip: false, kind: "uniswap-swap" };
    throw new StoreError("conflict", `Unsupported external conversion operation kind '${approvedKind}'.`);
  }

  if (rawKind === "transfer_cross_chain") {
    if (!approvedKind || approvedKind === "cross-chain-transfer") {
      return { skip: false, kind: "cross-chain-transfer" };
    }
    throw new StoreError("conflict", `Unsupported cross-chain operation kind '${approvedKind}'.`);
  }

  if (rawKind === "verify_destination_receipt") return { skip: false, kind: "destination-verify" };
  if (rawKind === "convert_destination_asset") return { skip: false, kind: "saucerswap-v2-swap" };
  if (rawKind === "reconcile_transaction") return { skip: false, kind: "reconcile" };

  if (rawKind === "hcs_anchor" || rawKind === "hcs-anchor" || approvedKind === "hcs-anchor") {
    return { skip: false, kind: "hcs-anchor" };
  }

  throw new StoreError(
    "conflict",
    `Unsupported or unimplemented action primitive '${rawKind}' cannot be compiled into an execution plan.`
  );
}

interface CompiledNode {
  node: OperationDependencyNode;
  walletId: string | null;
  sourceKind: string;
}

function compileActionGraph(
  graph: ActionDependencyGraph,
  environment: FinancialEnvironment,
  planExpiresAt: string
): CompiledNode[] {
  if (!graph || !Array.isArray(graph.nodes) || graph.nodes.length === 0) {
    throw new StoreError("conflict", "Selected strategy has an empty action dependency graph.");
  }

  const rawById = new Map<string, TypedFinancialAction>();
  const rawOrder = new Map<string, number>();
  for (let i = 0; i < graph.nodes.length; i++) {
    const n = graph.nodes[i];
    const key = typeof n?.actionId === "string" ? n.actionId.trim() : "";
    if (!key || key.length > 120) {
      throw new StoreError("invalid", "Each action node must have a valid actionId between 1 and 120 characters.");
    }
    if (rawById.has(key)) {
      throw new StoreError("conflict", `Duplicate actionId '${key}' in strategy action graph.`);
    }
    rawById.set(key, n);
    rawOrder.set(key, i);
  }

  // Merge dependsOn + explicit graph.edges into normalized direct parent lists
  const rawParents = new Map<string, string[]>();
  const rawChildren = new Map<string, string[]>();
  for (const id of rawById.keys()) {
    rawParents.set(id, []);
    rawChildren.set(id, []);
  }
  for (const [id, n] of rawById.entries()) {
    const depSet = new Set<string>(Array.isArray(n.dependsOn) ? n.dependsOn.map((d) => String(d).trim()) : []);
    for (const edge of graph.edges ?? []) {
      if (String(edge.to).trim() === id) {
        depSet.add(String(edge.from).trim());
      }
    }
    for (const dep of depSet) {
      if (!rawById.has(dep)) {
        throw new StoreError("conflict", `Action '${id}' references missing dependency '${dep}'.`);
      }
      if (dep === id) {
        throw new StoreError("conflict", `Action '${id}' cannot depend on itself.`);
      }
      rawParents.get(id)!.push(dep);
      rawChildren.get(dep)!.push(id);
    }
  }

  // Topological sort (Kahn's algorithm) to detect cycles and establish deterministic execution order
  const inDegree = new Map<string, number>();
  for (const [id, parents] of rawParents.entries()) {
    inDegree.set(id, parents.length);
  }
  const queue: string[] = Array.from(rawById.keys())
    .filter((id) => inDegree.get(id) === 0)
    .sort((a, b) => rawOrder.get(a)! - rawOrder.get(b)!);
  const topoOrder: string[] = [];

  while (queue.length > 0) {
    const curr = queue.shift()!;
    topoOrder.push(curr);
    for (const child of rawChildren.get(curr) ?? []) {
      const next = (inDegree.get(child) ?? 0) - 1;
      inDegree.set(child, next);
      if (next === 0) {
        queue.push(child);
        queue.sort((a, b) => rawOrder.get(a)! - rawOrder.get(b)!);
      }
    }
  }

  if (topoOrder.length !== rawById.size) {
    throw new StoreError("conflict", "Strategy action dependency graph contains a cycle.");
  }

  // Map primitives and collapse read-only skipped nodes while preserving transitive dependencies
  const mappedKinds = new Map<string, { skip: true } | { skip: false; kind: PlanOperationKind }>();
  for (const id of topoOrder) {
    mappedKinds.set(id, mapActionNodeToOperationKind(rawById.get(id)!));
  }

  const resolvedDeps = new Map<string, string[]>();
  for (const id of topoOrder) {
    const depSet = new Set<string>();
    for (const p of rawParents.get(id) ?? []) {
      const pMapped = mappedKinds.get(p)!;
      if (pMapped.skip) {
        for (const gp of resolvedDeps.get(p) ?? []) {
          depSet.add(gp);
        }
      } else {
        depSet.add(p);
      }
    }
    resolvedDeps.set(id, Array.from(depSet));
  }

  const compiled: CompiledNode[] = [];
  const compiledByKey = new Map<string, CompiledNode>();

  for (const id of topoOrder) {
    const mapping = mappedKinds.get(id)!;
    if (mapping.skip) continue;

    const action = rawById.get(id)!;
    if (!VALID_NETWORKS.has(action.network)) {
      throw new StoreError("invalid", `Action '${id}' targets unsupported network '${String(action.network)}'.`);
    }
    if (!networkMatchesEnvironment(action.network, environment)) {
      throw new StoreError(
        "conflict",
        `Action '${id}' network '${action.network}' does not match workspace environment '${environment}'.`
      );
    }

    const inputAssetId = (action.inputs?.assetId ?? action.assetId ?? "").trim();
    if (!inputAssetId) {
      throw new StoreError("invalid", `Action '${id}' is missing an input asset identifier.`);
    }

    const inputAmount = parseExactBaseUnits(action.inputs?.amount ?? "0", `${id}.inputAmount`, true);
    const expectedOutputAmount =
      action.outputs?.expectedAmount !== undefined && action.outputs?.expectedAmount !== null
        ? parseExactBaseUnits(action.outputs.expectedAmount, `${id}.expectedOutputAmount`, true)
        : null;
    const minOutputAmount =
      action.outputs?.minAmount !== undefined && action.outputs?.minAmount !== null
        ? parseExactBaseUnits(action.outputs.minAmount, `${id}.minOutputAmount`, true)
        : null;
    const maxFeeUsdc = parseExactBaseUnits(action.estimatedCostUsdc ?? "0", `${id}.maxFeeUsdc`, true);
    const requiredCapital = parseExactBaseUnits(
      action.requiredCapitalBaseUnits ?? "0",
      `${id}.requiredCapitalBaseUnits`,
      true
    );

    const rawExpires = action.expiresAt ? Date.parse(action.expiresAt) : NaN;
    // Live local swaps re-quote right before broadcast; give approvers the full plan review window.
    const nodeExpiresAt =
      mapping.kind === "local-swap" || mapping.kind === "settlement-transfer"
        ? planExpiresAt
        : Number.isFinite(rawExpires)
          ? new Date(rawExpires).toISOString()
          : planExpiresAt;
    const rawWalletId = action.inputs?.walletId?.trim();
    const walletId = rawWalletId && UUID_RE.test(rawWalletId) ? rawWalletId : null;

    const opNode: OperationDependencyNode = {
      operationKey: id,
      sequenceOrder: compiled.length,
      kind: mapping.kind,
      network: action.network,
      protocol: String(action.protocol || "axiom").trim() || "axiom",
      inputAssetId,
      outputAssetId: action.outputAssetId ?? action.outputs?.assetId ?? null,
      inputAmount,
      expectedOutputAmount,
      minOutputAmount,
      maxFeeUsdc,
      dependsOnKeys: resolvedDeps.get(id) ?? [],
      preconditions: Array.isArray(action.preconditions) ? action.preconditions.map(String) : [],
      expectedEffects: {
        capabilityId: action.capabilityId,
        stateTransition: action.stateTransition,
        requiredCapitalBaseUnits: requiredCapital,
        authorizationRequired: Boolean(action.authorizationRequired),
        sourceAddress: action.inputs?.sourceAddress ?? null,
        expectedDurationSeconds: Number(action.expectedDurationSeconds ?? 0),
        conservativeDurationSeconds: Number(action.conservativeDurationSeconds ?? 0),
      },
      settlementVerification: {
        rule: action.settlementVerification ?? "",
        failureConditions: Array.isArray(action.failureConditions) ? action.failureConditions.map(String) : [],
        outputAssetId: action.outputs?.assetId ?? action.outputAssetId ?? null,
      },
      expiresAt: nodeExpiresAt,
    };

    const entry: CompiledNode = { node: opNode, walletId, sourceKind: String(action.kind) };
    compiled.push(entry);
    compiledByKey.set(id, entry);
  }

  if (compiled.length === 0) {
    throw new StoreError("conflict", "Compiled execution plan contains zero executable operations.");
  }

  // Enforce critical dependency invariant:
  // Any saucerswap-v2-swap / destination conversion MUST depend on destination-verify,
  // and no cross-chain-transfer ancestor may reach saucerswap-v2-swap without passing through destination-verify.
  const ancestorsCache = new Map<string, Set<string>>();
  function getAncestors(key: string): Set<string> {
    const cached = ancestorsCache.get(key);
    if (cached) return cached;
    const result = new Set<string>();
    const entry = compiledByKey.get(key);
    if (entry) {
      for (const dep of entry.node.dependsOnKeys) {
        result.add(dep);
        for (const anc of getAncestors(dep)) {
          result.add(anc);
        }
      }
    }
    ancestorsCache.set(key, result);
    return result;
  }

  for (const entry of compiled) {
    if (entry.node.kind !== "saucerswap-v2-swap") continue;
    const directAndAncestors = getAncestors(entry.node.operationKey);
    const verifyAncestors = Array.from(directAndAncestors).filter(
      (k) => compiledByKey.get(k)?.node.kind === "destination-verify"
    );
    if (verifyAncestors.length === 0) {
      throw new StoreError(
        "conflict",
        `Destination swap '${entry.node.operationKey}' (saucerswap-v2-swap) must depend on destination-verify.`
      );
    }

    const coveredByVerify = new Set<string>();
    for (const vKey of verifyAncestors) {
      for (const anc of getAncestors(vKey)) {
        coveredByVerify.add(anc);
      }
    }
    for (const anc of directAndAncestors) {
      if (compiledByKey.get(anc)?.node.kind === "cross-chain-transfer" && !coveredByVerify.has(anc)) {
        throw new StoreError(
          "conflict",
          `Destination swap '${entry.node.operationKey}' cannot depend on bridge '${anc}' without destination-verify gating arrival.`
        );
      }
    }
  }

  return compiled;
}

// DB transaction helpers --------------------------------------------------------------------------------------

async function recordPlanAgentEvent(
  tx: Tx,
  workspaceId: string,
  input: {
    objectiveId: string;
    stage: AgentEventRecord["stage"];
    eventType: string;
    entityType: "decision" | "operation" | "objective" | null;
    entityId: string | null;
    detail: Record<string, unknown>;
  }
) {
  await tx.query(
    `insert into agent_events (workspace_id, objective_id, stage, event_type, entity_type, entity_id, detail)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [
      workspaceId,
      input.objectiveId,
      input.stage,
      input.eventType,
      input.entityType,
      input.entityId,
      JSON.stringify(input.detail),
    ]
  );
}

function derivePlanStatus(currentStatus: ExecutionPlanStatus, statuses: PlanOperationStatus[]): ExecutionPlanStatus {
  if (statuses.length > 0 && statuses.every((s) => s === "confirmed")) {
    return "completed";
  }
  if (currentStatus === "paused" || currentStatus === "abstained" || currentStatus === "cancelled") {
    return currentStatus;
  }
  if (statuses.length > 0 && statuses.every((s) => s === "cancelled")) {
    return "cancelled";
  }
  if (statuses.some((s) => s === "reconciliation_required")) {
    return "recovering";
  }
  if (statuses.some((s) => s === "submitting" || s === "submitted" || s === "confirming")) {
    return "executing";
  }
  const hasFailed = statuses.some((s) => s === "failed");
  const hasBlocked = statuses.some((s) => s === "blocked");
  const hasReadyOrAuth = statuses.some((s) => s === "authorized" || s === "reserved" || s === "ready");
  const hasConfirmed = statuses.some((s) => s === "confirmed");

  if (hasFailed) {
    return hasReadyOrAuth ? "executing" : "failed";
  }
  if (hasBlocked) {
    return hasReadyOrAuth ? "executing" : "recovering";
  }
  if (hasConfirmed && statuses.some((s) => s !== "confirmed" && s !== "cancelled")) {
    return "executing";
  }
  if (hasReadyOrAuth) {
    return "authorized";
  }
  if (statuses.some((s) => s === "awaiting_authorization")) {
    return "awaiting_authorization";
  }
  return "planned";
}

function isSettlementOutputOp(op: ExecutionPlanOperationRecord, objectiveAssetId: string, hasDestSwap: boolean): boolean {
  if (!op.outputAssetId || !sameAsset(op.outputAssetId, objectiveAssetId)) return false;
  if (op.kind === "local-swap" || op.kind === "settlement-transfer" || op.kind === "saucerswap-v2-swap") {
    return true;
  }
  if (op.kind === "cross-chain-transfer" && !hasDestSwap) {
    return true;
  }
  return false;
}

async function recomputePlanStateInTx(
  tx: Tx,
  workspaceId: string,
  planRow: Row,
  objectiveRow: Row
): Promise<ExecutionPlanRecord> {
  const opsRes = await tx.query<Row>(
    `select * from execution_plan_operations
     where workspace_id = $1 and plan_id = $2
     order by sequence_order asc, created_at asc`,
    [workspaceId, planRow.id]
  );
  const ops = opsRes.rows.map(toPlanOperationRecord);
  const currentPlan = toExecutionPlanRecord(planRow);
  const nextStatus = derivePlanStatus(
    currentPlan.status,
    ops.map((o) => o.status)
  );

  const objectiveAssetId = String(objectiveRow.asset_id);
  const objectiveTarget = String(objectiveRow.target_amount);
  const hasDestSwap = ops.some((o) => o.kind === "saucerswap-v2-swap");
  const initialConfirmedSettled =
    typeof currentPlan.payload.initialConfirmedSettled === "string" &&
    /^\d+$/.test(currentPlan.payload.initialConfirmedSettled)
      ? currentPlan.payload.initialConfirmedSettled
      : "0";

  let confirmedOpOutput = "0";
  let countedConfirmedSettlementOps = 0;
  let summedUsdcFees = "0";
  for (const op of ops) {
    if (op.status === "confirmed" && op.actualOutputAmount !== null && isSettlementOutputOp(op, objectiveAssetId, hasDestSwap)) {
      confirmedOpOutput = exactAdd(confirmedOpOutput, op.actualOutputAmount);
      countedConfirmedSettlementOps += 1;
    }
    if (op.actualFeeAmount !== null && isUsdcAsset(op.actualFeeAssetId)) {
      summedUsdcFees = exactAdd(summedUsdcFees, op.actualFeeAmount);
    }
  }

  let confirmedSettled = currentPlan.confirmedSettled;
  if (countedConfirmedSettlementOps > 0) {
    const computedSettled = exactAdd(initialConfirmedSettled, confirmedOpOutput);
    confirmedSettled =
      BigInt(computedSettled) >= BigInt(currentPlan.confirmedSettled)
        ? computedSettled
        : currentPlan.confirmedSettled;
  }
  const remainingShortfall = exactSubFloorZero(objectiveTarget, confirmedSettled);
  const actualFeesUsdc =
    BigInt(summedUsdcFees) >= BigInt(currentPlan.actualFeesUsdc) ? summedUsdcFees : currentPlan.actualFeesUsdc;

  const shouldUpdate =
    nextStatus !== currentPlan.status ||
    confirmedSettled !== currentPlan.confirmedSettled ||
    remainingShortfall !== currentPlan.remainingShortfall ||
    actualFeesUsdc !== currentPlan.actualFeesUsdc ||
    (nextStatus === "completed" && !currentPlan.completedAt);

  if (!shouldUpdate) return currentPlan;

  const updated = (
    await tx.query<Row>(
      `update execution_plans
       set status = $3,
           confirmed_settled = $4,
           remaining_shortfall = $5,
           actual_fees_usdc = $6,
           completed_at = case when $3 = 'completed' then coalesce(completed_at, now()) else completed_at end,
           updated_at = now()
       where workspace_id = $1 and id = $2
       returning *`,
      [workspaceId, currentPlan.id, nextStatus, confirmedSettled, remainingShortfall, actualFeesUsdc]
    )
  ).rows[0];
  return toExecutionPlanRecord(updated);
}

async function loadOverviewInTx(tx: Tx, workspaceId: string, planId: string): Promise<ExecutionOverviewSnapshot> {
  const planRow = (
    await tx.query<Row>("select * from execution_plans where workspace_id = $1 and id = $2", [workspaceId, planId])
  ).rows[0];
  if (!planRow) {
    throw new StoreError("not_found", "Execution plan not found in this workspace.");
  }
  const plan = toExecutionPlanRecord(planRow);

  const objRow = (
    await tx.query<Row>("select id, target_amount from objectives where workspace_id = $1 and id = $2", [
      workspaceId,
      plan.objectiveId,
    ])
  ).rows[0];
  if (!objRow) {
    throw new StoreError("not_found", "Objective for execution plan not found in this workspace.");
  }

  const opsRes = await tx.query<Row>(
    `select * from execution_plan_operations
     where workspace_id = $1 and plan_id = $2
     order by sequence_order asc, created_at asc`,
    [workspaceId, plan.id]
  );
  const attemptsRes = await tx.query<Row>(
    `select * from execution_submission_attempts
     where workspace_id = $1 and plan_id = $2
     order by created_at asc, attempt_number asc`,
    [workspaceId, plan.id]
  );
  const revisionsRes = await tx.query<Row>(
    `select * from execution_recovery_revisions
     where workspace_id = $1 and plan_id = $2
     order by to_revision asc`,
    [workspaceId, plan.id]
  );

  const operations = opsRes.rows.map(toPlanOperationRecord);
  const attempts = attemptsRes.rows.map(toSubmissionAttemptRecord);
  const recoveryRevisions = revisionsRes.rows.map(toRecoveryRevisionRecord);

  const executionIds = Array.from(
    new Set(operations.map((o) => o.executionId).filter((id): id is string => Boolean(id)))
  );
  const allocRes = await tx.query<{ state: string; total: string }>(
    `select state, coalesce(sum(amount), 0)::text as total
     from capital_allocations
     where workspace_id = $1
       and (objective_id = $2 or (cardinality($3::uuid[]) > 0 and execution_id = any($3::uuid[])))
     group by state`,
    [workspaceId, plan.objectiveId, executionIds]
  );

  const capitalSummary: ExecutionOverviewSnapshot["capitalSummary"] = {
    reserved: "0",
    committed: "0",
    inFlight: "0",
    finalized: "0",
    released: "0",
  };
  for (const r of allocRes.rows) {
    const total = String(r.total ?? "0");
    if (r.state === "reserved") capitalSummary.reserved = total;
    else if (r.state === "committed") capitalSummary.committed = total;
    else if (r.state === "in_flight") capitalSummary.inFlight = total;
    else if (r.state === "finalized") capitalSummary.finalized = total;
    else if (r.state === "released") capitalSummary.released = total;
  }

  const targetAmount = String(objRow.target_amount);
  const completed = plan.status === "completed" && BigInt(plan.remainingShortfall) === ZERO_BI;

  return {
    plan,
    operations,
    attempts,
    recoveryRevisions,
    capitalSummary,
    objectiveSettlement: {
      targetAmount,
      confirmedSettled: plan.confirmedSettled,
      remainingShortfall: plan.remainingShortfall,
      completed,
    },
  };
}

// Exported Execution Coordinator API --------------------------------------------------------------------------

/**
 * Compiles a verified FinancialDecision and its selected Strategy into a durable execution_plans +
 * execution_plan_operations dependency DAG. Fails closed unless the decision is selected, verified,
 * execution-eligible, and matches current DB objective and policy revisions.
 */
export async function compileExecutionPlanFromDecision(
  db: Database,
  userId: string,
  workspaceId: string,
  input: {
    decisionId: string;
    expirySeconds?: number;
    recoveryBudgetUsdc?: BaseUnits;
  }
): Promise<ExecutionOverviewSnapshot> {
  const validWsId = requireUuid(workspaceId, "workspace");
  const validDecId = requireUuid(input.decisionId, "decision");
  const expirySeconds = input.expirySeconds ?? DEFAULT_PLAN_EXPIRY_SECONDS;
  if (!Number.isFinite(expirySeconds) || expirySeconds <= 0) {
    throw new StoreError("invalid", "expirySeconds must be a positive number.");
  }
  const recoveryBudgetUsdc = parseExactBaseUnits(input.recoveryBudgetUsdc ?? "0", "recoveryBudgetUsdc", true);
  const planExpiresAt = new Date(Date.now() + Math.floor(expirySeconds) * 1000).toISOString();

  return transaction(db, userId, async (tx) => {
    const { environment } = await requireRole(tx, userId, validWsId, WRITERS);

    const decisionRow = (
      await tx.query<Row>(
        `select * from financial_decisions
         where workspace_id = $1 and environment = $2 and id = $3
         for update`,
        [validWsId, environment, validDecId]
      )
    ).rows[0];
    if (!decisionRow) {
      throw new StoreError("not_found", "Financial decision not found in this workspace.");
    }

    if (
      decisionRow.status !== "selected" ||
      decisionRow.verification_passed !== true ||
      decisionRow.execution_eligible !== true ||
      !decisionRow.selected_strategy_id
    ) {
      throw new StoreError(
        "conflict",
        "Decision is not verified and execution-eligible; execution plan compilation blocked."
      );
    }

    const objectiveId = String(decisionRow.objective_id);
    const strategyId = String(decisionRow.selected_strategy_id);

    const stratRow = (
      await tx.query<Row>(
        `select * from strategies
         where workspace_id = $1 and objective_id = $2 and id = $3`,
        [validWsId, objectiveId, strategyId]
      )
    ).rows[0];
    if (!stratRow) {
      throw new StoreError("conflict", "Selected strategy does not belong to this workspace and objective.");
    }
    if (stratRow.verification !== "passed") {
      throw new StoreError("conflict", "Selected strategy has not passed independent verification.");
    }

    const objRow = (
      await tx.query<Row>("select * from objectives where workspace_id = $1 and id = $2", [validWsId, objectiveId])
    ).rows[0];
    if (!objRow) {
      throw new StoreError("not_found", "Objective not found in this workspace.");
    }
    if (NON_EXECUTABLE_OBJECTIVE_STATUSES.has(String(objRow.status))) {
      throw new StoreError("conflict", `Objective in status '${String(objRow.status)}' cannot compile a new plan.`);
    }

    const objectiveRecord = toRecord<ObjectiveRecord>(objRow);
    const deadlineMs = Date.parse(objectiveRecord.deadline);
    if (!Number.isFinite(deadlineMs) || deadlineMs <= Date.now()) {
      throw new StoreError("conflict", "Objective deadline has elapsed; execution plan compilation blocked.");
    }
    const currentObjectiveRevision = objectiveRevision(objectiveRecord);
    if (currentObjectiveRevision !== String(decisionRow.objective_revision)) {
      throw new StoreError(
        "conflict",
        "Objective terms changed after decision verification; re-evaluation is required before compilation."
      );
    }

    const polRow = (
      await tx.query<Row>(
        "select * from financial_policies where workspace_id = $1 order by version desc limit 1",
        [validWsId]
      )
    ).rows[0];
    if (!polRow) {
      throw new StoreError("not_found", "Workspace financial policy not found.");
    }
    const policyRecord = toRecord<FinancialPolicyRecord>(polRow);
    if (Number(policyRecord.version) !== Number(decisionRow.policy_version)) {
      throw new StoreError(
        "conflict",
        "Workspace financial policy changed after decision verification; re-evaluation is required before compilation."
      );
    }

    // Check if an execution plan already exists for (workspace, objective, strategy, recovery_revision = 0)
    const existingPlanRow = (
      await tx.query<Row>(
        `select * from execution_plans
         where workspace_id = $1 and objective_id = $2 and strategy_id = $3 and recovery_revision = 0`,
        [validWsId, objectiveId, strategyId]
      )
    ).rows[0];
    if (existingPlanRow) {
      if (
        String(existingPlanRow.decision_id) === validDecId &&
        existingPlanRow.status !== "cancelled" &&
        existingPlanRow.status !== "failed"
      ) {
        return loadOverviewInTx(tx, validWsId, String(existingPlanRow.id));
      }
      throw new StoreError(
        "conflict",
        "An execution plan already exists for this objective, strategy, and recovery revision."
      );
    }

    const decisionPayload = asObject(decisionRow.payload) as unknown as DecisionPayloadWithMeta;
    if (
      typeof decisionPayload.worldRevisionHash === "string" &&
      decisionPayload.worldRevisionHash !== String(decisionRow.world_revision_hash)
    ) {
      throw new StoreError("conflict", "Decision world revision hash mismatch.");
    }
    const candidatePlan = findCandidatePlanInDecisionPayload(decisionPayload, strategyId);
    if (!candidatePlan) {
      throw new StoreError("conflict", "Selected strategy plan graph is missing from decision payload.");
    }
    if (
      !candidatePlan.feasible ||
      candidatePlan.category === "no_action" ||
      candidatePlan.category === "deferred_settlement"
    ) {
      throw new StoreError(
        "conflict",
        `Strategy category '${candidatePlan.category}' is not executable.`
      );
    }

    const compiledNodes = compileActionGraph(candidatePlan.actionGraph, environment, planExpiresAt);

    // Verify any referenced wallet IDs belong to this workspace and network
    const referencedWalletIds = Array.from(
      new Set(compiledNodes.map((n) => n.walletId).filter((id): id is string => Boolean(id)))
    );
    if (referencedWalletIds.length > 0) {
      const walletRes = await tx.query<{ id: string; network: NetworkId }>(
        `select id, network from wallets
         where workspace_id = $1 and id = any($2::uuid[]) and disabled_at is null`,
        [validWsId, referencedWalletIds]
      );
      const walletNetMap = new Map(walletRes.rows.map((w) => [String(w.id), w.network]));
      for (const item of compiledNodes) {
        if (!item.walletId) continue;
        const wNet = walletNetMap.get(item.walletId);
        if (!wNet || wNet !== item.node.network) {
          throw new StoreError(
            "conflict",
            `Referenced wallet '${item.walletId}' is missing, disabled, or does not match network '${item.node.network}'.`
          );
        }
      }
    }

    const initialRemainingShortfall = parseExactBaseUnits(
      decisionPayload.recoveryPlan?.reconstruction?.remainingObjectiveShortfall ??
        decisionPayload.interpretation?.incrementalShortfall ??
        decisionPayload.searchResult?.incrementalShortfall ??
        objectiveRecord.targetAmount,
      "remainingShortfall",
      true
    );
    const initialConfirmedSettled = parseExactBaseUnits(
      decisionPayload.interpretation?.alreadyCovered ??
        exactSubFloorZero(objectiveRecord.targetAmount, initialRemainingShortfall),
      "confirmedSettled",
      true
    );
    const strategyRevision =
      typeof candidatePlan.strategyRevision === "string" && candidatePlan.strategyRevision.trim().length > 0
        ? candidatePlan.strategyRevision.trim()
        : createHash("sha256").update(canonicalJson(candidatePlan)).digest("hex");

    const planRow = (
      await tx.query<Row>(
        `insert into execution_plans (
           workspace_id, environment, objective_id, objective_revision, decision_id,
           strategy_id, strategy_revision, world_revision_hash, policy_version,
           recovery_revision, parent_plan_id, status, remaining_shortfall, confirmed_settled,
           actual_fees_usdc, recovery_budget_remaining_usdc, expires_at, payload
         ) values (
           $1, $2, $3, $4, $5,
           $6, $7, $8, $9,
           0, null, 'planned', $10, $11,
           0, $12, $13, $14
         )
         returning *`,
        [
          validWsId,
          environment,
          objectiveId,
          String(decisionRow.objective_revision),
          validDecId,
          strategyId,
          strategyRevision,
          String(decisionRow.world_revision_hash),
          Number(decisionRow.policy_version),
          initialRemainingShortfall,
          initialConfirmedSettled,
          recoveryBudgetUsdc,
          planExpiresAt,
          JSON.stringify({
            label: candidatePlan.label,
            category: candidatePlan.category,
            fundingMode: candidatePlan.fundingMode,
            initialConfirmedSettled,
            initialRemainingShortfall,
            criticalPathIds: candidatePlan.actionGraph.criticalPathIds ?? [],
            estimatedCostUsdc: candidatePlan.estimatedCostUsdc,
            estimatedSettlement: candidatePlan.estimatedSettlement,
          }),
        ]
      )
    ).rows[0];
    const planId = String(planRow.id);

    for (const item of compiledNodes) {
      const n = item.node;
      await tx.query(
        `insert into execution_plan_operations (
           workspace_id, plan_id, operation_key, sequence_order, kind, network, protocol,
           input_asset_id, output_asset_id, input_amount, expected_output_amount, min_output_amount,
           max_fee_usdc, depends_on_keys, preconditions, expected_effects, settlement_verification,
           wallet_id, status, expires_at
         ) values (
           $1, $2, $3, $4, $5, $6, $7,
           $8, $9, $10, $11, $12,
           $13, $14, $15, $16, $17,
           $18, 'planned', $19
         )`,
        [
          validWsId,
          planId,
          n.operationKey,
          n.sequenceOrder,
          n.kind,
          n.network,
          n.protocol,
          n.inputAssetId,
          n.outputAssetId,
          n.inputAmount,
          n.expectedOutputAmount,
          n.minOutputAmount,
          n.maxFeeUsdc,
          n.dependsOnKeys,
          JSON.stringify(n.preconditions),
          JSON.stringify(n.expectedEffects),
          JSON.stringify(n.settlementVerification),
          item.walletId,
          n.expiresAt,
        ]
      );
    }

    await recordPlanAgentEvent(tx, validWsId, {
      objectiveId,
      stage: "execute",
      eventType: "execution_plan_compiled",
      entityType: "decision",
      entityId: validDecId,
      detail: {
        planId,
        strategyId,
        strategyRevision,
        operationCount: compiledNodes.length,
        operationKeys: compiledNodes.map((c) => c.node.operationKey),
        expiresAt: planExpiresAt,
      },
    });

    await appendAuditInTx(tx, validWsId, {
      recordType: "execution_result",
      objectiveId,
      payload: {
        action: "execution_plan_compiled",
        planId,
        decisionId: validDecId,
        objectiveRevision: String(decisionRow.objective_revision),
        worldRevisionHash: String(decisionRow.world_revision_hash),
        policyVersion: Number(decisionRow.policy_version),
        strategyId,
        strategyRevision,
        operationCount: compiledNodes.length,
      },
    });

    return loadOverviewInTx(tx, validWsId, planId);
  });
}

/**
 * Atomically claims ready operations whose dependencies are all 'confirmed', using FOR UPDATE SKIP LOCKED
 * and incrementing fence + lease assignment. Supports crash recovery ONLY for expired 'submitting' leases
 * (never re-claims 'submitted' or 'reconciliation_required').
 */
export async function claimEligiblePlanOperations(
  db: Database,
  userId: string,
  workspaceId: string,
  planId: string,
  opts?: {
    workerId?: string;
    leaseSeconds?: number;
    maxConcurrent?: number;
  }
): Promise<ExecutionPlanOperationRecord[]> {
  const validWsId = requireUuid(workspaceId, "workspace");
  const validPlanId = requireUuid(planId, "plan");
  const workerId = (opts?.workerId ?? "worker-default").trim();
  if (!workerId || workerId.length > 120) {
    throw new StoreError("invalid", "workerId must be between 1 and 120 characters.");
  }

  const leaseSecondsRaw = opts?.leaseSeconds ?? DEFAULT_LEASE_SECONDS;
  if (!Number.isFinite(leaseSecondsRaw) || leaseSecondsRaw <= 0) {
    throw new StoreError("invalid", "leaseSeconds must be a positive number.");
  }
  const leaseSeconds = Math.max(1, Math.min(3600, Math.floor(leaseSecondsRaw)));

  const maxConcurrentRaw = opts?.maxConcurrent ?? DEFAULT_MAX_CONCURRENT;
  if (!Number.isFinite(maxConcurrentRaw) || maxConcurrentRaw < 1) {
    throw new StoreError("invalid", "maxConcurrent must be at least 1.");
  }
  const maxConcurrent = Math.max(1, Math.min(50, Math.floor(maxConcurrentRaw)));

  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, validWsId, WRITERS);

    const planRow = (
      await tx.query<Row>(
        "select * from execution_plans where workspace_id = $1 and id = $2",
        [validWsId, validPlanId]
      )
    ).rows[0];
    if (!planRow) {
      throw new StoreError("not_found", "Execution plan not found in this workspace.");
    }

    const planStatus = planRow.status as ExecutionPlanStatus;
    if (UNCLAIMABLE_PLAN_STATUSES.has(planStatus)) {
      throw new StoreError(
        "conflict",
        `Cannot claim operations when execution plan status is '${planStatus}'.`
      );
    }
    if (new Date(toIso(planRow.expires_at)).getTime() <= Date.now()) {
      throw new StoreError("conflict", "Execution plan has expired and cannot claim further operations.");
    }

    const polRow = (
      await tx.query<Row>(
        "select permissions from financial_policies where workspace_id = $1 order by version desc limit 1",
        [validWsId]
      )
    ).rows[0];
    if (!polRow || asObject(polRow.permissions).executionPaused === true) {
      throw new StoreError("conflict", "Workspace execution is paused by emergency controls.");
    }

    const opAuthRefRows = (
      await tx.query<{ authorization_id: string | null }>(
        `select distinct authorization_id
         from execution_plan_operations
         where workspace_id = $1 and plan_id = $2
           and status in ('authorized', 'reserved', 'ready', 'submitting')`,
        [validWsId, validPlanId]
      )
    ).rows;
    const explicitAuthIds = opAuthRefRows
      .map((r) => r.authorization_id)
      .filter((id): id is string => typeof id === "string" && id.length > 0);

    if (explicitAuthIds.length > 0) {
      const { rows: authRows } = await tx.query<{
        id: string;
        revoked_at: Date | string | null;
        unexpired: boolean;
      }>(
        `select id, revoked_at, (expires_at > now()) as unexpired
         from authorizations
         where workspace_id = $1 and id = any($2::uuid[])`,
        [validWsId, explicitAuthIds]
      );
      if (authRows.length !== explicitAuthIds.length) {
        throw new StoreError("conflict", "Execution plan references a missing authorization.");
      }
      for (const a of authRows) {
        if (a.revoked_at !== null) {
          throw new StoreError("conflict", "Execution plan authorization has been revoked.");
        }
        if (!a.unexpired) {
          throw new StoreError("conflict", "Execution plan authorization has expired.");
        }
      }
    }

    const { rows: planAuthRows } = await tx.query<{
      id: string;
      revoked_at: Date | string | null;
      unexpired: boolean;
    }>(
      `select id, revoked_at, (expires_at > now()) as unexpired
       from authorizations
       where workspace_id = $1
         and (plan_id = $2 or (plan_id is null and objective_id = $3 and strategy_id = $4))
       order by created_at desc`,
      [validWsId, validPlanId, planRow.objective_id, planRow.strategy_id]
    );
    if (planAuthRows.length > 0 && !planAuthRows.some((a) => a.revoked_at === null && a.unexpired)) {
      throw new StoreError("conflict", "Execution plan authorization has been revoked or expired.");
    }

    const writerApproverCount = (
      await tx.query<{ cnt: number }>(
        `select count(distinct user_id)::int as cnt
         from workspace_members
         where workspace_id = $1 and role in ('owner', 'approver', 'operator')`,
        [validWsId]
      )
    ).rows[0]?.cnt ?? 0;
    const enforceSeparationOfDuties = writerApproverCount > 1;

    const claimRes = await tx.query<Row>(
      `with eligible as (
         select op.id, op.status as prior_status
         from execution_plan_operations op
         where op.workspace_id = $1
           and op.plan_id = $2
           and (op.expires_at is null or op.expires_at > now())
           and (
             op.status in ('authorized', 'reserved', 'ready')
             or (
               op.status = 'submitting'
               and op.submitted_at is null
               and op.tx_reference is null
               and op.lease_expires_at is not null
               and op.lease_expires_at <= now()
             )
           )
           and (
             not $6::boolean
             or not exists (
               select 1 from authorizations a
               where a.workspace_id = $1
                 and a.id = coalesce(
                   op.authorization_id,
                   (
                     select a2.id from authorizations a2
                     where a2.workspace_id = $1
                       and a2.revoked_at is null
                       and a2.expires_at > now()
                       and (a2.plan_id = op.plan_id or (a2.plan_id is null and a2.objective_id = $8 and a2.strategy_id = $9))
                     order by a2.created_at desc
                     limit 1
                   )
                 )
                 and a.authorized_by = $7::uuid
             )
           )
           and not exists (
             select 1
             from unnest(op.depends_on_keys) as dep_key
             left join execution_plan_operations dep
               on dep.plan_id = op.plan_id and dep.operation_key = dep_key
             where dep.id is null or dep.status <> 'confirmed'
           )
         order by op.sequence_order asc, op.created_at asc
         limit $3
         for update of op skip locked
       )
       update execution_plan_operations target
       set status = 'submitting',
           fence = target.fence + 1,
           lease_owner = $4,
           lease_expires_at = now() + make_interval(secs => $5),
           updated_at = now()
       from eligible
       where target.id = eligible.id
       returning target.*, eligible.prior_status`,
      [
        validWsId,
        validPlanId,
        maxConcurrent,
        workerId,
        leaseSeconds,
        enforceSeparationOfDuties,
        userId,
        planRow.objective_id,
        planRow.strategy_id,
      ]
    );

    if (claimRes.rows.length === 0) {
      return [];
    }

    const claimed = claimRes.rows
      .map((r) => ({
        op: toPlanOperationRecord(r),
        recoveredFromExpiredLease: r.prior_status === "submitting",
      }))
      .sort((a, b) => a.op.sequenceOrder - b.op.sequenceOrder);

    const objRow = (
      await tx.query<Row>(
        "select id, asset_id, target_amount from objectives where workspace_id = $1 and id = $2",
        [validWsId, planRow.objective_id]
      )
    ).rows[0];
    if (objRow) {
      await recomputePlanStateInTx(tx, validWsId, planRow, objRow);
    }

    for (const item of claimed) {
      await recordPlanAgentEvent(tx, validWsId, {
        objectiveId: String(planRow.objective_id),
        stage: item.recoveredFromExpiredLease ? "recover" : "execute",
        eventType: item.recoveredFromExpiredLease ? "plan_operation_lease_recovered" : "plan_operation_claimed",
        entityType: "operation",
        entityId: item.op.id,
        detail: {
          planId: validPlanId,
          operationKey: item.op.operationKey,
          kind: item.op.kind,
          workerId,
          fence: item.op.fence,
          leaseExpiresAt: item.op.leaseExpiresAt,
          recoveredFromExpiredLease: item.recoveredFromExpiredLease,
        },
      });
    }

    return claimed.map((c) => c.op);
  });
}

/**
 * Transitions a plan operation using optimistic compare-and-swap fencing (id + expectedFence).
 * Never holds database locks open across external RPC calls. Recomputes plan status and records
 * immutable audit + agent event logs.
 */
export async function transitionPlanOperationState(
  db: Database,
  userId: string,
  workspaceId: string,
  operationId: string,
  input: {
    expectedFence: string;
    nextStatus: PlanOperationStatus;
    updates?: {
      txReference?: string;
      explorerUrl?: string;
      actualInputAmount?: BaseUnits;
      actualOutputAmount?: BaseUnits;
      actualFeeAmount?: BaseUnits;
      actualFeeAssetId?: string;
      reconciliationStatus?: ExecutionPlanOperationRecord["reconciliationStatus"];
      reconciliationEvidence?: Record<string, unknown>;
      executionId?: string;
      authorizationId?: string;
      allocationId?: string;
      crossChainTransferId?: string;
    };
    reason?: string;
  }
): Promise<ExecutionPlanOperationRecord> {
  const validWsId = requireUuid(workspaceId, "workspace");
  const validOpId = requireUuid(operationId, "operation");
  const expectedFence = typeof input.expectedFence === "string" ? input.expectedFence.trim() : "";
  if (!/^\d+$/.test(expectedFence)) {
    throw new StoreError("invalid", "expectedFence must be a non-negative integer string.");
  }
  if (!VALID_OPERATION_STATUSES.has(input.nextStatus)) {
    throw new StoreError("invalid", `Unsupported operation status '${String(input.nextStatus)}'.`);
  }

  const u = input.updates ?? {};
  const actualInputAmount =
    u.actualInputAmount !== undefined ? parseExactBaseUnits(u.actualInputAmount, "actualInputAmount", true) : undefined;
  const actualOutputAmount =
    u.actualOutputAmount !== undefined
      ? parseExactBaseUnits(u.actualOutputAmount, "actualOutputAmount", true)
      : undefined;
  const actualFeeAmount =
    u.actualFeeAmount !== undefined ? parseExactBaseUnits(u.actualFeeAmount, "actualFeeAmount", true) : undefined;
  const executionId = u.executionId !== undefined ? requireUuid(u.executionId, "execution") : undefined;
  const authorizationId = u.authorizationId !== undefined ? requireUuid(u.authorizationId, "authorization") : undefined;
  const allocationId = u.allocationId !== undefined ? requireUuid(u.allocationId, "allocation") : undefined;
  const crossChainTransferId =
    u.crossChainTransferId !== undefined ? requireUuid(u.crossChainTransferId, "crossChainTransfer") : undefined;

  if (u.reconciliationStatus !== undefined && !VALID_RECONCILIATION_STATUSES.has(u.reconciliationStatus)) {
    throw new StoreError("invalid", `Unsupported reconciliation status '${String(u.reconciliationStatus)}'.`);
  }
  if (
    u.reconciliationEvidence !== undefined &&
    (typeof u.reconciliationEvidence !== "object" ||
      u.reconciliationEvidence === null ||
      Array.isArray(u.reconciliationEvidence))
  ) {
    throw new StoreError("invalid", "reconciliationEvidence must be a JSON object.");
  }

  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, validWsId, WRITERS);

    const opRow = (
      await tx.query<Row>(
        `select * from execution_plan_operations
         where workspace_id = $1 and id = $2
         for update`,
        [validWsId, validOpId]
      )
    ).rows[0];
    if (!opRow) {
      throw new StoreError("not_found", "Execution plan operation not found in this workspace.");
    }

    const currentFence = String(opRow.fence);
    if (currentFence !== expectedFence) {
      throw new StoreError(
        "conflict",
        `Stale fence for operation '${String(opRow.operation_key)}': expected ${expectedFence}, actual ${currentFence}.`
      );
    }

    const currentStatus = opRow.status as PlanOperationStatus;
    const allowedNext = ALLOWED_OPERATION_TRANSITIONS[currentStatus] ?? [];
    if (!allowedNext.includes(input.nextStatus)) {
      throw new StoreError(
        "conflict",
        `Operation '${String(opRow.operation_key)}' cannot transition from '${currentStatus}' to '${input.nextStatus}'.`
      );
    }

    // Never allow a failed operation that already touched the network to roll back to an unsubmitted state
    if (
      currentStatus === "failed" &&
      (opRow.submitted_at !== null || opRow.tx_reference !== null)
    ) {
      throw new StoreError(
        "conflict",
        `Failed operation '${String(opRow.operation_key)}' already has submission state and cannot be re-queued.`
      );
    }

    // Enforce dependency completion before entering execution/submission/confirmation states
    const dependsOnKeys = asStringArray(opRow.depends_on_keys);
    if (
      dependsOnKeys.length > 0 &&
      (input.nextStatus === "submitting" ||
        input.nextStatus === "submitted" ||
        input.nextStatus === "confirming" ||
        input.nextStatus === "confirmed")
    ) {
      const incompleteDeps = await tx.query<{ operation_key: string; status: string }>(
        `select dep_key as operation_key, coalesce(dep.status, 'missing') as status
         from unnest($2::text[]) as dep_key
         left join execution_plan_operations dep
           on dep.plan_id = $1 and dep.operation_key = dep_key
         where dep.id is null or dep.status <> 'confirmed'`,
        [opRow.plan_id, dependsOnKeys]
      );
      if (incompleteDeps.rows.length > 0) {
        throw new StoreError(
          "conflict",
          `Operation '${String(opRow.operation_key)}' cannot move to '${input.nextStatus}' while dependencies are incomplete: ${incompleteDeps.rows.map((r) => `${r.operation_key}(${r.status})`).join(", ")}.`
        );
      }
    }

    const planRow = (
      await tx.query<Row>(
        "select * from execution_plans where workspace_id = $1 and id = $2",
        [validWsId, opRow.plan_id]
      )
    ).rows[0];
    if (!planRow) {
      throw new StoreError("not_found", "Parent execution plan not found in this workspace.");
    }

    const objRow = (
      await tx.query<Row>(
        "select id, asset_id, target_amount from objectives where workspace_id = $1 and id = $2",
        [validWsId, planRow.objective_id]
      )
    ).rows[0];
    if (!objRow) {
      throw new StoreError("not_found", "Objective not found in this workspace.");
    }

    const nextTxReference = u.txReference !== undefined ? u.txReference : (opRow.tx_reference as string | null);
    const nextExplorerUrl = u.explorerUrl !== undefined ? u.explorerUrl : (opRow.explorer_url as string | null);
    const nextInputAmt =
      actualInputAmount !== undefined ? actualInputAmount : (opRow.actual_input_amount as string | null);
    const nextOutputAmt =
      actualOutputAmount !== undefined ? actualOutputAmount : (opRow.actual_output_amount as string | null);
    const nextFeeAmt = actualFeeAmount !== undefined ? actualFeeAmount : (opRow.actual_fee_amount as string | null);
    const nextFeeAsset =
      u.actualFeeAssetId !== undefined ? u.actualFeeAssetId : (opRow.actual_fee_asset_id as string | null);
    const nextExecId = executionId !== undefined ? executionId : (opRow.execution_id as string | null);
    const nextAuthId = authorizationId !== undefined ? authorizationId : (opRow.authorization_id as string | null);
    const nextAllocId = allocationId !== undefined ? allocationId : (opRow.allocation_id as string | null);
    const nextXchainId =
      crossChainTransferId !== undefined ? crossChainTransferId : (opRow.cross_chain_transfer_id as string | null);

    let nextReconStatus: ReconciliationStageStatus =
      u.reconciliationStatus ?? (opRow.reconciliation_status as ReconciliationStageStatus);
    if (u.reconciliationStatus === undefined) {
      if (input.nextStatus === "confirmed") nextReconStatus = "settlement_verified";
      else if (input.nextStatus === "reconciliation_required") nextReconStatus = "reconciliation_required";
      else if (input.nextStatus === "submitted") nextReconStatus = "broadcast";
      else if (input.nextStatus === "confirming") nextReconStatus = "included";
      else if (input.nextStatus === "failed") nextReconStatus = "failed";
    }

    const mergedReconEvidence =
      u.reconciliationEvidence !== undefined
        ? { ...asObject(opRow.reconciliation_evidence), ...u.reconciliationEvidence }
        : asObject(opRow.reconciliation_evidence);

    const enteringSubmission =
      (currentStatus === "submitting" &&
        (input.nextStatus === "submitted" ||
          input.nextStatus === "confirming" ||
          input.nextStatus === "confirmed" ||
          input.nextStatus === "reconciliation_required" ||
          (input.nextStatus === "failed" && Boolean(nextTxReference)))) ||
      (currentStatus !== "submitted" &&
        currentStatus !== "confirming" &&
        currentStatus !== "reconciliation_required" &&
        input.nextStatus === "submitted");

    const nextSubmissionCount = Number(opRow.submission_count) + (enteringSubmission ? 1 : 0);
    const clearLease = input.nextStatus !== "submitting";
    const markSubmitted =
      enteringSubmission ||
      input.nextStatus === "submitted" ||
      input.nextStatus === "confirming" ||
      input.nextStatus === "confirmed" ||
      input.nextStatus === "reconciliation_required";
    const markConfirmed = input.nextStatus === "confirmed";

    const updatedRes = await tx.query<Row>(
      `update execution_plan_operations
       set status = $4,
           fence = fence + 1,
           lease_owner = case when $5::boolean then null else lease_owner end,
           lease_expires_at = case when $5::boolean then null else lease_expires_at end,
           submission_count = $6,
           tx_reference = $7,
           explorer_url = $8,
           actual_input_amount = $9,
           actual_output_amount = $10,
           actual_fee_amount = $11,
           actual_fee_asset_id = $12,
           reconciliation_status = $13,
           reconciliation_evidence = $14,
           execution_id = $15,
           authorization_id = $16,
           allocation_id = $17,
           cross_chain_transfer_id = $18,
           submitted_at = case when $19::boolean then coalesce(submitted_at, now()) else submitted_at end,
           confirmed_at = case when $20::boolean then coalesce(confirmed_at, now()) else confirmed_at end,
           updated_at = now()
       where workspace_id = $1 and id = $2 and fence = $3
       returning *`,
      [
        validWsId,
        validOpId,
        expectedFence,
        input.nextStatus,
        clearLease,
        nextSubmissionCount,
        nextTxReference,
        nextExplorerUrl,
        nextInputAmt,
        nextOutputAmt,
        nextFeeAmt,
        nextFeeAsset,
        nextReconStatus,
        JSON.stringify(mergedReconEvidence),
        nextExecId,
        nextAuthId,
        nextAllocId,
        nextXchainId,
        markSubmitted,
        markConfirmed,
      ]
    );
    if (!updatedRes.rows[0]) {
      throw new StoreError("conflict", "Operation fence changed concurrently during transition.");
    }

    const updatedOp = toPlanOperationRecord(updatedRes.rows[0]);
    const updatedPlan = await recomputePlanStateInTx(tx, validWsId, planRow, objRow);

    const isRecoveryStage =
      input.nextStatus === "reconciliation_required" || updatedPlan.status === "recovering";
    await recordPlanAgentEvent(tx, validWsId, {
      objectiveId: updatedPlan.objectiveId,
      stage: isRecoveryStage ? "recover" : "execute",
      eventType: `plan_operation_${input.nextStatus}`,
      entityType: "operation",
      entityId: updatedOp.id,
      detail: {
        planId: updatedPlan.id,
        operationKey: updatedOp.operationKey,
        kind: updatedOp.kind,
        previousStatus: currentStatus,
        nextStatus: input.nextStatus,
        previousFence: expectedFence,
        newFence: updatedOp.fence,
        txReference: updatedOp.txReference,
        reason: input.reason ?? null,
        planStatus: updatedPlan.status,
      },
    });

    let auditType: AuditRecordType = "execution_result";
    if (updatedPlan.status === "completed") auditType = "final_settlement";
    else if (input.nextStatus === "authorized" || input.nextStatus === "reserved") {
      auditType = "financial_authorization";
    } else if (input.nextStatus === "reconciliation_required") {
      auditType = "recovery_decision";
    }

    await appendAuditInTx(tx, validWsId, {
      recordType: auditType,
      objectiveId: updatedPlan.objectiveId,
      payload: {
        action: "plan_operation_transition",
        planId: updatedPlan.id,
        operationId: updatedOp.id,
        operationKey: updatedOp.operationKey,
        kind: updatedOp.kind,
        previousStatus: currentStatus,
        nextStatus: input.nextStatus,
        fence: updatedOp.fence,
        txReference: updatedOp.txReference,
        actualOutputAmount: updatedOp.actualOutputAmount,
        reconciliationStatus: updatedOp.reconciliationStatus,
        planStatus: updatedPlan.status,
        reason: input.reason ?? null,
      },
    });

    return updatedOp;
  });
}

/**
 * Cancels ONLY unsubmitted pre-execution operations ('planned', 'awaiting_authorization', 'authorized',
 * 'reserved', 'ready'). Never touches 'submitting', 'submitted', 'confirming', 'confirmed', or
 * 'reconciliation_required'.
 */
export async function cancelUnsubmittedPlanOperations(
  db: Database,
  userId: string,
  workspaceId: string,
  planId: string,
  reason: string
): Promise<{ cancelledOperationIds: string[]; skippedSubmittedIds: string[] }> {
  const validWsId = requireUuid(workspaceId, "workspace");
  const validPlanId = requireUuid(planId, "plan");
  const cleanReason = typeof reason === "string" ? reason.trim() : "";
  if (!cleanReason) {
    throw new StoreError("invalid", "A non-empty cancellation reason is required.");
  }

  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, validWsId, WRITERS);

    const planRow = (
      await tx.query<Row>(
        "select * from execution_plans where workspace_id = $1 and id = $2 for update",
        [validWsId, validPlanId]
      )
    ).rows[0];
    if (!planRow) {
      throw new StoreError("not_found", "Execution plan not found in this workspace.");
    }

    const opsRes = await tx.query<Row>(
      `select * from execution_plan_operations
       where workspace_id = $1 and plan_id = $2
       order by sequence_order asc, created_at asc
       for update`,
      [validWsId, validPlanId]
    );

    const toCancelIds: string[] = [];
    const skippedSubmittedIds: string[] = [];

    for (const r of opsRes.rows) {
      const status = r.status as PlanOperationStatus;
      if (UNSUBMITTED_CANCELLABLE_STATUSES.includes(status)) {
        toCancelIds.push(String(r.id));
      } else if (PROTECTED_SUBMITTED_STATUSES.has(status)) {
        skippedSubmittedIds.push(String(r.id));
      }
    }

    let cancelledOperationIds: string[] = [];
    if (toCancelIds.length > 0) {
      const upd = await tx.query<{ id: string }>(
        `update execution_plan_operations
         set status = 'cancelled',
             fence = fence + 1,
             lease_owner = null,
             lease_expires_at = null,
             updated_at = now()
         where workspace_id = $1
           and plan_id = $2
           and id = any($3::uuid[])
           and status = any($4::text[])
         returning id`,
        [validWsId, validPlanId, toCancelIds, UNSUBMITTED_CANCELLABLE_STATUSES]
      );
      cancelledOperationIds = upd.rows.map((r) => String(r.id));
    }

    const objRow = (
      await tx.query<Row>(
        "select id, asset_id, target_amount from objectives where workspace_id = $1 and id = $2",
        [validWsId, planRow.objective_id]
      )
    ).rows[0];

    let updatedPlanStatus = String(planRow.status);
    if (objRow) {
      const updatedPlan = await recomputePlanStateInTx(tx, validWsId, planRow, objRow);
      updatedPlanStatus = updatedPlan.status;
    }

    if (cancelledOperationIds.length > 0 && updatedPlanStatus === "cancelled") {
      await tx.query(
        `update execution_plans
         set pause_reason = coalesce(pause_reason, $3),
             updated_at = now()
         where workspace_id = $1 and id = $2`,
        [validWsId, validPlanId, cleanReason]
      );
    }

    await recordPlanAgentEvent(tx, validWsId, {
      objectiveId: String(planRow.objective_id),
      stage: "recover",
      eventType: "unsubmitted_operations_cancelled",
      entityType: "decision",
      entityId: String(planRow.decision_id),
      detail: {
        planId: validPlanId,
        reason: cleanReason,
        cancelledOperationIds,
        skippedSubmittedIds,
        planStatus: updatedPlanStatus,
      },
    });

    await appendAuditInTx(tx, validWsId, {
      recordType: "recovery_decision",
      objectiveId: String(planRow.objective_id),
      payload: {
        action: "cancel_unsubmitted_plan_operations",
        planId: validPlanId,
        reason: cleanReason,
        cancelledOperationIds,
        skippedSubmittedIds,
        planStatus: updatedPlanStatus,
      },
    });

    return { cancelledOperationIds, skippedSubmittedIds };
  });
}

/**
 * Loads the complete durable execution snapshot for a plan: plan record, operation DAG nodes,
 * submission attempt log, recovery revisions, capital summary, and objective settlement status.
 */
export async function getExecutionPlanOverview(
  db: Database,
  userId: string,
  workspaceId: string,
  planId: string
): Promise<ExecutionOverviewSnapshot> {
  const validWsId = requireUuid(workspaceId, "workspace");
  const validPlanId = requireUuid(planId, "plan");

  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, validWsId, ALL_MEMBERS);
    return loadOverviewInTx(tx, validWsId, validPlanId);
  });
}

/**
 * Lists execution plans in a workspace, optionally filtered by objectiveId, ordered newest first.
 */
export async function listWorkspaceExecutionPlans(
  db: Database,
  userId: string,
  workspaceId: string,
  objectiveId?: string
): Promise<ExecutionPlanRecord[]> {
  const validWsId = requireUuid(workspaceId, "workspace");
  const validObjId = objectiveId ? requireUuid(objectiveId, "objective") : null;

  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, validWsId, ALL_MEMBERS);
    const { rows } = await tx.query<Row>(
      `select * from execution_plans
       where workspace_id = $1
         and ($2::uuid is null or objective_id = $2::uuid)
       order by created_at desc`,
      [validWsId, validObjId]
    );
    return rows.map(toExecutionPlanRecord);
  });
}
