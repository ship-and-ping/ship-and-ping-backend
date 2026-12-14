import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { BrowserRouter, MemoryRouter, useLocation } from "react-router-dom";
import { axe } from "vitest-axe";
import { App } from "./App";
import { pageInfo, resolveStage, silentText, stepNames } from "./AppMode";
import { homeSpot } from "./app-history";
import type { AppSummary, Gateway } from "./data";
import type { Monitor } from "./monitor-data";
/** 앱 전용 CSS 전부(styles/app-*.css). 새 파일을 더해도 아래 범위 검사에 저절로 들어간다(T125). */
const appCss = import.meta.glob<string>("./styles/app-*.css", { query: "?raw", import: "default", eager: true });

/** 문자열("…", '…')이나 주석이 i에서 시작하면 그 끝 다음 위치, 아니면 i. */
function skipToken(text: string, i: number) {
  if (text.startsWith("/*", i)) { const end = text.indexOf("*/", i + 2); return end < 0 ? text.length : end + 2; }
  const quote = text[i];
  if (quote !== '"' && quote !== "'") return i;
  let n = i + 1;
  while (n < text.length && text[n] !== quote) n += text[n] === "\\" ? 2 : 1;
  return Math.min(n + 1, text.length);
}
/** 문자열·주석 밖에서 from 뒤 처음 나오는 chars 중 하나의 위치(없으면 -1). */
function findOutside(text: string, from: number, chars: string) {
  for (let i = from; i < text.length;) {
    const next = skipToken(text, i);
    if (next !== i) { i = next; continue; }
    if (chars.includes(text[i])) return i;
    i++;
  }
  return -1;
}
/** 주석만 지운다(문자열 안의 주석 표시는 그대로). */
function stripComments(css: string) {
  let out = "";
  for (let i = 0; i < css.length;) {
    const next = skipToken(css, i);
    if (next === i) { out += css[i++]; continue; }
    out += css.startsWith("/*", i) ? " " : css.slice(i, next);
    i = next;
  }
  return out;
}
/** 선택자 목록을 쉼표로 나눈다. 괄호·대괄호·문자열 안의 쉼표는 나누지 않는다. */
function splitSelectors(prelude: string) {
  const out: string[] = [];
  let level = 0, from = 0;
  for (let n = 0; n < prelude.length;) {
    const next = skipToken(prelude, n);
    if (next !== n) { n = next; continue; }
    const c = prelude[n];
    if (c === "(" || c === "[") level++;
    else if (c === ")" || c === "]") level--;
    else if (c === "," && !level) { out.push(prelude.slice(from, n).trim()); from = n + 1; }
    n++;
  }
  out.push(prelude.slice(from).trim());
  return out;
}
/** 앱 전용 CSS를 규칙 단위로 읽는다: 선택자, 키프레임 이름, 그 밖의 @규칙. @media·@supports 안도 들어가 본다. 문자열·주석 안의 중괄호는 세지 않는다. */
type CssRule = { kind: "selector" | "keyframes" | "other"; text: string };
function cssRules(css: string): CssRule[] {
  const text = stripComments(css);
  const out: CssRule[] = [];
  let i = 0;
  while (i < text.length) {
    const stop = findOutside(text, i, "{;}");
    if (stop < 0) {
      if (text.slice(i).trim()) out.push({ kind: "other", text: text.slice(i).trim() });
      break;
    }
    if (text[stop] !== "{") {
      if (text.slice(i, stop).trim()) out.push({ kind: "other", text: text.slice(i, stop).trim() });
      i = stop + 1;
      continue;
    }
    let depth = 1, end = stop + 1;
    while (depth) {
      const next = findOutside(text, end, "{}");
      if (next < 0) { end = text.length + 1; break; }
      depth += text[next] === "{" ? 1 : -1;
      end = next + 1;
    }
    const prelude = text.slice(i, stop).trim();
    const body = text.slice(stop + 1, end - 1);
    if (/^@(media|supports)\b/.test(prelude)) out.push(...cssRules(body));
    else if (prelude.startsWith("@keyframes")) out.push({ kind: "keyframes", text: prelude.replace("@keyframes", "").trim() });
    else if (prelude.startsWith("@")) out.push({ kind: "other", text: prelude });
    else out.push(...splitSelectors(prelude).map(text => ({ kind: "selector" as const, text })));
    i = end;
  }
  return out;
}
const appRules = () => Object.values(appCss).flatMap(cssRules);
const scoped = /^(html|:root|html:root)?\[data-app-mode\](?=$|[\s.:#[>~+])/;

const at = (minutes: number) => new Date(Date.now() - minutes * 60000).toISOString();
const moim: AppSummary = { id: "a", name: "모임모아", first_record_at: at(600), created_at: at(900), issues: 1, last: at(1) };
const book: AppSummary = { id: "b", name: "독서노트", first_record_at: at(600), created_at: at(800), issues: 0, last: at(3) };
const feature = (id: string, name: string) => ({ id, name, method: "GET", route: "/" + id, slow_threshold_ms: 5000, baselines: null });
function monitor(change?: (data: Monitor) => void): Monitor {
  const data: Monitor = {
    name: "모임모아",
    features: [feature("f", "모임 신청"), feature("g", "모임 목록")],
    incidents: [
      { id: "i", feature_id: "f", kind: "failure", status: "open", opened_version: "v1", resolved_version: null,
        opened_at: at(12), closed_at: null, metric_at_open: { total: 40, failures: 9 }, metric_worst: null, notifications: [] },
      { id: "old", feature_id: "g", kind: "slow", status: "resolved", opened_version: "v1", resolved_version: "v2",
        opened_at: at(3000), closed_at: at(2900), metric_at_open: { p50: 6000, baseline_p50: 1100 }, metric_worst: null, notifications: [] },
    ],
    stats: [{ feature_id: "f", version: "v1", bucket: at(10), total: 1234, failures: 2, hist: [0, 1234, ...Array(14).fill(0)] }],
    versions: [{ version: "v1", first_seen_at: at(900), last_seen_at: at(1) }],
    samples: [], errorKinds: [], insights: [], now: Date.now(),
  };
  change?.(data);
  return data;
}
function fake({ apps = [moim, book], data = monitor() }: { apps?: AppSummary[] | Promise<AppSummary[]>; data?: Monitor } = {}) {
  const api = {
    session: vi.fn(async () => "member"), listen: () => () => {}, logout: vi.fn(async () => {}),
    firstVisit: vi.fn(async () => false), apps: vi.fn(async () => apps),
    monitor: vi.fn(async () => data), dismiss: vi.fn(async () => {}), threshold: vi.fn(),
    snapshot: vi.fn(async () => ({ app: moim, labels: [] })), appKeys: vi.fn(async () => []),
    settings: vi.fn(async () => ({ email: true, channel: null, connected: false, broken: false })),
    devices: vi.fn(async () => []), deepFeatures: vi.fn(async () => []),
    account: vi.fn(async () => ({ email: "me@example.invalid", joined: at(900), method: "이메일과 비밀번호" })),
    probes: { list: vi.fn(async () => []), add: vi.fn(), remove: vi.fn() },
  };
  return api as unknown as Gateway & { monitor: ReturnType<typeof vi.fn>; dismiss: ReturnType<typeof vi.fn> };
}
function Probe() {
  const { pathname } = useLocation();
  return <output data-testid="path">{pathname}</output>;
}
function open(path: string, api = fake(), appMode = true) {
  const view = render(<MemoryRouter initialEntries={[path]}><Probe /><App api={api} ingest="https://ingest.example.invalid" appMode={appMode} /></MemoryRouter>);
  return { api, ...view };
}
const path = () => screen.getByTestId("path").textContent;
const tabs = () => within(screen.getByRole("navigation", { name: "아래 탭" }));
const current = () => document.querySelector(".ax-steps [aria-current='step']")?.textContent;
// 웹 문제 상세 제목(T120에서 판정 문장으로 바뀜). 앱 상세는 이 제목을 h2로 쓰고 h1은 앱 이름이다.
const webIssueTitle = "모임 신청에서 실패가 늘었어요";
const noContrast ={ rules: { "color-contrast": { enabled: false } } };

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("앱 모드 홈(알림 탭)", () => {
  it("머리 띠의 한 문장, 모든 앱의 열린 문제, 내 앱을 보여 준다", async () => {
    const { api } = open("/apps");
    expect(await screen.findByRole("heading", { level: 1, name: "쉽앤핑" })).toBeTruthy();
    expect(await screen.findByText("문제 1개")).toBeTruthy();
    expect(screen.getByText(/모임모아에/).textContent).toBe("모임모아에 문제 1개가 열려 있어요");
    const issues = within(screen.getByRole("list", { name: "열린 문제" }));
    const row = issues.getByRole("link", { name: /모임 신청에서 실패가 늘었어요/ });
    expect(row.getAttribute("href")).toBe("/apps/a/issues/i");
    expect(row.textContent).toMatch(/모임모아 · 최근 30분 40건 중 실패 9건 · 12분째/);
    const mine = within(screen.getByRole("list", { name: "내 앱" }));
    expect(mine.getByRole("link", { name: /독서노트.*괜찮아요/ }).getAttribute("href")).toBe("/apps/b");
    // 문제가 있는 앱만 기존 조회(monitor)로 문제를 읽는다. 새 DB 조회 없음.
    expect(api.monitor).toHaveBeenCalledTimes(1);
    expect(api.monitor).toHaveBeenCalledWith("a");
  });
  it("아래 탭 3칸(알림·내 앱·설정), 알림 칸에 열린 문제 수", async () => {
    open("/apps");
    await screen.findByText("문제 1개");
    const links = tabs().getAllByRole("link");
    expect(links.map(link => link.textContent)).toEqual(["알림1건 열림", "내 앱", "설정"]);
    expect(links[0].getAttribute("aria-current")).toBe("page");
  });
  it("열린 문제가 없으면 양과 '다 괜찮아요'", async () => {
    open("/apps", fake({ apps: [{ ...moim, issues: 0 }, book] }));
    expect(await screen.findByText("다 괜찮아요")).toBeTruthy();
    expect(screen.getByText(/앱 2개 모두 평소대로 돌고 있어요/)).toBeTruthy();
    expect(screen.queryByRole("list", { name: "열린 문제" })).toBeNull();
  });
  it("앱이 없으면 이유와 다음 행동 하나", async () => {
    open("/apps", fake({ apps: [] }));
    expect(await screen.findByRole("heading", { name: "아직 등록한 앱이 없어요" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "앱 등록하기" }).getAttribute("href")).toBe("/apps/new");
  });
  it("처음 불러오기에 실패하면 오류와 다시 불러오기", async () => {
    const api = fake();
    (api.apps as ReturnType<typeof vi.fn>).mockRejectedValueOnce(Error("offline"));
    open("/apps", api);
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByRole("heading", { name: "앱 목록을 불러오지 못했어요" })).toBeTruthy();
    fireEvent.click(within(alert).getByRole("button", { name: "다시 불러오기" }));
    expect(await screen.findByText("문제 1개")).toBeTruthy();
  });
  it("오프라인이면 받은 내용을 지우지 않고 띠만 보인다", async () => {
    open("/apps");
    await screen.findByText("문제 1개");
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    fireEvent(window, new Event("offline"));
    expect(await screen.findByText(/인터넷이 끊겼어요/)).toBeTruthy();
    expect(screen.getByRole("list", { name: "열린 문제" })).toBeTruthy();
    vi.restoreAllMocks();
  });
  it("열린 문제가 3개를 넘으면 3개만 보이고 모두 보기로 펼친다", async () => {
    const many = monitor(data => {
      data.incidents = [1, 2, 3, 4].map(n => ({ ...data.incidents[0], id: "i" + n, opened_at: at(n) }));
    });
    open("/apps", fake({ apps: [{ ...moim, issues: 4 }], data: many }));
    await screen.findByText("문제 4개");
    const list = () => within(screen.getByRole("list", { name: "열린 문제" }));
    expect(list().getAllByRole("link")).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "모두 보기 4" }));
    expect(list().getAllByRole("link")).toHaveLength(4);
  });
  it("접근성: 제목 하나, 이름 있는 단추·링크, 위반 없음", async () => {
    const { container } = open("/apps");
    await screen.findByText("문제 1개");
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByRole("link", { name: "내 계정" })).toBeTruthy();
    expect((await axe(container, noContrast)).violations).toEqual([]);
  });
  it("탭 순서: 본문 가기 → 제목 줄 → 본문 → 아래 탭", async () => {
    const { container } = open("/apps");
    await screen.findByText("문제 1개");
    const order = [...container.querySelectorAll<HTMLElement>("a[href], button")].map(el => el.textContent || el.getAttribute("aria-label"));
    expect(order[0]).toBe("본문으로 가기");
    expect(order[1]).toBe("내 계정");
    expect(order.slice(-3)).toEqual(["알림1건 열림", "내 앱", "설정"]);
  });
});

