import { spawn } from "node:child_process";
import { APP_DIR, call, finish, p50, sleep } from "../../../repro/lib.mjs";

// 멈춤을 바깥에서 재려고 앱을 다른 프로세스로 띄운다.
const port = 20000 + Math.floor(Math.random() * 20000);
const child = spawn(process.execPath, ["server.js"], { cwd: APP_DIR, env: { ...process.env, PORT: String(port) }, stdio: "inherit" });
process.on("exit", () => child.kill("SIGKILL"));
const base = "http://127.0.0.1:" + port;
for (let n = 0; n < 100; n++) {
  try { await call(base, "GET", "/api/posts"); break; } catch { await sleep(50); }
}
const usual = [];
for (let n = 0; n < 10; n++) usual.push(await call(base, "GET", "/api/posts"));
const good = await call(base, "POST", "/api/posts", { slug: "second-issue-2026", title: "둘째 호" });
if (good.status !== 200) process.exit(2);
// 오래 멈추면 이어 둔 연결이 끊기기도 한다. 끊긴 요청은 상태 0으로 센다.
const ask = async (...args) => {
  const started = performance.now();
  return call(...args).catch(() => ({ status: 0, ms: performance.now() - started, json: null }));
};
const length = Number(process.env.REPRO_LENGTH ?? 27);
const bad = ask(base, "POST", "/api/posts", { slug: "a".repeat(length) + "!", title: "특집" });
await sleep(30);
const others = await Promise.all(Array.from({ length: 5 }, () => ask(base, "GET", "/api/posts")));
const blocked = await bad;
if (![0, 400].includes(blocked.status)) process.exit(2);
finish(p50(others) > 150, { usual_p50_ms: p50(usual), bad_request_ms: Math.round(blocked.ms), other_requests_p50_ms: p50(others), dropped: others.filter(item => item.status === 0).length, slug_length: length });
