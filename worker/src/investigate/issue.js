// T112: AI에게도 사용자가 대시보드·MCP에서 복사하는 것과 같은 요청문을 준다(ADR 2.1·2.2 문맥).
// mcp.js get_incident와 같은 값 매핑이다. 이 파일만 web/src/issue-prompt.ts를 불러오고(wrangler가 묶는다),
// 실행기(index.js)는 entry.js가 넘긴 함수를 받아 node 시험에서 가짜로 바꿀 수 있다.
import { buildIssuePrompt, isStrong } from "../../../web/src/issue-prompt.ts";

export function issuePrompt(data) {
  const e = data?.evidence ?? {};
  return buildIssuePrompt({ ...data, ...e, route: data?.route ?? "", baseline: e.baseline_p50 ?? e.baseline,
    baselineP95: e.baseline_p95, lastReceived: e.last_received }).text;
}

export { isStrong };
