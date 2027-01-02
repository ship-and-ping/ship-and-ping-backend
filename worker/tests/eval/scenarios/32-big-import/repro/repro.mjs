import { once } from "node:events";
import { Worker } from "node:worker_threads";
import { call, finish, listen, load, p50, sleep } from "../../../repro/lib.mjs";

const LINES = Number(process.env.REPRO_LINES ?? 45000);
const { app } = await load();
const base = await listen(app.server());
const usual = [];
for (let n = 0; n < 8; n++) usual.push(await call(base, "GET", "/api/words"));
const small = await call(base, "POST", "/api/words/import", { text: "apple\npear\napple" });
if (small.status !== 200 || small.json.added !== 2) process.exit(2);
const text = Array.from({ length: LINES }, (_, n) => "word-" + n.toString(36).padStart(6, "0")).join("\n");
// 긴 멈춤에서는 연결이 끊기기도 한다. 끊긴 요청은 상태 0으로 센다.
const safe = started => error => ({ status: 0, ms: performance.now() - started, error: error.name });
// 다른 화면을 여는 사람은 따로 도는 스레드에서 보낸다. 같은 스레드에서 보내면 앱이 멈출 때 시계도 함께 멈춘다.
const watcher = new Worker(`
  const { parentPort, workerData: base } = require("node:worker_threads");
  const list = [];
  const ask = async () => {
    const started = performance.now();
    const status = await fetch(base + "/api/words").then(async r => (await r.text(), r.status), () => 0);
    list.push({ status, ms: performance.now() - started });
  };
  let over = false;
  parentPort.on("message", () => { over = true; });
  const loop = async () => { while (!over) { await ask(); await new Promise(r => setTimeout(r, 5)); } };
  parentPort.postMessage("ready");
  Promise.all(Array.from({ length: 5 }, loop)).then(() => { parentPort.postMessage(list); parentPort.close(); });
`, { eval: true, workerData: base });
await once(watcher, "message");
await sleep(60);
const started = performance.now();
const done = await call(base, "POST", "/api/words/import", { text }).catch(safe(started));
const answer = once(watcher, "message");
watcher.postMessage("over");
const [others] = await answer;
const held = others.sort((x, y) => y.ms - x.ms).slice(0, 5);
finish(p50(held) > 300, { lines: LINES, import_ms: Math.round(done.ms), import_status: done.status, held_p50_ms: p50(held),
  held_cut: held.filter(item => item.status === 0).length, usual_p50_ms: p50(usual) });
