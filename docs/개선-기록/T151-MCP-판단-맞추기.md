# T151 MCP get_incident 판단을 웹과 맞추기

## 확인한 것

MCP `get_incident`는 구조화 값만 주는 도구가 아니다. Worker `worker/src/mcp.js`가 DB `public.mcp_read` → `private.ai_incident` 결과를 웹과 같은 `buildIssuePrompt`(`web/src/issue-prompt.ts`)에 넣어 `investigation_prompt` 문장을 만든다. 그래서 문장 규칙은 이미 웹과 같은 코드이고, 차이는 전부 **넣는 값**에서 났다. 웹은 `web/src/incident-view.ts`의 `issueContext`가 `metric_at_open`과 `incident_prompt_context`에서 값을 꺼내 넘기는데, MCP는 그중 일부만 받았고 받은 값도 이름이 달라(`queue_ms`와 `queueMs`) 옮겨지지 않았다.

## 비교 표

| 입력 | 웹에 있음 | MCP에 있음(T151 전) | 차이 | T151 뒤 |
|---|---|---|---|---|
| 사건 종류·상태·열린 시각·닫힌 시각 | 있음 | 있음 | 없음 | 같음 |
| 기능 이름·경로·실패 단계·오류 예시 5개(종류·이름) | 있음 | 있음 | 없음 | 같음 |
| 버전 목록·확인 상태(mode)·3건 연속 실패 | 있음 | 있음 | 없음 | 같음 |
| 감지 근거 숫자(total·failures·p50·평소 p50/p95·window·unconfirmed) | 있음 | 있음 | MCP는 최악 값이 있으면 최악 값을 먼저 씀 | 맞춤(수정1: 감지 시점 값 우선) |
| 최악 p50 `worst` | 있음 | 없음 | 느림 근거 줄의 '최악' 값이 빠짐 | 맞춤(수정1: `worst_p50`) |
| 기능 method | 있음 | 없음 | GET 기능에도 부하 확인에서 늘 '재생하지 마'를 씀 | 맞춤(수정1) |
| 요청량 비교 `openingRpm`·`currentRpm`·`volumeQuiet`·`volumeRecovering`·`volumeUnverified` | 있음 | 없음 | 상태 줄이 요청량 문구 대신 '문제가 생겼어요' 계열, 요청량 비교 줄이 빠짐 | 맞춤(수정1: `volume_comparison`) |
| 같은 원인 과부하 수 `sameCauseCount` | 있음 | 없음 | '함께 열린 N건은 같은 원인' 줄이 빠짐 | 맞춤(수정1) |
| 실패 기준 `failure_rule`(4xx 급증·새 오류) | 있음 | 없음 | MCP는 4xx 급증을 '종류 불명', 새 오류를 일반 실패로 판단 | 맞춤 |
| 4xx 급증 근거 `client_error_basis`·대표 상태 `http_status` | 있음 | 없음 | 근거 문장·'바뀐 요청 형식' 제목이 빠짐 | 맞춤 |
| 서버 연결 여부 `server_connected` | 있음 | 없음 | 브라우저 앱에도 top·vmstat 서버 점검을 시킴, aborted 설명이 갈림 | 맞춤 |
| 느림 기준 `slow_rule`·`baseline_samples`·`floor_ms` | 있음 | 없음 | 과부하(saturation) 판단과 임시 기준 문장이 빠짐 | 맞춤 |
| 처리 전 대기·평균·처리 중 요청·감지 분 CPU·steal | 있음 | 숫자는 있으나 이름이 달라 안 넘어감 | 서버 자원 판단과 대기 문장이 빠짐 | 맞춤(수정1: 웹처럼 감지 시점 값, 대기만 없으면 최악 값) |
| 응답 멈춤 `stall`(확신·완료 수·동시 급감) | 있음 | 숫자 일부만 | 멈춤 요청 줄·스레드 덤프 순서가 빠짐 | 맞춤 |
| 바깥 확인 `source`·`external_probe` | 있음 | 없음 | 바깥 확인 해결 기준·시간 초과 횟수가 빠짐 | 맞춤 |
| 새 앱 멈춤 `silence_basis` | 있음 | 없음 | 10분 끊김 문장이 빠짐 | 맞춤 |
| 배포 시점(연 버전 첫 기록·이전 버전 유무) | 있음 | 없음 | 배포 직후 4xx 급증이 확신 높음이 아니라 보통 | 맞춤 |
| prompt context(요청량 비교·분 단위 흐름·외부 호출 비중·5xx/4xx 집계·DB 지연·CPU 높음·인증 급증·키 교체·메모리 흐름·앱 프로필) | 있음 | 없음 | 외부 서비스·DB·메모리·인증·과부하 판단이 거의 늘 '종류 불명' | 맞춤 |
| 동시 장애 목록(다른 기능, ±10분) | 있음 | 없음 | 여러 기능 동시 느림(트래픽) 판단과 '동시 장애' 줄이 빠짐 | 맞춤(수정1: `related`, 요청문에만 쓰고 응답에서 지움) |
| 사건 구간 CPU·steal 최대값(`incident_server_context`) | 있음 | 없음 | 과부하 문장의 최대값 한 줄 | 남음 |
| 다른 최근 버전·1시간 안 배포 없음 | 있음 | 없음 | 다른 최근 버전이 없으면 거짓으로 읽혀 외부 지연 '문제 직전에 새 버전이 관측되지 않았어요'를 잘못 씀, 과부하 선택지 문구 | 맞춤(수정1: `other_recent_version`·`no_recent_deployment`) |
| 오류 예시의 HTTP 상태(401·403 표시) | 있음 | 없음 | 이름 없는 인증 오류 한 줄 표기 | 남음 |

