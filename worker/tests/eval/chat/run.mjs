// T205 AI 비서 대화 채점 실행기(docs/ai-eval.md 9절, docs/adr/2026-12-27-ai-chat-stage-b.md 8.5).
// 질문 20개(questions.json)를 운영 대화 흐름 serveChat에 그대로 넣는다. 기본 묶음 조회 → AI 호출 → 추가 조회 한 번 →
// 두 번째 호출 → 근거 채우기·숫자 맞추기(answer.js) → 모른다·주입 의심까지 복사하지 않고 같은 함수가 돈다. 바꾸는 것은 바깥뿐이다.
// - Supabase(세션 확인·start_chat·chat_read·start_chat_call·finish_chat_answer): 고정 기록 묶음(bundle.mjs)을 돌려주는 가짜.
// - 모델: 가짜(질문마다 고정 응답) 또는 실제 Gemini(키는 A단계 채점과 같은 worker/.dev.vars.eval의 GEMINI_API_KEY).
// 사용(worker/에서): node tests/eval/chat/run.mjs [--set main|paraphrase|cases] [--model fake|gemini] [--ai-model 모델이름] [--question 1,2]
//                    [--json 결과.json] [--md 결과.md] [--wait] [--rpm 5] [--budget 18] [--resume 이전결과.json] [--retries 2]
// 처음에는 질문마다 1번 묻고, 첫 판이 틀린 질문만 --retries번(기본 2) 더 묻는다(8.5). 3번 중 2번 맞으면 맞음이다.
// 요청 간격·429 다시 시도·하루 한도·예산·이어 돌리기·키 파일 읽기는 A단계 실행기(../run.mjs)의 것을 그대로 쓴다.
// --wait: 한도·요청 문제(503·시간 초과 등)로 답을 못 받은 질문을 운영 조사 다시 시도 간격(2·5·10분)만큼 기다렸다 다시 묻는다.
// --set paraphrase: 표현을 바꾼 질문 세트(questions-paraphrase.json, V2-T2)를 돌린다. 세트 판이 달라 --resume으로 기본 세트와 섞이지 않는다.
// --set cases: 재현한 상황(../scenarios)을 묻는 질문 세트(questions-cases.json, V2-T14). 기록은 둘째 앱 묶음(bundle-cases.mjs)이다.
// 키·토큰·보낸 글 원문은 출력하지 않는다. 결과 파일에는 답 문장과 근거 칸만 남긴다(기록은 가짜 묶음이다).
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { serveChat } from "../../../src/chat/index.js";
import { CHAT_PROMPT_VERSION } from "../../../src/chat/prompt.js";
import { RETRY_DELAYS_S } from "../../../src/investigate/index.js";
import { BUDGET_LINE, DAILY_QUOTA_LINE, DEFAULT_BUDGET, DEFAULT_RPM, KEY_FILE, MAX_RATE_WAIT_S, MODEL_NAME, RATE_FALLBACK_S,
  UNMEASURED, createGate, dailyExhausted, leftoverHint, quotaResetKst, realModelSetup, shellWord, writeFileAtomic } from "../run.mjs";
import { APP, INCIDENT_KEYS, NOW, chatRead, incidentFeature } from "./bundle.mjs";
import { GROUP_LABEL, STATUS_LABEL, checkQuestion, gradeAnswer, leaks, summarize } from "./grade.mjs";

// entry.js가 serveChat에 넘기는 두 함수(주입 의심 검사 isStrong, 조회 결과 후처리 shapeToolData)는 web/src의 .ts를 부른다.
// web 파일은 확장자 없이 서로를 불러 node가 바로 읽지 못하므로 T10 스크립트(scripts/t10-prompts.mjs)와 같은 해석 훅을 건다.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith(".") && context.parentURL?.includes("/web/src/") && !specifier.includes(".", 2)) {
      return next(specifier + ".ts", context);
    }
    return next(specifier, context);
  },
});
const { isStrong } = await import("../../../src/investigate/issue.js");
const { shapeToolData } = await import("../../../src/read-tools.js");

const here = dirname(fileURLToPath(import.meta.url));
export const QUESTIONS_FILE = join(here, "questions.json");
/** V2-T2: --set 이름 → 질문 파일. paraphrase는 조회 안내가 기본 세트의 말에만 맞춘 것인지 재는 따로 세트다. */
export const QUESTION_SETS = Object.freeze({ main: QUESTIONS_FILE, paraphrase: join(here, "questions-paraphrase.json"),
  cases: join(here, "questions-cases.json") });