describe("아래 탭 이동", () => {
  it("내 앱·설정 탭으로 바뀌고, 홈이 아닌 탭에서 알림을 누르면 홈", async () => {
    open("/apps");
    await screen.findByText("문제 1개");
    fireEvent.click(tabs().getByRole("link", { name: "내 앱" }));
    expect(await screen.findByRole("heading", { level: 1, name: "내 앱" })).toBeTruthy();
    expect(path()).toBe("/apps/mine");
    expect(tabs().getByRole("link", { name: "내 앱" }).getAttribute("aria-current")).toBe("page");
    fireEvent.click(tabs().getByRole("link", { name: "설정" }));
    expect(await screen.findByRole("heading", { level: 1, name: "설정" })).toBeTruthy();
    expect(screen.getByRole("link", { name: /알림 받을 곳/ }).getAttribute("href")).toBe("/apps/notifications");
    expect(screen.getByRole("link", { name: "내 계정" }).getAttribute("href")).toBe("/account");
    expect(screen.getByRole("button", { name: "로그아웃" })).toBeTruthy();
    fireEvent.click(tabs().getByRole("link", { name: /알림/ }));
    expect(await screen.findByRole("heading", { level: 1, name: "쉽앤핑" })).toBeTruthy();
    expect(path()).toBe("/apps");
  });
  it.each([["/apps/a", "모임모아"], ["/apps/settings", "설정"], ["/apps/mine", "내 앱"], ["/apps/a/features", "기능"], ["/account", "내 계정"]])(
    "%s: 알림 탭 배지는 어디서나 모든 앱의 열린 문제 합계", async (route, heading) => {
      open(route, fake({ apps: [moim, { ...book, issues: 2 }] }));
      await screen.findAllByRole("heading", { name: heading });
      await waitFor(() => expect(tabs().getByRole("link", { name: /알림/ }).textContent).toBe("알림3건 열림"));
    });
  it.each([["/apps", "쉽앤핑"], ["/apps/mine", "내 앱"]])("%s: 처음 열면 앱 목록은 한 번만 부른다(배지와 화면이 나눠 받음)", async (route, heading) => {
    const { api } = open(route);
    await screen.findByRole("heading", { level: 1, name: heading });
    await waitFor(() => expect(tabs().getByRole("link", { name: /알림/ }).textContent).toBe("알림1건 열림"));
    expect(api.apps).toHaveBeenCalledTimes(1);
  });
  it("문제 상세에서 '문제 아님'으로 닫으면 배지를 바로 새로 읽는다", async () => {
    const { api } = open("/apps/a/issues/i");
    fireEvent.click(await screen.findByRole("button", { name: "더 보기" }));
    (api.apps as ReturnType<typeof vi.fn>).mockResolvedValue([{ ...moim, issues: 0 }, book]);
    fireEvent.click(within(screen.getByRole("dialog", { name: "더 보기" })).getByRole("button", { name: "문제 아님으로 닫기" }));
    fireEvent.click(within(screen.getByRole("alertdialog", { name: "문제 아님으로 닫을까요?" })).getByRole("button", { name: "문제 아님으로 닫기" }));
    expect(await screen.findByText("문제 아님으로 닫았어요")).toBeTruthy();
    // 앱 개요는 배지를 스스로 고치지 않으므로(홈을 거치지 않고 바로 간다), 배지가 비었다면 닫을 때 새로 읽은 것이다.
    fireEvent.click(screen.getByRole("button", { name: "더 보기" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "더 보기" })).getByRole("link", { name: "앱 개요 보기" }));
    await screen.findByRole("list", { name: "이 앱 살펴보기" });
    expect(api.apps).toHaveBeenCalledTimes(2);
    expect(document.querySelector(".ax-badge")).toBeNull();
  });
  it("앱 개요를 당겨서 새로고침하면 배지도 새로 읽는다", async () => {
    const { api } = open("/apps/a");
    await screen.findByRole("list", { name: "이 앱 살펴보기" });
    await waitFor(() => expect(tabs().getByRole("link", { name: /알림/ }).textContent).toBe("알림1건 열림"));
    (api.apps as ReturnType<typeof vi.fn>).mockResolvedValue([{ ...moim, issues: 0 }, book]);
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", y: number) =>
      fireEvent[type](window, { touches: type === "touchEnd" ? [] : [{ clientX: 100, clientY: y }] });
    touch("touchStart", 100);
    touch("touchMove", 140);
    touch("touchMove", 260);
    touch("touchEnd", 260);
    await waitFor(() => expect(document.querySelector(".ax-badge")).toBeNull());
  });
  it("열린 문제가 없으면 배지가 없다", async () => {
    open("/apps/settings", fake({ apps: [{ ...moim, issues: 0 }, book] }));
    await screen.findByRole("heading", { level: 1, name: "설정" });
    await waitFor(() => expect(document.querySelector(".ax-badge")).toBeNull());
    expect(tabs().getByRole("link", { name: /알림/ }).textContent).toBe("알림");
  });
});

