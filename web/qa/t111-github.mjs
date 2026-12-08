// T111 GitHub 연결 화면 캡처: 설치 전 / 레포 고르기 / 연결됨 / 콜백 거절. 모든 값은 로컬 가짜 값이다.
import { mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, webkit } from "playwright";
import { createServer } from "vite";
import { mockPage, now } from "./fixtures.mjs";

const dir = resolve("../docs/design/qa/T111");
await mkdir(dir, { recursive: true });
const repos = [{ installation_id: 55, repo_id: 9001, full_name: "ship-and-ping/moimmoa" },
  { installation_id: 55, repo_id: 9002, full_name: "ship-and-ping/moimmoa-web" }];
const installations = [{ installation_id: 55, account: "ship-and-ping", type: "Organization", suspended: false }];
const states = {
  install: { installations: [], repos: [], chosen: null },
  choose: { installations, repos, chosen: null },
  linked: { installations, repos, chosen: { repo_id: 9001, full_name: "ship-and-ping/moimmoa", enabled: true, linked_at: now } },
};
const server = await createServer({ server: { host: "127.0.0.1", port: 4181, strictPort: true, hmr: false },
  define: { "import.meta.env.VITE_SUPABASE_URL": JSON.stringify("https://example.supabase.co"),
    "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY": JSON.stringify("sb_publishable_qa_local_only"),
    "import.meta.env.VITE_INGEST_URL": JSON.stringify("https://ingest.ship-and-ping.invalid"),
    "import.meta.env.VITE_GITHUB_APP_SLUG": JSON.stringify("ship-and-ping-ai") } });
let browser;
try {
  await server.listen();
  browser = process.platform === "win32" ? await chromium.launch({ channel: "msedge" })
    : existsSync(webkit.executablePath()) ? await webkit.launch() : await chromium.launch({ channel: "chrome" });
  const origin = "http://127.0.0.1:4181";
  for (const width of [1440, 390]) {
    for (const [name, connection] of Object.entries(states)) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, locale: "ko-KR", timezoneId: "Asia/Seoul", serviceWorkers: "block" });
      await page.clock.setFixedTime(new Date(now));
      await mockPage(page, "normal", true, origin);
      // 나중에 등록한 경로가 먼저 처리된다.
      await page.route("https://example.supabase.co/rest/v1/rpc/**", async route => {
        const rpc = new URL(route.request().url()).pathname.split("/").pop();
        const json = { list_ai_repos: connection, list_ai_keys: [], app_key_list: [],
          ai_usage: { trial_limit: 3, trial_used: 1, trial_left: 2, today_used: 0, owner_daily_cap: 20 } }[rpc];
        return json === undefined ? route.fallback() : route.fulfill({ json });
      });
      await page.goto(origin + "/apps/demo/settings", { waitUntil: "domcontentloaded" });
      const panel = page.locator("#ai-github");
      await panel.getByRole(name === "install" ? "button" : name === "choose" ? "combobox" : "heading", {
        name: name === "install" ? "GitHub에 설치하기" : name === "choose" ? "레포" : "연결한 레포" }).waitFor({ timeout: 12000 });
      // 칸만 찍는다. 390px의 고정 머리줄·아래 탭바가 칸 위에 겹쳐 버튼을 가리지 않게 숨긴다.
      await page.addStyleTag({ content: ".sp-phead, .sp-tabbar { visibility: hidden !important; }" });
      await panel.screenshot({ path: resolve(dir, `${name}-${width}.png`) });
      await page.close();
    }
    const page = await browser.newPage({ viewport: { width, height: 700 }, locale: "ko-KR", serviceWorkers: "block" });
    await mockPage(page, "normal", true, origin);
    await page.goto(origin + "/github/setup?code=qa&installation_id=55&state=forged", { waitUntil: "domcontentloaded" });
    await page.getByRole("alert").waitFor({ timeout: 12000 });
    await page.screenshot({ path: resolve(dir, `setup-refused-${width}.png`), fullPage: true });
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
