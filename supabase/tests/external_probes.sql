begin;
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();
insert into auth.users(id) values(gen_random_uuid());
insert into apps(owner_id,name) select id,'external test' from auth.users;
select set_config('request.jwt.claim.sub',(select owner_id::text from apps),true);
insert into features(app_id,kind,feature_key,name) select id,'deep','checkout','checkout' from apps;
insert into app_versions(app_id,version) select id,'v1' from apps;
select register_external_probe(app_id,id,'https://example.org/ready') from features;
create function pg_temp.record_probe(result text) returns void language plpgsql as $$
declare job record;
begin
 update external_probes set next_at=now()-interval '1 minute',proof_due=case when verified then proof_due else now() end;
 select * into strict job from claim_external_probes();
 perform finish_external_probes(jsonb_build_array(jsonb_build_object('id',job.id,'lease',job.lease,'result',result,'ms',case when result='timeout' then 10000 else 20 end)));
end $$;
select pg_temp.record_probe('success');
select is((select count(*) from private.external_results),0::bigint,'pending endpoint cannot produce results');
select ok((select next_at=now()+interval '5 minutes' from external_probes),'first hour retries in five minutes');
update external_probes set created_at=now()-interval '2 hours';
select pg_temp.record_probe('pending');
select ok((select next_at=now()+interval '6 hours' from external_probes),'later retries four times per day');
select pg_temp.record_probe('verified');
select ok((select proof_due=now()+interval '24 hours' from external_probes),'ownership lasts one day');
insert into app_keys(app_id,kind,prefix,key_hash) select id,'srv','test',repeat('9',64) from apps;
select ingest_batch(repeat('9',64),jsonb_build_object('batch_id',gen_random_uuid(),'app_version','v1','platform','server',
 'stats',jsonb_build_array(jsonb_build_object('method','GET','route','/ready','bucket',date_bin('5 minutes',now(),timestamptz 'epoch'),
 'total',1,'failures',0,'client_errors',0,'duration_sum_ms',100,'hist',array(select (i=private.duration_bin(100,16))::int from generate_series(1,16) i)))));
insert into attempts(app_id,feature_id,version,attempt_id,started_at,ended_at,status,source,duration_ms)
 select app_id,id,'v1',gen_random_uuid(),now()-interval '2 minutes',now()-interval '1 minute','success','server',60000
 from features where kind='deep';
select pg_temp.record_probe('timeout') from generate_series(1,3);
select evaluate_all();
select evaluate_all();
select is((select count(*) from incidents where kind='failure' and status='open'),1::bigint,'three timeouts open one failure');
select is((select (metric_at_open->'external_probe'->>'server_ms')::int from incidents),
 private.hist_percentile(array(select (i=private.duration_bin(100,16))::int from generate_series(1,16) i),0.5),'server p50 uses matching GET histograms');
select is((select metric_at_open->'external_probe'->>'timeouts' from incidents),'3','captures timeout evidence');
update incidents set opened_at=now()-interval '1 minute';
update private.external_results set ended_at=now()-interval '2 minutes' where status='failure';
insert into app_versions(app_id,version,last_seen_at) select id,'v2',now()+interval '1 second' from apps;
select pg_temp.record_probe('success') from generate_series(1,5);
select evaluate_all();
select is((select status from incidents),'open','five rapid probes cannot prove five minutes of recovery');
select is((select count(*) from private.external_results where version is not null),0::bigint,'another client cannot label an external result');
select ok((select opened_version is null from incidents),'missing version remains unknown');
update incidents set opened_at=now()-interval '10 minutes';
update private.external_results set ended_at=now()-interval '6 minutes'
 where attempt_id=(select attempt_id from private.external_results where status='success' limit 1);
update private.external_results set ended_at=now()-interval '11 minutes' where status='failure';
select evaluate_all();
select is((select status from incidents),'resolved','five external successes spanning five minutes resolve');
update external_probes set next_at=now();
select finish_external_probes(jsonb_build_array(jsonb_build_object('id',j.id,'lease',j.lease,
 'result','failure','error_kind','dns','ms',50))) from claim_external_probes() j;
select ok(exists(select from private.external_results where status='failure' and error_kind='dns' and version is null),'DNS failure retains its category');
update external_probes set next_at=now();
select finish_external_probes(jsonb_build_array(jsonb_build_object('id',j.id,'lease',j.lease,
 'result','success','version','deploy-123','ms',5))) from claim_external_probes() j;
select ok(exists(select from private.external_results where version='deploy-123'),'previously unseen response version is retained');
update external_probes set proof_due=now(), next_at=now();
select pg_temp.record_probe('pending');
update external_probes set proof_due=now();
select pg_temp.record_probe('pending');
update external_probes set proof_due=now();
select pg_temp.record_probe('pending');
select ok((select disabled and not verified from external_probes),'three failed ownership renewals disable the probe');
insert into external_probes(app_id,feature_id,url,created_at)
 select app_id,id,'https://example.org/expired',now()-interval '7 days' from features where kind='deep';
select is_empty('select * from claim_external_probes()','expired proof does not use a slot');
insert into external_probes(app_id,feature_id,url) select app_id,id,'https://example.org/'||n from features
 cross join generate_series(1,2) n where kind='deep';
