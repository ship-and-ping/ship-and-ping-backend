// T112 Gemini 구현(docs/adr/2026-12-08-ai-agent-stage-a.md 5.1·7). 도구 선언·코드 실행·검색 연결을 켜지 않는다.
// 키는 Cloudflare 비밀값 GEMINI_API_KEY를 헤더 x-goog-api-key로만 보낸다(주소에 넣으면 로그에 남는다).

export const DEFAULT_GEMINI_MODEL = "gemini-flash-latest";
const endpoint = "https://generativelanguage.googleapis.com/v1beta/models/";
const maxReplyBytes = 64 * 1024;

export function geminiModel(env) {
  const model = typeof env?.AI_MODEL === "string" ? env.AI_MODEL.trim() : "";
  return /^[a-z0-9][a-z0-9.-]{0,62}$/.test(model) ? model : DEFAULT_GEMINI_MODEL;
}

/**
 * @returns {Promise<{ ok: true, text: string, usage: object } | { ok: false, reason: string, status?: number }>}
 * reason: timeout · rate_limited · ai_http · blocked · bad_response · ai_unavailable
 */
export function gemini(env) {
  const model = geminiModel(env);
  return {
    name: "gemini",
    model,
    async investigate({ system, user, schema, timeoutMs }) {
      let response;
      try {
        response = await fetch(endpoint + encodeURIComponent(model) + ":generateContent", {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(timeoutMs),
          headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: system }] },
            contents: [{ role: "user", parts: [{ text: user }] }],
            generationConfig: { responseMimeType: "application/json", responseSchema: schema, temperature: 0.2, maxOutputTokens: 4096 },
          }),
        });
      } catch (error) {
        return { ok: false, reason: error?.name === "TimeoutError" || error?.name === "AbortError" ? "timeout" : "ai_unavailable" };
      }
      if (response.status === 429) return { ok: false, reason: "rate_limited", status: 429 };
      if (!response.ok) return { ok: false, reason: "ai_http", status: response.status };
      let body;
      try {
        const raw = await response.text();
        if (raw.length > maxReplyBytes) return { ok: false, reason: "bad_response" };
        body = JSON.parse(raw);
      } catch (error) {
        return { ok: false, reason: error?.name === "TimeoutError" || error?.name === "AbortError" ? "timeout" : "bad_response" };
      }
      if (body?.promptFeedback?.blockReason) return { ok: false, reason: "blocked" };
      const candidate = Array.isArray(body?.candidates) ? body.candidates[0] : null;
      if (!candidate) return { ok: false, reason: "bad_response" };
      if (candidate.finishReason !== "STOP") {
        return { ok: false, reason: ["SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII"].includes(candidate.finishReason)
          ? "blocked" : "bad_response" };
      }
      const parts = Array.isArray(candidate.content?.parts) ? candidate.content.parts : [];
      const text = parts.map(part => (typeof part?.text === "string" ? part.text : "")).join("");
      if (!text) return { ok: false, reason: "bad_response" };
      const usage = body.usageMetadata ?? {};
      return { ok: true, text, usage: { model,
        input_tokens: Number.isSafeInteger(usage.promptTokenCount) ? usage.promptTokenCount : null,
        output_tokens: Number.isSafeInteger(usage.candidatesTokenCount) ? usage.candidatesTokenCount : null } };
    },
  };
}
