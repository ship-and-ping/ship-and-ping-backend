import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { Gateway } from "./data";
import { TextField } from "./ui";

/** 코드 다시 받기 대기 시간. Worker·DB가 주소마다 1분에 한 통만 보낸다(issue_login_code). */
export const resendSeconds = 60;
/** 한 코드에 틀릴 수 있는 횟수. DB가 다섯 번째 틀림부터 그 코드를 막는다. */
export const codeAttempts = 5;
/** 새 주소와 이미 가입한 주소에 똑같이 보여 가입 여부를 드러내지 않는다(기능명세서 S1). */
export const codeSentText = "적은 주소로 6자리 코드를 보냈어요. 10분 안에 아래 칸에 적어 주세요. 메일이 보이지 않으면 스팸함도 확인해 주세요.";

/** 코드는 맞았지만 계정을 준비하지 못한 경우. 틀림으로 세지 않고 같은 코드로 다시 하게 한다. */
export const retrySameCodeText = "코드는 맞았어요. 계정을 준비하지 못했으니 잠시 뒤 같은 코드로 다시 확인해 주세요.";
/** 코드는 맞았지만 로그인을 마치지 못했고 그 코드는 다시 쓸 수 없는 경우. */
export const retryNewCodeText = "코드는 맞았지만 로그인을 마치지 못했어요. 잠시 뒤 코드 다시 받기로 새 코드를 받아 주세요.";

function statusOf(cause: unknown) {
  return cause && typeof cause === "object" && "status" in cause ? cause.status : undefined;
}
function reasonOf(cause: unknown) {
  return cause && typeof cause === "object" && "reason" in cause ? cause.reason : undefined;
}
function offline(cause: unknown) {
  return cause instanceof TypeError || statusOf(cause) === 0;
}

/**
 * T190 이메일로 시작: 메일 칸 하나 → 코드 받기 → 같은 화면에 6자리 → 확인하면 로그인. 처음 오는 주소면 가입이다.
 * 숫자를 이 화면에 직접 적으므로 PC 확인 숫자(T32)는 필요 없다. 앱 모드와 일반 웹이 같은 양식을 쓴다.
 */
