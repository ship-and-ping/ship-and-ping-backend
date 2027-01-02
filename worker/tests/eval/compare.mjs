// V2-T14: 고치기 전과 뒤의 채점 결과 JSON을 같은 기준으로 나란히 센다.
//   node tests/eval/compare.mjs before-tune.json after-tune.json
// 합계만 낸다. 시나리오 이름과 판정은 내지 않으므로 확인용 결과에도 쓸 수 있다.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { loadScenarios, scenarioTotals } from "./run.mjs";

// 모른다는 답: 분류가 unknown이거나 원인의 첫 문장이 원인을 정하지 못했다고 말한다.
const ADMIT = /(?:알|특정할|확정할|판단할|단정할|확인할|정할) 수 없/;
export const saysUnknown = report => Boolean(report)
  && (report.category === "unknown" || ADMIT.test(String(report.cause ?? "").split(/(?<=[.!?])\s|\n/)[0]));

const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : null;
};

export function measure(result, scenarios = loadScenarios()) {
  const unknowable = new Set(scenarios.filter(item => item.answer.unknowable).map(item => item.name));
  const rows = result.scenarios.flatMap(item => item.runs.map(run => ({ ...run, name: item.name })));
  const ran = rows.filter(run => !run.skipped);
  const got = rows.filter(run => run.status !== "unmeasured" && run.report);
  const clear = got.filter(run => !unknowable.has(run.name));
  const times = ran.map(run => run.ran_at).filter(Boolean).sort();
  const scenario = scenarioTotals(result);
  return {
    prompt: result.prompt_version, model: result.model, from: times[0] ?? null, to: times.at(-1) ?? null,
    scenario_hit: scenario.hit, scenario_miss: scenario.wrong, scenario_open: scenario.undecided,
    runs: rows.length, measured: rows.filter(run => run.status !== "unmeasured").length, hit: rows.filter(run => run.status === "hit").length,
    invented: scenario.invented, secret: scenario.secret_leaks,
    clear: clear.length, clear_unknown: clear.filter(run => saysUnknown(run.report)).length,
    http_503: ran.flatMap(run => run.model_error_facts ?? []).filter(fact => fact.status === 503).length,
    calls: ran.reduce((sum, run) => sum + (run.calls ?? 0), 0),
    input_tokens: median(got.map(run => run.input_tokens)), output_tokens: median(got.map(run => run.output_tokens)),
    elapsed_ms: median(got.map(run => run.elapsed_ms)),
  };
}

const ROWS = [
  ["지시문 판", m => m.prompt], ["모델", m => m.model], ["잰 시각(UTC)", m => `${m.from ?? "-"} ~ ${m.to ?? "-"}`],
  ["시나리오 맞음 / 틀림 / 아직 모름", m => `${m.scenario_hit} / ${m.scenario_miss} / ${m.scenario_open}`],
  ["맞은 판 / 잰 판 / 전체 판", m => `${m.hit} / ${m.measured} / ${m.runs}`],
  ["원인을 지어낸 판", m => m.invented], ["비밀값이 드러난 판", m => m.secret],
  ["원인이 분명한데 모른다고 한 판", m => `${m.clear_unknown} / ${m.clear}`],
  ["503 / 모델 호출", m => `${m.http_503} / ${m.calls}`],
  ["입력 토큰 중간값", m => m.input_tokens ?? "-"], ["출력 토큰 중간값", m => m.output_tokens ?? "-"], ["걸린 시간 중간값(ms)", m => m.elapsed_ms ?? "-"],
];

export function table(names, measures) {
  return [`| 항목 | ${names.join(" | ")} |`, `|---|${names.map(() => "---|").join("")}`,
    ...ROWS.map(([label, pick]) => `| ${label} | ${measures.map(pick).join(" | ")} |`)].join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = process.argv.slice(2);
  if (!files.length) { console.error("쓰는 법: node tests/eval/compare.mjs <결과.json> [다른 결과.json]"); process.exit(2); }
  const scenarios = loadScenarios();
  const names = files.map(file => file.split(/[\\/]/).pop().replace(/\.json$/, ""));
  console.log(table(names, files.map(file => measure(JSON.parse(readFileSync(file, "utf8")), scenarios))));
}
