// V2-T10 키가 든 요청문 안내: 붙여 넣어도 되는 이유와 조심할 점이 앱 연결과 키 교체 두 화면의 복사 단추 위에 같은 말로 나온다.
// 실제 화면 캡처와 고치기 전 요청문 비교는 qa/t10-key-notice.mjs.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "./src/App";
import type { Gateway } from "./src/data";
import { buildReplacementPrompt } from "./src/domain";

const title = "요청문에 앱 키가 들어 있어요";
const reason = "이 키로는 기록을 보내기만 할 수 있어요. 쌓인 기록이나 내 코드는 볼 수 없어요.";
const care = "내 코딩 AI에만 붙여 넣고 다른 사람에게는 보내지 마세요. 새어 나갔다면 앱 설정에서 폐기하고 다시 발급하면 돼요.";
const connectCopy = "연결 요청문 복사(키 포함)";
const replaceCopy = "키 교체 요청문 복사(새 키 포함)";
const keys = { pub: "sp_pub_" + "0".repeat(64), srv: "sp_srv_" + "1".repeat(64) };
const write = vi.fn();

function open(path: string) {
  const app = { id: "a", name: "모임모아", first_record_at: null, created_at: "2027-01-01T00:00:00Z", issues: 0, last: null };
  const api = {
    session: vi.fn(async () => "member"), listen: () => () => {}, firstVisit: vi.fn(async () => false),
    apps: vi.fn(async () => [app]), snapshot: vi.fn(async () => ({ app, labels: [] })), appKeys: vi.fn(async () => []),
    issue: vi.fn(async (_id: string, kind: "pub" | "srv") => keys[kind]), monitor: vi.fn(),
  } as unknown as Gateway;
  return render(<MemoryRouter initialEntries={[path]}><App api={api} ingest="https://ingest.example.invalid" /></MemoryRouter>);
}
function expectNotice(button: HTMLElement) {
  const notice = screen.getByText(title).closest(".key-notice")!;
  expect(screen.getByText(title).tagName).toBe("STRONG");
  expect([...notice.querySelectorAll("p")].map(p => p.textContent)).toEqual([title, reason, care]);
  expect(notice.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(notice.textContent).not.toMatch(/안전|위험|경고/);
}

beforeEach(() => {
  write.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: write } });
  vi.spyOn(window, "confirm").mockReturnValue(true);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it.each([["브라우저만", "수집 키", "pub"], ["서버 있음", "서버 키", "srv"]] as const)(
  "앱 연결(%s): 복사 단추 위에 이유와 조심할 점이 있고 요청문에는 키가 그대로 들어간다", async (place, keyTitle, kind) => {
    open("/apps/a/connect");
    fireEvent.click(await screen.findByText(place));
    fireEvent.click(await screen.findByRole("button", { name: keyTitle + " 재발급" }));
    const button = await screen.findByRole("button", { name: connectCopy });
    expectNotice(button);
    fireEvent.click(button);
    await vi.waitFor(() => expect(write).toHaveBeenCalledOnce());
    expect(write.mock.calls[0][0]).toContain("이 앱의 쉽앤핑 키: " + keys[kind]);
    expect(write.mock.calls[0][0]).not.toContain(reason);
  });

it.each([["수집 키", "pub"], ["서버 키", "srv"]] as const)(
  "앱 설정(%s 교체): 앱 연결과 같은 안내가 복사 단추 위에 있고 요청문은 그대로다", async (keyTitle, kind) => {
    open("/apps/a/settings");
    fireEvent.click(await screen.findByRole("button", { name: keyTitle + " 재발급" }));
    const button = await screen.findByRole("button", { name: replaceCopy });
    expectNotice(button);
    fireEvent.click(button);
    await vi.waitFor(() => expect(write).toHaveBeenCalledWith(buildReplacementPrompt(keys[kind])));
  });

it("클립보드가 막혀도 안내는 그대로 있고 공유 주의와 전문 칸이 나온다", async () => {
  write.mockRejectedValue(new Error("denied"));
  open("/apps/a/connect");
  fireEvent.click(await screen.findByText("서버 있음"));
  fireEvent.click(await screen.findByRole("button", { name: "서버 키 재발급" }));
  const button = await screen.findByRole("button", { name: connectCopy });
  fireEvent.click(button);
  expect(await screen.findByText("화면을 공유 중이라면 먼저 공유를 멈춰 주세요. 이 글에는 앱 키가 들어 있어요.")).toBeTruthy();
  expect(screen.getByRole("textbox", { name: connectCopy + " 전문" })).toBeTruthy();
  expectNotice(button);
});
