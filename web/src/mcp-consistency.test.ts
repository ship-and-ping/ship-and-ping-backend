// T156: MCP get_incident·check_resolution이 웹 화면과 같은 값을 주는지(2026-12-22 memo-trial-1221 조회에서 어긋난 것).
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildIssuePrompt } from "./issue-prompt";
import { aiReport, serveMcp } from "../../worker/src/mcp.js";

const key = "sk_spai_" + "a".repeat(64);
const env = { SUPABASE_URL: "https://db.example.invalid", SUPABASE_SECRET_KEY: "placeholder", WEB_ORIGIN: "https://web.example.invalid" };

async function call(tool: string, data: Record<string, unknown>) {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ status: 200, data })));
  const response = await serveMcp(new Request("https://mcp.example.invalid/mcp", {
    method: "POST",
    headers: { Authorization: "Bearer " + key, Accept: "application/json, text/event-stream",
      "Content-Type": "application/json", "MCP-Protocol-Version": "2025-11-25" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: tool, arguments: { id: "cf26eb5f-7ebe-4e9b-80d8-cec793dca79e" } } }),
  }), env);
  const body = await response.json();
  return body.result.structuredContent.data;
}
afterEach(() => { vi.unstubAllGlobals(); });

const incident = {
  id: "cf26eb5f-7ebe-4e9b-80d8-cec793dca79e", kind: "slow", status: "resolved", feature: "메모 목록", route: "/memos",
  opened: "2026-12-21T10:05:06Z", closed: "2026-12-21T10:30:06Z", versions: ["227172a", "a35be3f"],
  opened_version: "a35be3f", resolved_version: "227172a", evidence: { p50: 2400, baseline_p50: 300 }, errors: [],
  mode: "first", related: [],
};
const report = {
  status: "done", reason: null, repo: "owner/memo-sample", injection_suspected: false, finished_at: "2026-12-21T10:09:00Z",
  files: [{ path: "app.py", ref: "a35be3f", blob: "b".repeat(40) }],
  report: { summary: "목록 조회에 sleep이 들어감", cause: "app.py에서 매 요청 2초를 기다린다‮", confidence: "high",
    category: "fix", category_unsure: false, category_reason: "코드 변경으로 생김", next_check: "sleep 줄 제거 후 측정",
    evidence: [{ file: "app.py", line_start: 40, line_end: 42, why: "time.sleep(2)" }], model: "m", created_at: "2026-12-21T10:09:00Z" },
};

describe("1) AI 원인 보고서", () => {
  it("get_incident가 웹과 같은 보고서를 AI가 쓴 글이라는 안내와 함께 준다", async () => {
    const data = await call("get_incident", { ...incident, ai_report: report });
    expect(data.ai_report).toMatchObject({ status: "done", confidence: "high", category: "fix", category_label: "코드 고장",
      summary: "목록 조회에 sleep이 들어감", next_check: "sleep 줄 제거 후 측정",
      evidence: [{ file: "app.py", line_start: 40, line_end: 42, why: "time.sleep(2)" }] });
    expect(data.ai_report.notice).toContain("AI가 쓴 글");
    expect(data.ai_report.notice).toContain("틀릴 수 있으니");
    // 웹 aiReportState처럼 방향 제어 문자를 지우고, 보낸 파일 목록은 내보내지 않는다.
    expect(data.ai_report.cause).toBe("app.py에서 매 요청 2초를 기다린다");
    expect(data.ai_report).not.toHaveProperty("files");
  });
  it("판단하지 못한 분류는 웹처럼 '판단 어려움'이다", () => {
    const unsure = aiReport({ ...report, report: { ...report.report, category: "change", category_unsure: true } });
    expect(unsure).toMatchObject({ category: "unknown", category_label: "판단 어려움" });
  });
  it("조사 중이면 상태만, 조사가 없으면 null, 예전 DB(키 없음)면 키를 만들지 않는다", async () => {
    expect(aiReport({ status: "calling" })).toEqual({ status: "calling", reason: null, repo: null, finished_at: null });
    expect((await call("get_incident", { ...incident, ai_report: null })).ai_report).toBeNull();
    expect(await call("get_incident", incident)).not.toHaveProperty("ai_report");
  });
});

describe("2) 해결된 문제의 요청문 버전", () => {
  it("문제 난 버전과 해결 버전으로 이름을 붙인다", async () => {
    const data = await call("get_incident", incident);
    expect(data.investigation_prompt).toContain("문제 난 버전: a35be3f / 해결 버전: 227172a");
    expect(data.investigation_prompt).not.toContain("앱 버전: 227172a");
    expect(data.resolved_version).toBe("227172a");
  });
  it("같은 버전으로 닫히면 같은 버전에서 회복이라고 쓴다", () => {
    const text = buildIssuePrompt({ feature: "앱 전체", route: "", errors: [], versions: ["253e4f8", "253e4f8"],
      closed: "2026-12-21T02:21:13Z", openedVersion: "253e4f8", resolvedVersion: "253e4f8" }).text;
    expect(text).toContain("문제 난 버전·해결 버전: 253e4f8 (같은 버전에서 회복)");
  });
  it("해결 버전 없이 닫히면 문제 난 버전과 그 전 버전을 쓴다", () => {
    const text = buildIssuePrompt({ feature: "메모", route: "", errors: [], versions: ["253e4f8", "838dae2"],
      closed: "2026-12-21T01:25:06Z", openedVersion: "253e4f8" }).text;
    expect(text).toContain("문제 난 버전: 253e4f8 / 이전 버전: 838dae2");
  });
  it("열린 문제는 전과 같이 앱 버전으로 쓴다", () => {
    const text = buildIssuePrompt({ feature: "메모", route: "", errors: [], versions: ["227172a", "a35be3f"],
      openedVersion: "a35be3f" }).text;
    expect(text).toContain("앱 버전: 227172a / 이전 버전: a35be3f");
  });
});

describe("3) 느림 문제의 오류 예시", () => {
  it("DB가 준 http_status로 요청문이 4xx를 웹처럼 거른다", async () => {
    const errors = [{ at: "2026-12-21T10:04:00Z", error_kind: "validation", message: null, http_status: 422 },
      { at: "2026-12-21T10:03:00Z", error_kind: "timeout", message: null }];
    const data = await call("get_incident", { ...incident, errors });
    expect(data.investigation_prompt).not.toContain("validation");
    expect(data.investigation_prompt).toContain("timeout");
  });
});

describe("4)·5) check_resolution", () => {
  it("DB가 준 해결 버전만 표시 형식으로 바꾸고 비어 있으면 그대로 둔다", async () => {
    expect((await call("check_resolution", { id: incident.id, status: "resolved", version: null, resolution: "recovered" })).version)
      .toBeNull();
    expect((await call("check_resolution", { id: incident.id, status: "resolved", version: "227172a", resolution: "new_version" })).version)
      .toBe("227172a");
  });
});
