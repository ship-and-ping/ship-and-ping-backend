-- T134: the usual external call time skips the 5-minute bucket right before onset.
-- Onset is the first 5-minute bucket whose median crossed the slow rule (private.first_slow_bucket).
-- A slowdown that starts in the middle of a bucket leaves that bucket's median normal, so the bucket
-- is not onset, yet its slow calls were counted as usual. T114 trial 4 ②: the fake weather delay
-- started at 10:22:29 KST, the 10:20 bucket mixed normal and 2.5 s calls, and the prompt said the
-- usual external call took 278 ms while the whole response usually took about 5 ms.
-- usual now spans the 30 minutes that end one bucket before onset; recent is unchanged.
create or replace function private.incident_external_share(issue public.incidents,onset timestamptz) returns jsonb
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
      and t.bucket>=b.onset_bucket-interval '35 minutes' and t.bucket<b.until_at
      and t.bucket<>b.onset_bucket-interval '5 minutes'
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
