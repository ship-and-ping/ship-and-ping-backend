begin;
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select plan(6);
insert into auth.users(id) values ('00000000-0000-0000-0000-000000000067');
insert into apps(id,owner_id,name) select id,id,'Trova' from auth.users;
select private.auto_feature(id,'GET','/places') from apps;

-- Translate the historical timestamps by whole minutes into the mature window.
create temporary view replay_clock as select date_trunc('minute',now())-interval '3 minutes'
 - timestamptz '2026-11-29 23:32:00+09' as shift;
-- Only the final baseline bucket was retained. Model the preceding baseline
-- at the same rate and distribute each ten-second count as evenly as possible.
insert into private.request_flow_seconds(feature_id,stamp,version,completed,interrupted)
select id,timestamptz '2026-11-29 23:32:40+09'+shift+n*interval '1 second','63de9fb',
 total/10 + (((n+180)%10)<total%10)::int,0
from features,replay_clock,generate_series(-180,19) n
cross join lateral (select case when n<0 then 808 when n<10 then 122 else 127 end total) bucket;
insert into server_minutes(app_id,bucket,last_received,version,resources,sampled_at,sampled_version)
select id,date_trunc('minute',stamp+shift),stamp+shift,release,
 jsonb_build_object('system_cpu_pct',cpu,'in_flight',pending),stamp+shift,release
from apps,replay_clock,(values
 (timestamptz '2026-11-29 23:31:59.98+09',100,6,'previous-release'),
 (timestamptz '2026-11-29 23:32:59.98+09',93.9,1,'63de9fb')
) samples(stamp,cpu,pending,release);
select evaluate_all();
select is((select count(*) from incidents),0::bigint,'restart gap cannot borrow a previous release CPU sample');
update server_minutes set sampled_version='63de9fb',version='63de9fb',
 resources=resources||'{"system_cpu_pct":94}' where sampled_version='previous-release';
select evaluate_all();
select is((select count(*) from incidents),0::bigint,'natural decline with CPU below 95 stays quiet');
-- The 20 second event is [23:32:40,23:33:00). A sample just inside the
-- trailing minute qualifies, including process-only CPU at the threshold.
update server_minutes set sampled_at=timestamptz '2026-11-29 23:33:59.98+09'+shift,
 resources='{"process_cpu_pct":95}' from replay_clock where resources->>'in_flight'='6';
select is((select count(*) from apps,lateral private.flow_stalls_for(apps.id)),1::bigint,'95 percent in the following minute qualifies');
update server_minutes set sampled_at=timestamptz '2026-11-29 23:31:39.98+09'+shift
 from replay_clock where resources ? 'process_cpu_pct';
select is((select count(*) from apps,lateral private.flow_stalls_for(apps.id)),0::bigint,'a peak older than the preceding minute is excluded');
update server_minutes set sampled_at=timestamptz '2026-11-29 23:31:59.98+09'+shift,
 resources='{"system_cpu_pct":100,"in_flight":6}' from replay_clock where resources ? 'process_cpu_pct';
select evaluate_all();
select evaluate_all();
select is((select count(*) from incidents where kind='failure'),1::bigint,'808 to 122 and 127 with measured CPU opens once');
select is((select metric_at_open->'stall'->>'cpu_pct' from incidents where kind='failure'),'100','opening evidence records the qualifying CPU peak');
select * from finish();
rollback;
