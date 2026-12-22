-- T156: MCP get_incident·check_resolution이 웹 화면·DB와 같은 값을 준다(2026-12-22 memo-trial-1221 조회에서 어긋난 다섯 곳).
begin;
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();

insert into auth.users(id) values ('00000000-0000-4000-a000-000000000156');
insert into apps(id,owner_id,name) values ('00000000-0000-4000-a000-000000000156','00000000-0000-4000-a000-000000000156','메모');
insert into features(id,app_id,kind,method,route,name) values
 ('00000000-0000-4000-a001-000000000156','00000000-0000-4000-a000-000000000156','auto','POST','/memos','메모 추가'),
 ('00000000-0000-4000-a002-000000000156','00000000-0000-4000-a000-000000000156','auto','GET','/weather','날씨'),
 ('00000000-0000-4000-a003-000000000156','00000000-0000-4000-a000-000000000156','auto','GET','/tags','태그');
insert into app_versions(app_id,version,first_seen_at,last_seen_at) values
 ('00000000-0000-4000-a000-000000000156','838dae2',now()-interval '1 day',now()-interval '3 hours'),
 ('00000000-0000-4000-a000-000000000156','a35be3f',now()-interval '3 hours',now()-interval '2 hours'),
 -- 회복으로 닫힌 뒤에 처음 나온 버전(f00e3820의 227172a).
 ('00000000-0000-4000-a000-000000000156','227172a',now()-interval '1 hour',now());
-- c1 실패(422), s1 같은 기능의 느림(그 30분 안), r1 해결 버전 없이 회복, h1 같은 버전으로 닫힌 기록 끊김, n1 새 버전으로 해결.
insert into incidents(id,app_id,feature_id,kind,status,opened_at,closed_at,opened_version,resolved_version,metric_at_open,metric_worst) values
 ('00000000-0000-4000-c001-000000000156','00000000-0000-4000-a000-000000000156','00000000-0000-4000-a001-000000000156',
  'failure','resolved',now()-interval '170 minutes',now()-interval '160 minutes','838dae2','a35be3f','{"total":10,"failures":10}',null),
 ('00000000-0000-4000-c002-000000000156','00000000-0000-4000-a000-000000000156','00000000-0000-4000-a001-000000000156',
  'slow','resolved',now()-interval '150 minutes',now()-interval '125 minutes','a35be3f','227172a','{"p50":2400,"slow_rule":"relative"}',null),
 ('00000000-0000-4000-c003-000000000156','00000000-0000-4000-a000-000000000156','00000000-0000-4000-a002-000000000156',
  'slow','resolved',now()-interval '150 minutes',now()-interval '130 minutes','a35be3f',null,'{"p50":3000,"slow_rule":"relative"}',
  '{"resolution":"recovered","consecutive_successes":20}'),
 ('00000000-0000-4000-c004-000000000156','00000000-0000-4000-a000-000000000156',null,
  'silent','resolved',now()-interval '120 minutes',now()-interval '100 minutes','a35be3f','a35be3f','{"silence_basis":"steady_heartbeat"}',null),
 ('00000000-0000-4000-c005-000000000156','00000000-0000-4000-a000-000000000156','00000000-0000-4000-a002-000000000156',
  'failure','open',now()-interval '10 minutes',null,'227172a',null,'{"total":10,"failures":5}',null),
 -- 수정1: m1 다른 버전이 해결 버전으로 남았지만 회복 지표로 닫힘, b1 4xx 경계값 표본을 가진 느림.
 ('00000000-0000-4000-c006-000000000156','00000000-0000-4000-a000-000000000156','00000000-0000-4000-a002-000000000156',
  'slow','resolved',now()-interval '100 minutes',now()-interval '50 minutes','a35be3f','227172a','{"p50":3000,"slow_rule":"relative"}',
  '{"resolution":"recovered","consecutive_successes":20}'),
 ('00000000-0000-4000-c007-000000000156','00000000-0000-4000-a000-000000000156','00000000-0000-4000-a003-000000000156',
  'slow','resolved',now()-interval '100 minutes',now()-interval '90 minutes','a35be3f','227172a','{"p50":3000,"slow_rule":"relative"}',null),
 -- T157: x1 해결 버전도 회복 지표도 없이 닫힘(외부 점검 문제처럼).
 ('00000000-0000-4000-c008-000000000156','00000000-0000-4000-a000-000000000156',null,
  'silent','resolved',now()-interval '80 minutes',now()-interval '70 minutes','a35be3f',null,'{}',null);
