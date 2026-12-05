-- Phase 04.05: durable agent runs, leased tasks, per-run ordered events and private Realtime notifications.

create table agent_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces,
  objective_id uuid not null,
  initiated_by uuid not null references users,
  policy_version integer not null check (policy_version > 0),
  objective_revision text not null check (objective_revision ~ '^[0-9a-f]{64}$'),
  stage text not null default 'anticipate'
    check (stage in ('anticipate', 'investigate', 'construct', 'challenge', 'execute', 'recover', 'evaluate', 'improve')),
  status text not null default 'queued' check (status in ('queued', 'running', 'waiting', 'blocked', 'completed', 'failed', 'cancelled')),
  deadline timestamptz not null,
  result jsonb not null default '{}' check (jsonb_typeof(result) = 'object'),
  failure jsonb check (failure is null or jsonb_typeof(failure) = 'object'),
  cancelled_at timestamptz,
  event_count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (workspace_id, objective_id) references objectives (workspace_id, id),
  unique (workspace_id, id),
  check ((status = 'cancelled') = (cancelled_at is not null))
);
-- One active run per objective revision; finished runs are kept as history.
create unique index agent_runs_one_active on agent_runs (objective_id, objective_revision)
  where status in ('queued', 'running', 'waiting', 'blocked');
create index on agent_runs (workspace_id, created_at desc);
create trigger agent_runs_no_delete before delete on agent_runs for each row execute function reject_delete();

-- Leased tasks: a claim increments fence; only the holder of the current fence may record a result.
create table agent_tasks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  run_id uuid not null,
  key text not null check (key ~ '^[a-z][a-z0-9_-]{2,63}$'),
  stage text not null check (stage in ('anticipate', 'investigate', 'construct', 'challenge', 'execute', 'recover', 'evaluate', 'improve')),
  position smallint not null,
  depends_on text[] not null default '{}',
  status text not null default 'pending' check (status in ('pending', 'running', 'completed', 'skipped', 'blocked', 'failed', 'cancelled')),
  attempts integer not null default 0 check (attempts >= 0),
  max_attempts integer not null default 3 check (max_attempts between 1 and 10),
  not_before timestamptz not null default now(),
  lease_expires_at timestamptz,
  fence bigint not null default 0,
  result jsonb check (result is null or jsonb_typeof(result) = 'object'),
  error jsonb check (error is null or jsonb_typeof(error) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (workspace_id, run_id) references agent_runs (workspace_id, id),
  unique (run_id, key),
  check ((status = 'running') = (lease_expires_at is not null))
);
create index on agent_tasks (status, not_before);
create index on agent_tasks (workspace_id);
create trigger agent_tasks_no_delete before delete on agent_tasks for each row execute function reject_delete();

-- Events: 'improve' completes the lifecycle; run_seq is a gap-free, commit-ordered replay cursor per run.
alter table agent_events drop constraint agent_events_stage_check;
alter table agent_events add constraint agent_events_stage_check
  check (stage in ('anticipate', 'investigate', 'construct', 'challenge', 'verify', 'execute', 'recover', 'evaluate', 'improve'));
alter table agent_events add column run_id uuid, add column run_seq integer;
alter table agent_events add constraint agent_events_run_fk foreign key (workspace_id, run_id) references agent_runs (workspace_id, id);
alter table agent_events add constraint agent_events_run_seq check ((run_id is null) = (run_seq is null));
create unique index agent_events_run_cursor on agent_events (run_id, run_seq);

alter table agent_runs enable row level security;
alter table agent_tasks enable row level security;
grant select, insert, update on agent_runs, agent_tasks to axiom_app;
create policy workspace_member on agent_runs to axiom_app
  using (workspace_id in (select axiom_private.member_workspaces()))
  with check (workspace_id in (select axiom_private.member_workspaces()));
create policy workspace_member on agent_tasks to axiom_app
  using (workspace_id in (select axiom_private.member_workspaces()))
  with check (workspace_id in (select axiom_private.member_workspaces()));

-- Atomic claim of the next ready task (dependencies done, backoff elapsed, or lease expired). With a run ID the
-- caller must be a member of its workspace; without one (internal processor, no user context) any run qualifies.
create function axiom_private.claim_agent_task(p_run uuid, p_lease_seconds integer)
returns table (task_id uuid, run_id uuid, workspace_id uuid, initiated_by uuid, task_key text, fence bigint, attempts integer,
  max_attempts integer, recovered boolean)
