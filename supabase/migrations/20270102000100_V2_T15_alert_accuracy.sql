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
--   9) 한 칸에 두 버전이 섞이면 더 나중에 나온 버전을 문제의 버전으로 적는다. 이름순으로 고르면 되돌린 뒤 닫히지 않았다.

create function private.persistent_failures(target_app uuid)
returns table(feature_id uuid,severity numeric,metric jsonb,version text,latest timestamptz)
language sql stable set search_path='' as $$
 with buckets as materialized (
  select s.feature_id,s.bucket,sum(s.total-s.client_errors)::bigint results,sum(s.failures)::bigint failures
  from public.stats_5m s join public.features f on f.id=s.feature_id and f.kind='auto'
  where s.app_id=target_app and s.bucket between date_bin('5 minutes',now()-interval '30 minutes',timestamptz 'epoch') and now()
   and not exists(select from public.incidents i where i.feature_id=s.feature_id and i.kind='failure'
    and i.status in ('resolved','quiet') and i.closed_at>=now()-interval '1 hour' and i.closed_at>=s.bucket)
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
  where (i.id is null or i.metric_at_open->>'failure_rule' in ('fast_ratio','sustained_low'))
   and case w.minutes when 10 then w.results>=10 and w.failures>=5 and w.failures*5>=w.results
     and (i.id is not null or w.failing_buckets>=2 or w.first_failing<=now()-interval '3 minutes')
    else w.failures>=10 and w.failures*20>=w.results and (i.id is not null or w.failing_buckets>=5) end
 ), judged as (
  select c.*,c.failures::numeric/c.results rate,u.results usual_results,u.failures::numeric/nullif(u.results,0) usual_rate
  from candidates c cross join lateral (
   -- 문제가 이어지는 동안의 실패가 평소 값에 섞이지 않게 연 시각보다 앞만 본다.
   select coalesce(sum(s.total-s.client_errors),0)::bigint results,coalesce(sum(s.failures),0)::bigint failures
   from public.stats_5m s where s.app_id=target_app and s.feature_id=c.feature_id and s.bucket>=now()-interval '7 days'
    and s.bucket<date_bin('5 minutes',coalesce(c.opened_at,now())-interval '30 minutes',timestamptz 'epoch')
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
   or metric->>'failure_rule' is distinct from 'sustained_low' and (select count(*)=5 and bool_and(success) from last_five)
   or exists(
    select from (select max(i.closed_at) closed_at from public.incidents i where i.feature_id=target_feature and i.kind='failure'
      and i.status in ('resolved','quiet') and i.closed_at>=now()-interval '1 hour') c
    cross join lateral (select count(*) n,min(e.at) first_at from public.error_samples e
     where e.app_id=target_app and e.feature_id=target_feature and e.at>c.closed_at) e
    -- 표본은 버전마다 20건만 남는다. 가득 찼으면 첫 실패 시각을 알 수 없으니 미루지 않는다.
    where e.n between 1 and 19 and e.first_at>now()-interval '3 minutes')
  when 'slow' then metric->>'slow_rule'='relative' and (
   (select count(*)=5 and bool_and(l.success and l.ms<=(metric->>'baseline_p95')::numeric) from last_five l)
   or now()<date_bin('5 minutes',now(),timestamptz 'epoch')+interval '5 minutes'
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
    where s.app_id=o.app_id and s.feature_id=o.feature_id and s.bucket=o.latest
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

-- 20261205000300_steady_heartbeat_silence.sql의 같은 시각 조건에 브라우저 앱의 조건을 더한다.
-- 브라우저 앱은 방문자가 있어야 기록이 온다. 지난 기록이 사흘, 10분 이상이면 마지막 기록부터 지금까지와 같은 시각에
-- 기록이 온 분이 다섯 개 이상이던 날이 열에 일곱을 넘어야 멈춤으로 본다. 기록이 모자라면 전처럼 본다.
create or replace function private.usual_server_hour(target_app uuid) returns boolean
language sql stable set search_path='' as $$
 select exists(select from generate_series(1,7) d join public.server_minutes m
  on m.app_id=target_app and m.bucket>=greatest(now()-interval '7 days',date_trunc('hour',now())-d*interval '1 day')
  and m.bucket<date_trunc('hour',now())-d*interval '1 day'+interval '1 hour')
 and case when exists(select from public.server_minutes m where m.app_id=target_app and m.bucket>=now()-interval '7 days'
   and m.resources is not null) then true
  else (
   with last as (select max(m.last_received) at,min(m.bucket) first_at,count(*) n from public.server_minutes m
    where m.app_id=target_app and m.bucket>=now()-interval '7 days'
   ), days as (
    select d,(select count(*) from public.server_minutes m where m.app_id=target_app
     and m.bucket>l.at-d*interval '1 day' and m.bucket<=now()-d*interval '1 day') n
    from last l cross join generate_series(1,7) d where now()-d*interval '1 day'>=l.first_at
   )
   select l.n<10 or l.first_at>now()-interval '3 days' or l.at<=now()-interval '1 day'
    or (select count(*) filter(where n>=5)*10>=count(*)*7 from days)
   from last l) end
$$;
revoke all on function private.usual_server_hour(uuid) from public,anon,authenticated,service_role;
