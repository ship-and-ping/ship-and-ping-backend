import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { cleanup, configure, fireEvent, getConfig, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { App } from "./App";
import { axisCount } from "./Chart";
import { Copy } from "./Connect";
import type { Gateway } from "./data";
import type { Monitor } from "./monitor-data";

afterEach(cleanup);
// T196: 앱 전체를 그려 머리글이 뜨기를 기다리는 findBy·waitFor의 기본 한도는 1초다. Windows에서 web 전체를
// 돌리면 jsdom 71개가 동시에 떠 첫 그리기가 1초를 넘길 때가 있다. 기다리는 조건은 그대로 두고 한도만 4초로 늘린다.
// 조건이 맞는 순간 끝나므로 정상 실행은 느려지지 않는다. 시험 하나에 여러 번 기다려도 끝나도록 시험 한도도 늘린다.
const asyncLimit = getConfig().asyncUtilTimeout;
beforeAll(() => { configure({ asyncUtilTimeout: 4000 }); vi.setConfig({ testTimeout: 20_000 }); });
afterAll(() => { configure({ asyncUtilTimeout: asyncLimit }); vi.resetConfig(); });

const at = (minutes: number) => new Date(Date.now() - minutes * 60000).toISOString();
const app = { id: "a", name: "모임모아", first_record_at: at(600), created_at: at(900), issues: 1, last: at(1) };
const feature = (id: string, name: string) => ({ id, name, method: "GET", route: "/" + id, slow_threshold_ms: 5000, baselines: null });
function monitor(change?: (data: Monitor) => void): Monitor {
  const data: Monitor = {
    name: "모임모아",
    features: [feature("f", "모임 신청"), feature("g", "모임 목록")],
    incidents: [
      { id: "i", feature_id: "f", kind: "failure", status: "open", opened_version: "v1", resolved_version: null,
        opened_at: at(30), closed_at: null, metric_at_open: { total: 6, failures: 2 }, metric_worst: null, notifications: [] },
      { id: "old", feature_id: "g", kind: "slow", status: "resolved", opened_version: "v1", resolved_version: "v2",
        opened_at: at(3000), closed_at: at(2900), metric_at_open: { p50: 6000 }, metric_worst: null, notifications: [] },
    ],
    stats: [{ feature_id: "f", version: "v1", bucket: at(10), total: 1234, failures: 2, hist: [0, 1234, ...Array(14).fill(0)] }],
    versions: [{ version: "v1", first_seen_at: at(900), last_seen_at: at(1) }],
    samples: [], errorKinds: [], insights: [], now: Date.now(),
    serverSeries: { 1: [{ slot: 23, peaks: { system_cpu_pct: 71, mem_used_pct: 62 } }] },
  };
  change?.(data);
  return data;
}
function fake(data: Monitor | Promise<Monitor> = monitor()) {
  const api = {
    session: vi.fn(async () => "member"), listen: () => () => {}, logout: vi.fn(async () => {}),
    firstVisit: vi.fn(async () => false), apps: vi.fn(async () => [app]),
    monitor: vi.fn(async () => data), dismiss: vi.fn(), threshold: vi.fn(),
    snapshot: vi.fn(async () => ({ app, labels: [] })), appKeys: vi.fn(async () => []),
    settings: vi.fn(async () => ({ email: true, channel: null, connected: false, broken: false })),
    devices: vi.fn(async () => []), deepFeatures: vi.fn(async () => []),
    account: vi.fn(async () => ({ email: "me@example.invalid", joined: at(900), method: "이메일과 비밀번호" })),
    probes: { list: vi.fn(async () => []), add: vi.fn(), remove: vi.fn() },
  };
  return api as unknown as Gateway;
}
function Probe() {
  const { pathname, hash } = useLocation();
  return <output data-testid="path">{pathname + hash}</output>;
}
function open(path: string, api = fake()) {
  render(<MemoryRouter initialEntries={[path]}><Probe /><App api={api} ingest="https://ingest.example.invalid" /></MemoryRouter>);
  return api;
}
const path = () => screen.getByTestId("path").textContent;
const crumbs = () => within(screen.getByRole("navigation", { name: "현재 위치" }));

describe("페이지마다 주소가 따로 있다", () => {
  it.each([
    ["/apps/a", "모임모아", ["내 앱", "모임모아"]],
    ["/apps/a/issues", "문제", ["내 앱", "모임모아", "문제"]],
    ["/apps/a/features", "기능", ["내 앱", "모임모아", "기능"]],
    ["/apps/a/server", "서버 상태", ["내 앱", "모임모아", "서버 상태"]],
    ["/apps/a/probes", "외부 확인", ["내 앱", "모임모아", "외부 확인"]],
    ["/apps/a/notifications", "알림 설정", ["내 앱", "모임모아", "알림 설정"]],
    ["/apps/a/settings", "앱 설정", ["내 앱", "모임모아", "앱 설정"]],
    ["/apps/a/features/f", "모임 신청", ["내 앱", "모임모아", "기능", "모임 신청"]],
    // T120 H3: 문제 상세 제목은 문제 문장 하나("모임 신청에서 실패가 늘었어요" 등)
    ["/apps/a/issues/i", "모임 신청에서 실패가 늘었어요",["내 앱", "모임모아", "문제", "모임 신청"]],
    ["/account", "내 계정", ["내 앱", "내 계정"]],
  ] as const)("%s는 제목과 현재 위치 줄을 보여 준다", async (route, title, trail) => {
    open(route);
    expect(await screen.findByRole("heading", { level: 1, name: title })).toBeTruthy();
    await waitFor(() => expect(crumbs().getAllByRole("listitem").map(item => item.textContent)).toEqual(trail));
    expect(crumbs().getByText(trail[trail.length - 1]).getAttribute("aria-current")).toBe("page");
    expect(path()).toBe(route);
  });
  it("내 앱은 등록한 앱을 카드로 보여 준다", async () => {
    open("/apps");
    expect(await screen.findByRole("heading", { level: 1, name: "내 앱" })).toBeTruthy();
    expect((await screen.findByRole("link", { name: /모임모아/ })).getAttribute("href")).toBe("/apps/a");
  });
  it("내 앱 줄 오른쪽 끝은 열린 문제가 있을 때만 '문제 N개'를 보이고 낭독기 이름에는 열린 문제 수를 남긴다(T172 수정 4)", async () => {
    open("/apps");
    const row = await screen.findByRole("link", { name: /모임모아/ });
    const end = row.querySelector(".mine-end")!;
    expect(end.textContent).toBe("문제 1개");
    expect(end.querySelector("svg")).toBeTruthy();
    expect(row.textContent).not.toContain("열린 문제");
    expect(row.getAttribute("aria-label")).toBe("모임모아, 문제 있어요, 마지막 기록 1분 전, 열린 문제 1개");
  });
  it("열린 문제가 0개인 앱 줄은 오른쪽 끝에 화살표만 두고 낭독기 이름에는 '열린 문제 0개'를 남긴다(T172 수정 4)", async () => {
    const api = fake();
    vi.mocked(api.apps).mockResolvedValue([{ ...app, issues: 0 }]);
    open("/apps", api);
    const row = await screen.findByRole("link", { name: /모임모아/ });
    const end = row.querySelector(".mine-end")!;
    expect(end.textContent).toBe("");
    expect(end.querySelector("svg")).toBeTruthy();
    expect(row.textContent).not.toContain("문제");
    expect(row.textContent).toContain("괜찮아요");
    expect(row.getAttribute("aria-label")).toBe("모임모아, 괜찮아요, 마지막 기록 1분 전, 열린 문제 0개");
  });
  it("첫 기록 전 앱 줄은 '기록을 기다려요 · 기록 없음'이고 낭독기 이름도 같은 말이며 연결하기로 간다(T172 검수 낮음, T173)", async () => {
    const api = fake();
    vi.mocked(api.apps).mockResolvedValue([{ ...app, first_record_at: null, issues: 0 }]);
    open("/apps", api);
    const row = await screen.findByRole("link", { name: /모임모아/ });
    expect(row.getAttribute("aria-label")).toBe("모임모아, 기록을 기다려요, 기록 없음, 열린 문제 0개");
    expect(row.getAttribute("href")).toBe("/apps/a/connect");
    expect(row.querySelector(".mine-lead")?.classList.contains("wait")).toBe(true);
    expect(row.querySelector(".mine-tx small .is-wait")?.textContent).toBe("기록을 기다려요");
    expect(row.querySelector(".mine-when")?.textContent).toBe("·\u00a0기록 없음");
    expect(row.querySelector(".mine-end")?.textContent).toBe("");
  });
  it("기록을 기다리는 앱 줄의 낭독기 이름은 정확히 '기록을 기다려요, 기록 없음'이고 버전 신호 시각이 있어도 같다(T176)", async () => {
    const api = fake();
    vi.mocked(api.apps).mockResolvedValue([{ ...app, first_record_at: null, last: at(1), issues: 0 }]);
    open("/apps", api);
    // 이름 전체가 같아야 찾는다(정규식이 아닌 글). 화면 글자(가운뎃점·아이콘)가 아니라 aria-label이 접근성 이름이 된다
    const row = await screen.findByRole("link", { name: "모임모아, 기록을 기다려요, 기록 없음, 열린 문제 0개" });
    expect(row.classList.contains("mine-row")).toBe(true);
    expect(screen.queryByRole("link", { name: /마지막 기록/ })).toBeNull();
  });
});

describe("옛 주소는 새 주소로 이어진다", () => {
  it.each([
    ["/apps/a#features", "/apps/a/features", "기능"],
    ["/apps/a#issues", "/apps/a/issues", "문제"],
  ])("%s → %s", async (old, next, title) => {
    open(old);
    expect(await screen.findByRole("heading", { level: 1, name: title })).toBeTruthy();
    expect(path()).toBe(next);
  });
  it("알림의 문제 링크와 확인 위치(#verification)는 그대로 열린다", async () => {
    open("/apps/a/issues/i#verification");
    expect(await screen.findByRole("heading", { name: "고쳐졌는지 확인" })).toBeTruthy();
    expect(path()).toBe("/apps/a/issues/i#verification");
  });
  it("없는 주소는 내 앱으로 보낸다", async () => {
    open("/apps/a/nowhere/else");
    expect(await screen.findByRole("heading", { level: 1, name: "내 앱" })).toBeTruthy();
    expect(path()).toBe("/apps");
  });
});

describe("왼쪽 메뉴와 아래 탭", () => {
  it("왼쪽 메뉴는 앱 이름과 열린 문제 수, 현재 페이지를 표시한다", async () => {
    open("/apps/a/features");
    const side = within(await screen.findByRole("navigation", { name: "모임모아 메뉴" }));
    expect(side.getAllByRole("link").map(link => link.textContent)).toEqual(
      ["개요", "문제1건 열림", "기능", "서버 상태", "외부 확인", "알림 설정", "앱 설정"]);
    expect(side.getByRole("link", { name: "기능" }).getAttribute("aria-current")).toBe("page");
    expect(side.getByRole("link", { name: "개요" }).getAttribute("aria-current")).toBeNull();
    // 왼쪽 메뉴(PC)와 위쪽 머리말(휴대폰)에 하나씩 있다.
    expect(screen.getAllByRole("link", { name: "앱 바꾸기, 지금 모임모아" }).map(link => link.getAttribute("href"))).toEqual(["/apps", "/apps"]);
  });
  it("메뉴를 누르면 주소가 바뀌고 같은 기록을 다시 불러오지 않는다", async () => {
    const api = open("/apps/a");
    const side = within(await screen.findByRole("navigation", { name: "모임모아 메뉴" }));
    fireEvent.click(side.getByRole("link", { name: /문제/ }));
    expect(await screen.findByRole("heading", { level: 1, name: "문제" })).toBeTruthy();
    expect(path()).toBe("/apps/a/issues");
    fireEvent.click(side.getByRole("link", { name: "서버 상태" }));
    expect(await screen.findByRole("heading", { level: 1, name: "서버 상태" })).toBeTruthy();
    expect(api.monitor).toHaveBeenCalledTimes(1);
  });
  it("아래 탭은 개요·문제·기능·더보기 네 개다", async () => {
    open("/apps/a");
    const tabs = within(await screen.findByRole("navigation", { name: "아래 메뉴" }));
    expect(tabs.getAllByRole("link").map(link => link.getAttribute("href"))).toEqual(
      ["/apps/a", "/apps/a/issues", "/apps/a/features", "/apps/a/more"]);
    expect(tabs.getByRole("link", { name: "개요" }).getAttribute("aria-current")).toBe("page");
  });
  it("더보기에 서버 상태·외부 확인·알림 설정·앱 설정·내 계정·로그아웃이 있다", async () => {
    const api = open("/apps/a/more");
    const more = within(await screen.findByRole("navigation", { name: "더보기 메뉴" }));
    expect(more.getAllByRole("link").map(link => link.getAttribute("href"))).toEqual(
      ["/apps/a/server", "/apps/a/probes", "/apps/a/notifications", "/apps/a/settings", "/account"]);
    fireEvent.click(more.getByRole("button", { name: "로그아웃" }));
    await waitFor(() => expect(api.logout).toHaveBeenCalled());
  });
  it("휴대폰 내 앱 머리말에서 전체 알림 설정으로 갈 수 있다", async () => {
    open("/apps");
    await screen.findByRole("heading", { level: 1, name: "내 앱" });
    const bell = document.querySelector(".sp-phead")!.querySelector<HTMLAnchorElement>("a[aria-label='전체 알림 설정']");
    expect(bell?.getAttribute("href")).toBe("/apps/notifications");
    cleanup();
    open("/apps/a");
    await screen.findByRole("navigation", { name: "아래 메뉴" });
    expect(screen.queryByRole("link", { name: "전체 알림 설정" })).toBeNull();
  });
  it("열린 문제 상세에만 아래 고정 복사 단추가 있다", async () => {
    open("/apps/a/issues/i");
    await screen.findByRole("heading", { name: "고쳐졌는지 확인" });
    const dock = document.querySelector(".issue-dock");
    expect(dock && within(dock as HTMLElement).getByRole("button").textContent).toMatch(/요청문 복사/);
    cleanup();
    open("/apps/a/issues/old");
    await screen.findByRole("heading", { name: "지금까지 흐름" });
    expect(document.querySelector(".issue-dock")).toBeNull();
  });
  it("아래 고정 복사 판은 흐림을 쓰는 본문 판 밖에 그려 화면 기준으로 붙는다(T172, 디자인 시스템 0.5.4)", async () => {
    open("/apps/a/issues/i");
    await screen.findByRole("heading", { name: "고쳐졌는지 확인" });
    await waitFor(() => expect(document.querySelector(".sp-dock-slot > .issue-dock")).not.toBeNull());
    expect(document.querySelector(".sp-main .issue-dock")).toBeNull();
  });
  it("아래 고정 판에서 자동 복사가 막히면 판을 내리고 본문(main) 안 복사 칸에서 전문 칸을 연다(T172 수정 1)", async () => {
    const before = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const writeText = vi.fn(async () => { throw new DOMException("Denied", "NotAllowedError"); });
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    onTestFinished(() => { if (before) Object.defineProperty(navigator, "clipboard", before); else delete (navigator as { clipboard?: unknown }).clipboard; });
    open("/apps/a/issues/i");
    await screen.findByRole("heading", { name: "고쳐졌는지 확인" });
    const dock = await waitFor(() => { const el = document.querySelector<HTMLElement>(".sp-dock-slot > .issue-dock"); expect(el).not.toBeNull(); return el!; });
    fireEvent.click(within(dock).getByRole("button"));
    const area = await waitFor(() => { const el = document.querySelector("main .issue-copy textarea"); expect(el).not.toBeNull(); return el!; });
    expect(document.querySelector(".issue-dock")).toBeNull();
    expect(document.querySelector(".sp-dock-slot textarea")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(area));
    expect(within(document.querySelector<HTMLElement>("main .issue-copy")!).getByRole("button").textContent).toBe("다시 복사");
    // 처음부터 글을 가진 status는 낭독기가 놓칠 수 있어, 초점을 받은 전문 칸의 설명으로 막힌 안내가 읽힌다(T172 수정 2).
    const notice = document.getElementById(area.getAttribute("aria-describedby") ?? "");
    expect(notice?.getAttribute("role")).toBe("status");
    expect(notice?.textContent).toMatch(/^자동 복사가 막혔어요/);
  });
  it("복사가 막히지 않은 동안에는 전문 칸에 aria-describedby가 없어 빈 안내를 읽지 않는다(T172 검수 낮음, T173)", async () => {
    open("/apps/a/issues/i");
    await screen.findByRole("heading", { name: "고쳐졌는지 확인" });
    // 문제 상세 본문 안 요청문 전문(미리 보기 pre)과 복사 칸 어디에도 막힘 안내가 이어져 있지 않다.
    await waitFor(() => expect(document.querySelector(".sp-dock-slot > .issue-dock")).not.toBeNull());
    for (const area of document.querySelectorAll("textarea")) expect(area.getAttribute("aria-describedby")).toBeNull();
    cleanup();
    // 전문 칸이 늘 보이는 복사(압축 아님)도 막히기 전에는 설명을 잇지 않는다.
    render(<Copy text="쉽앤핑 연결 요청문" title="연결 요청문 복사" />);
    const area = document.querySelector("textarea")!;
    expect(area).not.toBeNull();
    expect(area.getAttribute("aria-describedby")).toBeNull();
    expect(document.querySelector(".sp-copy [role='status']")?.textContent).toBe("");
  });
  it("휴대폰 상세 화면의 머리말은 목록으로 돌아가는 링크를 둔다", async () => {
    open("/apps/a/issues/i");
    expect((await screen.findByRole("link", { name: "문제 목록으로 돌아가기" })).getAttribute("href")).toBe("/apps/a/issues");
  });
});

describe("페이지 내용", () => {
  it("개요의 숫자 카드는 각 페이지로 이어진다", async () => {
    open("/apps/a");
    const summary = within(await screen.findByRole("region", { name: "앱 상태 요약" }));
    // T120 H1: 열린 문제 수는 숫자 카드 대신 맨 위 상태 카드의 주 단추가 말한다.
    expect(summary.queryByText("열린 문제 수")).toBeNull();
    expect(summary.getByRole("link", { name: "문제 1개 보기" }).getAttribute("href")).toBe("/apps/a/issues");
    expect(summary.getByRole("link", { name: /^서버 CPU / }).getAttribute("href")).toBe("/apps/a/server");
    expect(summary.getByText("서버 CPU").nextElementSibling?.textContent).toBe("71%");
    expect(summary.getByText("메모리 62%")).toBeTruthy();
    expect(summary.getByText("사용").nextElementSibling?.textContent).toBe("1,234건");
    // 1,234건 중 2건 실패(0.16%)를 0%로 반올림하지 않는다.
    expect(summary.getByText("실패율").nextElementSibling?.textContent).toBe("0.2%");
  });
  it("서버 CPU 카드는 같은 표본의 앱 메모리를 숫자로 함께 보여 준다", async () => {
    open("/apps/a", fake(monitor(data => {
      data.serverSeries = { 1: [{ slot: 23, peaks: { system_cpu_pct: 71, mem_used_pct: 62, process_mem_mb: 512.5 } }] };
    })));
    const summary = within(await screen.findByRole("region", { name: "앱 상태 요약" }));
    expect(summary.getByText("메모리 62% · 앱 메모리 512.5MB")).toBeTruthy();
    cleanup();
    open("/apps/a", fake(monitor(data => { data.serverSeries = { 1: [{ slot: 23, peaks: { system_cpu_pct: 71, process_mem_mb: 300 } }] }; })));
    expect(within(await screen.findByRole("region", { name: "앱 상태 요약" })).getByText("앱 메모리 300MB")).toBeTruthy();
  });
  it("문제 목록은 상태별로 거른다", async () => {
    open("/apps/a/issues");
    const list = await screen.findByRole("list", { name: "문제 목록" });
    expect(within(list).getAllByRole("link").map(link => link.getAttribute("href"))).toEqual(["/apps/a/issues/i"]);
    expect(screen.getByRole("button", { name: "열린 문제 1", pressed: true })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "해결됨 1" }));
    expect(within(screen.getByRole("list", { name: "문제 목록" })).getAllByRole("link").map(link => link.getAttribute("href")))
      .toEqual(["/apps/a/issues/old"]);
    fireEvent.click(screen.getByRole("button", { name: "닫음 0" }));
    expect(screen.getByText("여기에 해당하는 문제가 없어요.")).toBeTruthy();
  });
  it("열린 문제가 없으면 문제 목록이 빈 화면 안내를 보여 준다", async () => {
    open("/apps/a/issues", fake(monitor(data => { data.incidents = []; })));
    expect(await screen.findByRole("heading", { name: "열린 문제가 없어요" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "개요 보기" }).getAttribute("href")).toBe("/apps/a");
  });
  it("기능 목록은 숫자 열을 가진 표이고 문제 있는 기능이 먼저다", async () => {
    open("/apps/a/features");
    const table = within(await screen.findByRole("table", { name: "기능별 상태" }));
    expect(table.getAllByRole("columnheader").map(cell => cell.textContent)).toEqual(
      ["기능", "상태", "사용", "실패", "보통 걸린 시간", "평소"]);
    const rows = table.getAllByRole("row").slice(1);
    expect(rows.map(row => within(row).getByRole("link").getAttribute("href"))).toEqual(
      ["/apps/a/features/f", "/apps/a/features/g"]);
    expect(within(rows[0]).getByText("문제 있어요")).toBeTruthy();
    expect(within(rows[0]).getByText("1,234건").className).toContain("sp-num");
    expect(within(rows[1]).getByText("사용을 기다려요")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "문제 있어요 1" }));
    expect(table.getAllByRole("row")).toHaveLength(2);
  });
  it("기능 표는 줄 어디를 눌러도 그 기능으로 가고 뒤로 가기 한 번이면 돌아온다", async () => {
    open("/apps/a/features");
    const table = within(await screen.findByRole("table", { name: "기능별 상태" }));
    fireEvent.click(within(table.getAllByRole("row")[1]).getByText("1,234건"));
    expect(await screen.findByRole("heading", { level: 1, name: "모임 신청" })).toBeTruthy();
    expect(path()).toBe("/apps/a/features/f");
    fireEvent.click(screen.getByRole("link", { name: "기능 목록으로 돌아가기" }));
    fireEvent.click(await screen.findByRole("link", { name: "모임 신청" }));
    await waitFor(() => expect(path()).toBe("/apps/a/features/f"));
  });
  it("기능이 없으면 연결 확인으로 안내한다", async () => {
    open("/apps/a/features", fake(monitor(data => { data.features = []; data.incidents = []; data.stats = []; })));
    expect(await screen.findByRole("heading", { name: "아직 기록된 기능이 없어요" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "연결 확인하기" }).getAttribute("href")).toBe("/apps/a/connect");
  });
  it("서버 상태는 서버 숫자를 보여 주고, 기록이 없으면 추가 연결을 안내한다", async () => {
    open("/apps/a/server");
    const panel = within(await screen.findByRole("region", { name: "서버 상태" }));
    expect(panel.getByRole("slider", { name: "서버 CPU" })).toBeTruthy();
    expect(screen.queryByRole("slider", { name: "사용 건수" })).toBeNull();
    cleanup();
    open("/apps/a/server", fake(monitor(data => { data.serverSeries = { 1: [] }; })));
    expect(await screen.findByRole("heading", { name: "서버 기록이 아직 없어요" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "추가 연결 요청문 복사" })).toBeTruthy();
  });
  it("외부 확인은 앱 설정에서 나와 별도 페이지가 됐다", async () => {
    open("/apps/a/probes");
    expect(await screen.findByText("먼저 깊게 추적할 기능을 등록해 주세요.")).toBeTruthy();
    cleanup();
    open("/apps/a/settings");
    await screen.findByRole("heading", { name: "앱 정보" });
    expect(screen.queryByRole("heading", { name: "바깥에서 확인" })).toBeNull();
    expect(screen.getByRole("link", { name: "외부 확인 주소 관리" }).getAttribute("href")).toBe("/apps/a/probes");
  });
  it("문제 상세의 확인 진행 표시는 확인 카드 안에 있다", async () => {
    const data = monitor(d => {
      d.versions.unshift({ version: "v2", first_seen_at: at(20), last_seen_at: at(1) });
      d.verification = { version: "v2", consecutive_successes: 3, latest_duration_ms: 100, latest_success: true };
      d.verificationIncidentId = "i";
    });
    open("/apps/a/issues/i", fake(data));
    const card = (await screen.findByRole("heading", { name: "고쳐졌는지 확인" })).closest("section")!;
    const meter = within(card).getByRole("img", { name: "5건 중 3건 확인" });
    expect(card.id).toBe("verification");
    expect(card.contains(meter)).toBe(true);
    expect(within(card).getByText("3 / 5건")).toBeTruthy();
  });
});

