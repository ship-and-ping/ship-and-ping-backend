begin;
-- T138: AI 호출의 일시적 실패를 늦춰서 다시 시도한다(defer_ai_call, 호출 4번·첫 호출 뒤 45분 상한)
-- (supabase/migrations/20261215013800_T138_ai_retry_later.sql, docs/개선-기록/ai-비서.md).
-- 한 트랜잭션 안에서는 now()가 같으므로 시각은 now() 기준으로 비교한다.
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();

insert into auth.users(id) values ('00000000-0000-4000-a000-00000000a138');
select set_config('test.a','00000000-0000-4000-a000-00000000a138',true);
select set_config('test.session_a',jsonb_build_object('sub',current_setting('test.a'),'role','authenticated')::text,true);
insert into apps(id,owner_id,name) values (current_setting('test.a')::uuid,current_setting('test.a')::uuid,'앱');
insert into features(id,app_id,kind,method,route,name)
 select ('00000000-0000-4000-f000-'||lpad((1380+n)::text,12,'0'))::uuid,current_setting('test.a')::uuid,'auto','GET','/t138/'||n,'기능'||n
 from generate_series(1,4) n;
-- 조사를 다섯 건 열므로 체험 한도(3)에 걸리지 않게 늘린다. 돌려주기는 job마다 행 수로 따로 본다.
insert into private.ai_grants(owner_id,extra_trials) values (current_setting('test.a')::uuid,10);
select link_github_installation(current_setting('test.a')::uuid,138,'{"login":"team","type":"Organization"}',
 '[{"id":9138,"full_name":"team/app","default_branch":"main"}]');
select set_config('request.jwt.claims',current_setting('test.session_a'),true);
set local role authenticated;
select choose_ai_repo(current_setting('test.a')::uuid,9138);
reset role;

create function pg_temp.job(incident uuid) returns private.ai_jobs language sql as $$
 select * from private.ai_jobs where incident_id=incident
$$;
create function pg_temp.refunds(job uuid) returns bigint language sql as $$
 select count(*) from private.ai_usage where job_id=job and kind='trial_refund'
$$;
create function pg_temp.expire(job uuid) returns void language sql as $$
 update private.ai_jobs set locked_until=now()-interval '1 second' where id=job
$$;
-- 문제를 열고 수집·호출 단계까지 가서 첫 호출을 기록한다. 돌려주는 값은 job id.
create function pg_temp.first_call(n integer) returns uuid language plpgsql as $$
declare incident uuid; job uuid;
begin
 insert into incidents(app_id,feature_id,kind,status,opened_at,opened_version)
 values (current_setting('test.a')::uuid,('00000000-0000-4000-f000-'||lpad((1380+n)::text,12,'0'))::uuid,'failure','open',now(),'v'||n)
 returning id into incident;
 job:=(pg_temp.job(incident)).id;
 perform claim_ai_job('collect');
 perform save_ai_collection(job,'[]','body'||n,encode(extensions.digest('body'||n,'sha256'),'hex'),0,false);
 perform claim_ai_job('call');
 perform start_ai_call(job,'a1');
 return job;
end $$;

-- 권한: 서비스 키만.
select ok(has_function_privilege('service_role','defer_ai_call(uuid,integer,text,integer,integer)','execute')
 and not has_function_privilege('authenticated','defer_ai_call(uuid,integer,text,integer,integer)','execute')
 and not has_function_privilege('anon','defer_ai_call(uuid,integer,text,integer,integer)','execute'),'defer_ai_call is service-only');

---------------------------------------------------------------------------
-- 1. 503 뒤 늦춰서 다시: 그 시각 전에는 아무 작업자도 잡지 않고, 화면은 다시 시도 시각을 본다.
---------------------------------------------------------------------------
select set_config('test.j1',pg_temp.first_call(1)::text,true);
-- 회원 역할은 private를 읽지 못하므로 화면 RPC에 넘길 문제 id를 미리 꺼내 둔다.
select set_config('test.i1',(select incident_id::text from private.ai_jobs where id=current_setting('test.j1')::uuid),true);
select is((select status||' '||calls from private.ai_jobs where id=current_setting('test.j1')::uuid),'calling 1','first call recorded');
select is((select first_called_at from private.ai_jobs where id=current_setting('test.j1')::uuid),now(),'first call time kept');
select ok(defer_ai_call(current_setting('test.j1')::uuid,1,'ai_http',120,503),'503: retry scheduled');
select is((select locked_until from private.ai_jobs where id=current_setting('test.j1')::uuid),now()+interval '2 minutes',
 'locked until the retry time');
