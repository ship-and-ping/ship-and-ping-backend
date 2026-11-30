alter function public.incident_prompt_context(uuid) rename to incident_context_before_peak;
alter function public.incident_context_before_peak(uuid) set schema private;
revoke all on function private.incident_context_before_peak(uuid) from public,anon,authenticated,service_role;

create function public.incident_prompt_context(incident_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  -- The existing RPC checks the owner before reading the incident.
  context jsonb := private.incident_context_before_peak(incident_id);
  issue public.incidents;
  onset timestamptz;
  stop_at timestamptz;
  peak jsonb;
begin
  select * into strict issue from public.incidents where id=incident_id;
  if issue.metric_at_open->>'slow_rule' is distinct from 'saturation' then return context; end if;
  -- Without a recorded onset, saturation itself establishes two preceding event minutes.
  onset := coalesce(issue.first_slow_bucket,issue.first_failure_at,
    date_trunc('minute',issue.opened_at)-interval '2 minutes');
  stop_at := least(now(),issue.closed_at,issue.opened_at+interval '2 minutes');

  with flow as (
    select r.feature_id,r.version,date_trunc('minute',r.stamp) minute_at,
      sum(r.completed::bigint+r.interrupted) n
    from private.request_flow_seconds r join public.features f on f.id=r.feature_id
    where f.app_id=issue.app_id and r.stamp between onset and stop_at
    group by 1,2,3
  ), retained as (
    -- Queue measurements outlive the second-level flow. Use them as request
    -- counts only where every request in that feature/version bucket was measured.
    select q.feature_id,q.version,q.minute_at,q.samples n from private.queue_minutes q
    join public.stats_5m s using (app_id,feature_id,version,bucket)
    join public.feature_timing_5m timing using (app_id,feature_id,version,bucket)
    where q.app_id=issue.app_id and q.minute_at>=onset
      and q.minute_at+interval '1 minute'<=stop_at and timing.queue_count=s.total
  ), observed as (
    select feature_id,version,minute_at,max(n) n from (
      select * from flow union all select * from retained
    ) sources group by 1,2,3
  ), minutes as (
    select minute_at,sum(n) app_count,coalesce(sum(n) filter(where feature_id=issue.feature_id),0) feature_count
    from observed group by minute_at having sum(n)>0
  )
  select jsonb_build_object('rpm_bucket',minute_at,'incident_rpm',app_count,'feature_rpm',feature_count)
    into peak from minutes order by app_count desc,minute_at limit 1;
  return context || coalesce(peak,'{}'::jsonb);
end $$;
revoke all on function public.incident_prompt_context(uuid) from public,anon,authenticated,service_role;
grant execute on function public.incident_prompt_context(uuid) to authenticated;
