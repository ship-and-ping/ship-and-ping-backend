// T76 화면 개편 캡처. `npm run qa:t76 -- after` (새 주소) 또는 `before` (개편 전 주소).
// 숫자는 예시 픽스처다. 실제 운영 DB 값이 아니다.
import assert from "node:assert/strict";
import {mkdir} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {chromium} from "playwright";
import {createServer} from "vite";
import {mockPage, now} from "./fixtures.mjs";

const stage = process.argv[2];
assert.ok(["before", "after"].includes(stage));
const only = process.argv.slice(3);
const output = new URL("../../docs/design/qa/T76/", import.meta.url);
const origin = "http://127.0.0.1:4176";
const at = minutes => new Date(Date.parse(now) - minutes * 60000).toISOString();
const longName = "장소 목록과 지도를 함께 불러오는 아주 긴 이름의 기능 ".repeat(2).trim();
const featureNames = ["장소 목록 보기", "북마크 목록", "여행 목록", "장소 상세 보기", "로그인", "북마크 추가", "여행 만들기"];
const features = (names = featureNames) => names.map((name, index) => ({
  id: "f" + index, name, kind: "auto", method: "GET", route: "/api/items/" + index, hidden: false, slow_threshold_ms: 5000,
  baselines: index < 5 ? {p50_ms: 60 + index * 10, p95_ms: 110 + index * 20, sample_count: 400, observed_min_ms: 20, observed_max_ms: 900} : null,
}));
const metric = {slow_rule: "saturation", avg_ms: 189, queue_pct: 54, cpu_pct: 100, p50: 190, baseline_p50: 60, baseline_p95: 110};
const incidents = list => [
  ...list.slice(0, 3).map(f => ({id: "i" + f.id, feature_id: f.id, kind: "slow", status: "open", opened_at: at(8), closed_at: null,
    opened_version: "63de9fb", resolved_version: null, metric_at_open: metric, metric_worst: null, notifications: [{event: "open", sent_at: at(8), ok: true}]})),
  {id: "old1", feature_id: "f4", kind: "failure", status: "resolved", opened_at: at(3000), closed_at: at(2900), opened_version: "a41c2e0",
    resolved_version: "63de9fb", metric_at_open: {total: 20, failures: 6}, metric_worst: null, notifications: []},
  {id: "old2", feature_id: "f3", kind: "slow", status: "dismissed", opened_at: at(5000), closed_at: at(4990), opened_version: "a41c2e0",
    resolved_version: null, metric_at_open: {p50: 6000, total: 12}, metric_worst: null, notifications: []},
];
function stats(list, scale = 1) {
  const rows = [];
  list.slice(0, 6).forEach((f, index) => {
    for (let hour = 0; hour < 24; hour++) {
      const busy = hour < 1 && index < 3;
      const total = Math.round((busy ? 2000 - index * 400 : 14 - index * 2 + (hour * 5) % 7) * scale);
      const hist = Array(16).fill(0);
      hist[busy ? 2 : 1] = total;
      rows.push({feature_id: f.id, version: hour > 11 ? "a41c2e0" : "63de9fb", bucket: at(hour * 60 + 5), total,
        failures: busy ? Math.round(total * 0.003) : 0, hist});
    }
  });
  return rows;
}
const series = Array.from({length: 24}, (_, slot) => ({slot, peaks: {
  system_cpu_pct: slot > 21 ? 100 : 8 + slot % 4, process_cpu_pct: slot > 21 ? 96 : 6 + slot % 3, steal_pct: slot > 21 ? 76 : 1,
  mem_used_pct: 58 + slot % 5, in_flight: slot > 21 ? 9 : 1}}));
const profile = {profile: {language: "Java", framework: "Spring", hosting: "Render", plan: "free", cpu_cores: 1, memory_gb: 0.5, database: "postgres"}};
const probes = [
  {id: "p1", feature_id: "f0", url: "https://trova.example/api/places", verified: true, disabled: false, token: "sp-check-example"},
  {id: "p2", feature_id: "f4", url: "https://trova.example/health", verified: false, disabled: false, token: "sp-check-example"},
];

