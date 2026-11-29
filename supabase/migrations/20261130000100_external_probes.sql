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
 lease uuid, lease_version text,
 unique(app_id,url)
);
create index on public.external_probes(next_at,id);
alter table public.external_probes enable row level security;
revoke all on public.external_probes from public,anon,authenticated;
grant select(id,app_id,feature_id,url,token,verified,timeout_ms),delete on public.external_probes to authenticated;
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

alter table public.attempts add column external_probe boolean not null default false;
create index external_attempt_expiry on public.attempts(ended_at) where external_probe;
create function public.claim_external_probes() returns table(id uuid,url text,token uuid,verified boolean,timeout_ms integer,lease uuid)
language plpgsql security definer set search_path='' as $$
begin
 delete from public.attempts a where a.external_probe and a.ended_at<now()-interval '1 day';
 return query with due as (
 select p.id from public.external_probes p where p.next_at<=now() order by p.next_at,p.id limit 12 for update skip locked
 ) update public.external_probes p set lease=gen_random_uuid(),next_at=date_trunc('minute',now())+interval '1 minute',
 lease_version=(select v.version from public.app_versions v where v.app_id=p.app_id order by v.last_seen_at desc,v.version limit 1)
 from due where p.id=due.id returning p.id,p.url,p.token,p.verified,p.timeout_ms,p.lease;
end $$;

create function public.finish_external_probes(results jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare r record; job public.external_probes; elapsed integer;
begin
 for r in select * from jsonb_to_recordset(results) as x(id uuid,lease uuid,result text,ms int) loop
  update public.external_probes p set lease=null,verified=p.verified or r.result='verified',
   next_at=case when not p.verified and r.result='pending' then now()+interval '5 minutes' else p.next_at end
   where p.id=r.id and p.lease=r.lease returning p.* into job;
  if not found or not job.verified or job.lease_version is null or r.result not in ('failure','timeout','success') then continue; end if;
  elapsed := least(job.timeout_ms,greatest(r.ms,0));
  insert into public.attempts(app_id,feature_id,version,attempt_id,started_at,ended_at,status,error_kind,duration_ms,external_probe)
   select job.app_id,job.feature_id,v.version,r.lease,now()-elapsed*interval '1 millisecond',now(),
    case when r.result='success' then 'success' else 'failure' end,case when r.result='timeout' then 'timeout' end,elapsed,true
   from public.app_versions v where v.app_id=job.app_id and v.version=job.lease_version;
 end loop;
end $$;
revoke all on function public.claim_external_probes(), public.finish_external_probes(jsonb) from public,anon,authenticated;
grant execute on function public.claim_external_probes(), public.finish_external_probes(jsonb) to service_role;

create function private.snapshot_external_probe() returns trigger language plpgsql set search_path='' as $$
declare evidence jsonb;
begin
 select jsonb_build_object('total',count(*) filter(where external_probe),
  'timeouts',count(*) filter(where external_probe and error_kind='timeout'),
  'outside_ms',percentile_disc(0.5) within group(order by duration_ms) filter(where external_probe),
  'server_ms',percentile_disc(0.5) within group(order by duration_ms) filter(where source='server' and not external_probe))
 into evidence from public.attempts where feature_id=new.feature_id and ended_at between new.opened_at-interval '30 minutes' and new.opened_at
 having count(*) filter(where external_probe)>0;
 if evidence is not null then new.metric_at_open:=new.metric_at_open||jsonb_build_object('external_probe',evidence); end if;
 return new;
end $$;
create trigger snapshot_external_probe before insert on public.incidents for each row when(new.kind in ('failure','slow'))
 execute function private.snapshot_external_probe();
