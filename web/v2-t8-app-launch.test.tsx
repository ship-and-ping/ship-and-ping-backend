// V2-T8 앱을 켤 때, 느릴 때, 인터넷이 없을 때, 화면 오류, 설정 탭 정보 묶음.
// 파일을 글자로 읽는 검사가 있어 src 밖(web/)에 둔다(app-first-paint.test.ts와 같음). 시작 화면의 실제 움직임과 캡처는 qa/t8-app-launch.mjs.
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./src/App";
import { AppDocument } from "./src/AppMode";
import type { Gateway } from "./src/data";
import { launchSay, lateAfterMs, LaunchGate, leaveMs, leaveReducedMs, takeLaunch, useLaunchHold } from "./src/launch";
import { ScreenError, ScreenErrorBoundary } from "./src/ScreenError";
import { buildLabel } from "./src/update-check";

const read = (path: string) => readFileSync(path, "utf8").replaceAll("\r\n", "\n");
const html = read("index.html");
const firstPaint = read("public/first-paint.css");
const icon = read("../docs/design/mascot-2026-12/m3b-clay-icon.svg");
const rootMarkup = html.slice(html.indexOf('<div id="root">'), html.indexOf("</body>"));

function mountLaunch({ shown = true } = {}) {
  const parsed = new DOMParser().parseFromString(rootMarkup, "text/html");
  document.body.replaceChildren(...[...parsed.body.childNodes].map(node => document.importNode(node, true)));
  const el = document.getElementById("launch")!;
  // jsdom은 first-paint.css를 읽지 않는다. 설치한 앱에서 CSS가 보이게 한 상태를 hidden을 떼어 흉내 낸다.
  if (shown) el.hidden = false;
  return el;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}
function fakeApi(session: Promise<string | null>) {
  return {
    session: vi.fn(() => session), listen: () => () => {}, logout: vi.fn(async () => {}),
    firstVisit: vi.fn(async () => false), apps: vi.fn(async () => []), monitor: vi.fn(),
  } as unknown as Gateway;
}
function Where() {
  return <output data-testid="where">{useLocation().pathname}</output>;
}

beforeEach(() => { document.body.replaceChildren(); });
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  takeLaunch(false);
});

