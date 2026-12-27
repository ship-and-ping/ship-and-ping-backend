import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { Copy } from "./Connect";
import { EvidenceChips } from "./ChatEvidence";
import { chatHandoff } from "./chat-handoff";
import { aiCommandNotice, aiInjectionWarning, looksLikeCommand } from "./ai-report-api";
import {
  ChatRefused, capText, chatOffText, clearBusyText, deletedText, failureText, isCap, noticeText, notAllowedText,
  questionMax, refusalText, stageText, usageCap,
  type CapCode, type ChatAnswer, type ChatApi, type ChatLooked, type ChatMessage, type ChatQuestion, type ChatThread, type ChatUsage,
} from "./chat-api";
import { Sheep, type MascotFace } from "./Sheep";
import { Card, EmptyState, PageHead } from "./ui";
import "./styles/chat.css";

/**
 * AI 비서 대화창(B2, docs/adr/2026-12-27-ai-chat-stage-b.md).
 * 문제 화면에는 그 문제의 대화, /apps/:id/chat에는 앱 전체 대화를 연다(1.1).
 * chat_thread RPC가 없거나(B1 배포 전) 꺼져 있고 지난 대화도 없으면 아무것도 그리지 않는다(8.4, 9.1 순서 3).
 * 답은 SSE로 진행 단계만 받고 검사를 마친 답을 한 번에 받는다(6.2). AI가 쓴 글은 React 글자로만 그린다(5.4).
 */

type Stage = "sent" | "looking" | "thinking";
interface Pending { clientId: string; question: string; stage: Stage; lookups: ChatLooked[] }
/** 입력칸 자리 문구. cap이면 입력칸 대신 보이고, blocked(꺼짐·허용 목록 밖)이면 입력칸을 숨긴다. */
interface Notice { text: string; code: string }

const blockedCodes = new Set(["chat_off", "not_allowed"]);
const pollMs = 5000;
const pollLimitMs = 150000;

function failedAnswer(questionId: string | null, code: string, retryAfter: number | null = null, id?: string | null): ChatAnswer {
  return { id: id ?? "failed-" + (questionId ?? crypto.randomUUID()), role: "assistant", status: "failed", reason: code,
    question_id: questionId, created_at: null, expires_at: null, unknown: false, off_topic: false, injection_suspected: false,
    used_ai_report: false, sentences: [], evidence: [], looked: [], notices: [], retry_after_s: retryAfter };
}

/** 질문 행과 그 답 행을 짝으로 묶는다. 답 행의 question_id가 없으면 바로 앞 질문과 묶는다. */
function pairs(messages: ChatMessage[]) {
  const out: { question: ChatQuestion | null; answer: ChatAnswer | null }[] = [];
  for (const m of messages) {
    if (m.role === "user") { out.push({ question: m, answer: null }); continue; }
    const match = out.find(p => p.question && p.question.id === m.question_id && !p.answer)
      ?? (out.length && !out[out.length - 1].answer ? out[out.length - 1] : null);
    if (match) match.answer = m;
    else out.push({ question: null, answer: m });
  }
  return out;
}

