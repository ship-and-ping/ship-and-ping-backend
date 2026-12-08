// T112 비밀값 가리기(docs/adr/2026-12-08-ai-agent-stage-a.md 4.1). 수집 정규식(ingest.rs PRIVATE·SHORT_KEY)과
// 같은 모양 + 코드용 모양. 가린 자리는 [가림:종류]이고 줄 수는 그대로 둔다(보고서 줄 번호가 원본과 맞게).
// 가리기 전 원문은 이 실행의 메모리에만 있다. 이 모듈은 아무것도 기록하지 않는다.
// 같은 모양 목록: worker/tests/secret-shapes.json(이 목록을 바꾸면 그 파일에 시험 값을 더한다).

const PRIVATE_KEY_BLOCK = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/g;
const PRIVATE_KEY_HEAD = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/;

// CPU(T112 수정1): 무료 등급은 실행당 CPU 10ms다. 정규식이 긴 한 줄에서 제곱 시간이 되지 않게
// ① 한 줄이 MAX_LINE자를 넘으면 그 줄 전체를 [가림:긴 줄]로 바꾸고(내장 base64·생성 JSON은 원인 분석에 쓸모가 없다),
// ② 글자 덩어리 중간에서 다시 시작할 수 있던 규칙(이름=값, 이메일)은 덩어리 첫 글자에서만 시작하게 했다(뒤돌아보기).
// 그래서 정규식마다 시작 위치 하나가 그 덩어리만 한 번 훑는다(선형). 최악 입력 시험: investigate.test.mjs "worst-case".
export const MAX_LINE = 2000;

// 비밀 이름: 키 덩어리(영문·숫자·_ . $ -)의 끝부분이 아래 단어 + [A-Za-z0-9_]*이면 비밀 이름이다.
// 키 덩어리를 먼저 통째로 잡고(정규식) 이름인지는 isSecretName이 한 번 훑어 본다(같은 줄에서 여러 번 시작하지 않게).
// 예: dbPassword, API_KEY, spring.datasource.password, client-secret은 비밀 이름이고 token-type, check_password(는 아니다.
const SECRET_WORDS = /password|passwd|secret|token|api[_-]?key|private[_-]?key|client[_-]?secret/g;
const LONGEST_WORD = "client_secret".length;
const TAIL_CHAR = /[A-Za-z0-9_]/;
export function isSecretName(key) {
  const lower = key.toLowerCase();
  let tail = lower.length; // 끝의 [A-Za-z0-9_] 꼬리가 시작하는 곳
  while (tail > 0 && TAIL_CHAR.test(lower[tail - 1])) tail--;
  const from = Math.max(0, tail - LONGEST_WORD);
  for (const match of lower.slice(from).matchAll(SECRET_WORDS)) {
    if (from + match.index + match[0].length >= tail) return true; // 단어 뒤가 꼬리 글자뿐
  }
  return false;
}
// 키 덩어리. 덩어리 첫 글자에서만 시작한다(중간에서 다시 시작하지 않게).
const KEY = "(?<![A-Za-z0-9_.$-])([A-Za-z0-9_.$-]+)";

