// T112 AI 조사 실행기(docs/adr/2026-12-08-ai-agent-stage-a.md 2·3·5·7절).
// Cron */1(T144 전에는 */2) 실행마다: 이미 모은 조사가 있으면 ② AI 호출, 없으면 ① 수집. T141: 수집을 저장했으면 같은 실행에서 ② 호출까지 한다.
// 이 파일이 만드는 외부 요청은 Supabase RPC, github.js의 설치 토큰·GET /app, 아래 githubRead의 세 가지 읽기
// (배포 비교·코드 검색·파일 읽기), model/*.js의 AI 호출뿐이다. AI 응답으로 다음 요청을 만들지 않는다.
// 코드·토큰·레포 이름은 로그에 남기지 않는다.
import { allowedRepo, installationToken, tokenFailure } from "../github.js";
import { LIMITS, byteLength, chooseRanges, forbiddenPath, rankCandidates, searchTerms } from "./select.js";
import { hasPrivateKey, maskSecretLines, redact } from "./redact.js";
import { PROMPT_VERSION, REPORT_SCHEMA, SYSTEM, buildPayload } from "./prompt.js";
import { checkReport } from "./report.js";
import { chooseModel } from "./model/index.js";

// T144: 1분마다. 판정 Cron("* * * * *")과 같은 시각에 돌지만 다른 트리거라 호출·서브요청 50개를 따로 받는다.
// entry.js가 이 문자열과 정확히 같을 때만 이 실행기로 보내므로 표기를 "* * * * *"로 합치지 않는다.
export const INVESTIGATE_CRON = "*/1 * * * *";
// 회차 간격. 한 실행이 이보다 길 수 있어(수집 25초 + 호출 120초) 회차가 겹치고, 겹친 회차는 잠긴 job을 건너뛴다.
export const CRON_INTERVAL_MS = 60_000;

// 실행 하나의 벽시계 예산. ① 수집은 GitHub 읽기(하나에 5초)를 25초 안에서 멈춘다.
// ② AI 호출(T131): claim·토큰 확인·start_ai_call(5초씩) + AI 90초 + 마무리(note_ai_call·finish/fail 5초씩)가 들어가게 120초.
// Workers 한도(developers.cloudflare.com/workers/platform/limits, 2026-12-14 확인): Cron 실행의 벽시계 한도는 15분이고,
// 무료 등급 CPU 10ms에는 fetch·DB 응답을 기다리는 시간이 들지 않는다. 그래서 무료 등급 그대로 기다림을 늘릴 수 있다.
// job 잠금(claim_ai_job, 3분)이 이 예산보다 길어 실행 중인 job을 다른 실행이 다시 잡지 않는다. Cron은 1분마다라(T144)
// 최대 145초 실행이 다음 두 회차와 겹칠 수 있지만, 그 회차들은 잠긴 job을 건너뛰고(skip locked·locked_until) 다른 job을 잡는다.
const RUN_BUDGET_MS = 25_000;
const CALL_BUDGET_MS = 120_000;
// T130은 20초 → 45초. T131: 2차 시험에서 성공한 호출이 약 38·40초, 나머지 8번이 45초를 넘었다. 응답이 제한 바로
// 위아래에 몰려 성공이 운에 달렸으므로 성공 시간의 두 배 남짓인 90초로 둔다.
const AI_TIMEOUT_MS = 90_000;
// 남은 시간이 이보다 적으면 부르지 않는다. 성공한 호출이 38~40초였으니 그보다 짧게 부르면 하루 호출만 쓰고 끝난다.
const MIN_CALL_MS = 45_000;
const FINISH_MARGIN_MS = 10_000; // AI 뒤 note_ai_call·finish/fail RPC를 부를 시간
const JOB_LOCK_MS = 180_000; // claim_ai_job의 locked_until(3분). 시험이 예산 < 잠금을 확인한다.
export const TIMING = { RUN_BUDGET_MS, CALL_BUDGET_MS, AI_TIMEOUT_MS, MIN_CALL_MS, FINISH_MARGIN_MS, JOB_LOCK_MS };
const PAYLOAD_MAX_BYTES = 98_304; // private.ai_payloads.body 상한과 같다
const step = () => AbortSignal.timeout(5000);
const githubApi = "https://api.github.com";
const sha = value => typeof value === "string" && /^[0-9a-f]{7,40}$/i.test(value);

