import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

// T101: 플레이 등록용 개인정보처리방침. public/privacy.html은 Vite가 dist/privacy.html로 그대로 복사하고,
// Cloudflare Pages는 /privacy 요청에 이 파일을 내준다(정적 파일이 _redirects의 SPA 대체 규칙보다 먼저다).
// 경로는 web/ 기준이다(sw.test.ts와 같음).
const html = readFileSync("public/privacy.html", "utf8");
const doc = new DOMParser().parseFromString(html, "text/html");
const text = doc.body.textContent!.replace(/\s+/g, " ");

it("자바스크립트 없이 본문을 읽을 수 있는 정적 문서이고 CSP(script·style 'self')를 지킨다", () => {
  expect(doc.title).toBe("개인정보처리방침 · 쉽앤핑");
  expect(doc.documentElement.lang).toBe("ko");
  expect(doc.querySelectorAll("script")).toHaveLength(0);
  expect(doc.querySelectorAll("style, [style]")).toHaveLength(0);
  expect(html).not.toMatch(/\son[a-z]+=/i);
  const sheets = [...doc.querySelectorAll<HTMLLinkElement>("link[rel=stylesheet]")].map(l => l.getAttribute("href"));
  expect(sheets).toEqual(["/privacy.css"]);
  readFileSync("public/privacy.css", "utf8");
});

it("개인정보 보호법 기준 항목을 모두 담고 시행일은 2026-12-05다", () => {
  const headings = [...doc.querySelectorAll("h2")].map(h => h.textContent);
  for (const part of ["처리 목적", "처리하는 항목", "보유 기간", "제3자 제공", "처리 위탁과 국외 이전", "파기", "이용자의 권리",
    "쿠키", "안전성 확보 조치", "개인정보 보호책임자", "시행일"]) {
    expect(headings.some(h => h?.includes(part)), part).toBe(true);
  }
  expect(text).toContain("시행일: 2026년 12월 5일");
  expect(text).toContain("개인정보 보호책임자: 쉽앤핑 운영자");
  expect(text).not.toContain("[운영자 이름]");
  for (const id of [...doc.querySelectorAll("nav a")].map(a => a.getAttribute("href")!.slice(1))) {
    expect(doc.getElementById(id), id).not.toBeNull();
  }
});

it("보유 기간과 받지 않는 항목은 코드(cleanup_daily·기능명세서 4.2)와 같다", () => {
  for (const fact of ["7일 뒤 시간별 요약으로 합침", "30일 뒤 하루 요약으로 합침", "1년", "24시간", "분 단위 7일, 시간 단위 30일",
    "발급 후 90일 만료", "요청·응답 본문", "쿼리 문자열", "일본 도쿄", "com.shipandping.app"]) {
    expect(text).toContain(fact);
  }
});

it("Pages 대체 규칙은 /privacy를 따로 가로채지 않는다", () => {
  const rules = readFileSync("public/_redirects", "utf8").trim().split("\n");
  expect(rules).toEqual(["/* /index.html 200"]);
});

it("소개·로그인·내 계정 화면에서 문서로 바로 이동한다(SPA 라우터를 거치지 않는 a 링크)", () => {
  for (const file of ["src/Landing.tsx", "src/AuthPage.tsx", "src/Account.tsx"]) {
    expect(readFileSync(file, "utf8"), file).toContain('<a className="privacy-link" href="/privacy">개인정보처리방침</a>');
  }
});
