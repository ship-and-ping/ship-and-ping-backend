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
  '/worked-first','/sparse-normal','/thin-usual','/outage-usual','/bare-404','/bare-429','/auth-flood','/signout',
  '/case-a','/case-b','/case-c','/legacy','/legacy-zero','/signin-usual','*']) r;

-- One bucket a day ago is the usual record; the current bucket is the recent window.
-- excluded counts the 401/403/429 inside client_errors; NULL is a bucket from an older collector.
with traffic(route,age,total,failures,client_errors,excluded) as (values
 -- (가) Usually no 4xx, now 60% 404.
 ('/todo',interval '1 day',40,0,0,0),('/todo',interval '0',10,0,6,0),
 -- (나) A lookup where 30% of requests usually ask for a missing item.
 ('/lookup',interval '1 day',100,0,30,0),('/lookup',interval '0',20,0,7,0),
 ('/lookup-55',interval '1 day',100,0,30,0),('/lookup-55',interval '0',20,0,11,0),
 -- (다) Sign-in, permission and rate-limit responses.
 ('/auth',interval '1 day',40,0,0,0),('/auth',interval '0',12,0,10,10),
 ('/limited',interval '1 day',40,0,0,0),('/limited',interval '0',12,0,10,10),
 ('/mixed',interval '1 day',40,0,0,0),('/mixed',interval '0',12,0,10,2),
 -- 404 without an error name leaves no sample; it is still counted.
 ('/bare-404',interval '1 day',40,0,0,0),('/bare-404',interval '0',12,0,11,1),
 -- 429 without details leaves no sample either; it is counted apart.
 ('/bare-429',interval '1 day',40,0,0,0),('/bare-429',interval '0',12,0,10,10),
 -- A 401 flood far past the twenty kept samples.
 ('/auth-flood',interval '1 day',40,0,0,0),('/auth-flood',interval '0',100,0,90,90),
 -- Sign-out; the fixed version keeps answering 401.
 ('/signout',interval '1 day',40,0,0,0),('/signout',interval '0',10,0,6,0),
 -- Re-review cases that a sampled share got wrong.
 -- (a) 20 bare 404 + 20 401: the twenty samples are all 401.
 ('/case-a',interval '1 day',40,0,0,0),('/case-a',interval '0',40,0,40,20),
 -- (b) 10 bare 404 + 5 401 + one named 400.
 ('/case-b',interval '1 day',40,0,0,0),('/case-b',interval '0',16,0,16,5),
 -- (c) 100 401 with two detailed 500 among them.
 ('/case-c',interval '1 day',40,0,0,0),('/case-c',interval '0',102,2,100,100),
 -- An older collector's bucket has no split: the surge waits for it.
 ('/legacy',interval '1 day',40,0,0,0),('/legacy',interval '0',12,0,10,null),
 -- An older collector's bucket without 4xx does not hold anything up.
 ('/legacy-zero',interval '1 day',40,0,0,0),('/legacy-zero',interval '10 minutes',4,0,0,null),('/legacy-zero',interval '0',8,0,8,0),
 -- Usually 40% 401 and no other 4xx: the usual share is 0, so 60% 404 opens.
 ('/signin-usual',interval '1 day',100,0,40,40),('/signin-usual',interval '0',10,0,6,0),
 -- (라) 5xx failures keep their rule, also when 4xx surges at the same time.
 ('/broken',interval '1 day',40,0,0,0),('/broken',interval '0',10,5,0,0),
 ('/both',interval '1 day',40,0,0,0),('/both',interval '0',20,5,12,0),
 -- (바) No usual record.
 ('/never-worked',interval '0',6,0,6,0),
 ('/worked-first',interval '20 minutes',2,0,0,0),('/worked-first',interval '0',10,0,10,0),
 ('/sparse-normal',interval '20 minutes',3,0,0,0),('/sparse-normal',interval '0',5,0,5,0),
 ('/thin-usual',interval '1 day',19,0,0,0),('/thin-usual',interval '0',10,0,6,0),
 -- The usual 4xx share leaves out an earlier failure incident.
 ('/outage-usual',interval '2 days',40,0,0,0),('/outage-usual',interval '1 day',40,0,40,0),('/outage-usual',interval '0',10,0,6,0),
 ('*',interval '1 day',40,0,0,0),('*',interval '0',10,0,10,0)
)
insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,excluded_client_errors,duration_sum_ms,hist)
 select f.app_id,f.id,'v1',date_bin('5 minutes',now(),'epoch')-t.age,t.total,t.failures,t.client_errors,t.excluded,t.total*100,
  array[0,0,t.total]||array_fill(0,array[13])
 from traffic t join features f on f.route=t.route and f.app_id=(select id from surge_app);
