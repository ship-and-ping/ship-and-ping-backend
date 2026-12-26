// T184 박스 안 디자인 2단계: 로그인·가입·비밀번호, 알림 설정, 내 계정에 클레이 부품 적용.
// 이름표 연결(칸 안 이름표가 입력의 이름), 저장 상태(저장하는 중 → 저장했어요 → 원래대로), 탈퇴 흐름 단계를 확인한다.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { AuthPage } from "./AuthPage";
import { LoginApproval } from "./LoginApproval";
import { OtpLogin } from "./OtpLogin";
import { Notifications } from "./Notifications";
import { Account } from "./Account";
import { PushChannel } from "./PushChannel";
import { ToastProvider } from "./Toast";
import { SelectField, TextField } from "./ui";
import type { Gateway } from "./data";
import clayCss from "./styles/clay.css?raw";
import authCss from "./styles/auth.css?raw";

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const app = { id: "a", name: "모임모아", first_record_at: null, created_at: "2026-11-01T00:00:00.000Z", issues: 0, last: null };

function gateway(extra: Partial<Gateway> = {}): Gateway {
  return {
    account: vi.fn(async () => ({ email: "member@example.invalid", joined: app.created_at, method: "이메일과 비밀번호", hasPassword: true })),
    apps: vi.fn(async () => [app]),
    settings: vi.fn(async () => ({ email: false, channel: null, connected: false, broken: false })),
    emailSetting: vi.fn(async () => {}),
    devices: vi.fn(async () => []),
    withdraw: vi.fn(async () => "done" as const),
    checkAccount: vi.fn(async () => "exists" as const),
    passwordLogin: vi.fn(async () => {}),
    login: vi.fn(), signup: vi.fn(), requestReset: vi.fn(), updatePassword: vi.fn(), reauthenticate: vi.fn(),
    slack: vi.fn(), testSlack: vi.fn(), disconnectSlack: vi.fn(),
    ...extra,
  } as unknown as Gateway;
}

/** 칸 안 이름표 입력칸 구조: 이름표(label for)가 칸 안에 있고 입력의 접근 이름이 된다. */
function expectInBoxLabel(input: HTMLElement) {
  const box = input.closest(".sp-input-box")!;
  expect(box).not.toBeNull();
  const label = box.querySelector("label.sp-input-label")!;
  expect(label.getAttribute("for")).toBe(input.id);
}

