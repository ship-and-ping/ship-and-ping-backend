/**
 * 앱 홈, 앱 개요, 웹 첫 화면, 웹 개요의 첫 문장과 막대 계산(V2-T19). 네 화면이 같은 판단을 쓰게 여기 한 곳에 둔다.
 * 기록이 없거나, 하루 넘게 오지 않았거나, 새로 불러오지 못했으면 괜찮다고 말하지 않고 아는 것과 할 일만 말한다.
 * 숫자는 모두 이미 받은 기록에서만 온다. 문제 한 건의 제목과 막대 모양은 문제 화면의 계산(issue-scene.ts)을 그대로 쓴다.
 */
import type { AppSummary, OpenIssue } from "./data";
import { day, heartbeat } from "./incident-view";
import { headline, minRecorded, type Bar, type Bars, type Headline, type SceneSky } from "./issue-scene";
import { periodName } from "./MonitorToolbar";
import { approximateDuration, summarize, type Feature, type Incident, type Monitor } from "./monitor-data";
import { displayText } from "./normalize";
import { formatMetric } from "./server-data";

const num = (n: number) => n.toLocaleString("ko-KR");
// 끊기지 않는 빈칸: "오후"와 시각이 두 줄로 갈라지지 않게 한다
const clock = (ms: number) => new Date(ms).toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Seoul" }).replace(" ", "\u00a0");

/** 지난 시간 한 덩어리. 하루가 넘으면 날짜로 쓴다. */
export function ago(at: string, now = Date.now()) {
  const m = Math.max(0, Math.floor((now - Date.parse(at)) / 60000));
  if (m < 1) return "방금";
  if (m < 60) return m + "분 전";
  if (m < 1440) return Math.floor(m / 60) + "시간 전";
  return new Date(at).toLocaleDateString("ko-KR", { month: "long", day: "numeric", timeZone: "Asia/Seoul" });
}
function lasting(at: string, now: number) {
  const m = Math.floor((now - Date.parse(at)) / 60000);
  return m < 1 ? "방금 시작됐어요." : (m < 60 ? m + "분" : m < 1440 ? Math.floor(m / 60) + "시간" : Math.floor(m / 1440) + "일") + "째예요.";
}

/* ---------- 가장 급한 문제 ---------- */

// 앱 전체가 멈춘 것, 안 되는 것, 느린 것, 결과를 모르는 것 순서
const rank: Record<Incident["kind"], number> = { silent: 0, failure: 1, slow: 2, unconfirmed: 3 };
const failedShare = (i: Pick<Incident, "metric_worst" | "metric_at_open">) => {
  const m = i.metric_worst ?? i.metric_at_open;
  return m?.total && m.failures ? m.failures / m.total : 0;
};
/** 급한 것부터: 종류, 실패한 비율, 최근에 시작한 것 순서. 원래 배열은 그대로 둔다. */
export function urgentFirst<T>(list: readonly T[], of: (item: T) => Incident): T[] {
  return [...list].sort((x, y) => {
    const a = of(x), b = of(y);
    return rank[a.kind] - rank[b.kind] || failedShare(b) - failedShare(a) || Date.parse(b.opened_at) - Date.parse(a.opened_at);
  });
}

/* ---------- 첫 문장 ---------- */

export interface Scene {
  sky: SceneSky | "none";
  /** 제목의 굵은 부분 색. 주황은 문제, 초록은 괜찮음에만 쓴다 */
  tone: "bad" | "ok" | "plain";
  /** 양 그림이 화면 낭독기에 읽어 주는 말 */
  label: string;
  head: Headline;
  why: string;
  /** 진한 단추. 할 일이 없으면 두지 않는다 */
  action?: { to: string; label: string };
}
const good = { sky: "clear", tone: "ok", label: "괜찮아요" } as const;
const bad = { sky: "dusk", tone: "bad", label: "문제 있어요" } as const;
const unsure = { sky: "none", tone: "plain", label: "아직 괜찮은지 몰라요" } as const;

