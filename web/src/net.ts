/**
 * 웹이 보내는 요청의 시간 제한과 실패 분류(T149).
 *
 * 브라우저 fetch에는 기본 시간 제한이 없어, 모바일 망이 바뀌거나 서버가 답을 멈추면 요청이 끝나지 않는다.
 * 그러면 화면은 '불러오는 중'에 멈추고(Monitor는 앞 요청이 끝나야 다음 읽기를 보내 주기 읽기까지 멈춘다)
 * 사용자는 무엇이 잘못됐는지 알 수 없다. Supabase 클라이언트와 Worker 직접 호출이 모두 이 fetch를 쓴다.
 */

/** 한 요청의 최대 대기. Supabase의 로그인 사용자 문장 제한(8초)보다 넉넉해 정상 응답을 끊지 않는다. */
export const REQUEST_TIMEOUT_MS = 20_000;
/** 시간 초과로 끊었다는 표시. 오류 문구를 고를 때 이 글자로 알아본다. */
export const TIMEOUT_MESSAGE = "request timed out";

/**
 * 시간 제한을 붙인 fetch. 부르는 쪽이 넘긴 signal(사용자 취소 등)도 그대로 따른다.
 * 시간 초과는 이름이 AbortError인 오류로 끝낸다. Supabase 클라이언트는 AbortError를 다시 시도하지 않아
 * 읽기 하나가 '20초 × 다시 시도 3번'으로 늘어나지 않는다(TimeoutError는 네트워크 오류로 보고 다시 시도한다).
 */
export function timedFetch(ms = REQUEST_TIMEOUT_MS, base: typeof fetch = (...args) => fetch(...args)): typeof fetch {
  return (input, init = {}) => {
    const controller = new AbortController();
    const outer = init.signal;
    const timer = setTimeout(() => controller.abort(new DOMException(TIMEOUT_MESSAGE, "AbortError")), ms);
    const follow = () => controller.abort(outer?.reason);
    if (outer?.aborted) follow();
    else outer?.addEventListener("abort", follow, { once: true });
    return base(input, { ...init, signal: controller.signal }).finally(() => {
      clearTimeout(timer);
      outer?.removeEventListener("abort", follow);
    });
  };
}

export type FailureKind = "offline" | "timeout" | "session" | "forbidden" | "missing" | "limited" | "server" | "unknown";

function field(error: unknown, name: string): unknown {
  return error && typeof error === "object" ? (error as Record<string, unknown>)[name] : undefined;
}

/**
 * 실패의 종류. Supabase 오류(code·message), Worker 호출에서 붙인 status, fetch 자체의 오류를 함께 본다.
 * 화면은 이 종류로 '무엇이 잘못됐고 어떻게 하면 되는지'를 고른다(failureText).
 */
export function failureKind(error: unknown, online = typeof navigator === "undefined" || navigator.onLine !== false): FailureKind {
  const status = Number(field(error, "status") ?? NaN);
  const code = String(field(error, "code") ?? "");
  const message = String(field(error, "message") ?? "");
  const name = String(field(error, "name") ?? "");
  if (message.includes(TIMEOUT_MESSAGE) || name === "TimeoutError" || /^TimeoutError:/.test(message)) return "timeout";
  if (!online) return "offline";
  // PGRST301·PGRST303: 로그인 토큰이 만료됐거나 맞지 않음. 세션 갱신이 실패한 뒤에 온다.
  if (status === 401 || code === "PGRST301" || code === "PGRST303" || /JWT expired/i.test(message)) return "session";
  // 42501 + 'unavailable': 우리 DB 함수가 '없거나 내 것이 아님'(dismiss_incident 'incident unavailable',
  // 'app unavailable' 등)에 쓰는 문장이다. 권한 문제가 아니라 대상이 없는 것으로 안내한다.
  // 문제 하나를 읽는 함수(20261128005201)만 같은 뜻으로 'incident access denied'를 준다(V2-T18).
  if (code === "42501" && (/\bunavailable$/.test(message) || message === "incident access denied")) return "missing";
  // 42501: 행 권한(RLS)·함수 실행 권한 없음('app access denied' 등).
  if (status === 403 || code === "42501") return "forbidden";
  // PGRST116: .single()로 읽었는데 행이 없음(지워졌거나 내 것이 아님).
  if (status === 404 || code === "PGRST116") return "missing";
  if (status === 429) return "limited";
  if (status >= 500 || code === "57014") return "server";
  // fetch가 응답을 받기 전에 실패했다(서버에 닿지 못함). Supabase는 이때 상태 0과 'TypeError: …' 글을 준다.
  if (status === 0 || name === "TypeError" || /^(TypeError|FetchError|AbortError):/.test(message)) return "offline";
  return "unknown";
}

const texts: Record<FailureKind, string> = {
  offline: "인터넷 연결이 끊겼거나 서버에 닿지 못했어요. 연결을 확인한 뒤 다시 시도해 주세요.",
  timeout: "서버가 20초 넘게 답하지 않았어요. 잠시 뒤 다시 시도해 주세요.",
  session: "로그인이 만료됐어요. 다시 로그인해 주세요.",
  // 읽기·저장·숨기기에 모두 쓰여 '볼 권한'이 아니라 '이 작업'으로 말한다.
  forbidden: "이 작업을 할 권한이 없어요. 로그인한 계정을 확인해 주세요.",
  missing: "찾는 내용이 없어요. 지워졌을 수 있으니 목록에서 다시 골라 주세요.",
  limited: "요청이 너무 많아요. 1분쯤 뒤에 다시 시도해 주세요.",
  server: "서버에 일시적인 문제가 있어요. 잠시 뒤 다시 시도해 주세요.",
  unknown: "잠시 뒤 다시 시도해 주세요. 계속되면 새로고침해 주세요.",
};

/** 짧은 식별 글자만(PGRST116·42501·TypeError 등). 그 밖의 값은 남기지 않는다. */
function token(value: unknown) {
  return typeof value === "string" && /^[A-Za-z0-9_]{1,32}$/.test(value) ? value : undefined;
}

/**
 * 화면에서 원문을 숨긴 실패의 단서를 콘솔에 남긴다. 어디서(where), 종류, 오류 코드, HTTP 상태, 오류 이름만.
 * 메시지·details·hint는 DB 값이나 입력이 섞일 수 있고, 주소·토큰·본문도 남기지 않는다.
 */
export function reportFailure(error: unknown, kind: FailureKind, where: string) {
  const status = Number(field(error, "status"));
  console.warn("[쉽앤핑] 요청 실패", {
    where,
    kind,
    code: token(field(error, "code")),
    status: Number.isInteger(status) ? status : undefined,
    name: token(field(error, "name")),
  });
}

/**
 * 실패를 사용자에게 보일 한 문장으로. 원문 오류(영어 DB 메시지 등)는 보이지 않고,
 * 대신 code·status·이름을 콘솔에 남긴다(reportFailure). where는 부른 곳(화면·gateway 함수 이름).
 */
export function failureText(error: unknown, online?: boolean, where = "request") {
  const kind = failureKind(error, online);
  reportFailure(error, kind, where);
  return texts[kind];
}

/**
 * 화면이 받은 실패 문장이 '로그인 만료'인지. 화면들은 failureText의 문장만 들고 있어(T149),
 * 오류 부품이 이 문장을 보고 '다시 로그인' 단추를 함께 그린다(T150, T149 제안 P4).
 */
export function isSessionText(text: unknown) {
  return text === texts.session;
}
