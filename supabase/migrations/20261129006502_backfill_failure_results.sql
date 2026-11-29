-- Include recent results received before remember_failure_result was installed.
create function private.backfill_failure_results() returns void
language sql security invoker set search_path = '' as $$
insert into private.pending_failure_results(app_id,attempt_id,feature_id,ended_at)
 select app_id,attempt_id,feature_id,ended_at from public.attempts
 where status='failure' and ended_at between now()-interval '30 minutes' and now()
 on conflict (app_id,attempt_id) do nothing;
$$;
revoke all on function private.backfill_failure_results() from public, anon, authenticated, service_role;
select private.backfill_failure_results();
