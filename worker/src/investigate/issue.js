// T112·T130: AI에게도 사용자가 대시보드에서 복사하는 것과 같은 요청문을 준다(ADR 2.1·2.2 문맥).
// T130: MCP용 ai_incident 값으로 만들던 요청문은 외부 호출 비중·메모리 흐름·새 오류·배포 비교가 빠져 판단이
// '종류 불명'이었다. 이제 DB ai_runner_prompt(job)가 대시보드 loadMonitor와 같은 값을 주고, 여기서 대시보드와 같은
// issueContext → buildIssuePrompt를 부른다. 이 파일만 web/src를 불러오고(wrangler가 묶는다), 실행기(index.js)는
// entry.js가 넘긴 함수를 받아 node 시험에서 가짜로 바꿀 수 있다. 진짜 함수는 web 시험(ai-runner-prompt.test.ts)이 본다.
import { buildIssuePrompt, isStrong } from "../../../web/src/issue-prompt.ts";
import { heartbeat, issueContext } from "../../../web/src/incident-view.ts";

const list = value => (Array.isArray(value) ? value : []);

/** ai_runner_prompt 응답 → 대시보드 Monitor 모양(issueContext가 읽는 칸만). */
export function monitorFrom(data) {
  const now = Date.parse(data?.now ?? "");
  return {
    name: "", features: list(data?.features), incidents: list(data?.incidents), versions: list(data?.versions),
    promptContext: data?.prompt_context ?? undefined, serverContext: data?.server_context ?? undefined,
    verification: data?.verification ?? undefined, stats: [], samples: list(data?.samples), errorKinds: [],
    step: data?.step ?? undefined, now: Number.isFinite(now) ? now : Date.now(),
  };
}

export function issuePrompt(data) {
  const incident = data?.incident;
  if (!incident?.id) return "";
  const feature = incident.kind === "silent" ? heartbeat : data.feature;
  if (!feature) return "";
  const monitor = monitorFrom(data);
  // 대시보드 목록에는 그 문제 자신도 있다(같이 생긴 문제 계산이 자기 기능을 빼고 센다).
  if (!monitor.incidents.some(item => item?.id === incident.id)) monitor.incidents = [incident, ...monitor.incidents];
  return buildIssuePrompt(issueContext(monitor, feature, incident).input).text;
}

export { isStrong };
