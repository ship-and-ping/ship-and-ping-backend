-- T140: usual timings also leave out app-wide outages, not only the feature's own problems.
--
-- T137 hides records from 30 minutes before a slow or failure incident of the same feature until
-- it closes. A fault that slows the whole app (the trial app's memory leak) opened incidents on
-- three note features, but the weather feature's usual p95 was already inflated, so it opened
-- nothing and its 13 slow buckets (111 to 954 ms) stayed in its usual timings. Its usual p95 rose
-- to 620 to 638 ms over a 5 ms p50, and the next leak opened its incident last. The pollution
-- protected itself.
--
-- An app-wide window is a stretch of time in which at least two features of the app, and at least
-- half of its active features, are inside a T137 window (30 minutes before the earliest of
-- opened_at, first_slow_bucket and first_failure_at until close) at once. Active features are the
-- deep features, the automatic features with a record in the last seven days, and every feature
-- with a counted incident, so the count never falls below the features in a window. Every feature of
-- the app leaves out records inside an app-wide window, in addition to its own T137 windows.
-- A single feature that keeps failing does not thin the other features' samples, since one
-- feature never makes half of two or more.
--
-- When too few records remain, the existing rules still apply: fewer than 30 leaves the learned
-- baseline empty, provisional_baseline needs 20, and below that the no_baseline floor judges.
--
-- A baseline is relearned as soon as any slow or failure incident of the same app opens after it
-- was computed, so the feature that stayed closed is relearned when the others open.
-- Stored baselines are recomputed once at the end of this migration.

create or replace function private.app_outage_windows(target_app uuid, since timestamptz)
returns table(app_id uuid,began timestamptz,closed_at timestamptz)
language sql stable set search_path='' as $$
 with spans as (
  select i.app_id,i.feature_id,least(i.opened_at,i.first_slow_bucket,i.first_failure_at)-interval '30 minutes' began,
   coalesce(i.closed_at,'infinity') ended
  from public.incidents i
  where (target_app is null or i.app_id=target_app) and i.feature_id is not null and i.kind in ('slow','failure')
   and (i.closed_at is null or i.closed_at>=since)
 ), active as (
  select f.app_id,count(*) n from public.features f
  where f.app_id in (select s.app_id from spans s) and f.method is distinct from '*'
   and (f.kind='deep' or f.last_record_at>=now()-interval '7 days' or f.id in (select s.feature_id from spans s))
  group by 1
 ), edges as (
  select s.app_id,s.began at from spans s union select s.app_id,s.ended from spans s
 ), segments as (
  select e.app_id,e.at began,lead(e.at) over(partition by e.app_id order by e.at) ended from edges e
 ), covered as (
  select g.app_id,g.began,g.ended,count(distinct s.feature_id) n
  from segments g join spans s on s.app_id=g.app_id and s.began<=g.began and s.ended>=g.ended
  where g.ended is not null
  group by 1,2,3
 )
 select c.app_id,c.began,nullif(c.ended,'infinity') from covered c join active a on a.app_id=c.app_id
 where c.n>=2 and c.n*2>=a.n
$$;
revoke all on function private.app_outage_windows(uuid,timestamptz) from public,anon,authenticated,service_role;

create or replace function private.refresh_app_legacy(target_app uuid) returns void
language sql set search_path='' as $$
 with due as materialized (
  select f.id,f.kind,b.first_sample_at from public.features f left join public.baselines b on b.feature_id=f.id
  where (target_app is null or f.app_id=target_app) and f.method is distinct from '*'
    and not exists(select from private.queue_success_5m q where q.feature_id=f.id)
    and (b.p95_ms is null or b.computed_at<=now()-interval '6 hours'
      or exists(select from public.incidents i where i.app_id=f.app_id and i.kind in ('slow','failure') and i.opened_at>b.computed_at))
 ), outages as (
  select i.feature_id,least(i.opened_at,i.first_slow_bucket,i.first_failure_at)-interval '30 minutes' began,i.closed_at
  from public.incidents i join due on due.id=i.feature_id
  where i.kind in ('slow','failure') and (i.closed_at is null or i.closed_at>=now()-interval '7 days')
  union all
  select f.id,w.began,w.closed_at from private.app_outage_windows(target_app,now()-interval '7 days') w
  join public.features f on f.app_id=w.app_id join due on due.id=f.id
 ), deep as (
  select a.feature_id,count(*)::int n,min(a.ended_at) stamp,min(a.duration_ms) lo,max(a.duration_ms) hi,
   percentile_cont(array[0.5,0.9,0.95]) within group(order by a.duration_ms) quantiles
  from public.attempts a join due d on a.feature_id=d.id and d.kind='deep'
  where a.status='success' and a.duration_ms is not null and a.ended_at>=now()-interval '7 days' and a.ended_at<now()-interval '10 minutes'
   and not exists(select from outages i where i.feature_id=a.feature_id and a.ended_at>=i.began
    and (i.closed_at is null or a.ended_at<i.closed_at))
  group by 1
 ), profiles as materialized (
  select s.feature_id,s.success_hist,s.duration_counts,s.complete_min,s.complete_max,s.mean_ms,
   count(*) copies,min(s.bucket) stamp,min(s.min_ms) lo,max(s.max_ms) hi
  from private.speed_buckets s join due d on d.id=s.feature_id and d.kind='auto'
  where (target_app is null or s.app_id=target_app) and s.bucket>=now()-interval '7 days'
   and s.bucket<date_bin('5 minutes',now()-interval '10 minutes',timestamptz 'epoch') and s.success_hist is not null
   and not exists(select from outages i where i.feature_id=s.feature_id and s.bucket+interval '5 minutes'>i.began
    and (i.closed_at is null or s.bucket<i.closed_at))
  group by 1,2,3,4,5,6
 ), points as (
  select s.feature_id,p.ms,sum(p.n*s.copies)::bigint n,min(s.stamp) stamp,min(s.lo) lo,max(s.hi) hi
  from profiles s cross join lateral private.baseline_points(s.success_hist,s.duration_counts,s.complete_min,s.complete_max,s.mean_ms) p
  group by 1,2
 ), auto as (
  select feature_id,sum(n)::int n,min(stamp) stamp,min(lo) lo,max(hi) hi,
   private.duration_quantiles(array_agg(ms order by ms),array_agg(n order by ms),array[0.5,0.9,0.95]) quantiles
  from points group by feature_id
 ), observations as (
  select d.id,least(d.first_sample_at,s.stamp) first_stamp,coalesce(s.n,0) n,s.lo,s.hi,s.quantiles
  from due d left join (select * from deep union all select * from auto) s on s.feature_id=d.id
 )
 insert into public.baselines(feature_id,first_sample_at,sample_count,observed_min_ms,observed_max_ms,p50_ms,p90_ms,p95_ms,computed_at)
 select id,first_stamp,n,lo,hi,
  case when n>=30 then round(quantiles[1])::int end,case when n>=30 then round(quantiles[2])::int end,
  case when n>=30 then round(quantiles[3])::int end,now()
 from observations
 on conflict(feature_id) do update set first_sample_at=excluded.first_sample_at,sample_count=excluded.sample_count,
  observed_min_ms=excluded.observed_min_ms,observed_max_ms=excluded.observed_max_ms,
  p50_ms=excluded.p50_ms,p90_ms=excluded.p90_ms,p95_ms=excluded.p95_ms,computed_at=excluded.computed_at
$$;

create or replace function private.refresh_app_baselines(target_app uuid) returns void language plpgsql set search_path='' as $$
begin
 perform private.refresh_app_legacy(target_app);
 with due as materialized (
   select f.id feature_id,mode.inclusive from public.features f cross join (values(true),(false)) mode(inclusive)
   left join private.latency_baselines b on b.feature_id=f.id and b.inclusive=mode.inclusive
   where (target_app is null or f.app_id=target_app) and f.method<>'*' and exists(select from private.queue_success_5m q where q.feature_id=f.id)
     and (b.feature_id is null or b.next_check_at<=now()
       or exists(select from public.incidents i where i.app_id=f.app_id and i.kind in ('slow','failure') and i.opened_at>b.computed_at))
 ), outages as materialized (
   select i.feature_id,least(i.opened_at,i.first_slow_bucket,i.first_failure_at)-interval '30 minutes' began,i.closed_at
   from public.incidents i where i.feature_id in (select feature_id from due) and i.kind in ('slow','failure')
     and (i.closed_at is null or i.closed_at>=now()-interval '7 days')
   union all
   select f.id,w.began,w.closed_at from private.app_outage_windows(target_app,now()-interval '7 days') w
   join public.features f on f.app_id=w.app_id where f.id in (select feature_id from due)
 ), profiles as materialized (
   -- Collapse repeated five-minute distributions before expanding their points.
   select p.feature_id,p.inclusive,p.hist,p.counts,p.lo,p.hi,p.mean_ms,count(*) copies,min(p.bucket) first_at
   from due join private.latency_profiles p using(feature_id,inclusive)
   where (target_app is null or p.app_id=target_app) and p.bucket>=now()-interval '7 days'
     and p.bucket<date_bin('5 minutes',now()-interval '10 minutes',timestamptz 'epoch')
     and not exists(select from outages i where i.feature_id=p.feature_id
       and p.bucket+interval '5 minutes'>i.began and (i.closed_at is null or p.bucket<i.closed_at))
   group by 1,2,3,4,5,6,7
 ), points as (
   select p.feature_id,p.inclusive,d.ms,sum(d.n*p.copies)::bigint n,min(p.first_at) first_at
   from profiles p cross join lateral private.baseline_points(p.hist,p.counts,p.lo,p.hi,p.mean_ms) d group by 1,2,3
 ), summaries as (
   select feature_id,inclusive,sum(n) n,min(ms) lo,max(ms) hi,min(first_at) first_at,
     case when sum(n)>=30 then private.duration_quantiles(array_agg(ms order by ms),array_agg(n order by ms),array[0.5,0.9,0.95]) end p
   from points group by 1,2
 ), pending as (
   select p.feature_id,p.inclusive,min(p.bucket)+interval '15 minutes' eligible_at
   from due join private.latency_profiles p using(feature_id,inclusive)
   where (target_app is null or p.app_id=target_app) and p.bucket between date_bin('5 minutes',now()-interval '10 minutes',timestamptz 'epoch') and now()
   group by 1,2
 ), refreshed as (
   insert into private.latency_baselines as b(feature_id,inclusive,n,lo,hi,p50,p90,p95,first_at,computed_at,next_check_at)
   select d.feature_id,d.inclusive,coalesce(s.n,0),s.lo,s.hi,round(s.p[1]),round(s.p[2]),round(s.p[3]),s.first_at,now(),
     least(now()+interval '6 hours',case when coalesce(s.n,0)<30 then pending.eligible_at end)
   from due d left join summaries s using(feature_id,inclusive) left join pending using(feature_id,inclusive)
   on conflict(feature_id,inclusive) do update set n=excluded.n,lo=excluded.lo,hi=excluded.hi,
     p50=excluded.p50,p90=excluded.p90,p95=excluded.p95,first_at=excluded.first_at,computed_at=excluded.computed_at,
     next_check_at=excluded.next_check_at returning *
 )
 insert into public.baselines(feature_id,sample_count,p50_ms,p90_ms,p95_ms,observed_min_ms,observed_max_ms,first_sample_at,computed_at)
 select feature_id,n,p50,p90,p95,lo,hi,first_at,computed_at from refreshed where inclusive
 on conflict(feature_id) do update set sample_count=excluded.sample_count,p50_ms=excluded.p50_ms,p90_ms=excluded.p90_ms,
   p95_ms=excluded.p95_ms,observed_min_ms=excluded.observed_min_ms,observed_max_ms=excluded.observed_max_ms,
   first_sample_at=excluded.first_sample_at,computed_at=excluded.computed_at;
end $$;
revoke all on function private.refresh_app_legacy(uuid),private.refresh_app_baselines(uuid) from public,anon,authenticated,service_role;

create or replace function private.provisional_baseline(target_feature uuid, basis text)
returns table(n bigint,p50 integer,p95 integer)
language sql stable set search_path='' as $$
 with f as (
  select ft.id,ft.app_id,ft.kind,
   exists(select from private.queue_success_5m q where q.app_id=ft.app_id and q.feature_id=ft.id) enrolled
  from public.features ft where ft.id=target_feature
 ), outages as (
  select least(i.opened_at,i.first_slow_bucket,i.first_failure_at)-interval '30 minutes' began,i.closed_at
  from f join public.incidents i on i.app_id=f.app_id and i.feature_id=f.id
  where i.kind in ('slow','failure') and (i.closed_at is null or i.closed_at>=now()-interval '7 days')
  union all
  select w.began,w.closed_at from f cross join lateral private.app_outage_windows(f.app_id,now()-interval '7 days') w
 ), points as (
  select a.duration_ms ms,1::bigint n from f join public.attempts a on a.feature_id=f.id and a.app_id=f.app_id
  where f.kind='deep' and a.status='success' and a.duration_ms is not null
   and a.ended_at>=now()-interval '7 days' and a.ended_at<now()-interval '1 hour'
   and not exists(select from outages o where a.ended_at>=o.began and (o.closed_at is null or a.ended_at<o.closed_at))
  union all
  select p.ms,p.n::bigint from f join private.speed_buckets s on s.app_id=f.app_id and s.feature_id=f.id
  cross join lateral private.baseline_points(s.success_hist,s.duration_counts,s.complete_min,s.complete_max,s.mean_ms) p
  where f.kind='auto' and not f.enrolled and s.success_hist is not null
   and s.bucket>=now()-interval '7 days' and s.bucket<date_bin('5 minutes',now()-interval '1 hour',timestamptz 'epoch')
   and not exists(select from outages o where s.bucket+interval '5 minutes'>o.began and (o.closed_at is null or s.bucket<o.closed_at))
  union all
  -- Features with measured queue time keep the two timing bases apart.
  select d.ms,d.n::bigint from f join private.latency_profiles p on p.app_id=f.app_id and p.feature_id=f.id
  cross join lateral private.baseline_points(p.hist,p.counts,p.lo,p.hi,p.mean_ms) d
  where f.enrolled and basis in ('inclusive','handler') and p.inclusive=(basis='inclusive')
   and p.bucket>=now()-interval '7 days' and p.bucket<date_bin('5 minutes',now()-interval '1 hour',timestamptz 'epoch')
   and not exists(select from outages o where p.bucket+interval '5 minutes'>o.began and (o.closed_at is null or p.bucket<o.closed_at))
 ), weighted as (
  select ms,sum(n)::bigint n from points group by ms
 ), summary as (
  select sum(n)::bigint n,
   private.duration_quantiles(array_agg(ms order by ms),array_agg(n order by ms),array[0.5,0.95]) q
  from weighted
 )
 select s.n,round(s.q[1])::int,round(s.q[2])::int from summary s where s.n>=20
$$;
revoke all on function private.provisional_baseline(uuid,text) from public,anon,authenticated,service_role;

-- External probes: the usual probe time also skips the same feature's slow and failure incidents
-- from app records, since an outside call to a slow feature is slow too.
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
 ), outages as materialized (
  select i.feature_id,least(i.opened_at,i.first_slow_bucket,i.first_failure_at)-interval '30 minutes' began,i.closed_at
  from public.incidents i where i.app_id=target_app and i.kind in ('slow','failure')
   and (i.closed_at is null or i.closed_at>=now()-interval '1 day')
  union all
  select f.id,w.began,w.closed_at from private.app_outage_windows(target_app,now()-interval '1 day') w
  join public.features f on f.app_id=w.app_id
 ), baseline as (
  select r.feature_id,percentile_cont(array[0.5,0.95]) within group(order by duration_ms) q
  from private.external_results r where r.app_id=target_app and status='success'
   and ended_at between now()-interval '1 day' and now()-interval '10 minutes'
   and not exists(select from outages i where i.feature_id=r.feature_id
     and r.ended_at>=i.began and (i.closed_at is null or r.ended_at<i.closed_at))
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

-- Relearn every stored baseline once under the new exclusion.
update public.baselines set computed_at=least(computed_at,now()-interval '6 hours');
update private.latency_baselines set next_check_at='-infinity';
select private.refresh_baselines();
