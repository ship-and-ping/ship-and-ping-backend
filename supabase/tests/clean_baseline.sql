begin;
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();

-- T137: records from 30 minutes before a slow or failure incident of the same feature
-- (counted from the earliest of opened_at, first_slow_bucket, first_failure_at) until it
-- closes stay out of the usual timings.
insert into auth.users(id) values ('00000000-0000-0000-0000-000000000137');
insert into apps(owner_id,name) select id,'T137' from auth.users;
insert into app_versions(app_id,version) select id,'v1' from apps;
insert into features(app_id,kind,name,route,method)
 select id,'auto',r,r,'GET' from apps cross join unnest(array['/ramp','/calm','/thin','/thinner']) r;
insert into features(app_id,kind,feature_key,name)
 select id,'deep',label,label from apps cross join unnest(array['deep-ramp','deep-late']) label;

-- Automatic timings: one occupied histogram bin per five-minute bucket.
insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,duration_sum_ms,hist)
 select f.app_id,f.id,'v1',date_bin('5 minutes',now(),'epoch')-t.age,t.n,0,0,t.n*t.ms,
  array_fill(0,array[t.bin-1])||array[t.n]||array_fill(0,array[16-t.bin])
 from features f join (values
  ('/ramp',interval '1 day',25,200,3),('/ramp',interval '1 day 5 minutes',5,500,5),
  -- The slowdown builds up 20 minutes before the incident opens, then continues while it is open.
  ('/ramp',interval '3 hours 20 minutes',10,2000,9),('/ramp',interval '2 hours 30 minutes',10,3000,10),
  ('/calm',interval '1 day',25,200,3),('/calm',interval '1 day 5 minutes',5,500,5),
  ('/calm',interval '3 hours 20 minutes',10,2000,9),
  ('/thin',interval '1 day',22,200,3),('/thin',interval '3 hours 20 minutes',10,2000,9),
  ('/thinner',interval '1 day',15,200,3),('/thinner',interval '3 hours 20 minutes',10,2000,9)
 ) t(route,age,n,ms,bin) on f.route=t.route;
insert into incidents(app_id,feature_id,kind,status,opened_at,closed_at,opened_version)
 select app_id,id,'slow','resolved',date_bin('5 minutes',now(),'epoch')-interval '3 hours',
  date_bin('5 minutes',now(),'epoch')-interval '2 hours','v1'
 from features where route in ('/ramp','/thin','/thinner');

-- Deep timings: a failure incident whose first failure came five minutes before it opened.
create function pg_temp.samples(label text, n int, ms int, age interval) returns void language sql as $$
 insert into attempts(app_id,feature_id,version,attempt_id,status,started_at,ended_at,duration_ms)
 select app_id,id,'v1',gen_random_uuid(),'success',now()-age-ms*interval '1 ms',now()-age,ms
 from features cross join generate_series(1,n) where name=label
$$;
select pg_temp.samples('deep-ramp',30,100,'12 hours');
select pg_temp.samples('deep-ramp',10,2000,'3 hours 33 minutes');
insert into incidents(app_id,feature_id,kind,status,opened_at,closed_at,opened_version)
 select app_id,id,'failure','resolved',now()-interval '3 hours',now()-interval '2 hours','v1'
 from features where name='deep-ramp';
-- The insert trigger derives first_failure_at from failed attempts; this fixture has none.
update incidents set first_failure_at=now()-interval '3 hours 5 minutes'
 where feature_id=(select id from features where name='deep-ramp');
select pg_temp.samples('deep-late',30,100,'12 hours');
select pg_temp.samples('deep-late',10,2000,'20 minutes');

select private.refresh_baselines();
create temp view learned as select coalesce(f.route,f.name) label,b.sample_count,b.p50_ms,b.p95_ms
 from baselines b join features f on f.id=b.feature_id;

select results_eq($$select sample_count,p50_ms,p95_ms from learned where label='/ramp'$$,
 'select 30,200,500',
 'slow buckets in the 30 minutes before opening stay out, so usual p95 is the healthy value');
select results_eq($$select sample_count,p50_ms,p95_ms from learned where label='deep-ramp'$$,
 'select 30,100,100',
 'the window counts back from the first failure, not only from opened_at');
-- Since T140, four of this app's five counted features are inside a window together, which is
-- an app-wide outage, so '/calm' leaves it out too. supabase/tests/app_outage_baseline.sql checks
-- that a feature keeps every record when only its neighbours below half of the app had problems.
select results_eq($$select sample_count,p50_ms,p95_ms from learned where label='/calm'$$,
 'select 30,200,500',
 'a feature with no incident of its own leaves out an app-wide outage');
select results_eq($$select sample_count,p50_ms,p95_ms from learned where label='/thin'$$,
 'select 22,null::int,null::int',
 'too few records left after the exclusion leave the learned baseline empty');
select results_eq($$select p.n,p.p50,p.p95 from features f
  cross join lateral private.provisional_baseline(f.id,'handler') p where f.route='/thin'$$,
 'select 22::bigint,200,200',
 'twenty or more clean records still give a provisional baseline without the slow ones');
select is_empty($$select from features f cross join lateral private.provisional_baseline(f.id,'handler') p
  where f.route='/thinner'$$,
 'fewer than twenty clean records leave no provisional baseline, so the no-baseline floor applies');

-- A baseline learned while a problem was building up is relearned when that problem opens.
select results_eq($$select sample_count,p95_ms from learned where label='deep-late'$$,
 'select 40,2000','without an incident the recent slow records are learned');
update baselines set computed_at=now()-interval '1 hour'
 where feature_id=(select id from features where name='deep-late');
select private.refresh_baselines();
select results_eq($$select sample_count,p95_ms from learned where label='deep-late'$$,
 'select 40,2000','a fresh baseline is not recomputed before six hours');
insert into incidents(app_id,feature_id,kind,status,opened_at,first_slow_bucket,opened_version)
 select app_id,id,'slow','open',now()-interval '5 minutes',now()-interval '25 minutes','v1'
 from features where name='deep-late';
select private.refresh_baselines();
select results_eq($$select sample_count,p50_ms,p95_ms from learned where label='deep-late'$$,
 'select 30,100,100','an incident opened after the baseline was learned relearns it without the build-up');

select * from finish();
rollback;
