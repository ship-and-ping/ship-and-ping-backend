-- T142: low findings on the usual-timing exclusions of T137 and T140.
--
-- 1. Relearning a baseline asks whether any slow or failure incident of the same app opened after
--    the baseline was computed (since T140, i.app_id=f.app_id). The only index that starts with
--    app_id is incidents(app_id,feature_id), so the check read every incident the app ever had and
--    filtered kind and opened_at row by row. A partial index on (app_id,opened_at) for slow and
--    failure incidents answers it with one range read. The outage windows read the same rows.
--
-- 2. private.app_outage_windows counts features on the same footing above and below the line:
--    - The overflow feature (method '*', the app's '기타' after 200 automatic features) mixes many
--      routes, has no baseline of its own and was never in the active count, but its incidents
--      were counted as one feature inside a window. Its incidents no longer count, so the numerator
--      and the denominator both leave it out.
--    - A deep feature used to count as active even when nobody tried it for weeks, which raised
--      the bar for the features that really run. It now counts only with an attempt started in the
--      last seven days, like an automatic feature with a record in the last seven days. A feature
--      with a counted incident still always counts, so the count never falls below the features
--      inside a window.
--    - Failure incidents still count, as in T137's own windows: when two or more features of an app
--      fail together the surviving requests around them are rarely normal (timeouts, retries, a
--      saturated database), and leaving a stretch out only costs samples, while keeping a polluted
--      stretch raises the usual p95 that then hides the next slowdown, which is what T140 fixed.
--
-- Only app_outage_windows changes; its callers keep their T140 bodies. Stored baselines are
-- recomputed once at the end, since the windows they leave out can change.

create index incidents_app_slow_failure_opened on public.incidents(app_id,opened_at)
 where kind in ('slow','failure');

create or replace function private.app_outage_windows(target_app uuid, since timestamptz)
returns table(app_id uuid,began timestamptz,closed_at timestamptz)
language sql stable set search_path='' as $$
 with spans as (
  select i.app_id,i.feature_id,least(i.opened_at,i.first_slow_bucket,i.first_failure_at)-interval '30 minutes' began,
   coalesce(i.closed_at,'infinity') ended
  from public.incidents i join public.features f on f.id=i.feature_id and f.app_id=i.app_id and f.method is distinct from '*'
  where (target_app is null or i.app_id=target_app) and i.kind in ('slow','failure')
   and (i.closed_at is null or i.closed_at>=since)
 ), active as (
  select f.app_id,count(*) n from public.features f
  where f.app_id in (select s.app_id from spans s) and f.method is distinct from '*'
   and (f.last_record_at>=now()-interval '7 days'
    or (f.kind='deep' and exists(select from public.attempts a where a.feature_id=f.id and a.started_at>=now()-interval '7 days'))
    or f.id in (select s.feature_id from spans s))
  group by 1
 ), edges as (
  select s.app_id,s.began at from spans s union select s.app_id,s.ended from spans s
 ), segments as (
  select e.app_id,e.at began,lead(e.at) over(partition by e.app_id order by e.at) ended from edges e
 ), covered as (
  select g.app_id,g.began,g.ended,count(distinct s.feature_id) n
  from segments g join spans s on s.app_id=g.app_id and s.began<=g.began and s.ended>=g.ended
  where g.ended is not null
  group by 1,2,3
 )
 select c.app_id,c.began,nullif(c.ended,'infinity') from covered c join active a on a.app_id=c.app_id
 where c.n>=2 and c.n*2>=a.n
$$;
revoke all on function private.app_outage_windows(uuid,timestamptz) from public,anon,authenticated,service_role;

-- Relearn every stored baseline once under the corrected windows.
update public.baselines set computed_at=least(computed_at,now()-interval '6 hours');
update private.latency_baselines set next_check_at='-infinity';
select private.refresh_baselines();
