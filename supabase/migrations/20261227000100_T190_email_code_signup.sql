-- T190: 메일 6자리 코드로 가입·로그인 (2026-12-27 사용자 결정, 가입 간편화 시안 B 2단계).
-- 확인된 계정이 없는 주소에도 같은 Worker 코드 메일을 보낸다. 코드를 맞히면 Worker가 계정을 만든다.
-- 메일 주소는 Worker가 비밀 키를 섞어 만든 해시로만 보관하고, 하루가 지나면 지운다.
-- 계정 정원은 그대로 앱 등록(beta_registration)에서 지킨다.
-- 옛 issue_install_code·consume_install_code는 그대로 둔다. DB만 먼저 나간 사이 옛 Worker는 회원 코드만 다룬다.

-- 가입 코드: 아직 확인된 계정이 없는 주소의 코드. 회원 코드(install_login_codes)와 같은 10분·다섯 번 규칙.
-- sends=0인 행은 동시 요청을 줄 세우려고 먼저 만든 빈 자리다. 코드는 들어 있지 않다.
-- reopen_until: 코드를 맞혀 잠깐 닫아 둔 동안 원래 만료 시각. Worker가 계정 만들기에 실패하면 이 시각까지 다시 연다.
create table private.signup_login_codes (
 email_hash text primary key,
 receipt uuid not null unique,
 proof text not null,
 mistakes smallint not null default 0 check (mistakes between 0 and 5),
 expires_at timestamptz not null,
 reopen_until timestamptz,
 sent_at timestamptz not null,
 day date not null,
 sends smallint not null check (sends between 0 and 5)
);
-- 새 주소로 가는 코드는 서비스 전체 하루 40통까지. 전체 메일 한도 90통 가운데 50통을 회원 코드·알림 몫으로 남긴다.
create table private.signup_code_quota (day date primary key, used integer not null);
-- 접속 주소(해시)마다 하루 새 주소 5개까지. 한 사람이 전체 40통을 혼자 써서 그날 가입을 막지 못하게 한다.
create table private.signup_ip_quota (day date not null, ip text not null, used integer not null, primary key (day, ip));
alter table private.signup_login_codes enable row level security;
alter table private.signup_code_quota enable row level security;
alter table private.signup_ip_quota enable row level security;