const appPath = (id: string) => "/apps/" + encodeURIComponent(id);
const sentence = (i: Incident, f?: Feature) => {
  const h = headline(i, f ?? heartbeat);
  return (h.lead + " " + h.strong + h.tail).trim() + ".";
};
/** 새로 읽지 못했을 때의 말. 그때는 괜찮았어도 지금도 괜찮다고는 하지 않는다. */
const past = (at: number, strong = "괜찮았어요"): Scene => ({ ...unsure, head: { lead: clock(at) + "에 확인했을 때는", strong, tail: "" }, why: "지금은 어떤지 아직 몰라요." });

/** bad: 열린 문제, wait: 첫 기록 전, stale: 하루 넘게 기록 없음, ok: 하루 안에 기록이 왔고 열린 문제 없음 */
export type AppState = "bad" | "wait" | "stale" | "ok";
export const appState = (app: AppSummary, now = Date.now()): AppState => app.issues ? "bad" : !app.first_record_at ? "wait"
  : !(now - Date.parse(app.last ?? app.first_record_at) < day) ? "stale" : "ok";
/** 앱 한 줄의 작은 글. 목록은 실패 비율과 사용 수를 몰라 괜찮다고 하지 않고 기록이 온다고만 한다 */
export function appLine(app: AppSummary, fresh = true, now = Date.now()) {
  const state = appState(app, now);
  const last = app.first_record_at ? "마지막 기록 " + ago(app.last ?? app.first_record_at, now) : "기록 없음";
  return { state, text: { bad: "문제 " + app.issues + "개", wait: "기록을 기다려요", stale: "하루 넘게 기록이 없어요", ok: fresh ? "기록이 오고 있어요" : "지금은 몰라요" }[state], last };
}
/** 기록이 없는 앱은 연결 화면으로, 나머지는 개요로 */
export const appTo = (app: AppSummary) => appPath(app.id) + (app.first_record_at ? "" : "/connect");

export type AppIssueItem = OpenIssue & { app: AppSummary };
/** 모든 앱의 열린 문제를 급한 순서로. 기록 끊김은 DB에 기능이 없어 앱 전체의 일로 부른다 */
export const openIssues = (apps: AppSummary[]): AppIssueItem[] =>
  urgentFirst(apps.flatMap(app => (app.open ?? []).map(item => ({ app, ...item, ...(item.incident.kind === "silent" && { feature: heartbeat }) }))), item => item.incident);
// data.ts가 받는 순서(종류 이름순)
const received: Incident["kind"][] = ["failure", "silent", "slow", "unconfirmed"];
/**
 * 받은 것만으로 그 앱의 가장 급한 문제를 정확히 고를 수 있는지. 덜 받았어도 가장 급한 종류를 끝까지 받았으면 안다.
 * 열린 기록 끊김은 앱마다 하나뿐이라 받았으면 그것이 가장 급하다.
 */
function sureFirst({ issues, open = [] }: AppSummary) {
  if (issues <= open.length) return true;
  const first = urgentFirst(open, item => item.incident)[0]?.incident.kind;
  return first === "silent" || (!!first && open.some(item => received.indexOf(item.incident.kind) > received.indexOf(first)));
}

