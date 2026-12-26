// T174 서리 유리 B4 적용 3단계 가(소개·로그인·상표): CSS 규칙 검사. 화면 동작은 src/Landing.test.tsx, src/t174-auth.test.tsx.
import { existsSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { sheepSize, sheepWidth } from "./src/sheep-size";

const landing = readFileSync("src/styles/landing.css", "utf8");
const auth = readFileSync("src/styles/auth.css", "utf8");
const ui = readFileSync("src/styles/ui.css", "utf8");
const code = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

it("소개·로그인 바탕에 보라·파랑 그라데이션 덩어리와 발광이 없다", () => {
  for (const css of [landing, auth]) {
    expect(code(css)).not.toMatch(/linear-gradient|radial-gradient|conic-gradient/);
    expect(code(css)).not.toMatch(/text-shadow|drop-shadow/);
    expect(code(css)).not.toMatch(/--scene-sky|--sp-hero-btn/);
  }
  // 바탕은 앱 안과 같은 색면 한 장
  expect(landing).toMatch(/\.lp::before, \.pub-page::before \{[^}]*position: fixed;[^}]*background: var\(--sp-field-image\), var\(--sp-bg\);/);
});

it("24px 넘는 모서리를 쓰지 않는다", () => {
  for (const css of [landing, auth]) {
    for (const [, value] of code(css).matchAll(/border-radius: (\d+)px/g)) expect(Number(value)).toBeLessThanOrEqual(24);
  }
});

it("흐림은 머리 줄과 휴대폰 아래 회원 가입 판에만 건다", () => {
  const blurred = [...code(landing).matchAll(/([^{}]+)\{[^}]*backdrop-filter: var\(--sp-glass-filter\)/g)].map(([, selector]) => selector.trim());
  expect(blurred).toEqual([".lp-header, .pub-nav", '.lp[data-mobile-signup="true"]::after']);
  expect(code(auth)).not.toMatch(/backdrop-filter/);
});

it("양 크기는 sheep-size.ts 소개 · 로그인 상수(B5 1.25배 열)", () => {
  expect([sheepSize.landingPc, sheepSize.landingPhone, sheepSize.authPc, sheepSize.authPhone]).toEqual([375, 176, 210, 64]);
  expect([sheepWidth(375), sheepWidth(176), sheepWidth(210), sheepWidth(64)]).toEqual([270, 127, 151, 46]);
  expect(landing).toMatch(/\.lp-scene > \.sheep \{ width: var\(--sheep-pc\);/);
  expect(landing).toMatch(/\.lp-scene > \.sheep \{ width: var\(--sheep-phone\); \}/);
  expect(auth).toMatch(/\.auth-intro > \.sheep \{ width: var\(--sheep-pc\);/);
  expect(auth).toMatch(/\.auth-intro > \.sheep \{ width: var\(--sheep-phone\);/);
});

it("상표 그림은 m3b 앱 아이콘과 같은 그림이고 예전 보라 워드마크는 지웠다", () => {
  expect(existsSync("src/assets/wordmark.png")).toBe(false);
  const mark = readFileSync("src/assets/mark.svg", "utf8");
  const icon = readFileSync("../docs/design/mascot-2026-12/m3b-clay-icon.svg", "utf8");
  const body = (svg: string) => svg.replace(/<!--[\s\S]*?-->|<title>.*?<\/title>| id="(background|character)"/g, "").replace(/\s+/g, " ")
    .match(/<defs>[\s\S]*<\/svg>/)![0];
  expect(body(mark)).toBe(body(icon));
  for (const file of ["src/Layout.tsx", "src/Landing.tsx"]) expect(readFileSync(file, "utf8")).not.toMatch(/wordmark/);
});

it("내 계정 표: PC 100%는 두 칸 그대로, 한 열 쌓기는 글자 크기를 따라가는 좁은 칸에서만이고 내 계정 표가 그 규칙을 받는다(T176)", () => {
  const app = code(readFileSync("src/styles/app.css", "utf8"));
  const uiCode = code(ui);
  // 기본은 이름 auto · 값 나머지 두 칸
  expect(app).toMatch(/\.sp-kv \{ display: grid; grid-template-columns: auto minmax\(0,1fr\);/);
  // 한 열로 쌓는 grid-column 1 / -1은 컨테이너 조건 안에만 있다(미디어 밖 상시 규칙이면 PC도 쌓인다)
  const stack = /\.sp-kv > d[td] \{ grid-column: 1 \/ -1;/g;
  const at = uiCode.indexOf("@container (max-width: 18em)");
  expect(at).toBeGreaterThan(-1);
  expect([...uiCode.matchAll(stack)]).toHaveLength(2);
  expect([...block(uiCode, at).matchAll(stack)]).toHaveLength(2);
  // 경계는 px가 아니라 em이라 휴대폰 글자 200%(약 576px)면 쌓이고, 보통 글자 PC(표 폭 600 이상)는 두 칸
  expect(uiCode).not.toMatch(/@container \(max-width: \d+px\)[^{]*\{[^}]*\.sp-kv/);
  // 값 칸은 쌓인 뒤에도 낱말 중간이 아니라 칸 끝에서만 끊긴다
  expect(block(uiCode, at)).toMatch(/\.sp-kv > dd \{[^}]*overflow-wrap: anywhere;/);
  // T184: 내 계정 정보는 표(sp-kv)에서 묶음 목록(is-info)으로 바뀌었다. 뜻은 같다:
  // 넓으면 이름 왼쪽·값 오른쪽 한 줄, 좁거나 글자가 크면 값이 이름 아래로 내려가고 긴 값(이메일)은 자르지 않고 칸 끝에서 끊긴다.
  const account = readFileSync("src/Account.tsx", "utf8");
  expect(account).toMatch(/className="sp-body narrow sp-flat sp-clay account-page"/);
  expect(account).toMatch(/<GroupList className="is-info">\s*<GroupRow label="로그인 이메일" value=\{email\} \/>/);
  const clay = code(readFileSync("src/styles/clay.css", "utf8"));
  expect(clay).toMatch(/\.sp-group\.is-info \.sp-row \{ flex-wrap: wrap;/);
  expect(clay).toMatch(/\.sp-group\.is-info \.sp-row-value \{[^}]*white-space: normal; overflow-wrap: anywhere;/);
});

/** 여는 괄호부터 짝이 맞는 닫는 괄호까지의 본문 */
function block(css: string, from: number) {
  let i = css.indexOf("{", from) + 1, depth = 1;
  const start = i;
  for (; i < css.length && depth; i++) depth += css[i] === "{" ? 1 : css[i] === "}" ? -1 : 0;
  return css.slice(start, i - 1);
}

it("내 계정 정보 표는 좁은 칸에서 이름과 값을 위아래로 쌓는다", () => {
  expect(ui).toMatch(/\.sp-shell \.sp-flat \.sp-kv \{ container-type: inline-size; \}/);
  expect(ui).toMatch(/@container \(max-width: 18em\) \{\s*\.sp-shell \.sp-flat \.sp-kv > dt \{ grid-column: 1 \/ -1;[^}]*\}\s*\.sp-shell \.sp-flat \.sp-kv > dd \{ grid-column: 1 \/ -1;/);
});
