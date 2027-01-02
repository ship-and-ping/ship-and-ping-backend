import { call, finish, listen, load, p50 } from "../../../repro/lib.mjs";

const { app } = await load();
const base = await listen(app.server());
const results = [];
for (let id = 1; id <= 48; id++) results.push(await call(base, "GET", `/api/members/${id}/profile`));
const failed = results.filter(item => item.status >= 500);
const shown = results.filter(item => item.status === 200 && item.json.joinedBy === "phone");
if (shown.some(item => !/^000-\*{4}-\d{4}$/.test(item.json.phone))) process.exit(2);
finish(failed.length > 0, { total: results.length, failures: failed.length, errors: [...new Set(app.errors)], p50_ms: p50(results) });
