/**
 * 앱 모드 화면(T123, 시안 A "받은 알림 → 조치"). 안드로이드 앱(TWA)·설치형 PWA에서만 쓴다(app-mode.ts).
 * 브라우저 화면(Shell·Monitor)은 그대로 두고 App.tsx가 appMode일 때만 이 파일의 화면으로 갈라 보낸다.
 * 색은 app-theme.css의 --app-* 토큰만 쓴다.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useNavigationType, useParams } from "react-router-dom";
import type { AppSummary, Gateway } from "./data";
import type { Feature, Incident, Monitor } from "./monitor-data";
import { approximateDuration, failurePeriod } from "./monitor-data";
import { copyFeedback } from "./app-mode";
import { buildLabel } from "./update-check";
import { forgetHome, historyIdx, homeSpot, rememberHome } from "./app-history";
import { Chat } from "./Chat";
import { Copy } from "./Connect";
import { appVerdict, causeLine, hasOtherOpen, headline, issueBars, silentTitle, type SceneSky } from "./issue-scene";
import { useChatReady, useKeepFocus, useOnline } from "./issue-hooks";
import { SceneBars, SceneSheep, SceneTray, TrayPane, TrayRow } from "./IssueScene";
import { aiCategory, aiConfidence, AiPending, AiReportDetails, useAiReport } from "./AiReport";
import { aiCommandNotice, aiInjectionWarning, looksLikeCommand, stripBidi, type AiReportApi } from "./ai-report-api";
import { CurrentAppName } from "./Layout";
import { LogoutButton } from "./LogoutButton";
import { faceLabel, mascotFace, Sheep } from "./Sheep";
import { sheepSize, sheepVars } from "./sheep-size";
import { status as statusName } from "./IncidentSummary";
import { buildIssuePrompt, externalRecoveryRule, heartbeatResolution, saturationRecoveryRule, volumeUnverifiedMessage } from "./issue-prompt";
import { closedAt, commaDetails, details, dismissAsk, dismissWarn, heartbeat, issueContext, recoveryKind, recoveryText, title, versionWord } from "./incident-view";
import { displayText } from "./normalize";
import { failureKind, failureText, isSessionText } from "./net";
import { Icon, InAppFrame, ReloginButton, ShellApp, type IconName } from "./ui";
import "./styles/app-theme.css";
import "./styles/app-shell.css";

/* ---------- 작은 도우미 ---------- */

const minutesSince = (at: string, now = Date.now()) => Math.max(0, Math.floor((now - Date.parse(at)) / 60000));
export function elapsed(at: string, now = Date.now()) {
  const m = minutesSince(at, now);
  if (m < 60) return m + "분";
  if (m < 1440) return Math.floor(m / 60) + "시간";
  return Math.floor(m / 1440) + "일";
}
function relative(at: string) {
  const m = minutesSince(at);
  if (m < 1) return "방금";
  if (m < 60) return m + "분 전";
  if (m < 1440) return Math.floor(m / 60) + "시간 전";
  return new Date(at).toLocaleDateString("ko-KR", { timeZone: "Asia/Seoul" });
}
const clock = (at: string) => new Date(at).toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Seoul" });
const featureOf = (data: Monitor, i: Incident): Feature | undefined =>
  i.kind === "silent" ? heartbeat : data.features.find(f => f.id === i.feature_id);

/** 건수는 천 단위 쉼표로(T127 L4). 숫자가 아닌 값은 그대로 글자로 쓴다. */
const count = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value.toLocaleString("ko-KR") : displayText(String(value));
/** 웹 공용 문장(incident-view details)의 'N건'에 앱 화면에서만 천 단위 쉼표를 넣는다. 웹 문제 목록은 그대로(T127 수정1). */
export const appDetails = commaDetails;

type Tab = "alerts" | "apps" | "settings";
// 첫 탭은 '홈'(T127 M5: 내용이 알림 목록이 아니라 홈이다). 설정 탭은 톱니 있는 cog(M6: gear는 해로 읽힘).
const tabs: readonly (readonly [Tab, string, string, IconName])[] = [
  ["alerts", "홈", "/apps", "home"],
  ["apps", "내 앱", "/apps/mine", "apps"],
  ["settings", "설정", "/apps/settings", "cog"],
];
/** 탭 배지는 99를 넘으면 "99+"로 줄인다. 화면 낭독기에는 실제 수(T127 L5). */
export const badgeText = (total: number) => total > 99 ? "99+" : String(total);

/** 뒤로: 앱 안 기록이 있으면 그대로 뒤로, 처음 연 화면이면 부모 화면으로 바꾼다(앱이 닫히지 않게). */
function useBack(parent: string) {
  const navigate = useNavigate();
  return useCallback(() => {
    if (historyIdx() > 0) navigate(-1);
    else navigate(parent, { replace: true });
  }, [navigate, parent]);
}

/** 불러오기 + 다시 불러오기 + 연결이 돌아오면 저절로 다시 불러오기. */
function useLoad<T>(load: () => Promise<T>) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState(false);
  // 실패 이유 한 문장(net.ts). 세션 만료·권한·서버 오류마다 할 일이 달라 '인터넷 확인' 한 가지로 안내하지 않는다(T149).
  const [reason, setReason] = useState("");
  // 지워졌거나 내 것이 아니어서 없는 기록인지. 다시 불러와도 나오지 않으므로 화면이 다르게 말할 수 있게 나눈다(V2-T16).
  const [missing, setMissing] = useState(false);
  const [at, setAt] = useState(0);
  const active = useRef(true);
  // 요청 순번: 먼저 보낸 요청이 늦게 오면(당겨서 새로고침 뒤 이전 읽기가 늦게 도착 등) 새 답을 덮지 않게 마지막 요청의 답만 쓴다.
  const latest = useRef(0);
  const run = useCallback(async () => {
    const turn = ++latest.current;
    try {
      const value = await load();
      if (!active.current || turn !== latest.current) return;
      setData(value);
      setError(false);
      setMissing(false);
      setAt(Date.now());
    } catch (cause) {
      if (active.current && turn === latest.current) {
        setError(true);
        // 종류를 모르는 실패는 앱 문구(다시 열기)를 그대로 쓴다. 웹 문구의 '새로고침'은 앱 틀에 맞지 않는다(T127 L1).
        // failureText를 늘 불러 종류를 모르는 실패도 콘솔에 단서(code·status)를 남긴다.
        const text = failureText(cause, undefined, "app-mode.load");
        setReason(failureKind(cause) === "unknown" ? "" : text);
        // 한 번 없다고 확인된 기록은 그 뒤 인터넷이 끊겨도 없는 기록이다. 다시 읽혔을 때만 푼다(V2-T18)
        if (failureKind(cause) === "missing") setMissing(true);
      }
    }
  }, [load]);
  useEffect(() => {
    active.current = true;
    setMissing(false);
    void run();
    const again = () => void run();
    window.addEventListener("online", again);
    return () => {
      active.current = false;
      window.removeEventListener("online", again);
    };
  }, [run]);
  return { data, error, reason, missing, at, run };
}
/** 본문이 제목 줄 밑으로 스크롤됐는지. 그때만 제목 줄 아래에 경계를 그어 내용과 나눈다(T126). */
function useScrolled() {
  const [scrolled, setScrolled] = useState(() => window.scrollY > 0);
  useEffect(() => {
    const update = () => setScrolled(window.scrollY > 0);
    update();
    window.addEventListener("scroll", update, { passive: true });
    return () => window.removeEventListener("scroll", update);
  }, []);
  return scrolled;
}
/** 0.3초가 넘을 때만 뼈대를 보인다. */
function useLate(ms = 300) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), ms);
    return () => clearTimeout(timer);
  }, [ms]);
  return late;
}

/* ---------- 당겨서 새로고침 ---------- */

