import { RESOLVED, call, finish, listen, load, stub } from "../../../repro/lib.mjs";

// 실제 원인은 세 가지를 섞어 둔다. 셋 다 기록에는 이름 없는 500으로만 남아 서로 구별되지 않는다.
const broken = [{ status: 403, body: { detail: "key refused" } }, { body: { rows: [] } }, { body: { trains: null } }];
let n = 0;
process.env.BOARD_API_URL = await stub(() => (RESOLVED ? { body: { trains: [{ line: "초록", minutes: 4 }] } } : broken[n++ % 3]));
const { app } = await load();
const base = await listen(app.server());
const results = [];
for (let k = 0; k < 24; k++) results.push(await call(base, "GET", "/api/stations/" + (k % 2 ? "north" : "south") + "/arrivals"));
const stations = await call(base, "GET", "/api/stations");
const failed = results.filter(item => item.status >= 500);
finish(failed.length > 0, { total: results.length, failures: failed.length, errors: app.errors.slice(0, 3),
  bodies: new Set(failed.map(item => JSON.stringify(item.json))).size, stations_status: stations.status });
