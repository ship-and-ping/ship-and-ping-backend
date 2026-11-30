create table public.external_probes (
 id uuid primary key default gen_random_uuid(),
 app_id uuid not null references public.apps on delete cascade,
 feature_id uuid not null,
 foreign key(app_id,feature_id) references public.features(app_id,id) on delete cascade,
 url text not null check (length(url)<=256 and url ~ '^https://([a-z0-9-]+\.)+[a-z]{2,63}(:443)?(/[A-Za-z0-9/_~.-]*)?$'
   and url !~ '\.(local|internal|localhost|test|invalid|onion|arpa)(:|/|$)'),
 token uuid not null default gen_random_uuid(),
 timeout_ms integer not null default 10000 check(timeout_ms between 1000 and 10000),
 verified boolean not null default false,
 next_at timestamptz not null default now(),
 created_at timestamptz not null default now(),
 proof_due timestamptz not null default now(),
 proof_failures integer not null default 0,
 disabled boolean not null default false,
 lease uuid, lease_proof boolean,
 unique(app_id,url)
);
create index on public.external_probes(next_at,id);
alter table public.external_probes enable row level security;
revoke all on public.external_probes from public,anon,authenticated;
grant select(id,app_id,feature_id,url,token,verified,disabled,timeout_ms),delete on public.external_probes to authenticated;
create policy owner_probes on public.external_probes to authenticated using
 (exists(select from public.apps a where a.id=app_id and a.owner_id=auth.uid()));

create function public.register_external_probe(target_app uuid,target_feature uuid,address text) returns uuid
language plpgsql security definer set search_path='' as $$
declare new_id uuid;
begin
 perform 1 from public.apps where id=target_app and owner_id=auth.uid() for update;
 if not found then raise exception 'unknown app'; end if;
 if (select count(*) from public.external_probes where app_id=target_app)>=3 then raise exception 'probe limit'; end if;
 perform 1 from public.features where app_id=target_app and id=target_feature and kind='deep';
 if not found then raise exception 'unknown deep feature'; end if;
 insert into public.external_probes(app_id,feature_id,url) values(target_app,target_feature,address) returning id into new_id;
 return new_id;
end $$;
revoke all on function public.register_external_probe(uuid,uuid,text) from public,anon;
grant execute on function public.register_external_probe(uuid,uuid,text) to authenticated;

create table private.external_results (
 attempt_id uuid primary key,
 app_id uuid not null,
 feature_id uuid not null,
 foreign key(app_id,feature_id) references public.features(app_id,id) on delete cascade,
 external_probe_id uuid not null,
 ended_at timestamptz not null default now(),
 status text not null check(status in ('failure','success')),
 duration_ms integer not null,
 error_kind text,
 version text check(version collate "C" ~ '^[A-Za-z0-9._+-]{1,64}$')
);
revoke all on private.external_results from public,anon,authenticated,service_role;
create index on private.external_results(ended_at);
create index on private.external_results(app_id,feature_id,ended_at);
alter table public.incidents alter column opened_version drop not null;
create function public.claim_external_probes() returns table(id uuid,url text,token uuid,verified boolean,timeout_ms integer,lease uuid)
language plpgsql security definer set search_path='' as $$
begin
 delete from private.external_results a where a.ended_at<now()-interval '1 day';
 update public.external_probes p set disabled=true,lease=null
 where not p.verified and not disabled and created_at<=now()-interval '7 days';
 -- Ownership checks get one slot per app and at most four of the twelve slots.
 return query with proof as (
  select distinct on (p.app_id) p.id,p.next_at,p.app_id from public.external_probes p
  where not p.disabled and p.next_at<=now() and p.proof_due<=now()
  order by p.app_id,p.next_at,p.id
 ), candidates as (
  (select proof.id,proof.next_at from proof order by proof.next_at,proof.id limit 4)
  union all
  select p.id,p.next_at from public.external_probes p where p.verified and not p.disabled
   and p.next_at<=now() and p.proof_due>now()
 ), due as (
  select p.id from candidates c join public.external_probes p on p.id=c.id
  order by c.next_at,c.id limit 12 for update of p skip locked
 ) update public.external_probes p set lease=gen_random_uuid(),
 lease_proof=p.proof_due<=now(),next_at=date_trunc('minute',now())+interval '1 minute'
 from due where p.id=due.id returning p.id,p.url,p.token,not p.lease_proof,p.timeout_ms,p.lease;
