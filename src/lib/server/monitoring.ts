import "server-only";
import { processDueTasks } from "@/lib/server/agent";
import { sweepProductionExecutionPlans } from "@/lib/server/execution-engine";
import { readServerConfig } from "@/lib/server/config";
import { ALL_MEMBERS, StoreError, WRITERS, requireRole, toRecord, transaction, type Database, type Tx } from "@/lib/server/db";
import { canonicalJson } from "@/lib/server/store";
import { refreshWorkspaceBalances } from "@/lib/server/treasury";
import type {
  ConditionKind,
  FinancialPolicyRecord,
  MonitoringConditionRecord,
  SchedulerStatus,
  TreasurySummary,
  WorkspaceMonitoringRecord,
} from "@/types/finance";

// Deterministic threshold monitoring over genuine observations. It detects conditions; it never forecasts or reasons.

type Row = Record<string, unknown>;
type Found = { kind: ConditionKind; subject: string; objectiveId?: string; detail: Row };

const INTERVALS = [5, 15, 30, 60];
const LIVE_OBJECTIVES = ["created", "investigating", "planning", "verifying", "awaiting_authorization", "executing", "recovering"];
const DUE_SOON_MS = 24 * 3_600_000;
const SWEEP_LEASE_SECONDS = 60;
const SWEEP_BUDGET_MS = 15_000;
const MONITOR_BATCH = 3;
const OPERATIONAL_WINDOW_MS = 5 * 60_000;
const BALANCE_KINDS: ConditionKind[] = ["liquidity_shortfall", "obligation_shortfall"];

const LABELS: Record<ConditionKind, string> = {
  liquidity_shortfall: "Liquidity shortfall",
  obligation_shortfall: "Obligation shortfall",
  obligation_due: "Obligation due within 24 hours",
  objective_expired: "Objective deadline passed",
  observation_stale: "Balance observation stale",
  network_unavailable: "Network unavailable",
  evidence_expired: "Evidence expired",
  provider_revoked: "Evidence provider revoked",
  tasks_interrupted: "Agent task interrupted",
  execution_paused: "Emergency pause active",
};
const detected = (kind: ConditionKind) => (BALANCE_KINDS.includes(kind) ? `${LABELS[kind]} detected.` : `${LABELS[kind]}.`);

async function detect(tx: Tx, workspaceId: string, summary: TreasurySummary, policy: FinancialPolicyRecord, unavailable: string[]) {
  const m = summary.metrics;
  const now = Date.now();
  const unit = { assetId: summary.calculationInputs.settlementAssetId, decimals: summary.calculationInputs.settlementDecimals };
  // A failed or stale observation never resolves or invents a balance condition; it is reported as stale instead.
  const balanceKnown = m.observedSettlementBalance !== null && !m.settlementBalanceStale;
  const evaluated = new Set((Object.keys(LABELS) as ConditionKind[]).filter((k) => balanceKnown || !BALANCE_KINDS.includes(k)));
  const live = summary.objectives.filter((o) => LIVE_OBJECTIVES.includes(o.status));
  const found: Found[] = [];
  const positive = (v: string | null | undefined): v is string => Boolean(v) && BigInt(v as string) > BigInt(0);

  if (balanceKnown) {
    for (const o of live) {
      const amount = m.objectiveShortfalls[o.id];
      if (positive(amount)) found.push({ kind: "liquidity_shortfall", subject: o.id, objectiveId: o.id, detail: { amount, ...unit } });
    }
    if (positive(m.projectedShortfall)) found.push({ kind: "obligation_shortfall", subject: "obligations", detail: { amount: m.projectedShortfall, ...unit } });
  } else {
    found.push({ kind: "observation_stale", subject: "settlement", detail: { observationStatus: summary.calculationInputs.observationStatus } });
  }
  for (const network of unavailable) found.push({ kind: "network_unavailable", subject: network, detail: { network } });
  for (const ob of summary.obligations) {
    if (ob.status === "active" && Date.parse(ob.deadline) - now < DUE_SOON_MS) {
      found.push({ kind: "obligation_due", subject: ob.id, detail: { deadline: ob.deadline, amount: ob.amount, assetId: ob.assetId, network: ob.network,
        overdue: Date.parse(ob.deadline) <= now } });
    }
  }
  for (const o of live) {
    if (Date.parse(o.deadline) <= now) found.push({ kind: "objective_expired", subject: o.id, objectiveId: o.id, detail: { deadline: o.deadline } });
  }
  const evidence = await tx.query<Row>("select id, objective_id from evidence_records where workspace_id = $1 and expires_at <= now() and invalidated_at is null limit 50", [workspaceId]);
  for (const e of evidence.rows) found.push({ kind: "evidence_expired", subject: String(e.id), detail: { evidenceId: e.id } });
  const revoked = await tx.query<Row>("select id, ens_name from evidence_providers where workspace_id = $1 and revoked_at is not null limit 50", [workspaceId]);
  for (const p of revoked.rows) found.push({ kind: "provider_revoked", subject: String(p.id), detail: { providerId: p.id, ensName: p.ens_name } });
  const stalled = await tx.query<{ n: number }>(`select count(*)::int as n from agent_tasks t join agent_runs r on r.id = t.run_id
    where t.workspace_id = $1 and t.status = 'running' and t.lease_expires_at < now() and r.status in ('queued', 'running', 'waiting')`, [workspaceId]);
  if (stalled.rows[0].n) found.push({ kind: "tasks_interrupted", subject: "agent_tasks", detail: { count: stalled.rows[0].n } });
  if (policy.permissions.executionPaused) found.push({ kind: "execution_paused", subject: "policy", detail: { policyVersion: policy.version } });
  return { found, evaluated };
}

