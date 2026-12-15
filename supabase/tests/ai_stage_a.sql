begin;
-- T111: GitHub 설치 연결·조사 대기열·사용량 기록(ADR 2026-12-08-ai-agent-stage-a 1·6·9절).
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();

-- 회원 A(…a111)와 B(…b111), 각자 앱 하나.
insert into auth.users(id) values ('00000000-0000-4000-a000-00000000a111'),('00000000-0000-4000-b000-00000000b111');
insert into apps(id,owner_id,name) select id,id,'앱' from auth.users where id::text like '%111';
insert into features(id,app_id,kind,method,route,name) select id,id,'auto','GET','/memos/:id','메모' from apps where id::text like '%111';
insert into app_versions(app_id,version) select id,'v1' from apps where id::text like '%111';
select set_config('test.a','00000000-0000-4000-a000-00000000a111',true);
select set_config('test.b','00000000-0000-4000-b000-00000000b111',true);
select set_config('test.session_a',jsonb_build_object('sub',current_setting('test.a'),'role','authenticated')::text,true);
select set_config('test.session_b',jsonb_build_object('sub',current_setting('test.b'),'role','authenticated')::text,true);
-- 같은 기능·종류에 열린 문제는 하나뿐이라(incidents_one_open), 새로 열기 전에 앞의 열린 문제를 닫는다.
create function pg_temp.open_incident(app text, kind text default 'failure') returns uuid language sql as $$
 update incidents set status='resolved',closed_at=now() where feature_id=app::uuid and incidents.kind=open_incident.kind and status='open';
 insert into incidents(app_id,feature_id,kind,status,opened_at,opened_version)
 values (app::uuid,case when kind='silent' then null else app::uuid end,kind,'open',now(),'v1') returning id
$$;
create function pg_temp.job_of(incident uuid) returns private.ai_jobs language sql as $$
 select * from private.ai_jobs where incident_id=incident
$$;
create function pg_temp.usage(owner text, k text) returns bigint language sql as $$
 select count(*) from private.ai_usage where owner_id=owner::uuid and kind=k
$$;
create function pg_temp.digest(body text) returns text language sql as $$
 select encode(extensions.digest(body,'sha256'),'hex')
$$;

-- 권한: 테이블은 API 역할 누구도 직접 못 읽고, Worker 함수는 서비스 키만, 웹 함수는 회원만.
select ok(not has_table_privilege('authenticated','private.github_installations','select')
 and not has_table_privilege('service_role','private.ai_payloads','select')
 and not has_table_privilege('authenticated','private.ai_usage','insert'),'private AI tables have no API grants');
select ok(has_function_privilege('service_role','link_github_installation(uuid,bigint,jsonb,jsonb)','execute')
 and not has_function_privilege('authenticated','link_github_installation(uuid,bigint,jsonb,jsonb)','execute')
 and not has_function_privilege('authenticated','claim_ai_job(text)','execute')
 and not has_function_privilege('authenticated','fail_ai_job(uuid,text,integer,boolean)','execute')
 and not has_function_privilege('anon','github_installation_event(text,text,jsonb,jsonb)','execute'),'worker RPCs are service-only');
select ok(has_function_privilege('authenticated','choose_ai_repo(uuid,bigint)','execute')
 and not has_function_privilege('anon','list_ai_repos(uuid)','execute'),'member RPCs are member-only');
select is(private.ai_payload_retention(),interval '14 days','payload retention is defined once: 14 days');

-- 설치 연결: GitHub 응답에서 거른 레포만 저장하고, 설치 하나에 계정 하나.
select is((link_github_installation(current_setting('test.a')::uuid,101,'{"login":"team","type":"Organization"}',
 '[{"id":9001,"full_name":"team/app","default_branch":"main"},{"id":9002,"full_name":"team/web","default_branch":"main"}]'))->>'repos','2','link stores the filtered repos');
select throws_ok($$select link_github_installation(current_setting('test.b')::uuid,101,'{"login":"team","type":"Organization"}',
 '[{"id":9001,"full_name":"team/app"}]')$$,'42501',null,'an installation linked by another account is refused');
