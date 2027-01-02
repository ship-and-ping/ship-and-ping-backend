begin;
-- V2-T15: 새 판정 규칙의 경계. 시간을 흘리는 시험은 alert_accuracy.sql에 있다.
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();
insert into auth.users(id) values ('00000000-0000-0000-0000-000000020150');
insert into apps(id,owner_id,name) select id,id,'accuracy rules' from auth.users;
insert into app_versions(app_id,version,first_seen_at,last_seen_at) select id,'v1',now()-interval '8 days',now() from apps;
create function pg_temp.feature(r text) returns void language sql as $$
 insert into features(app_id,kind,method,route,name) select id,'auto','GET',r,r from apps where name='accuracy rules' $$;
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
select pg_temp.feature('/mixed-old');
select pg_temp.stats('/mixed-old',1,1,20,15),pg_temp.stats('/mixed-old',1,1,20,0,'v2');
select is((select version from failing where route='/mixed-old'),'v1','새 버전이 정상이면 실패하는 옛 버전을 적는다');
select pg_temp.stats('/mixed',1,1,10,0),pg_temp.stats('/mixed',1,1,20,15,'v2');
select is((select version from failing where route='/mixed'),'v2','섞인 칸에서는 나중에 나온 버전을 적는다');
select evaluate_all();
select is((select count(*) from incidents i join features f on f.id=i.feature_id where i.kind='failure'
 and f.route in ('/fast','/low','/one','/one-plain','/ended','/mixed','/mixed-old')),7::bigint,'기준을 넘은 일곱 기능만 연다');
select is((select count(*) from incidents where kind='failure'),7::bigint,'다른 기능은 열지 않는다');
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

-- 8) 브라우저 기록의 경계. 날마다 여섯 시간 앞에 기록이 있고, full에 든 날만 같은 시각 15분이 채워져 있다.
insert into auth.users(id) select ('00000000-0000-0000-0000-00000002016'||n)::uuid from generate_series(1,7) n;
insert into auth.users(id) values ('00000000-0000-0000-0000-000000020168');
insert into apps(id,owner_id,name) select id,id,'browser' from auth.users where id::text like '%2016_';
create function pg_temp.browser(n int,days int[],filled int[],before int,today boolean default true) returns boolean language plpgsql as $$
declare a uuid:=('00000000-0000-0000-0000-00000002016'||n)::uuid; m timestamptz:=date_trunc('minute',now());
begin
 insert into server_minutes(app_id,bucket,last_received,version) select a,b,b,'v1' from (
  select m-interval '15 minutes' b where today
  union select m-d*interval '1 day'-interval '6 hours'-g*interval '1 minute' from unnest(days) d,generate_series(1,before) g
  union select m-d*interval '1 day' from unnest(days) d
  union select m-d*interval '1 day'-g*interval '1 minute' from unnest(filled) d,generate_series(0,10) g) x;
 return private.usual_server_hour(a);
end $$;
select is(pg_temp.browser(1,'{1,2,3,4,5}','{1,2,4,5}',3),true,'닷새 가운데 나흘이 채워져 있었으면 멈춤이다');
select is(pg_temp.browser(2,'{1,2,3,4,5}','{1,2,4}',3),false,'닷새 가운데 사흘이면 멈춤으로 보지 않는다');
select is(pg_temp.browser(3,'{1,4,5}','{1,4,5}',3),true,'기록이 하나도 없던 이틀은 쉬는 날로 보고 세지 않는다');
-- 오늘 30분 기록이 왔다. 이틀은 세 번만 들렀다.
insert into server_minutes(app_id,bucket,last_received,version) select '00000000-0000-0000-0000-000000020168',b,b,'v1' from generate_series(date_trunc('minute',now())-interval '50 minutes',date_trunc('minute',now())-interval '16 minutes',interval '1 minute') b;
select is(pg_temp.browser(8,'{1,2,3,4,5}','{1,4,5}',2),true,'몇 번만 들른 날도 쉬는 날로 보고 세지 않는다');
select is(pg_temp.browser(4,'{1,2}','{}',5),true,'지난 기록이 사흘이 안 되면 전처럼 본다');
select is(pg_temp.browser(5,'{1,2,3,4}','{}',3),false,'같은 시각에 하루 한 번만 오던 앱의 조용함은 멈춤이 아니다');
select is(pg_temp.browser(6,'{1,2,3,4}','{}',0),true,'지난 기록이 10분이 안 되면 전처럼 본다');
select is(pg_temp.browser(7,'{1,2,3,4}','{}',3,false),true,'하루 넘게 아무 기록이 없으면 전처럼 본다');

