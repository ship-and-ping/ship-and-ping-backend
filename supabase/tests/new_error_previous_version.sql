begin;
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();

-- T132 (20261214013200_T132_new_error_previous_version.sql): an error name is new when
-- the version the feature ran on right before did not have it. Trial 2026-12-14 (T114 ①):
-- the IndexError fbf6fbe sampled on 2026-12-05 kept the same IndexError, brought back
-- on 2026-12-14 after several clean versions, from opening.
insert into auth.users(id) values ('00000000-0000-0000-0000-000000013201');
insert into apps(id,owner_id,name) values
 ('00000000-0000-0000-0000-000000013201','00000000-0000-0000-0000-000000013201','회귀 시험 앱');
-- fbf6fbe: the 12/05 version that had the bug. older: a version two deploys back.
-- clean: the version right before the regression. regress: the new version.
insert into app_versions(app_id,version,first_seen_at,last_seen_at) values
 ('00000000-0000-0000-0000-000000013201','fbf6fbe',now()-interval '9 days 2 hours',now()-interval '9 days'),
 ('00000000-0000-0000-0000-000000013201','older',now()-interval '5 days',now()-interval '2 days'),
 ('00000000-0000-0000-0000-000000013201','clean',now()-interval '2 days',now()-interval '9 minutes'),
 ('00000000-0000-0000-0000-000000013201','regress',now()-interval '8 minutes',now());
insert into features(app_id,kind,name,route,method)
 select '00000000-0000-0000-0000-000000013201','auto',r,r,'GET' from unnest(array['/memo','/still','/older']) r;

-- Every feature: earlier versions served calm traffic, the previous one (clean) last.
insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,duration_sum_ms,hist)
 select f.app_id,f.id,v.version,date_bin('5 minutes',now()-v.age,'epoch'),60,0,0,600,array[60]||array_fill(0,array[15])
 from features f cross join (values ('fbf6fbe',interval '9 days'),('older',interval '2 days'),('clean',interval '1 hour')) v(version,age)
 where f.app_id='00000000-0000-0000-0000-000000013201';
insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,duration_sum_ms,hist)
 select app_id,id,'regress',date_bin('5 minutes',now(),'epoch'),42,4,0,420,array[42]||array_fill(0,array[15])
 from features where app_id='00000000-0000-0000-0000-000000013201';

-- The new version: four IndexError 500s at different minutes on every feature.
insert into error_samples(app_id,feature_id,version,at,error_kind,message,http_status)
 select f.app_id,f.id,'regress',now()-a.age,null,'IndexError',500
 from features f cross join unnest(array[interval '7 minutes',interval '5 minutes',interval '3 minutes',interval '1 minute']) a(age)
 where f.app_id='00000000-0000-0000-0000-000000013201';
-- Old samples of the same name: the 12/05 bug on every feature (nine days ago, still kept 30 days),
-- the previous version on /still, and the version two deploys back on /older.
insert into error_samples(app_id,feature_id,version,at,error_kind,message,http_status)
 select app_id,id,'fbf6fbe',now()-interval '9 days',null,'IndexError',500 from features
 where app_id='00000000-0000-0000-0000-000000013201';
insert into error_samples(app_id,feature_id,version,at,error_kind,message,http_status)
 select app_id,id,'clean',now()-interval '1 hour',null,'IndexError',500 from features
 where app_id='00000000-0000-0000-0000-000000013201' and route='/still';
insert into error_samples(app_id,feature_id,version,at,error_kind,message,http_status)
 select app_id,id,'older',now()-interval '2 days',null,'IndexError',500 from features
 where app_id='00000000-0000-0000-0000-000000013201' and route='/older';

create temp view regress_issues as
 select f.route,i.* from incidents i join features f on f.id=i.feature_id
 where i.app_id='00000000-0000-0000-0000-000000013201' and i.kind='failure' and i.closed_at is null;

select evaluate_all();

