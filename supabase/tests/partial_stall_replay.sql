begin;
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select plan(16);
insert into auth.users(id) values ('00000000-0000-0000-0000-000000000067');
insert into apps(id,owner_id,name) select id,id,'Trova' from auth.users;
select private.auto_feature(id,'GET','/places') from apps;

create temporary view replay_clock as select date_trunc('minute',now())-interval '3 minutes'
 - timestamptz '2026-11-29 14:32:00+00' as shift;
-- Eight estimated buckets use 60% of 6115/minute, rounded to 610/10s.
-- The remaining totals are measured. The distribution within each bucket is modeled.
insert into private.request_flow_seconds(feature_id,stamp,version,completed,interrupted)
select id,timestamptz '2026-11-29 14:29:40+00'+shift+(10*(i-1)+n)*interval '1 second','63de9fb',
 total/10+(n<total%10)::int,aborts/10+(n<aborts%10)::int
from features,replay_clock,unnest(array[610,610,610,610,610,610,610,610,241,527,523,790,790,609,
 392,381,610,808,122,127,216]) with ordinality b(total,i)
cross join generate_series(0,9) n
cross join lateral (select case i when 11 then 34 when 21 then 19 else 0 end aborts) a;
-- server_minutes is keyed by receipt minute. A boundary sample can arrive
-- in the next minute. Keep the five original event timestamps intact.
insert into server_minutes(app_id,bucket,last_received,version,resources,sampled_at,sampled_version)
select id,date_trunc('minute',stamp+shift+delay),stamp+shift+delay,'63de9fb',
 jsonb_strip_nulls(jsonb_build_object('system_cpu_pct',cpu,'in_flight',pending,'oldest_in_flight_ms',oldest)),
 stamp+shift,'63de9fb'
from apps,replay_clock,(values
 (timestamptz '2026-11-29 14:29:00+00',100,null::int,291196,interval '0 seconds'),
 (timestamptz '2026-11-29 14:29:59+00',100,null,351110,interval '1 second'),
 (timestamptz '2026-11-29 14:31:00+00',100,null,411198,interval '0 seconds'),
 (timestamptz '2026-11-29 14:31:59.98+00',100,6,471110,interval '1 second'),
 (timestamptz '2026-11-29 14:32:59.98+00',93.9,1,531110,interval '1 second')
) samples(stamp,cpu,pending,oldest,delay);
create temporary view stalls as select s.* from apps,lateral private.flow_stalls_for(apps.id) s;
savepoint replay;
update server_minutes set resources=resources-'oldest_in_flight_ms' where resources->>'in_flight'='1';
select is((select count(*) from stalls),0::bigint,'unknown oldest after measured decline suppresses CPU evidence');
do $$ begin
 execute replace(pg_get_functiondef('private.flow_stalls_for(uuid,boolean)'::regprocedure),
  'bool_and(oldest is not null)','true');
end $$;
select is((select count(*) from stalls),1::bigint,'mutation accepting missing oldest reopens the measured decline');
rollback to replay;
update private.request_flow_seconds set completed=80,interrupted=0;
update private.request_flow_seconds set completed=12 from replay_clock
 where stamp>=timestamptz '2026-11-29 14:32:40+00'+shift;
delete from server_minutes;
insert into server_minutes(app_id,bucket,last_received,version,resources,sampled_at,sampled_version)
select id,date_trunc('minute',stamp+shift),stamp+shift,'63de9fb',
 jsonb_build_object('system_cpu_pct',cpu,'oldest_in_flight_ms',oldest),stamp+shift,'63de9fb'
from apps,replay_clock,(values
 (timestamptz '2026-11-29 14:31:41+00',40,471110),
 (timestamptz '2026-11-29 14:32:41+00',100,1000),
 (timestamptz '2026-11-29 14:33:41+00',40,61000)
) samples(stamp,cpu,oldest);
select is((select count(*) from stalls),0::bigint,'sustained decline never reuses startup CPU as preceding saturation');
do $$ begin
 execute replace(pg_get_functiondef('private.flow_stalls_for(uuid,boolean)'::regprocedure),
  'c.onset','(c.stamp-interval ''19 seconds'')');
end $$;
select is((select count(*) from stalls),1::bigint,'mutation sliding onset reopens the sustained decline');
rollback to replay;
update server_minutes set resources=resources||'{"oldest_in_flight_ms":1000}' where resources->>'in_flight'='1';
select is((select count(*) from stalls),0::bigint,'same hash restart resets oldest request after prior CPU saturation');
rollback to replay;
update server_minutes set sampled_at=sampled_at+interval '1 second' where resources->>'in_flight'='1';
select is((select count(*) from stalls),0::bigint,'a missing event minute between two samples suppresses the decline');
rollback to replay;
update server_minutes set resources=resources||'{"oldest_in_flight_ms":1000,"in_flight":22}' where resources->>'in_flight'='1';
select is((select count(*) from stalls),0::bigint,'growing in-flight count cannot override a same-hash reset');
rollback to replay;
delete from server_minutes where resources->>'in_flight'='1';
select is((select count(*) from stalls),0::bigint,'missing server sample after the drop suppresses prior CPU');
rollback to replay;
update server_minutes set resources=resources||'{"system_cpu_pct":94}' where resources->>'in_flight'='6';
select is((select count(*) from stalls),0::bigint,'natural decline with low CPU stays quiet');
update server_minutes set resources=resources||'{"system_cpu_pct":95}' where resources->>'in_flight'='1';
select is((select count(*) from stalls),0::bigint,'startup CPU during the decline cannot open');
rollback to replay;
update server_minutes set sampled_at=sampled_at-interval '21 seconds' where resources->>'in_flight'='6';
select is((select count(*) from stalls),0::bigint,'CPU older than the preceding minute is excluded');
rollback to replay;
update server_minutes set sampled_version='another-release' where resources->>'in_flight'='6';
select is((select count(*) from stalls),0::bigint,'another release cannot supply the preceding sample');
rollback to replay;
select is((select (metric->>'baseline_per_second')::numeric*180 from stalls)::int,10551,'three-minute baseline includes the measured distribution');
select is((select latest from stalls),(select timestamptz '2026-11-29 14:32:59+00'+shift from replay_clock),'opens at the twentieth second of the measured drop');
select evaluate_all();
select evaluate_all();
select is((select count(*) from incidents where kind='failure'),1::bigint,'measured 122 and 127 with continuous oldest request opens once');
select is((select metric_at_open->'stall'->>'cpu_pct' from incidents where kind='failure'),'100','opening evidence records pre-drop CPU');
select * from finish();
rollback;
