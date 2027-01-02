import { errorKind, errorName, stepName } from "./normalize";
import { useCallback, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams } from "react-router-dom";
import { Copy } from "./Connect";
import { InstallBanner } from "./InstallGuide";
import { Outcomes, Samples, status, StatusBadge } from "./IncidentSummary";
import { ChatEntry } from "./Chat";
import { periodDays, rangeText, type ChatPeriod } from "./chat-api";
import type { Gateway } from "./data";
import { CurrentAppName } from "./Layout";
import { Chart } from "./Chart";
import { MonitorToolbar, periodName } from "./MonitorToolbar";
import { SpeedInsights } from "./SpeedInsights";
import { ProfileSettings } from "./ProfileSettings";
import { formatMetric, serverMetrics } from "./server-data";
import { Card, Chips, EmptyState, ErrorState, Icon, InAppFrame, LoadingState, PageHead, StatCard, StatePill, StatRow } from "./ui";
import "./styles/dashboard.css";
import { displayText } from "./normalize";
import { failureKind, failureText } from "./net";
import { WebIssue, WebIssueMissing, WebIssueScene } from "./WebIssue";
import { buildIssuePrompt, displayVersion } from "./issue-prompt";
import {
  summarize,
  failureRate,
  approximateDuration,
  usualDuration,
  type Monitor,
  type Feature,
  type Incident,
} from "./monitor-data";
import { closedLine, copyPromptLabel, day, details, heartbeat, issueContext, kindName, observedAt, route, time, title, when } from "./incident-view";

