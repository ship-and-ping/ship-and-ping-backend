// V2-T19 앱 홈, 앱 개요, 웹 첫 화면, 웹 개요의 판단과 읽기. 모습과 겹침은 qa/t19-home-overview.mjs가 실제 브라우저에서 본다.
import { createClient } from "@supabase/supabase-js";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { App } from "./App";
import { gateway, type AppSummary, type Gateway } from "./data";
import { title } from "./incident-view";
import { appLine, appTo, homeScene, openIssues, overviewBars, overviewScene, pastLine, serverFacts, urgentFirst } from "./home-scene";
import { LateNote } from "./HomeScene";
import { useReturn } from "./issue-hooks";
import type { Feature, Incident, Monitor } from "./monitor-data";

const now = Date.parse("2026-11-25T09:10:00Z"), ago = (minutes: number) => new Date(now - minutes * 60000).toISOString();
const feature: Feature = { id: "f", name: "모임 신청", method: "POST", route: "/f", slow_threshold_ms: 5000, baselines: null };
const incident = (id: string, change: Partial<Incident> = {}): Incident => ({ id, feature_id: "f", kind: "failure", status: "open", opened_at: ago(12), closed_at: null, opened_version: "1.0", resolved_version: null,
  metric_at_open: { total: 20, failures: 6 }, metric_worst: null, notifications: [], ...change });
const app = (id: string, name: string, change: Partial<AppSummary> = {}): AppSummary => ({ id, name, created_at: ago(9000), first_record_at: ago(8000), last: ago(1), issues: 0, open: [], ...change });
const bad = (id: string, name: string, list: Incident[]) => app(id, name, { issues: list.length, open: list.map(i => ({ incident: i, feature })) });
const row = (hours: number, total: number, failures = 0) => ({ feature_id: "f", version: "1.0", bucket: ago(hours * 60), total, failures, hist: Array(16).fill(0), success_durations: { 400: total - failures } });
const monitor = (change: Partial<Monitor> = {}): Monitor => ({ name: "모임모아", features: [feature], incidents: [], stats: [row(1, 20), row(4, 20), row(7, 20), row(10, 20)],
  versions: [{ version: "1.0", first_seen_at: ago(9000), last_seen_at: ago(1) }], samples: [], errorKinds: [], insights: [], now, ...change });
