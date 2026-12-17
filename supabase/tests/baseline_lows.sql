begin;
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();

-- T142: low findings on T135, T137 and T140.
insert into auth.users(id) select ('00000000-0000-0000-0000-00000001420'||n)::uuid from generate_series(1,4) n;
insert into apps(owner_id,name) select ('00000000-0000-0000-0000-00000001420'||n)::uuid,a
 from unnest(array['queued','deep','star','floor']) with ordinality t(a,n);
insert into app_versions(app_id,version) select id,'v1' from apps;

create function pg_temp.at(age interval) returns timestamptz language sql as $$
 select date_bin('5 minutes',now(),'epoch')-age $$;
create function pg_temp.app(label text) returns uuid language sql as $$ select id from apps where name=label $$;
create function pg_temp.feature(label text) returns uuid language sql as $$
 select id from features where coalesce(route,feature_key)=label $$;
create function pg_temp.slow(label text, opened interval, closed interval) returns void language sql as $$
 insert into incidents(app_id,feature_id,kind,status,opened_at,closed_at,opened_version)
 select app_id,id,'slow','resolved',pg_temp.at(opened),pg_temp.at(closed),'v1' from features
 where coalesce(route,feature_key)=label $$;
create function pg_temp.tries(label text, n int, ms int, ended timestamptz) returns void language sql as $$
 insert into attempts(app_id,feature_id,version,attempt_id,status,started_at,ended_at,duration_ms)
 select app_id,id,'v1',gen_random_uuid(),'success',ended-ms*interval '1 ms',ended,ms
 from features cross join generate_series(1,n) where feature_key=label $$;

-- 1. T137 relearning asks for slow or failure incidents of the app opened after the baseline.
select has_index('public','incidents','incidents_app_slow_failure_opened',array['app_id','opened_at'],
 'slow and failure incidents are indexed by app and opening time');
create function pg_temp.plan(query text) returns setof text language plpgsql as $$
begin return query execute 'explain (costs off) '||query; end $$;
set local enable_seqscan=off;
select ok(exists(select from pg_temp.plan($q$select from public.incidents i
  where i.app_id='00000000-0000-0000-0000-000000000000' and i.kind in ('slow','failure')
  and i.opened_at>timestamptz '2026-12-17 00:00+00'$q$) l where l like '%incidents_app_slow_failure_opened%'),
 'the relearning check reads the partial index instead of every incident of the app');
reset enable_seqscan;

-- 2. App-wide windows (T140).
insert into features(app_id,kind,name,route,method,last_record_at)
 select pg_temp.app(a),'auto',r,r,'GET',now() from (values
  ('queued','/q1'),('queued','/q2'),('queued','/queued'),('star','/s1'),('star','/s2')) t(a,r);
insert into features(app_id,kind,name,route,method,last_record_at)
 values (pg_temp.app('star'),'auto','기타','*','*',now());
insert into features(app_id,kind,feature_key,name)
 select pg_temp.app('deep'),'deep',k,k from unnest(array['deep-a','deep-b','deep-c','deep-idle1','deep-idle2']) k;

-- The overflow feature's incident is not one more feature inside a window: with it, two of the
-- two counted features would be inside one; without it, one feature alone is never app-wide.
select pg_temp.slow('/s1','3 hours','2 hours'),pg_temp.slow('*','3 hours','2 hours');
select is_empty($$select from private.app_outage_windows(pg_temp.app('star'),now()-interval '7 days')$$,
 'the overflow feature counts neither above nor below the line');

-- Deep features count only when tried in the last seven days. 'deep' holds two features with
-- incidents, one used feature and two that nobody tried: two of three is app-wide, two of five
-- would not be.
select pg_temp.slow('deep-a','3 hours','2 hours'),pg_temp.slow('deep-b','3 hours','2 hours');
select pg_temp.tries('deep-c',30,100,now()-interval '12 hours'),
 pg_temp.tries('deep-c',10,2000,now()-interval '3 hours 20 minutes');
select results_eq($$select began,closed_at from private.app_outage_windows(pg_temp.app('deep'),now()-interval '7 days')$$,
 $$values (pg_temp.at('3 hours 30 minutes'),pg_temp.at('2 hours'))$$,
 'deep features nobody tried in seven days do not raise the bar');

