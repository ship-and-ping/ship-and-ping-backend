begin;
-- T133: note_ai_call이 ai_http의 HTTP 상태 번호와 Gemini 오류 이름(error.status)을 남긴다
-- (supabase/migrations/20261215000100_T133_ai_call_http_status.sql, docs/개선-기록/ai-비서.md).
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();

insert into auth.users(id) values ('00000000-0000-4000-a000-00000000a133');
select set_config('test.a','00000000-0000-4000-a000-00000000a133',true);
select set_config('test.session_a',jsonb_build_object('sub',current_setting('test.a'),'role','authenticated')::text,true);
insert into apps(id,owner_id,name) values (current_setting('test.a')::uuid,current_setting('test.a')::uuid,'앱');
insert into features(id,app_id,kind,method,route,name)
 values ('00000000-0000-4000-f000-000000001331',current_setting('test.a')::uuid,'auto','GET','/t133','기능');
select link_github_installation(current_setting('test.a')::uuid,133,'{"login":"team","type":"Organization"}',
 '[{"id":9133,"full_name":"team/app","default_branch":"main"}]');
select set_config('request.jwt.claims',current_setting('test.session_a'),true);
set local role authenticated;
select choose_ai_repo(current_setting('test.a')::uuid,9133);
reset role;

insert into incidents(app_id,feature_id,kind,status,opened_at,opened_version)
 values (current_setting('test.a')::uuid,'00000000-0000-4000-f000-000000001331','failure','open',now(),'v1');
select set_config('test.job',(select j.id::text from private.ai_jobs j join incidents i on i.id=j.incident_id
 where i.app_id=current_setting('test.a')::uuid),true);
select ok(current_setting('test.job') <> '','job created');
select claim_ai_job('collect');
select ok(save_ai_collection(current_setting('test.job')::uuid,'[]','body',encode(extensions.digest('body','sha256'),'hex'),0,false),
 'collected');
select ok((claim_ai_job('call'))->>'id'=current_setting('test.job'),'calling');
select ok(start_ai_call(current_setting('test.job')::uuid,'a1'),'called');

create function pg_temp.last() returns jsonb language sql as $$
 select (call_log->(jsonb_array_length(call_log)-1))-'at' from private.ai_jobs where id=current_setting('test.job')::uuid
$$;

-- 권한은 T131 그대로: 서비스 키만.
select ok(has_function_privilege('service_role','note_ai_call(uuid,jsonb)','execute')
 and not has_function_privilege('authenticated','note_ai_call(uuid,jsonb)','execute')
 and not has_function_privilege('anon','note_ai_call(uuid,jsonb)','execute'),'note_ai_call is still service-only');

select ok(note_ai_call(current_setting('test.job')::uuid,
 '{"result":"ai_http","elapsed_ms":362,"timeout_ms":90000,"bytes":7837,"model":"gemini-flash-latest",
   "thinking":"thinkingLevel:low","http_status":503,"error_status":"UNAVAILABLE"}'),'noted');
select is(pg_temp.last(),
 '{"result":"ai_http","elapsed_ms":362,"timeout_ms":90000,"bytes":7837,"model":"gemini-flash-latest",
   "thinking":"thinkingLevel:low","http_status":503,"error_status":"UNAVAILABLE"}'::jsonb,'status number and error name kept');

select note_ai_call(current_setting('test.job')::uuid,'{"result":"ai_http","http_status":400,"error_status":"INVALID_ARGUMENT"}');
select is(pg_temp.last(),'{"result":"ai_http","http_status":400,"error_status":"INVALID_ARGUMENT"}'::jsonb,'400 INVALID_ARGUMENT');

-- 거부: 3자리 범위 밖·글자·소수·음수, 모양이 다른 이름(소문자·공백·메시지·41자·배열).
select note_ai_call(current_setting('test.job')::uuid,'{"result":"ai_http","http_status":99,"error_status":"invalid_argument"}');
select is(pg_temp.last(),'{"result":"ai_http"}'::jsonb,'two digits and a lowercase name are dropped');
select note_ai_call(current_setting('test.job')::uuid,'{"result":"ai_http","http_status":600,"error_status":"UNAVAILABLE MODEL"}');
select is(pg_temp.last(),'{"result":"ai_http"}'::jsonb,'600 and a name with a space are dropped');
select note_ai_call(current_setting('test.job')::uuid,'{"result":"ai_http","http_status":"503","error_status":["UNAVAILABLE"]}');
select is(pg_temp.last(),'{"result":"ai_http"}'::jsonb,'a number as text and a name in an array are dropped');
select note_ai_call(current_setting('test.job')::uuid,'{"result":"ai_http","http_status":503.5,"error_status":"The model is overloaded."}');
select is(pg_temp.last(),'{"result":"ai_http"}'::jsonb,'a fraction and a message are dropped');
select note_ai_call(current_setting('test.job')::uuid,
 jsonb_build_object('result','ai_http','http_status',-503,'error_status',repeat('A',41)));
select is(pg_temp.last(),'{"result":"ai_http"}'::jsonb,'a negative number and a 41-letter name are dropped');
select note_ai_call(current_setting('test.job')::uuid,
 '{"result":"ai_http","http_status":1000,"error_status":"PERMISSION_DENIED","message":"key AIza... for team/app","owner_id":"x"}');
select is(pg_temp.last(),'{"result":"ai_http","error_status":"PERMISSION_DENIED"}'::jsonb,'four digits and unknown fields are dropped');
select is(jsonb_array_length((select call_log from private.ai_jobs where id=current_setting('test.job')::uuid)),4,'still at most four');

select * from finish();
rollback;
