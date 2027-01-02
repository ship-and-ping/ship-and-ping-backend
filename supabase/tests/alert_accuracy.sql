-- V2-T15: 진짜 문제와 헛알림을 가려내는지 시나리오로 잰다.
-- 기록은 실제 수집 함수 ingest_batch로 넣고 매분 실제 판정 함수 evaluate_app과 evaluate_silence를 부른다.
-- 시간을 흘리려고 함수 정의에서 시계만 바꿔 끼운다. 규칙은 옮겨 적지 않으며 이 트랜잭션이 끝나면 모두 되돌아간다.
-- 표는 fixtures/alert_accuracy_scenarios.inc에 있고 결과는 WARNING으로 찍는다.
\set seeds 3
\set reveal_check false
begin;
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
set local statement_timeout=0;
set local timezone='UTC';
set local client_min_messages=warning;
select no_plan();
\ir fixtures/alert_accuracy_scenarios.inc

-- 시계 바꿔 끼우기 ------------------------------------------------------------
create temp table anchor as select timestamptz '2026-11-10 12:35:00+00' t0;
select set_config('accuracy.now',(t0-interval '10 minutes')::text,true) from anchor;
create function private.accuracy_now() returns timestamptz language sql stable parallel safe
 as $$ select current_setting('accuracy.now')::timestamptz $$;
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

-- 기록 만들기 ----------------------------------------------------------------
-- 같은 글자에는 늘 같은 수가 나오는 0 이상 1 미만의 수. 시나리오와 씨앗값이 같으면 결과도 같다.
create function pg_temp.u(k text) returns float8 language sql immutable as $$
 select (hashtextextended(k,15) & 2147483647)/2147483648.0 $$;
create temp table runs as
 select row_number() over(order by s.id,seed)::int n,s.id sid,seed,md5('accuracy app '||s.id||seed)::uuid app,
  md5('accuracy feature '||s.id||seed)::uuid feature,encode(sha256(convert_to('accuracy '||s.id||seed,'UTF8')),'hex') key_hash,
  floor(pg_temp.u(s.id||seed||'start')*5)::int shift,           -- 시작을 0분에서 4분 늦춘다
  0.8+0.45*pg_temp.u(s.id||seed||'rate') rate,                  -- 요청 수 0.8배에서 1.25배
  0.85+0.35*pg_temp.u(s.id||seed||'speed') speed,               -- 지연 크기 0.85배에서 1.2배
  seed%2=0 queue                                                -- 짝수 씨앗값은 대기 시간을 재는 연결 코드
 from scenarios s cross join generate_series(1,:seeds) seed;
create unique index on runs(app);

insert into auth.users(id) select app from runs order by n;
insert into apps(id,owner_id,name) select app,app,'accuracy' from runs order by n;
insert into app_keys(app_id,kind,prefix,key_hash) select app,case when s.beat then 'srv' else 'pub' end,'accuracy',key_hash
 from runs r join scenarios s on s.id=r.sid;
insert into features(id,app_id,kind,method,route,feature_key,name,last_record_at)
 select feature,app,s.kind,case when s.kind='auto' then 'GET' end,case when s.kind='auto' then '/f' end,
  case when s.kind='deep' then 'f' end,'f',t0-interval '10 minutes'
 from runs r join scenarios s on s.id=r.sid cross join anchor;
insert into app_versions(app_id,version,first_seen_at,last_seen_at)
 select app,'v1',t0-s.days*interval '1 day'-interval '10 minutes',t0-interval '10 minutes'
 from runs r join scenarios s on s.id=r.sid cross join anchor;

-- 한 줄이 요청 하나다. outcome은 0 성공, 1 5xx, 2 404나 422, 3 401.
create temp table requests(app uuid,m int,at timestamptz,version text,ms int,outcome int,err text);
-- 분마다 다른 조건. 시작을 늦춘 만큼 구간을 민다.
create temp table minutes as
 select r.n,r.app,r.sid,r.seed,m,m-r.shift rel,
  coalesce(g.rpm,s.rpm)*r.rate*case when coalesce(g.down,false) or s.day_only and t0+m*interval '1 minute'>=date_trunc('day',t0)+interval '13 hours' then 0 else 1 end rpm,
  coalesce(g.ms+case when g.ms_to is null then 0 else (g.ms_to-g.ms)*(m-r.shift-g.f)/(g.t-g.f) end,s.ms)*r.speed ms,
  coalesce(g.fail,s.fail) fail,coalesce(g.c4,s.c4) c4,coalesce(g.c4x,0) c4x,g.first_fail,g.first_slow,g.f seg,
  coalesce(g.err,'TimeoutError') err,coalesce(g.down,false) down,s.tail,s.tail_x,s.ms usual_ms,
  coalesce((select d.version from deploys d where d.sid=r.sid and d.at<=m-r.shift order by d.at desc limit 1),'v1') version
 from runs r join scenarios s on s.id=r.sid cross join anchor
 cross join lateral generate_series(case when s.days=0 then r.shift else -180 end,s.end_min+r.shift) m
 left join segments g on g.sid=r.sid and m-r.shift>=g.f and m-r.shift<g.t;
