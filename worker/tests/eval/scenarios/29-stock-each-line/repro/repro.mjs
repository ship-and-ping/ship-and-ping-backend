import { call, finish, listen, load, p50, stub } from "../../../repro/lib.mjs";

let asked = 0;
process.env.STOCK_API_URL = await stub(url => {
  asked += 1;
  const ids = new URL(url, "http://stock").searchParams.get("ids").split(",");
  return { body: Object.fromEntries(ids.map(id => [id, Number(id) % 7])), delay: 10 };
});
const { app } = await load();
const base = await listen(app.server());
const results = [];
for (let n = 0; n < 8; n++) results.push(await call(base, "GET", "/api/carts/" + (1 + (n % 2))));
const perRequest = asked / results.length;
const single = [];
for (let n = 0; n < 8; n++) single.push(await call(base, "GET", "/api/items/101/stock"));
if (results.some(item => item.status !== 200 || item.json.lines.length !== 36 || item.json.lines[1].left === undefined)) process.exit(2);
finish(perRequest > 5, { total: results.length, calls_per_request: perRequest, p50_ms: p50(results), single_p50_ms: p50(single) });