class RunnerError extends Error {
  constructor(where, status) {
    super(`${where} ${status}`);
    this.where = where;
    this.status = status;
  }
}

async function rpc(env, name, args) {
  const response = await fetch(new URL("/rest/v1/rpc/" + name, env.SUPABASE_URL), {
    method: "POST", redirect: "error", signal: step(),
    headers: { apikey: env.SUPABASE_SECRET_KEY, "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  if (!response.ok) throw new RunnerError("rpc=" + name, response.status);
  return response.json();
}

const ready = env => ["SUPABASE_URL", "SUPABASE_SECRET_KEY", "GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY", "GEMINI_API_KEY"]
  .every(name => typeof env?.[name] === "string" && env[name].trim());

/** 받는 본문을 limit 바이트에서 끊는다(ADR 3.2). 넘으면 { tooLarge: true }. */
async function readCapped(response, limit) {
  const declared = Number(response.headers.get("Content-Length"));
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel().catch(() => {});
    return { tooLarge: true };
  }
  const reader = response.body?.getReader();
  if (!reader) return { text: "" };
  const decoder = new TextDecoder("utf-8", { fatal: false });
  let size = 0, text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      return { tooLarge: true };
    }
    text += decoder.decode(value, { stream: true });
  }
  return { text: text + decoder.decode() };
}

/** 설치 토큰으로 그 레포 하나만 읽는다. {o}/{r}는 토큰 응답의 full_name(ADR 7.1). */
function githubRead(token, fullName) {
  const get = async (path, accept, limit) => {
    let response;
    try {
      response = await fetch(githubApi + path, {
        redirect: "error", signal: step(),
        headers: { Accept: accept, "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "ship-and-ping", Authorization: "Bearer " + token },
      });
    } catch {
      return { ok: false, status: 0 };
    }
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => {});
      return { ok: false, status: response.status };
    }
    const body = await readCapped(response, limit).catch(() => null);
    if (!body) return { ok: false, status: 0 };
    return body.tooLarge ? { ok: false, tooLarge: true } : { ok: true, text: body.text, etag: response.headers.get("ETag") };
  };
  const json = async (path, limit) => {
    const result = await get(path, "application/vnd.github+json", limit);
    if (!result.ok) return result;
    try { return { ok: true, data: JSON.parse(result.text) }; } catch { return { ok: false, status: 0 }; }
  };
  const repo = "/repos/" + fullName;
  return {
    // 1. 배포 비교: SHA는 16진수 7~40자만.
    compare: (base, head) => json(`${repo}/compare/${base}...${head}`, LIMITS.compareBytes),
    // 2. 코드 검색: 검색어는 searchTerms가 영문·숫자·_·-·/ 40자로 거른 값이고 repo는 토큰 응답의 이름이다.
    search: term => json(`/search/code?q=${encodeURIComponent(term + " repo:" + fullName)}&per_page=10`, 64 * 1024),
    // 3. 파일 읽기: 금지 목록·경로 모양을 통과한 경로만.
    // raw 응답은 심볼릭 링크면 대상 파일 내용을 그대로 줘서(app/settings.py -> ../.env) 경로 검사를 비켜 간다.
    // 그래서 JSON으로 받아 type === "file"이고 응답 path가 요청한 경로와 같을 때만 쓴다(T112 수정1).
    // GitHub는 링크 대상이 일반 파일이면 대상 파일을 대상의 path로 돌려주고, 아니면 type "symlink"를 준다.
    file: async (path, ref) => {
      if (forbiddenPath(path)) return { ok: false, status: 0 };
      const encoded = path.split("/").map(encodeURIComponent).join("/");
      const result = await json(`${repo}/contents/${encoded}${ref ? "?ref=" + ref : ""}`, CONTENTS_JSON_BYTES);
      if (!result.ok) return result;
      return fileContent(result.data, path);
    },
  };
}

// base64(4/3)와 GitHub가 60자마다 넣는 줄바꿈, JSON 칸 몫을 더한 받는 상한. 풀고 나서 fetchBytes를 다시 본다.
const CONTENTS_JSON_BYTES = Math.ceil(LIMITS.fetchBytes * 4 / 3 * 61 / 60) + 8 * 1024;

