import {
  createContext,
  useCallback,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { Link, useLocation, useMatch } from "react-router-dom";
import { Sheep, type MascotFace } from "./Sheep";
import { sheepVars } from "./sheep-size";
import { LogoutButton } from "./LogoutButton";
export { Landing } from "./Landing";
import { displayText } from "./normalize";
import { Icon, ShellApp, type IconName } from "./ui";
import mark from "./assets/mark.svg";
import "./styles/layout.css";

type AppHeading = { id: string; name: string; issues?: number };
export const CurrentAppName = createContext<(heading: AppHeading) => void>(
  () => {},
);
/**
 * 본문 판 밖의 고정 요소 자리(T172). 본문 판은 흐림(backdrop-filter)을 써서 그 안의 position: fixed가 화면이 아니라
 * 판 기준으로 붙는다(디자인 시스템 0.5.4). 문제 상세의 아래 복사 판처럼 화면에 고정할 것은 이 자리로 옮겨 그린다.
 */
export const DockSlot = createContext<HTMLElement | null>(null);

export function LoadingRows({ children }: { children: ReactNode }) {
  return <section className="sp-loading monitor-loading" role="status" aria-busy="true">
    {children}
    <div aria-hidden="true" /><div aria-hidden="true" />
  </section>;
}

type HeroMood = "neutral" | "waiting" | "worried" | "relieved" | "investigating";
/** 카드 기분 → 캐릭터 눈. 기다림(첫 기록 전)은 문제가 아니라 평소 눈이다. */
const moodFace: Record<HeroMood, MascotFace> = { neutral: "normal", waiting: "normal", worried: "alert", investigating: "look", relieved: "happy" };

export function Hero({
  title,
  detail,
  arrived = false,
  showSheep = true,
  badge,
  mood = "neutral",
  sheep,
}: {
  title: string;
  detail: string;
  arrived?: boolean;
  showSheep?: boolean;
  badge?: ReactNode;
  mood?: HeroMood;
  /** 양 크기 [PC, 휴대폰](sheep-size.ts). 주면 카드 대신 상자 없는 한 줄(왼쪽 양 + 오른쪽 글 두 줄, B4 wait-line)로 그린다(T173). */
  sheep?: readonly [pc: number, phone: number];
}) {
  const [transition, setTransition] = useState({ arrived, animate: false });
  if (transition.arrived !== arrived) {
    setTransition({ arrived, animate: arrived });
  }
  if (sheep)
    return (
      <section className={"hero-card is-line" + (transition.animate ? " arrived" : "")} data-mood={mood} style={sheepVars(sheep[0], sheep[1])}>
        <Sheep face={moodFace[mood]} fill />
        <div>
          {badge}
          <h2>{title}</h2>
          <p role="status">{detail}</p>
        </div>
      </section>
    );
  return (
    <section className={"hero-card" + (transition.animate ? " arrived" : "")} data-mood={mood}>
      {showSheep && <Sheep face={moodFace[mood]} />}
      {badge}
      <h2>{title}</h2>
      <p role="status">{detail}</p>
    </section>
  );
}
/**
 * 상표: 양 얼굴 앱 아이콘 + "쉽앤핑"(B4 brand, T174). 크기는 B4대로 옆 메뉴·휴대폰 머리 28, 로그인 전 머리 줄 32.
 * 그림(assets/mark.svg)은 docs/design/mascot-2026-12/m3b-clay-icon.svg와 같다(파비콘 favicon-m3b-*, apple-touch-icon-v3.png의 원본).
 * 작은 SVG라 Vite가 data URI로 넣는다. 글자는 본문색(유리 위 13.3:1), 그림의 눈은 타일 바탕과 약 12:1.
 */
export function Brand({ size = 28, className = "brand" }: { size?: number; className?: string }) {
  return (
    <Link className={className} to="/">
      <img src={mark} alt="" width={size} height={size} />
      쉽앤핑
    </Link>
  );
}
/** 로그인 전 화면(로그인·회원 가입·승인)의 머리 줄. 소개와 같은 뜨는 유리 줄(B4 lp-nav). */
export function PublicBar({ showMenu = true }: { showMenu?: boolean } = {}) {
  const login = useMatch("/login");
  return (
    <header className="pub-nav">
      <Brand size={32} />
      {showMenu && <nav aria-label="시작 메뉴">
        {login
          ? <Link to="/signup">회원 가입</Link>
          : <Link to="/login">로그인</Link>}
      </nav>}
    </header>
  );
}

/** 앱 안의 페이지. 왼쪽 메뉴(PC)와 아래 탭·더보기(휴대폰)가 같은 목록을 쓴다. */
export const appPages: readonly (readonly [label: string, suffix: string, icon: IconName])[] = [
  ["개요", "", "home"],
  ["문제", "/issues", "alert"],
  ["기능", "/features", "list"],
  ["서버 상태", "/server", "server"],
  ["외부 확인", "/probes", "globe"],
  ["알림 설정", "/notifications", "bell"],
  // T148: 앱 모드의 앱 설정 단추와 같은 조절 막대(tune). gear는 해로 읽힌다(T127 M6).
  ["앱 설정", "/settings", "tune"],
];
const outside = ["new", "phone", "notifications"];

export function Shell({
  children,
  onLogout,
}: {
  children: ReactNode;
  onLogout: (deviceOnly?: boolean) => Promise<void>;
}) {
  const { pathname } = useLocation();
  const [heading, setHeading] = useState<AppHeading>();
  const [dock, setDock] = useState<HTMLDivElement | null>(null);
  // 설정처럼 문제 수를 모르는 페이지가 이름만 알려 와도 메뉴의 문제 수 배지는 유지한다.
  const report = useCallback((next: AppHeading) => setHeading(previous =>
    next.issues == null && previous?.id === next.id ? { ...next, issues: previous.issues } : next), []);
  const segment = pathname.match(/^\/apps\/([^/]+)/)?.[1];
  const inUrl = segment && !outside.includes(segment) ? segment : undefined;
  // 내 계정에서는 방금 보던 앱의 메뉴를 그대로 둔다. 앱을 고르는 내 앱 화면에서는 앱 메뉴를 보이지 않는다.
  const appId = inUrl ?? (pathname === "/account" ? heading?.id : undefined);
  const known = heading && heading.id === appId ? heading : undefined;
  const name = known ? displayText(known.name) : "";
  const issues = known?.issues;
  const base = appId ? "/apps/" + appId : "";
  const rest = inUrl ? pathname.slice(base.length).replace(/\/$/, "") : pathname === "/account" ? "/account" : "";
  const current = (suffix: string) =>
    !inUrl ? false : suffix ? rest === suffix || rest.startsWith(suffix + "/") : rest === "";
  const detail = inUrl && rest.match(/^\/(issues|features)\/.+/)?.[1];
  const shellApp = useMemo(() => known ? { id: known.id, name: known.name } : undefined, [known]);

  function item([label, suffix, icon]: (typeof appPages)[number], withCount = true) {
    const count = suffix === "/issues" && withCount && issues ? issues : 0;
    return <Link key={label} to={base + suffix} aria-current={current(suffix) ? "page" : undefined}>
      <Icon name={icon} />{label}
      {count > 0 && <span className="sp-count">{count}<span className="sp-vh">건 열림</span></span>}
    </Link>;
  }
  const more = rest === "/more" || rest === "/account" ||
    appPages.slice(3).some(([, suffix]) => current(suffix)) || rest === "/connect";
  return (
    <div className={"shell sp-shell" + (appId ? " has-tabs" : "")}>
      <a className="skip" href="#main">
        본문으로 가기
      </a>
      <header className="sp-phead">
        {detail ? <>
          <Link className="sp-iconbtn" to={base + "/" + detail}
            aria-label={(detail === "issues" ? "문제" : "기능") + " 목록으로 돌아가기"}><Icon name="back" size={22} /></Link>
          <span className="sp-phead-title">{detail === "issues" ? "문제 상세" : "기능 상세"}</span>
        </> : appId ? <Link className="sp-phead-app" to="/apps" title={name || undefined} aria-label={"앱 바꾸기, 지금 " + (name || "앱")}>
          <img src={mark} alt="" width="28" height="28" /><span>{name || "앱"}</span><Icon name="updown" size={18} />
        </Link> : <Brand />}
        {!appId && <Link className="sp-iconbtn sp-phead-bell" to="/apps/notifications" aria-label="전체 알림 설정"
          aria-current={pathname === "/apps/notifications" ? "page" : undefined}><Icon name="bell" size={22} /></Link>}
        <Link className="sp-iconbtn" to="/account" aria-label="내 계정"><Icon name="user" size={22} /></Link>
      </header>
      <aside id="member-menu" className="sp-side">
        <Brand />
        {appId && <Link className="sp-switch" to="/apps" title={name || undefined} aria-label={"앱 바꾸기, 지금 " + (name || "앱")}>
          <span className={"sp-dot" + (issues ? " is-bad" : "")} aria-hidden="true" />
          <span className="sp-switch-text"><strong>{name || "앱"}</strong>
            {issues != null && <small className={issues ? "is-bad" : "is-ok"}>{issues ? "문제 " + issues + "건 열림" : "열린 문제 없음"}</small>}</span>
          <Icon name="updown" size={16} />
        </Link>}
        {appId ? <nav className="sp-nav" aria-label={(name || "앱") + " 메뉴"}>
          {appPages.slice(0, 5).map(page => item(page))}
          <p className="sp-nav-title">설정</p>
          {appPages.slice(5).map(page => item(page))}
        </nav> : <nav className="sp-nav" aria-label="회원 메뉴">
          <Link to="/apps" aria-current={pathname === "/apps" ? "page" : undefined}><Icon name="apps" />내 앱</Link>
          <Link to="/apps/notifications" aria-current={pathname === "/apps/notifications" ? "page" : undefined}><Icon name="bell" />알림 설정</Link>
        </nav>}
        <nav className="sp-nav sp-nav-foot" aria-label="계정">
          <Link to="/account" aria-current={pathname === "/account" ? "page" : undefined}><Icon name="user" />내 계정</Link>
          <LogoutButton logout={onLogout} />
        </nav>
      </aside>
      <main id="main" className="workspace sp-main">
        <ShellApp.Provider value={shellApp}>
          <CurrentAppName.Provider value={report}>
            <DockSlot.Provider value={dock}>{children}</DockSlot.Provider>
          </CurrentAppName.Provider>
        </ShellApp.Provider>
      </main>
      <div ref={setDock} className="sp-dock-slot" />
      {appId && <nav className="sp-tabbar" aria-label="아래 메뉴">
        {appPages.slice(0, 3).map(page => item(page))}
        <Link to={base + "/more"} aria-current={more ? "page" : undefined}><Icon name="more" />더보기</Link>
      </nav>}
    </div>
  );
}

/** 휴대폰 아래 탭의 '더보기': 탭에 없는 페이지와 계정. */
export function MoreMenu({ id, onLogout }: { id: string; onLogout: (deviceOnly?: boolean) => Promise<void> }) {
  const base = "/apps/" + encodeURIComponent(id);
  return <nav className="sp-more" aria-label="더보기 메뉴">
    {appPages.slice(3).map(([label, suffix, icon]) =>
      <Link key={label} to={base + suffix}><Icon name={icon} />{label}<Icon name="go" size={18} /></Link>)}
    <Link to="/account"><Icon name="user" />내 계정<Icon name="go" size={18} /></Link>
    <LogoutButton logout={onLogout} />
  </nav>;
}
