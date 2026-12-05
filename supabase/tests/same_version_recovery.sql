begin;
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();

-- T105 ② An incident that recovers without a release closes as recovered.
-- Python trial (2026-12-05): the weather service delay was reverted at 12:26 on the
-- same app version and the slow incident stayed open until the two-hour quiet rule.
insert into auth.users(id) values ('00000000-0000-0000-0000-000000001053'),('00000000-0000-0000-0000-000000001054');
insert into apps(id,owner_id,name) values
 ('00000000-0000-0000-0000-000000001053','00000000-0000-0000-0000-000000001053','회복 시험 앱'),
 ('00000000-0000-0000-0000-000000001054','00000000-0000-0000-0000-000000001054','배포 중인 앱');
insert into alert_channels(app_id,owner_id,email_enabled) select id,owner_id,true from apps
 on conflict(app_id) do update set email_enabled=true;
insert into app_versions(app_id,version,first_seen_at,last_seen_at) select id,'v1',now()-interval '3 hours',now() from apps;
insert into app_versions(app_id,version,first_seen_at,last_seen_at)
 values ('00000000-0000-0000-0000-000000001054','v2',now()-interval '20 minutes',now());
insert into features(app_id,kind,name,route,method)
 select '00000000-0000-0000-0000-000000001053'::uuid,'auto',r,r,'GET' from unnest(array[
  '/weather','/weather-fresh','/weather-low','/flaky','/steady','/new-error','/surge']) r
 union all select '00000000-0000-0000-0000-000000001054'::uuid,'auto','/released','/released','GET';

-- Fast traffic on the same version; the two complete buckets give 6 requests a minute,
-- except /weather-low at 1 a minute. /flaky still fails once.
insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,duration_sum_ms,hist)
 select f.app_id,f.id,'v1',date_bin('5 minutes',now(),'epoch')-b.age,n,
  case when f.route='/flaky' and b.age=interval '5 minutes' then 1 else 0 end,0,n*10,array[n]||array_fill(0,array[15])
 from features f cross join (values (interval '0'),(interval '5 minutes'),(interval '10 minutes')) b(age)
 cross join lateral (select case f.route when '/weather-low' then 5 else 30 end n) x;

-- Open incidents from an hour ago, below the opening rule since below_since.
with cases(route,kind,metric,below) as (values
 ('/weather','slow','{"source":"client","p50":2514,"baseline":7,"baseline_p50":7,"baseline_p95":12,"threshold":5000,"window":10,"total":52,"severity":359,"requests_per_minute":7.2}'::jsonb,interval '15 minutes'),
 ('/weather-fresh','slow','{"source":"client","p50":2514,"baseline":7,"baseline_p50":7,"baseline_p95":12,"threshold":5000,"window":10,"total":52,"severity":359,"requests_per_minute":7.2}',interval '5 minutes'),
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
 $$values ('/steady'::text,'resolved'::text),('/weather','resolved')$$,'one resolved notice per recovered incident');
select results_eq($$select count(*),count(*) filter(where metric->>'resolution'='recovered')
 from claim_notifications(100) where event='resolved' and channel='email'$$,
 $$values (2::bigint,2::bigint)$$,
 'the notice carries the recovered value so its wording can differ from a release fix');

-- Recovered incidents do not reopen on the samples before the close.
select evaluate_all();
select is((select count(*) from incidents i join features f on f.id=i.feature_id where f.route in ('/weather','/steady')),2::bigint,
 'no reopening after the recovery');

select * from finish();
rollback;
