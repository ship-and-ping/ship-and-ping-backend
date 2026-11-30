import { describe, expect, it } from "vitest";
import { josa } from "./josa";

describe("josa", () => {
  it.each([
    ["장소 목록 보기", "이/가", "장소 목록 보기가"],
    ["북마크", "이/가", "북마크가"],
    ["로그인", "이/가", "로그인이"],
    ["신청", "을/를", "신청을"],
    ["여행 목록 보기", "은/는", "여행 목록 보기는"],
    ["결제", "과/와", "결제와"],
    ["주문", "과/와", "주문과"],
  ] as const)("한글 끝 글자의 받침을 본다: %s + %s", (word, pair, expected) => {
    expect(josa(word, pair)).toBe(expected);
  });

  it("ㄹ 받침 뒤에는 '으로'가 아니라 '로'를 붙인다", () => {
    expect(josa("파일", "으로/로")).toBe("파일로");
    expect(josa("서버", "으로/로")).toBe("서버로");
    expect(josa("버튼", "으로/로")).toBe("버튼으로");
  });

  it("영문 약어는 글자를 읽는 소리로 판단한다", () => {
    expect(josa("API", "이/가")).toBe("API가");
    expect(josa("결제 API", "을/를")).toBe("결제 API를");
    expect(josa("HTML", "이/가")).toBe("HTML이");
    expect(josa("URL", "으로/로")).toBe("URL로");
    expect(josa("PDF 만들기", "이/가")).toBe("PDF 만들기가");
  });

  it("영문 소문자 끝은 확실한 경우만 고르고 나머지는 둘 다 적는다", () => {
    expect(josa("login", "이/가")).toBe("login이");
    expect(josa("setting", "이/가")).toBe("setting이");
    expect(josa("signup menu", "이/가")).toBe("signup menu가");
    expect(josa("checkout", "이/가")).toBe("checkout이(가)");
  });

  it.each(["home", "time", "type", "phone", "online", "iPhone", "profile", "mobile", "google", "signup page"])(
    "e로 끝나는 영문 단어는 묵음인지 알 수 없어 둘 다 적는다: %s",
    (word) => {
      expect(josa(word, "이/가")).toBe(word + "이(가)");
      expect(josa(word, "으로/로")).toBe(word + "(으)로");
    },
  );

  it("숫자 끝은 한국어로 읽는 소리를 따른다", () => {
    expect(josa("단계 2", "이/가")).toBe("단계 2가");
    expect(josa("단계 3", "이/가")).toBe("단계 3이");
    expect(josa("버전 7", "으로/로")).toBe("버전 7로");
    expect(josa("10", "이/가")).toBe("10이");
    expect(josa("1000", "이/가")).toBe("1000이");
    expect(josa("0", "을/를")).toBe("0을");
  });

  it("괄호·따옴표 같은 끝 기호는 건너뛰고, 판단할 글자가 없으면 둘 다 적는다", () => {
    expect(josa("목록 (새)", "이/가")).toBe("목록 (새)가");
    expect(josa("'장바구니'", "을/를")).toBe("'장바구니'를");
    expect(josa("…", "이/가")).toBe("…이(가)");
    expect(josa("…", "으로/로")).toBe("…(으)로");
  });
});
