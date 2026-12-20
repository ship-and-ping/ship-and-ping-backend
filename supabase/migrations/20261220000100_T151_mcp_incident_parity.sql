-- T151: MCP get_incident에 웹 요청문과 같은 판단 입력을 넣는다.
--
-- T89(PR #131)부터 웹 요청문은 실패 기준(failure_rule), 4xx 급증 근거(client_error_basis·http_status),
-- 서버 연결 여부(server_connected), 느림 기준(slow_rule·baseline_samples·floor_ms), 바깥 확인(source·external_probe),
-- 응답 멈춤(stall), 새 앱 멈춤(silence_basis)에 따라 다른 판단과 요청 줄을 쓴다. MCP는 같은 buildIssuePrompt로
-- investigation_prompt를 만들지만 private.ai_incident가 이 값을 주지 않아, 같은 사건이라도 MCP 쪽 판단이 달랐다.
--
-- 바꾸는 것: 20261215000300_T135_slow_floor.sql의 ai_incident 본문에 키를 더하기만 한다. 기존 키는 그대로다.
-- 가림: 문자열은 정해 둔 값(또는 짧은 영문 소문자 형식)만, 숫자는 jsonb number만, 참거짓은 boolean만 내보낸다.
-- 앱이 보낸 글자는 새로 나가지 않는다. 권한은 그대로다(private 함수, mcp_read·ai_stage_a를 거쳐서만 읽힌다).
create or replace function private.ai_incident(i public.incidents) returns jsonb
language plpgsql stable set search_path='' as $$
declare f public.features; progress record; baseline public.baselines; latest text; previous text; evidence jsonb;
 opening jsonb:=coalesce(i.metric_at_open,'{}'); stall jsonb; probe jsonb;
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
 -- T151: the opening rule's numbers, as the web reads them from metric_at_open.
 select evidence || coalesce(jsonb_object_agg(key,value),'{}') into evidence from jsonb_each(opening)
 where key in ('http_status','baseline_samples','floor_ms','threshold') and jsonb_typeof(value)='number';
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
 -- T151: stall evidence as the web picks it (the worst snapshot's, else the opening one), numbers and two flags only.
 stall:=case when jsonb_typeof(i.metric_worst->'stall')='object' then i.metric_worst->'stall'
  when jsonb_typeof(opening->'stall')='object' then opening->'stall' end;
 if stall is not null then
  select coalesce(jsonb_object_agg(key,value),'{}') into stall from jsonb_each(stall)
  where (key in ('window_seconds','cpu_pct','steal_pct','completed','in_flight','oldest_in_flight_ms','cpu_before','cpu_after')
    and jsonb_typeof(value)='number')
   or (key='confidence' and value in ('"high"'::jsonb,'"low"'::jsonb))
   or (key='peer_drop' and jsonb_typeof(value)='boolean');
  if not stall ? 'confidence' then stall:=null; end if;
 end if;
 if jsonb_typeof(opening->'external_probe')='object' then
  select nullif(coalesce(jsonb_object_agg(key,value),'{}'),'{}') into probe from jsonb_each(opening->'external_probe')
  where key in ('total','timeouts','outside_ms','server_ms') and jsonb_typeof(value) in ('number','null');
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
  order by e.at desc,e.id limit 5) s))
 || jsonb_build_object(
 'failure_rule',case when opening->>'failure_rule' in ('client_error_surge','new_error') then opening->>'failure_rule' end,
 'client_error_basis',case when opening->>'client_error_basis' in ('usual','no_baseline') then opening->>'client_error_basis' end,
 'slow_rule',case when opening->>'slow_rule' in ('relative','absolute','saturation','provisional','no_baseline')
  then opening->>'slow_rule' end,
 'source',case when opening->>'source' in ('client','external') then opening->>'source' end,
 'silence_basis',case when opening->>'silence_basis' ~ '^[a-z_]{1,40}$' then opening->>'silence_basis' end,
 -- Same rule as incident_prompt_context: a server key means server instrumentation, otherwise only the browser records.
 'server_connected',exists(select from public.app_keys k where k.app_id=i.app_id and k.kind='srv'),
 'stall',stall,'external_probe',probe,
 -- Deploy timing as issueContext reads it: the opened version's first record and whether an earlier version existed.
 'opened_version',i.opened_version,
 'version_first_seen',(select v.first_seen_at from public.app_versions v where v.app_id=i.app_id and v.version=i.opened_version),
 'had_previous_version',exists(select from public.app_versions o join public.app_versions v
   on v.app_id=o.app_id and v.version=i.opened_version
  where o.app_id=i.app_id and o.first_seen_at<v.first_seen_at));
