create table private.evaluation_turns (
 app_id uuid primary key references public.apps(id) on delete cascade,
 dispatched_at timestamptz not null
);
revoke all on private.evaluation_turns from public,anon,authenticated,service_role;

-- Reserve before the independent app RPCs: a persistently failing app still
-- yields its place to the next one. Repeated cron events in a minute coalesce.
create function public.claim_evaluation_apps(app_limit integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare tick timestamptz:=date_trunc('minute',now()); result jsonb;
begin
 if not pg_try_advisory_xact_lock(62911007,0) or exists(
  select from private.evaluation_turns where dispatched_at>=tick
 ) then return '[]'; end if;
 with selected as (
  select a.id from public.apps a left join private.evaluation_turns t on t.app_id=a.id
  order by coalesce(t.dispatched_at,a.created_at),(t.app_id is not null),a.created_at,a.id
  limit least(greatest(app_limit,0),23)
 ), reserved as (
  insert into private.evaluation_turns(app_id,dispatched_at)
  select id,statement_timestamp() from selected on conflict(app_id) do update set dispatched_at=excluded.dispatched_at
  returning app_id
 )
 select coalesce(jsonb_agg(app_id order by app_id),'[]'::jsonb) into result from reserved;
 return result;
end $$;
revoke all on function public.claim_evaluation_apps(integer) from public,anon,authenticated;
grant execute on function public.claim_evaluation_apps(integer) to service_role;
