import { call, finish, listen, load, p50, stub } from "../../../repro/lib.mjs";

const answered = [];
process.env.PAYMENT_API_URL = await stub(() => { answered.push(1); return { delay: 40, body: { approved: true } }; });
const { app } = await load();
const base = await listen(app.server());
const results = [];
for (let n = 1; n <= 20; n++) results.push(await call(base, "POST", "/api/payments", { orderId: n, amount: 3000 }));
const flowers = await call(base, "GET", "/api/flowers");
const failed = results.filter(item => item.status >= 500);
finish(failed.length > 0, { total: results.length, failures: failed.length, errors: [...new Set(app.errors)], p50_ms: p50(results),
  service_requests: answered.length, flowers_status: flowers.status });
