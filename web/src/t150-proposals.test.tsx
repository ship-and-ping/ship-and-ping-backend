// T150: T148 제안 P1과 T149 제안 P4(다시 로그인)의 회귀 시험. 문구·CSS 규칙(P4·P5)은 ../t150-proposals-css.test.ts.
// P2(앱 모드 등록 순서)는 app-shell.test.tsx, 다시 로그인 흐름은 routes.test.tsx·app-shell.test.tsx에도 있다.
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { App } from "./App";
import type { Gateway } from "./data";
import { returnPath } from "./login-requests";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const at = (minutes: number) => new Date(Date.now() - minutes * 60000).toISOString();
function gateway(change: Partial<Record<string, unknown>> = {}) {
  const app = { id: "a", name: "모임모아", first_record_at: at(600), created_at: at(900), issues: 0, last: at(1) };
  return {
    session: vi.fn(async () => "member"), listen: () => () => {}, logout: vi.fn(async () => {}),
    firstVisit: vi.fn(async () => false), apps: vi.fn(async () => [app]),
    settings: vi.fn(async () => ({ email: false, channel: null, connected: false, broken: false })),
    devices: vi.fn(async () => []),
    ...change,
  } as unknown as Gateway;
}
const offline = () => Promise.reject(new TypeError("Failed to fetch"));

it.each([
  ["/apps/a/settings", "앱 설정을 불러오지 못했어요", { snapshot: vi.fn(offline), appKeys: vi.fn(async () => []) }, "다시 불러오기"],
  ["/account", "계정 정보를 불러오지 못했어요", { account: vi.fn(offline) }, "다시 불러오기"],
  ["/apps/a/notifications", "알림 설정을 불러오지 못했어요", { settings: vi.fn(offline) }, "다시 불러오기"],
  ["/apps/notifications", "앱 목록을 불러오지 못했어요", { apps: vi.fn(offline) }, "앱 목록 다시 불러오기"],
])("P1: %s 불러오기 실패는 공통 오류 부품(아이콘·제목·할 일 문장·다시 불러오기)으로 보인다", async (path, title, change, retry) => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const api = gateway(change);
  render(<MemoryRouter initialEntries={[path]}><App api={api} ingest="https://ingest.example.invalid" /></MemoryRouter>);
  const alert = await screen.findByRole("alert");
  expect(alert.classList.contains("sp-error")).toBe(true);
  expect(alert.querySelector(".sp-empty-icon")).not.toBeNull();
  // 페이지 제목(h1)이 이미 있어 오류 제목은 h2. 제목이 둘이 되지 않는다.
  expect(within(alert).getByRole("heading", { level: 2, name: title })).toBeTruthy();
  expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  // 무엇이 잘못됐고 어떻게 하면 되는지(net.ts failureText).
  expect(alert.textContent).toContain("연결을 확인한 뒤 다시 시도해 주세요.");
  fireEvent.click(within(alert).getByRole("button", { name: retry }));
  await waitFor(() => expect(screen.queryByRole("heading", { level: 2, name: title })).toBeNull());
});

it("P1: 내 계정이 로그인 만료로 실패하면 공통 오류 부품에 '다시 로그인'이 함께 나온다", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  sessionStorage.clear();
  const api = gateway({ account: vi.fn(async () => { throw { status: 401, code: "PGRST303", message: "JWT expired" }; }) });
  render(<MemoryRouter initialEntries={["/account"]}><App api={api} ingest="https://ingest.example.invalid" /></MemoryRouter>);
  const alert = within(await screen.findByRole("alert"));
  fireEvent.click(alert.getByRole("button", { name: "다시 로그인" }));
  await waitFor(() => expect(api.logout).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(sessionStorage.getItem("ship-ping-login-return")).toBe("/account"));
  expect(await screen.findByText("로그인이 만료됐어요. 다시 로그인하면 보던 화면으로 돌아가요.")).toBeTruthy();
  sessionStorage.clear();
});

it("다시 로그인 뒤 돌아올 주소는 회원 화면 경로만 받는다", () => {
  expect(returnPath("/apps")).toBe("/apps");
  expect(returnPath("/apps/0d3c/issues")).toBe("/apps/0d3c/issues");
  expect(returnPath("/apps/a/features/%EA%B2%B0%EC%A0%9C")).toBe("/apps/a/features/%EA%B2%B0%EC%A0%9C");
  expect(returnPath("/account")).toBe("/account");
  for (const bad of ["/login", "/", "//evil.example", "https://evil.example/apps", "/apps/../login", "/apps?next=x", "/apps#x", "/apps/a/b/c/d/e", null, 3])
    expect(returnPath(bad)).toBeNull();
});
