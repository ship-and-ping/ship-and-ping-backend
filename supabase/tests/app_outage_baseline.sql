begin;
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();

-- T140: when at least two features and at least half of an app's active features are inside a
-- T137 window at the same time, every feature of the app leaves that time out of its usual timings.
insert into auth.users(id) select ('00000000-0000-0000-0000-00000000014'||n)::uuid from generate_series(1,5) n;
insert into apps(owner_id,name) select ('00000000-0000-0000-0000-00000000014'||n)::uuid,a
 from unnest(array['wide','partial','lone','overlap','other']) with ordinality t(a,n);
insert into app_versions(app_id,version) select id,'v1' from apps;
insert into features(app_id,kind,name,route,method)
 select a.id,'auto',r,r,'GET' from apps a join (values
  ('wide','/a1'),('wide','/a2'),('wide','/a3'),('wide','/weather'),('wide','/old'),
  ('partial','/b1'),('partial','/b2'),('partial','/b3'),('partial','/b4'),('partial','/b5'),
  ('lone','/c1'),('lone','/c2'),
  ('overlap','/d1'),('overlap','/d2'),('overlap','/d3'),
  ('other','/calm')) t(app,r) on a.name=t.app;
update features set last_record_at=now();
-- A feature with no record in seven days is not counted, so 'wide' has four active features.
update features set last_record_at=now()-interval '10 days' where route='/old';

create function pg_temp.at(age interval) returns timestamptz language sql as $$
 select date_bin('5 minutes',now(),'epoch')-age $$;
-- One occupied histogram bin per five-minute bucket, as in the T137 test.
create function pg_temp.bucket(r text, age interval, n int, ms int, bin int) returns void language sql as $$
 insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,duration_sum_ms,hist)
 select app_id,id,'v1',pg_temp.at(age),n,0,0,n*ms,array_fill(0,array[bin-1])||array[n]||array_fill(0,array[16-bin])
 from features where route=r $$;
create function pg_temp.slow(r text, opened interval, closed interval) returns void language sql as $$
 insert into incidents(app_id,feature_id,kind,status,opened_at,closed_at,opened_version)
 select app_id,id,'slow','resolved',pg_temp.at(opened),pg_temp.at(closed),'v1' from features where route=r $$;

-- Every observed feature: 25 healthy buckets of 200 ms, 5 of 500 ms, then 10 slow ones at 2 s
-- 3 hours 20 minutes ago. '/a3' has only 22 healthy records.
select pg_temp.bucket(r,'1 day',25,200,3),pg_temp.bucket(r,'1 day 5 minutes',5,500,5),
 pg_temp.bucket(r,'3 hours 20 minutes',10,2000,9)
 from unnest(array['/weather','/b5','/c2','/d3','/calm']) r;
select pg_temp.bucket('/a3','1 day',22,200,3),pg_temp.bucket('/a3','3 hours 20 minutes',10,2000,9);
-- '/d3' is slow again 2 hours 20 minutes ago, inside only one feature's window.
select pg_temp.bucket('/d3','2 hours 20 minutes',10,2000,9);

-- 'wide': two of four active features open together (exactly half).
select pg_temp.slow('/a1','3 hours','2 hours'),pg_temp.slow('/a2','3 hours','2 hours');
-- 'partial': two of five, below half.
select pg_temp.slow('/b1','3 hours','2 hours'),pg_temp.slow('/b2','3 hours','2 hours');
-- 'lone': one of two is half, but one feature alone is never app-wide.
select pg_temp.slow('/c1','3 hours','2 hours');
-- 'overlap': two of three, overlapping only from 3 hours 30 minutes to 2 hours 30 minutes ago.
select pg_temp.slow('/d1','4 hours','2 hours 30 minutes'),pg_temp.slow('/d2','3 hours','2 hours');

