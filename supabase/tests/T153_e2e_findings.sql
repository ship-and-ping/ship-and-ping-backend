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
  '/memo','/memo-old-version','/memo-70','/memo-usual-4xx','/memo-few','/memo-mixed',
  '/memo-9of10','/memo-80','/memo-usual-10','/memo-usual-19','/memo-401','/memo-unsplit','/memo-closed','/live','/memo-10',
  '/held-4of12','/held-6of12','/held-4of4','/held-low','/held-recovering','/held-window','/held-version','/held-later','/vp-fast',
  '/held-burst','/held-null','/slow-open']) r;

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
 -- 4xx 9건: 10건에 못 미친다.
 ('/memo-few','old',interval '1 day',40,0),('/memo-few','old',interval '15 minutes',45,0),('/memo-few','new',interval '0',9,9),
 -- 배포 직후 검증 실패 경로를 손으로 눌러 본 정도(422 9건 + 200 1건, 90%)는 열지 않는다.
 ('/memo-9of10','old',interval '1 day',40,0),('/memo-9of10','old',interval '15 minutes',45,0),('/memo-9of10','new',interval '0',10,9),
 -- 4xx 정확히 10건(12건 중 10건, 83%)은 연다.
 ('/memo-10','old',interval '1 day',40,0),('/memo-10','old',interval '15 minutes',45,0),('/memo-10','new',interval '0',12,10),
 -- 정확히 80%(15건 중 12건)는 연다.
 ('/memo-80','old',interval '1 day',40,0),('/memo-80','old',interval '15 minutes',45,0),('/memo-80','new',interval '0',15,12),
 -- 평소 4xx가 정확히 10%(40건 중 4건)면 연다.
 ('/memo-usual-10','old',interval '1 day',40,4),('/memo-usual-10','old',interval '15 minutes',45,0),
 ('/memo-usual-10','new',interval '0',12,12),
 -- 평소 기록 19건: 20건에 못 미쳐 평소를 모른다.
 ('/memo-usual-19','old',interval '1 day',19,0),('/memo-usual-19','old',interval '15 minutes',45,0),
 ('/memo-usual-19','new',interval '0',12,12),
 -- 새 버전 401·403·429만: 아래에서 excluded를 채운다.
 ('/memo-401','old',interval '1 day',40,0),('/memo-401','old',interval '15 minutes',45,0),('/memo-401','new',interval '0',12,12),
 -- 이전 수집기 구간(excluded 없음): 아래에서 비운다.
 ('/memo-unsplit','old',interval '1 day',40,0),('/memo-unsplit','old',interval '15 minutes',45,0),
 ('/memo-unsplit','new',interval '0',12,12),
 -- 7분 전에 닫힌 사건이 있다: 그 앞 구간(10분 전 12건)은 빼고 지금 구간 3건만 남는다.
 ('/memo-closed','old',interval '1 day',40,0),('/memo-closed','new',interval '10 minutes',12,12),
 ('/memo-closed','new',interval '0',3,3),
 -- 30분 규칙에도 걸리는 기능은 30분 규칙 값(window 30)으로 연다.
 ('/memo-mixed','old',interval '1 day',40,0),('/memo-mixed','new',interval '0',12,12)
)
insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,excluded_client_errors,duration_sum_ms,hist)
 select f.app_id,f.id,t.version,date_bin('5 minutes',now(),'epoch')-t.age,t.total,0,t.client_errors,0,t.total*100,
  array[0,0,t.total]||array_fill(0,array[13])
 from traffic t join features f on f.route=t.route and f.app_id=(select id from t153_app);
update stats_5m set excluded_client_errors=client_errors where version='new'
 and feature_id=(select id from features where route='/memo-401' and app_id=(select id from t153_app));
update stats_5m set excluded_client_errors=null where version='new'
 and feature_id=(select id from features where route='/memo-unsplit' and app_id=(select id from t153_app));
insert into incidents(app_id,feature_id,kind,status,opened_at,closed_at,opened_version,metric_at_open)
 select app_id,id,'failure','resolved',now()-interval '20 minutes',date_bin('5 minutes',now(),'epoch')-interval '7 minutes','new',
  '{"total":12,"failures":12}'
 from features where route='/memo-closed' and app_id=(select id from t153_app);
