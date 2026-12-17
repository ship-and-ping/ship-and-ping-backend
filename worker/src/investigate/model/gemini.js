// T112 Gemini 구현(docs/adr/2026-12-08-ai-agent-stage-a.md 5.1·7). 도구 선언·코드 실행·검색 연결을 켜지 않는다.
// 키는 Cloudflare 비밀값 GEMINI_API_KEY를 헤더 x-goog-api-key로만 보낸다(주소에 넣으면 로그에 남는다).

export const DEFAULT_GEMINI_MODEL = "gemini-flash-latest";
const endpoint = "https://generativelanguage.googleapis.com/v1beta/models/";
const maxReplyBytes = 64 * 1024;
// 생각 토큰도 이 안에 든다(Gemini thinking 문서: max_output_tokens는 thought tokens 포함). 보고서 JSON은 1~2천 토큰이라
// 생각을 낮춰도 여유를 둔다. 무료 등급 모델에는 토큰 요금이 없다.
const maxOutputTokens = 8192;

export function geminiModel(env) {
  const model = typeof env?.AI_MODEL === "string" ? env.AI_MODEL.trim() : "";
  return /^[a-z0-9][a-z0-9.-]{0,62}$/.test(model) ? model : DEFAULT_GEMINI_MODEL;
}

/**
 * T130: 모델마다 생각 설정 칸이 다르다(Gemini thinking 문서, 2026-12-14 확인).
 * - 2.5 Flash·Flash-Lite: thinkingLevel을 받지 않고 thinkingBudget만 받는다. 0이면 생각하지 않는다.
 * - 3 이후 모델과 -latest 별칭: thinkingLevel을 쓴다. 완전히 끌 수 없고 minimal은 gemini-3.8-flash·Gemini 4가 거부한다.
 *   low는 3.x Flash·Flash-Lite·Gemini 4가 모두 받는 가장 낮은 값이라, 별칭이 다음 세대로 옮겨 가도 400이 나지 않는다.
 *   Gemini 4는 두 칸을 같이 보내면 400이므로 하나만 보낸다.
 * - 2.5 Pro: 생각을 끌 수 없고 thinkingBudget 최소가 128이라 그 값을 보낸다.
 * - 이미지·음성(tts)·실시간(live) 모델: 보고서 JSON을 만드는 텍스트 모델이 아니라 생각 설정을 보내지 않는다.
 * - 그 밖(이름 모양을 모르는 모델): 보내지 않는다(모르는 칸으로 400이 나지 않게).
 */
export function thinkingConfig(model) {
  if (/(?:^|-)(?:image|tts|live)(?:-|$)/.test(model)) return undefined;
  if (/^gemini-2\.5-flash(?:-lite)?(?:-|$)/.test(model)) return { thinkingBudget: 0 };
  if (/^gemini-2\.5-pro(?:-|$)/.test(model)) return { thinkingBudget: 128 };
  if (/^gemini-(?:flash|flash-lite|pro)-latest$/.test(model) || /^gemini-(?:[3-9]|\d{2,})(?:[.-]|$)/.test(model)) {
    return { thinkingLevel: "low" };
  }
  return undefined;
}

const thinkingLabel = config => (config ? Object.entries(config).map(([key, value]) => key + ":" + value).join(",") : "none");
const aborted = error => error?.name === "TimeoutError" || error?.name === "AbortError";
const finishName = value => (typeof value === "string" && /^[A-Z_]{1,40}$/.test(value) ? value : "unknown");
const maxErrorBytes = 16 * 1024;

/**
 * 오류 응답에서 정해진 모양의 값 두 개만 꺼낸다. 모양이 맞지 않거나 본문이 크거나 읽다 끊기면 undefined.
 * - error_status: error.status 이름(예: INVALID_ARGUMENT·UNAVAILABLE).
 * - retry_after_s(T138): 다시 시도 시각. Google API 오류 본문의 error.details[] 중 google.rpc.RetryInfo의
 *   retryDelay("37s"·"1.5s"), 없으면 HTTP Retry-After 머리의 초 숫자. 날짜 모양 Retry-After는 쓰지 않는다
 *   (Worker와 상대 서버 시계 차이를 믿을 수 없고 Gemini는 초로 준다).
 */
async function errorFacts(response) {
  const header = response.headers.get("Retry-After");
  const headerSeconds = header && /^\d{1,6}$/.test(header.trim()) ? Number(header.trim()) : undefined;
  try {
    const raw = await response.text();
    if (raw.length > maxErrorBytes) return { retry_after_s: headerSeconds };
    const error = JSON.parse(raw)?.error;
    const name = error?.status;
    const info = Array.isArray(error?.details)
      ? error.details.find(item => item?.["@type"] === "type.googleapis.com/google.rpc.RetryInfo") : undefined;
    const delay = typeof info?.retryDelay === "string" ? /^(\d{1,6})(?:\.\d{1,9})?s$/.exec(info.retryDelay) : null;
    return { error_status: typeof name === "string" && /^[A-Z_]{1,40}$/.test(name) ? name : undefined,
      retry_after_s: delay ? Math.ceil(Number(delay[0].slice(0, -1))) : headerSeconds };
  } catch {
    return { retry_after_s: headerSeconds };
  }
}

