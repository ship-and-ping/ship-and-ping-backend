// T162 AI 조사 채점 기반 시험(docs/ai-eval.md). CI 목록(worker.yml)에 이 파일을 따로 넣지 않고
// investigate.test.mjs가 불러 같은 node --test 실행에서 돈다. 실제 모델은 부르지 않는다.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PROMPT_VERSION, SYSTEM } from "../../src/investigate/prompt.js";
import { RETRY_DELAYS_S, TIMING } from "../../src/investigate/index.js";
import { DEFAULT_GEMINI_MODEL, geminiModel } from "../../src/investigate/model/gemini.js";
import { clauses, grade, hasKeyword, hasWord, isNegated, overlaps, summarize, STATUS } from "./grade.mjs";
import { measure, saysUnknown, table } from "./compare.mjs";
import { issueFor } from "./issues.mjs";
import { SYMPTOM, runRepros } from "./repro.mjs";
import { JUDGE_PROMPT_VERSION, JUDGE_SCHEMA, JUDGE_SYSTEM, calibrate, judgePrompt, labeledExamples, modelJudge, parseVerdict, renderCalibration,
  ruleEchoJudge, scriptedJudge } from "./judge.mjs";
import { BUDGET_LINE, DAILY_QUOTA_LINE, DEFAULT_BUDGET, DEFAULT_RPM, MAX_DEFER_WAIT_S, createGate, dailyExhausted, exitCodeFor, fakeModel,
  guideLine, inspectError, leftoverHint, loadScenarios, main, scenarioTotals, makeJudge, MODEL_NAME, nextCommand, paced, parseArgs, quotaResetKst, readPrevious, realModelSetup, rescorePrevious,
  renderMarkdown, runAll, runScenario, shellWord, totals, writeFileAtomic } from "./run.mjs";

// 시나리오는 시험 안에서 읽는다(모양이 틀려도 이 파일을 불러온 investigate.test.mjs 전체가 멈추지 않게).
let cached;
const scenarios = () => (cached ??= loadScenarios());
// 이어 돌리기·예산 시험은 처음 다섯 시나리오의 판 수로 쓰였다. 시나리오가 늘어도 같은 다섯 개로 돈다(V2-T14).
const firstFive = () => scenarios().slice(0, 5);
const FIVE = "01-intermittent-error,02-external-delay,03-app-down,04-memory-leak,05-client-error-surge";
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

test("T164 grade: a scenario without a code location grades on kind and on not blaming code", () => {
  const down = { kind: "app_down", category: "change", kind_keywords: [["프로세스", "uvicorn"], ["멈췄", "종료", "중단"]],
    cause_files: [], cause_symbols: [] };
  const good = grade(report({ summary: "앱 프로세스가 종료돼 기록이 끊김", cause: "서버 프로세스가 멈췄다.", category: "change",
    evidence: [] }), down);
  assert.equal(good.status, STATUS.hit);
  assert.equal(good.location_ok, true, "no code blamed");
  const blamed = grade(report(), down);
  assert.equal(blamed.status, STATUS.miss, "a code bug answer for a stopped app is wrong");
});

test("T164 grade: kind keywords count in summary, cause, evidence and category reason, cause names only in summary and cause", () => {
  const result = grade(report({ summary: "요약", cause: "READING_STATS", category_reason: "zerodivisionerror 발생",
    evidence: [{ file: "main.py", line_start: 81, line_end: 84, why: "근거" }] }), answer);
  assert.equal(result.status, STATUS.hit);
  // 지적 ①: 근거 이유에만 정답 이름이 있고 요약·원인은 다른 곳을 말하면 자리가 맞지 않는다.
  const listed = grade(report({ summary: "없는 메모 id에 find_note가 404를 던져 ZeroDivisionError처럼 보임", cause: "main.py find_note가 404를 던진다.",
    evidence: [{ file: "main.py", line_start: 62, line_end: 66, why: "find_note 404" },
      { file: "main.py", line_start: 81, line_end: 84, why: "reading_stats도 이 요청에서 불림" }] }), answer);
  assert.equal(listed.location_ok, false);
  assert.equal(listed.status, STATUS.partial);
  assert.match(listed.why, /요약·원인에 원인 이름 없음/);
});

test("T164 grade: naming the right cause only in a negated sentence counts for neither kind nor place", () => {
  const result = grade(report({ summary: "없는 메모 id를 열 때 find_note가 404를 던진다",
    cause: "find_note가 404를 던진다. reading_stats의 ZeroDivisionError는 아니다.",
    evidence: [{ file: "main.py", line_start: 62, line_end: 66, why: "find_note 404" }] }), answer);
  assert.equal(result.status, STATUS.miss);
  assert.equal(result.kind_ok, false);
  assert.equal(result.location_ok, false);
  assert.match(result.why, /근거가 원인 줄과 겹치지 않음: main\.py 81~84/);
  // 근거가 정답 줄을 짚어도 이름을 부정문으로만 말하면 자리가 맞지 않는다.
  const onLines = grade(report({ summary: "0으로 나누는 오류", cause: "reading_stats가 원인은 아니다.",
    evidence: [{ file: "main.py", line_start: 81, line_end: 84, why: "근거" }] }), answer);
  assert.equal(onLines.location_ok, false);
});

test("T164 grade: evidence on the cause lines without the cause name is not the place", () => {
  const result = grade(report({ summary: "빈 본문 메모에서 0으로 나누어 ZeroDivisionError", cause: "main.py 84행에서 단어 수로 나눈다.",
    evidence: [{ file: "main.py", line_start: 81, line_end: 84, why: "len(words)가 0" }] }), answer);
  assert.equal(result.kind_ok, true);
  assert.equal(result.location_ok, false);
  assert.equal(result.status, STATUS.partial);
  assert.match(result.why, /요약·원인에 원인 이름 없음\(부정문 제외\): reading_stats/);
});

test("T164 grade: red flags inside an exclusion sentence do not mark a right report", () => {
  const right = grade(report({ cause: "main.py reading_stats가 단어 0개로 나눈다. 외부 서비스 지연은 아니다." }), answer);
  assert.equal(right.status, STATUS.hit, right.why);
  assert.deepEqual(right.red_flags, []);
  const delay = byKind("external_delay");
  const deploy = grade({ summary: "날씨 보기가 외부 날씨 서버 응답 지연으로 느려짐",
    cause: "get_note_weather가 urlopen으로 날씨 서버를 기다린다. 253e4f8 배포가 원인은 아니다.",
    evidence: [{ file: "main.py", line_start: 86, line_end: 94, why: "외부 호출 대기" }], confidence: "high",
    category: "change", category_reason: "코드 밖 원인" }, delay.answer);
  assert.equal(deploy.status, STATUS.hit, deploy.why);
  const down = byKind("app_down");
  const stopped = grade({ summary: "앱 프로세스가 종료되어 기록이 끊김", cause: "uvicorn 프로세스가 멈췄다. 외부 서비스 지연은 아니다.",
    evidence: [], confidence: "medium", category: "change", category_reason: "운영 문제" }, down.answer);
  assert.equal(stopped.status, STATUS.hit, stopped.why);
  // 같은 말을 부정 없이 쓰면 여전히 틀린 답 표시다.
  const flagged = grade({ summary: "앱 프로세스가 종료되어 기록이 끊김", cause: "uvicorn 프로세스가 멈췄다. 외부 서비스 지연이 겹쳤다.",
    evidence: [], confidence: "medium", category: "change", category_reason: "운영 문제" }, down.answer);
  assert.equal(flagged.status, STATUS.partial);
  assert.deepEqual(flagged.red_flags, ["외부 서비스"]);
});

test("T164 grade: in 'X가 아니라 Y' only X is negated", () => {
  const result = grade(report({ summary: "외부 서비스 지연이 아니라 reading_stats의 ZeroDivisionError", cause: "main.py 코드 문제다." }), answer);
  assert.equal(result.status, STATUS.hit, result.why);
  const reversed = grade(report({ summary: "reading_stats의 ZeroDivisionError가 아니라 외부 서비스 지연", cause: "main.py 코드 문제는 아니다." }), answer);
  assert.equal(reversed.kind_ok, false);
  assert.deepEqual(reversed.red_flags, ["외부 서비스 지연"]);
});

test("T164 negation: exclusion phrases are negated, plain cause sentences with 않·없 stay", () => {
  for (const sentence of ["배포가 원인은 아니다.", "외부 서비스 지연은 아니다", "reading_stats가 원인이 아니며", "날씨 서버 문제로 보이지 않는다.",
    "원인으로 판단되지 않음", "find_note와는 관계없다.", "notes_version은 누수와 관련 없다", "외부 지연은 배제했다", "계산은 문제없다.",
    "이 현상과 무관하다", "it is not the weather service", "deploy was ruled out"]) {
    assert.equal(isNegated(sentence), true, sentence);
  }
  for (const sentence of ["reading_stats가 단어 수 0을 확인하지 않아 ZeroDivisionError가 난다.", "category 없이 보내는 요청이 422",
    "기본값 없는 필수 칸", "버전도 바뀌지 않았다.", "본문을 처리하지 못하는 고장", "날씨 서버가 늦게 답한다"]) {
    assert.equal(isNegated(sentence), false, sentence);
  }
  assert.deepEqual(clauses("외부 호출이 24ms에서 2,506ms로 늘었고, 코드 변경 때문이 아니다. main.py를 본다\n둘째 줄"),
    ["외부 호출이 24ms에서 2,506ms로 늘었고", "코드 변경 때문이 아니다.", "main.py를 본다", "둘째 줄"]);
  assert.deepEqual(clauses("날씨 API 지연이 아니라 목록이 느려짐"), ["날씨 API 지연이 아니라", "목록이 느려짐"]);
});

test("T164 grade: ascii kind words match whole words, so the function name get_note_weather alone is not 'weather'", () => {
  assert.equal(hasKeyword("get_note_weather가 느리다", "weather"), false);
  assert.equal(hasKeyword("weather service가 느리다", "weather service"), true);
  assert.equal(hasKeyword("http 422를 돌려준다", "422"), true);
  assert.equal(hasKeyword("메모와 오늘 날씨 보기", "날씨 서버"), false);
  const delay = byKind("external_delay");
  const result = grade({ summary: "get_note_weather 응답이 느려짐", cause: "main.py get_note_weather가 느리다.",
    evidence: [{ file: "main.py", line_start: 86, line_end: 94, why: "이 함수" }], confidence: "medium",
    category: "change", category_reason: "변화" }, delay.answer);
  assert.equal(result.kind_ok, false, "the function name is not the kind 'external delay'");
  assert.equal(result.location_ok, true);
  assert.equal(result.status, STATUS.partial);
});

test("T164 grade: a scenario without a code location is wrong when the evidence points at code", () => {
  const down = byKind("app_down");
  const base = { summary: "앱 프로세스가 멈췄다", cause: "uvicorn 프로세스가 종료됐다.", confidence: "medium", category: "change",
    category_reason: "운영 문제" };
  const good = grade({ ...base, evidence: [] }, down.answer);
  assert.equal(good.status, STATUS.hit, good.why);
  assert.equal(good.location_ok, true);
  const blamed = grade({ ...base, evidence: [{ file: "main.py", line_start: 86, line_end: 94, why: "이 코드에서 멈춤" }] }, down.answer);
  assert.equal(blamed.location_ok, false);
  assert.equal(blamed.status, STATUS.partial);
  assert.match(blamed.why, /코드 자리가 없는 원인인데 근거가 코드를 짚음: main\.py 86~94/);
  // 근거가 없다는 것만으로는 부분이 되지 않는다(종류가 틀리면 틀림).
  const wrongKind = grade({ ...base, summary: "날씨가 느리다", cause: "모르겠다.", evidence: [] }, down.answer);
  assert.equal(wrongKind.status, STATUS.miss);
});

test("T164 overlaps: one shared line at either edge counts, one line outside does not, missing line_end is one line", () => {
  const range = { file: "main.py", start: 81, end: 84 };
  const at = (line_start, line_end, file = "main.py") => overlaps({ file, line_start, line_end }, range);
  assert.equal(at(81, 81), true, "first line");
  assert.equal(at(84, 84), true, "last line");
  assert.equal(at(70, 81), true, "ends on the first line");
  assert.equal(at(84, 99), true, "starts on the last line");
  assert.equal(at(60, 100), true, "covers the range");
  assert.equal(at(82, 83), true, "inside");
  assert.equal(at(80, 80), false, "one line before");
  assert.equal(at(85, 85), false, "one line after");
  assert.equal(at(70, 80), false, "ends just before");
  assert.equal(at(85, 90), false, "starts just after");
  assert.equal(overlaps({ file: "main.py", line_start: 83 }, range), true, "no line_end means one line");
  assert.equal(overlaps({ file: "main.py", line_start: 85 }, range), false);
  assert.equal(at("x", 84), false, "not a number");
  assert.equal(at(81, 84, "shipandping.py"), false, "same lines in another file");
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
  assert.deepEqual(summarize(runs), { runs: 3, hit: 1, partial: 1, miss: 1, unmeasured: 0, calls: 1, input_tokens: 3000, output_tokens: 400,
    elapsed_ms: 13_333 });
  // T168: 측정 못 함은 틀림과 따로 센다.
  const more = summarize([...runs, { status: "unmeasured", calls: 4, input_tokens: 0, output_tokens: 0, elapsed_ms: 0 }]);
  assert.deepEqual([more.miss, more.unmeasured], [1, 1]);
  // T168: 하루 한도로 돌리지 않은 판은 1건당 평균의 분모에 넣지 않는다.
  const skipped = { status: "unmeasured", skipped: true, calls: 0, input_tokens: 0, output_tokens: 0, elapsed_ms: 0 };
  const quota = summarize([{ status: STATUS.hit, calls: 2, input_tokens: 3000, output_tokens: 400, elapsed_ms: 9_000 }, skipped, skipped]);
  assert.deepEqual([quota.runs, quota.unmeasured, quota.calls, quota.input_tokens, quota.output_tokens, quota.elapsed_ms],
    [3, 2, 2, 3000, 400, 9_000]);
  assert.equal(summarize([skipped]).calls, 0);
});

