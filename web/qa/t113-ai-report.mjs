// T113 AI 원인 보고서·보낸 내용·활동 기록 화면 캡처. 모든 값은 로컬 가짜 값이다.
// 1440px(PC)과 390px(휴대폰)에서 보고서 / 조사 중 / 체험 다 씀 / 조사 없음 / 보낸 내용 / 14일 지남 / 활동 기록을 찍는다.
import { mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, webkit } from "playwright";
import { createServer } from "vite";
import { mockPage, now } from "./fixtures.mjs";

const dir = resolve("../docs/design/qa/T113");
await mkdir(dir, { recursive: true });
// T112 Worker가 save_ai_collection에 넘기는 files 모양(ref: 커밋 SHA 또는 "default", blob, ranges, excluded 코드).
const files = [
  { path: "src/routes/apply.ts", ref: "9f3c2ab0d1e2f3a4b5c6d7e8f90a1b2c3d4e5f60", blob: "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
    ranges: [[1, 140]], bytes: 4120, redactions: 1, reason: "compare+search" },
  { path: "src/db/applications.ts", ref: "9f3c2ab0d1e2f3a4b5c6d7e8f90a1b2c3d4e5f60", blob: "1f7a7a472abf3dd9643fd615f6da379c4acb3e3a",
    ranges: [[1, 60], [80, 96]], bytes: 2870, redactions: 0, reason: "search" },
  { path: ".env.production", excluded: "forbidden" },
];
const report = {
  status: "done", reason: null, repo: "ship-and-ping/moimmoa", files, injection_suspected: false,
  created_at: now, called_at: now, finished_at: now, payload_expires_at: "2026-12-09T09:10:00Z",
  report: {
    summary: "신청 저장이 새 필수 칸(phone_verified) 없이 insert해서 실패해요",
    cause: "배포 9f3c2ab에서 applications 테이블에 phone_verified 필수 칸이 생겼는데, 신청 저장 코드는 아직 이 칸을 넣지 않아요.\nDB가 not null 제약으로 거절해 신청이 500으로 끝나요.",
    evidence: [
      { file: "src/routes/apply.ts", line_start: 42, line_end: 58, why: "insert 값에 phone_verified가 없어요" },
      { file: "src/db/applications.ts", line_start: 12, line_end: 12, why: "새 필수 칸 선언" },
    ],
    confidence: "high", category: "fix", category_reason: "배포 직후 같은 기능의 실패가 늘었고, 기능을 바꾼 흔적은 없어요.",
    next_check: "신청 폼에서 휴대폰 인증 없이 저장해 보기\nnpx prisma migrate status",
    model: "gemini-flash", created_at: now,
  },
};
const body = [
  "<<<k3x9 문제 요청문>>>", "[쉽앤핑 문제 원인 조사 요청]", "기능: 신청하기 (POST /api/apply)", "...", "<<<k3x9 끝>>>",
  "<<<k3x9 파일 path=\"src/routes/apply.ts\" ref=\"9f3c2ab\" lines=\"1-140\">>>",
  "41| export async function apply(req) {", "42|   const row = { name: req.body.name, phone: req.body.phone };",
  "43|   const key = \"[가림:키]\";", "<<<k3x9 끝>>>",
].join("\n");
const payload = { body, sha256: "9b2f6c0f3e1d8a7c5b4e2d1f0a9c8b7e6d5c4b3a2f1e0d9c8b7a6f5e4d3c2b1a", redactions: 1, prompt_version: "a1",
  created_at: now, expires_at: "2026-12-09T09:10:00Z", files };
