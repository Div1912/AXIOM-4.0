-- Phase 06: Financial World Model — deterministic state snapshots, evidence dependency tracking,
-- observation quarantine, and versioned statistical calibration records under strict RLS.

alter table financial_observations add constraint financial_observations_workspace_id_id_key unique (workspace_id, id);

alter table financial_observations drop constraint financial_observations_kind_check;
alter table financial_observations add constraint financial_observations_kind_check
  check (kind in (
    'execution_cost', 'delivery_time', 'settlement_outcome',
    'evidence_reliability', 'model_calibration', 'quote_to_fill', 'liquidity_condition'
  ));

alter table financial_observations drop constraint financial_observations_check;
alter table financial_observations add constraint financial_observations_check
  check (kind in ('evidence_reliability', 'model_calibration', 'liquidity_condition') or execution_id is not null);

-- 06.01 / 06.11: Deterministic financial world model snapshots & revision hashes for decision reproducibility.
create table world_model_snapshots (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  environment environment_id not null,
  objective_id uuid,
  revision_hash text not null check (revision_hash ~ '^[0-9a-f]{64}$'),
  policy_version integer not null check (policy_version > 0),
  calibration_version_refs jsonb not null default '{}' check (jsonb_typeof(calibration_version_refs) = 'object'),
  state_summary jsonb not null check (jsonb_typeof(state_summary) = 'object'),
  inconsistencies jsonb not null default '[]' check (jsonb_typeof(inconsistencies) = 'array'),
  captured_at timestamptz not null default now(),
  foreign key (workspace_id, environment) references workspaces (id, environment),
  foreign key (workspace_id, objective_id) references objectives (workspace_id, id)
);
create index on world_model_snapshots (workspace_id, objective_id, captured_at desc);
create trigger world_model_snapshots_append_only before update or delete on world_model_snapshots
  for each row execute function append_only();

-- 06.04: Evidence-to-decision dependency graph preserving acquisition-time validity while tracking downstream invalidations.
create table evidence_dependencies (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces,
  evidence_id uuid not null,
  dependent_type text not null check (dependent_type in ('objective', 'strategy', 'agent_run', 'world_snapshot')),
  dependent_id uuid not null,
  validity_at_acquisition text not null check (validity_at_acquisition in ('valid', 'unverified', 'conflicting')),
  invalidated_at timestamptz,
  invalidation_reason text check (
    invalidation_reason is null or invalidation_reason in (
      'expired', 'provider_revoked', 'superseded', 'conflicting', 'context_mismatch'
    )
  ),
  created_at timestamptz not null default now(),
  foreign key (workspace_id, evidence_id) references evidence_records (workspace_id, id),
  unique (workspace_id, evidence_id, dependent_type, dependent_id)
);
create index on evidence_dependencies (workspace_id, dependent_type, dependent_id);
create trigger evidence_dependencies_no_delete before delete on evidence_dependencies
  for each row execute function reject_delete();

-- 06.06: Quarantine table for unverifiable, un-reconciled, or statistically anomalous observations (raw rows stay intact).
create table observation_quarantine (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  observation_id uuid not null,
  environment environment_id not null,
  reason_code text not null check (reason_code in (
    'unreconciled_execution', 'environment_mismatch', 'timestamp_inversion',
    'statistical_anomaly', 'missing_provenance', 'simulation_record'
  )),
  detail jsonb not null default '{}' check (jsonb_typeof(detail) = 'object'),
  quarantined_at timestamptz not null default now(),
  foreign key (workspace_id, environment) references workspaces (id, environment),
  foreign key (workspace_id, observation_id) references financial_observations (workspace_id, id),
  unique (workspace_id, observation_id)
);
create index on observation_quarantine (workspace_id, quarantined_at desc);
create trigger observation_quarantine_append_only before update or delete on observation_quarantine
  for each row execute function append_only();

-- 06.06: Versioned empirical calibrations grouped by environment + comparable cohort characteristics.
create table world_model_calibrations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  environment environment_id not null,
  cohort_key text not null check (length(trim(cohort_key)) between 3 and 320),
  metric_kind text not null check (metric_kind in (
    'quote_to_fill_bps', 'network_fee', 'protocol_fee',
    'settlement_seconds', 'failure_rate', 'provider_prediction_error'
  )),
  version integer not null check (version > 0),
  status text not null check (status in ('active', 'superseded', 'rejected_degraded', 'insufficient_data')),
  sample_size integer not null check (sample_size >= 0),
  min_required_samples integer not null check (min_required_samples > 0),
  eligible_observation_ids uuid[] not null default '{}',
  quarantined_observation_ids uuid[] not null default '{}',
  parameters jsonb not null default '{}' check (jsonb_typeof(parameters) = 'object'),
  held_out_metrics jsonb check (held_out_metrics is null or jsonb_typeof(held_out_metrics) = 'object'),
  assumptions jsonb not null default '[]' check (jsonb_typeof(assumptions) = 'array'),
  limitations jsonb not null default '[]' check (jsonb_typeof(limitations) = 'array'),
  previous_version_id uuid references world_model_calibrations (id),
  calibrated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  foreign key (workspace_id, environment) references workspaces (id, environment),
  unique (workspace_id, cohort_key, metric_kind, version),
  unique (workspace_id, id)
);
create index on world_model_calibrations (workspace_id, cohort_key, metric_kind, status);
create trigger world_model_calibrations_no_delete before delete on world_model_calibrations
  for each row execute function reject_delete();

-- Strict RLS & least-privilege grants matching existing workspace isolation rules.
alter table world_model_snapshots enable row level security;
alter table evidence_dependencies enable row level security;
alter table observation_quarantine enable row level security;
alter table world_model_calibrations enable row level security;

grant select, insert, update on
  world_model_snapshots,
  evidence_dependencies,
  observation_quarantine,
  world_model_calibrations
to axiom_app;

create policy workspace_member on world_model_snapshots to axiom_app
  using (workspace_id in (select axiom_private.member_workspaces()))
  with check (workspace_id in (select axiom_private.member_workspaces()));

create policy workspace_member on evidence_dependencies to axiom_app
  using (workspace_id in (select axiom_private.member_workspaces()))
  with check (workspace_id in (select axiom_private.member_workspaces()));

create policy workspace_member on observation_quarantine to axiom_app
  using (workspace_id in (select axiom_private.member_workspaces()))
  with check (workspace_id in (select axiom_private.member_workspaces()));

create policy workspace_member on world_model_calibrations to axiom_app
  using (workspace_id in (select axiom_private.member_workspaces()))
  with check (workspace_id in (select axiom_private.member_workspaces()));