type AppRef = { id: string; name: string };
/** 앱 단위 기록을 함께 쓰는 네 페이지. 주소만 다르고 같은 조회 결과를 본다. */
export type MonitorView = "overview" | "issues" | "features" | "server";
// 한 페이지에 섹션이 모여 있던 때의 주소(#features, #issues)를 새 페이지로 잇는다.
const legacyAnchors: Record<string, string> = { "#features": "/features", "#issues": "/issues" };
/** 근거 칩 주소가 정한 그래프 기간과 강조 구간(chat-api.ts chatLinkPath의 짝). 모양이 틀리면 없다고 본다. */
export interface ChartFocus { days: number; from: string; to: string }
export function chartFocus(search: string): ChartFocus | null {
  const query = new URLSearchParams(search);
  const period = query.get("period") as ChatPeriod | null, from = query.get("from"), to = query.get("to");
  if (!period || !Object.hasOwn(periodDays, period) || !from || !to) return null;
  if (Number.isNaN(Date.parse(from)) || Number.isNaN(Date.parse(to)) || Date.parse(to) < Date.parse(from)) return null;
  return { days: periodDays[period], from, to };
}
/** 그래프 위 근거 구간 띠. 그래프(Chart.tsx)는 B2 범위 밖이라 그리지 않고, 구간을 글로 알린다. */
function FocusBand({ focus }: { focus: ChartFocus }) {
  return <p className="chat-focus sp-note" role="status">
    <strong>AI 비서 답의 근거 구간</strong><span>{rangeText(focus.from, focus.to)} · 한국 시간</span>
  </p>;
}
export function MonitorRoute({ api, view = "overview" }: { api: Gateway; view?: MonitorView }) {
  const { id = "", feature, issue } = useParams();
  const { hash, search } = useLocation();
  if (view === "overview" && !feature && !issue && legacyAnchors[hash])
    return <Navigate replace to={"/apps/" + encodeURIComponent(id) + legacyAnchors[hash]} />;
  // AI 비서 근거 칩이 연 주소(?period=24h&from=…&to=…)면 그 기간으로 열고 구간을 알린다(ADR 2026-12-27 8.4).
  const focus = feature || view === "server" ? chartFocus(search) : null;
  return (
    <MonitorPage
      key={[id, feature, issue, focus ? search : ""].join("/")}
      api={api}
      id={id}
      feature={feature}
      issue={issue}
      view={view}
      focus={focus}
    />
  );
}
function MonitorPage({
  api,
  id,
  feature,
  issue,
  view,
  focus,
}: {
  api: Gateway;
  id: string;
  feature?: string;
  issue?: string;
  view: MonitorView;
  focus: ChartFocus | null;
}) {
  const [data, setData] = useState<Monitor>();
  // 실패 이유 문장(net.ts failureText). 빈 글이면 실패 없음.
  const [error, setError] = useState("");
  // 지워졌거나 내 것이 아니어서 없는 문제인지. 다시 불러와도 나오지 않는다(V2-T17).
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [interval, setIntervalSeconds] = useState(60);
  const [days, setDays] = useState(focus?.days ?? 1);
  const [updated, setUpdated] = useState(0);
  const currentDays = useRef(focus?.days ?? 1);
  const pending = useRef(false);
  const mounted = useRef(false);
  // 읽는 도중에 문제를 닫으면 그 읽기는 닫기 전 기록이라, 끝나고 한 번 더 읽는다
  const queued = useRef(false), latest = useRef<(() => Promise<void>) | undefined>(undefined);
  const heading = useContext(CurrentAppName);
  const { hash } = useLocation();
  const reload = useCallback(async (range = currentDays.current) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    queued.current = false;
    try {
      const result = await api.monitor(id, feature, issue, range);
      if (!mounted.current) return;
      setData(result);
      currentDays.current = range;
      setDays(range);
      setUpdated(Date.now());
      setError("");
      setMissing(false);
      heading({id,name:result.name,issues:result.incidents.filter(i => i.status === "open").length});
    } catch (cause) {
      if (mounted.current) {
        setError(failureText(cause, undefined, "monitor.load"));
        // 한 번 없다고 확인된 문제는 그 뒤 인터넷이 끊겨도 없는 문제다. 다시 읽혔을 때만 푼다(V2-T18)
        if (failureKind(cause) === "missing") setMissing(true);
      }
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
      if (mounted.current && queued.current) void latest.current?.();
    }
  }, [api,id,feature,issue,heading]);
  useEffect(() => {
    mounted.current = true;
    latest.current = reload;
    void reload();
    // 인터넷이 다시 연결되면 다음 주기(최대 1분)를 기다리지 않고 바로 다시 읽는다(T149).
    const again = () => void reload();
    window.addEventListener("online", again);
    return () => {
      mounted.current = false;
      window.removeEventListener("online", again);
    };
  }, [reload]);
  // 문제 화면은 주기적으로 읽지 않는다. 대신 코딩 AI나 다른 창에서 돌아오면 새로 읽어 해결된 것을 바로 보여 준다(V2-T17, 앱 모드와 같은 규칙).
  useEffect(() => {
    if (!issue) return;
    const back = () => { if (document.visibilityState === "visible") void reload(); };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("focus", back);
    return () => {
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("focus", back);
    };
  }, [issue, reload]);
  useEffect(() => {
    if (issue || !interval) return;
    let stop: AbortController | undefined;
    function cancel() {
      stop?.abort();
    }
    function schedule() {
      cancel();
      if (document.visibilityState !== "visible") return;
      stop = new AbortController();
      const { signal } = stop;
      function poll(focusedOnly = false) {
        return new Promise<void>(resolve => {
          if (signal.aborted) { resolve(); return; }
          const timer = window.setInterval(() => {
            if (!focusedOnly || document.hasFocus()) void reload();
          }, interval * 1000);
          signal.addEventListener("abort", () => {
            window.clearInterval(timer);
            resolve();
          }, { once: true });
        });
      }
      if (navigator.locks) {
        // Keep the lock between ticks. The next visible window takes over on release.
        void navigator.locks.request("ship-and-ping:monitor:" + id, { signal }, () => poll())
          .catch(() => { if (!signal.aborted) void poll(true); });
      } else void poll(true);
    }
    schedule();
    document.addEventListener("visibilitychange",schedule);
    window.addEventListener("pagehide",cancel);
    window.addEventListener("pageshow",schedule);
    return () => {
      cancel();
      document.removeEventListener("visibilitychange",schedule);
      window.removeEventListener("pagehide",cancel);
      window.removeEventListener("pageshow",schedule);
    };
  }, [id,interval,issue,reload]);
  const loaded = Boolean(data);
  useEffect(() => {
    if (!loaded) return;
    const target = hash.slice(1);
    // 넓은 화면의 문제 칸은 상자가 없어(display: contents) 그 안의 머리로 간다
    const at = target ? document.getElementById(target) : null;
    if (target) (at?.getClientRects?.().length ? at : at?.firstElementChild ?? at)?.scrollIntoView?.();
    else document.querySelector<HTMLElement>(".monitor h1")?.focus();
  }, [loaded, hash, view]);
  const retry = () => void reload();
  const base = "/apps/" + encodeURIComponent(id);
  async function loadPrompt(issueId: string) {
    const detail = await api.monitor(id, undefined, issueId);
    const incident = detail.incidents.find(item => item.id === issueId);
    const feature = incident?.kind === "silent" ? heartbeat : detail.features.find(item => item.id === incident?.feature_id);
    if (!incident || !feature) throw Error("문제 기록을 찾지 못했어요");
    return buildIssuePrompt(issueContext(detail, feature, incident).input).text;
  }
  // 보고 있는 동안 지워져도 지난 기록 대신 찾지 못했다고 말한다(V2-T18)
  if (issue && missing) return <WebIssueMissing base={base} />;
  if (!data) {
    const wait = error
      ? <ErrorState title="기록을 불러오지 못했어요" detail={error} retry={retry}><Link to="/apps">내 앱</Link></ErrorState>
      : <LoadingState title="기록을 불러오는 중이에요." />;
    return issue ? <WebIssueScene>{wait}</WebIssueScene> : wait;
  }
  const incident = data.incidents.find((i) => i.id === issue);
  const selected = incident?.kind === "silent" ? heartbeat : data.features.find(
    (f) => f.id === (feature ?? incident?.feature_id),
  );
  const toolbar = <MonitorToolbar days={days} interval={interval} onInterval={setIntervalSeconds}
    refresh={retry} busy={busy} updated={updated} onPeriod={range => {
      if (selected) { currentDays.current = range; setDays(range); }
      else if (range !== days) void reload(range);
    }} />;
  const app = { id, name: data.name };
  const stale = error && <p className="refresh-error sp-note is-bad" role="alert">새 기록을 불러오지 못했어요. {error} 아래는 마지막으로 확인한 내용이에요.</p>;
  // 주소의 문제가 기록에 없으면 앱 개요가 아니라 찾지 못했다고 말한다(V2-T17).
  if (issue) return selected && incident
    ? <WebIssue app={id} base={base} data={data} feature={selected} issue={incident} ai={api.aiReport} chat={api.chat}
      error={error} updated={updated} retry={retry} dismiss={async () => {
        try { await api.dismiss(incident.id); } catch (cause) {
          // 이미 지워진 문제면 다시 눌러도 같다. 가던 읽기를 기다리지 않고 바로 찾지 못했다고 말한다
          if (failureKind(cause) === "missing") setMissing(true);
          throw cause;
        }
        queued.current = pending.current; retry();
      }} />
    : <WebIssueMissing base={base} />;
  return (
    // 기능·서버 상태 목록은 B4대로 판 안 상자 없이 구역 제목으로 나눈다(T173, ui.css sp-flat)
    <div className={"monitor sp-page" + (!selected && (view === "features" || view === "server") ? " sp-flat" : "")}>
      {selected ? (
        <FeaturePage
          app={app} stale={stale}
          loadPrompt={loadPrompt}
          focus={focus && focus.days === days ? focus : null}
          days={days} toolbar={toolbar}
          data={data}
          feature={selected}
          save={(ms) => api.threshold(id, selected.id, ms)}
        />
      ) : view === "issues" ? (
        <IssueList app={app} base={base} data={data} stale={stale} />
      ) : view === "features" ? (
        <FeatureList app={app} base={base} data={data} days={days} toolbar={toolbar} stale={stale} />
      ) : view === "server" ? (
        <ServerPage app={app} base={base} data={data} days={days} toolbar={toolbar} stale={stale} profiles={api.profiles}
          focus={focus && focus.days === days ? focus : null} />
      ) : (
        <Home app={app} data={data} base={base} days={days} toolbar={toolbar} loadPrompt={loadPrompt} stale={stale}
          banner={<InstallBanner key={id} api={api} app={id}/>} chat={<ChatEntry api={api.chat} app={id} />} />
      )}
    </div>
  );
}
type FeatureRow = { f: Feature; s: ReturnType<typeof summarize>; problem?: Incident };
/** 숨기지 않은 기능을 문제 있는 것 먼저, 그다음 많이 쓰인 순서로 늘어놓는다. */
function featureRows(data: Monitor): FeatureRow[] {
  const open = data.incidents.filter((i) => i.status === "open");
  return data.features.filter((f) => !f.hidden)
    .map((f) => ({
      f,
      s: summarize(data.stats.filter((r) => r.feature_id === f.id)),
      problem: open.find((i) => i.feature_id === f.id),
    }))
    .sort((a, b) => Number(!!b.problem) - Number(!!a.problem) || b.s.total - a.s.total);
}
const rowState = ({ problem, s }: FeatureRow) => problem ? "bad" : s.total ? "ok" : "wait";
const count = (n: number) => n.toLocaleString("ko-KR") + "건";
function usual({ f, s }: FeatureRow) {
  const baseline = f.baselines;
  const low = baseline?.observed_min_ms ?? s.min;
  const high = baseline?.observed_max_ms ?? s.max;
  if (baseline?.p50_ms != null) return approximateDuration(baseline.p50_ms);
  return low != null && high != null ? time(low) + "~" + time(high) : "알아가는 중";
}
/** 기능 표: 글은 왼쪽, 숫자 열은 오른쪽·같은 자릿수 폭. 좁은 화면에서는 숫자 열을 한 줄 요약으로 바꾼다. */
function FeatureTable({ rows, base, label, compact = false }: { rows: FeatureRow[]; base: string; label: string; compact?: boolean }) {
  const navigate = useNavigate();
  return <table className="sp-table sp-feature-table" aria-label={label}>
    <thead><tr>
      <th scope="col">기능</th><th scope="col">상태</th>
      {["사용", "실패", "보통 걸린 시간", ...(compact ? [] : ["평소"])].map(h => <th scope="col" className="sp-r" key={h}>{h}</th>)}
    </tr></thead>
    <tbody>{rows.map((row) => {
      const { f, s } = row;
      const state = rowState(row);
      const deep = f.kind === "deep";
      // 줄 어디를 눌러도 그 기능으로 간다. 이름 링크는 키보드·화면 낭독기용으로 그대로 둔다.
      return <tr key={f.id} className={state === "bad" ? "is-bad" : undefined}
        onClick={event => { if (!(event.target as Element).closest("a")) navigate(base + "/features/" + f.id); }}>
        <th scope="row">
          <Link to={base + "/features/" + f.id}>{displayText(f.name)}</Link>
          {deep && <Outcomes stats={s} />}
          <span className="sp-row-summary">사용 {count(s.total)}{deep ? "" : ", 실패 " + count(s.failures)}
            {s.total ? ", 보통 " + approximateDuration(s.median) : ""}</span>
        </th>
        <td><StatePill state={state} /></td>
        <td className="sp-r sp-num">{count(s.total)}</td>
        <td className="sp-r sp-num">{deep ? <span className="sp-vh">아래 결과 참고</span> : count(s.failures)}</td>
        <td className="sp-r sp-num">{approximateDuration(s.median)}</td>
        {!compact && <td className="sp-r sp-num">{usual(row)}</td>}
      </tr>;
    })}</tbody>
  </table>;
}
const find = (data: Monitor, i: Incident) =>
  i.kind === "silent" ? heartbeat : data.features.find((f) => f.id === i.feature_id);
