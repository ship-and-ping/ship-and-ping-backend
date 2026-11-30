-- The busiest stretch around detection, counted from completed requests.
-- stats_5m is the source of the usual rate and outlives the second-level flow,
-- so a reading taken hours later equals one taken during the incident.
create or replace function public.incident_prompt_context(incident_id uuid) returns jsonb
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
  ), measured as (
    -- Only requests with queue timing are counted here, never more than completed.
    select q.feature_id,q.version,q.minute_at,q.samples n from private.queue_minutes q
    where q.app_id=issue.app_id and q.minute_at>=date_trunc('minute',onset) and q.minute_at<stop_at
  ), observed as (
    select feature_id,version,minute_at,max(n) n,coalesce(max(n) filter(where exact),0) flow_n from (
      select *,true exact from flow union all select *,false from measured
    ) sources group by 1,2,3
  ), minutes as (
    -- A minute is exact while every second of it is inside the window and the retained flow.
    select minute_at start_at,1 span,sum(n)::numeric rate,
      coalesce(sum(n) filter(where feature_id=issue.feature_id),0)::numeric feature_rate,
      not (sum(flow_n)=sum(n) and minute_at>=onset and minute_at+interval '1 minute'<=stop_at
        and minute_at>=now()-interval '12 minutes') is_floor
    from observed group by minute_at
  ), buckets as (
    -- A bucket still being filled is divided by its elapsed minutes.
    select s.bucket,5,sum(s.total)/width.minutes,
      coalesce(sum(s.total) filter(where s.feature_id=issue.feature_id),0)/width.minutes,
      s.bucket+interval '5 minutes'>now()
    from public.stats_5m s
    cross join lateral (select least(5,greatest(1,extract(epoch from now()-s.bucket)/60))::numeric minutes) width
    where s.app_id=issue.app_id and s.bucket>=date_bin('5 minutes',onset,'epoch') and s.bucket<stop_at
    group by s.bucket,width.minutes
  )
  select jsonb_build_object('rpm_bucket',start_at,'rpm_span',span,'rpm_floor',is_floor,
      'incident_rpm',round(rate,2),'feature_rpm',round(feature_rate,2))
    into peak from (select * from minutes union all select * from buckets) spans
    where rate>0 order by rate desc,span desc,start_at limit 1;
  return context || coalesce(peak,'{}'::jsonb);
end $$;
revoke all on function public.incident_prompt_context(uuid) from public,anon,authenticated,service_role;
grant execute on function public.incident_prompt_context(uuid) to authenticated;
