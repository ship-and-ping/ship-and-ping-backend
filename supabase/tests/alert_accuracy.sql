-- V2-T15: 진짜 문제와 헛알림을 가려내는지 시나리오로 잰다.
-- 기록은 실제 수집 함수 ingest_batch로 넣고 매분 실제 판정 함수 evaluate_app과 evaluate_silence를 부른다.
-- 시간을 흘리려고 함수 정의에서 시계만 바꿔 끼운다. 규칙은 옮겨 적지 않으며 이 트랜잭션이 끝나면 모두 되돌아간다.
-- 표는 fixtures/alert_accuracy_scenarios.inc에 있고 결과는 WARNING으로 찍는다.
-- 평소에는 씨앗값 하나로 모든 상황을 돌린다. 여러 씨앗값을 돌리거나 한 상황만 볼 때는 값을 정한 파일에서 이 파일을 부른다.
--   \set seed_from 2
--   \set seed_to 2
--   \ir alert_accuracy.sql
\if :{?seed_from}
\else
 \set seed_from 1
 \set seed_to 1
\endif
\if :{?only}
\else
 \set only ''
\endif
\if :{?reveal_check}
\else
 \set reveal_check false
\endif
\if :{?final}
\else
 \set final false
\endif
-- 재생이 이 시간을 넘기면 느린 상황의 이름을 남기고 실패한다.
\if :{?budget_s}
\else
 \set budget_s 240
\endif
begin;
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
-- 어느 문장도 끝없이 돌지 않는다. 재생은 budget_s를 넘기면 느린 상황의 이름을 찍고 멈춘다.
select set_config('statement_timeout',(:budget_s+60)||'s',true);
set local timezone='UTC';
-- 판정을 수천 번 부르는 동안 작은 표를 매번 통째로 읽는다. 결과는 같고 시험 시간만 줄인다. 판정 속도는 evaluate_load.sql이 잰다.
set local enable_seqscan=off;
set local jit=off;
set local client_min_messages=warning;
select no_plan();
\ir fixtures/alert_accuracy_scenarios.inc
-- 마지막 확인용은 규칙이 다 정해진 뒤 final을 켠 실행에서 한 번만 잰다.
\if :final
 \ir fixtures/alert_accuracy_final.inc
\endif
-- only를 채우면 그 상황만 돌린다. 시간을 재거나 한 상황을 들여다볼 때 쓴다.
delete from scenarios where :'only'<>'' and id<>all(string_to_array(:'only',','));
create temp table phases(name text,at timestamptz default pg_catalog.clock_timestamp());
insert into phases(name) values ('시작');
create function pg_temp.phase(label text) returns void language plpgsql as $$
begin
 raise warning '단계 %: % ms',label,(select round(extract(epoch from pg_catalog.clock_timestamp()-max(at))*1000) from phases);
 insert into phases values(label,pg_catalog.clock_timestamp());
end $$;

-- 시계 바꿔 끼우기 ------------------------------------------------------------
create temp table anchor as select timestamptz '2026-11-10 12:35:00+00' t0;
-- 시각을 글자 그대로 적은 함수를 매번 다시 만든다. 설정값을 읽는 함수로 두면 줄마다 글자를 시각으로 바꾸느라 느리다.
create function pg_temp.set_clock(t timestamptz) returns void language plpgsql as $$
begin
 execute format('create or replace function private.accuracy_now() returns timestamptz language sql stable parallel safe as %L',
  format('select %L::timestamptz',t));
end $$;
select pg_temp.set_clock(t0-interval '2 minutes') from anchor;
create function pg_temp.swap(body text) returns text language sql immutable as $$
 select regexp_replace(body,'\m(now|clock_timestamp|statement_timestamp|transaction_timestamp)\(\)','private.accuracy_now()','g')
$$;
create temp table swapped as
 select p.oid,pg_get_functiondef(p.oid) original from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname in ('public','private') and p.prokind='f' and p.proname<>'accuracy_now'
  and not exists(select from pg_depend d where d.objid=p.oid and d.deptype='e')
  and pg_temp.swap(pg_get_functiondef(p.oid))<>pg_get_functiondef(p.oid);
do $$
declare r record;
begin
 for r in select * from swapped loop execute pg_temp.swap(r.original); end loop;
 for r in select d.adrelid::regclass tab,a.attname col,pg_get_expr(d.adbin,d.adrelid) expr
  from pg_attrdef d join pg_attribute a on a.attrelid=d.adrelid and a.attnum=d.adnum
  join pg_class c on c.oid=d.adrelid join pg_namespace n on n.oid=c.relnamespace
  where n.nspname in ('public','private') and a.attgenerated='' and pg_temp.swap(pg_get_expr(d.adbin,d.adrelid))<>pg_get_expr(d.adbin,d.adrelid) loop
  execute format('alter table %s alter column %I set default %s',r.tab,r.col,pg_temp.swap(r.expr));
 end loop;