const home = (apps: AppSummary[], fresh = true) => homeScene(apps, { at: now, fresh, now });
const over = (data: Monitor, fresh = true, days = 1) => overviewScene(data, { base: "/apps/a", days, at: now, fresh });
const say = ({ head }: { head: { lead: string; strong: string; tail: string } }) => [head.lead, head.strong + head.tail].filter(Boolean).join(" ");
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("가장 급한 문제", () => {
  it("기록 끊김, 실패, 느림, 미확인 순서이고 같은 실패면 비율이 높은 것, 그다음 최근 것이 먼저다", () => {
    const list = [incident("unknown", { kind: "unconfirmed" }), incident("slow", { kind: "slow" }), incident("old", { opened_at: ago(90) }), incident("new", { opened_at: ago(3) }),
      incident("most", { metric_at_open: { total: 20, failures: 18 }, opened_at: ago(300) }), incident("silent", { kind: "silent", feature_id: null })];
    expect(urgentFirst(list, i => i).map(i => i.id)).toEqual(["silent", "most", "new", "old", "slow", "unknown"]);
    expect(list[0].id).toBe("unknown");
  });
  it("가장 나빴던 때의 비율이 있으면 그 값으로 견준다", () => {
    expect(urgentFirst([incident("a", { metric_at_open: { total: 10, failures: 5 } }), incident("b", { metric_worst: { total: 10, failures: 9 } })], i => i)[0].id).toBe("b");
  });
  it("여러 앱의 문제를 한 줄로 모은다", () => {
    expect(openIssues([bad("a", "가", [incident("1", { kind: "slow" })]), bad("b", "나", [incident("2")])]).map(i => [i.app.id, i.incident.id])).toEqual([["b", "2"], ["a", "1"]]);
  });
  it("기록 끊김은 기능이 없이 와도 앱 전체의 일로 부른다", () => {
    const silent = incident("s", { kind: "silent", feature_id: null });
    const item = openIssues([{ ...app("a", "가"), issues: 1, open: [{ incident: silent }] }])[0];
    expect(title(item.feature, item.incident)).toBe("앱의 살아 있음 신호가 끊겼어요");
  });
  describe("50개보다 많아 덜 받았을 때", () => {
    const many = (kind: Incident["kind"], count: number) => Array.from({ length: count }, (_, n) => incident(kind + n, { kind, metric_at_open: { total: 20, failures: kind === "failure" ? 1 : 0 } }));
    const go = (open: Incident[], issues = 61) => home([{ ...bad("a", "가", open), issues }]).action;
    const list = { to: "/apps/a/issues", label: "문제 목록 보기" };
    it("급한 종류를 끝까지 받았으면 그 문제로 간다", () => {
      expect(go([incident("old", { opened_at: ago(900), metric_at_open: { total: 20, failures: 20 } }), ...many("slow", 49)])).toEqual({ to: "/apps/a/issues/old", label: "가장 급한 문제 보기" });
      expect(go([...many("failure", 49), incident("s", { kind: "silent", feature_id: null })])?.to).toBe("/apps/a/issues/s");
      expect(go([...many("slow", 49), ...many("unconfirmed", 1)])?.to).toBe("/apps/a/issues/slow0");
    });
    it("급한 종류가 잘렸거나 내용을 받지 못했으면 가장 급하다고 하지 않고 목록으로 간다", () => {
      expect([go(many("failure", 50)), go(many("slow", 50)), go([])]).toEqual([list, list, list]);
      expect(home([{ ...bad("a", "가", many("failure", 50)), issues: 61 }]).why).toContain("고르지 못했어요");
    });
    it("모두 받았으면 많아도 고른다", () => { expect(go(many("failure", 50), 50)?.label).toBe("가장 급한 문제 보기"); });
  });
});

