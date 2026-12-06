import "server-only";
import { createHash } from "node:crypto";
import { HEDERA_NETWORKS } from "@/lib/networks";
import { ALL_MEMBERS, StoreError, WRITERS, requireRole, requireUuid, toRecord, transaction, type Database, type Tx } from "@/lib/server/db";
import { hederaNet, runTool } from "@/lib/server/hedera";
import { liquidity, quoteSwap } from "@/lib/server/saucerswap";
import { canonicalJson } from "@/lib/server/store";
import { refreshWorkspaceBalances } from "@/lib/server/treasury";
import {
  IntelligenceStepBlocked,
  runAgentCapabilityAndPlannerStep,
  runAgentDebateProofAndDecisionStep,
  runAgentDigitalTwinStep,
  runAgentEvidenceIntelligenceStep,
  runAgentPortfolioOptimizerStep,
  runAgentRecoveryStep,
  runAgentRegretAndAdaptiveStep,
} from "@/lib/server/intelligence-engine";
import { getAdaptiveModelSnapshot } from "@/lib/server/world-adaptive";
import { evaluateContextualEvidence } from "@/lib/server/world-evidence";
import { inspectMarketLiquidity } from "@/lib/server/world-liquidity";
import { buildFinancialStateSnapshot } from "@/lib/server/world-state";
import { evaluateTemporalHorizon } from "@/lib/server/world-temporal";
import { evaluateFinancialRisk } from "@/lib/server/world-uncertainty";
import type {
  AgentEventRecord,
  AgentFailure,
  AgentRunRecord,
  AgentRunStatus,
  AgentTaskRecord,
  AgentTaskStatus,
  FinancialPolicyRecord,
  ObjectiveRecord,
} from "@/types/finance";

// Durable orchestration: coordinates the intelligence modules through the lifecycle. It never reasons on their behalf,
// never signs and never moves funds. Work advances only inside bounded invocations (user, after() or cron).

type Row = Record<string, unknown>;
type Stage = AgentRunRecord["stage"];

const STAGES: Stage[] = ["anticipate", "investigate", "construct", "challenge", "execute", "recover", "evaluate", "improve"];
const ACTIVE: AgentRunStatus[] = ["queued", "running", "waiting", "blocked"];
const LIVE_OBJECTIVES = ["created", "investigating", "planning", "verifying", "awaiting_authorization", "executing", "recovering"];
const LEASE_SECONDS = 60;
const INVOCATION_BUDGET_MS = 9_000;
const MAX_INVOCATION_BUDGET_MS = 60_000;
const BACKOFF_MS = 5_000;
const CONTEXT_MAX_AGE_MS = 5 * 60_000;
const WAITING = "Waiting for intelligence engine.";

/** Forward moves may skip stages; anticipate is re-entered when a retry refreshes treasury context. */
export const canTransition = (from: Stage, to: Stage) => STAGES.indexOf(to) >= STAGES.indexOf(from) || to === "anticipate";

/** Revision of the financial terms a run was planned against; status changes are checked separately. */
export const objectiveRevision = (o: ObjectiveRecord) =>
  createHash("sha256").update(canonicalJson({
    network: o.network, destinationAccountId: o.destinationAccountId, assetId: o.assetId, targetAmount: o.targetAmount,
    deadline: o.deadline, maxExecutionCostUsdc: o.maxExecutionCostUsdc, maxIntelligenceBudgetUsdc: o.maxIntelligenceBudgetUsdc,
    maxCapitalExpenditureUsdc: o.maxCapitalExpenditureUsdc, minTreasuryReserveUsdc: o.minTreasuryReserveUsdc,
    maxSlippageBps: o.maxSlippageBps, constraints: o.constraints,
  })).digest("hex");

interface RunContext {
  run: AgentRunRecord;
  objective: ObjectiveRecord;
  policy: FinancialPolicyRecord;
  results: Record<string, Row>;
  settledExecutions: number;
}

/** A task error the orchestrator may show; transient ones are retried with backoff. */
class TaskError extends Error {
  readonly transient: boolean;
  constructor(message: string, transient: boolean) {
    super(message);
    this.transient = transient;
  }
}

/** Module contract: run absent means the module is not implemented and reports itself unavailable. */
interface TaskContract {
  key: string;
  stage: Stage;
  dependsOn: string[];
  maxAttempts?: number;
  starting?: string;
  unavailable?: string;
  skip?: (ctx: RunContext) => string | null;
  run?: (db: Database, ctx: RunContext) => Promise<Row>;
}

const noShortfall = (c: RunContext) => (c.results["dynamic-liquidity-horizon"]?.shortfall === "0" ? "No shortfall; strategy not required." : null);
const noRecovery = (c: RunContext) => (c.objective.status === "recovering" ? null : "No execution is recovering.");
const noOutcome = (c: RunContext) => (c.settledExecutions > 0 ? null : "No settled outcome to evaluate.");

async function validateObjective(_db: Database, { objective: o, policy: p }: RunContext): Promise<Row> {
  const assets = ["HBAR", HEDERA_NETWORKS[o.network === "hedera-mainnet" ? "mainnet" : "testnet"].usdcAsset.identifier];
  const violation = ([
    [(p.allowedNetworks as string[]).includes(o.network.split("-")[0]), "Objective network is not approved by policy."],
    [o.network.startsWith("hedera-") && assets.includes(o.assetId), "Objective asset is not approved."],
    [p.allowedOperations.includes("balance-read"), "Policy does not permit treasury analysis."],
    [BigInt(o.maxIntelligenceBudgetUsdc) <= BigInt(p.maxIntelligenceBudgetUsdc), "Intelligence budget exceeds policy."],
  ] as const).find(([passes]) => !passes);
  if (violation) throw new TaskError(violation[1], false);
  return {
    message: "Objective validated.",
    policyVersion: p.version,
    intelligenceBudget: { limit: o.maxIntelligenceBudgetUsdc, spent: "0", unit: "usdc_base_units" },
    permissions: { analysis: true, execution: false },
  };
}

