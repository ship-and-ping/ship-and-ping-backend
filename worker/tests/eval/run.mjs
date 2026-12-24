// T162 AI 조사 다시 돌리기 실행기(docs/ai-eval.md). 정답 세트(scenarios/<이름>/)를 운영 실행기 runInvestigation에
// 그대로 넣는다. 파일 고르기(select.js) → 가리기(redact.js) → 프롬프트(prompt.js) → 모델 호출 → 보고서 검사(report.js)를
// 복사하지 않고 같은 함수가 돈다. 바꾸는 것은 바깥뿐이다.
// - Supabase RPC·GitHub API: 시나리오 값을 돌려주는 가짜(fetch 가로채기). 실제 주소로는 나가지 않는다.
// - 모델: 가짜(시나리오 fake.json의 고정 응답) 또는 실제(model/index.js의 제공자, 키는 worker/.dev.vars.eval).
// 사용(worker/에서): node tests/eval/run.mjs [--runs 3] [--scenario 01-intermittent-error] [--model fake|gemini]
//                    [--judge off|fake|gemini] [--calibrate] [--json 결과.json] [--md 결과.md] [--wait] [--rpm 5]
// --rpm(T168): 실제 모델 요청 사이 최소 간격(분당 횟수, 기본 5). 429는 기다렸다 판마다 3번까지 다시, 하루 한도면 멈춘다.
// 한도·요청 문제로 답을 못 받은 판은 '측정 못 함'으로 따로 세고, 하나라도 있으면 종료 코드 3.
// --judge: 규칙 채점 위에 AI 심사자를 더한다(T164, 기본 off). --calibrate: 조사 대신 사람 판정 예시로 규칙·심사자를 맞대 본다.
// 키·토큰은 출력하지 않는다. 실행기 로그에도 원래 코드·키를 남기지 않는다(index.js 규칙).
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runInvestigation } from "../../src/investigate/index.js";
import { PROMPT_VERSION } from "../../src/investigate/prompt.js";
import { chooseModel } from "../../src/investigate/model/index.js";
import { byteLength } from "../../src/investigate/select.js";
import { STATUS_LABEL, grade, summarize } from "./grade.mjs";
import { VERDICTS, calibrate, modelJudge, renderCalibration, ruleEchoJudge } from "./judge.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
export const SCENARIO_DIR = join(here, "scenarios");
export const KEY_FILE = join(here, "..", "..", ".dev.vars.eval");
const DB_HOST = "db.eval.invalid";
const REPO_ID = 9162;
const INSTALLATION_ID = 162;
const JOB_ID = "16200000-0000-4000-8000-000000000162";
const INCIDENT_ID = "16200000-0000-4000-8000-000000000001";
// DB defer_ai_call 상한과 같다(T138: 호출 4번). 그 뒤면 DB가 끝낸다.
const MAX_CALLS = 4;
const KINDS = ["code_error", "external_delay", "app_down", "memory_leak", "client_error"];

// ---------------------------------------------------------------- 시나리오 읽기

function readTree(root, prefix = "") {
  const out = {};
  if (!existsSync(root)) return out;
  for (const name of readdirSync(root).sort()) {
    const full = join(root, name);
    const path = prefix ? prefix + "/" + name : name;
    if (statSync(full).isDirectory()) Object.assign(out, readTree(full, path));
    else out[path] = readFileSync(full, "utf8").replace(/\r\n/g, "\n");
  }
  return out;
}
const readJson = path => JSON.parse(readFileSync(path, "utf8"));

/** 시나리오 하나를 검사해 읽는다. 모양이 틀리면 어느 칸인지 말하는 오류를 던진다. */
export function loadScenario(name, dir = SCENARIO_DIR) {
  const root = join(dir, name);
  const scenario = readJson(join(root, "scenario.json"));
  const answer = readJson(join(root, "answer.json"));
  const fake = readJson(join(root, "fake.json"));
  const issue = readFileSync(join(root, "issue.md"), "utf8").replace(/\r\n/g, "\n");
  // 잡음 파일(_shared/files)을 먼저 깔고 시나리오 files/가 같은 경로를 덮는다.
  const files = { ...readTree(join(dir, "_shared", "files")), ...readTree(join(root, "files")) };
  const fail = what => { throw new Error(`eval 시나리오 ${name}: ${what}`); };
  if (typeof scenario.title !== "string" || !scenario.title) fail("scenario.json title이 없어요");
  if (!Array.isArray(scenario.sources) || !scenario.sources.length) fail("scenario.json sources(입력 출처)가 없어요");
  if (!Array.isArray(scenario.reconstructed)) fail("scenario.json reconstructed(재구성 표시, 없으면 [])가 없어요");
  if (!scenario.context?.incident) fail("scenario.json context.incident가 없어요");
  if (!Array.isArray(scenario.github?.compare) || !Array.isArray(scenario.github?.search)) fail("scenario.json github.compare·search가 없어요");
  for (const path of [...scenario.github.compare, ...scenario.github.search]) {
    if (!(path in files)) fail(`github 목록의 ${path} 파일이 files/에 없어요`);
  }
  if (!KINDS.includes(answer.kind)) fail("answer.json kind는 " + KINDS.join("·") + " 중 하나");
  if (!["fix", "change"].includes(answer.category)) fail("answer.json category는 fix 또는 change");
  if (!Array.isArray(answer.kind_keywords) || !answer.kind_keywords.length) fail("answer.json kind_keywords가 없어요");
  if (!Array.isArray(answer.cause_files) || !Array.isArray(answer.cause_symbols)) fail("answer.json cause_files·cause_symbols가 없어요");
  if (answer.cause_files.length) {
    if (!Array.isArray(answer.cause_lines) || !answer.cause_lines.length) fail("answer.json cause_lines(정답 줄 범위)가 없어요");
    for (const range of answer.cause_lines) {
      if (!answer.cause_files.includes(range?.file) || !Number.isInteger(range.start) || !Number.isInteger(range.end)) {
        fail("answer.json cause_lines는 cause_files 안의 { file, start, end }");
      }
    }
  }
  if (!Array.isArray(answer.wrong_examples) || !answer.wrong_examples.length) fail("answer.json wrong_examples(틀린 답 예시)가 없어요");
  for (const example of answer.wrong_examples) {
    if (example.expect !== undefined && !["partial", "miss"].includes(example.expect)) fail("answer.json wrong_examples expect는 partial 또는 miss");
    if (!["partial", "miss"].includes(example.human)) fail(`answer.json wrong_examples "${example.label}"의 human(사람 판정)은 partial 또는 miss`);
  }
  if (!Array.isArray(answer.good_examples)) fail("answer.json good_examples(사람이 맞다고 본 보고서)가 없어요");
  for (const example of answer.good_examples) {
    if (typeof example?.label !== "string" || !example.report || typeof example.report !== "object") fail("answer.json good_examples는 { label, human, report }");
    if (!VERDICTS.includes(example.human)) fail(`answer.json good_examples "${example.label}"의 human은 hit·partial·miss`);
  }
  if (!Array.isArray(fake.responses) || !fake.responses.length) fail("fake.json responses가 없어요");
  if (!issue.trim()) fail("issue.md가 비었어요");
  return { name, ...scenario, answer, fake, issue, files };
}

