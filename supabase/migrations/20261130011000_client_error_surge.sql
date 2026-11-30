-- A surge of 4xx responses counts as a failure (T88).
-- 4xx stays out of the failure rate: a missing item is a normal answer. But when a
-- feature that rarely answers 4xx suddenly answers it to most requests, the page
-- behind it does not render (a browser app's own data file returning 404, or a
-- route that disappeared in a deploy). Open a failure incident only then:
--   usual:       at least 20 earlier requests in seven days, outside the recent window
--                and failure incidents. Open when the recent 4xx share reaches
--                max(50%, twice the usual share).
--   no_baseline: fewer than 20 earlier requests. Open only at 80% or more, and only
--                if the feature has answered successfully at least once in seven days
--                (a route that never worked, such as a scanner probe, never opens).
-- Both need five 4xx responses in the thirty-minute window. 401, 403 and 429 are
-- left out (sign-in, permission and rate limit), when opening and when resolving.

-- 4xx kept after leaving out 401/403/429. The collector samples every 401/403/429
-- but other 4xx only with an error name or kind, so a sampled share would also
-- count a bare 404 as excluded. Take out the sampled ones by count, and use their
-- share only when other 4xx were sampled too, or when the twenty kept samples per
-- feature and version may have dropped some.
create function private.kept_client_errors(target_app uuid,target_feature uuid,raw_errors bigint,since timestamptz,target_version text)
returns table(errors bigint,status integer)
language sql stable set search_path='' as $$
 select raw_errors-least(raw_errors,case when x.known-x.excluded>0 or x.known>=20
   then ceil(raw_errors*x.excluded::numeric/x.known)::bigint else x.excluded end),x.status
 from (select count(*) known,count(*) filter(where e.http_status in (401,403,429)) excluded,
   mode() within group(order by e.http_status) filter(where e.http_status not in (401,403,429)) status
  from public.error_samples e where e.app_id=target_app and e.feature_id=target_feature
   and e.http_status between 400 and 499 and e.at>=since and e.at<=now()
   and (target_version is null or e.version=target_version)) x
$$;
revoke all on function private.kept_client_errors(uuid,uuid,bigint,timestamptz,text) from public,anon,authenticated,service_role;

create function private.client_error_surges(target_app uuid)
returns table(feature_id uuid,severity numeric,metric jsonb,version text,latest timestamptz)
language sql stable set search_path='' as $$
 with bounds as materialized (
  select date_bin('5 minutes',now()-interval '30 minutes',timestamptz 'epoch') window_start
 ), cutoffs as (
  select i.feature_id,max(i.closed_at) closed_at from public.incidents i
  where i.app_id=target_app and i.kind='failure' and i.status in ('resolved','quiet') and i.closed_at>=now()-interval '1 hour'
  group by i.feature_id
 ), recent as materialized (
  -- The raw 4xx count bounds the kept count, so this cheap filter drops every
  -- feature without a possible surge before any sample or history is read.
  select f.id feature_id,max(c.closed_at) closed_at,sum(s.total)::bigint total,sum(s.failures)::bigint failures,
   sum(s.client_errors)::bigint raw_errors,min(s.bucket) filter(where s.client_errors>0) first_bucket,max(s.bucket) latest,
   (array_agg(s.version order by s.bucket desc,s.version))[1] version
  from public.features f cross join bounds b
  join public.stats_5m s on s.app_id=f.app_id and s.feature_id=f.id and s.bucket between b.window_start and now()
  left join cutoffs c on c.feature_id=f.id
  where f.app_id=target_app and f.kind='auto' and f.method is distinct from '*'
   and (c.closed_at is null or s.bucket>c.closed_at)
  group by f.id
  having sum(s.client_errors)>=5 and sum(s.client_errors)*2>=sum(s.total)
 ), counted as (
  select r.*,x.errors,x.status
  from recent r cross join bounds b cross join lateral private.kept_client_errors(target_app,r.feature_id,r.raw_errors,
   greatest(b.window_start,r.closed_at+interval '1 microsecond'),null) x
 ), usual as (
  -- The usual share keeps 401/403/429 in: it can only make the rule stricter.
  select c.*,u.total usual_total,u.errors usual_errors,u.succeeded
  from counted c cross join bounds b cross join lateral (
   select coalesce(sum(s.total),0)::bigint total,coalesce(sum(s.client_errors),0)::bigint errors,
    coalesce(bool_or(s.total>s.failures+s.client_errors),false) succeeded
   from public.stats_5m s where s.app_id=target_app and s.feature_id=c.feature_id
    and s.bucket>=now()-interval '7 days' and s.bucket<b.window_start
    and not exists(select from public.incidents i where i.app_id=target_app and i.feature_id=c.feature_id and i.kind='failure'
     and s.bucket+interval '5 minutes'>i.opened_at and (i.closed_at is null or s.bucket<i.closed_at))
  ) u
 ), judged as (
  select u.*,u.usual_total>=20 known_usual,
   case when u.usual_total>=20 then u.usual_errors::numeric/u.usual_total end usual_ratio,
   case when u.usual_total>=20 then greatest(0.5,2*u.usual_errors::numeric/u.usual_total) else 0.8 end threshold
  from usual u
 )
 select j.feature_id,round(j.errors::numeric/j.total,3),
  jsonb_build_object('failure_rule','client_error_surge','window',30,'total',j.total,'failures',j.errors,'consecutive',false,
   'client_errors',j.errors,'excluded_client_errors',j.raw_errors-j.errors,'server_failures',j.failures,
   'client_error_ratio',round(j.errors::numeric/j.total,3),'client_error_threshold',round(j.threshold,3),
   'usual_client_error_ratio',round(j.usual_ratio,3),'usual_total',j.usual_total,
   'client_error_basis',case when j.known_usual then 'usual' else 'no_baseline' end,
   'http_status',j.status,
   -- The still-open bucket mixes earlier requests in; it cannot date the onset before now.
   'surge_start',case when j.first_bucket>=date_bin('5 minutes',now(),timestamptz 'epoch') then now() else j.first_bucket end),
  j.version,j.latest
 from judged j
 where j.errors>=5 and j.errors>=j.threshold*j.total
  and (j.known_usual or j.succeeded or j.total>j.failures+j.raw_errors)
