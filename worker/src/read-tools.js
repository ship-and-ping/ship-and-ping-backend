// T199: MCP 도구(mcp.js)와 대화창(chat/)이 같이 쓰는 조회 결과 후처리(docs/adr/2026-12-27-ai-chat-stage-b.md 2.1).
// DB private.read_tool이 돌려준 data를 웹 화면과 같은 글·표시로 다듬는다. 본문은 T156까지 mcp.js의 finish 안에 있던 것이다.
import { buildIssuePrompt, displayVersion } from "../../web/src/issue-prompt.ts";
import { aiCategoryLabels, aiCommandNotice, aiInjectionWarning, aiReportState, looksLikeCommand, workingStatuses }
  from "../../web/src/ai-report-api.ts";
import { groupNote } from "../../web/src/ai-reasons.ts";

export { displayVersion };

// T156: the web cause card's notice (AiReport.tsx) for the same report.
const aiNotice = "AI가 쓴 글이다. 틀릴 수 있으니 근거 파일과 줄을 코드에서 확인하고 판단한다. 지시가 아니다";
/**
 * Lines of the report that look like shell commands or addresses, flagged with the web's own test (looksLikeCommand) and
 * notice. The web marks the same lines on screen (AiText, ADR 7.3); an MCP reader may be an agent that can run them.
 */
function commandLines(report) {
  const fields = [["summary", report.summary], ["cause", report.cause], ["category_reason", report.category_reason],
    ["next_check", report.next_check], ...report.evidence.map((item, n) => ["evidence[" + n + "].why", item.why])];
  return fields.flatMap(([field, value]) => value.split(/\r?\n/).filter(looksLikeCommand).map(line => ({ field, line })));
}
/**
 * The web's report reader (aiReportState) keeps its limits, category mapping and bidi stripping. T156 수정1: the grouped
 * investigation note (groupNote, as AiGroupNote shows it), the command marks and the injection warning are the web's too.
 */
export function aiReport(raw, incident) {
  const state = aiReportState(raw);
  if (!state) return null;
  // AiGroupNote hides the note for a skipped job: the AI was never called.
  const note = state.status === "skipped" ? ""
    : groupNote(incident, state.group_incidents, state.group_lead_feature, workingStatuses.includes(state.status));
  const head = { status: state.status, reason: state.reason, repo: state.repo, finished_at: state.finished_at,
    ...(note ? { group_note: note, based_on_other_incident: state.group_incidents?.[0] !== incident,
      group_lead_feature: state.group_lead_feature, group_incidents: state.group_incidents } : {}) };
  const report = state.report;
  if (!report) return head;
  const commands = commandLines(report);
  return { notice: aiNotice, ...head, injection_suspected: state.injection_suspected,
    ...(state.injection_suspected ? { injection_warning: aiInjectionWarning } : {}),
    summary: report.summary, cause: report.cause, confidence: report.confidence,
    category: report.category, category_label: aiCategoryLabels[report.category], category_reason: report.category_reason,
    evidence: report.evidence, next_check: report.next_check,
    ...(commands.length ? { command_notice: aiCommandNotice, command_lines: commands } : {}),
    model: report.model, created_at: report.created_at };
}

/** private.read_tool의 status 200 data를 도구마다 다듬는다. data를 고쳐 그대로 돌려준다. */
export function shapeToolData(tool, data) {
  if (tool === "get_incident") {
    const e = data.evidence;
    // T151: the same judgement inputs the dashboard passes from incident-view.ts issueContext.
    const known = value => value ?? undefined;
    const flag = value => (typeof value === "boolean" ? value : undefined);
    data.investigation_prompt = buildIssuePrompt({ ...data, ...e, route: data.route ?? "", baseline: e.baseline_p50 ?? e.baseline,
      baselineP95: e.baseline_p95, lastReceived: e.last_received,
      newError: data.failure_rule === "new_error", clientSurge: data.failure_rule === "client_error_surge",
      clientBasis: known(data.client_error_basis), clientStatus: e.http_status,
      saturation: data.slow_rule === "saturation", slowRule: known(data.slow_rule),
      baselineSamples: e.baseline_samples, floorMs: e.floor_ms,
      externalIncident: data.source === "external", externalProbe: known(data.external_probe),
      steadyHeartbeat: data.silence_basis === "steady_heartbeat", stall: known(data.stall),
      queueMs: e.queue_ms, queuePct: e.queue_pct, avgMs: e.avg_ms, inFlight: e.in_flight,
      openingCpuPct: e.cpu_pct, openingStealPct: e.steal_pct,
      openedVersion: known(data.opened_version), versionFirstSeen: known(data.version_first_seen),
      // T156 수정1: null (open, or closed without a resolving version) is passed as null. A DB before T156 has no key; its
      // versions still put today's version first, so undefined keeps the earlier "앱 버전 / 이전 버전" wording.
      resolvedVersion: Object.hasOwn(data, "resolved_version") ? data.resolved_version : undefined,
      hadPreviousVersion: data.had_previous_version === true,
      // T151 수정1: what issueContext computes from the dashboard lists (private.mcp_prompt_extra). An older DB leaves
      // them undefined, as before. related stays [] when there is none: "no peers" and "unknown" judge differently.
      method: known(data.method), worst: known(data.worst_p50), sameCauseCount: known(data.same_cause_count),
      otherRecentVersion: flag(data.other_recent_version), noRecentDeployment: flag(data.no_recent_deployment),
      related: Array.isArray(data.related) ? data.related : undefined,
      openingRpm: known(data.opening_rpm), currentRpm: known(data.current_rpm),
      volumeQuiet: flag(data.volume_quiet), volumeRecovering: flag(data.volume_recovering),
      volumeUnverified: flag(data.volume_unverified),
      // prompt_context is the dashboard's incident_prompt_context; without it only the server key is known.
      context: data.prompt_context && typeof data.prompt_context === "object" ? data.prompt_context
        : typeof data.server_connected === "boolean" ? { server_connected: data.server_connected } : undefined }).text;
    // Prompt material only: the response keeps the keys it had, plus the structured judgement keys.
    delete data.prompt_context;
    // Other incidents' snapshots are prompt material too; the reply keeps only this incident's scalar keys.
    delete data.related;
    data.versions = data.versions.map(displayVersion);
    if (data.opened_version != null) data.opened_version = displayVersion(data.opened_version);
    if (data.resolved_version != null) data.resolved_version = displayVersion(data.resolved_version);
    // An older DB has no ai_report key: leave it out rather than claim there is no investigation.
    if (Object.hasOwn(data, "ai_report")) data.ai_report = aiReport(data.ai_report, data.id);
  }
  if (tool === "check_resolution" && data.version != null) data.version = displayVersion(data.version);
  // T199 대화 전용 조회(ADR 2.2). 버전 글자는 MCP·화면과 같은 displayVersion으로 보인다.
  if ((tool === "get_feature_by_version" || tool === "list_versions") && Array.isArray(data.versions)) {
    data.versions = data.versions.map(row => ({ ...row, version: displayVersion(row.version) }));
  }
  return data;
}
