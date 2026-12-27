-- T199 AI 비서 B단계 대화창 서버(docs/adr/2026-12-27-ai-chat-stage-b.md B1).
--
-- 1) MCP 도구 SQL을 private.read_tool(앱 id, 도구, 인자) 하나로 옮기고 mcp_read와 chat_read가 같이 부른다(2.1).
--    mcp_read의 키 확인·분당 한도·ai_access 기록은 그대로이고 도구 본문만 read_tool 호출로 바뀐다.
--    대화 전용 조회 get_feature_trend·get_feature_by_version·list_versions를 더한다(2.2·2.6). MCP 도구 목록은 그대로라
--    mcp_read는 새 이름을 'invalid'로 바꾼다.
-- 2) 대화 테이블 3개, 사용량 종류 4개와 수량 칸 n, 한도 칸, 시작·조회·호출·끝·실패 RPC, 웹 읽기 RPC 3개(1.2·4.3·8.2).
-- 3) 잠금 순서(T197-4 낮음 1에서 정함): 모든 RPC는 계정 잠금(7113) → 전체 잠금(7114) → 답 행 순서로만 잡는다.
--    지우기 전 트리거는 행 잠금을 이미 쥔 채로 돌기 때문에 advisory 잠금을 잡지 않는다. 트리거가 쓰는 돌려주기 행은
--    셈을 줄이기만 하고 (job_id, kind) 유일 색인으로 한 번만 들어가므로 잠금 없이도 한도를 넘게 만들 수 없다.
--    그래서 행 → 전체 순서가 어디에도 없어 교착이 나지 않는다.
-- 모든 함수는 security definer·search_path=''이고 쓰기를 하는 RPC는 volatile(기본값)이다(8.2).

---------------------------------------------------------------------------
-- 설정·사용량
---------------------------------------------------------------------------
alter table private.ai_settings
 add column chat_enabled boolean not null default false,
 add column chat_owner_daily_cap integer not null default 5 check (chat_owner_daily_cap>=0),
 add column chat_owner_monthly_cap integer not null default 60 check (chat_owner_monthly_cap>=0),
 add column chat_thread_cap integer not null default 20 check (chat_thread_cap>=0),
 -- 매니저 결정(2026-12-27): 대화 모델 gemini-3.5-flash-lite는 무료 하루 한도가 커서 ADR 기본 12 대신 200.
 add column chat_daily_call_cap integer not null default 200 check (chat_daily_call_cap>=0);
alter table private.ai_grants add column extra_chat_daily integer not null default 0 check (extra_chat_daily>=0);

alter table private.ai_usage add column n smallint not null default 1 check (n between 1 and 2);
alter table private.ai_usage drop constraint ai_usage_kind_check, add constraint ai_usage_kind_check check (kind in
  ('trial_hold','trial_refund','enqueue','call','chat_question','chat_refund','chat_call','chat_call_refund'));
alter table private.ai_usage add constraint ai_usage_chat_job check
  (kind not in ('chat_question','chat_refund','chat_call','chat_call_refund') or job_id is not null);
create unique index ai_usage_one_chat on private.ai_usage(job_id, kind)
  where kind in ('chat_question','chat_refund','chat_call','chat_call_refund');

---------------------------------------------------------------------------
-- 대화 테이블(1.2)
---------------------------------------------------------------------------
create table private.chat_threads (
 id uuid primary key default gen_random_uuid(),
 app_id uuid not null references public.apps on delete cascade,
 owner_id uuid not null references auth.users on delete cascade,
 incident_id uuid references public.incidents on delete cascade,
 created_at timestamptz not null default now(),
 last_at timestamptz not null default now(),
 unique nulls not distinct (app_id, incident_id)
);
create index on private.chat_threads(owner_id);
create index on private.chat_threads(incident_id);

create table private.chat_messages (
 id uuid primary key default gen_random_uuid(),
 thread_id uuid not null references private.chat_threads on delete cascade,
 role text not null check (role in ('user','assistant')),
 status text not null check (status in ('answering','done','failed')),
 reason text check (reason ~ '^[a-z_]{1,40}$'),
 question text check (char_length(question) between 1 and 500),
 client_id uuid,
 question_id uuid unique references private.chat_messages(id) on delete cascade,
 answer jsonb check (answer is null or (jsonb_typeof(answer)='object' and octet_length(answer::text)<=65536)),
 unknown boolean not null default false,
 off_topic boolean not null default false,
 injection_suspected boolean not null default false,
 report_job_id uuid references private.ai_reports(job_id) on delete cascade,
 calls_reserved integer not null default 0 check (calls_reserved between 0 and 2),
 ai_calls integer not null default 0 check (ai_calls>=0 and ai_calls<=calls_reserved),
 input_tokens integer check (input_tokens>=0),
 output_tokens integer check (output_tokens>=0),
 prompt_version text check (prompt_version ~ '^[a-z0-9.-]{1,40}$'),
 locked_until timestamptz,
 created_at timestamptz not null default now(),
 expires_at timestamptz not null default now()+private.ai_payload_retention(),
 check (role<>'user' or (client_id is not null and question is not null and question_id is null and status='done')),
 check (role<>'assistant' or (question_id is not null and client_id is null and question is null))
);
create unique index chat_messages_client on private.chat_messages(client_id) where role='user';
create index on private.chat_messages(thread_id, created_at);
create index on private.chat_messages(expires_at);
create index on private.chat_messages(report_job_id) where report_job_id is not null;
create index chat_messages_answering on private.chat_messages(locked_until) where status='answering';

create table private.chat_payloads (
 message_id uuid primary key references private.chat_messages on delete cascade,
 body text not null check (octet_length(body)<=98304),
 sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
 redactions integer not null default 0 check (redactions>=0),
 created_at timestamptz not null default now()
);

alter table private.chat_threads enable row level security;
alter table private.chat_messages enable row level security;
alter table private.chat_payloads enable row level security;
revoke all on private.chat_threads, private.chat_messages, private.chat_payloads from public,anon,authenticated,service_role;

