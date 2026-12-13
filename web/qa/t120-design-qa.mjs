// T120 웹 디자인 QA — 화면 캡처. web 폴더에서 `node qa/t120-design-qa.mjs [--after] [장면이름...]`.
// 로컬 vite(127.0.0.1:4190)만 열고, 나머지 요청은 qa/fixtures.mjs와 아래 가짜 응답으로 채우거나 막는다.
// 모든 값은 예시 픽스처다(가짜 세션, 가짜 앱). 저장은 docs/design/qa-2026-12/before/(1단계, 고치기 전) 또는
// --after면 docs/design/qa-2026-12/after/(2단계, 고친 뒤). 같은 장면·너비·픽스처라 전/후를 그대로 나란히 비교할 수 있다.
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createServer } from "vite";
import { mockPage, now } from "./fixtures.mjs";

const after = process.argv.includes("--after");
const only = process.argv.slice(2).filter(arg => arg !== "--after");
const output = new URL("../../docs/design/qa-2026-12/" + (after ? "after" : "before") + "/", import.meta.url);
const origin = "http://127.0.0.1:4190";
const at = minutes => new Date(Date.parse(now) - minutes * 60000).toISOString();

// ── 가짜 데이터 (t76-redesign.mjs·t113-ai-report.mjs와 같은 모양) ──
const featureNames = ["장소 목록 보기", "북마크 목록", "여행 목록", "장소 상세 보기", "로그인", "북마크 추가", "여행 만들기"];
const longName = "장소 목록과 지도를 함께 불러오는 아주 긴 이름의 기능 ".repeat(2).trim();
const features = (names = featureNames) => names.map((name, index) => ({
  id: "f" + index, name, kind: "auto", method: "GET", route: "/api/items/" + index, hidden: false, slow_threshold_ms: 5000,
  name_source: "confirmed",
  baselines: index < 5 ? { p50_ms: 60 + index * 10, p95_ms: 110 + index * 20, sample_count: 400, observed_min_ms: 20, observed_max_ms: 900 } : null,
}));
const metric = { slow_rule: "saturation", avg_ms: 189, queue_pct: 54, cpu_pct: 100, p50: 190, baseline_p50: 60, baseline_p95: 110 };
const incidents = list => [
  ...list.slice(0, 3).map(f => ({ id: "i" + f.id, feature_id: f.id, kind: "slow", status: "open", opened_at: at(8), closed_at: null,
    opened_version: "63de9fb", resolved_version: null, metric_at_open: metric, metric_worst: null, notifications: [{ event: "open", sent_at: at(8), ok: true }] })),
  { id: "old1", feature_id: "f4", kind: "failure", status: "resolved", opened_at: at(3000), closed_at: at(2900), opened_version: "a41c2e0",
    resolved_version: "63de9fb", metric_at_open: { total: 20, failures: 6 }, metric_worst: null, notifications: [] },
  { id: "old2", feature_id: "f3", kind: "slow", status: "dismissed", opened_at: at(5000), closed_at: at(4990), opened_version: "a41c2e0",
    resolved_version: null, metric_at_open: { p50: 6000, total: 12 }, metric_worst: null, notifications: [] },
];
function stats(list, scale = 1) {
  const rows = [];
  list.slice(0, 6).forEach((f, index) => {
    for (let hour = 0; hour < 24; hour++) {
      const busy = hour < 1 && index < 3;
      const total = Math.round((busy ? 2000 - index * 400 : 14 - index * 2 + (hour * 5) % 7) * scale);
      const hist = Array(16).fill(0);
      hist[busy ? 2 : 1] = total;
      rows.push({ feature_id: f.id, version: hour > 11 ? "a41c2e0" : "63de9fb", bucket: at(hour * 60 + 5), total,
        failures: busy ? Math.round(total * 0.003) : 0, hist });
    }
  });
  return rows;
}
const series = Array.from({ length: 24 }, (_, slot) => ({ slot, peaks: {
  system_cpu_pct: slot > 21 ? 100 : 8 + slot % 4, process_cpu_pct: slot > 21 ? 96 : 6 + slot % 3, steal_pct: slot > 21 ? 76 : 1,
  mem_used_pct: 58 + slot % 5, in_flight: slot > 21 ? 9 : 1 } }));