insert into error_samples(app_id,feature_id,version,at,error_kind,message,http_status)
 select f.app_id,f.id,'new',now()-interval '1 minute',null,'Unprocessable',422
 from features f cross join generate_series(1,3) where f.route='/memo' and f.app_id=(select id from t153_app);

create temp view t153_failures as
 select f.route,i.* from incidents i join features f on f.id=i.feature_id
 where i.kind='failure' and i.app_id=(select id from t153_app) and i.closed_at is null;

select evaluate_all();

select results_eq($$select metric_at_open->>'failure_rule',(metric_at_open->>'window')::int,(metric_at_open->>'total')::int,
 (metric_at_open->>'client_errors')::int,(metric_at_open->>'client_error_fast')::boolean,
 (metric_at_open->>'client_error_threshold')::numeric,(metric_at_open->>'client_error_recovery_threshold')::numeric,
 metric_at_open->>'client_error_basis',(metric_at_open->>'http_status')::int,opened_version from t153_failures where route='/memo'$$,
 $$values ('client_error_surge',10,12,12,true,0.8,0.5,'usual',422,'new')$$,
 '결함5: 새 버전 4xx 100%는 30분 창이 절반을 넘기 전에 최근 10~15분 값으로 열리고, 연 기준 0.8과 회복 기준을 따로 남긴다');
select is((select count(*) from t153_failures where route in ('/memo-old-version','/memo-70','/memo-usual-4xx','/memo-few','/memo-9of10')),
 0::bigint,'오래된 버전, 80% 미만, 평소에도 4xx가 있던 기능, 4xx 10건 미만은 빠른 규칙으로 열지 않는다');
select is((select array_agg(route order by route) from t153_failures where route in ('/memo-10','/memo-80','/memo-usual-10')),
 array['/memo-10','/memo-80','/memo-usual-10'],'경계값: 4xx 정확히 10건, 정확히 80%, 평소 4xx 정확히 10%는 연다');
select is((select count(*) from t153_failures where route in ('/memo-usual-19','/memo-401','/memo-unsplit','/memo-closed')),
 0::bigint,'평소 19건, 401·403·429만, excluded가 비어 있는 이전 수집기 구간, 닫힌 사건 앞 구간은 빠른 규칙으로 열지 않는다');
select results_eq($$select (metric_at_open->>'window')::int,metric_at_open ? 'client_error_fast'
 from t153_failures where route='/memo-mixed'$$,
 $$values (30,false)$$,'30분 규칙에도 걸리면 30분 규칙 값으로 연다');

-- 빠른 규칙으로 연 사건은 30분 창이 차도 같은 창·같은 버전으로만 비교한다.
-- 앞 버전 4xx 50건이 20분 전 구간에 생겨 30분 규칙은 62/107(58%)로 걸리지만, 그 값(failures 62)으로 넘어가면
-- 심각도가 1.0 × 62/12 = 5.17로 부풀어 metric_worst가 바뀐다.
insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,excluded_client_errors,duration_sum_ms,hist)
 select f.app_id,f.id,'old',date_bin('5 minutes',now(),'epoch')-interval '20 minutes',50,0,50,0,5000,array[0,0,50]||array_fill(0,array[13])
 from features f where f.route='/memo' and f.app_id=(select id from t153_app);
select ok(exists(select from private.client_error_surges_window((select id from t153_app)) w
  join features f on f.id=w.feature_id where f.route='/memo' and (w.metric->>'failures')::int=62),
 '전제: 30분 규칙만 보면 /memo는 4xx 62건으로 걸린다');
select results_eq($$select (s.metric->>'window')::int,(s.metric->>'failures')::int,s.severity from private.client_error_surges((select id from t153_app)) s
  join features f on f.id=s.feature_id where f.route='/memo'$$,
 $$values (10,12,1.000::numeric)$$,'열린 빠른 규칙 사건은 30분 규칙 값 대신 같은 창 값(12건, 100%) 하나만 신호로 낸다');