end $$;
select ok((select count(*)>20 and bool_and(pg_get_functiondef(oid)=pg_temp.swap(original)) from swapped),
 '판정 함수는 시계만 바뀌고 나머지 정의는 그대로다');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'
 and p.proname in ('evaluate_app','evaluate_silence','ingest_batch') and p.prosrc ~ '\m(now|clock_timestamp)\(\)'),0::bigint,
 '판정과 수집에 바뀌지 않은 시계가 없다');

select pg_temp.phase('시계 바꾸기');

-- 기록 만들기 ----------------------------------------------------------------
-- 같은 글자에는 늘 같은 수가 나오는 0 이상 1 미만의 수. 시나리오와 씨앗값이 같으면 결과도 같다.
create function pg_temp.u(k text) returns float8 language sql immutable as $$
 select (hashtextextended(k,15) & 2147483647)/2147483648.0 $$;
-- 멈춤처럼 앱 전체에 걸린 상황은 앱을 따로 쓴다. 나머지는 여덟 상황씩 한 앱의 기능으로 묶는다.
-- 판정은 앱마다 한 번이라 상황마다 앱을 두면 부르는 횟수만 늘어난다.
create temp table runs as
 select row_number() over(order by sid,seed)::int n,x.*,
  -- 응답 멈춤 판정은 1분에 30건이 넘는 기능에서만 결과를 낸다. 그보다 적은 기능의 초 단위 기록은 시간만 쓰므로 뺀다.
  (select max(v) from (select s.rpm v from scenarios s where s.id=sid union all select g.rpm from segments g where g.sid=x.sid) y)*rate>=25 busy,
  md5('accuracy app '||seed||case when shared then 'shared '||(row_number() over(partition by seed,shared order by end_min,sid)-1)/8 when same_deploy then 'deploy '||schedule else sid end)::uuid app,
  md5('accuracy feature '||sid||seed)::uuid feature
 from (
  select s.id sid,seed,s.end_min,d.schedule,
   -- 같은 때 같은 버전을 배포하는 상황은 한 앱의 여러 기능으로 둔다.
   d.schedule is not null and s.beat and s.days>0 and not exists(select from segments g where g.sid=s.id and (g.down or g.spare_kind='version')) same_deploy,
   s.beat and s.days>0 and not exists(select from deploys d where d.sid=s.id) and not exists(select from segments g where g.sid=s.id and (g.down or g.spare_kind='version')) shared,
   (floor(pg_temp.u(coalesce(d.schedule,s.id)||'start')*5)::int+seed)%5 shift,        -- 시작을 0분에서 4분 늦춘다. 씨앗값 다섯 개면 다섯 자리를 모두 지난다
   0.8+0.45*pg_temp.u(s.id||seed||'rate') rate,                  -- 요청 수 0.8배에서 1.25배
   0.85+0.35*pg_temp.u(s.id||seed||'speed') speed                -- 지연 크기 0.85배에서 1.2배
  from scenarios s cross join generate_series(:seed_from,:seed_to) seed
  cross join lateral (select string_agg(at||version,' ' order by at) schedule from deploys where sid=s.id) d
 ) x;
create unique index on runs(n);
-- 앱 절반쯤은 대기 시간을 재는 연결 코드다.
create temp table sim_apps as
 select app,encode(sha256(convert_to('accuracy '||app,'UTF8')),'hex') key_hash,hashtext(app::text)%2=0 queue,bool_and(s.beat) beat,min(s.days) days,
  max(r.end_min+r.shift) last_m,min(r.shift) shift,row_number() over(order by app)::int i
 from runs r join scenarios s on s.id=r.sid group by app,seed;

insert into auth.users(id) select app from sim_apps order by i;
insert into apps(id,owner_id,name) select app,app,'accuracy' from sim_apps order by i;
insert into app_keys(app_id,kind,prefix,key_hash) select app,case when beat then 'srv' else 'pub' end,'accuracy',key_hash from sim_apps;
insert into features(id,app_id,kind,method,route,feature_key,name,last_record_at)
 select feature,app,s.kind,case when s.kind='auto' then 'GET' end,case when s.kind='auto' then '/'||replace(r.sid,'_','-') end,
  case when s.kind='deep' then r.sid end,r.sid,t0-interval '2 minutes'
 from runs r join scenarios s on s.id=r.sid cross join anchor;
insert into app_versions(app_id,version,first_seen_at,last_seen_at)
 select app,'v1',t0-days*interval '1 day'-interval '5 minutes',t0-interval '2 minutes' from sim_apps cross join anchor;