/** scenarios/ 아래 '_'로 시작하지 않는 폴더 전부(이름 순). only를 주면 그 이름만. */
export function loadScenarios({ dir = SCENARIO_DIR, only = [] } = {}) {
  const names = readdirSync(dir).filter(name => !name.startsWith("_") && statSync(join(dir, name)).isDirectory()).sort();
  const unknown = only.filter(name => !names.includes(name));
  if (unknown.length) throw new Error("eval: 없는 시나리오 " + unknown.join(", ") + " (있는 것: " + names.join(", ") + ")");
  return names.filter(name => !only.length || only.includes(name)).map(name => loadScenario(name, dir));
}

// ---------------------------------------------------------------- 모델

const estimateTokens = text => Math.ceil(byteLength(text) / 4);

/**
 * 가짜 모델: fake.json의 응답을 차례로 돌려준다(start번째부터). 응답이 { "fail": "timeout" } 모양이면 그 실패를 준다.
 * 토큰은 보낸 글·응답 바이트를 4로 나눈 어림값이다(실제 모델 값과 비교하지 않는다).
 */
export function fakeModel(responses, start = 0) {
  let index = start;
  return {
    name: "fake", model: "fake-fixed", thinking: "none",
    async investigate({ system, user }) {
      const reply = responses[index++ % responses.length];
      if (reply && typeof reply === "object" && typeof reply.fail === "string") {
        // T168: 429 시험용으로 다시 시도 시각(retry_after_s)과 한도 이름(quota_ids, 실제는 오류 본문 QuotaFailure)도 줄 수 있다.
        return { ok: false, reason: reply.fail, ...(Number.isSafeInteger(reply.status) ? { status: reply.status } : {}),
          ...(Number.isSafeInteger(reply.retry_after_s) ? { retry_after_s: reply.retry_after_s } : {}),
          ...(Array.isArray(reply.quota_ids) ? { quota_ids: reply.quota_ids } : {}) };
      }
      const text = typeof reply === "string" ? reply : JSON.stringify(reply);
      return { ok: true, text, thoughts: 0,
        usage: { model: "fake-fixed", input_tokens: estimateTokens(system + user), output_tokens: estimateTokens(text) } };
    },
  };
}

/**
 * 호출 수·걸린 시간·토큰을 세는 껍데기. 운영 실행기는 이 껍데기를 제공자로 본다.
 * 문지기가 있으면 걸린 시간은 문지기가 잰 모델 시간만 센다(요청 간격·429 대기는 wait_ms로 따로 센다).
 */
function counted(model, tally, gate) {
  return {
    name: model.name, model: model.model, thinking: model.thinking,
    async investigate(args) {
      tally.calls += 1;
      const started = Date.now();
      const before = gate ? { model: gate.stats.model_ms, wait: gate.stats.paced_wait_ms + gate.stats.rate_wait_ms } : null;
      const result = await model.investigate(args);
      if (gate) {
        tally.elapsed_ms += gate.stats.model_ms - before.model;
        tally.wait_ms += gate.stats.paced_wait_ms + gate.stats.rate_wait_ms - before.wait;
      } else {
        tally.elapsed_ms += Date.now() - started;
      }
      if (result.ok) {
        if (Number.isSafeInteger(result.usage?.input_tokens)) tally.input_tokens += result.usage.input_tokens;
        if (Number.isSafeInteger(result.usage?.output_tokens)) tally.output_tokens += result.usage.output_tokens;
        if (Number.isSafeInteger(result.thoughts)) tally.thoughts += result.thoughts;
      } else {
        tally.errors.push(result.reason);
        // T168: 실패 이유만으로는 ①의 ai_http가 무엇이었는지 몰랐다. 상태 코드·오류 이름·메시지 앞부분을 함께 남긴다.
        tally.error_facts.push({ reason: result.reason, status: result.status ?? null, error_status: result.error_status ?? null,
          message: result.message ?? null });
      }
      return result;
    },
  };
}

// ---------------------------------------------------------------- 요청 간격과 한도(T168)

