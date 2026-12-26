// T193: 캡처 스크립트 pressButton이 키보드로 대신 누를 때 남기는 진단 줄.
import { describe, expect, it } from "vitest";
import { pressFallbackLine, pressLineMax } from "./qa/fixtures.mjs";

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
});
