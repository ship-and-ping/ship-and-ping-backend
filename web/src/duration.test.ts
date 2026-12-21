import { expect, it } from "vitest";
import { buildIssuePrompt } from "./issue-prompt";
import { approximateDuration, formatDuration, summarize, type Stat } from "./monitor-data";

// T132: 평소 4ms가 초 단위 반올림으로 '약 0초'가 됐다(T114 ② 캡처). 1초 미만은 ms로 쓴다.
it.each([
  [0, "1ms 미만"], [0.3, "1ms 미만"], [4, "4ms"], [5.4, "5ms"], [24, "24ms"], [999.4, "999ms"],
  [999.6, "1초"], [1000, "1초"], [2506, "2.51초"], [Infinity, "30초 초과"], [null, "기록 없음"],
] as [number | null, string][])("걸린 시간 %s ms는 %s로 쓴다", (ms, text) => {
  expect(formatDuration(ms)).toBe(text);
});
it("'약'을 붙인 표시도 같은 규칙이다", () => {
  expect(approximateDuration(4)).toBe("약 4ms");
  expect(approximateDuration(2510)).toBe("약 2.51초");
  // T153: 결함4 화면의 '평소 약 0ms'. 저장값이 정수 ms라 0은 1ms 미만이고, '약'은 붙이지 않는다.
  expect(approximateDuration(0)).toBe("1ms 미만");
  expect(approximateDuration(0.3)).toBe("1ms 미만");
});

function row(bins: number, entries: [number, number][]): Stat {
  const hist = Array<number>(bins).fill(0);
  for (const [index, count] of entries) hist[index] = count;
  return { feature_id: "f", version: "v", bucket: "", total: hist.reduce((a, b) => a + b, 0), failures: 0, hist };
}

it("reads medians across empty, legacy and refined five-minute buckets", () => {
  expect(summarize([]).median).toBeNull();
  expect(summarize([row(30, [])]).median).toBeNull();
  expect(summarize([row(30, [[20, 3], [21, 20], [22, 7]])]).median).toBe(6300);
  expect(summarize([row(30, [[9, 1], [10, 15], [11, 14]])]).median).toBe(3300);
  const legacy = row(16, [[11, 31]]);
  const fine = row(30, [[21, 30]]);
  expect(summarize([fine, legacy]).median).toBe(7500);
  expect(summarize([fine, legacy]).min).toBe(5000);
  const mixed = row(32, [[21, 30], [31, 31]]);
  expect(summarize([mixed])).toEqual(summarize([fine, legacy]));
  expect(summarize([row(32, [[16, 1], [30, 5]])])).toMatchObject({ min: 3000, median: 5000, max: 5000 });
});

it("copies the incident snapshot and baseline into the problem report", () => {
  const prompt = buildIssuePrompt({
    feature: "검색", route: "/search", versions: ["v1"], errors: [], kind: "slow", p50: 6300, baseline: 3300,
  });
  expect(prompt.text).toContain("보통 약 6.3초, 평소 약 3.3초");
});

it("displays the same successful durations as the incident, excluding fast failures", () => {
  const bucket = row(16, [[0, 2], [7, 10]]);
  expect(summarize([{ ...bucket, failures: 2, success_durations: {1050: 4, 1200: 6} }]).median).toBe(1200);
  for (const ms of [600, 1400]) {
    expect(summarize([{ ...bucket, success_durations: {[ms]: 10} }]).median).toBe(ms);
  }
});

it("copies the measured window and usual range for a new slow incident", () => {
  const prompt = buildIssuePrompt({
    feature: "검색", route: "/search", versions: ["v1"], errors: [], kind: "slow",
    total: 10, p50: 1400, baseline: 200, baselineP95: 400, window: 10,
  });
  expect(prompt.text).toContain("최근 10분 10건, 보통 약 1.4초, 평소 약 200ms (보통 400ms 안)");
});
