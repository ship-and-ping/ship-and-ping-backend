// V2-T19 앱 홈, 앱 개요, 웹 첫 화면, 웹 개요: 모든 상태를 폭 320, 390, 768, 1280, 1920과 밝은 화면, 어두운 화면으로 열어 모습과 조작을 검사한다.
// 실행: web/에서 node qa/t19-home-overview.mjs → docs/design/home-overview-2027-01/*.png, index.json. 하나라도 실패하면 1로 끝난다.
//   이름 일부만 다시 보려면 node qa/t19-home-overview.mjs S3 처럼 쓴다. 이때는 index.json을 쓰지 않는다.
// - 데이터는 qa/fixtures.mjs의 가짜 값에 이 파일의 기록을 덮어쓴 것뿐이다. 운영 서버에는 닿지 않는다.
// - 고치기 전 화면은 baseCommit의 web/과 worker/src를 node_modules/.cache에 풀어 같은 방법으로 빌드하고 끝나면 지운다.
// - 글자 200%는 뿌리 글자 크기를 두 배로 해서 만든다. 화면은 여럿을 동시에 돌리고, 시간을 재는 검사만 혼자 돈다.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { build, preview } from "vite";
import { mockPage, now } from "./fixtures.mjs";

const baseCommit = "62cd682";
const out = resolve("../docs/design/home-overview-2027-01"), spare = resolve("node_modules/.cache/qa-shots/t19");
/** 레포에 남기는 그림. 나머지는 node_modules/.cache에만 둔다 */
const keep = /^(before|after)-|^(app-home|app-overview)-(ok|one)-390-dark$|^(web-home|web-overview)-(ok|one)-1280-dark$|^app-home-(wait|stale|many)-390-light$|^S3-.*-320-200$|^web-overview-many-1280-light$/;
const only = process.argv[2] ?? "";
const T = Date.parse(now), min = n => new Date(T - n * 60000).toISOString(), hourly = n => min(n * 60);
const widths = [320, 390, 768, 1280, 1920], tall = w => w < 700 ? 844 : w < 1000 ? 1024 : w > 1900 ? 1080 : 800;

/* ---------- 가짜 기록 ---------- */

const feature = (id, name) => ({ id, name, kind: "auto", method: "POST", route: "/api/" + id, hidden: false, name_source: "confirmed", baselines: null, slow_threshold_ms: 5000 });
const names = { apply: "모임 신청", list: "모임 목록 보기", login: "로그인", pay: "참가비 내기" };
const features = Object.entries(names).map(([id, name]) => feature(id, name));
const incident = (id, change = {}) => ({ id, feature_id: "apply", kind: "failure", status: "open", opened_at: min(12), opened_version: "1.0", closed_at: null, resolved_version: null,
  metric_at_open: { total: 20, failures: 6 }, metric_worst: null, notifications: [], ...change });
const solved = [1, 2, 3].map(n => incident("old" + n, { status: "resolved", feature_id: "list", kind: n === 2 ? "slow" : "failure", opened_at: hourly(40 * n), closed_at: hourly(40 * n - 1), resolved_version: "1.0",
  metric_at_open: { total: 20, failures: 6, p50: 3400, baseline_p50: 1100 } }));
/** 두 시간마다 한 묶음. 모두 더하면 320번 */
const use = [14, 18, 24, 27, 30, 36, 33, 29, 32, 26, 28, 23];
const day = (fail = [], counts = use) => counts.flatMap((total, n) => total ? [{ feature_id: n % 3 ? "apply" : "list", version: "1.0", bucket: new Date(T - 10 * 60000 - (11 - n) * 2 * 3600000).toISOString(), total, failures: fail[n] ?? 0,
  client_errors: 0, hist: Array(16).fill(0), success_durations: { 400: total - (fail[n] ?? 0) } }] : []);
const app = (id, name, change = {}) => ({ id, name, created_at: hourly(900), first_record_at: hourly(800), last: min(1), incidents: [], stats: day(), ...change });
const moim = change => app("demo", "모임모아", change), menu = change => app("menu", "오늘의메뉴", { last: min(3), ...change });
const longApp = "MoimMoaBookingServiceProductionAPIv2Beta";
const longFeature = "우리 동네 주말 아침 달리기 모임에 새로 들어온 사람이 처음으로 신청서를 내고 확인 문자를 받는 기능";
/** 12개: 느림과 미확인을 먼저 열어 두고, 가장 급한 실패(20번 중 18번)는 한가운데에 둔다 */
const twelve = Array.from({ length: 12 }, (_, n) => incident("p" + n, n === 6 ? { opened_at: min(300), metric_at_open: { total: 20, failures: 18 } }
  : { kind: ["slow", "unconfirmed", "failure"][n % 3], feature_id: Object.keys(names)[n % 4], opened_at: min(5 + n * 7), metric_at_open: { total: 20, failures: n % 3 === 2 ? 5 : 0, p50: 3400, baseline_p50: 1100, unconfirmed: 3 } }));
