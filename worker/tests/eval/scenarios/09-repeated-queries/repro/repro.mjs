import { call, finish, listen, load, p50 } from "../../../repro/lib.mjs";

const { app } = await load();
const { stats } = await load("db.js");
const base = await listen(app.server());
const one = [], list = [];
for (let n = 1; n <= 10; n++) one.push(await call(base, "GET", `/api/orders/${n}`));
const before = stats.queries;
for (let n = 0; n < 10; n++) list.push(await call(base, "GET", `/api/buyers/${1 + n % 2}/orders`));
const perRequest = (stats.queries - before) / list.length;
if (list.some(item => item.status !== 200 || item.json.length !== 60 || item.json[0].itemCount !== 6)) process.exit(2);
finish(perRequest > 5, { total: list.length, failures: 0, queries_per_request: perRequest, p50_ms: p50(list), one_order_p50_ms: p50(one) });
