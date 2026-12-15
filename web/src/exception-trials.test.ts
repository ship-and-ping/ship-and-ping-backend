import { describe, expect, it } from "vitest";
import { buildIssuePrompt, memoryGrowth, type IssueInput } from "./issue-prompt";
import type { FlowMinute, PromptContext } from "./monitor-data";
import { silentReason } from "./server-data";

// T106: Python 예외 시험 ②(외부 서비스 지연)·④(메모리 누수)의 실제 요청문 입력을 다시 만들어
// 판단이 어떻게 바뀌는지 확인한다(원문: 매니저 레포 delegations/T100-s2.md, T104-s4.md).
const at = (kst: string) => new Date(Date.parse("2026-12-05T" + kst + ":00+09:00")).toISOString();
const flowRow = (kst: string, rest: Omit<FlowMinute, "minute_at">): FlowMinute => ({ minute_at: at(kst), basis: "exact", ...rest });

// ② 01:18:3x 날씨 대역 2.5초, 배포(8f63fb0, 첫 기록 01:03)는 앞선 시험의 되돌리기라 날씨 경로와 무관.
const s2Flow = ([["01:18", 26, 30.1, 0], ["01:19", 22, 30.3, 0], ["01:20", 23, 30.6, 1], ["01:21", 23, 34.3, 0],
  ["01:22", 23, 34.1, 0], ["01:23", 22, 28.9, 1], ["01:24", 23, 34.7, 0], ["01:25", 23, 34, 0]] as const)
  .map(([kst, requests, mem, inFlight]) => flowRow(kst, { requests, process_cpu_pct: 0, in_flight: inFlight,
    process_mem_mb: mem, version: "8f63fb0", process_started_at: Date.parse(at("01:02")) / 1000 }));
const s2External = { recent_ms: 2500, recent_count: 52, recent_share_pct: 99, usual_ms: 3, usual_count: 180,
  usual_share_pct: 40, version_usual_ms: 3, version_usual_count: 110 };
const s2Context: PromptContext = { slow_start: at("01:20"), incident_start: at("01:20"), usual_rpm: 29.18, incident_rpm: 22.63,
  server_errors: 0, client_errors: 0, flow_minutes: s2Flow, server_connected: true, rpm_fixed: true };
const s2: IssueInput = { feature: "메모에 날씨 붙이기", route: "/api/notes/:id/weather", method: "GET", kind: "slow",
  versions: ["8f63fb0", "fbf6fbe"], openedVersion: "8f63fb0", hadPreviousVersion: true, versionFirstSeen: at("01:03"),
  opened: new Date(Date.parse(at("01:23")) + 5000).toISOString(), errors: [], related: [], openingRpm: 7.2, currentRpm: 5.6,
  total: 52, window: 10, p50: 1260, baseline: 10, worst: 2520, context: { ...s2Context, external_share: s2External } };

// ④ 18:50 fdb4f26(요청마다 쌓이는 누수) 배포, 첫 기록 18:51. 19:15 느려짐 시작, 네 기능 모두 느려짐.
const s4Mem = [["19:14", 24, 239.1, 2.1], ["19:15", 23, 217.9, 2.2], ["19:16", 22, 251.3, 2.3], ["19:17", 23, 283.4, 2.4],
  ["19:18", 22, 304.6, 2.5], ["19:19", 21, 315.6, 2.6], ["19:20", 22, 334.6, 2.7], ["19:21", 21, 19.3, 2.8]] as const;
const s4Started = Date.parse(at("18:50")) / 1000;
const s4Flow = s4Mem.map(([kst, requests, mem, cpu]) => flowRow(kst, { requests, process_cpu_pct: cpu, in_flight: 0,
  process_mem_mb: mem, version: "fdb4f26", process_started_at: s4Started }));
const peer = (name: string, base: number, p50: number, worst: number) => ({ name, kind: "slow" as const,
  opening: { baseline_p50: base, p50 }, worst: { p50: worst } });
