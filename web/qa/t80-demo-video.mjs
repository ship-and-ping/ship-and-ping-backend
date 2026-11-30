// T80 발표 시연 영상. `node qa/t80-demo-video.mjs` (web/에서 npm ci 뒤 실행, ffmpeg 필요)
// 실제 웹 앱을 예시 데이터로 띄워 Playwright로 장면별 녹화하고, 자막은 화면 안에 띠로 얹은 채 함께 녹화한다.
// ffmpeg는 장면 자르기·이어 붙이기·H.264 인코딩·대표 프레임 추출에만 쓴다.
// 숫자는 Trova 300명 시험 값에 맞춘 예시 픽스처다. 운영 DB·실제 키·개인정보를 쓰지 않는다.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdir, mkdtemp, rm, stat, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {chromium} from "playwright";
import {createServer} from "vite";
import {mockPage, now} from "./fixtures.mjs";

const output = fileURLToPath(new URL("../../docs/presentation/demo/", import.meta.url));
const origin = "http://127.0.0.1:4180";
const W = 1920, H = 1080, FPS = 30;
const at = minutes => new Date(Date.parse(now) - minutes * 60000).toISOString();
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// ---------- 예시 데이터 (Trova 300명 시험 값) ----------
const featureNames = ["장소 목록 보기", "북마크 목록 보기", "여행 목록 보기", "장소 상세 보기", "로그인", "북마크 추가", "여행 만들기"];
const features = featureNames.map((name, index) => ({
  id: "f" + index, name, kind: "auto", method: "GET", route: "/api/items/" + index, hidden: false, slow_threshold_ms: 5000,
  baselines: {p50_ms: 60 + index * 5, p95_ms: 110 + index * 10, sample_count: 400, observed_min_ms: 20, observed_max_ms: 900},
}));
// 감지 당시: CPU 100%, 처리 전 대기 54%, 대기 포함 평균 189ms
const metric = {slow_rule: "saturation", avg_ms: 189, queue_pct: 54, cpu_pct: 100, p50: 190, baseline_p50: 60, baseline_p95: 110};
const surgeStart = 10, openedAt = 8; // 급증 시작 10분 전, 2분 뒤 감지
function incidents(state) {
  const resolved = state === "resolved";
  return features.slice(0, 3).map(f => ({
    id: "i" + f.id, feature_id: f.id, kind: "slow", status: resolved ? "resolved" : "open", opened_at: at(openedAt),
    closed_at: resolved ? at(1) : null, opened_version: "63de9fb", resolved_version: null,
    metric_at_open: metric, metric_worst: null,
    notifications: [{event: "open", sent_at: at(openedAt), ok: true}],
  }));
}
// 평소 앱 전체 분당 약 20건(기능 7개에 나눔), 사건 때 분당 약 6,700건(문제 기능 3개에 몰림)
function stats(state) {
  const rows = [];
  features.forEach((f, index) => {
    for (let hour = 0; hour < 24; hour++) {
      const total = Math.round((20 * 60 / features.length) * (0.7 + ((hour * 7 + index) % 5) / 10));
      const hist = Array(16).fill(0);
      hist[1] = total;
      rows.push({feature_id: f.id, version: hour > 11 ? "a41c2e0" : "63de9fb", bucket: at(hour * 60 + 15), total, failures: 0, hist});
    }
    if (state !== "ok" && index < 3) {
      for (const minutes of [surgeStart, 5]) {
        const total = Math.round(6700 * 5 / 3 * (state === "resolved" && minutes === 5 ? 0.4 : 1));
        const hist = Array(16).fill(0);
        hist[2] = total;
        rows.push({feature_id: f.id, version: "63de9fb", bucket: at(minutes), total, failures: Math.round(total * 0.003), hist});
      }
    }
  });
  return rows;
}
const series = state => Array.from({length: 24}, (_, slot) => {
  const busy = slot > 21 && state !== "ok";
  return {slot, peaks: {system_cpu_pct: busy ? 100 : 8 + slot % 4, process_cpu_pct: busy ? 96 : 6 + slot % 3,
    steal_pct: busy ? 76 : 1, mem_used_pct: 58 + slot % 5, in_flight: busy ? 9 : 1}};
});
const profile = {profile: {language: "Java", framework: "Spring", hosting: "Render", plan: "free", cpu_cores: 1, memory_gb: 0.5, database: "postgres"}};

