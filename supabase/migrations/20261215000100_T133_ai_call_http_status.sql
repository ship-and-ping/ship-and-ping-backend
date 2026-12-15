-- T133 AI 호출 ai_http 실패 원인(docs/개선-기록/ai-비서.md). T131 마이그레이션은 고치지 않고 덧붙인다.
--
-- 2026-12-15 T131·T132 배포 뒤 첫 AI 호출 2번이 failed(ai_http)로 끝났지만 call_log에 HTTP 상태 번호도 Gemini 오류
-- 이름도 없어 원인을 가를 수 없었다. note_ai_call이 두 칸을 더 받는다.
--   http_status: 숫자 3자리(100~599). 그 밖의 값·글자·소수는 버린다.
--   error_status: Gemini 오류 본문 error.status 같은 정해진 모양의 대문자 이름(^[A-Z_]{1,40}$, 예: INVALID_ARGUMENT,
--     UNAVAILABLE). 오류 메시지·요청 내용은 받지 않는다. 모양이 다르면 버린다.
-- 나머지 칸·권한·대상 job 조건(calling·called_at)·최근 4개 유지는 T131과 같다.

create or replace function public.note_ai_call(p_job uuid, p_stats jsonb) returns boolean
language plpgsql security definer set search_path='' as $$
declare entry jsonb; http integer;
begin
 if jsonb_typeof(p_stats) is distinct from 'object' then raise exception 'invalid stats' using errcode='22023'; end if;
 http:=private.ai_stat_int(p_stats->'http_status');
 entry:=jsonb_strip_nulls(jsonb_build_object('at',now(),
  'elapsed_ms',private.ai_stat_int(p_stats->'elapsed_ms'),'timeout_ms',private.ai_stat_int(p_stats->'timeout_ms'),
  'bytes',private.ai_stat_int(p_stats->'bytes'),'thoughts',private.ai_stat_int(p_stats->'thoughts'),
  'input_tokens',private.ai_stat_int(p_stats->'input_tokens'),'output_tokens',private.ai_stat_int(p_stats->'output_tokens'),
  'result',private.ai_stat_text(p_stats->'result','^[a-z_]{1,40}$'),
  'phase',private.ai_stat_text(p_stats->'phase','^(headers|body)$'),
  'finish',private.ai_stat_text(p_stats->'finish','^[A-Z_]{1,40}$'),
  'http_status',case when http between 100 and 599 then http end,
  'error_status',private.ai_stat_text(p_stats->'error_status','^[A-Z_]{1,40}$'),
  'model',private.ai_stat_text(p_stats->'model','^[a-z0-9][a-z0-9.-]{0,62}$'),
  'thinking',private.ai_stat_text(p_stats->'thinking','^[A-Za-z0-9:,_.-]{1,60}$')));
 update private.ai_jobs set call_log=(select coalesce(jsonb_agg(e order by n),'[]')
   from jsonb_array_elements(call_log||jsonb_build_array(entry)) with ordinality x(e,n)
   where n>jsonb_array_length(call_log)+1-4)
 where id=p_job and status='calling' and called_at is not null;
 return found;
end $$;

revoke all on function public.note_ai_call(uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.note_ai_call(uuid,jsonb) to service_role;