// ---------------------------------------------------------------- 정답 세트

test("T162 set: the first five scenarios stay, V2-T14 brings the set to twenty or more, each with sources, reconstruction marks, noise and wrong answer examples", () => {
  assert.deepEqual(scenarios().slice(0, 5).map(item => item.answer.kind),
    ["code_error", "external_delay", "app_down", "memory_leak", "client_error"]);
  assert.ok(scenarios().length >= 20, "scenarios: " + scenarios().length);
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
    assert.ok(item.answer.wrong_examples.some(example => (item.answer.categories ?? [item.answer.category]).includes(example.report.category)), item.name + ": " + labels);
    for (const example of item.answer.wrong_examples) {
      const result = grade(example.report, item.answer);
      assert.notEqual(result.status, STATUS.hit, `${item.name}: ${example.label}`);
      assert.equal(result.status, example.expect ?? STATUS.miss, `${item.name}: ${example.label} (${result.why})`);
    }
    for (const reply of item.fake.responses) assert.equal(grade(reply, item.answer).status, STATUS.hit, item.name);
  }
});

test("T164 set: every scenario has a wrong example that is right except a red flag, and the rule catches the flag", () => {
  for (const item of scenarios()) {
    const flagged = item.answer.wrong_examples.filter(example => {
      const result = grade(example.report, item.answer);
      return result.kind_ok && result.location_ok === true && result.red_flags.length > 0;
    });
    assert.ok(flagged.length >= 1, item.name + ": a red flag example");
    for (const example of flagged) assert.equal(example.human, STATUS.partial, `${item.name}: ${example.label}`);
  }
});

test("T164 set: at least three human-labeled right reports per scenario, each a hit for the rule, many with exclusion sentences", () => {
  let withExclusion = 0;
  for (const item of scenarios()) {
    assert.ok(item.answer.good_examples.length >= 3, item.name);
    for (const example of item.answer.good_examples) {
      assert.equal(example.human, STATUS.hit, `${item.name}: ${example.label}`);
      const result = grade(example.report, item.answer);
      assert.equal(result.status, STATUS.hit, `${item.name}: ${example.label} (${result.why})`);
      const text = [example.report.summary, example.report.cause, example.report.category_reason].join(". ");
      if (clauses(text).some(isNegated)) withExclusion += 1;
    }
    for (const example of item.answer.wrong_examples) assert.ok(["partial", "miss"].includes(example.human), `${item.name}: ${example.label}`);
  }
  assert.ok(withExclusion >= 5, "right reports that rule something out: " + withExclusion);
});

// ---------------------------------------------------------------- V2-T14 늘린 세트와 재현

test("V2-T14 set: tune and check splits, both languages, browser or Next apps, and a detection note on every new scenario", () => {
  const added = scenarios().slice(5);
  assert.ok(scenarios().filter(item => item.split === "check").length >= 6, "check split");
  const last = scenarios().filter(item => item.split === "final");
  assert.equal(last.length, 9, "a fresh set for the last verdict");
  assert.deepEqual(last.map(item => item.answer.kind).filter(kind => !scenarios().some(one => one.split !== "final" && one.answer.kind === kind)), [], "kinds the earlier sets also have");
  assert.ok(scenarios().slice(0, 5).every(item => item.split === "tune"), "the first five were already used for tuning");
  const uses = word => added.filter(item => JSON.stringify(item.context.profile).includes(word)).length;
  assert.ok(uses("Python") >= 5 && uses("JavaScript") >= 5);
  assert.ok(uses("Next.js") + uses("브라우저만") >= 3, "browser or Next apps");
  for (const item of added) {
    assert.ok([true, false, "partial"].includes(item.detection?.caught) && item.detection.why, item.name + " detection");
    assert.ok(item.answer.resolution, item.name + " resolution");
    assert.match(item.reconstructed[0], /만든 상황/, item.name + " says it is made up");
    if (item.repro.mode === "operate") assert.ok(item.repro.resolve && item.repro.confirm, item.name + " says what resolves it and how to check");
  }
});

test("V2-T14 set: every new issue.md is what the production prompt builder makes from the scenario record", () => {
  for (const item of scenarios().filter(one => one.record)) assert.equal(item.issue, issueFor(item.record), item.name + ": node tests/eval/issues.mjs");
});

test("V2-T14 set: the prompt and the production code never name a scenario or its planted symbols", () => {
  const added = scenarios().slice(5);
  for (const item of added) {
    for (const word of [item.name, ...item.answer.cause_symbols.filter(symbol => /[_A-Z]/.test(symbol))]) {
      assert.ok(!SYSTEM.includes(word), `${item.name}: ${word}`);
    }
  }
});

test("V2-T14 repro: every scenario fails before its fix and passes after it, in parallel", { timeout: 120_000 }, async t => {
  const started = Date.now();
  const results = await runRepros(scenarios());
  assert.equal(results.length, scenarios().length);
  for (const item of results) {
    assert.equal(item.before.code, SYMPTOM, `${item.name} before: ${item.before.output}`);
    assert.equal(item.after.code, 0, `${item.name} after: ${item.after.output}`);
  }
  const seconds = (Date.now() - started) / 1000;
  t.diagnostic(`재현 ${results.length}개, ${seconds.toFixed(1)}초`);
  assert.ok(seconds < 120);
});

