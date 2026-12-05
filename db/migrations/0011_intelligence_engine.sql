-- Phase 07: Core Intelligence Engine — persistent financial decision records under strict RLS & audit integrity.

alter table agent_events drop constraint agent_events_entity_type_check;
alter table agent_events add constraint agent_events_entity_type_check
  check (entity_type in ('objective', 'strategy', 'evidence', 'simulation', 'authorization', 'execution', 'operation', 'decision'));

create table financial_decisions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  environment environment_id not null,
  objective_id uuid not null,
  run_id uuid,
  objective_revision text not null check (objective_revision ~ '^[0-9a-f]{64}$'),
  world_revision_hash text not null check (world_revision_hash ~ '^[0-9a-f]{64}$'),
  policy_version integer not null check (policy_version > 0),
  model_version text not null check (length(trim(model_version)) between 1 and 120),
  status text not null check (status in ('selected', 'abstained', 'blocked', 'recovering', 'evaluated')),
  selected_strategy_id uuid,
  selected_tradeoff_reason text not null default '',
  revisit_count integer not null default 0 check (revisit_count >= 0),
  verification_passed boolean not null default false,
  execution_eligible boolean not null default false,
  audit_record_id uuid references audit_records (id),
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (workspace_id, environment) references workspaces (id, environment),
  foreign key (workspace_id, objective_id) references objectives (workspace_id, id),
  foreign key (workspace_id, run_id) references agent_runs (workspace_id, id),
  foreign key (workspace_id, objective_id, selected_strategy_id) references strategies (workspace_id, objective_id, id),
  unique (workspace_id, id),
  unique (run_id)
);

create index on financial_decisions (workspace_id, objective_id, created_at desc);
create trigger financial_decisions_no_delete before delete on financial_decisions for each row execute function reject_delete();

alter table financial_decisions enable row level security;
grant select, insert, update on financial_decisions to axiom_app;
create policy workspace_member on financial_decisions to axiom_app
  using (workspace_id in (select axiom_private.member_workspaces()))
  with check (workspace_id in (select axiom_private.member_workspaces()));
