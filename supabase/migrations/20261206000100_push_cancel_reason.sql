-- T107: '푸시 발송 취소' was the only text for every cancelled push, so the
-- 2026-12-05 open alert (two devices cancelled, no push rows a minute later)
-- could not tell why. Cancellation stays exactly as before; only the stored
-- reason now says which check removed the target.
--
-- claim_notifications deletes a device whose registering login ended (or which
-- no longer belongs to the app owner) before prepare_push_delivery runs, and the
-- FK then clears push_device. Record the reason on the queued job first so the
-- final cancellation can keep it. Retry text ('푸시 발송 실패') never starts with
-- the '푸시 취소:' prefix, so a stale retry message is never mistaken for one.

create or replace function private.push_cancel_reason(job public.notifications, app uuid) returns text
language sql stable security definer set search_path='' as $$
 select case
  when job.error like '푸시 취소:%' then job.error
  when p.id is null then '푸시 취소: 기기 등록이 지워짐'
  when p.user_id<>a.owner_id then '푸시 취소: 앱 주인의 기기가 아님'
  when not private.push_session_active(p.user_id,p.session_id) then '푸시 취소: 기기를 켠 로그인이 끝남'
  when not coalesce(s.push_enabled,false) then '푸시 취소: 앱 푸시가 꺼짐'
  else '푸시 취소: 다른 앱의 알림' end
 from (select 1) one
 left join public.push_subscriptions p on p.id=job.push_device
 left join public.apps a on a.id=app
 left join public.alert_channels s on s.app_id=app
$$;
revoke all on function private.push_cancel_reason(public.notifications,uuid) from public,anon,authenticated,service_role;

create or replace function public.claim_notifications("limit" integer)
returns table(id uuid,claim_token uuid,app uuid,incident uuid,event text,channel text,kind text,feature text,
 metric jsonb,hook text,destination text,secret_id uuid,email text,digest boolean,app_name text,is_overflow boolean,push_target jsonb)
language plpgsql security definer set search_path='' as $$
begin
 update public.notifications n set sent_at=now(),ok=false,error='종결된 문제',claim_token=null,claimed_at=null
 from public.incidents i join public.features f on f.id=i.feature_id
 where n.incident_id=i.id and n.sent_at is null and
 (f.hidden or not private.incident_event_current(i,n.event));
 -- Keep why the device is about to be removed; the FK clears push_device next.
 update public.notifications n set error=case when d.user_id<>a.owner_id
  then '푸시 취소: 앱 주인의 기기가 아님' else '푸시 취소: 기기를 켠 로그인이 끝남' end
 from public.push_subscriptions d, public.apps a
 where d.id=n.push_device and n.channel='push' and n.sent_at is null and n.available_at<=now()
  and a.id=coalesce((select i.app_id from public.incidents i where i.id=n.incident_id),n.test_app)
  and (d.user_id<>a.owner_id or not private.push_session_active(d.user_id,d.session_id));
 -- Deletion also detaches every queued job for this device via its FK.
 delete from public.push_subscriptions p where p.id in (
  select n.push_device from public.notifications n
  left join public.incidents i on i.id=n.incident_id
  join public.apps a on a.id=coalesce(i.app_id,n.test_app)
  join public.push_subscriptions d on d.id=n.push_device
  where n.channel='push' and n.sent_at is null and n.available_at<=now()
   and (d.user_id<>a.owner_id or not private.push_session_active(d.user_id,d.session_id))
 );
 return query with candidates as (
  select n.id from public.notifications n where n.sent_at is null and n.available_at<=now()
   and (n.claimed_at is null or n.claimed_at<=now()-interval '10 minutes')
  order by (n.channel='push'),n.digest desc,n.queued_at,n.id limit least(greatest($1,0),100) for update skip locked
 ), claimed as (
  update public.notifications n set claimed_at=now(),claim_token=gen_random_uuid()
  from candidates c where n.id=c.id returning n.*
 )
 select n.id,n.claim_token,a.id,i.id,n.event,n.channel,i.kind,private.mask(f.name),
 case when n.event='open' then i.metric_at_open else i.metric_worst end,
 case when n.channel='slack' and not s.broken then v.decrypted_secret end,s.slack_destination,s.slack_webhook_secret_id,
 case when s.email_enabled or s.broken then u.email::text end,n.digest,a.name,
 coalesce(f.method='*' and f.route='*',false),
 case when n.channel='push' and s.push_enabled and p.user_id=a.owner_id
  and private.push_session_active(p.user_id,p.session_id) then
 jsonb_build_object('device',p.id,'endpoint',p.endpoint,'p256dh',p.p256dh,'auth',p.auth) end
 from claimed n left join public.incidents i on i.id=n.incident_id left join public.features f on f.id=i.feature_id
 join public.apps a on a.id=coalesce(i.app_id,n.test_app) join auth.users u on u.id=a.owner_id
 left join public.alert_channels s on s.app_id=a.id left join public.push_subscriptions p on p.id=n.push_device
 left join vault.decrypted_secrets v on v.id=s.slack_webhook_secret_id;
end $$;

create or replace function public.prepare_push_delivery(id uuid, token uuid, app uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 job public.notifications;
 target jsonb;
 reason text;
begin
 select n.* into job from public.notifications n where n.id=$1 and n.claim_token=$2
 and n.channel='push' and n.sent_at is null for update;
 if not found then return null; end if;
 select jsonb_build_object('endpoint',p.endpoint,'p256dh',p.p256dh,'auth',p.auth) into target
 from public.apps a join public.alert_channels s on s.app_id=a.id and s.push_enabled
 join public.push_subscriptions p on p.id=job.push_device and p.user_id=a.owner_id
 where private.push_session_active(p.user_id,p.session_id)
 and a.id=$3 and a.id=coalesce((select i.app_id from public.incidents i where i.id=job.incident_id),job.test_app);
 if target is null then
  -- Read the reason before the orphan delete below clears push_device.
  reason := private.push_cancel_reason(job,$3);
  delete from public.push_subscriptions p where p.id=job.push_device
   and not private.push_session_active(p.user_id,p.session_id);
  update public.notifications n set sent_at=now(),ok=false,error=reason,claimed_at=null,claim_token=null
  where n.id=job.id;
 end if;
 return target;
end $$;
