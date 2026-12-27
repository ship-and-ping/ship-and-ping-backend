-- T199 AI 비서 대화창 서버(docs/adr/2026-12-27-ai-chat-stage-b.md B1).
-- MCP 도구 7개의 같은 값, 새 조회 3개, 시작·조회·호출·끝·실패, 몫 잡기와 돌려주기, 잠금이 지난 답 정리, 지우기 전 트리거.
begin;
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();

insert into auth.users(id) values ('00000000-0000-4000-a000-000000000199'),('00000000-0000-4000-b000-000000000199'),
 ('00000000-0000-4000-c000-000000000199');
insert into auth.sessions(id,user_id) values (gen_random_uuid(),'00000000-0000-4000-a000-000000000199');
select set_config('test.u','00000000-0000-4000-a000-000000000199',true);
select set_config('test.o','00000000-0000-4000-b000-000000000199',true);
select set_config('test.w','00000000-0000-4000-c000-000000000199',true);
select set_config('test.a','00000000-0000-4000-a100-000000000199',true);
select set_config('test.f','00000000-0000-4000-a200-000000000199',true);
select set_config('test.i','00000000-0000-4000-a300-000000000199',true);
select set_config('test.i2','00000000-0000-4000-a301-000000000199',true);
select set_config('test.job','00000000-0000-4000-a400-000000000199',true);
select set_config('test.member',jsonb_build_object('sub',user_id,'session_id',id,'role','authenticated')::text,true)
 from auth.sessions where user_id=current_setting('test.u')::uuid;
insert into apps(id,owner_id,name) values (current_setting('test.a')::uuid,current_setting('test.u')::uuid,'메모'),
 ('00000000-0000-4000-c100-000000000199',current_setting('test.w')::uuid,'탈퇴할 앱');
insert into features(id,app_id,kind,method,route,name,created_at) values
 (current_setting('test.f')::uuid,current_setting('test.a')::uuid,'auto','GET','/memos','메모 목록 보기',now()-interval '40 days'),
 ('00000000-0000-4000-c200-000000000199','00000000-0000-4000-c100-000000000199','auto','GET','/x','다른 기능',now());
insert into app_versions(app_id,version,first_seen_at,last_seen_at) values
 (current_setting('test.a')::uuid,'v1',now()-interval '40 days',now()-interval '1 hour'),
 (current_setting('test.a')::uuid,'v2',now()-interval '1 hour',now());
insert into baselines(feature_id,p50_ms,p95_ms,sample_count) values (current_setting('test.f')::uuid,50,100,30);
-- 최근 1시간 같은 값 시험(T197-4 낮음 2에서 정함): 5분 행은 date_bin('5 minutes', now()) 칸에만, attempts는 now()에만 넣는다.
-- 그 칸은 언제나 get_feature_trend 24h의 마지막 칸(date_bin('1 hour', now()))과 get_feature_metrics 1h 범위 둘 다에 들어간다.
insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,duration_sum_ms,hist)
 values (current_setting('test.a')::uuid,current_setting('test.f')::uuid,'v2',date_bin('5 minutes',now(),timestamptz 'epoch'),
  8,0,0,400,array[8,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]);
insert into attempts(app_id,feature_id,version,attempt_id,status,started_at,ended_at,duration_ms) values
 (current_setting('test.a')::uuid,current_setting('test.f')::uuid,'v2',gen_random_uuid(),'success',now(),now(),300),
 (current_setting('test.a')::uuid,current_setting('test.f')::uuid,'v2',gen_random_uuid(),'failure',now(),now(),null);
-- 오래된 요약 테이블 행은 정리 흐름으로 만들지 않고 직접 넣는다(2.6).
insert into stats_1h(app_id,feature_id,version,bucket,total,failures,client_errors,duration_sum_ms,hist)
 values (current_setting('test.a')::uuid,current_setting('test.f')::uuid,'v1',date_bin('1 hour',now()-interval '10 days',timestamptz 'epoch'),
  5,0,0,500,array[5,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]);
