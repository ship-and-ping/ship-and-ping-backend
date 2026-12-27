import { useId, useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import type { Gateway } from "./data";
import { PublicBar } from "./Layout";
import { Sheep } from "./Sheep";
import { sheepSize, sheepVars } from "./sheep-size";
import "./styles/auth.css";
import { displayText } from "./normalize";
import { LoginWaiting } from "./LoginApproval";
import { remember, remembered } from "./login-requests";
import { OtpLogin } from "./OtpLogin";
import { TextField } from "./ui";

type Mode = "login" | "signup" | "forgot" | "reset" | "account";
const titles = {
  login: "로그인", signup: "회원 가입", forgot: "비밀번호 찾기",
  reset: "새 비밀번호 정하기", account: "비밀번호 저장",
};

export function AuthForm({ api, mode, saved, expired, issuePath }: { api: Gateway; mode: Mode; saved?: () => void; expired?: () => void; issuePath?: string | null }) {
  const navigate = useNavigate();
  const locked = useRef(false);
  const [request,setRequest] = useState(() => (mode==="signup" || mode==="login") && api.requests ? remembered() : undefined);
  const emailField = useRef<HTMLInputElement>(null);
  const [email, setEmail] = useState("");
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [needsCode, setNeedsCode] = useState(false);
  const codeField = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState(() => mode === "login" && /error(_code)?=/.test(location.search + location.hash)
    // 옛 로그인 링크뿐 아니라 signUp 대체 경로의 가입 확인 링크도 만료되면 여기로 돌아온다.
    ? "메일 링크를 확인할 수 없어요. 가입 중이었다면 다시 가입해 확인 메일을 받고, 이미 가입했다면 비밀번호로 로그인해 주세요." : "");
  const [invalidField, setInvalidField] = useState("");
  const emailId = useId();
  const passwordId = useId();
  const confirmId = useId();
  const codeId = useId();
  const fieldError = (name: string) => invalidField === name && error ? error : undefined;
  const newPassword = ["signup", "reset", "account"].includes(mode);
  async function sendCode() {
    setMessage("");
    setError("");
    setInvalidField("");
    setNeedsCode(true);
    try {
      await api.reauthenticate();
      if (codeField.current) codeField.current.value = "";
      setMessage("본인 확인을 위해 메일로 보낸 번호를 적어 주세요.");
      codeField.current?.focus();
    } catch {
      setError("인증번호를 보내지 못했어요. 잠시 뒤 번호를 다시 받아 주세요.");
    }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const action = ((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value;
    if (locked.current) return;
    const fields = new FormData(form);
    const password = String(fields.get("password") ?? "");
    setMessage("");
    setError("");
    setInvalidField("");
    function invalid(name: string, text: string) {
      setInvalidField(name);
      setError(text);
      form.querySelector<HTMLInputElement>('[name="' + name + '"]')?.focus();
    }
    if (action !== "google" && emailField.current && !emailField.current.validity.valid) {
      invalid("email", "이메일 주소를 확인해 주세요.");
      return;
    }
    if (action !== "google" && mode === "login" && !password) {
      invalid("password", "비밀번호를 적어 주세요.");
      return;
    }
    if (action === "resend" && needsCode) {
      locked.current = true;
      setBusy(true);
      try { await sendCode(); }
      finally { locked.current = false; setBusy(false); }
      return;
    }
    if (newPassword && password.length < 8) {
      invalid("password", "비밀번호를 8자 이상으로 적어 주세요.");
      return;
    }
    if (newPassword && (/^(.)\1+$/.test(password) || /^(12345678(9(0)?)?|password|qwertyuiop)$/i.test(password))) {
      invalid("password", "쉽게 짐작할 수 있는 비밀번호예요. 다른 비밀번호를 적어 주세요.");
      return;
    }
    if (newPassword && password !== fields.get("confirm")) {
      invalid("confirm", "비밀번호를 두 칸에 똑같이 적어 주세요.");
      return;
    }
    locked.current = true;
    setBusy(true);
    try {
      if (action === "google") {
        await api.login();
      } else if (mode === "login") {
        await api.passwordLogin(email.trim(), password);
      } else if (mode === "signup") {
        const pending = await api.signup(email.trim(), password);
        if (pending) { remember(pending, issuePath); setRequest(pending); }
        else setMessage("이 메일 링크는 링크를 연 기기에서 로그인돼요.");
      } else if (mode === "forgot") {
        await api.requestReset(email.trim());
        setMessage("가입한 이메일이라면 비밀번호 재설정 메일을 받을 수 있어요. 스팸함도 확인해 주세요.");
      } else {
        if (needsCode) {
          const nonce = String(fields.get("nonce") ?? "").trim();
          if (!nonce) {
            invalid("nonce", "메일로 받은 번호를 적어 주세요.");
            return;
          }
          await api.updatePassword(password, nonce);
        } else await api.updatePassword(password);
        if (mode === "reset") navigate(issuePath ? "/login" : "/apps", {replace:true});
        else saved?.();
      }
      form.reset();
      setVisible(false);
    } catch (cause) {
      setVisible(false);
      const status = cause && typeof cause === "object" && "status" in cause ? cause.status : undefined;
      const code = cause && typeof cause === "object" && "code" in cause ? cause.code : undefined;
      if (mode === "account" && code === "reauthentication_needed" && !needsCode) {
        await sendCode();
        return;
      }
      if (needsCode && (code === "reauthentication_not_valid" || code === "otp_expired" || code === "reauthentication_needed")) {
        invalid("nonce", code === "otp_expired" ? "번호가 만료됐어요. 새 번호를 받아 주세요." : "번호를 다시 확인해 주세요. 시간이 지났다면 새 번호를 받아 주세요.");
        return;
      }
      if (newPassword && (code === "same_password" || code === "weak_password")) {
        invalid("password", code === "same_password" ? "이전과 다른 비밀번호를 적어 주세요." : "쉽게 짐작하기 어려운 비밀번호로 바꿔 주세요.");
        return;
      }
      if (mode === "reset" && (code === "session_expired" || code === "session_not_found" || code === "otp_expired" || status === 401)) {
        expired?.();
        return;
      }
      const offline = cause instanceof TypeError || status === 0;
      if (status === 429) setError("요청이 너무 많아요. 잠시 뒤 다시 시도해 주세요.");
      else if (offline) setError("인터넷 연결을 확인하고 다시 시도해 주세요.");
      else if (action === "google") setError("Google 로그인을 시작하지 못했어요. 잠시 뒤 다시 시도해 주세요.");
      else if (mode === "login") invalid("password", "이메일이나 비밀번호가 맞지 않아요");
      else setError(mode === "reset" ? "비밀번호를 저장하지 못했어요. 새 링크를 받아 다시 시도해 주세요."
        : newPassword ? "저장하지 못했어요. 다른 비밀번호로 다시 시도해 주세요."
        : "메일을 보내지 못했어요. 잠시 뒤 다시 시도해 주세요.");
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  if (request) return <LoginWaiting api={api} request={request} restart={()=>setRequest(undefined)}/>;
  // T184(시안 추천 A): 입력은 칸 안 이름표 입력칸. 칸 오류는 칸 테두리와 칸 아래 한 줄(role="alert")로, 문구와 초점 옮기기는 그대로
  return <form className="auth-form sp-form-stack" aria-busy={busy} noValidate onSubmit={submit}>
    {["login","signup","forgot"].includes(mode) && <TextField id={emailId} label="이메일 주소" name="email" inputRef={emailField} required
      type="email" autoComplete="email" value={displayText(email,"login-email")} onChange={setEmail}
      error={fieldError("email")} alertError />}
    {mode !== "forgot" && <>
      <TextField id={passwordId} label={newPassword ? "새 비밀번호" : "비밀번호"} name="password" required
        type={visible ? "text" : "password"} minLength={newPassword ? 8 : undefined} autoComplete={newPassword ? "new-password" : "current-password"}
        help={newPassword ? "8자 이상으로 적어 주세요. 생일이나 연속된 숫자는 쉽게 짐작할 수 있어요." : undefined}
        error={fieldError("password")} alertError
        end={<button type="button" className="sp-input-icon auth-toggle" aria-label={visible ? "비밀번호 숨기기" : "비밀번호 보기"}
          aria-pressed={visible} onClick={() => setVisible(!visible)}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/>
            <circle cx="12" cy="12" r="3"/>
            {visible && <path d="m3 3 18 18"/>}
          </svg>
        </button>} />
      {mode === "login" && <Link className="auth-forgot" to="/forgot-password">비밀번호 찾기</Link>}
      {newPassword && <TextField id={confirmId} label="비밀번호 확인" name="confirm" required type={visible ? "text" : "password"}
        autoComplete="new-password" error={fieldError("confirm")} alertError />}
    </>}
    {needsCode && <TextField id={codeId} label="메일 인증번호" name="nonce" inputRef={codeField} autoComplete="one-time-code" inputMode="numeric"
      error={fieldError("nonce")} alertError />}
    <button disabled={busy}>{busy ? "처리하는 중" : titles[mode]}</button>
    {needsCode && <button value="resend" className="secondary" disabled={busy}>번호 다시 받기</button>}
    {mode === "login" && import.meta.env.VITE_GOOGLE_LOGIN_ENABLED === "true" && <>
      <div className="auth-divider" role="separator" aria-label="또는">또는</div>
      <button className="secondary" value="google" formNoValidate disabled={busy}>Google로 로그인</button>
    </>}
    <p role="status">{message}</p>
    {!invalidField && error && <p role="alert">{error}</p>}
  </form>;
}

/** 비밀번호 양식을 여는 주소. 메일 코드가 기본이고 비밀번호는 고르는 사람만 쓴다(T190). */
export const passwordPath = { login: "/login?with=password", signup: "/signup?with=password" };

export function AuthPage({ api, mode, recovery = false, expired, issuePath, githubResume = false, resumed = false }: { api: Gateway; mode: Exclude<Mode,"account">; recovery?: boolean; expired?: () => void; issuePath?: string | null; githubResume?: boolean; resumed?: boolean }) {
  // B4 로그인 카드(T174): 판 하나에 왼쪽 소개 칸(양 + 두 줄), 오른쪽 제목과 입력. 휴대폰은 맨 위 한 줄(양 + 설명) 아래로 쌓는다.
  // T184: 판은 회원 화면과 같은 클레이(sp-clay). 입력칸·단추 단계는 clay.css 규칙을 그대로 받는다.
  // T190(2026-12-27 사용자 결정): 로그인·가입 모두 '이메일로 시작'(메일 6자리 코드)이 기본. 비밀번호는 아래 링크로 고른다.
  // 옛 메일 링크가 실패해 돌아오면 그 안내가 비밀번호 양식에 있으므로 비밀번호 양식을 연다.
  const { search, hash } = useLocation();
  const entry = mode === "login" || mode === "signup";
  // 메일 링크 오류는 Supabase가 브라우저 주소에 붙인다. AuthForm처럼 브라우저 주소를 본다.
  const linkFailed = mode === "login" && /error(_code)?=/.test(window.location.search + window.location.hash + search + hash);
  const withPassword = new URLSearchParams(search).get("with") === "password" || linkFailed;
  const codeFirst = entry && !withPassword;
  return <>
    <a className="skip" href="#main">본문으로 가기</a><PublicBar/>
    <main id="main" className={"public pub-page auth-page" + (mode === "login" ? " login-page" : "")}>
      <div className="auth-card sp-clay" style={sheepVars(sheepSize.authPc, sheepSize.authPhone)}>
        <section className="auth-intro">
          <Sheep fill/>
          <p className="auth-intro-title">내 앱, 지금도 괜찮을까요?</p>
          <p>앱이 어디서 막혔는지 쉽앤핑이 지켜보고 알려 드려요.</p>
        </section>
        <section className="auth-body">
          <h1 tabIndex={-1}>{mode === "login" ? "쉽앤핑 시작하기" : titles[mode]}</h1>
          {entry && <h2>{codeFirst ? "이메일로 시작" : mode === "login" ? "비밀번호로 로그인" : "비밀번호로 가입"}</h2>}
          {mode === "login" && issuePath && <p>알림에서 온 문제를 열려면 로그인해 주세요.</p>}
          {mode === "login" && !issuePath && githubResume && <p>GitHub 연결을 마치려면 로그인해 주세요.</p>}
          {mode === "login" && !issuePath && !githubResume && resumed && <p>로그인이 만료됐어요. 다시 로그인하면 보던 화면으로 돌아가요.</p>}
          {codeFirst ? <OtpLogin api={api}/>
            : mode === "reset" && !recovery ? <p role="alert">링크가 만료됐거나 이미 사용됐어요. 새 링크를 받아 주세요.</p>
            : <AuthForm key={mode} api={api} mode={mode} expired={expired} issuePath={issuePath}/>}
          {entry && (codeFirst
            ? <Link className="auth-forgot auth-switch" to={passwordPath[mode]}>{mode === "login" ? "비밀번호로 로그인" : "비밀번호로 가입"}</Link>
            : <Link className="auth-forgot auth-switch" to={"/" + mode}>이메일 코드로 시작</Link>)}
          {mode === "reset" && <p><Link to="/forgot-password">재설정 메일 다시 받기</Link></p>}
          <div className="auth-fine">
            <Link to={mode === "login" ? "/" : "/login"}>{mode === "login" ? "쉽앤핑 소개로 돌아가기" : "로그인으로 돌아가기"}</Link>
            {(mode === "login" || mode === "signup") && <a className="privacy-link" href="/privacy">개인정보처리방침</a>}
          </div>
        </section>
      </div>
    </main>
  </>;
}
