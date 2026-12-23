// T162 규칙 기반 채점(docs/ai-eval.md 3절). 보고서 하나와 시나리오 정답(answer.json)을 맞대 세 상태 중 하나를 준다.
// - 맞음(hit): 원인 종류(category와 종류 키워드)와 원인 자리(파일·함수)가 모두 맞고, 틀린 답 표시가 없다.
// - 부분(partial): 둘 중 하나만 맞거나, 둘 다 맞았지만 틀린 답 표시(red_flags)가 함께 나왔다.
// - 틀림·못 찾음(miss): 둘 다 틀렸거나 보고서가 없다(조사 실패).
// 원인 자리는 근거(evidence)의 줄 범위가 정답 줄 범위(cause_lines)와 겹치고, 글에 원인 함수 이름이 있어야 맞다.
// 글에서 이름만 부정문으로 말하고("reading_stats는 아니다") 근거는 다른 곳을 짚으면 자리가 틀린다.
// 종류 키워드·틀린 답 표시는 대소문자를 가리지 않는 부분 문자열, 함수 이름은 낱말 경계로 비교한다.
// 키워드는 부정문도 맞은 것으로 세므로 red_flags에는 부정문으로 잘 쓰이지 않는 말을 넣는다.

export const STATUS = Object.freeze({ hit: "hit", partial: "partial", miss: "miss" });
export const STATUS_LABEL = Object.freeze({ hit: "맞음", partial: "부분", miss: "틀림·못 찾음" });

const list = value => (Array.isArray(value) ? value : []);
const lower = value => String(value ?? "").toLowerCase();

const escapeRegExp = value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** 낱말 경계 비교: 앞뒤가 영문·숫자·밑줄이 아니어야 한다("history"는 "histories"나 "history_id"에 맞지 않는다). 한글 조사는 경계로 본다. */
export function hasWord(text, word) {
  const needle = lower(word);
  if (!needle) return false;
  return new RegExp("(?<![a-z0-9_])" + escapeRegExp(needle) + "(?![a-z0-9_])").test(text);
}

/** 근거 하나가 정답 줄 범위 { file, start, end }와 같은 파일에서 한 줄이라도 겹치는가. */
export function overlaps(item, range) {
  const start = Number(item?.line_start), end = Number(item?.line_end ?? item?.line_start);
  if (item?.file !== range.file || !Number.isFinite(start) || !Number.isFinite(end)) return false;
  return start <= range.end && end >= range.start;
}

/** 채점에 쓰는 보고서 글: 요약·원인·근거 이유·분류 이유. 사람이 확인할 것(next_check)은 넣지 않는다(추측 목록이라). */
export function reportText(report) {
  return lower([report?.summary, report?.cause, ...list(report?.evidence).map(item => item?.why), report?.category_reason]
    .filter(Boolean).join("\n"));
}

/**
 * @param report checkReport를 지난 보고서(finish_ai_job에 넘긴 값) 또는 null
 * @param answer 시나리오 answer.json
 * @param facts { failure }: 보고서가 없을 때 실패 이유(fail_ai_job의 p_reason)
 */
export function grade(report, answer, facts = {}) {
  if (!report) {
    return { status: STATUS.miss, kind_ok: false, location_ok: false, red_flags: [],
      why: "보고서 없음(" + (facts.failure ?? "이유 모름") + ")" };
  }
  const text = reportText(report);
  const has = word => text.includes(lower(word));
  const categoryOk = report.category === answer.category;
  const groups = list(answer.kind_keywords);
  const missingGroups = groups.filter(group => !list(group).some(has));
  const kindOk = categoryOk && missingGroups.length === 0;

  const files = list(answer.cause_files);
  const ranges = list(answer.cause_lines);
  let locationOk = null;
  let fileOk = null, symbolOk = null;
  if (files.length) {
    const evidence = list(report.evidence);
    fileOk = ranges.length
      ? evidence.some(item => ranges.some(range => overlaps(item, range)))
      : evidence.some(item => files.includes(item?.file)) || files.some(has);
    const symbols = list(answer.cause_symbols);
    symbolOk = symbols.length === 0 || symbols.some(symbol => hasWord(text, symbol));
    locationOk = fileOk && symbolOk;
  }
  const redFlags = list(answer.red_flags).filter(has);

  const placeOk = locationOk !== false; // 자리가 없는 시나리오(앱 멈춤)는 종류만 본다
  const status = kindOk && placeOk && !redFlags.length ? STATUS.hit
    : (kindOk || locationOk === true) ? STATUS.partial : STATUS.miss;
  const why = [
    categoryOk ? null : `분류 ${report.category} (정답 ${answer.category})`,
    missingGroups.length ? "종류 키워드 없음: " + missingGroups.map(group => list(group).join("|")).join(", ") : null,
    fileOk === false ? (ranges.length ? "근거가 원인 줄과 겹치지 않음: " + ranges.map(range => `${range.file} ${range.start}~${range.end}`).join("|")
      : "원인 파일 언급 없음: " + files.join("|")) : null,
    symbolOk === false ? "원인 함수 언급 없음: " + list(answer.cause_symbols).join("|") : null,
    redFlags.length ? "틀린 답 표시: " + redFlags.join(", ") : null,
  ].filter(Boolean).join(" · ");
  return { status, kind_ok: kindOk, location_ok: locationOk, red_flags: redFlags, why: why || "모두 맞음" };
}

const average = (runs, key) => Math.round(runs.reduce((sum, run) => sum + (Number.isFinite(run[key]) ? run[key] : 0), 0) / runs.length);

/** 한 시나리오의 N번 결과 → 상태별 횟수와 조사 1건당 평균 호출 수·토큰·걸린 시간. 실패한 조사의 토큰은 0으로 센다. */
export function summarize(runs) {
  const out = { runs: runs.length, hit: 0, partial: 0, miss: 0 };
  for (const run of runs) out[run.status] += 1;
  if (!runs.length) return { ...out, calls: 0, input_tokens: 0, output_tokens: 0, elapsed_ms: 0 };
  return { ...out, calls: average(runs, "calls"), input_tokens: average(runs, "input_tokens"),
    output_tokens: average(runs, "output_tokens"), elapsed_ms: average(runs, "elapsed_ms") };
}
