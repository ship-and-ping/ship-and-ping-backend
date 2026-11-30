-- T78: minute-by-minute evidence around detection, and a snapshot taken before
-- the second-level flow expires so the same incident reads the same numbers later.
-- Requests and samples that finish inside a minute may arrive up to about 90 seconds later.

-- The busiest stretch around detection (T77), with the late-arrival margin.
create function private.incident_rpm_peak(issue public.incidents) returns jsonb
language plpgsql stable set search_path='' as $$
declare
  onset timestamptz;
  stop_at timestamptz;
  peak jsonb;
begin
  if issue.metric_at_open->>'slow_rule' is distinct from 'saturation' then return null; end if;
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
    -- A minute is exact while every second of it is inside the window and the retained flow,
    -- and its late arrivals have had time to land.
    select minute_at start_at,1 span,sum(n)::numeric rate,
      coalesce(sum(n) filter(where feature_id=issue.feature_id),0)::numeric feature_rate,
      not (sum(flow_n)=sum(n) and minute_at>=onset and minute_at+interval '1 minute'<=stop_at
        and minute_at>=now()-interval '12 minutes'
        and minute_at+interval '150 seconds'<=now()) is_floor
    from observed group by minute_at
  ), buckets as (
    -- A bucket still being filled is divided by its elapsed minutes.
    select s.bucket,5,sum(s.total)/width.minutes,
      coalesce(sum(s.total) filter(where s.feature_id=issue.feature_id),0)/width.minutes,
      s.bucket+interval '390 seconds'>now()
    from public.stats_5m s
    cross join lateral (select least(5,greatest(1,extract(epoch from now()-s.bucket)/60))::numeric minutes) width
    where s.app_id=issue.app_id and s.bucket>=date_bin('5 minutes',onset,'epoch') and s.bucket<stop_at
    group by s.bucket,width.minutes
  )
  select jsonb_build_object('rpm_bucket',start_at,'rpm_span',span,'rpm_floor',is_floor,
      'incident_rpm',round(rate,2),'feature_rpm',round(feature_rate,2))
    into peak from (select * from minutes union all select * from buckets) spans
    where rate>0 order by rate desc,span desc,start_at limit 1;
  return peak;
end $$;

-- Five minutes before the detection minute through two after: app requests,
-- the highest-CPU server sample taken in that minute, and the share of time spent waiting.
create function private.incident_flow_minutes(issue public.incidents) returns jsonb
language sql stable set search_path='' as $$
  with span as (
    select m minute_at from generate_series(date_trunc('minute',issue.opened_at)-interval '5 minutes',
      date_trunc('minute',issue.opened_at)+interval '2 minutes',interval '1 minute') m
    where m<now()
  ), flow as (
    select r.feature_id,r.version,date_trunc('minute',r.stamp) minute_at,
      sum(r.completed::bigint+r.interrupted) n
    from private.request_flow_seconds r join public.features f on f.id=r.feature_id
    where f.app_id=issue.app_id and r.stamp>=date_trunc('minute',issue.opened_at)-interval '5 minutes'
      and r.stamp<date_trunc('minute',issue.opened_at)+interval '3 minutes'
    group by 1,2,3
  ), queue as (
    select q.feature_id,q.version,q.minute_at,q.samples n,q.wait_ms,q.total_ms from private.queue_minutes q
    where q.app_id=issue.app_id and q.minute_at in (select minute_at from span)
  ), observed as (
    select minute_at,sum(n) n,sum(flow_n) flow_n from (
      select feature_id,version,minute_at,max(n) n,coalesce(max(n) filter(where exact),0) flow_n from (
        select feature_id,version,minute_at,n,true exact from flow
        union all select feature_id,version,minute_at,n,false from queue
      ) sources group by 1,2,3
    ) per_feature group by minute_at
  ), waits as (
    select minute_at,round(100.0*sum(wait_ms)/nullif(sum(total_ms),0)) queue_pct from queue group by minute_at
  ), averages as (
    select s.bucket,round(sum(s.total)/least(5,greatest(1,extract(epoch from now()-s.bucket)/60))::numeric,1) rate
    from public.stats_5m s where s.app_id=issue.app_id
      and s.bucket>=date_bin('5 minutes',date_trunc('minute',issue.opened_at)-interval '5 minutes','epoch')
      and s.bucket<date_trunc('minute',issue.opened_at)+interval '3 minutes'
    group by s.bucket
  ), table_rows as (
    select span.minute_at,
      case when o.n>0 then o.n else a.rate end requests,
      case when o.n>0 then case when o.flow_n=o.n and span.minute_at>=now()-interval '12 minutes'
          and span.minute_at+interval '150 seconds'<=now() then 'exact' else 'floor' end
        when a.rate>0 then 'avg5' end basis,
      srv.resources,w.queue_pct
    from span left join observed o using (minute_at) left join waits w using (minute_at)
    left join averages a on a.bucket=date_bin('5 minutes',span.minute_at,'epoch')
    left join lateral (
      select s.resources from public.server_minutes s
      where s.app_id=issue.app_id and s.resources is not null
        and coalesce(s.sampled_at,s.bucket)>=span.minute_at and coalesce(s.sampled_at,s.bucket)<span.minute_at+interval '1 minute'
      order by greatest((s.resources->>'system_cpu_pct')::numeric,(s.resources->>'process_cpu_pct')::numeric) desc nulls last,
        coalesce(s.sampled_at,s.bucket) desc
      limit 1
    ) srv on true
  )
  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('minute_at',minute_at,
      'requests',case when basis is not null then requests end,'basis',basis,
      'system_cpu_pct',resources->'system_cpu_pct','process_cpu_pct',resources->'process_cpu_pct',
      'steal_pct',resources->'steal_pct','in_flight',resources->'in_flight','queue_pct',queue_pct))
    order by minute_at),'[]'::jsonb)
  from table_rows where basis is not null or resources is not null or queue_pct is not null
