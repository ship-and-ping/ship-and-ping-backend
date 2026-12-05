begin;
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();

-- T105 ① A new error name after a release opens a failure incident below 20%.
-- Python trial (2026-12-05): 42 memo reads on the new version, 4 IndexError 500,
-- the previous version had no failures at all.
insert into auth.users(id) values ('00000000-0000-0000-0000-000000001051'),('00000000-0000-0000-0000-000000001052'),
 ('00000000-0000-0000-0000-000000001055'),('00000000-0000-0000-0000-000000001056');
insert into apps(id,owner_id,name) values
 ('00000000-0000-0000-0000-000000001051','00000000-0000-0000-0000-000000001051','메모 시험 앱'),
 ('00000000-0000-0000-0000-000000001052','00000000-0000-0000-0000-000000001052','오래된 배포 앱'),
 ('00000000-0000-0000-0000-000000001055','00000000-0000-0000-0000-000000001055','딱 하루 앱'),
 ('00000000-0000-0000-0000-000000001056','00000000-0000-0000-0000-000000001056','하루 넘은 앱');
insert into app_versions(app_id,version,first_seen_at,last_seen_at) select id,'old',now()-interval '3 days',now()-interval '9 minutes' from apps;
insert into app_versions(app_id,version,first_seen_at,last_seen_at)
 select id,'new',case name when '메모 시험 앱' then now()-interval '8 minutes' when '딱 하루 앱' then now()-interval '24 hours'
  when '하루 넘은 앱' then now()-interval '24 hours 1 minute' else now()-interval '2 days' end,now() from apps;
insert into features(app_id,kind,name,route,method)
 select a.id,'auto',r,r,case when r='*' then '*' else 'GET' end from apps a cross join unnest(array[
  '/memo','/usual','/client','/burst','/minute-burst','/spread','/thin','/no-history','/rate','*']) r;

-- Every feature: 60 calm requests on the previous version, then traffic on the new one.
insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,duration_sum_ms,hist)
 select f.app_id,f.id,'old',date_bin('5 minutes',now(),'epoch')-interval '1 hour',60,0,0,600,array[60]||array_fill(0,array[15])
 from features f where f.route<>'/no-history';
with traffic(route,total,failures,client_errors) as (values
 ('/memo',42,4,0),('/usual',42,4,0),('/client',42,0,4),('/burst',42,3,0),('/minute-burst',42,3,0),('/spread',42,3,0),('/thin',18,3,0),('/no-history',42,4,0),
 ('/rate',10,5,0),('*',42,4,0))
insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,duration_sum_ms,hist)
 select f.app_id,f.id,'new',date_bin('5 minutes',now(),'epoch'),t.total,t.failures,t.client_errors,t.total*10,
  array[t.total]||array_fill(0,array[15])
 from traffic t join features f on f.route=t.route;

-- Error samples on the new version: the same name at different moments.
insert into error_samples(app_id,feature_id,version,at,error_kind,message,http_status)
 select f.app_id,f.id,'new',now()-s.age,null,s.message,s.status
 from (values
  ('/memo','IndexError',500,interval '7 minutes'),('/memo','IndexError',500,interval '5 minutes'),
  ('/memo','IndexError',500,interval '3 minutes'),('/memo','IndexError',500,interval '1 minute'),
  ('/usual','IndexError',500,interval '7 minutes'),('/usual','IndexError',500,interval '5 minutes'),
  ('/usual','IndexError',500,interval '3 minutes'),('/usual','IndexError',500,interval '1 minute'),
  ('/client','NotFound',404,interval '7 minutes'),('/client','NotFound',404,interval '5 minutes'),
  ('/client','NotFound',404,interval '3 minutes'),('/client','NotFound',404,interval '1 minute'),
  -- Three samples written by one burst in the same second are a single moment.
  ('/burst','IndexError',500,interval '2 minutes'),('/burst','IndexError',500,interval '2 minutes'),
  ('/burst','IndexError',500,interval '2 minutes'),
  ('/thin','IndexError',500,interval '5 minutes'),('/thin','IndexError',500,interval '3 minutes'),
  ('/thin','IndexError',500,interval '1 minute'),
  ('/no-history','IndexError',500,interval '5 minutes'),('/no-history','IndexError',500,interval '3 minutes'),
  ('/no-history','IndexError',500,interval '1 minute'),
  ('/rate','IndexError',500,interval '5 minutes'),('/rate','IndexError',500,interval '3 minutes'),
  ('/rate','IndexError',500,interval '1 minute'),
  ('*','IndexError',500,interval '5 minutes'),('*','IndexError',500,interval '3 minutes'),
  ('*','IndexError',500,interval '1 minute')) s(route,message,status,age)
 join features f on f.route=s.route;
-- A burst right after a deploy: three different seconds inside one minute.
-- A spread: two minutes only, but the first and the last sample are 5m50s apart.
insert into error_samples(app_id,feature_id,version,at,error_kind,message,http_status)
 select f.app_id,f.id,'new',date_trunc('minute',now())+s.offset_at,null,'IndexError',500
 from (values
  ('/minute-burst',interval '-2 minutes' + interval '5 seconds'),('/minute-burst',interval '-2 minutes' + interval '10 seconds'),
  ('/minute-burst',interval '-2 minutes' + interval '15 seconds'),
  ('/spread',interval '-6 minutes' + interval '10 seconds'),('/spread',interval '-6 minutes' + interval '20 seconds'),
  ('/spread',interval '0')) s(route,offset_at)
 join features f on f.route=s.route;
