import { evidenceText } from "./ChatEvidence";
import { handoffHead, type ChatAnswer } from "./chat-api";

/**
 * "내 코딩 AI에게 넘기기"(ADR 7.1) 복사 글. 서버 일 없이 화면에 있는 답 하나로 만든다.
 * 1 머리 한 줄, 2 사용자 질문, 3 문장과 근거(확인 안 된 문장과 추측은 "(확인 안 됨)"을 붙여 함께), 4 문제 대화면 원인 요청문 전체.
 * 앱 키·이메일은 넣지 않는다. 질문과 답은 서버가 가린 뒤의 글이고, 요청문은 화면에서 이미 복사하는 글(buildIssuePrompt)과 같다.
 */
export function chatHandoff(question: string, answer: ChatAnswer, issuePrompt?: string | null): string {
  const byId = new Map(answer.evidence.map(e => [e.id, e]));
  const lines = [handoffHead, "", "질문: " + question, "", "답:"];
  for (const s of answer.sentences) {
    const checked = s.kind !== "guess" && (s.kind === "plain" || s.verified);
    lines.push("- " + s.text + (checked ? "" : " (확인 안 됨)"));
    for (const ref of s.refs) {
      const e = byId.get(ref);
      if (e) lines.push("  근거: " + evidenceText(e));
    }
  }
  if (issuePrompt) lines.push("", "이 문제의 원인 요청문:", issuePrompt);
  return lines.join("\n");
}