/** 앱이 하나 이상일 때의 홈. fresh가 거짓이면 마지막으로 읽은 때(at)의 말로 바꾼다. */
export function homeScene(apps: AppSummary[], { at, fresh, now = Date.now() }: { at: number; fresh: boolean; now?: number }): Scene {
  const of = (state: AppState) => apps.filter(app => appState(app, now) === state);
  const name = (list: AppSummary[]) => displayText(list[0].name);
  const troubled = of("bad"), stale = of("stale"), waiting = of("wait"), fine = of("ok");
  if (troubled.length) {
    const total = troubled.reduce((sum, app) => sum + app.issues, 0);
    const first = openIssues(apps)[0];
    const head = { lead: troubled.length === 1 ? name(troubled) + "에" : "앱 " + troubled.length + "개에", strong: total === 1 ? "문제가 생겼어요" : "문제 " + num(total) + "개가 생겼어요", tail: "" };
    if (!first || !apps.every(sureFirst)) return { ...bad, head, why: "문제가 많아 가장 급한 것을 여기서 고르지 못했어요. 목록에서 확인해 주세요.",
      action: { to: appPath((first?.app ?? troubled[0]).id) + "/issues", label: "문제 목록 보기" } };
    return { ...bad, head,
      why: (troubled.length > 1 ? displayText(first.app.name) + ": " : "") + sentence(first.incident, first.feature) + " " + lasting(first.incident.opened_at, now),
      action: { to: appPath(first.app.id) + "/issues/" + encodeURIComponent(first.incident.id), label: total === 1 ? "문제 보기" : "가장 급한 문제 보기" } };
  }
  const rest = fine.length && fresh ? " 다른 앱 " + fine.length + "개는 열린 문제가 없어요." : "";
  const check = (list: AppSummary[]) => ({ to: appPath(list[0].id) + "/connect", label: "연결 확인하기" });
  if (stale.length) return { ...unsure, head: { lead: stale.length === 1 ? name(stale) + "에" : "앱 " + stale.length + "개에", strong: "하루 넘게 기록이 없어요", tail: "" },
    why: "쓴 사람이 없었거나 연결이 끊겼을 수 있어요." + rest, action: check(stale) };
  if (waiting.length) return { ...unsure, label: "첫 기록을 기다려요", head: { lead: waiting.length === 1 ? name(waiting) + "의" : "앱 " + waiting.length + "개의", strong: "첫 기록을 기다려요", tail: "" },
    why: "연결한 앱을 한 번 써 보면 1분 안에 기록이 와요." + rest, action: check(waiting) };
  if (!fresh) return past(at, "열린 문제가 없었어요");
  const newest = apps.map(app => app.last ?? app.first_record_at ?? "").sort().at(-1)!;
  // 목록은 열린 문제와 마지막 기록만 안다. 실패 비율과 사용 수는 개요가 보므로 여기서 잘 돌아간다고 하지 않는다
  return { ...good, label: "열린 문제가 없어요", head: { lead: apps.length === 1 ? name(apps) + "에" : "앱 " + apps.length + "개 모두", strong: "열린 문제가 없어요", tail: "" },
    why: "마지막 기록은 " + ago(newest, now) + "이에요. " + clock(at) + "에 확인했어요." };
}

/* ---------- 앱 개요 ---------- */

const visibleOf = (data: Monitor) => data.features.filter(f => !f.hidden);
export const featureOf = (data: Monitor, i: Incident): Feature | undefined => i.kind === "silent" ? heartbeat : data.features.find(f => f.id === i.feature_id);
/** 실패 경보 기준과 같은 값(기능명세서 실패 경보: 5건 이상에서 20% 이상). 이보다 많이 실패했으면 열린 문제가 없어도 괜찮다고 하지 않는다 */
const failing = (s: { eligible: number; failures: number }) => s.failures > 0 && s.failures / s.eligible >= .2;
const enough = 5;
/** 이보다 적게 썼으면 괜찮은지 말하지 않는다 */
const fewest = 4;

