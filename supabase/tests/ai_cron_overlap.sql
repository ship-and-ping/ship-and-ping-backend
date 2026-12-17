begin;
-- T144: AI 조사 실행기 Cron을 2분에서 1분으로 바꿨다. 한 실행은 수집 25초 + 호출 120초까지 걸려 다음 회차와 겹친다.
-- 겹친 회차(같은 트랜잭션 안의 두 번째 claim으로 흉내 낸다)는 잠긴 job을 잡지 않는다. 잠금은 3분 그대로다.
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();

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

-- ① 수집 중인 회차가 있을 때 1분 뒤 회차: 수집·호출 어느 단계로도 이 job을 잡지 않는다.
select is((claim_ai_job('collect'))->>'id',current_setting('test.job'),'first run claims the collection');
select is((select locked_until from private.ai_jobs where id=current_setting('test.job')::uuid),now()+interval '3 minutes',
 'collection lock is still 3 minutes');
select ok(claim_ai_job('collect') is null,'overlapping run does not claim the collecting job');
select ok(claim_ai_job('call') is null,'nor as a call');

-- ② 저장 뒤 같은 실행이 호출 단계로 다시 잡는다(T141). 그 뒤 겹친 회차는 이 job을 다시 부르지 않는다.
select ok(save_ai_collection(current_setting('test.job')::uuid,'[]','body',encode(extensions.digest('body','sha256'),'hex'),0,false),
 'collected');
select is((claim_ai_job('call'))->>'id',current_setting('test.job'),'same run claims the call');
select is((select locked_until from private.ai_jobs where id=current_setting('test.job')::uuid),now()+interval '3 minutes',
 'call lock is still 3 minutes');
select ok(claim_ai_job('call') is null,'overlapping run does not call the same job again');
select ok(claim_ai_job('collect') is null,'nor collect it again');

-- 잠금이 지나면(실행이 끊긴 경우) 다음 회차가 다시 잡는다.
update private.ai_jobs set locked_until=now()-interval '1 second' where id=current_setting('test.job')::uuid;
select is((claim_ai_job('call'))->>'id',current_setting('test.job'),'claimed again once the lock expires');

select * from finish();
rollback;