-- 9) 평소 실패 비율과 낮은 비율 규칙의 나머지 경계
create function pg_temp.added(r text) returns text language sql as $$
 select string_agg(p.metric->>'failure_rule',',') from private.persistent_failures('00000000-0000-0000-0000-000000020150') p join features f on f.id=p.feature_id where f.route=r $$;
create function pg_temp.incident(r text,opened interval,closed interval,rule text) returns void language sql as $$
 insert into incidents(app_id,feature_id,kind,status,opened_at,closed_at,opened_version,metric_at_open,metric_worst)
 select app_id,id,'failure',case when closed is null then 'open' else 'resolved' end,now()-opened,now()-closed,'v1',m,m
 from features cross join lateral (select jsonb_strip_nulls(jsonb_build_object('source','client','failure_rule',rule,'severity',0.06,'failures',30,'total',500)) m) x where route=r $$;
select pg_temp.feature(r) from unnest(array['/usual-15','/usual-15-double','/outage','/outage-unknown','/kept','/not-open','/long','/ratio-open','/severity','/edge','/open-few','/open-less']) r;
select pg_temp.stats(r,300,300,1000,150) from unnest(array['/usual-15','/usual-15-double']) r;
select pg_temp.stats('/usual-15',1,2,100,22),pg_temp.stats('/usual-15-double',1,2,100,31);
select is(pg_temp.added('/usual-15'),null,'평소 15%이던 기능의 22%는 평소의 두 배가 안 되어 열지 않는다');
select is(pg_temp.added('/usual-15-double'),'fast_ratio','평소 15%이던 기능의 31%는 두 배가 넘어 연다');
select pg_temp.stats(r,300,300,1000,0),pg_temp.stats(r,200,230,100,100),pg_temp.stats(r,1,5,100,6) from unnest(array['/outage','/outage-unknown']) r;
-- 사건은 실패가 시작되고 30분쯤 뒤에 열렸다.
select pg_temp.incident('/outage',interval '1125 minutes',interval '990 minutes',null);
select is(pg_temp.added('/outage'),'sustained_low','지난 장애 구간의 실패는 평소 값에 넣지 않는다');
select is(pg_temp.added('/outage-unknown'),null,'사건으로 남지 않은 실패는 평소 값에 들어간다');
select pg_temp.stats(r,300,300,1000,0),pg_temp.stats(r,1,4,100,6) from unnest(array['/kept','/not-open','/ratio-open']) r;
select pg_temp.incident('/kept',interval '40 minutes',null,'sustained_low'),pg_temp.incident('/ratio-open',interval '40 minutes',null,null);
select is(pg_temp.added('/not-open'),null,'실패한 칸이 네 개면 새로 열지 않는다');
select is(pg_temp.added('/kept'),'sustained_low','이미 연 낮은 비율 문제는 실패한 칸이 네 개여도 이어진다');
select is(pg_temp.added('/ratio-open'),'sustained_low','20%로 연 문제는 실패가 그 아래로 줄어도 이어진다');
select pg_temp.stats('/long',300,300,1000,0),pg_temp.stats('/long',1,40,100,6),pg_temp.incident('/long',interval '195 minutes',null,'sustained_low');
select pg_temp.stats('/open-few',300,300,1000,0),pg_temp.stats('/open-few',1,5,10,1),pg_temp.stats('/open-less',300,300,1000,0),pg_temp.stats('/open-less',1,4,10,1);
select pg_temp.incident(r,interval '40 minutes',null,null) from unnest(array['/open-few','/open-less']) r;
select is(pg_temp.added('/open-few'),'sustained_low','이미 연 문제는 30분에 다섯 건만 실패해도 이어진다');
select is(pg_temp.added('/open-less'),null,'이미 연 문제도 실패가 다섯 건이 안 되면 잦아든 것으로 본다');
select is(pg_temp.added('/long'),'sustained_low','문제가 이어지는 동안의 실패는 평소 값에 섞이지 않는다');
select pg_temp.stats('/severity',1,2,20,18);
select is((select severity from private.persistent_failures('00000000-0000-0000-0000-000000020150') p join features f on f.id=p.feature_id where f.route='/severity'),0.5,'심각도는 0.5를 넘지 않는다');
select is((select private.overflow_feature('00000000-0000-0000-0000-000000020150') is not null),true,'기타 묶음을 만든다');
select pg_temp.stats('*',300,300,1000,0),pg_temp.stats('*',1,5,100,6);
select is(pg_temp.added('*'),null,'여러 주소를 묶은 기타에는 새 실패 규칙을 쓰지 않는다');

