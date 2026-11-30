begin;
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select plan(19);
insert into auth.users(id) values ('00000000-0000-0000-0000-000000000070');
insert into apps(id,owner_id,name) select id,id,'Trova' from auth.users;
select private.auto_feature(id,'GET','/places') from apps;

-- The process start time is an integer number of epoch seconds.
select is(private.clean_resources('{"process_started_at":1796000000,"in_flight":2}'),
 '{"process_started_at":1796000000,"in_flight":2}'::jsonb,'a process start time is kept');
select is(private.clean_resources(bad),'{}'::jsonb,'rejects '||bad::text) from (values
 ('{"process_started_at":1796000000.5}'::jsonb),('{"process_started_at":999999999}'),
 ('{"process_started_at":4102444801}'),('{"process_started_at":"1796000000"}')) v(bad);
-- A service-role caller can send whole numbers written with a fraction part.
-- They are stored in integer form, so later integer casts cannot fail.
select is(private.clean_resources('{"process_started_at":1796000000.0}')::text,
 '{"process_started_at": 1796000000}','a whole start time with a fraction part is stored as an integer');
select is(private.clean_resources('{"oldest_in_flight_ms":61000.0}')::text,
 '{"oldest_in_flight_ms": 61000}','a whole oldest value with a fraction part is stored as an integer');
select is(private.clean_resources('{"in_flight":2.0}')::text,'{"in_flight": 2}','a whole count is stored as an integer');

-- Twenty seconds at 12/s after 80/s, as in partial_stall_saturation.
create temporary view endpoint as select date_trunc('second',now())-interval '120 seconds' t;
insert into private.request_flow_seconds(feature_id,stamp,version,completed,interrupted)
select f.id,t+n*interval '1 second','v1',case when n between -19 and 0 then 12 else 80 end,0
from features f cross join endpoint cross join generate_series(-199,5) n;
insert into ingest_batches(app_id,batch_id,received_at,request_received,server_received,received_version)
select id,gen_random_uuid(),t+interval '6 seconds',true,true,'v1' from apps,endpoint;

-- Two CPU-saturated samples: one minute before the decline and at its end.
create function pg_temp.sample(before_ms numeric,after_ms numeric,before_start numeric,after_start numeric) returns void
language sql as $$
 delete from public.server_minutes;
 insert into public.server_minutes(app_id,bucket,last_received,version,resources,sampled_at,sampled_version)
 select id,date_trunc('minute',t+d),t+d,'v1',jsonb_strip_nulls(jsonb_build_object('system_cpu_pct',100,
  'oldest_in_flight_ms',oldest,'process_started_at',started)),t+d,'v1'
 from public.apps,endpoint,(values(interval '-60 seconds',before_ms,before_start),
  (interval '0 seconds',after_ms,after_start)) samples(d,oldest,started);
$$;
create function pg_temp.stalls() returns bigint language sql as $$
 select count(*) from public.apps,lateral private.flow_stalls_for(apps.id) s where s.metric->>'cpu_pct'='100'
$$;

-- Without an identity the oldest-request estimate still decides.
select pg_temp.sample(1000,61000,null,null);
select is(pg_temp.stalls(),1::bigint,'no identity: a growing oldest request keeps CPU evidence');
select pg_temp.sample(30000,200,null,null);
select is(pg_temp.stalls(),0::bigint,'no identity: a shrinking oldest request still excludes CPU evidence');
select pg_temp.sample(null,null,null,null);
select is(pg_temp.stalls(),0::bigint,'no identity: missing oldest values still exclude CPU evidence');

-- The same process replaced its oldest request between the samples.
select pg_temp.sample(30000,200,1796000000,1796000000);
select is(pg_temp.stalls(),1::bigint,'same identity: request turnover keeps CPU evidence');
select pg_temp.sample(30000,0,1796000000,1796000000);
select is(pg_temp.stalls(),1::bigint,'same identity: an idle sample keeps CPU evidence');
select pg_temp.sample(null,null,1796000000,1796000000);
select is(pg_temp.stalls(),1::bigint,'same identity: continuity does not need oldest values');

-- A different start time is a restart even when oldest looks continuous.
select pg_temp.sample(1000,61000,1796000000,1796000050);
select is(pg_temp.stalls(),0::bigint,'changed identity: a restart excludes CPU evidence');

-- Only one sample of the pair has an identity: use the estimate.
select pg_temp.sample(30000,200,null,1796000000);
select is(pg_temp.stalls(),0::bigint,'partial identity falls back to the oldest estimate');

-- Rows stored before the normalization may still hold the fraction form.
select pg_temp.sample(30000,200,1796000000.0,1796000000.0);
select is(pg_temp.stalls(),1::bigint,'stored 1796000000.0: evaluation still reads the identity');
select pg_temp.sample(30000,200,1796000000.0,1796000000);
select is(pg_temp.stalls(),1::bigint,'stored 1796000000.0 equals 1796000000');
select pg_temp.sample(1000.0,61000.0,null,null);
select is(pg_temp.stalls(),1::bigint,'stored oldest 61000.0: the estimate still works');
select * from finish();
rollback;