describe("로그인·가입·비밀번호 찾기: 칸 안 이름표와 클레이 판", () => {
  // T190: 로그인·가입은 메일 코드가 기본이라 비밀번호 양식 주소로 연다.
  function page(mode: "login" | "signup" | "forgot", api = gateway()) {
    const path = mode === "forgot" ? "/forgot-password" : "/" + mode + "?with=password";
    return render(<MemoryRouter initialEntries={[path]}><AuthPage api={api} mode={mode} /></MemoryRouter>);
  }
  it.each(["login", "signup", "forgot"] as const)("%s 카드는 클레이 판이고 입력칸은 모두 칸 안 이름표다", mode => {
    const { container } = page(mode);
    expect(container.querySelector(".auth-card")!.classList.contains("sp-clay")).toBe(true);
    const names = { login: ["이메일 주소", "비밀번호"], signup: ["이메일 주소", "새 비밀번호", "비밀번호 확인"], forgot: ["이메일 주소"] }[mode];
    for (const name of names) expectInBoxLabel(screen.getByLabelText(name));
    // 강조 채움 단추는 제출 하나
    const buttons = [...container.querySelectorAll<HTMLButtonElement>(".auth-form > button")];
    expect(buttons.filter(b => !b.classList.contains("secondary"))).toHaveLength(1);
  });
  it("비밀번호 보기 단추는 칸 안 오른쪽 끝에 있고 누르면 글자를 보인다", () => {
    page("login");
    const password = screen.getByLabelText("비밀번호") as HTMLInputElement;
    const toggle = screen.getByRole("button", { name: "비밀번호 보기" });
    expect(toggle.closest(".sp-input-end")?.parentElement).toBe(password.closest(".sp-input-box"));
    expect(toggle.classList.contains("sp-input-icon")).toBe(true);
    fireEvent.click(toggle);
    expect(password.type).toBe("text");
    expect(screen.getByRole("button", { name: "비밀번호 숨기기" }).getAttribute("aria-pressed")).toBe("true");
  });
  it("새 비밀번호 안내는 칸 아래 한 줄로 이어지고, 오류가 나면 그 한 줄이 오류(role=alert)로 바뀌며 초점이 칸으로 간다", () => {
    page("signup");
    const password = screen.getByLabelText("새 비밀번호");
    const help = document.getElementById(password.getAttribute("aria-describedby")!)!;
    expect(help.textContent).toContain("8자 이상으로 적어 주세요");
    fireEvent.change(screen.getByLabelText("이메일 주소"), { target: { value: "member@example.invalid" } });
    fireEvent.change(password, { target: { value: "short" } });
    fireEvent.submit(password.closest("form")!);
    const error = screen.getByRole("alert");
    expect(error.textContent).toBe("비밀번호를 8자 이상으로 적어 주세요.");
    expect(password.getAttribute("aria-invalid")).toBe("true");
    expect(password.getAttribute("aria-describedby")).toBe(error.id);
    expect(password.closest(".sp-input")!.classList.contains("is-err")).toBe(true);
    expect(document.activeElement).toBe(password);
  });
  it("비제어 칸도 이름표 자리를 따른다: 적으면 위로, 양식을 비우면 다시 가운데로", async () => {
    const api = gateway();
    page("login", api);
    const password = screen.getByLabelText("비밀번호");
    const field = password.closest(".sp-input")!;
    expect(field.hasAttribute("data-empty")).toBe(true);
    fireEvent.change(password, { target: { value: "example phrase" } });
    expect(field.hasAttribute("data-empty")).toBe(false);
    fireEvent.change(screen.getByLabelText("이메일 주소"), { target: { value: "member@example.invalid" } });
    fireEvent.submit(password.closest("form")!);
    await waitFor(() => expect(api.passwordLogin).toHaveBeenCalledWith("member@example.invalid", "example phrase"));
    await waitFor(() => expect(field.hasAttribute("data-empty")).toBe(true));
  });
  it("비밀번호 찾기 링크는 비밀번호 칸 바로 아래 글자 링크다", () => {
    page("login");
    const link = screen.getByRole("link", { name: "비밀번호 찾기" });
    expect(link.classList.contains("auth-forgot")).toBe(true);
    expect(link.previousElementSibling?.contains(screen.getByLabelText("비밀번호"))).toBe(true);
  });
});

describe("메일 코드 로그인 · PC 로그인 승인", () => {
  it("메일 코드 로그인의 두 칸은 칸 안 이름표다", async () => {
    const api = { requestLoginCode: vi.fn(async () => {}), verifyLoginCode: vi.fn() };
    render(<OtpLogin api={api} />);
    const mail = screen.getByLabelText("이메일 주소") as HTMLInputElement;
    expectInBoxLabel(mail);
    fireEvent.change(mail, { target: { value: "member@example.invalid" } });
    fireEvent.submit(mail.closest("form")!);
    const code = await screen.findByLabelText("6자리 코드");
    expectInBoxLabel(code);
    expect(mail.readOnly).toBe(true);
  });
  it("PC 확인 숫자 칸은 위 설명 문단과 이어지고 숫자만 받는다", async () => {
    const api = gateway({
      requests: { create: vi.fn(), poll: vi.fn(), decide: vi.fn(async () => ({ status: "pending", client_info: { browser: "Firefox", place: "KR" }, created_at: app.created_at })) },
    } as Partial<Gateway>);
    const { container } = render(<MemoryRouter initialEntries={["/login/approve?req=sample&proof=fixture"]}>
      <LoginApproval api={api} user="member" /></MemoryRouter>);
    const input = await screen.findByRole("textbox", { name: "PC 확인 숫자 두 자리" });
    expectInBoxLabel(input);
    expect(input.getAttribute("aria-describedby")).toBe("match-hint");
    fireEvent.change(input, { target: { value: "0a7" } });
    expect((input as HTMLInputElement).value).toBe("07");
    expect(container.querySelector(".login-approval")!.classList.contains("sp-clay")).toBe(true);
  });
});