async function loadTreasuryContext(db: Database, { run, objective }: RunContext): Promise<Row> {
  const { summary } = await refreshWorkspaceBalances(db, run.initiatedBy, run.workspaceId);
  const { metrics: m, calculationInputs: inputs } = summary;
  if (m.observedSettlementBalance === null || m.settlementBalanceStale) throw new TaskError("Treasury observation unavailable.", true);
  const worldState = await buildFinancialStateSnapshot(db, run.initiatedBy, run.workspaceId, { objectiveId: objective.id }).catch(() => null);
  return {
    message: "Treasury context loaded.",
    evaluatedAt: inputs.evaluatedAt,
    policyVersion: inputs.policyVersion,
    observationStatus: inputs.observationStatus,
    unit: { assetId: inputs.settlementAssetId, decimals: inputs.settlementDecimals, denomination: "base_units" },
    observedSettlementBalance: m.observedSettlementBalance,
    availableSettlementLiquidity: m.availableSettlementLiquidity,
    outstandingObligationsTotal: m.outstandingObligationsTotal,
    objectiveShortfall: m.objectiveShortfalls[objective.id] ?? null,
    worldStateRevisionHash: worldState?.revisionHash ?? null,
    settlementTotals: worldState?.settlementTotals ?? null,
    inconsistencies: worldState?.inconsistencies ?? [],
    provenance: summary.assets
      .filter((a) => a.assetId === inputs.settlementAssetId && a.availability === "ready")
      .map((a) => ({ walletId: a.walletId, network: a.network, source: a.source, observedAt: a.observedAt })),
  };
}

/** Dynamic Liquidity Horizon backed by temporal commitment & critical-path math; forecasting remains disabled when history is insufficient. */
async function liquidityHorizon(db: Database, { run, results, objective }: RunContext): Promise<Row> {
  const t = results.load_treasury_context;
  if (!t || Date.now() - Date.parse(String(t.evaluatedAt)) > CONTEXT_MAX_AGE_MS) throw new TaskError("Treasury context is stale.", true);
  if (t.objectiveShortfall === null) throw new TaskError("Shortfall unavailable for this objective asset.", false);
  const shortfall = String(t.objectiveShortfall);
  let temporalSummary: Row = {};
  try {
    const state = await buildFinancialStateSnapshot(db, run.initiatedBy, run.workspaceId, { objectiveId: objective.id });
    const temporal = await evaluateTemporalHorizon(db, run.initiatedBy, run.workspaceId, { objectiveId: objective.id, state });
    temporalSummary = {
      buckets: temporal.buckets,
      projectedShortfall: temporal.peakProjectedShortfall,
      potentialDeadlineViolation: temporal.potentialDeadlineViolation,
      timeRemainingSeconds: temporal.timeRemainingSeconds,
      timelinePoints: temporal.timeline.length,
    };
  } catch {
    temporalSummary = {};
  }
  return {
    message: BigInt(shortfall) > BigInt(0) ? "Shortfall detected." : "Target covered by observed balance.",
    availability: "available",
    shortfall,
    targetAmount: objective.targetAmount,
    unit: t.unit,
    deadline: objective.deadline,
    basedOn: t.evaluatedAt,
    forecast: "unavailable",
    ...temporalSummary,
  };
}

/** World Model 06.02 task: inspects executable local, external, and mixed conversion liquidity without selecting a strategy. */
async function worldMarketLiquidity(db: Database, { run, objective }: RunContext): Promise<Row> {
  const state = await buildFinancialStateSnapshot(db, run.initiatedBy, run.workspaceId, { objectiveId: objective.id });
  const liq = await inspectMarketLiquidity(db, run.initiatedBy, run.workspaceId, { objectiveId: objective.id, stateSnapshot: state });
  return {
    message: "Executable liquidity inspected.",
    availability: "available",
    requiredAmount: liq.requiredAmount,
    candidates: liq.candidates.map((c) => ({
      routeId: c.routeId,
      category: c.category,
      primaryStatus: c.primaryStatus,
      executableExpectedOut: c.executableExpectedOut,
      economicallyFeasible: c.feasibility.economically_feasible,
      blockers: c.blockers,
    })),
    limitations: liq.limitations,
  };
}

/** World Model 06.04 task: validates ENS provenance, signatures, freshness, conflicts, and EVSI overlap clusters. */
async function worldEvidenceValidation(db: Database, { run, objective }: RunContext): Promise<Row> {
  const ev = await evaluateContextualEvidence(db, run.initiatedBy, run.workspaceId, {
    objectiveId: objective.id,
    targetNetwork: objective.network,
    targetAssetId: objective.assetId,
    syncInvalidations: false,
  });
  return {
    message: "Contextual evidence validated.",
    availability: "available",
    validEvidenceCount: ev.validEvidenceIds.length,
    conflictingClaimsDetected: ev.conflictingClaimsDetected,
    overlapClustersCount: ev.overlapClusters.length,
    invalidatedDependencyCount: ev.invalidatedDependencyCount,
    remainingIntelligenceBudgetUsdc: ev.evsiInputs.remainingIntelligenceBudgetUsdc,
    limitations: ev.limitations,
  };
}

