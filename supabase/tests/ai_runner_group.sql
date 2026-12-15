begin;
-- T131: 같은 원인 문제 묶기, 닫힌 문제 건너뛰기, 실제 호출 수로 다시 시도 세기, 호출 수치 기록
-- (supabase/migrations/20261214000200_T131_ai_runner_group.sql, docs/개선-기록/ai-비서.md 10절 찾은 문제 4·7·11).
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();
-- set_config 이름은 대소문자를 가리지 않는다: 'test.A'는 'test.a'(앱 id)를 덮어쓰므로 문제 이름은 겹치지 않게 짓는다.

insert into auth.users(id) values ('00000000-0000-4000-a000-00000000a131');
select set_config('test.a','00000000-0000-4000-a000-00000000a131',true);
select set_config('test.session_a',jsonb_build_object('sub',current_setting('test.a'),'role','authenticated')::text,true);
insert into apps(id,owner_id,name) values (current_setting('test.a')::uuid,current_setting('test.a')::uuid,'앱');
insert into features(id,app_id,kind,method,route,name)
 select ('00000000-0000-4000-f000-'||lpad((1300+n)::text,12,'0'))::uuid,current_setting('test.a')::uuid,'auto','GET','/t131/'||n,'기능'||n
 from generate_series(1,11) n;
-- 묶이지 않는 문제도 여럿 만드므로 체험 한도에 걸리지 않게 늘린다(한도 세기는 사용량 행 수로 따로 본다).
insert into private.ai_grants(owner_id,extra_trials) values (current_setting('test.a')::uuid,30);

select link_github_installation(current_setting('test.a')::uuid,131,'{"login":"team","type":"Organization"}',
 '[{"id":9131,"full_name":"team/app","default_branch":"main"}]');
select set_config('request.jwt.claims',current_setting('test.session_a'),true);
set local role authenticated;
select choose_ai_repo(current_setting('test.a')::uuid,9131);
reset role;
insert into alert_channels(app_id,owner_id,email_enabled,push_enabled)
 values (current_setting('test.a')::uuid,current_setting('test.a')::uuid,true,true)
 on conflict(app_id) do update set push_enabled=true;
insert into push_subscriptions(user_id,endpoint,p256dh,auth,user_agent)
 values (current_setting('test.a')::uuid,'https://web.push.apple.com/a131','B'||repeat('A',86),repeat('A',22),'PC');

create function pg_temp.open(n integer, k text, version text, at timestamptz) returns uuid language sql as $$
 insert into incidents(app_id,feature_id,kind,status,opened_at,opened_version)
 values (current_setting('test.a')::uuid,('00000000-0000-4000-f000-'||lpad((1300+n)::text,12,'0'))::uuid,k,'open',at,version) returning id
$$;
create function pg_temp.close(incident uuid) returns void language sql as $$
 update incidents set status='resolved',closed_at=now() where id=incident
$$;
create function pg_temp.job(incident uuid) returns private.ai_jobs language sql as $$
 select * from private.ai_jobs where incident_id=incident
$$;
create function pg_temp.usage(k text, job uuid default null) returns bigint language sql as $$
 select count(*) from private.ai_usage where owner_id=current_setting('test.a')::uuid and kind=k and (job is null or job_id=job)
$$;
-- 수집 단계를 잡고 저장한다. 잡힌 job이 이 문제의 것이 아니면 save가 false(collecting 아님)라 시험이 깨진다.
create function pg_temp.collect(incident uuid, body text) returns boolean language sql as $$
 select claim_ai_job('collect');
 select save_ai_collection((pg_temp.job(incident)).id,'[]',body,encode(extensions.digest(body,'sha256'),'hex'),0,false);
$$;
create function pg_temp.expire(job uuid) returns void language sql as $$
 update private.ai_jobs set locked_until=now()-interval '1 second' where id=job
$$;

