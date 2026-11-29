begin;
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select plan(5);

insert into auth.users(id) values(gen_random_uuid());
insert into apps(owner_id,name) select id,'streak followups' from auth.users;
insert into app_versions(app_id,version) select id,'v1' from apps;
insert into features(app_id,kind,feature_key,name)
 select id,'deep',k,k from apps cross join unnest(array['two groups','retry','rollout']) k;

-- The first two features are ingested normally. Both have a historical triple,
-- but only the first also ends in three failures.
insert into attempts(app_id,feature_id,version,attempt_id,status,ended_at)
 select app_id,id,'v1',gen_random_uuid(),
 case when n<=3 or (name='two groups' and n>43) then 'failure' else 'success' end,
 now()-interval '2 minutes'+n*interval '1 second'
 from features cross join generate_series(1,46) n where name<>'rollout';

create function pg_temp.reject_retry() returns trigger language plpgsql as $$
begin
 if new.feature_id=(select id from public.features where name='retry') then
  raise check_violation;
 end if;
 return new;
end $$;
create trigger reject_retry before insert on incidents for each row execute function pg_temp.reject_retry();
select is(jsonb_array_length(evaluate_all()),1,'another feature opens while one insert fails');
select is((select first_failure_at from incidents),now()-interval '119 seconds','prompt uses the opening triple');
drop trigger reject_retry on incidents;
select is(jsonb_array_length(evaluate_all()),1,'the failed insert retries without new ingestion');
select is((select first_failure_at from incidents i join features f on f.id=i.feature_id where f.name='retry'),
 now()-interval '119 seconds','retry preserves the original first failure');

-- Replay the rollout SQL against a triple received before the trigger existed.
alter table attempts disable trigger remember_failure_result;
insert into attempts(app_id,feature_id,version,attempt_id,status,ended_at)
 select app_id,id,'v1',gen_random_uuid(),case when n<=3 then 'failure' else 'success' end,
 now()-interval '2 minutes'+n*interval '1 second'
 from features cross join generate_series(1,43) n where name='rollout';
alter table attempts enable trigger remember_failure_result;
\ir ../migrations/20261129006502_backfill_failure_results.sql
select evaluate_all();
select is((select first_failure_at from incidents i join features f on f.id=i.feature_id where f.name='rollout'),
 now()-interval '119 seconds','first evaluation after rollout sees the historical triple');
select * from finish();
rollback;