create unique index on minutes(n,m);
insert into requests
 select app,m,t0+(m+(i+pg_temp.u(k||'at'))/c)*interval '1 minute',version,
  greatest(1,ms*(0.75+0.5*pg_temp.u(k||'ms'))*case when pg_temp.u(k||'tail')<tail then tail_x else 1 end
   *case when place<=first_slow then 15 else 1 end)::int,
  case when place<=first_fail or pg_temp.u(k||'fail')<fail then 1
   when pg_temp.u(k||'c4')<c4 then case when pg_temp.u(k||'c4x')<c4x then 3 else 2 end else 0 end,err
 from (
  select x.*,row_number() over(partition by n,seg order by m,i) place from (
   select q.*,i,sid||seed||':'||m||':'||i k from (
    select *,(floor(rpm*(m+181)+pg_temp.u(sid||seed||'phase'))-floor(rpm*(m+180)+pg_temp.u(sid||seed||'phase')))::int c from minutes
   ) q cross join lateral generate_series(0,q.c-1) i
  ) x
 ) y cross join anchor;
-- 지난 며칠: 시간마다 한 묶음, 많아야 여섯 건. 아주 드문 앱은 요청이 있는 시간만 남는다.
insert into requests
 select app,-181,t0-interval '180 minutes'-h*interval '1 hour'-(i*4+pg_temp.u(k||'at'))*interval '1 minute','v1',
  greatest(1,ms*(0.75+0.5*pg_temp.u(k||'ms'))*case when pg_temp.u(k||'tail')<tail then tail_x else 1 end)::int,
  case when pg_temp.u(k||'fail')<fail then 1 when pg_temp.u(k||'c4')<c4 then 2 else 0 end,'TimeoutError'
 from (
  select r.app,s.*,h,i,r.sid||r.seed||':h'||h||':'||i k,
   least(6,floor(s.rpm*60+pg_temp.u(r.sid||r.seed||':h'||h))) c
  from runs r join scenarios s on s.id=r.sid cross join lateral generate_series(0,s.days*24-4) h cross join generate_series(0,5) i
 ) x cross join anchor
 where i<c and (not day_only or extract(hour from t0-interval '180 minutes'-h*interval '1 hour'-(i*4+1)*interval '1 minute') between 3 and 12);
create index on requests(app,m,version);
analyze requests;