const catchAt = 72;
/** 스크롤 맨 위 + [data-no-pull] 밖 + 세로 이동이 가로보다 클 때만. 끄는 동안 1:1, 72px을 넘으면 0.5배. */
function usePull(refresh?: () => Promise<unknown>) {
  const [distance, setDistance] = useState(0);
  const [phase, setPhase] = useState<"idle" | "drag" | "spin" | "settle">("idle");
  const latest = useRef(refresh);
  useEffect(() => { latest.current = refresh; });
  const enabled = Boolean(refresh);
  useEffect(() => {
    if (!enabled) return;
    let start: { x: number; y: number } | null = null;
    let decided = false, pulled = 0, busy = false;
    function down(event: TouchEvent) {
      const target = event.target as Element | null;
      if (busy || event.touches.length !== 1 || window.scrollY > 0 ||
        target?.closest?.("[data-no-pull], input, textarea, select, .ax-tray, .ax-dim")) { start = null; return; }
      start = { x: event.touches[0].clientX, y: event.touches[0].clientY };
      decided = false;
      pulled = 0;
    }
    function move(event: TouchEvent) {
      if (!start) return;
      const dx = event.touches[0].clientX - start.x, dy = event.touches[0].clientY - start.y;
      if (!decided) {
        if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
        if (dy <= 0 || Math.abs(dx) > Math.abs(dy)) { start = null; return; }
        decided = true;
        setPhase("drag");
      }
      pulled = Math.max(0, dy <= catchAt ? dy : catchAt + (dy - catchAt) * .5);
      setDistance(pulled);
    }
    function up() {
      if (!start || !decided) { start = null; return; }
      start = null;
      if (pulled >= catchAt && latest.current) {
        busy = true;
        setPhase("spin");
        setDistance(56);
        void latest.current().finally(() => {
          busy = false;
          setPhase("settle");
          setDistance(0);
        });
      } else {
        setPhase("settle");
        setDistance(0);
      }
    }
    window.addEventListener("touchstart", down, { passive: true });
    window.addEventListener("touchmove", move, { passive: true });
    window.addEventListener("touchend", up);
    window.addEventListener("touchcancel", up);
    return () => {
      window.removeEventListener("touchstart", down);
      window.removeEventListener("touchmove", move);
      window.removeEventListener("touchend", up);
      window.removeEventListener("touchcancel", up);
    };
  }, [enabled]);
  const shown = Math.min(distance, catchAt);
  // 표시는 제목 줄 바로 아래 제자리에서 커지며 나타난다. 전에는 제목 줄 뒤에서 미끄러져 나와 44px 넘게 끌기 전까지
  // 제목 줄에 가려 보이지 않았다(T128). 돌 때는 본문이 56px 내려가 생긴 빈자리(8~48px)에 들어간다.
  const progress = phase === "spin" ? 1 : shown / catchAt;
  const indicator = phase === "idle" ? null : <>
    <div className={"ax-ptr" + (phase === "spin" ? " spin" : "") + (phase === "settle" ? " settle" : "")} aria-hidden="true"
      style={{ transform: "scale(" + (.4 + .6 * progress) + ")" + (phase === "spin" ? "" : " rotate(" + shown * 4 + "deg)"), opacity: progress }}>
      <Icon name="refresh" size={22} />
    </div>
    {phase === "spin" && <p className="sp-vh" role="status">새로 불러오는 중이에요.</p>}
  </>;
  const style: CSSProperties | undefined = distance ? { transform: "translateY(" + distance + "px)" } : undefined;
  return { indicator, style, settle: phase === "settle" };
}

/* ---------- 틀: 제목 줄 + 아래 탭 ---------- */

/**
 * 알림 탭 배지: 어느 화면에서나 모든 앱의 열린 문제 합계(App이 앱 모드에서 AppBadgeProvider로 감싼다).
 * 처음 한 번 앱 목록을 읽고, 홈·내 앱이 새로 불러올 때마다 그 합계로 고친다.
 * 앱 목록 요청은 apps()로 함께 쓴다: 이미 가는 요청이 있으면 그 답을 나눠 받아, 처음 홈·내 앱을 열 때 한 번만 부른다(T125).
 * 문제를 닫거나 앱 개요를 새로고침하면 refresh()로 새로 읽어 배지를 바로 고친다.
 */
type Badge = {
  total?: number;
  report: (total: number) => void;
  /** 앱 목록. fresh면 가는 요청을 나눠 받지 않고 새로 부른다(바꾼 뒤 읽기). */
  apps?: (fresh?: boolean) => Promise<AppSummary[]>;
  refresh: () => Promise<void>;
};
/** 시험이 지난 회원의 report·refresh를 붙잡아 회원이 바뀐 뒤 불러 볼 수 있게 내보낸다(T127). */
export const BadgeContext = createContext<Badge>({ report: () => {}, refresh: async () => {} });
export const openTotal = (apps: AppSummary[]) => apps.reduce((sum, app) => sum + app.issues, 0);
export function AppBadgeProvider({ api, active, member, children }: { api: Gateway; active: boolean; member?: string | null; children: ReactNode }) {
  const [total, setTotal] = useState<number>();
  // 가는 요청은 누구의 것인지와 함께 둔다. 회원이 바뀐 뒤 화면이 먼저 apps()를 불러도(자식 효과가 먼저 돈다) 지난 회원의 요청을 나눠 받지 않는다(T126).
  const pending = useRef<{ member?: string | null; request: Promise<AppSummary[]> }>(undefined);
  const apps = useCallback((fresh = false) => {
    const shared = pending.current;
    if (!fresh && shared && shared.member === member) return shared.request;
    const request: Promise<AppSummary[]> = api.apps().finally(() => { if (pending.current?.request === request) pending.current = undefined; });
    pending.current = { member, request };
    return request;
  }, [api, member]);
  const on = active && !!member;
  // 지금 회원. 늦게 온 답이 다른 회원의 배지를 덮지 않게 답을 쓰기 전에 견준다.
  const currentMember = useRef(member);
  const refresh = useCallback(async () => {
    if (!on) return;
    try {
      const list = await apps(true);
      if (currentMember.current === member) setTotal(openTotal(list));
    } catch { /* 배지는 그대로 둔다 */ }
  }, [apps, on, member]);
  // 로그아웃하거나 다른 회원으로 바뀌면 지난 로그인의 홈 자리와 가는 요청을 잊는다. 처음 정해질 때(없음 → 회원)는 홈이 막 채운 값을 지우지 않는다.
  const lastMember = useRef(member);
  useEffect(() => {
    currentMember.current = member;
    if (lastMember.current !== member) pending.current = undefined;
    if (lastMember.current && lastMember.current !== member) forgetHome();
    lastMember.current = member;
  }, [member]);
  useEffect(() => {
    setTotal(undefined);
    if (!on) return;
    let live = true;
    // 화면(홈·내 앱)의 효과가 먼저 돌아 요청을 시작했으면 그 요청을 나눠 받는다.
    const load = () => void apps().then(list => { if (live) setTotal(openTotal(list)); }, () => { /* 배지만 비운다 */ });
    load();
    window.addEventListener("online", load);
    return () => {
      live = false;
      window.removeEventListener("online", load);
    };
  }, [apps, on, member]);
  // 화면이 알린 합계도 같은 회원일 때만 쓴다(화면은 회원마다 새로 그리지만, 그 전에 시작한 불러오기가 늦게 올 수 있다).
  const report = useCallback((next: number) => { if (currentMember.current === member) setTotal(next); }, [member]);
  const value = useMemo(() => ({ total, report, apps: on ? apps : undefined, refresh }), [total, report, apps, on, refresh]);
  return <BadgeContext.Provider value={value}>{children}</BadgeContext.Provider>;
}
function useReportBadge(total: number | undefined) {
  const { report } = useContext(BadgeContext);
  useEffect(() => { if (total != null) report(total); }, [report, total]);
}

function TabBar({ current }: { current?: Tab }) {
  const navigate = useNavigate();
  const { total: badge } = useContext(BadgeContext);
  // 탭 바꾸기: 알림 탭은 새로 쌓지 않고 기록 속 홈 자리로 돌아간다(홈이 여러 번 쌓이지 않게).
  // 홈에서 다른 탭으로는 한 칸 쌓고(뒤로 → 홈), 다른 탭끼리는 바꿔 끼운다. 홈에서 뒤로 → 앱 종료.
  function go(tab: Tab, path: string) {
    if (tab === current) return;
    if (tab === "alerts") {
      const idx = historyIdx(), home = homeSpot();
      if (home != null && home < idx) navigate(home - idx);
      else navigate(path, { replace: true });
    } else if (current === "alerts") navigate(path);
    else navigate(path, { replace: true });
  }
  return <nav className="ax-nav" aria-label="아래 탭">
    {tabs.map(([tab, label, path, icon]) => <Link key={tab} to={path} aria-current={tab === current ? "page" : undefined}
      onClick={event => { event.preventDefault(); go(tab, path); }}>
      <span className="ax-pill"><Icon name={icon} size={24} /></span>{label}
      {/* 화면 낭독기 이름은 '홈, 1건 열림'(탭 이름과 배지 사이 쉼표·띄어쓰기). 99를 넘으면 화면은 99+, 낭독기는 실제 수 */}
      {tab === "alerts" && badge ? <span className="ax-badge">{badge > 99
        ? <><span aria-hidden="true">{badgeText(badge)}</span><span className="sp-vh">, {badge}건 열림</span></>
        : <><span className="sp-vh">, </span>{badge}<span className="sp-vh">건 열림</span></>}</span> : null}
    </Link>)}
  </nav>;
}

