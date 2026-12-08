import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { GithubConnect } from "./GithubConnect";
import { GithubSetup } from "./GithubSetup";
import { clearGithubSession, githubCallbackPath, githubConnect, payloadRetentionDays, saveGithubCallback, takeGithubState, type GithubApi,
  type GithubConnection } from "./github-api";
import migration from "../../supabase/migrations/20261209000100_ai_stage_a.sql?raw";

afterEach(() => { cleanup(); vi.restoreAllMocks(); sessionStorage.clear(); });
beforeEach(() => sessionStorage.clear());

const installed: GithubConnection = {
  installations: [{ installation_id: 55, account: "team", type: "Organization", suspended: false }],
  repos: [{ installation_id: 55, repo_id: 9001, full_name: "team/app" }, { installation_id: 55, repo_id: 9002, full_name: "team/web" }],
  chosen: null,
};
function fakeApi(connection: GithubConnection, overrides: Partial<GithubApi> = {}): GithubApi {
  return {
    installUrl: vi.fn(async () => "https://github.com/apps/test/installations/new?state=x"),
    link: vi.fn(async () => ({ repos: 1 })),
    connection: vi.fn(async () => connection),
    choose: vi.fn(async () => undefined),
    setEnabled: vi.fn(async () => undefined),
    unlink: vi.fn(async () => undefined),
    usage: vi.fn(async () => ({ trial_limit: 3, trial_used: 1, trial_left: 2, today_used: 0, owner_daily_cap: 20 })),
    ...overrides,
  };
}

it("shows what the AI can see, cannot see and can do, matching the two read-only permissions", async () => {
  render(<GithubConnect app="app-1" api={fakeApi({ ...installed, installations: [], repos: [] })} />);
  const table = screen.getByRole("table", { name: "AI 원인 조사가 다루는 범위" });
  for (const row of ["AI가 볼 수 있는 것", "AI가 볼 수 없는 것", "AI가 할 수 있는 것"]) {
    expect(within(table).getByRole("rowheader", { name: row })).toBeTruthy();
  }
  expect(table.textContent).toContain("레포 하나");
  expect(table.textContent).toContain("코드 수정·커밋·PR·이슈 작성은 할 수 없어요");
  expect(screen.getByText("Contents 읽기 전용").closest("p")?.textContent).toContain("Metadata 읽기 전용");
  expect(screen.getByText(/사본만 14일 보관/)).toBeTruthy();
  expect(screen.getByText(/쉽앤핑 팀의 레포만/)).toBeTruthy();
  expect(await screen.findByRole("button", { name: "GitHub에 설치하기" })).toBeTruthy();
  expect(screen.getByText("Only select repositories")).toBeTruthy();
  expect(await screen.findByText("무료 체험 2회 남았어요(전체 3회).")).toBeTruthy();
});

it("chooses a repo by its numeric id only", async () => {
  const api = fakeApi(installed);
  render(<GithubConnect app="app-1" api={api} />);
  fireEvent.change(await screen.findByRole("combobox", { name: "레포" }), { target: { value: "9002" } });
  fireEvent.click(screen.getByRole("button", { name: "이 레포로 연결" }));
  await waitFor(() => expect(api.choose).toHaveBeenCalledWith("app-1", 9002));
});

it("pauses and disconnects a linked repo, erasing records by default after confirmation", async () => {
  const api = fakeApi({ ...installed, chosen: { repo_id: 9001, full_name: "team/app", enabled: true, linked_at: "2026-12-08T00:00:00Z" } });
  vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
  render(<GithubConnect app="app-1" api={api} />);
  fireEvent.click(await screen.findByRole("button", { name: "AI 조사 끄기" }));
  await waitFor(() => expect(api.setEnabled).toHaveBeenCalledWith("app-1", false));
  const disconnect = await screen.findByRole("button", { name: "연결 끊기" });
  expect(screen.getByText(/AI에게 보낸 내용과 AI 보고서는 지워져요/).textContent).toContain("문제 기록과 알림은 그대로 남아요");
  fireEvent.click(disconnect);
  expect(api.unlink).not.toHaveBeenCalled();
  fireEvent.click(disconnect);
  await waitFor(() => expect(api.unlink).toHaveBeenCalledWith("app-1", true));
  const guide = screen.getByRole("link", { name: /Installed GitHub Apps/ });
  expect(guide.getAttribute("href")).toBe("https://github.com/settings/installations");
});

it("shows the same payload retention as the database", () => {
  const db = /function private\.ai_payload_retention\(\)[^$]*\$\$\s*select interval '(\d+) days'/.exec(migration);
  expect(db?.[1]).toBe(String(payloadRetentionDays));
});

it("keeps a logged-out GitHub callback for ten minutes so login can resume it", () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
  saveGithubCallback("?code=abc&installation_id=55&state=s1&other=x");
  expect(githubCallbackPath()).toBe("/github/setup?code=abc&installation_id=55&state=s1");
  now.mockReturnValue(1_000_000 + 10 * 60_000 + 1);
  expect(githubCallbackPath()).toBeNull();
  saveGithubCallback("?state=s1");
  expect(githubCallbackPath()).toBeNull();
});

const signedIn = (id: string | null) => ({ auth: { getSession: async () => ({ data: { session: id ? { user: { id } } : null } }) } }) as never;

