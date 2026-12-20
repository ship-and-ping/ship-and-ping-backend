// T148 UX·UI 점검(디자인 QA) 캡처와 자동 점검. web 폴더에서 `node qa/t148-ux-qa.mjs before|after [장면이름...]`.
// 로컬 vite(127.0.0.1:4193)만 열고, 나머지 요청은 qa/fixtures.mjs와 아래 가짜 응답으로 채우거나 막는다.
// 모든 값은 예시 픽스처다(가짜 세션, 가짜 앱, 가짜 레포). 실제 서비스·운영 데이터는 쓰지 않는다.
// 저장: docs/design/qa/T148/before|after/*.jpg 와 checks.json(가로 넘침·작은 터치 영역·이름 없는 조작 요소·글자 대비·포커스·200% 글자).
// 같은 장면·너비·픽스처라 전/후를 그대로 나란히 비교할 수 있다.
// before는 작업 트리와 상관없이 기준 커밋(기본 origin/main, `--base=커밋`으로 바꿈)의 화면 코드를 git archive로
// qa/.t148-base/에 풀어 그 사본을 띄운다. 고치는 중에 찍어도 수정이 섞이지 않는다. after는 지금 작업 트리를 띄운다.
import { execFileSync } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createServer } from "vite";
import { mockPage, now } from "./fixtures.mjs";

const phase = process.argv[2];
if (phase !== "before" && phase !== "after") throw Error("사용법: node qa/t148-ux-qa.mjs before|after [--base=커밋] [--out=T150] [장면이름...]");
const baseRef = process.argv.find(arg => arg.startsWith("--base="))?.slice(7) ?? "origin/main";
// 저장 폴더 이름(docs/design/qa/<이름>/before|after). 뒤 작업이 T148 캡처를 덮지 않게 따로 둘 수 있다(T150).
const outName = process.argv.find(arg => arg.startsWith("--out="))?.slice(6) ?? "T148";
if (!/^T\d+$/.test(outName)) throw Error("--out은 T번호 형식이어야 해요: " + outName);
const only = process.argv.slice(3).filter(arg => !arg.startsWith("--"));
const output = new URL("../../docs/design/qa/" + outName + "/" + phase + "/", import.meta.url);
const origin = "http://127.0.0.1:4193";
const repo = fileURLToPath(new URL("../../", import.meta.url));
const git = (...args) => execFileSync("git", ["-C", repo, ...args], { maxBuffer: 1 << 28 });
let root = fileURLToPath(new URL("../", import.meta.url));
const baseDir = fileURLToPath(new URL("./.t148-base/", import.meta.url));
// 무엇을 찍었는지 남긴다: before는 기준 커밋, after는 HEAD와 화면 코드의 커밋 안 된 변경 여부.
const source = phase === "before"
  ? { ref: baseRef, commit: git("rev-parse", baseRef).toString().trim() }
  : { commit: git("rev-parse", "HEAD").toString().trim(), uncommitted: git("status", "--porcelain", "--", "web/src").toString().trim() || null };
if (phase === "before") {
  await rm(baseDir, { recursive: true, force: true });
  await mkdir(baseDir, { recursive: true });
  // 화면이 가져오는 파일만 푼다(web/src 밖에서는 worker/src/version.js 하나를 가져온다).
  const tar = git("archive", "--format=tar", source.commit, "web/index.html", "web/src", "web/public", "worker/src/version.js");
  execFileSync("tar", ["-x", "-C", baseDir], { input: tar });
  root = baseDir + "web";
}