export function Chat({ api, app, incident, face = "normal", issuePrompt, fallback = null, title = "AI 비서에게 묻기" }: {
  api: ChatApi; app: string; incident: string | null;
  /** 답을 기다리지 않을 때의 양 표정. 문제 화면은 문제 상태로 정한 표정을 넘긴다(6.2). */
  face?: MascotFace;
  /** 문제 대화면 그 문제의 원인 요청문 전체(넘기기 글 4번, 7.1). */
  issuePrompt?: string | null;
  /** 대화창을 숨길 때 대신 그릴 것. 앱 전체 대화 화면이 쓴다. */
  fallback?: ReactNode;
  title?: string;
}) {
  const [thread, setThread] = useState<ChatThread | null>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [waitFor, setWaitFor] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const mounted = useRef(true);
  const abort = useRef<AbortController | null>(null);
  const field = useId(), countId = useId(), headingId = useId();
  const load = useCallback(async () => {
    try {
      const next = await api.thread(app, incident);
      if (!mounted.current) return null;
      setThread(next);
      setLoadFailed(false);
      return next;
    } catch {
      if (mounted.current) setLoadFailed(true);
      return null;
    }
  }, [api, app, incident]);
  useEffect(() => {
    mounted.current = true;
    void load();
    return () => { mounted.current = false; abort.current?.abort(); };
  }, [load]);
  // 같은 질문이 답을 쓰는 중이라 409 busy를 받으면 5초마다 다시 읽어 그 답이 끝나면 그린다(8.2). 잠금 2분이 지나면 서버가 끊김으로 바꾼다.
  useEffect(() => {
    if (!waitFor) return;
    const started = Date.now();
    const timer = window.setInterval(async () => {
      const next = await load();
      const row = next?.messages.find(m => m.id === waitFor);
      if ((row && row.role === "assistant" && row.status !== "answering") || Date.now() - started > pollLimitMs) {
        setWaitFor(null);
        setNotice(null);
      }
    }, pollMs);
    return () => window.clearInterval(timer);
  }, [waitFor, load]);

  function append(question: string, questionId: string | null, threadId: string | null, answer: ChatAnswer, usage: ChatUsage | null) {
    setThread(current => {
      if (!current) return current;
      // 화면에서 친 원래 글이다. 서버가 가린 질문(chat_thread)을 받기 전까지 넘기기 글에 쓰지 않는다(ADR 7.1).
      const asked: ChatQuestion = { id: questionId ?? "asked-" + answer.id, role: "user", question, created_at: null, expires_at: null, local: true };
      // 실패로 끝나면 질문 수를 돌려주므로(4.3) 남은 수는 그대로다. 답에 사용량이 없을 때만 화면에서 하나 올린다.
      const counted = answer.status === "done" ? 1 : 0;
      const next = usage ?? { ...current.usage, today_used: current.usage.today_used + counted,
        month_used: current.usage.month_used + counted, thread_used: current.usage.thread_used + counted };
      return { ...current, thread_id: current.thread_id ?? threadId, messages: [...current.messages, asked, answer], usage: next };
    });
  }

  /** 방금 물은 질문 행을 서버가 저장한(가린) 질문으로 바꾼다. 읽지 못하면 원래 글을 둔 채 넘기기 단추만 숨긴다. */
  async function savedQuestion(questionId: string) {
    try {
      const next = await api.thread(app, incident);
      const saved = next?.messages.find(m => m.role === "user" && m.id === questionId);
      if (!mounted.current || !saved) return;
      setThread(current => current && { ...current, messages: current.messages.map(m => m.role === "user" && m.id === questionId ? saved : m) });
    } catch { /* 다시 열면 chat_thread의 가린 질문으로 그린다 */ }
  }

  async function send(question: string) {
    const clean = question.trim();
    if (!clean || clean.length > questionMax || pending) return;
    // 질문마다 새 값을 만든다. 다시 물어보기도 새 값이다(6.3). 같은 값의 재전송은 서버가 기존 상태로 답한다(8.2).
    const clientId = crypto.randomUUID();
    const controller = new AbortController();
    abort.current = controller;
    setNotice(null);
    setConfirmClear(false);
    setPending({ clientId, question: clean, stage: "sent", lookups: [] });
    let questionId: string | null = null, messageId: string | null = null, threadId: string | null = null, started = false;
    try {
      const finished = await api.ask({ app_id: app, incident_id: incident, question: clean, client_id: clientId }, event => {
        if (!mounted.current) return;
        if (event.type === "start") {
          started = true;
          ({ question_id: questionId, message_id: messageId, thread_id: threadId } = event);
          setDraft("");
        } else if (event.type === "stage") {
          setPending(p => p && { ...p, stage: event.stage, lookups: event.stage === "looking" ? event.lookups : p.lookups });
        } else if (event.type === "answer") {
          append(clean, questionId, threadId, event.message, event.usage);
          if (questionId) void savedQuestion(questionId);
        } else {
          append(clean, questionId, threadId, failedAnswer(questionId, event.code, event.retry_after_s, event.message_id ?? messageId), null);
        }
      }, controller.signal);
      // 답이나 오류 없이 연결이 닫혔다. 서버의 답 행은 잠금이 지나면 끊김으로 바뀐다(6.3).
      if (!finished && mounted.current) append(clean, questionId, threadId, failedAnswer(questionId, "interrupted", null, messageId), null);
    } catch (cause) {
      if (!mounted.current || controller.signal.aborted) return;
      if (cause instanceof ChatRefused) {
        if (cause.code === "busy" && cause.message_id) setWaitFor(cause.message_id);
        setNotice({ text: refusalText(cause, thread?.usage), code: cause.code });
        if (cause.code === "unauthorized" || cause.code === "not_found") void load();
      } else if (started) {
        append(clean, questionId, threadId, failedAnswer(questionId, "interrupted", null, messageId), null);
      } else {
        setNotice({ text: "질문을 보내지 못했어요. 인터넷 연결을 확인하고 다시 물어봐 주세요.", code: "network" });
      }
    } finally {
      if (mounted.current) setPending(null);
    }
  }

  async function clear() {
    if (!thread?.thread_id) return;
    setClearing(true);
    try {
      const result = await api.clear(thread.thread_id);
      if (!mounted.current) return;
      if (result.error === "busy") setNotice({ text: clearBusyText, code: "busy" });
      else { setNotice(null); await load(); }
    } catch {
      if (mounted.current) setNotice({ text: "대화를 지우지 못했어요. 잠시 뒤 다시 해 주세요.", code: "clear" });
    } finally {
      if (mounted.current) { setClearing(false); setConfirmClear(false); }
    }
  }

  if (thread === undefined && !loadFailed) return null;
  if (loadFailed && !thread) {
    return <Card className="chat sp-clay" aria-label={title}>
      <p className="chat-load-error" role="alert">대화를 불러오지 못했어요.
        <button type="button" className="secondary" onClick={() => void load()}>다시 불러오기</button></p>
    </Card>;
  }
  if (!thread || (!thread.enabled && !thread.messages.length)) return <>{fallback}</>;

  const usage = thread.usage;
  const blocked = !thread.enabled ? { text: chatOffText, code: "chat_off" } : notice && blockedCodes.has(notice.code) ? notice : null;
  const cap: CapCode | null = notice && isCap(notice.code) ? notice.code : usageCap(usage);
  const rows = pairs(thread.messages);
  const asking = Boolean(pending);
  const length = draft.trim().length;
  const over = length > questionMax;
  const left = (limit: number, used: number) => Math.max(0, limit - used);
  function keyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    // Enter로 보내고 Shift+Enter로 줄을 바꾼다. 한글 조합 중의 Enter는 글자를 끝내는 것이라 보내지 않는다.
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send(draft);
    }
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    void send(draft);
  }
  const restart = thread.thread_id && rows.length > 0 && !asking && (confirmClear
    ? <span className="chat-confirm" role="group" aria-label="대화 지우기 확인">
        <span>이 대화의 질문과 답을 모두 지워요.</span>
        <button type="button" className="secondary" disabled={clearing} onClick={() => void clear()}>지우고 새로 시작</button>
        <button type="button" className="sp-textbtn" disabled={clearing} onClick={() => setConfirmClear(false)}>취소</button>
      </span>
    : <button type="button" className="sp-textbtn" onClick={() => setConfirmClear(true)}>새로 시작하기</button>);

  return <section className="sp-card chat sp-clay" aria-labelledby={headingId} aria-busy={asking}>
    <header className="chat-head">
      <span className="chat-sheep"><Sheep face={asking ? "look" : face} /></span>
      <div className="chat-head-text">
        <h2 id={headingId}>{title}</h2>
        <small>기록을 근거로 답해요. 오늘 남은 질문 {left(usage.today_limit, usage.today_used)}개 · 이 대화 {left(usage.thread_limit, usage.thread_used)}개</small>
      </div>
      {restart}
    </header>
    {rows.length > 0 && <ol className="chat-log" aria-label="주고받은 대화">
      {rows.map(({ question, answer }, n) => <li key={(question?.id ?? "") + "/" + (answer?.id ?? n)} className="chat-turn">
        {question && <p className="chat-question"><span className="sp-vh">내 질문: </span>{question.question}</p>}
        {answer && <Answer api={api} app={app} answer={answer} question={question && !question.local ? question.question : null} usage={usage} issuePrompt={issuePrompt}
          retry={question && answer.status === "failed" && !asking && !blocked && !cap ? () => void send(question.question) : undefined} />}
      </li>)}
    </ol>}
    {pending && <div className="chat-turn is-pending">
      <p className="chat-question"><span className="sp-vh">내 질문: </span>{pending.question}</p>
      <p className="chat-stage" role="status"><span className="chat-dots" aria-hidden="true"><i /><i /><i /></span>{stageText(pending.stage, pending.lookups)}</p>
    </div>}
    {!rows.length && !pending && !blocked && <p className="chat-empty">
      {incident ? "이 문제의 기록을 근거로 답해요. 예: 언제부터 실패했어? 지금도 나?" : "이 앱의 기록을 근거로 답해요. 예: 요즘 왜 느려? 지난주보다 나빠?"}</p>}
    {notice && !blockedCodes.has(notice.code) && !isCap(notice.code) && <p className="chat-notice sp-note" role="alert">{notice.text}</p>}
    {blocked ? <p className="chat-notice sp-note is-off" role="status">{blocked.code === "not_allowed" ? notAllowedText : chatOffText}</p>
      : cap ? <div className="chat-notice sp-note is-cap" role="status"><p>{capText(cap, usage)}</p>
          {cap === "thread_cap" && thread.thread_id && !confirmClear && <button type="button" className="secondary" onClick={() => setConfirmClear(true)}>새로 시작하기</button>}</div>
      : <form className="chat-compose" onSubmit={submit}>
          <label className="sp-vh" htmlFor={field}>AI 비서에게 질문</label>
          <textarea id={field} rows={2} value={draft} disabled={asking} aria-describedby={countId} aria-invalid={over || undefined}
            placeholder={incident ? "예: 이 문제 원인이 뭐래?" : "예: 요즘 왜 느려?"}
            onChange={e => setDraft(e.target.value)} onKeyDown={keyDown} />
          <div className="chat-compose-foot">
            <small id={countId} className={over ? "is-over" : undefined}>{over ? (length - questionMax) + "자 넘었어요" : questionMax - length + "자 남음"}</small>
            <button type="submit" disabled={asking || !length || over} data-state={asking ? "busy" : undefined}>{asking ? "답 찾는 중" : "물어보기"}</button>
          </div>
        </form>}
  </section>;
}