const broken = { incidents: [incident("example"), ...solved], stats: day([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 6]) };
/** 상태마다 목록(apps)과 개요(첫 앱)의 기대값. home, over가 없으면 그 화면은 열지 않는다 */
const gone = incident("gone", { kind: "silent", feature_id: null, opened_at: min(40), metric_at_open: { silence_basis: "steady_heartbeat", last_received: min(50) } });
const worst = incident("worst", { opened_at: hourly(15), metric_at_open: { total: 20, failures: 20 } });
const crowd = kind => Array.from({ length: 60 }, (_, n) => incident(kind + n, { kind, feature_id: Object.keys(names)[n % 4], opened_at: min(5 + n), metric_at_open: { total: 20, failures: kind === "failure" ? 5 : 0, p50: 3400, baseline_p50: 1100 } }));
const states = {
  ok: { apps: [moim({ incidents: solved }), menu()], home: ["앱 2개 모두 열린 문제가 없어요", "clear"], over: ["최근 24시간 320번 중 모두 성공했어요", "clear"], bars: 12 },
  one: { apps: [moim(broken), menu()], home: ["모임모아에 문제가 생겼어요", "dusk", "문제 보기", "example"], text: "모임 신청이 20번 중 6번 실패했어요.",
    over: ["모임 신청이 20번 중 6번 실패했어요", "dusk", "문제 보기", "example"], bars: 12, bad: 2 },
  many: { apps: [moim({ incidents: twelve, stats: broken.stats }), menu({ incidents: [incident("m1", { kind: "slow", metric_at_open: { total: 9, p50: 3000, baseline_p50: 900 } })] }), app("book", "독서노트")],
    home: ["앱 2개에 문제 13개가 생겼어요", "dusk", "가장 급한 문제 보기", "p6"], text: "모임 신청이 20번 중 18번 실패했어요.", over: ["열린 문제가 12개 있어요", "dusk", "가장 급한 문제 보기", "p6"], bars: 12 },
  few: { apps: [moim({ stats: day([0, 0, 1, 0, 0, 1]) })], home: ["모임모아에 열린 문제가 없어요", "clear"], over: ["최근 24시간 320번 중 318번 성공했어요", "clear"], bars: 12, bad: 0 },
  wait: { apps: [moim({ first_record_at: null, last: null, stats: [], features: [] })], home: ["모임모아의 첫 기록을 기다려요", "none", "연결 확인하기", "connect"], over: ["첫 기록을 기다리고 있어요", "none", "연결 확인하기", "connect"], bars: 0 },
  mixed: { apps: [moim(), menu({ first_record_at: null, last: null })], home: ["오늘의메뉴의 첫 기록을 기다려요", "none", "연결 확인하기", "connect"], text: "다른 앱 1개는 열린 문제가 없어요." },
  stale: { apps: [moim({ last: hourly(50), stats: [] }), menu()], home: ["모임모아에 하루 넘게 기록이 없어요", "none", "연결 확인하기", "connect"], text: "연결이 끊겼을 수 있어요.", over: ["하루 넘게 기록이 없어요", "none", "연결 확인하기", "connect"], bars: 0 },
  sparse: { apps: [moim({ stats: day([], [0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1]) })], home: ["모임모아에 열린 문제가 없어요", "clear"], over: ["최근 24시간 기록이 2번뿐이에요", "none"], bars: 0 },
  hot: { apps: [moim({ stats: day([2, 9, 12, 13, 10, 12, 11, 9, 12, 8, 9, 9]) })], home: ["모임모아에 열린 문제가 없어요", "clear"], over: ["최근 24시간 320번 중 116번 실패했어요", "none", "기능 보기", "features"], bars: 12 },
  halted: { apps: [moim({ ...broken, last: hourly(50) })], over: ["모임 신청이 20번 중 6번 실패했어요", "dusk", "문제 보기", "example"], text: "하루 넘게 기록이 없어요.", bars: 12 },
  // 기록 끊김은 DB에서 늘 기능이 없다(feature_id null)
  silent: { apps: [moim({ incidents: [...broken.incidents, gone], stats: broken.stats }), menu()], home: ["모임모아에 문제 2개가 생겼어요", "dusk", "가장 급한 문제 보기", "gone"], text: "앱에서 소식이 끊겼어요.",
    over: ["열린 문제가 2개 있어요", "dusk", "가장 급한 문제 보기", "gone"], bars: 12 },
  // 50개까지만 받아도 오래된 큰 실패가 빠지지 않는다
  flood: { apps: [moim({ incidents: [...crowd("slow"), worst], stats: broken.stats })], home: ["모임모아에 문제 61개가 생겼어요", "dusk", "가장 급한 문제 보기", "worst"], text: "모임 신청이 20번 중 20번 실패했어요.",
    over: ["열린 문제가 61개 있어요", "dusk", "가장 급한 문제 보기", "worst"], bars: 12 },
  // 실패만 50개를 넘으면 홈은 가장 급한 것을 알 수 없다. 모두 받는 개요는 안다
  torrent: { apps: [moim({ incidents: [...crowd("failure"), worst], stats: broken.stats })], home: ["모임모아에 문제 61개가 생겼어요", "dusk", "문제 목록 보기", "demo/issues"], text: "여기서 고르지 못했어요.",
    over: ["열린 문제가 61개 있어요", "dusk", "가장 급한 문제 보기", "worst"], bars: 12 },
  empty: { apps: [], home: ["아직 등록한 앱이 없어요", "none", "앱 등록하기", "new"] },
  offline: { apps: [moim(), menu()], offline: true, home: ["오후 6:10에 확인했을 때는 열린 문제가 없었어요", "none"], text: "인터넷이 끊겼어요.", over: ["오후 6:10에 확인했을 때는 괜찮았어요", "none"], bars: 12 },
  unread: { apps: [moim(), menu()], unread: true, home: ["오후 6:10에 확인했을 때는 열린 문제가 없었어요", "none"], text: "새 기록을 불러오지 못했어요.", over: ["오후 6:10에 확인했을 때는 괜찮았어요", "none"], bars: 12 },
  error: { apps: [], fail: true, home: ["앱 목록을 불러오지 못했어요", "none"], over: ["기록을 불러오지 못했어요", "none"], text: "다시 불러오기", bars: 0 },
  loading: { apps: [], hang: true, home: ["", "none"], over: ["", "none"], text: "평소보다 오래 걸리고 있어요.", bars: 0 },
};
const extra = {
  long: { apps: [app("demo", longApp, { incidents: twelve, stats: broken.stats, features: features.map(f => f.id === "apply" ? { ...f, name: longFeature } : f) }), menu(), app("book", "독서노트", { first_record_at: null, last: null })] },
  big: { apps: [app("demo", longApp, { stats: day([], use.map(n => n * 4321)) })] },
};
const screens = {
  "app-home": { path: "/apps", app: true, part: "home" }, "app-overview": { path: "/apps/demo", app: true, part: "over" },
  "web-home": { path: "/apps", app: false, part: "home" }, "web-overview": { path: "/apps/demo", app: false, part: "over" },
  "web-issue": { path: "/apps/demo/issues/example", app: false },
};

