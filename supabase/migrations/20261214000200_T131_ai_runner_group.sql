-- T131 AI 조사 실행 보완(docs/개선-기록/ai-비서.md 10절 찾은 문제 4·7·11, 2026-12-14 T114 2차 시험).
-- T111·T112·T130 마이그레이션은 고치지 않고 덧붙인다.
--
-- 1. 같은 원인으로 보이는 문제는 조사 한 건으로 묶는다(찾은 문제 4). ④ 메모리 누수 한 사건에 기능마다 조사가
--    4건 잡혀 체험·하루 상한을 4배 썼다. 새 '느림'(slow) 문제가 열릴 때 같은 앱·같은 연 버전의 느림 문제가 열려 있고
--    그 조사가 있으며 두 문제가 연 시각이 5분 안이면, 새 조사를 만들지 않고 그 조사에 문제를 잇는다
--    (private.ai_job_incidents). 이은 문제는 체험·하루 상한·enqueue를 쓰지 않는다. 화면의 ai_report·ai_sent_payload는
--    이은 문제에서도 같은 조사의 보고서·보낸 내용을 돌려주고, 묶인 문제 목록(group_incidents)을 함께 준다.
--    느림만 묶는 이유: 기능을 넘어 한 원인이 퍼지는 경우(메모리 누수·과부하·외부 지연)는 앱 전체가 느려지는 모양이고,
--    1·2차 ④의 네 문제도 모두 slow였다. 오류(failure)는 기능마다 다른 코드 줄에서 나는 경우가 많아, 같은 버전·5분 안이라도
--    다른 기능의 오류를 묶으면 서로 다른 원인을 한 보고서로 덮는다. 같은 기능·같은 종류의 열린 문제는 하나뿐이라
--    (incidents_one_open) 오류는 사실상 묶지 않는다. 요청문의 '판단 종류'로 묶는 방법은 판단을 web이 계산해 DB가 모른다.
--    5분: 1차(15:23:06·15:24:06)·2차(18:16:06·18:17:05) 모두 같은 원인의 문제가 1분 안에 열렸고, 시험 사이의
--    서로 다른 사건은 25분 넘게 떨어져 있었다. 평가가 1분마다라 기능별 요청 수 차이로 몇 분 늦게 열리는 것까지 담는다.
-- 2. 문제가 모두 닫힌 조사는 수집·호출하지 않는다(찾은 문제 4). ai_job_problem에 'closed'를 더해 claim_ai_job(수집·호출
--    단계를 잡을 때)과 start_ai_call(AI 호출 바로 앞)이 skipped(closed)로 끝내고 체험을 돌려준다. 묶인 문제 중 하나라도
--    열려 있으면 계속한다. 호출 중에 닫히면 보고서는 붙이고(호출은 이미 썼고 회고에 쓸모가 있다) 알림은 열린 문제가
--    있을 때 그 문제에만 만든다. 없으면 만들지 않는다(전에는 만들었다가 발송기가 '종결된 문제'로 버렸다).
-- 3. 다시 시도는 실제 AI 호출 수로 센다(찾은 문제 11). 전에는 claim_ai_job이 잡을 때마다 attempts를 늘리고 2에서
--    끝내서, AI를 부르기 전에 돌아간 회차(토큰 재시도·실행 오류)가 두 번째 호출 기회를 써 버렸다. 이제 start_ai_call이
--    calls를 늘리고, 호출 단계는 calls 2번 또는 잡기 4번에서 끝낸다(무한 반복 방지). 수집 단계는 그대로 잡기 2번이다.
-- 4. 호출마다 걸린 시간·생각 토큰·끊긴 단계를 ai_jobs.call_log에 남긴다(note_ai_call, 찾은 문제 7). 2차 시험에서는
--    Worker 로그를 아무도 볼 수 없어 생각 설정이 시간에 얼마나 드는지 재지 못했다. 숫자와 정해진 모양의 짧은 이름만
--    받고 요청문·코드·응답 본문은 받지 않는다.

alter table private.ai_jobs
 add column calls integer not null default 0 check (calls>=0),
 add column call_log jsonb not null default '[]' check (jsonb_typeof(call_log)='array' and jsonb_array_length(call_log)<=4);