export function overviewScene(data: Monitor, { base, days = 1, at, fresh }: { base: string; days?: number; at: number; fresh: boolean }): Scene {
  const open = urgentFirst(data.incidents.filter(i => i.status === "open"), i => i);
  const first = open[0];
  const last = data.versions.map(v => v.last_seen_at).sort().at(-1);
  const seen = last && "마지막 기록은 " + ago(last, data.now) + "이에요.";
  const broken = !!last && !(data.now - Date.parse(last) < day), lost = "그 뒤로 하루 넘게 기록이 없어요. 쓴 사람이 없었거나 연결이 끊겼을 수 있어요.";
  if (first) {
    const f = featureOf(data, first), age = lasting(first.opened_at, data.now);
    return { ...bad, head: open.length === 1 ? headline(first, f ?? heartbeat) : { lead: "열린 문제가", strong: num(open.length) + "개 있어요", tail: "" },
      why: [open.length > 1 && sentence(first, f), age, seen, broken && first.kind !== "silent" && lost].filter(Boolean).join(" "),
      action: { to: base + "/issues/" + encodeURIComponent(first.id), label: open.length === 1 ? "문제 보기" : "가장 급한 문제 보기" } };
  }
  const ids = new Set(visibleOf(data).map(f => f.id));
  const sum = summarize(data.stats.filter(r => ids.has(r.feature_id)));
  const connect = { to: base + "/connect", label: "연결 확인하기" };
  const span = "최근 " + periodName(days);
  if (broken) return { ...unsure, head: { lead: "하루 넘게", strong: "기록이 없어요", tail: "" },
    why: seen + " 쓴 사람이 없었거나 연결이 끊겼을 수 있어요.", action: connect };
  // 버전 신호만 오고 아직 쓴 적이 없는 앱도 첫 기록을 기다리는 중이다
  if (!data.stats.length && (!last || !data.features.length)) return { ...unsure, label: "첫 기록을 기다려요", head: { lead: "첫 기록을", strong: "기다리고 있어요", tail: "" },
    why: "연결을 마치고 앱을 한 번 써 보면 1분 안에 첫 기록이 와요.", action: connect };
  const none = "열린 문제는 없어요.";
  if (!sum.total) return { ...unsure, head: { lead: span + " 동안", strong: "쓴 기록이 없어요", tail: "" }, why: [none, seen].filter(Boolean).join(" ") };
  if (!sum.eligible) return { ...unsure, head: { lead: span + " " + num(sum.total) + "번은", strong: "결과를 알 수 없어요", tail: "" }, why: none };
  if (failing(sum)) return { ...unsure, head: { lead: span + " " + num(sum.eligible) + "번 중", strong: num(sum.failures) + "번 실패", tail: "했어요" },
    why: none + " 어떤 기능인지 확인해 보세요.", action: { to: base + "/features", label: "기능 보기" } };
  if (sum.total < fewest) return { ...unsure, head: { lead: span + " 기록이", strong: num(sum.total) + "번뿐이에요", tail: "" }, why: none + " 더 써 보면 괜찮은지 알려 드릴게요." };
  if (sum.eligible < fewest) return { ...unsure, head: { lead: span + " " + num(sum.total) + "번 중 " + num(sum.total - sum.eligible) + "번은", strong: "결과를 알 수 없어요", tail: "" }, why: none };
  if (!fresh) return past(at);
  const left = sum.total - sum.eligible;
  return { ...good, head: { lead: span + " " + num(sum.eligible) + "번 중", strong: sum.failures ? num(sum.successes) + "번 성공" : "모두 성공", tail: "했어요" },
    why: [sum.median != null && "보통 " + approximateDuration(sum.median) + " 걸려요.", left > 0 && "성공과 실패로 셀 수 없는 " + num(left) + "번은 뺐어요.", seen].filter(Boolean).join(" ") };
}

/* ---------- 개요 막대 ---------- */

const minute = 60_000, hour = 60 * minute, seoul = 9 * hour;
const slots = (days: number) => days === 7 ? { size: day, count: 7, each: "하루씩" } : days === 1 ? { size: 2 * hour, count: 12, each: "2시간씩" } : { size: 5 * minute, count: 12, each: "5분씩" };
/**
 * 기간 전체의 사용 수를 문제 화면과 같은 막대로. 주황은 문제가 열려 있었거나 실패가 경보 기준만큼 많았던 칸이다.
 * 실패가 조금 섞인 칸은 회색으로 두고 글자로 읽어 준다. 칸은 한국 시간에 맞춰 자르고, 받은 기간보다 앞서는 칸은 그리지 않는다.
 */
