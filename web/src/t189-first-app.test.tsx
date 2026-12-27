// T189 가입 간편화 시안 B 1단계: 처음 로그인하고 앱이 0개면 '내 첫 앱'을 저절로 만들어 연결하기로, 연결하기 머리에서 이름 고치기.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { StrictMode } from "react";
import { cleanup, configure, fireEvent, getConfig, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { App } from "./App";
import { firstAppName, makeFirstApp } from "./first-app";
import type { AppSummary, Gateway } from "./data";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
// T196: routes.test.tsx와 같은 이유로 findBy·waitFor 한도만 1초에서 4초로 늘린다. 기다리는 조건은 바꾸지 않는다.
const asyncLimit = getConfig().asyncUtilTimeout;
beforeAll(() => { configure({ asyncUtilTimeout: 4000 }); vi.setConfig({ testTimeout: 20_000 }); });
afterAll(() => { configure({ asyncUtilTimeout: asyncLimit }); vi.resetConfig(); });

const pub = "sp_pub_" + "0".repeat(64);
const secret = "sp_srv_" + "1".repeat(64);
const base = "https://ingest.example.invalid";
const app: AppSummary = { id: "a", name: firstAppName, url: null, first_record_at: null, created_at: new Date().toISOString(), issues: 0, last: null };

function fake(): Gateway {
  return {
    account: vi.fn(async () => ({ email: "<me>@example.invalid", joined: app.created_at, method: "이메일과 비밀번호" })),
    withdraw: vi.fn(async () => "done" as const),
    checkAccount: vi.fn(async () => "exists" as const),
    appKeys: vi.fn(async () => []),
    editApp: vi.fn(async () => {}), removeApp: vi.fn(), revokeKey: vi.fn(),
    settings: vi.fn(async () => ({ email: false, channel: null, connected: false, broken: false })),
    deepFeatures: vi.fn(), saveDeep: vi.fn(), deleteDeep: vi.fn(), deepCounts: vi.fn(),
    firstResult: vi.fn(), emailSetting: vi.fn(),
    devices: vi.fn(async () => []), removeDevice: vi.fn(),
    withPushRegistration: action => action({ registerPush: vi.fn(), removeEndpoint: vi.fn() }),
    pushEnabled: vi.fn(), testPush: vi.fn(), testSlack: vi.fn(), disconnectSlack: vi.fn(), slack: vi.fn(),
    session: vi.fn(async () => "member"),
    listen: () => () => {},
    login: vi.fn(), passwordLogin: vi.fn(),
    sendInstallMail: vi.fn(), requestLoginCode: vi.fn(), verifyLoginCode: vi.fn(), pushReady: vi.fn(),
    signup: vi.fn(), requestReset: vi.fn(), updatePassword: vi.fn(), reauthenticate: vi.fn(),
    logout: vi.fn(async () => {}),
    firstVisit: vi.fn(async () => true),
    apps: vi.fn(async () => []),
    create: vi.fn(async () => "a"),
    issue: vi.fn(async (_id, kind) => (kind === "pub" ? pub : secret)),
    monitor: vi.fn(), threshold: vi.fn(), dismiss: vi.fn(),
    snapshot: vi.fn(async () => ({ app, labels: [] })),
    save: vi.fn(async () => []),
  };
}
function open(path: string, api: Gateway, strict = false) {
  const tree = <MemoryRouter initialEntries={[path]}><App api={api} ingest={base} /></MemoryRouter>;
  return render(strict ? <StrictMode>{tree}</StrictMode> : tree);
}
const heading = (name: string | RegExp) => screen.findByRole("heading", { level: 1, name });

describe("첫 앱 자동 만들기", () => {
  it("첫 방문에 앱이 0개면 '내 첫 앱'을 하나 만들고 수집 키를 받아 연결하기로 간다", async () => {
    const api = fake();
    open("/login", api);
    expect(await heading("연결하기")).toBeTruthy();
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(api.create).toHaveBeenCalledWith(firstAppName, "");
    expect(api.issue).toHaveBeenCalledWith("a", "pub");
    // 받은 키를 연결하기에 넘겨, 브라우저만을 고르면 재발급 없이 바로 요청문을 복사할 수 있다.
    fireEvent.click(await screen.findByRole("button", { name: "브라우저만" }));
    expect(await screen.findByRole("button", { name: "연결 요청문 복사(키 포함)" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "수집 키 재발급" })).toBeNull();
    expect(new XMLSerializer().serializeToString(document.body)).not.toContain(pub);
  });

  it("만드는 동안 클레이 판 안에 준비 표시를 보인다", async () => {
    const api = fake();
    let finish: (id: string) => void = () => {};
    vi.mocked(api.create).mockImplementation(() => new Promise<string>(resolve => { finish = resolve; }));
    open("/login", api);
    const title = await heading(firstAppName + "을 준비하고 있어요");
    const card = title.closest("section");
    expect(card?.classList.contains("sp-clay")).toBe(true);
    expect(card?.getAttribute("aria-busy")).toBe("true");
    expect(card?.querySelector('[role="status"]')?.textContent).toBe("곧 연결하기 화면으로 가요.");
    // 새 애니메이션 없이 기존 양 그림(정지 PNG)을 쓴다.
    expect(card?.querySelector("img.sheep-img")).toBeTruthy();
    finish("a");
    expect(await heading("연결하기")).toBeTruthy();
  });

  it("StrictMode 이중 실행에서도 앱을 하나만 만든다", async () => {
    const api = fake();
    open("/login", api, true);
    expect(await heading("연결하기")).toBeTruthy();
    expect(api.firstVisit).toHaveBeenCalledTimes(1);
    expect(api.create).toHaveBeenCalledTimes(1);
  });

  it("같은 탭에서 겹쳐 부르면 진행 중인 만들기 하나를 나눠 쓴다", async () => {
    const api = fake();
    const [one, two] = await Promise.all([makeFirstApp(api), makeFirstApp(api)]);
    expect(one).toEqual(two);
    expect(api.create).toHaveBeenCalledTimes(1);
  });

  it("다른 탭·기기가 먼저 만들어 다시 읽은 목록에 같은 이름 앱이 있으면 새로 만들지 않고 그 앱 연결하기로 간다", async () => {
    const api = fake();
    vi.mocked(api.apps).mockResolvedValueOnce([]).mockResolvedValue([{ ...app, id: "b" }]);
    open("/login", api);
    expect(await heading("연결하기")).toBeTruthy();
    expect(api.create).not.toHaveBeenCalled();
    expect(api.issue).not.toHaveBeenCalled();
    await waitFor(() => expect(api.snapshot).toHaveBeenCalledWith("b"));
  });

  it("두 번째 탭은 첫 탭이 만든 앱을 찾는다(만들기 직전 다시 읽기)", async () => {
    const api = fake();
    const rows: AppSummary[] = [];
    vi.mocked(api.apps).mockImplementation(async () => rows);
    vi.mocked(api.create).mockImplementation(async () => {
      rows.push({ ...app, id: "a" });
      return "a";
    });
    expect((await makeFirstApp(api)).kind).toBe("made");
    expect(await makeFirstApp(api)).toEqual({ kind: "found", id: "a", arrived: false });
    expect(api.create).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["베타 정원 가득", { code: "PT409", message: "beta capacity reached" }, "베타 정원이 찼어요"],
    ["네트워크", new TypeError("Failed to fetch"), "앱 등록 결과를 확인하지 못했어요. 내 앱 목록을 먼저 확인해 주세요."],
  ])("만들기가 실패하면(%s) 앱 등록 화면에 기존 오류 안내를 보인다", async (_case, cause, message) => {
    const api = fake();
    vi.mocked(api.create).mockRejectedValue(cause);
    open("/login", api);
    expect(await heading("앱 등록")).toBeTruthy();
    expect((await screen.findByRole("alert")).textContent).toContain(message);
    expect(api.issue).not.toHaveBeenCalled();
  });

  it("회원당 3개 한도로 실패하면 앱 등록 화면이 목록을 다시 읽어 한도 안내를 보인다", async () => {
    const api = fake();
    vi.mocked(api.apps).mockResolvedValueOnce([]).mockResolvedValueOnce([])
      .mockResolvedValue([app, { ...app, id: "b" }, { ...app, id: "c" }]);
    vi.mocked(api.create).mockRejectedValue({ message: "app limit reached" });
    open("/login", api);
    expect(await heading("앱 등록")).toBeTruthy();
    expect(await screen.findByText(/무료 베타는 앱 3개까지예요/)).toBeTruthy();
  });

  it("첫 방문이어도 앱이 있으면 만들지 않고 내 앱으로 간다", async () => {
    const api = fake();
    vi.mocked(api.apps).mockResolvedValue([{ ...app, name: "모임모아" }]);
    open("/login", api);
    expect(await heading("내 앱")).toBeTruthy();
    expect(api.create).not.toHaveBeenCalled();
  });

  it("첫 방문이 아니고 앱이 0개면 지금처럼 빈 내 앱을 보인다", async () => {
    const api = fake();
    vi.mocked(api.firstVisit).mockResolvedValue(false);
    open("/login", api);
    expect(await heading("내 앱")).toBeTruthy();
    expect(await screen.findByText("아직 등록한 앱이 없어요")).toBeTruthy();
    expect(api.create).not.toHaveBeenCalled();
  });

  it("앱 등록 화면과 경로는 그대로다", async () => {
    const api = fake();
    vi.mocked(api.firstVisit).mockResolvedValue(false);
    open("/apps/new", api);
    expect(await heading("앱 등록")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(api.create).not.toHaveBeenCalled();
  });
});

// 같은 브라우저의 탭 둘: 탭마다 Gateway는 따로지만 서버(앱 목록, 첫 방문 표시)는 하나다.
function twoTabs(log: string[]) {
  const rows: AppSummary[] = [];
  let visited = false;
  const tab = (name: string): Gateway => {
    const api = fake();
    vi.mocked(api.apps).mockImplementation(async () => {
      log.push(name + ":apps:" + rows.length);
      return [...rows];
    });
    vi.mocked(api.firstVisit).mockImplementation(async () => {
      log.push(name + ":firstVisit");
      const first = !visited;
      visited = true;
      return first;
    });
    vi.mocked(api.create).mockImplementation(async () => {
      log.push(name + ":create");
      // 서버 왕복 사이에 다른 탭이 끼어들 틈을 준다.
      await new Promise(resolve => setTimeout(resolve, 5));
      rows.push({ ...app, id: "a" });
      return "a";
    });
    return api;
  };
  return { one: tab("one"), two: tab("two") };
}
// 브라우저의 LockManager처럼 같은 이름의 요청을 하나씩 차례로 돌린다.
function fakeLocks() {
  const names: string[] = [];
  let tail: Promise<unknown> = Promise.resolve();
  const manager = {
    request: (name: string, callback: () => Promise<unknown>) => {
      names.push(name);
      const run = tail.then(() => callback());
      tail = run.catch(() => {});
      return run;
    },
  };
  Object.defineProperty(navigator, "locks", { value: manager, configurable: true });
  return names;
}

describe("Web Locks로 탭끼리 차례 지키기", () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, "locks");
  });

  it("앞 탭이 첫 방문 표시를 읽고 앱을 다 만든 뒤에야 뒤 탭이 목록을 읽는다", async () => {
    const names = fakeLocks();
    const log: string[] = [];
    const { one, two } = twoTabs(log);
    const [first, second] = await Promise.all([makeFirstApp(one), makeFirstApp(two)]);
    expect(names).toEqual(["ship-ping-first-app", "ship-ping-first-app"]);
    // 앞 탭은 만들기 직전에 한 번 더 읽는다(다른 기기 대비). 뒤 탭의 읽기는 모두 앞 탭의 만들기 뒤다.
    expect(log).toEqual(["one:apps:0", "one:firstVisit", "one:apps:0", "one:create", "two:apps:1", "two:firstVisit"]);
    expect(first.kind).toBe("made");
    // 뒤 탭은 빈 목록을 보지 않고, 첫 방문 표시가 이미 쓰여 앱이 있는 내 앱으로 간다.
    expect(second).toEqual({ kind: "list" });
  });

  it("두 탭이 동시에 불러도 앱은 하나만 만든다", async () => {
    fakeLocks();
    const { one, two } = twoTabs([]);
    await Promise.all([makeFirstApp(one), makeFirstApp(two)]);
    expect(vi.mocked(one.create).mock.calls.length + vi.mocked(two.create).mock.calls.length).toBe(1);
    expect(one.issue).toHaveBeenCalledTimes(1);
    expect(two.issue).not.toHaveBeenCalled();
  });

  it("뒤 탭 화면은 빈 내 앱을 거치지 않고 앞 탭이 만든 앱이 든 내 앱을 보인다", async () => {
    fakeLocks();
    const { one, two } = twoTabs([]);
    const ahead = makeFirstApp(one);
    open("/login", two);
    expect(await heading("내 앱")).toBeTruthy();
    expect((await screen.findAllByText(firstAppName)).length).toBeGreaterThan(0);
    expect(screen.queryByText("아직 등록한 앱이 없어요")).toBeNull();
    expect((await ahead).kind).toBe("made");
    expect(two.create).not.toHaveBeenCalled();
  });

  it("목록이나 첫 방문 표시를 읽지 못하면 앱을 만들지 않고 다시 시도 안내를 보인다", async () => {
    fakeLocks();
    const api = fake();
    vi.mocked(api.firstVisit).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    open("/login", api);
    expect(await heading("앱 목록을 불러오지 못했어요")).toBeTruthy();
    expect(api.create).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /다시/ }));
    expect(await heading("연결하기")).toBeTruthy();
    expect(api.create).toHaveBeenCalledTimes(1);
  });
});

