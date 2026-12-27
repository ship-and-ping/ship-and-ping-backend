-- T190: 메일 6자리 코드로 가입. 새 주소·확인 전 주소·회원 주소가 같은 코드 경로를 쓰고, 횟수 제한을 지킨다.
begin;
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();
insert into auth.users(id,email,email_confirmed_at) values
 ('00000000-0000-0000-0000-000000000190','member@example.invalid',now()),
 ('00000000-0000-0000-0000-000000000191','pending@example.invalid',null);
select ok(not has_function_privilege('anon','public.consume_login_code(text,text,text,text)','execute') and
 not has_function_privilege('authenticated','public.issue_login_code(text,text,text,text)','execute') and
 not has_function_privilege('anon','public.reopen_login_code(text,text)','execute') and
 has_function_privilege('service_role','public.consume_login_code(text,text,text,text)','execute') and
 has_function_privilege('service_role','public.reopen_login_code(text,text)','execute'),'code RPCs are for the worker only');
-- Worker가 비밀 키를 섞어 만드는 주소 해시 대신 시험용 해시. 데이터베이스는 해시를 만들지 않고 받기만 한다.
create function pg_temp.h(address text) returns text language sql as $$
 select encode(extensions.digest('test/'||lower(trim(address)),'sha256'),'hex')
$$;
create function pg_temp.issue(address text, proof text, ip text default 't190-ip') returns jsonb language sql as $$
 select public.issue_login_code(address,pg_temp.h(address),ip,proof)
$$;
create function pg_temp.verify(address text, proof text) returns jsonb language sql as $$
 select public.consume_login_code(address,pg_temp.h(address),'t190-ip',proof)
$$;

-- 새 주소
select is(pg_temp.issue(' New@Example.invalid ','n1')->>'email','new@example.invalid','new address gets a code at its trimmed lowercase address');
select is((select count(*) from private.signup_login_codes),1::bigint,'one signup challenge stored');
select is((select email_hash from private.signup_login_codes),pg_temp.h('new@example.invalid'),'address is stored only as the worker hash');
select is(public.issue_login_code('odd@example.invalid','not-a-hash','t190-ip','x'),null::jsonb,'a malformed hash is refused');
select is(pg_temp.issue('new@example.invalid','n2'),null::jsonb,'resend within a minute keeps the first code');
select is(pg_temp.verify('new@example.invalid','wrong'),null::jsonb,'wrong code refused') from generate_series(1,5);
select is(pg_temp.verify('new@example.invalid','n1'),null::jsonb,'right code after five mistakes is locked');
update private.signup_login_codes set sent_at=now()-interval '2 minutes';
select ok(pg_temp.issue('new@example.invalid','n3') ? 'receipt','fresh code after the cooldown');
select is((select mistakes from private.signup_login_codes),0::smallint,'fresh code resets mistakes');
select is(pg_temp.verify('new@example.invalid','n1'),null::jsonb,'old code no longer works');
select is(pg_temp.verify('NEW@example.invalid','n3'),'{"create":true}'::jsonb,'right code asks the worker to create the account');
select is(pg_temp.verify('new@example.invalid','n3'),null::jsonb,'a code works once');
select is((select count(*) from auth.users where lower(email)='new@example.invalid'),0::bigint,'the database never creates the account itself');

-- 계정 만들기가 실패하면 같은 코드를 다시 연다
select is(public.reopen_login_code(pg_temp.h('new@example.invalid'),'wrong'),false,'reopen needs the matched code');
select is(public.reopen_login_code(pg_temp.h('new@example.invalid'),'n3'),true,'worker reopens the code after an account failure');
select is(public.reopen_login_code(pg_temp.h('new@example.invalid'),'n3'),false,'reopen works once per match');
select is(pg_temp.verify('new@example.invalid','n3'),'{"create":true}'::jsonb,'the reopened code works again');
update private.signup_login_codes set reopen_until=clock_timestamp()-interval '1 second';
select is(public.reopen_login_code(pg_temp.h('new@example.invalid'),'n3'),false,'reopen never extends past the original ten minutes');

-- 하루 5통
update private.signup_login_codes set sent_at=now()-interval '2 minutes',sends=5;
select is(pg_temp.issue('new@example.invalid','n4'),null::jsonb,'five codes a day per address');

