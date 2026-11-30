import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MonitorToolbar, refreshAge } from "./MonitorToolbar";

afterEach(cleanup);

function setup(overrides: Partial<Parameters<typeof MonitorToolbar>[0]> = {}) {
  const props = {
    days: 1, onPeriod: vi.fn(), interval: 60, onInterval: vi.fn(), refresh: vi.fn(),
    busy: false, updated: Date.now() - 27_000, ...overrides,
  };
  const view = render(<MonitorToolbar {...props} />);
  return { ...props, ...view };
}

it("기간은 테두리 없는 알약 탭이고 고른 것만 눌린 상태다", () => {
  const { onPeriod } = setup();
  const group = screen.getByRole("group", { name: "조회 기간" });
  const tabs = within(group).getAllByRole("button");
  expect(tabs.map(b => b.textContent)).toEqual(["1시간", "24시간", "7일"]);
  expect(tabs.map(b => b.getAttribute("aria-pressed"))).toEqual(["false", "true", "false"]);
  fireEvent.click(tabs[2]);
  expect(onPeriod).toHaveBeenCalledWith(7);
});

it("새로고침 아이콘 버튼·마지막 갱신·자동 갱신을 한 묶음으로 둔다", () => {
  const { refresh, onInterval, container } = setup();
  const status = container.querySelector(".refresh-status")!;
  const button = within(status as HTMLElement).getByRole("button", { name: "새로고침" });
  expect(button.textContent).toBe("");
  expect(status.textContent).toContain("27초 전 갱신");
  fireEvent.click(button);
  expect(refresh).toHaveBeenCalled();
  const auto = within(status as HTMLElement).getByRole("combobox", { name: "자동 새로고침" });
  expect([...auto.querySelectorAll("option")].map(o => o.textContent)).toEqual(["자동 끔", "자동 30초", "자동 1분", "자동 5분"]);
  fireEvent.change(auto, { target: { value: "300" } });
  expect(onInterval).toHaveBeenCalledWith(300);
});

it("불러오는 중에는 새로고침과 기간을 막고 바쁨을 알린다", () => {
  setup({ busy: true });
  expect(screen.getByRole("button", { name: "새로고침" }).getAttribute("aria-busy")).toBe("true");
  expect((screen.getByRole("button", { name: "7일" }) as HTMLButtonElement).disabled).toBe(true);
});

it("갱신 시각은 1분이 넘으면 분으로 줄여 보여 준다", () => {
  expect(refreshAge(0)).toBe("방금 갱신");
  expect(refreshAge(27_000)).toBe("27초 전 갱신");
  expect(refreshAge(60_000)).toBe("1분 전 갱신");
  expect(refreshAge(3_599_000)).toBe("59분 전 갱신");
  expect(refreshAge(-5_000)).toBe("방금 갱신");
});
