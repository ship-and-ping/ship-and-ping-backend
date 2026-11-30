begin;
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();
-- T67 partial stall + saturation and T68 external probes on the same feature.
insert into auth.users(id) values ('00000000-0000-0000-0000-000000000068');
insert into apps(id,owner_id,name) select id,id,'Mixed' from auth.users;
insert into app_keys(app_id,kind,prefix,key_hash) select id,'srv','test',repeat('8',64) from apps;
select private.auto_feature(id,'GET','/places') from apps;
create temporary view endpoint as select date_trunc('second',now())-interval '120 seconds' t;
insert into private.request_flow_seconds(feature_id,stamp,version,completed,interrupted)
select f.id,t+n*interval '1 second','v1',case when n < -19 then 80 else 12 end,0
from features f cross join endpoint cross join generate_series(-199,0) n;
insert into ingest_batches(app_id,batch_id,received_at,request_received,server_received,received_version)
select id,gen_random_uuid(),t+interval '6 seconds',true,true,'v1' from apps,endpoint;
insert into private.request_flow_seconds(feature_id,stamp,version,completed,interrupted)
select f.id,t+n*interval '1 second','v1',80,0 from features f,endpoint,generate_series(1,5) n;
insert into server_minutes(app_id,bucket,last_received,version,resources,sampled_at,sampled_version)
select id,date_trunc('minute',t+d),t+d,'v1',jsonb_build_object('system_cpu_pct',100,'steal_pct',74,
 'oldest_in_flight_ms',oldest),t+d,'v1'
from apps,endpoint,(values(interval '-60 seconds',1000),(interval '0 seconds',61000)) samples(d,oldest);
select ok(exists(select from apps,lateral private.flow_stalls_for(apps.id)),'client partial stall breaches');
insert into private.external_results(attempt_id,app_id,feature_id,external_probe_id,ended_at,status,duration_ms,error_kind)
select gen_random_uuid(),app_id,id,'00000000-0000-0000-0000-0000000000e1',now()-n*interval '20 seconds','failure',10000,'timeout'
from features cross join generate_series(1,3) n;
select ok(exists(select from apps,lateral private.external_signals_for(apps.id) s where s.kind='failure' and s.breached),
 'external timeouts breach on the same feature');
select evaluate_all();
select evaluate_all();
select evaluate_all();
select is((select count(*) from incidents where kind='failure'),1::bigint,
 'external failure plus partial stall on one feature opens a single failure incident');
select is((select count(*) from apps,lateral private.signals_for(apps.id) s where s.kind='failure'),1::bigint,
 'signals keep one failure candidate per feature');

select is((select metric_at_open->>'source' from incidents where kind='failure'),'external',
 'the newer external timeout wins over the client partial stall');
select is((select s.metric->>'source' from apps,lateral private.signals_for(apps.id) s where s.kind='failure'),'external',
 'the wrapper retains the open failure source');

-- Two saturated minutes open a slow incident beside the failure incident.
delete from server_minutes;
create temporary table minutes as select date_trunc('minute',now())-n*interval '1 minute' stamp from generate_series(1,2) n;
insert into server_minutes(app_id,bucket,last_received,version,resources,sampled_at,sampled_version)
select id,stamp,stamp,'v1','{"system_cpu_pct":100,"steal_pct":74,"in_flight":22}',stamp,'v1' from apps,minutes;
select ingest_batch(repeat('8',64),jsonb_build_object('batch_id',gen_random_uuid(),'app_version','v1','platform','server',
 'attempts','[]'::jsonb,'error_samples','[]'::jsonb,'stats',jsonb_build_array(jsonb_build_object(
 'method','GET','route','/places','bucket',date_bin('5 minutes',stamp,timestamptz 'epoch'),'total',1,'failures',0,
 'client_errors',0,'duration_sum_ms',300,'hist',array(select (i=private.duration_bin(300,16))::int from generate_series(1,16) i),
 'timings','[[0,300,true,true]]'::jsonb,'queue_ms_sum',192,'queue_total_ms',300,'queue_count',1,
 'queue_minutes',jsonb_build_object(extract(epoch from stamp)::bigint::text,jsonb_build_array(192,300,1)))))) from minutes;
insert into private.latency_baselines(feature_id,inclusive,n,p50,p95,computed_at,next_check_at)
 select id,true,200,100,110,now(),now()+interval '6 hours' from features where route='/places'
 on conflict(feature_id,inclusive) do update set p50=100,p95=110,computed_at=now();
update private.queue_minutes set samples=30,wait_ms=5760,total_ms=9000;
select evaluate_all();
select evaluate_all();
select is((select count(*) from incidents where kind='slow'),1::bigint,'saturation opens one slow incident');
select is((select count(*) from incidents where kind='failure'),1::bigint,'failure incident is still single');
select is((select metric_at_open->>'source' from incidents where kind='slow'),'client','saturation keeps the client source');

-- Saturation recovery still needs two healthy measured minutes, and a traffic drop
-- after opening must not divert it to the volume-quiet path.
update incidents set opened_at=date_trunc('minute',now())-interval '3 minutes',
 metric_at_open=metric_at_open||'{"requests_per_minute":100}' where kind='slow';
insert into app_versions(app_id,version) select id,'v2' from apps;
insert into private.latest_results(app_id,feature_id,version,received_at,position,ms,success,inclusive)
select app_id,id,'v2',now(),n,50,true,true from features,generate_series(1,5) n where route='/places';
select evaluate_all();
select is((select status from incidents where kind='slow'),'open','five client successes cannot resolve saturation');
update server_minutes set resources=resources||'{"system_cpu_pct":80}';
select evaluate_all();
select is((select resolved_version from incidents where kind='slow'),'v1','two healthy measured minutes resolve on the measured release');
select ok((select volume_quiet_since is null from incidents where kind='slow'),'saturation skips the traffic-drop exception');
select is((select count(*) from incidents where kind='failure'),1::bigint,'no second failure incident after further evaluations');
select * from finish();
rollback;
