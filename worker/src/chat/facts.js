// V2-T14 서버가 대신 계산해 주는 값. 모델이 UTC에 9시간을 더하거나 배포와 문제의 앞뒤, 두 버전이 같은지를 스스로 견주다 틀렸다.
// 셋 다 답이 하나뿐인 계산이라 서버가 한다. 조회 원본은 바꾸지 않는다. 가리기(maskRow)가 끝난 사본에만 적용하므로 가리는 범위가
// 달라지지 않는다. 더하는 칸의 글은 아래 정해진 문장뿐이라 기록 속 글이 들어가지 않는다.
const KST = 9 * 3600_000;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/;

/** 시간대가 붙은 시각 글을 한국 시간 글로. 낮 12시는 오후 12시, 밤 12시는 오전 0시다. 시각이 아니면 null. */
export function koreanTime(value, { day = false } = {}) {
  if (typeof value !== "string" || !INSTANT.test(value)) return null;
  const at = new Date(Date.parse(value) + KST);
  if (!Number.isFinite(at.getTime())) return null;
  const date = `${at.getUTCFullYear()}년 ${at.getUTCMonth() + 1}월 ${at.getUTCDate()}일`;
  if (day) return date;
  const hour = at.getUTCHours(), minute = at.getUTCMinutes();
  return `${date} ${hour < 12 ? "오전" : "오후"} ${hour > 12 ? hour - 12 : hour}시${minute ? ` ${minute}분` : ""}`;
}

/** 줄 속 시각을 모두 한국 시간으로 바꾼 사본. 7일·30일 추세의 bucket은 하루를 뜻하므로 날짜만 쓴다. */
export function koreanRow(tool, args, row) {
  const daily = tool === "get_feature_trend" && args?.range !== "24h";
  const walk = (value, key) => {
    if (typeof value === "string") return koreanTime(value, { day: daily && key === "bucket" }) ?? value;
    if (Array.isArray(value)) return value.map(item => walk(item, key));
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, inner]) => [name, walk(inner, name)]));
    return value;
  };
  return walk(row, null);
}

export const DEPLOY_ORDER = Object.freeze({ before: "가장 최근 배포보다 먼저 시작됨", after: "가장 최근 배포 뒤에 시작됨" });
export const FIX_VERSION = Object.freeze({ same: "새 버전 없이 풀림. 열린 버전과 해결된 버전이 같음", changed: "열린 버전과 다른 버전에서 풀림" });

const ms = value => (typeof value === "string" ? Date.parse(value) : NaN);

/** 받은 버전 목록에서 가장 늦게 처음 보인 시각. 버전이 둘 이상이어야 배포로 본다. 없으면 null. */
function latestDeploy(entries) {
  const list = entries.find(entry => entry.tool === "list_versions" && !entry.rejected && entry.result?.status === 200)?.result.data?.versions;
  const times = (Array.isArray(list) ? list : []).map(item => ms(item?.first_seen)).filter(Number.isFinite);
  return times.length > 1 ? Math.max(...times) : null;
}

/** 문제 줄 하나에 서버가 더하는 칸. 견줄 값이 없으면 그 칸은 없다. */
export function factsFor(tool, row, entries) {
  const facts = {};
  if (!row || typeof row !== "object" || !["list_incidents", "get_incident"].includes(tool)) return facts;
  const opened = ms(row.opened ?? row.opened_at), deploy = latestDeploy(entries);
  if (Number.isFinite(opened) && deploy !== null) facts.deploy_order = opened < deploy ? DEPLOY_ORDER.before : DEPLOY_ORDER.after;
  if (row.status === "resolved" && typeof row.opened_version === "string" && typeof row.resolved_version === "string"
    && row.opened_version && row.resolved_version) {
    facts.fix_version = row.opened_version === row.resolved_version ? FIX_VERSION.same : FIX_VERSION.changed;
  }
  return facts;
}

const NEGATED = /않|아니|아닌|아닙|없|못|전부터|관계|무관/;
const BY_UPDATE = /(?:업데이트|배포|새\s*버전|다른\s*버전|버전이?\s*바뀌)[^.]*(?:해결|고쳐|고쳤|고친|풀렸|풀린|회복|복구)/;
const NO_UPDATE = /(?:같은|동일한)\s*버전|(?:업데이트|배포|새\s*버전)\s*없이/;
const STARTED_AFTER = /(?:배포|새\s*버전)[^.]{0,12}(?:뒤|후|이후|하고)[^.]*(?:시작|생겼|생긴|발생|망가|나빠|느려|실패|열렸|열린)/;
const STARTED_BEFORE = /(?:배포|새\s*버전)[^.]{0,8}(?:보다\s*(?:먼저|앞)|\s전|전부터|이전)/;

/** 서버가 더한 칸을 인용한 문장이 그 칸과 반대로 말하지 않는가. values는 인용한 칸 값 목록이다. */
export function factsClaimOk(text, values) {
  const negated = NEGATED.test(text);
  return values.every(value => {
    if (value === FIX_VERSION.same) return negated || !BY_UPDATE.test(text);
    if (value === FIX_VERSION.changed) return !NO_UPDATE.test(text);
    if (value === DEPLOY_ORDER.before) return negated || !STARTED_AFTER.test(text);
    if (value === DEPLOY_ORDER.after) return !STARTED_BEFORE.test(text);
    return true;
  });
}