export function AppFrame({ title: heading, back, asHeading = true, tab, actions, bottom, refresh, sky, covered, children }: {
  title: string; back?: string; asHeading?: boolean; tab?: Tab; actions?: ReactNode;
  bottom?: ReactNode; refresh?: () => Promise<unknown>;
  /** 하늘 바탕 화면(V2-T16, app-scene.css). 상태를 아직 모르면 "none"이라 하늘을 칠하지 않는다. */
  sky?: SceneSky | "none";
  /** 판이 위에 떠 있는 동안 제목 줄과 본문을 누르거나 읽을 수 없게 한다. */
  covered?: boolean; children: ReactNode;
}) {
  const h1 = useRef<HTMLHeadingElement>(null);
  const navType = useNavigationType();
  const { key } = useLocation();
  // 들어올 때의 방향만 본다. 같은 화면에서 시트를 열고 닫는 기록(같은 주소)으로는 화면 전환 움직임을 다시 돌리지 않는다(T126).
  const [cameBack] = useState(() => navType === "POP" && key !== "default");
  const goBack = useBack(back ?? "/apps");
  const pull = usePull(refresh);
  const scrolled = useScrolled();
  useEffect(() => { h1.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    // 단추·링크를 길게 눌러도 브라우저 링크 메뉴가 뜨지 않게. 글은 그대로 고를 수 있다.
    const stop = (event: MouseEvent) => {
      if ((event.target as Element | null)?.closest?.(".ax a, .ax button")) event.preventDefault();
    };
    document.addEventListener("contextmenu", stop);
    return () => document.removeEventListener("contextmenu", stop);
  }, []);
  const layout = sky ? " is-scene" : tab ? "" : bottom ? " has-actbar" : " no-tabs";
  // 아래 탭 화면(홈·내 앱·설정)끼리는 내용을 바로 바꾼다. 미끄러져 들어오는 움직임은 목록 → 상세(뒤로 단추가 있는 화면)에만(T127 M4).
  const enter = tab && !back ? "" : " ax-enter" + (cameBack ? " is-back" : "");
  return <div className={"ax" + layout}>
    {sky && <div className={"ax-sky is-" + sky} aria-hidden="true" />}
    <a className="skip" href="#main" inert={covered}>본문으로 가기</a>
    <header inert={covered} className={"ax-top" + (back ? " has-back" : "") + (scrolled ? " is-scrolled" : "")}>
      {back && <button type="button" className="ax-iconbtn" aria-label="뒤로 가기" onClick={goBack}><Icon name="back" size={24} /></button>}
      {asHeading ? <h1 ref={h1} tabIndex={-1}>{heading}</h1> : <span className="ax-title">{heading}</span>}
      {actions}
    </header>
    {pull.indicator}
    <main id="main" inert={covered} className={"ax-body" + enter + (pull.settle ? " settle" : "")}
      style={pull.style}>
      {children}
    </main>
    {tab && <TabBar current={tab} />}
    {bottom}
  </div>;
}

/* ---------- 목록 부품 ---------- */

type Tone = "bad" | "ok" | "wait" | "neutral";
function Row({ to, tone = "neutral", icon, label, sub, trail, one = false, compact = false }: {
  to: string; tone?: Tone; icon: IconName; label: string; sub?: string; trail?: ReactNode; one?: boolean;
  /** 제목은 두 줄까지, 보조 줄은 한 줄(넘치면 말줄임). 홈 열린 문제 카드가 4줄로 길어지지 않게(T128). */
  compact?: boolean;
}) {
  return <li><Link className={"ax-row" + (one ? " one" : "") + (compact ? " is-compact" : "")} to={to}>
    <span className={"ax-lead " + tone} aria-hidden="true"><Icon name={icon} size={one ? 18 : 24} /></span>
    <span className="ax-tx"><b>{label}</b>{sub && <small>{sub}</small>}</span>
    {trail != null && <span className="ax-trail">{trail}</span>}
  </Link></li>;
}
const appState = (app: AppSummary) => app.issues ? "bad" : app.first_record_at ? "ok" : "wait";
const appStateText = (app: AppSummary) => app.issues ? "문제 " + app.issues : app.first_record_at ? "괜찮아요" : "기록을 기다려요";
function AppRows({ apps, label }: { apps: AppSummary[]; label: string }) {
  return <ul className="ax-list" aria-label={label}>
    {apps.map(app => {
      const state = appState(app);
      return <Row key={app.id} one to={"/apps/" + encodeURIComponent(app.id) + (app.first_record_at ? "" : "/connect")}
        tone={state} icon={state === "bad" ? "alert" : state === "ok" ? "ok" : "wait"}
        label={displayText(app.name)} trail={<>{appStateText(app)}<Icon name="go" size={18} /></>} />;
    })}
  </ul>;
}
type OpenIssue = { app: AppSummary; incident: Incident; feature?: Feature };
/**
 * 열린 문제 한 줄. 경과(N분째)는 오른쪽 끝에 두고, 보조 줄은 하나만: 여러 앱을 모은 홈은 앱 이름(어느 앱인지가 먼저),
 * 한 앱 안(앱 개요)은 건수. 건수는 문제 상세 머리에 그대로 있다(T128: 홈 카드가 제목 2줄 + 보조 2줄로 길어짐).
 */
function IssueRow({ item, withApp = true }: { item: OpenIssue; withApp?: boolean }) {
  const { app, incident, feature } = item;
  const sub = withApp ? displayText(app.name) : appDetails(details(incident, incident.metric_at_open, feature));
  return <Row to={"/apps/" + encodeURIComponent(app.id) + "/issues/" + encodeURIComponent(incident.id)} tone="bad" icon="alert"
    label={title(feature, incident)} sub={sub} compact={withApp}
    trail={<><span className="ax-num">{elapsed(incident.opened_at)}째</span><Icon name="go" size={18} /></>} />;
}
function Skeleton() {
  return <div aria-busy="true">
    <div className="ax-sum"><span className="ax-skel" style={{ height: 14, width: 90 }} />
      <span className="ax-skel" style={{ height: 28, width: 230, marginTop: 10 }} /></div>
    <ul className="ax-list" style={{ marginTop: 20 }}>{[70, 60].map(w => <li key={w}><div className="ax-row">
      <span className="ax-lead ax-skel" /><span className="ax-tx"><span className="ax-skel" style={{ height: 16, width: w + "%" }} />
        <span className="ax-skel" style={{ height: 12, width: w - 25 + "%", marginTop: 8 }} /></span></div></li>)}</ul>
  </div>;
}
function Loading() {
  const late = useLate();
  return <>
    <p className="sp-vh" role="status">불러오는 중이에요.</p>
    {late && <Skeleton />}
  </>;
}
function LoadFailed({ title: text, retry, detail }: { title: string; retry: () => void; detail?: string }) {
  return <div className="ax-empty" role="alert">
    <span className="ax-empty-icon" aria-hidden="true"><Icon name="alert" size={24} /></span>
    <h2>{text}</h2>
    <p>{detail || "계속 안 되면 잠시 뒤 다시 열어 주세요. 인터넷 연결도 확인해 주세요."}</p>
    {/* 로그인 만료면 '다시 로그인'이 주 행동, 다시 불러오기는 회색(T149 제안 P4). */}
    {isSessionText(detail) && <ReloginButton className="ax-btn inline" />}
    <button type="button" className={"ax-btn inline" + (isSessionText(detail) ? " tonal" : "")} onClick={retry}><Icon name="refresh" size={18} />다시 불러오기</button>
  </div>;
}
/** 이미 받은 내용이 있을 때: 지우지 않고 맨 위 띠만. */
function Stale({ online, error, at, retry }: { online: boolean; error: boolean; at: number; retry: () => void }) {
  if (online && !error) return null;
  const time = at ? clock(new Date(at).toISOString()) + "에 받은 내용이에요" : "";
  return <p className="ax-strip" role="status">
    <Icon name="wait" size={18} />
    {online ? "새 기록을 불러오지 못했어요. " + time : "인터넷이 끊겼어요. " + time}
    {online && <button type="button" className="secondary" onClick={retry}>다시 불러오기</button>}
  </p>;
}

/* ---------- 홈(알림 탭) ---------- */