-- 10) 미루는 조건의 경계. 판정 시각이 중요한 것은 시계를 바꿔 끼운 사본으로 잰다.
create function pg_temp.sample(r text,n int,age interval) returns void language sql as $$
 insert into error_samples(app_id,feature_id,version,at,http_status,message) select app_id,id,'v1',now()-age,500,'E' from features cross join generate_series(1,n) where route=r $$;
create function pg_temp.held(r text,signal_kind text,metric jsonb) returns boolean language sql as $$
 select private.hold_opening(f.app_id,f.id,signal_kind,metric) from features f where f.route=r $$;
select pg_temp.feature(r) from unnest(array['/still','/burst','/full','/stopped','/two-buckets','/reopen-new','/reopen-old','/reopen-full']) r;
select pg_temp.latest(r,array[true,true,true,true,true]) from unnest(array['/still','/burst','/full','/stopped','/two-buckets']) r;
select pg_temp.sample('/still',1,interval '119 seconds'),pg_temp.sample('/still',1,interval '3 minutes'),
 pg_temp.sample('/burst',19,interval '1 minute'),pg_temp.sample('/burst',1,interval '11 minutes'),pg_temp.sample('/full',20,interval '1 minute'),
 pg_temp.sample('/stopped',1,interval '5 minutes'),pg_temp.sample('/stopped',1,interval '121 seconds');
select pg_temp.stats('/two-buckets',0,1,20,4);
select is(pg_temp.held('/still','failure','{"failures":10}'),false,'마지막 묶음이 정상이어도 오류가 3분째 오고 있으면 미루지 않는다');
select is(pg_temp.held('/burst','failure','{"failures":10}'),true,'방금 1분 몰렸다가 그친 오류는 미룬다');
select is(pg_temp.held('/full','failure','{"failures":30}'),false,'표본이 가득 차 언제부터인지 모르면 미루지 않는다');
select is(pg_temp.held('/stopped','failure','{"failures":10,"failure_rule":"sustained_low"}'),false,'낮은 비율이 오래 이어진 실패는 마지막 다섯 건이 정상이어도 미루지 않는다');
select is(pg_temp.held('/stopped','failure','{"failures":10}'),true,'2분 동안 오류가 없고 마지막 다섯 건이 정상이면 미룬다');
select is(pg_temp.held('/two-buckets','failure','{"failures":10}'),false,'두 칸 내리 20%를 넘으면 마지막 묶음이 정상이어도 미루지 않는다');
select pg_temp.incident(r,interval '50 minutes',interval '30 minutes',null) from unnest(array['/reopen-new','/reopen-old','/reopen-full']) r;
select pg_temp.sample('/reopen-new',19,interval '2 minutes 59 seconds'),pg_temp.sample('/reopen-old',19,interval '3 minutes'),pg_temp.sample('/reopen-full',20,interval '1 minute');
select is(pg_temp.held('/reopen-new','failure','{"failures":19}'),true,'닫힌 뒤 첫 오류가 3분이 안 됐으면 미룬다');
select is(pg_temp.held('/reopen-old','failure','{"failures":19}'),false,'닫힌 뒤 첫 오류가 3분이 됐으면 연다');
select is(pg_temp.held('/reopen-full','failure','{"failures":20}'),false,'표본이 가득 차 첫 오류를 모르면 미루지 않는다');

