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
  ('/batch-new','POST'),('/regressed','GET'),('/established','GET'),('/cap','GET'),('*','*')) f(route,method);

-- One occupied bin with its mean: the evaluation reads the mean as the median.
with traffic(route,age,n,ms,bin) as (values
 ('/new-slow',interval '0',6,3000,10),
 ('/new-fast',interval '0',6,300,4),
 ('/few',interval '0',4,3000,10),
 ('/upload-known',interval '1 day',20,2500,10),('/upload-known',interval '0',6,2500,10),
 ('/upload-new',interval '0',6,2500,10),
 ('/batch-new',interval '0',6,2500,10),
 ('/regressed',interval '1 day',20,200,3),('/regressed',interval '0',6,1500,8),
 ('/established',interval '1 day',30,200,3),('/established',interval '0',6,1400,8),
 ('/cap',interval '0',6,9000,13),
 ('*',interval '0',6,3000,10)
)
insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,duration_sum_ms,hist)
 select f.app_id,f.id,'v1',date_bin('5 minutes',now(),'epoch')-t.age,t.n,0,0,t.n*t.ms,
  array_fill(0,array[t.bin-1])||array[t.n]||array_fill(0,array[16-t.bin])
 from traffic t join features f using(route);

create temp view slow_issues as
 select f.route,i.* from incidents i join features f on f.id=i.feature_id where i.kind='slow';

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

-- Earlier records of the same feature act as a provisional baseline.
select results_eq($$select metric_at_open->>'slow_rule',(metric_at_open->>'baseline_p50')::int,
 (metric_at_open->>'baseline_p95')::int,(metric_at_open->>'baseline_samples')::int,(metric_at_open->>'threshold')::int
 from slow_issues where route='/regressed'$$,
 $$values ('provisional',200,200,20,5000)$$,
 'twenty earlier successes form a provisional baseline for the relative rule');
select is((select count(*) from slow_issues where route='/upload-known'),0::bigint,
 'a feature that has always taken 2.5 seconds is normal against its own earlier records');

-- (라) Rules A and B keep their labels and precedence.
select results_eq($$select route,metric_at_open->>'slow_rule' from slow_issues
 where route in ('/established','/cap') order by route$$,
 $$values ('/cap','absolute'),('/established','relative')$$,
 'the five-second cap and the learned baseline still decide first');

select is((select count(*) from slow_issues),6::bigint,'exactly the six slow features open');
select evaluate_all();
select is((select count(*) from slow_issues),6::bigint,'a second evaluation opens nothing new');
select is((select count(*) from notifications n join slow_issues i on i.id=n.incident_id where n.event<>'open'),
 0::bigint,'steady slowness sends no further notification');

-- (다) A feature that is simply slow alerts once. After its owner dismisses it,
-- or it goes quiet, the floor does not reopen it.
update incidents set status='dismissed',opened_at=now()-interval '2 hours',closed_at=now()-interval '1 hour',
 dismissed_until=now()-interval '1 minute' where id=(select id from slow_issues where route='/upload-new');
update incidents set status='quiet',opened_at=now()-interval '3 hours',closed_at=now()-interval '2 hours'
 where id=(select id from slow_issues where route='/batch-new');
select evaluate_all();
select results_eq($$select route,count(*),count(*) filter(where status='open') from slow_issues
 where route in ('/upload-new','/batch-new') group by route order by route$$,
 $$values ('/batch-new',1::bigint,0::bigint),('/upload-new',1::bigint,0::bigint)$$,
 'dismissed and quiet floor incidents are not reopened by the same slow traffic');

-- (마) Five results on a new version close it, and only results under the floor count.
update incidents set opened_at=now()-interval '20 minutes' where id=(select id from slow_issues where route='/new-slow');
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

-- A verified fix shows the feature can be fast, so a later regression may open again.
update incidents set opened_at=now()-interval '3 hours',closed_at=now()-interval '2 hours'
 where id=(select id from slow_issues where route='/new-slow');
select evaluate_all();
select results_eq($$select count(*),count(*) filter(where status='open') from slow_issues where route='/new-slow'$$,
 $$values (2::bigint,1::bigint)$$,'a resolved floor incident does not block a later one');

select * from finish();
rollback;
