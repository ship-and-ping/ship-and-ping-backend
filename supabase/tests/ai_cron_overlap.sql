begin;
-- T144: AI 조사 실행기 Cron을 2분에서 1분으로 바꿨다. 한 실행은 수집 25초 + 호출 120초까지 걸려 다음 회차와 겹친다.
-- 겹친 회차는 다른 회차가 잡은 job을 잡지 않는다. claim_ai_job은 이를 두 겹으로 막는다.
--   (가) 행 잠금: 다른 회차가 job을 잡고 아직 커밋하지 않았으면 `for update skip locked`가 그 행을 건너뛴다.
--   (나) 잠금 시각: 커밋한 뒤에는 상태가 collecting·calling이고 locked_until이 3분 뒤라 `locked_until<now()` 조건에 걸린다.
-- (가)는 ⓪에서 dblink로 따로 연결한 두 세션으로 확인한다(T145). ①②는 한 트랜잭션 안의 두 번째 claim이라 자기 행 잠금에
-- 막히지 않으므로 (나)만 확인한다(T145 전에는 ①②가 skip locked까지 확인한다고 적었는데 그렇지 않았다).
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
set search_path=public,extensions;
select no_plan();

-- ⓪ (가) 행 잠금. 겹친 회차가 보는 커밋된 행은 아직 queued(잡을 수 있음)라, 건너뛰게 하는 것은 첫 회차의 행 잠금뿐이다.
-- skip locked가 없다면 두 번째 claim은 기다리다 statement_timeout으로 실패한다. 다른 시험의 데이터와 잠금이 섞이지 않게
-- 이 절을 맨 앞에 두고, 커밋한 준비 데이터는 끝에서 auth.users를 지워(cascade) 치운다. 중간 오류로 끊겨 그 정리가 돌지
-- 않으면 바로 뒤에 도는 ai_cron_overlap_cleanup.sql이 같은 데이터를 지운다(T146). 접속 비밀번호는 TAP 출력에 내지 않는다.
\getenv db_test_password PGPASSWORD
select format('hostaddr=%s port=%s dbname=%L user=%L password=%L',inet_server_addr(),inet_server_port(),current_database(),current_user,:'db_test_password') as db_test_connection \gset
select dblink_connect('first_run',:'db_test_connection');
select dblink_connect('second_run',:'db_test_connection');
select set_config('test.b','00000000-0000-4000-a000-00000000a145',true);
-- 앞선 실행이 중간에 끊겨 남은 준비 데이터가 있으면 먼저 지운다.
select dblink_exec('first_run',format('delete from auth.users where id=%L',current_setting('test.b')));
select dblink_exec('first_run',format('insert into auth.users(id) values (%L)',current_setting('test.b')));
select dblink_exec('first_run',format($q$insert into public.apps(id,owner_id,name) values (%1$L,%1$L,'앱')$q$,current_setting('test.b')));
select dblink_exec('first_run',format($q$insert into public.features(id,app_id,kind,method,route,name)
 values ('00000000-0000-4000-f000-000000001451',%L,'auto','GET','/t145','기능')$q$,current_setting('test.b')));
select * from dblink('first_run',format($q$select public.link_github_installation(%L,1451,'{"login":"team","type":"Organization"}',
 '[{"id":91451,"full_name":"team/app","default_branch":"main"}]')::text$q$,current_setting('test.b'))) as t(r text);
select dblink_exec('first_run',format('set request.jwt.claims to %L',
 jsonb_build_object('sub',current_setting('test.b'),'role','authenticated')::text));
select dblink_exec('first_run','set role authenticated');
select * from dblink('first_run',format('select public.choose_ai_repo(%L,91451)::text',current_setting('test.b'))) as t(r text);
select dblink_exec('first_run','reset role');
select dblink_exec('first_run','reset request.jwt.claims');
select dblink_exec('first_run',format($q$insert into public.incidents(app_id,feature_id,kind,status,opened_at,opened_version)
 values (%L,'00000000-0000-4000-f000-000000001451','failure','open',now(),'v1')$q$,current_setting('test.b')));
select set_config('test.job_b',coalesce((select id::text from private.ai_jobs where app_id=current_setting('test.b')::uuid),''),true);
select ok(current_setting('test.job_b') <> '','committed job for the two-session check');

select dblink_exec('first_run','begin');
select is((select id from dblink('first_run',$q$select public.claim_ai_job('collect')->>'id'$q$) as t(id text)),
 current_setting('test.job_b'),'first run claims the job and holds its row lock');
