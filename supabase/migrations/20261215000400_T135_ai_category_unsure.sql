-- T135 (T134 review): an AI answer of category 'unknown' is stored as change, as the spec
-- says (when unsure, treat it as a feature change, so no fix-only action follows). The
-- screen then read it as a firm "not a code fault". category keeps its meaning for any
-- rule; category_unsure only records that the AI did not decide, so the screen can say so.
-- Reports saved before this migration cannot be told apart and stay false.
alter table private.ai_reports add column category_unsure boolean not null default false;

create or replace function public.finish_ai_job(p_job uuid, p_report jsonb, p_usage jsonb) returns boolean
language plpgsql security definer set search_path='' as $$
declare j private.ai_jobs; target uuid;
begin
 select * into j from private.ai_jobs where id=p_job and status='calling' and called_at is not null for update;
 if not found then return false; end if;
 insert into private.ai_reports(job_id,summary,cause,evidence,confidence,category,category_unsure,category_reason,next_check,model,input_tokens,output_tokens)
 values (j.id,left(p_report->>'summary',120),left(coalesce(p_report->>'cause',''),1500),
  case when jsonb_typeof(p_report->'evidence')='array' then p_report->'evidence' else '[]' end,
  case when p_report->>'confidence' in ('high','medium') then p_report->>'confidence' else 'low' end,
  case when p_report->>'category'='fix' then 'fix' else 'change' end,
  p_report->>'category' is distinct from 'fix' and p_report->>'category' is distinct from 'change',
  left(p_report->>'category_reason',300),left(p_report->>'next_check',300),left(p_usage->>'model',100),
  case when p_usage->>'input_tokens' ~ '^\d{1,9}$' then (p_usage->>'input_tokens')::integer end,
  case when p_usage->>'output_tokens' ~ '^\d{1,9}$' then (p_usage->>'output_tokens')::integer end);
 update private.ai_jobs set status='done',finished_at=now(),locked_until=null where id=j.id;
 target:=private.ai_report_target(j.id);
 if target is not null then
  -- 푸시·Slack만. 메일 한도는 문제 알림 몫으로 남긴다.
  insert into public.notifications(incident_id,channel,event,sent_at,ok,push_device)
  select target,'slack','ai_report',null::timestamptz,null::boolean,null::uuid from public.alert_channels c
  where c.app_id=j.app_id and c.slack_webhook_secret_id is not null and not c.broken
  union all
  select target,'push','ai_report',null,null,p.id from public.push_subscriptions p
  join public.alert_channels c on c.owner_id=p.user_id and c.app_id=j.app_id and c.push_enabled;
 end if;
 insert into private.ai_activity(app_id,job_id,action) values (j.app_id,j.id,'report_saved');
 return true;
end $$;

create or replace function public.ai_report(p_incident uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare i public.incidents:=private.owned_incident(p_incident);
begin
 return (select jsonb_build_object('status',j.status,'reason',j.reason,'repo',j.full_name,'files',coalesce(j.files,'[]'),
  'injection_suspected',j.injection_suspected,'created_at',j.created_at,'called_at',j.called_at,'finished_at',j.finished_at,
  'payload_expires_at',p.expires_at,'group_incidents',to_jsonb(private.ai_job_incident_ids(j.id)),
  'group_lead_feature',(select f.name from public.incidents li join public.features f on f.app_id=li.app_id and f.id=li.feature_id
   where li.id=j.incident_id),
  'report',case when r.job_id is not null then jsonb_build_object('summary',r.summary,'cause',r.cause,'evidence',r.evidence,
   'confidence',r.confidence,'category',r.category,'category_unsure',r.category_unsure,'category_reason',r.category_reason,'next_check',r.next_check,
   'model',r.model,'created_at',r.created_at) end)
  from private.ai_jobs j left join private.ai_reports r on r.job_id=j.id
  left join private.ai_payloads p on p.job_id=j.id and p.expires_at>now()
  where j.id=private.ai_incident_job(i.id));
end $$;