const profile = { profile: { language: "Java", framework: "Spring", hosting: "Render", plan: "free", cpu_cores: 1, memory_gb: 0.5, database: "postgres" } };
const probes = [
  { id: "p1", feature_id: "f0", url: "https://trova.example/api/places", verified: true, disabled: false, token: "sp-check-example" },
  { id: "p2", feature_id: "f4", url: "https://trova.example/health", verified: false, disabled: false, token: "sp-check-example" },
];
const report = {
  status: "done", reason: null, repo: "example-org/trova", injection_suspected: false,
  files: [{ path: "src/routes/places.ts", ref: "63de9fb0d1e2f3a4b5c6d7e8f90a1b2c3d4e5f60", blob: "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
    ranges: [[1, 120]], bytes: 3900, redactions: 0, reason: "compare+search" }],
  created_at: now, called_at: now, finished_at: now, payload_expires_at: "2026-12-09T09:10:00Z",
  report: {
    summary: "새 버전에서 장소 목록이 지도 정보를 한 건씩 따로 불러와 느려졌어요",
    cause: "배포 63de9fb에서 장소마다 지도 정보를 따로 조회하도록 바뀌었어요.\n사용이 몰릴 때 CPU가 100%에 닿아 요청이 줄을 서요.",
    evidence: [{ file: "src/routes/places.ts", line_start: 31, line_end: 44, why: "반복문 안에서 조회해요" }],
    confidence: "medium", category: "fix", category_reason: "배포 직후부터 같은 기능이 느려졌어요.",
    next_check: "장소 목록을 한 번 열어 걸린 시간 보기", model: "gemini-flash", created_at: now,
  },
};
const aiRpc = job => ({
  ai_report: job, ai_activity: [], ai_sent_payload: null,
  list_ai_repos: { installations: [], repos: [], chosen: job ? { repo_id: 9001, full_name: "example-org/trova", enabled: true, linked_at: now } : null },
  ai_usage: { trial_limit: 3, trial_used: 1, trial_left: 2, today_used: 1, owner_daily_cap: 20 },
  list_ai_keys: [], list_push_devices: [],
});

// [장면, 주소, 상태, 준비 신호]. 상태: problem·ok·waiting·worst·empty·noserver·loading·error
const scenes = [
  ["apps", "/apps", "problem", ".app-card"],
  ["apps-empty", "/apps", "empty", "main h1"],
  ["apps-loading", "/apps", "loading", "[role=status]"],
  ["apps-worst", "/apps", "worst", ".app-card"],
  ["overview", "/apps/demo", "problem", "[aria-label='앱 상태 요약']"],
  ["overview-ok", "/apps/demo", "ok", "[aria-label='앱 상태 요약']"],
  ["overview-waiting", "/apps/demo", "waiting", "main h1"],
  ["overview-loading", "/apps/demo", "loading", "[aria-busy=true]"],
  ["overview-error", "/apps/demo", "error", "[role=alert]"],
  ["overview-worst", "/apps/demo", "worst", "[aria-label='앱 상태 요약']"],
  ["issues", "/apps/demo/issues", "problem", "main h1"],
  ["issues-empty", "/apps/demo/issues", "ok", "main h1"],
  ["issue", "/apps/demo/issues/if0", "problem", "#verification"],
  ["features", "/apps/demo/features", "problem", "#features"],
  ["features-empty", "/apps/demo/features", "waiting", "main h1"],
  ["feature", "/apps/demo/features/f0", "problem", "figure"],
  ["server", "/apps/demo/server", "problem", "main h1"],
  ["server-empty", "/apps/demo/server", "noserver", "main h1"],
  ["probes", "/apps/demo/probes", "problem", "main h1"],
  ["notifications", "/apps/demo/notifications", "problem", "[role=switch]"],
  ["settings", "/apps/demo/settings", "problem", ".settings-sections"],
  ["more", "/apps/demo/more", "problem", "main h1"],
  ["account", "/account", "problem", ".sp-kv"],
];
const core = ["apps", "overview", "issues", "issue", "features", "notifications", "settings"];
// [너비, 테마]. 어두운 테마는 핵심 7화면만.
const profiles = [[1440, "light"], [1280, "light"], [390, "light"], [1440, "dark"], [390, "dark"]];

