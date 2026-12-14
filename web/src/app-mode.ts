/**
 * 앱 모드 판정(T123). 안드로이드 앱(TWA)과 설치형 PWA에서만 앱 전용 화면(시안 A)을 보인다.
 * 판정은 이 파일 한 곳에서만 한다. 다른 곳은 appMode()나 App의 appMode 값만 읽는다.
 *
 * - 주 신호: `display-mode: standalone`(TWA·설치형 PWA 둘 다 참, README 10절 4번 추천).
 * - 보조 신호: TWA가 첫 화면을 열 때 남기는 referrer `android-app://com.shipandping.app`.
 *   sessionStorage에만 남긴다. localStorage는 같은 기기 Chrome과 저장소를 같이 써서 브라우저 화면에 새어 나간다.
 */
export const twaReferrer = "android-app://com.shipandping.app";
const rememberKey = "ship-ping-app-mode";
const referrerPattern = /^android-app:\/\/com\.shipandping\.app\/?$/;

type ModeWindow = Pick<Window, "matchMedia" | "sessionStorage"> & { document: Pick<Document, "referrer">; navigator?: Navigator };

/** 홈 화면에 설치해 연 화면인지: display-mode: standalone, 또는 iOS Safari의 navigator.standalone. 쉽앤핑 전체가 이 함수 하나만 쓴다. */
export function isStandalone(win: Pick<Window, "matchMedia"> & { navigator?: Navigator } = window): boolean {
  return (win.navigator as (Navigator & { standalone?: boolean }) | undefined)?.standalone === true ||
    Boolean(win.matchMedia?.("(display-mode: standalone)").matches);
}

export function detectAppMode(win: ModeWindow = window): boolean {
  let remembered = false;
  try {
    if (referrerPattern.test(win.document.referrer)) win.sessionStorage.setItem(rememberKey, "1");
    remembered = win.sessionStorage.getItem(rememberKey) === "1";
  } catch {
    /* 저장소를 못 쓰면 display-mode만 본다. */
  }
  return remembered || isStandalone(win);
}

let cached: boolean | undefined;
/** 한 번 판정한 값을 계속 쓴다. 화면 도중에 틀이 바뀌지 않게 한다. */
export function appMode() {
  cached ??= detectAppMode();
  return cached;
}

/** 첫 렌더 전에 <html data-app-mode>를 붙여 앱 전용 CSS(app-theme.css)가 첫 그림부터 적용되게 한다. */
export function markAppMode(on = appMode(), root: HTMLElement = document.documentElement) {
  if (on) root.setAttribute("data-app-mode", "");
  else root.removeAttribute("data-app-mode");
  // 설치형 PWA의 상태 표시줄 색을 앱 제목 줄(밤하늘 맨 위)과 맞춘다. 브라우저 화면은 index.html 값 그대로(T127 M1).
  // TWA의 상태 표시줄은 android/ colors.xml이 정해 다음 플레이 업로드에서 바꾼다.
  const meta = root.ownerDocument.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (on && meta) meta.content = appThemeColor;
}
/** 앱 모드 제목 줄 색(app-theme.css --app-top). */
export const appThemeColor = "#070f22";

/** 복사 성공 때만 10ms 진동(README 10절 7번). 진동을 못 쓰거나 동작 줄이기면 하지 않는다. */
export function copyFeedback(win: Pick<Window, "matchMedia" | "navigator"> = window) {
  if (win.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  if (typeof win.navigator.vibrate === "function") win.navigator.vibrate(10);
}