select dblink_exec('second_run',$q$set statement_timeout='10s'$q$);
select ok((select r is null from dblink('second_run',$q$select public.claim_ai_job('collect')::text$q$) as t(r text)),
 'overlapping run skips the row the first run still holds (skip locked)');
select is((select status from private.ai_jobs where id=current_setting('test.job_b')::uuid),'queued',
 'the committed row was still claimable, so only the row lock made it skip');
select dblink_exec('first_run','rollback');
select dblink_exec('second_run','begin');
select is((select id from dblink('second_run',$q$select public.claim_ai_job('collect')->>'id'$q$) as t(id text)),
 current_setting('test.job_b'),'once the first run lets go, the next run claims it');
select dblink_exec('second_run','rollback');
select dblink_exec('first_run',format('delete from auth.users where id=%L',current_setting('test.b')));
select is((select count(*) from private.ai_jobs where app_id=current_setting('test.b')::uuid),0::bigint,'committed fixture removed');
select dblink_disconnect('first_run');
select dblink_disconnect('second_run');

insert into auth.users(id) values ('00000000-0000-4000-a000-00000000a144');
select set_config('test.a','00000000-0000-4000-a000-00000000a144',true);
select set_config('test.session_a',jsonb_build_object('sub',current_setting('test.a'),'role','authenticated')::text,true);
insert into apps(id,owner_id,name) values (current_setting('test.a')::uuid,current_setting('test.a')::uuid,'앱');
insert into features(id,app_id,kind,method,route,name)
 values ('00000000-0000-4000-f000-000000001441',current_setting('test.a')::uuid,'auto','GET','/t144','기능');
select link_github_installation(current_setting('test.a')::uuid,144,'{"login":"team","type":"Organization"}',
 '[{"id":9144,"full_name":"team/app","default_branch":"main"}]');
select set_config('request.jwt.claims',current_setting('test.session_a'),true);
set local role authenticated;
select choose_ai_repo(current_setting('test.a')::uuid,9144);
reset role;

insert into incidents(app_id,feature_id,kind,status,opened_at,opened_version)
 values (current_setting('test.a')::uuid,'00000000-0000-4000-f000-000000001441','failure','open',now(),'v1');
select set_config('test.job',(select j.id::text from private.ai_jobs j join incidents i on i.id=j.incident_id
 where i.app_id=current_setting('test.a')::uuid),true);
select ok(current_setting('test.job') <> '','job created');

-- ① (나) 잠금 시각. 수집을 잡은 claim 뒤 다른 claim: job이 collecting이고 locked_until이 3분 뒤라 수집·호출 어느
-- 단계로도 잡지 않는다. 같은 트랜잭션이라 행 잠금은 관여하지 않는다(그쪽은 ⓪).
select is((claim_ai_job('collect'))->>'id',current_setting('test.job'),'first run claims the collection');
select is((select locked_until from private.ai_jobs where id=current_setting('test.job')::uuid),now()+interval '3 minutes',
 'collection lock is still 3 minutes');
select ok(claim_ai_job('collect') is null,'a later claim skips the collecting job while locked_until is ahead');
select ok(claim_ai_job('call') is null,'nor claims it as a call');

-- ② 저장 뒤 같은 실행이 호출 단계로 다시 잡는다(T141). 그 뒤 claim은 locked_until이 지나기 전까지 이 job을 잡지 않는다.
select ok(save_ai_collection(current_setting('test.job')::uuid,'[]','body',encode(extensions.digest('body','sha256'),'hex'),0,false),
 'collected');
select is((claim_ai_job('call'))->>'id',current_setting('test.job'),'same run claims the call');
select is((select locked_until from private.ai_jobs where id=current_setting('test.job')::uuid),now()+interval '3 minutes',
 'call lock is still 3 minutes');
select ok(claim_ai_job('call') is null,'a later claim does not call the same job again while locked_until is ahead');
select ok(claim_ai_job('collect') is null,'nor collects it again');

-- locked_until이 지나면(실행이 끊긴 경우) 다음 회차가 다시 잡는다.
update private.ai_jobs set locked_until=now()-interval '1 second' where id=current_setting('test.job')::uuid;
select is((claim_ai_job('call'))->>'id',current_setting('test.job'),'claimed again once the lock expires');

select * from finish();
rollback;