// [파일 이름, 새 주소, 옛 주소, 상태, 준비 신호, 변형]
const scenes = [
  ["overview", "/apps/demo", "/apps/demo", "problem", "[aria-label='앱 상태 요약']"],
  ["overview-ok", "/apps/demo", "/apps/demo", "ok", "[aria-label='앱 상태 요약']"],
  ["overview-waiting", "/apps/demo", "/apps/demo", "waiting", "[aria-label='앱 상태 요약']"],
  ["overview-worst", "/apps/demo", "/apps/demo", "worst", "[aria-label='앱 상태 요약']"],
  ["issues", "/apps/demo/issues", "/apps/demo#issues", "problem", "main h1"],
  ["issues-empty", "/apps/demo/issues", "/apps/demo#issues", "ok", "main h1"],
  ["issue", "/apps/demo/issues/if0", "/apps/demo/issues/if0", "problem", "#verification"],
  ["features", "/apps/demo/features", "/apps/demo#features", "problem", "#features"],
  ["features-worst", "/apps/demo/features", "/apps/demo#features", "worst", "#features"],
  ["features-empty", "/apps/demo/features", "/apps/demo#features", "waiting", "main h1"],
  ["feature", "/apps/demo/features/f0", "/apps/demo/features/f0", "problem", "figure"],
  ["server", "/apps/demo/server", "/apps/demo", "problem", "main h1"],
  ["server-empty", "/apps/demo/server", "/apps/demo", "noserver", "main h1"],
  ["probes", "/apps/demo/probes", "/apps/demo/settings", "problem", "main h1"],
  ["notifications", "/apps/demo/notifications", "/apps/demo/notifications", "problem", "[role=switch]"],
  ["settings", "/apps/demo/settings", "/apps/demo/settings", "problem", ".settings-sections"],
  ["more", "/apps/demo/more", "/apps/demo", "problem", "main h1"],
  ["account", "/account", "/account", "problem", ".sp-kv"],
  ["apps", "/apps", "/apps", "problem", ".app-card"],
  ["loading", "/apps/demo", "/apps/demo", "loading", "[aria-busy=true]"],
  ["error", "/apps/demo/features", "/apps/demo", "error", "[role=alert]"],
];
const profiles = [[1440, "light", 1], [390, "light", 1], [1440, "dark", 1], [390, "dark", 1], [390, "light", 2]];

const server = await createServer({server: {host: "127.0.0.1", port: 4176, strictPort: true, hmr: false},
  define: {"import.meta.env.VITE_SUPABASE_URL": JSON.stringify("https://example.supabase.co"),
    "import.meta.env.VITE_INGEST_URL": JSON.stringify("https://ingest.ship-and-ping.invalid"),
    "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY": JSON.stringify("sb_publishable_qa_local_only")}});
