-- T153: 2026-12-21 전체 흐름 시험(T152)에서 나온 DB 쪽 두 가지(docs/개선-기록/T153-전체흐름-시험-후속.md).
--
-- 1) 진행 중 사건의 "사건 중 분당 요청"이 덜 찬 구간 때문에 낮게 나왔다(결함1: 평소 44.33건 → 27.11건, 실제 매분 45건).
--    20261128005201_incident_context.sql의 current_rate는 열린 사건이면 traffic_start부터 now()까지의 stats_5m 합을
--    지난 분 수로 나눈다. 수집기는 구간이 끝난 뒤 묶어서 보내므로 지금 채워지는 5분 구간의 요청은 아직 다 오지 않았는데
--    분모는 지금까지 흐른 시간을 다 센다. 열린 사건은 늦게 오는 기록까지 도착한(끝난 지 90초 지난) 5분 구간만 쓰고,
--    그런 구간이 아직 없으면 끝난 지 150초 지난 1분(흐름 표의 'exact'와 같은 기준)만 쓴다. 둘 다 없으면 값을 비운다
--    (요청문은 "기록 부족"으로 쓴다). 닫힌 사건은 전부터 끝난 구간만 쓰므로 그대로다.
--    1분 흐름 표(request_flow_seconds)는 abort·timeout이 아닌 status 0 네트워크 오류를 담지 않는다(worker ingest.rs).
--    그래서 실패 사건은 1분 대체를 쓰지 않고 끝난 5분 구간을 기다린다. 네트워크 오류가 몰린 실패 사건 초반에
--    요청이 적게 세어져 "앱 전체 요청이 평소보다 적어요"가 붙는 것보다 몇 분 "기록 부족"이 낫다.
--
-- 2) 4xx 급증이 늦게 열렸다(결함5: 12:20부터 메모 추가 100% 422인데 12:35에 열림). 30분 창 전체에서 4xx가 절반을
--    넘어야 열려서, 앞 버전의 정상 요청이 섞인 창이 절반을 넘기까지 15분이 걸렸다. 30분 규칙은 그대로 두고, 그 규칙에
--    안 걸린 기능에만 빠른 규칙을 더한다. 30분 창 안에 처음 기록된 새 버전이 최근 10~15분(10분 전이 든 5분 구간부터
--    지금 구간까지)에 4xx 10건 이상, 4xx 비율 80% 이상이고, 이 기능의 평소 기록(7일, 20건 이상)에서 4xx 비율이
--    10% 이하일 때다. 401·403·429 제외, 이전 수집기 구간 대기, 최근 1시간 안에 닫힌 사건 이후만 보는 것은 30분 규칙과 같다.
--    빠른 규칙으로 연 사건은 닫힐 때까지 같은 창(최근 10~15분)·같은 버전 기준으로만 이어서 판단한다. 30분 규칙 값으로
--    넘어가면 evaluate_app의 심각도 재계산(여는 심각도 × 지금 실패 수 / 여는 실패 수)이 창 차이만큼 부풀어
--    metric_worst와 "더 나빠짐" 알림이 틀린다. 다만 짧은 창의 4xx가 5건이 안 될 만큼 요청이 적으면 같은 버전 범위의
--    30분 창으로 이어서 본다(앞 버전 행은 여전히 빼고, window 30으로 낸다). 그러지 않으면 사건이 알림 없이 닫혔다가
--    30분 규칙으로 다시 열린다.

---------------------------------------------------------------------------
-- 1) 열린 사건의 사건 중 분당 요청
---------------------------------------------------------------------------
-- now_at은 기준 시각이다. 부르는 곳은 비워 두어 now()를 쓰고, 시험은 고정 시각을 넘겨 실행 시각과 상관없이 같은 경로를 본다.
create function private.incident_live_rpm(issue public.incidents,since_at timestamptz,now_at timestamptz default now()) returns numeric
language sql stable set search_path='' as $$
 with bounds as (
  select date_bin('5 minutes',now_at-interval '90 seconds',timestamptz 'epoch') bucket_until,
   date_trunc('minute',now_at-interval '150 seconds') minute_until
 )
 select case
  when b.bucket_until>since_at then
   (select coalesce(sum(s.total),0) from public.stats_5m s
    where s.app_id=issue.app_id and s.bucket>=since_at and s.bucket<b.bucket_until)
   /(extract(epoch from b.bucket_until-since_at)/60)
  -- 1분 흐름 표에는 네트워크 오류가 없어 실패 사건이면 낮게 센다.
  when b.minute_until>since_at and issue.kind<>'failure' then
   (select coalesce(sum(r.completed::bigint+r.interrupted),0) from private.request_flow_seconds r
    join public.features f on f.id=r.feature_id
    where f.app_id=issue.app_id and r.stamp>=since_at and r.stamp<b.minute_until)
   /(extract(epoch from b.minute_until-since_at)/60)
 end
 from bounds b
