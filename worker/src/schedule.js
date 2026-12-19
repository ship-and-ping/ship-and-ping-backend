import { INVESTIGATE_CRON } from "./investigate/index.js";

/**
 * T145: Cron 식 하나를 어느 쪽이 맡는지 정한다. entry.js의 scheduled가 이 함수 하나로 나눈다.
 * "investigate"면 JS 실행기(runInvestigation), "rust"면 Rust(src/cron.rs). Rust는 모르는 식을 아무것도 하지 않고 끝낸다.
 * 문자열을 그대로 비교한다. Cloudflare는 controller.cron에 설정한 식을 그대로 넘기고, 같은 매분인
 * "* * * * *"(판정)과 "*\/1 * * * *"(실행기)를 별도 트리거로 각각 실행한다(2026-12-17 운영 확인).
 */
export function scheduleTarget(cron) {
  return cron === INVESTIGATE_CRON ? "investigate" : "rust";
}