const event = (tx: Tx, c: { workspaceId: string; objectiveId?: string | null; id: string; kind: ConditionKind; subject: string }, type: string, message: string) =>
  tx.query("insert into agent_events (workspace_id, objective_id, stage, event_type, detail) values ($1, $2, 'anticipate', $3, $4)",
    [c.workspaceId, c.objectiveId ?? null, type, JSON.stringify({ conditionId: c.id, kind: c.kind, subject: c.subject, message })]);

/** Events only on first detection, material change and resolution; unchanged conditions just advance last_observed_at. */
async function reconcile(tx: Tx, workspaceId: string, found: Found[], evaluated: Set<ConditionKind>, basis: Row) {
  const open = new Map((await tx.query<Row>("select * from monitoring_conditions where workspace_id = $1 and resolved_at is null for update", [workspaceId]))
    .rows.map((r) => toRecord<MonitoringConditionRecord>(r)).map((c) => [`${c.kind}:${c.subject}`, c]));
  for (const f of found) {
    const detail = { ...f.detail, message: detected(f.kind) };
    const prev = open.get(`${f.kind}:${f.subject}`);
    open.delete(`${f.kind}:${f.subject}`);
    if (!prev) {
      const { rows } = await tx.query<{ id: string }>(`insert into monitoring_conditions (workspace_id, objective_id, kind, subject, detail, basis)
        values ($1, $2, $3, $4, $5, $6) returning id`, [workspaceId, f.objectiveId ?? null, f.kind, f.subject, JSON.stringify(detail), JSON.stringify(basis)]);
      await event(tx, { workspaceId, ...f, id: rows[0].id }, "condition_detected", detail.message);
    } else {
      const changed = canonicalJson(prev.detail) !== canonicalJson(detail);
      await tx.query(`update monitoring_conditions set last_observed_at = now(), basis = $2, detail = $3 where id = $1`,
        [prev.id, JSON.stringify(basis), JSON.stringify(detail)]);
      if (changed) await event(tx, prev, "condition_changed", `${LABELS[f.kind]} changed.`);
    }
  }
  for (const c of open.values()) {
    if (!evaluated.has(c.kind)) continue;
    await tx.query("update monitoring_conditions set resolved_at = now(), basis = $2 where id = $1", [c.id, JSON.stringify(basis)]);
    // Clearing means the threshold is no longer met in current observations, not that any transaction settled.
    await event(tx, c, "condition_resolved", `${LABELS[c.kind]} cleared.`);
  }
}

const schedulerTx = <T>(db: Database, fn: (tx: Tx) => Promise<T>): Promise<T> =>
  transaction(db, null, async (tx) => {
    await tx.query("select set_config('axiom.scheduler_auth', 'sweep', true)");
    return fn(tx);
  });

