-- Phase 04.06: classified financial memory, opt-in treasury monitoring with deduplicated conditions, and a Supabase Cron
-- dispatcher. Secret values never appear here: the dispatcher reads them from Vault at run time.

-- Memory classification. Verified execution outcomes require a confirmed on-chain operation of the same execution.
alter table financial_observations
  add column source text not null default 'user' check (source in ('mirror_node', 'rpc', 'execution_receipt', 'evidence_provider', 'user')),
  add column verification text not null default 'unverified' check (verification in ('verified', 'unverified', 'estimate'));
alter table financial_observations alter column source drop default, alter column verification drop default;
create index on financial_observations (workspace_id, observed_at desc);
create index on asset_snapshots (workspace_id, observed_at desc);

create function axiom_private.require_execution_evidence() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.execution_id is not null and new.verification = 'verified' and not exists (select 1 from public.execution_operations o
    where o.execution_id = new.execution_id and o.status = 'confirmed' and o.transaction_id is not null) then
    raise exception 'Verified execution outcomes require a confirmed operation.' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger financial_observations_evidence before insert or update on financial_observations
  for each row execute function axiom_private.require_execution_evidence();

-- Monitoring is opt-in per workspace and runs with the authority of the member who enabled it.
create table workspace_monitoring (
  workspace_id uuid primary key references workspaces,
  enabled boolean not null default false,
  interval_minutes integer not null default 15 check (interval_minutes in (5, 15, 30, 60)),
  enabled_by uuid references users,
  next_check_at timestamptz,
  last_checked_at timestamptz,
  last_succeeded_at timestamptz,
  last_error text,
  updated_at timestamptz not null default now(),
  check (not enabled or (enabled_by is not null and next_check_at is not null))
);

-- One open row per (workspace, kind, subject); unchanged conditions only advance last_observed_at.
create table monitoring_conditions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces,
  objective_id uuid,
  kind text not null check (kind in ('liquidity_shortfall', 'obligation_shortfall', 'obligation_due', 'objective_expired', 'observation_stale',
    'network_unavailable', 'evidence_expired', 'provider_revoked', 'tasks_interrupted', 'execution_paused')),
  subject text not null,
  detail jsonb not null default '{}' check (jsonb_typeof(detail) = 'object'),
  basis jsonb not null default '{}' check (jsonb_typeof(basis) = 'object'),
  first_detected_at timestamptz not null default now(),
  last_observed_at timestamptz not null default now(),
  resolved_at timestamptz,
  foreign key (workspace_id, objective_id) references objectives (workspace_id, id)
);
create unique index monitoring_conditions_open on monitoring_conditions (workspace_id, kind, subject) where resolved_at is null;
create index on monitoring_conditions (workspace_id, last_observed_at desc);
create trigger monitoring_conditions_no_delete before delete on monitoring_conditions for each row execute function reject_delete();

alter table workspace_monitoring enable row level security;
alter table monitoring_conditions enable row level security;
grant select, insert, update on workspace_monitoring, monitoring_conditions to axiom_app;
create policy workspace_member on workspace_monitoring to axiom_app
  using (workspace_id in (select axiom_private.member_workspaces()))
  with check (workspace_id in (select axiom_private.member_workspaces()));
create policy workspace_member on monitoring_conditions to axiom_app
  using (workspace_id in (select axiom_private.member_workspaces()))
  with check (workspace_id in (select axiom_private.member_workspaces()));

-- Operational state of the background sweep; only the internal (no user) context may read or write it.
create table scheduler_state (
  name text primary key,
  dispatch_id uuid,
  last_dispatched_at timestamptz,
  dispatch_request_id bigint,
  last_http_status integer,
  overlaps_prevented integer not null default 0,
  lease_until timestamptz,
  last_started_at timestamptz,
  last_succeeded_at timestamptz,
  last_duration_ms integer,
  tasks_processed integer not null default 0,
  tasks_deferred integer not null default 0,
  failures integer not null default 0,
  next_eligible_at timestamptz,
  last_error text
);
insert into scheduler_state (name) values ('sweep');
alter table scheduler_state enable row level security;
grant select, update on scheduler_state to axiom_app;
create policy internal_only on scheduler_state to axiom_app
  using (axiom_private.current_user_id() is null) with check (axiom_private.current_user_id() is null);

-- Claims due workspaces; advancing next_check_at doubles as the lease, so overlapping sweeps never check twice.
create function axiom_private.claim_monitoring(p_limit integer) returns table (workspace_id uuid, enabled_by uuid)
language sql security definer set search_path = '' as $$
  with due as (
    select m.workspace_id from public.workspace_monitoring m
    where m.enabled and m.next_check_at <= now() and axiom_private.current_user_id() is null
    order by m.next_check_at limit p_limit for update skip locked
  )
  update public.workspace_monitoring m set next_check_at = now() + make_interval(mins => m.interval_minutes)
  from due where m.workspace_id = due.workspace_id returning m.workspace_id, m.enabled_by
