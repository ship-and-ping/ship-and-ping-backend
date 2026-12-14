// 문제를 화면 글과 요청문 입력으로 바꾸는 계산. Monitor.tsx에서 옮겨 왔고, T79에서 기능 이름 뒤 조사를 josa()로 받침에 맞추게 바꿨다.
import { displayText, sanitizeRoute } from "./normalize";
import { josa } from "./josa";
import {
  summarize,
  formatDuration,
  approximateDuration,
  slowBasis,
  usualDuration,
  concurrentIssues,
  saturationGroupSize,
  type Monitor,
  type Feature,
  type Incident,
} from "./monitor-data";

export const day = 86400000;
/** '문제 아님으로 닫기' 확인 문구. 웹 문제 상세와 앱 모드 더 보기 시트가 같은 말로 한 번 더 묻는다(T126). */
export const dismissAsk = "문제 아님으로 닫을까요?";
/** 닫으면 다시 열리지 않는 범위. 신호 끊김(silent)은 기능이 아니라 앱 전체 문제라 '같은 기능의'라고 하지 않는다(T127). */
export const dismissScope = (kind: Incident["kind"]) =>
  (kind === "silent" ? "앱 전체 기록 끊김은" : "같은 기능의 같은 문제는") + " 24시간 동안 다시 열리지 않아요.";
