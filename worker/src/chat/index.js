// T199 AI 비서 대화 질문 하나(docs/adr/2026-12-27-ai-chat-stage-b.md 6·8.1·8.2·9.2).
// POST /v1/chat/ask → 세션 확인 → 끄기 스위치·모델·허용 목록 → start_chat → SSE(start·stage·answer|error).
// 이 파일이 만드는 외부 요청은 Supabase(세션 확인·RPC)와 Gemini 호출뿐이다. AI 응답 글로 주소나 요청을 만들지 않는다.
// AI가 일으킬 수 있는 일은 tools.js 목록의 읽기 조회뿐이고 앱 범위는 DB가 답 행에서 정한다.
// 질문·답·조회 글·토큰은 로그에 남기지 않는다.
import { gemini, geminiModel } from "../investigate/model/gemini.js";
import { redact } from "../investigate/redact.js";
import { checkAnswer } from "./answer.js";
import { ANSWER_SCHEMA, CHAT_PROMPT_VERSION, FIRST_SCHEMA, buildChatPayload, chatSystem, retryFields, retryGuideFits } from "./prompt.js";
import { MAX_EXTRA_LOOKUPS, UUID, baseLookups, checkLookup, featureNames, lookupLabel, retryLookups } from "./tools.js";

// 한 답 전체 100초, AI 호출 하나 45초, 첫 호출 뒤 남은 시간이 40초가 안 되면 추가 조회를 하지 않는다(2.3).
export const TIMING = Object.freeze({ totalMs: 100_000, callMs: 45_000, minSecondMs: 40_000, keepAliveMs: 15_000, stepMs: 5_000 });
const PAYLOAD_MAX_BYTES = 98_304; // private.chat_payloads.body 상한과 같다

export const ERROR_TEXT = Object.freeze({
  unauthorized: "로그인이 필요해요.",
  not_found: "대화할 앱이나 문제를 찾지 못했어요.",
  bad_request: "질문을 확인해 주세요. 질문은 500자까지 쓸 수 있어요.",
  busy: "앞 질문의 답을 쓰고 있어요. 끝나면 다시 물어봐 주세요.",
  thread_cap: "대화가 길어졌어요. 새로 시작하면 이어서 물어볼 수 있어요.",
  daily_call_cap: "오늘은 AI 비서가 쉬어야 해요. 그래프와 원인 보고서는 그대로 볼 수 있어요.",
  chat_off: "대화창을 잠시 껐어요. 원인 보고서와 그래프는 그대로 볼 수 있어요.",
  not_allowed: "시험 기간이라 이 앱에서는 아직 대화할 수 없어요.",
  forbidden: "허용되지 않은 출처예요.",
  unavailable: "답을 만들지 못했어요.",
  interrupted: "답을 받는 중에 연결이 끊겼어요. 다시 물어봐 주세요.",
  timeout: "AI가 너무 오래 걸렸어요. 잠시 뒤 다시 물어봐 주세요.",
  ai_unavailable: "AI에 연결하지 못했어요. 잠시 뒤 다시 물어봐 주세요.",
  ai_http: "답을 만들지 못했어요. 질문을 바꿔 다시 물어봐 주세요.",
  bad_response: "답을 만들지 못했어요. 질문을 바꿔 다시 물어봐 주세요.",
  blocked: "답을 만들지 못했어요. 질문을 바꿔 다시 물어봐 주세요.",
  read_failed: "기록을 읽지 못했어요. 잠시 뒤 다시 물어봐 주세요.",
});
const capText = (code, limit) => (code === "owner_daily_cap"
  ? `오늘 질문 ${limit ?? 5}개를 다 썼어요. 오전 9시에 다시 물어볼 수 있어요.`
  : `이번 달 질문 ${limit ?? 60}개를 다 썼어요. 다음 달 1일 오전 9시에 다시 열려요.`);