-- 권한: 묶음 표는 API 역할이 못 읽고, 호출 수치 기록은 서비스 키만.
select ok(not has_table_privilege('authenticated','private.ai_job_incidents','select')
 and not has_table_privilege('service_role','private.ai_job_incidents','select'),'group table has no API grants');
select ok(has_function_privilege('service_role','note_ai_call(uuid,jsonb)','execute')
 and not has_function_privilege('authenticated','note_ai_call(uuid,jsonb)','execute')
 and not has_function_privilege('anon','note_ai_call(uuid,jsonb)','execute'),'note_ai_call is service-only');

---------------------------------------------------------------------------
-- 1. 묶기: 같은 버전·같은 종류·연 시각 5분 안 → 조사 하나, 사용량 한 번.
---------------------------------------------------------------------------
select set_config('test.first',pg_temp.open(1,'slow','v1',now())::text,true);
select is((pg_temp.job(current_setting('test.first')::uuid)).status,'queued','first incident queues a job');
select set_config('test.jobA',(pg_temp.job(current_setting('test.first')::uuid)).id::text,true);
select set_config('test.B',pg_temp.open(2,'slow','v1',now()+interval '1 minute')::text,true);
select ok((pg_temp.job(current_setting('test.B')::uuid)).id is null,'same cause 1 min later: no second job');
select is((select job_id::text from private.ai_job_incidents where incident_id=current_setting('test.B')::uuid),
 current_setting('test.jobA'),'it joins the first job');
select set_config('test.F',pg_temp.open(6,'slow','v1',now()-interval '2 minutes')::text,true);
select is((select job_id::text from private.ai_job_incidents where incident_id=current_setting('test.F')::uuid),
 current_setting('test.jobA'),'an incident opened a little earlier also joins');
select is(pg_temp.usage('trial_hold'),1::bigint,'one trial held for three incidents');
select is(pg_temp.usage('enqueue'),1::bigint,'one enqueue for three incidents');

select set_config('test.C',pg_temp.open(3,'failure','v1',now()+interval '1 minute')::text,true);
select ok((pg_temp.job(current_setting('test.C')::uuid)).id is not null,'another kind (failure vs slow) gets its own job');
-- 오류는 기능이 다르면 같은 버전·5분 안이라도 묶지 않는다(서로 다른 코드 줄의 오류를 한 보고서로 덮지 않게).
select set_config('test.N',pg_temp.open(9,'failure','v1',now()+interval '90 seconds')::text,true);
select ok((pg_temp.job(current_setting('test.N')::uuid)).id is not null,'a failure in another feature gets its own job');
select ok(not exists(select from private.ai_job_incidents where incident_id=current_setting('test.N')::uuid),'and is not joined to the open failure');
select set_config('test.D',pg_temp.open(4,'slow','v2',now()+interval '1 minute')::text,true);
select ok((pg_temp.job(current_setting('test.D')::uuid)).id is not null,'another version gets its own job');
-- 묶인 문제 중 가장 늦게 연 B(+1분)에서도 5분 넘게 떨어진 +7분.
select set_config('test.E',pg_temp.open(5,'slow','v1',now()+interval '7 minutes')::text,true);
select ok((pg_temp.job(current_setting('test.E')::uuid)).id is not null,'outside the 5-minute window gets its own job');
select is(pg_temp.usage('trial_hold'),5::bigint,'each separate job holds its own trial');

-- 다른 앱(같은 계정·같은 레포)과 다른 계정의 앱은 같은 버전·느림·같은 시각이라도 묶지 않는다.
insert into auth.users(id) values ('00000000-0000-4000-a000-00000000b131');
select set_config('test.owner2','00000000-0000-4000-a000-00000000b131',true);
insert into apps(id,owner_id,name) values
 ('00000000-0000-4000-a000-0000000a2131',current_setting('test.a')::uuid,'앱2'),
 ('00000000-0000-4000-a000-0000000b1131',current_setting('test.owner2')::uuid,'남의 앱');
