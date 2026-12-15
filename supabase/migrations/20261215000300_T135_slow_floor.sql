-- T135: the relative slow rule's floor was "at least 500 ms above the usual median".
-- A feature that usually answers in about 5 ms had to reach 505 ms before it could open:
-- in T114 trial 4 ④ a memory leak pushed it to 205~330 ms (dozens of times usual) and the
-- incident opened about 28 minutes after the faulty deploy.
-- The floor is now least(usual + 500 ms, greatest(200 ms, ten times the usual median)):
-- crossing either the old or the new line opens (user decision 2026-12-15, second). A fast
-- feature opens earlier by the tenfold line; a feature usually at 56 ms or more keeps the
-- old +500 ms line, so it never opens later than before. The other conditions stay:
-- the recent median must still exceed the usual p95, the window still needs five successes,
-- and 10/30-minute windows, recovery streaks and the per-feature cap are unchanged.
-- Every place that used +500 (open) or +499 (the healthy bound for recovery and 'again')
-- is redefined below with its current body; only the floor expression changes.
-- The +500 cap on the healthy bound, least(p95+500, greatest(p95,p50+499)), never bound
-- because p50<=p95, and the floor is never above p50+500, so it is dropped and the bound
-- stays exactly one millisecond under the opening rule.

-- strict: an unknown usual median keeps the floor unknown, as usual+500 did.
-- double precision takes every caller's type implicitly (integer, bigint, numeric, and the
-- double precision that percentile_cont and round(double) return).
create function private.slow_floor_ms(usual double precision) returns bigint
language sql immutable strict parallel safe set search_path='' as $$
 select least(ceil(usual+500),greatest(200,ceil(usual*10)))::bigint
$$;
revoke all on function private.slow_floor_ms(double precision) from public,anon,authenticated,service_role;

