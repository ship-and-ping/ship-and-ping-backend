import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { createServer } from "vite";
import { mockPage } from "./fixtures.mjs";

const phase = process.argv[2];
assert(["before", "auth-before", "stack-before", "after", "approval"].includes(phase), "Unknown QA phase");
const dir = resolve("../docs/design/qa/toast-login");
await mkdir(dir, { recursive: true });
const server = await createServer({
  server: { host: "127.0.0.1", port: 4198, strictPort: true, hmr: false },
  define: {
    "import.meta.env.VITE_SUPABASE_URL": JSON.stringify("https://example.supabase.co"),
    "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY": JSON.stringify("sb_publishable_qa_local_only"),
    "import.meta.env.VITE_INGEST_URL": JSON.stringify("https://ingest.ship-and-ping.invalid"),
  },
});
const origin = "http://127.0.0.1:4198";
await server.listen();
let browser;
try {
  browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chrome" });
  for (const width of ["before", "after"].includes(phase) ? [1440, 390] : []) {
    for (const colorScheme of ["light", "dark"]) {
      const context = await browser.newContext({
        viewport: { width, height: width === 390 ? 844 : 900 },
        colorScheme, serviceWorkers: "block",
      });
      const page = await context.newPage();
      await mockPage(page, "normal", true, origin);
      await page.goto(origin + "/account");
      const logout = page.getByRole("main").getByRole("button", { name: "로그아웃", exact: true });
      await logout.waitFor();
      const record = phase === "after" && width === 390 && colorScheme === "light";
      if (record) await page.screencast.start({ path: resolve(dir, "motion.webm") });
      await logout.click();
      await page.getByText("로그아웃했어요", { exact: true }).waitFor();
      await page.getByRole("heading", { name: "로그인", exact: true }).waitFor();
      await page.waitForTimeout(420);
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (phase === "after") {
        // T174 머리 줄은 위에서 떠 있는 유리(.pub-nav)라 sticky top 자리에 있어야 한다
        assert(await page.locator(".pub-nav").evaluate(el => el.getBoundingClientRect().top === parseFloat(getComputedStyle(el).top)));
        const box = await page.locator(".toast").boundingBox();
        assert(box && box.x > 0 && box.x + box.width < width);
        await page.locator(".login-page .auth-card").waitFor();
        if (width === 390) assert.equal(box.width, width - 16);
      }
      await page.screenshot({ path: resolve(dir, phase + "-" + width + "-" + colorScheme + ".png") });
      if (record) {
        await page.locator(".toast").waitFor({ state: "detached" });
        await page.screencast.stop();
      }
      if (phase === "after") {
        await page.emulateMedia({ reducedMotion: "reduce" });
        assert.equal(await page.locator(".login-page .auth-card").evaluate(el => getComputedStyle(el).animationName), "none");
        assert.equal(await page.locator(".login-page .sheep-eye").evaluate(el => getComputedStyle(el).animationName), "none");
      }
      await context.close();
    }
  }
  if (["auth-before", "after"].includes(phase)) {
    const issue = "/apps/10000000-0000-0000-0000-000000000001/issues/20000000-0000-0000-0000-000000000002";
    for (const [name, path] of [["login", issue], ["signup", "/signup"], ["forgot", "/forgot-password"], ["device-200", "/account"]]) {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
      const page = await context.newPage();
      const device = name === "device-200";
      await mockPage(page, "normal", device, origin);
      await page.goto(origin + path);
      if (device) {
        await page.route("**/auth/v1/logout*", route => route.fulfill({ status: 500, json: { message: "QA offline" } }));
        await page.getByRole("main").getByRole("button", { name: "로그아웃", exact: true }).click();
        await page.getByRole("button", { name: "그래도 이 기기에서 로그아웃" }).click();
        const toast = page.locator(".toast");
        await toast.waitFor();
        await page.evaluate(() => { document.documentElement.style.zoom = "2"; });
        await page.waitForTimeout(350);
        const box = await toast.boundingBox();
        assert(box && box.x >= 0 && box.x + box.width <= 390 && box.y + box.height <= 844);
        if (phase === "after") {
          assert((await toast.locator("p").boundingBox()).width > 280);
          assert(await toast.getByRole("button", { name: "안내 닫기" }).isVisible());
        }
      } else {
        const field = page.getByLabel("이메일 주소");
        await field.waitFor();
        await page.waitForTimeout(350);
        const fieldBox = await field.boundingBox();
        console.log(name, "email y", fieldBox.y);
        if (phase === "after") {
          assert(fieldBox.y < 360);
          if (name === "login") {
            assert(await page.getByText("알림에서 온 문제를 열려면 로그인해 주세요.").isVisible());
            // T190: 로그인 화면은 메일 코드가 먼저이고 비밀번호는 링크로 고른다.
            assert((await page.getByRole("link", { name: "비밀번호로 로그인" }).boundingBox()).y < 550);
          }
        }
      }
      await page.screenshot({ path: resolve(dir, phase + "-" + name + ".png") });
      await context.close();
    }
  }
  if (["stack-before", "after"].includes(phase)) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    const page = await context.newPage();
    await mockPage(page, "normal", true, origin);
    await page.route("**/rpc/confirm_feature_names", route => route.fulfill({json: []}));
    await page.goto(origin + "/apps/demo/settings");
    await page.getByLabel("앱 이름", {exact: true}).fill("모임모아");
    const save = page.getByRole("button", { name: "앱 정보 저장" });
    await save.click();
    const appToast = page.locator(".toast").filter({hasText:"앱 정보를 저장했어요."});
    await appToast.waitFor();
    if (phase === "after") {
      const entry = await appToast.evaluateHandle(el => el.parentElement.getAnimations()[0]);
      assertFade(await entry.evaluate(animation => animation.effect.getKeyframes()), "entry");
      await save.click();
      await save.waitFor({state:"visible"});
      await page.waitForFunction(() => !document.querySelector("fieldset").disabled);
      assert(await appToast.evaluate((el, animation) => animation === el.parentElement.getAnimations()[0], entry));
    }
    await page.getByLabel(/기능 이름$/).fill("참가 신청");
    await page.getByRole("button", {name:"이름 저장"}).click();
    await page.getByText("기능 이름표를 저장했어요.", {exact:true}).waitFor();
    await page.waitForTimeout(220);
    await page.screenshot({path: resolve(dir, phase + "-settings.png")});
    if (phase === "after") {
      assert.equal(await page.locator(".toast").count(), 2);
      const frames = await appToast.evaluate(async el => {
        el.querySelector("button").click();
        await new Promise(requestAnimationFrame);
        return el.getAnimations()[0].effect.getKeyframes();
      });
      assertFade(frames, "exit");
      await appToast.waitFor({state:"detached"});
    }
    await context.close();
  }
  if (phase === "approval" || phase === "after") await checkApprovalTabs(browser);
  if (phase === "after") {
    const gallery = await browser.newPage();
    await gallery.goto(pathToFileURL(resolve(dir, "index.html")).href);
    const sizes = await gallery.locator("img").evaluateAll(images => images.map(img => img.naturalWidth));
    assert(sizes.length >= 8 && sizes.every(width => [1440, 390].includes(width)));
    const video = gallery.locator("video");
    await video.evaluate(async el => { el.muted = true; await el.play(); });
    await gallery.waitForFunction(() => document.querySelector("video").currentTime > 0.2);
    console.log("Gallery:", sizes.length, "images loaded and WebM playback verified.");
    await gallery.close();
  }
} finally {
  await browser?.close();
  await server.close();
}

