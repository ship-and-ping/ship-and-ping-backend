-- Recovery without a release (T105 ②).
-- Until now an incident closed as resolved only after five successes on a newer
-- version. A problem that goes away on the same version (an outside service that
-- was slow and is fast again) stayed open for two hours and then went quiet. In the
-- Python trial on 2026-12-05 the reverted weather delay kept its slow incident open.
--
-- Close as resolved with the value resolution='recovered' in metric_worst (the
-- notification metric) when all of these hold on the opening version:
--   * no other version was seen after the opening: then the version rule decides;
--   * the opening rule has not matched for ten minutes (below_since), so a
--     ten-minute or thirty-minute window that still holds the slow or failing
--     requests cannot close it;
--   * the latest five results pass the same check as the version rule (success, and
--     for slow, within the opening bound);
--   * failure incidents also need the latest twenty results to be successes and no
--     failure in the five-minute summaries covering the last ten minutes. A defect
--     that fails 20% of requests passes twenty in a row about 1% of the time, while
--     five in a row would pass a third of the time;
--   * when the opening rate was two requests a minute or more, the current rate is at
--     least half of it, the same bar the volume rule uses: little traffic is no proof.
-- Rules that are bound to code or to a measure of their own keep their recovery:
-- a new error after a release (only a new version fixes it), a 4xx surge, a stall,
-- saturation and an outside probe.

create function private.same_version_recovery(issue public.incidents) returns jsonb
language sql stable set search_path='' as $$
 with proof as (
  -- The version rule's check, pointed at the opening version itself.
  select coalesce(max(p.consecutive_successes),0) healthy
  from private.verification_progress(jsonb_populate_record(issue,
   jsonb_build_object('opened_version','','resolved_version',issue.opened_version))) p
 ), latest as (
  select coalesce(array_position(array_agg(r.success order by r.stamp desc,r.position desc),false)-1,count(*))::int successes
  from (
   select a.result_received_at stamp,0::bigint position,a.status='success' success from public.attempts a
   where a.app_id=issue.app_id and a.feature_id=issue.feature_id and a.version=issue.opened_version
    and a.status in ('success','failure') and a.result_received_at>greatest(issue.opened_at,issue.volume_recovered_at)
   union all
   select r.received_at,r.position,r.success from private.latest_results r
   where r.app_id=issue.app_id and r.feature_id=issue.feature_id and r.version=issue.opened_version
    and r.received_at>greatest(issue.opened_at,issue.volume_recovered_at)
   order by 1 desc,2 desc limit 20
  ) r
 ), recent as (
  select coalesce(sum(s.failures),0)::bigint failures from public.stats_5m s
  where s.app_id=issue.app_id and s.feature_id=issue.feature_id
   and s.bucket>=date_bin('5 minutes',now()-interval '10 minutes',timestamptz 'epoch') and s.bucket<=now()
 ), load as (
  select (issue.metric_at_open->>'requests_per_minute')::numeric opening_rpm,
   private.feature_rpm(issue.app_id,issue.feature_id) current_rpm
 )
 select jsonb_build_object('resolution','recovered','recovered_since',issue.below_since,
  'consecutive_successes',case when issue.kind='failure' then l.successes else p.healthy end,
  'recovered_rpm',d.current_rpm)
 from proof p,latest l,recent r,load d
 where issue.status='open' and issue.kind in ('failure','slow') and issue.opened_version is not null
  and issue.metric_at_open->>'source' is distinct from 'external'
  and not coalesce(issue.metric_at_open ? 'stall',false)
  and issue.metric_at_open->>'slow_rule' is distinct from 'saturation'
  and coalesce(issue.metric_at_open->>'failure_rule','') not in ('new_error','client_error_surge')
  and issue.below_since<=now()-interval '10 minutes'
  and (issue.volume_quiet_since is null or issue.volume_recovered_at is not null)
  and not exists(select from public.app_versions v where v.app_id=issue.app_id and v.version<>issue.opened_version
   and v.last_seen_at>issue.opened_at)
  and (coalesce(d.opening_rpm,0)<2 or d.current_rpm>=d.opening_rpm*0.5)
  and p.healthy>=5
  and (issue.kind='slow' or l.successes>=20 and r.failures=0)
$$;
revoke all on function private.same_version_recovery(public.incidents) from public,anon,authenticated,service_role;

-- Same as 20261130000100_external_probes.sql, plus the same-version recovery branch.
create or replace function public.evaluate_app(target_app uuid) returns jsonb
language plpgsql security definer set search_path='' set jit=off set plan_cache_mode=force_custom_plan as $$
declare
 app_events jsonb;
 streak jsonb;
 signal record;
 issue public.incidents;
 recovered text;
 external_recovered boolean;
 recovery jsonb;
 opening_rpm numeric;
 current_rpm numeric;
 change text;
 comparison_severity numeric;
 metric jsonb;
 channels text[];