// 화면 상태를 바꾸면 다음 요청부터 새 상태로 응답한다.
async function mockApp(page, box) {
  await mockPage(page, "slow", true, origin);
  const app = {id: "demo", name: "트루바", url: "https://trova.example", created_at: at(9000), first_record_at: at(8000)};
  const rest = (table, json) => page.route("**/rest/v1/" + table + "**", route => {
    const body = json(route, box.state);
    const open = box.state === "problem" ? 3 : 0;
    return route.fulfill({json: body, headers: {"content-range": "*/" + open}});
  });
  await rest("apps?", route => route.request().headers().accept?.includes("vnd.pgrst.object") ? app : [app]);
  await rest("features?", route => new URL(route.request().url()).searchParams.get("kind") === "eq.deep" ? [] : features);
  await rest("incidents?", (_, state) => state === "ok" ? [] : incidents(state));
  await rest("stats_5m?", (_, state) => stats(state));
  await rest("app_versions?", () => [{version: "63de9fb", first_seen_at: at(660), last_seen_at: at(1)},
    {version: "a41c2e0", first_seen_at: at(9000), last_seen_at: at(661)}]);
  await rest("rpc/server_series", (_, state) => series(state));
  await rest("app_profiles?", () => profile);
  await rest("external_probes?", () => []);
  await rest("rpc/list_ai_keys", () => []);
  await rest("rpc/incident_server_context", () => ({since: at(openedAt), until: now,
    peaks: {system_cpu_pct: 100, steal_pct: 76, mem_used_pct: 62, in_flight: 9}}));
  await rest("rpc/incident_prompt_context", () => ({slow_start: at(surgeStart), incident_start: at(surgeStart),
    usual_rpm: 20, incident_rpm: 6700, feature_rpm: 2230, rpm_bucket: at(5), client_errors: 0, server_errors: 0, cpu_high: true}));
  await rest("rpc/incident_verification", (_, state) => ({version: null, consecutive_successes: 0, opening_rpm: 6700,
    current_rpm: state === "resolved" ? 20 : 6500}));
}

// ---------- 자막 띠 ----------
const captionCss = scale => `
  #t80-caption { position: fixed; left: 0; right: 0; bottom: 0; z-index: 2147483647; pointer-events: none;
    background: #261B40; color: #fff; text-align: center; padding: ${Math.round(34 / scale)}px ${Math.round(80 / scale)}px;
    font: 700 ${Math.round(56 / scale)}px/1.3 "Apple SD Gothic Neo", "Noto Sans KR", system-ui, sans-serif; letter-spacing: -0.01em;
    box-shadow: 0 -1px 0 rgba(255,255,255,.12); }`;
async function caption(page, text, scale) {
  await page.evaluate(([text, css]) => {
    let el = document.getElementById("t80-caption");
    if (!el) {
      const style = document.createElement("style");
      style.textContent = css;
      document.head.append(style);
      el = document.createElement("div");
      el.id = "t80-caption";
      document.body.append(el);
    }
    el.textContent = text;
  }, [text, captionCss(scale)]);
}

// 사람이 굴리는 것처럼 조금씩 스크롤한다.
async function smoothScroll(page, dy, ms) {
  const steps = Math.max(1, Math.round(ms / 40));
  for (let n = 0; n < steps; n++) {
    await page.mouse.wheel(0, dy / steps);
    await wait(ms / steps);
  }
}

// ---------- 자막 카드 ----------
const cardHtml = (lines, foot) => `<!doctype html><html lang="ko"><head><meta charset="utf-8"><style>
  html, body { margin: 0; height: 100%; background: #261B40; color: #fff;
    font-family: "Apple SD Gothic Neo", "Noto Sans KR", system-ui, sans-serif; }
  main { height: 100%; display: flex; flex-direction: column; justify-content: center; padding: 0 160px; box-sizing: border-box; gap: 36px; }
  .eyebrow { font-size: 34px; font-weight: 600; color: #C3A6FF; margin: 0; }
  h1 { font-size: 76px; line-height: 1.25; margin: 0; font-weight: 800; letter-spacing: -0.02em; }
  p.sub { font-size: 48px; line-height: 1.4; margin: 0; color: #E6E1EF; font-weight: 600; }
  .rule { width: 96px; height: 6px; background: #76E7C4; }
  .foot { font-size: 40px; color: #76E7C4; font-weight: 700; margin: 0; }
  .show { animation: in .5s ease-out both; }
  @keyframes in { from { opacity: 0; transform: translateY(12px); } }
</style></head><body><main class="show">${lines}${foot ? `<p class="foot">${foot}</p>` : ""}</main></body></html>`;

