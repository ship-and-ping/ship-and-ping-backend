// T120 2단계 웹 디자인 QA: CSS로만 고친 항목(M2·M9·L1·L2·L6, 휴대폰 순서)의 규칙 검사.
// 점검 표는 docs/design/qa-2026-12/README.md 3장. 동작 검사는 src/design-qa.test.tsx.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const ui = readFileSync("src/styles/ui.css", "utf8");
const appCss = readFileSync("src/styles/app.css", "utf8");
const dashboard = readFileSync("src/styles/dashboard.css", "utf8");

it("M2: 표 안 문제 기능은 이름을 빨갛게 하지 않고 상태 배지는 바탕 없이 아이콘 + 글자로 둔다", () => {
  const rule = ui.match(/\.sp-table tr\.is-bad th a \{([^}]*)\}/)?.[1] ?? "";
  expect(rule).not.toMatch(/color/);
  expect(ui).toMatch(/\.sp-feature-table \.sp-pill \{ padding-inline: 0; background: none; \}/);
});
it("M9: 사용 흐름의 기능 고르기는 폭이 20rem을 넘지 않는다", () => {
  expect(ui).toMatch(/\.sp-shell \.metrics-board \.board-heading select \{ max-width: min\(100%, 20rem\); \}/);
  expect(ui).not.toMatch(/board-heading select \{[^}]*max-width: 100%;/);
});
it("H1·H3: 휴대폰에서 숫자 카드는 열린 문제 아래로, 문제 상세의 진한 복사 단추는 아래 고정 단추 하나만", () => {
  const phone = ui.slice(ui.indexOf("@media (max-width: 1023px)"));
  expect(phone).toMatch(/\.status-overview > \.sp-kpis \{ order: 1; \}/);
  expect(phone).toMatch(/\.sp-main:has\(\.issue-dock\) \.issue-copy \{ display: none; \}/);
});
it("L1: 토스트 닫힘은 ease-in을 쓰지 않는다", () => {
  const closing = appCss.split("\n").filter(line => line.includes('.toast[data-closing="true"]'));
  expect(closing.length).toBeGreaterThanOrEqual(2);
  for (const line of closing) expect(line).not.toMatch(/ease-in\b/);
});
it("L2: 동작 줄이기에서도 새로고침 진행 표시는 멈추지 않고 1.6초 주기로 돈다", () => {
  const reduced = dashboard.slice(dashboard.indexOf("@media (prefers-reduced-motion:reduce)"));
  expect(reduced).toMatch(/\.refresh-button\[aria-busy=true\] svg \{ animation-duration:1\.6s; \}/);
  expect(reduced).not.toMatch(/\.refresh-button\[aria-busy=true\] svg \{ animation:none; \}/);
});
it("L6: 앱 카드 hover는 정밀 포인터에서만", () => {
  const scoped = /@media \(hover: hover\) and \(pointer: fine\) \{\s*\.app-card:hover/;
  expect(appCss).toMatch(scoped);
  expect(appCss.replace(scoped, "")).not.toMatch(/\.app-card:hover/);
});
