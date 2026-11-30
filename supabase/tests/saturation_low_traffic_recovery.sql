begin;
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();
-- T72: a saturation incident must close as resolved once the load ends and the
-- feature returns to its ordinary traffic (about 13 requests per minute).
insert into auth.users(id) values ('00000000-0000-0000-0000-000000000072');
insert into apps(id,owner_id,name) select id,id,'Trova' from auth.users;
insert into app_keys(app_id,kind,prefix,key_hash) select id,'srv','test',repeat('2',64) from apps;
create temporary table minutes as select date_trunc('minute',now())-n*interval '1 minute' stamp from generate_series(1,2) n;
select ingest_batch(repeat('2',64),jsonb_build_object('batch_id',gen_random_uuid(),'app_version','v1','platform','server',
 'attempts','[]'::jsonb,'error_samples','[]'::jsonb,'stats',jsonb_build_array(jsonb_build_object(
 'method','GET','route','/places','bucket',date_bin('5 minutes',stamp,timestamptz 'epoch'),'total',1,'failures',0,
 'client_errors',0,'duration_sum_ms',100,'hist',array(select (i=private.duration_bin(100,16))::int from generate_series(1,16) i),
 'timings','[[0,100,true,true]]'::jsonb,'queue_ms_sum',10,'queue_total_ms',100,'queue_count',1,
 'queue_minutes',jsonb_build_object(extract(epoch from stamp)::bigint::text,jsonb_build_array(10,100,1)))))) from minutes;
insert into private.latency_baselines(feature_id,inclusive,n,p50,p95,computed_at,next_check_at)
 select id,true,200,100,110,now(),now()+interval '6 hours' from features where route='/places'
 on conflict(feature_id,inclusive) do update set p50=100,p95=110,computed_at=now();
-- Ordinary traffic after the load: 13 requests per minute, 10% of the time waiting.
update private.queue_minutes set samples=13,wait_ms=130,total_ms=1300;
-- Every one of them answered successfully.
update private.queue_success_5m s set n=(select sum(q.samples) from private.queue_minutes q
 where q.feature_id=s.feature_id and q.version=s.version and q.bucket=s.bucket);
delete from private.request_flow_seconds;
delete from server_minutes;
insert into incidents(app_id,feature_id,kind,status,opened_at,opened_version,metric_at_open,metric_worst,last_notified_at)
select app_id,id,'slow','open',date_trunc('minute',now())-interval '3 minutes','v1',
 '{"slow_rule":"saturation","timing_basis":"inclusive","baseline_p50":100,"cpu_pct":100,"queue_pct":64,"avg_ms":300,"window":2,"severity":3}',
 '{"slow_rule":"saturation","timing_basis":"inclusive","baseline_p50":100,"cpu_pct":100,"queue_pct":64,"avg_ms":300,"window":2,"severity":3}',now()
from features where route='/places';
create temporary view verdict as select private.saturation_recovery_version(i) v from incidents i where i.kind='slow';

select is((select v from verdict),null::text,'requests alone, without a server sample, cannot prove recovery');
insert into server_minutes(app_id,bucket,last_received,version,resources,sampled_at,sampled_version)
select id,stamp,stamp,'v1','{"process_cpu_pct":14,"system_cpu_pct":12}',stamp+interval '20 seconds','v1' from apps,minutes;
-- 1. Thirteen requests per minute and 14% CPU for two minutes after the load.
select is((select v from verdict),'v1','two calm minutes at 13 requests per minute resolve on the sampled release');

-- 2. A single busy minute among the two keeps the incident open.
update server_minutes set resources=resources||'{"system_cpu_pct":90}' where bucket=(select min(stamp) from minutes);
select is((select v from verdict),null::text,'one minute at 90% CPU among the two cannot resolve');
update server_minutes set resources=resources||'{"system_cpu_pct":85}' where bucket=(select min(stamp) from minutes);
select is((select v from verdict),null::text,'exactly 85% CPU is not below the limit');
update server_minutes set resources=resources||'{"system_cpu_pct":12}' where bucket=(select min(stamp) from minutes);
update server_minutes set sampled_at=sampled_at-interval '1 minute' where bucket=(select min(stamp) from minutes);
select is((select v from verdict),null::text,'two calm samples that are not in both completed minutes cannot resolve');
update server_minutes set sampled_at=sampled_at+interval '1 minute' where bucket=(select min(stamp) from minutes);
update private.queue_minutes set wait_ms=650 where minute_at=(select max(stamp) from minutes);
select is((select v from verdict),null::text,'a minute spent half waiting cannot resolve');
update private.queue_minutes set wait_ms=130 where minute_at=(select max(stamp) from minutes);
update incidents set opened_at=(select min(stamp) from minutes)+interval '30 seconds' where kind='slow';
select is((select v from verdict),null::text,'the minute in which the incident opened is not evidence');
update incidents set opened_at=date_trunc('minute',now())-interval '3 minutes' where kind='slow';
select is((select v from verdict),'v1','restoring the calm evidence resolves again');

