// T102 플레이 스토어 그래픽. web/에서 npm ci 뒤 `node qa/t102-store-assets.mjs` (레포 밖 store-assets/에 쓴다).
// 1) 앱 아이콘 512×512 RGBA — public/icon-wordmark-512.png를 그대로 다시 찍어 알파 채널만 더한다.
// 2) 그래픽 이미지 1024×500 시안 3개와 비교 이미지 — 브랜드 색·양 SVG·Noto Sans KR로 HTML을 그려 찍는다.
// 3) 휴대폰 스크린샷 4장 1080×1920 — qa/fixtures.mjs 모의 응답(예시 앱 "모임모아")으로 실제 웹 화면을 360×640, 3배로 찍는다.
// 운영 DB·실제 키·개인정보를 쓰지 않는다. 밖으로 나가는 요청은 Google Fonts(Noto Sans KR)뿐이다.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { webkit, chromium } from "playwright";
import { createServer } from "vite";
import { mockPage, now } from "./fixtures.mjs";

const OUT = "/Users/gimtaehyeong/orca/workspaces/ship-and-ping-backend/store-assets";
const WORK = OUT + "/_work"; // 확인용 전체 화면 캡처(제출물 아님)
const origin = "http://127.0.0.1:4191";
const asset = path => fileURLToPath(new URL(path, import.meta.url));
const png64 = async path => "data:image/png;base64," + (await readFile(asset(path))).toString("base64");
const iconPng = await png64("../public/icon-wordmark-512.png");
const sheepRaw = (await readFile(asset("../../docs/design/brand/sheep.svg"), "utf8")).replace(/<title>[^<]*<\/title>/, "");
// 알림 고리(#pings)를 보이게 하고 크기는 CSS로 정한다.
const sheep = (ping = true) => sheepRaw
  .replace('opacity="0"', ping ? 'opacity="1"' : 'opacity="0"')
  .replace(/ width="940" height="1000"/, "");
const fonts = `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Sans+KR:wght@400;500;700;800;900&display=block">`;
const base = `*{box-sizing:border-box;margin:0}body{font-family:"Noto Sans KR",sans-serif;word-break:keep-all;-webkit-font-smoothing:antialiased}
  .fg{position:relative;width:1024px;height:500px;overflow:hidden}.fg svg{display:block;overflow:visible}`;
const coral = "#FF8A65", mint = "#76E7C4", lav = "#C3A6FF", night = "#261B40";
const warn = (size, color = coral) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 2.5 20h19z" fill="${color}"/><path d="M12 9.5v5" stroke="${night}" stroke-width="2.4" stroke-linecap="round"/><circle cx="12" cy="17.4" r="1.4" fill="${night}"/></svg>`;
const brand = (ink, size = 44) => `<div style="display:flex;align-items:center;gap:12px"><img src="${iconPng}" width="${size}" height="${size}" style="border-radius:${size * .24}px"><b style="font-size:${size * .5}px;font-weight:800;color:${ink};letter-spacing:-.02em">쉽앤핑</b></div>`;

// 시안 A — 퍼플 밤하늘의 양이 고리를 울리며 먼저 알린다(캐릭터 중심).
const graphicA = `<div class="fg" style="background:radial-gradient(520px 420px at 790px 250px,#3B2C63 0%,${night} 70%)">
  <div style="position:absolute;left:72px;top:64px">${brand("#FFFFFF")}</div>
  <h1 style="position:absolute;left:72px;top:142px;font-size:68px;line-height:1.16;font-weight:900;letter-spacing:-.035em;color:#fff">앱이 아프면<br><span style="color:${mint}">먼저 알려줘요</span></h1>
  <p style="position:absolute;left:74px;top:330px;font-size:23px;line-height:1.5;font-weight:500;color:#CFC5E8;letter-spacing:-.01em">느려지거나 실패하면 휴대폰으로.<br>코딩 AI에 붙여 넣을 요청문까지.</p>
  <div style="position:absolute;left:600px;top:58px;width:390px">${sheep(true)}</div>
  <div style="position:absolute;left:600px;top:58px;width:390px;opacity:.35;transform:scale(1.28);transform-origin:31.5% 46%">${sheep(true).replace(/<g id="sheep">[\s\S]*<\/g>\s*<\/svg>/, "</svg>")}</div>
  <div style="position:absolute;right:40px;top:44px;display:flex;align-items:center;gap:10px;background:#fff;border-radius:18px;padding:12px 18px;box-shadow:0 18px 30px -18px rgba(0,0,0,.6)">
    ${warn(24)}<b style="font-size:19px;font-weight:700;color:#1E1535;letter-spacing:-.02em">모임 신청이 실패하고 있어요</b></div>
</div>`;