$$;

-- Internal only: the enabling member lost write access, so monitoring stops until a current writer re-enables it.
create function axiom_private.suspend_monitoring(p_workspace uuid, p_error text) returns void
language sql security definer set search_path = '' as $$
  update public.workspace_monitoring set enabled = false, last_error = p_error, last_checked_at = now(), updated_at = now()
  where workspace_id = p_workspace and axiom_private.current_user_id() is null
$$;

-- Work still waiting after a bounded sweep, and when the next item becomes eligible.
create function axiom_private.sweep_backlog() returns table (due_tasks integer, next_task_at timestamptz, next_check_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select
    (select count(*)::int from public.agent_tasks t join public.agent_runs r on r.id = t.run_id where r.status in ('queued', 'running', 'waiting')
      and ((t.status = 'pending' and t.not_before <= now()) or (t.status = 'running' and t.lease_expires_at < now()))),
    (select min(t.not_before) from public.agent_tasks t join public.agent_runs r on r.id = t.run_id
      where r.status in ('queued', 'running', 'waiting') and t.status = 'pending'),
    (select min(m.next_check_at) from public.workspace_monitoring m where m.enabled)
  where axiom_private.current_user_id() is null
$$;

revoke all on function axiom_private.claim_monitoring(integer), axiom_private.suspend_monitoring(uuid, text),
  axiom_private.sweep_backlog() from public;
grant execute on function axiom_private.claim_monitoring(integer), axiom_private.suspend_monitoring(uuid, text),
  axiom_private.sweep_backlog() to axiom_app;

-- Run events notify the run topic; every agent event (including monitoring) notifies the workspace topic.
create or replace function axiom_private.broadcast_agent_event() returns trigger
language plpgsql security definer set search_path = '' as $$
declare payload jsonb := jsonb_build_object('runId', new.run_id, 'seq', new.run_seq, 'eventType', new.event_type, 'stage', new.stage);
begin
  begin
    if new.run_id is not null then perform realtime.send(payload, 'agent_event', 'run:' || new.run_id, true); end if;
    perform realtime.send(payload, 'agent_event', 'workspace:' || new.workspace_id, true);
  exception when others then null;
  end;
  return null;
end $$;
drop trigger agent_events_broadcast on agent_events;
create trigger agent_events_broadcast after insert on agent_events for each row execute function axiom_private.broadcast_agent_event();

-- Supabase Cron entry point. Skips while a sweep holds its lease, records the previous HTTP outcome, then posts a
-- dispatch ID (proof of a scheduled invocation) to the app with the bearer secret read from Vault.
create function axiom_private.dispatch_sweep() returns void
language plpgsql security definer set search_path = '' as $$
declare s public.scheduler_state; url text; secret text; dispatch uuid := gen_random_uuid(); previous record;
begin
  select * into s from public.scheduler_state where name = 'sweep' for update;
  if s.lease_until > now() then
    update public.scheduler_state set overlaps_prevented = overlaps_prevented + 1 where name = 'sweep';
    return;
  end if;
  if s.dispatch_request_id is not null then
    select status_code, timed_out, error_msg into previous from net._http_response where id = s.dispatch_request_id;
    if found then
      update public.scheduler_state set last_http_status = previous.status_code,
        last_error = case when previous.status_code between 200 and 299 then last_error
          else coalesce(left(previous.error_msg, 200), 'Sweep returned HTTP ' || coalesce(previous.status_code::text, 'timeout') || '.') end
      where name = 'sweep';
    end if;
  end if;
  select decrypted_secret into url from vault.decrypted_secrets where name = 'axiom_app_url';
  select decrypted_secret into secret from vault.decrypted_secrets where name = 'axiom_cron_secret';
  if url is null or secret is null then
    update public.scheduler_state set last_dispatched_at = now(), last_error = 'Scheduler secrets are not configured.' where name = 'sweep';
    return;
  end if;
  update public.scheduler_state set dispatch_id = dispatch, last_dispatched_at = now(), dispatch_request_id = net.http_post(
    url := rtrim(url, '/') || '/api/agent/process',
    body := jsonb_build_object('dispatchId', dispatch),
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || secret),
    timeout_milliseconds := 20000)
  where name = 'sweep';
end $$;
revoke all on function axiom_private.dispatch_sweep() from public;

do $$
begin
  if exists (select from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
    create extension if not exists pg_net with schema extensions;
  end if;
end $$;