$$;
revoke all on function private.incident_live_rpm(public.incidents,timestamptz,timestamptz) from public,anon,authenticated,service_role;

-- 20261205010600_incident_external_share.sql과 같고, 열린 사건의 incident_rpm만 incident_live_rpm으로 바꾼다.
-- traffic_start는 incident_context_before_peak와 같은 규칙으로 다시 구한다.
create or replace function public.incident_prompt_context(incident_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  -- The existing RPC checks the owner before reading the incident.
  context jsonb := private.incident_context_before_peak(incident_id);
  issue public.incidents;
  snapshot jsonb;
  peak jsonb;
  external jsonb;
  onset timestamptz;
  start_bucket timestamptz;
  traffic_start timestamptz;
begin
  select * into strict issue from public.incidents where id=incident_id;
  if issue.kind='silent' then return context; end if;
  if issue.closed_at is null and jsonb_typeof(context->'incident_rpm')='number' then
    onset := coalesce(issue.first_slow_bucket,issue.first_failure_at,issue.opened_at);
    start_bucket := date_bin('5 minutes',onset,'epoch');
    traffic_start := case when start_bucket=onset then start_bucket else start_bucket+interval '5 minutes' end;
    if issue.first_slow_bucket is not null and (issue.metric_at_open->>'window')::int=10 then
      traffic_start := greatest(traffic_start,date_bin('5 minutes',issue.opened_at-interval '10 minutes','epoch')+interval '5 minutes');
    end if;
    context := context || jsonb_build_object('incident_rpm',private.incident_live_rpm(issue,traffic_start));
  end if;
  snapshot := issue.metric_at_open->'rpm_snapshot';
  context := context || jsonb_build_object('flow_minutes',
    coalesce(snapshot->'flow_minutes',private.incident_flow_minutes(issue)),'rpm_fixed',snapshot is not null,
    -- A server key means server instrumentation; otherwise only the browser records requests.
    'server_connected',exists(select from public.app_keys k where k.app_id=issue.app_id and k.kind='srv'));
  if issue.feature_id is not null and context->>'incident_start' is not null then
    external := private.incident_external_share(issue,(context->>'incident_start')::timestamptz);
    if external is not null then context := context || jsonb_build_object('external_share',external); end if;
  end if;
  if issue.metric_at_open->>'slow_rule' is distinct from 'saturation' then return context; end if;
  peak := case when snapshot is not null then snapshot->'peak' else private.incident_rpm_peak(issue) end;
  return context || coalesce(peak,'{}'::jsonb);
end $$;
revoke all on function public.incident_prompt_context(uuid) from public,anon,authenticated,service_role;
grant execute on function public.incident_prompt_context(uuid) to authenticated;

---------------------------------------------------------------------------
-- 2) 새 버전의 4xx 급증을 짧은 구간으로 빨리 연다
---------------------------------------------------------------------------
-- signals_for는 language sql 본문이라 실행 때 이름으로 찾는다. 기존 함수를 30분 규칙 이름으로 옮기고
-- 같은 이름(client_error_surges)에 두 규칙을 합친 함수를 둔다.
alter function private.client_error_surges(uuid) rename to client_error_surges_window;

