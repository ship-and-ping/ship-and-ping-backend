-- T106: the feature's external call time (external_ms, sent per request by the connect code)
-- for the incident prompt. Python exception trial ② slowed a weather call from a few ms to
-- 2.5 s without any code change, but the prompt blamed the deploy 17 minutes earlier because
-- it never showed that almost all of the slow time was spent waiting on the external call.
--
-- recent: buckets from the one holding onset, opened version only, until close (30 min cap).
-- usual: the 30 minutes before onset, any version. version_usual: the opened version within
-- that span, so the prompt can tell whether the deployed code already ran the same calls at
-- the usual speed before onset. Share is external time over the whole response time of the
-- same buckets, capped at 100 because a request may wait on several calls at once.
create function private.incident_external_share(issue public.incidents,onset timestamptz) returns jsonb
language sql stable set search_path='' as $$
  with bounds as (
    select date_bin('5 minutes',onset,'epoch') onset_bucket,
      least(coalesce(issue.closed_at,now()),now(),onset+interval '30 minutes') until_at
  ), timings as (
    select t.version,t.external_ms_sum ms,t.external_ms_count calls,s.duration_sum_ms duration,
      t.bucket>=b.onset_bucket recent
    from public.feature_timing_5m t
    join public.stats_5m s on s.app_id=t.app_id and s.feature_id=t.feature_id and s.version=t.version and s.bucket=t.bucket
    cross join bounds b
    where t.app_id=issue.app_id and t.feature_id=issue.feature_id
      and t.bucket>=b.onset_bucket-interval '30 minutes' and t.bucket<b.until_at
      and (t.bucket<b.onset_bucket or t.version=issue.opened_version)
  ), sums as (
    select sum(ms) filter(where recent) r_ms,sum(calls) filter(where recent) r_calls,sum(duration) filter(where recent) r_dur,
      sum(ms) filter(where not recent) u_ms,sum(calls) filter(where not recent) u_calls,sum(duration) filter(where not recent) u_dur,
      sum(ms) filter(where not recent and version=issue.opened_version) v_ms,
      sum(calls) filter(where not recent and version=issue.opened_version) v_calls
    from timings
  )
  select case when r_calls>0 then jsonb_strip_nulls(jsonb_build_object(
    'recent_ms',round(r_ms::numeric/r_calls),'recent_count',r_calls,
    'recent_share_pct',least(100,round(100.0*r_ms/nullif(r_dur,0))),
    'usual_ms',round(u_ms::numeric/nullif(u_calls,0)),'usual_count',nullif(u_calls,0),
    'usual_share_pct',case when u_calls>0 then least(100,round(100.0*u_ms/nullif(u_dur,0))) end,
    'version_usual_ms',round(v_ms::numeric/nullif(v_calls,0)),'version_usual_count',nullif(v_calls,0)))
  end from sums
$$;
revoke all on function private.incident_external_share(public.incidents,timestamptz) from public,anon,authenticated,service_role;

-- Same body as 20261130010500 plus external_share for slow and failure incidents.
create or replace function public.incident_prompt_context(incident_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  -- The existing RPC checks the owner before reading the incident.
  context jsonb := private.incident_context_before_peak(incident_id);
  issue public.incidents;
  snapshot jsonb;
  peak jsonb;
  external jsonb;
begin
  select * into strict issue from public.incidents where id=incident_id;
  if issue.kind='silent' then return context; end if;
  snapshot := issue.metric_at_open->'rpm_snapshot';
  context := context || jsonb_build_object('flow_minutes',
    coalesce(snapshot->'flow_minutes',private.incident_flow_minutes(issue)),'rpm_fixed',snapshot is not null,
    -- A server key means server instrumentation; otherwise only the browser records requests.
    'server_connected',exists(select from public.app_keys k where k.app_id=issue.app_id and k.kind='srv'));
  if issue.feature_id is not null and context->>'incident_start' is not null then
    external := private.incident_external_share(issue,(context->>'incident_start')::timestamptz);
    if external is not null then context := context || jsonb_build_object('external_share',external); end if;
  end if;
  if issue.metric_at_open->>'slow_rule' is distinct from 'saturation' then return context; end if;
  peak := case when snapshot is not null then snapshot->'peak' else private.incident_rpm_peak(issue) end;
  return context || coalesce(peak,'{}'::jsonb);
end $$;
revoke all on function public.incident_prompt_context(uuid) from public,anon,authenticated,service_role;
grant execute on function public.incident_prompt_context(uuid) to authenticated;
