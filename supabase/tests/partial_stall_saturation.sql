begin;
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();
insert into auth.users(id) values ('00000000-0000-0000-0000-000000000067');
insert into apps(id,owner_id,name) select id,id,'Trova' from auth.users;
insert into app_keys(app_id,kind,prefix,key_hash) select id,'srv','test',repeat('7',64) from apps;
select private.auto_feature(id,'GET',route) from apps cross join unnest(array['/places','/quiet','/delayed']) route;
create temporary view endpoint as select date_trunc('second',now())-interval '120 seconds' t;
insert into private.request_flow_seconds(feature_id,stamp,version,completed,interrupted)
select f.id,t+n*interval '1 second','v1',
 case when route='/quiet' then case when n < -19 and n%2=0 then 1 else 0 end
 when n < -19 then 80 else 12 end,0
from features f cross join endpoint cross join generate_series(-199,0) n;
-- The delayed route has already received its fill before evaluation.
update private.request_flow_seconds set completed=80 from features,endpoint
 where features.id=feature_id and route='/delayed' and stamp=t-interval '10 seconds';
insert into ingest_batches(app_id,batch_id,received_at,request_received,server_received,received_version)
select id,gen_random_uuid(),t,true,true,'v1' from apps,endpoint;
insert into server_minutes(app_id,bucket,last_received,version,resources,sampled_at,sampled_version)
select id,date_trunc('minute',t),t,'v1','{"system_cpu_pct":100,"steal_pct":74}',t,'v1' from apps,endpoint;
select evaluate_all();
select is((select count(*) from incidents join features on features.id=feature_id where route='/places' and incidents.kind='failure'),1::bigint,'twenty seconds at 12/s after 80/s plus CPU saturation opens');
select is((select count(*) from incidents join features on features.id=feature_id where route='/quiet'),0::bigint,'less than one per second stays quiet');
select is((select count(*) from incidents join features on features.id=feature_id where route='/delayed'),0::bigint,'late completions breaking the run suppress the stall');
delete from server_minutes;
create temporary table minutes as select date_trunc('minute',now())-n*interval '1 minute' stamp from generate_series(1,2) n;
insert into server_minutes(app_id,bucket,last_received,version,resources,sampled_at,sampled_version)
select id,stamp,stamp,'v1','{"system_cpu_pct":100,"steal_pct":74,"in_flight":22}',stamp,'v1' from apps,minutes;
select ingest_batch(repeat('7',64),jsonb_build_object('batch_id',gen_random_uuid(),'app_version','v1','platform','server',
 'attempts','[]'::jsonb,'error_samples','[]'::jsonb,'stats',jsonb_build_array(jsonb_build_object(
 'method','GET','route','/places','bucket',date_bin('5 minutes',stamp,timestamptz 'epoch'),'total',1,'failures',0,
 'client_errors',0,'duration_sum_ms',300,'hist',array(select (i=private.duration_bin(300,16))::int from generate_series(1,16) i),
 'timings','[[0,300,true,true]]'::jsonb,'queue_ms_sum',192,'queue_total_ms',300,'queue_count',1,
 'queue_minutes',jsonb_build_object(extract(epoch from stamp)::bigint::text,jsonb_build_array(192,300,1)))))) from minutes;
insert into private.latency_baselines(feature_id,inclusive,n,p50,p95,computed_at,next_check_at)
 select id,true,200,100,110,now(),now()+interval '6 hours' from features where route='/places'
 on conflict(feature_id,inclusive) do update set p50=100,p95=110,computed_at=now();
update server_minutes set resources=resources||'{"system_cpu_pct":94}' where sampled_at=(select min(stamp) from minutes);
select evaluate_all();
select is((select count(*) from incidents where kind='slow'),0::bigint,'only one saturated minute cannot open');
update server_minutes set resources=resources||'{"system_cpu_pct":100}' where sampled_at=(select min(stamp) from minutes);
select evaluate_all();
select evaluate_all();
select is((select count(*) from incidents where kind='slow'),1::bigint,'two consecutive saturated minutes open once');
select ok(exists(select from incidents i where kind='slow' and metric_at_open @> '{"cpu_pct":100,"steal_pct":74,"queue_pct":64,"in_flight":22,"avg_ms":300}' and
 private.ai_incident(i)->'evidence'->>'timing_note' like '%CPU steal%'),'opening evidence and prompt describe the server measurement');
-- Enough slow successes now also cross the normal five-minute-bucket rule.
update features set slow_threshold_ms=100 where route='/places';
select ingest_batch(repeat('7',64),jsonb_build_object('batch_id',gen_random_uuid(),'app_version','v1','platform','server',
 'attempts','[]'::jsonb,'error_samples','[]'::jsonb,'stats',jsonb_build_array(jsonb_build_object(
 'method','GET','route','/places','bucket',date_bin('5 minutes',now(),timestamptz 'epoch'),'total',5,'failures',0,
 'client_errors',0,'duration_sum_ms',1500,'hist',array(select 5*(i=private.duration_bin(300,16))::int from generate_series(1,16) i),
 'timings',(select jsonb_agg(jsonb_build_array(i,300,true,true)) from generate_series(0,4) i),
 'queue_ms_sum',960,'queue_total_ms',1500,'queue_count',5))));
select ok(exists(select from apps,lateral private.signals_before_saturation(apps.id) s where s.kind='slow' and s.breached),
 'ordinary slow rule also breaches');
select evaluate_all();
select is((select count(*) from incidents where kind='slow'),1::bigint,'overlapping rules share one slow incident');
select * from finish();
rollback;