// ---------- 장면 ----------
// [파일 이름, 길이(초), 자막, 화면 설명]
const scenes = [
  {name: "01-overview-ok", seconds: 8, caption: "AI로 만든 내 앱, 쉽앤핑이 지켜봐요", screen: "개요 · 모두 괜찮아요(정상)"},
  {name: "02-surge-detected", seconds: 12, caption: "사용자 200명이 몰리자 2분 만에 감지", screen: "새로고침 → 개요에 열린 문제 3개, 숫자 카드 빨간색"},
  {name: "03-phone-alert", seconds: 10, caption: "휴대폰으로 쉬운 말 알림", screen: "휴대폰(390×844) 문제 목록 · 장소 목록 보기가 느려졌어요"},
  {name: "04-issue-prompt", seconds: 25, caption: "원인 판단과 근거를 담은 AI 요청문", screen: "문제 상세 · 판단·근거 → AI 조사 요청문 복사 → 미리 보기 펼침"},
  {name: "05-ai-result", seconds: 25, caption: "(자막 카드)", screen: "자막 카드 2장 · AI 조사 결과"},
  {name: "06-resolved", seconds: 15, caption: "평소 사용이 돌아오자 실제 기록으로 해결 확인", screen: "문제 목록 3건 해결됐어요 → 상세 · 과부하가 풀렸어요"},
  {name: "07-closing", seconds: 10, caption: "(마무리 카드)", screen: "마무리 카드 · ship-and-ping.pages.dev"},
];
// PC 화면은 1440×810으로 녹화한 뒤 ffmpeg에서 1920×1080으로 키운다(녹화는 CSS 픽셀 크기로만 찍혀 배율 설정이 소용없다).
// 자막 띠는 키운 뒤 56px이 되도록 줄여서 그린다.
const desktop = {viewport: {width: 1440, height: 810}, deviceScaleFactor: 1, zoom: W / 1440};
const full = {viewport: {width: W, height: H}, deviceScaleFactor: 1, zoom: 1};

