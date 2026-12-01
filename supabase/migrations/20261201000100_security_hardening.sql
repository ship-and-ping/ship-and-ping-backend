-- T92 보안 다듬기. 근거는 docs/security/2026-12-01-rpc-audit.md, docs/adr/2026-12-01-public-key-origin.md.

-- 1. 화면이 부르지 않는 기기 해지 RPC를 회원에게서 회수한다.
-- 계정을 바꾼 브라우저의 정리는 cleanup_push_target(이전 회원 + 기기 증명)이 맡는다.
revoke all on function public.revoke_push_by_proof(text),public.unregister_browser_push(text,text,text)
 from public,anon,authenticated,service_role;

-- 2. 집계 함수 private.sum_hist에는 search_path를 걸 수 없다(ALTER AGGREGATE에 SET이 없다).
-- 같은 계산을 search_path=''인 일반 함수로 옮기고, 부르는 곳 세 군데를 바꾼 뒤 집계를 지운다.
-- 입력은 jsonb_agg로 모은 히스토그램 배열이다. 옛 집계와 똑같이 첫 히스토그램에서 시작해
-- private.add_hist로 하나씩 더한다(16·30·32칸 섞임 처리도 add_hist가 한다). null은 건너뛰고, 하나도 없으면 null이다.
create function private.sum_hists(hists jsonb) returns integer[]
language plpgsql immutable strict set search_path='' as $$
declare
 total integer[];
 part integer[];
 h jsonb;
begin
 for h in select value from jsonb_array_elements(hists) loop
  continue when jsonb_typeof(h) is distinct from 'array';
  part := array(select v::integer from jsonb_array_elements_text(h) with ordinality e(v,n) order by n);
  total := case when total is null then part else private.add_hist(total,part) end;
 end loop;
 return total;
end $$;
revoke all on function private.sum_hists(jsonb) from public,anon,authenticated,service_role;

create or replace function private.rollup_5m(as_of timestamptz) returns void
language sql set search_path = '' as $$
 with expired as (
  delete from public.stats_5m where bucket < as_of - interval '7 days' returning *
 ), hours as (
  select e.app_id,e.feature_id,e.version,date_bin('1 hour',e.bucket,timestamptz 'epoch') bucket,
   sum(e.total) total,sum(e.failures) failures,sum(e.client_errors) client_errors,
   sum(e.duration_sum_ms) duration_sum_ms,private.sum_hists(jsonb_agg(e.hist)) hist,
   case when sum(e.failures+e.client_errors)>0 then private.sum_hists(jsonb_agg(
    case when e.failures+e.client_errors=0 then e.hist else b.success_hist end)) end success_hist
  from expired e left join private.evaluation_buckets b using(app_id,feature_id,version,bucket)
  group by 1,2,3,4
 )
 insert into public.stats_1h as s
  (app_id,feature_id,version,bucket,total,failures,client_errors,duration_sum_ms,hist,success_hist)
 select * from hours
 on conflict (app_id,feature_id,version,bucket) do update set
  total=s.total+excluded.total,failures=s.failures+excluded.failures,
  client_errors=s.client_errors+excluded.client_errors,duration_sum_ms=s.duration_sum_ms+excluded.duration_sum_ms,
  hist=private.add_hist(s.hist,excluded.hist),
  success_hist=case when s.failures+s.client_errors+excluded.failures+excluded.client_errors>0 then
   private.sum_hists(jsonb_build_array(
    case when s.failures+s.client_errors=0 then s.hist else s.success_hist end,
    case when excluded.failures+excluded.client_errors=0 then excluded.hist else excluded.success_hist end)) end
$$;

-- 매일 정리 사슬의 맨 안쪽(20261125002300의 cleanup_daily를 20261126400000에서 이름만 바꾼 것).
create or replace function private.cleanup_before_login_requests() returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.rollup_5m(now());
  with expired as (
    delete from public.stats_1h where bucket < now() - interval '720 hours'
    returning *
  )
  insert into public.stats_1d as s
    (app_id, feature_id, version, bucket, total, failures, client_errors, duration_sum_ms, hist)
  select app_id, feature_id, version, date_trunc('day',bucket,'Asia/Seoul'),
    sum(total), sum(failures), sum(client_errors), sum(duration_sum_ms), private.sum_hists(jsonb_agg(hist))
  from expired group by 1, 2, 3, 4
  on conflict (app_id, feature_id, version, bucket) do update set
    total = s.total + excluded.total,
    failures = s.failures + excluded.failures,
    client_errors = s.client_errors + excluded.client_errors,
    duration_sum_ms = s.duration_sum_ms + excluded.duration_sum_ms,
    hist = private.add_hist(s.hist, excluded.hist);

  delete from public.stats_1d where bucket <
    (date_trunc('day',now() at time zone 'Asia/Seoul') - interval '1 year') at time zone 'Asia/Seoul';
  delete from public.error_samples where at < now()-interval '30 days';
  delete from public.attempts where coalesce(ended_at,started_at) < now()-interval '30 days';
  delete from public.notifications where sent_at < now()-interval '30 days';
  delete from public.incidents where status <> 'open' and coalesce(closed_at,opened_at) < now()-interval '30 days';
  delete from public.ingest_batches where received_at < now()-interval '24 hours';
