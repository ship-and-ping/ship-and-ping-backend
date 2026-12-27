begin;
-- T92: 회원이 부를 수 있는 SECURITY DEFINER 함수마다 다른 회원 세션으로 남의 앱·기기·사건을 건드리면 거부되는지 본다.
-- 판정 표는 docs/security/2026-12-01-rpc-audit.md.
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();

-- 피해자(…92)와 공격자(…91). 둘 다 로그인 세션이 있다.
insert into auth.users(id) values ('00000000-0000-0000-0000-000000000091'),('00000000-0000-0000-0000-000000000092');
insert into auth.sessions(id,user_id) select gen_random_uuid(),id from auth.users
 where id in ('00000000-0000-0000-0000-000000000091','00000000-0000-0000-0000-000000000092');
select set_config('test.attacker',jsonb_build_object('sub',user_id,'session_id',id,'role','authenticated')::text,true)
 from auth.sessions where user_id='00000000-0000-0000-0000-000000000091';
select set_config('test.victim',jsonb_build_object('sub',user_id,'session_id',id,'role','authenticated')::text,true)
 from auth.sessions where user_id='00000000-0000-0000-0000-000000000092';
insert into apps(owner_id,name) values ('00000000-0000-0000-0000-000000000091','mine'),('00000000-0000-0000-0000-000000000092','theirs');
select set_config('test.mine',id::text,true) from apps where name='mine';
select set_config('test.theirs',id::text,true) from apps where name='theirs';
insert into features(app_id,kind,method,route,name) values (current_setting('test.theirs')::uuid,'auto','GET','/a','A');
select set_config('test.feature',id::text,true) from features where app_id=current_setting('test.theirs')::uuid;
insert into app_versions(app_id,version) values (current_setting('test.theirs')::uuid,'v1');
insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,duration_sum_ms,hist)
 values (current_setting('test.theirs')::uuid,current_setting('test.feature')::uuid,'v1',date_bin('5 minutes',now(),'epoch'),
  1,0,0,100,array[1]||array_fill(0,array[15]));
create temp table their_bucket as select s as stored from stats_5m s where app_id=current_setting('test.theirs')::uuid;
grant select on their_bucket to authenticated;
insert into incidents(app_id,feature_id,kind,status,opened_at,opened_version)
 values (current_setting('test.theirs')::uuid,current_setting('test.feature')::uuid,'slow','open',now(),'v1');
select set_config('test.incident',id::text,true) from incidents where app_id=current_setting('test.theirs')::uuid;
-- 앱을 만들면 알림 설정 행이 함께 생긴다(없으면 만든다).
insert into alert_channels(app_id,owner_id,email_enabled) values (current_setting('test.theirs')::uuid,'00000000-0000-0000-0000-000000000092',true)
 on conflict(app_id) do update set email_enabled=true;
insert into app_keys(app_id,kind,prefix,key_hash) values (current_setting('test.theirs')::uuid,'pub','sp_pub_a',repeat('9',64));
select set_config('test.app_key',id::text,true) from app_keys where app_id=current_setting('test.theirs')::uuid;
insert into private.ai_keys(app_id,key_hash) values (current_setting('test.theirs')::uuid,repeat('8',64));
select set_config('test.ai_key',id::text,true) from private.ai_keys where app_id=current_setting('test.theirs')::uuid;
insert into private.slack_states values (current_setting('test.theirs')::uuid,'00000000-0000-0000-0000-0000000000a1',now()+interval '10 minutes');
-- 피해자가 GitHub 설치를 연결하고 레포를 골라 둔다.
select link_github_installation('00000000-0000-0000-0000-000000000092',9200,'{"login":"victim","type":"User"}',
 '[{"id":9201,"full_name":"victim/app","default_branch":"main"}]');
insert into private.app_repos(app_id,installation_id,repo_id,full_name) values (current_setting('test.theirs')::uuid,9200,9201,'victim/app');

-- 피해자가 자기 화면에서 깊게 보기 기능과 푸시 기기를 만든다.
select set_config('request.jwt.claims',current_setting('test.victim'),true);
set local role authenticated;
select set_config('test.deep',(save_deep_feature(current_setting('test.theirs')::uuid,null,'결제','start','done')).id::text,true);
select set_config('test.device',register_push(current_setting('test.theirs')::uuid,'https://web.push.apple.com/victim',
 'B'||repeat('A',86),repeat('A',22),'iPhone')::text,true);