describe("알림 설정: 묶음 목록 줄과 이메일 저장 상태", () => {
  function open(api = gateway()) {
    return render(<ToastProvider><MemoryRouter initialEntries={["/apps/a/notifications"]}><Routes>
      <Route path="/apps/:id/notifications" element={<Notifications api={api} origin="https://ingest.example.invalid" />} />
    </Routes></MemoryRouter></ToastProvider>);
  }
  it("앱 고르기는 칸 안 이름표 고르기 칸, 받을 곳은 묶음 목록 줄이다", async () => {
    const { container } = open();
    const pick = await screen.findByRole("combobox", { name: "앱 고르기" });
    expectInBoxLabel(pick);
    const toggle = await screen.findByRole("switch", { name: "이메일로도 받기" });
    expect(toggle.closest(".sp-row")?.closest(".sp-group-list")).not.toBeNull();
    expect(within(container.querySelector(".noti-page")!).getByText("연결 안 됨").closest(".sp-row")).not.toBeNull();
  });
  it("이메일 스위치: 저장하는 중 → 체크와 저장했어요 → 1.5초 뒤 원래대로. 토스트는 띄우지 않고 낭독기에는 상태 줄로", async () => {
    let finish!: () => void;
    const api = gateway({ emailSetting: vi.fn(() => new Promise<void>(resolve => { finish = resolve; })) });
    open(api);
    const toggle = await screen.findByRole<HTMLInputElement>("switch", { name: "이메일로도 받기" });
    const row = toggle.closest(".sp-row") as HTMLElement;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(toggle);
    expect(toggle.disabled).toBe(true);
    expect(within(row).getByText("저장하는 중")).toBeTruthy();
    expect(screen.getByText("이메일 알림 설정을 저장하는 중이에요.").getAttribute("role")).toBe("status");
    vi.mocked(api.settings).mockResolvedValue({ email: true, channel: null, connected: false, broken: false });
    await act(async () => { finish(); });
    await waitFor(() => expect(within(row).getByText("저장했어요")).toBeTruthy());
    expect(row.querySelector(".sp-draw-check")).not.toBeNull();
    expect(screen.getByText("이메일 알림이 켜졌어요.").classList.contains("sp-vh")).toBe(true);
    expect(screen.queryByRole("article")).toBeNull();
    await act(async () => { vi.advanceTimersByTime(1600); });
    expect(within(row).queryByText("저장했어요")).toBeNull();
    expect(toggle.getAttribute("aria-checked")).toBe("true");
  });
  it("이메일 저장 실패: 저장했어요 없이 실패 문구가 상태 줄에 보이고 스위치는 그대로", async () => {
    const api = gateway({ emailSetting: vi.fn(async () => { throw new Error("이메일 설정을 저장하지 못했어요."); }) });
    open(api);
    const toggle = await screen.findByRole<HTMLInputElement>("switch", { name: "이메일로도 받기" });
    const row = toggle.closest(".sp-row") as HTMLElement;
    fireEvent.click(toggle);
    const failed = await screen.findByText("이메일 설정을 저장하지 못했어요.");
    expect(failed.getAttribute("role")).toBe("status");
    expect(failed.classList.contains("sp-vh")).toBe(false);
    expect(within(row).queryByText("저장했어요")).toBeNull();
    expect(within(row).queryByText("저장하는 중")).toBeNull();
    expect(row.querySelector(".sp-draw-check")).toBeNull();
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(toggle.disabled).toBe(false);
  });
  it("저장 성공 뒤 1.5초 안에 다시 저장하다 실패하면 앞의 저장했어요를 지우고 실패 문구를 보인다", async () => {
    let fail!: (error: Error) => void;
    const emailSetting = vi.fn()
      .mockImplementationOnce(async () => {})
      .mockImplementationOnce(() => new Promise<void>((_, reject) => { fail = reject; }));
    const api = gateway({ emailSetting });
    open(api);
    const toggle = await screen.findByRole<HTMLInputElement>("switch", { name: "이메일로도 받기" });
    const row = toggle.closest(".sp-row") as HTMLElement;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(api.settings).mockResolvedValue({ email: true, channel: null, connected: false, broken: false });
    fireEvent.click(toggle);
    await waitFor(() => expect(within(row).getByText("저장했어요")).toBeTruthy());
    await waitFor(() => expect(toggle.disabled).toBe(false));
    await act(async () => { vi.advanceTimersByTime(500); });
    fireEvent.click(toggle);
    // 다시 저장을 시작하면 앞 저장의 저장했어요는 바로 사라지고 저장하는 중만 보인다
    expect(within(row).getByText("저장하는 중")).toBeTruthy();
    expect(within(row).queryByText("저장했어요")).toBeNull();
    await act(async () => { fail(new Error("이메일 설정을 저장하지 못했어요.")); });
    // 기다리지 않고 바로 본다(기다리는 사이 앞 저장의 1.5초 타이머가 지나 버리면 문제를 놓친다)
    const failed = screen.getByText("이메일 설정을 저장하지 못했어요.");
    expect(failed.classList.contains("sp-vh")).toBe(false);
    expect(within(row).queryByText("저장했어요")).toBeNull();
    expect(screen.queryByText("이메일 알림이 꺼졌어요.")).toBeNull();
    // 앞 저장의 타이머가 남아 있어도 저장했어요가 다시 나타나지 않는다
    await act(async () => { vi.advanceTimersByTime(1600); });
    expect(within(row).queryByText("저장했어요")).toBeNull();
    expect(screen.getByText("이메일 설정을 저장하지 못했어요.")).toBeTruthy();
    expect(emailSetting).toHaveBeenLastCalledWith("a", false);
  });
  it("앱 푸시: 기기가 있으면 이 앱의 푸시 받기는 스위치 줄, 기기 삭제는 위험 글자 단추", async () => {
    const api = gateway({
      devices: vi.fn(async () => [{ id: "d", endpoint: "https://push.example.invalid/x", user_agent: "Chrome", created_at: app.created_at, current_session: true, vapid_fingerprint: null }]),
      pushEnabled: vi.fn(async () => {}),
    } as Partial<Gateway>);
    render(<ToastProvider><PushChannel api={api} app="a" settings={{ push: true, email: false, connected: false, broken: false, channel: null }} reload={vi.fn()} /></ToastProvider>);
    const toggle = await screen.findByRole<HTMLInputElement>("switch", { name: "이 앱의 푸시 받기" });
    expect(toggle.checked).toBe(true);
    fireEvent.click(screen.getByText("등록한 기기 1대"));
    expect(screen.getByRole("button", { name: "기기 삭제" }).className).toBe("sp-textbtn is-bad");
    fireEvent.click(toggle);
    await waitFor(() => expect(api.pushEnabled).toHaveBeenCalledWith("a", false));
  });
});

