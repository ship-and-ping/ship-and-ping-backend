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