reset role;
select set_config('test.proof',encode(extensions.digest(endpoint||chr(10)||p256dh||chr(10)||auth,'sha256'),'hex'),true)
 from push_subscriptions where endpoint='https://web.push.apple.com/victim';

-- 공격자 세션. 자기 앱 하나는 정상으로 갖고 있다.
select set_config('request.jwt.claims',current_setting('test.attacker'),true);
set local role authenticated;

-- 앱 단위 함수: 남의 app id는 모두 42501
select throws_ok($$select confirm_feature_names(current_setting('test.theirs')::uuid,'[]')$$,'42501',null,'confirm_feature_names: other app denied');
select throws_ok($$select delete_deep_feature(current_setting('test.theirs')::uuid,current_setting('test.deep')::uuid)$$,'42501',null,'delete_deep_feature: other app denied');
select throws_ok($$select delete_deep_feature(current_setting('test.mine')::uuid,current_setting('test.deep')::uuid)$$,'42501',null,'delete_deep_feature: other feature under own app denied');
select throws_ok($$select * from demo_insights(current_setting('test.theirs')::uuid)$$,'42501',null,'demo_insights: other app denied');
select throws_ok($$select disconnect_slack(current_setting('test.theirs')::uuid)$$,'42501',null,'disconnect_slack: other app denied');
select throws_ok($$select issue_ai_key(current_setting('test.theirs')::uuid)$$,'42501',null,'issue_ai_key: other app denied');
select throws_ok($$select issue_key(current_setting('test.theirs')::uuid,'pub')$$,'42501',null,'issue_key: other app denied');
select is_empty($$select * from list_ai_keys(current_setting('test.theirs')::uuid)$$,'list_ai_keys: other app keys hidden');
select throws_ok($$select notification_settings(current_setting('test.theirs')::uuid)$$,'42501',null,'notification_settings: other app denied');
select throws_ok($$select queue_test_notification(current_setting('test.theirs')::uuid)$$,'42501',null,'queue_test_notification: other app denied');
select throws_ok($$select queue_test_push(current_setting('test.theirs')::uuid,current_setting('test.device')::uuid)$$,'42501',null,'queue_test_push: other app denied');
select throws_ok($$select register_external_probe(current_setting('test.theirs')::uuid,current_setting('test.deep')::uuid,'https://example.com/')$$,
 'P0001','unknown app','register_external_probe: other app denied');
select throws_ok($$select register_external_probe(current_setting('test.mine')::uuid,current_setting('test.deep')::uuid,'https://example.com/')$$,
 'P0001','unknown deep feature','register_external_probe: other feature under own app denied');
select throws_ok($$select register_push(current_setting('test.theirs')::uuid,'https://web.push.apple.com/attacker','B'||repeat('A',86),repeat('B',22),'PC')$$,
 '42501',null,'register_push: other app denied');
