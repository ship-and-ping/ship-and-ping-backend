import { expect, it } from "vitest";
import { buildIssuePrompt } from "./issue-prompt";

// Trova 장소 목록 사건: 평소 분당 약 20건, 10:51~11:01 KST 분당 약 6,500건, 감지 10:54.
const input = { feature: "장소 목록", route: "/api/places", method: "GET", kind: "slow" as const, versions: ["63de9fb"],
  errors: [], opened: "2026-11-30T01:54:05Z", saturation: true, openingCpuPct: 100, noRecentDeployment: true };
const context = { usual_rpm: 20.13, incident_rpm: 6500, feature_rpm: 3900, rpm_bucket: "2026-11-30T01:55:00Z",
  slow_start: null, server_errors: 0, client_errors: 0 };
const report = (extra: object) => {
  const { text, diagnosis } = buildIssuePrompt({ ...input, context: { ...context, ...extra } });
  return { diagnosis, lines: text.split("\n").filter(line => /가장 많았던|분당 요청:/.test(line)) };
};

it("가장 많았던 5분의 평균으로 앱 전체와 이 기능의 분당 요청을 실측 배수로 보여 준다", () => {
  const { lines, diagnosis } = report({ rpm_span: 5, rpm_floor: false });
  expect(lines).toEqual([
    "사건 중 요청이 가장 많았던 5분 (11/30 10:55 KST 시작)의 분당 평균 · 쉽앤핑 수집 기록 · 순간 최대는 더 높을 수 있음",
    "앱 전체 분당 요청: 평소 20.13건(직전 7일 장애 구간 제외) → 이 구간 6,500건 (322.9배) · 이 기능 분당 3,900건",
  ]);
  expect(diagnosis.reasons).toContain("앱 분당 요청이 평소의 322.9배예요.");
});

it("일부만 집계된 1분은 하한으로 표시한다", () => {
  const { lines, diagnosis } = report({ incident_rpm: 5600, feature_rpm: 3000, rpm_bucket: "2026-11-30T01:52:00Z",
    rpm_span: 1, rpm_floor: true });
  expect(lines).toEqual([
    "사건 중 요청이 가장 많았던 1분 (11/30 10:52 KST 시작) · 쉽앤핑 수집 기록 · 일부만 집계돼 실제는 더 많을 수 있음",
    "앱 전체 분당 요청: 평소 20.13건(직전 7일 장애 구간 제외) → 이 구간 최소 5,600건 (278.19배 이상) · 이 기능 분당 최소 3,000건",
  ]);
  expect(diagnosis.reasons).toContain("앱 분당 요청이 평소의 278.2배 이상이에요.");
});

it("감지 직후 아직 채워지는 5분은 하한으로 표시한다", () => {
  expect(report({ incident_rpm: 5055.56, feature_rpm: 3033.33, rpm_bucket: "2026-11-30T01:50:00Z",
    rpm_span: 5, rpm_floor: true }).lines).toEqual([
    "사건 중 요청이 가장 많았던 5분 (11/30 10:50 KST 시작)의 분당 평균 · 쉽앤핑 수집 기록 · 일부만 집계돼 실제는 더 많을 수 있음",
    "앱 전체 분당 요청: 평소 20.13건(직전 7일 장애 구간 제외) → 이 구간 최소 5,055.56건 (251.15배 이상) · 이 기능 분당 최소 3,033.33건",
  ]);
});

it("완전히 집계된 1분은 기존 문구를 유지한다", () => {
  expect(report({ rpm_span: 1, rpm_floor: false }).lines[0])
    .toBe("사건 중 요청이 가장 많았던 1분 (11/30 10:55 KST 시작) · 쉽앤핑 수집 기록");
});
