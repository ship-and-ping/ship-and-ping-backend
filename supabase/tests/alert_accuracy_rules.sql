begin;
-- V2-T15: 새 판정 규칙의 경계. 시간을 흘리는 시험은 alert_accuracy.sql에 있다.
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();
insert into auth.users(id) values ('00000000-0000-0000-0000-000000020150');
insert into apps(id,owner_id,name) select id,id,'accuracy rules' from auth.users;
insert into app_versions(app_id,version,first_seen_at,last_seen_at) select id,'v1',now()-interval '8 days',now() from apps;
create function pg_temp.feature(r text) returns void language sql as $$
 insert into features(app_id,kind,method,route,name) select id,'auto','GET',r,r from apps $$;
-- 5분 칸 번호 f부터 t까지(0이 지금 칸) 같은 건수를 넣는다.
create function pg_temp.stats(r text,f int,t int,n int,bad int,v text default 'v1') returns void language sql as $$
 insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,duration_sum_ms,hist)
 select app_id,id,v,date_bin('5 minutes',now(),'epoch')-g*interval '5 minutes',n,bad,0,n*100,array[0,n]||array_fill(0,array[14])
 from features cross join generate_series(f,t) g where route=r $$;
create function pg_temp.latest(r text,outcomes boolean[]) returns void language sql as $$
 insert into private.latest_results(app_id,feature_id,version,received_at,position,ms,success)
 select app_id,id,'v1',now()-interval '30 seconds',n,100,ok from features cross join unnest(outcomes) with ordinality o(ok,n) where route=r $$;
create temp view failing as select f.route,s.breached,s.metric->>'failure_rule' rule,(s.metric->>'window')::int minutes,s.version
 from private.evaluation_signals s join features f on f.id=s.feature_id where s.kind='failure';

select pg_temp.feature(r) from unnest(array['/fast','/fast-19','/fast-4','/low','/low-usual','/low-new','/low-short','/one','/one-plain','/ended','/mixed']) r;
-- 1) 최근 10~15분: 30분 창에서는 20%에 못 미치지만 최근 두 칸은 넘는다.
select pg_temp.stats(r,3,6,100,0) from unnest(array['/fast','/fast-19','/fast-4']) r;
select pg_temp.stats('/fast',1,2,20,6),pg_temp.stats('/fast-19',1,2,100,19),pg_temp.stats('/fast-4',1,2,10,2);
select results_eq($$select breached,rule,minutes from failing where route='/fast'$$,$$values (true,'fast_ratio',10)$$,'최근 15분에 열에 셋이 실패하면 30분 창을 기다리지 않는다');
select is((select breached from failing where route='/fast-19'),false,'최근 창에서도 20%가 안 되면 빠르게 열지 않는다');
select is((select breached from failing where route='/fast-4'),false,'실패가 5건이 안 되면 빠르게 열지 않는다');
-- 2) 낮은 비율이 계속될 때
select pg_temp.stats(r,1,5,100,6) from unnest(array['/low','/low-usual','/low-new']) r;
select pg_temp.stats('/low-short',1,4,100,6);
select pg_temp.stats(r,300,300,1000,0) from unnest(array['/low','/low-short']) r;
select pg_temp.stats('/low-usual',300,300,1000,30);
select results_eq($$select breached,rule,minutes from failing where route='/low'$$,$$values (true,'sustained_low',30)$$,'평소 실패가 없던 기능의 6% 실패가 다섯 칸 이어지면 연다');
select is((select breached from failing where route='/low-usual'),false,'평소 3%이던 기능의 6%는 평소의 3배가 안 된다');
select is((select breached from failing where route='/low-new'),false,'평소 기록이 없으면 낮은 비율로 열지 않는다');
select is((select breached from failing where route='/low-short'),false,'네 칸만 실패하면 낮은 비율로 열지 않는다');
-- 3) 한 건뿐인 실패
select pg_temp.stats(r,1,1,5,1) from unnest(array['/one','/one-plain']) r;
select pg_temp.latest('/one',array[false,true,true,true,true]);
select is((select breached from failing where route='/one'),false,'요청별 결과가 있고 실패가 한 건뿐이면 미룬다');
select is((select breached from failing where route='/one-plain'),true,'집계만 있으면 전처럼 다섯에 하나로 연다');
update stats_5m set failures=2 where feature_id=(select id from features where route='/one');
select is((select breached from failing where route='/one'),true,'두 번째 실패부터 연다');
-- 4) 이미 끝난 실패
select pg_temp.stats('/ended',1,1,30,10),pg_temp.latest('/ended',array[false,true,true,true,true,true]);
select is((select breached from failing where route='/ended'),false,'마지막 다섯 건이 모두 정상이면 미룬다');
update private.latest_results set success=false where position=4 and feature_id=(select id from features where route='/ended');
select is((select breached from failing where route='/ended'),true,'마지막 다섯 건에 실패가 있으면 연다');
-- 5) 한 칸에 두 버전이 섞일 때
insert into app_versions(app_id,version,first_seen_at,last_seen_at) select id,'v2',now()-interval '10 minutes',now() from apps;
select pg_temp.stats('/mixed',1,1,10,0),pg_temp.stats('/mixed',1,1,20,15,'v2');
select is((select version from failing where route='/mixed'),'v2','섞인 칸에서는 나중에 나온 버전을 적는다');
select evaluate_all();
select is((select count(*) from incidents i join features f on f.id=i.feature_id where i.kind='failure'
 and f.route in ('/fast','/low','/one','/one-plain','/ended','/mixed')),6::bigint,'기준을 넘은 여섯 기능만 연다');