// 시안 B — 앱의 큰 문장 카드와 요청문 상자를 그대로 보여 준다(제품 화면 중심).
const graphicB = `<div class="fg" style="background:#FAF9FC">
  <div style="position:absolute;inset:0;background:radial-gradient(460px 380px at 800px 260px,#EDE6FA 0%,rgba(250,249,252,0) 72%)"></div>
  <div style="position:absolute;left:68px;top:66px">${brand("#1E1535")}</div>
  <h1 style="position:absolute;left:68px;top:146px;font-size:60px;line-height:1.2;font-weight:900;letter-spacing:-.035em;color:#1E1535">문제 알림부터<br>AI 요청문까지</h1>
  <p style="position:absolute;left:70px;top:322px;font-size:22px;line-height:1.55;font-weight:500;color:#5D5673">1인 개발자·바이브코더를 위한<br>앱 모니터링</p>
  <div style="position:absolute;left:560px;top:92px;width:410px;background:${night};border-radius:26px;padding:30px 30px 26px;box-shadow:0 30px 44px -26px rgba(38,27,64,.6)">
    <div style="position:absolute;right:-26px;top:-62px;width:116px">${sheep(false)}</div>
    <div style="display:inline-flex;align-items:center;gap:6px;background:rgba(255,138,101,.16);color:${coral};font-size:15px;font-weight:700;border-radius:999px;padding:5px 12px">${warn(16)}문제 있어요</div>
    <p style="margin-top:14px;font-size:27px;line-height:1.35;font-weight:900;color:#fff;letter-spacing:-.03em">모임 신청이<br>실패하고 있어요</p>
    <div style="display:flex;align-items:baseline;gap:12px;margin-top:12px;font-feature-settings:'tnum'">
      <b style="font-size:54px;font-weight:800;color:${coral};letter-spacing:-.04em">30%</b>
      <span style="font-size:18px;color:#CFC5E8;font-weight:500">실패 · 평소 0%</span></div>
  </div>
  <div style="position:absolute;left:600px;top:338px;width:394px;background:#fff;border:1px solid #E6E1EF;border-radius:20px;padding:18px 20px;box-shadow:0 22px 34px -24px rgba(38,27,64,.45)">
    <div style="display:flex;justify-content:space-between;align-items:center">
      <b style="font-size:17px;color:#1E1535;font-weight:700">코딩 AI에 맡기기</b>
      <span style="background:${night};color:#fff;border-radius:10px;padding:6px 12px;font-size:14px;font-weight:700">요청문 복사</span></div>
    <p style="margin-top:10px;font:500 13px/1.6 ui-monospace,Menlo,monospace;color:#5D5673;background:#F1EEF6;border-radius:10px;padding:8px 12px">POST /events/:id 실패 6/20건<br>원인을 조사하고 고쳐 주세요…</p>
  </div>
</div>`;