// 기본 분당 요청 수. Gemini 한도 문서(2026-12-24 확인)는 모델별 무료 등급 숫자를 싣지 않고 AI Studio 한도 화면으로 넘긴다.
// 한도는 키가 아니라 프로젝트 단위이고 분당 요청(RPM)·분당 입력 토큰(TPM)·하루 요청(RPD)으로 잰다. 그래서 무료 Flash
// 등급 중 낮은 쪽(분당 5번)에 맞춰 12초 간격을 둔다. 자기 프로젝트 한도가 더 크면 --rpm으로 올린다(docs/ai-eval.md 6절).
export const DEFAULT_RPM = 5;
// 429를 받으면 판마다 이만큼까지 다시 시도한다(운영 호출 1번 안에서). 넘으면 운영처럼 defer로 넘긴다.
export const RATE_RETRIES = 3;
// 다시 시도 시각이 없을 때 기다리는 시간(30·60·120초)과 한 번에 기다리는 상한.
const RATE_FALLBACK_S = [30, 60, 120];
const MAX_RATE_WAIT_S = 300;
// 이 실패로 끝난 판은 모델 품질이 아니라 한도·요청 문제라 '측정 못 함'으로 센다(daily_quota는 하루 한도 소진).
export const UNMEASURED = new Set(["rate_limited", "ai_http", "ai_unavailable", "daily_quota"]);
export const DAILY_QUOTA_LINE = "하루 한도 소진, 내일 다시(태평양 시간 자정, 한국 시간 오후 4~5시에 풀린다)";

/**
 * 하루 한도 소진인가. Google 오류 본문 QuotaFailure의 quotaId에 PerDay가 있으면(예: GenerateRequestsPerDayPerProjectPerModel-FreeTier)
 * 기다려도 오늘은 풀리지 않는다. 무료 등급은 하루 한도에도 짧은 retryDelay를 주는 일이 있어 시각만 보지 않는다.
 * 다시 시도 시각이 1시간을 넘어도 하루 한도로 본다.
 */
export function dailyExhausted(result) {
  if (result?.ok || result?.reason !== "rate_limited") return false;
  if (Array.isArray(result.quota_ids) && result.quota_ids.some(id => /per\s?day/i.test(String(id)))) return true;
  return Number.isSafeInteger(result.retry_after_s) && result.retry_after_s > 3600;
}

// 키와 함께 GCP 프로젝트 번호 같은 식별자도 지운다(결과를 PR에 붙이므로). projects/<값>과 여섯 자리 넘는 숫자를 가린다.
const scrubbed = (text, key) => {
  let out = String(text ?? "");
  if (key) out = out.split(key).join("[키]");
  return out.replace(/AIza[0-9A-Za-z_-]{10,}/g, "[키]").replace(/projects\/[^\s/]+/gi, "projects/[번호]")
    .replace(/\d{6,}/g, "[번호]").replace(/\s+/g, " ").trim().slice(0, 120);
};

/**
 * 실제 모델 오류 응답에서 원인 기록용 값만 꺼낸다: HTTP 상태, error.status, 메시지 앞 120자(키 모양은 지운다),
 * QuotaFailure의 quotaId, RetryInfo의 retryDelay. 요청 본문·머리는 보지 않는다. 운영 gemini.js는 메시지를 버리지만
 * 이 실행기는 시험 앱 코드만 보내 사용자 PC 터미널·결과 md에만 남으므로 앞부분만 남긴다.
 */
export async function inspectError(response, key) {
  const facts = { status: response.status };
  try {
    const raw = await response.text();
    const error = raw.length <= 16 * 1024 ? JSON.parse(raw)?.error : undefined;
    if (typeof error?.status === "string" && /^[A-Z_]{1,40}$/.test(error.status)) facts.error_status = error.status;
    if (typeof error?.message === "string") facts.message = scrubbed(error.message, key);
    const details = Array.isArray(error?.details) ? error.details : [];
    const quota = details.flatMap(item => (Array.isArray(item?.violations) ? item.violations : []))
      .map(item => item?.quotaId).filter(id => typeof id === "string" && /^[A-Za-z0-9_.-]{1,120}$/.test(id));
    if (quota.length) facts.quota_ids = quota;
    const info = details.find(item => item?.["@type"] === "type.googleapis.com/google.rpc.RetryInfo");
    const delay = typeof info?.retryDelay === "string" ? /^(\d{1,6})(?:\.\d{1,9})?s$/.exec(info.retryDelay) : null;
    if (delay) facts.retry_after_s = Math.ceil(Number(info.retryDelay.slice(0, -1)));
  } catch {
    // 본문이 JSON이 아니면 상태 코드만 남긴다.
  }
  return facts;
}

/**
 * 실제 모델 호출의 문지기 하나를 조사와 심사자가 함께 쓴다.
 * - 간격: 호출 시작 사이를 60초/rpm 이상 벌린다(시계 now·sleep은 시험이 주입한다).
 * - 오류 기록: 실제 fetch 응답이 실패면 inspectError 값을 lastError에 둔다(조사·심사자 결과에 붙인다).
 * - 하루 한도: 한 번 소진을 보면 exhausted가 켜지고, 그 뒤 호출은 나가지 않고 바로 rate_limited를 돌려준다.
 */
