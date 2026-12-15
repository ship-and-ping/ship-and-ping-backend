begin;
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();

insert into auth.users(id) values ('00000000-0000-0000-0000-000000000083');
insert into apps(owner_id,name) select id,'first day' from auth.users;
insert into app_versions(app_id,version) select id,'v1' from apps;
insert into features(app_id,kind,name,route,method)
 select a.id,'auto',f.route,f.route,f.method from apps a cross join (values
  ('/new-slow','GET'),('/new-fast','GET'),('/few','GET'),('/upload-known','POST'),('/upload-new','POST'),
  ('/batch-new','POST'),('/regressed','GET'),('/established','GET'),('/cap','GET'),('/queued-new','GET'),
  ('/nineteen','GET'),('/late-detect','GET'),('/outage-excluded','GET'),('/dismissed-old','GET'),
  ('/dismissed-week','GET'),('/was-capped','GET'),('/quiet-old','GET'),('/quiet-week','GET'),
  ('/exact-floor','GET'),('/under-floor','GET'),('*','*')) f(route,method);
insert into features(app_id,kind,feature_key,name)
 select id,'deep',label,label from apps cross join unnest(array['deep-new','deep-regressed']) label;

-- One occupied bin with its mean: the evaluation reads the mean as the median.
with traffic(route,age,n,ms,bin) as (values
 ('/new-slow',interval '0',6,3000,10),
 ('/new-fast',interval '0',6,300,4),
 ('/few',interval '0',4,3000,10),
 ('/upload-known',interval '1 day',20,2500,10),('/upload-known',interval '0',6,2500,10),
 ('/upload-new',interval '0',6,2500,10),
 ('/batch-new',interval '0',6,2500,10),
 -- T135: earlier records at 100 ms, so the relative rule opens from ten times, 1,000 ms.
 ('/regressed',interval '1 day',20,100,2),('/regressed',interval '0',6,1500,8),
 ('/established',interval '1 day',30,100,2),('/established',interval '0',6,1400,8),
 ('/cap',interval '0',6,9000,13),
 ('/queued-new',interval '0',6,3000,10),
 ('/nineteen',interval '1 day',19,200,3),('/nineteen',interval '0',6,2500,10),
 -- Slowness that began half an hour before it was detected.
 ('/late-detect',interval '1 day',20,100,2),('/late-detect',interval '30 minutes',3,1500,8),
 ('/late-detect',interval '0',6,1500,8),
 -- Five slow successes recorded while an earlier incident was open.
 ('/outage-excluded',interval '2 days',20,100,2),('/outage-excluded',interval '1 day',5,3000,10),
 ('/outage-excluded',interval '0',6,1500,8),
 ('/dismissed-old',interval '0',6,2500,10),('/dismissed-week',interval '0',6,2500,10),
 ('/quiet-old',interval '0',6,2500,10),('/quiet-week',interval '0',6,2500,10),
 ('/was-capped',interval '0',6,3000,10),
 -- The floor itself: a median of exactly two seconds reaches it, one millisecond less does not.
 ('/exact-floor',interval '0',6,2000,9),('/under-floor',interval '0',6,1999,9),
 ('*',interval '0',6,3000,10)
)
insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,duration_sum_ms,hist)
 select f.app_id,f.id,'v1',date_bin('5 minutes',now(),'epoch')-t.age,t.n,0,0,t.n*t.ms,
  array_fill(0,array[t.bin-1])||array[t.n]||array_fill(0,array[16-t.bin])
 from traffic t join features f using(route);
-- A feature whose agent reports queue time is judged on the queue-inclusive basis.
insert into private.queue_success_5m(app_id,feature_id,version,bucket,n,sum_ms,lo,hi,hist,counts,slow_count,threshold_ms)
 select s.app_id,s.feature_id,s.version,s.bucket,s.total,s.duration_sum_ms,3000,3000,s.hist,'{"3000":6}'::jsonb,0,5000
 from stats_5m s join features f on f.id=s.feature_id where f.route='/queued-new';
insert into attempts(app_id,feature_id,version,attempt_id,status,started_at,ended_at,duration_ms)
 select f.app_id,f.id,'v1',gen_random_uuid(),'success',now()-t.age-t.ms*interval '1 ms',now()-t.age,t.ms
 from (values ('deep-new',interval '2 minutes',6,3000),('deep-regressed',interval '1 day',20,100),
  ('deep-regressed',interval '2 minutes',6,1500)) t(label,age,n,ms)
 join features f on f.feature_key=t.label cross join generate_series(1,t.n);