## 바꾼 것

1. 새 마이그레이션 `supabase/migrations/20261220000100_T151_mcp_incident_parity.sql`
   - `private.ai_incident`: 기존 키는 그대로 두고 `failure_rule`, `client_error_basis`, `slow_rule`, `source`, `silence_basis`, `server_connected`, `stall`, `external_probe`, `opened_version`, `version_first_seen`, `had_previous_version`을 더했다. `evidence`에는 `http_status`, `baseline_samples`, `floor_ms`, `threshold`를 더했다.
   - `private.mcp_prompt_context(incident)`: 대시보드와 같은 `public.incident_prompt_context`를 그 앱 소유자 클레임으로 잠시 바꿔 부르고 되돌린다. 실패하면 null을 돌려줘 get_incident는 계속 응답한다.
   - `public.mcp_read`: 20261205000200 본문과 같고, get_incident에 `prompt_context`만 더한다.
2. `worker/src/mcp.js`: 새 값을 웹 `issueContext`와 같은 이름(`newError`, `clientSurge`, `clientBasis`, `clientStatus`, `saturation`, `slowRule`, `queueMs` 등)으로 옮겨 `buildIssuePrompt`에 넣는다. `prompt_context`는 요청문을 만든 뒤 응답에서 지우고, `opened_version`은 `versions`처럼 가린다.
3. 기능명세 T89 문단의 '알려진 차이'를 T151 내용으로 바꿨다.

### 수정1 (PR #135 검수 지적)