/** 모든 앱의 열린 문제: 앱 목록(apps) + 열린 문제가 있는 앱만 기존 조회(monitor)로. 새 DB 조회 없음. */
export async function loadOpenIssues(api: Gateway, list: () => Promise<AppSummary[]> = () => api.apps()) {
  const apps = await list();
  const lists = await Promise.all(apps.filter(app => app.issues > 0).map(async app => {
    const data = await api.monitor(app.id);
    return data.incidents.filter(i => i.status === "open").map(incident => ({ app, incident, feature: featureOf(data, incident) }));
  }));
  const open = lists.flat().sort((a, b) => Date.parse(b.incident.opened_at) - Date.parse(a.incident.opened_at));
  return { apps, open };
}
const shownAtFirst = 3;
export function AppHome({ api }: { api: Gateway }) {
  const { apps: shared } = useContext(BadgeContext);
  const load = useCallback(() => loadOpenIssues(api, shared), [api, shared]);
  const { data, error, reason, at, run } = useLoad(load);
  const online = useOnline();
  const [all, setAll] = useState(false);
  useReportBadge(data && openTotal(data.apps));
  useEffect(() => { rememberHome(); }, []);
  const account = <Link className="ax-iconbtn" to="/account" aria-label="내 계정"><Icon name="user" size={24} /></Link>;
  let body: ReactNode;
  if (!data) body = error ? <LoadFailed title="앱 목록을 불러오지 못했어요" detail={reason} retry={() => void run()} /> : <Loading />;
  else if (!data.apps.length) body = <div className="ax-empty" style={sheepVars(sheepSize.mineFirstPc, sheepSize.mineFirstPhone)}>
    <Sheep fill /><h2>아직 등록한 앱이 없어요</h2>
    <p>앱을 등록하면 느려지거나 실패할 때 바로 알려 드릴게요. 연결은 PC에서 하면 더 편해요.</p>
    <Link className="ax-btn" to="/apps/new">앱 등록하기</Link>
  </div>;
  else {
    const { apps, open } = data;
    const troubled = new Set(open.map(item => item.app.id));
    const waiting = apps.filter(app => !app.first_record_at).length;
    const newest = apps.map(app => app.last).filter((v): v is string => !!v).sort().at(-1);
    body = <>
      {open.length ? <div className="ax-sum">
        <p>앱 {apps.length}개 중 {troubled.size}개</p>
        <strong>{troubled.size === 1 ? displayText(open[0].app.name) : "앱 " + troubled.size + "개"}에 <em>문제 {open.length}개</em>가 열려 있어요</strong>
      </div> : <div className="ax-ok" style={sheepVars(sheepSize.mineOkPc, sheepSize.mineOkPhone)}>
        <Sheep fill />
        <div><strong>{waiting === apps.length ? "첫 기록을 기다려요" : "다 괜찮아요"}</strong>
          {/* 두 사실은 줄을 나눠 쓴다. 한 줄로 이으면 360폭에서 가운뎃점만 줄 끝에 남는다(T127 10장). */}
          <span>{waiting === apps.length ? "연결한 앱을 한 번 써 보면 기록이 와요"
            : waiting ? "앱 " + (apps.length - waiting) + "개가 평소대로 돌고 있어요" : "앱 " + apps.length + "개 모두 평소대로 돌고 있어요"}</span>
          {waiting !== apps.length && newest && <span>마지막 기록 {relative(newest)}</span>}</div>
      </div>}
      <Stale online={online} error={error} at={at} retry={() => void run()} />
      {open.length > 0 && <>
        <div className="ax-sec"><h2 id="ax-open">열린 문제</h2>
          {open.length > shownAtFirst && <button type="button" aria-expanded={all} aria-controls="ax-open-list" onClick={() => setAll(v => !v)}>
            {all ? "접기" : "모두 보기 " + open.length}</button>}</div>
        <ul className="ax-list" id="ax-open-list" aria-labelledby="ax-open">
          {(all ? open : open.slice(0, shownAtFirst)).map(item => <IssueRow key={item.incident.id} item={item} />)}
        </ul>
      </>}
      <div className="ax-sec"><h2>내 앱</h2>{apps.length < 3 && <Link to="/apps/new">앱 등록하기</Link>}</div>
      <AppRows apps={apps} label="내 앱" />
    </>;
  }
  return <AppFrame title="쉽앤핑" tab="alerts" actions={account} refresh={run}>{body}</AppFrame>;
}

/* ---------- 내 앱 탭 ---------- */

export function AppMine({ api }: { api: Gateway }) {
  const { apps: shared } = useContext(BadgeContext);
  const load = useCallback(() => shared ? shared() : api.apps(), [api, shared]);
  const { data, error, reason, at, run } = useLoad(load);
  const online = useOnline();
  useReportBadge(data && openTotal(data));
  return <AppFrame title="내 앱" tab="apps" refresh={run}>
    {!data ? error ? <LoadFailed title="앱 목록을 불러오지 못했어요" detail={reason} retry={() => void run()} /> : <Loading />
      : <>
        <Stale online={online} error={error} at={at} retry={() => void run()} />
        {data.length ? <>
          <div className="ax-sec"><h2>등록한 앱 {data.length}개 / 3개</h2></div>
          <AppRows apps={data} label="등록한 앱" />
        </> : <div className="ax-empty" style={sheepVars(sheepSize.mineFirstPc, sheepSize.mineFirstPhone)}><Sheep fill /><h2>아직 등록한 앱이 없어요</h2>
          <p>앱을 등록하면 코딩 AI에 붙여 넣을 연결 요청문을 드려요.</p></div>}
        {/* 앱이 이미 있으면 등록 단추는 회색: 화면에서 가장 센 요소가 목록이 되게(T127 L2). */}
        <div className="ax-block">
          {data.length < 3 ? <Link className={"ax-btn" + (data.length ? " tonal" : "")} to="/apps/new">앱 등록하기</Link>
            : <button type="button" className="ax-btn tonal" disabled>앱 등록하기</button>}
          <p className="ax-note">무료 베타는 회원당 앱 3개까지예요.</p>
        </div>
      </>}
  </AppFrame>;
}

/* ---------- 설정 탭 ---------- */

export function AppSettingsTab({ onLogout }: { onLogout: (deviceOnly?: boolean) => Promise<void> }) {
  return <AppFrame title="설정" tab="settings">
    <div className="ax-sec"><h2>알림</h2></div>
    <ul className="ax-list" aria-label="알림">
      {/* 줄 이름과 여는 화면 제목을 같은 말('알림 설정', 문장 사전 S9)로(T128). 무엇을 고르는지는 보조 줄이 말한다 */}
      <Row to="/apps/notifications" icon="bell" label="알림 설정" sub="이 휴대폰 · 슬랙 · 이메일" trail={<Icon name="go" size={18} />} />
    </ul>
    <div className="ax-sec"><h2>계정</h2></div>
    <ul className="ax-list" aria-label="계정">
      <Row one to="/account" icon="user" label="내 계정" trail={<Icon name="go" size={18} />} />
    </ul>
    {/* 정보(V2-T8): 두 문서는 앱 안 화면으로 열어 제목 줄의 뒤로로 설정에 돌아온다. 버전은 웹 빌드 ID에서 만든 값이라 '화면 버전'이다 */}
    <div className="ax-sec"><h2>정보</h2></div>
    <ul className="ax-list" aria-label="정보">
      <Row one to="/apps/settings/privacy" icon="lock" label="개인정보처리방침" trail={<Icon name="go" size={18} />} />
      <Row one to="/apps/settings/notices" icon="list" label="오픈소스 고지" trail={<Icon name="go" size={18} />} />
      {/* 누르는 줄이 아니라 값만 보이는 줄. 값은 보조 줄로 두어 글자 200%에서도 이름을 밀어내지 않고 줄을 바꾼다 */}
      <li><div className="ax-row">
        <span className="ax-lead neutral" aria-hidden="true"><Icon name="apps" size={24} /></span>
        <span className="ax-tx"><b>화면 버전</b><small className="ax-version">{buildLabel()}</small></span>
      </div></li>
    </ul>
    <div className="ax-block ax-logout"><LogoutButton logout={onLogout} /></div>
  </AppFrame>;
}

/* ---------- 설정 > 개인정보처리방침 · 오픈소스 고지 ---------- */

type AppDoc = { kind: "privacy"; main: HTMLElement } | { kind: "notices"; text: string };
const docTitle = { privacy: "개인정보처리방침", notices: "오픈소스 고지" } as const;
/**
 * 웹과 같은 정적 문서(public/privacy.html, public/third-party-notices.txt)를 읽어 앱 틀 안에 보인다. 문서를 두 벌로 두지 않는다.
 * 처리방침은 JS·인라인 style이 없는 우리 정적 파일이고(privacy.test.ts), 그래도 본문만 남기고 스크립트·스타일 요소와 on 속성을 걷어 옮긴다.
 */
async function loadDoc(kind: AppDoc["kind"]): Promise<AppDoc> {
  const response = await fetch(kind === "privacy" ? "/privacy.html" : "/third-party-notices.txt", { cache: "no-cache" });
  if (!response.ok) throw Error("document " + response.status);
  const text = await response.text();
  if (kind === "notices") return { kind, text };
  const main = new DOMParser().parseFromString(text, "text/html").querySelector("main");
  if (!main) throw Error("document without main");
  main.querySelectorAll(".home, h1, script, style, link, iframe, object, embed").forEach(node => node.remove());
  main.querySelectorAll("*").forEach(node => [...node.attributes].forEach(attr => {
    if (/^on/i.test(attr.name) || attr.name === "style") node.removeAttribute(attr.name);
  }));
  return { kind, main };
}
export function AppDocument({ kind }: { kind: AppDoc["kind"] }) {
  const load = useCallback(() => loadDoc(kind), [kind]);
  const { data, error, reason, run } = useLoad(load);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (data?.kind === "privacy" && body.current) body.current.replaceChildren(...[...data.main.childNodes].map(node => document.importNode(node, true)));
  }, [data]);
  return <AppFrame title={docTitle[kind]} back="/apps/settings" tab="settings">
    {!data ? error ? <LoadFailed title="문서를 불러오지 못했어요" detail={reason} retry={() => void run()} /> : <Loading />
      : data.kind === "notices" ? <div className="ax-doc"><pre className="ax-doc-pre">{data.text}</pre></div>
      : <div className="ax-doc" ref={body} />}
  </AppFrame>;
}

