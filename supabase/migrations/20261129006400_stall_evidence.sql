-- Preserve the first actual sample time independently of subsequent batch arrivals.
alter table public.server_minutes add column sampled_at timestamptz, add column sampled_version text;
create index server_sample_events on public.server_minutes(app_id,sampled_version,sampled_at) where sampled_at is not null;
alter table public.ingest_batches add column request_received boolean not null default false,
 add column server_received boolean not null default false, add column received_version text;
create index ingest_request_arrivals on public.ingest_batches(app_id,received_at) where request_received;
create index ingest_server_arrivals on public.ingest_batches(app_id,received_at) where server_received;

create function private.clean_resources(r jsonb) returns jsonb
language sql immutable strict set search_path='' as $$
 with numbers as (
  select key,value,(value#>>'{}')::numeric n from jsonb_each(r) where jsonb_typeof(value)='number'
 ), valid as materialized (
  select * from numbers where n>=0 and case
   when key in ('process_cpu_pct','system_cpu_pct','steal_pct','mem_used_pct') then n<=100
   when key in ('gc_pause_ms','event_loop_lag_ms') then n<=60000
   when key in ('busy_threads','db_pool_in_use','db_pool_max','in_flight') then n=trunc(n) and n<=1000000
   when key='oldest_in_flight_ms' then n=trunc(n) and n<=86400000 else false end
 )
 select coalesce(jsonb_object_agg(key,value),'{}'::jsonb) from valid
 where key<>'db_pool_in_use' or not exists(select from valid capacity where capacity.key='db_pool_max' and capacity.n<valid.n)
$$;
create or replace function private.valid_resources(r jsonb) returns boolean
language sql immutable strict set search_path='' as $$
 select case when jsonb_typeof(r)='object' then r=private.clean_resources(r) else false end
$$;
alter function public.ingest_batch(text,jsonb) rename to ingest_before_flow_evidence;
alter function public.ingest_before_flow_evidence(text,jsonb) set schema private;
revoke all on function private.ingest_before_flow_evidence(text,jsonb),private.clean_resources(jsonb) from public,anon,authenticated,service_role;
create function public.ingest_batch(app_key_hash text,payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare k public.app_keys := private.lock_key(app_key_hash);
 clean jsonb; rejected jsonb; result jsonb; measured timestamptz;
begin
 if payload ? 'resources' then
  if k.kind<>'srv' or payload->>'platform' is distinct from 'server' or jsonb_typeof(payload->'resources')<>'object' then
   raise exception 'invalid resources' using errcode='22023';
  end if;
  clean := private.clean_resources(payload->'resources');
  if jsonb_typeof(payload->'resources_sampled_at')='string'
     and (payload->>'resources_sampled_at') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[Tt][0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?([Zz]|[+-][0-9]{2}:[0-9]{2})$'
     and pg_input_is_valid(payload->>'resources_sampled_at','timestamptz') then
   measured := (payload->>'resources_sampled_at')::timestamptz;
   if measured not between transaction_timestamp()-interval '90 seconds' and clock_timestamp() then measured := null; end if;
  end if;
  select jsonb_agg(field order by field) into rejected from jsonb_object_keys(payload->'resources') field where not clean ? field;
  payload := jsonb_set(payload,'{resources}',clean);
 end if;
 result := private.ingest_before_flow_evidence(app_key_hash,payload);
 if (result->>'accepted')::int>0 then
  update public.ingest_batches set request_received=jsonb_array_length(coalesce(payload->'stats','[]'))>0,
   server_received=k.kind='srv' and coalesce(payload->>'platform'='server',false),received_version=trim(payload->>'app_version')
   where app_id=k.app_id and batch_id=(payload->>'batch_id')::uuid;
  if clean is not null then
   update public.server_minutes set sampled_at=measured,sampled_version=trim(payload->>'app_version') where app_id=k.app_id and sampled_version is null
    and bucket=date_trunc('minute',last_received) and bucket>=date_trunc('minute',transaction_timestamp())
    and resources=clean;
  end if;
 end if;
 return result || jsonb_strip_nulls(jsonb_build_object('dropped_resource_fields',rejected));
end $$;
revoke all on function public.ingest_batch(text,jsonb) from public,anon,authenticated;
grant execute on function public.ingest_batch(text,jsonb) to service_role;

-- Only check ten-second intervals ending in a second with a request batch.
-- This also bounds the work by actual batch arrivals, even on an idle app.
create function private.flow_stalls_for(target_app uuid,provisional boolean default false)
returns table(feature_id uuid,latest timestamptz,version text,metric jsonb)
language sql stable set search_path='' as $$
 with arrivals as materialized (
  select distinct date_trunc('second',received_at) as stamp,received_version
  from public.ingest_batches where app_id=target_app and request_received
   and received_at>=case when provisional then date_trunc('second',now())-interval '90 seconds' else now()-interval '8 minutes' end
   and received_at<case when provisional then now() else date_trunc('second',now())-interval '90 seconds' end
 ), bounds as (
  select min(stamp)-interval '189 seconds' lo,max(stamp) hi from arrivals
 ), history as materialized (
  select r.feature_id,r.version,r.stamp,r.completed
  from bounds join public.features f on f.app_id=target_app
  join private.request_flow_seconds r on r.feature_id=f.id and r.version<>'' and r.stamp between lo and hi
 ), releases as (
  select feature_id,version,min(stamp) first_at from history group by 1,2 having sum(completed)>=90
 ), timeline as (
  -- Add endpoints even when a feature has no flow row at the batch arrival.
  select feature_id,version,stamp,max(completed) completed,bool_or(endpoint) endpoint
  from (
   select h.*,false endpoint from history h
   union all
   select r.feature_id,r.version,a.stamp,0,true from arrivals a join releases r
    on r.version=a.received_version and a.stamp>=r.first_at+interval '130 seconds'
  ) points group by 1,2,3
 ), rolling as (
  select *,sum(completed) over recent done,max(completed) over recent peak,
   sum(completed) over (series range between interval '69 seconds' preceding and interval '10 seconds' preceding) m1,
   sum(completed) over (series range between interval '129 seconds' preceding and interval '70 seconds' preceding) m2,
   sum(completed) over (series range between interval '189 seconds' preceding and interval '130 seconds' preceding) m3
  from timeline window series as (partition by feature_id,version order by stamp),
   recent as (series range between interval '9 seconds' preceding and current row)
 ), candidates as materialized (
  select * from rolling where endpoint and m1>=30 and m2>=30 and m3>=30 and peak*3600<m1+m2+m3
 ), evidence as (
  select c.*,current_sample.resources sample,prior.resources previous,
   (current_sample.resources->>'in_flight')::int>(prior.resources->>'in_flight')::int growing,
   exists(select from public.ingest_batches b where b.app_id=target_app and b.server_received and b.received_version=c.version
    and b.received_at>=c.stamp-interval '9 seconds' and b.received_at<c.stamp+interval '1 second')
    -- Receipt time alone cannot distinguish an active app from a delayed
    -- final flush. Require version-matched event-time activity at the endpoint.
    and exists(select from history h where h.version=c.version and h.stamp=c.stamp and h.completed>0)
    and exists(select from candidates peer where peer.feature_id<>c.feature_id
    and peer.version=c.version and peer.stamp=c.stamp) peer_drop
  from candidates c left join lateral (
   select resources,sampled_at from public.server_minutes where app_id=target_app and sampled_version=c.version
   and sampled_at>=c.stamp-interval '9 seconds' and sampled_at<c.stamp+interval '1 second'
   order by sampled_at desc limit 1
  ) current_sample on true left join lateral (
   select resources from public.server_minutes where app_id=target_app and sampled_version=c.version
   and sampled_at<current_sample.sampled_at and sampled_at>=current_sample.sampled_at-interval '3 minutes'
   and resources ? 'in_flight' order by sampled_at desc limit 1
  ) prior on true
 )
 select distinct on (e.feature_id) e.feature_id,e.stamp,e.version,jsonb_strip_nulls(jsonb_build_object(
  'confidence',case when e.growing and e.done=0 then 'high' else 'low' end,'completed',e.done,
  'baseline_per_second',(e.m1+e.m2+e.m3)/180.0,
  'peer_drop',e.peer_drop,'in_flight',e.sample->'in_flight','oldest_in_flight_ms',e.sample->'oldest_in_flight_ms',
  'cpu_before',e.previous->'process_cpu_pct','cpu_after',e.sample->'process_cpu_pct'))
 from evidence e where (e.growing or e.peer_drop) and not exists(select from public.incidents i
  where i.feature_id=e.feature_id and i.kind='failure' and i.closed_at>=e.stamp)
 order by e.feature_id,(coalesce(e.growing,false) and e.done=0) desc,e.stamp
$$;
alter function private.signals_for(uuid) rename to signals_before_flow_evidence;
create function private.signals_for(target_app uuid) returns table(app_id uuid,feature_id uuid,kind text,
 breached boolean,severity numeric,metric jsonb,version text,latest timestamptz)
language sql stable set search_path='' as $$
 with stalls as materialized (select * from private.flow_stalls_for(target_app))
 select s.app_id,s.feature_id,s.kind,s.breached or g.feature_id is not null,
  case when g.feature_id is not null then case when g.metric->>'confidence'='high' then 2 else 1 end else s.severity end,
  case when g.feature_id is null then s.metric else coalesce(s.metric,'{}') ||
    jsonb_build_object('stall',g.metric,'stall_at',g.latest) end,
  coalesce(g.version,s.version),coalesce(g.latest,s.latest)
 from private.signals_before_flow_evidence(target_app) s left join stalls g on s.kind='failure' and g.feature_id=s.feature_id
$$;
create or replace view private.evaluation_signals as select s.* from public.apps a cross join lateral private.signals_for(a.id) s;
revoke all on function private.flow_stalls_for(uuid,boolean),private.signals_for(uuid) from public,anon,authenticated,service_role;