describe("켤 때의 정적 첫 그림(index.html, first-paint.css)", () => {
  it("root 안 시작 화면은 hidden이고 설치한 앱의 CSS에서만 보인다. 인라인 스크립트와 style이 없다", () => {
    const doc = new DOMParser().parseFromString(html, "text/html");
    const launch = doc.querySelector("#root > #launch")!;
    expect(launch.hasAttribute("hidden")).toBe(true);
    expect(doc.querySelectorAll("style, [style], script:not([src])")).toHaveLength(0);
    expect(html).not.toMatch(/\son[a-z]+=/i);
    expect(firstPaint).toContain("@media (display-mode: standalone) { .launch { display: grid; } }");
    expect(firstPaint).toContain("html[data-app-mode] .launch { display: grid; }");
    // 다른 곳에서 .launch를 보이게 하지 않는다(브라우저 탭에서 새지 않게)
    expect(firstPaint.match(/display:\s*grid/g)).toHaveLength(2);
    // 다시 시도는 JS 없이도 되는 링크다
    expect([...launch.querySelectorAll("a.lc-btn")].map(a => a.getAttribute("href"))).toEqual(["", ""]);
    expect(launch.querySelectorAll("[role=status]")).toHaveLength(1);
    expect(launch.querySelector("[role=status]")!.textContent).toBe(launchSay.open);
  });

  it("양은 안드로이드 시작 그림과 같은 원본, 같은 배치, 같은 크기(512/3 px, 화면 가운데)다", () => {
    const doc = new DOMParser().parseFromString(html, "text/html");
    const character = icon.match(/<g id="character" transform="([^"]+)">([\s\S]*?)<\/g>\s*<\/svg>/)!;
    const layers = [...doc.querySelectorAll("#launch svg.lc-l")];
    expect(layers.map(svg => svg.getAttribute("class"))).toEqual(
      ["lc-l lc-shadow", "lc-l lc-body", "lc-l lc-hi", "lc-l lc-dots", "lc-l lc-eyes"]);
    for (const svg of layers) {
      expect(svg.getAttribute("viewBox")).toBe("0 0 512 512");
      expect(svg.querySelector(":scope > g")!.getAttribute("transform")).toBe(character[1]);
    }
    // 겹을 모두 합치면 원본 캐릭터 겹과 같은 모양(그라데이션·흐림 ID만 다름)
    const shapes = (markup: string) => [...markup.matchAll(/<(ellipse|path|circle)\b[^>]*>/g)]
      .map(m => m[0].replace(/url\(#[\w-]+\)/g, "url()").replace(/\s*\/?>$/, ""));
    const merged = layers.map(svg => svg.querySelector(":scope > g")!.outerHTML).join("");
    expect(shapes(merged)).toEqual(shapes(character[2]));
    expect(firstPaint).toContain("--lc-size: calc(512px / 3);");
    expect(firstPaint).toContain("grid-template-rows: 1fr auto 1fr;");
    // 바탕색은 안드로이드 시작 화면 바탕(values·values-night colors.xml backgroundColor)과 같다
    const color = (file: string) => read(file).match(/name="backgroundColor">(#[0-9a-f]{6})</i)![1].toLowerCase();
    expect(firstPaint).toContain("background: " + color("../android/app/src/main/res/values/colors.xml") + ";");
    expect(firstPaint).toContain("background: " + color("../android/app/src/main/res/values-night/colors.xml") + ";");
    const manifest = read("../android/app/src/main/AndroidManifest.xml");
    expect(manifest).toMatch(/SPLASH_IMAGE_DRAWABLE"\s+android:resource="@drawable\/splash"/);
  });

  it("깊이와 크기 보정이 짝이라 정면(첫 그림)에서는 원근 확대가 없다", () => {
    expect(firstPaint).toContain(".lc-float { perspective: 600px; }");
    const depths = [...firstPaint.matchAll(/translateZ\((-?\d+)px\) scale\(([\d.]+)\)/g)];
    expect(depths).toHaveLength(3);
    for (const [, z, s] of depths) expect(Number(s)).toBeCloseTo((600 - Number(z)) / 600, 4);
  });

  it("움직임은 transform·opacity뿐이고 흐림에는 움직임이 없다. 반복은 정지 자세에서 시작하고 넘어가기는 300ms 안이다", () => {
    const keyframes = [...firstPaint.matchAll(/@keyframes ([\w-]+) \{([^@]*?)\}\s*(?=@|\}|\.|$)/g)];
    expect(keyframes.map(k => k[1]).sort()).toEqual(["lc-float", "lc-ground", "lc-late", "lc-leave", "lc-near", "lc-turn"]);
    for (const [, name, body] of keyframes) {
      const props = [...body.matchAll(/([a-z-]+)\s*:/g)].map(m => m[1]);
      expect(props.filter(p => !["transform", "opacity", "visibility"].includes(p)), name).toEqual([]);
      // 0%를 따로 두지 않아 첫 프레임은 정지 자세(시작 그림)다
      expect(body, name).not.toMatch(/(^|[\s{])(0%|from)\s*\{/);
    }
    expect(firstPaint).not.toMatch(/animation[^;]*filter|transition[^;]*filter/);
    const durations = [...firstPaint.matchAll(/data-state="leaving"\][^{]*\{[^}]*?(\d+)ms/g)].map(m => Number(m[1]));
    expect(durations.length).toBeGreaterThan(0);
    for (const ms of durations) expect(ms).toBeLessThanOrEqual(300);
    expect(leaveMs).toBeLessThanOrEqual(300);
    expect(leaveReducedMs).toBeLessThanOrEqual(leaveMs);
    // 반복 움직임은 동작 줄이기가 아닐 때만, 동작 줄이기에서는 투명도 전환 시간만 줄인다
    const motion = firstPaint.slice(firstPaint.indexOf("@media (prefers-reduced-motion: no-preference)"));
    expect(motion).toContain("animation: lc-float");
    expect(firstPaint.slice(0, firstPaint.indexOf("@media (prefers-reduced-motion: no-preference)"))).not.toMatch(/animation: lc-(float|turn|ground)/);
    const reduce = firstPaint.slice(firstPaint.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(reduce).not.toMatch(/transform/);
  });

  it("느릴 때 안내는 CSS만으로 6초 뒤에 나오고 그 전에는 숨어 눌리지 않는다", () => {
    expect(firstPaint).toMatch(/\.lc-late \{ visibility: hidden; opacity: 0; animation: lc-late 200ms [^;]+ 6s forwards; \}/);
    expect(lateAfterMs).toBe(6000);
  });
});

describe("시작 화면 이어받기(launch.tsx)", () => {
  it("브라우저 탭이면 시작 화면을 지우고 예전 글을 그대로 그린다", async () => {
    mountLaunch();
    expect(takeLaunch(false)).toBeNull();
    expect(document.getElementById("launch")).toBeNull();
    const session = deferred<string | null>();
    render(<LaunchGate active={false}><MemoryRouter initialEntries={["/apps"]}>
      <App api={fakeApi(session.promise)} ingest="https://ingest.example.invalid" appMode={false} />
    </MemoryRouter></LaunchGate>);
    expect(screen.getByText("로그인 상태를 확인하는 중").getAttribute("role")).toBe("status");
  });

  it("S1: 앱 모드는 정적 시작 화면을 다시 그리지 않고 이어받다가 로그인 확인이 끝나면 곧바로 홈으로 넘긴다", async () => {
    const launch = mountLaunch();
    const say = launch.querySelector(".lc-say")!;
    expect(takeLaunch(true)).toBe(launch);
    const session = deferred<string | null>();
    render(<LaunchGate active><MemoryRouter initialEntries={["/apps"]}><Where />
      <App api={fakeApi(session.promise)} ingest="https://ingest.example.invalid" appMode />
    </MemoryRouter></LaunchGate>);
    // 로그인 확인 중: 예전 글 대신 같은 시작 화면 요소가 그대로 남는다. 상태 문장은 하나뿐이고 바뀌지 않았다
    expect(screen.queryByText("로그인 상태를 확인하는 중")).toBeNull();
    expect(document.getElementById("launch")).toBe(launch);
    expect(launch.querySelector(".lc-say")).toBe(say);
    expect(launch.dataset.state).toBeUndefined();
    // 비어 있는 알림 자리(토스트)를 빼면 읽을 상태 문장은 하나다
    expect([...document.querySelectorAll("[role=status]")].filter(node => node.textContent)).toEqual([say]);
    expect(screen.getAllByText(launchSay.open)).toHaveLength(1);
    const asked = performance.now();
    await act(async () => session.resolve("member"));
    // 준비가 끝나면 최소 표시 시간 없이 넘어간다. 넘어가는 동안에도 홈이 이미 그려져 있다(CSS가 누름을 통과시킨다)
    expect(await screen.findByRole("heading", { level: 1, name: "쉽앤핑" })).toBeTruthy();
    expect(launch.dataset.state).toBe("leaving");
    expect(launch.getAttribute("aria-hidden")).toBe("true");
    expect(firstPaint).toContain('.launch[data-state="leaving"] { pointer-events: none;');
    await waitFor(() => expect(document.getElementById("launch")).toBeNull(), { timeout: 1000 });
    expect(performance.now() - asked).toBeLessThan(1000);
  });

  it("로그인 확인 실패는 같은 틀에 실패 안내를 보이고 상태 문장을 한 번 바꾼다", async () => {
    const launch = mountLaunch();
    takeLaunch(true);
    const api = fakeApi(Promise.reject(Error("offline")));
    render(<LaunchGate active><MemoryRouter initialEntries={["/apps"]}>
      <App api={api} ingest="https://ingest.example.invalid" appMode />
    </MemoryRouter></LaunchGate>);
    await waitFor(() => expect(launch.dataset.state).toBe("failed"));
    expect(launch.querySelector(".lc-say")!.textContent).toBe(launchSay.failed);
    expect(screen.queryByRole("button", { name: "다시 불러오기" })).toBeNull();
    expect(launch.querySelector(".lc-fail .lc-btn")!.textContent).toBe("다시 시도");
  });

  it("6초가 지나면 상태 문장이 한 번 '조금 걸리고 있어요'로 바뀐다", () => {
    vi.useFakeTimers();
    const launch = mountLaunch();
    takeLaunch(true);
    function Hold() { useLaunchHold(); return null; }
    render(<LaunchGate active><Hold /></LaunchGate>);
    const say = launch.querySelector(".lc-say")!;
    act(() => { vi.advanceTimersByTime(lateAfterMs - 100); });
    expect(say.textContent).toBe(launchSay.open);
    act(() => { vi.advanceTimersByTime(200); });
    expect(say.textContent).toBe(launchSay.late);
  });

  it("넘어가는 도중 다시 붙잡으면 지우지 않고 되돌리고, 다 넘어간 뒤 붙잡으면 같은 그림을 새로 띄운다", () => {
    vi.useFakeTimers();
    mountLaunch();
    takeLaunch(true);
    function Hold() { useLaunchHold(); return null; }
    const view = render(<LaunchGate active><Hold /></LaunchGate>);
    view.rerender(<LaunchGate active>{null}</LaunchGate>);
    const first = document.getElementById("launch")!;
    expect(first.dataset.state).toBe("leaving");
    view.rerender(<LaunchGate active><Hold /></LaunchGate>);
    expect(first.dataset.state).toBeUndefined();
    view.rerender(<LaunchGate active>{null}</LaunchGate>);
    act(() => { vi.advanceTimersByTime(leaveMs + 50); });
    expect(document.getElementById("launch")).toBeNull();
    view.rerender(<LaunchGate active><Hold /></LaunchGate>);
    const again = document.getElementById("launch")!;
    expect(again).not.toBe(first);
    expect(again.querySelectorAll("svg.lc-l")).toHaveLength(5);
    expect(again.querySelector(".lc-say")!.textContent).toBe(launchSay.open);
  });

  it("붙잡는 곳이 없으면 첫 커밋에서 바로 넘어가고, 보이지 않는 시작 화면은 움직임 없이 지운다", () => {
    mountLaunch();
    takeLaunch(true);
    render(<LaunchGate active><p>설치 안내</p></LaunchGate>);
    expect(document.getElementById("launch")!.dataset.state).toBe("leaving");
    cleanup();
    mountLaunch({ shown: false });
    takeLaunch(true);
    render(<LaunchGate active><p>설치 안내</p></LaunchGate>);
    expect(document.getElementById("launch")).toBeNull();
  });

  it("main.tsx는 앱 모드에서만 시작 화면을 이어받고 오류 원문을 콘솔에 넘기지 않는다", () => {
    const main = read("src/main.tsx");
    expect(main).toContain("const launch = takeLaunch(app);");
    expect(main).toContain('createRoot(mount, { onCaughtError: () => console.error("화면을 그리다 멈췄어요.") })');
    expect(main).toMatch(/<LaunchGate active=\{app\}>\s*<ScreenErrorBoundary/);
  });
});

describe("화면 오류(ScreenError)", () => {
  function Boom(): never {
    throw Error("고객 앱 결제 실패 me@example.invalid");
  }
  it("S6: 문제가 생겼어요와 다시 열기·홈으로를 보이고 오류 원문은 보이지 않으며 저절로 다시 열지 않는다", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const reload = vi.fn();
    render(<ScreenErrorBoundary home="/apps" reload={reload}><Boom /></ScreenErrorBoundary>);
    expect(screen.getByRole("heading", { level: 1, name: "문제가 생겼어요" })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/결제|example/);
    expect(screen.getByRole("link", { name: "홈으로" }).getAttribute("href")).toBe("/apps");
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "다시 열기" }));
    expect(reload).toHaveBeenCalledOnce();
  });
  it("누르는 곳은 48px 이상이고 색은 토큰만 쓴다", () => {
    const css = read("src/styles/screen-error.css");
    expect(css).toContain("min-height: 48px;");
    expect(css.replace(/\/\*[\s\S]*?\*\//g, "")).not.toMatch(/#[0-9a-f]{3,6}\b/i);
    render(<ScreenError home="/" reload={() => {}} />);
    expect(screen.getByRole("alert").textContent).toContain("다시 열어도 같으면 홈으로");
  });
});

describe("설정 탭 정보 묶음", () => {
  it("화면 버전은 빌드 ID에서 서울 날짜와 뒤 6자로 만들고 개발판은 그렇게 부른다", () => {
    const at = Date.UTC(2026, 11, 28, 16, 30);
    expect(buildLabel(at.toString(36) + "-abc123")).toBe("2026.12.29-abc123");
    expect(buildLabel("dev")).toBe("개발판");
    expect(buildLabel("이상한 값")).toBe("이상한 값");
  });
  it("개인정보처리방침·오픈소스 고지·화면 버전이 있고 두 문서는 앱 안 화면으로 열린다", async () => {
    const api = { ...fakeApi(Promise.resolve("member")), apps: vi.fn(async () => []) } as unknown as Gateway;
    render(<MemoryRouter initialEntries={["/apps/settings"]}><App api={api} ingest="https://ingest.example.invalid" appMode /></MemoryRouter>);
    const info = within(await screen.findByRole("list", { name: "정보" }));
    expect(info.getByRole("link", { name: /개인정보처리방침/ }).getAttribute("href")).toBe("/apps/settings/privacy");
    expect(info.getByRole("link", { name: /오픈소스 고지/ }).getAttribute("href")).toBe("/apps/settings/notices");
    expect(info.getByText("화면 버전").closest("li")!.textContent).toBe("화면 버전개발판");
    expect(info.getByText("개발판").tagName).toBe("SMALL");
    expect(info.queryByText(/앱 버전/)).toBeNull();
  });
  it.each([
    ["privacy", "/privacy.html", read("public/privacy.html"), "1. 처리 목적"],
    ["notices", "/third-party-notices.txt", read("public/third-party-notices.txt"), "qrcode.react 4.2.0"],
  ] as const)("%s 문서를 앱 틀에 보이고 뒤로 가기로 설정에 돌아온다", async (kind, file, body, sample) => {
    const fetcher = vi.fn(async () => new Response(body, { status: 200 }));
    vi.stubGlobal("fetch", fetcher);
    render(<MemoryRouter initialEntries={["/apps/settings/" + kind]}><Where /><AppDocument kind={kind} /></MemoryRouter>);
    expect(await screen.findByText(sample, { exact: false })).toBeTruthy();
    expect(fetcher).toHaveBeenCalledWith(file, { cache: "no-cache" });
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(document.querySelector(".ax-doc script, .ax-doc [style]")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "뒤로 가기" }));
    expect(screen.getByTestId("where").textContent).toBe("/apps/settings");
  });
  it("문서를 못 읽으면 다시 불러오기를 보인다", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw TypeError("Failed to fetch"); }));
    render(<MemoryRouter><AppDocument kind="notices" /></MemoryRouter>);
    expect(await screen.findByText("문서를 불러오지 못했어요")).toBeTruthy();
  });
});

