// T123 앱 모드(시안 A) 캡처: 너비 390·360 × 밝은·어두운. 가짜 Supabase(qa/fixtures.mjs)만 쓴다.
// 앱 모드는 실제 판정 경로 그대로 켠다: TWA referrer가 남기는 sessionStorage 값(web/src/app-mode.ts).
// 실행: web/에서 node qa/app-mode-shots.mjs  → docs/design/app-2026-12-v2/after/*.png
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { createServer } from "vite";
import { mockPage, now } from "./fixtures.mjs";

const dir = resolve("../docs/design/app-2026-12-v2/after");
await mkdir(dir, { recursive: true });
// 준비 선택자는 그 장면에만 있는 요소다. 다른 장면(예: 문제가 있어야 할 홈이 "다 괜찮아요")이 그려지면 기다리다 실패한다.
const scenes = [
  ["home-problem", "홈 · 열린 문제", "/apps", "failure", "#ax-open-list"],
  ["home-ok", "홈 · 다 괜찮아요", "/apps", "normal", ".ax-ok"],
  ["home-empty", "홈 · 앱 없음", "/apps", "empty", ".ax-empty:not([role=alert]) a[href='/apps/new']"],
  ["home-loading", "홈 · 로딩", "/apps", "loading", ".ax-skel"],
  ["home-error", "홈 · 오류", "/apps", "error", ".ax-empty[role=alert]"],
  ["issue-failure", "문제 상세 · 실패", "/apps/demo/issues/example", "failure", ".ax-cmp dt:text-is('실패')"],
  ["issue-slow", "문제 상세 · 느림", "/apps/demo/issues/example", "slow", ".ax-cmp dt:text-is('평소')"],
  ["issue-resolved", "문제 상세 · 해결", "/apps/demo/issues/example", "resolved", ".ax-dhead .ax-live.ok"],
  ["overview", "앱 개요", "/apps/demo", "failure", ".ax-list[aria-label='열린 문제']"],
  ["overview-waiting", "앱 개요 · 기록 없음", "/apps/demo", "waiting", "a.ax-btn[href='/apps/demo/connect']"],
  ["mine", "내 앱 탭", "/apps/mine", "normal", ".ax-list[aria-label='등록한 앱']"],
  ["settings", "설정 탭", "/apps/settings", "normal", ".ax-logout"],
  ["features", "기능(웹 부품, 앱 틀)", "/apps/demo/features", "normal", ".ax-web h1"],
  // T126: 고정 경로(앱 ID로 잡히던 곳), 더 보기 시트·닫기 확인, 신호 끊김 문장, 스크롤한 제목 줄 경계, 설치한 앱의 로그인 카드
  ["notifications", "알림 설정(웹 부품, 앱 틀)", "/apps/notifications", "normal", ".ax-web h1"],
  ["register", "앱 등록(웹 부품, 앱 틀)", "/apps/new", "normal", ".ax-web #app-name"],
  ["issue-more", "문제 상세 · 더 보기 시트", "/apps/demo/issues/example", "failure", ".ax-sheet[role=dialog]",
    ["click button[aria-label='더 보기']"]],
  ["issue-dismiss-ask", "문제 상세 · 닫기 확인", "/apps/demo/issues/example", "failure", ".ax-sheet[role=alertdialog]",
    ["click button[aria-label='더 보기']", "click .ax-sheet button:has-text('문제 아님으로 닫기')"]],
  // 신호 끊김 상세는 AI 보고서·비교 칸이 없어 844px보다 짧다. 요청문 미리 보기를 펼쳐 길게 한 뒤 '해결까지'로 스크롤한다.
  ["issue-silent", "문제 상세 · 신호 끊김(해결까지, 스크롤)", "/apps/demo/issues/example", "silent", ".ax-top.is-scrolled",
    ["click .ax-card summary", "scroll #ax-steps-title"]],
  ["login", "로그인(설치한 앱)", "/login", "login", ".otp-login"],
  // T127: 문제 상세 아래쪽(원인 → 해결까지 → 미리 보기 줄)을 한 장에 보려고 전체 길이로도 찍는다.
  ["issue-failure-full", "문제 상세 · 실패(전체 길이)", "/apps/demo/issues/example", "failure", ".ax-checked", [], true],
  ["issue-resolved-full", "문제 상세 · 해결(전체 길이)", "/apps/demo/issues/example", "resolved", ".ax-actbar a.ax-btn", [], true],
  // T127 break-ui: 공백 없는 40자 앱 이름, 긴 기능 이름, 다섯·여섯 자리 건수
  ["home-long", "홈 · 긴 앱 이름·큰 숫자", "/apps", "long", "#ax-open-list"],
  ["issue-long", "문제 상세 · 긴 이름·큰 숫자(전체 길이)", "/apps/demo/issues/example", "long", ".ax-cmp", [], true],
  ["features-long", "기능 · 긴 기능 이름·큰 숫자(웹 부품, 앱 틀)", "/apps/demo/features", "long", ".ax-web h1"],
  // T128: 당겨서 새로고침 표시(끄는 중 48px, 전에는 제목 줄에 가려 안 보임), 문제 목록 거르기 단추 한 줄 + 해결 시각
  ["home-pull", "홈 · 당겨서 새로고침(끄는 중)", "/apps", "failure", ".ax-ptr", ["pull 48 #ax-open-list"]],
  ["issues-resolved", "문제 목록 · 해결됨(해결 시각, 거르기 한 줄)", "/apps/demo/issues", "resolved", ".sp-chip[aria-pressed='true']:has-text('해결됨')",
    ["click .sp-chip:has-text('해결됨')"]],
];
const profiles = [[390, "light"], [390, "dark"], [360, "light"], [360, "dark"]];
const server = await createServer({ server: { host: "127.0.0.1", port: 4181, strictPort: true, hmr: false },
  define: { "import.meta.env.VITE_SUPABASE_URL": JSON.stringify("https://example.supabase.co"),
    "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY": JSON.stringify("sb_publishable_qa_local_only"),
    "import.meta.env.VITE_INGEST_URL": JSON.stringify("https://ingest.ship-and-ping.invalid") } });