describe("내 계정: 정보 묶음, 비밀번호 저장, 탈퇴 단계", () => {
  function open(api = gateway(), done = vi.fn(async () => {})) {
    const view = render(<ToastProvider><MemoryRouter><Account api={api} origin="https://ingest.example.invalid"
      logout={vi.fn(async () => {})} done={done} pending={vi.fn()} /></MemoryRouter></ToastProvider>);
    return { ...view, done };
  }
  it("계정 정보는 묶음 목록: 이름 왼쪽, 값 오른쪽. 앱별 받을 곳 줄은 앱 이름이 링크 이름이다", async () => {
    const { container } = open();
    const email = await screen.findByText("member@example.invalid");
    expect(email.className).toBe("sp-row-value");
    expect(within(email.closest(".sp-row") as HTMLElement).getByText("로그인 이메일").className).toBe("sp-row-name");
    expect(container.querySelector(".sp-group.is-info")).not.toBeNull();
    const link = screen.getByRole("link", { name: "모임모아" });
    expect(link.getAttribute("href")).toBe("/apps/a/notifications");
    expect(document.getElementById(link.getAttribute("aria-describedby")!)!.textContent).toContain("이메일 꺼짐");
    // 회원 탈퇴는 강조 단추가 아니라 위험 글자 단추
    expect(screen.getByRole("button", { name: "회원 탈퇴" }).className).toBe("sp-textbtn is-bad");
  });
  it("비밀번호 바꾸기 단추는 줄 오른쪽 글자 단추이고 펼침 상태를 알린다", async () => {
    open();
    const button = await screen.findByRole("button", { name: "비밀번호 바꾸기" });
    expect(button.className).toBe("sp-textbtn");
    expect(button.closest(".sp-row")).not.toBeNull();
    fireEvent.click(button);
    expect(screen.getByRole("button", { name: "닫기" }).getAttribute("aria-expanded")).toBe("true");
    expectInBoxLabel(screen.getByLabelText("새 비밀번호"));
    expectInBoxLabel(screen.getByLabelText("비밀번호 확인"));
  });
  it("비밀번호 저장 뒤: 줄에 체크와 저장했어요, 낭독기 상태 줄, 토스트 없음, 초점은 바꾸기 단추로", async () => {
    const api = gateway();
    open(api);
    fireEvent.click(await screen.findByRole("button", { name: "비밀번호 바꾸기" }));
    fireEvent.change(screen.getByLabelText("새 비밀번호"), { target: { value: "example phrase" } });
    fireEvent.change(screen.getByLabelText("비밀번호 확인"), { target: { value: "example phrase" } });
    fireEvent.submit(screen.getByLabelText("새 비밀번호").closest("form")!);
    await screen.findByText("비밀번호를 저장했어요.");
    const button = screen.getByRole("button", { name: "비밀번호 바꾸기" });
    expect(document.activeElement).toBe(button);
    expect(within(button.closest(".sp-row") as HTMLElement).getByText("저장했어요")).toBeTruthy();
    expect(screen.queryByRole("article")).toBeNull();
  });
  it("탈퇴 확인: 이메일 칸은 칸 안 이름표이고 위 안내 문단과 이어진다. 똑같이 적기 전에는 위험 단추가 꺼져 있다", async () => {
    open();
    fireEvent.click(await screen.findByRole("button", { name: "회원 탈퇴" }));
    expect(screen.getByRole("heading", { name: "회원 탈퇴" })).toBeTruthy();
    const input = screen.getByLabelText("로그인 이메일 다시 입력");
    expectInBoxLabel(input);
    expect(input.getAttribute("aria-describedby")).toBe("withdraw-hint");
    const submit = screen.getByRole<HTMLButtonElement>("button", { name: "모든 앱과 기록을 지우고 탈퇴" });
    expect(submit.className).toBe("sp-textbtn is-bad");
    expect(submit.disabled).toBe(true);
    fireEvent.change(input, { target: { value: "member@example.invalid" } });
    expect(submit.disabled).toBe(false);
    expect(screen.getByRole("button", { name: "탈퇴하지 않고 돌아가기" }).className).toBe("secondary");
  });
  it("탈퇴 진행 → 실패: 진행 중에는 꺼진 위험 글자 단추, 실패하면 안내와 다시 시도(위험 글자 단추)로 초점", async () => {
    let answer!: (value: "failed") => void;
    const api = gateway({ withdraw: vi.fn(() => new Promise<"failed">(resolve => { answer = resolve; })) } as Partial<Gateway>);
    open(api);
    fireEvent.click(await screen.findByRole("button", { name: "회원 탈퇴" }));
    fireEvent.change(screen.getByLabelText("로그인 이메일 다시 입력"), { target: { value: "member@example.invalid" } });
    fireEvent.click(screen.getByRole("button", { name: "모든 앱과 기록을 지우고 탈퇴" }));
    const busy = screen.getByRole<HTMLButtonElement>("button", { name: "탈퇴하는 중" });
    expect(busy.disabled).toBe(true);
    expect(busy.className).toBe("sp-textbtn is-bad");
    expect((screen.getByLabelText("로그인 이메일 다시 입력") as HTMLInputElement).disabled).toBe(true);
    await act(async () => { answer("failed"); });
    expect(screen.getByRole("alert").textContent).toContain("탈퇴를 마치지 못했어요");
    const retry = screen.getByRole("button", { name: "다시 시도" });
    expect(retry.className).toBe("sp-textbtn is-bad");
    expect(document.activeElement).toBe(retry);
  });
  it("탈퇴 완료: 결과가 done이면 마무리(로그아웃)를 부른다", async () => {
    const { done } = open();
    fireEvent.click(await screen.findByRole("button", { name: "회원 탈퇴" }));
    fireEvent.change(screen.getByLabelText("로그인 이메일 다시 입력"), { target: { value: "member@example.invalid" } });
    fireEvent.click(screen.getByRole("button", { name: "모든 앱과 기록을 지우고 탈퇴" }));
    await waitFor(() => expect(done).toHaveBeenCalledWith(undefined));
  });
});

