import assert from "node:assert/strict";
import {mkdir} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {chromium} from "playwright";
import {createServer} from "vite";
import {mockPage, now} from "./fixtures.mjs";

const stage = process.argv[2];
assert.ok(["before", "after"].includes(stage));
const output = new URL("../../docs/design/qa/T74/", import.meta.url);
const origin = "http://127.0.0.1:4174";
const server = await createServer({server:{host:"127.0.0.1", port:4174, strictPort:true, hmr:false},
  define:{"import.meta.env.VITE_SUPABASE_URL":JSON.stringify("https://example.supabase.co"),
    "import.meta.env.VITE_INGEST_URL":JSON.stringify("https://ingest.ship-and-ping.invalid"),
    "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY":JSON.stringify("sb_publishable_qa_local_only")}});
let browser;
try {
  await mkdir(output, {recursive:true});
  await server.listen();
  browser = await chromium.launch({channel:process.platform === "win32" ? "msedge" : "chrome"});
  for (const width of [1440,390]) {
    const page = await browser.newPage({viewport:{width,height:width === 390 ? 844 : 900},locale:"ko-KR"});
    await page.clock.setFixedTime(new Date(now));
    await mockPage(page,"slow",true,origin);
    const metric = {slow_rule:"saturation",avg_ms:189,queue_pct:54,cpu_pct:100,p50:60,baseline_p50:55,baseline_p95:1390};
    const features = ["장소 목록","장소 검색","장소 상세"].map((name,index) => ({
      id:"places"+index,name,kind:"auto",method:"GET",route:"/places/"+index,slow_threshold_ms:5000,baselines:null}));
    await page.route("**/rest/v1/features?**", route => route.fulfill({json:features}));
    await page.route("**/rest/v1/apps?**", route => {
      const app = {id:"demo",name:"Trova",created_at:now,first_record_at:now};
      return route.fulfill({json:route.request().headers().accept?.includes("vnd.pgrst.object") ? app : [app]});
    });
    await page.route("**/rest/v1/incidents?**", route => route.fulfill({json:features.map(f => ({
      id:f.id,feature_id:f.id,kind:"slow",status:"open",opened_at:now,opened_version:"v1",
      metric_at_open:metric,metric_worst:null,notifications:[]}))}));
    await page.goto(origin+"/apps/demo");
    // T120부터 열린 문제 수는 숫자 카드가 아니라 맨 위 상태 문장 카드의 주 단추(문제 N개 보기)가 말한다.
    const count = page.locator(".status-overview .sp-state .button");
    await count.waitFor({timeout:12000}).catch(async error => { throw Error(await page.locator("body").innerText(), {cause:error}); });
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({path:fileURLToPath(new URL(stage+"-"+width+".png",output))});
    if (stage === "after") {
      const panel = await page.locator(".status-overview").boundingBox();
      assert.ok((await count.boundingBox()).y - panel.y < 240);
      // T120부터 열린 문제는 카드 대신 줄 목록(.open-issues .sp-irow)이다.
      await page.locator(".open-issues .sp-irow").first().getByText(/대기 포함 평균 189ms.*처리 전 대기 54%.*CPU 100%/).waitFor();
      if (width === 390) {
        // T76부터 위쪽 탭 줄 대신 아래 탭(개요·문제·기능·더보기)을 쓴다.
        const tab = await page.getByRole("navigation",{name:"아래 메뉴"}).getByRole("link",{name:"더보기"}).boundingBox();
        assert.ok(tab.x >= 0 && tab.x + tab.width <= width);
        assert.ok(await page.locator(".open-issues .sp-irow a").first().isVisible());
      } else await page.locator(".open-issues .sp-irow button").first().click({trial:true});
    }
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