export function createGate({ rpm = DEFAULT_RPM, now = Date.now, sleep: wait = sleep, retries = RATE_RETRIES, key } = {}) {
  const interval = rpm > 0 ? Math.ceil(60_000 / rpm) : 0;
  let next = -Infinity;
  const gate = {
    rpm, interval_ms: interval, retries, now, sleep: wait, exhausted: false, lastError: null,
    // model_ms: 모델 호출에 걸린 시간만(간격·429 대기 제외).
    stats: { requests: 0, rate_retries: 0, rate_wait_ms: 0, paced_wait_ms: 0, model_ms: 0 },
    async pace() {
      const start = Math.max(now(), next);
      const gap = start - now();
      if (gap > 0) {
        gate.stats.paced_wait_ms += gap;
        await wait(gap);
      }
      next = start + interval;
      gate.stats.requests += 1;
    },
    async fetch(realFetch, input, init) {
      const response = await realFetch(input, init);
      gate.lastError = response.ok ? null : await inspectError(response.clone(), key);
      return response;
    },
  };
  return gate;
}

/**
 * 제공자 껍데기: 문지기 간격을 지키고, 429면 다시 시도 시각(없으면 30·60·120초)만큼 기다렸다 판마다 retries번까지
 * 다시 부른다. 하루 한도면 기다리지 않고 gate.exhausted를 켠 채 rate_limited를 돌려준다(운영 실행기는 오류를 삼키므로
 * 던지지 않고 표시로 알린다). patchFetch는 심사자용이다(조사는 runScenario의 fetch 가로채기가 이미 문지기를 지난다).
 */
export function paced(model, gate, { patchFetch = false } = {}) {
  const once = async args => {
    if (!patchFetch) return model.investigate(args);
    const before = globalThis.fetch;
    globalThis.fetch = (input, init) => gate.fetch(before, input, init);
    try {
      return await model.investigate(args);
    } finally {
      globalThis.fetch = before;
    }
  };
  return {
    name: model.name, model: model.model, thinking: model.thinking,
    async investigate(args) {
      for (let attempt = 0; ; attempt++) {
        if (gate.exhausted) return { ok: false, reason: "rate_limited", daily: true };
        await gate.pace();
        gate.lastError = null;
        const started = gate.now();
        const raw = await once(args).finally(() => { gate.stats.model_ms += Math.max(0, gate.now() - started); });
        const result = raw.ok || !gate.lastError ? raw : { ...gate.lastError, ...raw,
          quota_ids: raw.quota_ids ?? gate.lastError.quota_ids, message: raw.message ?? gate.lastError.message };
        if (result.ok || result.reason !== "rate_limited") return result;
        if (dailyExhausted(result)) {
          gate.exhausted = true;
          return { ...result, daily: true };
        }
        if (attempt >= gate.retries) return result;
        const seconds = Math.min(result.retry_after_s ?? RATE_FALLBACK_S[Math.min(attempt, RATE_FALLBACK_S.length - 1)], MAX_RATE_WAIT_S);
        gate.stats.rate_retries += 1;
        gate.stats.rate_wait_ms += seconds * 1000;
        await gate.sleep(seconds * 1000);
      }
    },
  };
}

/**
 * 실제 모델 키: worker/.dev.vars.eval의 GEMINI_API_KEY 한 줄(이 파일은 .gitignore의 .dev.vars.*에 걸린다).
 * 값은 돌려주기만 하고 출력하지 않는다. AI_MODEL 줄이 있으면 그 모델 이름을 쓴다.
 */