select evaluate_app((select id from t153_app));
select results_eq($$select (metric_worst->>'window')::int,(metric_worst->>'severity')::numeric,last_worse_severity,status
 from t153_failures where route='/memo'$$,
 $$values (10,1.000::numeric,null::numeric,'open'::text)$$,'다시 평가해도 심각도가 부풀지 않아 metric_worst·더 나빠짐이 그대로다');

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

-- 끝난 5분 구간이 아직 없을 때의 1분 대체: 1분 흐름 표에는 네트워크 오류가 없어 실패 사건은 쓰지 않는다.
-- 실행 시각에 따라 갈리지 않게 기준 시각을 10:04:30으로 고정한다. 끝난 5분 구간 끝은 10:00(10:03의 구간 시작),
-- 끝난 1분 끝은 10:02(10:02:00의 분)다. since를 10:00으로 두면 5분 경로는 비고 10:00~10:02의 1분 경로만 남는다.
-- 10초마다 완료 5·끊김 1을 09:59:50부터 10:02:50까지 넣어, 범위 안 12줄(72건/2분 = 분당 36건)만 세는지 본다.
insert into private.request_flow_seconds(feature_id,stamp,completed,interrupted)
 select r.feature_id,timestamptz '2026-12-21 09:59:50+00'+g*interval '10 seconds',5,1 from t153_rpm r cross join generate_series(0,18) g;
create temp table t153_fallback as select timestamptz '2026-12-21 10:00:00+00' since_at,timestamptz '2026-12-21 10:04:30+00' at_time,
 (select i from incidents i where i.app_id=(select id from t153_app) and i.kind='failure' limit 1) issue;
select is((select private.incident_live_rpm(issue,since_at,at_time) from t153_fallback),null,'실패 사건은 1분 대체를 쓰지 않는다');
select is((select private.incident_live_rpm(jsonb_populate_record(issue,'{"kind":"slow"}'),since_at,at_time) from t153_fallback),
 36::numeric,'느림 사건은 끝난 1분(10:00~10:02)으로 센다: 완료+끊김 72건/2분 = 분당 36건');
select is((select private.incident_live_rpm(jsonb_populate_record(issue,'{"kind":"slow"}'),since_at,timestamptz '2026-12-21 10:03:30+00')
  from t153_fallback),36::numeric,'10:03:30이면 끝난 1분은 10:00~10:01 하나: 6줄 36건/1분');
select is((select private.incident_live_rpm(jsonb_populate_record(issue,'{"kind":"slow"}'),since_at,timestamptz '2026-12-21 10:02:00+00')
  from t153_fallback),null,'10:02:00이면 끝난 1분도 끝난 5분 구간도 없어 값을 비운다');
-- 수정3: 끝난 1분의 끝이 since와 같으면(10:02:30) 나눌 분이 0이라 값을 비운다. >를 >=로 바꾸면 0으로 나누기 오류가 난다.
select is((select private.incident_live_rpm(jsonb_populate_record(issue,'{"kind":"slow"}'),since_at,timestamptz '2026-12-21 10:02:30+00')
  from t153_fallback),null,'10:02:30이면 끝난 1분의 끝이 since(10:00)와 같아 값을 비운다');
-- 수정3: 5분 구간은 끝나고 90초가 지나야 쓴다. 지금 시각과 겹치지 않게 2020-01-01 10:00(225건)·10:05(19건)에 기록을 두고
-- since 10:00으로 고정 시각 두 개를 본다. 10:06:29는 10:05 구간이 끝난 지 89초라 아직 끝난 구간이 없고, 10:06:30부터 225건/5분이다.
insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,excluded_client_errors,duration_sum_ms,hist)
 select (select id from t153_app),r.feature_id,'new',b.at,b.n,0,0,0,b.n*100,array[0,0,b.n]||array_fill(0,array[13])
 from t153_rpm r cross join (values (timestamptz '2020-01-01 10:00:00+00',225),(timestamptz '2020-01-01 10:05:00+00',19)) b(at,n);
