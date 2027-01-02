import { finish, load } from "../../../repro/lib.mjs";

const login = await load("app/account/login/route.js");
const me = await load("app/account/me/route.js");
const tickets = await load("app/api/tickets/route.js");

// 브라우저처럼 쿠키의 Path에 드는 주소에만 쿠키를 보낸다(RFC 6265 5.1.4).
function cookieFor(path, setCookie) {
  const range = /;\s*Path=([^;]+)/i.exec(setCookie)?.[1] ?? "/account";
  const fits = path === range || (path.startsWith(range) && (range.endsWith("/") || path[range.length] === "/"));
  return fits ? { cookie: setCookie.split(";")[0] } : {};
}
const visit = (route, path, setCookie) => route.GET(new Request("http://app.test" + path, { headers: cookieFor(path, setCookie) }));
const statuses = [], accounts = [];
for (let n = 0; n < 18; n++) {
  const signed = await login.POST(new Request("http://app.test/account/login", { method: "POST", body: JSON.stringify({ memberId: 5 }) }));
  const setCookie = signed.headers.get("set-cookie");
  statuses.push((await visit(tickets, "/api/tickets", setCookie)).status);
  accounts.push((await visit(me, "/account/me", setCookie)).status);
}
const none = (await tickets.GET(new Request("http://app.test/api/tickets"))).status;
if (none !== 401 || accounts.some(status => status !== 200)) process.exit(2);
const rejected = statuses.filter(status => status === 401).length;
finish(rejected > 0, { total: statuses.length, rejected, account_ok: accounts.length });
