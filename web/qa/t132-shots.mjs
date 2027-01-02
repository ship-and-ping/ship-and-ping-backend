// T132 캡처: 판단·화면 보완(외부 지연 판정, AI 실패 때 보낸 내용 보기, ms 표시, 같은 버전 회복 문구).
// web 폴더에서 `node qa/t132-shots.mjs` → docs/개선-기록/images/ai-비서/t132/*.png
// T114 2차 ②(날씨 지연, 평소 4ms → 2.51초, 외부 호출 24ms·89% → 2,506ms·100%, AI 시간 초과, 같은 버전 회복)를
// 가짜 Supabase로 다시 그린다. 모든 값은 예시 픽스처다(가짜 세션, 가짜 앱, 가짜 레포). 기존 캡처 폴더는 건드리지 않는다.
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { createServer } from "vite";
import { mockPage, now } from "./fixtures.mjs";

const dir = resolve("../docs/개선-기록/images/ai-비서/t132");
const origin = "http://127.0.0.1:4192";
const at = minutes => new Date(Date.parse(now) - minutes * 60000).toISOString();

const feature = { id: "weather", name: "메모에 날씨 붙이기", kind: "auto", method: "GET", route: "/api/notes/:id/weather", hidden: false,
  name_source: "confirmed", slow_threshold_ms: 5000,
  baselines: { p50_ms: 4, p95_ms: 10, sample_count: 400, observed_min_ms: 2, observed_max_ms: 30 } };
const metric = { p50: 2510, baseline_p50: 4, baseline_p95: 10, total: 37, window: 10, requests_per_minute: 6.1 };
const incident = open => ({ id: "t132", feature_id: "weather", kind: "slow", status: open ? "open" : "resolved", opened_at: at(25),
  closed_at: open ? null : at(1), opened_version: "1759fad", resolved_version: null, metric_at_open: metric,
  metric_worst: open ? metric : { ...metric, resolution: "recovered", recovered_since: at(11) },
  notifications: [{ event: "open", sent_at: at(25), ok: true }] });
const commit = "1759fad" + "0".repeat(33);
const files = [{ path: "main.py", ref: commit, blob: "4b825dc642cb6eb9a060e54bf8d69288fbee4904", reason: "compare", ranges: [[1, 117]],
  bytes: 4028, redactions: 0 }];
// AI를 부른 뒤(called_at) 45초 안에 답이 오지 않아 실패한 조사. 사본은 14일 남는다.
const job = { status: "failed", reason: "timeout", repo: "example-org/memo", files, injection_suspected: false,
  created_at: at(22), called_at: at(21), finished_at: at(20), payload_expires_at: "2026-12-09T09:10:00Z", report: null };
const payload = { body: "<<<a1 문제 요청문>>>\n[쉽앤핑 문제 보고]\n상태: 문제를 감지했어요 · 평소 약 4ms (보통 10ms 안) · 최악 약 2.51초\n…\n<<<a1 끝>>>",
  sha256: "9f2c".repeat(16), redactions: 0, prompt_version: "a1", created_at: at(21), expires_at: "2026-12-09T09:10:00Z", files };
const stats = Array.from({ length: 12 }, (_, n) => {
  const slow = n < 5;
  const hist = Array(16).fill(0);
  hist[slow ? 9 : 0] = 30;
  return { feature_id: "weather", version: "1759fad", bucket: at(n * 5 + 5), total: 30, failures: 0, hist };
});

