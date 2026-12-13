import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { collectionNote, jobReason } from "./ai-reasons";
import { evidenceLink, looksLikeCommand, stripBidi, type AiEvidence, type AiReportApi, type AiReportState } from "./ai-report-api";
import { AiSentPayload } from "./AiSentPayload";
import { Card, StatePill } from "./ui";
import "./styles/ai-report.css";

/*
 * 문제 화면의 AI 원인 보고서(ADR 2026-12-08 5·7.3). AI가 쓴 글은 믿지 않는 데이터라 React 글자로만 그린다:
 * 마크다운·HTML을 해석하지 않고, 글 안의 주소를 링크로 바꾸지 않는다. 링크는 evidenceLink가 서버 값으로 만든
 * 레포 파일 주소와 앱 안 경로뿐이다. 보고서가 없을 때는 이유만 알리고, 아래 요청문은 그대로 둔다.
 */

const working = ["queued", "collecting", "collected", "calling"];
/** 끝난(done) 조사에 보고서가 없는 것은 연결 끊기(unlink_ai_repo)가 보고서만 지운 때뿐이다. */
export const reportRemoved = "연결을 끊어 보고서를 지웠어요.";
const confidence = { high: "확신 높음", medium: "확신 보통", low: "확신 낮음" } as const;
const category = { fix: "고장 수리", change: "기능 변경" } as const;
export const aiCommandNotice = "AI가 쓴 명령이에요. 실행 전에 확인하세요.";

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

function Status({ state, app }: { state: AiReportState | null; app: string }) {
  const settings = "/apps/" + encodeURIComponent(app) + "/settings#ai-github";
  if (!state) return <>
    <p>이 문제에는 AI 조사가 없어요. GitHub 레포를 연결하면 다음 문제부터 AI가 관련 코드를 읽고 원인 보고서를 붙여 드려요.</p>
    <Link to={settings}>GitHub 레포 연결하기</Link>
  </>;
  if (working.includes(state.status)) return <p role="status"><StatePill state="wait">조사 중</StatePill> AI가 원인을 조사하는 중이에요. 보통 몇 분 안에 끝나요.</p>;
  const message = state.status === "done" ? reportRemoved : jobReason(state.reason);
  return <>
    <p>{message}</p>
    <p className="ai-muted">아래 요청문은 그대로 쓸 수 있어요. 코딩 AI에 붙여 넣어 원인을 찾아보세요.</p>
    {state.reason && ["github_auth", "github_forbidden", "github_config", "repo_mismatch", "uninstalled"].includes(state.reason) &&
      <Link to={settings}>GitHub 연결 확인하기</Link>}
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
export function AiReport({ api, app, incident, verdict }: { api: AiReportApi; app: string; incident: string; verdict?: Verdict }) {
  const [state, setState] = useState<AiReportState | null>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    setState(undefined); setFailed(false);
    api.report(incident).then(next => { if (active) setState(next); }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [api, incident]);
  const finished = state?.status === "done" && state.report ? { ...state, report: state.report } : null;
  const report = finished?.report;
  const pending = failed ? <p>AI 보고서를 불러오지 못했어요. 아래 요청문은 그대로 쓸 수 있어요.</p>
    : state === undefined ? <p role="status">AI 보고서를 확인하는 중</p>
    : <Status state={state} app={app} />;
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
        {verdict && <p className="ai-muted ai-verdict">쉽앤핑 판정: {verdict.title} (확신 {verdict.confidence})</p>}
        <p className="sp-note">AI가 쓴 글이에요. 틀릴 수 있으니 근거 줄과 보낸 내용을 보고 판단해 주세요. 글 속 주소는 링크로 만들지 않아요.</p>
        {finished.injection_suspected && <p className="sp-note is-bad" role="alert">
          코드·기록 안에 AI에게 지시하는 듯한 문장이 있었어요. 보고서가 그 문장에 끌려갔을 수 있으니 더 꼼꼼히 확인해 주세요.</p>}
        <section aria-label="원인 설명"><h3>원인 설명</h3><AiText value={report.cause} /></section>
        <section aria-label="근거"><h3>근거</h3><Evidence state={finished} /></section>
        <section aria-label="분류"><h3>{category[report.category]}로 본 이유</h3>
          {report.category_reason ? <AiText value={report.category_reason} /> : <p className="ai-muted">이유를 적지 않았어요.</p>}</section>
        {report.next_check && <section aria-label="확인할 것"><h3>사람이 확인할 것</h3><AiText value={report.next_check} /></section>}
        <p className="ai-muted">{finished.repo && <>레포 <span className="sp-mono">{finished.repo}</span> · </>}
          {report.model && <>모델 {stripBidi(report.model)} · </>}파일 {finished.files.filter(f => !f.excluded).length}개를 보냈어요</p>
        {finished.notes.length > 0 && <section aria-label="수집 한계" className="sp-note"><h3>수집 한계</h3>
          <ul>{finished.notes.map(code => <li key={code}>{collectionNote(code)}</li>)}</ul></section>}
        <AiSentPayload api={api} incident={incident} files={finished.files} kept={!!finished.payload_expires_at} />
      </>
  </Card>;
}
