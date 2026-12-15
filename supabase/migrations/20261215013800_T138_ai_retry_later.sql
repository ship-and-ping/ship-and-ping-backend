-- T138 AI 호출의 일시적 실패를 늦춰서 다시 시도한다(docs/개선-기록/ai-비서.md). T131·T133·T135 마이그레이션은 고치지 않고 덧붙인다.
--
-- 2026-12-15 T136 재시험 조사 4d07b585: 1회째 호출이 응답 머리 90초 시간 초과, 4분 뒤 2회째가 1.3초 만에 503 UNAVAILABLE로
-- 끝나 calls 2에서 failed(ai_http). 지금까지는 일시적 실패도 잠금(3분)이 풀리는 다음 회차에 한 번만 다시 불렀다.
-- Gemini 과부하는 몇 분 넘게 이어지는 일이 있어 3~4분 뒤 한 번으로는 넘기지 못한다.
--
-- 1. defer_ai_call: Worker가 일시적 실패(시간 초과·429·500·502·503·504·연결 실패)를 받으면 job을 끝내지 않고 잠금
--    (locked_until)을 다시 부를 시각까지 늦춘다. claim_ai_job은 잠금이 지난 calling만 잡으므로 그 시각 전에는 어느 작업자도
--    잡지 않는다. 간격은 Worker가 정하고(2분·5분·10분, Gemini가 다시 시도 시각을 주면 그 값) DB는 60초~1시간으로 자른다.
--    상한을 넘으면 그 이유로 failed(ai_end_job이 체험을 한 번 돌려준다). 상한은 DB 한곳에서만 판정한다.
--      호출 4번(private.ai_max_calls): 2·5·10분 간격이면 4번째 호출이 첫 호출 뒤 약 20~27분이다. 하루 전체 호출 상한
--        (ai_settings.daily_call_cap 50)에서 조사 하나가 쓸 수 있는 몫을 2번에서 4번으로만 늘린다. call_log도 최근 4개다.
--      첫 호출 뒤 45분(private.ai_retry_window): 다음 호출 예정 시각이 이 안이어야 한다. 4번째 호출의 최악 시각
--        (매번 90초 시간 초과 + 회차 간격 2분)보다 넉넉하고, 문제가 열린 뒤 한 시간 안에 결과(보고서 또는 실패)를 낸다.
--        Gemini가 하루 한도처럼 긴 시각을 주면 이 창을 넘어 바로 끝난다.
--    부른 호출 번호(p_call)가 지금 calls와 다르면 그 사이 다른 실행이 다시 불렀다는 뜻이라 아무것도 바꾸지 않는다.
--    묶인 문제가 모두 닫혔으면 기다리지 않고 skipped(closed)로 끝낸다(T131 규칙. 다시 부를 때 start_ai_call도 본다).
-- 2. claim_ai_job: 호출 단계 상한을 calls 2 → ai_max_calls(4)로. 호출까지 가지 못한 회차(attempts − calls)가 4번이면
--    끝내는 것은 T131과 같은 뜻이다(전에는 attempts 4).
-- 3. start_ai_call: calls 상한을 같은 함수로, 첫 호출 시각(first_called_at)을 남기고 다시 시도 예정(retry_at)을 지운다.
-- 4. ai_report: 다시 부를 시각을 기다리는 중이면 retry_at을 준다(화면 '잠시 뒤 다시 시도 중').
-- 하루 호출 상한(ai_call_room)·체험 hold/refund·닫힌 문제 건너뛰기는 그대로 claim·start_ai_call·ai_end_job이 지킨다.

alter table private.ai_jobs
 add column first_called_at timestamptz,
 add column retry_at timestamptz;

create function private.ai_max_calls() returns integer language sql immutable set search_path='' as $$
 select 4
$$;
create function private.ai_retry_window() returns interval language sql immutable set search_path='' as $$
 select interval '45 minutes'
$$;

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
  if j.status=working and (case when p_stage='call' then j.calls>=private.ai_max_calls() or j.attempts-j.calls>=4
                                else j.attempts>=2 end) then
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

create or replace function public.start_ai_call(p_job uuid, p_prompt_version text) returns boolean
language plpgsql security definer set search_path='' as $$
declare j private.ai_jobs; problem text;
begin
 select * into j from private.ai_jobs where id=p_job and status='calling' for update;
 if not found then return false; end if;
 problem:=private.ai_job_problem(j);
 if problem is not null then perform private.ai_end_job(j.id,'skipped',problem); return false; end if;
 if j.calls>=private.ai_max_calls() then perform private.ai_end_job(j.id,'failed','attempts'); return false; end if;
 perform private.ai_lock_global();
 if not private.ai_call_room() then perform private.ai_end_job(j.id,'skipped','daily_cap'); return false; end if;
 insert into private.ai_usage(owner_id,kind,job_id) select owner_id,'call',j.id from public.apps where id=j.app_id;
 update private.ai_jobs set called_at=now(),first_called_at=coalesce(first_called_at,now()),retry_at=null,calls=calls+1,
  prompt_version=left(p_prompt_version,40) where id=j.id;
 insert into private.ai_activity(app_id,job_id,action,detail)
  values (j.app_id,j.id,'ai_called',jsonb_build_object('prompt_version',left(p_prompt_version,40)));
 return true;
end $$;

-- 일시적 실패 뒤 다시 부를 시각 정하기. true면 그 시각까지 잠갔고, false면 끝냈거나(상한·닫힘) 바꿀 job이 없다.
create function public.defer_ai_call(p_job uuid, p_call integer, p_reason text, p_delay_s integer, p_http_status integer default null)
returns boolean language plpgsql security definer set search_path='' as $$
declare j private.ai_jobs; problem text; next_at timestamptz;
begin
 if p_reason is null or p_reason !~ '^[a-z_]{1,40}$' then raise exception 'invalid reason' using errcode='22023'; end if;
 select * into j from private.ai_jobs where id=p_job and status='calling' and called_at is not null for update;
 if not found or j.calls is distinct from p_call then return false; end if;
 problem:=private.ai_job_problem(j);
 if problem is not null then perform private.ai_end_job(j.id,'skipped',problem); return false; end if;
 next_at:=now()+make_interval(secs=>least(greatest(coalesce(p_delay_s,0),60),3600));
 if j.calls>=private.ai_max_calls() or next_at>coalesce(j.first_called_at,j.called_at)+private.ai_retry_window() then
  perform private.ai_end_job(j.id,'failed',p_reason,case when p_http_status between 100 and 599 then p_http_status end);
  return false;
 end if;
 update private.ai_jobs set locked_until=next_at,retry_at=next_at where id=j.id;
 return true;
end $$;

create or replace function public.ai_report(p_incident uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare i public.incidents:=private.owned_incident(p_incident);
begin
 return (select jsonb_build_object('status',j.status,'reason',j.reason,'repo',j.full_name,'files',coalesce(j.files,'[]'),
  'injection_suspected',j.injection_suspected,'created_at',j.created_at,'called_at',j.called_at,'finished_at',j.finished_at,
  'retry_at',case when j.status='calling' and j.retry_at>now() then j.retry_at end,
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

revoke all on function private.ai_max_calls(),private.ai_retry_window() from public,anon,authenticated,service_role;
revoke all on function public.defer_ai_call(uuid,integer,text,integer,integer) from public,anon,authenticated,service_role;
grant execute on function public.defer_ai_call(uuid,integer,text,integer,integer) to service_role;
