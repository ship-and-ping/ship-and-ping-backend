// T150: T148 제안 P1과 T149 제안 P4(다시 로그인)의 회귀 시험. 문구·CSS 규칙(P4·P5)은 ../t150-proposals-css.test.ts.
// P2(앱 모드 등록 순서)는 app-shell.test.tsx, 다시 로그인 흐름은 routes.test.tsx·app-shell.test.tsx에도 있다.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { App } from "./App";
import type { Gateway } from "./data";
import { returnPath } from "./login-requests";
import * as push from "./push";

function Probe() {
  return <output data-testid="path">{useLocation().pathname}</output>;
}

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
  ["/apps/a/settings", "앱 설정을 불러오지 못했어요", { snapshot: vi.fn(offline), appKeys: vi.fn(async () => []) }, "다시 불러오기", "snapshot"],
  ["/account", "계정 정보를 불러오지 못했어요", { account: vi.fn(offline) }, "다시 불러오기", "account"],
  ["/apps/a/notifications", "알림 설정을 불러오지 못했어요", { settings: vi.fn(offline) }, "다시 불러오기", "settings"],
  ["/apps/notifications", "앱 목록을 불러오지 못했어요", { apps: vi.fn(offline) }, "앱 목록 다시 불러오기", "apps"],
])("P1: %s 불러오기 실패는 공통 오류 부품(아이콘·제목·할 일 문장·다시 불러오기)으로 보인다", async (path, title, change, retry, load) => {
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
  // 다시 불러오기는 상태만 비우지 않고 실제로 한 번 더 요청한다(T150 검수).
  const loader = (change as Record<string, ReturnType<typeof vi.fn>>)[load];
  const before = loader.mock.calls.length;
  expect(before).toBeGreaterThan(0);
  fireEvent.click(within(alert).getByRole("button", { name: retry }));
  await waitFor(() => expect(screen.queryByRole("heading", { level: 2, name: title })).toBeNull());
  await waitFor(() => expect(loader).toHaveBeenCalledTimes(before + 1));
});

it("P1: 앱 설정 첫 불러오기 실패는 오류 제목(h2)으로 초점을 옮기고, 다시 실패해도 그 제목으로 돌아온다(T150 검수)", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const api = gateway({ snapshot: vi.fn(offline), appKeys: vi.fn(async () => []) });
  render(<MemoryRouter initialEntries={["/apps/a/settings"]}><App api={api} ingest="https://ingest.example.invalid" /></MemoryRouter>);
  const title = "앱 설정을 불러오지 못했어요";
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2, name: title })));
  fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "다시 불러오기" }));
  await waitFor(() => expect(api.snapshot).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2, name: title })));
});

it("P1: 내 계정이 로그인 만료로 실패하면 공통 오류 부품에 '다시 로그인'이 함께 나온다", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  sessionStorage.clear();
  const api = gateway({ account: vi.fn(async () => { throw { status: 401, code: "PGRST303", message: "JWT expired" }; }) });
  render(<MemoryRouter initialEntries={["/account"]}><App api={api} ingest="https://ingest.example.invalid" /></MemoryRouter>);
  const alert = within(await screen.findByRole("alert"));
  fireEvent.click(alert.getByRole("button", { name: "다시 로그인" }));
  await waitFor(() => expect(api.logout).toHaveBeenCalledTimes(1));
  // 기기 한정 로그아웃: 만료된 JWT로 서버 로그아웃을 부르지 않는다(T150 검수).
  expect(api.logout).toHaveBeenCalledWith({ deviceOnly: true });
  await waitFor(() => expect(sessionStorage.getItem("ship-ping-login-return")).toBe("/account"));
  expect(await screen.findByText("로그인이 만료됐어요. 다시 로그인하면 보던 화면으로 돌아가요.")).toBeTruthy();
  sessionStorage.clear();
});

it("다시 로그인에서 로그아웃이 실패하면 로그인 화면으로 보내지 않고 실패를 알린다(T150 검수)", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  sessionStorage.clear();
  const api = gateway({
    account: vi.fn(async () => { throw { status: 401, code: "PGRST303", message: "JWT expired" }; }),
    logout: vi.fn(async () => { throw new Error("push worker did not answer"); }),
  });
  render(<MemoryRouter initialEntries={["/account"]}><Probe /><App api={api} ingest="https://ingest.example.invalid" /></MemoryRouter>);
  fireEvent.click(within(await screen.findByRole("alert")).getByRole("button", { name: "다시 로그인" }));
  expect(await screen.findByText("로그아웃하지 못했어요")).toBeTruthy();
  expect(screen.getByTestId("path").textContent).toBe("/account");
  expect(sessionStorage.getItem("ship-ping-login-return")).toBeNull();
});

