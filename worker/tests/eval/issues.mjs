// V2-T14: 시나리오 요청문(issue.md)을 운영 함수 issuePrompt로 만든다. 손으로 쓰면 운영 요청문과 모양이 갈리기 때문이다.
// 재료는 scenario.json의 record(재현하며 잰 값)이고, DB ai_runner_prompt 응답 모양으로 펼쳐 넘긴다. 시각은 한국 시간으로 적는다.
// 사용(worker/에서): node tests/eval/issues.mjs [--check] [이름…]   --check는 쓰지 않고 다른 것만 알린다.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { SCENARIO_DIR } from "./run.mjs";

// web 파일은 확장자 없이 서로를 부른다(대화 채점 실행기와 같은 해석 훅).
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith(".") && context.parentURL?.includes("/web/src/") && !specifier.includes(".", 2)) return next(specifier + ".ts", context);
    return next(specifier, context);
  },
});
const { issuePrompt } = await import("../../src/investigate/issue.js");

const at = text => (text == null ? null : new Date(text + "+09:00").toISOString());

/** record → ai_runner_prompt 응답 모양. */
export function expand(record) {
  const feature = (id, name, rest = {}) => ({ id, name, route: null, method: null, slow_threshold_ms: 5000, baselines: null, kind: "auto", ...rest });
  const main = feature("f-main", record.feature, { route: record.route ?? null, method: record.method ?? null });
  const incident = (id, featureId, item) => ({ id, feature_id: featureId, kind: item.kind, status: item.closed_at ? "resolved" : "open",
    opened_at: at(item.opened_at), closed_at: at(item.closed_at), opened_version: record.opened_version, resolved_version: null,
    metric_at_open: item.metric ?? {}, metric_worst: item.worst ?? null, notifications: [] });
  const own = incident("i-main", main.id, record);
  const related = (record.related ?? []).map((item, n) => ({ feature: feature("f-" + n, item.feature), incident: incident("i-" + n, "f-" + n, item) }));
  const { slow_start, incident_start, ...context } = record.context ?? {};
  return {
    now: at(record.now), incident: own, feature: main, features: [main, ...related.map(item => item.feature)],
    incidents: [own, ...related.map(item => item.incident)],
    versions: record.versions.map(([version, first]) => ({ version, first_seen_at: at(first), last_seen_at: at(record.now) })),
    samples: (record.samples ?? []).map(item => ({ http_status: null, error_kind: null, message: null, ...item, at: at(item.at) })),
    step: record.step ?? null, server_context: null,
    verification: { version: null, consecutive_successes: 0, latest_duration_ms: null, latest_success: null,
      ...(record.rpm ? { opening_rpm: record.rpm[0], current_rpm: record.rpm[1] } : {}) },
    prompt_context: { usual_rpm: null, incident_rpm: null, server_errors: 0, client_errors: 0, server_connected: true, rpm_fixed: true, ...context,
      slow_start: at(slow_start), incident_start: at(incident_start),
      // 흐름 한 줄: [시각, 요청, 프로세스 CPU %, 처리 중 요청, 앱 메모리 MB, 처리 전 대기 %]
      flow_minutes: (record.flow ?? []).map(([time, requests, cpu, inFlight, memory, queue]) => ({
        minute_at: at(record.opened_at.slice(0, 11) + time + ":00"), basis: "exact", requests, process_cpu_pct: cpu ?? null,
        in_flight: inFlight ?? null, process_mem_mb: memory ?? null, ...(queue == null ? {} : { queue_pct: queue }), version: record.opened_version })) },
  };
}

export const issueFor = record => issuePrompt(expand(record)) + "\n";

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const check = process.argv.includes("--check");
  const only = process.argv.slice(2).filter(arg => !arg.startsWith("--"));
  for (const name of readdirSync(SCENARIO_DIR).filter(item => !item.startsWith("_") && (!only.length || only.includes(item))).sort()) {
    const { record } = JSON.parse(readFileSync(join(SCENARIO_DIR, name, "scenario.json"), "utf8"));
    if (!record) continue;
    const path = join(SCENARIO_DIR, name, "issue.md");
    const text = issueFor(record);
    let now = "";
    try { now = readFileSync(path, "utf8"); } catch { /* 처음 만드는 시나리오 */ }
    if (now === text) continue;
    console.log((check ? "다름 " : "씀 ") + name);
    if (check) process.exitCode = 1;
    else writeFileSync(path, text);
  }
}
