// T163: 확정 캐릭터(M3 B 보슬보슬, 클레이) 원본 SVG에서 웹·안드로이드용 PNG를 만든다.
// 실행: web/에서 node qa/t163-mascot-assets.mjs
// 원본은 docs/design/mascot-2026-12/m3b-clay*.svg 그대로 읽고, 자르는 창·바탕 판만 바꾼다(모양·색·3D 값은 손대지 않음).
// 그리는 도구는 이 기기에 이미 있는 Microsoft Edge(Playwright msedge 채널). 새 도구를 설치하지 않는다.
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";

const src = name => readFile(resolve("../docs/design/mascot-2026-12", name), "utf8");
const pub = resolve("public");
const res = resolve("../android/app/src/main/res");
const docs = resolve("../docs/개선-기록/images/mascot-2026-12");
await mkdir(resolve(pub, "mascot"), { recursive: true });
await mkdir(docs, { recursive: true });

const faces = { normal: "m3b-clay.svg", alert: "m3b-clay-alert.svg", look: "m3b-clay-look.svg", happy: "m3b-clay-happy.svg" };
const icon = await src("m3b-clay-icon.svg");
const boardStart = "#F6F1FD", boardEnd = "#E2D7F4", dark = "#261B40";

/** 원본 200 판에서 캐릭터만 자른 창(web/src/Sheep.tsx의 mascotViewBox와 같다). */
const crop = svg => svg.replace(/viewBox="[^"]*" width="\d+" height="\d+"/, 'viewBox="40 50 120 140" width="120" height="140"');
/** 아이콘 판 바꾸기: 모서리 반지름, 바탕색(없으면 배경층 뺌). */
function board(svg, { rx = 114, fill = "url(#m3bci-bg)", character } = {}) {
  let out = svg.replace(/<rect id="background"[^>]*\/>/, fill ? `<rect id="background" width="512" height="512" rx="${rx}" fill="${fill}"/>` : "");
  if (character) out = out.replace(/<g id="character" transform="[^"]*">/, `<g id="character" transform="${character}">`);
  return out;
}
// 파비콘 16·32는 캐릭터가 판을 거의 채워야 보인다: 몸(60..140, 62..163)을 4.3배로 키워 가운데에 두고, 판 밖으로 나가는 바닥 그림자만 뺐다.
const favicon = board(icon, { rx: 112, character: "translate(-174 -227.75) scale(4.3)" })
  .replace(/<ellipse cx="100" cy="176"[^>]*\/>/, "");

const jobs = [];
for (const [face, file] of Object.entries(faces)) {
  const svg = crop(await src(file));
  for (const scale of [1, 2, 3]) jobs.push([svg, 48 * scale, 56 * scale, resolve(pub, "mascot", `m3b-${face}-${48 * scale}.png`)]);
}
// 웹 아이콘. 기존 구성(파비콘 16·32, iOS 180, PWA 192·512·maskable 512)을 그대로 두고 그림만 캐릭터로 바꾼다.
jobs.push([favicon, 16, 16, resolve(pub, "favicon-m3b-16.png")]);
jobs.push([favicon, 32, 32, resolve(pub, "favicon-m3b-32.png")]);
jobs.push([board(icon, { rx: 0 }), 180, 180, resolve(pub, "apple-touch-icon-v3.png")]);  // iOS가 모서리를 직접 깎는다
jobs.push([icon, 192, 192, resolve(pub, "icon-mascot-192.png")]);
jobs.push([icon, 512, 512, resolve(pub, "icon-mascot-512.png")]);
// maskable: 판을 끝까지 채운다. 캐릭터의 가장 먼 점이 중심에서 약 139px(그림자 끝 160px)이라 안전 원(반지름 204.8px) 안이다.
jobs.push([board(icon, { rx: 0 }), 512, 512, resolve(pub, "icon-mascot-maskable-512.png")]);
// 안드로이드 적응형 아이콘 전경층: 108dp(xxxhdpi 432px) 판에 원본 512 배치를 그대로 줄인다. 바탕은 vector 그라데이션(ic_launcher_background.xml).
jobs.push([board(icon, { fill: "" }), 432, 432, resolve(res, "drawable-nodpi/ic_launcher_foreground_image.png")]);
// Android 7 이하용 고정 아이콘(192, 둥근 연보라 판).
jobs.push([icon, 192, 192, resolve(res, "mipmap-xxxhdpi/ic_launcher.png")]);
// 비교용: #261B40 바탕 판(사용자 선택용, 레포 리소스에는 넣지 않음).
jobs.push([board(icon, { fill: dark }), 512, 512, resolve(docs, "icon-board-dark-512.png")]);
jobs.push([icon, 512, 512, resolve(docs, "icon-board-light-512.png")]);

