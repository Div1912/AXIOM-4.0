-- AXIOM core schema. Amounts are integer base units of the referenced asset; timestamps are UTC timestamptz.
-- Every workspace-owned row carries workspace_id, and child rows reference parents through (workspace_id, id)
-- so a record can never point at another workspace's objective, strategy, evidence or execution.

-- Unconstrained numeric so fractional input is rejected rather than silently rounded (numeric(78,0) would round).
create domain base_units as numeric check (value >= 0 and scale(value) = 0 and value < 1e78);
create domain environment_id as text check (value in ('demo', 'testnet', 'mainnet'));
create domain network_id as text check (value in ('hedera-testnet', 'hedera-mainnet', 'unichain-sepolia', 'unichain-mainnet'));

-- Demo and testnet workspaces use test networks only; mainnet workspaces use mainnet networks only.
create function network_matches(network network_id, environment environment_id) returns boolean
  language sql immutable return (network in ('hedera-mainnet', 'unichain-mainnet')) = (environment = 'mainnet');

create function reject_delete() returns trigger language plpgsql as $$
begin
  raise exception '% records cannot be deleted', tg_table_name using errcode = 'restrict_violation';
end $$;

-- Rows never change, except trigger-argument columns, which may be set once from null (e.g. HCS anchors, revocation).
create function append_only() returns trigger language plpgsql as $$
declare
  mutable text[] := coalesce(tg_argv, '{}');
  old_row jsonb := to_jsonb(old);
  col text;
begin
  if tg_op = 'DELETE' or (old_row - mutable) is distinct from (to_jsonb(new) - mutable) then
    raise exception '% records are append-only', tg_table_name using errcode = 'restrict_violation';
  end if;
  foreach col in array mutable loop
    if old_row ->> col is not null and (old_row -> col) is distinct from (to_jsonb(new) -> col) then
      raise exception '%.% is already set', tg_table_name, col using errcode = 'restrict_violation';
    end if;
  end loop;
  return new;
end $$;

-- Identity and workspace ------------------------------------------------------------------------------------------

create table users (
  id uuid primary key default gen_random_uuid(),
  identity_ref text not null unique check (length(identity_ref) between 3 and 200),
  created_at timestamptz not null default now()
);

create table workspaces (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references users,
  name text not null check (length(trim(name)) between 1 and 120),
  environment environment_id not null,
  settlement_network network_id not null check (settlement_network like 'hedera-%' and network_matches(settlement_network, environment)),
  settlement_account_id text check (settlement_account_id ~ '^\d+\.\d+\.\d+$'),
  settlement_asset text not null check (settlement_asset in ('USDC', 'HBAR')),
  display_currency text not null default 'USD' check (display_currency in ('USD', 'EUR', 'GBP')),
  import_ref text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (environment = 'demo' or settlement_account_id is not null),
  unique (id, environment),
  unique (id, settlement_network),
  unique (owner_id, import_ref)
);

create table workspace_members (
  workspace_id uuid not null references workspaces,
  user_id uuid not null references users,
  role text not null check (role in ('owner', 'operator', 'approver', 'viewer')),
  created_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);
create index on workspace_members (user_id);

-- Verified token identifiers and decimals; every amount column references one of these.
create table assets (
  network network_id not null,
  asset_id text not null,
  symbol text not null,
  decimals smallint not null check (decimals between 0 and 36),
  primary key (network, asset_id)
);
insert into assets (network, asset_id, symbol, decimals) values
  ('hedera-testnet', 'HBAR', 'HBAR', 8),
  ('hedera-testnet', '0.0.429274', 'USDC', 6),
  ('hedera-mainnet', 'HBAR', 'HBAR', 8),
  ('hedera-mainnet', '0.0.456858', 'USDC', 6),
  ('unichain-sepolia', 'ETH', 'ETH', 18),
  ('unichain-sepolia', '0x31d0220469e10c4e71834a79b1f276d740d3768f', 'USDC', 6),
  ('unichain-mainnet', 'ETH', 'ETH', 18),
  ('unichain-mainnet', '0x078d782b760474a361dda0af3839290b0ef57ad6', 'USDC', 6);

