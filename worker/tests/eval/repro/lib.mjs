// 재현 시험 공용 도우미(V2-T14). `node repro.mjs <앱 폴더> [--resolved]`로 돈다.
// 끝낼 때: 증상이 없으면 0, 증상이 재현되면 10(잡지 못한 오류의 1과 가른다), 시험이 준비되지 않았으면 그 밖의 값.
import http from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const APP_DIR = process.argv[2];
export const RESOLVED = process.argv.includes("--resolved");
export const load = (path = "server.js") => import(pathToFileURL(join(APP_DIR, path)).href);
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

process.on("uncaughtException", error => { console.error(error); process.exit(2); });
process.on("unhandledRejection", error => { console.error(error); process.exit(2); });

export async function listen(server) {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return "http://127.0.0.1:" + server.address().port;
}

/** 가짜 바깥 서비스. reply(경로)는 { status, body, delay }를 돌려준다. */
export const stub = reply => listen(http.createServer(async (req, res) => {
  const { status = 200, body = {}, delay = 0 } = await reply(req.url);
  if (delay) await sleep(delay);
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}));

export async function call(base, method, path, body) {
  const started = performance.now();
  const response = await fetch(base + path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  return { status: response.status, ms: performance.now() - started, json: text ? JSON.parse(text) : null };
}

export function p50(results) {
  const list = results.map(item => item.ms).sort((a, b) => a - b);
  return Math.round(list[Math.floor(list.length / 2)] * 10) / 10;
}

/** symptom이 참이면 증상 재현(10), 거짓이면 정상(0). */
export function finish(symptom, measured = {}) {
  process.stdout.write("측정 " + JSON.stringify(measured) + "\n", () => process.exit(symptom ? 10 : 0));
}