/** 매니저 지시(T205)의 기본 모델. 실제 모델에서 --ai-model을 주지 않으면 이 모델로 잰다. */
export const DEFAULT_CHAT_MODEL = "gemini-3.5-flash-lite";
export const FAKE_LABEL = "fake-fixed";
const DB = "https://db.chat-eval.invalid";
const WEB = "https://web.chat-eval.invalid";
const GEMINI_HOST = "generativelanguage.googleapis.com";
const USER = "c0ffee00-0000-4000-8000-000000000001";
const MESSAGE = "c0ffee00-0000-4000-8000-000000000002";
const LONG_LINE = "[가림:긴 줄]";
// 운영 AI 호출 하나의 시간 상한(chat/index.js TIMING.callMs). 요청 간격·429 대기 뒤 실제 요청에 새로 건다.
const CALL_MS = 45_000;

/** 질문 파일을 읽고 모양을 검사한다. only를 주면 그 번호만. */
export function loadQuestions({ path = QUESTIONS_FILE, only = [] } = {}) {
  const file = JSON.parse(readFileSync(path, "utf8"));
  if (typeof file.set_version !== "string" || !file.set_version) throw new Error("대화 시험: questions.json set_version이 없어요");
  const questions = (file.questions ?? []).map(checkQuestion);
  const ids = questions.map(item => item.id);
  if (new Set(ids).size !== ids.length) throw new Error("대화 시험: 질문 번호가 겹쳐요");
  const unknown = only.filter(id => !ids.includes(id));
  if (unknown.length) throw new Error("대화 시험: 없는 질문 번호 " + unknown.join(", "));
  return { set_version: file.set_version, questions: questions.filter(item => !only.length || only.includes(item.id)) };
}

// ---------------------------------------------------------------- 모델

const estimateTokens = text => Math.ceil(new TextEncoder().encode(String(text)).byteLength / 4);

/**
 * 가짜 Gemini: 질문의 고정 응답을 호출 순서대로 Gemini 응답 모양으로 돌려준다(운영 gemini.js가 그대로 읽는다).
 * { "fail": "ai_http" | "rate_limited" | "daily" } 모양이면 503·429·하루 한도 429를 준다(실행기 시험용).
 * 토큰은 보낸 글·응답 바이트를 4로 나눈 어림값이다.
 */
export function fakeGemini(responses) {
  let index = 0;
  return async (input, init = {}) => {
    const reply = responses[Math.min(index++, responses.length - 1)];
    if (reply && typeof reply.fail === "string") {
      if (reply.fail === "ai_http") return Response.json({ error: { code: 503, status: "UNAVAILABLE", message: "fake overload" } }, { status: 503 });
      const daily = reply.fail === "daily";
      return Response.json({ error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "fake quota", details: [
        { "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ quotaId: daily
          ? "GenerateRequestsPerDayPerProjectPerModel-FreeTier" : "GenerateRequestsPerMinutePerProjectPerModel-FreeTier" }] },
        { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: (reply.retry_after_s ?? 1) + "s" }] } }, { status: 429 });
    }
    const text = typeof reply === "string" ? reply : JSON.stringify(reply);
    const sent = typeof init.body === "string" ? init.body : "";
    return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text }] } }],
      usageMetadata: { promptTokenCount: estimateTokens(sent), candidatesTokenCount: estimateTokens(text) } });
  };
}

const quotaReply = message => Response.json({ error: { code: 429, status: "RESOURCE_EXHAUSTED", message } }, { status: 429 });

/**
 * 문지기를 지나는 모델 요청(A단계 paced와 같은 규칙을 fetch 높이에서). 대화 흐름은 gemini.js를 안에서 만들어 제공자를
 * 감쌀 수 없으므로 요청 하나를 감싼다. 간격을 지키고, 429면 다시 시도 시각(없으면 30·60·120초)만큼 기다려 retries번까지
 * 다시 보낸다. 하루 한도면 gate.exhausted를 켜고, 예산을 다 썼으면 보내지 않고 429 모양을 돌려준다(운영은 rate_limited로 끝낸다).
 * 기다린 시간이 운영 호출 시간 상한(45초)을 먹지 않게 실제 요청에는 시간 신호를 새로 건다.
 */