create function pg_temp.batch(target runs,from_m int,to_m int,v text,beat boolean,deep boolean) returns jsonb language sql stable as $$
 with r as materialized (
  select q.*,row_number() over(order by at)-1 pos,date_bin('5 minutes',at,timestamptz 'epoch') bucket,private.duration_bin(ms,16) bin
  from requests q where q.app=target.app and q.m between from_m and to_m and q.version=v
 ), stats as (
  select b.bucket,jsonb_build_object('method','GET','route','/f','bucket',b.bucket,'total',count(*),
   'failures',count(*) filter(where outcome=1),'server_errors',count(*) filter(where outcome=1),
   'client_errors',count(*) filter(where outcome>1),'excluded_client_errors',count(*) filter(where outcome=3),
   'duration_sum_ms',sum(ms),
   'hist',(select jsonb_agg(coalesce(c.n,0) order by g) from generate_series(1,16) g
     left join (select bin,count(*) n from r x where x.bucket=b.bucket group by 1) c on c.bin=g),
   'timings',jsonb_agg(jsonb_build_array(pos,ms,case when outcome<2 then outcome=0 end,target.queue) order by pos))
   || case when from_m<-10 then '{}' else jsonb_build_object('flow',(select jsonb_object_agg(sec,jsonb_build_array(n,0)) from
     (select floor(extract(epoch from at))::bigint sec,count(*) n from r x where x.bucket=b.bucket group by 1) f)) end
   || case when target.queue then jsonb_build_object('queue_ms_sum',0,'queue_total_ms',sum(ms),'queue_count',count(*)) else '{}' end item
  from r b group by b.bucket
 )
 select jsonb_build_object('batch_id',gen_random_uuid(),'app_version',v,
  'stats',case when deep then '[]' else coalesce((select jsonb_agg(item order by bucket) from stats),'[]') end,
  'attempts',case when deep then coalesce((select jsonb_agg(e order by pos,o) from r cross join lateral (values
    (1,jsonb_build_object('type','attempt_start','feature_key','f','attempt_id',md5(r.app||r.at::text)::uuid,'ts',r.at)),
    (2,jsonb_build_object('type','attempt_result','feature_key','f','attempt_id',md5(r.app||r.at::text)::uuid,
      'ts',r.at+r.ms*interval '1 ms','source','server','result',case when outcome=1 then 'failure' else 'success' end))) a(o,e)),'[]') else '[]' end,
  'error_samples',case when deep then '[]' else coalesce((select jsonb_agg(jsonb_build_object('method','GET','route','/f','at',at,
    'http_status',case outcome when 1 then 500 else 401 end,'message',case outcome when 1 then err end) order by at)
    from r where outcome in (1,3)),'[]') end)
  || case when beat then '{"platform":"server","resources":{"process_cpu_pct":10}}'::jsonb
   when (select kind from app_keys where app_id=target.app)='srv' then '{"platform":"server"}' else '{}' end
$$;

-- 지켜보기 시작하기 전까지의 기록을 한 번에 넣는다.
select count(ingest_batch(key_hash,pg_temp.batch(r,-181,-11,'v1',false,s.kind='deep')))>0 history_loaded
 from runs r join scenarios s on s.id=r.sid where s.days>0 and exists(select from requests q where q.app=r.app and q.m<-10);
update app_versions v set first_seen_at=t0-s.days*interval '1 day'-interval '10 minutes'
 from runs r join scenarios s on s.id=r.sid cross join anchor where v.app_id=r.app and s.days>0;
-- 한 번에 넣은 기록은 받은 시각이 하나로 몰린다. 요청이 있던 분마다, 서버 앱은 매분 받은 것으로 돌려놓는다.
delete from server_minutes where app_id in (select app from runs);
insert into server_minutes(app_id,bucket,last_received,version,resources)
 select app,date_trunc('minute',at),max(at),'v1',null from requests where m<-10 group by 1,2;
insert into server_minutes(app_id,bucket,last_received,version,resources)
 select r.app,b,b+interval '20 seconds','v1','{"process_cpu_pct":10}' from runs r join scenarios s on s.id=r.sid cross join anchor
 cross join lateral (select t0-g*interval '1 minute' b from generate_series(11,s.days*1440) g where g<=180 or g%10=0) x
 where s.beat and s.days>0
 on conflict(app_id,bucket) do update set resources=excluded.resources;
analyze;

-- 매분 수집하고 판정하기 ---------------------------------------------------------
create temp table timing(app uuid,ms numeric);
create function pg_temp.play() returns int language plpgsql as $$
declare tick int; r runs; s scenarios; v text; beat boolean; started timestamptz; ticks int:=0;
begin
 for tick in -10..(select max(m) from minutes) loop
  perform set_config('accuracy.now',(t0+(tick+1)*interval '1 minute'+interval '5 seconds')::text,true) from anchor;
  for r in select x.* from runs x join scenarios c on c.id=x.sid where tick<=c.end_min+x.shift order by x.n loop
   select * into s from scenarios where id=r.sid;
   beat := s.beat and coalesce((select not down from minutes where n=r.n and m=tick),s.days>0);
   for v in select distinct version from requests where app=r.app and m=tick order by 1 loop
    perform ingest_batch(r.key_hash,pg_temp.batch(r,tick,tick,v,beat,s.kind='deep'));
    beat := false;
   end loop;
   if beat then
    perform ingest_batch(r.key_hash,pg_temp.batch(r,tick,tick,(select version from minutes where n=r.n and m=tick
      union all select 'v1' limit 1),true,s.kind='deep'));
   end if;
   started := pg_catalog.clock_timestamp();
   perform evaluate_app(r.app);
   insert into timing values(r.app,extract(epoch from pg_catalog.clock_timestamp()-started)*1000);
   ticks := ticks+1;
  end loop;
  perform evaluate_silence();
 end loop;
 return ticks;
end $$;
select pg_temp.play() evaluations \gset

