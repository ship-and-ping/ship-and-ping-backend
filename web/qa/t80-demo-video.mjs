// T80 시연 영상 2판(80초 이내). `node qa/t80-demo-video.mjs` (web/에서 npm ci 뒤 실행, ffmpeg 필요)
// 실제 웹 앱을 예시 데이터로 띄워 Playwright로 장면별 녹화하고, 자막 띠와 양 캐릭터는 화면 안에 얹은 채 함께 녹화한다.
// 카드 장면(훅·AI 결과·이점·마무리)은 브랜드 자산(앱 아이콘·워드마크·양 SVG)으로 만든 HTML을 녹화한다.
// ffmpeg는 장면 자르기·이어 붙이기·H.264 인코딩·대표 프레임 추출에만 쓴다.
// 숫자는 Trova 300명 시험 값에 맞춘 예시 픽스처다. 운영 DB·실제 키·개인정보를 쓰지 않는다.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdir, mkdtemp, readFile, rm, stat, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {chromium} from "playwright";
import {createServer} from "vite";
import {mockPage} from "./fixtures.mjs";

const output = fileURLToPath(new URL("../../docs/presentation/demo/", import.meta.url));
const origin = "http://127.0.0.1:4180";
const W = 1920, H = 1080, FPS = 30;
// 이야기가 새벽이라 화면 시각도 한국 시간 오전 3시 10분으로 맞춘다(5분 단위 집계와 어긋나지 않는 시각).
const now = "2026-11-24T18:10:00Z";
const at = minutes => new Date(Date.parse(now) - minutes * 60000).toISOString();
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// ---------- 브랜드 자산 ----------
const asset = path => fileURLToPath(new URL(path, import.meta.url));
const dataUri = async path => "data:image/png;base64," + (await readFile(asset(path))).toString("base64");
const iconPng = await dataUri("../public/sheep-512.png");
const wordmarkPng = await dataUri("../../docs/design/brand/ship-and-ping-wordmark.png");
const sheepSvg = (await readFile(asset("../../docs/design/brand/sheep.svg"), "utf8")).replace(/<title>[^<]*<\/title>/, "");
// 양의 움직임은 뿔 가운데 점의 반짝임과 레이더 고리뿐이다. calm은 느린 반짝임, alert는 고리까지.
const sheepCss = `
  .t80-sheep svg { display: block; width: 100%; height: auto; overflow: visible; }
  .t80-sheep #horn circle { animation: t80-glow 3.2s ease-in-out infinite; }
  .t80-sheep.alert #horn circle { animation-duration: 1.2s; }
  .t80-sheep.alert #pings { opacity: 1; }
  .t80-sheep.alert #pings circle { transform-box: fill-box; transform-origin: center; animation: t80-ping 1.8s ease-out infinite; }
  @keyframes t80-glow { 0%, 100% { fill: #C3A6FF; } 50% { fill: #FFFFFF; } }
  @keyframes t80-ping { from { transform: scale(.25); opacity: .9; } to { transform: scale(1); opacity: 0; } }`;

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
  const app = {id: "demo", name: "Trova", url: "https://trova.example", created_at: at(9000), first_record_at: at(8000)};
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

// ---------- 자막 띠 + 지켜보는 양 ----------
// 띠 높이는 키운 뒤 약 141px(글자 56px × 1.3 + 위아래 34px). 양 배지는 띠 윗선에 걸쳐 오른쪽에 둔다.
const px = (value, scale) => Math.round(value / scale) + "px";
const overlayCss = scale => `
  #t80-caption { position: fixed; left: 0; right: 0; bottom: 0; z-index: 2147483646; pointer-events: none;
    background: #261B40; color: #fff; text-align: center; padding: ${px(34, scale)} ${px(260, scale)};
    font: 700 ${px(56, scale)}/1.3 "Apple SD Gothic Neo", "Noto Sans KR", system-ui, sans-serif; letter-spacing: -0.01em;
    box-shadow: 0 -1px 0 rgba(255,255,255,.12); }
  #t80-watch { position: fixed; right: ${px(64, scale)}; bottom: ${px(57, scale)}; width: ${px(168, scale)}; height: ${px(168, scale)};
    z-index: 2147483647; pointer-events: none; box-sizing: border-box; border-radius: 50%; background: #261B40;
    border: ${px(5, scale)} solid #C3A6FF; display: grid; place-items: center; transition: border-color .3s; }
  #t80-watch > div { width: 70%; }
  #t80-watch.alert { border-color: #76E7C4; animation: t80-ring 1.6s ease-out infinite; }
  @keyframes t80-ring { from { box-shadow: 0 0 0 0 rgba(118,231,196,.75); } to { box-shadow: 0 0 0 ${px(44, scale)} rgba(118,231,196,0); } }
  ${sheepCss}`;