-- 묶인 문제 → 조사. 맨 처음 문제(ai_jobs.incident_id)는 여기 넣지 않는다. 문제나 조사가 지워지면 함께 지운다.
create table private.ai_job_incidents (
 incident_id uuid primary key references public.incidents on delete cascade,
 job_id uuid not null references private.ai_jobs on delete cascade,
 created_at timestamptz not null default now()
);
create index on private.ai_job_incidents(job_id);
revoke all on private.ai_job_incidents from public,anon,authenticated,service_role;

create function private.ai_group_window() returns interval language sql immutable set search_path='' as $$
 select interval '5 minutes'
$$;

-- 문제의 조사: 자기 조사가 있으면 그것, 없으면 묶인 조사.
create function private.ai_incident_job(incident uuid) returns uuid language sql stable set search_path='' as $$
 select coalesce((select id from private.ai_jobs where incident_id=incident),
  (select job_id from private.ai_job_incidents where incident_id=incident))
$$;

-- 조사에 묶인 문제(맨 처음 문제가 앞, 그 뒤 연 시각 순).
create function private.ai_job_incident_ids(job uuid) returns uuid[] language sql stable set search_path='' as $$
 select array(select i.id from public.incidents i
  where i.id=(select incident_id from private.ai_jobs where id=job)
   or i.id in (select incident_id from private.ai_job_incidents where job_id=job)
  order by i.id=(select incident_id from private.ai_jobs where id=job) desc,i.opened_at,i.id)
$$;

-- 보고서 알림을 붙일 문제: 묶인 문제 중 열린 것(맨 처음 문제 먼저). 모두 닫혔으면 null.
create function private.ai_report_target(job uuid) returns uuid language sql stable set search_path='' as $$
 select i.id from unnest(private.ai_job_incident_ids(job)) with ordinality x(id,n)
 join public.incidents i on i.id=x.id where i.status='open' order by x.n limit 1
$$;

-- 1.5 DB 확인 + T131: 묶인 문제가 모두 닫혔으면 'closed'. 연결 문제를 먼저 본다(끄기·끊기 이유가 우선).
create or replace function private.ai_job_problem(j private.ai_jobs) returns text language sql stable set search_path='' as $$
 select case
  when r.app_id is null then 'unlinked'
  when r.installation_id<>j.installation_id or r.repo_id<>j.repo_id then 'repo_changed'
  when not r.enabled then 'disabled'
  when gr.repo_id is null or gi.installation_id is null then 'uninstalled'
  when gi.suspended_at is not null then 'suspended'
  when private.ai_report_target(j.id) is null then 'closed'
 end
 from (values (1)) seed(one)
 left join private.app_repos r on r.app_id=j.app_id
 left join private.github_installation_repos gr on gr.installation_id=j.installation_id and gr.repo_id=j.repo_id
 left join private.github_installations gi on gi.installation_id=j.installation_id
$$;