select is((select owner_id::text from private.github_installations where installation_id=101),current_setting('test.a'),'owner unchanged after refused link');
select throws_ok($$select link_github_installation(current_setting('test.a')::uuid,103,'{"login":"x","type":"User"}','[]')$$,
 '22023',null,'empty repo list is refused');
select lives_ok($$select link_github_installation(current_setting('test.b')::uuid,202,'{"login":"bee","type":"User"}',
 '[{"id":9100,"full_name":"bee/secret","default_branch":"main"}]')$$,'other member links their own installation');

-- 회원 A: 자기 설치의 레포만 보고 고른다. 이름 인자는 없고 repo_id만.
select set_config('request.jwt.claims',current_setting('test.session_a'),true);
set local role authenticated;
select is(jsonb_array_length((list_ai_repos(current_setting('test.a')::uuid))->'repos'),2,'list shows own installation repos only');
select throws_ok($$select list_ai_repos(current_setting('test.b')::uuid)$$,'42501',null,'list of other app denied');
select throws_ok($$select choose_ai_repo(current_setting('test.a')::uuid,9100)$$,'P0001','repo unavailable','repo id from another installation refused');
select throws_ok($$select choose_ai_repo(current_setting('test.b')::uuid,9001)$$,'42501',null,'choosing for another app denied');
select lives_ok($$select choose_ai_repo(current_setting('test.a')::uuid,9001)$$,'own repo chosen');
select is((list_ai_repos(current_setting('test.a')::uuid))#>>'{chosen,full_name}','team/app','chosen repo copied from the installation row');
reset role;

-- 대기열: silent는 넣지 않고, 나머지는 레포를 복사해 queued + trial_hold·enqueue.
select set_config('test.silent',pg_temp.open_incident(current_setting('test.a'),'silent')::text,true);
select ok((pg_temp.job_of(current_setting('test.silent')::uuid)).id is null,'silent incidents are not queued');
select set_config('test.i1',pg_temp.open_incident(current_setting('test.a'))::text,true);
select is((pg_temp.job_of(current_setting('test.i1')::uuid)).status,'queued','incident queues a job');
select is((pg_temp.job_of(current_setting('test.i1')::uuid)).repo_id,9001::bigint,'job copies repo id');
select is(pg_temp.usage(current_setting('test.a'),'trial_hold'),1::bigint,'trial hold written');
select is(pg_temp.usage(current_setting('test.a'),'enqueue'),1::bigint,'enqueue written');
select ok((pg_temp.job_of(pg_temp.open_incident(current_setting('test.b')))).id is null,'app without a chosen repo is not queued');

-- ① 수집: claim → 문맥 → 저장. 해시가 다르면 거절.
select set_config('test.j1',(claim_ai_job('collect'))->>'id',true);
select is(current_setting('test.j1'),(pg_temp.job_of(current_setting('test.i1')::uuid)).id::text,'collect claims the queued job');
select is((pg_temp.job_of(current_setting('test.i1')::uuid)).status,'collecting','job is collecting');
select is((ai_job_context(current_setting('test.j1')::uuid))#>>'{incident,kind}','failure','context returns the incident');
select ok(claim_ai_job('collect') is null,'nothing else to collect');
select throws_ok($$select save_ai_collection(current_setting('test.j1')::uuid,'[]','body',repeat('0',64),0,false)$$,
 '22023',null,'digest must match the stored body');
select ok(save_ai_collection(current_setting('test.j1')::uuid,'[{"path":"src/memo.py"}]','body-1',pg_temp.digest('body-1'),2,true),'collection saved');
select is((select expires_at-created_at from private.ai_payloads where job_id=current_setting('test.j1')::uuid),interval '14 days','payload kept 14 days');

-- ② 호출 전 실패(토큰 401): 사본 삭제, 돌려주기 한 번, 두 번째 실패는 무시.
select is((claim_ai_job('call'))->>'body','body-1','call stage returns the stored bytes');
select is(pg_temp.usage(current_setting('test.a'),'call'),0::bigint,'claim alone does not count a call');
select ok(fail_ai_job(current_setting('test.j1')::uuid,'github_auth',401),'token failure recorded');
select is((pg_temp.job_of(current_setting('test.i1')::uuid)).status,'failed','job failed');
select ok(not exists(select from private.ai_payloads where job_id=current_setting('test.j1')::uuid),'payload deleted before any AI call');
select ok(exists(select from private.github_installations where installation_id=101),'401 keeps the installation');
select ok(not fail_ai_job(current_setting('test.j1')::uuid,'github_auth',401),'second failure is ignored');
select is(pg_temp.usage(current_setting('test.a'),'trial_refund'),1::bigint,'refund written exactly once');

-- 호출 뒤 실패(bad_response): call 기록, 사본은 보낸 내용 보기를 위해 남긴다.
select set_config('test.i2',pg_temp.open_incident(current_setting('test.a'))::text,true);
select set_config('test.j2',(claim_ai_job('collect'))->>'id',true);
select ok(save_ai_collection(current_setting('test.j2')::uuid,'[]','body-2',pg_temp.digest('body-2'),0,false),'second collection saved');
select ok((claim_ai_job('call'))->>'id'=current_setting('test.j2'),'second job calling');
select ok(start_ai_call(current_setting('test.j2')::uuid,'a1'),'call recorded right before Gemini');
select is(pg_temp.usage(current_setting('test.a'),'call'),1::bigint,'one call counted');
select ok(fail_ai_job(current_setting('test.j2')::uuid,'bad_response'),'bad response recorded');
select ok(exists(select from private.ai_payloads where job_id=current_setting('test.j2')::uuid),'payload kept after the AI call');
select is(pg_temp.usage(current_setting('test.a'),'trial_refund'),2::bigint,'failed job refunded');

-- 성공: 보고서 + 알림 한 줄(메일 없음). done 뒤 실패·돌려주기 없음.
insert into alert_channels(app_id,owner_id,email_enabled) values (current_setting('test.a')::uuid,current_setting('test.a')::uuid,true)
 on conflict(app_id) do update set email_enabled=true,push_enabled=true;
insert into push_subscriptions(user_id,endpoint,p256dh,auth,user_agent)
 values (current_setting('test.a')::uuid,'https://web.push.apple.com/a111','B'||repeat('A',86),repeat('A',22),'PC');
select set_config('test.i3',pg_temp.open_incident(current_setting('test.a'))::text,true);
select set_config('test.j3',(claim_ai_job('collect'))->>'id',true);
select ok(save_ai_collection(current_setting('test.j3')::uuid,'[]','body-3',pg_temp.digest('body-3'),0,false),'third collection saved');
select ok((claim_ai_job('call'))->>'id'=current_setting('test.j3'),'third job calling');
select ok(not finish_ai_job(current_setting('test.j3')::uuid,'{"summary":"s","cause":"c","confidence":"low","category":"unknown"}','{}'),
 'finish refused before the call is recorded');
select ok(start_ai_call(current_setting('test.j3')::uuid,'a1'),'third call recorded');
select ok(finish_ai_job(current_setting('test.j3')::uuid,
 '{"summary":"메모 저장 실패","cause":"인덱스 오류","evidence":[],"confidence":"low","category":"unknown"}','{"model":"m","input_tokens":10}'),'report saved');
select is((pg_temp.job_of(current_setting('test.i3')::uuid)).status,'done','job done');
select is((select category from private.ai_reports where job_id=current_setting('test.j3')::uuid),'change','unknown category stored as change');
select is((select category_unsure from private.ai_reports where job_id=current_setting('test.j3')::uuid),true,
 'T135: and marked unsure so the screen does not read it as a firm "not a code fault"');
select ok(exists(select from notifications where incident_id=current_setting('test.i3')::uuid and event='ai_report')
 and not exists(select from notifications where incident_id=current_setting('test.i3')::uuid and event='ai_report' and channel='email'),
 'report notification queued without email');
select throws_ok($$insert into notifications(incident_id,channel,event) values (current_setting('test.i3')::uuid,'email','ai_report')$$,
 '23514',null,'ai_report never goes to email');
select ok(not fail_ai_job(current_setting('test.j3')::uuid,'bad_response'),'done job cannot fail');
select is(pg_temp.usage(current_setting('test.a'),'trial_refund'),2::bigint,'done job is not refunded');

-- 회원 화면 읽기: 자기 문제의 보고서·보낸 내용·활동·남은 체험.
select set_config('request.jwt.claims',current_setting('test.session_a'),true);
set local role authenticated;
select is((ai_report(current_setting('test.i3')::uuid))#>>'{report,summary}','메모 저장 실패','member reads own report');
select is((ai_sent_payload(current_setting('test.i2')::uuid))->>'body','body-2','member reads the bytes sent');
select ok(jsonb_array_length(ai_activity(current_setting('test.a')::uuid,null))>0,'activity listed');
select is((ai_usage())->>'trial_used','1','only the done job uses a trial');
reset role;
select set_config('request.jwt.claims',current_setting('test.session_b'),true);
set local role authenticated;
select throws_ok($$select ai_report(current_setting('test.i3')::uuid)$$,'42501',null,'other member report denied');
select throws_ok($$select ai_sent_payload(current_setting('test.i2')::uuid)$$,'42501',null,'other member payload denied');
reset role;

-- 전체 한도는 start_ai_call이 센다: 넘으면 skipped(daily_cap)이고 사본을 지운다.
select set_config('test.i4',pg_temp.open_incident(current_setting('test.a'))::text,true);
select set_config('test.j4',(claim_ai_job('collect'))->>'id',true);
select ok(save_ai_collection(current_setting('test.j4')::uuid,'[]','body-4',pg_temp.digest('body-4'),0,false),'fourth collection saved');
select ok((claim_ai_job('call'))->>'id'=current_setting('test.j4'),'fourth job calling');
update private.ai_settings set daily_call_cap=2;
select ok(not start_ai_call(current_setting('test.j4')::uuid,'a1'),'global cap stops the call');
select is((pg_temp.job_of(current_setting('test.i4')::uuid)).reason,'daily_cap','job skipped for the daily cap');
select ok(not exists(select from private.ai_payloads where job_id=current_setting('test.j4')::uuid),'capped payload deleted');
select is((pg_temp.job_of(pg_temp.open_incident(current_setting('test.a')))).reason,'daily_cap','enqueue sees the global cap');
update private.ai_settings set daily_call_cap=50;

-- 체험 한도: done 1 + 진행 중을 센다. 계정별 추가 허용.
update private.ai_settings set trial_limit=2;
select set_config('test.i5',pg_temp.open_incident(current_setting('test.a'))::text,true);
select is((pg_temp.job_of(current_setting('test.i5')::uuid)).status,'queued','second trial queued');
select is((pg_temp.job_of(pg_temp.open_incident(current_setting('test.a')))).reason,'trial_limit','in-progress job counts toward the trial');
insert into private.ai_grants(owner_id,extra_trials) values (current_setting('test.a')::uuid,1);
select set_config('test.i6',pg_temp.open_incident(current_setting('test.a'))::text,true);
select is((pg_temp.job_of(current_setting('test.i6')::uuid)).status,'queued','grant adds a trial');
update private.ai_settings set trial_limit=3;

-- 끄기: claim이 skipped(disabled)로 바꾸고 돌려준다.
select set_config('request.jwt.claims',current_setting('test.session_a'),true);
set local role authenticated;
select lives_ok($$select set_ai_enabled(current_setting('test.a')::uuid,false)$$,'AI paused');
reset role;
select ok(claim_ai_job('collect') is null,'paused app has nothing to collect');
select is((pg_temp.job_of(current_setting('test.i5')::uuid)).reason,'disabled','paused job skipped');
select ok(exists(select from private.ai_usage where job_id=(pg_temp.job_of(current_setting('test.i5')::uuid)).id and kind='trial_refund'),'skipped job refunded');
select set_config('request.jwt.claims',current_setting('test.session_a'),true);
set local role authenticated;
select lives_ok($$select set_ai_enabled(current_setting('test.a')::uuid,true)$$,'AI resumed');
reset role;

-- 시도 횟수: 잠금이 지난 collecting을 두 번 넘게 잡지 않는다.
select set_config('test.i7',pg_temp.open_incident(current_setting('test.a'))::text,true);
select ok((claim_ai_job('collect'))->>'id' is not null,'first attempt');
update private.ai_jobs set locked_until=now()-interval '1 second' where incident_id=current_setting('test.i7')::uuid;
select ok((claim_ai_job('collect'))->>'id' is not null,'second attempt after lock expiry');
update private.ai_jobs set locked_until=now()-interval '1 second' where incident_id=current_setting('test.i7')::uuid;
select ok(claim_ai_job('collect') is null,'third attempt refused');
select is((pg_temp.job_of(current_setting('test.i7')::uuid)).reason,'attempts','job failed after two attempts');

-- 웹훅 순서: updated_at이 더 새로울 때만 중지 상태를 바꾼다.
select is(github_installation_event('installation','suspend','{"id":101,"updated_at":"2026-12-08T01:00:00Z","suspended_at":"2026-12-08T01:00:00Z"}',null),'updated','suspend applied');
select is(github_installation_event('installation','unsuspend','{"id":101,"updated_at":"2026-12-08T00:59:00Z","suspended_at":null}',null),'stale','older unsuspend ignored');
select ok((select suspended_at is not null from private.github_installations where installation_id=101),'still suspended');
select is((pg_temp.job_of(pg_temp.open_incident(current_setting('test.a')))).reason,'suspended','suspended installation does not queue');
select is(github_installation_event('installation','unsuspend','{"id":101,"updated_at":"2026-12-08T02:00:00Z","suspended_at":null}',null),'updated','newer unsuspend applied');
select is(github_installation_event('installation','created','{"id":101}',null),'ignored','other actions ignored');

-- 레포 선택 해제: 그 레포의 연결·조사·사본·보고서가 cascade로 지워지고 사용량은 남는다.
-- 진행 중 job은 cascade 전에 체험을 한 번 돌려받는다.
select set_config('test.jr',(pg_temp.job_of(pg_temp.open_incident(current_setting('test.a')))).id::text,true);
select is((select status from private.ai_jobs where id=current_setting('test.jr')::uuid),'queued','job queued before the repo is removed');
select is(github_installation_event('installation_repositories','added','{"id":101}','[{"id":9003,"full_name":"team/new"}]'),'added','repo added');
select is(github_installation_event('installation_repositories','added','{"id":999}','[{"id":9004,"full_name":"x/y"}]'),'added','unknown installation adds nothing');
select ok(not exists(select from private.github_installation_repos where installation_id=999),'no row for an unlinked installation');
select is(github_installation_event('installation_repositories','removed','{"id":101}','[{"id":9001}]'),'removed','repo removed');
select ok(not exists(select from private.app_repos where app_id=current_setting('test.a')::uuid),'link removed with the repo');
select ok(not exists(select from private.ai_jobs where repo_id=9001),'jobs removed with the repo');
select is((select count(*) from private.ai_usage where job_id=current_setting('test.jr')::uuid and kind='trial_refund'),1::bigint,
 'in-progress job removed by the webhook is refunded once');
select is(github_installation_event('installation_repositories','removed','{"id":101}','[{"id":9001}]'),'removed','repeated removal is harmless');
select is((select count(*) from private.ai_usage where job_id=current_setting('test.jr')::uuid and kind='trial_refund'),1::bigint,
 'repeated removal does not refund again');
select ok(not exists(select from private.ai_reports where job_id=current_setting('test.j3')::uuid),'reports removed with the repo');
select ok(exists(select from private.ai_activity where app_id=current_setting('test.a')::uuid and action='repo_unlinked'),'unlink noted');
select is(pg_temp.usage(current_setting('test.a'),'trial_hold')>0,true,'usage survives the cascade');
select ok(exists(select from incidents where id=current_setting('test.i3')::uuid),'incident itself kept');

-- 404 삭제는 앱 확인(GET /app)을 마친 404에서만.
select set_config('request.jwt.claims',current_setting('test.session_a'),true);
set local role authenticated;
select lives_ok($$select choose_ai_repo(current_setting('test.a')::uuid,9002)$$,'another repo chosen');
reset role;
select set_config('test.i8',pg_temp.open_incident(current_setting('test.a'))::text,true);
select set_config('test.j8',(claim_ai_job('collect'))->>'id',true);
select throws_ok($$select fail_ai_job(current_setting('test.j8')::uuid,'uninstalled',401)$$,'22023',null,'uninstalled needs a 404');
select throws_ok($$select fail_ai_job(current_setting('test.j8')::uuid,'uninstalled',404)$$,'22023',null,'uninstalled needs the app check');
select ok(fail_ai_job(current_setting('test.j8')::uuid,'uninstalled',404,true),'verified 404 accepted');
select ok(not exists(select from private.github_installations where installation_id=101),'verified 404 removes the installation');
select ok(not exists(select from private.ai_jobs where id=current_setting('test.j8')::uuid),'job removed by cascade');
select ok(exists(select from private.ai_usage where job_id=current_setting('test.j8')::uuid and kind='trial_refund'),
 'verified 404 refunds the in-progress job');
select ok(exists(select from private.github_installations where installation_id=202),'other installations untouched');

-- 다시 연결 때 GitHub 목록에서 빠진 레포: 행·연결·조사가 지워지고 진행 중 job은 돌려받는다.
select link_github_installation(current_setting('test.a')::uuid,106,'{"login":"team","type":"Organization"}',
 '[{"id":9006,"full_name":"team/one"},{"id":9007,"full_name":"team/two"}]');
select set_config('request.jwt.claims',current_setting('test.session_a'),true);
set local role authenticated;
select lives_ok($$select choose_ai_repo(current_setting('test.a')::uuid,9006)$$,'repo 9006 chosen');
reset role;
select set_config('test.j9',(pg_temp.job_of(pg_temp.open_incident(current_setting('test.a')))).id::text,true);
select is((select status from private.ai_jobs where id=current_setting('test.j9')::uuid),'queued','job queued on 9006');
select set_config('test.unlinked',(select count(*) from private.ai_activity
 where app_id=current_setting('test.a')::uuid and action='repo_unlinked')::text,true);
select is((link_github_installation(current_setting('test.a')::uuid,106,'{"login":"team","type":"Organization"}',
 '[{"id":9007,"full_name":"team/two"}]'))->>'repos','1','relink keeps only the repos GitHub still lists');
select ok(not exists(select from private.github_installation_repos where installation_id=106 and repo_id=9006),'missing repo row removed');
select ok(not exists(select from private.app_repos where app_id=current_setting('test.a')::uuid),'link to the missing repo removed');
select ok(not exists(select from private.ai_jobs where id=current_setting('test.j9')::uuid),'job on the missing repo removed');
select is((select count(*) from private.ai_usage where job_id=current_setting('test.j9')::uuid and kind='trial_refund'),1::bigint,
 'relink refunds the removed in-progress job');
select is((select count(*) from private.ai_activity where app_id=current_setting('test.a')::uuid and action='repo_unlinked'),
 current_setting('test.unlinked')::bigint+1,'relink notes the unlink once');

-- 설치 삭제 웹훅: 설치·레포·연결·조사가 지워지고 진행 중 job은 돌려받는다. 두 번째는 unknown.
select set_config('request.jwt.claims',current_setting('test.session_a'),true);
set local role authenticated;
select lives_ok($$select choose_ai_repo(current_setting('test.a')::uuid,9007)$$,'repo 9007 chosen');
reset role;
select set_config('test.j10',(pg_temp.job_of(pg_temp.open_incident(current_setting('test.a')))).id::text,true);
select is((select status from private.ai_jobs where id=current_setting('test.j10')::uuid),'queued','job queued on 9007');
select is(github_installation_event('installation','deleted','{"id":106}',null),'deleted','installation deleted');
select ok(not exists(select from private.github_installations where installation_id=106)
 and not exists(select from private.github_installation_repos where installation_id=106),'installation and repo rows removed');
select ok(not exists(select from private.app_repos where app_id=current_setting('test.a')::uuid),'link removed with the installation');
select ok(not exists(select from private.ai_jobs where id=current_setting('test.j10')::uuid),'job removed with the installation');
select is((select count(*) from private.ai_usage where job_id=current_setting('test.j10')::uuid and kind='trial_refund'),1::bigint,
 'deleted installation refunds the in-progress job');
select is(github_installation_event('installation','deleted','{"id":106}',null),'unknown','second delete is unknown');
select ok(exists(select from private.github_installations where installation_id=202),'deleting one installation leaves others');

-- 매일 정리: 만료 사본, 2일 지난 enqueue·call. trial 기록은 남긴다.
insert into private.ai_usage(owner_id,kind,at) values (current_setting('test.b')::uuid,'enqueue',now()-interval '3 days'),
 (current_setting('test.b')::uuid,'trial_hold',now()-interval '3 days');
select private.cleanup_daily();
select is(pg_temp.usage(current_setting('test.b'),'enqueue'),0::bigint,'old enqueue rows removed');
select is(pg_temp.usage(current_setting('test.b'),'trial_hold'),1::bigint,'trial rows kept');

-- 연결 끊기·기록 지우기
select link_github_installation(current_setting('test.a')::uuid,105,'{"login":"team","type":"Organization"}','[{"id":9005,"full_name":"team/api"}]');
select set_config('request.jwt.claims',current_setting('test.session_a'),true);
set local role authenticated;
select lives_ok($$select choose_ai_repo(current_setting('test.a')::uuid,9005)$$,'repo re-chosen');
select throws_ok($$select unlink_ai_repo(current_setting('test.b')::uuid,true)$$,'42501',null,'unlink other app denied');
reset role;

-- 연결 끊기(기록은 남김, 사용자 결정 2026-12-08): 보낸 사본과 보고서는 지우고, 조사 상태·활동 기록·문제·알림은 남긴다.
select set_config('test.i11',pg_temp.open_incident(current_setting('test.a'))::text,true);
select set_config('test.j11',(claim_ai_job('collect'))->>'id',true);
select ok(save_ai_collection(current_setting('test.j11')::uuid,'[]','body-11',pg_temp.digest('body-11'),0,false),'eleventh collection saved');
select ok((claim_ai_job('call'))->>'id'=current_setting('test.j11'),'eleventh job calling');
select ok(start_ai_call(current_setting('test.j11')::uuid,'a1'),'eleventh call recorded');
select ok(finish_ai_job(current_setting('test.j11')::uuid,'{"summary":"s","cause":"c","confidence":"low","category":"fix"}','{}'),'eleventh report saved');
select ok(exists(select from private.ai_payloads where job_id=current_setting('test.j11')::uuid)
 and exists(select from private.ai_reports where job_id=current_setting('test.j11')::uuid),'payload and report exist before unlink');
select set_config('request.jwt.claims',current_setting('test.session_a'),true);
set local role authenticated;
select lives_ok($$select unlink_ai_repo(current_setting('test.a')::uuid,false)$$,'unlink keeping records');
select is((ai_report(current_setting('test.i11')::uuid))->'report','null'::jsonb,'report no longer readable after unlink');
select ok(ai_sent_payload(current_setting('test.i11')::uuid) is null,'sent payload no longer readable after unlink');
select is((ai_report(current_setting('test.i11')::uuid))->>'status','done','job status kept');
select ok(exists(select from jsonb_array_elements(ai_activity(current_setting('test.a')::uuid,null)) x where x->>'action'='repo_unlinked'),
 'activity kept with the unlink noted');
reset role;
select ok(not exists(select from private.ai_payloads where job_id=current_setting('test.j11')::uuid),'payload deleted on unlink');
select ok(not exists(select from private.ai_reports where job_id=current_setting('test.j11')::uuid),'report deleted on unlink');
select ok(exists(select from private.ai_activity where job_id=current_setting('test.j11')::uuid and action='payload_deleted'
 and detail->>'reason'='unlinked'),'payload deletion noted');
select ok(exists(select from incidents where id=current_setting('test.i11')::uuid)
 and exists(select from notifications where incident_id=current_setting('test.i11')::uuid and event='ai_report'),'incident and notifications kept');
select ok(exists(select from private.github_installation_repos where installation_id=105),'installation rows stay until removed on GitHub');

-- 연결 끊기 + 기록 지우기: 조사 이력과 활동 기록까지 지운다.
select set_config('request.jwt.claims',current_setting('test.session_a'),true);
set local role authenticated;
select lives_ok($$select choose_ai_repo(current_setting('test.a')::uuid,9005)$$,'repo chosen again');
select lives_ok($$select unlink_ai_repo(current_setting('test.a')::uuid,true)$$,'unlink with records');
select ok(ai_report(current_setting('test.i11')::uuid) is null,'job history erased');
select is(jsonb_array_length(ai_activity(current_setting('test.a')::uuid,null)),0,'records cleared');
select is((list_ai_repos(current_setting('test.a')::uuid))->'chosen','null'::jsonb,'no repo chosen');
reset role;
select * from finish();
rollback;
