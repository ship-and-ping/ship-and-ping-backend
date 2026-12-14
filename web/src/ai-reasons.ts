/*
 * AI 조사의 이유 코드(ai_jobs.reason, files[].excluded, files[].reason)를 쉬운 한국어로 바꾼다.
 * 코드 이름은 T111 마이그레이션(ai_end_job·fail_ai_job)과 T112 Worker(investigate/index.js·select.js)를 따른다.
 * 모르는 코드는 코드 그대로 보여 주지 않고 뭉뚱그린 문장을 쓴다.
 */

const githubAccess = "GitHub 접근을 확인하지 못해 조사하지 않았어요. 앱 설정에서 다시 연결해 주세요.";
const dailyCap = "오늘 AI 조사 한도를 다 써서 이 문제는 조사하지 않았어요. 내일 다시 조사할 수 있어요.";

/** 조사가 끝나지 못한 이유(ai_jobs.reason, 활동 기록 job_failed의 detail.reason). */
export const jobReasons: Record<string, string> = {
  bad_response: "AI 응답 형식이 맞지 않아 보고서를 만들지 못했어요.",
  timeout: "AI 응답이 늦어 기다리지 못했어요.",
  rate_limited: "AI 서비스가 바빠 이번 조사는 건너뛰었어요.",
  blocked: "AI 서비스가 이 내용의 답을 거절했어요.",
  ai_http: "AI 서비스가 오류를 돌려줘 보고서를 만들지 못했어요.",
  ai_unavailable: "AI 서비스에 연결하지 못해 보고서를 만들지 못했어요.",
  payload_mismatch: "보낼 내용이 저장한 것과 달라 AI에게 보내지 않았어요.",
  payload_missing: "보낼 내용을 찾지 못해 AI에게 보내지 않았어요.",
  attempts: "여러 번 시도했지만 조사를 마치지 못했어요.",
  github_auth: githubAccess,
  github_forbidden: githubAccess,
  github_config: githubAccess,
  repo_mismatch: "연결한 레포를 확인하지 못해 조사하지 않았어요. 앱 설정에서 레포를 다시 골라 주세요.",
  repo_changed: "연결한 레포가 바뀌어 이 문제는 조사하지 않았어요.",
  uninstalled: "GitHub에서 앱 설치가 지워져 조사하지 않았어요.",
  suspended: "GitHub에서 설치가 일시 중지돼 조사하지 않았어요.",
  disabled: "AI 조사를 꺼 둬서 조사하지 않았어요.",
  unlinked: "레포 연결을 끊어 조사를 멈췄어요.",
  not_allowed: "시험 기간이라 이 레포는 조사할 수 없어요. 지금은 쉽앤핑 팀의 레포만 조사해요.",
  trial_limit: "무료 체험 3회를 다 썼어요. 이 문제는 AI가 조사하지 않았어요.",
  owner_daily_cap: dailyCap,
  daily_cap: dailyCap,
  stale: "조사가 오래 시작되지 않아 건너뛰었어요.",
  // T131: 묶인 문제가 모두 닫혀 AI를 부르기 전에 멈췄다. 이때는 늘 체험을 돌려준다(ai_end_job skipped, 호출 전).
  closed: "문제가 닫혀 AI 조사를 멈췄어요. 무료 체험 횟수는 쓰지 않았어요.",
};

/**
 * 같은 원인으로 묶인 문제의 안내(T131, ai_report.group_incidents). 이 문제가 기준이 아니면 어느 기능의 문제를 기준으로
 * 조사했는지, 기준이면 함께 묶인 문제 수를 알린다. 묶이지 않은 문제는 빈 문자열.
 */
export function groupNote(incident: string, group: string[] | undefined, leadFeature: string | null | undefined,
  working = false): string {
  if (!group || group.length < 2 || !group.includes(incident)) return "";
  if (group[0] !== incident) {
    // 조사 중이면 지금 시제로 쓴다(T131 검수 nit: 조사 중·실패에도 묶임 안내를 보인다).
    return (leadFeature ? `다른 문제(${leadFeature} 기능)` : "같은 때 열린 다른 문제") +
      (working ? "를 기준으로 조사하고 있어요. 같은 버전에서 5분 안에 함께 느려져 같은 원인으로 보고 한 번만 조사해요."
        : "를 기준으로 조사했어요. 같은 버전에서 5분 안에 함께 느려져 같은 원인으로 보고 한 번만 조사했어요.");
  }
  return `같은 버전에서 5분 안에 함께 느려진 다른 문제 ${group.length - 1}개도 이 조사로 함께 봐요.`;
}
export const jobReasonFallback = "AI 조사를 마치지 못했어요.";
export const jobReason = (code: string | null | undefined) => (code && jobReasons[code]) || jobReasonFallback;

/** 읽었지만 보내지 않은 파일의 이유(files[].excluded). */
const excludedReasons: Record<string, string> = {
  forbidden: "비밀값이 들어 있을 수 있는 파일이라 읽지 않았어요",
  private_key: "개인 키가 들어 있어 보내지 않았어요",
  too_large: "파일이 너무 커서 보내지 않았어요",
  not_found: "레포에서 파일을 찾지 못했어요",
  unreadable: "파일을 읽지 못했어요",
  binary: "글자 파일이 아니라 보내지 않았어요",
  total_limit: "보낼 수 있는 양을 넘어 보내지 않았어요",
  // T112 Worker는 링크·하위 모듈·다른 경로로 풀린 파일을 읽지 않는다(index.js fileContent).
  symlink: "바로가기 파일이라 보내지 않았어요",
};
export const excludedReason = (code: string) => excludedReasons[code] ?? "보내지 않았어요";

/** 수집 한계(files[].note). T112 Worker가 다 모으지 못했을 때 남긴다(ADR 3.2·3.3, 2.2). */
const collectionNotes: Record<string, string> = {
  compare_too_large: "배포 사이에 바뀐 파일이 너무 많아 바뀐 파일 목록은 쓰지 못했어요. 오류에 나온 이름으로만 파일을 골랐어요.",
  time_limit: "정해진 시간 안에 다 읽지 못해 그때까지 읽은 파일만 보냈어요.",
};
export const collectionNote = (code: string) => collectionNotes[code] ?? "일부 파일은 다 살펴보지 못했어요.";

/** 파일을 고른 이유(files[].reason: compare, search, compare+search). */
const pickedReasons: Record<string, string> = { compare: "배포 때 바뀐 파일", search: "오류와 같은 이름이 나온 파일" };
export function pickedReason(code: string): string {
  const parts = code.split("+").map(part => pickedReasons[part]).filter(Boolean);
  return parts.length ? parts.join("이자 ") + "이라 골랐어요" : "";
}
