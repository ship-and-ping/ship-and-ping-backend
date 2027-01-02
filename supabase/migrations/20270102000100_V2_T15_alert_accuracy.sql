-- V2-T15: 잠깐 튄 일로는 알리지 않고, 계속되는 문제는 더 빨리 알린다.
-- 시나리오로 잰 놓침과 헛알림의 원인만 고친다. 잰 값과 고르지 않은 방법은 docs/adr/2027-01-02-alert-accuracy.md에 있다.
--
-- 여는 기준에 더한 것
--   1) 최근 10~15분에 결과 10건 이상, 실패 5건 이상, 실패 20% 이상이면 30분 창을 기다리지 않는다(failure_rule=fast_ratio).
--      30분 창에는 앞의 정상 요청이 섞여 열에 셋이 실패해도 20분 넘게 걸렸다.
--   2) 20%보다 낮아도 30분에 실패 10건 이상, 5% 이상이면서 평소의 3배 이상이고, 5분 칸 다섯 개 이상에 걸치면 연다
--      (failure_rule=sustained_low). 평소 기록 100건이 없으면 열지 않는다.
-- 여는 것을 미루는 경우. 이미 열린 사건과 깊게 보기, 4xx 급증, 새 오류, 응답 멈춤, 바깥 확인, 과부하는 그대로 둔다.
--   3) 자동 기능에서 실패가 한 건뿐이다. 요청별 결과 없이 집계만 있으면 가릴 근거가 없어 전처럼 연다.
--   4) 가장 최근에 받은 결과 다섯 건이 모두 정상이다. 이미 끝난 일이다. 느림은 평소 범위와 견준 것만 미룬다.
--      한도나 임시 기준으로 여는 느림은 정상 범위를 모르므로 그대로 둔다.
--   5) 평소보다 느림이 바로 앞 5분 칸의 중간이나 그 뒤에 시작됐고 새 칸이 2분이 안 됐다. 한 칸이 통째로 느렸으면 미루지 않는다.
--   6) 한 시간 안에 닫힌 뒤 다시 실패했는데 첫 오류 표본이 3분이 안 됐다. 닫힌 뒤의 짧은 창에서는 몇 건도 20%를 넘는다.
-- 그 밖에
--   7) 회복으로 닫혔다가 세 시간 안에 다시 열린 문제는 한 시간 동안 정상이어야 회복으로 닫는다.
--   8) 자원 기록이 없는 브라우저 앱은, 지난 기록이 충분하면 같은 시각 구간이 평소에 채워져 있었을 때만 멈춤으로 본다.
--   9) 두 버전이 섞이면 실패하거나 느린 버전 가운데 더 나중에 나온 것을 문제의 버전으로 적는다. 이름순으로 고르면 되돌린 뒤 닫히지 않았다.
--  10) 낮은 비율로 연 문제는 새 버전의 성공 5건이 아니라 충분한 요청에서 비율이 떨어진 것을 보고 닫는다.
--  11) 먼저 나온 버전의 성공은 문제 버전의 나쁜 결과가 그쳤을 때만 회복으로 본다.