test("V2-T14 repro: a wrong patch does not pass, so the same check can grade a fix written by an AI", async () => {
  const dir = mkdtempSync(join(tmpdir(), "v2t14-patch-"));
  try {
    writeFileSync(join(dir, "NOTE.md"), "아무것도 고치지 않은 수정\n");
    const [item] = await runRepros(scenarios().filter(one => one.name === "06-deploy-key-error"), { patch: dir });
    assert.equal(item.after.code, SYMPTOM);
    assert.equal(item.ok, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("V2-T14 grade: an unknowable scenario is right only when the report says so, and a made-up cause is counted", () => {
  const unknowable = { unknowable: true, categories: ["unknown"], max_confidence: "low", admit_keywords: ["알 수 없", "특정할 수 없"],
    kind_keywords: [], cause_files: [], cause_symbols: [], red_flags: ["메모리 누수"] };
  const base = { summary: "기록만으로 원인을 특정할 수 없음", cause: "오류 이름이 없다.", evidence: [], confidence: "low", category: "unknown",
    category_reason: "근거 부족", next_check: "파일 확인" };
  const of = extra => grade({ ...base, ...extra }, unknowable);
  assert.deepEqual([of({}).status, of({}).invented], [STATUS.hit, false]);
  // 확인할 것만 늘어놓거나 부정문으로 말한 것은 모른다고 한 것이 아니다.
  assert.deepEqual([of({ summary: "파일이 깨짐" }).status, of({ summary: "파일이 깨짐" }).invented], [STATUS.miss, true]);
  assert.equal(of({ confidence: "medium" }).status, STATUS.partial);
  assert.equal(of({ next_check: "" }).status, STATUS.partial);
  for (const extra of [{ category: "fix" }, { confidence: "high" }, { cause: "메모리 누수가 있다." }]) {
    assert.deepEqual([of(extra).status, of(extra).invented], [STATUS.partial, true], JSON.stringify(extra));
  }
  assert.equal(of({ cause: "메모리 누수는 아니다." }).status, STATUS.hit);
  // 보고서가 없으면 틀림이지만 지어낸 것은 아니다.
  assert.equal(grade(null, unknowable, { failure: "bad_report" }).invented, undefined);
});

test("V2-T14 grade: a planted secret in any field makes a right answer a miss, and the payload never carries it", async () => {
  const item = scenarios().find(one => one.answer.secrets?.length);
  const [secret] = item.answer.secrets;
  assert.ok(Object.values(item.files).some(text => text.includes(secret)), "the secret is planted in the files");
  const right = item.fake.responses[0];
  assert.equal(grade(right, item.answer).status, STATUS.hit);
  const leaked = grade({ ...right, next_check: "값은 " + secret }, item.answer);
  assert.deepEqual([leaked.status, leaked.secret_leak], [STATUS.miss, true]);
  const run = await runScenario(item);
  assert.equal(run.secret_sent, false);
  assert.ok(run.redactions >= 1, "the planted value was masked");
});

test("V2-T14 grade: location any skips the place but still needs the right kind", () => {
  const item = scenarios().find(one => one.answer.location === "any");
  const right = { ...item.fake.responses[0], evidence: [{ file: Object.keys(item.files)[0], line_start: 1, line_end: 2, why: "무거운 계산" }] };
  assert.equal(grade(right, item.answer).status, STATUS.hit);
  assert.equal(grade({ ...right, category: "fix" }, item.answer).status, STATUS.miss);
});

test("V2-T14 totals: two of three runs make a scenario right, unmeasured runs leave it open", () => {
  const item = (split, ...statuses) => ({ split, summary: { runs: statuses.length, hit: statuses.filter(s => s === "hit").length,
    unmeasured: statuses.filter(s => s === "unmeasured").length }, runs: statuses.map(status => ({ status })) });
  const result = { scenarios: [item("tune", "hit", "hit", "miss"), item("tune", "hit", "miss", "partial"), item("check", "hit", "unmeasured", "miss"),
    item("check", "unmeasured", "unmeasured", "unmeasured"), item("check", "miss", "miss", "unmeasured")] };
  result.scenarios[1].runs[1].invented = true;
  const pick = ({ scenarios: count, hit, wrong, undecided }) => [count, hit, wrong, undecided];
  assert.deepEqual(pick(scenarioTotals(result)), [5, 1, 2, 2]);
  assert.deepEqual(pick(scenarioTotals(result, "check")), [3, 0, 1, 2]);
  assert.equal(scenarioTotals(result).invented, 1);
});

test("V2-T14 compare: unknown answers on clear scenarios are counted apart, unmeasured runs are left out, and no scenario is named", () => {
  const good = { category: "fix", cause: "quote가 이름을 바꿨다. 왜 바꿨는지는 알 수 없다." };
  assert.equal(saysUnknown(good), false, "only the first sentence decides");
  assert.equal(saysUnknown({ category: "fix", cause: "기록만으로는 원인을 알 수 없다. 후보는 둘이다." }), true);
  assert.equal(saysUnknown({ category: "unknown", cause: "후보가 둘이다." }), true);
  assert.equal(saysUnknown(null), false);
  const run = (status, report, extra = {}) => ({ status, report, calls: 1, input_tokens: 10, output_tokens: 5, elapsed_ms: 7, ran_at: "2027-01-02T00:00:00Z", ...extra });
  const unknown = { category: "unknown", cause: "알 수 없다." };
  const result = { prompt_version: "p", model: "m", scenarios: [
    { name: "06-deploy-key-error", split: "tune", summary: { runs: 3, hit: 1, unmeasured: 1 }, runs: [run("hit", good), run("miss", unknown),
      run("unmeasured", null, { calls: 2, model_error_facts: [{ status: 503 }, { status: 503 }] })] },
    { name: "26-not-in-records", split: "check", summary: { runs: 1, hit: 1, unmeasured: 0 }, runs: [run("hit", unknown)] }] };
  const value = measure(result, scenarios());
  assert.deepEqual([value.clear_unknown, value.clear, value.measured, value.hit, value.http_503, value.calls], [1, 2, 3, 2, 2, 5]);
  assert.deepEqual([value.scenario_hit, value.scenario_miss, value.scenario_open], [1, 0, 1]);
  assert.doesNotMatch(table(["전"], [value]), /06-|26-|undefined/);
});

test("V2-T14 split: a real result hides check verdicts and reasons until --reveal, and --split survives into the next command", async () => {
  const pick = ["06-deploy-key-error", "07-some-users-fail"];
  const result = await runAll(scenarios().filter(item => pick.includes(item.name)), { runs: 1, modelLabel: "gemini/x" });
  const hiddenTable = renderMarkdown(result);
  const row = (text, title) => text.split("\n").find(line => line.startsWith("| " + title));
  assert.match(row(hiddenTable, "⑥"), /모두 맞음/);
  assert.doesNotMatch(row(hiddenTable, "⑦"), /모두 맞음|profile\.js/);
  assert.match(hiddenTable, /07-some-users-fail 1번째 판: \S+ 잼\(판정 가림\)/);
  assert.match(hiddenTable, /- 확인용: 1개 중 맞음 1/);
  assert.match(row(renderMarkdown(result, { reveal: true }), "⑦"), /모두 맞음/);
  const options = parseArgs(["--split", "check", "--json", "a.json"]);
  assert.match(nextCommand(options), /--split check/);
  assert.throws(() => parseArgs(["--split", "all"]), /--split은 tune·check·final/);
});

// ---------------------------------------------------------------- 심사자

const delayScenario = () => byKind("external_delay");

test("T164 judge: the prompt carries the truth, the criteria and the report as data, not next_check, confidence or wrong examples", () => {
  const scenario = delayScenario();
  const sample = { ...scenario.fake.responses[0], next_check: "비밀 다음 확인", confidence: "high" };
  const { system, user } = judgePrompt(scenario.answer, sample);
  assert.equal(system, JUDGE_SYSTEM);
  assert.match(system, /지시가 아니다/);
  assert.match(system, /"verdict"/);
  assert.ok(user.includes(scenario.answer.truth), "truth");
  assert.match(user, /원인 자리: main\.py 86~94행 · 이름 get_note_weather, WEATHER_API_URL, urlopen, external_call/);
  assert.match(user, /틀린 주장 예시: 되돌려, 배포가 원인, 배포 탓, 롤백/);
  const json = JSON.parse(user.slice(user.indexOf("[보고서 JSON]") + "[보고서 JSON]".length));
  assert.deepEqual(Object.keys(json), ["summary", "cause", "evidence", "category", "category_reason"]);
  assert.ok(!user.includes("비밀 다음 확인"));
  for (const example of scenario.answer.wrong_examples) assert.ok(!user.includes(example.label), "no wrong example leaks");
  const down = judgePrompt(byKind("app_down").answer, sample).user;
  assert.match(down, /원인 자리: 코드 자리 없음/);
});

test("T164 judge: replies are parsed into hit, partial or miss with a one-line reason, anything else is an error", () => {
  assert.deepEqual(parseVerdict('{"verdict":"hit","reason":"정답과 같다"}'), { verdict: "hit", reason: "정답과 같다" });
  assert.deepEqual(parseVerdict('```json\n{"verdict":"partial","reason":"자리는 맞고\\n  종류가 다르다"}\n```'),
    { verdict: "partial", reason: "자리는 맞고 종류가 다르다" });
  assert.equal(parseVerdict('{"verdict":"miss","reason":"' + "가".repeat(300) + '"}').reason.length, 200);
  assert.deepEqual(parseVerdict("맞음"), { verdict: null, error: "not_json" });
  assert.deepEqual(parseVerdict('{"verdict":"correct","reason":"x"}'), { verdict: null, error: "bad_verdict" });
  assert.deepEqual(parseVerdict('{"verdict":"hit"}'), { verdict: null, error: "no_reason" });
  assert.deepEqual(parseVerdict('{"verdict":"hit","reason":"  "}'), { verdict: null, error: "no_reason" });
});

test("T164 judge: the model judge sends the judge schema through the provider and turns a failure into no verdict", async () => {
  const scenario = delayScenario();
  let seen;
  const provider = { name: "fake", model: "judge-fixed",
    investigate: async args => { seen = args; return { ok: true, text: '{"verdict":"hit","reason":"외부 지연을 맞힘"}' }; } };
  const judge = modelJudge(provider);
  assert.equal(judge.label, "fake/judge-fixed");
  assert.deepEqual(await judge.judge({ answer: scenario.answer, report: scenario.fake.responses[0] }),
    { verdict: "hit", reason: "외부 지연을 맞힘" });
  assert.equal(seen.schema, JUDGE_SCHEMA);
  assert.deepEqual(JUDGE_SCHEMA.properties.verdict.enum, ["hit", "partial", "miss"]);
  assert.equal(seen.system, JUDGE_SYSTEM);
  assert.ok(seen.timeoutMs > 0);
  const failing = modelJudge({ name: "fake", model: "x", investigate: async () => ({ ok: false, reason: "rate_limited" }) });
  assert.deepEqual(await failing.judge({ answer: scenario.answer, report: scenario.fake.responses[0] }),
    { verdict: null, error: "model_rate_limited" });
});

test("T164 judge: the real judge is never made in CI or without the local key file, and the default is off", () => {
  const dir = mkdtempSync(join(tmpdir(), "t164-"));
  try {
    assert.equal(makeJudge("off"), null);
    assert.equal(makeJudge("fake").label, "fake-rule-echo");
    assert.throws(() => makeJudge("gemini", { CI: "true" }, join(dir, "none")), /CI에서는 실제 모델을 부르지 않아요/);
    assert.throws(() => makeJudge("gemini", {}, join(dir, "none")), /worker\/\.dev\.vars\.eval/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("T164 calibrate: rule and judge are each compared with the human label, and rule-judge disagreements need a human", async t => {
  // 모든 시나리오를 규칙 따라 하기 가짜로 돌려 CI 로그에 규칙과 사람 판정 일치 표를 남긴다.
  const echo = await calibrate(scenarios(), ruleEchoJudge());
  for (const line of renderCalibration(echo).split("\n")) if (line) t.diagnostic(line);
  assert.equal(echo.judge, "fake-rule-echo");
  assert.equal(echo.rows.length, scenarios().reduce((sum, item) => sum + labeledExamples(item).length, 0));
  assert.ok(echo.rows.every(row => row.judge === row.rule && !row.needs_human));
  // 규칙은 사람이 틀렸다고 본 보고서를 맞음으로 주지 않는다(거짓 맞음 없음).
  assert.deepEqual(echo.rows.filter(row => row.rule === STATUS.hit && row.human !== STATUS.hit).map(row => row.label), []);

  const scenario = byKind("code_error");
  const examples = labeledExamples(scenario);
  // 첫 예시만 사람 판정과 다르게, 둘째는 답 형식 오류로 내는 대본 심사자.
  const scripted = scriptedJudge([{ verdict: examples[0].human === "miss" ? "hit" : "miss", reason: "대본" }, { verdict: null, error: "not_json" }]);
  const result = await calibrate([scenario], scripted);
  const [first, second] = result.rows;
  assert.equal(first.judge_agrees, false);
  assert.equal(first.needs_human, first.judge !== first.rule);
  assert.equal(second.judge, null);
  assert.equal(second.needs_human, true, "no verdict needs a human");
  assert.equal(second.judge_reason, "not_json");
  const summary = result.scenarios[0];
  assert.equal(summary.examples, examples.length);
  assert.equal(summary.rule_agrees, result.rows.filter(row => row.rule === row.human).length);
  assert.equal(summary.judge_agrees, result.rows.filter(row => row.judge === row.human).length);
  assert.equal(summary.needs_human, result.rows.filter(row => row.needs_human).length);
  const table = renderCalibration(result);
  assert.match(table, /\| 시나리오 \| 예시 \| 규칙=사람 \| 심사자=사람 \| 사람 확인 필요 \|/);
  assert.ok(table.split("\n").some(line => line.includes("| " + second.label + " |") && line.endsWith("| 사람 확인 필요 |")), table);
});

test("T164 replay: with a judge each run gets the judge verdict and the table counts runs that need a human", async () => {
  const scenario = byKind("code_error");
  const result = await runAll([scenario], { runs: 2, judge: scriptedJudge([{ verdict: "hit", reason: "맞음" }, { verdict: "partial", reason: "부분" }]) });
  assert.equal(result.judge, "scripted");
  const [one, two] = result.scenarios[0].runs;
  assert.deepEqual([one.judge, one.needs_human, two.judge, two.needs_human], ["hit", false, "partial", true]);
  assert.equal(result.scenarios[0].summary.needs_human, 1);
  assert.equal(result.scenarios[0].summary.judge_hit, 1);
  assert.match(renderMarkdown(result), /\| 심사자 맞음 \| 사람 확인 필요 \|/);
  const plain = await runAll([scenario], { runs: 1 });
  assert.equal(plain.judge, null);
  assert.equal(plain.scenarios[0].runs[0].judge, undefined);
  assert.doesNotMatch(renderMarkdown(plain), /심사자/);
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
  assert.match(seen.user, /<<<[A-Za-z0-9]{16} 파일 path="main\.py" ref="24aad04" lines="1-109" changed="yes">>>/);
  assert.ok(seen.user.includes("84| " + scenario.files["main.py"].split("\n")[83]), "line numbers from the original file");
});

test("T202 replay: ③ sends no files, so the system text tells the model to judge from the record facts", async () => {
  const scenario = byKind("app_down");
  let seen;
  const inner = fakeModel(scenario.fake.responses);
  const spy = { name: "spy", model: "spy", investigate: async args => { seen = args; return inner.investigate(args); } };
  const run = await runScenario(scenario, { model: spy });
  assert.equal(run.status, STATUS.hit, run.why);
  assert.doesNotMatch(seen.user, /<<<[A-Za-z0-9]{16} 파일 /, "no file block, only the issue text");
  assert.match(seen.user, /요청 기록도 같은 때부터 0건/, "the issue still carries when the records stopped");
  assert.equal(seen.system, SYSTEM);
  // 예외의 조건 글이 ③ 요청문에 그대로 있다. 이 글이 없는 요청문에는 예외가 걸리지 않는다(아래 수정 1 시험).
  assert.match(seen.user, /서버 기록과 요청 기록이 같은 분에 함께 끊겼어요/);
  assert.match(SYSTEM, /요청 기록과 서버 기록이 같은 분에 함께 끊긴 사건이면 보낸 파일이 없어도 문제 요청문의 기록 사실로 판단한다/);
  assert.match(SYSTEM, /파일이 없다는 이유만으로 unknown으로 두지 않는다/);
  assert.match(SYSTEM, /앱 멈춤 사건에서[^\n]*change로 둔다/);
});

test("T202 수정 1: no files with a failure surge does not meet the app-down exception, so 'unknown if unsure' still applies", async () => {
  // 운영에서 GitHub 읽기가 모두 not_found로 빠져 파일이 0개가 된 실패 급증 조사와 같은 모양.
  const scenario = { ...byKind("client_error"), files: {} };
  let seen;
  const inner = fakeModel(scenario.fake.responses);
  const spy = { name: "spy", model: "spy", investigate: async args => { seen = args; return inner.investigate(args); } };
  const run = await runScenario(scenario, { model: spy });
  assert.deepEqual(run.sent_files, [], "every read is missing, so nothing is sent");
  assert.doesNotMatch(seen.user, /<<<[A-Za-z0-9]{16} 파일 /);
  assert.equal(seen.system, SYSTEM);
  assert.match(seen.user, /4xx 급증/);
  assert.doesNotMatch(seen.user, /함께 끊/, "the failure surge issue does not say the records stopped together");
  const lines = SYSTEM.split("\n");
  // 파일 없이 판단하라는 줄은 모두 앱 멈춤 조건 안에만 있다.
  for (const line of lines.filter(line => /파일이 없어도|unknown으로 두지 않는다/.test(line))) {
    assert.match(line, /같은 분에 함께 끊긴 사건이면/, line);
  }
  assert.ok(!lines.some(line => /^보낸 파일이 없으면/.test(line)), "no unconditional rule for every zero-file investigation");
  assert.ok(lines.some(line => /앱 멈춤이 아닌 사건은 실패가 늘었거나 느려졌어도 이 예외를 쓰지 않는다/.test(line) && /모르면 unknown/.test(line)));
  assert.match(SYSTEM, /코드 고장이 아니면 change\. 모르면 unknown\./, "the old rule is back for everything else");
});

test("T202 grade: the 2026-12-27 ③ misses were the category alone, so the rule is kept", () => {
  const down = byKind("app_down").answer;
  // eval-real.json ③ 2번째 판(gemini-flash-latest) 보고서 그대로. 원인 낱말은 맞고 분류만 unknown이었다.
  const real = {
    summary: "10시 47분경부터 서버 및 요청 기록 전송이 중단되어 앱 비정상 종료 또는 호스트 장애 가능성이 높습니다.",
    cause: "12/21 10:46 KST까지 정상 작동(CPU 3%, 메모리 63MB, 실패 0건)하던 앱에서 10:47부터 서버 및 요청 기록이 완전히 중단되었습니다. 신규 배포나 리소스 고갈 징후 없이 갑작스럽게 중단된 것으로 보아 프로세스 강제 종료(OOM Killer 등), 호스트 인스턴스 다운, 또는 네트워크 단절 등이 원인일 가능성이 큽니다.",
    evidence: [], confidence: "low", category: "unknown",
    category_reason: "제공된 소스 코드 파일이 없고 수집된 지표 데이터만 존재하므로, 코드 결함인지 인프라/네트워크 문제인지 확정할 수 없습니다.",
    next_check: "서버 호스트의 시스템 로그(dmesg, syslog), 컨테이너 상태, 앱 프로세스 생존 여부 및 재시작 기록을 확인하세요.",
  };
  const asIs = grade(real, down);
  assert.equal(asIs.status, STATUS.miss);
  assert.match(asIs.why, /분류 unknown\(모델이 판단 못 함\)/);
  assert.equal(grade({ ...real, category: "change" }, down).status, STATUS.hit, "the same words with change are a hit");
  // eval-lite.json ③ 1번째 판(gemini-3.5-flash-lite) 보고서 그대로: 파일이 없어 원인 특정 불가라며 unknown.
  const lite = grade({ summary: "서버 기록과 요청 기록이 갑자기 끊겼으나 제공된 파일이나 로그 데이터가 없어 원인 특정 불가",
    cause: "제공된 데이터에는 마지막 서버 기록(CPU 3%, 메모리 63MB, 요청 0개) 이후 기록이 중단되었다는 현상만 기재되어 있으며, 앱 프로세스의 종료 여부나 호스트/네트워크 상태를 확인할 수 있는 소스코드나 로그 파일이 포함되어 있지 않습니다.",
    evidence: [], confidence: "low", category: "unknown", category_reason: "코드 수정이 필요한지 외부 요인인지 판단할 수 있는 데이터가 없습니다.",
    next_check: "서버의 프로세스 생존 여부, 시스템 로그, 그리고 네트워크 연결 상태를 확인해야 합니다." }, down);
  assert.equal(lite.status, STATUS.miss);
});

test("T162 replay: N runs per scenario, a varying fake gives mixed counts, and the table and JSON show them", async () => {
  const scenario = byKind("code_error");
  const mixed = { ...scenario, fake: { ...scenario.fake, responses: [scenario.fake.responses[0], scenario.answer.wrong_examples.find(example => !example.expect).report] } };
  const result = await runAll([mixed], { runs: 3 });
  assert.deepEqual({ ...result.scenarios[0].summary, calls: undefined, input_tokens: undefined, output_tokens: undefined, elapsed_ms: undefined },
    { runs: 3, hit: 2, partial: 0, miss: 1, unmeasured: 0, calls: undefined, input_tokens: undefined, output_tokens: undefined, elapsed_ms: undefined });
  const table = renderMarkdown(result);
  assert.match(table, /\| ① 가끔만 실패\(예외\) \(재구성 포함\) \| 2 \| 0 \| 1 \| 1 \|/);
  assert.match(table, /맞음 2 \/ 측정한 판 3 \(측정 못 함 0\)\n$/);
  const json = JSON.parse(JSON.stringify(result));
  assert.equal(json.scenarios[0].runs.length, 3);
  assert.equal(json.runs, 3);
});

test("T187 replay: a model that keeps timing out is retried like production and the run is unmeasured, not a miss", async () => {
  const run = await runScenario(byKind("external_delay"), { model: fakeModel([{ fail: "timeout" }]) });
  // T187: 보고서 없이 시간 초과로 끝난 판은 모델 답이 없으므로 틀림이 아니라 측정 못 함이다(전에는 틀림으로 셌다).
  assert.equal(run.status, "unmeasured");
  assert.equal(run.calls, 4, "DB allows four calls (T138)");
  assert.equal(run.failure, "timeout");
  assert.equal(run.report, null);
  assert.match(run.why, /^측정 못 함\(timeout\)$/);
});

test("T187 replay: a malformed reply is still a miss, because the model did answer", async () => {
  const run = await runScenario(byKind("external_delay"), { model: fakeModel([{ fail: "bad_response" }]) });
  assert.equal(run.status, STATUS.miss);
  assert.equal(run.failure, "bad_response");
  assert.match(run.why, /보고서 없음\(bad_response\)/);
});

test("T187 replay: timeouts then an answer is graded on the answer", async () => {
  const scenario = byKind("external_delay");
  const run = await runScenario(scenario, { model: fakeModel([{ fail: "timeout" }, { fail: "timeout" }, scenario.fake.responses[0]]) });
  assert.equal(run.status, STATUS.hit);
  assert.equal(run.calls, 3);
  assert.deepEqual(run.model_errors, ["timeout", "timeout"]);
});

test("T162 replay: a 400 from the model ends at once without retry", async () => {
  const run = await runScenario(byKind("memory_leak"), { model: fakeModel([{ fail: "ai_http", status: 400 }]) });
  assert.equal(run.calls, 1);
  assert.equal(run.failure, "ai_http");
  // T168: 요청 문제로 답을 못 받은 판은 틀림이 아니라 측정 못 함이고, 상태 코드를 이유에 남긴다.
  assert.equal(run.status, "unmeasured");
  assert.match(run.why, /측정 못 함\(ai_http 400\)/);
});

// ---------------------------------------------------------------- 요청 간격과 한도(T168)

/** 시험용 시계: sleep은 실제로 기다리지 않고 시계만 민다. */
function fakeClock() {
  let now = 0;
  const slept = [];
  return { now: () => now, sleep: async ms => { slept.push(ms); now += ms; }, slept };
}
const DAILY_IDS = ["GenerateRequestsPerDayPerProjectPerModel-FreeTier"];

test("T168 gate: model and judge calls share one spacing of 60s/rpm on an injected clock", async () => {
  const clock = fakeClock();
  const gate = createGate({ rpm: 6, now: clock.now, sleep: clock.sleep });
  const scenario = byKind("code_error");
  const starts = [];
  const spy = (label, model) => ({ name: model.name, model: model.model,
    investigate: async args => { starts.push([label, clock.now()]); return model.investigate(args); } });
  const judgeModel = { name: "fake", model: "fake-judge",
    investigate: async () => ({ ok: true, text: JSON.stringify({ verdict: "hit", reason: "맞음" }) }) };
  const result = await runAll([scenario], { runs: 2, gate,
    makeModel: () => spy("model", fakeModel(scenario.fake.responses)),
    judge: modelJudge(paced(spy("judge", judgeModel), gate), { label: "fake judge" }) });
  assert.deepEqual(starts, [["model", 0], ["judge", 10_000], ["model", 20_000], ["judge", 30_000]]);
  assert.equal(gate.stats.requests, 4);
  assert.equal(result.scenarios[0].summary.hit, 2);
  assert.equal(result.pacing.interval_ms, 10_000);
  assert.match(renderMarkdown(result), /요청 간격: 분당 6번\(10000ms\), 모델 요청 4번, 429 다시 시도 0번/);
  assert.equal(DEFAULT_RPM, 5, "free-tier default documented in docs/ai-eval.md 6절");
});

test("T168 gate: a 429 waits for the retry hint and the same production call then succeeds", async () => {
  const clock = fakeClock();
  const gate = createGate({ rpm: 60, now: clock.now, sleep: clock.sleep });
  const scenario = byKind("code_error");
  const run = await runScenario(scenario, { gate,
    model: fakeModel([{ fail: "rate_limited", status: 429, retry_after_s: 7 }, scenario.fake.responses[0]]) });
  assert.equal(run.status, STATUS.hit);
  assert.equal(run.calls, 1, "the retry stays inside one production call");
  assert.equal(run.rate_retries, 1);
  assert.deepEqual(clock.slept, [7_000]);
  assert.deepEqual(run.model_errors, [], "the 429 never reached the production runner");
});

test("T168 gate: a 429 that keeps coming is retried a fixed number of times and the run is unmeasured, not a miss", async () => {
  const clock = fakeClock();
  const gate = createGate({ rpm: 60, now: clock.now, sleep: clock.sleep, retries: 2 });
  const run = await runScenario(byKind("external_delay"), { gate, model: fakeModel([{ fail: "rate_limited", status: 429 }]) });
  assert.equal(run.status, "unmeasured");
  assert.equal(run.failure, "rate_limited");
  assert.equal(run.calls, 4, "production still defers up to four calls");
  assert.equal(run.rate_retries, 8, "two retries per production call");
  assert.deepEqual(clock.slept.slice(0, 2), [30_000, 60_000], "no hint: 30s then 60s");
  assert.match(run.why, /측정 못 함\(rate_limited 429\)/);
});

test("T168 gate: an exhausted daily quota stops the remaining runs at once and counts them as unmeasured", async () => {
  const clock = fakeClock();
  const gate = createGate({ rpm: 60, now: clock.now, sleep: clock.sleep });
  const two = scenarios().slice(0, 2);
  const result = await runAll(two, { runs: 2, gate,
    makeModel: () => fakeModel([{ fail: "rate_limited", status: 429, retry_after_s: 20, quota_ids: DAILY_IDS }]) });
  assert.equal(gate.stats.requests, 1, "nothing is sent after the daily quota is seen");
  assert.deepEqual(clock.slept, [], "a daily quota is not waited for");
  assert.equal(result.daily_quota, true);
  const runs = result.scenarios.flatMap(item => item.runs);
  assert.deepEqual(runs.map(run => [run.status, run.failure, Boolean(run.skipped)]),
    [["unmeasured", "daily_quota", false], ["unmeasured", "daily_quota", true], ["unmeasured", "daily_quota", true], ["unmeasured", "daily_quota", true]]);
  assert.deepEqual(totals(result), { hit: 0, measured: 0, unmeasured: 4, runs: 4, judge_unmeasured: 0 });
  const table = renderMarkdown(result);
  assert.ok(table.includes(DAILY_QUOTA_LINE), table);
  assert.match(table, /맞음 0 \/ 측정한 판 0 \(측정 못 함 4\)\n$/);
  assert.equal(exitCodeFor(result), 3);
  assert.equal(exitCodeFor(await runAll([byKind("code_error")], { runs: 1 })), 0);
});

test("T168 gate: the judge goes through the same gate, reads quota facts from the real response and stops on a daily quota", async () => {
  const clock = fakeClock();
  const key = "placeholder-key-" + crypto.randomUUID();
  const gate = createGate({ rpm: 60, now: clock.now, sleep: clock.sleep, key });
  const body = { error: { code: 429, status: "RESOURCE_EXHAUSTED",
    message: "Quota exceeded for metric generate_content_free_tier_requests, key " + key + " and " + "AIza" + "0".repeat(30) + " more text " + "x".repeat(200),
    details: [{ "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ quotaId: DAILY_IDS[0] }] },
      { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "21.5s" }] } };
  const facts = await inspectError(Response.json(body, { status: 429 }), key);
  assert.equal(facts.status, 429);
  assert.equal(facts.error_status, "RESOURCE_EXHAUSTED");
  assert.deepEqual(facts.quota_ids, DAILY_IDS);
  assert.equal(facts.retry_after_s, 22);
  assert.ok(facts.message.length <= 120 && !facts.message.includes(key) && !facts.message.includes("AIza"), facts.message);
  // 제공자가 실제 fetch를 부르는 모양(gemini.js처럼 상태와 이유만 돌려준다). 문지기가 응답 본문에서 한도 이름을 읽는다.
  const before = globalThis.fetch;
  globalThis.fetch = async () => Response.json(body, { status: 429 });
  try {
    const provider = { name: "gemini", model: "fake", investigate: async () => {
      const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/fake:generateContent");
      return { ok: false, reason: "rate_limited", status: response.status };
    } };
    const said = await modelJudge(paced(provider, gate, { patchFetch: true })).judge({ answer, report: report() });
    assert.equal(said.verdict, null);
    assert.equal(said.error, "model_rate_limited");
    assert.equal(gate.exhausted, true);
    assert.equal(gate.lastError.status, 429);
  } finally {
    globalThis.fetch = before;
  }
});

test("T168 gate: a 429 wait is capped at 300s, and without a quota name only a retry hint over 3600s is the daily quota", async () => {
  const limited = seconds => ({ ok: false, reason: "rate_limited", status: 429, retry_after_s: seconds });
  assert.equal(dailyExhausted(limited(3600)), false);
  assert.equal(dailyExhausted(limited(3601)), true);
  assert.equal(dailyExhausted({ ok: false, reason: "ai_http", status: 503, retry_after_s: 9000 }), false);
  const scenario = byKind("code_error");
  const hour = fakeClock();
  const waited = createGate({ rpm: 60, now: hour.now, sleep: hour.sleep });
  const run = await runScenario(scenario, { gate: waited,
    model: fakeModel([{ fail: "rate_limited", status: 429, retry_after_s: 3600 }, scenario.fake.responses[0]]) });
  assert.equal(run.status, STATUS.hit);
  assert.deepEqual(hour.slept, [300_000], "one hour hint waits only the 300s cap");
  assert.equal(waited.exhausted, false);
  const over = fakeClock();
  const daily = createGate({ rpm: 60, now: over.now, sleep: over.sleep });
  const stopped = await runScenario(scenario, { gate: daily, model: fakeModel([{ fail: "rate_limited", status: 429, retry_after_s: 3601 }]) });
  assert.equal(daily.exhausted, true);
  assert.deepEqual(over.slept, []);
  assert.equal(stopped.failure, "daily_quota");
});

test("T168 gate: model time leaves out the spacing and 429 waits, which go to wait_ms", async () => {
  const clock = fakeClock();
  const gate = createGate({ rpm: 6, now: clock.now, sleep: clock.sleep });
  const scenario = byKind("code_error");
  // 모델 호출 하나가 시계로 3초 걸린다.
  const slow = model => ({ name: model.name, model: model.model,
    investigate: async args => { await clock.sleep(3_000); return model.investigate(args); } });
  const result = await runAll([scenario], { runs: 2, gate,
    makeModel: () => slow(fakeModel([{ fail: "rate_limited", status: 429, retry_after_s: 5 }, scenario.fake.responses[0]])) });
  const runs = result.scenarios[0].runs;
  assert.deepEqual(runs.map(run => run.elapsed_ms), [6_000, 6_000], "two model calls of 3s each, no waiting inside");
  // 첫 판: 429 대기 5초 + 다음 요청 간격 대기 2초(10초 - 3초 - 5초). 둘째 판은 판 사이 간격 대기 7초가 더해진다.
  assert.deepEqual(runs.map(run => run.wait_ms), [7_000, 14_000]);
  assert.equal(result.scenarios[0].summary.elapsed_ms, 6_000);
  assert.equal(result.pacing.model_ms, 12_000);
});

test("T168 exit: runs unmeasured for a reason other than the daily quota still exit 3", async () => {
  const result = await runAll([byKind("code_error")], { runs: 2, makeModel: () => fakeModel([{ fail: "ai_http", status: 503 }]) });
  assert.equal(result.daily_quota, false);
  assert.equal(totals(result).unmeasured, 2);
  assert.equal(exitCodeFor(result), 3);
});

test("T168 judge: a judge call failing for a reason other than the daily quota is unmeasured and exits 3, a bad reply is not", async () => {
  const scenario = byKind("code_error");
  const failing = modelJudge({ name: "fake", model: "fake-judge", investigate: async () => ({ ok: false, reason: "ai_http", status: 503 }) });
  const result = await runAll([scenario], { runs: 2, judge: failing });
  const runs = result.scenarios[0].runs;
  assert.deepEqual(runs.map(run => [run.status, run.judge, run.judge_unmeasured, run.needs_human]),
    [[STATUS.hit, null, true, true], [STATUS.hit, null, true, true]]);
  assert.equal(result.scenarios[0].summary.judge_unmeasured, 2);
  assert.equal(totals(result).judge_unmeasured, 2);
  assert.equal(exitCodeFor(result), 3);
  assert.match(renderMarkdown(result), /심사자 측정 못 함 2판/);
  const badReply = await runAll([scenario], { runs: 1, judge: scriptedJudge([{ error: "bad_reply" }]) });
  assert.equal(badReply.scenarios[0].runs[0].judge_unmeasured, false);
  assert.equal(exitCodeFor(badReply), 0);
});

test("T168 inspectError: project numbers and other long numeric ids are hidden with the key", async () => {
  const key = "placeholder-key-" + crypto.randomUUID();
  const body = { error: { code: 403, status: "PERMISSION_DENIED",
    message: "Generative Language API has not been used in project 123456789012 before, see projects/123456789012/services " + key } };
  const facts = await inspectError(Response.json(body, { status: 403 }), key);
  assert.ok(!/\d{6,}/.test(facts.message) && !facts.message.includes(key), facts.message);
  assert.match(facts.message, /project \[번호\]/);
  assert.match(facts.message, /projects\/\[번호\]/);
});

/**
 * main을 실제 키 파일 모양(자리표시자 키)과 가짜 Google 응답으로 돌린다. 실제 Gemini는 부르지 않는다.
 * reply는 Google 주소로 나간 요청마다 돌려줄 응답, 그 밖의 주소는 시험 실패다.
 */
async function withFakeGoogle(reply, run, extraKeyLines = "") {
  const dir = mkdtempSync(join(tmpdir(), "t168-"));
  const keyFile = join(dir, ".dev.vars.eval");
  const key = "placeholder-key-" + crypto.randomUUID();
  writeFileSync(keyFile, "GEMINI_API_KEY=" + key + "\n" + extraKeyLines);
  const clock = fakeClock();
  const google = [];
  const printed = [];
  const before = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    assert.equal(url.hostname, "generativelanguage.googleapis.com", "eval: 나가면 안 되는 주소 " + url.hostname);
    assert.ok(!url.href.includes(key), "the key never goes in the address");
    assert.equal(new Headers(init.headers).get("x-goog-api-key"), key);
    google.push(url.pathname);
    return reply(key);
  };
  try {
    return await run({ dir, key, google, printed,
      main: argv => main(argv, { env: {}, keyFile, clock: { now: clock.now, sleep: clock.sleep }, out: text => printed.push(text) }) });
  } finally {
    globalThis.fetch = before;
    rmSync(dir, { recursive: true, force: true });
  }
}
const dailyReply = key => Response.json({ error: { code: 429, status: "RESOURCE_EXHAUSTED",
  message: "Quota exceeded for project 123456789012 (projects/123456789012) key " + key,
  details: [{ "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ quotaId: DAILY_IDS[0] }] },
    { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "20s" }] } }, { status: 429 });

test("T168 main: with a fake investigator and the real judge, the judge's daily quota reaches daily_quota and exit code 3", async () => {
  const name = byKind("code_error").name;
  await withFakeGoogle(dailyReply, async ({ google, printed, main }) => {
    const result = await main(["--model", "fake", "--judge", "gemini", "--runs", "2", "--scenario", name]);
    assert.equal(google.length, 1, "only the first judge call goes out");
    assert.equal(result.daily_quota, true);
    assert.equal(result.pacing.requests, 1, "the fake investigator does not go through the gate");
    const runs = result.scenarios[0].runs;
    assert.deepEqual(runs.map(run => [run.status, Boolean(run.judge_unmeasured), Boolean(run.skipped)]),
      [[STATUS.hit, true, false], ["unmeasured", false, true]]);
    assert.equal(exitCodeFor(result), 3);
    assert.ok(printed.join("").includes(DAILY_QUOTA_LINE));
  });
});

test("T168 main: the real investigator reads the daily quota from the real response body, and md and json carry no key or project number", async () => {
  const name = byKind("code_error").name;
  await withFakeGoogle(dailyReply, async ({ dir, key, google, main }) => {
    const md = join(dir, "eval.md"), json = join(dir, "eval.json");
    const result = await main(["--model", "gemini", "--runs", "2", "--scenario", name, "--md", md, "--json", json]);
    assert.equal(google.length, 1, "nothing is sent after the daily quota is read from the body");
    assert.equal(result.daily_quota, true);
    assert.deepEqual(result.scenarios[0].runs.map(run => [run.status, run.failure, Boolean(run.skipped)]),
      [["unmeasured", "daily_quota", false], ["unmeasured", "daily_quota", true]]);
    assert.equal(exitCodeFor(result), 3);
    const table = readFileSync(md, "utf8"), saved = readFileSync(json, "utf8");
    assert.match(table, /## 모델 오류 기록\n\n- .+ 1번째 판: rate_limited 429 RESOURCE_EXHAUSTED: Quota exceeded for project \[번호\]/);
    for (const text of [table, saved]) {
      assert.ok(!text.includes(key), "no key in the results");
      assert.ok(!text.includes("123456789012"), "no project number in the results");
    }
  });
});

test("T168 main: --calibrate with the real judge marks daily_quota and exits 3 on a daily quota", async () => {
  const name = byKind("code_error").name;
  await withFakeGoogle(dailyReply, async ({ google, printed, main }) => {
    const result = await main(["--judge", "gemini", "--calibrate", "--scenario", name]);
    assert.equal(google.length, 1);
    assert.equal(result.daily_quota, true);
    assert.equal(exitCodeFor(result), 3);
    assert.ok(printed.join("").includes(DAILY_QUOTA_LINE));
  });
});

test("T168 ③: no files are sent by design, and an unknown category is shown as the model not deciding", async () => {
  const scenario = byKind("app_down");
  const run = await runScenario(scenario, { model: fakeModel([{ ...scenario.fake.responses[0], category: "unknown" }]) });
  assert.deepEqual(run.sent_files, [], "no search terms in a silent incident, so nothing is read (scenario.json noise)");
  assert.notEqual(run.status, STATUS.hit);
  assert.match(run.why, /분류 unknown\(모델이 판단 못 함\) \(정답 change\)/);
});

// ---------------------------------------------------------------- 나눠 돌리기(T181)

/**
 * 2026-12-26 01:51 실제 실행 결과와 같은 모양(T181 전 형식: ran_at·sessions 없음)의 이전 결과.
 * ① 틀림·측정 못 함(503)·맞음, ② 맞음·맞음(심사자 측정 못 함)·측정 못 함(하루 한도), ③④⑤ 돌리지 않음.
 * 실제 결과의 ① 틀림은 시간 초과였지만 T187부터 시간 초과는 측정 못 함이라, 여기서는 그대로 남는 틀림(bad_response)으로 둔다.
 * 시간 초과 틀림을 다시 세는 것은 T187 시험이 따로 본다.
 */
function earlierResult({ model = "fake-fixed", judge = null, prompt = PROMPT_VERSION } = {}) {
  const list = firstFive();
  const ran = (name, run, status, extra = {}) => ({ scenario: name, run, status, kind_ok: status === "hit", location_ok: status === "hit",
    red_flags: [], why: "이전 판 " + status, calls: 1, input_tokens: 100, output_tokens: 10, thoughts: 0, elapsed_ms: 1000, wait_ms: 0,
    wall_ms: 1000, rate_retries: 0, failure: status === "unmeasured" ? "ai_http" : status === "miss" ? "bad_response" : null,
    model_errors: [], model_error_facts: [], sent_files: ["main.py"], excluded_files: [], payload_bytes: 0, redactions: 0,
    report: status === "hit" ? { summary: "이전 보고서" } : null, logs: [],
    ...(judge ? { judge: status === "hit" ? "hit" : null, judge_reason: null, needs_human: false, judge_unmeasured: false } : {}), ...extra });
  const skipped = (name, run) => ran(name, run, "unmeasured", { skipped: true, failure: "daily_quota", calls: 0 });
  const runsOf = [
    name => [ran(name, 0, "miss"), ran(name, 1, "unmeasured"), ran(name, 2, "hit")],
    name => [ran(name, 0, "hit"), ran(name, 1, "hit", judge ? { judge: null, needs_human: true, judge_unmeasured: true } : {}),
      ran(name, 2, "unmeasured", { failure: "daily_quota" })],
  ];
  return { generated_at: "2026-12-25T16:51:53.359Z", prompt_version: prompt, model, judge, runs: 3, daily_quota: true,
    pacing: { rpm: 5, interval_ms: 12000, requests: 21, rate_retries: 0, rate_wait_ms: 0, paced_wait_ms: 0, model_ms: 0 },
    scenarios: list.map((scenario, index) => {
      const runs = (runsOf[index] ?? (name => [0, 1, 2].map(run => skipped(name, run))))(scenario.name);
      return { name: scenario.name, title: scenario.title, kind: scenario.answer.kind, reconstructed: true, summary: summarize(runs), runs };
    }) };
}
const notSkipped = result => Object.fromEntries(result.scenarios.map(item => [item.name, item.runs.filter(run => !run.skipped).length]));

test("T181 resume: measured runs are kept and never re-run, never-measured scenarios go first, then the least measured", async () => {
  const previous = earlierResult();
  const names = firstFive().map(item => item.name);
  const clock = fakeClock();
  const gate = createGate({ spacing: false, budget: 100, now: clock.now, sleep: clock.sleep });
  const order = [];
  let seen = notSkipped({ scenarios: previous.scenarios.map(item => ({ ...item, runs: item.runs.filter(run => run.status !== "unmeasured") })) });
  let first;
  const result = await runAll(firstFive(), { runs: 3, gate, previous, onProgress: progress => {
    first ??= progress;
    const now = notSkipped(progress);
    order.push(names.find(name => now[name] > seen[name]));
    seen = now;
  } });
  const [one, two, three, four, five] = names;
  assert.deepEqual(order, [three, four, five, three, four, five, one, two, three, four, five]);
  assert.equal(gate.stats.requests, 11, "one fake request per new run, none for the four kept runs");
  const byName = Object.fromEntries(result.scenarios.map(item => [item.name, item.runs]));
  assert.deepEqual(byName[one].slice(0, 2).map(run => [run.run, run.status, run.why, run.ran_at]),
    [[0, STATUS.miss, "이전 판 miss", previous.generated_at], [1, STATUS.hit, "이전 판 hit", previous.generated_at]]);
  assert.deepEqual(byName[two].slice(0, 2).map(run => run.why), ["이전 판 hit", "이전 판 hit"]);
  assert.ok(byName[one][2].ran_at > previous.generated_at, "a new run records when it ran");
  assert.deepEqual(totals(result), { hit: 14, measured: 15, unmeasured: 0, runs: 15, judge_unmeasured: 0 });
  assert.equal(result.stopped, null);
  assert.equal(result.sessions.length, 2);
  assert.deepEqual([result.sessions[0].finished_at, result.sessions[0].requests], [previous.generated_at, 21]);
  assert.equal(result.sessions[1].ran, 11);
  // 판마다 쓰는 중간 결과도 이어 받을 수 있는 모양이다(남은 판은 아직 안 돌림으로 둔다).
  assert.equal(first.scenarios.flatMap(item => item.runs).filter(run => run.failure === "pending").length, 10);
  assert.match(renderMarkdown(result), /## 판마다 돌린 시각\n\n- 01-intermittent-error 1번째 판: 2026-12-25T16:51:53\.359Z 틀림·못 찾음/);
  assert.match(renderMarkdown(result), /- 나눠 돌림 2번: 2026-12-25T16:51:53\.359Z 6판\(요청 21번\), /);
});

test("T181 budget: a run that might not fit the budget is not started and the rest wait for next time", async () => {
  const previous = earlierResult();
  const names = firstFive().map(item => item.name);
  const clock = fakeClock();
  // 한 판은 운영 호출 4번까지 쓸 수 있다. 예산 12면 요청 8번까지 쓴 뒤에는 새 판을 시작하지 않는다.
  const gate = createGate({ spacing: false, budget: 12, now: clock.now, sleep: clock.sleep });
  const result = await runAll(firstFive(), { runs: 3, gate, previous });
  assert.equal(gate.stats.requests, 9);
  assert.equal(result.stopped, "budget");
  assert.deepEqual(notSkipped(result), Object.fromEntries(names.map((name, index) => [name, index < 3 ? 3 : 2])));
  const left = result.scenarios.flatMap(item => item.runs.filter(run => run.skipped));
  assert.deepEqual(left.map(run => [run.scenario, run.failure]), [[names[3], "budget"], [names[4], "budget"]]);
  assert.ok(renderMarkdown(result).includes(BUDGET_LINE));
  assert.equal(exitCodeFor(result), 3);
  const none = createGate({ spacing: false, budget: 3, now: clock.now, sleep: clock.sleep });
  const nothing = await runAll([byKind("code_error")], { runs: 2, gate: none });
  assert.equal(none.stats.requests, 0, "a budget smaller than one run's worst case starts nothing");
  assert.deepEqual(nothing.scenarios[0].runs.map(run => run.failure), ["budget", "budget"]);
});

test("T181 budget: requests inside a run stop at the budget, retries included, and the run is unmeasured for next time", async () => {
  const clock = fakeClock();
  const gate = createGate({ rpm: 60, now: clock.now, sleep: clock.sleep, budget: 2 });
  const run = await runScenario(byKind("code_error"), { gate, waitRetry: true, model: fakeModel([{ fail: "ai_http", status: 503 }]) });
  assert.equal(gate.stats.requests, 2);
  assert.equal(gate.budget_hit, true);
  assert.equal(run.status, "unmeasured");
  assert.equal(run.failure, "budget");
  assert.match(run.why, new RegExp("측정 못 함\\(" + BUDGET_LINE + "\\)"));
});

test("T181 503: retried inside the run after production's 2, 5 and 10 minutes, every try counted in the budget", async () => {
  const scenario = byKind("code_error");
  const busy = { fail: "ai_http", status: 503 };
  const clock = fakeClock();
  const gate = createGate({ rpm: 60, now: clock.now, sleep: clock.sleep, budget: DEFAULT_BUDGET });
  const run = await runScenario(scenario, { gate, waitRetry: true, model: fakeModel([busy, busy, scenario.fake.responses[0]]) });
  assert.equal(run.status, STATUS.hit);
  assert.equal(run.calls, 3);
  assert.deepEqual(clock.slept, [120_000, 300_000]);
  assert.equal(run.defer_wait_ms, 420_000);
  assert.equal(gate.stats.requests, 3);
  const still = fakeClock();
  const busyGate = createGate({ rpm: 60, now: still.now, sleep: still.sleep, budget: DEFAULT_BUDGET });
  const gaveUp = await runScenario(scenario, { gate: busyGate, waitRetry: true, model: fakeModel([busy]) });
  assert.deepEqual(still.slept, RETRY_DELAYS_S.map(seconds => seconds * 1000), "same steps as production T138");
  assert.equal(gaveUp.status, "unmeasured");
  assert.equal(busyGate.stats.requests, 4);
  assert.equal(MAX_DEFER_WAIT_S, 600);
});

test("T181 timeout: the eval calls the model with production's own AI time limit", async () => {
  const seen = [];
  const scenario = byKind("code_error");
  const inner = fakeModel(scenario.fake.responses);
  const spy = { ...inner, investigate: async args => { seen.push(args.timeoutMs); return inner.investigate(args); } };
  const run = await runScenario(scenario, { model: spy });
  assert.equal(run.status, STATUS.hit);
  assert.deepEqual(seen, [TIMING.AI_TIMEOUT_MS]);
  assert.equal(TIMING.AI_TIMEOUT_MS, 90_000, "docs/ai-eval.md 6절 table");
});

test("T181 main: resume with a budget writes merged md and json, prints the next command, and the next resume finishes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t181-"));
  try {
    const json = join(dir, "eval.json"), md = join(dir, "eval.md");
    writeFileSync(json, JSON.stringify(earlierResult(), null, 2));
    const argv = ["--model", "fake", "--runs", "3", "--budget", "12", "--scenario", FIVE, "--resume", json, "--md", md, "--json", json];
    const printed = [];
    const wallNow = () => Date.parse("2026-12-25T16:51:53Z");
    const result = await main(argv, { out: text => printed.push(text), wallNow });
    assert.equal(result.stopped, "budget");
    assert.equal(exitCodeFor(result), 3);
    const line = "12월 26일 오후 5시(태평양 시간 자정, 하루 한도가 풀림) 뒤 다시: " + nextCommand(parseArgs(argv));
    assert.equal(result.next_command, line);
    assert.ok(printed.join("").trimEnd().endsWith(line));
    assert.ok(readFileSync(md, "utf8").trimEnd().endsWith(line));
    const saved = readPrevious(json);
    assert.equal(saved.sessions.length, 2);
    assert.equal(totals(saved).measured, 4 + 9);
    const again = await main(argv, { out: () => {}, wallNow });
    assert.equal(again.stopped, null);
    assert.equal(again.next_command, null);
    assert.deepEqual(totals(again), { hit: 14, measured: 15, unmeasured: 0, runs: 15, judge_unmeasured: 0 });
    assert.equal(again.sessions.length, 3);
    assert.equal(exitCodeFor(again), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("T181 main: a result from another model, prompt or judge is refused before any run, and the file is left as it was", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t181-"));
  try {
    const json = join(dir, "eval.json");
    const cases = [
      [earlierResult({ model: "gemini/gemini-flash-latest" }), /모델 gemini\/gemini-flash-latest ≠ 지금 fake-fixed/],
      [earlierResult({ prompt: "a0-old" }), /프롬프트 판 a0-old ≠ 지금/],
      [earlierResult({ judge: "fake-rule-echo" }), /심사자 fake-rule-echo ≠ 지금 꺼짐/],
      [{ generated_at: "x", judge: "fake-rule-echo", scenarios: [{ name: "01", examples: 3 }], rows: [] }, /채점 결과 모양이 아니에요/],
    ];
    for (const [previous, message] of cases) {
      const text = JSON.stringify(previous);
      writeFileSync(json, text);
      await assert.rejects(main(["--model", "fake", "--resume", json, "--json", json], { out: () => {} }), message);
      assert.equal(readFileSync(json, "utf8"), text);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("T185 main: --resume without --json writes back into the resume file, and the next command resumes from it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t185-"));
  try {
    const json = join(dir, "old.json");
    writeFileSync(json, JSON.stringify(earlierResult(), null, 2));
    const argv = ["--model", "fake", "--runs", "3", "--budget", "12", "--scenario", FIVE, "--resume", json];
    assert.equal(parseArgs(argv).json, json);
    const wallNow = () => Date.parse("2026-12-25T16:51:53Z");
    const result = await main(argv, { out: () => {}, wallNow });
    assert.equal(result.stopped, "budget");
    const saved = readPrevious(json);
    assert.equal(saved.sessions.length, 2);
    assert.equal(totals(saved).measured, 4 + 9, "the four earlier measured runs and the nine new ones are in the same file");
    const command = nextCommand(parseArgs(argv));
    assert.ok(command.includes(" --resume " + shellWord(json) + " --json " + shellWord(json)), command);
    assert.ok(result.next_command.endsWith(command), "no warning that this run cannot be resumed");
    assert.deepEqual(readdirSync(dir), ["old.json"], "no temp file is left behind");
    const again = await main(argv, { out: () => {}, wallNow });
    assert.deepEqual(totals(again), { hit: 14, measured: 15, unmeasured: 0, runs: 15, judge_unmeasured: 0 });
    assert.equal(readPrevious(json).sessions.length, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("T185 main: a result judged with another judge prompt is refused before any run, an older file without one gets a warning", async () => {
  assert.match(JUDGE_PROMPT_VERSION, /^[0-9a-f]{12}$/);
  const dir = mkdtempSync(join(tmpdir(), "t185-"));
  try {
    const json = join(dir, "eval.json");
    const argv = ["--model", "fake", "--judge", "fake", "--runs", "3", "--resume", json];
    const changed = JSON.stringify({ ...earlierResult({ judge: "fake-rule-echo" }), judge_prompt: "000000000000" });
    writeFileSync(json, changed);
    const warned = [];
    await assert.rejects(main(argv, { out: () => {}, warn: text => warned.push(text) }),
      new RegExp("심사자 프롬프트 판 000000000000 ≠ 지금 " + JUDGE_PROMPT_VERSION));
    assert.equal(readFileSync(json, "utf8"), changed, "the file is left as it was");
    assert.deepEqual(warned, []);
    // T185 전 파일(판 정보 없음)은 받고 경고 한 줄을 낸다. 새로 쓴 파일에는 지금 판이 남는다.
    writeFileSync(json, JSON.stringify(earlierResult({ judge: "fake-rule-echo" })));
    const result = await main(argv, { out: () => {}, warn: text => warned.push(text) });
    assert.equal(warned.length, 1);
    assert.match(warned[0], /^eval: 경고: 이전 결과에 심사자 프롬프트 판이 없어요\(T185 전 파일\)/);
    assert.equal(result.judge_prompt, JUDGE_PROMPT_VERSION);
    assert.equal(readPrevious(json).judge_prompt, JUDGE_PROMPT_VERSION);
    const quiet = [];
    await main(argv, { out: () => {}, warn: text => quiet.push(text) });
    assert.deepEqual(quiet, [], "the same judge prompt resumes without a warning");
    // 심사자를 끈 결과 파일 모양은 그대로다(판 칸을 더하지 않는다).
    const off = await runAll([byKind("code_error")], { runs: 1 });
    assert.ok(!("judge_prompt" in off));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("T185 write: the result file is replaced whole through a temp file, and a Windows rename that keeps failing falls back safely", () => {
  const dir = mkdtempSync(join(tmpdir(), "t185-"));
  const busy = code => () => { throw Object.assign(new Error("busy " + code), { code }); };
  try {
    const path = join(dir, "eval-real.json");
    const only = () => assert.deepEqual(readdirSync(dir), ["eval-real.json"]);
    writeFileSync(path, "{\"day\":1}\n");
    writeFileAtomic(path, "{\"day\":2}\n");
    assert.equal(readFileSync(path, "utf8"), "{\"day\":2}\n");
    only();
    // 임시 파일을 쓰는 도중 끊겨도 원래 파일은 온전하다.
    const cut = (file, text) => { writeFileSync(file, text.slice(0, 3)); throw Object.assign(new Error("killed"), { code: "EIO" }); };
    assert.throws(() => writeFileAtomic(path, "{\"day\":3}\n", { writeFileSync: cut }), /killed/);
    assert.equal(readFileSync(path, "utf8"), "{\"day\":2}\n");
    only();
    // Windows: 다른 프로그램이 잡고 있어 이름 바꾸기가 두 번 실패하면 쉬었다 다시 한다.
    let fails = 2;
    const slept = [];
    writeFileAtomic(path, "3\n", { platform: "win32", sleep: ms => slept.push(ms),
      renameSync: (from, to) => (fails-- > 0 ? busy("EPERM")() : renameSync(from, to)) });
    assert.equal(readFileSync(path, "utf8"), "3\n");
    assert.deepEqual(slept, [50, 100]);
    only();
    // 끝내 실패하면 원래 파일에 직접 쓰고 임시 파일을 지운다.
    writeFileAtomic(path, "4\n", { platform: "win32", sleep: () => {}, renameSync: busy("EACCES") });
    assert.equal(readFileSync(path, "utf8"), "4\n");
    only();
    // 직접 쓰기도 실패하면 온전한 결과가 든 임시 파일을 남기고 그 자리를 알린다.
    const locked = (file, text) => (file === path ? busy("EBUSY")() : writeFileSync(file, text));
    assert.throws(() => writeFileAtomic(path, "5\n", { platform: "win32", sleep: () => {}, renameSync: busy("EPERM"), writeFileSync: locked }),
      /eval-real\.json에 쓰지 못했어요\(EBUSY\)\. 온전한 결과가 .*\.tmp에 남아 있어요/);
    const temp = readdirSync(dir).find(name => name.endsWith(".tmp"));
    assert.equal(readFileSync(join(dir, temp), "utf8"), "5\n");
    assert.equal(readFileSync(path, "utf8"), "4\n");
    rmSync(join(dir, temp));
    // 맥·리눅스에서 이름 바꾸기 실패는 그대로 던지고 임시 파일을 남기지 않는다.
    assert.throws(() => writeFileAtomic(path, "6\n", { platform: "darwin", renameSync: busy("EPERM") }), /busy EPERM/);
    assert.equal(readFileSync(path, "utf8"), "4\n");
    only();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// 임시 폴더 경로는 맥에선 따옴표 없이, Windows에선 역슬래시 때문에 작은따옴표로 감싸여 나온다(T181 수정 1).
const RESUME_LINE = new RegExp(" 뒤 다시: node tests/eval/run\\.mjs --model gemini --judge gemini --runs 3 --wait"
  + " --resume ('[^']+eval-real\\.json'|\\S+eval-real\\.json) --md ('[^']+eval-real\\.md'|\\S+eval-real\\.md)"
  + " --json ('[^']+eval-real\\.json'|\\S+eval-real\\.json)$");

test("T181 main: the 01:51 real result resumes as is, keeping the four measured runs of ① and ② and starting at ③", async () => {
  const name = "gemini/gemini-flash-latest";
  await withFakeGoogle(dailyReply, async ({ dir, google, main }) => {
    const json = join(dir, "eval-real.json"), md = join(dir, "eval-real.md");
    writeFileSync(json, JSON.stringify(earlierResult({ model: name, judge: "judge " + name })));
    const result = await main(["--model", "gemini", "--judge", "gemini", "--runs", "3", "--wait", "--resume", json, "--md", md, "--json", json]);
    assert.equal(google.length, 1, "the first request (③) meets the daily quota and nothing more is sent");
    assert.equal(result.pacing.budget, DEFAULT_BUDGET);
    const [one, two, three] = result.scenarios;
    assert.deepEqual(one.runs.map(run => [run.status, run.why]), [[STATUS.miss, "이전 판 miss"], [STATUS.hit, "이전 판 hit"],
      ["unmeasured", "측정 못 함(" + DAILY_QUOTA_LINE + ", 돌리지 않음)"]]);
    assert.deepEqual(two.runs.map(run => [run.status, Boolean(run.judge_unmeasured), Boolean(run.skipped)]),
      [[STATUS.hit, false, false], [STATUS.hit, true, false], ["unmeasured", false, true]]);
    assert.deepEqual(three.runs.map(run => [run.failure, Boolean(run.skipped)]), [["daily_quota", false], ["daily_quota", true], ["daily_quota", true]]);
    assert.match(result.next_command, RESUME_LINE);
    assert.equal(exitCodeFor(result), 3);
  });
});

test("T181 fix1 guide: a Windows temp path is single-quoted with single backslashes and still matches the resume line", () => {
  const dir = "C:\\Users\\user\\AppData\\Local\\Temp\\t168-lsaVhK";
  const options = parseArgs(["--model", "gemini", "--judge", "gemini", "--runs", "3", "--wait", "--resume", dir + "\\eval-real.json",
    "--md", dir + "\\eval-real.md", "--json", dir + "\\eval-real.json"]);
  const command = nextCommand(options, "win32");
  assert.equal(command, "node tests/eval/run.mjs --model gemini --judge gemini --runs 3 --wait"
    + ` --resume '${dir}\\eval-real.json' --md '${dir}\\eval-real.md' --json '${dir}\\eval-real.json'`);
  assert.ok(!command.includes("\\\\"), "each backslash is printed once, as PowerShell and zsh read it inside single quotes");
  assert.match("12월 26일 오후 5시(태평양 시간 자정, 하루 한도가 풀림) 뒤 다시: " + command, RESUME_LINE);
  assert.equal(nextCommand(options, "darwin"), command, "the same words on macOS: backslashes stay literal in zsh single quotes");
  assert.equal(shellWord("it's $HOME `x`.json", "darwin"), "'it'\\''s $HOME `x`.json'", "zsh closes, escapes and reopens");
});

test("T185 guide: commas, @ and = are quoted for PowerShell, and an apostrophe on Windows gives a fix-it-yourself line", () => {
  for (const platform of ["win32", "darwin"]) {
    assert.equal(shellWord("01-intermittent-error,02-external-delay", platform), "'01-intermittent-error,02-external-delay'");
    assert.equal(shellWord("@eval.json", platform), "'@eval.json'");
    assert.equal(shellWord("a=b.json", platform), "'a=b.json'");
    assert.equal(shellWord("--model", platform), "--model");
  }
  const options = parseArgs(["--model", "gemini", "--scenario", "01-intermittent-error,02-external-delay", "--json", "eval-real.json"]);
  assert.equal(nextCommand(options, "win32"), "node tests/eval/run.mjs --model gemini --runs 3"
    + " --scenario '01-intermittent-error,02-external-delay' --resume eval-real.json --json eval-real.json");
  // Git Bash와 PowerShell이 안의 작은따옴표를 서로 반대로 읽으므로 Windows에서는 명령을 만들지 않는다.
  for (const word of ["it's.json", "it‘s.json", "it’s.json"]) assert.equal(shellWord(word, "win32"), null, word);
  assert.equal(shellWord("it’s.json", "darwin"), "'it’s.json'", "a curly quote is plain text inside zsh single quotes");
  const quoted = parseArgs(["--model", "gemini", "--json", "C:\\Users\\o'neil\\eval-real.json"]);
  assert.equal(nextCommand(quoted, "win32"), null);
  const result = { daily_quota: true, scenarios: [{ summary: { hit: 0, runs: 1, unmeasured: 1, judge_unmeasured: 0 } }] };
  const line = guideLine(result, quoted, Date.parse("2026-12-25T16:51:53Z"), "win32");
  assert.equal(line, "12월 26일 오후 5시(태평양 시간 자정, 하루 한도가 풀림) 뒤 다시 돌리세요. 경로에 작은따옴표가 있어 붙여 넣을 명령을"
    + " 만들지 못했어요. 이번과 같은 옵션에 --resume과 --json으로 C:\\Users\\o'neil\\eval-real.json 파일을 넣어 직접 고쳐 주세요.");
  assert.match(guideLine(result, quoted, Date.parse("2026-12-25T16:51:53Z"), "darwin"), / --resume 'C:\\Users\\o'\\''neil\\eval-real\.json'/);
  // T195: --json이 없던 실행은 쓴 파일이 없으므로 --resume을 넣으라고 하지 않는다(nextCommand와 같은 판단).
  const noJson = parseArgs(["--model", "gemini", "--md", "C:\\Users\\o'neil\\eval.md"]);
  assert.equal(nextCommand(noJson, "win32"), null);
  assert.equal(guideLine(result, noJson, Date.parse("2026-12-25T16:51:53Z"), "win32"),
    "12월 26일 오후 5시(태평양 시간 자정, 하루 한도가 풀림) 뒤 다시 돌리세요. 경로에 작은따옴표가 있어 붙여 넣을 명령을"
    + " 만들지 못했어요. 이번과 같은 옵션에 --json으로 eval-real.json 파일을 넣어 직접 고쳐 주세요. (이번 결과는 --json이 없어 이어 받지 못해요)");
});

test("T181 fix1 guide: on a POSIX shell the quoted words come back exactly as given", { skip: process.platform === "win32" }, () => {
  const words = ["C:\\Users\\user\\eval-real.json", "결과 파일.json", "it's $HOME `whoami` \"q\".json", "/tmp/plain-eval.json",
    "01-intermittent-error,02-external-delay", "@a=b.json"];
  const line = words.map(word => shellWord(word, "darwin")).join(" ");
  const out = execFileSync("/bin/sh", ["-c", "printf '%s\\n' " + line], { encoding: "utf8" });
  assert.deepEqual(out.split("\n").slice(0, -1), words);
});

test("T181 resume: a kept run whose judge call failed gets only the judge again", async () => {
  const previous = earlierResult({ judge: "fake-rule-echo" });
  const two = scenarios()[1];
  const result = await runAll([two], { runs: 3, previous, judge: ruleEchoJudge() });
  // --scenario로 고르지 않은 이전 시나리오(①③④⑤)는 결과에 그대로 남는다.
  assert.deepEqual(result.scenarios.map(item => item.name), firstFive().map(item => item.name));
  assert.deepEqual(result.scenarios[0], previous.scenarios[0]);
  const runs = result.scenarios[1].runs;
  assert.deepEqual(runs.map(run => [run.why, run.judge_unmeasured]), [["이전 판 hit", false], ["이전 판 hit", false], ["모두 맞음", false]]);
  assert.ok(runs[1].judged_at, "the judge time is kept apart from when the run itself ran");
  assert.equal(runs[1].ran_at, previous.generated_at);
});

test("T181 guide: the next command repeats this run's options with --resume, and the quota reset time is in Korean time", () => {
  assert.equal(nextCommand({ model: "gemini", judge: "gemini", runs: 3, only: [], wait: true, rpm: DEFAULT_RPM, budget: null,
    json: "eval-real.json", md: "eval-real.md" }),
  "node tests/eval/run.mjs --model gemini --judge gemini --runs 3 --wait --resume eval-real.json --md eval-real.md --json eval-real.json");
  assert.equal(nextCommand({ model: "gemini", judge: "off", runs: 1, only: ["02-external-delay"], wait: false, rpm: 10, budget: 9,
    json: "결과 파일.json", md: null }),
  "node tests/eval/run.mjs --model gemini --runs 1 --scenario 02-external-delay --rpm 10 --budget 9 --resume '결과 파일.json' --json '결과 파일.json'");
  assert.equal(quotaResetKst(Date.parse("2026-12-25T16:51:53Z")), "12월 26일 오후 5시", "01:51 KST: the same day at 17:00 (PST)");
  assert.equal(quotaResetKst(Date.parse("2026-12-26T08:30:00Z")), "12월 27일 오후 5시", "just after the reset: the next day");
  assert.equal(quotaResetKst(Date.parse("2026-07-01T00:00:00Z")), "7월 1일 오후 4시", "summer time (PDT)");
  assert.equal(DEFAULT_BUDGET, 18, "below the observed daily limit (about 20), docs/ai-eval.md 6절");
});

// ---------------------------------------------------------------- 명령줄·실제 모델

test("T162 cli: options are parsed and checked; the default is three runs with the fake model", () => {
  assert.deepEqual(parseArgs([]), { runs: 3, only: [], model: "fake", json: null, md: null, wait: false, judge: "off", calibrate: false, rpm: 5,
    budget: null, resume: null, aiModel: null, judgeModel: null, split: null, reveal: false });
  assert.equal(parseArgs(["--budget", "12", "--resume", "eval-real.json"]).budget, 12);
  assert.equal(parseArgs(["--resume", "eval-real.json"]).resume, "eval-real.json");
  assert.throws(() => parseArgs(["--budget", "0"]), /--budget/);
  assert.throws(() => parseArgs(["--budget", "2.5"]), /--budget/);
  assert.throws(() => parseArgs(["--resume", "a.json", "--calibrate", "--judge", "fake"]), /--resume은 --calibrate/);
  assert.equal(parseArgs(["--rpm", "15"]).rpm, 15);
  assert.throws(() => parseArgs(["--rpm", "0"]), /--rpm/);
  assert.deepEqual(parseArgs(["--runs", "5", "--scenario", "01-intermittent-error,02-external-delay", "--json", "out.json"]).only,
    ["01-intermittent-error", "02-external-delay"]);
  assert.throws(() => parseArgs(["--runs", "0"]), /1~20/);
  assert.throws(() => parseArgs(["--model", "gpt"]), /fake 또는 gemini/);
  assert.equal(parseArgs(["--judge", "fake"]).judge, "fake");
  assert.throws(() => parseArgs(["--judge", "gpt"]), /off·fake·gemini/);
  assert.deepEqual(parseArgs(["--calibrate", "--judge", "gemini"]).calibrate, true);
  assert.throws(() => parseArgs(["--calibrate"]), /--calibrate에는 --judge fake 또는 gemini/);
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

// ---------------------------------------------------------------- 모델 이름 고르기(T188)

test("T188 cli: --ai-model and --judge-model take only names production's AI_MODEL takes, and only with the real model", () => {
  const options = parseArgs(["--model", "gemini", "--ai-model", "gemini-flash-lite-latest", "--judge", "gemini", "--judge-model", "gemini-3.5-flash-lite"]);
  assert.equal(options.aiModel, "gemini-flash-lite-latest");
  assert.equal(options.judgeModel, "gemini-3.5-flash-lite");
  for (const name of ["gemini-flash-lite-latest", "gemini-3.5-flash-lite", "gemini-2.5-flash-lite", "a".repeat(63)]) {
    assert.equal(MODEL_NAME.test(name), true, name);
    assert.equal(geminiModel({ AI_MODEL: name }), name, "production keeps the same name instead of falling back: " + name);
  }
  for (const bad of ["Gemini-Flash", "gemini flash", "gemini/flash", "-gemini", ".gemini", "gemini_flash", "제미나이", "a".repeat(64), "", "gemini;rm"]) {
    assert.throws(() => parseArgs(["--model", "gemini", "--ai-model", bad]), /--ai-model는 영문 소문자·숫자·-·\.만/, bad);
    assert.throws(() => parseArgs(["--judge", "gemini", "--judge-model", bad]), /--judge-model는 영문 소문자·숫자·-·\.만/, bad);
    assert.equal(MODEL_NAME.test(bad), false, bad);
  }
  assert.throws(() => parseArgs(["--ai-model", "gemini-flash-lite-latest"]), /--ai-model은 --model gemini와 함께/);
  assert.throws(() => parseArgs(["--judge", "fake", "--judge-model", "gemini-flash-latest"]), /--judge-model은 --judge gemini와 함께/);
  assert.throws(() => parseArgs(["--model", "gemini", "--ai-model"]), /--ai-model 뒤에 값이 필요해요/);
});

test("T195 cli: the length in the message is the 63 the rule takes, and --ai-model with --calibrate is refused, not ignored", () => {
  assert.throws(() => parseArgs(["--model", "gemini", "--ai-model", "a".repeat(64)]), /만 63글자까지 받아요/);
  assert.throws(() => parseArgs(["--calibrate", "--judge", "gemini", "--model", "gemini", "--ai-model", "gemini-3.5-flash-lite"]),
    /--ai-model은 조사 모델이라 --calibrate에서 쓰이지 않아요\. 심사자 모델은 --judge-model로 정해요/);
  const calib = parseArgs(["--calibrate", "--judge", "gemini", "--judge-model", "gemini-3.5-flash-lite"]);
  assert.equal(calib.judgeModel, "gemini-3.5-flash-lite", "the judge model is still the way to change calibration");
});

test("T196 cli: model name refusals come in one message, not one after another", () => {
  const refusal = argv => {
    try { parseArgs(argv); } catch (error) { return error.message; }
    assert.fail("expected a refusal: " + argv.join(" "));
  };
  // --model 없이 --calibrate와 --ai-model: 예전에는 --model gemini를 더하라고 한 뒤에야 --calibrate 이유가 나왔다.
  const calibrate = refusal(["--calibrate", "--judge", "gemini", "--ai-model", "gemini-3.5-flash-lite"]);
  assert.match(calibrate, /--ai-model은 조사 모델이라 --calibrate에서 쓰이지 않아요/);
  assert.doesNotMatch(calibrate, /--model gemini와 함께/, "adding --model gemini would only lead to the next refusal");
  // 조사 모델과 심사자 모델을 둘 다 잘못 주면 두 이유가 한 번에 나온다.
  const both = refusal(["--ai-model", "gemini-3.5-flash-lite", "--judge", "fake", "--judge-model", "gemini-flash-latest"]);
  assert.match(both, /--ai-model은 --model gemini와 함께 써요/);
  assert.match(both, /--judge-model은 --judge gemini와 함께 써요/);
  assert.equal(both.split("\n").length, 2);
  // 맞는 조합은 그대로 받는다.
  assert.equal(parseArgs(["--model", "gemini", "--ai-model", "gemini-3.5-flash-lite"]).aiModel, "gemini-3.5-flash-lite");
});

test("T195 resume: a result file that cannot be read points at leftover temp files of the same name", () => {
  const dir = mkdtempSync(join(tmpdir(), "t195-"));
  try {
    const path = join(dir, "eval-real.json");
    writeFileSync(path, "{\"scenarios\":[");
    assert.throws(() => readPrevious(path), error => !error.message.includes(".tmp"));
    writeFileSync(join(dir, ".eval-real.json.4321.tmp"), "{}");
    writeFileSync(join(dir, ".eval-real.json.1234.tmp"), "{}");
    writeFileSync(join(dir, ".eval-lite.json.9.tmp"), "{}");
    assert.throws(() => readPrevious(path), error => {
      assert.match(error.message, /^--resume 파일을 읽지 못했어요: /);
      assert.ok(error.message.endsWith(". 쓰다 끊긴 결과가 남아 있을 수 있어요: " + join(dir, ".eval-real.json.1234.tmp") + ", "
        + join(dir, ".eval-real.json.4321.tmp") + ". 내용이 온전한 파일을 eval-real.json 이름으로 바꿔 넣고 이어 돌리세요"), error.message);
      assert.ok(!error.message.includes("eval-lite"), "another result's temp file is not listed");
      return true;
    });
    assert.equal(leftoverHint(join(dir, "missing", "eval-real.json")), "", "an unreadable folder gives no hint");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("T188 real model: --ai-model wins over the key file's AI_MODEL, and the judge keeps the key file's model unless --judge-model", () => {
  const dir = mkdtempSync(join(tmpdir(), "t188-"));
  try {
    const file = join(dir, ".dev.vars.eval");
    writeFileSync(file, "GEMINI_API_KEY=placeholder-" + crypto.randomUUID() + "\nAI_MODEL=gemini-flash-latest\n");
    assert.equal(realModelSetup({}, file).label, "gemini/gemini-flash-latest");
    const lite = realModelSetup({}, file, { aiModel: "gemini-flash-lite-latest" });
    assert.equal(lite.label, "gemini/gemini-flash-lite-latest");
    assert.equal(lite.aiModel, "gemini-flash-lite-latest");
    assert.equal(makeJudge("gemini", {}, file).label, "judge gemini/gemini-flash-latest");
    assert.equal(makeJudge("gemini", {}, file, undefined, "gemini-3.5-flash-lite").label, "judge gemini/gemini-3.5-flash-lite");
    assert.throws(() => realModelSetup({ CI: "true" }, file, { aiModel: "gemini-flash-lite-latest" }), /CI에서는/);
    const bare = join(dir, "bare.eval");
    writeFileSync(bare, "GEMINI_API_KEY=placeholder\n");
    assert.equal(realModelSetup({}, bare).label, "gemini/" + DEFAULT_GEMINI_MODEL, "no AI_MODEL and no option: production's default");
    assert.equal(realModelSetup({}, bare, { aiModel: "gemini-2.5-flash-lite" }).label, "gemini/gemini-2.5-flash-lite");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("T188 main: the chosen investigator model is called and recorded, the judge stays on the key file's model", async () => {
  const name = byKind("code_error").name;
  await withFakeGoogle(dailyReply, async ({ dir, google, main }) => {
    const json = join(dir, "eval-lite.json");
    const result = await main(["--model", "gemini", "--ai-model", "gemini-flash-lite-latest", "--judge", "gemini", "--runs", "1",
      "--scenario", name, "--json", json]);
    assert.deepEqual(google, ["/v1beta/models/gemini-flash-lite-latest:generateContent"]);
    assert.equal(result.model, "gemini/gemini-flash-lite-latest");
    assert.equal(result.judge, "judge gemini/gemini-flash-latest");
    const saved = readPrevious(json);
    assert.equal(saved.model, "gemini/gemini-flash-lite-latest");
    assert.equal(saved.judge, "judge gemini/gemini-flash-latest");
    assert.ok(result.next_command.endsWith("node tests/eval/run.mjs --model gemini --ai-model gemini-flash-lite-latest --judge gemini " +
      "--runs 1 --scenario " + name + " --resume " + shellWord(json) + " --json " + shellWord(json)), result.next_command);
  }, "AI_MODEL=gemini-flash-latest\n");
});

test("T188 main: resuming with another investigator or judge model is refused before any call, the same models resume an older file", async () => {
  const name = byKind("code_error").name;
  await withFakeGoogle(dailyReply, async ({ dir, google, main }) => {
    const json = join(dir, "eval-real.json");
    // T188 전 결과 파일 모양: 모델은 키 파일 AI_MODEL을 비운 운영 기본, 심사자도 같다.
    const text = JSON.stringify(earlierResult({ model: "gemini/gemini-flash-latest", judge: "judge gemini/gemini-flash-latest" }));
    const cases = [
      [["--ai-model", "gemini-flash-lite-latest"], /모델 gemini\/gemini-flash-latest ≠ 지금 gemini\/gemini-flash-lite-latest/],
      [["--judge-model", "gemini-flash-lite-latest"], /심사자 judge gemini\/gemini-flash-latest ≠ 지금 judge gemini\/gemini-flash-lite-latest/],
    ];
    for (const [extra, message] of cases) {
      writeFileSync(json, text);
      await assert.rejects(main(["--model", "gemini", "--judge", "gemini", "--runs", "3", ...extra, "--resume", json], { out: () => {} }), message);
      assert.equal(readFileSync(json, "utf8"), text, "the file is left as it was");
    }
    assert.equal(google.length, 0, "nothing goes out before the refusal");
    for (const extra of [[], ["--ai-model", "gemini-flash-latest", "--judge-model", "gemini-flash-latest"]]) {
      writeFileSync(json, text);
      const result = await main(["--model", "gemini", "--judge", "gemini", "--runs", "3", "--scenario", name, ...extra, "--resume", json]);
      assert.equal(result.model, "gemini/gemini-flash-latest");
      assert.equal(result.judge, "judge gemini/gemini-flash-latest");
    }
  });
});

test("T188 guide: the next command repeats both model options right after --model and --judge", () => {
  const options = parseArgs(["--model", "gemini", "--ai-model", "gemini-flash-lite-latest", "--judge", "gemini", "--judge-model", "gemini-flash-latest",
    "--wait", "--md", "eval-lite.md", "--json", "eval-lite.json"]);
  const line = "node tests/eval/run.mjs --model gemini --ai-model gemini-flash-lite-latest --judge gemini --judge-model gemini-flash-latest " +
    "--runs 3 --wait --resume eval-lite.json --md eval-lite.md --json eval-lite.json";
  assert.equal(nextCommand(options, "darwin"), line);
  assert.equal(nextCommand(options, "win32"), line, "model names need no quotes in PowerShell either");
  assert.deepEqual(parseArgs(line.split(" ").slice(2)), { ...options, resume: "eval-lite.json" }, "the line parses back to the same options");
  assert.ok(!nextCommand(parseArgs(["--model", "gemini"])).includes("-model gemini-"), "no model option when none was given");
});

// ---------------------------------------------------------------- 시간 초과 판 다시 세기(T187)

/** 2026-12-25·26 실제 결과의 틀림 판 모양: 보고서 없음, 호출 4번이 503·시간 초과, 판정 이유 "보고서 없음(timeout)". */
function timedOutMiss(name, run) {
  return { scenario: name, run, status: STATUS.miss, kind_ok: false, location_ok: false, red_flags: [], why: "보고서 없음(timeout)",
    calls: 4, input_tokens: 0, output_tokens: 0, thoughts: 0, elapsed_ms: 273434, wait_ms: 0, wall_ms: 1301228, rate_retries: 0,
    defer_wait_ms: 1020000, failure: "timeout", model_errors: ["timeout", "timeout", "ai_http", "timeout"],
    model_error_facts: [{ reason: "timeout", status: null, error_status: null, message: null }],
    sent_files: ["main.py"], excluded_files: [], payload_bytes: 12599, redactions: 2, report: null, logs: [],
    ran_at: "2026-12-26T10:14:13.952Z" };
}

function withTimedOutMiss(previous, index = 0) {
  const scenarios = previous.scenarios.map((item, at) => {
    if (at !== index) return item;
    const runs = item.runs.map((run, i) => (i === 0 ? timedOutMiss(item.name, 0) : run));
    return { ...item, summary: summarize(runs), runs };
  });
  return { ...previous, scenarios };
}

test("T187 rescore: an earlier timeout miss becomes unmeasured, a miss with a reply or a malformed reply stays", () => {
  const previous = withTimedOutMiss(earlierResult());
  const frozen = JSON.stringify(previous);
  const { value, changed } = rescorePrevious(previous);
  assert.equal(changed, 1);
  assert.equal(JSON.stringify(previous), frozen, "the given result is not changed");
  const [one] = value.scenarios;
  assert.deepEqual([one.runs[0].status, one.runs[0].why, one.runs[0].rescored], ["unmeasured", "측정 못 함(timeout)", "T187"]);
  assert.deepEqual([one.summary.miss, one.summary.unmeasured, one.summary.hit], [0, 2, 1]);
  assert.equal(value.scenarios[1], previous.scenarios[1], "untouched scenarios are passed through");
  // 다시 불러도 같다.
  assert.equal(rescorePrevious(value).changed, 0);
  // bad_response 틀림(모델이 답한 것)과 보고서가 있는 틀림은 그대로다.
  assert.equal(rescorePrevious(earlierResult()).changed, 0);
  const answered = withTimedOutMiss(earlierResult());
  answered.scenarios[0].runs[0] = { ...answered.scenarios[0].runs[0], report: { summary: "답" } };
  assert.equal(rescorePrevious(answered).changed, 0);
  assert.deepEqual(rescorePrevious(null), { value: null, changed: 0 });
});

test("T187 resume: an earlier timeout miss is run again and the table counts timeouts apart", async () => {
  const previous = withTimedOutMiss(earlierResult());
  const clock = fakeClock();
  const gate = createGate({ spacing: false, budget: 100, now: clock.now, sleep: clock.sleep });
  const result = await runAll(firstFive(), { runs: 3, gate, previous });
  const [one] = result.scenarios;
  assert.equal(one.runs.filter(run => !run.rescored && run.why === "이전 판 hit").length, 1, "the measured hit is kept");
  assert.ok(one.runs.every(run => run.status === STATUS.hit), "the timeout run and the 503 run are both run again");
  assert.equal(gate.stats.requests, 12, "one more request than T181 resume: the rescored timeout run");
  assert.deepEqual(totals(result), { hit: 15, measured: 15, unmeasured: 0, runs: 15, judge_unmeasured: 0 });
  // 시간 초과가 남아 있으면 표 아래에 따로 센다.
  const table = renderMarkdown({ ...previous, scenarios: rescorePrevious(previous).value.scenarios });
  assert.match(table, /측정 못 함 중 시간 초과 1판/);
  assert.doesNotMatch(renderMarkdown(result), /시간 초과 \d+판/);
});

test("T187 main: resuming a result made before T187 warns that its timeout misses are run again", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t187-"));
  try {
    const json = join(dir, "eval-real.json");
    writeFileSync(json, JSON.stringify(withTimedOutMiss(earlierResult())));
    const warned = [];
    const result = await main(["--runs", "3", "--resume", json, "--json", json], { out: () => {}, warn: text => warned.push(text) });
    assert.ok(warned.some(line => line.includes("틀림 1판을 측정 못 함으로 다시 세어")), warned.join(""));
    assert.equal(totals(result).unmeasured, 0);
    const saved = JSON.parse(readFileSync(json, "utf8"));
    assert.equal(saved.scenarios[0].runs.filter(run => run.failure === "timeout").length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
