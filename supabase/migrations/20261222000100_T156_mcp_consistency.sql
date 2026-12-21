-- T156: 2026-12-22 코딩 AI에 MCP를 연결해 앱 memo-trial-1221의 문제 13건을 읽었을 때 웹 화면·DB와 어긋난 곳.
--
-- 1) get_incident에 AI 원인 보고서가 없었다. 웹 문제 화면은 public.ai_report(소유자 확인 RPC)로 보고서를 읽지만
--    mcp_read는 그 값을 넣지 않았다. private.mcp_ai_report가 같은 조사(ai_incident_job)의 보고서 칸만 꺼내고,
--    Worker가 웹과 같은 정리 함수(aiReportState)로 다듬어 AI가 쓴 글이라는 안내와 함께 준다.
--    보낸 파일 목록·보낸 본문·레포 설치 정보는 넣지 않는다(보고서를 읽는 데 필요 없고 응답만 커진다).
-- 2)·4) 닫힌 문제에 지금 버전을 붙였다. ai_incident의 versions와 check_resolution의 version이
--    coalesce(resolved_version, 지금 확인 중인 버전)이라, 배포 없이 회복으로 닫혀 resolved_version이 비면
--    닫힌 뒤에 처음 나온 버전(f00e3820의 227172a)이 해결 버전처럼 나갔다. 닫힌 문제는 resolved_version만 쓴다.
--    ai_incident는 요청문 머리에서 '문제 난 버전 / 해결 버전'을 쓰도록 resolved_version도 따로 준다.
-- 3) 느림 문제에 같은 기능의 4xx 오류가 섞였다. ai_incident의 errors는 열림 30분 전부터 같은 기능의 표본을 모두
--    가져와, 앞서 열린 실패 문제(c7efdb1b, 422 validation)의 표본이 느림 문제(0e5f40d5)에 그대로 붙었다.
--    웹(monitor-data.ts loadMonitor)은 느림 문제에서 http_status 400~499를 빼고 읽는다. 같은 조건을 넣고,
--    요청문이 웹처럼 slowErrorCandidate로 거를 수 있게 숫자 http_status도 넣는다.
-- 5) 같은 버전으로 닫힌 문제를 new_version으로 불렀다. resolution이 'resolved_version이 있으면 new_version'이라,
--    살아 있음 신호가 같은 버전(253e4f8)으로 돌아와 resolved_version=opened_version으로 닫힌 bdaeabda가 new_version이 됐다.
--    웹 recoveryKind(incident-view.ts)처럼 opened_version과 다른 버전일 때만 new_version이고, 회복 지표가 있으면 recovered,
--    나머지는 other다(수정1: 처음에는 나머지를 모두 recovered로 불렀는데 웹은 그 경우를 회복이라 하지 않는다).
--    닫힌 문제의 consecutive_successes는 지금 버전의 연속 정상 횟수라 해결과 무관한 0이 나갔다. 도구 설명대로
--    열린 문제에만 준다.
--
-- 권한은 그대로다. ai_incident·mcp_ai_report는 private 함수이고 mcp_read는 service_role만 실행한다.

-- 20261220000100_T151_mcp_incident_parity.sql의 ai_incident와 같고, latest·errors와 resolved_version 키만 바꾼다.
create or replace function private.ai_incident(i public.incidents) returns jsonb
language plpgsql stable set search_path='' as $$
declare f public.features; progress record; baseline public.baselines; latest text; previous text; evidence jsonb;
 opening jsonb:=coalesce(i.metric_at_open,'{}'); stall jsonb; probe jsonb;
 metric jsonb:=coalesce(i.metric_worst,i.metric_at_open,'{}'); basis jsonb:=coalesce(i.metric_at_open,i.metric_worst,'{}');
 cutoff timestamptz:=i.opened_at-case when i.kind='unconfirmed' then interval '1 hour' else interval '30 minutes' end;