const s4: IssueInput = { feature: "메모 보기", route: "/api/notes/:id", method: "GET", kind: "slow",
  versions: ["fdb4f26", "8f63fb0"], openedVersion: "fdb4f26", hadPreviousVersion: true, versionFirstSeen: at("18:51"),
  opened: new Date(Date.parse(at("19:19")) + 6000).toISOString(), errors: [], openingRpm: 6.3, currentRpm: 3.5,
  total: 52, window: 10, p50: 510, baseline: 4, worst: 2380,
  related: [peer("메모 목록 보기", 30, 540, 2410), peer("메모에 날씨 붙이기", 10, 530, 2410), peer("메모 추가", 4, 500, 2390)],
  context: { slow_start: at("19:15"), incident_start: at("19:15"), usual_rpm: 23.11, incident_rpm: 17.29, server_errors: 0,
    client_errors: 0, related_server_errors: 0, flow_minutes: s4Flow, server_connected: true, rpm_fixed: true } };

const head = (text: string) => text.split("===== 데이터 시작 =====")[0];
const tail = (text: string) => text.split("===== 데이터 끝 =====")[1];

describe("시험 ② 외부 서비스 지연", () => {
  it("전: external_ms가 없으면 지금처럼 배포 30분 안 규칙으로 판단한다", () => {
    const { diagnosis } = buildIssuePrompt({ ...s2, context: s2Context });
    expect(diagnosis.type).toBe("release");
  });
  it("후: 외부 호출 비중이 크게 늘고 새 버전이 사건 전 같은 호출을 평소 속도로 했으면 외부 서비스 지연으로 본다", () => {
    const { diagnosis, text } = buildIssuePrompt(s2);
    expect(diagnosis.type).toBe("external");
    expect(diagnosis.title).toBe("외부 서비스 지연으로 보여요");
    expect(diagnosis.confidence).toBe("보통");
    expect(diagnosis.reasons.join(" ")).toContain("느려진 응답 시간의 99%가 외부 호출이에요(평소 40%)");
    expect(diagnosis.reasons.join(" ")).toContain("새 버전은 사건 전에도 같은 외부 호출을 평소 속도(평균 3ms)로 처리했어요");
    expect(text).toContain("외부 서비스 지연으로 보여요 · 확신: 보통");
    expect(text).not.toContain("업데이트 후 고장");
  });
  it("후: 데이터 블록에 외부 호출 시간과 응답 시간 대비 비중을 평소와 나란히 쓴다", () => {
    const { text } = buildIssuePrompt(s2);
    const data = text.slice(text.indexOf("===== 데이터 시작"), text.indexOf("===== 데이터 끝"));
    expect(data).toContain("이 기능 외부 호출 1회 시간(연결 코드가 잰 external_ms, 전체 응답 시간이 아님): 사건 5분 전까지 30분 호출당 평균 3ms · 응답 시간의 40% → 사건 중 평균 2,500ms · 응답 시간의 99% (외부 호출 52회)");
  });
  it("후: 두 버전 테스트 지시와 서버 점검 지시를 빼고 외부 서비스 상태·시간 초과·캐시를 안내한다", () => {
    const { text } = buildIssuePrompt(s2);
    expect(text).not.toContain("두 버전에서 실행");
    expect(text).not.toMatch(/top -b|vmstat|free -m/);
    expect(tail(text)).toMatch(/판단 순서: .*외부 서비스 상태/);
    expect(tail(text)).toMatch(/시간 초과/);
    expect(tail(text)).toMatch(/캐시/);
    expect(tail(text)).toContain("바뀐 코드 범위(git log --oneline fbf6fbe..8f63fb0)가 이 기능의 외부 호출 경로를 건드렸는지만 확인해");
  });
  it("배포 직후라 새 버전의 사건 전 기록이 없으면 외부 지연을 앞세우되 확신을 낮추고 배포 확인을 남긴다", () => {
    const external = { ...s2External, version_usual_ms: undefined, version_usual_count: undefined };
    const { diagnosis, text } = buildIssuePrompt({ ...s2, versionFirstSeen: at("01:18"), context: { ...s2Context, external_share: external } });
    expect(diagnosis.type).toBe("external");
    expect(diagnosis.confidence).toBe("낮음");
    expect(diagnosis.reasons.join(" ")).toContain("배포 코드가 외부 호출을 바꿨을 수도 있어요");
    // 확신 낮음이면 회복 대기보다 diff 확인을 먼저 둔다.
    expect(tail(text)).toMatch(/판단 순서: 외부 서비스 탓으로 단정하기 이르니 회복을 기다리기 전에 바뀐 코드가 이 외부 호출.*diff부터 확인해 줘/);
    expect(text).not.toContain("외부 서비스가 원인이면 코드 수정 없이 회복을 기다려도 돼");
  });
  it("확신 보통이면 회복 대기 문구를 그대로 둔다", () => {
    expect(tail(buildIssuePrompt(s2).text)).toContain("외부 서비스가 원인이면 코드 수정 없이 회복을 기다려도 돼");
  });
  // 검수 지적 2: 비동기 앱은 external_ms가 await 구간이라 CPU가 바쁘면 외부 호출 시간도 함께 부푼다.
  it("서버가 바쁘면(CPU 90%) 외부 비중이 커도 확신을 낮추고 서버 점검을 남긴다", () => {
    const flow = s2Flow.map(row => ({ ...row, process_cpu_pct: 90 }));
    const { diagnosis, text } = buildIssuePrompt({ ...s2, context: { ...s2.context!, flow_minutes: flow } });
    expect(diagnosis.type).toBe("external");
    expect(diagnosis.busy).toBe(true);
    expect(diagnosis.confidence).toBe("낮음");
    expect(diagnosis.reasons.join(" ")).toContain("다만 사건 중 서버가 바빴어요(CPU 최대 90%). CPU 포화·처리 대기로 외부 호출 시간이 함께 늘었을 수 있어요.");
    expect(diagnosis.reasons.length).toBeLessThanOrEqual(3);
    expect(text).not.toContain("서버에 접속해서 확인할 필요는 없어");
    expect(text).toContain("top -b -n1, vmstat 1 5, free -m");
    expect(tail(text)).toMatch(/판단 순서: .*회복을 기다리기 전에 사건 시각의 서버 CPU·처리 대기/);
    expect(text).not.toContain("외부 서비스가 원인이면 코드 수정 없이 회복을 기다려도 돼");
  });
  it("CPU 85% 이상이 두 번 이상 측정됐어도 같은 방식으로 서버 점검을 남긴다", () => {
    const { diagnosis, text } = buildIssuePrompt({ ...s2, context: { ...s2.context!, cpu_high: true } });
    expect(diagnosis.type).toBe("external");
    expect(diagnosis.busy).toBe(true);
    expect(text).toContain("top -b -n1, vmstat 1 5, free -m");
  });
  it("CPU 포화(감지 분 97%)면 외부 비중이 커도 과부하 판단이 우선이고 회복 대기를 말하지 않는다", () => {
    const { diagnosis, text } = buildIssuePrompt({ ...s2, openingCpuPct: 97 });
    expect(diagnosis.type).toBe("resource");
    expect(diagnosis.overload).toBe(true);
    expect(text).not.toContain("서버에 접속해서 확인할 필요는 없어");
    expect(text).not.toContain("회복을 기다려도 돼");
  });
  it("새 버전이 사건 전에 이미 외부 호출을 느리게 했으면 배포 쪽 확신을 그대로 둔다", () => {
    const external = { ...s2External, version_usual_ms: 2400 };
    const { diagnosis } = buildIssuePrompt({ ...s2, context: { ...s2Context, external_share: external } });
    expect(diagnosis.type).not.toBe("external");
  });
  it.each([
    ["외부 호출이 응답의 일부뿐", { recent_share_pct: 30 }],
    ["외부 호출이 조금만 느려짐", { recent_ms: 60 }],
    ["외부 호출 한 번뿐", { recent_count: 1 }],
    // T132 전에는 { usual_share_pct: 90 }(3ms → 2,500ms)도 여기 있었다. 호출당 800배 느려진 그 경우는 이제 외부 지연이다(아래 2차 ②).
    ["평소 비중도 이미 높고 호출 시간은 2.5배만 늘어남", { usual_share_pct: 90, usual_ms: 1000, version_usual_ms: 1000 }],
    ["평소 기록 없음", { usual_ms: undefined, usual_share_pct: undefined, usual_count: undefined }],
  ])("외부 비중이 크게 늘었다고 볼 수 없으면 외부 지연으로 올리지 않는다 · %s", (_, change) => {
    const { diagnosis } = buildIssuePrompt({ ...s2, context: { ...s2Context, external_share: { ...s2External, ...change } } });
    expect(diagnosis.type).not.toBe("external");
  });
  it("외부 지연 조건이 맞으면 배포 직후 여러 기능이 함께 느려져도 외부 지연이 우선이다", () => {
    const { diagnosis } = buildIssuePrompt({ ...s2, related: s4.related, versionFirstSeen: at("01:10") });
    expect(diagnosis.type).toBe("external");
  });
});