/** 시험이 요청 본문을 고정할 수 있게 따로 둔다. */
export function geminiRequest(model, { system, user, schema }) {
  const thinking = thinkingConfig(model);
  return {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts: [{ text: user }] }],
    generationConfig: { responseMimeType: "application/json", responseSchema: schema, temperature: 0.2, maxOutputTokens,
      ...(thinking ? { thinkingConfig: thinking } : {}) },
  };
}

/**
 * @returns {Promise<{ ok: true, text: string, usage: object, thoughts: number|null }
 *   | { ok: false, reason: string, status?: number, error_status?: string, retry_after_s?: number,
 *       phase?: "headers"|"body", finish?: string }>}
 * reason: timeout · rate_limited · ai_http · blocked · bad_response · ai_unavailable
 * phase는 시간 초과·연결 실패가 응답 머리를 받기 전(headers)인지 본문을 읽다(body)인지다.
 */
export function gemini(env) {
  const model = geminiModel(env);
  return {
    name: "gemini",
    model,
    thinking: thinkingLabel(thinkingConfig(model)),
    async investigate({ system, user, schema, timeoutMs }) {
      let response;
      try {
        response = await fetch(endpoint + encodeURIComponent(model) + ":generateContent", {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(timeoutMs),
          headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
          body: JSON.stringify(geminiRequest(model, { system, user, schema })),
        });
      } catch (error) {
        return { ok: false, reason: aborted(error) ? "timeout" : "ai_unavailable", phase: "headers" };
      }
      if (!response.ok) {
        // T133: 운영 첫 호출 2번이 ai_http로 끝났지만 번호를 몰랐다. 오류 본문에서는 정해진 모양의 이름(error.status,
        // 예: INVALID_ARGUMENT·UNAVAILABLE)과 T138의 다시 시도 시각만 꺼낸다. 메시지는 요청 내용을 되풀이할 수 있어 버린다.
        const facts = await errorFacts(response);
        return { ok: false, reason: response.status === 429 ? "rate_limited" : "ai_http", status: response.status, ...facts };
      }
      // T141: 본문을 읽다 끊기는 것(시간 초과·연결 끊김 TypeError 등)과 받은 본문이 JSON이 아닌 것을 나눈다.
      // 앞의 것은 응답 머리 전 실패와 같은 일시 실패라 다시 부르고(timeout·ai_unavailable), 뒤의 것만 bad_response다.
      let raw;
      try {
        raw = await response.text();
      } catch (error) {
        return { ok: false, reason: aborted(error) ? "timeout" : "ai_unavailable", phase: "body" };
      }
      if (raw.length > maxReplyBytes) return { ok: false, reason: "bad_response" };
      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        return { ok: false, reason: "bad_response" };
      }
      if (body?.promptFeedback?.blockReason) return { ok: false, reason: "blocked" };
      const candidate = Array.isArray(body?.candidates) ? body.candidates[0] : null;
      if (!candidate) return { ok: false, reason: "bad_response" };
      if (candidate.finishReason !== "STOP") {
        // MAX_TOKENS(생각이 출력 상한을 다 씀) 같은 이유를 로그에서 가를 수 있게 이름만 돌려준다.
        return { ok: false, finish: finishName(candidate.finishReason),
          reason: ["SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII"].includes(candidate.finishReason)
            ? "blocked" : "bad_response" };
      }
      const parts = Array.isArray(candidate.content?.parts) ? candidate.content.parts : [];
      // 생각 요약(thought: true)은 includeThoughts를 켜야 오지만, 와도 보고서 JSON에 섞지 않는다.
      const text = parts.map(part => (part?.thought !== true && typeof part?.text === "string" ? part.text : "")).join("");
      if (!text) return { ok: false, reason: "bad_response", finish: "STOP" };
      const usage = body.usageMetadata ?? {};
      return { ok: true, text, thoughts: Number.isSafeInteger(usage.thoughtsTokenCount) ? usage.thoughtsTokenCount : null,
        usage: { model,
          input_tokens: Number.isSafeInteger(usage.promptTokenCount) ? usage.promptTokenCount : null,
          output_tokens: Number.isSafeInteger(usage.candidatesTokenCount) ? usage.candidatesTokenCount : null } };
    },
  };
}