const four = Object.keys(screens).filter(name => screens[name].part);

/* ---------- 도구 ---------- */

const results = [], measured = {};
function check(id, ok, detail = "") {
  results.push({ id, ok: !!ok, ...(detail !== "" && { detail: String(detail) }) });
  if (!ok) console.log("실패 " + id + (detail !== "" ? " · " + detail : ""));
}
const define = { "import.meta.env.VITE_SUPABASE_URL": JSON.stringify("https://example.supabase.co"), "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY": JSON.stringify("sb_publishable_qa_local_only"),
  "import.meta.env.VITE_GITHUB_APP_SLUG": JSON.stringify("qa-only"), "import.meta.env.VITE_INGEST_URL": JSON.stringify("https://ingest.ship-and-ping.invalid") };
async function serve(root, dist) {
  const common = { root, configFile: resolve(root, "vite.config.ts"), logLevel: "error", define };
  await build({ ...common, build: { outDir: dist, emptyOutDir: true } });
  const server = await preview({ ...common, build: { outDir: dist }, preview: { host: "127.0.0.1", port: 0 } });
  return { server, origin: "http://127.0.0.1:" + server.httpServer.address().port };
}
/** 실제 서버(PostgREST)처럼 거르고, order대로 늘어놓고, offset과 limit만큼만 준다. total은 자르기 전 개수다. */
function select(list, q) {
  const order = (q.get("order") ?? "").split(",").filter(Boolean).map(part => part.split("."));
  const all = list.filter(row => ["status", "id"].every(key => !q.get(key)?.startsWith("eq.") || row[key] === q.get(key).slice(3)))
    .sort((a, b) => { for (const [key, way] of order) if (a[key] !== b[key]) return (a[key] < b[key] ? -1 : 1) * (way === "desc" ? -1 : 1); return 0; });
  const from = Number(q.get("offset") ?? 0);
  return { rows: all.slice(from, from + Number(q.get("limit") ?? 1000)), total: all.length };
}
/** 한 화면을 연다. live의 값을 바꾸면 다음 읽기부터 새 답을 준다. delay는 답마다 기다리는 시간(ms). */
async function open(origin, screen, state, { width = 390, height = tall(width), colorScheme = "light", large = false, calm = false, delay = 0, ready = true } = {}) {
  const { path, app: appMode } = screens[screen], phone = width < 700;
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, colorScheme, hasTouch: phone, isMobile: phone && large,
    reducedMotion: calm ? "reduce" : "no-preference", locale: "ko-KR", timezoneId: "Asia/Seoul", serviceWorkers: "block" });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  await page.clock.setFixedTime(new Date(now));
  await page.addInitScript(appMode => { if (appMode) sessionStorage.setItem("ship-ping-app-mode", "1"); window.qaHops = 0;
    document.addEventListener("animationstart", e => { if (e.animationName.startsWith("sheep-react")) window.qaHops++; }); }, appMode);
  await mockPage(page, "ok", true, origin);
  const live = { ...(states[state] ?? extra[state]), calls: [] };
  await page.route("https://example.supabase.co/rest/v1/**", async route => {
    const url = new URL(route.request().url()), table = url.pathname.split("/").pop(), q = url.searchParams, method = route.request().method();
    if (method !== "OPTIONS") live.calls.push(method + " " + table);
    if (live.hang) return;
    if (delay) await new Promise(done => setTimeout(done, delay));
    if (live.fail) return route.fulfill({ status: 400, json: { message: "QA" } });
    const id = (q.get("app_id") ?? q.get("id") ?? "").replace("eq.", "") || route.request().postDataJSON()?.target_app, one = live.apps.find(a => a.id === id) ?? live.apps[0];
    const row = a => ({ id: a.id, name: a.name, url: null, created_at: a.created_at, first_record_at: a.first_record_at });
    if (table === "apps") return route.fulfill({ json: route.request().headers().accept?.includes("vnd.pgrst.object") ? row(one) : live.apps.map(row) });
    if (table === "incidents") {
      const own = one.features ?? features, { rows, total } = select(one.incidents, q);
      return route.fulfill({ json: rows.map(i => q.get("select")?.includes("features(") ? { ...i, features: own.find(f => f.id === i.feature_id) ?? null } : i),
        headers: { "content-range": (rows.length ? "0-" + (rows.length - 1) : "*") + "/" + total, "access-control-expose-headers": "content-range" } });
    }
    const own = { ai_report: null, features: one?.features ?? features, stats_5m: one?.stats, app_versions: one?.last ? [{ version: "v1.0", first_seen_at: hourly(300), last_seen_at: one.last }] : [],
      server_series: one?.last ? [{ slot: 0, peaks: { system_cpu_pct: 28, mem_used_pct: 62, process_mem_mb: 210 } }] : [] }[table];
    return own === undefined ? route.fallback() : route.fulfill({ json: own });
  });
  await page.goto(origin + path, { waitUntil: "domcontentloaded" });
  if (large) await page.addStyleTag({ content: "html { font-size: 200% !important }" });
  if (ready && !live.hang) await page.locator(".ax-hero h2, .wi-say h1, .ax-empty h2, .sp-error :is(h1, h2)").first().waitFor();
  if (live.hang) await page.getByText("평소보다 오래 걸리고 있어요.").waitFor();
  if (live.offline) { await context.setOffline(true); await page.getByText("인터넷이 끊겼어요.").waitFor(); }
  if (live.unread) { live.fail = true; await page.evaluate(() => window.dispatchEvent(new Event("online"))); await page.getByText("새 기록을 불러오지 못했어요.").first().waitFor(); }
  return { page, context, live };
}
/** 끝나는 움직임이 모두 끝날 때까지 */
const settle = page => page.evaluate(() => Promise.all(document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))));
const shot = (page, file, full = false) => page.screenshot({ path: join(keep.test(file) ? out : spare, file + ".png"), caret: "hide", scale: "css", fullPage: full });
async function until(ready, most = 4000) {
  for (const end = Date.now() + most; Date.now() < end; await new Promise(done => setTimeout(done, 30))) if (await ready()) return true;
  return false;
}
const heading = page => page.evaluate(() => (document.querySelector(".ax-hero h2, .ws .wi-say h1, .ax-empty h2, .sp-error :is(h1, h2)")?.textContent ?? "").replace(/\s+/g, " ").trim());
const sky = page => page.evaluate(() => document.querySelector(".ax-sky")?.className.match(/is-(\w+)/)?.[1]);