describe("T184에서 새로 놓인 글자·그래픽 대비(WCAG): 글자 4.5:1, 그래픽 3:1 이상", () => {
  const hex = (h: string) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
  const lin = (c: number) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const lum = (rgb: number[]) => 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
  const ratio = (a: string, b: string) => { const [x, y] = [lum(hex(a)), lum(hex(b))].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  // tokens.css 값 그대로(밝은 :root, 어두운 [data-theme="dark"])
  const modes = {
    light: { clay: "#F4F2ED", well: "#FBFAF7", ink2: "#4F4C57", ink3: "#64626B", accInk: "#2A5682", bad: "#B3261E", ok: "#0B6B50" },
    dark: { clay: "#1E2125", well: "#262A2F", ink2: "#B4B9B2", ink3: "#9A9E98", accInk: "#9DC2EA", bad: "#FF8A65", ok: "#76E7C4" },
  } as const;
  // 2026-12-26 계산 값(밝음/어두움): 위험 글자/판 5.84/6.98, 위험 글자/묶음 6.26/6.24, 꺼진 위험 글자 7.50/8.10,
  // 저장했어요 초록/묶음 6.22/9.62, 줄 값/묶음 5.75/5.31, 비밀번호 찾기/판 6.82/8.73, 아이콘/입력칸 8.04/7.23
  it.each(Object.entries(modes))("%s 모드", (_, t) => {
    const rows: [string, number, number][] = [
      ["위험 글자 단추(회원 탈퇴·다시 시도) / 판", ratio(t.bad, t.clay), 4.5],
      ["위험 글자 단추(기기 삭제) / 묶음 목록", ratio(t.bad, t.well), 4.5],
      ["꺼진 위험 글자 단추(탈퇴하는 중) / 판", ratio(t.ink2, t.clay), 4.5],
      ["저장했어요 초록 글자 / 묶음 목록", ratio(t.ok, t.well), 4.5],
      ["받을 곳을 설정해 주세요(빨강) / 묶음 목록", ratio(t.bad, t.well), 4.5],
      ["줄 값·작은 글자 / 묶음 목록", ratio(t.ink3, t.well), 4.5],
      ["비밀번호 찾기 링크 / 로그인 판", ratio(t.accInk, t.clay), 4.5],
      ["비밀번호 보기 아이콘 / 입력칸", ratio(t.ink2, t.well), 3],
      ["고르기 칸 화살표 / 입력칸", ratio(t.ink2, t.well), 3],
    ];
    for (const [name, value, min] of rows) expect(value, name).toBeGreaterThanOrEqual(min);
  });
});

describe("공통 부품과 CSS 규칙", () => {
  it("고르기 칸은 칸 안 이름표이고 고른 값을 알린다", () => {
    const onChange = vi.fn();
    render(<SelectField id="pick" label="앱 고르기" value="a" onChange={onChange}><option value="a">가</option><option value="b">나</option></SelectField>);
    const select = screen.getByRole("combobox", { name: "앱 고르기" });
    expectInBoxLabel(select);
    fireEvent.change(select, { target: { value: "b" } });
    expect(onChange).toHaveBeenCalledWith("b");
  });
  it("TextField의 바깥 설명(describedBy)은 칸 아래 한 줄보다 먼저 읽힌다", () => {
    render(<><p id="outer">바깥 설명</p><TextField id="t" label="이름" value="" onChange={() => {}} describedBy="outer" help="한 줄" /></>);
    expect(screen.getByLabelText("이름").getAttribute("aria-describedby")).toBe("outer t-help");
  });
  it("로그인·휴대폰 알림 켜기 화면도 같은 칸·단추 규칙을 받고, 카드는 흐림 없는 클레이 면이다", () => {
    const clay = strip(clayCss);
    expect(clay).toMatch(/:is\(\.sp-shell, \.pub-page, \.install-page\) \.sp-input-label \{/);
    expect(clay).toMatch(/:is\(\.sp-shell, \.pub-page, \.install-page\) \.sp-clay button:not\(\.secondary, \.sp-textbtn, \.sp-cstep-did, \.danger, \.sp-input-icon\)/);
    const auth = strip(authCss);
    expect(auth).toMatch(/\.pub-page :is\(\.auth-card, \.login-approval\) \{\s*background: var\(--sp-clay\);\s*box-shadow: var\(--sp-clay-panel\);/);
    expect(auth).not.toMatch(/--sp-glass|backdrop-filter|min-height: 52px/);
  });
  it("자동 채우기로 이벤트 없이 값이 들어와도 이름표는 위(값이 있을 때 모양)에 둔다: :-webkit-autofill과 :autofill을 따로", () => {
    const clay = strip(clayCss);
    const lowered = /\.sp-input\[data-empty\]:not\(\.is-multi\) \.sp-input-box:not\(:focus-within\) \.sp-input-label \{ transform: translateY\(10px\) scale\(1\); \}/;
    expect(clay).toMatch(lowered);
    const at = clay.search(lowered);
    for (const pseudo of [":-webkit-autofill", ":autofill"]) {
      const rule = `.sp-input[data-empty]:not(.is-multi) .sp-input-box:has(> .sp-input-control${pseudo}) .sp-input-label { transform: scale(.8125); }`;
      // 내려오는 규칙보다 뒤에 있어 같은 무게여도 이기고, :has 안 무게가 더해져 더 무겁다
      expect(clay.indexOf(rule)).toBeGreaterThan(at);
    }
    // 두 이름을 한 선택자 목록에 묶지 않는다(모르는 이름 하나로 규칙 전체가 버려진다)
    expect(clay).not.toMatch(/:-webkit-autofill[^{]*,[^{]*:autofill/);
    // 위 모양은 기본 이름표 크기와 같다
    expect(clay).toMatch(/\.sp-input-label \{[^}]*transform: scale\(\.8125\);/);
  });
  it("알림 설정·내 계정은 한 폭(560)이고 단추 줄은 왼쪽 정렬, 휴대폰에서도 글자 폭", () => {
    const clay = strip(clayCss);
    expect(clay).toMatch(/\.sp-shell :is\(\.noti-page, \.account-page\) \{ --sp-appset-w: 35rem; \}/);
    expect(clay).toMatch(/\.sp-shell :is\(\.noti-page, \.account-page\) :is\(\.sp-form-actions, \.actions\) \{ justify-content: flex-start; \}/);
    expect(clay).toMatch(/\.sp-shell :is\(\.noti-page, \.account-page\) \.sp-form-actions > button \{ flex: none; \}/);
  });
  it("2단계 화면도 1단계 수정 2의 오류 칸 초점 고리와 한 줄 선택 높이 44를 그대로 받는다: clay.css 밖 CSS가 덮지 않는다", () => {
    const others = Object.entries(import.meta.glob("./styles/*.css", { query: "?raw", import: "default", eager: true }) as Record<string, string>)
      .filter(([path]) => !path.endsWith("/clay.css"));
    expect(others.length).toBeGreaterThan(5);
    for (const [, css] of others) {
      expect(strip(css)).not.toMatch(/\.sp-input-box[^{]*\{[^}]*box-shadow/);
      expect(strip(css)).not.toMatch(/\.sp-seg[^{]*\{[^}]*min-height/);
    }
    // 2단계 화면의 입력칸은 모두 공통 TextField라 오류 칸이면 같은 is-err 칸이 된다
    render(<TextField id="e" label="이메일" value="" onChange={() => {}} error="이메일을 적어 주세요." />);
    expect(screen.getByLabelText("이메일").closest(".sp-input")!.classList.contains("is-err")).toBe(true);
  });
});