describe("홈의 첫 문장", () => {
  it("모두 괜찮을 때만 파란 하늘이다", () => {
    expect(home([app("a", "모임모아"), app("b", "메뉴")])).toMatchObject({ sky: "clear", tone: "ok" });
    expect(say(home([app("a", "모임모아")]))).toBe("모임모아에 열린 문제가 없어요");
    // 홈은 실패 비율과 사용 수를 모르므로 어디서도 잘 돌아간다거나 괜찮다고 하지 않는다
    expect(JSON.stringify([home([app("a", "가"), app("b", "나")]), appLine(app("a", "가"), true, now)])).not.toMatch(/잘 돌아가|괜찮/);
  });
  it("문제가 있으면 노을이고 단추가 바로 그 문제로 간다", () => {
    const scene = home([bad("a b", "모임모아", [incident("i/1")]), app("b", "메뉴")]);
    expect([scene.sky, say(scene), scene.why, scene.action]).toEqual(["dusk", "모임모아에 문제가 생겼어요", "모임 신청이 20번 중 6번 실패했어요. 12분째예요.", { to: "/apps/a%20b/issues/i%2F1", label: "문제 보기" }]);
  });
  it("개수는 받은 목록이 아니라 센 값이고, 목록이 비어도 문제 목록으로 보낸다", () => {
    expect(say(home([{ ...bad("a", "가", [incident("1")]), issues: 73 }]))).toBe("가에 문제 73개가 생겼어요");
    expect(home([app("a", "가", { issues: 2, open: [] })]).action?.to).toBe("/apps/a/issues");
  });
  it.each([
    ["첫 기록 전", [app("a", "가", { first_record_at: null, last: null }), app("b", "나")], "가의 첫 기록을 기다려요", "다른 앱 1개는 열린 문제가 없어요."],
    ["하루 넘게 끊김", [app("a", "가", { last: ago(1441) }), app("b", "나")], "가에 하루 넘게 기록이 없어요", "다른 앱 1개는 열린 문제가 없어요."],
  ])("%s: 하늘을 칠하지 않고 연결 확인으로 안내한다", (_, apps, text, rest) => {
    const scene = home(apps);
    expect([scene.sky, scene.tone, say(scene), scene.action]).toEqual(["none", "plain", text, { to: "/apps/a/connect", label: "연결 확인하기" }]);
    expect(scene.why).toContain(rest);
    expect(home(apps, false).why).not.toContain("다른 앱");
  });
  it("정확히 하루까지는 괜찮고 그 뒤로는 아니다", () => {
    expect(home([app("a", "가", { last: ago(1439) })]).sky).toBe("clear");
    expect(home([app("a", "가", { last: ago(1440) })]).sky).toBe("none");
  });
  it("새로 읽지 못했으면 그때의 말로 바꾸고, 줄도 괜찮다고 하지 않는다", () => {
    const scene = home([app("a", "가")], false);
    expect([scene.sky, say(scene)]).toEqual(["none", "오후\u00a06:10에 확인했을 때는 열린 문제가 없었어요"]);
    expect([appLine(app("a", "가"), true, now).text, appLine(app("a", "가"), false, now).text, appLine(bad("a", "가", [incident("1")]), false, now).text]).toEqual(["기록이 오고 있어요", "지금은 몰라요", "문제 1개"]);
  });
  it("기록이 없는 앱은 연결 화면으로 간다", () => {
    expect([appTo(app("a", "가")), appTo(app("a", "가", { first_record_at: null }))]).toEqual(["/apps/a", "/apps/a/connect"]);
  });
});

describe("개요의 첫 문장", () => {
  it("괜찮으면 쓴 수와 걸린 시간을 말한다", () => {
    const scene = over(monitor());
    expect([scene.sky, say(scene), scene.why]).toEqual(["clear", "최근 24시간 80번 중 모두 성공했어요", "보통 약 400ms 걸려요. 마지막 기록은 1분 전이에요."]);
    expect(say(over(monitor({ stats: [row(1, 20, 1)] })))).toBe("최근 24시간 20번 중 19번 성공했어요");
    expect(say(over(monitor(), true, 7))).toMatch(/^최근 7일 /);
  });
  it("숨긴 기능은 세지 않는다", () => {
    expect(say(over(monitor({ features: [{ ...feature, hidden: true }] })))).toBe("최근 24시간 동안 쓴 기록이 없어요");
  });
  it.each([
    ["첫 기록 전", { stats: [], versions: [] }, "첫 기록을 기다리고 있어요", "연결 확인하기"],
    ["하루 넘게 끊김", { stats: [], versions: [{ version: "1", first_seen_at: ago(9000), last_seen_at: ago(3000) }] }, "하루 넘게 기록이 없어요", "연결 확인하기"],
    ["쓴 기록 없음", { stats: [] }, "최근 24시간 동안 쓴 기록이 없어요", undefined],
    ["세 번뿐", { stats: [row(1, 3)] }, "최근 24시간 기록이 3번뿐이에요", undefined],
    ["열린 문제 없이 실패 20%", { stats: [row(1, 20, 4)] }, "최근 24시간 20번 중 4번 실패했어요", "기능 보기"],
  ] as [string, Partial<Monitor>, string, string | undefined][])("%s: 괜찮다고 하지 않는다", (_, change, text, button) => {
    const scene = over(monitor(change));
    expect([scene.sky, scene.tone, say(scene), scene.action?.label]).toEqual(["none", "plain", text, button]);
  });
  it("새로 읽지 못했으면 그때의 말이고, 열린 문제는 그대로 말한다", () => {
    expect(over(monitor(), false)).toMatchObject({ sky: "none", tone: "plain" });
    expect(over(monitor({ incidents: [incident("i")] }), false)).toMatchObject({ sky: "dusk", action: { to: "/apps/a/issues/i" } });
  });
});