/** 옆 넘침, 본문 밖으로 나감, 글 잘림, 44px보다 작은 누르는 곳, 형제끼리 겹침 */
const problems = page => page.evaluate(() => {
  const found = [], root = document.querySelector(".ax .ax-body") ?? document.querySelector(".ws");
  const seen = el => el.getClientRects().length && !el.closest("[inert], .sp-vh, .skip, details:not([open]) > :not(summary)") && getComputedStyle(el).visibility !== "hidden";
  const name = el => (el.className?.baseVal ?? el.className ?? "") + ":" + el.textContent.trim().slice(0, 14);
  if (document.documentElement.scrollWidth > innerWidth) found.push("옆 넘침 " + document.documentElement.scrollWidth);
  for (const el of root.querySelectorAll("*")) {
    if (!seen(el) || el.closest("svg, .ax-sky") || (el.closest("thead") && getComputedStyle(el.closest("thead")).position === "absolute")) continue;
    const r = el.getBoundingClientRect();
    if (r.width && (r.left < -1 || r.right > innerWidth + 1)) found.push("화면 밖 " + name(el));
    const own = [...el.childNodes].some(n => n.nodeType === 3 && n.data.trim());
    if (own && !el.matches("select") && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 2) && getComputedStyle(el).overflow !== "visible") found.push("글 잘림 " + name(el));
    if (el.matches(".ax-btn, .ax-line, .ws-line, .ws-cols a, .ax-sec :is(a, button), .ws-side .button, .wi-link") && r.height < 43.5) found.push("작은 단추 " + name(el) + " " + Math.round(r.height));
  }
  const groups = [root, ...root.querySelectorAll(".wi-in, .ax-hero, .wi-hero, .wi-say, .ws-top, .ax-sec, .ax-lines, .ax-line, .ax-tx, .ws-lines, .ws-line, .ws-cols, .ws-cols > section, .ws-side, .ws-sec, .ws-pair, .ws-stack")];
  for (const group of groups) {
    const all = [...group.children].filter(el => seen(el) && getComputedStyle(el).position !== "absolute").map(el => [el, el.getBoundingClientRect()]).filter(([, r]) => r.width && r.height);
    all.forEach(([a, p], n) => all.slice(n + 1).forEach(([b, q]) => { if (q.top < p.bottom - 1 && q.bottom > p.top + 1 && q.left < p.right - 1 && q.right > p.left + 1) found.push("겹침 " + name(a) + " / " + name(b)); }));
  }
  return [...new Set(found)];
});
/** 글자 줄마다 글자를 투명하게 하고 찍은 바탕의 모든 점과 견준 가장 낮은 대비 */
async function contrast(page) {
  const texts = await page.evaluate(() => [...document.querySelectorAll(".ax .ax-body *, .ax .ax-top *, .ws *")].filter(el => !el.closest("svg, .sp-vh, .skip, [inert], select, :disabled, .ax-tip, details:not([open]) > :not(summary)"))
    .flatMap(el => [...el.childNodes].filter(n => n.nodeType === 3 && n.data.trim()).flatMap(node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return [...range.getClientRects()].filter(r => r.width > 1 && [r.top + 1, r.bottom - 1].every(y => [r.left + 1, r.right - 1].every(x => { const top = document.elementFromPoint(x, y); return top && (el.contains(top) || top.contains(el)); })))
        .map(r => ({ name: node.data.trim().slice(0, 16), color: getComputedStyle(el).color, x: r.x, y: r.y, w: r.width, h: r.height }));
    })));
  const style = await page.addStyleTag({ content: "* { -webkit-text-fill-color: transparent !important; text-decoration-color: transparent !important } :is(.ax, .ws) svg { visibility: hidden !important }" });
  const image = (await page.screenshot({ caret: "hide", scale: "css" })).toString("base64");
  await style.evaluate(el => el.remove());
  const low = await page.evaluate(async ([image, texts]) => {
    const img = new Image();
    img.src = "data:image/png;base64," + image;
    await img.decode();
    const c = Object.assign(document.createElement("canvas"), { width: img.width, height: img.height }).getContext("2d", { willReadFrequently: true });
    c.drawImage(img, 0, 0);
    const light = ([r, g, b]) => [r, g, b].map(v => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((sum, v, n) => sum + v * [.2126, .7152, .0722][n], 0);
    return texts.map(t => {
      const mine = light(t.color.match(/[\d.]+/g).map(Number)), px = c.getImageData(Math.max(0, t.x), Math.max(0, t.y), Math.max(1, t.w), Math.max(1, t.h)).data;
      let worst = 21;
      for (let n = 0; n < px.length; n += 4) { const back = light(px.slice(n, n + 3)); worst = Math.min(worst, (Math.max(mine, back) + .05) / (Math.min(mine, back) + .05)); }
      return { name: t.name, ratio: +worst.toFixed(2) };
    }).sort((a, b) => a.ratio - b.ratio)[0];
  }, [image, texts]);
  return low ?? { name: "글 없음", ratio: 0 };
}