---------------------------------------------------------------------------
-- 몫 돌려주기(4.3)
---------------------------------------------------------------------------
-- 돌려주기 본문은 여기 한 곳뿐이다. 행을 이미 손에 쥔 쪽(chat_settle, 지우기 전 트리거)이 부른다.
-- 계정 탈퇴 cascade 중이면 돌려줄 계정이 없으므로 쓰지 않는다(그 계정의 ai_usage도 함께 지워진다).
create function private.chat_settle_row(m private.chat_messages, p_return_question boolean) returns void
language plpgsql set search_path='' as $$
begin
 if m.calls_reserved > m.ai_calls then
  insert into private.ai_usage(owner_id, kind, n, job_id, at)
  select u.owner_id, 'chat_call_refund', m.calls_reserved - m.ai_calls, m.id, u.at
  from private.ai_usage u where u.job_id = m.id and u.kind = 'chat_call'
   and exists (select 1 from auth.users a where a.id = u.owner_id)
  on conflict do nothing;
 end if;
 if p_return_question then
  insert into private.ai_usage(owner_id, kind, n, job_id, at)
  select u.owner_id, 'chat_refund', 1, m.id, u.at
  from private.ai_usage u where u.job_id = m.id and u.kind = 'chat_question'
   and exists (select 1 from auth.users a where a.id = u.owner_id)
  on conflict do nothing;
 end if;
end $$;

-- finish_chat_answer(false), fail_chat_answer(true), chat_sweep(true)이 advisory 잠금을 잡은 뒤 부른다.
create function private.chat_settle(p_message uuid, p_return_question boolean) returns void
language plpgsql set search_path='' as $$
declare m private.chat_messages;
begin
 select * into m from private.chat_messages where id = p_message for update;
 if found then perform private.chat_settle_row(m, p_return_question); end if;
end $$;

-- 답 쓰는 중에 답 행이 지워지면(새로 시작하기, 문제·앱·보고서 cascade, 14일 정리) 지우기 전에 몫을 돌려준다.
-- 행 잠금을 쥔 채로 돌므로 advisory 잠금은 잡지 않는다(머리 주석 3).
create function private.chat_settle_before_delete() returns trigger
language plpgsql set search_path='' as $$
begin
 if old.role = 'assistant' and old.status = 'answering' then
  perform private.chat_settle_row(old, true);
 end if;
 return old;
end $$;
create trigger chat_messages_settle before delete on private.chat_messages
 for each row execute function private.chat_settle_before_delete();

create function private.chat_lock_owner(owner uuid) returns void language sql set search_path='' as $$
 select pg_advisory_xact_lock(7113, hashtext(owner::text))
$$;
create function private.chat_lock_global() returns void language sql set search_path='' as $$
 select pg_advisory_xact_lock(7114, 0)
$$;

-- 잠금이 지난 answering 답 행을 모든 계정에서 interrupted로 끝내고 몫을 돌려준다. 전체 잠금만 잡는다.
create function private.chat_sweep() returns void language plpgsql set search_path='' as $$
declare r uuid;
begin
 perform private.chat_lock_global();
 for r in select id from private.chat_messages
          where role = 'assistant' and status = 'answering' and locked_until < now()
          for update skip locked loop
  update private.chat_messages set status = 'failed', reason = 'interrupted', locked_until = null where id = r;
  perform private.chat_settle(r, true);
 end loop;
end $$;

-- 남은 수(4.3). 오늘·이번 달 질문은 계정마다, 하루 호출은 전체.
create function private.chat_counts(owner uuid) returns table(today bigint, month bigint, calls bigint)
language sql stable set search_path='' as $$
 select
  coalesce(sum(n) filter (where owner_id=owner and kind='chat_question' and at>=date_trunc('day',now(),'UTC')),0)
   -coalesce(sum(n) filter (where owner_id=owner and kind='chat_refund' and at>=date_trunc('day',now(),'UTC')),0),
  coalesce(sum(n) filter (where owner_id=owner and kind='chat_question' and at>=date_trunc('month',now(),'UTC')),0)
   -coalesce(sum(n) filter (where owner_id=owner and kind='chat_refund' and at>=date_trunc('month',now(),'UTC')),0),
  coalesce(sum(n) filter (where kind='chat_call' and at>=date_trunc('day',now(),'UTC')),0)
   -coalesce(sum(n) filter (where kind='chat_call_refund' and at>=date_trunc('day',now(),'UTC')),0)
 from private.ai_usage where kind in ('chat_question','chat_refund','chat_call','chat_call_refund')
  and at>=least(date_trunc('month',now(),'UTC'),date_trunc('day',now(),'UTC'))
$$;

---------------------------------------------------------------------------
-- 조회(2.1·2.2·2.6)
---------------------------------------------------------------------------
create function private.feature_rows(p_app uuid, p_feature uuid, p_from timestamptz)
returns table(version text, bucket timestamptz, total bigint, failures bigint,
 success_hist integer[], duration_counts jsonb, complete_min integer, complete_max integer, mean_ms numeric)
language sql stable set search_path='' as $$
 select s.version, s.bucket, s.total, s.failures, s.success_hist,
  s.duration_counts, s.complete_min, s.complete_max, s.mean_ms
  from private.speed_buckets s
  where s.app_id = p_app and s.feature_id = p_feature and s.bucket >= p_from and s.bucket <= now()
 union all
 select h.version, h.bucket, h.total, h.failures,
  case when h.failures + h.client_errors = 0 then h.hist else h.success_hist end,
  null, null, null,
  case when h.failures + h.client_errors = 0 then h.duration_sum_ms::numeric / nullif(h.total, 0) end
  from public.stats_1h h
  where h.app_id = p_app and h.feature_id = p_feature and h.bucket >= p_from
 union all
 select d.version, d.bucket, d.total, d.failures,
  case when d.failures + d.client_errors = 0 then d.hist end,
  null, null, null,
  case when d.failures + d.client_errors = 0 then d.duration_sum_ms::numeric / nullif(d.total, 0) end
  from public.stats_1d d
  where d.app_id = p_app and d.feature_id = p_feature and d.bucket >= p_from
