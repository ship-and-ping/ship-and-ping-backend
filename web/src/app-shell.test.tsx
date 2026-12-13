import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { axe } from "vitest-axe";
import { App } from "./App";
import { pageInfo, resolveStage, stepNames } from "./AppMode";
import type { AppSummary, Gateway } from "./data";
import type { Monitor } from "./monitor-data";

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
  it("퍼플 띠의 한 문장, 모든 앱의 열린 문제, 내 앱을 보여 준다", async () => {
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
    await waitFor(() => expect(api.dismiss).toHaveBeenCalledWith("i"));
    expect(await screen.findByText("문제 아님으로 닫았어요")).toBeTruthy();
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
  it("appMode를 주지 않으면(jsdom의 브라우저 탭) 웹 화면과 같은 HTML", async () => {
    const data = monitor();
    const explicit = open("/apps/a/issues/i", fake({ data }), false);
    await screen.findByRole("heading", { level: 1, name: webIssueTitle });
    const markup = (node: Node) => new XMLSerializer().serializeToString(node);
    const webHtml = markup(explicit.container);
    cleanup();
    const implicit = render(<MemoryRouter initialEntries={["/apps/a/issues/i"]}><Probe /><App api={fake({ data })} ingest="https://ingest.example.invalid" /></MemoryRouter>);
    await screen.findByRole("heading", { level: 1, name: webIssueTitle });
    expect(markup(implicit.container)).toBe(webHtml);
  });
  it("웹 문제 상세는 예전처럼 본문 복사 + 아래 고정 복사, 위치 줄, 웹 머리말", async () => {
    open("/apps/a/issues/i", fake(), false);
    await screen.findByRole("heading", { level: 1, name: webIssueTitle });
    expect(screen.getAllByRole("button", { name: "AI 조사 요청문 복사" })).toHaveLength(2);
    expect(screen.getByRole("navigation", { name: "현재 위치" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "해결까지 5단계" })).toBeNull();
  });
});
