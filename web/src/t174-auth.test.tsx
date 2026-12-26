// T174 서리 유리 B4 적용 3단계 가: 로그인 카드 배치와 상표. 문구·흐름은 그대로인지 함께 본다.
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { Gateway } from "./data";
import { AuthPage } from "./AuthPage";
import { ApprovalComplete } from "./LoginApproval";
import { Shell } from "./Layout";

afterEach(cleanup);
const api = {} as Gateway;
const page = (mode: "login" | "signup" | "forgot", search = "") =>
  render(<MemoryRouter initialEntries={["/" + mode + search]}><AuthPage api={api} mode={mode}/></MemoryRouter>);

it.each(["login", "signup", "forgot"] as const)("%s 화면은 유리 카드 하나에 소개 칸(양)과 입력 칸을 둔다", mode => {
  const {container} = page(mode);
  const card = container.querySelector<HTMLElement>("main.pub-page > .auth-card")!;
  expect(card).not.toBeNull();
  // sheep-size.ts authPc · authPhone(210 · 64) → 그림 폭 151 · 46
  expect(card.style.getPropertyValue("--sheep-pc")).toBe("151px");
  expect(card.style.getPropertyValue("--sheep-phone")).toBe("46px");
  const intro = within(card.querySelector<HTMLElement>(".auth-intro")!);
  // 소개 제목 문장은 글로 두고 화면의 첫 제목은 h1이다
  expect(intro.getByText("내 앱, 지금도 괜찮을까요?").tagName).toBe("P");
  expect(intro.queryAllByRole("heading")).toHaveLength(0);
  expect(container.querySelector("h1, h2, h3")?.tagName).toBe("H1");
  expect(intro.getByText("앱이 어디서 막혔는지 쉽앤핑이 지켜보고 알려 드려요.")).toBeTruthy();
  expect(card.querySelector(".auth-intro > .sheep")).not.toBeNull();
  expect(card.querySelector(".auth-body h1")?.textContent).toBe({login:"쉽앤핑 시작하기", signup:"회원 가입", forgot:"비밀번호 찾기"}[mode]);
});

it.each(["login", "signup"] as const)("%s 카드의 첫 양식은 이메일로 시작이고 강조 단추는 코드 받기 하나다", mode => {
  const {container} = page(mode);
  const buttons = [...container.querySelectorAll<HTMLButtonElement>(".auth-body form > button")];
  expect(buttons.map(button => button.textContent)).toEqual(["코드 받기"]);
  expect(screen.getByRole("heading", {level:2}).textContent).toBe("이메일로 시작");
  expect(screen.queryByLabelText("비밀번호")).toBeNull();
});

it("비밀번호 로그인 카드의 강조 채움 단추는 제출 하나다", () => {
  vi.stubEnv("VITE_GOOGLE_LOGIN_ENABLED", "true");
  try {
    const {container} = page("login", "?with=password");
    const buttons = [...container.querySelectorAll<HTMLButtonElement>(".auth-body form > button")];
    expect(buttons.map(button => button.textContent)).toEqual(["로그인", "Google로 로그인"]);
    expect(buttons.filter(button => !button.classList.contains("secondary"))).toHaveLength(1);
  } finally { vi.unstubAllEnvs(); }
});

it("로그인 카드 아래 줄에 돌아가기와 개인정보처리방침이 나란히 있다", () => {
  const {container} = page("login");
  const fine = within(container.querySelector<HTMLElement>(".auth-fine")!);
  expect(fine.getByRole("link", {name:"쉽앤핑 소개로 돌아가기"}).getAttribute("href")).toBe("/");
  expect(fine.getByRole("link", {name:"개인정보처리방침"}).getAttribute("href")).toBe("/privacy");
});

it("로그인 전 머리 줄 상표는 양 얼굴 아이콘 32, 옆 메뉴 상표는 28", () => {
  page("login");
  const bar = screen.getAllByRole("banner")[0];
  const img = bar.querySelector(".brand img")!;
  // 작은 SVG라 Vite가 data URI로 넣는다: 파일 이름 또는 그림 안 그라데이션 이름으로 확인
  expect(img.getAttribute("src")).toMatch(/mark\.svg|m3bci-bg/);
  expect(img.getAttribute("width")).toBe("32");
  cleanup();
  const {container} = render(<MemoryRouter initialEntries={["/apps"]}><Shell onLogout={async () => {}}><p>본문</p></Shell></MemoryRouter>);
  const side = container.querySelector(".sp-side .brand img")!;
  expect(side.getAttribute("src")).toMatch(/mark\.svg|m3bci-bg/);
  expect(side.getAttribute("width")).toBe("28");
});

it("승인 완료 카드는 같은 유리 판 한 칸에 단추 하나", () => {
  const {container} = render(<MemoryRouter><ApprovalComplete/></MemoryRouter>);
  const card = container.querySelector("main.pub-page > .login-approval")!;
  expect(card).not.toBeNull();
  expect(card.classList.contains("panel")).toBe(false);
  expect(within(card as HTMLElement).getByRole("link", {name:"내 앱으로 가기"}).getAttribute("href")).toBe("/apps");
});