select throws_ok($$select revoke_ai_key(current_setting('test.theirs')::uuid,current_setting('test.ai_key')::uuid)$$,'42501',null,'revoke_ai_key: other app denied');
select throws_ok($$select revoke_ai_key(current_setting('test.mine')::uuid,current_setting('test.ai_key')::uuid)$$,'42501',null,'revoke_ai_key: other key under own app denied');
select throws_ok($$select revoke_app_key(current_setting('test.theirs')::uuid,current_setting('test.app_key')::uuid)$$,'42501',null,'revoke_app_key: other app denied');
select throws_ok($$select revoke_app_key(current_setting('test.mine')::uuid,current_setting('test.app_key')::uuid)$$,'42501',null,'revoke_app_key: other key under own app denied');
select throws_ok($$select save_deep_feature(current_setting('test.theirs')::uuid,null,'가짜','start','done')$$,'42501',null,'save_deep_feature: other app denied');
select throws_ok($$select save_deep_feature(current_setting('test.mine')::uuid,current_setting('test.deep')::uuid,'가짜','start','done')$$,'42501',null,'save_deep_feature: other feature under own app denied');
select throws_ok($$select set_notification_email(current_setting('test.theirs')::uuid,false)$$,'42501',null,'set_notification_email: other app denied');
select throws_ok($$select set_push_enabled(current_setting('test.theirs')::uuid,false)$$,'42501',null,'set_push_enabled: other app denied');
select throws_ok($$select start_slack_state(current_setting('test.theirs')::uuid)$$,'42501',null,'start_slack_state: other app denied');
select is(consume_slack_state('00000000-0000-0000-0000-0000000000a1'),null::uuid,'consume_slack_state: other app ticket unusable');
-- T111 AI 비서: 남의 앱 연결·끄기·끊기·활동, 남의 GitHub 설치 레포 고르기
select throws_ok($$select list_ai_repos(current_setting('test.theirs')::uuid)$$,'42501',null,'list_ai_repos: other app denied');
select throws_ok($$select choose_ai_repo(current_setting('test.theirs')::uuid,9201)$$,'42501',null,'choose_ai_repo: other app denied');
select throws_ok($$select choose_ai_repo(current_setting('test.mine')::uuid,9201)$$,'P0001','repo unavailable','choose_ai_repo: victim installation repo refused');
select throws_ok($$select set_ai_enabled(current_setting('test.theirs')::uuid,false)$$,'42501',null,'set_ai_enabled: other app denied');
select throws_ok($$select unlink_ai_repo(current_setting('test.theirs')::uuid,true)$$,'42501',null,'unlink_ai_repo: other app denied');
select throws_ok($$select ai_activity(current_setting('test.theirs')::uuid,null)$$,'42501',null,'ai_activity: other app denied');
-- T199 대화: 남의 앱·문제는 404와 같은 빈 결과(null)
select is(chat_thread(current_setting('test.theirs')::uuid,null),null::jsonb,'chat_thread: other app reads nothing');
select is(chat_thread(current_setting('test.mine')::uuid,current_setting('test.incident')::uuid),null::jsonb,
 'chat_thread: other incident under own app reads nothing');
select is((select success_durations(stored) from their_bucket),'{}'::jsonb,'success_durations: other app row reads nothing');

-- 사건 단위 함수: 남의 incident id는 42501
select throws_ok($$select dismiss_incident(current_setting('test.incident')::uuid)$$,'42501',null,'dismiss_incident: other incident denied');
select throws_ok($$select incident_prompt_context(current_setting('test.incident')::uuid)$$,'42501',null,'incident_prompt_context: other incident denied');
select throws_ok($$select incident_verification(current_setting('test.incident')::uuid)$$,'42501',null,'incident_verification: other incident denied');
select throws_ok($$select ai_report(current_setting('test.incident')::uuid)$$,'42501',null,'ai_report: other incident denied');
select throws_ok($$select ai_sent_payload(current_setting('test.incident')::uuid)$$,'42501',null,'ai_sent_payload: other incident denied');

-- 기기 단위 함수
select is_empty('select id from list_push_devices()','list_push_devices: other member devices hidden');
select set_notification_email(current_setting('test.mine')::uuid,true);
select is(queue_test_push(current_setting('test.mine')::uuid,current_setting('test.device')::uuid),false,
 'queue_test_push: own app cannot target the victim device');
select is(cleanup_push_target('00000000-0000-0000-0000-000000000092','https://web.push.apple.com/victim',repeat('0',64),true),'other',
 'cleanup_push_target: victim id and endpoint without browser proof cannot remove');
select is(cleanup_push_target('00000000-0000-0000-0000-000000000092',null,repeat('0',64),true),'missing',
 'cleanup_push_target: guessed proof finds nothing');
select is(cleanup_push_target('00000000-0000-0000-0000-000000000091','https://web.push.apple.com/victim',current_setting('test.proof'),true),'other',
 'cleanup_push_target: claiming the device as own member id is refused');
select throws_ok($$select revoke_push_by_proof(current_setting('test.proof'))$$,'42501',null,'revoke_push_by_proof: revoked from members');
select throws_ok($$select unregister_browser_push('https://web.push.apple.com/victim','B'||repeat('A',86),repeat('A',22))$$,'42501',null,
 'unregister_browser_push: revoked from members');
reset role;

