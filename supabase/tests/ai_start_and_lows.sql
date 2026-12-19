begin;
-- T141: T138 검수 낮은 지적의 pgTAP 보강과 호출 상한으로 끝날 때 마지막 호출 이유 남기기
-- (supabase/migrations/20261217100000_T141_ai_last_call_reason.sql, docs/개선-기록/ai-비서.md).
-- 한 트랜잭션 안에서는 now()가 같으므로 시각은 now() 기준으로 비교한다.
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();

insert into auth.users(id) values ('00000000-0000-4000-a000-00000000a141');
select set_config('test.a','00000000-0000-4000-a000-00000000a141',true);
select set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('test.a'),'role','authenticated')::text,true);
insert into apps(id,owner_id,name) values (current_setting('test.a')::uuid,current_setting('test.a')::uuid,'앱');
insert into features(id,app_id,kind,method,route,name)
 select ('00000000-0000-4000-f000-'||lpad((1410+n)::text,12,'0'))::uuid,current_setting('test.a')::uuid,'auto','GET','/t141/'||n,'기능'||n
 from generate_series(1,9) n;
-- 조사를 여러 건 열므로 체험 한도(3)에 걸리지 않게 늘린다. 돌려주기는 job마다 행 수로 따로 본다.
insert into private.ai_grants(owner_id,extra_trials) values (current_setting('test.a')::uuid,10);
select link_github_installation(current_setting('test.a')::uuid,141,'{"login":"team","type":"Organization"}',
 '[{"id":9141,"full_name":"team/app","default_branch":"main"}]');
set local role authenticated;
select choose_ai_repo(current_setting('test.a')::uuid,9141);
reset role;

create function pg_temp.refunds(job uuid) returns bigint language sql as $$
 select count(*) from private.ai_usage where job_id=job and kind='trial_refund'
$$;
create function pg_temp.expire(job uuid) returns void language sql as $$
 update private.ai_jobs set locked_until=now()-interval '1 second' where id=job
$$;
create function pg_temp.state(job uuid) returns text language sql as $$
 select concat_ws(' ',status,reason,http_status) from private.ai_jobs where id=job
$$;
-- 오류(failure) 문제를 열고 수집·호출 단계까지 가서 첫 호출을 기록한다. 돌려주는 값은 job id.
create function pg_temp.first_call(n integer) returns uuid language plpgsql as $$
declare incident uuid; job uuid;
begin
 insert into incidents(app_id,feature_id,kind,status,opened_at,opened_version)
 values (current_setting('test.a')::uuid,('00000000-0000-4000-f000-'||lpad((1410+n)::text,12,'0'))::uuid,'failure','open',now(),'v'||n)
 returning id into incident;
 select id into job from private.ai_jobs where incident_id=incident;
 perform claim_ai_job('collect');
 perform save_ai_collection(job,'[]','body'||n,encode(extensions.digest('body'||n,'sha256'),'hex'),0,false);
 perform claim_ai_job('call');
 perform start_ai_call(job,'a1');
 return job;
end $$;
-- Worker가 호출 뒤 남기는 기록(note_ai_call)을 흉내 낸다.
create function pg_temp.note(job uuid, result text, http integer) returns boolean language sql as $$
 select note_ai_call(job,jsonb_build_object('result',result,'http_status',http,'elapsed_ms',1300))
$$;
-- 일시 실패 뒤 다시 부르기: 잠금이 지나 다시 잡히고 호출을 기록한다.
create function pg_temp.again(job uuid) returns boolean language plpgsql as $$
begin
 perform pg_temp.expire(job);
 if (claim_ai_job('call'))->>'id' is distinct from job::text then return false; end if;
 return start_ai_call(job,'a1');
end $$;

---------------------------------------------------------------------------
-- 1. defer_ai_call 닫힘 분기: 호출 중에 묶인 문제가 모두 닫히면 기다리지 않고 skipped(closed), 체험을 돌려준다.
---------------------------------------------------------------------------
select set_config('test.j1',pg_temp.first_call(1)::text,true);
update incidents set status='resolved',closed_at=now()
 where id=(select incident_id from private.ai_jobs where id=current_setting('test.j1')::uuid);
select ok(not defer_ai_call(current_setting('test.j1')::uuid,1,'ai_http',120,503),'closed during the call: not deferred');
select is(pg_temp.state(current_setting('test.j1')::uuid),'skipped closed','skipped(closed), not failed(ai_http)');
select is((select retry_at from private.ai_jobs where id=current_setting('test.j1')::uuid),null,'no retry time left');
select is(pg_temp.refunds(current_setting('test.j1')::uuid),1::bigint,'trial refunded');
select ok(exists(select from private.ai_payloads where job_id=current_setting('test.j1')::uuid),'sent copy kept (it was called)');

