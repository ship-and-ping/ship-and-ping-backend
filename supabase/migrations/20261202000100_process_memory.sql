-- T94: the app process's own resident memory (RSS) in MB. A leak shows up here
-- before the whole server's mem_used_pct moves. It never opens an incident; it
-- only adds evidence to the incident prompt.

-- Same body as 20261130000200 plus process_mem_mb (0 to 1 TB, fractions kept).
create or replace function private.clean_resources(r jsonb) returns jsonb
language sql immutable strict set search_path='' as $$
 with numbers as (
  select key,value,(value#>>'{}')::numeric n from jsonb_each(r) where jsonb_typeof(value)='number'
 ), valid as materialized (
  -- Whole numbers written with a fraction part (2.0) are stored as integers,
  -- so integer casts of the stored text cannot fail later.
  select key,case when key in ('busy_threads','db_pool_in_use','db_pool_max','in_flight','oldest_in_flight_ms',
   'process_started_at') then to_jsonb(trunc(n)) else value end as value,n from numbers where n>=0 and case
   when key in ('process_cpu_pct','system_cpu_pct','steal_pct','mem_used_pct') then n<=100
   when key in ('gc_pause_ms','event_loop_lag_ms') then n<=60000
   when key='process_mem_mb' then n<=1048576
   when key in ('busy_threads','db_pool_in_use','db_pool_max','in_flight') then n=trunc(n) and n<=1000000
   when key='oldest_in_flight_ms' then n=trunc(n) and n<=86400000
   when key='process_started_at' then n=trunc(n) and n between 1000000000 and 4102444800 else false end
 )
 select coalesce(jsonb_object_agg(key,value),'{}'::jsonb) from valid
 where key<>'db_pool_in_use' or not exists(select from valid capacity where capacity.key='db_pool_max' and capacity.n<valid.n)
$$;

-- Same body as 20261129005302 plus process_mem_mb in get_server_metrics.
create or replace function public.mcp_read(p_hash text,p_tool text,p_args jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare k private.ai_keys; stamp timestamptz; span interval; item uuid; issue public.incidents; data jsonb;
begin
 select * into k from private.ai_keys where key_hash=p_hash for update;
 stamp:=clock_timestamp();
 if k.id is null or k.revoked_at is not null or k.expires_at<=stamp then return '{"status":401}'; end if;
 if (select count(*) from private.ai_access where key_id=k.id and used_at>stamp-interval '1 minute')>=60 then
  return '{"status":429}';
 end if;
 if p_tool is null or p_tool not in ('initialize','notifications/initialized','server/discover','ping','tools/list','invalid',
  'list_apps','get_status','list_incidents','get_incident','get_feature_metrics','get_server_metrics','check_resolution') then
  p_tool:='invalid';
 end if;
 insert into private.ai_access values(k.id,p_tool,stamp);
 update private.ai_keys set last_used_at=stamp where id=k.id;
 if p_tool in ('get_feature_metrics','get_server_metrics') then
  span:=case p_args->>'range' when '5m' then interval '5 min' when '1h' then interval '1 hour' end;
  if span is null then return '{"status":400}'; end if;
 end if;
 if p_tool in ('get_incident','check_resolution','get_feature_metrics') then
  begin
   item:=(p_args->>(case when p_tool='get_feature_metrics' then 'feature' else 'id' end))::uuid;
  exception when invalid_text_representation then return '{"status":400}'; end;
 end if;
 case p_tool
 when 'list_apps' then
  select jsonb_build_object('apps',jsonb_build_array(jsonb_build_object('id',id,'name',private.ai_text(name))))
   into data from public.apps where id=k.app_id;
 when 'get_status' then
  with rows as (
   select f.id,private.ai_text(f.name) name,m.fast,m.measured,m.total,
    (select count(*) from public.incidents i where i.app_id=k.app_id and i.feature_id=f.id and i.status='open') issues
   from private.ai_metrics(k.app_id,null,interval '1 hour') m join public.features f on f.id=m.feature_id where not f.hidden
  ) select jsonb_build_object('open_incidents',(select count(*) from public.incidents where app_id=k.app_id and status='open'),
   'satisfaction_percent',round(100.0*sum(fast)/nullif(sum(measured) filter(where fast is not null),0)),
   'features',coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'open_incidents',issues,'status',
     case when issues>0 then 'incident' when total>0 then 'observed' else 'no_data' end) order by id),'[]')) into data from rows;
 when 'list_incidents' then
  select jsonb_build_object('incidents',coalesce(jsonb_agg(to_jsonb(r) order by opened_at desc,id),'[]')) into data from (
   select i.id,i.feature_id,i.kind,i.status,i.opened_at,i.closed_at,coalesce(private.ai_text(f.name),'앱 전체') feature
   from public.incidents i left join public.features f on f.app_id=i.app_id and f.id=i.feature_id
   where i.app_id=k.app_id and i.status in ('open','resolved')
   order by i.opened_at desc,i.id limit 40) r;
 when 'get_incident','check_resolution' then
  select * into issue from public.incidents where app_id=k.app_id and id=item;
  if not found then return '{"status":404}'; end if;
  if p_tool='get_incident' then data:=private.ai_incident(issue);
  else
   select jsonb_build_object('id',issue.id,'status',issue.status,'resolved',issue.status='resolved',
    'version',coalesce(issue.resolved_version,p.version),'consecutive_successes',coalesce(p.consecutive_successes,0),
    'required_successes',5,'latest_success',p.latest_success,'latest_duration_ms',p.latest_duration_ms)
   || private.volume_comparison(issue)
   into data from (values(1)) seed(dummy) left join lateral private.verification_progress(issue) p on true;
  end if;
 when 'get_feature_metrics' then
  if item is null then return '{"status":400}'; end if;
  select jsonb_build_object('feature_id',m.feature_id,'range',p_args->>'range','total',m.total,'failures',m.failures,
   'p50_ms',m.p50_ms,'p95_ms',m.p95_ms,'baseline_p50_ms',b.p50_ms,'baseline_p95_ms',b.p95_ms)
   into data from private.ai_metrics(k.app_id,item,span) m left join public.baselines b on b.feature_id=m.feature_id;
  if not found then return '{"status":404}'; end if;
 when 'get_server_metrics' then
  data:=jsonb_build_object('available',false,'range',p_args->>'range','samples','[]'::jsonb);
  if to_regclass('public.server_minutes') is not null then
   select jsonb_build_object('available',count(*)>0,'range',p_args->>'range',
    'samples',coalesce(jsonb_agg(to_jsonb(r) order by bucket),'[]')) into data from (
    select s.bucket,s.last_received,(select coalesce(jsonb_object_agg(key,value),'{}') from jsonb_each(s.resources)
     where key in ('process_cpu_pct','system_cpu_pct','steal_pct','mem_used_pct','process_mem_mb','gc_pause_ms','event_loop_lag_ms',
      'busy_threads','db_pool_in_use','db_pool_max') and jsonb_typeof(value)='number') resources
    from public.server_minutes s where s.app_id=k.app_id and s.bucket between date_trunc('minute',now()-span) and now()
    order by s.bucket desc limit 61) r;
  end if;
 else data:='{}';
 end case;
 return jsonb_build_object('status',200,'data',data);
