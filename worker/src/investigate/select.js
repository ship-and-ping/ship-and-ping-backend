// T112 파일 고르기(docs/adr/2026-12-08-ai-agent-stage-a.md 3절). 이 목록은 '안전장치 코드 공개' 대상이며
// worker/tests/investigate.test.mjs가 고정한다. 레포 전체 트리는 받지 않는다(CPU 10ms).

export const LIMITS = Object.freeze({
  files: 8,               // 서브요청 예산(①이 최대 16~17)
  fileBytes: 40 * 1024,   // 파일당 보내는 크기. 넘으면 단서 줄 앞뒤 80줄 구간(최대 3구간)만
  fetchBytes: 128 * 1024, // 파일당 받는 크기. 넘으면 "제외: 너무 큼"
  compareBytes: 256 * 1024,
  totalBytes: 60 * 1024,  // 보내는 코드 합계
  searches: 3,
  window: 80,
  windows: 3,
  listed: 40,             // save_ai_collection의 목록 상한
});

// 경로 소문자 비교. 하나라도 맞으면 읽지 않는다(ADR 3.3).
const FORBIDDEN_DIRS = /(^|\/)(\.ssh|\.aws|\.gnupg|\.git|node_modules|vendor|dist|build|\.next)\//;
const FORBIDDEN_NAMES = new Set([
  ".env", ".dev.vars", ".envrc", ".npmrc", ".yarnrc.yml", ".pypirc", ".netrc", ".git-credentials", "kubeconfig", ".htpasswd",
  "google-services.json", "googleservice-info.plist", "gradle.properties", "local.properties",
  "wrangler.toml", "vercel.json", "netlify.toml", "fly.toml", "app.yaml", "package-lock.json", "pnpm-lock.yaml",
]);
const FORBIDDEN_NAME_PATTERNS = [
  /^\.env\./,                                                   // .env.example도 포함(실제 값이 흔하다)
  /\.env$/,                                                     // prod.env·config.env(T112 수정1)
  /\.(pem|key|p8|p12|pfx|jks|keystore|crt|cer|der|gpg|asc)$/,   // 키·인증서
  /^id_(rsa|dsa|ecdsa|ed25519)/,
  /^credentials/, /secret/, /credential/,
  /^service-account.*\.json$/, /^serviceaccountkey.*\.json$/, /^firebase-adminsdk.*\.json$/,
  /\.tfvars$/, /\.tfstate/,
  /\.(sqlite|sqlite3|db|dump|bak)$/,                            // DB 덤프
  /^wrangler\.json/, /^dockerfile/,                             // 배포·CI 설정(A단계는 읽지 않음)
  /\.min\./, /\.map$/, /\.lock$/,
  /\.(png|jpe?g|gif|webp|bmp|ico|tiff?|svg|pdf|zip|gz|tgz|tar|rar|7z|bz2|xz|woff2?|ttf|otf|eot|mp3|mp4|mov|wav|webm|avi|so|dll|dylib|exe|bin|class|jar|wasm|pyc|o|a)$/,
];