---------------------------------------------------------------------------
-- 2. 다시 부르는 회차의 하루 상한: 잡을 때(claim_ai_job)와 호출 바로 앞(start_ai_call) 모두 skipped(daily_cap)와 돌려주기.
---------------------------------------------------------------------------
select set_config('test.cap',(select daily_call_cap::text from private.ai_settings),true);
select set_config('test.j2',pg_temp.first_call(2)::text,true);
select ok(defer_ai_call(current_setting('test.j2')::uuid,1,'ai_http',120,503),'j2 waiting');
update private.ai_settings set daily_call_cap=(select count(*) from private.ai_usage where kind='call' and at>=date_trunc('day',now(),'UTC'));
select pg_temp.expire(current_setting('test.j2')::uuid);
select ok(claim_ai_job('call') is null,'daily cap reached: the retry is not claimed');
select is(pg_temp.state(current_setting('test.j2')::uuid),'skipped daily_cap','skipped(daily_cap) at claim');
select is(pg_temp.refunds(current_setting('test.j2')::uuid),1::bigint,'trial refunded');
select is((select count(*) from private.ai_usage where job_id=current_setting('test.j2')::uuid and kind='call'),1::bigint,
 'no second daily call used');
update private.ai_settings set daily_call_cap=current_setting('test.cap')::integer;

select set_config('test.j3',pg_temp.first_call(3)::text,true);
select ok(defer_ai_call(current_setting('test.j3')::uuid,1,'timeout',120),'j3 waiting');
select pg_temp.expire(current_setting('test.j3')::uuid);
select is((claim_ai_job('call'))->>'id',current_setting('test.j3'),'claimed while there is room');
-- 잡은 뒤 호출 바로 앞까지 다른 조사가 하루 몫을 다 쓴 경우.
update private.ai_settings set daily_call_cap=(select count(*) from private.ai_usage where kind='call' and at>=date_trunc('day',now(),'UTC'));
select ok(not start_ai_call(current_setting('test.j3')::uuid,'a1'),'start_ai_call refuses at the cap');
select is(pg_temp.state(current_setting('test.j3')::uuid),'skipped daily_cap','skipped(daily_cap) before the call');
select is(pg_temp.refunds(current_setting('test.j3')::uuid),1::bigint,'trial refunded');
select is((select calls from private.ai_jobs where id=current_setting('test.j3')::uuid),1,'the refused call is not counted');
update private.ai_settings set daily_call_cap=current_setting('test.cap')::integer;

---------------------------------------------------------------------------
-- 3. 간격 자르기: 3600초 위는 1시간, null·0·음수는 60초.
---------------------------------------------------------------------------
select set_config('test.j4',pg_temp.first_call(4)::text,true);
-- 1시간 잠금이 45분 창 안에 들도록 첫 호출 시각을 뒤로 옮겨 자르기만 본다(창 판정은 ai_retry_later.sql이 본다).
update private.ai_jobs set first_called_at=now()+interval '1 hour' where id=current_setting('test.j4')::uuid;
select ok(defer_ai_call(current_setting('test.j4')::uuid,1,'rate_limited',99999,429),'a long delay is accepted');
select is((select locked_until from private.ai_jobs where id=current_setting('test.j4')::uuid),now()+interval '1 hour','cut to 1 hour');
select is((select retry_at from private.ai_jobs where id=current_setting('test.j4')::uuid),now()+interval '1 hour','retry time matches');
select ok(defer_ai_call(current_setting('test.j4')::uuid,1,'timeout',3601),'3601 s');
select is((select locked_until from private.ai_jobs where id=current_setting('test.j4')::uuid),now()+interval '1 hour','3601 s → 1 hour');
select ok(defer_ai_call(current_setting('test.j4')::uuid,1,'timeout',null),'null delay');
select is((select locked_until from private.ai_jobs where id=current_setting('test.j4')::uuid),now()+interval '60 seconds','null → 60 s');
select ok(defer_ai_call(current_setting('test.j4')::uuid,1,'timeout',-30),'negative delay');
select is((select locked_until from private.ai_jobs where id=current_setting('test.j4')::uuid),now()+interval '60 seconds','negative → 60 s');
select ok(defer_ai_call(current_setting('test.j4')::uuid,1,'timeout',0),'zero delay');
select is((select locked_until from private.ai_jobs where id=current_setting('test.j4')::uuid),now()+interval '60 seconds','0 → 60 s');
select is((select status from private.ai_jobs where id=current_setting('test.j4')::uuid),'calling','still waiting');
update private.ai_jobs set first_called_at=now() where id=current_setting('test.j4')::uuid;
select ok(not defer_ai_call(current_setting('test.j4')::uuid,1,'rate_limited',99999,429),
 'with a real first call time, 1 hour is past the 45-minute window');
