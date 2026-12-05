-- Phases 05.03-05.08: Unichain/Uniswap assets, USDT0 LayerZero cross-chain transfers, ENS metadata extensions,
-- x402 paid intelligence records, HCS topic/anchor metadata, and agent identity registries (HCS-14 & ERC-8004).

-- Seed verified on-chain tokens required for Unichain sourcing and Hedera USDT0 settlement routes.
insert into assets (network, asset_id, symbol, decimals) values
  ('unichain-mainnet', '0x4200000000000000000000000000000000000006', 'WETH', 18),
  ('unichain-mainnet', '0x9151434b16b9763660705744891fa906f660ecc5', 'USDT0', 6),
  ('hedera-mainnet', '0.0.10282787', 'USDT0', 6)
on conflict (network, asset_id) do nothing;

alter table financial_policies drop constraint financial_policies_allowed_operations_check;
alter table financial_policies add constraint financial_policies_allowed_operations_check
  check (allowed_operations <@ array[
    'balance-read', 'quote-discovery', 'local-swap', 'settlement-transfer',
    'cross-chain-transfer', 'evidence-purchase', 'audit-anchor'
  ]);

alter table authorizations drop constraint authorizations_approved_operations_check;
alter table authorizations add constraint authorizations_approved_operations_check
  check (cardinality(approved_operations) > 0 and approved_operations <@ array[
    'local-swap', 'settlement-transfer', 'cross-chain-transfer', 'uniswap-swap', 'evidence-purchase'
  ]);

alter table execution_operations drop constraint execution_operations_kind_check;
alter table execution_operations add constraint execution_operations_kind_check
  check (kind in ('local-swap', 'settlement-transfer', 'cross-chain-transfer', 'uniswap-swap'));

-- 05.04: Cross-chain transfers via USDT0 / LayerZero OFT & destination Hedera conversion tracking.
create table cross_chain_transfers (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  objective_id uuid not null,
  execution_id uuid,
  operation_id uuid,
  allocation_id uuid,
  protocol text not null check (protocol in ('usdt0-oft-v2')),
  source_network network_id not null,
  destination_network network_id not null,
  source_eid integer not null check (source_eid > 0),
  destination_eid integer not null check (destination_eid > 0),
  source_token text not null,
  destination_token text not null,
  sender_address text not null,
  recipient_address text not null,
  amount_in base_units not null check (amount_in > 0),
  min_amount_out base_units not null check (min_amount_out > 0),
  native_fee_wei base_units not null,
  lz_guid text,
  source_tx_hash text,
  destination_tx_id text,
  status text not null default 'queued' check (status in (
    'queued', 'source_submitted', 'source_confirmed', 'in_flight',
    'destination_confirmed', 'settled', 'reconciliation_required', 'failed', 'cancelled'
  )),
  quote_payload jsonb not null default '{}' check (jsonb_typeof(quote_payload) = 'object'),
  recovery_context jsonb not null default '{}' check (jsonb_typeof(recovery_context) = 'object'),
  source_confirmed_at timestamptz,
  destination_confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (workspace_id, objective_id) references objectives (workspace_id, id),
  foreign key (workspace_id, execution_id) references executions (workspace_id, id)
);
create index on cross_chain_transfers (workspace_id, objective_id, status);
create trigger cross_chain_transfers_no_delete before delete on cross_chain_transfers for each row execute function reject_delete();

-- 05.05: ENS provider resolution metadata & revocation reasons.
alter table evidence_providers
  add column ens_metadata jsonb not null default '{}' check (jsonb_typeof(ens_metadata) = 'object'),
  add column payment_destination text check (payment_destination is null or payment_destination ~ '^0x[0-9a-f]{40}$'),
  add column payment_network text,
  add column supported_standards text[] not null default '{}',
  add column revocation_reason text;

-- 05.05 / 05.06: Signed evidence envelope & structured payload columns (immutable once written).
alter table evidence_records
  add column payload jsonb check (payload is null or jsonb_typeof(payload) = 'object'),
  add column provider_signature text,
  add column signer_address text check (signer_address is null or signer_address ~ '^0x[0-9a-f]{40}$'),
  add column schema_version text;