// T132: 2026-12-14 T114 2차 ②. 평소에도 응답의 89%가 날씨 호출이라 100%가 돼도 비중은 11%p만 올랐다.
// 그래서 외부 규칙을 지나쳐, 27분 전 첫 기록된 1759fad(①″ 되돌리기) 때문에 '업데이트 후 고장'이 됐다.
const at14 = (kst: string) => new Date(Date.parse("2026-12-14T" + kst + ":00+09:00")).toISOString();
const b2Flow = (["17:15", "17:16", "17:17", "17:18", "17:19", "17:20"]).map((kst, n) => ({ minute_at: at14(kst), basis: "exact" as const,
  requests: 24 + (n % 2), process_cpu_pct: 1, in_flight: 1, process_mem_mb: 52, version: "1759fad",
  process_started_at: Date.parse(at14("16:47")) / 1000 }));
const b2External = { recent_ms: 2506, recent_count: 37, recent_share_pct: 100, usual_ms: 24, usual_count: 180,
  usual_share_pct: 89, version_usual_ms: 24, version_usual_count: 60 };
const b2Context: PromptContext = { slow_start: at14("17:15"), incident_start: at14("17:15"), usual_rpm: 29.4, incident_rpm: 25.1,
  server_errors: 0, client_errors: 0, flow_minutes: b2Flow, server_connected: true, rpm_fixed: true, external_share: b2External };