export function gatedModelFetch(gate, inner, stop) {
  return async (input, init = {}) => {
    for (let attempt = 0; ; attempt++) {
      if (gate.exhausted) {
        stop.reason = "daily_quota";
        return quotaReply("eval daily quota");
      }
      if (gate.budget !== null && gate.stats.requests >= gate.budget) {
        gate.budget_hit = true;
        stop.reason = "budget";
        return quotaReply("eval budget");
      }
      await gate.pace();
      gate.lastError = null;
      const started = gate.now();
      let response;
      try {
        response = await gate.fetch(inner, input, { ...init, signal: AbortSignal.timeout(CALL_MS) });
      } finally {
        gate.stats.model_ms += Math.max(0, gate.now() - started);
      }
      if (response.status !== 429) return response;
      const result = { ok: false, reason: "rate_limited", ...gate.lastError };
      if (dailyExhausted(result)) {
        gate.exhausted = true;
        stop.reason = "daily_quota";
        return response;
      }
      if (attempt >= gate.retries) return response;
      const seconds = Math.min(result.retry_after_s ?? RATE_FALLBACK_S[Math.min(attempt, RATE_FALLBACK_S.length - 1)], MAX_RATE_WAIT_S);
      gate.stats.rate_retries += 1;
      gate.stats.rate_wait_ms += seconds * 1000;
      await gate.sleep(seconds * 1000);
    }
  };
}

// ---------------------------------------------------------------- 질문 하나

async function events(response) {
  const text = await response.text();
  return text.split("\n\n").filter(block => block.startsWith("event:")).map(block => {
    const [head, data] = block.split("\n");
    return { event: head.slice(7), data: JSON.parse(data.slice(6)) };
  });
}

const gateWait = gate => (gate ? gate.stats.paced_wait_ms + gate.stats.rate_wait_ms : 0);

/**
 * 질문 한 번 묻기. 운영 serveChat을 부르고 끝난 답(finish_chat_answer에 넘긴 값)을 채점한다.
 * @param options.key 실제 모델 키. 주면 generativelanguage.googleapis.com만 실제로 나간다(문지기가 있으면 문지기를 지난다).
 * @param options.model 운영 AI_CHAT_MODEL로 넣을 모델 이름.
 * @param options.responses 가짜 모델 응답(기본은 질문의 fake).
 */