function Answer({ api, app, answer, question, usage, issuePrompt, retry }: {
  api: ChatApi; app: string; answer: ChatAnswer;
  /** 서버가 저장한(가린) 질문. 아직 받지 못했으면 null이고 넘기기 단추를 그리지 않는다. */
  question: string | null;
  usage: ChatUsage; issuePrompt?: string | null; retry?: () => void;
}) {
  if (answer.status === "deleted") return <p className="chat-answer is-gone">{deletedText}</p>;
  if (answer.status === "answering") return <p className="chat-answer is-gone" role="status">답을 쓰고 있어요. 잠시 뒤 다시 열면 보여요.</p>;
  if (answer.status === "failed") {
    return <div className="chat-answer is-failed">
      <p role="alert">{failureText(answer.reason, answer.retry_after_s, usage)}</p>
      {retry && <button type="button" className="secondary" onClick={retry}>다시 물어보기</button>}
    </div>;
  }
  return <div className="chat-answer">
    {answer.injection_suspected && <p className="chat-warn" role="note">{aiInjectionWarning}</p>}
    {answer.sentences.map((s, n) => {
      const unverified = s.kind === "fact" && !s.verified;
      return <p key={n} className={"chat-sentence is-" + s.kind + (unverified ? " is-unverified" : "")}>
        {s.kind === "guess" && <span className="chat-tag">추측</span>}
        {unverified && <span className="chat-tag is-warn">확인 안 된 말</span>}
        <span className="chat-text">{s.text}</span>
        {!unverified && <EvidenceChips app={app} refs={s.refs} evidence={answer.evidence} />}
        {looksLikeCommand(s.text) && <small className="chat-command"><span aria-hidden="true">⚠ </span>{aiCommandNotice}</small>}
      </p>;
    })}
    {answer.notices.map(n => <p key={n} className="chat-meta">{noticeText[n]}</p>)}
    {answer.unknown && answer.looked.length > 0 && <p className="chat-meta">본 기록: {answer.looked.map(l => l.label).join(", ")}</p>}
    {!answer.off_topic && <div className="chat-actions">
      {question !== null && <Copy compact variant="text" title="내 코딩 AI에게 넘기기" label={"내 코딩 AI에게 넘기기: " + question}
        text={chatHandoff(question, answer, issuePrompt)} />}
      <SentPayload api={api} message={answer.id} />
    </div>}
  </div>;
}

