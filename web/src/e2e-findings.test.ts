import { describe, expect, it } from "vitest";
import { buildIssuePrompt, memoryGrowth, type IssueInput } from "./issue-prompt";
import { copyPromptLabel } from "./incident-view";
import { notificationEvents, type PromptContext } from "./monitor-data";

// T153: 2026-12-21 전체 흐름 시험(T152, 앱 memo-trial-1221)에서 틀린 판단·요청문을 운영 기록 그대로 다시 만든다.
const context: PromptContext = { slow_start: null, usual_rpm: 44.33, incident_rpm: 45, server_errors: 0, client_errors: 0 };

describe("결함5: 새 버전과 같은 집계 구간에서 시작한 4xx 급증", () => {
  // surge_start는 5분 구간 시작(03:20:00Z)이고, 새 버전 0771559의 첫 기록은 그보다 2초 늦었다(프로세스 시작 03:20:02Z).
  const defect5: IssueInput = {
    feature: "메모 추가", route: "/api/notes", method: "POST", kind: "failure", opened: "2026-12-21T03:35:06Z",
    versions: ["0771559", "c4bbd68"], openedVersion: "0771559", hadPreviousVersion: true,
    versionFirstSeen: "2026-12-21T03:20:02.5Z", errors: [], related: [],
    clientSurge: true, clientBasis: "usual", clientStatus: 422, total: 335, failures: 182, window: 30,
    context: { ...context, incident_start: "2026-12-21T03:20:00Z" },
  };

  it("버킷보다 몇 초 늦은 첫 기록도 배포 직후로 보고 '새 버전 없음'을 쓰지 않는다", () => {
    const { diagnosis, text } = buildIssuePrompt(defect5);
    expect(diagnosis.type).toBe("client");
    expect(diagnosis.recentDeploy).toBe(true);
    expect(diagnosis.confidence).toBe("높음");
    expect(diagnosis.reasons).toContain("새 버전 0771559 첫 기록 12:20 → 문제 시작 12:20 KST(같은 5분 집계 구간).");
    expect(text).not.toContain("새 버전이 관측되지 않았어요");
    expect(text).not.toContain("새 버전은 관측되지 않았지만");
    expect(text).toContain("배포 직후 시작했으니");
  });
  it("숫자로만 된 짧은 커밋 해시(0771559)도 배포한 버전이다", () => {
    // 커밋 범위(git log)는 빌드 번호와 구분할 수 없어 쓰지 않는다. 배포 판단만 한다.
    expect(buildIssuePrompt({ ...defect5, versions: ["0771559", "1234567"], openedVersion: "0771559" }).diagnosis.recentDeploy).toBe(true);
  });
  it("구간 안이면 몇 분 늦은 첫 기록도 같은 구간이다", () => {
    const { diagnosis } = buildIssuePrompt({ ...defect5, versionFirstSeen: "2026-12-21T03:24:30Z" });
    expect(diagnosis.recentDeploy).toBe(true);
  });
  it("구간이 끝난 뒤에 처음 기록된 버전은 배포 직후가 아니다", () => {
    const { diagnosis, text } = buildIssuePrompt({ ...defect5, versionFirstSeen: "2026-12-21T03:25:01Z" });
    expect(diagnosis.recentDeploy).toBe(false);
    expect(text).toContain("새 버전은 관측되지 않았지만");
  });
  it("기록 시각 그대로인 시작(초 단위)보다 늦게 처음 기록된 버전은 배포 직후가 아니다", () => {
    const { diagnosis } = buildIssuePrompt({ ...defect5, versionFirstSeen: "2026-12-21T03:20:09Z",
      context: { ...context, incident_start: "2026-12-21T03:20:08.732Z" } });
    expect(diagnosis.recentDeploy).toBe(false);
  });
  it("빠른 규칙(최근 10분)으로 열린 사건은 근거와 감지 숫자에 10분을 쓴다", () => {
    const { diagnosis, text } = buildIssuePrompt({ ...defect5, window: 10, total: 12, failures: 12 });
    expect(diagnosis.reasons[0]).toBe("평소 4xx가 거의 없던 기능에서 새 버전의 최근 10분 요청 80% 이상이 4xx예요.");
    expect(text).toContain("감지 때 이 기능 최근 10분 12건");
  });
});