/** One monitoring pass with the enabling member's current authority. Returns false when the check failed. */
async function checkWorkspace(db: Database, workspaceId: string, userId: string) {
  try {
    const policy = await transaction(db, userId, async (tx) => {
      await requireRole(tx, userId, workspaceId, WRITERS);
      return toRecord<FinancialPolicyRecord>((await tx.query<Row>(
        "select * from financial_policies where workspace_id = $1 order by version desc limit 1", [workspaceId])).rows[0]);
    });
    if (!policy.allowedOperations.includes("balance-read")) throw new StoreError("invalid", "Policy does not permit treasury observation.");
    const { summary, unavailableNetworks } = await refreshWorkspaceBalances(db, userId, workspaceId, { networks: policy.allowedNetworks });
    await transaction(db, userId, async (tx) => {
      await requireRole(tx, userId, workspaceId, WRITERS);
      const { found, evaluated } = await detect(tx, workspaceId, summary, policy, unavailableNetworks);
      const basis = { evaluatedAt: summary.calculationInputs.evaluatedAt, observationStatus: summary.calculationInputs.observationStatus,
        policyVersion: policy.version };
      await reconcile(tx, workspaceId, found, evaluated, basis);
      await tx.query(`update workspace_monitoring set last_checked_at = now(), last_succeeded_at = now(), last_error = null, updated_at = now()
        where workspace_id = $1`, [workspaceId]);
    });
    return true;
  } catch (err) {
    if (err instanceof StoreError && err.code === "forbidden") {
      await schedulerTx(db, (tx) => tx.query("select axiom_private.suspend_monitoring($1, $2)",
        [workspaceId, "Monitoring stopped: the enabling member lost write access."]));
      return false;
    }
    const message = err instanceof StoreError ? err.message : "Monitoring check failed.";
    await transaction(db, userId, (tx) => tx.query(
      "update workspace_monitoring set last_checked_at = now(), last_error = $2, updated_at = now() where workspace_id = $1", [workspaceId, message]))
      .catch(() => undefined);
    return false;
  }
}

/**
 * Bounded background sweep: advances due agent tasks, then checks due monitored workspaces. A lease row prevents
 * overlapping sweeps; only a sweep carrying the current Cron dispatch ID counts as a successful scheduled invocation.
 */
export async function runSweep(db: Database, dispatchId: string | null) {
  const started = Date.now();
  const lease = await schedulerTx(db, (tx) => tx.query<{ dispatch_id: string | null }>(
    `update scheduler_state set lease_until = now() + make_interval(secs => $1), last_started_at = now()
     where name = 'sweep' and (lease_until is null or lease_until < now()) returning dispatch_id`, [SWEEP_LEASE_SECONDS]));
  if (!lease.rows[0]) return { skipped: true as const };
  const scheduled = Boolean(dispatchId) && lease.rows[0].dispatch_id === dispatchId;
  let checked = 0;
  let failures = 0;
  try {
    const tasks = await processDueTasks(db);
    const executionSweep = await sweepProductionExecutionPlans(db);
    while (checked + failures < MONITOR_BATCH && Date.now() - started < SWEEP_BUDGET_MS) {
      const due = (await schedulerTx(db, (tx) => tx.query<{ workspace_id: string; enabled_by: string }>(
        "select * from axiom_private.claim_monitoring(1)"))).rows[0];
      if (!due) break;
      if (await checkWorkspace(db, due.workspace_id, due.enabled_by)) checked++;
      else failures++;
    }
    const backlog = (await schedulerTx(db, (tx) => tx.query<{ due_tasks: number; next_task_at: Date | null; next_check_at: Date | null }>(
      "select * from axiom_private.sweep_backlog()"))).rows[0];
    const candidates = [backlog.due_tasks ? new Date() : null, backlog.next_task_at, backlog.next_check_at].filter((d): d is Date => Boolean(d));
    const nextEligibleAt = candidates.length ? new Date(Math.min(...candidates.map((d) => d.getTime()))) : null;
    const result = { scheduled, expired: tasks.expired, processed: tasks.processed, deferred: backlog.due_tasks, checked, failures, nextEligibleAt, executionSweep };
    await schedulerTx(db, (tx) => tx.query(
      `update scheduler_state set lease_until = null, last_duration_ms = $1, tasks_processed = $2, tasks_deferred = $3, failures = $4,
         next_eligible_at = $5, last_error = $6, last_succeeded_at = case when $7 then now() else last_succeeded_at end where name = 'sweep'`,
      [Date.now() - started, tasks.processed, backlog.due_tasks, failures, nextEligibleAt, failures ? `${failures} monitoring check(s) failed.` : null, scheduled]));
    return result;
  } catch (err) {
    await schedulerTx(db, (tx) => tx.query(
      "update scheduler_state set lease_until = null, last_duration_ms = $1, failures = failures + 1, last_error = 'Sweep failed.' where name = 'sweep'",
      [Date.now() - started])).catch(() => undefined);
    throw err;
  }
}