$$;

-- 칸 열쇠: 24h는 정시 1시간, 7d·30d는 한국 날짜.
create function private.chat_slot(p_range text, t timestamptz) returns timestamptz
language sql immutable set search_path='' as $$
 select case when p_range='24h' then date_bin('1 hour', t, timestamptz 'epoch') else date_trunc('day', t, 'Asia/Seoul') end
$$;

create function private.chat_range_from(p_range text) returns timestamptz
language sql stable set search_path='' as $$
 select case p_range
  when '24h' then date_bin('1 hour', now(), timestamptz 'epoch') - interval '23 hours'
  when '7d' then (date_trunc('day', now() at time zone 'Asia/Seoul') - interval '6 days') at time zone 'Asia/Seoul'
  when '30d' then (date_trunc('day', now() at time zone 'Asia/Seoul') - interval '29 days') at time zone 'Asia/Seoul'
 end
$$;

-- get_feature_trend: ai_metrics와 같은 계산(요약 행과 attempts를 함께 세고 duration_points·duration_quantiles)을
-- 세 요약 테이블에 넓힌다. 기능이 생기기 전 칸은 넣지 않고, 요청이 없던 칸은 total 0·p50 null.
create function private.feature_trend(p_app uuid, f public.features, p_range text) returns jsonb
language sql stable set search_path='' as $$
 with bounds as (
  select private.chat_range_from(p_range) p_from,
   case when p_range='24h' then interval '1 hour' else interval '1 day' end step
 ), slots as (
  select private.chat_slot(p_range, g.at) t from bounds b,
   generate_series(greatest(b.p_from, private.chat_slot(p_range, f.created_at)), now(), b.step) g(at)
 ), rows as (
  select private.chat_slot(p_range, r.bucket) slot, r.total n, r.failures failed,
   r.success_hist, r.duration_counts, r.complete_min, r.complete_max, r.mean_ms, null::integer duration_ms
  from bounds b, private.feature_rows(p_app, f.id, b.p_from) r
  union all
  select private.chat_slot(p_range, a.ended_at), 1, (a.status='failure')::int,
   null, null, null, null, null, case when a.status='success' then a.duration_ms end
  from bounds b, public.attempts a
  where a.app_id=p_app and a.feature_id=f.id and a.ended_at>=b.p_from and a.ended_at<=now() and a.status in ('success','failure')
 ), totals as (
  select slot, sum(n)::bigint n, sum(failed)::bigint failed from rows group by slot
 ), points as (
  select u.slot, u.ms, sum(u.n)::bigint n from (
   select r.slot, p.ms, p.n from rows r cross join lateral
    private.duration_points(r.success_hist, r.duration_counts, r.complete_min, r.complete_max, r.mean_ms) p
   where r.success_hist is not null
   union all select r.slot, r.duration_ms, 1 from rows r where r.duration_ms is not null
  ) u group by u.slot, u.ms
 ), distribution as (
  select slot, private.duration_quantiles(array_agg(ms), array_agg(n), array[0.5,0.95]) q from points group by slot
 ), cells as (
  select s.t, coalesce(t.n,0) total, coalesce(t.failed,0) failures, d.q,
   exists(select from public.stats_1d x where x.app_id=p_app and x.feature_id=f.id
    and private.chat_slot(p_range, x.bucket)=s.t and x.failures+x.client_errors>0) durations_partial
  from slots s left join totals t on t.slot=s.t left join distribution d on d.slot=s.t
 )
 select jsonb_build_object('feature_id', f.id, 'feature', private.ai_text(f.name), 'range', p_range,
  'baseline_p50_ms', (select b.p50_ms from public.baselines b where b.feature_id=f.id),
  'baseline_p95_ms', (select b.p95_ms from public.baselines b where b.feature_id=f.id),
  'buckets', coalesce((select jsonb_agg(
    jsonb_build_object('bucket', c.t, 'total', c.total, 'failures', c.failures,
     'failure_rate', case when c.total>0 then round(100.0*c.failures/c.total, 1) end,
     'p50_ms', round(c.q[1]), 'p95_ms', round(c.q[2]))
    || case when p_range<>'24h' then jsonb_build_object('day', to_char(c.t at time zone 'Asia/Seoul', 'YYYY-MM-DD')) else '{}' end
    || case when c.t < now() - interval '30 days' then '{"partial":true}'::jsonb else '{}' end
    || case when c.durations_partial then '{"durations_partial":true}'::jsonb else '{}' end
    order by c.t) from cells c), '[]'))
  || case when exists(select from cells where durations_partial) then '{"durations_partial":true}'::jsonb else '{}' end
$$;