select is((select count(*) from incidents where kind='failure'),6::bigint,'다른 기능은 열지 않는다');
-- 6) 열린 뒤에는 미루지 않는다.
update private.latest_results set success=true;
select is((select breached from failing where route='/ended'),true,'열린 문제는 마지막 다섯 건이 정상이어도 창이 비워질 때까지 유지한다');

-- 7) 브라우저 앱의 멈춤. 지난 기록이 충분하면 같은 시각 구간이 대개 채워져 있었어야 한다.
insert into auth.users(id) select ('00000000-0000-0000-0000-00000002015'||n)::uuid from generate_series(1,3) n;
insert into apps(id,owner_id,name) select id,id,'browser' from auth.users where id::text like '%2015_' and id::text not like '%20150';
-- 1은 늘 매분, 2는 세 시간에 한 번, 3은 2와 같지만 자원 기록이 있는 서버 앱이다.
insert into server_minutes(app_id,bucket,last_received,version,resources)
 select '00000000-0000-0000-0000-000000020151',b,b,'v1',null from generate_series(date_trunc('minute',now())-interval '5 days',date_trunc('minute',now())-interval '15 minutes',interval '1 minute') b;
insert into server_minutes(app_id,bucket,last_received,version,resources)
 select a,b,b,'v1',case when right(a::text,1)='3' then '{"process_cpu_pct":1}'::jsonb end
 from unnest(array['00000000-0000-0000-0000-000000020152','00000000-0000-0000-0000-000000020153']::uuid[]) a
 cross join generate_series(date_trunc('minute',now())-interval '5 days',date_trunc('minute',now())-interval '3 hours',interval '3 hours') b;
select is(private.usual_server_hour('00000000-0000-0000-0000-000000020151'),true,'늘 기록이 오던 브라우저 앱이 끊기면 멈춤이다');
select is(private.usual_server_hour('00000000-0000-0000-0000-000000020152'),false,'가끔 쓰는 브라우저 앱의 조용함은 멈춤이 아니다');
select is(private.usual_server_hour('00000000-0000-0000-0000-000000020153'),true,'서버 앱은 전처럼 같은 시각의 기록 하나로 본다');

select ok(not has_function_privilege(r,f,'execute'),r||' cannot execute '||f) from unnest(array['anon','authenticated','service_role']) r
 cross join unnest(array['private.persistent_failures(uuid)','private.hold_opening(uuid,uuid,text,jsonb)','private.signals_before_accuracy(uuid)','private.signals_for(uuid)']) f;
select * from finish();
rollback;