const scripts = {
  async "01-overview-ok"(page, box, mark) {
    box.state = "ok";
    await page.goto(origin + "/apps/demo");
    await page.locator("[aria-label='앱 상태 요약']").waitFor();
    await page.getByText("모두 괜찮아요").first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    await caption(page, scenes[0].caption, desktop.zoom);
    mark();
    await wait(8000);
  },
  async "02-surge-detected"(page, box, mark) {
    box.state = "ok";
    await page.goto(origin + "/apps/demo");
    await page.getByText("모두 괜찮아요").first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    await caption(page, scenes[1].caption, desktop.zoom);
    mark();
    await wait(1800);
    box.state = "problem";
    await page.getByRole("button", {name: "새로고침"}).click();
    await page.getByText("열린 문제 3개").first().waitFor();
    await wait(4500);
    // 빨간 숫자 카드가 위에 남도록 조금만 내린다.
    await smoothScroll(page, 110, 1200);
    await wait(4000);
  },
  async "03-phone-alert"(page, box, mark) {
    box.state = "problem";
    // 바깥 틀도 앱과 같은 주소에서 열어야 iframe 안 로그인 저장값이 나뉘지 않는다.
    await page.route(origin + "/t80-phone", route => route.fulfill({contentType: "text/html; charset=utf-8", body: `<!doctype html><html><head><meta charset="utf-8"><style>
      html, body { margin: 0; height: 100%; background: #EFEBF6; overflow: hidden; }
      .phone { position: absolute; left: 50%; top: 36px; transform: translateX(-50%); width: 390px; height: 844px;
        border-radius: 44px; overflow: hidden; background: #fff; box-shadow: 0 0 0 12px #1E1535, 0 30px 60px -20px rgba(38,27,64,.45); }
      iframe { border: 0; width: 390px; height: 844px; display: block; }
    </style></head><body><div class="phone"><iframe src="/apps/demo/issues"></iframe></div></body></html>`}));
    await page.goto(origin + "/t80-phone");
    const frame = page.frameLocator("iframe");
    await frame.getByText("장소 목록 보기가 느려졌어요").first().waitFor({timeout: 20000}).catch(async error => {
      const text = await frame.locator("body").innerText().catch(() => "(iframe 본문 없음)");
      throw Error("03 휴대폰 화면: " + page.frames().map(f => f.url()).join(", ") + " :: " + text.slice(0, 600), {cause: error});
    });
    await page.frames()[1].evaluate(() => document.fonts.ready);
    await caption(page, scenes[2].caption, 1);
    mark();
    await wait(10000);
  },
  async "04-issue-prompt"(page, box, mark) {
    box.state = "problem";
    await page.goto(origin + "/apps/demo/issues/if0");
    await page.locator("[aria-label='문제 종류']").waitFor();
    await page.evaluate(() => document.fonts.ready);
    await caption(page, scenes[3].caption, desktop.zoom);
    mark();
    await wait(3500);
    await smoothScroll(page, 170, 1200);
    await wait(4500);
    const copy = page.locator(".issue-copy").getByRole("button", {name: /AI 조사 요청문 복사/});
    await copy.hover();
    await wait(600);
    await copy.click();
    await wait(2700);
    const summary = page.getByText("보낼 내용 미리 보기");
    const box1 = await summary.boundingBox();
    await smoothScroll(page, Math.max(0, box1.y - 260), 1600);
    await wait(500);
    await summary.click();
    await wait(1500);
    await smoothScroll(page, 900, 6000);
    await wait(3000);
  },
  async "05-ai-result"(page, _box, mark) {
    await page.setContent(cardHtml(`<p class="eyebrow">요청문만 받은 코딩 AI</p><div class="rule"></div>
      <h1>45초 만에<br>“서버 용량 부족, 코드 문제 아님”</h1>`));
    await page.evaluate(() => document.fonts.ready);
    mark();
    await wait(12500);
    await page.setContent(cardHtml(`<p class="eyebrow">요청문만 받은 코딩 AI</p><div class="rule"></div>
      <h1>증설은 비교만,<br>코드는 건드리지 않음</h1>`));
    await wait(12500);
  },
  async "06-resolved"(page, box, mark) {
    box.state = "resolved";
    await page.goto(origin + "/apps/demo/issues");
    await page.getByText("해결됐어요").first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    await caption(page, scenes[5].caption, desktop.zoom);
    mark();
    await wait(3000);
    await page.getByRole("button", {name: /해결됨/}).click().catch(() => page.getByText("해결됨").first().click());
    await wait(4000);
    await page.getByRole("link", {name: "장소 목록 보기가 느려졌어요"}).first().click();
    await page.getByText("과부하가 풀렸어요").first().waitFor();
    await wait(8000);
  },
  async "07-closing"(page, _box, mark) {
    await page.setContent(cardHtml(`<p class="eyebrow">쉽앤핑 Ship &amp; Ping</p><div class="rule"></div>
      <h1>출시한 다음은<br>쉽앤핑이 지켜볼게요</h1>`, "ship-and-ping.pages.dev"));
    await page.evaluate(() => document.fonts.ready);
    mark();
    await wait(10000);
  },
};

const only = process.argv.slice(2);
const work = await mkdtemp(join(tmpdir(), "t80-"));
const ffmpeg = (...args) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], {stdio: "inherit"});
const server = await createServer({server: {host: "127.0.0.1", port: 4180, strictPort: true, hmr: false},
  define: {"import.meta.env.VITE_SUPABASE_URL": JSON.stringify("https://example.supabase.co"),
    "import.meta.env.VITE_INGEST_URL": JSON.stringify("https://ingest.ship-and-ping.invalid"),
    "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY": JSON.stringify("sb_publishable_qa_local_only")}});