describe("앱 모드에서 다시 로그인한 뒤 휴대폰 알림 설정(T150 검수)", () => {
  // 실제 data.ts의 logout은 deviceOnly여도 cleanFor로 이 휴대폰의 푸시 등록을 정리하고(연결이 안 되면 다음 로그인 때 정리)
  // 휴대폰 설정 표시를 지운다. 가짜 게이트웨이도 둘 다 흉내 내고, 다시 로그인은 listen으로 알린다.
  function relogging() {
    let notify: (id: string | null) => void = () => {};
    const device = { pushRegistered: true };
    const api = gateway({
      account: vi.fn(async () => { throw { status: 401, code: "PGRST303", message: "JWT expired" }; }),
      listen: (fn: (id: string | null) => void) => { notify = fn; return () => {}; },
      logout: vi.fn(async () => {
        device.pushRegistered = false;
        localStorage.removeItem("ship-ping-install-complete");
      }),
    });
    return { api, device, signIn: () => act(() => notify("member")) };
  }
  afterEach(() => { sessionStorage.clear(); localStorage.removeItem("ship-ping-install-complete"); });

  it("이 휴대폰 설정을 마친 회원도 다시 로그인하면 푸시 등록이 지워졌으니 /phone-setup을 다시 거친다(T150 수정2)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(push, "standalone").mockReturnValue(true);
    localStorage.setItem("ship-ping-install-complete", "member");
    const { api, device, signIn } = relogging();
    render(<MemoryRouter initialEntries={["/account"]}><Probe /><App api={api} ingest="https://ingest.example.invalid" /></MemoryRouter>);
    fireEvent.click(within(await screen.findByRole("alert")).getByRole("button", { name: "다시 로그인" }));
    await waitFor(() => expect(screen.getByTestId("path").textContent).toBe("/login"));
    // 설정 표시를 되돌리지 않는다. 되돌리면 알림이 꺼진 채 /phone-setup을 건너뛴다.
    expect(device.pushRegistered).toBe(false);
    expect(localStorage.getItem("ship-ping-install-complete")).toBeNull();
    await signIn();
    await waitFor(() => expect(screen.getByTestId("path").textContent).toBe("/phone-setup"));
    await waitFor(() => expect(sessionStorage.getItem("ship-ping-login-return")).toBeNull());
  });

  it("이 휴대폰 설정을 마치지 않았으면 돌아올 주소보다 /phone-setup을 먼저 연다", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(push, "standalone").mockReturnValue(true);
    const { api, signIn } = relogging();
    render(<MemoryRouter initialEntries={["/account"]}><Probe /><App api={api} ingest="https://ingest.example.invalid" /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("path").textContent).toBe("/account"));
    fireEvent.click(within(await screen.findByRole("alert")).getByRole("button", { name: "다시 로그인" }));
    await waitFor(() => expect(screen.getByTestId("path").textContent).toBe("/login"));
    await signIn();
    await waitFor(() => expect(screen.getByTestId("path").textContent).toBe("/phone-setup"));
    await waitFor(() => expect(sessionStorage.getItem("ship-ping-login-return")).toBeNull());
  });
});

it("다시 로그인 뒤 돌아올 주소는 회원 화면 경로만 받는다", () => {
  expect(returnPath("/apps")).toBe("/apps");
  expect(returnPath("/apps/0d3c/issues")).toBe("/apps/0d3c/issues");
  expect(returnPath("/apps/a/features/%EA%B2%B0%EC%A0%9C")).toBe("/apps/a/features/%EA%B2%B0%EC%A0%9C");
  expect(returnPath("/account")).toBe("/account");
  for (const bad of ["/login", "/", "//evil.example", "https://evil.example/apps", "/apps/../login", "/apps?next=x", "/apps#x", "/apps/a/b/c/d/e", null, 3])
    expect(returnPath(bad)).toBeNull();
});
