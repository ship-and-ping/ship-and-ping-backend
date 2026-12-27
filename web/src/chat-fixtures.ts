/**
 * AI 비서 대화창(B2)의 가짜 응답. docs/adr/2026-12-27-ai-chat-stage-b.md 8.2의 JSON을 그대로 옮겼다.
 * 서버(B1)가 아직 없어 시험(chat.test.tsx)과 화면 캡처(qa/b2-chat.mjs)가 이 값을 쓴다. 계약이 바뀌면 여기부터 고친다.
 */

export const fixtureApp = "8c0b6f3e-2b1a-4c5d-9e7f-1a2b3c4d5e6f";
export const fixtureFeature = "11111111-2222-4333-8444-555555555555";
export const fixtureThread = "5d4c3b2a-0000-4000-8000-000000000002";
export const fixtureQuestionId = "a1b2c3d4-0000-4000-8000-000000000003";
export const fixtureAnswerId = "c3d4e5f6-0000-4000-8000-000000000001";

/** 8.2 메시지 모양(answer 사건과 chat_thread가 같은 모양). */
export const answerMessage = {
  id: fixtureAnswerId,
  role: "assistant",
  status: "done",
  reason: null,
  question_id: fixtureQuestionId,
  created_at: "2026-12-27T05:12:40Z",
  expires_at: "2027-01-10T05:12:40Z",
  unknown: false,
  off_topic: false,
  injection_suspected: false,
  used_ai_report: false,
  sentences: [
    { text: "장소 목록 보기가 어제 오후 3시부터 느려졌어요.", kind: "fact", refs: ["e1"], verified: true },
    { text: "그 시각 성공 시간 중간값은 1.4초로 평소 0.2초의 7배예요.", kind: "fact", refs: ["e1"], verified: true },
    { text: "버전 3f2a91c가 처음 보인 때와 겹쳐요.", kind: "fact", refs: ["e2"], verified: true },
    { text: "새 버전에서 목록 조회 방식이 바뀌었을 수 있어요.", kind: "guess", refs: [], verified: false },
  ],
  evidence: [
    {
      id: "e1",
      kind: "metric",
      feature_id: fixtureFeature,
      feature_name: "장소 목록 보기",
      metric: "p50_ms",
      label: "성공 시간 중간값",
      value: 1400,
      unit: "ms",
      baseline: 200,
      from: "2026-12-26T06:00:00Z",
      to: "2026-12-26T07:00:00Z",
      link: { kind: "feature", app_id: fixtureApp, feature_id: fixtureFeature, period: "24h", from: "2026-12-26T06:00:00Z", to: "2026-12-26T07:00:00Z" },
    },
    {
      id: "e2",
      kind: "version",
      version: "3f2a91c",
      first_seen: "2026-12-26T05:58:12Z",
      link: { kind: "feature", app_id: fixtureApp, feature_id: fixtureFeature, period: "24h", from: "2026-12-26T05:58:12Z", to: "2026-12-26T05:58:12Z" },
    },
  ],
  looked: [
    { tool: "get_status", label: "앱 상태" },
    { tool: "list_incidents", label: "최근 문제 10건" },
    { tool: "list_versions", label: "최근 버전 10개" },
    { tool: "get_feature_trend", label: "장소 목록 보기 24시간 기록" },
  ],
  notices: [],
};

export const questionMessage = {
  id: fixtureQuestionId, role: "user", question: "요즘 왜 느려?",
  created_at: "2026-12-27T05:12:01Z", expires_at: "2027-01-10T05:12:01Z",
};

export const usage = {
  today_used: 2, today_limit: 5,
  month_used: 14, month_limit: 60,
  thread_used: 3, thread_limit: 20,
  resets_at: "2026-12-28T00:00:00Z",
  service_paused: false,
};

/** RPC chat_thread(p_app, p_incident) 응답. */
export const threadJson = {
  enabled: true,
  thread_id: fixtureThread,
  messages: [questionMessage, answerMessage],
  usage,
};

/** 대화가 아직 없을 때: thread_id null, messages []. */
export const emptyThreadJson = { enabled: true, thread_id: null, messages: [], usage: { ...usage, thread_used: 0 } };

/** 확인 안 된 말이 섞인 답(3.2): 인용 숫자와 맞지 않는 fact는 verified false. */
export const unverifiedMessage = {
  ...answerMessage,
  id: "c3d4e5f6-0000-4000-8000-000000000009",
  sentences: [
    { text: "장소 목록 보기가 어제 오후 3시부터 느려졌어요.", kind: "fact", refs: ["e1"], verified: true },
    { text: "그때 실패가 300건 났어요.", kind: "fact", refs: [], verified: false },
    { text: "서버를 다시 켜면 나아질 수 있어요.", kind: "guess", refs: [], verified: false },
  ],
};

/** 모른다(3.3): 첫 문장은 서버 고정 문구, looked로 본 기록을 보인다. */
export const unknownMessage = {
  ...answerMessage,
  id: "c3d4e5f6-0000-4000-8000-00000000000a",
  unknown: true,
  sentences: [
    { text: "기록에서 답을 찾지 못했어요.", kind: "plain", refs: [], verified: false },
    { text: "결제 기능은 이 앱의 기록에 없어요.", kind: "plain", refs: [], verified: false },
  ],
  evidence: [],
  notices: ["more_lookup_skipped"],
};

/** 같은 질문의 SSE 흐름(8.2 사건 이름과 data JSON). */
export function sseBody(message: unknown = answerMessage, usageAfter: unknown = { ...usage, today_used: 3, month_used: 15, thread_used: 4 }) {
  return [
    ": keep-alive",
    "",
    "event: start",
    'data: {"thread_id":"' + fixtureThread + '","question_id":"' + fixtureQuestionId + '","message_id":"' + fixtureAnswerId + '"}',
    "",
    "event: stage",
    'data: {"stage":"looking","lookups":[{"tool":"get_feature_trend","label":"장소 목록 보기 24시간 기록"}]}',
    "",
    "event: stage",
    'data: {"stage":"thinking"}',
    "",
    "event: answer",
    "data: " + JSON.stringify({ message, usage: usageAfter }),
    "",
    "",
  ].join("\n");
}

/** SSE error 사건(6.3). */
export function sseError(code: string, retryAfter?: number) {
  return [
    "event: start",
    'data: {"thread_id":"' + fixtureThread + '","question_id":"' + fixtureQuestionId + '","message_id":"' + fixtureAnswerId + '"}',
    "",
    "event: error",
    "data: " + JSON.stringify({ code, message: "", ...(retryAfter ? { retry_after_s: retryAfter } : {}), message_id: fixtureAnswerId }),
    "",
    "",
  ].join("\n");
}

/** 시작 전 거절 JSON(8.2 표). */
export function refusalJson(code: string, extra: Record<string, unknown> = {}) {
  return { error: { code, message: "", ...extra } };
}
export const refusalStatus: Record<string, number> = {
  unauthorized: 401, not_found: 404, bad_request: 400, busy: 409,
  owner_daily_cap: 429, owner_monthly_cap: 429, thread_cap: 429, daily_call_cap: 429,
  chat_off: 503, not_allowed: 503,
};
