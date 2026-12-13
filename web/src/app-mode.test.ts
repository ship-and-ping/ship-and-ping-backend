import { describe, expect, it, vi } from "vitest";
import { copyFeedback, detectAppMode, isStandalone, markAppMode, twaReferrer } from "./app-mode";

function fakeWindow({ standalone = false, referrer = "", session = new Map<string, string>(), reduced = false } = {}) {
  const local = { setItem: vi.fn(), getItem: vi.fn() };
  const win = {
    matchMedia: (query: string) => ({ matches: query === "(display-mode: standalone)" ? standalone : query.includes("reduced-motion") ? reduced : false }),
    sessionStorage: { getItem: (key: string) => session.get(key) ?? null, setItem: (key: string, value: string) => void session.set(key, value) },
    localStorage: local,
    document: { referrer },
  };
  return { win: win as unknown as Window, session, local };
}

describe("앱 모드 판정은 한 곳(detectAppMode)에서 한다", () => {
  it("display-mode: standalone이면 앱 모드다(TWA·설치형 PWA)", () => {
    expect(detectAppMode(fakeWindow({ standalone: true }).win)).toBe(true);
  });
  it("iOS Safari 홈 화면 앱(navigator.standalone)도 설치형이다 — push.ts와 같은 판정 하나", () => {
    const { win } = fakeWindow();
    const home = Object.assign(win, { navigator: { standalone: true } as unknown as Navigator });
    expect(isStandalone(home)).toBe(true);
    expect(detectAppMode(home)).toBe(true);
    expect(isStandalone(fakeWindow().win)).toBe(false);
  });
  it("브라우저 탭(standalone 아님, referrer 없음)은 앱 모드가 아니다", () => {
    expect(detectAppMode(fakeWindow().win)).toBe(false);
  });
  it("TWA referrer는 sessionStorage에만 남겨 같은 세션의 다음 화면에서도 앱 모드다", () => {
    const first = fakeWindow({ referrer: twaReferrer });
    expect(detectAppMode(first.win)).toBe(true);
    expect([...first.session.keys()]).toEqual(["ship-ping-app-mode"]);
    expect(first.local.setItem).not.toHaveBeenCalled();
    const next = fakeWindow({ session: first.session });
    expect(detectAppMode(next.win)).toBe(true);
  });
  it("끝에 / 가 붙은 TWA referrer도 받는다", () => {
    expect(detectAppMode(fakeWindow({ referrer: twaReferrer + "/" }).win)).toBe(true);
  });
  it.each(["android-app://com.shipandping.appx", "https://ship-and-ping.pages.dev/", "android-app://com.android.chrome/"])(
    "다른 referrer(%s)는 앱 모드가 아니다", referrer => {
      expect(detectAppMode(fakeWindow({ referrer }).win)).toBe(false);
    });
  it("저장소를 못 써도 display-mode로 판정한다", () => {
    const win = { matchMedia: () => ({ matches: true }), document: { referrer: twaReferrer },
      get sessionStorage(): Storage { throw Error("blocked"); } } as unknown as Window;
    expect(detectAppMode(win)).toBe(true);
  });
  it("markAppMode는 <html>에 data-app-mode를 붙이고 뗀다", () => {
    const root = document.createElement("html");
    markAppMode(true, root);
    expect(root.hasAttribute("data-app-mode")).toBe(true);
    markAppMode(false, root);
    expect(root.hasAttribute("data-app-mode")).toBe(false);
  });
});

describe("복사 성공 진동", () => {
  it("진동을 쓸 수 있으면 10ms 한 번", () => {
    const vibrate = vi.fn();
    copyFeedback({ matchMedia: () => ({ matches: false }), navigator: { vibrate } } as unknown as Window);
    expect(vibrate).toHaveBeenCalledWith(10);
  });
  it("동작 줄이기면 진동하지 않는다", () => {
    const vibrate = vi.fn();
    copyFeedback({ matchMedia: () => ({ matches: true }), navigator: { vibrate } } as unknown as Window);
    expect(vibrate).not.toHaveBeenCalled();
  });
  it("진동이 없는 기기에서도 오류가 나지 않는다", () => {
    expect(() => copyFeedback({ matchMedia: () => ({ matches: false }), navigator: {} } as unknown as Window)).not.toThrow();
  });
});
