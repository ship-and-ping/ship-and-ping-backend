-- Limit each claim to the failure signal's subtransaction.
create index pending_failure_by_feature on private.pending_failure_results(app_id,feature_id,ended_at);
create function private.consume_failure_streaks(target_app uuid,target_feature uuid)
returns table(feature_id uuid, failure_at timestamptz, first_at timestamptz, version text)
language sql volatile set search_path='' as $$
 with claimed as (
  delete from private.pending_failure_results p where p.app_id=target_app and p.feature_id=target_feature and p.ended_at<=now()
  returning p.feature_id,p.attempt_id,p.ended_at
 ), bounds as (
  select c.feature_id,min(c.ended_at) lo,max(c.ended_at) hi from claimed c group by 1
 ), ordered as (
  select a.feature_id,a.version,a.ended_at,a.attempt_id,
   count(*) over w samples, bool_and(a.status='failure') over w failed,
   bool_or(c.attempt_id is not null) over w newly_claimed,min(a.ended_at) over w first_at
  from bounds b join public.features f on f.id=b.feature_id and f.kind='deep'
  join public.attempts a on a.feature_id=b.feature_id and a.app_id=target_app
   and a.ended_at between b.lo-interval '30 minutes' and least(now(),b.hi+interval '30 minutes')
  left join claimed c on c.attempt_id=a.attempt_id
  where a.status in ('failure','success')
  window w as (partition by a.feature_id order by a.ended_at,a.attempt_id desc rows between 2 preceding and current row)
 )
 select distinct on (o.feature_id) o.feature_id,o.ended_at,o.first_at,o.version from ordered o
 where o.samples=3 and o.failed and o.newly_claimed and o.first_at>=o.ended_at-interval '30 minutes'
 and not exists(select from public.incidents i where i.feature_id=o.feature_id and i.kind='failure' and i.closed_at>=o.first_at)
 order by o.feature_id,o.ended_at,o.attempt_id desc
$$;
revoke all on function private.consume_failure_streaks(uuid,uuid) from public,anon,authenticated,service_role;

create or replace function public.evaluate_app(target_app uuid) returns jsonb
language plpgsql security definer set search_path='' set jit=off set plan_cache_mode=force_custom_plan as $$
declare
 app_events jsonb;
 streak jsonb;
 signal record;
 issue public.incidents;
 recovered text;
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
  if signal.kind='failure' then
   -- An incident or notification error rolls this feature's claim back too.
   select to_jsonb(h) into streak from private.consume_failure_streaks(target_app,signal.feature_id) h;
   if signal.open_id is null and not coalesce(signal.breached,false) and streak is null then continue; end if;
  end if;
  if signal.open_id is null and signal.kind='failure' and streak is not null then
   if not coalesce(signal.breached,false) then
    signal.metric := jsonb_build_object('total',3,'failures',3,'consecutive',true);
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
   metric := metric || jsonb_build_object('requests_per_minute',private.feature_rpm(signal.app_id,signal.feature_id));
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
   if issue.metric_at_open ? 'stall' then
    recovered := private.flow_recovery_version(issue);
   else
    select p.version into recovered from private.verification_progress(issue) p where p.consecutive_successes=5;
   end if;
   if recovered is not null and not (issue.metric_at_open ? 'stall') and opening_rpm>=2 and current_rpm<opening_rpm*0.2 and issue.volume_quiet_since is null then
    update public.incidents set volume_quiet_since=now(),below_since=null,last_notified_at=now() where id=issue.id;
    change := 'volume_quiet';
   elsif recovered is not null and (issue.metric_at_open ? 'stall' or issue.volume_quiet_since is null or issue.volume_recovered_at is not null) then
    update public.incidents set status='resolved',resolved_version=recovered,
     closed_at=case when issue.metric_at_open ? 'stall' then date_trunc('second',now())-interval '90 seconds' else now() end,
     last_notified_at=now()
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
   elsif issue.volume_quiet_since is null and not exists(select from public.app_versions where app_id=issue.app_id and version<>issue.opened_version and last_seen_at>issue.opened_at) then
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


drop function private.consume_failure_streaks(uuid);