/* ---------- 상태마다 ---------- */

const jobs = [], lone = [];
const job = (id, run) => { if (id.includes(only)) jobs.push([id, run]); };
const alone = (id, run) => { if (id.includes(only)) lone.push([id, run]); };
for (const [screen, { part }] of Object.entries(screens)) for (const [name, want] of Object.entries(states)) if (want[part])
  job(`${screen} ${name}`, async all => {
    // 한 번 열어 폭과 색만 바꾼다. 상태마다 열 번 열지 않아 빨리 끝난다
    const { page, context } = await open(after.origin, screen, name);
    for (const width of widths) for (const colorScheme of ["light", "dark"]) {
    const id = `${all} ${width} ${colorScheme}`;
    await page.setViewportSize({ width, height: tall(width) });
    await page.emulateMedia({ colorScheme });
    await settle(page);
    const [title, wantSky, button, goal] = want[part];
    check(id + " 제목", await heading(page) === title, await heading(page));
    check(id + " 하늘", await sky(page) === wantSky, await sky(page));
    const filled = page.locator(".ax-cta .ax-btn");
    check(id + " 진한 단추", button ? await filled.count() === 1 && await filled.textContent() === button && (await filled.getAttribute("href")).endsWith("/" + goal) : await filled.count() === 0, await filled.count() ? await filled.first().getAttribute("href") : "없음");
    if (want.text && (part === "home" || ["offline", "unread", "error", "loading", "many", "halted"].includes(name))) check(id + " 보조 글", (await page.locator("main").textContent()).includes(want.text));
    if (part === "over") {
      const bars = await page.evaluate(() => [document.querySelectorAll(".ax-bars i").length, document.querySelectorAll(".ax-bars i.is-bad").length]);
      check(id + " 막대", bars[0] === want.bars && (want.bad == null || bars[1] === want.bad), bars.join());
    }
    // 문제나 모르는 것이 있으면 첫 문장이 괜찮다고 하지 않는다. 새로 읽지 못했으면 앱 줄도 그렇다
    const claims = (await page.locator(".ax-hero, .wi-hero").allTextContents()).join().match(/잘 돌아가|괜찮아요|모두 성공/g) ?? [];
    if (["offline", "unread"].includes(name) || part === "home") claims.push(...((await page.locator("main").textContent()).match(/괜찮아요|잘 돌아가/g) ?? []));
    // 홈은 실패 비율과 사용 수를 모르므로 맑은 하늘에서도 열린 문제가 없다고만 한다
    if (wantSky !== "clear" || part === "home") check(id + " 괜찮다고 하지 않음", !claims.length, claims.join());
    const found = await problems(page);
    check(id + " 넘침, 겹침 없음", !found.length, found.slice(0, 4).join(", "));
    const low = await contrast(page);
    check(id + " 대비 4.5 이상", low.ratio >= 4.5, low.name + " " + low.ratio);
    await shot(page, `${screen}-${name}-${width}-${colorScheme}`);
    }
    await context.close();
  });

