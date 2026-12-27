import { errorKind, errorName, stepName } from "./normalize";
import { useCallback, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams } from "react-router-dom";
import { Copy } from "./Connect";
import { InstallBanner } from "./InstallGuide";
import { status, StatusBadge, Timeline } from "./IncidentSummary";
import { AiReport, VerdictCard } from "./AiReport";
import type { AiReportApi } from "./ai-report-api";
import { Chat, ChatEntry } from "./Chat";
import { periodDays, rangeText, type ChatApi, type ChatPeriod } from "./chat-api";
import type { Gateway } from "./data";
import { createPortal } from "react-dom";
import { Hero, CurrentAppName, DockSlot } from "./Layout";
import { mascotFace, Sheep } from "./Sheep";
import { sheepSize, sheepVars } from "./sheep-size";
import { Chart } from "./Chart";
import { IncidentServerSummary } from "./ServerIncident";
import { MonitorToolbar, periodName } from "./MonitorToolbar";
import { SpeedInsights } from "./SpeedInsights";
import { ProfileSettings } from "./ProfileSettings";
import { formatMetric, serverMetrics } from "./server-data";
import { Card, Chips, EmptyState, ErrorState, Icon, InAppFrame, LoadingState, PageHead, StatCard, StatePill, StatRow } from "./ui";
import "./styles/dashboard.css";
import { displayText } from "./normalize";
import { failureText } from "./net";
import { buildIssuePrompt, displayVersion, saturationRecoveryRule, externalRecoveryRule, heartbeatResolution, noErrorSamples, queueDescription, volumeComparison, volumeQuietMessage, volumeRecoveringMessage, volumeUnverifiedMessage } from "./issue-prompt";
import {
  summarize,
  failureRate,
  approximateDuration,
  failurePeriod,
  usualDuration,
  notificationEvents,
  type Monitor,
  type Feature,
  type Incident,
} from "./monitor-data";
import { closedAt, closedLine, copyPromptLabel, day, details, dismissAsk, dismissScope, dismissWarn, heartbeat, issueContext, kindName, observedAt, recoveryKind, recoveryText, route, time, title, when } from "./incident-view";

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
  const [busy, setBusy] = useState(false);
  const [interval, setIntervalSeconds] = useState(60);
  const [days, setDays] = useState(focus?.days ?? 1);
  const [updated, setUpdated] = useState(0);
  const currentDays = useRef(focus?.days ?? 1);
  const pending = useRef(false);
  const mounted = useRef(false);
  const heading = useContext(CurrentAppName);
  const { hash } = useLocation();
  const reload = useCallback(async (range = currentDays.current) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      const result = await api.monitor(id, feature, issue, range);
      if (!mounted.current) return;
      setData(result);
      currentDays.current = range;
      setDays(range);
      setUpdated(Date.now());
      setError("");
      heading({id,name:result.name,issues:result.incidents.filter(i => i.status === "open").length});
    } catch (cause) {
      if (mounted.current) setError(failureText(cause, undefined, "monitor.load"));
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }, [api,id,feature,issue,heading]);
  useEffect(() => {
    mounted.current = true;
    void reload();
    // 인터넷이 다시 연결되면 다음 주기(최대 1분)를 기다리지 않고 바로 다시 읽는다(T149).
    const again = () => void reload();
    window.addEventListener("online", again);
    return () => {
      mounted.current = false;
      window.removeEventListener("online", again);
    };
  }, [reload]);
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
    if (target) document.getElementById(target)?.scrollIntoView?.();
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
  if (error && !data)
    return (
      <ErrorState title="기록을 불러오지 못했어요" detail={error} retry={retry}>
        <Link to="/apps">내 앱</Link>
      </ErrorState>
    );
  if (!data) return <LoadingState title="기록을 불러오는 중이에요." />;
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
  const stale = error && <p className="refresh-error sp-note is-bad" role="alert">새 기록을 불러오지 못했어요. {error} 아래는 마지막으로 확인한 내용이에요. {issue && <button className="secondary" onClick={retry}>다시 불러오기</button>}</p>;
  return (
    // 기능·서버 상태 목록은 B4대로 판 안 상자 없이 구역 제목으로 나눈다(T173, ui.css sp-flat)
    <div className={"monitor sp-page" + (!selected && (view === "features" || view === "server") ? " sp-flat" : "")}>
      {selected && incident ? (
        <Issue
          app={app} base={base} stale={stale}
          data={data}
          feature={selected}
          issue={incident}
          ai={api.aiReport}
          chat={api.chat}
          dismiss={async () => {
            await api.dismiss(incident.id);
            retry();
          }}
        />
      ) : selected ? (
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
function Outcomes({stats}: {stats:ReturnType<typeof summarize>}) {
  const rate = failureRate(stats.failures, stats.eligible);
  return <p>성공 {stats.successes}건 · 실패 {stats.failures}건 · 중단 {stats.abandoned}건 · 결과 미확인 {stats.unconfirmed}건 · 실패율 {rate}</p>;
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
function Samples({ data }: { data: Monitor }) {
  return data.samples.length ? (
    <ul>
      {data.samples.slice(0,5).map((s, i) => (
        <li key={i}>
          {when(s.at)} {errorKind(s.error_kind) ?? errorName(s.message) ?? "(내용 저장 안 함)"}
        </li>
      ))}
    </ul>
  ) : (
    <p>{noErrorSamples}</p>
  );
}
function Issue({
  app, base, stale,
  data,
  feature: f,
  issue: i,
  ai,
  chat,
  dismiss,
}: {
  app: AppRef; base: string; stale: ReactNode;
  data: Monitor;
  feature: Feature;
  issue: Incident;
  ai?: AiReportApi;
  chat?: ChatApi;
  dismiss: () => Promise<void>;
}) {
  const [feedback, setFeedback] = useState(""),
    [busy, setBusy] = useState(false),
    [dismissed, setDismissed] = useState(false),
    [asking, setAsking] = useState(false);
  const cancelAsk = useRef<HTMLButtonElement>(null);
  const dockSlot = useContext(DockSlot);
  const [dockFailed, setDockFailed] = useState(false);
  const openAsk = useRef<HTMLButtonElement>(null);
  // 확인을 열면 취소로, 취소로 닫으면 다시 '문제 아님으로 닫기' 단추로 초점을 돌린다(초점이 사라지지 않게, T127).
  const wasAsking = useRef(false);
  useEffect(() => {
    if (asking) cancelAsk.current?.focus();
    else if (wasAsking.current) openAsk.current?.focus();
    wasAsking.current = asking;
  }, [asking]);
  const { proof, version, fresh, after, streak, duration, slow, again, metric, input } = issueContext(data, f, i);
  function verificationMessage() {
    if (input.externalIncident) return externalRecoveryRule + (i.status === "resolved" ? "으로 해결을 확인했어요." : "인지 확인하고 있어요.");
    if (input.saturation) return (i.status === "resolved" ? "과부하가 풀린 것을 확인했어요. " : "") + saturationRecoveryRule;
    if (proof?.volume_quiet) return volumeQuietMessage;
    if (proof?.volume_recovering) return volumeRecoveringMessage;
    if (proof?.volume_unverified) return volumeUnverifiedMessage;
    if (i.kind === "silent") return i.status === "resolved" ? "살아 있음 신호가 다시 도착했어요." : "다음 살아 있음 신호를 기다리고 있어요.";
    // 배포로 해결·같은 버전 회복을 나눠 쓰고 끝난 시각을 붙인다(T132, 앱 모드 closedText와 같은 recoveryText).
    if (i.status === "resolved") return input.stall ? (i.closed_at ? closedAt(i) + ", " : "") + "완료 흐름이 돌아와 해결됐어요." : recoveryText(i, f.name, true);
    if (version == null) return "고친 버전을 배포하면 여기서 확인해 드려요";
    if (proof?.latest_success == null) return "업데이트 후 첫 사용을 기다리고 있어요";
    if (slow) return "업데이트 후에도 최근 사용이 " + time(duration ?? null) + " 걸렸어요.";
    if (!proof.latest_success) {
      return after.failures
        ? "업데이트 후에도 " + after.eligible + "건 중 " + after.failures + "건 실패했어요"
        : "업데이트 후 최근 사용이 실패했어요";
    }
    return "업데이트 후 " + streak + "건 성공, " +
      (streak < 5 ? 5 - streak + "건 더 확인할게요" : "해결 판정을 기다리고 있어요");
  }
  const events = [
    {
      at: i.opened_at,
      text: i.opened_version ? "버전 " + displayVersion(i.opened_version) + "에서 처음 감지했어요" : "배포 버전 정보가 없는 바깥 확인에서 처음 감지했어요",
    },
    ...notificationEvents(i.notifications),
  ];
  const observed = fresh && observedAt(fresh, i);
  if (fresh && observed && (!i.closed_at || Date.parse(observed) <= Date.parse(i.closed_at)))
    events.push({
      at: observed,
      text: "새 버전 감지 · " + displayVersion(fresh.version),
    });
  if (i.closed_at) events.push({ at: i.closed_at, text: (proof?.volume_unverified ? "해결 여부 확인 못 함" : status[i.status]) +
    (i.resolved_version != null ? " · 버전 " + displayVersion(i.resolved_version) : "") });
  const prompt = buildIssuePrompt(input);
  const copyTitle = prompt.strongCount ? "그 줄 빼고 요청문 복사" : again ? "다시 보낼 요청문 복사" : copyPromptLabel(i.kind);
  const dock = <div className="issue-dock"><Copy compact look text={prompt.text} title={copyTitle} onFail={() => setDockFailed(true)} /></div>;
  const hasFailureCounts = i.kind === "failure" && metric?.total != null && metric.failures != null;
  function summaryTitle() {
    if (input.externalIncident) return verificationMessage();
    if (proof?.volume_quiet) return "조용해짐 — 같은 부하에서 확인 필요";
    if (proof?.volume_unverified) return "해결 여부 확인 못 함";
    if (proof?.volume_recovering) return "요청량 회복 · 새 버전 확인 중";
    if (input.saturation && i.status === "resolved") return "과부하가 풀렸어요";
    if (i.status === "resolved") return verificationMessage();
    if (i.status === "quiet") return recoveryText(i, f.name, true);
    if (input.stall || input.interruptions) return displayText(f.name) + "의 응답이 잠시 멈췄어요";
    if (hasFailureCounts && !i.metric_at_open?.consecutive) {
      return displayText(f.name) + " " + displayText(String(metric.total)) + "건 중 " +
        displayText(String(metric.failures)) + "건 실패";
    }
    return title(f, i);
  }
  function summaryDetail() {
    if (i.status === "dismissed" && i.closed_at)
      return when(new Date(Date.parse(i.closed_at) + day).toISOString()) + "까지 다시 알리지 않아요.";
    if (i.status === "resolved") return "해결 전 기록 · " + details(i, metric, f);
    if (input.stall) return (input.stall.window_seconds ?? 10) + "초 동안 완료 " + input.stall.completed + "건 · 확신 " + (input.stall.confidence === "high" ? "높음" : "낮음");
    if (input.interruptions) return "10초 동안 완료 응답 0건 · 끊김 또는 시간 초과 " + input.interruptions + "건";
    if (i.kind === "unconfirmed" && metric?.unconfirmed != null)
      return "사용 결과를 확인하지 못한 기록 " + displayText(String(metric.unconfirmed)) + "건";
    return hasFailureCounts && !i.metric_at_open?.consecutive ? "감지 구간 · " + failurePeriod(metric) : details(i, metric, f);
  }
  async function close() {
    setBusy(true);
    try {
      await dismiss();
      setDismissed(true);
      setFeedback("문제 아님으로 닫았어요");
    } catch {
      setFeedback("닫지 못했어요. 다시 시도해 주세요.");
    } finally {
      setBusy(false);
    }
  }
  const queue = queueDescription(input.queueMs, input.queuePct);
  // 5건 연속 확인으로 해결을 판정하는 문제만 진행 표시를 보여 준다. 과부하·바깥 확인·신호 끊김은 기준이 달라 글로만 알린다.
  const counted = i.status === "open" && i.kind !== "silent" && version != null && !input.externalIncident && !input.saturation &&
    !proof?.volume_quiet && !proof?.volume_recovering && !proof?.volume_unverified;
  const confirmed = Math.min(5, Math.max(0, streak));
  // 제목은 문제 문장 하나(T120 H3 안 A). 상태 카드는 같은 말을 되풀이하지 않고 숫자·처음 감지를 말한다.
  const heading = title(f, i);
  const stateTitle = summaryTitle(), stateDetail = summaryDetail();
  const firstSeen = (i.opened_version ? "버전 " + displayVersion(i.opened_version) + "에서 " : "") + when(i.opened_at) + "에 처음 감지했어요";
  const verdict = { title: prompt.diagnosis.title, confidence: prompt.diagnosis.confidence, reasons: prompt.diagnosis.reasons };
  // 고쳐졌는지 확인 3단계(sp-steps): 감지 → 고친 버전(또는 복구) → 확인 기준. 끝난 단계는 체크, 지금 단계는 진한 원.
  // 같은 버전에서 회복했으면 고친 버전 배포가 없었다(T132). 그 단계는 '배포 없이 회복'으로 쓴다.
  const sameVersion = recoveryKind(i) === "same_version";
  const deployFix = !input.externalIncident && i.kind !== "silent" && !sameVersion;
  const fixed = i.status === "resolved" || (deployFix && version != null);
  const notified = i.notifications.some(n => n.ok);
  const steps: { state: "done" | "now" | "todo"; label: string; sub?: ReactNode }[] = [
    { state: "done", label: notified ? "문제 감지 · 알림 보냄" : "문제 감지", sub: when(i.opened_at) },
    { state: fixed ? "done" : "now",
      label: input.externalIncident ? "바깥 응답 복구" : i.kind === "silent" ? "수집기 전송 재개" : input.stall ? "완료 흐름 회복"
        : sameVersion ? "배포 없이 회복" : fixed ? "고친 버전 배포" : "고친 버전 배포 기다리는 중",
      sub: sameVersion ? (i.opened_version ? "같은 버전 · " + displayVersion(i.opened_version) : undefined)
        : deployFix && version != null ? (i.status === "resolved" ? "해결 버전" : "확인 버전") + " · " + displayVersion(version)
        : deployFix && i.status !== "resolved" ? "배포하면 여기서 확인해 드려요" : undefined },
    { state: i.status === "resolved" ? "done" : fixed ? "now" : "todo",
      label: input.externalIncident ? externalRecoveryRule : i.kind === "silent" ? heartbeatResolution
        : sameVersion ? "같은 버전에서 10분 넘게 기준 아래이고 최근 사용이 정상" : input.saturation ? "완료된 두 분에서 연속으로 과부하 해소 확인" : input.stall ? "2분 동안 평소 절반 이상의 완료량과 끊김 0건을 확인" : input.openingRpm != null && input.openingRpm >= 2
        ? "새 버전에서 5번 연속 정상인지와 요청량을 함께 확인" : "새 버전에서 5번 연속 정상이면 해결" },
  ];
  const volume = !input.externalIncident && !input.saturation && input.openingRpm != null ? volumeComparison(input.openingRpm, input.currentRpm) : "";
  return (
    <>
      {/* B4 제목 줄: 문제 문장 옆에 양 한 번(T172). 크기는 sheep-size.ts 한곳에서 */}
      <div className="issue-head" style={sheepVars(sheepSize.issuePc, sheepSize.issuePhone)}>
        <PageHead title={heading} app={app}
          trail={[["문제", base + "/issues"], [displayText(f.name)]]} />
        <Sheep face={mascotFace({ incident: i.status })} fill />
      </div>
      {stale}
      <div className="sp-grid sp-grid-side">
        <div className="sp-stack">
          <section aria-label="문제 상태" className={"sp-card issue-overview" + (i.status === "open" ? " is-bad" : "")}>
            <Hero showSheep={false} badge={<StatusBadge state={i.status} />}
              mood={i.status === "open" ? "worried" : "relieved"} arrived={i.status === "resolved"}
              title={stateTitle === heading ? stateDetail : stateTitle} detail={stateTitle === heading ? firstSeen : stateDetail} />
            {queue && <p>{queue}</p>}
          </section>
          {/* 원인은 카드 하나에만. 앱 전체 수신 끊김(silent)은 코드 조사를 하지 않는다(ADR 2.3). 보고서가 없어도 아래 요청문은 그대로다. */}
          {ai && i.kind !== "silent" ? <AiReport api={ai} app={app.id} incident={i.id} verdict={verdict} /> : <VerdictCard verdict={verdict} />}
          {/* 알림이 여는 문제 화면 안의 그 문제 대화(ADR 2026-12-27 8.1). 서버가 없거나 꺼져 있으면 그리지 않는다 */}
          {chat && <Chat api={chat} app={app.id} incident={i.id} face={mascotFace({ incident: i.status })} issuePrompt={prompt.text} />}
          {f.kind === "deep" && <Card title="문제 감지 구간부터의 결과"><Outcomes stats={summarize(data.stats.filter(r => r.feature_id === f.id && Date.parse(r.bucket) <= Date.parse(i.closed_at ?? new Date(data.now).toISOString())))} /></Card>}
          <Card title="코딩 AI에 고쳐 달라고 하기" className="sp-prompt" aria-label="코딩 AI에 고쳐 달라고 하기">
            <p>
              요청문에 원인과 근거가 들어가요. 비밀 키는 들어가지 않고, 이메일·전화번호 같은 개인정보는 가린 뒤 복사돼요.
            </p>
            {/* 진한 복사 단추는 PC에서 여기 하나. 휴대폰은 아래 고정 단추 하나만 보인다(ui.css). */}
            {/* 아래 고정 단추에서 자동 복사가 막히면 여기서 전문 칸을 연다(본문 판·main 안, T172 수정 1). */}
            <div className="issue-copy"><Copy key={dockFailed ? "fail" : "ready"} startFailed={dockFailed} compact look text={prompt.text} title={copyTitle} /></div>
            <p>코딩 AI가 바꾼 코드는 배포 전에 한 번 확인해 주세요.</p>
            {prompt.invalid && (
              <p role="status">
                앱이 보낸 버전 값이 형식에 맞지 않아 가렸어요.
              </p>
            )}
            {prompt.strongCount > 0 ? (
              <p role="alert">
                오류 기록에 지시처럼 보이는 문장이 {prompt.strongCount}줄 있어요. 앱
                사용자가 일부러 넣었을 수 있어요.
              </p>
            ) : (
              prompt.weakCount > 0 && (
                <p role="status">
                  외부 주소나 명령어가 들어간 오류 기록이 {prompt.weakCount}줄
                  있어요. 보통은 정상 오류 메시지라 그대로 넣어요.
                </p>
              )
            )}
            {prompt.lines.map(
              (s, n) =>
                prompt.levels[n] !== "normal" && (
                  <p key={n}>
                    <mark>{prompt.levels[n] === "strong" ? "강함" : "약함"} · {s}</mark>
                  </p>
                ),
            )}
            <details>
              <summary>보낼 내용 미리 보기</summary>
              <pre tabIndex={0}>{prompt.text}</pre>
              {prompt.strongCount > 0 && (
                <details>
                  <summary>그대로 복사할 내용</summary>
                  <pre tabIndex={0}>{buildIssuePrompt(input, true).text}</pre>
                </details>
              )}
            </details>
            {prompt.strongCount > 0 && (
              <><p>그대로 복사하면 강함으로 표시한 줄도 데이터 블록에 포함돼요.</p>
              <Copy compact text={buildIssuePrompt(input, true).text} title="그대로 복사" /></>
            )}
          </Card>
          <IncidentServerSummary context={data.serverContext}/>
        </div>
        <div className="sp-stack">
          {(i.status === "open" || i.status === "resolved" || proof?.volume_unverified) && <Card id="verification"
            title={input.externalIncident ? "바깥 확인 결과" : i.kind === "silent" ? "신호 복구 확인" : "고쳐졌는지 확인"}>
            <ol className="sp-steps" aria-label="고쳐졌는지 확인 단계">{steps.map((step, n) => <li key={n} data-state={step.state}
              aria-current={step.state === "now" ? "step" : undefined}>
              <span className="sp-step-mark" aria-hidden="true">{step.state === "done" ? <Icon name="check" size={16} /> : n + 1}</span>
              <div><strong>{step.label}</strong>{step.sub && <small>{step.sub}</small>}</div>
              {step.state === "done" && <span className="sp-vh">끝남</span>}
            </li>)}</ol>
            {/* 과부하 확인 기준은 긴 문단이라 3단계 줄이 요약하고 원문은 [확인 기준 자세히]에 둔다. */}
            {!(input.saturation && i.status === "open") && <p>{i.status === "resolved" && i.kind !== "silent" && !input.externalIncident && !input.saturation
              ? (sameVersion ? "배포 없이 같은 버전에서 기준 아래로 돌아온 최근 사용 기록으로 해결을 확인했어요." : "새 버전의 최근 5건 사용 기록으로 해결을 확인했어요.")
              : verificationMessage()}</p>}
            {counted && <div className="sp-meter-row">
              <span className="sp-meter" role="img" aria-label={"5건 중 " + confirmed + "건 확인"}><span style={{ width: confirmed * 20 + "%" }} /></span>
              <small className="sp-num">{confirmed} / 5건</small>
            </div>}
            {(volume || (input.saturation && i.status === "open")) && <details className="sp-steps-more"><summary>확인 기준 자세히</summary>
              {input.saturation && i.status === "open" && <p>{verificationMessage()}</p>}{volume && <p>{volume}</p>}</details>}
            {i.status === "resolved" && <div className="resolved-fill" aria-hidden="true" />}
          </Card>}
          <Card title="지금까지 흐름">
            <Timeline events={events.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
              .map(event => ({ ...event, date: when(event.at) }))} />
          </Card>
          <details className="sp-card sp-details">
            <summary>자세히<span className="sp-details-hint">{[route(f) && "기능 주소", stepName(data.step) && "실패한 단계",
              data.samples.length ? "최근 오류 예시 " + Math.min(5, data.samples.length) + "개" : "오류 예시 없음"].filter(Boolean).join(", ")}</span></summary>
            <p className="sp-mono">{route(f)}</p>
            {stepName(data.step) && <p>실패한 단계 · {stepName(data.step)}</p>}
            <Samples data={data} />
          </details>
          {i.status === "open" && !dismissed && (
            <section className="sp-card sp-dismiss">
              {/* 실수로 실제 문제를 닫지 않게 한 번 더 묻는다. 앱 모드 더 보기 시트와 같은 문구·순서(취소 먼저, T126). */}
              {asking ? <div role="group" aria-labelledby="dismiss-ask" aria-describedby="dismiss-warn">
                <p id="dismiss-ask"><strong>{dismissAsk}</strong></p>
                <p id="dismiss-warn">{dismissWarn(i.kind)}</p>
                <div className="sp-dismiss-actions">
                  <button ref={cancelAsk} className="secondary" disabled={busy} onClick={() => setAsking(false)}>취소</button>
                  <button className="secondary" disabled={busy} aria-busy={busy} onClick={close}>
                    {busy ? "닫는 중" : "문제 아님으로 닫기"}
                  </button>
                </div>
              </div> : <>
                <p>닫으면 {dismissScope(i.kind)}</p>
                <button ref={openAsk} className="secondary" onClick={() => setAsking(true)}>문제 아님으로 닫기</button>
              </>}
            </section>
          )}
          <p role="status" className="sp-feedback">{feedback}</p>
        </div>
      </div>
      {/* 휴대폰에서만 보이는 아래 고정 복사 단추. 아래 탭 바로 위에 붙고, 본문 아래 여백을 그만큼 늘린다. */}
      {/* 본문 판(흐림) 밖 자리로 옮겨 그려 화면 아래에 붙인다(DockSlot, T172). 자리가 없으면(시험 등) 제자리에 */}
      {/* 자동 복사가 막히면 이 판을 내리고 본문 안 복사 칸(issue-copy)에서 전문 칸을 연다. main 밖에 칸이 생기지 않게 한다 */}
      {i.status === "open" && !dismissed && !dockFailed && (dockSlot
        ? createPortal(dock, dockSlot)
        : dock)}
    </>
  );
}