const errorText = (code, extra = {}) => {
  if (code === "owner_daily_cap" || code === "owner_monthly_cap") return capText(code, extra.limit);
  if (code === "rate_limited") return `AI가 바빠요. ${Math.max(1, Math.ceil((extra.retry_after_s ?? 60) / 60))}분 뒤 다시 물어봐 주세요.`;
  return ERROR_TEXT[code] ?? ERROR_TEXT.unavailable;
};
const FAIL_REASONS = ["timeout", "rate_limited", "ai_http", "blocked", "bad_response", "ai_unavailable", "read_failed", "interrupted"];

const encoder = new TextEncoder();
const baseHeaders = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

/** OPTIONS·JSON 오류·SSE에 같이 붙이는 CORS 머리(8.2). WEB_ORIGIN이 비었으면 붙이지 않는다. */
export function cors(env) {
  return env?.WEB_ORIGIN ? {
    "Access-Control-Allow-Origin": env.WEB_ORIGIN, "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization", "Access-Control-Max-Age": "600", Vary: "Origin",
  } : {};
}

/** 끄기 스위치의 Worker 쪽(9.2). 정확히 "true"일 때만 켜진다. */
export const chatSwitchOn = env => env?.AI_CHAT_ENABLED === "true";

/** AI_CHAT_MODEL이 geminiModel과 같은 모양 검사를 통과할 때만 그 이름(4.2). 비었거나 틀리면 null(조사 몫을 쓰지 않게). */
export function chatModelName(env) {
  const name = typeof env?.AI_CHAT_MODEL === "string" ? env.AI_CHAT_MODEL.trim() : "";
  return name && geminiModel({ AI_MODEL: name }) === name ? name : null;
}

/** 무료 등급 허용 목록(2.5). 없거나 비었거나 UUID가 아닌 항목이 하나라도 있으면 모두 거절. AI_PAID_TIER가 정확히 "true"면 통과. */
export function allowedChatApp(appId, env) {
  if (typeof appId !== "string" || !UUID.test(appId)) return false;
  if (env?.AI_PAID_TIER === "true") return true;
  const raw = typeof env?.AI_CHAT_APP_ALLOWLIST === "string" ? env.AI_CHAT_APP_ALLOWLIST : "";
  const items = raw.split(",").map(item => item.trim().toLowerCase());
  if (!raw.trim() || items.some(item => !UUID.test(item))) return false;
  return items.includes(appId.toLowerCase());
}

const configured = env => ["SUPABASE_URL", "SUPABASE_SECRET_KEY", "GEMINI_API_KEY"]
  .every(name => typeof env?.[name] === "string" && env[name].trim());

function jsonError(headers, status, code, extra = {}) {
  return Response.json({ error: { code, message: errorText(code, extra), ...extra } },
    { status, headers: { ...baseHeaders, ...headers } });
}

class RpcError extends Error {
  constructor(name, status) {
    super(`rpc=${name} ${status}`);
    this.status = status;
  }
}