// 적응형 아이콘 미리보기: 원·둥근 사각 마스크, 연보라·#261B40 바탕, 66/108 안전 원 점선.
const layer = board(icon, { fill: "" }).replace(/<\?xml[^>]*>/, "");
function adaptive(bg, mask, guide) {
  // clipPath 안에는 <g>를 둘 수 없어(그리면 전부 잘림) 모양에 바로 transform을 단다.
  const place = `transform="translate(${(512 - 512 * 72 / 108) / 2} ${(512 - 512 * 72 / 108) / 2}) scale(${72 / 108})"`;
  const clip = mask === "circle" ? `<circle cx="256" cy="256" r="256" ${place}/>` : `<rect width="512" height="512" rx="150" ${place}/>`;
  const fill = bg === "light" ? `<defs><linearGradient id="pv" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${boardStart}"/><stop offset="1" stop-color="${boardEnd}"/></linearGradient></defs><rect width="512" height="512" fill="url(#pv)"/>` : `<rect width="512" height="512" fill="${dark}"/>`;
  // 108dp 판을 72dp 보이는 영역으로 자르는 시스템 동작을 흉내 낸다: 512 판의 가운데 72/108만 보인다.
  const vis = 512 * 72 / 108, off = (512 - vis) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${off} ${off} ${vis} ${vis}" width="512" height="512">
    <defs><clipPath id="mk">${clip}</clipPath></defs>
    <g clip-path="url(#mk)">${fill}${layer}</g>
    ${guide ? `<circle cx="256" cy="256" r="${512 * 33 / 108}" fill="none" stroke="#FF8A65" stroke-width="2" stroke-dasharray="6 6"/>` : ""}
  </svg>`;
}
for (const bg of ["light", "dark"]) for (const mask of ["circle", "squircle"])
  jobs.push([adaptive(bg, mask, false), 240, 240, resolve(docs, `android-adaptive-${bg}-${mask}.png`)]);
jobs.push([adaptive("light", "circle", true), 240, 240, resolve(docs, "android-adaptive-safe-zone.png")]);
// 단색 테마 아이콘 미리보기(시스템이 칠할 법한 색 한 쌍).
const mono = (await src("m3b-mono.svg")).replace(/fill="#000000" d=/, 'fill="#3B2C63" d=');
jobs.push([`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${512 * 18 / 108} ${512 * 18 / 108} ${512 * 72 / 108} ${512 * 72 / 108}" width="512" height="512"><circle cx="256" cy="256" r="${512 * 36 / 108}" fill="#E8DEF8"/>${mono.replace(/<\?xml[^>]*>/, "")}</svg>`,
  240, 240, resolve(docs, "android-monochrome.png")]);

const browser = await chromium.launch({ channel: "msedge" });
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  for (const [svg, width, height, out] of jobs) {
    await page.setViewportSize({ width, height });
    const body = svg.replace(/<svg ([^>]*?)width="[\d.]+" height="[\d.]+"/, `<svg $1width="${width}" height="${height}"`);
    await page.setContent(`<!doctype html><style>html,body{margin:0;background:transparent}svg{display:block}</style>${body}`);
    await page.screenshot({ path: out, omitBackground: true, clip: { x: 0, y: 0, width, height } });
    console.log(out.replace(resolve(".."), "").replaceAll("\\", "/"), width + "x" + height);
  }
} finally {
  await browser.close();
}