insert into stats_1d(app_id,feature_id,version,bucket,total,failures,client_errors,duration_sum_ms,hist)
 values (current_setting('test.a')::uuid,current_setting('test.f')::uuid,'v1',date_trunc('day',now()-interval '20 days','Asia/Seoul'),
  7,1,0,700,array[7,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]);
insert into incidents(id,app_id,feature_id,kind,status,opened_at,opened_version,metric_at_open) values
 (current_setting('test.i')::uuid,current_setting('test.a')::uuid,current_setting('test.f')::uuid,'slow','open',now()-interval '30 minutes','v2',
  '{"p50":1400,"baseline":50}'),
 (current_setting('test.i2')::uuid,current_setting('test.a')::uuid,current_setting('test.f')::uuid,'failure','open',now()-interval '20 minutes','v2',
  '{"total":4,"failures":3}');
insert into incidents(app_id,feature_id,kind,status,opened_at,closed_at,opened_version,resolved_version)
 select current_setting('test.a')::uuid,current_setting('test.f')::uuid,'failure','resolved',now()-n*interval '1 day',
  now()-n*interval '1 day'+interval '10 minutes','v1','v1' from generate_series(1,11) n;
insert into private.github_installations(installation_id,owner_id,account_login,account_type)
 values (199,current_setting('test.u')::uuid,'team','Organization');
insert into private.github_installation_repos(installation_id,repo_id,full_name) values (199,9199,'team/memo');
insert into private.app_repos(app_id,installation_id,repo_id,full_name) values (current_setting('test.a')::uuid,199,9199,'team/memo');
insert into private.ai_jobs(id,incident_id,app_id,installation_id,repo_id,full_name,status,files,finished_at)
 values (current_setting('test.job')::uuid,current_setting('test.i')::uuid,current_setting('test.a')::uuid,199,9199,'team/memo','done',
  '[{"path":"app.py","ref":"v2"}]',now());
insert into private.ai_reports(job_id,summary,cause,evidence,confidence,category,category_reason,next_check,model)
 values (current_setting('test.job')::uuid,'목록에 sleep','app.py가 2초 기다린다',
  '[{"file":"app.py","line_start":40,"line_end":42,"why":"time.sleep(2)"}]','high','fix','코드 변경','sleep 제거 후 측정','m');
insert into private.ai_keys(app_id,key_hash) values (current_setting('test.a')::uuid,repeat('7',64));

---------------------------------------------------------------------------
-- 2.1 mcp_read를 read_tool로 바꾼 뒤에도 도구 7개의 응답이 바꾸기 전과 같다.
-- 바꾸기 전 본문(20261222000100_T156_mcp_consistency.sql의 mcp_read)을 임시 함수로 두고 같은 인자로 비교한다.
---------------------------------------------------------------------------
create function pg_temp.mcp_read_t156(p_hash text,p_tool text,p_args jsonb) returns jsonb
language plpgsql set search_path='' as $$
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

create temp table mcp_cases(tool text, args jsonb);
insert into mcp_cases values ('list_apps','{}'),('get_status','{}'),('list_incidents','{}'),
 ('get_incident',jsonb_build_object('id',current_setting('test.i'))),('get_incident',jsonb_build_object('id',current_setting('test.i2'))),
 ('get_incident','{"id":"00000000-0000-4000-8000-000000000000"}'),('get_incident','{"id":"not-a-uuid"}'),
 ('get_feature_metrics',jsonb_build_object('feature',current_setting('test.f'),'range','5m')),
 ('get_feature_metrics',jsonb_build_object('feature',current_setting('test.f'),'range','1h')),
 ('get_feature_metrics',jsonb_build_object('feature',current_setting('test.f'),'range','7d')),
 ('get_server_metrics','{"range":"1h"}'),('get_server_metrics','{}'),
 ('check_resolution',jsonb_build_object('id',current_setting('test.i'))),('check_resolution','{"id":"00000000-0000-4000-8000-000000000000"}'),
 ('tools/list','{}'),('get_feature_trend',jsonb_build_object('feature',current_setting('test.f'),'range','24h')),('list_versions','{}');
select is(mcp_read(repeat('7',64),tool,args),pg_temp.mcp_read_t156(repeat('7',64),tool,args),'mcp_read unchanged: '||tool||' '||args::text)
 from mcp_cases;
