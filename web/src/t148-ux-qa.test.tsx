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
  ["/apps/a/settings", "앱 설정을 불러오는 중이에요.", { snapshot: vi.fn(never), appKeys: vi.fn(never) }],
  ["/account", "내 계정을 불러오는 중이에요.", { account: vi.fn(never) }],
  // T150(T148 검수 낮음): 4장 5번의 나머지 두 화면도 같은 뼈대인지 지킨다.
  ["/apps/a/connect", "앱을 불러오는 중이에요.", { snapshot: vi.fn(never) }],
  ["/apps/notifications", "알림을 설정할 앱을 불러오는 중이에요.", { apps: vi.fn(never) }],
  ["/apps/a/notifications", "알림 설정을 불러오는 중이에요.", { settings: vi.fn(never) }],
])("5: %s 로딩은 글자 한 줄이 아니라 다른 화면과 같은 뼈대(LoadingRows)로 보인다", async (path, text, change) => {
  render(<MemoryRouter initialEntries={[path]}><App api={gateway(change)} ingest="https://ingest.example.invalid" /></MemoryRouter>);
  const status = (await screen.findByText(text)).closest("[role=status]");
  expect(status?.classList.contains("sp-loading")).toBe(true);
  expect(status?.getAttribute("aria-busy")).toBe("true");
});
