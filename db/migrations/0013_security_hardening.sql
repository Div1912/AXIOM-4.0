-- Phase 09 Group 4: Security hardening (HMAC scheduler dispatch, atomic replay log,
-- RLS sweep helper, expire_agent_runs tenant isolation, asset_snapshots.detail, obligations.priority).

alter table public.asset_snapshots
  add column if not exists detail jsonb not null default '{}'::jsonb;

alter table public.obligations
  add column if not exists priority integer not null default 50;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'obligations_priority_range'
      and conrelid = 'public.obligations'::regclass
  ) then
    alter table public.obligations
      add constraint obligations_priority_range check (priority >= 1 and priority <= 100);
  end if;
end $$;

create index if not exists obligations_priority_deadline_idx
  on public.obligations (workspace_id, priority desc, deadline asc)
  where status = 'active';

alter table public.scheduler_state
  add column if not exists dispatch_expires_at timestamptz,
  add column if not exists dispatch_consumed_at timestamptz,
  add column if not exists dispatch_signature_hash text;

create table if not exists public.scheduler_dispatch_replay (
  dispatch_id uuid primary key,
  signature_hash text not null unique,
  expires_at timestamptz not null,
  consumed_at timestamptz not null default now()
);

alter table public.scheduler_dispatch_replay enable row level security;
revoke all on table public.scheduler_dispatch_replay from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on table public.scheduler_dispatch_replay from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on table public.scheduler_dispatch_replay from authenticated;
  end if;
end $$;
grant select, insert, delete on table public.scheduler_dispatch_replay to axiom_app;

create policy internal_scheduler_replay on public.scheduler_dispatch_replay to axiom_app
  using (
    axiom_private.current_user_id() is null
    and nullif(current_setting('axiom.scheduler_auth', true), '') = 'sweep'
  )
  with check (
    axiom_private.current_user_id() is null
    and nullif(current_setting('axiom.scheduler_auth', true), '') = 'sweep'
  );

-- Null axiom.user_id alone must not grant privileged scheduler access under axiom_app.
create or replace function axiom_private.is_authorized_scheduler_ctx() returns boolean
language sql stable set search_path = '' as $$
  select axiom_private.current_user_id() is null
    and (
      current_user <> 'axiom_app'
      or nullif(pg_catalog.current_setting('axiom.scheduler_auth', true), '') = 'sweep'
    )
$$;

drop policy if exists internal_only on public.scheduler_state;
create policy internal_only on public.scheduler_state to axiom_app
  using (axiom_private.is_authorized_scheduler_ctx())
  with check (axiom_private.is_authorized_scheduler_ctx());

-- Pure SQL RFC 2104 HMAC-SHA256 over PostgreSQL built-in sha256(bytea) (zero extension requirement).
create or replace function axiom_private.hmac_sha256(p_key bytea, p_msg bytea) returns bytea
language plpgsql immutable security definer set search_path = '' as $$
declare
  k bytea;
  i integer;
  b integer;
  ipad bytea := ''::bytea;
  opad bytea := ''::bytea;