insert into features(id,app_id,kind,method,route,name) values
 ('00000000-0000-4000-f000-0000000a2131','00000000-0000-4000-a000-0000000a2131','auto','GET','/t131/a2','기능a2'),
 ('00000000-0000-4000-f000-0000000b1131','00000000-0000-4000-a000-0000000b1131','auto','GET','/t131/b1','기능b1');
select link_github_installation(current_setting('test.owner2')::uuid,132,'{"login":"other","type":"Organization"}',
 '[{"id":9132,"full_name":"other/app","default_branch":"main"}]');
select set_config('request.jwt.claims',current_setting('test.session_a'),true);
set local role authenticated;
select choose_ai_repo('00000000-0000-4000-a000-0000000a2131'::uuid,9131);
reset role;
select set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('test.owner2'),'role','authenticated')::text,true);
set local role authenticated;
select choose_ai_repo('00000000-0000-4000-a000-0000000b1131'::uuid,9132);
reset role;
create function pg_temp.open_in(app uuid, feature uuid) returns uuid language sql as $$
 insert into incidents(app_id,feature_id,kind,status,opened_at,opened_version)
 values (app,feature,'slow','open',now()+interval '1 minute','v1') returning id
$$;
select set_config('test.A2',pg_temp.open_in('00000000-0000-4000-a000-0000000a2131','00000000-0000-4000-f000-0000000a2131')::text,true);
select set_config('test.B1',pg_temp.open_in('00000000-0000-4000-a000-0000000b1131','00000000-0000-4000-f000-0000000b1131')::text,true);
select ok((pg_temp.job(current_setting('test.A2')::uuid)).id is not null
 and not exists(select from private.ai_job_incidents where incident_id=current_setting('test.A2')::uuid),
 'another app of the same account on the same repo gets its own job');
select ok((pg_temp.job(current_setting('test.B1')::uuid)).id is not null
 and not exists(select from private.ai_job_incidents where incident_id=current_setting('test.B1')::uuid),
 'another account''s app gets its own job');
select is((select count(*) from private.ai_usage where owner_id=current_setting('test.owner2')::uuid and kind='trial_hold'),1::bigint,
 'the other account holds its own trial');

select set_config('request.jwt.claims',current_setting('test.session_a'),true);
set local role authenticated;
select is((ai_report(current_setting('test.B')::uuid))->>'status','queued','joined incident reads the shared job');
select is((ai_report(current_setting('test.B')::uuid))->'group_incidents',
 jsonb_build_array(current_setting('test.first'),current_setting('test.F'),current_setting('test.B')),
 'group lists the first incident, then by open time');
select is((ai_report(current_setting('test.first')::uuid))->'group_incidents',(ai_report(current_setting('test.F')::uuid))->'group_incidents',
 'every member sees the same group');
select is((ai_report(current_setting('test.B')::uuid))->>'group_lead_feature','기능1','joined incident names the feature the job is based on');
select is((ai_report(current_setting('test.C')::uuid))->'group_incidents',jsonb_build_array(current_setting('test.C')),
 'a single incident is its own group');
reset role;

-- 다른 job은 끝내 두고 묶인 job만 본다.
update private.ai_jobs set status='skipped',reason='stale',finished_at=now(),locked_until=null
 where incident_id in (current_setting('test.C')::uuid,current_setting('test.N')::uuid,current_setting('test.D')::uuid,
  current_setting('test.E')::uuid,current_setting('test.A2')::uuid,current_setting('test.B1')::uuid);

