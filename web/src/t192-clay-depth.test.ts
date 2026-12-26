// T192 클레이 깊이감: 시안 A 높이 단계(재질·높이) + 시안 B 누르는 느낌(누름·저장하는 중).
// 시안 docs/design/clay-depth-2026-12(index.html 스크립트 V.a · V.b), 사용자 선택 2026-12-27 "A안으로 하고 B 누르는 느낌 섞어줘".
// 대비 계산은 t182-clay.test.tsx가 tokens.css와 clay.css를 읽어 한다. 여기서는 값·규칙·움직임을 본다.
import { describe, expect, it } from "vitest";
import tokensCss from "./styles/tokens.css?raw";
import clayCss from "./styles/clay.css?raw";
import uiCss from "./styles/ui.css?raw";

const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const tokens = strip(tokensCss);
const clay = strip(clayCss);
const ui = strip(uiCss);

const darkAt = tokens.indexOf('[data-theme="dark"] {');
const mediaAt = tokens.indexOf("@media (prefers-color-scheme: dark)");
const blocks = {
  light: tokens.slice(0, darkAt),
  dark: tokens.slice(darkAt, mediaAt),
  system: tokens.slice(mediaAt, tokens.indexOf("@supports", mediaAt)),
};
const value = (block: string, name: string) => {
  const found = block.match(new RegExp("(?:^|[\\s;{])" + name + ":\\s*([^;]+);"));
  if (!found) throw new Error(name + " 토큰이 없어요");
  return found[1].trim();
};
// 선택자 그대로 시작하는 규칙의 본문
const rule = (css: string, selector: string) => {
  const at = css.indexOf(selector + " {");
  if (at < 0) throw new Error(selector + " 규칙이 없어요");
  return css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at));
};
// 그림자 목록을 맨 위 쉼표로 나눈다(rgba 괄호 안 쉼표는 건너뜀)
const layers = (shadow: string) => {
  const out: string[] = [];
  let depth = 0, start = 0;
  for (let i = 0; i < shadow.length; i++) {
    if (shadow[i] === "(") depth++;
    else if (shadow[i] === ")") depth--;
    else if (shadow[i] === "," && depth === 0) { out.push(shadow.slice(start, i).trim()); start = i + 1; }
  }
  out.push(shadow.slice(start).trim());
  return out;
};
const at = ":is(.sp-shell, .pub-page, .install-page)";