// 핵심 흐름 순서: 첫 방문 → 로그인 → 앱 등록 → 연결 → 첫 기록 대기 → 문제 열림 → 문제 상세 → 해결 확인, 그리고 설정.
// [장면, 주소, 픽스처 상태, 회원 여부]. 상태는 qa/fixtures.mjs의 상태 이름 그대로다.
const scenes = [
  ["01-landing", "/", "normal", false],
  ["02-login", "/login", "normal", false],
  ["03-apps-empty", "/apps", "empty", true],
  ["03-apps-loading", "/apps", "loading", true],
  ["03-apps-error", "/apps", "error", true],
  ["04-register", "/apps/new", "empty", true],
  ["05-connect", "/apps/demo/connect", "waiting", true],
  ["06-overview-waiting", "/apps/demo", "waiting", true],
  // 첫 기록 도착(T148 제안 P6): 연결 화면에서 대기를 찍고(-wait), 가짜 응답을 도착으로 바꾼 뒤 다음 확인(5초 주기)에서 바뀐 화면을 찍는다.
  ["06-first-record-arrival", "/apps/demo/connect", "arriving", true],
  ["07-apps-problem", "/apps", "failure", true],
  ["07-overview-problem", "/apps/demo", "failure", true],
  ["07-issues", "/apps/demo/issues", "failure", true],
  ["08-issue-failure", "/apps/demo/issues/example", "failure", true],
  ["08-issue-slow-ai", "/apps/demo/issues/example", "slow", true],
  ["09-issue-resolved", "/apps/demo/issues/example", "resolved", true],
  ["10-notifications", "/apps/demo/notifications", "normal", true],
  ["10-app-settings", "/apps/demo/settings", "normal", true],
  ["10-account", "/account", "normal", true],
];
// [이름, 너비, 테마, 앱 모드]
const profiles = [
  ["web-1440", 1440, "light", false], ["web-1440-dark", 1440, "dark", false],
  ["web-390", 390, "light", false], ["web-390-dark", 390, "dark", false],
  ["app-360", 360, "light", true], ["app-360-dark", 360, "dark", true],
];
// 200% 글자(루트 글자 크기 32px)는 좁은 화면 핵심 장면만 따로 본다. 회원 화면 글자는 rem이라 브라우저 큰 글자 설정을 따른다.
const bigText = ["02-login", "04-register", "07-apps-problem", "08-issue-failure", "10-notifications"];

const report = {
  status: "done", reason: null, repo: "example-org/moim", injection_suspected: false,
  files: [{ path: "src/routes/events.ts", ref: "1".repeat(40), blob: "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
    ranges: [[1, 120]], bytes: 3900, redactions: 0, reason: "compare+search" }],
  created_at: now, called_at: now, finished_at: now, payload_expires_at: "2026-12-09T09:10:00Z",
  report: {
    summary: "새 버전에서 모임 신청이 결제 확인을 기다리느라 느려졌어요",
    cause: "배포 1.0에서 신청마다 결제 확인을 바로 부르도록 바뀌었어요.\n결제 서버가 늦으면 신청도 같이 늦어져요.",
    evidence: [{ file: "src/routes/events.ts", line_start: 31, line_end: 44, why: "신청 처리 안에서 결제 확인을 기다려요" }],
    confidence: "medium", category: "fix", category_reason: "배포 직후부터 같은 기능이 느려졌어요.",
    next_check: "모임 신청을 한 번 해 보고 걸린 시간 보기", model: "gemini-flash", created_at: now,
  },
};
// fixtures.mjs에 없는 이름만 채운다(있는 이름은 그대로 넘긴다).
const extra = state => ({
  ai_report: state === "slow" ? report : null, ai_activity: [], ai_sent_payload: null, list_ai_keys: [],
  list_ai_repos: { installations: [], repos: [], chosen: state === "slow" ? { repo_id: 9001, full_name: "example-org/moim", enabled: true, linked_at: now } : null },
  ai_usage: { trial_limit: 3, trial_used: 1, trial_left: 2, today_used: 1, owner_daily_cap: 20 },
  app_profiles: null, external_probes: [], push_subscriptions: [],
});

async function mock(page, state, member) {
  const control = await mockPage(page, state, member, origin);
  if (["loading", "error"].includes(state)) return control;
  const rows = extra(state);
  await page.route("https://example.supabase.co/rest/v1/**", async route => {
    const name = new URL(route.request().url()).pathname.split("/").pop();
    if (!Object.hasOwn(rows, name)) return route.fallback();
    return route.fulfill({ json: rows[name], headers: { "content-range": "*/0", "access-control-expose-headers": "content-range" } });
  });
  return control;
}

