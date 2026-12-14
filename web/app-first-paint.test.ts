// T127 M1·M2: 설치한 앱의 상태 표시줄 색(theme-color)과 JS·CSS를 읽기 전 첫 그림(first-paint.css) 검사.
// 점검 표는 docs/design/app-qa-2026-12/README.md. 파일을 글자로 읽으므로 src 밖(tsconfig 범위 밖)에 둔다.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { appThemeColor, markAppMode } from "./src/app-mode";

const html = readFileSync("index.html", "utf8");
const firstPaint = readFileSync("public/first-paint.css", "utf8");
const appTheme = readFileSync("src/styles/app-theme.css", "utf8");

function page() {
  const doc = document.implementation.createHTMLDocument("t");
  const meta = doc.createElement("meta");
  meta.name = "theme-color";
  meta.content = "#261B40";
  doc.head.append(meta);
  return { root: doc.documentElement, meta };
}

describe("첫 그림과 상태 표시줄 색(T127 M1·M2)", () => {
  it("M1: 앱 모드면 theme-color를 앱 제목 줄 색(--app-top)으로 바꾸고, 브라우저 화면은 index.html 값 그대로", () => {
    const app = page();
    markAppMode(true, app.root);
    expect(app.meta.content).toBe(appThemeColor);
    expect(appTheme).toContain("--app-top: " + appThemeColor + ";");
    const web = page();
    markAppMode(false, web.root);
    expect(web.meta.content).toBe("#261B40");
    expect(html).toContain('<meta name="theme-color" content="#261B40" />');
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
    // 파일 안에서도 같은 조건으로 한 번 더 감싸고, 바탕은 앱 바탕색(--app-bg)과 같다.
    const rule = firstPaint.match(/@media \(display-mode: standalone\) \{ html \{ background: (#[0-9a-f]{6}); \} \}/);
    expect(rule).not.toBeNull();
    expect(appTheme).toContain("--app-bg: " + rule![1] + ";");
  });
});
