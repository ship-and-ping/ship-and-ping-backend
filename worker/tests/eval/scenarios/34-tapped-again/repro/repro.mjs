import { finish, load, sleep } from "../../../repro/lib.mjs";

const { createApplyForm } = await load("src/apply-form.js");
const taken = new Set(), statuses = [], done = [], failed = [];
const fetcher = async (path, { body }) => {
  const { classId, name } = JSON.parse(body);
  const key = classId + "/" + name, status = taken.has(key) ? 409 : 200;
  taken.add(key);
  statuses.push(status);
  await sleep(900);
  return Response.json({ name }, { status });
};
// 여섯 사람이 답이 늦어 신청하기를 0.2초 간격으로 네 번씩 누른다.
await Promise.all(Array.from({ length: 6 }, async (_, n) => {
  const form = createApplyForm({ onDone: item => done.push(item.name), onFail: status => failed.push(status), fetcher });
  const sent = [];
  for (let k = 0; k < 4; k++) {
    sent.push(form.press(3, "신청자" + n));
    await sleep(200);
  }
  await Promise.all(sent);
}));
if (done.length !== 6 || failed.length) process.exit(2);
const again = statuses.filter(status => status === 409).length;
finish(again > 0, { total: statuses.length, conflicts: again, applied: done.length });
