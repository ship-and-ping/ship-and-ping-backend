import { describe, expect, it } from "vitest";
// T130: AI 조사 실행기(Worker)가 만드는 요청문을 진짜 함수로 시험한다. Worker의 node 시험은 이 함수를 가짜로 바꾼다.
import { issuePrompt, monitorFrom } from "../../worker/src/investigate/issue.js";
import { buildIssuePrompt } from "./issue-prompt";
import { issueContext } from "./incident-view";
import type { FlowMinute, Monitor } from "./monitor-data";
// 응답 모양 계약은 pgTAP 파일 한 곳에 있고, pgTAP은 실제 DB 응답을, 이 시험은 아래 픽스처를 같은 목록과 맞댄다.
import runnerSql from "../../supabase/tests/ai_runner_prompt.sql?raw";
import monitorSource from "./monitor-data.ts?raw";

// 운영 첫 시험(2026-12-14)에서 AI 요청문 판단이 '종류 불명 · 확신 낮음'이었다. 실행기가 MCP용 ai_incident 값만 써서
// 외부 호출 비중·메모리 흐름·새 오류·배포 비교가 빠졌기 때문이다. 아래 데이터는 DB ai_runner_prompt(job) 응답 모양이고
// 값은 exception-trials.test.ts의 시험 ②(외부 지연)·④(메모리 누수)와 같다.
const at = (kst: string) => new Date(Date.parse("2026-12-05T" + kst + ":00+09:00")).toISOString();
const flowRow = (kst: string, rest: Omit<FlowMinute, "minute_at">): FlowMinute => ({ minute_at: at(kst), basis: "exact", ...rest });
const incident = (rest: Record<string, unknown>) => ({ status: "open", closed_at: null, resolved_version: null, metric_worst: null,
  notifications: [], ...rest });
const feature = (id: string, name: string, route: string) =>
  ({ id, name, route, method: "GET", slow_threshold_ms: 5000, baselines: null, kind: "auto" });
// ai_runner_prompt의 features는 이웃 문제 이름을 고를 id·name만 준다.
const names = (...rows: { id: string; name: string }[]) => rows.map(({ id, name }) => ({ id, name }));
const unverified = { version: null, consecutive_successes: 0, latest_duration_ms: null, latest_success: null };
const versions = (...rows: [string, string][]) =>
  rows.map(([version, kst]) => ({ version, first_seen_at: at(kst), last_seen_at: at("23:59") }));

const weather = feature("f-weather", "메모에 날씨 붙이기", "/api/notes/:id/weather");
const s2Flow = ([["01:18", 26, 30.1], ["01:19", 22, 30.3], ["01:20", 23, 30.6], ["01:21", 23, 34.3], ["01:22", 23, 34.1],
  ["01:23", 22, 28.9], ["01:24", 23, 34.7], ["01:25", 23, 34]] as const)
  .map(([kst, requests, mem]) => flowRow(kst, { requests, process_cpu_pct: 0, in_flight: 0, process_mem_mb: mem,
    version: "8f63fb0", process_started_at: Date.parse(at("01:02")) / 1000 }));
const externalShare = { recent_ms: 2500, recent_count: 52, recent_share_pct: 99, usual_ms: 3, usual_count: 180,
  usual_share_pct: 40, version_usual_ms: 3, version_usual_count: 110 };
const s2Incident = incident({ id: "i-s2", feature_id: weather.id, kind: "slow", opened_version: "8f63fb0",
  opened_at: new Date(Date.parse(at("01:23")) + 5000).toISOString(),
  metric_at_open: { total: 52, window: 10, p50: 1260, baseline_p50: 10 }, metric_worst: { p50: 2520 },
  notifications: [{ event: "open", sent_at: at("01:24"), ok: true, channel: "push" }] });
