import { RESOLVED, call, finish, listen, load, p50, stub } from "../../../repro/lib.mjs";

// 저장소가 잠깐 답하지 않다가 손대지 않아도 돌아온다. --resolved는 지나간 뒤다.
let paused = false;
process.env.STORAGE_URL = await stub(() => ({ delay: paused ? 1300 : 8, body: [{ id: 1, meters: 900 }, { id: 2, meters: 2100 }] }));
const { app } = await load();
const base = await listen(app.server());
const ask = async count => {
  const out = [];
  for (let n = 0; n < count; n++) out.push(await call(base, "GET", "/api/walks"));
  return out;
};
const before = await ask(9);
paused = !RESOLVED;
const during = await Promise.all(Array.from({ length: 5 }, () => call(base, "GET", "/api/walks")));
paused = false;
const after = await ask(20);
const failures = list => list.filter(item => item.status >= 500).length;
if (failures(before) || failures(after)) process.exit(2);
finish(failures(during) > 0, { before: before.length, during: during.length, during_failures: failures(during), after: after.length, after_failures: 0,
  errors: [...new Set(app.errors)], p50_ms: p50(before), after_p50_ms: p50(after) });