describe("기록(뒤로 가기)", () => {
  const idx = () => (window.history.state as { idx?: number } | null)?.idx;
  function openBrowser(route: string, api = fake()) {
    window.history.replaceState(null, "", route);
    render(<BrowserRouter><Probe /><App api={api} ingest="https://ingest.example.invalid" appMode /></BrowserRouter>);
    return api;
  }
  it("홈 → 앱 개요에서 알림 탭을 누르면 홈을 새로 쌓지 않고 처음 홈 자리로 돌아간다", async () => {
    openBrowser("/apps");
    await screen.findByText("문제 1개");
    expect(idx()).toBe(0);
    fireEvent.click(within(screen.getByRole("list", { name: "내 앱" })).getByRole("link", { name: /독서노트/ }));
    await screen.findByRole("list", { name: "이 앱 살펴보기" });
    expect(idx()).toBe(1);
    fireEvent.click(tabs().getByRole("link", { name: /알림/ }));
    await waitFor(() => expect(path()).toBe("/apps"));
    expect(idx()).toBe(0);
  });
  it("로그아웃하면 기억한 홈 자리를 비운다(다음 로그인에서 지난 기록 자리로 돌아가지 않게)", async () => {
    openBrowser("/apps");
    await screen.findByText("문제 1개");
    expect(homeSpot()).toBe(0);
    fireEvent.click(tabs().getByRole("link", { name: "설정" }));
    fireEvent.click(await screen.findByRole("button", { name: "로그아웃" }));
    await waitFor(() => expect(path()).toBe("/login"));
    expect(homeSpot()).toBeUndefined();
  });
  it("useBack: 앱 안 기록이 있으면 한 칸 뒤로", async () => {
    openBrowser("/apps");
    await screen.findByText("문제 1개");
    fireEvent.click(within(screen.getByRole("list", { name: "내 앱" })).getByRole("link", { name: /독서노트/ }));
    await screen.findByRole("list", { name: "이 앱 살펴보기" });
    fireEvent.click(screen.getByRole("button", { name: "뒤로 가기" }));
    await waitFor(() => expect(path()).toBe("/apps"));
    expect(idx()).toBe(0);
  });
  it("useBack: 처음 연 화면이면 앱이 닫히지 않게 부모 화면으로 바꿔 끼운다", async () => {
    openBrowser("/apps/a/features");
    await screen.findByRole("heading", { level: 1, name: "기능" });
    expect(idx()).toBe(0);
    const length = window.history.length;
    fireEvent.click(screen.getByRole("button", { name: "뒤로 가기" }));
    await waitFor(() => expect(path()).toBe("/apps/a"));
    expect(idx()).toBe(0);
    expect(window.history.length).toBe(length);
  });
});

