// T127 M1·M2 → T171: 설치한 앱의 상태 표시줄 색(theme-color)과 JS·CSS를 읽기 전 첫 그림(first-paint.css) 검사.
// 점검 표는 docs/design/app-qa-2026-12/README.md. 파일을 글자로 읽으므로 src 밖(tsconfig 범위 밖)에 둔다.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { markAppMode } from "./src/app-mode";

const html = readFileSync("index.html", "utf8");
const firstPaint = readFileSync("public/first-paint.css", "utf8");
const tokens = readFileSync("src/styles/tokens.css", "utf8");
const appTheme = readFileSync("src/styles/app-theme.css", "utf8");

function page() {
  const doc = document.implementation.createHTMLDocument("t");
  const meta = doc.createElement("meta");
  meta.name = "theme-color";
  meta.content = "#EFEEEB";
  doc.head.append(meta);
  return { root: doc.documentElement, meta };
}

describe("첫 그림과 상태 표시줄 색(T127 M1·M2, T171 B4)", () => {
  it("M1: 상태 표시줄 색은 B4 바탕(밝은 #EFEEEB, 어두운 #121417) 두 개이고, 앱 모드도 덮어쓰지 않는다", () => {
    expect(html).toContain('<meta name="theme-color" content="#EFEEEB" media="(prefers-color-scheme: light)" />');
    expect(html).toContain('<meta name="theme-color" content="#121417" media="(prefers-color-scheme: dark)" />');
    expect(tokens).toContain("--sp-bg: #EFEEEB;");
    expect(tokens).toContain("--sp-bg: #121417;");
    const app = page();
    markAppMode(true, app.root);
    expect(app.meta.content).toBe("#EFEEEB");
  });
  it("M1: theme-color 태그가 없어도 오류 없이 data-app-mode만 붙인다", () => {
    const root = document.implementation.createHTMLDocument("t").documentElement;
    expect(() => markAppMode(true, root)).not.toThrow();
    expect(root.hasAttribute("data-app-mode")).toBe(true);
  });
  it("M2: first-paint.css는 설치한 앱(display-mode: standalone)에서만 읽어 웹 첫 그림을 막지 않는다", () => {
    // <link media>가 맞지 않으면 브라우저는 그 CSS를 기다리지 않고 먼저 그린다(브라우저 탭).
    expect(html).toContain('<link rel="stylesheet" href="/first-paint.css" media="(display-mode: standalone)" />');
    expect(html.match(/first-paint\.css/g)).toHaveLength(1);
    // 파일 안에서도 같은 조건으로 한 번 더 감싸고, 바탕은 앱 바탕색(--app-bg = --sp-bg)과 같다.
    expect(appTheme).toContain("--app-bg: var(--sp-bg);");
    expect(firstPaint).toContain("@media (display-mode: standalone) { html { background: #efeeeb; } }");
    expect(firstPaint).toContain("@media (display-mode: standalone) and (prefers-color-scheme: dark) { html { background: #121417; } }");
  });
  it("V2-T8: 브라우저 탭의 첫 그림은 그대로다. root 안 시작 화면은 hidden이고 그것을 보이게 하는 규칙은 설치한 앱 조건 안에만 있다", () => {
    const doc = new DOMParser().parseFromString(html, "text/html");
    const root = doc.getElementById("root")!;
    expect([...root.children].map(el => el.id)).toEqual(["launch"]);
    expect(root.firstElementChild!.hasAttribute("hidden")).toBe(true);
    // first-paint.css 밖(번들 CSS)에는 시작 화면 규칙이 없다
    const bundled = Object.values(import.meta.glob<string>("./src/styles/*.css", { query: "?raw", import: "default", eager: true })).join("\n");
    expect(bundled).not.toMatch(/\.launch\b|\.lc-/);
    expect(firstPaint).toContain("@media (display-mode: standalone) { .launch { display: grid; } }");
  });
});
