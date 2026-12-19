// T148 UX·UI 점검: CSS와 화면 문구로 고친 결함의 규칙 검사. 동작 검사는 src/t148-ux-qa.test.tsx.
// 점검 표는 docs/design/qa/T148/README.md.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const shell = readFileSync("src/styles/app-shell.css", "utf8");
const ui = readFileSync("src/styles/ui.css", "utf8");
const rule = (css: string, selector: string) => {
  const at = css.indexOf(selector + " {");
  return at < 0 ? "" : css.slice(at, css.indexOf("}", at));
};

it("1: 앱 모드 '다시 불러오기' 단추는 다른 앱 단추처럼 48px 터치 영역을 가진다", () => {
  expect(rule(shell, "[data-app-mode] .ax-strip button")).toMatch(/min-height: var\(--app-touch\)/);
});
it.each([
  [shell, "[data-app-mode] .ax-live"],
  [shell, "[data-app-mode] .ax-badge"],
  [ui, ".sp-count"],
  [ui, ".sp-tabbar .sp-count"],
])("2·3: 글자가 든 알약·숫자 배지는 높이를 고정하지 않는다(200%% 글자에서 잘림) %#", (css, selector) => {
  const body = rule(css, selector);
  expect(body).not.toBe("");
  expect(body).not.toMatch(/(^|[\s;{])height:/);
  expect(body).not.toMatch(/line-height: \d+px/);
});

const landing = readFileSync("src/styles/landing.css", "utf8");
const app = readFileSync("src/styles/app.css", "utf8");
it("9: 카드 아래 단독 링크·랜딩 아래 개인정보처리방침 링크도 44px 이상 터치 영역을 가진다", () => {
  expect(rule(shell, "[data-app-mode] .ax-web :is(.panel, .ai-pending) > a")).toMatch(/min-height: var\(--app-touch\)/);
  expect(ui).toMatch(/\.sp-main \.panel > a,[^{]*\.ai-pending > a \{ display: inline-flex; align-items: center; min-height: var\(--sp-touch\)/);
  expect(rule(landing, ".lp-footer .privacy-link")).toMatch(/min-height: 44px/);
});
it("10: 이메일 알림 스위치는 카드 폭을 넘지 않고 손잡이는 줄어들지 않는다", () => {
  expect(rule(app, ".notification-switch")).toMatch(/max-width: 100%/);
  expect(rule(app, ".notification-switch span")).toMatch(/flex: none/);
});

// 화면 문구: 동사는 '붙여 넣다'(명사 '붙여넣기'는 그대로), '잠시 뒤', 가입 단추 이름은 '회원 가입' 하나, 문장 끝 마침표.
const screens = ["App", "Connect", "DeepPage", "Landing", "AuthPage", "LoginApproval", "OtpLogin", "Layout"]
  .map(name => [name, readFileSync("src/" + name + ".tsx", "utf8")] as const);
it.each(screens)("6·7·8: %s 화면 문구 표기를 맞춘다", (_, source) => {
  expect(source).not.toMatch(/붙여넣(?!기)/);
  expect(source).not.toMatch(/잠시 후/);
  expect(source).not.toMatch(/회원가입/);
  expect(source).not.toMatch(/"[^"]*다시 시도해 주세요"/);
});