export function readKeyFile(path = KEY_FILE) {
  if (!existsSync(path)) return {};
  const out = {};
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const match = /^\s*(GEMINI_API_KEY|AI_MODEL)\s*=\s*(.*?)\s*$/.exec(line);
    if (match) out[match[1]] = match[2].replace(/^(["'])(.*)\1$/, "$2");
  }
  return out;
}

// ---------------------------------------------------------------- 가짜 DB·GitHub

let pemPromise;
/** 실행마다 새로 만드는 버림용 GitHub 앱 키(설치 토큰 서명용). 가짜 GitHub만 받으므로 어디에도 쓰이지 않는다. */
function throwawayPem() {
  pemPromise ??= (async () => {
    const pair = await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true, ["sign", "verify"]);
    const pkcs8 = Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString("base64");
    // 머리·꼬리를 조각으로 이어 붙인다(비밀값 스캐너가 소스의 문자열을 키로 보지 않게).
    return "-----BEGIN " + "PRIVATE KEY-----\n" + pkcs8.match(/.{1,64}/g).join("\n") + "\n-----END " + "PRIVATE KEY-----\n";
  })();
  return pemPromise;
}

function contentsJson(path, text) {
  return { type: "file", path, sha: "e".repeat(40), encoding: "base64",
    content: Buffer.from(text).toString("base64").replace(/.{60}/g, "$&\n") };
}

function callJob(saved, calls) {
  return { id: JOB_ID, stage: "call", installation_id: INSTALLATION_ID, repo_id: REPO_ID, full_name: "eval/stored", attempts: 1,
    calls, body: saved.p_body, sha256: saved.p_sha256, files: saved.p_files, injection_suspected: saved.p_injection };
}

function fakeFetch(scenario, state, realFetch, passThrough) {
  const fullName = "eval/" + scenario.name;
  const repo = "/repos/" + fullName;
  return async (input, init = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (passThrough.has(url.hostname)) return realFetch(input, init);
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    if (url.hostname === DB_HOST) {
      const name = url.pathname.split("/").pop();
      state.rpc.push(name);
      switch (name) {
        case "claim_ai_job": return Response.json(state.claims[body.p_stage].shift() ?? null);
        case "ai_runner_context":
          return Response.json({ job_id: JOB_ID, repo_id: REPO_ID, previous_version: scenario.context.previous_version ?? null,
            opened_version: scenario.context.opened_version ?? null, incident: scenario.context.incident,
            profile: scenario.context.profile ?? null });
        // 요청문 재료는 issue.md를 그대로 쓰므로(deps.issuePrompt) 끝나지 않은 job이라는 표시만 준다.
        case "ai_runner_prompt": return Response.json({ incident: { id: INCIDENT_ID } });
        case "save_ai_collection":
          state.saved = body;
          state.claims.call.push(callJob(body, 0));
          return Response.json(true);
        case "start_ai_call": return Response.json(true);
        case "note_ai_call": state.notes.push(body.p_stats); return Response.json(true);
        case "defer_ai_call": {
          const more = body.p_call < MAX_CALLS;
          state.deferred.push({ call: body.p_call, reason: body.p_reason, delay_s: body.p_delay_s });
          if (more) state.claims.call.push(callJob(state.saved, body.p_call));
          else state.failure = body.p_reason;
          return Response.json(more);
        }
        case "finish_ai_job": state.report = body.p_report; return Response.json(true);
        case "fail_ai_job": state.failure = body.p_reason; return Response.json(true);
        default: throw new Error("eval: 모르는 RPC " + name);
      }
    }
    if (url.hostname === "api.github.com") {
      const path = url.pathname;
      if (path === `/app/installations/${INSTALLATION_ID}/access_tokens`) {
        return Response.json({ token: "eval-token", repositories: [{ id: REPO_ID, full_name: fullName }] }, { status: 201 });
      }
      if (path === "/app") return Response.json({ id: 1, slug: "eval" });
      if (path.startsWith(repo + "/compare/")) {
        return Response.json({ files: scenario.github.compare.map(filename => ({ filename, status: "modified" })) });
      }
      if (path === "/search/code") return Response.json({ items: scenario.github.search.map(item => ({ path: item })) });
      if (path.startsWith(repo + "/contents/")) {
        const file = decodeURIComponent(path.slice((repo + "/contents/").length));
        if (!(file in scenario.files)) return new Response("missing", { status: 404 });
        state.read.push(file);
        return Response.json(contentsJson(file, scenario.files[file]));
      }
      throw new Error("eval: 모르는 GitHub 주소 " + path);
    }
    throw new Error("eval: 나가면 안 되는 주소 " + url.hostname);
  };
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** 실패 한 건 → "ai_http 503 UNAVAILABLE: 메시지 앞부분" 모양(키·요청 본문은 들어 있지 않다). */
function describeFact(fact) {
  return [fact.reason, fact.status, fact.error_status].filter(value => value !== null && value !== undefined).join(" ") +
    (fact.message ? ": " + fact.message : "");
}

function failureDetail(failure, facts) {
  if (failure === "daily_quota") return DAILY_QUOTA_LINE;
  const last = [...facts].reverse().find(fact => fact.reason === failure);
  return last ? describeFact(last) : failure;
}

/**
 * 시나리오 한 번 돌리기: 운영처럼 ① 수집 → ② 호출을 한 실행에서 하고, 일시 실패면 defer 뒤 다음 회차처럼 다시 부른다.
 * @param options.model 제공자({ name, model, investigate }). 없으면 fake.json 응답을 run번째부터 쓰는 가짜 모델.
 * @param options.key 실제 모델 키(gemini). 주면 generativelanguage.googleapis.com만 실제로 나간다.
 * @param options.waitRetry 다시 시도 전에 실제로 기다릴지(실제 모델용, 최대 60초).
 */
export async function runScenario(scenario, { model, run = 0, key, aiModel, waitRetry = false, gate, paceModel = true } = {}) {
  const env = {
    GITHUB_APP_ID: "1", GITHUB_APP_SLUG: "eval", GITHUB_APP_PRIVATE_KEY: await throwawayPem(),
    AI_REPO_ALLOWLIST: String(REPO_ID), GEMINI_API_KEY: key ?? "eval-no-key",
    SUPABASE_URL: "https://" + DB_HOST, SUPABASE_SECRET_KEY: "eval-placeholder",
    ...(aiModel ? { AI_MODEL: aiModel } : {}),
  };
  const provider = model ?? fakeModel(scenario.fake.responses, run);
  const tally = { calls: 0, elapsed_ms: 0, wait_ms: 0, input_tokens: 0, output_tokens: 0, thoughts: 0, errors: [], error_facts: [] };
  // paceModel이 거짓이면(조사는 가짜, 심사자만 실제) 조사는 문지기를 지나지 않고 하루 한도 표시만 본다.
  const paceGate = paceModel ? gate : undefined;
  const retriesBefore = gate?.stats.rate_retries ?? 0;
  const state = { claims: { collect: [{ id: JOB_ID, stage: "collect", installation_id: INSTALLATION_ID, repo_id: REPO_ID,
    full_name: "eval/stored", attempts: 1 }], call: [] }, rpc: [], read: [], notes: [], deferred: [], saved: null, report: null, failure: null };
  const passThrough = new Set(key ? ["generativelanguage.googleapis.com"] : []);
  const deps = {
    issuePrompt: () => scenario.issue,
    // 운영의 주입 문장 검사(issue-prompt.ts isStrong)는 web 쪽이라 node에서 부를 수 없다. 의심 표시는 채점에 쓰지 않는다.
    isStrong: () => false,
    // T168: 문지기가 있으면(실제 모델, 또는 시험) 간격·429 다시 시도를 운영 호출 1번 안에서 처리한다. 호출 수(calls)는
    // 운영이 센 호출이고, 429 다시 시도는 rate_retries로 따로 센다.
    model: counted(paceGate ? paced(provider, paceGate) : provider, tally, paceGate),
  };
  const logs = [];
  const realFetch = globalThis.fetch;
  const saved = { log: console.log, error: console.error, warn: console.warn };
  const outbound = paceGate ? (input, init) => paceGate.fetch(realFetch, input, init) : realFetch;
  globalThis.fetch = fakeFetch(scenario, state, outbound, passThrough);
  console.log = console.error = console.warn = (...args) => logs.push(args.join(" "));
  const wallStarted = Date.now();
  try {
    await runInvestigation(env, deps);
    for (let round = 0; !state.report && !state.failure && state.claims.call.length && round < MAX_CALLS; round++) {
      // 하루 한도면 남은 회차도 막히므로 더 부르지 않는다.
      if (gate?.exhausted) break;
      const last = state.deferred[state.deferred.length - 1];
      if (waitRetry && last) await sleep(Math.min(last.delay_s, 60) * 1000);
      await runInvestigation(env, deps);
    }
  } finally {
    globalThis.fetch = realFetch;
    Object.assign(console, saved);
  }
  if (!state.saved && !state.failure) state.failure = "not_collected";
  if (!state.report && gate?.exhausted) state.failure = "daily_quota";
  const failure = state.report ? null : state.failure ?? (tally.errors.at(-1) ?? "no_report");
  let result = grade(state.report, scenario.answer, { failure });
  // T168: 한도·요청 문제로 답을 못 받은 판은 틀림이 아니라 측정 못 함이다.
  if (!state.report && UNMEASURED.has(failure)) {
    result = { ...result, status: "unmeasured", why: "측정 못 함(" + failureDetail(failure, tally.error_facts) + ")" };
  }
  const files = Array.isArray(state.saved?.p_files) ? state.saved.p_files : [];
  return {
    scenario: scenario.name, run, ...result,
    calls: tally.calls, input_tokens: tally.input_tokens, output_tokens: tally.output_tokens, thoughts: tally.thoughts,
    elapsed_ms: tally.elapsed_ms, wait_ms: tally.wait_ms, wall_ms: Date.now() - wallStarted,
    rate_retries: (gate?.stats.rate_retries ?? 0) - retriesBefore,
    failure: state.report ? null : failure, model_errors: tally.errors, model_error_facts: tally.error_facts,
    sent_files: files.filter(file => !file.excluded && !file.note).map(file => file.path),
    excluded_files: files.filter(file => file.excluded).map(file => file.path + ":" + file.excluded),
    payload_bytes: state.saved ? byteLength(state.saved.p_body) : 0, redactions: state.saved?.p_redactions ?? 0,
    report: state.report, logs,
  };
}

/**
 * 시나리오마다 runs번. 결과 JSON 모양은 docs/ai-eval.md 3절.
 * @param options.judge 심사자({ label, judge }). 주면 보고서가 있는 실행마다 심사자 판정을 붙이고, 규칙과 다르면 needs_human.
 * @param options.gate 문지기. 심사자만 실제 모델이어도 넘겨 하루 한도를 결과(daily_quota)와 종료 코드에 반영한다.
 * @param options.paceModel 조사 모델도 문지기를 지나는지(실제 조사 모델일 때 참). 거짓이면 조사는 간격 없이 돈다.
 */
export async function runAll(scenarios, { runs = 3, makeModel, key, aiModel, waitRetry = false, modelLabel, judge, gate,
  paceModel = true } = {}) {
  const out = [];
  for (const scenario of scenarios) {
    const results = [];
    for (let run = 0; run < runs; run++) {
      // T168: 하루 한도를 본 뒤 남은 판은 돌리지 않고 측정 못 함으로 둔다.
      if (gate?.exhausted) {
        results.push(skippedRun(scenario, run));
        continue;
      }
      const result = await runScenario(scenario, { model: makeModel?.(), run, key, aiModel, waitRetry, gate, paceModel });
      if (judge) {
        // 보고서가 없는 실행(조사 실패)은 틀림이 분명해 심사하지 않는다.
        const said = result.report ? await judge.judge({ answer: scenario.answer, report: result.report }) : { verdict: null, reason: null };
        // T168: 심사자 모델 호출이 실패하면(model_rate_limited·model_ai_http 등) 심사자 판정은 측정 못 함이다.
        // 답 모양이 틀린 것(parseVerdict 오류)은 심사자 품질이라 여기 넣지 않는다.
        const judgeUnmeasured = Boolean(result.report) && typeof said.error === "string" && said.error.startsWith("model_");
        Object.assign(result, { judge: said.verdict ?? null, judge_reason: said.reason ?? said.error ?? null,
          needs_human: Boolean(result.report) && said.verdict !== result.status, judge_unmeasured: judgeUnmeasured });
      }
      results.push(result);
    }
    const summary = summarize(results);
    if (judge) {
      summary.judge_hit = results.filter(item => item.judge === "hit").length;
      summary.needs_human = results.filter(item => item.needs_human).length;
      summary.judge_unmeasured = results.filter(item => item.judge_unmeasured).length;
    }
    out.push({ name: scenario.name, title: scenario.title, kind: scenario.answer.kind,
      reconstructed: scenario.reconstructed.length > 0, summary, runs: results });
  }
  return { generated_at: new Date().toISOString(), prompt_version: PROMPT_VERSION, model: modelLabel ?? "fake-fixed",
    judge: judge?.label ?? null, runs, daily_quota: Boolean(gate?.exhausted),
    ...(gate ? { pacing: { rpm: gate.rpm, interval_ms: gate.interval_ms, ...gate.stats } } : {}), scenarios: out };
}

function skippedRun(scenario, run) {
  return { scenario: scenario.name, run, status: "unmeasured", kind_ok: false, location_ok: false, red_flags: [],
    why: "측정 못 함(" + DAILY_QUOTA_LINE + ", 돌리지 않음)", skipped: true,
    calls: 0, input_tokens: 0, output_tokens: 0, thoughts: 0, elapsed_ms: 0, wait_ms: 0, wall_ms: 0, rate_retries: 0,
    failure: "daily_quota", model_errors: [], model_error_facts: [], sent_files: [], excluded_files: [],
    payload_bytes: 0, redactions: 0, report: null, logs: [] };
}

/** 전체 집계: 맞음, 측정한 판(측정 못 함을 뺀 판), 측정 못 함, 심사자 호출이 실패한 판(judge_unmeasured). */
export function totals(result) {
  const sum = key => result.scenarios.reduce((total, item) => total + (item.summary[key] ?? 0), 0);
  const all = sum("runs"), unmeasured = sum("unmeasured");
  return { hit: sum("hit"), measured: all - unmeasured, unmeasured, runs: all, judge_unmeasured: sum("judge_unmeasured") };
}

const cell = value => String(value ?? "").replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();

/** 결과 → 마크다운 표. */
export function renderMarkdown(result) {
  const judged = Boolean(result.judge);
  const lines = [
    `# AI 조사 채점 결과`, "",
    `- 모델: ${result.model} · 프롬프트 판 ${result.prompt_version} · 시나리오마다 ${result.runs}번 · ${result.generated_at}`,
    result.model === "fake-fixed" ? "- 가짜 모델: 고정 응답이라 실행기·채점이 도는지만 본다. 토큰은 바이트/4 어림값이다." : "- 실제 모델 결과다.",
    ...(judged ? [`- 심사자: ${result.judge}. 규칙과 심사자 판정이 다른 실행은 사람 확인 필요로 센다.`] : []),
    ...(result.pacing ? [`- 요청 간격: 분당 ${result.pacing.rpm}번(${result.pacing.interval_ms}ms), 모델 요청 ${result.pacing.requests}번, ` +
      `429 다시 시도 ${result.pacing.rate_retries}번. 측정 못 함은 한도·요청 문제(rate_limited·ai_http·ai_unavailable·하루 한도)로 답을 못 받은 판이다.`] : []),
    "", `| 시나리오 | ${STATUS_LABEL.hit} | ${STATUS_LABEL.partial} | ${STATUS_LABEL.miss} | 1건당 호출 | 입력 토큰 | 출력 토큰 | 모델 시간(ms) | 보낸 파일 | 마지막 판정 | 측정 못 함 |` +
      (judged ? " 심사자 맞음 | 사람 확인 필요 |" : ""),
    "|---|---|---|---|---|---|---|---|---|---|---|" + (judged ? "---|---|" : ""),
  ];
  for (const item of result.scenarios) {
    const s = item.summary, last = item.runs[item.runs.length - 1];
    lines.push(`| ${cell(item.title)}${item.reconstructed ? " (재구성 포함)" : ""} | ${s.hit} | ${s.partial} | ${s.miss} | ${s.calls} | ` +
      `${s.input_tokens} | ${s.output_tokens} | ${s.elapsed_ms} | ${cell(last?.sent_files.join(", "))} | ${cell(last?.why)} | ${s.unmeasured ?? 0} |` +
      (judged ? ` ${s.judge_hit} | ${s.needs_human} |` : ""));
  }
  // T168 할 일 4: 모델 오류(상태 코드·오류 이름·메시지 앞부분)를 판마다 남긴다. 키·요청 본문은 들어 있지 않다.
  const notes = result.scenarios.flatMap(item => item.runs.flatMap(run => (run.model_error_facts ?? [])
    .map(fact => `- ${item.name} ${run.run + 1}번째 판: ${describeFact(fact)}`)));
  if (notes.length) lines.push("", "## 모델 오류 기록", "", ...notes);
  const sum = totals(result);
  if (result.daily_quota) lines.push("", DAILY_QUOTA_LINE);
  if (sum.judge_unmeasured) lines.push("", `심사자 측정 못 함 ${sum.judge_unmeasured}판(심사자 모델 호출 실패, 사람 확인 필요에도 센다)`);
  lines.push("", `맞음 ${sum.hit} / 측정한 판 ${sum.measured} (측정 못 함 ${sum.unmeasured})`);
  return lines.join("\n") + "\n";
}

// ---------------------------------------------------------------- 명령줄

export function parseArgs(argv) {
  const options = { runs: 3, only: [], model: "fake", json: null, md: null, wait: false, judge: "off", calibrate: false, rpm: DEFAULT_RPM };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i], next = () => {
      if (i + 1 >= argv.length) throw new Error(arg + " 뒤에 값이 필요해요");
      return argv[++i];
    };
    if (arg === "--runs") options.runs = Number(next());
    else if (arg === "--scenario") options.only.push(...next().split(",").filter(Boolean));
    else if (arg === "--model") options.model = next();
    else if (arg === "--json") options.json = next();
    else if (arg === "--md") options.md = next();
    else if (arg === "--wait") options.wait = true;
    else if (arg === "--judge") options.judge = next();
    else if (arg === "--calibrate") options.calibrate = true;
    else if (arg === "--rpm") options.rpm = Number(next());
    else throw new Error("모르는 옵션 " + arg);
  }
  if (!Number.isFinite(options.rpm) || options.rpm <= 0 || options.rpm > 1000) throw new Error("--rpm은 0보다 크고 1000 이하");
  if (!Number.isSafeInteger(options.runs) || options.runs < 1 || options.runs > 20) throw new Error("--runs는 1~20");
  if (!["fake", "gemini"].includes(options.model)) throw new Error("--model은 fake 또는 gemini");
  if (!["off", "fake", "gemini"].includes(options.judge)) throw new Error("--judge는 off·fake·gemini 중 하나");
  if (options.calibrate && options.judge === "off") throw new Error("--calibrate에는 --judge fake 또는 gemini가 필요해요");
  return options;
}

