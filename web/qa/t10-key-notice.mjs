// V2-T10 키가 든 요청문 안내: 앱 연결과 앱 설정의 키 교체 화면을 고치기 전과 뒤로 찍고 검사한다.
// 실행: web/에서 node qa/t10-key-notice.mjs → docs/design/key-notice-2027-01/*.png, index.json. 검사가 하나라도 실패하면 1로 끝난다.
// - 고치기 전: 이 작업이 시작한 커밋(baseCommit)의 web/과 worker/src를 node_modules/.cache에 풀어 같은 방법으로 띄우고 끝나면 지운다.
// - 데이터는 qa/fixtures.mjs의 가짜 값뿐이고 키는 0으로 채운 가짜 키다.
// - 클립보드는 페이지 안에서 가로챈다. 이 기기의 실제 클립보드를 읽거나 바꾸지 않는다.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { createServer } from "vite";
import { mockPage, now } from "./fixtures.mjs";

const baseCommit = "52f54dc";
const out = resolve("../docs/design/key-notice-2027-01");
const copy = {
  title: "요청문에 앱 키가 들어 있어요",
  reason: "이 키로는 기록을 보내기만 할 수 있어요. 쌓인 기록이나 내 코드는 볼 수 없어요.",
  care: "내 코딩 AI에만 붙여 넣고 다른 사람에게는 보내지 마세요. 새어 나갔다면 앱 설정에서 폐기하고 다시 발급하면 돼요.",
};
const connectCopy = "연결 요청문 복사(키 포함)";
const replaceCopy = "키 교체 요청문 복사(새 키 포함)";
const screens = {
  "connect-pub": { path: "/apps/demo/connect", clicks: ["브라우저만", "수집 키 재발급"], button: connectCopy },
  "connect-srv": { path: "/apps/demo/connect", clicks: ["서버 있음", "서버 키 재발급"], button: connectCopy },
  "settings-pub": { path: "/apps/demo/settings", clicks: ["수집 키 재발급"], button: replaceCopy },
  "settings-srv": { path: "/apps/demo/settings", clicks: ["서버 키 재발급"], button: replaceCopy },
};

const results = [];
function check(id, ok, detail = "") {
  results.push({ id, ok: !!ok, ...(detail && { detail }) });
  console.log((ok ? "통과 " : "실패 ") + id + (detail ? " · " + detail : ""));
}

async function serve(root) {
  const server = await createServer({ root, configFile: resolve(root, "vite.config.ts"), logLevel: "warn",
    cacheDir: resolve(root, root === process.cwd() ? "node_modules/.cache/t10-vite" : ".vite"),
    server: { host: "127.0.0.1", port: 0, hmr: false },
    define: { "import.meta.env.VITE_SUPABASE_URL": JSON.stringify("https://example.supabase.co"),
      "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY": JSON.stringify("sb_publishable_qa_local_only"),
      "import.meta.env.VITE_INGEST_URL": JSON.stringify("https://ingest.ship-and-ping.invalid") } });
  await server.listen();
  return { server, origin: "http://127.0.0.1:" + server.httpServer.address().port };
}

async function open(browser, origin, name, { width = 390, colorScheme = "light", large = false, blocked = false } = {}) {
  const spec = screens[name];
  const context = await browser.newContext({ viewport: { width, height: 844 }, deviceScaleFactor: 2, colorScheme,
    hasTouch: true, isMobile: true, reducedMotion: "reduce", locale: "ko-KR", timezoneId: "Asia/Seoul", serviceWorkers: "block" });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on("dialog", dialog => dialog.accept());
  await page.clock.setFixedTime(new Date(now));
  await page.addInitScript(blocked => {
    window.qaCopied = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async text => {
      if (blocked) throw new DOMException("blocked", "NotAllowedError");
      window.qaCopied.push(text);
    } } });
    document.execCommand = () => false;
  }, blocked);
  await mockPage(page, "waiting", true, origin);
  await page.goto(origin + spec.path, { waitUntil: "domcontentloaded" });
  if (large) await page.addStyleTag({ content: "html { font-size: 200% !important }" });
  for (const label of spec.clicks) await page.getByText(label, { exact: true }).click();
  const button = page.getByRole("button", { name: spec.button, exact: true });
  await button.waitFor();
  await page.evaluate(() => document.fonts?.ready);
  return { page, context, button, notice: page.locator(".key-notice") };
}