select is(pg_temp.state(current_setting('test.j4')::uuid),'failed rate_limited 429','ended as rate_limited');

---------------------------------------------------------------------------
-- 4. 4번째 호출 뒤 defer_ai_call이 실패(RPC 오류·배포 순서)해도 다음 claim이 마지막 호출의 이유와 HTTP 번호로 끝낸다.
---------------------------------------------------------------------------
select set_config('test.j5',pg_temp.first_call(5)::text,true);
select ok(pg_temp.note(current_setting('test.j5')::uuid,'timeout',null),'call 1 noted');
select ok(defer_ai_call(current_setting('test.j5')::uuid,1,'timeout',120),'call 1: retry');
select ok(pg_temp.again(current_setting('test.j5')::uuid),'call 2');
select ok(pg_temp.note(current_setting('test.j5')::uuid,'ai_http',503),'call 2 noted');
select ok(defer_ai_call(current_setting('test.j5')::uuid,2,'ai_http',300,503),'call 2: retry');
select ok(pg_temp.again(current_setting('test.j5')::uuid),'call 3');
select ok(pg_temp.note(current_setting('test.j5')::uuid,'rate_limited',429),'call 3 noted');
select ok(defer_ai_call(current_setting('test.j5')::uuid,3,'rate_limited',600,429),'call 3: retry');
select ok(pg_temp.again(current_setting('test.j5')::uuid),'call 4');
select ok(pg_temp.note(current_setting('test.j5')::uuid,'ai_http',503),'call 4 noted');
-- 여기서 defer_ai_call이 불리지 못했다. 잠금(3분)이 지나면 다음 회차가 잡으려다 상한을 본다.
select pg_temp.expire(current_setting('test.j5')::uuid);
select ok(claim_ai_job('call') is null,'after four calls nothing is claimed');
select is(pg_temp.state(current_setting('test.j5')::uuid),'failed ai_http 503','failed with the last call''s reason and status, not attempts');
select is(pg_temp.refunds(current_setting('test.j5')::uuid),1::bigint,'trial refunded once');
select is((select count(*) from private.ai_activity where job_id=current_setting('test.j5')::uuid and action='job_failed'
 and detail->>'reason'='ai_http' and detail->>'http_status'='503'),1::bigint,'activity log has the same reason');

-- 4번째 호출의 기록이 없으면(note_ai_call도 실패) 앞 호출 이유를 쓰지 않고 전처럼 attempts.
select set_config('test.j6',pg_temp.first_call(6)::text,true);
select ok(pg_temp.note(current_setting('test.j6')::uuid,'timeout',null),'call 1 noted');
select ok(defer_ai_call(current_setting('test.j6')::uuid,1,'timeout',120),'call 1: retry');
select ok(pg_temp.again(current_setting('test.j6')::uuid),'call 2');
select ok(pg_temp.note(current_setting('test.j6')::uuid,'ai_http',503),'call 2 noted');
select ok(defer_ai_call(current_setting('test.j6')::uuid,2,'ai_http',300,503),'call 2: retry');
select ok(pg_temp.again(current_setting('test.j6')::uuid),'call 3');
select ok(pg_temp.note(current_setting('test.j6')::uuid,'ai_http',502),'call 3 noted');
select ok(defer_ai_call(current_setting('test.j6')::uuid,3,'ai_http',600,502),'call 3: retry');
select ok(pg_temp.again(current_setting('test.j6')::uuid),'call 4 (not noted)');
select pg_temp.expire(current_setting('test.j6')::uuid);
select ok(claim_ai_job('call') is null,'nothing claimed');
select is(pg_temp.state(current_setting('test.j6')::uuid),'failed attempts','missing record for the last call: attempts');
select is(pg_temp.refunds(current_setting('test.j6')::uuid),1::bigint,'trial refunded');

