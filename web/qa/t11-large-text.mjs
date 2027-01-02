// V2-T11 큰 글자 줄 높이: 연결 화면과 입력 칸이 있는 화면을 고치기 전과 뒤, 글자 100%와 200%로 찍고 검사한다.
// 실행: web/에서 node qa/t11-large-text.mjs → docs/design/large-text-2027-01/*.png, index.json. 검사가 하나라도 실패하면 1로 끝난다.
// - 고치기 전: 이 작업이 시작한 커밋(baseCommit)의 web/과 worker/src를 node_modules/.cache에 풀어 같은 방법으로 띄우고 끝나면 지운다.
// - 데이터는 qa/fixtures.mjs의 가짜 값뿐이다. 클립보드는 페이지 안에서 가로챈다.
// - 글자 200%는 뿌리 글자 크기를 두 배로 해서 만든다(qa/t10-key-notice.mjs와 같은 방법).
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { createServer } from "vite";
import { mockPage, now } from "./fixtures.mjs";

const baseCommit = "b4c3dcd";
const out = resolve("../docs/design/large-text-2027-01");
// 줄 높이를 고친 6곳
const spots = { label: ".sp-input-label", opt: ".sp-input-opt", control: ".sp-input-control", help: ".sp-input-help", stepName: ".sp-cstep-name", stepSub: ".sp-cstep-sub" };
const copyButton = "연결 요청문 복사(키 포함)";
const longName = "아주 긴 앱 이름을 적어도 글자가 위아래로 잘리지 않는지 보려고 마흔 자를 훌쩍 넘겨 적은 이름";
const screens = {
  connect: { path: "/apps/demo/connect", state: "waiting", member: true, focus: "#stack-help", ready: async page => {
    await page.getByText("서버 있음", { exact: true }).click();
    await page.getByText("서버 키 재발급", { exact: true }).click();
    await page.getByRole("button", { name: copyButton, exact: true }).waitFor();
  } },
  register: { path: "/apps/new", state: "waiting", member: true, focus: "#app-name", ready: page => page.locator("#app-name").waitFor() },
  "register-error": { path: "/apps/new", state: "waiting", member: true, focus: "#app-name", ready: async page => {
    await page.locator("#app-name").fill(longName);
    await page.locator("#app-url").fill("ftp://example.invalid/" + "long-path/".repeat(8));
    await page.locator("form button").first().click();
    await page.locator(".sp-input-help.is-err").first().waitFor();
    await page.evaluate(() => document.activeElement?.blur());
  } },
  login: { path: "/login", state: "waiting", member: false, focus: ".sp-input-box", ready: page => page.locator(".sp-input-control").first().waitFor() },
  settings: { path: "/apps/demo/settings", state: "waiting", member: true, focus: "#origin-lock", ready: async page => {
    await page.locator("#origin-lock").fill("https://example.com\nhttps://www.example.com");
    await page.evaluate(() => document.activeElement?.blur());
  } },
};

const results = [];
function check(id, ok, detail = "") {
  results.push({ id, ok: !!ok, ...(detail && { detail }) });
  console.log((ok ? "통과 " : "실패 ") + id + (detail ? " · " + detail : ""));
}

async function serve(root) {
  const server = await createServer({ root, configFile: resolve(root, "vite.config.ts"), logLevel: "warn",
    cacheDir: resolve(root, root === process.cwd() ? "node_modules/.cache/t11-vite" : ".vite"),
    server: { host: "127.0.0.1", port: 0, hmr: false },
    define: { "import.meta.env.VITE_SUPABASE_URL": JSON.stringify("https://example.supabase.co"),
      "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY": JSON.stringify("sb_publishable_qa_local_only"),
      "import.meta.env.VITE_INGEST_URL": JSON.stringify("https://ingest.ship-and-ping.invalid") } });
  await server.listen();
  return { server, origin: "http://127.0.0.1:" + server.httpServer.address().port };
}

