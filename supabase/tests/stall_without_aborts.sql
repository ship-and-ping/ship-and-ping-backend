begin;
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();
insert into auth.users(id) values ('00000000-0000-0000-0000-000000000063');
insert into apps(id,owner_id,name) select id,id,'Trova' from auth.users;
insert into app_keys(app_id,kind,prefix,key_hash) select id,'srv','test',repeat('6',64) from apps;
select private.auto_feature(id,'GET',route) from apps cross join unnest(array['/one','/two']) route;
-- Anchor corresponds to 02:34:09. The per-feature split and batch arrival
-- times are synthetic; the observed totals are approximately 100, then 3/2.
create temporary view anchor as select date_trunc('second',now())-interval '270 seconds' t;
insert into private.request_flow_seconds(feature_id,stamp,version,completed,interrupted)
select f.id,t+i*interval '1 second','4c2a947',50,0
from features f cross join anchor cross join generate_series(-185,-1) i;
select is((select count(*) from apps, lateral private.stalls_for(apps.id)),0::bigint,'interrupted-only rule misses the replay');
select is((select count(*) from apps,lateral private.flow_stalls_for(apps.id)),0::bigint,'natural stop without incoming request batches');
insert into ingest_batches(app_id,batch_id,received_at,request_received,server_received,received_version)
select id,gen_random_uuid(),t+interval '12 seconds',true,true,'4c2a947' from apps,anchor;
select evaluate_all();
select is((select count(*) from incidents),0::bigint,'a final batch received twelve seconds after traffic stopped cannot open either feature');
delete from ingest_batches;
insert into private.request_flow_seconds(feature_id,stamp,version,completed,interrupted)
select f.id,t+i*interval '1 second','4c2a947',case when f.route='/one' then 2 else 1 end,0
from features f cross join anchor cross join unnest(array[0,1,2,3,7,8,9,10,11,12]) i;
insert into ingest_batches(app_id,batch_id,received_at,request_received,server_received,received_version)
select id,gen_random_uuid(),t+interval '11 seconds',true,false,'4c2a947' from apps,anchor;
select is((select count(*) from apps,lateral private.flow_stalls_for(apps.id)),0::bigint,'browser-only decline lacks server corroboration');
insert into ingest_batches(app_id,batch_id,received_at,request_received,server_received,received_version)
select id,gen_random_uuid(),t+interval '8 seconds',true,true,'4c2a947' from apps,anchor;
update ingest_batches set received_at=received_at+interval '200 seconds';
update private.request_flow_seconds set stamp=stamp+interval '200 seconds';
select evaluate_all();
select is((select count(*) from incidents),0::bigint,'withhold even a plausible peer drop while its 90-second late-arrival window is open');
update ingest_batches set received_at=received_at-interval '200 seconds';
update private.request_flow_seconds set stamp=stamp-interval '200 seconds';
update private.request_flow_seconds set completed=50 from anchor where stamp=t+interval '11 seconds';
select evaluate_all();
select is((select count(*) from incidents),0::bigint,'late completions that fill the gap suppress the candidate');
update private.request_flow_seconds r set completed=case when f.route='/one' then 2 else 1 end
from features f,anchor where r.feature_id=f.id and r.stamp=t+interval '11 seconds';
select evaluate_all();
select is((select count(*) from incidents where metric_at_open->'stall'->>'confidence'='low'),2::bigint,'peer collapse and live server batches open low-confidence incidents');
select ok((select bool_and((metric_at_open->>'stall_at')::timestamptz between t+interval '9 seconds' and t+interval '20 seconds') from incidents,anchor where metric_at_open ? 'stall'),'ten-second event evidence before test end');
-- A repeat evaluation must actually reach the open-issue update; the
-- evaluator catches division errors internally so lives_ok alone is insufficient.
update incidents set metric_at_open=jsonb_set(metric_at_open,'{failures}','0'),below_since=now();
select evaluate_all();
select is((select count(*) from incidents where below_since is null and status='open'),2::bigint,'zero-failure flow incidents survive repeat evaluation without division');
insert into server_minutes(app_id,bucket,last_received,version,resources,sampled_at)
select id,date_trunc('minute',t-interval '60 seconds'),t-interval '60 seconds','4c2a947','{"in_flight":4}'::jsonb,t-interval '60 seconds' from apps,anchor
union all select id,date_trunc('minute',t+interval '10 seconds'),t+interval '10 seconds','4c2a947','{"in_flight":40,"oldest_in_flight_ms":12000}'::jsonb,t+interval '10 seconds' from apps,anchor;
update private.request_flow_seconds set completed=0 from anchor where stamp>=t;
update server_minutes set sampled_version=version;
delete from ingest_batches where server_received;
select ok((select bool_and(metric->>'confidence'='high') from apps,lateral private.flow_stalls_for(apps.id)),'growing backlog with zero completions');
select ok(not exists(select from apps,anchor,lateral private.flow_stalls_for(apps.id) s where s.latest>=t+interval '29 seconds'),'no event after load ends');
update incidents set opened_at=(select t+interval '13 seconds' from anchor);
insert into private.request_flow_seconds(feature_id,stamp,version,completed,interrupted)
select id,date_trunc('second',now())-n*interval '1 second','4c2a947',50,0
from features cross join generate_series(91,200) n;
select evaluate_all();
select is((select count(*) from incidents where status='resolved'),0::bigint,'a missing recovery block keeps the incident open');
insert into private.request_flow_seconds(feature_id,stamp,version,completed,interrupted)
select id,date_trunc('second',now())-n*interval '1 second','4c2a947',50,0
from features cross join generate_series(201,210) n;
select evaluate_all();
select is((select count(*) from incidents where status='resolved'),2::bigint,'two minutes of recovered flow resolve even after a same-version restart');
select is((select count(*) from incidents where resolved_version=opened_version),2::bigint,'resolution records the actual recovered version');
delete from server_minutes;
create temporary table response as select ingest_batch(repeat('6',64),jsonb_build_object(
 'batch_id',gen_random_uuid(),'app_version','v1','platform','server','attempts','[]'::jsonb,'stats','[]'::jsonb,
 'error_samples','[]'::jsonb,'resources','{"in_flight":12,"process_cpu_pct":-1,"unknown":9}'::jsonb)) r;
select is((select r->'dropped_resource_fields' from response),'["process_cpu_pct","unknown"]'::jsonb,'only rejected field names');
select is((select resources from server_minutes),'{"in_flight":12}'::jsonb,'valid field survives');
select * from finish();
rollback;
