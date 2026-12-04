begin;
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select plan(10);
insert into auth.users(id) values ('00000000-0000-0000-0000-000000000094');
insert into apps(id,owner_id,name) select id,id,'Memo' from auth.users where id='00000000-0000-0000-0000-000000000094';
select private.auto_feature(id,'GET','/notes') from apps where name='Memo';
insert into app_versions(app_id,version) select id,'v1' from apps where name='Memo';

-- The app process's resident memory is a non-negative number of MB up to 1 TB.
select is(private.clean_resources('{"process_mem_mb":512.5,"mem_used_pct":62}'),
 '{"process_mem_mb":512.5,"mem_used_pct":62}'::jsonb,'app memory with a fraction is kept');
select is(private.clean_resources('{"process_mem_mb":0}'),'{"process_mem_mb":0}'::jsonb,'zero app memory is kept');
select is(private.clean_resources(bad),'{}'::jsonb,'rejects '||bad::text) from (values
 ('{"process_mem_mb":-1}'::jsonb),('{"process_mem_mb":1048576.5}'),('{"process_mem_mb":"512"}')) v(bad);
select ok(private.valid_resources('{"process_mem_mb":1048576}'),'the table accepts app memory');

-- Five server samples around an incident: the app restarts in the fourth minute with the same version.
create temp table anchor as select date_trunc('minute',now())-interval '3 minutes' m;
insert into incidents(app_id,feature_id,kind,status,opened_version,opened_at,metric_at_open)
 select f.app_id,f.id,'slow','open','v1',m+interval '10 seconds','{}' from features f join apps a on a.id=f.app_id
 cross join anchor where a.name='Memo';
insert into server_minutes(app_id,bucket,last_received,version,resources,sampled_at,sampled_version)
 select a.id,m+n*interval '1 minute',m+n*interval '1 minute'+interval '20 seconds','v1',
  jsonb_build_object('system_cpu_pct',40,'process_mem_mb',300+40*(n+4),
   'process_started_at',case when n<-1 then 1796000000 else 1796000600 end),
  m+n*interval '1 minute'+interval '20 seconds','v1'
 from apps a cross join anchor cross join generate_series(-4,0) n where a.name='Memo';
create temp view flow as select jsonb_array_elements(private.incident_flow_minutes(i)) r
 from incidents i join apps a on a.id=i.app_id where a.name='Memo';

select is((select count(*) from flow),5::bigint,'every sampled minute is a flow row');
select is((select array_agg((r->>'process_mem_mb')::numeric order by r->>'minute_at') from flow),
 array[300,340,380,420,460]::numeric[],'each minute carries its app memory');
select is((select array_agg((r->>'process_started_at')::bigint order by r->>'minute_at') from flow),
 array[1796000000,1796000000,1796000000,1796000600,1796000600]::bigint[],'each minute carries its process start time');
select is((select count(*) from flow where r->>'version'='v1'),5::bigint,'each minute carries the sampled version');
select * from finish();
rollback;