create function private.rules_now() returns timestamptz language sql stable as $$ select current_setting('accuracy.rules_now')::timestamptz $$;
do $$ declare f text; begin
 foreach f in array array['private.hold_opening(uuid,uuid,text,jsonb)','private.persistent_failures(uuid)'] loop
  execute replace(pg_get_functiondef(f::regprocedure),'now()','private.rules_now()');
 end loop; end $$;
-- 지금 칸이 시작되고 얼마나 지났는지 정한다.
create function pg_temp.into_bucket(age interval) returns text language sql as $$
 select set_config('accuracy.rules_now',(date_bin('5 minutes',now(),'epoch')+age)::text,true) $$;
create function pg_temp.speed(r text,g int,quick int,slow int) returns void language sql as $$
 with b as (select app_id,id,date_bin('5 minutes',now(),'epoch')-g*interval '5 minutes' bucket,
   array[0,quick,0,0,0,slow]||array_fill(0,array[10]) hist from features where route=r
 ), s as (insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,duration_sum_ms,hist)
  select app_id,id,'v1',bucket,quick+slow,0,0,quick*100+slow*1000,hist from b)
 insert into private.evaluation_buckets(app_id,feature_id,version,bucket,success_hist,min_ms,max_ms,result_count,slow_count,threshold_ms,duration_counts)
 select app_id,id,'v1',bucket,hist,case when quick>0 then 100 else 1000 end,case when slow>0 then 1000 else 100 end,quick+slow,0,5000,
  jsonb_strip_nulls(jsonb_build_object('100',nullif(quick,0),'1000',nullif(slow,0))) from b $$;
select pg_temp.feature(r) from unnest(array['/s-after-ok','/s-after-slow','/s-mixed','/s-mixed-slow','/s-two','/s-one']) r;
select pg_temp.speed('/s-after-ok',1,20,0),pg_temp.speed('/s-after-slow',1,0,20),
 pg_temp.speed('/s-mixed',1,10,10),pg_temp.speed('/s-mixed',2,20,0),pg_temp.speed('/s-mixed-slow',1,10,10),pg_temp.speed('/s-mixed-slow',2,0,20),
 pg_temp.speed('/s-two',0,2,18),pg_temp.speed('/s-two',1,2,18),pg_temp.speed('/s-one',0,2,18),pg_temp.speed('/s-one',1,20,0);
select pg_temp.latest(r,array[true,true,true,true,true]) from unnest(array['/s-two','/s-one']) r;
create function pg_temp.slow_held(r text,rule text default 'relative') returns boolean language sql as $$
 select pg_temp.held(r,'slow',jsonb_build_object('slow_rule',rule,'baseline_p95',150)) $$;