-- Public identifiers only: Hedera account IDs or lowercase 20-byte EVM addresses (private keys cannot match).
create table wallets (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  environment environment_id not null,
  network network_id not null,
  address text not null,
  role text not null check (role in ('settlement', 'funding', 'read_only')),
  ownership_verified_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (workspace_id, environment) references workspaces (id, environment),
  check (network_matches(network, environment)),
  check (address ~ case when network like 'hedera-%' then '^\d+\.\d+\.\d+$' else '^0x[0-9a-f]{40}$' end),
  unique (workspace_id, network, address),
  unique (workspace_id, id, network)
);

-- Treasury ---------------------------------------------------------------------------------------------------------

-- Point-in-time observations, never an authoritative live balance.
create table asset_snapshots (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  wallet_id uuid not null,
  network network_id not null,
  asset_id text not null,
  amount base_units not null,
  valuation_usd numeric(38, 6),
  source text not null check (source in ('mirror_node', 'rpc')),
  observed_at timestamptz not null,
  created_at timestamptz not null default now(),
  foreign key (workspace_id, wallet_id, network) references wallets (workspace_id, id, network),
  foreign key (network, asset_id) references assets
);
create index on asset_snapshots (wallet_id, asset_id, observed_at desc);
create trigger asset_snapshots_append_only before update or delete on asset_snapshots
  for each row execute function append_only();

create table obligations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  network network_id not null,
  name text not null check (length(trim(name)) between 1 and 160),
  asset_id text not null,
  amount base_units not null check (amount > 0),
  destination_account_id text not null check (destination_account_id ~ '^\d+\.\d+\.\d+$'),
  deadline timestamptz not null,
  status text not null default 'active' check (status in ('active', 'settled', 'cancelled')),
  import_ref text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (workspace_id, network) references workspaces (id, settlement_network),
  foreign key (network, asset_id) references assets,
  unique (workspace_id, id),
  unique (workspace_id, import_ref)
);
create index on obligations (workspace_id, deadline) where status = 'active';

-- Versioned and immutable: a policy change is a new version. USDC limits are base units (6 decimals).
create table financial_policies (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces,
  version integer not null check (version > 0),
  max_per_operation_usdc base_units not null,
  max_daily_spend_usdc base_units not null,
  max_capital_expenditure_usdc base_units,
  max_execution_cost_usdc base_units,
  max_intelligence_budget_usdc base_units not null,
  min_treasury_reserve_usdc base_units,
  max_slippage_bps integer check (max_slippage_bps between 0 and 10000),
  require_human_approval boolean not null default true,
  allowed_networks text[] not null check (allowed_networks <@ array['hedera', 'unichain']),
  allowed_operations text[] not null
    check (allowed_operations <@ array['balance-read', 'quote-discovery', 'local-swap', 'settlement-transfer']),
  permissions jsonb not null default '{}' check (jsonb_typeof(permissions) = 'object'),
  bound_account_id text,
  created_by uuid references users,
  created_at timestamptz not null default now(),
  unique (workspace_id, version),
  unique (workspace_id, id)
);
create trigger financial_policies_append_only before update or delete on financial_policies
  for each row execute function append_only();

-- Objectives and strategies ----------------------------------------------------------------------------------------

create table objectives (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  network network_id not null,
  name text not null check (length(trim(name)) between 1 and 160),
  description text not null default '',
  objective_type text not null default 'target_settlement_balance' check (objective_type = 'target_settlement_balance'),
  destination_account_id text not null check (destination_account_id ~ '^\d+\.\d+\.\d+$'),
  asset_id text not null,
  target_amount base_units not null check (target_amount > 0),
  deadline timestamptz not null,
  max_execution_cost_usdc base_units not null,
  max_intelligence_budget_usdc base_units not null,
  max_capital_expenditure_usdc base_units not null,
  min_treasury_reserve_usdc base_units not null,
  max_slippage_bps integer not null check (max_slippage_bps between 0 and 10000),
  constraints jsonb not null default '{}' check (jsonb_typeof(constraints) = 'object'),
  status text not null check (status in ('draft', 'created', 'investigating', 'planning', 'verifying',
    'awaiting_authorization', 'executing', 'recovering', 'completed', 'failed', 'cancelled')),
  import_ref text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (workspace_id, network) references workspaces (id, settlement_network),
  foreign key (network, asset_id) references assets,
  unique (workspace_id, id),
  unique (workspace_id, import_ref)
);
create index on objectives (workspace_id, status, deadline);
-- One live objective per workspace for the same name, asset, amount and deadline minute.
create unique index objectives_no_duplicate on objectives
  (workspace_id, lower(trim(name)), asset_id, target_amount, date_trunc('minute', deadline at time zone 'UTC'))
  where status not in ('draft', 'cancelled');