-- get_feature_by_version: 같은 p_from과 같은 행을 버전으로 묶는다. 처음 본 시각이 최근인 버전부터 10개.
create function private.feature_by_version(p_app uuid, f public.features, p_range text) returns jsonb
language sql stable set search_path='' as $$
 with bounds as (select private.chat_range_from(p_range) p_from), rows as (
  select r.version, r.total n, r.failures failed,
   r.success_hist, r.duration_counts, r.complete_min, r.complete_max, r.mean_ms, null::integer duration_ms
  from bounds b, private.feature_rows(p_app, f.id, b.p_from) r
  union all
  select a.version, 1, (a.status='failure')::int, null, null, null, null, null,
   case when a.status='success' then a.duration_ms end
  from bounds b, public.attempts a
  where a.app_id=p_app and a.feature_id=f.id and a.ended_at>=b.p_from and a.ended_at<=now() and a.status in ('success','failure')
 ), totals as (
  select version, sum(n)::bigint n, sum(failed)::bigint failed from rows group by version
 ), points as (
  select u.version, u.ms, sum(u.n)::bigint n from (
   select r.version, p.ms, p.n from rows r cross join lateral
    private.duration_points(r.success_hist, r.duration_counts, r.complete_min, r.complete_max, r.mean_ms) p
   where r.success_hist is not null
   union all select r.version, r.duration_ms, 1 from rows r where r.duration_ms is not null
  ) u group by u.version, u.ms
 ), distribution as (
  select version, private.duration_quantiles(array_agg(ms), array_agg(n), array[0.5,0.95]) q from points group by version
 ), versions as (
  select t.version, t.n, t.failed, d.q, v.first_seen_at
  from totals t left join distribution d on d.version=t.version
  left join public.app_versions v on v.app_id=p_app and v.version=t.version
  order by v.first_seen_at desc nulls last, t.version limit 10
 )
 select jsonb_build_object('feature_id', f.id, 'feature', private.ai_text(f.name), 'range', p_range,
  'baseline_p50_ms', (select b.p50_ms from public.baselines b where b.feature_id=f.id),
  'baseline_p95_ms', (select b.p95_ms from public.baselines b where b.feature_id=f.id),
  'versions', coalesce((select jsonb_agg(jsonb_build_object('version', v.version, 'first_seen', v.first_seen_at,
    'total', v.n, 'failures', v.failed,
    'failure_rate', case when v.n>0 then round(100.0*v.failed/v.n, 1) end,
    'p50_ms', round(v.q[1]), 'p95_ms', round(v.q[2])) order by v.first_seen_at desc nulls last, v.version) from versions v), '[]'))
$$;

-- MCP 도구 7개의 본문(20261222000100_T156_mcp_consistency.sql의 mcp_read에서 k.app_id만 p_app으로)과 새 조회 3개.
-- 돌려주는 모양은 mcp_read와 같은 {status, data}다. 앱 범위는 부르는 쪽이 정한다.
create function private.read_tool(p_app uuid, p_tool text, p_args jsonb) returns jsonb
language plpgsql stable set search_path='' as $$
declare span interval; item uuid; issue public.incidents; data jsonb; context jsonb; feat public.features;
begin
 p_args:=coalesce(p_args,'{}');
 if p_tool in ('get_feature_metrics','get_server_metrics') then
  span:=case p_args->>'range' when '5m' then interval '5 min' when '1h' then interval '1 hour' end;
  if span is null then return '{"status":400}'; end if;
 end if;
 if p_tool in ('get_feature_trend','get_feature_by_version') then
  if p_args->>'range' is null or p_args->>'range' not in ('24h','7d','30d')
   or (p_tool='get_feature_by_version' and p_args->>'range'='24h') then return '{"status":400}'; end if;
 end if;
 if p_tool in ('get_incident','check_resolution','get_feature_metrics','get_feature_trend','get_feature_by_version') then
  begin
   item:=(p_args->>(case when p_tool in ('get_feature_metrics','get_feature_trend','get_feature_by_version') then 'feature' else 'id' end))::uuid;
  exception when invalid_text_representation then return '{"status":400}'; end;
 end if;
 case p_tool
 when 'list_apps' then
  select jsonb_build_object('apps',jsonb_build_array(jsonb_build_object('id',id,'name',private.ai_text(name))))
   into data from public.apps where id=p_app;
 when 'get_status' then
  with rows as (
   select f.id,private.ai_text(f.name) name,m.fast,m.measured,m.total,
    (select count(*) from public.incidents i where i.app_id=p_app and i.feature_id=f.id and i.status='open') issues
   from private.ai_metrics(p_app,null,interval '1 hour') m join public.features f on f.id=m.feature_id where not f.hidden
  ) select jsonb_build_object('open_incidents',(select count(*) from public.incidents where app_id=p_app and status='open'),
   'satisfaction_percent',round(100.0*sum(fast)/nullif(sum(measured) filter(where fast is not null),0)),
   'features',coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'open_incidents',issues,'status',
     case when issues>0 then 'incident' when total>0 then 'observed' else 'no_data' end) order by id),'[]')) into data from rows;
 when 'list_incidents' then
  select jsonb_build_object('incidents',coalesce(jsonb_agg(to_jsonb(r) order by opened_at desc,id),'[]')) into data from (
   select i.id,i.feature_id,i.kind,i.status,i.opened_at,i.closed_at,coalesce(private.ai_text(f.name),'앱 전체') feature
   from public.incidents i left join public.features f on f.app_id=i.app_id and f.id=i.feature_id
   where i.app_id=p_app and i.status in ('open','resolved')
   order by i.opened_at desc,i.id limit 40) r;
 when 'get_incident','check_resolution' then
  select * into issue from public.incidents where app_id=p_app and id=item;
  if not found then return '{"status":404}'; end if;
  if p_tool='get_incident' then
   context:=private.mcp_prompt_context(issue);
   data:=private.ai_incident(issue) || jsonb_build_object('prompt_context',context) || private.mcp_prompt_extra(issue,context)
    || jsonb_build_object('ai_report',private.mcp_ai_report(issue));
  else
   select jsonb_build_object('id',issue.id,'status',issue.status,'resolved',issue.status='resolved',
    'version',case when issue.closed_at is null then p.version else issue.resolved_version end,
    'consecutive_successes',case when issue.closed_at is null then coalesce(p.consecutive_successes,0) end,
    'required_successes',5,'latest_success',p.latest_success,'latest_duration_ms',p.latest_duration_ms,
    'resolution',case when issue.status<>'resolved' then null
     when issue.metric_worst->>'resolution'='recovered' then 'recovered'
     when issue.resolved_version is not null and issue.resolved_version is distinct from issue.opened_version then 'new_version'
     else 'other' end,
    'recovered_since',case when issue.status='resolved' and issue.metric_worst->>'resolution'='recovered'
     then issue.metric_worst->'recovered_since' end,
    'recovered_consecutive_successes',case when issue.status='resolved' and issue.metric_worst->>'resolution'='recovered'
     and jsonb_typeof(issue.metric_worst->'consecutive_successes')='number'
     then issue.metric_worst->'consecutive_successes' end)
   || private.volume_comparison(issue)
   into data from (values(1)) seed(dummy) left join lateral private.verification_progress(issue) p on true;
  end if;
 when 'get_feature_metrics' then
  if item is null then return '{"status":400}'; end if;
  select jsonb_build_object('feature_id',m.feature_id,'range',p_args->>'range','total',m.total,'failures',m.failures,
   'p50_ms',m.p50_ms,'p95_ms',m.p95_ms,'baseline_p50_ms',b.p50_ms,'baseline_p95_ms',b.p95_ms)
   into data from private.ai_metrics(p_app,item,span) m left join public.baselines b on b.feature_id=m.feature_id;
  if not found then return '{"status":404}'; end if;
 when 'get_server_metrics' then
  data:=jsonb_build_object('available',false,'range',p_args->>'range','samples','[]'::jsonb);
  if to_regclass('public.server_minutes') is not null then
   select jsonb_build_object('available',count(*)>0,'range',p_args->>'range',
    'samples',coalesce(jsonb_agg(to_jsonb(r) order by bucket),'[]')) into data from (
    select s.bucket,s.last_received,(select coalesce(jsonb_object_agg(key,value),'{}') from jsonb_each(s.resources)
     where key in ('process_cpu_pct','system_cpu_pct','steal_pct','mem_used_pct','process_mem_mb','gc_pause_ms','event_loop_lag_ms',
      'busy_threads','db_pool_in_use','db_pool_max') and jsonb_typeof(value)='number') resources
    from public.server_minutes s where s.app_id=p_app and s.bucket between date_trunc('minute',now()-span) and now()
    order by s.bucket desc limit 61) r;
  end if;
 when 'get_feature_trend','get_feature_by_version' then
  if item is null then return '{"status":400}'; end if;
  select * into feat from public.features where app_id=p_app and id=item;
  if not found then return '{"status":404}'; end if;
  data:=case when p_tool='get_feature_trend' then private.feature_trend(p_app,feat,p_args->>'range')
   else private.feature_by_version(p_app,feat,p_args->>'range') end;
 when 'list_versions' then
  select jsonb_build_object('versions',coalesce(jsonb_agg(jsonb_build_object('version',v.version,'first_seen',v.first_seen_at,
    'last_seen',v.last_seen_at) order by v.first_seen_at desc,v.version),'[]')) into data from (
   select * from public.app_versions where app_id=p_app order by first_seen_at desc,version limit 10) v;
 else data:='{}';
 end case;
 return jsonb_build_object('status',200,'data',data);
