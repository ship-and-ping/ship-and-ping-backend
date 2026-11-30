begin;
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();

insert into auth.users(id) values ('00000000-0000-0000-0000-000000000088');
insert into apps(owner_id,name) values ('00000000-0000-0000-0000-000000000088','브라우저 시험 앱');
create temp table surge_app as select id from apps where owner_id='00000000-0000-0000-0000-000000000088';
insert into app_versions(app_id,version) select id,'v1' from surge_app;
insert into features(app_id,kind,name,route,method)
 select a.id,'auto',r,r,case when r='*' then '*' else 'GET' end from surge_app a cross join unnest(array[
  '/todo','/lookup','/lookup-55','/auth','/limited','/mixed','/broken','/both','/never-worked',
  '/worked-first','/sparse-normal','/thin-usual','/outage-usual','*']) r;

-- One bucket a day ago is the usual record; the current bucket is the recent window.
with traffic(route,age,total,failures,client_errors) as (values
 -- (가) Usually no 4xx, now 60% 404.
 ('/todo',interval '1 day',40,0,0),('/todo',interval '0',10,0,6),
 -- (나) A lookup where 30% of requests usually ask for a missing item.
 ('/lookup',interval '1 day',100,0,30),('/lookup',interval '0',20,0,7),
 ('/lookup-55',interval '1 day',100,0,30),('/lookup-55',interval '0',20,0,11),
 -- (다) Sign-in, permission and rate-limit responses.
 ('/auth',interval '1 day',40,0,0),('/auth',interval '0',12,0,10),
 ('/limited',interval '1 day',40,0,0),('/limited',interval '0',12,0,10),
 ('/mixed',interval '1 day',40,0,0),('/mixed',interval '0',12,0,10),
 -- (라) 5xx failures keep their rule, also when 4xx surges at the same time.
 ('/broken',interval '1 day',40,0,0),('/broken',interval '0',10,5,0),
 ('/both',interval '1 day',40,0,0),('/both',interval '0',20,5,12),
 -- (바) No usual record.
 ('/never-worked',interval '0',6,0,6),
 ('/worked-first',interval '20 minutes',2,0,0),('/worked-first',interval '0',10,0,10),
 ('/sparse-normal',interval '20 minutes',3,0,0),('/sparse-normal',interval '0',5,0,5),
 ('/thin-usual',interval '1 day',19,0,0),('/thin-usual',interval '0',10,0,6),
 -- The usual 4xx share leaves out an earlier failure incident.
 ('/outage-usual',interval '2 days',40,0,0),('/outage-usual',interval '1 day',40,0,40),('/outage-usual',interval '0',10,0,6),
 ('*',interval '1 day',40,0,0),('*',interval '0',10,0,10)
)
insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,duration_sum_ms,hist)
 select f.app_id,f.id,'v1',date_bin('5 minutes',now(),'epoch')-t.age,t.total,t.failures,t.client_errors,t.total*100,
  array[0,0,t.total]||array_fill(0,array[13])
 from traffic t join features f on f.route=t.route and f.app_id=(select id from surge_app);
insert into error_samples(app_id,feature_id,version,at,error_kind,message,http_status)
 select f.app_id,f.id,'v1',now()-interval '1 minute',null,'NotFound',s.status
 from (values ('/todo',404,6),('/auth',401,5),('/auth',403,5),('/limited',429,10),('/mixed',401,2),('/mixed',404,8))
  s(route,status,n) join features f on f.route=s.route and f.app_id=(select id from surge_app)
 cross join generate_series(1,s.n);
insert into incidents(app_id,feature_id,kind,status,opened_at,closed_at,opened_version,resolved_version,metric_at_open,metric_worst)
 select app_id,id,'failure','resolved',now()-interval '1 day 1 hour',now()-interval '23 hours','v1','v1',
  '{"source":"client","total":40,"failures":40,"severity":1}','{"source":"client","total":40,"failures":40,"severity":1}'
 from features where route='/outage-usual' and app_id=(select id from surge_app);

create temp view failure_issues as
 select f.route,i.* from incidents i join features f on f.id=i.feature_id
 where i.kind='failure' and i.app_id=(select id from surge_app) and i.closed_at is null;

select evaluate_all();

