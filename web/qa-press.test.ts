// T193: 캡처 스크립트 pressButton이 키보드로 대신 누를 때 남기는 진단 줄.
import { describe, expect, it } from "vitest";
import { coverOwnerSelector, pressFallbackLine, pressLineMax } from "./qa/fixtures.mjs";

const windowsCase = { disabled: false, ariaDisabled: false, box: [32,768,147,44], viewport: [390,844], scroll: [0,1210],
  covered: { tag: "nav", cls: ["sp-tabbar","is-fixed","glass-surface"] } };
const timeout = "TimeoutError: locator.click: Timeout 8000ms exceeded.\nCall log:\n  - waiting for element";

describe("pressFallbackLine", () => {
  it("덮은 요소의 태그와 class 앞 두 개를 맨 앞에 남긴다", () => {
    const line = pressFallbackLine(windowsCase, timeout);
    expect(line.startsWith("QA_PRESS_FALLBACK by nav.sp-tabbar.is-fixed dis0 box 32,768,147,44 vp 390x844 y1210")).toBe(true);
    expect(line).not.toContain("glass-surface");
    expect(line).not.toContain("\n");
  });

  it("오류가 길어도 한 줄 120자를 넘지 않는다", () => {
    const line = pressFallbackLine({ ...windowsCase, covered: { tag: "div", cls: ["a".repeat(90),"b"] } }, "x".repeat(400));
    expect(line.length).toBeLessThanOrEqual(pressLineMax);
    expect(line.startsWith("QA_PRESS_FALLBACK by div." + "a".repeat(44))).toBe(true);
    expect(line.endsWith("…")).toBe(true);
  });

  it("덮은 요소가 없거나 단추가 사라졌을 때도 한 줄로 적는다", () => {
    expect(pressFallbackLine({ ...windowsCase, covered: null, disabled: true, ariaDisabled: true }, timeout))
      .toMatch(/^QA_PRESS_FALLBACK by none dis1 aria box /);
    expect(pressFallbackLine({ detached: true }, timeout)).toBe("QA_PRESS_FALLBACK detached TimeoutError: locator.click: Timeout 8000ms exceeded.");
  });

  // T193 수정 1: 매니저 Windows 줄은 'by a'였다. 탭 막대 안 링크·아이콘이 아니라 막대(nav)를 적는다.
  it("덮은 요소는 탭 막대 안 a·svg가 아니라 nav로 올려 적는다", () => {
    const button = document.body.appendChild(document.createElement("main")).appendChild(document.createElement("button"));
    button.textContent = "수집 키 재발급";
    const nav = document.body.appendChild(document.createElement("nav"));
    nav.className = "sp-tabbar";
    const link = nav.appendChild(document.createElement("a"));
    link.href = "/apps/demo";
    link.appendChild(document.createElementNS("http://www.w3.org/2000/svg", "svg"))
      .appendChild(document.createElementNS("http://www.w3.org/2000/svg", "path"));
    expect(document.querySelector("path")?.closest(coverOwnerSelector)).toBe(nav);
    expect(link.closest(coverOwnerSelector)).toBe(nav);
    expect(button.closest(coverOwnerSelector)).toBeNull();
  });

  it("문서 높이와 스크롤하는 요소를 적어 y0의 이유를 가린다", () => {
    const line = pressFallbackLine({ ...windowsCase, covered: { tag: "nav", cls: ["sp-tabbar"] }, scroll: [0,0],
      doc: { height: 844, scroller: "doc" } }, timeout);
    expect(line.startsWith("QA_PRESS_FALLBACK by nav.sp-tabbar dis0 box 32,768,147,44 vp 390x844 y0 sh844 scdoc ")).toBe(true);
    expect(line.length).toBeLessThanOrEqual(pressLineMax);
  });
});
