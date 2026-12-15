-- T135: the relative slow rule opens at least(usual median + 500 ms, greatest(200 ms, ten times
-- the usual median)): crossing either the old or the new line opens. Fast features open earlier,
-- features usually at 56 ms or more open exactly as before. The other guards stay: five successes
-- in the window and a recent median above the usual p95.
begin;
create extension if not exists pgtap with schema extensions;
set search_path=public,extensions;
select no_plan();

select is(private.slow_floor_ms(5),200::bigint,'a 5 ms feature needs at least 200 ms (new line)');
select is(private.slow_floor_ms(50),500::bigint,'a 50 ms feature needs ten times, 500 ms (new line)');
select is(private.slow_floor_ms(100),600::bigint,'a 100 ms feature keeps the old +500 ms line, 600 ms');
select is(private.slow_floor_ms(200),700::bigint,'a 200 ms feature keeps the old +500 ms line, 700 ms');
select is(private.slow_floor_ms(1000),1500::bigint,'a 1,000 ms feature keeps the old +500 ms line, 1,500 ms');
select is(private.slow_floor_ms(20.01),201::bigint,'a fractional usual median rounds the floor up');
select is(private.slow_floor_ms(null),null::bigint,'no usual median, no floor (the rule stays closed)');

insert into auth.users(id) values ('00000000-0000-0000-0000-000000000135');
insert into apps(owner_id,name) select id,'T135' from auth.users;
insert into app_versions(app_id,version) select id,'v1' from apps;
insert into features(app_id,kind,feature_key,name)
 select id,'deep',label,label from apps cross join unnest(array['tiny','mid','old','big','wobbly']) label;
insert into baselines(feature_id,sample_count,p50_ms,p95_ms)
 select id,30,case name when 'mid' then 100 when 'old' then 200 when 'big' then 1000 else 5 end,
  case name when 'mid' then 150 when 'old' then 400 when 'big' then 1200 when 'wobbly' then 300 else 8 end from features;

create function pg_temp.samples(label text, n int, ms int) returns void language sql as $$
 insert into attempts(app_id,feature_id,version,attempt_id,status,started_at,ended_at,duration_ms)
 select app_id,id,'v1',gen_random_uuid(),'success',now()-interval '2 minutes'-ms*interval '1 ms',now()-interval '2 minutes',ms
 from features cross join generate_series(1,n) where name=label
$$;
create function pg_temp.reset(label text, ms int) returns void language sql as $$
 update attempts set duration_ms=ms where feature_id=(select id from features where name=label)
$$;
create temp view speeds as select name,breached,metric->>'slow_rule' rule from private.evaluation_signals s
 join features f on s.feature_id=f.id where s.kind='slow';

-- Guards against a short wobble of a fast feature stay as they were (an app holds five features,
-- so 'tiny' carries this check before its own cases).
select pg_temp.samples('tiny',4,300);
select is((select breached from speeds where name='tiny'),false,'four slow successes are not enough (five needed)');
select pg_temp.samples('tiny',1,300);
select is((select breached from speeds where name='tiny'),true,'the fifth slow success opens');

-- T114 trial 4 ④: about 5 ms usually, 205~330 ms during the leak.
select pg_temp.reset('tiny',150);
select is((select breached from speeds where name='tiny'),false,'5 ms to 150 ms stays closed (under 200 ms)');
select pg_temp.reset('tiny',250);
select results_eq($$select breached,rule from speeds where name='tiny'$$,$$values (true,'relative')$$,
 '5 ms to 250 ms opens by the new line (the old rule needed 505 ms)');

-- Slower features keep the old line: they never open later than before.
select pg_temp.samples('mid',10,550);
select is((select breached from speeds where name='mid'),false,'100 ms to 550 ms stays closed (under 600 ms)');
select pg_temp.reset('mid',650);
select is((select breached from speeds where name='mid'),true,'100 ms to 650 ms opens by the old line (ten times would be 1,000 ms)');

select pg_temp.samples('old',10,650);
select is((select breached from speeds where name='old'),false,'200 ms to 650 ms stays closed (under 700 ms)');
select pg_temp.reset('old',750);
select is((select breached from speeds where name='old'),true,'200 ms to 750 ms opens by the old line');

select pg_temp.samples('big',10,1400);
select is((select breached from speeds where name='big'),false,'1,000 ms to 1,400 ms stays closed (under 1,500 ms)');
select pg_temp.reset('big',1600);
select is((select breached from speeds where name='big'),true,'1,000 ms to 1,600 ms opens by the old line');

select pg_temp.samples('wobbly',10,250);
select is((select breached from speeds where name='wobbly'),false,'a recent median under the usual p95 stays closed even above 200 ms');

-- Recovery mirrors the opening rule: a result counts as healthy one millisecond below the floor.
insert into incidents(app_id,feature_id,kind,status,opened_at,opened_version,metric_at_open)
 select f.app_id,f.id,'slow','open',now()-interval '10 minutes','v1',
  jsonb_build_object('slow_rule','relative','baseline_p50',b.p50_ms,'baseline_p95',b.p95_ms,'threshold',f.slow_threshold_ms)
 from features f join baselines b on b.feature_id=f.id where f.name in ('tiny','mid');
insert into app_versions(app_id,version) select id,'v2' from apps;
insert into private.latest_results select app_id,id,'v2',now(),n,ms,true from features
 cross join (values (1,199),(2,200),(3,150),(4,199)) t(n,ms) where name='tiny';
insert into private.latest_results select app_id,id,'v2',now(),n,ms,true from features
 cross join (values (1,599),(2,600),(3,550),(4,599)) t(n,ms) where name='mid';
select results_eq($$select p.consecutive_successes from incidents i cross join lateral private.verification_progress(i) p
 where i.feature_id=(select id from features where name='tiny')$$,$$values (2)$$,
 '199 ms counts as recovered, 200 ms (the new opening line) breaks the streak');
select results_eq($$select p.consecutive_successes from incidents i cross join lateral private.verification_progress(i) p
 where i.feature_id=(select id from features where name='mid')$$,$$values (2)$$,
 '599 ms counts as recovered, 600 ms (the old opening line) breaks the streak');

select * from finish();
rollback;
