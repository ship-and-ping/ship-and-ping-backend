// T190 이메일로 시작: 메일 6자리 코드로 가입·로그인 (2026-12-27 사용자 결정, 시안 B 2단계).
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { Gateway } from "./data";
import { AuthPage } from "./AuthPage";
import { OtpLogin, codeSentText, resendSeconds, retryNewCodeText, retrySameCodeText } from "./OtpLogin";

afterEach(() => { cleanup(); vi.useRealTimers(); });

function codeApi() {
  return {
    requestLoginCode: vi.fn<(email: string) => Promise<void>>(async () => {}),
    verifyLoginCode: vi.fn<(email: string, code: string) => Promise<void>>(async () => {}),
  };
}
async function requestCode(address = "new@example.invalid") {
  fireEvent.change(screen.getByLabelText("이메일 주소"), { target: { value: address } });
  fireEvent.click(screen.getByRole("button", { name: "코드 받기" }));
  return await screen.findByLabelText("6자리 코드") as HTMLInputElement;
}

describe("메일 칸과 코드 칸", () => {
  it("메일 칸 하나로 시작하고, 코드를 받으면 같은 화면에 6자리 칸이 숫자 자판·자동 채우기로 열린다", async () => {
    const api = codeApi();
    render(<OtpLogin api={api}/>);
    const mail = screen.getByLabelText("이메일 주소") as HTMLInputElement;
    expect(mail.type).toBe("email");
    expect(mail.autocomplete).toBe("email");
    expect(screen.queryByLabelText("6자리 코드")).toBeNull();
    const code = await requestCode(" new@example.invalid ");
    expect(api.requestLoginCode).toHaveBeenCalledWith("new@example.invalid");
    expect(code.getAttribute("autocomplete")).toBe("one-time-code");
    expect(code.getAttribute("inputmode")).toBe("numeric");
    expect(mail.readOnly).toBe(true);
  });

  it("잘못된 메일 주소는 보내지 않고 메일 칸에 오류를 보인다", () => {
    const api = codeApi();
    render(<OtpLogin api={api}/>);
    fireEvent.change(screen.getByLabelText("이메일 주소"), { target: { value: "not-an-address" } });
    fireEvent.click(screen.getByRole("button", { name: "코드 받기" }));
    expect(screen.getByRole("alert").textContent).toBe("이메일 주소를 확인해 주세요.");
    expect(document.activeElement).toBe(screen.getByLabelText("이메일 주소"));
    expect(api.requestLoginCode).not.toHaveBeenCalled();
  });

  it("새 주소와 이미 가입한 주소에 같은 안내를 보인다", async () => {
    const texts: string[] = [];
    for (const address of ["new@example.invalid", "member@example.invalid"]) {
      render(<OtpLogin api={codeApi()}/>);
      await requestCode(address);
      texts.push(screen.getByRole("status").textContent ?? "");
      cleanup();
    }
    expect(texts).toEqual([codeSentText, codeSentText]);
    expect(codeSentText).not.toMatch(/가입한|가입된|처음/);
  });

  it("붙여 넣거나 자동으로 채운 코드는 숫자만 남겨 바로 확인한다", async () => {
    const api = codeApi();
    render(<OtpLogin api={api}/>);
    const code = await requestCode();
    fireEvent.change(code, { target: { value: "코드: 123 456" } });
    await waitFor(() => expect(api.verifyLoginCode).toHaveBeenCalledWith("new@example.invalid", "123456"));
    expect(code.value).toBe("123456");
  });

  it("한 자리씩 적으면 확인 단추로 보내고, 6자리가 안 되면 막는다", async () => {
    const api = codeApi();
    render(<OtpLogin api={api}/>);
    const code = await requestCode();
    fireEvent.change(code, { target: { value: "12" } });
    fireEvent.click(screen.getByRole("button", { name: "확인하고 시작" }));
    expect(screen.getByRole("alert").textContent).toBe("메일로 받은 숫자 6자리를 적어 주세요.");
    fireEvent.change(code, { target: { value: "12345" } });
    fireEvent.change(code, { target: { value: "123456" } });
    expect(api.verifyLoginCode).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "확인하고 시작" }));
    await waitFor(() => expect(api.verifyLoginCode).toHaveBeenCalledWith("new@example.invalid", "123456"));
  });
});

