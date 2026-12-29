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

// 비밀 이름: 키 덩어리(영문·한글·숫자·_ . $ -)의 끝부분이 아래 단어 + [A-Za-z0-9_]*이면 비밀 이름이다.
// 키 덩어리를 먼저 통째로 잡고(정규식) 이름인지는 isSecretName이 한 번 훑어 본다(같은 줄에서 여러 번 시작하지 않게).
// 예: dbPassword, API_KEY, spring.datasource.password, client-secret은 비밀 이름이고 token-type, check_password(는 아니다.
// V2-T1: 한글 이름도 같은 범위로 본다. 키 덩어리에 한글 음절(가-힣)을 넣고 한글 단어를 더했다. 꼬리 글자는 그대로
// [A-Za-z0-9_]라 한글 단어는 덩어리 끝에 있어야 한다(DB비밀번호, 비밀번호_2는 비밀 이름이고 비밀번호를, 토큰이, 암호화는 아니다).
// 띄어 쓴 이름(API 키, 비밀 키)은 영문 api key처럼 덩어리가 둘로 나뉘어 보지 않는다.
// V2-T3: 한글 단어 바로 뒤의 값·문 한 글자는 꼬리로 받는다(토큰값, 비밀번호값, 암호문은 tokenValue처럼 비밀 이름이다).
// 영문 Value·Text에 해당하는 두 글자만 받는다. 아무 한글이나 받으면 조사(토큰값이)와 다른 낱말(암호화)도 이름이 된다.
const KOREAN_WORDS = "비밀번호|패스워드|암호|토큰|시크릿|비밀키|개인키|인증키|api[_-]?키";
const SECRET_WORDS = new RegExp(`password|passwd|secret|token|api[_-]?key|private[_-]?key|client[_-]?secret|${KOREAN_WORDS}`, "g");
const LONGEST_WORD = "client_secret".length;
const TAIL_CHAR = /[A-Za-z0-9_]/;
const KOREAN_TAIL = /[값문]/;
const HANGUL = /[가-힣]/;
export function isSecretName(key) {
  const lower = key.toLowerCase();
  let tail = lower.length; // 끝의 [A-Za-z0-9_] 꼬리가 시작하는 곳
  while (tail > 0 && TAIL_CHAR.test(lower[tail - 1])) tail--;
  // 꼬리 앞의 값·문 한 글자. 한글 단어가 바로 그 앞에서 끝날 때만 꼬리로 본다.
  const koreanTail = tail > 0 && KOREAN_TAIL.test(lower[tail - 1]) ? tail - 1 : -1;
  const from = Math.max(0, (koreanTail < 0 ? tail : koreanTail) - LONGEST_WORD);
  for (const match of lower.slice(from).matchAll(SECRET_WORDS)) {
    const end = from + match.index + match[0].length;
    if (end >= tail) return true; // 단어 뒤가 꼬리 글자뿐
    if (end === koreanTail && HANGUL.test(match[0][match[0].length - 1])) return true; // 한글 단어 + 값·문 + 꼬리 글자
  }
  return false;
}
// 키 덩어리 글자. chat/prompt.js가 같은 글자로 짝 머리를 뗀다(KEY_CHARS).
export const KEY_CHARS = "A-Za-z0-9_.$\\-가-힣";
// 키 덩어리. 덩어리 첫 글자에서만 시작한다(중간에서 다시 시작하지 않게).
const KEY = `(?<![${KEY_CHARS}])([${KEY_CHARS}]+)`;