-- Client rule with a learned baseline (wrapped by signals_for since 20261128005905).
create or replace function private.base_signals_for(target_app uuid) returns table(app_id uuid,feature_id uuid,kind text,breached boolean,severity numeric,metric jsonb,version text,latest timestamptz)
language sql stable set search_path='' as $$
 with cutoffs as (
  select feature_id,kind,max(closed_at) closed_at from public.incidents
  where app_id=target_app and closed_at>=now()-interval '1 hour' and status in ('resolved','quiet') group by 1,2
 ), windows(kind,minutes) as (values ('failure',30),('slow',30),('slow',10)), active as materialized (
  select s.*,f.slow_threshold_ms from private.speed_buckets s join public.features f on f.id=s.feature_id and f.kind='auto'
  where s.app_id=target_app and s.bucket between date_bin('5 minutes',now()-interval '30 minutes',timestamptz 'epoch') and now()
 ), window_buckets as materialized (
  select s.*,k.kind,k.minutes from active s cross join windows k
  left join cutoffs c on c.feature_id=s.feature_id and c.kind=k.kind
  where s.bucket>=date_bin('5 minutes',now()-k.minutes*interval '1 minute',timestamptz 'epoch')
   + case when k.minutes=10 then interval '5 minutes' else interval '0' end
   and (c.closed_at is null or s.bucket>c.closed_at)
 ), points as (
  select s.feature_id,s.minutes,p.ms,sum(p.n)::bigint n
  from window_buckets s cross join lateral private.duration_points(s.success_hist,s.duration_counts,s.complete_min,s.complete_max,s.mean_ms) p
  where s.kind='slow' group by 1,2,3
 ), medians as (
  select feature_id,minutes,sum(n) successes,
   (private.duration_quantiles(array_agg(ms order by ms),array_agg(n order by ms),array[0.5]))[1] p50
  from points group by 1,2
 ), totals as (
  select s.feature_id,s.kind,s.minutes,sum(s.total-s.client_errors) results,sum(s.failures) failures,
   sum(case when s.threshold_ms=s.slow_threshold_ms and s.result_count=s.total-s.client_errors
     and (s.failures=0 or s.slow_count=0 or s.duration_counts is distinct from '{}'::jsonb) then s.slow_count
    else coalesce((select coalesce(sum(value::int) filter(where key::int>s.slow_threshold_ms),0)
     from jsonb_each_text(s.duration_counts) having sum(value::int)=s.total-s.client_errors-s.failures),
     private.hist_above(s.success_hist,s.slow_threshold_ms),0) end) slow,
   max(s.bucket) latest,(array_agg(s.version order by s.bucket desc,s.version))[1] version
  from window_buckets s group by 1,2,3
 ), auto as (
  select t.feature_id,t.kind,t.minutes,t.results,t.failures,t.results-t.failures timed,coalesce(m.successes,0) successes,m.p50,t.slow,
   t.latest,t.version,false as consecutive from totals t left join medians m
   on t.kind='slow' and m.feature_id=t.feature_id and m.minutes=t.minutes
 ), deep as (
  select a.feature_id,k.kind,k.minutes,count(*) results,count(*) filter(where status='failure') failures,
   count(duration_ms) filter(where status='success') timed,count(duration_ms) filter(where status='success') successes,
   percentile_cont(0.5) within group(order by duration_ms) filter(where status='success') p50,
   count(*) filter(where status='success' and duration_ms>f.slow_threshold_ms) slow,
   max(ended_at) latest,(array_agg(version order by ended_at desc,attempt_id))[1] version,
   (array_agg(status order by ended_at desc,attempt_id))[1:3]=array['failure','failure','failure'] consecutive
  from public.attempts a join public.features f on f.id=a.feature_id and f.kind='deep' cross join windows k
  left join cutoffs c on c.feature_id=a.feature_id and c.kind=k.kind
  where a.app_id=target_app and ended_at between now()-interval '30 minutes' and now() and ended_at>=now()-k.minutes*interval '1 minute'
   and status in ('success','failure')
   and (c.closed_at is null or ended_at>c.closed_at) group by a.feature_id,k.kind,k.minutes,f.slow_threshold_ms
 ), missing as (
  select a.feature_id,count(*) tried,count(*) filter(where status='unconfirmed') missing,
   max(started_at) latest,(array_agg(version order by started_at desc,attempt_id))[1] version
  from public.attempts a left join cutoffs c on c.feature_id=a.feature_id and c.kind='unconfirmed'
  where a.app_id=target_app and started_at between now()-interval '1 hour' and now()
   and (c.closed_at is null or started_at>c.closed_at) group by a.feature_id
 ), observations as (
  select r.*,(r.kind='slow' and r.minutes=10 and r.timed>=5 and r.slow*2>=r.timed) cap_breached
  from (select * from auto union all select * from deep) r
 ), recent as (
  select distinct on (r.feature_id,r.kind) r.* from observations r
  join public.features f on f.id=r.feature_id left join public.baselines b on b.feature_id=r.feature_id
  where r.minutes=10 or r.kind='failure' or (b.p95_ms is not null and f.method is distinct from '*')
  -- A sparse short-window cap breach has its own evidence and takes priority.
  order by r.feature_id,r.kind,(r.minutes=10 and (r.cap_breached or r.successes>=10)) desc,r.minutes desc
 )
 select f.app_id,f.id feature_id,k.kind,
  case k.kind when 'failure' then (r.results>=5 and r.failures*5>=r.results) or r.consecutive
   when 'slow' then coalesce(r.cap_breached or
    (r.successes>=5 and b.p95_ms is not null and r.p50>b.p95_ms and r.p50>=private.slow_floor_ms(b.p50_ms)),false)
   else m.tried>=10 and m.missing*2>=m.tried end as breached,
  case k.kind when 'failure' then r.failures::numeric/nullif(r.results,0)
   when 'slow' then r.p50::numeric/nullif(coalesce(b.p50_ms,f.slow_threshold_ms),0)
   else m.missing::numeric/nullif(m.tried,0) end severity,
  case k.kind when 'failure' then jsonb_build_object('total',r.results,'failures',r.failures,'consecutive',r.consecutive)
   when 'slow' then jsonb_build_object('total',r.timed,'p50',r.p50,'baseline',b.p50_ms,'baseline_p50',b.p50_ms,
    'baseline_p95',b.p95_ms,'window',coalesce(r.minutes,10),'slow',r.slow,'threshold',f.slow_threshold_ms,
    'timing_basis',case when f.kind='deep' then 'deep' else 'handler' end,
    'slow_rule',case when r.successes>=5 and r.p50>b.p95_ms and r.p50>=private.slow_floor_ms(b.p50_ms)
      then 'relative' else 'absolute' end)
   else jsonb_build_object('total',m.tried,'unconfirmed',m.missing) end metric,
  case when k.kind='unconfirmed' then m.version else r.version end version,
  case when k.kind='unconfirmed' then m.latest else r.latest end latest
 from public.features f cross join (values ('failure'),('slow'),('unconfirmed')) k(kind)
 left join public.baselines b on b.feature_id=f.id and f.method is distinct from '*' left join recent r on r.feature_id=f.id and r.kind=k.kind
 left join missing m on m.feature_id=f.id where f.app_id=target_app and (k.kind<>'unconfirmed' or f.kind='deep');