-- 채점 ---------------------------------------------------------------------
create temp table opened as
 select r.n,i.kind,floor(extract(epoch from i.opened_at-t0)/60)::int-r.shift o,
  case when i.closed_at<=t0+(s.end_min+r.shift+1)*interval '1 minute'+interval '5 seconds'
   then floor(extract(epoch from i.closed_at-t0)/60)::int-r.shift end c,i.status,
  coalesce(i.metric_at_open->>'failure_rule',i.metric_at_open->>'slow_rule',i.metric_at_open->>'silence_basis',
   case when i.metric_at_open ? 'stall' then 'stall' else 'ratio' end) rule,
  i.metric_at_open metric
 from incidents i join runs r on r.app=i.app_id join scenarios s on s.id=r.sid cross join anchor
 where i.opened_at<=t0+(s.end_min+r.shift+1)*interval '1 minute'+interval '5 seconds';
create temp table graded as
 select r.n,r.sid,r.seed,s.grp,s.verdict,s.label,s.open_by,
  (select min(o) from opened x where x.n=r.n and o>=0) first_open,
  -- 놓침: 정한 시각까지 열리지 않았거나 다시 나빠졌을 때 열려 있지 않다.
  s.verdict='open' and (not exists(select from opened x where x.n=r.n and o between 0 and s.open_by)
   or s.reopen_by is not null and not exists(select from opened x where x.n=r.n and o<=s.reopen_by and (c is null or c>s.reopen_by))) missed,
  -- 헛알림: 열리면 안 되는데 열렸거나 시작 전에 열렸다.
  s.verdict='none' and exists(select from opened x where x.n=r.n)
   or s.verdict='open' and exists(select from opened x where x.n=r.n and o<0) false_alarm,
  s.verdict='open' and exists(select from opened x where x.n=r.n group by kind having count(*)>s.max_opens) storm,
  s.verdict='open' and s.close_from is not null and exists(select from opened x where x.n=r.n)
   and not exists(select from opened x where x.n=r.n and o<s.close_from and (c is null or c>=s.close_from)) closed_early,
  s.verdict='open' and s.close_by is not null and exists(select from opened x where x.n=r.n and o<=s.close_by and (c is null or c>s.close_by)) closed_late,
  (select string_agg(format('%s/%s %s~%s%s',kind,rule,o,coalesce(c::text,''),case when status='quiet' then ' 잠잠' else '' end),', ' order by o,kind)
   from opened x where x.n=r.n) history
 from runs r join scenarios s on s.id=r.sid;

create function pg_temp.report(reveal boolean) returns void language plpgsql as $$
declare r record;
begin
 raise warning '판정 % 회, evaluate_app 한 번에 중앙값 % ms, 95%% % ms, 최대 % ms',(select count(*) from timing),
  (select round(percentile_cont(0.5) within group(order by ms)::numeric,1) from timing),
  (select round(percentile_cont(0.95) within group(order by ms)::numeric,1) from timing),(select round(max(ms),1) from timing);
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
  from graded where grp='tune' or reveal group by sid order by max(grp) desc,max(verdict),sid loop
  raise warning '상황 % % % % | 기한 % | 놓침 % 헛알림 % 되풀이 % 일찍닫힘 % 늦게닫힘 % | %',
   r.grp,r.verdict,r.sid,r.label,coalesce(r.open_by::text,'없음'),r.missed,r.false_alarms,r.storms,r.early,r.late,r.history;
 end loop;
end $$;
select pg_temp.report(:reveal_check);

select ok((select count(*)>=40 from scenarios where verdict<>'vague'),'분명한 상황이 40개 이상이다');
select ok((select count(*)>=10 from scenarios where grp='check' and verdict<>'vague'),'확인용이 10개 이상이다');
select is((select count(*) from graded where missed and grp='tune'),0::bigint,'조정용에서 놓침이 없다');
select is((select count(*) from graded where missed and grp='check'),0::bigint,'확인용에서 놓침이 없다');
select ok((select count(*) filter(where false_alarm)*10<=count(*) from graded where verdict='none'),'열리면 안 되는 재생의 헛알림이 10% 이하다');
select is((select count(*) from graded where storm),0::bigint,'되풀이되는 문제로 알림이 줄줄이 나가지 않는다');
select is((select count(*) from graded where closed_early or closed_late),0::bigint,'회복 전에 닫히지 않고 회복 뒤 정한 시간 안에 닫힌다');
select * from finish();
rollback;