begin
 select * into f from public.features where app_id=i.app_id and id=i.feature_id;
 select * into baseline from public.baselines where feature_id=f.id;
 select * into progress from private.verification_progress(i);
 -- T156: 닫힌 문제는 해결 버전만. 지금 확인 중인 버전은 닫힌 뒤의 버전일 수 있다.
 latest:=case when i.closed_at is null then progress.version else i.resolved_version end;
 select version into previous from public.app_versions where app_id=i.app_id and version<>i.opened_version
  and first_seen_at<i.opened_at order by first_seen_at desc,version limit 1;
 select coalesce(jsonb_object_agg(key,value),'{}') into evidence from jsonb_each(coalesce(i.metric_at_open,i.metric_worst,'{}'))
 where key in ('total','failures','p50','baseline','baseline_p50','baseline_p95','window','unconfirmed','severity')
 and jsonb_typeof(value)='number';
 select evidence || coalesce(jsonb_object_agg(key,value),'{}') into evidence from jsonb_each(jsonb_build_object(
  'queue_ms',coalesce(nullif(basis->'queue_ms','null'),nullif(metric->'queue_ms','null')),
  'queue_pct',coalesce(nullif(basis->'queue_pct','null'),nullif(metric->'queue_pct','null')),
  'avg_ms',basis->'avg_ms','in_flight',basis->'in_flight',
  'cpu_pct',coalesce(nullif(opening->'cpu_pct','null'),opening->'stall'->'cpu_pct'),
  'steal_pct',coalesce(nullif(opening->'steal_pct','null'),opening->'stall'->'steal_pct'),
  'interruptions',coalesce(nullif(metric->'interruptions','null'),opening->'interruptions'),
  'completed',coalesce(nullif(basis->'completed','null'),nullif(basis->'stall'->'completed','null'),
   nullif(metric->'completed','null'),metric->'stall'->'completed'),
  'baseline_per_second',coalesce(nullif(basis->'baseline_per_second','null'),metric->'baseline_per_second')))
 where jsonb_typeof(value)='number';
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
 -- T156: 느림 문제는 웹(loadMonitor)처럼 4xx 표본을 뺀다. http_status는 숫자일 때만 넣는다.
 'errors',(select coalesce(jsonb_agg(case when s.http_status is null then to_jsonb(s)-'http_status' else to_jsonb(s) end
   order by s.at desc),'[]') from (
  select e.at,private.error_kind(e.error_kind) error_kind,private.error_name(e.message) message,
   case when e.http_status between 100 and 599 then e.http_status end http_status
  from public.error_samples e where e.app_id=i.app_id and e.feature_id=f.id and e.at between cutoff and coalesce(i.closed_at,now())
   and (i.kind<>'slow' or e.http_status is null or e.http_status<400 or e.http_status>=500)
  order by e.at desc,e.id limit 5) s))
 || jsonb_build_object(
 'failure_rule',case when opening->>'failure_rule' in ('client_error_surge','new_error') then opening->>'failure_rule' end,
 'client_error_basis',case when opening->>'client_error_basis' in ('usual','no_baseline') then opening->>'client_error_basis' end,
 'slow_rule',case when opening->>'slow_rule' in ('relative','absolute','saturation','provisional','no_baseline')
  then opening->>'slow_rule' end,
 'source',case when opening->>'source' in ('client','external') then opening->>'source' end,
 'silence_basis',case when opening->>'silence_basis' ~ '^[a-z_]{1,40}$' then opening->>'silence_basis' end,
 'server_connected',exists(select from public.app_keys k where k.app_id=i.app_id and k.kind='srv'),
 'stall',stall,'external_probe',probe,
 'opened_version',i.opened_version,
 -- T156: 요청문 머리의 '해결 버전'. 닫혔을 때만 있다.
 'resolved_version',case when i.closed_at is not null then i.resolved_version end,
 'version_first_seen',(select v.first_seen_at from public.app_versions v where v.app_id=i.app_id and v.version=i.opened_version),
 'had_previous_version',exists(select from public.app_versions o join public.app_versions v
   on v.app_id=o.app_id and v.version=i.opened_version
  where o.app_id=i.app_id and o.first_seen_at<v.first_seen_at));
