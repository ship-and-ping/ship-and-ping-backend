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
 values (current_setting('test.a')::uuid,current_setting('test.a')::uuid,'auto','POST','/memos/:id','메모 저장 ops@example.com'),
  ('00000000-0000-4000-a000-00000000f130',current_setting('test.a')::uuid,'auto','GET','/memos','메모 목록');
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
select set_config('test.incident',(select incident_id::text from private.ai_jobs where id=current_setting('test.job')::uuid),true);
insert into notifications(incident_id,channel,event,sent_at,ok)
 values (current_setting('test.incident')::uuid,'slack','open',now()-interval '50 seconds',true);
-- 이웃 문제 53개: 열린 시각에 가까운 3개(20~40초 전)와 그보다 늦지만 먼 50개(10분 뒤). 50개 상한에서 가까운 것이 남아야 한다.
insert into incidents(id,app_id,feature_id,kind,status,opened_at,closed_at,opened_version)
 select ('00000000-0000-4000-c000-0000000001'||lpad(n::text,2,'0'))::uuid,current_setting('test.a')::uuid,
  '00000000-0000-4000-a000-00000000f130'::uuid,'slow','resolved',now()-interval '1 minute'-n*interval '10 seconds',now(),repeat('b',40)
 from generate_series(2,4) n;
