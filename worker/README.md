# 쉽앤핑 수집 Worker

`POST /v1/ingest`는 한 앱·버전의 묶음을 읽어 주소·메서드·UTC 5분별 통계와 정제한 오류 예시, 깊게 보기 시도를 만든다. 본문은 65,536바이트, `records`는 100건까지 받는다.

## 설치와 실행

rust-toolchain.toml로 고정한 Rust 1.99.1와 Node.js/npm, 벤치마크용 Python 3을 사용한다. 다음 명령은 `worker/`에서 실행한다.

```sh
rustup component add rustfmt clippy
rustup target add wasm32-unknown-unknown
cargo install worker-build --version 0.9.0 --locked
cargo fmt --check
cargo clippy --locked -- -D warnings
cargo test --locked
worker-build --release
npx --yes wrangler@4.173.1 dev --local --var INGEST_DRY_RUN:true
```

다른 터미널의 `worker/`에서 아래 명령으로 현재 시각의 합성 묶음을 전송한다. 스크립트가 모든 응답의 `accepted=100`, `dropped=0`을 확인하고 HTTP 왕복 시간을 출력한다.

```sh
cargo build --release --example bench
python3 bench_http.py --ascii
python3 bench_http.py
```

HTTP 통합 테스트는 빌드된 Wasm과 로컬 가상 RPC를 사용한다. `worker-build --release` 후 실행한다.

```sh
npm install --prefix target/workerd --no-save workerd@1.20261123.1
cargo test --locked --test http -- --ignored
```

## 수신과 저장

공통 필드는 `spec="sp-1"`, UUID `batch_id`, `app_version`, `platform`, RFC 3339 `sent_at`, 배열 `records`다. 각 원소는 `type`으로 `request`, `attempt_start`, `attempt_result`를 구분한다. 요청은 대문자 HTTP 메서드와 정수 밀리초를 사용한다. HTTP 응답 전 예외는 `status=0`으로 표현한다. 4xx는 사용자 오류로만 세고 그 밖에 5xx·예외·오류 종류가 있는 요청은 실패로 센다. 히스토그램 각 구간은 상한을 포함한다.

키 형식 오류는 401, JSON·묶음 공통 필드 오류는 400, 상한 초과는 413이다. 개별 기록의 필드가 잘못됐거나 수신 시각 기준 ±24시간을 벗어나면 그 기록만 `dropped`에 더한다. 브라우저 키로 보낸 서버 출처 결과도 버린다.

두 엔드포인트 모두 Authorization의 Bearer 키로 인증한다. `/v1/ingest`에서 `text/plain` JSON은 헤더가 없을 때 최상위 `key`의 수집 키로도 인증한다. 브라우저는 페이지를 떠날 때 `sendBeacon`으로 보낼 수 있다. 본문으로 서버 키를 사용하면 400을 반환한다.

POST /v1/feature-map은 route, method, name을 가진 배열을 받는다. 최대 200개이며 배열 전체를 검증하고 이름과 주소를 정제한 뒤 suggest_feature_map에 제안만 저장한다. 성공은 202와 accepted·dropped 건수, 개별 항목 오류는 400이다.

Worker는 키의 SHA-256 해시로 `lookup_key_access`를 호출한다. `service_role`만 실행할 수 있고, 유효한 키면 `{app, origins}`(origins는 공개 키 앱이 ‘이 웹 주소에서 온 기록만 받기’를 켜고 허용 출처를 적었을 때만), 아니면 null을 반환한다. origins가 있으면 `POST /v1/ingest`만 `Origin`을 스킴+호스트+포트(소문자·기본 포트 생략)로 맞춰 그 목록과 비교하고, 없으면 앱별 한도를 쓰기 전에 403 `origin denied`를 반환한다. `/v1/feature-map`·`/v1/profile`은 출처를 보지 않는다([ADR](../docs/adr/2026-12-01-public-key-origin.md)). DB에 `lookup_key_access`가 아직 없으면(PostgREST 404 `PGRST202`) 옛 `lookup_key_app`으로 앱만 찾아 출처 검사 없이 받으므로, DB와 Worker를 어느 순서로 배포해도 수집이 멈추지 않는다. isolate는 성공(출처 포함)을 5분, 실패를 60초간 보관한다. UTC 분마다 실패한 인증 100회까지 허용하며 이후 새 조회 요청에 429를 반환한다. DB 장애는 503을 반환한다. 저장 RPC는 `lock_key`로 폐기·만료를 다시 검사한다.

두 경로는 앱별로 UTC 분당 20묶음, UTC 하루 2,000묶음의 한도를 공유한다. 검증된 묶음은 저장 직전에 한도를 사용한다. 초과하면 429와 다음 창까지의 초를 Retry-After에 담는다. isolate 재시작과 병렬 isolate 때문에 이 값은 근사치다.

SUPABASE_URL과 SUPABASE_SECRET_KEY가 모두 비어 있고 INGEST_DRY_RUN=true인 로컬 실행에서는 RPC를 생략하고 키 해시별로 한도를 센다. 나머지 설정 누락은 503이다.

측정 결과와 재현 절차는 [BENCH.md](BENCH.md)에 있다.

## 알림 발송과 슬랙 연결

| 환경값 | 쓰임 |
|---|---|
| WEB_ORIGIN | 회원용 Pages의 HTTPS 기본 주소. 문제 링크와 OAuth 복귀에 사용한다. |
| SLACK_CLIENT_ID | incoming-webhook 권한을 신청한 슬랙 앱의 클라이언트 ID |
| SLACK_CLIENT_SECRET | 코드 교환용 비밀값. Worker secret으로 등록한다. |
| SMTP_USER, SMTP_PASSWORD | Gmail 주소와 앱 비밀번호(Worker secret). 둘 다 있으면 메일을 Gmail SMTP로 보낸다. |
| SMTP_HOST, SMTP_PORT | 선택. 기본 `smtp.gmail.com`, `465`(암묵적 TLS). 포트 25는 Workers에서 막혀 있다. |
| RESEND_API_KEY | SMTP 설정이 없을 때 쓰는 Resend 발송용 Worker secret |
| MAIL_FROM | 발신 주소. SMTP에서는 없거나 `@resend.dev` 주소면 `SMTP_USER`를 쓰고, 표시 이름은 "쉽앤핑"이다. |