-- 한 줄이 요청 하나다. outcome은 0 성공, 1 5xx, 2 404나 422, 3 401.
create temp table requests(n int,app uuid,m int,at timestamptz,version text,ms int,outcome int,err text,bin int,bucket timestamptz,part int not null default 1);
-- 분마다 다른 조건. 시작을 늦춘 만큼 구간을 민다.
create temp table minutes as
 select r.n,r.app,r.sid,r.seed,m,m-r.shift rel,
  coalesce(g.rpm,s.rpm)*r.rate*case when coalesce(g.down,false) or s.day_only and t0+m*interval '1 minute'>=date_trunc('day',t0)+interval '13 hours' then 0 else 1 end rpm,
  coalesce(g.ms+case when g.ms_to is null then 0 else (g.ms_to-g.ms)*(m-r.shift-g.f)/(g.t-g.f) end,s.ms)*r.speed ms,
  coalesce(g.fail,s.fail) fail,coalesce(g.c4,s.c4) c4,coalesce(g.c4x,0) c4x,g.first_fail,g.first_slow,g.f seg,
  coalesce(g.err,'TimeoutError') err,coalesce(g.down,false) down,s.tail,s.tail_x,s.ms*r.speed usual_ms,coalesce(g.spare_fail,s.fail) usual_fail,g.spare,g.spare_kind,
  coalesce((select d.version from deploys d where d.sid=r.sid and d.at<=m-r.shift order by d.at desc limit 1),'v1') version
 from runs r join scenarios s on s.id=r.sid cross join anchor
 cross join lateral generate_series(case when s.days=0 then r.shift else -60 end,s.end_min+r.shift) m
 left join segments g on g.sid=r.sid and m-r.shift>=g.f and m-r.shift<g.t;
create unique index on minutes(n,m);
-- 네 대 중 한 대가 고장 난 상황은 고장 난 서버의 묶음이 먼저(part 0), 정상인 서버들의 묶음이 나중에(part 1) 도착한다.
insert into requests(n,app,m,at,version,ms,outcome,err,part)
  select n,app,m,t0+(m+(i+pg_temp.u(k||'at'))/c)*interval '1 minute',case when spared and spare_kind='version' then 'v1' else version end,
  greatest(1,case when spared then usual_ms else ms end*(0.75+0.5*pg_temp.u(k||'ms'))*case when pg_temp.u(k||'tail')<tail then tail_x else 1 end
   *case when place<=first_slow then 15 else 1 end)::int,
  case when place<=first_fail or pg_temp.u(k||'fail')<case when spared then usual_fail else fail end then 1
   when pg_temp.u(k||'c4')<c4 then case when pg_temp.u(k||'c4x')<c4x then 3 else 2 end else 0 end,err,
  case when spare_kind='instance' and not spared then 0 else 1 end
 from (
  select x.*,coalesce(pg_temp.u(k||'spare')<spare,false) spared,row_number() over(partition by n,seg order by m,i) place from (
   select q.*,i,sid||seed||':'||m||':'||i k from (
    select *,(floor(rpm*(m+181)+pg_temp.u(sid||seed||'phase'))-floor(rpm*(m+180)+pg_temp.u(sid||seed||'phase')))::int c from minutes
   ) q cross join lateral generate_series(0,q.c-1) i
  ) x
 ) y cross join anchor;
-- 지난 며칠: 서버 앱은 세 시간마다, 드물게 쓰는 기능과 브라우저 앱은 시간마다 한 묶음이고 많아야 여섯 건이다.
-- 평소값에 필요한 30건보다 충분히 많다. 더 촘촘하면 평소값을 다시 계산하는 시간만 길어진다.
insert into requests(n,app,m,at,version,ms,outcome,err)
 select n,app,-181,t0-interval '60 minutes'-h*interval '1 hour'-(i*4+pg_temp.u(k||'at'))*interval '1 minute','v1',
  greatest(1,ms*(0.75+0.5*pg_temp.u(k||'ms'))*case when pg_temp.u(k||'tail')<tail then tail_x else 1 end)::int,
  case when pg_temp.u(k||'fail')<fail or outage and h between 24 and 35 then 1 when pg_temp.u(k||'c4')<c4 then 2 else 0 end,'TimeoutError'
 from (
  select r.n,r.app,s.*,h,i,r.sid||r.seed||':h'||h||':'||i k,
   -- 마지막 한 시간은 줄이지 않으므로, 장애 기록은 이레 가운데 열두 시간의 비중이 되도록 더 넣는다.
   case when s.outage and h between 24 and 35 then 14 else least(6,floor(s.rpm*60+pg_temp.u(r.sid||r.seed||':h'||h))) end c
  from runs r join scenarios s on s.id=r.sid cross join lateral generate_series(0,s.days*24-4,case when s.beat and s.rpm>=0.1 and not s.outage then 3 else 1 end) h cross join generate_series(0,13) i
 ) x cross join anchor
 where i<c and (not outage or h between 24 and 35 or h%3=0) and (not day_only or extract(hour from t0-interval '60 minutes'-h*interval '1 hour'-(i*4+1)*interval '1 minute') between 3 and 12)
  and (not weekday_only or extract(isodow from t0-interval '60 minutes'-h*interval '1 hour'-(i*4+1)*interval '1 minute')<6);
-- 분포 칸 번호는 수집 함수와 같은 경계로 한 번만 구한다.
update requests set bin=least(16,width_bucket(ms-1,(select private.duration_bounds(16)))+1),bucket=date_bin('5 minutes',at,timestamptz 'epoch');
create index on requests(app,m,version);
create index on requests(n,bucket);
analyze requests;
analyze minutes;
select pg_temp.phase('요청 만들기');

