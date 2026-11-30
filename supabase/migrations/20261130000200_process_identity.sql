-- A server sample may carry the start time of the process that measured it
-- (integer epoch seconds). It is not personal data and only tells apart a
-- restart from the same process replacing its oldest request.
create or replace function private.clean_resources(r jsonb) returns jsonb
language sql immutable strict set search_path='' as $$
 with numbers as (
  select key,value,(value#>>'{}')::numeric n from jsonb_each(r) where jsonb_typeof(value)='number'
 ), valid as materialized (
  select * from numbers where n>=0 and case
   when key in ('process_cpu_pct','system_cpu_pct','steal_pct','mem_used_pct') then n<=100
   when key in ('gc_pause_ms','event_loop_lag_ms') then n<=60000
   when key in ('busy_threads','db_pool_in_use','db_pool_max','in_flight') then n=trunc(n) and n<=1000000
   when key='oldest_in_flight_ms' then n=trunc(n) and n<=86400000
   when key='process_started_at' then n=trunc(n) and n between 1000000000 and 4102444800 else false end
 )
 select coalesce(jsonb_object_agg(key,value),'{}'::jsonb) from valid
 where key<>'db_pool_in_use' or not exists(select from valid capacity where capacity.key='db_pool_max' and capacity.n<valid.n)
$$;