/** World Model 06.03 + 06.06 read-only task: assesses scenario risk, Wilson bounds, shared risk, and historical calibration status. */
async function worldRiskAndCalibration(db: Database, { run, objective }: RunContext): Promise<Row> {
  const state = await buildFinancialStateSnapshot(db, run.initiatedBy, run.workspaceId, { objectiveId: objective.id });
  const [liquidity, evidence, adaptive] = await Promise.all([
    inspectMarketLiquidity(db, run.initiatedBy, run.workspaceId, { objectiveId: objective.id, stateSnapshot: state }),
    evaluateContextualEvidence(db, run.initiatedBy, run.workspaceId, { objectiveId: objective.id, syncInvalidations: false }),
    getAdaptiveModelSnapshot(db, run.initiatedBy, run.workspaceId),
  ]);
  const evidenceValid = evidence.validEvidenceIds.length > 0 && !evidence.conflictingClaimsDetected;
  const risk = await evaluateFinancialRisk(db, run.initiatedBy, run.workspaceId, {
    objectiveId: objective.id,
    state,
    liquidity,
    calibrations: adaptive.activeCalibrations,
    evidenceValid,
  });
  return {
    message: "Financial uncertainty and historical calibration assessed.",
    availability: "available",
    insufficientHistoryFallbackActive: risk.insufficientHistoryFallbackActive,
    sharedDependenciesCount: risk.sharedDependencies.length,
    activeCalibrationsCount: adaptive.activeCalibrations.length,
    calibrationVersionMap: adaptive.calibrationVersionMap,
    limitations: Array.from(new Set([...risk.limitations, ...adaptive.limitations])),
  };
}

/** Phase 07.05-07.09: Evaluates decision regret and updates adaptive statistical calibration from verified outcomes. */
async function decisionRegretTask(db: Database, { run, objective }: RunContext): Promise<Row> {
  const { regretSummary } = await runAgentRegretAndAdaptiveStep(db, {
    userId: run.initiatedBy,
    workspaceId: run.workspaceId,
    objective,
  });
  return regretSummary;
}

async function runAdaptiveCalibration(db: Database, { run, objective }: RunContext): Promise<Row> {
  const { adaptiveSummary } = await runAgentRegretAndAdaptiveStep(db, {
    userId: run.initiatedBy,
    workspaceId: run.workspaceId,
    objective,
  });
  return adaptiveSummary;
}

/**
 * Read-only Hedera capability discovery for the shortfall: SaucerSwap liquidity and an exact-output quote from the
 * settlement wallet. It prepares nothing and selects nothing; authorization and submission stay with the user.
 */
async function localConversion(db: Database, { run, objective, results }: RunContext): Promise<Row> {
  const net = hederaNet(objective.network);
  const shortfall = String(results["dynamic-liquidity-horizon"]?.shortfall ?? "0");
  const wallet = await transaction(db, run.initiatedBy, (tx) => tx.query<{ id: string; address: string }>(
    "select id, address from wallets where workspace_id = $1 and network = $2 and role = 'settlement' and disabled_at is null limit 1",
    [run.workspaceId, objective.network])).then((r) => r.rows[0]);
  try {
    const pool = await liquidity(net, objective.assetId);
    if (!pool.available || !wallet) return { message: "No local conversion available.", availability: "unavailable", liquidity: pool.available, wallet: Boolean(wallet) };
    const account = await runTool(net, "get_hbar_balance_query_tool", { accountId: wallet.address });
    const { quote } = await quoteSwap(net, { tokenOut: objective.assetId, amountOut: shortfall, slippageBps: Math.min(objective.maxSlippageBps, 100),
      sender: wallet.address, recipient: objective.destinationAccountId });
    return {
      message: "Local conversion quoted.", availability: "available", protocol: quote.protocol, router: quote.router, walletId: wallet.id,
      inputAsset: "HBAR", maxAmountIn: quote.maxAmountIn, outputAsset: quote.outputAsset, amountOut: quote.expectedOut, priceImpactBps: quote.priceImpactBps,
      estimatedNetworkFee: quote.estimatedNetworkFee, simulation: quote.simulation.status, associationReady: quote.association.satisfied,
      observedHbar: account.hbarBalance ?? null, quotedAt: quote.quotedAt, expiresAt: quote.expiresAt, requiresAuthorization: true,
    };
  } catch (err) {
    return { message: "Local conversion unavailable.", availability: "unavailable", reason: err instanceof StoreError ? err.message : "Hedera query failed." };
  }
}

