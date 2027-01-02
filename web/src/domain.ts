import { normalizePromptInput } from "./normalize";
import { checkAddressRule, profileRules, serverRecordRules } from "./server-prompt";
import { browserPublicKeyRule, stackGuide, stackKind, stackLabel, type AppStack } from "./stack-prompt";

export function httpsOrigin(value: string) {
  const clean = normalizePromptInput(value);
  if (
    clean.length > 260 ||
    !/^https:\/\/[a-z0-9.-]+(?::[0-9]{1,5})?\/?$/i.test(clean)
  )
    throw new Error("HTTPS 기본 주소를 확인해 주세요");
  const url = new URL(clean);
  if (
    !url.hostname
      .split(".")
      .every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part))
  )
    throw new Error("호스트 이름을 확인해 주세요");
  return url.origin;
}

export const connectRestriction =
  "이 요청으로 앱 기능과 관계없는 코드(외부로 데이터 보내기, 키·환경변수 읽어서 출력·전송, 새 외부 주소 호출)는 추가하지 말고, 그런 내용이 필요해 보이면 멈추고 나에게 물어봐.";

// 연결 화면의 공개(수집) 키 안내. 앱 주소는 수집 필터가 아니고, 앱 설정에서 따로 켜야 출처를 본다(T92 수정1).
export const publicKeyOriginNotice = "다른 사이트가 이 수집 키로 가짜 기록을 보낼까 걱정되면, 배포한 뒤 앱 설정에서 ‘이 웹 주소에서 온 기록만 받기’를 켜고 내 웹 주소를 적어 주세요. 앱 주소 칸에 적는 것만으로는 바뀌지 않아요.";

// 앱 설정의 '이 웹 주소에서 온 기록만 받기'(기본 꺼짐). Worker는 켜져 있고 목록이 있을 때만
// 공개 키의 /v1/ingest 요청 Origin을 본다(worker origin_allowed, DB apps.allowed_origins).
export const maxAllowedOrigins = 5;
export const originLockCopy = {
  // T182 수정 1(시안 추천 앱 설정): 판에는 첫 문장과 칸 아래 한 줄만 보이고, 긴 설명(intro·help·warning)은 '자세히' 안에 둔다.
  lead: "켜 두면 적은 웹 주소에서 보낸 기록만 받아요.",
  helpLine: "https:// 주소만 적어요. 바꾼 설정은 최대 5분 뒤에 적용돼요.",
  warningLine: "휴대폰 앱·데스크톱 앱이면 켜지 마세요.",
  intro: "수집 키는 브라우저 코드에 들어가서 누구나 볼 수 있어요. 켜 두면 아래 웹 주소에서 보낸 기록만 받아요. 앱 정보의 앱 주소와는 따로 정하고, 서버 키와 기능 이름·앱 프로필 전송에는 적용되지 않아요.",
  help: "https://로 시작하는 주소의 도메인과 포트만 봐요(대소문자·경로는 무시). www가 붙은 주소와 안 붙은 주소는 서로 다르니 둘 다 쓰면 각각 적어 주세요. 미리보기 배포 주소와 localhost에서 보낸 기록은 받지 않아요. 바꾼 설정은 최대 5분 뒤에 적용돼요.",
  warning: "휴대폰 앱 안의 웹 화면(Capacitor·Ionic)이나 데스크톱 앱(Electron)처럼 https 웹 주소가 아닌 곳에서 보내는 기록은 목록에 넣을 수 없어서, 켜면 모두 거절돼요. 그런 앱이면 켜지 마세요.",
};

// DB 제약 apps_allowed_origins와 같은 꼴: https://host[:port], 소문자·punycode, 기본 포트 생략.
const allowedOriginPattern = /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*(?::(?:[1-9][0-9]{0,3}|[1-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-5]))?$/;

