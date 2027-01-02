import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { collectionNote, jobReason } from "./ai-reasons";
import { AiGroupNote } from "./AiGroupNote";
import { aiCategoryLabels, aiCommandNotice, aiInjectionWarning, evidenceLink, looksLikeCommand, stripBidi, type AiEvidence, type AiReportApi, type AiReportBody, type AiReportState, workingStatuses } from "./ai-report-api";
import { AiSentPayload } from "./AiSentPayload";
import { Card, StatePill } from "./ui";
import "./styles/ai-report.css";

/*
 * 문제 화면의 AI 원인 보고서(ADR 2026-12-08 5·7.3). AI가 쓴 글은 믿지 않는 데이터라 React 글자로만 그린다:
 * 마크다운·HTML을 해석하지 않고, 글 안의 주소를 링크로 바꾸지 않는다. 링크는 evidenceLink가 서버 값으로 만든
 * 레포 파일 주소와 앱 안 경로뿐이다. 보고서가 없을 때는 이유와 요청문이 있는 곳을 알리고, AI에게 이미 보냈으면 보낸 내용도 보여 준다.
 */

/** 끝난(done) 조사에 보고서가 없는 것은 연결 끊기(unlink_ai_repo)가 보고서만 지운 때뿐이다. */
export const reportRemoved = "연결을 끊어 보고서를 지웠어요.";
const confidence = { high: "확신 높음", medium: "확신 보통", low: "확신 낮음" } as const;
// AI의 category는 '코드를 고쳐야 하나'다(worker prompt.js). T114 4차에서 외부 지연에 '기능 변경'이 붙어 쉽앤핑 판정
// '외부 서비스 지연'과 부딪혔다(T134). 이름을 그 뜻대로 바꿔 외부 원인에도 맞게 읽히게 한다. unknown은 change로 저장되지만
// category_unsure로 구분해 '판단 어려움'으로 보인다. AI가 정하지 못한 것을 '코드 고장 아님'으로 단정하지 않는다(T135).
// 이름표와 명령 표시는 MCP와 같이 쓰려고 ai-report-api.ts에 둔다(T156 수정1).
const category = aiCategoryLabels;
export { aiCommandNotice };

/** AI 글 한 덩어리. 줄마다 그대로 그리고, 명령·주소처럼 보이는 줄에만 표시를 붙인다. */
export function AiText({ value, className = "" }: { value: string; className?: string }) {
  const lines = stripBidi(value).split(/\r?\n/);
  return <div className={"ai-text " + className}>
    {lines.map((line, n) => looksLikeCommand(line)
      ? <p key={n} className="ai-command"><code>{line}</code><small><span aria-hidden="true">⚠ </span>{aiCommandNotice}</small></p>
      : <p key={n}>{line}</p>)}
  </div>;
}

function lines(item: AiEvidence) {
  if (!item.line_start) return "";
  return " " + item.line_start + (item.line_end && item.line_end > item.line_start ? "–" + item.line_end : "") + "줄";
}

function Evidence({ state }: { state: AiReportState }) {
  const items = state.report?.evidence ?? [];
  if (!items.length) return <p>AI가 근거로 든 줄이 없어요. 아래 보낸 내용에서 직접 확인해 주세요.</p>;
  return <ul className="ai-evidence" aria-label="근거 파일과 줄">
    {items.map((item, n) => {
      const href = evidenceLink(state.repo, state.files, item);
      const label = stripBidi(item.file) + lines(item);
      return <li key={n}>
        {href ? <a className="sp-mono" href={href} target="_blank" rel="noreferrer noopener">{label}</a>
          : <span className="sp-mono">{label}</span>}
        {!href && <small> · {state.files.some(file => file.path === item.file && !file.excluded && file.source === "unknown")
          ? "읽은 버전을 알 수 없어 링크를 만들지 않았어요" : "보낸 파일 목록에 없어 링크를 만들지 않았어요"}</small>}
        {item.why && <AiText value={item.why} />}
      </li>;
    })}
  </ul>;
}

/**
 * 보고서가 없을 때 쓸 요청문이 화면 어디에 있나(T132). 웹 문제 상세는 '요청문 복사하기' 단추(열린 문제는 맨 위, 끝난 문제는 원인 아래),
 * 앱 모드 열린 문제는 맨 아래 복사 단추에 있다. 앱 모드의 끝난 문제는 복사 단추가 없어 요청문을 말하지 않는다.
 */
export type PromptPlace = "card" | "button" | null;
export function promptHint(place: PromptPlace) {
  if (place === "card") return "'요청문 복사하기' 단추로 복사해 코딩 AI에 붙여 넣어 원인을 찾아볼 수 있어요.";
  if (place === "button") return "맨 아래 요청문 복사 단추로 복사해 코딩 AI에 붙여 넣어 원인을 찾아볼 수 있어요.";
  return "";
}

