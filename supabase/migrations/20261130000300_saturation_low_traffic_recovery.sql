-- After the load ends a feature can return to fewer than 30 requests per
-- minute, which the measured rule never sees. Accept two completed minutes of
-- calm server samples on one release instead, provided requests still complete.
create or replace function private.saturation_recovery_version(issue public.incidents) returns text
language sql stable set search_path='' as $$
 with recent as (
  select m.*,private.minute_saturated(m.cpu,m.wait_ms,m.total_ms,m.samples,(issue.metric_at_open->>'baseline_p50')::numeric) saturated
  from private.measured_queue_minutes(issue.app_id) m where m.feature_id=issue.feature_id
   and m.minute_at>=greatest(issue.opened_at,date_trunc('minute',now())-interval '2 minutes')
 ), measured as (
  select version from recent where not exists(select from recent where saturated)
  group by version having count(*)=2 and bool_and(not saturated)
  order by sum(samples) desc,version limit 1
 ), bounds as (
  -- Only whole minutes that began after the incident opened and have ended.
  select greatest(issue.opened_at,date_trunc('minute',now())-interval '2 minutes') lo,date_trunc('minute',now()) hi
 ), calm as (
  -- Event time of the sample, never its receipt minute. Every sample of the
  -- minute must be below the limit, so a brief dip inside a busy minute fails.
  select s.sampled_version as version,date_trunc('minute',s.sampled_at) minute_at
  from public.server_minutes s cross join bounds b
  where s.app_id=issue.app_id and s.sampled_version is not null
   and s.sampled_at>=b.lo and s.sampled_at<b.hi and date_trunc('minute',s.sampled_at)>=b.lo
  group by 1,2
  having max(greatest((s.resources->>'system_cpu_pct')::numeric,(s.resources->>'process_cpu_pct')::numeric))<85
 ), low_traffic as (
  select c.version,sum(coalesce(q.samples,0)+coalesce(f.completed,0)) done
  from calm c left join private.queue_minutes q on q.app_id=issue.app_id and q.feature_id=issue.feature_id
   and q.version=c.version and q.minute_at=c.minute_at
  left join lateral (
   select sum(r.completed) completed from private.request_flow_seconds r
   where r.feature_id=issue.feature_id and r.version=c.version
    and r.stamp>=c.minute_at and r.stamp<c.minute_at+interval '1 minute'
  ) f on true
  where not exists(select from recent where saturated)
  group by c.version
  -- Two calm minutes, neither mostly spent waiting, and at least one request
  -- completed on this release: silence alone is not recovery.
  having count(*)=2 and bool_and(q.wait_ms is null or q.wait_ms*2<q.total_ms or q.total_ms=0)
   and sum(coalesce(q.samples,0)+coalesce(f.completed,0))>0
  order by done desc,c.version limit 1
 )
 select coalesce((select version from measured),(select version from low_traffic))
$$;
