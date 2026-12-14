import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { AiReport } from "./AiReport";
import { groupNote, jobReason, jobReasonFallback } from "./ai-reasons";
import { aiReportState, type AiReportApi } from "./ai-report-api";

// T131: 같은 원인 문제 묶기(ai_report.group_incidents·group_lead_feature)와 닫힌 문제 건너뛰기(reason closed).
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const done = {
  status: "done", reason: null, repo: "team/app", files: [], injection_suspected: false,
  created_at: "2026-12-14T09:16:00Z", called_at: "2026-12-14T09:18:00Z", finished_at: "2026-12-14T09:19:00Z",
  payload_expires_at: null, group_incidents: ["lead", "inc-1", "inc-2"], group_lead_feature: "메모 추가",
  report: { summary: "요청마다 history에 쌓여 느려져요", cause: "c", evidence: [], confidence: "high", category: "fix",
    category_reason: "", next_check: "", model: "m", created_at: null },
};
function show(report: unknown, incident: string) {
  const api = { report: vi.fn(async () => aiReportState(report)), payload: vi.fn(async () => null) } as unknown as AiReportApi;
  return render(<MemoryRouter><AiReport api={api} app="app-1" incident={incident} /></MemoryRouter>);
}

it("closed has its own sentence that says no trial was used", () => {
  expect(jobReason("closed")).not.toBe(jobReasonFallback);
  expect(jobReason("closed")).toBe("문제가 닫혀 AI 조사를 멈췄어요. 무료 체험 횟수는 쓰지 않았어요.");
});

it("a joined incident shows the group line while the report is being made, in the present tense", async () => {
  show({ ...done, status: "calling", finished_at: null, report: null }, "inc-1");
  const note = await screen.findByLabelText("묶인 문제");
  expect(note.textContent).toContain("다른 문제(메모 추가 기능)를 기준으로 조사하고 있어요");
  expect(screen.getByRole("status").textContent).toContain("조사하는 중");
});

it("a joined incident keeps the group line when the shared investigation failed", async () => {
  show({ ...done, status: "failed", reason: "timeout", report: null }, "inc-1");
  expect((await screen.findByLabelText("묶인 문제")).textContent).toContain("다른 문제(메모 추가 기능)를 기준으로 조사했어요");
});

it.each(["queued", "collecting", "collected", "calling"])("a joined incident says it is being investigated while %s", async status => {
  show({ ...done, status, finished_at: null, report: null }, "inc-1");
  expect((await screen.findByLabelText("묶인 문제")).textContent).toContain("를 기준으로 조사하고 있어요");
});

it.each(["closed", "daily_cap", "stale"])("a skipped (%s) investigation shows no group line, for joined and lead incidents", async reason => {
  for (const incident of ["inc-1", "lead"]) {
    show({ ...done, status: "skipped", reason, finished_at: "2026-12-14T09:17:00Z", called_at: null, report: null }, incident);
    await screen.findByText(jobReason(reason));
    expect(screen.queryByLabelText("묶인 문제")).toBeNull();
    expect(document.body.textContent).not.toContain("조사하고 있어요");
    cleanup();
  }
});

it("a failed investigation uses the past tense, not the working one", async () => {
  show({ ...done, status: "failed", reason: "timeout", report: null }, "inc-1");
  const note = await screen.findByLabelText("묶인 문제");
  expect(note.textContent).not.toContain("조사하고 있어요");
});

it("parses the group from ai_report and drops values that are not ids", () => {
  const state = aiReportState({ ...done, group_incidents: ["a", 3, null, "b"], group_lead_feature: 7 });
  expect(state?.group_incidents).toEqual(["a", "b"]);
  expect(state?.group_lead_feature).toBeNull();
  expect(aiReportState({ ...done, group_incidents: undefined })?.group_incidents).toEqual([]);
});

it("a joined incident says which feature's incident the report is based on", async () => {
  show(done, "inc-1");
  const note = await screen.findByLabelText("묶인 문제");
  expect(note.textContent).toContain("다른 문제(메모 추가 기능)를 기준으로 조사했어요");
});

it("the lead incident says how many others share the report", async () => {
  show(done, "lead");
  expect((await screen.findByLabelText("묶인 문제")).textContent).toContain("다른 문제 2개");
});

it("a single incident shows no group line", async () => {
  show({ ...done, group_incidents: ["inc-1"] }, "inc-1");
  await screen.findByText("요청마다 history에 쌓여 느려져요");
  expect(screen.queryByLabelText("묶인 문제")).toBeNull();
  expect(groupNote("inc-1", undefined, null)).toBe("");
});
