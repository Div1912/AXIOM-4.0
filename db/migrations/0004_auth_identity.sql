-- Phase 04.03: Supabase Auth identity mapping, Hedera wallet ownership challenges, and ownership hardening.

-- Read-mostly and race-safe: repeated or concurrent first requests for one identity return the same user.
create or replace function axiom_private.ensure_user(ref text) returns uuid language plpgsql security definer set search_path = ''
as $$
declare uid uuid;
begin
  select id into uid from public.users where identity_ref = ref;
  if uid is null then
    insert into public.users (identity_ref) values (ref)
      on conflict (identity_ref) do update set identity_ref = excluded.identity_ref returning id into uid;
  end if;
  return uid;
end $$;

-- Members could rewrite workspaces.owner_id (the update policy only checked the new value) and so take ownership.
-- Ownership, environment and network are now immutable; memberships cannot be edited by anyone at runtime.
revoke update on workspaces, workspace_members from axiom_app;
grant update (name, settlement_asset, display_currency, updated_at) on workspaces to axiom_app;

-- Single-use, short-lived challenges bound to one user, network and account. Rows are never deleted (audit trail).
create table wallet_challenges (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users,
  network network_id not null check (network like 'hedera-%'),
  account_id text not null check (account_id ~ '^\d+\.\d+\.\d+$'),
  message text not null,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now(),
  check (expires_at <= created_at + interval '10 minutes')
);
create index on wallet_challenges (user_id, created_at);

-- Public identity only. A verified wallet proves key ownership; it never grants spending authority.
create table verified_wallets (
  network network_id not null check (network like 'hedera-%'),
  account_id text not null check (account_id ~ '^\d+\.\d+\.\d+$'),
  user_id uuid not null references users,
  key_type text not null check (key_type in ('ED25519', 'ECDSA_SECP256K1')),
  public_key text not null check (public_key ~ '^[0-9a-f]{64,66}$'),
  verified_at timestamptz not null default now(),
  primary key (network, account_id)
);
create index on verified_wallets (user_id);

alter table wallet_challenges enable row level security;
alter table verified_wallets enable row level security;
grant select, insert on wallet_challenges, verified_wallets to axiom_app;
grant update (consumed_at) on wallet_challenges to axiom_app;
grant update (key_type, public_key, verified_at) on verified_wallets to axiom_app;
create policy own_challenge on wallet_challenges to axiom_app
  using (user_id = axiom_private.current_user_id()) with check (user_id = axiom_private.current_user_id());
create policy own_wallet on verified_wallets to axiom_app
  using (user_id = axiom_private.current_user_id()) with check (user_id = axiom_private.current_user_id());