select is((select private.incident_live_rpm(issue,timestamptz '2020-01-01 10:00:00+00',timestamptz '2020-01-01 10:06:29+00')
  from t153_fallback),null,'10:06:29: 10:05 구간이 끝난 지 90초가 안 돼 끝난 구간이 없다(실패 사건이라 1분 대체도 없다)');
select is((select private.incident_live_rpm(issue,timestamptz '2020-01-01 10:00:00+00',timestamptz '2020-01-01 10:06:30+00')
  from t153_fallback),45::numeric,'10:06:30: 끝난 10:00 구간만 225건/5분 = 분당 45건, 채워지는 10:05 구간은 뺀다');

-- 열린 사건의 incident_prompt_context는 incident_live_rpm 값으로 바꾸고, 시작이 5분 정각이 아니면 다음 구간부터 센다.
-- since부터 끝난 두 구간 225건·300건, 채워지는 구간 19건.
update stats_5m set total=300,duration_sum_ms=30000,hist=array[0,0,300]||array_fill(0,array[13]) where app_id=(select id from t153_app) and bucket=(select since_at+interval '5 minutes' from t153_rpm);
-- /memo-80의 빠른 규칙 사건은 닫고, 시작 시각만 다른 열린 사건 둘을 새로 둔다.
update incidents set status='resolved',closed_at=now() where app_id=(select id from t153_app) and status='open'
 and feature_id=(select id from features where route='/memo-80' and app_id=(select id from t153_app));
insert into incidents(app_id,feature_id,kind,status,opened_at,opened_version,metric_at_open)
 select f.app_id,f.id,'failure','open',now(),'new',jsonb_build_object('failure_rule','client_error_surge','total',12,'failures',12,
  'surge_start',r.since_at+x.o)
 from t153_rpm r cross join (values ('/live',interval '0'),('/memo-80',interval '2 minutes')) x(route,o)
 join features f on f.route=x.route and f.app_id=(select id from t153_app);
-- incident_prompt_context는 소유자만 읽는다(incident_prompt_context.sql과 같은 방식).
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000153',true);
select is((select (incident_prompt_context(i.id)->>'incident_rpm')::numeric from incidents i join features f on f.id=i.feature_id
  where f.route='/live' and i.status='open'),52.5,'열린 사건: 끝난 두 구간(225+300)/10분, 채워지는 구간은 뺀다');
select is((select (incident_prompt_context(i.id)->>'incident_rpm')::numeric from incidents i join features f on f.id=i.feature_id
  where f.route='/memo-80' and i.status='open'),60::numeric,'시작이 구간 2분 뒤면 다음 구간(300건/5분)부터 센다');

-- 수정2: 빠른 규칙으로 연 사건이 열려 있는 동안의 신호(client_error_fast_held). 모두 회복 기준 0.5로 연 사건이다.
-- newer는 연 버전(new) 뒤에 처음 기록된 버전이다. b0는 지금 5분 구간 시작이고 짧은 창은 b0-10분부터다.
insert into app_versions(app_id,version,first_seen_at,last_seen_at) select id,'newer',now()-interval '1 minute',now() from t153_app;
insert into incidents(app_id,feature_id,kind,status,opened_at,opened_version,metric_at_open)
 select f.app_id,f.id,'failure','open',now()-interval '20 minutes','new',jsonb_build_object('failure_rule','client_error_surge',
  'window',10,'client_error_fast',true,'client_error_threshold',0.8,'client_error_recovery_threshold',0.5,'client_error_basis','usual',
  'severity',1.0,'total',12,'failures',12)
 from features f where f.app_id=(select id from t153_app) and (f.route like '/held-%' or f.route='/vp-fast');