async function open(browser, origin, name, { width = 390, colorScheme = "light", large = false } = {}) {
  const spec = screens[name];
  const phone = width < 1024;
  const context = await browser.newContext({ viewport: { width, height: 844 }, deviceScaleFactor: 2, colorScheme,
    hasTouch: phone, isMobile: phone, reducedMotion: "reduce", locale: "ko-KR", timezoneId: "Asia/Seoul", serviceWorkers: "block" });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on("dialog", dialog => dialog.accept());
  await page.clock.setFixedTime(new Date(now));
  await page.addInitScript(() => {
    window.qaCopied = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async text => { window.qaCopied.push(text); } } });
  });
  await mockPage(page, spec.state, spec.member, origin);
  await page.goto(origin + spec.path, { waitUntil: "domcontentloaded" });
  if (large) await page.addStyleTag({ content: "html { font-size: 200% !important }" });
  await spec.ready(page);
  await page.evaluate(() => document.fonts?.ready);
  await page.waitForTimeout(250);
  return { page, context };
}

async function shot(page, name, file) {
  await page.locator(screens[name].focus).first().evaluate(el => window.scrollTo(0, el.getBoundingClientRect().top + scrollY - 200));
  await page.waitForTimeout(200);
  return page.screenshot({ ...(file && { path: join(out, file) }), caret: "hide" });
}

// 6곳과 그 칸의 줄 높이와 자리
function layout(page) {
  return page.evaluate(spots => {
    const rows = {};
    for (const [spot, selector] of Object.entries({ ...spots, box: ".sp-input-box", step: ".sp-csteps > li" }))
      rows[spot] = [...document.querySelectorAll(selector)].map(el => {
        const r = el.getBoundingClientRect();
        return [parseFloat(getComputedStyle(el).lineHeight) || 0, r.left + scrollX, r.top + scrollY, r.width, r.height];
      });
    return { rows, height: document.documentElement.scrollHeight };
  }, spots);
}
function compare(a, b) {
  const counts = {};
  let worst = Math.abs(a.height - b.height);
  let same = true;
  for (const spot of Object.keys(a.rows)) {
    same &&= a.rows[spot].length === b.rows[spot].length;
    counts[spot] = a.rows[spot].length;
    a.rows[spot].forEach((row, i) => row.forEach((value, k) => { worst = Math.max(worst, Math.abs(value - (b.rows[spot][i]?.[k] ?? Infinity))); }));
  }
  return { ok: same && worst <= 0.05, worst, counts };
}

// 글자가 겹치거나 잘린 곳. 글자 상자 높이는 줄 높이와 상관없이 글꼴이 정하므로 줄 사이 간격이 이보다 좁으면 겹친 것이다.
function problems(page) {
  return page.evaluate(spots => {
    const found = [];
    const name = el => el.id || el.textContent.trim().slice(0, 12);
    const visible = el => el.getClientRects().length > 0;
    const lines = el => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const list = [];
      for (const r of [...range.getClientRects()].filter(r => r.width > 1 && r.height > 1).sort((a, b) => a.top - b.top))
        if (!list.length || r.top - list.at(-1).top > 2) list.push({ top: r.top, bottom: r.bottom });
      return list;
    };
    const glyph = el => {
      const style = getComputedStyle(el);
      const probe = document.createElement("span");
      probe.textContent = "가gj";
      probe.style.cssText = `position:absolute;visibility:hidden;line-height:normal;white-space:nowrap;font-family:${style.fontFamily};font-size:${style.fontSize};font-weight:${style.fontWeight}`;
      document.body.append(probe);
      const range = document.createRange();
      range.selectNodeContents(probe);
      const height = range.getBoundingClientRect().height;
      probe.remove();
      return height;
    };
    for (const selector of [spots.help, spots.stepName, spots.stepSub])
      for (const el of document.querySelectorAll(selector)) {
        if (!visible(el)) continue;
        const text = lines(el.querySelector(":scope > span:not(.sp-vh)") ?? el);
        text.slice(1).forEach((line, i) => { if (line.top < text[i].bottom - 1) found.push(`줄 겹침 ${selector} ${name(el)}`); });
      }
    for (const step of document.querySelectorAll(".sp-cstep-text")) {
      const [title, sub] = step.children;
      if (sub && lines(sub)[0].top < lines(title).at(-1).bottom - 1) found.push("단계 이름과 설명 겹침 " + name(title));
    }
    for (const field of document.querySelectorAll(".sp-input")) {
      if (!visible(field)) continue;
      const box = field.querySelector(".sp-input-box").getBoundingClientRect();
      const label = field.querySelector(spots.label);
      const control = field.querySelector(spots.control);
      const opt = field.querySelector(spots.opt);
      const help = field.querySelector(spots.help);
      const style = getComputedStyle(control);
      const area = control.getBoundingClientRect();
      const top = area.top + parseFloat(style.paddingTop);
      const bottom = area.bottom - parseFloat(style.paddingBottom);
      const rows = control.tagName === "TEXTAREA" ? parseFloat(style.lineHeight) : bottom - top;
      if (rows < glyph(control) - 1) found.push("입력한 글 잘림 " + control.id);
      if (area.bottom > box.bottom + 1) found.push("입력이 칸 밖으로 나감 " + control.id);
      const floating = field.hasAttribute("data-empty") && !field.matches(":focus-within") && !field.matches(".is-multi");
      const tag = label.getBoundingClientRect();
      if (!floating && tag.bottom > top + 1) found.push("이름표와 입력한 글 겹침 " + control.id);
      if (floating && Math.abs((tag.top + tag.bottom) / 2 - (box.top + box.bottom) / 2) > 2) found.push("빈 칸 이름표가 가운데 아님 " + control.id);
      if (tag.top < box.top || tag.bottom > box.bottom) found.push("이름표가 칸 밖으로 나감 " + control.id);
      for (const el of [label, opt].filter(Boolean))
        if (parseFloat(getComputedStyle(el).lineHeight) < glyph(el) - 1) found.push("위아래 잘림 " + name(el));
      if (opt) {
        const side = opt.getBoundingClientRect();
        if (side.left < tag.right - 1 && side.top < tag.bottom && tag.top < side.bottom) found.push("이름표와 곁 글 겹침 " + control.id);
        if (side.bottom > top + 1) found.push("곁 글과 입력한 글 겹침 " + control.id);
      }
      if (help && lines(help.querySelector("span"))[0].top < box.bottom) found.push("칸과 안내 겹침 " + control.id);
    }
    if (document.documentElement.scrollWidth > innerWidth) found.push("옆 넘침 " + document.documentElement.scrollWidth);
    return found;
  }, spots);
}

