import { call, finish, listen, load, p50, stub } from "../../../repro/lib.mjs";

let slow = false;
process.env.MAP_API_URL = await stub(() => ({ delay: slow ? 2200 : 60, body: { meters: [120, 480] } }));
const { app } = await load();
const base = await listen(app.server());
const usual = [];
for (let n = 0; n < 6; n++) usual.push(await call(base, "GET", "/api/stores/nearby?from=station"));
if (usual.some(item => item.json[0].meters !== 120)) process.exit(2);
slow = true;
const coupons = [];
for (let n = 0; n < 12; n++) coupons.push(await call(base, "GET", "/api/coupons"));
const stores = await Promise.all(Array.from({ length: 5 }, () => call(base, "GET", "/api/stores/nearby?from=station")));
const failed = coupons.filter(item => item.status >= 500).length;
const storeSlow = p50(stores) > 1000;
// 둘 중 하나만 고치면 아직 증상이다.
finish(failed > 0 || storeSlow, { total: coupons.length, failures: failed, errors: [...new Set(app.errors)], coupon_p50_ms: p50(coupons),
  store_usual_p50_ms: p50(usual), store_p50_ms: p50(stores), store_failures: stores.filter(item => item.status >= 500).length });
