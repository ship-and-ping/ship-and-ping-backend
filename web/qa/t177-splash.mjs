// T177: 안드로이드 시작 화면 그림(splash.png)을 옛 보라 글자 로고에서 새 캐릭터(M3 B 클레이)로 바꾼다.
// 실행: web/에서 node qa/t177-splash.mjs
// 원본은 docs/design/mascot-2026-12/m3b-clay-icon.svg. 런처 아이콘 전경층(t163-mascot-assets.mjs)과 같게
// 둥근 사각 바탕 판만 빼고 캐릭터 배치는 그대로 둔 채 512로 그린다. 글자는 넣지 않는다.
// 시작 화면 바탕(values의 #efeeeb, values-night의 #121417) 위 미리보기도 함께 만든다(레포 docs/design/qa/T177).
// 그리는 도구는 이 기기에 있는 Chrome(Playwright chrome 채널). 다른 기기에서는 CHANNEL=msedge처럼 바꾼다.
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";

const icon = await readFile(resolve("../docs/design/mascot-2026-12/m3b-clay-icon.svg"), "utf8");
const splash = icon.replace(/<rect id="background"[^>]*\/>/, "");
if (splash === icon) throw new Error("원본 SVG에서 바탕 판을 찾지 못했다");
const out = resolve("../android/app/src/main/res/drawable-xxhdpi/splash.png");
const qa = resolve("../docs/design/qa/T177");
await mkdir(qa, { recursive: true });

const body = splash.replace(/<\?xml[^>]*>/, "");
const preview = bg => `<div style="width:512px;height:512px;background:${bg}">${body}</div>`;
const jobs = [
  [body, out],
  [preview("#efeeeb"), resolve(qa, "splash-light.png")],
  [preview("#121417"), resolve(qa, "splash-dark.png")],
];

const browser = await chromium.launch({ channel: process.env.CHANNEL ?? "chrome" });
try {
  const page = await browser.newPage({ deviceScaleFactor: 1, viewport: { width: 512, height: 512 } });
  for (const [html, path] of jobs) {
    await page.setContent(`<!doctype html><style>html,body{margin:0;background:transparent}svg{display:block}</style>${html}`);
    await page.screenshot({ path, omitBackground: true, clip: { x: 0, y: 0, width: 512, height: 512 } });
    console.log(path.replace(resolve(".."), ""), "512x512");
  }
} finally {
  await browser.close();
}