/* ---------- 상황 ---------- */

for (const screen of ["app-home", "web-home", "app-overview", "web-overview"]) job("S1 " + screen + " 문제 보기로 그 문제에 간다", async id => {
  const { page, context } = await open(after.origin, screen, "one", { width: screen.startsWith("app") ? 390 : 1280 });
  const b = await page.locator(".ax-cta .ax-btn").boundingBox(), view = page.viewportSize();
  check(id + " 첫 화면 안에 단추", b.y + b.height <= view.height - (screen.startsWith("app") ? 80 : 0), Math.round(b.y + b.height));
  await page.locator(".ax-cta .ax-btn").click();
  await page.waitForURL("**/apps/demo/issues/example");
  check(id + " 주소", true);
  await context.close();
});
for (const screen of four) for (const state of ["long", "big"]) for (const colorScheme of ["light", "dark"]) job(`S3 ${screen} ${state} 320 글자 200% ${colorScheme}`, async id => {
  const { page, context } = await open(after.origin, screen, state, { width: 320, height: 640, large: true, colorScheme });
  await settle(page);
  const found = await problems(page);
  check(id + " 넘침, 겹침 없음", !found.length, found.slice(0, 5).join(", "));
  if (state === "long") {
    check(id + " 가장 급한 문제가 단추", (await page.locator(".ax-cta .ax-btn").getAttribute("href")).endsWith("/issues/p6"));
    check(id + " 이름이 잘리지 않음", await page.evaluate(name => document.querySelector("main").textContent.includes(name), longFeature));
  }
  if (colorScheme === "light") await shot(page, `S3-${screen}-${state}-320-200`, true);
  await context.close();
});
job("급한 순서 목록", async id => {
  const { page, context } = await open(after.origin, "app-home", "many");
  const rows = () => page.locator("#ax-open-list a").evaluateAll(all => all.map(a => a.href.split("/").pop()));
  check(id + " 처음에는 셋, 급한 것 먼저", (await rows()).length === 3 && (await rows())[0] === "p6", (await rows()).join());
  await page.getByRole("button", { name: "모두 보기 13" }).click();
  check(id + " 모두 펼침", (await rows()).length === 13);
  await context.close();
});
for (const screen of ["app-home", "app-overview", "web-overview"]) job("기록 끊김 목록 " + screen, async id => {
  const { page, context } = await open(after.origin, screen, "silent", { width: screen.startsWith("app") ? 390 : 1280 });
  const rows = (await page.locator("#ax-open-list a, .open-issues a").allTextContents()).join(" / ");
  check(id + " 앱 전체의 일로 부름", rows.includes("앱의 살아 있음 신호가 끊겼어요") && !rows.includes("기능의"), rows);
  await context.close();
});
for (const screen of four) job("상태 바뀜 " + screen, async id => {
  const { page, context, live } = await open(after.origin, screen, "one", { width: screen.startsWith("app") ? 390 : 1280 });
  await settle(page);
  const button = page.locator(".ax-cta .ax-btn");
  await button.focus();
  live.apps = states.ok.apps;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  check(id + " 하늘이 바뀜", await until(async () => await sky(page) === "clear"));
  check(id + " 사라진 단추의 초점", await until(() => page.evaluate(() => document.activeElement !== document.body && document.activeElement?.tagName !== "BODY")), await page.evaluate(() => document.activeElement?.tagName));
  check(id + " 낭독기에 알림", await until(() => page.evaluate(() => [...document.querySelectorAll("[role=status]")].some(el => /열린 문제가 없어요|모두 성공했어요/.test(el.textContent)))));
  await context.close();
});
job("막대 읽기와 양 누르기", async id => {
  for (const [screen, width] of [["app-overview", 390], ["web-overview", 1280]]) {
    const { page, context } = await open(after.origin, screen, "one", { width });
    await settle(page);
    const slider = page.locator(".ax-bars");
    await slider.focus();
    await page.keyboard.press("End");
    check(`${id} ${screen} 키보드`, await slider.getAttribute("aria-valuetext") === "오후 6시부터 23번 중 6번 실패", await slider.getAttribute("aria-valuetext"));
    check(`${id} ${screen} 말풍선`, await until(() => page.evaluate(() => !!document.querySelector(".ax-tip.is-on"))));
    await slider.blur();
    await page.locator("button.ax-hero-sheep").click();
    check(`${id} ${screen} 양이 뜀`, await until(() => page.evaluate(() => window.qaHops > 0)));
    await context.close();
    const calm = await open(after.origin, screen, "one", { width, calm: true });
    await calm.page.locator("button.ax-hero-sheep").click();
    await calm.page.waitForTimeout(150);
    check(`${id} ${screen} 동작 줄이기에서는 뛰지 않음`, await calm.page.evaluate(() => window.qaHops) === 0);
    await calm.context.close();
  }
});
job("웹 기간 바꾸기", async id => {
  const { page, context } = await open(after.origin, "web-overview", "ok", { width: 1280 });
  await page.getByRole("button", { name: "7일" }).click();
  check(id + " 제목의 기간", await until(async () => (await heading(page)).startsWith("최근 7일")), await heading(page));
  await context.close();
});
job("늦어질 때", async id => {
  for (const screen of four) {
    const { page, context } = await open(after.origin, screen, "loading", { width: screen.startsWith("app") ? 390 : 1280 });
    await context.setOffline(true);
    check(`${id} ${screen} 끊긴 것을 말함`, await until(async () => (await page.locator("main").textContent()).includes("인터넷이 끊겼어요. 다시 연결하면 저절로 불러와요.")));
    await context.close();
  }
});
// V2-T18에서 이어받은 것: 웹 문제 화면에서 칸을 접은 뒤 창 높이가 바뀌면 165~469px 밀렸다
for (const [width, height, next] of [[1280, 800, 900], [1280, 800, 700], [1280, 720, 1000], [800, 900, 1000]]) job(`문제 화면 접은 뒤 창 높이 ${width} ${height}에서 ${next}`, async id => {
  const moved = {};
  for (const [phase, { origin }] of [["before", before], ["after", after]]) {
    const { page, context } = await open(origin, "web-issue", "one", { width, height });
    const button = page.locator('button[aria-controls="wi-fix"]');
    await button.click();
    await settle(page);
    await page.evaluate(() => scrollTo(0, 1e6));
    const y = () => button.evaluate(el => el.getBoundingClientRect().top);
    await button.evaluate(el => scrollBy(0, el.getBoundingClientRect().top - 60));
    await button.evaluate(el => el.click());
    await settle(page);
    await page.waitForTimeout(450);
    const from = await y();
    await page.setViewportSize({ width, height: next });
    await page.waitForTimeout(200);
    moved[phase] = Math.round(Math.abs(await y() - from));
    await context.close();
  }
  measured.resize = { ...measured.resize, [`${width}x${height} → ${next}`]: moved };
  check(id + " 밀리지 않음", moved.after <= 2, moved.after + "px");
});