create function private.persistent_failures(target_app uuid)
returns table(feature_id uuid,severity numeric,metric jsonb,version text,latest timestamptz)
language sql stable set search_path='' as $$
 with buckets as materialized (
  select s.feature_id,s.bucket,sum(s.total-s.client_errors)::bigint results,sum(s.failures)::bigint failures
  from public.stats_5m s join public.features f on f.id=s.feature_id and f.kind='auto' and f.method is distinct from '*'
  -- 한 시간 안에 닫힌 문제의 칸은 다시 세지 않는다.
  left join (select i.feature_id,max(i.closed_at) closed_at from public.incidents i where i.app_id=target_app and i.kind='failure'
    and i.status in ('resolved','quiet') and i.closed_at>=now()-interval '1 hour' group by 1) done on done.feature_id=s.feature_id
  where s.app_id=target_app and s.bucket between date_bin('5 minutes',now()-interval '30 minutes',timestamptz 'epoch') and now()
   and (done.closed_at is null or s.bucket>done.closed_at)
  group by 1,2
 ), windows as (
  select b.feature_id,w.minutes,sum(b.results)::bigint results,sum(b.failures)::bigint failures,
   count(*) filter(where b.failures>0) failing_buckets,min(b.bucket) filter(where b.failures>0) first_failing,max(b.bucket) latest
  from buckets b cross join (values(10),(30)) w(minutes)
  where b.bucket>=date_bin('5 minutes',now()-w.minutes*interval '1 minute',timestamptz 'epoch')
  group by 1,2
 ), candidates as (
  select w.*,i.id is not null is_open,i.opened_at from windows w
  left join public.incidents i on i.feature_id=w.feature_id and i.kind='failure' and i.status='open'
  -- 30분 20%로 연 사건도 이어 본다. 실패가 20% 아래로 줄었을 뿐이면 잠잠해진 것으로 닫지 않는다.
  where (i.id is null or i.metric_at_open->>'source'='client' and not i.metric_at_open ? 'stall'
    and coalesce(i.metric_at_open->>'failure_rule','') not in ('new_error','client_error_surge'))
   and case w.minutes when 10 then w.results>=10 and w.failures>=5 and w.failures*5>=w.results
     and (i.id is not null or w.failing_buckets>=2 or w.first_failing<=now()-interval '3 minutes')
    -- 이미 연 문제는 요청이 적어 30분에 다섯 건만 실패해도 이어진 것으로 본다.
    else w.failures>=case when i.id is null then 10 else 5 end and w.failures*20>=w.results and (i.id is not null or w.failing_buckets>=5) end
 ), judged as (
  select c.*,c.failures::numeric/c.results rate,u.results usual_results,u.failures::numeric/nullif(u.results,0) usual_rate
  from candidates c cross join lateral (
   -- 문제가 이어지는 동안의 실패가 평소 값에 섞이지 않게 연 시각보다 앞만 본다.
   select coalesce(sum(s.total-s.client_errors),0)::bigint results,coalesce(sum(s.failures),0)::bigint failures
   from public.stats_5m s where s.app_id=target_app and s.feature_id=c.feature_id and s.bucket>=now()-interval '7 days'
    and s.bucket<date_bin('5 minutes',coalesce(c.opened_at,now())-interval '30 minutes',timestamptz 'epoch')
    -- 지난 장애는 평소 모습이 아니다. 구간을 한 번에 모아 견준다. 집계 줄마다 사건을 찾으면 느리다.
    and not s.bucket<@coalesce((select range_agg(tstzrange(p.opened_at-interval '35 minutes',greatest(p.opened_at,coalesce(p.closed_at,now())),'[]'))
     from public.incidents p where p.app_id=target_app and p.feature_id=c.feature_id and p.kind='failure'
      and p.opened_at<coalesce(c.opened_at,now())),'{}'::tstzmultirange)
  ) u
 )
 select distinct on (j.feature_id) j.feature_id,
  -- 창이 바뀌어도 실패 건수가 아니라 비율끼리 견주도록 절반을 넘지 않게 적는다.
  round(least(j.rate,0.5),3),
  jsonb_build_object('failure_rule',case j.minutes when 10 then 'fast_ratio' else 'sustained_low' end,'window',j.minutes,
   'total',j.results,'failures',j.failures,'consecutive',false,'usual_failure_rate',round(j.usual_rate,4)),
  (select s.version from public.stats_5m s where s.app_id=target_app and s.feature_id=j.feature_id and s.bucket=j.latest
   order by s.bucket desc limit 1),j.latest
 from judged j
 where case j.minutes when 10 then j.usual_results<100 or j.rate>=2*j.usual_rate
  else (j.is_open or j.usual_results>=100) and j.rate>=3*coalesce(j.usual_rate,0) end
 order by j.feature_id,j.minutes
