-- Minute sums are paired measurements from the same requests. The parent
-- five-minute bucket supplies retention and release isolation.
create table private.queue_minutes (
 app_id uuid not null, feature_id uuid not null, version text not null, bucket timestamptz not null,
 minute_at timestamptz not null, wait_ms bigint not null, total_ms bigint not null, samples bigint not null,
 primary key(app_id,minute_at,feature_id,version),
 foreign key(app_id,feature_id,version,bucket) references public.stats_5m on delete cascade,
 check(samples>0 and wait_ms between 0 and total_ms and total_ms<=600000*samples)
);
revoke all on private.queue_minutes from public,anon,authenticated,service_role;
-- The existing server-only ingest path calls this once per accepted stats row,
-- after deduplication, with the resolved feature and release.
alter function private.record_queue_success(uuid,uuid,text,timestamptz,jsonb) rename to record_queue_success_5m;
create function private.record_queue_success(app uuid,feature uuid,release text,stamp timestamptz,item jsonb)
returns void language plpgsql set search_path='' as $$
begin
 perform private.record_queue_success_5m(app,feature,release,stamp,item);
 insert into private.queue_minutes as q
 select app,feature,release,stamp,to_timestamp(key::bigint),
  (value->>0)::bigint,(value->>1)::bigint,(value->>2)::bigint
 from jsonb_each(item->'queue_minutes') where key::bigint%60=0
  and date_bin('5 minutes',to_timestamp(key::bigint),timestamptz 'epoch')=stamp
 on conflict(app_id,minute_at,feature_id,version) do update set
  wait_ms=q.wait_ms+excluded.wait_ms,total_ms=q.total_ms+excluded.total_ms,samples=q.samples+excluded.samples;
end $$;
revoke all on function private.record_queue_success(uuid,uuid,text,timestamptz,jsonb) from public,anon,authenticated,service_role;

create or replace function private.flow_stalls_for(target_app uuid,provisional boolean default false)
returns table(feature_id uuid,latest timestamptz,version text,metric jsonb)
language sql stable set search_path='' as $$
 with arrivals as materialized (
  select distinct date_trunc('second',received_at) as stamp,received_version
  from public.ingest_batches where app_id=target_app and request_received
   and received_at>=case when provisional then date_trunc('second',now())-interval '90 seconds' else now()-interval '8 minutes' end
   and received_at<case when provisional then now() else date_trunc('second',now())-interval '90 seconds' end
 ), bounds as (
  select min(stamp)-interval '199 seconds' lo,max(stamp) hi from arrivals
 ), history as materialized (
  select r.feature_id,r.version,r.stamp,r.completed,r.interrupted
  from bounds join public.features f on f.app_id=target_app
  join private.request_flow_seconds r on r.feature_id=f.id and r.version<>'' and r.stamp between lo and hi
 ), releases as (
  select feature_id,version,min(stamp) first_at from history group by 1,2 having sum(completed)>=90
 ), timeline as (
  -- Add endpoints even when a feature has no flow row at the batch arrival.
  select feature_id,version,stamp,max(completed) completed,max(interrupted) interrupted,bool_or(endpoint) endpoint
  from (
   select h.*,false endpoint from history h
   union all
   select r.feature_id,r.version,a.stamp,0,0,true from arrivals a join releases r
    on r.version=a.received_version and a.stamp>=r.first_at+interval '20 seconds'
  ) points group by 1,2,3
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
 ), candidates as materialized (
  select *,coalesce(m1>=30 and m2>=30 and m3>=30 and peak*3600<m1+m2+m3,false) legacy,
   baseline_total>=180 and partial_peak*720<baseline_total partial
  from rolling where endpoint and (
   (m1>=30 and m2>=30 and m3>=30 and m1+m2+m3>=180 and peak*3600<m1+m2+m3)
   or (baseline_total>=180 and partial_peak*720<baseline_total))
 ), evidence as (
  select c.*,current_sample.resources sample,prior.resources previous,
   (current_sample.resources->>'in_flight')::int>(prior.resources->>'in_flight')::int growing,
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
  ) prior on true
 )
 select distinct on (e.feature_id) e.feature_id,e.stamp,e.version,jsonb_strip_nulls(jsonb_build_object(
  'confidence',case when e.growing and e.done=0 then 'high' else 'low' end,'completed',case when e.partial then e.partial_done else e.done end,
  'window_seconds',case when e.partial then 20 else 10 end,
  'baseline_per_second',case when e.partial then e.baseline_total else e.m1+e.m2+e.m3 end /180.0,
  'cpu_pct',greatest((e.sample->>'system_cpu_pct')::numeric,(e.sample->>'process_cpu_pct')::numeric),
  'steal_pct',e.sample->'steal_pct','interruptions',e.interruptions,
  'peer_drop',e.peer_drop,'in_flight',e.sample->'in_flight','oldest_in_flight_ms',e.sample->'oldest_in_flight_ms',
  'cpu_before',e.previous->'process_cpu_pct','cpu_after',e.sample->'process_cpu_pct'))
 from evidence e where ((e.legacy and (e.growing or e.peer_drop)) or (e.partial and (e.growing or e.interruptions>0 or
  greatest((e.sample->>'system_cpu_pct')::numeric,(e.sample->>'process_cpu_pct')::numeric)>=95))) and not exists(select from public.incidents i
  where i.feature_id=e.feature_id and i.kind='failure' and i.closed_at>=e.stamp)
 order by e.feature_id,(coalesce(e.growing,false) and e.done=0) desc,e.stamp
