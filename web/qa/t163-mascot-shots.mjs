// T163 캐릭터 적용 전/후 캡처. 가짜 Supabase(qa/fixtures.mjs)만 쓰고 모든 값은 예시다(가짜 세션·앱).
// 실행: web/에서 node qa/t163-mascot-shots.mjs → docs/개선-기록/images/mascot-2026-12/{before|after}-*.png
// 적용 전 코드(옛 양)에서 돌리면 before-, 새 캐릭터 코드에서 돌리면 after-로 저장한다(src/Sheep.tsx로 판단).
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { createServer } from "vite";
import { mockPage, now } from "./fixtures.mjs";

const after = (await readFile(resolve("src/Sheep.tsx"), "utf8")).includes("mascotFace");
const prefix = after ? "after" : "before";
const dir = resolve("../docs/개선-기록/images/mascot-2026-12");
await mkdir(dir, { recursive: true });
const origin = "http://127.0.0.1:4193";
const at = minutes => new Date(Date.parse(now) - minutes * 60000).toISOString();
// AI 조사 진행 중(calling): 원인 카드가 '조사 중'을 말하고, 새 캐릭터는 조사 중 눈이 된다.
const calling = { status: "calling", reason: null, repo: "example-org/moim", files: [], injection_suspected: false,
  created_at: at(3), called_at: at(2), finished_at: null, payload_expires_at: null, report: null };

// [이름, 주소, 픽스처 상태, 준비 선택자, 앱 모드, 회원, 너비, 테마, AI 조사 상태]
const scenes = [
  ["app-home-ok", "/apps", "normal", ".ax-hero-sheep", true, true, 390, "light"],
  ["app-home-ok", "/apps", "normal", ".ax-hero-sheep", true, true, 390, "dark"],
  ["app-home-empty", "/apps", "empty", ".ax-empty:not([role=alert]) a[href='/apps/new']", true, true, 390, "light"],
  ["app-issue-alert", "/apps/demo/issues/example", "failure", ".ax-hero .sheep[data-face='alert']", true, true, 390, "light", null],
  ["app-issue-alert", "/apps/demo/issues/example", "failure", ".ax-hero .sheep[data-face='alert']", true, true, 390, "dark", null],
  ["app-issue-look", "/apps/demo/issues/example", "failure", ".ax-hero .sheep[data-face='look']", true, true, 390, "light", calling],
  ["app-issue-look", "/apps/demo/issues/example", "failure", ".ax-hero .sheep[data-face='look']", true, true, 390, "dark", calling],
  ["app-issue-happy", "/apps/demo/issues/example", "resolved", ".ax-sky.is-clear", true, true, 390, "light", null],
  ["app-issue-happy", "/apps/demo/issues/example", "resolved", ".ax-sky.is-clear", true, true, 390, "dark", null],
  ["app-overview-waiting", "/apps/demo", "waiting", ".ax-empty.is-lead", true, true, 390, "light"],
  ["app-overview-waiting", "/apps/demo", "waiting", ".ax-empty.is-lead", true, true, 360, "dark"],
  ["web-apps", "/apps", "normal", ".ws .ax-hero-sheep .sheep", false, true, 1280, "light"],
  ["web-apps", "/apps", "normal", ".ws .ax-hero-sheep .sheep", false, true, 1280, "dark"],
  ["web-apps", "/apps", "normal", ".ws .ax-hero-sheep .sheep", false, true, 390, "light"],
  ["web-login", "/login", "normal", ".auth-intro .sheep", false, false, 1280, "light"],
  ["web-login", "/login", "normal", ".auth-intro .sheep", false, false, 390, "dark"],
  ["web-landing", "/", "normal", ".lp-scene .sheep", false, false, 1280, "light"],
  ["web-landing-alert", "/", "normal", ".lp-sender", false, false, 1280, "light", undefined, ".lp-sender"],
  ["web-install", "/install", "normal", ".install-brand", false, false, 390, "light"],
];

