// V2-T8 앱을 켤 때, 느릴 때, 인터넷이 없을 때, 화면 오류, 설정 탭을 빌드한 화면으로 열어 검사하고 찍는다.
// 실행: web/에서 npm run build && node qa/t8-app-launch.mjs
//   --base <폴더>: origin/main을 같은 방법으로 빌드한 폴더. 브라우저 탭 첫 화면 픽셀과 첫 화면 용량을 비교한다
//   --frames-base <폴더>: 바꾸기 전 판(31291cb)을 같은 방법으로 빌드한 폴더. CPU 4배에서 켜는 장면 프레임과 첫 화면 용량을 비교한다
//   T8_ONLY=S1,cpu4 처럼 주면 그 장면만 돈다. T8_DIFF_DIR=<폴더>를 주면 S2 픽셀 비교가 다를 때 두 그림을 그 폴더에 남긴다
//
// - 빌드: npm run build와 같은 설정(vite.config.ts)에 가짜 환경 값만 넣어 임시 폴더에 따로 빌드한다. 실제 키·주소를 쓰지 않는다.
// - 서버: Cloudflare Pages처럼 정적 파일, 확장자 없는 주소(.html은 308로 떼어 냄), SPA 대체, public/_headers의 CSP를 붙여 준다.
//   CSP를 그대로 걸어 인라인 스크립트·style이 막히면 검사가 실패한다.
// - 앱 모드: 안드로이드 앱과 같은 display-mode: standalone이 되도록 Chrome의 --app 창으로 연다(CDP로는 이 조건을 흉내 낼 수 없다).
//   그래서 자바스크립트를 읽기 전 첫 그림(first-paint.css)도 실제 조건으로 그려진다. 데이터는 qa/fixtures.mjs의 가짜 값뿐이다.
// - 결과: docs/design/app-launch-2026-12/*.png, index.json. 검사가 하나라도 실패하면 끝에 모아 알리고 1로 끝난다.
// 그리는 도구는 이 기기의 Chrome(Playwright chrome 채널), 없으면 Playwright Chromium. 윈도우와 리눅스에서 같다.
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { gzipSync } from "node:zlib";
import { chromium } from "playwright";
import { build } from "vite";
import { mockPage, now } from "./fixtures.mjs";

