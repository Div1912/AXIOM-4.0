-- Phase 08: Multi-step Execution & Recovery — operation graphs, scoped authorizations,
-- submission attempt logs, reconciliation states, and recovery revisions under strict RLS.

-- Expand authorizations, executions, and legacy execution_operations constraints for Phase 08 primitives.
alter table authorizations drop constraint authorizations_approved_operations_check;
alter table authorizations add constraint authorizations_approved_operations_check
  check (cardinality(approved_operations) > 0 and approved_operations <@ array[
    'local-swap', 'settlement-transfer', 'cross-chain-transfer', 'uniswap-swap',
    'evidence-purchase', 'token-association', 'allowance-approval', 'saucerswap-v2-swap',
    'destination-verify', 'hcs-anchor', 'reconcile'
  ]);

alter table authorizations
  add column plan_id uuid,
  add column strategy_revision text,
  add column world_revision_hash text check (world_revision_hash is null or world_revision_hash ~ '^[0-9a-f]{64}$'),
  add column recovery_budget_usdc base_units not null default 0 check (recovery_budget_usdc >= 0),
  add column slippage_bps integer check (slippage_bps is null or slippage_bps between 0 and 10000),
  add column scope_payload jsonb not null default '{}' check (jsonb_typeof(scope_payload) = 'object');

alter table executions drop constraint executions_status_check;
alter table executions add constraint executions_status_check
  check (status in ('pending', 'paused', 'executing', 'recovering', 'settled', 'failed', 'cancelled'));

alter table executions
  add column decision_id uuid references financial_decisions (id),
  add column plan_id uuid,
  add column pause_reason text,
  add column recovery_revision integer not null default 0 check (recovery_revision >= 0);

alter table execution_operations drop constraint execution_operations_kind_check;
alter table execution_operations add constraint execution_operations_kind_check
  check (kind in (
    'local-swap', 'settlement-transfer', 'cross-chain-transfer', 'uniswap-swap',
    'evidence-purchase', 'token-association', 'allowance-approval', 'saucerswap-v2-swap',
    'destination-verify', 'hcs-anchor', 'reconcile'
  ));

-- 08.01: Verified execution plans compiled from Phase 07 FinancialDecisions and CandidateStrategyPlans.
create table execution_plans (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  environment environment_id not null,
  objective_id uuid not null,
  objective_revision text not null check (objective_revision ~ '^[0-9a-f]{64}$'),
  decision_id uuid not null,
  strategy_id uuid not null,
  strategy_revision text not null,
  world_revision_hash text not null check (world_revision_hash ~ '^[0-9a-f]{64}$'),
  policy_version integer not null check (policy_version > 0),
  recovery_revision integer not null default 0 check (recovery_revision >= 0),
  parent_plan_id uuid references execution_plans (id),
  status text not null default 'planned' check (status in (
    'planned', 'awaiting_authorization', 'authorized', 'executing',
    'paused', 'recovering', 'completed', 'abstained', 'failed', 'cancelled'
  )),
  remaining_shortfall base_units not null default 0 check (remaining_shortfall >= 0),
  confirmed_settled base_units not null default 0 check (confirmed_settled >= 0),
  actual_fees_usdc base_units not null default 0 check (actual_fees_usdc >= 0),
  recovery_budget_remaining_usdc base_units not null default 0 check (recovery_budget_remaining_usdc >= 0),
  expires_at timestamptz not null,
  paused_at timestamptz,
  pause_reason text,
  completed_at timestamptz,
  payload jsonb not null default '{}' check (jsonb_typeof(payload) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (workspace_id, environment) references workspaces (id, environment),
  foreign key (workspace_id, objective_id) references objectives (workspace_id, id),
  foreign key (workspace_id, decision_id) references financial_decisions (workspace_id, id),
  foreign key (workspace_id, objective_id, strategy_id) references strategies (workspace_id, objective_id, id),
  unique (workspace_id, id),
  unique (workspace_id, objective_id, strategy_id, recovery_revision)
);

create index on execution_plans (workspace_id, objective_id, status, created_at desc);
create trigger execution_plans_no_delete before delete on execution_plans for each row execute function reject_delete();

-- 08.01 / 08.03 / 08.04: Durable operation dependency graph nodes with leased claims & reconciliation proof.
create table execution_plan_operations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  plan_id uuid not null,
  execution_id uuid,
  operation_key text not null check (length(trim(operation_key)) between 1 and 120),
  sequence_order integer not null check (sequence_order >= 0),
  kind text not null check (kind in (
    'local-swap', 'settlement-transfer', 'cross-chain-transfer', 'uniswap-swap',
    'evidence-purchase', 'token-association', 'allowance-approval', 'saucerswap-v2-swap',
    'destination-verify', 'hcs-anchor', 'reconcile'
  )),
  network network_id not null,
  protocol text not null,
  input_asset_id text not null,
  output_asset_id text,
  input_amount base_units not null check (input_amount >= 0),
  expected_output_amount base_units check (expected_output_amount is null or expected_output_amount >= 0),
  min_output_amount base_units check (min_output_amount is null or min_output_amount >= 0),
  max_fee_usdc base_units not null default 0 check (max_fee_usdc >= 0),
  depends_on_keys text[] not null default '{}',
  preconditions jsonb not null default '[]' check (jsonb_typeof(preconditions) = 'array'),
  expected_effects jsonb not null default '{}' check (jsonb_typeof(expected_effects) = 'object'),
  settlement_verification jsonb not null default '{}' check (jsonb_typeof(settlement_verification) = 'object'),
  wallet_id uuid,
  authorization_id uuid,
  allocation_id uuid,
  cross_chain_transfer_id uuid references cross_chain_transfers (id),
  status text not null default 'planned' check (status in (
    'planned', 'awaiting_authorization', 'authorized', 'reserved', 'ready',
    'submitting', 'submitted', 'confirming', 'confirmed',
    'reconciliation_required', 'failed', 'blocked', 'cancelled'
  )),
  submission_count integer not null default 0 check (submission_count >= 0),
  tx_reference text,
  explorer_url text,
  actual_input_amount base_units,
  actual_output_amount base_units,
  actual_fee_amount base_units,
  actual_fee_asset_id text,
  reconciliation_status text not null default 'pending' check (reconciliation_status in (
    'pending', 'prepared', 'broadcast', 'included', 'confirmed_final',
    'settlement_verified', 'reconciliation_required', 'failed'
  )),
  reconciliation_evidence jsonb not null default '{}' check (jsonb_typeof(reconciliation_evidence) = 'object'),
  lease_owner text,
  lease_expires_at timestamptz,
  fence bigint not null default 0 check (fence >= 0),
  expires_at timestamptz,
  submitted_at timestamptz,
  confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (workspace_id, plan_id) references execution_plans (workspace_id, id),
  foreign key (workspace_id, execution_id) references executions (workspace_id, id),
  unique (plan_id, operation_key),
  unique (workspace_id, id)
);
create index on execution_plan_operations (plan_id, status, sequence_order);
create index on execution_plan_operations (workspace_id, status) where lease_expires_at is not null;
create trigger execution_plan_operations_no_delete before delete on execution_plan_operations
  for each row execute function reject_delete();