$$;
revoke all on function private.client_error_surges(uuid) from public,anon,authenticated,service_role;

-- The earlier failure rules decide first. A surge only fills in a client failure
-- signal they left unbreached, on a feature without an open failure incident from
-- another rule, so a 5xx incident keeps its own metrics and recovery.
alter function private.signals_for(uuid) rename to signals_before_client_errors;
create function private.signals_for(target_app uuid) returns table(app_id uuid,feature_id uuid,kind text,
 breached boolean,severity numeric,metric jsonb,version text,latest timestamptz)
language sql stable set search_path='' as $$
 select s.app_id,s.feature_id,s.kind,
  case when c.feature_id is null then s.breached else true end,
  case when c.feature_id is null then s.severity else c.severity end,
  case when c.feature_id is null then s.metric else coalesce(s.metric,'{}'::jsonb)||c.metric end,
  case when c.feature_id is null then s.version else c.version end,
  case when c.feature_id is null then s.latest else c.latest end
 from private.signals_before_client_errors(target_app) s
 left join private.client_error_surges(target_app) c on c.feature_id=s.feature_id and s.kind='failure'
  and s.metric->>'source'='client' and not coalesce(s.breached,false)
  and not exists(select from public.incidents i where i.app_id=s.app_id and i.feature_id=s.feature_id and i.kind='failure'
   and i.status='open' and i.metric_at_open->>'failure_rule' is distinct from 'client_error_surge')
$$;
revoke all on function private.signals_for(uuid) from public,anon,authenticated,service_role;
create or replace view private.evaluation_signals as
 select s.* from public.apps a cross join lateral private.signals_for(a.id) s;

-- Recovery stays five successes in a row on a new version. Successes never
-- include 4xx, so a version that still answers 4xx to half its requests (or to
-- the opening share, when the feature had a usual share) is not a fix yet. The
-- count leaves 401/403/429 out as when opening, so a sign-out still answering 401
-- to signed-out users can close.
alter function private.verification_progress(public.incidents) rename to verification_before_client_errors;
create function private.verification_progress(issue public.incidents)
returns table(version text,consecutive_successes integer,latest_duration_ms integer,latest_success boolean)
language sql stable set search_path='' as $$
 select p.version,
  case when issue.metric_at_open->>'failure_rule'='client_error_surge' and exists(
    select from (
     select sum(s.client_errors)::bigint raw_errors,sum(s.total) total from public.stats_5m s
     where s.app_id=issue.app_id and s.feature_id=issue.feature_id and s.version=p.version
      and s.bucket>=date_bin('5 minutes',issue.opened_at,timestamptz 'epoch')
    ) t cross join lateral private.kept_client_errors(issue.app_id,issue.feature_id,t.raw_errors,
     date_bin('5 minutes',issue.opened_at,timestamptz 'epoch'),p.version) k
    where k.errors>=5 and k.errors>=t.total*
     case when issue.metric_at_open->>'client_error_basis'='usual'
      then coalesce((issue.metric_at_open->>'client_error_threshold')::numeric,0.5) else 0.5 end)
   then 0 else p.consecutive_successes end,
  p.latest_duration_ms,p.latest_success
 from private.verification_before_client_errors(issue) p
$$;
revoke all on function private.verification_progress(public.incidents),private.verification_before_client_errors(public.incidents)
 from public,anon,authenticated,service_role;

-- A surge has no 5xx bucket to date it; it records the first window bucket with 4xx.
create or replace function private.snapshot_incident_start() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.kind='slow' then new.first_slow_bucket := private.first_slow_bucket(new);
 else new.first_failure_at := coalesce((new.metric_at_open->>'streak_start')::timestamptz,
  (new.metric_at_open->>'surge_start')::timestamptz,private.first_failure_at(new,true));
 end if;
 return new;
end $$;