// mood: "calm" | "alert" | null(양 없음)
async function caption(page, text, scale, mood = null) {
  await page.evaluate(([text, css, svg, mood]) => {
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
    if (mood && !document.getElementById("t80-watch")) {
      const watch = document.createElement("div");
      watch.id = "t80-watch";
      watch.innerHTML = '<div class="t80-sheep">' + svg + "</div>";
      document.body.append(watch);
    }
    if (mood) window.t80Mood(mood);
  }, [text, overlayCss(scale), sheepSvg, mood]);
}
const moodScript = () => {
  window.t80Mood = mood => {
    const watch = document.getElementById("t80-watch");
    if (!watch) return;
    watch.classList.toggle("alert", mood === "alert");
    watch.firstElementChild.classList.toggle("alert", mood === "alert");
  };
};
const setMood = (page, mood) => page.evaluate(mood => window.t80Mood(mood), mood);

// 사람이 굴리는 것처럼 조금씩 스크롤한다.
async function smoothScroll(page, dy, ms) {
  const steps = Math.max(1, Math.round(ms / 40));
  for (let n = 0; n < steps; n++) {
    await page.mouse.wheel(0, dy / steps);
    await wait(ms / steps);
  }
}

// ---------- 카드 ----------
// 왼쪽에 글, 오른쪽에 그림(양 또는 조용한 휴대폰). 한 카드에 큰 문장 하나.
const lockup = size => `<div class="lockup"><img src="${iconPng}" width="${size}" height="${size}" alt=""><img src="${wordmarkPng}" width="${size}" height="${size}" alt=""></div>`;
const sheep = mood => `<div class="t80-sheep ${mood}">${sheepSvg}</div>`;
const cardHtml = (text, art) => `<!doctype html><html lang="ko"><head><meta charset="utf-8"><style>
  html, body { margin: 0; height: 100%; background: #261B40; color: #fff; overflow: hidden;
    font-family: "Apple SD Gothic Neo", "Noto Sans KR", system-ui, sans-serif; }
  body { display: flex; align-items: center; padding: 0 150px; box-sizing: border-box; gap: 90px; }
  main { flex: 1; display: flex; flex-direction: column; gap: 36px; animation: in .5s ease-out both; }
  aside { flex: none; width: 430px; animation: in .6s .15s ease-out both; }
  .lockup { display: flex; gap: 20px; }
  .lockup img { border-radius: 23%; box-shadow: 0 0 0 2px rgba(195,166,255,.35); display: block; }
  .eyebrow { font-size: 40px; font-weight: 600; color: #C3A6FF; margin: 0; }
  h1 { font-size: 84px; line-height: 1.25; margin: 0; font-weight: 800; letter-spacing: -0.02em; word-break: keep-all; }
  p.sub { font-size: 56px; line-height: 1.4; margin: 0; color: #E6E1EF; font-weight: 600; word-break: keep-all; }
  .rule { width: 96px; height: 6px; background: #76E7C4; }
  .pill { align-self: flex-start; font-size: 56px; font-weight: 800; color: #261B40; background: #76E7C4; padding: 12px 36px; border-radius: 999px; margin: 0; }
  .url { font-size: 68px; color: #76E7C4; font-weight: 800; margin: 0; letter-spacing: -0.01em; }
  ol { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 44px; }
  li { display: flex; align-items: center; gap: 32px; font-size: 64px; font-weight: 800; letter-spacing: -0.02em; animation: in .45s ease-out both; }
  li:nth-child(1) { animation-delay: .3s; } li:nth-child(2) { animation-delay: 1.9s; } li:nth-child(3) { animation-delay: 3.5s; }
  li b { flex: none; width: 76px; height: 76px; border-radius: 50%; background: #76E7C4; color: #261B40; font-size: 44px;
    display: grid; place-items: center; }
  .quiet { margin: 0 auto; width: 300px; height: 600px; box-sizing: border-box; border-radius: 48px; border: 10px solid #3B2E5E; background: #1B1330;
    display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 18px; }
  .quiet .time { font-size: 60px; font-weight: 700; color: #8E84A8; }
  .quiet .none { font-size: 32px; font-weight: 600; color: #6B6187; }
  @keyframes in { from { opacity: 0; transform: translateY(14px); } }
  ${sheepCss}
</style></head><body><main>${text}</main><aside>${art}</aside></body></html>`;