select results_eq($$select metric_at_open->>'failure_rule',metric_at_open->>'error_name',metric_at_open->>'previous_version',
 (metric_at_open->>'error_count')::int from regress_issues where route='/memo'$$,
 $$values ('new_error'::text,'IndexError'::text,'clean'::text,4)$$,
 'a fixed error that comes back opens: the 12/05 sample of an older version no longer hides it');
select is((select count(*) from regress_issues where route='/still'),0::bigint,
 'an error the previous version also had keeps the share rule');
select is((select metric_at_open->>'failure_rule' from regress_issues where route='/older'),'new_error',
 'only the previous version counts: an error two deploys back that the previous version fixed is new again');
select ok((select (metric_at_open->>'severity')::numeric<0.2 from regress_issues where route='/memo'),
 'the regression opens below the 20% failure share');

-- PR #118 review ①: ingest keeps the latest 20 samples per feature and version (4xx
-- included), so an occasional 5xx of the previous version can be pushed out. When the
-- previous version's 20 are full and the name is missing, every other version decides.
insert into auth.users(id) values ('00000000-0000-0000-0000-000000013202');
insert into apps(id,owner_id,name) values
 ('00000000-0000-0000-0000-000000013202','00000000-0000-0000-0000-000000013202','표본 밀림 시험 앱');
insert into app_versions(app_id,version,first_seen_at,last_seen_at) values
 ('00000000-0000-0000-0000-000000013202','older',now()-interval '5 days',now()-interval '2 days'),
 ('00000000-0000-0000-0000-000000013202','clean',now()-interval '2 days',now()-interval '9 minutes'),
 ('00000000-0000-0000-0000-000000013202','regress',now()-interval '8 minutes',now());
insert into features(app_id,kind,name,route,method)
 select '00000000-0000-0000-0000-000000013202','auto',r,r,'GET' from unnest(array['/pushed','/capped','/below']) r;
insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,duration_sum_ms,hist)
 select f.app_id,f.id,v.version,date_bin('5 minutes',now()-v.age,'epoch'),60,0,0,600,array[60]||array_fill(0,array[15])
 from features f cross join (values ('older',interval '2 days'),('clean',interval '1 hour')) v(version,age)
 where f.app_id='00000000-0000-0000-0000-000000013202';
insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,duration_sum_ms,hist)
 select app_id,id,'regress',date_bin('5 minutes',now(),'epoch'),42,4,0,420,array[42]||array_fill(0,array[15])
 from features where app_id='00000000-0000-0000-0000-000000013202';
insert into error_samples(app_id,feature_id,version,at,error_kind,message,http_status)
 select f.app_id,f.id,'regress',now()-a.age,null,'IndexError',500
 from features f cross join unnest(array[interval '7 minutes',interval '5 minutes',interval '3 minutes',interval '1 minute']) a(age)
 where f.app_id='00000000-0000-0000-0000-000000013202';
-- The previous version's kept samples are all 404s: 20 (the cap) on /pushed and /capped,
-- whose IndexError was pushed out; 19 on /below, which lost nothing.
insert into error_samples(app_id,feature_id,version,at,error_kind,message,http_status)
 select f.app_id,f.id,'clean',now()-interval '1 hour'+n*interval '1 second',null,'NotFound',404
 from features f cross join generate_series(1,20) n
 where f.app_id='00000000-0000-0000-0000-000000013202' and (f.route<>'/below' or n<=19);
-- The version two deploys back still has the IndexError on /pushed and /below.
insert into error_samples(app_id,feature_id,version,at,error_kind,message,http_status)
 select app_id,id,'older',now()-interval '2 days',null,'IndexError',500 from features
 where app_id='00000000-0000-0000-0000-000000013202' and route in ('/pushed','/below');

