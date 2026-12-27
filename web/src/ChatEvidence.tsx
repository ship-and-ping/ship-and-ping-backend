import { Link } from "react-router-dom";
import { chatLinkPath, rangeText, type ChatEvidence } from "./chat-api";
import { formatDuration } from "./monitor-data";
import { displayText } from "./normalize";
import { displayVersion } from "./issue-prompt";

/** 근거 값 글. 단위는 서버가 붙인 것만 쓴다(ms는 화면의 다른 시간과 같은 formatDuration). */
function valueText(value: number, unit: string | null) {
  if (unit === "ms") return formatDuration(value);
  if (unit === "%") return +value.toFixed(1) + "%";
  if (unit === "건" || unit === "회") return value.toLocaleString("ko-KR") + unit;
  return value.toLocaleString("ko-KR") + (unit ?? "");
}

/** 근거 칸 하나를 한 줄 글로. 칩 글자와 넘기기 글(chat-handoff.ts)이 같이 쓴다. 숫자는 모두 서버가 기록에서 꺼낸 값이다(3.1). */
export function evidenceText(e: ChatEvidence): string {
  const when = rangeText(e.from, e.to);
  if (e.kind === "version") {
    return "버전 " + (e.version ? displayVersion(e.version) : "알 수 없음") + (e.first_seen ? " · 처음 본 때 " + rangeText(e.first_seen, e.first_seen) : "");
  }
  if (e.kind === "incident") return "문제 기록" + (when ? " · " + when : "");
  const name = e.kind === "server" ? "서버" : e.feature_name ? displayText(e.feature_name) : "기능";
  const value = e.value == null ? "" : " " + valueText(e.value, e.unit);
  const usual = e.baseline == null ? "" : " (평소 " + valueText(e.baseline, e.unit) + ")";
  return [name + " " + (e.label ?? e.metric ?? "기록") + value + usual, when].filter(Boolean).join(" · ");
}

/**
 * 문장 뒤 근거 칩. link가 있으면 눌러서 그래프 구간(또는 문제 화면)으로 간다.
 * link가 없는 근거(7일보다 오래된 구간, 3.1)와 link의 앱이 지금 대화의 앱과 다른 근거는 누를 수 없는 칩으로 값과 날짜만 보인다.
 */
export function EvidenceChips({ app, refs, evidence }: { app: string; refs: string[]; evidence: ChatEvidence[] }) {
  const items = refs.flatMap(ref => evidence.find(e => e.id === ref) ?? []);
  if (!items.length) return null;
  return <span className="chat-chips">
    {items.map(e => {
      const label = evidenceText(e), to = e.link?.app_id === app ? chatLinkPath(e.link) : null;
      return to
        ? <Link key={e.id} className="chat-chip" to={to} aria-label={"근거 그래프 보기: " + label}>{label}</Link>
        : <span key={e.id} className="chat-chip is-static">{label}</span>;
    })}
  </span>;
}