/* ---------- 앱 개요 ---------- */

export function AppOverview({ api }: { api: Gateway }) {
  const { id = "" } = useParams();
  const load = useCallback(() => api.monitor(id), [api, id]);
  const { data, error, reason, at, run } = useLoad(load);
  const { refresh: refreshBadge } = useContext(BadgeContext);
  // 당겨서 새로고침하면 이 앱 기록과 함께 알림 탭 배지(모든 앱 합계)도 새로 읽는다(T125).
  const refresh = useCallback(() => Promise.all([run(), refreshBadge()]), [run, refreshBadge]);
  const online = useOnline();
  const base = "/apps/" + encodeURIComponent(id);
  const open = data?.incidents.filter(i => i.status === "open") ?? [];
  const settings = <Link className="ax-iconbtn" to={base + "/settings"} aria-label="앱 설정"><Icon name="tune" size={24} /></Link>;
  let body: ReactNode;
  if (!data) body = error ? <LoadFailed title="기록을 불러오지 못했어요" detail={reason} retry={() => void run()} /> : <Loading />;
  else {
    const features = data.features.filter(f => !f.hidden);
    const last = data.versions.map(v => v.last_seen_at).sort().at(-1);
    const app: AppSummary = { id, name: data.name, created_at: "", first_record_at: last ?? null, issues: open.length, last: last ?? null };
    body = <>
      {!last && !data.stats.length ? <>
        <div className="ax-empty is-lead"><Sheep /><h2>첫 기록을 기다리고 있어요</h2>
          <p>연결을 마치고 앱을 한 번 써 보면 1분 안에 첫 기록이 와요.</p></div>
        <div className="ax-block"><Link className="ax-btn tonal" to={base + "/connect"}>연결 다시 보기</Link></div>
      </> : <>
        <div className="ax-sum">
          <p>{[last && "마지막 기록 " + relative(last), "기능 " + features.length + "개"].filter(Boolean).join(" · ")}</p>
          <strong className="is-small">{open.length ? <><em>문제 {open.length}개</em>가 열려 있어요</> : "열린 문제가 없어요"}</strong>
        </div>
        <Stale online={online} error={error} at={at} retry={() => void run()} />
        {open.length > 0 && <>
          <div className="ax-sec"><h2>열린 문제</h2></div>
          <ul className="ax-list" aria-label="열린 문제">
            {open.map(incident => <IssueRow key={incident.id} withApp={false} item={{ app, incident, feature: featureOf(data, incident) }} />)}
          </ul>
        </>}
      </>}
      <div className="ax-sec"><h2>이 앱 살펴보기</h2></div>
      <ul className="ax-list" aria-label="이 앱 살펴보기">
        <Row to={base + "/issues"} icon="alert" label="문제 기록" sub={"전체 " + data.incidents.length + "건 · 열림 " + open.length + "건"} trail={<Icon name="go" size={18} />} />
        <Row to={base + "/features"} icon="list" label="기능" sub={features.length + "개"} trail={<Icon name="go" size={18} />} />
        <Row to={base + "/server"} icon="server" label="서버 상태" sub="CPU · 메모리" trail={<Icon name="go" size={18} />} />
        <Row to={base + "/probes"} icon="globe" label="바깥에서 확인" sub="쉽앤핑이 앱 주소를 직접 불러 봐요" trail={<Icon name="go" size={18} />} />
        <Row to={base + "/notifications"} icon="bell" label="알림 설정" trail={<Icon name="go" size={18} />} />
      </ul>
    </>;
  }
  return <AppFrame title={data ? displayText(data.name) : "앱"} back="/apps" tab="apps"
    actions={settings} refresh={refresh}>{body}</AppFrame>;
}

/* ---------- 문제 상세: 근거·AI 원인 → 해결까지 5단계 → 아래 조치 막대 ---------- */

export const stepNames = ["찾음", "원인", "요청문", "배포", "확인"] as const;
/**
 * 지금 단계(0부터, 5면 모두 끝남). 찾음·원인은 문제가 열리면서 판정 근거와 함께 끝난다.
 * 요청문은 이 기기에서 복사했거나 이미 새 버전이 보이면 끝, 배포는 문제 뒤 새 버전이 보이면 끝, 확인은 해결 판정.
 * 잠잠해짐·닫음은 단계로 나타내지 않는다(null).
 */
export function resolveStage(state: Incident["status"], deployed: boolean, copied: boolean): number | null {
  if (state === "resolved") return 5;
  if (state !== "open") return null;
  if (deployed) return 4;
  return copied ? 3 : 2;
}
export function ResolveSteps({ stage }: { stage: number }) {
  return <ol className="ax-steps" aria-label="해결까지 5단계">
    {stepNames.map((name, n) => {
      const state = n < stage ? "done" : n === stage ? "now" : "todo";
      // B4 단계 표시(T172): 끝남 = 초록 채움 + 체크, 지금 = 강조색 고리, 남음 = 점선 고리. 모양이 달라 색만으로 나누지 않는다
      return <li key={name} className={state} aria-current={state === "now" ? "step" : undefined}>
        <span className="ax-mark" aria-hidden="true">{state === "done" && <Icon name="check" size={12} />}</span>{name}
        <span className="sp-vh">{state === "done" ? " 끝남" : state === "now" ? " 지금 단계" : " 남음"}</span>
      </li>;
    })}
  </ol>;
}
const copiedKey = "ship-ping-copied-issues";
function copiedIssues(): string[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(copiedKey) ?? "[]");
    return Array.isArray(list) ? list.filter((v): v is string => typeof v === "string") : [];
  } catch { return []; }
}
function rememberCopied(id: string) {
  try { localStorage.setItem(copiedKey, JSON.stringify([id, ...copiedIssues().filter(v => v !== id)].slice(0, 20))); }
  catch { /* 이 화면 상태로만 기억한다. */ }
}
function compare(i: Incident): [string, string, string, string] | null {
  const m = i.metric_worst ?? i.metric_at_open;
  if (!m) return null;
  if (i.kind === "slow" && m.slow_rule !== "saturation") {
    const usual = m.baseline_p50 ?? m.baseline;
    if (usual == null || m.p50 == null) return null;
    return ["평소", approximateDuration(usual), "최근 " + (m.window === 10 ? 10 : 30) + "분" + (m.total == null ? "" : " · " + count(m.total) + "건"),
      approximateDuration(m.p50)];
  }
  if (i.kind === "failure" && m.total != null && m.failures != null && !m.stall && !m.interruptions)
    return [failurePeriod(m) + " 사용", count(m.total) + "건", "실패", count(m.failures) + "건"];
  return null;
}
/** 살아 있음 신호 끊김(silent)의 '해결까지' 문장. 웹 문제 상세의 확인 문장과 같은 말을 쓴다. */
export function silentText(state: Incident["status"]) {
  if (state === "open") return "다음 살아 있음 신호를 기다리고 있어요. " + heartbeatResolution + "돼요.";
  if (state === "resolved") return "살아 있음 신호가 다시 도착했어요.";
  return statusName[state];
}
/**
 * 끝난 문제(해결·잠잠해짐)의 '해결까지' 문장. 끝난 시각을 앞에 붙이고, 회복 종류에 맞게 쓴다(T132). 바깥 확인·과부하·멈춤은
 * 자기 기준으로 풀렸다고 말한다. 같은 버전 회복·잠잠해짐은 배포가 없었으므로 5단계를 그리지 않는다(appStage).
 */
export function closedText(i: Incident, feature: string, ctx: Pick<ReturnType<typeof issueContext>, "input" | "proof">) {
  const at = closedAt(i);
  const timed = (text: string) => at ? at + ", " + text : text;
  if (i.status === "quiet" && ctx.proof?.volume_unverified) return timed(volumeUnverifiedMessage);
  if (i.status === "resolved" && ctx.input.externalIncident) return timed(externalRecoveryRule + "으로 해결을 확인했어요.");
  if (i.status === "resolved" && ctx.input.saturation) return timed("과부하가 풀린 것을 확인했어요.");
  if (i.status === "resolved" && ctx.input.stall) return timed("완료 흐름이 돌아와 해결됐어요.");
  return recoveryText(i, feature, true);
}
/** 앱 모드 5단계의 지금 단계. 배포 없이 끝난 문제(같은 버전 회복·잠잠해짐)와 기록 끊김은 단계를 그리지 않는다(null). */
export function appStage(i: Incident, deployed: boolean, copied: boolean) {
  if (i.kind === "silent" || recoveryKind(i) === "same_version") return null;
  return resolveStage(i.status, deployed, copied);
}
function nextText(stage: number,i: Incident, ctx: ReturnType<typeof issueContext>) {
  const { input, proof, streak, version } = ctx;
  if (input.externalIncident) return externalRecoveryRule + "인지 확인하고 있어요.";
  if (input.saturation) return saturationRecoveryRule;
  if (stage === 2) return "판을 닫고 요청문을 복사해 코딩 AI에 붙여 넣으세요.";
  if (stage === 3) return "고친 버전을 배포해 주세요. 배포하면 여기서 확인해 드려요.";
  if (proof?.latest_success == null) return versionWord(version ?? "") + " 배포를 봤어요. 업데이트 후 첫 사용을 기다리고 있어요.";
  if (!proof.latest_success) return "업데이트 후에도 최근 사용이 실패했어요. 요청문을 다시 보내 보세요.";
  return "업데이트 후 " + streak + "건 성공, " + (streak < 5 ? 5 - streak + "건 더 확인할게요." : "해결 판정을 기다리고 있어요.");
}