describe("연결하기 이름 고치기", () => {
  async function startEditing(api: Gateway) {
    open("/apps/a/connect", api);
    fireEvent.click(await screen.findByRole("button", { name: "이름 고치기" }));
    return screen.getByRole("textbox", { name: "앱 이름" }) as HTMLInputElement;
  }

  it("그 자리에서 이름을 고쳐 저장하고, 저장이 끝난 뒤에만 저장했어요를 보인다", async () => {
    const api = fake();
    let done: () => void = () => {};
    vi.mocked(api.editApp).mockImplementation(() => new Promise<void>(resolve => { done = resolve; }));
    const input = await startEditing(api);
    expect(input.value).toBe(firstAppName);
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: "  모임모아  " } });
    fireEvent.click(screen.getByRole("button", { name: "이름 저장" }));
    expect(api.editApp).toHaveBeenCalledWith("a", "모임모아", "");
    expect(screen.queryByText("저장했어요")).toBeNull();
    done();
    expect(await screen.findByText("저장했어요")).toBeTruthy();
    expect(screen.getByText("앱 이름을 저장했어요.")).toBeTruthy();
    const again = screen.getByRole("button", { name: "이름 고치기" });
    expect(document.activeElement).toBe(again);
    expect(screen.getByRole("navigation", { name: "현재 위치" }).textContent).toContain("모임모아");
  });

  it("저장이 실패하면 저장했어요 없이 오류를 알리고 고친 이름을 그대로 둔다", async () => {
    const api = fake();
    vi.mocked(api.editApp).mockRejectedValue(new TypeError("Failed to fetch"));
    const input = await startEditing(api);
    fireEvent.change(input, { target: { value: "모임모아" } });
    fireEvent.click(screen.getByRole("button", { name: "이름 저장" }));
    expect((await screen.findByRole("alert")).textContent).toContain("이름을 저장하지 못했어요");
    expect(screen.queryByText("저장했어요")).toBeNull();
    expect(screen.queryByText("앱 이름을 저장했어요.")).toBeNull();
    expect((screen.getByRole("textbox", { name: "앱 이름" }) as HTMLInputElement).value).toBe("모임모아");
    expect(screen.getByRole("navigation", { name: "현재 위치" }).textContent).toContain(firstAppName);
  });

  it.each([["빈 이름", "   "], ["41자", "가".repeat(41)]])("%s은 앱 설정과 같은 검사로 막고 저장하지 않는다", async (_case, value) => {
    const api = fake();
    const input = await startEditing(api);
    fireEvent.change(input, { target: { value } });
    fireEvent.click(screen.getByRole("button", { name: "이름 저장" }));
    expect(await screen.findByText("앱 이름을 적어 주세요(1~40자)")).toBeTruthy();
    expect(api.editApp).not.toHaveBeenCalled();
  });

  it("키 없이 연 연결하기에서 브라우저만을 고르면 재발급 단추는 켜져 있고 눌러 요청문이 나온다(캡처 준비 단계와 같은 흐름)", async () => {
    const api = fake();
    open("/apps/a/connect", api);
    fireEvent.click(await screen.findByRole("button", { name: "브라우저만" }));
    const reissue = screen.getByRole("button", { name: /키 재발급$/ }) as HTMLButtonElement;
    expect(reissue.disabled).toBe(false);
    expect(reissue.closest("[aria-disabled=true], fieldset:disabled, [inert]")).toBeNull();
    fireEvent.click(reissue);
    expect(await screen.findByRole("button", { name: "연결 요청문 복사(키 포함)" })).toBeTruthy();
  });

  it("Esc를 누르면 저장하지 않고 이전 이름으로 닫고 이름 고치기 단추로 돌아간다", async () => {
    const api = fake();
    const input = await startEditing(api);
    fireEvent.change(input, { target: { value: "다른 이름" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "앱 이름" })).toBeNull();
    expect(api.editApp).not.toHaveBeenCalled();
    const again = screen.getByRole("button", { name: "이름 고치기" });
    expect(document.activeElement).toBe(again);
    expect(screen.getByRole("navigation", { name: "현재 위치" }).textContent).toContain(firstAppName);
    // 다시 펼치면 고치다 만 이름이 아니라 이전 이름이 들어 있다.
    fireEvent.click(again);
    expect((screen.getByRole("textbox", { name: "앱 이름" }) as HTMLInputElement).value).toBe(firstAppName);
  });

  it("저장하는 중에는 Esc로 닫지 않는다", async () => {
    const api = fake();
    vi.mocked(api.editApp).mockImplementation(() => new Promise<void>(() => {}));
    const input = await startEditing(api);
    fireEvent.change(input, { target: { value: "모임모아" } });
    fireEvent.click(screen.getByRole("button", { name: "이름 저장" }));
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.getByRole("textbox", { name: "앱 이름" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "저장하는 중" })).toBeTruthy();
  });

  it("취소하면 저장하지 않고 이름 고치기 단추로 돌아간다", async () => {
    const api = fake();
    const input = await startEditing(api);
    fireEvent.change(input, { target: { value: "다른 이름" } });
    fireEvent.click(screen.getByRole("button", { name: "취소" }));
    expect(api.editApp).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "이름 고치기" }));
  });
});