create function pg_temp.batch(target sim_apps,from_m int,to_m int,v text,beat boolean,p int default 1) returns jsonb language sql stable as $$
 with r as materialized (
  select q.*,f.kind,f.route,f.feature_key,x.busy,row_number() over(partition by q.n order by at)-1 pos
  from requests q join runs x on x.n=q.n join public.features f on f.id=x.feature
  where q.app=target.app and q.m between from_m and to_m and q.version=v and q.part=p
   and (to_m>=-2 or q.bucket>=(select t0-interval '30 minutes' from anchor))
 ), flow as (
  select n,bucket,jsonb_object_agg(sec,jsonb_build_array(c,0)) body from
   (select n,bucket,floor(extract(epoch from at))::bigint sec,count(*) c from r where kind='auto' and busy group by 1,2,3) x group by 1,2
 ), stats as (
  select b.n,b.bucket,jsonb_build_object('method','GET','route',max(b.route),'bucket',b.bucket,'total',count(*),
   'failures',count(*) filter(where outcome=1),'server_errors',count(*) filter(where outcome=1),
   'client_errors',count(*) filter(where outcome>1),'excluded_client_errors',count(*) filter(where outcome=3),
   'duration_sum_ms',sum(ms),'hist',to_jsonb(array[count(*) filter(where bin=1),count(*) filter(where bin=2),count(*) filter(where bin=3),count(*) filter(where bin=4),count(*) filter(where bin=5),count(*) filter(where bin=6),count(*) filter(where bin=7),count(*) filter(where bin=8),count(*) filter(where bin=9),count(*) filter(where bin=10),count(*) filter(where bin=11),count(*) filter(where bin=12),count(*) filter(where bin=13),count(*) filter(where bin=14),count(*) filter(where bin=15),count(*) filter(where bin=16)]::int[]),
   'timings',jsonb_agg(jsonb_build_array(pos,ms,case when outcome<2 then outcome=0 end,target.queue) order by pos))
   || case when to_m<-2 or not bool_and(b.busy) then '{}' else jsonb_build_object('flow',(select body from flow f where f.n=b.n and f.bucket=b.bucket)) end
   || case when target.queue then jsonb_build_object('queue_ms_sum',0,'queue_total_ms',sum(ms),'queue_count',count(*)) else '{}' end item
  from r b where b.kind='auto' group by b.n,b.bucket
 )
 select jsonb_build_object('batch_id',gen_random_uuid(),'app_version',v,
  'stats',coalesce((select jsonb_agg(item order by n,bucket) from stats),'[]'),
  'attempts',coalesce((select jsonb_agg(e order by at,o) from r cross join lateral (values
    (1,jsonb_build_object('type','attempt_start','feature_key',r.feature_key,'attempt_id',md5(r.n||r.at::text)::uuid,'ts',r.at)),
    (2,jsonb_build_object('type','attempt_result','feature_key',r.feature_key,'attempt_id',md5(r.n||r.at::text)::uuid,
      'ts',r.at+r.ms*interval '1 ms','source','server','result',case when outcome=1 then 'failure' else 'success' end))) a(o,e) where r.kind='deep'),'[]'),
  'error_samples',coalesce((select jsonb_agg(jsonb_build_object('method','GET','route',route,'at',at,
    'http_status',case outcome when 1 then 500 else 401 end,'message',case outcome when 1 then err end) order by at)
    from r where outcome in (1,3) and kind='auto'),'[]'))
  || case when beat then '{"platform":"server","resources":{"process_cpu_pct":10}}'::jsonb
   when target.beat then '{"platform":"server"}' else '{}' end
$$;

-- 30분보다 오래된 기록은 집계 표에 바로 넣는다. 수집 함수에 한꺼번에 넣으면 7일치를 넣는 데만 2분이 넘는다.
insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,excluded_client_errors,server_errors,duration_sum_ms,hist)
 select q.app,r.feature,'v1',bucket,count(*),count(*) filter(where outcome=1),count(*) filter(where outcome>1),
  count(*) filter(where outcome=3),count(*) filter(where outcome=1),sum(q.ms),
  array[count(*) filter(where bin=1),count(*) filter(where bin=2),count(*) filter(where bin=3),count(*) filter(where bin=4),count(*) filter(where bin=5),count(*) filter(where bin=6),count(*) filter(where bin=7),count(*) filter(where bin=8),count(*) filter(where bin=9),count(*) filter(where bin=10),count(*) filter(where bin=11),count(*) filter(where bin=12),count(*) filter(where bin=13),count(*) filter(where bin=14),count(*) filter(where bin=15),count(*) filter(where bin=16)]::int[]
 from requests q join runs r on r.n=q.n join scenarios s on s.id=r.sid cross join anchor where m<-2 and bucket<t0-interval '30 minutes' and s.kind='auto' group by 1,2,4;
