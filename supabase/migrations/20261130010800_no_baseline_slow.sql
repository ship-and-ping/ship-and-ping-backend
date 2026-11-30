-- A feature without a learned baseline (fewer than 30 successes in seven days)
-- was judged only by the five-second cap. Give it two fallbacks, in order:
--   provisional: the relative rule against 20 or more of its own earlier successes
--   no_baseline: a two-second median floor when there is no earlier record to compare
-- The overflow feature ('*') mixes unrelated routes and keeps the cap only.

-- The same seven-day input and outage exclusions as the learned baseline. It ends
-- ten minutes ago, so the ten-minute detection window never feeds its own reference.
create function private.provisional_baseline(target_feature uuid, basis text)
returns table(n bigint,p50 integer,p95 integer)
language sql stable set search_path='' as $$
 with f as (
  select id,app_id,kind,exists(select from private.queue_success_5m q where q.feature_id=target_feature) enrolled
  from public.features where id=target_feature
 ), outages as (
  select i.opened_at,i.closed_at from public.incidents i
  where i.feature_id=target_feature and i.kind in ('slow','failure')
   and (i.closed_at is null or i.closed_at>=now()-interval '7 days')
 ), points as (
  select a.duration_ms ms,1::bigint n from f join public.attempts a on a.feature_id=f.id
  where f.kind='deep' and a.status='success' and a.duration_ms is not null
   and a.ended_at>=now()-interval '7 days' and a.ended_at<now()-interval '10 minutes'
   and not exists(select from outages o where a.ended_at>=o.opened_at and (o.closed_at is null or a.ended_at<o.closed_at))
  union all
  select p.ms,p.n::bigint from f join private.speed_buckets s on s.app_id=f.app_id and s.feature_id=f.id
  cross join lateral private.baseline_points(s.success_hist,s.duration_counts,s.complete_min,s.complete_max,s.mean_ms) p
  where f.kind='auto' and not f.enrolled and s.success_hist is not null
   and s.bucket>=now()-interval '7 days' and s.bucket<date_bin('5 minutes',now()-interval '10 minutes',timestamptz 'epoch')
   and not exists(select from outages o where s.bucket+interval '5 minutes'>o.opened_at and (o.closed_at is null or s.bucket<o.closed_at))
  union all
  -- Features with measured queue time keep the two timing bases apart.
  select d.ms,d.n::bigint from f join private.latency_profiles p on p.app_id=f.app_id and p.feature_id=f.id
  cross join lateral private.baseline_points(p.hist,p.counts,p.lo,p.hi,p.mean_ms) d
  where f.enrolled and basis in ('inclusive','handler') and p.inclusive=(basis='inclusive')
   and p.bucket>=now()-interval '7 days' and p.bucket<date_bin('5 minutes',now()-interval '10 minutes',timestamptz 'epoch')
   and not exists(select from outages o where p.bucket+interval '5 minutes'>o.opened_at and (o.closed_at is null or p.bucket<o.closed_at))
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

alter function private.signals_for(uuid) rename to signals_before_provisional;
create function private.signals_for(target_app uuid) returns table(app_id uuid,feature_id uuid,kind text,
 breached boolean,severity numeric,metric jsonb,version text,latest timestamptz)
language sql stable set search_path='' as $$
 with measured as materialized (select * from private.signals_before_provisional(target_app)),
 candidates as materialized (
  -- Without a baseline the earlier rules report the ten-minute window.
  select m.feature_id,(m.metric->>'p50')::numeric p50,(m.metric->>'threshold')::int cap,m.metric->>'timing_basis' basis
  from measured m join public.features f on f.id=m.feature_id and f.method is distinct from '*'
  where m.kind='slow' and not coalesce(m.breached,false) and m.version is not null
   and m.metric->>'source'='client' and m.metric->>'baseline_p95' is null
   and m.metric->>'slow_rule' is distinct from 'saturation'
   and (m.metric->>'total')::bigint>=5 and (m.metric->>'p50')::numeric>=500
 ), judged as (
  select c.*,b.n,b.p50 usual,b.p95 upper_ms,
   case when b.n is not null then c.p50>b.p95 and c.p50>=b.p50+500
    -- A feature that is simply slow gets one notice. Once its owner dismisses it
    -- or it goes quiet, wait for a baseline instead of opening it again.
    else c.p50>=2000 and not exists(select from public.incidents i where i.feature_id=c.feature_id and i.kind='slow'
     and i.metric_at_open->>'slow_rule'='no_baseline' and i.status in ('dismissed','quiet')) end breached
  from candidates c left join lateral private.provisional_baseline(c.feature_id,c.basis) b on true
 )
 select m.app_id,m.feature_id,m.kind,coalesce(j.breached,false) or m.breached,
  case when j.breached then j.p50/nullif(coalesce(j.usual,2000),0) else m.severity end,
  case when j.breached is not true then m.metric
   when j.n is not null then m.metric||jsonb_build_object('slow_rule','provisional','baseline',j.usual,
    'baseline_p50',j.usual,'baseline_p95',j.upper_ms,'baseline_samples',j.n)
   -- threshold becomes the bound a result must stay under to count as recovered;
   -- slow still counts successes above the feature's own cap.
   else m.metric||jsonb_build_object('slow_rule','no_baseline','floor_ms',2000,'threshold',least(j.cap,2000)) end,
  m.version,m.latest
 from measured m left join judged j on m.kind='slow' and j.feature_id=m.feature_id
$$;
revoke all on function private.signals_for(uuid) from public,anon,authenticated,service_role;
create or replace view private.evaluation_signals as
 select s.* from public.apps a cross join lateral private.signals_for(a.id) s;

-- The floor rule has no baseline to compare buckets with: its onset is the first
-- bucket of the opening window whose own median reached the floor.
alter function private.first_slow_bucket(public.incidents) rename to first_slow_bucket_with_baseline;
create function private.first_slow_bucket(issue public.incidents) returns timestamptz
language sql stable set search_path='' as $$
 select case when issue.metric_at_open->>'slow_rule'='no_baseline' then (
  with previous as (
   select coalesce(max(i.closed_at),'-infinity'::timestamptz) closed_at from public.incidents i
   where i.feature_id=issue.feature_id and i.kind='slow' and i.status in ('resolved','quiet')
    and i.closed_at between issue.opened_at-interval '1 hour' and issue.opened_at and i.id<>issue.id
  ), points as (
   select s.bucket,p.ms,p.n::bigint n from private.speed_buckets s cross join previous o
   cross join lateral private.duration_points(s.success_hist,s.duration_counts,s.complete_min,s.complete_max,s.mean_ms) p
   where s.app_id=issue.app_id and s.feature_id=issue.feature_id and s.bucket>o.closed_at
    and s.bucket between date_bin('5 minutes',issue.opened_at-interval '10 minutes',timestamptz 'epoch')+interval '5 minutes'
     and issue.opened_at
   union all
   select date_bin('5 minutes',a.ended_at,timestamptz 'epoch'),a.duration_ms,1 from public.attempts a cross join previous o
   where a.app_id=issue.app_id and a.feature_id=issue.feature_id and a.status='success' and a.duration_ms is not null
    and a.ended_at>o.closed_at and a.ended_at between issue.opened_at-interval '10 minutes' and issue.opened_at
  ), medians as (
   select bucket,(private.duration_quantiles(array_agg(ms order by ms),array_agg(n order by ms),array[0.5]))[1] p50
   from (select bucket,ms,sum(n)::bigint n from points group by bucket,ms) weighted group by bucket
  )
  select min(bucket) from medians where p50>=(issue.metric_at_open->>'floor_ms')::int
 ) else private.first_slow_bucket_with_baseline(issue) end
$$;
revoke all on function private.first_slow_bucket(public.incidents) from public,anon,authenticated,service_role;
