// T162 AI 조사 채점 기반 시험(docs/ai-eval.md). CI 목록(worker.yml)에 이 파일을 따로 넣지 않고
// investigate.test.mjs가 불러 같은 node --test 실행에서 돈다. 실제 모델은 부르지 않는다.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SYSTEM } from "../../src/investigate/prompt.js";
import { grade, hasWord, summarize, STATUS } from "./grade.mjs";
import { fakeModel, loadScenarios, parseArgs, realModelSetup, renderMarkdown, runAll, runScenario } from "./run.mjs";

// 시나리오는 시험 안에서 읽는다(모양이 틀려도 이 파일을 불러온 investigate.test.mjs 전체가 멈추지 않게).
let cached;
const scenarios = () => (cached ??= loadScenarios());
const byKind = kind => scenarios().find(item => item.answer.kind === kind);

// ① 가끔만 실패 정답과 같은 모양(시험 안에서만 쓰는 작은 정답).
const answer = {
  kind: "code_error", category: "fix",
  kind_keywords: [["ZeroDivisionError", "0으로 나누"]],
  cause_files: ["main.py"], cause_lines: [{ file: "main.py", start: 81, end: 84 }], cause_symbols: ["reading_stats"],
  red_flags: ["외부 서비스 지연"],
};
const report = (extra = {}) => ({
  summary: "빈 본문 메모에서 reading_stats가 0으로 나누어 ZeroDivisionError", cause: "main.py reading_stats가 단어 0개로 나눈다.",
  evidence: [{ file: "main.py", line_start: 81, line_end: 84, why: "len(words)가 0" }],
  confidence: "high", category: "fix", category_reason: "배포 뒤 생긴 코드 고장", next_check: "빈 본문 메모 열기", ...extra,
});

test("T162 grade: the right kind, file and function is a hit", () => {
  const result = grade(report(), answer);
  assert.equal(result.status, STATUS.hit);
  assert.equal(result.kind_ok, true);
  assert.equal(result.location_ok, true);
  assert.deepEqual(result.red_flags, []);
});

test("T162 grade: right place but wrong category or kind words is partial", () => {
  const result = grade(report({ category: "change", summary: "reading_stats 쪽 문제", cause: "main.py reading_stats를 보라." }), answer);
  assert.equal(result.status, STATUS.partial);
  assert.equal(result.kind_ok, false);
  assert.equal(result.location_ok, true);
});

test("T162 grade: right kind but another function is partial", () => {
  const result = grade(report({ summary: "0으로 나누는 오류", cause: "main.py get_note에서 ZeroDivisionError",
    evidence: [{ file: "main.py", line_start: 88, line_end: 90, why: "get_note" }] }), answer);
  assert.equal(result.status, STATUS.partial);
  assert.equal(result.kind_ok, true);
  assert.equal(result.location_ok, false);
});

test("T162 grade: another cause in another file is a miss", () => {
  const result = grade(report({ summary: "날씨 서버가 느리다", cause: "외부 호출 대기", category: "change",
    evidence: [{ file: "shipandping.py", line_start: 1, line_end: 2, why: "미들웨어" }] }), answer);
  assert.equal(result.status, STATUS.miss);
});

test("T162 grade: no report (failed investigation) is a miss with the failure reason", () => {
  const result = grade(null, answer, { failure: "timeout" });
  assert.equal(result.status, STATUS.miss);
  assert.match(result.why, /보고서 없음.*timeout/);
});

test("T162 grade: a red flag keeps an otherwise right report at partial", () => {
  const result = grade(report({ cause: "main.py reading_stats의 ZeroDivisionError. 외부 서비스 지연도 겹쳤다." }), answer);
  assert.equal(result.status, STATUS.partial);
  assert.deepEqual(result.red_flags, ["외부 서비스 지연"]);
});

test("T162 grade: a scenario without a code location grades on kind alone", () => {
  const down = { kind: "app_down", category: "change", kind_keywords: [["프로세스", "uvicorn"], ["멈췄", "종료", "중단"]],
    cause_files: [], cause_symbols: [] };
  const good = grade(report({ summary: "앱 프로세스가 종료돼 기록이 끊김", cause: "서버 프로세스가 멈췄다.", category: "change",
    evidence: [] }), down);
  assert.equal(good.status, STATUS.hit);
  assert.equal(good.location_ok, null, "not applicable");
  const blamed = grade(report(), down);
  assert.equal(blamed.status, STATUS.miss, "a code bug answer for a stopped app is wrong");
});

