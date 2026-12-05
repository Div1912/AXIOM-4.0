-- Restricted runtime role, row level security and Data API lockdown.
-- The migration role owns the schema; the application connects as axiom_app, which is subject to RLS.
-- LOGIN and PASSWORD for axiom_app are set by an administrator outside migrations (see README).

do $$
begin
  if not exists (select from pg_roles where rolname = 'axiom_app') then
    create role axiom_app nologin noinherit;
  end if;
end $$;
alter role axiom_app set statement_timeout = '10s';
alter role axiom_app set idle_in_transaction_session_timeout = '15s';

-- Helpers live outside the API-exposed public schema. The request user is set per transaction by the server.
create schema axiom_private;
revoke all on schema axiom_private from public;
grant usage on schema axiom_private to axiom_app;

create function axiom_private.current_user_id() returns uuid language sql stable
  return nullif(current_setting('axiom.user_id', true), '')::uuid;

-- SECURITY DEFINER avoids recursive RLS on workspace_members; search_path is pinned.
create function axiom_private.member_workspaces() returns setof uuid language sql stable security definer set search_path = ''
  as $$ select workspace_id from public.workspace_members where user_id = axiom_private.current_user_id() $$;

create function axiom_private.ensure_user(ref text) returns uuid language sql security definer set search_path = ''
  as $$ insert into public.users (identity_ref) values (ref)
        on conflict (identity_ref) do update set identity_ref = excluded.identity_ref returning id $$;

revoke all on all functions in schema axiom_private from public;
grant execute on all functions in schema axiom_private to axiom_app;
revoke all on all functions in schema public from public;
grant execute on all functions in schema public to axiom_app;

-- Least privilege: no deletes anywhere, no updates to immutable history, reference data read-only.
grant usage on schema public to axiom_app;
grant select, insert, update on all tables in schema public to axiom_app;
revoke insert, update on assets, schema_migrations, users from axiom_app;
revoke update on financial_policies, asset_snapshots, simulations, agent_events, financial_observations from axiom_app;

create policy read_reference on assets for select to axiom_app using (true);
create policy read_reference on schema_migrations for select to axiom_app using (true);
create policy own_user on users for select to axiom_app using (id = axiom_private.current_user_id());
create policy member_or_owner on workspaces to axiom_app
  using (owner_id = axiom_private.current_user_id() or id in (select axiom_private.member_workspaces()))
  with check (owner_id = axiom_private.current_user_id());
create policy member_read on workspace_members for select to axiom_app
  using (workspace_id in (select axiom_private.member_workspaces()));
create policy owner_manage on workspace_members for insert to axiom_app
  with check (workspace_id in (select id from public.workspaces where owner_id = axiom_private.current_user_id()));

do $$
declare t text;
begin
  for t in
    select c.table_name from information_schema.columns c
    join information_schema.tables i on i.table_schema = c.table_schema and i.table_name = c.table_name
    where c.table_schema = 'public' and c.column_name = 'workspace_id' and i.table_type = 'BASE TABLE'
      and c.table_name <> 'workspace_members'
  loop
    execute format(
      'create policy workspace_member on public.%I to axiom_app
         using (workspace_id in (select axiom_private.member_workspaces()))
         with check (workspace_id in (select axiom_private.member_workspaces()))', t);
  end loop;
end $$;

-- Supabase grants API roles full access to new public tables by default; AXIOM data is never served by the Data API.
do $$
declare r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select from pg_roles where rolname = r) then
      execute format('revoke all on all tables in schema public from %I', r);
      execute format('revoke all on all functions in schema public from %I', r);
      execute format('alter default privileges in schema public revoke all on tables from %I', r);
      execute format('alter default privileges in schema public revoke all on functions from %I', r);
    end if;
  end loop;
end $$;

-- Observations cannot be future-dated to stay "fresh" past the reservation freshness window.
alter table asset_snapshots add constraint asset_snapshots_not_future check (observed_at <= created_at + interval '1 minute');