/** 다시 부를 시각(한국 시간 시:분). 읽을 수 없는 값이면 '조금 뒤'. */
export function retryClock(at: string) {
  const time = new Date(at);
  return Number.isNaN(time.getTime()) ? "조금 뒤"
    : time.toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Seoul" });
}

function Status({ api, incident, state, app, prompt }: {
  api: AiReportApi; incident: string; state: AiReportState | null; app: string; prompt: PromptPlace;
}) {
  const settings = "/apps/" + encodeURIComponent(app) + "/settings#ai-github";
  if (!state) return <>
    <p>이 문제에는 AI 조사가 없어요. GitHub 레포를 연결하면 다음 문제부터 AI가 관련 코드를 읽고 원인 보고서를 붙여 드려요.</p>
    <Link to={settings}>GitHub 레포 연결하기</Link>
  </>;
  // 묶인 문제 안내는 조사 중·실패에도 보인다(T131 검수 nit). 건너뛴 조사에서는 숨긴다(AiGroupNote). 끝난 보고서는 AiReportDetails가 그린다.
  // T138: AI 서비스가 잠시 붐비거나 늦게 답해 다시 부를 시각을 기다리는 중이면 그 시각을 알린다(DB ai_report.retry_at).
  if (workingStatuses.includes(state.status)) return <>
    {state.retry_at
      ? <p role="status"><StatePill state="wait">잠시 뒤 다시 시도</StatePill> AI 서비스가 바빠 {retryClock(state.retry_at)}쯤 다시 물어볼게요.</p>
      : <p role="status"><StatePill state="wait">조사 중</StatePill> AI가 원인을 조사하는 중이에요. 보통 몇 분 안에 끝나요.</p>}
    <AiGroupNote incident={incident} state={state} />
  </>;
  const message = state.status === "done" ? reportRemoved : jobReason(state.reason);
  const hint = promptHint(prompt);
  // AI를 부른 뒤 실패(시간 초과 등)했으면 사본은 남아 있다(ai_end_job은 called_at이 없을 때만 지운다). 보낸 것을 보여 주는 약속은
  // 실패한 호출에도 지킨다(T114 찾은 문제 5). 보관 기간이 지나면 AiSentPayload가 목록만 보여 준다.
  const sent = state.status === "failed" && state.called_at != null;
  return <>
    <p>{message}</p>
    <AiGroupNote incident={incident} state={state} />
    {sent && <p className="ai-muted">AI에게 보내기는 했어요. 무엇을 보냈는지는 아래에서 볼 수 있어요.</p>}
    {hint && <p className="ai-muted">{hint}</p>}
    {state.reason && ["github_auth", "github_forbidden", "github_config", "repo_mismatch", "uninstalled"].includes(state.reason) &&
      <Link to={settings}>GitHub 연결 확인하기</Link>}
    {sent && <AiSentPayload api={api} incident={incident} files={state.files} kept={!!state.payload_expires_at} />}
  </>;
}

/** 쉽앤핑 규칙 판정(classifyIncident). AI 보고서가 없으면 원인 카드의 제목이 되고, 있으면 보조 줄로 내려간다. */
export type Verdict = { title: string; confidence: string; reasons: string[] };
function VerdictBody({ verdict }: { verdict: Verdict }) {
  return <>
    <p className="ai-muted">확신: {verdict.confidence}</p>
    <p className="ai-muted">근거</p>
    <ul>{verdict.reasons.map(reason => <li key={reason}>{reason}</li>)}</ul>
  </>;
}
/** AI 조사를 하지 않는 문제(앱 전체 기록 끊김)의 원인 카드. */
export function VerdictCard({ verdict }: { verdict: Verdict }) {
  return <Card aria-label="원인" className="ai-report" title={verdict.title}><VerdictBody verdict={verdict} /></Card>;
}

/*
 * 원인 카드 하나(T120 H3 안 A). 원인을 두 군데에 쓰지 않는다: AI 보고서가 있으면 "AI가 찾은 원인"이 제목이고
 * 쉽앤핑 판정은 보조 줄, 없으면 쉽앤핑 판정이 제목이고 AI 조사 상태는 그 아래 안내로 둔다.
 */