create function private.client_error_fast_surges(target_app uuid)
returns table(feature_id uuid,severity numeric,metric jsonb,version text,latest timestamptz)
language sql stable set search_path='' as $$
 with bounds as materialized (
  select date_bin('5 minutes',now()-interval '10 minutes',timestamptz 'epoch') fast_start,
   date_bin('5 minutes',now()-interval '30 minutes',timestamptz 'epoch') window_start
 ), cutoffs as (
  select i.feature_id,max(i.closed_at) closed_at from public.incidents i
  where i.app_id=target_app and i.kind='failure' and i.status in ('resolved','quiet') and i.closed_at>=now()-interval '1 hour'
  group by i.feature_id
 ), recent as materialized (
  -- 버전마다 따로 센다: 앞 버전의 정상 요청이 섞이지 않는다.
  select f.id feature_id,s.version,max(c.closed_at) closed_at,sum(s.total)::bigint total,sum(s.failures)::bigint failures,
   sum(s.client_errors)::bigint raw_errors,sum(s.client_errors-s.excluded_client_errors)::bigint errors,
   min(s.bucket) filter(where s.client_errors>s.excluded_client_errors) first_bucket,max(s.bucket) latest
  from public.features f cross join bounds b
  join public.stats_5m s on s.app_id=f.app_id and s.feature_id=f.id and s.bucket between b.fast_start and now()
  join public.app_versions v on v.app_id=f.app_id and v.version=s.version and v.first_seen_at>=b.window_start
  left join cutoffs c on c.feature_id=f.id
  where f.app_id=target_app and f.kind='auto' and f.method is distinct from '*'
   and (c.closed_at is null or s.bucket>c.closed_at)
  group by f.id,s.version
  -- 4xx 10건 이상: 80% 조건과 함께 요청도 10건 이상이다. 배포 직후 손으로 검증 실패 경로를 몇 번 눌러 본
  -- 정도(422 9건 + 200 1건)로는 열지 않는다.
  having not bool_or(s.excluded_client_errors is null and s.client_errors>0)
   and sum(s.client_errors-s.excluded_client_errors)>=10
   and sum(s.client_errors-s.excluded_client_errors)*5>=sum(s.total)*4
 ), usual as (
  -- 30분 규칙의 평소와 같다(7일, 창 앞, 실패 사건 구간 제외). 새 버전은 창 안에서 처음 기록돼 평소에 섞이지 않는다.
  select r.*,u.total usual_total,u.errors usual_errors
  from recent r cross join bounds b cross join lateral (
   select coalesce(sum(s.total),0)::bigint total,coalesce(sum(s.client_errors-coalesce(s.excluded_client_errors,0)),0)::bigint errors
   from public.stats_5m s where s.app_id=target_app and s.feature_id=r.feature_id
    and s.bucket>=now()-interval '7 days' and s.bucket<b.window_start
    and not exists(select from public.incidents i where i.app_id=target_app and i.feature_id=r.feature_id and i.kind='failure'
     and s.bucket+interval '5 minutes'>i.opened_at and (i.closed_at is null or s.bucket<i.closed_at))
  ) u
 ), judged as (
  select distinct on (u.feature_id) u.*,u.usual_errors::numeric/u.usual_total usual_ratio
  from usual u
  where u.usual_total>=20 and u.usual_errors*10<=u.usual_total
  order by u.feature_id,u.errors desc,u.version
 )
 select j.feature_id,round(j.errors::numeric/j.total,3),
  jsonb_build_object('failure_rule','client_error_surge','window',10,'total',j.total,'failures',j.errors,'consecutive',false,
   'client_errors',j.errors,'excluded_client_errors',j.raw_errors-j.errors,'server_failures',j.failures,
   'client_error_ratio',round(j.errors::numeric/j.total,3),
   -- client_error_threshold는 실제로 연 기준(0.8)이다. 회복 판정(verification_progress)과 열린 동안의 판단은
   -- 30분 규칙과 같은 기준을 client_error_recovery_threshold로 따로 남겨 쓴다.
   'client_error_threshold',0.8,'client_error_recovery_threshold',round(greatest(0.5,2*j.usual_ratio),3),'client_error_fast',true,
   'usual_client_error_ratio',round(j.usual_ratio,3),'usual_total',j.usual_total,'client_error_basis','usual',
   'http_status',(select mode() within group(order by e.http_status) from public.error_samples e cross join bounds b
     where e.app_id=target_app and e.feature_id=j.feature_id and e.version=j.version and e.http_status between 400 and 499
      and e.http_status not in (401,403,429) and e.at>=greatest(b.fast_start,j.closed_at+interval '1 microsecond') and e.at<=now()),
   'surge_start',case when j.first_bucket>=date_bin('5 minutes',now(),timestamptz 'epoch') then now() else j.first_bucket end),
  j.version,j.latest
 from judged j
$$;