-- Estimates only. Allocations and operations are JSON arrays of base-unit strings.
create table strategies (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  objective_id uuid not null,
  category text not null check (category in ('hedera_local', 'cross_chain', 'mixed')),
  allocations jsonb not null check (jsonb_typeof(allocations) = 'array'),
  operations jsonb not null check (jsonb_typeof(operations) = 'array'),
  estimated_settlement base_units not null,
  estimated_cost_usdc base_units not null,
  estimated_delivery_seconds integer check (estimated_delivery_seconds >= 0),
  verification text not null default 'unverified' check (verification in ('unverified', 'passed', 'failed')),
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (workspace_id, objective_id) references objectives (workspace_id, id),
  unique (workspace_id, id),
  unique (workspace_id, objective_id, id)
);
create index on strategies (objective_id);

-- Evidence and intelligence ----------------------------------------------------------------------------------------

create table evidence_providers (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces,
  ens_name text not null check (ens_name ~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$'),
  resolved_address text check (resolved_address ~ '^0x[0-9a-f]{40}$'),
  service_category text not null,
  endpoint text not null check (endpoint ~ '^https://'),
  authorization_scope text not null default '',
  authorization_status text not null default 'pending' check (authorization_status in ('pending', 'authorized', 'restricted')),
  ens_status text not null default 'pending' check (ens_status in ('pending', 'resolved', 'unresolved', 'unsupported')),
  max_price_usdc base_units not null,
  verified_at timestamptz,
  revoked_at timestamptz,
  import_ref text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ens_status <> 'resolved' or (resolved_address is not null and verified_at is not null)),
  unique (workspace_id, ens_name),
  unique (workspace_id, id),
  unique (workspace_id, import_ref)
);

-- verification_status is the validity at acquisition; later invalidation is recorded once, never overwritten.
create table evidence_records (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  provider_id uuid not null,
  objective_id uuid,
  evidence_type text not null,
  provenance text not null,
  content_hash text check (content_hash ~ '^[0-9a-f]{64}$'),
  cost_usdc base_units not null,
  payment_ref text unique,
  acquired_at timestamptz not null,
  expires_at timestamptz,
  verification_status text not null check (verification_status in ('valid', 'unverified', 'conflicting')),
  invalidated_at timestamptz,
  invalidation_reason text check (invalidation_reason in ('expired', 'provider_revoked', 'superseded', 'conflicting')),
  created_at timestamptz not null default now(),
  foreign key (workspace_id, provider_id) references evidence_providers (workspace_id, id),
  foreign key (workspace_id, objective_id) references objectives (workspace_id, id),
  check (expires_at > acquired_at),
  check ((invalidated_at is null) = (invalidation_reason is null)),
  unique (workspace_id, id)
);
create index on evidence_records (workspace_id, expires_at);
create index on evidence_records (provider_id);
create trigger evidence_records_append_only before update or delete on evidence_records
  for each row execute function append_only('invalidated_at', 'invalidation_reason');

create table strategy_evidence (
  workspace_id uuid not null,
  strategy_id uuid not null,
  evidence_id uuid not null,
  primary key (strategy_id, evidence_id),
  foreign key (workspace_id, strategy_id) references strategies (workspace_id, id),
  foreign key (workspace_id, evidence_id) references evidence_records (workspace_id, id)
);
create index on strategy_evidence (evidence_id);

create view evidence_validity with (security_invoker = true) as
  select e.id, e.workspace_id, e.verification_status as original_status,
    case
      when e.invalidated_at is not null then e.invalidation_reason
      when p.revoked_at is not null then 'provider_revoked'
      when e.expires_at <= now() then 'expired'
      else e.verification_status
    end as current_status
  from evidence_records e join evidence_providers p on p.id = e.provider_id;