-- An incident closed a day ago, and one opened by the cap before the floor existed.
insert into incidents(app_id,feature_id,kind,status,opened_at,closed_at,opened_version,resolved_version,metric_at_open,metric_worst)
 select app_id,id,'slow','resolved',now()-interval '1 day 1 hour',now()-interval '23 hours','v1','v1',
  '{"source":"client","slow_rule":"absolute","threshold":5000,"p50":3000,"severity":1}',
  '{"source":"client","slow_rule":"absolute","threshold":5000,"p50":3000,"severity":1}'
 from features where route='/outage-excluded';
insert into incidents(app_id,feature_id,kind,status,opened_at,opened_version,metric_at_open,metric_worst,last_notified_at)
 select app_id,id,'slow','open',now()-interval '1 hour','v1',
  '{"source":"client","slow_rule":"absolute","threshold":5000,"p50":6000,"total":6,"slow":6,"severity":1.2}',
  '{"source":"client","slow_rule":"absolute","threshold":5000,"p50":6000,"total":6,"slow":6,"severity":1.2}',now()-interval '1 hour'
 from features where route='/was-capped';

create temp view slow_issues as
 select coalesce(f.route,f.feature_key) route,i.* from incidents i join features f on f.id=i.feature_id where i.kind='slow';

select evaluate_all();

-- (가) No usual speed on record: six successes at three seconds open an incident.
select results_eq($$select status,metric_at_open->>'slow_rule',(metric_at_open->>'floor_ms')::int,
 (metric_at_open->>'threshold')::int,(metric_at_open->>'p50')::int,(metric_at_open->>'total')::int,
 metric_at_open->>'baseline_p95' from slow_issues where route='/new-slow'$$,
 $$values ('open','no_baseline',2000,2000,3000,6,null::text)$$,
 'a feature without a baseline opens at a three-second median and records the two-second floor');
select is((select first_slow_bucket from slow_issues where route='/new-slow'),
 date_bin('5 minutes',now(),'epoch'),'the floor rule records the first bucket whose median reached it');

-- (나) Fast or thin traffic stays closed.
select is((select count(*) from slow_issues where route in ('/new-fast','/few','*')),0::bigint,
 '0.3 seconds, four samples, and the overflow feature do not open');
select results_eq($$select route,count(*),min(metric_at_open->>'slow_rule'),min((metric_at_open->>'p50')::int)
 from slow_issues where route in ('/exact-floor','/under-floor') group by route order by route$$,
 $$values ('/exact-floor',1::bigint,'no_baseline',2000)$$,
 'a median of exactly two seconds opens on the floor and 1999ms does not');

-- Earlier records of the same feature act as a provisional baseline.
select results_eq($$select metric_at_open->>'slow_rule',(metric_at_open->>'baseline_p50')::int,
 (metric_at_open->>'baseline_p95')::int,(metric_at_open->>'baseline_samples')::int,(metric_at_open->>'threshold')::int
 from slow_issues where route='/regressed'$$,
 $$values ('provisional',100,100,20,5000)$$,
 'twenty earlier successes form a provisional baseline for the relative rule');
select is((select count(*) from slow_issues where route='/upload-known'),0::bigint,
 'a feature that has always taken 2.5 seconds is normal against its own earlier records');
select results_eq($$select route,metric_at_open->>'slow_rule',(metric_at_open->>'baseline_samples')::int
 from slow_issues where route in ('/nineteen','/late-detect','/outage-excluded') and status='open' order by route$$,
 $$values ('/late-detect','provisional',20),('/nineteen','no_baseline',null::int),('/outage-excluded','provisional',20)$$,
 'nineteen earlier successes are too few; the last hour and earlier incident windows stay out of the provisional baseline');

-- An incident the cap opened before this rule keeps the cap's recovery path.
select results_eq($$select count(*),min(metric_worst->>'slow_rule'),bool_and(below_since is not null)
 from slow_issues where route='/was-capped'$$,
 $$values (1::bigint,'absolute',true)$$,
 'an open cap incident under the cap starts its quiet countdown even with a median above the floor');

-- (라) Rules A and B keep their labels and precedence.
select results_eq($$select route,metric_at_open->>'slow_rule' from slow_issues
 where route in ('/established','/cap') order by route$$,
 $$values ('/cap','absolute'),('/established','relative')$$,
 'the five-second cap and the learned baseline still decide first');

-- Deep features and queue-inclusive timings follow the same two fallbacks.
select results_eq($$select route,metric_at_open->>'slow_rule',metric_at_open->>'timing_basis',
 (metric_at_open->>'baseline_samples')::int,first_slow_bucket is not null from slow_issues
 where route in ('deep-new','deep-regressed','/queued-new') order by route collate "C"$$,
 $$values ('/queued-new','no_baseline','inclusive',null::int,true),('deep-new','no_baseline','deep',null::int,true),
  ('deep-regressed','provisional','deep',20,true)$$,
 'deep and queue-inclusive features record the fallback rule, their timing basis and the onset');

