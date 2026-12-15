begin;
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();
-- T106: the prompt compares the feature's external call time (external_ms) during the
-- incident with the 30 minutes before it, and tells whether the opened version already
-- ran the same calls at the usual speed before onset (a deploy that did not touch the path).
create temp table anchor as select date_bin('5 minutes',now()-interval '1 hour','epoch') t;
insert into auth.users(id) values ('00000000-0000-0000-0000-000000000106');
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000106',true);
insert into apps(owner_id,name,first_record_at) select auth.uid(),'날씨 시험',t-interval '1 day' from anchor;
insert into features(app_id,kind,name,method,route) select id,'auto','weather','GET','/weather' from apps;
insert into app_versions(app_id,version) select id,v from apps,(values('v0'),('v1')) s(v);
-- v0 until t-20, v1 from t-15: three v1 buckets ran the external call at the usual 3 ms before onset.
insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,server_errors,duration_sum_ms,hist)
 select app_id,id,case when mins<-15 then 'v0' else 'v1' end,t+mins*interval '1 minute',10,0,0,0,
  case when mins<0 then 80 else 25140 end,array[10]||array_fill(0,array[15])
 from features,anchor,generate_series(-30,0,5) mins;
insert into feature_timing_5m(app_id,feature_id,version,bucket,db_ms_sum,db_ms_count,external_ms_sum,external_ms_count)
 select app_id,feature_id,version,bucket,0,0,case when bucket<t then 30 else 25000 end,10 from stats_5m,anchor;
insert into incidents(app_id,feature_id,kind,status,opened_version,opened_at)
 select app_id,id,'slow','open','v1',t+interval '3 minutes' from features,anchor;
update incidents set first_slow_bucket=t from anchor;

create temp view share as select incident_prompt_context(id)->'external_share' e from incidents;
select is((e->>'recent_ms')::numeric,2500::numeric,'average external call during the incident') from share;
select is((e->>'recent_count')::numeric,10::numeric,'external calls counted during the incident') from share;
select is((e->>'recent_share_pct')::numeric,99::numeric,'share of the response time spent on external calls') from share;
select is((e->>'usual_ms')::numeric,3::numeric,'average external call in the 30 minutes before onset') from share;
select is((e->>'usual_share_pct')::numeric,38::numeric,'usual share of the response time') from share;
select is((e->>'version_usual_ms')::numeric,3::numeric,'the opened version ran the calls at the usual speed before onset') from share;
-- T134: the bucket right before onset (t-5) is left out, so v1 counts t-15 and t-10 only.
select is((e->>'version_usual_count')::numeric,20::numeric,'calls of the opened version before onset, minus the bucket right before it') from share;
select is((e->>'usual_count')::numeric,50::numeric,'usual counts t-30..t-10, five buckets') from share;

-- T134: a slowdown that began inside the bucket before onset does not raise the usual time.
-- T114 trial 4 ②: the 10:20 bucket held 2.5 s calls but its median stayed normal, so onset was 10:25.
update feature_timing_5m set external_ms_sum=12530 where bucket=(select t-interval '5 minutes' from anchor);
select is((e->>'usual_ms')::numeric,3::numeric,'slow calls just before onset stay out of the usual time') from share;
select is((e->>'version_usual_ms')::numeric,3::numeric,'and out of the opened version''s usual time') from share;
-- A bucket 35 minutes before onset now fills the 30-minute span.
insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,server_errors,duration_sum_ms,hist)
 select app_id,id,'v0',t-interval '35 minutes',10,0,0,0,80,array[10]||array_fill(0,array[15]) from features,anchor;
insert into feature_timing_5m(app_id,feature_id,version,bucket,db_ms_sum,db_ms_count,external_ms_sum,external_ms_count)
 select app_id,id,'v0',t-interval '35 minutes',0,0,30,10 from features,anchor;
select is((e->>'usual_count')::numeric,60::numeric,'usual spans t-35..t-10') from share;

-- Another version's records after onset do not belong to this incident.
insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,server_errors,duration_sum_ms,hist)
 select app_id,id,'v0',t,10,0,0,0,50,array[10]||array_fill(0,array[15]) from features,anchor;
insert into feature_timing_5m(app_id,feature_id,version,bucket,db_ms_sum,db_ms_count,external_ms_sum,external_ms_count)
 select app_id,id,'v0',t,0,0,10,10 from features,anchor;
select is((e->>'recent_ms')::numeric,2500::numeric,'other versions after onset are left out') from share;

-- Share cannot exceed the whole response time even when calls overlap.
update feature_timing_5m set external_ms_sum=50000 where version='v1' and bucket=(select t from anchor);
select is((e->>'recent_share_pct')::numeric,100::numeric,'overlapping calls are capped at the whole response time') from share;

-- Without the opened version before onset there is nothing to compare the deploy with.
delete from feature_timing_5m where version='v1' and bucket<(select t from anchor);
select ok(not (e ? 'version_usual_ms'),'no pre-onset calls of the opened version') from share;

-- No external call during the incident: nothing to report.
delete from feature_timing_5m where bucket=(select t from anchor);
select ok((select e is null from share),'no external timing during the incident leaves the field out');
select * from finish();
rollback;