async function mock(page, open) {
  await mockPage(page, "slow", true, origin);
  const rows = {
    features: [feature],
    incidents: [incident(open)],
    stats_5m: stats,
    app_versions: [{ version: "1759fad", first_seen_at: at(52), last_seen_at: at(1) }, { version: "b01151f", first_seen_at: at(90), last_seen_at: at(53) }],
    incident_prompt_context: { slow_start: at(25), incident_start: at(25), usual_rpm: 29.4, incident_rpm: 25.1, client_errors: 0, server_errors: 0,
      external_share: { recent_ms: 2506, recent_count: 37, recent_share_pct: 100, usual_ms: 24, usual_count: 180, usual_share_pct: 89,
        version_usual_ms: 24, version_usual_count: 60 } },
    incident_verification: { version: null, consecutive_successes: 0 },
    incident_server_context: { since: at(25), until: now, peaks: { process_cpu_pct: 2 } },
    ai_report: job, ai_sent_payload: payload, ai_activity: [],
    list_ai_repos: { installations: [], repos: [], chosen: { repo_id: 9001, full_name: "example-org/memo", enabled: true, linked_at: at(900) } },
    ai_usage: { trial_limit: 3, trial_used: 1, trial_left: 2, today_used: 1, owner_daily_cap: 20 },
  };
  // 나중에 등록한 경로가 먼저 처리된다. 모르는 이름은 fixtures.mjs로 넘긴다.
  await page.route("https://example.supabase.co/rest/v1/**", async route => {
    const name = new URL(route.request().url()).pathname.split("/").pop();
    if (!Object.hasOwn(rows, name)) return route.fallback();
    return route.fulfill({ json: rows[name], headers: { "content-range": "*/" + Number(open), "access-control-expose-headers": "content-range" } });
  });
}

// [파일 이름, 앱 모드, 열린 문제, 너비, 테마, 보낸 내용 펼치기]
const scenes = [
  ["web-recovered-1440", false, false, 1440, "light", true],
  ["web-recovered-390", false, false, 390, "light", true],
  ["web-open-1440", false, true, 1440, "light", false],
  ["app-recovered-390", true, false, 390, "light", true],
  ["app-open-390", true, true, 390, "light", false],
];
const server = await createServer({ server: { host: "127.0.0.1", port: 4192, strictPort: true, hmr: false },
  define: { "import.meta.env.VITE_SUPABASE_URL": JSON.stringify("https://example.supabase.co"),
    "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY": JSON.stringify("sb_publishable_qa_local_only"),
    "import.meta.env.VITE_INGEST_URL": JSON.stringify("https://ingest.ship-and-ping.invalid"),
    "import.meta.env.VITE_GITHUB_APP_SLUG": JSON.stringify("ship-and-ping-ai") } });
let browser;
const made = [], failures = [];
try {
  await mkdir(dir, { recursive: true });
  await server.listen();
  browser = await chromium.launch({ channel: "chrome" }).catch(() => chromium.launch());
  for (const [name, app, open, width, colorScheme, expand] of scenes) {
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 }, deviceScaleFactor: width === 390 ? 2 : 1,
      colorScheme, hasTouch: width === 390, isMobile: app, reducedMotion: "reduce", locale: "ko-KR", timezoneId: "Asia/Seoul",
      serviceWorkers: "block" });
    try {
      await page.clock.setFixedTime(new Date(now));
      if (app) await page.addInitScript(() => sessionStorage.setItem("ship-ping-app-mode", "1"));
      await mock(page, open);
      await page.goto(origin + "/apps/demo/issues/t132", { waitUntil: "domcontentloaded" });
      await page.locator(app ? ".ax-hero" : "#verification").first().waitFor({ timeout: 15000 });
      if (app) {
        await page.locator(".ax-more").click();
        await page.locator(".ax-trow", { hasText: "왜 이렇게 봤나요?" }).click();
      } else await page.getByRole("button", { name: /근거 \d+개 보기/ }).click();
      const button = page.getByRole("button", { name: "AI에게 보낸 내용 그대로 보기" });
      await button.waitFor({ timeout: 15000 });
      if (expand) {
        await button.click();
        await page.locator("[aria-label='AI에게 보낸 내용'] pre").waitFor({ timeout: 15000 });
      }
      await page.evaluate(() => document.fonts?.ready);
      await page.waitForTimeout(400);
      const file = name + ".png";
      await page.screenshot({ path: resolve(dir, file), fullPage: true });
      made.push({ file, app, open, width, colorScheme, expanded: expand });
      console.log("ok", file);
    } catch (error) {
      failures.push(name + ": " + error.message.split("\n")[0]);
      console.log("FAIL", name, error.message.split("\n")[0]);
    } finally {
      await page.close();
    }
  }
  await writeFile(resolve(dir, "index.json"), JSON.stringify({ captured_with: "qa/t132-shots.mjs", fixed_time: now, shots: made, failures }, null, 2) + "\n");
  console.log("캡처 " + made.length + "장 → " + dir + (failures.length ? "\n실패:\n" + failures.join("\n") : ""));
} finally {
  await browser?.close();
  await server.close();
}
