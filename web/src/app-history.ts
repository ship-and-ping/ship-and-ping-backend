/**
 * 앱 모드 기록 자리(T123·T125). 화면 부품(AppMode.tsx)과 시험이 같은 값을 읽도록 따로 둔다(T126).
 */

/** 브라우저 기록에서 지금 위치(react-router가 history.state.idx에 남긴다). */
export const historyIdx = () => (window.history.state as { idx?: number } | null)?.idx ?? 0;

/**
 * 홈(알림 탭)이 놓인 기록 위치. 알림 탭을 누르면 새 홈을 쌓지 않고 이 자리로 돌아간다.
 * 회원이 바뀌거나 로그아웃하면 AppBadgeProvider가 비운다(지난 로그인의 기록 자리로 돌아가지 않게, T125).
 * 새로고침하면 모듈이 다시 읽혀 저절로 비고, 홈을 다시 열 때 그 자리로 채운다.
 */
let homeIdx: number | undefined;
export const homeSpot = () => homeIdx;
export function rememberHome(idx = historyIdx()) { homeIdx = idx; }
export function forgetHome() { homeIdx = undefined; }