const activity = [
  { id: 4, at: now, action: "report_saved", detail: {}, incident_id: "example" },
  { id: 3, at: "2026-11-25T09:08:00Z", action: "ai_called", detail: {}, incident_id: "example" },
  { id: 2, at: "2026-11-25T09:06:00Z", action: "files_read", detail: { count: 2, paths: ["src/routes/apply.ts", "src/db/applications.ts"] }, incident_id: "example" },
  { id: 1, at: "2026-11-24T10:00:00Z", action: "repo_linked", detail: { repo: "ship-and-ping/moimmoa" }, incident_id: null },
];
const chosen = { repo_id: 9001, full_name: "ship-and-ping/moimmoa", enabled: true, linked_at: now };
const shots = [
  ["report", report, true], ["sent", report, true], ["expired", { ...report, payload_expires_at: null }, true],
  ["working", { status: "calling", files: [], report: null }, false], ["trial", { status: "skipped", reason: "trial_limit", files: [], report: null }, false],
  ["none", null, false],
];
const server = await createServer({ server: { host: "127.0.0.1", port: 4182, strictPort: true, hmr: false },
  define: { "import.meta.env.VITE_SUPABASE_URL": JSON.stringify("https://example.supabase.co"),
    "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY": JSON.stringify("sb_publishable_qa_local_only"),
    "import.meta.env.VITE_INGEST_URL": JSON.stringify("https://ingest.ship-and-ping.invalid"),
    "import.meta.env.VITE_GITHUB_APP_SLUG": JSON.stringify("ship-and-ping-ai") } });
let browser;
async function open(width, job) {
  const page = await browser.newPage({ viewport: { width, height: 900 }, locale: "ko-KR", timezoneId: "Asia/Seoul", serviceWorkers: "block" });
  await page.clock.setFixedTime(new Date(now));
  await mockPage(page, "failure", true, "http://127.0.0.1:4182");
  // 나중에 등록한 경로가 먼저 처리된다.
  await page.route("https://example.supabase.co/rest/v1/rpc/**", async route => {
    const rpc = new URL(route.request().url()).pathname.split("/").pop();
    const json = { ai_report: job, ai_sent_payload: payload, ai_activity: activity, list_ai_repos: { installations: [], repos: [], chosen },
      ai_usage: { trial_limit: 3, trial_used: 1, trial_left: 2, today_used: 1, owner_daily_cap: 20 } }[rpc];
    return json === undefined ? route.fallback() : route.fulfill({ json });
  });
  return page;
}
try {
  await server.listen();
  browser = process.platform === "win32" ? await chromium.launch({ channel: "msedge" })
    : existsSync(webkit.executablePath()) ? await webkit.launch() : await chromium.launch({ channel: "chrome" });
  const origin = "http://127.0.0.1:4182";
  for (const width of [1440, 390]) {
    for (const [name, job, done] of shots) {
      const page = await open(width, job);
      await page.goto(origin + "/apps/demo/issues/example", { waitUntil: "domcontentloaded" });
      // T120 H3부터 원인 카드 하나: 보고서가 있으면 "AI가 찾은 원인", 없으면 "원인"
      await page.getByRole("button", { name: /근거 \d+개 보기/ }).click();
      const card = page.getByRole("region", { name: /^(AI가 찾은 )?원인$/ });
      await card.waitFor({ timeout: 12000 });
      if (done) await card.getByRole("heading", { level: 2 }).waitFor({ timeout: 12000 });
      else await card.getByText(/조사|체험/).first().waitFor({ timeout: 12000 });
      if (name === "sent" || name === "expired") {
        await card.getByRole("button", { name: "AI에게 보낸 내용 그대로 보기" }).click();
        await card.getByRole("region", { name: "AI에게 보낸 내용" }).getByText(/SHA-256|14일/).first().waitFor({ timeout: 12000 });
      }
      await page.addStyleTag({ content: ".sp-phead, .sp-tabbar { visibility: hidden !important; }" });
      await card.screenshot({ path: resolve(dir, `${name}-${width}.png`) });
      await page.close();
    }
    const page = await open(width, report);
    await page.goto(origin + "/apps/demo/ai-activity", { waitUntil: "domcontentloaded" });
    await page.getByRole("list", { name: "AI 활동 기록" }).waitFor({ timeout: 12000 });
    await page.screenshot({ path: resolve(dir, `activity-${width}.png`), fullPage: true });
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