$$;
-- Features with measured queue time, per timing basis.
create or replace function private.method_signals_for(target_app uuid)
returns table(feature_id uuid,breached boolean,severity numeric,version text,latest timestamptz,metric jsonb)
language sql stable set search_path='' as $$
 with recent as materialized (
   select p.*,f.slow_threshold_ms,coalesce(p.bucket>cut.closed_at,true) eligible
   from private.latency_profiles p join public.features f on f.id=p.feature_id
   left join lateral (select max(i.closed_at) closed_at from public.incidents i where i.feature_id=p.feature_id
     and i.kind='slow' and i.status in ('quiet','resolved') and i.closed_at>=now()-interval '1 hour') cut on true
   where p.app_id=target_app and p.bucket between date_bin('5 minutes',now()-interval '30 minutes',timestamptz 'epoch') and now()
 ), points as materialized (
   select p.feature_id,p.inclusive,p.bucket,p.version,p.slow_threshold_ms,p.slow_count,p.threshold_ms,d.*
   from recent p cross join lateral private.duration_points(p.hist,p.counts,p.lo,p.hi,p.mean_ms) d where p.eligible
 ), windows as (
   select p.*,w.minutes from points p cross join (values(10),(30)) w(minutes)
   where w.minutes=30 or p.bucket>=date_bin('5 minutes',now()-interval '10 minutes',timestamptz 'epoch')+interval '5 minutes'
 ), samples as (
   select feature_id,inclusive,minutes,ms,sum(n)::bigint n,max(bucket) stamp,
     (array_agg(version order by bucket desc,version))[1] version,max(slow_threshold_ms) threshold
   from windows group by 1,2,3,4
 ), slow_counts as (
   select feature_id,inclusive,minutes,sum(over_limit) over_limit from (
     select feature_id,inclusive,minutes,bucket,version,
       case when threshold_ms=slow_threshold_ms then slow_count else coalesce(sum(n) filter(where ms>slow_threshold_ms),0) end over_limit
     from windows group by feature_id,inclusive,minutes,bucket,version,threshold_ms,slow_threshold_ms,slow_count
   ) buckets group by 1,2,3
 ), metrics as (
   select feature_id,inclusive,minutes,sum(n)::bigint total,max(stamp) latest,
     (array_agg(version order by stamp desc,version))[1] version,max(threshold) threshold,
     (private.duration_quantiles(array_agg(ms order by ms),array_agg(n order by ms),array[0.5]))[1] p50
   from samples group by 1,2,3

 ), ranked as (
   select distinct on (m.feature_id,m.inclusive) m.*,b.p50 usual,b.p95 upper_ms,c.over_limit
   from metrics m join slow_counts c using(feature_id,inclusive,minutes)
   left join private.latency_baselines b using(feature_id,inclusive)
   where m.minutes=10 or b.p95 is not null
   order by m.feature_id,m.inclusive,(m.minutes=10 and total>=10) desc,m.minutes desc
 ), absolute_counts as (
   select m.feature_id,sum(total) total,sum(over_limit) over_limit,
     case when bool_and(m.inclusive) then 'inclusive' when bool_or(m.inclusive) then 'mixed' else 'handler' end basis
   from metrics m join slow_counts c using(feature_id,inclusive,minutes)
   where minutes=10 group by m.feature_id having sum(total)>=5 and sum(over_limit)*2>=sum(total)
 ), combined as (
   select s.feature_id,s.ms,sum(s.n)::bigint n,max(s.stamp) stamp,max(s.threshold) threshold,
     (array_agg(s.version order by s.stamp desc,s.version))[1] version
   from samples s join absolute_counts a on a.feature_id=s.feature_id where s.minutes=10 group by 1,2
 ), absolute_metrics as (
   select feature_id,max(stamp) latest,max(threshold) threshold,(array_agg(version order by stamp desc,version))[1] version,
     (private.duration_quantiles(array_agg(ms order by ms),array_agg(n order by ms),array[0.5]))[1] p50
   from combined group by feature_id
 ), signals as (
   select feature_id,coalesce(total>=5 and p50>upper_ms and p50>=private.slow_floor_ms(usual),false) breached,
     p50::numeric/nullif(coalesce(usual,threshold),0) severity,version,latest,total,p50,usual,upper_ms,minutes,over_limit,threshold,
     case when inclusive then 'inclusive' else 'handler' end basis,'relative' rule
   from ranked union all
   select a.feature_id,true,m.p50::numeric/nullif(m.threshold,0),m.version,m.latest,a.total,m.p50,null,null,10,
     a.over_limit,m.threshold,a.basis,'absolute' from absolute_counts a join absolute_metrics m using(feature_id)
 )
 select distinct on (feature_id) feature_id,breached,severity,version,latest,
   jsonb_build_object('total',total,'p50',p50,'baseline',usual,'baseline_p50',usual,'baseline_p95',upper_ms,
   'window',minutes,'slow',over_limit,'threshold',threshold,'timing_basis',basis,'slow_rule',rule) metric
 from signals order by feature_id,breached desc,(rule='relative') desc,(basis='inclusive') desc,severity desc;