select is(mcp_read(repeat('7',64),'list_versions','{}')->'data','{}'::jsonb,'chat-only tools stay out of MCP');
select is(mcp_read(repeat('6',64),'list_apps','{}'),'{"status":401}'::jsonb,'unknown key still 401');
select ok(not has_function_privilege('authenticated','mcp_read(text,text,jsonb)','execute')
 and has_function_privilege('service_role','mcp_read(text,text,jsonb)','execute'),'mcp_read stays service-only');

---------------------------------------------------------------------------
-- 2.6 새 조회
---------------------------------------------------------------------------
create function pg_temp.read(tool text,args jsonb) returns jsonb language sql as $$
 select private.read_tool(current_setting('test.a')::uuid,tool,args)
$$;
create temp table trend24 as select pg_temp.read('get_feature_trend',jsonb_build_object('feature',current_setting('test.f'),'range','24h'))->'data' d;
create temp table metrics1h as select pg_temp.read('get_feature_metrics',jsonb_build_object('feature',current_setting('test.f'),'range','1h'))->'data' d;
select is(jsonb_array_length(d->'buckets'),24,'24h: 24 hourly slots') from trend24;
select is((d->'buckets'->-1->>'bucket')::timestamptz,date_bin('1 hour',now(),timestamptz 'epoch'),'24h: last slot is this hour') from trend24;
select is((t.d->'buckets'->-1->>'total')::bigint,(m.d->>'total')::bigint,'last hour total equals get_feature_metrics 1h')
 from trend24 t,metrics1h m;
select is((t.d->'buckets'->-1->>'failures')::bigint,(m.d->>'failures')::bigint,'last hour failures equal') from trend24 t,metrics1h m;
select is((t.d->'buckets'->-1->>'p50_ms')::numeric,round((m.d->>'p50_ms')::numeric),'last hour p50 equal') from trend24 t,metrics1h m;
select is((t.d->'buckets'->-1->>'p95_ms')::numeric,round((m.d->>'p95_ms')::numeric),'last hour p95 equal') from trend24 t,metrics1h m;
select is((m.d->>'total')::int,10,'fixture: 8 summary requests and 2 checks') from metrics1h m;
select is((d->'buckets'->0->>'total')::int,0,'empty slot is total 0') from trend24;
select ok(d->'buckets'->0->'p50_ms'='null'::jsonb,'empty slot has p50 null') from trend24;
select is((d->>'baseline_p50_ms')::int,50,'baseline on top') from trend24;

create temp table trend30 as select pg_temp.read('get_feature_trend',jsonb_build_object('feature',current_setting('test.f'),'range','30d'))->'data' d;
select is(jsonb_array_length(d->'buckets'),30,'30d: 30 Korean days') from trend30;
select ok(bool_and(((b->>'bucket')::timestamptz at time zone 'Asia/Seoul')::time='00:00' and b->>'day' is not null),
 '30d: every slot starts at Korean midnight') from trend30,jsonb_array_elements(d->'buckets') b;
select is((select sum((b->>'total')::int) from jsonb_array_elements(d->'buckets') b),22::bigint,
 '30d reads stats_5m, attempts, stats_1h and stats_1d together') from trend30;