select pg_temp.into_bucket(interval '1 minute 59 seconds');
select is(pg_temp.slow_held('/s-after-ok'),true,'앞 칸이 정상이고 새 칸이 2분이 안 됐으면 미룬다');
select is(pg_temp.slow_held('/s-after-slow'),false,'앞 칸이 통째로 느렸으면 미루지 않는다');
select is(pg_temp.slow_held('/s-mixed'),true,'앞 칸 중간부터 느려졌고 그 앞이 정상이면 미룬다');
select is(pg_temp.slow_held('/s-mixed-slow'),false,'그 앞 칸부터 느렸으면 미루지 않는다');
select is(pg_temp.slow_held('/s-after-ok','absolute'),false,'정한 한도를 넘은 느림은 미루지 않는다');
select is(pg_temp.slow_held('/s-after-ok',null),false,'임시 기준의 느림은 미루지 않는다');
select pg_temp.into_bucket(interval '2 minutes');
select is(pg_temp.slow_held('/s-after-ok'),false,'새 칸이 2분이 되면 연다');
select is(pg_temp.slow_held('/s-one'),true,'마지막 다섯 건이 정상이고 느린 칸이 하나면 미룬다');
select is(pg_temp.slow_held('/s-two'),false,'두 칸 내리 대부분 느리면 마지막 묶음이 정상이어도 미루지 않는다');
select pg_temp.stats('/edge',0,0,20,8),pg_temp.into_bucket(interval '2 minutes 59 seconds');
select is(pg_temp.added('/edge'),null,'실패한 칸이 하나이고 3분이 안 됐으면 빠르게 열지 않는다');
select pg_temp.into_bucket(interval '3 minutes');
select is(pg_temp.added('/edge'),'fast_ratio','실패한 칸이 하나여도 3분이 되면 연다');

-- 11) 같은 버전에서 돌아온 문제를 닫는 시간. 버전이 하나뿐인 앱으로 잰다.
insert into auth.users(id) values ('00000000-0000-0000-0000-000000020171'),('00000000-0000-0000-0000-000000020172');
insert into apps(id,owner_id,name) select id,id,'recover' from auth.users where id::text like '%2017_';
insert into app_versions(app_id,version,first_seen_at,last_seen_at) values
 ('00000000-0000-0000-0000-000000020171','v1',now()-interval '8 days',now()),
 ('00000000-0000-0000-0000-000000020172','v1',now()-interval '8 days',now()),
 ('00000000-0000-0000-0000-000000020172','v2',now()-interval '1 hour',now()),
 ('00000000-0000-0000-0000-000000020172','v3',now()-interval '10 minutes',now()-interval '1 second');
insert into features(app_id,kind,method,route,name) select '00000000-0000-0000-0000-000000020171','auto','GET',r,r from unnest(array['/first','/again','/long-ago','/released']) r;
insert into features(app_id,kind,method,route,name) select '00000000-0000-0000-0000-000000020172','auto','GET',r,r from unnest(array['/canary','/rollback','/gone','/next','/next-mixed','/next-few','/next-slow','/canary-slow','/canary-busy','/canary-errors','/low-usual-back','/low-few','/low-enough','/low-same','/low-better']) r;
select pg_temp.stats(r,1,2,20,0),pg_temp.incident(r,interval '90 minutes',null,null) from unnest(array['/first','/again','/long-ago','/released']) r;
insert into private.latest_results(app_id,feature_id,version,received_at,position,ms,success)
 select app_id,id,'v1',now()-interval '1 minute',n,100,true from features cross join generate_series(1,20) n where app_id='00000000-0000-0000-0000-000000020171';
select pg_temp.incident('/again',interval '5 hours',interval '4 hours 29 minutes',null),pg_temp.incident('/long-ago',interval '5 hours',interval '4 hours 31 minutes',null),
 pg_temp.incident('/released',interval '5 hours',interval '2 hours',null);
update incidents set metric_worst=metric_worst||'{"resolution":"recovered"}' where status='resolved' and feature_id in (select id from features where route in ('/again','/long-ago'));
create function pg_temp.closes(r text,healthy interval) returns boolean language sql as $$
 select private.same_version_recovery(jsonb_populate_record(i,jsonb_build_object('below_since',now()-healthy))) is not null
 from incidents i join features f on f.id=i.feature_id where f.route=r and i.status='open' $$;