export function OtpLogin({api}: {api: Pick<Gateway,"requestLoginCode" | "verifyLoginCode">}) {
  const [address,setAddress] = useState("");
  const [code,setCode] = useState("");
  const [sent,setSent] = useState(false);
  const [busy,setBusy] = useState(false);
  const [status,setStatus] = useState("");
  const [error,setError] = useState("");
  const [errorField,setErrorField] = useState<"mail" | "code" | "">("");
  const [mistakes,setMistakes] = useState(0);
  const [resendAt,setResendAt] = useState(0);
  const [now,setNow] = useState(() => Date.now());
  const locked = useRef(false);
  const mailField = useRef<HTMLInputElement>(null);
  const codeField = useRef<HTMLInputElement>(null);
  const id = useId();
  const wait = Math.max(0, Math.ceil((resendAt - now) / 1000));
  useEffect(() => {
    if (resendAt <= Date.now()) return;
    const timer = setInterval(() => {
      const at = Date.now();
      setNow(at);
      if (at >= resendAt) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [resendAt]);

  function fail(field: "mail" | "code" | "", text: string) {
    setErrorField(field);
    setError(text);
    (field === "mail" ? mailField : codeField).current?.focus();
  }
  async function run(task: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError("");
    setErrorField("");
    try { await task(); }
    finally { locked.current = false; setBusy(false); }
  }
  function send() {
    return run(async () => {
      try {
        await api.requestLoginCode(address.trim());
      } catch (cause) {
        if (statusOf(cause) === 429) fail("", "요청이 너무 많아요. 잠시 뒤 다시 받아 주세요.");
        else if (offline(cause)) fail("", "인터넷 연결을 확인하고 다시 시도해 주세요.");
        else fail("", "코드를 보내지 못했어요. 잠시 뒤 다시 받아 주세요.");
        return;
      }
      const sentAt = Date.now();
      setSent(true);
      setCode("");
      setMistakes(0);
      setResendAt(sentAt + resendSeconds * 1000);
      setNow(sentAt);
      setStatus(codeSentText);
      requestAnimationFrame(() => codeField.current?.focus());
    });
  }
  function verify(value: string) {
    return run(async () => {
      try {
        await api.verifyLoginCode(address.trim(), value);
      } catch (cause) {
        const answer = statusOf(cause);
        if (answer === 429) fail("code", "시도가 너무 많아요. 잠시 뒤 다시 시도해 주세요.");
        else if (offline(cause)) fail("code", "인터넷 연결을 확인하고 다시 시도해 주세요.");
        else if (answer === 503 && reasonOf(cause) === "retry same code") fail("code", retrySameCodeText);
        else if (answer === 503 && reasonOf(cause) === "request a new code") {
          setCode("");
          fail("code", retryNewCodeText);
        }
        else if (typeof answer === "number" && answer >= 500) fail("code", "지금은 코드를 확인하지 못했어요. 잠시 뒤 다시 시도해 주세요.");
        else {
          const next = mistakes + 1;
          setMistakes(next);
          setCode("");
          fail("code", next >= codeAttempts
            ? "다섯 번 틀렸어요. 코드 다시 받기를 눌러 새 코드를 받아 주세요."
            : `코드가 맞지 않거나 10분이 지났어요. ${codeAttempts - next}번 더 틀리면 새 코드를 받아야 해요.`);
        }
      }
    });
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked.current) return;
    if (!sent) {
      if (!address.trim() || (mailField.current && !mailField.current.validity.valid)) {
        fail("mail", "이메일 주소를 확인해 주세요.");
        return;
      }
      void send();
      return;
    }
    if (mistakes >= codeAttempts) {
      fail("code", "다섯 번 틀렸어요. 코드 다시 받기를 눌러 새 코드를 받아 주세요.");
      return;
    }
    if (code.length !== 6) {
      fail("code", "메일로 받은 숫자 6자리를 적어 주세요.");
      return;
    }
    void verify(code);
  }
  // 붙여 넣기·자동 채우기: 숫자만 남기고, 한 번에 6자리가 들어오면 바로 확인한다. 한 자리씩 칠 때는 확인 단추를 누른다.
  function typeCode(value: string) {
    const digits = value.replace(/\D/g, "").slice(0, 6);
    const filled = digits.length === 6 && digits.length - code.length > 1;
    setCode(digits);
    if (filled && mistakes < codeAttempts && !locked.current) void verify(digits);
  }
  function changeAddress() {
    setSent(false);
    setCode("");
    setStatus("");
    setError("");
    setErrorField("");
    setMistakes(0);
    requestAnimationFrame(() => mailField.current?.focus());
  }
  // T184: 칸 안 이름표 입력칸. 강조 단추는 이 양식의 제출 하나, 다시 받기·주소 바꾸기는 보조
  return <form onSubmit={submit} className="otp-login sp-form-stack" aria-busy={busy} noValidate>
    <p>메일로 받은 숫자 6자리만 적으면 돼요. 처음이면 가입되고, 이미 가입했다면 로그인돼요.</p>
    <TextField id={id + "-mail"} label="이메일 주소" name="email" type="email" autoComplete="email" inputMode="email" required
      inputRef={mailField} readOnly={sent} value={address} onChange={setAddress}
      error={errorField === "mail" ? error : undefined} alertError/>
    {sent && <>
      <p role="status">{status}</p>
      <TextField id={id + "-code"} label="6자리 코드" name="code" inputRef={codeField} type="text" inputMode="numeric"
        autoComplete="one-time-code" required pattern="[0-9]{6}" value={code} onChange={typeCode}
        help={mistakes > 0 && mistakes < codeAttempts && errorField !== "code" ? `틀린 횟수 ${mistakes}/${codeAttempts}` : undefined}
        error={errorField === "code" ? error : undefined} alertError/>
    </>}
    <button disabled={busy || (sent && mistakes >= codeAttempts)}>{busy ? "처리하는 중" : sent ? "확인하고 시작" : "코드 받기"}</button>
    {sent && <button type="button" className="secondary" disabled={busy || wait > 0} onClick={() => void send()}>
      {wait > 0 ? `${wait}초 뒤 다시 받을 수 있어요` : "코드 다시 받기"}</button>}
    {sent && <button type="button" className="secondary" disabled={busy} onClick={changeAddress}>주소 바꾸기</button>}
    {!errorField && error && <p role="alert">{error}</p>}
  </form>;
}