end $$;

create or replace function private.snapshot_external_probe() returns trigger language plpgsql set search_path='' as $$
declare evidence jsonb;
begin
 select jsonb_build_object('total',count(*),
  'timeouts',count(*) filter(where error_kind='timeout'),
  'outside_ms',percentile_disc(0.5) within group(order by duration_ms),
  'server_ms',(select private.hist_percentile(private.sum_hists(jsonb_agg(t.server_hist)),0.5) from public.feature_timing_5m t
   where t.app_id=new.app_id and t.server_hist is not null and (t.feature_id=new.feature_id or exists(
    select from public.external_probes p join public.features f on f.app_id=p.app_id and f.kind='auto' and f.method='GET'
     and f.route=coalesce(nullif(regexp_replace(p.url,'^https://[^/]+',''),''),'/')
    where p.feature_id=new.feature_id and f.id=t.feature_id)) and t.bucket between new.opened_at-interval '30 minutes' and new.opened_at))
 into evidence from private.external_results where feature_id=new.feature_id and ended_at between new.opened_at-interval '30 minutes' and new.opened_at
 having count(*)>0;
 evidence:=evidence||jsonb_build_object('affected',coalesce((
   select jsonb_agg(distinct a.external_probe_id) from private.external_results a where a.feature_id=new.feature_id
    and (a.status='failure' and new.kind='failure' or a.status='success' and new.kind='slow' and a.duration_ms>case
      when new.metric_at_open->>'slow_rule'='relative' then least((new.metric_at_open->>'threshold')::int,
       greatest((new.metric_at_open->>'baseline_p95')::int,(new.metric_at_open->>'baseline_p50')::int+499))
      else (new.metric_at_open->>'threshold')::int end)
    and a.ended_at between new.opened_at-(new.metric_at_open->>'window')::int*interval '1 minute' and new.opened_at
    and not exists(select from public.incidents i where i.feature_id=a.feature_id and i.kind=new.kind
     and i.metric_at_open->>'source'='external' and i.closed_at>=a.ended_at)), '[]'::jsonb));
 if evidence is not null then new.metric_at_open:=new.metric_at_open||jsonb_build_object('external_probe',evidence); end if;
 return new;
end $$;

drop aggregate private.sum_hist(integer[]);

-- 3. 공개 키(sp_pub_) 남용 완화: 앱 설정의 '이 웹 주소에서 온 기록만 받기'(기본 꺼짐).
-- 앱 주소(url)는 랜딩·스토어 링크도 적는 선택 칸이라 수집 필터로 쓰지 않는다. 대신 회원이 따로 켜고
-- 허용 출처를 적는다. 출처는 https://host[:port] 꼴(소문자, 기본 포트 443 생략, 경로 없음), 최대 5개, 중복 없음.
-- www와 apex는 다른 출처라 각각 적는다. 비-https 출처(capacitor://, file:// 등)는 적을 수 없다.
alter table public.apps
 add column origin_lock boolean not null default false,
 add column allowed_origins text[] not null default '{}',
 add constraint apps_allowed_origins check (
  cardinality(allowed_origins) <= 5
  and array_position(allowed_origins, null) is null
  and (cardinality(allowed_origins) = 0 or (
   (array_to_string(allowed_origins, ' ') || ' ')
    ~ '^(https://[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*(:[1-9][0-9]{0,4})? )+$'
   and (array_to_string(allowed_origins, ' ') || ' ') !~ ':443 '
   -- 같은 출처를 두 번 적지 않는다(앞뒤 공백으로 감싼 목록에서 같은 낱말이 다시 나오면 중복).
   and (' ' || array_to_string(allowed_origins, ' ') || ' ') !~ ' ([^ ]+) (.* )?\1 '
  ))
 );
grant update(origin_lock, allowed_origins) on public.apps to authenticated;

-- 수집 Worker는 키의 앱과 함께, 공개 키 앱이 설정을 켜고 출처를 하나 이상 적었을 때만 허용 출처 목록을 받는다.
-- Worker는 그 목록이 있을 때만 /v1/ingest 요청의 Origin을 검사한다(기능 이름·프로필은 검사하지 않음).
-- lookup_key_app은 옛 Worker가 쓰고, 새 Worker도 이 함수가 아직 없으면(404) 그쪽으로 되돌아가므로 남긴다.
create function public.lookup_key_access(app_key_hash text) returns jsonb
language sql stable security definer set search_path = '' as $$
 select jsonb_build_object('app',k.app_id,'origins',
  case when k.kind='pub' and a.origin_lock and cardinality(a.allowed_origins)>0 then to_jsonb(a.allowed_origins) end)
 from public.app_keys k join public.apps a on a.id=k.app_id
 where k.key_hash = app_key_hash and k.revoked_at is null
  and (k.expires_at is null or k.expires_at > now())
$$;
revoke all on function public.lookup_key_access(text) from public,anon,authenticated,service_role;
grant execute on function public.lookup_key_access(text) to service_role;