---------------------------------------------------------------------------
-- 2. 닫힌 문제: 묶인 문제 하나라도 열려 있으면 계속, 모두 닫히면 호출 직전에 skipped(closed)·체험 돌려주기.
---------------------------------------------------------------------------
select pg_temp.close(current_setting('test.first')::uuid);
select ok(pg_temp.collect(current_setting('test.first')::uuid,'body-A'),'first incident closed, others open: still collected');
select ok((claim_ai_job('call'))->>'id'=current_setting('test.jobA'),'and claimed for the call');
select pg_temp.close(current_setting('test.B')::uuid);
select pg_temp.close(current_setting('test.F')::uuid);
select ok(not start_ai_call(current_setting('test.jobA')::uuid,'a1'),'all closed right before the call: no call');
select is((pg_temp.job(current_setting('test.first')::uuid)).reason,'closed','job skipped as closed');
select is((pg_temp.job(current_setting('test.first')::uuid)).status,'skipped','status skipped');
select is(pg_temp.usage('call',current_setting('test.jobA')::uuid),0::bigint,'no daily call spent');
select is(pg_temp.usage('trial_refund',current_setting('test.jobA')::uuid),1::bigint,'trial refunded once');
select ok(not exists(select from private.ai_payloads where job_id=current_setting('test.jobA')::uuid),'unsent payload deleted');

select set_config('test.G',pg_temp.open(7,'failure','v3',now())::text,true);
select pg_temp.close(current_setting('test.G')::uuid);
select ok(claim_ai_job('collect') is null,'a closed incident is not collected');
select is((pg_temp.job(current_setting('test.G')::uuid)).reason,'closed','queued job skipped as closed at claim');
select is(pg_temp.usage('trial_refund',(pg_temp.job(current_setting('test.G')::uuid)).id),1::bigint,'and refunded');

select set_config('test.K',pg_temp.open(8,'slow','v1',now()+interval '1 minute')::text,true);
select ok((pg_temp.job(current_setting('test.K')::uuid)).id is not null,'a closed group is not joined: new job');
update private.ai_jobs set status='skipped',reason='stale',finished_at=now() where incident_id=current_setting('test.K')::uuid;

---------------------------------------------------------------------------
-- 3. 다시 시도는 실제 호출 수(calls)로. 호출 없이 끝난 회차는 호출 기회를 쓰지 않는다(찾은 문제 11).
---------------------------------------------------------------------------
select set_config('test.H',pg_temp.open(8,'failure','v4',now())::text,true);
select set_config('test.jobH',(pg_temp.job(current_setting('test.H')::uuid)).id::text,true);
select ok(pg_temp.collect(current_setting('test.H')::uuid,'body-H'),'H collected');
select is((claim_ai_job('call'))->>'calls','0','claim tells the runner how many calls were made');
select ok(start_ai_call(current_setting('test.jobH')::uuid,'a1'),'first call');
select is((pg_temp.job(current_setting('test.H')::uuid)).calls,1,'calls counted at the call');
select pg_temp.expire(current_setting('test.jobH')::uuid);
select is((claim_ai_job('call'))->>'calls','1','second run (e.g. token retry, no call)');
select pg_temp.expire(current_setting('test.jobH')::uuid);
select is((claim_ai_job('call'))->>'attempts','3','third run is still claimed: the retry was not used up');
select ok(start_ai_call(current_setting('test.jobH')::uuid,'a1'),'second call happens');
select is(pg_temp.usage('call',current_setting('test.jobH')::uuid),2::bigint,'two daily calls');
-- T138: 호출 상한은 4번(private.ai_max_calls). 세 번째·네 번째 호출까지 잡힌다.
select pg_temp.expire(current_setting('test.jobH')::uuid);
select is((claim_ai_job('call'))->>'calls','2','T138: claimed again after two calls');
select ok(start_ai_call(current_setting('test.jobH')::uuid,'a1'),'third call');
select pg_temp.expire(current_setting('test.jobH')::uuid);
select is((claim_ai_job('call'))->>'calls','3','claimed for the fourth call');
select ok(start_ai_call(current_setting('test.jobH')::uuid,'a1'),'fourth call');
select pg_temp.expire(current_setting('test.jobH')::uuid);
select ok(claim_ai_job('call') is null,'after four calls the job is not claimed again');
select is((pg_temp.job(current_setting('test.H')::uuid)).reason,'attempts','ended as attempts');