create table simulations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  strategy_id uuid not null,
  scenario text not null,
  conditions jsonb not null check (jsonb_typeof(conditions) = 'object'),
  feasible boolean not null,
  expected_settlement base_units not null,
  expected_cost_usdc base_units not null,
  failure_thresholds jsonb not null default '[]' check (jsonb_typeof(failure_thresholds) = 'array'),
  assumptions text[] not null default '{}',
  created_at timestamptz not null default now(),
  foreign key (workspace_id, strategy_id) references strategies (workspace_id, id)
);
create index on simulations (strategy_id);
create trigger simulations_append_only before update or delete on simulations
  for each row execute function append_only();

-- Execution --------------------------------------------------------------------------------------------------------

create table authorizations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  policy_id uuid not null,
  objective_id uuid not null,
  strategy_id uuid not null,
  approved_operations text[] not null check (cardinality(approved_operations) > 0
    and approved_operations <@ array['local-swap', 'settlement-transfer', 'cross-chain-transfer']),
  max_amount_usdc base_units not null,
  authorized_by uuid not null references users,
  reference text not null,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  check (expires_at > created_at),
  foreign key (workspace_id, policy_id) references financial_policies (workspace_id, id),
  foreign key (workspace_id, objective_id, strategy_id) references strategies (workspace_id, objective_id, id),
  unique (workspace_id, reference),
  unique (workspace_id, strategy_id, id)
);
create trigger authorizations_append_only before update or delete on authorizations
  for each row execute function append_only('revoked_at');

create table executions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  objective_id uuid not null,
  strategy_id uuid not null,
  authorization_id uuid not null,
  status text not null default 'pending'
    check (status in ('pending', 'executing', 'recovering', 'settled', 'failed', 'cancelled')),
  idempotency_key text not null,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (workspace_id, objective_id, strategy_id) references strategies (workspace_id, objective_id, id),
  foreign key (workspace_id, strategy_id, authorization_id) references authorizations (workspace_id, strategy_id, id),
  unique (workspace_id, idempotency_key),
  unique (workspace_id, id)
);
create index on executions (workspace_id, status);
create index on executions (strategy_id);
create trigger executions_no_delete before delete on executions for each row execute function reject_delete();

create table execution_operations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  execution_id uuid not null,
  wallet_id uuid not null,
  network network_id not null,
  sequence integer not null check (sequence >= 0),
  kind text not null check (kind in ('local-swap', 'settlement-transfer', 'cross-chain-transfer')),
  asset_id text not null,
  amount base_units not null check (amount > 0),
  fee_asset_id text,
  fee_amount base_units,
  idempotency_key text not null,
  transaction_id text,
  status text not null default 'pending' check (status in ('pending', 'submitted', 'confirmed', 'failed')),
  submitted_at timestamptz,
  confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (workspace_id, execution_id) references executions (workspace_id, id),
  foreign key (workspace_id, wallet_id, network) references wallets (workspace_id, id, network),
  foreign key (network, asset_id) references assets,
  foreign key (network, fee_asset_id) references assets,
  check ((fee_asset_id is null) = (fee_amount is null)),
  check (status not in ('submitted', 'confirmed') or transaction_id is not null),
  unique (execution_id, sequence),
  unique (workspace_id, idempotency_key),
  unique (network, transaction_id)
);
create trigger execution_operations_no_delete before delete on execution_operations
  for each row execute function reject_delete();

-- Each row is one tranche of capital in exactly one state, so reserved, committed, in-flight and finalized
-- capital can never be counted twice. State changes update the row instead of inserting a new one.
create table capital_allocations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  wallet_id uuid not null,
  network network_id not null,
  asset_id text not null,
  amount base_units not null check (amount > 0),
  state text not null check (state in ('reserved', 'committed', 'in_flight', 'finalized', 'released')),
  obligation_id uuid,
  objective_id uuid,
  execution_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (workspace_id, wallet_id, network) references wallets (workspace_id, id, network),
  foreign key (network, asset_id) references assets,
  foreign key (workspace_id, obligation_id) references obligations (workspace_id, id),
  foreign key (workspace_id, objective_id) references objectives (workspace_id, id),
  foreign key (workspace_id, execution_id) references executions (workspace_id, id),
  check (num_nonnulls(obligation_id, objective_id, execution_id) > 0),
  check (state in ('reserved', 'released') or execution_id is not null)
);
create index on capital_allocations (wallet_id, asset_id) where state in ('reserved', 'committed', 'in_flight');
create trigger capital_allocations_no_delete before delete on capital_allocations
  for each row execute function reject_delete();

