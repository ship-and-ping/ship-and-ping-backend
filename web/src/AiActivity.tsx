import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { jobReason } from "./ai-reasons";
import type { AiActivityRow, AiReportApi } from "./ai-report-api";
import type { AiUsage, GithubConnection } from "./github-api";
import { when } from "./incident-view";
import { Card, EmptyState, PageHead } from "./ui";
import { useToast } from "./Toast";
import "./styles/ai-report.css";

/*
 * AI 활동 기록(명세 'AI 활동 기록', ADR 9 ai_activity). 쉽앤핑이 이 앱에서 AI로 한 일을 최근 것부터 보여 주고,
 * 기존 set_ai_enabled RPC로 바로 끈다. detail에는 경로·개수만 있고 코드·토큰은 없다.
 */

const pageSize = 50;
const strings = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

function describe(row: AiActivityRow): { title: string; detail?: string } {
  const d = row.detail;
  switch (row.action) {
    case "repo_linked": return { title: "레포를 연결했어요", detail: typeof d.repo === "string" ? d.repo : undefined };
    case "repo_unlinked": return { title: "레포 연결을 끊었어요" };
    case "paused": return { title: "AI 조사를 껐어요" };
    case "resumed": return { title: "AI 조사를 다시 켰어요" };
    case "files_read": {
      const paths = strings(d.paths), count = typeof d.count === "number" ? d.count : paths.length;
      return { title: "파일 " + count + "개를 읽었어요", detail: paths.join(", ") || undefined };
    }
    case "ai_called": return { title: "가린 내용을 AI에게 보냈어요" };
    case "report_saved": return { title: "원인 보고서를 붙였어요" };
    case "job_failed": return { title: "조사를 마치지 못했어요", detail: typeof d.reason === "string" ? jobReason(d.reason) : undefined };
    case "payload_deleted": return { title: "보낸 내용 사본을 지웠어요",
      detail: d.reason === "expired" ? "보관 기간이 지났어요" : d.reason === "unlinked" ? "연결을 끊었어요"
        : typeof d.reason === "string" ? "조사를 마치지 못해 지웠어요" : undefined };
    default: return { title: "기록 " + row.action };
  }
}

