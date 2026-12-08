begin;
-- T112: 실행기 문맥(연 버전·앞 버전)과 ai_report 알림의 한 줄 요약(ADR 2026-12-08-ai-agent-stage-a 2.4·3.1).
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();

insert into auth.users(id) values ('00000000-0000-4000-a000-00000000a112');
select set_config('test.a','00000000-0000-4000-a000-00000000a112',true);
select set_config('test.session_a',jsonb_build_object('sub',current_setting('test.a'),'role','authenticated')::text,true);
insert into apps(id,owner_id,name) values (current_setting('test.a')::uuid,current_setting('test.a')::uuid,'앱');
insert into features(id,app_id,kind,method,route,name)
 values (current_setting('test.a')::uuid,current_setting('test.a')::uuid,'auto','GET','/memos/:id','메모');
insert into app_versions(app_id,version,first_seen_at) values
 (current_setting('test.a')::uuid,repeat('a',40),now()-interval '2 hours'),
 (current_setting('test.a')::uuid,repeat('b',40),now()-interval '5 minutes');

select ok(has_function_privilege('service_role','ai_runner_context(uuid)','execute')
 and not has_function_privilege('authenticated','ai_runner_context(uuid)','execute')
 and not has_function_privilege('anon','ai_runner_context(uuid)','execute'),'runner context is service-only');

select link_github_installation(current_setting('test.a')::uuid,112,'{"login":"team","type":"Organization"}',
 '[{"id":9112,"full_name":"team/app","default_branch":"main"}]');
select set_config('request.jwt.claims',current_setting('test.session_a'),true);
set local role authenticated;
select choose_ai_repo(current_setting('test.a')::uuid,9112);
reset role;

insert into alert_channels(app_id,owner_id,email_enabled,push_enabled)
 values (current_setting('test.a')::uuid,current_setting('test.a')::uuid,true,true)
 on conflict(app_id) do update set push_enabled=true;
insert into push_subscriptions(user_id,endpoint,p256dh,auth,user_agent)
 values (current_setting('test.a')::uuid,'https://web.push.apple.com/a112','B'||repeat('A',86),repeat('A',22),'PC');

insert into incidents(app_id,feature_id,kind,status,opened_at,opened_version)
 values (current_setting('test.a')::uuid,current_setting('test.a')::uuid,'failure','open',now(),repeat('b',40));
select set_config('test.job',(claim_ai_job('collect'))->>'id',true);

select is((ai_runner_context(current_setting('test.job')::uuid))->>'opened_version',repeat('b',40),'context names the opened version');
select is((ai_runner_context(current_setting('test.job')::uuid))->>'previous_version',repeat('a',40),'and the version seen before it');
select is((ai_runner_context(current_setting('test.job')::uuid))#>>'{incident,kind}','failure','context keeps the incident');
select is((ai_runner_context(current_setting('test.job')::uuid))->>'repo_id','9112','context keeps the repo id');
select ok(ai_runner_context(gen_random_uuid()) is null,'unknown job has no context');

select ok(save_ai_collection(current_setting('test.job')::uuid,'[]','body',encode(extensions.digest('body','sha256'),'hex'),0,false),'saved');
select ok(ai_runner_context(current_setting('test.job')::uuid) is null,'context only while collecting');
select ok((claim_ai_job('call'))->>'id'=current_setting('test.job'),'calling');
select ok(start_ai_call(current_setting('test.job')::uuid,'a1-2026-12-08'),'call recorded');
select ok(finish_ai_job(current_setting('test.job')::uuid,
 '{"summary":"save()가 빈 목록을 읽음","cause":"c","evidence":[],"confidence":"low","category":"fix"}','{"model":"m"}'),'report saved');

-- 다른 알림은 기존 그대로이고 ai_report 행에만 요약이 붙는다.
create temp table claimed as select p from claim_notification_payloads(100) p;
select ok(exists(select from claimed where p->>'event'='ai_report'),'report notification claimed');
select ok(not exists(select from claimed where p->>'event'='ai_report' and p->>'ai_summary' is distinct from 'save()가 빈 목록을 읽음'),
 'every report notification carries the one-line summary');
select ok(not exists(select from claimed where p->>'event'<>'ai_report' and p ? 'ai_summary'),'other events have no summary field');
select ok(not exists(select from claimed where p->>'channel'='email' and p->>'event'='ai_report'),'no report email');
select ok(has_function_privilege('service_role','claim_notification_payloads(integer)','execute')
 and not has_function_privilege('authenticated','claim_notification_payloads(integer)','execute'),'claim stays service-only');

select * from finish();
rollback;
