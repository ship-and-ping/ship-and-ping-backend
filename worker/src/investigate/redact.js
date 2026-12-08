// T112 비밀값 가리기(docs/adr/2026-12-08-ai-agent-stage-a.md 4.1). 수집 정규식(ingest.rs PRIVATE·SHORT_KEY)과
// 같은 모양 + 코드용 모양. 가린 자리는 [가림:종류]이고 줄 수는 그대로 둔다(보고서 줄 번호가 원본과 맞게).
// 가리기 전 원문은 이 실행의 메모리에만 있다. 이 모듈은 아무것도 기록하지 않는다.
// 같은 모양 목록: worker/tests/secret-shapes.json(이 목록을 바꾸면 그 파일에 시험 값을 더한다).

const PRIVATE_KEY_BLOCK = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/g;
const PRIVATE_KEY_HEAD = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/;

// 리터럴 값이 비었거나 참조(${...})면 가리지 않는다. process.env.X·os.environ[...]은 리터럴이 아니라 맞지 않는다.
const SECRET_NAME = "[A-Za-z0-9_.$-]*(?:password|passwd|secret|token|api[_-]?key|private[_-]?key|client[_-]?secret)[A-Za-z0-9_]*";

const RULES = [
  ["주소", /\bhooks\.slack\.com\/services\/[A-Za-z0-9/_-]+/g],
  // DB 주소의 비밀번호 부분만. 사용자 이름·호스트는 원인 분석에 필요할 수 있어 남긴다.
  ["비밀번호", /\b((?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?):\/\/[^:/\s@'"`]*:)([^@\s/'"`]+)(?=@)/gi, 2],
  ["헤더", /\b((?:authorization|proxy-authorization|cookie|set-cookie)["']?\s*[:=]\s*["']?)([^\r\n"'`]+)/gi, 2],
  ["토큰", /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g],
  ["키", /\b(?:sp_pub_|sp_srv_|sb_secret_|sb_publishable_)[A-Za-z0-9_-]{6,}/g],
  ["토큰", /\beyJ[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]{4,}){0,2}/g],
  ["키", /\b(?:sk|pk|rk)_[A-Za-z0-9_]{16,}/g],
  ["키", /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
  ["토큰", /\b(?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}/g],
  ["키", /\bAIza[0-9A-Za-z_-]{35}/g],
  ["토큰", /\bxox[abprs]-[A-Za-z0-9-]{8,}/g],
  ["키", /\bsk-[A-Za-z0-9_-]{20,}/g],
  ["값", new RegExp(`(\\b${SECRET_NAME}["']?\\s*(?:=|:|=>|:=)\\s*)(["'\`])((?:(?!\\2)[^\\\\\\r\\n]|\\\\.)+)\\2`, "gi"), 3],
  ["이메일", /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g],
];

const mark = kind => `[가림:${kind}]`;

/** 개인 키 블록이 보이면 그 파일은 가리지 않고 통째로 뺀다(ADR 3.3). */
export const hasPrivateKey = text => PRIVATE_KEY_HEAD.test(text);

/** @returns {{ text: string, count: number }} */
export function redact(input) {
  let count = 0;
  let text = String(input ?? "").replace(PRIVATE_KEY_BLOCK, block => {
    count++;
    return mark("개인 키") + "\n".repeat((block.match(/\n/g) ?? []).length);
  });
  for (const [kind, pattern, group] of RULES) {
    text = text.replace(pattern, (...match) => {
      if (!group) {
        count++;
        return mark(kind);
      }
      const value = match[group];
      if (group === 3 && (!value.trim() || value.includes("${") || /^\[가림:/.test(value))) return match[0];
      if (/^\[가림:[^\]]*\]$/.test(value.trim())) return match[0];
      count++;
      if (group === 3) return match[1] + match[2] + mark(kind) + match[2];
      // 헤더 값처럼 줄 끝까지 가리는 모양도 줄바꿈은 건드리지 않는다(패턴이 \r\n을 넘지 않는다).
      return match[1] + mark(kind);
    });
  }
  return { text, count };
}
