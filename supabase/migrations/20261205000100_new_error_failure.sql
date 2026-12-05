-- A new error name after a release counts as a failure (T105 ①).
-- The share rule (20% of five or more results) missed the Python trial on
-- 2026-12-05: right after a deploy, 4 of 42 memo reads answered 500 IndexError,
-- and the previous version had answered every request. A rare failure that only
-- the new version produces is a regression the developer wants to hear about.
-- Open a failure incident below 20% only when all of these hold:
--   new version:   the version was first seen within 24 hours and the feature ran
--                  20 or more requests on an earlier version within seven days;
--   repeated:      one error name (message, else error_kind) of a 5xx answer was
--                  sampled at three or more different seconds in the last 30 minutes,
--                  and those samples fall in three or more different minutes or the
--                  first and the last are five minutes or more apart. A few seconds
--                  of 5xx while a deploy swaps processes is a burst, not a repeat;
--   new name:      no earlier version of the feature has a sample with that name;
--   enough load:   the new version served 20 or more requests of the feature in
--                  the window (3 of 15 is already 20%, so a smaller count adds nothing).
-- 4xx answers, the mixed other (*) bucket and samples before the last closed failure
-- incident of the feature stay out. An error the previous version already had keeps
-- the existing share rule, so a feature that fails now and then never opens on it.
-- A 5xx sample without a message or error_kind has no name and is not seen here.

create function private.new_error_failures(target_app uuid)
returns table(feature_id uuid,severity numeric,metric jsonb,version text,latest timestamptz)
language sql stable set search_path='' as $$
 with cutoffs as (
  select i.feature_id,max(i.closed_at) closed_at from public.incidents i
  where i.app_id=target_app and i.kind='failure' and i.status in ('resolved','quiet') group by i.feature_id
 ), named as materialized (
  select e.feature_id,e.version,coalesce(e.message,e.error_kind) error_name,e.at,e.http_status
  from public.error_samples e
  join public.features f on f.app_id=e.app_id and f.id=e.feature_id
  join public.app_versions v on v.app_id=e.app_id and v.version=e.version
  left join cutoffs c on c.feature_id=e.feature_id
  where e.app_id=target_app and f.kind='auto' and f.method is distinct from '*'
   and e.http_status between 500 and 599 and coalesce(e.message,e.error_kind) is not null
   and e.at>=now()-interval '30 minutes' and e.at<=now()
   and v.first_seen_at>=now()-interval '24 hours'
   and (c.closed_at is null or e.at>c.closed_at)
 ), repeated as (
  select n.feature_id,n.version,n.error_name,count(*)::int error_count,min(n.at) first_at,max(n.at) latest,
   mode() within group(order by n.http_status) http_status
  from named n group by n.feature_id,n.version,n.error_name
  having count(distinct date_trunc('second',n.at))>=3
   and (count(distinct date_trunc('minute',n.at))>=3 or max(n.at)-min(n.at)>=interval '5 minutes')
 ), judged as (
  select r.*,w.total,w.failures,prev.version previous_version,prev.total previous_total
  from repeated r
  join public.app_versions v on v.app_id=target_app and v.version=r.version
  cross join lateral (
   select coalesce(sum(s.total),0)::bigint total,coalesce(sum(s.failures),0)::bigint failures
   from public.stats_5m s where s.app_id=target_app and s.feature_id=r.feature_id and s.version=r.version
    and s.bucket>=date_bin('5 minutes',now()-interval '30 minutes',timestamptz 'epoch') and s.bucket<=now()
  ) w
  cross join lateral (
   -- The version the feature ran on last before this one.
   select s.version,sum(s.total)::bigint total from public.stats_5m s
   join public.app_versions pv on pv.app_id=s.app_id and pv.version=s.version
   where s.app_id=target_app and s.feature_id=r.feature_id and s.version<>r.version
    and pv.first_seen_at<v.first_seen_at and s.bucket>=now()-interval '7 days'
   group by s.version order by max(s.bucket) desc,s.version limit 1
  ) prev
  where w.total>=20 and prev.total>=20
   and not exists(select from public.error_samples e join public.app_versions ev on ev.app_id=e.app_id and ev.version=e.version
    where e.app_id=target_app and e.feature_id=r.feature_id and e.version<>r.version and ev.first_seen_at<v.first_seen_at
     and coalesce(e.message,e.error_kind)=r.error_name)
 )
 select distinct on (j.feature_id) j.feature_id,round(greatest(j.failures,j.error_count)::numeric/j.total,3),
  jsonb_build_object('failure_rule','new_error','window',30,'total',j.total,'failures',greatest(j.failures,j.error_count),
   'consecutive',false,'error_name',j.error_name,'error_count',j.error_count,'http_status',j.http_status,
   'new_error_since',j.first_at,'previous_version',j.previous_version,'previous_total',j.previous_total),
  j.version,j.latest
 from judged j
 order by j.feature_id,j.error_count desc,j.latest desc,j.error_name
$$;
revoke all on function private.new_error_failures(uuid) from public,anon,authenticated,service_role;

-- Same layering as the 4xx surge: earlier rules decide first, and a new error only
-- fills in a client failure signal they left unbreached on a feature without an
-- open failure incident from another rule.
alter function private.signals_for(uuid) rename to signals_before_new_errors;
create function private.signals_for(target_app uuid) returns table(app_id uuid,feature_id uuid,kind text,
 breached boolean,severity numeric,metric jsonb,version text,latest timestamptz)
language sql stable set search_path='' as $$
 select s.app_id,s.feature_id,s.kind,
  case when n.feature_id is null then s.breached else true end,
  case when n.feature_id is null then s.severity else n.severity end,
  case when n.feature_id is null then s.metric else coalesce(s.metric,'{}'::jsonb)||n.metric end,
  case when n.feature_id is null then s.version else n.version end,
  case when n.feature_id is null then s.latest else n.latest end
 from private.signals_before_new_errors(target_app) s
 left join private.new_error_failures(target_app) n on n.feature_id=s.feature_id and s.kind='failure'
  and s.metric->>'source'='client' and not coalesce(s.breached,false)
  and not exists(select from public.incidents i where i.app_id=s.app_id and i.feature_id=s.feature_id and i.kind='failure'
   and i.status='open' and i.metric_at_open->>'failure_rule' is distinct from 'new_error')
$$;
revoke all on function private.signals_for(uuid),private.signals_before_new_errors(uuid) from public,anon,authenticated,service_role;
create or replace view private.evaluation_signals as
 select s.* from public.apps a cross join lateral private.signals_for(a.id) s;

-- The request quotes the first sampled error of the new name as the onset.
create or replace function private.snapshot_incident_start() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.kind='slow' then new.first_slow_bucket := private.first_slow_bucket(new);
 else new.first_failure_at := coalesce((new.metric_at_open->>'streak_start')::timestamptz,
  (new.metric_at_open->>'surge_start')::timestamptz,(new.metric_at_open->>'new_error_since')::timestamptz,
  private.first_failure_at(new,true));
 end if;
 return new;
end $$;