insert into incidents(app_id,feature_id,kind,status,opened_at,closed_at,opened_version)
 select current_setting('test.a')::uuid,'00000000-0000-4000-a000-00000000f130'::uuid,'slow','resolved',
  now()+interval '9 minutes'+n*interval '1 second',now()+interval '10 minutes',repeat('b',40)
 from generate_series(1,50) n;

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
select is((select p#>>'{incident,notifications,0,event}' from prompt),'open','notifications of the incident like loadMonitor');
select is((select p#>>'{incident,notifications,0,channel}' from prompt),'slack','T153: each notification names its channel like loadMonitor');
select is((select jsonb_array_length(p->'incidents') from prompt),50,'at most 50 neighbor incidents');
select ok((select (select count(*) from jsonb_array_elements(p->'incidents') x
   where x->>'id' like '00000000-0000-4000-c000-0000000001%')=3 from prompt),
 'neighbors closest to the onset are kept over later, farther ones');
select ok((select (select bool_and((a.v->>'opened_at')::timestamptz>=(b.v->>'opened_at')::timestamptz)
   from jsonb_array_elements(p->'incidents') with ordinality a(v,n)
   join jsonb_array_elements(p->'incidents') with ordinality b(v,m) on b.m=a.n+1)
 from prompt),'neighbors are returned newest first like the dashboard list');

-- 응답 모양 계약(T130 수정 1). web/src/ai-runner-prompt.test.ts가 이 블록을 읽어 web 픽스처(loadMonitor 모양)와 맞댄다.
-- exact: 이 경로의 객체마다 키가 정확히 이것(경로 끝 []는 배열의 각 원소). includes: 다른 RPC가 만드는 객체라 이 키는 꼭 있다.
create temp table shape as select $shape${
  "exact": {
    "": ["feature", "features", "incident", "incidents", "now", "prompt_context", "samples", "server_context", "step",
      "verification", "versions"],
    "incident": ["closed_at", "feature_id", "id", "kind", "metric_at_open", "metric_worst", "notifications", "opened_at",
      "opened_version", "resolved_version", "status"],
    "incident.notifications[]": ["channel", "event", "ok", "sent_at"],
    "feature": ["baselines", "id", "kind", "method", "name", "route", "slow_threshold_ms"],
    "features[]": ["id", "name"],
    "incidents[]": ["closed_at", "feature_id", "id", "kind", "metric_at_open", "metric_worst", "notifications", "opened_at",
      "opened_version", "resolved_version", "status"],
    "versions[]": ["first_seen_at", "last_seen_at", "version"],
    "samples[]": ["at", "error_kind", "http_status", "message"]
  },
  "includes": {
    "prompt_context": ["flow_minutes", "incident_start", "rpm_fixed", "server_connected"],
    "verification": ["consecutive_successes", "latest_duration_ms", "latest_success", "version"]
  }
}$shape$::jsonb s;
-- 경로(a.b[] 모양)가 가리키는 객체들.
create function pg_temp.objects_at(doc jsonb, path text) returns setof jsonb language plpgsql as $$
declare cur jsonb[] := array[doc]; nxt jsonb[]; part text; o jsonb;
begin
 if path<>'' then
  foreach part in array string_to_array(path,'.') loop
   nxt := '{}';
   foreach o in array cur loop
    if part like '%[]' then nxt := nxt || array(select jsonb_array_elements(o->left(part,-2)));
    else nxt := array_append(nxt,o->part); end if;
   end loop;
   cur := nxt;
  end loop;
 end if;
 return query select x from unnest(cur) x where jsonb_typeof(x)='object';
end $$;
select is(
 (select array_agg(distinct ks) from (select (select jsonb_agg(k order by k) from jsonb_object_keys(o) k) ks
   from pg_temp.objects_at(prompt.p,e.key) o) x),
 array[(select jsonb_agg(v order by v) from jsonb_array_elements_text(e.value) v)],'runner prompt shape: '||coalesce(nullif(e.key,''),'(top)'))
from prompt, shape, jsonb_each(shape.s->'exact') e order by e.key;
select ok(prompt.p->e.key ?& array(select jsonb_array_elements_text(e.value)),'runner prompt includes: '||e.key)
from prompt, shape, jsonb_each(shape.s->'includes') e order by e.key;

-- 대시보드는 기록 끊김(silent)과 닫음(dismissed)에서 해결 확인을 읽지 않고, 기록 끊김은 기능·오류 예시·단계도 없다.
create function pg_temp.collecting_job(incident uuid) returns uuid language sql as $$
 insert into private.ai_jobs(incident_id,app_id,installation_id,repo_id,full_name,status)
 values (incident,current_setting('test.a')::uuid,130,9130,'team/app','collecting')
 on conflict (incident_id) do update set status='collecting' returning id
$$;
insert into incidents(id,app_id,feature_id,kind,status,opened_at,opened_version,metric_at_open)
 values ('00000000-0000-4000-c000-000000000201',current_setting('test.a')::uuid,null,'silent','open',now()-interval '30 seconds',
  repeat('b',40),jsonb_build_object('window',10,'last_received',now()-interval '15 minutes')),
 ('00000000-0000-4000-c000-000000000202',current_setting('test.a')::uuid,current_setting('test.a')::uuid,'failure','dismissed',
  now()-interval '3 minutes',repeat('b',40),'{"total":40,"failures":3}');
update incidents set closed_at=now()-interval '30 seconds' where id='00000000-0000-4000-c000-000000000202';
create temp table branch as select k,ai_runner_prompt(pg_temp.collecting_job(id)) p
 from (values ('silent','00000000-0000-4000-c000-000000000201'::uuid),('dismissed','00000000-0000-4000-c000-000000000202'::uuid)) v(k,id);
select is((select jsonb_typeof(p->'verification') from branch where k='silent'),'null','silent: no resolution check');
select is((select p->'samples' from branch where k='silent'),'[]'::jsonb,'silent: no error samples');
select is((select jsonb_typeof(p->'feature') from branch where k='silent'),'null','silent: no feature');
select is((select jsonb_typeof(p->'step') from branch where k='silent'),'null','silent: no step');
select ok((select p ? 'prompt_context' from branch where k='silent'),'silent: prompt context is still included');
select is((select jsonb_typeof(p->'verification') from branch where k='dismissed'),'null','dismissed: no resolution check');
select is((select jsonb_array_length(p->'samples') from branch where k='dismissed'),1,'dismissed: error samples like the dashboard');
select is((select array_agg(tk order by tk) from branch x, jsonb_object_keys(x.p) tk where x.k=b.k),
 (select array_agg(v order by v) from shape, jsonb_array_elements_text(shape.s#>'{exact,""}') v),b.k||': same top-level keys')
from branch b;

select ok(ai_runner_prompt(gen_random_uuid()) is null,'unknown job has no prompt input');
select ok(save_ai_collection(current_setting('test.job')::uuid,'[]','body',encode(extensions.digest('body','sha256'),'hex'),0,false),'saved');
select ok(ai_runner_prompt(current_setting('test.job')::uuid) is null,'prompt input only while collecting');

select * from finish();
rollback;
