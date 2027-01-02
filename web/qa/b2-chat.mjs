// AI 비서 대화창(B2) 화면 캡처. 가짜 응답은 src/chat-fixtures.ts(ADR 2026-12-27 8.2 JSON)를 vite로 읽어 그대로 쓴다.
// 장면: 문제 화면의 문제 대화 PC 밝은·어두운, 휴대폰 390 앱 전체 대화(입력칸이 아래 탭에 가리지 않는지 확인).
// 따로 돌리면(npm run qa:chat) docs/design/qa/b2-chat에, qa:shots 갤러리에서 부르면 docs/design/screens에 저장한다.
import { mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, webkit } from "playwright";
import { createServer } from "vite";
import { mockPage, now } from "./fixtures.mjs";

export const chatScenes = [
  ["문제 대화", "/apps/demo/issues/example", 1440, "light", "chat-issue-1440-light.jpg"],
  ["문제 대화 어두운 화면", "/apps/demo/issues/example", 1440, "dark", "chat-issue-1440-dark.jpg"],
  ["앱 전체 대화 휴대폰", "/apps/demo/chat", 390, "light", "chat-app-390-light.jpg"],
];

/** 8.2 JSON의 앱 id를 캡처용 앱(demo)으로 바꾼다. 근거 칩 주소가 캡처 앱 안을 가리키게 한다. */
async function fixtures(server) {
  const f = await server.ssrLoadModule("/src/chat-fixtures.ts");
  const local = value => JSON.parse(JSON.stringify(value).replaceAll(f.fixtureApp, "demo"));
  const second = { ...f.questionMessage, id: "a1b2c3d4-0000-4000-8000-000000000013", question: "지금도 실패가 나?" };
  return { thread: local({ ...f.threadJson, messages: [f.questionMessage, f.answerMessage, second, { ...f.unverifiedMessage, question_id: second.id }] }) };
}

export async function captureChat({ browser, server, origin, dir }) {
  await mkdir(dir, { recursive: true });
  const { thread } = await fixtures(server);
  const saved = [];
  for (const [title, path, width, colorScheme, file] of chatScenes) {
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme,
      reducedMotion: "reduce", locale: "ko-KR", timezoneId: "Asia/Seoul", serviceWorkers: "block" });
    try {
      await page.clock.setFixedTime(new Date(now));
      await mockPage(page, "failure", true, origin);
      // mockPage의 "**/*"보다 나중에 등록한 경로가 먼저 받는다.
      await page.route("**/rest/v1/rpc/chat_thread", route => route.fulfill({ json: thread }));
      await page.goto(origin + path, { waitUntil: "domcontentloaded" });
      // 문제 화면의 대화는 단추를 눌러 펼친다(V2-T17)
      if (path.includes("/issues/")) await page.getByRole("button", { name: "AI에게 물어보기" }).click();
      const chat = page.locator("section.chat");
      await chat.waitFor({ timeout: 12000 });
      // 두 답이 같은 첫 문장으로 시작하므로(chat-fixtures.ts) 답마다 하나뿐인 문장으로 기다리고, 대화가 두 쌍인지 센다.
      await chat.getByText("그 시각 성공 시간 중간값은 1.4초로 평소 0.2초의 7배예요.").waitFor();
      await chat.getByText("그때 실패가 300건 났어요.").waitFor();
      const turns = await chat.getByRole("list", { name: "주고받은 대화" }).getByRole("listitem").count();
      if (turns !== 2) throw Error(title + ": 주고받은 대화가 두 쌍이 아니다 (" + turns + ")");
      if (await chat.getByText("확인 안 된 말").count() !== 1) throw Error(title + ": '확인 안 된 말' 표시가 하나가 아니다");
      if (width === 390) {
        // 휴대폰: 입력칸이 아래 탭 막대 위에 있어야 한다(T193 --sp-tab-room).
        const box = chat.getByRole("textbox", { name: "AI 비서에게 질문" });
        await box.scrollIntoViewIfNeeded();
        const field = await box.boundingBox(), tabbar = await page.locator(".sp-tabbar").boundingBox();
        if (!field || !tabbar) throw Error(title + ": 입력칸이나 아래 탭을 찾지 못했다");
        if (field.y + field.height > tabbar.y) throw Error(title + ": 입력칸이 아래 탭에 가려진다 (" + (field.y + field.height) + " > " + tabbar.y + ")");
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      if (overflow > 1) throw Error(title + ": 가로로 " + overflow + "px 넘친다");
      if (width !== 390) await chat.scrollIntoViewIfNeeded();
      await page.screenshot({ path: resolve(dir, file), type: "jpeg", quality: 80, fullPage: width !== 390, animations: "disabled" });
      saved.push(file);
    } finally { await page.close(); }
  }
  console.log(saved.length + " chat screenshots in " + dir);
  return saved;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const server = await createServer({ server: { host: "127.0.0.1", port: 4180, strictPort: true, hmr: false },
    define: { "import.meta.env.VITE_SUPABASE_URL": JSON.stringify("https://example.supabase.co"),
      "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY": JSON.stringify("sb_publishable_qa_local_only"),
      "import.meta.env.VITE_INGEST_URL": JSON.stringify("https://ingest.ship-and-ping.invalid") } });
  let browser;
  try {
    await server.listen();
    browser = process.platform === "win32" ? await chromium.launch({ channel: "msedge" })
      : existsSync(webkit.executablePath()) ? await webkit.launch() : await chromium.launch({ channel: "chrome" });
    await captureChat({ browser, server, origin: "http://127.0.0.1:4180", dir: resolve("../docs/design/qa/b2-chat") });
  } finally { await browser?.close(); await server.close(); }
}