const b2: IssueInput = { feature: "메모에 날씨 붙이기", route: "/api/notes/:id/weather", method: "GET", kind: "slow",
  versions: ["1759fad", "b01151f"], openedVersion: "1759fad", hadPreviousVersion: true, versionFirstSeen: at14("16:48"),
  opened: new Date(Date.parse(at14("17:20")) + 6000).toISOString(), errors: [], related: [], openingRpm: 6.1, currentRpm: 5.8,
  total: 37, window: 10, p50: 2510, baseline: 4, worst: 2530, context: b2Context };

describe("T132 시험 ② 2차(평소에도 외부 호출이 대부분인 기능)", () => {
  it("평소 24ms·89% → 2,506ms·100%(37회)면 비중이 11%p만 올라도 호출 시간 배수로 외부 서비스 지연이다", () => {
    const { diagnosis, text } = buildIssuePrompt(b2);
    expect(diagnosis.type).toBe("external");
    expect(diagnosis.confidence).toBe("보통");
    expect(diagnosis.reasons.join(" ")).toContain("느려진 응답 시간의 100%가 외부 호출이에요(평소 89%). 외부 호출 1회 평균이 사건 5분 전까지 30분 24ms에서 2,506ms로 늘었어요(약 104배).");
    expect(diagnosis.reasons.join(" ")).toContain("새 버전은 사건 전에도 같은 외부 호출을 평소 속도(평균 24ms)로 처리했어요");
    expect(text).not.toContain("업데이트 후 고장");
  });
  it("전: 비중 상승(20%p)만 보던 규칙이면 30분 안 배포 규칙으로 '업데이트 후 고장'이 된다", () => {
    // 배수 조건이 맞지 않게(평소 호출도 1,200ms였다고) 바꾸면 비중 규칙만 남는다.
    const { diagnosis } = buildIssuePrompt({ ...b2, context: { ...b2Context,
      external_share: { ...b2External, usual_ms: 1200, version_usual_ms: 1200 } } });
    expect(diagnosis.type).toBe("release");
  });
  it.each([
    ["조금 늘어남(24ms → 60ms, 2.5배)", { recent_ms: 60, recent_share_pct: 92 }],
    ["몇 배만 늘어남(300ms → 900ms, 3배)", { usual_ms: 300, version_usual_ms: 300, recent_ms: 900, recent_share_pct: 95 }],
    ["배수는 크지만 늘어난 시간이 짧음(24ms → 480ms, +456ms)", { recent_ms: 480, recent_share_pct: 97 }],
    ["늘어난 시간은 길지만 4.9배(200ms → 980ms)", { usual_ms: 200, version_usual_ms: 200, recent_ms: 980, recent_share_pct: 96 }],
    ["외부 호출이 응답의 절반 미만", { recent_share_pct: 45 }],
    ["외부 호출 한 번뿐", { recent_count: 1 }],
  ])("오경보 막기: 호출 시간이 충분히 늘지 않았으면 외부 지연으로 올리지 않는다 · %s", (_, change) => {
    const { diagnosis } = buildIssuePrompt({ ...b2, context: { ...b2Context, external_share: { ...b2External, ...change } } });
    expect(diagnosis.type).not.toBe("external");
  });
  it("경계: 정확히 5배·+500ms(125ms → 625ms)면 외부 지연이다", () => {
    const external = { ...b2External, usual_ms: 125, version_usual_ms: 125, recent_ms: 625, recent_share_pct: 96 };
    expect(buildIssuePrompt({ ...b2, context: { ...b2Context, external_share: external } }).diagnosis.type).toBe("external");
  });
  it("새 버전이 사건 전에 이미 같은 호출을 느리게 했으면 배수만으로 외부 지연이라 하지 않는다", () => {
    const external = { ...b2External, version_usual_ms: 2400 };
    expect(buildIssuePrompt({ ...b2, context: { ...b2Context, external_share: external } }).diagnosis.type).not.toBe("external");
  });
});

