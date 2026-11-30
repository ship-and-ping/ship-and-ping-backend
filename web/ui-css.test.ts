import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const css = readFileSync("src/styles/ui.css", "utf8");
const tokens = readFileSync("src/styles/tokens.css", "utf8");

it("회원 화면 스타일은 정해 둔 글자 단계만 쓴다", () => {
  const steps = ["page", "card", "body", "sub", "caption", "num"];
  for (const step of steps) expect(tokens).toContain("--sp-type-" + step + ":");
  const sizes = Array.from(css.matchAll(/font-size:\s*([^;}]+)/g), match => match[1].trim());
  expect(sizes.length).toBeGreaterThan(20);
  expect(sizes.filter(size => !/^var\(--sp-type-(page|card|body|sub|caption|num)\)$/.test(size))).toEqual([]);
  // font 줄임 속성으로 크기를 몰래 정하지 않는다.
  expect(css).not.toMatch(/[\s;{]font:\s/);
});
it("긴 선택 상자와 그래프가 카드를 화면 밖으로 밀어내지 못하게 한다", () => {
  expect(css).toMatch(/\.sp-card > \*[^{]*{ min-width: 0; }/);
  expect(css).toMatch(/\.sp-shell select { min-width: 0; max-width: 100%;/);
  expect(css).toMatch(/\.flow-coordinates { min-width: 0; max-width: 100%; }/);
});
it("숫자 열은 오른쪽 정렬과 같은 자릿수 폭을 쓴다", () => {
  expect(css).toMatch(/\.sp-num\s*{[^}]*font-variant-numeric:\s*tabular-nums/);
  expect(css).toMatch(/\.sp-r\s*{[^}]*text-align:\s*end/);
  expect(css).toMatch(/max-width:\s*var\(--sp-measure\)/);
});