// 화면 안에서 재는 자동 점검. 사람이 보는 캡처를 대신하지 않고, 어디를 먼저 볼지 알려 준다.
function inspect(mobile) {
  // 화면 낭독기 전용 글자(.sp-vh 등 clip-path: inset(50%))는 눈에 보이지 않으므로 뺀다.
  const srOnly = el => { for (let n = el; n; n = n.parentElement) if (getComputedStyle(n).clipPath.startsWith("inset(50%")) return true; return false; };
  const visible = el => {
    const r = el.getBoundingClientRect(), s = getComputedStyle(el);
    return r.width > 1 && r.height > 1 && s.visibility !== "hidden" && s.display !== "none" && !el.closest("[hidden],[aria-hidden=true],[inert]") && !srOnly(el);
  };
  const label = el => (el.getAttribute("aria-label") || el.textContent || el.getAttribute("title") || el.getAttribute("placeholder") || el.id || el.tagName).trim().replace(/\s+/g, " ").slice(0, 40);
  const where = el => { const parts = []; let n = el; for (let i = 0; n && i < 3; i++, n = n.parentElement) parts.unshift(n.tagName.toLowerCase() + (n.classList[0] ? "." + n.classList[0] : "")); return parts.join(">"); };
  const controls = [...document.querySelectorAll("a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=switch],[role=tab],[role=link]")].filter(visible);
  const small = [];
  if (mobile) for (const el of controls) {
    const r = el.getBoundingClientRect();
    // 문장 안 글자 링크는 WCAG 2.5.8 예외(인라인)라 뺀다.
    if (el.tagName === "A" && getComputedStyle(el).display === "inline") continue;
    // 줄 전체를 덮는 링크(::after 절대 위치)와, 44px 라벨 안의 체크 칸은 누르는 곳이 더 크다.
    // ::after도 44px 이상일 때만 거른다. 작은 장식 ::after가 작은 링크를 가리지 않게(T148 검수 낮음, T150).
    const after = getComputedStyle(el, "::after");
    if (after.content !== "none" && after.position === "absolute" && parseFloat(after.width) >= 44 && parseFloat(after.height) >= 44) continue;
    const box = el.closest("label")?.getBoundingClientRect();
    if (box && box.width >= 44 && box.height >= 44) continue;
    if (r.width < 44 || r.height < 44) small.push(where(el) + " '" + label(el) + "' " + Math.round(r.width) + "x" + Math.round(r.height));
  }
  const unnamed = controls.filter(el => {
    const name = (el.getAttribute("aria-label") || el.getAttribute("aria-labelledby") || el.textContent || el.getAttribute("title") || "").trim();
    const labelled = el.labels?.length || el.querySelector("img[alt]:not([alt=''])");
    return !name && !labelled;
  }).map(el => where(el));
  // 글자 대비: 글자가 바로 들어 있는 요소의 색과, 위로 올라가며 처음 만나는 불투명 바탕을 비교한다(그라데이션·그림 바탕은 건너뜀).
  const rgb = c => (c.match(/[\d.]+/g) || []).map(Number);
  const lum = ([r, g, b]) => { const f = v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }; return .2126 * f(r) + .7152 * f(g) + .0722 * f(b); };
  const lowContrast = [];
  for (const el of document.querySelectorAll("body *")) {
    if (!visible(el) || ![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
    const s = getComputedStyle(el);
    const fg = rgb(s.color);
    if (fg[3] === 0) continue;
    let bg = null, skip = false;
    for (let n = el; n; n = n.parentElement) {
      const ns = getComputedStyle(n);
      if (ns.backgroundImage !== "none") { skip = true; break; }
      const c = rgb(ns.backgroundColor);
      if (c.length === 3 || c[3] === 1) { bg = c; break; }
    }
    if (skip || !bg) continue;
    const a = lum(fg), b = lum(bg), ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
    const size = parseFloat(s.fontSize), bold = Number(s.fontWeight) >= 700;
    const need = size >= 24 || (bold && size >= 18.66) ? 3 : 4.5;
    if (ratio < need) lowContrast.push(where(el) + " '" + el.textContent.trim().slice(0, 24) + "' " + ratio.toFixed(2) + ":1");
  }
  // 잘린 글자: 넘침을 숨긴 요소에서 내용이 더 넓다(말줄임표를 일부러 쓴 곳은 뺀다).
  const clipped = [...document.querySelectorAll("body *")].filter(el => {
    if (!visible(el) || !el.textContent.trim()) return false;
    const s = getComputedStyle(el);
    return ["hidden", "clip"].includes(s.overflowX) && s.textOverflow !== "ellipsis" && el.scrollWidth > el.clientWidth + 1 && el.children.length < 3;
  }).map(el => where(el) + " '" + label(el) + "'");
  return { small: [...new Set(small)], unnamed: [...new Set(unnamed)], lowContrast: [...new Set(lowContrast)], clipped: [...new Set(clipped)],
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
}

// Tab을 눌러 처음 12개 초점에서 테두리·그림자가 보이는지 본다.
async function focusCheck(page) {
  const missing = [];
  await page.evaluate(() => { document.activeElement?.blur(); window.scrollTo(0, 0); });
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press("Tab");
    const result = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      // 초점 테두리는 그 요소나 가까운 조상(:has(:focus-visible)로 카드 전체에 그리는 경우)에 있으면 보인다.
      // 평소에도 있는 테두리·그림자(카드 그림자 등)를 초점 표시로 세지 않도록, 초점을 뺐을 때와 비교해 초점 때문에 생긴 것만 센다(T150).
      const chain = [];
      for (let n = el, i = 0; n && i < 4; n = n.parentElement, i++) chain.push(n);
      const look = n => { const s = getComputedStyle(n); return { outline: s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0 ? s.outlineStyle + s.outlineWidth + s.outlineColor : "", shadow: s.boxShadow === "none" ? "" : s.boxShadow }; };
      const focused = chain.map(look);
      el.blur();
      const resting = chain.map(look);
      // 같은 요소에 다시 초점(키보드로 온 초점이라 :focus-visible이 유지된다). 다음 Tab이 이어서 간다.
      el.focus({ preventScroll: true });
      const ring = focused.some((now, i) => (now.outline && now.outline !== resting[i].outline) || (i === 0 && now.shadow && now.shadow !== resting[i].shadow));
      return ring ? "" : (el.tagName.toLowerCase() + "." + (el.className || "") + " '" + (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 30) + "'");
    });
    if (result === null) break;
    if (result) missing.push(result);
  }
  return [...new Set(missing)];
}