-- 문제 열림 → 대기열. T131: 한도를 보기 전에 묶을 조사부터 찾는다(느림 문제만, 같은 앱·같은 레포). 묶으면 사용량을
-- 쓰지 않는다. 앞 조사가 이미 done이어도 잇는다: 보고서를 같이 보여 주고, 새 'AI 원인 보고' 알림은 만들지 않는다.
-- 보고서 알림은 finish_ai_job이 한 번만 만들고, 이은 문제에는 문제 열림 알림이 따로 나가므로 같은 보고를 다시 보내지 않는다.
create or replace function private.enqueue_ai_job() returns trigger language plpgsql security definer set search_path='' as $$
declare link record; s private.ai_settings; today timestamptz:=date_trunc('day',now(),'UTC'); why text; job uuid; lead uuid;
begin
 if new.kind='silent' then return null; end if;
 begin
  select r.installation_id,r.repo_id,r.full_name,r.enabled,a.owner_id,gi.suspended_at into link
  from private.app_repos r join public.apps a on a.id=r.app_id
  join private.github_installations gi on gi.installation_id=r.installation_id where r.app_id=new.app_id;
  if not found or not link.enabled then return null; end if;
  perform private.ai_lock_owner(link.owner_id);
  perform private.ai_lock_global();
  if new.status='open' and new.kind='slow' and link.suspended_at is null then
   -- 맨 처음 문제가 먼저 닫혀도 묶인 문제 중 열린 것이 있으면 그 조사에 잇는다.
   select j.id into lead from private.ai_jobs j join public.incidents li
    on li.id=j.incident_id or li.id in (select g.incident_id from private.ai_job_incidents g where g.job_id=j.id)
   where j.app_id=new.app_id and j.installation_id=link.installation_id and j.repo_id=link.repo_id
    and j.status in ('queued','collecting','collected','calling','done')
    and li.id<>new.id and li.status='open' and li.kind=new.kind and li.opened_version=new.opened_version
    and li.opened_at between new.opened_at-private.ai_group_window() and new.opened_at+private.ai_group_window()
   order by li.opened_at,j.id limit 1;
   if lead is not null then
    insert into private.ai_job_incidents(incident_id,job_id) values (new.id,lead) on conflict do nothing;
    return null;
   end if;
  end if;
  select * into s from private.ai_settings;
  if link.suspended_at is not null then why:='suspended';
  elsif (select count(*) filter (where kind='trial_hold')-count(*) filter (where kind='trial_refund')
         from private.ai_usage where owner_id=link.owner_id and kind in ('trial_hold','trial_refund'))
        >= s.trial_limit+coalesce((select extra_trials from private.ai_grants where owner_id=link.owner_id),0) then why:='trial_limit';
  elsif (select count(*) from private.ai_usage where owner_id=link.owner_id and kind='enqueue' and at>=today)>=s.owner_daily_cap then
   why:='owner_daily_cap';
  elsif not private.ai_call_room() then why:='daily_cap';
  end if;
  insert into private.ai_jobs(incident_id,app_id,installation_id,repo_id,full_name,status,reason,finished_at)
  values (new.id,new.app_id,link.installation_id,link.repo_id,link.full_name,
   case when why is null then 'queued' else 'skipped' end,why,case when why is not null then now() end)
  on conflict (incident_id) do nothing returning id into job;
  if job is not null and why is null then
   insert into private.ai_usage(owner_id,kind,job_id) values (link.owner_id,'trial_hold',job),(link.owner_id,'enqueue',job);
  end if;
 exception when others then
  raise warning 'enqueue_ai_job skipped (%)',sqlstate;
 end;
 return null;
end $$;