select is((select count(*) from slow_issues where status='open'),18::bigint,'exactly the eighteen slow features open');
select evaluate_all();
select is((select count(*) from slow_issues where status='open'),18::bigint,'a second evaluation opens nothing new');
select is((select count(*) from notifications n join slow_issues i on i.id=n.incident_id where n.event<>'open'),
 0::bigint,'steady slowness sends no further notification');

-- (다) A feature that is simply slow alerts once. After its owner dismisses it, or
-- it goes quiet, the floor does not reopen it on the same version within seven days.
update incidents set status='dismissed',opened_at=now()-interval '2 hours',closed_at=now()-interval '1 hour',
 dismissed_until=now()-interval '1 minute' where id=(select id from slow_issues where route='/upload-new');
update incidents set status='dismissed',opened_version='v0',opened_at=now()-interval '2 hours',
 closed_at=now()-interval '1 hour',dismissed_until=now()-interval '1 minute'
 where id=(select id from slow_issues where route='/dismissed-old');
update incidents set status='dismissed',opened_at=now()-interval '8 days',closed_at=now()-interval '8 days',
 dismissed_until=now()-interval '7 days' where id=(select id from slow_issues where route='/dismissed-week');
-- Quiet only means two hours below the floor, which no traffic at all also gives:
-- a slow feature used in a burst once a day would otherwise alert at every burst.
update incidents set status='quiet',opened_at=now()-interval '3 hours',closed_at=now()-interval '2 hours'
 where id=(select id from slow_issues where route='/batch-new');
update incidents set status='quiet',opened_version='v0',opened_at=now()-interval '3 hours',
 closed_at=now()-interval '2 hours' where id=(select id from slow_issues where route='/quiet-old');
update incidents set status='quiet',opened_at=now()-interval '8 days',closed_at=now()-interval '8 days'
 where id=(select id from slow_issues where route='/quiet-week');
select evaluate_all();
select results_eq($$select route,count(*),count(*) filter(where status='open') from slow_issues
 where route in ('/upload-new','/dismissed-old','/dismissed-week','/batch-new','/quiet-old','/quiet-week')
 group by route order by route$$,
 $$values ('/batch-new',1::bigint,0::bigint),('/dismissed-old',2::bigint,1::bigint),
  ('/dismissed-week',2::bigint,1::bigint),('/quiet-old',2::bigint,1::bigint),('/quiet-week',2::bigint,1::bigint),
  ('/upload-new',1::bigint,0::bigint)$$,
 'a dismissed or quiet floor incident on the same version within seven days keeps the floor closed');

-- (마) Five results on a new version close it, and only results under the floor count.
update incidents set opened_at=now()-interval '20 minutes'
 where id in (select id from slow_issues where route in ('/new-slow','/regressed'));
insert into app_versions(app_id,version) select id,'v2' from apps;
insert into private.latest_results(app_id,feature_id,version,received_at,position,ms,success)
 select app_id,id,'v2',now()-interval '2 minutes',n,2500,true from features cross join generate_series(1,5) n
 where route='/new-slow';
select evaluate_all();
select is((select status from slow_issues where route='/new-slow'),'open',
 'five results of 2.5 seconds on the new version are still above the floor');
insert into private.latest_results(app_id,feature_id,version,received_at,position,ms,success)
 select app_id,id,'v2',now()-interval '1 minute',n,300,true from features cross join generate_series(6,10) n
 where route='/new-slow';
select evaluate_all();
select results_eq($$select status,resolved_version from slow_issues where route='/new-slow'$$,
 $$values ('resolved','v2')$$,'five results under the floor on the new version resolve the incident');
-- A provisional incident resolves inside its provisional range (p50·p95 100 → 999ms or less).
insert into private.latest_results(app_id,feature_id,version,received_at,position,ms,success)
 select app_id,id,'v2',now()-interval '1 minute',n,600,true from features cross join generate_series(1,5) n
 where route='/regressed';
select evaluate_all();
select results_eq($$select status,resolved_version from slow_issues where route='/regressed'$$,
 $$values ('resolved','v2')$$,'five results inside the provisional range on the new version resolve the incident');

-- A verified fix shows the feature can be fast, so a later regression may open again.
update incidents set opened_at=now()-interval '3 hours',closed_at=now()-interval '2 hours'
 where id=(select id from slow_issues where route='/new-slow');
select evaluate_all();
select results_eq($$select count(*),count(*) filter(where status='open') from slow_issues where route='/new-slow'$$,
 $$values (2::bigint,1::bigint)$$,'a resolved floor incident does not block a later one');

select * from finish();
rollback;
