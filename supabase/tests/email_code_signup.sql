-- T190: 메일 6자리 코드로 가입. 새 주소·확인 전 주소·회원 주소가 같은 코드 경로를 쓰고, 횟수 제한을 지킨다.
begin;
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();
insert into auth.users(id,email,email_confirmed_at) values
 ('00000000-0000-0000-0000-000000000190','member@example.invalid',now()),
 ('00000000-0000-0000-0000-000000000191','pending@example.invalid',null);
select ok(not has_function_privilege('anon','public.consume_login_code(text,text,text)','execute') and
 not has_function_privilege('authenticated','public.consume_login_code(text,text,text)','execute') and
 has_function_privilege('service_role','public.consume_login_code(text,text,text)','execute'),'code check is for the worker only');
create function pg_temp.issue(address text, proof text) returns jsonb language sql as $$
 select public.issue_install_code(address,'t190-ip',proof)
$$;
create function pg_temp.verify(address text, proof text) returns jsonb language sql as $$
 select public.consume_login_code(address,'t190-ip',proof)
$$;

-- 새 주소
select is(pg_temp.issue(' New@Example.invalid ','n1')->>'email','new@example.invalid','new address gets a code at its trimmed lowercase address');
select is((select count(*) from private.signup_login_codes),1::bigint,'one signup challenge stored');
select ok(not exists(select from private.signup_login_codes where email_hash like '%new@%'),'address is stored only as a hash');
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

-- 하루 5통
update private.signup_login_codes set sent_at=now()-interval '2 minutes',sends=5;
select is(pg_temp.issue('new@example.invalid','n4'),null::jsonb,'five codes a day per address');

-- 메일 서버가 거절하면 한도를 돌려주고 코드를 막는다
select ok(pg_temp.issue('bounce@example.invalid','b1') is not null,'bounce fixture code issued');
select public.release_install_mail((select receipt from private.signup_login_codes where email_hash=private.signup_email_hash('bounce@example.invalid')));
select is(pg_temp.verify('bounce@example.invalid','b1'),null::jsonb,'released code cannot be used');
-- n1, n3, b1 세 통을 보냈고 b1을 돌려받았다.
select is((select used from private.signup_code_quota),2,'released signup mail is refunded');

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

-- 새 주소 하루 40통
update private.signup_code_quota set used=40;
select is(pg_temp.issue('late@example.invalid','l1'),null::jsonb,'new-address codes stop at 40 a day');

-- 정리
update private.signup_login_codes set day=day-2;
select private.cleanup_daily();
select is((select count(*) from private.signup_login_codes),0::bigint,'old signup challenges are removed daily');
select * from finish();
rollback;
