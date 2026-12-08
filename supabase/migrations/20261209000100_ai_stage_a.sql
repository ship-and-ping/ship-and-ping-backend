-- T111 AI 비서 A단계: GitHub 앱 연결, 조사 대기열, 사용량 기록(docs/adr/2026-12-08-ai-agent-stage-a.md 1·6·9절).
-- 테이블은 모두 private이고 API 역할에 테이블 권한이 없다. 회원은 소유자 확인 RPC로만,
-- Worker는 서비스 키 RPC로만 닿는다. T112·T113은 이 파일을 고치지 않는다.

-- 가린 사본 보관 기간. 사용자 승인 2026-12-08: 14일. 바꿀 때는 이 함수 하나만 고친다.
create function private.ai_payload_retention() returns interval language sql immutable set search_path='' as $$
 select interval '14 days'
$$;

create table private.github_installations (
 installation_id bigint primary key check (installation_id>0),
 owner_id uuid not null references auth.users on delete cascade,
 account_login text not null check (account_login ~ '^[A-Za-z0-9_.-]{1,100}$'),
 account_type text not null check (account_type in ('User','Organization')),
 suspended_at timestamptz,
 github_updated_at timestamptz,
 created_at timestamptz not null default now()
);
create index on private.github_installations(owner_id);

-- GitHub 응답(연결 때 GET /installation/repositories, installation_repositories 웹훅)으로만 채운다.
create table private.github_installation_repos (
 installation_id bigint not null references private.github_installations on delete cascade,
 repo_id bigint not null check (repo_id>0),
 full_name text not null check (full_name ~ '^[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}$'),
 -- 웹훅 added에는 기본 브랜치가 없다. 비면 GitHub가 기본 브랜치를 읽는다.
 default_branch text check (char_length(default_branch) between 1 and 255),
 updated_at timestamptz not null default now(),
 primary key (installation_id,repo_id)
);

create table private.app_repos (
 app_id uuid primary key references public.apps on delete cascade,
 installation_id bigint not null,
 repo_id bigint not null,
 full_name text not null,
 default_branch text,
 enabled boolean not null default true,
 created_at timestamptz not null default now(),
 foreign key (installation_id,repo_id) references private.github_installation_repos on delete cascade
);
create index on private.app_repos(installation_id,repo_id);

create table private.ai_settings (
 id boolean primary key default true check (id),
 daily_call_cap integer not null default 50 check (daily_call_cap>=0),
 owner_daily_cap integer not null default 20 check (owner_daily_cap>=0),
 trial_limit integer not null default 3 check (trial_limit>=0)
);
insert into private.ai_settings default values;

create table private.ai_grants (
 owner_id uuid primary key references auth.users on delete cascade,
 extra_trials integer not null default 0 check (extra_trials>=0),
 note text
);

create table private.ai_jobs (
 id uuid primary key default gen_random_uuid(),
 incident_id uuid not null unique references public.incidents on delete cascade,
 app_id uuid not null references public.apps on delete cascade,
 installation_id bigint not null,
 repo_id bigint not null,
 full_name text not null,
 status text not null check (status in ('queued','collecting','collected','calling','done','failed','skipped')),
 -- 이유는 T112가 늘릴 수 있게 모양만 검사한다(uninstalled·github_auth·not_allowed·bad_response 등).
 reason text check (reason ~ '^[a-z_]{1,40}$'),
 http_status integer check (http_status between 100 and 599),
 attempts integer not null default 0,
 locked_until timestamptz,
 files jsonb check (files is null or jsonb_typeof(files)='array'),
 prompt_version text check (char_length(prompt_version)<=40),
 injection_suspected boolean not null default false,
 called_at timestamptz,
 created_at timestamptz not null default now(),
 finished_at timestamptz,
 foreign key (installation_id,repo_id) references private.github_installation_repos on delete cascade
);
create index on private.ai_jobs(status,created_at);
create index on private.ai_jobs(app_id,created_at);
create index on private.ai_jobs(installation_id,repo_id);

-- 한도용 사용량 기록. 앱·설치·레포를 가리키지 않고 외래 키도 없어 그쪽 cascade로 지워지지 않는다.
-- job_id는 외래 키가 아닌 값이다: 같은 job의 돌려주기가 두 번 쓰이지 않게 묶는 데만 쓴다.
create table private.ai_usage (
 id bigint generated always as identity primary key,
 owner_id uuid not null references auth.users on delete cascade,
 at timestamptz not null default now(),
 kind text not null check (kind in ('trial_hold','trial_refund','enqueue','call')),
 job_id uuid
);
create index on private.ai_usage(owner_id,kind,at);
create index on private.ai_usage(kind,at);
create unique index ai_usage_one_refund on private.ai_usage(job_id) where kind='trial_refund';
create unique index ai_usage_one_hold on private.ai_usage(job_id) where kind='trial_hold';