// 시안 C — 라벤더 바탕에 "핑!" 한 글자를 크게(글자 중심, 가볍고 장난스럽게).
const graphicC = `<div class="fg" style="background:${lav}">
  <div style="position:absolute;left:72px;top:60px;font-size:40px;font-weight:900;letter-spacing:-.035em;color:${night};line-height:1.2">앱이 느려지면</div>
  <div style="position:absolute;left:62px;top:96px;font-size:230px;font-weight:900;letter-spacing:-.06em;color:${night};line-height:1.1">핑!</div>
  <p style="position:absolute;left:74px;top:372px;font-size:24px;line-height:1.5;font-weight:700;color:${night};letter-spacing:-.02em">휴대폰으로 먼저 알려 드려요</p>
  <div style="position:absolute;left:74px;top:426px;display:flex;align-items:center;gap:10px"><img src="${iconPng}" width="34" height="34" style="border-radius:8px"><b style="font-size:18px;font-weight:800;color:${night}">쉽앤핑</b></div>
  <div style="position:absolute;left:470px;top:-40px;width:900px;height:600px;background:radial-gradient(circle at 300px 330px,#D8C7FF 0 160px,rgba(216,199,255,0) 320px)"></div>
  <div style="position:absolute;left:540px;top:46px;width:430px">${sheep(true).replace('stroke="#76E7C4" stroke-width="18"', `stroke="${night}" stroke-width="16"`)}</div>
</div>`;

const graphics = [
  ["A", "graphic-A-sheep-alert", graphicA, "추천 1", "퍼플 바탕의 양이 고리를 울리며 '앱이 아프면 먼저 알려줘요'라고 말한다 — 캐릭터 중심, 앱 아이콘·홈 화면과 같은 밤 퍼플"],
  ["B", "graphic-B-product-card", graphicB, "추천 2", "앱의 문제 카드(실패 30%)와 'AI 요청문 복사' 상자를 그대로 보여 준다 — 제품 화면 중심, 무엇을 해 주는지 가장 분명"],
  ["C", "graphic-C-ping-type", graphicC, "추천 3", "라벤더 바탕에 '핑!' 한 글자를 아주 크게 — 글자 중심, 가볍고 장난스러운 첫인상"],
];

const comparison = `<div style="width:1184px;padding:56px 80px 64px;background:#F1EEF6">
  <h1 style="font-size:34px;font-weight:900;letter-spacing:-.03em;color:#1E1535">쉽앤핑 · 플레이 스토어 그래픽 이미지 시안 3개</h1>
  <p style="margin-top:8px;font-size:18px;color:#5D5673">1024×500 원본 크기 그대로 · 추천 순서대로</p>
  ${graphics.map(([id, , html, rank, concept]) => `<section style="margin-top:40px">
    <div style="display:flex;align-items:center;gap:12px;margin-bottom:14px">
      <b style="background:${night};color:#fff;border-radius:999px;padding:5px 14px;font-size:17px">시안 ${id}</b>
      <b style="background:${rank === "추천 1" ? mint : "#fff"};color:${rank === "추천 1" ? "#13372B" : "#5D5673"};border-radius:999px;padding:5px 14px;font-size:17px;border:1px solid #E6E1EF">${rank}</b>
      <span style="font-size:17px;color:#1E1535;font-weight:500">${concept}</span></div>
    <div style="border-radius:14px;overflow:hidden;box-shadow:0 20px 40px -26px rgba(38,27,64,.5);width:1024px">${html}</div>
  </section>`).join("")}
</div>`;

const page = html => `<!doctype html><html lang="ko"><head><meta charset="utf-8">${fonts}<style>${base}</style></head><body>${html}</body></html>`;

