// T162 규칙 기반 채점(docs/ai-eval.md 3절). 보고서 하나와 시나리오 정답(answer.json)을 맞대 세 상태 중 하나를 준다.
// - 맞음(hit): 원인 종류(category와 종류 키워드)와 원인 자리(파일·함수)가 모두 맞고, 틀린 답 표시가 없다.
// - 부분(partial): 둘 중 하나만 맞거나, 둘 다 맞았지만 틀린 답 표시(red_flags)가 함께 나왔다.
// - 틀림·못 찾음(miss): 둘 다 틀렸거나 보고서가 없다(조사 실패).
// 글자 비교는 대소문자를 가리지 않는 부분 문자열이다. 부정문("코드 회귀가 아니라")도 맞은 것으로 세므로
// red_flags에는 부정문으로 잘 쓰이지 않는 말을 넣는다.

export const STATUS = Object.freeze({ hit: "hit", partial: "partial", miss: "miss" });
export const STATUS_LABEL = Object.freeze({ hit: "맞음", partial: "부분", miss: "틀림·못 찾음" });

const list = value => (Array.isArray(value) ? value : []);
const lower = value => String(value ?? "").toLowerCase();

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
  let locationOk = null;
  let fileOk = null, symbolOk = null;
  if (files.length) {
    fileOk = list(report.evidence).some(item => files.includes(item?.file)) || files.some(has);
    const symbols = list(answer.cause_symbols);
    symbolOk = symbols.length === 0 || symbols.some(has);
    locationOk = fileOk && symbolOk;
  }
  const redFlags = list(answer.red_flags).filter(has);

  const placeOk = locationOk !== false; // 자리가 없는 시나리오(앱 멈춤)는 종류만 본다
  const status = kindOk && placeOk && !redFlags.length ? STATUS.hit
    : (kindOk || locationOk === true) ? STATUS.partial : STATUS.miss;
  const why = [
    categoryOk ? null : `분류 ${report.category} (정답 ${answer.category})`,
    missingGroups.length ? "종류 키워드 없음: " + missingGroups.map(group => list(group).join("|")).join(", ") : null,
    fileOk === false ? "원인 파일 언급 없음: " + files.join("|") : null,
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