$$;
revoke all on function private.persistent_failures(uuid) from public,anon,authenticated,service_role;

-- 기준을 넘은 신호를 지금 여는 대신 미뤄야 하는지. 미룬 신호는 다음 판정에서 다시 본다.
create function private.hold_opening(target_app uuid,target_feature uuid,signal_kind text,metric jsonb) returns boolean
language sql stable set search_path='' as $$
 with last_five as (
  select r.ms,r.success from private.latest_results r where r.app_id=target_app and r.feature_id=target_feature
  order by r.received_at desc,r.position desc limit 5
 )
 select case signal_kind
  when 'failure' then
   metric->>'failure_rule' is null and (metric->>'failures')::bigint<2 and (select count(*)=5 from last_five)
   -- 서버가 여러 대면 마지막에 온 묶음이 정상인 서버의 것일 수 있다. 오류가 3분 넘게 오고 있거나 두 칸 내리 20%를 넘으면 미루지 않는다.
   or metric->>'failure_rule' is distinct from 'sustained_low' and (select count(*)=5 and bool_and(success) from last_five)
    -- 표본은 버전마다 20건만 남는다. 가득 찼으면 언제부터인지 알 수 없으니 이어진 것으로 본다.
    and not exists(select from public.error_samples e where e.app_id=target_app and e.feature_id=target_feature
     and coalesce(e.http_status,500)>=500 and e.at>now()-interval '10 minutes'
     having max(e.at)>now()-interval '2 minutes' and (count(*)>=20 or min(e.at)<=now()-interval '3 minutes'))
    and (select count(*) from (select from public.stats_5m s where s.app_id=target_app and s.feature_id=target_feature
      and s.bucket>=date_bin('5 minutes',now(),timestamptz 'epoch')-interval '5 minutes' and s.bucket<=now()
      group by s.bucket having sum(s.total-s.client_errors)>=5 and sum(s.failures)*5>=sum(s.total-s.client_errors)) b)<2
   or exists(
    select from (select max(i.closed_at) closed_at from public.incidents i where i.feature_id=target_feature and i.kind='failure'
      and i.status in ('resolved','quiet') and i.closed_at>=now()-interval '1 hour') c
    cross join lateral (select count(*) n,min(e.at) first_at from public.error_samples e
     where e.app_id=target_app and e.feature_id=target_feature and e.at>c.closed_at) e
    -- 표본은 버전마다 20건만 남는다. 가득 찼으면 첫 실패 시각을 알 수 없으니 미루지 않는다.
    where e.n between 1 and 19 and e.first_at>now()-interval '3 minutes')
  when 'slow' then metric->>'slow_rule' is not distinct from 'relative' and (
   (select count(*)=5 and bool_and(l.success and l.ms<=(metric->>'baseline_p95')::numeric) from last_five l)
    -- 지금 칸과 앞 칸의 중앙값이 모두 평소 범위를 넘으면 마지막 묶음이 정상이어도 아직 느린 것이다.
    and (select count(*) from (
     select from private.speed_buckets s cross join lateral private.duration_points(s.success_hist,s.duration_counts,s.complete_min,s.complete_max,s.mean_ms) p
     where s.app_id=target_app and s.feature_id=target_feature
      and s.bucket>=date_bin('5 minutes',now(),timestamptz 'epoch')-interval '5 minutes' and s.bucket<=now()
     group by s.bucket having sum(p.n)>=5 and sum(p.n) filter(where p.ms>(metric->>'baseline_p95')::numeric)*2>sum(p.n)) b)<2
   or now()<date_bin('5 minutes',now(),timestamptz 'epoch')+interval '2 minutes'
    and exists(select from (
     select date_bin('5 minutes',now(),timestamptz 'epoch')-s.bucket age,sum(s.total) total,sum(s.duration_sum_ms) spent,min(e.min_ms) fastest
     from public.stats_5m s left join private.evaluation_buckets e using(app_id,feature_id,version,bucket)
     where s.app_id=target_app and s.feature_id=target_feature
      and s.bucket>=date_bin('5 minutes',now(),timestamptz 'epoch')-interval '10 minutes'
      and s.bucket<date_bin('5 minutes',now(),timestamptz 'epoch') group by 1) p
     having bool_or(p.age=interval '5 minutes' and p.total>=10 and p.spent/p.total<=(metric->>'baseline_p95')::numeric)
      -- 바로 앞 칸의 중간에서 느려졌으면 그 칸에 정상 결과가 섞여 있고 그 앞 칸은 정상이다.
      or bool_or(p.age=interval '5 minutes' and p.fastest<=(metric->>'baseline_p95')::numeric)
       and bool_or(p.age=interval '10 minutes' and p.total>=10 and p.spent/p.total<=(metric->>'baseline_p95')::numeric)))
  else false end
