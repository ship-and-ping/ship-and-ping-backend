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

-- The collector counts 401/403/429 apart inside client_errors, so the rule subtracts
-- them exactly. NULL marks a bucket that an older collector wrote to (alone or
-- together with a newer one): its split is unknown, and a surge waits for it.
alter table public.stats_5m add column excluded_client_errors integer
 check (excluded_client_errors between 0 and client_errors);

-- Same as 20261128005200_incident_http.sql, plus excluded_client_errors.
create or replace function private.ingest_batch(app_key_hash text,payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  k public.app_keys := private.lock_key(app_key_hash);
  version_name text := trim(payload->>'app_version');
  feature uuid;
  accepted integer := 0;
  dropped integer := 0;
  item jsonb;
  stamp timestamptz;
  result_event boolean;
  sampled_features uuid[] := '{}';
begin
  if jsonb_typeof(payload) is distinct from 'object' or payload ? 'app_id' or payload ? 'records'
    or not (payload ?| array['stats','attempts','error_samples'])
    or jsonb_typeof(payload->'batch_id') is distinct from 'string'
    or jsonb_typeof(payload->'app_version') is distinct from 'string'
    or length(version_name) not between 1 and 64 then
    raise exception 'invalid aggregate envelope' using errcode='22023';
  end if;
  insert into public.ingest_batches(app_id,batch_id) values(k.app_id,(payload->>'batch_id')::uuid)
    on conflict do nothing;
  if not found then return jsonb_build_object('accepted',0,'dropped',0); end if;
  insert into public.app_versions(app_id,version) values(k.app_id,version_name)
    on conflict(app_id,version) do update set last_seen_at=greatest(public.app_versions.last_seen_at,excluded.last_seen_at);

  for item in select value from jsonb_array_elements(payload->'stats') loop
    if jsonb_typeof(item->'method') is distinct from 'string' or jsonb_typeof(item->'route') is distinct from 'string'
      or jsonb_typeof(item->'bucket') is distinct from 'string' or jsonb_typeof(item->'hist') is distinct from 'array'
      or exists (select from unnest(array['total','failures','client_errors','duration_sum_ms']) field
                 where jsonb_typeof(item->field) is distinct from 'number')
      or (item ? 'excluded_client_errors' and jsonb_typeof(item->'excluded_client_errors') is distinct from 'number') then
      raise exception 'invalid aggregate fields' using errcode='22023';
    end if;
    if exists (select from jsonb_array_elements(item->'hist') bin where jsonb_typeof(bin)<>'number') then
      raise exception 'invalid histogram bin' using errcode='22023';
    end if;
    feature := private.resolve_auto(k.app_id,item->>'method',item->>'route',true);
    insert into public.stats_5m as s(app_id,feature_id,version,bucket,total,failures,client_errors,duration_sum_ms,hist,server_errors,
      excluded_client_errors)
      values(k.app_id,feature,version_name,(item->>'bucket')::timestamptz,(item->>'total')::integer,
        (item->>'failures')::integer,(item->>'client_errors')::integer,(item->>'duration_sum_ms')::bigint,
        array(select jsonb_array_elements_text(item->'hist')::integer),
        coalesce((item->>'server_errors')::integer,case when (item->>'failures')::integer=0 then 0 end),
        coalesce((item->>'excluded_client_errors')::integer,case when (item->>'client_errors')::integer=0 then 0 end))
      on conflict(app_id,feature_id,version,bucket) do update set
        server_errors=coalesce(s.server_errors,case when s.failures=0 then 0 end)+excluded.server_errors,
        excluded_client_errors=coalesce(s.excluded_client_errors,case when s.client_errors=0 then 0 end)+excluded.excluded_client_errors,
        total=s.total+excluded.total, failures=s.failures+excluded.failures, client_errors=s.client_errors+excluded.client_errors,
        duration_sum_ms=s.duration_sum_ms+excluded.duration_sum_ms, hist=private.add_hist(s.hist,excluded.hist);
    accepted := accepted+(item->>'total')::integer;
  end loop;
  for item in select value from jsonb_array_elements(payload->'attempts') loop
    result_event := item->>'type'='attempt_result';
    if jsonb_typeof(item->'feature_key') is distinct from 'string' or trim(item->>'feature_key')=''
      or jsonb_typeof(item->'attempt_id') is distinct from 'string' or jsonb_typeof(item->'ts') is distinct from 'string'
      or (item->>'type') is null or item->>'type' not in ('attempt_start','attempt_result') or
      (result_event and (coalesce(item->>'source','') not in ('server','browser')
      or coalesce(item->>'result','') not in ('success','failure','abandon')
      or (item->>'source'='server' and k.kind <> 'srv'))) then
      raise exception 'invalid attempt' using errcode='22023';
    end if;
    select id into feature from public.features where app_id=k.app_id and kind='deep' and feature_key=item->>'feature_key';
    if not found then dropped := dropped+1; continue; end if;
    stamp := (item->>'ts')::timestamptz;
    insert into public.attempts as a(app_id,attempt_id,feature_id,version,started_at,ended_at,status,source,step,error_kind)
      values(k.app_id,(item->>'attempt_id')::uuid,feature,version_name,case when not result_event then stamp end,
        case when result_event then stamp end,case when result_event then item->>'result' else 'pending' end,
        case when result_event then item->>'source' end,case when result_event then private.step_name(item->>'step') end,
        case when result_event then private.error_kind(item->>'error_kind') end)
      on conflict(app_id,attempt_id) do update set
        started_at=coalesce(a.started_at,excluded.started_at), ended_at=coalesce(a.ended_at,excluded.ended_at),
        status=case when result_event then excluded.status else a.status end,
        source=coalesce(a.source,excluded.source),step=coalesce(a.step,excluded.step),error_kind=coalesce(a.error_kind,excluded.error_kind),
        duration_ms=greatest(0,extract(epoch from (coalesce(a.ended_at,excluded.ended_at)-coalesce(a.started_at,excluded.started_at)))*1000)::integer
      where a.feature_id=excluded.feature_id
        and ((result_event and a.ended_at is null) or (not result_event and a.started_at is null));
    if not found then dropped := dropped+1; continue; end if;
    if result_event and (item->>'error_message' is not null or item->>'error_kind' is not null) then
      insert into public.error_samples(app_id,feature_id,version,at,error_kind,message)
        values(k.app_id,feature,version_name,stamp,private.error_kind(item->>'error_kind'),private.error_name(item->>'error_message'));
      sampled_features := array_append(sampled_features,feature);
    end if;
    accepted := accepted+1;
  end loop;
  for item in select value from jsonb_array_elements(payload->'error_samples') loop
    feature := private.resolve_auto(k.app_id,item->>'method',item->>'route',true);
    insert into public.error_samples(app_id,feature_id,version,at,error_kind,message,http_status)
      values(k.app_id,feature,version_name,(item->>'at')::timestamptz,private.error_kind(item->>'error_kind'),
        private.error_name(item->>'message'),(item->>'http_status')::integer);
    sampled_features := array_append(sampled_features,feature);
  end loop;
  delete from public.error_samples where id in (
    select id from (select id,row_number() over(partition by feature_id order by at desc,id desc) as position
      from public.error_samples where feature_id=any(sampled_features) and version=version_name) ranked where position>20);
  if accepted>0 then update public.apps set first_record_at=now() where id=k.app_id and first_record_at is null; end if;
  return jsonb_build_object('accepted',accepted,'dropped',dropped);
end $$;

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
  -- The share threshold is never under 50%, so this drops every feature without a
  -- possible surge before any sample or history is read.
  select f.id feature_id,max(c.closed_at) closed_at,sum(s.total)::bigint total,sum(s.failures)::bigint failures,
   sum(s.client_errors)::bigint raw_errors,sum(s.client_errors-s.excluded_client_errors)::bigint errors,
   min(s.bucket) filter(where s.client_errors>s.excluded_client_errors) first_bucket,max(s.bucket) latest,
   (array_agg(s.version order by s.bucket desc,s.version))[1] version
  from public.features f cross join bounds b
  join public.stats_5m s on s.app_id=f.app_id and s.feature_id=f.id and s.bucket between b.window_start and now()
  left join cutoffs c on c.feature_id=f.id
  where f.app_id=target_app and f.kind='auto' and f.method is distinct from '*'
   and (c.closed_at is null or s.bucket>c.closed_at)
  group by f.id
  -- A bucket an older collector wrote 4xx to has no split yet: wait rather than
  -- count its 401/403/429 as a surge.
  having not bool_or(s.excluded_client_errors is null and s.client_errors>0)
   and sum(s.client_errors-s.excluded_client_errors)>=5 and sum(s.client_errors-s.excluded_client_errors)*2>=sum(s.total)
 ), usual as (
  -- Buckets without a split keep their 401/403/429 in: that only makes the rule stricter.
  select r.*,u.total usual_total,u.errors usual_errors,u.succeeded
  from recent r cross join bounds b cross join lateral (
   select coalesce(sum(s.total),0)::bigint total,coalesce(sum(s.client_errors-coalesce(s.excluded_client_errors,0)),0)::bigint errors,
    coalesce(bool_or(s.total>s.failures+s.client_errors),false) succeeded
   from public.stats_5m s where s.app_id=target_app and s.feature_id=r.feature_id
    and s.bucket>=now()-interval '7 days' and s.bucket<b.window_start
    and not exists(select from public.incidents i where i.app_id=target_app and i.feature_id=r.feature_id and i.kind='failure'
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
   -- Only for the title: samples keep 4xx with an error name, so a bare 404 may be missing.
   'http_status',(select mode() within group(order by e.http_status) from public.error_samples e cross join bounds b
     where e.app_id=target_app and e.feature_id=j.feature_id and e.http_status between 400 and 499
      and e.http_status not in (401,403,429) and e.at>=greatest(b.window_start,j.closed_at+interval '1 microsecond') and e.at<=now()),
   -- The still-open bucket mixes earlier requests in; it cannot date the onset before now.
   'surge_start',case when j.first_bucket>=date_bin('5 minutes',now(),timestamptz 'epoch') then now() else j.first_bucket end),
  j.version,j.latest
 from judged j
 where j.errors>=j.threshold*j.total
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
-- to signed-out users can close. A bucket without the split counts all its 4xx,
-- so an older collector can delay a close but never cause one.
alter function private.verification_progress(public.incidents) rename to verification_before_client_errors;
create function private.verification_progress(issue public.incidents)
returns table(version text,consecutive_successes integer,latest_duration_ms integer,latest_success boolean)
language sql stable set search_path='' as $$
 select p.version,
  case when issue.metric_at_open->>'failure_rule'='client_error_surge' and exists(
    select from (
     select sum(s.client_errors-coalesce(s.excluded_client_errors,0))::bigint errors,sum(s.total) total from public.stats_5m s
     where s.app_id=issue.app_id and s.feature_id=issue.feature_id and s.version=p.version
      and s.bucket>=date_bin('5 minutes',issue.opened_at,timestamptz 'epoch')
    ) t
    where t.errors>=5 and t.errors>=t.total*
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