-- 가린 뒤 보낸 사본. 코드 60KB + 줄 번호·요청문·경계 표시가 들어가도록 상한은 96KB.
create table private.ai_payloads (
 job_id uuid primary key references private.ai_jobs on delete cascade,
 body text not null check (octet_length(body)<=98304),
 sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
 redactions integer not null default 0 check (redactions>=0),
 created_at timestamptz not null default now(),
 expires_at timestamptz not null default now()+private.ai_payload_retention()
);
create index on private.ai_payloads(expires_at);

create table private.ai_reports (
 job_id uuid primary key references private.ai_jobs on delete cascade,
 summary text not null check (char_length(summary) between 1 and 120),
 cause text not null check (char_length(cause)<=1500),
 evidence jsonb not null default '[]' check (jsonb_typeof(evidence)='array' and jsonb_array_length(evidence)<=20),
 confidence text not null check (confidence in ('high','medium','low')),
 category text not null check (category in ('fix','change')),
 category_reason text check (char_length(category_reason)<=300),
 next_check text check (char_length(next_check)<=300),
 model text check (char_length(model)<=100),
 input_tokens integer, output_tokens integer,
 created_at timestamptz not null default now()
);

create table private.ai_activity (
 id bigint generated always as identity primary key,
 app_id uuid not null references public.apps on delete cascade,
 job_id uuid references private.ai_jobs on delete cascade,
 at timestamptz not null default now(),
 action text not null check (action in ('repo_linked','repo_unlinked','paused','resumed','files_read','ai_called',
  'report_saved','job_failed','payload_deleted')),
 detail jsonb not null default '{}' check (jsonb_typeof(detail)='object')
);
create index on private.ai_activity(app_id,at);
create index on private.ai_activity(at);

revoke all on private.github_installations,private.github_installation_repos,private.app_repos,private.ai_settings,
 private.ai_grants,private.ai_jobs,private.ai_usage,private.ai_payloads,private.ai_reports,private.ai_activity
 from public,anon,authenticated,service_role;

-- 알림 한 줄: 문제 행이 있고 메일 채널로는 만들지 않는다(ADR 2.4).
alter table public.notifications drop constraint notifications_check,
 add constraint notifications_check check (
  (event in ('open','worse','resolved','volume_quiet','volume_unverified') and incident_id is not null and test_app is null)
  or (event='ai_report' and incident_id is not null and test_app is null and channel<>'email')
  or (event='test' and incident_id is null and test_app is not null));

---------------------------------------------------------------------------
-- 내부 도우미
---------------------------------------------------------------------------

-- 잠금 순서는 항상 계정 → 전체. 두 인자 키 7111(계정)·7112(전체)는 기존 두 인자 키(4901·4902)와 겹치지 않고,
-- 한 인자 키(62911006 등)와는 PostgreSQL에서 키 공간이 다르다.
create function private.ai_lock_owner(owner uuid) returns void language sql set search_path='' as $$
 select pg_advisory_xact_lock(7111,hashtext(owner::text))
$$;
create function private.ai_lock_global() returns void language sql set search_path='' as $$
 select pg_advisory_xact_lock(7112,0)
$$;

-- 오늘(UTC) 전체 AI 호출 수가 상한 아래인가.
create function private.ai_call_room() returns boolean language sql stable set search_path='' as $$
 select (select count(*) from private.ai_usage where kind='call' and at>=date_trunc('day',now(),'UTC'))
  < (select daily_call_cap from private.ai_settings)
$$;

-- 설치·레포 행을 지우기 바로 앞에서 부른다(웹훅 deleted·removed, 다시 연결 때 빠진 레포, 확인된 404).
-- 연결이 끊기는 앱마다 경로·개수 없이 한 줄만 남기고, cascade로 사라질 진행 중 job의 체험을 한 번 돌려준다.
-- 끝난 job(done 등)은 돌려주지 않으므로 다시 설치해도 이미 쓴 횟수는 돌아오지 않는다. repos가 null이면 설치 전체.
create function private.ai_release_repos(installation bigint, repos bigint[]) returns void language sql set search_path='' as $$
 insert into private.ai_activity(app_id,action)
 select app_id,'repo_unlinked' from private.app_repos
 where installation_id=installation and (repos is null or repo_id=any(repos));
 insert into private.ai_usage(owner_id,kind,job_id)
 select u.owner_id,'trial_refund',u.job_id from private.ai_jobs j join private.ai_usage u on u.job_id=j.id and u.kind='trial_hold'
 where j.installation_id=installation and (repos is null or j.repo_id=any(repos))
  and j.status in ('queued','collecting','collected','calling')
 on conflict do nothing;
$$;

