// V2-T11 큰 글자 줄 높이: 글자 크기가 rem인 규칙에 px 줄 높이를 쓰면 글자를 키웠을 때 줄이 겹친다.
// 실제 화면에서 잰 겹침과 고치기 전 비교는 qa/t11-large-text.mjs.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const clay = readFileSync("src/styles/clay.css", "utf8");
const tokens = readFileSync("src/styles/tokens.css", "utf8");
type Rule = { selector: string; body: string };
const rules = (css: string): Rule[] => Array.from(css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{};]+)\{([^{}]*)\}/g),
  match => ({ selector: match[1].trim(), body: match[2] }));
const value = (body: string, name: string) => Array.from(body.matchAll(new RegExp("(?:^|[;\\s])" + name + ":\\s*([^;]+)", "g"))).at(-1)?.[1].trim();
const remTokens = new Set(Array.from(tokens.matchAll(/(--sp-type-[a-z]+):\s*[\d.]+rem/g), match => match[1]));
const isRem = (size = "") => /[\d.]rem\b/.test(size) || Array.from(size.matchAll(/var\((--[\w-]+)/g)).some(match => remTokens.has(match[1]));
/** 글자 크기는 rem인데 줄 높이가 px인 규칙. font 줄임 속성의 '1rem/18px'도 잡는다. */
const fixedLines = (css: string) => rules(css).filter(({ body }) =>
  (isRem(value(body, "font-size")) && /\dpx/.test(value(body, "line-height") ?? ""))
  || /(?:rem|\))\s*\/\s*[\d.]+px/.test(value(body, "font") ?? "")).map(rule => rule.selector);

it("글자 크기가 rem인 규칙은 줄 높이를 px로 고정하지 않는다", () => {
  expect(remTokens.size).toBeGreaterThanOrEqual(6);
  expect(fixedLines(clay)).toEqual([]);
});
it("px 줄 높이가 다시 들어오면 잡는다", () => {
  expect(fixedLines(".a { font-size: var(--sp-type-caption); line-height: 18px; }")).toEqual([".a"]);
  expect(fixedLines("@media (max-width: 1px) { .b { line-height: 18px; font-size: .8125rem } }")).toEqual([".b"]);
  expect(fixedLines(".c { font: 400 1rem/18px sans-serif; }")).toEqual([".c"]);
  expect(fixedLines(".d { font-size: var(--sp-type-body); line-height: 1.5; } .e { font-size: 12px; line-height: 18px; }")).toEqual([]);
});
it.each([
  [".sp-input-label", 16, 20], [".sp-input-opt", 13, 16], [".sp-input-control.sp-input-control", 16, 24],
  [".sp-input-help", 13, 18], [".sp-cstep-name", 16, 22], [".sp-cstep-sub", 13, 18],
])("%s 줄 높이는 단위 없는 숫자이고 글자 %ipx에서 %ipx다", (name, size, line) => {
  const rule = rules(clay).find(({ selector, body }) => selector.endsWith(name) && value(body, "line-height"))!;
  const ratio = value(rule.body, "line-height")!;
  expect(ratio).toMatch(/^[\d.]+$/);
  // 브라우저는 자리를 1/64px 단위로 내림한다. 내림한 값이 고치기 전과 같아야 한다.
  expect(Math.floor(Number(ratio) * size * 64) / 64).toBe(line);
});
it("입력 칸 안 이름표와 글의 자리도 글자 크기를 따라간다", () => {
  const inside = rules(clay).filter(({ selector, body }) => /\.sp-input-(label|opt|control)\b[^,]*$/.test(selector)
    && !selector.includes("::") && (value(body, "top") || /^[\d.]+(px|rem) 0 /.test(value(body, "padding") ?? "") || /translateY/.test(body)));
  expect(inside.length).toBeGreaterThanOrEqual(5);
  for (const { body } of inside) expect([value(body, "top"), value(body, "padding"), value(body, "transform")].join(" ")).not.toMatch(/\dpx/);
});
it("여러 줄 칸에서 스크롤한 글은 이름표 자리에 그리지 않는다", () => {
  const { body } = rules(clay).find(({ selector }) => selector.endsWith("textarea.sp-input-control"))!;
  const top = value(body, "padding")!.split(" ")[0];
  expect(value(body, "clip-path")).toMatch(new RegExp("^inset\\(" + top.replace(".", "\\.") + " "));
});