const out = resolve("../docs/design/app-launch-2026-12");
const baseArg = process.argv.indexOf("--base");
const baseDist = baseArg > 0 ? resolve(process.argv[baseArg + 1]) : null;
// --frames-base <폴더>: 바꾸기 전 판(같은 방법으로 빌드한 31291cb)을 함께 띄워 CPU 4배 느린 크롬에서 켜는 장면의 프레임을 비교한다
const framesArg = process.argv.indexOf("--frames-base");
const framesBaseDist = framesArg > 0 ? resolve(process.argv[framesArg + 1]) : null;
const fixtureEnv = {
  VITE_SUPABASE_URL: "https://example.supabase.co",
  VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_qa_local_only",
  VITE_INGEST_URL: "https://ingest.ship-and-ping.invalid",
};
// T8_ONLY=S7,S2 처럼 주면 그 장면만 돈다(고칠 때 빨리 다시 보려고). 비우면 모두.
const only = process.env.T8_ONLY?.split(",");
const want = name => !only || only.includes(name);
const failures = [];
const results = [];
function check(id, ok, detail) {
  results.push({ id, ok: !!ok, detail });
  console.log((ok ? "통과 " : "실패 ") + id + (detail ? " · " + detail : ""));
  if (!ok) failures.push(id + (detail ? " · " + detail : ""));
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- 빌드와 서버 ---------- */

Object.assign(process.env, fixtureEnv);
const dist = await mkdtemp(join(tmpdir(), "ship-ping-t8-"));
// 빌드 결과 묶음에 실제로 들어간 node_modules 패키지를 모아 오픈소스 고지와 맞춰 본다
const bundled = new Set();
const collect = { name: "t8-bundled-packages", generateBundle(_, bundle) {
  for (const chunk of Object.values(bundle)) if (chunk.type === "chunk") for (const id of Object.keys(chunk.modules)) {
    const found = id.replaceAll("\\", "/").match(/node_modules\/((?:@[^/]+\/)?[^/]+)\//g);
    if (found) bundled.add(found.at(-1).replace(/^node_modules\//, "").replace(/\/$/, ""));
  }
} };
await build({ logLevel: "warn", build: { outDir: dist, emptyOutDir: true }, plugins: [collect] });

const types = { ".html": "text/html; charset=utf-8", ".js": "application/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".webmanifest": "application/manifest+json", ".txt": "text/plain; charset=utf-8" };
async function pagesHeaders(dir) {
  const text = await readFile(join(dir, "_headers"), "utf8");
  const block = text.split(/\r?\n/).slice(1).filter(line => /^\s+\S/.test(line)).map(line => line.trim().split(/:\s(.+)/));
  return Object.fromEntries(block.map(([k, v]) => [k, v.replaceAll("https://supabase.invalid", fixtureEnv.VITE_SUPABASE_URL)
    .replaceAll("https://worker.invalid", fixtureEnv.VITE_INGEST_URL)]));
}
async function isFile(path) {
  try { return (await stat(path)).isFile(); } catch { return false; }
}
async function serve(dir, port) {
  const headers = await pagesHeaders(dir);
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    // S5: 서버가 화면 이동 요청에 500을 줄 때. 서비스 워커가 이 응답을 그대로 넘겨야 한다.
    if (url.pathname === "/qa-500") {
      res.writeHead(500, { ...headers, "content-type": types[".html"] });
      return res.end("<!doctype html><meta charset=utf-8><title>500</title><h1>서버 오류 시험 페이지</h1>");
    }
    // --app 창이 처음 여는 빈 화면. 라우트와 가짜 데이터를 건 뒤 진짜 주소로 옮긴다.
    if (url.pathname === "/qa-start") {
      res.writeHead(200, { "content-type": types[".html"] });
      return res.end("<!doctype html><meta charset=utf-8><title>start</title>");
    }
    const path = decodeURIComponent(url.pathname);
    const file = resolve(dir, "." + path);
    if (!file.startsWith(dir + sep) && file !== dir) { res.writeHead(400); return res.end(); }
    // Pages는 /이름.html을 /이름으로 옮긴다(308). 서비스 워커가 저장할 때 이 넘어가기를 거친다.
    if (path.endsWith(".html") && path !== "/index.html" && await isFile(file)) {
      res.writeHead(308, { ...headers, location: path.slice(0, -5) + url.search });
      return res.end();
    }
    let target = (await isFile(file)) ? file : (await isFile(file + ".html")) ? file + ".html" : join(dir, "index.html");
    if (path === "/" ) target = join(dir, "index.html");
    const extra = path === "/sw.js" ? { "cache-control": "no-cache" } : {};
    res.writeHead(200, { ...headers, ...extra, "content-type": types[extname(target)] ?? "application/octet-stream" });
    res.end(await readFile(target));
  });
  await new Promise(r => server.listen(port, "127.0.0.1", r));
  return server;
}
const port = 4188;
const origin = "http://127.0.0.1:" + port;
const server = await serve(dist, port);
const baseServer = baseDist ? await serve(baseDist, port + 1) : null;
const framesBaseServer = framesBaseDist ? await serve(framesBaseDist, port + 2) : null;

/* ---------- 창 ---------- */

// 프레임마다 시작 화면 상태를 적는다. 빈 화면, 양이 튀는지(애니메이션이 처음부터 다시 도는지), 넘어가는 시간을 본다.
function recorder() {
  window.__frames = [];
  window.__csp = [];
  document.addEventListener("securitypolicyviolation", e => window.__csp.push(e.violatedDirective + " " + e.blockedURI));
  let first;
  const tick = () => {
    const l = document.getElementById("launch");
    first ??= l;
    const shown = !!l && l.isConnected && getComputedStyle(l).display !== "none";
    const stage = l?.querySelector(".lc-stage")?.getBoundingClientRect();
    const float = l?.querySelector(".lc-float");
    window.__frames.push({
      t: performance.now(), shown, same: !!l && l === first, state: l?.dataset.state ?? null,
      opacity: shown ? Number(getComputedStyle(l).opacity) : 0,
      rect: stage ? [stage.x, stage.y, stage.width, stage.height] : null,
      ty: float && shown ? new DOMMatrix(getComputedStyle(float).transform).m42 : null,
      anims: shown && l.dataset.state === "leaving" ? l.getAnimations({ subtree: true }).map(a => a.animationName + ":" + a.effect.getTiming().duration) : null,
      home: !!document.querySelector(".ax-top h1"), vw: innerWidth, vh: innerHeight,
    });
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
// 넘어가기 낱장을 찍는 동안만 시작 화면을 지우지 않고 붙잡아 둔다(제품 코드는 그대로, 이 검사 창에서만).
function holdRemoval() {
  const remove = Element.prototype.remove;
  Element.prototype.remove = function () {
    if (this.id === "launch" && window.__holdLaunch) { window.__removedLaunch = this; return; }
    return remove.call(this);
  };
}

let browser;
async function appWindow({ scheme = "light", reduced = false, width = 390, height = 844, host = origin } = {}) {
  const ctx = await chromium.launchPersistentContext("", {
    channel: "chrome", headless: true, args: ["--app=" + host + "/qa-start"],
    viewport: { width, height }, deviceScaleFactor: 2, hasTouch: true, colorScheme: scheme, reducedMotion: reduced ? "reduce" : "no-preference",
    locale: "ko-KR", timezoneId: "Asia/Seoul",
  }).catch(() => chromium.launchPersistentContext("", { headless: true, args: ["--app=" + host + "/qa-start"],
    viewport: { width, height }, deviceScaleFactor: 2, hasTouch: true, colorScheme: scheme, reducedMotion: reduced ? "reduce" : "no-preference",
    locale: "ko-KR", timezoneId: "Asia/Seoul" }));
  const page = ctx.pages()[0] ?? await ctx.newPage();
  await page.waitForURL("**/qa-start");
  await page.waitForLoadState();
  if (!(await page.evaluate(() => matchMedia("(display-mode: standalone)").matches))) throw Error("--app 창이 standalone이 아니에요");
  await ctx.addInitScript(recorder);
  return { ctx, page };
}
async function tab({ scheme = "light", target = origin } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, colorScheme: scheme, reducedMotion: "reduce",
    locale: "ko-KR", timezoneId: "Asia/Seoul", serviceWorkers: "block" });
  await ctx.addInitScript(recorder);
  await ctx.clock.setFixedTime(new Date(now));
  const page = await ctx.newPage();
  return { ctx, page, target };
}
// CPU 4배 느린 크롬에서 켜는 장면(시작 화면이 보이고 넘어가기 전까지)의 프레임 간격. 가벼운 rAF 기록만 쓴다(recorder는 매 프레임 스타일을 읽어 무겁다)
function frameTimer() {
  window.__ft = [];
  const tick = t => {
    const l = document.getElementById("launch");
    window.__ft.push([t, !!l && l.isConnected && !l.dataset.state]);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
async function launchFrames(host) {
  const { ctx, page } = await appWindow({ host });
  await ctx.addInitScript(frameTimer);
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await mockPage(ctx, "normal", true, host);
  await delayAuth(ctx, () => sleep(2000));
  await ctx.route(host + "/assets/*.js", async route => { await sleep(500); return route.fallback(); });
  await page.goto(host + "/apps");
  await page.locator(".ax-top h1").waitFor({ timeout: 30000 });
  await sleep(300);
  const ft = await page.evaluate(() => window.__ft);
  await ctx.close();
  const a = ft.findIndex(f => f[1]), b = ft.findLastIndex(f => f[1]);
  const times = ft.slice(a, b + 1).map(f => f[0]);
  const gaps = times.slice(1).map((t, i) => t - times[i]).sort((x, y) => x - y);
  const span = times.at(-1) - times[0];
  return { span: Math.round(span), frames: times.length, fps: +(1000 * (times.length - 1) / span).toFixed(1),
    p95: +gaps[Math.floor(gaps.length * .95)].toFixed(1), long: gaps.filter(g => g > 34).length, max: +gaps.at(-1).toFixed(1) };
}
const median = list => Object.fromEntries(Object.keys(list[0]).map(k => [k, list.map(r => r[k]).sort((x, y) => x - y)[Math.floor(list.length / 2)]]));
let cpu4 = null;

// 로그인 확인을 늦추거나 붙잡는다: 저장된 토큰을 만료로 바꿔 Supabase가 새 토큰을 받으러 가게 하고, 그 요청에 늦게 답한다.
async function delayAuth(ctx, gate) {
  await ctx.addInitScript(() => {
    const key = "sb-example-auth-token";
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    if (saved) localStorage.setItem(key, JSON.stringify({ ...saved, expires_at: 1 }));
  });
  await ctx.route("https://example.supabase.co/auth/v1/token**", async route => {
    await gate();
    const user = { id: "qa-member", email: "demo@example.invalid", created_at: "2026-11-25T09:00:00Z", app_metadata: { provider: "email" },
      user_metadata: { ship_ping_visited: true, ship_ping_password_set: true } };
    return route.fulfill({ json: { access_token: "qa-local-only", refresh_token: "qa-local-only", expires_in: 3600, expires_at: 2100000000, token_type: "bearer", user } });
  });
}
const frames = page => page.evaluate(() => window.__frames);
const csp = page => page.evaluate(() => window.__csp);
async function shot(page, name, meta) {
  await page.evaluate(() => document.fonts?.ready);
  const file = name + ".png";
  await page.screenshot({ path: resolve(out, file) });
  made.push({ file, ...meta });
}
const made = [];
// S6용 가짜 앱 목록: 이름이 글자가 아니라 이름을 그리는 부품이 오류를 낸다. 값 안의 글은 화면·콘솔에 나오면 안 된다.
const brokenApps = route => route.fulfill({ json: [{ id: "demo", name: { broken: "qa-secret-fixture" }, first_record_at: now, created_at: now }] });

// 글자와 바탕의 대비(WCAG 2.x). 바탕은 조상 가운데 처음 칠해진 색.
async function contrast(page, selectors) {
  return page.evaluate(selectors => {
    const rgb = value => (value.match(/[\d.]+/g) ?? []).map(Number);
    const lum = ([r, g, b]) => [r, g, b].map(v => (v /= 255) <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((s, v, i) => s + v * [.2126, .7152, .0722][i], 0);
    return selectors.map(selector => {
      const el = document.querySelector(selector);
      if (!el) return [selector, 0];
      let bg = el, color;
      while (bg && (color = rgb(getComputedStyle(bg).backgroundColor), color.length < 3 || color[3] === 0)) bg = bg.parentElement;
      const back = bg ? color : rgb(getComputedStyle(document.documentElement).backgroundColor);
      const [a, b] = [lum(rgb(getComputedStyle(el).color)), lum(back)].sort((x, y) => y - x);
      return [selector, Math.round((a + .05) / (b + .05) * 100) / 100];
    });
  }, selectors);
}
// 글자 200%(기본 글자 32px) · 폭 320에서 가로로 넘치거나 잘리는 글자가 없는지.
async function fits(page, selectors) {
  return page.evaluate(selectors => {
    const wide = document.documentElement.scrollWidth > innerWidth + 1;
    const cut = selectors.flatMap(s => [...document.querySelectorAll(s)]).filter(el => {
      const r = el.getBoundingClientRect();
      return r.left < -1 || r.right > innerWidth + 1 || el.scrollWidth > el.clientWidth + 1;
    }).map(el => el.className || el.tagName);
    return { wide, cut, font: getComputedStyle(document.documentElement).fontSize };
  }, selectors);
}

/* 큰 글자에서 첫 화면(스크롤하지 않은 상태)에 그림 전체와 안내 제목의 윗부분이 보이고, 마지막 요소(단추)는 스크롤로 닿는지.
   그림은 목록에서 처음 찾은 요소(변형이 적용된 실제 칸). 위로 잘리거나(top < 0) 아래로 밀리면(bottom > 화면 높이) 실패다 */
async function firstView(page, pictures, title, last) {
  return page.evaluate(async ([pictures, title, last]) => {
    const pic = pictures.map(s => document.querySelector(s)).find(Boolean);
    const box = el => { const r = el.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom) }; };
    const p = pic ? box(pic) : null;
    const t = box(document.querySelector(title));
    const picOk = !!p && p.top >= -1 && p.bottom <= innerHeight + 1;
    const titleOk = t.top >= 0 && t.top < innerHeight - 8;
    const end = document.querySelector(last);
    end.scrollIntoView({ block: "end" });
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const e = box(end);
    const lastOk = e.top >= 0 && e.bottom <= innerHeight + 1;
    for (const el of document.querySelectorAll("*")) if (el.scrollTop) el.scrollTop = 0;
    scrollTo(0, 0);
    return { ok: picOk && titleOk && lastOk, detail: `그림 ${p ? p.top + "~" + p.bottom : "없음"}, 제목 위 ${t.top}, 단추 스크롤 뒤 ${e.top}~${e.bottom}, 화면 ${innerHeight}` };
  }, [pictures, title, last]);
}

try {
  await mkdir(out, { recursive: true });
  {
    const notices = "\n" + (await readFile(resolve(dist, "third-party-notices.txt"), "utf8")).replaceAll("\r\n", "\n");
    const missing = [];
    for (const name of [...bundled].sort()) {
      const { version } = JSON.parse(await readFile(resolve("node_modules", name, "package.json"), "utf8"));
      if (!notices.includes("\n" + name + " " + version + "\n")) missing.push(name + " " + version);
    }
    check("오픈소스 고지에 빌드 묶음에 든 패키지가 모두 있다", bundled.size > 0 && !missing.length, `묶음 ${[...bundled].sort().join(", ")} · 빠짐 ${missing.join(", ") || "없음"}`);
  }
  browser = await chromium.launch({ channel: "chrome" }).catch(() => chromium.launch());

  for (const scheme of ["light", "dark"]) {
    /* S1: 자바스크립트와 로그인 확인을 1초씩 늦춰 켠다 */
    if (want("S1")) {
      const { ctx, page } = await appWindow({ scheme });
      await mockPage(ctx, "normal", true, origin);
      await delayAuth(ctx, () => sleep(1000));
      await ctx.route(origin + "/assets/*.js", async route => { await sleep(1000); return route.fallback(); });
      await page.goto(origin + "/apps");
      await page.locator(".ax-top h1").waitFor({ timeout: 15000 });
      await page.waitForFunction(() => !document.getElementById("launch"), null, { timeout: 3000 });
      await sleep(200);
      const list = await frames(page);
      const firstLaunch = list.findIndex(f => f.rect);
      const seen = list.slice(firstLaunch);
      const blank = seen.filter(f => !f.shown && !f.home).length;
      const r = list[firstLaunch].rect;
      const centered = Math.abs(r[0] + r[2] / 2 - list[firstLaunch].vw / 2) < .6 && Math.abs(r[1] + r[3] / 2 - list[firstLaunch].vh / 2) < .6;
      check(`S1 ${scheme} 첫 프레임부터 양이 화면 가운데 512/3 칸에 보인다`, list[firstLaunch].shown && centered && Math.abs(r[2] - 512 / 3) < .6,
        `칸 ${r.map(v => v.toFixed(1)).join(",")}`);
      check(`S1 ${scheme} 빈 화면 프레임이 없다`, blank === 0, `빈 프레임 ${blank}/${seen.length}`);
      const waiting = seen.filter(f => f.shown && !f.state);
      // 튐: 떠오르기가 낼 수 있는 빠르기(10px를 1.6초에, 곡선의 가장 가파른 곳 약 1.6배 = 0.01px/ms)의 두 배를 넘게 한 번에 움직이거나,
      // 커지던 양이 작아지거나, 가로 가운데에서 벗어나면 튄 것으로 본다. 프레임이 늦게 와도 시간으로 나누어 본다
      const jumps = waiting.slice(1).filter((f, i) => Math.abs(f.ty - waiting[i].ty) > .5 + .02 * (f.t - waiting[i].t)).length;
      const moved = waiting.some((f, i) => Math.abs(f.rect[0] + f.rect[2] / 2 - f.vw / 2) > .5 || (i > 0 && f.rect[2] < waiting[i - 1].rect[2] - .5));
      const lift = Math.max(...waiting.map(f => -f.ty));
      const grown = waiting.find(f => Math.abs(f.rect[2] - 512 / 3 * 1.55) < .6);
      check(`S1 ${scheme} 기다리는 동안 양이 떠오른다(최대 10px)`, lift > 2 && lift <= 10.01, "가장 높이 " + lift.toFixed(2) + "px");
      // JS를 읽는 동안 프레임이 늦게 올 수 있어, 다 커진 프레임 바로 앞 프레임이 600ms(+한 프레임) 안인지 본다
      const beforeGrown = grown ? waiting[waiting.indexOf(grown) - 1] : null;
      check(`S1 ${scheme} 시작 그림 크기에서 0.6초 동안 1.55배로 커진다`, !!beforeGrown && beforeGrown.t - waiting[0].t <= 600 + 17,
        grown ? `앞 프레임 ${(beforeGrown.t - waiting[0].t).toFixed(0)}ms, ${(grown.t - waiting[0].t).toFixed(0)}ms에 ${grown.rect[2].toFixed(1)}px` : "커지지 않음");
      check(`S1 ${scheme} JS가 뜨고 로그인을 확인하는 동안 같은 요소가 이어져 양이 튀지 않는다`,
        waiting.every(f => f.same) && !jumps && !moved, `기다린 프레임 ${waiting.length}, 튐 ${jumps}, 어긋남 ${moved}`);
      const homeAt = seen.find(f => f.home).t, leaveAt = seen.find(f => f.state === "leaving")?.t, goneAt = seen.find(f => f.t > (leaveAt ?? 0) && !f.shown)?.t;
      check(`S1 ${scheme} 준비가 끝나면 기다리지 않고 300ms 안에 홈으로 바뀐다`, leaveAt !== undefined && Math.abs(leaveAt - homeAt) < 20 && goneAt - leaveAt <= 300 + 34,
        `홈 ${homeAt.toFixed(0)}ms, 넘어가기 ${(goneAt - leaveAt).toFixed(0)}ms`);
      check(`S1 ${scheme} CSP 위반이 없다`, !(await csp(page)).length, (await csp(page)).join(" | "));
      await ctx.close();
    }

    /* 켜는 장면 낱장: 시작 화면 애니메이션을 멈춰 정해진 시각으로 옮겨 찍는다(시작부터 홈까지 시간 순서) */
    if (want("strip")) {
      const { ctx, page } = await appWindow({ scheme });
      await ctx.addInitScript(holdRemoval);
      await mockPage(ctx, "normal", true, origin);
      let release;
      const held = new Promise(r => { release = r; });
      await delayAuth(ctx, () => held);
      await page.goto(origin + "/apps");
      await page.waitForFunction(() => document.querySelector("#root > div:not(#launch)")?.childElementCount > 0);
      await page.evaluate(() => { window.__holdLaunch = true; });
      const seek = ms => page.evaluate(ms => document.getElementById("launch").getAnimations({ subtree: true })
        .forEach(a => { a.pause(); a.currentTime = ms; }), ms);
      const strip = [];
      // 0초는 시작 그림과 같은 첫 그림, 0.3초는 커지는 도중, 0.7초는 다 커지고 이름이 나온 뒤, 1.8초는 떠올라 돌아본 자세
      for (const ms of [0, 300, 700, 1800]) {
        await seek(ms);
        await page.evaluate(() => document.fonts?.ready);
        strip.push({ label: (ms / 1000).toFixed(1) + "초", png: await page.screenshot() });
        if (ms === 1800) await writeFile(resolve(out, `launch-390-${scheme}.png`), strip.at(-1).png);
      }
      made.push({ file: `launch-390-${scheme}.png`, scene: "켤 때(1.8초, 다 커져 떠오르며 돌아본 자세)", scheme });
      await page.evaluate(() => document.getElementById("launch").getAnimations({ subtree: true }).forEach(a => a.play()));
      release();
      await page.waitForFunction(() => document.getElementById("launch")?.dataset.state === "leaving");
      const leave = ms => page.evaluate(ms => document.getElementById("launch").getAnimations({ subtree: true })
        .filter(a => ["lc-leave", "lc-near"].includes(a.animationName)).forEach(a => { a.pause(); a.currentTime = ms; }), ms);
      for (const ms of [60, 120, 180]) {
        await leave(ms);
        strip.push({ label: "넘어가기 " + ms + "ms", png: await page.screenshot() });
      }
      await page.evaluate(() => { window.__holdLaunch = false; window.__removedLaunch?.remove(); });
      await page.locator(".ax-top h1").waitFor();
      await page.evaluate(() => document.fonts?.ready);
      strip.push({ label: "홈", png: await page.screenshot() });
      const sheet = await browser.newPage({ viewport: { width: 8 * 195 + 9 * 12, height: 422 + 64 }, deviceScaleFactor: 1, colorScheme: scheme });
      await sheet.setContent(`<body style="margin:0;padding:12px;display:flex;gap:12px;background:${scheme === "dark" ? "#0b0c0e" : "#d9d8d4"};font:600 14px sans-serif;color:${scheme === "dark" ? "#e8eae6" : "#26252b"}">`
        + strip.map(s => `<figure style="margin:0;width:195px"><img width="195" height="422" style="display:block;border-radius:12px" src="data:image/png;base64,${s.png.toString("base64")}"><figcaption style="padding-top:8px;text-align:center">${s.label}</figcaption></figure>`).join("") + "</body>");
      await sheet.screenshot({ path: resolve(out, `launch-strip-390-${scheme}.png`), fullPage: true });
      await sheet.close();
      made.push({ file: `launch-strip-390-${scheme}.png`, scene: "켜는 장면 낱장(시작부터 홈까지)", scheme, frames: strip.map(s => s.label) });
      await ctx.close();
    }

    /* S3: 자바스크립트 파일을 막고 7초 기다린다 → 조금 걸리고 있어요와 다시 시도. 눌러서 다시 연다 */
    if (want("S3")) {
      const { ctx, page } = await appWindow({ scheme });
      await mockPage(ctx, "normal", true, origin);
      const block = route => route.abort();
      await ctx.route(origin + "/assets/*.js", block);
      await page.goto(origin + "/apps");
      await sleep(5500);
      const early = await page.evaluate(() => getComputedStyle(document.querySelector(".lc-late")).visibility);
      // 5.5초~7초 동안 매 프레임 돌아보기 각도(.lc-turn의 rotateY)를 읽어 6초에 말풍선 쪽으로 바뀔 때 튀지 않는지 본다
      const turn = await page.evaluate(() => new Promise(done => {
        const out = [], end = performance.now() + 1400;
        const tick = t => {
          const m = new DOMMatrix(getComputedStyle(document.querySelector(".lc-turn")).transform);
          out.push([t, Math.atan2(-m.m13, m.m11) * 180 / Math.PI]);
          if (t < end) requestAnimationFrame(tick); else done(out);
        };
        requestAnimationFrame(tick);
      }));
      const step = Math.max(...turn.slice(1).map(([t, a], i) => Math.abs(a - turn[i][1]) / Math.max(1, (t - turn[i][0]) / 16.7)));
      const last = turn.at(-1)[1];
      check(`S3 ${scheme} 6초에 말풍선 쪽을 올려다볼 때 돌아보기가 튀지 않는다`, step < 1.5 && last >= 7.5 && last <= 16.5,
        `프레임당 가장 큰 변화 ${step.toFixed(2)}도, 7초 각도 ${last.toFixed(1)}도`);
      const late = await page.evaluate(() => {
        const box = document.querySelector(".lc-late .lc-btn").getBoundingClientRect();
        const s = getComputedStyle(document.querySelector(".lc-late"));
        return { visibility: s.visibility, opacity: s.opacity, box: [box.width, box.height], text: document.querySelector(".lc-late").innerText };
      });
      check(`S3 ${scheme} JS 없이도 6초 뒤 조금 걸리고 있어요와 다시 시도가 보인다`, early === "hidden" && late.visibility === "visible" && late.opacity === "1"
        && late.text.includes("조금 걸리고 있어요") && late.box[0] >= 48 && late.box[1] >= 48, `5.5초 ${early}, 7초 ${late.visibility} 단추 ${late.box.map(Math.round)}`);
      check(`S3 ${scheme} 안내 대비 4.5 이상`, (await contrast(page, [".lc-late .lc-title", ".lc-late .lc-text", ".lc-late .lc-btn"])).every(([, v]) => v >= 4.5),
        JSON.stringify(await contrast(page, [".lc-late .lc-title", ".lc-late .lc-text", ".lc-late .lc-btn"])));
      await shot(page, `slow-390-${scheme}`, { scene: "느릴 때(JS를 막고 7초)", scheme });
      await ctx.unroute(origin + "/assets/*.js", block);
      await page.locator(".lc-late .lc-btn").click();
      await page.locator(".ax-top h1").waitFor({ timeout: 15000 });
      check(`S3 ${scheme} 다시 시도를 누르면 다시 열려 홈이 나온다`, (await page.locator(".ax-top h1").textContent()) === "쉽앤핑");
      check(`S3 ${scheme} CSP 위반이 없다`, !(await csp(page)).length, (await csp(page)).join(" | "));
      await ctx.close();
    }

    /* S4·S5: 한 번 연 뒤 네트워크를 끊고 다시 켠다 → 오프라인 안내 → 다시 이으면 열려던 주소를 한 번 다시 연다. 서버 500은 그대로 */
    if (want("S4")) {
      const { ctx, page } = await appWindow({ scheme });
      await mockPage(ctx, "normal", true, origin);
      await page.goto(origin + "/apps");
      await page.locator(".ax-top h1").waitFor({ timeout: 15000 });
      const saved = await page.evaluate(async () => {
        await navigator.serviceWorker.ready;
        for (let i = 0; i < 100; i++) {
          const names = await caches.keys();
          const name = names.find(n => n.startsWith("ship-ping-offline-"));
          if (name && (await (await caches.open(name)).keys()).length === 3 && navigator.serviceWorker.controller) {
            return (await (await caches.open(name)).keys()).map(r => new URL(r.url).pathname).sort();
          }
          await new Promise(r => setTimeout(r, 100));
        }
        return null;
      });
      check(`S4 ${scheme} 서비스 워커가 오프라인 화면 파일 세 개만 저장한다`, JSON.stringify(saved) === JSON.stringify(["/offline.css", "/offline.html", "/offline.js"]), JSON.stringify(saved));
      const secret = "qa-fixture-secret";
      const target = origin + "/apps?next=" + secret;
      // 문서를 새로 읽은 횟수만 센다(같은 문서 안 주소 바꾸기는 빼려고 framenavigated 대신 domcontentloaded).
      const visits = [];
      page.on("domcontentloaded", () => visits.push(page.url()));
      await ctx.setOffline(true);
      await page.goto(target);
      await page.locator("h1", { hasText: "인터넷에 연결되어 있지 않아요" }).waitFor({ timeout: 10000 });
      const leaks = await page.evaluate(secret => document.body.innerText.includes(secret) ||
        [sessionStorage, localStorage].some(s => Object.keys(s).some(k => (s.getItem(k) ?? "").includes(secret) || k.includes(secret))), secret);
      check(`S4 ${scheme} 오프라인 안내가 나오고 주소 안 값을 화면·저장소에 남기지 않는다`, !leaks && page.url() === target);
      check(`S4 ${scheme} 오프라인 화면 대비 4.5 이상`, (await contrast(page, ["h1", ".offline-note p", ".offline-btn"])).every(([, v]) => v >= 4.5),
        JSON.stringify(await contrast(page, ["h1", ".offline-note p", ".offline-btn"])));
      await shot(page, `offline-390-${scheme}`, { scene: "인터넷 없이 켤 때", scheme });
      visits.length = 0;
      await ctx.setOffline(false);
      await page.locator(".ax-top h1").waitFor({ timeout: 15000 });
      await sleep(3000);
      check(`S4 ${scheme} 연결되면 열려던 주소를 한 번만 다시 연다`, visits.length === 1 && visits[0] === target, visits.join(" → "));
      check(`S4 ${scheme} CSP 위반이 없다`, !(await csp(page)).length, (await csp(page)).join(" | "));
      const response = await page.goto(origin + "/qa-500");
      check(`S5 ${scheme} 서버 500은 오프라인 화면으로 바뀌지 않고 그대로 나온다`, response.status() === 500 &&
        (await page.locator("h1").textContent()) === "서버 오류 시험 페이지", "상태 " + response.status());
      await ctx.close();
    }

    /* S6: 화면을 그리는 부품에서 오류 → 문제가 생겼어요. 가짜 앱 이름을 글자가 아닌 값으로 답해 홈 목록을 그리다 멈추게 한다 */
    if (want("S6")) {
      const { ctx, page } = await appWindow({ scheme });
      await mockPage(ctx, "normal", true, origin);
      await ctx.route("https://example.supabase.co/rest/v1/apps?**", brokenApps);
      const logs = [];
      page.on("console", message => logs.push(message.text()));
      await page.goto(origin + "/apps");
      await page.locator("h1", { hasText: "문제가 생겼어요" }).waitFor({ timeout: 15000 });
      const view = await page.evaluate(() => ({ text: document.body.innerText, buttons: [...document.querySelectorAll(".screen-error-btn")].map(b => {
        const r = b.getBoundingClientRect();
        return [b.textContent, Math.round(r.width), Math.round(r.height), b.getAttribute("href")];
      }) }));
      check(`S6 ${scheme} 문제가 생겼어요, 다시 열기, 홈으로가 보이고 오류 원문이 화면·콘솔에 없다`,
        view.buttons.map(b => b[0]).join() === "다시 열기,홈으로" && view.buttons.every(b => b[1] >= 48 && b[2] >= 48) &&
        !/qa-secret|TypeError|is not/.test(view.text) && !logs.some(l => /qa-secret|TypeError|is not a function/.test(l)), JSON.stringify(view.buttons));
      check(`S6 ${scheme} 오류 안내 대비 4.5 이상`, (await contrast(page, [".screen-error h1", ".screen-error p", ".screen-error-btn"])).every(([, v]) => v >= 4.5),
        JSON.stringify(await contrast(page, [".screen-error h1", ".screen-error p", ".screen-error-btn"])));
      await shot(page, `error-390-${scheme}`, { scene: "화면 오류", scheme });
      let reloaded = 0;
      page.on("domcontentloaded", () => reloaded++);
      await page.locator(".screen-error-btn", { hasText: "다시 열기" }).click();
      await page.locator("h1", { hasText: "문제가 생겼어요" }).waitFor({ timeout: 15000 });
      await sleep(2500);
      check(`S6 ${scheme} 다시 열기가 같은 오류로 돌아와도 저절로 되풀이하지 않는다`, reloaded === 1, "열린 횟수 " + reloaded);
      check(`S6 ${scheme} CSP 위반이 없다`, !(await csp(page)).length, (await csp(page)).join(" | "));
      await ctx.close();
    }

    /* 설정 탭: 정보 묶음, 두 문서 화면과 뒤로 */
    if (want("settings")) {
      const { ctx, page } = await appWindow({ scheme });
      await mockPage(ctx, "normal", true, origin);
      await ctx.clock.setFixedTime(new Date(now));
      await page.goto(origin + "/apps/settings");
      const info = page.getByRole("list", { name: "정보" });
      await info.waitFor({ timeout: 15000 });
      await info.scrollIntoViewIfNeeded();
      const version = await info.locator(".ax-version").textContent();
      check(`설정 ${scheme} 화면 버전이 빌드 ID에서 만든 날짜 꼴이다`, /^\d{4}\.\d{2}\.\d{2}-[0-9a-z]{1,6}$/.test(version), version);
      await shot(page, `settings-390-${scheme}`, { scene: "설정 탭(정보 묶음)", scheme });
      for (const [label, file] of [["개인정보처리방침", "privacy"], ["오픈소스 고지", "notices"]]) {
        await info.getByRole("link", { name: label }).click();
        await page.locator(".ax-doc").waitFor({ timeout: 10000 });
        await page.locator(file === "privacy" ? ".ax-doc h2" : ".ax-doc-pre").first().waitFor();
        await shot(page, `settings-${file}-390-${scheme}`, { scene: "설정 > " + label, scheme });
        await page.getByRole("button", { name: "뒤로 가기" }).click();
        await info.waitFor();
        check(`설정 ${scheme} ${label}에서 뒤로 가기로 설정에 돌아온다`, new URL(page.url()).pathname === "/apps/settings");
      }
      check(`설정 ${scheme} CSP 위반이 없다`, !(await csp(page)).length, (await csp(page)).join(" | "));
      await ctx.close();
    }
  }

  /* S7: 동작 줄이기 → 양이 움직이지 않고 짧은 투명도 전환만. 6초 뒤 느릴 때로 바뀌는 투명도 전환 셋(안내, 이름 사라짐, 말풍선)은 기다리는 중이라 뺀다 */
  const fadeAt6s = ["lc-late", "lc-out", "lc-appear"];
  if (want("S7")) {
    const { ctx, page } = await appWindow({ reduced: true });
    await mockPage(ctx, "normal", true, origin);
    await delayAuth(ctx, () => sleep(1000));
    await page.goto(origin + "/apps");
    await page.waitForFunction(() => document.querySelector("#root > div:not(#launch)"));
    const moving = await page.evaluate(fades => document.getElementById("launch").getAnimations({ subtree: true })
      .filter(a => !fades.includes(a.animationName)).map(a => a.animationName), fadeAt6s);
    await page.locator(".ax-top h1").waitFor({ timeout: 15000 });
    await page.waitForFunction(() => !document.getElementById("launch"));
    const list = await frames(page);
    // 속성을 붙인 바로 그 프레임에는 아직 애니메이션이 없을 수 있어 처음 잡힌 프레임을 본다
    const leaving = list.map(f => (f.anims ?? []).filter(a => !fadeAt6s.includes(a.split(":")[0]))).find(a => a.length) ?? [];
    const still = list.filter(f => f.shown && !f.state).every((f, i, all) => f.ty === all[0].ty);
    check("S7 동작 줄이기에서 양은 멈춰 있고 넘어가기는 150ms 투명도 전환 하나다", !moving.length && still && leaving.join() === "lc-leave:150",
      `기다리는 동안 ${moving.join() || "없음"}, 넘어가기 ${leaving.join() || "없음"}`);
    await ctx.close();
    // 번들 CSS의 동작 줄이기 규칙(모든 animation을 끔)이 있어도 느릴 때 안내는 나와야 한다. JS만 막아 번들 CSS는 읽힌 상태로 본다.
    const slow = await appWindow({ reduced: true });
    await mockPage(slow.ctx, "normal", true, origin);
    await slow.ctx.route(origin + "/assets/*.js", route => route.abort());
    await slow.page.goto(origin + "/apps");
    await sleep(7000);
    const late = await slow.page.evaluate(() => [getComputedStyle(document.querySelector(".lc-late")).visibility, document.styleSheets.length,
      getComputedStyle(document.querySelector(".lc-bubble")).opacity, getComputedStyle(document.querySelector(".lc-name")).opacity,
      document.querySelector(".lc-body").getBoundingClientRect().width]);
    check("S7 동작 줄이기에서도 6초 뒤 느릴 때 안내와 말풍선이 나오고 이름은 사라진다. 양은 시작 그림 크기 그대로다",
      late[0] === "visible" && late[2] === "1" && late[3] === "0" && Math.abs(late[4] - 512 / 3) < .6,
      `안내 ${late[0]}, 말풍선 ${late[2]}, 이름 ${late[3]}, 양 폭 ${late[4].toFixed(1)}, 읽은 CSS ${late[1]}개`);
    await slow.ctx.close();
  }

  /* CPU 4배 느리게: 켜는 장면의 프레임을 이 판과 바꾸기 전 판(--frames-base)에서 번갈아 세 번씩 재 가운데 값을 쓴다 */
  if (want("cpu4")) {
    const runs = { this: [], base: [] };
    for (let i = 0; i < 3; i++) {
      runs.this.push(await launchFrames(origin));
      if (framesBaseServer) runs.base.push(await launchFrames("http://127.0.0.1:" + (port + 2)));
    }
    cpu4 = { this: median(runs.this), ...(framesBaseServer ? { base: median(runs.base) } : {}), runs };
    console.log("CPU 4배 켜는 장면 프레임", JSON.stringify({ this: cpu4.this, base: cpu4.base }));
    check("CPU 4배에서 켜는 장면의 긴 프레임(34ms 넘음)이 바꾸기 전보다 크게 늘지 않는다",
      !cpu4.base || cpu4.this.long <= cpu4.base.long + 3, JSON.stringify({ this: cpu4.this, base: cpu4.base ?? "비교 안 함" }));
  }

  /* 글자 200% · 폭 320: 느릴 때, 오프라인, 화면 오류, 설정 */
  if (want("text200")) {
    const { ctx, page } = await appWindow({ width: 320, height: 640 });
    const cdp = await ctx.newCDPSession(page);
    await cdp.send("Page.setFontSizes", { fontSizes: { standard: 32 } });
    await mockPage(ctx, "normal", true, origin);
    const block = route => route.abort();
    await ctx.route(origin + "/assets/*.js", block);
    await page.goto(origin + "/apps");
    await sleep(6500);
    const slow = await fits(page, [".lc-late .lc-title", ".lc-late .lc-text", ".lc-late .lc-btn"]);
    const slowView = await firstView(page, [".lc-body", ".lc-stage"], ".lc-late .lc-title", ".lc-late .lc-btn");
    await shot(page, "slow-320-text200", { scene: "느릴 때 · 폭 320 · 글자 200%" });
    await ctx.unroute(origin + "/assets/*.js", block);
    await page.goto(origin + "/apps");
    await page.locator(".ax-top h1").waitFor({ timeout: 15000 });
    await page.evaluate(async () => { await navigator.serviceWorker.ready; });
    await sleep(1500);
    await ctx.setOffline(true);
    await page.goto(origin + "/apps");
    await page.locator(".offline h1").waitFor({ timeout: 10000 });
    await sleep(900); // 1.3배로 커지기(0.6초)가 끝난 뒤의 크기로 잰다
    const offline = await fits(page, [".offline h1", ".offline-note p", ".offline-btn"]);
    const offlineView = await firstView(page, [".lc-body"], ".offline h1", ".offline-btn");
    await shot(page, "offline-320-text200", { scene: "오프라인 · 폭 320 · 글자 200%" });
    await ctx.setOffline(false);
    await page.goto(origin + "/apps/settings");
    await page.getByRole("list", { name: "정보" }).scrollIntoViewIfNeeded();
    const settings = await fits(page, [".ax-list[aria-label='정보'] .ax-tx", ".ax-version"]);
    await shot(page, "settings-320-text200", { scene: "설정 · 폭 320 · 글자 200%" });
    await ctx.route("https://example.supabase.co/rest/v1/apps?**", brokenApps);
    await page.goto(origin + "/apps");
    await page.locator("h1", { hasText: "문제가 생겼어요" }).waitFor({ timeout: 15000 });
    const error = await fits(page, [".screen-error h1", ".screen-error p", ".screen-error-btn"]);
    const errorView = await firstView(page, [".screen-error svg", ".screen-error img"], ".screen-error h1", ".screen-error-btn.is-quiet");
    await shot(page, "error-320-text200", { scene: "화면 오류 · 폭 320 · 글자 200%" });
    for (const [name, r] of Object.entries({ slow, offline, settings, error })) {
      check(`글자 200%·폭 320 ${name} 가로 넘침과 잘림이 없다`, r.font === "32px" && !r.wide && !r.cut.length, `글자 ${r.font} 잘림 ${r.cut.join() || "없음"}`);
    }
    for (const [name, r] of Object.entries({ slow: slowView, offline: offlineView, error: errorView })) {
      check(`글자 200%·폭 320 ${name} 양과 안내 제목이 첫 화면에 보이고 단추는 스크롤로 닿는다`, r.ok, r.detail);
    }
    await ctx.close();
  }

  /* S2: 같은 빌드를 브라우저 탭으로 연다 → 시작 화면이 보이지 않고 예전 첫 화면과 같다 */
  for (const scheme of want("S2") ? ["light", "dark"] : []) {
    for (const [path, member, ready] of [["/", false, ".lp-hero, main h1"], ["/login", false, "form"], ["/apps", true, "main h1"]]) {
      const pngs = [];
      for (const host of [origin, ...(baseServer ? ["http://127.0.0.1:" + (port + 1)] : [])]) {
        const { ctx, page } = await tab({ scheme });
        await mockPage(ctx, "normal", member, host);
        // 바깥 글꼴(Google Fonts)은 네트워크에 따라 한쪽에서만 늦거나 실패해 두 판의 그림이 달라질 수 있어 두 판 모두 막고 기기 글꼴로 비교한다
        await ctx.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, route => route.abort());
        await page.goto(host + path);
        await page.locator(ready).first().waitFor({ timeout: 15000 });
        await page.evaluate(() => document.fonts?.ready);
        await sleep(300);
        if (host === origin) {
          const list = await frames(page);
          check(`S2 ${scheme} ${path} 브라우저 탭에서는 시작 화면이 한 프레임도 보이지 않고 DOM에서 지워진다`,
            !list.some(f => f.shown) && !(await page.locator("#launch").count()) && (await page.evaluate(() => !document.querySelector("#root > div > #launch"))));
          check(`S2 ${scheme} ${path} CSP 위반이 없다`, !(await csp(page)).length, (await csp(page)).join(" | "));
        }
        // 바깥 글꼴과 늦게 오는 데이터가 다 그려질 때까지: 300ms 사이로 찍은 두 장이 같아질 때 쓴다(최대 3초)
        let png = await page.screenshot();
        for (let i = 0; i < 10; i++) {
          await sleep(300);
          const again = await page.screenshot();
          if (again.equals(png)) break;
          png = again;
        }
        pngs.push(png.toString("base64"));
        await ctx.close();
      }
      if (pngs.length === 2) {
        const page = await browser.newPage();
        const diff = await page.evaluate(async ([a, b]) => {
          const load = src => new Promise(r => { const img = new Image(); img.onload = () => r(img); img.src = "data:image/png;base64," + src; });
          const [x, y] = await Promise.all([load(a), load(b)]);
          if (x.width !== y.width || x.height !== y.height) return -1;
          const data = img => { const c = new OffscreenCanvas(img.width, img.height); const g = c.getContext("2d"); g.drawImage(img, 0, 0); return g.getImageData(0, 0, img.width, img.height).data; };
          const [p, q] = [data(x), data(y)];
          let n = 0;
          for (let i = 0; i < p.length; i += 4) if (p[i] !== q[i] || p[i + 1] !== q[i + 1] || p[i + 2] !== q[i + 2]) n++;
          return n;
        }, pngs);
        await page.close();
        if (diff !== 0 && process.env.T8_DIFF_DIR) for (const [i, png] of pngs.entries())
          await writeFile(join(process.env.T8_DIFF_DIR, `s2-${scheme}-${path.replaceAll("/", "_")}-${i ? "main" : "this"}.png`), Buffer.from(png, "base64"));
        check(`S2 ${scheme} ${path} origin/main 빌드와 첫 화면 픽셀이 같다`, diff === 0, "다른 픽셀 " + diff);
      }
    }
  }

  /* 첫 화면 용량: index.html과 first-paint.css(설치한 앱에서만 받음) */
  const size = async dir => {
    const files = ["index.html", "first-paint.css"];
    const bytes = await Promise.all(files.map(f => readFile(join(dir, f)).catch(() => Buffer.alloc(0))));
    return Object.fromEntries(files.map((f, i) => [f, { raw: bytes[i].length, gzip: gzipSync(bytes[i]).length }]));
  };
  // base: origin/main(--base), before: 바꾸기 전 판(--frames-base, 31291cb)
  const firstPaint = { this: await size(dist), ...(baseDist ? { base: await size(baseDist) } : {}), ...(framesBaseDist ? { before: await size(framesBaseDist) } : {}) };
  console.log("첫 화면 용량", JSON.stringify(firstPaint));
  await writeFile(resolve(out, "index.json"), JSON.stringify({
    captured_with: "qa/t8-app-launch.mjs", fixed_time_for_data: now, viewport: "390x844 @2x (글자 200% 장면은 320x640)",
    first_paint_bytes: firstPaint, cpu4_launch_frames: cpu4 && { this: cpu4.this, base: cpu4.base, note: "rAF 간격, 3회 가운데 값. span 시작 화면이 보인 ms, long 34ms 넘는 간격 수" },
    checks: results, shots: made,
  }, null, 2) + "\n");
} finally {
  await browser?.close();
  server.close();
  baseServer?.close();
  framesBaseServer?.close();
  await rm(dist, { recursive: true, force: true });
}
console.log(failures.length ? "\n실패 " + failures.length + "개\n- " + failures.join("\n- ") : "\n검사 " + results.length + "개 모두 통과, 그림 " + made.length + "장 → " + out);
process.exit(failures.length ? 1 : 0);