describe("개요 막대", () => {
  it("24시간은 2시간씩 열두 칸이고 문제가 열린 칸과 많이 실패한 칸만 주황이다", () => {
    const bars = overviewBars(monitor({ stats: [row(.1, 20), row(4, 20, 1), row(7, 20, 10), row(10, 10)], incidents: [incident("i", { opened_at: ago(5) })] }))!;
    expect(bars.bars).toHaveLength(12);
    expect(bars.bars.filter(b => b.tone === "bad").map(b => b.label)).toEqual(["오전 10시부터 20번 중 10번 실패", "오후 6시부터 20번 모두 성공"]);
    expect(bars.bars.filter(b => b.tone === "plain").map(b => b.label)).toEqual(["오전 8시부터 10번 모두 성공", "오후 2시부터 20번 중 1번 실패"]);
    expect([bars.from, bars.to, Math.max(...bars.bars.map(b => b.size))]).toEqual(["어제 오후 8시", "지금", 1]);
  });
  it("기록이 세 칸보다 적으면 그리지 않는다", () => { expect(overviewBars(monitor({ stats: [row(1, 20), row(4, 20)] }))).toBeNull(); });
  it("7일은 하루씩, 1시간은 5분씩이다", () => {
    expect(overviewBars(monitor({ stats: [row(1, 5), row(30, 5), row(60, 5)] }), 7)!.bars).toHaveLength(7);
    expect(overviewBars(monitor({ stats: [row(.05, 5), row(.3, 5), row(.6, 5)] }), 1 / 24)!.name).toBe("최근 1시간 사용 기록, 5분씩");
  });
});

it("서버와 지난 문제는 받은 값만 말한다", () => {
  expect(serverFacts(monitor())).toBeNull();
  expect(serverFacts(monitor({ serverSeries: { 1: [{ slot: 0, peaks: { process_cpu_pct: 95 } }] } }))).toEqual({ busy: true, facts: ["프로세스 CPU 95%"] });
  expect([pastLine(monitor()).text, pastLine(monitor({ incidents: [incident("a", { status: "resolved" }), incident("b", { status: "quiet" })] })).text])
    .toEqual(["지난 문제가 없어요.", "2개 가운데 1개는 해결을 확인했어요."]);
});

it("앱 목록은 앱마다 두 번만 묻고, 열린 문제의 내용과 전체 개수를 한 답에서 받는다", async () => {
  const calls: URL[] = [], methods: string[] = [];
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input)), table = url.pathname.split("/").pop();
    calls.push(url); methods.push(init?.method ?? "GET");
    const body = table === "apps" ? [{ id: "a", name: "가", url: null, created_at: ago(9000), first_record_at: ago(8000) }] : table === "incidents"
      ? [{ ...incident("i"), notifications: undefined, features: { id: "f", name: "모임 신청", method: "POST", route: "/f", slow_threshold_ms: 5000 } }] : [{ last_seen_at: ago(1) }];
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json", "content-range": "0-0/73" } });
  };
  const list = await gateway(createClient("https://fixture.supabase.co", "fixture", { auth: { persistSession: false }, global: { fetch } })).apps();
  expect(calls.map(url => url.pathname.split("/").pop()).sort()).toEqual(["app_versions", "apps", "incidents"]);
  expect(new Set(methods)).toEqual(new Set(["GET"]));
  const query = calls.find(url => url.pathname.endsWith("/incidents"))!.searchParams;
  expect([query.get("status"), query.get("limit"), query.get("app_id")]).toEqual(["eq.open", "50", "eq.a"]);
  // 종류순으로 받아야 50개를 넘어도 급한 종류가 잘리지 않는다
  expect(query.get("order")).toBe("kind.asc,opened_at.desc,id.asc");
  expect(list[0]).toMatchObject({ issues: 73, last: ago(1), open: [{ incident: { id: "i", notifications: [] }, feature: { id: "f", name: "모임 신청", baselines: null } }] });
});

