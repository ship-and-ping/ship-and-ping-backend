import { describe, expect, it } from "vitest";
import { buildIssuePrompt, type IssueInput } from "./issue-prompt";
import type { PromptContext } from "./monitor-data";

// Trova 장소 목록 과부하(감지 11/30 10:54:05 KST)를 기준으로 한 요청문 근거 보강(T78).
const context: PromptContext = { usual_rpm: 20.13, incident_rpm: 6500, feature_rpm: 3900, rpm_bucket: "2026-11-30T01:55:00Z",
  rpm_span: 1, rpm_floor: false, slow_start: null, server_errors: 0, client_errors: 12 };
const input: IssueInput = { feature: "장소 목록", route: "/api/places", method: "GET", kind: "slow", versions: ["63de9fb"],
  errors: [], opened: "2026-11-30T01:54:05Z", saturation: true, openingCpuPct: 100, cpuPct: 99, stealPct: 4,
  queuePct: 54, queueMs: 102, noRecentDeployment: true, context };
const build = (extra: Partial<IssueInput> = {}, ctx: Partial<PromptContext> = {}) =>
  buildIssuePrompt({ ...input, ...extra, context: { ...context, ...ctx } });
const minute = (at: string, rest: object) => ({ minute_at: "2026-11-30T" + at + ":00+00:00", ...rest });

describe("분 단위 흐름 요약", () => {
  const flow = [
    minute("01:49", { requests: 20.2, basis: "avg5" }),
    minute("01:51", { requests: 6100, basis: "exact", system_cpu_pct: 97, process_cpu_pct: 99, steal_pct: 4, in_flight: 31, queue_pct: 48 }),
    minute("01:52", { requests: 5600, basis: "floor", system_cpu_pct: 99, process_cpu_pct: 100, in_flight: 40, queue_pct: 54 }),
    minute("01:53", { system_cpu_pct: 98 }),
  ];
  it("사건 전후 분마다 요청·CPU·steal·in_flight·대기 비율을 데이터 블록 안 표로 보여 준다", () => {
    const { text } = build({}, { flow_minutes: flow });
    const data = text.slice(text.indexOf("===== 데이터 시작"), text.indexOf("===== 데이터 끝"));
    const table = data.slice(data.indexOf("분 단위 흐름"), data.indexOf("이 기능 5xx")).trim().split("\n");
    expect(table).toEqual([
      "분 단위 흐름 (KST, 앱 전체 요청 · CPU는 그 분의 서버 표본 · 대기는 응답 시간 중 처리 전 대기 비율):",
      "시각 | 요청 | 시스템 CPU | 프로세스 CPU | steal | in_flight | 대기",
      "10:49 | 약 20.2 (5분 평균) | - | - | - | - | -",
      "10:51 | 6,100 | 97% | 99% | 4% | 31 | 48%",
      "10:52 | 최소 5,600 | 99% | 100% | - | 40 | 54%",
      "10:53 | - | 98% | - | - | - | -",
    ]);
  });
  it("분 단위 기록이 없으면 없다고 쓴다", () => {
    expect(build({}, { flow_minutes: [] }).text).toContain("분 단위 흐름: 분 단위 기록 없음");
  });
});

describe("CPU 값 이름", () => {
  it("감지 분 CPU와 사건 구간 시스템 CPU 최대를 각각 무엇인지 밝힌다", () => {
    const { text, diagnosis } = build();
    expect(text).toContain("감지 분 CPU(시스템·프로세스 중 높은 값) 100%");
    expect(text).toContain("사건 구간 시스템 CPU 최대 99%");
    expect(text).not.toMatch(/감지 시 CPU 100%|, 서버 CPU 최대/);
    expect(diagnosis.reasons.join(" ")).not.toContain("감지 시 서버 CPU");
  });
});