// 두 그림에서 색이 noise보다 크게 다른 점의 수와 가장 큰 색 차이. 색은 0에서 255까지다.
const noise = 8;
async function pixels(page, a, b) {
  if (a.equals(b)) return { count: 0, most: 0 };
  return page.evaluate(async ({ images, noise }) => {
    const [x, y] = await Promise.all(images.map(async data => {
      const bitmap = await createImageBitmap(await (await fetch("data:image/png;base64," + data)).blob());
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext("2d");
      context.drawImage(bitmap, 0, 0);
      return context.getImageData(0, 0, bitmap.width, bitmap.height).data;
    }));
    if (x.length !== y.length) return { count: Infinity, most: 255 };
    let count = 0, most = 0;
    for (let i = 0; i < x.length; i += 4) {
      const diff = Math.max(Math.abs(x[i] - y[i]), Math.abs(x[i + 1] - y[i + 1]), Math.abs(x[i + 2] - y[i + 2]));
      if (diff > noise) { count++; most = Math.max(most, diff); }
    }
    return { count, most };
  }, { images: [a, b].map(image => image.toString("base64")), noise });
}

const started = Date.now();
await mkdir(out, { recursive: true });
await mkdir("node_modules/.cache", { recursive: true });
const temp = await mkdtemp(resolve("node_modules/.cache/t11-before-"));
const servers = [];
let browser;
try {
  const tar = execFileSync("git", ["archive", "--format=tar", baseCommit, "web", "worker/src"], { cwd: resolve(".."), maxBuffer: 1 << 30 });
  execFileSync("tar", ["-xf", "-"], { cwd: temp, input: tar });
  const before = await serve(join(temp, "web"));
  servers.push(before.server);
  const after = await serve(process.cwd());
  servers.push(after.server);
  browser = await chromium.launch({ channel: "chrome" }).catch(() => chromium.launch());
  const shots = new Set(["connect", "register"]);

  const blank = await browser.newPage();

  // S1: 글자 100%. 휴대폰 폭, 글자 크기 토큰이 바뀌는 경계, PC 폭에서 줄 높이와 자리, 화면 그림이 고치기 전과 같다.
  const seen = {};
  for (const name of Object.keys(screens))
    for (const [width, colorScheme] of [[390, "light"], [390, "dark"], [320, "light"], [1280, "light"]]) {
      const take = () => Promise.all([["before", before], ["after", after]].map(async ([phase, { origin }]) => {
        const { page, context } = await open(browser, origin, name, { width, colorScheme });
        const file = width === 390 && shots.has(name) ? `${name}-${phase}-100-${colorScheme}.png` : undefined;
        const result = { layout: await layout(page), image: await shot(page, name, file) };
        await context.close();
        return result;
      }));
      let taken = await take();
      // 같은 화면을 두 번 찍어도 그림자와 번짐의 색이 몇 단계 흔들린다. 실제로 달라졌다면 다시 찍어도 남으므로 세 번까지 찍는다.
      let diff = await pixels(blank, taken[0].image, taken[1].image);
      for (let again = 0; diff.count && again < 2; again++) {
        taken = await take();
        diff = await pixels(blank, taken[0].image, taken[1].image);
      }
      const same = compare(taken[0].layout, taken[1].layout);
      for (const [spot, count] of Object.entries(same.counts)) seen[spot] = (seen[spot] ?? 0) + count;
      check(`S1 ${name} ${width} ${colorScheme} 줄 높이와 자리 같음`, same.ok, `가장 큰 차이 ${same.worst.toFixed(3)}px`);
      check(`S1 ${name} ${width} ${colorScheme} 화면 그림 같음`, diff.count === 0, diff.count ? `다른 점 ${diff.count}개, 가장 큰 색 차이 ${diff.most}` : "");
    }
  check("S1 고친 6곳을 모두 한 번 넘게 쟀다", Object.keys(spots).every(spot => seen[spot] > 0), JSON.stringify(seen));

  // S2, S3: 글자 200%. 고치기 전에는 겹침이 다시 나타나고, 고친 뒤에는 없다.
  for (const name of Object.keys(screens))
    for (const width of [320, 390]) {
      const id = name === "connect" ? "S2" : "S3";
      await Promise.all([["before", before], ["after", after]].map(async ([phase, { origin }]) => {
        const { page, context } = await open(browser, origin, name, { width, large: true });
        const found = await problems(page);
        const file = width === 320 ? `${name}-${phase}-200.png` : undefined;
        if (file) await shot(page, name, file);
        if (phase === "before") check(`${id} ${name} ${width} 고치기 전 겹침 재현`, found.length > 0, [...new Set(found)].slice(0, 3).join(", "));
        else {
          check(`${id} ${name} ${width} 겹침, 잘림, 옆 넘침 없음`, found.length === 0, found.join(", "));
          // 여러 줄 칸: 글을 끝까지 내려도 이름표 자리의 그림이 그대로여야 한다.
          if (name === "settings") {
            const area = page.locator("#origin-lock");
            const strip = async end => {
              const clip = await area.evaluate((el, end) => {
                window.scrollTo(0, el.getBoundingClientRect().top + scrollY - 200);
                el.scrollTop = end ? el.scrollHeight : 0;
                const r = el.getBoundingClientRect();
                return { x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: parseFloat(getComputedStyle(el).paddingTop) - 2 };
              }, end);
              await page.waitForTimeout(200);
              return page.screenshot({ clip, fullPage: true, caret: "hide" });
            };
            const top = await strip(false);
            const scrolled = await strip(true);
            const moved = await area.evaluate(el => el.scrollTop);
            const diff = await pixels(blank, top, scrolled);
            check(`S3 settings ${width} 스크롤한 글이 이름표와 겹치지 않음`, moved > 0 && diff.count === 0, `내린 거리 ${Math.round(moved)}px, 다른 점 ${diff.count}개`);
          }
          if (name === "connect") {
            await page.getByRole("button", { name: copyButton, exact: true }).click();
            check(`S2 connect ${width} 복사 단추까지 닿음`, await page.waitForFunction(() => window.qaCopied.length > 0).then(() => true, () => false));
          }
        }
        await context.close();
      }));
    }
} finally {
  await browser?.close();
  await Promise.all(servers.map(server => server.close()));
  await rm(temp, { recursive: true, force: true });
}
await writeFile(join(out, "index.json"), JSON.stringify({ baseCommit, results }, null, 2) + "\n");
const failed = results.filter(result => !result.ok);
console.log(`검사 ${results.length}개 가운데 실패 ${failed.length}개, ${Math.round((Date.now() - started) / 1000)}초`);
if (failed.length) process.exit(1);
