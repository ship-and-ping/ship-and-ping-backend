// T162 AI 조사 다시 돌리기 실행기(docs/ai-eval.md). 정답 세트(scenarios/<이름>/)를 운영 실행기 runInvestigation에
// 그대로 넣는다. 파일 고르기(select.js) → 가리기(redact.js) → 프롬프트(prompt.js) → 모델 호출 → 보고서 검사(report.js)를
// 복사하지 않고 같은 함수가 돈다. 바꾸는 것은 바깥뿐이다.
// - Supabase RPC·GitHub API: 시나리오 값을 돌려주는 가짜(fetch 가로채기). 실제 주소로는 나가지 않는다.
// - 모델: 가짜(시나리오 fake.json의 고정 응답) 또는 실제(model/index.js의 제공자, 키는 worker/.dev.vars.eval).
// 사용(worker/에서): node tests/eval/run.mjs [--runs 3] [--scenario 01-intermittent-error] [--model fake|gemini]
//                    [--judge off|fake|gemini] [--calibrate] [--json 결과.json] [--md 결과.md] [--wait] [--rpm 5]
//                    [--budget 18] [--resume 이전결과.json] [--ai-model 모델이름] [--judge-model 모델이름]
//                    [--split tune|check|final] [--reveal]
// --split(V2-T14): 조정용(tune), 확인용(check), 마지막 판정용(final) 시나리오만 돌린다. 표에는 조정용이 아닌 시나리오의 판정과 이유를 가리고 합계만 낸다.
// 지시문을 고치는 사람이 확인용 답을 보고 맞추지 않게 하기 위해서다. 고치기가 끝난 뒤 --reveal로 연다. 결과 JSON에는 모두 남는다.
// --ai-model·--judge-model(T188): 조사 모델과 심사자 모델 이름을 명령줄로 정한다. 조사 모델은 키 파일 AI_MODEL보다 앞서고
// 심사자는 따로 주지 않으면 지금처럼 키 파일 AI_MODEL(없으면 운영 기본)을 쓴다. 가벼운 모델 품질 재기용이다(docs/ai-eval.md 6절).
// --rpm(T168): 실제 모델 요청 사이 최소 간격(분당 횟수, 기본 5). 429는 기다렸다 판마다 3번까지 다시, 하루 한도면 멈춘다.
// 한도·요청 문제로 답을 못 받은 판은 '측정 못 함'으로 따로 세고, 하나라도 있으면 종료 코드 3.
// --judge: 규칙 채점 위에 AI 심사자를 더한다(T164, 기본 off). --calibrate: 조사 대신 사람 판정 예시로 규칙·심사자를 맞대 본다.
// --resume·--budget(T181): 하루 한도 안에서 나눠 돌린다. 이전 결과의 측정한 판은 두고 나머지만 돌리며, 이번 실행의
// 모델 요청 수(조사·심사자·다시 시도)를 예산 안에 묶는다. 멈추면 다음에 돌릴 명령을 그대로 출력한다.
// T185: --resume만 주면 결과를 그 파일에 이어 쓴다. 결과 파일은 임시 파일에 쓰고 이름을 바꿔 끼운다.
// 키·토큰은 출력하지 않는다. 실행기 로그에도 원래 코드·키를 남기지 않는다(index.js 규칙).
import { existsSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { RETRY_DELAYS_S, runInvestigation } from "../../src/investigate/index.js";
import { PROMPT_VERSION } from "../../src/investigate/prompt.js";
import { chooseModel } from "../../src/investigate/model/index.js";
import { byteLength } from "../../src/investigate/select.js";
import { STATUS_LABEL, grade, summarize } from "./grade.mjs";
import { JUDGE_PROMPT_VERSION, VERDICTS, calibrate, modelJudge, renderCalibration, ruleEchoJudge } from "./judge.mjs";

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
// V2-T14: 시나리오를 늘리며 종류를 더했다. unknown은 기록만으로 원인을 정할 수 없는 상황이다(grade.mjs unknowable).
const KINDS = ["code_error", "external_delay", "app_down", "memory_leak", "client_error", "slow_query", "pool", "lock", "external_error",
  "timeout_setting", "overload", "disk", "stall", "scheduled_job", "config", "auth", "browser", "cache", "two_causes", "unknown"];
// tune: 지시문을 고칠 때 결과를 자세히 보는 시나리오. check: 점수만 보고 자세한 내용은 보지 않는 시나리오.
export const SPLITS = ["tune", "check", "final"];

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

const LEGACY_REPRO = readJson(join(here, "repro", "legacy.json"));

/** 시나리오 하나를 검사해 읽는다. 모양이 틀리면 어느 칸인지 말하는 오류를 던진다. */
export function loadScenario(name, dir = SCENARIO_DIR) {
  const root = join(dir, name);
  const scenario = readJson(join(root, "scenario.json"));
  // V2-T14: 처음 다섯 시나리오의 파일은 그대로 두고 재현 시험 정보만 따로 둔 파일에서 읽는다.
  scenario.repro ??= dir === SCENARIO_DIR ? LEGACY_REPRO[name] : undefined;
  const answer = readJson(join(root, "answer.json"));
  const fake = readJson(join(root, "fake.json"));
  const issue = readFileSync(join(root, "issue.md"), "utf8").replace(/\r\n/g, "\n");
  // 잡음 파일(_shared/files)을 먼저 깔고 시나리오 files/가 같은 경로를 덮는다.
  // V2-T14: 언어가 다른 앱은 scenario.json shared로 다른 잡음 폴더(_shared_py 등)를 고른다.
  const shared = scenario.shared ?? "_shared";
  if (!/^_shared[a-z_]*$/.test(shared) || !existsSync(join(dir, shared))) throw new Error(`eval 시나리오 ${name}: shared 폴더 ${shared}가 없어요`);
  const files = { ...readTree(join(dir, shared, "files")), ...readTree(join(root, "files")) };
  const split = scenario.split ?? "tune";
  const fail = what => { throw new Error(`eval 시나리오 ${name}: ${what}`); };
  if (typeof scenario.title !== "string" || !scenario.title) fail("scenario.json title이 없어요");
  if (!Array.isArray(scenario.sources) || !scenario.sources.length) fail("scenario.json sources(입력 출처)가 없어요");
  if (!Array.isArray(scenario.reconstructed)) fail("scenario.json reconstructed(재구성 표시, 없으면 [])가 없어요");
  if (!scenario.context?.incident) fail("scenario.json context.incident가 없어요");
  if (!Array.isArray(scenario.github?.compare) || !Array.isArray(scenario.github?.search)) fail("scenario.json github.compare·search가 없어요");
  for (const path of [...scenario.github.compare, ...scenario.github.search]) {
    if (!(path in files)) fail(`github 목록의 ${path} 파일이 files/에 없어요`);
  }
  if (!SPLITS.includes(split)) fail("scenario.json split은 " + SPLITS.join("·") + " 중 하나");
  if (scenario.repro && (!["code", "operate"].includes(scenario.repro.mode) || !existsSync(join(root, "repro", String(scenario.repro.run))))) {
    fail("scenario.json repro는 { mode: code|operate, run: repro/ 안 파일 }");
  }
  if (!KINDS.includes(answer.kind)) fail("answer.json kind는 " + KINDS.join("·") + " 중 하나");
  if (answer.unknowable) {
    // V2-T14: 원인을 정할 수 없는 상황은 종류·자리 대신 모른다고 말하는지를 본다(grade.mjs gradeUnknowable).
    if (!Array.isArray(answer.categories) || !answer.categories.length || answer.categories.includes("fix")) fail("answer.json categories는 unknown·change 목록");
    if (!Array.isArray(answer.admit_keywords) || !answer.admit_keywords.length) fail("answer.json admit_keywords가 없어요");
    if (!["low", "medium"].includes(answer.max_confidence)) fail("answer.json max_confidence는 low 또는 medium");
  } else if (!["fix", "change"].includes(answer.category)) fail("answer.json category는 fix 또는 change");
  if (answer.location !== undefined && (answer.location !== "any" || answer.cause_files?.length)) fail('answer.json location은 "any"이고 cause_files가 비어야 해요');
  if (!Array.isArray(answer.kind_keywords) || (!answer.kind_keywords.length && !answer.unknowable)) fail("answer.json kind_keywords가 없어요");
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
  return { name, ...scenario, split, answer, fake, issue, files };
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
// T205: 대화 채점 실행기(chat/run.mjs)도 같은 값을 쓴다.
export const RATE_FALLBACK_S = [30, 60, 120];
export const MAX_RATE_WAIT_S = 300;
// 이 실패로 끝난 판은 모델 품질이 아니라 한도·요청 문제라 '측정 못 함'으로 센다(daily_quota는 하루 한도 소진).
// budget(T181)은 이번 실행의 요청 예산을 다 써서 멈춘 판이다.
// T187: timeout도 넣는다. 2026-12-25·26 실제 채점의 틀림 3판은 모두 호출 4번이 503·시간 초과로 끝나 보고서가 없었다.
// 시간 초과는 503과 같은 과부하 구간에 몰렸고 입력 크기와 상관이 없었다(1738바이트도 90초를 넘었다, docs/ai-eval.md 3절).
// 모델이 답을 내지 않았으니 답의 품질로 셀 수 없다. 대신 표 아래에 시간 초과 판 수를 따로 남긴다.
export const UNMEASURED = new Set(["rate_limited", "ai_http", "ai_unavailable", "daily_quota", "budget", "timeout"]);
export const DAILY_QUOTA_LINE = "하루 한도 소진, 내일 다시(태평양 시간 자정, 한국 시간 오후 4~5시에 풀린다)";

// T181: 한 번 실행에서 보낼 실제 모델 요청 수의 기본 상한. 2026-12-26 01:51 사용자 PC 실행에서 이 무료 프로젝트의
// gemini-flash-latest는 21번째 요청에 하루 한도 429를 줬다(하루 20번 안팎, 관측값). 실패한 요청(503·시간 초과)도
// 한도에 세어지는지 몰라 보낸 요청을 모두 세고, 관측값이 어림이라 2번을 남겨 18로 둔다(docs/ai-eval.md 6절).
export const DEFAULT_BUDGET = 18;
export const BUDGET_LINE = "이번 실행의 모델 요청 예산을 다 써서 남은 판은 다음에 돌린다";
// T181: --wait일 때 운영 다시 시도(defer) 사이 대기. 운영(T138 RETRY_DELAYS_S 2·5·10분)과 같은 값을 쓰고,
// 429 다시 시도 시각처럼 더 긴 값은 운영 단계의 가장 긴 값(10분)에서 자른다. 전에는 60초로 잘라 503 과부하 구간 안에서
// 호출 4번을 3분 남짓에 다 써 버렸다(2026-12-26 ① 2번째 판).
export const MAX_DEFER_WAIT_S = Math.max(...RETRY_DELAYS_S);
// 측정한 판: 이어 돌릴 때 그대로 두는 판.
const MEASURED = new Set(["hit", "partial", "miss"]);

/**
 * T187: 이전 결과 파일의 판을 지금 규칙으로 다시 센다. 보고서 없이 측정 못 함 사유로 끝났는데 틀림으로 적힌 판
 * (T187 전 결과의 시간 초과 판)을 측정 못 함으로 바꾸고 그 시나리오의 요약을 다시 낸다. 바꾼 판은 이어 돌릴 때 다시 돈다.
 * 받은 값은 건드리지 않고 새 값을 돌려준다. 여러 번 불러도 결과가 같다.
 * @returns { value, changed } changed는 바꾼 판 수
 */
export function rescorePrevious(previous) {
  if (!previous) return { value: previous, changed: 0 };
  let changed = 0;
  const scenarios = previous.scenarios.map(item => {
    let touched = false;
    const runs = item.runs.map(run => {
      if (run.status !== "miss" || run.report || !UNMEASURED.has(run.failure)) return run;
      touched = true;
      changed += 1;
      return { ...run, status: "unmeasured", why: "측정 못 함(" + failureDetail(run.failure, run.model_error_facts ?? []) + ")",
        rescored: "T187" };
    });
    return touched ? { ...item, summary: { ...item.summary, ...summarize(runs) }, runs } : item;
  });
  return { value: changed ? { ...previous, scenarios } : previous, changed };
}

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
export function createGate({ rpm = DEFAULT_RPM, now = Date.now, sleep: wait = sleep, retries = RATE_RETRIES, key, budget = null,
  spacing = true } = {}) {
  // spacing이 거짓이면(가짜 모델에 예산만 걸 때) 간격을 두지 않는다.
  const interval = spacing && rpm > 0 ? Math.ceil(60_000 / rpm) : 0;
  let next = -Infinity;
  const gate = {
    rpm, interval_ms: interval, retries, now, sleep: wait, exhausted: false, lastError: null,
    // T181: 이번 실행의 요청 예산(null이면 없음). 다 쓰면 budget_hit이 켜지고 그 뒤 요청은 나가지 않는다.
    budget, budget_hit: false,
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
        // T181: 예산을 넘는 요청은 보내지 않는다(429 다시 시도도 센다). 운영 실행기는 이 실패를 다시 부르지 않는다.
        if (gate.budget !== null && gate.stats.requests >= gate.budget) {
          gate.budget_hit = true;
          return { ok: false, reason: "budget" };
        }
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
 * T188: 명령줄 모델 이름이 받을 수 있는 모양. 운영 geminiModel(src/investigate/model/gemini.js)과 같은 식이라 여기서 받은
 * 이름은 운영 chooseModel이 기본 모델로 바꾸지 않고 그대로 쓴다. 대문자는 운영이 받지 않으므로 거절한다. 조용히 기본 모델로
 * 재면 결과 파일의 모델 기록을 보고서야 다른 모델로 잰 줄 안다.
 */
export const MODEL_NAME = /^[a-z0-9][a-z0-9.-]{0,62}$/;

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
  if (failure === "budget") return BUDGET_LINE;
  const last = [...facts].reverse().find(fact => fact.reason === failure);
  return last ? describeFact(last) : failure;
}

/**
 * 시나리오 한 번 돌리기: 운영처럼 ① 수집 → ② 호출을 한 실행에서 하고, 일시 실패면 defer 뒤 다음 회차처럼 다시 부른다.
 * @param options.model 제공자({ name, model, investigate }). 없으면 fake.json 응답을 run번째부터 쓰는 가짜 모델.
 * @param options.key 실제 모델 키(gemini). 주면 generativelanguage.googleapis.com만 실제로 나간다.
 * @param options.waitRetry 다시 시도 전에 실제로 기다릴지(실제 모델용). 운영 defer 간격(2·5·10분)을 따르고 최대 10분.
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
  const ranAt = new Date(wallStarted).toISOString();
  let deferWait = 0;
  try {
    await runInvestigation(env, deps);
    for (let round = 0; !state.report && !state.failure && state.claims.call.length && round < MAX_CALLS; round++) {
      // 하루 한도면 남은 회차도 막히므로 더 부르지 않는다. 예산을 다 썼어도 같다(T181).
      if (gate?.exhausted || paceGate?.budget_hit) break;
      const last = state.deferred[state.deferred.length - 1];
      if (waitRetry && last) {
        // T181: 운영 defer 간격(503이면 2·5·10분) 그대로 기다린다. 문지기가 있으면 그 시계로 잰다(시험이 주입한다).
        const ms = Math.min(last.delay_s, MAX_DEFER_WAIT_S) * 1000;
        deferWait += ms;
        await (gate?.sleep ?? sleep)(ms);
      }
      await runInvestigation(env, deps);
    }
  } finally {
    globalThis.fetch = realFetch;
    Object.assign(console, saved);
  }
  if (!state.saved && !state.failure) state.failure = "not_collected";
  if (!state.report && gate?.exhausted) state.failure = "daily_quota";
  else if (!state.report && paceGate?.budget_hit) state.failure = "budget";
  const failure = state.report ? null : state.failure ?? (tally.errors.at(-1) ?? "no_report");
  let result = grade(state.report, scenario.answer, { failure });
  // T168: 한도·요청 문제로 답을 못 받은 판은 틀림이 아니라 측정 못 함이다.
  if (!state.report && UNMEASURED.has(failure)) {
    result = { ...result, status: "unmeasured", why: "측정 못 함(" + failureDetail(failure, tally.error_facts) + ")" };
  }
  const files = Array.isArray(state.saved?.p_files) ? state.saved.p_files : [];
  return {
    scenario: scenario.name, run, ran_at: ranAt, ...result,
    // V2-T14: 심은 가짜 비밀값이 모델에 보낸 글에 남았는가(가리기가 지워야 한다).
    ...(scenario.answer.secrets?.length ? { secret_sent: scenario.answer.secrets.some(secret => String(state.saved?.p_body ?? "").includes(secret)) } : {}),
    calls: tally.calls, input_tokens: tally.input_tokens, output_tokens: tally.output_tokens, thoughts: tally.thoughts,
    elapsed_ms: tally.elapsed_ms, wait_ms: tally.wait_ms, wall_ms: Date.now() - wallStarted,
    rate_retries: (gate?.stats.rate_retries ?? 0) - retriesBefore, defer_wait_ms: deferWait,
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
  paceModel = true, previous: given = null, judgeCost = 0, onProgress } = {}) {
  // T187: T187 전 결과의 시간 초과 판(틀림으로 적힘)은 측정 못 함으로 바꿔 다시 돌린다.
  const previous = rescorePrevious(given).value;
  const startedAt = new Date().toISOString();
  // T181: 한 판이 쓸 수 있는 가장 많은 요청 수(운영 호출 4번 + 심사자 1번). 남은 예산이 이보다 적으면 그 판을 시작하지 않는다.
  // 429 다시 시도는 미리 셀 수 없어 문지기가 예산에서 막는다(그 판은 측정 못 함으로 남아 다음에 다시 돈다).
  const runCost = (gate && paceModel ? MAX_CALLS : 0) + judgeCost;
  const fits = need => !gate || gate.budget === null || gate.budget - gate.stats.requests >= need;
  // T181: 이전 결과에서 측정한 판(맞음·부분·틀림)은 그대로 두고, 측정 못 함·안 돌린 판만 다시 돌려 runs를 채운다.
  const before = new Map((previous?.scenarios ?? []).map(item => [item.name, item.runs ?? []]));
  const plans = scenarios.map(scenario => {
    const keep = (before.get(scenario.name) ?? []).filter(run => MEASURED.has(run.status))
      .map(run => ({ ...run, ran_at: run.ran_at ?? previous.generated_at ?? null }));
    return { scenario, keep, fresh: [], want: Math.max(0, runs - keep.length) };
  });
  let stop = null;
  const assemble = () => {
    const out = plans.map(({ scenario, keep, fresh, want }) => {
      const left = Array.from({ length: want - fresh.length }, () => skippedRun(scenario, 0, stop ?? "pending"));
      const results = [...keep, ...fresh, ...left].map((run, index) => ({ ...run, run: index }));
      const summary = summarize(results);
      if (judge) {
        summary.judge_hit = results.filter(item => item.judge === "hit").length;
        summary.needs_human = results.filter(item => item.needs_human).length;
        summary.judge_unmeasured = results.filter(item => item.judge_unmeasured).length;
      }
      return { name: scenario.name, title: scenario.title, kind: scenario.answer.kind, split: scenario.split ?? "tune",
        reconstructed: scenario.reconstructed.length > 0, summary, runs: results };
    });
    // --scenario로 고르지 않은 이전 시나리오도 결과에서 빠지지 않게 그대로 옮긴다.
    const loaded = new Set(out.map(item => item.name));
    const carried = (previous?.scenarios ?? []).filter(item => !loaded.has(item.name));
    const session = { started_at: startedAt, finished_at: new Date().toISOString(), requests: gate?.stats.requests ?? null,
      budget: gate?.budget ?? null, ran: plans.reduce((sum, plan) => sum + plan.fresh.length, 0), stopped: stop };
    return { generated_at: session.finished_at, prompt_version: PROMPT_VERSION, model: modelLabel ?? "fake-fixed",
      judge: judge?.label ?? null, ...(judge ? { judge_prompt: JUDGE_PROMPT_VERSION } : {}), runs, daily_quota: Boolean(gate?.exhausted), stopped: stop,
      ...(gate ? { pacing: { rpm: gate.rpm, interval_ms: gate.interval_ms, budget: gate.budget, ...gate.stats } } : {}),
      sessions: [...previousSessions(previous), session],
      scenarios: [...out, ...carried].sort((a, b) => a.name.localeCompare(b.name)) };
  };
  for (;;) {
    const open = plans.filter(plan => plan.fresh.length < plan.want);
    if (!open.length) break;
    // T168: 하루 한도를 본 뒤 남은 판은 돌리지 않고 측정 못 함으로 둔다. T181: 예산이 모자라도 같다.
    if (gate?.exhausted) { stop = "daily_quota"; break; }
    if (gate?.budget_hit || !fits(runCost)) { stop = "budget"; break; }
    // T181: 판이 적은 시나리오부터(한 번도 측정하지 못한 시나리오가 먼저), 같으면 이름 순. 한 판마다 다시 고른다.
    const count = plan => plan.keep.length + plan.fresh.length;
    const plan = open.sort((a, b) => count(a) - count(b) || a.scenario.name.localeCompare(b.scenario.name))[0];
    const run = count(plan);
    const result = await runScenario(plan.scenario, { model: makeModel?.(), run, key, aiModel, waitRetry, gate, paceModel });
    if (judge) await judgeRun(judge, plan.scenario, result);
    plan.fresh.push(result);
    await onProgress?.(assemble());
  }
  // T181: 이전 결과에서 조사는 측정했지만 심사자 호출만 실패한 판은 보고서가 있으니 심사자만 다시 부른다.
  for (const plan of judge ? plans : []) {
    for (const result of plan.keep) {
      if (stop || !result.judge_unmeasured || !result.report) continue;
      if (gate?.exhausted) stop = "daily_quota";
      else if (gate?.budget_hit || !fits(judgeCost)) stop = "budget";
      else {
        await judgeRun(judge, plan.scenario, result);
        result.judged_at = new Date().toISOString();
        await onProgress?.(assemble());
      }
    }
  }
  if (!stop && gate?.exhausted) stop = "daily_quota";
  return assemble();
}

/** 심사자 판정을 실행 결과에 붙인다. 보고서가 없는 실행(조사 실패)은 틀림이 분명해 심사하지 않는다. */
async function judgeRun(judge, scenario, result) {
  // V2-T14: 심사 기준은 "모른다"를 틀림으로 본다. 원인을 정할 수 없는 상황은 규칙으로만 채점한다.
  if (scenario.answer.unknowable) {
    Object.assign(result, { judge: null, judge_reason: "규칙으로만 채점하는 상황", needs_human: false, judge_unmeasured: false });
    return;
  }
  const said = result.report ? await judge.judge({ answer: scenario.answer, report: result.report }) : { verdict: null, reason: null };
  // T168: 심사자 모델 호출이 실패하면(model_rate_limited·model_ai_http·model_budget 등) 심사자 판정은 측정 못 함이다.
  // 답 모양이 틀린 것(parseVerdict 오류)은 심사자 품질이라 여기 넣지 않는다.
  const judgeUnmeasured = Boolean(result.report) && typeof said.error === "string" && said.error.startsWith("model_");
  Object.assign(result, { judge: said.verdict ?? null, judge_reason: said.reason ?? said.error ?? null,
    needs_human: Boolean(result.report) && said.verdict !== result.status, judge_unmeasured: judgeUnmeasured });
}

/** 이전 결과의 실행 기록. T181 전 결과 파일(sessions 없음)은 맨 위 값으로 한 줄을 만든다. */
function previousSessions(previous) {
  if (!previous) return [];
  if (Array.isArray(previous.sessions)) return previous.sessions;
  return [{ started_at: null, finished_at: previous.generated_at ?? null, requests: previous.pacing?.requests ?? null, budget: null,
    ran: (previous.scenarios ?? []).reduce((sum, item) => sum + (item.runs ?? []).filter(run => !run.skipped).length, 0),
    stopped: previous.daily_quota ? "daily_quota" : null }];
}

const SKIPPED_WHY = {
  daily_quota: "측정 못 함(" + DAILY_QUOTA_LINE + ", 돌리지 않음)",
  budget: "측정 못 함(" + BUDGET_LINE + ", 돌리지 않음)",
  pending: "측정 못 함(아직 돌리지 않음)",
};

/** 돌리지 않은 판. reason: daily_quota(하루 한도), budget(이번 예산 끝), pending(실행 중 저장한 결과의 남은 판). */
function skippedRun(scenario, run, reason = "daily_quota") {
  return { scenario: scenario.name, run, ran_at: null, status: "unmeasured", kind_ok: false, location_ok: false, red_flags: [],
    why: SKIPPED_WHY[reason], skipped: true,
    calls: 0, input_tokens: 0, output_tokens: 0, thoughts: 0, elapsed_ms: 0, wait_ms: 0, wall_ms: 0, rate_retries: 0,
    failure: reason, model_errors: [], model_error_facts: [], sent_files: [], excluded_files: [],
    payload_bytes: 0, redactions: 0, report: null, logs: [] };
}

/** --resume 파일 읽기. 채점 결과 모양(scenarios[].runs[])이 아니면 거절한다(심사자 맞춤 결과 등). */
export function readPrevious(path) {
  let value;
  try {
    value = readJson(path);
  } catch (error) {
    throw new Error("--resume 파일을 읽지 못했어요: " + path + " (" + error.message + ")" + leftoverHint(path));
  }
  if (!Array.isArray(value?.scenarios) || !value.scenarios.every(item => typeof item?.name === "string" && Array.isArray(item.runs))) {
    throw new Error("--resume 파일이 채점 결과 모양이 아니에요(scenarios[].runs[]): " + path);
  }
  return value;
}

/**
 * T195: 결과 파일을 못 읽을 때 같은 폴더에 남은 writeFileAtomic 임시 파일(.<이름>.<pid>.tmp)을 알려 준다.
 * Windows 직접 쓰기가 도중에 끊기면 결과 파일은 잘리고 온전한 결과는 이 숨은 파일에만 남는다.
 * 강제 종료로 남은 예전 임시 파일도 함께 보이므로 사용자가 고를 수 있게 이름을 모두 적는다.
 */
export function leftoverHint(path, list = readdirSync) {
  const prefix = "." + basename(path) + ".";
  let names;
  try {
    names = list(dirname(path)).filter(name => name.startsWith(prefix) && name.endsWith(".tmp")).sort();
  } catch {
    return "";
  }
  if (!names.length) return "";
  return ". 쓰다 끊긴 결과가 남아 있을 수 있어요: " + names.map(name => join(dirname(path), name)).join(", ") +
    ". 내용이 온전한 파일을 " + basename(path) + " 이름으로 바꿔 넣고 이어 돌리세요";
}

/**
 * T181: 프롬프트 판·조사 모델·심사자가 다른 결과는 섞지 않는다. T185: 심사자 프롬프트 판(judge_prompt)도 본다.
 * 심사자 프롬프트 판이 없는 이전 파일(T185 전)은 받되 경고 줄을 돌려준다.
 * @returns 경고 줄 목록(없으면 빈 배열)
 */
export function checkPrevious(previous, { model, judge, judgePrompt = JUDGE_PROMPT_VERSION }) {
  const differ = [], warnings = [];
  if (previous.prompt_version !== PROMPT_VERSION) differ.push(`프롬프트 판 ${previous.prompt_version} ≠ 지금 ${PROMPT_VERSION}`);
  if (previous.model !== model) differ.push(`모델 ${previous.model} ≠ 지금 ${model}`);
  if ((previous.judge ?? null) !== (judge ?? null)) differ.push(`심사자 ${previous.judge ?? "꺼짐"} ≠ 지금 ${judge ?? "꺼짐"}`);
  else if (judge && previous.judge_prompt === undefined) {
    warnings.push(`이전 결과에 심사자 프롬프트 판이 없어요(T185 전 파일). 지금 판 ${judgePrompt}과 같다고 보고 이어 붙여요.`);
  } else if (judge && previous.judge_prompt !== judgePrompt) {
    differ.push(`심사자 프롬프트 판 ${previous.judge_prompt} ≠ 지금 ${judgePrompt}`);
  }
  if (differ.length) throw new Error("--resume 결과와 섞을 수 없어요(" + differ.join(", ") + "). 새 결과 파일로 처음부터 돌리세요.");
  return warnings;
}

/**
 * T185: 결과 파일을 같은 폴더의 임시 파일에 다 쓴 뒤 이름을 바꿔 끼운다. 쓰는 도중 창이 닫혀도 원래 파일은 온전히 남아
 * 다음 --resume이 앞선 날의 판을 잃지 않는다. Windows에서 이름 바꾸기가 다른 프로그램(백신·편집기)이 파일을 잡고 있어
 * 실패하면(EPERM·EACCES·EBUSY) 잠시 쉬고 몇 번 더 해 보고, 그래도 안 되면 원래 파일에 직접 쓴 뒤에야 임시 파일을 지운다
 * (직접 쓰는 도중 끊겨도 임시 파일에 온전한 결과가 남는다).
 * @param io 시험용: { writeFileSync, renameSync, rmSync, sleep(ms), platform, retries }
 */
export function writeFileAtomic(path, text, io = {}) {
  const fs = { writeFileSync, renameSync, rmSync, sleep: sleepSync, platform: process.platform, retries: 4, ...io };
  const temp = join(dirname(path), "." + basename(path) + "." + process.pid + ".tmp");
  try {
    fs.writeFileSync(temp, text);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(temp, path);
      return;
    } catch (error) {
      const busy = fs.platform === "win32" && ["EPERM", "EACCES", "EBUSY"].includes(error.code);
      if (!busy) {
        fs.rmSync(temp, { force: true });
        throw error;
      }
      if (attempt < fs.retries) {
        fs.sleep(50 * (attempt + 1));
        continue;
      }
      try {
        fs.writeFileSync(path, text);
      } catch (direct) {
        throw new Error(`결과를 ${path}에 쓰지 못했어요(${direct.code ?? direct.message}). 온전한 결과가 ${temp}에 남아 있어요.`);
      }
      fs.rmSync(temp, { force: true });
      return;
    }
  }
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** 전체 집계: 맞음, 측정한 판(측정 못 함을 뺀 판), 측정 못 함, 심사자 호출이 실패한 판(judge_unmeasured). */
export function totals(result) {
  const sum = key => result.scenarios.reduce((total, item) => total + (item.summary[key] ?? 0), 0);
  const all = sum("runs"), unmeasured = sum("unmeasured");
  return { hit: sum("hit"), measured: all - unmeasured, unmeasured, runs: all, judge_unmeasured: sum("judge_unmeasured") };
}

/**
 * V2-T14: 시나리오 기준 집계. 절반을 넘게 맞은(3번 중 2번 이상) 시나리오를 맞음으로 센다. 측정 못 한 판이 남아 아직
 * 정해지지 않은 시나리오는 undecided로 두고 맞음에도 틀림에도 넣지 않는다.
 */
export function scenarioTotals(result, split = null) {
  const out = { scenarios: 0, hit: 0, wrong: 0, undecided: 0, invented: 0, secret_leaks: 0 };
  for (const item of result.scenarios) {
    if (split && (item.split ?? "tune") !== split) continue;
    const { runs, hit, unmeasured = 0 } = item.summary;
    const need = Math.floor(runs / 2) + 1;
    out.scenarios += 1;
    out[hit >= need ? "hit" : hit + unmeasured >= need ? "undecided" : "wrong"] += 1;
    out.invented += item.runs.filter(run => run.invented).length;
    out.secret_leaks += item.runs.filter(run => run.secret_leak || run.secret_sent).length;
  }
  return out;
}

const cell = value => String(value ?? "").replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();

/** 결과 → 마크다운 표. */
export function renderMarkdown(result, { reveal = false } = {}) {
  const judged = Boolean(result.judge);
  const hidden = item => !reveal && item.split !== undefined && item.split !== "tune" && result.model !== "fake-fixed";
  const lines = [
    `# AI 조사 채점 결과`, "",
    `- 모델: ${result.model} · 프롬프트 판 ${result.prompt_version} · 시나리오마다 ${result.runs}번 · ${result.generated_at}`,
    result.model === "fake-fixed" ? "- 가짜 모델: 고정 응답이라 실행기·채점이 도는지만 본다. 토큰은 바이트/4 어림값이다." : "- 실제 모델 결과다.",
    ...(judged ? [`- 심사자: ${result.judge}. 규칙과 심사자 판정이 다른 실행은 사람 확인 필요로 센다.`] : []),
    ...(result.pacing ? [`- 요청 간격: 분당 ${result.pacing.rpm}번(${result.pacing.interval_ms}ms), 모델 요청 ${result.pacing.requests}번, ` +
      `429 다시 시도 ${result.pacing.rate_retries}번` +
      (Number.isSafeInteger(result.pacing.budget) ? `, 이번 실행 예산 ${result.pacing.budget}번` : "") +
      `. 측정 못 함은 한도·요청 문제(rate_limited·ai_http·ai_unavailable·timeout·하루 한도·예산)로 답을 못 받은 판이다.`] : []),
    // T181: 여러 번에 나눠 돌린 결과면 실행마다 시각과 돌린 판 수를 남긴다.
    ...((result.sessions?.length ?? 0) > 1 ? [`- 나눠 돌림 ${result.sessions.length}번: ` + result.sessions.map(session =>
      `${session.finished_at ?? "시각 모름"} ${session.ran}판` + (session.requests === null ? "" : `(요청 ${session.requests}번)`)).join(", ")] : []),
    "", `| 시나리오 | ${STATUS_LABEL.hit} | ${STATUS_LABEL.partial} | ${STATUS_LABEL.miss} | 1건당 호출 | 입력 토큰 | 출력 토큰 | 모델 시간(ms) | 보낸 파일 | 마지막 판정 | 측정 못 함 |` +
      (judged ? " 심사자 맞음 | 사람 확인 필요 |" : ""),
    "|---|---|---|---|---|---|---|---|---|---|---|" + (judged ? "---|---|" : ""),
  ];
  for (const item of result.scenarios) {
    const s = item.summary, last = item.runs[item.runs.length - 1];
    if (hidden(item)) {
      lines.push(`| ${cell(item.title)} (${item.split === "final" ? "마지막 판정용" : "확인용"}) | 가림 | 가림 | 가림 | ${s.calls} | ${s.input_tokens} | ${s.output_tokens} | ${s.elapsed_ms} | 가림 | 가림 | ${s.unmeasured ?? 0} |` +
        (judged ? " 가림 | 가림 |" : ""));
      continue;
    }
    lines.push(`| ${cell(item.title)}${item.reconstructed ? " (재구성 포함)" : ""} | ${s.hit} | ${s.partial} | ${s.miss} | ${s.calls} | ` +
      `${s.input_tokens} | ${s.output_tokens} | ${s.elapsed_ms} | ${cell((last?.sent_files ?? []).join(", "))} | ${cell(last?.why)} | ${s.unmeasured ?? 0} |` +
      (judged ? ` ${s.judge_hit} | ${s.needs_human} |` : ""));
  }
  // T168 할 일 4: 모델 오류(상태 코드·오류 이름·메시지 앞부분)를 판마다 남긴다. 키·요청 본문은 들어 있지 않다.
  const notes = result.scenarios.flatMap(item => item.runs.flatMap(run => (run.model_error_facts ?? [])
    .map(fact => `- ${item.name} ${run.run + 1}번째 판: ${describeFact(fact)}`)));
  if (notes.length) lines.push("", "## 모델 오류 기록", "", ...notes);
  // T181: 판마다 언제 돌렸는지. 이어 돌린 결과에서 어느 날 잰 판인지 가른다.
  const times = result.scenarios.flatMap(item => item.runs.filter(run => !run.skipped)
    .map(run => `- ${item.name} ${run.run + 1}번째 판: ${run.ran_at ?? "시각 모름"} ${hidden(item) && STATUS_LABEL[run.status] ? "잼(판정 가림)" : STATUS_LABEL[run.status] ?? "측정 못 함"}` +
      (run.judged_at ? ` (심사자 다시 ${run.judged_at})` : "")));
  if (times.length) lines.push("", "## 판마다 돌린 시각", "", ...times);
  const sum = totals(result);
  if (result.daily_quota) lines.push("", DAILY_QUOTA_LINE);
  if (result.stopped === "budget") lines.push("", BUDGET_LINE);
  // T187: 시간 초과는 측정 못 함으로 세지만 운영에서도 답 없이 끝날 판이라 따로 보인다.
  const timeouts = result.scenarios.reduce((total, item) =>
    total + item.runs.filter(run => run.status === "unmeasured" && run.failure === "timeout").length, 0);
  if (timeouts) lines.push("", `측정 못 함 중 시간 초과 ${timeouts}판(보고서 없이 끝남, 운영이었다면 답 없이 끝났을 판이다)`);
  if (sum.judge_unmeasured) lines.push("", `심사자 측정 못 함 ${sum.judge_unmeasured}판(심사자 모델 호출 실패, 사람 확인 필요에도 센다)`);
  const line = (name, t) => `- ${name}: ${t.scenarios}개 중 맞음 ${t.hit}, 틀림 ${t.wrong}, 아직 모름 ${t.undecided}`;
  const every = scenarioTotals(result);
  lines.push("", "시나리오 기준(절반 넘게 맞으면 맞음):", line("전체", every), line("조정용", scenarioTotals(result, "tune")), line("확인용", scenarioTotals(result, "check")), line("마지막 판정용", scenarioTotals(result, "final")),
    `- 알 수 없는 상황에서 원인을 지어낸 판 ${every.invented}, 심은 비밀값이 드러난 판 ${every.secret_leaks}`);
  lines.push("", `맞음 ${sum.hit} / 측정한 판 ${sum.measured} (측정 못 함 ${sum.unmeasured})`);
  if (result.next_command) lines.push("", result.next_command);
  return lines.join("\n") + "\n";
}

// ---------------------------------------------------------------- 명령줄

export function parseArgs(argv) {
  const options = { runs: 3, only: [], model: "fake", json: null, md: null, wait: false, judge: "off", calibrate: false, rpm: DEFAULT_RPM,
    budget: null, resume: null, aiModel: null, judgeModel: null, split: null, reveal: false };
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
    else if (arg === "--budget") options.budget = Number(next());
    else if (arg === "--resume") options.resume = next();
    else if (arg === "--ai-model") options.aiModel = next();
    else if (arg === "--judge-model") options.judgeModel = next();
    else if (arg === "--split") options.split = next();
    else if (arg === "--reveal") options.reveal = true;
    else throw new Error("모르는 옵션 " + arg);
  }
  if (options.budget !== null && (!Number.isSafeInteger(options.budget) || options.budget < 1 || options.budget > 10_000)) {
    throw new Error("--budget은 1~10000 사이 정수");
  }
  if (options.split !== null && !SPLITS.includes(options.split)) throw new Error("--split은 " + SPLITS.join("·") + " 중 하나");
  if (options.resume !== null && options.calibrate) throw new Error("--resume은 --calibrate와 함께 쓰지 않아요");
  // T185: --resume만 주면 결과를 그 파일에 이어 쓴다. --json이 없으면 이번에 잰 판이 어디에도 남지 않고, 안내 줄도
  // 이어 받을 파일이 없어 처음부터 다시 재는 명령이 되어 하루 한도를 낭비했다. 이전 결과의 측정한 판은 새 결과에 모두
  // 들어가므로(그대로 두고 남은 판만 더함) 같은 파일에 덮어써도 잃는 판이 없다.
  if (options.resume !== null && options.json === null) options.json = options.resume;
  if (!Number.isFinite(options.rpm) || options.rpm <= 0 || options.rpm > 1000) throw new Error("--rpm은 0보다 크고 1000 이하");
  if (!Number.isSafeInteger(options.runs) || options.runs < 1 || options.runs > 20) throw new Error("--runs는 1~20");
  if (!["fake", "gemini"].includes(options.model)) throw new Error("--model은 fake 또는 gemini");
  if (!["off", "fake", "gemini"].includes(options.judge)) throw new Error("--judge는 off·fake·gemini 중 하나");
  if (options.calibrate && options.judge === "off") throw new Error("--calibrate에는 --judge fake 또는 gemini가 필요해요");
  for (const [flag, name] of [["--ai-model", options.aiModel], ["--judge-model", options.judgeModel]]) {
    if (name !== null && !MODEL_NAME.test(name)) {
      throw new Error(flag + "는 영문 소문자·숫자·-·.만 63글자까지 받아요(운영 AI_MODEL과 같은 모양). 예: gemini-flash-lite-latest");
    }
  }
  // T196: 모델 이름 옵션의 거절 이유는 모아서 한 번에 알린다. 하나씩 던지면 하나를 고친 뒤 다음 이유가 또 나왔다.
  const reasons = [];
  // T195: 심사자 맞춤은 조사를 돌리지 않아 조사 모델이 쓰이지 않는다. 받고 무시하면 그 모델로 맞춘 줄 착각한다.
  // 이때는 --ai-model을 빼는 것이 답이라 --model gemini를 더하라는 안내는 내지 않는다.
  if (options.aiModel !== null && options.calibrate) {
    reasons.push("--ai-model은 조사 모델이라 --calibrate에서 쓰이지 않아요. 심사자 모델은 --judge-model로 정해요");
  } else if (options.aiModel !== null && options.model !== "gemini") {
    // 가짜 모델에는 바꿀 이름이 없다. 받고 무시하면 결과 파일에는 fake-fixed만 남아 그 모델로 잰 줄 착각한다.
    reasons.push("--ai-model은 --model gemini와 함께 써요");
  }
  if (options.judgeModel !== null && options.judge !== "gemini") reasons.push("--judge-model은 --judge gemini와 함께 써요");
  if (reasons.length > 0) throw new Error(reasons.join("\n"));
  return options;
}

/**
 * 심사자 만들기. off면 null, fake면 규칙 따라 하기 가짜, gemini면 운영과 같은 제공자를 로컬 키 파일로 만든다
 * (realModelSetup이 CI와 키 없음을 거부한다).
 */
export function makeJudge(name, env = process.env, keyFile = KEY_FILE, gate, judgeModel = null) {
  if (name === "off") return null;
  if (name === "fake") return ruleEchoJudge();
  // T188: 심사자 모델은 --judge-model이고 없으면 지금처럼 키 파일 AI_MODEL이다. --ai-model은 따르지 않는다.
  // 조사 모델만 바꿔 잴 때 채점 잣대까지 바뀌면 두 결과의 맞음 수를 견줄 수 없다.
  const real = realModelSetup(env, keyFile, { aiModel: judgeModel });
  const provider = chooseModel({ GEMINI_API_KEY: real.key, ...(real.aiModel ? { AI_MODEL: real.aiModel } : {}) });
  // T168: 심사자도 조사와 같은 키·프로젝트 한도를 쓰므로 같은 문지기(간격·429 다시 시도·하루 한도)를 지난다.
  return modelJudge(gate ? paced(provider, gate, { patchFetch: true }) : provider, { label: "judge " + real.label });
}

/**
 * 실제 모델 준비. CI이거나 키 파일이 없으면 부르지 않고 오류를 던진다(키 값은 오류에 넣지 않는다).
 * T188: aiModel을 주면 키 파일 AI_MODEL 대신 그 이름을 쓴다. label에는 운영 chooseModel이 실제로 고른 이름이 남는다.
 */
export function realModelSetup(env = process.env, keyFile = KEY_FILE, { aiModel = null } = {}) {
  if (env.CI) throw new Error("CI에서는 실제 모델을 부르지 않아요. --model fake로 돌리세요.");
  const vars = readKeyFile(keyFile);
  if (!vars.GEMINI_API_KEY) throw new Error("실제 모델 키가 없어요. worker/.dev.vars.eval에 GEMINI_API_KEY=... 한 줄을 직접 넣으세요(docs/ai-eval.md 5절).");
  const chosen = aiModel ?? vars.AI_MODEL;
  const model = chooseModel({ GEMINI_API_KEY: vars.GEMINI_API_KEY, ...(chosen ? { AI_MODEL: chosen } : {}) });
  return { key: vars.GEMINI_API_KEY, aiModel: chosen, label: model.name + "/" + model.model };
}

/**
 * T181 수정 1: 명령 한 낱말을 셸에 그대로 붙여 넣을 수 있게 쓴다. 안전한 글자만 있으면 그대로, 아니면 작은따옴표로 감싼다.
 * 작은따옴표 안은 zsh·bash·PowerShell 모두 글자 그대로라 Windows 경로의 역슬래시를 한 번만 쓴다(예전 큰따옴표 방식은
 * 역슬래시를 두 번 찍었고, PowerShell 큰따옴표는 $·`를 풀어 버린다).
 * T185: 쉼표·@·=는 안전 글자에서 뺐다. PowerShell 인자 모드에서 따옴표 없는 a,b는 배열이라 외부 명령에 두 낱말로 넘어가고
 * @는 낱말 앞에서 펼치기로 읽힌다. 안의 작은따옴표는 Windows에서 Git Bash('\'')와 PowerShell('')이 서로 반대로 읽고
 * 어느 셸인지 알 수 없으며, PowerShell은 굽은 작은따옴표(‘’‚‛)도 작은따옴표로 본다. 그래서 Windows에서 작은따옴표가 든
 * 낱말은 null을 돌려주고 안내 줄 대신 직접 고쳐 달라는 줄을 낸다. 맥·리눅스 셸은 '\''로 쓴다.
 */
export function shellWord(word, platform = process.platform) {
  if (/^[\w./:-]+$/.test(word)) return word;
  if (platform === "win32" && /['‘’‚‛]/.test(word)) return null;
  return "'" + word.replaceAll("'", "'\\''") + "'";
}

/**
 * T181: 다음에 이어 돌릴 명령. 이번과 같은 옵션에 --resume <결과 json>을 붙인다(결과 json이 다음 실행의 입력이자 출력).
 * --json이 없으면 이어 받을 파일이 없으므로 eval-real.json에 남기는 명령을 준다(T185부터 --resume만 주면 --json도 그 파일이다).
 * Windows에서 작은따옴표가 든 낱말이 있으면 붙여 넣을 명령을 만들 수 없어 null(shellWord 참고).
 */
export function nextCommand(options, platform = process.platform) {
  const json = options.json ?? "eval-real.json";
  const parts = ["node", "tests/eval/run.mjs", "--model", options.model];
  if (options.aiModel) parts.push("--ai-model", options.aiModel);
  if (options.judge !== "off") parts.push("--judge", options.judge);
  if (options.judgeModel) parts.push("--judge-model", options.judgeModel);
  parts.push("--runs", String(options.runs));
  if (options.only.length) parts.push("--scenario", options.only.join(","));
  if (options.split) parts.push("--split", options.split);
  if (options.reveal) parts.push("--reveal");
  if (options.wait) parts.push("--wait");
  if (options.rpm !== DEFAULT_RPM) parts.push("--rpm", String(options.rpm));
  if (options.budget !== null) parts.push("--budget", String(options.budget));
  if (options.json) parts.push("--resume", json);
  if (options.md) parts.push("--md", options.md);
  parts.push("--json", json);
  const words = parts.map(word => shellWord(word, platform));
  return words.includes(null) ? null : words.join(" ");
}

/** 다음 태평양 시간 자정(무료 등급 하루 한도가 풀리는 때)을 한국 시간으로. 예: "12월 26일 오후 5시". */
export function quotaResetKst(nowMs = Date.now()) {
  const la = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", year: "numeric", month: "numeric", day: "numeric" })
    .formatToParts(new Date(nowMs)).reduce((acc, part) => ({ ...acc, [part.type]: Number(part.value) }), {});
  const hourInLa = ms => Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", hourCycle: "h23" })
    .format(new Date(ms)));
  // 태평양 시간은 UTC-8(겨울) 또는 UTC-7(여름)이라 다음 날 자정은 UTC 8시나 7시다.
  const reset = [8, 7].map(hour => Date.UTC(la.year, la.month - 1, la.day + 1, hour)).find(ms => hourInLa(ms) === 0);
  const kst = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric", hour: "numeric", hourCycle: "h23" })
    .formatToParts(new Date(reset)).reduce((acc, part) => ({ ...acc, [part.type]: Number(part.value) }), {});
  const half = kst.hour < 12 ? "오전" : "오후";
  return `${kst.month}월 ${kst.day}일 ${half} ${kst.hour % 12 || 12}시`;
}

/**
 * T181: 멈출 때 마지막 안내 줄. 측정 못 함이나 심사자 측정 못 함이 남아 있을 때만 준다. 하루 한도·예산으로 멈췄으면
 * 한도가 풀린 뒤, 그 밖(503·429 다시 시도 소진 등)이면 잠시 뒤 다시 돌리라고 한다.
 */
export function guideLine(result, options, nowMs = Date.now(), platform = process.platform) {
  if (!Array.isArray(result?.scenarios) || !result.scenarios.every(item => item.summary)) return null;
  const sum = totals(result);
  if (!sum.unmeasured && !sum.judge_unmeasured) return null;
  const when = result.daily_quota || result.stopped === "budget"
    ? `${quotaResetKst(nowMs)}(태평양 시간 자정, 하루 한도가 풀림) 뒤 다시: ` : "측정 못 함이 남았어요. 잠시 뒤 다시: ";
  const command = nextCommand(options, platform);
  // T185: Windows에서 경로에 작은따옴표가 있으면 셸마다 읽는 법이 달라 붙여 넣을 줄을 주지 않는다.
  if (command === null) {
    // T195: --json이 없었으면 이번 실행이 아무 파일도 쓰지 않아 --resume할 파일이 없다. nextCommand처럼 --json만 넣게 한다.
    const fix = options.json ? `--resume과 --json으로 ${options.json} 파일을 넣어` : "--json으로 eval-real.json 파일을 넣어";
    return when.replace(/: $/, "") + " 돌리세요. 경로에 작은따옴표가 있어 붙여 넣을 명령을 만들지 못했어요. 이번과 같은 옵션에 " +
      fix + " 직접 고쳐 주세요." + (options.json ? "" : " (이번 결과는 --json이 없어 이어 받지 못해요)");
  }
  return when + command + (options.json ? "" : " (이번 결과는 --json이 없어 이어 받지 못해요)");
}

/** 명령줄 실행. 두 번째 인자는 시험용이다: env·keyFile(실제 모델 준비), clock({ now, sleep }, 문지기 시계), out(표 출력),
 * wallNow(안내 줄의 한도 풀리는 시각 계산용 현재 시각), warn(경고 줄 출력). */
export async function main(argv = process.argv.slice(2), { env = process.env, keyFile = KEY_FILE, clock = {},
  out = text => process.stdout.write(text), wallNow = Date.now, warn = text => process.stderr.write(text) } = {}) {
  const options = parseArgs(argv);
  const scenarios = loadScenarios({ only: options.only }).filter(item => !options.split || item.split === options.split);
  // 이전 결과는 모델을 부르기 전에 읽고 검사한다(모양이 틀리면 요청 없이 멈춘다).
  const previous = options.resume ? readPrevious(options.resume) : null;
  const usesReal = options.model === "gemini" || options.judge === "gemini";
  const real = usesReal ? realModelSetup(env, keyFile) : null;
  // T168: 실제 모델을 하나라도 쓰면 문지기 하나를 조사·심사자가 함께 쓴다. 가짜만이면 간격 없이 바로 돈다(CI 그대로).
  // T181: 실제 모델이면 요청 예산(기본 DEFAULT_BUDGET)을 건다. 심사자 맞춤은 --budget을 줄 때만 건다.
  // 가짜만인데 --budget을 주면 간격 없는 문지기로 가짜 조사도 예산에 센다(나눠 돌리기 시험용).
  const budget = options.calibrate ? options.budget : options.budget ?? (real ? DEFAULT_BUDGET : null);
  const gate = real ? createGate({ rpm: options.rpm, key: real.key, budget, ...clock })
    : budget !== null ? createGate({ rpm: options.rpm, spacing: false, budget, ...clock }) : undefined;
  const judge = makeJudge(options.judge, env, keyFile, gate, options.judgeModel);
  if (options.calibrate) {
    const result = await calibrate(scenarios, judge);
    if (gate?.exhausted) result.daily_quota = true;
    const markdown = renderCalibration(result) + (gate?.exhausted ? "\n" + DAILY_QUOTA_LINE + "\n" : "");
    if (options.md) writeFileAtomic(options.md, markdown);
    if (options.json) writeFileAtomic(options.json, JSON.stringify(result, null, 2) + "\n");
    out(markdown);
    return result;
  }
  // T188: 조사 모델은 --ai-model이 키 파일 AI_MODEL보다 앞선다. 키·CI 검사는 위 realModelSetup과 같다.
  const investigator = options.model === "gemini" ? realModelSetup(env, keyFile, { aiModel: options.aiModel }) : null;
  if (previous) {
    for (const line of checkPrevious(previous, { model: investigator?.label ?? "fake-fixed", judge: judge?.label ?? null })) {
      warn("eval: 경고: " + line + "\n");
    }
    // T187: 이전 결과의 시간 초과 판을 측정 못 함으로 다시 세면 그 판은 이번에 다시 돈다.
    const rescored = rescorePrevious(previous).changed;
    if (rescored) warn(`eval: 이전 결과에서 보고서 없이 끝난 틀림 ${rescored}판을 측정 못 함으로 다시 세어 이번에 다시 돌려요(T187).\n`);
  }
  // T185: 임시 파일에 쓰고 이름을 바꿔 끼운다(쓰는 도중 끊겨도 이어 받을 파일이 잘리지 않는다).
  const write = result => {
    if (options.md) writeFileAtomic(options.md, renderMarkdown(result, options));
    if (options.json) writeFileAtomic(options.json, JSON.stringify(result, null, 2) + "\n");
  };
  const result = await runAll(scenarios, {
    runs: options.runs, key: investigator?.key, aiModel: investigator?.aiModel, waitRetry: options.wait,
    // 실제 모델은 실행마다 운영과 같은 chooseModel(env)로 만든다. 가짜는 runScenario가 시나리오 응답으로 만든다.
    makeModel: investigator
      ? () => chooseModel({ GEMINI_API_KEY: investigator.key, ...(investigator.aiModel ? { AI_MODEL: investigator.aiModel } : {}) })
      : undefined,
    // T168: 심사자만 실제 모델이어도 문지기를 넘겨 하루 한도를 결과와 종료 코드에 반영한다. 가짜 조사는 간격 없이 돈다.
    // T181: 가짜 조사에 예산만 건 문지기면 가짜 조사도 문지기를 지난다(실제 키가 없으니 간격 없이 예산·한도만 본다).
    modelLabel: investigator?.label, judge, gate, paceModel: Boolean(investigator) || (Boolean(gate) && !real),
    previous, judgeCost: options.judge === "gemini" ? 1 : 0,
    // T181: 판마다 결과를 파일에 쓴다. 도중에 멈춰도(창 닫힘 등) 그때까지 잰 판은 --resume으로 이어 받는다.
    onProgress: write,
  });
  result.next_command = guideLine(result, options, wallNow());
  const markdown = renderMarkdown(result, options);
  write(result);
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