$$;

-- Require two adjacent event minutes on the same release. Never attribute
-- a delayed resource sample to its receipt minute.
create function private.saturation_for(target_app uuid)
returns table(feature_id uuid,version text,latest timestamptz,metric jsonb,severity numeric)
language sql stable set search_path='' as $$
 with qualified as (
  select q.feature_id,q.version,q.minute_at,q.samples,q.total_ms,q.wait_ms,b.p50 baseline,
   srv.resources,greatest((srv.resources->>'system_cpu_pct')::numeric,(srv.resources->>'process_cpu_pct')::numeric) cpu
  from private.queue_minutes q join private.latency_baselines b on b.feature_id=q.feature_id and b.inclusive and b.p50>0
  join lateral (select s.resources from public.server_minutes s where s.app_id=q.app_id and s.sampled_version=q.version
   and s.sampled_at>=q.minute_at and s.sampled_at<q.minute_at+interval '1 minute'
   order by greatest((s.resources->>'system_cpu_pct')::numeric,(s.resources->>'process_cpu_pct')::numeric) desc nulls last,
   s.sampled_at desc limit 1) srv on true
  where q.app_id=target_app and q.minute_at between date_trunc('minute',now())-interval '5 minutes' and now()
   and q.wait_ms*2>=q.total_ms and q.total_ms>=3*q.samples*b.p50
 ), consecutive as (
  select *,lag(minute_at) over(partition by feature_id,version order by minute_at) prior from qualified where cpu>=95
 )
 select distinct on (c.feature_id) c.feature_id,c.version,c.minute_at,jsonb_strip_nulls(jsonb_build_object(
  'slow_rule','saturation','timing_basis','inclusive','avg_ms',round(c.total_ms::numeric/c.samples),
  'baseline_p50',c.baseline,'queue_pct',round(100.0*c.wait_ms/c.total_ms),'queue_ms',round(c.wait_ms::numeric/c.samples),
  'cpu_pct',c.cpu,'steal_pct',c.resources->'steal_pct','in_flight',c.resources->'in_flight','window',2)),
  c.total_ms::numeric/(c.samples*c.baseline)
 from consecutive c where c.minute_at=c.prior+interval '1 minute' and not exists(
  select from public.incidents i where i.feature_id=c.feature_id and i.kind='slow' and i.closed_at>=c.prior)
 order by c.feature_id,c.minute_at desc,c.version
$$;
revoke all on function private.saturation_for(uuid) from public,anon,authenticated,service_role;
alter function private.signals_for(uuid) rename to signals_before_saturation;
create function private.signals_for(target_app uuid) returns table(app_id uuid,feature_id uuid,kind text,
 breached boolean,severity numeric,metric jsonb,version text,latest timestamptz)
language sql stable set search_path='' as $$
 with fast as materialized (select * from private.saturation_for(target_app))
 select s.app_id,s.feature_id,s.kind,s.breached or f.feature_id is not null,
  coalesce(f.severity,s.severity),case when f.feature_id is null then s.metric else
   (case when s.version=f.version then s.metric else '{}'::jsonb end)||f.metric end,
  coalesce(f.version,s.version),coalesce(f.latest,s.latest)
 from private.signals_before_saturation(target_app) s left join fast f on f.feature_id=s.feature_id and s.kind='slow'