select is(pg_temp.closes('/first',interval '9 minutes 59 seconds'),false,'처음 열린 문제는 10분이 되기 전에 닫지 않는다');
select is(pg_temp.closes('/first',interval '10 minutes'),true,'처음 열린 문제는 10분 정상이면 닫는다');
select is(pg_temp.closes('/again',interval '59 minutes'),false,'세 시간 안에 되풀이된 문제는 59분에 닫지 않는다');
select is(pg_temp.closes('/again',interval '60 minutes'),true,'세 시간 안에 되풀이된 문제는 60분 정상이면 닫는다');
select is(pg_temp.closes('/long-ago',interval '10 minutes'),true,'세 시간이 넘은 회복은 되풀이로 보지 않는다');
select is(pg_temp.closes('/released',interval '10 minutes'),true,'새 버전으로 닫힌 앞 문제는 되풀이로 보지 않는다');

-- 12) 다른 버전의 성공으로 닫는 조건
create function pg_temp.results(r text,v text,good boolean,age interval) returns void language sql as $$
 insert into private.latest_results(app_id,feature_id,version,received_at,position,ms,success)
 select app_id,id,v,now()-age,n,100,good from features cross join generate_series(1,5) n where route=r $$;
create function pg_temp.streak(r text,rule text,problem text default 'failure',usual numeric default null) returns int language sql as $$
 select p.consecutive_successes from features f cross join lateral private.verification_progress(jsonb_populate_record(null::incidents,jsonb_build_object(
  'id',gen_random_uuid(),'app_id',f.app_id,'feature_id',f.id,'kind',problem,'status','open','opened_at',now()-interval '30 minutes','opened_version',case when rule is null then 'v2' else 'v1' end,
  'metric_at_open',jsonb_strip_nulls(jsonb_build_object('source','client','severity',0.06,'failure_rule',rule,'usual_failure_rate',usual,'baseline_p50',100,'baseline_p95',150,'slow_rule',case problem when 'slow' then 'relative' end))))) p where f.route=r $$;
select pg_temp.results(r,'v1',true,interval '6 minutes') from unnest(array['/canary','/rollback']) r;
select pg_temp.results('/canary','v1',true,interval '1 minute'),pg_temp.results('/canary','v2',false,interval '4 minutes 59 seconds'),
 pg_temp.results('/rollback','v1',true,interval '1 minute'),pg_temp.results('/rollback','v2',false,interval '5 minutes 1 second'),
 pg_temp.results('/next','v3',true,interval '1 minute'),pg_temp.results('/next','v2',false,interval '2 minutes');
select is(pg_temp.streak('/canary',null),0,'문제 버전의 실패가 5분 안에 왔으면 옛 버전의 성공으로 닫지 않는다');
select is(pg_temp.streak('/rollback',null),5,'문제 버전의 실패가 5분 넘게 없으면 되돌린 것으로 본다');
select pg_temp.results('/gone','v2',false,interval '2 minutes'),pg_temp.results('/gone','v1',true,interval '1 minute');
select is(pg_temp.streak('/gone',null),5,'두 버전의 기록이 겹치지 않으면 옛 버전의 성공 다섯 건으로 바로 닫는다');
select is(pg_temp.streak('/next',null),5,'더 나중에 나온 버전은 전처럼 성공 다섯 건으로 본다');
-- 느린 새 버전과 정상인 옛 버전
select pg_temp.results('/canary-slow','v1',true,interval '6 minutes'),pg_temp.results('/canary-slow','v1',true,interval '1 minute'),pg_temp.results('/canary-slow','v2',true,interval '4 minutes');
update private.latest_results set ms=5000 where version='v2' and feature_id=(select id from features where route='/canary-slow');
select is(pg_temp.streak('/canary-slow',null,'slow'),0,'문제 버전의 느린 결과가 5분 안에 왔으면 옛 버전의 성공으로 닫지 않는다');
-- 옛 버전이 바빠 최근 결과가 마지막 1분뿐이고 그동안 새 버전 결과가 없다.
select pg_temp.results('/canary-busy','v1',true,interval '1 minute'),pg_temp.results('/canary-busy','v2',false,interval '2 minutes');
select pg_temp.stats('/canary-busy',4,4,90,0,'v1'),pg_temp.stats('/canary-busy',1,1,10,10,'v2');
select is(pg_temp.streak('/canary-busy',null),0,'최근 결과가 겹치지 않아도 5분 칸이 겹치면 함께 도는 것으로 본다');
-- 새 버전이 바빠 최근 결과에는 성공만 남고 오류 표본에만 실패가 있다.
select pg_temp.results('/canary-errors','v1',true,interval '1 minute'),pg_temp.results('/canary-errors','v2',true,interval '30 seconds');
insert into error_samples(app_id,feature_id,version,at,http_status,message) select app_id,id,'v2',now()-interval '4 minutes',500,'E' from features where route='/canary-errors';
select is(pg_temp.streak('/canary-errors',null),0,'최근 결과가 모두 성공이어도 5분 안의 오류 표본이 있으면 닫지 않는다');
select pg_temp.results('/low-usual-back','v2',true,interval '1 minute'),pg_temp.stats('/low-usual-back',1,1,1000,22,'v2');
select is(pg_temp.streak('/low-usual-back','sustained_low'),0,'평소 비율을 모르면 연 비율의 4분의 1까지 내려와야 한다');
select is(pg_temp.streak('/low-usual-back','sustained_low','failure',0.02),5,'평소 실패하던 비율로 돌아왔으면 닫는다');
-- 더 나중에 나온 버전이 성공해도 문제 버전이 아직 기준을 넘기는 중이면 닫자마자 다시 열린다.
select pg_temp.results(r,'v3',true,interval '6 minutes'),pg_temp.results(r,'v3',true,interval '1 minute'),pg_temp.results(r,'v2',r='/next-slow',interval '2 minutes')
 from unnest(array['/next-mixed','/next-few','/next-slow']) r;
