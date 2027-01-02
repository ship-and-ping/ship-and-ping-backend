/**
 * 문제 화면의 첫 화면 글과 막대 계산. 앱 모드(V2-T16)와 웹(V2-T17)이 함께 쓴다. 화면에는 제목 한 문장, 원인 한 문장, 막대만 둔다.
 * 숫자는 모두 이미 받은 기록(Monitor)에서만 온다. 모르는 것은 모른다고 쓰고, 기록이 없는 칸은 성공으로 세지 않는다.
 */
import { jobReasonFallback } from "./ai-reasons";
import { aiCommandNotice, looksLikeCommand, stripBidi, workingStatuses, type AiReportState } from "./ai-report-api";
import { dismissScope, issueContext, recoveryKind, slowHealthyBound, title as issueTitle } from "./incident-view";
import { volumeUnverifiedMessage } from "./issue-prompt";
import { josa } from "./josa";
import { approximateDuration, summarize, type Feature, type Incident, type Monitor } from "./monitor-data";
import { displayText } from "./normalize";

const num = (n: number) => n.toLocaleString("ko-KR");

/* ---------- 하늘 ---------- */

/** dusk: 아직 나아지지 않음(문제, 잠잠해짐, 닫음). clear: 해결을 확인함. 해결이 아니면 어떤 경우에도 clear를 쓰지 않는다. */
export type SceneSky = "dusk" | "clear";

/** 이 문제는 해결됐지만 같은 기능에 다른 열린 문제가 있나. 그러면 '다시 잘 돼요'라고 하지 않는다. */
export const hasOtherOpen = (i: Incident, incidents: Incident[]) =>
  incidents.some(other => other.id !== i.id && other.status === "open" && (other.feature_id === i.feature_id || other.kind === "silent"));

/* ---------- 제목 한 문장 ---------- */

/** lead는 본문색, strong은 상태색 굵게, tail은 본문색. 이어 읽으면 한 문장이다. */
export interface Headline { lead: string; strong: string; tail: string }

/** 신호 끊김의 제목. 공용 제목의 '살아 있음 신호'는 개발자 말이라 이 화면에서는 쉬운 말로 쓴다. */
export const silentTitle = "앱에서 소식이 끊겼어요";

/** 공용 제목(incident-view title)을 기능 이름이 든 앞부분과 나머지로 나눈다. 이름과 조사는 떼지 않는다. */
function split(text: string, name: string): Headline {
  const cut = text.indexOf(" ", text.startsWith(name) ? name.length : 0);
  return cut < 0 ? { lead: "", strong: text, tail: "" } : { lead: text.slice(0, cut), strong: text.slice(cut + 1), tail: "" };
}

export function headline(i: Incident, f: Feature, otherOpen = false): Headline {
  const name = displayText(f.name);
  const subject = josa(name, "이/가");
  if (i.status === "resolved") {
    if (otherOpen) return { lead: "이 문제는 해결됐지만", strong: "다른 문제가 있어요", tail: "" };
    if (i.kind === "silent") return { lead: "앱에서 소식이", strong: "다시 왔어요", tail: "" };
    return { lead: subject, strong: i.kind === "slow" && i.metric_at_open?.slow_rule !== "saturation" ? "다시 빨라졌어요" : "다시 잘 돼요", tail: "" };
  }
  if (i.status === "quiet") return { lead: i.kind === "silent" ? "기록 끊김이" : name + " 문제가", strong: "잠잠해졌어요", tail: "" };
  if (i.status === "dismissed") return { lead: i.kind === "silent" ? "기록 끊김을" : name + " 문제를", strong: "문제 아님으로 닫았어요", tail: "" };
  if (i.kind === "silent") return split(silentTitle, "앱에서");
  const opening = i.metric_at_open, m = i.metric_worst ?? opening;
  const special = opening?.source === "external" || opening?.stall || opening?.interruptions || m?.stall || m?.interruptions ||
    opening?.consecutive || opening?.failure_rule === "client_error_surge";
  if (i.kind === "failure" && !special && m?.total && m.failures)
    return { lead: subject + " " + num(m.total) + "번 중", strong: num(m.failures) + "번 실패", tail: "했어요" };
  if (i.kind === "slow" && opening?.slow_rule !== "saturation" && m?.p50 != null && Number.isFinite(m.p50))
    return { lead: subject + " " + approximateDuration(m.p50) + "로", strong: "느려졌어요", tail: "" };
  return split(issueTitle(f, i), name);
}

