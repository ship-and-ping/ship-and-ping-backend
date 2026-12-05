-- A server app that stops opens a silent incident without a usual hour (T105 ③).
-- The silence rule only watched hours in which the app had sent records on one of
-- the seven days before. A newly connected app had no such hour, so in the Python
-- trial on 2026-12-05 a process killed at 12:34 opened only at 17:00, the hour the
-- app had been connected the day before.
--
-- The server collector sends a resource sample every minute, also when there are no
-- requests. When those samples came steadily (108 or more of the 120 minutes before
-- the last one, so a sampler that drifts past a minute boundary now and then still
-- counts) and then nothing arrived for ten minutes, the process is gone: open at once.
--   * Browser-only apps send no resource sample and keep the usual-hour rule only:
--     their minutes follow visitors, not a process.
--   * A restart or a deploy that is back within ten minutes never opens (the same
--     ten minutes as the usual-hour rule), and the next sample resolves it.
--   * Only a stop within the last hour counts, so an app that stopped long before
--     this rule does not open late; the usual-hour rule still covers it.
-- A planned shutdown looks the same as a crash from here; the owner dismisses it.

create function private.usual_server_hour(target_app uuid) returns boolean
language sql stable set search_path='' as $$
 select exists(select from generate_series(1,7) d join public.server_minutes m
  on m.app_id=target_app and m.bucket>=greatest(now()-interval '7 days',date_trunc('hour',now())-d*interval '1 day')
  and m.bucket<date_trunc('hour',now())-d*interval '1 day'+interval '1 hour')
$$;

create function private.steady_heartbeat(target_app uuid) returns boolean
language sql stable set search_path='' as $$
 with last as (
  select max(m.bucket) bucket from public.server_minutes m
  where m.app_id=target_app and m.resources is not null and m.bucket>=now()-interval '1 hour'
 )
 select coalesce((select count(*) from public.server_minutes m where m.app_id=target_app and m.resources is not null
  and m.bucket>l.bucket-interval '2 hours' and m.bucket<=l.bucket)>=108,false)
 from last l
$$;
revoke all on function private.usual_server_hour(uuid),private.steady_heartbeat(uuid) from public,anon,authenticated,service_role;

-- Same as 20261128005401_silent.sql (renamed by 20261128005900_queue_stall.sql), plus
-- the steady-sample basis and the basis kept in the opening metric.
create or replace function private.evaluate_app_silence() returns void language plpgsql security definer set search_path='' as $$
declare app uuid; last_seen public.server_minutes; issue uuid; metric jsonb;
begin
  if not pg_try_advisory_xact_lock(62911054) then return; end if;
  for app in select a.id from public.apps a
    where not exists(select from public.server_minutes m where m.app_id=a.id and m.last_received>now()-interval '10 minutes'
      and m.bucket>=date_trunc('minute',now()-interval '10 minutes'))
    and not exists(select from public.incidents i where i.app_id=a.id and i.kind='silent'
      and (i.status='open' or i.dismissed_until>now()))
    and (private.usual_server_hour(a.id) or private.steady_heartbeat(a.id))
    order by a.id for update of a loop
    -- The ingest transaction takes this same app lock. Recheck after waiting.
    select * into last_seen from public.server_minutes m where m.app_id=app order by bucket desc limit 1;
    if not found or last_seen.last_received>now()-interval '10 minutes' then continue; end if;
    metric := jsonb_build_object('last_received',last_seen.last_received,'window',10,
      'silence_basis',case when private.usual_server_hour(app) then 'usual_hour' else 'steady_heartbeat' end);
    insert into public.incidents(app_id,kind,status,opened_at,opened_version,metric_at_open,metric_worst,last_notified_at)
      values(app,'silent','open',now(),last_seen.version,metric,metric,now()) returning id into issue;
    perform private.queue_silence(app,issue,'open');
  end loop;
end $$;
revoke all on function private.evaluate_app_silence() from public,anon,authenticated,service_role;