select results_eq($$select a.name,w.began,w.closed_at from apps a
  cross join lateral private.app_outage_windows(a.id,now()-interval '7 days') w order by 1,2$$,
 $$values ('overlap',pg_temp.at('3 hours 30 minutes'),pg_temp.at('2 hours 30 minutes')),
  ('wide',pg_temp.at('3 hours 30 minutes'),pg_temp.at('2 hours'))$$,
 'only stretches where two or more and at least half of the active features are inside a window count');

select private.refresh_baselines();
create temp view learned as select f.route label,b.sample_count,b.p50_ms,b.p95_ms
 from baselines b join features f on f.id=b.feature_id;

select results_eq($$select sample_count,p50_ms,p95_ms from learned where label='/weather'$$,
 'select 30,200,500',
 'a feature with no incident of its own leaves out the slow records of an app-wide window');
select results_eq($$select sample_count,p50_ms,p95_ms from learned where label='/calm'$$,
 'select 40,200,2000','another app with no incident keeps every record');
select results_eq($$select sample_count,p50_ms,p95_ms from learned where label='/b5'$$,
 'select 40,200,2000','two of five active features open is below half, so the others keep their records');
select results_eq($$select sample_count,p50_ms,p95_ms from learned where label='/c2'$$,
 'select 40,200,2000','one feature that keeps failing does not thin the other features');
select results_eq($$select sample_count,p50_ms,p95_ms from learned where label='/d3'$$,
 'select 40,200,2000',
 'only the overlap is app-wide: slow records outside it stay while those inside it leave');
select results_eq($$select sample_count,p50_ms,p95_ms from learned where label='/a3'$$,
 'select 22,null::int,null::int','too few records left after the exclusion leave the learned baseline empty');
select results_eq($$select p.n,p.p50,p.p95 from features f
  cross join lateral private.provisional_baseline(f.id,'handler') p where f.route='/a3'$$,
 'select 22::bigint,200,200','the provisional baseline also leaves out the app-wide window');

-- A feature's baseline is relearned when an incident of another feature in the app opens.
insert into features(app_id,kind,name,route,method,last_record_at)
 select app_id,'auto',r,r,'GET',now() from features cross join unnest(array['/calm2','/calm3']) r where route='/calm';
update baselines set computed_at=now()-interval '1 hour' where feature_id=(select id from features where route='/calm');
select private.refresh_baselines();
select results_eq($$select sample_count,p95_ms from learned where label='/calm'$$,'select 40,2000',
 'a fresh baseline is not recomputed before six hours');
insert into incidents(app_id,feature_id,kind,status,opened_at,opened_version)
 select app_id,id,'slow','open',now()-interval '5 minutes','v1' from features where route in ('/calm2','/calm3');
-- The insert trigger derives first_slow_bucket from slow buckets; these features have none.
update incidents set first_slow_bucket=pg_temp.at('3 hours')
 where feature_id in (select id from features where route in ('/calm2','/calm3'));
select private.refresh_baselines();
select results_eq($$select sample_count,p50_ms,p95_ms from learned where label='/calm'$$,'select 30,200,500',
 'incidents of other features opening after the baseline was learned relearn it without the app-wide window');

-- External probes: the usual probe time leaves out the app-wide window too.
insert into private.external_results(attempt_id,app_id,feature_id,external_probe_id,ended_at,status,duration_ms)
 select gen_random_uuid(),app_id,id,gen_random_uuid(),t.at,'success',t.ms from features
 cross join lateral (select now()-interval '12 hours'-n*interval '1 minute',20 from generate_series(1,30) n
  union all select pg_temp.at('3 hours 20 minutes')+n*interval '10 seconds',2000 from generate_series(1,10) n
  union all select now()-n*interval '1 minute',25 from generate_series(1,5) n) t(at,ms)
 where route='/weather';
select results_eq($$select (s.metric->>'baseline_p95')::int from features f
  cross join lateral private.external_signals_for(f.app_id) s
  where f.route='/weather' and s.feature_id=f.id and s.kind='slow'$$,
 'select 20','external baselines leave out the app-wide window');

select * from finish();
rollback;
