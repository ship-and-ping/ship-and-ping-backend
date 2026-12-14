import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MonitorToolbar, refreshAge } from "./MonitorToolbar";
import dashboardCss from "./styles/dashboard.css?raw";
import tokensCss from "./styles/tokens.css?raw";
import appCss from "./styles/app.css?raw";
import uiCss from "./styles/ui.css?raw";
import appThemeCss from "./styles/app-theme.css?raw";
import appShellCss from "./styles/app-shell.css?raw";

afterEach(cleanup);

// jsdom의 getComputedStyle은 특이도를 보지 않고 나중 규칙을 고른다. 그래서 브라우저처럼
// (특이도 → 문서 순서)로 이기는 선언을 직접 고른다. @media 안 규칙은 조건부라 기본 상태만 본다.
function specificity(selector: string): number {
  let s = selector.replace(/:where\([^)]*\)/g, "").replace(/:(not|is|has)\(/g, " (");
  const attrs = s.match(/\[[^\]]*\]/g)?.length ?? 0;
  s = s.replace(/\[[^\]]*\]/g, "");
  const ids = s.match(/#[\w-]+/g)?.length ?? 0;
  const classes = s.match(/\.[\w-]+|:(?!:)[\w-]+/g)?.length ?? 0;
  const types = s.replace(/[.#:]+[\w-]+/g, "").match(/[a-z][\w-]*/gi)?.length ?? 0;
  return ids * 10_000 + (classes + attrs) * 100 + types;
}
function cascaded(el: Element, property: string): string {
  let best = { rank: -1, order: -1, value: "" };
  let order = 0;
  for (const sheet of [...document.styleSheets]) {
    for (const rule of [...sheet.cssRules]) {
      order++;
      if (rule.type !== CSSRule.STYLE_RULE) continue;
      const { selectorText, style } = rule as CSSStyleRule;
      const value = style.getPropertyValue(property);
      if (!value) continue;
      for (const sel of selectorText.split(",").map(x => x.trim())) {
        let hit = false;
        try { hit = el.matches(sel); } catch { /* jsdom이 모르는 선택자 */ }
        const rank = specificity(sel);
        if (hit && (rank > best.rank || (rank === best.rank && order > best.order))) best = { rank, order, value };
      }
    }
  }
  return best.value;
}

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

it("전역 app.css가 뒤에 붙어도 도구 줄 모양을 되살리지 않는다", () => {
  // main.tsx는 App(→ Monitor → dashboard.css)을 먼저 import하고 tokens·app·ui.css를 뒤에 붙인다. 같은 순서로 넣는다.
  const sheets = [dashboardCss, tokensCss, appCss, uiCss].map(css => {
    const style = document.createElement("style");
    style.textContent = css;
    document.head.append(style);
    return style;
  });
  const page = document.createElement("div");
  page.className = "workspace";
  document.body.append(page);
  try {
    const view = (busy: boolean) => <div className="monitor sp-shell">
      <MonitorToolbar days={1} onPeriod={vi.fn()} interval={60} onInterval={vi.fn()} refresh={vi.fn()}
        busy={busy} updated={Date.now()} />
    </div>;
    const { container, rerender } = render(view(false), { container: page });
    for (const busy of [false, true]) {
      rerender(view(busy));
      const auto = container.querySelector(".auto-control")!;
      const refresh = within(container).getByRole("button", { name: "새로고침" });
      const [hour, day] = within(container).getAllByRole("button").filter(b => b.hasAttribute("aria-pressed"));
      // 자동 갱신 메뉴: `.workspace select`의 테두리·바탕·44px·작은 모서리가 돌아오지 않는다.
      expect(cascaded(auto, "border")).toBe("0");
      expect(cascaded(auto, "background")).toBe("transparent");
      expect(cascaded(auto, "min-height")).toBe("var(--tool-h)");
      expect(cascaded(auto, "border-radius")).toBe("var(--sp-radius-pill)");
      // 고르지 않은 기간 탭: `.monitor button[aria-pressed=false]`의 바탕·색이 돌아오지 않는다.
      expect(cascaded(hour, "background")).toBe("transparent");
      expect(cascaded(hour, "color")).toBe("var(--sp-ink-2)");
      // 고른 탭은 바쁠 때도 채운 알약으로 남는다.
      expect(cascaded(day, "background")).toBe("var(--sp-btn)");
      expect(cascaded(day, "color")).toBe("var(--sp-on-btn)");
      // 새로고침: 전역 `button`·`button:disabled`의 바탕을 쓰지 않는다.
      expect(cascaded(refresh, "background")).toBe("transparent");
      expect(cascaded(refresh, "cursor")).toBe(busy ? "progress" : "pointer");
    }
  } finally {
    page.remove();
    sheets.forEach(s => s.remove());
  }
});

it("앱 틀(.ax-web) 안에서도 '자동 1분' 고르기 상자는 폭 100% 테두리 상자가 되지 않고 '방금 갱신' 옆 알약으로 남는다(T127 수정1)", () => {
  // 앱 CSS의 `[data-app-mode] .ax-web select { width: 100% … }`가 도구 줄 상자까지 덮던 문제.
  const sheets = [dashboardCss, tokensCss, appCss, uiCss, appThemeCss, appShellCss].map(css => {
    const style = document.createElement("style");
    style.textContent = css;
    document.head.append(style);
    return style;
  });
  document.documentElement.setAttribute("data-app-mode", "");
  const page = document.createElement("div");
  page.className = "ax";
  document.body.append(page);
  try {
    const { container } = render(<div className="ax-web sp-shell"><div className="monitor">
      <MonitorToolbar days={1} onPeriod={vi.fn()} interval={60} onInterval={vi.fn()} refresh={vi.fn()} busy={false} updated={Date.now()} />
    </div></div>, { container: page });
    const auto = container.querySelector(".auto-control")!;
    // 같은 묶음(.refresh-status) 안, '방금 갱신' 바로 뒤에 있다.
    expect(auto.previousElementSibling?.textContent).toBe("방금 갱신");
    expect(cascaded(auto, "width")).toBe("auto");
    expect(cascaded(auto, "border")).toBe("0");
    expect(cascaded(auto, "background")).toBe("transparent");
    expect(cascaded(auto, "border-radius")).toBe("999px");
    expect(cascaded(auto, "min-height")).toBe("var(--app-touch)");
    expect(cascaded(auto, "font-size")).toBe("var(--app-t6)");
  } finally {
    page.remove();
    sheets.forEach(s => s.remove());
    document.documentElement.removeAttribute("data-app-mode");
  }
});

it("갱신 시각은 1분이 넘으면 분으로 줄여 보여 준다", () => {
  expect(refreshAge(0)).toBe("방금 갱신");
  expect(refreshAge(27_000)).toBe("27초 전 갱신");
  expect(refreshAge(60_000)).toBe("1분 전 갱신");
  expect(refreshAge(3_599_000)).toBe("59분 전 갱신");
  expect(refreshAge(-5_000)).toBe("방금 갱신");
});
