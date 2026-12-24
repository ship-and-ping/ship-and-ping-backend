import { useEffect, useRef, useState } from "react";
import { githubInstallationsPage, payloadRetentionDays, type AiUsage, type GithubApi, type GithubConnection } from "./github-api";
import { displayText } from "./normalize";
import { useToast } from "./Toast";

/** 설치 화면 표. GitHub 앱 권한(Contents·Metadata 읽기 전용)과 그대로 맞아야 한다(ADR 1.1). */
export function GithubScopeTable() {
  return <table className="sp-table github-scope">
    <caption>AI 원인 조사가 다루는 범위</caption>
    <tbody>
      <tr><th scope="row">AI가 볼 수 있는 것</th><td><ul>
        <li>이 앱에 고른 레포 <strong>하나</strong>에서, 문제와 관련 있어 보이는 코드 파일 최대 8개(파일당 40KB, 합계 60KB)</li>
        <li>문제 화면의 원인 요청문(이미 가린 기록)</li>
        <li>코드 속 비밀값 모양(키·토큰·비밀번호·이메일 등)은 보내기 전에 [가림]으로 바꿔요</li>
      </ul></td></tr>
      <tr><th scope="row">AI가 볼 수 없는 것</th><td><ul>
        <li>고르지 않은 레포</li>
        <li>.env 같은 환경 변수 파일, 키·인증서, 비밀값 설정, DB 덤프, 배포·CI 설정 파일</li>
        <li>가리기 전 코드 원문(어디에도 저장하지 않아요)</li>
      </ul></td></tr>
      <tr><th scope="row">AI가 할 수 있는 것</th><td><ul>
        <li>원인 보고서(글)를 문제 화면에 붙이는 것뿐이에요</li>
        <li>코드 수정·커밋·PR·이슈 작성은 할 수 없어요. GitHub 권한이 읽기 전용이에요</li>
        <li>AI에게는 도구나 인터넷 접근이 없어요. 한 번 보내고 글만 받아요</li>
      </ul></td></tr>
    </tbody>
  </table>;
}

function Notes() {
  return <div className="sp-note">
    <p>GitHub 권한은 <strong>Contents 읽기 전용</strong>과 <strong>Metadata 읽기 전용</strong> 두 가지예요. GitHub 설치 화면의 권한 목록과 비교해 보세요.</p>
    <p>코드는 Google Gemini로 보내요. 무료 등급에 보낸 내용은 Google이 서비스 개선에 쓸 수 있어서, 시험 기간에는 쉽앤핑 팀의 레포만 연결할 수 있어요.</p>
    <p>가린 뒤 AI에게 보낸 사본만 {payloadRetentionDays}일 보관하고, 그 뒤에는 보낸 파일 목록만 남아요. 코드에 비밀값을 직접 쓰지 마세요.</p>
  </div>;
}