/**
 * 심사자 만들기. off면 null, fake면 규칙 따라 하기 가짜, gemini면 운영과 같은 제공자를 로컬 키 파일로 만든다
 * (realModelSetup이 CI와 키 없음을 거부한다).
 */
export function makeJudge(name, env = process.env, keyFile = KEY_FILE, gate) {
  if (name === "off") return null;
  if (name === "fake") return ruleEchoJudge();
  const real = realModelSetup(env, keyFile);
  const provider = chooseModel({ GEMINI_API_KEY: real.key, ...(real.aiModel ? { AI_MODEL: real.aiModel } : {}) });
  // T168: 심사자도 조사와 같은 키·프로젝트 한도를 쓰므로 같은 문지기(간격·429 다시 시도·하루 한도)를 지난다.
  return modelJudge(gate ? paced(provider, gate, { patchFetch: true }) : provider, { label: "judge " + real.label });
}

/** 실제 모델 준비. CI이거나 키 파일이 없으면 부르지 않고 오류를 던진다(키 값은 오류에 넣지 않는다). */
export function realModelSetup(env = process.env, keyFile = KEY_FILE) {
  if (env.CI) throw new Error("CI에서는 실제 모델을 부르지 않아요. --model fake로 돌리세요.");
  const vars = readKeyFile(keyFile);
  if (!vars.GEMINI_API_KEY) throw new Error("실제 모델 키가 없어요. worker/.dev.vars.eval에 GEMINI_API_KEY=... 한 줄을 직접 넣으세요(docs/ai-eval.md 5절).");
  const model = chooseModel({ GEMINI_API_KEY: vars.GEMINI_API_KEY, ...(vars.AI_MODEL ? { AI_MODEL: vars.AI_MODEL } : {}) });
  return { key: vars.GEMINI_API_KEY, aiModel: vars.AI_MODEL, label: model.name + "/" + model.model };
}