const server = await createServer({ server: { host: "127.0.0.1", port: 4193, strictPort: true, hmr: false },
  define: { "import.meta.env.VITE_SUPABASE_URL": JSON.stringify("https://example.supabase.co"),
    "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY": JSON.stringify("sb_publishable_qa_local_only"),
    "import.meta.env.VITE_INGEST_URL": JSON.stringify("https://ingest.ship-and-ping.invalid"),
    "import.meta.env.VITE_GITHUB_APP_SLUG": JSON.stringify("ship-and-ping-ai") } });
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ channel: "msedge" });
  for (const [name, path, state, ready, appMode, member, width, colorScheme, ai, focus] of scenes) {
    const page = await browser.newPage({ viewport: { width, height: width > 600 ? 820 : 844 }, deviceScaleFactor: 2, colorScheme,
      hasTouch: width < 600, isMobile: width < 600, reducedMotion: "reduce", locale: "ko-KR", timezoneId: "Asia/Seoul", serviceWorkers: "block" });
    try {
      await page.clock.setFixedTime(new Date(now));
      if (appMode) await page.addInitScript(() => sessionStorage.setItem("ship-ping-app-mode", "1"));
      await mockPage(page, state, member, origin);
      if (ai !== undefined) await page.route("https://example.supabase.co/rest/v1/rpc/ai_report", route => route.fulfill({ json: ai }));
      await page.goto(origin + path, { waitUntil: "domcontentloaded" });
      await page.locator(ready).first().waitFor({ timeout: 15000 });
      if (focus) await page.locator(focus).first().scrollIntoViewIfNeeded();
      await page.evaluate(async () => {
        await document.fonts?.ready;
        await Promise.all([...document.images].map(img => img.complete ? null : new Promise(done => { img.onload = img.onerror = done; })));
      });
      await page.waitForTimeout(300);
      const file = `${prefix}-${name}-${width}-${colorScheme}.png`;
      await page.screenshot({ path: resolve(dir, file) });
      console.log(file);
    } finally {
      await page.close();
    }
  }
  // 브라우저 탭 아이콘: 헤드리스 브라우저는 탭 줄을 그리지 않으므로, 이 화면(index.html)이 고른 파비콘을 탭 모양 틀에 넣어 찍는다.
  const page = await browser.newPage({ viewport: { width: 560, height: 236 }, deviceScaleFactor: 2 });
  try {
    await page.goto(origin + "/login", { waitUntil: "domcontentloaded" });
    const icons = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll("link[rel=icon]")]
      .map(link => [link.getAttribute("sizes"), new URL(link.getAttribute("href"), location.href).href])));
    await page.setContent(`<!doctype html><style>
      body{margin:0;font:13px system-ui,sans-serif;display:grid;gap:12px;padding:12px;background:#fff}
      .bar{display:flex;gap:2px;padding:8px 8px 0;border-radius:10px}
      .tab{display:flex;align-items:center;gap:8px;width:220px;height:34px;padding:0 12px;border-radius:8px 8px 0 0}
      .light{background:#DEE1E6}.light .tab{background:#fff;color:#1F1F1F}
      .dark{background:#1F1F1F}.dark .tab{background:#35363A;color:#E8EAED}
      .zoom{display:flex;gap:16px;align-items:end}.zoom img{image-rendering:pixelated}
      .zoom span{color:#5D5673;font-size:12px}</style>
      <div class="bar light"><div class="tab"><img src="${icons["32x32"]}" width="16" height="16" alt="">쉽앤핑</div></div>
      <div class="bar dark"><div class="tab"><img src="${icons["32x32"]}" width="16" height="16" alt="">쉽앤핑</div></div>
      <div class="zoom"><img src="${icons["16x16"]}" width="64" height="64" alt=""><span>16px 4배</span>
        <img src="${icons["32x32"]}" width="64" height="64" alt=""><span>32px 2배</span></div>`);
    await page.evaluate(() => Promise.all([...document.images].map(img => img.decode())));
    await page.screenshot({ path: resolve(dir, prefix + "-browser-tab.png") });
    console.log(prefix + "-browser-tab.png");
  } finally {
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