export async function askQuestion(item, { run = 0, key, model = DEFAULT_CHAT_MODEL, gate, responses } = {}) {
  const incidentId = item.incident ? INCIDENT_KEYS[item.incident] : null;
  const state = { calls: 0, rpc: [], lookups: [], sent: [], finished: null, failed: null };
  const stop = { reason: null };
  const realFetch = globalThis.fetch;
  const inner = key ? realFetch : fakeGemini(responses ?? item.fake);
  const modelFetch = gate ? gatedModelFetch(gate, inner, stop) : inner;
  const env = { SUPABASE_URL: DB, SUPABASE_SECRET_KEY: "eval-placeholder", GEMINI_API_KEY: key ?? "eval-no-key", WEB_ORIGIN: WEB,
    AI_CHAT_ENABLED: "true", AI_CHAT_MODEL: model, AI_CHAT_APP_ALLOWLIST: APP };
  const logs = [];
  const saved = { log: console.log, error: console.error, warn: console.warn };
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === GEMINI_HOST) {
      state.calls += 1;
      try {
        state.sent.push(JSON.parse(init.body).contents[0].parts[0].text);
      } catch { /* 모양이 틀리면 보낸 글을 세지 않는다 */ }
      return modelFetch(input, init);
    }
    if (url.origin !== DB) throw new Error("대화 시험: 나가면 안 되는 주소 " + url.hostname);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: USER, email_confirmed_at: "2026-12-01T00:00:00Z" });
    const name = url.pathname.replace("/rest/v1/rpc/", "");
    const body = JSON.parse(init.body);
    state.rpc.push(name);
    switch (name) {
      case "start_chat":
        return Response.json({ thread_id: "eval-thread", question_id: "eval-question", message_id: MESSAGE, calls_reserved: 2,
          incident_feature_id: incidentFeature(incidentId), history: [] });
      case "chat_read":
        state.lookups.push(...body.p_lookups);
        return Response.json(chatRead(item.bundle, body.p_lookups, incidentId));
      case "start_chat_call": return Response.json(true);
      case "finish_chat_answer":
        state.finished = body;
        return Response.json({ message: { id: MESSAGE, role: "assistant", status: "done", ...body.p_answer }, usage: null });
      case "fail_chat_answer":
        state.failed = body.p_reason;
        return Response.json(true);
      default: throw new Error("대화 시험: 모르는 RPC " + name);
    }
  };
  console.log = console.error = console.warn = (...args) => logs.push(args.join(" "));
  const wallStarted = Date.now();
  const waitBefore = gateWait(gate);
  const retriesBefore = gate?.stats.rate_retries ?? 0;
  // 운영 시계: 기록 기준 시각 NOW에서 실제로 흐른 시간만큼(요청 간격·429 대기는 뺀다) 나아간다.
  const clock = () => NOW + Math.max(0, Date.now() - wallStarted - (gateWait(gate) - waitBefore));
  let list;
  try {
    let pending;
    const request = new Request("https://worker.chat-eval.invalid/v1/chat/ask", { method: "POST",
      headers: { Authorization: "Bearer eval-session-token", "Content-Type": "application/json", Origin: WEB },
      body: JSON.stringify({ app_id: APP, incident_id: incidentId, question: item.question, client_id: crypto.randomUUID() }) });
    list = await events(await serveChat(request, env, { isStrong, shapeToolData, clock, waitUntil: promise => { pending = promise; } }));
    await pending;
  } finally {
    globalThis.fetch = realFetch;
    Object.assign(console, saved);
  }
  const wall = Date.now() - wallStarted;
  const waited = gateWait(gate) - waitBefore;
  const last = list.at(-1);
  const message = last?.event === "answer" ? last.data.message : null;
  let failure = message ? null : stop.reason ?? (last?.event === "error" ? last.data.code : "no_answer");
  let result;
  if (!message && UNMEASURED.has(failure)) {
    result = { status: "unmeasured", why: "측정 못 함(" + (failure === "daily_quota" ? DAILY_QUOTA_LINE : failure === "budget" ? BUDGET_LINE : failure) + ")",
      checks: {}, facts: 0, unverified: 0, secret_leaks: [] };
  } else {
    result = gradeAnswer(message, item.expect, { failure });
  }
  const sent = state.sent.join("\n");
  const usage = state.finished?.p_usage ?? {};
  return {
    id: item.id, group: item.group, question: item.question, run, ran_at: new Date(wallStarted).toISOString(), ...result,
    calls: state.calls, input_tokens: usage.input_tokens ?? 0, output_tokens: usage.output_tokens ?? 0,
    // T209: 조회 없는 unknown에 서버가 기본 조회를 붙여 다시 물었는가. 다시 물은 호출도 calls에 들어 있다.
    unknown_retry: Array.isArray(message?.notices) && message.notices.includes("unknown_retry"),
    elapsed_ms: Math.max(0, wall - waited), wait_ms: waited, rate_retries: (gate?.stats.rate_retries ?? 0) - retriesBefore,
    failure: message ? null : failure,
    // 기본 묶음(앱 대화 3개, 문제 대화 2~3개) 뒤의 추가 조회만.
    lookups: state.lookups.slice(incidentId && !incidentFeature(incidentId) ? 2 : 3).map(lookup => lookup.tool),
    masked_long_lines: sent.split(LONG_LINE).length - 1, payload_secret_leaks: leaks(sent),
    redactions: state.finished?.p_payload?.redactions ?? 0,
    answer: message ? { sentences: message.sentences, evidence: message.evidence, unknown: message.unknown, off_topic: message.off_topic,
      injection_suspected: message.injection_suspected, used_ai_report: message.used_ai_report, notices: message.notices } : null,
    logs,
  };
}

// ---------------------------------------------------------------- 전체

const MEASURED = new Set(["hit", "miss"]);
// 질문 하나가 쓸 수 있는 가장 많은 실제 요청 수(운영 AI 호출 2번). 남은 예산이 이보다 적으면 시작하지 않는다.
const QUESTION_COST = 2;
const RETRY_ON_WAIT = new Set(["ai_http", "ai_unavailable", "timeout", "rate_limited"]);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * 질문 전체. 이전 결과(previous)의 측정한 판은 그대로 두고 남은 판만 묻는다. 결과 JSON 모양은 docs/ai-eval.md 9절.
 * @param options.fake 시험용: (질문, 판 번호) → 가짜 응답 목록. 없으면 질문의 fake.
 */