export function GithubConnect({ app, api }: { app: string; api: GithubApi }) {
  const showToast = useToast();
  const [state, setState] = useState<GithubConnection>();
  const [usage, setUsage] = useState<AiUsage>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  const [picked, setPicked] = useState("");
  const [eraseRecords, setEraseRecords] = useState(true);
  const locked = useRef(false);
  useEffect(() => {
    let active = true;
    api.connection(app).then(next => {
      if (!active) return;
      setState(next);
      setPicked(current => current || String(next.chosen?.repo_id ?? next.repos[0]?.repo_id ?? ""));
    }).catch(() => { if (active) setError("GitHub 연결 상태를 불러오지 못했어요. 새로고침해 주세요."); });
    api.usage().then(next => { if (active) setUsage(next); }).catch(() => { /* 남은 횟수는 없어도 연결은 할 수 있다. */ });
    return () => { active = false; };
  }, [api, app, revision]);

  async function change(work: () => Promise<void>, done: string) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      await work();
      showToast({ kind: "success", title: done });
    } catch {
      setError("변경을 마치지 못했어요. 다시 시도해 주세요.");
    } finally {
      refresh(n => n + 1);
      setBusy(false);
      locked.current = false;
    }
  }
  const chosen = state?.chosen;
  const install = () => {
    api.installUrl(app).then(url => location.assign(url))
      .catch(() => setError("로그인 상태를 확인하지 못했어요. 다시 로그인한 뒤 시도해 주세요."));
  };
  return <section className="panel" id="ai-github" aria-labelledby="ai-github-title">
    <h2 id="ai-github-title">AI 원인 조사 · GitHub 연결</h2>
    <p>문제가 열리면 쉽앤핑이 고른 레포의 관련 코드를 AI에게 보내고, 원인 보고서를 문제 화면에 붙여 드려요.</p>
    <GithubScopeTable />
    <Notes />
    {error && <p role="alert">{error}</p>}
    {usage && <p>무료 체험 {usage.trial_left}회 남았어요(전체 {usage.trial_limit}회).</p>}
    {!state && !error && <p role="status">GitHub 연결 상태를 확인하는 중</p>}
    {state && !state.installations.length && <div className="key-instructions">
      <h3>1. GitHub에 앱 설치하기</h3>
      <ol>
        <li>아래 버튼을 누르면 GitHub 설치 화면으로 가요.</li>
        <li><strong>Only select repositories</strong>를 고르고 이 앱의 레포 하나만 선택하세요. All repositories를 골라도 쉽앤핑은 여기서 고른 레포 하나만 읽어요.</li>
        <li>설치를 마치면 이 화면으로 돌아와 레포를 골라요.</li>
      </ol>
      {/* 앱 설정의 강조 단추는 '앱 정보 저장' 하나라 GitHub 칸의 단추는 보조 단추(T173) */}
      <button type="button" className="secondary" disabled={busy} onClick={install}>GitHub에 설치하기</button>
    </div>}
    {state && state.installations.length > 0 && !chosen && <div className="key-instructions">
      <h3>2. 조사할 레포 고르기</h3>
      {state.repos.length ? <>
        <label>
          레포
          <select value={picked} onChange={e => setPicked(e.target.value)} disabled={busy}>
            {state.repos.map(repo => <option key={repo.repo_id} value={repo.repo_id}>{displayText(repo.full_name)}</option>)}
          </select>
        </label>
        <button type="button" className="secondary" disabled={busy || !picked}
          onClick={() => void change(() => api.choose(app, Number(picked)), "레포를 연결했어요.")}>이 레포로 연결</button>
      </> : <p>고를 수 있는 레포가 없어요. GitHub 설치에서 레포를 추가한 뒤 다시 연결해 주세요.</p>}
      <button type="button" className="secondary" disabled={busy} onClick={install}>레포 목록 다시 받기</button>
    </div>}
    {chosen && <div className="key-instructions">
      <h3>연결한 레포</h3>
      <p><strong>{displayText(chosen.full_name)}</strong> · {chosen.enabled ? "AI 조사 켜짐" : "AI 조사 꺼짐"}</p>
      {state?.installations.some(i => i.suspended) && <p>GitHub에서 설치가 일시 중지돼 있어 조사하지 않아요.</p>}
      <div className="actions">
        <button type="button" className="secondary" disabled={busy}
          onClick={() => void change(() => api.setEnabled(app, !chosen.enabled), chosen.enabled ? "AI 조사를 껐어요." : "AI 조사를 켰어요.")}>
          {chosen.enabled ? "AI 조사 끄기" : "AI 조사 켜기"}
        </button>
        <button type="button" className="secondary" disabled={busy} onClick={install}>다시 연결</button>
      </div>
      <h3>연결 끊기</h3>
      <p>끊으면 새 문제를 조사하지 않고, AI에게 보낸 내용과 AI 보고서는 지워져요. 문제 기록과 알림은 그대로 남아요.</p>
      <label className="check">
        <input type="checkbox" checked={eraseRecords} onChange={e => setEraseRecords(e.target.checked)} disabled={busy} />
        이 앱의 AI 조사 이력과 활동 기록도 지우기
      </label>
      <button type="button" className="secondary danger" disabled={busy} onClick={() => {
        if (window.confirm(eraseRecords ? "연결을 끊고 AI 보고서·보낸 내용·조사 이력·활동 기록을 지울까요? 되돌릴 수 없어요."
          : "연결을 끊고 AI 보고서와 보낸 내용을 지울까요? 되돌릴 수 없어요."))
          void change(() => api.unlink(app, eraseRecords), "GitHub 연결을 끊었어요.");
      }}>연결 끊기</button>
      <p>GitHub 쪽 설치는 <a href={githubInstallationsPage} target="_blank" rel="noreferrer">GitHub 설정 → Installed GitHub Apps</a>에서 직접 지워 주세요. GitHub에서 지우면 그 레포의 조사·보낸 내용·보고서가 바로 함께 지워져요.</p>
    </div>}
  </section>;
}
