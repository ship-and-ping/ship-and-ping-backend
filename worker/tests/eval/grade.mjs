// T162 채점 자리(시험 먼저 단계의 빈 구현). 다음 커밋에서 채운다.
export const STATUS = Object.freeze({ hit: "hit", partial: "partial", miss: "miss" });
export function grade() {
  return { status: STATUS.miss, kind_ok: false, location_ok: false, red_flags: [], why: "" };
}
export function summarize() {
  return {};
}