insert into error_samples(app_id,feature_id,version,at,http_status,error_kind,message)
 select '00000000-0000-4000-a000-000000000156','00000000-0000-4000-a001-000000000156',v,now()-age,status,kind,null
 from (values ('838dae2',interval '165 minutes',422,'validation'),('838dae2',interval '164 minutes',422,'validation'),
  ('a35be3f',interval '140 minutes',null,'timeout'),('a35be3f',interval '139 minutes',504,'HTTP_504')) s(v,age,status,kind);
insert into error_samples(app_id,feature_id,version,at,http_status,error_kind,message)
 select '00000000-0000-4000-a000-000000000156','00000000-0000-4000-a003-000000000156','a35be3f',now()-age,status,'s'||status,null
 from (values (interval '99 minutes',399),(interval '98 minutes',400),(interval '97 minutes',499),(interval '96 minutes',500)) s(age,status);

select set_config('test.app','00000000-0000-4000-a000-000000000156',true);
set local role authenticated;
select set_config('request.jwt.claim.sub',current_setting('test.app'),true);
do $$ begin perform set_config('test.key',issue_ai_key(current_setting('test.app')::uuid)::text,true); end $$;
reset role;
create function pg_temp.read(tool text,tag text) returns jsonb language sql volatile as $$
 select mcp_read(encode(extensions.digest(current_setting('test.key')::jsonb->>'key','sha256'),'hex'),tool,
  jsonb_build_object('id','00000000-0000-4000-'||tag||'-000000000156'))->'data'
$$;

-- 1) AI 원인 보고서: 웹 ai_report와 같은 조사의 보고서 칸. 조사가 없으면 null.
select is(pg_temp.read('get_incident','c002')->'ai_report','null'::jsonb,'no investigation: ai_report is null');
insert into private.github_installations(installation_id,owner_id,account_login,account_type)
 values (156,current_setting('test.app')::uuid,'team','Organization');
insert into private.github_installation_repos(installation_id,repo_id,full_name) values (156,9156,'team/memo');
insert into private.ai_jobs(id,incident_id,app_id,installation_id,repo_id,full_name,status,files,finished_at)
 values ('00000000-0000-4000-d001-000000000156','00000000-0000-4000-c002-000000000156',current_setting('test.app')::uuid,
  156,9156,'team/memo','done','[{"path":"app.py","ref":"a35be3f"}]',now());
insert into private.ai_reports(job_id,summary,cause,evidence,confidence,category,category_reason,next_check,model)
 values ('00000000-0000-4000-d001-000000000156','목록에 sleep','app.py가 2초 기다린다',
  '[{"file":"app.py","line_start":40,"line_end":42,"why":"time.sleep(2)"}]','high','fix','코드 변경','sleep 제거 후 측정','m');
create temp table report as select pg_temp.read('get_incident','c002')->'ai_report' r;
select is(r->>'status','done','report: job status') from report;
select ok((r->'report') @> '{"summary":"목록에 sleep","cause":"app.py가 2초 기다린다","confidence":"high","category":"fix",
 "next_check":"sleep 제거 후 측정","evidence":[{"file":"app.py","line_start":40,"line_end":42}]}','report: same fields as the web card')
 from report;
select ok(not (r ? 'files') and not (r ? 'payload_expires_at'),'report: sent files and payload stay out') from report;
select ok(not has_function_privilege('service_role','private.mcp_ai_report(public.incidents)','execute'),'helper only through mcp_read');
select ok(not has_function_privilege('authenticated','private.mcp_ai_report(public.incidents)','execute'),'helper: not for signed-in users');
select ok(not has_function_privilege('anon','private.mcp_ai_report(public.incidents)','execute'),'helper: not for anon');
select is(r->'group_incidents','["00000000-0000-4000-c002-000000000156"]'::jsonb,'ungrouped report: only its own incident') from report;

-- 1) 수정1: 묶인 조사(ai_job_incidents)로 이은 문제는 기준 문제의 보고서와 기준 문제 목록·기능 이름을 함께 받는다.
insert into private.ai_job_incidents(incident_id,job_id)
 values ('00000000-0000-4000-c003-000000000156','00000000-0000-4000-d001-000000000156');