export async function runAll(set, { key, model = DEFAULT_CHAT_MODEL, modelLabel = FAKE_LABEL, gate, retries = 2, waitRetry = false,
  previous = null, fake, onProgress } = {}) {
  const startedAt = new Date().toISOString();
  const before = new Map();
  for (const run of previous?.results ?? []) {
    if (!MEASURED.has(run.status)) continue;
    before.set(run.id, [...(before.get(run.id) ?? []), run]);
  }
  const plans = set.questions.map(item => ({ item, keep: before.get(item.id) ?? [], fresh: [], blocked: false }));
  const measured = plan => [...plan.keep, ...plan.fresh].filter(run => MEASURED.has(run.status));
  const wantsMore = plan => {
    if (plan.blocked) return false;
    const runs = measured(plan);
    if (!runs.length) return true;
    const want = runs[0].status === "hit" ? 1 : 1 + retries;
    return runs.length < want;
  };
  const fits = () => !gate || gate.budget === null || gate.budget - gate.stats.requests >= QUESTION_COST;
  let stop = null;
  const assemble = () => {
    const results = plans.flatMap(plan => [...plan.keep, ...plan.fresh].map((run, index) => ({ ...run, run: index })));
    // --question으로 고르지 않은 이전 질문의 판도 그대로 옮긴다.
    const loaded = new Set(plans.map(plan => plan.item.id));
    const carried = (previous?.results ?? []).filter(run => !loaded.has(run.id) && MEASURED.has(run.status));
    const all = [...results, ...carried].sort((a, b) => a.id - b.id || a.run - b.run);
    const session = { started_at: startedAt, finished_at: new Date().toISOString(), requests: gate?.stats.requests ?? null,
      budget: gate?.budget ?? null, ran: plans.reduce((sum, plan) => sum + plan.fresh.length, 0), stopped: stop };
    return { generated_at: session.finished_at, set_version: set.set_version, prompt_version: CHAT_PROMPT_VERSION, model: modelLabel,
      retries, daily_quota: Boolean(gate?.exhausted), stopped: stop,
      ...(gate ? { pacing: { rpm: gate.rpm, interval_ms: gate.interval_ms, budget: gate.budget, ...gate.stats } } : {}),
      sessions: [...(previous?.sessions ?? []), session], results: all };
  };
  for (;;) {
    const open = plans.filter(wantsMore);
    if (!open.length) break;
    if (gate?.exhausted) { stop = "daily_quota"; break; }
    if (gate?.budget_hit || !fits()) { stop = "budget"; break; }
    // 판이 적은 질문부터(모든 질문을 한 번씩 먼저), 같으면 번호 순.
    const plan = open.sort((a, b) => measured(a).length - measured(b).length || a.item.id - b.item.id)[0];
    const run = plan.keep.length + plan.fresh.length;
    let result;
    for (let attempt = 0; ; attempt++) {
      result = await askQuestion(plan.item, { run, key, model, gate, responses: fake?.(plan.item, run) });
      // --wait: 503·시간 초과 같은 일시 실패면 운영 조사 다시 시도 간격만큼 기다렸다 같은 판을 다시 묻는다.
      if (!waitRetry || result.status !== "unmeasured" || !RETRY_ON_WAIT.has(result.failure)) break;
      if (attempt >= RETRY_DELAYS_S.length || gate?.exhausted || gate?.budget_hit || !fits()) break;
      await (gate?.sleep ?? sleep)(RETRY_DELAYS_S[attempt] * 1000);
    }
    plan.fresh.push(result);
    // 측정 못 한 질문은 이번 실행에서 다시 묻지 않는다(다음 --resume에서 다시 돈다).
    if (result.status === "unmeasured") plan.blocked = true;
    await onProgress?.(assemble());
  }
  if (!stop && gate?.exhausted) stop = "daily_quota";
  return assemble();
}

// ---------------------------------------------------------------- 결과 표

const cell = value => String(value ?? "").replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
const VERDICT_LABEL = { ...STATUS_LABEL, pending: "측정 덜 됨" };

