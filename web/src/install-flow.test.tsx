import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { SupabaseClient } from "@supabase/supabase-js";
import { gateway, type Gateway } from "./data";
import { OtpLogin } from "./OtpLogin";
import { PushSetup } from "./PushSetup";
import { InstallBanner, InstallGuide } from "./InstallGuide";
import * as push from "./push";

afterEach(() => {cleanup(); vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals();});
it("shows the Safari menu sequence and explains the visible share shortcut", () => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("iPhone OS 18_0 Version/26.5 Mobile Safari/604.1");
  render(<MemoryRouter><InstallGuide/></MemoryRouter>);
  expect(screen.getAllByRole("heading", {level:2}).map(heading => heading.textContent)).toEqual([
    "1. ••• 메뉴 누르기", "2. 공유 선택하기", "3. 홈 화면에 추가", "4. 추가 누르기",
  ]);
  expect(screen.getByText(/공유 버튼이 아래에 바로 보이면 그 버튼을 눌러도 돼요/)).toBeTruthy();
});
it("requests an existing member's code and verifies it in the home screen session", async () => {
  const auth = {verifyOtp:vi.fn().mockResolvedValue({})};
  const send = vi.fn().mockResolvedValueOnce(new Response(null,{status:202})).mockResolvedValueOnce(Response.json({token_hash:"fixture-hash"}));
  vi.stubGlobal("fetch",send);
  const api = gateway({auth} as unknown as SupabaseClient,"https://worker.example.invalid");
  await api.requestLoginCode("member@example.invalid");
  expect(send.mock.calls[0][0]).toBe("https://worker.example.invalid/v1/install-code");
  await api.verifyLoginCode("member@example.invalid","001234");
  expect(auth.verifyOtp).toHaveBeenCalledWith({type:"email",token_hash:"fixture-hash"});
});
it("passes the worker's retry reason so a matched code is not counted as wrong", async () => {
  const auth = {verifyOtp:vi.fn()};
  const send = vi.fn()
    .mockResolvedValueOnce(Response.json({error:"retry same code"},{status:503}))
    .mockResolvedValueOnce(new Response("not json",{status:502}));
  vi.stubGlobal("fetch",send);
  const api = gateway({auth} as unknown as SupabaseClient,"https://worker.example.invalid");
  await expect(api.verifyLoginCode("new@example.invalid","001234")).rejects.toMatchObject({status:503,reason:"retry same code"});
  await expect(api.verifyLoginCode("new@example.invalid","001234")).rejects.toMatchObject({status:502,reason:undefined});
  expect(auth.verifyOtp).not.toHaveBeenCalled();
});
it("keeps the dismissed banner closed when returning to the app home", async () => {
  sessionStorage.clear();
  const settings = vi.fn().mockResolvedValue({subscribed:false});
  const page = () => <MemoryRouter><InstallBanner api={{settings} as unknown as Gateway} app="demo"/></MemoryRouter>;
  const view = render(page());
  fireEvent.click(await screen.findByRole("button",{name:"닫기"}));
  view.unmount();
  render(page());
  expect(settings).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("link",{name:"휴대폰으로 알림 받기"})).toBeNull();
  sessionStorage.clear();
});
it("lets the member correct a bad code and explains a server-side attempt limit", async () => {
  const api = {requestLoginCode:vi.fn(),verifyLoginCode:vi.fn()
    .mockRejectedValueOnce({status:403}).mockRejectedValueOnce({status:429}).mockResolvedValueOnce(undefined)};
  render(<OtpLogin api={api}/>);
  fireEvent.change(screen.getByLabelText("이메일 주소"),{target:{value:"member@example.invalid"}});
  fireEvent.click(screen.getByRole("button",{name:"코드 받기"}));
  const code = await screen.findByLabelText("6자리 코드");
  fireEvent.change(code,{target:{value:"00123"}});
  fireEvent.change(code,{target:{value:"001234"}});
  // 한 번에 6자리가 들어오지 않았으니 확인 단추로 보낸다.
  expect(api.verifyLoginCode).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button",{name:"확인하고 시작"}));
  expect((await screen.findByRole("alert")).textContent).toMatch(/코드가 맞지 않거나/);
  fireEvent.change(code,{target:{value:"001234"}});
  await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/잠시 뒤/));
});
it("shows a preparation state without asking permission when VAPID is absent", async () => {
  vi.stubEnv("VITE_VAPID_PUBLIC_KEY","");
  const permission = vi.spyOn(push,"requestPushPermission");
  render(<MemoryRouter><PushSetup api={{apps:vi.fn(async()=>[])} as unknown as Gateway}/></MemoryRouter>);
  expect(await screen.findByText("알림 준비 중")).toBeTruthy();
  expect(permission).not.toHaveBeenCalled();
});
it("waits for server VAPID configuration even when the browser has a key", async () => {
  vi.stubEnv("VITE_VAPID_PUBLIC_KEY","BA");
  const apps = vi.fn();
  render(<MemoryRouter><PushSetup api={{pushReady:async()=>false,apps} as unknown as Gateway}/></MemoryRouter>);
  expect(await screen.findByText("알림 준비 중")).toBeTruthy();
  expect(apps).not.toHaveBeenCalled();
});
it("requests permission on tap and waits for a delivery acknowledgement", async () => {
  vi.stubEnv("VITE_VAPID_PUBLIC_KEY","BA");
  vi.stubGlobal("Notification",{permission:"default"});
  vi.stubGlobal("PushManager",{});
  vi.stubGlobal("navigator",{userAgent:"Android",serviceWorker:{}});
  const permission = vi.spyOn(push,"requestPushPermission").mockResolvedValue(Uint8Array.of(4));
  vi.spyOn(push,"currentSubscription").mockResolvedValue(null);
  vi.spyOn(push,"subscribe").mockResolvedValue({endpoint:"endpoint",toJSON:()=>({})} as PushSubscription);
  const api = {pushReady:async()=>true,apps:async()=>[{id:"app",name:"내 앱"}],devices:async()=>[{id:"device",endpoint:"endpoint",current_session:true}],
    withPushRegistration:async (action: (ops:unknown)=>Promise<void>)=>action({registerPush:vi.fn(),removeEndpoint:vi.fn()}),testPush:vi.fn(async()=>true)};
  render(<MemoryRouter><PushSetup api={api as unknown as Gateway}/></MemoryRouter>);
  const enable = await screen.findByRole("button",{name:"알림 켜기"});
  expect(permission).not.toHaveBeenCalled();
  fireEvent.click(enable);
  fireEvent.click(await screen.findByRole("button",{name:"시험 알림 보내기"}));
  expect(await screen.findByText("알림이 왔나요?")).toBeTruthy();
  expect(api.testPush).toHaveBeenCalledWith("app","device");
  fireEvent.click(screen.getByRole("button",{name:"안 왔어요"}));
  expect(await screen.findByText(/집중 모드/)).toBeTruthy();
});