describe("결함4: 작은 앱의 메모리 누수", () => {
  const started = 1797820571; // 02:36:11Z, 새 버전 c4bbd68
  const mems = [61.1, 63.3, 65.6, 68.3, 70, 73, 75.5, 77.8];
  const flow = mems.map((mb, i) => ({
    minute_at: new Date(Date.parse("2026-12-21T02:45:00Z") + i * 60_000).toISOString(), basis: "exact" as const,
    requests: i ? 45 : 44, in_flight: 0, version: "c4bbd68", process_mem_mb: mb, process_cpu_pct: 0.3, process_started_at: started,
  }));
  const defect4: IssueInput = {
    feature: "메모 보기", route: "/api/notes/:note_id", method: "GET", kind: "slow", opened: "2026-12-21T02:50:06Z",
    versions: ["c4bbd68", "24aad04"], openedVersion: "c4bbd68", hadPreviousVersion: true,
    versionFirstSeen: "2026-12-21T02:36:20Z", errors: [], p50: 202, baseline: 0, total: 67, window: 10,
    related: [{ name: "메모 추가", kind: "slow", opening: null, worst: null }],
    context: { ...context, slow_start: "2026-12-21T02:45:00Z", flow_minutes: flow },
  };

  it("매분 늘어난 61.1 → 77.8MB(16.7MB, 27%)를 누수로 본다", () => {
    expect(memoryGrowth(flow)?.steady).toBe(true);
  });
  it("배포 직후이기도 하면 판단은 누수이고 메모리와 배포 시각을 함께 근거로 쓴다", () => {
    const { diagnosis, text } = buildIssuePrompt(defect4);
    expect(diagnosis.type).toBe("leak");
    expect(diagnosis.confidence).toBe("높음");
    expect(diagnosis.reasons).toContain("앱 메모리가 꾸준히 늘고 있어요(11:45 61.1 MB → 11:52 77.8 MB).");
    expect(diagnosis.reasons).toContain("새 버전 c4bbd68 첫 기록 11:36 → 느려짐 11:45 KST(9분 뒤).");
    expect(text).toContain("메모리 누수 의심으로 보여요");
  });
  it.each([
    ["여섯 번 미만", [61.1, 63.3, 65.6, 68.3, 77.8]],
    ["15% 미만", [300, 302, 304, 306, 308, 310, 312, 314]],
    ["한 번 크게 줄어듦(GC)", [61, 66, 71, 62, 67, 72, 76, 78]],
  ])("작은 증가 기준은 꾸준하고 충분할 때만 · %s", (_, values) => {
    const rows = flow.slice(0, values.length).map((row, i) => ({ ...row, process_mem_mb: values[i] }));
    expect(memoryGrowth(rows)?.steady ?? false).toBe(false);
  });
});

describe("작은 것", () => {
  it("같은 사건의 메일·푸시 알림은 한 줄로 묶고 채널 이름을 쓴다", () => {
    expect(notificationEvents([
      { event: "open", channel: "email", sent_at: "2026-12-21T03:35:09Z", ok: true },
      { event: "open", channel: "push", sent_at: "2026-12-21T03:35:10Z", ok: true },
      { event: "ai_report", channel: "push", sent_at: "2026-12-21T03:59:05Z", ok: true },
      { event: "resolved", channel: "email", sent_at: "2026-12-21T05:32:08Z", ok: true },
      { event: "resolved", channel: "push", sent_at: "2026-12-21T05:32:09Z", ok: false },
    ])).toEqual([
      { at: "2026-12-21T03:35:09Z", text: "알림 보냄(메일·푸시)" },
      { at: "2026-12-21T03:59:05Z", text: "AI 조사 결과 알림 보냄(푸시)" },
      { at: "2026-12-21T05:32:08Z", text: "해결 알림 보냄(메일)" },
    ]);
  });
  it("채널을 모르는 예전 기록은 이름 없이 한 번만 쓴다", () => {
    expect(notificationEvents([
      { event: "worse", sent_at: "2026-12-21T03:40:00Z", ok: true },
      { event: "worse", sent_at: "2026-12-21T03:40:01Z", ok: true },
    ])).toEqual([{ at: "2026-12-21T03:40:00Z", text: "더 나빠짐 · 알림 보냄" }]);
  });
  it("AI 조사가 없는 기록 끊김 문제의 복사 단추는 '요청문 복사'다", () => {
    expect(copyPromptLabel("silent")).toBe("요청문 복사");
    expect(copyPromptLabel("failure")).toBe("AI 조사 요청문 복사");
  });
});