-- 3. Calm CPU without a successful response is not recovery.
create temporary table saved as select * from private.queue_minutes;
create temporary table saved_success as select * from private.queue_success_5m;
delete from private.queue_minutes;
delete from private.queue_success_5m;
select is((select v from verdict),null::text,'zero completed requests cannot resolve');
insert into private.request_flow_seconds(feature_id,stamp,version,completed,interrupted)
select id,(select max(stamp) from minutes)+interval '10 seconds','v2',1,0 from features where route='/places';
select is((select v from verdict),null::text,'a completion on another release is not counted');
update private.request_flow_seconds set version='v1',completed=0,interrupted=1;
select is((select v from verdict),null::text,'an interrupted request is not a completion');
update private.request_flow_seconds set completed=1,interrupted=0;
select is((select v from verdict),null::text,'a completed response that may be an HTTP 500 is not a success');
delete from private.request_flow_seconds;
insert into private.queue_minutes select * from saved limit 1;
select is((select v from verdict),null::text,'measured requests with no success, such as interrupted ones, cannot resolve');
insert into private.queue_success_5m select * from saved_success where bucket=(select bucket from private.queue_minutes);
update private.queue_success_5m set n=13;
select is((select v from verdict),'v1','successes that can only belong to a calm minute resolve');
-- The five-minute success count cannot say which minute a success came from.
insert into private.queue_minutes(app_id,feature_id,version,bucket,minute_at,wait_ms,total_ms,samples)
select q.app_id,q.feature_id,q.version,q.bucket,m,130,1300,13 from private.queue_minutes q
cross join lateral generate_series(q.bucket,q.bucket+interval '4 minutes',interval '1 minute') m
where m not in (select stamp from minutes) limit 1;
select is((select v from verdict),null::text,'successes that may all belong to another minute of the bucket are not attributed');
update private.queue_success_5m set n=14;
select is((select v from verdict),'v1','one success beyond what the other minutes can hold resolves');
delete from private.queue_minutes;
delete from private.queue_success_5m;
insert into private.queue_minutes select * from saved;
insert into private.queue_success_5m select * from saved_success;

-- 6. A success sent without queue_minutes (older agent format) has no minute.
create temporary table saved_timing as select * from feature_timing_5m;
create function pg_temp.answered(stamp timestamptz,per_minute jsonb) returns void language sql as $$
 select ingest_batch(repeat('2',64),jsonb_build_object('batch_id',gen_random_uuid(),'app_version','v1','platform','server',
  'attempts','[]'::jsonb,'error_samples','[]'::jsonb,'stats',jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
  'method','GET','route','/places','bucket',date_bin('5 minutes',stamp,timestamptz 'epoch'),'total',1,'failures',0,
  'client_errors',0,'duration_sum_ms',100,'hist',array(select (i=private.duration_bin(100,16))::int from generate_series(1,16) i),
  'timings','[[0,100,true,true]]'::jsonb,'queue_ms_sum',10,'queue_total_ms',100,'queue_count',1,
  'queue_minutes',per_minute)))));
$$;
delete from private.queue_minutes;
delete from private.queue_success_5m;
update feature_timing_5m set queue_ms_sum=0,queue_total_ms=0,queue_count=0;
-- One old-format success somewhere in the bucket, then one measured HTTP 500
-- in a calm minute: a queue sample and a timing count, but no success.
select pg_temp.answered(max(stamp),null) from minutes;
insert into private.queue_minutes(app_id,feature_id,version,bucket,minute_at,wait_ms,total_ms,samples)
select s.app_id,s.feature_id,s.version,s.bucket,(select max(stamp) from minutes),10,100,1 from private.queue_success_5m s;
update feature_timing_5m t set queue_ms_sum=queue_ms_sum+10,queue_total_ms=queue_total_ms+100,queue_count=queue_count+1
 from private.queue_success_5m s where s.feature_id=t.feature_id and s.version=t.version and s.bucket=t.bucket;
select is((select n from private.queue_success_5m),1::bigint,'the old-format success is stored without a minute');
select is((select v from verdict),null::text,'a success with no minute cannot be attributed to a calm minute holding only a failure');
-- Old and current formats mixed, with a real success in the calm minute.
select pg_temp.answered(max(stamp),jsonb_build_object(extract(epoch from max(stamp))::bigint::text,jsonb_build_array(10,100,1))) from minutes;
select is((select v from verdict),'v1','a success measured in a calm minute resolves beside an old-format success');
delete from feature_timing_5m;
select is((select v from verdict),null::text,'a bucket whose unattributed successes cannot be counted is not used');
delete from private.queue_minutes;
delete from private.queue_success_5m;
insert into feature_timing_5m select * from saved_timing;
insert into private.queue_minutes select * from saved;
insert into private.queue_success_5m select * from saved_success;

-- 5. Samples from another release say nothing about the release serving requests.
update server_minutes set sampled_version='v2';
select is((select v from verdict),null::text,'calm samples from another release cannot resolve');
update server_minutes set sampled_version='v1';

-- 4. The measured rule (30 or more per minute) is unchanged.
update private.queue_minutes set samples=30,wait_ms=5760,total_ms=9000;
update server_minutes set resources='{"system_cpu_pct":100}';
select is((select v from verdict),null::text,'two saturated measured minutes stay open');
update server_minutes set resources='{"system_cpu_pct":80}' where bucket=(select max(stamp) from minutes);
select is((select v from verdict),null::text,'one healthy measured minute is insufficient');
update server_minutes set resources='{"system_cpu_pct":90}';
select is((select v from verdict),'v1','two measured unsaturated minutes still resolve at 90% CPU');
update private.queue_minutes set samples=29 where minute_at=(select min(stamp) from minutes);
select is((select v from verdict),null::text,'a low-sample minute at 90% CPU and 64% waiting cannot resolve');

-- End to end: the evaluation closes the incident as resolved, not quiet.
update private.queue_minutes set samples=13,wait_ms=130,total_ms=1300;
update server_minutes set resources='{"process_cpu_pct":14,"system_cpu_pct":12}';
select evaluate_all();
select is((select status||' '||resolved_version from incidents where kind='slow'),'resolved v1',
 'evaluation resolves the saturation incident under ordinary traffic');
select * from finish();
rollback;