let browser;
try {
  await mkdir(output, {recursive: true});
  await server.listen();
  browser = await chromium.launch({channel: process.platform === "win32" ? "msedge" : "chrome"});
  // 첫 접속의 모듈 변환을 미리 끝내 녹화 중 빈 화면을 줄인다.
  {
    const warm = await browser.newPage();
    const box = {state: "ok"};
    await mockApp(warm, box);
    await warm.goto(origin + "/apps/demo");
    await warm.getByText("모두 괜찮아요").first().waitFor({timeout: 60000});
    await warm.close();
  }
  const clips = [];
  for (const scene of scenes) {
    const clip = join(work, scene.name + ".mp4");
    clips.push(clip);
    if (only.length && !only.includes(scene.name)) continue;
    const size = scene.name === "03-phone-alert" || scene.name.startsWith("05") || scene.name.startsWith("07") ? full : desktop;
    const context = await browser.newContext({viewport: size.viewport, deviceScaleFactor: size.deviceScaleFactor, colorScheme: "light", locale: "ko-KR", timezoneId: "Asia/Seoul",
      serviceWorkers: "block", reducedMotion: "no-preference", permissions: ["clipboard-read", "clipboard-write"],
      recordVideo: {dir: join(work, scene.name), size: size.viewport}});
    const page = await context.newPage();
    const started = Date.now();
    await page.clock.setFixedTime(new Date(now));
    const box = {state: "ok"};
    await mockApp(page, box);
    let ready = 0;
    await scripts[scene.name](page, box, () => { ready = Date.now(); }).catch(async error => {
      // 막힌 장면의 화면 글을 함께 남겨 다시 실행하지 않고도 원인을 볼 수 있게 한다.
      const text = await page.locator("body").innerText().catch(() => "(본문 없음)");
      throw Error(scene.name + " 실패 · " + page.url() + " :: " + text.slice(0, 600), {cause: error});
    });
    assert.ok(ready, scene.name + " 준비 신호 없음");
    // 녹화 끝이 잘리지 않도록 마지막 화면을 1초 더 담는다.
    await wait(1000);
    const raw = await page.video().path();
    await context.close();
    // 준비 신호부터 장면 길이만큼 자른다. 녹화 시작 지연을 감안해 0.15초 여유를 두고,
    // 그래도 모자라면 마지막 프레임을 늘려 장면 길이를 정확히 맞춘다.
    const start = Math.max(0, (ready - started) / 1000 + 0.15);
    ffmpeg("-ss", start.toFixed(2), "-i", raw, "-vf",
      `fps=${FPS},scale=${W}:${H}:flags=lanczos,tpad=stop_mode=clone:stop_duration=3,format=yuv420p`, "-t", String(scene.seconds), "-c:v", "libx264", "-preset", "slow", "-crf", "16", "-an", clip);
    const length = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", clip]).toString());
    assert.ok(Math.abs(length - scene.seconds) < 0.2, scene.name + " 길이 " + length + "초");
    console.log(scene.name, "녹화", length.toFixed(2) + "초");
  }
  if (!only.length) {
    const list = join(work, "list.txt");
    await writeFile(list, clips.map(clip => "file '" + clip + "'").join("\n") + "\n");
    const video = join(output, "shipandping-demo.mp4");
    ffmpeg("-f", "concat", "-safe", "0", "-i", list, "-c:v", "libx264", "-preset", "slow", "-crf", "20", "-r", String(FPS),
      "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-an", video);
    let offset = 0;
    for (const scene of scenes) {
      // 장면마다 동작이 끝난 뒤의 모습을 대표 프레임으로 고른다.
      // 06은 상세로 넘어가기 전, 해결된 3건이 보이는 목록에서 고른다.
      const pick = offset + scene.seconds * (scene.name.startsWith("05") ? 0.25 : scene.name.startsWith("06") ? 0.4 : 0.8);
      ffmpeg("-ss", pick.toFixed(2), "-i", video, "-frames:v", "1", join(output, "frame-" + scene.name + ".png"));
      offset += scene.seconds;
    }
    const {size} = await stat(video);
    console.log("영상", video, offset + "초", (size / 1048576).toFixed(1) + "MB");
  } else {
    console.log("장면 클립 폴더", work);
  }
} finally {
  await browser?.close();
  await server.close();
  if (!only.length) await rm(work, {recursive: true, force: true});
}