// 역슬래시·따옴표·꺾쇠, 제어 문자, 방향 제어 문자(U+202E 등)·줄 구분자·BOM. 방향 문자를 막아 목록·근거에
// 저장된 경로가 화면에서 뒤집혀 보이지 않게 한다(T112 수정1, T113 화면 처리와 겹으로).
const BAD_PATH_CHARS = /[\\"<>\u0000-\u001f\u007f-\u{9f}\u{61c}\u{200e}\u{200f}\u{2028}\u{2029}\u{202a}-\u{202e}\u{2066}-\u{2069}\u{feff}]/u;

/** 참이면 읽지 않는다. 경로 모양이 이상해도(.., 절대 경로, 역슬래시, 따옴표, 제어 문자) 참. */
export function forbiddenPath(path) {
  if (typeof path !== "string" || !path || path.length > 300) return true;
  if (BAD_PATH_CHARS.test(path) || path.startsWith("/")) return true;
  const lower = path.toLowerCase();
  const parts = lower.split("/");
  if (parts.some(part => part === "" || part === "." || part === "..")) return true;
  const name = parts[parts.length - 1];
  if (FORBIDDEN_DIRS.test(lower)) return true;
  if (lower.startsWith(".github/workflows/") || lower.includes("/.github/workflows/")) return true;
  if (lower === ".docker/config.json" || lower.endsWith("/.docker/config.json")) return true;
  if (FORBIDDEN_NAMES.has(name)) return true;
  if (FORBIDDEN_NAME_PATTERNS.some(pattern => pattern.test(name))) return true;
  if (name.endsWith(".sql") && (/dump|backup/.test(name) || name.startsWith("seed"))) return true;
  return false;
}

const term = /^[A-Za-z0-9_\-/]{2,40}$/;

/**
 * 코드 검색어(ADR 3.1 단서 2): 경로의 고정 부분, 오류 이름(숫자뿐인 HTTP 500 제외), 단계·기능의 영문 식별자.
 * 검색어는 영문·숫자·_·-·/ 40자 이내만 남겨 검색 문법(repo:, 따옴표)을 넣을 수 없다.
 */
export function searchTerms(incident) {
  const out = [];
  const add = value => {
    if (typeof value === "string" && term.test(value) && !/^\d+$/.test(value) && !out.includes(value)) out.push(value);
  };
  for (const segment of String(incident?.route ?? "").split("/")) {
    if (segment && !segment.startsWith(":") && !segment.startsWith("{") && !/^\d+$/.test(segment)) add(segment);
  }
  for (const error of Array.isArray(incident?.errors) ? incident.errors : []) {
    const message = typeof error === "string" ? error : error?.message;
    const name = /^[A-Za-z_][A-Za-z0-9_.]*(Error|Exception|Fault)\b/.exec(String(message ?? ""));
    if (name) add(name[0].split(".").pop());
  }
  for (const label of [incident?.step, incident?.feature]) {
    for (const word of String(label ?? "").match(/[A-Za-z_][A-Za-z0-9_-]{2,39}/g) ?? []) add(word);
  }
  return out.slice(0, LIMITS.searches);
}

// 스택별 진입 파일·경로 규칙(ADR 3.1 단서 3): 1·2에서 나온 경로의 순서를 정할 때 가중치로만 쓴다.
const STACK_HINTS = [
  [/next/, /(^|\/)app\/.*\/route\.(t|j)sx?$|(^|\/)pages\/api\//],
  [/fastapi|flask|django|python/, /(^|\/)(main|app)\.py$|(^|\/)routers?\//],
  [/express|node|nest/, /(^|\/)(server|app|index)\.(t|j)s$|(^|\/)routes?\//],
  [/rails|ruby/, /(^|\/)app\/controllers\//],
  [/spring|java|kotlin/, /Controller\.(java|kt)$/],
];

/**
 * 후보 순서: 비교와 검색에 같이 나온 파일 → 비교 → 검색. 동점이면 단서와 겹치는 정도, 스택 진입 규칙.
 * 금지 파일은 여기서 걸러 목록에 "제외: 금지 파일"로 남긴다.
 */
export function rankCandidates({ compared = [], searched = [], terms = [], profile = null }) {
  const stack = JSON.stringify(profile ?? "").toLowerCase();
  const hints = STACK_HINTS.filter(([name]) => name.test(stack)).map(([, path]) => path);
  const seen = new Map();
  const excluded = [];
  const note = (path, source) => {
    if (forbiddenPath(path)) {
      // 모양이 이상한 경로(방향 문자 등)는 목록에도 남기지 않는다.
      if (typeof path === "string" && path && path.length <= 300 && !BAD_PATH_CHARS.test(path)
        && !excluded.some(item => item.path === path)) {
        excluded.push({ path, excluded: "forbidden" });
      }
      return;
    }
    const entry = seen.get(path) ?? { path, compare: false, search: false };
    entry[source] = true;
    seen.set(path, entry);
  };
  for (const path of compared) note(path, "compare");
  for (const path of searched) note(path, "search");
  const lowerTerms = terms.map(value => value.toLowerCase());
  const score = entry => (entry.compare && entry.search ? 300 : entry.compare ? 200 : 100)
    + lowerTerms.filter(value => entry.path.toLowerCase().includes(value)).length * 10
    + (hints.some(hint => hint.test(entry.path)) ? 5 : 0);
  const ranked = [...seen.values()].sort((a, b) => score(b) - score(a) || a.path.localeCompare(b.path))
    .map(entry => ({ path: entry.path, reason: [entry.compare && "compare", entry.search && "search"].filter(Boolean).join("+") }));
  return { ranked, excluded };
}

/**
 * 40KB를 넘는 파일은 단서가 맞은 줄 앞뒤 80줄 구간(최대 3구간)만 보낸다. 맞은 줄이 없으면 맨 앞 구간.
 * 구간마다 바이트를 세어 fileBytes를 넘지 않게 끝을 줄인다. 줄 번호는 원본 그대로(1부터).
 */
export function chooseRanges(lines, terms, limit = LIMITS.fileBytes) {
  const size = (start, end) => lines.slice(start - 1, end).reduce((sum, line) => sum + byteLength(line) + 1, 0);
  if (size(1, lines.length) <= limit) return lines.length ? [[1, lines.length]] : [];
  const lowerTerms = terms.map(value => value.toLowerCase());
  const hits = [];
  lines.forEach((line, i) => {
    if (lowerTerms.some(value => line.toLowerCase().includes(value))) hits.push(i + 1);
  });
  const centers = hits.length ? hits : [1];
  const ranges = [];
  for (const center of centers) {
    const start = Math.max(1, center - LIMITS.window), end = Math.min(lines.length, center + LIMITS.window);
    const last = ranges[ranges.length - 1];
    if (last && start <= last[1] + 1) last[1] = Math.max(last[1], end);
    else if (ranges.length < LIMITS.windows) ranges.push([start, end]);
  }
  let used = 0;
  const out = [];
  for (const [start, end] of ranges) {
    let stop = end;
    while (stop >= start && used + size(start, stop) > limit) stop--;
    if (stop < start) break;
    used += size(start, stop);
    out.push([start, stop]);
  }
  return out;
}

const encoder = new TextEncoder();
export const byteLength = text => encoder.encode(text).byteLength;