-- Audit and financial memory ---------------------------------------------------------------------------------------

-- Hash-chained per workspace. HCS fields stay null until a real anchor exists; database storage is not immutability.
create table audit_records (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces,
  sequence bigint not null check (sequence > 0),
  objective_id uuid,
  record_type text not null check (record_type in ('objective_definition', 'financial_state_snapshot',
    'evidence_acquisition', 'strategy_selection', 'independent_verification', 'financial_authorization',
    'execution_result', 'recovery_decision', 'final_settlement', 'post_execution_evaluation')),
  payload jsonb not null,
  previous_hash text check (previous_hash ~ '^[0-9a-f]{64}$'),
  record_hash text not null check (record_hash ~ '^[0-9a-f]{64}$'),
  hcs_topic_id text check (hcs_topic_id ~ '^\d+\.\d+\.\d+$'),
  hcs_sequence_number bigint check (hcs_sequence_number > 0),
  hcs_consensus_timestamp text check (hcs_consensus_timestamp ~ '^\d+\.\d{9}$'),
  anchored_at timestamptz,
  verified_at timestamptz,
  created_at timestamptz not null,
  foreign key (workspace_id, objective_id) references objectives (workspace_id, id),
  check ((sequence = 1) = (previous_hash is null)),
  check (num_nulls(hcs_topic_id, hcs_sequence_number, hcs_consensus_timestamp, anchored_at) in (0, 4)),
  check (verified_at is null or anchored_at is not null),
  unique (workspace_id, sequence),
  unique (hcs_topic_id, hcs_sequence_number)
);
create index on audit_records (objective_id);
create trigger audit_records_append_only before update or delete on audit_records
  for each row execute function append_only('hcs_topic_id', 'hcs_sequence_number', 'hcs_consensus_timestamp', 'anchored_at', 'verified_at');

create table agent_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces,
  objective_id uuid,
  stage text not null
    check (stage in ('anticipate', 'investigate', 'construct', 'challenge', 'verify', 'execute', 'recover', 'evaluate')),
  event_type text not null,
  entity_type text check (entity_type in ('objective', 'strategy', 'evidence', 'simulation', 'authorization', 'execution', 'operation')),
  entity_id uuid,
  detail jsonb not null default '{}' check (jsonb_typeof(detail) = 'object'),
  occurred_at timestamptz not null default now(),
  foreign key (workspace_id, objective_id) references objectives (workspace_id, id),
  check ((entity_type is null) = (entity_id is null))
);
create index on agent_events (workspace_id, occurred_at desc);
create trigger agent_events_append_only before update or delete on agent_events
  for each row execute function append_only();

-- Verified outcomes used for calibration: estimates beside what was actually observed.
create table financial_observations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  kind text not null check (kind in ('execution_cost', 'delivery_time', 'settlement_outcome', 'evidence_reliability', 'model_calibration')),
  execution_id uuid,
  provider_id uuid,
  network network_id,
  asset_id text,
  estimated_amount base_units,
  observed_amount base_units,
  estimated_seconds integer check (estimated_seconds >= 0),
  observed_seconds integer check (observed_seconds >= 0),
  detail jsonb not null default '{}' check (jsonb_typeof(detail) = 'object'),
  observed_at timestamptz not null,
  created_at timestamptz not null default now(),
  foreign key (workspace_id, execution_id) references executions (workspace_id, id),
  foreign key (workspace_id, provider_id) references evidence_providers (workspace_id, id),
  foreign key (network, asset_id) references assets,
  check (kind in ('evidence_reliability', 'model_calibration') or execution_id is not null),
  check (num_nulls(estimated_amount, observed_amount) = 2 or asset_id is not null)
);
create index on financial_observations (workspace_id, kind, observed_at desc);
create trigger financial_observations_append_only before update or delete on financial_observations
  for each row execute function append_only();

-- Safe default: row level security on with no policies, so any non-owner role (e.g. a hosted REST/anon role)
-- sees nothing. The application connects as the schema owner and enforces membership in every query.
do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = current_schema() loop
    execute format('alter table %I enable row level security', t);
  end loop;
end $$;