select is(d->>'durations_partial','true','a day with failures from stats_1d marks durations_partial') from trend30;
select is(jsonb_array_length(pg_temp.read('get_feature_trend',jsonb_build_object('feature',current_setting('test.f'),'range','7d'))#>'{data,buckets}'),
 7,'7d: 7 Korean days');
select is(pg_temp.read('get_feature_by_version',jsonb_build_object('feature',current_setting('test.f'),'range','30d'))#>>'{data,versions,0,version}',
 'v2','by version: newest first seen first');
select is((pg_temp.read('get_feature_by_version',jsonb_build_object('feature',current_setting('test.f'),'range','30d'))#>>'{data,versions,1,total}')::int,
 12,'by version: v1 from stats_1h and stats_1d');
select is(pg_temp.read('get_feature_by_version',jsonb_build_object('feature',current_setting('test.f'),'range','24h'))->>'status','400',
 'by version has no 24h');
select is(pg_temp.read('get_feature_trend',jsonb_build_object('feature','00000000-0000-4000-c200-000000000199','range','7d'))->>'status','404',
 'feature of another app is 404');
select is(pg_temp.read('list_versions','{}')#>>'{data,versions,0,version}','v2','list_versions newest first');
-- 기능이 생기기 전 칸은 넣지 않는다.
update features set created_at=now()-interval '2 hours' where id=current_setting('test.f')::uuid;
select is(jsonb_array_length(pg_temp.read('get_feature_trend',jsonb_build_object('feature',current_setting('test.f'),'range','24h'))#>'{data,buckets}'),
 3,'slots before the feature existed are left out');
update features set created_at=now()-interval '40 days' where id=current_setting('test.f')::uuid;

---------------------------------------------------------------------------
-- 시작·한도·조회·끝
---------------------------------------------------------------------------
create function pg_temp.cid(n int) returns uuid language sql as $$ select ('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid $$;
create function pg_temp.ask(incident uuid,n int) returns jsonb language sql as $$
 select start_chat(current_setting('test.u')::uuid,current_setting('test.a')::uuid,incident,'질문 '||n,pg_temp.cid(n))
$$;
create function pg_temp.used(k text,msg text) returns int language sql as $$
 select coalesce(sum(n),0)::int from private.ai_usage where kind=k and job_id=msg::uuid
$$;
create function pg_temp.answer() returns jsonb language sql as $$
 select '{"sentences":[{"text":"답","kind":"plain","refs":[],"verified":false}],"evidence":[],"looked":[],"notices":[],"unknown":true}'::jsonb
$$;

select is(pg_temp.ask(null,1)->>'error','chat_off','DB switch is off by default');
select is((select chat_daily_call_cap from private.ai_settings),200,'daily call cap default follows the manager decision');
update private.ai_settings set chat_enabled=true,chat_daily_call_cap=12;
select is(start_chat(current_setting('test.o')::uuid,current_setting('test.a')::uuid,null,'남의 앱',pg_temp.cid(2))->>'error','not_found',
 'other owner gets not_found');
select is(start_chat(current_setting('test.u')::uuid,current_setting('test.a')::uuid,'00000000-0000-4000-8000-000000000000','q',pg_temp.cid(2))->>'error',
 'not_found','incident of another app gets not_found');

select set_config('test.s1',pg_temp.ask(null,10)::text,true);
select is((current_setting('test.s1')::jsonb->>'calls_reserved')::int,2,'two calls reserved');
select is(pg_temp.used('chat_question',current_setting('test.s1')::jsonb->>'message_id'),1,'question counted at start');
select is(pg_temp.used('chat_call',current_setting('test.s1')::jsonb->>'message_id'),2,'call share reserved at start');
select is(pg_temp.ask(null,11)->>'error','busy','one answering question per member');
select is(pg_temp.ask(null,10)->>'error','busy','same client_id while answering is busy');
select is(pg_temp.ask(null,10)->>'message_id',current_setting('test.s1')::jsonb->>'message_id','busy carries the message id');

create temp table base as select chat_read((current_setting('test.s1')::jsonb->>'message_id')::uuid,
 jsonb_build_array(jsonb_build_object('tool','list_incidents'),jsonb_build_object('tool','get_incident','args',jsonb_build_object('id',current_setting('test.i'))),
  jsonb_build_object('tool','list_apps'))) r;
select is(jsonb_array_length(r->0->'data'->'incidents'),10,'list_incidents trimmed to 10') from base;
select is((r->0->'data'->>'total_returned')::int,10,'total_returned added') from base;
select ok(not (r->1->'data' ? 'ai_report'),'app-wide chat drops the AI report') from base;
select is(r->1->'data'->>'ai_report_available','true','app-wide chat only says a report exists') from base;
select is(r->2->>'status','400','tools outside the chat list are refused') from base;

select ok(start_chat_call((current_setting('test.s1')::jsonb->>'message_id')::uuid),'first call allowed');
select set_config('test.done',finish_chat_answer((current_setting('test.s1')::jsonb->>'message_id')::uuid,pg_temp.answer(),
 jsonb_build_object('body','보낸 글','sha256',repeat('a',64),'redactions',1),'{"input_tokens":10,"output_tokens":5,"prompt_version":"b1-test"}')::text,true);
select is(current_setting('test.done')::jsonb#>>'{message,status}','done','finish returns the message');
select is((current_setting('test.done')::jsonb#>>'{usage,today_used}')::int,1,'finish returns usage');
select is(pg_temp.used('chat_call_refund',current_setting('test.s1')::jsonb->>'message_id'),1,'unused call returned at finish');
select is(pg_temp.used('chat_refund',current_setting('test.s1')::jsonb->>'message_id'),0,'finished question still counts');
select is(chat_read((current_setting('test.s1')::jsonb->>'message_id')::uuid,'[{"tool":"list_versions"}]'),null::jsonb,'done answers cannot read');
select ok(not start_chat_call((current_setting('test.s1')::jsonb->>'message_id')::uuid),'done answers cannot call');
select is(pg_temp.ask(null,10)->>'replay','answer','same client_id after done replays the answer');
select is((select count(*) from private.chat_messages where role='user'),1::bigint,'replay does not ask again');

-- 실패는 질문 수와 남은 몫을 모두 돌려준다.
select set_config('test.s2',pg_temp.ask(null,20)::text,true);
select throws_ok(format('select fail_chat_answer(%L,%L)',current_setting('test.s2')::jsonb->>'message_id','other'),'22023',null,'unknown reason refused');
select ok(fail_chat_answer((current_setting('test.s2')::jsonb->>'message_id')::uuid,'read_failed'),'fail');
select is(pg_temp.used('chat_refund',current_setting('test.s2')::jsonb->>'message_id'),1,'failed question returned');
select is(pg_temp.used('chat_call_refund',current_setting('test.s2')::jsonb->>'message_id'),2,'both calls returned in one row');
select ok(not fail_chat_answer((current_setting('test.s2')::jsonb->>'message_id')::uuid,'timeout'),'second end is ignored');
select is(pg_temp.ask(null,20)->>'reason','read_failed','same client_id after failure replays the reason');

-- 잠금이 지난 답은 chat_thread가 정리한다. chat_thread는 쓰기를 하므로 volatile이다.
select set_config('test.s3',pg_temp.ask(current_setting('test.i')::uuid,30)::text,true);
select is((select report_job_id from private.chat_messages where id=(current_setting('test.s3')::jsonb->>'message_id')::uuid),
 current_setting('test.job')::uuid,'incident chat answers carry the report job');
update private.chat_messages set locked_until=now()-interval '1 second' where id=(current_setting('test.s3')::jsonb->>'message_id')::uuid;
select set_config('request.jwt.claims',current_setting('test.member'),true);
set local role authenticated;
select lives_ok($$select chat_thread(current_setting('test.a')::uuid,current_setting('test.i')::uuid)$$,'chat_thread sweeps without failing');
select ok(chat_thread(current_setting('test.a')::uuid,null)->'messages' @> jsonb_build_array(
 jsonb_build_object('role','assistant','status','done','question_id',current_setting('test.s1')::jsonb->>'question_id')),
 'app chat lists the finished answer');
select is((select m->'id' from jsonb_array_elements(chat_thread(current_setting('test.a')::uuid,null)->'messages') with ordinality x(m,o)
 where o=(select o2+1 from jsonb_array_elements(chat_thread(current_setting('test.a')::uuid,null)->'messages') with ordinality y(m2,o2)
  where m2->>'id'=current_setting('test.s1')::jsonb->>'question_id')),to_jsonb(current_setting('test.s1')::jsonb->>'message_id'),
 'each answer follows its question');
select is(jsonb_array_length(chat_thread(current_setting('test.a')::uuid,null)->'messages'),4,'two questions and two answers');
select is(chat_thread(current_setting('test.a')::uuid,null)#>>'{usage,today_used}','1','today counts minus refunds');
select is(chat_sent((current_setting('test.s1')::jsonb->>'message_id')::uuid)->>'body','보낸 글','sent payload readable by the owner');
select throws_ok($$select start_chat(current_setting('test.u')::uuid,current_setting('test.a')::uuid,null,'q','00000000-0000-4000-8000-000000000999')$$,
 '42501',null,'members cannot call start_chat');
select throws_ok($$select chat_read(gen_random_uuid(),'[]')$$,'42501',null,'members cannot call chat_read');
reset role;
select is((select status||':'||reason from private.chat_messages where id=(current_setting('test.s3')::jsonb->>'message_id')::uuid),
 'failed:interrupted','expired answer swept to interrupted');
select is(pg_temp.used('chat_call_refund',current_setting('test.s3')::jsonb->>'message_id'),2,'swept answer returns calls');
select is(pg_temp.used('chat_refund',current_setting('test.s3')::jsonb->>'message_id'),1,'swept answer returns the question');
select ok(bool_and(provolatile='v'),'writing RPCs are volatile') from pg_proc
 where proname in ('chat_thread','clear_chat_thread','start_chat','chat_read','start_chat_call','finish_chat_answer','fail_chat_answer')
 and pronamespace='public'::regnamespace;

-- 한도
update private.ai_settings set chat_daily_call_cap=(select (sum(n) filter (where kind='chat_call')-coalesce(sum(n) filter (where kind='chat_call_refund'),0))::int+1
 from private.ai_usage where kind like 'chat_call%');
select set_config('test.s4',pg_temp.ask(null,40)::text,true);
select is((current_setting('test.s4')::jsonb->>'calls_reserved')::int,1,'one call left reserves one');
select ok(start_chat_call((current_setting('test.s4')::jsonb->>'message_id')::uuid),'reserved call');
select ok(not start_chat_call((current_setting('test.s4')::jsonb->>'message_id')::uuid),'no call beyond the reservation');
select ok(fail_chat_answer((current_setting('test.s4')::jsonb->>'message_id')::uuid,'ai_http'),'fail after calling');
select is(pg_temp.used('chat_call_refund',current_setting('test.s4')::jsonb->>'message_id'),0,'a call that was made is not returned');
select is(pg_temp.ask(null,41)->>'error','daily_call_cap','daily call cap');
select ok((pg_temp.ask(null,41)->>'resets_at')::timestamptz=date_trunc('day',now(),'UTC')+interval '1 day','resets at UTC midnight');
update private.ai_settings set chat_daily_call_cap=200,chat_owner_daily_cap=1;
select is(pg_temp.ask(null,42)->>'error','owner_daily_cap','owner daily cap');
select is((pg_temp.ask(null,42)->>'limit')::int,1,'cap value returned');
insert into private.ai_grants(owner_id,extra_chat_daily) values (current_setting('test.u')::uuid,10);
update private.ai_settings set chat_owner_monthly_cap=1;
select is(pg_temp.ask(null,42)->>'error','owner_monthly_cap','owner monthly cap');
update private.ai_settings set chat_owner_monthly_cap=60,chat_thread_cap=3;
select is(pg_temp.ask(null,42)->>'error','thread_cap','thread cap counts question rows');
update private.ai_settings set chat_thread_cap=20;

-- 4.3 지우기 전 트리거: 새로 시작하기, 문제 삭제, 보고서 삭제, 계정 탈퇴.
select set_config('test.s5',pg_temp.ask(current_setting('test.i')::uuid,50)::text,true);
select set_config('request.jwt.claims',current_setting('test.member'),true);
set local role authenticated;
select is(clear_chat_thread((current_setting('test.s5')::jsonb->>'thread_id')::uuid),'{"cleared":0,"error":"busy"}'::jsonb,
 'live answer blocks a new start');
reset role;
update private.chat_messages set locked_until=now()-interval '1 second' where id=(current_setting('test.s5')::jsonb->>'message_id')::uuid;
set local role authenticated;
select ok((clear_chat_thread((current_setting('test.s5')::jsonb->>'thread_id')::uuid)->>'cleared')::int>0,'expired answer cleared');
reset role;
select is(pg_temp.used('chat_call_refund',current_setting('test.s5')::jsonb->>'message_id'),2,'clear returns calls through the trigger');
select is(pg_temp.used('chat_refund',current_setting('test.s5')::jsonb->>'message_id'),1,'clear returns the question through the trigger');

select set_config('test.s6',pg_temp.ask(current_setting('test.i2')::uuid,60)::text,true);
delete from incidents where id=current_setting('test.i2')::uuid;
select is(pg_temp.used('chat_call_refund',current_setting('test.s6')::jsonb->>'message_id'),2,'incident delete returns calls');
select is(pg_temp.used('chat_refund',current_setting('test.s6')::jsonb->>'message_id'),1,'incident delete returns the question');

-- 보고서가 있는 동안의 답은 연결을 끊으면 보고서와 함께 지워지고 질문 아래에 지운 자리가 남는다.
select set_config('test.s7',pg_temp.ask(current_setting('test.i')::uuid,70)::text,true);
select set_config('test.s7done',finish_chat_answer((current_setting('test.s7')::jsonb->>'message_id')::uuid,pg_temp.answer(),null,'{}')::text,true);
select set_config('test.s8',pg_temp.ask(current_setting('test.i')::uuid,80)::text,true);
select set_config('request.jwt.claims',current_setting('test.member'),true);
set local role authenticated;
select lives_ok($$select unlink_ai_repo(current_setting('test.a')::uuid,false)$$,'unlink while answering');
select ok(chat_thread(current_setting('test.a')::uuid,current_setting('test.i')::uuid)->'messages' @> jsonb_build_array(
 jsonb_build_object('role','assistant','status','deleted','question_id',current_setting('test.s7')::jsonb->>'question_id')),
 'answer removed with the report leaves a deleted placeholder');
reset role;
select is(pg_temp.used('chat_call_refund',current_setting('test.s8')::jsonb->>'message_id'),2,'report delete returns calls of a live answer');
select is(pg_temp.used('chat_refund',current_setting('test.s8')::jsonb->>'message_id'),1,'report delete returns the question');
select is(pg_temp.ask(current_setting('test.i')::uuid,70)->>'error','not_found','resend after the answer was removed is not_found');

update private.ai_settings set chat_owner_daily_cap=5;
select set_config('test.s9',start_chat(current_setting('test.w')::uuid,'00000000-0000-4000-c100-000000000199',null,'탈퇴 전 질문',pg_temp.cid(90))::text,true);
select ok(current_setting('test.s9')::jsonb ? 'message_id','other member started');
select lives_ok($$delete from auth.users where id=current_setting('test.w')::uuid$$,'account deletion while answering does not fail');
select is((select count(*) from private.ai_usage where job_id=(current_setting('test.s9')::jsonb->>'message_id')::uuid),0::bigint,
 'deleted account leaves no usage rows');

-- 매일 정리: 14일 지난 메시지, 2일 지난 호출 행, 지난달 이전 질문 행.
update private.chat_messages set expires_at=now()-interval '1 second' where id=(current_setting('test.s1')::jsonb->>'question_id')::uuid;
insert into private.ai_usage(owner_id,kind,n,job_id,at) values
 (current_setting('test.u')::uuid,'chat_call',1,gen_random_uuid(),now()-interval '3 days'),
 (current_setting('test.u')::uuid,'chat_question',1,gen_random_uuid(),date_trunc('month',now(),'UTC')-interval '1 month'-interval '1 second'),
 (current_setting('test.u')::uuid,'chat_question',1,gen_random_uuid(),date_trunc('month',now(),'UTC')-interval '1 month'+interval '1 hour');
select private.cleanup_daily();
select ok(not exists(select from private.chat_messages where id=(current_setting('test.s1')::jsonb->>'message_id')::uuid),
 'expired question and its answer deleted');
select ok(not exists(select from private.chat_payloads where message_id=(current_setting('test.s1')::jsonb->>'message_id')::uuid),
 'sent payload goes with the message');
select is((select count(*) from private.ai_usage where kind='chat_call' and at<now()-interval '2 days'),0::bigint,'old call rows deleted');
select is((select count(*) from private.ai_usage where kind='chat_question' and at<date_trunc('month',now(),'UTC')),1::bigint,
 'last month question rows kept, older ones deleted');

select * from finish();
rollback;