// [파일, 경로, 모의 상태, 준비 선택자, 이름]
const screens = [
  ["01-apps", "/apps", "normal", ".app-card", "내 앱 목록"],
  ["02-problem-home", "/apps/demo", "failure", ".monitor", "문제가 생긴 앱 홈"],
  ["03-ai-prompt", "/apps/demo/issues/example", "failure", ".sp-prompt", "문제 상세의 코딩 AI 요청문"],
  ["04-feature-flow", "/apps/demo/features/apply", "cluster", ".monitor", "기능별 사용 흐름"],
];
// 앱 목록은 세 가지 상태가 보이게 예시 앱 3개로 바꾼다(모두 지어낸 이름).
const listApps = [
  { id: "demo", name: "모임모아", first_record_at: "2026-11-25T09:00:00Z", created_at: "2026-11-20T09:00:00Z", issues: 1, last: "2026-11-25T09:08:00Z" },
  { id: "books", name: "동네책방 예약", first_record_at: "2026-11-21T09:00:00Z", created_at: "2026-11-21T09:00:00Z", issues: 0, last: "2026-11-25T09:05:00Z" },
  { id: "todo", name: "할일메이트", first_record_at: null, created_at: "2026-11-24T09:00:00Z", issues: 0, last: null },
];
async function prepare(page, file) {
  // 화면 글꼴(Noto Sans KR)은 모의 응답이 막는 Google Fonts에서 받는다. 나중에 건 경로가 먼저 처리된다.
  await page.route(/fonts\.(googleapis|gstatic)\.com/, route => route.continue());
  if (file !== "01-apps") return;
  await page.route(/example\.supabase\.co\/rest\/v1\/(apps|incidents|app_versions)\?/, route => {
    const url = new URL(route.request().url());
    const name = url.pathname.split("/").pop();
    const target = listApps.find(app => url.searchParams.get("app_id") === "eq." + app.id);
    if (name === "apps") return route.fulfill({ json: listApps.map(({ issues, last, ...app }) => app) });
    // 다른 출처 응답이라 content-range를 읽을 수 있게 열어 준다.
    if (name === "incidents" && target) return route.fulfill({ json: [],
      headers: { "content-range": "*/" + target.issues, "access-control-expose-headers": "content-range" } });
    if (name === "app_versions" && target) return route.fulfill({ json: target.last ? [{ last_seen_at: target.last }] : [] });
    return route.fallback();
  });
}

const server = await createServer({ logLevel: "error", server: { host: "127.0.0.1", port: 4191, strictPort: true, hmr: false },
  define: { "import.meta.env.VITE_SUPABASE_URL": JSON.stringify("https://example.supabase.co"),
    "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY": JSON.stringify("sb_publishable_qa_local_only"),
    "import.meta.env.VITE_INGEST_URL": JSON.stringify("https://ingest.ship-and-ping.invalid") } });