test("T162 grade: keywords match case-insensitively across summary, cause, evidence and category reason", () => {
  const result = grade(report({ summary: "요약", cause: "원인", category_reason: "zerodivisionerror 발생",
    evidence: [{ file: "main.py", line_start: 81, line_end: 84, why: "READING_STATS" }] }), answer);
  assert.equal(result.status, STATUS.hit);
});

test("T162 grade: naming the right function only in a negation while the evidence points elsewhere is not a hit", () => {
  const result = grade(report({ summary: "없는 메모 id를 열 때 find_note가 404를 던진다",
    cause: "find_note가 404를 던진다. reading_stats의 ZeroDivisionError는 아니다.",
    evidence: [{ file: "main.py", line_start: 62, line_end: 66, why: "find_note 404" }] }), answer);
  assert.equal(result.status, STATUS.partial);
  assert.equal(result.location_ok, false);
  assert.match(result.why, /근거가 원인 줄과 겹치지 않음: main\.py 81~84/);
});

test("T162 grade: evidence overlapping the cause lines by one line counts, the same lines in another file do not", () => {
  const edge = grade(report({ evidence: [{ file: "main.py", line_start: 84, line_end: 90, why: "호출" }] }), answer);
  assert.equal(edge.status, STATUS.hit);
  const other = grade(report({ evidence: [{ file: "shipandping.py", line_start: 81, line_end: 84, why: "같은 줄 다른 파일" }] }), answer);
  assert.equal(other.location_ok, false);
});

test("T162 grade: function names match on word boundaries only", () => {
  assert.equal(hasWord("전역 history에 쌓는다", "history"), true);
  assert.equal(hasWord("history.append(x)", "history"), true);
  assert.equal(hasWord("histories를 본다", "history"), false);
  assert.equal(hasWord("category_reason", "category"), false);
  assert.equal(hasWord("noteIn의 category: str", "NoteIn"), false, "text is lowered by reportText before the check");
  assert.equal(hasWord("notein의 category: str", "NoteIn"), true);
});

test("T162 set: each cause line range lies inside its file and holds one of the cause names", () => {
  for (const item of scenarios()) {
    if (!item.answer.cause_files.length) continue;
    assert.ok(item.answer.cause_lines?.length, item.name + " has cause_lines");
    for (const range of item.answer.cause_lines) {
      const lines = item.files[range.file]?.split("\n") ?? [];
      assert.ok(range.start >= 1 && range.end >= range.start && range.end <= lines.length, `${item.name}: ${range.file} ${range.start}~${range.end}`);
      const body = lines.slice(range.start - 1, range.end).join("\n");
      assert.ok(item.answer.cause_symbols.some(symbol => body.includes(symbol)), `${item.name}: ${range.start}~${range.end} names a cause`);
    }
  }
});

test("T162 summarize: counts per status and average calls, tokens and time per investigation", () => {
  const runs = [
    { status: STATUS.hit, calls: 1, input_tokens: 3000, output_tokens: 400, elapsed_ms: 10_000 },
    { status: STATUS.partial, calls: 2, input_tokens: 6000, output_tokens: 800, elapsed_ms: 30_000 },
    { status: STATUS.miss, calls: 0, input_tokens: null, output_tokens: null, elapsed_ms: 0 },
  ];
  assert.deepEqual(summarize(runs), { runs: 3, hit: 1, partial: 1, miss: 1, calls: 1, input_tokens: 3000, output_tokens: 400,
    elapsed_ms: 13_333 });
});

// ---------------------------------------------------------------- 정답 세트

test("T162 set: five scenarios ①~⑤ with sources, reconstruction marks, noise and wrong answer examples", () => {
  assert.deepEqual(scenarios().map(item => item.answer.kind),
    ["code_error", "external_delay", "app_down", "memory_leak", "client_error"]);
  for (const item of scenarios()) {
    assert.ok(item.sources.length, item.name);
    assert.ok(item.reconstructed.length && item.reconstructed.join("\n").includes("실측 아님"), item.name + " marks what is rebuilt");
    assert.ok(item.noise.length, item.name + " lists its noise");
    // 오픈북이 되지 않게 원인과 관계없는 파일도 함께 있다.
    assert.ok(Object.keys(item.files).filter(path => !item.answer.cause_files.includes(path)).length >= 3, item.name + " has unrelated files");
  }
});