-- 05.06: x402 intelligence payments with explicit authorization, nonce & uncertain-outcome fail-closed state.
create table x402_payments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  provider_id uuid not null,
  objective_id uuid,
  evidence_id uuid,
  authorization_id uuid,
  endpoint text not null check (endpoint ~ '^https://'),
  scheme text not null check (scheme in ('exact', 'upto')),
  network text not null,
  asset text not null,
  amount base_units not null check (amount > 0),
  pay_to text not null,
  nonce text not null,
  idempotency_key text not null,
  facilitator_url text,
  requirements jsonb not null default '{}' check (jsonb_typeof(requirements) = 'object'),
  payment_payload jsonb,
  payment_response jsonb,
  tx_hash text,
  status text not null default 'authorized' check (status in (
    'authorized', 'verifying', 'verified', 'settling', 'settled', 'uncertain', 'failed', 'cancelled'
  )),
  error text,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (workspace_id, provider_id) references evidence_providers (workspace_id, id),
  foreign key (workspace_id, objective_id) references objectives (workspace_id, id),
  foreign key (workspace_id, evidence_id) references evidence_records (workspace_id, id),
  unique (workspace_id, nonce),
  unique (workspace_id, idempotency_key)
);
create index on x402_payments (workspace_id, objective_id, status);
create trigger x402_payments_no_delete before delete on x402_payments for each row execute function reject_delete();

-- 05.07: HCS topic configuration and per-record anchor transaction / Mirror verification evidence.
create table hcs_topics (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces,
  network network_id not null check (network like 'hedera-%'),
  topic_id text not null check (topic_id ~ '^\d+\.\d+\.\d+$'),
  memo text not null default '',
  submit_key_required boolean not null default false,
  created_tx_id text,
  verified_at timestamptz,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, network, topic_id)
);
create trigger hcs_topics_no_delete before delete on hcs_topics for each row execute function reject_delete();

alter table audit_records
  add column hcs_transaction_id text,
  add column hcs_anchor_verification jsonb check (hcs_anchor_verification is null or jsonb_typeof(hcs_anchor_verification) = 'object'),
  add constraint audit_records_hcs_tx_requires_anchor check (hcs_transaction_id is null or anchored_at is not null);

drop trigger audit_records_append_only on audit_records;
create trigger audit_records_append_only before update or delete on audit_records
  for each row execute function append_only(
    'hcs_topic_id', 'hcs_sequence_number', 'hcs_consensus_timestamp',
    'anchored_at', 'verified_at', 'hcs_transaction_id', 'hcs_anchor_verification'
  );

-- 05.08: Persistent AXIOM agent identity (HCS-14 UAID + optional verified HCS/ERC-8004 references).
create table agent_identities (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces,
  environment environment_id not null,
  controller_user_id uuid not null references users,
  controller_account text not null,
  hcs14_uaid text not null,
  did text not null,
  display_name text not null check (length(trim(display_name)) between 2 and 120),
  capability_manifest jsonb not null check (jsonb_typeof(capability_manifest) = 'object'),
  manifest_hash text not null check (manifest_hash ~ '^[0-9a-f]{64}$'),
  capability_claims jsonb not null default '[]' check (jsonb_typeof(capability_claims) = 'array'),
  status text not null default 'active' check (status in ('active', 'rotated', 'revoked')),
  registration_state text not null default 'local_only' check (registration_state in ('local_only', 'hcs_anchored', 'erc8004_registered')),
  hcs_topic_id text check (hcs_topic_id is null or hcs_topic_id ~ '^\d+\.\d+\.\d+$'),
  hcs_sequence_number bigint check (hcs_sequence_number is null or hcs_sequence_number > 0),
  hcs_consensus_timestamp text,
  hcs_transaction_id text,
  erc8004_chain_id integer,
  erc8004_registry text,
  erc8004_agent_id text,
  erc8004_tx_hash text,
  rotated_from_id uuid references agent_identities (id),
  revoked_at timestamptz,
  revocation_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, hcs14_uaid)
);
create index on agent_identities (workspace_id, status, created_at desc);
create trigger agent_identities_no_delete before delete on agent_identities for each row execute function reject_delete();

-- Strict RLS & least-privilege grants matching existing workspace isolation rules.
alter table cross_chain_transfers enable row level security;
alter table x402_payments enable row level security;
alter table hcs_topics enable row level security;
alter table agent_identities enable row level security;

grant select, insert, update on cross_chain_transfers, x402_payments, hcs_topics, agent_identities to axiom_app;

create policy workspace_member on cross_chain_transfers to axiom_app
  using (workspace_id in (select axiom_private.member_workspaces()))
  with check (workspace_id in (select axiom_private.member_workspaces()));
create policy workspace_member on x402_payments to axiom_app
  using (workspace_id in (select axiom_private.member_workspaces()))
  with check (workspace_id in (select axiom_private.member_workspaces()));
create policy workspace_member on hcs_topics to axiom_app
  using (workspace_id in (select axiom_private.member_workspaces()))
  with check (workspace_id in (select axiom_private.member_workspaces()));
create policy workspace_member on agent_identities to axiom_app
  using (workspace_id in (select axiom_private.member_workspaces()))
  with check (workspace_id in (select axiom_private.member_workspaces()));
