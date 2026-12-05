import { anyStackMemory, serverStackNotes, type StackNotes } from "./server-prompt";

export type AppStack = "unknown" | "nextjs" | "node" | "spring" | "python" | "browser" | "other";

export const appStacks: { id: AppStack; label: string }[] = [
  { id: "unknown", label: "잘 모르겠어요 — AI가 판단" },
  { id: "nextjs", label: "Next.js" },
  { id: "node", label: "Node (Express 등)" },
  { id: "spring", label: "Java Spring" },
  { id: "python", label: "Python (FastAPI·Django·Flask)" },
  { id: "browser", label: "브라우저만 / Supabase 직접 호출" },
  { id: "other", label: "기타 (Go 등)" },
];

export function stackLabel(stack: AppStack) {
  return appStacks.find(s => s.id === stack)?.label ?? appStacks[0].label;
}

// 키는 앱 종류 하나로 정한다. 잘 모르겠어요만 비어 있고, 그때만 화면에서 브라우저만/서버 있음을 고른다.
export function stackKind(stack: AppStack): "pub" | "srv" | undefined {
  if (stack === "browser") return "pub";
  if (stack === "unknown") return undefined;
  return "srv";
}

// 공개 키(sp_pub_) 요청문에만 넣는다. 서버 키 요청문에 들어가면 AI가 서버 키를 브라우저 번들에 넣을 수 있다.
export const browserPublicKeyRule = "- 키: 이 키는 공개 키라 빌드 환경 변수 접두사(VITE_SHIP_AND_PING_KEY, NEXT_PUBLIC_SHIP_AND_PING_KEY 등)를 붙여도 돼. 빌드 도구가 없는 앱이면 공개 키를 설정 파일에 둬도 돼(이 공개 키만 '코드·커밋에 직접 쓰지 마'의 예외야). 서버 키는 절대 이렇게 두지 마.";

const commitNote = "커밋한 뒤 빌드해야 버전이 맞아. 커밋하기 전에 빌드하면 이전 커밋의 해시가 들어가.";

type StackGuide = {
  who: string;
  platform: string;
  version: string;
  how?: string;
  notes?: StackNotes[];
  /** False when the stack's own method already says not to send queue_ms. */
  queueMs?: boolean;
};

const node = serverStackNotes.node;

