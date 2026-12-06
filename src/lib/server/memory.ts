import "server-only";
import { ALL_MEMBERS, StoreError, requireRole, requireUuid, toRecord, transaction, type Database } from "@/lib/server/db";
import type { FinancialEnvironment, MemoryClassification, MemoryKind, MemoryRecord } from "@/types/finance";

// Financial memory is a classified, read-only view over the records AXIOM already keeps; nothing is copied or invented.
// Simulations and estimates are labelled as such and never count as verified experience.

const KINDS: MemoryKind[] = ["balance", "condition", "observation", "evidence", "strategy", "simulation", "execution", "configuration"];
const CLASSES: MemoryClassification[] = ["verified", "unverified", "estimate", "simulation", "execution_outcome", "configuration"];

/** Retrieval contract each intelligence module will consume; persistence only, no inference. */
export const MODULE_MEMORY: Record<string, MemoryKind[]> = {
  "dynamic-liquidity-horizon": ["balance", "condition", "configuration"],
  "capability-qualification-engine": ["observation", "execution"],
  "adversarial-financial-digital-twin": ["simulation", "balance", "condition"],
  "objective-level-recovery-engine": ["execution", "observation"],
  "contextual-evidence-intelligence": ["evidence", "observation"],
  "financial-debate-and-proof-engine": ["strategy", "simulation", "evidence"],
  "intelligence-portfolio-optimizer": ["evidence", "observation"],
  "decision-regret-engine": ["execution", "strategy", "observation"],
  "adaptive-financial-world-model": ["observation", "execution", "condition"],
};

export interface MemoryQuery {
  kinds?: MemoryKind[];
  classifications?: MemoryClassification[];
  environment?: FinancialEnvironment;
  network?: string;
  assetId?: string;
  objectiveId?: string;
  from?: string;
  to?: string;
  /** JSON containment on detail, e.g. {"kind":"liquidity_shortfall"} or {"status":"settled"}. */
  match?: Record<string, unknown>;
  limit?: number;
  cursor?: string;
}

const MEMORY_SQL = `
with memory as (
  select 'balance' as kind, 'verified' as classification, s.id, s.network::text, s.asset_id, null::uuid as objective_id,
    s.amount::text, s.source, s.observed_at, jsonb_build_object('walletId', s.wallet_id, 'valuationUsd', s.valuation_usd::text) as detail
  from asset_snapshots s where s.workspace_id = $1
  union all
  select 'condition', 'verified', c.id, c.detail->>'network',
    c.detail->>'assetId', c.objective_id, c.detail->>'amount', 'monitoring', c.last_observed_at,
    c.detail || jsonb_build_object('kind', c.kind, 'subject', c.subject, 'firstDetectedAt', c.first_detected_at, 'resolvedAt', c.resolved_at)
  from monitoring_conditions c where c.workspace_id = $1
  union all
  select 'observation', case when o.verification = 'verified' and o.execution_id is not null then 'execution_outcome' else o.verification end,
    o.id, o.network::text, o.asset_id, e.objective_id, coalesce(o.observed_amount, o.estimated_amount)::text, o.source, o.observed_at,
    o.detail || jsonb_build_object('kind', o.kind, 'executionId', o.execution_id, 'providerId', o.provider_id, 'estimatedAmount', o.estimated_amount::text,
      'observedAmount', o.observed_amount::text, 'estimatedSeconds', o.estimated_seconds, 'observedSeconds', o.observed_seconds)
  from financial_observations o left join executions e on e.id = o.execution_id where o.workspace_id = $1
  union all
  select 'evidence',
    case
      when ev.verification_status = 'valid'
       and ev.invalidated_at is null
       and p.revoked_at is null
       and p.authorization_status = 'authorized'
       and (ev.expires_at is null or ev.expires_at > now())
      then 'verified'
      else 'unverified'
    end,
    ev.id, null, null,
    ev.objective_id, ev.cost_usdc::text, 'evidence_provider', ev.acquired_at,
    jsonb_build_object(
      'evidenceType', ev.evidence_type,
      'providerId', ev.provider_id,
      'status', ev.verification_status,
      'validityAtAcquisition', ev.verification_status,
      'currentStatus', case
        when ev.invalidated_at is not null then ev.invalidation_reason
        when p.revoked_at is not null then 'provider_revoked'
        when p.authorization_status <> 'authorized' then 'provider_unauthorized'
        when ev.expires_at is not null and ev.expires_at <= now() then 'expired'
        else ev.verification_status
      end,
      'eligibleForNewDecisions', (
        ev.verification_status = 'valid'
        and ev.invalidated_at is null
        and p.revoked_at is null
        and p.authorization_status = 'authorized'
        and (ev.expires_at is null or ev.expires_at > now())
      ),
      'providerAuthorizationStatus', p.authorization_status,
      'providerRevokedAt', p.revoked_at,
      'expiresAt', ev.expires_at,
      'invalidationReason', ev.invalidation_reason,
      'unit', 'usdc_base_units'
    )
  from evidence_records ev
  join evidence_providers p on p.id = ev.provider_id and p.workspace_id = ev.workspace_id
  where ev.workspace_id = $1
  union all
  select 'strategy', case when st.verified_at is not null and st.verification <> 'unverified' then 'verified' else 'estimate' end, st.id, null, null,
    st.objective_id, st.estimated_settlement::text, 'strategy', coalesce(st.verified_at, st.created_at),
    jsonb_build_object('status', st.verification, 'category', st.category, 'estimatedCostUsdc', st.estimated_cost_usdc::text,
      'estimatedDeliverySeconds', st.estimated_delivery_seconds)
  from strategies st where st.workspace_id = $1
  union all
  select 'simulation', 'simulation', sim.id, null, null, st.objective_id, sim.expected_settlement::text, 'simulation', sim.created_at,
    jsonb_build_object('strategyId', sim.strategy_id, 'scenario', sim.scenario, 'feasible', sim.feasible, 'expectedCostUsdc', sim.expected_cost_usdc::text)
  from simulations sim join strategies st on st.id = sim.strategy_id where sim.workspace_id = $1
  union all
  select 'execution', case when exists (select 1 from execution_operations op where op.execution_id = x.id and op.status = 'confirmed'
      and op.transaction_id is not null) then 'execution_outcome' else 'unverified' end,
    x.id, null, null, x.objective_id, null, 'execution_receipt', coalesce(x.finished_at, x.updated_at),
    jsonb_build_object('status', x.status, 'startedAt', x.started_at, 'finishedAt', x.finished_at)
  from executions x where x.workspace_id = $1 and x.status in ('settled', 'failed', 'cancelled')
  union all
  select 'configuration', 'configuration', p.id, null, null, null, null, 'user', p.created_at,
    jsonb_build_object('version', p.version, 'maxIntelligenceBudgetUsdc', p.max_intelligence_budget_usdc::text, 'allowedNetworks', p.allowed_networks,
      'allowedOperations', p.allowed_operations, 'executionPaused', coalesce((p.permissions->>'executionPaused')::boolean, false))
  from financial_policies p where p.workspace_id = $1
)
select m.*, a.decimals, m.observed_at::text as cursor_at from memory m left join assets a on a.network::text = m.network and a.asset_id = m.asset_id
where m.kind = any($2) and m.classification = any($3) and ($4::text is null or m.network = $4) and ($5::text is null or m.asset_id = $5)
  and ($6::uuid is null or m.objective_id = $6) and ($7::timestamptz is null or m.observed_at >= $7)
  and ($8::timestamptz is null or m.observed_at < $8) and ($9::jsonb is null or m.detail @> $9)
  and ($10::timestamptz is null or (m.observed_at, m.id) < ($10, $11::uuid))
order by m.observed_at desc, m.id desc limit $12`;

