import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { BrowserRouter, MemoryRouter, useLocation } from "react-router-dom";
import { axe } from "vitest-axe";
import { App } from "./App";
import { useContext, type ContextType } from "react";
import { act } from "@testing-library/react";
import { AppBadgeProvider, appDetails, appVerdict, BadgeContext, badgeText, pageInfo, resolveStage, silentText, stepNames } from "./AppMode";
import { closedLine, details, dismissScope, dismissWarn } from "./incident-view";
import type { AiReportApi, AiReportState } from "./ai-report-api";
import { promptHint } from "./AiReport";
import { homeSpot } from "./app-history";
import type { AppSummary, Gateway } from "./data";
import type { Incident, Monitor } from "./monitor-data";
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
const trouble = (id = "i", minutes = 12, change: Partial<Incident> = {}): Incident => ({ id, feature_id: "f", kind: "failure", status: "open", opened_version: "v1", resolved_version: null,
  opened_at: at(minutes), closed_at: null, metric_at_open: { total: 40, failures: 9 }, metric_worst: null, notifications: [], ...change });
const moim: AppSummary = { id: "a", name: "모임모아", first_record_at: at(600), created_at: at(900), issues: 1, last: at(1),
  open: [{ incident: trouble(), feature: { id: "f", name: "모임 신청", method: "GET", route: "/f", slow_threshold_ms: 5000, baselines: null } }] };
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
// jsdom은 굵은 글자 경계에 빈칸을 넣어 이름을 셈한다
const webIssueTitle = /^모임 신청이 40번 중 9번 실패 ?했어요$/;
// V2-T16: 첫 화면 제목은 숫자가 든 한 문장이고, 예전에 바로 보이던 정보는 '더 알아보기' 판의 칸 안에 있다.
const sceneTitle = "모임 신청이 40번 중 9번 실패했어요";
/** 제목 이름. 시험 환경은 굵은 글(b)의 표시 방식을 몰라 이름을 셀 때 빈칸을 하나 넣는다. */
const sceneName = /^모임 신청이 40번 중 9번 실패 ?했어요$/;
/** 닫고 나면 서버가 닫힌 문제를 준다: 닫았다는 말은 새로 읽은 문제의 제목이 한다. */
const dismissedData = () => monitor(d => { d.incidents[0] = { ...d.incidents[0], status: "dismissed", closed_at: at(0) }; });
const solvedTitle = "모임 목록이 다시 빨라졌어요";
const moreButton = () => screen.findByRole("button", { name: "더 알아보기" });
/** 판을 열고(열려 있으면 첫 칸으로 돌아가) 한 칸으로 들어간다. */
async function look(row?: "왜 이렇게 봤나요?" | "지금 상태" | "보낼 요청문") {
  if (!screen.queryByRole("dialog")) fireEvent.click(await moreButton());
  const tray = within(await screen.findByRole("dialog", { name: "더 알아보기" }));
  const back = tray.queryByRole("button", { name: "뒤로" });
  if (back) fireEvent.click(back);
  if (row) fireEvent.click(tray.getByRole("button", { name: new RegExp("^" + row.replace("?", "\\?")) }));
  return tray;
}
const clearSky = () => document.querySelector(".ax-sky.is-clear");
const noContrast ={ rules: { "color-contrast": { enabled: false } } };

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("앱 모드 홈(첫 탭)", () => {
  it("머리 띠의 한 문장, 모든 앱의 열린 문제, 내 앱을 보여 준다", async () => {
    const { api } = open("/apps");
    expect(await screen.findByRole("heading", { level: 1, name: "쉽앤핑" })).toBeTruthy();
    expect(await screen.findByRole("heading", { level: 2, name: "모임모아에 문제가 생겼어요" })).toBeTruthy();
    expect(screen.getByText("모임 신청이 40번 중 9번 실패했어요. 12분째예요.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "문제 보기" }).getAttribute("href")).toBe("/apps/a/issues/i");
    // 문제가 하나면 첫 문장과 단추가 그 문제라 목록을 되풀이하지 않는다(V2-T19)
    expect(screen.queryByRole("list", { name: "열린 문제" })).toBeNull();
    const mine = within(screen.getByRole("list", { name: "내 앱" }));
    expect(mine.getByRole("link", { name: /독서노트.*기록이 오고 있어요/ }).getAttribute("href")).toBe("/apps/b");
    // 열린 문제는 앱 목록의 답에 들어 있어 앱마다 기록(monitor)을 따로 읽지 않는다(V2-T19)
    expect(api.monitor).not.toHaveBeenCalled();
  });
  it("아래 탭 3칸(홈·내 앱·설정), 홈 칸에 열린 문제 수(T127 M5: 첫 탭은 '홈')", async () => {
    open("/apps");
    await screen.findByText("문제 1개");
    const links = tabs().getAllByRole("link");
    expect(links.map(link => link.textContent)).toEqual(["홈, 1건 열림", "내 앱", "설정"]);
    // 화면 낭독기 이름은 탭 이름과 배지 사이를 끊어 읽는다(T127 수정1: '홈1건 열림'이 아니라 '홈, 1건 열림')
    // jsdom의 이름 계산은 브라우저와 달리 요소 사이에 빈칸을 넣어 '홈 , 1 건 열림'이 되므로 빈칸은 느슨하게 본다.
    expect(tabs().getByRole("link", { name: /^홈\s*,\s*1\s*건 열림$/ })).toBe(links[0]);
    expect(links[0].getAttribute("aria-current")).toBe("page");
  });
  it("홈 배지는 99를 넘으면 99+로 줄이고 화면 낭독기에는 실제 수(T127 L5)", async () => {
    expect([badgeText(7), badgeText(99), badgeText(100), badgeText(12345)]).toEqual(["7", "99", "99+", "99+"]);
    open("/apps", fake({ apps: [{ ...moim, issues: 120 }] }));
    await waitFor(() => expect(document.querySelector(".ax-badge [aria-hidden]")?.textContent).toBe("99+"));
    const badge = document.querySelector<HTMLElement>(".ax-badge")!;
    expect(badge.querySelector(".sp-vh")?.textContent).toBe(", 120건 열림");
    expect(tabs().getByRole("link", { name: /^홈\s*,\s*120건 열림$/ })).toBeTruthy();
  });
  it("홈 보조 문장은 마지막 기록과 확인한 때이고, 홈 구역 단추 이름은 '앱 등록하기'(T127 10장·L2)", async () => {
    open("/apps", fake({ apps: [{ ...moim, issues: 0 }, book] }));
    await screen.findByRole("heading", { level: 2, name: "앱 2개 모두 열린 문제가 없어요" });
    expect(document.querySelector(".ax-why")?.textContent).toMatch(/^마지막 기록은 1분 전이에요\. (오전|오후)\u00a0\d+:\d\d에 확인했어요\.$/);
    expect(screen.getByRole("link", { name: "앱 등록하기" }).getAttribute("href")).toBe("/apps/new");
  });
  it("오류 화면은 앱 안에서 브라우저로 가라고 하지 않는다(T127 L1)", async () => {
    const api = fake();
    (api.apps as ReturnType<typeof vi.fn>).mockRejectedValue(Error("offline"));
    open("/apps", api);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).not.toMatch(/브라우저/);
    expect(alert.textContent).toMatch(/잠시 뒤 다시 열어 주세요/);
  });
  it("실패 이유를 알면 할 일을 그 이유에 맞게 안내한다(T149)", async () => {
    const api = fake();
    (api.apps as ReturnType<typeof vi.fn>).mockRejectedValue({ status: 401, code: "PGRST303", message: "JWT expired" });
    open("/apps", api);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("로그인이 만료됐어요. 다시 로그인해 주세요.");
    expect(alert.textContent).not.toMatch(/JWT|새로고침/);
    // T150(T149 제안 P4): 만료면 '다시 로그인'이 주 행동, 다시 불러오기는 회색 단추.
    const [relogin, again] = within(alert).getAllByRole("button");
    expect(relogin.textContent).toBe("다시 로그인");
    expect(again.classList.contains("tonal")).toBe(true);
    fireEvent.click(relogin);
    await waitFor(() => expect(api.logout).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(sessionStorage.getItem("ship-ping-login-return")).toBe("/apps"));
    sessionStorage.clear();
  });
  it("아래 탭 화면은 미끄러져 들어오지 않고, 뒤로 단추가 있는 상세 화면만 움직인다(T127 M4)", async () => {
    open("/apps");
    await screen.findByText("문제 1개");
    expect(document.querySelector(".ax-body")?.classList.contains("ax-enter")).toBe(false);
    cleanup();
    open("/apps/a");
    await screen.findByRole("list", { name: "이 앱 살펴보기" });
    expect(document.querySelector(".ax-body")?.classList.contains("ax-enter")).toBe(true);
  });
  it("아이콘: 설정 탭은 톱니(cog), 앱 개요의 앱 설정은 조절 막대(tune) — 해 모양 gear를 쓰지 않는다(T127 M6)", async () => {
    open("/apps/a");
    await screen.findByRole("list", { name: "이 앱 살펴보기" });
    const d = (el: Element | null) => el?.querySelector("path")?.getAttribute("d");
    const settingsTab = d(tabs().getByRole("link", { name: "설정" }));
    const appSettings = d(screen.getByRole("link", { name: "앱 설정" }));
    expect(settingsTab).toMatch(/^M9\.93 4\.79/);
    expect(appSettings).toBe("M4 7h9 M17 7h3 M4 17h3 M11 17h9 M15 5v4 M9 15v4");
  });
  it("열린 문제가 없으면 웃는 양과 '열린 문제가 없어요'", async () => {
    open("/apps", fake({ apps: [{ ...moim, issues: 0 }, book] }));
    expect(await screen.findByRole("heading", { level: 2, name: "앱 2개 모두 열린 문제가 없어요" })).toBeTruthy();
    expect(document.querySelector(".ax-sky.is-clear")).toBeTruthy();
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
    expect(screen.getByRole("heading", { level: 2, name: "모임모아에 문제가 생겼어요" })).toBeTruthy();
    expect(screen.getByRole("list", { name: "내 앱" })).toBeTruthy();
    vi.restoreAllMocks();
  });
  it("열린 문제가 3개를 넘으면 3개만 보이고 모두 보기로 펼친다", async () => {
    open("/apps", fake({ apps: [{ ...moim, issues: 4, open: [1, 2, 3, 4].map(n => ({ ...moim.open![0], incident: trouble("i" + n, n) })) }] }));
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
    expect(order.slice(-3)).toEqual(["홈, 1건 열림", "내 앱", "설정"]);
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
    // 줄 이름이 여는 화면 제목('알림 설정')과 같다(T128).
    expect(screen.getByRole("link", { name: /^알림 설정/ }).getAttribute("href")).toBe("/apps/notifications");
    expect(screen.queryByText("알림 받을 곳")).toBeNull();
    expect(screen.getByRole("link", { name: "내 계정" }).getAttribute("href")).toBe("/account");
    expect(screen.getByRole("button", { name: "로그아웃" })).toBeTruthy();
    fireEvent.click(tabs().getByRole("link", { name: /^홈/ }));
    expect(await screen.findByRole("heading", { level: 1, name: "쉽앤핑" })).toBeTruthy();
    expect(path()).toBe("/apps");
  });
  it.each([["/apps/a", "모임모아"], ["/apps/settings", "설정"], ["/apps/mine", "내 앱"], ["/apps/a/features", "기능"], ["/account", "내 계정"]])(
    "%s: 알림 탭 배지는 어디서나 모든 앱의 열린 문제 합계", async (route, heading) => {
      open(route, fake({ apps: [moim, { ...book, issues: 2 }] }));
      await screen.findAllByRole("heading", { name: heading });
      await waitFor(() => expect(tabs().getByRole("link", { name: /^홈/ }).textContent).toBe("홈, 3건 열림"));
    });
  it.each([["/apps", "쉽앤핑"], ["/apps/mine", "내 앱"]])("%s: 처음 열면 앱 목록은 한 번만 부른다(배지와 화면이 나눠 받음)", async (route, heading) => {
    const { api } = open(route);
    await screen.findByRole("heading", { level: 1, name: heading });
    await waitFor(() => expect(tabs().getByRole("link", { name: /^홈/ }).textContent).toBe("홈, 1건 열림"));
    expect(api.apps).toHaveBeenCalledTimes(1);
  });
  it("문제 상세에서 '문제 아님'으로 닫으면 배지를 바로 새로 읽는다", async () => {
    const { api } = open("/apps/a/issues/i");
    fireEvent.click(await screen.findByRole("button", { name: "더 알아보기" }));
    api.dismiss.mockImplementation(async () => { api.monitor.mockResolvedValue(dismissedData()); });
    (api.apps as ReturnType<typeof vi.fn>).mockResolvedValue([{ ...moim, issues: 0 }, book]);
    fireEvent.click(within(screen.getByRole("dialog", { name: "더 알아보기" })).getByRole("button", { name: "문제 아님으로 닫기" }));
    fireEvent.click(within(screen.getByRole("alertdialog", { name: "문제 아님으로 닫을까요?" })).getByRole("button", { name: "문제 아님으로 닫기" }));
    expect(await screen.findByText("문제 아님으로 닫았어요", { selector: "h2 b" })).toBeTruthy();
    // 앱 개요는 배지를 스스로 고치지 않으므로(홈을 거치지 않고 바로 간다), 배지가 비었다면 닫을 때 새로 읽은 것이다.
    fireEvent.click(screen.getByRole("button", { name: "더 알아보기" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "더 알아보기" })).getByRole("link", { name: "앱 개요 보기" }));
    await screen.findByRole("list", { name: "이 앱 살펴보기" });
    expect(api.apps).toHaveBeenCalledTimes(2);
    expect(document.querySelector(".ax-badge")).toBeNull();
  });
  it("앱 개요를 당겨서 새로고침하면 배지도 새로 읽는다", async () => {
    const { api } = open("/apps/a");
    await screen.findByRole("list", { name: "이 앱 살펴보기" });
    await waitFor(() => expect(tabs().getByRole("link", { name: /^홈/ }).textContent).toBe("홈, 1건 열림"));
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
    expect(tabs().getByRole("link", { name: /^홈/ }).textContent).toBe("홈");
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
    fireEvent.click(tabs().getByRole("link", { name: /^홈/ }));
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
  it("표시는 제목 줄 뒤가 아니라 바로 아래 제자리에서 커지며 나타난다(T128: 제목 줄에 가려짐)", async () => {
    await home();
    touch("touchStart", 100, 100);
    touch("touchMove", 100, 110);
    touch("touchMove", 100, 136);
    const ptr = document.querySelector<HTMLElement>(".ax-ptr")!;
    // 36px 끌면 반쯤: 위로 밀어 올리는 이동 없이 크기·투명도만 자란다.
    expect(ptr.style.transform).toMatch(/^scale\(0\.7\) rotate\(144deg\)$/);
    expect(Number(ptr.style.opacity)).toBeCloseTo(.5);
    touch("touchMove", 100, 260);
    expect(ptr.style.transform).toMatch(/^scale\(1\)/);
    touch("touchEnd", 100, 260);
    const css = stripComments(appCss["./styles/app-shell.css"]);
    const rule = css.match(/\[data-app-mode\] \.ax-ptr \{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toMatch(/top: calc\(var\(--app-topbar\) \+ env\(safe-area-inset-top, 0px\) \+ 8px\)/);
  });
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
  it("첫 화면은 제목 한 문장과 단추 둘, 숫자와 5단계는 지금 상태 칸, 아래 탭은 없다", async () => {
    open("/apps/a/issues/i");
    expect(await screen.findByRole("heading", { level: 2, name: sceneName })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: "모임모아" })).toBeTruthy();
    expect(screen.queryByText("40건")).toBeNull();
    await look("지금 상태");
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
    await screen.findByRole("heading", { level: 2, name: sceneName });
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
    fireEvent.click(await screen.findByRole("button", { name: "요청문 복사하기" }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    await look("지금 상태");
    await waitFor(() => expect(current()).toBe("배포 지금 단계"));
    expect(vibrate).toHaveBeenCalledWith(10);
    Reflect.deleteProperty(navigator, "vibrate");
    expect(JSON.parse(localStorage.getItem("ship-ping-copied-issues") ?? "[]")).toEqual(["i"]);
  });
  it("새 버전이 보이면 '확인' 단계와 확인 진행 문장", async () => {
    const data = monitor(d => { d.verification = { version: "v2", consecutive_successes: 2, latest_duration_ms: 200, latest_success: true }; });
    open("/apps/a/issues/i", fake({ data }));
    await look("지금 상태");
    expect(current()).toBe("확인 지금 단계");
    expect(screen.getByText("업데이트 후 2건 성공, 3건 더 확인할게요.")).toBeTruthy();
  });
  it("해결된 문제는 다섯 칸이 모두 끝나고 복사 단추가 없다", async () => {
    open("/apps/a/issues/old");
    await screen.findByRole("heading", { level: 2, name: solvedTitle });
    await look("지금 상태");
    const steps = within(screen.getByRole("list", { name: "해결까지 5단계" }));
    expect(steps.getAllByText(/끝남/)).toHaveLength(5);
    expect(screen.queryByRole("button", { name: /요청문 복사/ })).toBeNull();
    expect(document.querySelector(".ax-cmp")?.textContent).toMatch(/^평소.+최근 30분.+/);
  });
  it("더 알아보기에서 문제 아님으로 닫기", async () => {
    const { api } = open("/apps/a/issues/i");
    api.dismiss.mockImplementation(async () => { api.monitor.mockResolvedValue(dismissedData()); });
    fireEvent.click(await screen.findByRole("button", { name: "더 알아보기" }));
    const sheet = within(screen.getByRole("dialog", { name: "더 알아보기" }));
    expect(sheet.getByRole("link", { name: "앱 개요 보기" }).getAttribute("href")).toBe("/apps/a");
    fireEvent.click(sheet.getByRole("button", { name: "문제 아님으로 닫기" }));
    // 바로 닫지 않고 시트 안에서 한 번 더 묻는다(T126). 취소가 먼저 오고 초점을 받는다.
    const ask = within(screen.getByRole("alertdialog", { name: "문제 아님으로 닫을까요?" }));
    expect(ask.getByText(/24시간 동안 다시 열리지 않아요/)).toBeTruthy();
    expect(ask.getAllByRole("button").map(b => b.getAttribute("aria-label") ?? b.textContent)).toEqual(["닫기", "취소", "문제 아님으로 닫기"]);
    await waitFor(() => expect(document.activeElement?.textContent).toBe("취소"));
    expect(api.dismiss).not.toHaveBeenCalled();
    fireEvent.click(ask.getByRole("button", { name: "문제 아님으로 닫기" }));
    await waitFor(() => expect(api.dismiss).toHaveBeenCalledWith("i"));
    expect(await screen.findByText("문제 아님으로 닫았어요", { selector: "h2 b" })).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
  it("닫기 확인에서 취소하면 닫지 않고 시트도 닫힌다", async () => {
    const { api } = open("/apps/a/issues/i");
    fireEvent.click(await screen.findByRole("button", { name: "더 알아보기" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "더 알아보기" })).getByRole("button", { name: "문제 아님으로 닫기" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.dismiss).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "더 알아보기" }).getAttribute("aria-expanded")).toBe("false");
  });
  it("살아 있음 신호 끊김은 5단계 대신 기다리는 신호를 말한다(단계·문장이 어긋나지 않게)", async () => {
    const data = monitor(d => {
      d.incidents = [{ id: "s", feature_id: null, kind: "silent", status: "open", opened_version: "v1", resolved_version: null,
        opened_at: at(30), closed_at: null, metric_at_open: null, metric_worst: null, notifications: [] }];
    });
    open("/apps/a/issues/s", fake({ data }));
    await look("지금 상태");
    const card = within(screen.getByRole("heading", { level: 3, name: "해결까지" }).closest("section")!);
    expect(screen.queryByRole("list", { name: "해결까지 5단계" })).toBeNull();
    expect(card.getByText(silentText("open"))).toBeTruthy();
    expect(silentText("open")).toBe("다음 살아 있음 신호를 기다리고 있어요. 같은 버전의 살아 있음 신호가 1회 도착하면 해결돼요.");
    expect(silentText("resolved")).toBe("살아 있음 신호가 다시 도착했어요.");
  });
  it("접근성: 제목 구조(h1 앱 이름 → h2 문제, 판은 h2 칸 → h3 카드)와 위반 없음", async () => {
    const { container } = open("/apps/a/issues/i");
    await moreButton();
    expect(screen.getAllByRole("heading").map(h => h.tagName + " " + h.textContent)).toEqual(["H1 모임모아", "H2 " + sceneTitle]);
    expect((await axe(container, noContrast)).violations).toEqual([]);
    for (const [row, card] of [["왜 이렇게 봤나요?", "원인을 아직 가리지 못했어요"], ["지금 상태", "해결까지"]] as const) {
      const tray = await look(row);
      expect(tray.getAllByRole("heading").map(h => h.tagName + " " + h.textContent)).toEqual(["H2 " + row, "H3 " + card]);
      expect((await axe(container, noContrast)).violations).toEqual([]);
    }
  });
});

describe("앱 개요와 앱 틀 안의 웹 페이지", () => {
  it("앱 개요: 한 문장 + 문제로 가는 단추 + 이 앱 살펴보기", async () => {
    open("/apps/a");
    expect(await screen.findByRole("heading", { level: 1, name: "모임모아" })).toBeTruthy();
    const look = within(screen.getByRole("list", { name: "이 앱 살펴보기" }));
    expect(look.getAllByRole("link").map(link => link.getAttribute("href"))).toEqual(
      ["/apps/a/features", "/apps/a/server", "/apps/a/issues", "/apps/a/probes", "/apps/a/notifications"]);
    expect(screen.getByRole("link", { name: "문제 보기" }).getAttribute("href")).toBe("/apps/a/issues/i");
    expect(tabs().getByRole("link", { name: "내 앱" }).getAttribute("aria-current")).toBe("page");
  });
  it("기록이 없으면 첫 기록을 기다리는 화면", async () => {
    const empty = monitor(d => { d.incidents = []; d.stats = []; d.versions = []; });
    open("/apps/a", fake({ data: empty }));
    expect(await screen.findByRole("heading", { name: "첫 기록을 기다리고 있어요" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "연결 확인하기" }).getAttribute("href")).toBe("/apps/a/connect");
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
      expect(web.container.querySelector(".ax, .ax-top, .ax-nav, .ax-tray")).toBeNull();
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
      expect(web.container.querySelector(".ax, .ax-top, .ax-nav, .ax-tray, .ax-badge, .ax-web")).toBeNull();
      // 하늘은 웹의 문제 화면(V2-T17)과 첫 화면, 개요(V2-T19)도 쓴다. 다른 웹 화면에는 없다
      expect(!!web.container.querySelector(".ax-sky")).toBe(route !== "/account");
    });
  it("웹 문제 상세는 복사 단추 하나와 위치 줄이 있고 앱 모드의 5단계는 없다", async () => {
    open("/apps/a/issues/i", fake(), false);
    await screen.findByRole("heading", { level: 1, name: webIssueTitle });
    expect(screen.getAllByRole("button", { name: /요청문 복사/ })).toHaveLength(1);
    expect(screen.getByRole("navigation", { name: "현재 위치" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "해결까지 5단계" })).toBeNull();
  });
  it("T153: 기록 끊김 문제 상세의 복사 단추는 AI 조사를 말하지 않는다", async () => {
    const data = monitor(d => {
      d.incidents = [{ id: "s", feature_id: null, kind: "silent", status: "open", opened_version: "v1", resolved_version: null,
        opened_at: at(20), closed_at: null, metric_at_open: null, metric_worst: null, notifications: [] }];
    });
    open("/apps/a/issues/s", fake({ data }), false);
    await screen.findAllByRole("heading", { level: 1 });
    expect((await screen.findAllByRole("button", { name: "요청문 복사하기" })).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: /AI 조사 요청문 복사/ })).toBeNull();
  });
});

describe("/apps 바로 아래 고정 경로(T126: 앱 모드에서 :id가 앱 ID로 잡던 문제)", () => {
  // 고정 경로, 그 화면의 h1, 앱 모드 제목 줄
  const fixed = [["/apps/notifications", "알림 설정"], ["/apps/new", "앱 등록"], ["/apps/phone", "휴대폰으로 알림 받기"]] as const;
  // /apps/phone(휴대폰 설치 안내)은 앱 모드에서 알림 설정으로 보낸다(T128 N2). 아래 따로 본다.
  it.each(fixed.filter(([route]) => route !== "/apps/phone"))("앱 모드 %s: 앱 개요(오류 화면)가 아니라 그 화면을 앱 틀 안에 그린다", async (route, heading) => {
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
  it("앱 모드 /apps/phone: 휴대폰 설치 안내(QR) 대신 알림 설정을 앱 틀 안에 연다(T128 N2)", async () => {
    const { api } = open("/apps/phone");
    expect(await screen.findByRole("heading", { level: 1, name: "알림 설정" })).toBeTruthy();
    await waitFor(() => expect(path()).toBe("/apps/notifications"));
    expect(document.querySelector(".ax-top .ax-title")?.textContent).toBe("알림 설정");
    expect(screen.queryByRole("img", { name: /QR 코드/ })).toBeNull();
    expect(screen.queryByText("휴대폰에서 열기")).toBeNull();
    expect(api.monitor).not.toHaveBeenCalledWith("phone");
  });
  it("앱 모드: '휴대폰으로 알림 받기' 링크 대신 알림 설정은 숨기고, 앱 등록은 '이 휴대폰 알림 켜기'(T128)", async () => {
    open("/apps/notifications");
    await screen.findByRole("heading", { level: 1, name: "알림 설정" });
    expect(screen.queryByRole("link", { name: "휴대폰으로 알림 받기" })).toBeNull();
    expect(screen.queryByRole("link", { name: "이 휴대폰 알림 켜기" })).toBeNull();
    cleanup();
    open("/apps/new");
    await screen.findByRole("heading", { level: 1, name: "앱 등록" });
    expect(screen.queryByRole("link", { name: "휴대폰으로 알림 받기" })).toBeNull();
    expect(screen.getByRole("link", { name: "이 휴대폰 알림 켜기" }).getAttribute("href")).toBe("/apps/notifications");
  });
  it("앱 모드 앱 등록: 주 행동(등록 양식)이 먼저, '이 휴대폰 알림 켜기'는 양식 아래(T148 제안 P2)", async () => {
    open("/apps/new");
    const submit = await screen.findByRole("button", { name: "등록하고 연결하기" });
    const link = screen.getByRole("link", { name: "이 휴대폰 알림 켜기" });
    expect(submit.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  it("웹: 알림 설정·앱 등록의 '휴대폰으로 알림 받기'는 그대로 설치 안내로 간다", async () => {
    for (const [route, heading] of [["/apps/notifications", "알림 설정"], ["/apps/new", "앱 등록"]] as const) {
      open(route, fake(), false);
      await screen.findByRole("heading", { level: 1, name: heading });
      expect(screen.getByRole("link", { name: "휴대폰으로 알림 받기" }).getAttribute("href")).toBe("/apps/phone");
      expect(screen.queryByRole("link", { name: "이 휴대폰 알림 켜기" })).toBeNull();
      cleanup();
    }
  });
  it("앱 모드: 설정 → '알림 설정', 내 앱 → '앱 등록하기'를 누르면 그 화면이 열린다", async () => {
    open("/apps/settings");
    fireEvent.click(await screen.findByRole("link", { name: /알림 설정/ }));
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
    // T128: 앱 모드에는 휴대폰 설치 안내(/apps/phone)로 가는 링크가 없다(이미 휴대폰 앱 안).
    expect([...seen].filter(name => !appIds.has(name)).sort()).toEqual(["mine", "new", "notifications", "settings"]);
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

describe("더 알아보기 판과 뒤로 가기(T126, V2-T16)", () => {
  function openBrowser(route: string, api = fake()) {
    window.history.replaceState(null, "", route);
    render(<BrowserRouter><Probe /><App api={api} ingest="https://ingest.example.invalid" appMode /></BrowserRouter>);
    return api;
  }
  const idx = () => (window.history.state as { idx?: number } | null)?.idx;
  it("시트를 열면 기록을 한 칸 쌓고, 뒤로 가기는 화면을 떠나지 않고 시트만 닫는다", async () => {
    openBrowser("/apps/a/issues/i");
    const more = await screen.findByRole("button", { name: "더 알아보기" });
    await waitFor(() => expect(path()).toBe("/apps/a/issues/i"));
    const before = idx()!;
    fireEvent.click(more);
    expect(await screen.findByRole("dialog", { name: "더 알아보기" })).toBeTruthy();
    expect(idx()).toBe(before + 1);
    window.history.back();
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "더 알아보기" })).toBeNull());
    expect(path()).toBe("/apps/a/issues/i");
    expect(idx()).toBe(before);
    expect(screen.getByRole("heading", { level: 2, name: sceneName })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "더 알아보기" })));
  });
  it("시트의 닫기 단추도 쌓은 기록을 되돌린다(같은 화면이 두 번 쌓이지 않게)", async () => {
    openBrowser("/apps/a/issues/i");
    fireEvent.click(await screen.findByRole("button", { name: "더 알아보기" }));
    await screen.findByRole("dialog", { name: "더 알아보기" });
    const opened = idx()!;
    fireEvent.click(within(screen.getByRole("dialog", { name: "더 알아보기" })).getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "더 알아보기" })).toBeNull());
    expect(idx()).toBe(opened - 1);
  });
  it("닫기를 연달아 두 번 눌러도 판만 닫고 문제 화면에 남는다", async () => {
    openBrowser("/apps");
    act(() => { window.history.pushState({ idx: (idx() ?? 0) + 1, key: "issue", usr: null }, "", "/apps/a/issues/i"); window.dispatchEvent(new PopStateEvent("popstate", { state: window.history.state })); });
    fireEvent.click(await screen.findByRole("button", { name: "더 알아보기" }));
    const opened = idx()!;
    const close = within(await screen.findByRole("dialog", { name: "더 알아보기" })).getByRole("button", { name: "닫기" });
    fireEvent.click(close);
    fireEvent.click(close);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "더 알아보기" })).toBeNull());
    await act(async () => { await new Promise(done => setTimeout(done, 50)); });
    expect(idx()).toBe(opened - 1);
    expect(path()).toBe("/apps/a/issues/i");
  });
  it("시트의 '앱 개요 보기'는 시트 자리를 바꿔 끼워, 앱 개요에서 뒤로 가면 시트 없는 문제 상세", async () => {
    openBrowser("/apps/a/issues/i");
    fireEvent.click(await screen.findByRole("button", { name: "더 알아보기" }));
    const opened = idx()!;
    fireEvent.click(within(await screen.findByRole("dialog", { name: "더 알아보기" })).getByRole("link", { name: "앱 개요 보기" }));
    await screen.findByRole("list", { name: "이 앱 살펴보기" });
    expect(idx()).toBe(opened);
    window.history.back();
    await screen.findByRole("heading", { level: 2, name: sceneName });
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
    await waitFor(() => expect(tabs().getByRole("link", { name: /^홈/ }).textContent).toBe("홈, 1건 열림"));
    resolveOld([{ ...moim, issues: 5 }]);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(tabs().getByRole("link", { name: /^홈/ }).textContent).toBe("홈, 1건 열림");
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
  it("간격 단계: 상자(목록·카드)와 단추 묶음은 모두 화면 가장자리 16에 맞춘다(T127 10장)", () => {
    const css = stripComments(appCss["./styles/app-shell.css"]);
    const body = (selector: string) => css.match(new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*\\{([^}]*)\\}"))?.[1] ?? "";
    expect(body("[data-app-mode] .ax-list")).toMatch(/margin: 0 var\(--app-edge\)/);
    expect(body("[data-app-mode] .ax-card")).toMatch(/margin: 12px var\(--app-edge\); padding: 16px;/);
    expect(body("[data-app-mode] .ax-block")).toMatch(/padding: 16px var\(--app-edge\) 0/);
    expect(body("[data-app-mode] .ax-sec")).toMatch(/padding: 24px var\(--app-edge\) 8px/);
    // 12px 미만 글자 없음(배지 11px → .75rem)
    expect(css).not.toMatch(/font-size:\s*(?:[0-9]|1[01])px/);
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

describe("T127 앱 모드 문제 상세: 원인 카드 하나·해결까지 하나·해결 확인(V2-T16: 판 안)", () => {
  const done: AiReportState = {
    status: "done", reason: null, repo: "me/moim", files: [], notes: [], injection_suspected: false,
    created_at: null, called_at: null, finished_at: null, payload_expires_at: null,
    report: { summary: "신청 저장 전에 정원 확인이 빠져 실패해요", cause: "정원이 찬 모임에 신청하면 저장 단계에서 오류가 나요.",
      evidence: [], confidence: "high", category: "fix", category_reason: "", next_check: "", model: "", created_at: null },
  };
  function withAi(report: Promise<AiReportState | null>) {
    const api = fake();
    (api as unknown as { aiReport: Partial<AiReportApi> }).aiReport = {
      report: vi.fn(() => report), payload: vi.fn(async () => null), activity: vi.fn(async () => []),
    };
    return api;
  }
  const cards = () => [...document.querySelectorAll(".ax-card")];

  it("H1: AI 보고서가 있으면 원인 카드는 하나, AI 원인이 제목이고 쉽앤핑 판정은 맨 아래 보조 줄", async () => {
    open("/apps/a/issues/i", withAi(Promise.resolve(done)));
    await look("왜 이렇게 봤나요?");
    const heading = await screen.findByRole("heading", { level: 3, name: "신청 저장 전에 정원 확인이 빠져 실패해요" });
    const card = heading.closest("section")!;
    expect(card.querySelector(".ax-src")?.textContent).toBe("AI가 찾은 원인 · 확신 높음 · 코드 고장");
    expect(card.lastElementChild?.textContent).toBe("쉽앤핑 판정: 원인을 아직 가리지 못했어요 · 아직 확실하지 않아요 · 근거 2개");
    // 원인 카드가 따로 두 개 생기지 않는다(판정 제목 카드 없음, 'AI가 찾은 원인' 이름의 두 번째 카드 없음).
    expect(screen.queryByRole("heading", { name: "원인을 아직 가리지 못했어요" })).toBeNull();
    expect(cards()).toHaveLength(1);
    // 영역 이름은 긴 AI 요약이 아니라 짧은 'AI가 찾은 원인'(웹과 같음), 하나뿐(T127 수정1)
    expect(screen.getAllByRole("region", { name: "AI가 찾은 원인" })).toEqual([card]);
  });
  it("H1: 보고서 읽기에 실패하면 판정이 제목이고 같은 카드 안에 실패 안내, 카드는 하나", async () => {
    const failing = Promise.reject(new Error("down"));
    failing.catch(() => {});
    open("/apps/a/issues/i", withAi(failing));
    await look("왜 이렇게 봤나요?");
    const heading = await screen.findByRole("heading", { level: 3, name: "원인을 아직 가리지 못했어요" });
    const card = within(heading.closest("section")!);
    expect(card.getByRole("heading", { level: 4, name: "AI 조사" })).toBeTruthy();
    await waitFor(() => expect(card.queryByText("AI 보고서를 확인하는 중")).toBeNull());
    expect(card.getByText(/^AI 보고서를 불러오지 못했어요/)).toBeTruthy();
    expect(document.querySelector(".ax-ai, .ax-verdict")).toBeNull();
    expect(cards()).toHaveLength(1);
  });
  it("H1: 보고서가 없으면(null) 판정이 제목이고 AI 조사 상태는 같은 카드 안, 카드는 하나", async () => {
    open("/apps/a/issues/i", withAi(Promise.resolve(null)));
    await look("왜 이렇게 봤나요?");
    const heading = await screen.findByRole("heading", { level: 3, name: "원인을 아직 가리지 못했어요" });
    const card = within(heading.closest("section")!);
    expect(card.getByRole("heading", { level: 4, name: "AI 조사" })).toBeTruthy();
    await waitFor(() => expect(card.queryByText("AI 보고서를 확인하는 중")).toBeNull());
    expect(document.querySelector(".ax-ai, .ax-verdict")).toBeNull();
    expect(cards()).toHaveLength(1);
  });
  it("H1: 신호 끊김(silent)은 AI 보고서가 있어도 원인 조사를 하지 않고 판정 카드만", async () => {
    const api = withAi(Promise.resolve(done));
    const report = (api as unknown as { aiReport: { report: ReturnType<typeof vi.fn> } }).aiReport.report;
    const data = monitor(d => {
      d.incidents = [{ id: "s", feature_id: null, kind: "silent", status: "open", opened_version: "v1", resolved_version: null,
        opened_at: at(30), closed_at: null, metric_at_open: null, metric_worst: null, notifications: [] }];
    });
    api.monitor.mockResolvedValue(data);
    open("/apps/a/issues/s", api);
    await look("왜 이렇게 봤나요?");
    expect(screen.queryByRole("heading", { name: done.report!.summary })).toBeNull();
    expect(screen.queryByRole("heading", { level: 4, name: "AI 조사" })).toBeNull();
    expect(document.querySelector(".ax-ai")).toBeNull();
    expect(report).not.toHaveBeenCalled();
    expect(cards()).toHaveLength(1);
  });
  it("T163: 문제 화면 가운데 양은 AI 조사 중이면 조사 중 눈, 끝나면 문제 눈, 해결이면 웃는 눈을 글로도 읽어 준다", async () => {
    const head = () => within(document.querySelector<HTMLElement>(".ax-hero")!);
    open("/apps/a/issues/i", withAi(Promise.resolve({ ...done, status: "calling", report: null })));
    const look = await waitFor(() => head().getByRole("img", { name: "AI가 원인을 조사하는 중이에요" }));
    // T172 양 크기 '라': 몸을 그림 안에서 1.3배 키우려고 PNG 대신 그림(<Sheep fill>)으로 그린다. 표정은 data-face로 본다
    expect(look.getAttribute("data-face")).toBe("look");
    cleanup();
    open("/apps/a/issues/i", withAi(Promise.resolve(done)));
    await screen.findByText("AI 추정: " + done.report!.summary + ".");
    const alert = head().getByRole("img", { name: "문제 있어요" });
    expect(alert.getAttribute("data-face")).toBe("alert");
    cleanup();
    open("/apps/a/issues/old", withAi(Promise.resolve(null)));
    const happy = await waitFor(() => head().getByRole("img", { name: "해결됐어요" }));
    expect(happy.getAttribute("data-face")).toBe("happy");
  });
  it("H1: 보고서를 기다리는 동안·없을 때는 판정이 제목(쉬운 말)이고 AI 조사 상태는 같은 카드 안", async () => {
    open("/apps/a/issues/i", withAi(new Promise(() => {})));
    await look("왜 이렇게 봤나요?");
    const heading = await screen.findByRole("heading", { level: 3, name: "원인을 아직 가리지 못했어요" });
    const card = within(heading.closest("section")!);
    expect(card.getByText("아직 확실하지 않아요 · 근거 2개")).toBeTruthy();
    expect(card.getByRole("heading", { level: 4, name: "AI 조사" })).toBeTruthy();
    expect(card.getByText("AI 보고서를 확인하는 중")).toBeTruthy();
    expect(cards()).toHaveLength(1);
    // 원문 '종류 불명'은 요청문(코딩 AI가 읽음)에만 남고 화면 카드에는 쓰지 않는다.
    expect(heading.closest("section")!.textContent).not.toMatch(/종류 불명/);
    await look("보낼 요청문");
    expect(document.querySelector(".ax-tray pre")?.textContent).toMatch(/종류 불명으로 보여요/);
  });
  it("H1: appVerdict는 화면 문구만 바꾸고 다른 판정은 그대로 둔다", () => {
    expect(appVerdict({ type: "unknown", title: "종류 불명으로 보여요", confidence: "낮음", reasons: ["a"] }))
      .toEqual({ title: "원인을 아직 가리지 못했어요", sure: "아직 확실하지 않아요", reasons: ["a"] });
    expect(appVerdict({ type: "release", title: "업데이트 후 고장으로 보여요", confidence: "높음", reasons: [] }))
      .toEqual({ title: "업데이트 후 고장으로 보여요", sure: "확신 높음", reasons: [] });
  });
  it("H2: 열린 문제의 할 일 안내는 '지금 상태' 칸 한 곳에만, 안전 한 줄과 줄 수는 '보낼 요청문' 칸", async () => {
    open("/apps/a/issues/i");
    await look("지금 상태");
    expect(screen.queryByRole("heading", { name: "코딩 AI에 맡기기" })).toBeNull();
    expect(screen.getAllByText(/요청문을 복사해 코딩 AI에 붙여 넣으세요/)).toHaveLength(1);
    const tray = await look();
    expect(tray.getByRole("button", { name: /^보낼 요청문/ }).textContent).toMatch(/^보낼 요청문\d+줄$/);
    await look("보낼 요청문");
    expect(tray.getByText(/비밀 키는 빠지고/)).toBeTruthy();
    expect(document.querySelector(".ax-tray pre")?.textContent).toMatch(/===== 데이터 시작 =====/);
  });
  // T132: 잠잠해짐은 끝난 시각과 '배포 없이 기준 아래라 닫음, 고쳐졌는지는 모름'을 쓴다.
  it.each([["dismissed", /^문제 아님으로 닫았어요$/],
    ["quiet", /^\d{1,2}월 \d{1,2}일 오[전후] \d{1,2}:\d{2}, 새 버전 없이 2시간 동안 기준을 넘지 않아 잠잠해짐으로 닫았어요\. 고쳐졌는지는 확인하지 못했어요\.$/]] as const)(
    "H2: 닫힌(%s) 문제는 5단계 대신 상태 한 문장, 복사 단추와 요청문 칸을 걷고 아래는 확인했어요 + 더 알아보기", async (state, text) => {
      const data = monitor(d => { d.incidents[0] = { ...d.incidents[0], status: state, closed_at: at(2) }; });
      open("/apps/a/issues/i", fake({ data }));
      const tray = await look();
      expect(tray.getByRole("link", { name: "앱 개요 보기" }).getAttribute("href")).toBe("/apps/a");
      expect(tray.queryByRole("button", { name: /보낼 요청문|문제 아님으로 닫기/ })).toBeNull();
      await look("지금 상태");
      expect(tray.queryByRole("list", { name: "해결까지 5단계" })).toBeNull();
      expect(document.querySelector(".ax-next")?.textContent).toMatch(text);
      expect(document.querySelector(".ax-safe, .ax-checked")).toBeNull();
      expect(document.querySelector(".ax-live.wait")).toBeTruthy();
      expect(screen.queryByText(/복사/)).toBeNull();
      expect(screen.getByRole("button", { name: "확인했어요" })).toBeTruthy();
    });
  // T132(T114 2차 찾은 문제 10): 회복 종류에 맞는 문장과 끝난 시각.
  // T134: '업데이트 후'는 배포가 고친 것처럼 읽혀 '새 버전(…)에서'로 바꿨다(T114 4차 ②가 다른 결함 배포와 겹쳐 닫힘).
  it("해결: 새 버전으로 해결되면 5단계를 다 채우고 '새 버전(…)에서'와 끝난 시각을 쓴다", async () => {
    const data = monitor(d => {
      d.incidents[1] = { ...d.incidents[1], opened_version: "1759fad", resolved_version: "b01151f", closed_at: "2026-12-14T07:49:06Z" };
    });
    open("/apps/a/issues/old", fake({ data }));
    await screen.findByRole("heading", { level: 2, name: solvedTitle });
    await look("지금 상태");
    expect(screen.getByRole("list", { name: "해결까지 5단계" })).toBeTruthy();
    expect(document.querySelector(".ax-next")?.textContent)
      .toBe("12월 14일 오후 4:49, 새 버전(b01151f)에서 모임 목록 최근 5건이 모두 평소 속도로 끝나 해결됐어요.");
  });
  it("해결: 버전 값이 형식에 맞지 않으면 문장에 버전을 넣지 않는다", async () => {
    open("/apps/a/issues/old");
    await screen.findByRole("heading", { level: 2, name: solvedTitle });
    await look("지금 상태");
    expect(document.querySelector(".ax-next")?.textContent)
      .toMatch(/^\d{1,2}월 \d{1,2}일 오[전후] \d{1,2}:\d{2}, 새 버전에서 모임 목록 최근 5건이 모두 평소 속도로 끝나 해결됐어요\.$/);
  });
  it("해결: 배포 없이 같은 버전에서 회복하면 '업데이트 후'라고 쓰지 않고, 요청문·배포 단계를 켜지 않는다", async () => {
    const data = monitor(d => {
      d.incidents[1] = { ...d.incidents[1], opened_version: "1759fad", resolved_version: null, closed_at: "2026-12-14T08:45:05Z",
        metric_worst: { p50: 2510, resolution: "recovered" } };
    });
    open("/apps/a/issues/old", fake({ data }));
    await screen.findByRole("heading", { level: 2, name: solvedTitle });
    await look("지금 상태");
    expect(screen.queryByRole("list", { name: "해결까지 5단계" })).toBeNull();
    expect(document.querySelector(".ax-next")?.textContent)
      .toBe("12월 14일 오후 5:45, 배포 없이 같은 버전(1759fad)에서 모임 목록이 평소 속도로 돌아와 해결됐어요.");
    expect(document.body.textContent).not.toContain("업데이트 후");
  });
  it("AI 조사: 시간 초과로 실패해도 보낸 내용 보기를 보이고, 열린 문제는 아래 복사 단추를 가리킨다", async () => {
    const failed: AiReportState = { ...done, status: "failed", reason: "timeout", report: null,
      called_at: at(5), payload_expires_at: at(-60 * 24 * 14) };
    open("/apps/a/issues/i", withAi(Promise.resolve(failed)));
    await look("왜 이렇게 봤나요?");
    const ai = within((await screen.findByRole("heading", { level: 4, name: "AI 조사" })).closest("div")!);
    expect(await ai.findByText("AI 응답이 늦어 기다리지 못했어요.")).toBeTruthy();
    expect(ai.getByRole("button", { name: "AI에게 보낸 내용 그대로 보기" })).toBeTruthy();
    expect(ai.getByText(promptHint("button"))).toBeTruthy();
    expect(document.querySelector(".ax-cta")?.textContent).toContain("요청문 복사하기");
  });
  it("AI 조사: 끝난 문제에는 복사 단추가 없으니 요청문을 가리키지 않는다", async () => {
    const failed: AiReportState = { ...done, status: "failed", reason: "timeout", report: null, called_at: at(5), payload_expires_at: null };
    const api = withAi(Promise.resolve(failed));
    open("/apps/a/issues/old", api);
    await look("왜 이렇게 봤나요?");
    const ai = within((await screen.findByRole("heading", { level: 4, name: "AI 조사" })).closest("div")!);
    expect(await ai.findByText("AI 응답이 늦어 기다리지 못했어요.")).toBeTruthy();
    expect(ai.getByRole("button", { name: "AI에게 보낸 내용 그대로 보기" })).toBeTruthy();
    expect(ai.queryByText(/요청문/)).toBeNull();
  });
  it("H2: 해결된 문제는 복사 안내를 모두 걷고, 아래는 확인했어요 + 더 알아보기", async () => {
    open("/apps/a/issues/old");
    await screen.findByRole("heading", { level: 2, name: solvedTitle });
    expect(screen.queryByText(/복사/)).toBeNull();
    const tray = await look();
    expect(tray.getByRole("link", { name: "앱 개요 보기" }).getAttribute("href")).toBe("/apps/a");
    expect(tray.queryByRole("button", { name: /보낼 요청문|문제 아님으로 닫기/ })).toBeNull();
    fireEvent.click(tray.getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "확인했어요" }));
    expect(await screen.findByRole("heading", { level: 1, name: "쉽앤핑" })).toBeTruthy();
  });
  it("H4: 문제 상세도 당겨서 새로고침하면 다시 읽고 홈 배지도 새로 읽는다", async () => {
    const { api } = open("/apps/a/issues/i");
    await moreButton();
    const monitorCalls = api.monitor.mock.calls.length;
    const appCalls = (api.apps as ReturnType<typeof vi.fn>).mock.calls.length;
    api.monitor.mockResolvedValue(monitor(d => { d.verification = { version: "v2", consecutive_successes: 1, latest_duration_ms: 200, latest_success: true }; }));
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", y: number) =>
      fireEvent[type](window, { touches: type === "touchEnd" ? [] : [{ clientX: 100, clientY: y }] });
    touch("touchStart", 100);
    touch("touchMove", 140);
    touch("touchMove", 260);
    touch("touchEnd", 260);
    await waitFor(() => expect(api.monitor.mock.calls.length).toBeGreaterThan(monitorCalls));
    await look("지금 상태");
    await waitFor(() => expect(current()).toBe("확인 지금 단계"));
    expect(api.monitor.mock.calls.length).toBeGreaterThan(monitorCalls);
    expect((api.apps as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(appCalls);
  });
  it("H4: 다른 앱에서 돌아오면(visibilitychange → visible) 다시 읽고, 숨겨질 때는 읽지 않는다", async () => {
    const { api } = open("/apps/a/issues/i");
    await moreButton();
    const before = api.monitor.mock.calls.length;
    const state = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    fireEvent(document, new Event("visibilitychange"));
    await new Promise(done => setTimeout(done, 20));
    expect(api.monitor.mock.calls.length).toBe(before);
    state.mockReturnValue("visible");
    api.monitor.mockResolvedValue(monitor(d => { d.incidents[0] = { ...d.incidents[0], status: "resolved", closed_at: at(0) }; }));
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => expect(clearSky()).toBeTruthy());
    expect(api.monitor.mock.calls.length).toBe(before + 1);
    state.mockRestore();
  });
  it("H4: '해결까지' 카드에 마지막으로 확인한 시각 한 줄", async () => {
    open("/apps/a/issues/i");
    await look("지금 상태");
    expect(document.querySelector(".ax-checked")?.textContent).toMatch(/^(오전|오후) \d{1,2}:\d{2}에 확인했어요 · 판을 닫고 화면을 아래로 당기면 다시 확인해요$/);
  });
  it("L4: 숫자 비교 칸의 건수는 천 단위 쉼표", async () => {
    open("/apps/a/issues/i", fake({ data: monitor(d => { d.incidents[0].metric_at_open = { total: 12345, failures: 1234 }; }) }));
    await look("지금 상태");
    expect(document.querySelector(".ax-cmp")?.textContent).toBe("최근 30분 사용12,345건실패1,234건");
  });
  it("T153 수정3: 빠른 4xx 규칙(window 10)으로 연 실패는 웹 상세처럼 최근 10~15분으로 쓴다", async () => {
    open("/apps/a/issues/i", fake({ data: monitor(d => { d.incidents[0].metric_at_open = { total: 12, failures: 12, window: 10 }; }) }));
    await look("지금 상태");
    expect(document.querySelector(".ax-cmp")?.textContent).toBe("최근 10~15분 사용12건실패12건");
  });
  it("닫기 확인 문구: 신호 끊김은 '같은 기능의'라고 하지 않는다(앱·웹 같은 말)", async () => {
    expect(dismissWarn("failure")).toMatch(/^같은 기능의 같은 문제는 24시간/);
    expect(dismissWarn("silent")).toBe("앱 전체 기록 끊김은 24시간 동안 다시 열리지 않아요. 실제 문제라면 그동안 알림이 오지 않아요.");
    expect(dismissScope("silent")).not.toMatch(/기능/);
    const data = monitor(d => {
      d.incidents = [{ id: "s", feature_id: null, kind: "silent", status: "open", opened_version: "v1", resolved_version: null,
        opened_at: at(30), closed_at: null, metric_at_open: null, metric_worst: null, notifications: [] }];
    });
    open("/apps/a/issues/s", fake({ data }));
    fireEvent.click(await screen.findByRole("button", { name: "더 알아보기" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "더 알아보기" })).getByRole("button", { name: "문제 아님으로 닫기" }));
    expect(within(screen.getByRole("alertdialog")).getByText(dismissWarn("silent"))).toBeTruthy();
    cleanup();
    open("/apps/a/issues/s", fake({ data }), false);
    expect(await screen.findByText("닫으면 " + dismissScope("silent"))).toBeTruthy();
  });
});

describe("T127 앱 틀 안 웹 화면(H3)", () => {
  it.each([["/apps/a/features", "기능"], ["/apps/notifications", "알림 설정"], ["/apps/new", "앱 등록"], ["/account", "내 계정"]])(
    "%s: 웹 휴대폰 규칙이 걸리게 .ax-web에 sp-shell을 함께 붙인다", async (route, heading) => {
      open(route);
      await screen.findByRole("heading", { level: 1, name: heading });
      const web = document.querySelector(".ax-web")!;
      expect(web.classList.contains("sp-shell")).toBe(true);
      // 앱 틀 바깥(제목 줄·아래 탭)은 웹 규칙 범위 밖이다.
      expect(document.querySelector(".ax-top")?.closest(".sp-shell")).toBeNull();
      expect(document.querySelector(".ax-nav")?.closest(".sp-shell")).toBeNull();
    });
  it("앱 틀 안 웹 제목(h1 tabindex=-1)에는 앱 초점 상자를 그리지 않는다", () => {
    const css = stripComments(appCss["./styles/app-shell.css"]);
    expect(css).toMatch(/\[data-app-mode\] \.ax-web h1\[tabindex="-1"\]:focus \{ outline: none; \}/);
  });
});

describe("T127 T126 검수 남은 것", () => {
  function openBrowser(route: string, api = fake()) {
    window.history.replaceState(null, "", route);
    return render(<BrowserRouter><Probe /><App api={api} ingest="https://ingest.example.invalid" appMode /></BrowserRouter>);
  }
  const idx = () => (window.history.state as { idx?: number } | null)?.idx;
  it("시트를 연 채 새로고침한 뒤 닫아도 같은 화면이 두 칸 쌓이지 않는다(뒤로 한 칸으로 닫음)", async () => {
    openBrowser("/apps/a/issues/i");
    fireEvent.click(await screen.findByRole("button", { name: "더 알아보기" }));
    await screen.findByRole("dialog", { name: "더 알아보기" });
    const opened = idx()!;
    const length = window.history.length;
    // 새로고침: 화면을 새로 그린다. 기록(history.state)은 그대로 남는다.
    cleanup();
    openBrowserKeep();
    await screen.findByRole("dialog", { name: "더 알아보기" });
    fireEvent.click(within(screen.getByRole("dialog", { name: "더 알아보기" })).getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "더 알아보기" })).toBeNull());
    expect(idx()).toBe(opened - 1);
    expect(window.history.length).toBe(length);
  });
  function openBrowserKeep(api = fake()) {
    return render(<BrowserRouter><Probe /><App api={api} ingest="https://ingest.example.invalid" appMode /></BrowserRouter>);
  }
  it("시트가 열린 채 처음 들어온 기록(stacked 없음)이면 닫기는 바꿔 끼운다", async () => {
    window.history.replaceState({ usr: { sheet: "more" }, key: "fresh", idx: 0 }, "", "/apps/a/issues/i");
    openBrowserKeep();
    await screen.findByRole("dialog", { name: "더 알아보기" });
    const length = window.history.length;
    fireEvent.click(within(screen.getByRole("dialog", { name: "더 알아보기" })).getByRole("button", { name: "닫기" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "더 알아보기" })).toBeNull());
    expect(path()).toBe("/apps/a/issues/i");
    expect(idx()).toBe(0);
    expect(window.history.length).toBe(length);
  });

  type Ctx = ContextType<typeof BadgeContext>;
  function Grab({ into }: { into: { current?: Ctx } }) {
    const ctx = useContext(BadgeContext);
    into.current = ctx;
    return <output data-testid="total">{ctx.total ?? "none"}</output>;
  }
  const total = () => screen.getByTestId("total").textContent;
  it("배지 report: 회원이 바뀐 뒤 지난 회원의 화면이 알린 합계는 쓰지 않는다(currentMember 비교)", async () => {
    const api = fake({ apps: [moim] });
    const grab: { current?: Ctx } = {};
    const view = render(<AppBadgeProvider api={api} active member="m1"><Grab into={grab} /></AppBadgeProvider>);
    await waitFor(() => expect(total()).toBe("1"));
    const oldReport = grab.current!.report;
    view.rerender(<AppBadgeProvider api={api} active member="m2"><Grab into={grab} /></AppBadgeProvider>);
    await waitFor(() => expect(total()).toBe("1"));
    act(() => oldReport(7));
    expect(total()).toBe("1");
    act(() => grab.current!.report(4));
    expect(total()).toBe("4");
  });
  it("배지 refresh: 회원이 바뀌기 전에 시작한 새로 읽기가 늦게 와도 새 회원의 배지를 덮지 않는다(currentMember 비교)", async () => {
    const api = fake();
    let resolveLate!: (apps: AppSummary[]) => void;
    (api.apps as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([moim])
      .mockImplementationOnce(() => new Promise<AppSummary[]>(resolve => { resolveLate = resolve; }))
      .mockResolvedValue([{ ...moim, issues: 2 }]);
    const grab: { current?: Ctx } = {};
    const view = render(<AppBadgeProvider api={api} active member="m1"><Grab into={grab} /></AppBadgeProvider>);
    await waitFor(() => expect(total()).toBe("1"));
    const late = grab.current!.refresh();
    await waitFor(() => expect(resolveLate).toBeTypeOf("function"));
    view.rerender(<AppBadgeProvider api={api} active member="m2"><Grab into={grab} /></AppBadgeProvider>);
    await waitFor(() => expect(total()).toBe("2"));
    await act(async () => { resolveLate([{ ...moim, issues: 9 }]); await late; });
    expect(total()).toBe("2");
  });
  it("웹 문제 상세: 닫기 확인을 취소하면 초점이 사라지지 않고 '문제 아님으로 닫기' 단추로 돌아온다", async () => {
    const { api } = open("/apps/a/issues/i", fake(), false);
    await screen.findByRole("heading", { level: 1, name: webIssueTitle });
    fireEvent.click(screen.getByRole("button", { name: "문제 아님으로 닫기" }));
    await waitFor(() => expect(document.activeElement?.textContent).toBe("취소"));
    fireEvent.click(screen.getByRole("button", { name: "취소" }));
    await waitFor(() => expect(document.activeElement?.textContent).toBe("문제 아님으로 닫기"));
    expect(document.activeElement?.tagName).toBe("BUTTON");
    expect(api.dismiss).not.toHaveBeenCalled();
  });
});

