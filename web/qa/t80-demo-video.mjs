// T80 시연 영상 3판(80초 이내, 내레이션·배경음악 포함. 소리는 4차에서 또렷하게 다듬었다). web/에서 npm ci 뒤 실행한다(ffmpeg 필요).
//   node qa/t80-demo-video.mjs --assets=<폴더> --resolved=<파일> --bgm=<파일> --tts=<edge-tts 실행 파일>
//   node qa/t80-demo-video.mjs narration --tts=<...>   내레이션만 합성해 길이 표를 찍는다(녹화 없음)
// 실제 웹 앱을 예시 데이터로 띄워 Playwright로 장면별 녹화하고, 자막 띠와 양 캐릭터는 화면 안에 얹은 채 함께 녹화한다.
// 카드 장면(훅·AI 결과·이점·마무리)은 브랜드 자산(앱 아이콘·워드마크·양 SVG)으로 만든 HTML을 녹화한다.
// 휴대폰 장면(03·04·07)은 틀과 글만 녹화한 뒤, ffmpeg가 실제 iPhone 녹화·iOS 시뮬레이터 녹화를 틀 안에 얹는다.
// 재료(휴대폰·시뮬레이터 녹화, 배경음악)는 용량 때문에 레포에 없다. 인자나 환경 변수(T80_ASSETS 등)로 경로를 준다.
// 웹 장면의 숫자는 Trova 300명 시험 값에 맞춘 예시 픽스처다. 운영 DB·실제 키·개인정보를 쓰지 않는다.
import assert from "node:assert/strict";
import {execFileSync, spawnSync} from "node:child_process";
import {mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile} from "node:fs/promises";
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
      // HTML 파서로 읽어 노드째 옮긴다(문자열을 DOM에 직접 넣지 않는다는 보안 테스트 규칙).
      const sheep = document.createElement("div");
      sheep.className = "t80-sheep";
      const parsed = new DOMParser().parseFromString(svg, "text/html");
      sheep.append(...parsed.body.childNodes);
      watch.append(sheep);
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
// 앱 아이콘은 영문 워드마크 하나다(T82에서 양 아이콘을 대신했다).
const lockup = size => `<div class="lockup"><img src="${wordmarkPng}" width="${size}" height="${size}" alt=""></div>`;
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
  ol.tight li { font-size: 54px; white-space: nowrap; }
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

// ---------- 휴대폰 틀 ----------
// 틀과 글만 HTML로 그리고, 틀 안 화면(398×862)은 ffmpeg가 실제 녹화를 둥근 모서리로 얹는다.
const PW = 398, PH = 862, PR = 46;
const bezelCss = (x, y) => `.bezel { position: absolute; left: ${x}px; top: ${y}px; width: ${PW}px; height: ${PH}px; border-radius: ${PR}px;
    background: #000; box-shadow: 0 0 0 12px #1E1535, 0 30px 60px -20px rgba(38,27,64,.45); }`;
const stageCss = `html, body { margin: 0; height: 100%; background: #EFEBF6; overflow: hidden; color: #261B40;
    font-family: "Apple SD Gothic Neo", "Noto Sans KR", system-ui, sans-serif; }
  .tag { position: absolute; margin: 0; font-size: 36px; font-weight: 800; color: #fff; background: #261B40; padding: 8px 26px; border-radius: 999px; white-space: nowrap; }`;
