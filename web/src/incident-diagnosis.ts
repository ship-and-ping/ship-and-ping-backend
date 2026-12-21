import type { IssueInput } from "./issue-prompt";
import { isCommitVersion, versionLabel } from "../../worker/src/version.js";
import { memoryGrowth } from "./memory-trend";

const titles = {
  resource: "서버 자원 부족으로", release: "업데이트 후 고장으로", code: "코드 오류 급증으로",
  restart: "재시작 후 문제로",
  external: "외부 서비스 지연으로", database: "DB 지연으로", memory: "메모리 부족으로", leak: "메모리 누수 의심으로",
  auth: "설정·인증 문제로", traffic: "비정상 트래픽으로", client: "바뀐 경로·파일 문제로", silent: "기록 끊김으로", unknown: "종류 불명으로",
};
export type IncidentType = keyof typeof titles;
/** A 4xx surge of these statuses means the address itself is gone; other 4xx (400·409·422) reject the request. */
const pathStatuses = [404, 405, 410];
/** Below this app-wide rate a request surge is not declared, whatever the multiple. */
export const surgeMinimumRpm = 30;
/** A problem that starts this soon after a version's first record points at the deployed code. */
export const deployWindowMs = 15 * 60_000;
/** A version first recorded this long before onset is still the recent deploy. */
export const recentDeployMs = 30 * 60_000;
/** The investigation starts in the changed code, not on the server. */
export const codeCause = (type: IncidentType) => type === "release" || type === "code" || type === "leak" || type === "client";

type Share = NonNullable<NonNullable<IssueInput["context"]>["external_share"]>;
/** T132: a call this many times slower than usual, and by this much, is an external slowdown by itself. */
export const externalJumpTimes = 5;
export const externalJumpMs = 500;
/** The external call itself took many times its usual time (24 ms → 2,506 ms in the 2026-12-14 trial ②). */
const externalJumped = (share: Share) => share.usual_ms != null &&
  share.recent_ms >= share.usual_ms * externalJumpTimes && share.recent_ms - share.usual_ms >= externalJumpMs;
/**
 * Most of the slow time went to external calls: at least two calls, each at least twice and 100 ms
 * slower than usual, taking half or more of the response time. On top of that either the share rose
 * 20 points or more, or each call took five times its usual time and 500 ms more. A feature that
 * already spends 89% of its time on one call cannot rise 20 points, so the share alone missed the
 * 2026-12-14 weather delay (89% → 100%). Without a usual measurement nothing is compared.
 */
export function externalShift(share?: Share | null) {
  if (!share || !(share.recent_count >= 2) || share.usual_ms == null || share.recent_share_pct == null) return false;
  if (!(share.recent_ms >= share.usual_ms * 2 && share.recent_ms - share.usual_ms >= 100 && share.recent_share_pct >= 50))
    return false;
  return share.recent_share_pct - (share.usual_share_pct ?? 0) >= 20 || externalJumped(share);
}
/** The opened version made at least two of the same calls before onset at about the usual speed. */
const versionRanUsual = (share: Share) => share.version_usual_ms != null && (share.version_usual_count ?? 0) >= 2 &&
  share.usual_ms != null && share.version_usual_ms <= Math.max(share.usual_ms * 1.5, share.usual_ms + 50);
/**
 * T153: width of the bucket an onset time stands for. Onsets come from 5-minute buckets (first_slow_bucket,
 * a 4xx surge_start) or from a record's own time (first_failure_at). A time exactly on a 5-minute or minute
 * boundary is read as that bucket's start, so the problem may have begun anywhere inside it.
 */
export const onsetBucketMs = (onset: number) => !Number.isFinite(onset) ? 0 :
  onset % 300_000 === 0 ? 300_000 : onset % 60_000 === 0 ? 60_000 : 0;
/** T153: how long after a bucket began a version's first record still counts as starting in that bucket. */
const sameBucketGraceMs = 60_000;
const clock = (ms: number) => new Date(ms + 9 * 3_600_000).toISOString().slice(11, 16);
type Confidence = "높음" | "보통" | "낮음";
function diagnosis(type: IncidentType, confidence: Confidence, ...reasons: string[]) {
  return { type, overload: false, trafficSurge: false, busy: false, recentDeploy: false, trafficToo: false, requestShape: false,
    title: titles[type] + " 보여요", confidence, reasons };
}