describe("당겨서 새로고침", () => {
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", x: number, y: number) =>
    fireEvent[type](window, { touches: type === "touchEnd" ? [] : [{ clientX: x, clientY: y }] });
  async function home() {
    const api = fake();
    open("/apps", api);
    await screen.findByText("문제 1개");
    await waitFor(() => expect(api.apps).toHaveBeenCalled());
    const before = (api.apps as ReturnType<typeof vi.fn>).mock.calls.length;
    return { api, before, calls: () => (api.apps as ReturnType<typeof vi.fn>).mock.calls.length };
  }
  it("맨 위에서 72px 넘게 끌어내리면 다시 불러온다", async () => {
    const { before, calls } = await home();
    touch("touchStart", 100, 100);
    touch("touchMove", 100, 140);
    touch("touchMove", 100, 260);
    expect(document.querySelector(".ax-ptr")).toBeTruthy();
    touch("touchEnd", 100, 260);
    await waitFor(() => expect(calls()).toBeGreaterThan(before));
    await waitFor(() => expect(document.querySelector(".ax-body")?.getAttribute("style") ?? "").not.toMatch(/translateY\([1-9]/));
  });
  it("조금만 끌거나 옆으로 밀면 불러오지 않는다", async () => {
    const { before, calls } = await home();
    touch("touchStart", 100, 100);
    touch("touchMove", 100, 140);
    touch("touchEnd", 100, 140);
    touch("touchStart", 100, 100);
    touch("touchMove", 260, 130);
    touch("touchMove", 300, 200);
    touch("touchEnd", 300, 200);
    await new Promise(done => setTimeout(done, 50));
    expect(calls()).toBe(before);
  });
  it("[data-no-pull] 안에서 시작한 끌기는 무시한다", async () => {
    const { before, calls } = await home();
    const zone = document.createElement("div");
    zone.setAttribute("data-no-pull", "");
    document.body.append(zone);
    fireEvent.touchStart(zone, { touches: [{ clientX: 100, clientY: 100 }] });
    touch("touchMove", 100, 300);
    touch("touchEnd", 100, 300);
    await new Promise(done => setTimeout(done, 50));
    expect(calls()).toBe(before);
    zone.remove();
  });
});

describe("앱 모드 문제 상세", () => {
  it("근거 → 해결까지 5단계 → 아래 조치 막대 하나, 아래 탭은 없다", async () => {
    open("/apps/a/issues/i");
    expect(await screen.findByRole("heading", { level: 2, name: "모임 신청에서 실패가 늘었어요" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: "모임모아" })).toBeTruthy();
    expect(screen.getByText("40건").closest("dl")?.textContent).toBe("최근 30분 사용40건실패9건");
    const steps = within(screen.getByRole("list", { name: "해결까지 5단계" }));
    expect(steps.getAllByRole("listitem").map(li => li.textContent)).toEqual(
      ["찾음 끝남", "원인 끝남", "요청문 지금 단계", "배포 남음", "확인 남음"]);
    expect(screen.getAllByRole("button", { name: /요청문 복사/ })).toHaveLength(1);
    expect(screen.queryByRole("navigation", { name: "아래 탭" })).toBeNull();
    expect(path()).toBe("/apps/a/issues/i");
  });
  it("뒤로 가기는 홈으로", async () => {
    open("/apps/a/issues/i");
    await screen.findByRole("heading", { level: 2, name: "모임 신청에서 실패가 늘었어요" });
    fireEvent.click(screen.getByRole("button", { name: "뒤로 가기" }));
    expect(await screen.findByRole("heading", { level: 1, name: "쉽앤핑" })).toBeTruthy();
    expect(path()).toBe("/apps");
  });
  it("복사하면 10ms 진동하고 다음 단계(배포)로 넘어간다", async () => {
    const writeText = vi.fn(async () => {});
    const vibrate = vi.fn();
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    Object.defineProperty(navigator, "vibrate", { configurable: true, value: vibrate });
    open("/apps/a/issues/i");
    fireEvent.click(await screen.findByRole("button", { name: "AI에 보낼 요청문 복사" }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    await waitFor(() => expect(current()).toBe("배포 지금 단계"));
    expect(vibrate).toHaveBeenCalledWith(10);
    Reflect.deleteProperty(navigator, "vibrate");
    expect(JSON.parse(localStorage.getItem("ship-ping-copied-issues") ?? "[]")).toEqual(["i"]);
  });
  it("새 버전이 보이면 '확인' 단계와 확인 진행 문장", async () => {
    const data = monitor(d => { d.verification = { version: "v2", consecutive_successes: 2, latest_duration_ms: 200, latest_success: true }; });
    open("/apps/a/issues/i", fake({ data }));
    await screen.findByRole("list", { name: "해결까지 5단계" });
    expect(current()).toBe("확인 지금 단계");
    expect(screen.getByText("업데이트 후 2건 성공, 3건 더 확인할게요.")).toBeTruthy();
  });
  it("해결된 문제는 다섯 칸이 모두 끝나고 복사 단추가 없다", async () => {
    open("/apps/a/issues/old");
    await screen.findByRole("heading", { level: 2, name: "모임 목록이 느려졌어요" });
    const steps = within(screen.getByRole("list", { name: "해결까지 5단계" }));
    expect(steps.getAllByText(/끝남/)).toHaveLength(5);
    expect(screen.queryByRole("button", { name: /요청문 복사/ })).toBeNull();
    expect(document.querySelector(".ax-cmp")?.textContent).toMatch(/^평소.+최근 30분.+/);
  });
  it("더 보기에서 문제 아님으로 닫기", async () => {
    const { api } = open("/apps/a/issues/i");
    fireEvent.click(await screen.findByRole("button", { name: "더 보기" }));
    const sheet = within(screen.getByRole("dialog", { name: "더 보기" }));
    expect(sheet.getByRole("link", { name: "앱 개요 보기" }).getAttribute("href")).toBe("/apps/a");
    fireEvent.click(sheet.getByRole("button", { name: "문제 아님으로 닫기" }));
    // 바로 닫지 않고 시트 안에서 한 번 더 묻는다(T126). 취소가 먼저 오고 초점을 받는다.
    const ask = within(screen.getByRole("alertdialog", { name: "문제 아님으로 닫을까요?" }));
    expect(ask.getByText(/24시간 동안 다시 열리지 않아요/)).toBeTruthy();
    expect(ask.getAllByRole("button").map(b => b.textContent)).toEqual(["취소", "문제 아님으로 닫기"]);
    expect(document.activeElement?.textContent).toBe("취소");
    expect(api.dismiss).not.toHaveBeenCalled();
    fireEvent.click(ask.getByRole("button", { name: "문제 아님으로 닫기" }));
    await waitFor(() => expect(api.dismiss).toHaveBeenCalledWith("i"));
    expect(await screen.findByText("문제 아님으로 닫았어요")).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
  it("닫기 확인에서 취소하면 닫지 않고 시트도 닫힌다", async () => {
    const { api } = open("/apps/a/issues/i");
    fireEvent.click(await screen.findByRole("button", { name: "더 보기" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "더 보기" })).getByRole("button", { name: "문제 아님으로 닫기" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.dismiss).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "더 보기" }).getAttribute("aria-expanded")).toBe("false");
  });
  it("살아 있음 신호 끊김은 5단계 대신 기다리는 신호를 말한다(단계·문장이 어긋나지 않게)", async () => {
    const data = monitor(d => {
      d.incidents = [{ id: "s", feature_id: null, kind: "silent", status: "open", opened_version: "v1", resolved_version: null,
        opened_at: at(30), closed_at: null, metric_at_open: null, metric_worst: null, notifications: [] }];
    });
    open("/apps/a/issues/s", fake({ data }));
    const card = within((await screen.findByRole("heading", { level: 3, name: "해결까지" })).closest("section")!);
    expect(screen.queryByRole("list", { name: "해결까지 5단계" })).toBeNull();
    expect(card.getByText(silentText("open"))).toBeTruthy();
    expect(silentText("open")).toBe("다음 살아 있음 신호를 기다리고 있어요. 같은 버전의 살아 있음 신호가 1회 도착하면 해결돼요.");
    expect(silentText("resolved")).toBe("살아 있음 신호가 다시 도착했어요.");
  });
  it("접근성: 제목 구조(h1 앱 이름 → h2 문제 → h3 카드)와 위반 없음", async () => {
    const { container } = open("/apps/a/issues/i");
    await screen.findByRole("list", { name: "해결까지 5단계" });
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getAllByRole("heading", { level: 3 }).map(h => h.textContent)).toEqual(
      expect.arrayContaining(["코딩 AI에 맡기기", "해결까지"]));
    expect((await axe(container, noContrast)).violations).toEqual([]);
  });
});

describe("앱 개요와 앱 틀 안의 웹 페이지", () => {
  it("앱 개요: 한 문장 + 열린 문제 + 이 앱 살펴보기", async () => {
    open("/apps/a");
    expect(await screen.findByRole("heading", { level: 1, name: "모임모아" })).toBeTruthy();
    const look = within(screen.getByRole("list", { name: "이 앱 살펴보기" }));
    expect(look.getAllByRole("link").map(link => link.getAttribute("href"))).toEqual(
      ["/apps/a/issues", "/apps/a/features", "/apps/a/server", "/apps/a/probes", "/apps/a/notifications"]);
    expect(within(screen.getByRole("list", { name: "열린 문제" })).getByRole("link").getAttribute("href")).toBe("/apps/a/issues/i");
    expect(tabs().getByRole("link", { name: "내 앱" }).getAttribute("aria-current")).toBe("page");
  });
  it("기록이 없으면 첫 기록을 기다리는 화면", async () => {
    const empty = monitor(d => { d.incidents = []; d.stats = []; d.versions = []; });
    open("/apps/a", fake({ data: empty }));
    expect(await screen.findByRole("heading", { name: "첫 기록을 기다리고 있어요" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "연결 다시 보기" }).getAttribute("href")).toBe("/apps/a/connect");
  });
  it("기능 목록은 웹 부품 그대로 앱 틀 안에, 뒤로 가기는 앱 개요로", async () => {
    open("/apps/a/features");
    expect(await screen.findByRole("heading", { level: 1, name: "기능" })).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "현재 위치" })?.closest(".ax-web")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "뒤로 가기" }));
    expect(await screen.findByRole("list", { name: "이 앱 살펴보기" })).toBeTruthy();
    expect(path()).toBe("/apps/a");
  });
  it("pageInfo: 제목 줄 이름과 뒤로 갈 곳", () => {
    expect(pageInfo("/apps/a/features/f", "모임모아")).toEqual({ title: "모임모아", parent: "/apps/a/features", tab: "apps" });
    expect(pageInfo("/apps/a/server")).toEqual({ title: "서버 상태", parent: "/apps/a", tab: "apps" });
    expect(pageInfo("/account")).toEqual({ title: "내 계정", parent: "/apps/settings", tab: "settings" });
    expect(pageInfo("/apps/notifications").parent).toBe("/apps/settings");
  });
});

