import { expect, it } from "vitest";
import { failureRate } from "./monitor-data";

it("1% 미만의 실패율을 0%로 반올림하지 않는다", () => {
  expect(failureRate(23, 10000)).toBe("0.2%");
  expect(failureRate(5, 1000)).toBe("0.5%");
  expect(failureRate(3, 10000)).toBe("0.03%");
  expect(failureRate(1, 1000000)).toBe("0.01% 미만");
});

it("1% 이상은 정수, 성공이 남아 있으면 100%로 올리지 않는다", () => {
  expect(failureRate(0, 100)).toBe("0%");
  expect(failureRate(12, 100)).toBe("12%");
  expect(failureRate(999, 1000)).toBe("99%");
  expect(failureRate(10, 10)).toBe("100%");
  expect(failureRate(0, 0)).toBe("기록 없음");
});
