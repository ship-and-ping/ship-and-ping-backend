import { finish, load } from "../../../repro/lib.mjs";

const list = await load("app/api/items/route.js");
const one = await load("app/api/items/[id]/route.js");
const asked = [];
// 브라우저 fetch를 앱의 처리 함수로 바로 잇는다.
globalThis.fetch = async path => {
  if (path === "/api/items") return list.GET();
  const id = decodeURIComponent(path.slice("/api/items/".length));
  const response = await one.GET(new Request("http://app.test" + path), { params: Promise.resolve({ id }) });
  asked.push({ path, status: response.status });
  return response;
};
const client = await load("lib/items-client.js");
const items = await client.loadItems();
if (items.length !== 3) process.exit(2);
for (let n = 0; n < 18; n++) await client.loadDetail(items[n % 3]).catch(() => {});
const missing = asked.filter(item => item.status === 404);
finish(missing.length > 0 || asked.length !== 18, { total: asked.length, failures: missing.length, paths: [...new Set(missing.map(item => item.path))] });
