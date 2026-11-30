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
  select s.sampled_version,s.sampled_at,s.resources,(s.resources->>'oldest_in_flight_ms')::bigint oldest,
   lag(s.sampled_at) over samples prev_at,lag((s.resources->>'oldest_in_flight_ms')::bigint) over samples prev_oldest
  from public.server_minutes s cross join bounds b where s.app_id=target_app
   -- Include the predecessor of the earliest possible pre-decline CPU sample.
   and s.sampled_at>=b.lo-interval '7 minutes' and s.sampled_at<b.hi+interval '80 seconds'
  window samples as (partition by s.sampled_version order by s.sampled_at,s.bucket)
 ), continuity as (
  select p.*,date_trunc('minute',sampled_at)>date_trunc('minute',prev_at)+interval '1 minute'
   or oldest+10000<prev_oldest+1000*extract(epoch from sampled_at-prev_at) as broken_pair
  from sample_pairs p
 ), evidence as (
  select c.*,current_sample.resources sample,prior.resources previous,cpu.peak_cpu,cpu.continuous,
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
      and (oldest is null or (prev_at is not null and prev_oldest is null) or broken_pair)) over () last_break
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

-- Require two adjacent event minutes on the same release. Never attribute
-- a delayed resource sample to its receipt minute.
create function private.measured_queue_minutes(target_app uuid)
returns table(feature_id uuid,version text,minute_at timestamptz,samples bigint,total_ms bigint,wait_ms bigint,resources jsonb,cpu numeric)
language sql stable set search_path='' as $$
 select q.feature_id,q.version,q.minute_at,q.samples,q.total_ms,q.wait_ms,srv.resources,srv.cpu
 from private.queue_minutes q join lateral (
  select s.resources,greatest((s.resources->>'system_cpu_pct')::numeric,(s.resources->>'process_cpu_pct')::numeric) cpu
  from public.server_minutes s where s.app_id=q.app_id and s.sampled_version=q.version
   and s.sampled_at>=q.minute_at and s.sampled_at<q.minute_at+interval '1 minute'
  order by cpu desc nulls last,s.sampled_at desc limit 1
 ) srv on srv.cpu is not null
 where q.app_id=target_app and q.minute_at>=date_trunc('minute',now())-interval '5 minutes'
  and q.minute_at<date_trunc('minute',now()) and q.samples>=30 and q.total_ms>0
$$;
create function private.minute_saturated(cpu numeric,wait_ms bigint,total_ms bigint,samples bigint,baseline numeric)
returns boolean language sql immutable strict set search_path='' as $$
 select cpu>=95 and wait_ms*2>=total_ms and total_ms>=3*samples*baseline
$$;
create function private.saturation_recovery_version(issue public.incidents) returns text
language sql stable set search_path='' as $$
 with recent as (
  select m.*,private.minute_saturated(m.cpu,m.wait_ms,m.total_ms,m.samples,(issue.metric_at_open->>'baseline_p50')::numeric) saturated
  from private.measured_queue_minutes(issue.app_id) m where m.feature_id=issue.feature_id
   and m.minute_at>=greatest(issue.opened_at,date_trunc('minute',now())-interval '2 minutes')
 )
 select version from recent where not exists(select from recent where saturated)
 group by version having count(*)=2 and bool_and(not saturated)
 order by sum(samples) desc,version limit 1
$$;
revoke all on function private.measured_queue_minutes(uuid),private.minute_saturated(numeric,bigint,bigint,bigint,numeric),
 private.saturation_recovery_version(public.incidents) from public,anon,authenticated,service_role;