$$;
revoke all on function private.hold_opening(uuid,uuid,text,jsonb) from public,anon,authenticated,service_role;

alter function private.signals_for(uuid) rename to signals_before_accuracy;
create function private.signals_for(target_app uuid) returns table(app_id uuid,feature_id uuid,kind text,
 breached boolean,severity numeric,metric jsonb,version text,latest timestamptz)
language sql stable set search_path='' as $$
 with added as materialized (select * from private.persistent_failures(target_app)
 ), signals as materialized (
  select s.app_id,s.feature_id,s.kind,
   case when p.feature_id is null then s.breached else true end breached,
   case when p.feature_id is null then s.severity else p.severity end severity,
   case when p.feature_id is null then s.metric else coalesce(s.metric,'{}'::jsonb)||p.metric end metric,
   case when p.feature_id is null then s.version else p.version end version,
   case when p.feature_id is null then s.latest else p.latest end latest
  from private.signals_before_accuracy(target_app) s
  left join added p on p.feature_id=s.feature_id and s.kind='failure' and s.metric->>'source'='client' and not coalesce(s.breached,false)
 ), opening as (
  -- 아직 사건이 없는 자동 기능의 실패 비율과 느림만 다시 본다.
  select s.*,s.breached and s.kind in ('failure','slow') and s.metric->>'source'='client' and not s.metric ? 'stall'
    and coalesce(s.metric->>'failure_rule','') not in ('new_error','client_error_surge')
    and s.metric->>'slow_rule' is distinct from 'saturation'
    and exists(select from public.features f where f.id=s.feature_id and f.kind='auto')
    and not exists(select from public.incidents i where i.feature_id=s.feature_id and i.kind=s.kind and i.status='open') fresh
  from signals s
 )
 select o.app_id,o.feature_id,o.kind,
  case when o.fresh then not coalesce(private.hold_opening(o.app_id,o.feature_id,o.kind,o.metric),false) else o.breached end,
  o.severity,o.metric,
  case when o.fresh then coalesce((select s.version from public.stats_5m s
    join public.app_versions v on v.app_id=s.app_id and v.version=s.version
    where s.app_id=o.app_id and s.feature_id=o.feature_id and s.bucket between o.latest-interval '5 minutes' and o.latest
     -- 실제로 실패하거나 느린 버전만 고른다. 정상인 새 버전을 적으면 옛 버전이 사라져도 닫히지 않는다.
     and case o.kind when 'failure' then s.failures>0 else s.duration_sum_ms>coalesce((o.metric->>'baseline_p95')::numeric,0)*s.total end
    order by v.first_seen_at desc,s.version limit 1),o.version) else o.version end,
  o.latest
 from opening o
$$;
revoke all on function private.signals_for(uuid),private.signals_before_accuracy(uuid) from public,anon,authenticated,service_role;
create or replace view private.evaluation_signals as
 select s.* from public.apps a cross join lateral private.signals_for(a.id) s;

