-- T130 AI 조사 실행기가 대시보드와 같은 요청문을 만들 재료(docs/adr/2026-12-08-ai-agent-stage-a.md 2.1).
--
-- 운영 첫 시험(2026-12-14)에서 실행기는 MCP용 private.ai_incident로 요청문을 만들어, 대시보드가 쓰는
-- incident_prompt_context의 외부 호출 비중(T106)·메모리 흐름(flow_minutes)·요청량 비교와 서버 기록·해결 확인이 빠졌다.
-- 그래서 AI 요청문 판단이 '종류 불명 · 확신 낮음'이었다.
--
-- ai_runner_prompt(job)는 대시보드 loadMonitor가 문제 하나를 열 때 읽는 것과 같은 값을 한 번에 돌려준다.
-- Worker는 이것을 web/src/incident-view.ts issueContext → issue-prompt.ts buildIssuePrompt에 그대로 넣는다.
--
-- 재사용: incident_prompt_context·incident_verification은 소유자(auth.uid())를 확인하는 authenticated 전용 RPC다.
-- 본문을 복사하면 이후 바뀐 근거가 다시 갈라지므로, 이 함수 안에서만 그 job 앱의 소유자로 클레임을 잠시 바꿔 부르고
-- 바로 되돌린다(set_config is_local, 이 트랜잭션 안에서만). 부를 수 있는 쪽은 service_role뿐이고, 대상은
-- collecting 상태 job 하나의 문제다. 소유자가 대시보드에서 볼 수 있는 값보다 넓게 읽지 않는다.
--
-- 가림: 기능 이름·경로·오류·단계 이름은 ai_incident와 같은 private.ai_text·route·error_kind·error_name·step_name을
-- 거친다(오류 예시는 수집 때 이미 같은 함수로 줄여 저장돼 다시 걸러도 같다). Worker는 만든 요청문 전체를 redact.js로
-- 한 번 더 가린다.

