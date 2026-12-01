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

// 연결 화면의 공개(수집) 키 안내. 수집 서버는 앱에 웹 주소가 있으면 그 주소의 Origin에서 온 기록만 받는다(T92).
export const publicKeyOriginNotice = "웹 주소를 적으면 그 주소에서 온 기록만 받아요. 앱 설정에 웹 주소를 적어 두면 다른 사이트가 이 수집 키로 가짜 기록을 보내기 어려워져요.";

export const keyWarning ="이 요청문에는 앱의 키가 들어 있어요. 내 코딩 AI에만 붙여 넣고 다른 사람에게 보내지 마세요. 새어 나갔다면 앱 설정에서 [폐기] 후 [재발급]하세요.";

const versionRule = "app_version에는 배포한 git 커밋 짧은 해시(없으면 배포 버전 번호)를 넣고, 서버 시작 시각이나 무작위 값은 쓰지 마세요 — 재시작만으로 새 버전이 되면 '해결' 판정이 틀어져요.";

function keyInstructions(key: string) {
  if (key.length !== 71 || !/^sp_(?:pub|srv)_[a-f0-9]{64}$/.test(key))
    throw new Error("쉽앤핑 키를 확인해 주세요");
  return [
    key.startsWith("sp_pub_")
      ? "이 공개 키는 브라우저에 보여도 되는 쓰기 전용 키야. 레포에 직접 적지 말고 빌드 환경 변수로 넣어."
      : "이 서버 키는 서버에서만 사용해. 브라우저 코드나 클라이언트 빌드에 넣지 마. NEXT_PUBLIC_·VITE_처럼 브라우저로 내보내는 환경 변수 접두사도 붙이지 마.",
    "키를 코드·커밋·로그에 직접 쓰지 마. 환경 변수 SHIP_AND_PING_KEY(브라우저만이면 빌드 환경 변수)에서 읽게 만들어.",
    "로컬은 .env(또는 해당 프레임워크 방식)에 넣고, .env가 .gitignore에 들어 있는지 확인해. 없으면 추가해.",
    "배포 환경(Vercel·Netlify·Render·Railway·Cloudflare·직접 서버 등)에 이 키를 넣어야 해. 네가 직접 넣을 수 있는 도구가 있으면 넣고, 아니면 내 배포 환경에 맞춰 넣는 방법을 쉬운 말로 3~4단계로 알려 줘.",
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

// 수집 서버는 앱에 웹 주소가 있으면 공개 키 요청의 Origin이 그 주소일 때만 받는다(T92, worker origin_allowed).
const publicKeyOriginNote = "- 출처: 쉽앤핑에 앱 주소를 등록했으면 그 주소에서 보낸 기록만 받아(다른 주소·localhost에서 보내면 403 origin denied). 로컬에서 시험하려면 앱 주소를 잠시 비워 두라고 나에게 알려 줘.";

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
- 시간: duration_ms는 요청을 받은 때(못 재면 핸들러 진입)부터 응답 완료까지. queue_ms는 잴 수 있을 때만 보내고 못 재면 빼도 돼.
- 버전: ${versionRule} ${guide.version} ${guide.commitNote}
- 기능 이름: 앱 코드를 읽고 주소별 한국어 기능 이름을 만들어 같은 키로 POST "${base}/v1/feature-map" 에 보내. 형식은 [{"route":"/meetings/:id","method":"GET","name":"모임 보기"}], 최대 200개야. 바뀔 때만 보내기 어려우면 시작할 때마다 보내도 돼 — 같은 주소는 덮어쓰고, 내가 화면에서 고친 기능 이름은 바뀌지 않아.
- 확인: 배포 후 앱을 한 번 써 보고 기록 전송 응답이 202인지 확인하는 방법을 알려 줘. 첫 전송의 응답 상태 코드만 로그에 한 줄 남겨도 돼(키·본문은 출력하지 마). 403이고 본문이 error code: 1010이면 User-Agent 문제야.

[${stackLabel(stack)}에 맞춘 방법]
${how}

[앱 프로필${server ? "·서버 기록" : ""}]
${profileRules}${server ? `\n${checkAddressRule}\n${serverRecordRules(guide.notes ?? [])}` : ""}${server && publicKey ?`\n${publicKeyServerNote}` : ""}

쉽앤핑 MCP를 연결하면 문제 조사 때 직접 조회할 수 있어요. 앱 설정의 ‘AI 연결’에서 AI 조회 키를 발급하고 사용자 환경 변수에 저장한 뒤, 사용하는 코딩 AI의 설정 예시대로 연결하세요.

${keyLine}
앞에서 지정한 쉽앤핑 수집 주소(INGEST_URL)는 예외야. ${connectRestriction}`;
}

export const appAddressLabel = "앱 주소 (선택 · 웹사이트나 스토어 링크)";
export const appAddressHelp = "비워 둬도 돼요. 연결은 주소가 아니라 다음 단계의 연결 키로 해요.";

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