-- 진행 중 → 끝(failed·skipped) 전이가 실제로 일어난 때만 돌려주기를 한 번 쓴다.
-- Gemini 호출 전(called_at 없음)이면 사본을 지우고, 호출 뒤면 "보낸 내용 보기"를 위해 남긴다.
create function private.ai_end_job(job uuid, next_status text, why text, http integer default null) returns boolean
language plpgsql set search_path='' as $$
declare j private.ai_jobs;
begin
 if next_status not in ('failed','skipped') then raise exception 'invalid end status' using errcode='22023'; end if;
 update private.ai_jobs set status=next_status,reason=why,http_status=http,locked_until=null,finished_at=now()
  where id=job and status in ('queued','collecting','collected','calling') returning * into j;
 if not found then return false; end if;
 insert into private.ai_usage(owner_id,kind,job_id)
  select u.owner_id,'trial_refund',u.job_id from private.ai_usage u where u.job_id=j.id and u.kind='trial_hold'
  on conflict do nothing;
 if j.called_at is null then
  delete from private.ai_payloads where job_id=j.id;
  if found then
   insert into private.ai_activity(app_id,job_id,action,detail) values (j.app_id,j.id,'payload_deleted',jsonb_build_object('reason',why));
  end if;
 end if;
 insert into private.ai_activity(app_id,job_id,action,detail)
  values (j.app_id,j.id,'job_failed',jsonb_strip_nulls(jsonb_build_object('status',next_status,'reason',why,'http_status',http)));
 return true;
end $$;

-- 1.5 DB 확인: 지금 연결과 설치 상태가 job과 맞지 않으면 그 이유.
create function private.ai_job_problem(j private.ai_jobs) returns text language sql stable set search_path='' as $$
 select case
  when r.app_id is null then 'unlinked'
  when r.installation_id<>j.installation_id or r.repo_id<>j.repo_id then 'repo_changed'
  when not r.enabled then 'disabled'
  when gr.repo_id is null or gi.installation_id is null then 'uninstalled'
  when gi.suspended_at is not null then 'suspended'
 end
 from (values (1)) seed(one)
 left join private.app_repos r on r.app_id=j.app_id
 left join private.github_installation_repos gr on gr.installation_id=j.installation_id and gr.repo_id=j.repo_id
 left join private.github_installations gi on gi.installation_id=j.installation_id
$$;

-- 문제 열림 → 대기열(ADR 2.3·6). 한도를 넘거나 설치가 중지됐으면 queued 대신 skipped와 이유만 남기고
-- 사용량은 쓰지 않는다. 어떤 오류도 문제 기록(evaluate)을 막지 않는다.
create function private.enqueue_ai_job() returns trigger language plpgsql security definer set search_path='' as $$
declare link record; s private.ai_settings; today timestamptz:=date_trunc('day',now(),'UTC'); why text; job uuid;
begin
 if new.kind='silent' then return null; end if;
 begin
  select r.installation_id,r.repo_id,r.full_name,r.enabled,a.owner_id,gi.suspended_at into link
  from private.app_repos r join public.apps a on a.id=r.app_id
  join private.github_installations gi on gi.installation_id=r.installation_id where r.app_id=new.app_id;
  if not found or not link.enabled then return null; end if;
  perform private.ai_lock_owner(link.owner_id);
  perform private.ai_lock_global();
  select * into s from private.ai_settings;
  if link.suspended_at is not null then why:='suspended';
  elsif (select count(*) filter (where kind='trial_hold')-count(*) filter (where kind='trial_refund')
         from private.ai_usage where owner_id=link.owner_id and kind in ('trial_hold','trial_refund'))
        >= s.trial_limit+coalesce((select extra_trials from private.ai_grants where owner_id=link.owner_id),0) then why:='trial_limit';
  elsif (select count(*) from private.ai_usage where owner_id=link.owner_id and kind='enqueue' and at>=today)>=s.owner_daily_cap then
   why:='owner_daily_cap';
  elsif not private.ai_call_room() then why:='daily_cap';
  end if;
  insert into private.ai_jobs(incident_id,app_id,installation_id,repo_id,full_name,status,reason,finished_at)
  values (new.id,new.app_id,link.installation_id,link.repo_id,link.full_name,
   case when why is null then 'queued' else 'skipped' end,why,case when why is not null then now() end)
  on conflict (incident_id) do nothing returning id into job;
  if job is not null and why is null then
   insert into private.ai_usage(owner_id,kind,job_id) values (link.owner_id,'trial_hold',job),(link.owner_id,'enqueue',job);
  end if;
 exception when others then
  raise warning 'enqueue_ai_job skipped (%)',sqlstate;
 end;
 return null;
end $$;
create trigger enqueue_ai_job after insert on public.incidents for each row execute function private.enqueue_ai_job();

---------------------------------------------------------------------------
-- Worker(서비스 키)
---------------------------------------------------------------------------

