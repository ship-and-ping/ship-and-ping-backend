import { call, finish, listen, load, p50, stub } from "../../../repro/lib.mjs";

let down = false, calls = 0;
process.env.RATE_API_URL = await stub(() => {
  calls += 1;
  // 장애 구간에는 네 번 중 세 번 503을 준다.
  return down && calls % 4 !== 0 ? { status: 503, body: { error: "unavailable" } } : { body: { rates: { KRW: 1400 } } };
});
const { app } = await load();
const base = await listen(app.server());
const ask = async count => {
  const out = [];
  for (let n = 0; n < count; n++) out.push(await call(base, "GET", `/api/products/${1 + n % 3}/price`));
  return out;
};
const before = await ask(20);
down = true;
const during = await ask(20);
const list = await call(base, "GET", "/api/products");
const failures = during.filter(item => item.status >= 500);
finish(failures.length > 0, { total: during.length, failures: failures.length, statuses: [...new Set(failures.map(item => item.status))],
  before_failures: before.filter(item => item.status >= 500).length, p50_ms: p50(before), list_status: list.status });
