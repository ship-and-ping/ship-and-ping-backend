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

it("내 계정 정보 표는 좁은 칸에서 이름과 값을 위아래로 쌓는다", () => {
  expect(ui).toMatch(/\.sp-shell \.sp-flat \.sp-kv \{ container-type: inline-size; \}/);
  expect(ui).toMatch(/@container \(max-width: 18em\) \{\s*\.sp-shell \.sp-flat \.sp-kv > dt \{ grid-column: 1 \/ -1;[^}]*\}\s*\.sp-shell \.sp-flat \.sp-kv > dd \{ grid-column: 1 \/ -1;/);
});
