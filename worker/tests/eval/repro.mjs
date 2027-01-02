// V2-T14 재현 시험 모음(docs/ai-eval.md 4절). 시나리오의 앱 파일을 임시 폴더에 깔고 repro/ 시험을 두 번 돌린다.
// - 고치기 전: files/ 그대로. 증상이 재현되어 시험이 실패(종료 코드 10)해야 한다.
// - 고친 뒤: 코드로 고치는 상황(mode "code")은 fix/를 덮고, 코드로 고칠 수 없는 상황(mode "operate")은 바깥 조치를 한
//   상태(--resolved)로 돌린다. 시험이 통과(종료 코드 0)해야 한다.
// 종료 코드 10만 증상이다. 파이썬과 Node가 깨진 시험에 주는 1은 증상으로 세지 않는다.
// 사용(worker/에서): node tests/eval/repro.mjs [--scenario 06-...] [--patch 폴더]
// --patch: fix/ 대신 그 폴더를 덮어 본다. AI가 고친 코드를 같은 시험으로 채점할 때 쓴다.
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { SCENARIO_DIR, loadScenarios } from "./run.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const TIMEOUT_MS = 45_000;
export const SYMPTOM = 10;

/** 시험 하나를 프로세스로 돌린다. 키가 든 환경 변수가 시험 앱에 새지 않게 필요한 것만 넘긴다. */
function execute(script, appDir, resolved) {
  const python = script.endsWith(".py");
  const args = [script, appDir, ...(resolved ? ["--resolved"] : [])];
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR ?? "", LANG: "C.UTF-8", TZ: "Asia/Seoul",
    PYTHONPATH: join(here, "repro"), PYTHONDONTWRITEBYTECODE: "1", PYTHONIOENCODING: "utf-8", NODE_NO_WARNINGS: "1",
    ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) };
  return new Promise(resolve => {
    const started = Date.now();
    const child = spawn(python ? "python3" : process.execPath, args, { cwd: appDir, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", chunk => { out += chunk; });
    child.stderr.on("data", chunk => { out += chunk; });
    const timer = setTimeout(() => child.kill("SIGKILL"), TIMEOUT_MS);
    child.on("error", error => { out += error.message; });
    child.on("close", code => {
      clearTimeout(timer);
      const line = out.split("\n").find(text => text.startsWith("측정 "));
      resolve({ code, ms: Date.now() - started, measured: line ? JSON.parse(line.slice(3)) : null, output: out.trim().slice(-2000) });
    });
  });
}

function prepare(scenario, overlay) {
  const dir = mkdtempSync(join(tmpdir(), "ship-and-ping-repro-"));
  for (const [path, text] of Object.entries(scenario.files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  if (overlay) cpSync(overlay, dir, { recursive: true });
  return dir;
}

/** 시나리오 하나: 고치기 전과 고친 뒤를 차례로 돌린다. ok는 전이 10, 뒤가 0일 때만 참이다. */
export async function runRepro(scenario, { dir = SCENARIO_DIR, patch } = {}) {
  const root = join(dir, scenario.name);
  const script = join(root, "repro", scenario.repro.run);
  const code = scenario.repro.mode === "code";
  const fix = patch ?? join(root, "fix");
  const once = async (overlay, resolved) => {
    const appDir = prepare(scenario, overlay);
    try {
      return await execute(script, appDir, resolved);
    } finally {
      rmSync(appDir, { recursive: true, force: true });
    }
  };
  const before = await once(null, false);
  const after = await once(code && existsSync(fix) ? fix : null, !code);
  return { name: scenario.name, mode: scenario.repro.mode, before, after, ok: before.code === SYMPTOM && after.code === 0 };
}

/** 여러 시나리오를 나눠서 동시에 돌린다. */
export async function runRepros(scenarios, { jobs = Math.min(6, Math.max(2, availableParallelism() - 1)), ...options } = {}) {
  const queue = [...scenarios];
  const results = [];
  await Promise.all(Array.from({ length: jobs }, async () => {
    for (let item = queue.shift(); item; item = queue.shift()) results.push(await runRepro(item, options));
  }));
  return results.sort((a, b) => a.name.localeCompare(b.name));
}

async function main(args) {
  const value = name => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const scenarios = loadScenarios({ only: value("--scenario")?.split(",") ?? [] }).filter(item => item.repro);
  const started = Date.now();
  const results = await runRepros(scenarios, { patch: value("--patch") });
  for (const item of results) {
    console.log(`${item.ok ? "통과" : "실패"} ${item.name} (${item.mode}) 전 ${item.before.code} ${JSON.stringify(item.before.measured)} ` +
      `뒤 ${item.after.code} ${JSON.stringify(item.after.measured)}`);
    if (!item.ok) console.log(item.before.code === SYMPTOM ? item.after.output : item.before.output);
  }
  console.log(`${results.filter(item => item.ok).length}/${results.length} 통과, ${((Date.now() - started) / 1000).toFixed(1)}초`);
  return results.every(item => item.ok) ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main(process.argv.slice(2));
