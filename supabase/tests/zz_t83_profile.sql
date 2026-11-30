-- Temporary T83 timing probe. Removed before review.
begin;
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select plan(1);
create temp table load_owners as select n,gen_random_uuid() id from generate_series(1,2) n;
insert into auth.users(id) select id from load_owners;
insert into public.apps(id,owner_id,name) select id,id,'load' from load_owners;
insert into public.features(app_id,kind,method,route,name,last_record_at)
 select id,'auto','GET','/f/'||routes.n,'feature-'||routes.n,now() from load_owners a
 cross join lateral generate_series(1,case when a.n=1 then 21 else 0 end) routes(n);
insert into public.app_versions(app_id,version) select id,'v1' from load_owners;
insert into stats_5m
 select app_id,id,'v1',date_bin('5 minutes',now(),'epoch')-n*interval '5 minutes',5,0,0,5*(60+n%40),
 array[0,5]||array_fill(0,array[14]) from features cross join generate_series(0,2015) n;
insert into private.evaluation_buckets(app_id,feature_id,version,bucket,success_hist,min_ms,max_ms,result_count,slow_count,threshold_ms,duration_counts)
 select app_id,feature_id,version,bucket,hist,(duration_sum_ms/5)::int,(duration_sum_ms/5)::int,5,0,5000,
 jsonb_build_object(duration_sum_ms/5,5) from stats_5m;
insert into private.queue_success_5m(app_id,feature_id,version,bucket,n,sum_ms,lo,hi,hist,counts,slow_count,threshold_ms)
 select s.app_id,f.id,s.version,s.bucket,s.total,s.duration_sum_ms,s.duration_sum_ms/5,s.duration_sum_ms/5,
 s.hist,jsonb_build_object(s.duration_sum_ms/5,5),0,5000 from stats_5m s join features f on f.id=s.feature_id
 where split_part(f.name,'-',2)::int<=5;
insert into private.request_flow_seconds(feature_id,stamp,version,completed,interrupted)
 select f.id,date_trunc('second',now())-n*interval '1 second','v1',1,(n%60=0)::int
 from features f cross join generate_series(1,240) n;
analyze private.queue_success_5m;
analyze private.request_flow_seconds;
analyze private.evaluation_buckets;
analyze features;
analyze stats_5m;
set jit=off;
set plan_cache_mode=force_custom_plan;
do $$
declare app uuid := (select id from load_owners where n=1); t timestamptz; k bigint; step int;
begin
 for step in 1..2 loop
  t := clock_timestamp(); perform private.refresh_app_baselines(app);
  raise warning 'T83 profile pass % refresh % ms',step,round(extract(epoch from clock_timestamp()-t)*1000);
  t := clock_timestamp(); select count(*) into k from private.signals_before_provisional(app);
  raise warning 'T83 profile pass % earlier rules % ms, rows %',step,round(extract(epoch from clock_timestamp()-t)*1000),k;
  t := clock_timestamp(); select count(*) into k from private.signals_for(app) s
   where s.kind='slow' and s.metric->>'baseline_p95' is null and (s.metric->>'p50')::numeric>=500;
  raise warning 'T83 profile pass % with new rules % ms, candidates %',step,round(extract(epoch from clock_timestamp()-t)*1000),k;
  t := clock_timestamp(); perform public.evaluate_app(app);
  raise warning 'T83 profile pass % evaluate_app % ms',step,round(extract(epoch from clock_timestamp()-t)*1000);
 end loop;
end $$;
select pass('timing probe ran');
select * from finish();
rollback;
