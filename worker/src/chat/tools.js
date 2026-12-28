// T199 대화에서 AI가 고를 수 있는 조회 목록, 인자 검사, 화면 이름표(docs/adr/2026-12-27-ai-chat-stage-b.md 2.2·2.3·5.2).
// 앱 id는 서버가 정한다. AI 인자에는 앱 칸이 없고 DB chat_read가 답 행의 대화 묶음에서 앱을 꺼낸다.

export const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

// 도구마다 받는 인자와 허용 값. 값이 배열이면 그 안의 값만, "uuid"면 UUID 모양만 받는다.
export const TOOLS = Object.freeze({
  get_status: {},
  list_incidents: {},
  get_incident: { id: "uuid" },
  get_feature_metrics: { feature: "uuid", range: ["5m", "1h"] },
  get_server_metrics: { range: ["5m", "1h"] },
  check_resolution: { id: "uuid" },
  get_feature_trend: { feature: "uuid", range: ["24h", "7d", "30d"] },
  get_feature_by_version: { feature: "uuid", range: ["7d", "30d"] },
  list_versions: {},
});

export const MAX_EXTRA_LOOKUPS = 3;

/**
 * AI가 낸 조회 하나를 목록과 대조한다. 정해진 도구 이름, 정해진 인자만, 모양이 맞는 값만 통과한다.
 * @returns {{ ok: true, tool: string, args: object } | { ok: false, tool: string, reason: string }}
 */
export function checkLookup(lookup) {
  const tool = typeof lookup?.tool === "string" ? lookup.tool.slice(0, 40) : "";
  if (!Object.hasOwn(TOOLS, tool)) return { ok: false, tool, reason: "목록에 없는 조회" };
  const spec = TOOLS[tool];
  const raw = lookup.args == null ? {} : lookup.args;
  if (typeof raw !== "object" || Array.isArray(raw)) return { ok: false, tool, reason: "인자 모양이 틀림" };
  const args = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined || value === null || value === "") continue;
    if (!Object.hasOwn(spec, key)) return { ok: false, tool, reason: key.slice(0, 20) + " 인자는 받지 않음" };
    args[key] = value;
  }
  for (const [key, rule] of Object.entries(spec)) {
    const value = args[key];
    if (value === undefined) return { ok: false, tool, reason: key + " 인자가 필요함" };
    if (rule === "uuid" ? typeof value !== "string" || !UUID.test(value) : !rule.includes(value)) {
      return { ok: false, tool, reason: key + " 값이 틀림" };
    }
  }
  return { ok: true, tool, args };
}

/** 서버가 AI 호출 없이 먼저 담는 기본 묶음(2.3). */
export function baseLookups({ incidentId, incidentFeatureId }) {
  if (incidentId) {
    return [
      { tool: "get_incident", args: { id: incidentId } },
      { tool: "check_resolution", args: { id: incidentId } },
      ...(incidentFeatureId ? [{ tool: "get_feature_trend", args: { feature: incidentFeatureId, range: "24h" } }] : []),
    ];
  }
  return [{ tool: "get_status", args: {} }, { tool: "list_incidents", args: {} }, { tool: "list_versions", args: {} }];
}

const rangeWords = { "5m": "최근 5분", "1h": "최근 1시간", "24h": "24시간", "7d": "7일", "30d": "30일" };

/** 진행 단계와 looked에 보이는 사람 말 이름. names는 기능 id → 이름(앞 조회에서 얻은 것). */
export function lookupLabel({ tool, args = {} }, names = new Map()) {
  const feature = (names.get(args.feature) ?? "기능").slice(0, 60);
  switch (tool) {
    case "get_status": return "앱 상태";
    case "list_incidents": return "최근 문제 10건";
    case "get_incident": return "문제 기록";
    case "check_resolution": return "해결 확인";
    case "get_feature_metrics": return `${feature} ${rangeWords[args.range] ?? ""} 기록`.replace(/\s+/g, " ");
    case "get_server_metrics": return `서버 자원 ${rangeWords[args.range] ?? ""}`.trim();
    case "get_feature_trend": return `${feature} ${rangeWords[args.range] ?? ""} 기록`.replace(/\s+/g, " ");
    case "get_feature_by_version": return `${feature} 버전별 ${rangeWords[args.range] ?? ""} 기록`.replace(/\s+/g, " ");
    case "list_versions": return "최근 버전 10개";
    default: return "기록";
  }
}

/** 조회 결과에서 기능 id → 이름을 모은다(이름표와 근거 칸용). */
export function featureNames(results, names = new Map()) {
  for (const result of results) {
    const data = result?.data;
    if (!data || typeof data !== "object") continue;
    if (typeof data.feature_id === "string" && typeof data.feature === "string") names.set(data.feature_id, data.feature);
    for (const row of Array.isArray(data.features) ? data.features : []) {
      if (typeof row?.id === "string" && typeof row?.name === "string") names.set(row.id, row.name);
    }
    for (const row of Array.isArray(data.incidents) ? data.incidents : []) {
      if (typeof row?.feature_id === "string" && typeof row?.feature === "string") names.set(row.feature_id, row.feature);
    }
  }
  return names;
}

const squash = text => String(text ?? "").replace(/\s+/g, "").toLowerCase();
const lookupKey = ({ tool, args = {} }) => tool + JSON.stringify(Object.keys(args).sort().map(key => [key, args[key]]));

/**
 * T209: 첫 호출이 조회 요청 없이 unknown만 냈을 때 서버가 붙이는 기본 조회. AI 글로 만들지 않고 질문 범위와 받은 조회에서만 고른다.
 * 질문에 기능 이름이 있으면 그 기능의 get_feature_trend(7d)를 먼저 넣는다. 문제 대화면 그 문제의 get_incident·check_resolution,
 * 앱 대화면 list_incidents와 열린 문제마다 get_incident 하나를 넣는다. 이미 받은 조회는 빼고 MAX_EXTRA_LOOKUPS개까지만 돌려준다.
 * 다 받은 뒤라 빈 목록이면 조회 없이 다시 묻기만 한다.
 */
export function retryLookups({ question, incidentId, entries = [], names = new Map() }) {
  const asked = squash(question);
  const named = [...names.entries()].filter(([id, name]) => UUID.test(id) && squash(name).length >= 2 && asked.includes(squash(name)))
    .sort((a, b) => squash(b[1]).length - squash(a[1]).length)
    .map(([id]) => ({ tool: "get_feature_trend", args: { feature: id, range: "7d" } }));
  const scoped = [];
  if (incidentId) {
    scoped.push({ tool: "get_incident", args: { id: incidentId } }, { tool: "check_resolution", args: { id: incidentId } });
  } else {
    scoped.push({ tool: "list_incidents", args: {} });
    const list = entries.find(entry => entry.tool === "list_incidents" && entry.result?.status === 200)?.result.data?.incidents;
    for (const row of Array.isArray(list) ? list : []) {
      if (row?.status === "open" && typeof row.id === "string") scoped.push({ tool: "get_incident", args: { id: row.id } });
    }
  }
  const seen = new Set(entries.filter(entry => !entry.rejected).map(lookupKey));
  const out = [];
  for (const lookup of [...named, ...scoped]) {
    const check = checkLookup(lookup);
    if (!check.ok) continue;
    const key = lookupKey(check);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ tool: check.tool, args: check.args });
    if (out.length === MAX_EXTRA_LOOKUPS) break;
  }
  return out;
}