with traffic(route,version,age,total,client_errors) as (values
 -- 12건 중 4건(33%): 회복 기준 아래이고 5건도 안 된다. 30분 창도 4건이라 끊긴다.
 ('/held-4of12','new',interval '0',12,4),
 -- 12건 중 6건(정확히 50%): 회복 기준과 같아 유지한다. 연 기준 0.8로 보면 끊긴다.
 ('/held-6of12','new',interval '0',12,6),
 -- 4건 모두 4xx: 비율은 높지만 5건이 안 된다.
 ('/held-4of4','new',interval '0',4,4),
 -- 요청이 적은 기능: 짧은 창 4건, 15분 전 4건. 짧은 창은 5건이 안 되지만 30분 창 8건 100%로 이어서 연다(window 30).
 ('/held-low','new',interval '5 minutes',4,4),('/held-low','new',interval '15 minutes',4,4),
 -- 회복 중: 짧은 창 12건 중 5건(42%). 20분 전 20건 모두 4xx라 30분 창은 25/32(78%)지만, 짧은 창에 4xx가 5건 있으니 30분 창으로 붙잡지 않는다.
 ('/held-recovering','new',interval '0',12,5),('/held-recovering','new',interval '20 minutes',20,20),
 -- 창 조건만 가르는 경우: 같은 버전의 20분 전 정상 50건이 짧은 창 밖이다. 창 조건을 지우면 12/62(19%)로 끊긴다.
 ('/held-window','new',interval '0',12,12),('/held-window','new',interval '20 minutes',50,0),
 -- 버전 조건만 가르는 경우: 짧은 창 안의 앞 버전 정상 50건. 버전 조건을 지우면 12/62(19%)로 끊긴다.
 ('/held-version','new',interval '0',12,12),('/held-version','old',interval '0',50,0),
 -- 연 버전 뒤 버전도 센다: new 3건 + newer 3건 = 6건. newer를 빼면 3건이라 끊긴다.
 ('/held-later','new',interval '0',3,3),('/held-later','newer',interval '0',3,3),
 -- 수정3: 요청이 줄어드는 순간. 짧은 창 4건, 15분 전 20건이라 30분 창 24건으로 이어 본다. 여는 실패 수(12)에 견주면
 -- 심각도가 1.0 × 24/12 = 2.0으로 부풀어 '더 나빠짐'이 나가므로, evaluate_app은 창이 다른 값을 견주지 않아야 한다.
 ('/held-burst','new',interval '5 minutes',4,4),('/held-burst','new',interval '15 minutes',20,20),
 -- 수정3: 짧은 창에 기록이 하나도 없다(4xx 수가 NULL). 15분 전 6건만으로 30분 창 6건 100%로 이어 본다.
 ('/held-null','new',interval '15 minutes',6,6),
 -- 회복 판정: 고친 버전(newer)이 여전히 10건 중 6건(60%) 4xx다.
 ('/vp-fast','newer',interval '0',10,6)
)
insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,excluded_client_errors,duration_sum_ms,hist)
 select f.app_id,f.id,t.version,date_bin('5 minutes',now(),'epoch')-t.age,t.total,0,t.client_errors,0,t.total*100,
  array[0,0,t.total]||array_fill(0,array[13])
 from traffic t join features f on f.route=t.route and f.app_id=(select id from t153_app);
select results_eq($$select f.route::text,(h.metric->>'window')::int,(h.metric->>'total')::int,(h.metric->>'failures')::int,h.severity,h.version
 from private.client_error_fast_held((select id from t153_app)) h join features f on f.id=h.feature_id
 where f.route like '/held-%' order by f.route collate "C"$$,
 $$values ('/held-6of12',10,12,6,0.500::numeric,'new'),('/held-burst',30,24,24,1.000::numeric,'new'),
  ('/held-later',10,6,6,1.000::numeric,'new'),
  ('/held-low',30,8,8,1.000::numeric,'new'),('/held-null',30,6,6,1.000::numeric,'new'),('/held-version',10,12,12,1.000::numeric,'new'),('/held-window',10,12,12,1.000::numeric,'new')$$,
 '열린 빠른 규칙 사건: 회복 기준 50%와 4xx 5건 경계에서 유지·끊김, 짧은 창·버전 조건은 따로, 요청이 적으면 30분 창으로 이어 본다');