-- (가) Usually no 404, now 60%: opens with the rule and the numbers a request can quote.
select results_eq($$select status,metric_at_open->>'failure_rule',(metric_at_open->>'client_errors')::int,
 (metric_at_open->>'total')::int,(metric_at_open->>'client_error_ratio')::numeric,
 (metric_at_open->>'usual_client_error_ratio')::numeric,(metric_at_open->>'usual_total')::int,
 (metric_at_open->>'client_error_threshold')::numeric,metric_at_open->>'client_error_basis',
 (metric_at_open->>'http_status')::int,opened_version from failure_issues where route='/todo'$$,
 $$values ('open','client_error_surge',6,10,0.6,0::numeric,40,0.5,'usual',404,'v1')$$,
 'a feature that rarely answers 4xx opens at 60% 404 and records its usual share');
select ok((select first_failure_at is not null and first_failure_at<=now() from failure_issues where route='/todo'),
 'the surge dates its onset from the first 4xx bucket');

-- (나) A feature that usually answers 30% 4xx stays closed at 35%, and at 55% (needs 60%).
select is((select count(*) from failure_issues where route in ('/lookup','/lookup-55')),0::bigint,
 'a 4xx share under twice the usual share does not open');

-- (다) 401, 403 and 429 are left out; a 404 surge mixed with a few 401s still opens.
select is((select count(*) from failure_issues where route in ('/auth','/limited')),0::bigint,
 'sign-in, permission and rate-limit responses do not count as a surge');
select results_eq($$select (metric_at_open->>'client_errors')::int,(metric_at_open->>'excluded_client_errors')::int,
 (metric_at_open->>'http_status')::int from failure_issues where route='/mixed'$$,
 $$values (8,2,404)$$,'sampled 401s are taken out of the count and the rest opens');

-- (라) The 5xx rule decides first and keeps its own metrics.
select results_eq($$select route,metric_at_open->>'failure_rule',(metric_at_open->>'failures')::int
 from failure_issues where route in ('/broken','/both') order by route$$,
 $$values ('/both',null::text,5),('/broken',null::text,5)$$,
 'a 5xx failure opens by the existing rule, also when 4xx surges with it');

-- (바) Without a usual record only a feature that worked opens, and only at 80%.
select results_eq($$select route,metric_at_open->>'client_error_basis',(metric_at_open->>'client_error_threshold')::numeric,
 metric_at_open->>'usual_client_error_ratio' from failure_issues where route in ('/worked-first','/never-worked','/sparse-normal','/thin-usual')$$,
 $$values ('/worked-first','no_baseline',0.8,null::text)$$,
 'no usual record: 83% after earlier successes opens; never worked, 62% or 19 earlier requests do not');
select is((select count(*) from failure_issues where route='*'),0::bigint,'the overflow feature never opens on 4xx');
select results_eq($$select (metric_at_open->>'usual_total')::int,(metric_at_open->>'usual_client_error_ratio')::numeric
 from failure_issues where route='/outage-usual'$$,$$values (40,0::numeric)$$,
 'requests during an earlier failure incident stay out of the usual share');

select is((select count(*) from failure_issues),6::bigint,'exactly six failure incidents open');
select evaluate_all();
select is((select count(*) from failure_issues),6::bigint,'a second evaluation opens nothing new');
select is((select count(*) from notifications n join failure_issues i on i.id=n.incident_id where n.event<>'open'),
 0::bigint,'a steady surge sends no further notification');

-- (마) Five successes on a new version close it, unless that version still answers 4xx.
update incidents set opened_at=now()-interval '20 minutes'
 where id in (select id from failure_issues where route in ('/todo','/worked-first'));
insert into app_versions(app_id,version) select id,'v2' from surge_app;
insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,duration_sum_ms,hist)
 select f.app_id,f.id,'v2',date_bin('5 minutes',now(),'epoch'),t.total,0,t.errors,t.total*100,array[0,0,t.total]||array_fill(0,array[13])
 from (values ('/todo',11,6),('/worked-first',6,1)) t(route,total,errors)
 join features f on f.route=t.route and f.app_id=(select id from surge_app);
insert into private.latest_results(app_id,feature_id,version,received_at,position,ms,success)
 select f.app_id,f.id,'v2',now()-interval '1 minute',n,100,true from features f cross join generate_series(1,5) n
 where f.route in ('/todo','/worked-first') and f.app_id=(select id from surge_app);
select evaluate_all();
select results_eq($$select route,status,resolved_version from incidents i join features f on f.id=i.feature_id
 where f.route in ('/todo','/worked-first') and i.kind='failure' order by route$$,
 $$values ('/todo','open',null::text),('/worked-first','resolved','v2')$$,
 'five successes resolve on a fixed version; a version still answering 55% 404 does not');
select is((select consecutive_successes from private.verification_progress(
 (select i from incidents i join features f on f.id=i.feature_id where f.route='/todo' and i.kind='failure'))),0,
 'the progress shown for a version still in the surge stays at zero');

select * from finish();
rollback;