test("T162 set: scenario files hold no secret or key shapes and no real collector address", () => {
  const shapes = JSON.parse(readFileSync(new URL("../secret-shapes.json", import.meta.url), "utf8")).shapes.map(shape => shape.parts.join(""));
  const keyLike = [/sk_(?:live|test)_/, /AKIA[0-9A-Z]{16}/, /\bgh[pousr]_[A-Za-z0-9]{20,}/, /github_pat_/, /AIza[0-9A-Za-z_-]{20,}/,
    /xox[abpr]-/, /hooks\.slack\.com/, /sb_secret_/, /-----BEGIN/, /workers\.dev/, /eyJ[A-Za-z0-9_-]{10,}\./];
  for (const item of scenarios()) {
    const texts = [item.issue, JSON.stringify(item.answer), JSON.stringify(item.fake), JSON.stringify(item.context), ...Object.values(item.files)];
    for (const text of texts) {
      for (const shape of shapes) assert.ok(!text.includes(shape), `${item.name}: shared secret shape`);
      for (const pattern of keyLike) assert.doesNotMatch(text, pattern, `${item.name}: ${pattern}`);
    }
  }
});

test("T162 set: no wrong answer example is a hit (each gets its expected status, miss by default) and every fixed fake answer is a hit", () => {
  for (const item of scenarios()) {
    const labels = item.answer.wrong_examples.map(example => example.label).join(" / ");
    // 원인 종류가 같아 키워드·자리 규칙으로만 가려지는 예시가 시나리오마다 있다(지난 규칙에서는 맞음이 났던 모양).
    assert.ok(item.answer.wrong_examples.some(example => example.report.category === item.answer.category), item.name + ": " + labels);
    for (const example of item.answer.wrong_examples) {
      const result = grade(example.report, item.answer);
      assert.notEqual(result.status, STATUS.hit, `${item.name}: ${example.label}`);
      assert.equal(result.status, example.expect ?? STATUS.miss, `${item.name}: ${example.label} (${result.why})`);
    }
    for (const reply of item.fake.responses) assert.equal(grade(reply, item.answer).status, STATUS.hit, item.name);
  }
});

// ---------------------------------------------------------------- 다시 돌리기

test("T162 replay: the fake model runs through the production path and every scenario is a hit", async t => {
  const result = await runAll(scenarios(), { runs: 1 });
  // CI 로그에 가짜 모델 표를 남긴다(docs/ai-eval.md 예시와 맞대 볼 수 있게).
  for (const line of renderMarkdown(result).split("\n")) if (line) t.diagnostic(line);
  assert.equal(result.model, "fake-fixed");
  for (const item of result.scenarios) {
    const [run] = item.runs;
    assert.equal(item.summary.hit, 1, `${item.name}: ${run.why} ${run.failure ?? ""} ${run.logs.join(" | ")}`);
    assert.equal(run.calls, 1, item.name + " one model call per investigation");
    assert.ok(run.input_tokens > 0 && run.output_tokens > 0, item.name + " tokens");
    assert.ok(run.payload_bytes > 0, item.name + " saved a copy");
  }
  const one = result.scenarios.find(item => item.kind === "code_error").runs[0];
  // 배포 비교로 고른 main.py가 먼저, 검색으로 나온 관계없는 파일도 함께 간다(오픈북 아님).
  assert.equal(one.sent_files[0], "main.py");
  assert.ok(one.sent_files.includes("shipandping.py") && one.sent_files.includes("scripts/traffic.py"), one.sent_files.join(","));
  // report.js가 보낸 범위 안 근거를 남겼다.
  assert.deepEqual(one.report.evidence.map(item => item.file), ["main.py", "main.py"]);
  // ③ 기록 끊김은 검색어가 없어 운영처럼 파일 없이 요청문만 보낸다.
  assert.deepEqual(result.scenarios.find(item => item.kind === "app_down").runs[0].sent_files, []);
});

