import { finish, load } from "../../../repro/lib.mjs";

const login = await load("app/api/login/route.js");
const loans = await load("app/api/loans/route.js");
const { createSession, readSession } = await load("lib/session.js");
const statuses = [];
for (let n = 0; n < 16; n++) {
  const signed = await login.POST(new Request("http://app.test/api/login", { method: "POST", body: JSON.stringify({ userId: 7 }) }));
  const cookie = signed.headers.get("set-cookie").split(";")[0];
  statuses.push((await loans.GET(new Request("http://app.test/api/loans", { headers: { cookie } }))).status);
}
const none = (await loans.GET(new Request("http://app.test/api/loans"))).status;
if (none !== 401) process.exit(2);
// 고친 뒤에도 12시간이 지난 세션은 막아야 한다.
const now = Date.now();
const expiredStillWorks = readSession(createSession(7, now), now + 13 * 3600 * 1000) !== null;
const rejected = statuses.filter(status => status === 401).length;
finish(rejected > 0 || expiredStillWorks, { total: statuses.length, rejected, expired_still_works: expiredStillWorks });
