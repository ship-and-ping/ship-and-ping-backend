begin;
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();
-- t stands for 10:50 KST of the Trova incident: about 20 requests a minute before,
-- about 6,500 a minute from 10:51 to 11:01, detected at 10:54:05, read an hour later.
create temp table anchor as select date_bin('5 minutes',now()-interval '1 hour','epoch') t,date_trunc('minute',now()) m;
insert into auth.users(id) values ('00000000-0000-0000-0000-000000000077'),('00000000-0000-0000-0000-000000000078');
-- A member may own three apps, so the fourth scenario belongs to a second owner.
insert into apps(owner_id,name,first_record_at)
  select a.owner::uuid,a.name,t-interval '1 day' from anchor,(values
    ('00000000-0000-0000-0000-000000000077','late'),('00000000-0000-0000-0000-000000000077','fresh'),
    ('00000000-0000-0000-0000-000000000077','short'),('00000000-0000-0000-0000-000000000078','early')) a(owner,name);
insert into features(app_id,kind,name,method,route)
  select apps.id,'auto',f.name,'GET','/'||f.name from apps cross join (values('places'),('trips')) f(name);
insert into app_versions(app_id,version) select id,'v1' from apps;

-- Requests completed in each loaded minute: 6,500 for the app, 3,900 of them on places.
create temp table burst as
  select a.name app,minute_at,3900 places,2600 trips from anchor
  cross join lateral (values
    ('late',t+interval '1 minute',t+interval '10 minutes'),
    ('fresh',m-interval '3 minutes',m-interval '1 minute'),
    ('short',t+interval '2 minutes',t+interval '4 minutes'),
    ('early',t-interval '20 minutes',t+interval '10 minutes')) a(name,first_at,last_at)
  cross join lateral generate_series(a.first_at,a.last_at,interval '1 minute') minute_at;
-- Every other five-minute bucket, before and after the load, holds 100 requests (20 a minute).
insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,server_errors,duration_sum_ms,hist)
  select f.app_id,f.id,'v1',b.bucket,b.n,0,0,0,b.n*10,array[b.n]||array_fill(0,array[15])
  from (
    select apps.id app_id,slot bucket,v.name,
      coalesce((select sum(case v.name when 'places' then l.places else l.trips end) from burst l
        where l.app=apps.name and date_bin('5 minutes',l.minute_at,'epoch')=slot),v.quiet)::int n
    from apps cross join anchor
    cross join generate_series(t-interval '1 day',date_bin('5 minutes',now(),'epoch'),interval '5 minutes') slot
    cross join (values('places',60),('trips',40)) v(name,quiet)
  ) b join features f on f.app_id=b.app_id and f.name=b.name;

insert into incidents(app_id,feature_id,kind,status,opened_version,opened_at,closed_at)
  select f.app_id,f.id,'failure',case when a.name='short' then 'quiet' else 'open' end,'v1',
    case when a.name='fresh' then m-interval '55 seconds' else t+interval '4 minutes 5 seconds' end,
    case when a.name='short' then t+interval '9 minutes' end
  from features f join apps a on a.id=f.app_id cross join anchor where f.name='places';
update incidents set kind='slow',metric_at_open='{"slow_rule":"saturation","window":2}',
  first_slow_bucket=null,first_failure_at=null;

-- Second-level flow exists only for the incident read right after detection; elsewhere it has expired.
insert into private.request_flow_seconds(feature_id,stamp,completed,interrupted,version)
  select f.id,l.minute_at+interval '30 seconds',case f.name when 'places' then l.places else l.trips end,0,'v1'
  from burst l join apps a on a.name=l.app join features f on f.app_id=a.id where l.app='fresh';
-- Queue timing covers only part of the requests, so its minute counts are a floor.
insert into private.queue_minutes(app_id,feature_id,version,bucket,minute_at,wait_ms,total_ms,samples)
  select f.app_id,f.id,'v1',date_bin('5 minutes',l.minute_at,'epoch'),l.minute_at,q.n*50,q.n*100,q.n
  from burst l join apps a on a.name=l.app join features f on f.app_id=a.id
  cross join lateral (select case when l.app='late' then 1000 when f.name='places' then 3000 else l.trips end n) q
  where l.app in ('late','short');

create temp view report as select a.name,incident_prompt_context(i.id) ctx
  from incidents i join apps a on a.id=i.app_id where a.owner_id=auth.uid();
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000077',true);

select is((ctx->>'usual_rpm')::numeric,20::numeric,'usual rate is 20 a minute') from report where name='late';
select is((ctx->>'incident_rpm')::numeric,6500::numeric,'an hour of quiet traffic after the load does not dilute the incident rate')
  from report where name='late';
select is(round((ctx->>'incident_rpm')::numeric/(ctx->>'usual_rpm')::numeric),325::numeric,'multiple matches the measured load')
  from report where name='late';
select is((ctx->>'feature_rpm')::numeric,3900::numeric,'feature rate comes from the same five minutes') from report where name='late';
select is((ctx->>'rpm_bucket')::timestamptz,t+interval '5 minutes','busiest complete five-minute bucket around detection')
  from report,anchor where name='late';
select is(ctx->>'rpm_span','5','rate is a five-minute average') from report where name='late';
select is((ctx->>'rpm_floor')::boolean,false,'a complete bucket is an exact count') from report where name='late';

select is((ctx->>'incident_rpm')::numeric,6500::numeric,'right after detection the retained flow gives the busiest minute')
  from report where name='fresh';
select is((ctx->>'feature_rpm')::numeric,3900::numeric,'feature rate comes from the same minute') from report where name='fresh';

select is((ctx->>'incident_rpm')::numeric,5600::numeric,'a three-minute burst is not averaged over five minutes when minute counts exist')
  from report where name='short';
select is((ctx->>'feature_rpm')::numeric,3000::numeric,'feature floor comes from the same minute') from report where name='short';
select is((ctx->>'rpm_bucket')::timestamptz,t+interval '2 minutes','first of the equally busy minutes') from report,anchor where name='short';
select is((ctx->>'rpm_floor')::boolean,true,'partially measured minute is reported as a floor') from report where name='short';
delete from private.queue_minutes where app_id=(select id from apps where name='short');
select is((ctx->>'incident_rpm')::numeric,3900::numeric,'without minute counts the burst is 19,500 requests over its five-minute bucket')
  from report where name='short';
select is(ctx->>'rpm_span','5','short burst falls back to the five-minute average') from report where name='short';

select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000078',true);
select is((ctx->>'incident_rpm')::numeric,6500::numeric,'load that began 24 minutes before detection keeps its rate')
  from report where name='early';
select is((ctx->>'rpm_bucket')::timestamptz,t,'earliest of the equally busy buckets inside the incident window')
  from report,anchor where name='early';
select * from finish();
rollback;