async function shot(page, notice, file) {
  // 안내가 화면 위쪽에 오게 두어 바로 아래 복사 단추까지 함께 보인다.
  await notice.evaluate(el => window.scrollTo(0, el.getBoundingClientRect().top + scrollY - 160));
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(out, file) });
}

async function copied(browser, origin, name) {
  const { page, context, button, notice } = await open(browser, origin, name);
  const above = await notice.evaluate((el, label) => {
    const target = [...document.querySelectorAll("button")].find(b => b.textContent === label);
    return el.getBoundingClientRect().bottom <= target.getBoundingClientRect().top;
  }, screens[name].button);
  const text = await notice.innerText();
  await button.click();
  await page.waitForFunction(() => window.qaCopied.length > 0);
  const value = await page.evaluate(() => window.qaCopied[0]);
  await context.close();
  return { above, text, value };
}

await mkdir(out, { recursive: true });
await mkdir("node_modules/.cache", { recursive: true });
const temp = await mkdtemp(resolve("node_modules/.cache/t10-before-"));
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

  // M2: 폭 390, 밝은 화면과 어두운 화면, 고치기 전과 뒤
  for (const [phase, { origin }] of [["before", before], ["after", after]])
    for (const name of ["connect-srv", "settings-srv"])
      for (const colorScheme of ["light", "dark"]) {
        const { page, context, notice } = await open(browser, origin, name, { colorScheme });
        await shot(page, notice, `${name.split("-")[0]}-${phase}-${colorScheme}.png`);
        await context.close();
      }

  // S1: 단추 위 안내와 복사한 글
  for (const name of Object.keys(screens)) {
    const old = await copied(browser, before.origin, name);
    const next = await copied(browser, after.origin, name);
    check(`S1 ${name} 단추 위에 이유와 조심할 점`, next.above && Object.values(copy).every(line => next.text.includes(line)));
    check(`S1 ${name} 복사한 요청문이 고치기 전과 같음`, next.value === old.value && next.value.length > 100, next.value.length + "자");
  }

  // S2: 폭 320, 글자 200%
  for (const name of Object.keys(screens)) {
    const { page, context, button, notice } = await open(browser, after.origin, name, { width: 320, large: true });
    const fit = await notice.evaluate(el => ({
      page: document.documentElement.scrollWidth <= innerWidth,
      text: [el, ...el.querySelectorAll("*")].every(node => {
        const box = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        return box.left >= 0 && box.right <= innerWidth && node.scrollWidth <= Math.max(node.clientWidth, Math.ceil(box.width))
          && (style.overflow === "visible" || node.scrollHeight <= node.clientHeight);
      }),
      font: getComputedStyle(el.querySelector("p")).fontSize,
    }));
    check(`S2 ${name} 잘림과 옆 넘침 없음`, fit.page && fit.text, "글자 " + fit.font);
    if (name.endsWith("srv")) await shot(page, notice, `${name.split("-")[0]}-after-320-200.png`);
    await button.click();
    check(`S2 ${name} 복사 단추까지 닿음`, await page.waitForFunction(() => window.qaCopied.length > 0).then(() => true, () => false));
    await context.close();
  }

  // S3: 클립보드가 막혔을 때
  for (const name of ["connect-srv", "settings-srv"]) {
    const { page, context, button, notice } = await open(browser, after.origin, name, { blocked: true });
    await button.click();
    const share = page.getByText("화면을 공유 중이라면 먼저 공유를 멈춰 주세요. 이 글에는 앱 키가 들어 있어요.", { exact: true });
    await share.waitFor();
    const area = page.getByRole("textbox", { name: screens[name].button + " 전문" });
    const hidden = !(await area.inputValue()).includes("0".repeat(64));
    await shot(page, notice, `${name.split("-")[0]}-after-blocked.png`);
    await page.getByRole("button", { name: "키 포함해서 보기", exact: true }).click();
    const shown = (await area.inputValue()).includes("0".repeat(64));
    check(`S3 ${name} 공유 주의와 전문 칸`, hidden && shown && await share.isVisible() && await notice.isVisible());
    await context.close();
  }
} finally {
  await browser?.close();
  await Promise.all(servers.map(server => server.close()));
  await rm(temp, { recursive: true, force: true });
}
await writeFile(join(out, "index.json"), JSON.stringify({ baseCommit, results }, null, 2) + "\n");
const failed = results.filter(result => !result.ok);
console.log(`검사 ${results.length}개 가운데 실패 ${failed.length}개`);
if (failed.length) process.exit(1);