$$;
-- The no-baseline fallbacks (renamed signals_before_client_errors in 20261130011000).
-- Their entry gate was "recent median >= 500 ms"; with a 200 ms floor the provisional
-- rule can open from 200 ms, so the gate follows it.
create or replace function private.signals_before_client_errors(target_app uuid) returns table(app_id uuid,feature_id uuid,kind text,
 breached boolean,severity numeric,metric jsonb,version text,latest timestamptz)
language plpgsql stable set search_path='' set plan_cache_mode=force_custom_plan as $$
#variable_conflict use_column
declare
 signal record;
 usual record;
 recent_p50 numeric;
begin
 for signal in select s.* from private.signals_before_provisional(target_app) s loop
  -- Without a baseline the earlier rules report the ten-minute window.
  if signal.kind='slow' and not coalesce(signal.breached,false) and signal.version is not null
   and signal.metric->>'source'='client' and signal.metric->>'baseline_p95' is null
   and signal.metric->>'slow_rule' is distinct from 'saturation'
   and (signal.metric->>'total')::bigint>=5 and (signal.metric->>'p50')::numeric>=200
   and exists(select from public.features f where f.app_id=signal.app_id and f.id=signal.feature_id and f.method is distinct from '*')
   and not exists(select from public.incidents i where i.feature_id=signal.feature_id and i.kind='slow' and i.status='open'
    and i.metric_at_open->>'slow_rule' is distinct from 'no_baseline' and i.metric_at_open->>'slow_rule' is distinct from 'provisional') then
   recent_p50 := (signal.metric->>'p50')::numeric;
   select b.* into usual from private.provisional_baseline(signal.feature_id,signal.metric->>'timing_basis') b;
   if found then
    if recent_p50>usual.p95 and recent_p50>=private.slow_floor_ms(usual.p50) then
     signal.breached := true;
     signal.severity := recent_p50/nullif(usual.p50,0);
     signal.metric := signal.metric||jsonb_build_object('slow_rule','provisional','baseline',usual.p50,
      'baseline_p50',usual.p50,'baseline_p95',usual.p95,'baseline_samples',usual.n);
    end if;
   -- A feature that is simply slow gets one notice. Once its owner dismisses it,
   -- or it goes quiet, the same version stays unflagged for seven days; a new
   -- version, or a week later, may open it again. Quiet is not proof of speed:
   -- no traffic also keeps a feature under the floor for two hours. Only a
   -- verified fix (resolved) never holds the floor back.
   elsif recent_p50>=2000 and not exists(select from public.incidents i where i.app_id=signal.app_id
     and i.feature_id=signal.feature_id and i.kind='slow' and i.metric_at_open->>'slow_rule'='no_baseline'
     and i.status in ('dismissed','quiet') and i.opened_version=signal.version
     and i.closed_at>=now()-interval '7 days') then
    signal.breached := true;
    signal.severity := recent_p50/2000;
    -- threshold becomes the bound a result must stay under to count as recovered;
    -- slow still counts successes above the feature's own cap.
    signal.metric := signal.metric||jsonb_build_object('slow_rule','no_baseline','floor_ms',2000,
     'threshold',least((signal.metric->>'threshold')::int,2000));
   end if;
  end if;
  app_id := signal.app_id; feature_id := signal.feature_id; kind := signal.kind; breached := signal.breached;
  severity := signal.severity; metric := signal.metric; version := signal.version; latest := signal.latest;
  return next;
 end loop;
