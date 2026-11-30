-- A server sample may carry the start time of the process that measured it
-- (integer epoch seconds). It is not personal data and only tells apart a
-- restart from the same process replacing its oldest request.
create or replace function private.clean_resources(r jsonb) returns jsonb
language sql immutable strict set search_path='' as $$
 with numbers as (
  select key,value,(value#>>'{}')::numeric n from jsonb_each(r) where jsonb_typeof(value)='number'
 ), valid as materialized (
  -- Whole numbers written with a fraction part (2.0) are stored as integers,
  -- so integer casts of the stored text cannot fail later.
  select key,case when key in ('busy_threads','db_pool_in_use','db_pool_max','in_flight','oldest_in_flight_ms',
   'process_started_at') then to_jsonb(trunc(n)) else value end as value,n from numbers where n>=0 and case
   when key in ('process_cpu_pct','system_cpu_pct','steal_pct','mem_used_pct') then n<=100
   when key in ('gc_pause_ms','event_loop_lag_ms') then n<=60000
   when key in ('busy_threads','db_pool_in_use','db_pool_max','in_flight') then n=trunc(n) and n<=1000000
   when key='oldest_in_flight_ms' then n=trunc(n) and n<=86400000
   when key='process_started_at' then n=trunc(n) and n between 1000000000 and 4102444800 else false end
 )
 select coalesce(jsonb_object_agg(key,value),'{}'::jsonb) from valid
 where key<>'db_pool_in_use' or not exists(select from valid capacity where capacity.key='db_pool_max' and capacity.n<valid.n)
$$;

-- Same body as 20261129006503 except for sample_pairs, continuity and the
-- last_break filter. Two adjacent samples that both carry a start time are
-- the same process when the values match and a restart when they differ.
-- Otherwise the oldest-request estimate decides, as before.
create or replace function private.flow_stalls_for(target_app uuid,provisional boolean default false)
returns table(feature_id uuid,latest timestamptz,version text,metric jsonb)
language sql stable set search_path='' as $$
 with bounds as (
  select date_trunc('second',now())-case when provisional then interval '90 seconds' else interval '8 minutes' end lo,
   case when provisional then now() else date_trunc('second',now())-interval '90 seconds' end hi
 ), arrivals as materialized (
  select distinct date_trunc('second',received_at) as stamp,received_version
  from public.ingest_batches where app_id=target_app and request_received
   and received_at>=case when provisional then date_trunc('second',now())-interval '90 seconds' else now()-interval '8 minutes' end
   and received_at<case when provisional then now() else date_trunc('second',now())-interval '90 seconds' end
 ), history as materialized (
  select r.feature_id,r.version,r.stamp,r.completed,r.interrupted
  from bounds join public.features f on f.app_id=target_app
  join private.request_flow_seconds r on r.feature_id=f.id and r.version<>'' and r.stamp>=lo-interval '199 seconds' and r.stamp<hi
 ), releases as (
  select feature_id,version,min(stamp) first_at from history group by 1,2 having sum(completed)>=90
 ), timeline as (
  -- A silent second contributes zero to the windows, but cannot trigger an event.
  select r.feature_id,r.version,t.stamp,coalesce(h.completed,0) completed,coalesce(h.interrupted,0) interrupted,
   a.stamp is not null and t.stamp>=r.first_at+interval '20 seconds' endpoint
  from releases r cross join bounds b
  cross join lateral generate_series(r.first_at,date_trunc('second',b.hi),interval '1 second') t(stamp)
  left join history h on h.feature_id=r.feature_id and h.version=r.version and h.stamp=t.stamp
  left join arrivals a on a.received_version=r.version and a.stamp=t.stamp
  where t.stamp<b.hi
 ), rolling as (
  select *,sum(completed) over partial_window partial_done,max(completed) over partial_window partial_peak,
   sum(interrupted) over partial_window interruptions,
   sum(completed) over (series range between interval '199 seconds' preceding and interval '20 seconds' preceding) baseline_total,
   sum(completed) over recent done,max(completed) over recent peak,
   sum(completed) over (series range between interval '69 seconds' preceding and interval '10 seconds' preceding) m1,
   sum(completed) over (series range between interval '129 seconds' preceding and interval '70 seconds' preceding) m2,
   sum(completed) over (series range between interval '189 seconds' preceding and interval '130 seconds' preceding) m3
  from timeline window series as (partition by feature_id,version order by stamp),
   partial_window as (series range between interval '19 seconds' preceding and current row),
   recent as (series range between interval '9 seconds' preceding and current row)
 ), classified as (
  select r.*,endpoint and m1>=30 and m2>=30 and m3>=30 and peak*3600<m1+m2+m3 as legacy,
   coalesce(baseline_total>=180 and partial_peak*720<baseline_total,false) as low_window
  from rolling r
 ), runs as (
  -- Retain the last break even if it predates the evaluation horizon.
  select c.*,count(*) filter (where not low_window) over
   (partition by feature_id,version order by stamp rows unbounded preceding) as run_id
  from classified c
 ), anchored as (
  select r.*,low_window and (completed>0 or interrupted>0) as partial,
   min(stamp) filter (where low_window) over (partition by feature_id,version,run_id)
    -interval '19 seconds' as onset
  from runs r where low_window or legacy
 ), candidates as materialized (
  select a.* from anchored a cross join bounds b where a.stamp>=b.lo and (a.legacy or a.partial)
 ), sample_pairs as materialized (
  -- Cast through numeric: a row stored as 1796000000.0 is not valid bigint text.
  select s.sampled_version,s.sampled_at,s.resources,(s.resources->>'oldest_in_flight_ms')::numeric::bigint oldest,
   lag(s.sampled_at) over samples prev_at,lag((s.resources->>'oldest_in_flight_ms')::numeric::bigint) over samples prev_oldest,
   (s.resources->>'process_started_at')::numeric::bigint started,
   lag((s.resources->>'process_started_at')::numeric::bigint) over samples prev_started
  from public.server_minutes s cross join bounds b where s.app_id=target_app
   -- Include the predecessor of the earliest possible pre-decline CPU sample.
   and s.sampled_at>=b.lo-interval '7 minutes' and s.sampled_at<b.hi+interval '80 seconds'
  window samples as (partition by s.sampled_version order by s.sampled_at,s.bucket)
 ), continuity as (
  select p.*,date_trunc('minute',sampled_at)>date_trunc('minute',prev_at)+interval '1 minute'
   or case when started is not null and prev_started is not null then started<>prev_started
    else oldest+10000<prev_oldest+1000*extract(epoch from sampled_at-prev_at) end as broken_pair,
   -- A first sample with a start time needs no estimate either.
   not (started is not null and (prev_at is null or prev_started is not null))
    and (oldest is null or (prev_at is not null and prev_oldest is null)) as unknown_pair
  from sample_pairs p
 ), evidence as (
  select c.*,current_sample.resources sample,prior.resources previous,cpu.peak_cpu,cpu.continuous,
   (current_sample.resources->>'in_flight')::numeric>(prior.resources->>'in_flight')::numeric growing,
   exists(select from public.ingest_batches b where b.app_id=target_app and b.server_received and b.received_version=c.version
    and b.received_at>=c.stamp-interval '9 seconds' and b.received_at<c.stamp+interval '1 second')
    -- Receipt time alone cannot distinguish an active app from a delayed
    -- final flush. Require version-matched event-time activity at the endpoint.
    and exists(select from history h where h.version=c.version and h.stamp=c.stamp and h.completed>0)
    and exists(select from candidates peer where peer.legacy and peer.feature_id<>c.feature_id
    and peer.version=c.version and peer.stamp=c.stamp) peer_drop
  from candidates c left join lateral (
   select resources,sampled_at from public.server_minutes where app_id=target_app and sampled_version=c.version
   and sampled_at>=c.stamp-case when c.partial then interval '19 seconds' else interval '9 seconds' end
   and sampled_at<c.stamp+interval '1 second'
   order by sampled_at desc limit 1
  ) current_sample on true left join lateral (
   select resources from public.server_minutes where app_id=target_app and sampled_version=c.version
   and sampled_at<current_sample.sampled_at and sampled_at>=current_sample.sampled_at-interval '3 minutes'
   and resources ? 'in_flight' order by sampled_at desc limit 1
  ) prior on true left join lateral (
   -- Preserve the original onset-window continuity check for non-CPU evidence.
   -- For CPU also follow every sample through the candidate's event second.
   select max(greatest((resources->>'system_cpu_pct')::numeric,(resources->>'process_cpu_pct')::numeric))
    filter (where sampled_at<c.onset and (last_break is null or sampled_at>last_break)
     and decision_sample>=c.onset and date_trunc('minute',decision_sample)>=date_trunc('minute',c.stamp)-interval '1 minute') peak_cpu,
    bool_or(sampled_at<c.onset) and bool_or(sampled_at>=c.onset and in_onset_window)
    and not coalesce(bool_or(broken_pair) filter (where in_onset_window and prev_at>=c.onset-interval '60 seconds'),false) continuous
   from (
    select p.*,sampled_at<c.onset+interval '80 seconds' in_onset_window,
     max(sampled_at) filter (where sampled_at<c.stamp+interval '1 second') over () decision_sample,
     max(sampled_at) filter (where sampled_at<c.stamp+interval '1 second'
      and (unknown_pair or broken_pair)) over () last_break
    from continuity p where c.partial and sampled_version=c.version and sampled_at>=c.onset-interval '60 seconds'
     and sampled_at<greatest(c.stamp+interval '1 second',c.onset+interval '80 seconds')
   ) chain
  ) cpu on true
 )
 select distinct on (e.feature_id) e.feature_id,e.stamp,e.version,jsonb_strip_nulls(jsonb_build_object(
  'confidence',case when e.growing and e.done=0 then 'high' else 'low' end,'completed',case when e.partial then e.partial_done else e.done end,
  'window_seconds',case when e.partial then 20 else 10 end,
  'baseline_per_second',case when e.partial then e.baseline_total else e.m1+e.m2+e.m3 end /180.0,
  'cpu_pct',case when e.partial then e.peak_cpu else
   greatest((e.sample->>'system_cpu_pct')::numeric,(e.sample->>'process_cpu_pct')::numeric) end,
  'steal_pct',e.sample->'steal_pct','interruptions',e.interruptions,
  'peer_drop',e.peer_drop,'in_flight',e.sample->'in_flight','oldest_in_flight_ms',e.sample->'oldest_in_flight_ms',
  'cpu_before',e.previous->'process_cpu_pct','cpu_after',e.sample->'process_cpu_pct'))
 from evidence e where ((e.legacy and (e.growing or e.peer_drop)) or (e.partial and e.continuous and (e.growing or e.interruptions>0 or
  e.peak_cpu>=95))) and not exists(select from public.incidents i
  where i.feature_id=e.feature_id and i.kind='failure' and i.closed_at>=e.stamp)
 order by e.feature_id,(coalesce(e.growing,false) and e.done=0) desc,e.stamp
$$;