/* ---------- 원인 카드 하나(T127 H1 안 A, 웹 T120 H3과 같은 규칙) ---------- */

export { appVerdict };
type Verdict = ReturnType<typeof appVerdict>;
function VerdictHead({ verdict }: { verdict: Verdict }) {
  return <>
    <h3 id="ax-why"><Icon name="alert" size={18} />{verdict.title}</h3>
    <p className="ax-muted">{verdict.sure} · 근거 {verdict.reasons.length}개</p>
    <ul>{verdict.reasons.map(reason => <li key={reason}>{reason}</li>)}</ul>
  </>;
}
/** AI 보고서가 있으면 AI 원인이 제목이고 쉽앤핑 판정은 맨 아래 보조 줄. 없으면(조사 중·없음·실패) 판정이 제목이고 AI 조사 상태를 그 아래에. */
function AiCause({ api, app, incident, verdict, open, report: read }: { api: AiReportApi; app: string; incident: string; verdict: Verdict; open: boolean; report: AiRead }) {
  const { state, failed, finished } = read;
  // 요청문 복사 단추는 열린 문제의 아래 막대에만 있다. 끝난 문제는 요청문을 말하지 않는다(T132).
  if (!finished) return <section className="ax-card" aria-labelledby="ax-why">
    <VerdictHead verdict={verdict} />
    <div className="ax-ai-wait"><h4>AI 조사</h4>
      <AiPending api={api} incident={incident} state={state} failed={failed} app={app} prompt={open ? "button" : null} /></div>
  </section>;
  const { report } = finished;
  // 영역 이름은 짧게(웹과 같은 'AI가 찾은 원인'). 제목(h3)은 AI 요약이라 길 수 있어 영역 이름으로 쓰지 않는다.
  return <section className="ax-card ax-ai" aria-label="AI가 찾은 원인">
    <p className="ax-src">AI가 찾은 원인 · {aiConfidence(report)} · {aiCategory(report)}</p>
    <h3 id="ax-why">{stripBidi(report.summary) || "원인 요약 없음"}</h3>
    {looksLikeCommand(stripBidi(report.summary)) && <p className="ai-command"><small><span aria-hidden="true">⚠ </span>{aiCommandNotice}</small></p>}
    <AiReportDetails api={api} incident={incident} finished={finished} />
    <p className="ax-verdict">쉽앤핑 판정: {verdict.title} · {verdict.sure} · 근거 {verdict.reasons.length}개</p>
  </section>;
}
type AiRead = ReturnType<typeof useAiReport>;
function CauseCard({ ai, app, incident, verdict, report }: { ai?: AiReportApi; app: string; incident: Incident; verdict: Verdict; report: AiRead }) {
  // 앱 전체 기록 끊김(silent)은 코드 조사를 하지 않는다(ADR 2.3).
  if (ai && incident.kind !== "silent")
    return <AiCause api={ai} app={app} incident={incident.id} verdict={verdict} open={incident.status === "open"} report={report} />;
  return <section className="ax-card" aria-labelledby="ax-why"><VerdictHead verdict={verdict} /></section>;
}

/** 알림·깊은 링크로 상세를 바로 열면 부모(홈)를 먼저 깔아, 뒤로 가기가 앱을 닫지 않고 홈으로 가게 한다. */
function useParentUnder(parent: string) {
  const navigate = useNavigate();
  const location = useLocation();
  const done = useRef(false);
  useEffect(() => {
    if (done.current || location.key !== "default") return;
    done.current = true;
    navigate(parent, { replace: true });
    if (parent === "/apps") rememberHome();
    navigate(location.pathname + location.search + location.hash, { state: location.state });
  }, [navigate, location, parent]);
}

/* ---------- 문제 화면의 더 알아보기 판(V2-T16) ---------- */

type TrayView = "home" | "why" | "now" | "message" | "ask" | "close";
/**
 * 첫 화면에서 걷은 정보와 기능이 모두 여기 있다. 열면 기록을 한 칸 쌓으므로(AppIssue) 휴대폰 뒤로 가기는 화면을 떠나지 않고 판만 닫는다.
 * '문제 아님으로 닫기'는 바로 닫지 않고 한 번 더 묻는다. 취소가 앞에 있어 두 번 눌러도 닫히지 않는다.
 */
function IssueTray({ open, close, base, app, incident, feature, ctx, prompt, at, copied, api, report, verdict, onDismiss }: {
  open: boolean; close: () => void; base: string; app: string; incident: Incident; feature: Feature;
  ctx: ReturnType<typeof issueContext>; prompt: ReturnType<typeof buildIssuePrompt>; at: number; copied: boolean;
  api: Gateway; report: AiRead; verdict: Verdict; onDismiss: () => void;
}) {
  const [view, setView] = useState<TrayView>("home");
  const home = () => setView("home");
  // 그린 뒤에 바꾸면 지난번에 보던 칸의 높이로 올라오다 줄어든다. 열리는 그 그리기에서 바로 첫 칸으로 둔다
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) { setWasOpen(open); if (open) setView("home"); }
  const chat = useChatReady(api.chat, app, incident.id);
  const active = incident.status === "open";
  // 첫 칸의 줄도 해결되면 사라진다. 그 줄에 있던 초점은 판 밖 제목이 아니라 판의 첫 줄로 간다
  const first = useRef<HTMLButtonElement>(null);
  useKeepFocus(incident.status, first);
  // 보고 있는 동안 해결되면 열린 문제에만 있는 칸(닫기 확인, 요청문)을 남기지 않는다(V2-T18)
  if (!active && (view === "close" || view === "message")) setView("home");
  const ended = incident.status === "resolved" || incident.status === "quiet";
  // 살아 있음 신호 끊김은 요청문·배포로 고치는 문제가 아니라(웹은 '수집기 전송 재개'), 5단계 대신 기다리는 신호만 말한다(T126).
  const stage = appStage(incident, ctx.version != null, copied);
  const cmp = compare(incident);
  const tone = active ? "" : incident.status === "resolved" ? " ok" : " wait";
  const lines = prompt.text.split("\n").length;
  const evidence = report.finished ? report.finished.report.evidence.length || verdict.reasons.length : verdict.reasons.length;
  return <SceneTray open={open} view={view} alert={view === "close"} onClose={close}
    label={view === "close" ? dismissAsk : "더 알아보기"}>
    {view === "home" && <>
      <TrayRow ref={first} label="왜 이렇게 봤나요?" note={"근거 " + evidence + "개"} onClick={() => setView("why")} />
      <TrayRow label="지금 상태" note={active ? elapsed(incident.opened_at) + "째" : undefined} onClick={() => setView("now")} />
      {active && <TrayRow label="보낼 요청문" note={lines + "줄"} onClick={() => setView("message")} />}
      {chat && <TrayRow label="AI에게 물어보기" onClick={() => setView("ask")} />}
      {/* 판의 기록 자리를 앱 개요로 바꿔 끼운다: 앱 개요에서 뒤로 가면 판이 다시 열리지 않고 문제 화면으로 간다. */}
      <Link className="ax-trow" to={base} replace><span>앱 개요 보기</span><small><Icon name="go" size={18} /></small></Link>
      {active && <TrayRow label="문제 아님으로 닫기" onClick={() => setView("close")} />}
    </>}
    {view === "why" && <TrayPane title="왜 이렇게 봤나요?" back={home}>
      <CauseCard ai={api.aiReport} app={app} incident={incident} verdict={verdict} report={report} />
    </TrayPane>}
    {view === "now" && <TrayPane title="지금 상태" back={home}>
      <div className="ax-meta">
        <span className={"ax-live" + tone}><Icon name={active ? "alert" : incident.status === "resolved" ? "ok" : "minus"} size={16} />{statusName[incident.status]}</span>
        <span className="ax-num">{active ? elapsed(incident.opened_at) + "째 · " : ""}{clock(incident.opened_at)}부터</span>
      </div>
      <p className="ax-was">{incident.kind === "silent" ? silentTitle : title(feature, incident)}</p>
      {cmp ? <dl className="ax-cmp"><div><dt>{cmp[0]}</dt><dd>{cmp[1]}</dd></div><div><dt>{cmp[2]}</dt><dd className="now">{cmp[3]}</dd></div></dl>
        : <p>{appDetails(details(incident, incident.metric_worst ?? incident.metric_at_open, feature))}</p>}
      <section className="ax-card" aria-labelledby="ax-steps-title">
        <h3 id="ax-steps-title">해결까지</h3>
        {stage == null ? <p className="ax-next">{incident.kind === "silent" ? silentText(incident.status)
          : ended ? closedText(incident, feature.name, ctx) : statusName[incident.status]}</p> : <>
          <ResolveSteps stage={stage} />
          <p className="ax-next">{ended ? closedText(incident, feature.name, ctx) : nextText(stage, incident, ctx)}</p>
        </>}
        {active && <p className="ax-checked"><Icon name="refresh" size={16} />
          <span><span className="ax-num">{clock(new Date(at).toISOString())}</span>에 확인했어요 · 판을 닫고 화면을 아래로 당기면 다시 확인해요</span></p>}
      </section>
    </TrayPane>}
    {view === "message" && <TrayPane title="보낼 요청문" back={home}>
      <p className="ax-safe"><Icon name="lock" size={16} />비밀 키는 빠지고, 이메일·전화번호는 가린 뒤 복사돼요.</p>
      <pre tabIndex={0} aria-label={"요청문 " + lines + "줄"}>{prompt.text}</pre>
    </TrayPane>}
    {view === "ask" && api.chat && <TrayPane title="AI에게 물어보기" back={home}>
      <Chat api={api.chat} app={app} incident={incident.id} face={mascotFace({ incident: incident.status })} issuePrompt={prompt.text}
        fallback={<p>지금은 물어볼 수 없어요. 잠시 뒤 다시 열어 주세요.</p>} />
    </TrayPane>}
    {view === "close" && <>
      <h2>{dismissAsk}</h2>
      <p>{dismissWarn(incident.kind)}</p>
      <button type="button" className="ax-trow" onClick={close}><span>취소</span></button>
      <button type="button" className="ax-trow" onClick={() => { close(); onDismiss(); }}><span>문제 아님으로 닫기</span></button>
    </>}
  </SceneTray>;
}