const s2 = {
  now: at("01:30"), incident: s2Incident, feature: weather, features: names(weather), incidents: [s2Incident],
  versions: versions(["8f63fb0", "01:03"], ["fbf6fbe", "00:40"]), samples: [], step: null, server_context: null,
  verification: { ...unverified, opening_rpm: 7.2, current_rpm: 5.6 },
  prompt_context: { slow_start: at("01:20"), incident_start: at("01:20"), usual_rpm: 29.18, incident_rpm: 22.63,
    server_errors: 0, client_errors: 0, flow_minutes: s2Flow, server_connected: true, rpm_fixed: true, external_share: externalShare },
};

const view = feature("f-view", "메모 보기", "/api/notes/:id");
const s4Mem = [["19:14", 24, 239.1, 2.1], ["19:15", 23, 217.9, 2.2], ["19:16", 22, 251.3, 2.3], ["19:17", 23, 283.4, 2.4],
  ["19:18", 22, 304.6, 2.5], ["19:19", 21, 315.6, 2.6], ["19:20", 22, 334.6, 2.7], ["19:21", 21, 19.3, 2.8]] as const;
const s4Flow = s4Mem.map(([kst, requests, mem, cpu]) => flowRow(kst, { requests, process_cpu_pct: cpu, in_flight: 0,
  process_mem_mb: mem, version: "fdb4f26", process_started_at: Date.parse(at("18:50")) / 1000 }));
const s4Incident = incident({ id: "i-s4", feature_id: view.id, kind: "slow", opened_version: "fdb4f26",
  opened_at: new Date(Date.parse(at("19:19")) + 6000).toISOString(),
  metric_at_open: { total: 52, window: 10, p50: 510, baseline_p50: 4 }, metric_worst: { p50: 2380 } });
const peers = [["f-list", "메모 목록 보기", 30, 540, 2410], ["f-weather", "메모에 날씨 붙이기", 10, 530, 2410],
  ["f-add", "메모 추가", 4, 500, 2390]] as const;
const s4 = {
  now: at("19:30"), incident: s4Incident, feature: view,
  features: names(view, ...peers.map(([id, name]) => ({ id, name }))),
  incidents: [s4Incident, ...peers.map(([id, , base, p50, worst], n) => incident({ id: "peer-" + n, feature_id: id, kind: "slow",
    opened_version: "fdb4f26", opened_at: at("19:1" + (6 + n)), metric_at_open: { baseline_p50: base, p50 }, metric_worst: { p50: worst } }))],
  versions: versions(["fdb4f26", "18:51"], ["8f63fb0", "01:03"]), samples: [], step: null, server_context: null,
  verification: { ...unverified, opening_rpm: 6.3, current_rpm: 3.5 },
  prompt_context: { slow_start: at("19:15"), incident_start: at("19:15"), usual_rpm: 23.11, incident_rpm: 17.29, server_errors: 0,
    client_errors: 0, related_server_errors: 0, flow_minutes: s4Flow, server_connected: true, rpm_fixed: true },
};

const save = feature("f-save", "메모 저장", "/api/notes");
const newErrorIncident = incident({ id: "i-new", feature_id: save.id, kind: "failure", opened_version: "c0ffee1",
  opened_at: at("10:20"), metric_at_open: { total: 40, failures: 3, failure_rule: "new_error" } });
const newError = {
  now: at("10:30"), incident: newErrorIncident, feature: save, features: names(save), incidents: [newErrorIncident],
  versions: versions(["c0ffee1", "10:05"], ["abc1234", "09:00"]), step: null, server_context: null,
  samples: [{ at: at("10:19"), error_kind: "server", message: "IndexError", http_status: 500 }],
  verification: unverified,
  prompt_context: { slow_start: null, incident_start: at("10:18"), usual_rpm: 4, incident_rpm: 4, server_errors: 3, client_errors: 0,
    flow_minutes: [], server_connected: true, rpm_fixed: true },
};

// T89 검수: metric_at_open.failure_rule='client_error_surge'가 issueContext에서 clientSurge로 이어지는지(웹·AI 조사 공통 경로).
const todo = feature("f-todo", "할 일 열기", "/data/todos/{id}.json");
const surgeIncident = incident({ id: "i-4xx", feature_id: todo.id, kind: "failure", opened_version: "d00d123",
  opened_at: at("11:20"), metric_at_open: { total: 12, failures: 11, failure_rule: "client_error_surge",
    client_error_basis: "usual", http_status: 404 } });