/** "AI에게 보낸 내용 보기"(chat_sent). 펼칠 때 한 번 읽는다. 보관 14일이 지나면 null이다. */
function SentPayload({ api, message }: { api: ChatApi; message: string }) {
  const [state, setState] = useState<"idle" | "loading" | "none" | "failed" | string>("idle");
  async function open() {
    if (state !== "idle" && state !== "failed") return;
    setState("loading");
    try {
      const sent = await api.sent(message);
      setState(sent ? sent.body : "none");
    } catch {
      setState("failed");
    }
  }
  return <details className="chat-sent" onToggle={e => { if ((e.target as HTMLDetailsElement).open) void open(); }}>
    <summary>AI에게 보낸 내용 보기</summary>
    {state === "loading" ? <p role="status">불러오는 중이에요.</p>
      : state === "none" ? <p>보관 기간(14일)이 지나 지웠어요.</p>
      : state === "failed" ? <p role="alert">불러오지 못했어요. 다시 펼쳐 주세요.</p>
      : state !== "idle" && <pre tabIndex={0}>{state}</pre>}
  </details>;
}

/** 앱 전체 대화 화면(/apps/:id/chat). 대화창이 숨으면 준비 중 안내를 보인다. */
export function ChatPage({ api }: { api?: ChatApi }) {
  const { id = "" } = useParams();
  const base = "/apps/" + encodeURIComponent(id);
  const unavailable = <Card><EmptyState icon="wait" title="AI 비서는 아직 준비 중이에요"
    detail="그래프와 원인 보고서는 그대로 볼 수 있어요." action={<Link to={base}>앱 개요로 가기</Link>} /></Card>;
  return <div className="sp-page chat-page">
    <PageHead title="AI 비서" trail={[["AI 비서"]]} />
    {api ? <Chat key={id} api={api} app={id} incident={null} title="이 앱에 대해 묻기" fallback={unavailable} /> : unavailable}
  </div>;
}

/** 앱 개요의 앱 전체 대화 입구. 대화창을 쓸 수 있을 때만 보인다. */
export function ChatEntry({ api, app }: { api?: ChatApi; app: string }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    let live = true;
    api?.thread(app, null).then(t => { if (live) setShown(Boolean(t && (t.enabled || t.messages.length))); }, () => undefined);
    return () => { live = false; };
  }, [api, app]);
  if (!shown) return null;
  return <Link className="sp-card chat-entry" to={"/apps/" + encodeURIComponent(app) + "/chat"}>
    <strong>AI 비서에게 묻기</strong>
    <small>"요즘 왜 느려?"처럼 물으면 이 앱의 기록을 근거로 답해요.</small>
  </Link>;
}