insert into private.evaluation_buckets(app_id,feature_id,version,bucket,success_hist,min_ms,max_ms,result_count,slow_count,threshold_ms,duration_counts)
 select q.app,r.feature,'v1',bucket,array[count(*) filter(where bin=1 and outcome=0),count(*) filter(where bin=2 and outcome=0),count(*) filter(where bin=3 and outcome=0),count(*) filter(where bin=4 and outcome=0),count(*) filter(where bin=5 and outcome=0),count(*) filter(where bin=6 and outcome=0),count(*) filter(where bin=7 and outcome=0),count(*) filter(where bin=8 and outcome=0),count(*) filter(where bin=9 and outcome=0),count(*) filter(where bin=10 and outcome=0),count(*) filter(where bin=11 and outcome=0),count(*) filter(where bin=12 and outcome=0),count(*) filter(where bin=13 and outcome=0),count(*) filter(where bin=14 and outcome=0),count(*) filter(where bin=15 and outcome=0),count(*) filter(where bin=16 and outcome=0)]::int[],
  min(q.ms) filter(where outcome=0),max(q.ms) filter(where outcome=0),count(*) filter(where outcome<2),
  count(*) filter(where outcome=0 and q.ms>5000),5000,
  case when count(distinct q.ms) filter(where outcome=0)<=32 then coalesce((select jsonb_object_agg(x,n) from
   (select x,count(*) n from unnest(array_agg(q.ms) filter(where outcome=0)) x group by 1) c),'{}') end
 from requests q join runs r on r.n=q.n join scenarios s on s.id=r.sid cross join anchor where m<-2 and bucket<t0-interval '30 minutes' and s.kind='auto' group by 1,2,4;
insert into private.queue_success_5m(app_id,feature_id,version,bucket,n,sum_ms,lo,hi,hist,counts,slow_count,threshold_ms)
 select b.app_id,b.feature_id,b.version,b.bucket,c.n,c.total,b.min_ms,b.max_ms,b.success_hist,b.duration_counts,b.slow_count,5000
 from private.evaluation_buckets b join runs r on r.feature=b.feature_id join sim_apps a on a.app=b.app_id and a.queue cross join lateral
  (select count(*) n,sum(ms) total from requests q where q.n=r.n and q.m<-2 and q.bucket=b.bucket and q.outcome=0) c where c.n>0;
insert into attempts(app_id,feature_id,version,attempt_id,status,started_at,ended_at,duration_ms,source)
 select q.app,r.feature,'v1',gen_random_uuid(),case when outcome=1 then 'failure' else 'success' end,at,at+q.ms*interval '1 ms',q.ms,'server'
 from requests q join runs r on r.n=q.n join scenarios s on s.id=r.sid cross join anchor where m<-2 and bucket<t0-interval '30 minutes' and s.kind='deep';
-- 최근 30분은 실제 수집 함수로 넣는다.
select count(ingest_batch(key_hash,pg_temp.batch(a,-40,-3,'v1',false)))>0 history_loaded
 from sim_apps a where a.days>0 and exists(select from requests q where q.app=a.app and q.m between -40 and -3 and q.bucket>=(select t0-interval '30 minutes' from anchor));
select pg_temp.phase('지난 기록 수집');
update app_versions v set first_seen_at=t0-s.days*interval '1 day'-interval '5 minutes'
 from sim_apps s cross join anchor where v.app_id=s.app and s.days>0;
-- 한 번에 넣은 기록은 받은 시각이 하나로 몰린다. 요청이 있던 분마다, 서버 앱은 매분 받은 것으로 돌려놓는다.
delete from server_minutes where app_id in (select app from sim_apps);
insert into server_minutes(app_id,bucket,last_received,version,resources)
 select app,date_trunc('minute',at),max(at),'v1',null from requests where m<-2 group by 1,2;
insert into server_minutes(app_id,bucket,last_received,version,resources)
 select s.app,b,b+interval '20 seconds','v1','{"process_cpu_pct":10}' from sim_apps s cross join anchor
 cross join lateral (select t0-g*interval '1 minute' b from generate_series(3,s.days*1440) g where g<=180 or g%60=0) x
 where s.beat and s.days>0
 on conflict(app_id,bucket) do update set resources=excluded.resources;
-- 요청을 시간당 여섯 건으로 줄인 지난 기록은 바쁜 브라우저 앱을 실제보다 조용해 보이게 한다. 기록이 온 분은 줄이지 않는다.
insert into server_minutes(app_id,bucket,last_received,version,resources)
 select s.app,b,b+interval '20 seconds','v1',null from sim_apps s cross join anchor
 cross join lateral (select t0-g*interval '1 minute' b from generate_series(61,s.days*1440) g) x
 where not s.beat and s.days>0 and exists(select from runs r join scenarios c on c.id=r.sid where r.app=s.app and c.rpm>=1
  and (not c.day_only or extract(hour from b) between 3 and 12) and (not c.weekday_only or extract(isodow from b)<6))
 on conflict(app_id,bucket) do nothing;