describe("해결까지 5단계 판정", () => {
  it("단계 이름", () => expect([...stepNames]).toEqual(["찾음", "원인", "요청문", "배포", "확인"]));
  it.each([
    ["open", false, false, 2], ["open", false, true, 3], ["open", true, false, 4], ["open", true, true, 4],
    ["resolved", false, false, 5], ["quiet", false, false, null], ["dismissed", true, true, null],
  ] as const)("%s, 배포 %s, 복사 %s → %s", (state, deployed, copied, stage) => {
    expect(resolveStage(state, deployed, copied)).toBe(stage);
  });
});

describe("브라우저(웹) 화면은 그대로다", () => {
  it.each(["/apps", "/apps/a", "/apps/a/issues/i", "/apps/a/features", "/account"])(
    "%s: 앱 모드가 아니면 앱 틀이 없고 기존 화면과 같다", async route => {
      const web = open(route, fake(), false);
      await screen.findAllByRole("heading", { level: 1 });
      await waitFor(() => expect(screen.queryByRole("status", { name: undefined, busy: true })).toBeNull());
      expect(web.container.querySelector(".ax, .ax-top, .ax-nav, .ax-actbar")).toBeNull();
      expect(screen.queryByRole("navigation", { name: "아래 탭" })).toBeNull();
      expect(web.container.querySelector(".sp-shell")).toBeTruthy();
      expect(document.documentElement.hasAttribute("data-app-mode")).toBe(false);
    });
  it("CSS 규칙 읽기: 문자열·주석 안의 중괄호·쉼표·주석 표시에 속지 않는다", () => {
    const css = `[data-app-mode] .a::before { content: "}{/*"; } /* x { */
      @media (min-width: 1px) { [data-app-mode] .b[title="a,b"], [data-app-mode] :is(.c, .d) { content: '\\'}' } }
      @keyframes ax-in { from { opacity: 0 } }`;
    expect(cssRules(css)).toEqual([
      { kind: "selector", text: "[data-app-mode] .a::before" },
      { kind: "selector", text: '[data-app-mode] .b[title="a,b"]' },
      { kind: "selector", text: "[data-app-mode] :is(.c, .d)" },
      { kind: "keyframes", text: "ax-in" },
    ]);
  });
  it("앱 전용 CSS(styles/app-*.css 전부)의 모든 규칙은 [data-app-mode] 안에서만 걸린다(키프레임 이름은 ax-)", () => {
    expect(Object.keys(appCss).sort()).toEqual(expect.arrayContaining(["./styles/app-shell.css", "./styles/app-theme.css"]));
    const found = appRules();
    const selectors = found.filter(rule => rule.kind === "selector");
    expect(selectors.length).toBeGreaterThan(50);
    // 읽은 선택자는 모두 올바른 선택자다(잘못 끊겼으면 querySelector가 던진다).
    for (const rule of selectors) expect(() => document.querySelector(rule.text.replace(/::[\w-]+/g, ""))).not.toThrow();
    const outside = selectors.filter(rule => !scoped.test(rule.text));
    expect(outside).toEqual([]);
    const keyframes = found.filter(rule => rule.kind === "keyframes");
    expect(keyframes.filter(rule => !rule.text.startsWith("ax-"))).toEqual([]);
    expect(found.filter(rule => rule.kind === "other")).toEqual([]);
  });
  it.each(["/apps", "/apps/a", "/apps/a/issues/i", "/apps/mine", "/account"])(
    "%s: 앱 모드를 주지 않으면(jsdom의 브라우저 탭) 앱 틀이 없고 앱 CSS가 걸리지 않는다", async route => {
      const web = render(<MemoryRouter initialEntries={[route]}><Probe /><App api={fake()} ingest="https://ingest.example.invalid" /></MemoryRouter>);
      await screen.findAllByRole("heading", { level: 1 });
      // 앱 CSS 규칙은 모두 [data-app-mode] 아래에만 있으므로(위 검사), 이 표시가 없으면 어느 규칙도 걸리지 않는다.
      expect(document.documentElement.hasAttribute("data-app-mode")).toBe(false);
      expect(document.querySelector("[data-app-mode]")).toBeNull();
      expect(web.container.querySelector(".ax, .ax-top, .ax-nav, .ax-actbar, .ax-badge, .ax-web")).toBeNull();
    });
  it("웹 문제 상세는 예전처럼 본문 복사 + 아래 고정 복사, 위치 줄, 웹 머리말", async () => {
    open("/apps/a/issues/i", fake(), false);
    await screen.findByRole("heading", { level: 1, name: webIssueTitle });
    expect(screen.getAllByRole("button", { name: "AI 조사 요청문 복사" })).toHaveLength(2);
    expect(screen.getByRole("navigation", { name: "현재 위치" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "해결까지 5단계" })).toBeNull();
  });
});

