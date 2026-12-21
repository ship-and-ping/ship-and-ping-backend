begin;
-- T153: 새 버전의 4xx 급증을 짧은 구간으로 빨리 열기, 열린 사건의 사건 중 분당 요청
-- (supabase/migrations/20261221000100_T153_e2e_findings.sql, docs/개선-기록/T153-전체흐름-시험-후속.md).
-- 한 트랜잭션 안에서는 now()가 같으므로 시각은 now() 기준 5분 구간으로 만든다.
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();

insert into auth.users(id) values ('00000000-0000-0000-0000-000000000153');
insert into apps(owner_id,name) values ('00000000-0000-0000-0000-000000000153','T153 시험 앱');
create temp table t153_app as select id from apps where owner_id='00000000-0000-0000-0000-000000000153';
-- old는 이틀 전부터 있던 버전, new는 3분 전에 처음 기록된 새 버전이다.
insert into app_versions(app_id,version,first_seen_at)
 select id,v,now()-a from t153_app cross join (values ('old',interval '2 days'),('new',interval '3 minutes')) x(v,a);
insert into features(app_id,kind,name,route,method)
 select a.id,'auto',r,r,'POST' from t153_app a cross join unnest(array[
  '/memo','/memo-old-version','/memo-70','/memo-usual-4xx','/memo-few','/memo-mixed']) r;

-- 평소(하루 전 old 40건), 30분 창 앞쪽(15분 전 old 45건, 4xx 없음), 지금 구간(version별).
with traffic(route,version,age,total,client_errors) as (values
 -- 결함5: 새 버전에서 메모 추가가 100% 422. 30분 창 전체로는 12/57=21%라 30분 규칙은 열지 않는다.
 ('/memo','old',interval '1 day',40,0),('/memo','old',interval '15 minutes',45,0),('/memo','new',interval '0',12,12),
 -- 같은 모양이지만 이틀 전부터 있던 버전: 새 버전이 아니라 빠른 규칙에 걸리지 않는다.
 ('/memo-old-version','old',interval '1 day',40,0),('/memo-old-version','old',interval '15 minutes',45,0),
 ('/memo-old-version','old',interval '0',12,12),
 -- 새 버전 4xx 70%: 80%에 못 미친다.
 ('/memo-70','old',interval '1 day',40,0),('/memo-70','old',interval '15 minutes',45,0),('/memo-70','new',interval '0',10,7),
 -- 평소에도 4xx가 20%인 기능: 거의 없던 4xx가 아니다.
 ('/memo-usual-4xx','old',interval '1 day',40,8),('/memo-usual-4xx','old',interval '15 minutes',45,0),
 ('/memo-usual-4xx','new',interval '0',12,12),
 -- 요청 9건: 10건에 못 미친다.
 ('/memo-few','old',interval '1 day',40,0),('/memo-few','old',interval '15 minutes',45,0),('/memo-few','new',interval '0',9,9),
 -- 30분 규칙에도 걸리는 기능은 30분 규칙 값(window 30)으로 연다.
 ('/memo-mixed','old',interval '1 day',40,0),('/memo-mixed','new',interval '0',12,12)
)
insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,excluded_client_errors,duration_sum_ms,hist)
 select f.app_id,f.id,t.version,date_bin('5 minutes',now(),'epoch')-t.age,t.total,0,t.client_errors,0,t.total*100,
  array[0,0,t.total]||array_fill(0,array[13])
 from traffic t join features f on f.route=t.route and f.app_id=(select id from t153_app);
insert into error_samples(app_id,feature_id,version,at,error_kind,message,http_status)
 select f.app_id,f.id,'new',now()-interval '1 minute',null,'Unprocessable',422
 from features f cross join generate_series(1,3) where f.route='/memo' and f.app_id=(select id from t153_app);

create temp view t153_failures as
 select f.route,i.* from incidents i join features f on f.id=i.feature_id
 where i.kind='failure' and i.app_id=(select id from t153_app) and i.closed_at is null;

select evaluate_all();

select results_eq($$select metric_at_open->>'failure_rule',(metric_at_open->>'window')::int,(metric_at_open->>'total')::int,
 (metric_at_open->>'client_errors')::int,(metric_at_open->>'client_error_fast')::boolean,
 (metric_at_open->>'client_error_threshold')::numeric,metric_at_open->>'client_error_basis',
 (metric_at_open->>'http_status')::int,opened_version from t153_failures where route='/memo'$$,
 $$values ('client_error_surge',10,12,12,true,0.5,'usual',422,'new')$$,
 '결함5: 새 버전 4xx 100%는 30분 창이 절반을 넘기 전에 최근 10분 값으로 열린다');
select is((select count(*) from t153_failures where route in ('/memo-old-version','/memo-70','/memo-usual-4xx','/memo-few')),
 0::bigint,'오래된 버전, 80% 미만, 평소에도 4xx가 있던 기능, 10건 미만은 빠른 규칙으로 열지 않는다');
select results_eq($$select (metric_at_open->>'window')::int,metric_at_open ? 'client_error_fast'
 from t153_failures where route='/memo-mixed'$$,
 $$values (30,false)$$,'30분 규칙에도 걸리면 30분 규칙 값으로 연다');

-- 열린 사건의 사건 중 분당 요청: 늦은 기록까지 도착한 5분 구간만 센다.
-- since부터 끝난 두 구간에 450건(분당 45건), 아직 채워지는 구간에 19건.
create temp table t153_rpm as select date_bin('5 minutes',now()-interval '90 seconds','epoch')-interval '10 minutes' since_at,
 (select id from features where route='/memo' and app_id=(select id from t153_app)) feature_id;
delete from stats_5m where app_id=(select id from t153_app);
insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,excluded_client_errors,duration_sum_ms,hist)
 select (select id from t153_app),r.feature_id,'new',r.since_at+b.o,b.n,0,0,0,b.n*100,array[0,0,b.n]||array_fill(0,array[13])
 from t153_rpm r cross join (values (interval '0',225),(interval '5 minutes',225),(interval '10 minutes',19)) b(o,n);
select is((select round(private.incident_live_rpm(i,r.since_at),2) from incidents i cross join t153_rpm r
  where i.app_id=(select id from t153_app) limit 1),45.00,
 '결함1: 아직 채워지는 구간(19건)은 빼고 끝난 구간만 나눠 분당 45건');
select is((select private.incident_live_rpm(i,now()) from incidents i where i.app_id=(select id from t153_app) limit 1),null,
 '끝난 구간도 끝난 1분도 없으면 값을 비운다');

select * from finish();
rollback;