-- 20261205000200_same_version_recovery.sql과 같고 below_since 조건만 다르다.
create or replace function private.same_version_recovery(issue public.incidents) returns jsonb
language sql stable set search_path='' as $$
 with proof as (
  -- The version rule's check, pointed at the opening version itself.
  select coalesce(max(p.consecutive_successes),0) healthy
  from private.verification_progress(jsonb_populate_record(issue,
   jsonb_build_object('opened_version','','resolved_version',issue.opened_version))) p
 ), latest as (
  select coalesce(array_position(array_agg(r.success order by r.stamp desc,r.position desc),false)-1,count(*))::int successes
  from (
   select a.result_received_at stamp,0::bigint position,a.status='success' success from public.attempts a
   where a.app_id=issue.app_id and a.feature_id=issue.feature_id and a.version=issue.opened_version
    and a.status in ('success','failure') and a.result_received_at>greatest(issue.opened_at,issue.volume_recovered_at)
   union all
   select r.received_at,r.position,r.success from private.latest_results r
   where r.app_id=issue.app_id and r.feature_id=issue.feature_id and r.version=issue.opened_version
    and r.received_at>greatest(issue.opened_at,issue.volume_recovered_at)
   order by 1 desc,2 desc limit 20
  ) r
 ), recent as (
  select coalesce(sum(s.failures),0)::bigint failures,coalesce(sum(s.total),0)::bigint total from public.stats_5m s
  where s.app_id=issue.app_id and s.feature_id=issue.feature_id
   and s.bucket>=date_bin('5 minutes',now()-interval '30 minutes',timestamptz 'epoch') and s.bucket<=now()
 ), restart as (
  -- A process that started after the opening restarted since then (its start time
  -- changed). Samples without a start time say nothing either way.
  select exists(select from public.server_minutes m where m.app_id=issue.app_id
   and m.bucket>=date_trunc('minute',issue.opened_at) and m.resources ? 'process_started_at'
   and (m.resources->>'process_started_at')::numeric>extract(epoch from issue.opened_at)) restarted
 ), load as (
  select (issue.metric_at_open->>'requests_per_minute')::numeric opening_rpm,
   private.feature_rpm(issue.app_id,issue.feature_id) current_rpm
 )
 select jsonb_build_object('resolution','recovered','recovered_since',issue.below_since,
  'consecutive_successes',case when issue.kind='failure' then l.successes else p.healthy end,
  'recovered_rpm',d.current_rpm)
 from proof p,latest l,recent r,restart x,load d
 where issue.status='open' and not x.restarted and issue.kind in ('failure','slow') and issue.opened_version is not null
  and issue.metric_at_open->>'source' is distinct from 'external'
  and not coalesce(issue.metric_at_open ? 'stall',false)
  and issue.metric_at_open->>'slow_rule' is distinct from 'saturation'
  and coalesce(issue.metric_at_open->>'failure_rule','') not in ('new_error','client_error_surge')
  -- V2-T15: 회복으로 닫힌 지 세 시간 안에 다시 열린 문제는 한 시간 동안 정상이어야 닫는다.
  and issue.below_since<=now()-case when exists(select from public.incidents p where p.feature_id=issue.feature_id
    and p.kind=issue.kind and p.id<>issue.id and p.status='resolved' and p.metric_worst->>'resolution'='recovered'
    and p.closed_at between issue.opened_at-interval '3 hours' and issue.opened_at)
   then interval '60 minutes' else interval '10 minutes' end
  and (issue.volume_quiet_since is null or issue.volume_recovered_at is not null)
  and not exists(select from public.app_versions v where v.app_id=issue.app_id and v.version<>issue.opened_version
   and v.last_seen_at>issue.opened_at)
  and (coalesce(d.opening_rpm,0)<2 or d.current_rpm>=d.opening_rpm*0.5)
  and p.healthy>=5
  and (issue.kind='slow' or l.successes>=20 and r.failures=0 and r.total>=30)
