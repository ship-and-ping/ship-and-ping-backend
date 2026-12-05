begin;
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();

-- T105 ② An incident that recovers without a release closes as recovered.
-- Python trial (2026-12-05): the weather service delay was reverted at 12:26 on the
-- same app version and the slow incident stayed open until the two-hour quiet rule.
insert into auth.users(id) values ('00000000-0000-0000-0000-000000001053'),('00000000-0000-0000-0000-000000001054'),
 ('00000000-0000-0000-0000-000000001057');
insert into apps(id,owner_id,name) values
 ('00000000-0000-0000-0000-000000001053','00000000-0000-0000-0000-000000001053','회복 시험 앱'),
 ('00000000-0000-0000-0000-000000001054','00000000-0000-0000-0000-000000001054','배포 중인 앱'),
 ('00000000-0000-0000-0000-000000001057','00000000-0000-0000-0000-000000001057','재시작한 앱');
insert into alert_channels(app_id,owner_id,email_enabled) select id,owner_id,true from apps
 on conflict(app_id) do update set email_enabled=true;
insert into app_versions(app_id,version,first_seen_at,last_seen_at) select id,'v1',now()-interval '3 hours',now() from apps;
insert into app_versions(app_id,version,first_seen_at,last_seen_at)
 values ('00000000-0000-0000-0000-000000001054','v2',now()-interval '20 minutes',now());
insert into features(app_id,kind,name,route,method)
 select '00000000-0000-0000-0000-000000001053'::uuid,'auto',r,r,'GET' from unnest(array[
  '/weather','/weather-fresh','/weather-10','/weather-9','/weather-low','/flaky','/steady','/summary-fail','/old-fail',
  '/low-failure','/new-error','/surge']) r
 union all select '00000000-0000-0000-0000-000000001054'::uuid,'auto','/released','/released','GET'
 union all select '00000000-0000-0000-0000-000000001057'::uuid,'auto','/leak','/leak','GET';

-- Fast traffic on the same version; the two complete buckets give 6 requests a minute,
-- except /weather-low and /low-failure at 1 a minute. /flaky and /summary-fail still
-- failed once five minutes ago, /old-fail twenty-five minutes ago.
insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,duration_sum_ms,hist)
 select f.app_id,f.id,'v1',date_bin('5 minutes',now(),'epoch')-b.age,n,
  case when f.route in ('/flaky','/summary-fail') and b.age=interval '5 minutes'
   or f.route='/old-fail' and b.age=interval '25 minutes' then 1 else 0 end,0,n*10,array[n]||array_fill(0,array[15])
 from features f cross join (values (interval '0'),(interval '5 minutes'),(interval '10 minutes'),(interval '25 minutes')) b(age)
 cross join lateral (select case when f.route in ('/weather-low','/low-failure') then 5 else 30 end n) x
 where b.age<>interval '25 minutes' or f.route='/old-fail';

-- Minute server samples. The recovery app kept one process; the restarted app's
-- process started again thirty minutes ago, after the opening an hour ago.
insert into server_minutes(app_id,bucket,last_received,version,resources)
 select a.id,date_trunc('minute',now())-m*interval '1 minute',date_trunc('minute',now())-m*interval '1 minute','v1',
  jsonb_build_object('process_started_at',trunc(extract(epoch from now()-case when a.name='재시작한 앱' and m<30
   then interval '30 minutes' else interval '3 hours' end))::bigint)
 from apps a cross join generate_series(0,70) m where a.name in ('회복 시험 앱','재시작한 앱');

-- Open incidents from an hour ago, below the opening rule since below_since.
with cases(route,kind,metric,below) as (values
 ('/weather','slow','{"source":"client","p50":2514,"baseline":7,"baseline_p50":7,"baseline_p95":12,"threshold":5000,"window":10,"total":52,"severity":359,"requests_per_minute":7.2}'::jsonb,interval '15 minutes'),
 ('/weather-fresh','slow','{"source":"client","p50":2514,"baseline":7,"baseline_p50":7,"baseline_p95":12,"threshold":5000,"window":10,"total":52,"severity":359,"requests_per_minute":7.2}',interval '5 minutes'),
 ('/weather-10','slow','{"source":"client","p50":2514,"baseline":7,"baseline_p50":7,"baseline_p95":12,"threshold":5000,"window":10,"total":52,"severity":359,"requests_per_minute":7.2}',interval '10 minutes'),
 ('/weather-9','slow','{"source":"client","p50":2514,"baseline":7,"baseline_p50":7,"baseline_p95":12,"threshold":5000,"window":10,"total":52,"severity":359,"requests_per_minute":7.2}',interval '9 minutes'),
 ('/leak','slow','{"source":"client","p50":2514,"baseline":7,"baseline_p50":7,"baseline_p95":12,"threshold":5000,"window":10,"total":52,"severity":359,"requests_per_minute":7.2}',interval '15 minutes'),
 ('/summary-fail','failure','{"source":"client","total":10,"failures":3,"consecutive":false,"severity":0.3,"requests_per_minute":3}',interval '15 minutes'),
 ('/old-fail','failure','{"source":"client","total":10,"failures":3,"consecutive":false,"severity":0.3,"requests_per_minute":3}',interval '15 minutes'),
 ('/low-failure','failure','{"source":"client","total":10,"failures":1,"consecutive":false,"severity":0.1,"requests_per_minute":1}',interval '15 minutes'),
 ('/weather-low','slow','{"source":"client","p50":2514,"baseline":7,"baseline_p50":7,"baseline_p95":12,"threshold":5000,"window":10,"total":52,"severity":359,"requests_per_minute":7.2}',interval '15 minutes'),
 ('/flaky','failure','{"source":"client","total":10,"failures":3,"consecutive":false,"severity":0.3,"requests_per_minute":3}',interval '15 minutes'),
 ('/steady','failure','{"source":"client","total":10,"failures":3,"consecutive":false,"severity":0.3,"requests_per_minute":3}',interval '15 minutes'),
 ('/new-error','failure','{"source":"client","total":42,"failures":4,"consecutive":false,"severity":0.095,"failure_rule":"new_error","error_name":"IndexError","requests_per_minute":3}',interval '15 minutes'),
 ('/surge','failure','{"source":"client","total":10,"failures":6,"consecutive":false,"severity":0.6,"failure_rule":"client_error_surge","client_error_basis":"usual","client_error_threshold":0.5,"requests_per_minute":3}',interval '15 minutes'),
 ('/released','failure','{"source":"client","total":10,"failures":3,"consecutive":false,"severity":0.3,"requests_per_minute":3}',interval '15 minutes'))