end $$;
-- Onset bucket for the relative rule (renamed first_slow_bucket_with_baseline in 20261130010800).
create or replace function private.first_slow_bucket_with_baseline(issue public.incidents) returns timestamptz
language sql stable set search_path='' as $$
  -- Use the opening window and thresholds, even if the owner has since changed them.
  with opening as (
   select coalesce((issue.metric_at_open->>'window')::int,30) minutes,
    coalesce(max(i.closed_at),'-infinity'::timestamptz) previous_close
   from public.incidents i where i.feature_id=issue.feature_id and i.kind='slow' and i.status in ('resolved','quiet')
    and i.closed_at between issue.opened_at-interval '1 hour' and issue.opened_at and i.id<>issue.id
  ), auto as materialized (
   select s.*,(issue.metric_at_open->>'threshold')::int cap from private.speed_buckets s
   cross join opening o
   where s.app_id=issue.app_id and s.feature_id=issue.feature_id and s.bucket>o.previous_close
    and s.bucket between date_bin('5 minutes',issue.opened_at-o.minutes*interval '1 minute','epoch')
     + case when o.minutes=10 then interval '5 minutes' else interval '0' end and issue.opened_at
  ), deep as (
   select date_bin('5 minutes',a.ended_at,'epoch') bucket,a.duration_ms ms from public.attempts a
   cross join opening o
   where a.app_id=issue.app_id and a.feature_id=issue.feature_id and a.status='success' and a.ended_at>o.previous_close
    and a.duration_ms is not null and a.ended_at between issue.opened_at-o.minutes*interval '1 minute' and issue.opened_at
  ), points as (
   select s.bucket,p.ms,p.n from auto s
   cross join lateral private.duration_points(s.success_hist,s.duration_counts,s.complete_min,s.complete_max,s.mean_ms) p
   union all select bucket,ms,1 from deep
  ), medians as (
   select bucket,(private.duration_quantiles(array_agg(ms order by ms),array_agg(n::bigint order by ms),array[0.5]))[1] p50
   from points group by bucket
  ), caps as (
   -- The detector uses exact threshold counters when available, including for a 50/50 tie.
   select s.bucket,s.total-s.client_errors-s.failures timed,
    case when s.threshold_ms=s.cap and s.result_count=s.total-s.client_errors
      and (s.failures=0 or s.slow_count=0 or s.duration_counts is distinct from '{}'::jsonb) then s.slow_count
     else coalesce((select coalesce(sum(value::int) filter(where key::int>s.cap),0)
      from jsonb_each_text(s.duration_counts) having sum(value::int)=s.total-s.client_errors-s.failures),
      private.hist_above(s.success_hist,s.cap),0) end slow
   from auto s
   union all select bucket,1,(ms>(issue.metric_at_open->>'threshold')::int)::int from deep
  ), abnormal as (
   select bucket from caps where (issue.metric_at_open->>'window')::int=10
    and (issue.metric_at_open->>'total')::int>=5
    and (issue.metric_at_open->>'slow')::bigint*2>=(issue.metric_at_open->>'total')::int
   group by bucket having sum(timed)>0 and sum(slow)*2>=sum(timed)
   union all
   select bucket from medians where (select sum(n) from points)>=5
    and (issue.metric_at_open->>'p50')::numeric>(issue.metric_at_open->>'baseline_p95')::int
    and (issue.metric_at_open->>'p50')::numeric>=private.slow_floor_ms(coalesce(issue.metric_at_open->>'baseline_p50',issue.metric_at_open->>'baseline')::numeric)
    and p50>(issue.metric_at_open->>'baseline_p95')::int
    and p50>=private.slow_floor_ms(coalesce(issue.metric_at_open->>'baseline_p50',issue.metric_at_open->>'baseline')::numeric)
  )
  select min(bucket) from abnormal;