// 비밀 이름 키의 값(T112 수정1, T115, T115 수정1): 기본으로 줄 끝까지 가리고, 값 전체가 아래 KEEP_VALUE일 때만 남긴다.
// 예외를 하나씩 늘리던 방식(점 이름·호출·$VAR·키와 같은 이름 …)은 비밀 값이 그 모양을 띠면 그대로 샜다(T115 수정1).
// 남기는 것: process.env.NAME·process.env["NAME"]·os.environ["NAME"]·os.environ.get("NAME")·os.getenv("NAME")·
// System.getenv("NAME")·ENV["NAME"]·${NAME}(NAME은 대문자·숫자·_, 기본값 없음), 빈 값, null·None·undefined.
// 끝의 , ; 하나는 떼고 본다. 뒤에 주석이 붙으면 가린다(주석에 값이 들어 있을 수 있다).
const ENV_NAME = "[A-Z_][A-Z0-9_]*";
const ENV_ARG = `(?:"${ENV_NAME}"|'${ENV_NAME}')`;
const KEEP_VALUE = new RegExp(`^(?:|null|NULL|Null|None|undefined|process\\.env\\.${ENV_NAME}|process\\.env\\[${ENV_ARG}\\]`
  + `|os\\.environ\\[${ENV_ARG}\\]|os\\.environ\\.get\\(${ENV_ARG}\\)|os\\.getenv\\(${ENV_ARG}\\)|System\\.getenv\\(${ENV_ARG}\\)`
  + `|ENV\\[${ENV_ARG}\\]|\\$\\{${ENV_NAME}\\}|(["'\`])(?:[ \\t]*|\\$\\{${ENV_NAME}\\})\\1)$`);