create function public.ai_runner_prompt(p_job uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
 j private.ai_jobs; i public.incidents; f public.features; owner uuid;
 old_claims text; old_sub text; checked jsonb; onset timestamptz;
begin
 select * into j from private.ai_jobs where id=p_job and status='collecting';
 if not found then return null; end if;
 select * into i from public.incidents where id=j.incident_id;
 if not found then return null; end if;
 select owner_id into owner from public.apps where id=i.app_id;
 if owner is null then return null; end if;
 select * into f from public.features where app_id=i.app_id and id=i.feature_id;

 old_claims:=current_setting('request.jwt.claims',true);
 old_sub:=current_setting('request.jwt.claim.sub',true);
 perform set_config('request.jwt.claims',jsonb_build_object('sub',owner,'role','authenticated')::text,true);
 perform set_config('request.jwt.claim.sub',owner::text,true);
 -- 오류가 나면 예외가 이 트랜잭션을 끝내므로 바꾼 클레임도 함께 사라진다.
 checked:=jsonb_build_object(
  'prompt_context',public.incident_prompt_context(i.id),
  'server_context',public.incident_server_context(i.id),
  -- 대시보드는 기록 끊김(silent)과 닫음(dismissed)에서 해결 확인을 읽지 않는다.
  'verification',case when i.kind<>'silent' and i.status<>'dismissed' then public.incident_verification(i.id) end);
 perform set_config('request.jwt.claims',coalesce(old_claims,''),true);
 perform set_config('request.jwt.claim.sub',coalesce(old_sub,''),true);

 onset:=coalesce((checked#>>'{prompt_context,incident_start}')::timestamptz,
  (checked#>>'{prompt_context,slow_start}')::timestamptz,i.opened_at);

 return checked || jsonb_build_object(
  'now',now(),
  'incident',jsonb_build_object('id',i.id,'feature_id',i.feature_id,'kind',i.kind,'status',i.status,
   'opened_version',i.opened_version,'resolved_version',i.resolved_version,'opened_at',i.opened_at,'closed_at',i.closed_at,
   'metric_at_open',i.metric_at_open,'metric_worst',i.metric_worst,
   'notifications',(select coalesce(jsonb_agg(jsonb_build_object('event',n.event,'sent_at',n.sent_at,'ok',n.ok) order by n.sent_at),'[]')
     from public.notifications n where n.incident_id=i.id)),
  'feature',case when f.id is not null then jsonb_build_object('id',f.id,'kind',f.kind,'name',coalesce(private.ai_text(f.name),'기능'),
   'method',f.method,'route',private.ai_text(private.route(f.route)),'slow_threshold_ms',f.slow_threshold_ms,'baselines',null) end,
  -- 같이 생긴 문제(concurrentIssues ±10분, saturationGroupSize ±2분)를 고를 이웃 문제와 기능 이름.
  -- 이웃이 50개를 넘으면 시작 시각(onset)이나 열린 시각에 가까운 것부터 남긴다(concurrentIssues가 onset 거리순으로 고른다).
  -- 돌려주는 순서는 대시보드 목록과 같은 열린 시각 내림차순이다.
  'features',(select coalesce(jsonb_agg(jsonb_build_object('id',x.id,'name',coalesce(private.ai_text(x.name),'기능')) order by x.id),'[]')
   from public.features x where x.app_id=i.app_id),
  'incidents',(select coalesce(jsonb_agg(jsonb_build_object('id',x.id,'feature_id',x.feature_id,'kind',x.kind,'status',x.status,
     'opened_version',x.opened_version,'resolved_version',x.resolved_version,'opened_at',x.opened_at,'closed_at',x.closed_at,
     'metric_at_open',x.metric_at_open,'metric_worst',x.metric_worst,'notifications','[]'::jsonb) order by x.opened_at desc,x.id),'[]')
   from (select * from public.incidents x where x.app_id=i.app_id and x.id<>i.id
     and x.opened_at between least(i.opened_at,onset)-interval '15 minutes' and greatest(i.opened_at,onset)+interval '15 minutes'
     order by least(abs(extract(epoch from x.opened_at-onset)),abs(extract(epoch from x.opened_at-i.opened_at))),
       x.opened_at desc,x.id limit 50) x),
  -- 배포 비교·최근 배포 여부(issueContext의 versions·noRecentDeployment·hadPreviousVersion).
  'versions',(select coalesce(jsonb_agg(jsonb_build_object('version',v.version,'first_seen_at',v.first_seen_at,'last_seen_at',v.last_seen_at)
     order by v.first_seen_at desc,v.version),'[]')
   from (select * from public.app_versions v where v.app_id=i.app_id order by v.first_seen_at desc,v.version limit 200) v),
  -- 대시보드와 같은 오류 예시: 시작 10분 전부터 닫힐 때까지, 느림이면 4xx를 빼고 더 넉넉히.
  'samples',case when i.kind='silent' or f.id is null then '[]'::jsonb else
   (select coalesce(jsonb_agg(jsonb_build_object('at',s.at,'error_kind',private.error_kind(s.error_kind),
      'message',private.error_name(s.message),'http_status',s.http_status) order by s.at desc,s.id),'[]')
    from (select * from public.error_samples e where e.app_id=i.app_id and e.feature_id=f.id
      and e.at between onset-interval '10 minutes' and coalesce(i.closed_at,now())
      and (i.kind<>'slow' or e.http_status is null or e.http_status<400 or e.http_status>=500)
      order by e.at desc,e.id limit case when i.kind='slow' then 100 else 5 end) s) end,
  'step',case when i.kind='silent' or f.id is null then null else
   (select private.step_name(a.step) from public.attempts a where a.app_id=i.app_id and a.feature_id=f.id and a.status='failure'
     and a.step is not null
     and a.ended_at between i.opened_at-case when i.kind='unconfirmed' then interval '1 hour' else interval '30 minutes' end
       and coalesce(i.closed_at,now())
     order by a.ended_at desc limit 1) end);
end $$;
revoke all on function public.ai_runner_prompt(uuid) from public,anon,authenticated,service_role;
grant execute on function public.ai_runner_prompt(uuid) to service_role;