it("stores the install state per tab and accepts it only once", async () => {
  const api = githubConnect(signedIn("u1"), "https://worker.test", "ship-and-ping-ai");
  const url = new URL(await api.installUrl("app-1"));
  expect(url.origin + url.pathname).toBe("https://github.com/apps/ship-and-ping-ai/installations/new");
  const state = url.searchParams.get("state");
  expect(state).toMatch(/^[0-9a-f]{32}$/);
  expect(takeGithubState("wrong", "u1")).toBeNull();
  await api.installUrl("app-1");
  const fresh = JSON.parse(sessionStorage.getItem("ship-ping-github-state")!).state;
  expect(takeGithubState(fresh, "u1")).toBe("app-1");
  expect(takeGithubState(fresh, "u1")).toBeNull();
});

it("binds the install state to the Ship & Ping user who started it", async () => {
  const api = githubConnect(signedIn("u1"), "https://worker.test", "ship-and-ping-ai");
  const state = new URL(await api.installUrl("app-1")).searchParams.get("state");
  expect(JSON.parse(sessionStorage.getItem("ship-ping-github-state")!).user).toBe("u1");
  expect(takeGithubState(state, "u2")).toBeNull();
  expect(sessionStorage.getItem("ship-ping-github-state")).toBeNull();
  await expect(githubConnect(signedIn(null), "https://worker.test", "x").installUrl("app-1")).rejects.toThrow("login_required");
});

it("refuses a resumed callback when a different user logs in on the tab", async () => {
  const api = fakeApi(installed);
  sessionStorage.setItem("ship-ping-github-state", JSON.stringify({ state: "s1", app: "app-1", user: "u1" }));
  saveGithubCallback("?code=abc&installation_id=55&state=s1");
  setup(api, "?code=abc&installation_id=55&state=s1", "u2");
  expect((await screen.findByRole("alert")).textContent).toContain("연결 요청을 확인할 수 없어요");
  expect(api.link).not.toHaveBeenCalled();
  expect(githubCallbackPath()).toBeNull();
});

it("forgets the kept callback and install state on logout", () => {
  sessionStorage.setItem("ship-ping-github-state", JSON.stringify({ state: "s1", app: "app-1", user: "u1" }));
  saveGithubCallback("?code=abc&installation_id=55&state=s1");
  clearGithubSession();
  expect(sessionStorage.getItem("ship-ping-github-state")).toBeNull();
  expect(sessionStorage.getItem("ship-ping-github-callback")).toBeNull();
});

function Where() { const { pathname, search, hash } = useLocation(); return <output aria-label="where">{pathname + search + hash}</output>; }
function setup(api: GithubApi | undefined, query: string, user = "u1") {
  render(<MemoryRouter initialEntries={["/github/setup" + query]}>
    <Routes><Route path="*" element={<><GithubSetup api={api} user={user} /><Where /></>} /></Routes>
  </MemoryRouter>);
}

it("links the installation when the state matches, then returns to the app settings", async () => {
  const api = fakeApi(installed);
  sessionStorage.setItem("ship-ping-github-state", JSON.stringify({ state: "s1", app: "app-1", user: "u1" }));
  setup(api, "?code=abc&installation_id=55&setup_action=install&state=s1");
  await waitFor(() => expect(api.link).toHaveBeenCalledWith("abc", "55"));
  await waitFor(() => expect(screen.getByLabelText("where").textContent).toBe("/apps/app-1/settings#ai-github"));
});

it("clears a resumed callback once the setup page reads it", async () => {
  sessionStorage.setItem("ship-ping-github-state", JSON.stringify({ state: "s1", app: "app-1", user: "u1" }));
  saveGithubCallback("?code=abc&installation_id=55&state=s1");
  const api = fakeApi(installed);
  setup(api, "?code=abc&installation_id=55&state=s1");
  await waitFor(() => expect(api.link).toHaveBeenCalledWith("abc", "55"));
  expect(githubCallbackPath()).toBeNull();
});

it("refuses a callback whose state was not started in this tab", async () => {
  const api = fakeApi(installed);
  sessionStorage.setItem("ship-ping-github-state", JSON.stringify({ state: "s1", app: "app-1", user: "u1" }));
  setup(api, "?code=abc&installation_id=55&state=forged");
  expect((await screen.findByRole("alert")).textContent).toContain("연결 요청을 확인할 수 없어요");
  expect(api.link).not.toHaveBeenCalled();
  expect(screen.getByLabelText("where").textContent).toBe("/github/setup");
});

it("explains the free-tier allow list and other-account refusals", async () => {
  sessionStorage.setItem("ship-ping-github-state", JSON.stringify({ state: "s1", app: "app-1", user: "u1" }));
  setup(fakeApi(installed, { link: vi.fn(async () => { throw Error("not_allowed"); }) }), "?code=abc&installation_id=55&state=s1");
  expect((await screen.findByRole("alert")).textContent).toContain("쉽앤핑 팀의 레포만");
  cleanup();
  sessionStorage.setItem("ship-ping-github-state", JSON.stringify({ state: "s2", app: "app-1", user: "u1" }));
  setup(fakeApi(installed, { link: vi.fn(async () => { throw Error("other_account"); }) }), "?code=abc&installation_id=55&state=s2");
  expect((await screen.findByRole("alert")).textContent).toContain("다른 쉽앤핑 계정");
});