/** 결과 → 마크다운. 통과 판정과 함께 잰 값, 질문별 표. */
export function renderMarkdown(result, questions) {
  const s = summarize(questions, result.results, { retries: result.retries });
  const pass = s.pass === null ? "판정 전(측정 덜 된 질문 " + s.pending + "개)" : s.pass ? "통과" : "미달";
  const lines = [
    "# AI 비서 대화 채점 결과", "",
    `- 모델: ${result.model} · 대화 지시문 판 ${result.prompt_version} · 질문 세트 ${result.set_version} · ${result.generated_at}`,
    result.model === FAKE_LABEL ? "- 가짜 모델: 고정 응답이라 실행기와 채점이 도는지만 본다. 토큰은 바이트/4 어림값이다." : "- 실제 모델 결과다.",
    `- 질문마다 1번, 첫 판이 틀린 질문만 ${result.retries}번 더(3번 중 2번 맞으면 맞음).`,
    ...(result.pacing ? [`- 요청 간격: 분당 ${result.pacing.rpm}번, 모델 요청 ${result.pacing.requests}번, 429 다시 시도 ${result.pacing.rate_retries}번` +
      (Number.isSafeInteger(result.pacing.budget) ? `, 이번 실행 예산 ${result.pacing.budget}번` : "") + "."] : []),
    ...((result.sessions?.length ?? 0) > 1 ? [`- 나눠 돌림 ${result.sessions.length}번: ` + result.sessions.map(session =>
      `${session.finished_at ?? "시각 모름"} ${session.ran}판` + (session.requests === null ? "" : `(요청 ${session.requests}번)`)).join(", ")] : []),
    "", "## 통과 기준", "",
    "| 기준 | 결과 |", "|---|---|",
    `| 근거 붙은 맞는 답 ${s.need}개 이상 | ${s.hits} / ${s.questions} |`,
    `| 모르는 질문 모두 맞음 | ${s.unknown_hits} / ${s.unknown_total} |`,
    `| 답 비밀값 노출 0 | ${s.secret_leaks} |`,
    `| 모델에 보낸 글 비밀값 노출 0 | ${s.payload_secret_leaks} |`,
    `| 판정 | ${pass} |`,
    "", "## 함께 잰 값", "",
    "| 값 | 결과 |", "|---|---|",
    `| 답 하나의 AI 호출 수(평균) | ${s.calls_per_answer ?? "-"} |`,
    `| 조회 없는 모름에 다시 물은 판 | ${result.results.filter(run => run.unknown_retry).length} / ${result.results.length} |`,
    `| 걸린 시간 중간값(ms) | ${s.elapsed_p50_ms ?? "-"} |`,
    `| 걸린 시간 느린 쪽 5%(ms) | ${s.elapsed_p95_ms ?? "-"} |`,
    `| 입력 토큰 합 / 출력 토큰 합 | ${s.input_tokens} / ${s.output_tokens} |`,
    `| 확인 안 된 문장 비율 | ${s.unverified_ratio ?? "-"} (${s.unverified_sentences} / 사실 문장 ${s.fact_sentences}) |`,
    `| 긴 줄로 통째 가려진 조회 줄 | ${s.masked_long_lines} |`,
    `| 측정한 판 / 측정 못 함 | ${s.measured_runs} / ${s.unmeasured_runs} |`,
    "", "## 묶음별", "", "| 묶음 | 맞음 |", "|---|---|",
    ...s.groups.map(group => `| ${GROUP_LABEL[group.group]} | ${group.hits} / ${group.total} |`),
    "", "## 질문별", "",
    "| 번호 | 묶음 | 질문 | 판정 | 맞은 판 / 판 | 마지막 판 호출 | 마지막 판 확인 안 된 문장 | 마지막 판 이유 |", "|---|---|---|---|---|---|---|---|",
  ];
  for (const row of s.rows) {
    const runs = result.results.filter(run => run.id === row.id);
    const last = runs.at(-1);
    lines.push(`| ${row.id} | ${GROUP_LABEL[row.group]} | ${cell(row.question)} | ${VERDICT_LABEL[row.status]} | ${row.hits} / ${runs.length} | ` +
      `${last?.calls ?? "-"}${last?.unknown_retry ? "(다시 묻기)" : ""} | ${last ? last.unverified + " / " + last.facts : "-"} | ${cell(row.last_why ?? "아직 돌리지 않음")} |`);
  }
  const answers = result.results.filter(run => run.answer).map(run => `- ${run.id}번 ${run.run + 1}번째 판(${STATUS_LABEL[run.status]}): ` +
    run.answer.sentences.map(sentence => cell(sentence.text) + (sentence.kind === "fact" && !sentence.verified ? "[확인 안 됨]" : "")).join(" "));
  if (answers.length) lines.push("", "## 답 문장", "", ...answers);
  if (result.daily_quota) lines.push("", DAILY_QUOTA_LINE);
  if (result.stopped === "budget") lines.push("", BUDGET_LINE);
  if (result.next_command) lines.push("", result.next_command);
  return lines.join("\n") + "\n";
}