describe("최악 사례", () => {
  it("큰 숫자의 축 글자는 줄여 쓰고 작은 숫자는 그대로 쓴다", () => {
    expect([0, 4, 9999, 10000, 15000, 50000000].map(axisCount)).toEqual(["0건", "4건", "9,999건", "1만건", "1.5만건", "5000만건"]);
  });
  it("닫힌 '자세히' 카드는 무엇이 들어 있는지 한 줄로 알려 준다", async () => {
    open("/apps/a/issues/i");
    const summary = (await screen.findByText("자세히")).closest("summary")!;
    expect(summary.textContent).toBe("자세히기능 주소, 오류 예시 없음");
  });
});

describe("상태 화면", () => {
  it.each(["/apps/a", "/apps/a/issues", "/apps/a/features", "/apps/a/server"])("%s 로딩 중에는 뼈대를 보여 준다", async route => {
    open(route, fake(new Promise<Monitor>(() => {})));
    const loading = (await screen.findByRole("heading", { level: 1, name: "기록을 불러오는 중이에요." })).closest("[role=status]")!;
    expect(loading.getAttribute("aria-busy")).toBe("true");
    expect(loading.querySelectorAll("div[aria-hidden=true]").length).toBeGreaterThan(1);
    // 기록이 아직 없어도 메뉴는 주소만으로 그려서 다른 페이지로 갈 수 있다.
    expect(within(screen.getByRole("navigation", { name: "앱 메뉴" })).getAllByRole("link")).toHaveLength(7);
  });
  it.each(["/apps/a", "/apps/a/issues", "/apps/a/features", "/apps/a/server"])("%s 오류에는 다시 불러오기가 있다", async route => {
    const failing = fake();
    vi.mocked(failing.monitor).mockRejectedValue(Error("offline"));
    open(route, failing);
    const alert = within(await screen.findByRole("alert"));
    expect(alert.getByRole("heading", { level: 1, name: "기록을 불러오지 못했어요" })).toBeTruthy();
    fireEvent.click(alert.getByRole("button", { name: "다시 불러오기" }));
    await waitFor(() => expect(failing.monitor).toHaveBeenCalledTimes(2));
  });
  // T149: 실패 이유에 따라 할 일이 다르다. 세션 만료를 '연결 상태를 확인'으로 안내하지 않는다.
  it("로그인이 만료돼 실패하면 다시 로그인하라고 안내한다", async () => {
    const failing = fake();
    vi.mocked(failing.monitor).mockRejectedValue({ code: "PGRST303", message: "JWT expired", status: 401 });
    open("/apps/a", failing);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("로그인이 만료됐어요. 다시 로그인해 주세요.");
    expect(alert.textContent).not.toContain("JWT");
  });
  // T150(T149 제안 P4): 문장만 있으면 사용자가 로그인 화면을 스스로 찾아가야 한다. 단추로 바로 보내고, 보던 주소를 기억한다.
  it("로그인 만료 안내의 '다시 로그인'은 이 기기에서 로그아웃하고 로그인 화면으로 보내며 보던 주소를 기억한다", async () => {
    sessionStorage.clear();
    const failing = fake();
    vi.mocked(failing.monitor).mockRejectedValue({ code: "PGRST303", message: "JWT expired", status: 401 });
    open("/apps/a/issues", failing);
    const alert = within(await screen.findByRole("alert"));
    // 주 행동은 다시 로그인, 다시 불러오기는 보조(회색)로 남는다.
    const [first, second] = alert.getAllByRole("button");
    expect(first.textContent).toBe("다시 로그인");
    expect(second.textContent).toBe("다시 불러오기");
    expect(second.classList.contains("secondary")).toBe(true);
    fireEvent.click(first);
    await waitFor(() => expect(failing.logout).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("로그인이 만료됐어요. 다시 로그인하면 보던 화면으로 돌아가요.")).toBeTruthy();
    expect(sessionStorage.getItem("ship-ping-login-return")).toBe("/apps/a/issues");
    sessionStorage.clear();
  });
  it("로그인 만료가 아닌 실패에는 '다시 로그인' 단추를 보이지 않는다", async () => {
    const failing = fake();
    vi.mocked(failing.monitor).mockRejectedValue({ status: 503 });
    open("/apps/a", failing);
    const alert = within(await screen.findByRole("alert"));
    expect(alert.queryByRole("button", { name: "다시 로그인" })).toBeNull();
    expect(alert.getByRole("button", { name: "다시 불러오기" }).classList.contains("secondary")).toBe(false);
  });
  it("인터넷이 다시 연결되면 다음 주기를 기다리지 않고 바로 다시 읽는다", async () => {
    const failing = fake();
    vi.mocked(failing.monitor).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    open("/apps/a", failing);
    await screen.findByRole("alert");
    window.dispatchEvent(new Event("online"));
    await waitFor(() => expect(failing.monitor).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "기록을 불러오지 못했어요" })).toBeNull());
  });
});