function assertFade(frames, phase) {
  const transparentEnd = phase === "entry" ? 0 : 1;
  assert(frames.some(frame => frame.computedOffset === transparentEnd && frame.opacity === "0"), phase + " fades");
  assert(frames.every(frame => !frame.transform || frame.transform === "none"), phase + " has no translation");
}

async function checkApprovalTabs(browser) {
  const issue = "/apps/10000000-0000-0000-0000-000000000001/issues/20000000-0000-0000-0000-000000000002";
  const link = origin + "/login/approve?req=qa-request&proof=fixture";
  const desktop = await browser.newContext();
  const phone = await browser.newContext();
  try {
    const request = await desktop.newPage();
    await mockPage(request, "normal", false, origin);
    await request.route("**/v1/login-requests", route => route.fulfill({
      json: { request_id:"qa-request", poll_secret:"fixture-only", match_code:"07", expires_at:new Date(Date.now()+600000).toISOString() },
    }));
    await request.goto(origin + issue);
    // T99: 메일 링크 로그인은 뺐다. 승인 탭 흐름은 가입 확인 메일에서 시작한다.
    await request.getByRole("navigation", {name:"시작 메뉴"}).getByRole("link", {name:"회원 가입"}).click();
    await request.getByRole("link", {name:"비밀번호로 가입"}).click();
    await request.getByLabel("이메일 주소").fill("member@example.invalid");
    await request.getByLabel("새 비밀번호").fill("example-only-password");
    await request.getByLabel("비밀번호 확인").fill("example-only-password");
    await request.getByRole("button", {name:"회원 가입"}).click();
    await request.getByRole("heading", {name:"메일을 확인해 주세요"}).waitFor();

    const approval = await desktop.newPage();
    const duplicate = await desktop.newPage();
    const decisions = [];
    for (const tab of [approval, duplicate]) {
      await mockPage(tab, "normal", true, origin);
      await tab.route("**/v1/login-requests/qa-request/approve", async route => {
        assert.equal(route.request().postDataJSON().action, "local");
        decisions.push({route, tab});
        if (decisions.length !== 2) return;
        for (const pending of decisions) {
          await pending.route.fulfill({json: pending.tab === approval
            ? {status:"used",local_consumed:true} : {status:"used"}});
        }
      });
    }
    await Promise.all([approval.goto(link), duplicate.goto(link)]);
    await approval.waitForURL(origin + issue);
    await duplicate.getByText("이미 처리한 요청이에요.").waitFor();
    assert.equal(new URL(duplicate.url()).pathname, "/login/approve");
    assert.equal(await approval.evaluate(() => localStorage.getItem("ship-ping-login-request")), null);

    const remote = await phone.newPage();
    await mockPage(remote, "normal", true, origin);
    await remote.goto(origin + "/login/approve?req=remote-request&proof=fixture");
    await remote.getByLabel("PC 확인 숫자 두 자리").fill("07");
    await remote.getByRole("button", {name:"이 PC 로그인 승인"}).click();
    await remote.waitForURL(origin + "/login/complete");
    await remote.getByText("로그인을 요청한 기기에서 이어서 보세요.").waitFor();
    await remote.getByRole("link", {name:"내 앱으로 가기"}).click();
    await remote.waitForURL(origin + "/apps");
    console.log("Only the consuming tab returned to the issue. The other device opened its app list from the completion page.");
  } finally {
    await phone.close();
    await desktop.close();
  }
}