$$;
-- Recovery streak for client results (renamed request_verification_progress in 20261129006503).
create or replace function private.request_verification_progress(issue public.incidents)
returns table(version text,consecutive_successes integer,latest_duration_ms integer,latest_success boolean)
language sql stable set search_path='' as $$
 select v.version,coalesce(array_position(proof.qualified,false)-1,cardinality(proof.qualified),0) as streak,
  proof.durations[1],proof.successes[1]
 from public.app_versions v join public.features f on f.id=issue.feature_id
 cross join lateral (
  select coalesce(issue.metric_at_open->>'timing_basis',case when f.kind='deep' then 'deep' else 'handler' end) basis,
    (issue.metric_at_open->>'baseline_p95')::bigint upper_ms,
    (issue.metric_at_open->>'baseline_p50')::bigint usual_ms,
    coalesce((issue.metric_at_open->>'threshold')::int,f.slow_threshold_ms) threshold
 ) opening
 cross join lateral (
  -- A qualifying result must also be on the healthy side of the opening rule.
  select array_agg(success and (issue.kind<>'slow' or coalesce(
    (opening.basis in ('deep','mixed') or coalesce(inclusive,false)=(opening.basis='inclusive'))
    and ms<=least(opening.threshold,
      case when issue.metric_at_open->>'slow_rule'='absolute' then (issue.metric_at_open->>'threshold')::int
        else greatest(opening.upper_ms,private.slow_floor_ms(opening.usual_ms)-1) end),false))
    order by rank) qualified,array_agg(ms order by rank) durations,array_agg(success order by rank) successes
  from (
   select success,ms,inclusive,row_number() over w as rank from (
    select a.result_received_at stamp,0::bigint position,a.status='success' success,a.duration_ms ms,null::boolean inclusive
    from public.attempts a where a.feature_id=f.id and a.version=v.version and a.status in ('success','failure')
     and a.result_received_at>greatest(issue.opened_at,issue.volume_recovered_at)
    union all
    select r.received_at,r.position,r.success,r.ms,r.inclusive
    from private.latest_results r
    where r.app_id=v.app_id and r.feature_id=f.id and r.version=v.version
     and r.received_at>greatest(issue.opened_at,issue.volume_recovered_at)
   ) events window w as (order by stamp desc,position desc,success,ms desc)
   order by stamp desc,position desc,success,ms desc limit 5
  ) last_results
 ) proof
 where v.app_id=issue.app_id and v.version<>issue.opened_version and v.last_seen_at>issue.opened_at
  and (issue.resolved_version is null or v.version=issue.resolved_version)
 order by (cardinality(proof.qualified)=5 and array_position(proof.qualified,false) is null) desc nulls last,
  v.last_seen_at desc,v.version limit 1