language sql security definer set search_path = '' as $$
  with candidate as (
    select t.id, t.status as prior from public.agent_tasks t join public.agent_runs r on r.id = t.run_id
    where r.status in ('queued', 'running', 'waiting')
      and ((p_run is null and axiom_private.current_user_id() is null)
        or (t.run_id = p_run and r.workspace_id in (select axiom_private.member_workspaces())))
      and ((t.status = 'pending' and t.not_before <= now()) or (t.status = 'running' and t.lease_expires_at < now()))
      and not exists (select 1 from public.agent_tasks d where d.run_id = t.run_id and d.key = any (t.depends_on)
        and d.status not in ('completed', 'skipped'))
    order by t.not_before, t.position limit 1
    for update of t skip locked
  )
  update public.agent_tasks t set status = 'running', attempts = t.attempts + 1, fence = t.fence + 1,
    lease_expires_at = now() + make_interval(secs => p_lease_seconds), updated_at = now()
  from candidate c, public.agent_runs r
  where t.id = c.id and r.id = t.run_id
  returning t.id, t.run_id, t.workspace_id, r.initiated_by, t.key, t.fence, t.attempts, t.max_attempts, c.prior = 'running'
$$;

-- Internal only (no user context): used when the initiator lost access, which RLS would otherwise hide.
create function axiom_private.abort_agent_run(p_run uuid, p_code text, p_message text) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.agent_runs;
begin
  update public.agent_runs set status = 'failed', event_count = event_count + 1, updated_at = now(),
    failure = jsonb_build_object('code', p_code, 'message', p_message, 'retryable', false)
  where id = p_run and status in ('queued', 'running', 'waiting', 'blocked') and axiom_private.current_user_id() is null
  returning * into r;
  if found then
    update public.agent_tasks set status = 'cancelled', fence = fence + 1, lease_expires_at = null, updated_at = now()
    where agent_tasks.run_id = p_run and status in ('pending', 'running', 'blocked');
    insert into public.agent_events (workspace_id, objective_id, run_id, run_seq, stage, event_type, detail)
    values (r.workspace_id, r.objective_id, r.id, r.event_count, r.stage, 'run_failed',
      jsonb_build_object('status', 'failed', 'code', p_code, 'message', p_message));
  end if;
end $$;

-- Deadlines bind even when no task is claimable (blocked or waiting runs). Null expires all overdue runs.
create function axiom_private.expire_agent_runs(p_run uuid) returns integer
language plpgsql security definer set search_path = '' as $$
declare r record; n integer := 0;
begin
  for r in select id from public.agent_runs where (p_run is null or id = p_run) and deadline <= now()
    and status in ('queued', 'running', 'waiting', 'blocked') for update skip locked loop
    perform axiom_private.abort_agent_run(r.id, 'deadline_passed', 'Objective deadline passed.');
    n := n + 1;
  end loop;
  return n;
end $$;

revoke all on function axiom_private.claim_agent_task(uuid, integer), axiom_private.abort_agent_run(uuid, text, text),
  axiom_private.expire_agent_runs(uuid) from public;
grant execute on function axiom_private.claim_agent_task(uuid, integer), axiom_private.abort_agent_run(uuid, text, text),
  axiom_private.expire_agent_runs(uuid) to axiom_app;

-- Realtime: committed run events notify private topics run:<id> and workspace:<id>. The payload is a cursor only;
-- clients fetch details through the authenticated API. Delivery is best-effort and never blocks persistence.
create function axiom_private.broadcast_agent_event() returns trigger
language plpgsql security definer set search_path = '' as $$
declare payload jsonb := jsonb_build_object('runId', new.run_id, 'seq', new.run_seq, 'eventType', new.event_type, 'stage', new.stage);
begin
  begin
    perform realtime.send(payload, 'agent_event', 'run:' || new.run_id, true);
    perform realtime.send(payload, 'agent_event', 'workspace:' || new.workspace_id, true);
  exception when others then null;
  end;
  return null;
end $$;
revoke all on function axiom_private.broadcast_agent_event() from public;
create trigger agent_events_broadcast after insert on agent_events for each row when (new.run_id is not null)
  execute function axiom_private.broadcast_agent_event();

-- Subscribers must be members of the topic's workspace, resolved from the Supabase user in the Realtime JWT.
create function axiom_private.can_receive_topic(topic text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare ws uuid;
begin
  if topic ~ '^workspace:[0-9a-f-]{36}$' then ws := substr(topic, 11)::uuid;
  elsif topic ~ '^run:[0-9a-f-]{36}$' then select r.workspace_id into ws from public.agent_runs r where r.id = substr(topic, 5)::uuid;
  else return false;
  end if;
  return exists (select 1 from public.workspace_members m join public.users u on u.id = m.user_id
    where m.workspace_id = ws and u.identity_ref = 'supabase:' || auth.uid()::text);
end $$;
revoke all on function axiom_private.can_receive_topic(text) from public;

do $$
begin
  if exists (select from pg_namespace where nspname = 'realtime') and exists (select from pg_roles where rolname = 'authenticated') then
    grant usage on schema axiom_private to authenticated;
    grant execute on function axiom_private.can_receive_topic(text) to authenticated;
    -- Receive only: no insert policy exists, so clients can never publish or impersonate agent events.
    create policy axiom_members_receive_agent_events on realtime.messages for select to authenticated
      using (realtime.messages.extension = 'broadcast' and axiom_private.can_receive_topic((select realtime.topic())));
  end if;
end $$;