select is((select status from private.ai_jobs where id=current_setting('test.j1')::uuid),'calling','still in progress');
select is(pg_temp.refunds(current_setting('test.j1')::uuid),0::bigint,'no refund while retrying');
select ok(claim_ai_job('call') is null,'nobody claims it before the retry time');

select set_config('request.jwt.claims',current_setting('test.session_a'),true);
set local role authenticated;
select is((ai_report(current_setting('test.i1')::uuid))->>'retry_at',
 to_jsonb(now()+interval '2 minutes')#>>'{}','the report shows when the AI is asked again');
reset role;

-- 다른 실행이 그사이 다시 불렀으면(호출 번호가 다름) 바꾸지 않는다.
select ok(not defer_ai_call(current_setting('test.j1')::uuid,2,'timeout',600),'a stale call number changes nothing');
select is((select locked_until from private.ai_jobs where id=current_setting('test.j1')::uuid),now()+interval '2 minutes','lock unchanged');
-- 간격은 60초~1시간으로 자른다.
select ok(defer_ai_call(current_setting('test.j1')::uuid,1,'timeout',5),'a tiny delay is accepted');
select is((select locked_until from private.ai_jobs where id=current_setting('test.j1')::uuid),now()+interval '60 seconds','at least 60 s');
select throws_ok($$select defer_ai_call(current_setting('test.j1')::uuid,1,'Bad Reason',120)$$,'22023',null,'reason shape checked');

-- 시각이 지나면 다시 잡히고, 다시 부르면 다시 시도 표시가 지워지며 첫 호출 시각은 그대로다.
update private.ai_jobs set first_called_at=now()-interval '3 minutes' where id=current_setting('test.j1')::uuid;
select pg_temp.expire(current_setting('test.j1')::uuid);
select is((claim_ai_job('call'))->>'id',current_setting('test.j1'),'claimed after the retry time');
select ok(start_ai_call(current_setting('test.j1')::uuid,'a1'),'second call');
select is((select retry_at from private.ai_jobs where id=current_setting('test.j1')::uuid),null,'retry mark cleared');
select is((select first_called_at from private.ai_jobs where id=current_setting('test.j1')::uuid),now()-interval '3 minutes',
 'first call time not moved');
select set_config('request.jwt.claims',current_setting('test.session_a'),true);
set local role authenticated;
select is((ai_report(current_setting('test.i1')::uuid))->'retry_at','null'::jsonb,
 'calling again: no retry time on screen');
reset role;
-- 그 뒤 성공하면 보고서가 붙는다.
select ok(finish_ai_job(current_setting('test.j1')::uuid,'{"summary":"s","cause":"c","evidence":[],"confidence":"low","category":"fix"}',
 '{"model":"m"}'),'503 then success: report saved');
select is(pg_temp.refunds(current_setting('test.j1')::uuid),0::bigint,'success keeps the trial used');

---------------------------------------------------------------------------
-- 2. 상한: 다음 호출 시각이 첫 호출 뒤 45분을 넘으면 그 이유로 failed, 체험을 한 번 돌려준다.
---------------------------------------------------------------------------
select set_config('test.j2',pg_temp.first_call(2)::text,true);
update private.ai_jobs set first_called_at=now()-interval '44 minutes' where id=current_setting('test.j2')::uuid;
select ok(not defer_ai_call(current_setting('test.j2')::uuid,1,'ai_http',120,503),'past the 45-minute window: ended');
select is((select status||' '||reason||' '||http_status from private.ai_jobs where id=current_setting('test.j2')::uuid),
 'failed ai_http 503','failed with the last reason and status');
select is(pg_temp.refunds(current_setting('test.j2')::uuid),1::bigint,'trial refunded');
select ok(exists(select from private.ai_payloads where job_id=current_setting('test.j2')::uuid),'sent copy kept (it was called)');
select ok(not defer_ai_call(current_setting('test.j2')::uuid,1,'ai_http',120,503),'ended job: nothing to defer');
select is(pg_temp.refunds(current_setting('test.j2')::uuid),1::bigint,'refunded only once');

-- Gemini가 하루 한도처럼 긴 시각을 주면 1시간으로 잘려도 창을 넘어 바로 끝난다.
select set_config('test.j3',pg_temp.first_call(3)::text,true);
select ok(not defer_ai_call(current_setting('test.j3')::uuid,1,'rate_limited',86400,429),'a day-long hint ends the job');
select is((select status||' '||reason from private.ai_jobs where id=current_setting('test.j3')::uuid),'failed rate_limited','as rate_limited');
select is(pg_temp.refunds(current_setting('test.j3')::uuid),1::bigint,'refunded');

---------------------------------------------------------------------------
-- 3. 호출 4번 상한, 그리고 기다리는 사이 문제가 닫히면 다시 부르지 않는다(T131).
---------------------------------------------------------------------------
select set_config('test.j4',pg_temp.first_call(4)::text,true);
select ok(defer_ai_call(current_setting('test.j4')::uuid,1,'timeout',120),'call 1 timeout: retry');
select pg_temp.expire(current_setting('test.j4')::uuid);
select is((claim_ai_job('call'))->>'calls','1','claimed');
select ok(start_ai_call(current_setting('test.j4')::uuid,'a1'),'call 2');
select ok(defer_ai_call(current_setting('test.j4')::uuid,2,'ai_http',300,503),'call 2: retry in 5 min');
select is((select locked_until from private.ai_jobs where id=current_setting('test.j4')::uuid),now()+interval '5 minutes','5 minutes');
select pg_temp.expire(current_setting('test.j4')::uuid);
select ok(claim_ai_job('call') is not null,'claimed');
select ok(start_ai_call(current_setting('test.j4')::uuid,'a1'),'call 3');
select ok(defer_ai_call(current_setting('test.j4')::uuid,3,'ai_http',600,503),'call 3: retry in 10 min');
select pg_temp.expire(current_setting('test.j4')::uuid);
select ok(claim_ai_job('call') is not null,'claimed');
select ok(start_ai_call(current_setting('test.j4')::uuid,'a1'),'call 4');
select is((select count(*) from private.ai_usage where job_id=current_setting('test.j4')::uuid and kind='call'),4::bigint,
 'four daily calls used, each checked against the daily cap');
select ok(not defer_ai_call(current_setting('test.j4')::uuid,4,'ai_http',600,503),'after four calls: ended');
select is((select status||' '||reason from private.ai_jobs where id=current_setting('test.j4')::uuid),'failed ai_http','failed ai_http');
select is(pg_temp.refunds(current_setting('test.j4')::uuid),1::bigint,'trial refunded');

-- 닫힌 문제: 기다리는 중에 닫히면 다음 회차가 잡지 않고 skipped(closed)로 끝낸다.
update incidents set status='resolved',closed_at=now() where feature_id='00000000-0000-4000-f000-000000001381';
insert into incidents(app_id,feature_id,kind,status,opened_at,opened_version)
 values (current_setting('test.a')::uuid,'00000000-0000-4000-f000-000000001381','failure','open',now(),'v5');
select set_config('test.j5',(select j.id::text from private.ai_jobs j join incidents i on i.id=j.incident_id
 where i.feature_id='00000000-0000-4000-f000-000000001381' and i.status='open'),true);
select claim_ai_job('collect');
select save_ai_collection(current_setting('test.j5')::uuid,'[]','body5',encode(extensions.digest('body5','sha256'),'hex'),0,false);
select claim_ai_job('call');
select ok(start_ai_call(current_setting('test.j5')::uuid,'a1'),'j5 called');
select ok(defer_ai_call(current_setting('test.j5')::uuid,1,'ai_http',120,503),'j5 waiting');
update incidents set status='resolved',closed_at=now() where id=(select incident_id from private.ai_jobs where id=current_setting('test.j5')::uuid);
select pg_temp.expire(current_setting('test.j5')::uuid);
select ok(claim_ai_job('call') is null,'closed while waiting: not claimed');
select is((select status||' '||reason from private.ai_jobs where id=current_setting('test.j5')::uuid),'skipped closed','skipped(closed)');
select is(pg_temp.refunds(current_setting('test.j5')::uuid),1::bigint,'trial refunded');

select * from finish();
rollback;
