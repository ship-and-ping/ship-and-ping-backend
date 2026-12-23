// T162 AI 조사 채점 기반 시험(docs/ai-eval.md). CI 목록(worker.yml)에 이 파일을 따로 넣지 않고
// investigate.test.mjs가 불러 같은 node --test 실행에서 돈다. 실제 모델은 부르지 않는다.
import assert from "node:assert/strict";
import { test } from "node:test";
import { grade, summarize, STATUS } from "./grade.mjs";

// ① 가끔만 실패 정답과 같은 모양(시험 안에서만 쓰는 작은 정답).
const answer = {
  kind: "code_error", category: "fix",
  kind_keywords: [["ZeroDivisionError", "0으로 나누"]],
  cause_files: ["main.py"], cause_symbols: ["reading_stats"],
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
  const down = { kind: "app_down", category: "change", kind_keywords: [["프로세스", "서버"], ["멈", "종료", "중단"]],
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

test("T162 summarize: counts per status and average calls, tokens and time per investigation", () => {
  const runs = [
    { status: STATUS.hit, calls: 1, input_tokens: 3000, output_tokens: 400, elapsed_ms: 10_000 },
    { status: STATUS.partial, calls: 2, input_tokens: 6000, output_tokens: 800, elapsed_ms: 30_000 },
    { status: STATUS.miss, calls: 0, input_tokens: null, output_tokens: null, elapsed_ms: 0 },
  ];
  assert.deepEqual(summarize(runs), { runs: 3, hit: 1, partial: 1, miss: 1, calls: 1, input_tokens: 3000, output_tokens: 400,
    elapsed_ms: 13_333 });
});