end $$;

-- T156: 웹 원인 카드(public.ai_report, 20261215013800_T138_ai_retry_later.sql)와 같은 조사의 상태와 보고서 본문.
-- 조사가 없으면 null. 보고서 글은 웹처럼 그대로 주고(AI가 쓴 글, 길이는 ai_reports 제약으로 묶임), Worker가 정리한다.
-- T156 수정1: 묶인 조사(T131)는 기준 문제의 보고서다. 웹 ai_report처럼 group_incidents(기준 문제가 앞)와 기준 문제의
-- 기능 이름을 함께 주어, Worker가 '다른 기능 문제를 기준으로 쓴 보고서'라고 밝힌다. 기능 이름은 MCP의 다른 칸처럼 ai_text로 다듬는다.
create function private.mcp_ai_report(i public.incidents) returns jsonb
language sql stable set search_path='' as $$
 select jsonb_build_object('status',j.status,'reason',j.reason,'repo',j.full_name,'injection_suspected',j.injection_suspected,
  'finished_at',j.finished_at,'group_incidents',to_jsonb(private.ai_job_incident_ids(j.id)),
  'group_lead_feature',(select private.ai_text(f.name) from public.incidents li join public.features f
   on f.app_id=li.app_id and f.id=li.feature_id where li.id=j.incident_id),
  'report',case when r.job_id is not null then jsonb_build_object('summary',r.summary,'cause',r.cause,'evidence',r.evidence,
   'confidence',r.confidence,'category',r.category,'category_unsure',r.category_unsure,'category_reason',r.category_reason,
   'next_check',r.next_check,'model',r.model,'created_at',r.created_at) end)
 from private.ai_jobs j left join private.ai_reports r on r.job_id=j.id
 where j.id=private.ai_incident_job(i.id)
$$;
revoke all on function private.mcp_ai_report(public.incidents) from public,anon,authenticated,service_role;

-- 20261220000100_T151_mcp_incident_parity.sql의 mcp_read와 같고, get_incident에 ai_report를 더하고
-- check_resolution의 version·resolution·consecutive_successes만 바꾼다.
create or replace function public.mcp_read(p_hash text,p_tool text,p_args jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare k private.ai_keys; stamp timestamptz; span interval; item uuid; issue public.incidents; data jsonb; context jsonb;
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
   context:=private.mcp_prompt_context(issue);
   data:=private.ai_incident(issue) || jsonb_build_object('prompt_context',context) || private.mcp_prompt_extra(issue,context)
    || jsonb_build_object('ai_report',private.mcp_ai_report(issue));
  else
   -- T156: 닫힌 문제는 해결 버전만 주고(회복이면 null), 지금 버전의 연속 정상 횟수는 열린 문제에만 준다.
   -- 해결 방식은 웹 recoveryKind(incident-view.ts)와 같은 세 갈래다(T156 수정1). 회복 지표가 있으면 recovered(웹 same_version),
   -- 문제 난 버전과 다른 버전에서 확인했으면 new_version(웹 release), 나머지는 other(웹 '해결됐어요'만 씀:
   -- 해결 버전 없이 닫힌 외부 점검 문제, 같은 버전 신호로 닫힌 앱 멈춤 등). 잠잠해짐(quiet)은 status로만 알린다.
   select jsonb_build_object('id',issue.id,'status',issue.status,'resolved',issue.status='resolved',
    'version',case when issue.closed_at is null then p.version else issue.resolved_version end,
    'consecutive_successes',case when issue.closed_at is null then coalesce(p.consecutive_successes,0) end,
    'required_successes',5,'latest_success',p.latest_success,'latest_duration_ms',p.latest_duration_ms,
    'resolution',case when issue.status<>'resolved' then null
     when issue.metric_worst->>'resolution'='recovered' then 'recovered'
     when issue.resolved_version is not null and issue.resolved_version is distinct from issue.opened_version then 'new_version'
     else 'other' end,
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
