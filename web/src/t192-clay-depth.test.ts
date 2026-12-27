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

// ---------- 동작 줄이기에서 실제로 이기는 값(T192 수정 1) ----------
// jsdom의 getComputedStyle은 screen 밖 미디어 조건을 읽지 않아 matchMedia를 바꿔도 결과가 같다.
// 그래서 clay.css를 미디어 조건과 함께 규칙으로 나누고, jsdom 요소에 matches로 맞춰 본 뒤
// 선택자 무게와 순서로 이기는 선언을 고른다. :active는 jsdom에서 켤 수 없어 같은 무게의 [data-active]로 바꿔 맞춘다.
type Rule = { media: string; selectors: string[]; body: string; order: number };
const topSplit = (text: string, sep: string) => {
  const out: string[] = [];
  let depth = 0, start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    else if (ch === sep && depth === 0) { out.push(text.slice(start, i)); start = i + 1; }
  }
  out.push(text.slice(start));
  return out.map(part => part.trim()).filter(Boolean);
};
const parseRules = (css: string) => {
  const rules: Rule[] = [];
  const walk = (text: string, media: string) => {
    let i = 0;
    while (i < text.length) {
      const open = text.indexOf("{", i);
      if (open < 0) break;
      const prelude = text.slice(i, open).trim();
      let depth = 1, j = open + 1;
      while (depth > 0) { if (text[j] === "{") depth++; else if (text[j] === "}") depth--; j++; }
      const inner = text.slice(open + 1, j - 1);
      if (prelude.startsWith("@media")) walk(inner, prelude);
      else if (!prelude.startsWith("@")) rules.push({ media, selectors: topSplit(prelude, ","), body: inner, order: rules.length });
      i = j;
    }
  };
  walk(css, "");
  return rules;
};
// 선택자 무게 [id, 클래스·속성·가상 클래스, 태그]. :is·:not·:has는 안쪽 목록의 가장 무거운 것, :where는 0
const specificity = (selector: string): number[] => {
  const s = [0, 0, 0];
  const add = (o: number[]) => { s[0] += o[0]; s[1] += o[1]; s[2] += o[2]; };
  let i = 0;
  while (i < selector.length) {
    const ch = selector[i];
    if (ch === "#") { s[0]++; i++; while (/[\w-]/.test(selector[i] ?? "")) i++; }
    else if (ch === ".") { s[1]++; i++; while (/[\w-]/.test(selector[i] ?? "")) i++; }
    else if (ch === "[") { s[1]++; i = selector.indexOf("]", i) + 1; }
    else if (ch === ":") {
      const pseudoElement = selector[i + 1] === ":";
      i += pseudoElement ? 2 : 1;
      const name = selector.slice(i).match(/^[\w-]+/)![0];
      i += name.length;
      let args = "";
      if (selector[i] === "(") {
        let depth = 1, j = i + 1;
        while (depth > 0) { if (selector[j] === "(") depth++; else if (selector[j] === ")") depth--; j++; }
        args = selector.slice(i + 1, j - 1);
        i = j;
      }
      if (pseudoElement) s[2]++;
      else if (name === "where") continue;
      else if (["is", "not", "has"].includes(name)) {
        const heaviest = topSplit(args, ",").map(specificity).sort((a, b) => b[0] - a[0] || b[1] - a[1] || b[2] - a[2])[0];
        add(heaviest);
      } else s[1]++;
    } else if (/[a-zA-Z]/.test(ch)) { s[2]++; while (/[\w-]/.test(selector[i] ?? "")) i++; }
    else i++;
  }
  return s;
};
const declaration = (body: string, property: string) => {
  for (const part of topSplit(body, ";")) {
    const colon = part.indexOf(":");
    if (part.slice(0, colon).trim() === property) return part.slice(colon + 1).trim();
  }
  return undefined;
};
const clayRules = parseRules(clay);
// motion: "reduce"면 no-preference 안 규칙을 빼고 reduce 안 규칙을 넣는다. 다른 미디어 조건(좁은 화면, 마우스, 강제 색)은 뺀다
const winning = (el: Element, property: string, motion: "reduce" | "no-preference") => {
  let best: { spec: number[]; order: number; value: string } | undefined;
  for (const r of clayRules) {
    if (r.media && r.media !== `@media (prefers-reduced-motion: ${motion})`) continue;
    const value = declaration(r.body, property);
    if (value === undefined) continue;
    for (const selector of r.selectors) {
      if (selector.includes("::")) continue;
      if (!el.matches(selector.replace(/:active/g, "[data-active]"))) continue;
      const spec = specificity(selector);
      // 무게가 같으면 뒤에 온 규칙이 이긴다
      if (!best || (spec[0] - best.spec[0] || spec[1] - best.spec[1] || spec[2] - best.spec[2] || 1) > 0) best = { spec, order: r.order, value };
    }
  }
  return best?.value ?? "none";
};
// HTML 문자열을 DOM에 넣지 않는다(security.test.ts). 요소를 하나씩 만들어 붙인다
const h = (tag: string, attrs: Record<string, string> = {}, ...children: (Node | string)[]) => {
  const el = document.createElement(tag);
  for (const [name, val] of Object.entries(attrs)) el.setAttribute(name, val);
  el.append(...children);
  return el;
};
const stage = () => {
  document.body.replaceChildren(
    h("div", { class: "sp-shell" },
      h("div", { class: "sp-page sp-flat sp-clay connect-page" },
        h("button", { id: "primary", "data-active": "" }, "주 단추"),
        h("button", { id: "secondary", class: "secondary", "data-active": "" }, "보조 단추"),
        h("button", { id: "saving", "data-state": "saving" }, "저장하는 중"),
        h("button", { id: "sec-busy", class: "secondary", "data-state": "busy" }, "복사하는 중"),
        h("div", { class: "sp-seg", style: "--seg-i: 1" },
          h("span", { class: "sp-seg-thumb", "data-shown": "" }),
          h("button", { "aria-pressed": "false" }, "고르기"),
          h("button", { id: "seg-on", "aria-pressed": "true", "data-active": "" }, "고른 쪽")),
        h("div", { class: "connect-name" },
          h("form", { class: "connect-name-form sp-form-stack" },
            h("div", { class: "sp-input" },
              h("div", { id: "name-box", class: "sp-input-box" }, h("input", { class: "sp-input-control" }))),
            h("div", { class: "sp-form-actions" },
              h("button", { type: "button", class: "sp-textbtn" }, "취소"),
              h("button", { id: "name-save", class: "secondary" }, "이름 저장")))))));
  return (id: string) => document.getElementById(id)!;
};
const thumbOf = () => document.querySelector(".sp-seg-thumb")!;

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
    expect(press).not.toMatch(/transform/);
    expect(press).toMatch(/box-shadow: var\(--sp-clay-press\);/);
    const el = stage();
    expect(winning(el("primary"), "transform", "no-preference")).toBe("translateY(2px)");
    expect(winning(el("secondary"), "transform", "no-preference")).toBe("translateY(2px)");
    expect(winning(el("seg-on"), "transform", "no-preference")).toBe("translateY(2px)");
    expect(winning(thumbOf(), "transform", "no-preference")).toBe("translate(calc(var(--seg-i) * 100%), 2px)");
    expect(press).toMatch(/transition-duration: var\(--sp-dur-press-in\);/);
    expect(layers(value(blocks.light, "--sp-clay-press")).every(layer => layer.startsWith("inset"))).toBe(true);
    // 떼는 쪽: 주 단추 기본 규칙의 전환 시간
    expect(rule(clay, at + " .sp-clay button:not(.secondary, .sp-textbtn, .sp-cstep-did, .danger, .sp-input-icon), " + at + " .sp-clay .button:not(.secondary)"))
      .toMatch(/transition: transform var\(--sp-dur-press\)/);
    // 한 줄 선택 단추도 같은 90ms(2px 이동은 위에서 계산으로 확인)
    expect(rule(clay, ".sp-shell .sp-clay .sp-seg > button:enabled:active, .sp-shell .sp-seg > button:enabled:active")).toMatch(/transition-duration: var\(--sp-dur-press-in\);/);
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
    expect(saving).toMatch(/background: var\(--sp-clay-saving-bg\);/);
    const el = stage();
    expect(winning(el("saving"), "transform", "no-preference")).toBe("translateY(2px)");
    expect(winning(el("sec-busy"), "transform", "no-preference")).toBe("translateY(2px)");
    expect(winning(el("saving"), "background", "no-preference")).toBe("var(--sp-clay-saving-bg)");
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
    expect(reduce).not.toMatch(/box-shadow: none/);
    // 수정 1: 문자열이 아니라 동작 줄이기 환경에서 이기는 값을 계산한다
    const el = stage();
    for (const id of ["primary", "secondary", "saving", "sec-busy", "seg-on"]) expect(winning(el(id), "transform", "reduce"), id).toBe("none");
    // 고른 쪽 바탕은 눌려도 내려가지 않고 제자리(옆 자리 값만)
    expect(winning(thumbOf(), "transform", "reduce")).toBe("translateX(calc(var(--seg-i) * 100%))");
    // 그림자와 바탕은 그대로 바뀐다
    expect(winning(el("primary"), "box-shadow", "reduce")).toBe("var(--sp-clay-press)");
    expect(winning(el("saving"), "background", "reduce")).toBe("var(--sp-clay-saving-bg)");
    // 2px로 내려가는 선언은 모두 no-preference 안에만 있다
    for (const r of clayRules) if (/2px\)$/.test(declaration(r.body, "transform") ?? "")) expect(r.media, r.selectors.join(", ")).toBe("@media (prefers-reduced-motion: no-preference)");
  });
  it("시험 도우미의 선택자 무게 계산: :is·:not·:has는 가장 무거운 인자, :where는 0", () => {
    expect(specificity(at + " .sp-clay button:enabled:not(.sp-textbtn, .sp-seg > button, [aria-disabled=\"true\"]):active")).toEqual([0, 5, 2]);
    expect(specificity(at + " .sp-clay button:enabled:active")).toEqual([0, 4, 1]);
    expect(specificity(":where(.a) #b > p::after")).toEqual([1, 0, 2]);
  });
  it("T189 이름 고치기도 새 높이 규칙을 받는다: 입력칸은 파인 칸, 이름 저장은 올라온 보조 단추와 누름", () => {
    const el = stage();
    expect(winning(el("name-box"), "background", "no-preference")).toBe("var(--sp-clay-sunk)");
    expect(winning(el("name-box"), "box-shadow", "no-preference")).toBe("var(--sp-clay-field)");
    const save = el("name-save");
    expect(winning(save, "box-shadow", "no-preference")).toBe("var(--sp-clay-sec)");
    save.setAttribute("data-active", "");
    expect(winning(save, "box-shadow", "no-preference")).toBe("var(--sp-clay-sec-press)");
    expect(winning(save, "transform", "no-preference")).toBe("translateY(2px)");
    expect(winning(save, "transform", "reduce")).toBe("none");
  });
  it("수정 2: 이름 저장이 저장하는 중(disabled + aria-busy)이면 꺼진 모양이 아니라 눌린 채 머문다", () => {
    const el = stage();
    const save = el("name-save");
    save.setAttribute("disabled", "");
    expect(winning(save, "box-shadow", "no-preference")).toBe("var(--sp-clay-off)");
    save.setAttribute("aria-busy", "true");
    expect(winning(save, "box-shadow", "no-preference")).toBe("var(--sp-clay-sec-press)");
    expect(winning(save, "background", "no-preference")).toBe("var(--sp-clay-raised)");
    expect(winning(save, "color", "no-preference")).toBe("var(--sp-accent-ink)");
    expect(winning(save, "transform", "no-preference")).toBe("translateY(2px)");
    expect(winning(save, "transform", "reduce")).toBe("none");
  });
  it("T196: 메일 코드 로그인(T190)의 실제 단추는 공통 누름 규칙을 받는다", () => {
    const submit = h("button", { "data-active": "" }, "코드 받기");
    const resend = h("button", { type: "button", class: "secondary", "data-active": "" }, "코드 다시 받기");
    document.body.replaceChildren(
      h("main", { class: "pub-page" },
        h("div", { class: "auth-card sp-clay" },
          h("section", { class: "auth-body" },
            h("form", { class: "otp-login" }, submit, resend)))));
    expect(winning(submit, "box-shadow", "no-preference")).toBe("var(--sp-clay-press)");
    expect(winning(submit, "transform", "no-preference")).toBe("translateY(2px)");
    expect(winning(resend, "box-shadow", "no-preference")).toBe("var(--sp-clay-sec-press)");
    expect(clay).not.toMatch(/:has\(\.otp-login\)/);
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