describe("시험 ④ 메모리 누수", () => {
  it("측정 잡음(19:15 217.9MB, 19:21 19.3MB)이 있어도 같은 프로세스 메모리가 꾸준히 늘었으면 누수로 본다", () => {
    const memory = memoryGrowth(s4Flow);
    expect(memory?.steady).toBe(true);
    expect(memory?.line).toBe("앱 메모리가 꾸준히 늘고 있어요(19:14 239.1 MB → 19:20 334.6 MB). 19:21 19.3 MB는 같은 프로세스 값이 갑자기 절반 아래로 떨어져 측정 오류로 보고 뺐어요.");
  });
  it("후: 요약 줄에 메모리 증가를 쓰고 '배포 뒤 메모리 누수 의심'으로 판단한다", () => {
    const { diagnosis, text } = buildIssuePrompt(s4);
    expect(diagnosis.type).toBe("leak");
    expect(diagnosis.title).toBe("메모리 누수 의심으로 보여요");
    expect(diagnosis.confidence).toBe("높음");
    expect(text).toMatch(/^상태: 문제를 감지했어요 · 앱 메모리가 꾸준히 늘고 있어요\(19:14 239\.1 MB → 19:20 334\.6 MB\) · /m);
    expect(diagnosis.reasons.join(" ")).toContain("새 버전 fdb4f26 첫 기록 18:51 → 느려짐 19:15 KST(24분 뒤)");
    expect(diagnosis.reasons.length).toBeLessThanOrEqual(3);
    expect(text).toContain("메모리 누수 의심으로 보여요 · 확신: 높음");
    expect(text).not.toContain("종류 불명");
  });
  it("후: 코드 원인이라 서버 점검(top·vmstat·free) 지시를 빼고 누수 조사 순서를 쓴다", () => {
    const { text } = buildIssuePrompt(s4);
    expect(text).not.toMatch(/top -b|vmstat|free -m|클라우드 콘솔/);
    expect(tail(text)).toContain("서버에 접속해서 확인할 필요는 없어.");
    expect(tail(text)).toMatch(/판단 순서: .*요청마다 쌓이는/);
    // 판단 자체가 누수이므로 같은 뜻의 후보 줄을 다시 붙이지 않는다.
    expect(text).not.toContain("판단 후보: 메모리 누수 의심");
  });
  it("배포가 오래전이면 누수 판단의 확신은 보통이다", () => {
    const { diagnosis } = buildIssuePrompt({ ...s4, versionFirstSeen: at("17:00") });
    expect(diagnosis.type).toBe("leak");
    expect(diagnosis.confidence).toBe("보통");
  });
  it.each([
    ["GC 톱니(두 번 크게 줄고 다시 오름)", [300, 380, 310, 390, 305, 385, 310, 380]],
    ["GC 톱니(바닥이 그대로)", [300, 360, 420, 300, 360, 420, 300, 360]],
    ["평평한 잡음", [300, 310, 295, 305, 300, 312, 298, 306]],
  ])("정상 패턴은 누수가 아니다 · %s", (_, mems) => {
    const flow = s4Flow.map((row, i) => ({ ...row, process_mem_mb: mems[i] }));
    expect(memoryGrowth(flow)?.steady ?? false).toBe(false);
    expect(buildIssuePrompt({ ...s4, context: { ...s4.context!, flow_minutes: flow } }).diagnosis.type).not.toBe("leak");
  });
  // T94 수정2 결정: 요청 급증이어도 누수 후보는 남기고 "요청도 늘어서일 수 있음" 경고만 붙인다(누수를 놓치는 것보다 낫다).
  it("요청이 크게 늘며 메모리가 오르면 판단은 누수로 올리지 않되 후보 줄은 남기고 근거에 요청 증가 가능성을 쓴다", () => {
    const flow = s4Flow.map((row, i) => ({ ...row, requests: 20 + 25 * i }));
    const { diagnosis, text } = buildIssuePrompt({ ...s4, context: { ...s4.context!, flow_minutes: flow } });
    expect(diagnosis.type).not.toBe("leak");
    expect(text).toContain("(같은 구간에 요청도 늘어서일 수 있음)");
    expect(text).toContain("판단 후보: 메모리 누수 의심");
    expect(text).not.toContain("꾸준히 늘고 있어요");
  });
});

