// T150: T148 제안 P4(로딩 문구)·P5(위치 줄 링크 높이)의 문구·CSS 규칙 검사. 동작 검사는 src/t150-proposals.test.tsx.
import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

// P4: 로딩 안내는 '…불러오는 중이에요.' 한 가지. 화면 낭독기가 문장으로 읽는다.
it("P4: 화면 코드의 로딩 문구는 모두 '불러오는 중이에요.'로 끝난다", () => {
  const files = readdirSync("src").filter(name => name.endsWith(".tsx") && !name.includes(".test."));
  const phrases = files.flatMap(name => {
    const text = readFileSync("src/" + name, "utf8");
    // 한 줄 안의 JSX 글자나 따옴표 문자열만 본다(주석의 '불러오는 중'은 화면 문구가 아니다).
    return [...text.matchAll(/[>"]([^<>"\n]*불러오는 중[^<>"\n]*)[<"]/g)].map(([, phrase]) => name + ": " + phrase);
  });
  // 검사가 실제로 문구를 찾는지(빈 목록으로 통과하지 않게).
  expect(phrases.length).toBeGreaterThan(5);
  expect(phrases.filter(phrase => !/불러오는 중이에요\.$/.test(phrase))).toEqual([]);
});

it("P5: PC 위치 줄 링크는 24px 이상 높이를 가진다(WCAG 2.5.8)", () => {
  const ui = readFileSync("src/styles/ui.css", "utf8");
  const at = ui.indexOf(".sp-crumb a {");
  expect(at).toBeGreaterThan(-1);
  expect(ui.slice(at, ui.indexOf("}", at))).toMatch(/min-height: 24px/);
});