-- The collector samples 401/403 always and other 4xx/5xx only with an error name or kind.
insert into error_samples(app_id,feature_id,version,at,error_kind,message,http_status)
 select f.app_id,f.id,'v1',now()-interval '1 minute',null,s.message,s.status
 from (values ('/todo',404,6,'NotFound'),('/auth',401,5,null),('/auth',403,5,null),('/limited',429,10,'NotFound'),
  ('/mixed',401,2,null),('/mixed',404,8,'NotFound'),('/bare-404',401,1,null),
  ('/auth-flood',401,20,null),('/signout',404,6,'NotFound'),
  ('/case-a',401,20,null),('/case-b',401,5,null),('/case-b',400,1,'BadRequest'),
  ('/case-c',401,18,null),('/case-c',500,2,'Internal'))
  s(route,status,n,message) join features f on f.route=s.route and f.app_id=(select id from surge_app)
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

-- (다) 401, 403 and 429 are taken out by their exact count.
select is((select count(*) from failure_issues where route in ('/auth','/limited','/bare-429','/auth-flood')),0::bigint,
 'sign-in, permission and rate-limit floods do not open, sampled or not, past the kept samples too');
select results_eq($$select (metric_at_open->>'client_errors')::int,(metric_at_open->>'excluded_client_errors')::int,
 (metric_at_open->>'http_status')::int from failure_issues where route='/mixed'$$,
 $$values (8,2,404)$$,'counted 401s are taken out and the rest opens');
select results_eq($$select (metric_at_open->>'client_errors')::int,(metric_at_open->>'excluded_client_errors')::int,
 metric_at_open->>'http_status' from failure_issues where route='/bare-404'$$,
 $$values (10,1,null::text)$$,'a 404 without an error name still counts; only the 401 is taken out');

-- Re-review cases (a)(b)(c).
select results_eq($$select (metric_at_open->>'client_errors')::int,(metric_at_open->>'excluded_client_errors')::int,
 (metric_at_open->>'client_error_ratio')::numeric from failure_issues where route='/case-a'$$,
 $$values (20,20,0.5)$$,'(a) 20 bare 404 beside 20 sampled 401 open: samples no longer erase them');
select results_eq($$select (metric_at_open->>'client_errors')::int,(metric_at_open->>'excluded_client_errors')::int
 from failure_issues where route='/case-b'$$,
 $$values (11,5)$$,'(b) 10 bare 404, 5 401 and one named 400 open with eleven counted');
select is((select count(*) from failure_issues where route='/case-c'),0::bigint,
 '(c) a 401-only flood with two detailed 500s does not open');

-- Deployment order: an older collector's 4xx bucket holds the surge; one without 4xx does not.
select is((select count(*) from failure_issues where route='/legacy'),0::bigint,
 'a bucket without the 401/403/429 split holds the surge back');
select results_eq($$select (metric_at_open->>'client_errors')::int,(metric_at_open->>'total')::int
 from failure_issues where route='/legacy-zero'$$,$$values (8,12)$$,
 'an older bucket without 4xx does not hold the surge back');

-- The usual share leaves 401/403/429 out too.
select results_eq($$select (metric_at_open->>'usual_client_error_ratio')::numeric,(metric_at_open->>'usual_total')::int,
 (metric_at_open->>'client_error_threshold')::numeric from failure_issues where route='/signin-usual'$$,
 $$values (0::numeric,100,0.5)$$,'usual 401s do not raise the threshold for a 404 surge');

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

select is((select count(*) from failure_issues),12::bigint,'exactly twelve failure incidents open');
select evaluate_all();
select is((select count(*) from failure_issues),12::bigint,'a second evaluation opens nothing new');
select is((select count(*) from notifications n join failure_issues i on i.id=n.incident_id where n.event<>'open'),
 0::bigint,'a steady surge sends no further notification');

-- (마) Five successes on a new version close it, unless that version still answers 4xx.
update incidents set opened_at=now()-interval '20 minutes'
 where id in (select id from failure_issues where route in ('/todo','/worked-first','/signout','/case-a'));