const guides: Record<AppStack, StackGuide> = {
  unknown: {
    who: "서버가 있으면 서버의 API 요청마다, 없으면 브라우저의 저장·조회 요청마다",
    platform: '서버에서 보내면 "server", 브라우저에서 보내면 "browser"',
    version: "빌드할 때 git rev-parse --short HEAD 값을 환경 변수(예: APP_VERSION)로 넣고 그 값을 읽어. Vercel이면 VERCEL_GIT_COMMIT_SHA 앞 7자리를 써.",
    how: `먼저 레포를 보고 앱 종류를 판단해. 판단한 종류를 한 줄로 먼저 알려 줘.
- next.config.* → Next.js: app/ 또는 src/app이면 route handler(route.ts), pages/api 또는 src/pages/api면 API 라우트 handler만 계측하고 키에 NEXT_PUBLIC_ 같은 브라우저 노출 접두사를 붙이지 마.
- package.json에 express·fastify·koa·nest → Node 서버
- pom.xml·build.gradle에 spring-boot → Java Spring
- requirements.txt·pyproject.toml에 fastapi·django·flask → Python 서버
- go.mod → Go 서버
- 서버 코드 없이 @supabase/supabase-js나 fetch만 쓰는 화면 → 브라우저만(공개 키, 아래 서버 기록 생략)
서버와 브라우저가 한 레포에 있으면 서버만 계측해. 그 종류에서 흔히 쓰는 미들웨어·핸들러 감싸기 방식으로 아래 규칙을 지켜.`,
    // T107: 언어를 고르지 않으면 메모리 측정법이 하나도 없었다(시험 앱은 macOS ps RSS를 골랐다).
    notes: [{ memory: anyStackMemory }],
  },
  nextjs: {
    who: "서버의 route handler(app/**/route.ts 또는 pages/api) 요청마다",
    platform: '"server"',
    version: "next.config.*에서 빌드할 때 git rev-parse --short HEAD 결과를 SHIP_AND_PING_VERSION 같은 환경 변수로 넣고 읽어. Vercel이면 VERCEL_GIT_COMMIT_SHA 앞 7자리를 써.",
    how: `- 키: 이름은 SHIP_AND_PING_KEY 그대로 쓰고 NEXT_PUBLIC_ 접두사를 붙이지 마 — 붙이면 키가 브라우저 번들에 들어가. 키를 읽는 파일 맨 위에 import "server-only"를 넣어.
- 계측: route.ts의 GET·POST 등 export를 감싸는 함수(예: withShipAndPing(route, handler))로 각 핸들러를 감싸. 진입 때 performance.now()로 재고 반환한 Response의 status를 기록해. 예외면 status 500, error_message에 err.name을 넣고 다시 던져. request.signal의 abort는 aborted야. route는 폴더 경로의 [id]를 :id로 바꾼 형태이고 queue_ms는 빼. pages/api면 (req, res) handler를 같은 방식으로 감싸고 res.statusCode를 기록해. middleware·Edge 런타임·브라우저 코드는 계측하지 마.
- 시작 시 1회: instrumentation.ts의 register()에서 process.env.NEXT_RUNTIME === "nodejs"일 때만 전송 타이머·feature-map·profile·서버 기록을 등록하고, 개발 모드 중복 등록은 globalThis 플래그로 막아.
- 종료: next start가 SIGTERM을 직접 처리해서 아래 정상 종료 규칙을 다 지킬 수 없어. process.once("SIGTERM")에서 남은 기록을 2초 안에 보내는 정도만 하고, 잃는 양을 줄이려면 전송 주기를 10초로 줄여. Vercel 같은 서버리스면 타이머가 멈추니 next/server의 after()로 응답 뒤에 쌓인 기록을 보내고 서버 기록은 생략해.`,
    notes: [{ inFlight: node.inFlight, startedAt: node.startedAt, sampler: node.sampler }],
    // 계측 방법에서 "queue_ms는 빼"라고 하므로 queue_ms 측정 규칙은 넣지 않는다.
    queueMs: false,
  },
  node: {
    who: "서버의 API 요청마다",
    platform: '"server"',
    version: "배포할 때 git rev-parse --short HEAD 값을 환경 변수 APP_VERSION으로 넣고 읽어. Render면 RENDER_GIT_COMMIT, Vercel이면 VERCEL_GIT_COMMIT_SHA 앞 7자리를 써.",
    how: `- 계측: 앱 최상단 미들웨어에서 시작 시각을 재고, 응답이 끝날 때 route는 실제 주소가 아니라 라우터의 패턴(Express면 req.baseUrl + req.route.path)으로 기록해. 매칭되지 않은 요청은 경로의 숫자·ID를 :id로 바꿔.
- 종료: process.once("SIGTERM")에서 server.close()로 새 요청을 멈추고 아래 정상 종료 규칙을 지켜.`,
    notes: [node],
  },
  spring: {
    who: "서버의 API 요청마다",
    platform: '"server"',
    version: "빌드할 때 git 짧은 해시를 넣어(gradle-git-properties나 git-commit-id-maven-plugin의 git.commit.id.abbrev, 또는 환경 변수 APP_VERSION). Render면 RENDER_GIT_COMMIT 앞 7자리를 써.",
    how: `- 계측: Tomcat Valve(또는 가장 앞의 Filter)에서 재고, route는 HandlerMapping.BEST_MATCHING_PATTERN_ATTRIBUTE의 패턴으로 기록해. 예외는 처리된 오류도 오류 클래스의 짧은 이름(getSimpleName)만 error_message에 넣어.
- 종료: server.shutdown=graceful을 켜고 종료 콜백(SmartLifecycle stop 또는 @PreDestroy)에서 아래 정상 종료 규칙을 지켜.`,
    notes: [serverStackNotes.spring],
  },
  python: {
    who: "서버의 API 요청마다",
    platform: '"server"',
    version: "배포할 때 git rev-parse --short HEAD 값을 환경 변수 APP_VERSION으로 넣고 읽어. Render면 RENDER_GIT_COMMIT 앞 7자리를 써.",
    how: `- 계측: FastAPI·Starlette는 ASGI 미들웨어, Django는 미들웨어, Flask는 before_request/teardown_request로 재. route는 패턴으로 기록해(FastAPI request.scope["route"].path, Django request.resolver_match.route, Flask request.url_rule.rule).
- 종료: 서버의 종료 훅(FastAPI lifespan 종료, gunicorn worker_exit)에서 아래 정상 종료 규칙을 지켜.`,
    notes: [serverStackNotes.python],
  },
  browser: {
    who: "브라우저의 저장·조회 요청(fetch·supabase-js 호출)마다",
    platform: '"browser"',
    version: "빌드 도구의 공개 환경 변수(Vite면 define이나 VITE_APP_VERSION)에 빌드할 때 git rev-parse --short HEAD 값을 넣어. Vercel이면 VERCEL_GIT_COMMIT_SHA, Netlify면 COMMIT_REF 앞 7자리를 써. 빌드 도구가 없는 앱이면 배포 버전 번호(또는 커밋 해시)를 설정 파일 상수로 두고 배포할 때마다 바꿔.",
    how: `- 계측: fetch를 감싸거나 supabase-js 호출 결과마다 기록해. route는 테이블·함수 이름 형태(예: /rest/v1/todos, /rpc/save_todo)로 쓰고 필터·쿼리 값은 빼. 시간은 요청 시작부터 응답 본문 완료까지야. queue_ms와 서버 지표는 보내지 마.
- 페이지를 떠날 때(pagehide·visibilitychange hidden) fetch의 keepalive로 인증 헤더를 유지해 남은 기록을 보내.
- 프로필은 아는 값(language·framework·hosting·database)만 보내.`,
  },
  other: {
    who: "서버의 API 요청마다",
    platform: '"server"',
    version: "배포할 때 git rev-parse --short HEAD 값을 환경 변수 APP_VERSION으로 넣고 읽어.",
    how: "- 그 언어에서 흔히 쓰는 미들웨어·핸들러 감싸기 방식으로 계측해. 아래 Go 예시를 참고하고, 다른 언어면 같은 원리로 옮겨. route는 라우터 패턴으로 기록해.",
    notes: [serverStackNotes.go],
  },
};

export function stackGuide(stack: AppStack) {
  return { ...guides[stack], commitNote };
}