/** Never reports operational until a scheduled (Cron-dispatched) sweep has actually succeeded recently. */
export async function schedulerStatus(db: Database | null): Promise<{ status: SchedulerStatus; detail: string; lastSucceededAt: string | null }> {
  if (!readServerConfig().cron.secret) return { status: "disabled", detail: "CRON_SECRET is not configured.", lastSucceededAt: null };
  if (!db) return { status: "unverified", detail: "Database is not configured.", lastSucceededAt: null };
  try {
    const s = (await schedulerTx(db, (tx) => tx.query<{ last_succeeded_at: Date | null; last_dispatched_at: Date | null }>(
      "select last_succeeded_at, last_dispatched_at from scheduler_state where name = 'sweep'"))).rows[0];
    const last = s?.last_succeeded_at ?? null;
    const lastSucceededAt = last?.toISOString() ?? null;
    if (last && Date.now() - last.getTime() < OPERATIONAL_WINDOW_MS) return { status: "operational", detail: "Scheduled sweeps observed.", lastSucceededAt };
    if (!last && !s?.last_dispatched_at) return { status: "configured", detail: "No scheduled sweep observed yet.", lastSucceededAt };
    return { status: "unavailable", detail: "No recent successful scheduled sweep.", lastSucceededAt };
  } catch {
    return { status: "unverified", detail: "Scheduler state could not be read.", lastSucceededAt: null };
  }
}

const settingsOf = (row: Row | undefined, workspaceId: string): WorkspaceMonitoringRecord => row ? toRecord<WorkspaceMonitoringRecord>(row) : {
  workspaceId, enabled: false, intervalMinutes: 15, enabledBy: null, nextCheckAt: null, lastCheckedAt: null, lastSucceededAt: null, lastError: null,
  updatedAt: new Date(0).toISOString() };

export async function getMonitoring(db: Database, userId: string, workspaceId: string) {
  const data = await transaction(db, userId, async (tx) => {
    await requireRole(tx, userId, workspaceId, ALL_MEMBERS);
    const settings = (await tx.query<Row>("select * from workspace_monitoring where workspace_id = $1", [workspaceId])).rows[0];
    const conditions = (await tx.query<Row>(
      "select * from monitoring_conditions where workspace_id = $1 and resolved_at is null order by first_detected_at desc limit 50", [workspaceId])).rows;
    return { settings: settingsOf(settings, workspaceId), conditions: conditions.map((c) => toRecord<MonitoringConditionRecord>(c)) };
  });
  const { status, lastSucceededAt } = await schedulerStatus(db);
  return { ...data, scheduler: { status, lastSucceededAt } };
}

/** Writers configure monitoring; enabling binds future checks to the caller's (revalidated) authority. */
export function updateMonitoring(db: Database, userId: string, workspaceId: string, input: { enabled?: boolean; intervalMinutes?: number }) {
  return transaction(db, userId, async (tx) => {
    const { environment } = await requireRole(tx, userId, workspaceId, WRITERS);
    const current = settingsOf((await tx.query<Row>("select * from workspace_monitoring where workspace_id = $1 for update", [workspaceId])).rows[0], workspaceId);
    const enabled = input.enabled ?? current.enabled;
    const interval = input.intervalMinutes ?? current.intervalMinutes;
    if (!INTERVALS.includes(interval)) throw new StoreError("invalid", "Monitoring interval must be 5, 15, 30 or 60 minutes.");
    if (enabled && environment === "demo") throw new StoreError("invalid", "Monitoring requires a testnet or mainnet workspace.");
    const enabling = enabled && !current.enabled;
    if (enabling) {
      const ops = (await tx.query<{ allowed_operations: string[] }>(
        "select allowed_operations from financial_policies where workspace_id = $1 order by version desc limit 1", [workspaceId])).rows[0];
      if (!ops?.allowed_operations.includes("balance-read")) throw new StoreError("invalid", "Policy does not permit treasury observation.");
    }
    const { rows } = await tx.query<Row>(
      `insert into workspace_monitoring (workspace_id, enabled, interval_minutes, enabled_by, next_check_at)
       values ($1, $2, $3, $4, $5)
       on conflict (workspace_id) do update set enabled = excluded.enabled, interval_minutes = excluded.interval_minutes,
         enabled_by = excluded.enabled_by, next_check_at = excluded.next_check_at,
         last_error = case when $6 then null else workspace_monitoring.last_error end, updated_at = now()
       returning *`,
      [workspaceId, enabled, interval, enabling ? userId : current.enabledBy, enabling ? new Date() : current.nextCheckAt, enabling]);
    return toRecord<WorkspaceMonitoringRecord>(rows[0]);
  });
}