const semver = /^v?(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?(?:\+[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?$/;
/**
 * T153: a short commit hash made only of digits (trial 5 of 2026-12-21: 0771559, about 4% of 7-character hashes)
 * is not a commit for isCommitVersion, so its deploy was missed. Seven to nine digits, the short hash width, count
 * as deployed code; a date (20YYMMDD), a date and hour (YYMMDDHH, about 1% of eight-digit hashes look like one)
 * and ten or thirteen digit epoch times stay timestamps, and build-123·b123 keep the earlier decision.
 */
const numericHash = /^(?!20\d{6}$)(?!\d\d(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(?:[01]\d|2[0-3])$)\d{7,9}$/;
/** A commit hash or a release number names deployed code; a timestamp may change on a mere restart. */
export const isReleaseVersion = (version: string) => isCommitVersion(version) || semver.test(version) || numericHash.test(version);

/** Load measured from the onset minute on; the deploy minute itself may show a restart spike. */
function measuredLoad(input: IssueInput, onset: number) {
  const ctx = input.context;
  const cpu = [input.openingCpuPct, ...(ctx?.flow_minutes ?? [])
    .filter(row => Date.parse(row.minute_at) >= Math.floor(onset / 60_000) * 60_000)
    // One missing column must not drop the other measurement of the same minute.
    .map(row => Math.max(...[row.system_cpu_pct, row.process_cpu_pct].filter((n): n is number => Number.isFinite(n))))]
    .filter((value): value is number => Number.isFinite(value));
  const queue = Number.isFinite(input.queuePct) ? input.queuePct! : null;
  const busy = Boolean(ctx?.cpu_high || cpu.some(value => value >= 85) || (queue != null && queue >= 50));
  return { cpu, queue, busy };
}

/** Why a busy server keeps the server check, even when the records point at code. */
function busyReason({ cpu, queue }: ReturnType<typeof measuredLoad>, cpuHigh?: boolean) {
  const load = [cpuHigh ? "CPU 85% 이상 두 번 이상" : cpu.some(value => value >= 85) && "CPU 최대 " + Math.round(Math.max(...cpu)) + "%",
    queue != null && queue >= 50 && "처리 전 대기 " + Math.round(queue) + "%"].filter(Boolean).join(", ");
  return "다만 사건 중 서버가 바빴어요(" + load + "). 과부하로 생긴 오류일 수 있어요.";
}
/** A busy server also stretches the measured external call time, so the external call may not be the cause. */
function busyExternalReason(load: ReturnType<typeof measuredLoad>, cpuHigh?: boolean) {
  return busyReason(load, cpuHigh).replace("과부하로 생긴 오류일 수 있어요.",
    "CPU 포화·처리 대기로 외부 호출 시간이 함께 늘었을 수 있어요.");
}

export function classifyIncident(input: IssueInput) {
  const ctx = input.context;
  if (input.kind === "silent") return diagnosis("silent", "높음", "살아 있음 신호가 끊겼어요.");
  const onset = Date.parse(ctx?.incident_start ?? ctx?.slow_start ?? input.opened ?? "");
  const versionAge = onset - Date.parse(input.versionFirstSeen ?? "");
  // T153: a version first recorded a few seconds after the onset bucket began started in that same bucket
  // (trial 5: surge bucket 12:20:00, first record of 0771559 at 12:20:02), so it still counts as the deploy.
  // Only its first minute counts: a bucket that sums every version (the 30-minute 4xx rule, the slow rule) may
  // hold an older version's problem that began before the deploy. The fast 4xx rule dates its bucket from the
  // new version's own records, so any time inside that bucket is after the deploy.
  const fastSurge = Boolean(input.clientSurge) && input.kind === "failure" && input.window === 10;
  const sameBucket = versionAge < 0 && versionAge > -(fastSurge ? onsetBucketMs(onset) : Math.min(onsetBucketMs(onset), sameBucketGraceMs));
  const afterDeploy = versionAge >= 0 || sameBucket;
  const recentVersion = input.hadPreviousVersion && afterDeploy && versionAge <= 30 * 60_000;
  const version = input.openedVersion ?? input.versions[0] ?? "";
  const label = versionLabel(version);
  const releaseVersion = isReleaseVersion(version);
  const timestampVersion = /^\d\d\/\d\d /.test(label) || /^(?:\d{10}|\d{13}|\d{4}\.\d{2}\.\d{2}\.\d{4}|v?\d{8}-\d{4})$/.test(version);
  const usual = ctx?.usual_rpm, current = ctx?.incident_rpm;
  const ratio = usual != null && usual >= 0.1 && current != null ? current / usual : null;
  const peers = input.related?.length;
  if (input.kind === "slow" && !input.stall && !input.interruptions &&
      (input.saturation || (input.openingCpuPct ?? 0) >= 95)) {
    // A few arrivals in a quiet app can triple its usual rate, so a surge also needs real volume.
    const enough = current != null && current >= surgeMinimumRpm;
    const trafficSurge = ratio != null && ratio >= 3 && enough;
    const evidence = [
      !input.saturation && "감지 분 CPU(시스템·프로세스 중 높은 값)가 " + Math.round(input.openingCpuPct!) + "%였어요.",
      ratio != null && "앱 분당 요청이 평소의 " + +ratio.toFixed(1) + (ctx?.rpm_floor ? "배 이상이에요." : "배예요."),
      ratio != null && ratio >= 3 && !enough && (ctx?.rpm_floor
        // A lower bound under the minimum cannot rule a surge out.
        ? "다만 집계된 요청이 분당 최소 " + +current!.toFixed(2) + "건이라 급증 여부를 단정하지 않았어요. 실제는 더 많을 수 있어요."
        : "다만 분당 " + surgeMinimumRpm + "건 미만이라 급증으로 보지 않았어요."),
      input.queuePct != null && "전체 응답 시간의 " + Math.round(input.queuePct) + "%가 처리 전 대기예요.",
      ctx?.db_slow && "DB 시간 증가는 CPU가 부족할 때 함께 늘어나는 2차 증상일 수 있어요.",
    ].filter((reason): reason is string => typeof reason === "string");
    return { ...diagnosis("resource", input.saturation ? "높음" : "보통", ...evidence),
      title: trafficSurge ? "요청량 급증/서버 CPU 부족에 따른 과부하" : "서버 CPU 포화",
      overload: true, trafficSurge };
  }
  if (ctx?.auth_spike && ((recentVersion && releaseVersion) || ctx.key_changed))
    return diagnosis("auth", "높음", ctx.key_changed ? "문제 직전에 키를 교체하거나 폐기했어요." : "새 버전 기록 직후에 시작됐어요.",
      "401·403 응답이 3건 이상이고 분당 빈도가 평소의 3배 이상이에요.");
  const justDeployed = Boolean(input.hadPreviousVersion) && releaseVersion && afterDeploy && versionAge <= deployWindowMs;
  const deployedLately = Boolean(input.hadPreviousVersion) && releaseVersion && afterDeploy && versionAge <= recentDeployMs;
  const minutes = Math.max(0, Math.floor(onset / 60_000) - Math.floor((onset - versionAge) / 60_000));
  const started = input.kind === "slow" ? "느려짐" : "문제 시작";
  // T154: an onset in the deploy's own 5-minute bucket is that bucket's start, which can read earlier than the
  // first record (18:30 for a first record at 18:33). Show the bucket as a range after the first record instead.
  const bucket = onsetBucketMs(onset);
  const timing = !deployedLately ? "" : sameBucket && bucket > 60_000
    ? "새 버전 " + label + " 첫 기록 " + clock(onset - versionAge) + " KST → 같은 5분 집계 구간(" + clock(onset) + "~" +
      clock(onset + bucket) + ")에서 " + started + "."
    : "새 버전 " + label + " 첫 기록 " + clock(onset - versionAge) + " → " + started + " " + clock(onset) + " KST(" +
      (minutes ? minutes + "분 뒤" : "같은 분") + ").";
  const deployTiming = justDeployed ? timing : "";
  const load = measuredLoad(input, onset);
  const { cpu, queue, busy } = load;
  // Overload also repeats one error name (SERVICE_UNAVAILABLE, pool exhaustion), so a busy server keeps the server check.
  if (ctx?.repeated_server_error)
    return { ...diagnosis("code", "높음", "서버 오류 응답이 여러 번 발생했어요.", "같은 오류 이름이 두 번 이상 기록됐어요.",
      ...(justDeployed ? [deployTiming] : []), ...(busy ? [busyReason(load, ctx.cpu_high)] : [])), busy };
  // T105 opened it only because an error absent from the previous version repeats on the new one.
  if (input.newError && input.kind === "failure")
    return { ...diagnosis("code", "높음", "새 버전에서 이전 버전에 없던 오류가 반복됐어요.",
      ...(deployedLately ? [timing] : []), ...(busy ? [busyReason(load, ctx?.cpu_high)] : [])), busy };
  // T89: a 4xx surge (T88) means the caller asks for a path or file that is gone, or sends a request the new
  // checks reject; server load does not explain it. The surge opened the incident, so it stays the judgement even
  // when this feature's requests also tripled, but a retry loop or bot then stays as a second candidate.
  if (input.clientSurge && input.kind === "failure") {
    const trafficToo = Boolean(ctx?.single_feature_spike && ctx.client_spike);
    const requestShape = input.clientStatus != null && !pathStatuses.includes(input.clientStatus);
    // T88 opens at max(50%, usual share × 2): "half or more", and "usual" only when a usual share exists.
    // T153: the fast rule opens on the new version's last ten to fifteen minutes, 80% or more 4xx where 4xx was rare.
    const share = input.clientBasis === "usual" && fastSurge ? "평소 4xx가 거의 없던 기능에서 새 버전의 최근 10~15분 요청 80% 이상이 4xx예요." :
      input.clientBasis === "usual" ? "4xx 응답 비율이 이 기능의 평소 비율보다 크게 늘어 요청의 절반 이상이 됐어요." :
      input.clientBasis === "no_baseline" ? "평소 기록이 없는 기능에서 4xx 응답이 요청의 절반 이상을 차지했어요." :
      "4xx 응답이 이 기능 요청의 절반 이상을 차지했어요.";
    return { ...diagnosis("client", deployedLately && !trafficToo ? "높음" : "보통", share,
      ...(input.clientStatus != null ? ["가장 많이 돌려준 상태 코드: HTTP " + input.clientStatus + "."] : []),
      deployedLately ? timing : "사건 시작 전 30분 안에 새 버전이 관측되지 않았어요.",
      ...(trafficToo ? ["이 기능만 분당 요청이 3배 이상 늘어 재시도 반복·봇 같은 비정상 트래픽일 수도 있어요."] : [])),
      ...(requestShape ? { title: "바뀐 요청 형식·검사 문제로 보여요" } : {}), recentDeploy: deployedLately, trafficToo, requestShape };
  }
  if (ctx?.single_feature_spike && ctx.client_spike)
    return diagnosis("traffic", "보통", "이 기능만 분당 요청이 3배 이상 늘었어요.", "클라이언트 오류도 3배 이상 늘었어요.");
  if (ctx?.memory_rising)
    return diagnosis("memory", "보통", "사건 중 여러 번 측정한 메모리 사용량이 계속 늘었어요.");
  if (ctx?.db_slow && input.kind === "slow")
    return diagnosis("database", "보통", "이 기능이 느려진 동안 DB 처리 시간도 늘었어요.");
  if (input.kind !== "unconfirmed" && input.queueMs != null && Number.isFinite(input.queueMs) && input.queueMs > 0 &&
      input.queuePct != null && input.queuePct >= 50 && input.queuePct <= 100)
    return diagnosis("resource", ctx?.cpu_high ? "높음" : "보통",
      "전체 응답 시간의 " + input.queuePct + "%를 처리 시작 전에 기다렸어요.",
      ctx?.cpu_high ? "사건 중 서버 CPU 사용률이 85% 이상으로 두 번 이상 측정됐어요." : "사건 시각의 CPU와 스레드 풀 사용량을 확인해 주세요.");
  if (input.kind === "slow" && peers && ratio != null && ratio >= 3 && ctx?.related_server_errors != null &&
      !ctx.related_server_partial && ctx.related_server_errors <= 3)
    return diagnosis("resource", ctx.cpu_high ? "높음" : "보통",
      "여러 기능이 비슷한 시각에 영향을 받았어요.", "앱 분당 요청이 평소의 " + +ratio.toFixed(1) + "배이고 서버 오류는 " + ctx.related_server_errors + "건이에요.",
      ctx.cpu_high ? "사건 중 서버 CPU 사용률이 85% 이상으로 두 번 이상 측정됐어요." : "CPU·메모리·DB 시간은 확인 필요해요.");
  // An external slowdown comes before any deploy rule: the deploy may simply not touch that call.
  const share = ctx?.external_share;
  if (share && externalShift(share) && !input.stall) {
    const ran = versionRanUsual(share);
    const knownSlow = !ran && share.version_usual_ms != null && (share.version_usual_count ?? 0) >= 2;
    // The deployed version already made the same calls slowly before onset: the deploy likely changed them.
    if (!(deployedLately && knownSlow)) {
      const ms = (n: number) => n.toLocaleString("ko-KR") + "ms";
      // An async app (Python, Node) times external calls across await: a saturated CPU, a blocked
      // event loop or an exhausted thread pool inflate them too, so a busy server keeps the server check.
      return { ...diagnosis("external", busy || (deployedLately && !ran) ? "낮음" : "보통",
        "느려진 응답 시간의 " + share.recent_share_pct + "%가 외부 호출이에요" +
          (share.usual_share_pct != null ? "(평소 " + share.usual_share_pct + "%)." : ".") +
          // T134: '평소'만 쓰면 화면의 평소 응답(전체 응답 중앙값)과 같은 값으로 읽혔다.
          " 외부 호출 1회 평균이 사건 5분 전까지 30분 " + ms(share.usual_ms!) + "에서 " + ms(share.recent_ms) + "로 늘었어요" +
          (externalJumped(share) && share.usual_ms! > 0 ? "(약 " + Math.round(share.recent_ms / share.usual_ms!).toLocaleString("ko-KR") + "배)." : "."),
        !deployedLately ? "사건 시작 전 30분 안에 새 버전이 관측되지 않았어요." :
        ran ? "새 버전은 사건 전에도 같은 외부 호출을 평소 속도(평균 " + ms(share.version_usual_ms!) + ")로 처리했어요." :
        "다만 새 버전 첫 기록 " + minutes + "분 뒤 시작돼 배포 코드가 외부 호출을 바꿨을 수도 있어요.",
        ...(busy ? [busyExternalReason(load, ctx?.cpu_high)] : [])), busy };
    }
  }
  const loadNote = () => [cpu.length > 0 && "서버 CPU 최대 " + Math.round(Math.max(...cpu)) + "%",
    queue != null && "처리 전 대기 " + Math.round(queue) + "%"].filter(Boolean).join(", ");
  const memory = memoryGrowth(ctx?.flow_minutes);
  if (memory?.steady && !busy && !input.stall)
    return { ...diagnosis("leak", deployedLately ? "높음" : "보통", memory.line, ...(deployedLately ? [timing] : []),
      ...(cpu.length > 0 || queue != null ? [loadNote() + "로 과부하 근거가 없어요."] : [])), busy };
  // A deploy shortly before every feature slowed together, on an idle server, points at shared code in the deploy.
  if (deployedLately && input.kind === "slow" && (peers ?? 0) >= 2 && (cpu.length > 0 || queue != null) && !busy &&
      !(ratio != null && ratio >= 3) && !input.stall && !input.interruptions)
    return { ...diagnosis("release", "보통", timing, "다른 기능 " + peers + "개도 함께 느려졌어요.", "그 뒤 " + loadNote() + "로 과부하 근거가 없어요."),
      title: "새 버전 배포 뒤 여러 기능이 함께 느려짐 — 최근 배포 코드 원인 의심" };
  if (ctx?.external_slow && versionAge > 30 * 60_000 && !input.otherRecentVersion)
    return { ...diagnosis("external", busy ? "낮음" : "보통", "DB 시간은 비슷하고 여러 외부 호출의 평균 시간이 늘었어요.",
      "문제 직전에 새 버전이 관측되지 않았어요.", ...(busy ? [busyExternalReason(load, ctx.cpu_high)] :
        ctx.timeout_step ? ["한 단계에서 시간 초과가 반복됐어요."] : [])), busy };
  // Deploy timing alone is one clue; a measured idle server is the second.
  if (justDeployed && (cpu.length > 0 || queue != null) && !busy && !(ratio != null && ratio >= 3) &&
      !input.stall && !input.interruptions && input.kind !== "unconfirmed") {
    const load = [cpu.length > 0 && "서버 CPU 최대 " + Math.round(Math.max(...cpu)) + "%",
      queue != null && "처리 전 대기 " + Math.round(queue) + "%"].filter(Boolean).join(", ");
    return { ...diagnosis("release", "보통", deployTiming,
      "그 뒤 " + load + "로 과부하 근거가 없어요."),
      title: "새 버전 배포 직후 시작 — 코드 원인 가능성 높음" };
  }
  // A busy server leaves the deploy as one clue among others, so the server check stays.
  if (recentVersion && !busy && peers != null && peers <= 1 && ratio != null && ratio >= 0.5 && ratio <= 1.5) {
    if (releaseVersion)
      return diagnosis("release", "보통", "새 버전의 첫 기록 뒤 30분 안에 시작됐어요.", "영향을 받은 기능이 한두 개예요.", "앱 분당 요청은 평소 수준이에요.");
    if (timestampVersion)
      return diagnosis("restart", "낮음", "시각형 버전이 처음 기록된 뒤 30분 안에 시작됐어요.", "코드 배포 여부는 확인이 필요해요.");
  }
  return { ...diagnosis("unknown", "낮음", "현재 기록만으로 원인을 가릴 수 없어요.", "서버 CPU·메모리·DB 시간 확인이 필요해요."), busy };
}