-- 주말에 한 번씩 들른 기록
insert into server_minutes(app_id,bucket,last_received,version)
 select r.app,b,b,'v1' from runs r cross join (values(timestamptz '2026-11-07 10:00+00'),(timestamptz '2026-11-08 10:00+00')) v(b) where r.sid='weekday_browser_stray'
 on conflict(app_id,bucket) do nothing;
-- 어제의 장애는 사건으로 열렸다가 새 기록이 오기 전에 닫혔다.
insert into incidents(app_id,feature_id,kind,status,opened_at,closed_at,opened_version,metric_at_open,metric_worst,last_notified_at)
 select r.app,r.feature,'failure','resolved',t0-interval '37 hours',t0-interval '24 hours','v1','{"source":"client","total":60,"failures":60,"severity":1}',
  '{"source":"client","total":60,"failures":60,"severity":1}',t0-interval '24 hours'
 from runs r join scenarios s on s.id=r.sid cross join anchor where s.outage;
-- incidents는 빼 둔다. analyze가 적는 표 크기는 되돌려지지 않아 뒤에 도는 시험의 실행 계획이 바뀐다.
analyze app_versions,features,stats_5m,server_minutes,ingest_batches,private.evaluation_buckets,private.latest_results,private.queue_success_5m;
select pg_temp.phase('통계 갱신');

-- 매분 수집하고 판정하기 ---------------------------------------------------------
create temp table timing(app uuid,tick int,build numeric,ingest numeric,evaluate numeric);
create temp table silence_timing(tick int,ms numeric);
create function pg_temp.since(t timestamptz) returns numeric language sql volatile as $$
 select extract(epoch from pg_catalog.clock_timestamp()-t)*1000 $$;
-- 정한 시간을 넘기면 멈춘 분을 돌려주고 끝까지 갔으면 null이다.
create function pg_temp.play(budget_s int) returns int language plpgsql as $$
declare tick int; r sim_apps; v record; beat boolean; began timestamptz:=pg_catalog.clock_timestamp();
 started timestamptz; payload jsonb; build numeric; ingest numeric; last_tick int:=(select max(m) from minutes);
begin
 for tick in -2..last_tick loop
  -- 고장 난 서버의 묶음은 정상인 서버들의 묶음보다 5초 먼저 온다.
  for r in select * from sim_apps s where tick<=last_m and exists(select from requests q where q.app=s.app and q.m=tick and q.part=0) order by i loop
   perform pg_temp.set_clock(t0+(tick+1)*interval '1 minute') from anchor;
   for v in select distinct version from requests where app=r.app and m=tick and part=0 order by 1 loop
    perform ingest_batch(r.key_hash,pg_temp.batch(r,tick,tick,v.version,false,0));
   end loop;
  end loop;
  perform pg_temp.set_clock(t0+(tick+1)*interval '1 minute'+interval '5 seconds') from anchor;
  for r in select * from sim_apps where tick<=last_m order by i loop
   if pg_temp.since(began)>budget_s*1000 then return tick; end if;
   beat := r.beat and (r.days>0 or tick>=r.shift) and not exists(select from minutes d where d.m=tick and d.down and d.app=r.app);
   build := 0; ingest := 0;
   for v in select distinct version from requests where app=r.app and m=tick and part=1
    union select 'v1' where beat and not exists(select from requests where app=r.app and m=tick and part=1) order by 1 loop
    started := pg_catalog.clock_timestamp();
    payload := pg_temp.batch(r,tick,tick,v.version,beat);
    build := build+pg_temp.since(started); started := pg_catalog.clock_timestamp();
    perform ingest_batch(r.key_hash,payload);
    ingest := ingest+pg_temp.since(started);
    beat := false;
   end loop;
   started := pg_catalog.clock_timestamp();
   perform evaluate_app(r.app);
   insert into timing values(r.app,tick,build,ingest,pg_temp.since(started));
  end loop;
  started := pg_catalog.clock_timestamp();
  perform evaluate_silence();
  insert into silence_timing values(tick,pg_temp.since(started));
 end loop;
 return null;