$$;

-- 20261221000100_T153_e2e_findings.sql과 같고 가운데 두 조건만 더한다.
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
   then 0
   -- V2-T15: 20%보다 낮은 비율로 연 문제는 성공 5건으로 고쳐졌다고 볼 수 없다. 연 비율 그대로면 실패가 12건은 났을 만큼
   -- 요청이 오고 실제 비율이 연 비율의 4분의 1이나 평소 비율 언저리까지 내려와야 한다. 비운 opened_version은 같은 버전 회복이 부른 경우다.
   when issue.metric_at_open->>'failure_rule'='sustained_low' and issue.opened_version<>'' and not exists(
     select from (select sum(s.total-s.client_errors) results,sum(s.failures) failures from public.stats_5m s
      where s.app_id=issue.app_id and s.feature_id=issue.feature_id and s.version=p.version
       and s.bucket>=date_bin('5 minutes',issue.opened_at,timestamptz 'epoch')) t
     where t.results*(issue.metric_at_open->>'severity')::numeric>=12 and t.failures*4<=t.results*(issue.metric_at_open->>'severity')::numeric
      -- 평소에도 조금 실패하던 기능은 우연히 흔들리므로 요청을 더 모아 평소의 1.5배까지 본다.
      or t.results*(issue.metric_at_open->>'severity')::numeric>=20
       and t.failures<=t.results*1.5*(issue.metric_at_open->>'usual_failure_rate')::numeric) then 0
   -- 문제 버전보다 먼저 나온 버전은 되돌렸을 때만 회복의 근거다. 더 나중에 나온 버전은 전처럼 성공 다섯 건으로 보되,
   -- 문제 버전이 아직 기준을 넘길 만큼 나쁘면 닫자마자 다시 열리므로 기다린다. 그 버전이 성공하는 동안 문제 버전의 나쁜 결과가 아직
   -- 들어오거나, 두 버전의 기록이 겹쳤고 5분 안에 들어왔으면 함께 도는 중이다.
   when p.consecutive_successes>=5 and (exists(
     select from public.app_versions o join public.app_versions c on c.app_id=o.app_id and c.version=p.version
     where o.app_id=issue.app_id and o.version=issue.opened_version and c.first_seen_at<o.first_seen_at)
     or overlap.found and exists(select from public.stats_5m s where s.app_id=issue.app_id and s.feature_id=issue.feature_id
      and s.bucket>=date_bin('5 minutes',now()-interval '5 minutes',timestamptz 'epoch') and s.bucket<=now()
      having case issue.kind when 'failure' then sum(s.failures) filter(where s.version=issue.opened_version)>=3
        and sum(s.failures) filter(where s.version=issue.opened_version)*5>=sum(s.total-s.client_errors)
       else sum(s.total) filter(where s.version=issue.opened_version)*2>=sum(s.total) end))
    -- 최근 결과 20건은 바쁜 기능에서 몇 초뿐이다. 실패만 따로 모은 오류 표본도 함께 본다.
    and (overlap.found and issue.kind='failure' and exists(select from public.error_samples e where e.app_id=issue.app_id
      and e.feature_id=issue.feature_id and e.version=issue.opened_version and coalesce(e.http_status,500)>=500 and e.at>=now()-interval '5 minutes')
     or exists(select from private.latest_results r where r.app_id=issue.app_id and r.feature_id=issue.feature_id
     and r.version=issue.opened_version
     and (not r.success or issue.kind='slow' and r.ms>coalesce((issue.metric_at_open->>'baseline_p95')::numeric,(issue.metric_at_open->>'threshold')::numeric))
     and r.received_at>=least(case when overlap.found then now()-interval '5 minutes' end,(select min(g.received_at) from (select h.received_at from private.latest_results h
      where h.app_id=issue.app_id and h.feature_id=issue.feature_id and h.version=p.version
      order by h.received_at desc,h.position desc limit 5) g)))) then 0
   else p.consecutive_successes end,
  p.latest_duration_ms,p.latest_success
 from private.verification_before_client_errors(issue) p
 cross join lateral (
  select exists(select from private.latest_results r where r.app_id=issue.app_id and r.feature_id=issue.feature_id
    and r.version=issue.opened_version and r.received_at>(select min(g.received_at) from private.latest_results g
     where g.app_id=issue.app_id and g.feature_id=issue.feature_id and g.version=p.version and g.received_at>issue.opened_at))
   -- 최근 결과는 버전마다 20건뿐이라 옛 버전의 요청이 많으면 5분 칸으로 본다.
   or exists(select from public.stats_5m s where s.app_id=issue.app_id and s.feature_id=issue.feature_id
    and s.version=issue.opened_version and s.bucket>(select min(g.bucket) from public.stats_5m g
     where g.app_id=issue.app_id and g.feature_id=issue.feature_id and g.version=p.version and g.bucket>issue.opened_at)) found
 ) overlap