export const dismissWarn = (kind: Incident["kind"]) => dismissScope(kind) + " 실제 문제라면 그동안 알림이 오지 않아요.";
export const kindName = { failure: "실패", slow: "느림", unconfirmed: "결과 미확인", silent: "기록 끊김" };
export const heartbeat: Feature = { id: "", name: "앱", method: null, route: null, slow_threshold_ms: 0, baselines: null };
export const when = (s: string) => new Date(s).toLocaleString("ko-KR", { year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Seoul" });
const closedVerb = { resolved: "해결", quiet: "잠잠해짐", dismissed: "닫음" } as const;
/**
 * 앱 틀의 문제 목록에서 끝난 문제 보조 줄 앞에 붙이는 '언제 끝났는지'. 예: "12월 14일 오후 3:20 해결 · ".
 * 열린 문제나 끝난 시각이 없으면 빈 글자(T128: 해결된 문제 목록에 날짜가 없었다). 웹 목록에는 쓰지 않는다.
 */
export function closedLine(i: Pick<Incident, "status" | "closed_at">) {
  if (i.status === "open" || !i.closed_at) return "";
  return new Date(i.closed_at).toLocaleString("ko-KR", { month: "long", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Seoul" })
    + " " + closedVerb[i.status] + " · ";
}
export const time = (ms: number | string | null) =>
  typeof ms === "string" ? displayText(ms) : formatDuration(ms);

export function observedAt(v: Monitor["versions"][number], i?: Incident) {
  return i && Date.parse(v.first_seen_at) <= Date.parse(i.opened_at) ? v.last_seen_at : v.first_seen_at;
}
// 404·4xx는 모두 모음으로 끝나 읽히므로("사백사", "사엑스엑스") 조사는 늘 "가"다.
const surgeTitle = (m: NonNullable<Incident["metric_at_open"]>) => {
  const status = (m.http_status ?? "4xx") + "가";
  return m.client_error_basis === "usual" ? "에서 평소보다 " + status + " 크게 늘었어요" : "에서 " + status + " 쏟아지고 있어요";
};
export const title = (f: Feature | undefined, i: Incident) => {
  const name = displayText(f?.name ?? "기능");
  // 이름은 사용자가 정하므로 받침이 갈리는 조사는 josa로 고른다("장소 목록 보기가", "로그인이").
  if (i.kind === "slow") return josa(name, "이/가") + " 느려졌어요";
  return name + {
    failure: i.metric_at_open?.stall || i.metric_at_open?.interruptions ? "의 응답이 잠시 멈췄어요" : i.metric_at_open?.consecutive ? "에서 3건 연속 실패했어요" : i.metric_at_open?.failure_rule === "client_error_surge" ? surgeTitle(i.metric_at_open) : "에서 실패가 늘었어요",
    unconfirmed: "의 기록 전송이 끊겼을 수 있어요",
    silent: "의 살아 있음 신호가 끊겼어요",
  }[i.kind];
};
export const route = (f: Feature) =>
  displayText(
    [f.method, sanitizeRoute(f.route ?? "")].filter(Boolean).join(" "),
  );
export function details(i: Incident, m: Incident["metric_at_open"], f?: Feature) {
  if (i.kind === "silent") return "살아 있음 신호를 기다리고 있어요 · " + when(i.opened_at) + " 감지";
  if (!m) return when(i.opened_at) + "부터";
  if (i.kind === "unconfirmed")
    return "사용 결과를 확인하지 못했어요 · " + when(i.opened_at) + "부터";
  if (i.kind === "slow") {
    if (i.metric_at_open?.slow_rule === "saturation") {
      return ["2분 연속 과부하",
        m.avg_ms != null && "대기 포함 평균 " + Math.round(m.avg_ms) + "ms",
        m.queue_pct != null && "처리 전 대기 " + Math.round(m.queue_pct) + "%",
        m.cpu_pct != null && "CPU " + Math.round(m.cpu_pct) + "%",
      ].filter(Boolean).join(" · ");
    }
    const baseline = m.baseline_p50 ?? m.baseline;
    return (
      (baseline == null ? "기준 " + time(m.threshold ?? f?.slow_threshold_ms ?? 5000) : usualDuration(baseline, m.baseline_p95)) +
      " → 최근 " + (m.window === 10 ? 10 : 30) + "분 " +
      approximateDuration(m.p50 ?? null) +
      (m.total == null ? "" : " (" + displayText(String(m.total)) + "건)") +
      (slowBasis(m.slow_rule, m.baseline_samples, m.floor_ms) && " · " + slowBasis(m.slow_rule, m.baseline_samples, m.floor_ms))
    );
  }
  return (
    "최근 30분 " + displayText(String(m.total ?? 0)) + "건 중 실패 " + displayText(String(m.failures ?? 0)) + "건"
  );
}
export function issueContext(data: Monitor, f: Feature, i: Incident) {
  const proof = data.verification;
  const version = i.resolved_version ?? proof?.version;
  const fresh = data.versions.find((v) => v.version === version);
  const after = summarize(
    data.stats.filter(
      (r) =>
        r.feature_id === f.id &&
        r.version === version &&
        Date.parse(r.bucket) + 300000 > Date.parse(i.opened_at),
    ),
  );
  const streak = proof?.consecutive_successes ?? 0;
  const duration = proof?.latest_duration_ms;
  const metric = i.metric_worst ?? i.metric_at_open;
  const opening = i.metric_at_open ?? metric;
  const p95 = opening?.baseline_p95 ?? Infinity;
  const p50 = opening?.baseline_p50 ?? Infinity;
  const cap = opening?.threshold ?? f.slow_threshold_ms;
  const threshold = opening?.slow_rule === "absolute" ? cap
    : Math.min(cap, p95 + 500, Math.max(p95, p50 + 499));
  const slow = i.kind === "slow" && duration != null && duration > threshold;
  const again = (proof?.latest_success === false || slow) && i.status === "open";
  const versions = version != null
    ? [version, i.opened_version]
    : [
        i.opened_version,
        ...data.versions
          .filter(
            (v) =>
              v.version !== i.opened_version &&
              Date.parse(v.first_seen_at) < Date.parse(i.opened_at),
          )
          .slice(0, 1)
          .map((v) => v.version),
      ];
  const openedVersion = data.versions.find(v => v.version === i.opened_version);
  const onset = Math.min(...[i.opened_at, i.metric_at_open?.stall_at, data.promptContext?.slow_start,
    data.promptContext?.incident_start].map(at => Date.parse(at ?? "")).filter(Number.isFinite));
  const input = {
    openingRpm: proof?.opening_rpm,
    currentRpm: proof?.current_rpm,
    volumeQuiet: proof?.volume_quiet,
    volumeRecovering: proof?.volume_recovering,
    volumeUnverified: proof?.volume_unverified,
    feature: f.name,
    route: f.route ?? "",
    method: f.method,
    versions: i.opened_version ? versions.filter((v): v is string => v !== null) : [],
    step: data.step,
    kind: i.kind,
    externalIncident: i.metric_at_open?.source === "external",
    externalProbe: i.metric_at_open?.external_probe,
    consecutive: i.metric_at_open?.consecutive,
    newError: i.metric_at_open?.failure_rule === "new_error",
    steadyHeartbeat: i.metric_at_open?.silence_basis === "steady_heartbeat",
    unconfirmed: opening?.unconfirmed,
    interruptions: metric?.interruptions ?? i.metric_at_open?.interruptions,
    stall: metric?.stall ?? i.metric_at_open?.stall,
    queueMs: opening?.queue_ms ?? metric?.queue_ms,
    queuePct: opening?.queue_pct ?? metric?.queue_pct,
    cpuPct: data.serverContext?.peaks?.system_cpu_pct,
    stealPct: data.serverContext?.peaks?.steal_pct,
    openingCpuPct: i.metric_at_open?.cpu_pct ?? i.metric_at_open?.stall?.cpu_pct,
    openingStealPct: i.metric_at_open?.steal_pct ?? i.metric_at_open?.stall?.steal_pct,
    avgMs: opening?.avg_ms,
    saturation: i.metric_at_open?.slow_rule === "saturation",
    slowRule: opening?.slow_rule,
    baselineSamples: opening?.baseline_samples,
    floorMs: opening?.floor_ms,
    inFlight: opening?.in_flight,
    opened: i.opened_at,
    closed: i.closed_at,
    versionFirstSeen: openedVersion?.first_seen_at,
    noRecentDeployment: Boolean(openedVersion && Date.parse(openedVersion.first_seen_at) < onset - 3_600_000 &&
      !data.versions.some(v => Math.abs(Date.parse(v.first_seen_at) - onset) <= 3_600_000)),
    sameCauseCount: saturationGroupSize(i, data.incidents),
    openedVersion: i.opened_version ?? undefined,
    hadPreviousVersion: openedVersion && data.versions.some(v => Date.parse(v.first_seen_at) < Date.parse(openedVersion.first_seen_at)),
    otherRecentVersion: data.versions.some(v => v.version !== i.opened_version &&
      Date.parse(v.first_seen_at) >= onset - 30 * 60000 && Date.parse(v.first_seen_at) <= onset),
    now: data.now,
    context: data.promptContext,
    related: concurrentIssues(i, data.promptContext?.incident_start ?? data.promptContext?.slow_start ?? i.opened_at, data.incidents, data.features),
    mode: again
      ? ("again" as const)
      : i.notifications.some((n) => n.event === "worse")
        ? ("worse" as const)
        : ("first" as const),
    total: opening?.total,
    failures: opening?.failures,
    p50: opening?.p50,
    worst: i.metric_worst?.p50,
    baseline: opening?.baseline_p50 ?? opening?.baseline,
    baselineP95: opening?.baseline_p95,
    window: opening?.window,
    errors: data.samples,
  };
  return { proof, version, fresh, after, streak, duration, slow, again, metric, input };
}
