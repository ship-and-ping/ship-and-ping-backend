import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { OriginLockPanel } from "./OriginLock";
import { appAddressHelp, originLockCopy, parseAllowedOrigins } from "./domain";
import type { OriginLock } from "./data";

afterEach(cleanup);

describe("허용 출처 목록 읽기", () => {
  it("스킴+호스트+포트로 줄이고 소문자·기본 포트 생략·중복 제거를 한다", () => {
    expect(parseAllowedOrigins("https://Example.com/login?x=1\nhttps://example.com:443\n https://www.example.com ,https://a.test:8443"))
      .toEqual({ origins: ["https://example.com", "https://www.example.com", "https://a.test:8443"] });
    expect(parseAllowedOrigins("https://한글.test").origins).toEqual(["https://xn--bj0bj06e.test"]);
    expect(parseAllowedOrigins("  \n ")).toEqual({ origins: [] });
  });

  it("www와 apex는 각각 적어야 한다", () => {
    expect(parseAllowedOrigins("https://example.com").origins).not.toContain("https://www.example.com");
  });

  it.each(["http://example.com", "capacitor://localhost", "file:///index.html", "null", "example.com", "https://user:pw@example.com",
    "https://[::1]"])("%s는 넣을 수 없다", (value) => {
    const parsed = parseAllowedOrigins(value);
    expect(parsed.error).toBeTruthy();
    expect(parsed.origins).toEqual([]);
  });

  it("비-https 주소는 하이브리드·데스크톱 앱 안내와 함께 거절한다", () => {
    expect(parseAllowedOrigins("https://ok.test\ncapacitor://localhost").error).toMatch(/2번째 주소.*https/);
  });

  it("포트는 1~65535만 받는다(DB 제약과 같다)", () => {
    expect(parseAllowedOrigins("https://a.test:65535").origins).toEqual(["https://a.test:65535"]);
    expect(parseAllowedOrigins("https://a.test:65536").error).toMatch(/1번째 주소/);
  });

  it("6개 이상은 거절한다", () => {
    const six = ["a", "b", "c", "d", "e", "f"].map(h => `https://${h}.test`).join("\n");
    expect(parseAllowedOrigins(six).error).toMatch(/5개/);
    expect(parseAllowedOrigins(six.split("\n").slice(0, 5).join("\n")).origins).toHaveLength(5);
  });
});

function panel(lock: OriginLock = { enabled: false, origins: [] }) {
  const api = { get: vi.fn(async () => lock), save: vi.fn(async () => {}) };
  render(<OriginLockPanel app="a" api={api} />);
  return api;
}
const box = () => screen.getByRole("checkbox", { name: "이 웹 주소에서 온 기록만 받기" }) as HTMLInputElement;
const list = () => screen.getByRole("textbox", { name: /허용할 웹 주소/ }) as HTMLTextAreaElement;
const save = () => fireEvent.click(screen.getByRole("button", { name: "웹 주소 설정 저장" }));

describe("앱 설정의 '이 웹 주소에서 온 기록만 받기'", () => {
  it("기본은 꺼져 있고, 앱 주소 칸과 별개라는 것과 비-https 앱 경고를 보여 준다", async () => {
    panel();
    await screen.findByRole("checkbox", { name: "이 웹 주소에서 온 기록만 받기" });
    expect(box().checked).toBe(false);
    expect(list().value).toBe("");
    expect(screen.getByText(originLockCopy.intro)).toBeTruthy();
    expect(originLockCopy.intro).toContain("앱 주소");
    expect(screen.getByText(originLockCopy.warning)).toBeTruthy();
    expect(originLockCopy.warning).toMatch(/Capacitor/);
    expect(originLockCopy.warning).toMatch(/Electron/);
    expect(originLockCopy.help).toMatch(/www/);
    // 앱 주소 도움말은 그대로다(주소는 수집 필터가 아니다).
    expect(appAddressHelp).toBe("비워 둬도 돼요. 연결은 주소가 아니라 다음 단계의 연결 키로 해요.");
  });

  it("켜고 적은 주소를 정규화해 저장한다", async () => {
    const api = panel();
    await screen.findByRole("checkbox", { name: "이 웹 주소에서 온 기록만 받기" });
    fireEvent.click(box());
    fireEvent.change(list(), { target: { value: "https://Example.com/app\nhttps://www.example.com" } });
    save();
    await waitFor(() => expect(api.save).toHaveBeenCalledWith("a", {
      enabled: true, origins: ["https://example.com", "https://www.example.com"],
    }));
    await waitFor(() => expect(list().value).toBe("https://example.com\nhttps://www.example.com"));
  });

  it("켰는데 목록이 비었거나 https가 아닌 주소가 있으면 저장하지 않는다", async () => {
    const api = panel();
    await screen.findByRole("checkbox", { name: "이 웹 주소에서 온 기록만 받기" });
    fireEvent.click(box());
    save();
    expect((await screen.findByRole("alert")).textContent).toMatch(/하나 이상/);
    fireEvent.change(list(), { target: { value: "capacitor://localhost" } });
    save();
    expect((await screen.findByRole("alert")).textContent).toMatch(/https/);
    expect(api.save).not.toHaveBeenCalled();
  });

  it("저장된 설정을 불러와 끌 수 있다(목록은 남긴다)", async () => {
    const api = panel({ enabled: true, origins: ["https://example.com"] });
    await waitFor(() => expect(box().checked).toBe(true));
    expect(list().value).toBe("https://example.com");
    fireEvent.click(box());
    save();
    await waitFor(() => expect(api.save).toHaveBeenCalledWith("a", { enabled: false, origins: ["https://example.com"] }));
  });

  it("끌 때는 목록에 잘못된 줄이 있어도 막지 않고, 목록은 저장된 것을 그대로 둔다", async () => {
    const api = panel({ enabled: true, origins: ["https://example.com"] });
    await waitFor(() => expect(box().checked).toBe(true));
    fireEvent.change(list(), { target: { value: "https://example.com\ncapacitor://localhost" } });
    fireEvent.click(box());
    save();
    await waitFor(() => expect(api.save).toHaveBeenCalledWith("a", { enabled: false, origins: ["https://example.com"] }));
    // 고치던 내용은 지우지 않고, 목록은 바꾸지 않았다고 알려 준다.
    expect(list().value).toBe("https://example.com\ncapacitor://localhost");
    expect((await screen.findByRole("status")).textContent).toMatch(/2번째 주소.*목록은 바꾸지 않았어요/);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("다시 켜면 형식 검사로 저장을 막는다", async () => {
    const api = panel({ enabled: false, origins: [] });
    await screen.findByRole("checkbox", { name: "이 웹 주소에서 온 기록만 받기" });
    fireEvent.change(list(), { target: { value: "https://a.test:65536" } });
    fireEvent.click(box());
    save();
    expect((await screen.findByRole("alert")).textContent).toMatch(/1번째 주소/);
    expect(api.save).not.toHaveBeenCalled();
  });

  it("불러오지 못하면 설정을 숨기고 알린다", async () => {
    const api = { get: vi.fn(async () => { throw new Error("x"); }), save: vi.fn() };
    render(<OriginLockPanel app="a" api={api} />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/불러오지 못했어요/);
    expect(screen.queryByRole("checkbox")).toBeNull();
  });
});