describe("배포 직후 시작(규칙 3)", () => {
  const noMemory = { ...s4.context!, flow_minutes: s4Flow.map(row => ({ ...row, process_mem_mb: undefined })) };
  it("시험 ④에서 메모리 열이 없어도 배포 30분 안·모든 기능 함께 느려짐·CPU 여유면 최근 배포 코드 쪽으로 판단한다", () => {
    const { diagnosis, text } = buildIssuePrompt({ ...s4, context: noMemory });
    expect(diagnosis.type).toBe("release");
    // 확신이 '보통'이라 제목도 '가능성 높음' 대신 '의심'으로 맞춘다.
    expect(diagnosis.title).toBe("새 버전 배포 뒤 여러 기능이 함께 느려짐 — 최근 배포 코드 원인 의심");
    expect(diagnosis.confidence).toBe("보통");
    expect(diagnosis.reasons.join(" ")).toContain("새 버전 fdb4f26 첫 기록 18:51 → 느려짐 19:15 KST(24분 뒤)");
    expect(text).not.toMatch(/top -b|vmstat|free -m/);
  });
  it.each([
    ["배포 31분 뒤", { versionFirstSeen: at("18:44") }, {}],
    ["다른 기능 하나만 같이 느려짐", { related: s4.related!.slice(0, 1) }, {}],
    ["CPU 90%", {}, { flow_minutes: noMemory.flow_minutes.map(row => ({ ...row, process_cpu_pct: 90 })) }],
    ["CPU·대기 측정 없음", {}, { flow_minutes: noMemory.flow_minutes.map(row => ({ ...row, process_cpu_pct: undefined })) }],
    ["앱 요청 3배 이상", {}, { incident_rpm: 80 }],
  ] as [string, Partial<IssueInput>, Partial<PromptContext>][])("조건이 빠지면 올리지 않는다 · %s", (_, input, ctx) => {
    const { diagnosis } = buildIssuePrompt({ ...s4, ...input, context: { ...noMemory, ...ctx } });
    expect(diagnosis.title).not.toContain("여러 기능이 함께 느려짐");
  });
});