/* ---------- 문제 화면: 양, 제목 한 문장, 원인 한 문장, 막대, 요청문 복사하기, 더 알아보기(V2-T16) ---------- */

/** 대화 답의 근거 링크로 다른 문제로 바로 옮겨 갈 수 있다. 문제마다 새로 그려 복사함 같은 앞 문제의 상태가 남지 않게 한다. */
export function AppIssue({ api }: { api: Gateway }) {
  const { id = "", issue = "" } = useParams();
  return <IssuePage key={id + "/" + issue} api={api} id={id} issue={issue} />;
}
function IssuePage({ api, id, issue }: { api: Gateway; id: string; issue: string }) {
  useParentUnder("/apps");
  const load = useCallback(() => api.monitor(id, undefined, issue), [api, id, issue]);
  const { data, error, reason, missing, at, run } = useLoad(load);
  const { refresh: refreshBadge } = useContext(BadgeContext);
  // 해결 확인(T127 H4 안 A): 당겨서 새로고침하거나 다른 앱(코딩 AI)에서 돌아오면 이 문제와 홈 탭 배지를 다시 읽는다.
  // 알림을 눌러 이미 열린 창이 앞으로 올 때도 화면이 다시 보이므로(visibilitychange) 같은 길로 새로 읽힌다.
  const refresh = useCallback(() => Promise.all([run(), refreshBadge()]), [run, refreshBadge]);
  useEffect(() => {
    const back = () => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, [refresh]);
  const online = useOnline();
  const [copied, setCopied] = useState(() => copiedIssues().includes(issue));
  const [failure, setFailure] = useState("");
  // 막대를 읽는 동안의 눈: 나쁜 칸이면 놀란 눈, 아니면 보통 눈. 놓으면 상태 표정으로 돌아온다.
  const [reading, setReading] = useState<boolean | null>(null);
  // 요청문을 복사하면 단추가 돌아올 때까지 눈만 웃고 한 번 뛴다. 상태가 바뀐 것이 아니라 표정 이름, 하늘, 제목은 그대로다.
  const [smiling, setSmiling] = useState(false);
  const [hops, setHops] = useState(0);
  const moreButton = useRef<HTMLButtonElement>(null);
  // 더 알아보기 판은 기록 한 칸(같은 주소 + state.sheet)으로 연다. 뒤로 가기(휴대폰 단추 포함)는 그 칸을 빼며 판만 닫는다(T126).
  const navigate = useNavigate();
  const goBack = useBack("/apps");
  const location = useLocation();
  const sheetState = location.state as { sheet?: string; stacked?: boolean } | null;
  const more = sheetState?.sheet === "more";
  const here = location.pathname + location.search + location.hash;
  // 이 화면에서 연 판은 기록에 stacked를 함께 남긴다: 바로 앞 기록이 판 없는 이 화면이라 닫기는 뒤로 한 칸이다.
  // 기록(state)에 남기므로 새로고침한 뒤에도 그대로다(T127: 화면 안 기억만 쓰면 새로고침 뒤 닫을 때 같은 화면이 두 칸 쌓였다).
  // stacked가 없으면(판이 열린 채 처음 들어옴) 앞 기록을 모르니 판 없는 칸으로 바꿔 끼운다.
  const openMore = () => navigate(here, { state: { ...sheetState, sheet: "more", stacked: true } });
  // 뒤로 가기는 늦게 끝난다. 그 사이 한 번 더 닫으면 화면까지 떠나므로 한 번만 보낸다.
  const closing = useRef(false);
  useEffect(() => { closing.current = false; }, [more]);
  const closeMore = useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    if (sheetState?.stacked) navigate(-1);
    else navigate(here, { replace: true, state: { ...sheetState, sheet: undefined, stacked: undefined } });
  }, [navigate, here, sheetState]);
  const wasOpen = useRef(more);
  useEffect(() => {
    if (wasOpen.current && !more) moreButton.current?.focus({ preventScroll: true });
    wasOpen.current = more;
  }, [more]);
  const base = "/apps/" + encodeURIComponent(id);
  const incident = data?.incidents.find(i => i.id === issue);
  const feature = data && incident ? featureOf(data, incident) : undefined;
  const ctx = useMemo(() => data && incident && feature ? issueContext(data, feature, incident) : undefined, [data, incident, feature]);
  const prompt = useMemo(() => ctx ? buildIssuePrompt(ctx.input) : undefined, [ctx]);
  const chart = useMemo(() => data && incident && feature ? issueBars(data, feature, incident) : null, [data, incident, feature]);
  // 첫 화면의 원인 문장, 판의 원인 카드, 양 표정이 같은 AI 조사 상태를 쓴다. 신호 끊김(silent)은 조사하지 않는다(ADR 2.3).
  const aiRead = useAiReport(incident && incident.kind !== "silent" ? api.aiReport : undefined, issue);
  const status = incident?.status;
  useEffect(() => { if (status !== "open") setSmiling(false); }, [status]);
  // 보고 있는 동안 지워지면 지난 기록 대신 찾지 못했다고 말한다. 다시 불러와도 나오지 않는다(V2-T18)
  const gone = error && missing;
  // 제목 아래의 닫기 실패 안내가 화면 밖이면 보이는 곳으로 데려온다
  const failed = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const at = failure ? failed.current?.getBoundingClientRect() : undefined;
    if (!at) return;
    // 위의 제목 줄과 아래에 붙는 단추에 가린 것도 안 보이는 것이다. 이미 보이면 움직이지 않는다
    const top = document.querySelector(".ax-top")?.getBoundingClientRect().bottom ?? 0;
    const bottom = document.querySelector(".ax-cta")?.getBoundingClientRect().top ?? window.innerHeight;
    if (at.top < top || at.bottom > bottom) failed.current?.scrollIntoView?.({ block: "center" });
  }, [failure]);
  const heading = useRef<HTMLHeadingElement>(null);
  // 안내 띠의 다시 불러오기도 성공하면 띠와 함께 사라진다
  useKeepFocus(gone ? "gone" : [status, error, online].join(), heading);
  // 판을 연 채 지워지면 판이 쌓은 기록 한 칸도 거둔다. 남기면 뒤로 가기가 한 번 헛돈다
  useEffect(() => { if (gone && more) closeMore(); }, [gone, more, closeMore]);
  async function dismiss() {
    if (!incident) return;
    setFailure("");
    try {
      await api.dismiss(incident.id);
      // 상세와 함께 알림 탭 배지(모든 앱의 열린 문제 합계)도 바로 줄인다(T125).
      await Promise.all([run(), refreshBadge()]);
    } catch (cause) {
      // 이미 지워진 문제면 다시 눌러도 같다. 새로 읽어 찾지 못했다고 말하게 한다
      if (failureKind(cause) === "missing") await refresh();
      setFailure("닫지 못했어요. 다시 시도해 주세요.");
    }
  }
  let body: ReactNode, bottom: ReactNode, sky: SceneSky | "none" = "none", covered = false;
  if (!data && !gone) body = error ? <LoadFailed title="기록을 불러오지 못했어요" detail={reason} retry={() => void run()} /> : <Loading />;
  else if (gone || !data || !incident || !feature || !ctx || !prompt) {
    body = <>
      {data && !gone && <Stale online={online} error={error} at={at} retry={() => void run()} />}
      <section className="ax-hero" aria-labelledby="ax-issue-title">
        <span className="ax-hero-sheep" style={sheepVars(sheepSize.issueScene, sheepSize.issueScene)}><Sheep fill /></span>
        <h2 id="ax-issue-title" ref={heading} tabIndex={-1}><span>문제 기록을</span> <span>찾지 못했어요</span></h2>
        <p className="ax-why">이미 정리된 문제일 수 있어요.</p>
      </section>
    </>;
    bottom = <div className="ax-act"><div className="ax-cta"><Link className="ax-btn" to={base}>앱 개요 보기</Link></div></div>;
  } else {
    const open = incident.status === "open";
    const otherOpen = hasOtherOpen(incident, data.incidents);
    const solved = incident.status === "resolved" && !otherOpen;
    sky = solved ? "clear" : "dusk";
    covered = more;
    const verdict = appVerdict(prompt.diagnosis);
    const head = headline(incident, feature, otherOpen);
    const cause = causeLine({ incident, ctx, verdict: verdict.title, known: prompt.diagnosis.type !== "unknown",
      low: prompt.diagnosis.confidence === "낮음", ai: api.aiReport && incident.kind !== "silent" ? aiRead : undefined, otherOpen });
    const face = solved || open ? mascotFace({ incident: incident.status, ai: aiRead.state?.status }) : "normal";
    body = <>
      <Stale online={online} error={error} at={at} retry={() => void run()} />
      <section className={"ax-hero" + (solved ? " is-ok" : open ? " is-bad" : "")} aria-labelledby="ax-issue-title">
        {/* 표정이 '조사 중'처럼 글에 없는 사실도 전하므로 장식이 아니라 대체 문구를 단다(T163) */}
        <SceneSheep face={face} eyes={reading != null ? reading ? "alert" : "normal" : open && smiling ? "happy" : face}
          label={open ? faceLabel[face] : statusName[incident.status]} hops={hops} reading={reading != null} />
        <h2 id="ax-issue-title" ref={heading} tabIndex={-1}><span>{head.lead}</span> <span><b>{head.strong}</b>{head.tail}</span></h2>
        <p className="ax-why">{cause.text}{cause.unsure && <>{cause.text && " "}<strong>{cause.unsure}</strong></>}</p>
        {/* 접으면 안 되는 경고: 지시처럼 보이는 문장 */}
        {open && prompt.strongCount > 0 && <p className="ax-warn" role="alert"><Icon name="alert" size={18} />
          <span>오류 기록에 지시처럼 보이는 문장이 {prompt.strongCount}줄 있어요. 그 줄은 빼고 복사해요.</span></p>}
        {open && aiRead.finished?.injection_suspected && <p className="ax-warn" role="alert"><Icon name="alert" size={18} /><span>{aiInjectionWarning}</span></p>}
        {open && failure && <p ref={failed} className="ax-warn" role="alert"><Icon name="alert" size={18} /><span>{failure}</span></p>}
        {chart && <SceneBars data={chart} onRead={setReading} />}
      </section>
      {/* 보고 있는 동안 상태가 바뀌면 화면 낭독기에도 알린다 */}
      <p role="status" className="sp-vh">{open ? "" : statusName[incident.status]}</p>
    </>;
    bottom = <>
      <div className="ax-act" inert={more}>
        {/* 살아 있음 신호 끊김은 코드 요청문으로 고치는 문제가 아니라 단추를 두지 않는다 */}
        {open ? incident.kind !== "silent" && <div className="ax-cta"><Copy compact look text={prompt.text} title="요청문 복사하기" swap="코딩 AI에 붙여 넣으세요" onCopy={byHand => {
          copyFeedback();
          rememberCopied(incident.id);
          setCopied(true);
          if (byHand) return;
          setSmiling(true);
          setHops(n => n + 1);
        }} onReset={() => setSmiling(false)} onFail={() => setSmiling(false)} /></div> : <div className="ax-cta"><button type="button" className="ax-btn" onClick={goBack}>확인했어요</button></div>}
        <button ref={moreButton} type="button" className="ax-more" aria-haspopup="dialog" aria-expanded={more}
          onClick={() => { if (!more) openMore(); }}>더 알아보기</button>
      </div>
      <IssueTray open={more} close={closeMore} base={base} app={id} incident={incident} feature={feature} ctx={ctx} prompt={prompt}
        at={at} copied={copied} api={api} report={aiRead} verdict={verdict} onDismiss={() => void dismiss()} />
    </>;
  }
  return <AppFrame title={data ? displayText(data.name) : "문제 상세"} back="/apps" bottom={bottom} refresh={refresh} sky={sky} covered={covered}>{body}</AppFrame>;
}