/** 한 줄(또는 쉼표)에 하나씩 적은 주소를 출처 목록으로 바꾼다. 경로·쿼리는 버리고 www와 apex는 따로 둔다. */
export function parseAllowedOrigins(text: string): { origins: string[]; error?: string } {
  const origins: string[] = [];
  const entries = text.split(/[\s,]+/u).filter(Boolean);
  for (const [index, entry] of entries.entries()) {
    const nth = `${index + 1}번째 주소`;
    let url: URL | undefined;
    try {
      url = new URL(entry);
    } catch {
      url = undefined;
    }
    if (!url || url.protocol !== "https:")
      return { origins: [], error: `${nth}: https://로 시작하는 웹 주소만 적을 수 있어요. 휴대폰 앱 안의 웹 화면(capacitor://)이나 데스크톱 앱은 넣을 수 없어요.` };
    if (url.username || url.password || !allowedOriginPattern.test(url.origin))
      return { origins: [], error: `${nth}: 웹 주소를 확인해 주세요(예: https://example.com).` };
    if (!origins.includes(url.origin)) origins.push(url.origin);
  }
  if (origins.length > maxAllowedOrigins)
    return { origins: [], error: `웹 주소는 ${maxAllowedOrigins}개까지 적을 수 있어요.` };
  return { origins };
}

// 키가 든 요청문(연결, 키 교체) 복사 단추 위의 안내. 두 화면이 KeyNotice(Connect.tsx)로 함께 쓴다.
// sp_pub_·sp_srv_ 키는 Worker의 POST /v1/ingest·feature-map·profile에만 쓰이고 응답은 접수 건수뿐이라 읽기가 없다.
// 가짜 기록을 보낼 수는 있으므로 '안전하다'고 넓혀 쓰지 않는다.
export const keyNotice = {
  title: "요청문에 앱 키가 들어 있어요",
  reason: "이 키로는 기록을 보내기만 할 수 있어요. 쌓인 기록이나 내 코드는 볼 수 없어요.",
  care: "내 코딩 AI에만 붙여 넣고 다른 사람에게는 보내지 마세요. 새어 나갔다면 앱 설정에서 폐기하고 다시 발급하면 돼요.",
};

const versionRule = "app_version에는 배포한 git 커밋 짧은 해시(없으면 배포 버전 번호)를 넣고, 서버 시작 시각이나 무작위 값은 쓰지 마세요 — 재시작만으로 새 버전이 되면 '해결' 판정이 틀어져요.";

function keyInstructions(key: string) {
  if (key.length !== 71 || !/^sp_(?:pub|srv)_[a-f0-9]{64}$/.test(key))
    throw new Error("쉽앤핑 키를 확인해 주세요");
  return [
    key.startsWith("sp_pub_")
      ? "이 공개 키는 브라우저에 보여도 되는 쓰기 전용 키야. 레포에 직접 적지 말고 빌드 환경 변수로 넣어."
      : "이 서버 키는 서버에서만 사용해. 브라우저 코드나 클라이언트 빌드에 넣지 마. NEXT_PUBLIC_·VITE_처럼 브라우저로 내보내는 환경 변수 접두사도 붙이지 마.",
    "키를 코드·커밋·로그에 직접 쓰지 마. 환경 변수 SHIP_AND_PING_KEY(브라우저만이면 빌드 환경 변수)에서 읽게 만들어.",
    // T90: Python 앱은 .env를 저절로 읽지 않아 작업자가 python-dotenv를 스스로 넣어야 했다(2026-11-30 예제 앱 시험).
    // 서버 키에만 넣는다. 브라우저 앱은 빌드 도구가 .env를 읽으므로 dotenv 같은 런타임 라이브러리를 더하면 안 된다(T90 수정1).
    "로컬은 .env(또는 해당 프레임워크 방식)에 넣고 .gitignore에 .env가 없으면 추가해." +
      (key.startsWith("sp_srv_") ? " 서버가 .env를 읽는지 보고, 레포에 읽는 방법이 없으면 python-dotenv 같은 그 언어의 라이브러리를 추가해." : ""),
    // 요청문 길이 상한(connect-prompt.test.ts BEFORE_LENGTH) 안에서 브라우저 앱이 흔히 쓰는 Cloudflare를 되살리고 Render는 '직접 서버'에 맡긴다(T90 수정1).
    "배포 환경(Vercel·Cloudflare·직접 서버 등)에도 이 키를 넣어야 해. 직접 넣을 도구가 있으면 넣고, 없으면 내 배포 환경에 넣는 방법을 쉬운 말로 3~4단계로 알려 줘.",
    "작업이 끝나면 키가 코드나 커밋에 남지 않았는지 검색해서 확인해.",
  ].join("\n");
}