- `private.ai_incident`의 `evidence`를 웹 `issueContext`처럼 감지 시점(`metric_at_open`) 값 먼저 읽게 바꿨다. 처리 전 대기(`queue_ms`·`queue_pct`)만 감지 값이 없을 때 최악 값을, 끊김 횟수(`interruptions`)는 최악 값을 먼저 쓴다(웹과 같은 출처).
- 새 `private.mcp_prompt_extra(incident, context)`: 웹이 대시보드 목록에서 계산하는 값을 DB에서 같은 규칙으로 계산한다. `method`, `worst_p50`, `other_recent_version`, `no_recent_deployment`, `same_cause_count`, `related`(다른 기능 사건 최대 5건, 이름·종류·감지/최악 숫자만), 대시보드 해결 확인과 같은 `volume_comparison` 값(`opening_rpm`·`current_rpm`·`volume_*`).
- `private.mcp_prompt_context`를 `create or replace`로 바꿨다.
- `worker/src/mcp.js`는 새 값을 웹 이름으로 옮기고, `related`는 `prompt_context`처럼 요청문을 만든 뒤 응답에서 지운다. 옛 DB에서는 키가 없어 지금과 같이 동작한다.
- **고른 방법과 다른 선택지**: (가) AI 실행기(`ai_runner_prompt`)처럼 사건·버전·해결 확인 목록 전체를 넘겨 Worker에서 `issueContext`를 그대로 부르는 방법, (나) DB에서 결과만 계산해 넘기는 방법을 비교했다. (가)는 계산 규칙이 한 곳에만 있어 갈라질 일이 없지만, 다른 사건의 `metric_at_open` 원문(앱이 보낸 값이 섞일 수 있음)과 버전 목록 원문이 MCP 응답 경로에 들어오고 응답이 커진다. (나)는 규칙을 SQL로 한 번 더 쓰지만 응답 표면이 숫자·허용값·불리언으로만 늘어난다. MCP는 외부 AI 클라이언트에 그대로 나가는 경로라 (나)를 골랐고, 갈라짐은 아래 글자 비교 시험(웹 쪽을 `issueContext`로 만든다)과 pgTAP로 잡는다.

### 고른 방법과 다른 선택지

- **prompt context를 소유자 클레임으로 읽기**와 **ai_incident에 server_connected만 더하기**를 비교했다. server_connected만 넘기면 `buildIssuePrompt`가 context가 있다고 보고 "평소 기록 부족 → 사건 중 기록 부족", "5xx 집계 미확인" 줄을 넣는다. 기록이 없다는 뜻으로 잘못 읽혀 고르지 않았다. 또 외부 호출·DB·메모리 판단은 context 없이는 웹과 맞출 수 없다. 클레임을 잠시 바꾸는 방식은 AI 실행기(`ai_runner_prompt`, 20261214000100)가 이미 쓰고 시험한 방식이다. 본문을 복사하지 않으므로 앞으로 context가 바뀌어도 MCP가 따로 갈라지지 않는다.
- **context를 응답에 그대로 두기**와 **요청문만 만들고 지우기**를 비교했다. context에는 분 단위 흐름의 버전 원문과 앱 프로필 글이 들어 있다. 응답 표면을 넓히지 않고 기존 키 계약을 지키려고 지웠다. 앱 프로필 글은 DB에서 `private.ai_text`로도 가린다.
- **웹 `issue-prompt.ts`를 고쳐 context가 없을 때 줄을 빼기**도 생각했지만 T150이 같은 파일을 고치는 중이고, 이 작업은 웹 파일을 고치지 않기로 했다.

## 가림과 권한

- 새 문자열 키는 정해 둔 값만(`failure_rule` 두 값, `client_error_basis` 두 값, `slow_rule` 다섯 값, `source` 두 값) 또는 짧은 영문 소문자 형식(`silence_basis`)만 내보낸다. 숫자는 jsonb number만, `stall.peer_drop`은 boolean만 통과한다. 앱이 보낸 글자는 새로 나가지 않는다.
- `mcp_read`는 여전히 service_role만 부를 수 있고, 키가 묶인 앱의 사건만 읽는다. `mcp_prompt_context`는 누구에게도 실행 권한이 없고 `mcp_read` 안에서만 불린다. 빌린 클레임은 같은 함수 안에서 되돌리고, 오류가 나도 하위 트랜잭션이 되돌린다.
- 수정1의 `mcp_prompt_extra`·`mcp_peer_metric`도 누구에게도 실행 권한이 없다. 이웃 사건은 키가 묶인 앱 안에서만 고르고, 기능 이름은 `private.ai_text`로, 숫자는 jsonb number만, `slow_rule`은 다섯 값만 남긴다. method는 영문 대문자만 내보낸다.
- AI 실행기 1단계 문맥(`ai_job_context`)도 `ai_incident`를 쓰므로 같은 새 키를 받는다. 실행기는 이미 `ai_runner_prompt`로 같은 값을 받고 있어 새로 넓어지는 범위는 없다.