-- 메일 서버가 거절하면 한도를 돌려주고 코드를 막는다
select ok(pg_temp.issue('bounce@example.invalid','b1') is not null,'bounce fixture code issued');
select public.release_install_mail((select receipt from private.signup_login_codes where email_hash=pg_temp.h('bounce@example.invalid')));
select is(pg_temp.verify('bounce@example.invalid','b1'),null::jsonb,'released code cannot be used');
-- n1, n3, b1 세 통을 보냈고 b1을 돌려받았다.
select is((select used from private.signup_code_quota),2,'released signup mail is refunded');
select is((select used from private.signup_ip_quota where ip='t190-ip'),2,'per-ip new-address count: new and bounce');

-- 처음 보는 주소의 빈 자리 행은 코드로 쓰이지 않는다
insert into private.signup_login_codes(email_hash,receipt,proof,expires_at,sent_at,day,sends)
 values(pg_temp.h('slot@example.invalid'),gen_random_uuid(),'',clock_timestamp()+interval '1 minute','-infinity',(now() at time zone 'UTC')::date,0);
select is(pg_temp.verify('slot@example.invalid',''),null::jsonb,'an empty slot never matches');
select ok(pg_temp.issue('slot@example.invalid','s1') ? 'receipt','an empty slot is filled by the next request');
select is((select sends from private.signup_login_codes where email_hash=pg_temp.h('slot@example.invalid')),1::smallint,'filling a slot counts one send');

-- 확인을 마치지 않은 계정은 새 주소처럼 코드를 받고, 맞히면 확인 대상
select ok(pg_temp.issue('pending@example.invalid','p1') ? 'receipt','unconfirmed account gets a signup code');
select is(pg_temp.verify('pending@example.invalid','p1'),
 '{"member":"00000000-0000-0000-0000-000000000191","confirm":true}'::jsonb,'right code confirms the existing unconfirmed account');

-- 확인된 회원은 원래 회원 코드 경로
select ok(pg_temp.issue('member@example.invalid','m1') ? 'receipt','member gets a member code');
select is((select count(*) from private.install_login_codes),1::bigint,'member code stored on the member');
select is(pg_temp.verify('member@example.invalid','m1'),'{"member":"00000000-0000-0000-0000-000000000190"}'::jsonb,'member code logs in');
select is(pg_temp.verify('member@example.invalid','m1'),null::jsonb,'member code works once');

-- 막힌 계정은 코드로 들어오지 못한다
update private.install_mail_events set sent_at=now()-interval '2 minutes';
select ok(pg_temp.issue('member@example.invalid','m2') is not null,'member gets another code after the cooldown');
update auth.users set banned_until=now()+interval '1 day' where id='00000000-0000-0000-0000-000000000190';
select is(pg_temp.verify('member@example.invalid','m2'),null::jsonb,'banned member refused even with the right code');
select is(pg_temp.issue('member@example.invalid','m3'),null::jsonb,'banned member gets no new code');

-- 접속 주소마다 하루 새 주소 5개
-- t190-ip는 지금 new, bounce, slot, pending 네 개를 썼다.
select ok(pg_temp.issue('fifth@example.invalid','f1') ? 'receipt','fifth new address from one ip');
select is(pg_temp.issue('sixth@example.invalid','f2'),null::jsonb,'sixth new address from the same ip is refused');
select ok(pg_temp.issue('sixth@example.invalid','f3','other-ip') ? 'receipt','another ip still gets a code');
update private.signup_login_codes set sent_at=now()-interval '2 minutes' where email_hash=pg_temp.h('fifth@example.invalid');
select ok(pg_temp.issue('fifth@example.invalid','f4') ? 'receipt','resending to an address already counted today is not a new address');

-- 새 주소 전체 하루 40통: 다 쓰면 Worker가 운영 경고를 남기도록 따로 알린다
update private.signup_code_quota set used=40;
select is(pg_temp.issue('late@example.invalid','l1','late-ip'),'{"limited":"signup-daily"}'::jsonb,'new-address codes stop at 40 a day and say so to the worker');
select is((select used from private.signup_ip_quota where ip='late-ip'),0,'a refused request does not use the ip allowance');

-- 정리
update private.signup_login_codes set day=day-2;
update private.signup_ip_quota set day=day-2;
select private.cleanup_daily();
select is((select count(*) from private.signup_login_codes),0::bigint,'old signup challenges are removed daily');
select is((select count(*) from private.signup_ip_quota),0::bigint,'old per-ip counts are removed daily');
select * from finish();
rollback;