select set_config('test.L',pg_temp.open(1,'failure','v5',now())::text,true);
select set_config('test.jobL',(pg_temp.job(current_setting('test.L')::uuid)).id::text,true);
select ok(pg_temp.collect(current_setting('test.L')::uuid,'body-L'),'L collected');
select ok((claim_ai_job('call'))->>'id'=current_setting('test.jobL'),'claim 1');
select pg_temp.expire(current_setting('test.jobL')::uuid);
select ok((claim_ai_job('call'))->>'id'=current_setting('test.jobL'),'claim 2 without a call');
select pg_temp.expire(current_setting('test.jobL')::uuid);
select ok((claim_ai_job('call'))->>'id'=current_setting('test.jobL'),'claim 3 without a call');
select pg_temp.expire(current_setting('test.jobL')::uuid);
select ok((claim_ai_job('call'))->>'id'=current_setting('test.jobL'),'claim 4 without a call');
select pg_temp.expire(current_setting('test.jobL')::uuid);
select ok(claim_ai_job('call') is null,'runs that never reach the call stop after four claims');
select is((pg_temp.job(current_setting('test.L')::uuid)).reason,'attempts','ended as attempts');
select is(pg_temp.usage('trial_refund',current_setting('test.jobL')::uuid),1::bigint,'and refunded');