describe("T127 수정1(PR #112 검수)", () => {
  const big = () => monitor(d => { d.incidents[0].metric_at_open = { total: 123456, failures: 12345 }; });
  it("앱 개요 열린 문제 줄의 건수도 상세와 같이 천 단위 쉼표(앱 표시에서만, 웹 공용 문장은 그대로)", async () => {
    // T128: 홈 줄은 건수 대신 앱 이름을 보조 줄로 쓴다. 건수는 한 앱 안의 목록(앱 개요)에 남는다.
    const two = big();
    two.incidents.push({ ...two.incidents[0], id: "i2", opened_at: at(20), metric_at_open: { total: 40, failures: 1 } });
    open("/apps/a", fake({ data: two }));
    const row = await within(await screen.findByRole("list", { name: "열린 문제" })).findAllByRole("link", { name: /모임 신청에서 실패가 늘었어요/ }).then(all => all[0]);
    expect(row.querySelector("small")?.textContent).toMatch(/최근 30분 123,456건 중 실패 12,345건/);
    expect(appDetails("최근 30분 40건 중 실패 9건")).toBe("최근 30분 40건 중 실패 9건");
    expect(appDetails("기준 5초 → 최근 30분 약 6초 (1234건)")).toBe("기준 5초 → 최근 30분 약 6초 (1,234건)");
    // 웹 문제 목록·상세가 쓰는 공용 문장(details)은 바꾸지 않는다.
    const data = big();
    expect(details(data.incidents[0], data.incidents[0].metric_at_open)).toBe("최근 30분 123456건 중 실패 12345건");
  });
  it("앱 CSS: 로그인 이메일 칸은 카드 폭, 할 일 문장은 text-wrap: pretty", () => {
    const css = stripComments(appCss["./styles/app-shell.css"]);
    expect(css).toMatch(/\[data-app-mode\] \.otp-login > label \{ justify-self: stretch; \}/);
    expect(css).toMatch(/\[data-app-mode\] \.ax-card \.ax-next \{[^}]*text-wrap: pretty;[^}]*\}/);
    expect(css).toMatch(/\[data-app-mode\] \.ax-web \.monitor-toolbar \.auto-control \{[^}]*width: auto;[^}]*\}/);
  });
  it("useLoad: 먼저 보낸 읽기가 늦게 와도 나중 읽기의 답을 덮지 않는다", async () => {
    const { api } = open("/apps/a/issues/i");
    await moreButton();
    const state = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    let lateOld!: (data: Monitor) => void;
    api.monitor.mockImplementationOnce(() => new Promise<Monitor>(resolve => { lateOld = resolve; }));
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => expect(lateOld).toBeTypeOf("function"));
    api.monitor.mockResolvedValueOnce(monitor(d => { d.incidents[0] = { ...d.incidents[0], status: "resolved", closed_at: at(0) }; }));
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => expect(clearSky()).toBeTruthy());
    await act(async () => { lateOld(monitor()); await new Promise(done => setTimeout(done, 10)); });
    expect(clearSky()).toBeTruthy();
    expect(screen.queryByRole("heading", { name: sceneName })).toBeNull();
    state.mockRestore();
  });
});

