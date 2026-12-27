// T193 수정 1: 휴대폰 아래 탭 막대가 화면 맨 아래 단추를 덮지 않게 하는 자리 규칙.
// 아래 탭 자리는 본문 판의 바깥 여백이 아니라 틀(.sp-shell)의 안쪽 여백으로 비우고, html scroll-padding으로 초점 이동과
// scrollIntoView가 단추를 탭 막대 위에 세우게 한다. 개요·문제·기능·알림 설정·앱 설정은 모두 같은 틀(Layout.tsx has-tabs)을 쓴다.
import { describe, expect, it } from "vitest";
import uiCss from "./styles/ui.css?raw";
import tokensCss from "./styles/tokens.css?raw";

const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const ui = strip(uiCss);
const tokens = strip(tokensCss);
const phoneAt = ui.indexOf("@media (max-width: 1023px)");
const phone = ui.slice(phoneAt);
const rule = (css: string, selector: string) => {
  const at = css.indexOf(selector + " {");
  if (at < 0) throw new Error(selector + " 규칙이 없어요");
  return css.slice(at + selector.length + 2, css.indexOf("}", at)).trim();
};
const px = (name: string, css: string) => {
  const found = css.match(new RegExp(name + ":\\s*([\\d.]+)(rem|px)"));
  if (!found) throw new Error(name + " 값이 없어요");
  return Number(found[1]) * (found[2] === "rem" ? 16 : 1);
};

describe("휴대폰 아래 탭 자리", () => {
  const room = phone.match(/--sp-tab-room:\s*([^;]+);/)?.[1].trim();

  it("아래 탭 자리 = 탭 높이 + 위아래 띄움 + 홈 막대 높이", () => {
    expect(phoneAt).toBeGreaterThan(0);
    expect(room).toBe("calc(var(--sp-tabbar) + 2 * var(--sp-shell-gap) + env(safe-area-inset-bottom, 0px))");
    // 탭 막대는 화면 바닥에서 띄움(12)만큼 떠 있다. 본문 끝과 탭 막대 위 사이에도 띄움 하나가 남아야 한다.
    expect(rule(phone, ".sp-tabbar")).toContain("bottom: calc(var(--sp-shell-gap) + env(safe-area-inset-bottom, 0px))");
    const tabbar = px("--sp-tabbar", tokens);
    const gap = Number(phone.match(/--sp-shell-gap:\s*(\d+)px/)?.[1]);
    const roomPx = tabbar + 2 * gap;
    expect(tabbar).toBe(66);
    expect(roomPx).toBeGreaterThanOrEqual(tabbar + gap + gap);
  });

  it("자리는 틀의 안쪽 여백으로 비우고 본문 판의 바깥 여백에 기대지 않는다", () => {
    expect(rule(phone, ".shell.sp-shell.has-tabs")).toBe("padding-bottom: var(--sp-tab-room);");
    expect(rule(phone, ".has-tabs .sp-main.workspace")).toBe("margin-bottom: 0;");
    // 예전 방식(본문 판 margin-bottom에 탭 높이)을 다시 넣지 않는다
    expect(ui).not.toMatch(/\.sp-main\.workspace\s*\{\s*margin-bottom:\s*calc\(var\(--sp-tabbar\)/);
  });

  it("scrollIntoView와 초점 이동은 탭 막대 위에 단추를 세운다", () => {
    expect(rule(phone, "html:has(.sp-shell.has-tabs)")).toBe("scroll-padding-block: 72px calc(var(--sp-tab-room) + var(--sp-space-4));");
    expect(ui).not.toContain("scroll-margin-block: 72px calc(var(--sp-tabbar)");
  });

  it("문제 상세의 아래 복사 판이 있으면 그 높이만큼 더 비운다", () => {
    expect(rule(ui, ".shell.sp-shell.has-tabs:has(.issue-dock)"))
      .toBe("padding-bottom: calc(var(--sp-tab-room) + var(--sp-dock) + var(--sp-shell-gap));");
    expect(rule(ui, "html:has(.sp-shell.has-tabs .issue-dock)"))
      .toBe("scroll-padding-bottom: calc(var(--sp-tab-room) + var(--sp-dock) + var(--sp-space-4));");
  });
});