describe("오프라인 화면(public/offline.*)", () => {
  it("새 버전 알림 설명이 서비스 워커의 지금 동작(화면 이동만, index.html·JS는 저장 안 함)과 맞다", () => {
    const text = read("src/update-check.ts");
    expect(text).not.toContain("fetch 처리기가 없어");
    expect(text).toContain("index.html과 앱 JS는 저장하지 않으므로");
  });
  const offline = new DOMParser().parseFromString(read("public/offline.html"), "text/html");
  it("인라인 스크립트·style 없이 저장 목록에 든 파일만 쓰고 다시 시도는 JS 없는 링크다", () => {
    expect(offline.querySelectorAll("style, [style], script:not([src])")).toHaveLength(0);
    const used = [...offline.querySelectorAll("link[rel=stylesheet], script[src], img")]
      .map(node => node.getAttribute("href") ?? node.getAttribute("src"));
    expect(used.sort()).toEqual(["/offline-sheep.svg", "/offline.css", "/offline.js"]);
    const sw = read("public/sw.js");
    for (const path of used) expect(sw).toContain('"' + path + '"');
    expect(offline.querySelector("a.offline-btn")!.getAttribute("href")).toBe("");
    expect(offline.querySelector("h1")!.textContent).toBe("인터넷에 연결되어 있지 않아요");
  });

  function page(stored: Record<string, string> = {}) {
    const listeners: Record<string, () => void> = {};
    const status = { textContent: "" };
    const reload = vi.fn();
    const store = new Map(Object.entries(stored));
    const sessionStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    runInNewContext(read("public/offline.js"), {
      window: { addEventListener: (name: string, fn: () => void) => { listeners[name] = fn; } },
      document: { getElementById: () => status }, location: { reload, href: "https://example.invalid/login?code=fixture" },
      sessionStorage, Date, Number, String,
    });
    return { online: () => listeners.online(), reload, status, store };
  }
  it("S4: 연결이 돌아오면 열려던 주소를 한 번 다시 열고 시각만 남긴다", () => {
    const view = page();
    view.online();
    expect(view.reload).toHaveBeenCalledOnce();
    expect([...view.store.keys()]).toEqual(["ship-ping-offline-reopen"]);
    expect([...view.store.values()].join()).not.toMatch(/code|fixture/);
  });
  it("방금 다시 열었는데 또 이 화면이면 끝없이 새로고침하지 않고 단추를 기다린다", () => {
    const view = page({ "ship-ping-offline-reopen": String(Date.now() - 5000) });
    view.online();
    expect(view.reload).not.toHaveBeenCalled();
    expect(view.status.textContent).toContain("다시 시도를 눌러");
  });
});