export const PIPELINE: TaskContract[] = [
  { key: "validate_objective", stage: "anticipate", dependsOn: [], maxAttempts: 1, run: validateObjective },
  { key: "load_treasury_context", stage: "anticipate", dependsOn: ["validate_objective"], maxAttempts: 3, starting: "Loading treasury context.", run: loadTreasuryContext },
  { key: "dynamic-liquidity-horizon", stage: "anticipate", dependsOn: ["load_treasury_context"], maxAttempts: 1, run: liquidityHorizon },
  { key: "hedera_local_conversion", stage: "investigate", dependsOn: ["dynamic-liquidity-horizon"], maxAttempts: 1, skip: noShortfall, starting: "Discovering local conversion.", run: localConversion },
  { key: "world_executable_liquidity", stage: "investigate", dependsOn: ["dynamic-liquidity-horizon"], maxAttempts: 1, skip: noShortfall, starting: "Inspecting executable market liquidity.", run: worldMarketLiquidity },
  { key: "world_evidence_intelligence", stage: "investigate", dependsOn: ["dynamic-liquidity-horizon"], maxAttempts: 1, skip: noShortfall, starting: "Validating contextual evidence.", run: worldEvidenceValidation },
  { key: "world_uncertainty_and_calibration", stage: "investigate", dependsOn: ["world_executable_liquidity", "world_evidence_intelligence"], maxAttempts: 1, skip: noShortfall, starting: "Estimating financial uncertainty and calibration.", run: worldRiskAndCalibration },
  {
    key: "contextual-evidence-intelligence",
    stage: "investigate",
    dependsOn: ["dynamic-liquidity-horizon"],
    maxAttempts: 1,
    skip: noShortfall,
    starting: "Evaluating contextual evidence gaps via EVSI.",
    run: (db, { run, objective }) =>
      runAgentEvidenceIntelligenceStep(db, { userId: run.initiatedBy, workspaceId: run.workspaceId, objective }),
  },
  {
    key: "intelligence-portfolio-optimizer",
    stage: "investigate",
    dependsOn: ["dynamic-liquidity-horizon"],
    maxAttempts: 1,
    skip: noShortfall,
    starting: "Optimizing information acquisition portfolio.",
    run: (db, { run, objective }) =>
      runAgentPortfolioOptimizerStep(db, { userId: run.initiatedBy, workspaceId: run.workspaceId, objective }),
  },
  {
    key: "capability-qualification-engine",
    stage: "construct",
    dependsOn: ["contextual-evidence-intelligence", "intelligence-portfolio-optimizer"],
    maxAttempts: 1,
    skip: noShortfall,
    starting: "Qualifying financial capabilities and searching Pareto strategies.",
    run: (db, { run, objective }) =>
      runAgentCapabilityAndPlannerStep(db, { userId: run.initiatedBy, workspaceId: run.workspaceId, objective }),
  },
  {
    key: "adversarial-financial-digital-twin",
    stage: "challenge",
    dependsOn: ["capability-qualification-engine"],
    maxAttempts: 1,
    skip: noShortfall,
    starting: "Simulating candidate strategies in adversarial digital twin.",
    run: (db, { run, objective }) =>
      runAgentDigitalTwinStep(db, { userId: run.initiatedBy, workspaceId: run.workspaceId, objective }),
  },
  {
    key: "financial-debate-and-proof-engine",
    stage: "challenge",
    dependsOn: ["adversarial-financial-digital-twin"],
    maxAttempts: 1,
    skip: noShortfall,
    starting: "Running financial challenger debate and independent proof.",
    run: (db, { run, objective }) =>
      runAgentDebateProofAndDecisionStep(db, {
        userId: run.initiatedBy,
        workspaceId: run.workspaceId,
        objective,
        runId: run.id,
      }),
  },
  // Execute has no task: orchestration never executes; authorized execution is a separate, later phase.
  {
    key: "objective-level-recovery-engine",
    stage: "recover",
    dependsOn: ["financial-debate-and-proof-engine"],
    maxAttempts: 1,
    skip: noRecovery,
    starting: "Reconstructing settlement state and planning objective recovery.",
    run: (db, { run, objective }) =>
      runAgentRecoveryStep(db, { userId: run.initiatedBy, workspaceId: run.workspaceId, objective }),
  },
  {
    key: "decision-regret-engine",
    stage: "evaluate",
    dependsOn: ["objective-level-recovery-engine"],
    maxAttempts: 1,
    skip: noOutcome,
    starting: "Evaluating counterfactual decision regret.",
    run: decisionRegretTask,
  },
  { key: "adaptive-financial-world-model", stage: "improve", dependsOn: ["decision-regret-engine"], maxAttempts: 1, skip: noOutcome, starting: "Calibrating adaptive financial world model.", run: runAdaptiveCalibration },
];
const CONTRACTS = new Map(PIPELINE.map((t) => [t.key, t]));

// Persistence helpers ------------------------------------------------------------------------------------------