export function overviewBars(data: Monitor, days = 1): Bars | null {
  const { size, count, each } = slots(days);
  const slotOf = (ms: number) => Math.floor((ms + seoul) / size), startOf = (n: number) => n * size - seoul;
  const ids = new Set(visibleOf(data).map(f => f.id));
  const current = slotOf(data.now), first = current - count + 1;
  const rows = new Map<number, Monitor["stats"]>();
  for (const row of data.stats) {
    const key = slotOf(Date.parse(row.bucket));
    if (!ids.has(row.feature_id) || !row.total || key < first || key > current) continue;
    const list = rows.get(key);
    if (list) list.push(row); else rows.set(key, [row]);
  }
  if (rows.size < minRecorded) return null;
  // 막 시작한 칸에 아직 기록이 없으면 '기록 없음'이 아니라 모으는 중이라 그리지 않는다
  const last = rows.has(current) ? current : current - 1;
  const troubles = data.incidents.filter(i => i.status !== "dismissed" && (i.kind === "silent" || ids.has(i.feature_id ?? "")))
    .map(i => [Date.parse(i.opened_at), i.closed_at ? Date.parse(i.closed_at) : data.now] as const);
  const name = (at: number) => days === 7 ? new Date(at).toLocaleDateString("ko-KR", { month: "long", day: "numeric", timeZone: "Asia/Seoul" })
    : days === 1 ? new Date(at).toLocaleTimeString("ko-KR", { hour: "numeric", timeZone: "Asia/Seoul" }) : clock(at);
  const cells = Array.from({ length: last - first + 1 }, (_, n) => {
    const at = startOf(first + n), here = rows.get(first + n);
    const time = name(at) + (days === 1 ? "부터" : "");
    if (!here) return { at, total: 0, bad: false, label: time + " 기록 없음" };
    const s = summarize(here);
    return { at, total: s.total, bad: (s.eligible >= enough && failing(s)) || troubles.some(([from, to]) => from < at + size && to >= at),
      label: time + " " + num(s.total) + "번 " + (s.failures ? "중 " + num(s.failures) + "번 실패" : s.successes === s.total ? "모두 성공" : "중 실패 없음") };
  });
  const top = Math.max(...cells.map(c => c.total));
  return { bars: cells.map((c): Bar => ({ at: c.at, label: c.label, size: c.total / top, tone: !c.total ? "none" : c.bad ? "bad" : "plain" })),
    from: days === 1 && cells[0].at + seoul < Math.floor((data.now + seoul) / day) * day ? "어제 " + name(cells[0].at) : name(cells[0].at), to: "지금",
    name: "최근 " + periodName(days) + " 사용 기록, " + each };
}

/* ---------- 서버와 지난 문제 한 줄 ---------- */

export function serverFacts(data: Monitor, days = 1) {
  const slot = [...(data.serverSeries?.[days] ?? [])].sort((a, b) => b.slot - a.slot)
    .find(s => s.peaks.system_cpu_pct != null || s.peaks.process_cpu_pct != null);
  const cpu = slot?.peaks.system_cpu_pct ?? slot?.peaks.process_cpu_pct, memory = slot?.peaks.mem_used_pct, own = slot?.peaks.process_mem_mb;
  if (cpu == null) return null;
  return { busy: cpu >= 90, facts: [(slot!.peaks.system_cpu_pct == null ? "프로세스 CPU " : "CPU ") + formatMetric(cpu, "%"),
    memory != null && "메모리 " + formatMetric(memory, "%"), own != null && "앱 메모리 " + formatMetric(own, "MB")].filter((v): v is string => !!v) };
}
export function pastLine(data: Monitor) {
  const list = data.incidents.filter(i => i.status !== "open");
  const solved = list.filter(i => i.status === "resolved").length;
  return { list, text: !list.length ? "지난 문제가 없어요." : solved === list.length ? num(list.length) + "개 있었고 모두 해결됐어요." : num(list.length) + "개 가운데 " + num(solved) + "개는 해결을 확인했어요." };
}
