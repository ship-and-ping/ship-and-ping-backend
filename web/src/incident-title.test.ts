import { expect, it } from "vitest";
import { title } from "./incident-view";
import type { Feature, Incident } from "./monitor-data";

const feature = (name: string) => ({ name }) as Feature;
const slow = { kind: "slow", metric_at_open: null } as unknown as Incident;

it.each([
  ["장소 목록 보기", "장소 목록 보기가 느려졌어요"],
  ["북마크 목록 보기", "북마크 목록 보기가 느려졌어요"],
  ["북마크", "북마크가 느려졌어요"],
  ["로그인", "로그인이 느려졌어요"],
  ["결제 API", "결제 API가 느려졌어요"],
])("느림 문제 제목은 이름 받침에 맞는 조사를 붙인다: %s", (name, expected) => {
  expect(title(feature(name), slow)).toBe(expected);
});

it("이름이 없으면 '기능이'로 쓴다", () => {
  expect(title(undefined, slow)).toBe("기능이 느려졌어요");
});

const surge = (metric: Record<string, unknown>) =>
  ({ kind: "failure", metric_at_open: { failure_rule: "client_error_surge", ...metric } }) as unknown as Incident;

it.each([
  [{ client_error_basis: "usual", http_status: 404 }, "할 일 목록에서 평소보다 404가 크게 늘었어요"],
  [{ client_error_basis: "usual", http_status: null }, "할 일 목록에서 평소보다 4xx가 크게 늘었어요"],
  [{ client_error_basis: "no_baseline", http_status: 404 }, "할 일 목록에서 404가 쏟아지고 있어요"],
  [{ client_error_basis: "no_baseline" }, "할 일 목록에서 4xx가 쏟아지고 있어요"],
])("4xx 급증 제목은 평소 기록 여부에 맞춘다: %o", (metric, expected) => {
  expect(title(feature("할 일 목록"), surge(metric))).toBe(expected);
});