## 시험

- `web/mcp.test.ts`: 4xx 급증, 새 오류, 느림만(임시 기준), 과부하, 서버 없음, context가 null인 서버 없음, 배포 직후 4xx 급증 7개 사례에서 MCP 요청문이 웹과 같은 요청 줄·판단·다음 단계를 쓰는지, `prompt_context`가 응답에 남지 않는지 본다.
- 수정1: 글자 비교 시험은 웹 쪽 기대값을 대시보드 모양(사건·이웃 사건·버전·prompt context·해결 확인)에서 `issueContext`로 만든다. 사례는 4xx 급증(감지 뒤 더 나빠짐·요청량 줄어듦), 과부하(GET·같은 원인 3건·동시 장애), 응답 멈춤(최악 값의 멈춤·끊김), 외부 지연(30분 안에 다른 버전), 여러 기능 함께 느림(요청 4배) 5개다. `mcp.js`에서 `otherRecentVersion`·`related`를 빼면 3개가 실패하는 것을 확인했다. MCP 쪽 행은 여전히 DB가 만든 값이 아니라 SQL 규칙대로 쓴 fixture이고, SQL이 그 값을 만드는지는 pgTAP가 본다.
- `supabase/tests/mcp_incident_parity.sql`: 실패만(새 오류), 느림만, 4xx 급증, 과부하, 응답 멈춤·바깥 확인, 엉뚱한 값, 서버 키 없음과 있음, 배포 시점, 빌린 클레임 되돌림, 다른 사람 앱 404, 보조 함수 권한을 본다. 수정1로 감지 시점 evidence·`worst_p50`·method·끊김 최악 값 우선·요청량 비교·다른 최근 버전·같은 원인 수·동시 장애 5건 제한과 가림을 더했다.

## 남은 차이

비교 표의 '남음' 두 줄이다. 사건 구간 CPU·steal 최대값은 `incident_server_context`를 같은 클레임 빌리기로 읽으면 넣을 수 있지만, 과부하 판단(이미 감지 분 CPU·대기로 정해짐) 뒤의 참고 줄 하나라 이번에는 넣지 않았다. 오류 예시의 HTTP 상태는 `ai_incident`의 `errors` 모양을 바꿔야 해서 남겼다.

수정1에서 `evidence` 값이 감지 시점 우선으로 바뀌었다. 키 이름은 같지만, 감지 뒤 더 나빠진 사건에서 MCP 클라이언트가 읽는 `evidence.p50`·`total`·`failures`가 최악 값에서 감지 값으로 바뀐다. 최악 p50은 `worst_p50`으로 따로 읽는다. 웹 대시보드와 같은 숫자를 보이려는 것이 이 PR의 목적이라 이 변화를 받아들였다.

## 운영 적용 순서 (매니저가 사용자 승인 뒤)

1. **Worker 먼저 배포**한다. 새 `mcp.js`는 DB가 옛 버전이어도 새 키가 없으면 지금처럼 동작한다.
2. 그다음 **DB 마이그레이션** `20261220000100_T151_mcp_incident_parity.sql`을 적용한다. 순서를 거꾸로 하면 옛 Worker가 새 키를 모르고 그대로 내보내는 틈이 생긴다: `prompt_context`(분 단위 흐름의 버전 원문·앱 프로필 글 포함), `displayVersion`으로 가리지 않은 `opened_version` 원문(같은 응답의 `versions`는 가려지는데), `version_first_seen`, 다른 기능 사건 목록 `related`.
3. 적용 뒤 MCP 키로 열린 사건 하나를 `get_incident`로 읽어 `failure_rule`·`server_connected`가 있고 `prompt_context`가 없는지 본다.
4. 웹(Cloudflare Pages)은 바뀐 것이 없어 배포하지 않아도 된다.
