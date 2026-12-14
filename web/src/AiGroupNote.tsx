import { groupNote } from "./ai-reasons";
import { workingStatuses, type AiReportState } from "./ai-report-api";

/**
 * 같은 원인으로 묶인 문제의 안내 한 줄(T131). 묶이지 않았으면 그리지 않는다. 기능 이름은 React 글자로만 그린다.
 * 건너뛴 조사(skipped: closed·daily_cap·stale)는 AI를 부르지 않았으니 '조사하고 있어요·조사했어요' 안내를 숨긴다.
 */
export function AiGroupNote({ incident, state }: { incident: string; state: AiReportState }) {
  if (state.status === "skipped") return null;
  const note = groupNote(incident, state.group_incidents, state.group_lead_feature, workingStatuses.includes(state.status));
  return note ? <p className="ai-muted" aria-label="묶인 문제">{note}</p> : null;
}