-- evaluate_app은 연 버전 뒤에 기록된 버전이 있으면(고친 버전 확인 중) below_since를 찍지 않는다. 고친 버전이 없는
-- 상황을 보려고 평가 동안만 다른 버전의 마지막 기록을 사건 전으로 돌린다.
update app_versions set last_seen_at=now()-interval '1 hour' where app_id=(select id from t153_app) and version<>'new';
-- /held-burst는 마지막 알림이 7시간 전이라 심각도가 2배가 되면 '더 나빠짐'이 나갈 수 있는 상태로 둔다.
update incidents set metric_worst=metric_at_open,last_notified_at=now()-interval '7 hours'
 where feature_id=(select id from features where route='/held-burst' and app_id=(select id from t153_app));
select evaluate_app((select id from t153_app));
select results_eq($$select route::text,status,below_since is null from t153_failures where route in ('/held-4of12','/held-low') order by route collate "C"$$,
 $$values ('/held-4of12','open'::text,false),('/held-low','open'::text,true)$$,
 '신호가 끊긴 사건만 below_since가 찍히고, 요청이 적은 기능은 계속 열려 있어 조용히 닫혔다 다시 열리지 않는다');
select results_eq($$select status,below_since is null,metric_worst,last_worse_severity,last_notified_at<=now()-interval '6 hours'
 from t153_failures where route='/held-burst'$$,
 $$select 'open'::text,true,metric_at_open,null::numeric,true from t153_failures where route='/held-burst'$$,
 '30분 창(24건) 신호는 사건을 열어 두기만 하고, 10~15분 창으로 연 값과 견주지 않아 metric_worst·더 나빠짐이 그대로다');
update app_versions set last_seen_at=now() where app_id=(select id from t153_app) and version='newer';

-- 수정2: 빠른 규칙 사건의 회복 판정은 연 기준(0.8)이 아니라 회복 기준(client_error_recovery_threshold)을 먼저 쓴다.
insert into private.latest_results(app_id,feature_id,version,received_at,position,ms,success)
 select f.app_id,f.id,'newer',now()-interval '1 minute',n,100,true from features f cross join generate_series(1,5) n
 where f.route='/vp-fast' and f.app_id=(select id from t153_app);
select is((select p.consecutive_successes from incidents i join features f on f.id=i.feature_id
  cross join lateral private.verification_progress(i) p where f.route='/vp-fast' and i.status='open' and p.version='newer'),0,
 '4xx 60%면 회복 기준(50%) 위라 성공 5건이어도 진행은 0이다');
select is((select p.consecutive_successes from incidents i join features f on f.id=i.feature_id
  cross join lateral private.verification_progress(jsonb_populate_record(i,jsonb_build_object('metric_at_open',i.metric_at_open-'client_error_recovery_threshold'))) p
  where f.route='/vp-fast' and i.status='open' and p.version='newer'),5,
 '전제: 회복 기준 키가 없으면 연 기준 0.8로 보아 같은 기록이 성공 5건으로 센다');

-- 수정3: 열린 느림 사건(window 10)의 incident_prompt_context는 traffic_start를 10분 창 안(b0-5분)으로 당겨 센다.
-- 느려지기 시작한 구간은 b0-30분이고, 10분 창 밖 b0-30~b0-10분 구간마다 300건, b0-5분 구간에 100건, 채워지는 b0 구간에 19건이다.
-- 앞 기록이 섞이지 않게 이 앱의 5분 구간과 1분 흐름 기록을 비운다. 기대값은 실행 시각에 따라 둘 중 하나다:
-- b0 구간 시작 뒤 90초가 지났으면 끝난 b0-5분 구간 100건/5분 = 20, 아니면 끝난 구간이 없고 끝난 1분에 기록이 없어 0이다.
-- 창 밖부터 세면 1600건/30분 또는 1500건/25분이라 어느 쪽이든 다르다.
delete from stats_5m where app_id=(select id from t153_app);
delete from private.request_flow_seconds where feature_id in (select id from features where app_id=(select id from t153_app));
insert into incidents(app_id,feature_id,kind,status,opened_at,opened_version,metric_at_open)
 select f.app_id,f.id,'slow','open',now(),'new','{"window":10,"total":12,"slow":12,"threshold":1000,"severity":1.0}'
 from features f where f.route='/slow-open' and f.app_id=(select id from t153_app);