end $$;
create function pg_temp.report_time(stopped int) returns void language plpgsql as $$
declare r record;
begin
 if stopped is not null then raise warning '시간 제한을 넘겨 %분에서 멈췄다',stopped; end if;
 raise warning '시간 합계: 판정 %회, 묶음 만들기 % ms, 수집 % ms, 판정 % ms, 멈춤 판정 % ms',(select count(*) from timing),
  (select round(sum(build)) from timing),(select round(sum(ingest)) from timing),(select round(sum(evaluate)) from timing),
  (select round(sum(ms)) from silence_timing);
 raise warning '판정 한 번: 중앙값 % ms, 95%% % ms, 최대 % ms',
  (select round(percentile_cont(0.5) within group(order by evaluate)::numeric,1) from timing),
  (select round(percentile_cont(0.95) within group(order by evaluate)::numeric,1) from timing),(select round(max(evaluate),1) from timing);
 for r in select width_bucket(tick,-2,178,6) part,min(tick) f,max(tick) t,count(*) n,round(avg(build),1) b,round(avg(ingest),1) i,round(avg(evaluate),1) e,
   (select round(avg(ms),1) from silence_timing x where x.tick between min(y.tick) and max(y.tick)) q from timing y group by 1 order by 1 loop
  raise warning '흐른 시간 %~%분: %회, 평균 묶음 % ms, 수집 % ms, 판정 % ms, 멈춤 판정 % ms',r.f,r.t,r.n,r.b,r.i,r.e,r.q;
 end loop;
 for r in select (select string_agg(sid,' ' order by sid) from runs x where x.app=t.app) sid,count(*) n,round(sum(build+ingest+evaluate)) total,round(avg(evaluate),1) e,round(max(evaluate),1) worst
   from timing t group by t.app order by 3 desc limit 8 loop
  raise warning '느린 상황 %: %회 % ms, 판정 평균 % ms 최대 % ms',r.sid,r.n,r.total,r.e,r.worst;
 end loop;
 for r in select relname,seq_scan,seq_tup_read,idx_scan,idx_tup_fetch,n_tup_ins,n_tup_upd,n_tup_del from pg_stat_xact_all_tables
   where schemaname in ('public','private') or relname in ('requests','minutes','runs') order by seq_tup_read+coalesce(idx_tup_fetch,0) desc limit 10 loop
  raise warning '읽은 표 %: 전체 읽기 %번 %줄, 색인 %번 %줄, 넣음 % 고침 % 지움 %',r.relname,r.seq_scan,r.seq_tup_read,r.idx_scan,r.idx_tup_fetch,r.n_tup_ins,r.n_tup_upd,r.n_tup_del;
 end loop;
end $$;
-- 작은 표만 읽으니 계획의 갈래를 줄인다. 결과는 같다.
set local enable_hashjoin=off;
set local enable_mergejoin=off;
set local enable_memoize=off;
set local max_parallel_workers_per_gather=0;
select coalesce(pg_temp.play(:budget_s)::text,'') stopped \gset
select pg_temp.phase('재생');
select pg_temp.report_time(nullif(:'stopped','')::int);
select ok(:'stopped'='','재생이 정한 시간 안에 끝난다');

-- 시간 안에 못 끝낸 재생을 채점하면 규칙이 틀린 것처럼 보인다.
select :'stopped'='' finished \gset
\if :finished
-- 채점 ---------------------------------------------------------------------
create temp table opened as
 select r.n,i.kind,floor(extract(epoch from i.opened_at-t0)/60)::int-r.shift o,
  case when i.closed_at<=t0+(s.end_min+r.shift+1)*interval '1 minute'+interval '5 seconds'
   then floor(extract(epoch from i.closed_at-t0)/60)::int-r.shift end c,i.status,
  coalesce(i.metric_at_open->>'failure_rule',i.metric_at_open->>'slow_rule',i.metric_at_open->>'silence_basis',
   case when i.metric_at_open ? 'stall' then 'stall' else 'ratio' end) rule,
  i.metric_at_open metric
 from incidents i join runs r on r.app=i.app_id and (i.feature_id=r.feature or i.feature_id is null) join scenarios s on s.id=r.sid cross join anchor
 where i.opened_at between t0-interval '10 minutes' and t0+(s.end_min+r.shift+1)*interval '1 minute'+interval '5 seconds';
create temp table graded as
 select r.n,r.sid,r.seed,s.grp,s.verdict,s.label,s.open_by,
  (select min(o) from opened x where x.n=r.n and o>=1) first_open,
  -- 놓침: 정한 시각까지 열리지 않았거나 다시 나빠졌을 때 열려 있지 않다.
  s.verdict='open' and (not exists(select from opened x where x.n=r.n and o between 1 and s.open_by)
   or s.reopen_by is not null and not exists(select from opened x where x.n=r.n and o<=s.reopen_by and (c is null or c>s.reopen_by))) missed,
  -- 헛알림: 열리면 안 되는데 열렸다. 진짜 문제에서는 시작 전 기록만 보고 열렸거나, 끝난 뒤에 새로 열렸거나, 없는 종류의 문제로 열렸다.
  -- 0분 기록은 1분 판정이 처음 본다. 그래서 시작 전은 0까지다.
  s.verdict='none' and exists(select from opened x where x.n=r.n)
   or s.verdict='open' and exists(select from opened x where x.n=r.n and (o<=0 or s.reopen_by is null and o>s.close_by
    or x.kind='slow' and not exists(select from segments g where g.sid=r.sid and (g.ms is not null or g.first_slow is not null))
    or x.kind='failure' and not exists(select from segments g where g.sid=r.sid and (g.fail is not null or g.c4 is not null or g.first_fail is not null))
    or x.kind='silent' and not exists(select from segments g where g.sid=r.sid and g.down))) false_alarm,
  s.verdict='open' and exists(select from opened x where x.n=r.n group by kind having count(*)>s.max_opens) storm,
  s.verdict='open' and s.close_from is not null and exists(select from opened x where x.n=r.n)
   and not exists(select from opened x where x.n=r.n and o<s.close_from and (c is null or c>s.close_from)) closed_early,
  s.verdict='open' and s.close_by is not null and exists(select from opened x where x.n=r.n and o<=s.close_by and (c is null or c>s.close_by)) closed_late,
  (select string_agg(format('%s/%s %s~%s%s',kind,rule,o,coalesce(c::text,''),case when status='quiet' then ' 잠잠' else '' end),', ' order by o,kind)
   from opened x where x.n=r.n) history
 from runs r join scenarios s on s.id=r.sid;