/**
 * 문제 한 줄: 제목이 링크이고 줄 전체를 누를 수 있다.
 * copy를 주면(앱 개요의 열린 문제) 상태 배지 자리에 요청문 복사 글자 단추를 둔다. past면(지난 문제) 보조글을 한 줄로 줄인다.
 */
function IssueRows({ data, incidents, base, label, copy, past = false }: {
  data: Monitor; incidents: Incident[]; base: string; label: string; copy?: (id: string) => Promise<string>; past?: boolean;
}) {
  const inApp = useContext(InAppFrame);
  return <ul className={"sp-rows" + (past ? " is-past" : "")} aria-label={label}>{incidents.map(i => {
    // 앱 틀에서만 끝난 문제 앞에 끝난 때를 붙인다(T128). 웹 목록은 그대로.
    // 그 줄이 '… 해결'처럼 상태를 말하므로 같은 줄의 상태 배지('해결됐어요')는 빼서 한 번만 말한다(T129). 앞 아이콘은 그대로.
    const closed = inApp && !past ? closedLine(i) : "";
    return <li key={i.id} className={"sp-irow " + i.status}>
      <Icon name={i.status === "open" ? "alert" : i.status === "dismissed" ? "minus" : "ok"} />
      <div><Link to={base + "/issues/" + i.id}>{title(find(data, i), i)}</Link>
        <small className="issue-metric">{past ? status[i.status] + " · " + when(i.closed_at ?? i.opened_at)
          : closed + (copy ? "감지 당시 · " + details(i, i.metric_at_open, find(data, i))
          : (i.metric_worst ? "가장 나빴을 때 · " : "감지 당시 · ") + details(i, i.metric_worst ?? i.metric_at_open, find(data, i)))}</small></div>
      {copy ? <Copy compact variant="text" text={() => copy(i.id)} title="요청문 복사"
        label={displayText(find(data, i)?.name ?? "기능") + " " + kindName[i.kind] + " " + copyPromptLabel(i.kind)} />
        : !past && !closed && <StatusBadge state={i.status} />}
      <Icon name="go" size={18} />
    </li>;
  })}</ul>;
}
/** 여러 문제가 같은 종류일 때 상태 문장. 종류가 섞이면 개수만 말한다. */
function openTitle(data: Monitor, open: Incident[]) {
  if (open.length === 1) return title(find(data, open[0]), open[0]);
  const kind = open[0].kind;
  if (kind === "silent" || open.some(i => i.kind !== kind)) return "문제 " + open.length + "개가 열려 있어요";
  return "기능 " + open.length + "개" + { failure: "에서 실패가 늘었어요", slow: "가 느려졌어요", unconfirmed: "의 기록 전송이 끊겼을 수 있어요" }[kind];
}
type PageProps = { app: AppRef; base: string; data: Monitor; stale: ReactNode };