// T105(PR #92)가 남기는 값: failure_rule='new_error', silence_basis='steady_heartbeat'. 값이 없으면 지금처럼 동작한다.
describe("T105 값 문구", () => {
  const failure: IssueInput = { ...s2, kind: "failure", total: 42, failures: 4, related: [], context: s2Context,
    versionFirstSeen: at("01:10") };
  it("새 오류 규칙으로 열린 실패는 상태 줄에 그 사실을 쓰고 코드 오류로 판단한다", () => {
    const { text, diagnosis } = buildIssuePrompt({ ...failure, newError: true });
    expect(text).toMatch(/^상태: .*이전 버전에 없던 같은 오류가 반복돼 실패 비율이 낮아도 열었어요/m);
    expect(diagnosis.type).toBe("code");
    expect(diagnosis.reasons.join(" ")).toContain("새 버전에서 이전 버전에 없던 오류가 반복됐어요.");
    expect(text).not.toMatch(/top -b|vmstat/);
  });
  it("값이 없으면 새 오류 문장이 없다", () => {
    expect(buildIssuePrompt(failure).text).not.toContain("이전 버전에 없던");
  });
  it("최근 계속 오던 서버 기록이 끊긴 새 앱 멈춤은 그 기준을 밝힌다", () => {
    const silent = { ...s2, kind: "silent" as const, lastReceived: at("12:34"), opened: at("12:45") };
    expect(buildIssuePrompt({ ...silent, steadyHeartbeat: true }).text).toContain("최근 계속 오던 서버 기록이 10분 이상 끊겼어요(같은 시간대의 지난 기록이 없어도 감지).");
    expect(buildIssuePrompt(silent).text).not.toContain("최근 계속 오던");
  });
  it("멈춤 화면 문구도 기준에 따라 나눈다", () => {
    expect(silentReason("steady_heartbeat")).toBe("최근 계속 오던 서버 기록이 10분 이상 도착하지 않았어요.");
    expect(silentReason(undefined)).toBe("평소 기록이 오던 시간에 10분 이상 앱 기록이 도착하지 않았어요.");
  });
});

describe("판단 순서 문구", () => {
  it("업데이트 후 고장은 테스트가 없을 때 같은 요청을 두 버전에서 재현하라고 쓴다", () => {
    const { text } = buildIssuePrompt({ ...s2, context: s2Context });
    expect(tail(text)).toContain("테스트가 없으면 같은 요청을 두 버전에서 재현해 비교해");
    expect(head(text)).not.toContain("판단 순서");
  });
});