job("문제 화면 스크롤하는 동안 주소창이 접힐 때", async id => {
  // 휴대폰은 스크롤과 함께 주소창이 접히며 innerHeight가 커진다. 그때 옮긴 자리가 되돌아가면 안 된다
  const { page, context } = await open(after.origin, "web-issue", "one", { width: 390 });
  const button = page.locator('button[aria-controls="wi-fix"]');
  await button.click();
  await settle(page);
  await button.evaluate(el => scrollTo(0, el.getBoundingClientRect().top + scrollY - 200));
  await page.waitForTimeout(100);
  // 아래로 더 갈 곳이 있는 자리에서 시작한다
  await page.evaluate(() => scrollTo(0, Math.min(scrollY, document.documentElement.scrollHeight - innerHeight - 200)));
  await page.waitForTimeout(100);
  const from = await page.evaluate(() => scrollY);
  await page.evaluate(() => { Object.defineProperty(window, "innerHeight", { value: innerHeight + 56, configurable: true }); scrollBy(0, 60); });
  await page.waitForTimeout(150);
  const moved = await page.evaluate(() => scrollY) - from;
  check(id + " 옮긴 자리를 지킴", moved === 60, moved + "px");
  await context.close();
});

/* ---------- 전후 비교(M5): 같은 가짜 데이터, 답마다 80ms ---------- */