-- 08.02 / 08.04: Append-only log of submission attempts across agent and wallet modes (prevents silent double submit).
create table execution_submission_attempts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  plan_id uuid not null,
  operation_id uuid not null,
  attempt_number integer not null check (attempt_number > 0),
  mode text not null check (mode in ('agent', 'wallet')),
  signer_account text not null,
  intent_hash text not null check (intent_hash ~ '^[0-9a-f]{64}$'),
  tx_reference text,
  outcome text not null check (outcome in (
    'precheck_rejected', 'submitted', 'confirmed', 'reverted',
    'timeout_uncertain', 'cancelled_before_submit', 'duplicate_blocked'
  )),
  error_code text,
  error_message text,
  raw_evidence jsonb not null default '{}' check (jsonb_typeof(raw_evidence) = 'object'),
  created_at timestamptz not null default now(),
  foreign key (workspace_id, plan_id) references execution_plans (workspace_id, id),
  foreign key (workspace_id, operation_id) references execution_plan_operations (workspace_id, id),
  unique (operation_id, attempt_number)
);
create trigger execution_submission_attempts_append_only before update or delete on execution_submission_attempts
  for each row execute function append_only();

-- 08.05: Dynamic recovery & objective replanning history linked to execution plans & new decisions.
create table execution_recovery_revisions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  objective_id uuid not null,
  plan_id uuid not null,
  from_revision integer not null check (from_revision >= 0),
  to_revision integer not null check (to_revision > from_revision),
  trigger text not null,
  remaining_shortfall base_units not null check (remaining_shortfall >= 0),
  recovered_allocation_actions jsonb not null default '[]' check (jsonb_typeof(recovered_allocation_actions) = 'array'),
  late_arrival_handled boolean not null default false,
  status text not null check (status in ('proposed', 'verified', 'abstained', 'blocked', 'superseded')),
  decision_id uuid references financial_decisions (id),
  payload jsonb not null default '{}' check (jsonb_typeof(payload) = 'object'),
  created_at timestamptz not null default now(),
  foreign key (workspace_id, objective_id) references objectives (workspace_id, id),
  foreign key (workspace_id, plan_id) references execution_plans (workspace_id, id),
  unique (plan_id, to_revision)
);
create trigger execution_recovery_revisions_no_delete before delete on execution_recovery_revisions
  for each row execute function reject_delete();

-- Strict RLS & least-privilege runtime grants matching existing workspace isolation.
alter table execution_plans enable row level security;
alter table execution_plan_operations enable row level security;
alter table execution_submission_attempts enable row level security;
alter table execution_recovery_revisions enable row level security;

grant select, insert, update on
  execution_plans,
  execution_plan_operations,
  execution_submission_attempts,
  execution_recovery_revisions
to axiom_app;

create policy workspace_member on execution_plans to axiom_app
  using (workspace_id in (select axiom_private.member_workspaces()))
  with check (workspace_id in (select axiom_private.member_workspaces()));

create policy workspace_member on execution_plan_operations to axiom_app
  using (workspace_id in (select axiom_private.member_workspaces()))
  with check (workspace_id in (select axiom_private.member_workspaces()));

create policy workspace_member on execution_submission_attempts to axiom_app
  using (workspace_id in (select axiom_private.member_workspaces()))
  with check (workspace_id in (select axiom_private.member_workspaces()));

create policy workspace_member on execution_recovery_revisions to axiom_app
  using (workspace_id in (select axiom_private.member_workspaces()))
  with check (workspace_id in (select axiom_private.member_workspaces()));