-- /v1/github/link: Worker가 OAuth로 설치 소유를 확인하고 허용 목록으로 거른 레포만 넘긴다.
-- 설치 하나에 계정 하나: 다른 계정이 이미 연결한 설치는 거절한다(소유가 조용히 넘어가지 않게).
create function public.link_github_installation(p_owner uuid, p_installation bigint, p_account jsonb, p_repos jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare holder uuid; ids bigint[]; stamp timestamptz:=(p_account->>'updated_at')::timestamptz;
begin
 if p_owner is null or p_installation is null or p_installation<=0 then raise exception 'invalid installation' using errcode='22023'; end if;
 if jsonb_typeof(p_repos) is distinct from 'array' or jsonb_array_length(p_repos) not between 1 and 300 then
  raise exception 'invalid repos' using errcode='22023';
 end if;
 insert into private.github_installations as g(installation_id,owner_id,account_login,account_type,suspended_at,github_updated_at)
 values (p_installation,p_owner,p_account->>'login',p_account->>'type',(p_account->>'suspended_at')::timestamptz,stamp)
 on conflict (installation_id) do update set account_login=excluded.account_login,account_type=excluded.account_type,
  suspended_at=case when g.github_updated_at is null or excluded.github_updated_at>g.github_updated_at
   then excluded.suspended_at else g.suspended_at end,
  github_updated_at=greatest(g.github_updated_at,excluded.github_updated_at)
  where g.owner_id=excluded.owner_id
 returning owner_id into holder;
 if holder is null then raise exception 'installation linked to another account' using errcode='42501'; end if;
 ids:=array(select (r->>'id')::bigint from jsonb_array_elements(p_repos) r);
 perform private.ai_release_repos(p_installation,array(select repo_id from private.github_installation_repos
  where installation_id=p_installation and repo_id<>all(ids)));
 delete from private.github_installation_repos where installation_id=p_installation and repo_id<>all(ids);
 insert into private.github_installation_repos as gr(installation_id,repo_id,full_name,default_branch)
 select distinct on ((r->>'id')::bigint) p_installation,(r->>'id')::bigint,r->>'full_name',nullif(r->>'default_branch','')
 from jsonb_array_elements(p_repos) r
 on conflict (installation_id,repo_id) do update set full_name=excluded.full_name,
  default_branch=coalesce(excluded.default_branch,gr.default_branch),updated_at=now();
 update private.app_repos a set full_name=gr.full_name,default_branch=gr.default_branch
 from private.github_installation_repos gr
 where gr.installation_id=a.installation_id and gr.repo_id=a.repo_id and a.installation_id=p_installation;
 return jsonb_build_object('installation_id',p_installation,'repos',
  (select count(*) from private.github_installation_repos where installation_id=p_installation));
end $$;

-- 웹훅 정리(ADR 1.3). Worker가 서명 검증 뒤 필요한 칸만 넘기고, added는 허용 목록으로 미리 거른다.
-- suspend·unsuspend는 본문 updated_at이 저장값보다 새로울 때만 반영해 중복·순서 뒤바뀜에도 틀어지지 않는다.
create function public.github_installation_event(p_event text, p_action text, p_installation jsonb, p_repos jsonb)
returns text language plpgsql security definer set search_path='' as $$
declare inst bigint:=(p_installation->>'id')::bigint; stamp timestamptz:=(p_installation->>'updated_at')::timestamptz; ids bigint[];
begin
 if inst is null then raise exception 'invalid installation' using errcode='22023'; end if;
 if p_event='installation' and p_action='deleted' then
  perform private.ai_release_repos(inst,null);
  delete from private.github_installations where installation_id=inst;
  return case when found then 'deleted' else 'unknown' end;
 elsif p_event='installation' and p_action in ('suspend','unsuspend') then
  update private.github_installations set suspended_at=(p_installation->>'suspended_at')::timestamptz,github_updated_at=stamp
  where installation_id=inst and stamp is not null and (github_updated_at is null or stamp>github_updated_at);
  return case when found then 'updated' else 'stale' end;
 elsif p_event='installation_repositories' and p_action='added' then
  insert into private.github_installation_repos as gr(installation_id,repo_id,full_name)
  select distinct on ((r->>'id')::bigint) inst,(r->>'id')::bigint,r->>'full_name'
  from jsonb_array_elements(coalesce(p_repos,'[]')) r
  where exists (select from private.github_installations where installation_id=inst)
  on conflict (installation_id,repo_id) do update set full_name=excluded.full_name,updated_at=now();
  return 'added';
 elsif p_event='installation_repositories' and p_action='removed' then
  ids:=array(select (r->>'id')::bigint from jsonb_array_elements(coalesce(p_repos,'[]')) r);
  perform private.ai_release_repos(inst,ids);
  delete from private.github_installation_repos where installation_id=inst and repo_id=any(ids);
  return 'removed';
 end if;
 return 'ignored';
end $$;

-- 한 단계 잡기. collect: queued → collecting, call: collected → calling.
-- 잡기 전에 매번 연결·설치를 확인하고(1.5), 맞지 않는 job은 skipped로 끝낸다. 단계마다 두 번까지 시도한다.
-- 전체 한도는 여기서 읽기만 하고, call 기록은 start_ai_call이 토큰 확인 뒤에 쓴다.
create function public.claim_ai_job(p_stage text) returns jsonb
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
  -- T112 Worker가 배포되기 전에 쌓인 job이 체험 횟수를 오래 붙잡지 않게 한다.
  if j.status='queued' and j.created_at<now()-interval '1 day' then perform private.ai_end_job(j.id,'skipped','stale'); continue; end if;
  if j.status=working and j.attempts>=2 then perform private.ai_end_job(j.id,'failed','attempts'); continue; end if;
  if p_stage='call' then
   if not private.ai_call_room() then perform private.ai_end_job(j.id,'skipped','daily_cap'); continue; end if;
   select * into p from private.ai_payloads where job_id=j.id;
   if not found then perform private.ai_end_job(j.id,'failed','payload_missing'); continue; end if;
  end if;
  update private.ai_jobs set status=working,attempts=attempts+1,locked_until=now()+interval '3 minutes'
  where id=j.id returning * into j;
  return jsonb_build_object('id',j.id,'stage',p_stage,'app_id',j.app_id,'incident_id',j.incident_id,
   'installation_id',j.installation_id,'repo_id',j.repo_id,'full_name',j.full_name,'attempts',j.attempts,
   'default_branch',(select default_branch from private.app_repos where app_id=j.app_id))
   || case when p_stage='call' then jsonb_build_object('body',p.body,'sha256',p.sha256,'redactions',p.redactions,
    'files',coalesce(j.files,'[]'),'injection_suspected',j.injection_suspected) else '{}'::jsonb end;
 end loop;
 return null;
end $$;

-- ①의 문맥: MCP get_incident와 같은 값(사용자 문자열은 private.ai_text로 이미 가려짐) + 앱 프로필.
create function public.ai_job_context(p_job uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare j private.ai_jobs; i public.incidents;
begin
 select * into j from private.ai_jobs where id=p_job and status='collecting';
 if not found then return null; end if;
 select * into i from public.incidents where id=j.incident_id;
 return jsonb_build_object('job_id',j.id,'repo_id',j.repo_id,'incident',private.ai_incident(i),
  'profile',(select profile from public.app_profiles where app_id=j.app_id));
end $$;

create function public.save_ai_collection(p_job uuid, p_files jsonb, p_body text, p_sha256 text, p_redactions integer, p_injection boolean)
returns boolean language plpgsql security definer set search_path='' as $$
declare j private.ai_jobs;
begin
 if p_body is null or p_sha256 is distinct from encode(extensions.digest(p_body,'sha256'),'hex') then
  raise exception 'digest mismatch' using errcode='22023';
 end if;
 if jsonb_typeof(p_files) is distinct from 'array' or jsonb_array_length(p_files)>40 then raise exception 'invalid files' using errcode='22023'; end if;
 update private.ai_jobs set status='collected',files=p_files,injection_suspected=coalesce(p_injection,false),attempts=0,locked_until=null
 where id=p_job and status='collecting' returning * into j;
 if not found then return false; end if;
 insert into private.ai_payloads(job_id,body,sha256,redactions) values (j.id,p_body,p_sha256,coalesce(p_redactions,0))
 on conflict (job_id) do update set body=excluded.body,sha256=excluded.sha256,redactions=excluded.redactions,
  created_at=now(),expires_at=now()+private.ai_payload_retention();
 insert into private.ai_activity(app_id,job_id,action,detail) values (j.app_id,j.id,'files_read',jsonb_build_object(
  'count',jsonb_array_length(p_files),
  'paths',(select coalesce(jsonb_agg(f->'path'),'[]') from (select f from jsonb_array_elements(p_files) f where f ? 'path' limit 20) s)));
 return true;
end $$;

-- 토큰 확인을 마친 뒤 Gemini 호출 바로 앞에서 부른다. 전체 한도를 다시 세고 call을 쓴다(ADR 5.3·6).
create function public.start_ai_call(p_job uuid, p_prompt_version text) returns boolean
language plpgsql security definer set search_path='' as $$
declare j private.ai_jobs; problem text;
begin
 select * into j from private.ai_jobs where id=p_job and status='calling' for update;
 if not found then return false; end if;
 problem:=private.ai_job_problem(j);
 if problem is not null then perform private.ai_end_job(j.id,'skipped',problem); return false; end if;
 perform private.ai_lock_global();
 if not private.ai_call_room() then perform private.ai_end_job(j.id,'skipped','daily_cap'); return false; end if;
 insert into private.ai_usage(owner_id,kind,job_id) select owner_id,'call',j.id from public.apps where id=j.app_id;
 update private.ai_jobs set called_at=now(),prompt_version=left(p_prompt_version,40) where id=j.id;
 insert into private.ai_activity(app_id,job_id,action,detail)
  values (j.app_id,j.id,'ai_called',jsonb_build_object('prompt_version',left(p_prompt_version,40)));
 return true;
end $$;

create function public.finish_ai_job(p_job uuid, p_report jsonb, p_usage jsonb) returns boolean
language plpgsql security definer set search_path='' as $$
declare j private.ai_jobs;
begin
 select * into j from private.ai_jobs where id=p_job and status='calling' and called_at is not null for update;
 if not found then return false; end if;
 insert into private.ai_reports(job_id,summary,cause,evidence,confidence,category,category_reason,next_check,model,input_tokens,output_tokens)
 values (j.id,left(p_report->>'summary',120),left(coalesce(p_report->>'cause',''),1500),
  case when jsonb_typeof(p_report->'evidence')='array' then p_report->'evidence' else '[]' end,
  case when p_report->>'confidence' in ('high','medium') then p_report->>'confidence' else 'low' end,
  -- 명세: 확신하지 못하면 기능 변경.
  case when p_report->>'category'='fix' then 'fix' else 'change' end,
  left(p_report->>'category_reason',300),left(p_report->>'next_check',300),left(p_usage->>'model',100),
  case when p_usage->>'input_tokens' ~ '^\d{1,9}$' then (p_usage->>'input_tokens')::integer end,
  case when p_usage->>'output_tokens' ~ '^\d{1,9}$' then (p_usage->>'output_tokens')::integer end);
 update private.ai_jobs set status='done',finished_at=now(),locked_until=null where id=j.id;
 -- 푸시·Slack만. 메일 한도는 문제 알림 몫으로 남긴다.
 insert into public.notifications(incident_id,channel,event,sent_at,ok,push_device)
 select j.incident_id,'slack','ai_report',null::timestamptz,null::boolean,null::uuid from public.alert_channels c
 where c.app_id=j.app_id and c.slack_webhook_secret_id is not null and not c.broken
 union all
 select j.incident_id,'push','ai_report',null,null,p.id from public.push_subscriptions p
 join public.alert_channels c on c.owner_id=p.user_id and c.app_id=j.app_id and c.push_enabled;
 insert into private.ai_activity(app_id,job_id,action) values (j.app_id,j.id,'report_saved');
 return true;
end $$;

-- 실패·건너뛰기. reason='uninstalled'은 토큰 발급 404이고 Worker가 GET /app으로 우리 앱(id·slug)임을 확인한 때만
-- 받으며, 그때만 설치 행을 지워 cascade로 정리한다(잘못된 앱 키로 모든 설치가 404가 되는 일괄 삭제 방지).
-- 그 밖의 이유는 job만 끝내고 설치·레포·연결·보고서는 그대로 둔다.
create function public.fail_ai_job(p_job uuid, p_reason text, p_http_status integer default null, p_app_verified boolean default false)
returns boolean language plpgsql security definer set search_path='' as $$
declare j private.ai_jobs;
begin
 if p_reason is null or p_reason !~ '^[a-z_]{1,40}$' then raise exception 'invalid reason' using errcode='22023'; end if;
 if p_reason='uninstalled' and (p_http_status is distinct from 404 or p_app_verified is not true) then
  raise exception 'uninstalled needs a verified 404' using errcode='22023';
 end if;
 select * into j from private.ai_jobs where id=p_job and status in ('collecting','calling') for update;
 if not found then return false; end if;
 if p_reason='uninstalled' then
  -- 설치를 지우면 이 job도 cascade로 사라진다. 그 전에 ai_release_repos가 진행 중 job(이 job 포함)의 체험을
  -- 한 번 돌려준다. 끝난 job은 돌려주지 않으므로 다시 설치해도 쓴 횟수는 돌아오지 않는다(ADR 6).
  perform private.ai_release_repos(j.installation_id,null);
  delete from private.github_installations where installation_id=j.installation_id;
  return true;
 end if;
 return private.ai_end_job(j.id,case when p_reason in ('not_allowed','daily_cap') then 'skipped' else 'failed' end,p_reason,p_http_status);
end $$;

---------------------------------------------------------------------------
-- 회원(authenticated)
---------------------------------------------------------------------------

create function private.owned_incident(incident uuid) returns public.incidents language plpgsql stable set search_path='' as $$
declare i public.incidents;
begin
 select x.* into i from public.incidents x join public.apps a on a.id=x.app_id where x.id=incident and a.owner_id=auth.uid();
 if not found then raise exception 'incident unavailable' using errcode='42501'; end if;
 return i;
end $$;

-- 연결 화면: 호출자가 연결한 설치들, 그 설치의 레포(허용 목록을 통과한 것), 이 앱이 고른 레포.
create function public.list_ai_repos(p_app uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 perform private.owned_app(p_app);
 return jsonb_build_object(
  'installations',(select coalesce(jsonb_agg(jsonb_build_object('installation_id',g.installation_id,'account',g.account_login,
    'type',g.account_type,'suspended',g.suspended_at is not null) order by g.created_at),'[]')
   from private.github_installations g where g.owner_id=auth.uid()),
  'repos',(select coalesce(jsonb_agg(jsonb_build_object('installation_id',r.installation_id,'repo_id',r.repo_id,'full_name',r.full_name)
    order by r.full_name),'[]')
   from private.github_installation_repos r join private.github_installations g on g.installation_id=r.installation_id
   where g.owner_id=auth.uid()),
  'chosen',(select jsonb_build_object('repo_id',r.repo_id,'full_name',r.full_name,'enabled',r.enabled,'linked_at',r.created_at)
   from private.app_repos r where r.app_id=p_app));
end $$;

-- repo_id 하나만 받는다. 호출자가 연결한(중지 아닌) 설치의 목록에 있을 때만, 나머지 값은 그 행에서 복사한다.
create function public.choose_ai_repo(p_app uuid, p_repo bigint) returns void
language plpgsql security definer set search_path='' as $$
declare r private.github_installation_repos;
begin
 perform private.owned_app(p_app);
 select gr.* into r from private.github_installation_repos gr join private.github_installations g on g.installation_id=gr.installation_id
 where g.owner_id=auth.uid() and g.suspended_at is null and gr.repo_id=p_repo order by g.created_at limit 1;
 if not found then raise exception 'repo unavailable'; end if;
 insert into private.app_repos as a(app_id,installation_id,repo_id,full_name,default_branch)
 values (p_app,r.installation_id,r.repo_id,r.full_name,r.default_branch)
 on conflict (app_id) do update set installation_id=excluded.installation_id,repo_id=excluded.repo_id,full_name=excluded.full_name,
  default_branch=excluded.default_branch,enabled=true,created_at=now();
 insert into private.ai_activity(app_id,action,detail) values (p_app,'repo_linked',jsonb_build_object('repo',r.full_name));
end $$;

create function public.set_ai_enabled(p_app uuid, p_enabled boolean) returns void
language plpgsql security definer set search_path='' as $$
begin
 perform private.owned_app(p_app);
 update private.app_repos set enabled=p_enabled where app_id=p_app and enabled is distinct from p_enabled;
 if found then
  insert into private.ai_activity(app_id,action) values (p_app,case when p_enabled then 'resumed' else 'paused' end);
 elsif not exists (select from private.app_repos where app_id=p_app) then
  raise exception 'repo unavailable';
 end if;
end $$;

-- 연결 끊기(사용자 결정 2026-12-08). 끊으면 언제나 그 앱의 보낸 사본과 AI 보고서를 지운다(접근을 거둔 코드에서
-- 나온 글을 남기지 않는다). 문제 기록과 알림은 남는다. p_delete_records는 조사 이력(상태·읽은 파일 목록)과
-- 활동 기록에만 쓴다: 참이면 그것까지 지우고, 거짓이면 남기고 끊었다는 줄을 더한다.
-- GitHub 쪽 설치는 사용자가 GitHub에서 지운다. 진행 중 조사는 먼저 skipped로 끝내 체험 횟수를 돌려준다.
create function public.unlink_ai_repo(p_app uuid, p_delete_records boolean) returns void
language plpgsql security definer set search_path='' as $$
declare job uuid;
begin
 perform private.owned_app(p_app);
 for job in select id from private.ai_jobs where app_id=p_app and status in ('queued','collecting','collected','calling') for update loop
  perform private.ai_end_job(job,'skipped','unlinked');
 end loop;
 delete from private.app_repos where app_id=p_app;
 if p_delete_records then
  delete from private.ai_jobs where app_id=p_app;
  delete from private.ai_activity where app_id=p_app;
 else
  with gone as (delete from private.ai_payloads p using private.ai_jobs j where p.job_id=j.id and j.app_id=p_app returning p.job_id)
  insert into private.ai_activity(app_id,job_id,action,detail) select p_app,gone.job_id,'payload_deleted','{"reason":"unlinked"}' from gone;
  delete from private.ai_reports r using private.ai_jobs j where r.job_id=j.id and j.app_id=p_app;
  insert into private.ai_activity(app_id,action) values (p_app,'repo_unlinked');
 end if;
end $$;

create function public.ai_report(p_incident uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare i public.incidents:=private.owned_incident(p_incident);
begin
 return (select jsonb_build_object('status',j.status,'reason',j.reason,'repo',j.full_name,'files',coalesce(j.files,'[]'),
  'injection_suspected',j.injection_suspected,'created_at',j.created_at,'called_at',j.called_at,'finished_at',j.finished_at,
  'payload_expires_at',p.expires_at,
  'report',case when r.job_id is not null then jsonb_build_object('summary',r.summary,'cause',r.cause,'evidence',r.evidence,
   'confidence',r.confidence,'category',r.category,'category_reason',r.category_reason,'next_check',r.next_check,
   'model',r.model,'created_at',r.created_at) end)
  from private.ai_jobs j left join private.ai_reports r on r.job_id=j.id
  left join private.ai_payloads p on p.job_id=j.id and p.expires_at>now()
  where j.incident_id=i.id);
end $$;

-- 보관 기간(ai_payload_retention) 안에만 사본 원문을 준다. 그 뒤에는 null이고 목록은 ai_report.files에 남는다.
create function public.ai_sent_payload(p_incident uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare i public.incidents:=private.owned_incident(p_incident);
begin
 return (select jsonb_build_object('body',p.body,'sha256',p.sha256,'redactions',p.redactions,'prompt_version',j.prompt_version,
  'created_at',p.created_at,'expires_at',p.expires_at,'files',coalesce(j.files,'[]'))
  from private.ai_jobs j join private.ai_payloads p on p.job_id=j.id
  where j.incident_id=i.id and p.expires_at>now());
end $$;

create function public.ai_activity(p_app uuid, p_before timestamptz default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 perform private.owned_app(p_app);
 return (select coalesce(jsonb_agg(jsonb_build_object('id',x.id,'at',x.at,'action',x.action,'detail',x.detail,
  'incident_id',j.incident_id) order by x.at desc,x.id desc),'[]')
 from (select * from private.ai_activity where app_id=p_app and at<coalesce(p_before,'infinity')
  order by at desc,id desc limit 50) x
 left join private.ai_jobs j on j.id=x.job_id);
end $$;

-- 남은 체험과 오늘 쓴 횟수. 합계만 돌려준다.
create function public.ai_usage() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare me uuid:=auth.uid(); s private.ai_settings; used bigint; limit_total bigint; today bigint;
begin
 if me is null then raise exception 'login required' using errcode='42501'; end if;
 select * into s from private.ai_settings;
 select count(*) filter (where kind='trial_hold')-count(*) filter (where kind='trial_refund'),
  count(*) filter (where kind='enqueue' and at>=date_trunc('day',now(),'UTC'))
 into used,today from private.ai_usage where owner_id=me;
 limit_total:=s.trial_limit+coalesce((select extra_trials from private.ai_grants where owner_id=me),0);
 return jsonb_build_object('trial_limit',limit_total,'trial_used',used,'trial_left',greatest(limit_total-used,0),
  'today_used',today,'owner_daily_cap',s.owner_daily_cap);
end $$;

---------------------------------------------------------------------------
-- 매일 정리(ADR 9): 만료 사본, 90일 지난 failed·skipped job과 활동, 2일 지난 enqueue·call.
---------------------------------------------------------------------------
alter function private.cleanup_daily() rename to cleanup_before_ai_stage_a;
create function private.cleanup_daily() returns void language plpgsql set search_path='' as $$
begin
 perform private.cleanup_before_ai_stage_a();
 with gone as (delete from private.ai_payloads where expires_at<=now() returning job_id)
 insert into private.ai_activity(app_id,job_id,action,detail)
 select j.app_id,j.id,'payload_deleted','{"reason":"expired"}' from gone join private.ai_jobs j on j.id=gone.job_id;
 delete from private.ai_jobs where status in ('failed','skipped') and finished_at<now()-interval '90 days';
 delete from private.ai_activity where at<now()-interval '90 days';
 delete from private.ai_usage where kind in ('enqueue','call') and at<now()-interval '2 days';
end $$;

revoke all on function private.ai_payload_retention(),private.ai_lock_owner(uuid),private.ai_lock_global(),private.ai_call_room(),
 private.ai_release_repos(bigint,bigint[]),private.ai_end_job(uuid,text,text,integer),private.ai_job_problem(private.ai_jobs),
 private.enqueue_ai_job(),private.owned_incident(uuid),private.cleanup_daily(),private.cleanup_before_ai_stage_a()
 from public,anon,authenticated,service_role;
revoke all on function public.link_github_installation(uuid,bigint,jsonb,jsonb),public.github_installation_event(text,text,jsonb,jsonb),
 public.claim_ai_job(text),public.ai_job_context(uuid),public.save_ai_collection(uuid,jsonb,text,text,integer,boolean),
 public.start_ai_call(uuid,text),public.finish_ai_job(uuid,jsonb,jsonb),public.fail_ai_job(uuid,text,integer,boolean),
 public.list_ai_repos(uuid),public.choose_ai_repo(uuid,bigint),public.set_ai_enabled(uuid,boolean),public.unlink_ai_repo(uuid,boolean),
 public.ai_report(uuid),public.ai_sent_payload(uuid),public.ai_activity(uuid,timestamptz),public.ai_usage()
 from public,anon,authenticated,service_role;
grant execute on function public.link_github_installation(uuid,bigint,jsonb,jsonb),public.github_installation_event(text,text,jsonb,jsonb),
 public.claim_ai_job(text),public.ai_job_context(uuid),public.save_ai_collection(uuid,jsonb,text,text,integer,boolean),
 public.start_ai_call(uuid,text),public.finish_ai_job(uuid,jsonb,jsonb),public.fail_ai_job(uuid,text,integer,boolean)
 to service_role;
grant execute on function public.list_ai_repos(uuid),public.choose_ai_repo(uuid,bigint),public.set_ai_enabled(uuid,boolean),
 public.unlink_ai_repo(uuid,boolean),public.ai_report(uuid),public.ai_sent_payload(uuid),public.ai_activity(uuid,timestamptz),
 public.ai_usage() to authenticated;