-- The previous version already had the same error now and then.
insert into error_samples(app_id,feature_id,version,at,error_kind,message,http_status)
 select app_id,id,'old',now()-interval '1 hour',null,'IndexError',500 from features where route='/usual';

create temp view failure_issues as
 select a.name app,f.route,i.* from incidents i join features f on f.id=i.feature_id join apps a on a.id=i.app_id
 where i.kind='failure' and i.closed_at is null;

select evaluate_all();

select results_eq($$select status,metric_at_open->>'failure_rule',metric_at_open->>'error_name',
 (metric_at_open->>'error_count')::int,(metric_at_open->>'total')::int,(metric_at_open->>'failures')::int,
 metric_at_open->>'previous_version',opened_version
 from failure_issues where app='메모 시험 앱' and route='/memo'$$,
 $$values ('open'::text,'new_error'::text,'IndexError'::text,4,42,4,'old'::text,'new'::text)$$,
 'the trial case opens: 4 IndexError in 42 reads, none on the previous version');
select ok((select (metric_at_open->>'severity')::numeric<0.2 from failure_issues where app='메모 시험 앱' and route='/memo'),
 'opens below the 20% failure share');
select is((select count(*) from failure_issues where app='메모 시험 앱' and route='/usual'),0::bigint,
 'an error the previous version already had keeps the usual rule');
select is((select count(*) from failure_issues where app='메모 시험 앱' and route='/client'),0::bigint,'4xx never counts as a new error');
select is((select count(*) from failure_issues where app='메모 시험 앱' and route='/burst'),0::bigint,
 'three samples in one second are one moment, not a repeat');
select is((select count(*) from failure_issues where app='메모 시험 앱' and route='/minute-burst'),0::bigint,
 'three different seconds inside one minute right after a deploy are a passing burst, not a repeat');
select results_eq($$select metric_at_open->>'failure_rule',(metric_at_open->>'error_count')::int
 from failure_issues where app='메모 시험 앱' and route='/spread'$$,$$values ('new_error'::text,3)$$,
 'samples five minutes or more apart are a repeat even within two different minutes');
select is((select count(*) from failure_issues where app='메모 시험 앱' and route='/thin'),0::bigint,
 'fewer than twenty requests on the new version is too few to judge (3 of 18 stays under 20%)');
select is((select count(*) from failure_issues where app='메모 시험 앱' and route='/no-history'),0::bigint,
 'without twenty requests on a previous version the error cannot be called new');
select is((select count(*) from failure_issues where route='*'),0::bigint,'the mixed other bucket stays out');
select is((select count(*) from failure_issues where app='오래된 배포 앱'),1::bigint,
 'a version first seen more than a day ago is no longer a fresh release');
select is((select metric_at_open->>'failure_rule' from failure_issues where app='오래된 배포 앱'),null,
 'only the existing share rule opened on the old release');
select is((select metric_at_open->>'failure_rule' from failure_issues where app='딱 하루 앱' and route='/memo'),'new_error',
 'a version first seen exactly 24 hours ago is still a fresh release');
select is((select count(*) from failure_issues where app='하루 넘은 앱' and route='/memo'),0::bigint,
 'a version first seen 24 hours and one minute ago is not');
select ok((select metric_at_open->>'failure_rule' is null and (metric_at_open->>'failures')::int=5
 from failure_issues where app='메모 시험 앱' and route='/rate'),'a share above 20% keeps its own rule and numbers');
select ok((select first_failure_at is not null from failure_issues where app='메모 시험 앱' and route='/memo'),
 'the onset is recorded for the request');

-- Opening twice is not possible while the incident is open.
select evaluate_all();
select is((select count(*) from incidents i join features f on f.id=i.feature_id where f.route='/memo' and i.app_id='00000000-0000-0000-0000-000000001051'),
 1::bigint,'the next run keeps one incident');

-- A new version that fixes the bug resolves the incident by the usual five successes.
insert into app_versions(app_id,version) values ('00000000-0000-0000-0000-000000001051','fixed');
update incidents set opened_at=now()-interval '20 minutes' where app_id='00000000-0000-0000-0000-000000001051';
insert into private.latest_results(app_id,feature_id,version,received_at,position,ms,success)
 select app_id,id,'fixed',clock_timestamp(),n,10,true from features cross join generate_series(1,5) n
 where route='/memo' and app_id='00000000-0000-0000-0000-000000001051';
select evaluate_all();
select results_eq($$select i.status,i.resolved_version from incidents i join features f on f.id=i.feature_id
 where f.route='/memo' and i.app_id='00000000-0000-0000-0000-000000001051'$$,
 $$values ('resolved'::text,'fixed'::text)$$,'five successes on a new version resolve a new error');

-- After the close the same old samples cannot open it again.
select evaluate_all();
select is((select count(*) from incidents i join features f on f.id=i.feature_id where f.route='/memo' and i.app_id='00000000-0000-0000-0000-000000001051'),
 1::bigint,'samples before the close cannot reopen');

select * from finish();
rollback;