end $$;
revoke all on function public.mcp_read(text,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.mcp_read(text,text,jsonb) to service_role;

-- Same body as 20261130010500 plus the minute sample's app memory, process start
-- time and version. The prompt marks a restart (same version, new start time) and
-- reads a steady rise of app memory; the version is compared only, never printed.
create or replace function private.incident_flow_minutes(issue public.incidents) returns jsonb
language sql stable set search_path='' as $$
  with span as (
    select m minute_at from generate_series(date_trunc('minute',issue.opened_at)-interval '5 minutes',
      date_trunc('minute',issue.opened_at)+interval '2 minutes',interval '1 minute') m
    where m<now()
  ), flow as (
    select r.feature_id,r.version,date_trunc('minute',r.stamp) minute_at,
      sum(r.completed::bigint+r.interrupted) n
    from private.request_flow_seconds r join public.features f on f.id=r.feature_id
    where f.app_id=issue.app_id and r.stamp>=date_trunc('minute',issue.opened_at)-interval '5 minutes'
      and r.stamp<date_trunc('minute',issue.opened_at)+interval '3 minutes'
    group by 1,2,3
  ), queue as (
    select q.feature_id,q.version,q.minute_at,q.samples n,q.wait_ms,q.total_ms from private.queue_minutes q
    where q.app_id=issue.app_id and q.minute_at in (select minute_at from span)
  ), observed as (
    select minute_at,sum(n) n,sum(flow_n) flow_n from (
      select feature_id,version,minute_at,max(n) n,coalesce(max(n) filter(where exact),0) flow_n from (
        select feature_id,version,minute_at,n,true exact from flow
        union all select feature_id,version,minute_at,n,false from queue
      ) sources group by 1,2,3
    ) per_feature group by minute_at
  ), waits as (
    select minute_at,round(100.0*sum(wait_ms)/nullif(sum(total_ms),0)) queue_pct from queue group by minute_at
  ), averages as (
    select s.bucket,round(sum(s.total)/least(5,greatest(1,extract(epoch from now()-s.bucket)/60))::numeric,1) rate
    from public.stats_5m s where s.app_id=issue.app_id
      and s.bucket>=date_bin('5 minutes',date_trunc('minute',issue.opened_at)-interval '5 minutes','epoch')
      and s.bucket<date_trunc('minute',issue.opened_at)+interval '3 minutes'
    group by s.bucket
  ), table_rows as (
    select span.minute_at,
      case when o.n>0 then o.n else a.rate end requests,
      case when o.n>0 then case when o.flow_n=o.n and span.minute_at>=now()-interval '12 minutes'
          and span.minute_at+interval '150 seconds'<=now() then 'exact' else 'floor' end
        when a.rate>0 then 'avg5' end basis,
      srv.resources,srv.sampled_version,w.queue_pct
    from span left join observed o using (minute_at) left join waits w using (minute_at)
    left join averages a on a.bucket=date_bin('5 minutes',span.minute_at,'epoch')
    left join lateral (
      select s.resources,s.sampled_version from public.server_minutes s
      where s.app_id=issue.app_id and s.resources is not null
        and coalesce(s.sampled_at,s.bucket)>=span.minute_at and coalesce(s.sampled_at,s.bucket)<span.minute_at+interval '1 minute'
      order by greatest((s.resources->>'system_cpu_pct')::numeric,(s.resources->>'process_cpu_pct')::numeric) desc nulls last,
        coalesce(s.sampled_at,s.bucket) desc
      limit 1
    ) srv on true
  )
  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('minute_at',minute_at,
      'requests',case when basis is not null then requests end,'basis',basis,
      'system_cpu_pct',resources->'system_cpu_pct','process_cpu_pct',resources->'process_cpu_pct',
      'steal_pct',resources->'steal_pct','in_flight',resources->'in_flight','queue_pct',queue_pct,
      'process_mem_mb',resources->'process_mem_mb','process_started_at',resources->'process_started_at',
      'version',sampled_version))
    order by minute_at),'[]'::jsonb)
  from table_rows where basis is not null or resources is not null or queue_pct is not null
$$;
revoke all on function private.incident_flow_minutes(public.incidents) from public,anon,authenticated,service_role;