$$;
-- 'again' in the AI view: the latest result is on the slow side of the opening rule.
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
   (i.kind='slow' and progress.latest_duration_ms>least(f.slow_threshold_ms,
     greatest(baseline.p95_ms,private.slow_floor_ms(baseline.p50_ms)-1)))) then 'again'
  when exists(select from public.notifications where incident_id=i.id and event='worse') then 'worse' else 'first' end,
 'consecutive',i.metric_at_open->'consecutive'='true'::jsonb,'evidence',evidence,
 'step',(select private.step_name(a.step) from public.attempts a where a.app_id=i.app_id and a.feature_id=f.id
  and a.ended_at between cutoff and coalesce(i.closed_at,now()) and a.status='failure' and a.step is not null order by a.ended_at desc limit 1),
 'errors',(select coalesce(jsonb_agg(to_jsonb(s) order by s.at desc),'[]') from (
  select e.at,private.error_kind(e.error_kind) error_kind,private.error_name(e.message) message
  from public.error_samples e where e.app_id=i.app_id and e.feature_id=f.id and e.at between cutoff and coalesce(i.closed_at,now())
  order by e.at desc,e.id limit 5) s));
end $$;
-- External probes: recovery, opening rule and the affected-probe snapshot.
create or replace function private.external_recovered(issue public.incidents) returns boolean
language sql stable set search_path='' as $$
 with affected as (
  select value::uuid external_probe_id from jsonb_array_elements_text(case when jsonb_typeof(issue.metric_at_open->'external_probe'->'affected')='array'
   then issue.metric_at_open->'external_probe'->'affected' else '[]'::jsonb end)
  ), healthy as (
  select a.*,a.status='success' and (issue.kind<>'slow' or a.duration_ms<=least(
   (issue.metric_at_open->>'threshold')::int,
   case when issue.metric_at_open->>'slow_rule'='relative' then greatest((issue.metric_at_open->>'baseline_p95')::int,
    private.slow_floor_ms((issue.metric_at_open->>'baseline_p50')::int)-1) end)) as ok
  from private.external_results a where a.feature_id=issue.feature_id and a.ended_at>issue.opened_at
 ), streaks as (
  select a.external_probe_id,count(*) as n,max(a.ended_at)-min(a.ended_at) as span
  from healthy a where a.ok and not exists(select from healthy b where b.external_probe_id=a.external_probe_id
    and not b.ok and b.ended_at>=a.ended_at)
  group by a.external_probe_id
 )
 select exists(select from affected) and not exists(select from affected f where not exists(
  select from streaks s where s.external_probe_id=f.external_probe_id and s.n>=5 and s.span>=interval '5 minutes'))
$$;
create or replace function private.external_signals_for(target_app uuid) returns table(app_id uuid,feature_id uuid,kind text,
 breached boolean,severity numeric,metric jsonb,version text,latest timestamptz)
