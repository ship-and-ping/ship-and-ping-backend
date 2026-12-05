begin;
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();

-- T105 ③ A new server app that stops opens a silent incident at ten minutes.
-- Python trial (2026-12-05): the app connected the day before at 17:35 and was
-- killed at 12:34. Without a record in the same hour of an earlier day the silent
-- incident only opened at 17:00, 4 hours 26 minutes later.
insert into auth.users(id)
 select ('00000000-0000-0000-0000-00000000106'||n)::uuid from generate_series(1,7) n;
insert into apps(id,owner_id,name)
 select id,id,case right(id::text,1) when '1' then 'steady' when '2' then 'short-gap' when '3' then 'sparse'
  when '4' then 'browser' when '5' then 'long-gone' when '6' then 'young' else 'drift' end from auth.users
 where id::text like '00000000-0000-0000-0000-00000000106_';
-- Boundary apps: 108 and 107 of 120 minutes, a stop 59 and 61 minutes ago.
insert into auth.users(id) values ('00000000-0000-0000-0000-000000001071'),('00000000-0000-0000-0000-000000001072'),
 ('00000000-0000-0000-0000-000000001073'),('00000000-0000-0000-0000-000000001074');
insert into apps(id,owner_id,name) values
 ('00000000-0000-0000-0000-000000001071','00000000-0000-0000-0000-000000001071','minutes-108'),
 ('00000000-0000-0000-0000-000000001072','00000000-0000-0000-0000-000000001072','minutes-107'),
 ('00000000-0000-0000-0000-000000001073','00000000-0000-0000-0000-000000001073','stop-59m'),
 ('00000000-0000-0000-0000-000000001074','00000000-0000-0000-0000-000000001074','stop-61m');
insert into app_versions(app_id,version) select id,'v1' from apps;

-- Per app: the minutes since the last record, how long minutes kept coming, the
-- step between them, whether each minute carries a resource sample and how many
-- minutes right before the last one are missing.
with plan(name,gap,span,step,heartbeat,missing) as (values
 ('steady',11,120,1,true,0),       -- killed eleven minutes ago after two hours of samples
 ('short-gap',9,120,1,true,0),     -- a restart: nine minutes is not ten
 ('sparse',11,120,5,true,0),       -- a sample every five minutes is not steady
 ('browser',11,120,1,false,0),     -- request minutes without server samples
 ('long-gone',180,120,1,true,0),   -- stopped three hours ago, before this rule
 ('young',11,30,1,true,0),         -- half an hour of samples is too short
 ('drift',11,120,1,true,0),        -- a sampler that skips a minute now and then
 ('minutes-108',11,120,1,true,12), -- exactly 108 of the 120 minutes
 ('minutes-107',11,120,1,true,13), -- one minute short
 ('stop-59m',59,120,1,true,0),     -- the last sample is inside the hour
 ('stop-61m',61,120,1,true,0))     -- the last sample is just outside the hour
insert into server_minutes(app_id,bucket,last_received,version,resources)
 select a.id,date_trunc('minute',now()-(p.gap+m)*interval '1 minute'),
  date_trunc('minute',now()-(p.gap+m)*interval '1 minute')+interval '30 seconds','v1',
  case when p.heartbeat then '{"process_cpu_pct":1}'::jsonb end
 from plan p join apps a on a.name=p.name
 cross join generate_series(0,p.span-1,p.step) m
 where not (p.name='drift' and m%12=5) and not (m between 1 and p.missing);

create temp view silent_issues as
 select a.name,i.* from incidents i join apps a on a.id=i.app_id where i.kind='silent';

select evaluate_silence();

select results_eq($$select name,status,metric_at_open->>'silence_basis' from silent_issues
 where name in ('drift','steady') order by name$$,
 $$values ('drift'::text,'open'::text,'steady_heartbeat'::text),('steady','open','steady_heartbeat')$$,
 'steady server samples open at ten minutes without a usual hour; a skipped minute now and then is fine');
select is((select count(*) from silent_issues where name in ('short-gap','sparse','browser','long-gone','young')),0::bigint,
 'short gaps, sparse samples, browser-only apps, old stops and young apps stay out');
select is((select metric_at_open->>'silence_basis' from silent_issues where name='minutes-108'),'steady_heartbeat',
 '108 of 120 minutes is steady');
select is((select count(*) from silent_issues where name='minutes-107'),0::bigint,'107 of 120 minutes is not');
select is((select metric_at_open->>'silence_basis' from silent_issues where name='stop-59m'),'steady_heartbeat',
 'a stop 59 minutes ago is still inside the hour');
select is((select count(*) from silent_issues where name='stop-61m'),0::bigint,'a stop 61 minutes ago is not');
select ok((select metric_at_open->>'last_received' is not null and (metric_at_open->>'window')::int=10
 from silent_issues where name='steady'),'the opening keeps the last record time');

-- A sample after the restart resolves it like the usual-hour rule.
insert into server_minutes(app_id,bucket,last_received,version,resources)
 select id,date_trunc('minute',now()),now(),'v1','{"process_cpu_pct":1}' from apps where name='steady';
select is((select status from silent_issues where name='steady'),'resolved','the next sample resolves it');

-- The usual-hour rule keeps its own basis value.
insert into server_minutes(app_id,bucket,last_received,version,resources)
 select id,date_trunc('hour',now())-interval '1 day'+interval '5 minutes',
  date_trunc('hour',now())-interval '1 day'+interval '5 minutes','v1',null from apps where name='long-gone';
select evaluate_silence();
select is((select metric_at_open->>'silence_basis' from silent_issues where name='long-gone'),'usual_hour',
 'an app with records in this hour of an earlier day opens by the usual-hour rule');

select * from finish();
rollback;
