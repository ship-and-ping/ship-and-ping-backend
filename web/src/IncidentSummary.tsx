import { Link } from "react-router-dom";
import { StatePill, type IconName } from "./ui";

export const status = {
  // 다른 화면의 상태 배지와 같은 이름(디자인 시스템 1.3 세 가지 상태)
  open: "문제 있어요",
  resolved: "해결됐어요",
  quiet: "잠잠해졌어요",
  dismissed: "문제 아님으로 닫았어요",
};
type State = keyof typeof status | "healthy" | "waiting";
const look: Record<State, ["bad" | "ok" | "wait", IconName]> = {
  open: ["bad", "alert"], resolved: ["ok", "ok"], quiet: ["wait", "wait"],
  dismissed: ["wait", "minus"], healthy: ["ok", "ok"], waiting: ["wait", "wait"],
};
/** 문제·앱 상태 배지. 모양은 공통 상태 배지(StatePill)를 그대로 쓴다. */
export function StatusBadge({ state }: { state: State }) {
  const label = state === "healthy" ? "정상" : state === "waiting" ? "기록 대기" : status[state];
  return <StatePill state={look[state][0]} icon={look[state][1]} className={"status-badge " + state}>{label}</StatePill>;
}

export function IssueListItem({ summary, state, metric, href, onOpen }: {
  summary: string; state: keyof typeof status; metric: string; href?: string; onOpen?: () => void;
}) {
  const label = <>{summary} <StatusBadge state={state} /></>;
  return <div className="issue-list-item">
    {href ? <Link to={href}>{label}</Link> : <button className="secondary" onClick={onOpen}>{label}</button>}
    <small className="issue-metric">{metric}</small>
  </div>;
}

export function Timeline({ events }: { events: { at: string; text: string; date: string }[] }) {
  return (
    <ol className="timeline">
      {events.map((event, index) => (
        <li key={index}>
          <time dateTime={event.at}>{event.date}</time>
          <strong>{event.text}</strong>
        </li>
      ))}
    </ol>
  );
}
