// T120 2단계 웹 디자인 QA: 중간·낮음 항목(M1·M7·M10·L3)의 동작. CSS 규칙(M2·M9·L1·L2·L6)은 ../design-qa-css.test.ts.
// 점검 표는 docs/design/qa-2026-12/README.md 3장. H1·H3은 monitor.test.tsx·ai-report.test.tsx에 있다.
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { App } from "./App";
import { Chart } from "./Chart";
import { Copy } from "./Connect";
import { ToastProvider } from "./Toast";
import type { Gateway } from "./data";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const at = (minutes: number) => new Date(Date.now() - minutes * 60000).toISOString();

function copyWith(props: Partial<Parameters<typeof Copy>[0]>) {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  const view = render(<ToastProvider><Copy text="요청문" title="AI 조사 요청문 복사" {...props} /></ToastProvider>);
  return { view, writeText };
}
const toasts = (view: ReturnType<typeof render>) => view.container.querySelectorAll(".toast-region > *");

it("M1: 요청문 복사는 단추 글자로만 알리고 토스트를 띄우지 않는다", async () => {
  const { view, writeText } = copyWith({ compact: true });
  fireEvent.click(screen.getByRole("button", { name: "AI 조사 요청문 복사" }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith("요청문"));
  expect(await screen.findByRole("button", { name: "복사했어요" })).toBeTruthy();
  expect(toasts(view)).toHaveLength(0);
  // 화면 낭독기에는 다음 행동까지 한 번 알린다(눈에는 보이지 않음).
  expect(view.container.querySelector(".sp-copy .sp-vh")?.textContent).toBe("복사했어요. 코딩 AI 대화창에 붙여 넣으세요.");
});
it.each([[{ secret: true }, "배포 설정에 넣으세요."], [{ successMessage: "사용자 환경 변수에 저장하세요." }, "사용자 환경 변수에 저장하세요."]] as const)(
  "M1: 키처럼 다음 행동이 다른 복사는 토스트로 알린다 %o", async (props, detail) => {
    const { view } = copyWith(props);
    fireEvent.click(screen.getByRole("button", { name: "AI 조사 요청문 복사" }));
    await waitFor(() => expect(toasts(view)).toHaveLength(1));
    expect(view.container.querySelector(".toast-region")?.textContent).toContain(detail);
  });
it("전문 칸은 처음·복사한 뒤·막혔다 닫은 뒤처럼 막히지 않은 동안 aria-describedby가 없다(T176, Connect.tsx 전문 칸)", async () => {
  const { writeText } = copyWith({ previewKey: "sp_pub_x", text: "키 sp_pub_x 요청문", title: "연결 요청문 복사(키 포함)" });
  const area = () => screen.getByRole("textbox", { name: "연결 요청문 복사(키 포함) 전문" });
  expect(area().hasAttribute("aria-describedby")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "연결 요청문 복사(키 포함)" }));
  expect(await screen.findByRole("button", { name: "복사했어요" })).toBeTruthy();
  expect(area().hasAttribute("aria-describedby")).toBe(false);
  cleanup();
  // 막히면 안내를 잇고, 닫아서 처음 상태로 돌아가면 다시 뗀다
  copyWith({ previewKey: "sp_pub_x", text: "키 sp_pub_x 요청문", title: "연결 요청문 복사(키 포함)" });
  vi.mocked(navigator.clipboard.writeText).mockRejectedValue(new DOMException("Denied", "NotAllowedError"));
  fireEvent.click(screen.getByRole("button", { name: "연결 요청문 복사(키 포함)" }));
  await screen.findByRole("button", { name: "다시 복사" });
  expect(area().getAttribute("aria-describedby")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "닫기" }));
  expect(area().hasAttribute("aria-describedby")).toBe(false);
  expect(writeText).toHaveBeenCalledTimes(1);
});
it("글자 단추 복사는 화면 낭독기용 이름을 따로 가진다", () => {
  copyWith({ compact: true, variant: "text", title: "요청문 복사", label: "신청 실패 AI 조사 요청문 복사" });
  const button = screen.getByRole("button", { name: "신청 실패 AI 조사 요청문 복사" });
  expect(button.className).toBe("sp-textbtn");
  expect(button.textContent).toBe("요청문 복사");
});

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
function open(path: string, api: Gateway) {
  render(<MemoryRouter initialEntries={[path]}><App api={api} ingest="https://ingest.example.invalid" /></MemoryRouter>);
}

it("M7: 알림 받을 곳이 없다는 띠에 행동 하나를 두고, 누르면 이메일 스위치로 초점을 옮긴다", async () => {
  open("/apps/a/notifications", gateway());
  const band = await screen.findByRole("alert");
  expect(band.textContent).toContain("알림을 받을 곳이 없어요");
  const action = within(band).getByRole("button", { name: "이메일 알림 켜기" });
  expect(action.className).toBe("sp-textbtn");
  fireEvent.click(action);
  const toggle = screen.getByRole("switch", { name: "이메일로도 받기" });
  expect(document.activeElement).toBe(toggle);
  // 초점만 옮기고 설정은 바꾸지 않는다.
  expect(toggle.getAttribute("aria-checked")).toBe("false");
});
it("M10: 첫 기록 전인 앱은 버전 신호 시각이 있어도 '기록 없음'으로 보여 준다", async () => {
  const waiting = { id: "w", name: "기다리는 앱", first_record_at: null, created_at: at(900), issues: 0, last: at(1) };
  const recorded = { id: "a", name: "모임모아", first_record_at: at(600), created_at: at(900), issues: 0, last: at(1) };
  open("/apps", gateway({ apps: vi.fn(async () => [recorded, waiting]) }));
  const card = await screen.findByRole("link", { name: /기다리는 앱/ });
  expect(card.textContent).toContain("기록 없음");
  expect(card.textContent).not.toContain("마지막 기록");
  expect((await screen.findByRole("link", { name: /모임모아/ })).textContent).toContain("마지막 기록");
});

it("L3: 걸린 시간 선에는 칸마다 점을 찍지 않고 마지막 값에만 찍는다", () => {
  const now = Date.UTC(2026, 10, 27, 12);
  const rows = [1, 2, 3, 4].map(hours => ({ bucket: new Date(now - hours * 3600000).toISOString(), feature_id: "f", version: "v1",
    hist: [0, 3, ...Array(14).fill(0)], total: 3, failures: 0 }));
  const view = render(<Chart rows={rows} now={now} days={1} baseline={null} p95={null} />);
  const duration = view.getByRole("figure", { name: "걸린 시간" });
  expect(duration.querySelectorAll("circle")).toHaveLength(1);
});