-- 빠른 규칙으로 연 사건이 열려 있는 동안의 신호. 여는 값과 같은 창(10분 전이 든 5분 구간부터 지금까지)과 같은 버전
-- (연 버전과 그 뒤에 처음 기록된 버전, 앞 버전은 빼기)으로 세어 evaluate_app의 심각도 비교가 같은 척도가 된다.
-- 계속 열려 있다고 보는 기준은 30분 규칙과 같은 회복 기준(평소 비율 × 2, 최소 50%)과 4xx 5건이다.
-- 수정2: 요청이 적은 기능(15분에 4xx 4건 같은)은 짧은 창에서 5건이 안 돼 신호가 끊기고, 2시간 뒤 알림 없이 quiet으로
-- 닫힌 다음 30분 규칙이 같은 문제로 새 사건을 다시 연다. 짧은 창이 기준에 못 미치면 같은 버전 범위의 30분 창
-- (30분 규칙과 같은 창)으로 한 번 더 보고, 그때는 window 30으로 낸다. 짧은 창이 기준을 넘으면 언제나 짧은 창 값이다.
create function private.client_error_fast_held(target_app uuid)
returns table(feature_id uuid,severity numeric,metric jsonb,version text,latest timestamptz)
language sql stable set search_path='' as $$
 with bounds as materialized (
  select date_bin('5 minutes',now()-interval '10 minutes',timestamptz 'epoch') fast_start,
   date_bin('5 minutes',now()-interval '30 minutes',timestamptz 'epoch') window_start
 ), counted as (
  select i.id,i.feature_id,i.opened_version,i.metric_at_open,
   coalesce((i.metric_at_open->>'client_error_recovery_threshold')::numeric,0.5) threshold,
   sum(s.total) filter(where s.bucket>=b.fast_start)::bigint fast_total,
   sum(s.failures) filter(where s.bucket>=b.fast_start)::bigint fast_failures,
   sum(s.client_errors) filter(where s.bucket>=b.fast_start)::bigint fast_raw,
   sum(s.client_errors-s.excluded_client_errors) filter(where s.bucket>=b.fast_start)::bigint fast_errors,
   bool_or(s.excluded_client_errors is null and s.client_errors>0) filter(where s.bucket>=b.fast_start) fast_unsplit,
   sum(s.total)::bigint long_total,sum(s.failures)::bigint long_failures,sum(s.client_errors)::bigint long_raw,
   sum(s.client_errors-s.excluded_client_errors)::bigint long_errors,
   bool_or(s.excluded_client_errors is null and s.client_errors>0) long_unsplit,
   max(s.bucket) latest
  from public.incidents i cross join bounds b
  join public.app_versions o on o.app_id=i.app_id and o.version=i.opened_version
  join public.app_versions v on v.app_id=i.app_id and v.first_seen_at>=o.first_seen_at
  join public.stats_5m s on s.app_id=i.app_id and s.feature_id=i.feature_id and s.version=v.version
   and s.bucket between b.window_start and now()
  where i.app_id=target_app and i.kind='failure' and i.status='open' and i.metric_at_open->>'client_error_fast'='true'
  group by i.id
 ), held as (
  select distinct on (c.id) c.feature_id,c.opened_version,c.metric_at_open,c.latest,w.*
  from counted c cross join lateral (values
   (10,c.fast_total,c.fast_failures,c.fast_raw,c.fast_errors,c.fast_unsplit),
   (30,c.long_total,c.long_failures,c.long_raw,c.long_errors,c.long_unsplit)
  ) w(win,total,failures,raw_errors,errors,unsplit)
  where not coalesce(w.unsplit,false) and w.errors>=5 and w.errors>=w.total*c.threshold
   -- 30분 창은 짧은 창의 4xx가 5건이 안 될 때(요청이 적을 때)만 본다. 짧은 창에 4xx가 충분한데 비율이 회복 기준
   -- 아래로 내려갔으면 회복 중이므로, 앞 구간 4xx로 붙잡아 두거나 실패 수를 키워 심각도를 부풀리지 않는다.
   and (w.win=10 or coalesce(c.fast_errors,0)<5)
  order by c.id,w.win
 )
 select h.feature_id,round(h.errors::numeric/h.total,3),
  (h.metric_at_open-'severity'-'requests_per_minute')||jsonb_build_object('window',h.win,'total',h.total,'failures',h.errors,
   'client_errors',h.errors,'excluded_client_errors',h.raw_errors-h.errors,'server_failures',h.failures,
   'client_error_ratio',round(h.errors::numeric/h.total,3)),
  h.opened_version,h.latest
 from held h