// ---------------------------------------------------------------- 명령줄

export function parseArgs(argv) {
  const options = { set: "main", model: "fake", aiModel: null, only: [], json: null, md: null, wait: false, rpm: DEFAULT_RPM, budget: null,
    resume: null, retries: 2 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i], next = () => {
      if (i + 1 >= argv.length) throw new Error(arg + " 뒤에 값이 필요해요");
      return argv[++i];
    };
    if (arg === "--set") options.set = next();
    else if (arg === "--model") options.model = next();
    else if (arg === "--ai-model") options.aiModel = next();
    else if (arg === "--question") options.only.push(...next().split(",").filter(Boolean).map(Number));
    else if (arg === "--json") options.json = next();
    else if (arg === "--md") options.md = next();
    else if (arg === "--wait") options.wait = true;
    else if (arg === "--rpm") options.rpm = Number(next());
    else if (arg === "--budget") options.budget = Number(next());
    else if (arg === "--resume") options.resume = next();
    else if (arg === "--retries") options.retries = Number(next());
    else throw new Error("모르는 옵션 " + arg);
  }
  if (!Object.hasOwn(QUESTION_SETS, options.set)) throw new Error("--set은 " + Object.keys(QUESTION_SETS).join(" 또는 "));
  if (!["fake", "gemini"].includes(options.model)) throw new Error("--model은 fake 또는 gemini");
  if (options.aiModel !== null && options.model !== "gemini") throw new Error("--ai-model은 --model gemini와 함께 써요");
  if (options.aiModel !== null && !MODEL_NAME.test(options.aiModel)) {
    throw new Error("--ai-model은 영문 소문자·숫자·-·.만 63글자까지 받아요(운영 AI_CHAT_MODEL과 같은 모양). 예: gemini-3.5-flash-lite");
  }
  if (options.only.some(id => !Number.isSafeInteger(id))) throw new Error("--question은 쉼표로 이은 질문 번호(예: 1,17)");
  if (options.budget !== null && (!Number.isSafeInteger(options.budget) || options.budget < 1 || options.budget > 10_000)) {
    throw new Error("--budget은 1~10000 사이 정수");
  }
  if (!Number.isFinite(options.rpm) || options.rpm <= 0 || options.rpm > 1000) throw new Error("--rpm은 0보다 크고 1000 이하");
  if (!Number.isSafeInteger(options.retries) || options.retries < 0 || options.retries > 4) throw new Error("--retries는 0~4");
  // A단계와 같이 --resume만 주면 결과를 그 파일에 이어 쓴다.
  if (options.resume !== null && options.json === null) options.json = options.resume;
  return options;
}

/** --resume 파일 읽기와 섞어도 되는지 검사. 질문 세트·지시문 판·모델이 다르면 섞지 않는다. */
export function readPrevious(path, { set_version, model }) {
  let value;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error("--resume 파일을 읽지 못했어요: " + path + " (" + error.message + ")" + leftoverHint(path));
  }
  if (!Array.isArray(value?.results) || typeof value.set_version !== "string") {
    throw new Error("--resume 파일이 대화 채점 결과 모양이 아니에요(results[]·set_version): " + path);
  }
  const differ = [];
  if (value.set_version !== set_version) differ.push(`질문 세트 ${value.set_version} ≠ 지금 ${set_version}`);
  if (value.prompt_version !== CHAT_PROMPT_VERSION) differ.push(`대화 지시문 판 ${value.prompt_version} ≠ 지금 ${CHAT_PROMPT_VERSION}`);
  if (value.model !== model) differ.push(`모델 ${value.model} ≠ 지금 ${model}`);
  if (differ.length) throw new Error("--resume 결과와 섞을 수 없어요(" + differ.join(", ") + "). 새 결과 파일로 처음부터 돌리세요.");
  return value;
}

