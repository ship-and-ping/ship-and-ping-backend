-- T141 호출 상한으로 끝날 때 마지막 호출의 실패 이유를 남긴다(docs/개선-기록/ai-비서.md). T138 마이그레이션은 고치지 않고 덧붙인다.
--
-- T138 검수 낮은 지적: 4번째 호출이 일시적으로 실패한 뒤 defer_ai_call이 실패하면(RPC 오류, 배포 순서) job은 calling에
-- 남고 잠금(3분)이 풀린 다음 회차의 claim_ai_job이 calls 4를 보고 failed('attempts')로 끝냈다. defer_ai_call이 성공했으면
-- 같은 job이 failed(ai_http, 503)로 끝났을 것이라 기록이 어긋난다.
--
-- claim_ai_job: 호출 단계에서 calls가 상한(private.ai_max_calls)에 닿아 끝낼 때, 모든 호출의 기록이 call_log에 있으면
-- (호출 수만큼, call_log는 최근 4개) 마지막 기록의 result를 이유로, http_status(100~599)를 HTTP 번호로 남긴다.
-- 마지막 기록이 성공(ok)이거나, 기록이 모자라거나(note_ai_call 실패), 모양이 다르면 전처럼 'attempts'다.
-- 호출 전 회차가 4번(attempts − calls)인 경우와 수집 단계 잡기 2번은 그대로 'attempts'다.
-- 나머지(잠금 3분, 닫힌 문제·연결 문제 건너뛰기, 하루 상한, 사본 확인, 돌려주는 값)는 T138 정의와 같다.
-- 권한: security definer, search_path='', 서비스 키 전용(20261209000100에서 정한 grant를 create or replace가 유지한다).

create or replace function public.claim_ai_job(p_stage text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare j private.ai_jobs; waiting text; working text; problem text; p private.ai_payloads; final_call jsonb;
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
   -- T141: 호출을 다 썼으면 마지막 호출의 실패 이유와 HTTP 번호.
   final_call:=case when p_stage='call' and j.calls>=private.ai_max_calls()
                     and jsonb_array_length(j.call_log)>=least(j.calls,4) then j.call_log->-1 end;
   if final_call->>'result' ~ '^[a-z_]{1,40}$' and final_call->>'result'<>'ok' then
    -- note_ai_call이 100~599만 남기므로 세 자리 모양만 보고 바꾼다(모양을 먼저 보지 않으면 형 변환이 실패할 수 있다).
    perform private.ai_end_job(j.id,'failed',final_call->>'result',
     case when final_call->>'http_status' ~ '^[1-5][0-9]{2}$' then (final_call->>'http_status')::integer end);
   else
    perform private.ai_end_job(j.id,'failed','attempts');
   end if;
   continue;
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

revoke all on function public.claim_ai_job(text) from public,anon,authenticated,service_role;
grant execute on function public.claim_ai_job(text) to service_role;