$$;

create function private.client_error_surges(target_app uuid)
returns table(feature_id uuid,severity numeric,metric jsonb,version text,latest timestamptz)
language sql stable set search_path='' as $$
 with fast_open as materialized (
  select i.feature_id from public.incidents i
  where i.app_id=target_app and i.kind='failure' and i.status='open' and i.metric_at_open->>'client_error_fast'='true'
 ), window_rule as materialized (
  select w.* from private.client_error_surges_window(target_app) w
  where not exists(select from fast_open o where o.feature_id=w.feature_id)
 )
 select * from window_rule
 union all
 select q.* from private.client_error_fast_surges(target_app) q
 where not exists(select from window_rule w where w.feature_id=q.feature_id)
  and not exists(select from fast_open o where o.feature_id=q.feature_id)
 union all
 select h.* from private.client_error_fast_held(target_app) h
$$;
revoke all on function private.client_error_surges(uuid),private.client_error_surges_window(uuid),
 private.client_error_fast_surges(uuid),private.client_error_fast_held(uuid) from public,anon,authenticated,service_role;

-- 20261130011000_client_error_surge.sql과 같고, 빠른 규칙 사건은 연 기준(0.8)이 아니라 회복 기준으로 본다.
create or replace function private.verification_progress(issue public.incidents)
returns table(version text,consecutive_successes integer,latest_duration_ms integer,latest_success boolean)
language sql stable set search_path='' as $$
 select p.version,
  case when issue.metric_at_open->>'failure_rule'='client_error_surge' and exists(
    select from (
     select sum(s.client_errors-coalesce(s.excluded_client_errors,0))::bigint errors,sum(s.total) total from public.stats_5m s
     where s.app_id=issue.app_id and s.feature_id=issue.feature_id and s.version=p.version
      and s.bucket>=date_bin('5 minutes',issue.opened_at,timestamptz 'epoch')
    ) t
    where t.errors>=5 and t.errors>=t.total*
     case when issue.metric_at_open->>'client_error_basis'='usual'
      then coalesce((issue.metric_at_open->>'client_error_recovery_threshold')::numeric,
       (issue.metric_at_open->>'client_error_threshold')::numeric,0.5) else 0.5 end)
   then 0 else p.consecutive_successes end,
  p.latest_duration_ms,p.latest_success
 from private.verification_before_client_errors(issue) p
$$;
revoke all on function private.verification_progress(public.incidents) from public,anon,authenticated,service_role;

---------------------------------------------------------------------------
-- 3) 알림 채널: 대시보드 문제 흐름이 메일·푸시 두 줄("알림 보냄" 두 번)을 한 줄로 묶어 채널 이름을 쓴다.
---------------------------------------------------------------------------
-- 대시보드(loadMonitor)가 notifications(event,sent_at,ok,channel)을 읽으므로, 같은 모양을 주는 AI 실행기 입력
-- (20261214000100_ai_runner_prompt.sql, 모양 계약은 supabase/tests/ai_runner_prompt.sql)도 channel을 더한다.
-- 본문을 다시 쓰지 않고 감싸서 incident.notifications만 바꾼다. 채널 값은 정해 둔 글자(email·push·slack)뿐이다.
alter function public.ai_runner_prompt(uuid) rename to ai_runner_prompt_before_channel;
alter function public.ai_runner_prompt_before_channel(uuid) set schema private;
revoke all on function private.ai_runner_prompt_before_channel(uuid) from public,anon,authenticated,service_role;

create function public.ai_runner_prompt(p_job uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare result jsonb := private.ai_runner_prompt_before_channel(p_job);
begin
 if jsonb_typeof(result->'incident')='object' then
  result := jsonb_set(result,'{incident,notifications}',(select coalesce(jsonb_agg(jsonb_build_object(
    'event',n.event,'sent_at',n.sent_at,'ok',n.ok,'channel',n.channel) order by n.sent_at),'[]')
   from public.notifications n where n.incident_id=(result#>>'{incident,id}')::uuid));
 end if;
 return result;
end $$;
revoke all on function public.ai_runner_prompt(uuid) from public,anon,authenticated,service_role;
grant execute on function public.ai_runner_prompt(uuid) to service_role;