begin
  if octet_length(p_key) > 64 then
    k := pg_catalog.sha256(p_key);
  else
    k := p_key;
  end if;
  for i in 0..63 loop
    if i < octet_length(k) then
      b := get_byte(k, i);
    else
      b := 0;
    end if;
    ipad := ipad || set_byte(E'\\x00'::bytea, 0, b # 54); -- 0x36
    opad := opad || set_byte(E'\\x00'::bytea, 0, b # 92); -- 0x5c
  end loop;
  return pg_catalog.sha256(opad || pg_catalog.sha256(ipad || p_msg));
end $$;

revoke all on function axiom_private.hmac_sha256(bytea, bytea) from public, axiom_app;

-- Replace plaintext CRON bearer header with short-lived HMAC-SHA256 signed request headers.
create or replace function axiom_private.dispatch_sweep() returns void
language plpgsql security definer set search_path = '' as $$
declare
  s public.scheduler_state;
  url text;
  secret text;
  dispatch uuid := gen_random_uuid();
  ts bigint := floor(extract(epoch from now()))::bigint;
  expires_at timestamptz := now() + interval '120 seconds';
  req_path text := '/api/agent/process';
  sig_input text;
  sig text;
  sig_hash text;
  previous record;
begin
  select * into s from public.scheduler_state where name = 'sweep' for update;
  if s.lease_until > now() then
    update public.scheduler_state set overlaps_prevented = overlaps_prevented + 1 where name = 'sweep';
    return;
  end if;
  if s.dispatch_request_id is not null then
    begin
      select status_code, error_msg into previous from net._http_response where id = s.dispatch_request_id;
      if found then
        update public.scheduler_state
        set last_http_status = previous.status_code,
            last_error = coalesce(previous.error_msg, case when previous.status_code >= 400 then 'Sweep returned HTTP ' || previous.status_code end)
        where name = 'sweep';
      end if;
    exception when others then null;
    end;
  end if;

  select decrypted_secret into url from vault.decrypted_secrets where name = 'axiom_app_url';
  select decrypted_secret into secret from vault.decrypted_secrets where name = 'axiom_cron_secret';
  if url is null or secret is null then
    update public.scheduler_state set last_dispatched_at = now(), last_error = 'Scheduler secrets are not configured.' where name = 'sweep';
    return;
  end if;

  sig_input := 'v1.' || ts::text || '.' || dispatch::text || '.' || req_path;
  sig := encode(axiom_private.hmac_sha256(convert_to(secret, 'UTF8'), convert_to(sig_input, 'UTF8')), 'hex');
  sig_hash := encode(pg_catalog.sha256(convert_to(sig, 'UTF8')), 'hex');

  update public.scheduler_state
  set dispatch_id = dispatch,
      dispatch_expires_at = expires_at,
      dispatch_consumed_at = null,
      dispatch_signature_hash = sig_hash,
      last_dispatched_at = now(),
      dispatch_request_id = net.http_post(
        url := rtrim(url, '/') || req_path,
        body := jsonb_build_object('dispatchId', dispatch),
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'X-Axiom-Dispatch-Id', dispatch::text,
          'X-Axiom-Timestamp', ts::text,
          'X-Axiom-Path', req_path,
          'X-Axiom-Signature', sig
        ),
        timeout_milliseconds := 20000
      )
  where name = 'sweep';
end $$;

revoke all on function axiom_private.dispatch_sweep() from public, axiom_app;

-- Hardened monitoring & execution sweep helpers gated by is_authorized_scheduler_ctx().
create or replace function axiom_private.claim_monitoring(p_limit integer)
returns table (workspace_id uuid, enabled_by uuid)
language sql security definer set search_path = '' as $$
  with due as (
    select m.workspace_id from public.workspace_monitoring m
    where m.enabled and m.next_check_at <= now() and axiom_private.is_authorized_scheduler_ctx()
    order by m.next_check_at limit p_limit for update skip locked
  )
  update public.workspace_monitoring m set next_check_at = now() + make_interval(mins => m.interval_minutes)
  from due where m.workspace_id = due.workspace_id returning m.workspace_id, m.enabled_by
$$;

create or replace function axiom_private.suspend_monitoring(p_workspace uuid, p_error text) returns void
language sql security definer set search_path = '' as $$
  update public.workspace_monitoring
  set enabled = false, last_error = p_error, last_checked_at = now(), updated_at = now()
  where workspace_id = p_workspace and axiom_private.is_authorized_scheduler_ctx()
$$;

create or replace function axiom_private.sweep_backlog()
returns table (due_tasks integer, next_task_at timestamptz, next_check_at timestamptz)
language sql stable security definer set search_path = '' as $$
  with ready as (
    select t.status, t.not_before, t.lease_expires_at
    from public.agent_tasks t
    join public.agent_runs r on r.id = t.run_id
    where r.status in ('queued', 'running', 'waiting')
      and t.status in ('pending', 'running')
      and not exists (
        select 1 from public.agent_tasks d
        where d.run_id = t.run_id and d.key = any (t.depends_on)
          and d.status not in ('completed', 'skipped')
      )
  )
  select
    (select count(*)::int from ready where (status = 'pending' and not_before <= now()) or (status = 'running' and lease_expires_at < now())),
    (select min(not_before) from ready where status = 'pending' and not_before > now()),
    (select min(m.next_check_at) from public.workspace_monitoring m where m.enabled)
  where axiom_private.is_authorized_scheduler_ctx()
$$;

-- RLS-safe background active execution plan lookup for authorized sweep context.
create or replace function axiom_private.list_active_execution_plans_for_sweep(
  p_statuses text[],
  p_limit integer
) returns table (
  plan_id uuid,
  workspace_id uuid,
  plan_status text,
  policy_paused boolean,
  actor_user_id uuid
)
language sql stable security definer set search_path = '' as $$
  select p.id as plan_id,
         p.workspace_id,
         p.status as plan_status,
         coalesce((
           select (fp.permissions->>'executionPaused')::boolean
           from public.financial_policies fp
           where fp.workspace_id = p.workspace_id
           order by fp.version desc limit 1
         ), false) as policy_paused,
         coalesce(
           (
             select wm.user_id
             from public.workspace_members wm
             where wm.workspace_id = p.workspace_id
               and wm.role in ('owner', 'operator')
               and wm.user_id <> coalesce(
                 (
                   select a.authorized_by
                   from public.authorizations a
                   where a.workspace_id = p.workspace_id
                     and a.objective_id = p.objective_id
                     and a.revoked_at is null
                   order by a.created_at desc limit 1
                 ),
                 '00000000-0000-0000-0000-000000000000'::uuid
               )
             order by case wm.role when 'operator' then 0 else 1 end, wm.created_at asc
             limit 1
           ),
           nullif(p.payload->>'actorUserId', '')::uuid,
           nullif(p.payload->>'initiatedBy', '')::uuid,
           (
             select r.initiated_by
             from public.agent_runs r
             where r.workspace_id = p.workspace_id and r.objective_id = p.objective_id
             order by r.created_at desc limit 1
           ),
           (
             select wm.user_id
             from public.workspace_members wm
             where wm.workspace_id = p.workspace_id and wm.role in ('owner', 'operator')
             order by case wm.role when 'owner' then 0 else 1 end, wm.created_at asc limit 1
           )
         ) as actor_user_id
  from public.execution_plans p
  where axiom_private.is_authorized_scheduler_ctx()
    and p.status = any(p_statuses)
  order by p.updated_at asc
  limit p_limit
$$;

-- Eliminate cross-workspace overdue count leak under axiom_app user sessions or unauthenticated contexts.
create or replace function axiom_private.expire_agent_runs(p_run uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare r record; n integer := 0;
begin
  if not axiom_private.is_authorized_scheduler_ctx() then
    return 0;
  end if;
  for r in
    select id from public.agent_runs
    where (p_run is null or id = p_run)
      and deadline <= now()
      and status in ('queued', 'running', 'waiting', 'blocked')
    for update skip locked
  loop
    perform axiom_private.abort_agent_run(r.id, 'deadline_passed', 'Objective deadline passed.');
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function axiom_private.record_verified_scheduler_dispatch(
  p_dispatch uuid,
  p_sig_hash text,
  p_expires_at timestamptz
) returns boolean
language plpgsql security definer set search_path = '' as $$
declare inserted uuid;
begin
  if not axiom_private.is_authorized_scheduler_ctx() then
    return false;
  end if;
  delete from public.scheduler_dispatch_replay where expires_at < now() - interval '1 hour';
  insert into public.scheduler_dispatch_replay (dispatch_id, signature_hash, expires_at)
  values (p_dispatch, p_sig_hash, p_expires_at)
  on conflict do nothing
  returning dispatch_id into inserted;
  if inserted is null then
    return false;
  end if;
  update public.scheduler_state
  set dispatch_consumed_at = now()
  where name = 'sweep' and dispatch_id = p_dispatch and dispatch_consumed_at is null;
  return true;
end $$;

revoke all on function
  axiom_private.is_authorized_scheduler_ctx(),
  axiom_private.claim_monitoring(integer),
  axiom_private.suspend_monitoring(uuid, text),
  axiom_private.sweep_backlog(),
  axiom_private.list_active_execution_plans_for_sweep(text[], integer),
  axiom_private.expire_agent_runs(uuid),
  axiom_private.record_verified_scheduler_dispatch(uuid, text, timestamptz)
from public;

grant execute on function
  axiom_private.is_authorized_scheduler_ctx(),
  axiom_private.claim_monitoring(integer),
  axiom_private.suspend_monitoring(uuid, text),
  axiom_private.sweep_backlog(),
  axiom_private.list_active_execution_plans_for_sweep(text[], integer),
  axiom_private.expire_agent_runs(uuid),
  axiom_private.record_verified_scheduler_dispatch(uuid, text, timestamptz)
to axiom_app;