function Home({ app, data, base, days, toolbar, loadPrompt, stale, banner, chat }: PageProps & {
  days: number; toolbar: ReactNode; loadPrompt: (id: string) => Promise<string>; banner: ReactNode; chat?: ReactNode;
}) {
  const open = data.incidents.filter((i) => i.status === "open");
  const rows = featureRows(data);
  const updated = open.find((i) => i.id === data.verificationIncidentId && data.verification?.version != null);
  const latest = updated ? data.versions.find((v) => v.version === data.verification?.version) : data.versions[0];
  const bannerVersion = updated ? data.verification?.version : latest?.version;
  const first = open[0];
  const total = rows.reduce((sum, row) => sum + row.s.total, 0);
  const hasRecords = total > 0;
  const sparse = total < 4 && (hasRecords || !!latest);
  const stateTitle = first ? title(find(data, first), first) : sparse ? "최근 사용 기록이 적어요"
    : hasRecords ? "모두 괜찮아요" : "첫 기록을 기다리고 있어요";
  const action = hasRecords ? {to:base + "/features", label:"기능별 상태 보기"} : {to:base + "/connect", label:"연결 확인하기"};
  const visible = new Map(rows.map(({f}) => [f.id, f]));
  const samples = new Map<string, Monitor["stats"]>();
  for (const row of data.stats) {
    if (!visible.has(row.feature_id) || !row.total) continue;
    const key = row.feature_id + "/" + row.bucket;
    const group = samples.get(key);
    if (group) group.push(row);
    else samples.set(key, [row]);
  }
  const recent = Array.from(samples.values(), group => ({
    at:Date.parse(group[0].bucket), feature:group[0].feature_id, ...summarize(group),
  })).sort((a,b) => b.at - a.at);
  const last = recent[0];
  const earlier = recent.filter(row => Math.floor(row.at / 3600000) !== Math.floor(last.at / 3600000));
  const slowest = earlier.sort((a,b) => (b.median ?? 0) - (a.median ?? 0))[0];
  const events = slowest ? [last, slowest] : recent.slice(0,1);
  const period = summarize(data.stats.filter(r => visible.has(r.feature_id)));
  const kinds = (["failure", "slow", "unconfirmed", "silent"] as const).flatMap(kind => {
    const n = open.filter(i => i.kind === kind).length;
    return n ? [kindName[kind] + " " + n + "건"] : [];
  });
  const server = [...(data.serverSeries?.[days] ?? [])].sort((a, b) => b.slot - a.slot)
    .find(slot => slot.peaks.system_cpu_pct != null || slot.peaks.process_cpu_pct != null);
  const cpu = server?.peaks.system_cpu_pct ?? server?.peaks.process_cpu_pct;
  const memory = server?.peaks.mem_used_pct;
  const appMemory = server?.peaks.process_mem_mb;
  const memoryNote = [memory != null && "메모리 " + formatMetric(memory, "%"),
    appMemory != null && "앱 메모리 " + formatMetric(appMemory, "MB")].filter(Boolean).join(" · ");
  const past = data.incidents.filter(i => i.status !== "open");
  const since = open.reduce((at, i) => Math.min(at, Date.parse(i.opened_at)), Infinity);
  // 원인 단서(새 버전)는 맨 아래 띠가 아니라 상태 문장 바로 아래 보조 줄에 둔다(M3).
  const versionLine = bannerVersion != null && <p className="state-version">새 버전 {displayVersion(bannerVersion)} 감지
    {latest && " (" + when(observedAt(latest, updated)) + ")"}{" "}
    {updated && <Link to={base + "/issues/" + updated.id + "#verification"}>업데이트 후 확인</Link>}</p>;
  // 지난 문제(해결·닫힘)만. 열린 문제는 위 목록에 이미 있다(M11).
  const pastCard = <Card title="지난 문제" action={past.length > 0 && <Link className="sp-more" to={base + "/issues"}>문제 전체 보기</Link>}>
    {past.length ? <IssueRows data={data} incidents={past.slice(0, 4)} base={base} label="지난 문제" past />
      : <p className="sp-muted">지난 문제가 없어요.</p>}
  </Card>;
  return (
    <>
      <PageHead title={displayText(data.name)} app={app} tools={toolbar} />
      {stale}
      {/* 맨 위는 늘 같은 흰 상태 문장 카드(T120 H1 안 A). 문제가 생겨도 자리는 그대로이고 문장·주 단추만 바뀐다. */}
      <section className="sp-stack status-overview" aria-label="앱 상태 요약">
        <section className={"sp-card sp-state hero-card" + (first ? " is-bad" : "")}>
          {first ? <StatusBadge state="open" /> : sparse ? <StatePill state="wait" className="status-badge waiting">기록 적음</StatePill> : <StatusBadge state={hasRecords ? "healthy" : "waiting"} />}
          <h2>{first ? openTitle(data, open) : stateTitle}</h2>
          <p role="status">{first ? [kinds.join(", "), when(new Date(since).toISOString()) + "부터", cpu != null && cpu >= 90 && "서버 CPU " + formatMetric(cpu, "%")].filter(Boolean).join(" · ")
            : sparse ? "최근 " + periodName(days) + " 사용 " + total + "건 · 열린 문제가 없어요." : hasRecords ? "열린 문제가 없어요." : "연결한 앱을 한 번 사용하면 첫 기록을 확인할 수 있어요."}</p>
          {versionLine}
          {first ? <Link className="button" to={base + "/issues"}>{"문제 " + open.length + "개 보기"}</Link>
            : <Link className="button secondary" to={action.to}>{action.label}</Link>}
        </section>
        {/* 문서 순서 = 보이는 순서 = 탭 이동 순서: 상태 → 열린 문제 → 숫자(M8). PC도 같은 순서라 주 단추 '문제 N개 보기' 흐름과 맞는다(T125). */}
        {first && <div className="sp-grid sp-grid-21 open-issues">
          <Card title={"열린 문제 " + open.length + "개"} action={<Link className="sp-more" to={base + "/issues"}>문제 전체 보기</Link>}>
            <IssueRows data={data} incidents={open} base={base} label="열린 문제" copy={loadPrompt} />
          </Card>
          <div className="sp-stack">{pastCard}{banner}</div>
        </div>}
        {/* 열린 문제 수는 위 문장 카드가 말하므로 숫자 카드는 4개. */}
        <StatRow>
          <StatCard label="사용" value={count(period.total)}
            note={"최근 " + periodName(days) + ", 기능 " + rows.length + "개"} to={base + "/features"} />
          <StatCard label="실패율" tone={open.some(i => i.kind === "failure") ? "bad" : undefined}
            value={period.eligible ? failureRate(period.failures, period.eligible) : "—"}
            note={period.eligible ? count(period.eligible) + " 중 " + count(period.failures) + " 실패" : "판정할 사용 기록이 없어요"} to={base + "/features"} />
          {/* 기록이 없으면 큰 글씨는 줄표, 까닭은 보조 줄에(서버 CPU 카드와 같은 방식, T120 L5·T125) */}
          <StatCard label="보통 걸린 시간" value={period.median === null ? "—" : approximateDuration(period.median)}
            tone={open.some(i => i.kind === "slow") ? "bad" : undefined}
            note={period.median === null ? "걸린 시간 측정값이 없어요" : "성공한 사용의 가운데 값"} to={base + "/features"} />
          <StatCard label={server && server.peaks.system_cpu_pct == null ? "프로세스 CPU" : "서버 CPU"}
            value={cpu == null ? "—" : formatMetric(cpu, "%")} tone={cpu != null && cpu >= 90 ? "bad" : undefined}
            note={cpu == null ? "서버 기록을 연결하면 볼 수 있어요" : memoryNote || "가장 최근 기록"} to={base + "/server"} />
        </StatRow>
      </section>
      <DashboardPanels data={data} days={days} show="plots" />
      <div className="sp-grid sp-grid-21">
        <Card title="많이 쓰인 기능" sub={"최근 " + periodName(days)}
          action={rows.length > 0 && <Link className="sp-more" to={base + "/features"}>기능 {rows.length}개 모두 보기</Link>}>
          {rows.length ? <FeatureTable rows={rows.slice(0, 5)} base={base} label="많이 쓰인 기능" compact />
            : <EmptyState title="아직 기록된 기능이 없어요" detail="연결한 앱을 한 번 사용하면 기능이 여기에 보여요."
                action={<Link className="button secondary" to={base + "/connect"}>연결 확인하기</Link>} />}
        </Card>
        <div className="sp-stack">
          {!first && chat}
          {!first && pastCard}
          {!first && banner}
          <Card title="시간대별 눈에 띈 기록">
            {events.length ? events.map(row => <div className="hour-row" key={row.at}>
              <time dateTime={new Date(row.at).toISOString()}>{new Date(row.at).toLocaleTimeString("ko-KR",{hour:"2-digit",minute:"2-digit",hour12:false,timeZone:"Asia/Seoul"})}</time>
              <div><strong>{displayText(visible.get(row.feature)?.name ?? "기능")} · {row.failures ? "실패 " + count(row.failures) : "사용 " + count(row.total)}</strong>
              <p>{row.median === null ? "시간 측정값이 없어요." : "보통 " + approximateDuration(row.median)}</p></div></div>) : <p className="sp-muted">사용 기록이 도착하면 여기에 보여요.</p>}
          </Card>
        </div>
      </div>
      {latest && data.versions.every(v => Date.parse(v.last_seen_at) < data.now - day) &&
        <p className="sp-note">하루 동안 기록이 없어요 — 사용자가 없었거나 연결이 끊겼을 수 있어요</p>}
    </>
  );
}
function IssueList({ app, base, data, stale }: PageProps) {
  const groups = {
    all: data.incidents,
    open: data.incidents.filter(i => i.status === "open"),
    resolved: data.incidents.filter(i => i.status === "resolved" || i.status === "quiet"),
    dismissed: data.incidents.filter(i => i.status === "dismissed"),
  };
  const [filter, setFilter] = useState<keyof typeof groups>(groups.open.length ? "open" : "all");
  const shown = groups[filter];
  return <>
    <PageHead title="문제" app={app} trail={[["문제"]]} />
    {stale}
    {data.incidents.length ? <>
      <Chips label="문제 상태" value={filter} onChange={setFilter} options={[
        ["open", "열린 문제", groups.open.length], ["resolved", "해결됨", groups.resolved.length],
        ["dismissed", "닫음", groups.dismissed.length], ["all", "전체", groups.all.length]]} />
      <Card>
        {shown.length ? <IssueRows data={data} incidents={shown} base={base} label="문제 목록" />
          : <p className="sp-muted">여기에 해당하는 문제가 없어요.</p>}
      </Card>
    </> : <Card><EmptyState icon="ok" title="열린 문제가 없어요" detail="문제가 생기면 여기에 모아서 보여 드려요."
      action={<Link className="button secondary" to={base}>개요 보기</Link>} /></Card>}
  </>;
}
function FeatureList({ app, base, data, days, toolbar, stale }: PageProps & { days: number; toolbar: ReactNode }) {
  const rows = featureRows(data);
  const [filter, setFilter] = useState<"all" | "bad" | "ok" | "wait">("all");
  const of = (state: string) => rows.filter(row => rowState(row) === state);
  const shown = filter === "all" ? rows : of(filter);
  return <>
    <PageHead title="기능" app={app} trail={[["기능"]]} tools={toolbar} />
    {stale}
    {rows.length ? <>
      <Chips label="기능 상태" value={filter} onChange={setFilter} options={[
        ["all", "전체", rows.length], ["bad", "문제 있어요", of("bad").length],
        ["ok", "괜찮아요", of("ok").length], ["wait", "사용을 기다려요", of("wait").length]]} />
      <Card id="features" title="기능별 상태" sub={"최근 " + periodName(days) + " · 문제 있는 기능 먼저"}>
        {shown.length ? <FeatureTable rows={shown} base={base} label="기능별 상태" />
          : <p className="sp-muted">여기에 해당하는 기능이 없어요.</p>}
      </Card>
    </> : <Card id="features"><EmptyState icon="list" title="아직 기록된 기능이 없어요" detail="연결한 앱을 한 번 사용하면 기능이 여기에 보여요."
      action={<Link className="button secondary" to={base + "/connect"}>연결 확인하기</Link>} /></Card>}
    <div className="sp-actions"><Link to={base + "/features/deep/new"}>깊게 볼 기능 추가</Link>
      <Link to={base + "/connect"}>연결과 기능 이름 보기</Link></div>
  </>;
}
function ServerPage({ app, data, days, toolbar, stale, profiles, focus }: PageProps & {
  days: number; toolbar: ReactNode; profiles: Gateway["profiles"]; focus: ChartFocus | null;
}) {
  const resources = data.serverSeries?.[days] ?? [];
  const measured = resources.some(row => serverMetrics.some(([key]) => row.peaks[key] != null));
  return <>
    <PageHead title="서버 상태" app={app} trail={[["서버 상태"]]} tools={toolbar} />
    {stale}
    {focus && <FocusBand focus={focus} />}
    {measured ? <Card title="서버 기록" sub={"최근 " + periodName(days) + " · 구간별 최댓값"} className="usage-panel metrics-board">
      <Chart key={days} show="server" rows={data.stats} days={days} now={data.now} resources={resources} baseline={null} />
    </Card> : <Card><EmptyState icon="server" title="서버 기록이 아직 없어요"
      detail="추가 연결 요청문으로 서버 상태도 볼 수 있어요. 아래 앱 프로필 카드에서 요청문을 복사해 코딩 AI에 붙여 넣으세요." /></Card>}
    <div className="sp-grid sp-grid-21">
      <ProfileSettings id={app.id} access={profiles} />
      <Card title="이 숫자는 이렇게 읽어요">
        <dl className="sp-gloss">
          <dt>서버 CPU</dt><dd>서버가 일하는 힘을 얼마나 쓰고 있는지예요. 100%면 더 빨리 처리할 수 없어요.</dd>
          <dt>CPU 대기 (steal)</dt><dd>같은 기계를 나눠 쓰는 다른 서비스에 밀려 기다린 시간이에요.</dd>
          <dt>메모리 사용률</dt><dd>서버 메모리를 얼마나 쓰고 있는지예요. 계속 오르면 서버가 다시 시작될 수 있어요.</dd>
        </dl>
      </Card>
    </div>
  </>;
}
function DashboardPanels({data,days,feature,show}: {data:Monitor; days:number; feature?:Feature; show:"usage"|"plots"}) {
  const [filter,setFilter] = useState("");
  const visible = feature ? [feature] : data.features.filter(f => !f.hidden);
  const selected = feature ?? visible.find(f => f.id === filter) ?? (visible.length === 1 ? visible[0] : undefined);
  const features = selected ? [selected] : visible;
  const ids = new Set(features.map(f => f.id));
  const rows = data.stats.filter(r => ids.has(r.feature_id));
  const thresholds = new Map(features.flatMap(f => f.baselines?.p95_ms == null ? [] : [[f.id,f.baselines.p95_ms] as const]));
  return <section className="sp-card usage-panel metrics-board" aria-label="사용 흐름">
    <header className="sp-card-head board-heading"><h2>사용 흐름</h2>{!feature && visible.length > 1 &&
      <select aria-label="그래프에 표시할 기능" value={filter} onChange={e => setFilter(e.target.value)}>
        <option value="">모든 기능</option>{visible.map(f => <option key={f.id} value={f.id}>{displayText(f.name)}</option>)}
      </select>}</header>
    <Chart key={days + "/" + (selected?.id ?? "")} show={show} rows={rows} days={days} now={data.now}
      baseline={selected?.baselines?.p50_ms ?? null} p95={selected?.baselines?.p95_ms ?? null}
      thresholds={thresholds} aggregate={!selected && visible.length > 1} learnsRange={selected?.method !== "*"}
      samples={selected?.baselines?.sample_count ?? summarize(rows).successes}/>
    <SpeedInsights data={data} featureId={feature?.id ?? (filter || undefined)} />
  </section>;
}
function FeaturePage({
  app, stale,
  data,
  feature: f,
  save,
  loadPrompt,
  days, toolbar,
  focus,
}: {
  app: AppRef; stale: ReactNode;
  data: Monitor;
  feature: Feature;
  save: (ms: number) => Promise<void>;
  loadPrompt: (id: string) => Promise<string>;
  days:number; toolbar:ReactNode;
  focus: ChartFocus | null;
}) {
  const [seconds, setSeconds] = useState(String(f.slow_threshold_ms / 1000)),
    [result, message] = useState(""),
    [busy, setBusy] = useState(false);
  const rows = data.stats.filter(
    (r) =>
      r.feature_id === f.id && Date.parse(r.bucket) >= data.now - days * day,
  );
  const summary = summarize(rows);
  const open = data.incidents.filter(i => i.feature_id === f.id && i.status === "open");
  const problem = open[0];
  const base = "/apps/" + encodeURIComponent(app.id);
  const destination = problem ? base + "/issues/" + problem.id : base + "/features";
  const action = problem ? "문제 보기" : "기능 목록 보기";
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await save(Math.round(Number(seconds) * 1000));
      message("느림 기준을 저장했어요");
    } catch {
      message("저장하지 못했어요. 다시 시도해 주세요.");
    } finally {
      setBusy(false);
    }
  }
  const kinds = new Map<string, number>();
  data.errorKinds
    .filter((s) => Date.parse(s.at) >= data.now - days * day)
    .forEach((s) => {
      const kind = errorKind(s.error_kind) ?? errorName(s.message) ?? "종류 미상";
      kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
    });
  const versions = data.versions.filter((v) => rows.some((r) => r.version === v.version)).slice(0, 3);
  return (
    <>
      <PageHead title={displayText(f.name)} app={app} trail={[["기능", base + "/features"], [displayText(f.name)]]} tools={toolbar} />
      {stale}
      {f.kind === "deep" && <div className="sp-note"><Outcomes stats={summary} /><Link to={"../deep/" + encodeURIComponent(f.id)} relative="path">추가 연결 요청과 첫 결과 보기</Link></div>}
      <section className="sp-card sp-state">
        <StatusBadge state={problem ? "open" : summary.total ? "healthy" : "waiting"} />
        <h2>{problem ? title(f, problem) : summary.total ? displayText(f.name) + " 기능은 괜찮아요" : "이 기간에는 사용 기록이 없어요"}</h2>
        <p>최근 {periodName(days)} 사용 {summary.total}건 중 {summary.failures}건 실패 · 보통 시간 {approximateDuration(summary.median)}</p>
        {f.baselines?.p50_ms != null && <p>{usualDuration(f.baselines.p50_ms, f.baselines.p95_ms)}</p>}
        <div className="incident-actions">
          {open.map(issue => <Copy key={issue.id} compact text={() => loadPrompt(issue.id)} title={kindName[issue.kind] + " " + copyPromptLabel(issue.kind)} />)}
          <Link className="button secondary" to={destination}>{action}</Link>
        </div>
      </section>
      {focus && <FocusBand focus={focus} />}
      <DashboardPanels data={data} days={days} feature={f} show="usage" />
      <div className="sp-grid sp-grid-21">
        <Card title="최근 버전 비교">
          {versions.length ? <table className="sp-table">
            <caption className="sp-vh">선택 기간의 버전별 결과</caption>
            <thead>
              <tr>
                <th scope="col">버전</th>
                {["사용", "실패율", "보통 시간"].map((h) => (
                  <th scope="col" className="sp-r" key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {versions.map((v) => {
                const s = summarize(
                  rows.filter((r) => r.version === v.version),
                );
                return (
                  <tr key={v.version}>
                    <th scope="row">{displayVersion(v.version)}</th>
                    <td className="sp-r sp-num">{count(s.total)}</td>
                    <td className="sp-r sp-num">
                      {failureRate(s.failures, s.eligible)}
                    </td>
                    <td className="sp-r sp-num">{approximateDuration(s.median)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table> : <p className="sp-muted">이 기간에는 버전별로 비교할 사용 기록이 없어요.</p>}
        </Card>
        <form className="sp-card sp-form" onSubmit={submit}>
          <h2>느림 기준</h2>
          <label>
            느림 기준 (초)
            <input
              type="number"
              min=".001"
              max="2147483.647"
              step=".001"
              required
              value={seconds}
              onChange={(e) => setSeconds(e.target.value)}
            />
          </label>
          <small>보통 걸린 시간이 이 기준을 넘으면 느림으로 알려드려요.</small>
          <button disabled={busy} aria-busy={busy}>{busy ? "저장하는 중" : "저장"}</button>
          <p role="status">{result}</p>
        </form>
      </div>
      <details className="sp-card sp-details">
        <summary>자세히<span className="sp-details-hint">{["기능 주소", stepName(data.step) && "실패한 단계", "오류 종류 " + kinds.size + "가지",
          "최근 오류 예시 " + data.samples.length + "개"].filter(Boolean).join(", ")}</span></summary>
        <p className="sp-mono">{route(f)}</p>
        <h3>오류 종류별 기록</h3>
        {stepName(data.step) && <p>실패한 단계 · {stepName(data.step)}</p>}
        {[...kinds].map(([k, n]) => (
          <p key={k}>
            {k} {n}건
          </p>
        ))}
        <h3>최근 오류 예시 {data.samples.length}개</h3>
        <Samples data={data} />
      </details>
    </>
  );
}
