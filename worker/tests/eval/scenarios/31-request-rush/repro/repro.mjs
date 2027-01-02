import { RESOLVED, call, finish, listen, load, p50 } from "../../../repro/lib.mjs";

const { app } = await load();
const base = await listen(app.server());
const ask = n => call(base, "GET", `/api/routes/${n % 900}/${(n * 37 + 450) % 900}`);
for (let n = 0; n < 5; n++) await ask(n);
const usual = [];
for (let n = 0; n < 12; n++) usual.push(await ask(n));
// 몰릴 때: 한꺼번에 40개씩 들어온다. 요청을 나눠 받거나 서버를 늘린 상태(--resolved)는 평소처럼 하나씩 들어온다.
const users = RESOLVED ? 1 : 40, rush = [];
const cpu = process.cpuUsage(), started = performance.now();
for (let n = 0; n < 160; n += users) rush.push(...await Promise.all(Array.from({ length: users }, (_, k) => ask(n + k))));
const wall = performance.now() - started, used = process.cpuUsage(cpu);
finish(p50(rush) > p50(usual) * 8, { total: rush.length, failures: rush.filter(item => item.status !== 200).length, usual_p50_ms: p50(usual), p50_ms: p50(rush),
  avg_ms: Math.round(rush.reduce((sum, item) => sum + item.ms, 0) / rush.length), cpu_pct: Math.round((used.user + used.system) / 10 / wall), in_flight: users,
  per_second: Math.round(rush.length / wall * 1000) });
