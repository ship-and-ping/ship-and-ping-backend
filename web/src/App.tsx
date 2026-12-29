import { useCallback, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  Link,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
} from "react-router-dom";
import type { AppSummary, Gateway } from "./data";
import { appAddressHelp, appAddressLabel, validateApp } from "./domain";
import { displayText } from "./normalize";
import { failureText } from "./net";
import { CurrentAppName, Landing, LoadingRows, MoreMenu, PublicBar, Shell } from "./Layout";
import { EmptyState, ErrorState, Icon, PageHead, Relogin, TextField } from "./ui";
import { Sheep, SheepImage } from "./Sheep";
import { createFailure, firstAppName, makeFirstApp } from "./first-app";
import { sheepSize, sheepVars } from "./sheep-size";
import { ExternalChecks } from "./ExternalChecks";
import { AuthPage } from "./AuthPage";
import { ApprovalComplete, LoginApproval } from "./LoginApproval";
import { notificationIssuePath, returnPath } from "./login-requests";
import { MonitorRoute } from "./Monitor";
import { DeepPage } from "./DeepPage";
import { Notifications } from "./Notifications";
import { Connect } from "./Connect";
import { Account } from "./Account";
import { AppSettings } from "./AppSettings";
import { GithubSetup, GithubSetupLogin } from "./GithubSetup";
import { clearGithubSession, githubCallbackPath } from "./github-api";
import { AiActivityRoute } from "./AiActivity";
import { ChatPage } from "./Chat";
import { InstallEntry, InstallGuide, PhoneHandoff } from "./InstallGuide";
import { finishedSetup, PushSetup } from "./PushSetup";
import { standalone } from "./push";
import { ToastProvider, useToast } from "./Toast";
import { appMode as detectedAppMode } from "./app-mode";
import { useLaunchHold } from "./launch";
import { AppBadgeProvider, AppDocument, AppHome, AppIssue, AppMine, AppOverview, AppPage, AppSettingsTab } from "./AppMode";

const loginIssueKey = "ship-ping-login-issue";
function readLoginIssue() {
  try {
    return notificationIssuePath(sessionStorage.getItem(loginIssueKey));
  } catch { return null; }
}
// 로그인 만료 안내의 '다시 로그인'을 누른 화면. 구글 로그인처럼 페이지를 떠났다 와도 남도록 세션 저장소에 둔다.
const loginReturnKey = "ship-ping-login-return";
function readLoginReturn() {
  try {
    return returnPath(sessionStorage.getItem(loginReturnKey));
  } catch { return null; }
}

function useApps(api: Gateway) {
  const [apps, setApps] = useState<AppSummary[]>();
  // 실패 이유 한 문장(빈 글이면 실패 없음). 세션 만료·서버 오류마다 할 일이 달라 함께 보인다(T149).
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setError("");
    api
      .apps()
      .then((rows) => {
        if (active) setApps(rows);
      })
      .catch((cause) => {
        if (active) setError(failureText(cause, undefined, "apps.list"));
      });
    return () => {
      active = false;
    };
  }, [api, attempt]);
  return { apps, error, retry: () => setAttempt((n) => n + 1) };
}