$$;
revoke all on function private.signals_for(uuid) from public,anon,authenticated,service_role;
create or replace view private.evaluation_signals as select s.* from public.apps a cross join lateral private.signals_for(a.id) s;

create or replace function private.ai_incident(i public.incidents) returns jsonb
language plpgsql stable set search_path='' as $$
declare f public.features; progress record; baseline public.baselines; latest text; previous text; evidence jsonb;
 cutoff timestamptz:=i.opened_at-case when i.kind='unconfirmed' then interval '1 hour' else interval '30 minutes' end;
begin
 select * into f from public.features where app_id=i.app_id and id=i.feature_id;
 select * into baseline from public.baselines where feature_id=f.id;
 select * into progress from private.verification_progress(i);
 latest:=coalesce(i.resolved_version,progress.version);
 select version into previous from public.app_versions where app_id=i.app_id and version<>i.opened_version
  and first_seen_at<i.opened_at order by first_seen_at desc,version limit 1;
 select coalesce(jsonb_object_agg(key,value),'{}') into evidence from jsonb_each(coalesce(i.metric_worst,i.metric_at_open,'{}'))
 where key in ('total','failures','p50','baseline','baseline_p50','baseline_p95','window','unconfirmed','severity')
 and jsonb_typeof(value)='number';
 -- Only expose numeric infrastructure measurements, including opening evidence
 -- when a later worst snapshot came from the ordinary slow window.
 select evidence || coalesce(jsonb_object_agg(key,value),'{}') into evidence
 from jsonb_each(coalesce(i.metric_at_open->'stall','{}') || coalesce(i.metric_at_open,'{}') ||
   coalesce(i.metric_worst->'stall','{}') || coalesce(i.metric_worst,'{}'))
 where key in ('cpu_pct','steal_pct','in_flight','queue_pct','queue_ms','avg_ms','baseline_per_second','completed','interruptions')
 and jsonb_typeof(value)='number';
 if evidence ?| array['cpu_pct','steal_pct','queue_pct'] then
  evidence:=evidence || jsonb_build_object('timing_note','서버가 잰 시간은 사용자 체감보다 짧을 수 있음(접속 대기열·CPU steal)');
 end if;
 if i.kind='silent' and i.metric_at_open->>'last_received' ~
  '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$' then
  if pg_input_is_valid(i.metric_at_open->>'last_received','timestamptz') then
   evidence:=evidence || jsonb_build_object('last_received',i.metric_at_open->'last_received',
    'detected_at',i.opened_at,'silent_minutes',greatest(0,floor(extract(epoch from
     i.opened_at-(i.metric_at_open->>'last_received')::timestamptz)/60)));
  end if;
 end if;
 return jsonb_build_object('id',i.id,'kind',i.kind,'status',i.status,'opened',i.opened_at,'closed',i.closed_at,
 'feature',coalesce(private.ai_text(f.name),'앱 전체'),'route',private.ai_text(private.route(f.route)),'feature_id',i.feature_id,
 'versions',case when latest is not null then array[latest,i.opened_version] else array_remove(array[i.opened_version,previous],null) end,
 'mode',case when i.status='open' and (progress.latest_success=false or
   (i.kind='slow' and progress.latest_duration_ms>least(f.slow_threshold_ms,baseline.p95_ms+500,
     greatest(baseline.p95_ms,baseline.p50_ms+499)))) then 'again'
  when exists(select from public.notifications where incident_id=i.id and event='worse') then 'worse' else 'first' end,
 'consecutive',i.metric_at_open->'consecutive'='true'::jsonb,'evidence',evidence,
 'step',(select private.step_name(a.step) from public.attempts a where a.app_id=i.app_id and a.feature_id=f.id
  and a.ended_at between cutoff and coalesce(i.closed_at,now()) and a.status='failure' and a.step is not null order by a.ended_at desc limit 1),
 'errors',(select coalesce(jsonb_agg(to_jsonb(s) order by s.at desc),'[]') from (
  select e.at,private.error_kind(e.error_kind) error_kind,private.error_name(e.message) message
  from public.error_samples e where e.app_id=i.app_id and e.feature_id=f.id and e.at between cutoff and coalesce(i.closed_at,now())
  order by e.at desc,e.id limit 5) s));
end $$;