begin
 if target_app is null or not pg_try_advisory_xact_lock(62911006,hashtext(target_app::text)) then return '[]'; end if;
 app_events := '[]';
 update public.attempts set status='unconfirmed' where app_id=target_app and status='pending' and ended_at is null
  and started_at<=now()-interval '10 minutes';
 perform private.refresh_app_baselines(target_app);
 for signal in select s.*,i.id open_id from private.signals_for(target_app) s
  left join public.incidents i on i.feature_id=s.feature_id and i.kind=s.kind and i.status='open'
  where s.breached or i.id is not null or (s.kind='failure' and exists(
   select from private.pending_failure_results p where p.app_id=target_app and p.feature_id=s.feature_id and p.ended_at<=now()))
  order by s.feature_id,s.kind loop
  begin
  change := null;
  streak := null;
  recovery := null;
  if signal.kind='failure' and signal.metric->>'source' is distinct from 'external' then
   -- An incident or notification error rolls this feature's claim back too.
   select to_jsonb(h) into streak from private.consume_failure_streaks(target_app,signal.feature_id) h;
   if signal.open_id is null and not coalesce(signal.breached,false) and streak is null then continue; end if;
  end if;
  if signal.open_id is null and signal.kind='failure' and streak is not null then
   if not coalesce(signal.breached,false) then
    signal.metric := jsonb_build_object('source','client','total',3,'failures',3,'consecutive',true);
    signal.severity := 1;
    signal.latest := (streak->>'failure_at')::timestamptz;
    signal.version := streak->>'version';
   end if;
   signal.metric := signal.metric || jsonb_build_object('failure_at',streak->'failure_at','streak_start',streak->'first_at');
  end if;
  metric := signal.metric || jsonb_build_object('severity',signal.severity);
  if signal.open_id is null then
   if exists(select from public.incidents i where i.feature_id=signal.feature_id and i.kind=signal.kind
    and (i.dismissed_until>now() or i.closed_at>=signal.latest)) then continue; end if;
   if metric->>'source' is distinct from 'external' then
    metric := metric || jsonb_build_object('requests_per_minute',private.feature_rpm(signal.app_id,signal.feature_id));
   end if;
   insert into public.incidents(app_id,feature_id,kind,status,opened_at,opened_version,metric_at_open,metric_worst,last_notified_at)
    values(signal.app_id,signal.feature_id,signal.kind,'open',now(),signal.version,metric,metric,now()) returning * into issue;
   change := 'open';
  else
   select * into issue from public.incidents where id=signal.open_id and status='open' for update;
   if not found or issue.dismissed_until>now() then continue; end if;
   opening_rpm := (issue.metric_at_open->>'requests_per_minute')::numeric;
   if opening_rpm>=2 then
    current_rpm := private.feature_rpm(issue.app_id,issue.feature_id);
    if issue.volume_quiet_since is not null then
     if current_rpm>=opening_rpm*0.5 and issue.volume_recovered_at is null then
      update public.incidents set volume_recovered_at=now() where id=issue.id returning * into issue;
     elsif current_rpm<opening_rpm*0.5 and issue.volume_recovered_at is not null then
      update public.incidents set volume_recovered_at=null,volume_quiet_since=now() where id=issue.id returning * into issue;
     end if;
    end if;
   end if;
   external_recovered := issue.metric_at_open->>'source'='external' and private.external_recovered(issue);
   if issue.metric_at_open->>'source'='external' or issue.opened_version is null then
    recovered := null;
   elsif issue.metric_at_open ? 'stall' then
    recovered := private.flow_recovery_version(issue);
   elsif issue.metric_at_open->>'slow_rule'='saturation' then
    recovered := private.saturation_recovery_version(issue);
   else
    select p.version into recovered from private.verification_progress(issue) p where p.consecutive_successes=5;
   end if;
   if recovered is null and not coalesce(external_recovered,false) and not coalesce(signal.breached,false) then
    recovery := private.same_version_recovery(issue);
   end if;
   if recovered is not null and not (issue.metric_at_open ? 'stall') and issue.metric_at_open->>'slow_rule' is distinct from 'saturation' and opening_rpm>=2 and current_rpm<opening_rpm*0.2 and issue.volume_quiet_since is null then
    update public.incidents set volume_quiet_since=now(),below_since=null,last_notified_at=now() where id=issue.id;
    change := 'volume_quiet';
   elsif external_recovered or recovered is not null and (issue.metric_at_open ? 'stall' or issue.metric_at_open->>'slow_rule'='saturation' or issue.volume_quiet_since is null or issue.volume_recovered_at is not null) then
    update public.incidents set status='resolved',resolved_version=recovered,
     closed_at=case when issue.metric_at_open ? 'stall' then date_trunc('second',now())-interval '90 seconds' else now() end,
     last_notified_at=now()
     where id=issue.id;
    change := 'resolved';
   elsif recovery is not null then
    -- Recovered on the same version: resolved_version stays empty, and the
    -- notification metric says why so its wording can tell it from a release fix.
    update public.incidents set status='resolved',resolved_version=null,closed_at=now(),last_notified_at=now(),
     metric_worst=coalesce(metric_worst,'{}'::jsonb)||recovery
     where id=issue.id;
    change := 'resolved';
   elsif signal.breached then
    if issue.metric_at_open ? 'stall' then
     -- Only compare stall confidence against stall confidence, never against failure counts.
     signal.severity := case signal.metric->'stall'->>'confidence' when 'high' then 2 when 'low' then 1 else 0 end;
    elsif issue.kind='failure' and (issue.metric_at_open->>'severity')::numeric>0.5 then
     -- Express current failure count relative to its opening count on the original scale.
     signal.severity := (issue.metric_at_open->>'severity')::numeric *
      (signal.metric->>'failures')::numeric/nullif((issue.metric_at_open->>'failures')::numeric,0);
    end if;
    metric := signal.metric || jsonb_build_object('severity',signal.severity);
    -- Compare repeat alerts on the opening scale, even across a baseline refresh
    -- or an incident opened by the previous threshold-based release.
    comparison_severity := case when issue.kind='slow' then
      (metric->>'p50')::numeric / nullif((issue.metric_at_open->>'p50')::numeric,0)
      * (issue.metric_at_open->>'severity')::numeric else signal.severity end;
    if comparison_severity>=2*(issue.metric_at_open->>'severity')::numeric
     and (issue.last_worse_severity is null or comparison_severity>issue.last_worse_severity)
     and issue.last_notified_at<=now()-interval '6 hours' then
     change := 'worse';
    end if;
    update public.incidents set below_since=null,
     last_worse_severity=case when change='worse' then comparison_severity else last_worse_severity end,
     metric_worst=case when (case when issue.kind='slow' then (metric->>'p50')::numeric>(metric_worst->>'p50')::numeric
       else signal.severity>(metric_worst->>'severity')::numeric end) then metric else metric_worst end,
     last_notified_at=case when change='worse' then now() else last_notified_at end where id=issue.id;
   elsif issue.volume_quiet_since<=now()-interval '24 hours' and issue.volume_recovered_at is null then
    update public.incidents set status='quiet',closed_at=now(),last_notified_at=now() where id=issue.id;
    change := 'volume_unverified';
   elsif issue.metric_at_open->>'source' is distinct from 'external' and issue.opened_version is not null and issue.volume_quiet_since is null and not exists(select from public.app_versions where app_id=issue.app_id and version<>issue.opened_version and last_seen_at>issue.opened_at) then
    if issue.below_since is null then
     update public.incidents set below_since=now() where id=issue.id;
    elsif issue.below_since<=now()-interval '2 hours' then
     update public.incidents set status='quiet',closed_at=now() where id=issue.id;
    end if;
   end if;
  end if;
  if change is not null then
   with queued as (
    insert into public.notifications(incident_id,channel,event,sent_at,ok,push_device)
    select issue.id,ch.name,change,null::timestamptz,null::boolean,null::uuid from public.apps a join public.alert_channels c on c.app_id=a.id
    cross join lateral (values ('slack',c.slack_webhook_secret_id is not null and not c.broken),('email',c.email_enabled or c.broken)) ch(name,enabled)
    where a.id=issue.app_id and ch.enabled
    union all
    select issue.id,'push',change,null,null,p.id from public.push_subscriptions p
    join public.alert_channels c on c.owner_id=p.user_id and c.app_id=issue.app_id and c.push_enabled
    returning channel
   ) select array(select distinct channel from queued order by channel) into channels;
   app_events := app_events||jsonb_build_object('incident_id',issue.id,'app_id',issue.app_id,'feature_id',issue.feature_id,
    'kind',issue.kind,'event',change,'channels',channels);
  end if;
  exception when integrity_constraint_violation or data_exception then
   -- A malformed signal must not suppress notifications for other features.
   raise warning 'Skipping invalid incident signal for feature %, kind %, SQLSTATE %',signal.feature_id,signal.kind,sqlstate;
  end;
 end loop;
 return app_events;
 exception when integrity_constraint_violation or data_exception then
   raise warning 'Skipping invalid evaluation inputs for app %, SQLSTATE %',target_app,sqlstate;
   return '[]';
end $$;
