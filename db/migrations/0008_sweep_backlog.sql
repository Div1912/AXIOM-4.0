-- Phase 04.06 fix: the sweep backlog counts only tasks a sweep could claim now (dependencies finished), matching
-- claim_agent_task, so tasks_deferred and next_eligible_at are never inflated by dependency-blocked tasks.
create or replace function axiom_private.sweep_backlog() returns table (due_tasks integer, next_task_at timestamptz, next_check_at timestamptz)
language sql stable security definer set search_path = '' as $$
  with ready as (
    select t.status, t.not_before, t.lease_expires_at from public.agent_tasks t join public.agent_runs r on r.id = t.run_id
    where r.status in ('queued', 'running', 'waiting') and t.status in ('pending', 'running')
      and not exists (select 1 from public.agent_tasks d where d.run_id = t.run_id and d.key = any (t.depends_on)
        and d.status not in ('completed', 'skipped'))
  )
  select
    (select count(*)::int from ready where (status = 'pending' and not_before <= now()) or (status = 'running' and lease_expires_at < now())),
    (select min(not_before) from ready where status = 'pending' and not_before > now()),
    (select min(m.next_check_at) from public.workspace_monitoring m where m.enabled)
  where axiom_private.current_user_id() is null
$$;
