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
    for (const [name, title, path, state, ready] of scenes) {
      const page = await browser.newPage({ viewport: { width, height: 844 }, deviceScaleFactor: 2, colorScheme, hasTouch: true, isMobile: true,
        reducedMotion: "reduce", locale: "ko-KR", timezoneId: "Asia/Seoul", serviceWorkers: "block" });
      try {
        await page.clock.setFixedTime(new Date(now));
        await page.addInitScript(() => sessionStorage.setItem("ship-ping-app-mode", "1"));
        await mockPage(page, state, true, origin);
        await page.goto(origin + path, { waitUntil: "domcontentloaded" });
        await page.locator(ready).first().waitFor({ timeout: 12000 });
        if (!(await page.locator("html[data-app-mode]").count())) throw Error("앱 모드가 켜지지 않았어요: " + name);
        await page.evaluate(() => document.fonts?.ready);
        await page.waitForTimeout(400);
        const file = name + "-" + width + "-" + colorScheme + ".png";
        await page.screenshot({ path: resolve(dir, file), fullPage: false });
        made.push({ file, title, width, colorScheme, path, state });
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
