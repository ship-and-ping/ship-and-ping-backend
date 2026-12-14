import { groupNote } from "./ai-reasons";
import type { AiReportState } from "./ai-report-api";

/** 같은 원인으로 묶인 문제의 안내 한 줄(T131). 묶이지 않았으면 그리지 않는다. 기능 이름은 React 글자로만 그린다. */
export function AiGroupNote({ incident, state }: { incident: string; state: AiReportState }) {
  const note = groupNote(incident, state.group_incidents, state.group_lead_feature, state.status !== "done" && state.status !== "failed");
  return note ? <p className="ai-muted" aria-label="묶인 문제">{note}</p> : null;
}
