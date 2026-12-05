import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { checkPrivacy, privacyPlaceholders } from "./privacy";

// T101: 플레이 등록용 개인정보처리방침. public/privacy.html은 Vite가 dist/privacy.html로 그대로 복사하고,
// Cloudflare Pages는 /privacy 요청을 확장자 없는 주소 매칭으로 이 파일에 잇는다. 이 매칭이 _redirects의 SPA 대체 규칙보다
// 먼저인지는 공식 문서로 확정하지 못해 배포 직후 /privacy 응답으로 확인한다. 아니면 _redirects 맨 위에 규칙을 더하고 아래 테스트도 고친다.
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

it("국외 이전 표는 업체마다 회사 소재 국가와 개인정보 문의처를 적는다(개인정보 보호법 제30조·제28조의8)", () => {
  const rows = [...doc.querySelectorAll("#outsourcing tbody tr")].map(tr => [...tr.querySelectorAll("td")].map(td => td.textContent!.trim()));
  expect(rows.map(r => r.slice(0, 2))).toEqual([
    ["Supabase Pte. Ltd.(싱가포르)데이터 보관 위치: 일본 도쿄", "privacy@supabase.com"],
    ["Cloudflare, Inc.(미국)전 세계 데이터센터에서 처리", "privacyquestions@cloudflare.com"],
    ["메일 발송(Gmail): Google LLC(미국)", "support.google.com/policies/contact/general_privacy_form"],
    ["브라우저 알림 서비스: Google LLC(미국)", "support.google.com/policies/contact/general_privacy_form"],
    ["브라우저 알림 서비스: Apple Inc.(미국)", "www.apple.com/legal/privacy/contact"],
    ["브라우저 알림 서비스: Mozilla Corporation(미국)", "compliance@mozilla.com"],
    ["브라우저 알림 서비스: Microsoft Corporation(미국)", "aka.ms/privacyresponse"],
  ]);
  for (const row of rows) expect(row).toHaveLength(5);
  // 2026-12-05부터 가입·알림 메일 모두 Gmail SMTP로 나간다(T103). Resend로는 회원 메일을 보내지 않는다.
  expect(text).not.toContain("Resend");
  expect(rows[2][2]).toBe("가입 확인·비밀번호 재설정·로그인 코드·설치 안내·알림 메일 발송");
  // 확인하지 못한 업체 보관 정책을 "저장하지 않음"으로 단정하지 않는다.
  expect(text).not.toContain("저장하지 않고 처리만 함");
});

it("실제로 저장하는 로그인 정보(세션 IP·User-Agent, IP·이메일 해시)와 정제된 낱건 보관을 숨기지 않는다", () => {
  for (const fact of ["접속 IP 주소와 브라우저 정보(User-Agent)", "접속 IP 주소와 이메일 주소를 각각 한 방향으로 변환한 값(해시)",
    "로그인 시도 횟수 기록(IP·이메일 해시)", "정제한 낱건 일부", "가린 실패 문구", "늦어도 하루 안에"]) {
    expect(text).toContain(fact);
  }
  expect(text).not.toContain("요약으로만 저장");
  expect(text).not.toContain("로그인 관련 기록도 계정과 함께 지워집니다");
});

it("자리표시자가 남은 문서는 Pages 빌드(배포)가 막는다", () => {
  expect(() => checkPrivacy('<li>문의 이메일: <span data-fill="operator-email">[문의 이메일]</span></li>')).toThrow(/placeholders/);
  expect(() => checkPrivacy("<li>보호책임자: [운영자 이름]</li>")).toThrow(/\[운영자 이름\]/);
  expect(() => checkPrivacy("<li>문의 이메일: owner@example.com</li>")).not.toThrow();
  expect(privacyPlaceholders(html)).toEqual([]);
  expect(text).toContain("문의 이메일: shipandping.app@gmail.com");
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