create function private.saturation_for(target_app uuid)
returns table(feature_id uuid,version text,latest timestamptz,metric jsonb,severity numeric)
language sql stable set search_path='' as $$
 with consecutive as (
  select m.*,b.p50 baseline,lag(m.minute_at) over(partition by m.feature_id,m.version order by m.minute_at) prior
  from private.measured_queue_minutes(target_app) m join private.latency_baselines b on b.feature_id=m.feature_id and b.inclusive and b.p50>0
  where private.minute_saturated(m.cpu,m.wait_ms,m.total_ms,m.samples,b.p50)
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

-- Dashboard and MCP verification readers share this entry point. Five recent
-- request results only describe recovery for incidents using that rule.
alter function private.verification_progress(public.incidents) rename to request_verification_progress;
create function private.verification_progress(issue public.incidents)
returns table(version text,consecutive_successes integer,latest_duration_ms integer,latest_success boolean)
language sql stable set search_path='' as $$
 select p.* from private.request_verification_progress(issue) p
 where issue.metric_at_open->>'slow_rule' is distinct from 'saturation'
 union all
 select issue.resolved_version,0,null::integer,null::boolean where issue.metric_at_open->>'slow_rule'='saturation'
$$;
revoke all on function private.verification_progress(public.incidents) from public,anon,authenticated,service_role;

create or replace function public.evaluate_app(target_app uuid) returns jsonb
language plpgsql security definer set search_path='' set jit=off set plan_cache_mode=force_custom_plan as $$
declare
 app_events jsonb;
 streak jsonb;
 signal record;
 issue public.incidents;
 recovered text;
 opening_rpm numeric;
 current_rpm numeric;
 change text;
 comparison_severity numeric;
 metric jsonb;
 channels text[];
begin
 if target_app is null or not pg_try_advisory_xact_lock(62911006,hashtext(target_app::text)) then return '[]'; end if;
 app_events := '[]';
 update public.attempts set status='unconfirmed' where app_id=target_app and status='pending' and ended_at is null
  and started_at<=now()-interval '10 minutes';
 perform private.refresh_app_baselines(target_app);
 for signal in select s.*,i.id open_id from private.signals_for(target_app) s
  left join public.incidents i on i.feature_id=s.feature_id and i.kind=s.kind and i.status='open'
  where s.breached or i.id is not null or (s.kind='failure' and exists(
   select from private.pending_failure_results p where p.app_id=target_app and p.feature_id=s.feature_id and p.ended_at<=now()))
  order by s.feature_id,s.kind loop
  begin
  change := null;
  streak := null;
  if signal.kind='failure' then
   -- An incident or notification error rolls this feature's claim back too.
   select to_jsonb(h) into streak from private.consume_failure_streaks(target_app,signal.feature_id) h;
   if signal.open_id is null and not coalesce(signal.breached,false) and streak is null then continue; end if;
  end if;
  if signal.open_id is null and signal.kind='failure' and streak is not null then
   if not coalesce(signal.breached,false) then
    signal.metric := jsonb_build_object('total',3,'failures',3,'consecutive',true);
    signal.severity := 1;
    signal.latest := (streak->>'failure_at')::timestamptz;
    signal.version := streak->>'version';
   end if;
   signal.metric := signal.metric || jsonb_build_object('failure_at',streak->'failure_at','streak_start',streak->'first_at');
  end if;
  metric := signal.metric || jsonb_build_object('severity',signal.severity);
  if signal.open_id is null then
   if exists(select from public.incidents i where i.feature_id=signal.feature_id and i.kind=signal.kind
    and (i.dismissed_until>now() or i.closed_at>=signal.latest)) then continue; end if;
   metric := metric || jsonb_build_object('requests_per_minute',private.feature_rpm(signal.app_id,signal.feature_id));
   insert into public.incidents(app_id,feature_id,kind,status,opened_at,opened_version,metric_at_open,metric_worst,last_notified_at)
    values(signal.app_id,signal.feature_id,signal.kind,'open',now(),signal.version,metric,metric,now()) returning * into issue;
   change := 'open';
  else
   select * into issue from public.incidents where id=signal.open_id and status='open' for update;
   if not found or issue.dismissed_until>now() then continue; end if;
   opening_rpm := (issue.metric_at_open->>'requests_per_minute')::numeric;
   if opening_rpm>=2 then
    current_rpm := private.feature_rpm(issue.app_id,issue.feature_id);
    if issue.volume_quiet_since is not null then
     if current_rpm>=opening_rpm*0.5 and issue.volume_recovered_at is null then
      update public.incidents set volume_recovered_at=now() where id=issue.id returning * into issue;
     elsif current_rpm<opening_rpm*0.5 and issue.volume_recovered_at is not null then
      update public.incidents set volume_recovered_at=null,volume_quiet_since=now() where id=issue.id returning * into issue;
     end if;
    end if;
   end if;
   if issue.metric_at_open ? 'stall' then
    recovered := private.flow_recovery_version(issue);
   elsif issue.metric_at_open->>'slow_rule'='saturation' then
    recovered := private.saturation_recovery_version(issue);
   else
    select p.version into recovered from private.verification_progress(issue) p where p.consecutive_successes=5;
   end if;
   if recovered is not null and not (issue.metric_at_open ? 'stall') and issue.metric_at_open->>'slow_rule' is distinct from 'saturation' and opening_rpm>=2 and current_rpm<opening_rpm*0.2 and issue.volume_quiet_since is null then
    update public.incidents set volume_quiet_since=now(),below_since=null,last_notified_at=now() where id=issue.id;
    change := 'volume_quiet';
   elsif recovered is not null and (issue.metric_at_open ? 'stall' or issue.metric_at_open->>'slow_rule'='saturation' or issue.volume_quiet_since is null or issue.volume_recovered_at is not null) then
    update public.incidents set status='resolved',resolved_version=recovered,
     closed_at=case when issue.metric_at_open ? 'stall' then date_trunc('second',now())-interval '90 seconds' else now() end,
     last_notified_at=now()
     where id=issue.id;
    change := 'resolved';
   elsif signal.breached then
    if issue.metric_at_open ? 'stall' then
     -- Only compare stall confidence against stall confidence, never against failure counts.
     signal.severity := case signal.metric->'stall'->>'confidence' when 'high' then 2 when 'low' then 1 else 0 end;
    elsif issue.kind='failure' and (issue.metric_at_open->>'severity')::numeric>0.5 then
     -- Express current failure count relative to its opening count on the original scale.
     signal.severity := (issue.metric_at_open->>'severity')::numeric *
      (signal.metric->>'failures')::numeric/nullif((issue.metric_at_open->>'failures')::numeric,0);
    end if;
    metric := signal.metric || jsonb_build_object('severity',signal.severity);
    -- Compare repeat alerts on the opening scale, even across a baseline refresh
    -- or an incident opened by the previous threshold-based release.
    comparison_severity := case when issue.kind='slow' then
      (metric->>'p50')::numeric / nullif((issue.metric_at_open->>'p50')::numeric,0)
      * (issue.metric_at_open->>'severity')::numeric else signal.severity end;
    if comparison_severity>=2*(issue.metric_at_open->>'severity')::numeric
     and (issue.last_worse_severity is null or comparison_severity>issue.last_worse_severity)
     and issue.last_notified_at<=now()-interval '6 hours' then
     change := 'worse';
    end if;
    update public.incidents set below_since=null,
     last_worse_severity=case when change='worse' then comparison_severity else last_worse_severity end,
     metric_worst=case when (case when issue.kind='slow' then (metric->>'p50')::numeric>(metric_worst->>'p50')::numeric
       else signal.severity>(metric_worst->>'severity')::numeric end) then metric else metric_worst end,
     last_notified_at=case when change='worse' then now() else last_notified_at end where id=issue.id;
   elsif issue.volume_quiet_since<=now()-interval '24 hours' and issue.volume_recovered_at is null then
    update public.incidents set status='quiet',closed_at=now(),last_notified_at=now() where id=issue.id;
    change := 'volume_unverified';
   elsif issue.volume_quiet_since is null and not exists(select from public.app_versions where app_id=issue.app_id and version<>issue.opened_version and last_seen_at>issue.opened_at) then
    if issue.below_since is null then
     update public.incidents set below_since=now() where id=issue.id;
    elsif issue.below_since<=now()-interval '2 hours' then
     update public.incidents set status='quiet',closed_at=now() where id=issue.id;
    end if;
   end if;
  end if;
  if change is not null then
   with queued as (
    insert into public.notifications(incident_id,channel,event,sent_at,ok,push_device)
    select issue.id,ch.name,change,null::timestamptz,null::boolean,null::uuid from public.apps a join public.alert_channels c on c.app_id=a.id
    cross join lateral (values ('slack',c.slack_webhook_secret_id is not null and not c.broken),('email',c.email_enabled or c.broken)) ch(name,enabled)
    where a.id=issue.app_id and ch.enabled
    union all
    select issue.id,'push',change,null,null,p.id from public.push_subscriptions p
    join public.alert_channels c on c.owner_id=p.user_id and c.app_id=issue.app_id and c.push_enabled
    returning channel
   ) select array(select distinct channel from queued order by channel) into channels;
   app_events := app_events||jsonb_build_object('incident_id',issue.id,'app_id',issue.app_id,'feature_id',issue.feature_id,
    'kind',issue.kind,'event',change,'channels',channels);
  end if;
  exception when integrity_constraint_violation or data_exception then
   -- A malformed signal must not suppress notifications for other features.
   raise warning 'Skipping invalid incident signal for feature %, kind %, SQLSTATE %',signal.feature_id,signal.kind,sqlstate;
  end;
 end loop;
 return app_events;
 exception when integrity_constraint_violation or data_exception then
   raise warning 'Skipping invalid evaluation inputs for app %, SQLSTATE %',target_app,sqlstate;
   return '[]';
end $$;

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