describe("오류와 틀린 횟수", () => {
  it("틀릴 때마다 남은 횟수를 알리고, 다섯 번 틀리면 새 코드를 받게 한다", async () => {
    const api = codeApi();
    api.verifyLoginCode.mockRejectedValue({ status: 403 });
    render(<OtpLogin api={api}/>);
    const code = await requestCode();
    for (let attempt = 1; attempt <= 4; attempt++) {
      fireEvent.change(code, { target: { value: "000000" } });
      await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(`코드가 맞지 않거나 10분이 지났어요. ${5 - attempt}번 더 틀리면 새 코드를 받아야 해요.`));
      expect(code.value).toBe("");
      expect(document.activeElement).toBe(code);
    }
    fireEvent.change(code, { target: { value: "000000" } });
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("다섯 번 틀렸어요. 코드 다시 받기를 눌러 새 코드를 받아 주세요."));
    expect((screen.getByRole("button", { name: "확인하고 시작" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(code, { target: { value: "111111" } });
    expect(api.verifyLoginCode).toHaveBeenCalledTimes(5);
  });

  it("요청이 너무 많거나 연결이 끊기면 틀린 횟수로 세지 않는다", async () => {
    const api = codeApi();
    api.verifyLoginCode.mockRejectedValueOnce({ status: 429 }).mockRejectedValueOnce(new TypeError("Failed to fetch")).mockRejectedValueOnce({ status: 503 });
    render(<OtpLogin api={api}/>);
    const code = await requestCode();
    fireEvent.change(code, { target: { value: "123456" } });
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("시도가 너무 많아요. 잠시 뒤 다시 시도해 주세요."));
    fireEvent.click(screen.getByRole("button", { name: "확인하고 시작" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("인터넷 연결을 확인하고 다시 시도해 주세요."));
    fireEvent.click(screen.getByRole("button", { name: "확인하고 시작" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("지금은 코드를 확인하지 못했어요. 잠시 뒤 다시 시도해 주세요."));
    expect(code.value).toBe("123456");
  });

  it("코드는 맞았지만 계정을 준비하지 못하면 틀림과 다른 안내를 보이고 틀린 횟수로 세지 않는다", async () => {
    const api = codeApi();
    api.verifyLoginCode
      .mockRejectedValueOnce({ status: 503, reason: "retry same code" })
      .mockRejectedValueOnce({ status: 503, reason: "request a new code" })
      .mockRejectedValueOnce({ status: 403 });
    render(<OtpLogin api={api}/>);
    const code = await requestCode();
    fireEvent.change(code, { target: { value: "123456" } });
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(retrySameCodeText));
    expect(code.value).toBe("123456");
    fireEvent.click(screen.getByRole("button", { name: "확인하고 시작" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(retryNewCodeText));
    expect(code.value).toBe("");
    fireEvent.change(code, { target: { value: "000000" } });
    // 앞의 두 번은 세지 않았으니 이번이 첫 틀림이다.
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("코드가 맞지 않거나 10분이 지났어요. 4번 더 틀리면 새 코드를 받아야 해요."));
    expect(retrySameCodeText).not.toMatch(/맞지 않/);
  });

  it("코드를 보내지 못하면 코드 칸을 열지 않고 다시 받게 안내한다", async () => {
    const api = codeApi();
    api.requestLoginCode.mockRejectedValueOnce({ status: 429 }).mockRejectedValueOnce({ status: 503 });
    render(<OtpLogin api={api}/>);
    fireEvent.change(screen.getByLabelText("이메일 주소"), { target: { value: "new@example.invalid" } });
    fireEvent.click(screen.getByRole("button", { name: "코드 받기" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("요청이 너무 많아요. 잠시 뒤 다시 받아 주세요."));
    fireEvent.click(screen.getByRole("button", { name: "코드 받기" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("코드를 보내지 못했어요. 잠시 뒤 다시 받아 주세요."));
    expect(screen.queryByLabelText("6자리 코드")).toBeNull();
  });
});

describe("다시 받기와 주소 바꾸기", () => {
  it(`다시 받기는 ${resendSeconds}초를 기다리고, 새 코드를 받으면 틀린 횟수를 지운다`, async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = codeApi();
    api.verifyLoginCode.mockRejectedValueOnce({ status: 403 });
    render(<OtpLogin api={api}/>);
    const code = await requestCode();
    const resend = () => screen.getByRole("button", { name: /다시 받/ }) as HTMLButtonElement;
    expect(resend().disabled).toBe(true);
    expect(resend().textContent).toBe(`${resendSeconds}초 뒤 다시 받을 수 있어요`);
    fireEvent.change(code, { target: { value: "000000" } });
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/4번 더/));
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(resend().textContent).toMatch(/^(30|31)초 뒤/);
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
    expect(resend().disabled).toBe(false);
    expect(resend().textContent).toBe("코드 다시 받기");
    fireEvent.click(resend());
    await waitFor(() => expect(api.requestLoginCode).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(resend().disabled).toBe(true));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe(codeSentText);
  });

  it("주소 바꾸기는 메일 칸을 다시 열고 코드 칸을 닫는다", async () => {
    render(<OtpLogin api={codeApi()}/>);
    await requestCode("typo@example.invalid");
    fireEvent.click(screen.getByRole("button", { name: "주소 바꾸기" }));
    expect((screen.getByLabelText("이메일 주소") as HTMLInputElement).readOnly).toBe(false);
    expect(screen.queryByLabelText("6자리 코드")).toBeNull();
    expect(screen.getByRole("button", { name: "코드 받기" })).toBeTruthy();
  });
});

describe("로그인·가입 화면", () => {
  function page(path: string, mode: "login" | "signup") {
    const api = { ...codeApi(), passwordLogin: vi.fn() } as unknown as Gateway;
    return render(<MemoryRouter initialEntries={[path]}><AuthPage api={api} mode={mode}/></MemoryRouter>);
  }
  it.each([["/login", "login", "비밀번호로 로그인"], ["/signup", "signup", "비밀번호로 가입"]] as const)(
    "%s는 앱 모드가 아니어도 이메일로 시작이 먼저이고 비밀번호는 링크로 남는다", (path, mode, link) => {
      page(path, mode);
      expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("이메일로 시작");
      expect(screen.getByLabelText("이메일 주소")).toBeTruthy();
      expect(screen.queryByLabelText(/비밀번호/)).toBeNull();
      expect(screen.getByRole("link", { name: link }).getAttribute("href")).toBe(path + "?with=password");
    });
  it("비밀번호로 로그인 화면은 기존 양식과 비밀번호 찾기를 그대로 두고 이메일 코드로 돌아가는 링크가 있다", () => {
    page("/login?with=password", "login");
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("비밀번호로 로그인");
    expect(screen.getByLabelText("비밀번호")).toBeTruthy();
    expect(screen.getByRole("link", { name: "비밀번호 찾기" }).getAttribute("href")).toBe("/forgot-password");
    expect(screen.getByRole("link", { name: "이메일 코드로 시작" }).getAttribute("href")).toBe("/login");
  });
});
