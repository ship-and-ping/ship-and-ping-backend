-- T146: ai_cron_overlap.sql ⓪은 dblink로 준비 데이터를 커밋한다. 그 파일이 중간 오류로 끊기면 끝의 정리가 돌지 않아
-- queued job이 남고, 뒤에 도는 AI 시험(ai_retry_later.sql 이후)의 claim_ai_job이 그 job을 먼저 잡아 연쇄로 실패한다.
-- pg_prove는 파일 이름 순서로 돌고 한 파일이 실패해도 다음 파일을 돈다. 이 파일은 이름상 ai_cron_overlap.sql 바로 뒤에 돌아
-- 그 파일이 어디서 끊겼든 같은 준비 데이터를 지운다. 정상으로 끝났다면 지울 것이 없다.
-- 지우기는 begin 밖에서 해 커밋한다(아래 시험 트랜잭션은 rollback이라 그 안에서 지우면 되살아난다).
delete from auth.users where id='00000000-0000-4000-a000-00000000a145';

begin;
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select plan(2);
select is((select count(*) from public.apps where owner_id='00000000-0000-4000-a000-00000000a145'::uuid),0::bigint,
 'no app left from the two-session check');
select is((select count(*) from private.ai_jobs where app_id='00000000-0000-4000-a000-00000000a145'::uuid),0::bigint,
 'no job left for later claims to pick up');
select * from finish();
rollback;