// 전체 페이지 캡처는 화면을 길게 늘려 찍어, 아래에 붙은 고정 탭 막대가 캡처 중간에 찍힌다(T148 검수 낮음).
// 캡처 직전에 아래에 붙은 고정 요소를 문서 맨 아래 자리에 절대 위치로 옮긴다. 자동 점검을 모두 마친 뒤에만 부른다.
function pinBottomBars() {
  const height = document.documentElement.scrollHeight;
  for (const el of document.querySelectorAll("body *")) {
    const s = getComputedStyle(el);
    if (s.position !== "fixed") continue;
    const r = el.getBoundingClientRect();
    // 화면 아래에 붙은 막대만(배경을 덮는 전체 요소·위쪽 띠는 그대로).
    if (r.height === 0 || r.height > innerHeight / 2 || Math.abs(r.bottom - innerHeight) > 2) continue;
    // 자리를 옮기지 않고(조상 선택자 스타일 유지) 절대 위치로 바꾼 뒤, 그 기준 상자(offsetParent)의 문서 위치만큼 빼서 맨 아래에 둔다.
    // 캡처 뒤 페이지를 닫으므로 되돌리지 않는다.
    Object.assign(el.style, { position: "absolute", bottom: "auto", right: "auto", width: r.width + "px" });
    const base = el.offsetParent?.getBoundingClientRect() ?? { top: -scrollY, left: -scrollX };
    Object.assign(el.style, { top: height - r.height - (base.top + scrollY) + "px", left: r.left - base.left + "px" });
  }
}

const server = await createServer({ root, configFile: fileURLToPath(new URL("../vite.config.ts", import.meta.url)),
  server: { host: "127.0.0.1", port: 4193, strictPort: true, hmr: false },
  define: { "import.meta.env.VITE_SUPABASE_URL": JSON.stringify("https://example.supabase.co"),
    "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY": JSON.stringify("sb_publishable_qa_local_only"),
    "import.meta.env.VITE_INGEST_URL": JSON.stringify("https://ingest.ship-and-ping.invalid"),
    "import.meta.env.VITE_GITHUB_APP_SLUG": JSON.stringify("ship-and-ping-ai") } });
