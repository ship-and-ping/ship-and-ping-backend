begin;
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();
create temp table owners as select n,gen_random_uuid() id from generate_series(1,50) n;
insert into auth.users(id) select id from owners;
insert into apps(id,owner_id,name,created_at) select id,id,'rotation',now() from owners where n<=30;
create temp table turns(turn int, app uuid,unique(turn,app));
insert into turns select 1,app::uuid from jsonb_array_elements_text(claim_evaluation_apps(999)) app;
select is((select count(*) from turns),23::bigint,'database enforces the app cap');
select is(claim_evaluation_apps(23),'[]'::jsonb,'duplicate tick cannot allocate another page');
-- Advance the stored dispatch history, keeping real RPC selection and locks.
update private.evaluation_turns set dispatched_at=dispatched_at-interval '1 minute';
update apps set created_at=created_at-interval '1 minute';
insert into turns select 2,app::uuid from jsonb_array_elements_text(claim_evaluation_apps(23)) app;
select is((select count(distinct app) from turns),30::bigint,'all thirty apps selected in two ticks');
insert into apps(id,owner_id,name) select id,id,'rotation' from owners where n>30;
truncate turns;
do $$begin for tick in 1..3 loop
 update private.evaluation_turns set dispatched_at=dispatched_at-interval '1 minute';
 update apps set created_at=created_at-interval '1 minute';
 insert into turns select tick,app::uuid from jsonb_array_elements_text(claim_evaluation_apps(23)) app;
end loop; end$$;
select is((select count(distinct app) from turns),50::bigint,'all fifty apps selected in three ticks');
select ok(not has_function_privilege('authenticated','public.claim_evaluation_apps(integer)','execute'),'member cannot advance the rotation');
insert into notifications(test_app,channel,event,ok,sent_at,digest)
 select id,'email','test',null,null,true from owners where n<=18;
create temp table receipt(turn int,id uuid primary key,token uuid);
do $$begin for tick in 1..3 loop
 insert into receipt select tick,id,claim_token from claim_notifications(6);
 perform complete_notification(id,token,true,null) from receipt where turn=tick;
end loop; end$$;
select is((select count(*) from receipt),18::bigint,'every pending mail was leased exactly once in three calls');
select is((select count(*) from notifications where ok and sent_at is not null),18::bigint,'every delivery result persisted');
select * from finish();
rollback;
