-- T112 AI 조사 실행기(docs/adr/2026-12-08-ai-agent-stage-a.md 2.2·2.4·3.1). T111 마이그레이션은 고치지 않고 덧붙인다.
--
-- 1. ai_runner_context(job): ai_job_context와 같은 값 + 배포 비교에 쓸 연 버전·바로 앞 버전.
--    ai_job_context의 incident.versions는 열린 문제에서 [지금 버전, 연 버전]이 될 수 있어 비교 기준을 알 수 없다.
--    앞 버전은 private.ai_incident가 쓰는 조회와 같다(연 버전보다 먼저 보인 마지막 다른 버전).
-- 2. claim_notification_payloads: ai_report 행에 보고서 한 줄 요약(ai_summary)을 붙인다. 알림 문구는 Worker가
--    줄바꿈 제거·길이 제한·주소 모양 지우기를 거쳐 만든다(notify.rs). 보고서가 그사이 지워졌으면 null.

create function public.ai_runner_context(p_job uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare context jsonb; i public.incidents; previous text;
begin
 context:=public.ai_job_context(p_job);
 if context is null then return null; end if;
 select inc.* into i from private.ai_jobs j join public.incidents inc on inc.id=j.incident_id where j.id=p_job;
 select version into previous from public.app_versions where app_id=i.app_id and version<>i.opened_version
  and first_seen_at<i.opened_at order by first_seen_at desc,version limit 1;
 return context || jsonb_build_object('opened_version',i.opened_version,'previous_version',previous);
end $$;
revoke all on function public.ai_runner_context(uuid) from public,anon,authenticated,service_role;
grant execute on function public.ai_runner_context(uuid) to service_role;

create or replace function public.claim_notification_payloads("limit" integer)
returns setof jsonb language sql volatile security definer set search_path='' as $$
  select to_jsonb(n) || jsonb_build_object('app_version',
    case when n.event = 'resolved' then i.resolved_version else i.opened_version end)
    || case when n.event = 'ai_report' then jsonb_build_object('ai_summary',
      (select r.summary from private.ai_jobs j join private.ai_reports r on r.job_id = j.id where j.incident_id = n.incident))
      else '{}'::jsonb end
  from public.claim_notifications($1) n
  left join public.incidents i on i.id = n.incident and i.app_id = n.app;
$$;
revoke all on function public.claim_notification_payloads(integer) from public, anon, authenticated;
grant execute on function public.claim_notification_payloads(integer) to service_role;