select is((select count(*) from claim_external_probes()),1::bigint,'each app can claim only one proof slot');


delete from incidents;
delete from attempts;
delete from private.external_results;
update external_probes set disabled=false,verified=true,proof_due=now()+interval '1 day'
 where url='https://example.org/ready';
update external_probes set disabled=true where url<>'https://example.org/ready';
create function pg_temp.observe(n int, outcome text, elapsed int, ver text) returns void language plpgsql as $$
begin
 for i in 1..n loop
  update external_probes set next_at=now() where verified;
  perform finish_external_probes(jsonb_build_array(jsonb_build_object('id',j.id,'lease',j.lease,
   'result',outcome,'ms',elapsed,'version',ver))) from claim_external_probes() j;
 end loop;
end $$;
create function pg_temp.client(n int,outcome text,ver text,age_seconds int) returns void language sql as $$
 insert into attempts(app_id,feature_id,version,attempt_id,started_at,ended_at,status,duration_ms)
 select app_id,id,ver,gen_random_uuid(),now()-age_seconds*interval '1 second',
  now()-age_seconds*interval '1 second',outcome,20 from features cross join generate_series(1,n) where feature_key='checkout'
$$;
select pg_temp.observe(5,'success',10000,null);
update private.external_results set ended_at=now()-interval '1 minute';
select pg_temp.client(1,'success','v1',1);
select evaluate_all();
select ok((select opened_version is null and metric_at_open->>'source'='external' from incidents where kind='slow'),
 'five slow probes retain their own source and unknown version after a fast client');
update incidents set opened_at=now()-interval '30 seconds';
select pg_temp.client(5,'success','v2',1);
select evaluate_all();
select is((select status from incidents where kind='slow'),'open','fast clients cannot resolve slow probes');
delete from incidents;
delete from attempts;
delete from private.external_results;
select pg_temp.client(1,'failure','v1',10);
select pg_temp.client(3,'success','v1',5);
select pg_temp.observe(1,'success',20,null);
select evaluate_all();
select is_empty('select id from incidents','one probe cannot supply the fifth sample for the client failure rate');

select pg_temp.client(1,'success','v1',1);
select evaluate_all();
select is((select opened_version from incidents where kind='failure'),'v1','five client results open a client failure');
update incidents set opened_at=now()-interval '30 seconds';
select pg_temp.observe(5,'success',20,'v2');
select evaluate_all();
select is((select status from incidents where kind='failure'),'open','versioned probe successes cannot resolve client failure');
update incidents set metric_at_open=jsonb_set(metric_at_open,'{external_probe}','{"affected":null}');
select is((select private.external_recovered(i) from incidents i),false,'JSON null affected list is safe');
insert into apps(owner_id,name) select owner_id,'other app' from apps;
insert into app_versions(app_id,version) select id,'v1' from apps where name='other app';
insert into features(app_id,kind,feature_key,name) select id,'deep','other','other' from apps;
insert into attempts(app_id,feature_id,version,attempt_id,started_at,ended_at,status,duration_ms)
 select app_id,id,'v1',gen_random_uuid(),now(),now(),'failure',20 from features cross join generate_series(1,3) where feature_key='other';
create temporary sequence rejected_updates;
create function pg_temp.reject_checkout_update() returns trigger language plpgsql as $$
begin
 if new.feature_id=(select id from public.features where feature_key='checkout') then perform nextval('pg_temp.rejected_updates'); raise data_exception; end if;
 return new;
end $$;
create trigger reject_checkout before update on incidents for each row execute function pg_temp.reject_checkout_update();

select pg_temp.client(5,'success','v2',0);
select evaluate_all();
select is((select count(distinct i.app_id) from incidents i join features f on i.feature_id=f.id
 where f.feature_key='other' and i.status='open'),2::bigint,'other feature and other app both evaluate');
select ok((select is_called from pg_temp.rejected_updates),'checkout exception was exercised');

drop trigger reject_checkout on incidents;
select pg_temp.observe(1,'success',37,' release-1 ');
select ok(exists(select from private.external_results where duration_ms=37 and version is null),
 'DB rejects surrounding spaces in deployment headers');
delete from incidents;
delete from attempts;
delete from private.external_results;
select pg_temp.observe(3,'failure',20,'release+1');
select evaluate_all();
select is((select opened_version from incidents where metric_at_open->>'source'='external'),'release+1',
 'versioned probes open an external incident with their own version');
update incidents set opened_at=now()-interval '6 minutes' where metric_at_open->>'source'='external';
update private.external_results set ended_at=now()-interval '7 minutes';
select pg_temp.client(5,'success','v2',0);
select evaluate_all();
select is((select status from incidents where metric_at_open->>'source'='external'),'open',
 'client recovery cannot close a versioned probe incident');
select pg_temp.observe(1,'success',20,null);
update private.external_results set ended_at=now()-interval '5 minutes' where status='success';
select pg_temp.observe(4,'success',20,null);
select evaluate_all();
select is((select status from incidents where metric_at_open->>'source'='external'),'resolved',
 'a versioned probe incident recovers on five minutes of external successes');
select * from finish();
rollback;