update incidents set first_slow_bucket=date_bin('5 minutes',now(),'epoch')-interval '30 minutes'
 where feature_id=(select id from features where route='/slow-open' and app_id=(select id from t153_app));
insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,excluded_client_errors,duration_sum_ms,hist)
 select f.app_id,f.id,'new',date_bin('5 minutes',now(),'epoch')-b.age,b.n,0,0,0,b.n*100,array[0,0,b.n]||array_fill(0,array[13])
 from features f cross join (values (interval '30 minutes',300),(interval '25 minutes',300),(interval '20 minutes',300),
  (interval '15 minutes',300),(interval '10 minutes',300),(interval '5 minutes',100),(interval '0',19)) b(age,n)
 where f.route='/slow-open' and f.app_id=(select id from t153_app);
select is((select (incident_prompt_context(i.id)->>'incident_rpm')::numeric from incidents i join features f on f.id=i.feature_id
  where f.route='/slow-open' and i.status='open'),
 case when date_bin('5 minutes',now()-interval '90 seconds','epoch')=date_bin('5 minutes',now(),'epoch') then 20::numeric else 0::numeric end,
 '열린 느림 사건(window 10)은 10분 창 밖 구간을 빼고 b0-5분 구간부터 센다');

-- 수정4: 창이 다르면 심각도를 비우는 분기는 4xx 신호(failure_rule client_error_surge)에만 쓴다.
-- 둘 다 빠른 규칙(window 10, 심각도 1.0, 12건 중 12건)으로 연 사건이고, 마지막 알림이 7시간 전이라 심각도가 2배면 '더 나빠짐'이 나간다.
-- /fast-5xx: 같은 기능에서 5xx가 60건 중 50건. 기본 실패 신호(window 키 없음)가 걸려 1.0 × 50/12로 견준다.
-- /fast-worse: 같은 창(window 10)에서 4xx가 24건 중 24건. 1.0 × 24/12 = 2.0으로 견준다.
insert into features(app_id,kind,name,route,method)
 select id,'auto',r,r,'POST' from t153_app cross join unnest(array['/fast-5xx','/fast-worse']) r;
insert into incidents(app_id,feature_id,kind,status,opened_at,opened_version,metric_at_open,metric_worst,last_notified_at)
 select f.app_id,f.id,'failure','open',now()-interval '20 minutes','new',m,m,now()-interval '7 hours'
 from features f cross join (select jsonb_build_object('failure_rule','client_error_surge',
  'window',10,'client_error_fast',true,'client_error_threshold',0.8,'client_error_recovery_threshold',0.5,'client_error_basis','usual',
  'severity',1.0,'total',12,'failures',12) m) x
 where f.app_id=(select id from t153_app) and f.route in ('/fast-5xx','/fast-worse');
insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,excluded_client_errors,duration_sum_ms,hist)
 select f.app_id,f.id,'new',date_bin('5 minutes',now(),'epoch'),t.total,t.failures,t.client_errors,0,(t.total-t.failures-t.client_errors)*100,
  array[0,0,t.total-t.failures-t.client_errors]||array_fill(0,array[13])
 from features f join (values ('/fast-5xx',60,50,0),('/fast-worse',24,0,24)) t(route,total,failures,client_errors) on f.route=t.route
 where f.app_id=(select id from t153_app);
select evaluate_app((select id from t153_app));
select results_eq($$select route::text,(metric_worst->>'failures')::int,round((metric_worst->>'severity')::numeric,2),round(last_worse_severity,2),
  last_notified_at>now()-interval '1 minute'
 from t153_failures where route in ('/fast-5xx','/fast-worse') order by route collate "C"$$,
 $$values ('/fast-5xx',50,4.17::numeric,4.17::numeric,true),('/fast-worse',24,2.00::numeric,2.00::numeric,true)$$,
 '빠른 4xx 사건 위 5xx 급증(창 키 없는 기본 신호)과 같은 창 4xx 2배는 심각도를 견주어 metric_worst를 바꾸고 더 나빠짐을 낸다');

select * from finish();
rollback;