-- PR #118 review ②: A → B → A. app_versions keeps A's first first_seen_at, so B is
-- "newer" than A, yet B is the version the redeploy of A replaced.
insert into auth.users(id) values ('00000000-0000-0000-0000-000000013203');
insert into apps(id,owner_id,name) values
 ('00000000-0000-0000-0000-000000013203','00000000-0000-0000-0000-000000013203','다시 배포 시험 앱');
insert into app_versions(app_id,version,first_seen_at,last_seen_at) values
 ('00000000-0000-0000-0000-000000013203','base',now()-interval '2 days',now()-interval '6 hours'),
 ('00000000-0000-0000-0000-000000013203','A',now()-interval '6 hours',now()),
 ('00000000-0000-0000-0000-000000013203','B',now()-interval '3 hours',now());
insert into features(app_id,kind,name,route,method)
 select '00000000-0000-0000-0000-000000013203','auto',r,r,'GET' from unnest(array['/back','/rolling']) r;
-- base, then A's first run (5 hours ago), then B; A again now.
insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,duration_sum_ms,hist)
 select f.app_id,f.id,v.version,date_bin('5 minutes',now()-v.age,'epoch'),60,0,0,600,array[60]||array_fill(0,array[15])
 from features f cross join (values ('base',interval '7 hours'),('A',interval '5 hours'),('B',interval '1 hour')) v(version,age)
 where f.app_id='00000000-0000-0000-0000-000000013203';
insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,duration_sum_ms,hist)
 select app_id,id,'A',date_bin('5 minutes',now(),'epoch'),42,4,0,420,array[42]||array_fill(0,array[15])
 from features where app_id='00000000-0000-0000-0000-000000013203';
-- /rolling: B still serves next to A (a rolling deploy), so B is not what A replaced.
insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,duration_sum_ms,hist)
 select app_id,id,'B',date_bin('5 minutes',now(),'epoch'),30,0,0,300,array[30]||array_fill(0,array[15])
 from features where app_id='00000000-0000-0000-0000-000000013203' and route='/rolling';
insert into error_samples(app_id,feature_id,version,at,error_kind,message,http_status)
 select f.app_id,f.id,'A',now()-a.age,null,'IndexError',500
 from features f cross join unnest(array[interval '7 minutes',interval '5 minutes',interval '3 minutes',interval '1 minute']) a(age)
 where f.app_id='00000000-0000-0000-0000-000000013203';
-- A threw it on its first run and base threw it too; B fixed it.
insert into error_samples(app_id,feature_id,version,at,error_kind,message,http_status)
 select f.app_id,f.id,v.version,now()-v.age,null,'IndexError',500
 from features f cross join (values ('base',interval '7 hours'),('A',interval '5 hours')) v(version,age)
 where f.app_id='00000000-0000-0000-0000-000000013203';

create temp view later_issues as
 select f.route,i.* from incidents i join features f on f.id=i.feature_id
 where i.app_id in ('00000000-0000-0000-0000-000000013202','00000000-0000-0000-0000-000000013203')
  and i.kind='failure' and i.closed_at is null;

select evaluate_all();

select is((select count(*) from later_issues where route='/pushed'),0::bigint,
 'previous version at the 20-sample cap without the name: another version that still has it keeps the share rule');
select results_eq($$select metric_at_open->>'failure_rule',metric_at_open->>'previous_version' from later_issues where route='/capped'$$,
 $$values ('new_error'::text,'clean'::text)$$,
 'at the cap, a name no version has is still new');
select is((select metric_at_open->>'failure_rule' from later_issues where route='/below'),'new_error',
 'below the cap the previous version lost nothing: it alone decides, as before');
select results_eq($$select metric_at_open->>'failure_rule',metric_at_open->>'previous_version' from later_issues where route='/back'$$,
 $$values ('new_error'::text,'B'::text)$$,
 'A → B → A: the redeploy of A is compared with B, which fixed the error, and opens');
select is((select count(*) from later_issues where route='/rolling'),0::bigint,
 'a newer version still serving next to A is not the previous one: base, which had the error, is');

select * from finish();
rollback;