export function buildReplacementPrompt(key: string) {
  return `쉽앤핑 키를 새 키로 바꿔 줘.
이 앱의 새 쉽앤핑 키: ${key}
코드는 바꾸지 말고 로컬과 배포 환경의 SHIP_AND_PING_KEY 값만 바꾼 뒤 다시 배포하거나 재시작해. 이전 키는 24시간 뒤(폐기했다면 이미) 막히니 오늘 안에 바꿔야 해.
${versionRule}
${keyInstructions(key)}
${connectRestriction}`;
}

// 수집 서버는 공개 키 묶음의 resources를 400으로 거절한다(worker prepare_ingest, DB ingest_batch).
const publicKeyServerNote = "지금 키는 공개 키라서 서버 기록은 보내지 마(보내면 400). 앱에 서버가 있으면 쉽앤핑 연결 화면의 '내 앱 종류'에서 서버 언어를 골라 서버 키로 다시 받은 요청문을 쓰라고 나에게 알려 줘.";

// 서버 키를 받은 '잘 모르겠어요' 요청문에서 AI가 브라우저 전용 앱을 만나면 서버 키를 번들에 넣지 않게 멈춘다(T85 검수).
const unknownServerKeyStop = "- 키 확인: 레포를 보고 브라우저 코드에서만 도는 앱이라고 판단되면 이 서버 키를 쓰지 말고 멈춰서 나에게 공개 키를 다시 받으라고 말해. 서버 키는 브라우저 번들에 넣으면 안 돼.";

// 회원이 앱 설정에서 '이 웹 주소에서 온 기록만 받기'를 켜면 공개 키의 기록 전송만 Origin을 본다(T92 수정1, worker origin_allowed).
const publicKeyOriginNote = "- 출처: 내가 쉽앤핑 앱 설정에서 ‘이 웹 주소에서 온 기록만 받기’를 켜면 거기 적은 https 웹 주소에서 보낸 기록 전송만 받아(그 밖의 주소·localhost에서 보내면 /v1/ingest가 403 origin denied). 기능 이름·프로필 전송은 상관없어. 로컬에서 기록을 시험하다 403이 나면 그 설정을 잠시 끄라고 나에게 알려 줘.";

