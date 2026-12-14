-- T132: a new error is new against the previous version only.
-- 20261205000100_new_error_failure.sql called an error name new when no earlier
-- version of the feature had ever sampled it. Error samples are kept 30 days, so a
-- bug that was fixed and then came back (a regression) stayed "old" for a month: in
-- the 2026-12-14 trial (T114 ①) the same IndexError sampled on 2026-12-05 by fbf6fbe
-- kept the re-introduced IndexError from opening below the 20% share rule.
--
-- The name is now compared with the version the feature ran on last before this one
-- (prev, already required to have served twenty or more requests in seven days), over
-- every sample that version has. The question the rule answers is "did this deploy bring
-- the error in", and the version that ran right before is the one the deploy replaced:
--   * an error the previous version also threw still keeps the share rule;
--   * an error fixed by the previous version and brought back by this one opens again,
--     whatever older versions threw;
--   * a deploy that reverts to a fix (bad → good) compares good with bad: nothing new.
-- Everything else is unchanged.

create or replace function private.new_error_failures(target_app uuid)
returns table(feature_id uuid,severity numeric,metric jsonb,version text,latest timestamptz)
language sql stable set search_path='' as $$
 with cutoffs as (
  select i.feature_id,max(i.closed_at) closed_at from public.incidents i
  where i.app_id=target_app and i.kind='failure' and i.status in ('resolved','quiet') group by i.feature_id
 ), named as materialized (
  select e.feature_id,e.version,coalesce(e.message,e.error_kind) error_name,e.at,e.http_status
  from public.error_samples e
  join public.features f on f.app_id=e.app_id and f.id=e.feature_id
  join public.app_versions v on v.app_id=e.app_id and v.version=e.version
  left join cutoffs c on c.feature_id=e.feature_id
  where e.app_id=target_app and f.kind='auto' and f.method is distinct from '*'
   and e.http_status between 500 and 599 and coalesce(e.message,e.error_kind) is not null
   and e.at>=now()-interval '30 minutes' and e.at<=now()
   and v.first_seen_at>=now()-interval '24 hours'
   and (c.closed_at is null or e.at>c.closed_at)
 ), repeated as (
  select n.feature_id,n.version,n.error_name,count(*)::int error_count,min(n.at) first_at,max(n.at) latest,
   mode() within group(order by n.http_status) http_status
  from named n group by n.feature_id,n.version,n.error_name
  having count(distinct date_trunc('second',n.at))>=3
   and (count(distinct date_trunc('minute',n.at))>=3 or max(n.at)-min(n.at)>=interval '5 minutes')
 ), judged as (
  select r.*,w.total,w.failures,prev.version previous_version,prev.total previous_total
  from repeated r
  join public.app_versions v on v.app_id=target_app and v.version=r.version
  cross join lateral (
   select coalesce(sum(s.total),0)::bigint total,coalesce(sum(s.failures),0)::bigint failures
   from public.stats_5m s where s.app_id=target_app and s.feature_id=r.feature_id and s.version=r.version
    and s.bucket>=date_bin('5 minutes',now()-interval '30 minutes',timestamptz 'epoch') and s.bucket<=now()
  ) w
  cross join lateral (
   -- The version the feature ran on last before this one.
   select s.version,sum(s.total)::bigint total from public.stats_5m s
   join public.app_versions pv on pv.app_id=s.app_id and pv.version=s.version
   where s.app_id=target_app and s.feature_id=r.feature_id and s.version<>r.version
    and pv.first_seen_at<v.first_seen_at and s.bucket>=now()-interval '7 days'
   group by s.version order by max(s.bucket) desc,s.version limit 1
  ) prev
  where w.total>=20 and prev.total>=20
   and not exists(select from public.error_samples e
    where e.app_id=target_app and e.feature_id=r.feature_id and e.version=prev.version
     and coalesce(e.message,e.error_kind)=r.error_name)
 )
 select distinct on (j.feature_id) j.feature_id,round(greatest(j.failures,j.error_count)::numeric/j.total,3),
  jsonb_build_object('failure_rule','new_error','window',30,'total',j.total,'failures',greatest(j.failures,j.error_count),
   'consecutive',false,'error_name',j.error_name,'error_count',j.error_count,'http_status',j.http_status,
   'new_error_since',j.first_at,'previous_version',j.previous_version,'previous_total',j.previous_total),
  j.version,j.latest
 from judged j
 order by j.feature_id,j.error_count desc,j.latest desc,j.error_name
$$;
revoke all on function private.new_error_failures(uuid) from public,anon,authenticated,service_role;