// 휴대폰 한 대: 가운데 기기 틀, 왼쪽에 양, 오른쪽에 실제 시험 값.
const phoneAt = {x: 761, y: 30};
const phoneHtml = (mood, facts) => `<!doctype html><html lang="ko"><head><meta charset="utf-8"><style>
  ${stageCss}
  ${bezelCss(phoneAt.x, phoneAt.y)}
  .t80-sheep { position: absolute; left: 250px; top: 300px; width: 360px; }
  .facts { position: absolute; left: 1290px; top: 250px; display: flex; flex-direction: column; gap: 44px; }
  .facts p { margin: 0; font-size: 44px; font-weight: 700; color: #5B4E7A; }
  .facts strong { display: block; font-size: 104px; line-height: 1.1; font-weight: 800; color: #261B40; letter-spacing: -0.02em; }
  .facts .tag { position: static; align-self: flex-start; font-size: 36px; color: #fff; }
  ${sheepCss}
</style></head><body><div class="t80-sheep ${mood}">${sheepSvg}</div>
<div class="bezel"></div>
<div class="facts"><p class="tag">실제 iPhone 화면</p>${facts}</div></body></html>`;
// 웹과 앱 나란히: 왼쪽에 실제 웹 앱(PC 크기 1440×900을 0.8배로), 오른쪽에 기기 틀.
const pairAt = {x: 1400, y: 30};
const pairHtml = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><style>
  ${stageCss}
  ${bezelCss(pairAt.x, pairAt.y)}
  .web { position: absolute; left: 70px; top: 130px; width: 1152px; height: 720px; border-radius: 18px; overflow: hidden; background: #fff;
    box-shadow: 0 0 0 2px #D9D1EA, 0 30px 60px -24px rgba(38,27,64,.4); }
  iframe { border: 0; width: 1440px; height: 900px; display: block; transform: scale(.8); transform-origin: 0 0; }
</style></head><body><p class="tag" style="left:70px;top:44px">PC 웹</p><p class="tag" style="left:1262px;top:44px">앱</p>
<div class="web"><iframe src="/apps/demo/issues/if0"></iframe></div><div class="bezel"></div></body></html>`;

// ---------- 재료 경로 ----------
// --이름=값 인자가 먼저, 없으면 환경 변수 T80_이름.
const flags = Object.fromEntries(process.argv.slice(2).filter(arg => arg.startsWith("--")).map(arg => {
  const cut = arg.indexOf("=");
  return [arg.slice(2, cut), arg.slice(cut + 1)];
}));
const input = name => {
  const value = flags[name] ?? process.env["T80_" + name.toUpperCase()];
  assert.ok(value, "--" + name + "=<경로> 인자나 T80_" + name.toUpperCase() + " 환경 변수가 필요하다");
  return value;
};
const material = file => join(input("assets"), file);

// ---------- 장면 ----------
// full: 1920×1080 그대로 녹화(카드·휴대폰 틀). 나머지 PC 화면은 1440×810으로 녹화한 뒤 ffmpeg에서 1920×1080으로 키운다
// (녹화는 CSS 픽셀 크기로만 찍혀 배율 설정이 소용없다). 자막 띠와 양은 키운 뒤 크기가 맞도록 줄여서 그린다.
// pick: 대표 프레임을 고를 위치(장면 길이에 대한 비율).
// say: 내레이션. 숫자는 음성 합성이 잘못 읽지 않게 한글로 적는다(대본 표기는 docs/presentation/demo/narration.md).
// phone: 틀 안에 얹을 실제 녹화. parts는 [파일, 시작 초, 길이 초]를 차례로 이어 붙인다(멈춘 구간은 건너뛴다).
const scenes = [
  {name: "01-hook", seconds: 6, full: true, pick: 0.7, caption: "새벽에 내 앱이 멈췄다면, 언제 알 수 있을까요?",
    say: "새벽에 내 앱이 멈췄다면, 언제 알 수 있을까요?"},
  {name: "02-surge-detected", seconds: 8, pick: 0.6, caption: "사용자가 몰린 순간, 쉽앤핑이 2분 만에 감지",
    say: "사용자가 갑자기 몰려 앱이 느려지자, 쉽앤핑이 이 분 만에 알아챘습니다."},
  {name: "03-phone-alert", seconds: 8.5, full: true, pick: 0.45, caption: "2초 뒤, 휴대폰에 바로 알림 — 실제 화면",
    say: "그리고 이 초 뒤, 휴대폰에 알림이 옵니다. 실제 휴대폰 화면이에요.",
    phone: {...phoneAt, parts: () => [[material("phone-push-s2.mov"), 1.2, 8.5]]}},
  {name: "04-web-and-app", seconds: 9, full: true, pick: 0.9, caption: "웹에서도, 앱에서도 같은 문제를 바로",
    say: "웹에서도, 앱에서도 같은 문제를 바로 볼 수 있어요. 홈 화면 아이콘을 누르면 앱처럼 열립니다.",
    phone: {...pairAt, parts: () => [[material("app-open.mp4"), 2.0, 2.75], [material("app-incident.mp4"), 70.7, 2.5], [material("app-incident.mp4"), 83.6, 3.2]]}},
  {name: "05-issue-prompt", seconds: 12.5, pick: 0.8, caption: "‘AI 조사 요청문 복사’ 한 번이면 준비 끝",
    say: "문제 화면에서 AI 조사 요청문 복사를 한 번 누르면, 원인 판단과 근거가 담긴 요청문이 준비됩니다."},
  {name: "06-ai-result", seconds: 8, full: true, pick: 0.7, caption: "코딩 AI에 붙여 넣으면 45초 만에 원인 파악",
    say: "코딩 AI에 붙여 넣으니, 사십오 초 만에 원인이 나왔습니다. 서버 용량 부족이었어요."},
  {name: "07-resolved", seconds: 8, full: true, pick: 0.85, caption: "고치고 나면, 정말 고쳐졌는지도 알려 줘요",
    say: "고치고 나면, 정말 고쳐졌는지도 알림으로 알려 줍니다.",
    phone: {...phoneAt, parts: () => [[input("resolved"), 5.0, 8]]}},
  {name: "08-benefits", seconds: 8, full: true, pick: 0.8, caption: "바이브코딩으로 만든 앱도 · 전문용어 몰라도 연결은 붙여 넣기 한 번 / 알림은 쉬운 한국어로 / 고쳤는지까지 확인",
    say: "바이브코딩으로 만든 앱도 괜찮아요. 전문용어 몰라도, 붙여 넣기 한 번이면 끝."},
  {name: "09-cta", seconds: 7.5, full: true, pick: 0.7, caption: "출시한 다음은 쉽앤핑이 지켜볼게요 · 무료 베타 · 앱 3개까지 · ship-and-ping.pages.dev",
    say: "출시한 다음은, 쉽앤핑이 지켜볼게요. 지금 무료 베타로 써 보세요."},
];
const total = scenes.reduce((sum, scene) => sum + scene.seconds, 0);
assert.ok(total <= 80, "영상 길이 " + total + "초가 80초를 넘는다");
// 내레이션은 장면 시작 0.3초 뒤에 시작해 장면 끝 0.3초 전에 끝난다.
const LEAD = 0.3;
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
    await wait(6000);
  },
  async "02-surge-detected"(page, box, mark) {
    box.state = "ok";
    await page.goto(origin + "/apps/demo");
    await page.getByText("모두 괜찮아요").first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    await caption(page, captionOf("02-surge-detected"), desktop.zoom, "calm");
    mark();
    await wait(1300);
    box.state = "problem";
    await page.getByRole("button", {name: "새로고침"}).click();
    await page.getByText("열린 문제 3개").first().waitFor();
    await setMood(page, "alert");
    await wait(2600);
    // 빨간 숫자 카드가 위에 남도록 조금만 내린다.
    await smoothScroll(page, 110, 900);
    await wait(3000);
  },
  // 틀·양·시험 값만 녹화한다. 틀 안의 실제 iPhone 녹화(알림 배너 → 눌러서 문제 상세)는 ffmpeg가 얹는다.
  async "03-phone-alert"(page, _box, mark) {
    await page.setContent(phoneHtml("alert", `<p>감지까지<strong>2분</strong></p><p>알림까지<strong>2초</strong></p>`));
    await page.evaluate(() => document.fonts.ready);
    await caption(page, captionOf("03-phone-alert"), 1);
    mark();
    await wait(8500);
  },
  // 왼쪽은 실제 웹 앱(예시 데이터)의 문제 상세, 오른쪽 틀에는 ffmpeg가 iOS 시뮬레이터 녹화를 얹는다.
  async "04-web-and-app"(page, box, mark) {
    box.state = "problem";
    // 바깥 틀도 앱과 같은 주소에서 열어야 iframe 안 로그인 저장값이 나뉘지 않는다.
    await page.route(origin + "/t80-pair", route => route.fulfill({contentType: "text/html; charset=utf-8", body: pairHtml}));
    await page.goto(origin + "/t80-pair");
    const frame = page.frameLocator("iframe");
    await frame.getByText("장소 목록 보기가 느려졌어요").first().waitFor({timeout: 20000}).catch(async error => {
      const text = await frame.locator("body").innerText().catch(() => "(iframe 본문 없음)");
      throw Error("04 웹 화면: " + page.frames().map(f => f.url()).join(", ") + " :: " + text.slice(0, 600), {cause: error});
    });
    await page.frames()[1].evaluate(() => document.fonts.ready);
    await caption(page, captionOf("04-web-and-app"), 1);
    mark();
    await wait(9000);
  },
  async "05-issue-prompt"(page, box, mark) {
    box.state = "problem";
    await page.goto(origin + "/apps/demo/issues/if0");
    await page.locator("[aria-label='문제 종류']").waitFor();
    await page.evaluate(() => document.fonts.ready);
    await caption(page, captionOf("05-issue-prompt"), desktop.zoom, "calm");
    mark();
    await wait(1400);
    await smoothScroll(page, 170, 800);
    await wait(1700);
    const copy = page.locator(".issue-copy").getByRole("button", {name: /AI 조사 요청문 복사/});
    await copy.hover();
    await wait(400);
    await copy.click();
    await wait(1500);
    const summary = page.getByText("보낼 내용 미리 보기");
    const box1 = await summary.boundingBox();
    await smoothScroll(page, Math.max(0, box1.y - 260), 1000);
    await wait(300);
    await summary.click();
    await wait(800);
    await smoothScroll(page, 900, 3000);
    await wait(1800);
  },
  async "06-ai-result"(page, _box, mark) {
    await page.setContent(cardHtml(`<p class="eyebrow">요청문을 코딩 AI에 붙여 넣으면</p><div class="rule"></div>
      <h1>45초 만에 원인 파악</h1><p class="sub">“서버 용량 부족, 코드 문제 아님”</p>`, sheep("calm")));
    await page.evaluate(() => document.fonts.ready);
    mark();
    await wait(8000);
  },
  // 틀 안의 실제 iPhone 녹화(해결 알림 배너 → 눌러서 ‘해결됐어요’ 상세)는 ffmpeg가 얹는다.
  async "07-resolved"(page, _box, mark) {
    await page.setContent(phoneHtml("calm", `<p>해결 확인까지<strong>2분</strong></p>`));
    await page.evaluate(() => document.fonts.ready);
    await caption(page, captionOf("07-resolved"), 1);
    mark();
    await wait(8000);
  },
  async "08-benefits"(page, _box, mark) {
    // 첫 줄이 길어 세 줄 모두 54px로 줄여 한 줄에 넣는다.
    await page.setContent(cardHtml(`<p class="eyebrow">바이브코딩으로 만든 앱도</p><div class="rule"></div>
      <ol class="tight"><li><b>1</b>전문용어 몰라도 연결은 붙여 넣기 한 번</li><li><b>2</b>알림은 쉬운 한국어로</li><li><b>3</b>고쳤는지까지 확인</li></ol>`, sheep("calm")));
    await page.evaluate(() => document.fonts.ready);
    mark();
    await wait(8000);
  },
  async "09-cta"(page, _box, mark) {
    await page.setContent(cardHtml(`${lockup(132)}
      <h1>출시한 다음은<br>쉽앤핑이 지켜볼게요</h1>
      <p class="pill">무료 베타 · 앱 3개까지</p><p class="url">ship-and-ping.pages.dev</p>`, sheep("alert")));
    await page.evaluate(() => document.fonts.ready);
    mark();
    await wait(7500);
  },
};

const only = process.argv.slice(2).filter(arg => !arg.startsWith("--"));
const work = await mkdtemp(join(tmpdir(), "t80-"));
const ffmpeg = (...args) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], {stdio: "inherit"});
const seconds = file => Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]).toString());
// 고른 구간들의 평균 음량(dB). graph는 [m]으로 끝나야 한다.
const spans = list => list.map(([from, to]) => `between(t,${from.toFixed(2)},${to.toFixed(2)})`).join("+");
function meanVolume(inputs, graph) {
  const run = spawnSync("ffmpeg", ["-hide_banner", "-nostats", ...inputs.flatMap(file => ["-i", file]), "-filter_complex", graph, "-map", "[m]", "-f", "null", "-"], {encoding: "utf8"});
  const found = /mean_volume: (-?[\d.]+) dB/.exec(run.stderr ?? "");
  assert.ok(found, "음량을 재지 못했다: " + (run.stderr ?? "").slice(-400));
  return Number(found[1]);
}

// ---------- 내레이션 ----------
// 장면마다 한 파일을 합성하고 앞뒤 무음을 자른 뒤 또렷하게 다듬어 -17 LUFS로 맞춘다. 장면보다 길면 녹화 전에 멈춘다.
// 다듬기: 90Hz 아래 웅웅거림을 걷고, 말소리가 또렷해지는 3kHz 근처를 3dB 올리고, 가볍게 압축해 음량을 고르게 한다.
// 합성할 문장은 Microsoft 서버로 가므로 대본 말고는 아무것도 넣지 않는다.
const voices = [];
{
  const tts = input("tts");
  let offset = 0, late = "";
  console.log("장면 | 구간(초) | 내레이션(초) | 말 길이");
  for (const scene of scenes) {
    const raw = join(work, "say-" + scene.name + ".mp3"), wav = join(work, "say-" + scene.name + ".wav");
    execFileSync(tts, ["--voice", "ko-KR-InJoonNeural", "--rate=+0%", "--text", scene.say, "--write-media", raw], {stdio: ["ignore", "ignore", "inherit"]});
    const trim = "silenceremove=start_periods=1:start_threshold=-45dB:detection=peak";
    const clear = "highpass=f=90,equalizer=f=3000:t=q:w=1:g=3,acompressor=threshold=-20dB:ratio=3:attack=5:release=120";
    ffmpeg("-i", raw, "-af", `${trim},areverse,${trim},areverse,${clear},loudnorm=I=-17:TP=-2:LRA=7,aresample=48000`, "-ac", "1", wav);
    const length = seconds(wav), room = scene.seconds - LEAD * 2;
    const start = offset + LEAD;
    console.log(`${scene.name} | ${offset.toFixed(1)}–${(offset + scene.seconds).toFixed(1)} | ${start.toFixed(1)}–${(start + length).toFixed(1)} | ${length.toFixed(2)} / ${room.toFixed(1)}`);
    if (length > room) late += ` ${scene.name}(${length.toFixed(2)}초 > ${room.toFixed(1)}초)`;
    voices.push({wav, start, length});
    offset += scene.seconds;
  }
  assert.ok(!late, "내레이션이 장면보다 길다:" + late);
}
if (only.includes("narration")) {
  await rm(work, {recursive: true, force: true});
  process.exit(0);
}
// 재료가 없으면 녹화 전에 멈춘다.
const bgm = input("bgm");
for (const file of [bgm, ...scenes.flatMap(scene => scene.phone?.parts().map(part => part[0]) ?? [])]) await stat(file);
// 틀 안 화면의 둥근 모서리(흰 곳만 보인다).
const mask = join(work, "mask.png");
ffmpeg("-f", "lavfi", "-i", `color=black:s=${PW}x${PH},format=gray,geq=lum='255*clip(${PR}.5-hypot(max(abs(X-${PW / 2 - 0.5})-${PW / 2 - PR},0),max(abs(Y-${PH / 2 - 0.5})-${PH / 2 - PR},0)),0,1)'`,
  "-frames:v", "1", mask);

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
    const base = `fps=${FPS},scale=${W}:${H}:flags=lanczos,tpad=stop_mode=clone:stop_duration=3`;
    const encode = ["-t", String(scene.seconds), "-c:v", "libx264", "-preset", "slow", "-crf", "16", "-an", clip];
    if (scene.phone) {
      // 실제 녹화는 프레임 간격이 고르지 않아, 먼저 30fps로 고르게 편 뒤 필요한 구간만 자른다.
      const parts = scene.phone.parts();
      const graph = [`[0:v]${base}[base]`,
        ...parts.map(([, from, length], index) => `[${index + 1}:v]fps=${FPS},trim=start=${from}:duration=${length},setpts=PTS-STARTPTS,` +
          `scale=${PW}:${PH}:force_original_aspect_ratio=increase:flags=lanczos:out_range=tv,crop=${PW}:${PH},setsar=1[p${index}]`),
        `${parts.map((_, index) => `[p${index}]`).join("")}concat=n=${parts.length}:v=1:a=0,format=yuva420p[screen]`,
        `[${parts.length + 1}:v]format=gray[mask]`, "[screen][mask]alphamerge[round]",
        `[base][round]overlay=${scene.phone.x}:${scene.phone.y}:eof_action=repeat,format=yuv420p[v]`].join(";");
      ffmpeg("-ss", start.toFixed(2), "-i", raw, ...parts.flatMap(([file]) => ["-an", "-i", file]), "-loop", "1", "-i", mask,
        "-filter_complex", graph, "-map", "[v]", ...encode);
    } else {
      ffmpeg("-ss", start.toFixed(2), "-i", raw, "-vf", base + ",format=yuv420p", ...encode);
    }
    const length = seconds(clip);
    assert.ok(Math.abs(length - scene.seconds) < 0.2, scene.name + " 길이 " + length + "초");
    console.log(scene.name, "녹화", length.toFixed(2) + "초");
  }
  if (!only.length) {
    const list = join(work, "list.txt");
    await writeFile(list, clips.map(clip => "file '" + clip + "'").join("\n") + "\n");
    const silent = join(work, "silent.mp4");
    ffmpeg("-f", "concat", "-safe", "0", "-i", list, "-c:v", "libx264", "-preset", "slow", "-crf", "20", "-r", String(FPS),
      "-pix_fmt", "yuv420p", "-an", silent);
    const length = seconds(silent);
    assert.ok(length <= 80, "영상 길이 " + length + "초가 80초를 넘는다");
    // 소리: 내레이션을 장면 시작 0.3초 뒤에 놓고, 배경음악은 앞 1초·끝 2초를 서서히 열고 닫는다.
    // 음악 기본 음량은 0.22(3판의 0.35보다 4dB 낮다). 말이 나오는 동안에는 내레이션을 기준 신호로 한
    // sidechaincompress가 음악을 약 15dB 더 줄인다. 마지막에 -16 LUFS로 맞춘다.
    const video = join(output, "shipandping-demo.mp4");
    const music = `[1:a]aresample=48000,atrim=0:${length},afade=t=in:d=1,afade=t=out:st=${(length - 2).toFixed(2)}:d=2,volume=0.22[music]`;
    const duck = [music,
      ...voices.map(({start}, index) => `[${index + 2}:a]adelay=${Math.round(start * 1000)}:all=1[say${index}]`),
      `${voices.map((_, index) => `[say${index}]`).join("")}amix=inputs=${voices.length}:normalize=0:duration=longest,apad=whole_dur=${length},asplit[voice][key]`,
      "[music][key]sidechaincompress=threshold=0.015:ratio=8:attack=15:release=450[ducked]"];
    const mix = [...duck, `[ducked][voice]amix=inputs=2:normalize=0:duration=first,loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000[a]`].join(";");
    const sources = [silent, bgm, ...voices.map(({wav}) => wav)];
    ffmpeg(...sources.flatMap(file => ["-i", file]), "-filter_complex", mix, "-map", "0:v", "-map", "[a]",
      "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-ac", "2", "-t", String(length), "-movflags", "+faststart", video);
    // 음량 확인: 말이 나오는 구간과 음악만 나오는 구간(말 끝 0.6초 뒤부터 다음 말 0.2초 전까지, 앞뒤 페이드 제외)을 따로 잰다.
    {
      const said = spans(voices.map(({start, length}) => [start, start + length]));
      const gaps = voices.map(({start, length: spoken}, index) => [Math.max(1.2, start + spoken + 0.6), Math.min(length - 2.2, (voices[index + 1]?.start ?? length) - 0.2)])
        .filter(([from, to]) => to - from >= 1);
      const pick = (label, expr) => `[${label}]aselect='${expr}',volumedetect[m]`;
      const speech = meanVolume([video], pick("0:a", said)), quiet = meanVolume([video], pick("0:a", spans(gaps)));
      const plain = meanVolume(sources, [music, pick("music", said)].join(";"));
      const ducked = meanVolume(sources, [...duck, "[voice]anullsink", pick("ducked", said)].join(";"));
      console.log(`음량 | 내레이션 구간 ${speech.toFixed(1)}dB | 음악만 구간 ${quiet.toFixed(1)}dB | 차이 +${(speech - quiet).toFixed(1)}dB | 내레이션 구간 음악 줄임 ${(plain - ducked).toFixed(1)}dB`);
    }
    for (const file of await readdir(output)) if (/^frame-.*\.png$/.test(file)) await rm(join(output, file));
    let offset = 0;
    for (const scene of scenes) {
      // 장면마다 동작이 끝난 뒤의 모습을 대표 프레임으로 고른다(03은 알림 배너가 떠 있는 순간).
      ffmpeg("-ss", (offset + scene.seconds * scene.pick).toFixed(2), "-i", video, "-frames:v", "1", join(output, "frame-" + scene.name + ".png"));
      offset += scene.seconds;
    }
    const {size} = await stat(video);
    console.log("영상", video, seconds(video).toFixed(2) + "초", (size / 1048576).toFixed(1) + "MB");
  } else {
    console.log("장면 클립 폴더", work);
  }
} finally {
  await browser?.close();
  await server.close();
  if (!only.length) await rm(work, {recursive: true, force: true});
}