async function rpc(env, name, args, timing) {
  const response = await fetch(new URL("/rest/v1/rpc/" + name, env.SUPABASE_URL), {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(timing.stepMs),
    headers: { apikey: env.SUPABASE_SECRET_KEY, "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  if (!response.ok) throw new RpcError(name, response.status);
  return response.json();
}

async function readBody(request) {
  try {
    const raw = await request.arrayBuffer();
    if (raw.byteLength > 8192) return null;
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  } catch {
    return null;
  }
}

function sse() {
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  let open = true;
  const send = async chunk => {
    if (!open) return false;
    try {
      await writer.write(encoder.encode(chunk));
      return true;
    } catch {
      open = false;
      return false;
    }
  };
  return {
    readable,
    event: (name, data) => send(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`),
    comment: () => send(": 연결 유지\n\n"),
    async close() {
      if (!open) return;
      open = false;
      try { await writer.close(); } catch { /* 이미 끊김 */ }
    },
  };
}

function sseResponse(stream, headers) {
  return new Response(stream.readable, { status: 200, headers: { ...baseHeaders, ...headers,
    "Content-Type": "text/event-stream; charset=utf-8" } });
}

async function sha256(text) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(text));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

const parseJson = text => {
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
};

/**
 * entry.js가 /v1/chat/ask를 여기로 보낸다. deps는 web/src를 불러오는 함수(entry.js가 넘김)와 시험용 시계·시간이다.
 * deps: { isStrong(text): boolean, shapeToolData(tool, data): data, clock?: () => ms, timing?: Partial<TIMING> }
 */
export async function serveChat(request, env, deps = {}) {
  const headers = cors(env);
  const origin = request.headers.get("Origin");
  if (origin !== null && origin !== env?.WEB_ORIGIN) return jsonError({}, 403, "forbidden");
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (request.method !== "POST") {
    return Response.json({ error: { code: "bad_request", message: ERROR_TEXT.bad_request } },
      { status: 405, headers: { ...baseHeaders, ...headers, Allow: "POST, OPTIONS" } });
  }
  // 끄기 스위치가 꺼져 있거나 모델 값이 없으면 DB도 세션도 묻지 않는다(9.2, 4.2).
  if (!chatSwitchOn(env) || !chatModelName(env) || !configured(env)) return jsonError(headers, 503, "chat_off");
  const auth = request.headers.get("Authorization") ?? "";
  if (!/^Bearer [\w.-]{10,4096}$/.test(auth)) return jsonError(headers, 401, "unauthorized");
  const input = await readBody(request);
  const appId = input?.app_id;
  const incidentId = input?.incident_id ?? null;
  const question = typeof input?.question === "string" ? input.question.trim() : "";
  const clientId = input?.client_id;
  if (typeof appId !== "string" || !UUID.test(appId) || (incidentId !== null && (typeof incidentId !== "string" || !UUID.test(incidentId)))
      || !question || [...question].length > 500 || typeof clientId !== "string" || !UUID.test(clientId)) {
    return jsonError(headers, 400, "bad_request");
  }
  const timing = { ...TIMING, ...deps.timing };
  const clock = deps.clock ?? Date.now;
  let start;
  // ① 질문은 가린 뒤에만 저장하고 보낸다(5.3).
  const masked = redact(question);
  const askedQuestion = masked.text.slice(0, 500);
  try {
    const session = await fetch(new URL("/auth/v1/user", env.SUPABASE_URL), {
      redirect: "error", signal: AbortSignal.timeout(timing.stepMs),
      headers: { apikey: env.SUPABASE_SECRET_KEY, Authorization: auth },
    });
    const user = session.status === 200 ? await session.json() : null;
    if (typeof user?.id !== "string" || !UUID.test(user.id) || !user.email_confirmed_at) return jsonError(headers, 401, "unauthorized");
    if (!allowedChatApp(appId, env)) return jsonError(headers, 503, "not_allowed");
    start = await rpc(env, "start_chat", { p_owner: user.id, p_app: appId, p_incident: incidentId,
      p_question: askedQuestion, p_client_id: clientId }, timing);
  } catch (error) {
    console.error(`chat_start_error status=${error instanceof RpcError ? error.status : 0}`);
    return jsonError(headers, 503, "unavailable");
  }
  const code = start?.error;
  if (code) {
    const status = { not_found: 404, bad_request: 400, busy: 409, chat_off: 503, owner_daily_cap: 429, owner_monthly_cap: 429,
      thread_cap: 429, daily_call_cap: 429 }[code] ?? 503;
    const extra = {};
    if (start.resets_at) extra.resets_at = new Date(start.resets_at).toISOString().replace(".000Z", "Z");
    if (start.limit != null) extra.limit = start.limit;
    if (start.message_id) extra.message_id = start.message_id;
    return jsonError(headers, status, status === 503 && code !== "chat_off" ? "unavailable" : code, extra);
  }
  const stream = sse();
  const ids = { thread_id: start.thread_id, question_id: start.question_id, message_id: start.message_id };
  if (start.replay) {
    // 같은 client_id가 다시 왔다(8.2). 다시 묻지 않고 저장된 상태를 한 번 보낸다.
    (async () => {
      await stream.event("start", ids);
      if (start.replay === "answer") await stream.event("answer", { message: start.message, usage: start.usage ?? null });
      else {
        const reason = FAIL_REASONS.includes(start.reason) ? start.reason : "interrupted";
        await stream.event("error", { code: reason, message: errorText(reason), message_id: start.message_id });
      }
      await stream.close();
    })();
    return sseResponse(stream, headers);
  }
  const run = (async () => {
    const keep = setInterval(() => { stream.comment(); }, timing.keepAliveMs);
    try {
      await answer({ env, deps, stream, start, ids, appId, incidentId, question: askedQuestion,
        questionRedactions: masked.count, timing, clock });
    } catch (error) {
      console.error(`chat_error where=${error instanceof RpcError ? error.message.split(" ")[0] : "worker"}`);
      await stream.event("error", { code: "interrupted", message: errorText("interrupted"), message_id: ids.message_id });
    } finally {
      clearInterval(keep);
      await stream.close();
    }
  })();
  deps.waitUntil?.(run);
  return sseResponse(stream, headers);
}

/** SSE를 연 뒤 답 하나를 만든다(8.1). */
async function answer({ env, deps, stream, start, ids, appId, incidentId, question, questionRedactions, timing, clock }) {
  const began = clock();
  const deadline = began + timing.totalMs;
  const message = ids.message_id;
  const model = gemini({ ...env, AI_MODEL: chatModelName(env) });
  const shape = deps.shapeToolData ?? ((tool, data) => data);
  const isStrong = deps.isStrong ?? (() => false);
  await stream.event("start", ids);

  const fail = async (reason, extra = {}) => {
    try { await rpc(env, "fail_chat_answer", { p_message: message, p_reason: reason }, timing); } catch { /* 잠금이 지나면 chat_sweep이 정리한다 */ }
    await stream.event("error", { code: reason, message: errorText(reason, extra), message_id: message,
      ...(extra.retry_after_s != null ? { retry_after_s: extra.retry_after_s } : {}) });
  };
  const interrupted = () => stream.event("error", { code: "interrupted", message: errorText("interrupted"), message_id: message });

  const entries = [];
  let names = new Map();
  const read = async lookups => {
    const results = await rpc(env, "chat_read", { p_message: message, p_lookups: lookups }, timing);
    if (results === null) return null;
    if (!Array.isArray(results) || results.length !== lookups.length) throw new RpcError("chat_read", 200);
    return lookups.map((lookup, index) => {
      const result = results[index];
      const data = result?.status === 200 && result.data && typeof result.data === "object" ? shape(lookup.tool, result.data) : undefined;
      return { ...lookup, result: { status: result?.status ?? 500, data } };
    });
  };
  const addEntries = list => list.forEach(item => entries.push({ name: "L" + (entries.length + 1), ...item }));

  // 기본 묶음(2.3): AI 호출 없이 서버가 조회한다.
  const base = baseLookups({ incidentId, incidentFeatureId: start.incident_feature_id });
  await stream.event("stage", { stage: "looking", lookups: base.map(item => ({ tool: item.tool, label: lookupLabel(item, names) })) });
  let got;
  try {
    got = await read(base);
  } catch {
    return fail("read_failed");
  }
  if (got === null) return interrupted();
  addEntries(got);
  names = featureNames(entries.map(entry => entry.result));

  const allowLookup = Number(start.calls_reserved) >= 2;
  const notices = new Set(allowLookup ? [] : ["more_lookup_skipped"]);
  const sent = [];
  let redactions = questionRedactions;
  let truncated = false;
  let injection = false;
  const usage = { input_tokens: 0, output_tokens: 0 };
  const history = Array.isArray(start.history) ? start.history.filter(pair => typeof pair?.question === "string") : [];

  const call = async ({ lookup, retry = false }) => {
    const fields = retry ? retryFields(entries) : [];
    const payload = buildChatPayload({ question, history, entries, now: new Date(clock()), fields });
    sent.push(payload.body);
    redactions += payload.redactions;
    truncated ||= payload.truncated;
    injection ||= Boolean(isStrong(payload.scanned));
    const room = deadline - clock();
    if (room < 1000) return { ok: false, reason: "timeout" };
    const allowed = await rpc(env, "start_chat_call", { p_message: message }, timing);
    if (allowed !== true) return { ok: false, reason: "interrupted" };
    await stream.event("stage", { stage: "thinking" });
    const reply = await model.investigate({ system: chatSystem({ lookup, retry }), user: payload.body,
      schema: lookup ? FIRST_SCHEMA : ANSWER_SCHEMA, timeoutMs: Math.min(timing.callMs, deadline - clock()) });
    if (!reply.ok) return reply;
    usage.input_tokens += reply.usage?.input_tokens ?? 0;
    usage.output_tokens += reply.usage?.output_tokens ?? 0;
    const parsed = parseJson(reply.text);
    return parsed ? { ok: true, parsed } : { ok: false, reason: "bad_response" };
  };
  const failCall = result => (result.reason === "interrupted" ? interrupted()
    : fail(FAIL_REASONS.includes(result.reason) ? result.reason : "ai_http", { retry_after_s: result.retry_after_s }));

  let first;
  try {
    first = await call({ lookup: allowLookup });
  } catch {
    return interrupted();
  }
  if (!first.ok) return failCall(first);
  let final = first.parsed;

  let checks = null;
  let retrying = false;
  let guided = false;
  let firstChecked = null;
  if (allowLookup && first.parsed.action === "lookup") {
    if (deadline - clock() < timing.minSecondMs) {
      // 시간이 모자라 추가 조회를 하지 않는다. 첫 호출에 답이 없으면 timeout(2.3).
      if (!Array.isArray(first.parsed.sentences) || !first.parsed.sentences.length) return fail("timeout");
      notices.add("more_lookup_skipped");
    } else {
      checks = (Array.isArray(first.parsed.lookups) ? first.parsed.lookups : []).slice(0, MAX_EXTRA_LOOKUPS).map(checkLookup);
    }
  } else if (allowLookup && deadline - clock() >= timing.minSecondMs
      && (firstChecked = checkAnswer(first.parsed, { entries, appId, now: clock(), names, isStrong: text => Boolean(isStrong(text)), question })).unknown) {
    // T209: 첫 호출이 조회 요청 없이 모름으로 끝났다. 서버가 질문 범위의 기본 조회를 붙여 남은 몫 1번으로 한 번 더 묻는다.
    // T209 수정 1: 모델이 unknown을 참으로 두었는지가 아니라 근거 검사 결과로 본다. 운영 채점의 7·8번은 unknown 칸 없이
    // 사실 문장 하나 없는 답을 내서 checkAnswer만 unknown으로 바꿨고, 모델 원본만 보던 조건에 걸리지 않았다.
    // off_topic은 checkAnswer가 unknown을 거짓으로 돌려주므로 다시 묻지 않는다. 붙일 조회가 없어도(문제 대화) 다시 묻는다.
    // 두 번째 호출은 조회를 더 낼 수 없는 형식이라 다시 묻기는 한 번뿐이다. 받은 조회에 값이 있는 칸 이름만 서버가 골라
    // 안내하고, 답할 수 없으면 무엇이 없는지 말하게 한다. 붙인 조회도 같은 buildChatPayload를 지나 같은 가리기를 받는다.
    // T209 수정 2: 질문이 기록에 없는 것을 묻는 게 분명하면 칸 안내 없이 보통 두 번째 호출로 묻는다(retryGuideFits).
    checks = retryLookups({ question, incidentId, entries, names }).map(checkLookup);
    retrying = true;
    guided = retryGuideFits(question, names);
    notices.add("unknown_retry");
  }
  // T209 수정 2: 다시 묻기는 이미 마친 첫 답 위에 하는 덤이다. 붙인 조회 읽기나 두 번째 호출이 실패하면(429·시간 초과·
  // 형식 오류·몫 거절) 오류로 끝내지 않고 첫 답의 근거 검사 결과를 그대로 답으로 저장한다. 답 행이 사라져 chat_read가
  // null을 돌려준 경우만 저장할 곳이 없으므로 interrupted로 끝난다.
  let fallback = false;
  // V2-T2: 다시 묻기가 실패해 첫 답으로 끝나면 저장하는 looked·주입 의심·잘림 알림도 첫 답이 본 것만 쓴다. 붙인 조회는
  // 두 번째 호출에만 들어갔고 첫 답은 그 조회를 보지 않았다. 보낸 글(p_payload)은 실제로 보낸 그대로 둔다.
  const firstSeen = { entries: entries.length, injection, truncated };
  const giveUpRetry = () => {
    fallback = true;
    notices.delete("unknown_retry");
    notices.add("unknown_retry_failed");
  };
  if (checks) {
    const valid = checks.filter(check => check.ok).map(({ tool, args }) => ({ tool, args }));
    await stream.event("stage", { stage: "looking", lookups: valid.map(item => ({ tool: item.tool, label: lookupLabel(item, names) })) });
    let extra = [];
    let readOk = true;
    if (valid.length) {
      try {
        extra = await read(valid);
      } catch {
        if (!retrying) return fail("read_failed");
        readOk = false;
        giveUpRetry();
      }
      if (extra === null) return interrupted();
    }
    if (readOk) {
      // 목록에 없는 도구·틀린 인자는 조회하지 않고 그 칸에 거절 이유를 넣는다(2.3).
      let next = 0;
      addEntries(checks.map(check => (check.ok ? extra[next++] : { tool: check.tool || "unknown", args: {}, rejected: check.reason })));
      names = featureNames(entries.map(entry => entry.result), names);
      let second;
      try {
        second = await call({ lookup: false, retry: guided });
      } catch {
        if (!retrying) return interrupted();
        second = { ok: false, reason: "interrupted" };
      }
      if (second.ok) final = second.parsed;
      else if (retrying) giveUpRetry();
      else return failCall(second);
    }
  }

  if (fallback) ({ injection, truncated } = firstSeen);
  const checked = fallback ? firstChecked
    : checkAnswer(final, { entries, appId, now: clock(), names, isStrong: text => Boolean(isStrong(text)), question });
  redactions += checked.redactions;
  injection ||= checked.injection; // T208: 기록 속 지시 문장을 옮긴 답 문장도 주입 의심이다
  if (truncated) notices.add("truncated");
  const looked = entries.slice(0, fallback ? firstSeen.entries : entries.length).filter(entry => !entry.rejected).map(entry => ({ tool: entry.tool, label: lookupLabel(entry, names) }));
  let body = sent.join("\n\n<<<두 번째 호출>>>\n\n");
  while (encoder.encode(body).byteLength > PAYLOAD_MAX_BYTES) body = body.slice(0, Math.floor(body.length * 0.9));
  let done;
  try {
    done = await rpc(env, "finish_chat_answer", {
      p_message: message,
      p_answer: { sentences: checked.sentences, evidence: checked.evidence, looked, notices: [...notices],
        unknown: checked.unknown, off_topic: checked.off_topic, injection_suspected: injection, used_ai_report: checked.used_ai_report },
      p_payload: { body, sha256: await sha256(body), redactions },
      p_usage: { ...usage, prompt_version: CHAT_PROMPT_VERSION },
    }, timing);
  } catch {
    return fail("interrupted");
  }
  if (!done?.message) return interrupted();
  await stream.event("answer", { message: done.message, usage: done.usage ?? null });
}