let browser;
try {
  await mkdir(output, {recursive: true});
  await server.listen();
  browser = await chromium.launch({channel: process.platform === "win32" ? "msedge" : "chrome"});
  for (const [width, colorScheme, textScale] of profiles) {
    for (const [name, next, previous, state, ready] of scenes) {
      if (only.length && !only.includes(name)) continue;
      // 어두운 테마와 큰 글자는 대표 화면만 찍는다.
      const core = ["overview", "issue", "features", "more"].includes(name);
      if ((colorScheme === "dark" || textScale > 1) && !core) continue;
      if (stage === "before" && (colorScheme === "dark" || textScale > 1 || ["more", "overview-worst", "features-worst"].includes(name))) continue;
      const page = await browser.newPage({viewport: {width, height: width === 390 ? 844 : 900}, colorScheme, locale: "ko-KR",
        timezoneId: "Asia/Seoul", serviceWorkers: "block", hasTouch: width === 390, reducedMotion: "reduce"});
      await page.clock.setFixedTime(new Date(now));
      const fixture = state === "loading" || state === "error" || state === "waiting" ? state : "slow";
      await mockPage(page, fixture, true, origin);
      const worst = state === "worst";
      const list = features(worst ? [longName, "A", "결제".repeat(18), ...featureNames.slice(0, 9)] : featureNames);
      const appName = worst ? "이름이아주긴앱".repeat(5) + " supercalifragilisticexpialidocious" : "트루바";
      const app = {id: "demo", name: appName, url: "https://trova.example", created_at: at(9000), first_record_at: state === "waiting" ? null : at(8000)};
      if (!["loading", "error", "waiting"].includes(state)) {
        const rest = (table, json) => page.route("**/rest/v1/" + table + "**", route => route.fulfill({json: typeof json === "function" ? json(route) : json,
          headers: {"content-range": "*/" + (state === "ok" ? 0 : 3)}}));
        await rest("apps?", route => route.request().headers().accept?.includes("vnd.pgrst.object") ? app : [app]);
        await rest("features?", route => new URL(route.request().url()).searchParams.get("kind") === "eq.deep" ? [] : list);
        await rest("incidents?", state === "ok" ? [] : incidents(list));
        await rest("stats_5m?", stats(list, worst ? 9000 : state === "ok" ? 0.2 : 1));
        await rest("app_versions?", [{version: "63de9fb", first_seen_at: at(660), last_seen_at: at(1)}, {version: "a41c2e0", first_seen_at: at(9000), last_seen_at: at(661)}]);
        await rest("rpc/server_series", state === "noserver" ? [] : series);
        await rest("app_profiles?", state === "noserver" ? null : profile);
        await rest("external_probes?", probes);
        await rest("rpc/list_ai_keys", []);
        await rest("rpc/incident_server_context", {since: at(8), until: now, peaks: {system_cpu_pct: 100, steal_pct: 76, mem_used_pct: 62, in_flight: 9}});
        await rest("rpc/incident_prompt_context", {slow_start: at(10), incident_start: at(10), usual_rpm: 14, incident_rpm: 2000, feature_rpm: 780,
          rpm_bucket: at(5), client_errors: 0, server_errors: 0, cpu_high: true});
        await rest("rpc/incident_verification", {version: null, consecutive_successes: 0, opening_rpm: 2000, current_rpm: 1900});
      } else if (state === "waiting") {
        await page.route("**/rest/v1/app_profiles?**", route => route.fulfill({json: null}));
        await page.route("**/rest/v1/external_probes?**", route => route.fulfill({json: []}));
      }
      await page.goto(origin + (stage === "after" ? next : previous));
      await page.locator(ready).first().waitFor({timeout: 15000}).catch(async error => {
        throw Error(name + " " + width + ": " + (await page.locator("body").innerText()).slice(0, 400), {cause: error});
      });
      if (textScale > 1) {
        // 초기화 스크립트 시점에는 <html>이 없어 적용되지 않았다. 그린 뒤 스타일을 넣고 실제로 커졌는지 확인한다.
        await page.addStyleTag({content: "html { font-size: 200% !important; }"});
        const root = await page.evaluate(() => getComputedStyle(document.documentElement).fontSize);
        assert.equal(root, "32px", name + " " + width + " 글자 200%가 적용되지 않음");
      }
      await page.evaluate(() => document.fonts.ready);
      const suffix = (colorScheme === "dark" ? "-dark" : "") + (textScale > 1 ? "-200" : "");
      await page.screenshot({path: fileURLToPath(new URL(stage + "-" + name + "-" + width + suffix + ".png", output)), fullPage: true});
      if (stage === "after") {
        // 가로로 넘치는 화면이 없어야 한다.
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.ok(overflow <= 1, name + " " + width + suffix + " 가로 넘침 " + overflow + "px");
        if (width === 390 && !["loading", "error", "account", "apps"].includes(name)) {
          const tabs = page.getByRole("navigation", {name: "아래 메뉴"});
          const box = await tabs.boundingBox();
          assert.ok(box && Math.abs(box.y + box.height - 844) <= 1, name + " 아래 탭이 화면 아래에 붙지 않음");
          for (const link of await tabs.getByRole("link").all()) {
            const hit = await link.boundingBox();
            assert.ok(hit.width >= 44 && hit.height >= 44, name + " 아래 탭 누르는 곳이 44px보다 작음");
          }
        }
        if (width === 1440) assert.ok(await page.locator("#member-menu").isVisible(), name + " 왼쪽 메뉴가 안 보임");
      }
      await page.close();
    }
  }
} finally {
  await browser?.close();
  await server.close();
}