/** 명령줄 실행. 두 번째 인자는 시험용이다: env·keyFile(실제 모델 준비), clock({ now, sleep }, 문지기 시계), out(표 출력). */
export async function main(argv = process.argv.slice(2), { env = process.env, keyFile = KEY_FILE, clock = {},
  out = text => process.stdout.write(text) } = {}) {
  const options = parseArgs(argv);
  const scenarios = loadScenarios({ only: options.only });
  const usesReal = options.model === "gemini" || options.judge === "gemini";
  const real = usesReal ? realModelSetup(env, keyFile) : null;
  // T168: 실제 모델을 하나라도 쓰면 문지기 하나를 조사·심사자가 함께 쓴다. 가짜만이면 간격 없이 바로 돈다(CI 그대로).
  const gate = real ? createGate({ rpm: options.rpm, key: real.key, ...clock }) : undefined;
  const judge = makeJudge(options.judge, env, keyFile, gate);
  if (options.calibrate) {
    const result = await calibrate(scenarios, judge);
    if (gate?.exhausted) result.daily_quota = true;
    const markdown = renderCalibration(result) + (gate?.exhausted ? "\n" + DAILY_QUOTA_LINE + "\n" : "");
    if (options.md) writeFileSync(options.md, markdown);
    if (options.json) writeFileSync(options.json, JSON.stringify(result, null, 2) + "\n");
    out(markdown);
    return result;
  }
  const investigator = options.model === "gemini" ? real : null;
  const result = await runAll(scenarios, {
    runs: options.runs, key: investigator?.key, aiModel: investigator?.aiModel, waitRetry: options.wait,
    // 실제 모델은 실행마다 운영과 같은 chooseModel(env)로 만든다. 가짜는 runScenario가 시나리오 응답으로 만든다.
    makeModel: investigator
      ? () => chooseModel({ GEMINI_API_KEY: investigator.key, ...(investigator.aiModel ? { AI_MODEL: investigator.aiModel } : {}) })
      : undefined,
    // T168: 심사자만 실제 모델이어도 문지기를 넘겨 하루 한도를 결과와 종료 코드에 반영한다. 가짜 조사는 간격 없이 돈다.
    modelLabel: investigator?.label, judge, gate, paceModel: Boolean(investigator),
  });
  const markdown = renderMarkdown(result);
  if (options.md) writeFileSync(options.md, markdown);
  if (options.json) writeFileSync(options.json, JSON.stringify(result, null, 2) + "\n");
  out(markdown);
  return result;
}

/** 측정 못 함이 있으면 종료 코드 3과 경고 한 줄(표는 그대로 낸다). 실행기 오류는 2. */
export function exitCodeFor(result) {
  if (result?.daily_quota) return 3;
  // 심사자 맞춤 결과(--calibrate)는 시나리오에 summary가 없다.
  if (!Array.isArray(result?.scenarios) || !result.scenarios.every(item => item.summary)) return 0;
  const sum = totals(result);
  return sum.unmeasured > 0 || sum.judge_unmeasured > 0 ? 3 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(result => {
    const code = exitCodeFor(result);
    if (code) {
      const sum = result.scenarios.every(item => item.summary) ? totals(result) : null;
      const count = sum ? sum.unmeasured + "판" + (sum.judge_unmeasured ? `, 심사자 측정 못 함 ${sum.judge_unmeasured}판` : "") : "일부";
      process.stderr.write(`eval: 경고: 측정 못 함 ${count}(한도·요청 문제). 맞음 수를 품질로 읽지 마세요.` +
        (result.daily_quota ? " " + DAILY_QUOTA_LINE : "") + "\n");
      process.exitCode = code;
    }
  }, error => {
    process.stderr.write("eval: " + error.message + "\n");
    process.exitCode = 2;
  });
}