let browser;
const checks = {}, failures = [];
try {
  await mkdir(output, { recursive: true });
  await server.listen();
  browser = await chromium.launch({ channel: "chrome" }).catch(() => chromium.launch());
  for (const [profile, width, colorScheme, app] of profiles) {
    for (const [name, path, state, member] of scenes) {
      if (only.length && !only.includes(name)) continue;
      for (const big of [false, true]) {
        if (big && (width === 1440 || colorScheme === "dark" || !bigText.includes(name))) continue;
        const file = name + "-" + profile + (big ? "-200" : "") + ".jpg";
        const page = await browser.newPage({ viewport: { width, height: width === 1440 ? 900 : 800 }, colorScheme, locale: "ko-KR",
          timezoneId: "Asia/Seoul", serviceWorkers: "block", hasTouch: width < 1000, isMobile: app, reducedMotion: "reduce" });
        try {
          await page.clock.setFixedTime(new Date(now));
          if (app) await page.addInitScript(() => sessionStorage.setItem("ship-ping-app-mode", "1"));
          if (big) await page.addInitScript(() => addEventListener("DOMContentLoaded", () => { document.documentElement.style.fontSize = "200%"; }));
          const control = await mock(page, state, member);
          await page.goto(origin + path, { waitUntil: "domcontentloaded" });
          await page.locator("h1, [role=alert], [role=status], [aria-busy=true]").first().waitFor({ timeout: 15000 });
          if (state !== "loading") await page.waitForFunction(() => !document.querySelector("[aria-busy=true]"), null, { timeout: 8000 }).catch(() => {});
          await page.evaluate(() => document.fonts.ready);
          await page.waitForTimeout(500);
          if (state === "arriving") {
            // 대기 장면은 화면만 남기고(자동 점검은 06-overview-waiting·05-connect와 같다), 도착으로 바꿔 다음 확인을 기다린다.
            await page.screenshot({ path: fileURLToPath(new URL(file.replace(/\.jpg$/, "-wait.jpg"), output)), type: "jpeg", quality: 70 });
            control.arrive();
            await page.getByText("기록이 도착했어요").first().waitFor({ timeout: 15000 });
            await page.waitForTimeout(800);
          }
          // 자동 점검을 먼저 하고, 고정 막대를 옮기는 캡처는 마지막에 한다(옮긴 막대가 점검에 섞이지 않게).
          const found = await page.evaluate(inspect, width < 1000);
          if (!big && colorScheme === "light") found.focusMissing = await focusCheck(page);
          checks[file] = found;
          await page.evaluate(() => { document.activeElement?.blur(); window.scrollTo(0, 0); });
          await page.evaluate(pinBottomBars);
          await page.screenshot({ path: fileURLToPath(new URL(file, output)), fullPage: true, type: "jpeg", quality: 70 });
          console.log("ok", file);
        } catch (error) {
          failures.push(file + ": " + error.message.split("\n")[0]);
          console.log("FAIL", file, error.message.split("\n")[0]);
        } finally {
          await page.close();
        }
      }
    }
  }
  await writeFile(fileURLToPath(new URL("checks.json", output)), JSON.stringify({ phase, source, at: now, failures, checks }, null, 1) + "\n");
  const count = key => Object.values(checks).reduce((sum, c) => sum + (Array.isArray(c[key]) ? c[key].length : c[key] > 1 ? 1 : 0), 0);
  console.log("\n장면 " + Object.keys(checks).length + "장, 실패 " + failures.length +
    " · 가로 넘침 " + count("overflow") + " · 작은 터치 " + count("small") + " · 이름 없음 " + count("unnamed") +
    " · 대비 부족 " + count("lowContrast") + " · 잘림 " + count("clipped") + " · 포커스 안 보임 " + count("focusMissing"));
} finally {
  await browser?.close();
  await server.close();
  if (phase === "before") await rm(baseDir, { recursive: true, force: true });
}