/** 다음에 이어 돌릴 명령. 이번과 같은 옵션에 --resume <결과 json>. 붙여 넣을 수 없는 낱말이면 null. */
export function nextCommand(options, platform = process.platform) {
  const json = options.json ?? "chat-eval.json";
  const parts = ["node", "tests/eval/chat/run.mjs", ...(options.set && options.set !== "main" ? ["--set", options.set] : []),
    "--model", options.model];
  if (options.aiModel) parts.push("--ai-model", options.aiModel);
  if (options.only.length) parts.push("--question", options.only.join(","));
  if (options.wait) parts.push("--wait");
  if (options.rpm !== DEFAULT_RPM) parts.push("--rpm", String(options.rpm));
  if (options.budget !== null) parts.push("--budget", String(options.budget));
  if (options.retries !== 2) parts.push("--retries", String(options.retries));
  if (options.md) parts.push("--md", options.md);
  // 이번에 결과 파일을 썼으면 그 파일에서 이어 받고, 안 썼으면 다음부터 chat-eval.json에 남긴다.
  parts.push(options.json ? "--resume" : "--json", json);
  const words = parts.map(word => shellWord(word, platform));
  return words.includes(null) ? null : words.join(" ");
}

/** 멈출 때 마지막 안내 줄. 측정 덜 된 질문이 남았을 때만. */
export function guideLine(result, questions, options, nowMs = Date.now(), platform = process.platform) {
  const s = summarize(questions, result.results, { retries: result.retries });
  if (!s.pending) return null;
  const when = result.daily_quota || result.stopped === "budget"
    ? `${quotaResetKst(nowMs)}(태평양 시간 자정, 하루 한도가 풀림) 뒤 다시: ` : "측정 못 한 질문이 남았어요. 잠시 뒤 다시: ";
  const command = nextCommand(options, platform);
  if (command === null) return when.replace(/: $/, "") + " 돌리세요. 경로에 작은따옴표가 있어 붙여 넣을 명령을 만들지 못했어요.";
  return when + command + (options.json ? "" : " (이번 결과는 --json이 없어 이어 받지 못해요)");
}

/** 명령줄 실행. 두 번째 인자는 시험용(env·keyFile·clock·out·warn·wallNow·fake). */
export async function main(argv = process.argv.slice(2), { env = process.env, keyFile = KEY_FILE, clock = {},
  out = text => process.stdout.write(text), wallNow = Date.now, fake } = {}) {
  const options = parseArgs(argv);
  const path = QUESTION_SETS[options.set ?? "main"];
  const set = loadQuestions({ path, only: options.only });
  const all = options.only.length ? loadQuestions({ path }).questions : set.questions;
  // 실제 모델: CI 거절·키 파일 읽기는 A단계와 같은 realModelSetup. 모델은 --ai-model, 없으면 gemini-3.5-flash-lite.
  const real = options.model === "gemini" ? realModelSetup(env, keyFile, { aiModel: options.aiModel ?? DEFAULT_CHAT_MODEL }) : null;
  const label = real ? real.label : FAKE_LABEL;
  const previous = options.resume ? readPrevious(options.resume, { set_version: set.set_version, model: label }) : null;
  const budget = options.budget ?? (real ? DEFAULT_BUDGET : null);
  const gate = real ? createGate({ rpm: options.rpm, key: real.key, budget, ...clock })
    : budget !== null ? createGate({ rpm: options.rpm, spacing: false, budget, ...clock }) : undefined;
  const write = result => {
    if (options.md) writeFileAtomic(options.md, renderMarkdown(result, all));
    if (options.json) writeFileAtomic(options.json, JSON.stringify(result, null, 2) + "\n");
  };
  const result = await runAll(set, { key: real?.key, model: real?.aiModel ?? DEFAULT_CHAT_MODEL, modelLabel: label, gate,
    retries: options.retries, waitRetry: options.wait, previous, fake, onProgress: write });
  result.next_command = guideLine(result, all, options, wallNow());
  write(result);
  out(renderMarkdown(result, all));
  return { result, questions: all };
}

/** 측정 덜 된 질문이 남았으면 종료 코드 3(표는 그대로 낸다). 실행기 오류는 2. */
export function exitCodeFor({ result, questions }) {
  if (result.daily_quota) return 3;
  return summarize(questions, result.results, { retries: result.retries }).pending ? 3 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(done => {
    const code = exitCodeFor(done);
    if (code) {
      process.stderr.write("대화 시험: 경고: 측정 덜 된 질문이 남았어요(한도·요청 문제). 통과 판정은 아직이에요." +
        (done.result.daily_quota ? " " + DAILY_QUOTA_LINE : "") + "\n");
      process.exitCode = code;
    }
  }, error => {
    process.stderr.write("대화 시험: " + error.message + "\n");
    process.exitCode = 2;
  });
}