/* ---------- 원인 한 문장 ---------- */

/** unsure: 모른다거나 확신이 낮다는 말. 접지 않고 첫 화면에 늘 보인다. */
export interface Cause { text: string; unsure?: string }
type AiRead = { state: AiReportState | null | undefined; failed: boolean; finished: { report: { summary: string; confidence: "high" | "medium" | "low" } } | null };
type Context = Pick<ReturnType<typeof issueContext>, "after" | "proof" | "input">;

const stop = (text: string) => /[.!?]$/.test(text) ? text : text + ".";
/** 쉽앤핑 판정 제목을 문장으로. 이름씨로 끝나는 제목은 단정으로 읽혀 추정인 말로 바꾼다. */
export function verdictSentence(title: string) {
  if (/요$/.test(title)) return title + ".";
  const [first, second] = title.split(" — ");
  if (second) return first.startsWith("새 버전 배포 뒤") ? "새 버전 배포 뒤 여러 기능이 함께 느려졌어요. 배포한 코드가 원인일 수 있어요."
    : "새 버전 배포 직후에 시작됐어요. 배포한 코드가 원인일 수 있어요.";
  return josa(title, "으로/로") + " 보여요.";
}

type Diagnosis = { type: string; title: string; confidence: string; reasons: string[] };
/**
 * 문제 화면에 쓰는 쉽앤핑 판정 문구. 원문은 요청문(코딩 AI가 읽음)에 그대로 두고, 화면에서만 쉬운 말로 바꾼다:
 * '종류 불명으로 보여요'는 "원인을 아직 가리지 못했어요", '확신 낮음'은 "아직 확실하지 않아요".
 */
export function appVerdict(d: Diagnosis) {
  return {
    title: d.type === "unknown" ? "원인을 아직 가리지 못했어요" : d.title,
    sure: d.confidence === "낮음" ? "아직 확실하지 않아요" : "확신 " + d.confidence,
    reasons: d.reasons,
  };
}

/**
 * verdict는 appVerdict가 쉬운 말로 바꾼 판정, known은 원인을 가렸는지(종류 불명이 아님), low는 판정 확신이 낮은지.
 * ai는 조사 기능이 있는 문제에서만 준다.
 */