-- 한 단계 잡기. T131: 호출 단계는 실제 호출 수(calls)로 다시 시도를 센다. 호출 2번(두 번째도 끝나지 못한 채 잠금이
-- 지남) 또는 잡기 4번(호출 전에 돌아간 회차가 계속됨)이면 failed(attempts). 수집 단계는 그대로 잡기 2번이다.
-- 잠금 3분은 Worker 호출 단계 예산(120초, worker/src/investigate/index.js)보다 길어 실행 중인 job을 다시 잡지 않는다.
create or replace function public.claim_ai_job(p_stage text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare j private.ai_jobs; waiting text; working text; problem text; p private.ai_payloads;
begin
 if p_stage='collect' then waiting:='queued'; working:='collecting';
 elsif p_stage='call' then waiting:='collected'; working:='calling';
 else raise exception 'unknown stage' using errcode='22023'; end if;
 for j in select * from private.ai_jobs where status=waiting or (status=working and locked_until<now())
  order by created_at,id limit 20 for update skip locked
 loop
  problem:=private.ai_job_problem(j);
  if problem is not null then perform private.ai_end_job(j.id,'skipped',problem); continue; end if;
  if j.status='queued' and j.created_at<now()-interval '1 day' then perform private.ai_end_job(j.id,'skipped','stale'); continue; end if;
  if j.status=working and (case when p_stage='call' then j.calls>=2 or j.attempts>=4 else j.attempts>=2 end) then
   perform private.ai_end_job(j.id,'failed','attempts'); continue;
  end if;
  if p_stage='call' then
   if not private.ai_call_room() then perform private.ai_end_job(j.id,'skipped','daily_cap'); continue; end if;
   select * into p from private.ai_payloads where job_id=j.id;
   if not found then perform private.ai_end_job(j.id,'failed','payload_missing'); continue; end if;
  end if;
  update private.ai_jobs set status=working,attempts=attempts+1,locked_until=now()+interval '3 minutes'
  where id=j.id returning * into j;
  return jsonb_build_object('id',j.id,'stage',p_stage,'app_id',j.app_id,'incident_id',j.incident_id,
   'installation_id',j.installation_id,'repo_id',j.repo_id,'full_name',j.full_name,'attempts',j.attempts,'calls',j.calls,
   'default_branch',(select default_branch from private.app_repos where app_id=j.app_id))
   || case when p_stage='call' then jsonb_build_object('body',p.body,'sha256',p.sha256,'redactions',p.redactions,
    'files',coalesce(j.files,'[]'),'injection_suspected',j.injection_suspected) else '{}'::jsonb end;
 end loop;
 return null;
end $$;

-- Gemini 호출 바로 앞. T131: 문제가 모두 닫혔으면(ai_job_problem 'closed') 호출하지 않고 skipped로 돌려주고,
-- 호출 수(calls)를 여기서 센다.
create or replace function public.start_ai_call(p_job uuid, p_prompt_version text) returns boolean
language plpgsql security definer set search_path='' as $$
declare j private.ai_jobs; problem text;
begin
 select * into j from private.ai_jobs where id=p_job and status='calling' for update;
 if not found then return false; end if;
 problem:=private.ai_job_problem(j);
 if problem is not null then perform private.ai_end_job(j.id,'skipped',problem); return false; end if;
 if j.calls>=2 then perform private.ai_end_job(j.id,'failed','attempts'); return false; end if;
 perform private.ai_lock_global();
 if not private.ai_call_room() then perform private.ai_end_job(j.id,'skipped','daily_cap'); return false; end if;
 insert into private.ai_usage(owner_id,kind,job_id) select owner_id,'call',j.id from public.apps where id=j.app_id;
 update private.ai_jobs set called_at=now(),calls=calls+1,prompt_version=left(p_prompt_version,40) where id=j.id;
 insert into private.ai_activity(app_id,job_id,action,detail)
  values (j.app_id,j.id,'ai_called',jsonb_build_object('prompt_version',left(p_prompt_version,40)));
 return true;
end $$;

create function private.ai_stat_int(v jsonb) returns integer language sql immutable set search_path='' as $$
 select case when jsonb_typeof(v)='number' and v::text ~ '^\d{1,9}$' then v::text::integer end
$$;
create function private.ai_stat_text(v jsonb, shape text) returns text language sql immutable set search_path='' as $$
 select case when jsonb_typeof(v)='string' and (v#>>'{}') ~ shape then v#>>'{}' end
$$;

-- 호출 하나의 진단 수치(T131). 호출을 기록한(calling·called_at) job에만, 최근 4개까지.
create function public.note_ai_call(p_job uuid, p_stats jsonb) returns boolean
language plpgsql security definer set search_path='' as $$
declare entry jsonb;
begin
 if jsonb_typeof(p_stats) is distinct from 'object' then raise exception 'invalid stats' using errcode='22023'; end if;
 entry:=jsonb_strip_nulls(jsonb_build_object('at',now(),
  'elapsed_ms',private.ai_stat_int(p_stats->'elapsed_ms'),'timeout_ms',private.ai_stat_int(p_stats->'timeout_ms'),
  'bytes',private.ai_stat_int(p_stats->'bytes'),'thoughts',private.ai_stat_int(p_stats->'thoughts'),
  'input_tokens',private.ai_stat_int(p_stats->'input_tokens'),'output_tokens',private.ai_stat_int(p_stats->'output_tokens'),
  'result',private.ai_stat_text(p_stats->'result','^[a-z_]{1,40}$'),
  'phase',private.ai_stat_text(p_stats->'phase','^(headers|body)$'),
  'finish',private.ai_stat_text(p_stats->'finish','^[A-Z_]{1,40}$'),
  'model',private.ai_stat_text(p_stats->'model','^[a-z0-9][a-z0-9.-]{0,62}$'),
  'thinking',private.ai_stat_text(p_stats->'thinking','^[A-Za-z0-9:,_.-]{1,60}$')));
 update private.ai_jobs set call_log=(select coalesce(jsonb_agg(e order by n),'[]')
   from jsonb_array_elements(call_log||jsonb_build_array(entry)) with ordinality x(e,n)
   where n>jsonb_array_length(call_log)+1-4)
 where id=p_job and status='calling' and called_at is not null;
 return found;
end $$;

-- 보고서 저장. T131: 알림은 묶인 문제 중 열린 문제 하나에만(맨 처음 문제 먼저). 모두 닫혔으면 만들지 않는다.
create or replace function public.finish_ai_job(p_job uuid, p_report jsonb, p_usage jsonb) returns boolean
language plpgsql security definer set search_path='' as $$
declare j private.ai_jobs; target uuid;
begin
 select * into j from private.ai_jobs where id=p_job and status='calling' and called_at is not null for update;
 if not found then return false; end if;
 insert into private.ai_reports(job_id,summary,cause,evidence,confidence,category,category_reason,next_check,model,input_tokens,output_tokens)
 values (j.id,left(p_report->>'summary',120),left(coalesce(p_report->>'cause',''),1500),
  case when jsonb_typeof(p_report->'evidence')='array' then p_report->'evidence' else '[]' end,
  case when p_report->>'confidence' in ('high','medium') then p_report->>'confidence' else 'low' end,
  case when p_report->>'category'='fix' then 'fix' else 'change' end,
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

-- 화면: 묶인 문제에서도 같은 조사를 읽는다. group_incidents는 묶인 문제 id(맨 처음 문제가 앞, 하나면 그 문제만),
-- group_lead_feature는 조사 기준인 맨 처음 문제의 기능 이름이다(묶인 문제 화면의 '○○ 기능 기준 조사' 안내).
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
   'confidence',r.confidence,'category',r.category,'category_reason',r.category_reason,'next_check',r.next_check,
   'model',r.model,'created_at',r.created_at) end)
  from private.ai_jobs j left join private.ai_reports r on r.job_id=j.id
  left join private.ai_payloads p on p.job_id=j.id and p.expires_at>now()
  where j.id=private.ai_incident_job(i.id));