$$;
revoke all on function private.incident_rpm_peak(public.incidents),private.incident_flow_minutes(public.incidents)
  from public,anon,authenticated,service_role;

-- False while a value would come from a five-minute bucket that is still filling
-- (its minutes or late arrivals have not all landed by `as_of`).
create function private.incident_rpm_settled(peak jsonb,flow_minutes jsonb,as_of timestamptz) returns boolean
language sql stable set search_path='' as $$
  select not (coalesce(peak->>'rpm_span','')='5' and (peak->>'rpm_bucket')::timestamptz+interval '390 seconds'>as_of)
    and not exists(select from jsonb_array_elements(coalesce(flow_minutes,'[]'::jsonb)) r
      where r->>'basis'='avg5' and date_bin('5 minutes',(r->>'minute_at')::timestamptz,'epoch')+interval '390 seconds'>as_of)
$$;

-- Fixed once the detection window and its late arrivals have landed. Until the detection
-- minute leaves the 12-minute flow, every run retries an incident that is not fixed yet;
-- a fixed snapshot is never overwritten.
create function private.snapshot_incident_rpm() returns void
language plpgsql set search_path='' as $$
declare
  issue public.incidents;
  peak jsonb;
  minutes jsonb;
begin
  for issue in select * from public.incidents i
    where i.kind in ('slow','failure','unconfirmed')
      and i.opened_at>=now()-interval '12 minutes'
      and date_trunc('minute',i.opened_at)+interval '270 seconds'<=now()
      and not coalesce(i.metric_at_open ? 'rpm_snapshot',false)
  loop
    peak := private.incident_rpm_peak(issue);
    minutes := private.incident_flow_minutes(issue);
    continue when not private.incident_rpm_settled(peak,minutes,now());
    update public.incidents i set metric_at_open=coalesce(i.metric_at_open,'{}'::jsonb) ||
      jsonb_build_object('rpm_snapshot',jsonb_strip_nulls(jsonb_build_object(
        'taken_at',now(),'peak',peak,'flow_minutes',minutes)))
    where i.id=issue.id and not coalesce(i.metric_at_open ? 'rpm_snapshot',false);
  end loop;
end $$;
revoke all on function private.incident_rpm_settled(jsonb,jsonb,timestamptz),private.snapshot_incident_rpm()
  from public,anon,authenticated,service_role;

create or replace function public.evaluate_silence() returns void language plpgsql security definer set search_path='' as $$
begin
 -- A snapshot failure must not stop the flow expiry or the silence check; the next run retries it.
 begin
  perform private.snapshot_incident_rpm();
 exception when others then
  raise warning 'snapshot_incident_rpm failed: %',sqlerrm;
 end;
 delete from private.request_flow_seconds where stamp<now()-interval '12 minutes';
 perform private.evaluate_app_silence();
end $$;

create or replace function public.incident_prompt_context(incident_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  -- The existing RPC checks the owner before reading the incident.
  context jsonb := private.incident_context_before_peak(incident_id);
  issue public.incidents;
  snapshot jsonb;
  peak jsonb;
begin
  select * into strict issue from public.incidents where id=incident_id;
  if issue.kind='silent' then return context; end if;
  snapshot := issue.metric_at_open->'rpm_snapshot';
  context := context || jsonb_build_object('flow_minutes',
    coalesce(snapshot->'flow_minutes',private.incident_flow_minutes(issue)),'rpm_fixed',snapshot is not null,
    -- A server key means server instrumentation; otherwise only the browser records requests.
    'server_connected',exists(select from public.app_keys k where k.app_id=issue.app_id and k.kind='srv'));
  if issue.metric_at_open->>'slow_rule' is distinct from 'saturation' then return context; end if;
  peak := case when snapshot is not null then snapshot->'peak' else private.incident_rpm_peak(issue) end;
  return context || coalesce(peak,'{}'::jsonb);
end $$;
revoke all on function public.incident_prompt_context(uuid) from public,anon,authenticated,service_role;
grant execute on function public.incident_prompt_context(uuid) to authenticated;