async function mock(page, state) {
  const fixture = ["loading", "error", "waiting", "empty"].includes(state) ? state : "slow";
  await mockPage(page, fixture, true, origin);
  // 외부 글꼴 등 로컬·가짜 주소가 아닌 요청은 fixtures.mjs가 막는다(abort).
  if (["loading", "error", "empty"].includes(state)) return;
  const worst = state === "worst";
  const list = features(worst ? [longName, "A", "결제".repeat(18), ...featureNames] : featureNames);
  const appName = worst ? "이름이아주긴앱".repeat(5) + " supercalifragilisticexpialidocious" : "트루바";
  const app = { id: "demo", name: appName, url: "https://trova.example", created_at: at(9000), first_record_at: state === "waiting" ? null : at(8000) };
  const apps = worst
    ? [app, { ...app, id: "a2", name: "A" }, { ...app, id: "a3", name: "기록 없는 앱", first_record_at: null }]
    : state === "waiting" ? [app]
    : [app, { ...app, id: "a2", name: "독서노트" }, { ...app, id: "a3", name: "우리동네 장터", first_record_at: null }];
  const open = state === "ok" || state === "waiting" ? 0 : worst ? 128 : 3;
  const rpc = aiRpc(state === "problem" ? report : null);
  // 나중에 등록한 경로가 먼저 처리된다. 모르는 이름은 fixtures.mjs로 넘긴다.
  await page.route("https://example.supabase.co/rest/v1/**", async route => {
    const url = new URL(route.request().url());
    const name = url.pathname.split("/").pop();
    const single = route.request().headers().accept?.includes("vnd.pgrst.object");
    const head = { "content-range": "*/" + open };
    if (name === "apps") return route.fulfill({ json: single ? app : apps, headers: head });
    if (state === "waiting") {
      if (name === "app_profiles") return route.fulfill({ json: null });
      if (name === "external_probes" || name === "push_subscriptions" || name in rpc) return route.fulfill({ json: name in rpc ? rpc[name] : [] });
      return route.fallback();
    }
    const json = {
      features: url.searchParams.get("kind") === "eq.deep" ? [] : list,
      incidents: state === "ok" ? [] : incidents(list),
      stats_5m: stats(list, worst ? 9000 : state === "ok" ? 0.2 : 1),
      app_versions: [{ version: "63de9fb", first_seen_at: at(660), last_seen_at: at(1) }, { version: "a41c2e0", first_seen_at: at(9000), last_seen_at: at(661) }],
      server_series: state === "noserver" ? [] : series,
      app_profiles: state === "noserver" ? null : profile,
      external_probes: probes,
      push_subscriptions: [],
      incident_server_context: { since: at(8), until: now, peaks: { system_cpu_pct: 100, steal_pct: 76, mem_used_pct: 62, in_flight: 9 } },
      incident_prompt_context: { slow_start: at(10), incident_start: at(10), usual_rpm: 14, incident_rpm: 2000, feature_rpm: 780,
        rpm_bucket: at(5), client_errors: 0, server_errors: 0, cpu_high: true },
      incident_verification: { version: null, consecutive_successes: 0, opening_rpm: 2000, current_rpm: 1900 },
      ...rpc,
    }[name];
    return json === undefined ? route.fallback() : route.fulfill({ json, headers: head });
  });
}

