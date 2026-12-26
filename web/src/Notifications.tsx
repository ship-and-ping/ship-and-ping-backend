import { useContext, useEffect, useRef, useState } from "react";
import { CurrentAppName, LoadingRows } from "./Layout";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import type { AlertSettings, AppSummary, Gateway } from "./data";
import { displayText } from "./normalize";
import { failureText } from "./net";
import { PushChannel } from "./PushChannel";
import { InstallEntry } from "./InstallGuide";
import { useToast } from "./Toast";
import { DrawCheck, ErrorState, GroupList, GroupRow, Icon, PageHead, SelectField, StatePill } from "./ui";

const ticketKey = "ship-ping-slack-state";
type Props = { api: Gateway; origin: string };
// 우리가 만든 한국어 문장(Worker 슬랙 안내 등)만 그대로 보이고, DB·브라우저의 영어 원문 오류는 종류별 안내로 바꾼다(T149).
function reason(error: unknown) {
  return error instanceof Error && /[가-힣]/.test(error.message)
    ? displayText(error.message)
    : "설정을 저장하지 못했어요. " + failureText(error, undefined, "notifications.save");
}
export function Notifications({ api, origin }: Props) {
  const { id } = useParams();
  const { hash } = useLocation();
  const navigate = useNavigate();
  const [apps, setApps] = useState<AppSummary[]>();
  // 앱 목록 불러오기 실패 이유 한 문장. 빈 글이면 실패 없음.
  const [listFailed, setListFailed] = useState("");
  const [message, setMessage] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    api
      .apps()
      .then((list) => {
        if (active) setApps(list);
      })
      .catch((cause) => {
        if (active) setListFailed(failureText(cause, undefined, "notifications.apps"));
      });
    return () => {
      active = false;
    };
  }, [api, attempt]);
  useEffect(() => {
    if (!hash || id) return;
    const args = new URLSearchParams(hash.slice(1));
    const state = args.get("slack_state");
    const stored = sessionStorage.getItem(ticketKey);
    sessionStorage.removeItem(ticketKey);
    navigate("/apps/notifications", { replace: true });
    if (!stored || stored !== state) {
      setMessage("연결 요청을 확인할 수 없어요. 다시 시작해 주세요.");
      return;
    }
    api
      .slack("callback", origin, {
        state,
        code: args.get("slack_code") ?? "",
        ...(args.has("slack_error") ? { error: args.get("slack_error")! } : {}),
      })
      .then((result) => {
        if (result.app)
          navigate("/apps/" + result.app + "/notifications", { replace: true });
      })
      .catch((error) => setMessage(reason(error)));
  }, [api, origin, hash, id, navigate]);
  const app = id ?? apps?.[0]?.id;
  const selected = apps?.find((item) => item.id === app);
  const setHeading = useContext(CurrentAppName);
  useEffect(() => {
    if (selected) setHeading(selected);
  }, [selected, setHeading]);
  return (
    // B4 알림 설정(T173): 앱 고르기 → 받을 곳 구역(상자 없이 선 하나로 나눔). 강조 단추는 슬랙 시험 알림 하나
    // T184(시안 추천 B): 받을 곳마다 묶음 목록 줄(이름 왼쪽, 상태·스위치 오른쪽), 긴 설명은 첫 문장과 '자세히'
    <div className="sp-page sp-flat sp-clay noti-page">
      <PageHead title="알림 설정" app={selected ? { id: selected.id, name: selected.name } : id ? undefined : null} trail={[["알림 설정"]]} />
      <InstallEntry here/>
      {message && <p role="alert">{message}</p>}
      {!apps ? (
        // 불러오기 실패는 다른 화면과 같은 공통 오류 부품(T148 제안 P1).
        listFailed ? <ErrorState level="h2" title="앱 목록을 불러오지 못했어요" detail={listFailed}
          retryLabel="앱 목록 다시 불러오기" retry={() => {
            setListFailed("");
            setAttempt(n => n + 1);
          }} /> : <LoadingRows>알림을 설정할 앱을 불러오는 중이에요.</LoadingRows>
      ) : !apps.length ? (
        <p>알림을 받을 앱이 아직 없어요. <Link to="/apps/new">앱 등록하기</Link></p>
      ) : (
        <>
          {/* T184: 앱 고르기도 칸 안 이름표 칸(입력칸과 같은 폭·높이) */}
          <div className="sp-form-stack">
            <SelectField id="noti-app" label="앱 고르기" value={app ?? ""}
              onChange={(next) => {
                setMessage("");
                navigate("/apps/" + next + "/notifications");
              }}>
              {apps.map((a) => (
                <option key={a.id} value={a.id}>
                  {displayText(a.name)}
                </option>
              ))}
            </SelectField>
          </div>
          {app && apps.some((a) => a.id === app) && (
            <Settings key={id ?? "default"} app={app} api={api} origin={origin} />
          )}
        </>
      )}
    </div>
  );
}
type NotificationAction = "connect" | "disconnect" | "test" | "email";
function Settings({ app, api, origin }: Props & { app: string }) {
  const showToast = useToast();
  const [settings, setSettings] = useState<AlertSettings>();
  const [pending, setPending] = useState<NotificationAction | null>(null);
  const busy = pending !== null;
  const [message, setMessage] = useState("");
  const [feedbackArea, setFeedbackArea] = useState<"slack" | "email">("slack");
  const [attempt, setAttempt] = useState(0);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "failed">("loading");
  const [loadError, setLoadError] = useState("");
  const emailSwitch = useRef<HTMLInputElement>(null);
  // 이메일 스위치 저장 상태(1단계 저장 버튼 규칙): 저장하는 중 → 체크와 저장했어요 1.5초 → 원래대로. 같은 말의 토스트는 띄우지 않는다
  const [emailSaved, setEmailSaved] = useState<"" | "on" | "off">("");
  useEffect(() => {
    if (!emailSaved) return;
    const timer = setTimeout(() => setEmailSaved(""), 1500);
    return () => clearTimeout(timer);
  }, [emailSaved]);
  function reload() {
    setLoadState("loading");
    setAttempt(n => n + 1);
  }
  useEffect(() => {
    let active = true;
    api
      .settings(app)
      .then((value) => {
        if (active) {
          setSettings(value);
          setLoadState("ready");
        }
      })
      .catch((cause) => {
        if (active) {
          setLoadError(failureText(cause, undefined, "notifications.load"));
          setLoadState("failed");
        }
      });
    return () => {
      active = false;
    };
  }, [api, app, attempt]);
  async function act(action: NotificationAction, fn: () => Promise<void>) {
    setPending(action);
    setFeedbackArea(action === "email" ? "email" : "slack");
    setMessage("");
    try {
      await fn();
      reload();
    } catch (error) {
      setMessage(reason(error));
    } finally {
      setPending(null);
    }
  }
  async function saveEmail(enabled: boolean) {
    // 다시 저장을 시작하면 앞 저장의 저장했어요와 타이머(효과 정리)를 먼저 지운다. 실패하면 저장했어요가 남아 실패 문구를 가리지 않는다
    setEmailSaved("");
    await api.emailSetting(app, enabled);
    setSettings(current => current && { ...current, email: enabled });
    setEmailSaved(enabled ? "on" : "off");
  }
  async function disconnect() {
    await api.disconnectSlack(app);
    setSettings(current => current && { ...current, connected: false, broken: false, channel: null });
  }
  async function testSlack() {
    if (await api.testSlack(app)) {
      showToast({ kind: "success", title: "시험 슬랙 알림을 예약했어요", detail: "잠시 뒤 슬랙에서 확인해 주세요." });
    } else setMessage("잠시 뒤 다시 시도해 주세요. 시험 알림은 분당 한 번 보낼 수 있어요.");
  }
  async function connect() {
    const result = await api.slack("install", origin, { app });
    if (
      !result.url ||
      !result.state ||
      new URL(result.url).origin !== "https://slack.com"
    )
      throw new Error("슬랙 설정 필요");
    sessionStorage.setItem(ticketKey, result.state);
    location.assign(result.url);
  }
  return (
    <>
      {settings ? (
        <>
          {!settings.email && !settings.connected && !settings.broken && !(settings.push && settings.subscribed) && (
            <p className="notification-warning" role="alert">
              <Icon name="alert" /><span><strong>알림을 받을 곳이 없어요.</strong> 문제가 생겨도 이 화면을 열기 전에는 알 수 없어요. 슬랙을 연결하거나 이메일 알림을 켜세요.</span>
              {/* 띠는 문장 + 행동 하나(디자인 시스템 4.7). 바로 켜지 않고 아래 스위치로 초점만 옮겨 무엇이 바뀌는지 보고 고르게 한다. */}
              <button type="button" className="sp-textbtn" onClick={() => {
                emailSwitch.current?.scrollIntoView?.({ block: "center" });
                emailSwitch.current?.focus();
              }}>이메일 알림 켜기</button>
            </p>
          )}
          <div className="dashboard-channels">
            <PushChannel api={api} app={app} settings={settings} reload={reload} />
            <section className="panel">
              <h2>이메일</h2>
              {/* 켜고 끄는 곳은 묶음 목록 줄의 스위치(T184). 줄 이름이 스위치의 이름표, 저장 상태는 줄 오른쪽 값 자리에 */}
              <GroupList footer={settings.broken
                ? "슬랙이 끊긴 동안은 꺼 두어도 이메일로 보내요."
                : "로그인한 이메일로 보내요."}>
                <GroupRow label="이메일로도 받기" sub="로그인 메일" htmlFor="noti-email"
                  value={pending === "email" ? "저장하는 중" : emailSaved ? <span className="sp-row-saved"><DrawCheck />저장했어요</span> : undefined}
                  control={<input ref={emailSwitch} id="noti-email" type="checkbox" role="switch" className="sp-switch"
                    checked={settings.email} aria-checked={settings.email} disabled={busy}
                    onChange={() => { if (!busy) void act("email", () => saveEmail(!settings.email)); }} />} />
              </GroupList>
              {feedbackArea === "email" && <p role="status" className={pending === "email" || emailSaved ? "sp-vh" : undefined}>
                {pending === "email" ? "이메일 알림 설정을 저장하는 중이에요."
                  : emailSaved ? (emailSaved === "on" ? "이메일 알림이 켜졌어요." : "이메일 알림이 꺼졌어요.") : message}</p>}
            </section>
            <section className="panel">
              <h2>슬랙</h2>
              <GroupList footer={settings.connected ? "문제가 생길 때 한 번, 해결될 때 한 번 보내요." : undefined}>
                <GroupRow label="슬랙" sub="팀용 · 선택"
                  value={settings.connected ? <StatePill state="ok">연결됐어요</StatePill>
                    : settings.broken ? <strong className="sp-pill bad" role="alert"><Icon name="alert" size={15} />연결이 끊겼어요</strong>
                    : "연결 안 됨"} />
              </GroupList>
              {settings.connected ? (
                <>
                  <p>{displayText(settings.channel ?? "")} 채널로 보내요.</p>
                  <div className="sp-form-actions">
                    <button
                      disabled={busy}
                      onClick={() => act("test", testSlack)}
                    >
                      {pending === "test" ? "시험 알림 요청 중" : "시험 알림 보내기"}
                    </button>
                    <button
                      className="secondary"
                      disabled={busy}
                      onClick={() => act("disconnect", disconnect)}
                    >
                      {pending === "disconnect" ? "연결 끊는 중" : "슬랙 연결 끊기"}
                    </button>
                  </div>
                </>
              ) : (
                <>
                  {settings.broken ? (
                    <p>
                      {displayText(settings.channel ?? "")} 채널에 다시 연결할
                      때까지 로그인 이메일로 보내요.
                    </p>
                  ) : (
                    <p>
                      슬랙에서 알림 받을 채널을 고르고 허용을 누르면 여기로
                      돌아와요.
                    </p>
                  )}
                  <div className="sp-form-actions">
                    <button className="secondary" disabled={busy} onClick={() => act("connect", connect)}>
                      {pending === "connect" ? "슬랙 연결 요청 중" : settings.broken ? "슬랙 다시 연결" : "Slack에 추가"}
                    </button>
                  </div>
                </>
              )}
              {feedbackArea === "slack" && message && <p role="status">{message}</p>}
              {/* 긴 도움말은 첫 문장만 보이고 나머지는 '자세히' 안에(1단계 앱 설정과 같은 접기) */}
              <details className="sp-more">
                <summary>슬랙 연결이 안 될 때</summary>
                <p>
                  무료 슬랙은 앱을 10개까지 추가할 수 있어요. 앱 하나를 지우거나
                  이메일 알림을 켜세요. 회사 슬랙에서 앱 추가를 막았다면 관리자에게
                  요청해 주세요.
                </p>
              </details>
            </section>
          </div>
          {loadState === "loading" && <p role="status">최신 상태를 불러오는 중이에요.</p>}
        </>
      ) : loadState === "loading" ? (
        <LoadingRows>알림 설정을 불러오는 중이에요.</LoadingRows>
      ) : (
        // 처음 불러오기 실패는 공통 오류 부품(T148 제안 P1). 이미 보이는 설정이 있으면 아래 한 줄만.
        <ErrorState level="h2" title="알림 설정을 불러오지 못했어요" detail={loadError} retry={reload} />
      )}
      {loadState === "failed" && settings && (
        <div className="load-state" role="alert">
          최신 상태를 불러오지 못했어요.{" "}
          <button className="secondary" onClick={reload}>다시 불러오기</button>
        </div>
      )}
    </>
  );
}