/** contents JSON 응답 → { ok, text, blob } 또는 제외 이유. 링크·폴더·다른 경로는 { ok: false, symlink: true }. */
export function fileContent(data, path) {
  if (data?.type === "symlink" || data?.type === "submodule" || (data?.type === "file" && data.path !== path)) {
    return { ok: false, symlink: true };
  }
  if (data?.type !== "file" || data.encoding !== "base64" || typeof data.content !== "string") return { ok: false, status: 0 };
  let bytes;
  try {
    bytes = Uint8Array.from(atob(data.content.replace(/\s/g, "")), char => char.charCodeAt(0));
  } catch {
    return { ok: false, status: 0 };
  }
  if (bytes.byteLength > LIMITS.fetchBytes) return { ok: false, tooLarge: true };
  const blob = typeof data.sha === "string" && /^[0-9a-f]{40}$/.test(data.sha) ? data.sha : null;
  return { ok: true, text: new TextDecoder("utf-8", { fatal: false }).decode(bytes), blob };
}

/** ①·② 공통: 그 레포 하나·읽기로 좁힌 설치 토큰. 실패면 fail_ai_job(재시도 대상이면 아무것도 안 함) 후 null. */
async function repoToken(env, job) {
  const token = await installationToken(env, job.installation_id, job.repo_id);
  if (token.ok && /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/.test(token.fullName)) return token;
  const failure = token.ok ? { reason: "repo_mismatch", http_status: 201, app_verified: false, retry: false }
    : await tokenFailure(env, token);
  console.error(`ai_token_error status=${failure.http_status ?? 0} reason=${failure.reason} job=${job.id}`);
  if (!failure.retry) {
    await rpc(env, "fail_ai_job", { p_job: job.id, p_reason: failure.reason, p_http_status: failure.http_status,
      p_app_verified: failure.app_verified });
  }
  return null;
}

const fail = (env, job, reason, status) =>
  rpc(env, "fail_ai_job", { p_job: job.id, p_reason: reason, ...(Number.isSafeInteger(status) ? { p_http_status: status } : {}) });

