// T90 연결 화면 캡처: 브라우저 모드(1440·360)와 앱 모드(360) × 밝은·어두운, 바꾸기 전(before)·후(after).
// 가짜 Supabase(qa/fixtures.mjs)만 쓴다. 키는 가짜 키(sp_srv_000…)이고 미리 보기에서 가려진다.
// 실행: web/에서 node qa/t90-connect.mjs before|after → docs/design/qa/T90/<단계>/*.png
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { createServer } from "vite";
import { mockPage, now } from "./fixtures.mjs";

const phase = process.argv[2];
if (!["before", "after"].includes(phase)) throw Error("before 또는 after를 주세요");
const dir = resolve("../docs/design/qa/T90", phase);
await mkdir(dir, { recursive: true });
// [이름, 누를 단추들]: 처음 연 화면, '서버 있음'을 누르고 키를 받은 화면, 그 뒤 앱 종류를 고르지 않고 복사한 화면
const scenes = [
  ["first", []],
  ["server-key", ["서버 있음", "서버 키 재발급"]],
  ["copied-unpicked", ["서버 있음", "서버 키 재발급", "연결 요청문 복사(키 포함)"]],
];
const profiles = [
  ["browser", 1440, "light"], ["browser", 360, "light"], ["browser", 360, "dark"],
  ["app", 360, "light"], ["app", 360, "dark"],
];
const server = await createServer({ server: { host: "127.0.0.1", port: 4181, strictPort: true, hmr: false },
  define: { "import.meta.env.VITE_SUPABASE_URL": JSON.stringify("https://example.supabase.co"),
    "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY": JSON.stringify("sb_publishable_qa_local_only"),
    "import.meta.env.VITE_INGEST_URL": JSON.stringify("https://ingest.ship-and-ping.invalid") } });
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ channel: "chrome" }).catch(() => chromium.launch());
  const origin = "http://127.0.0.1:4181";
  for (const [mode, width, colorScheme] of profiles) {
    for (const [name, clicks] of scenes) {
      const phone = width < 640;
      const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: phone ? 2 : 1,
        colorScheme, hasTouch: phone, isMobile: phone, reducedMotion: "reduce", locale: "ko-KR",
        timezoneId: "Asia/Seoul", serviceWorkers: "block", permissions: ["clipboard-read", "clipboard-write"] });
      try {
        await page.clock.setFixedTime(new Date(now));
        if (mode === "app") await page.addInitScript(() => sessionStorage.setItem("ship-ping-app-mode", "1"));
        await mockPage(page, "waiting", true, origin);
        await page.goto(origin + "/apps/demo/connect", { waitUntil: "domcontentloaded" });
        await page.getByLabel("내 앱 종류").waitFor({ timeout: 12000 });
        let clickedAll = true;
        for (const label of clicks) {
          const button = page.getByRole("button", { name: label, exact: true });
          // 키 발급은 비동기라 복사 단추는 늦게 나온다. 보일 때까지 기다린다.
          const shown = await button.waitFor({ state: "visible", timeout: 8000 }).then(() => true, () => false);
          if (!shown) {
            // 바꾸기 전 화면에는 없는 단추가 있을 수 있어 그 장면의 나머지를 건너뛴다. 바꾼 뒤에는 실패다.
            if (phase === "after") throw Error(`${name}: '${label}' 단추가 보이지 않아요`);
            clickedAll = false;
            break;
          }
          await button.click();
        }
        // 고르지 않고 복사한 장면은 알림 띠가 보인 다음 찍는다.
        if (phase === "after" && clickedAll && name === "copied-unpicked")
          await page.getByText("아직 내 앱 종류를 고르지 않았어요", { exact: false }).waitFor({ state: "visible", timeout: 8000 });
        if (mode === "app" && !(await page.locator("html[data-app-mode]").count())) throw Error("앱 모드가 켜지지 않았어요");
        await page.evaluate(() => document.fonts?.ready);
        await page.waitForTimeout(300);
        const panel = page.locator("section.panel:has(h2:text-is('연결 요청문'))");
        await panel.scrollIntoViewIfNeeded();
        await page.screenshot({ path: resolve(dir, `${name}-${mode}-${width}-${colorScheme}.png`), fullPage: true });
      } finally {
        await page.close();
      }
    }
  }
} finally {
  await browser?.close();
  await server.close();
}