insert into app_versions(app_id,version) select id,'v2' from surge_app;
insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,excluded_client_errors,duration_sum_ms,hist)
 select f.app_id,f.id,'v2',date_bin('5 minutes',now(),'epoch'),t.total,0,t.errors,t.excluded,t.total*100,array[0,0,t.total]||array_fill(0,array[13])
 from (values ('/todo',11,6,0),('/worked-first',6,1,0),
  -- The fixed sign-out answers 401 to users already signed out.
  ('/signout',11,6,6),
  -- An older collector's bucket counts every 4xx: it can delay a close, never cause one.
  ('/case-a',11,6,null)) t(route,total,errors,excluded)
 join features f on f.route=t.route and f.app_id=(select id from surge_app);
insert into private.latest_results(app_id,feature_id,version,received_at,position,ms,success)
 select f.app_id,f.id,'v2',now()-interval '1 minute',n,100,true from features f cross join generate_series(1,5) n
 where f.route in ('/todo','/worked-first','/signout','/case-a') and f.app_id=(select id from surge_app);
select evaluate_all();
select results_eq($$select route,status,resolved_version from incidents i join features f on f.id=i.feature_id
 where f.route in ('/todo','/worked-first','/signout','/case-a') and i.kind='failure' order by route$$,
 $$values ('/case-a','open',null::text),('/signout','resolved','v2'),('/todo','open',null::text),('/worked-first','resolved','v2')$$,
 'five successes resolve on a fixed version, also one still answering 401; 55% 404 or an unsplit bucket does not');
select is((select consecutive_successes from private.verification_progress(
 (select i from incidents i join features f on f.id=i.feature_id where f.route='/todo' and i.kind='failure'))),0,
 'the progress shown for a version still in the surge stays at zero');

-- Ingest: the collector's 401/403/429 count adds up per bucket; an older collector leaves it unknown.
insert into auth.users(id) values ('00000000-0000-0000-0000-000000000089');
insert into apps(owner_id,name) values ('00000000-0000-0000-0000-000000000089','수집 시험 앱');
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000089',true);
set local role authenticated;
select set_config('test.hash',encode(sha256(convert_to(issue_key(
 (select id from apps where owner_id='00000000-0000-0000-0000-000000000089'),'pub'),'UTF8')),'hex'),true);
reset role;
create function pg_temp.split_batch(rows jsonb) returns jsonb language sql as $$
 select jsonb_build_object('batch_id',gen_random_uuid(),'app_version','v1','attempts','[]'::jsonb,'error_samples','[]'::jsonb,
  'stats',(select jsonb_agg(r||jsonb_build_object('method','GET','bucket',date_bin('5 minutes',now(),'epoch')-interval '1 hour',
   'failures',0,'duration_sum_ms',10,'hist',to_jsonb(array[(r->>'total')::integer]||array_fill(0,array[15]))))
   from jsonb_array_elements(rows) r))
$$;
set local role service_role;
select ingest_batch(current_setting('test.hash'),pg_temp.split_batch(
 '[{"route":"/split","total":4,"client_errors":3,"excluded_client_errors":2},
   {"route":"/old","total":3,"client_errors":2,"excluded_client_errors":0},
   {"route":"/old-quiet","total":2,"client_errors":0}]'));
select ingest_batch(current_setting('test.hash'),pg_temp.split_batch(
 '[{"route":"/split","total":2,"client_errors":1,"excluded_client_errors":1},
   {"route":"/old","total":1,"client_errors":1}]'));
select throws_ok($q$select ingest_batch(current_setting('test.hash'),pg_temp.split_batch(
 '[{"route":"/split","total":1,"client_errors":1,"excluded_client_errors":"1"}]'))$q$,'22023',null,
 'a non-number split is rejected');
select throws_ok($q$select ingest_batch(current_setting('test.hash'),pg_temp.split_batch(
 '[{"route":"/over","total":2,"client_errors":1,"excluded_client_errors":2}]'))$q$,'23514',null,
 'a split larger than the 4xx count is rejected');
reset role;
select results_eq($$select f.route,s.client_errors,s.excluded_client_errors from stats_5m s join features f on f.id=s.feature_id
 where s.app_id=(select id from apps where owner_id='00000000-0000-0000-0000-000000000089') order by f.route$$,
 $$values ('/old',3,null::integer),('/old-quiet',0,0),('/split',4,3)$$,
 'split counts add up; an older batch with 4xx leaves the bucket unknown, one without 4xx stays at zero');

select * from finish();
rollback;
