import { readFileSync } from "node:fs";
import { join } from "node:path";
import { APP_DIR, finish, load, stub } from "../../../repro/lib.mjs";

const service = await stub(() => ({ body: { id: "pay-1" } }));
// 배포 환경에 있는 이름에만 값을 넣는다.
const names = readFileSync(join(APP_DIR, "ops/env-names.txt"), "utf8").split("\n").filter(line => line && !line.startsWith("#"));
for (const name of names) process.env[name] = service;
const { POST } = await load("app/api/checkout/route.js");
const { GET } = await load("app/api/items/route.js");
const errors = [], statuses = [];
for (let n = 0; n < 12; n++) {
  // Next처럼 처리 함수가 던진 예외를 500으로 센다.
  try {
    const response = await POST(new Request("http://app.test/api/checkout", { method: "POST", body: JSON.stringify({ itemId: 1, amount: 15000 }) }));
    statuses.push(response.status);
  } catch (error) {
    errors.push(error.name + " " + error.code);
    statuses.push(500);
  }
}
const items = await GET();
finish(statuses.some(status => status >= 500), { total: statuses.length, failures: statuses.filter(status => status >= 500).length,
  errors: [...new Set(errors)], items_status: items.status });
