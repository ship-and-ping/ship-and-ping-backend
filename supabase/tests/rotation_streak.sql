begin;
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();
insert into auth.users(id) values(gen_random_uuid());
insert into apps(owner_id,name) select id,'streak replay' from auth.users;
insert into app_versions(app_id,version) select id,'v1' from apps;
insert into features(app_id,kind,feature_key,name)
 select id,'deep',k,k from apps cross join unnest(array['three','split']) k;
select evaluate_all();
insert into attempts(app_id,feature_id,version,attempt_id,status,ended_at)
 select app_id,id,'v1',gen_random_uuid(),case when n<=3 then 'failure' else 'success' end,
 now()-interval '90 seconds'+n*interval '1 second'
 from features cross join generate_series(1,23) n;
-- The delayed success between failures must split the streak before evaluation.
insert into attempts(app_id,feature_id,version,attempt_id,status,ended_at)
 select app_id,id,'v1',gen_random_uuid(),'success',now()-interval '88.5 seconds' from features where name='split';
select is(jsonb_array_length(evaluate_all()),1,'only the uninterrupted triple opens after twenty successes');
select is((select (metric_at_open->>'failure_at')::timestamptz from incidents i join features f on f.id=i.feature_id
 where f.name='three'),now()-interval '87 seconds','evidence identifies the third actual failure');
select is(evaluate_all(),'[]'::jsonb,'a second evaluation does not replay consumed evidence');
select is((select first_failure_at from incidents),now()-interval '89 seconds','incident prompt starts at the first failure of the claimed triple');
select * from finish();
rollback;
