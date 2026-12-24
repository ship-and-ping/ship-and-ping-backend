import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { AuthForm } from "./AuthPage";
import { useToast } from "./Toast";
import { LogoutButton } from "./LogoutButton";
import type { Gateway } from "./data";
import { displayText } from "./normalize";
import { ErrorState, PageHead } from "./ui";
import { failureText } from "./net";
import { LoadingRows } from "./Layout";

async function loadAccount(api: Gateway) {
  const [member, apps] = await Promise.all([api.account(), api.apps()]);
  const channels = await Promise.all(
    apps.map(async (app) => ({ ...app, settings: await api.settings(app.id) })),
  );
  return { ...member, apps: channels };
}
type Stage =
  | "account"
  | "confirm"
  | "deleting"
  | "checking"
  | "signout_failed"
  | "failed"
  | "limited"
  | "offline";

export function Account({
  api,
  origin,
  logout,
  done,
  pending,
}: {
  api: Gateway;
  origin: string;
  logout: (deviceOnly?: boolean) => Promise<void>;
  done: (result?: "unauthorized" | "login_required", deviceOnly?: boolean) => Promise<void>;
  pending: (active: boolean) => void;
}) {
  const [info, setInfo] = useState<Awaited<ReturnType<typeof loadAccount>>>();
  const [stage, setStage] = useState<Stage>("account");
  const [input, setInput] = useState("");
  const [editingPassword, setEditingPassword] = useState(false);
  const showToast = useToast();
  const passwordButton = useRef<HTMLButtonElement>(null);
  // 불러오기 실패 이유 한 문장(net.ts failureText). 빈 글이면 실패 없음.
  const [error, setError] = useState("");
  const exitResult = useRef<"unauthorized" | "login_required" | undefined>(undefined);
  const [attempt, retry] = useState(0);
  const title = useRef<HTMLHeadingElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const progress = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (stage === "confirm" || stage === "account") title.current?.focus();
    if (stage === "failed" || stage === "limited" || stage === "offline") retryButton.current?.focus();
    if (stage === "checking" || stage === "deleting") progress.current?.focus();
  }, [stage]);
  useEffect(() => {
    if (stage === "failed" || stage === "limited" || stage === "offline") pending(false);
  }, [stage, pending]);
  useEffect(() => () => pending(false), [pending]);
  useEffect(() => {
    let active = true;
    loadAccount(api)
      .then((data) => {
        if (active) setInfo(data);
      })
      .catch((cause) => {
        if (active) {
          setError(failureText(cause, undefined, "account.load"));
        }
      });
    return () => {
      active = false;
    };
  }, [api, attempt]);
  useEffect(() => {
    if (stage !== "checking") return;
    let active = true;
    let running = false;
    const deadline = Date.now() + 120000;
    const timer = window.setInterval(async () => {
      if (running) {
        if (Date.now() >= deadline) setStage("offline");
        return;
      }
      running = true;
      let result: Awaited<ReturnType<Gateway["checkAccount"]>> = "unknown";
      try {
        result = await api.checkAccount();
      } catch {
        /* an unreachable Auth service leaves the result unknown */
      }
      running = false;
      if (!active) return;
      if (result === "deleted") {
        setStage("deleting");
        void done().catch(() => setStage("signout_failed"));
      }
      else if (Date.now() >= deadline)
        setStage(result === "exists" ? "failed" : "offline");
    }, 10000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [stage, api, done]);
  async function remove() {
    if (!info?.email || input !== info.email) return;
    pending(true);
    setStage("deleting");
    try {
      const result = await api.withdraw(origin);
      if (result === "done" || result === "unauthorized" || result === "login_required") {
        exitResult.current = result === "done" ? undefined : result;
        await done(exitResult.current).catch(() => setStage("signout_failed"));
      }
      else if (result === "limited") setStage("limited");
      else setStage(result === "unknown" ? "checking" : "failed");
    } catch {
      setStage("checking");
    }
  }
  const again = () => { setError(""); retry(n => n + 1); };
  // 이미 계정 화면이 있을 때(비밀번호 저장 뒤 다시 읽기 실패)는 비밀번호 칸 안 한 줄로 둔다.
  const loadError = error && <p role="alert">
    계정 정보를 불러오지 못했어요. {error}{" "}
    <button className="secondary" onClick={again}>다시 불러오기</button>
  </p>;
  if (!info)
    return (
      <div>
        <PageHead title="내 계정" app={null} trail={[["내 계정"]]} />
        {/* 첫 불러오기 실패는 다른 화면과 같은 공통 오류 부품(T148 제안 P1). */}
        {error ? <ErrorState level="h2" title="계정 정보를 불러오지 못했어요" detail={error} retry={again} /> : (
          <LoadingRows>내 계정을 불러오는 중이에요.</LoadingRows>
        )}
      </div>
    );
  const email = displayText(info.email, "login-email");
  const count = info.apps.length;
  const action = count ? "모든 앱과 기록을 지우고 탈퇴" : "계정을 지우고 탈퇴";
  return (
    // B4 내 계정(T173): 판 안 상자 없이 구역 제목(19)으로 나누고, 로그아웃·회원 탈퇴는 선 하나 아래 끝에
    <div className="sp-body narrow sp-flat account-page">
      <PageHead headingRef={title} title={stage === "account" ? "내 계정" : "회원 탈퇴"} app={null}
        trail={stage === "account" ? [["내 계정"]] : [["내 계정"], ["회원 탈퇴"]]} />
      {stage === "account" ? (
        <>
          <section className="panel">
            <h2>계정 정보</h2>
            <dl className="sp-kv">
              <dt>로그인 이메일</dt>
              <dd>{email}</dd>
              <dt>가입일</dt>
              <dd>{new Date(info.joined).toLocaleDateString("ko-KR")}</dd>
              <dt>로그인 방법</dt>
              <dd>{info.method.split(", ").map(method => displayText(method)).join(", ")}</dd>
              <dt>등록한 앱</dt>
              <dd>{count}개 / 3개</dd>
            </dl>
            <Link to="/apps">내 앱 목록 보기</Link>{" "}
            {!count && <Link to="/apps/new">앱 등록하기</Link>}
          </section>
          <section className="panel">
            <h2>비밀번호</h2>
            <button ref={passwordButton} className="secondary" aria-expanded={editingPassword} onClick={() => {
              setEditingPassword(!editingPassword);
            }}>{editingPassword ? "닫기" : info.hasPassword ? "비밀번호 바꾸기" : "비밀번호 만들기"}</button>
            {editingPassword && <AuthForm api={api} mode="account" saved={() => {
              setEditingPassword(false);
              setInfo({ ...info, hasPassword: true });
              showToast({ kind: "success", title: "비밀번호를 저장했어요." });
              passwordButton.current?.focus();
              retry(n => n + 1);
            }}/>}
            {loadError}
          </section>
          <section className="panel">
            <h2>알림 받을 곳</h2>
            {info.apps.map(({ id, name, settings }) => (
              <p key={id}>
                <Link to={"/apps/" + id + "/notifications"}>
                  {displayText(name)}
                </Link>
                <br />
                {settings.push && settings.subscribed && <>앱 푸시 켜짐<br /></>}
                {settings.connected
                  ? "슬랙 " + displayText(settings.channel ?? "")
                  : settings.broken
                    ? "슬랙 연결 끊김"
                    : "슬랙 미연결"}
                <br />
                {settings.email || settings.broken
                  ? "이메일 켜짐"
                  : "이메일 꺼짐"}
                {!(settings.push && settings.subscribed) && !settings.connected &&
                  !settings.email &&
                  !settings.broken &&
                  <small> 받을 곳을 설정해 주세요.</small>}
              </p>
            ))}
            {!count && <p>등록한 앱이 없어요.</p>}
          </section>
          <div className="actions sp-danger">
            <LogoutButton logout={logout} />
            <button
              className="secondary danger"
              onClick={() => setStage("confirm")}
            >
              회원 탈퇴
            </button>
          </div>
          <p><a className="privacy-link" href="/privacy">개인정보처리방침</a></p>
        </>
      ) : (
        <section className="panel">
          <h2>탈퇴하면 이렇게 돼요</h2>
          <ul>
            {count ? (
              <>
                <li>
                  앱 {count}개를 지워요. 앱의 기록과 문제, 알림 설정도 모두 지워요.
                </li>
                <li>탈퇴 후 최대 5분 안에 기록 받기가 멈춰요.</li>
                <li>슬랙과 이메일 알림이 더 오지 않아요.</li>
              </>
            ) : (
              <li>등록한 앱이 없어 로그인 계정만 지워요.</li>
            )}
            <li>
              되돌릴 수 없어요. 같은 이메일로 다시 가입하면 처음부터 시작해요.
            </li>
          </ul>
          <p>“{email}”을 똑같이 적어 주세요.</p>
          <label>
            로그인 이메일 다시 입력
            <input
              autoComplete="off"
              value={input}
              disabled={stage !== "confirm"}
              onChange={(e) => setInput(e.target.value)}
            />
          </label>
          {stage === "confirm" && (
            <div className="actions">
              <button
                className="danger"
                disabled={!email || input !== email}
                aria-disabled={!email || input !== email}
                onClick={remove}
              >
                {action}
              </button>
              <button
                className="secondary"
                onClick={() => {
                  setStage("account");
                  setInput("");
                }}
              >
                탈퇴하지 않고 돌아가기
              </button>
            </div>
          )}
          {stage === "deleting" && (
            <div role="status" ref={progress} tabIndex={-1}>
              <button disabled aria-busy="true">
                탈퇴하는 중
              </button>
            </div>
          )}
          {stage === "checking" && (
            <div role="status" ref={progress} tabIndex={-1}>
              탈퇴 결과를 확인하는 중이에요. 최대 2분 동안 10초마다 다시 확인해요.
            </div>
          )}
          {(stage === "failed" || stage === "limited") && (
            <>
              <p role="alert">
                {stage === "limited" ? "잠시 뒤 다시 시도해 주세요." : "탈퇴를 마치지 못했어요. 계정은 아직 남아 있고 로그인도 돼요."}
              </p>
              <button ref={retryButton} onClick={remove}>다시 시도</button>
            </>
          )}
          {stage === "offline" && (
            <>
              <p role="alert">
                결과를 확인하지 못했어요. 인터넷 연결을 확인하고 다시 시도해 주세요.
              </p>
              <button ref={retryButton} onClick={remove}>다시 시도</button>
            </>
          )}
          {stage === "signout_failed" && <LogoutButton failed logout={deviceOnly => done(exitResult.current,deviceOnly)} />}
        </section>
      )}
    </div>
  );
}