describe("/apps 바로 아래 고정 경로(T126: 앱 모드에서 :id가 앱 ID로 잡던 문제)", () => {
  // 고정 경로, 그 화면의 h1, 앱 모드 제목 줄
  const fixed = [["/apps/notifications", "알림 설정"], ["/apps/new", "앱 등록"], ["/apps/phone", "휴대폰으로 알림 받기"]] as const;
  it.each(fixed)("앱 모드 %s: 앱 개요(오류 화면)가 아니라 그 화면을 앱 틀 안에 그린다", async (route, heading) => {
    const { api } = open(route);
    expect(await screen.findByRole("heading", { level: 1, name: heading })).toBeTruthy();
    expect(document.querySelector(".ax-web")).toBeTruthy();
    expect(screen.queryByText("기록을 불러오지 못했어요")).toBeNull();
    // 고정 경로 이름으로 앱 기록을 부르지 않는다.
    expect(api.monitor).not.toHaveBeenCalledWith(route.slice("/apps/".length));
    expect(path()).toBe(route);
  });
  it("앱 틀 안 웹 페이지 제목이 제목 줄과 같으면 화면에서만 숨기고(h1은 남김), 다르면 그대로 둔다", async () => {
    open("/apps/notifications");
    expect(await screen.findByRole("heading", { level: 1, name: "알림 설정" })).toBeTruthy();
    expect(document.querySelector(".ax-top .ax-title")?.textContent).toBe("알림 설정");
    await waitFor(() => expect(document.querySelector(".ax-web")?.classList.contains("same-title")).toBe(true));
    cleanup();
    open("/apps/a/features");
    await screen.findByRole("heading", { level: 1, name: "기능" });
    await waitFor(() => expect(document.querySelector(".ax-top .ax-title")?.textContent).toBe("모임모아"));
    expect(document.querySelector(".ax-web")?.classList.contains("same-title")).toBe(false);
  });
  it.each(fixed)("웹 %s: 같은 화면을 웹 틀 안에 그린다", async (route, heading) => {
    const { api, container } = open(route, fake(), false);
    expect(await screen.findByRole("heading", { level: 1, name: heading })).toBeTruthy();
    expect(container.querySelector(".sp-shell")).toBeTruthy();
    expect(container.querySelector(".ax")).toBeNull();
    expect(api.monitor).not.toHaveBeenCalledWith(route.slice("/apps/".length));
    expect(path()).toBe(route);
  });
  it("앱 모드: 설정 → '알림 받을 곳', 내 앱 → '앱 등록하기'를 누르면 그 화면이 열린다", async () => {
    open("/apps/settings");
    fireEvent.click(await screen.findByRole("link", { name: /알림 받을 곳/ }));
    expect(await screen.findByRole("heading", { level: 1, name: "알림 설정" })).toBeTruthy();
    expect(path()).toBe("/apps/notifications");
    cleanup();
    open("/apps/mine");
    fireEvent.click(await screen.findByRole("link", { name: "앱 등록하기" }));
    expect(await screen.findByRole("heading", { level: 1, name: "앱 등록" })).toBeTruthy();
    expect(path()).toBe("/apps/new");
  });
  it("앱 모드 화면의 링크가 가리키는 /apps 한 칸 경로는 모두 고정 경로이거나 앱 ID다", async () => {
    const seen = new Set<string>();
    for (const route of ["/apps", "/apps/mine", "/apps/settings", "/apps/new", "/apps/notifications", "/apps/a"]) {
      open(route);
      await screen.findAllByRole("heading", { level: 1 });
      await waitFor(() => expect(screen.queryByRole("status", { busy: true })).toBeNull());
      for (const link of document.querySelectorAll<HTMLAnchorElement>("a[href^='/apps/']")) {
        const one = link.getAttribute("href")!.match(/^\/apps\/([^/#?]+)$/)?.[1];
        if (one) seen.add(one);
      }
      cleanup();
    }
    const appIds = new Set([moim.id, book.id]);
    expect([...seen].filter(name => !appIds.has(name)).sort()).toEqual(["mine", "new", "notifications", "phone", "settings"]);
  });
  it("웹에서 앱 모드 탭 주소(/apps/mine·/apps/settings)를 열면 앱 ID로 읽지 않고 맞는 화면으로 보낸다", async () => {
    const { api } = open("/apps/mine", fake(), false);
    await waitFor(() => expect(path()).toBe("/apps"));
    cleanup();
    open("/apps/settings", api, false);
    await waitFor(() => expect(path()).toBe("/account"));
    expect(api.monitor).not.toHaveBeenCalledWith("mine");
    expect(api.monitor).not.toHaveBeenCalledWith("settings");
  });
});

describe("더 보기 시트와 뒤로 가기(T126)", () => {
  function openBrowser(route: string, api = fake()) {
    window.history.replaceState(null, "", route);
    render(<BrowserRouter><Probe /><App api={api} ingest="https://ingest.example.invalid" appMode /></BrowserRouter>);
    return api;
  }
  const idx = () => (window.history.state as { idx?: number } | null)?.idx;
  it("시트를 열면 기록을 한 칸 쌓고, 뒤로 가기는 화면을 떠나지 않고 시트만 닫는다", async () => {
    openBrowser("/apps/a/issues/i");
    const more = await screen.findByRole("button", { name: "더 보기" });
    await waitFor(() => expect(path()).toBe("/apps/a/issues/i"));
    const before = idx()!;
    fireEvent.click(more);
    expect(await screen.findByRole("dialog", { name: "더 보기" })).toBeTruthy();
    expect(idx()).toBe(before + 1);
    window.history.back();
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "더 보기" })).toBeNull());
    expect(path()).toBe("/apps/a/issues/i");
    expect(idx()).toBe(before);
    expect(screen.getByRole("heading", { level: 2, name: "모임 신청에서 실패가 늘었어요" })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "더 보기" })));
  });
  it("시트의 닫기 단추도 쌓은 기록을 되돌린다(같은 화면이 두 번 쌓이지 않게)", async () => {
    openBrowser("/apps/a/issues/i");
    fireEvent.click(await screen.findByRole("button", { name: "더 보기" }));
    await screen.findByRole("dialog", { name: "더 보기" });
    const opened = idx()!;
    fireEvent.click(within(screen.getByRole("dialog", { name: "더 보기" })).getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "더 보기" })).toBeNull());
    expect(idx()).toBe(opened - 1);
  });
  it("시트의 '앱 개요 보기'는 시트 자리를 바꿔 끼워, 앱 개요에서 뒤로 가면 시트 없는 문제 상세", async () => {
    openBrowser("/apps/a/issues/i");
    fireEvent.click(await screen.findByRole("button", { name: "더 보기" }));
    const opened = idx()!;
    fireEvent.click(within(await screen.findByRole("dialog", { name: "더 보기" })).getByRole("link", { name: "앱 개요 보기" }));
    await screen.findByRole("list", { name: "이 앱 살펴보기" });
    expect(idx()).toBe(opened);
    window.history.back();
    await screen.findByRole("heading", { level: 2, name: "모임 신청에서 실패가 늘었어요" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("배지와 회원 바뀜(T126)", () => {
  it("회원이 바뀌면 지난 회원의 앱 목록 요청을 나눠 받지 않고, 늦게 온 답이 배지를 덮지 않는다", async () => {
    let resolveOld!: (apps: AppSummary[]) => void;
    let emit!: (id: string | null, recovery?: boolean) => void;
    const api = fake();
    (api as unknown as { listen: unknown }).listen = (cb: typeof emit) => { emit = cb; return () => {}; };
    (api.apps as ReturnType<typeof vi.fn>)
      .mockImplementationOnce(() => new Promise<AppSummary[]>(resolve => { resolveOld = resolve; }))
      .mockResolvedValue([moim]);
    open("/apps/settings", api);
    await screen.findByRole("heading", { level: 1, name: "설정" });
    await waitFor(() => expect(resolveOld).toBeTypeOf("function"));
    emit("other");
    await waitFor(() => expect(tabs().getByRole("link", { name: /알림/ }).textContent).toBe("알림1건 열림"));
    resolveOld([{ ...moim, issues: 5 }]);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(tabs().getByRole("link", { name: /알림/ }).textContent).toBe("알림1건 열림");
  });
});

describe("제목 줄 경계와 당겨서 새로고침 범위(T126)", () => {
  it("본문이 스크롤되면 제목 줄 아래 경계를 긋고, 맨 위로 오면 지운다", async () => {
    open("/apps/settings");
    await screen.findByRole("heading", { level: 1, name: "설정" });
    const top = document.querySelector(".ax-top")!;
    expect(top.classList.contains("is-scrolled")).toBe(false);
    Object.defineProperty(window, "scrollY", { configurable: true, value: 120 });
    // 브라우저는 문서 스크롤 때 document에서 scroll을 쏘고 window까지 올라온다(본문 .ax는 스크롤 상자가 아님).
    document.dispatchEvent(new Event("scroll", { bubbles: true }));
    await waitFor(() => expect(top.classList.contains("is-scrolled")).toBe(true));
    Object.defineProperty(window, "scrollY", { configurable: true, value: 0 });
    fireEvent.scroll(window);
    await waitFor(() => expect(top.classList.contains("is-scrolled")).toBe(false));
  });
  it("Chrome 기본 당겨서 새로고침은 앱 모드 문서(html·body)에서만 막는다", () => {
    const declared = Object.values(appCss).join("\n");
    const rule = stripComments(declared).match(/([^{}]*)\{[^}]*overscroll-behavior-y:\s*contain[^}]*\}/)?.[1] ?? "";
    expect(splitSelectors(rule.trim()).sort()).toEqual(["html[data-app-mode]", "html[data-app-mode] body"]);
    // 웹 CSS는 문서 전체(html·body)의 당김 동작을 바꾸지 않는다.
    const allCss = import.meta.glob<string>("./styles/*.css", { query: "?raw", import: "default", eager: true });
    const webCss = Object.entries(allCss).filter(([file]) => !file.startsWith("./styles/app-"));
    expect(webCss.length).toBeGreaterThan(5);
    for (const [, css] of webCss)
      expect(stripComments(css)).not.toMatch(/(^|[},]\s*)(html|body|:root)\s*(,[^{]*)?\{[^}]*overscroll-behavior/);
  });
});