describe("T128 앱 재점검(에뮬레이터 3부)", () => {
  it("pageInfo: /apps/phone이 보내는 알림 설정의 제목 줄·뒤로 갈 곳·탭을 정확히 쓴다", () => {
    // T129: '휴대폰에서 열기'가 아니라는 것만 보지 않고 실제로 쓰는 값을 본다. /apps/phone → /apps/notifications 이동과
    // 그때 제목 줄 글자는 'T128 N2' 시험이 그린 화면으로 본다.
    expect(pageInfo("/apps/notifications")).toEqual({ title: "알림 설정", parent: "/apps/settings", tab: "settings" });
    expect(pageInfo("/apps/notifications", "모임모아")).toEqual({ title: "알림 설정", parent: "/apps/settings", tab: "settings" });
  });
  it("앱 문제 목록: 끝난 문제에 끝난 때(해결 시각)를 보조 줄 앞에 쓴다", async () => {
    // T155: 자료를 만들 때와 기대값을 만들 때 Date.now()를 따로 읽으면 그 사이 분이 바뀔 때 흔들린다.
    // Date만 고정하고 setTimeout은 진짜로 둬서 findBy·waitFor의 기다림은 그대로 돈다.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-21T03:00:30Z"));
    try {
      open("/apps/a/issues");
      const list = await screen.findByRole("list", { name: "문제 목록" });
      fireEvent.click(screen.getByRole("button", { name: /해결됨/ }));
      const row = await within(list).findByRole("link", { name: /모임 목록/ });
      // at(2900)은 고정 시각 2900분 전, 2026-12-19T02:40:30Z(한국 시각 12월 19일 오전 11:40)다.
      expect(row.closest("li")!.querySelector("small")!.textContent!.startsWith("12월 19일 오전 11:40 해결 · ")).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
  it("웹 문제 목록은 그대로(끝난 때를 붙이지 않는다)", async () => {
    open("/apps/a/issues", fake(), false);
    const list = await screen.findByRole("list", { name: "문제 목록" });
    fireEvent.click(screen.getByRole("button", { name: /해결됨/ }));
    const row = await within(list).findByRole("link", { name: /모임 목록/ });
    expect(row.closest("li")!.querySelector("small")!.textContent).toMatch(/^(가장 나빴을 때|감지 당시) · /);
  });
  it("closedLine: 열린 문제·시각 없음은 빈 글자, 닫음·잠잠해짐은 그 말로", () => {
    expect(closedLine({ status: "open", closed_at: null })).toBe("");
    expect(closedLine({ status: "resolved", closed_at: null })).toBe("");
    expect(closedLine({ status: "dismissed", closed_at: "2026-12-14T06:20:00Z" })).toBe("12월 14일 오후 3:20 닫음 · ");
    expect(closedLine({ status: "quiet", closed_at: "2026-12-14T06:20:00Z" })).toBe("12월 14일 오후 3:20 잠잠해짐 · ");
  });
  it("앱 개요 열린 문제 줄은 건수를 보조 줄에 두고(앱 이름 없음) 경과는 오른쪽 끝", async () => {
    open("/apps/a", fake({ data: monitor(d => { d.incidents.push(trouble("i2", 20, { kind: "slow" })); }) }));
    const row = await within(await screen.findByRole("list", { name: "열린 문제" })).findByRole("link", { name: /모임 신청에서 실패가 늘었어요/ });
    expect(row.querySelector(".ax-tx small")?.textContent).toBe("최근 30분 40건 중 실패 9건");
    expect(row.querySelector(".ax-trail")?.textContent).toBe("12분째");
  });
  it("앱 CSS: 거르기 단추 한 줄 가로 밀기(앱 틀 안에서만)", () => {
    const css = stripComments(appCss["./styles/app-shell.css"]);
    expect(css).toMatch(/\[data-app-mode\] \.ax-web \.sp-chips \{[^}]*flex-wrap: nowrap;[^}]*overflow-x: auto;[^}]*\}/);
    expect(css).toMatch(/\[data-app-mode\] \.ax-web \.sp-chip \{ flex: none; white-space: nowrap; \}/);
  });
});