/** 끝난 보고서(본문이 있는 조사). */
export type FinishedReport = AiReportState & { report: AiReportBody };
/** 보고서 상태 읽기. 웹 원인 카드(AiReport)와 앱 모드 원인 카드가 같이 쓴다(T127 H1). */
/** api가 없으면(조사 기능 없음·아직 문제를 모름) 읽지 않는다. 앱 모드 상세는 캐릭터 표정에도 같은 상태를 쓴다(T163). */
export function useAiReport(api: AiReportApi | undefined, incident: string) {
  const [state, setState] = useState<AiReportState | null>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!api) return;
    let active = true;
    setState(undefined); setFailed(false);
    api.report(incident).then(next => { if (active) setState(next); }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [api, incident]);
  const finished: FinishedReport | null = state?.status === "done" && state.report ? { ...state, report: state.report } : null;
  return { state, failed, finished };
}
export const aiConfidence = (report: AiReportBody) => confidence[report.confidence];
export const aiCategory = (report: AiReportBody) => category[report.category];
/** 보고서가 아직 없을 때의 안내(불러오는 중·조사 없음·실패 이유). */
export function AiPending({ api, incident, state, failed, app, prompt }: {
  api: AiReportApi; incident: string; state: AiReportState | null | undefined; failed: boolean; app: string; prompt: PromptPlace;
}) {
  const hint = promptHint(prompt);
  return failed ? <p>AI 보고서를 불러오지 못했어요.{hint && " " + hint}</p>
    : state === undefined ? <p role="status">AI 보고서를 확인하는 중</p>
    : <Status api={api} incident={incident} state={state} app={app} prompt={prompt} />;
}
/** 보고서 요약 아래의 본문: 주의 문구, 원인 설명, 근거, 분류, 확인할 것, 보낸 내용. */
export function AiReportDetails({ api, incident, finished, fold = false }: {
  api: AiReportApi; incident: string; finished: FinishedReport; /** 웹: 분류 이유와 보낸 내용을 한 번 더 접어 한눈에 볼 양을 줄인다(V2-T18) */ fold?: boolean;
}) {
  const { report } = finished;
  const reason = <section aria-label="분류"><h3>분류 이유 · {category[report.category]}</h3>
    {report.category_reason ? <AiText value={report.category_reason} /> : <p className="ai-muted">이유를 적지 않았어요.</p>}</section>;
  const used = <p className="ai-muted">{finished.repo && <>레포 <span className="sp-mono">{finished.repo}</span> · </>}
    {report.model && <>모델 {stripBidi(report.model)} · </>}파일 {finished.files.filter(f => !f.excluded).length}개를 보냈어요</p>;
  const sent = <AiSentPayload api={api} incident={incident} files={finished.files} kept={!!finished.payload_expires_at} />;
  return <>
    <p className="sp-note">AI가 쓴 글이에요. 틀릴 수 있으니 근거 줄과 보낸 내용을 보고 판단해 주세요. 글 속 주소는 링크로 만들지 않아요.</p>
    <AiGroupNote incident={incident} state={finished} />
    {finished.injection_suspected && <p className="sp-note is-bad" role="alert">
      {aiInjectionWarning}</p>}
    <section aria-label="원인 설명"><h3>원인 설명</h3><AiText value={report.cause} /></section>
    <section aria-label="근거"><h3>근거</h3><Evidence state={finished} /></section>
    {!fold && reason}
    {report.next_check && <section aria-label="확인할 것"><h3>사람이 확인할 것</h3><AiText value={report.next_check} /></section>}
    {!fold && used}
    {finished.notes.length > 0 && <section aria-label="수집 한계" className="sp-note"><h3>수집 한계</h3>
      <ul>{finished.notes.map(code => <li key={code}>{collectionNote(code)}</li>)}</ul></section>}
    {fold ? <details className="ai-more"><summary>분류 이유와 AI에게 보낸 내용</summary>{reason}{used}{sent}</details> : sent}
  </>;
}

export function AiReport({ api, app, incident, verdict, read }: {
  api: AiReportApi; app: string; incident: string; verdict?: Verdict; /** 화면이 이미 읽은 상태. 주면 다시 읽지 않는다 */ read?: ReturnType<typeof useAiReport>;
}) {
  const own = useAiReport(read ? undefined : api, incident);
  const { state, failed, finished } = read ?? own;
  const report = finished?.report;
  // 웹 문제 상세는 열림·끝남 모두 요청문 복사 단추가 있다(WebIssue.tsx).
  const pending = <AiPending api={api} incident={incident} state={state} failed={failed} app={app} prompt="card" />;
  if (!finished || !report) return <Card aria-label="원인" className="ai-report" title={verdict?.title ?? "원인"}>
    {verdict && <VerdictBody verdict={verdict} />}
    {verdict ? <section aria-label="AI 조사" className="ai-pending"><h3>AI 조사</h3>{pending}</section> : pending}
  </Card>;
  return <Card aria-label="AI가 찾은 원인" className="ai-report">
      <>
        <header className="sp-card-head ai-report-head">
          <h2>AI가 찾은 원인</h2>
          <div className="ai-tags">
            <span className={"sp-pill " + (report.confidence === "high" ? "ok" : "wait")}>{confidence[report.confidence]}</span>
            <span className="sp-pill wait">{category[report.category]}</span>
          </div>
        </header>
        <p className="ai-summary">{stripBidi(report.summary) || "원인 요약 없음"}</p>
        {looksLikeCommand(stripBidi(report.summary)) && <p className="ai-command"><small><span aria-hidden="true">⚠ </span>{aiCommandNotice}</small></p>}
        {verdict && <p className="ai-muted ai-verdict">쉽앤핑 판정: {verdict.title} (확신 {verdict.confidence})</p>}
        <AiReportDetails api={api} incident={incident} finished={finished} fold />
      </>
  </Card>;
}