language sql stable set search_path='' as $$
 with recent as materialized (
  select r.*, f.slow_threshold_ms from private.external_results r
  join public.features f on f.id=r.feature_id
  where r.app_id=target_app and r.ended_at between now()-interval '30 minutes' and now()
 ), windows(kind,minutes) as (values ('failure',30),('slow',10),('slow',30)), samples as (
  select r.*,w.kind,w.minutes,
   count(*) filter(where status='failure') over last_three=3 as streak
  from recent r cross join windows w
  where r.ended_at>=now()-w.minutes*interval '1 minute' and not exists(
   select from public.incidents i where i.feature_id=r.feature_id and i.kind=w.kind
    and i.closed_at>=r.ended_at and i.metric_at_open->>'source'='external')
  window last_three as (partition by r.feature_id,w.kind,w.minutes order by r.ended_at,r.attempt_id rows between 2 preceding and current row)
 ), totals as (
  select s.feature_id,s.kind,s.minutes,s.slow_threshold_ms,count(*) n,count(*) filter(where status='failure') failures,
   bool_or(streak) consecutive,count(*) filter(where status='success' and duration_ms>slow_threshold_ms) slow,
   percentile_cont(0.5) within group(order by duration_ms) filter(where status='success') p50,
   (array_agg(s.version order by ended_at desc,attempt_id desc))[1] version,max(ended_at) latest
  from samples s group by s.feature_id,s.kind,s.minutes,s.slow_threshold_ms
 ), baseline as (
  select r.feature_id,percentile_cont(array[0.5,0.95]) within group(order by duration_ms) q
  from private.external_results r where r.app_id=target_app and status='success'
   and ended_at between now()-interval '1 day' and now()-interval '10 minutes'
   and not exists(select from public.incidents i where i.feature_id=r.feature_id and i.metric_at_open->>'source'='external'
     and r.ended_at>=i.opened_at and (i.closed_at is null or r.ended_at<i.closed_at))
  group by r.feature_id having count(*)>=30
 ), rules as (
  select t.*,round(b.q[1])::int baseline_p50,round(b.q[2])::int baseline_p95,
   t.minutes=10 and t.n-t.failures>=5 and t.slow*2>=t.n-t.failures cap,
   t.n-t.failures>=5 and t.p50>round(b.q[2]) and t.p50>=private.slow_floor_ms(round(b.q[1])) relative
  from totals t left join baseline b using(feature_id)
 ), chosen as (
  select distinct on (r.feature_id,r.kind) r.* from rules r
  where r.kind='failure' or r.minutes=10 or r.baseline_p95 is not null
  order by r.feature_id,r.kind,(r.minutes=10 and (r.cap or r.n-r.failures>=10)) desc,r.minutes desc
 )
 select target_app,r.feature_id,r.kind,
  case when r.kind='failure' then r.consecutive or (r.n>=5 and r.failures*5>=r.n) else r.cap or coalesce(r.relative,false) end,
  case when r.kind='failure' then r.failures::numeric/r.n else r.p50::numeric/nullif(coalesce(r.baseline_p50,r.slow_threshold_ms),0) end,
  jsonb_build_object('source','external','window',r.minutes) || case when r.kind='failure' then
   jsonb_build_object('total',r.n,'failures',r.failures,'consecutive',r.consecutive)
   else jsonb_build_object('total',r.n-r.failures,'p50',r.p50,'slow',r.slow,'threshold',r.slow_threshold_ms,
    'timing_basis','deep','baseline',r.baseline_p50,'baseline_p50',r.baseline_p50,'baseline_p95',r.baseline_p95,
    'slow_rule',case when r.relative then 'relative' else 'absolute' end) end,r.version,r.latest
 from chosen r
$$;
create or replace function private.snapshot_external_probe() returns trigger language plpgsql set search_path='' as $$
declare evidence jsonb;
begin
 select jsonb_build_object('total',count(*),
  'timeouts',count(*) filter(where error_kind='timeout'),
  'outside_ms',percentile_disc(0.5) within group(order by duration_ms),
  'server_ms',(select private.hist_percentile(private.sum_hists(jsonb_agg(t.server_hist)),0.5) from public.feature_timing_5m t
   where t.app_id=new.app_id and t.server_hist is not null and (t.feature_id=new.feature_id or exists(
    select from public.external_probes p join public.features f on f.app_id=p.app_id and f.kind='auto' and f.method='GET'
     and f.route=coalesce(nullif(regexp_replace(p.url,'^https://[^/]+',''),''),'/')
    where p.feature_id=new.feature_id and f.id=t.feature_id)) and t.bucket between new.opened_at-interval '30 minutes' and new.opened_at))
 into evidence from private.external_results where feature_id=new.feature_id and ended_at between new.opened_at-interval '30 minutes' and new.opened_at
 having count(*)>0;
 evidence:=evidence||jsonb_build_object('affected',coalesce((
   select jsonb_agg(distinct a.external_probe_id) from private.external_results a where a.feature_id=new.feature_id
    and (a.status='failure' and new.kind='failure' or a.status='success' and new.kind='slow' and a.duration_ms>case
      when new.metric_at_open->>'slow_rule'='relative' then least((new.metric_at_open->>'threshold')::int,
       greatest((new.metric_at_open->>'baseline_p95')::int,private.slow_floor_ms((new.metric_at_open->>'baseline_p50')::int)-1))
      else (new.metric_at_open->>'threshold')::int end)
    and a.ended_at between new.opened_at-(new.metric_at_open->>'window')::int*interval '1 minute' and new.opened_at
    and not exists(select from public.incidents i where i.feature_id=a.feature_id and i.kind=new.kind
     and i.metric_at_open->>'source'='external' and i.closed_at>=a.ended_at)), '[]'::jsonb));
 if evidence is not null then new.metric_at_open:=new.metric_at_open||jsonb_build_object('external_probe',evidence); end if;
 return new;
end $$;
