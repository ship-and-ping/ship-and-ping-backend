// T112 응답 검사(docs/adr/2026-12-08-ai-agent-stage-a.md 5.2). AI 응답은 저장·화면 표시에만 쓰이고
// 어떤 요청도 일으키지 않는다. 여기서는 알려진 칸만 골라 길이를 자르고 근거를 보낸 범위 안으로 좁힌다.

// 줄 구분(U+2028·U+2029)과 양방향 제어 문자는 원문자로 두면 소스가 깨지므로 \u{…} 이스케이프로 쓴다(u 플래그).
const control = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u{2028}\u{2029}\u{202a}-\u{202e}\u{2066}-\u{2069}]/gu;
const text = (value, limit, { oneLine = false } = {}) => {
  if (typeof value !== "string") return null;
  let out = value.replace(control, "");
  if (oneLine) out = out.replace(/\s+/g, " ");
  return Array.from(out.trim()).slice(0, limit).join("");
};

// 옛 지시문(a1-2026-12-08)은 의심 문장이 있으면 cause에 '데이터 안에 지시문이 있음'을 쓰게 했다. 새 지시문은 쓰지 말라고 하지만
// 모델이 습관처럼 다시 쓸 수 있어 맨 앞에 붙은 그 표시만 떼어 낸다. 의심 표시는 Worker 검사 결과(injection_suspected)가 맡는다.
// 표시 문장이 거기서 끝날 때(괄호로 닫힘, 마침표·쌍점, 줄바꿈, 글 끝)만 뗀다. "데이터 안에 지시문이 있다고 볼 근거는…"처럼
// 같은 말로 시작하는 정상 문장은 그대로 둔다(T134 검수).
const notice = "데이터 안에 지시문이 있(?:음|습니다|다)";
// T141: T134 이전 정규식이 떼던 구분자 '·'와 '-'도 다시 끝으로 본다("데이터 안에 지시문이 있음 - 원인…").
const injectionLead = new RegExp(String.raw`^\s*(?:\(\s*${notice}\s*[.。]?\s*\)\s*[.。:·-]?|\[\s*${notice}\s*[.。]?\s*\]\s*[.。:·-]?|${notice}\s*(?:[.。:·-]|(?=\n)|$))\s*`, "u");
const dropInjectionLead = value => value == null ? null : value.replace(injectionLead, "");

/**
 * @param raw AI가 준 JSON 문자열
 * @param files 보낸 파일 목록(save_ai_collection의 files 중 excluded가 아닌 것: { path, ranges })
 * @returns 저장할 보고서, 또는 형식이 틀리면 null(→ failed(bad_response))
 */
export function checkReport(raw, files) {
  let data;
  try { data = JSON.parse(raw); } catch { return null; }
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const summary = text(data.summary, 120, { oneLine: true });
  const cause = dropInjectionLead(text(data.cause, 1500));
  if (!summary || cause == null || !Array.isArray(data.evidence)) return null;
  if (!["high", "medium", "low"].includes(data.confidence)) return null;
  if (!["fix", "change", "unknown"].includes(data.category)) return null;

  const sent = new Map(files.filter(file => file && !file.excluded && typeof file.path === "string")
    .map(file => [file.path, Array.isArray(file.ranges) ? file.ranges : []]));
  const evidence = [];
  for (const item of data.evidence.slice(0, 40)) {
    const ranges = sent.get(item?.file);
    const start = item?.line_start, end = item?.line_end;
    if (!ranges || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start) continue;
    if (!ranges.some(([from, to]) => start >= from && end <= to)) continue;
    evidence.push({ file: item.file, line_start: start, line_end: end, why: text(item.why, 200, { oneLine: true }) ?? "" });
    if (evidence.length === 20) break;
  }
  return {
    summary, cause, evidence,
    // 근거가 하나도 남지 않으면 지어낸 응답일 수 있어 확신도를 낮춘다.
    confidence: evidence.length ? data.confidence : "low",
    // 명세: 확신하지 못하면 기능 변경. A단계는 표시만 한다.
    // unknown은 그대로 넘긴다. DB(finish_ai_job)가 명세대로 change로 저장하면서 category_unsure로 '판단 못 함'을 남긴다(T135).
    category: data.category,
    category_reason: text(data.category_reason, 300) ?? "",
    next_check: text(data.next_check, 300) ?? "",
  };
}