update private.latest_results set ms=5000 where version='v2' and feature_id=(select id from features where route='/next-slow');
select pg_temp.stats('/next-mixed',1,1,10,10,'v2'),pg_temp.stats('/next-mixed',1,1,40,0,'v3'),pg_temp.stats('/next-few',1,1,10,10,'v2'),pg_temp.stats('/next-few',1,1,41,0,'v3'),
 pg_temp.stats('/next-slow',1,1,20,0,'v2'),pg_temp.stats('/next-slow',1,1,20,0,'v3');
select is(pg_temp.streak('/next-mixed',null),0,'새 버전이 성공해도 함께 도는 문제 버전이 아직 20%를 넘기면 닫지 않는다');
select is(pg_temp.streak('/next-few',null),5,'문제 버전의 실패가 20%보다 적게 남았으면 새 버전의 성공으로 닫는다');
select is(pg_temp.streak('/next-slow',null,'slow'),0,'느린 문제 버전이 아직 절반이면 새 버전의 성공으로 닫지 않는다');
select pg_temp.results(r,'v2',true,interval '1 minute') from unnest(array['/low-few','/low-enough','/low-same','/low-better']) r;
select pg_temp.stats('/low-few',1,1,199,0,'v2'),pg_temp.stats('/low-enough',1,1,200,0,'v2'),pg_temp.stats('/low-same',1,1,200,4,'v2'),pg_temp.stats('/low-better',1,1,200,3,'v2');
select is(pg_temp.streak('/low-few','sustained_low'),0,'요청이 모자라면 낮은 비율 문제가 고쳐졌다고 보지 않는다');
select is(pg_temp.streak('/low-enough','sustained_low'),5,'충분한 요청이 모두 성공하면 고쳐졌다고 본다');
select is(pg_temp.streak('/low-same','sustained_low'),0,'새 버전의 비율이 연 비율의 4분의 1을 넘으면 닫지 않는다');
select is(pg_temp.streak('/low-better','sustained_low'),5,'새 버전의 비율이 연 비율의 4분의 1이면 닫는다');

select ok(not has_function_privilege(r,f,'execute'),r||' cannot execute '||f) from unnest(array['anon','authenticated','service_role']) r
 cross join unnest(array['private.persistent_failures(uuid)','private.hold_opening(uuid,uuid,text,jsonb)','private.signals_before_accuracy(uuid)','private.signals_for(uuid)']) f;
select * from finish();
rollback;