create temp table grouped as select pg_temp.read('get_incident','c003')->'ai_report' r;
select is(r->'report'->>'summary','목록에 sleep','grouped: the lead incident''s report') from grouped;
select is(r->'group_incidents','["00000000-0000-4000-c002-000000000156","00000000-0000-4000-c003-000000000156"]'::jsonb,
 'grouped: lead incident first') from grouped;
select is(r->>'group_lead_feature','메모 추가','grouped: lead incident''s feature name') from grouped;

-- 2) 해결된 문제는 [해결 버전, 문제 난 버전]과 해결 버전 키를 준다.
select is(pg_temp.read('get_incident','c002')->'versions','["227172a","a35be3f"]'::jsonb,'resolved: resolved then opened version');
select is(pg_temp.read('get_incident','c002')->>'resolved_version','227172a','resolved: resolving version for the prompt head');

-- 3) 느림 문제의 오류 예시에 같은 기능 실패 문제의 4xx가 섞이지 않는다. 5xx와 상태 없는 표본은 남는다.
select is((select array_agg(e->>'error_kind' order by e->>'error_kind') from jsonb_array_elements(pg_temp.read('get_incident','c002')->'errors') e),
 array['HTTP_504','timeout'],'slow: 4xx samples left out');
select is((select count(*) from jsonb_array_elements(pg_temp.read('get_incident','c002')->'errors') e where e ? 'http_status'),1::bigint,
 'slow: numeric status only where there is one');
select is(jsonb_array_length(pg_temp.read('get_incident','c001')->'errors'),2,'failure: 4xx samples stay');
-- 수정1: 경계값. 400·499는 빠지고 399·500은 남는다.
select is((select array_agg((e->>'http_status')::int order by (e->>'http_status')::int)
  from jsonb_array_elements(pg_temp.read('get_incident','c007')->'errors') e),array[399,500],'slow: 4xx is exactly 400 through 499');

-- 4) 회복으로 닫힌 문제에 닫힌 뒤의 버전을 붙이지 않는다.
select is(pg_temp.read('check_resolution','c003')->'version','null'::jsonb,'recovered: no version invented');
select is(pg_temp.read('check_resolution','c003')->>'resolution','recovered','recovered: resolution');
select is(pg_temp.read('get_incident','c003')->'versions','["a35be3f","838dae2"]'::jsonb,'recovered: opened then the version before it');
-- T157: 키가 빠지면 Worker가 예전 DB로 보고 "앱 버전"으로 쓴다. null로 남아야 한다.
select ok(pg_temp.read('get_incident','c003') ? 'resolved_version','recovered: resolved_version key stays');
select is(pg_temp.read('get_incident','c003')->'resolved_version','null'::jsonb,'recovered: resolved_version is null');

-- 5) 웹 recoveryKind와 같이: 회복 지표면 recovered, 다른 버전이면 new_version, 나머지(같은 버전 신호로 닫힌 멈춤)는 other.
-- 연속 정상 횟수는 열린 문제에만.
select is(pg_temp.read('check_resolution','c004')->>'resolution','other','same version without recovery metric: other');
-- T160: other인데 같은 버전으로 닫혀 해결 버전이 남으면 version은 문제 난 버전이다.
select is(pg_temp.read('check_resolution','c004')->>'version','a35be3f','other closed on the same version: version is the opened one');
select is(pg_temp.read('check_resolution','c008')->>'resolution','other','no resolving version, no recovery metric: other');
select is(pg_temp.read('check_resolution','c008')->'version','null'::jsonb,'no resolving version: version stays null');
select is(pg_temp.read('check_resolution','c006')->>'resolution','recovered','recovery metric wins over another resolved version');
select is(pg_temp.read('check_resolution','c006')->'recovered_consecutive_successes','20'::jsonb,'recovery metric: its streak');
select is(pg_temp.read('check_resolution','c004')->'consecutive_successes','null'::jsonb,'closed: no current streak');
select is(pg_temp.read('check_resolution','c002')->>'resolution','new_version','other version: new_version');
select is(pg_temp.read('check_resolution','c002')->>'version','227172a','new version: resolving version');
select is(pg_temp.read('check_resolution','c005')->'consecutive_successes','0'::jsonb,'open: current streak stays');
select is(pg_temp.read('check_resolution','c005')->>'resolution',null,'open: no resolution');

select ok(not has_function_privilege('authenticated','mcp_read(text,text,jsonb)','execute'),'mcp_read stays service-only');
select ok(has_function_privilege('service_role','mcp_read(text,text,jsonb)','execute'),'service role still calls mcp_read');

select * from finish();
rollback;