let browser;
const made = [];
try {
  await server.listen();
  browser = await chromium.launch({ channel: "chrome" }).catch(() => chromium.launch());
  const origin = "http://127.0.0.1:4181";
  for (const [width, colorScheme] of profiles) {
    for (const [name, title, path, state, ready, steps = [], full = false] of scenes) {
      const page = await browser.newPage({ viewport: { width, height: 844 }, deviceScaleFactor: 2, colorScheme, hasTouch: true, isMobile: true,
        reducedMotion: "reduce", locale: "ko-KR", timezoneId: "Asia/Seoul", serviceWorkers: "block" });
      try {
        await page.clock.setFixedTime(new Date(now));
        await page.addInitScript(() => sessionStorage.setItem("ship-ping-app-mode", "1"));
        // 로그인 장면: 로그아웃 상태 + 설치한 앱(display-mode: standalone)이라 이메일 코드 로그인이 카드 첫 칸에 온다.
        if (state === "login") await page.addInitScript(() => {
          const original = window.matchMedia.bind(window);
          window.matchMedia = query => query.includes("display-mode: standalone")
            ? { matches: true, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false }
            : original(query);
        });
        await mockPage(page, state === "login" ? "normal" : state, state !== "login", origin);
        await page.goto(origin + path, { waitUntil: "domcontentloaded" });
        for (const step of steps) {
          const [verb, ...rest] = step.split(" ");
          // pull N 선택자: 선택자가 보이면 맨 위에서 손가락을 N px 끌어내린 채(놓지 않고) 찍는다. usePull은 window의 터치 이벤트를 듣는다(T128).
          const pull = verb === "pull" ? Number(rest.shift()) : 0;
          const target = page.locator(rest.join(" ")).first();
          await target.waitFor({ timeout: 12000 });
          if (verb === "pull") await page.evaluate(dy => {
            const touch = y => new Touch({ identifier: 1, target: document.body, clientX: 180, clientY: y });
            window.dispatchEvent(new TouchEvent("touchstart", { touches: [touch(200)] }));
            window.dispatchEvent(new TouchEvent("touchmove", { touches: [touch(210)] }));
            window.dispatchEvent(new TouchEvent("touchmove", { touches: [touch(200 + dy)] }));
          }, pull);
          else if (verb === "click") await target.click();
          else {
            // 앱 모드 본문은 문서(window)가 스크롤한다(.ax는 스크롤 상자가 아님). 내용이 짧아 스크롤이 안 되면 기다리지 않고 까닭을 알린다.
            // 대상을 제목 줄 바로 아래(맨 위)로 올린다. 가운데 맞춤은 대상이 이미 화면 위쪽에 있으면 스크롤이 일어나지 않는다(T127: 원인 카드가 짧아짐).
            const scrolled = await target.evaluate(el => {
              el.scrollIntoView({ block: "start" });
              window.scrollBy(0, -88);
              return window.scrollY;
            });
            if (!(scrolled > 0)) throw Error("스크롤할 만큼 내용이 길지 않아요: " + name + " (" + step + ")");
          }
        }
        await page.locator(ready).first().waitFor({ timeout: 12000 });
        if (!(await page.locator("html[data-app-mode]").count())) throw Error("앱 모드가 켜지지 않았어요: " + name);
        await page.evaluate(() => document.fonts?.ready);
        await page.waitForTimeout(400);
        const file = name + "-" + width + "-" + colorScheme + ".png";
        await page.screenshot({ path: resolve(dir, file), fullPage: full });
        made.push({ file, title, width, colorScheme, path, state, ...(full ? { full_page: true } : {}) });
      } finally {
        await page.close();
      }
    }
  }
  await writeFile(resolve(dir, "index.json"), JSON.stringify({ captured_with: "qa/app-mode-shots.mjs", fixed_time: now, shots: made }, null, 2) + "\n");
  console.log("캡처 " + made.length + "장 → " + dir);
} finally {
  await browser?.close();
  await server.close();
}