const samples = 7;
// 다른 검사와 섞이지 않게 먼저, 네 화면을 나란히 잰다. 전과 후를 번갈아 열어 조건을 같게 한다
for (const [screen, width] of [["app-home", 390], ["app-overview", 390], ["web-home", 1280], ["web-overview", 1280]]) alone("M5 전후 비교 " + screen, async () => {
  const id = "M5 전후 비교";
  for (const state of ["ok", "one"]) {
    const row = {};
    const times = { before: [], after: [] };
    for (let n = 0; n < samples; n++) for (const [phase, { origin }] of n % 2 ? [["after", after], ["before", before]] : [["before", before], ["after", after]]) {
      const { page, context, live } = await open(origin, screen, state, { width, delay: 80, ready: false });
      // 첫 내용: 불러오는 뼈대가 아니라 받은 앱 이름이나 상태가 글로 보이는 때
      times[phase].push(await page.evaluate(() => new Promise(done => { const look = () => document.querySelector(".ax-sum strong, .ax-ok strong, .ax-hero h2, .mine-sum h2, .hero-card h2, .ws .wi-say h1") ? done(performance.now()) : requestAnimationFrame(look); look(); })));
      if (!n) {
        await page.waitForTimeout(600);
        await settle(page);
        row[phase] = { requests: live.calls.length, calls: live.calls.map(c => c.split(" ")[1]).sort().join(" "), ...await page.evaluate(() => {
          const shown = el => !el.closest("[inert], .sp-vh, .skip, svg, [aria-hidden=true]:not(.ax-axis), details:not([open]) > :not(summary)") && getComputedStyle(el).visibility !== "hidden" && getComputedStyle(el).opacity !== "0";
          const inView = r => r.width && r.height && r.top < innerHeight && r.bottom > 0;
          let chars = 0;
          const walk = document.createTreeWalker(document.querySelector("main"), NodeFilter.SHOW_TEXT);
          for (let node = walk.nextNode(); node; node = walk.nextNode()) {
            const range = document.createRange();
            range.selectNodeContents(node);
            if (shown(node.parentElement) && inView(range.getBoundingClientRect())) chars += node.data.replace(/\s/g, "").length;
          }
          return { chars, targets: [...document.querySelectorAll("main :is(a[href], button, summary, select, [role=slider])")].filter(el => shown(el) && inView(el.getBoundingClientRect())).length };
        }) };
        await shot(page, `${phase}-${screen}-${state}-${width}`);
      }
      await context.close();
    }
    const mid = list => Math.round([...list].sort((a, b) => a - b)[Math.floor(list.length / 2)]);
    for (const phase of ["before", "after"]) row[phase].firstContentMs = mid(times[phase]);
    measured[`${screen} ${state}`] = row;
    check(`${id} ${screen} ${state} 요청 수가 늘지 않음`, row.after.requests <= row.before.requests, `${row.before.requests} → ${row.after.requests}`);
    check(`${id} ${screen} ${state} 첫 내용 시간이 늘지 않음`, row.after.firstContentMs <= row.before.firstContentMs + 30, `${row.before.firstContentMs} → ${row.after.firstContentMs}ms`);
  }
  measured.samples = samples;
});

/* ---------- 돌리기 ---------- */

const started = Date.now();
await Promise.all([out, spare, "node_modules/.cache"].map(dir => mkdir(dir, { recursive: true })));
const temp = await mkdtemp(resolve("node_modules/.cache/t19-"));
let browser, before, after;
try {
  const root = join(temp, "before");
  await mkdir(root);
  execFileSync("tar", ["-xf", "-"], { cwd: root, input: execFileSync("git", ["archive", "--format=tar", baseCommit, "web", "worker/src"], { cwd: resolve(".."), maxBuffer: 1 << 30 }) });
  [before, after] = await Promise.all([serve(join(root, "web"), join(temp, "dist-before")), serve(process.cwd(), join(temp, "dist-after"))]);
  // 브라우저 하나는 그림 찍기를 줄 세운다. 셋에 나눠 열어 함께 찍는다(V2-T19)
  const pool = await Promise.all([1, 2, 3].map(() => chromium.launch({ channel: "chrome" }).catch(() => chromium.launch())));
  let turn = 0;
  browser = { newContext: options => pool[turn++ % pool.length].newContext(options), close: () => Promise.all(pool.map(one => one.close())) };
  const run = async ([id, task]) => { try { await task(id); } catch (cause) { check(id + " 끝까지 돌기", false, String(cause.message ?? cause).split("\n").slice(0, 3).join(" ")); } };
  const ready = Date.now();
  await Promise.all(lone.map(run));
  console.log(`빌드 ${Math.round((ready - started) / 1000)}초, 전후 비교 ${Math.round((Date.now() - ready) / 1000)}초`);
  await Promise.all(Array.from({ length: 12 }, async () => { while (jobs.length) await run(jobs.shift()); }));
} finally {
  await browser?.close();
  await Promise.all([before, after].map(s => s?.server.close()));
  await rm(temp, { recursive: true, force: true });
}
results.sort((a, b) => a.id.localeCompare(b.id, "ko"));
const failed = results.filter(r => !r.ok), seconds = Math.round((Date.now() - started) / 1000);
if (!only) await writeFile(join(out, "index.json"), JSON.stringify({ captured_with: "qa/t19-home-overview.mjs", baseCommit, fixed_time: now, checks: results.length, failed: failed.map(r => r.id), measured }, null, 2) + "\n");
console.log(JSON.stringify(measured, null, 1));
console.log(`검사 ${results.length}개 가운데 실패 ${failed.length}개, ${seconds}초`);
if (failed.length) process.exit(1);