end $$;

-- T151: 웹 요청문이 쓰는 prompt context(요청량·분 단위 흐름·외부 호출 비중·5xx/4xx 집계·서버 연결 여부)를
-- MCP도 같은 함수로 읽는다. incident_prompt_context는 소유자(auth.uid())를 확인하는 authenticated 전용 RPC라,
-- ai_runner_prompt(20261214000100)와 같이 이 트랜잭션 안에서만 클레임을 그 앱 소유자로 바꿔 부르고 되돌린다.
-- 키가 묶인 앱의 소유자가 대시보드에서 볼 수 있는 값보다 넓게 읽지 않는다. 앱 프로필 글(metrics_guide)은
-- private.ai_text로 가린다. Worker(mcp.js)는 이 값으로 요청문만 만들고 응답에서는 지운다.
-- 읽다가 오류가 나면 null을 돌려준다: 요청문 재료가 하나 빠질 뿐 get_incident는 계속 응답한다.
create function private.mcp_prompt_context(i public.incidents) returns jsonb
language plpgsql volatile set search_path='' as $$
declare owner uuid; old_claims text; old_sub text; context jsonb;
begin
 -- 기록 끊김 요청문은 context를 쓰지 않는다.
 if i.kind='silent' then return null; end if;
 select owner_id into owner from public.apps where id=i.app_id;
 if owner is null then return null; end if;
 old_claims:=current_setting('request.jwt.claims',true);
 old_sub:=current_setting('request.jwt.claim.sub',true);
 begin
  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner,'role','authenticated')::text,true);
  perform set_config('request.jwt.claim.sub',owner::text,true);
  context:=public.incident_prompt_context(i.id);
 exception when others then context:=null;
 end;
 perform set_config('request.jwt.claims',coalesce(old_claims,''),true);
 perform set_config('request.jwt.claim.sub',coalesce(old_sub,''),true);
 if jsonb_typeof(context) is distinct from 'object' then return null; end if;
 if context ? 'metrics_guide' then
  context:=context || jsonb_build_object('metrics_guide',private.ai_text(context->>'metrics_guide'));
 end if;
 return context;
end $$;
revoke all on function private.mcp_prompt_context(public.incidents) from public,anon,authenticated,service_role;

-- 20261205000200_same_version_recovery.sql의 mcp_read와 같고, get_incident에 prompt_context만 더한다.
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
  if p_tool='get_incident' then
   data:=private.ai_incident(issue) || jsonb_build_object('prompt_context',private.mcp_prompt_context(issue));
  else
   select jsonb_build_object('id',issue.id,'status',issue.status,'resolved',issue.status='resolved',
    'version',coalesce(issue.resolved_version,p.version),'consecutive_successes',coalesce(p.consecutive_successes,0),
    'required_successes',5,'latest_success',p.latest_success,'latest_duration_ms',p.latest_duration_ms,
    'resolution',case when issue.status<>'resolved' then null when issue.resolved_version is not null then 'new_version'
     when issue.metric_worst->>'resolution'='recovered' then 'recovered' end,
    'recovered_since',case when issue.status='resolved' and issue.metric_worst->>'resolution'='recovered'
     then issue.metric_worst->'recovered_since' end,
    'recovered_consecutive_successes',case when issue.status='resolved' and issue.metric_worst->>'resolution'='recovered'
     and jsonb_typeof(issue.metric_worst->'consecutive_successes')='number'
     then issue.metric_worst->'consecutive_successes' end)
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