describe("출처·429·aborted", () => {
  it("출처 분포는 수집하지 않으니 앱 로그에서 확인하라고 한 줄로 쓴다", () => {
    expect(build().text).toContain("출처 분포는 수집하지 않음 — 앱 로그에서 상위 출처 비중 확인");
  });
  it("429를 따로 세지 않으니 4xx 수와 요청 제한 설정 확인을 함께 쓴다", () => {
    expect(build().text).toContain("이 기능 4xx 12건 (429만 따로 세지 않음 · 요청 제한 설정은 앱에서 확인)");
  });
  it("aborted는 클라이언트 끊김과 서버 종료 마감을 구분할 수 없음을 한 줄로 쓴다", () => {
    const { text } = build({ errors: [{ at: "2026-11-30T01:54:01Z", http_status: 0, error_kind: "aborted", message: null }] });
    expect(text).toContain("aborted는 클라이언트 연결 끊김과 서버 종료 때 남은 요청 마감이 같은 값으로 기록돼 구분할 수 없어");
    expect(build().text).not.toContain("aborted는");
  });
  const aborted = { errors: [{ at: "2026-11-30T01:54:01Z", http_status: 0, error_kind: "aborted", message: null }] };
  it("서버 계측 앱의 aborted는 연결 끊김 또는 서버 종료 마감으로 설명한다", () => {
    const { text } = build(aborted, { server_connected: true });
    expect(text).toContain("서버 계측의 aborted는 클라이언트 연결 끊김 또는 서버 종료 때 남은 요청 마감이야");
    expect(text).not.toContain("브라우저 쪽 중단");
  });
  it("브라우저 전용 앱의 aborted는 브라우저 쪽 중단으로 설명하고 서버 종료를 꺼내지 않는다", () => {
    const { text } = build(aborted, { server_connected: false });
    expect(text).toContain("브라우저 계측의 aborted는 브라우저 쪽 중단(페이지 이동·요청 취소)이야");
    expect(text).not.toMatch(/서버 종료/);
  });
});

describe("요청량 급증 판단", () => {
  it("평소 0.5건인 작은 앱에서 한 분 2건은 급증이 아니고 최근 배포 코드 확인을 유지한다", () => {
    const { diagnosis, text } = build({ noRecentDeployment: false }, { usual_rpm: 0.5, incident_rpm: 2, feature_rpm: 2 });
    expect(diagnosis.trafficSurge).toBe(false);
    expect(diagnosis.title).toBe("서버 CPU 포화");
    expect(diagnosis.reasons.join(" ")).toContain("분당 30건 미만이라 급증으로 보지 않았어요");
    expect(text).toContain("최근 배포 코드에서 요청당 CPU 사용량이 늘었는지 확인");
  });
  it("배수 3 미만 CPU 포화는 급증이 아닌 서버 CPU 포화다", () => {
    const { diagnosis } = build({}, { usual_rpm: 20, incident_rpm: 50 });
    expect(diagnosis.trafficSurge).toBe(false);
    expect(diagnosis.title).toBe("서버 CPU 포화");
  });
  it("최소값(일부만 집계)이 30건 미만이면 급증 아님을 단정하지 않고 실제는 더 많을 수 있다고 쓴다", () => {
    const { diagnosis } = build({}, { usual_rpm: 0.5, incident_rpm: 2, feature_rpm: 2, rpm_floor: true });
    const reasons = diagnosis.reasons.join(" ");
    expect(reasons).toContain("분당 최소 2건");
    expect(reasons).toContain("실제는 더 많을 수 있어요");
    expect(reasons).not.toContain("급증으로 보지 않았어요");
  });
  it("분당 30건 이상이고 평소의 3배 이상이면 급증이다", () => {
    expect(build({}, { usual_rpm: 10, incident_rpm: 30 }).diagnosis.trafficSurge).toBe(true);
    expect(build({}, { usual_rpm: 10, incident_rpm: 29 }).diagnosis.trafficSurge).toBe(false);
  });
});

describe("감지 시점 값 고정", () => {
  const at = (minutes: number) => Date.parse(input.opened!) + minutes * 60_000;
  it("감지 후 12분 안의 고정 전 값은 몇 분 뒤 바뀔 수 있다고 표시한다", () => {
    expect(build({ now: at(5) }, { rpm_fixed: false }).text).toContain("감지 직후 값이라 몇 분 뒤 다시 보면 바뀔 수 있음");
    expect(build({ now: at(5) }, { rpm_fixed: true }).text).not.toContain("바뀔 수 있음");
  });
  it("이미 12분이 지났는데 고정 값이 없는 사건은 이미 바뀐 뒤의 값일 수 있다고 사실대로 쓴다", () => {
    const { text } = build({ now: at(60) }, { rpm_fixed: false });
    expect(text).toContain("감지 시점 값이 저장되지 않아 이미 바뀐 뒤의 값일 수 있음");
    expect(text).not.toContain("몇 분 뒤");
  });
});
