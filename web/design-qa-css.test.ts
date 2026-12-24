// T120 2단계 웹 디자인 QA: CSS로만 고친 항목(M2·M9·L1·L2·L6, 휴대폰 순서)의 규칙 검사.
// 점검 표는 docs/design/qa-2026-12/README.md 3장. 동작 검사는 src/design-qa.test.tsx.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const ui = readFileSync("src/styles/ui.css", "utf8");
const appCss = readFileSync("src/styles/app.css", "utf8");
const dashboard = readFileSync("src/styles/dashboard.css", "utf8");
// 가장 안쪽 규칙을 모두 {선택자, 선언} 목록으로 꺼낸다(@media 안 포함, 주석 제거).
function plainRules(css: string) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  return [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, body]) => {
    const decls = new Map<string, string>();
    for (const d of body.split(";")) { const at = d.indexOf(":"); if (at > 0) decls.set(d.slice(0, at).trim(), d.slice(at + 1).trim()); }
    return { selectors: sel.split(",").map(s => s.trim()), decls };
  });
}

it("M2: 표 안 문제 기능은 이름을 빨갛게 하지 않고 상태 배지는 바탕 없이 아이콘 + 글자로 둔다", () => {
  const rule = ui.match(/\.sp-table tr\.is-bad th a \{([^}]*)\}/)?.[1] ?? "";
  expect(rule).not.toMatch(/color/);
  expect(ui).toMatch(/\.sp-feature-table \.sp-pill \{ padding-inline: 0; background: none; \}/);
});
it("M9: 사용 흐름의 기능 고르기는 폭이 20rem을 넘지 않는다", () => {
  expect(ui).toMatch(/\.sp-shell \.metrics-board \.board-heading select \{ max-width: min\(100%, 20rem\); \}/);
  expect(ui).not.toMatch(/board-heading select \{[^}]*max-width: 100%;/);
});
it("H1·H3: 개요는 휴대폰·PC 모두 문서 순서(열린 문제 → 숫자 카드) 그대로. 문제 상세의 진한 복사 단추는 아래 고정 단추 하나만", () => {
  const phone = ui.slice(ui.indexOf("@media (max-width: 1023px)"));
  // order로 순서를 바꾸면 보이는 순서와 탭 이동 순서가 달라진다(T125: PC의 order도 없앰).
  // 선택자 목록의 몇 번째에 있든, `.status-overview >`로 시작하지 않든(.open-issues만, 자손 선택자 등) 모두 본다(T126).
  const overview = [ui, appCss, dashboard].flatMap(plainRules)
    .filter(rule => rule.selectors.some(s => /\.(status-overview|open-issues)\b/.test(s)));
  expect(overview.filter(rule => rule.decls.has("order"))).toEqual([]);
  // 읽기 도구가 다른 선택자 사이에 낀 규칙도 잡는지(예전 정규식이 놓치던 모양).
  expect(plainRules(".a, .sp-main .open-issues { color: red; order: 1 }")[0].decls.get("order")).toBe("1");
  // T172: 고정 판은 본문 판 밖 자리(.sp-dock-slot)에 그린다
  expect(phone).toMatch(/\.sp-shell:has\(\.sp-dock-slot \.issue-dock\) \.issue-copy \{ display: none; \}/);
});
it("L1: 토스트 닫힘은 ease-in을 쓰지 않는다", () => {
  const closing = appCss.split("\n").filter(line => line.includes('.toast[data-closing="true"]'));
  expect(closing.length).toBeGreaterThanOrEqual(2);
  for (const line of closing) expect(line).not.toMatch(/ease-in\b/);
});
// 동작 줄이기 미디어쿼리 안의 규칙을 {선택자, 선언} 목록으로 꺼낸다(중괄호 짝 맞춤, 주석 제거).
function reducedMotionRules(css: string) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: { selectors: string[]; decls: Map<string, string> }[] = [];
  const media = /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{/g;
  for (let m = media.exec(text); m; m = media.exec(text)) {
    let depth = 1, i = media.lastIndex;
    while (depth > 0 && i < text.length) { if (text[i] === "{") depth++; else if (text[i] === "}") depth--; i++; }
    for (const [, sel, body] of text.slice(media.lastIndex, i - 1).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const decls = new Map<string, string>();
      for (const d of body.split(";")) { const at = d.indexOf(":"); if (at > 0) decls.set(d.slice(0, at).trim(), d.slice(at + 1).trim()); }
      rules.push({ selectors: sel.split(",").map(s => s.trim()), decls });
    }
  }
  return rules;
}
// 선택자 우선순위 [id, 클래스·속성·가상 클래스, 태그·가상 요소]
function specificity(selector: string): [number, number, number] {
  const pseudoElements = (selector.match(/::[\w-]+/g) ?? []).length;
  const s = selector.replace(/::[\w-]+/g, " ");
  const ids = (s.match(/#[\w-]+/g) ?? []).length;
  const classes = (s.match(/\.[\w-]+|\[[^\]]*\]|:[\w-]+/g) ?? []).length;
  const types = (s.replace(/\[[^\]]*\]|[#.:][\w-]+/g, " ").match(/[a-z][\w-]*/gi) ?? []).length + pseudoElements;
  return [ids, classes, types];
}
const higher = (a: number[], b: number[]) => a[0] !== b[0] ? a[0] > b[0] : a[1] !== b[1] ? a[1] > b[1] : a[2] > b[2];
it("L2: 동작 줄이기에서도 새로고침 진행 표시는 멈추지 않고 1.6초 주기로 돈다(전역 animation:none !important보다 우선)", () => {
  const target = ".refresh-button[aria-busy=true] svg";
  const global = reducedMotionRules(appCss).find(rule => rule.selectors.includes("*"));
  expect(global?.decls.get("animation")).toBe("none !important");
  const own = reducedMotionRules(dashboard).filter(rule => rule.selectors.includes(target));
  expect(own).toHaveLength(1);
  const animation = own[0].decls.get("animation") ?? "";
  // 단축 속성으로 이름·주기·반복을 다시 지정하고 !important로 전역 규칙과 같은 층에 선다.
  expect(animation).toMatch(/^refresh-turn 1\.6s linear infinite !important$/);
  expect(dashboard).toMatch(/@keyframes refresh-turn \{/);
  // 둘 다 !important면 선택자 우선순위가 높은 쪽이 이긴다: 전역 규칙의 모든 선택자보다 높아야 한다.
  for (const selector of global!.selectors) expect(higher(specificity(target), specificity(selector))).toBe(true);
  // 동작 줄이기 안에서 이 아이콘을 다시 멈출 수 있는 다른 !important 규칙(같거나 높은 우선순위)이 없다.
  for (const css of [appCss, ui, dashboard]) for (const rule of reducedMotionRules(css)) {
    if (rule.selectors.includes(target) || !/!important/.test(rule.decls.get("animation") ?? "")) continue;
    for (const selector of rule.selectors) {
      if (/^(\*|\*::before|\*::after)$/.test(selector) || /toast/.test(selector)) continue;
      expect(selector).not.toMatch(/refresh-button|svg/);
    }
  }
});
it("복사 단추 옆 빈 알림 칸(role=status)은 display:none 대신 시각적으로만 숨겨 화면 낭독기가 알릴 수 있게 둔다", () => {
  const rules = [...ui.matchAll(/([^{}]*\.sp-copy > :empty[^{}]*)\{([^}]*)\}/g)];
  const selectors = rules.flatMap(([, sel]) => sel.split(",").map(s => s.replace(/\/\*[\s\S]*?\*\//g, "").trim()));
  for (const place of [".sp-irow", ".incident-actions", ".issue-copy", ".issue-dock"])
    expect(selectors).toContain(place + " .sp-copy > :empty");
  for (const [, , body] of rules) {
    expect(body).not.toMatch(/display:\s*none|visibility:\s*hidden/);
    expect(body).toMatch(/position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset\(50%\);/);
  }
  // 숨김 선언은 .sp-vh와 한 규칙에만 둔다(T125: 같은 선언을 여러 번 되풀이하지 않게).
  expect(rules).toHaveLength(1);
  expect(selectors).toContain(".sp-vh");
  expect(ui.match(/clip-path: inset\(50%\); white-space: nowrap;/g)).toHaveLength(1);
});
it("로그인 카드: 첫 칸이 폼이면(설치한 앱의 이메일 코드 로그인·가입) 맨 위에 빈 구분선을 긋지 않는다(T126)", () => {
  const first = plainRules(appCss).filter(rule => rule.selectors.includes(".public .panel > form:first-child"));
  expect(first).toHaveLength(1);
  expect(first[0].decls.get("border-top")).toBe("0");
  expect(first[0].decls.get("padding-top")).toBe("0");
});
it("L6: 앱 카드 hover는 정밀 포인터에서만", () => {
  const scoped = /@media \(hover: hover\) and \(pointer: fine\) \{\s*\.app-card:hover/;
  expect(appCss).toMatch(scoped);
  expect(appCss.replace(scoped, "")).not.toMatch(/\.app-card:hover/);
});
