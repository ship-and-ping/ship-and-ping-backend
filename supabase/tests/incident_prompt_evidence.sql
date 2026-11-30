begin;
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();
-- m is the current minute. 'fixed' was detected five minutes ago: 600 requests a minute
-- from m-7 to m-4, half of them with queue timing. 'late' finished its only busy minute just now.
create temp table anchor as select date_trunc('minute',now()) m;
insert into auth.users(id) values ('00000000-0000-0000-0000-000000000079');
insert into apps(owner_id,name,first_record_at)
  select '00000000-0000-0000-0000-000000000079',a.name,m-interval '1 day' from anchor,(values('fixed'),('late')) a(name);
insert into features(app_id,kind,name,method,route) select id,'auto','places','GET','/places' from apps;
insert into app_versions(app_id,version) select id,'v1' from apps;

insert into incidents(app_id,feature_id,kind,status,opened_version,opened_at,metric_at_open)
  select f.app_id,f.id,'slow','open','v1',
    case a.name when 'fixed' then m-interval '4 minutes 50 seconds' else m-interval '50 seconds' end,
    '{"slow_rule":"saturation","window":2,"cpu_pct":100}'
  from features f join apps a on a.id=f.app_id cross join anchor;
update incidents set first_slow_bucket=null,first_failure_at=null;

insert into private.request_flow_seconds(feature_id,stamp,completed,interrupted,version)
  select f.id,minute_at+interval '30 seconds',600,0,'v1'
  from features f join apps a on a.id=f.app_id cross join anchor
  cross join lateral generate_series(
    case a.name when 'fixed' then m-interval '7 minutes' else m-interval '1 minute' end,
    case a.name when 'fixed' then m-interval '4 minutes' else m-interval '1 minute' end,interval '1 minute') minute_at;
insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,server_errors,duration_sum_ms,hist)
  select f.app_id,f.id,'v1',b,1,0,0,0,10,array[1]||array_fill(0,array[15])
  from features f cross join anchor
  cross join generate_series(date_bin('5 minutes',m-interval '15 minutes','epoch'),m,interval '5 minutes') b
  where b<=now();
insert into private.queue_minutes(app_id,feature_id,version,bucket,minute_at,wait_ms,total_ms,samples)
  select f.app_id,f.id,'v1',date_bin('5 minutes',minute_at,'epoch'),minute_at,300*500,300*1000,300
  from features f join apps a on a.id=f.app_id cross join anchor
  cross join generate_series(m-interval '7 minutes',m-interval '4 minutes',interval '1 minute') minute_at
  where a.name='fixed';
insert into server_minutes(app_id,bucket,last_received,version,resources,sampled_at,sampled_version)
  select a.id,minute_at,minute_at+interval '20 seconds','v1',
    '{"system_cpu_pct":99,"process_cpu_pct":100,"steal_pct":3,"in_flight":40}',minute_at+interval '20 seconds','v1'
  from apps a cross join anchor
  cross join generate_series(m-interval '7 minutes',m-interval '4 minutes',interval '1 minute') minute_at
  where a.name='fixed';

create temp view report as select a.name,incident_prompt_context(i.id) ctx
  from incidents i join apps a on a.id=i.app_id where a.owner_id=auth.uid() and i.kind<>'silent';
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000079',true);
create temp table before_expiry as select name,ctx from report;

-- Right after the busy minute ends, its late arrivals may still be on their way.
select is((ctx->>'incident_rpm')::numeric,600::numeric,'the just-finished minute is the busiest') from report where name='late';
select is(ctx->>'rpm_span','1','a single minute') from report where name='late';
select is((ctx->>'rpm_floor')::boolean,true,'a minute within 90 seconds of its end is a floor') from report where name='late';
select is((ctx->>'rpm_fixed')::boolean,false,'not yet fixed') from report where name='late';

select is((ctx->>'incident_rpm')::numeric,600::numeric,'detection-time peak from the retained flow') from report where name='fixed';
select is(ctx->>'rpm_span','1','exact minute') from report where name='fixed';
select is((ctx->>'rpm_floor')::boolean,false,'landed minute is exact') from report where name='fixed';
select is(jsonb_array_length(ctx->'flow_minutes'),8,'five minutes before the detection minute through two after') from report where name='fixed';
select is(ctx->'flow_minutes'->0,jsonb_build_object('minute_at',m-interval '10 minutes','requests',0.2,'basis','avg5'),
  'without minute counts the five-minute average is labelled as such') from report,anchor where name='fixed';
select is(ctx->'flow_minutes'->3,jsonb_build_object('minute_at',m-interval '7 minutes','requests',600,'basis','exact',
    'system_cpu_pct',99,'process_cpu_pct',100,'steal_pct',3,'in_flight',40,'queue_pct',50),
  'minute row names requests, both CPU readings, steal, in_flight and waiting share')
  from report,anchor where name='fixed';

-- The cron snapshot runs before the 12-minute expiry, then the flow is gone.
select evaluate_silence();
select ok((metric_at_open ? 'rpm_snapshot') and metric_at_open->>'cpu_pct'='100','snapshot added beside the opening metric')
  from incidents i join apps a on a.id=i.app_id where a.name='fixed';
select ok(not (metric_at_open ? 'rpm_snapshot'),'an incident still collecting late arrivals is not fixed yet')
  from incidents i join apps a on a.id=i.app_id where a.name='late';
delete from private.request_flow_seconds;

select is((select private.incident_rpm_peak(i) from incidents i join apps a on a.id=i.app_id where a.name='fixed')->>'rpm_floor',
  'true','without the snapshot the same peak would become a queue-timing floor');
select is(r.ctx->'incident_rpm',b.ctx->'incident_rpm','peak unchanged after the flow expires')
  from report r join before_expiry b using (name) where name='fixed';
select is(r.ctx->'rpm_floor',b.ctx->'rpm_floor','floor flag unchanged after the flow expires')
  from report r join before_expiry b using (name) where name='fixed';
select is(r.ctx->'flow_minutes',b.ctx->'flow_minutes','minute table unchanged after the flow expires')
  from report r join before_expiry b using (name) where name='fixed';
select is((ctx->>'rpm_fixed')::boolean,true,'reported as fixed') from report where name='fixed';
select * from finish();
rollback;