export function causeLine({ incident: i, ctx, verdict, known, low, ai, otherOpen = false, list = "홈" }: {
  incident: Incident; ctx: Context; verdict: string; known: boolean; low: boolean; ai?: AiRead; otherOpen?: boolean; /** 열린 문제를 볼 수 있는 화면 이름 */ list?: string;
}): Cause {
  if (i.status === "resolved") {
    if (otherOpen) return { text: list + "에서 열린 문제를 확인해 주세요." };
    if (i.kind === "silent") return { text: "기록이 다시 들어오고 있어요." };
    const slow = i.kind === "slow";
    // 과부하와 멈춤은 최근 5번이 아니라 다른 기준으로 해결된다(AppMode의 closedText와 같은 구분)
    if (ctx.input.saturation) return { text: "과부하가 풀린 것을 확인했어요." };
    if (ctx.input.stall) return { text: "완료 흐름이 돌아왔어요." };
    const how = recoveryKind(i);
    if (how === "release") return { text: !slow && ctx.after.total > 0 && ctx.after.successes === ctx.after.total
      ? "새 버전에서 " + num(ctx.after.total) + "번 모두 성공했어요."
      : slow ? "새 버전에서 최근 5번이 모두 평소 속도로 끝났어요." : "새 버전에서 최근 5번이 모두 성공했어요." };
    if (how === "same_version") return { text: slow ? "배포 없이 평소 속도로 돌아왔어요." : "배포 없이 다시 성공하고 있어요." };
    return { text: "해결된 것을 기록으로 확인했어요." };
  }
  if (i.status === "quiet") return ctx.proof?.volume_unverified ? { text: "", unsure: volumeUnverifiedMessage }
    : { text: "2시간 동안 기준을 넘지 않았어요.", unsure: "고쳐졌는지는 확인하지 못했어요." };
  if (i.status === "dismissed") return { text: dismissScope(i.kind) };
  if (i.kind === "silent") return { text: "다음 신호를 기다리고 있어요. 앱과 서버가 켜져 있는지 확인해 주세요." };
  if (ai?.finished) {
    const { summary, confidence } = ai.finished.report;
    const text = stripBidi(summary).trim();
    if (!text) return { text: "", unsure: "AI가 원인을 찾지 못했어요." };
    // AI가 쓴 글은 확신이 높아도 추정이라고 밝힌다. 명령이나 주소처럼 보이면 실행 전에 확인하라는 말도 접지 않는다(ADR 2026-12-08 7.3)
    const unsure = [confidence === "low" && "AI도 확신이 낮아요. 추측일 수 있어요.", looksLikeCommand(text) && aiCommandNotice].filter(Boolean).join(" ");
    return { text: "AI 추정: " + stop(text), ...(unsure && { unsure }) };
  }
  if (ai && ai.state === undefined && !ai.failed) return { text: "원인을 확인하고 있어요." };
  const working = ai?.state && workingStatuses.includes(ai.state.status);
  const gaveUp = ai?.failed ? "AI 보고서를 불러오지 못했어요."
    : ai?.state?.status === "failed" || ai?.state?.status === "skipped" ? jobReasonFallback : "";
  if (!known) return { text: working ? "AI가 조사하는 중이에요." : "", unsure: [verdict + ".", gaveUp].filter(Boolean).join(" ") };
  const unsure = [low && "아직 확실하지 않아요.", gaveUp].filter(Boolean).join(" ");
  return { text: verdictSentence(verdict), ...(unsure && { unsure }) };
}

/* ---------- 막대 ---------- */

const slot = 300_000;
/** 막대는 많아야 12개(5분씩 1시간). */
export const maxBars = 12;
/** 기록이 있는 칸이 이보다 적으면 흐름을 말할 수 없어 그래프를 숨긴다. */
export const minRecorded = 3;

/** none: 기록 없음. 성공으로 그리지 않는다. */
export type BarTone = "plain" | "bad" | "good" | "none";
export interface Bar { at: number; tone: BarTone; /** 0~1. 0에서 시작하는 실제 비율 */ size: number; label: string }
export interface Bars { bars: Bar[]; from: string; to: string; name: string }

const clock = (ms: number) => new Date(ms).toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Seoul" });

/**
 * 문제 기능의 5분 기록으로 막대를 만든다. 지금 앱이 받는 기록은 문제가 열리기 30분 전(결과 미확인은 1시간 전)부터라,
 * 그 앞은 '기록 없음'이 아니라 아예 그리지 않고 축 글자를 그린 길이에 맞춘다.
 * 바깥 확인 문제는 이 기능의 기록이 아니라 바깥에서 본 결과로 열려서 그리지 않는다.
 */