create function pg_temp.report(reveal boolean) returns void language plpgsql as $$
declare r record;
begin
 for r in select grp,verdict,count(distinct sid) scenarios,count(*) plays,count(*) filter(where missed) missed,
   count(*) filter(where missed and first_open is not null) late,count(*) filter(where false_alarm) false_alarms,
   count(*) filter(where storm) storms,count(*) filter(where closed_early) early,count(*) filter(where closed_late) closing_late,
   percentile_cont(0.5) within group(order by first_open) filter(where verdict='open') mid,max(first_open) filter(where verdict='open') slowest
  from graded group by 1,2 order by 1 desc,2 loop
  raise warning '합계 % % 시나리오 %개 재생 %번: 놓침 % (그중 늦게 열림 %), 헛알림 %, 되풀이 알림 %, 일찍 닫힘 %, 늦게 닫힘 %, 여는 데 걸린 분 중앙값 % 최대 %',
   r.grp,r.verdict,r.scenarios,r.plays,r.missed,r.late,r.false_alarms,r.storms,r.early,r.closing_late,r.mid,r.slowest;
 end loop;
 for r in select sid,max(grp) grp,max(verdict) verdict,max(label) label,max(open_by) open_by,count(*) filter(where missed) missed,
   count(*) filter(where false_alarm) false_alarms,count(*) filter(where storm) storms,count(*) filter(where closed_early) early,
   count(*) filter(where closed_late) late,string_agg(format('[%s] %s',seed,coalesce(history,'안 열림')),' ' order by seed) history
  from graded where grp<>'check' or reveal group by sid order by max(grp) desc,max(verdict),sid loop
  raise warning '상황 % % % % | 기한 % | 놓침 % 헛알림 % 되풀이 % 일찍닫힘 % 늦게닫힘 % | %',
   r.grp,r.verdict,r.sid,r.label,coalesce(r.open_by::text,'없음'),r.missed,r.false_alarms,r.storms,r.early,r.late,r.history;
 end loop;
end $$;
select pg_temp.report(:reveal_check);

select is((select count(*) from features f where app_id in (select app from sim_apps) and f.id not in (select feature from runs)),0::bigint,
 '모든 기록이 제 기능에 쌓였다');
select ok((select count(*)>=40 from scenarios where verdict<>'vague'),'분명한 상황이 40개 이상이다');
select ok((select count(*)>=10 from scenarios where grp='check' and verdict<>'vague'),'확인용이 10개 이상이다');
select is((select count(*) from graded where missed and grp='tune'),0::bigint,'조정용에서 놓침이 없다');
select is((select count(*) from graded where missed and grp='check'),0::bigint,'확인용에서 놓침이 없다');
select ok((select count(*) filter(where false_alarm)*10<=count(*) from graded where verdict='none'),'열리면 안 되는 재생의 헛알림이 10% 이하다');
select is((select count(*) from graded where false_alarm and verdict='open'),0::bigint,'진짜 문제도 시작하기 전이나 끝난 뒤, 없는 종류로는 열리지 않는다');
select is((select count(*) from graded where missed and grp='gap'),0::bigint,'리뷰에서 나온 결함의 상황에서 놓침이 없다');
select is((select count(*) from graded where missed and grp='final'),0::bigint,'마지막 확인용에서 놓침이 없다') where :'final'::boolean;
-- 10%는 여러 씨앗값을 합친 목표다. 하나만 돌릴 때는 헛알림이 하나라도 나오면 알아챈다.
select is((select count(*) from graded where false_alarm),0::bigint,'씨앗값 하나에서는 헛알림이 없다') where :seed_from=:seed_to;
select is((select count(*) from graded where storm),0::bigint,'되풀이되는 문제로 알림이 줄줄이 나가지 않는다');
select is((select count(*) from graded where closed_early or closed_late),0::bigint,'회복 전에 닫히지 않고 회복 뒤 정한 시간 안에 닫힌다');
\else
select skip('시간 안에 못 끝나 채점하지 않는다',1);
\endif
select * from finish();
rollback;
-- 위의 analyze가 남긴 표 크기를 되돌려 뒤에 도는 시험의 실행 계획이 바뀌지 않게 한다.
analyze app_versions,features,stats_5m,server_minutes,ingest_batches,private.evaluation_buckets,private.latest_results,private.queue_success_5m;