// 휴대폰 장면의 바깥 틀: 가운데 기기 틀, 왼쪽에 알리는 양, 오른쪽에 실제 시험 값 두 개.
const phoneHtml = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><style>
  html, body { margin: 0; height: 100%; background: #EFEBF6; overflow: hidden; color: #261B40;
    font-family: "Apple SD Gothic Neo", "Noto Sans KR", system-ui, sans-serif; }
  .phone { position: absolute; left: 50%; top: 36px; transform: translateX(-50%); width: 390px; height: 844px;
    border-radius: 44px; overflow: hidden; background: #fff; box-shadow: 0 0 0 12px #1E1535, 0 30px 60px -20px rgba(38,27,64,.45); }
  iframe { border: 0; width: 390px; height: 844px; display: block; }
  .t80-sheep { position: absolute; left: 250px; top: 300px; width: 360px; }
  .facts { position: absolute; left: 1290px; top: 300px; display: flex; flex-direction: column; gap: 48px; }
  .facts p { margin: 0; font-size: 44px; font-weight: 700; color: #5B4E7A; }
  .facts strong { display: block; font-size: 104px; line-height: 1.1; font-weight: 800; color: #261B40; letter-spacing: -0.02em; }
  ${sheepCss}
</style></head><body><div class="t80-sheep alert">${sheepSvg}</div>
<div class="phone"><iframe src="/apps/demo/issues"></iframe></div>
<div class="facts"><p>감지까지<strong>2분</strong></p><p>알림까지<strong>2초</strong></p></div></body></html>`;

// ---------- 장면 ----------
// full: 1920×1080 그대로 녹화(카드·휴대폰). 나머지 PC 화면은 1440×810으로 녹화한 뒤 ffmpeg에서 1920×1080으로 키운다
// (녹화는 CSS 픽셀 크기로만 찍혀 배율 설정이 소용없다). 자막 띠와 양은 키운 뒤 크기가 맞도록 줄여서 그린다.
// pick: 대표 프레임을 고를 위치(장면 길이에 대한 비율).
const scenes = [
  {name: "01-hook", seconds: 7, full: true, pick: 0.7, caption: "새벽에 내 앱이 멈췄다면, 언제 알 수 있을까요?", screen: "카드 · 앱 아이콘+워드마크, 알림 없는 조용한 휴대폰(오전 3:02)", brand: "앱 아이콘, 워드마크"},
  {name: "02-surge-detected", seconds: 9, pick: 0.6, caption: "사용자가 몰린 순간, 쉽앤핑이 2분 만에 감지", screen: "실제 앱(PC) · 개요 모두 괜찮아요 → 새로고침 → 열린 문제 3개, 숫자 카드 빨간색", brand: "양 배지(감지 순간 레이더 고리)"},
  {name: "03-phone-alert", seconds: 8, full: true, pick: 0.7, caption: "2초 뒤, 휴대폰에 쉬운 한국어 알림", screen: "실제 앱(휴대폰 틀 390×844) · 장소 목록 보기가 느려졌어요 외 2건, 옆에 감지 2분·알림 2초", brand: "양(뿔 레이더 고리)"},
  {name: "04-issue-prompt", seconds: 15, pick: 0.8, caption: "‘AI 조사 요청문 복사’ 한 번이면 준비 끝", screen: "실제 앱(PC) · 문제 상세 판단·근거 → AI 조사 요청문 복사 → 보낼 내용 미리 보기", brand: "양 배지"},
  {name: "05-ai-result", seconds: 8, full: true, pick: 0.7, caption: "코딩 AI에 붙여 넣으면 45초 만에 원인 파악", screen: "카드 · “서버 용량 부족, 코드 문제 아님”", brand: "양"},
  {name: "06-resolved", seconds: 10, pick: 0.35, caption: "괜찮아지면 ‘해결됐어요’까지 확인해 줘요", screen: "실제 앱(PC) · 문제 목록 해결됨 3건 → 상세 과부하가 풀렸어요", brand: "양 배지"},
  {name: "07-benefits", seconds: 9, full: true, pick: 0.8, caption: "설정은 요청문 붙여 넣기 한 번 / 쉬운 한국어 알림 / 고쳤는지까지 확인", screen: "카드 · 이점 세 줄이 차례로 등장", brand: "양"},
  {name: "08-cta", seconds: 8, full: true, pick: 0.7, caption: "출시한 다음은 쉽앤핑이 지켜볼게요 · 무료 베타 · 앱 3개까지 · ship-and-ping.pages.dev", screen: "마무리 카드", brand: "앱 아이콘, 워드마크, 양(레이더 고리)"},
];
const total = scenes.reduce((sum, scene) => sum + scene.seconds, 0);
assert.ok(total <= 80, "영상 길이 " + total + "초가 80초를 넘는다");
const captionOf = name => scenes.find(scene => scene.name === name).caption;
const desktop = {viewport: {width: 1440, height: 810}, zoom: W / 1440};
const full = {viewport: {width: W, height: H}, zoom: 1};

const scripts = {
  async "01-hook"(page, _box, mark) {
    await page.setContent(cardHtml(`${lockup(132)}
      <h1>새벽에 내 앱이 멈췄다면,<br>언제 알 수 있을까요?</h1>`,
      `<div class="quiet"><span class="time">오전 3:02</span><span class="none">새 알림 없음</span></div>`));
    await page.evaluate(() => document.fonts.ready);
    mark();
    await wait(7000);
  },
  async "02-surge-detected"(page, box, mark) {
    box.state = "ok";
    await page.goto(origin + "/apps/demo");
    await page.getByText("모두 괜찮아요").first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    await caption(page, captionOf("02-surge-detected"), desktop.zoom, "calm");
    mark();
    await wait(1500);
    box.state = "problem";
    await page.getByRole("button", {name: "새로고침"}).click();
    await page.getByText("열린 문제 3개").first().waitFor();
    await setMood(page, "alert");
    await wait(3000);
    // 빨간 숫자 카드가 위에 남도록 조금만 내린다.
    await smoothScroll(page, 110, 900);
    await wait(3200);
  },
  async "03-phone-alert"(page, box, mark) {
    box.state = "problem";
    // 바깥 틀도 앱과 같은 주소에서 열어야 iframe 안 로그인 저장값이 나뉘지 않는다.
    await page.route(origin + "/t80-phone", route => route.fulfill({contentType: "text/html; charset=utf-8", body: phoneHtml}));
    await page.goto(origin + "/t80-phone");
    const frame = page.frameLocator("iframe");
    await frame.getByText("장소 목록 보기가 느려졌어요").first().waitFor({timeout: 20000}).catch(async error => {
      const text = await frame.locator("body").innerText().catch(() => "(iframe 본문 없음)");
      throw Error("03 휴대폰 화면: " + page.frames().map(f => f.url()).join(", ") + " :: " + text.slice(0, 600), {cause: error});
    });
    await page.frames()[1].evaluate(() => document.fonts.ready);
    await caption(page, captionOf("03-phone-alert"), 1);
    mark();
    await wait(8000);
  },
  async "04-issue-prompt"(page, box, mark) {
    box.state = "problem";
    await page.goto(origin + "/apps/demo/issues/if0");
    await page.locator("[aria-label='문제 종류']").waitFor();
    await page.evaluate(() => document.fonts.ready);
    await caption(page, captionOf("04-issue-prompt"), desktop.zoom, "calm");
    mark();
    await wait(1800);
    await smoothScroll(page, 170, 900);
    await wait(2200);
    const copy = page.locator(".issue-copy").getByRole("button", {name: /AI 조사 요청문 복사/});
    await copy.hover();
    await wait(500);
    await copy.click();
    await wait(1800);
    const summary = page.getByText("보낼 내용 미리 보기");
    const box1 = await summary.boundingBox();
    await smoothScroll(page, Math.max(0, box1.y - 260), 1100);
    await wait(300);
    await summary.click();
    await wait(900);
    await smoothScroll(page, 900, 3600);
    await wait(2000);
  },
  async "05-ai-result"(page, _box, mark) {
    await page.setContent(cardHtml(`<p class="eyebrow">요청문을 코딩 AI에 붙여 넣으면</p><div class="rule"></div>
      <h1>45초 만에 원인 파악</h1><p class="sub">“서버 용량 부족, 코드 문제 아님”</p>`, sheep("calm")));
    await page.evaluate(() => document.fonts.ready);
    mark();
    await wait(8000);
  },
  async "06-resolved"(page, box, mark) {
    box.state = "resolved";
    await page.goto(origin + "/apps/demo/issues");
    await page.getByText("해결됐어요").first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    await caption(page, captionOf("06-resolved"), desktop.zoom, "calm");
    mark();
    await wait(2000);
    await page.getByRole("button", {name: /해결됨/}).click().catch(() => page.getByText("해결됨").first().click());
    await wait(2500);
    await page.getByRole("link", {name: "장소 목록 보기가 느려졌어요"}).first().click();
    await page.getByText("과부하가 풀렸어요").first().waitFor();
    // 페이지를 옮기면 얹어 둔 자막과 양이 사라질 수 있어 다시 얹는다(있으면 그대로 둔다).
    await caption(page, captionOf("06-resolved"), desktop.zoom, "calm");
    await wait(5200);
  },
  async "07-benefits"(page, _box, mark) {
    await page.setContent(cardHtml(`<p class="eyebrow">쉽앤핑을 쓰면</p><div class="rule"></div>
      <ol><li><b>1</b>설정은 요청문 붙여 넣기 한 번</li><li><b>2</b>쉬운 한국어 알림</li><li><b>3</b>고쳤는지까지 확인</li></ol>`, sheep("calm")));
    await page.evaluate(() => document.fonts.ready);
    mark();
    await wait(9000);
  },
  async "08-cta"(page, _box, mark) {
    await page.setContent(cardHtml(`${lockup(132)}
      <h1>출시한 다음은<br>쉽앤핑이 지켜볼게요</h1>
      <p class="pill">무료 베타 · 앱 3개까지</p><p class="url">ship-and-ping.pages.dev</p>`, sheep("alert")));
    await page.evaluate(() => document.fonts.ready);
    mark();
    await wait(8000);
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
    const size = scene.full ? full : desktop;
    const context = await browser.newContext({viewport: size.viewport, deviceScaleFactor: 1, colorScheme: "light", locale: "ko-KR", timezoneId: "Asia/Seoul",
      serviceWorkers: "block", reducedMotion: "no-preference", permissions: ["clipboard-read", "clipboard-write"],
      recordVideo: {dir: join(work, scene.name), size: size.viewport}});
    const page = await context.newPage();
    const started = Date.now();
    await page.clock.setFixedTime(new Date(now));
    await page.addInitScript(moodScript);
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
      // 장면마다 동작이 끝난 뒤의 모습을 대표 프레임으로 고른다(06은 상세로 넘어가기 전, 해결된 3건이 보이는 목록).
      ffmpeg("-ss", (offset + scene.seconds * scene.pick).toFixed(2), "-i", video, "-frames:v", "1", join(output, "frame-" + scene.name + ".png"));
      offset += scene.seconds;
    }
    const length = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", video]).toString());
    assert.ok(length <= 80, "영상 길이 " + length + "초가 80초를 넘는다");
    const {size} = await stat(video);
    console.log("영상", video, length.toFixed(2) + "초", (size / 1048576).toFixed(1) + "MB");
  } else {
    console.log("장면 클립 폴더", work);
  }
} finally {
  await browser?.close();
  await server.close();
  if (!only.length) await rm(work, {recursive: true, force: true});
}