end $$;

-- 20261222000100_T156_mcp_consistency.sql의 mcp_read에서 도구 본문만 read_tool 호출로 바꾼다. 도구 목록은 그대로다.
create or replace function public.mcp_read(p_hash text,p_tool text,p_args jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare k private.ai_keys; stamp timestamptz;
begin
 select * into k from private.ai_keys where key_hash=p_hash for update;
 stamp:=clock_timestamp();
 if k.id is null or k.revoked_at is not null or k.expires_at<=stamp then return '{"status":401}'; end if;
 if (select count(*) from private.ai_access where key_id=k.id and used_at>stamp-interval '1 minute')>=60 then
  return '{"status":429}';
 end if;
 if p_tool is null or p_tool not in ('initialize','notifications/initialized','server/discover','ping','tools/list','invalid',
  'list_apps','get_status','list_incidents','get_incident','get_feature_metrics','get_server_metrics','check_resolution') then
  p_tool:='invalid';
 end if;
 insert into private.ai_access values(k.id,p_tool,stamp);
 update private.ai_keys set last_used_at=stamp where id=k.id;
 return private.read_tool(k.app_id,p_tool,p_args);
end $$;
revoke all on function public.mcp_read(text,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.mcp_read(text,text,jsonb) to service_role;

---------------------------------------------------------------------------
-- 메시지 모양(8.2)
---------------------------------------------------------------------------
create function private.chat_message_json(m private.chat_messages) returns jsonb
language sql stable set search_path='' as $$
 select case when m.role='user' then jsonb_build_object('id',m.id,'role','user','question',m.question,
   'created_at',m.created_at,'expires_at',m.expires_at)
  else jsonb_build_object('id',m.id,'role','assistant','question_id',m.question_id,'status',m.status,'reason',m.reason,
   'created_at',m.created_at,'expires_at',m.expires_at,'unknown',m.unknown,'off_topic',m.off_topic,
   'injection_suspected',m.injection_suspected,
   'used_ai_report',coalesce((m.answer->>'used_ai_report')::boolean,false),
   'sentences',coalesce(m.answer->'sentences','[]'),'evidence',coalesce(m.answer->'evidence','[]'),
   'looked',coalesce(m.answer->'looked','[]'),'notices',coalesce(m.answer->'notices','[]')) end
$$;

create function private.chat_usage_json(owner uuid, thread uuid) returns jsonb
language sql stable set search_path='' as $$
 select jsonb_build_object('today_used',c.today,
  'today_limit',s.chat_owner_daily_cap+coalesce((select g.extra_chat_daily from private.ai_grants g where g.owner_id=owner),0),
  'month_used',c.month,'month_limit',s.chat_owner_monthly_cap,
  'thread_used',(select count(*) from private.chat_messages m where m.thread_id=thread and m.role='user'),
  'thread_limit',s.chat_thread_cap,
  'resets_at',date_trunc('day',now(),'UTC')+interval '1 day',
  'service_paused',c.calls>=s.chat_daily_call_cap)
 from private.ai_settings s, private.chat_counts(owner) c
$$;

---------------------------------------------------------------------------
-- Worker(서비스 키) RPC
---------------------------------------------------------------------------
-- 질문 시작(8.1). 소유 확인 → 같은 client_id면 그 상태 → 꺼짐 → 잠금 두 개 → chat_sweep → 한도 → 행과 몫 쓰기.
-- 돌려주는 값: {"error": 코드, ...} 또는 {"thread_id","question_id","message_id","calls_reserved"}이고,
-- 같은 client_id면 "replay"(answer·error)를 붙인다.
create function public.start_chat(p_owner uuid, p_app uuid, p_incident uuid, p_question text, p_client_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare s private.ai_settings; q private.chat_messages; a private.chat_messages; t private.chat_threads;
 c record; reserve integer; job uuid; v_thread uuid; v_question uuid; v_answer uuid; owner_cap integer;
begin
 if p_owner is null or p_app is null or p_client_id is null then return '{"error":"bad_request"}'; end if;
 if not exists (select from public.apps where id=p_app and owner_id=p_owner)
  or (p_incident is not null and not exists (select from public.incidents where id=p_incident and app_id=p_app)) then
  return '{"error":"not_found"}';
 end if;
 perform private.chat_lock_owner(p_owner);
 -- 같은 client_id: 꺼짐·한도·한 번에 하나 검사보다 먼저 본다(8.2).
 select * into q from private.chat_messages where client_id=p_client_id and role='user';
 if found then
  select * into t from private.chat_threads where id=q.thread_id;
  if t.owner_id<>p_owner or t.app_id<>p_app or t.incident_id is distinct from p_incident then
   return '{"error":"bad_request"}';
  end if;
  select * into a from private.chat_messages where question_id=q.id;
  if not found then return '{"error":"not_found"}'; end if;
  if a.status='answering' and a.locked_until<now() then
   perform private.chat_sweep();
   select * into a from private.chat_messages where id=a.id;
  end if;
  if a.status='answering' then return jsonb_build_object('error','busy','message_id',a.id); end if;
  return jsonb_build_object('thread_id',t.id,'question_id',q.id,'message_id',a.id,
   'replay',case when a.status='done' then 'answer' else 'error' end,
   'message',private.chat_message_json(a),'reason',a.reason,'usage',private.chat_usage_json(p_owner,t.id));
 end if;
 if p_question is null or char_length(p_question) not between 1 and 500 then return '{"error":"bad_request"}'; end if;
 select * into s from private.ai_settings;
 if not s.chat_enabled then return '{"error":"chat_off"}'; end if;
 perform private.chat_lock_global();
 perform private.chat_sweep();
 if exists (select from private.chat_messages m join private.chat_threads th on th.id=m.thread_id
   where th.owner_id=p_owner and m.status='answering' and m.locked_until>=now()) then
  return '{"error":"busy"}';
 end if;
 select * into c from private.chat_counts(p_owner);
 owner_cap:=s.chat_owner_daily_cap+coalesce((select extra_chat_daily from private.ai_grants where owner_id=p_owner),0);
 if c.today>=owner_cap then
  return jsonb_build_object('error','owner_daily_cap','limit',owner_cap,'resets_at',date_trunc('day',now(),'UTC')+interval '1 day');
 end if;
 if c.month>=s.chat_owner_monthly_cap then
  return jsonb_build_object('error','owner_monthly_cap','limit',s.chat_owner_monthly_cap,
   'resets_at',date_trunc('month',now(),'UTC')+interval '1 month');
 end if;
 select id into v_thread from private.chat_threads where app_id=p_app and incident_id is not distinct from p_incident;
 if v_thread is not null and (select count(*) from private.chat_messages where thread_id=v_thread and role='user')>=s.chat_thread_cap then
  return '{"error":"thread_cap"}';
 end if;
 reserve:=least(2,greatest(s.chat_daily_call_cap-c.calls,0));
 if reserve<=0 then
  return jsonb_build_object('error','daily_call_cap','resets_at',date_trunc('day',now(),'UTC')+interval '1 day');
 end if;
 insert into private.chat_threads(app_id,owner_id,incident_id) values (p_app,p_owner,p_incident)
 on conflict (app_id,incident_id) do update set last_at=now() returning id into v_thread;
 -- 문제 대화에서 보고서가 있는 동안 만든 답은 보고서와 함께 지운다(1.3).
 if p_incident is not null then
  select r.job_id into job from private.ai_reports r where r.job_id=private.ai_incident_job(p_incident);
 end if;
 insert into private.chat_messages(thread_id,role,status,question,client_id)
  values (v_thread,'user','done',p_question,p_client_id) returning id into v_question;
 insert into private.chat_messages(thread_id,role,status,question_id,calls_reserved,locked_until,report_job_id)
  values (v_thread,'assistant','answering',v_question,reserve,now()+interval '2 minutes',job) returning id into v_answer;
 insert into private.ai_usage(owner_id,kind,n,job_id)
  values (p_owner,'chat_question',1,v_answer),(p_owner,'chat_call',reserve,v_answer);
 -- 기본 묶음에 그 문제의 기능 추세를 담고(2.3) 이전 대화 2쌍을 데이터 칸에 넣도록(4.3) 같이 돌려준다. 서브요청을 늘리지 않는다.
 return jsonb_build_object('thread_id',v_thread,'question_id',v_question,'message_id',v_answer,'calls_reserved',reserve,
  'incident_feature_id',(select i.feature_id from public.incidents i where i.id=p_incident),
  'history',coalesce((select jsonb_agg(jsonb_build_object('question',h.qtext,'answer',h.atext) order by h.qat) from (
    select qq.created_at qat,qq.question qtext,
     (select string_agg(ss.value->>'text',' ') from jsonb_array_elements(aa.answer->'sentences') ss) atext
    from private.chat_messages qq join private.chat_messages aa on aa.question_id=qq.id
    where qq.thread_id=v_thread and qq.role='user' and aa.status='done' and qq.id<>v_question
    order by qq.created_at desc,qq.id limit 2) h),'[]'));
end $$;

-- 조회 여러 개를 한 번에(2.3). 앱은 답 행의 대화 묶음에서 꺼낸다. 답 행이 answering이 아니면 null.
-- list_incidents는 앞 10건만, 그 대화의 문제가 아닌 get_incident에서는 ai_report를 빼고 ai_report_available만 남긴다(1.3).
create function public.chat_read(p_message uuid, p_lookups jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare t private.chat_threads; item jsonb; result jsonb; v_out jsonb:='[]';
begin
 select th.* into t from private.chat_messages m join private.chat_threads th on th.id=m.thread_id
  where m.id=p_message and m.role='assistant' and m.status='answering';
 if not found then return null; end if;
 if jsonb_typeof(p_lookups)<>'array' or jsonb_array_length(p_lookups) not between 1 and 3 then
  raise exception 'bad lookups' using errcode='22023';
 end if;
 for item in select value from jsonb_array_elements(p_lookups) loop
  if item->>'tool' is null or item->>'tool' not in ('get_status','list_incidents','get_incident','get_feature_metrics',
    'get_server_metrics','check_resolution','get_feature_trend','get_feature_by_version','list_versions')
    or (item ? 'args' and jsonb_typeof(item->'args')<>'object') then
   result:='{"status":400}';
  else
   result:=private.read_tool(t.app_id,item->>'tool',coalesce(item->'args','{}'));
  end if;
  if (result->>'status')='200' and item->>'tool'='list_incidents' then
   result:=jsonb_set(result,'{data}',jsonb_build_object(
    'incidents',coalesce((select jsonb_agg(e order by o) from jsonb_array_elements(result#>'{data,incidents}') with ordinality x(e,o)
     where o<=10),'[]'),
    'total_returned',least(jsonb_array_length(result#>'{data,incidents}'),10)));
  end if;
  if (result->>'status')='200' and item->>'tool'='get_incident'
   and (t.incident_id is null or (result#>>'{data,id}')::uuid<>t.incident_id) then
   result:=jsonb_set(result,'{data}',(result->'data')-'ai_report'
    || jsonb_build_object('ai_report_available',coalesce(jsonb_typeof(result#>'{data,ai_report,report}')='object',false)));
  end if;
  v_out:=v_out||jsonb_build_array(result);
 end loop;
 return v_out;
end $$;

-- AI 호출 바로 앞. 한도를 다시 세지 않고 잡은 몫 안인지만 본다(4.3).
create function public.start_chat_call(p_message uuid) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 update private.chat_messages set ai_calls=ai_calls+1
  where id=p_message and role='assistant' and status='answering' and locked_until>=now() and ai_calls<calls_reserved;
 return found;
end $$;

-- 계정 잠금 → 전체 잠금 → 답 행(머리 주석 3). 답 행이 answering이 아니면 null을 돌려준다.
create function private.chat_lock_answer(p_message uuid) returns private.chat_messages
language plpgsql set search_path='' as $$
declare owner uuid; m private.chat_messages;
begin
 select th.owner_id into owner from private.chat_messages x join private.chat_threads th on th.id=x.thread_id
  where x.id=p_message and x.role='assistant';
 if owner is null then return null; end if;
 perform private.chat_lock_owner(owner);
 perform private.chat_lock_global();
 select * into m from private.chat_messages where id=p_message and status='answering' for update;
 if not found then return null; end if;
 return m;
end $$;

create function public.finish_chat_answer(p_message uuid, p_answer jsonb, p_payload jsonb, p_usage jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare m private.chat_messages; t private.chat_threads; job uuid;
begin
 m:=private.chat_lock_answer(p_message);
 if m.id is null then return null; end if;
 if jsonb_typeof(p_answer)<>'object' or jsonb_typeof(p_answer->'sentences')<>'array' or jsonb_typeof(p_answer->'evidence')<>'array'
  or jsonb_typeof(p_answer->'looked')<>'array' or jsonb_typeof(coalesce(p_answer->'notices','[]'))<>'array'
  or jsonb_array_length(p_answer->'sentences') not between 1 and 12 then
  raise exception 'bad answer' using errcode='22023';
 end if;
 select * into t from private.chat_threads where id=m.thread_id;
 job:=m.report_job_id;
 if job is null and t.incident_id is not null then
  select r.job_id into job from private.ai_reports r where r.job_id=private.ai_incident_job(t.incident_id);
 end if;
 update private.chat_messages set status='done',reason=null,locked_until=null,report_job_id=job,
  answer=jsonb_build_object('sentences',p_answer->'sentences','evidence',p_answer->'evidence','looked',p_answer->'looked',
   'notices',coalesce(p_answer->'notices','[]'),'used_ai_report',coalesce((p_answer->>'used_ai_report')::boolean,false)),
  unknown=coalesce((p_answer->>'unknown')::boolean,false),off_topic=coalesce((p_answer->>'off_topic')::boolean,false),
  injection_suspected=coalesce((p_answer->>'injection_suspected')::boolean,false),
  input_tokens=case when jsonb_typeof(p_usage->'input_tokens')='number' then (p_usage->>'input_tokens')::integer end,
  output_tokens=case when jsonb_typeof(p_usage->'output_tokens')='number' then (p_usage->>'output_tokens')::integer end,
  prompt_version=p_usage->>'prompt_version'
  where id=m.id returning * into m;
 if jsonb_typeof(p_payload)='object' and jsonb_typeof(p_payload->'body')='string' then
  insert into private.chat_payloads(message_id,body,sha256,redactions)
  values (m.id,p_payload->>'body',p_payload->>'sha256',coalesce((p_payload->>'redactions')::integer,0));
 end if;
 update private.chat_threads set last_at=now() where id=m.thread_id;
 perform private.chat_settle(m.id,false);
 return jsonb_build_object('message',private.chat_message_json(m),'usage',private.chat_usage_json(t.owner_id,t.id));
end $$;

create function public.fail_chat_answer(p_message uuid, p_reason text) returns boolean
language plpgsql security definer set search_path='' as $$
declare m private.chat_messages;
begin
 if p_reason is null or p_reason not in ('timeout','rate_limited','ai_http','blocked','bad_response','ai_unavailable',
   'read_failed','interrupted') then
  raise exception 'bad reason' using errcode='22023';
 end if;
 m:=private.chat_lock_answer(p_message);
 if m.id is null then return false; end if;
 update private.chat_messages set status='failed',reason=p_reason,locked_until=null where id=m.id;
 perform private.chat_settle(m.id,true);
 return true;
end $$;

---------------------------------------------------------------------------
-- 웹(authenticated) RPC
---------------------------------------------------------------------------
-- 대화 읽기. 남은 수를 세기 전에 chat_sweep을 부르므로 쓰기를 한다(volatile). 남의 앱·문제면 null.
create function public.chat_thread(p_app uuid, p_incident uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare me uuid:=auth.uid(); thread uuid; list jsonb;
begin
 if me is null or not exists (select from public.apps where id=p_app and owner_id=me)
  or (p_incident is not null and not exists (select from public.incidents where id=p_incident and app_id=p_app)) then
  return null;
 end if;
 perform private.chat_sweep();
 select id into thread from private.chat_threads where app_id=p_app and incident_id is not distinct from p_incident;
 select coalesce(jsonb_agg(x.v order by x.at, x.qid, x.pos),'[]') into list from (
  select q.created_at at, q.id qid, 0 pos, private.chat_message_json(q) v
   from private.chat_messages q where q.thread_id=thread and q.role='user'
  union all
  select q.created_at, q.id, 1, case when a.id is null
    then jsonb_build_object('role','assistant','status','deleted','question_id',q.id) else private.chat_message_json(a) end
   from private.chat_messages q left join private.chat_messages a on a.question_id=q.id
   where q.thread_id=thread and q.role='user'
 ) x;
 return jsonb_build_object('enabled',(select chat_enabled from private.ai_settings),'thread_id',thread,'messages',list,
  'usage',private.chat_usage_json(me,thread));
end $$;

-- 새로 시작하기. 잠금이 살아 있는 answering 답이 있으면 지우지 않는다. 잠금이 지난 답은 트리거가 몫을 돌려준다.
create function public.clear_chat_thread(p_thread uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare me uuid:=auth.uid(); n bigint;
begin
 if me is null or not exists (select from private.chat_threads t join public.apps a on a.id=t.app_id
   where t.id=p_thread and a.owner_id=me) then
  return null;
 end if;
 perform private.chat_lock_owner(me);
 perform private.chat_lock_global();
 if exists (select from private.chat_messages where thread_id=p_thread and status='answering' and locked_until>=now()) then
  return '{"cleared":0,"error":"busy"}';
 end if;
 with gone as (delete from private.chat_messages where thread_id=p_thread returning 1) select count(*) into n from gone;
 return jsonb_build_object('cleared',n);
end $$;

-- AI에게 보낸 내용 보기. 남의 메시지나 지운 사본이면 null.
create function public.chat_sent(p_message uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('body',p.body,'sha256',p.sha256,'redactions',p.redactions,'expires_at',m.expires_at)
 from private.chat_payloads p join private.chat_messages m on m.id=p.message_id
 join private.chat_threads t on t.id=m.thread_id join public.apps a on a.id=t.app_id
 where p.message_id=p_message and a.owner_id=auth.uid() and m.expires_at>now()
$$;

---------------------------------------------------------------------------
-- 매일 정리(1.3·4.3)
---------------------------------------------------------------------------
alter function private.cleanup_daily() rename to cleanup_before_chat_stage_b;
create function private.cleanup_daily() returns void language plpgsql set search_path='' as $$
begin
 perform private.cleanup_before_chat_stage_b();
 delete from private.chat_messages where expires_at<=now();
 delete from private.chat_threads t where t.last_at<now()-interval '30 days'
  and not exists (select from private.chat_messages m where m.thread_id=t.id);
 delete from private.ai_usage where kind in ('chat_call','chat_call_refund') and at < now() - interval '2 days';
 delete from private.ai_usage where kind in ('chat_question','chat_refund')
  and at < date_trunc('month', now(), 'UTC') - interval '1 month';
end $$;

---------------------------------------------------------------------------
-- 권한(8.2 표)
---------------------------------------------------------------------------
revoke all on function private.chat_settle_row(private.chat_messages,boolean),private.chat_settle(uuid,boolean),
 private.chat_settle_before_delete(),private.chat_lock_owner(uuid),private.chat_lock_global(),private.chat_sweep(),
 private.chat_counts(uuid),private.feature_rows(uuid,uuid,timestamptz),private.chat_slot(text,timestamptz),
 private.chat_range_from(text),private.feature_trend(uuid,public.features,text),private.feature_by_version(uuid,public.features,text),
 private.read_tool(uuid,text,jsonb),private.chat_message_json(private.chat_messages),private.chat_usage_json(uuid,uuid),
 private.chat_lock_answer(uuid),private.cleanup_daily(),private.cleanup_before_chat_stage_b()
 from public,anon,authenticated,service_role;
revoke all on function public.start_chat(uuid,uuid,uuid,text,uuid),public.chat_read(uuid,jsonb),public.start_chat_call(uuid),
 public.finish_chat_answer(uuid,jsonb,jsonb,jsonb),public.fail_chat_answer(uuid,text),
 public.chat_thread(uuid,uuid),public.clear_chat_thread(uuid),public.chat_sent(uuid)
 from public,anon,authenticated,service_role;
grant execute on function public.start_chat(uuid,uuid,uuid,text,uuid),public.chat_read(uuid,jsonb),public.start_chat_call(uuid),
 public.finish_chat_answer(uuid,jsonb,jsonb,jsonb),public.fail_chat_answer(uuid,text) to service_role;
grant execute on function public.chat_thread(uuid,uuid),public.clear_chat_thread(uuid),public.chat_sent(uuid) to authenticated;