---------------------------------------------------------------------------
-- 4. 호출 수치(call_log): 숫자와 정해진 모양의 이름만, 최근 4개.
---------------------------------------------------------------------------
select set_config('test.M',pg_temp.open(2,'failure','v8',now())::text,true);
select set_config('test.jobM',(pg_temp.job(current_setting('test.M')::uuid)).id::text,true);
select ok(pg_temp.collect(current_setting('test.M')::uuid,'body-M'),'M collected');
select ok(not note_ai_call(current_setting('test.jobM')::uuid,'{"elapsed_ms":1}'),'nothing noted before the call');
select ok((claim_ai_job('call'))->>'id'=current_setting('test.jobM'),'M calling');
select ok(start_ai_call(current_setting('test.jobM')::uuid,'a1'),'M called');
select ok(note_ai_call(current_setting('test.jobM')::uuid,
 '{"result":"timeout","elapsed_ms":45012,"timeout_ms":90000,"bytes":6075,"phase":"headers","model":"gemini-flash-latest",
   "thinking":"thinkingLevel:low","thoughts":2100,"body":"def save(): ...","finish":"max tokens!","extra":1}'),'stats noted');
select is(((pg_temp.job(current_setting('test.M')::uuid)).call_log->0)-'at',
 '{"result":"timeout","elapsed_ms":45012,"timeout_ms":90000,"bytes":6075,"phase":"headers","model":"gemini-flash-latest",
   "thinking":"thinkingLevel:low","thoughts":2100}'::jsonb,'only known numbers and short names are kept');
select throws_ok($$select note_ai_call(current_setting('test.jobM')::uuid,'[]')$$,'22023',null,'stats must be an object');
select note_ai_call(current_setting('test.jobM')::uuid,jsonb_build_object('elapsed_ms',n)) from generate_series(1,5) n;
select is(jsonb_array_length((pg_temp.job(current_setting('test.M')::uuid)).call_log),4,'at most four entries');
select is((pg_temp.job(current_setting('test.M')::uuid)).call_log->3->>'elapsed_ms','5','newest kept last');
select ok(fail_ai_job(current_setting('test.jobM')::uuid,'timeout'),'M ended');

---------------------------------------------------------------------------
-- 5. 보고서 알림: 묶인 문제 중 열린 문제에만. 모두 닫혔으면 보고서만 붙이고 알림은 만들지 않는다.
---------------------------------------------------------------------------
select set_config('test.I1',pg_temp.open(10,'slow','v6',now())::text,true);
select set_config('test.I2',pg_temp.open(11,'slow','v6',now()+interval '30 seconds')::text,true);
select set_config('test.jobI',(pg_temp.job(current_setting('test.I1')::uuid)).id::text,true);
select ok((pg_temp.job(current_setting('test.I2')::uuid)).id is null,'I2 joins I1');
select ok(pg_temp.collect(current_setting('test.I1')::uuid,'body-I'),'I collected');
select ok((claim_ai_job('call'))->>'id'=current_setting('test.jobI'),'I calling');
select ok(start_ai_call(current_setting('test.jobI')::uuid,'a1'),'I called');
select pg_temp.close(current_setting('test.I1')::uuid);
select ok(finish_ai_job(current_setting('test.jobI')::uuid,
 '{"summary":"누수: 요청마다 history에 쌓임","cause":"c","evidence":[],"confidence":"high","category":"fix"}','{"model":"m"}'),
 'report saved while the first incident closed during the call');
select ok(not exists(select from notifications where incident_id=current_setting('test.I1')::uuid and event='ai_report'),
 'no report notification on the closed incident');
select ok(exists(select from notifications where incident_id=current_setting('test.I2')::uuid and event='ai_report' and channel='push'),
 'the notification goes to the incident still open');
create temp table claimed as select p from claim_notification_payloads(100) p;
select is((select p->>'ai_summary' from claimed where p->>'event'='ai_report' and p->>'incident'=current_setting('test.I2')),
 '누수: 요청마다 history에 쌓임','joined incident notification carries the shared summary');
select set_config('request.jwt.claims',current_setting('test.session_a'),true);
set local role authenticated;
select is((ai_report(current_setting('test.I2')::uuid))#>>'{report,summary}','누수: 요청마다 history에 쌓임','joined incident shows the report');
select is((ai_sent_payload(current_setting('test.I2')::uuid))->>'body','body-I','joined incident shows the bytes sent');
reset role;
-- 보고서가 이미 붙은(done) 조사에도 잇는다. 보고서는 보여 주지만 'AI 원인 보고' 알림은 다시 만들지 않는다.
select set_config('test.I3',pg_temp.open(9,'slow','v6',now()+interval '1 minute')::text,true);
select is((select job_id::text from private.ai_job_incidents where incident_id=current_setting('test.I3')::uuid),
 current_setting('test.jobI'),'a new incident joins the done job');
select ok(not exists(select from notifications where incident_id=current_setting('test.I3')::uuid and event='ai_report'),
 'no second report notification for it');

select set_config('test.J',pg_temp.open(4,'failure','v7',now())::text,true);
select set_config('test.jobJ',(pg_temp.job(current_setting('test.J')::uuid)).id::text,true);
select ok(pg_temp.collect(current_setting('test.J')::uuid,'body-J'),'J collected');
select ok((claim_ai_job('call'))->>'id'=current_setting('test.jobJ'),'J calling');
select ok(start_ai_call(current_setting('test.jobJ')::uuid,'a1'),'J called');
select pg_temp.close(current_setting('test.J')::uuid);
select ok(finish_ai_job(current_setting('test.jobJ')::uuid,'{"summary":"s","cause":"c","confidence":"low","category":"fix"}','{}'),
 'closed during the call: the report is still saved');
select ok(exists(select from private.ai_reports where job_id=current_setting('test.jobJ')::uuid),'report kept for review');
select ok(not exists(select from notifications where incident_id=current_setting('test.J')::uuid and event='ai_report'),
 'no notification that the sender would drop as closed');
select is(pg_temp.usage('trial_refund',current_setting('test.jobJ')::uuid),0::bigint,'a finished call keeps its trial');

select * from finish();
rollback;