/** Appends a run event; the run row lock makes run_seq contiguous and commit-ordered. */
async function emit(tx: Tx, run: AgentRunRecord, stage: Stage, eventType: string, detail: Row) {
  const { rows } = await tx.query<{ seq: number }>(
    "update agent_runs set event_count = event_count + 1, updated_at = now() where id = $1 returning event_count as seq", [run.id]);
  await tx.query(
    `insert into agent_events (workspace_id, objective_id, run_id, run_seq, stage, event_type, detail)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [run.workspaceId, run.objectiveId, run.id, rows[0].seq, stage, eventType, JSON.stringify(detail)]);
}

async function setRun(tx: Tx, ctx: RunContext, status: AgentRunStatus, fields: { result?: Row; failure?: AgentFailure | null }) {
  await tx.query("update agent_runs set status = $2, result = coalesce($3, result), failure = $4, updated_at = now() where id = $1",
    [ctx.run.id, status, fields.result ? JSON.stringify(fields.result) : null, fields.failure ? JSON.stringify(fields.failure) : null]);
  ctx.run.status = status;
}

const fenceOut = (tx: Tx, runId: string) => tx.query(
  `update agent_tasks set status = 'cancelled', fence = fence + 1, lease_expires_at = null, updated_at = now()
   where run_id = $1 and status in ('pending', 'running', 'blocked')`, [runId]);

async function loadContext(tx: Tx, userId: string, workspaceId: string, runId: string): Promise<RunContext> {
  await requireRole(tx, userId, workspaceId, WRITERS);
  const runRow = (await tx.query<Row>("select * from agent_runs where workspace_id = $1 and id = $2 for update", [workspaceId, runId])).rows[0];
  if (!runRow) throw new StoreError("not_found", "Run not found in this workspace.");
  const run = toRecord<AgentRunRecord>(runRow);
  const objective = await tx.query<Row>("select * from objectives where workspace_id = $1 and id = $2", [workspaceId, run.objectiveId]);
  const policy = await tx.query<Row>("select * from financial_policies where workspace_id = $1 order by version desc limit 1", [workspaceId]);
  const results = await tx.query<Row>("select key, result from agent_tasks where run_id = $1 and status = 'completed'", [runId]);
  const settled = await tx.query<{ n: number }>(
    "select count(*)::int as n from executions where objective_id = $1 and status in ('settled', 'failed')", [run.objectiveId]);
  return {
    run,
    objective: toRecord<ObjectiveRecord>(objective.rows[0]),
    policy: toRecord<FinancialPolicyRecord>(policy.rows[0]),
    results: Object.fromEntries(results.rows.map((r) => [r.key as string, r.result as Row])),
    settledExecutions: settled.rows[0].n,
  };
}

type Problem = { block: boolean; code: string; message: string };

/** Policy and objective revalidation, run before and after every task. */
function checkRun({ run, objective, policy }: RunContext): Problem | null {
  const stop = (code: string, message: string, block = false) => ({ block, code, message });
  if (!LIVE_OBJECTIVES.includes(objective.status)) return stop("objective_inactive", "Objective is no longer active.");
  if (objectiveRevision(objective) !== run.objectiveRevision) return stop("objective_changed", "Objective changed; start a new run.");
  if (Date.parse(run.deadline) <= Date.now()) return stop("deadline_passed", "Objective deadline passed.");
  // Pausing publishes a new policy version, so the pause is checked first: paused runs hold, they do not fail.
  if (policy.permissions.executionPaused) return stop("execution_paused", "Paused by emergency controls.", true);
  if (policy.version !== run.policyVersion) return stop("policy_changed", "Policy changed; start a new run.");
  return null;
}

async function stopRun(tx: Tx, ctx: RunContext, p: Problem, claim?: Claim) {
  if (p.block) {
    await setRun(tx, ctx, "blocked", { result: { settlement: "not_performed", blockedBy: p.code } });
    if (claim) {
      await tx.query(`update agent_tasks set status = 'pending', attempts = attempts - 1, lease_expires_at = null, updated_at = now()
        where id = $1 and fence = $2 and status = 'running'`, [claim.task_id, claim.fence]);
    }
    await emit(tx, ctx.run, ctx.run.stage, "run_blocked", { status: "blocked", code: p.code, message: p.message });
  } else {
    await setRun(tx, ctx, "failed", { failure: { code: p.code, message: p.message, retryable: false } });
    await fenceOut(tx, ctx.run.id);
    await emit(tx, ctx.run, ctx.run.stage, "run_failed", { status: "failed", code: p.code, message: p.message });
  }
}

/** Derives run status from task states; emits only on change. */
async function recompute(tx: Tx, ctx: RunContext) {
  const tasks = (await tx.query<Row>("select key, status, depends_on, not_before, error, result from agent_tasks where run_id = $1", [ctx.run.id])).rows;
  const done = new Set(tasks.filter((t) => t.status === "completed" || t.status === "skipped").map((t) => t.key));
  const failed = tasks.find((t) => t.status === "failed");
  const blocked = tasks.filter((t) => t.status === "blocked");
  const ready = tasks.filter((t) => t.status === "running" || (t.status === "pending" && (t.depends_on as string[]).every((d) => done.has(d))));
  const status: AgentRunStatus = failed ? "failed" : done.size === tasks.length ? "completed" : ready.length
    ? ready.some((t) => t.status === "running" || (t.not_before as Date) <= new Date()) ? "running" : "waiting"
    : "blocked";
  if (status === ctx.run.status) return;
  const failure = failed ? (failed.error as AgentFailure) : null;
  await setRun(tx, ctx, status, { failure, result: { settlement: "not_performed", waitingFor: blocked.map((t) => t.key) } });
  const messages: Partial<Record<AgentRunStatus, unknown>> = { completed: "Run completed. No funds moved.", waiting: "Retrying shortly.",
    failed: failure?.message, blocked: (blocked[0]?.result as Row | undefined)?.message ?? WAITING };
  const message = messages[status];
  if (message) await emit(tx, ctx.run, ctx.run.stage, `run_${status}`, { status, message, ...(failure && { code: failure.code }) });
}

// Task execution -----------------------------------------------------------------------------------------------

interface Claim {
  task_id: string;
  run_id: string;
  workspace_id: string;
  initiated_by: string;
  task_key: string;
  fence: string;
  attempts: number;
  max_attempts: number;
  recovered: boolean;
}

type Outcome = { status: Exclude<AgentTaskStatus, "running" | "cancelled">; result?: Row; error?: AgentFailure; notBefore?: Date };

const claim = async (tx: Tx, runId: string | null) =>
  (await tx.query<Claim>("select * from axiom_private.claim_agent_task($1, $2)", [runId, LEASE_SECONDS])).rows[0] ?? null;

/** Loads and revalidates as the initiator under the run lock; null means the task must not proceed. */
async function guard(tx: Tx, c: Claim): Promise<RunContext | null> {
  const ctx = await loadContext(tx, c.initiated_by, c.workspace_id, c.run_id);
  if (!["queued", "running", "waiting"].includes(ctx.run.status)) return null;
  const problem = checkRun(ctx);
  if (problem) await stopRun(tx, ctx, problem, c);
  return problem ? null : ctx;
}

/** Records a task outcome only while this worker still holds the task's current fence. */
async function settle(tx: Tx, ctx: RunContext, c: Claim, o: Outcome) {
  const { rowCount } = await tx.query(
    `update agent_tasks set status = $3, result = $4, error = $5, not_before = coalesce($6, not_before), lease_expires_at = null,
       updated_at = now() where id = $1 and fence = $2 and status = 'running'`,
    [c.task_id, c.fence, o.status, o.result ? JSON.stringify(o.result) : null, o.error ? JSON.stringify(o.error) : null, o.notBefore ?? null]);
  if (!rowCount) return;
  const type = { completed: "task_completed", skipped: "task_skipped", blocked: "task_blocked", failed: "task_failed", pending: "task_retry_scheduled" }[o.status];
  await emit(tx, ctx.run, CONTRACTS.get(c.task_key)!.stage, type, {
    task: c.task_key, status: o.status, attempt: c.attempts, message: o.result?.message ?? o.error?.message,
    ...(o.notBefore && { notBefore: o.notBefore.toISOString() }),
  });
  await recompute(tx, ctx);
}

function failureOutcome(err: unknown, c: Claim): Outcome {
  const known = err instanceof TaskError || err instanceof StoreError;
  const transient = err instanceof TaskError ? err.transient : !known || ["unavailable", "rate_limited"].includes((err as StoreError).code);
  // Unexpected errors can embed provider URLs or keys, so only known messages are persisted.
  const message = known ? (err as Error).message : "Service unavailable.";
  if (transient && c.attempts < c.max_attempts) {
    return { status: "pending", error: { code: "transient", message, retryable: true }, notBefore: new Date(Date.now() + BACKOFF_MS * 2 ** (c.attempts - 1)) };
  }
  return { status: "failed", error: { code: transient ? "unavailable" : "invalid", message, retryable: transient } };
}

async function begin(tx: Tx, c: Claim, task: TaskContract): Promise<RunContext | null> {
  const ctx = await guard(tx, c);
  if (!ctx) return null;
  const skip = task.skip?.(ctx);
  if (skip) return settle(tx, ctx, c, { status: "skipped", result: { message: skip } }).then(() => null);
  if (task.stage !== ctx.run.stage && canTransition(ctx.run.stage, task.stage)) {
    const from = ctx.run.stage;
    await tx.query("update agent_runs set stage = $2 where id = $1", [ctx.run.id, task.stage]);
    ctx.run.stage = task.stage;
    const skipped = STAGES.slice(STAGES.indexOf(from) + 1, STAGES.indexOf(task.stage));
    await emit(tx, ctx.run, task.stage, "stage_entered", { from, to: task.stage, revisit: STAGES.indexOf(task.stage) < STAGES.indexOf(from), skipped });
  }
  if (!task.run) {
    return settle(tx, ctx, c, { status: "blocked", result: { availability: "unavailable", message: task.unavailable ?? WAITING } }).then(() => null);
  }
  if (ctx.run.status !== "running") await setRun(tx, ctx, "running", {});
  await emit(tx, ctx.run, task.stage, "task_started", {
    task: c.task_key, attempt: c.attempts, recovered: c.recovered, message: c.recovered ? "Agent task resumed." : task.starting,
  });
  return ctx;
}

export type AgentProgressPhase =
  | "queued"
  | "analyzing"
  | "reviewing"
  | "ready_for_approval"
  | "executing"
  | "completed"
  | "failed"
  | "cancelled";

export interface AgentRunProgress {
  phase: AgentProgressPhase;
  label: string;
  completedTasks: number;
  totalTasks: number;
  percent: number;
  currentTaskKey: string | null;
  currentTaskLabel: string | null;
  stalled: boolean;
  staleLeaseCount: number;
  retryable: boolean;
}

const PROGRESS_PHASE_LABELS: Record<AgentProgressPhase, string> = {
  queued: "Queued",
  analyzing: "Analyzing",
  reviewing: "Reviewing",
  ready_for_approval: "Ready for approval",
  executing: "Executing",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
};

/** Derives user-facing progress and stall diagnostics from persisted run and task rows. */
export function deriveAgentRunProgress(
  run: AgentRunRecord,
  tasks: Array<AgentTaskRecord & { leaseExpiresAt?: string | null }>,
  nowMs = Date.now()
): AgentRunProgress {
  const totalTasks = tasks.length;
  const completedTasks = tasks.filter((t) => t.status === "completed" || t.status === "skipped").length;
  const runningTask = tasks.find((t) => t.status === "running") ?? null;
  const staleLeaseCount = tasks.filter(
    (t) => t.status === "running" && Boolean(t.leaseExpiresAt) && Date.parse(String(t.leaseExpiresAt)) <= nowMs
  ).length;
  const updatedMs = Date.parse(run.updatedAt);
  const stalled =
    (run.status === "running" || run.status === "waiting") &&
    (staleLeaseCount > 0 ||
      (!runningTask && run.status === "running" && Number.isFinite(updatedMs) && nowMs - updatedMs > LEASE_SECONDS * 1000));

  const deadlinePassed =
    !STOPPED.includes(run.status) && Number.isFinite(Date.parse(run.deadline)) && Date.parse(run.deadline) <= nowMs;

  let phase: AgentProgressPhase;
  if (run.status === "cancelled") {
    phase = "cancelled";
  } else if (run.status === "failed" || deadlinePassed) {
    phase = "failed";
  } else if (run.status === "completed") {
    const debate = tasks.find((t) => t.key === "financial-debate-and-proof-engine");
    phase = debate?.result?.executionEligible === true ? "ready_for_approval" : "completed";
  } else if (run.status === "blocked") {
    phase = "reviewing";
  } else if (run.status === "queued") {
    phase = "queued";
  } else if (run.stage === "construct" || run.stage === "challenge") {
    phase = "reviewing";
  } else if (run.stage === "execute" || run.stage === "recover") {
    phase = "executing";
  } else {
    phase = "analyzing";
  }

  const currentTask =
    runningTask ??
    tasks.find((t) => t.status === "blocked") ??
    tasks.find((t) => t.status === "pending") ??
    null;

  const retryable =
    run.status === "blocked" ||
    (run.status === "failed" && Boolean(run.failure?.retryable)) ||
    stalled;

  return {
    phase,
    label: PROGRESS_PHASE_LABELS[phase],
    completedTasks,
    totalTasks,
    percent: totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0,
    currentTaskKey: currentTask?.key ?? null,
    currentTaskLabel:
      typeof currentTask?.result?.message === "string"
        ? currentTask.result.message
        : currentTask?.key ?? null,
    stalled,
    staleLeaseCount,
    retryable,
  };
}

async function runClaim(db: Database, c: Claim) {
  const task = CONTRACTS.get(c.task_key);
  if (!task) throw new Error("Unknown task.");
  try {
    const ctx = await transaction(db, c.initiated_by, (tx) => begin(tx, c, task));
    if (!ctx || !task.run) return;
    // No transaction is open while a module (or network observation) runs.
    const outcome: Outcome = await task.run(db, ctx).then(
      (result) => ({ status: "completed" as const, result }),
      (err) =>
        err instanceof IntelligenceStepBlocked
          ? { status: "blocked" as const, result: err.result }
          : failureOutcome(err, c)
    );
    await transaction(db, c.initiated_by, async (tx) => {
      const fresh = await guard(tx, c);
      if (fresh) await settle(tx, fresh, c, outcome);
    });
  } catch (err) {
    if (err instanceof StoreError && err.code === "forbidden") {
      await transaction(db, null, (tx) =>
        tx.query("select axiom_private.abort_agent_run($1, 'access_revoked', 'Initiator lost workspace access.')", [c.run_id]));
      return;
    }
    // Settle immediately on unexpected driver/runtime failure instead of leaving the task leased until expiry.
    await transaction(db, c.initiated_by, async (tx) => {
      const fresh = await guard(tx, c);
      if (fresh) await settle(tx, fresh, c, failureOutcome(err, c));
    }).catch(() => undefined);
    throw err;
  }
}

/** Claims and runs tasks until none are ready or the invocation budget is spent. Leases recover anything left mid-task. */
async function drain(db: Database, next: () => Promise<Claim | null>, maxDurationMs = INVOCATION_BUDGET_MS) {
  const budgetMs = Number.isFinite(maxDurationMs) && maxDurationMs > 0
    ? Math.min(maxDurationMs, MAX_INVOCATION_BUDGET_MS)
    : INVOCATION_BUDGET_MS;
  const until = Date.now() + budgetMs;
  let processed = 0;
  while (Date.now() < until) {
    const c = await next();
    if (!c) break;
    await runClaim(db, c).catch((err) => console.error(`[agent] task ${c.task_key} interrupted: ${err instanceof Error ? err.name : "unknown"}`));
    processed++;
  }
  return processed;
}

// Public API ---------------------------------------------------------------------------------------------------

const STOPPED: AgentRunStatus[] = ["completed", "failed", "cancelled"];

/** Idempotent: an existing active run for the same objective revision is returned instead of a duplicate. */
export function createAgentRun(db: Database, userId: string, workspaceId: string, objectiveId: string) {
  const id = requireUuid(objectiveId, "objective");
  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, WRITERS);
    const objectiveRow = (await tx.query<Row>("select * from objectives where workspace_id = $1 and id = $2 for update", [workspaceId, id])).rows[0];
    if (!objectiveRow) throw new StoreError("not_found", "Objective not found in this workspace.");
    const objective = toRecord<ObjectiveRecord>(objectiveRow);
    const policy = toRecord<FinancialPolicyRecord>((await tx.query<Row>(
      "select * from financial_policies where workspace_id = $1 order by version desc limit 1", [workspaceId])).rows[0]);
    if (!LIVE_OBJECTIVES.includes(objective.status)) throw new StoreError("conflict", "Objective is not active.");
    if (Date.parse(objective.deadline) <= Date.now()) throw new StoreError("conflict", "Objective deadline passed.");
    if (policy.permissions.executionPaused) throw new StoreError("conflict", "Paused by emergency controls.");
    const revision = objectiveRevision(objective);

    // Runs planned against superseded terms or past deadlines are invalidated, not left waiting.
    const stale = await tx.query<Row>(`select * from agent_runs where objective_id = $1 and status = any($2)
      and (objective_revision <> $3 or policy_version <> $4 or deadline <= now()) for update`, [id, ACTIVE, revision, policy.version]);
    for (const row of stale.rows) {
      const ctx = { run: toRecord<AgentRunRecord>(row), objective, policy, results: {}, settledExecutions: 0 };
      await stopRun(tx, ctx, checkRun(ctx) ?? { block: false, code: "superseded", message: "Superseded by a newer run." });
    }

    const inserted = (await tx.query<Row>(
      `insert into agent_runs (workspace_id, objective_id, initiated_by, policy_version, objective_revision, deadline)
       values ($1, $2, $3, $4, $5, $6)
       on conflict (objective_id, objective_revision) where status in ('queued', 'running', 'waiting', 'blocked') do nothing returning *`,
      [workspaceId, id, userId, policy.version, revision, objective.deadline])).rows[0];
    if (!inserted) {
      const existing = await tx.query<Row>("select * from agent_runs where objective_id = $1 and objective_revision = $2 and status = any($3)",
        [id, revision, ACTIVE]);
      return { run: toRecord<AgentRunRecord>(existing.rows[0]), created: false };
    }
    const run = toRecord<AgentRunRecord>(inserted);
    await tx.query(
      `insert into agent_tasks (workspace_id, run_id, key, stage, position, depends_on, max_attempts)
       select $1, $2, t.key, t.stage, t.position, t.depends_on, t.max_attempts
       from jsonb_to_recordset($3) as t(key text, stage text, position int, depends_on text[], max_attempts int)`,
      [workspaceId, run.id, JSON.stringify(PIPELINE.map((t, position) => ({ key: t.key, stage: t.stage, position, depends_on: t.dependsOn, max_attempts: t.maxAttempts ?? 1 })))]);
    await emit(tx, run, "anticipate", "run_created", { status: "queued", message: "Run queued.", policyVersion: policy.version });
    return { run, created: true };
  });
}

export async function listObjectiveRuns(db: Database, userId: string, workspaceId: string, objectiveId: string, page = { limit: 20, offset: 0 }) {
  const id = requireUuid(objectiveId, "objective");
  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, ALL_MEMBERS);
    const { rows } = await tx.query<Row>(
      "select * from agent_runs where workspace_id = $1 and objective_id = $2 order by created_at desc limit $3 offset $4",
      [workspaceId, id, page.limit, page.offset]);
    return rows.map((r) => toRecord<AgentRunRecord>(r));
  });
}

export async function getAgentRun(db: Database, userId: string, workspaceId: string, runId: string) {
  const id = requireUuid(runId, "run");
  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, ALL_MEMBERS);
    const runRow = (await tx.query<Row>("select * from agent_runs where workspace_id = $1 and id = $2", [workspaceId, id])).rows[0];
    if (!runRow) throw new StoreError("not_found", "Run not found in this workspace.");
    const taskRows = (await tx.query<Row>(
      `select id, run_id, key, stage, position, depends_on, status, attempts, max_attempts, not_before, lease_expires_at, result, error, updated_at
       from agent_tasks where run_id = $1 order by position`, [id])).rows;
    const run = toRecord<AgentRunRecord>(runRow);
    const tasks = taskRows.map((t) => toRecord<AgentTaskRecord & { leaseExpiresAt?: string | null }>(t));
    const progress = deriveAgentRunProgress(run, tasks);
    return { run, tasks, progress };
  });
}

/** Ordered replay from a cursor; latestSeq lets clients detect missed events. */
export async function listRunEvents(db: Database, userId: string, workspaceId: string, runId: string, after = 0, limit = 100) {
  const id = requireUuid(runId, "run");
  return transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, ALL_MEMBERS);
    const run = (await tx.query<{ event_count: number }>("select event_count from agent_runs where workspace_id = $1 and id = $2", [workspaceId, id])).rows[0];
    if (!run) throw new StoreError("not_found", "Run not found in this workspace.");
    const { rows } = await tx.query<Row>("select * from agent_events where run_id = $1 and run_seq > $2 order by run_seq limit $3", [id, after, limit]);
    return { events: rows.map((r) => toRecord<AgentEventRecord>(r)), latestSeq: run.event_count };
  });
}

export function cancelAgentRun(db: Database, userId: string, workspaceId: string, runId: string) {
  const id = requireUuid(runId, "run");
  return transaction(db, userId, async (tx) => {
    const ctx = await loadContext(tx, userId, workspaceId, id);
    if (ctx.run.status === "cancelled") return ctx.run;
    if (STOPPED.includes(ctx.run.status)) throw new StoreError("conflict", "Run already finished.");
    await tx.query("update agent_runs set status = 'cancelled', cancelled_at = now(), updated_at = now() where id = $1", [id]);
    ctx.run.status = "cancelled";
    await fenceOut(tx, id);
    await emit(tx, ctx.run, ctx.run.stage, "run_cancelled", { status: "cancelled", message: "Run cancelled." });
    return ctx.run;
  });
}

/** Retries blocked runs, transient failures, or stalled/interrupted runs from anticipate with fresh treasury context. */
export function retryAgentRun(db: Database, userId: string, workspaceId: string, runId: string) {
  const id = requireUuid(runId, "run");
  return transaction(db, userId, async (tx) => {
    const ctx = await loadContext(tx, userId, workspaceId, id);
    const taskRows = (await tx.query<Row>(
      "select id, run_id, key, stage, position, depends_on, status, attempts, max_attempts, not_before, lease_expires_at, result, error, updated_at from agent_tasks where run_id = $1",
      [id]
    )).rows.map((t) => toRecord<AgentTaskRecord & { leaseExpiresAt?: string | null }>(t));

    // Idempotent retry click when already freshly queued.
    if (ctx.run.status === "queued" && taskRows.every((t) => t.attempts === 0)) {
      return ctx.run;
    }

    const progress = deriveAgentRunProgress(ctx.run, taskRows);
    const canRetry =
      ctx.run.status === "blocked" ||
      (ctx.run.status === "failed" && ctx.run.failure?.retryable) ||
      progress.stalled;

    if (!canRetry) {
      throw new StoreError("conflict", "This run cannot be retried; start a new run.");
    }
    const problem = checkRun(ctx);
    if (problem) throw new StoreError("conflict", problem.message);
    await tx.query(`update agent_tasks set status = 'pending', attempts = 0, not_before = now(), result = null, error = null,
      lease_expires_at = null, fence = fence + 1, updated_at = now() where run_id = $1`, [id]);
    await setRun(tx, ctx, "queued", { result: {}, failure: null });
    await emit(tx, ctx.run, ctx.run.stage, "run_retried", { status: "queued", message: "Retrying with fresh treasury context." });
    return ctx.run;
  });
}

/** One bounded processing invocation for a run the caller can see. Tasks still execute with the initiator's authority. */
export async function processRun(
  db: Database,
  userId: string,
  workspaceId: string,
  runId: string,
  opts?: { maxDurationMs?: number }
) {
  const id = requireUuid(runId, "run");
  await getAgentRun(db, userId, workspaceId, id);
  await transaction(db, null, async (tx) => {
    await tx.query("select set_config('axiom.scheduler_auth', 'sweep', true)");
    await tx.query("select axiom_private.expire_agent_runs($1)", [id]);
  });
  const processed = await drain(
    db,
    () => transaction(db, userId, (tx) => claim(tx, id)),
    opts?.maxDurationMs
  );
  return { processed, ...(await getAgentRun(db, userId, workspaceId, id)) };
}

/** Internal sweep (cron): expires overdue runs, recovers expired leases and advances due tasks across workspaces. */
export async function processDueTasks(db: Database) {
  const expired = (
    await transaction(db, null, async (tx) => {
      await tx.query("select set_config('axiom.scheduler_auth', 'sweep', true)");
      return tx.query<{ n: number }>("select axiom_private.expire_agent_runs(null) as n");
    })
  ).rows[0].n;
  const processed = await drain(db, () => transaction(db, null, (tx) => claim(tx, null)));
  return { expired, processed };
}