const subset = <T extends string>(values: T[] | undefined, allowed: T[], label: string) => {
  if (values?.some((v) => !allowed.includes(v))) throw new StoreError("invalid", `Unknown memory ${label}.`);
  return values?.length ? values : allowed;
};
const time = (value: string | undefined) => {
  if (value && Number.isNaN(Date.parse(value))) throw new StoreError("invalid", "Invalid time range.");
  return value ?? null;
};

/** Bounded, newest-first, keyset-paginated retrieval. Environment separation is strict: one workspace, one environment. */
export async function queryFinancialMemory(db: Database, userId: string, workspaceId: string, q: MemoryQuery = {}) {
  const limit = Math.min(Math.max(q.limit ?? 50, 1), 200);
  const [cursorAt, cursorId] = q.cursor ? Buffer.from(q.cursor, "base64url").toString().split("|") : [];
  if (q.cursor && !(/^\d{4}-\d\d-\d\d [\d:.]+[+-]\d\d(:\d\d)?$/.test(cursorAt) && /^[0-9a-f-]{36}$/.test(cursorId ?? ""))) {
    throw new StoreError("invalid", "Invalid memory cursor.");
  }
  return transaction(db, userId, async (tx) => {
    const { environment } = await requireRole(tx, userId, workspaceId, ALL_MEMBERS);
    if (q.environment && q.environment !== environment) return { environment, records: [] as MemoryRecord[], nextCursor: null };
    const { rows } = await tx.query(MEMORY_SQL, [workspaceId, subset(q.kinds, KINDS, "kind"), subset(q.classifications, CLASSES, "classification"),
      q.network ?? null, q.assetId ?? null, q.objectiveId ? requireUuid(q.objectiveId, "objective") : null, time(q.from), time(q.to),
      q.match ? JSON.stringify(q.match) : null, cursorAt ?? null, cursorId ?? null, limit + 1]);
    // The cursor keeps Postgres microsecond precision so pages never skip or repeat rows.
    const records = rows.slice(0, limit).map((r) => ({ ...toRecord<MemoryRecord>(r), cursorAt: undefined, workspaceId, environment }));
    const last = rows[limit - 1];
    return {
      environment,
      records,
      nextCursor: rows.length > limit ? Buffer.from(`${last.cursor_at}|${last.id}`).toString("base64url") : null,
    };
  });
}

/** Memory scoped to what one module consumes; verified experience by default. */
export async function moduleMemory(db: Database, userId: string, workspaceId: string, moduleId: string, q: MemoryQuery = {}) {
  const kinds = MODULE_MEMORY[moduleId];
  if (!kinds) throw new StoreError("invalid", "Unknown intelligence module.");
  return queryFinancialMemory(db, userId, workspaceId, { classifications: ["verified", "execution_outcome", "configuration"], ...q, kinds });
}
