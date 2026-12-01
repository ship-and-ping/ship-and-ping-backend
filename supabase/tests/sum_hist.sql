begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(8);
-- 16칸(옛 묶음)과 30칸(새 묶음)이 섞여도 add_hist와 같은 결과다.
select is((select private.sum_hists(jsonb_agg(h)) from (values
            (array_fill(1,array[16])), (array_fill(2,array[30])), (array_fill(3,array[30]))) hist(h)),
          private.add_hist(private.add_hist(array_fill(1,array[16]),array_fill(2,array[30])),array_fill(3,array[30])),
          'mixed 16 and 30 bucket histograms fold through add_hist');
select is((select private.sum_hists(jsonb_agg(h)) from (values (array_fill(1,array[16])), (array_fill(2,array[16]))) hist(h)),
          array_fill(3,array[16]), 'sum all sixteen histogram buckets');
select is((select private.sum_hists(jsonb_agg(h)) from (values (array_fill(1,array[16])), (null::integer[])) hist(h)),
          array_fill(1,array[16]), 'null histograms are skipped like the former aggregate');
select is((select private.sum_hists(jsonb_agg(h)) from (values (null::integer[]), (null::integer[])) hist(h)),
          null::integer[], 'no histogram yields null');
select is((select private.sum_hists(jsonb_agg(h)) from (select array_fill(1,array[16]) h where false) none),
          null::integer[], 'no rows yield null');
select ok(to_regprocedure('private.sum_hist(integer[])') is null, 'aggregate without a search_path is gone');
select ok((select 'search_path=""' = any(proconfig) from pg_proc where oid='private.sum_hists(jsonb)'::regprocedure)
          and (select 'search_path=""' = any(proconfig) from pg_proc where oid='private.add_hist(integer[],integer[])'::regprocedure),
          'histogram functions have empty search_path');
-- Supabase 점검(0011)과 같은 기준: 우리 스키마의 모든 함수는 search_path를 고정한다.
select is_empty($$
 select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 left join pg_depend d on d.objid=p.oid and d.deptype='e'
 where n.nspname in ('public','private') and d.objid is null
  and not exists(select from unnest(coalesce(p.proconfig,'{}')) c where c like 'search_path=%')
$$, 'every public and private function pins search_path');
select * from finish();
rollback;