end $$;

create or replace function public.ai_sent_payload(p_incident uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare i public.incidents:=private.owned_incident(p_incident);
begin
 return (select jsonb_build_object('body',p.body,'sha256',p.sha256,'redactions',p.redactions,'prompt_version',j.prompt_version,
  'created_at',p.created_at,'expires_at',p.expires_at,'files',coalesce(j.files,'[]'))
  from private.ai_jobs j join private.ai_payloads p on p.job_id=j.id
  where j.id=private.ai_incident_job(i.id) and p.expires_at>now());
end $$;

-- ai_report 알림의 한 줄 요약: 알림이 묶인 문제에 붙어도 같은 조사의 보고서를 찾는다.
create or replace function public.claim_notification_payloads("limit" integer)
returns setof jsonb language sql volatile security definer set search_path='' as $$
  select to_jsonb(n) || jsonb_build_object('app_version',
    case when n.event = 'resolved' then i.resolved_version else i.opened_version end)
    || case when n.event = 'ai_report' then jsonb_build_object('ai_summary',
      (select r.summary from private.ai_reports r where r.job_id = private.ai_incident_job(n.incident)))
      else '{}'::jsonb end
  from public.claim_notifications($1) n
  left join public.incidents i on i.id = n.incident and i.app_id = n.app;
$$;

revoke all on function private.ai_group_window(),private.ai_incident_job(uuid),private.ai_job_incident_ids(uuid),
 private.ai_report_target(uuid),private.ai_stat_int(jsonb),private.ai_stat_text(jsonb,text)
 from public,anon,authenticated,service_role;
revoke all on function public.note_ai_call(uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.note_ai_call(uuid,jsonb) to service_role;