/* ---------- 앱 틀 안의 웹 페이지 ---------- */

const pageLabels: Record<string, string> = {
  "/issues": "문제", "/features": "기능", "/server": "서버 상태", "/probes": "외부 확인", "/notifications": "알림 설정",
  "/settings": "앱 설정", "/connect": "연결", "/ai-activity": "AI 활동", "/more": "더보기",
};
/** 제목 줄 이름과 뒤로 갈 곳. 앱 안 페이지는 앱 개요로, 기능 상세는 기능 목록으로. */
export function pageInfo(pathname: string, appName?: string): { title: string; parent: string; tab: Tab } {
  if (pathname === "/account") return { title: "내 계정", parent: "/apps/settings", tab: "settings" };
  if (pathname === "/apps/notifications") return { title: "알림 설정", parent: "/apps/settings", tab: "settings" };
  if (pathname === "/apps/new") return { title: "앱 등록", parent: "/apps/mine", tab: "apps" };
  if (pathname.startsWith("/github")) return { title: "GitHub 연결", parent: "/apps/settings", tab: "settings" };
  const match = pathname.match(/^\/apps\/([^/]+)(\/[^/]+)?(\/.+)?$/);
  if (!match) return { title: "쉽앤핑", parent: "/apps", tab: "apps" };
  const base = "/apps/" + match[1];
  const section = match[2] ?? "";
  const name = appName ? displayText(appName) : pageLabels[section] ?? "앱";
  return { title: name, parent: match[3] ? base + section : base, tab: "apps" };
}
export function AppPage({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const [heading, setHeading] = useState<{ id: string; name: string }>();
  const report = useCallback((next: { id: string; name: string }) =>
    setHeading(previous => previous?.id === next.id && previous.name === next.name ? previous : { id: next.id, name: next.name }), []);
  const appId = pathname.match(/^\/apps\/([^/]+)/)?.[1];
  const known = heading && heading.id === appId ? heading : undefined;
  const info = pageInfo(pathname, known?.name);
  const shellApp = useMemo(() => known ? { id: known.id, name: known.name } : undefined, [known]);
  // 웹 페이지 제목(h1)이 제목 줄과 같은 글자면(알림 설정·앱 등록·내 계정 등) 화면에서만 숨긴다. 제목 줄은 h1이 아니라
  // 이 h1이 화면의 제목이므로 접근성 트리에는 남긴다. 제목은 불러온 뒤 바뀔 수 있어 내용이 바뀔 때마다 다시 본다(T126).
  const web = useRef<HTMLDivElement>(null);
  const [sameTitle, setSameTitle] = useState(false);
  useEffect(() => {
    const box = web.current;
    if (!box) return;
    const check = () => setSameTitle(box.querySelector("h1")?.textContent?.trim() === info.title);
    check();
    const watch = new MutationObserver(check);
    watch.observe(box, { childList: true, subtree: true, characterData: true });
    return () => watch.disconnect();
  }, [info.title]);
  // sp-shell: 웹 부품의 휴대폰 규칙(ui.css의 .sp-shell 범위 규칙: 표 → 줄 목록, 제목 줄바꿈, 누름 지연 방지 등)이 앱 틀 안에서도 걸리게(T127 H3).
  return <AppFrame key={pathname} title={info.title} back={info.parent} asHeading={false} tab={info.tab}>
    <div ref={web} className={"ax-web sp-shell" + (sameTitle ? " same-title" : "")}>
      <InAppFrame.Provider value={true}>
        <ShellApp.Provider value={shellApp}>
          <CurrentAppName.Provider value={report}>{children}</CurrentAppName.Provider>
        </ShellApp.Provider>
      </InAppFrame.Provider>
    </div>
  </AppFrame>;
}