const EXACT_REFERENCE = new RegExp(`^\\$\\{${ENV_NAME}\\}$`);
// 이미 가린 자리(앞 규칙·따옴표 값). 값 전체가 이것이면 남기고, 이것으로 시작하면 다시 가려도 다시 세지 않는다.
const MASK_ONLY = /^(["'`]?)\[가림:[^\]]*\]\1$/;
const MASK_START = /^["'`]?\[가림:/;
// 줄 처음이 아닌 짝에서 값이 닫힌 따옴표 하나(빈 값·${NAME}·이미 가린 자리)로 시작하면 그 짝은 두고 다음 짝을 본다.
const QUOTED_KEPT_TOKEN = new RegExp(`^(["'\`])(?:\\[가림:[^\\]]*\\]|[ \\t]*|\\$\\{${ENV_NAME}\\})\\1`);
// YAML 블록 스칼라 표시(|, >, |-, >+, |2 …). 이 줄은 남기고 더 들여쓴 이어지는 줄을 가린다.
const BLOCK = /^[|>][1-9+-]{0,2}$/;
// YAML 노드 속성(앵커 &a, 태그 !t) 이어 쓰기. 줄 처음에 고정하고 $가 없어 되돌아가지 않는다(선형).
const NODE_PROPS = /^(?:[&!][^ \t]*[ \t]+)*(?:[&!][^ \t]*)?/;
// 키: 뒤 값 앞의 앵커·태그 길이. = 같은 다른 구분자(.env)에서는 &·!도 값이라 0이다.
const propsLength = (value, separator) => (separator.trim() === ":" ? NODE_PROPS.exec(value)[0].length : 0);
// T115 수정4: 키: 뒤 값 자리가 YAML에서 빈 노드(앵커·태그만, 또는 속성 뒤 주석만)인지.
// 주석은 앞에 공백이 있어야 하고(:#·=#는 값이다), = 같은 다른 구분자(.env)에서는 #도 값으로 본다.
function yamlEmpty(value, separator, props) {
  if (separator.trim() !== ":") return false;
  if (props === value.length) return true;
  if (value[props] !== "#") return false;
  const before = props ? value[props - 1] : separator[separator.length - 1];
  return before === " " || before === "\t";
}
const isKeptValue = value => {
  const v = value.endsWith(",") || value.endsWith(";") ? value.slice(0, -1) : value;
  return KEEP_VALUE.test(v) || MASK_ONLY.test(v);
};

// 짝을 찾는 자리(T115 수정1). 덩어리 첫 글자에서만 시작해 한 줄을 한 번 훑는다(선형).
// ① 줄 처음(공백, export·ENV·ARG, YAML 목록의 "- ", 여는 따옴표 뒤): 키 = 값, 키: 값, Dockerfile ENV 키 값
// ② [ , { 뒤(흐름 목록·객체: environment: [DB_PASSWORD=x], {password: x})
// ③ 공백 뒤 붙여 쓴 키=값(docker -e DB_PASSWORD=x, ENV A=1 B_TOKEN=x)
// ④ 명령줄 --키=값, --키 값(--password, --api-key, --token)
// 값은 줄 끝까지 가린다(애매하면 가린다). ==·:: 같은 연산자는 짝이 아니다.
const HEAD = /^[ \t]*(?:(export|ENV|ARG)[ \t]+)?(?:-[ \t]+)?(["']?)/;
const PAIR = new RegExp(`${KEY}(["']?)([ \\t]*(?::=|=>|=|:)[ \\t]*|[ \\t]+)`, "g");
// 비밀 단어가 없는 줄은 짝을 찾지 않는다(SECRET_WORDS와 같은 단어). chat/prompt.js도 이 단어로 줄을 고른다.
export const SECRET_HINT_WORDS = `password|passwd|secret|token|api[_-]?key|private[_-]?key|${KOREAN_WORDS}`;
const SECRET_HINT = new RegExp(SECRET_HINT_WORDS, "i");

const leadingSpace = text => {
  let i = 0;
  while (i < text.length && (text[i] === " " || text[i] === "\t")) i++;
  return i;
};
// 여는 따옴표 뒤 닫는 따옴표의 위치. \ 다음 글자와 '' 두 개는 건너뛴다. 없으면 -1.
function closeIndex(text, from, quote) {
  if (quote.length === 3) return text.indexOf(quote, from);
  for (let i = from; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === quote) {
      if (quote === "'" && text[i + 1] === "'") i++;
      else return i;
    }
  }
  return -1;
}
// 값이 따옴표로 열리고 이 줄에서 닫히지 않으면 그 따옴표("""·''' 포함).
function openQuote(value) {
  const triple = value.slice(0, 3);
  if (triple === '"""' || triple === "'''") return value.indexOf(triple, 3) < 0 ? triple : null;
  const quote = value[0];
  if (quote !== '"' && quote !== "'" && quote !== "`") return null;
  return closeIndex(value, 1, quote) < 0 ? quote : null;
}

/**
 * 한 줄에서 비밀 짝을 찾아 값 자리를 줄 끝까지 가린다. 여러 줄 값이면 다음 줄 상태를 돌려준다.
 * @returns {{ line: string, counted: boolean, state: object | null }}
 */
function maskPairs(body) {
  const head = HEAD.exec(body);
  const headLen = head[0].length;
  for (const match of body.matchAll(PAIR)) {
    const [all, key, , separator] = match;
    const at = match.index, valueAt = at + all.length;
    const spaced = !/[=:]/.test(separator);
    if (!spaced && (body[valueAt] === "=" || body[valueAt] === ":")) continue; // ==, ===, ::
    const flag = key.startsWith("--");
    const start = at === headLen;
    let context = "start";
    if (!start) {
      let before = at - 1;
      if (body[before] === '"' || body[before] === "'") before--;
      const direct = body[before];
      while (before >= 0 && (body[before] === " " || body[before] === "\t")) before--;
      if (body[before] === "[" || body[before] === "," || body[before] === "{") context = "flow";
      else if (direct === " " || direct === "\t") context = "space";
      else continue;
    }
    if (spaced && !flag && !(start && head[1] === "ENV")) continue;
    if (context === "space" && !flag && separator !== "=") continue;
    // 비밀 이름 검사는 자리 검사 뒤에 한다(V2-T1). 검사마다 다음 짝으로 넘어갈 뿐이라 결과는 같고, 한글 이름처럼 짧은
    // 단어가 촘촘한 줄(토큰 토큰 …)에서 짝마다 이름을 훑지 않는다.
    if (!isSecretName(key)) continue;
    const value = body.slice(valueAt).trimEnd();
    const column = at - head[2].length;
    // 블록 스칼라 표시, 줄 처음의 빈 값(T115 수정2: 다음 줄의 더 들여쓴 값·중첩 맵이 값이다)은 이 줄을 남기고
    // 키보다 더 들여쓴 이어지는 줄을 모두 가린다. 빈 중첩 맵을 통째로 가리는 건 과하게 가리는 쪽이라 괜찮다.
    // 빈 값(empty)만 T115 수정3: 같은 들여쓰기의 YAML 목록(- 값)도 값이고, 주석 줄은 값을 끝내지 않는다.
    if (start && (value === "" || BLOCK.test(value))) return { line: body, counted: false, state: { indent: column, counted: false, empty: value === "" } };
    // T115 수정4: 앵커·태그·주석만 있는 값도 빈 값과 같이 이어 간다.
    // T115 수정5: 값 자리는 가리고 센다. 주석에는 실수로 쓴 값이, &·!로 시작하는 한 덩어리는 실제 비밀값
    // (password: !hunter2)일 수 있다(애매하면 가린다).
    const props = start ? propsLength(value, separator) : 0;
    if (start && yamlEmpty(value, separator, props)) {
      return { line: body.slice(0, valueAt) + mark("값"), counted: true, state: { indent: column, counted: true, empty: true } };
    }
    if (!start && QUOTED_KEPT_TOKEN.test(value)) continue;
    if (isKeptValue(value)) return { line: body, counted: false, state: null };
    // 앵커·태그 뒤 여는 따옴표(password: &a "hun)도 이어지는 줄을 가린다(T115 수정5).
    const quote = openQuote(value.slice(props));
    return {
      line: body.slice(0, valueAt) + mark("값"),
      counted: !MASK_START.test(value),
      // 줄 처음의 짝은 더 들여쓴 다음 줄도 같은 값으로 본다(YAML 여러 줄 일반 값, properties 이어 쓰기).
      state: quote ? { quote } : start ? { indent: column, counted: true } : null,
    };
  }
  return { line: body, counted: false, state: null };
}

/**
 * 비밀 이름 키의 값을 줄 단위로 가린다. 여러 줄 값(블록 스칼라, 닫히지 않은 따옴표, 더 들여쓴 이어지는 줄)은
 * 이어지는 줄을 들여쓰기만 남기고 [가림:값]으로 바꾼다. 줄 수와 줄바꿈(\r)은 그대로다.
 * @param {string[]} input 줄 목록(바꾸지 않는다)
 * @returns {{ lines: string[], count: number, carried: Int32Array }} carried: 앞 줄 때문에 가린 줄이면
 *   그 값을 연 줄의 번호(1부터), 아니면 0
 */
export function maskSecretLines(input) {
  const lines = input.slice();
  const carried = new Int32Array(lines.length);
  let count = 0;
  let state = null;
  for (let n = 0; n < lines.length; n++) {
    const cr = lines[n].endsWith("\r") ? "\r" : "";
    const body = cr ? lines[n].slice(0, -1) : lines[n];
    const lead = leadingSpace(body);
    if (state?.quote) {
      const close = closeIndex(body, 0, state.quote);
      lines[n] = body.slice(0, lead) + mark("값") + (close < 0 ? "" : body.slice(close)) + cr;
      carried[n] = state.from;
      if (close >= 0) state = null;
      continue;
    }
    let resume = null;
    if (state) {
      if (lead === body.length) continue; // 블록 안의 빈 줄
      // 빈 값 뒤 같은 들여쓰기의 YAML 목록 항목("- 값", "-" 단독)도 그 값이다.
      const listItem = state.empty && lead === state.indent && body[lead] === "-"
        && (lead + 1 === body.length || body[lead + 1] === " " || body[lead + 1] === "\t");
      if (lead > state.indent || listItem) {
        lines[n] = body.slice(0, lead) + mark("값") + cr;
        carried[n] = state.from;
        if (!state.counted) count++;
        state.counted = true;
        continue;
      }
      // 빈 값 뒤 덜·같이 들여쓴 주석 줄은 값을 끝내지 않는다. 주석 줄 자체는 아래에서 평소대로 본다.
      if (state.empty && body[lead] === "#") resume = state;
      state = null;
    }
    if (!SECRET_HINT.test(body)) {
      state = resume;
      continue;
    }
    const result = maskPairs(body);
    lines[n] = result.line + cr;
    if (result.counted) count++;
    if (result.state) result.state.from = n + 1;
    state = resume ?? result.state;
  }
  return { lines, count, carried };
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
  // 이름 = "값": 이미 가린 값, 빈 값, 값 전체가 ${NAME}이면 남긴다("${X:-기본값}"·"pre-${X}"는 가린다).
  text = text.replace(QUOTED, (all, key, separator, quote, value) => {
    if (!isSecretName(key) || !value.trim() || EXACT_REFERENCE.test(value) || value.startsWith("[가림:")) return all;
    count++;
    return key + separator + quote + mark("값") + quote;
  });
  // 이름: 값(따옴표 없음·여러 줄 값·줄 처음이 아닌 짝). 줄 단위라 선형이다.
  const masked = maskSecretLines(text.split("\n"));
  count += masked.count;
  return { text: masked.lines.join("\n"), count };
}
