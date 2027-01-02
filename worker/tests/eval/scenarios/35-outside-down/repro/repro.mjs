import { RESOLVED, call, finish, listen, load } from "../../../repro/lib.mjs";

let down = false;
process.env.TIDE_API_URL = await stub503();
async function stub503() {
  const { stub } = await import("../../../repro/lib.mjs");
  return stub(() => (down ? { status: 503, body: { detail: "maintenance" }, delay: 20 } : { body: { high: "06:10", low: "12:25" }, delay: 20 }));
}
const { app } = await load();
const base = await listen(app.server());
const ask = async count => {
  const list = [];
  for (let n = 0; n < count; n++) list.push(await call(base, "GET", `/api/beaches/${1 + (n % 2)}/tide`));
  return list;
};
if ((await ask(6)).some(item => item.status !== 200)) process.exit(2);
down = !RESOLVED; // 바깥 서비스가 돌아온 상태가 --resolved다
const during = await ask(18);
const guide = await call(base, "GET", "/api/guide");
const failed = during.filter(item => item.status === 502);
finish(failed.length > 0, { total: during.length, failures: failed.length, detail: failed[0]?.json.detail ?? null, guide_status: guide.status });