const clientSurge = {
  now: at("11:30"), incident: surgeIncident, feature: todo, features: names(todo), incidents: [surgeIncident],
  versions: versions(["d00d123", "11:10"], ["abc1234", "09:00"]), step: null, server_context: null, samples: [],
  verification: unverified,
  prompt_context: { slow_start: null, incident_start: at("11:18"), usual_rpm: 2, incident_rpm: 2, server_errors: 0, client_errors: 11,
    flow_minutes: [], server_connected: false, rpm_fixed: true },
};
// T150 검수: 브라우저 앱(server_connected false)에서 이 기능만 요청이 늘었을 때의 트래픽 문장이 실행기에서도 같게 나오는지.
const clientSurgeTraffic = { ...clientSurge,
  prompt_context: { ...clientSurge.prompt_context, single_feature_spike: true, client_spike: true } };

type Shape ={ exact: Record<string, string[]>; includes: Record<string, string[]> };
const shape = JSON.parse(runnerSql.split("$shape$")[1]) as Shape;
/** pgTAP pg_temp.objects_at과 같은 경로 읽기: a.b[]의 []는 배열의 각 원소다. */
function objectsAt(doc: unknown, path: string): Record<string, unknown>[] {
  let current: unknown[] = [doc];
  for (const part of path ? path.split(".") : []) {
    current = current.flatMap(item => {
      const value = (item as Record<string, unknown>)?.[part.replace(/\[\]$/, "")];
      return part.endsWith("[]") ? (Array.isArray(value) ? value : []) : [value];
    });
  }
  return current.filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null && !Array.isArray(item));
}

describe("T130 ai_runner_prompt 응답 모양 계약", () => {
  it("pgTAP 파일에 계약 블록이 있고 경로가 비어 있지 않다", () => {
    expect(Object.keys(shape.exact)).toContain("incident.notifications[]");
    expect(shape.exact["feature"]).toEqual(expect.arrayContaining(["method", "route"]));
    expect(shape.exact["samples[]"]).toEqual(["at", "error_kind", "http_status", "message"]);
    expect(shape.exact["versions[]"]).toContain("first_seen_at");
  });

  it.each([["s2", s2], ["s4", s4], ["newError", newError]] as const)("픽스처 %s가 DB 응답과 같은 키를 갖는다", (_, data) => {
    for (const [path, keys] of Object.entries(shape.exact)) {
      const objects = objectsAt(data, path);
      // 외부 지연(s2)만 알림이 있다. 나머지 경로는 픽스처마다 실제로 있어야 키를 맞댈 수 있다.
      if (path !== "incident.notifications[]" && path !== "samples[]") expect(objects.length, path).toBeGreaterThan(0);
      for (const item of objects) expect(Object.keys(item).sort(), path).toEqual([...keys].sort());
    }
    for (const [path, keys] of Object.entries(shape.includes)) {
      expect(Object.keys(objectsAt(data, path)[0] ?? {}), path).toEqual(expect.arrayContaining(keys));
    }
  });

  it("loadMonitor가 읽는 열과 같다(대시보드 쪽 근원)", () => {
    // monitor-data.ts의 .from(표).select("열,...") 문자열. 괄호는 묶어 읽는 하위 표다.
    const columns = (table: string) => {
      const match = monitorSource.match(new RegExp(`from\\("${table}"\\)\\s*\\.select\\(\\s*"([^"]+)"`));
      const out: Record<string, string[] | null> = {};
      for (const [, name, inner] of (match?.[1] ?? "").matchAll(/([a-z_]+)(?:\(([^)]*)\))?/g)) out[name] = inner?.split(",") ?? null;
      return out;
    };
    const incidents = columns("incidents");
    expect(Object.keys(incidents).sort()).toEqual([...shape.exact["incident"]].sort());
    expect(Object.keys(incidents).sort()).toEqual([...shape.exact["incidents[]"]].sort());
    expect(incidents.notifications?.sort()).toEqual([...shape.exact["incident.notifications[]"]].sort());
    expect(Object.keys(columns("app_versions")).sort()).toEqual([...shape.exact["versions[]"]].sort());
    expect(Object.keys(columns("error_samples")).sort()).toEqual([...shape.exact["samples[]"]].sort());
    // 대시보드는 숨김 여부(hidden)도 읽지만 요청문은 쓰지 않는다. 나머지 기능 칸은 모두 같다.
    expect(Object.keys(columns("features"))).toEqual(expect.arrayContaining(shape.exact["feature"]));
  });

  it("알림·오류 예시 경로도 픽스처 하나 이상에서 맞댄다", () => {
    expect(objectsAt(s2, "incident.notifications[]")).toHaveLength(1);
    expect(objectsAt(newError, "samples[]")).toHaveLength(1);
  });
});