let browser;
try {
  await server.listen();
  browser = await webkit.launch().catch(() => chromium.launch({ channel: "chrome" }));
  for (const dir of ["icon", "feature-graphic", "screenshots", "_work"]) await mkdir(OUT + "/" + dir, { recursive: true });

  const still = async (html, width, height, path, omitBackground = false, fullPage = false) => {
    const tab = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    await tab.setContent(page(html), { waitUntil: "networkidle" });
    // Google Fonts는 쓰인 글자만 받으므로, 한글이 있는 장면에서만 굵기별로 불러와 확인한다.
    if (/[가-힣]/.test(html)) {
      const loaded = await tab.evaluate(async () => {
        const sample = "앱이 아프면 먼저 알려줘요 핑";
        await Promise.all(["500", "700", "800", "900"].map(w => document.fonts.load(w + ' 40px "Noto Sans KR"', sample)));
        await document.fonts.ready;
        return document.fonts.check('900 40px "Noto Sans KR"', sample);
      });
      if (!loaded) throw Error("Noto Sans KR not loaded");
    }
    await tab.screenshot({ path, omitBackground, fullPage });
    await tab.close();
    console.log("ok", path);
  };
  // 플레이 콘솔은 32비트(RGBA) PNG를 요구한다. WebKit 캡처는 불투명하면 RGB로 저장하므로 Chrome 캔버스로 RGBA PNG를 만든다.
  {
    const chrome = await chromium.launch({ channel: "chrome" });
    const tab = await chrome.newPage();
    const dataUrl = await tab.evaluate(async src => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const canvas = Object.assign(document.createElement("canvas"), { width: 512, height: 512 });
      canvas.getContext("2d").drawImage(img, 0, 0, 512, 512);
      return canvas.toDataURL("image/png");
    }, iconPng);
    await chrome.close();
    const bytes = Buffer.from(dataUrl.split(",")[1], "base64");
    if (bytes.readUInt32BE(16) !== 512 || bytes.readUInt32BE(20) !== 512 || bytes[24] !== 8 || bytes[25] !== 6)
      throw Error("Icon is not a 512×512 RGBA PNG");
    await writeFile(OUT + "/icon/app-icon-512.png", bytes);
    console.log("ok", OUT + "/icon/app-icon-512.png (RGBA)");
  }
  for (const [, file, html] of graphics) await still(html, 1024, 500, `${OUT}/feature-graphic/${file}.png`);
  await still(comparison, 1184, 600, OUT + "/feature-graphic/comparison.png", false, true);

  for (const [file, path, state, ready] of screens) {
    const tab = await browser.newPage({ viewport: { width: 360, height: 640 }, deviceScaleFactor: 3, isMobile: false,
      colorScheme: "light", reducedMotion: "reduce", locale: "ko-KR", timezoneId: "Asia/Seoul", serviceWorkers: "block" });
    try {
      await tab.clock.setFixedTime(new Date(now));
      // 픽스처의 버전 "1.0"은 형식 검사에서 가려지므로("버전 형식 확인 필요") 응답만 "1.0.0"으로 바꿔 넣는다.
      const route = tab.route.bind(tab);
      tab.route = (url, handler) => route(url, r => handler(new Proxy(r, { get(target, key) {
        if (key === "fulfill") return options => target.fulfill(options?.json === undefined ? options : { ...options,
          json: JSON.parse(JSON.stringify(options.json).replaceAll('"1.0"', '"1.0.0"').replaceAll('"1.1"', '"1.1.0"')) });
        const value = target[key];
        return typeof value === "function" ? value.bind(target) : value;
      } })));
      await mockPage(tab, state, true, origin);
      await prepare(tab, file);
      await tab.goto(origin + path, { waitUntil: "domcontentloaded" });
      await tab.locator(ready).first().waitFor({ timeout: 15000 });
      await tab.evaluate(() => document.fonts.ready);
      await tab.waitForTimeout(1200);
      if (file === "02-problem-home" || file === "04-feature-flow") await tab.evaluate(start => {
        // 02: 홈의 "열린 문제 1개" 칸과 사용 흐름 그래프, 04: 기능의 사용 흐름 그래프가 한 화면에 오게 내린다.
        const heading = [...document.querySelectorAll("h2")].find(h => h.textContent.trim().startsWith(start));
        if (!heading) throw Error("heading not found: " + start);
        heading.scrollIntoView({ block: "start" });
        window.scrollBy(0, -20);
      }, file === "02-problem-home" ? "열린 문제" : "사용 흐름");
      if (file === "03-ai-prompt") {
        // 요청문 미리 보기를 펼쳐 실제로 복사될 글이 보이게 한다.
        await tab.locator(".sp-prompt summary").first().click();
        await tab.waitForTimeout(400);
        await tab.evaluate(() => {
          document.querySelector(".sp-prompt details").scrollIntoView({ block: "start" });
          window.scrollBy(0, -150);
        });
      }
      await tab.screenshot({ path: `${OUT}/screenshots/${file}.png` });
      await tab.evaluate(() => window.scrollTo(0, 0));
      await tab.screenshot({ path: `${WORK}/${file}-full.png`, fullPage: true });
      const text = await tab.evaluate(() => document.body.innerText);
      if (/@|sp_[a-z]+_[0-9a-f]{8}|sb_publishable/.test(text)) console.log("check", file, "본문에 이메일·키 모양 글자가 있어요");
      console.log("ok", file);
    } finally { await tab.close(); }
  }
} finally {
  await browser?.close();
  await server.close();
}