describe("토큰 값: 시안 A 높이 단계", () => {
  it.each([
    ["light", { "--sp-clay": "#F4F2ED", "--sp-clay-sunk": "#E8E4DC", "--sp-clay-raised": "#FCFBF8", "--sp-clay-trough": "#E0DCD3", "--sp-clay-edge": "rgba(22, 21, 26, .52)", "--sp-clay-sec-ring": "rgba(46, 94, 140, .72)", "--sp-clay-thumb-ring": "rgba(22, 21, 26, .52)", "--sp-clay-focus-bg": "#FFFFFF" }],
    ["dark", { "--sp-clay": "#22252A", "--sp-clay-sunk": "#141619", "--sp-clay-raised": "#2D3137", "--sp-clay-trough": "#141619", "--sp-clay-edge": "rgba(255, 255, 255, .40)", "--sp-clay-sec-ring": "rgba(143, 184, 227, .6)", "--sp-clay-thumb-ring": "rgba(255, 255, 255, .40)", "--sp-clay-focus-bg": "#1A1D21" }],
  ] as const)("%s 모드 바탕과 테두리 값", (mode, expected) => {
    for (const [name, want] of Object.entries(expected)) expect(value(blocks[mode], name), name).toBe(want);
  });
  it("새 토큰 다섯(파인 칸 · 올라온 것 · 새긴 홈 · 지금 메뉴 줄 · 꺼진 단추)이 밝음 · [data-theme=dark] · 시스템 어두운 세 덩어리에 모두 있다", () => {
    for (const block of Object.values(blocks))
      for (const name of ["--sp-clay-sunk", "--sp-clay-raised", "--sp-clay-groove", "--sp-nav-current", "--sp-clay-off"]) expect(block).toMatch(new RegExp(name + ":"));
  });
  it("두 어두운 덩어리의 클레이 값이 한 글자도 다르지 않다", () => {
    const clayLines = (block: string) => block.split("\n").map(line => line.trim()).filter(line => /^--sp-(clay|nav|tab)/.test(line));
    expect(clayLines(blocks.dark).length).toBeGreaterThan(25);
    expect(clayLines(blocks.system)).toEqual(clayLines(blocks.dark));
  });
  it("보조 단추는 옅은 강조 바탕이 아니라 올라온 흰 면 + 강조 테두리이고, 예전 이름(--sp-clay-tint · --sp-clay-well)은 새 값을 따른다", () => {
    const body = rule(clay, at + " .sp-clay button.secondary:not(.danger)");
    expect(body).toMatch(/background: var\(--sp-clay-raised\);/);
    expect(body).toMatch(/box-shadow: var\(--sp-clay-sec\);/);
    for (const block of [blocks.light, blocks.dark, blocks.system]) {
      expect(value(block, "--sp-clay-tint")).toBe("var(--sp-clay-sec)");
      expect(value(block, "--sp-clay-well")).toBe("var(--sp-clay-raised)");
    }
  });
  it("입력칸과 요청문 미리 보기는 파인 칸, 묶음 목록은 올라온 면", () => {
    expect(rule(clay, ".sp-input-box")).toMatch(/background: var\(--sp-clay-sunk\);/);
    expect(rule(clay, ".sp-shell .sp-clay .sp-copy .preview")).toMatch(/background: var\(--sp-clay-sunk\);/);
    expect(rule(clay, ".sp-group-list")).toMatch(/background: var\(--sp-clay-raised\);/);
  });
  it("지금 메뉴 줄과 아래 탭은 올라온 면 + 강조 막대(왼쪽 3px · 아래 2px)", () => {
    expect(value(blocks.light, "--sp-nav-current")).toMatch(/^inset 3px 0 0 var\(--sp-accent\)/);
    expect(value(blocks.light, "--sp-tab-current")).toMatch(/^inset 0 -2px 0 var\(--sp-accent\)/);
    expect(rule(ui, '.sp-nav a[aria-current="page"]')).toMatch(/background: var\(--sp-clay-raised\); box-shadow: var\(--sp-nav-current\);/);
    expect(ui).toMatch(/\.sp-tabbar a\[aria-current="page"\]::before \{[^}]*background: var\(--sp-clay-raised\); box-shadow: var\(--sp-tab-current\);/);
  });
  it("구역 사이와 연결 단계 세로 줄은 새긴 홈(1px 홈 + 흰빛 1px)", () => {
    expect(clay).toMatch(/\.settings-sections > \.panel \+ \.panel \{[^}]*border-top: 1px solid var\(--sp-clay-groove\); box-shadow: inset 0 1px 0 var\(--sp-clay-groove-hi\);/);
    expect(rule(clay, ".sp-csteps-rail")).toMatch(/border-right: 1px solid var\(--sp-clay-groove\); box-shadow: 1px 0 0 var\(--sp-clay-groove-hi\);/);
  });
  it("3D 회전·기울기와 그라데이션(보라 포함)을 쓰지 않는다", () => {
    for (const css of [clay, tokens]) {
      expect(css).not.toMatch(/rotate[XYZ3]?\(|perspective|skew/);
      expect(css).not.toMatch(/linear-gradient/);
    }
  });
});

describe("누르는 느낌: 시안 B", () => {
  it("누를 수 있는 것은 아래 두께 2px(0 2px 0)가 보인다: 주 단추 · 보조 단추 · 한 줄 선택 고른 쪽 · 지금 메뉴 줄 · 단계 점", () => {
    for (const mode of ["light", "dark"] as const)
      for (const name of ["--sp-clay-btn", "--sp-clay-sec", "--sp-clay-thumb-sh", "--sp-nav-current", "--sp-tab-current", "--sp-clay-dot"])
        expect(layers(value(blocks[mode], name)).some(layer => /^0 2px 0 /.test(layer)), `${mode} ${name}`).toBe(true);
  });
  it("누르면 90ms에 translateY(2px)로 내려가고 두께가 안쪽 그림자로 바뀐다. 떼면 160ms. 크기 줄이기는 없다", () => {
    expect(value(blocks.light, "--sp-dur-press-in")).toBe("90ms");
    expect(value(blocks.light, "--sp-dur-press")).toBe("160ms");
    const press = rule(clay, at + " .sp-clay button:enabled:not(.sp-textbtn, .sp-cstep-did, .sp-input-icon, .sp-seg > button, [aria-disabled=\"true\"]):active");
    expect(press).toMatch(/transform: translateY\(2px\);/);
    expect(press).toMatch(/box-shadow: var\(--sp-clay-press\);/);
    expect(press).toMatch(/transition-duration: var\(--sp-dur-press-in\);/);
    expect(layers(value(blocks.light, "--sp-clay-press")).every(layer => layer.startsWith("inset"))).toBe(true);
    // 떼는 쪽: 주 단추 기본 규칙의 전환 시간
    expect(rule(clay, at + " .sp-clay button:not(.secondary, .sp-textbtn, .sp-cstep-did, .danger, .sp-input-icon), " + at + " .sp-clay .button:not(.secondary)"))
      .toMatch(/transition: transform var\(--sp-dur-press\)/);
    // 한 줄 선택 단추도 2px
    expect(rule(clay, ".sp-shell .sp-clay .sp-seg > button:enabled:active, .sp-shell .sp-seg > button:enabled:active")).toMatch(/transform: translateY\(2px\);[^}]*transition-duration: var\(--sp-dur-press-in\);/);
    expect(clay).not.toMatch(/scale\(\.97\)|scale\(0\.97\)/);
  });
  it("보조 단추는 눌려도 강조 테두리가 남는다", () => {
    expect(value(blocks.light, "--sp-clay-sec-press")).toMatch(/^0 0 0 1px var\(--sp-clay-sec-ring\)/);
    expect(clay).toMatch(/button\.secondary:not\(\.danger\):enabled:not\(\[aria-disabled="true"\]\):active \{ box-shadow: var\(--sp-clay-sec-press\); \}/);
  });
  it("목록 줄과 메뉴 줄은 자리 이동 없이 안쪽 그림자만", () => {
    const row = rule(clay, ".sp-row-link:active");
    expect(row).toMatch(/box-shadow: var\(--sp-clay-row-press\);/);
    expect(row).not.toMatch(/transform/);
    const nav = rule(ui, ".sp-nav a:active");
    expect(nav).toMatch(/box-shadow: var\(--sp-clay-row-press\);/);
    expect(nav).not.toMatch(/transform/);
  });
  it("저장하는 중은 눌린 채 머물고 바탕이 조금 어두워지며, 저장하는 동안 묶음이 꺼져도 꺼진 모양보다 뒤에 와서 이긴다", () => {
    const sel = at + ' .sp-clay button:is([data-state="saving"], [data-state="busy"]):not(.secondary, .sp-textbtn, .sp-seg > button)';
    const saving = rule(clay, sel);
    expect(saving).toMatch(/transform: translateY\(2px\);/);
    expect(saving).toMatch(/background: var\(--sp-clay-saving-bg\);/);
    expect(value(blocks.light, "--sp-clay-saving-bg")).toMatch(/^color-mix\(in srgb, var\(--sp-btn\) 86%, #000\)$/);
    const disabled = clay.indexOf(at + " .sp-clay button:disabled:not(");
    expect(disabled).toBeGreaterThan(0);
    expect(clay.indexOf(sel)).toBeGreaterThan(disabled);
  });
  it("저장했어요 · 복사했어요는 초록으로 다시 올라온다", () => {
    const saved = rule(clay, at + ' .sp-clay button:is([data-state="saved"], [data-state="done"]):not(.sp-textbtn, .sp-seg > button)');
    expect(saved).toMatch(/background: var\(--sp-ok\); color: var\(--sp-on-ok\); box-shadow: var\(--sp-clay-saved\);/);
    expect(layers(value(blocks.light, "--sp-clay-saved")).some(layer => /^0 2px 0 /.test(layer))).toBe(true);
  });
  it("연결 단계 점: 남은 단계는 파이고 지금·끝난 단계는 올라온다", () => {
    expect(rule(clay, ".sp-cstep-dot")).toMatch(/box-shadow: var\(--sp-clay-dot-todo\);/);
    expect(layers(value(blocks.light, "--sp-clay-dot-todo")).every(layer => layer.startsWith("inset"))).toBe(true);
    expect(clay).toMatch(/\.sp-csteps :is\(\[data-state="now"\], \[data-state="done"\]\) \.sp-cstep-dot \{ box-shadow: var\(--sp-clay-dot\); \}/);
  });
});

describe("세부 상태", () => {
  it("입력칸 초점은 떠오르지 않고 밝아지며 강조 테두리 2px", () => {
    const focus = rule(clay, ".sp-input-box:focus-within");
    expect(focus).toMatch(/background: var\(--sp-clay-focus-bg\); box-shadow: var\(--sp-clay-focus\);/);
    expect(focus).not.toMatch(/transform/);
    expect(value(blocks.light, "--sp-clay-focus")).toMatch(/^0 0 0 2px var\(--sp-accent\)/);
  });
  it("꺼진 단추는 바탕도 두께도 없이 평평한 테두리, 글자는 가장 옅은 글자", () => {
    const off = rule(clay, at + " .sp-clay button:disabled:not(.sp-textbtn, .sp-cstep-did, .sp-input-icon, .sp-seg > button)");
    expect(off).toMatch(/box-shadow: var\(--sp-clay-off\); background: transparent; color: var\(--sp-ink-3\);/);
    expect(layers(value(blocks.light, "--sp-clay-off"))).toEqual(["0 0 0 1px rgba(22, 21, 26, .22)"]);
    expect(layers(value(blocks.dark, "--sp-clay-off"))).toEqual(["0 0 0 1px rgba(255, 255, 255, .2)"]);
  });
  it("동작 줄이기: 전환 0ms, 누름과 저장하는 중은 자리 이동 없이 그림자와 바탕만", () => {
    const reduce = clay.slice(clay.indexOf("@media (prefers-reduced-motion: reduce)"), clay.indexOf("@media (forced-colors: active)"));
    expect(reduce).toMatch(/transition: none;/);
    expect(reduce).toContain(at + " .sp-clay button:enabled:active");
    expect(reduce).toContain(at + ' .sp-clay button:is([data-state="saving"], [data-state="busy"]) { transform: none; }');
    // 고른 쪽 바탕은 눌려도 내려가지 않고 제자리(옆 자리 값만)
    expect(reduce).toMatch(/\.sp-seg:has\(> button\[aria-pressed="true"\]:enabled:active\) \.sp-seg-thumb \{ transform: translateX\(calc\(var\(--seg-i\) \* 100%\)\); \}/);
    expect(reduce).not.toMatch(/box-shadow: none/);
  });
  it("강제 색 모드: 그림자 대신 테두리를 남긴다(입력칸 · 묶음 목록 · 단추 · 고른 쪽 · 지금 메뉴 줄)", () => {
    const forced = clay.slice(clay.indexOf("@media (forced-colors: active)"));
    expect(forced).toMatch(/\.sp-input-box[^{]*\.sp-group-list \{ border: 1px solid CanvasText; \}/);
    expect(forced).toMatch(/button:not\([^)]*\) \{ border: 1px solid ButtonText; \}/);
    expect(forced).toMatch(/\.sp-seg-thumb \{ border: 2px solid Highlight; \}/);
    expect(forced).toMatch(/\.sp-nav a\[aria-current="page"\] \{ border-left: 3px solid Highlight; \}/);
  });
  it("휴대폰 터치: 틀 안과 틀 밖 단추 모두 두 번 누르기 확대 대기가 없다", () => {
    expect(ui).toMatch(/\.sp-shell a, \.sp-shell button, \.sp-shell summary \{ touch-action: manipulation; \}/);
    expect(clay).toMatch(/:is\(\.pub-page, \.install-page\) \.sp-clay button \{ touch-action: manipulation; \}/);
  });
});

describe("성능: 그림자 층 수와 움직이는 그림자", () => {
  const outer = (shadow: string) => layers(shadow).filter(layer => !layer.startsWith("inset"));
  const ring = (layer: string) => /^0 0 0 [12]px /.test(layer);
  it.each(["light", "dark"] as const)("%s 모드: 큰 판만 바깥 셋(테두리 + 그림자 둘), 작은 것은 테두리 말고 그림자 둘 이하", mode => {
    const panel = value(blocks[mode], "--sp-clay-panel").replace("var(--sp-clay-shadow)", value(blocks[mode], "--sp-clay-shadow"));
    expect(outer(panel)).toHaveLength(3);
    for (const name of ["--sp-clay-btn", "--sp-clay-sec", "--sp-clay-group", "--sp-clay-thumb-sh", "--sp-nav-current", "--sp-tab-current", "--sp-clay-dot", "--sp-clay-saved"])
      expect(outer(value(blocks[mode], name)).filter(layer => !ring(layer)).length, `${mode} ${name}`).toBeLessThanOrEqual(2);
  });
  it("움직이는 동안 그림자를 다시 그리는 곳은 누름뿐: 입력칸 · 고른 쪽 바탕 · 단계 점은 box-shadow를 전환하지 않는다", () => {
    for (const selector of [".sp-input-box", ".sp-seg-thumb", ".sp-cstep-dot"]) expect(rule(clay, selector), selector).not.toMatch(/transition:[^;]*box-shadow/);
    expect(clay).not.toMatch(/will-change/);
  });
});
