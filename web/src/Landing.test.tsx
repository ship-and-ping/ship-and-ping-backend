import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { Landing } from "./Layout";

afterEach(cleanup);

function visit() {
  return render(<MemoryRouter><Landing/></MemoryRouter>);
}

it("헤더에서 로그인과 회원가입을 선택하고 각 가입 버튼으로 회원가입 화면에 간다", () => {
  const {container} = visit();
  expect(screen.getByRole("heading", {level:1}).textContent).toContain("양이 알려드려요");
  const nav = screen.getByRole("navigation", {name:"시작 메뉴"});
  expect(within(nav).getByRole("link", {name:"로그인"}).getAttribute("href")).toBe("/login");
  // T190: 시작 단추는 가입 화면의 첫 양식 제목(“이메일로 시작”)과 같은 이름으로 쓴다.
  expect(within(nav).getByRole("link", {name:"이메일로 시작"}).getAttribute("href")).toBe("/signup");
  for (const selector of [".lp-hero-start", ".lp-mobile-start", ".lp-footer .lp-start"]) {
    const link = container.querySelector(selector);
    expect(link?.textContent).toContain("이메일로 시작");
    expect(link?.getAttribute("href")).toBe("/signup");
  }
  expect(container.textContent).not.toContain("무료로 시작");
});

it("알림 탭을 클릭하거나 방향키로 선택하면 초점과 패널이 함께 바뀐다", () => {
  visit();
  const list = screen.getByRole("tablist", {name:"알림 예시 채널"});
  const slack = within(list).getByRole("tab", {name:"슬랙"});
  const mail = within(list).getByRole("tab", {name:"이메일"});
  fireEvent.click(mail);
  expect(mail.getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("tabpanel", {name:"이메일"}).id).toBe(mail.getAttribute("aria-controls"));
  for (const [start, key, end] of [[mail,"ArrowRight",slack], [slack,"End",mail],
    [mail,"Home",slack], [slack,"ArrowLeft",mail]] as const) {
    fireEvent.keyDown(start, {key});
    expect(document.activeElement).toBe(end);
    expect(start.tabIndex).toBe(-1);
    expect(end.tabIndex).toBe(0);
    expect(screen.getByRole("tabpanel").id).toBe(end.getAttribute("aria-controls"));
  }
});

it.each(["슬랙", "이메일"])("%s 알림에서 같은 결제 지연의 상세를 연다", channel => {
  visit();
  fireEvent.click(screen.getByRole("tab", {name:channel}));
  const panel = within(screen.getByRole("tabpanel", {name:channel}));
  expect(panel.getByRole("heading", {name:/결제가 느려졌어요/})).toBeTruthy();
  const action = panel.getByText("쉽앤핑에서 보기");
  fireEvent.click(action);
  const detail = action.closest("details");
  expect(detail?.open).toBe(true);
  const content = within(detail!);
  expect(content.getByRole("heading", {name:"모임모아 · 결제 문제 상세"})).toBeTruthy();
  expect(content.getByText("결제 24건 · 평소 1.1초 → 최근 30분 3.4초")).toBeTruthy();
});

it("다섯 질문의 답을 각각 열고 다시 닫을 수 있다", () => {
  const {container} = visit();
  const disclosures = container.querySelectorAll<HTMLDetailsElement>(".lp-faq details");
  expect(disclosures).toHaveLength(5);
  for (const details of disclosures) {
    const summary = details.querySelector("summary")!;
    expect(details.open).toBe(false);
    fireEvent.click(summary);
    expect(details.open).toBe(true);
    fireEvent.click(summary);
    expect(details.open).toBe(false);
  }
});

// T174: B4 strip. 흐르던 띠를 걷고 세 알림을 한 번씩만 보여 준다. 움직임이 없으니 멈춤 단추도 없다.
it("알림 사례 띠는 흐르지 않는 목록 하나로 세 알림을 한 번씩 보여 준다", () => {
  visit();
  const strip = screen.getByRole("list", {name:"알림 예시"});
  expect(within(strip).getAllByRole("listitem").map(item => item.textContent))
    .toEqual(["로그인에서 실패가 늘었어요", "결제가 느려졌어요", "업데이트 후 해결됐어요"]);
  expect(strip.querySelectorAll(".sp-icon")).toHaveLength(3);
  expect(screen.queryByRole("button", {name:/알림 예시 띠/})).toBeNull();
});

// T174: 상표는 양 얼굴 앱 아이콘 + 글자, 첫 판 양은 sheep-size.ts 소개 크기(PC 375 · 휴대폰 176 → 그림 폭 270 · 127)
it("머리 줄 상표는 양 얼굴 아이콘 32이고 첫 판 양은 소개 크기를 쓴다", () => {
  const {container} = visit();
  const brand = container.querySelector<HTMLAnchorElement>(".lp-header .lp-brand")!;
  expect(brand.textContent).toBe("쉽앤핑");
  const img = brand.querySelector("img")!;
  // 작은 SVG라 Vite가 data URI로 넣는다: 파일 이름 또는 그림 안 그라데이션 이름으로 확인
  expect(img.getAttribute("src")).toMatch(/mark\.svg|m3bci-bg/);
  expect(img.getAttribute("width")).toBe("32");
  const scene = container.querySelector<HTMLElement>(".lp-scene")!;
  expect(scene.style.getPropertyValue("--sheep-pc")).toBe("270px");
  expect(scene.style.getPropertyValue("--sheep-phone")).toBe("127px");
  expect(scene.querySelector(".sheep")).not.toBeNull();
  expect(container.querySelector(".lp-radar, .lp-star")).toBeNull();
});

// T163 수정 1: 소개 화면이 보이면 알림 예시 보낸 사람 둘레에 핑 고리가 한 번 퍼진다(app.css announce-ping).
it("알림 예시 보낸 사람 캐릭터에 핑 고리가 있다", () => {
  const {container} = visit();
  const senders = [...container.querySelectorAll(".alert-examples .lp-sender")];
  expect(senders.length).toBeGreaterThan(0);
  for (const sender of senders) expect(sender.querySelector(".sheep .sheep-pings")).not.toBeNull();
});