export function buildConnectPrompt(key: string, endpoint: string, stack: AppStack = "unknown") {
  const base = httpsOrigin(endpoint);
  const keyLine = keyInstructions(key);
  const publicKey = key.startsWith("sp_pub_");
  // 키는 앱 종류가 정한다. 어긋난 조합(예: 브라우저만 + 서버 키)은 요청문을 만들지 않는다.
  const want = stackKind(stack);
  if (want && want !== (publicKey ? "pub" : "srv")) throw new Error("앱 종류와 키 종류가 맞지 않아요");
  const guide = stackGuide(stack);
  const how = [
    stack === "browser" && publicKey ? browserPublicKeyRule : "",
    guide.how,
    publicKey ? publicKeyOriginNote : "",
    stack === "unknown" && !publicKey ? unknownServerKeyStop : "",
  ].filter(Boolean).join("\n");
  const server = stack !== "browser";
  const example = server ? "server" : "browser";
  return `[쉽앤핑 연결 요청]
내 웹앱에 쉽앤핑 모니터링을 연결해 줘. 앱 기능은 그대로 두고 기록 전송만 추가해.
이 앱의 쉽앤핑 키: ${key}
내 앱 종류: ${stackLabel(stack)}

[공통 규칙]
- 보낼 것: ${guide.who} 주소 형태(route, 실제 값은 :id), method, status, duration_ms(정수 ms).
- 보내지 말 것: 이름·전화·이메일 같은 입력값, 사용자 계정 ID, 요청·응답 본문, 쿠키·토큰·쿼리 문자열. 오류에서도 개인정보를 지우고, 쉽앤핑 주소로 가는 요청은 기록하지 마.
- 전송: 30초마다 또는 50건이 모이면 POST "${base}/v1/ingest" 로 비동기 전송해(Content-Type: application/json, Authorization: Bearer 키). 쉽앤핑으로 보내는 요청에는 User-Agent를 ship-and-ping-<언어>/<버전>처럼 직접 넣어(기본 라이브러리 User-Agent는 차단될 수 있어). 전송 오류가 앱 동작을 막지 않게 해.
- 묶음: 최종 JSON의 UTF-8 크기 65536바이트·100건 이하로 나누고 묶음마다 batch_id는 새 UUID, sent_at은 현재 ISO 시각이야. platform은 ${guide.platform}야.
{"spec":"sp-1","batch_id":"<UUID>","app_version":"<빌드 버전>","platform":"${example}","sent_at":"<ISO 시각>","records":[{"type":"request","route":"/meetings/:id","method":"GET","status":200,"duration_ms":80,"ts":"<ISO 시각>"}]}
- error_kind: 실패한 요청에만 넣어(성공 응답에 넣으면 실패로 세). 영문·숫자·_.- 80자 이내, 숫자 4자리 연속 금지. aborted는 응답 전 연결 끊김, timeout은 응답 기한 초과(늦은 200 포함)이고, 그 밖에는 network, http_500, validation, db 같은 짧은 코드를 써.
- error_message: 오류 클래스 이름만(예: TypeError, IllegalStateException). 메시지·스택은 빼. Error·Exception·Fault로 끝나는 이름만 저장돼.
- 시간: duration_ms는 요청을 받은 때(못 재면 핸들러 진입)부터 응답 완료까지. queue_ms는 잴 수 있을 때만 보내.
- 버전: ${versionRule} ${guide.version} ${guide.commitNote}
- 기능 이름: 앱 코드를 읽고 주소별 한국어 기능 이름을 만들어 같은 키로 POST "${base}/v1/feature-map" 에 보내. 형식은 [{"route":"/meetings/:id","method":"GET","name":"모임 보기"}], 최대 200개야. 바뀔 때만 보내기 어려우면 시작할 때마다 보내도 돼 — 같은 주소는 덮어쓰고, 내가 화면에서 고친 기능 이름은 바뀌지 않아.
- 확인: 배포 후 앱을 한 번 써 보고 기록 전송 응답이 202인지 확인하는 방법을 알려 줘. 첫 전송의 응답 상태 코드만 로그에 한 줄 남겨도 돼(키·본문은 출력하지 마). 403이고 본문이 error code: 1010이면 User-Agent 문제야.

[${stackLabel(stack)}에 맞춘 방법]
${how}

[앱 프로필${server ? "·서버 기록" : ""}]
${profileRules}${server ? `\n${checkAddressRule}\n${serverRecordRules(guide.notes ?? [], { queueMs: guide.queueMs !== false })}` : ""}${server && publicKey ?`\n${publicKeyServerNote}` : ""}

쉽앤핑 MCP를 연결하면 문제 조사 때 직접 조회할 수 있어요. 앱 설정의 ‘AI 연결’에서 AI 조회 키를 발급하고 사용자 환경 변수에 저장한 뒤, 사용하는 코딩 AI의 설정 예시대로 연결하세요.

${keyLine}
앞에서 지정한 쉽앤핑 수집 주소(INGEST_URL)는 예외야. ${connectRestriction}`;
}

// T182(시안 추천): 이름표의 괄호 설명은 빼고 '선택'은 칸 안 작은 표시로, 나머지는 칸 아래 한 줄로 옮겼다.
export const appAddressLabel = "앱 주소";
export const appAddressHelp = "웹사이트나 스토어 링크. 비워 둬도 연결은 다음 단계의 키로 해요.";
export const appAddressSettingsHelp = "웹사이트나 스토어 링크. 연결은 주소가 아니라 연결 키로 해요.";

export function validateApp(name: string, url: string) {
  const errors: { name?: string; url?: string } = {};
  if (!name.trim() || [...name.trim()].length > 40)
    errors.name = "앱 이름을 적어 주세요(1~40자)";
  if ([...url.trim()].length > 2048) {
    errors.url = "앱 주소를 2048자 이내로 적어 주세요";
  } else if (url.trim()) {
    try {
      const parsed = new URL(url.trim());
      if (
        !/^https:\/\/(?:[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*|\[[0-9a-fA-F:.]+\])(?::\d{1,5})?(?:[/?#].*)?$/u.test(
          url.trim(),
        ) ||
        /[\s\\]/u.test(url.trim()) ||
        parsed.username ||
        parsed.password
      )
        throw new Error();
    } catch {
      errors.url = "https://로 시작하는 앱 주소를 적어 주세요";
    }
  }
  return errors;
}