export function issueBars(data: Pick<Monitor, "stats" | "now">, f: Feature, i: Incident): Bars | null {
  if (i.kind === "silent" || i.metric_at_open?.source === "external") return null;
  const closed = i.closed_at ? Date.parse(i.closed_at) : NaN;
  const live = !(Number.isFinite(closed) && data.now - closed > (maxBars - 1) * slot);
  // 막 시작한 5분 칸에 아직 기록이 없으면 '기록 없음'이 아니라 아직 모으는 중이라 그리지 않는다
  const current = Math.floor((live ? data.now : closed) / slot);
  const last = data.stats.some(r => r.feature_id === f.id && Math.floor(Date.parse(r.bucket) / slot) === current) ? current : current - 1;
  const received = Math.ceil((Date.parse(i.opened_at) - (i.kind === "unconfirmed" ? 3_600_000 : 1_800_000)) / slot);
  const first = Math.max(last - maxBars + 1, received);
  if (!(last - first + 1 >= minRecorded)) return null;

  const rows = new Map<number, Monitor["stats"]>();
  for (const row of data.stats) {
    if (row.feature_id !== f.id) continue;
    const key = Math.floor(Date.parse(row.bucket) / slot);
    if (key >= first && key <= last) rows.set(key, [...(rows.get(key) ?? []), row]);
  }
  const slow = i.kind === "slow";
  const surge = i.metric_at_open?.failure_rule === "client_error_surge";
  const opening = i.metric_at_open ?? i.metric_worst;
  const limit = opening?.slow_rule === "no_baseline" ? opening.floor_ms ?? 2000
    : slowHealthyBound(opening?.threshold ?? f.slow_threshold_ms, opening?.baseline_p95 ?? Infinity, opening?.baseline_p50 ?? opening?.baseline ?? Infinity, opening?.slow_rule);

  const cells = Array.from({ length: last - first + 1 }, (_, n) => {
    const at = (first + n) * slot, time = clock(at);
    const here = rows.get(first + n) ?? [];
    const sum = summarize(here);
    if (!sum.total) return { at, value: 0, bad: false, label: time + " 기록 없음" };
    if (slow) return sum.median == null ? { at, value: 0, bad: false, label: time + " 걸린 시간 기록 없음" }
      // 30초를 넘으면 정확한 값이 없어 30초 높이로 그리고 글자는 '30초 초과'다.
      : { at, value: Math.min(sum.median, 30_000), bad: sum.median > limit, label: time + " " + approximateDuration(sum.median) };
    const unconfirmed = i.kind === "unconfirmed";
    // 4xx 급증은 판정과 같이 401·403·429를 뺀다. 나누어 받지 못한 기록이면 문제인지 모른다고 쓴다
    if (surge && here.some(r => r.client_errors && r.excluded_client_errors == null))
      return { at, value: sum.total, bad: false, label: time + " " + num(sum.total) + "번, 4xx 종류 기록 없음" };
    const counted = here.reduce((n, r) => n + (r.client_errors ?? 0) - (r.excluded_client_errors ?? 0), 0);
    const bad = unconfirmed ? sum.unconfirmed : surge ? counted : sum.failures;
    const word = unconfirmed ? "결과 미확인" : surge ? "4xx 응답" : "실패";
    return { at, value: sum.total, bad: bad > 0, label: time + " " + num(sum.total) + "번 " +
      (bad ? "중 " + num(bad) + "번 " + word : sum.successes === sum.total ? "모두 성공" : "중 " + word + " 없음") };
  });
  if (cells.filter(c => c.value > 0).length < minRecorded) return null;

  const top = Math.max(...cells.map(c => c.value));
  // 해결된 문제에서 마지막으로 나빴던 칸 뒤의 기록만 초록이다. 지난 실패는 실패로 남긴다.
  const lastBad = cells.map(c => c.bad).lastIndexOf(true);
  const openedAt = Date.parse(i.opened_at);
  const bars = cells.map((c, n): Bar => ({ at: c.at, label: c.label, size: c.value / top,
    tone: !c.value ? "none" : c.bad ? "bad" : i.status === "resolved" && n > lastBad && c.at + slot > openedAt ? "good" : "plain" }));
  const span = bars.length * 5;
  const from = live ? (span === 60 ? "1시간 전" : span + "분 전") : clock(bars[0].at);
  return { bars, from, to: live ? "지금" : clock(closed),
    name: (live ? "최근 " + (span === 60 ? "1시간" : span + "분") : from + "부터") + " " + (slow ? "걸린 시간" : "사용 기록") + ", 5분씩" };
}