-- Queue-time features: both timing bases leave out the app-wide window. Each bucket holds twice
-- as many successes as the queue-time rows, so the handler basis keeps the other half.
create function pg_temp.queued(age interval, n int, ms int, bin int) returns void language sql as $$
 insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,duration_sum_ms,hist)
 select app_id,id,'v1',pg_temp.at(age),2*n,0,0,2*n*ms,array_fill(0,array[bin-1])||array[2*n]||array_fill(0,array[16-bin])
 from features where route='/queued';
 insert into private.queue_success_5m(app_id,feature_id,version,bucket,n,sum_ms,lo,hi,hist,counts,slow_count,threshold_ms)
 select app_id,id,'v1',pg_temp.at(age),n,n*ms,ms,ms,array_fill(0,array[bin-1])||array[n]||array_fill(0,array[16-bin]),
  jsonb_build_object(ms::text,n),0,5000
 from features where route='/queued' $$;
select pg_temp.queued('1 day',25,200,3),pg_temp.queued('1 day 5 minutes',5,500,5),
 pg_temp.queued('3 hours 20 minutes',10,2000,9);
select pg_temp.slow('/q1','3 hours','2 hours'),pg_temp.slow('/q2','3 hours','2 hours');

select private.refresh_baselines();

select results_eq($$select inclusive,n,p50,p95 from private.latency_baselines
  where feature_id=pg_temp.feature('/queued') order by inclusive$$,
 $$values (false,30::bigint,200,500),(true,30::bigint,200,500)$$,
 'both learned timing bases of a queue-time feature leave out the app-wide window');
select results_eq($$select sample_count,p50_ms,p95_ms from baselines where feature_id=pg_temp.feature('/queued')$$,
 'select 30,200,500','the stored usual timing follows the queue-inclusive basis');
select results_eq($$select b.basis,p.n,p.p50,p.p95 from unnest(array['handler','inclusive']) b(basis)
  cross join lateral private.provisional_baseline(pg_temp.feature('/queued'),b.basis) p$$,
 $$values ('handler',30::bigint,200,500),('inclusive',30::bigint,200,500)$$,
 'the provisional baseline of both timing bases leaves out the app-wide window');
select results_eq($$select sample_count,p50_ms,p95_ms from baselines where feature_id=pg_temp.feature('deep-c')$$,
 'select 30,100,100','deep attempts inside the app-wide window stay out of the learned baseline');
select results_eq($$select n,p50,p95 from private.provisional_baseline(pg_temp.feature('deep-c'),'deep')$$,
 'select 30::bigint,100,100','deep attempts inside the app-wide window stay out of the provisional baseline');

-- 3. T135 floor: least(usual + 500 ms, greatest(200 ms, ten times usual)). A usual 5 ms feature
-- opens at 200 ms and recovers at 199 ms on every path, not only base_signals_for.
insert into features(app_id,kind,feature_key,name)
 select pg_temp.app('floor'),'deep',k,k from unnest(array['prov199','prov200','onset']) k;
insert into features(app_id,kind,name,route,method,last_record_at)
 select pg_temp.app('floor'),'auto',r,r,'GET',now()
 from unnest(array['/ext199','/ext200','/q199','/q200','/rec199','/rec200']) r;

-- Provisional rule: twenty earlier successes at 5 ms, six recent ones at 199 or 200 ms.
select pg_temp.tries(k,20,5,now()-interval '1 day'),pg_temp.tries(k,6,ms,now()-interval '2 minutes')
 from (values ('prov199',199),('prov200',200)) t(k,ms);
select results_eq($$select f.feature_key,s.breached,case when s.breached then s.metric->>'slow_rule' end
  from private.evaluation_signals s join features f on f.id=s.feature_id
  where s.kind='slow' and f.feature_key in ('prov199','prov200') order by 1$$,
 $$values ('prov199',false,null),('prov200',true,'provisional')$$,
 'the provisional rule enters and opens at 200 ms over a 5 ms provisional median, not at 199 ms');