export function AiActivity({ api, app }: { api: AiReportApi; app: string }) {
  const showToast = useToast();
  const [rows, setRows] = useState<AiActivityRow[]>();
  const [more, setMore] = useState(false);
  const [error, setError] = useState("");
  const [link, setLink] = useState<GithubConnection>();
  const [linkFailed, setLinkFailed] = useState(false);
  const [usage, setUsage] = useState<AiUsage>();
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  const [linkRevision, refreshLink] = useState(0);
  const locked = useRef(false);
  const base = "/apps/" + encodeURIComponent(app);
  useEffect(() => {
    let active = true;
    api.activity(app).then(next => { if (active) { setRows(next); setMore(next.length >= pageSize); } })
      .catch(() => { if (active) setError("활동 기록을 불러오지 못했어요. 새로고침해 주세요."); });
    api.usage().then(next => { if (active) setUsage(next); }).catch(() => { /* 남은 횟수는 없어도 된다 */ });
    return () => { active = false; };
  }, [api, app, revision]);
  useEffect(() => {
    let active = true;
    setLinkFailed(false);
    api.connection(app).then(next => { if (active) setLink(next); })
      .catch(() => { if (active) { setLink(undefined); setLinkFailed(true); } });
    return () => { active = false; };
  }, [api, app, revision, linkRevision]);

  async function older() {
    const last = rows?.at(-1);
    if (!last || locked.current) return;
    locked.current = true; setBusy(true);
    try {
      const next = await api.activity(app, last.at);
      setRows(current => [...(current ?? []), ...next]);
      setMore(next.length >= pageSize);
    } catch { setError("이전 기록을 불러오지 못했어요. 다시 시도해 주세요."); }
    finally { locked.current = false; setBusy(false); }
  }
  async function toggle(enabled: boolean) {
    if (locked.current) return;
    locked.current = true; setBusy(true); setError("");
    try {
      await api.setEnabled(app, enabled);
      showToast({ kind: "success", title: enabled ? "AI 조사를 다시 켰어요." : "AI 조사를 껐어요.",
        detail: enabled ? undefined : "새 문제부터 코드를 읽거나 AI에게 보내지 않아요." });
      refresh(n => n + 1);
    } catch { setError("바꾸지 못했어요. 다시 시도해 주세요."); }
    finally { locked.current = false; setBusy(false); }
  }
  const chosen = link?.chosen;
  return <div className="sp-page narrow ai-activity">
    <PageHead title="AI 활동 기록" trail={[["앱 설정", base + "/settings"], ["AI 활동 기록"]]} />
    <Card title="AI 조사 상태">
      {linkFailed ? <>
        <p role="alert">연결 상태를 불러오지 못했어요. 끄기·켜기는 상태를 확인한 뒤에 할 수 있어요.</p>
        <button type="button" className="secondary" onClick={() => refreshLink(n => n + 1)}>연결 상태 다시 확인</button>
      </> : !link ? <p role="status">연결 상태를 확인하는 중</p> : !chosen ? <>
        <p>이 앱에는 연결한 레포가 없어 AI가 코드를 읽지 않아요.</p>
        <Link to={base + "/settings#ai-github"}>GitHub 레포 연결하기</Link>
      </> : <>
        <p><span className="sp-mono">{chosen.full_name}</span> · {chosen.enabled ? "AI 조사 켜짐" : "AI 조사 꺼짐"}</p>
        {chosen.enabled ? <>
          <p>끄면 바로 다음 문제부터 코드를 읽거나 AI에게 보내지 않아요. 이미 붙은 보고서는 그대로 남아요.</p>
          <button type="button" className="danger" disabled={busy} onClick={() => void toggle(false)}>AI 조사 지금 끄기</button>
        </> : <button type="button" className="secondary" disabled={busy} onClick={() => void toggle(true)}>AI 조사 다시 켜기</button>}
      </>}
      {usage && <p className="ai-muted">무료 체험 {usage.trial_left}회 남았어요(전체 {usage.trial_limit}회) · 오늘 {usage.today_used}회 조사 · 진행 중인 조사도 1회로 세고, 보고서를 만들지 못하면 돌려드려요</p>}
    </Card>
    {error && <p className="sp-note is-bad" role="alert">{error}</p>}
    <Card title="최근 활동" sub="코드 내용은 남기지 않고 파일 경로와 개수만 적어요.">
      {rows === undefined ? !error && <p role="status">활동 기록을 불러오는 중이에요.</p>
        : !rows.length ? <EmptyState title="아직 AI 활동이 없어요" detail="레포를 연결하고 문제가 열리면 여기에 기록돼요." />
        : <ol className="ai-log" aria-label="AI 활동 기록">
          {rows.map(row => {
            const text = describe(row);
            return <li key={row.id + row.at}>
              <time dateTime={row.at}>{when(row.at)}</time>
              <div>
                <strong>{text.title}</strong>
                {text.detail && <small className="sp-mono">{text.detail}</small>}
              </div>
              {row.incident_id && <Link to={base + "/issues/" + encodeURIComponent(row.incident_id)}>문제 보기</Link>}
            </li>;
          })}
        </ol>}
      {more && <button type="button" className="secondary" disabled={busy} onClick={() => void older()}>이전 기록 더 보기</button>}
    </Card>
  </div>;
}

/** /apps/:id/ai-activity 경로. */
export function AiActivityRoute({ api }: { api?: AiReportApi }) {
  const { id = "" } = useParams();
  if (!api) return <div className="sp-page narrow"><PageHead title="AI 활동 기록" /><p>AI 활동 기록을 볼 수 없어요.</p></div>;
  return <AiActivity api={api} app={id} />;
}
