// T148 UX·UI 점검에서 고친 결함의 동작 회귀 시험. CSS·문구 규칙은 ../t148-ux-qa-css.test.ts.
// 점검 표는 docs/design/qa/T148/README.md.
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { App } from "./App";
import { appPages } from "./Layout";
import type { Gateway } from "./data";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("4: 웹 메뉴의 앱 설정도 앱 모드와 같은 조절 막대(tune) 아이콘을 쓴다", () => {
  expect(appPages.find(([label]) => label === "앱 설정")?.[2]).toBe("tune");
  expect(appPages.some(([, , icon]) => icon === "gear")).toBe(false);
});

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
const never = () => new Promise<never>(() => {});
it.each([
  ["/apps/a/settings", "앱 설정을 불러오는 중", { snapshot: vi.fn(never), appKeys: vi.fn(never) }],
  ["/account", "내 계정을 불러오는 중", { account: vi.fn(never) }],
])("5: %s 로딩은 글자 한 줄이 아니라 다른 화면과 같은 뼈대(LoadingRows)로 보인다", async (path, text, change) => {
  render(<MemoryRouter initialEntries={[path]}><App api={gateway(change)} ingest="https://ingest.example.invalid" /></MemoryRouter>);
  const status = (await screen.findByText(text)).closest("[role=status]");
  expect(status?.classList.contains("sp-loading")).toBe(true);
  expect(status?.getAttribute("aria-busy")).toBe("true");
});
