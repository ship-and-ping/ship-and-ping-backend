-- A feature without a learned baseline (fewer than 30 successes in seven days)
-- was judged only by the five-second cap. Give it two fallbacks, in order:
--   provisional: the relative rule against 20 or more of its own earlier successes
--   no_baseline: a two-second median floor when there is no earlier record to compare
-- The overflow feature ('*') mixes unrelated routes and keeps the cap only.

-- The same seven-day input and outage exclusions as the learned baseline. It ends
-- an hour ago rather than ten minutes ago: a feature too quiet to collect five
-- successes in ten minutes is detected late, and the slow records from before
-- detection must not become its reference.
create function private.provisional_baseline(target_feature uuid, basis text)
returns table(n bigint,p50 integer,p95 integer)
language sql stable set search_path='' as $$
 with f as (
  select ft.id,ft.app_id,ft.kind,
   exists(select from private.queue_success_5m q where q.app_id=ft.app_id and q.feature_id=ft.id) enrolled
  from public.features ft where ft.id=target_feature
 ), outages as (
  select i.opened_at,i.closed_at from f join public.incidents i on i.app_id=f.app_id and i.feature_id=f.id
  where i.kind in ('slow','failure') and (i.closed_at is null or i.closed_at>=now()-interval '7 days')
 ), points as (
  select a.duration_ms ms,1::bigint n from f join public.attempts a on a.feature_id=f.id and a.app_id=f.app_id
  where f.kind='deep' and a.status='success' and a.duration_ms is not null
   and a.ended_at>=now()-interval '7 days' and a.ended_at<now()-interval '1 hour'
   and not exists(select from outages o where a.ended_at>=o.opened_at and (o.closed_at is null or a.ended_at<o.closed_at))
  union all
  select p.ms,p.n::bigint from f join private.speed_buckets s on s.app_id=f.app_id and s.feature_id=f.id
  cross join lateral private.baseline_points(s.success_hist,s.duration_counts,s.complete_min,s.complete_max,s.mean_ms) p
  where f.kind='auto' and not f.enrolled and s.success_hist is not null
   and s.bucket>=now()-interval '7 days' and s.bucket<date_bin('5 minutes',now()-interval '1 hour',timestamptz 'epoch')
   and not exists(select from outages o where s.bucket+interval '5 minutes'>o.opened_at and (o.closed_at is null or s.bucket<o.closed_at))
  union all
  -- Features with measured queue time keep the two timing bases apart.
  select d.ms,d.n::bigint from f join private.latency_profiles p on p.app_id=f.app_id and p.feature_id=f.id
  cross join lateral private.baseline_points(p.hist,p.counts,p.lo,p.hi,p.mean_ms) d
  where f.enrolled and basis in ('inclusive','handler') and p.inclusive=(basis='inclusive')
   and p.bucket>=now()-interval '7 days' and p.bucket<date_bin('5 minutes',now()-interval '1 hour',timestamptz 'epoch')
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

-- The earlier rules run as their own statement, so their plan is unchanged. Only
-- a feature they left unbreached, with no baseline and a recent median of at
-- least half a second, costs one more lookup. An incident the earlier rules
-- opened keeps their recovery path, so the fallbacks only judge features with no
-- open slow incident or one they opened themselves.
alter function private.signals_for(uuid) rename to signals_before_provisional;
create function private.signals_for(target_app uuid) returns table(app_id uuid,feature_id uuid,kind text,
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
   and (signal.metric->>'total')::bigint>=5 and (signal.metric->>'p50')::numeric>=500
   and exists(select from public.features f where f.app_id=signal.app_id and f.id=signal.feature_id and f.method is distinct from '*')
   and not exists(select from public.incidents i where i.feature_id=signal.feature_id and i.kind='slow' and i.status='open'
    and i.metric_at_open->>'slow_rule' is distinct from 'no_baseline' and i.metric_at_open->>'slow_rule' is distinct from 'provisional') then
   recent_p50 := (signal.metric->>'p50')::numeric;
   select b.* into usual from private.provisional_baseline(signal.feature_id,signal.metric->>'timing_basis') b;
   if found then
    if recent_p50>usual.p95 and recent_p50>=usual.p50+500 then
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
   where i.app_id=issue.app_id and i.feature_id=issue.feature_id and i.kind='slow' and i.status in ('resolved','quiet')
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