async function sha256(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * 보낼 구간을 원문 줄로 고른 뒤 그 줄만 가린다(T112 수정1, CPU: 가리기 대상이 파일 전체 최대 128KB×8이 아니라
 * 보내는 60KB 안팎). 개인 키 검사는 이 앞에서 파일 전체로 한다. 가린 자리가 원문보다 길 수 있어 가린 뒤 크기가
 * limit를 넘으면 마지막 구간 끝 줄부터 뺀다. 고르지 않은 줄은 빈 문자열이라 원문이 남지 않는다.
 * @returns {{ ranges: number[][], lines: string[], bytes: number, count: number } | null}
 */
export function redactedRanges(text, terms, limit) {
  const raw = text.split("\n");
  if (raw.length > 1 && raw[raw.length - 1] === "") raw.pop();
  const ranges = chooseRanges(raw, terms, limit).map(([start, end]) => [start, end]);
  const lines = new Array(raw.length).fill("");
  let count = 0;
  // 여러 줄 비밀 값(T115 수정1): 구간이 블록 스칼라·여러 줄 따옴표 값의 중간에서 시작하면 여는 줄이 구간 밖이라
  // 구간만 가려서는 이어지는 줄을 알 수 없다. 파일 전체에서 앞 줄 때문에 가릴 줄을 먼저 찾아 그 줄을 바꿔 둔다.
  // 비밀 단어가 든 줄만 짝을 찾으므로 파일 전체를 훑어도 싸다.
  const multi = maskSecretLines(raw);
  for (const [start, end] of ranges) {
    const slice = raw.slice(start - 1, end).map((line, i) => (multi.carried[start - 1 + i] ? multi.lines[start - 1 + i] : line));
    const clean = redact(slice.join("\n"));
    const cleanLines = clean.text.split("\n");
    if (cleanLines.length !== end - start + 1) return null; // 가리기는 줄 수를 바꾸지 않는다. 바뀌면 보내지 않는다.
    // 구간 밖에서 연 값의 이어지는 줄이 구간에 있으면 하나로 센다. 구간이 빈 값과 그 값 사이 주석 줄에서 시작할 수
    // 있어(T115 수정4) 첫 줄만 보지 않고, 구간 안 첫 이어지는 줄이 구간 앞에서 연 값인지 본다.
    let opened = 0;
    for (let i = start - 1; i < end; i++) {
      if (multi.carried[i]) {
        opened = multi.carried[i] < start ? 1 : 0;
        break;
      }
    }
    count += clean.count + opened;
    cleanLines.forEach((line, i) => { lines[start - 1 + i] = line; });
  }
  const size = ([start, end]) => lines.slice(start - 1, end).reduce((sum, line) => sum + byteLength(line) + 1, 0);
  let bytes = ranges.reduce((sum, range) => sum + size(range), 0);
  while (ranges.length && bytes > limit) {
    const last = ranges[ranges.length - 1];
    bytes -= byteLength(lines[last[1] - 1]) + 1;
    lines[last[1] - 1] = "";
    if (last[1] > last[0]) last[1]--;
    else ranges.pop();
  }
  return ranges.length ? { ranges, lines, bytes, count } : null;
}

// ① 수집: 허용 목록 → 토큰 → 비교/검색/파일 → 금지 파일·개인 키 제외 → 가리기 → 사본 저장.
// 사본을 저장했으면 true(T141: 같은 실행에서 ② 호출로 이어 간다), 그 밖에는 false.
async function collect(env, deps, job, run) {
  // GitHub 읽기는 하나에 최대 5초. 예산 끝 8초(읽기 하나 + 저장 RPC) 안쪽이면 더 읽지 않고 모은 것만 저장한다.
  const late = () => run.deadline - run.now() < 8_000;
  if (!allowedRepo(job.repo_id, env)) {
    await fail(env, job, "not_allowed");
    return false;
  }
  const token = await repoToken(env, job);
  if (!token) return;
  const context = await rpc(env, "ai_runner_context", { p_job: job.id });
  if (!context?.incident) return; // 그사이 끝난 job
  const incident = context.incident;
  // T130: 요청문은 대시보드와 같은 재료(ai_runner_prompt)로 만든다. 검색어는 지금처럼 ai_incident 값으로 고른다.
  const prompt = await rpc(env, "ai_runner_prompt", { p_job: job.id });
  if (!prompt?.incident) return; // 그사이 끝난 job
  const terms = searchTerms(incident);
  const github = githubRead(token.token, token.fullName);
  const notes = [];

  let compared = [];
  const previous = context.previous_version, opened = context.opened_version;
  if (sha(previous) && sha(opened) && previous !== opened) {
    const result = await github.compare(previous, opened);
    if (result.tooLarge) notes.push({ note: "compare_too_large" });
    else if (result.ok && Array.isArray(result.data?.files)) {
      compared = result.data.files.filter(file => file?.status !== "removed" && typeof file?.filename === "string")
        .map(file => file.filename);
    }
  }
  const searched = [];
  for (const term of terms) {
    if (late()) break;
    const result = await github.search(term);
    if (!result.ok) continue;
    for (const item of Array.isArray(result.data?.items) ? result.data.items : []) {
      if (typeof item?.path === "string") searched.push(item.path);
    }
  }
  const { ranked, excluded } = rankCandidates({ compared, searched, terms, profile: context.profile });
  // 연 버전이 커밋이면 그 커밋에서, 아니면 GitHub 기본 브랜치에서 읽는다(ref 없음).
  const ref = sha(opened) ? opened : null;

  const sent = [];
  let used = 0, fetched = 0, redactions = 0;
  for (const candidate of ranked) {
    if (fetched >= LIMITS.files || LIMITS.totalBytes - used < 512) break;
    if (late()) {
      notes.push({ note: "time_limit" });
      break;
    }
    fetched++;
    const result = await github.file(candidate.path, ref);
    if (!result.ok) {
      excluded.push({ path: candidate.path,
        excluded: result.symlink ? "symlink" : result.tooLarge ? "too_large" : result.status === 404 ? "not_found" : "unreadable" });
      continue;
    }
    if (hasPrivateKey(result.text)) {
      excluded.push({ path: candidate.path, excluded: "private_key" });
      continue;
    }
    if (result.text.includes("\u0000")) {
      excluded.push({ path: candidate.path, excluded: "binary" });
      continue;
    }
    const picked = redactedRanges(result.text, terms, Math.min(LIMITS.fileBytes, LIMITS.totalBytes - used));
    if (!picked) {
      excluded.push({ path: candidate.path, excluded: "total_limit" });
      continue;
    }
    const { ranges, lines, bytes, count } = picked;
    used += bytes;
    redactions += count;
    sent.push({ path: candidate.path, ref: ref ?? "default", blob: result.blob, reason: candidate.reason, ranges, bytes, redactions: count, lines });
  }

  let issue = "";
  try {
    issue = String(deps.issuePrompt(prompt) ?? "");
  } catch (error) {
    console.error(`ai_prompt_error where=${error?.name ?? "unknown"} job=${job.id}`);
    issue = "";
  }
  const cleanIssue = redact(issue);
  redactions += cleanIssue.count;
  let { body } = buildPayload({ issue: cleanIssue.text, files: sent });
  while (byteLength(body) > PAYLOAD_MAX_BYTES && sent.length) {
    const dropped = sent.pop();
    excluded.push({ path: dropped.path, excluded: "total_limit" });
    ({ body } = buildPayload({ issue: cleanIssue.text, files: sent }));
  }
  const sentText = sent.map(file => file.ranges.map(([start, end]) => file.lines.slice(start - 1, end).join("\n")).join("\n")).join("\n");
  const injection = Boolean(deps.isStrong?.(issue) || deps.isStrong?.(sentText));
  const files = [...sent.map(({ lines, ...file }) => file), ...excluded, ...notes].slice(0, LIMITS.listed);
  const saved = await rpc(env, "save_ai_collection", { p_job: job.id, p_files: files, p_body: body, p_sha256: await sha256(body),
    p_redactions: redactions, p_injection: injection });
  return saved === true;
}

// T138: 다시 불러 볼 만한 실패. 429·시간 초과·연결 실패와 Gemini 쪽 일시 오류(500·502·503·504).
// 501(UNIMPLEMENTED)과 400·403·404는 같은 요청·키·모델이면 다시 불러도 같아 넣지 않는다.
const TRANSIENT_HTTP = new Set([500, 502, 503, 504]);
const retryable = result => result.reason === "rate_limited" || result.reason === "timeout" || result.reason === "ai_unavailable" ||
  (result.reason === "ai_http" && TRANSIENT_HTTP.has(result.status));
// T138: n번째 호출이 일시적으로 실패하면 이만큼 뒤에 다시 부른다(2분·5분·10분). 상한(호출 4번, 첫 호출 뒤 45분)은
// DB defer_ai_call이 판정한다. DB가 60초~1시간으로 자른다.
// T141: Gemini가 다시 시도 시각(RetryInfo·Retry-After)을 주면 그 값과 정해 둔 단계 중 큰 값을 쓴다. 짧은 값(예: 37초)을
// 그대로 쓰면 같은 과부하 구간 안에서 4번을 빨리 써 버리고, 긴 값(하루 한도)은 그대로 넘겨 DB가 창을 넘었다고 끝낸다.
export const RETRY_DELAYS_S = [120, 300, 600];
export const retryDelay = (callNo, hint) => {
  const planned = RETRY_DELAYS_S[Math.min(Math.max(callNo, 1), RETRY_DELAYS_S.length) - 1];
  return Number.isSafeInteger(hint) && hint > planned ? hint : planned;
};

// ② AI 호출: 허용 목록 → 토큰으로 접근 확인 → start_ai_call(한도) → 저장된 사본 그대로 → 응답 검사 → 보고서.
async function call(env, deps, job, model, run) {
  if (!allowedRepo(job.repo_id, env)) return fail(env, job, "not_allowed");
  if (typeof job.body !== "string" || job.sha256 !== await sha256(job.body)) return fail(env, job, "payload_mismatch");
  const token = await repoToken(env, job);
  if (!token) return; // 토큰은 접근 확인으로만 쓰고 GitHub를 읽지 않는다.
  const left = run.deadline - run.now() - FINISH_MARGIN_MS;
  const aiTimeout = deps.aiTimeoutMs ?? AI_TIMEOUT_MS;
  if (left < Math.min(MIN_CALL_MS, aiTimeout)) {
    console.error(`ai_runner_deferred stage=call job=${job.id}`);
    return; // 잠금이 풀리면 다음 회차에 다시 잡힌다. 아직 호출 기록을 쓰지 않아 호출 수(calls)도 그대로다.
  }
  // 문제가 모두 닫혔으면 DB가 skipped(closed)로 끝내고 false를 준다(T131).
  if (await rpc(env, "start_ai_call", { p_job: job.id, p_prompt_version: PROMPT_VERSION }) !== true) return;
  // T131: 이번이 몇 번째 호출인가. claim 응답의 calls는 이 호출 전의 수다. 잡기 횟수(attempts)는 AI를 부르기 전에
  // 돌아간 회차도 세므로 다시 시도 판단에 쓰지 않는다(2차 시험 ④ 날씨: 18:30 회차가 호출 없이 두 번째 기회를 썼다).
  const callNo = (Number.isSafeInteger(job.calls) ? job.calls : 0) + 1;
  // 남은 시간은 start_ai_call이 돌아온 뒤 다시 잰다. 앞에서 잰 값을 쓰면 그 RPC 시간(최대 5초)만큼 예산을 넘어
  // 최악 125초가 된다. 호출은 이미 기록했으니 남은 시간이 줄었어도 부르고, 제한만 남은 시간에 맞춘다.
  const timeoutMs = Math.max(1, Math.min(aiTimeout, run.deadline - run.now() - FINISH_MARGIN_MS));
  const started = run.now();
  const result = await model.investigate({ system: SYSTEM, user: job.body, schema: REPORT_SCHEMA, timeoutMs });
  const elapsed = Math.max(0, run.now() - started);
  // T130: 시간 초과가 우리 제한에 걸린 것인지(elapsed≈timeout), 응답 머리를 못 받았는지 본문을 읽다 끊겼는지(phase),
  // 어떤 모델·생각 설정·크기였는지 남긴다. 요청문·코드·응답 본문은 찍지 않는다.
  const facts = `model=${model.model} thinking=${model.thinking ?? "none"} elapsed_ms=${elapsed} ` +
    `timeout_ms=${timeoutMs} bytes=${byteLength(job.body)} call=${callNo} claim=${job.attempts ?? 0} job=${job.id}`;
  // T131: 같은 수치를 DB(ai_jobs.call_log)에도 남긴다. 2차 시험에서는 Worker 로그를 볼 수 없어 생각 토큰·걸린 시간을
  // 재지 못했다. 이 기록이 실패해도 보고서 저장은 막지 않는다(마이그레이션 전 DB면 404).
  await rpc(env, "note_ai_call", { p_job: job.id, p_stats: {
    result: result.ok ? "ok" : result.reason, elapsed_ms: elapsed, timeout_ms: timeoutMs, bytes: byteLength(job.body),
    model: model.model, thinking: model.thinking ?? "none",
    ...(result.ok ? { thoughts: result.thoughts ?? undefined, input_tokens: result.usage?.input_tokens ?? undefined,
      output_tokens: result.usage?.output_tokens ?? undefined }
      : { phase: result.phase, finish: result.finish, http_status: result.status, error_status: result.error_status }),
  } }).catch(error => console.error(`ai_note_error status=${error?.status ?? 0} job=${job.id}`));
  if (!result.ok) {
    console.error(`ai_call_error reason=${result.reason} status=${result.status ?? 0} error=${result.error_status ?? "-"} ` +
      `phase=${result.phase ?? "-"} finish=${result.finish ?? "-"} ${facts}`);
    // 400·403·404 같은 요청·키·모델 문제는 다시 불러도 같아 바로 끝낸다.
    if (!retryable(result)) return fail(env, job, result.reason, result.status);
    // T138: 일시적 실패는 점점 늘어나는 간격 뒤에 다시 부른다. DB가 잠금(locked_until)을 그 시각까지 늦춰 어느 실행도
    // 그 전에 잡지 않는다. 상한을 넘었거나 그사이 문제가 닫혔으면 DB가 끝내고(체험 돌려주기 포함) false를 준다.
    const delay = retryDelay(callNo, result.retry_after_s);
    try {
      const deferred = await rpc(env, "defer_ai_call", { p_job: job.id, p_call: callNo, p_reason: result.reason, p_delay_s: delay,
        p_http_status: result.status ?? null });
      console.log(`ai_call_retry ${deferred === true ? "scheduled" : "ended"} delay_s=${delay} ` +
        `hint=${result.retry_after_s ?? "-"} call=${callNo} job=${job.id}`);
    } catch (error) {
      // defer_ai_call이 없는 DB(배포 순서가 바뀜)거나 RPC가 실패했다. 잠금(3분)이 풀리면 다음 회차가 다시 잡고,
      // claim_ai_job의 호출 수 상한이 끝을 지킨다.
      console.error(`ai_defer_error status=${error?.status ?? 0} job=${job.id}`);
    }
    return;
  }
  console.log(`ai_call_done input=${result.usage?.input_tokens ?? 0} output=${result.usage?.output_tokens ?? 0} ` +
    `thoughts=${result.thoughts ?? 0} ${facts}`);
  const report = checkReport(result.text, Array.isArray(job.files) ? job.files : []);
  if (!report) {
    console.error(`ai_call_error reason=bad_response job=${job.id}`);
    return fail(env, job, "bad_response");
  }
  await rpc(env, "finish_ai_job", { p_job: job.id, p_report: report, p_usage: result.usage });
}

/**
 * 1분 Cron 한 번(T144). deps.issuePrompt(ai_runner_prompt 응답)는 대시보드와 같은 요청문(issue.js)을, deps.isStrong은
 * issue-prompt.ts의 주입 문장 검사를 준다(entry.js가 넘긴다). 시험은 now·aiTimeoutMs·runBudgetMs·callBudgetMs를 바꿀 수 있다.
 * T162: deps.model(model/index.js와 같은 모양의 제공자)을 주면 그 모델을 부른다. 채점 실행기(worker/tests/eval)가
 * 같은 경로에 가짜 모델을 끼운다. entry.js는 넘기지 않으므로 운영은 늘 env로 고른다.
 */
export async function runInvestigation(env, deps) {
  const now = deps.now ?? Date.now;
  const begun = now();
  const run = { now, deadline: begun + (deps.runBudgetMs ?? RUN_BUDGET_MS) };
  if (!ready(env)) return "off";
  const model = deps.model ?? chooseModel(env);
  if (!model) return "off";
  let stage = "call";
  try {
    const job = await rpc(env, "claim_ai_job", { p_stage: "call" });
    if (job) {
      await call(env, deps, job, model, { now, deadline: begun + (deps.callBudgetMs ?? CALL_BUDGET_MS) });
      return stage;
    }
    stage = "collect";
    const next = await rpc(env, "claim_ai_job", { p_stage: "collect" });
    if (!next) return "idle";
    const saved = await collect(env, deps, next, run);
    if (!saved) return stage;
    // T141: 사본을 저장했으면 다음 Cron을 기다리지 않고 같은 실행에서 ② 호출을 잡는다. 전에는 문제가 열린 뒤
    // 수집 회차와 호출 회차가 따로라 첫 호출이 약 3분 늦었다(T139 재시험: job 01:05:07, 첫 호출 01:08:05).
    // 호출 예산(120초)은 여기서 새로 잰다. 실행 전체는 25초 + 120초 = 최대 145초로 Cron 벽시계 한도(15분) 안이고,
    // 호출 단계 job은 claim 때 다시 3분 잠겨 1분·2분 뒤 회차와 겹쳐도 그 회차들은 이 job을 건너뛴다. 저장과 이 claim
    // 사이에 다른 회차가 먼저 잡으면 이 claim은 null(또는 다른 job)을 받아 같은 job을 두 번 부르지 않는다.
    stage = "call";
    // T145: 위의 ready(env)와 이름이 겹쳐 함수를 가리던 지역 변수 이름을 바꿨다. 동작은 같다.
    const callJob = await rpc(env, "claim_ai_job", { p_stage: "call" });
    if (!callJob) return "collect";
    await call(env, deps, callJob, model, { now, deadline: now() + (deps.callBudgetMs ?? CALL_BUDGET_MS) });
    return "collect+call";
  } catch (error) {
    // 잠금(locked_until)이 지나면 다음 회차에 다시 잡힌다. 코드·토큰은 찍지 않는다.
    console.error(`ai_runner_error stage=${stage} where=${error?.where ?? error?.name ?? "unknown"} status=${error?.status ?? 0}`);
    return "error";
  }
}