$$;

-- 20261205000300_steady_heartbeat_silence.sql의 같은 시각 조건에 브라우저 앱의 조건을 더한다.
-- 브라우저 앱은 방문자가 있어야 기록이 온다. 지난 기록이 사흘, 10분 이상이면 마지막 기록부터 지금까지와 같은 시각에
-- 기록이 온 분이 다섯 개 이상이던 날이 열에 일곱을 넘어야 멈춤으로 본다. 기록이 모자라면 전처럼 본다.
-- 오늘은 기록이 오다가 끊긴 날이므로, 그 시각 앞 12시간의 기록이 오늘의 10분의 1도 안 되는 날은 세지 않는다.
-- 주말이나 쉬는 날이 빠진다.
create or replace function private.usual_server_hour(target_app uuid) returns boolean
language sql stable set search_path='' as $$
 select exists(select from generate_series(1,7) d join public.server_minutes m
  on m.app_id=target_app and m.bucket>=greatest(now()-interval '7 days',date_trunc('hour',now())-d*interval '1 day')
  and m.bucket<date_trunc('hour',now())-d*interval '1 day'+interval '1 hour')
 and ((
   with last as (select
     (select m.last_received from public.server_minutes m where m.app_id=target_app order by m.bucket desc limit 1) at,
     (select m.bucket from public.server_minutes m where m.app_id=target_app and m.bucket>=now()-interval '7 days' order by m.bucket limit 1) first_at,
     (select count(*) from (select from public.server_minutes m where m.app_id=target_app and m.bucket>=now()-interval '7 days' limit 10) x) n
   ), today as (
    select count(*) n from public.server_minutes m,last l where m.app_id=target_app and m.bucket>l.at-interval '12 hours'
   ), days as (
    select d,(select count(*) from public.server_minutes m where m.app_id=target_app
     and m.bucket>l.at-d*interval '1 day'-interval '12 hours' and m.bucket<=now()-d*interval '1 day')>=greatest(1,t.n*0.1) active,(select count(*) from public.server_minutes m where m.app_id=target_app
     and m.bucket>l.at-d*interval '1 day' and m.bucket<=now()-d*interval '1 day') n
    from last l cross join today t cross join generate_series(1,7) d where now()-d*interval '1 day'>=l.first_at
   )
   select l.n<10 or l.first_at>now()-interval '3 days' or l.at<=now()-interval '1 day'
    or (select count(*)<2 or count(*) filter(where n>=5)*10>=count(*)*7 from days where active)
   from last l)
  -- 자원 기록을 보내는 서버 앱은 전처럼 본다. 오래 걸리는 확인이라 위에서 아니라고 나온 앱만 본다.
  or exists(select from public.server_minutes m where m.app_id=target_app and m.bucket>=now()-interval '7 days' and m.resources is not null))
$$;
revoke all on function private.usual_server_hour(uuid) from public,anon,authenticated,service_role;