// 앱 목록 불러오기 실패. 다른 화면과 같은 공통 오류 부품이라 로그인 만료면 '다시 로그인'도 함께 나온다.
function LoadError({ retry, detail, level = "h2" }: { retry: () => void; detail?: string; level?: "h1" | "h2" }) {
  return <ErrorState level={level} title="앱 목록을 불러오지 못했어요" detail={detail} retry={retry} />;
}
// 처음 로그인했고 앱이 0개면 앱 등록 화면 대신 '내 첫 앱'을 만들어 바로 연결하기로 보낸다(T189, 시안 B 1단계).
// 실패하면 앱 등록 화면으로 가서 그 화면의 기존 오류 안내를 보인다. firstVisit은 한 번만 참이라 새로고침해도 다시 만들지 않는다.
function AfterLogin({ api, enter }: { api: Gateway; enter: (id: string, key?: string) => void }) {
  const [target, setTarget] = useState<{ to: string; state?: { firstAppError: string } }>();
  const [making, setMaking] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  // enter는 그릴 때마다 새로 만들어진다. 효과를 다시 돌리지 않도록 가장 최근 것을 ref로 읽는다.
  const enterRef = useRef(enter);
  useEffect(() => {
    enterRef.current = enter;
  });
  useEffect(() => {
    let active = true;
    async function resolve() {
      // 목록 읽기·첫 방문 표시·만들기를 다른 탭과 차례로 한다(first-app.ts). 첫 방문 표시를 쓴 뒤에는
      // 이 화면이 사라져도 만들기는 끝까지 하고, 화면이 남아 있을 때만 옮겨 간다.
      const made = await makeFirstApp(api, () => {
        if (active) setMaking(true);
      });
      if (!active) return;
      if (made.kind === "made") enterRef.current(made.id, made.key);
      else if (made.kind === "found") setTarget({ to: "/apps/" + made.id + (made.arrived ? "" : "/connect") });
      else if (made.kind === "list") setTarget({ to: "/apps" });
      else setTarget({ to: "/apps/new", state: made.error ? { firstAppError: made.error } : undefined });
    }
    setError("");
    resolve().catch((cause) => {
      if (active) setError(failureText(cause, undefined, "apps.after-login"));
    });
    return () => {
      active = false;
    };
  }, [api, attempt]);
  if (error) return <LoadError level="h1" detail={error} retry={() => setAttempt((n) => n + 1)} />;
  if (target) return <Navigate replace to={target.to} state={target.state} />;
  // 만드는 동안: 로그인 승인 화면과 같은 한 칸 클레이 판 안에 양 그림 한 장(움직이지 않는 그림)과 한 줄
  if (making) return <>
    <PublicBar showMenu={false}/>
    <main id="main" className="public pub-page"><section className="login-approval sp-clay first-app-wait" aria-busy="true">
      <SheepImage face="happy" size={64} />
      <h1 tabIndex={-1}>{firstAppName}을 준비하고 있어요</h1>
      <p role="status">곧 연결하기 화면으로 가요.</p>
    </section></main>
  </>;
  return <AppsPending/>;
}
// 로그인 확인 중, 내 앱 확인 중, 로그인 확인 실패: 앱 모드에서는 시작 화면(launch.tsx)이 그 자리를 맡고 여기서는 아무것도 그리지 않는다.
// 브라우저 탭은 시작 화면이 없어 예전 글을 그대로 그린다(V2-T8).
function AppsPending() {
  return useLaunchHold() ? null : <p role="status">내 앱을 확인하는 중</p>;
}
function AuthPending() {
  return useLaunchHold() ? null : <main role="status">로그인 상태를 확인하는 중</main>;
}
function AuthFailed() {
  return useLaunchHold("failed") ? null : (
    <main>
      <h1>로그인 상태를 확인하지 못했어요</h1>
      <button onClick={() => location.reload()}>다시 불러오기</button>
    </main>
  );
}
function relative(date: string) {
  const minutes = Math.max(
    0,
    Math.floor((Date.now() - Date.parse(date)) / 60000),
  );
  if (minutes < 1) return "방금";
  if (minutes < 60) return minutes + "분 전";
  if (minutes < 1440) return Math.floor(minutes / 60) + "시간 전";
  return new Date(date).toLocaleDateString("ko-KR");
}
function Apps({ api }: { api: Gateway }) {
  const { apps, error, retry } = useApps(api);
  return (
    <>
      <PageHead title="내 앱" app={null} />
      {error ? (
        <LoadError retry={retry} detail={error} />
      ) : apps ? (
        // B4 내 앱(T172): 큰 문장 카드 대신 요약 줄(양 + 문장) → 등록한 앱 줄 목록, 등록 단추는 PC 오른쪽 칸.
        // 앱이 없으면 양 아래에 문장이 오는 세로 배치. 문구는 예전 그대로다.
        <div className={"mine" + (apps.length ? "" : " is-first")}>
          <section className={"mine-sum" + (apps.some(app => app.issues) ? " is-bad" : "")}
            style={apps.length
              ? sheepVars(apps.some(app => app.issues) ? sheepSize.mineBadPc : sheepSize.mineOkPc, sheepSize.mineOkPhone)
              : sheepVars(sheepSize.mineFirstPc, sheepSize.mineFirstPhone)}>
            <Sheep face={!apps.length ? "normal" : apps.some(app => app.issues) ? "look" : "happy"} fill />
            <div>
              <h2>{apps.length ? "등록한 앱을 지켜보고 있어요" : "아직 등록한 앱이 없어요"}</h2>
              <p role="status">{apps.length ? "등록한 앱 " + apps.length + "개 / 3개" : "앱을 등록하면 연결 요청문을 드려요."}</p>
            </div>
          </section>
          {apps.length > 0 && <ul className="mine-list" aria-label="등록한 앱">
            {apps.map((app) => {
              const state = app.issues ? "bad" : app.first_record_at ? "ok" : "wait";
              const stateText = state === "bad" ? "문제 있어요" : state === "ok" ? "괜찮아요" : "기록을 기다려요";
              const when = app.first_record_at && app.last ? "마지막 기록 " + relative(app.last) : "기록 없음";
              return <li key={app.id}>
                {/* 화면 낭독기 이름에는 0개일 때도 열린 문제 수를 그대로 남긴다(T172 수정 4) */}
                <Link className="mine-row app-card" to={"/apps/" + app.id + (app.first_record_at ? "" : "/connect")}
                  aria-label={displayText(app.name) + ", " + stateText + ", " + when + ", 열린 문제 " + app.issues + "개"}>
                  <span className={"mine-lead " + state} aria-hidden="true"><Icon name={state === "bad" ? "alert" : state} /></span>
                  <span className="mine-tx">
                    <b>{displayText(app.name)}</b>
                    {/* 첫 기록 전에는 버전 신호 시각(last)이 있어도 "기록 없음"(T120 M10) */}
                    <small><span className={"is-" + state}>{stateText}</span>
                      {/* 가운뎃점은 시각 덩어리 앞에 붙여 줄이 바뀌어도 앞 줄 끝에 혼자 남지 않게 한다(T172 수정 2) */}
                      {" "}<span className="mine-when">{"·\u00a0"}{when}</span></small>
                  </span>
                  {/* B4: 오른쪽 끝은 열린 문제가 있을 때만 '문제 N개', 0개면 화살표만 둬 글 칸을 넓힌다(T172 수정 4) */}
                  <span className={"mine-end" + (app.issues ? " is-bad" : "")}>{app.issues ? "문제 " + app.issues + "개" : null}<Icon name="go" size={16} /></span>
                </Link>
              </li>;
            })}
          </ul>}
          <div className="actions mine-side">
            {apps.length < 3 ? (
              <Link className={"button" + (apps.length ? " secondary" : "")} to="/apps/new">
                앱 등록하기
              </Link>
            ) : (
              <button disabled>앱 등록하기</button>
            )}
            <small>무료 베타는 회원당 앱 3개까지예요.</small>
          </div>
        </div>
      ) : (
        <LoadingRows>앱 목록을 불러오는 중이에요.</LoadingRows>
      )}
    </>
  );
}
function Register({
  api,
  enter,
}: {
  api: Gateway;
  enter: (id: string, key?: string) => void;
}) {
  const { apps, error: loadError, retry } = useApps(api);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [errors, setErrors] = useState<ReturnType<typeof validateApp>>({});
  // 첫 앱 자동 만들기가 실패해 넘어왔으면 그 실패 안내를 처음부터 보인다(T189).
  const { state: arrival } = useLocation();
  const [error, setError] = useState(() =>
    arrival && typeof arrival === "object" && "firstAppError" in arrival && typeof arrival.firstAppError === "string"
      ? arrival.firstAppError : "");
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    const issues = validateApp(name, url);
    setErrors(issues);
    if (Object.keys(issues).length) {
      document.getElementById(issues.name ? "app-name" : "app-url")?.focus();
      return;
    }
    setBusy(true);
    setError("");
    try {
      if ((await api.apps()).length >= 3) {
        setError(
          "무료 베타는 앱 3개까지예요. 내 앱에서 기존 앱을 확인해 주세요.",
        );
        return;
      }
      const id = await api.create(name.trim(), url.trim());
      let key: string | undefined;
      try {
        key = await api.issue(id, "pub");
      } catch {
        /* 등록된 앱에서 키 발급을 다시 시도한다. */
      }
      enter(id, key);
    } catch (cause) {
      const text = createFailure(cause);
      if (text === null) retry();
      else setError(text);
    } finally {
      setBusy(false);
    }
  }
  return (
    // B4 앱 등록(T173): 판 안 상자 없이 설명 → 입력 칸 둘(폭 480) → 강조 단추 하나
    // T182(시안 추천 A): 칸 안 이름표 입력칸 둘(폭 480) → 오른쪽 끝 강조 단추 하나 → 양식 아래 한 줄로 휴대폰 알림 안내
    <div className="narrow sp-flat sp-clay register-page">
      <PageHead title="앱 등록" app={null} trail={[["앱 등록"]]} />
      <p>등록하면 코딩 AI에 붙여 넣을 연결 요청문을 드려요.</p>
      {loadError ? (
        <LoadError retry={retry} detail={loadError} />
      ) : !apps ? (
        <p role="status">등록 한도를 확인하는 중</p>
      ) : apps.length >= 3 ? (
        <p>
          무료 베타는 앱 3개까지예요. <Link to="/apps">내 앱 보기</Link>
        </p>
      ) : (
        <form className="panel sp-form-stack" noValidate onSubmit={submit}>
          <TextField id="app-name" label="앱 이름" required value={name} onChange={setName}
            error={errors.name} help="1~40자로 적어 주세요." />
          <TextField id="app-url" label={appAddressLabel} optional="선택" type="url" placeholder="https://" value={url} onChange={setUrl}
            error={errors.url} help={appAddressHelp} />
          <div className="sp-form-actions">
            <button disabled={busy} aria-busy={busy}>{busy ? "등록하는 중" : "등록하고 연결하기"}</button>
          </div>
          {error && (
            <p role="alert">
              {error} <Link to="/apps">내 앱 보기</Link>
            </p>
          )}
        </form>
      )}
      {/* '휴대폰으로 알림 받기'는 제목 밑에서 빼 양식 아래 한 줄 안내와 함께 둔다(시안 추천). 앱 모드는 '이 휴대폰 알림 켜기'(T148 P2) */}
      <p className="sp-form-note"><span>알림은 휴대폰으로도 받을 수 있어요.</span><InstallEntry/></p>
    </div>
  );
}
function Connection({
  api,
  ingest,
  takeKey,
}: {
  api: Gateway;
  ingest: string;
  takeKey: (id: string) => string | undefined;
}) {
  const { id = "" } = useParams();
  return (
    <Connect
      key={id}
      id={id}
      api={api}
      ingest={ingest}
      initialKey={takeKey(id)}
    />
  );
}
/** 외부 확인: 앱 설정 안에 있던 구역을 별도 페이지로 옮겼다. */
function Probes({ api }: { api: Gateway }) {
  const { id = "" } = useParams();
  const setHeading = useContext(CurrentAppName);
  const [name, setName] = useState("");
  useEffect(() => {
    let active = true;
    api.snapshot(id).then(({ app }) => {
      if (!active) return;
      setName(app.name);
      setHeading(app);
    }).catch(() => { /* 이름을 못 불러와도 아래 목록은 따로 불러오고 오류도 거기서 알린다. */ });
    return () => { active = false; };
  }, [api, id, setHeading]);
  return <div className="sp-page sp-flat probes-page">
    <PageHead title="외부 확인" app={name ? { id, name } : undefined} trail={[["외부 확인"]]} />
    <p className="sp-lead">쉽앤핑이 바깥에서 앱 주소를 직접 불러 봐요. 서버 안에서 잰 시간에는 안 보이는, 사용자가 실제로 기다린 시간을 알 수 있어요.</p>
    {api.probes ? <ExternalChecks key={id} app={id} api={api} probes={api.probes} />
      : <EmptyState title="외부 확인을 쓸 수 없어요" detail="이 환경에는 외부 확인이 연결되어 있지 않아요." icon="globe" />}
  </div>;
}
function More({ onLogout }: { onLogout: (deviceOnly?: boolean) => Promise<void> }) {
  const { id = "" } = useParams();
  return <div className="sp-page narrow">
    <PageHead title="더보기" trail={[["더보기"]]} />
    <MoreMenu id={id} onLogout={onLogout} />
  </div>;
}
/** appMode: 안드로이드 앱(TWA)·설치형 PWA 판정(app-mode.ts). 거짓이면 브라우저 화면 그대로다. */
export function App({ api, ingest, appMode = detectedAppMode() }: { api: Gateway; ingest: string; appMode?: boolean }) {
  return <ToastProvider><AppRoutes api={api} ingest={ingest} appMode={appMode}/></ToastProvider>;
}
function AppRoutes({ api, ingest, appMode }: { api: Gateway; ingest: string; appMode: boolean }) {
  const [user, setUser] = useState<string | null>();
  const [recoveryUser, setRecoveryUser] = useState<string | null>(null);
  const deleting = useRef(false);
  const showToast = useToast();
  const [error, setError] = useState(false);
  const issued = useRef<{ id: string; owner: string; key?: string } | null>(
    null,
  );
  const { pathname, state } = useLocation();
  const prev = useRef(pathname);
  const navigate = useNavigate();
  const [loginIssue, setLoginIssue] = useState(readLoginIssue);
  useEffect(() => {
    if (user === null && notificationIssuePath(pathname)) setLoginIssue(pathname);
    if ((user && pathname === loginIssue) || pathname === "/") setLoginIssue(null);
  }, [user, pathname, loginIssue]);
  useEffect(() => {
    try {
      if (loginIssue) sessionStorage.setItem(loginIssueKey, loginIssue);
      else sessionStorage.removeItem(loginIssueKey);
    } catch { /* Same-tab navigation still has the path in React state. */ }
  }, [loginIssue]);
  const [loginReturn, setLoginReturn] = useState(readLoginReturn);
  useEffect(() => {
    // /phone-setup으로 먼저 갔다면 돌아올 주소는 버린다. 남겨 두면 다른 회원이 로그인했을 때 앞 회원의 화면으로 보낼 수 있다.
    if ((user && (pathname === loginReturn || pathname === "/phone-setup")) || pathname === "/") setLoginReturn(null);
  }, [user, pathname, loginReturn]);
  useEffect(() => {
    try {
      if (loginReturn) sessionStorage.setItem(loginReturnKey, loginReturn);
      else sessionStorage.removeItem(loginReturnKey);
    } catch { /* Same-tab navigation still has the path in React state. */ }
  }, [loginReturn]);
  useEffect(() => {
    let active = true,
      notified = false;
    const unsubscribe = api.listen((id, recovery) => {
      setRecoveryUser(previous => recovery ? id : previous === id ? previous : null);
      notified = true;
      if (active) {
        if (id || !deleting.current) setUser(id);
        setError(false);
      }
    });
    api
      .session()
      .then((id) => {
        if (active && !notified) setUser(id);
      })
      .catch(() => {
        if (active && !notified) setError(true);
      });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [api]);
  const markPending = useCallback((active: boolean) => { deleting.current = active; }, []);
  // 로그인 만료 안내의 '다시 로그인'(T149 제안 P4). 이 기기 세션을 지우고 로그인 화면으로, 로그인 뒤에는 back으로 돌아온다.
  // 기기 한정 로그아웃(deviceOnly)을 써서 만료된 JWT로 서버 로그아웃을 부르지 않는다(T150 수정1). 다만 data.ts의 logout은
  // deviceOnly여도 이 휴대폰의 푸시 등록을 정리하고(연결이 안 되면 다음 로그인 때 정리) 휴대폰 설정 표시를 지운다.
  // 그래서 설정 표시를 되돌리지 않는다. 앱 모드에서는 다시 로그인한 뒤 needsPhoneSetup으로 /phone-setup을 거쳐 알림을 다시 켠다(T150 수정2).
  const relogin = useCallback(async (back: string) => {
    try {
      await api.logout({ deviceOnly: true });
    } catch {
      // 실패를 삼키고 로그인 화면으로 보내면 저장된 세션이 남아 화면과 어긋난다. 그대로 두고 다시 누르게 한다.
      showToast({ kind: "problem", title: "로그아웃하지 못했어요", detail: "연결을 확인한 뒤 다시 로그인을 눌러 주세요." });
      return;
    }
    clearGithubSession();
    deleting.current = false;
    issued.current = null;
    // 로그아웃을 기다린 뒤에 함께 바꾼다. 먼저 바꾸면 아직 로그인된 채 같은 주소라 위 정리 효과가 곧바로 지운다.
    setLoginReturn(returnPath(back));
    setUser(null);
    navigate("/login", { replace: true });
  }, [api, navigate, showToast]);
  const startRelogin = useCallback(() => void relogin(pathname), [relogin, pathname]);
  async function logout(deviceOnly = false) {
    await api.logout({deviceOnly});
    clearGithubSession();
    setLoginIssue(null);
    setLoginReturn(null);
    deleting.current = false;
    issued.current = null;
    setUser(null);
    showToast(deviceOnly
      ? { kind: "info", title: "이 기기에서 로그아웃했어요", detail: "알림 내용은 가려지지만 다시 로그인할 때까지 알림이 올 수 있어요." }
      : { kind: "success", title: "로그아웃했어요", detail: "푸시 알림은 다시 로그인하면 알림 설정에서 켤 수 있어요." });
    navigate("/login",{replace:true});
  }
  const finishWithdrawal = useCallback(async (result: "done" | "unauthorized" | "login_required" = "done", deviceOnly = false) => {
    await api.logout({accountDeleted: result === "done", deviceOnly});
    clearGithubSession();
    setLoginIssue(null);
    setLoginReturn(null);
    deleting.current=false; issued.current=null;
    const notices = {
      done: { kind: "success", title: "탈퇴를 마쳤어요" },
      unauthorized: { kind: "problem", title: "탈퇴가 이미 끝났을 수 있어요", detail: "다시 로그인해 확인해 주세요." },
      login_required: { kind: "info", title: "다시 로그인해 주세요." },
    } as const;
    showToast(notices[result]);
    setUser(null);
    navigate("/login",{replace:true});
  },[api,navigate,showToast]);
  useEffect(() => {
    if (
      issued.current &&
      pathname !== "/apps/" + issued.current.id + "/connect"
    )
      issued.current = null;
    if (prev.current !== pathname) {
      if (prev.current === "/reset-password") setRecoveryUser(null);
      document.querySelector<HTMLElement>("main h1")?.focus();
      prev.current = pathname;
    }
  }, [pathname]);
  if (pathname === "/install") return <InstallGuide/>;
  if (error) return <AuthFailed/>;
  if (user === undefined) return <AuthPending/>;
  // 로그아웃 상태로 GitHub 설치에서 돌아왔다면 로그인 뒤 그 연결을 이어 간다(GithubSetupLogin).
  const githubResume = githubCallbackPath();
  // 앱 모드에서 이 휴대폰 알림 설정을 마치지 않은 회원은 다시 로그인으로 돌아올 주소가 있어도 /phone-setup을 먼저 거친다.
  const needsPhoneSetup = !!user && standalone() && !finishedSetup(user);
  const enterApp = (id: string, key?: string) => {
    if (user) issued.current = { id, owner: user, key };
    navigate("/apps/" + id + "/connect", { replace: true });
  };
  const afterLogin = loginIssue ? <Navigate replace to={loginIssue}/> :
    loginReturn && !needsPhoneSetup ? <Navigate replace to={loginReturn}/> :
    githubResume ? <Navigate replace to={githubResume}/> :
    needsPhoneSetup ? <Navigate replace to="/phone-setup"/> : <AfterLogin api={api} enter={enterApp}/>;
  // /apps 바로 아래 고정 경로(앱이 아닌 페이지). 앱 모드의 :id(앱 개요)가 이 이름을 앱 ID로 잡아 오류 화면을 그리지 않도록
  // 웹·앱 모드 모두 이 목록을 :id보다 먼저 고정 경로로 둔다(T126). 새 고정 경로는 여기에만 더한다.
  const fixedPages: readonly (readonly [string, ReactNode])[] = user ? [
    ["new", <Register api={api} enter={enterApp}/>],
    ["notifications", <Notifications api={api} origin={ingest} />],
    ["phone", <PhoneHandoff api={api}/>],
  ] : [];
  // 브라우저 화면의 앱 페이지들. 앱 모드에서는 홈·앱 개요·문제 상세를 뺀 나머지를 이 부품 그대로 앱 틀 안에 둔다.
  const webApps = user && (
              <Routes>
                <Route index element={<Apps api={api} />} />
                {fixedPages.map(([path, element]) => <Route key={path} path={path} element={element}/>)}
                {/* 앱 모드에만 있는 탭 주소. 브라우저에서 열면 앱 ID로 읽지 않고 맞는 웹 화면으로 보낸다. */}
                <Route path="mine" element={<Navigate to="/apps" replace />} />
                <Route path="settings" element={<Navigate to="/account" replace />} />
                <Route path=":id/settings" element={<AppSettings api={api}/>}/>
                <Route path=":id/notifications" element={<Notifications api={api} origin={ingest} />} />
                <Route
                  path=":id/connect"
                  element={
                    <Connection
                      api={api}
                      ingest={ingest}
                      takeKey={(id) =>
                        issued.current?.owner === user &&
                        issued.current.id === id
                          ? issued.current.key
                          : undefined
                      }
                    />
                  }
                />
                <Route path=":id" element={<MonitorRoute api={api} view="overview" />} />
                <Route path=":id/issues" element={<MonitorRoute api={api} view="issues" />} />
                <Route path=":id/features" element={<MonitorRoute api={api} view="features" />} />
                <Route path=":id/server" element={<MonitorRoute api={api} view="server" />} />
                <Route path=":id/probes" element={<Probes api={api} />} />
                <Route path=":id/ai-activity" element={<AiActivityRoute api={api.aiReport} />} />
                <Route path=":id/chat" element={<ChatPage api={api.chat} />} />
                <Route path=":id/more" element={<More onLogout={logout} />} />
                <Route path=":id/features/deep/:tracking" element={<DeepPage api={api} ingest={ingest} />} />
                <Route
                  path=":id/features/:feature"
                  element={<MonitorRoute api={api} />}
                />
                <Route
                  path=":id/issues/:issue"
                  element={<MonitorRoute api={api} />}
                />
                <Route path="*" element={<Navigate to="/apps" replace />} />
              </Routes>
  );
  // 내 계정·GitHub 연결은 /apps 밖이라 틀만 따로 고른다.
  const frame = (key: string, children: ReactNode) => appMode
    ? <AppPage key={key}>{children}</AppPage> : <Shell key={key} onLogout={logout}>{children}</Shell>;
  // 앱 모드의 알림 탭 배지(모든 앱 합계). 브라우저 화면에서는 아무것도 불러오거나 그리지 않는다.
  return (
    <AppBadgeProvider api={api} active={appMode} member={user}>
    <Relogin.Provider value={user ? startRelogin : null}>
    <Routes>
      <Route path="/phone-setup" element={!user ? <Navigate replace to="/login"/> :
        finishedSetup(user) ? <Navigate replace to="/apps"/> : <PushSetup key={user} api={api} member={user}/>}/>
      <Route path="/login/approve" element={<LoginApproval api={api} user={user ?? null}/>}/>
      <Route path="/login/complete" element={user && state?.approvalComplete === true
        ? <ApprovalComplete/> : <Navigate replace to={user ? "/apps" : "/login"}/>}/>
      <Route path="/signup" element={user ? afterLogin : <AuthPage api={api} mode="signup" issuePath={loginIssue}/>}/>
      <Route path="/forgot-password" element={<AuthPage api={api} mode="forgot"/>}/>
      <Route path="/reset-password" element={<AuthPage api={api} mode="reset" issuePath={loginIssue} expired={() => setRecoveryUser(null)} recovery={!!user && recoveryUser === user}/>}/>
      <Route path="/account" element={user ? frame(user,
        <Account api={api} origin={ingest} pending={markPending} logout={logout} done={finishWithdrawal}/>
      ) : <Navigate to="/login" replace/>}/>
      <Route path="/github/setup" element={user ? frame(user,
        <GithubSetup api={api.github} user={user}/>
      ) : <GithubSetupLogin/>}/>
      <Route
        path="/"
        element={user ? <Navigate replace to="/apps" /> : <Landing />}
      />
      <Route
        path="/login"
        element={user ? afterLogin : <AuthPage api={api} mode="login" issuePath={loginIssue} githubResume={!!githubResume} resumed={!!loginReturn}/>}
      />
      <Route
        path="/apps/*"
        element={
          user ? appMode ? (
            // 앱 모드(T123 시안 A): 홈·내 앱·설정·앱 개요·문제 상세는 앱 화면, 나머지는 웹 부품을 앱 틀 안에.
            <Routes key={user}>
              <Route index element={<AppHome api={api}/>}/>
              <Route path="mine" element={<AppMine api={api}/>}/>
              <Route path="settings" element={<AppSettingsTab onLogout={logout}/>}/>
              <Route path="settings/privacy" element={<AppDocument kind="privacy"/>}/>
              <Route path="settings/notices" element={<AppDocument kind="notices"/>}/>
              {/* 이미 휴대폰 앱 안이라 휴대폰 설치 안내(QR)는 맞지 않다. 이 휴대폰 알림을 켜는 알림 설정으로 보낸다(T128 N2). */}
              <Route path="phone" element={<Navigate to="/apps/notifications" replace/>}/>
              {fixedPages.filter(([path]) => path !== "phone").map(([path, element]) => <Route key={path} path={path} element={<AppPage>{element}</AppPage>}/>)}
              <Route path=":id" element={<AppOverview api={api}/>}/>
              <Route path=":id/issues/:issue" element={<AppIssue api={api}/>}/>
              <Route path="*" element={<AppPage>{webApps}</AppPage>}/>
            </Routes>
          ) : (
            <Shell
              key={user}
              onLogout={logout}
            >
              {webApps}
            </Shell>
          ) : (
            <Navigate to="/login" replace />
          )
        }
      />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    </Relogin.Provider>
    </AppBadgeProvider>
  );
}
