import { useState } from "react";
import { payloadRetentionDays } from "./github-api";
import { excludedReason, pickedReason } from "./ai-reasons";
import { stripBidi, type AiReportApi, type AiSentFile, type AiSentPayload as Payload } from "./ai-report-api";

/*
 * "AI에게 보낸 내용 그대로 보기"(ADR 4.2). 보관 기간 안에는 가린 뒤 실제로 보낸 사본 원문과 SHA-256을,
 * 그 뒤에는 보낸 파일 목록(경로·커밋·blob SHA·줄 구간·바이트)만 보여 준다. 원문은 <pre> 글자로만 그린다.
 */

const day = (value: string | null) => value
  ? new Date(value).toLocaleDateString("ko-KR", { month: "long", day: "numeric", timeZone: "Asia/Seoul" }) : "";

function FileList({ files }: { files: AiSentFile[] }) {
  if (!files.length) return <p>보낸 파일이 없어요. 요청문만 보냈어요.</p>;
  return <ul className="ai-files" aria-label="보낸 파일 목록">
    {files.map((file, n) => <li key={n}>
      <span className="sp-mono">{stripBidi(file.path)}</span>
      {file.excluded ? <small> · 보내지 않음: {excludedReason(file.excluded)}</small> : <small>
        {[file.lines && file.lines + "줄", file.bytes != null && file.bytes.toLocaleString("ko-KR") + "바이트",
          file.redactions ? "가린 곳 " + file.redactions + "군데" : "", file.reason && pickedReason(file.reason),
          file.source === "commit" && file.commit ? "커밋 " + file.commit.slice(0, 7) + "에서 읽음"
            : file.source === "default" ? "기본 브랜치에서 읽음" : "읽은 버전을 알 수 없음"].filter(Boolean).map(part => " · " + part).join("")}
      </small>}
      {file.blob && <small className="sp-mono ai-sha">blob {file.blob}</small>}
    </li>)}
  </ul>;
}

export function AiSentPayload({ api, incident, files, kept }: {
  api: Pick<AiReportApi, "payload">; incident: string; files: AiSentFile[]; kept: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [payload, setPayload] = useState<Payload | null>();
  const [failed, setFailed] = useState(false);
  function toggle() {
    setOpen(!open);
    if (open || payload !== undefined || !kept) return;
    setFailed(false);
    api.payload(incident).then(setPayload).catch(() => setFailed(true));
  }
  const gone = !kept || payload === null;
  return <div className="ai-sent">
    <button type="button" className="secondary" aria-expanded={open} onClick={toggle}>
      {open ? "보낸 내용 접기" : "AI에게 보낸 내용 그대로 보기"}</button>
    {open && <section aria-label="AI에게 보낸 내용" className="ai-sent-body">
      {failed ? <p role="alert">보낸 내용을 불러오지 못했어요. 다시 열어 주세요.</p>
        : gone ? <>
          <p className="sp-note">보낸 원문은 {payloadRetentionDays}일이 지나 지웠어요. 무엇을 보냈는지 목록과 파일 해시만 남아 있어요.</p>
          <FileList files={files} />
        </>
        : payload === undefined ? <p role="status">보낸 내용을 불러오는 중이에요.</p>
        : <>
          <p>쉽앤핑이 비밀값을 가린 뒤 AI에게 보낸 글자 그대로예요. 고정 지시문(판 {payload.prompt_version ?? "-"})은 모든 조사에 같아서 빼고 보여 줘요.</p>
          <dl className="ai-proof">
            <div><dt>SHA-256</dt><dd className="sp-mono">{payload.sha256}</dd></div>
            <div><dt>가린 곳</dt><dd>가린 곳 {payload.redactions}군데</dd></div>
            <div><dt>원문 보관</dt><dd>{day(payload.expires_at)}까지, 그 뒤엔 목록만 남아요</dd></div>
          </dl>
          <FileList files={payload.files.length ? payload.files : files} />
          <pre tabIndex={0} aria-label="보낸 원문">{payload.body}</pre>
        </>}
    </section>}
  </div>;
}