메일 전송은 [src/mail.rs](src/mail.rs) 한 곳에서 한다. SMTP는 EHLO → AUTH PLAIN → MAIL FROM → RCPT TO → DATA → QUIT 순서로 대화하고, 한글 제목은 RFC 2047(UTF-8 base64), 본문은 Resend에 보내던 텍스트·HTML을 multipart/alternative base64로 담는다. 실패 로그에는 단계와 응답 코드만 남긴다. 운영 전환 절차는 [배포 문서](../docs/deploy.md#worker-메일을-gmail-smtp로-바꾸기--사람)에 있다.

슬랙 앱에 Worker의 `/v1/slack/callback` HTTPS 주소를 등록한다. S9에서 로그인을 확인하고 연결을 시작하면 해당 탭과 회원 앱에 10분간 유효한 일회용 state가 생긴다. 연결 정보는 Vault에 저장한다.

매분 판정 후 최대 10개를 선점한다. 슬랙 메시지는 같은 워크스페이스·채널 단위로 합친다. 폐기된 연결은 다음 발송부터 로그인 이메일로 대신 보낸다. 이메일은 UTC 하루 전체 90회·회원당 20회까지 발송을 시도하고, 초과분은 다음 UTC 자정(한국 오전 9시)부터 수신자별로 모아 보낸다. 메일 비밀값이나 발신 주소가 없으면 이력에 ‘설정 필요’를 기록한다.

## AI 조사 실행기

결정과 이유는 [AI 비서 A단계 ADR](../docs/adr/2026-12-08-ai-agent-stage-a.md)에 있다. 코드는 [src/investigate/](src/investigate/)(JS)이고, [src/entry.js](src/entry.js)의 `scheduled`가 [src/schedule.js](src/schedule.js)의 `scheduleTarget`으로 Cron `*/1 * * * *`만 이 실행기로 보낸다(T145에서 판단만 따로 빼 시험한다). 나머지 Cron은 그대로 Rust([src/cron.rs](src/cron.rs))가 맡는다.

T144(2026-12-17)에 2분마다(`*/2`)에서 1분마다로 바꿨다. T143 재시험에서 문제가 열린 뒤 첫 AI 호출까지 2분, 503 뒤 다시 부를 시각을 넘긴 뒤에도 다음 회차까지 약 2분을 기다렸기 때문이다. 판정 Cron `* * * * *`와 같은 시각에 돌지만 표기를 `*/1`로 달리 둔 별도 트리거라 호출·CPU·서브요청 50개를 따로 받는다(판정 쪽 `3 + 앱 + 4×알림 ≤ 50` 예산은 그대로다). `scheduleTarget`은 이 문자열과 정확히 같을 때만 실행기로 보낸다. 두 표기가 합쳐지지 않고 각각 매분 실행되는 것은 2026-12-17 운영에서 확인했다(Cron 식을 바꾼 배포는 반영에 최대 15분, [배포 문서](../docs/deploy.md#cron-식을-바꿔-배포할-때--사람)). 할 일이 없는 회차는 `claim_ai_job` RPC 두 번(호출 단계, 수집 단계)만 하고 끝난다.

| 파일 | 하는 일 |
|---|---|
| `index.js` | 실행마다: `claim_ai_job('call')`이 있으면 ② AI 호출, 없으면 `claim_ai_job('collect')`로 ① 수집. 수집을 저장했으면 같은 실행에서 `claim_ai_job('call')`을 다시 불러 ② 호출까지 한다(T141) |
| `select.js` | 금지 파일 목록, 검색어 뽑기, 후보 순서(배포 비교와 검색에 같이 나온 파일 → 비교 → 검색, 스택 진입 경로는 가중치), 줄 구간 고르기와 상한 |
| `redact.js` | 비밀값 가리기(`[가림:종류]`, 줄 수 유지). 따옴표 값(`password = "…"`)과 설정 파일 모양의 따옴표 없는 값(YAML `password: x`, properties·`.env` `API_KEY=x`, `export`, compose `- X_TOKEN=x`)을 가리고, 코드 대입(`getSecret()`, `os.environ[…]`, `process.env.X`, 끝의 `,`·`;`)과 참조(`${…}`, `$X`)는 남긴다. 2000자가 넘는 줄은 통째로 `[가림:긴 줄]`. 시험 값 목록은 [tests/secret-shapes.json](tests/secret-shapes.json) |
| `prompt.js` | 고정 지시문(`PROMPT_VERSION`), 응답 형식, 무작위 16자 경계로 감싼 사용자 몫 |
| `report.js` | 응답 검사: 알려진 칸만, 길이 자르기, 근거는 보낸 파일·줄 구간 안만(없으면 확신도 low) |
| `model/index.js`, `model/gemini.js` | 교체 가능한 AI 호출 `{ name, model, investigate({ system, user, schema, timeoutMs }) }`. 도구 선언·코드 실행·검색 연결 없음 |
| `issue.js` | 대시보드·MCP와 같은 요청문(`web/src/issue-prompt.ts` `buildIssuePrompt`)과 주입 문장 검사(`isStrong`)를 entry.js에 넘긴다 |

### 단계와 예산

| 단계 | 순서 | 서브요청(최대) |
|---|---|---|
| ① 수집 | 잡기 → 허용 목록 → 설치 토큰(레포 하나·읽기, 응답 id 확인) → `ai_runner_context` → `ai_runner_prompt`(T130, 대시보드와 같은 요청문 재료) → 배포 비교 1 → 코드 검색 최대 3 → 파일 최대 8(contents JSON, 일반 파일이고 응답 경로가 같을 때만 — 심볼릭 링크는 `symlink`로 제외) → 금지 파일·개인 키 제외 → 보낼 줄 고르기 → 그 줄만 가리기 → 요청문 만들기·가리기 → `save_ai_collection` | 잡기 2 + 토큰 1 + 문맥 2 + 비교 1 + 검색 3 + 파일 8 + 저장 1 = 18. 토큰이 404면 `GET /app` 1 + `fail_ai_job` 1로 그 자리에서 끝나 5 |
| ② AI 호출 | 잡기 → 허용 목록 → 사본 해시 확인 → 설치 토큰으로 접근 확인(GitHub는 읽지 않음) → `start_ai_call`(전체 하루 한도, 묶인 문제가 모두 닫혔으면 skipped `closed`, 호출 수 `calls` 세기) → 저장된 사본 그대로 Gemini → `note_ai_call`(걸린 시간·생각 토큰, T131) → 응답 검사 → `finish_ai_job` 또는 `fail_ai_job` | 잡기 1 + 토큰 1 + 호출 기록 1 + AI 1 + 수치 1 + 끝 1 = 6. 토큰이 404면 `GET /app` 1 + `fail_ai_job` 1로 끝나 4. 무료 등급 한도 50 안 |
| ①→② 이어 하기(T141) | ① 수집을 저장한 실행이 다음 Cron을 기다리지 않고 바로 잡기 → ② 호출. 호출 예산 120초는 수집이 끝난 뒤 새로 잰다 | 18 + 6 = 24. `GET /app`은 토큰이 404일 때만 부르고 그때 ②는 4로 끝나므로 이보다 늘지 않는다. 다른 문서(배포 문서, 개선 기록)는 여유를 두고 최대 25로 적는다. 벽시계 최대 25초 + 120초 = 145초(Cron 한도 15분) |

- **배포 순서(T131)**: DB 마이그레이션(`20261214000200_T131_ai_runner_group.sql`)을 먼저 올리고 Worker를 다음에 배포한다. 반대로 하면 새 Worker의 `note_ai_call`이 404를 받는다. 이 기록은 실패해도 로그 `ai_note_error status=404` 한 줄만 남기고 보고서 저장은 계속하므로 조사는 막히지 않지만, 그동안의 호출 수치가 DB에 남지 않는다. 또 옛 DB는 잡을 때마다 `attempts`를 세어 두 번째 잡기에서 끝내므로 T131의 다시 시도 고침(아래 재시도)이 적용되지 않는다. DB를 먼저 올려도 옛 Worker(45초 제한)는 그대로 동작한다. 옛 Worker는 `attempts`로 다시 시도를 정하고 새 DB는 호출 단계 잡기를 4번까지 허용하므로, 시간 초과는 전처럼 한 번 다시 부른다. 묶기·닫힌 문제 건너뛰기는 DB만으로 바로 켜진다. **배포 순간 한 번만 생기는 동작**: 마이그레이션을 올릴 때 이미 `calling`인 job은 옛 `start_ai_call`로 호출했어도 새 열 `calls`가 0으로 시작한다. 그래서 그 job은 잠금이 풀린 뒤 호출을 두 번 더 할 수 있다(그 job만 최대 세 번, 하루 호출도 그만큼 쓴다). 잡기 4번 상한이 있어 끝없이 돌지는 않는다. 그 뒤 새로 잡히는 job은 처음부터 `calls`로 센다. 배포 뒤 확인은 아래 운영자 확인의 `call_log` 쿼리로 한다.
- **배포 순서(T130)**: DB 마이그레이션(`20261214000100_ai_runner_prompt.sql`)을 먼저 올리고 Worker를 다음에 배포한다. 반대로 하면 ① 수집이 없는 RPC `ai_runner_prompt`를 불러 PostgREST 404를 받는다. 이때 로그에 `ai_runner_error stage=collect … status=404`가 남고, job은 잠금이 지나 두 번 더 잡힌 뒤 `failed`(`reason=attempts`)로 끝난다. 이 RPC에는 `lookup_key_access`처럼 옛 함수로 돌아가는 길이 없다. 그사이 생긴 문제는 원인 보고서를 받지 못한다. DB를 먼저 올려도 옛 Worker는 새 함수를 부르지 않으므로 영향이 없다.
- **벽시계(T131)**: ① 수집 실행은 25초, ② AI 호출 실행은 120초 안에 끝내도록 잡는다(T130 60초 → T131 120초). RPC·GitHub 요청은 각각 5초, AI 호출은 90초(T130 45초 → T131 90초)에서 남은 시간(끝 RPC 두 개 몫 10초를 뺀 값)만큼으로 줄인다. 이 남은 시간은 `start_ai_call`이 돌아온 **뒤에** 잰다. 그 앞에서 잰 값을 쓰면 RPC 시간(최대 5초)만큼 넘어 최악 125초가 된다. 2차 시험(2026-12-14)에서 성공한 호출은 약 38·40초였고 나머지 8번은 45초를 넘었다. 응답이 제한 바로 위아래에 몰려 있었으므로 성공 시간의 두 배 남짓을 기다린다. job 잠금(3분)은 예산(120초)보다 길어 실행 중인 job을 다시 잡지 않는다. Cron이 1분마다라(T144) 최대 145초 실행은 다음 두 회차와 겹칠 수 있지만, 그 회차들은 잠긴 job을 건너뛰어 다른 job을 맡는다. 다른 회차가 잡고 아직 커밋하지 않은 job은 `for update skip locked`가, 커밋한 뒤의 job은 `locked_until`(3분 뒤) 조건이 거른다. 시험 `supabase/tests/ai_cron_overlap.sql`은 앞의 것을 dblink 두 세션(⓪)으로, 뒤의 것을 한 트랜잭션 안의 claim(①②)으로 확인한다(T145. 한 트랜잭션 안의 두 번째 claim은 자기 행 잠금에 막히지 않아 skip locked를 시험하지 못한다). 남은 시간이 45초(성공한 응답보다 조금 긴 시간)가 안 되면 `start_ai_call`도 부르지 않고 다음 회차로 미룬다(하루 호출 수와 호출 횟수를 쓰지 않는다). ①은 예산 끝 8초 안쪽이면 더 읽지 않고 모은 것만 저장한다(목록에 `time_limit`). Cloudflare 공식 한도([Workers limits](https://developers.cloudflare.com/workers/platform/limits/), 2026-12-14 다시 확인)에 따르면 Cron 실행의 벽시계는 15분이고 무료 등급 CPU는 실행당 10ms다. fetch·DB 응답을 기다리는 시간은 CPU에 들지 않으므로 무료 등급 그대로 기다림을 늘릴 수 있다. 빠듯한 쪽은 벽시계가 아니라 CPU다.
- **CPU 추정**: ①의 CPU는 JSON 파싱(검색 응답 64KB 상한 ×3, 비교 응답 256KB 상한, 파일 응답 최대 8개 × 약 180KB base64), 파일마다 개인 키 머리 검사와 줄 고르기(받은 파일 전체, 단순 검색), 가리기(보낼 줄만 — 합계 60KB 안팎, 정규식 16개), SHA-256 한 번, 앱 JWT 서명(WebCrypto, 네이티브)이다. 처음 구현은 받은 파일 전체(최대 128KB × 8)를 가렸고, 이메일·이름=값 정규식이 `@` 없는 긴 한 줄에서 줄 길이의 제곱으로 늘 수 있었다. 수정1에서 ① 보낼 줄을 먼저 고른 뒤 그 줄만 가리고, ② 2000자를 넘는 줄은 통째로 `[가림:긴 줄]`로 바꾸고, ③ 그 두 정규식이 글자 덩어리 첫 글자에서만 시작하게 해(뒤돌아보기) 시작 위치마다 덩어리를 한 번만 훑게 했다(선형). CI 로그에 `redact 60KB: …ms`(5번 평균, 200ms 미만 확인)와 최악 입력 21가지(T112의 8가지: 128KB 한 줄, `@` 없는 2000자 줄, 비밀 단어 반복, 닫히지 않은 따옴표 등. T115가 더한 여러 줄 값·빈 값·앵커 13가지)의 `redact worst-case …: …ms`(각 50ms 미만 확인)가 남는다. ②는 응답 파싱·검사뿐이라 1ms 안팎으로 본다.
  - **한 실행의 CPU는 ①과 ②의 합이다(T141부터)**: 수집을 저장한 실행이 같은 실행에서 ②까지 하므로 10ms 한도는 ① + ② + 실행 처음의 `claim_ai_job` JSON 두 번에 걸린다. ②가 1ms 안팎이라 빠듯한 쪽은 여전히 ①이다.
  - **CI 값은 데운 뒤의 값이다(T145)**: 위 시간 시험은 같은 입력으로 `redact`를 한 번 먼저 불러 정규식 컴파일·JIT 최적화를 끝낸 뒤 잰다. 운영 실행은 `redact`를 실행마다 처음 부르는 셈이고, 새 isolate에서 시작한 실행은 그 첫 호출의 컴파일 몫까지 CPU에 든다. 그래서 운영 CPU는 CI 숫자보다 클 수 있다. 60KB 시험은 그 차이를 보도록 첫 호출 시간도 `redact 60KB first call: …ms`로 남긴다(같은 프로세스의 앞선 시험이 이미 불렀을 수 있어 참고값이다). 판단은 CI 숫자가 아니라 운영 Metrics(T114)의 실행별 CPU로 하고, 10ms를 넘는 실행이 보이면 `select.js`의 `LIMITS.totalBytes`·`compareBytes`를 낮춘다. 모듈을 처음 읽을 때(Wasm 포함)의 시작 시간은 Cloudflare가 별도 시작 시간 한도로 본다([Workers limits](https://developers.cloudflare.com/workers/platform/limits/)).
- **재시도**: GitHub 5xx·네트워크 오류, RPC 오류, 시간 부족은 아무것도 끝내지 않고 잠금(`locked_until` 3분)이 지나면 다시 잡힌다. 수집 단계는 잡기 두 번까지다. 호출 단계(T131)는 **실제 AI 호출 수**(`ai_jobs.calls`, `start_ai_call`이 센다)로 두 번까지, 호출 없이 돌아간 회차까지 센 잡기는 네 번까지다. 전에는 잡을 때마다 센 `attempts`가 2가 되면 끝냈다. 그래서 2차 시험 ④ 날씨 조사는 18:26 한 번 호출한 뒤 18:30 회차가 호출 없이 끝나자 두 번째 호출 없이 `attempts`로 끝났다. T138부터 호출 상한은 네 번이다. Gemini 429·시간 초과·연결 실패와 500·502·503·504(Gemini 쪽 일시 오류)는 `defer_ai_call`로 잠금을 2분·5분·10분 뒤까지 늦춰 그때 다시 부른다. Gemini가 다시 시도 시각(RetryInfo `retryDelay`, 없으면 `Retry-After` 초)을 주면 그 값과 정해 둔 단계 중 큰 값을 쓰고(T141) DB가 60초~1시간으로 자른다. 응답 머리를 받은 뒤 본문을 읽다 끊긴 것도 머리 전 실패처럼 `timeout`·`ai_unavailable`로 다시 부른다(T141). 4번째 호출 뒤 `defer_ai_call`이 실패해 다음 잡기가 상한으로 끝낼 때는 마지막 호출 기록(`call_log`)의 이유와 HTTP 번호를 남긴다(T141). 시간 초과는 HTTP 번호가 없어 `timeout`만 남고, 기록이 호출 수보다 모자라거나 마지막 기록이 성공(`ok`)이면 전처럼 `attempts`다(pgTAP `ai_start_and_lows.sql` 4절). 호출 네 번을 썼거나 다음 호출 시각이 첫 호출 뒤 45분을 넘으면 DB가 그 이유로 `failed`와 체험 돌려주기를 한다. 400·403·404와 그 밖의 4xx·501은 같은 요청·키·모델로 다시 불러도 같은 답이라 바로 `ai_http`로 끝낸다. 다시 부를 때마다 `start_ai_call`이 하루 호출 1회를 더 쓰고 하루 상한을 다시 본다.
- **같은 원인 묶기(T131)**: **느림(`slow`) 문제**가 열릴 때 같은 앱·같은 레포·같은 연 버전의 느림 문제가 열려 있고 그 조사가 있으며 두 문제가 연 시각이 5분 안이면, 새 조사를 만들지 않고 그 조사에 문제를 잇는다(`private.ai_job_incidents`). 맨 처음 문제가 먼저 닫혀도 묶인 문제 중 열린 것이 있으면 잇는다. 오류(`failure`)는 묶지 않는다. 기능을 넘어 한 원인이 퍼지는 경우(메모리 누수·과부하·외부 지연)는 앱 전체가 느려지는 모양이고(1·2차 ④의 네 문제 모두 `slow`), 다른 기능의 오류는 대개 다른 코드 줄에서 나서 묶으면 서로 다른 원인을 한 보고서로 덮기 때문이다. 이은 문제는 체험·하루 상한을 쓰지 않고, 화면(`ai_report`·`ai_sent_payload`)은 같은 보고서·보낸 내용과 묶인 문제 목록 `group_incidents`, 기준 문제의 기능 이름 `group_lead_feature`를 돌려준다. 화면은 이은 문제에 "다른 문제(○○ 기능)를 기준으로 조사했어요"를 보여 준다(`web/src/AiGroupNote.tsx`). 이미 끝난(`done`) 조사에 이은 문제는 보고서를 같이 보지만 'AI 원인 보고' 알림은 다시 받지 않는다. 알림은 보고서를 저장할 때 한 번만 만들고, 이은 문제에는 문제 열림 알림이 따로 나간다. 요청문은 맨 처음 문제로 만들고, 같이 생긴 문제는 요청문의 이웃 문제 목록에 이미 들어간다.
- **닫힌 문제(T131)**: 묶인 문제가 모두 닫혔으면 잡을 때와 `start_ai_call`에서 skipped(`closed`)로 끝내고 체험을 돌려준다. 호출 중에 닫히면 보고서는 붙이고, `ai_report` 알림은 묶인 문제 중 아직 열린 문제에만 만든다. 열린 문제가 없으면 알림을 만들지 않는다. 전에는 알림을 만든 뒤 발송기가 '종결된 문제'로 버렸다.

### 실패 이유(`ai_jobs.reason`)

| 이유 | 때 | 사본 |
|---|---|---|
| `not_allowed`(skipped) | `AI_REPO_ALLOWLIST`에 없거나 목록이 비었거나 형식이 틀림. `AI_PAID_TIER`가 정확히 `"true"`일 때만 목록을 건너뛴다 | 지움 |
| `uninstalled` | 토큰 발급 404이고 `GET /app`이 우리 앱(id·slug)일 때. 설치 행을 지워 cascade로 정리 | 지움 |
| `github_auth`·`github_forbidden`·`github_config`·`repo_mismatch` | 토큰 발급 401·403·422(또는 확인 안 된 404), 응답 레포가 job과 다름 | 지움 |
| `payload_mismatch` | 저장된 사본의 SHA-256이 다름 | 지움 |
| `timeout`·`rate_limited`·`ai_http`·`ai_unavailable`·`blocked`·`bad_response` | Gemini 호출 뒤 실패(시간 초과 두 번째, 429 두 번째, HTTP 오류, 연결 실패, 안전 차단, 형식 오류) | 남김(보낸 내용 보기, 14일) |
| `attempts` | 수집 잡기 2번, 또는 호출 상한(T138부터 4번, 마지막 호출 기록이 모자라거나 성공 `ok`일 때만. T141)·호출 단계 잡기 4번에도 끝나지 못함(T131) | 호출 전이면 지움, 뒤면 남김 |
| `closed`(skipped, T131) | 묶인 문제가 모두 닫힘(잡을 때 또는 호출 바로 앞). 체험을 돌려준다 | 지움(호출 전) |

실패해도 문제 화면과 MCP의 요청문은 그대로라 기존 기능은 영향이 없다. 로그에는 `ai_token_error status=… reason=… job=…`, `ai_call_error …`, `ai_prompt_error where=… job=…`, `ai_runner_error stage=… where=… status=…` 한 줄만 남고 코드·토큰·레포 이름·요청문은 남지 않는다.

T130부터 AI 호출은 성공·실패 모두 한 줄을 남겨 원인을 가를 수 있다.

```
ai_call_error reason=timeout status=0 error=- phase=headers finish=- model=gemini-flash-latest thinking=thinkingLevel:low elapsed_ms=90002 timeout_ms=90000 bytes=4812 call=1 claim=1 job=…
ai_call_done input=1650 output=420 thoughts=380 model=gemini-flash-latest thinking=thinkingLevel:low elapsed_ms=9120 timeout_ms=90000 bytes=4812 call=2 claim=3 job=…
```

`call`은 이 job의 몇 번째 AI 호출인지, `claim`은 몇 번째 잡기인지다(T131, 전에는 `attempt`). 같은 수치를 `note_ai_call`이 `private.ai_jobs.call_log`(최근 4개)에도 남긴다. 2차 시험에서는 Worker 로그를 볼 사람이 없어 생각 토큰과 걸린 시간을 재지 못했기 때문이다. 숫자와 정해진 모양의 짧은 이름(`result`·`phase`·`finish`·`model`·`thinking`, T133부터 `http_status`·`error_status`)만 받고 요청문·코드·응답 본문은 받지 않는다.

- `elapsed_ms`가 `timeout_ms`와 같으면 우리 제한에 걸린 것이고, 훨씬 짧은 `timeout`은 그 회차의 남은 예산이 짧았던 것이다.
- `phase=headers`는 Gemini가 응답 머리를 보내기 전(생성 중), `phase=body`는 본문을 받다 끊긴 것이다.
- `reason=ai_http`이면 `status`가 HTTP 상태 번호, `error`가 Gemini 오류 본문의 `error.status` 이름이다(T133, 예: `status=503 error=UNAVAILABLE`). `call_log`에는 `http_status`·`error_status`로 남는다. 이름은 `^[A-Z_]{1,40}$` 모양만 받고 오류 메시지는 버린다. 503·500이면 Gemini 쪽 일시 오류, 400 `INVALID_ARGUMENT`면 요청 설정 거부(예: `-latest` 별칭이 바뀐 모델이 생각 설정을 받지 않음), 403은 키, 404는 모델 이름이다.
- `finish=MAX_TOKENS`는 생각 토큰이 출력 상한(8192)을 다 쓴 경우다. `thoughts`가 크게 나오면 생각 설정이 먹지 않은 것이다.

**운영자 확인**(Supabase SQL Editor):

```sql
select reason, count(*) from private.ai_jobs
where status = 'failed' and finished_at > now() - interval '1 day' group by reason;

-- T131: 호출마다 걸린 시간·생각 토큰(성공)·끊긴 단계(실패). 생각 설정·제한 시간을 다시 정할 근거다.
select id, status, reason, calls, attempts, e->>'result' result, (e->>'elapsed_ms')::int elapsed_ms,
  (e->>'thoughts')::int thoughts, (e->>'output_tokens')::int output_tokens, e->>'phase' phase
from private.ai_jobs, jsonb_array_elements(call_log) e
where created_at > now() - interval '1 day' order by created_at, e->>'at';
```

`github_auth`가 여럿이면 원인별로 이 순서로 본다. ① Cloudflare 비밀값 `GITHUB_APP_ID`가 GitHub 앱 설정의 App ID와 같은가 ② `GITHUB_APP_PRIVATE_KEY`가 PKCS#8(`-----BEGIN PRIVATE KEY-----`)인가(PKCS#1 `BEGIN RSA PRIVATE KEY`면 `openssl pkcs8 -topk8 -nocrypt`로 바꿔 다시 넣는다) ③ `wrangler.toml` `GITHUB_APP_SLUG`가 앱 주소의 slug와 같은가(다르면 404가 `github_auth`로 남는다) ④ 앱 권한이 Contents·Metadata 읽기인가(422 `github_config`). 서버 시각 오차는 앱 JWT가 60초 앞에서 시작해 흡수한다.

### 모델과 무료 등급

- `AI_PROVIDER`는 기본 `gemini`이고 지금은 이것만 있다. 모델은 `AI_MODEL`(`wrangler.toml` `[env.production.vars]`, T111 선언)이 비면 `gemini-flash-latest`를 쓴다. 이 이름은 Google이 최신 Flash 모델로 옮겨 주는 별칭이라, 모델 세대가 바뀌어도 코드를 고치지 않는다. 특정 모델로 고정하려면 `AI_MODEL`에 이름(예: Google AI Studio 모델 목록의 Flash 계열 이름)을 넣는 PR을 낸다. 이름 형식이 이상하면 기본값으로 돌아간다.
- **운영 조사 모델은 가벼운 모델이다(T212).** 운영 `AI_MODEL`은 `gemini-3.5-flash-lite`로 대화 모델 `AI_CHAT_MODEL`과 같다. 2026-12-28 채점에서 Flash 무료 하루 한도가 요청 7번 만에 바닥났고(출처는 [T212 지시문](../prompts/tasks/T212.md)의 매니저 설명뿐이고 이 레포에 출처 결과 파일은 없다), 이 모델의 A단계 채점(2026-12-28, 시나리오마다 3판, 정답 규칙 기준)에서 질문지 판 `a1-2026-12-15`는 5개 중 4개를 맞혔고(③ 앱 멈춤 0/3), T202로 고친 판 `a1-2026-12-27`은 5개 중 5개를 맞혔다(측정한 14판 모두 맞음, 1판은 일시 오류로 측정 못 함, Flash 한도 소진으로 AI 심사는 끔). 결과 파일은 매니저 레포 `projects/ship-and-ping/evals/eval-lite-1228.md`와 `eval-lite-a1227.md`다. 사용자 결정은 가벼운 모델 먼저다. 채점 결과([docs/ai-eval.md](../docs/ai-eval.md) 6절)나 운영 보고서가 나빠지면 먼저 틀린 판의 원인(지시문·수집·채점 규칙)을 찾아 고치고 다시 채점한다. 그래도 기준에 못 미치면 `AI_MODEL`을 더 센 모델로 올리는 PR을 낸다. 실행 중에 다른 모델로 자동으로 넘기지 않는다. 시험 `T212`가 운영 값이 이 이름이고 대화 모델과 같은지 지킨다.
- **생각 설정(T130)**: 별칭이 가리키는 3세대 이후 Flash는 생각하는 모델이고 기본 생각 수준이 medium~high다. 운영 첫 시험(2026-12-14) 두 건이 5KB 요청에도 20초 안에 답을 받지 못했다. 그래서 `generationConfig.thinkingConfig`를 모델 이름으로 골라 보낸다([Gemini thinking 문서](https://ai.google.dev/gemini-api/docs/generate-content/thinking), 2026-12-14 확인). 3 이후와 `-latest` 별칭은 `thinkingLevel: "low"`(3.x는 완전히 끌 수 없고 `minimal`은 3.8 Flash·Gemini 4가 거부해 모두가 받는 가장 낮은 값), 2.5 Flash·Flash-Lite는 `thinkingBudget: 0`(2.5는 `thinkingLevel`을 받지 않음), 2.5 Pro는 `thinkingBudget: 128`(생각을 끌 수 없고 최소가 128)을 보낸다. 이미지·음성(`tts`)·실시간(`live`) 모델과 모르는 이름에는 보내지 않는다. 두 칸을 같이 보내면 Gemini 4가 400을 주므로 하나만 보낸다. `maxOutputTokens`는 생각 토큰을 포함하므로 8192로 올렸다. 모두 무료 등급 그대로다.
- **T131에서 바꾸지 않은 것**: 2차 시험에서 성공한 ①″ 호출은 입력 3,174·출력 473 토큰에 약 40초가 걸렸다. 출력 473토큰과 입력 3천 토큰을 처리하는 데는 몇 초면 되므로, 나머지 30초 남짓은 생각이나 무료 등급 대기열에서 쓴 시간으로 본다. 그래서 출력 상한을 낮추거나 보내는 글(5.6~6.1KB)을 줄여도 시간은 거의 줄지 않는다. 출력 상한을 낮추면 생각이 상한을 다 써서 `MAX_TOKENS`로 끝날 위험만 커진다. 생각을 `low`보다 낮추는 `minimal`은 T130 조사대로 일부 모델이 400으로 거절하고, 원인 분석 품질도 떨어질 수 있다. 무엇보다 지금은 생각 토큰을 잰 값이 없다. 그래서 T131은 생각 설정을 그대로 두고 제한 시간만 늘렸다. 대신 `call_log`에 생각 토큰을 남기게 했다. 다음 시험에서 `thoughts`가 출력보다 훨씬 크고 시간과 함께 늘어나면, 그때 `minimal`이나 생각 예산 고정을 비교한다.
- 무료 등급 한도(분당 요청·분당 입력 토큰·하루 요청)는 모델마다 다르고 Google이 자주 바꾼다. 2026-12-08 공식 문서([rate limits](https://ai.google.dev/gemini-api/docs/rate-limits))는 수치를 AI Studio 화면에서 보도록 안내해, 이 문서에는 숫자를 적지 않는다. 쉽앤핑 쪽 상한은 하루 50회(`private.ai_settings.daily_call_cap`)이고 한 번에 약 2만 토큰(코드 60KB)을 보낸다. 배포 전에 AI Studio의 조사 모델(지금은 `gemini-3.5-flash-lite`) 무료 등급 하루 요청 수가 50보다 충분히 큰지 확인한다. 조사와 대화가 같은 모델을 쓰므로 하루 한도를 모델마다 센다면 조사 50과 대화 `chat_daily_call_cap` 200이 한 한도를 나눠 쓴다. 같은 키로 돌리는 채점(`tests/eval`)도 같은 모델이면 같은 무료 한도를 쓴다. 합계 250은 2026-12-28 채점에서 이 모델을 약 340번 불러도 하루 한도 429가 나지 않은 사용량보다 작아 두 값을 그대로 둔다(매니저 결정). 약 340번의 출처는 [T212 위임 로그](../docs/위임로그/김태형/T212.md)의 매니저 답뿐이고 이 레포에 출처 결과 파일은 없다.
- 키는 Cloudflare 비밀값 `GEMINI_API_KEY`를 헤더 `x-goog-api-key`로만 보낸다. 이 값이 없으면(또는 GitHub 앱 비밀값이 없으면) 실행기는 아무 job도 잡지 않는다.

### 알림 한 줄

`finish_ai_job`이 넣은 `ai_report` 알림은 Slack·푸시로만 나간다. 문구는 "AI 원인 보고: {요약}"이고 요약은 [src/notify.rs](src/notify.rs) `ai_summary`가 한 줄·120자로 자르고 이메일을 가리고 주소 모양(`scheme://…`, `www.…`, `이름.도메인/…`)을 `[주소 생략]`으로 바꾼다. 단 `memo.py`·`app/route.ts:12` 같은 파일 이름은 남긴다(점 하나 + 최상위 도메인으로 직접 등록할 수 없는 코드 확장자 + 뒤가 없거나 `:줄`일 때만. `.sh`·`.rs`·`.md`는 실제 도메인이 될 수 있어 그대로 가린다). Slack 제어 문자 `<`·`>`·`&`를 비슷한 글자로 바꾼다. 요약은 `claim_notification_payloads`가 `ai_summary`로 붙인다(마이그레이션 `20261210000100_ai_runner_context.sql`).

## AI 비서 대화

설계는 [AI 비서 B단계 ADR](../docs/adr/2026-12-27-ai-chat-stage-b.md)이다. 웹이 `POST /v1/chat/ask`(Supabase 세션)로 질문하면 [src/chat/index.js](src/chat/index.js)가 SSE로 진행 단계만 보내고 검사를 마친 답을 한 번에 보낸다. 답은 DB에도 저장해 다시 열면 `chat_thread` RPC로 보인다.

| 파일 | 하는 일 |
|---|---|
| `src/chat/index.js` | CORS·세션·끄기 스위치·허용 목록 확인, `start_chat`, 기본 묶음 조회, AI 호출 최대 2번, `finish_chat_answer`·`fail_chat_answer`, SSE |
| `src/chat/facts.js` | 모델에 줄 값 계산. 한국 시간, 배포와 문제의 앞뒤, 열린 버전과 해결된 버전 비교 |
| `src/chat/tools.js` | AI가 고를 수 있는 조회 9개와 인자 검사, 화면 이름표 |
| `src/chat/prompt.js` | 고정 지시문(판 번호 `CHAT_PROMPT_VERSION`), 응답 형식, 경계 칸 조립, 40KB 자르기, `redact` |
| `src/chat/answer.js` | 인용으로 근거 칸 채우기, 숫자·시각 맞추기, 이름표 짝과 status 쪽 맞추기, 확인 안 된 말, "모른다" |
| `src/read-tools.js` | MCP와 대화가 같이 쓰는 조회 결과 후처리(요청문·버전 표시·AI 보고서) |

### 켜기와 끄기

켜지는 조건은 두 겹이 모두 켜졌을 때뿐이다.

1. Worker 변수 `AI_CHAT_ENABLED`가 정확히 `"true"`이고 `AI_CHAT_MODEL`이 모델 이름 모양이며 앱이 `AI_CHAT_APP_ALLOWLIST`에 있다. 아니면 DB를 묻지 않고 503 `chat_off`(허용 목록 밖은 `not_allowed`)다. 바꿀 때는 `wrangler.toml`을 고치는 PR과 배포로 한다.
2. DB `private.ai_settings.chat_enabled`가 참이다. 아니면 `start_chat`이 거절해 503 `chat_off`다.

문제가 생기면 SQL 한 줄로 배포 없이 바로 끈다. 지난 대화는 계속 읽을 수 있고 조사 Cron·알림·MCP·그래프는 그대로다.

```sql
update private.ai_settings set chat_enabled = false;
```

켤 때(ADR 9.1 순서 4): `AI_CHAT_ENABLED = "true"`와 우리 앱 id의 `AI_CHAT_APP_ALLOWLIST`를 넣는 PR → 배포 → `update private.ai_settings set chat_enabled = true;`.

#### 지금 켜진 앱 (T204)

T204에서 운영 `[env.production.vars]`에 `AI_CHAT_ENABLED = "true"`를 넣고 아래 세 앱만 허용 목록에 넣었다. 모두 서비스 운영자 본인의 시험 앱이다. 로컬 `[vars]`는 그대로 꺼져 있다. DB `chat_enabled`를 켜는 일은 배포 뒤 매니저가 한다.

| 앱 id | 앱 |
|---|---|
| `c1e5fd81-cc0d-4442-a585-7986192f8e71` | python-memo |
| `2bfe3734-e844-4e14-aa5a-f4fda1927f0b` | trova |
| `ba12a537-1b14-4157-be07-6d2f48977804` | memo-trial-1221 |

끄는 방법은 두 가지다.

1. 바로 끌 때는 위 SQL 한 줄 `update private.ai_settings set chat_enabled = false;`을 운영 DB에서 실행한다. 배포가 필요 없다.
2. Worker 쪽까지 되돌릴 때는 `wrangler.toml` 운영 블록의 `AI_CHAT_ENABLED`와 `AI_CHAT_APP_ALLOWLIST`를 다시 `""`로 바꾸는 PR을 올려 배포한다. 앱 하나만 뺄 때는 허용 목록에서 그 id만 지운다. 대시보드 일반 변수는 다음 배포 때 지워지므로 쓰지 않는다.

허용 목록 밖 앱은 DB를 묻지 않고 503 `not_allowed`이고, 목록 안 앱도 DB `chat_enabled`가 거짓이면 503 `chat_off`다. `tests/chat.test.mjs`의 T204 시험이 `wrangler.toml`의 운영 값을 직접 읽어 이 두 경우를 확인한다.

### 한도 바꾸기와 확인 조회

한도는 `private.ai_settings`의 `chat_owner_daily_cap`(5), `chat_owner_monthly_cap`(60), `chat_thread_cap`(20), `chat_daily_call_cap`(200, 대화 모델 `gemini-3.5-flash-lite`의 무료 하루 한도에 맞춘 매니저 결정)이다. 시험 계정은 `private.ai_grants.extra_chat_daily`로 하루 질문을 늘린다.

```sql
-- 오늘(UTC) 쓴 대화 AI 호출 수. 시작 때 잡은 몫에서 돌려준 몫을 뺀다.
select coalesce(sum(n) filter (where kind = 'chat_call'), 0) - coalesce(sum(n) filter (where kind = 'chat_call_refund'), 0) as calls_today
from private.ai_usage where kind in ('chat_call', 'chat_call_refund') and at >= date_trunc('day', now(), 'UTC');

-- 최근 하루 답 상태와 실패 이유별 수
select status, reason, count(*) from private.chat_messages
where role = 'assistant' and created_at >= now() - interval '1 day' group by status, reason order by count(*) desc;
```

### 실패 이유(`chat_messages.reason`)

`timeout`·`rate_limited`·`ai_http`·`blocked`·`bad_response`·`ai_unavailable`은 `gemini()`가 돌려준 이유 그대로이고, `read_failed`는 기록 조회 실패, `interrupted`는 연결이 끊기거나 Worker가 끝까지 가지 못해 잠금(2분)이 지난 답을 `private.chat_sweep`이 정리한 것이다. 이 여덟 개가 그대로 SSE `error.code`가 된다. 실패하면 질문 수를 돌려주고, 잡았지만 쓰지 않은 호출 몫은 언제나 돌려준다.

### 잠금 순서

모든 RPC는 계정 잠금(`7113`) → 전체 잠금(`7114`) → 답 행 순서로만 잡는다. `chat_messages` 지우기 전 트리거는 행 잠금을 쥔 채 돌므로 advisory 잠금을 잡지 않는다(돌려주기 행은 셈을 줄이기만 하고 유일 색인으로 한 번만 들어간다). 그래서 행 → 전체 순서가 없어 교착이 나지 않는다.

### 시험

`worker/`에서 `node --test tests/chat.test.mjs`(가짜 fetch로 DB와 Gemini를 대신한다. 실제 Gemini는 부르지 않는다). DB 쪽은 레포 루트에서 `npx supabase@2.75.0 test db --local`이 `supabase/tests/chat_stage_b.sql`을 함께 돌린다.
