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
      "분 단위 흐름 (KST, 앱 전체 요청 · CPU는 그 분의 서버 표본 · 대기는 응답 시간 중 처리 전 대기 비율 · 앱 메모리는 앱 프로세스 상주 메모리):",
      "시각 | 요청 | 시스템 CPU | 프로세스 CPU | steal | in_flight | 대기 | 앱 메모리",
      "10:49 | 약 20.2 (5분 평균) | - | - | - | - | - | -",
      "10:51 | 6,100 | 97% | 99% | 4% | 31 | 48% | -",
      "10:52 | 최소 5,600 | 99% | 100% | - | 40 | 54% | -",
      "10:53 | - | 98% | - | - | - | - | -",
    ]);
  });
  it("분 단위 기록이 없으면 없다고 쓴다", () => {
    expect(build({}, { flow_minutes: [] }).text).toContain("분 단위 흐름: 분 단위 기록 없음");
  });
});

// T94: 앱 메모리(process_mem_mb)는 문제를 열지 않고, 열린 문제의 요청문에 흐름과 누수 의심만 보탠다.
describe("앱 메모리 흐름", () => {
  const started = Date.parse("2026-11-30T01:30:00Z") / 1000;
  const rows = (mems: (number | undefined)[], extra: (i: number) => object = () => ({})) =>
    mems.map((mem, i) => minute("01:" + (49 + i), { system_cpu_pct: 40, version: "63de9fb", process_started_at: started,
      ...(mem == null ? {} : { process_mem_mb: mem }), ...extra(i) }));
  const table = (text: string) => text.slice(text.indexOf("시각 | 요청"), text.indexOf("이 기능 5xx")).trim().split("\n");
  const leak = "판단 후보: 메모리 누수 의심";

  it("앱 메모리를 MB로 흐름 표 마지막 열에 쓴다", () => {
    const text = build({}, { flow_minutes: rows([512.5, undefined]) }).text;
    expect(table(text)).toEqual([
      "시각 | 요청 | 시스템 CPU | 프로세스 CPU | steal | in_flight | 대기 | 앱 메모리",
      "10:49 | - | 40% | - | - | - | - | 512.5 MB",
      "10:50 | - | 40% | - | - | - | - | -",
    ]);
  });
  // T106: 요약 줄과 근거에 "꾸준히 늘고 있어요(… → …)"를 그대로 쓴다(시험 ④ AI 피드백).
  const steady = "앱 메모리가 꾸준히 늘고 있어요(10:49 300 MB → 10:53 460 MB)";
  it("같은 프로세스에서 네 번 이상 꾸준히 10%·20MB 이상 늘면 요약 줄·근거와 누수 의심을 쓴다", () => {
    const text = build({}, { flow_minutes: rows([300, 340, 380, 420, 460]) }).text;
    expect(text).toMatch(/^상태: .* · 앱 메모리가 꾸준히 늘고 있어요\(10:49 300 MB → 10:53 460 MB\)/m);
    expect(text).toMatch(/^근거: .*앱 메모리가 꾸준히 늘고 있어요\(10:49 300 MB → 10:53 460 MB\)\./m);
    expect(text).toContain(leak);
  });
  it("2% 이내 흔들림은 꾸준한 증가로 본다", () => {
    expect(build({}, { flow_minutes: rows([300, 330, 325, 360, 400]) }).text).toContain("앱 메모리가 꾸준히 늘고 있어요(10:49 300 MB → 10:53 400 MB).");
  });
  it("한 번 튄 측정값(이웃보다 9% 낮음)이 있어도 나머지가 꾸준히 늘면 누수로 본다", () => {
    // T106 전에는 [300,380,310,400,460]도 톱니로 봤지만, 시험 ④처럼 한 번 낮게 튄 뒤 앞 값을 넘어 계속 오르는 모양은 측정 잡음과 구분되지 않는다.
    for (const mems of [[300, 380, 310, 400, 460], [300, 340, 310, 380, 420, 460]]) expect(build({}, { flow_minutes: rows(mems) }).text).toContain(leak);
  });
  // 검수 nit 1 경계: 첫 표시 분이 GC 직전 봉우리(400)여도, 그 봉우리를 넘지 못하면 누수가 아니고
  // 봉우리를 60MB 넘어 계속 오르면 GC 톱니와 구분할 근거가 없어 누수로 본다(오경보 가능성은 PR 설명에 남김).
  it("첫 분이 GC 직전 봉우리인 경계: 봉우리를 넘지 못하면 누수가 아니다", () => {
    expect(build({}, { flow_minutes: rows([400, 300, 330, 360, 390, 395]) }).text).not.toContain("앱 메모리가 ");
  });
  it("첫 분이 GC 직전 봉우리인 경계: 봉우리를 넘어 계속 오르면 누수로 본다", () => {
    expect(build({}, { flow_minutes: rows([400, 300, 340, 380, 420, 460]) }).text).toContain("앱 메모리가 꾸준히 늘고 있어요(10:49 400 MB → 10:54 460 MB)");
  });
  it("느려짐·실패 요청문 모두 근거 줄에 쓰고, 과부하가 아니면 판단 자체를 메모리 누수 의심으로 한다", () => {
    const flow = rows([300, 340, 380, 420, 460]);
    for (const kind of ["slow", "failure"] as const) {
      // 처리 전 대기 54%는 서버가 바쁘다는 뜻이라 여기서는 뺀다.
      const { text, diagnosis } = build({ kind, saturation: false, openingCpuPct: 30, cpuPct: 30, queuePct: undefined, queueMs: undefined }, { flow_minutes: flow });
      expect(text).toMatch(/^근거: .*앱 메모리가 꾸준히 늘고 있어요\(10:49 300 MB → 10:53 460 MB\)\./m);
      expect(diagnosis.title).toBe("메모리 누수 의심으로 보여요");
      expect(text).not.toContain(leak);
    }
  });
  it("GC로 크게 줄었다 다시 오르는 톱니 모양, 작은 증가, 세 번 이하 측정은 누수로 보지 않는다", () => {
    for (const mems of [[300, 380, 310, 390, 305, 385], [300, 302, 304, 306, 308], [100, 104, 108, 112, 116], [300, 400, 460],
      [300, undefined, 380, undefined, 460]]) {
      const text = build({}, { flow_minutes: rows(mems) }).text;
      expect(text).not.toContain("앱 메모리가 ");
      expect(text).not.toContain(leak);
    }
  });
  it("앱 메모리 값이 없으면 열은 -이고 문장은 없다", () => {
    const text = build({}, { flow_minutes: rows([undefined, undefined, undefined, undefined]) }).text;
    expect(table(text).slice(1).every(row => row.endsWith("| -"))).toBe(true);
    expect(text).not.toContain("앱 메모리가 ");
    expect(text).not.toContain(leak);
  });
  it("같은 버전에서 프로세스 시작 시각이 바뀐 분을 앱 재시작으로 표시하고 재시작 전후를 이어 보지 않는다", () => {
    // 이어 보면 300 → 345로 꾸준히 늘지만, 재시작 전은 15MB뿐이고 재시작 뒤는 데우기 구간이다.
    const flow = rows([300, 305, 310, 315, 316, 330, 345], i => i >= 4 ? { process_started_at: started + 1380 } : {});
    const text = build({}, { flow_minutes: flow }).text;
    const lines = table(text);
    expect(lines[5]).toBe("10:53 | - | 40% | - | - | - | - | 316 MB ← 앱(프로세스) 다시 시작");
    expect(lines.filter(row => row.includes("← 앱(프로세스) 다시 시작"))).toHaveLength(1);
    expect(text).not.toContain("앱 메모리가 ");
    expect(text).not.toContain(leak);
  });
  it("새 버전으로 바뀌며 시작 시각이 바뀐 분은 재시작으로 표시하지 않는다", () => {
    const flow = rows([300, 340, 380, 420], i => i >= 2 ? { version: "bb7a086", process_started_at: started + 1200 } : {});
    expect(build({}, { flow_minutes: flow }).text).not.toContain("← 앱(프로세스) 다시 시작");
  });
  it("여러 프로세스가 번갈아 보낸 이전 시작 시각은 재시작이 아니다", () => {
    const flow = rows([300, 300, 300, 300], i => i % 2 ? { process_started_at: started - 600 } : {});
    expect(build({}, { flow_minutes: flow }).text).not.toContain("← 앱(프로세스) 다시 시작");
  });
  it("시작 뒤 5분 안의 데우기 구간은 누수 판단에서 뺀다", () => {
    const fresh = Date.parse("2026-11-30T01:48:00Z") / 1000;
    const flow = rows([100, 160, 220, 280, 340], () => ({ process_started_at: fresh }));
    expect(build({}, { flow_minutes: flow }).text).not.toContain(leak);
  });

  // 수정1: 과부하·트래픽 급증 때는 요청이 늘어 메모리가 오르는 것이 정상이라 누수 후보를 내지 않는다.
  // 수정2(재검수): 빼는 근거는 요청 수만 쓴다.
  // T106: 끝 구간까지 이어진 큰 요청 증가와 함께 오른 메모리는 판단(종류)을 누수로 올리지 않는다.
  // 후보 줄은 T94 수정2 결정대로 남기고 근거 줄에 경고만 붙인다(누수를 놓치는 것보다 낫다).
  it("같은 구간에 요청 수가 끝까지 크게 늘었으면 누수 후보는 남기고 요청이 늘어서일 수 있다고 붙인다", () => {
    const text = build({}, { flow_minutes: rows([300, 340, 380, 420, 460], i => ({ requests: 100 + 50 * i, basis: "exact" })) }).text;
    expect(text).toMatch(/^근거: .*앱 메모리가 10:49 300 MB → 10:53 460 MB로 늘었어요\(같은 구간에 요청도 늘어서일 수 있음\)\./m);
    expect(text).toContain(leak);
    expect(text).not.toContain("꾸준히 늘고 있어요");
  });
  it("처리 중 요청(in_flight)만 늘면 누수로 느려진 결과일 수 있어 경고를 붙이지 않는다", () => {
    const flow = rows([300, 340, 380, 420, 460], i => ({ requests: 100, basis: "exact", in_flight: 4 + 3 * i }));
    const text = build({}, { flow_minutes: flow }).text;
    expect(text).toContain(steady + ".");
    expect(text).not.toContain("요청도 늘어서일 수 있음");
    expect(text).toContain(leak);
  });
  it("요청이 적은 앱의 작은 흔들림(분당 2→4건)은 요청 증가로 보지 않는다", () => {
    const flow = rows([300, 340, 380, 420, 460], i => ({ requests: [2, 4, 2, 4, 3][i], basis: "exact", in_flight: [0, 2, 0, 2, 1][i] }));
    const text = build({}, { flow_minutes: flow }).text;
    expect(text).not.toContain("요청도 늘어서일 수 있음");
    expect(text).toContain(leak);
  });
  it("한 분만 튄 요청은 지속된 증가가 아니다", () => {
    const flow = rows([300, 340, 380, 420, 460], i => ({ requests: [100, 100, 400, 100, 100][i], basis: "exact" }));
    expect(build({}, { flow_minutes: flow }).text).not.toContain("요청도 늘어서일 수 있음");
  });
  it("응답 멈춤 요청문에도 근거 문장을 그대로 쓴다", () => {
    const text = build({ saturation: false, stall: { confidence: "high" } }, { flow_minutes: rows([300, 340, 380, 420, 460]) }).text;
    expect(text).toMatch(/^근거: 앱 메모리가 꾸준히 늘고 있어요\(10:49 300 MB → 10:53 460 MB\)\.$/m);
    expect(text).not.toContain("[object Object]");
  });
  it("요청 수·처리 중 요청이 비슷하면 그대로 누수 후보를 낸다", () => {
    const flow = rows([300, 340, 380, 420, 460], i => ({ requests: 100 + 5 * i, basis: "exact", in_flight: 3 + (i % 2) }));
    const text = build({}, { flow_minutes: flow }).text;
    expect(text).toContain(steady + ".");
    expect(text).toContain(leak);
  });

  // 수정2: gunicorn·cluster 형제 워커는 시작 시각이 몇 초씩 달라 표본이 번갈아 오면 시작 시각이 바뀐다.
  it("시작 시각이 조금씩 다른 형제 워커가 번갈아 보낸 표본은 재시작이 아니다", () => {
    const flow = rows([300, 310, 300, 310, 300, 310], i => ({ process_started_at: started + (i % 2 ? 7 : 0) }));
    expect(build({}, { flow_minutes: flow }).text).not.toContain("← 앱(프로세스) 다시 시작");
  });
  it("직전 분보다 뒤에 켜진 프로세스만 재시작으로 표시한다", () => {
    // 01:52 이후(01:52:30)에 켜진 프로세스가 01:53 표본을 보냈다. 형제 워커(+7초)는 그 뒤에도 재시작이 아니다.
    const restarted = Date.parse("2026-11-30T01:52:30Z") / 1000;
    const flow = rows([300, 310, 300, 310, 200, 310], i => ({ process_started_at: i === 4 ? restarted : started + (i % 2 ? 7 : 0) }));
    const lines = table(build({}, { flow_minutes: flow }).text);
    expect(lines.filter(row => row.includes("← 앱(프로세스) 다시 시작"))).toEqual(["10:53 | - | 40% | - | - | - | - | 200 MB ← 앱(프로세스) 다시 시작"]);
  });

  // 수정5: 기준 경계.
  it("데우기가 끝난 측정이 정확히 4번이면 누수로 본다", () => {
    expect(build({}, { flow_minutes: rows([300, 340, 380, 420]) }).text).toContain(leak);
  });
  it("20MB 이상 늘어도 10% 미만이면 누수로 보지 않는다", () => {
    const text = build({}, { flow_minutes: rows([1000, 1010, 1025, 1040, 1050]) }).text;
    expect(text).not.toContain("앱 메모리가 ");
    expect(text).not.toContain(leak);
  });
  it("시작 뒤 정확히 5분인 분부터 누수 판단에 넣는다", () => {
    // 01:45 시작 → 01:49(4분)는 빼고 01:50(5분)부터 4번 측정.
    const fresh = Date.parse("2026-11-30T01:45:00Z") / 1000;
    const flow = rows([100, 300, 340, 380, 420], () => ({ process_started_at: fresh }));
    const text = build({}, { flow_minutes: flow }).text;
    expect(text).toContain("앱 메모리가 꾸준히 늘고 있어요(10:50 300 MB → 10:53 420 MB).");
    expect(text).toContain(leak);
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