-- 호출 전 회차가 4번(attempts − calls)이면 그대로 attempts다.
select set_config('test.j7',pg_temp.first_call(7)::text,true);
select ok(pg_temp.note(current_setting('test.j7')::uuid,'ai_http',503),'call 1 noted');
update private.ai_jobs set attempts=calls+4 where id=current_setting('test.j7')::uuid;
select pg_temp.expire(current_setting('test.j7')::uuid);
select ok(claim_ai_job('call') is null,'nothing claimed');
select is(pg_temp.state(current_setting('test.j7')::uuid),'failed attempts','runs without a call: attempts as before');

-- T145(T141 검수 낮은 지적): 4번째 호출이 시간 초과면 기록에 HTTP 번호가 없다. 이유는 timeout, http_status는 비어 있다.
select set_config('test.j8',pg_temp.first_call(8)::text,true);
select ok(pg_temp.note(current_setting('test.j8')::uuid,'ai_http',503),'call 1 noted');
select ok(defer_ai_call(current_setting('test.j8')::uuid,1,'ai_http',120,503),'call 1: retry');
select ok(pg_temp.again(current_setting('test.j8')::uuid),'call 2');
select ok(pg_temp.note(current_setting('test.j8')::uuid,'ai_http',503),'call 2 noted');
select ok(defer_ai_call(current_setting('test.j8')::uuid,2,'ai_http',300,503),'call 2: retry');
select ok(pg_temp.again(current_setting('test.j8')::uuid),'call 3');
select ok(pg_temp.note(current_setting('test.j8')::uuid,'ai_http',503),'call 3 noted');
select ok(defer_ai_call(current_setting('test.j8')::uuid,3,'ai_http',600,503),'call 3: retry');
select ok(pg_temp.again(current_setting('test.j8')::uuid),'call 4');
select ok(pg_temp.note(current_setting('test.j8')::uuid,'timeout',null),'call 4 noted as a timeout');
select ok(not (select call_log->-1 ? 'http_status' from private.ai_jobs where id=current_setting('test.j8')::uuid),
 'a timeout leaves no HTTP status in the record');
select pg_temp.expire(current_setting('test.j8')::uuid);
select ok(claim_ai_job('call') is null,'after four calls nothing is claimed');
select is(pg_temp.state(current_setting('test.j8')::uuid),'failed timeout','failed with timeout and no HTTP status, not the earlier 503');
select ok((select http_status is null from private.ai_jobs where id=current_setting('test.j8')::uuid),'http_status stays empty');
select is(pg_temp.refunds(current_setting('test.j8')::uuid),1::bigint,'trial refunded once');

-- 마지막 기록이 성공(ok)이면(보고서 저장 finish_ai_job이 실패한 경우) 실패 이유로 쓰지 않고 전처럼 attempts.
select set_config('test.j9',pg_temp.first_call(9)::text,true);
select ok(pg_temp.note(current_setting('test.j9')::uuid,'timeout',null),'call 1 noted');
select ok(defer_ai_call(current_setting('test.j9')::uuid,1,'timeout',120),'call 1: retry');
select ok(pg_temp.again(current_setting('test.j9')::uuid),'call 2');
select ok(pg_temp.note(current_setting('test.j9')::uuid,'timeout',null),'call 2 noted');
select ok(defer_ai_call(current_setting('test.j9')::uuid,2,'timeout',300),'call 2: retry');
select ok(pg_temp.again(current_setting('test.j9')::uuid),'call 3');
select ok(pg_temp.note(current_setting('test.j9')::uuid,'timeout',null),'call 3 noted');
select ok(defer_ai_call(current_setting('test.j9')::uuid,3,'timeout',600),'call 3: retry');
select ok(pg_temp.again(current_setting('test.j9')::uuid),'call 4');
select ok(pg_temp.note(current_setting('test.j9')::uuid,'ok',200),'call 4 noted as ok');
select pg_temp.expire(current_setting('test.j9')::uuid);
select ok(claim_ai_job('call') is null,'nothing claimed');
select is(pg_temp.state(current_setting('test.j9')::uuid),'failed attempts','a successful last call is not a failure reason: attempts');

-- 권한·보안 속성은 그대로다.
select ok(has_function_privilege('service_role','claim_ai_job(text)','execute')
 and not has_function_privilege('authenticated','claim_ai_job(text)','execute')
 and not has_function_privilege('anon','claim_ai_job(text)','execute'),'claim_ai_job is service-only');
select ok((select prosecdef and proconfig @> array['search_path=""'] from pg_proc
 where oid='public.claim_ai_job(text)'::regprocedure),'security definer with an empty search_path');

select * from finish();
rollback;