describe("늦어질 때와 돌아왔을 때", () => {
  it("2초가 지나야 늦어진다고 말하고, 끊기면 그 말로 바꾼다", () => {
    vi.useFakeTimers();
    render(<LateNote />);
    act(() => { vi.advanceTimersByTime(1999); });
    expect(screen.getByRole("status").textContent).toBe("");
    act(() => { vi.advanceTimersByTime(1); });
    expect(screen.getByRole("status").textContent).toBe("평소보다 오래 걸리고 있어요. 인터넷 연결을 확인해 주세요. 계속 불러오는 중이에요.");
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    fireEvent(window, new Event("offline"));
    expect(screen.getByRole("status").textContent).toBe("인터넷이 끊겼어요. 다시 연결하면 저절로 불러와요.");
  });
  it("읽은 지 1분이 지난 화면으로 돌아올 때만 다시 읽는다", () => {
    vi.useFakeTimers();
    const run = vi.fn();
    function Screen({ at }: { at: number }) { useReturn(run, at); return null; }
    const back = (state: DocumentVisibilityState) => { vi.spyOn(document, "visibilityState", "get").mockReturnValue(state); fireEvent(document, new Event("visibilitychange")); };
    const { rerender } = render(<Screen at={0} />);
    vi.advanceTimersByTime(120_000);
    back("visible");
    expect(run).not.toHaveBeenCalled();
    rerender(<Screen at={Date.now()} />);
    vi.advanceTimersByTime(60_000);
    back("visible");
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    back("hidden");
    expect(run).not.toHaveBeenCalled();
    back("visible");
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe("리뷰에서 나온 경계", () => {
  it("모두 셀 수 없는 결과면 모른다고 하고, 셀 수 있는 것이 적어도 괜찮다고 하지 않는다", () => {
    const some = (total: number, client_errors: number) => over(monitor({ stats: [{ ...row(1, total), client_errors }] }));
    expect([some(50, 50).sky, say(some(50, 50))]).toEqual(["none", "최근 24시간 50번은 결과를 알 수 없어요"]);
    expect([some(50, 49).sky, say(some(50, 49))]).toEqual(["none", "최근 24시간 50번 중 49번은 결과를 알 수 없어요"]);
    expect([some(50, 10).sky, some(50, 10).why]).toEqual(["clear", expect.stringContaining("성공과 실패로 셀 수 없는 10번은 뺐어요.")]);
  });
  it("문제가 열린 채 하루 넘게 끊기면 끊긴 것도 말한다", () => {
    const scene = over(monitor({ incidents: [incident("i")], versions: [{ version: "1", first_seen_at: ago(9000), last_seen_at: ago(3000) }] }));
    expect([scene.sky, scene.why]).toEqual(["dusk", "12분째예요. 마지막 기록은 11월 23일이에요. 그 뒤로 하루 넘게 기록이 없어요. 쓴 사람이 없었거나 연결이 끊겼을 수 있어요."]);
    // 앱 멈춤은 제목이 이미 그 말이라 되풀이하지 않는다
    expect(over(monitor({ incidents: [incident("i", { kind: "silent", feature_id: null })], versions: [{ version: "1", first_seen_at: ago(9000), last_seen_at: ago(3000) }] })).why).toBe("12분째예요. 마지막 기록은 11월 23일이에요.");
  });
  it("버전 신호만 오고 쓴 적이 없으면 첫 기록을 기다린다고 말한다", () => {
    expect(say(over(monitor({ stats: [], features: [] })))).toBe("첫 기록을 기다리고 있어요");
    // 자원 표본만 보내던 앱이 끊기면 첫 기록이 아니라 끊김을 말한다
    expect(say(over(monitor({ stats: [], features: [], versions: [{ version: "1", first_seen_at: ago(9000), last_seen_at: ago(3000) }] })))).toBe("하루 넘게 기록이 없어요");
  });
  it("막 시작한 칸이 비었으면 그리지 않고, 4번 이하의 실패는 주황으로 칠하지 않는다", () => {
    const bars = overviewBars(monitor({ stats: [row(1, 4, 4), row(4, 5, 1), row(7, 20)] }))!;
    expect(bars.bars).toHaveLength(11);
    expect(bars.bars.filter(b => b.tone === "bad").map(b => b.label)).toEqual(["오후 2시부터 5번 중 1번 실패"]);
  });
});

/** 네 화면을 실제 라우터로 연다 */
const real = () => new Date().toISOString();
const live = (issues = 0): AppSummary => ({ ...app("a", "모임모아"), first_record_at: real(), last: real(), issues, open: issues ? [{ incident: incident("i", { opened_at: real() }), feature }] : [] });
const liveData = (issues = 0): Monitor => monitor({ now: Date.now(), stats: [{ ...row(0, 20), bucket: real() }], versions: [{ version: "1", first_seen_at: real(), last_seen_at: real() }], incidents: issues ? [incident("i", { opened_at: real() })] : [] });
function open(path: string, appMode: boolean, apps: AppSummary[] = [live()]) {
  const api = { session: vi.fn(async () => "member"), listen: () => () => {}, logout: vi.fn(), firstVisit: vi.fn(async () => false), apps: vi.fn(async () => apps), monitor: vi.fn(async () => liveData()),
    snapshot: vi.fn(async () => ({ app: apps[0], labels: [] })), settings: vi.fn(async () => ({ email: true, channel: null, connected: false, broken: false })), devices: vi.fn(async () => []) };
  render(<MemoryRouter initialEntries={[path]}><App api={api as unknown as Gateway} ingest="https://ingest.example.invalid" appMode={appMode} /></MemoryRouter>);
  return api;
}
const heroTitle = () => document.getElementById("scene-title")?.textContent ?? "";
const sky = () => document.querySelector(".ax-sky")?.className;
const four: [string, string, boolean, "apps" | "monitor"][] = [["앱 홈", "/apps", true, "apps"], ["앱 개요", "/apps/a", true, "monitor"], ["웹 첫 화면", "/apps", false, "apps"], ["웹 개요", "/apps/a", false, "monitor"]];
describe("오래된 기록으로 괜찮다고 하지 않는다", () => {
  const later = (ms: number) => { const at = Date.now() + ms; vi.spyOn(Date, "now").mockReturnValue(at); };
  const good = () => waitFor(() => expect(heroTitle()).toMatch(/열린 문제가 없어요|성공했어요/));
  it.each(four.slice(0, 3))("%s: 1분 넘게 지난 뒤 돌아오면 다시 읽어 새로 열린 문제를 말한다", async (_, path, appMode, kind) => {
    const api = open(path, appMode);
    await good();
    api.apps.mockResolvedValue([live(1)]); api.monitor.mockResolvedValue(liveData(1));
    const calls = api[kind].mock.calls.length;
    fireEvent(document, new Event("visibilitychange"));
    expect(api[kind]).toHaveBeenCalledTimes(calls);
    later(61_000);
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => expect(sky()).toContain("is-dusk"));
  });
  it.each(four)("%s: 1분 넘게 지난 뒤 돌아왔는데 1초 안에 읽지 못하면 그때의 말로 바꾼다", async (_, path, appMode, kind) => {
    const api = open(path, appMode);
    await good();
    (api[kind] as ReturnType<typeof vi.fn>).mockImplementation(() => new Promise(() => {}));
    later(61_000);
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => expect(heroTitle()).toMatch(/확인했을 때는 (괜찮았어요|열린 문제가 없었어요)/), { timeout: 3000 });
  });
  it.each(four)("%s: 끊겼다 다시 연결돼도 새로 읽기 전에는 괜찮다고 하지 않는다", async (_, path, appMode, kind) => {
    const api = open(path, appMode);
    await good();
    later(5_000);
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    fireEvent(window, new Event("offline"));
    await waitFor(() => expect(sky()).toContain("is-none"));
    let answer!: () => void;
    const value = kind === "apps" ? [live()] : liveData();
    (api[kind] as ReturnType<typeof vi.fn>).mockImplementation(() => new Promise(done => { answer = () => done(value); }));
    online.mockReturnValue(true);
    later(9_000);
    fireEvent(window, new Event("online"));
    await waitFor(() => expect(answer).toBeTypeOf("function"));
    expect(heroTitle()).toMatch(/확인했을 때는 (괜찮았어요|열린 문제가 없었어요)/);
    await act(async () => { answer(); });
    await good();
  });
  it("웹 첫 화면: 실패한 뒤 다시 읽는 동안에도 안내를 남긴다", async () => {
    const api = open("/apps", false);
    await good();
    api.apps.mockRejectedValueOnce(Error("offline"));
    fireEvent(window, new Event("online"));
    await screen.findByText(/새 기록을 불러오지 못했어요/);
    let answer!: (apps: AppSummary[]) => void;
    api.apps.mockImplementationOnce(() => new Promise(done => { answer = done; }));
    fireEvent.click(screen.getByRole("button", { name: "다시 불러오기" }));
    await waitFor(() => expect(answer).toBeTypeOf("function"));
    expect(heroTitle()).toMatch(/열린 문제가 없었어요/);
    await act(async () => { answer([live()]); });
    await good();
    expect(screen.queryByText(/새 기록을 불러오지 못했어요/)).toBeNull();
  });
  it("내 앱 탭: 끊기면 괜찮은 앱도 지금은 모른다고 하고, 하루 넘게 끊긴 앱은 그렇게 말한다", async () => {
    open("/apps/mine", true, [live(), { ...app("b", "메뉴"), last: ago(9000) }]);
    await screen.findByText("기록이 오고 있어요");
    expect(screen.getByText("하루 넘게 기록이 없어요")).toBeTruthy();
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    fireEvent(window, new Event("offline"));
    expect(await screen.findByText("지금은 몰라요")).toBeTruthy();
  });
});
it("앱 홈: 받은 것보다 문제가 많으면 전체 개수로 말하고, 펼치면 나머지로 가는 줄이 있다", async () => {
  open("/apps", true, [{ ...live(73), open: Array.from({ length: 50 }, (_, n) => ({ incident: incident("i" + n, { opened_at: real() }), feature })) }]);
  await waitFor(() => expect(heroTitle()).toContain("문제 73개"));
  fireEvent.click(screen.getByRole("button", { name: "모두 보기 73" }));
  expect(document.querySelectorAll("#ax-open-list > li")).toHaveLength(51);
  expect(screen.getByRole("link", { name: /모임모아의 나머지 문제 보기/ }).getAttribute("href")).toBe("/apps/a/issues");
});

it("앱 홈 목록: 기록 끊김이 다른 문제와 함께 열려도 앱 전체의 일로 쓴다", async () => {
  open("/apps", true, [{ ...live(2), open: [{ incident: incident("i", { opened_at: real() }), feature }, { incident: incident("s", { kind: "silent", feature_id: null, opened_at: real() }) }] }]);
  const row = await screen.findByRole("link", { name: /살아 있음 신호가 끊겼어요/ });
  expect(row.textContent).toContain("앱의 살아 있음 신호가 끊겼어요");
  expect(row.getAttribute("href")).toBe("/apps/a/issues/s");
});
