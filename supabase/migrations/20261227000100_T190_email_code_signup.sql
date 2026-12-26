-- T190: 메일 6자리 코드로 가입·로그인 (2026-12-27 사용자 결정, 가입 간편화 시안 B 2단계).
-- 확인된 계정이 없는 주소에도 같은 Worker 코드 메일을 보낸다. 코드를 맞히면 Worker가 계정을 만든다.
-- 메일 주소는 해시로만 보관하고, 하루가 지나면 지운다. 계정 정원은 그대로 앱 등록(beta_registration)에서 지킨다.

-- 가입 코드: 아직 확인된 계정이 없는 주소의 코드. 회원 코드(install_login_codes)와 같은 10분·다섯 번 규칙.
create table private.signup_login_codes (
 email_hash text primary key,
 receipt uuid not null unique,
 proof text not null,
 mistakes smallint not null default 0 check (mistakes between 0 and 5),
 expires_at timestamptz not null,
 sent_at timestamptz not null,
 day date not null,
 sends smallint not null check (sends between 1 and 5)
);
-- 새 주소로 가는 코드는 하루 40통까지. 전체 메일 한도 90통 가운데 50통을 기존 회원 코드·알림 몫으로 남긴다.
create table private.signup_code_quota (day date primary key, used integer not null);

create function private.signup_email_hash(p_email text) returns text language sql immutable set search_path='' as $$
 select encode(extensions.digest('T190/signup/'||lower(trim(p_email)),'sha256'),'hex')
$$;

create or replace function public.issue_install_code(p_email text,p_ip text,p_proof text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 uid uuid; ticket jsonb;
 recipient text := lower(trim(p_email));
 hashed text := private.signup_email_hash(p_email);
 today date := (now() at time zone 'UTC')::date;
 previous private.signup_login_codes;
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
 if recipient !~ '^[^@[:space:]]+@[^@[:space:]]+$' or length(recipient)>254 then return null; end if;
 select * into previous from private.signup_login_codes where email_hash=hashed for update;
 if found and (previous.sent_at>now()-interval '1 minute' or (previous.day=today and previous.sends>=5)) then
  return null;
 end if;
 insert into private.mail_quota(day,used) values(today,0) on conflict do nothing;
 perform from private.mail_quota where day=today and used<90 for update;
 if not found then return null; end if;
 insert into private.signup_code_quota(day,used) values(today,0) on conflict do nothing;
 perform from private.signup_code_quota where day=today and used<40 for update;
 if not found then return null; end if;
 update private.mail_quota set used=used+1 where day=today;
 update private.signup_code_quota set used=used+1 where day=today;
 insert into private.signup_login_codes(email_hash,receipt,proof,expires_at,sent_at,day,sends)
 values(hashed,new_receipt,p_proof,clock_timestamp()+interval '10 minutes',now(),today,1)
 on conflict(email_hash) do update set receipt=excluded.receipt,proof=excluded.proof,mistakes=0,
  expires_at=excluded.expires_at,sent_at=excluded.sent_at,
  sends=case when private.signup_login_codes.day=excluded.day then private.signup_login_codes.sends+1 else 1 end,
  day=excluded.day;
 return jsonb_build_object('receipt',new_receipt,'email',recipient);
end $$;

-- 메일 서버가 거절한 가입 코드: 한도를 돌려주고 코드는 못 쓰게 한다. 회원 코드는 원래대로 처리한다.
create or replace function public.release_install_mail(p_receipt uuid) returns void
language plpgsql security definer set search_path='' as $$
declare booked date;
begin
 update private.signup_login_codes set expires_at=clock_timestamp() where receipt=p_receipt returning day into booked;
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
create function public.consume_login_code(p_email text,p_ip text,p_proof text) returns jsonb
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
 select * into pending from private.signup_login_codes where email_hash=private.signup_email_hash(recipient) for update;
 if not found or pending.expires_at<=clock_timestamp() or pending.mistakes>=5 then return null; end if;
 if pending.proof is distinct from p_proof then
  update private.signup_login_codes set mistakes=mistakes+1 where email_hash=pending.email_hash;
  return null;
 end if;
 -- 하루 보낸 횟수는 남기고 코드만 다 쓴 것으로 둔다.
 update private.signup_login_codes set expires_at=clock_timestamp() where email_hash=pending.email_hash;
 if confirmed then return jsonb_build_object('member',account); end if;
 if account is not null then return jsonb_build_object('member',account,'confirm',true); end if;
 return jsonb_build_object('create',true);
end $$;

alter function private.cleanup_daily() rename to cleanup_before_signup_codes;
create function private.cleanup_daily() returns void language plpgsql set search_path='' as $$
begin
 perform private.cleanup_before_signup_codes();
 delete from private.signup_login_codes where day<(now() at time zone 'UTC')::date-1;
 delete from private.signup_code_quota where day<(now() at time zone 'UTC')::date-7;
end $$;

revoke all on private.signup_login_codes,private.signup_code_quota from public,anon,authenticated,service_role;
revoke all on function private.signup_email_hash(text),private.cleanup_daily(),private.cleanup_before_signup_codes()
 from public,anon,authenticated,service_role;
revoke all on function public.issue_install_code(text,text,text),public.release_install_mail(uuid),
 public.consume_login_code(text,text,text) from public,anon,authenticated;
grant execute on function public.issue_install_code(text,text,text),public.release_install_mail(uuid),
 public.consume_login_code(text,text,text) to service_role;
