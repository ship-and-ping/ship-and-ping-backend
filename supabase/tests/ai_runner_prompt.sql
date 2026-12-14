begin;
-- T130: AI 조사 실행기가 대시보드와 같은 요청문 재료를 받는다(ai_runner_prompt). 권한·가림·클레임 되돌리기를 본다.
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();

insert into auth.users(id) values ('00000000-0000-4000-a000-00000000a130'),('00000000-0000-4000-b000-00000000b130');
select set_config('test.a','00000000-0000-4000-a000-00000000a130',true);
select set_config('test.b','00000000-0000-4000-b000-00000000b130',true);
select set_config('test.session_a',jsonb_build_object('sub',current_setting('test.a'),'role','authenticated')::text,true);
select set_config('test.session_b',jsonb_build_object('sub',current_setting('test.b'),'role','authenticated')::text,true);
insert into apps(id,owner_id,name) values (current_setting('test.a')::uuid,current_setting('test.a')::uuid,'앱');
insert into features(id,app_id,kind,method,route,name)
 values (current_setting('test.a')::uuid,current_setting('test.a')::uuid,'auto','POST','/memos/:id','메모 저장 ops@example.com');
insert into app_versions(app_id,version,first_seen_at) values
 (current_setting('test.a')::uuid,repeat('a',40),now()-interval '2 hours'),
 (current_setting('test.a')::uuid,repeat('b',40),now()-interval '20 minutes');
insert into error_samples(app_id,feature_id,version,at,error_kind,message,http_status) values
 (current_setting('test.a')::uuid,current_setting('test.a')::uuid,repeat('b',40),now()-interval '2 minutes','server',
  'IndexError: list index out of range for ops@example.com',500);

select ok(has_function_privilege('service_role','ai_runner_prompt(uuid)','execute')
 and not has_function_privilege('authenticated','ai_runner_prompt(uuid)','execute')
 and not has_function_privilege('anon','ai_runner_prompt(uuid)','execute'),'runner prompt is service-only');

select link_github_installation(current_setting('test.a')::uuid,130,'{"login":"team","type":"Organization"}',
 '[{"id":9130,"full_name":"team/app","default_branch":"main"}]');
select set_config('request.jwt.claims',current_setting('test.session_a'),true);
set local role authenticated;
select choose_ai_repo(current_setting('test.a')::uuid,9130);
reset role;

insert into incidents(app_id,feature_id,kind,status,opened_at,opened_version,metric_at_open)
 values (current_setting('test.a')::uuid,current_setting('test.a')::uuid,'failure','open',now()-interval '1 minute',repeat('b',40),
  '{"total":40,"failures":3,"failure_rule":"new_error"}');
select set_config('test.job',(claim_ai_job('collect'))->>'id',true);

-- 실행기는 service role로 부른다. 다른 사용자의 클레임이 남아 있어도 job 앱의 소유자로 읽고, 끝나면 되돌린다.
select set_config('request.jwt.claims',current_setting('test.session_b'),true);
select set_config('request.jwt.claim.sub','',true);
create temp table prompt as select ai_runner_prompt(current_setting('test.job')::uuid) p;
select is(current_setting('request.jwt.claims'),current_setting('test.session_b'),'caller claims are restored');
select is(current_setting('request.jwt.claim.sub'),'','legacy sub claim is restored');

select ok((select p->'prompt_context' ? 'incident_start' from prompt),'dashboard prompt context (incident_prompt_context) is included');
select ok((select p->'prompt_context' ? 'flow_minutes' from prompt),'flow minutes (memory, CPU, requests) are included');
select ok((select p->'prompt_context' ? 'server_connected' from prompt),'server connection flag is included');
select ok((select p ? 'server_context' from prompt),'server context key is present');
select ok((select p->'verification' ? 'consecutive_successes' from prompt),'resolution check (incident_verification) is included');
select is((select p#>>'{incident,metric_at_open,failure_rule}' from prompt),'new_error','opening metrics keep the new-error rule');
select is((select p#>>'{incident,opened_version}' from prompt),repeat('b',40),'opened version for the deploy comparison');
select is((select jsonb_array_length(p->'versions') from prompt),2,'both versions for the deploy comparison');
select is((select p#>>'{versions,0,version}' from prompt),repeat('b',40),'versions are newest first like the dashboard');
select is((select p#>>'{samples,0,message}' from prompt),'IndexError','error message is reduced to the error name');
select is((select p#>>'{samples,0,http_status}' from prompt),'500','error sample keeps the status');
select ok((select p::text !~ 'ops@example\.com' from prompt),'no email anywhere in the runner prompt input');
select is((select p#>>'{feature,method}' from prompt),'POST','feature method for the prompt');
select ok((select (p->>'now')::timestamptz is not null from prompt),'server time for relative wording');

select ok(ai_runner_prompt(gen_random_uuid()) is null,'unknown job has no prompt input');
select ok(save_ai_collection(current_setting('test.job')::uuid,'[]','body',encode(extensions.digest('body','sha256'),'hex'),0,false),'saved');
select ok(ai_runner_prompt(current_setting('test.job')::uuid) is null,'prompt input only while collecting');

select * from finish();
rollback;
