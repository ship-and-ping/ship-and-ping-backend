import { describe, expect, it } from "vitest";
import { slowFloorMs, slowHealthyBound } from "./incident-view";

// T135: same rule as private.slow_floor_ms (supabase/tests/slow_floor.sql).
describe("느림 기준 least(평소 중앙값 + 500ms, greatest(200ms, 평소 중앙값의 10배))", () => {
  it.each([
    [5, 200],
    [20, 200],
    [20.01, 201],
    [50, 500],
    [56, 556],
    [100, 600],
    [200, 700],
    [1000, 1500],
  ])("평소 %sms면 %sms부터 느림", (usual, floor) => {
    expect(slowFloorMs(usual)).toBe(floor);
  });

  it("해결 상한은 여는 기준보다 1ms 아래이고 기능 상한을 넘지 않는다", () => {
    expect(slowHealthyBound(5000, 8, 5)).toBe(199);
    expect(slowHealthyBound(5000, 150, 100)).toBe(599);
    expect(slowHealthyBound(500, 150, 100)).toBe(500);
    expect(slowHealthyBound(5000, 1500, 100)).toBe(1500);
  });

  it("평소 범위가 없거나 절대 규칙이면 기능 상한만 본다", () => {
    expect(slowHealthyBound(5000, Infinity, Infinity)).toBe(5000);
    expect(slowHealthyBound(3000, 8, 5, "absolute")).toBe(3000);
  });
});