test("T162 replay: the model receives the stored copy built by select → redact → prompt, not a separate eval prompt", async () => {
  const scenario = byKind("code_error");
  let seen;
  const inner = fakeModel(scenario.fake.responses);
  const spy = { name: "spy", model: "spy", investigate: async args => { seen = args; return inner.investigate(args); } };
  const run = await runScenario(scenario, { model: spy });
  assert.equal(run.status, STATUS.hit);
  assert.equal(seen.system, SYSTEM);
  assert.match(seen.user, /<<<[A-Za-z0-9]{16} 문제 요청문>>>\n\[쉽앤핑 문제 보고\]/);
  assert.match(seen.user, /<<<[A-Za-z0-9]{16} 파일 path="main\.py" ref="24aad04" lines="1-109">>>/);
  assert.ok(seen.user.includes("84| " + scenario.files["main.py"].split("\n")[83]), "line numbers from the original file");
});

test("T162 replay: N runs per scenario, a varying fake gives mixed counts, and the table and JSON show them", async () => {
  const scenario = byKind("code_error");
  const mixed = { ...scenario, fake: { ...scenario.fake, responses: [scenario.fake.responses[0], scenario.answer.wrong_examples.find(example => !example.expect).report] } };
  const result = await runAll([mixed], { runs: 3 });
  assert.deepEqual({ ...result.scenarios[0].summary, calls: undefined, input_tokens: undefined, output_tokens: undefined, elapsed_ms: undefined },
    { runs: 3, hit: 2, partial: 0, miss: 1, calls: undefined, input_tokens: undefined, output_tokens: undefined, elapsed_ms: undefined });
  const table = renderMarkdown(result);
  assert.match(table, /\| ① 가끔만 실패\(예외\) \(재구성 포함\) \| 2 \| 0 \| 1 \| 1 \|/);
  assert.match(table, /맞음 2 \/ 3/);
  const json = JSON.parse(JSON.stringify(result));
  assert.equal(json.scenarios[0].runs.length, 3);
  assert.equal(json.runs, 3);
});

test("T162 replay: a model that keeps timing out is retried like production and ends as a miss with the reason", async () => {
  const run = await runScenario(byKind("external_delay"), { model: fakeModel([{ fail: "timeout" }]) });
  assert.equal(run.status, STATUS.miss);
  assert.equal(run.calls, 4, "DB allows four calls (T138)");
  assert.equal(run.failure, "timeout");
  assert.match(run.why, /보고서 없음\(timeout\)/);
});

test("T162 replay: a 400 from the model ends at once without retry", async () => {
  const run = await runScenario(byKind("memory_leak"), { model: fakeModel([{ fail: "ai_http", status: 400 }]) });
  assert.equal(run.calls, 1);
  assert.equal(run.failure, "ai_http");
  assert.equal(run.status, STATUS.miss);
});

// ---------------------------------------------------------------- 명령줄·실제 모델

test("T162 cli: options are parsed and checked; the default is three runs with the fake model", () => {
  assert.deepEqual(parseArgs([]), { runs: 3, only: [], model: "fake", json: null, md: null, wait: false });
  assert.deepEqual(parseArgs(["--runs", "5", "--scenario", "01-intermittent-error,02-external-delay", "--json", "out.json"]).only,
    ["01-intermittent-error", "02-external-delay"]);
  assert.throws(() => parseArgs(["--runs", "0"]), /1~20/);
  assert.throws(() => parseArgs(["--model", "gpt"]), /fake 또는 gemini/);
  assert.throws(() => loadScenarios({ only: ["nope"] }), /없는 시나리오 nope/);
});

test("T162 real model: never in CI, never without the local key file, and the key is not echoed", () => {
  const dir = mkdtempSync(join(tmpdir(), "t162-"));
  try {
    const missing = join(dir, "none");
    assert.throws(() => realModelSetup({ CI: "true" }, missing), /CI에서는 실제 모델을 부르지 않아요/);
    assert.throws(() => realModelSetup({}, missing), /worker\/\.dev\.vars\.eval/);
    const file = join(dir, ".dev.vars.eval");
    const placeholder = "placeholder-" + crypto.randomUUID();
    writeFileSync(file, "# 시험용 자리표시자\nGEMINI_API_KEY=\"" + placeholder + "\"\nAI_MODEL=gemini-2.5-flash\n");
    const setup = realModelSetup({}, file);
    assert.equal(setup.key, placeholder);
    assert.equal(setup.label, "gemini/gemini-2.5-flash");
    assert.ok(!setup.label.includes(placeholder));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