-- 공격 뒤에도 피해자 자료는 그대로다.
select ok((select email_enabled from alert_channels where app_id=current_setting('test.theirs')::uuid),'victim email setting unchanged');
select ok((select push_enabled from alert_channels where app_id=current_setting('test.theirs')::uuid),'victim push setting unchanged');
select ok(exists(select from push_subscriptions where id=current_setting('test.device')::uuid),'victim device kept');
select is((select status from incidents where id=current_setting('test.incident')::uuid),'open','victim incident still open');
select ok((select revoked_at is null from app_keys where id=current_setting('test.app_key')::uuid),'victim app key live');
select ok((select revoked_at is null from private.ai_keys where id=current_setting('test.ai_key')::uuid),'victim AI key live');
select is((select count(*) from private.ai_keys where app_id=current_setting('test.theirs')::uuid),1::bigint,'no AI key issued for victim app');
select is((select count(*) from app_keys where app_id=current_setting('test.theirs')::uuid),1::bigint,'no app key issued for victim app');
select is((select name from features where id=current_setting('test.deep')::uuid),'결제','victim deep feature unchanged');
select is((select count(*) from external_probes where app_id=current_setting('test.theirs')::uuid),0::bigint,'no probe on victim app');
select is((select count(*) from notifications where test_app=current_setting('test.theirs')::uuid or push_device=current_setting('test.device')::uuid),
 0::bigint,'no test notification queued for the victim');
select ok(exists(select from private.slack_states where app_id=current_setting('test.theirs')::uuid),'victim slack ticket unused');
select ok((select enabled from private.app_repos where app_id=current_setting('test.theirs')::uuid),'victim AI repo still linked and enabled');
select ok(not exists(select from private.app_repos where app_id=current_setting('test.mine')::uuid),'attacker app has no victim repo');

-- 권한 목록 회귀 방지: 회원이 부를 수 있는 SECURITY DEFINER 함수는 이 36개뿐이고, 익명은 하나도 없다.
-- T199: 대화 읽기·새로 시작하기·보낸 내용 보기 3개(docs/adr/2026-12-27-ai-chat-stage-b.md 8.2 권한 표).
select set_eq($$select p.proname::text from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.prosecdef and has_function_privilege('authenticated',p.oid,'execute')$$,
 array['ai_activity','ai_report','ai_sent_payload','ai_usage','choose_ai_repo','list_ai_repos','set_ai_enabled','unlink_ai_repo',
  'chat_thread','clear_chat_thread','chat_sent',
  'cleanup_push_target','confirm_feature_names','consume_slack_state','delete_deep_feature','demo_insights',
  'disconnect_slack','dismiss_incident','incident_prompt_context','incident_verification','issue_ai_key','issue_key',
  'list_ai_keys','list_push_devices','notification_settings','queue_test_notification','queue_test_push',
  'register_external_probe','register_push','revoke_ai_key','revoke_app_key','save_deep_feature',
  'set_notification_email','set_push_enabled','start_slack_state','success_durations'],
 'member-callable definer functions match the audit table');
select is_empty($$select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.prosecdef and has_function_privilege('anon',p.oid,'execute')$$,
 'anonymous role cannot run any definer function');
-- T199: 대화 서비스 키 RPC는 Worker만, 내부 함수는 아무도 직접 부르지 못한다(8.2).
select ok(bool_and(has_function_privilege('service_role',f,'execute') and not has_function_privilege('authenticated',f,'execute')
 and not has_function_privilege('anon',f,'execute')),'chat worker RPCs are service-only')
 from unnest(array['start_chat(uuid,uuid,uuid,text,uuid)','chat_read(uuid,jsonb)','start_chat_call(uuid)',
  'finish_chat_answer(uuid,jsonb,jsonb,jsonb)','fail_chat_answer(uuid,text)']) f;
select ok(bool_and(not has_function_privilege('service_role',f,'execute') and not has_function_privilege('authenticated',f,'execute')),
 'chat internals have no execute grant') from unnest(array['private.read_tool(uuid,text,jsonb)',
  'private.feature_rows(uuid,uuid,timestamptz)','private.chat_sweep()','private.chat_settle(uuid,boolean)']) f;
select ok(has_function_privilege('service_role','lookup_key_access(text)','execute')
 and not has_function_privilege('authenticated','lookup_key_access(text)','execute')
 and not has_function_privilege('anon','lookup_key_access(text)','execute'),'only the worker reads key access');
select * from finish();
rollback;