it("V2-T16: 제목 줄과 요약의 초점 색 규칙이 다른 규칙에 섞이지 않고, 판 스크롤은 pan-down을 모르는 브라우저에서도 된다", () => {
  const css = stripComments(appCss["./styles/app-shell.css"]);
  expect(css).toMatch(/\.ax-sum :focus-visible \{ outline-color: var\(--app-top-focus\); \}\s*\[data-app-mode\] \.ax a \{ color: inherit; \}/);
  expect(appCss["./styles/app-scene.css"]).toMatch(/data-scroll="top"\] \{ touch-action: pan-y; touch-action: pan-down; \}/);
});

describe("T129 작은 개선(PR #113·#112 검수)", () => {
  const uiCss = import.meta.glob<string>("./styles/ui.css", { query: "?raw", import: "default", eager: true })["./styles/ui.css"];
  /** 열린 문제가 없는 앱: 문제 목록 거르기의 기본이 마지막 칩 '전체'가 된다. */
  const quiet = () => monitor(d => { d.incidents = d.incidents.filter(i => i.status !== "open"); });
  /** 선택 칩 밀기만 모은다(다른 곳의 scrollIntoView는 뺀다). */
  function watchScroll() {
    const calls: [string, ScrollIntoViewOptions][] = [];
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, writable: true,
      value(this: HTMLElement, options: ScrollIntoViewOptions) { if (this.matches(".sp-chip")) calls.push([this.textContent ?? "", options]); } });
    return calls;
  }
  afterEach(() => { delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView; });
  const near = (behavior: ScrollBehavior) => ({ inline: "nearest", block: "nearest", behavior });

  it("거르기: 기본 선택이 마지막 칩 '전체'여도 처음 그릴 때 그 칩을 바로 보이게 밀고, 바꾸면 부드럽게 민다", async () => {
    const calls = watchScroll();
    open("/apps/a/issues", fake({ data: quiet() }));
    const chips = within(await screen.findByRole("group", { name: "문제 상태" }));
    expect(chips.getByRole("button", { name: /전체/ }).getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(calls).toEqual([["전체 1", near("auto")]]));
    fireEvent.click(chips.getByRole("button", { name: /해결됨/ }));
    await waitFor(() => expect(calls.at(-1)).toEqual(["해결됨 1", near("smooth")]));
    expect(calls).toHaveLength(2);
  });
  it("거르기: 동작 줄이기면 선택을 바꿔도 바로 민다", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduced-motion"), media: query,
      addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
    const calls = watchScroll();
    open("/apps/a/issues", fake({ data: quiet() }));
    const chips = within(await screen.findByRole("group", { name: "문제 상태" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    fireEvent.click(chips.getByRole("button", { name: /닫음/ }));
    await waitFor(() => expect(calls.at(-1)).toEqual(["닫음 0", near("auto")]));
  });
  it("앱 문제 목록의 해결된 줄은 '… 해결' 한 번만 말한다(상태 배지 없음, 앞 아이콘과 시각은 그대로)", async () => {
    open("/apps/a/issues");
    const list = await screen.findByRole("list", { name: "문제 목록" });
    // 열린 문제 줄은 배지를 그대로 둔다.
    expect(within(list).getByText("문제 있어요").closest(".status-badge")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /해결됨/ }));
    const row = (await within(list).findByRole("link", { name: /모임 목록/ })).closest("li")!;
    expect(row.querySelector(".status-badge")).toBeNull();
    expect(row.textContent).not.toContain("해결됐어요");
    expect(row.textContent!.match(/해결/g)).toHaveLength(1);
    const closed = new Date(at(2900)).toLocaleString("ko-KR", { month: "long", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Seoul" });
    expect(row.querySelector("small")!.textContent!.startsWith(closed + " 해결 · ")).toBe(true);
    expect(row.querySelectorAll("svg")).toHaveLength(2);
  });
  it("웹 문제 목록의 해결된 줄은 그대로 상태 배지('해결됐어요')로 말한다", async () => {
    open("/apps/a/issues", fake(), false);
    const list = await screen.findByRole("list", { name: "문제 목록" });
    fireEvent.click(screen.getByRole("button", { name: /해결됨/ }));
    const row = (await within(list).findByRole("link", { name: /모임 목록/ })).closest("li")!;
    expect(row.querySelector(".status-badge")?.textContent).toBe("해결됐어요");
  });
  it("거르기 칩: 실제로 걸린 스타일 — 앱 틀에서는 한 줄 가로 밀기, 웹에서는 줄바꿈", async () => {
    const sheet = document.createElement("style");
    sheet.textContent = uiCss + "\n" + appCss["./styles/app-shell.css"];
    document.head.append(sheet);
    // 실제 앱은 첫 렌더 전에 main.tsx가 <html data-app-mode>를 붙인다. 여기서는 그 일을 직접 한다.
    document.documentElement.setAttribute("data-app-mode", "");
    try {
      open("/apps/a/issues", fake({ data: quiet() }));
      const group = await screen.findByRole("group", { name: "문제 상태" });
      // 구조: 앱 틀의 웹 본문 안에 있는 칩 줄 하나, 그 안의 칩은 넷이고 하나만 눌린 상태
      expect(group.closest(".ax-web")).toBeTruthy();
      expect(group.classList.contains("sp-chips")).toBe(true);
      const chips = [...group.children] as HTMLElement[];
      expect(chips.map(chip => [chip.tagName, chip.className])).toEqual(Array(4).fill(["BUTTON", "sp-chip"]));
      expect(chips.filter(chip => chip.getAttribute("aria-pressed") === "true").map(chip => chip.textContent)).toEqual(["전체 1"]);
      const box = getComputedStyle(group);
      expect([box.display, box.flexWrap, box.overflowX]).toEqual(["flex", "nowrap", "auto"]);
      for (const chip of chips) expect(getComputedStyle(chip).whiteSpace).toBe("nowrap");
      cleanup();
      document.documentElement.removeAttribute("data-app-mode");
      open("/apps/a/issues", fake({ data: quiet() }), false);
      const web = getComputedStyle(await screen.findByRole("group", { name: "문제 상태" }));
      // jsdom은 정하지 않은 속성에 기본값을 채우지 않는다: 가로 밀기(overflow-x)가 아예 걸리지 않았다는 뜻으로 빈 글자를 본다.
      expect([web.display, web.flexWrap, web.overflowX]).toEqual(["flex", "wrap", ""]);
    } finally {
      sheet.remove();
      document.documentElement.removeAttribute("data-app-mode");
    }
  });
  it("useLoad: 먼저 보낸 읽기가 새 답 뒤에 오류로 끝나도 '불러오지 못했어요' 띠를 띄우지 않는다", async () => {
    const { api } = open("/apps/a/issues/i");
    await moreButton();
    const state = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    let lateFail!: (error: Error) => void;
    api.monitor.mockImplementationOnce(() => new Promise<Monitor>((_, reject) => { lateFail = reject; }));
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => expect(lateFail).toBeTypeOf("function"));
    api.monitor.mockResolvedValueOnce(monitor(d => { d.incidents[0] = { ...d.incidents[0], status: "resolved", closed_at: at(0) }; }));
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => expect(clearSky()).toBeTruthy());
    await act(async () => { lateFail(Error("늦은 오류")); await new Promise(done => setTimeout(done, 10)); });
    expect(screen.queryByText(/새 기록을 불러오지 못했어요/)).toBeNull();
    expect(clearSky()).toBeTruthy();
    // 대조: 마지막 읽기가 실패하면 띠가 뜬다(위 검사가 빈 검사가 아님을 보인다).
    api.monitor.mockRejectedValueOnce(Error("새 오류"));
    fireEvent(document, new Event("visibilitychange"));
    expect(await screen.findByText(/새 기록을 불러오지 못했어요/)).toBeTruthy();
    expect(clearSky()).toBeTruthy();
    state.mockRestore();
  });
});