insert into incidents(app_id,feature_id,kind,status,opened_at,opened_version,metric_at_open,metric_worst,last_notified_at,below_since)
 select f.app_id,f.id,c.kind,'open',now()-interval '1 hour','v1',c.metric,c.metric,now()-interval '1 hour',now()-c.below
 from cases c join features f on f.route=c.route;

-- The latest twenty results on the same version, received after the opening.
insert into private.latest_results(app_id,feature_id,version,received_at,position,ms,success)
 select f.app_id,f.id,'v1',now()-interval '2 minutes',n,10,not (f.route='/flaky' and n=7)
 from features f cross join generate_series(1,20) n;

create temp view issue_state as
 select f.route,i.status,i.resolved_version,i.metric_worst->>'resolution' resolution,i.closed_at is not null closed
 from incidents i join features f on f.id=i.feature_id;

select evaluate_all();

select results_eq($$select status,resolved_version,resolution from issue_state where route='/weather'$$,
 $$values ('resolved'::text,null::text,'recovered'::text)$$,
 'the reverted weather delay closes as recovered on the same version');
select results_eq($$select status,resolution from issue_state where route='/steady'$$,
 $$values ('resolved'::text,'recovered'::text)$$,'twenty successes without a failure close a failure incident');
select is((select status from issue_state where route='/weather-fresh'),'open','ten minutes under the rule are needed');
select is((select status from issue_state where route='/weather-10'),'resolved','exactly ten minutes under the rule is enough');
select is((select status from issue_state where route='/weather-9'),'open','nine minutes under the rule is not');
select is((select status from issue_state where route='/leak'),'open',
 'a process restart after the opening is no proof: a leak is fast again right after a restart');
select is((select status from issue_state where route='/summary-fail'),'open',
 'a failure in the five-minute summaries keeps it open even when the last twenty results passed');
select is((select status from issue_state where route='/old-fail'),'open',
 'a failure twenty-five minutes ago, after the opening, still keeps a failure incident open');
select is((select status from issue_state where route='/low-failure'),'open',
 'fewer than thirty requests in thirty minutes cannot prove a failure incident recovered');
select is((select status from issue_state where route='/weather-low'),'open',
 'traffic under half of the opening rate is no proof (요청량 회복 rule)');
select is((select status from issue_state where route='/flaky'),'open','one failure among the last twenty keeps it open');
select is((select status from issue_state where route='/new-error'),'open','a new error after a release waits for a new version');
select is((select status from issue_state where route='/surge'),'open','a 4xx surge keeps its own recovery');
select is((select status from issue_state where route='/released'),'open','after a release the new version decides');
select is((select (metric_worst->>'consecutive_successes')::int from incidents i join features f on f.id=i.feature_id
 where f.route='/steady'),20,'the recovery proof is kept for the screen and the request');

select results_eq($$select f.route,n.event from notifications n join incidents i on i.id=n.incident_id
 join features f on f.id=i.feature_id where n.channel='email' and n.event<>'open' order by f.route$$,
 $$values ('/steady'::text,'resolved'::text),('/weather','resolved'),('/weather-10','resolved')$$,
 'one resolved notice per recovered incident');
select results_eq($$select count(*),count(*) filter(where metric->>'resolution'='recovered')
 from claim_notifications(100) where event='resolved' and channel='email'$$,
 $$values (3::bigint,3::bigint)$$,
 'the notice carries the recovered value so its wording can differ from a release fix');

-- The MCP resolution check tells why a recovered incident closed. Existing fields stay.
insert into private.ai_keys(app_id,key_hash) values ('00000000-0000-0000-0000-000000001053','t105-recovery-hash');
select ok((mcp_read('t105-recovery-hash','check_resolution',jsonb_build_object('id',(select i.id from incidents i
  join features f on f.id=i.feature_id where f.route='/steady')))->'data')
 @> '{"status":"resolved","resolved":true,"version":null,"required_successes":5,"resolution":"recovered","recovered_consecutive_successes":20}'::jsonb,
 'check_resolution reports the recovery next to the version fields');
select ok((mcp_read('t105-recovery-hash','check_resolution',jsonb_build_object('id',(select i.id from incidents i
  join features f on f.id=i.feature_id where f.route='/steady')))#>>'{data,recovered_since}') is not null,
 'check_resolution keeps when the recovery started');
select is(mcp_read('t105-recovery-hash','check_resolution',jsonb_build_object('id',(select i.id from incidents i
  join features f on f.id=i.feature_id where f.route='/flaky')))#>>'{data,resolution}',null,'an open incident has no resolution yet');

-- Recovered incidents do not reopen on the samples before the close.
select evaluate_all();
select is((select count(*) from incidents i join features f on f.id=i.feature_id where f.route in ('/weather','/steady')),2::bigint,
 'no reopening after the recovery');

select * from finish();
rollback;