-- External probes: thirty earlier probes at 5 ms, five recent ones at 199 or 200 ms.
insert into private.external_results(attempt_id,app_id,feature_id,external_probe_id,ended_at,status,duration_ms)
 select gen_random_uuid(),f.app_id,f.id,f.id,t.at,'success',t.ms from features f
 cross join lateral (select now()-interval '12 hours'-n*interval '1 minute',5 from generate_series(1,30) n
  union all select now()-n*interval '1 minute',case f.route when '/ext199' then 199 else 200 end
  from generate_series(1,5) n) t(at,ms)
 where f.route in ('/ext199','/ext200');
select results_eq($$select f.route,s.breached,s.metric->>'slow_rule' from features f
  cross join lateral private.external_signals_for(f.app_id) s
  where s.feature_id=f.id and s.kind='slow' and f.route like '/ext%' order by 1$$,
 $$values ('/ext199',false,'absolute'),('/ext200',true,'relative')$$,
 'external probes open at 200 ms over a usual 5 ms');

-- External recovery: five healthy probes over five minutes must stay at 199 ms or less.
insert into private.external_results(attempt_id,app_id,feature_id,external_probe_id,ended_at,status,duration_ms)
 select gen_random_uuid(),f.app_id,f.id,f.id,now()-n*interval '2 minutes','success',
  case f.route when '/rec199' then 199 else 200 end
 from features f cross join generate_series(0,4) n where f.route in ('/rec199','/rec200');
select results_eq($$select f.route,private.external_recovered(jsonb_populate_record(null::public.incidents,
   jsonb_build_object('app_id',f.app_id,'feature_id',f.id,'kind','slow','opened_at',now()-interval '10 minutes',
    'metric_at_open',jsonb_build_object('source','external','slow_rule','relative','baseline_p50',5,
     'baseline_p95',8,'threshold',5000,'external_probe',jsonb_build_object('affected',jsonb_build_array(f.id))))))
  from features f where f.route like '/rec%' order by 1$$,
 $$values ('/rec199',true),('/rec200',false)$$,
 'an external probe recovers at 199 ms and stays open at 200 ms over a usual 5 ms');

-- Queue-time features: six recent successes at 199 or 200 ms over a learned 5 ms median.
insert into stats_5m(app_id,feature_id,version,bucket,total,failures,client_errors,duration_sum_ms,hist)
 select app_id,id,'v1',pg_temp.at('0'),6,0,0,6*t.ms,array_fill(0,array[2])||array[6]||array_fill(0,array[13])
 from features join (values ('/q199',199),('/q200',200)) t(r,ms) on route=t.r;
insert into private.queue_success_5m(app_id,feature_id,version,bucket,n,sum_ms,lo,hi,hist,counts,slow_count,threshold_ms)
 select app_id,id,'v1',pg_temp.at('0'),6,6*t.ms,t.ms,t.ms,array_fill(0,array[2])||array[6]||array_fill(0,array[13]),
  jsonb_build_object(t.ms::text,6),0,5000
 from features join (values ('/q199',199),('/q200',200)) t(r,ms) on route=t.r;
insert into private.latency_baselines(feature_id,inclusive,n,lo,hi,p50,p90,p95,first_at,computed_at,next_check_at)
 select id,true,30,5,8,5,8,8,now()-interval '1 day',now(),now()+interval '6 hours'
 from features where route in ('/q199','/q200');
select results_eq($$select f.route,s.breached from features f cross join lateral private.method_signals_for(f.app_id) s
  where s.feature_id=f.id and f.route in ('/q199','/q200') order by 1$$,
 $$values ('/q199',false),('/q200',true)$$,
 'queue-time features open at 200 ms over a usual 5 ms');

-- Onset: the first bucket whose median passes the same floor, not merely the usual p95.
select pg_temp.tries('onset',5,199,pg_temp.at('22 minutes')),pg_temp.tries('onset',5,200,pg_temp.at('12 minutes'));
select is(private.first_slow_bucket_with_baseline(jsonb_populate_record(null::public.incidents,
  jsonb_build_object('app_id',f.app_id,'feature_id',f.id,'kind','slow','opened_at',pg_temp.at('0'),
   'metric_at_open',jsonb_build_object('window',30,'total',10,'slow',0,'p50',200,'threshold',5000,
    'baseline_p50',5,'baseline_p95',8)))),pg_temp.at('15 minutes'),
 'the slow onset is the first bucket at 200 ms; the earlier 199 ms bucket is above p95 but under the floor')
from features f where f.feature_key='onset';

select * from finish();
rollback;