// 실측: 레퍼런스와 비교할 지금 값(계산된 스타일). 1440 밝은 화면에서만.
const probesCss = [
  ["페이지 제목", "main h1"], ["카드", ".sp-card"], ["카드 제목", ".sp-card h2"], ["숫자 카드", ".sp-kpi"],
  ["숫자 값", ".sp-kpi-value"], ["숫자 이름", ".sp-kpi dt"], ["상태 배지", ".sp-pill"], ["앱 카드", ".app-card"],
  ["앱 카드 이름", ".app-card h2"], ["퍼플 카드", ".hero-card"], ["퍼플 카드 문장", ".hero-card h2"], ["표 줄", ".sp-table tbody tr"],
  ["문제 줄", ".sp-irow"], ["왼쪽 메뉴 항목", ".sp-side .sp-nav a"], ["기본 버튼", "main .button, main button:not(.secondary)"],
  ["본문 문단", "main p"], ["기간 고르기", ".sp-seg button, .chart-period button"], ["그래프 선", "figure svg path[stroke]"],
];
async function measure(page) {
  return page.evaluate(list => Object.fromEntries(list.map(([label, selector]) => {
    const el = document.querySelector(selector);
    if (!el) return [label, null];
    const s = getComputedStyle(el), r = el.getBoundingClientRect();
    return [label, { selector, w: Math.round(r.width), h: Math.round(r.height), fontSize: s.fontSize, lineHeight: s.lineHeight,
      fontWeight: s.fontWeight, fontFamily: s.fontFamily.split(",")[0], padding: s.padding, radius: s.borderRadius,
      border: s.borderTopWidth + " " + s.borderTopColor, shadow: s.boxShadow, gap: s.gap, strokeWidth: s.strokeWidth, color: s.color, bg: s.backgroundColor }];
  })), probesCss);
}

const server = await createServer({ server: { host: "127.0.0.1", port: 4190, strictPort: true, hmr: false },
  define: { "import.meta.env.VITE_SUPABASE_URL": JSON.stringify("https://example.supabase.co"),
    "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY": JSON.stringify("sb_publishable_qa_local_only"),
    "import.meta.env.VITE_INGEST_URL": JSON.stringify("https://ingest.ship-and-ping.invalid"),
    "import.meta.env.VITE_GITHUB_APP_SLUG": JSON.stringify("ship-and-ping-ai") } });
let browser;
const overflows = [], failures = [], measures = {};
try {
  await mkdir(output, { recursive: true });
  await server.listen();
  browser = await chromium.launch({ channel: "chrome" });
  for (const [width, colorScheme] of profiles) {
    for (const [name, path, state, ready] of scenes) {
      if (only.length && !only.includes(name)) continue;
      if (colorScheme === "dark" && !core.includes(name)) continue;
      const file = name + "-" + width + (colorScheme === "dark" ? "-dark" : "") + ".jpg";
      const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme, locale: "ko-KR",
        timezoneId: "Asia/Seoul", serviceWorkers: "block", hasTouch: width === 390, reducedMotion: "reduce" });
      try {
        await page.clock.setFixedTime(new Date(now));
        await mock(page, state);
        await page.goto(origin + path, { waitUntil: "domcontentloaded" });
        await page.locator(ready).first().waitFor({ timeout: 15000 });
        if (state !== "loading") await page.waitForFunction(() => !document.querySelector("main [aria-busy=true]"), null, { timeout: 15000 }).catch(() => {});
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: fileURLToPath(new URL(file, output)), fullPage: true, type: "jpeg", quality: 72 });
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        if (overflow > 1) overflows.push(file + " 가로 넘침 " + overflow + "px");
        if (width === 1440 && colorScheme === "light" && !["loading", "error"].includes(state)) measures[name] = await measure(page);
        console.log("ok", file);
      } catch (error) {
        failures.push(file + ": " + error.message.split("\n")[0]);
        console.log("FAIL", file, error.message.split("\n")[0]);
      } finally {
        await page.close();
      }
    }
  }
  await writeFile(fileURLToPath(new URL("measure.json", output)), JSON.stringify({ at: now, overflows, failures, measures }, null, 1) + "\n");
  console.log("\n가로 넘침:", overflows.length ? "\n" + overflows.join("\n") : "없음");
  console.log("실패:", failures.length ? "\n" + failures.join("\n") : "없음");
} finally {
  await browser?.close();
  await server.close();
}