end $$;

create function public.finish_external_probes(results jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare r record; job public.external_probes; elapsed integer; retry_at timestamptz;
begin
 for r in select * from jsonb_to_recordset(results) as x(id uuid,lease uuid,result text,ms int,version text,error_kind text) loop
  update public.external_probes p set lease=null where p.id=r.id and p.lease=r.lease and not p.disabled
   returning p.* into job;
  if not found then continue; end if;
  if job.lease_proof then
   if r.result='verified' then
    update public.external_probes set verified=true,proof_failures=0,proof_due=now()+interval '24 hours' where id=job.id;
   else
    retry_at := case when job.verified then now()+interval '24 hours'
      when now()<job.created_at+interval '1 hour' then now()+interval '5 minutes'
      else now()+interval '6 hours' end;
    update public.external_probes set proof_failures=proof_failures+1,proof_due=retry_at,
     disabled=verified and proof_failures>=2,verified=verified and proof_failures<2,
     next_at=case when verified then next_at else retry_at end where id=job.id;
   end if;
   continue;
  end if;
  if not job.verified or r.result not in ('failure','timeout','success') then continue; end if;
  elapsed := least(job.timeout_ms,greatest(r.ms,0));
  insert into private.external_results(app_id,feature_id,version,attempt_id,status,error_kind,duration_ms,external_probe_id)
   values(job.app_id,job.feature_id,case when r.version collate "C" ~ '^[A-Za-z0-9._+-]{1,64}$' then r.version end,r.lease,
    case when r.result='success' then 'success' else 'failure' end,
    case when r.result='timeout' then 'timeout' when r.result='failure' and r.error_kind in ('http','dns','tls','connect','connection_refused') then r.error_kind end,
    elapsed,job.id);
 end loop;
end $$;
revoke all on function public.claim_external_probes(), public.finish_external_probes(jsonb) from public,anon,authenticated;
grant execute on function public.claim_external_probes(), public.finish_external_probes(jsonb) to service_role;

-- Preserve server-only request histograms even when browser samples share a stats bucket.
alter table public.feature_timing_5m add column server_hist integer[];
alter function public.ingest_batch(text,jsonb) rename to ingest_before_external_probes;
alter function public.ingest_before_external_probes(text,jsonb) set schema private;
revoke all on function private.ingest_before_external_probes(text,jsonb) from public,anon,authenticated,service_role;
create function public.ingest_batch(app_key_hash text,payload jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare k public.app_keys := private.lock_key(app_key_hash);
 duplicate boolean := exists(select from public.ingest_batches where app_id=k.app_id and batch_id=(payload->>'batch_id')::uuid);
 result jsonb := private.ingest_before_external_probes(app_key_hash,payload);
 item jsonb; h integer[]; fid uuid;
begin
 if duplicate or k.kind<>'srv' or payload->>'platform' is distinct from 'server' then return result; end if;
 for item in select value from jsonb_array_elements(payload->'stats') loop
  select array_agg(n::int order by ord) into h from jsonb_array_elements_text(coalesce(item->'hist_30',item->'hist')) with ordinality b(n,ord);
  select f.id into fid from public.features f where f.app_id=k.app_id and f.method='GET'
   and f.method=item->>'method' and f.route=item->>'route' and exists(
    select from public.external_probes p where p.app_id=f.app_id and p.verified
     and f.route=coalesce(nullif(regexp_replace(p.url,'^https://[^/]+',''),''),'/'));
  if fid is null then continue; end if;
  insert into public.feature_timing_5m as t(app_id,feature_id,version,bucket,db_ms_sum,db_ms_count,external_ms_sum,external_ms_count,server_hist)
   select s.app_id,s.feature_id,s.version,s.bucket,0,0,0,0,h from public.stats_5m s
   where s.app_id=k.app_id and s.feature_id=fid and s.version=trim(payload->>'app_version') and s.bucket=(item->>'bucket')::timestamptz
   on conflict(app_id,feature_id,version,bucket) do update set server_hist=coalesce(private.add_hist(t.server_hist,excluded.server_hist),excluded.server_hist);
 end loop;
 return result;
end $$;
revoke all on function public.ingest_batch(text,jsonb) from public,anon,authenticated;
grant execute on function public.ingest_batch(text,jsonb) to service_role;

create function private.snapshot_external_probe() returns trigger language plpgsql set search_path='' as $$
declare evidence jsonb;
begin
 select jsonb_build_object('total',count(*),
  'timeouts',count(*) filter(where error_kind='timeout'),
  'outside_ms',percentile_disc(0.5) within group(order by duration_ms),
  'server_ms',(select private.hist_percentile(private.sum_hist(t.server_hist),0.5) from public.feature_timing_5m t
   where t.app_id=new.app_id and t.server_hist is not null and (t.feature_id=new.feature_id or exists(
    select from public.external_probes p join public.features f on f.app_id=p.app_id and f.kind='auto' and f.method='GET'
     and f.route=coalesce(nullif(regexp_replace(p.url,'^https://[^/]+',''),''),'/')
    where p.feature_id=new.feature_id and f.id=t.feature_id)) and t.bucket between new.opened_at-interval '30 minutes' and new.opened_at))
 into evidence from private.external_results where feature_id=new.feature_id and ended_at between new.opened_at-interval '30 minutes' and new.opened_at
 having count(*)>0;
 evidence:=evidence||jsonb_build_object('affected',coalesce((
   select jsonb_agg(distinct a.external_probe_id) from private.external_results a where a.feature_id=new.feature_id
    and (a.status='failure' and new.kind='failure' or a.status='success' and new.kind='slow' and a.duration_ms>case
      when new.metric_at_open->>'slow_rule'='relative' then least((new.metric_at_open->>'threshold')::int,
       greatest((new.metric_at_open->>'baseline_p95')::int,(new.metric_at_open->>'baseline_p50')::int+499))
      else (new.metric_at_open->>'threshold')::int end)
    and a.ended_at between new.opened_at-(new.metric_at_open->>'window')::int*interval '1 minute' and new.opened_at
    and not exists(select from public.incidents i where i.feature_id=a.feature_id and i.kind=new.kind
     and i.metric_at_open->>'source'='external' and i.closed_at>=a.ended_at)), '[]'::jsonb));
 if evidence is not null then new.metric_at_open:=new.metric_at_open||jsonb_build_object('external_probe',evidence); end if;
 return new;
end $$;
create trigger snapshot_external_probe before insert on public.incidents for each row when(new.metric_at_open->>'source'='external')
 execute function private.snapshot_external_probe();

create function private.external_recovered(issue public.incidents) returns boolean
language sql stable set search_path='' as $$
 with affected as (
  select value::uuid external_probe_id from jsonb_array_elements_text(case when jsonb_typeof(issue.metric_at_open->'external_probe'->'affected')='array'
   then issue.metric_at_open->'external_probe'->'affected' else '[]'::jsonb end)
  ), healthy as (
  select a.*,a.status='success' and (issue.kind<>'slow' or a.duration_ms<=least(
   (issue.metric_at_open->>'threshold')::int,
   case when issue.metric_at_open->>'slow_rule'='relative' then least((issue.metric_at_open->>'baseline_p95')::int+500,
    greatest((issue.metric_at_open->>'baseline_p95')::int,(issue.metric_at_open->>'baseline_p50')::int+499)) end)) as ok
  from private.external_results a where a.feature_id=issue.feature_id and a.ended_at>issue.opened_at
 ), streaks as (
  select a.external_probe_id,count(*) as n,max(a.ended_at)-min(a.ended_at) as span
  from healthy a where a.ok and not exists(select from healthy b where b.external_probe_id=a.external_probe_id
    and not b.ok and b.ended_at>=a.ended_at)
  group by a.external_probe_id
 )
 select exists(select from affected) and not exists(select from affected f where not exists(
  select from streaks s where s.external_probe_id=f.external_probe_id and s.n>=5 and s.span>=interval '5 minutes'))
$$;

-- Keep client aggregation, baseline refresh, failure queues and verification on
-- their original input. External windows read only completed probe results.
create function private.external_signals_for(target_app uuid) returns table(app_id uuid,feature_id uuid,kind text,
 breached boolean,severity numeric,metric jsonb,version text,latest timestamptz)
language sql stable set search_path='' as $$
 with recent as materialized (
  select r.*, f.slow_threshold_ms from private.external_results r
  join public.features f on f.id=r.feature_id
  where r.app_id=target_app and r.ended_at between now()-interval '30 minutes' and now()
 ), windows(kind,minutes) as (values ('failure',30),('slow',10),('slow',30)), samples as (
  select r.*,w.kind,w.minutes,
   count(*) filter(where status='failure') over last_three=3 as streak
  from recent r cross join windows w
  where r.ended_at>=now()-w.minutes*interval '1 minute' and not exists(
   select from public.incidents i where i.feature_id=r.feature_id and i.kind=w.kind
    and i.closed_at>=r.ended_at and i.metric_at_open->>'source'='external')
  window last_three as (partition by r.feature_id,w.kind,w.minutes order by r.ended_at,r.attempt_id rows between 2 preceding and current row)
 ), totals as (
  select s.feature_id,s.kind,s.minutes,s.slow_threshold_ms,count(*) n,count(*) filter(where status='failure') failures,
   bool_or(streak) consecutive,count(*) filter(where status='success' and duration_ms>slow_threshold_ms) slow,
   percentile_cont(0.5) within group(order by duration_ms) filter(where status='success') p50,
   (array_agg(s.version order by ended_at desc,attempt_id desc))[1] version,max(ended_at) latest
  from samples s group by s.feature_id,s.kind,s.minutes,s.slow_threshold_ms
 ), baseline as (
  select r.feature_id,percentile_cont(array[0.5,0.95]) within group(order by duration_ms) q
  from private.external_results r where r.app_id=target_app and status='success'
   and ended_at between now()-interval '1 day' and now()-interval '10 minutes'
   and not exists(select from public.incidents i where i.feature_id=r.feature_id and i.metric_at_open->>'source'='external'
     and r.ended_at>=i.opened_at and (i.closed_at is null or r.ended_at<i.closed_at))
  group by r.feature_id having count(*)>=30
 ), rules as (
  select t.*,round(b.q[1])::int baseline_p50,round(b.q[2])::int baseline_p95,
   t.minutes=10 and t.n-t.failures>=5 and t.slow*2>=t.n-t.failures cap,
   t.n-t.failures>=5 and t.p50>round(b.q[2]) and t.p50>=round(b.q[1])+500 relative
  from totals t left join baseline b using(feature_id)
 ), chosen as (
  select distinct on (r.feature_id,r.kind) r.* from rules r
  where r.kind='failure' or r.minutes=10 or r.baseline_p95 is not null
  order by r.feature_id,r.kind,(r.minutes=10 and (r.cap or r.n-r.failures>=10)) desc,r.minutes desc
 )
 select target_app,r.feature_id,r.kind,
  case when r.kind='failure' then r.consecutive or (r.n>=5 and r.failures*5>=r.n) else r.cap or coalesce(r.relative,false) end,
  case when r.kind='failure' then r.failures::numeric/r.n else r.p50::numeric/nullif(coalesce(r.baseline_p50,r.slow_threshold_ms),0) end,
  jsonb_build_object('source','external','window',r.minutes) || case when r.kind='failure' then
   jsonb_build_object('total',r.n,'failures',r.failures,'consecutive',r.consecutive)
   else jsonb_build_object('total',r.n-r.failures,'p50',r.p50,'slow',r.slow,'threshold',r.slow_threshold_ms,
    'timing_basis','deep','baseline',r.baseline_p50,'baseline_p50',r.baseline_p50,'baseline_p95',r.baseline_p95,
    'slow_rule',case when r.relative then 'relative' else 'absolute' end) end,r.version,r.latest
 from chosen r
$$;

alter function private.signals_for(uuid) rename to signals_before_probes;
create function private.signals_for(target_app uuid) returns table(app_id uuid,feature_id uuid,kind text,
 breached boolean,severity numeric,metric jsonb,version text,latest timestamptz)
language sql stable set search_path='' as $$
 with candidates as (
  select s.app_id,s.feature_id,s.kind,s.breached,s.severity,coalesce(s.metric,'{}'::jsonb)||'{"source":"client"}'::jsonb metric,s.version,s.latest
  from private.signals_before_probes(target_app) s
  union all select * from private.external_signals_for(target_app)
  union all
  select i.app_id,i.feature_id,i.kind,false,null,'{"source":"external"}'::jsonb,null,null
  from public.incidents i where i.app_id=target_app and i.status='open' and i.metric_at_open->>'source'='external'
 )
 select distinct on (s.feature_id,s.kind) s.* from candidates s
 left join public.incidents i on i.feature_id=s.feature_id and i.kind=s.kind and i.status='open'
 where (i.id is null and (s.metric->>'source'='client' or s.breached)) or (i.id is not null and coalesce(i.metric_at_open->>'source','client')=s.metric->>'source')
 order by s.feature_id,s.kind,s.breached desc nulls last,s.latest desc nulls last,s.metric->>'source'
$$;
create or replace view private.evaluation_signals as
 select s.* from public.apps a cross join lateral private.signals_for(a.id) s;

-- Version-based verification readers must not report client progress on a probe incident.
alter function private.verification_progress(public.incidents) rename to client_verification_progress;
create function private.verification_progress(issue public.incidents)
returns table(version text,consecutive_successes integer,latest_duration_ms integer,latest_success boolean)
language sql stable set search_path='' as $$
 select p.* from private.client_verification_progress(issue) p where issue.metric_at_open->>'source' is distinct from 'external'
$$;
revoke all on function private.verification_progress(public.incidents) from public,anon,authenticated,service_role;
revoke all on function private.external_signals_for(uuid), private.signals_for(uuid), private.external_recovered(public.incidents) from public,anon,authenticated,service_role;

-- Built on the 20261129006503 definition: its stall and saturation recovery rules,
-- including the saturation exemption from the volume-quiet path, stay as they are;
-- only the external-source branches are added here.
create or replace function public.evaluate_app(target_app uuid) returns jsonb
language plpgsql security definer set search_path='' set jit=off set plan_cache_mode=force_custom_plan as $$
declare
 app_events jsonb;
 streak jsonb;
 signal record;
 issue public.incidents;
 recovered text;
 external_recovered boolean;
 opening_rpm numeric;
 current_rpm numeric;
 change text;
 comparison_severity numeric;
 metric jsonb;
 channels text[];
begin
 if target_app is null or not pg_try_advisory_xact_lock(62911006,hashtext(target_app::text)) then return '[]'; end if;
 app_events := '[]';
 update public.attempts set status='unconfirmed' where app_id=target_app and status='pending' and ended_at is null
  and started_at<=now()-interval '10 minutes';
 perform private.refresh_app_baselines(target_app);
 for signal in select s.*,i.id open_id from private.signals_for(target_app) s
  left join public.incidents i on i.feature_id=s.feature_id and i.kind=s.kind and i.status='open'
  where s.breached or i.id is not null or (s.kind='failure' and exists(
   select from private.pending_failure_results p where p.app_id=target_app and p.feature_id=s.feature_id and p.ended_at<=now()))
  order by s.feature_id,s.kind loop
  begin
  change := null;
  streak := null;
  if signal.kind='failure' and signal.metric->>'source' is distinct from 'external' then
   -- An incident or notification error rolls this feature's claim back too.
   select to_jsonb(h) into streak from private.consume_failure_streaks(target_app,signal.feature_id) h;
   if signal.open_id is null and not coalesce(signal.breached,false) and streak is null then continue; end if;
  end if;
  if signal.open_id is null and signal.kind='failure' and streak is not null then
   if not coalesce(signal.breached,false) then
    signal.metric := jsonb_build_object('source','client','total',3,'failures',3,'consecutive',true);
    signal.severity := 1;
    signal.latest := (streak->>'failure_at')::timestamptz;
    signal.version := streak->>'version';
   end if;
   signal.metric := signal.metric || jsonb_build_object('failure_at',streak->'failure_at','streak_start',streak->'first_at');
  end if;
  metric := signal.metric || jsonb_build_object('severity',signal.severity);
  if signal.open_id is null then
   if exists(select from public.incidents i where i.feature_id=signal.feature_id and i.kind=signal.kind
    and (i.dismissed_until>now() or i.closed_at>=signal.latest)) then continue; end if;
   if metric->>'source' is distinct from 'external' then
    metric := metric || jsonb_build_object('requests_per_minute',private.feature_rpm(signal.app_id,signal.feature_id));
   end if;
   insert into public.incidents(app_id,feature_id,kind,status,opened_at,opened_version,metric_at_open,metric_worst,last_notified_at)
    values(signal.app_id,signal.feature_id,signal.kind,'open',now(),signal.version,metric,metric,now()) returning * into issue;
   change := 'open';
  else
   select * into issue from public.incidents where id=signal.open_id and status='open' for update;
   if not found or issue.dismissed_until>now() then continue; end if;
   opening_rpm := (issue.metric_at_open->>'requests_per_minute')::numeric;
   if opening_rpm>=2 then
    current_rpm := private.feature_rpm(issue.app_id,issue.feature_id);
    if issue.volume_quiet_since is not null then
     if current_rpm>=opening_rpm*0.5 and issue.volume_recovered_at is null then
      update public.incidents set volume_recovered_at=now() where id=issue.id returning * into issue;
     elsif current_rpm<opening_rpm*0.5 and issue.volume_recovered_at is not null then
      update public.incidents set volume_recovered_at=null,volume_quiet_since=now() where id=issue.id returning * into issue;
     end if;
    end if;
   end if;
   external_recovered := issue.metric_at_open->>'source'='external' and private.external_recovered(issue);
   if issue.metric_at_open->>'source'='external' or issue.opened_version is null then
    recovered := null;
   elsif issue.metric_at_open ? 'stall' then
    recovered := private.flow_recovery_version(issue);
   elsif issue.metric_at_open->>'slow_rule'='saturation' then
    recovered := private.saturation_recovery_version(issue);
   else
    select p.version into recovered from private.verification_progress(issue) p where p.consecutive_successes=5;
   end if;
   if recovered is not null and not (issue.metric_at_open ? 'stall') and issue.metric_at_open->>'slow_rule' is distinct from 'saturation' and opening_rpm>=2 and current_rpm<opening_rpm*0.2 and issue.volume_quiet_since is null then
    update public.incidents set volume_quiet_since=now(),below_since=null,last_notified_at=now() where id=issue.id;
    change := 'volume_quiet';
   elsif external_recovered or recovered is not null and (issue.metric_at_open ? 'stall' or issue.metric_at_open->>'slow_rule'='saturation' or issue.volume_quiet_since is null or issue.volume_recovered_at is not null) then
    update public.incidents set status='resolved',resolved_version=recovered,
     closed_at=case when issue.metric_at_open ? 'stall' then date_trunc('second',now())-interval '90 seconds' else now() end,
     last_notified_at=now()
     where id=issue.id;
    change := 'resolved';
   elsif signal.breached then
    if issue.metric_at_open ? 'stall' then
     -- Only compare stall confidence against stall confidence, never against failure counts.
     signal.severity := case signal.metric->'stall'->>'confidence' when 'high' then 2 when 'low' then 1 else 0 end;
    elsif issue.kind='failure' and (issue.metric_at_open->>'severity')::numeric>0.5 then
     -- Express current failure count relative to its opening count on the original scale.
     signal.severity := (issue.metric_at_open->>'severity')::numeric *
      (signal.metric->>'failures')::numeric/nullif((issue.metric_at_open->>'failures')::numeric,0);
    end if;
    metric := signal.metric || jsonb_build_object('severity',signal.severity);
    -- Compare repeat alerts on the opening scale, even across a baseline refresh
    -- or an incident opened by the previous threshold-based release.
    comparison_severity := case when issue.kind='slow' then
      (metric->>'p50')::numeric / nullif((issue.metric_at_open->>'p50')::numeric,0)
      * (issue.metric_at_open->>'severity')::numeric else signal.severity end;
    if comparison_severity>=2*(issue.metric_at_open->>'severity')::numeric
     and (issue.last_worse_severity is null or comparison_severity>issue.last_worse_severity)
     and issue.last_notified_at<=now()-interval '6 hours' then
     change := 'worse';
    end if;
    update public.incidents set below_since=null,
     last_worse_severity=case when change='worse' then comparison_severity else last_worse_severity end,
     metric_worst=case when (case when issue.kind='slow' then (metric->>'p50')::numeric>(metric_worst->>'p50')::numeric
       else signal.severity>(metric_worst->>'severity')::numeric end) then metric else metric_worst end,
     last_notified_at=case when change='worse' then now() else last_notified_at end where id=issue.id;
   elsif issue.volume_quiet_since<=now()-interval '24 hours' and issue.volume_recovered_at is null then
    update public.incidents set status='quiet',closed_at=now(),last_notified_at=now() where id=issue.id;
    change := 'volume_unverified';
   elsif issue.metric_at_open->>'source' is distinct from 'external' and issue.opened_version is not null and issue.volume_quiet_since is null and not exists(select from public.app_versions where app_id=issue.app_id and version<>issue.opened_version and last_seen_at>issue.opened_at) then
    if issue.below_since is null then
     update public.incidents set below_since=now() where id=issue.id;
    elsif issue.below_since<=now()-interval '2 hours' then
     update public.incidents set status='quiet',closed_at=now() where id=issue.id;
    end if;
   end if;
  end if;
  if change is not null then
   with queued as (
    insert into public.notifications(incident_id,channel,event,sent_at,ok,push_device)
    select issue.id,ch.name,change,null::timestamptz,null::boolean,null::uuid from public.apps a join public.alert_channels c on c.app_id=a.id
    cross join lateral (values ('slack',c.slack_webhook_secret_id is not null and not c.broken),('email',c.email_enabled or c.broken)) ch(name,enabled)
    where a.id=issue.app_id and ch.enabled
    union all
    select issue.id,'push',change,null,null,p.id from public.push_subscriptions p
    join public.alert_channels c on c.owner_id=p.user_id and c.app_id=issue.app_id and c.push_enabled
    returning channel
   ) select array(select distinct channel from queued order by channel) into channels;
   app_events := app_events||jsonb_build_object('incident_id',issue.id,'app_id',issue.app_id,'feature_id',issue.feature_id,
    'kind',issue.kind,'event',change,'channels',channels);
  end if;
  exception when integrity_constraint_violation or data_exception then
   -- A malformed signal must not suppress notifications for other features.
   raise warning 'Skipping invalid incident signal for feature %, kind %, SQLSTATE %',signal.feature_id,signal.kind,sqlstate;
  end;
 end loop;
 return app_events;
 exception when integrity_constraint_violation or data_exception then
   raise warning 'Skipping invalid evaluation inputs for app %, SQLSTATE %',target_app,sqlstate;
   return '[]';
end $$;