// 따옴표 없는 설정 값(T112 수정1, T115): YAML·properties·.env·docker-compose처럼 줄이 "키 = 값" / "키: 값"으로 시작할 때.
// 줄 처음(공백, export, YAML 목록의 "- ")에서만 시작하고 값은 줄 끝까지 전부다(공백·#·따옴표 포함).
// 애매하면 가린다(T115): 비밀 키의 값은 # 뒤도 값의 일부로 보고, 공백이 든 값도 줄 끝까지 가린다.
// 남기는 것은 값 전체가 아래 코드 모양일 때뿐이다(isCodeValue). 줄바꿈(\r 포함)은 건드리지 않는다.
const UNQUOTED = /^([ \t]*(?:export[ \t]+)?(?:-[ \t]+)?["']?)([A-Za-z0-9_.$-]+)(["']?[ \t]*(?:=|:)[ \t]*)(\S(?:[^\r\n]*\S)?)/gm;
// 코드 모양(값 전체가 맞아야 한다. 끝의 , ; 하나와 공백 뒤 # 주석은 떼고 본다).
const NAME = "[A-Za-z_$][\\w$]*";
const PATH = `${NAME}(?:\\.${NAME})*`;
const ENV_NAME = "[A-Z_][A-Z0-9_]*";
const KEEP_LITERAL = /^(?:true|false|null|none|nil|undefined|~|\|-?|>-?|""|''|\[\]|\{\})$/i;
const DOTTED_NAME = new RegExp(`^${NAME}(?:\\.${NAME})+$`);
// 호출: 식별자(점 이름) 뒤 ( … ). 인자에 따옴표 문자열은 첫 인자의 환경 변수 이름("DB_PASSWORD")만 허용한다
// (os.getenv("X", "기본값")의 기본값은 비밀일 수 있다). 괄호는 한 단계만.
const CALL = new RegExp(`^${PATH}\\((?:(?:"${ENV_NAME}"|'${ENV_NAME}')(?:[ \\t]*,[^()"'\`]*)?|[^()"'\`]*)\\)$`);
// 환경 변수 참조: os.environ["X"]·process.env.X(점 이름)·${VAR}·${a.b}(기본값 :- 은 비밀일 수 있어 가린다)·$VAR(대문자).
const SUBSCRIPT = new RegExp(`^${PATH}\\[(?:"${ENV_NAME}"|'${ENV_NAME}')\\]$`);
const REFERENCE = new RegExp(`^(?:\\$\\{[A-Za-z_][\\w.]*\\}|\\$${ENV_NAME})$`);
const MASK_ONLY = /^(["'`]?)\[가림:[^\]]*\]\1$/;
function isCodeValue(key, raw) {
  // 뒤돌아보기: 공백 덩어리의 첫 글자에서만 시작한다(긴 공백 줄에서 제곱 시간이 되지 않게).
  const value = raw.replace(/(?<![ \t])[ \t]+#.*$/, "").replace(/[,;]$/, "");
  return value === key || KEEP_LITERAL.test(value) || DOTTED_NAME.test(value) || CALL.test(value)
    || SUBSCRIPT.test(value) || REFERENCE.test(value) || MASK_ONLY.test(value);
}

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
  ["이메일", /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g],
];

// 따옴표 값: 키 → 구분자 → 따옴표 문자열. 값이 비었거나 참조(${...})면 가리지 않는다.
// process.env.X·os.environ[...]은 리터럴이 아니라 맞지 않는다. 구분자 공백은 줄을 넘지 않는다([ \t]).
const QUOTED = new RegExp(`${KEY}(["']?[ \\t]*(?:=>|:=|=|:)[ \\t]*)(["'\`])((?:(?!\\3)[^\\\\\\r\\n]|\\\\.)+)\\3`, "g");

const mark = kind => `[가림:${kind}]`;

/** 개인 키 블록이 보이면 그 파일은 가리지 않고 통째로 뺀다(ADR 3.3). */
export const hasPrivateKey = text => PRIVATE_KEY_HEAD.test(text);

/** @returns {{ text: string, count: number }} */
export function redact(input) {
  let count = 0;
  let text = String(input ?? "");
  // 긴 줄은 정규식에 넣기 전에 통째로 바꾼다(줄 수는 그대로). split·map은 선형이다.
  if (text.length > MAX_LINE) {
    text = text.split("\n").map(line => {
      if (line.length <= MAX_LINE) return line;
      count++;
      return mark("긴 줄");
    }).join("\n");
  }
  text = text.replace(PRIVATE_KEY_BLOCK, block => {
    count++;
    return mark("개인 키") + "\n".repeat((block.match(/\n/g) ?? []).length);
  });
  for (const [kind, pattern, group] of RULES) {
    text = text.replace(pattern, (...match) => {
      if (!group) {
        count++;
        return mark(kind);
      }
      if (/^\[가림:[^\]]*\]$/.test(match[group].trim())) return match[0];
      count++;
      // 헤더 값처럼 줄 끝까지 가리는 모양도 줄바꿈은 건드리지 않는다(패턴이 \r\n을 넘지 않는다).
      return match[1] + mark(kind);
    });
  }
  // 이름 = "값": 이미 가린 값, 빈 값, 참조(${...})는 남긴다.
  text = text.replace(QUOTED, (all, key, separator, quote, value) => {
    if (!isSecretName(key) || !value.trim() || value.includes("${") || value.startsWith("[가림:")) return all;
    count++;
    return key + separator + quote + mark("값") + quote;
  });
  // 이름: 값(따옴표 없음, 설정 파일 모양의 한 줄).
  text = text.replace(UNQUOTED, (all, head, key, separator, value) => {
    if (!isSecretName(key) || isCodeValue(key, value)) return all;
    count++;
    return head + key + separator + mark("값");
  });
  return { text, count };
}