-- 돌려주는 값: 회원이면 reserve_mobile_mail의 표, 새 주소면 {"receipt","email"}, 거절이면 null.
-- 새 주소 전체 한도를 다 쓴 경우만 {"limited":"signup-daily"}로 따로 알려 Worker가 운영 경고를 남긴다.
-- 응답은 늘 202라 이 구분은 요청한 사람에게 드러나지 않는다.
create function public.issue_login_code(p_email text,p_email_hash text,p_ip text,p_proof text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 uid uuid; ticket jsonb;
 recipient text := lower(trim(p_email));
 today date := (now() at time zone 'UTC')::date;
 previous private.signup_login_codes;
 first_today boolean;
 new_receipt uuid := gen_random_uuid();
begin
 if not private.login_allow('install-code-request',p_ip,20) then return null; end if;
 select id into uid from auth.users where lower(email)=recipient and email_confirmed_at is not null;
 if uid is not null then
  ticket := private.reserve_mobile_mail(uid,'code');
  if ticket is null then return null; end if;
  insert into private.install_login_codes(member,receipt,proof,expires_at)
  values(uid,(ticket->>'receipt')::uuid,p_proof,clock_timestamp()+interval '10 minutes')
  on conflict(member) do update set receipt=excluded.receipt,proof=excluded.proof,mistakes=0,expires_at=excluded.expires_at;
  return ticket;
 end if;
 -- 새 주소(또는 확인을 마치지 않은 주소): 회원 코드와 같은 1분 간격, 하루 5통.
 if recipient !~ '^[^@[:space:]]+@[^@[:space:]]+$' or length(recipient)>254
  or coalesce(p_email_hash,'') !~ '^[0-9a-f]{64}$' then
  return null;
 end if;
 -- 처음 보는 주소에 동시 요청이 두 건 와도 같은 행 하나를 잠그고 차례로 지나가게, 빈 자리를 먼저 만든다.
 insert into private.signup_login_codes(email_hash,receipt,proof,expires_at,sent_at,day,sends)
 values(p_email_hash,new_receipt,'',clock_timestamp(),'-infinity',today,0)
 on conflict(email_hash) do nothing;
 select * into previous from private.signup_login_codes where email_hash=p_email_hash for update;
 if previous.sent_at>now()-interval '1 minute' or (previous.day=today and previous.sends>=5) then
  return null;
 end if;
 first_today := previous.day<>today or previous.sends=0;
 insert into private.mail_quota(day,used) values(today,0) on conflict do nothing;
 perform from private.mail_quota where day=today and used<90 for update;
 if not found then return null; end if;
 insert into private.signup_code_quota(day,used) values(today,0) on conflict do nothing;
 insert into private.signup_ip_quota(day,ip,used) values(today,p_ip,0) on conflict do nothing;
 if first_today then
  perform from private.signup_ip_quota where day=today and ip=p_ip and used<5 for update;
  if not found then return null; end if;
 end if;
 perform from private.signup_code_quota where day=today and used<40 for update;
 if not found then return '{"limited":"signup-daily"}'::jsonb; end if;
 update private.mail_quota set used=used+1 where day=today;
 update private.signup_code_quota set used=used+1 where day=today;
 if first_today then
  update private.signup_ip_quota set used=used+1 where day=today and ip=p_ip;
 end if;
 update private.signup_login_codes set receipt=new_receipt,proof=p_proof,mistakes=0,
  expires_at=clock_timestamp()+interval '10 minutes',reopen_until=null,sent_at=now(),
  sends=case when day=today then sends+1 else 1 end,day=today
 where email_hash=p_email_hash;
 return jsonb_build_object('receipt',new_receipt,'email',recipient);
end $$;

-- 메일 서버가 거절한 가입 코드: 한도를 돌려주고 코드는 못 쓰게 한다. 회원 코드는 원래대로 처리한다.
-- 접속 주소 몫은 돌려주지 않는다. 거절되는 주소를 일부러 넣어 한도를 되살리는 길을 막는다.
create or replace function public.release_install_mail(p_receipt uuid) returns void
language plpgsql security definer set search_path='' as $$
declare booked date;
begin
 update private.signup_login_codes set expires_at=clock_timestamp(),reopen_until=null
  where receipt=p_receipt and sends>0 returning day into booked;
 if booked is not null then
  perform from private.mail_quota where day=booked for update;
  update private.mail_quota set used=greatest(0,used-1) where day=booked;
  update private.signup_code_quota set used=greatest(0,used-1) where day=booked;
  return;
 end if;
 select day into booked from private.install_mail_events where receipt=p_receipt;
 if booked is null then return; end if;
 perform from private.mail_quota where day=booked for update;
 delete from private.install_mail_events where receipt=p_receipt;
 if found then update private.mail_quota set used=greatest(0,used-1) where day=booked; end if;
end $$;

-- 코드 확인. 돌려주는 값으로 Worker가 할 일을 정한다.
-- {"member":id} 확인된 회원 로그인 / {"member":id,"confirm":true} 확인을 마치지 않은 계정 확인 / {"create":true} 새 계정 / null 거절
-- 가입 코드는 맞히는 순간 닫아 같은 코드가 두 번 지나가지 못하게 하고, 원래 만료 시각을 reopen_until에 남긴다.
create function public.consume_login_code(p_email text,p_email_hash text,p_ip text,p_proof text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 recipient text := lower(trim(p_email));
 account uuid; confirmed boolean; blocked boolean;
 challenge private.install_login_codes;
 pending private.signup_login_codes;
begin
 if not private.login_allow('install-code-verify',p_ip,50) then return null; end if;
 select id,email_confirmed_at is not null,deleted_at is not null or coalesce(banned_until>now(),false)
  into account,confirmed,blocked
  from auth.users where lower(email)=recipient order by email_confirmed_at is null,created_at limit 1;
 if blocked then return null; end if;
 if confirmed then
  select c.* into challenge from private.install_login_codes c where c.member=account for update;
  if found and challenge.expires_at>clock_timestamp() and challenge.mistakes<5 then
   if challenge.proof is distinct from p_proof then
    update private.install_login_codes set mistakes=mistakes+1 where member=account;
    return null;
   end if;
   delete from private.install_login_codes where member=account;
   return jsonb_build_object('member',account);
  end if;
 end if;
 select * into pending from private.signup_login_codes where email_hash=p_email_hash for update;
 if not found or pending.sends=0 or pending.expires_at<=clock_timestamp() or pending.mistakes>=5 then return null; end if;
 if pending.proof is distinct from p_proof then
  update private.signup_login_codes set mistakes=mistakes+1 where email_hash=pending.email_hash;
  return null;
 end if;
 -- 하루 보낸 횟수는 남기고 코드만 닫는다.
 update private.signup_login_codes set expires_at=clock_timestamp(),reopen_until=pending.expires_at
  where email_hash=pending.email_hash;
 if confirmed then return jsonb_build_object('member',account); end if;
 if account is not null then return jsonb_build_object('member',account,'confirm',true); end if;
 return jsonb_build_object('create',true);
end $$;

-- Worker가 코드 확인 뒤 계정 만들기·확인·로그인 값 받기에 실패했을 때 부른다.
-- 같은 코드를 원래 10분 안에서 다시 쓸 수 있게 연다. 맞힌 코드의 proof가 있어야 열린다.
create function public.reopen_login_code(p_email_hash text,p_proof text) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 update private.signup_login_codes set expires_at=reopen_until,reopen_until=null
  where email_hash=p_email_hash and proof=p_proof and sends>0 and reopen_until>clock_timestamp();
 return found;
end $$;

alter function private.cleanup_daily() rename to cleanup_before_signup_codes;
create function private.cleanup_daily() returns void language plpgsql set search_path='' as $$
begin
 perform private.cleanup_before_signup_codes();
 delete from private.signup_login_codes where day<(now() at time zone 'UTC')::date-1;
 delete from private.signup_ip_quota where day<(now() at time zone 'UTC')::date-1;
 delete from private.signup_code_quota where day<(now() at time zone 'UTC')::date-7;
end $$;

revoke all on private.signup_login_codes,private.signup_code_quota,private.signup_ip_quota
 from public,anon,authenticated,service_role;
revoke all on function private.cleanup_daily(),private.cleanup_before_signup_codes()
 from public,anon,authenticated,service_role;
revoke all on function public.issue_login_code(text,text,text,text),public.release_install_mail(uuid),
 public.consume_login_code(text,text,text,text),public.reopen_login_code(text,text) from public,anon,authenticated;
grant execute on function public.issue_login_code(text,text,text,text),public.release_install_mail(uuid),
 public.consume_login_code(text,text,text,text),public.reopen_login_code(text,text) to service_role;
