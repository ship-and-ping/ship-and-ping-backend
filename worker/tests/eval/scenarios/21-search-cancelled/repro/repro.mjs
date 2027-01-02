import { finish, load, sleep } from "../../../repro/lib.mjs";

const { createSearchBox } = await load("src/search-box.js");
const requests = [], shown = [];
const fetcher = (path, { signal } = {}) => new Promise((resolve, reject) => {
  const record = { path, aborted: false };
  requests.push(record);
  const timer = setTimeout(() => resolve(Response.json([{ name: decodeURIComponent(path.split("=")[1]) }])), 150);
  signal?.addEventListener("abort", () => {
    clearTimeout(timer);
    record.aborted = true;
    reject(new DOMException("aborted", "AbortError"));
  });
});
// 사람이 여섯 글자를 0.1초 간격으로 치는 일을 네 번 한다.
for (let round = 0; round < 4; round++) {
  const box = createSearchBox({ onResult: list => shown.push(list[0].name), fetcher });
  for (let n = 1; n <= 6; n++) {
    box.input("rosemary".slice(0, n));
    await sleep(100);
  }
  await sleep(500);
}
if (shown.filter(name => name === "rosema").length !== 4) process.exit(2);
const aborted = requests.filter(item => item.aborted).length;
finish(aborted / requests.length > 0.2, { total: requests.length, failures: aborted, results_shown: shown.length });