describe("T130 AI 조사 실행기 요청문", () => {
  it("대시보드 loadMonitor 모양으로 만든 요청문과 글자 하나까지 같다", () => {
    for (const data of [s2, s4, newError, clientSurge, clientSurgeTraffic]) {
      // 대시보드가 같은 문제를 열 때 갖는 값(loadMonitor 반환값에서 issueContext가 읽는 칸)
      const dashboard = { name: "앱", features: data.features, incidents: data.incidents, versions: data.versions,
        promptContext: data.prompt_context, serverContext: undefined, verification: data.verification, stats: [],
        samples: data.samples, errorKinds: [], step: undefined, now: Date.parse(data.now) } as unknown as Monitor;
      const expected = buildIssuePrompt(issueContext(dashboard, data.feature as never, data.incident as never).input).text;
      expect(issuePrompt(data)).toBe(expected);
    }
  });

  it("외부 호출 비중(T106)을 근거로 외부 서비스 지연을 판단하고 배포 비교 범위를 쓴다", () => {
    const text = issuePrompt(s2);
    expect(text).toContain("외부 서비스 지연으로 보여요 · 확신: 보통");
    expect(text).toContain("이 기능 외부 호출 1회 시간(연결 코드가 잰 external_ms, 전체 응답 시간이 아님): 사건 5분 전까지 30분 호출당 평균 3ms · 응답 시간의 40% → 사건 중 평균 2,500ms · 응답 시간의 99% (외부 호출 52회)");
    expect(text).toContain("git log --oneline fbf6fbe..8f63fb0");
    expect(text).not.toContain("종류 불명");
  });

  it("고치기 전처럼 대시보드 문맥(prompt_context)이 없으면 외부 호출 근거가 빠진다 — 운영 첫 시험의 원인", () => {
    const text = issuePrompt({ ...s2, prompt_context: null });
    expect(text).not.toContain("외부 호출 1회 시간(연결 코드가 잰 external_ms");
    expect(text).not.toContain("외부 서비스 지연으로 보여요");
  });

  it("메모리 흐름(flow_minutes)으로 메모리 누수 의심을 판단한다", () => {
    const text = issuePrompt(s4);
    expect(text).toContain("앱 메모리가 꾸준히 늘고 있어요(19:14 239.1 MB → 19:20 334.6 MB)");
    expect(text).toContain("메모리 누수 의심으로 보여요 · 확신: 높음");
  });

  it("새 오류로 열린 실패(T105)는 그 근거와 오류 이름을 쓴다", () => {
    const text = issuePrompt(newError);
    expect(text).toContain("새 버전에서 이전 버전에 없던 같은 오류가 반복돼 실패 비율이 낮아도 열었어요");
    expect(text).toContain("IndexError");
    expect(text).toContain("abc1234..c0ffee1");
  });

  it("4xx 급증으로 열린 실패(T88)는 failure_rule에서 바뀐 경로·파일 판단과 브라우저 확인으로 이어진다", () => {
    const text = issuePrompt(clientSurge);
    expect(text).toContain("바뀐 경로·파일 문제로 보여요 · 확신: 높음");
    expect(text).toContain("4xx 응답 비율이 이 기능의 평소 비율보다 크게 늘어 요청의 절반 이상이 됐어요.");
    expect(text).toContain("요청: 위 기능이 왜 평소와 달리 4xx 응답을 많이 돌려주는지");
    expect(text).not.toContain("종류 불명");
    const plain = issuePrompt({ ...clientSurge, incident: { ...surgeIncident, metric_at_open: { total: 12, failures: 11 } } });
    expect(plain).not.toContain("바뀐 경로·파일 문제로");
  });

  it("브라우저 앱에서 이 기능만 요청이 늘었으면 실행기 요청문도 앱 로그 대신 네트워크 탭과 API·호스팅 기록을 가리킨다(T150)", () => {
    const text = issuePrompt(clientSurgeTraffic);
    expect(text).toContain("판단 후보: 비정상 트래픽 — 이 기능만 요청이 3배 이상 늘었어.");
    expect(text).toContain("브라우저 개발자 도구의 네트워크 탭에서 한 화면이 같은 요청을 되풀이하는지 확인해.");
    expect(text).toContain("이 앱이 부르는 API·호스팅 쪽 요청 기록에서 확인해.");
    expect(text).not.toContain("앱 로그에서 한두 출처에 몰렸는지");
    expect(issuePrompt(clientSurge)).not.toContain("판단 후보: 비정상 트래픽");
  });

  // T150(T89 검수 낮음): metric_at_open.http_status가 issueContext에서 clientStatus로 이어져야 400·422를 요청 검사 문제로 가른다.
  it("4xx 급증의 대표 상태 코드(http_status)가 issueContext의 clientStatus로 이어진다", () => {
    const withStatus = (http_status: number | null) => {
      const opened = { ...surgeIncident, metric_at_open: { total: 12, failures: 11, failure_rule: "client_error_surge",
        client_error_basis: "usual", http_status } };
      const dashboard = { name: "앱", features: clientSurge.features, incidents: [opened], versions: clientSurge.versions,
        promptContext: clientSurge.prompt_context, serverContext: undefined, verification: clientSurge.verification, stats: [],
        samples: [], errorKinds: [], step: undefined, now: Date.parse(clientSurge.now) } as unknown as Monitor;
      return { input: issueContext(dashboard, todo as never, opened as never).input, text: issuePrompt({ ...clientSurge, incident: opened }) };
    };
    const shape = withStatus(422);
    expect(shape.input.clientStatus).toBe(422);
    expect(shape.text).toContain("가장 많이 돌려준 상태 코드: HTTP 422.");
    expect(shape.text).toContain("바뀐 요청 형식·검사 문제로 보여요");
    expect(withStatus(404).input.clientStatus).toBe(404);
    expect(withStatus(404).text).toContain("바뀐 경로·파일 문제로 보여요");
    const none = withStatus(null);
    expect(none.input.clientStatus).toBeNull();
    expect(none.text).not.toContain("가장 많이 돌려준 상태 코드");
  });

  it("기록 끊김은 기능 없이 앱 전체 요청문을 만들고, 모르는 응답이면 빈 글이다", () => {
    const silent = incident({ id: "i-silent", feature_id: null, kind: "silent", opened_version: "c0ffee1", opened_at: at("10:20"),
      metric_at_open: { last_received: at("10:00") } });
    expect(issuePrompt({ ...newError, incident: silent, feature: null, samples: [] })).toContain("살아 있음");
    expect(issuePrompt(null)).toBe("");
    expect(issuePrompt({ incident: { ...newErrorIncident }, feature: null })).toBe("");
  });

  it("DB 응답의 now를 기준 시각으로 쓰고 빠진 목록은 빈 목록으로 본다", () => {
    const monitor = monitorFrom({ now: s2.now });
    expect(monitor.now).toBe(Date.parse(s2.now));
    expect(monitor.incidents).toEqual([]);
    expect(monitor.versions).toEqual([]);
  });
});
