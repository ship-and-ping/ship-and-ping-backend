# 쉽앤핑 운영 배포

## T32 기기 간 승인 적용 순서

1. Supabase에 `20261126400000_login_requests.sql`을 적용한다. Auth Redirect URLs에 운영 Pages 원점의 `/login/approve?req=*`를 추가하고 로그인·가입 확인 메일 양식을 갱신한다.
2. Worker에 같은 Supabase 프로젝트의 공개 키를 `SUPABASE_PUBLISHABLE_KEY`로 등록하고 배포한다. Worker는 이 키로 일반 OTP·가입 메일을 요청하며, 해당 메일의 복귀 주소에만 요청별 승인 값을 넣는다. `WEB_ORIGIN`은 운영 Pages 원점으로 설정한다. 기존 `SUPABASE_SECRET_KEY`를 교체하면 진행 중인 승인 요청은 새로 시작한다.
3. Pages를 배포한다. PC에서 메일 링크를 요청하고 휴대폰으로 확인해 두 기기에 각각 로그인되는지 확인한다. 새 요청을 거절해 PC 거절 화면도 확인한다.

## 1. 계정과 배포 권한 준비 · 사람

Cloudflare Workers Free 계정에서 workers.dev 하위 도메인을 선택한다. 운영 Worker 이름은 `ship-and-ping-ingest`다. Workers & Pages에서 **Direct Upload** 방식의 Pages 프로젝트를 만들고 운영 브랜치를 `main`으로 지정한다. 할당받은 Pages HTTPS 주소와 Worker HTTPS 주소를 기록한다.

계정 범위를 해당 계정 하나로 제한한 API 토큰 두 개를 발급한다. Worker용은 Account → Workers Scripts → Edit, Pages용은 Account → Cloudflare Pages → Edit를 선택한다. 두 무료 주소에는 Zone·DNS 권한이 필요 없다. Workers Free 한도는 계정 전체 하루 100,000요청과 Cron 5개, 호출당 CPU 10ms·서브요청 50개다. 외부 확인(probe) Worker와 매분 AI 조사(T144)를 포함한 운영 Cron 네 개는 하루 약 4,321회 예약되므로 같은 계정의 다른 Worker 사용량도 확인한다. [Workers 한도](https://developers.cloudflare.com/workers/platform/limits/) · [Pages 배포용 권한](https://developers.cloudflare.com/pages/how-to/use-direct-upload-with-continuous-integration/)

## 2. GitHub 및 Worker 설정 · 사람

GitHub 저장소 Settings → Environments에서 `production`을 만들고 배포 브랜치를 `main`으로 제한한다. Deployment protection rules의 **Required reviewers**에 운영 승인을 담당하는 사용자 본인을 지정한다. 본인이 수동 실행과 승인을 모두 담당하면 **Prevent self-review**를 해제한다. 아래 이름으로 등록한다.

| 저장 위치 | 이름 | 용도 |
|---|---|---|
| GitHub 환경 Secrets | `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_WORKER_TOKEN`, `CLOUDFLARE_PAGES_TOKEN` | 대상 계정 및 각 배포 단계 인증 |
| GitHub 환경 Variables | `CLOUDFLARE_PAGES_PROJECT` | 앞에서 만든 Pages 프로젝트 이름 |
| GitHub 환경 Secrets | `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` | 동일 Supabase 프로젝트의 HTTPS 원점과 브라우저 공개 키 |
| GitHub 환경 Secrets | `VITE_INGEST_URL` | 3단계에서 확인한 Worker HTTPS 원점. 경로 제외 |

승인된 운영 Supabase에 해당 릴리스의 마이그레이션이 순서대로 적용됐는지 확인한다. Cloudflare에서 운영 이름으로 빈 Worker를 먼저 만든 뒤 Settings → Variables and Secrets에서 아래 표의 필수 항목 세 개와 메일 발송 항목 한 쌍을 **Secret**으로 등록하고 적용한다. 이 방식은 첫 Cron 실행 전에 바인딩을 준비한다. 운영에서 `INGEST_DRY_RUN`은 설정하지 않는다.

| Worker 비밀 이름 | 가져올 곳 |
|---|---|
| `SUPABASE_URL`, `SUPABASE_SECRET_KEY` | 운영 프로젝트 URL과 서버 전용 Secret API key |
| `WEB_ORIGIN` | 회원 화면의 운영 Pages HTTPS 원점 |
| 메일(권장) `SMTP_USER`, `SMTP_PASSWORD` | Gmail 주소 `shipandping.app@gmail.com`과 그 계정의 앱 비밀번호. 둘 다 있으면 Worker가 Gmail SMTP로 보낸다. 선택 항목 `SMTP_HOST`(기본 `smtp.gmail.com`), `SMTP_PORT`(기본 `465`), `MAIL_FROM`(없으면 `SMTP_USER`) |
| 메일(예전 방식) `RESEND_API_KEY`, `MAIL_FROM` | `SMTP_USER`·`SMTP_PASSWORD`가 없을 때만 쓴다. Resend 계정이 시험 모드라 수신자는 Resend 계정 주인 메일로 제한된다 |

두 메일 항목이 모두 없으면 Worker는 배포되지만 알림 이력에 ‘설정 필요’를 남기고 설치 안내·로그인 코드 요청은 503을 돌려준다. 그래서 `wrangler.toml`의 필수 목록에는 메일 항목을 넣지 않는다.

슬랙 연결은 선택 사항이다. 나중에 Slack 앱의 Incoming Webhooks를 켜고 Worker 원점의 `/v1/slack/callback`을 등록한 뒤 `SLACK_CLIENT_ID`와 `SLACK_CLIENT_SECRET`을 운영 Worker Secret으로 추가하면 연결을 시작할 수 있다.

워크스페이스별 Slack webhook은 OAuth 설치 시 Supabase Vault에 저장된다. 웹 빌드의 `VITE_` 항목은 브라우저에 공개되므로 서버 키는 Worker에만 둔다.

### 홈 화면 앱 푸시를 처음 켤 때

저장소 폴더에서 개인 터미널로 `node scripts/generate-vapid.mjs`를 한 번 실행한다. 화면에 나온 두 줄에서 등호 오른쪽 값만 복사한다. 개인 키는 비밀번호처럼 보관한다. 사용자 구독은 생성 당시 공개키와 연결되므로 배포할 때마다 새 키를 만들 필요는 없다.

| 순서 | 설정할 곳 | 이름 | 붙여 넣을 값 |
|---|---|---|---|
| 1 | Cloudflare → Workers & Pages → 운영 Worker → Settings → Variables and Secrets → Add → Secret | `VAPID_PRIVATE_KEY` | 개인 키 |
| 2 | 같은 Worker의 Variables and Secrets → Add → Secret | `VAPID_PUBLIC_KEY` | 공개키 |
| 3 | GitHub 저장소 → Settings → Environments → production → Environment secrets → Add environment secret | `VITE_VAPID_PUBLIC_KEY` | 2번과 같은 공개키 |

T46(#44) 다음에 T49를 병합하고 Supabase 마이그레이션을 적용한다. 아래 3장의 순서대로 Worker, Pages를 배포한다. iOS 16.4 이상에서 Safari의 공유 버튼 → 홈 화면에 추가를 누른 뒤 홈 화면의 쉽앤핑을 열어 로그인한다. **알림 설정 → 푸시 켜기 → 허용 → 시험 푸시 보내기**를 누르고 다음 분에 알림을 확인한다. 시험 알림을 누르면 알림이 닫힌다. 실제 문제 알림을 누르면 해당 문제의 상세 화면이 열린다.

## 3. Worker와 Pages 배포 · 사람

1. 운영 승인을 받은 뒤 GitHub Actions → **Deploy to Cloudflare** → Run workflow에서 `main`, `worker`를 선택한다. Workers & Pages에서 배포 버전과 workers.dev 주소를 확인한다. 호환 날짜는 `2026-11-24`이고 플래그는 `fetch_redirect_error`다.
   - 호환 날짜나 `compatibility_flags`를 바꿀 때(`wrangler.toml` 최상위·`[env.production]`, `wrangler.probe.toml`)는 [compat-flags 검사](../worker/tests/compat-flags.test.mjs)가 통과하는지 본다. 이 플래그가 없으면 2026-12-22 이전 날짜에서 코드의 `fetch(..., { redirect: "error" })`가 요청을 보내기 전에 거절된다(T119). 이 플래그는 workerd 1.20261208.1(wrangler 4.173.1)부터 있어 그 전 wrangler의 `dev --local`은 `No such compatibility flag`로 시작하지 못한다.
2. Worker의 Triggers에서 매분 `* * * * *`과 매일 UTC 00:15(한국 09:15) `15 0 * * *`를 확인한다. 첫 식은 `evaluate_all` 후 대기 알림을 발송하고, 두 번째 식은 `cleanup_daily`를 호출한다. [Cron 분기](../worker/src/cron.rs)
3. `VITE_INGEST_URL`에 확인한 Worker 원점을 넣고 같은 워크플로를 `main`, `pages`로 실행한다. 작업 디렉터리는 `web/`, 명령은 `npm ci`와 `npm run build -- --mode pages`, 업로드 폴더는 `web/dist/`다. Pages 모드는 두 서비스 원점을 검사해 CSP의 `connect-src`에 넣는다. 빌드 변수를 바꾸면 Pages를 다시 빌드·배포한다.

### Cron 식을 바꿔 배포할 때 · 사람

`worker/wrangler.toml`의 `crons`(`[triggers]`, `[env.production.triggers]`)나 `INVESTIGATE_CRON`(`worker/src/investigate/index.js`)을 바꾼 배포에 적용한다(T145).

**배포 뒤 15분은 되돌리지 않는다.** Cloudflare는 Cron 트리거 변경이 전 세계에 반영되기까지 최대 15분이 걸릴 수 있다고 적어 두었다([Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)). 그 사이에는 새 식이 아직 돌지 않거나 예전 식이 계속 올 수 있다. 이 Worker는 `controller.cron` 문자열로 JS 실행기와 Rust를 나누므로(`worker/src/schedule.js`), 새 코드가 올라간 뒤 예전 식으로 들어온 실행은 Rust로 가고 Rust는 모르는 식을 아무것도 하지 않고 끝낸다(`worker/src/cron.rs`의 `scheduled_rpc`). 그래서 이 시간에는 실행기가 멈춘 것처럼 보일 수 있다. 이때 되돌리면 되돌린 변경도 다시 반영을 기다려 멈춤이 더 길어진다.

근거(2026-12-17 운영): T144가 AI 실행기를 `*/2 * * * *`에서 `*/1 * * * *`로 바꿔 11:26:45Z에 배포했다. 판정(`* * * * *`)은 그동안에도 매분 돌았고, AI 실행기는 배포 뒤 약 9분 동안 한 번도 돌지 않다가 그 뒤 매분 돌았다(`claim_ai_job` RPC 호출 수로 확인, 2시간 평균 1분 1회). 같은 매분을 뜻하는 두 표기 `* * * * *`과 `*/1 * * * *`이 합쳐지지 않고 각각 실행된다는 것도 이때 확인했다.

**확인 방법** (배포 시각부터 15분 동안 몇 분마다 본다)

- 판정 Cron: `private.evaluation_turns.dispatched_at`의 가장 늦은 값이 매분 바뀌는지 본다(서비스 키 SQL, 운영 승인 후 읽기만).

  ```sql
  select max(dispatched_at), now() from private.evaluation_turns;
  ```

  앱이 하나도 없으면 행이 생기지 않으므로 아래 Cron 실행 기록으로 본다.
- AI 실행기: `claim_ai_job` 호출이 매분 찍히는지 본다. Supabase 대시보드 → Logs의 API 로그에서 경로 `/rest/v1/rpc/claim_ai_job`을 찾는다(할 일이 없는 회차도 `call`·`collect` 두 번 부른다). 같은 내용을 Cloudflare 쪽에서는 Worker → Settings → Triggers의 Cron Events(지난 실행 목록)나 `worker/`에서 `npx --yes wrangler@4.173.1 tail --env production`(운영 Worker `ship-and-ping-ingest`)으로 식이 `*/1 * * * *`인 scheduled 실행으로 본다. tail은 로그를 보여 주기만 하고 설정을 바꾸지 않는다.

**15분이 지나도 돌지 않으면** 예전 식으로 되돌려 다시 배포한다. 대시보드의 Worker 롤백(6장)이 Cron 식까지 되돌리는지는 문서로 확인하지 못했으므로 코드로 되돌린다.

1. 새 브랜치에서 `worker/src/investigate/index.js`의 `INVESTIGATE_CRON`과 `worker/wrangler.toml`의 두 `crons` 목록에서 실행기 식을 `*/2 * * * *`로 바꾼다. 두 곳이 다르면 실행기가 영영 돌지 않으므로 함께 바꾼다. 값을 일부러 못박아 둔 시험 한 곳도 함께 맞춘다. `worker/tests/investigate.test.mjs`의 'without the Gemini key …' 시험 끝 `assert.equal(INVESTIGATE_CRON, "*/1 * * * *")`을 새 식으로 바꾼다. `worker/src/cron.rs`의 설정 시험과 그 밖의 T144·T145 시험은 `INVESTIGATE_CRON`과 `wrangler.toml`을 읽어 비교하므로 고칠 필요가 없다(T146). 판정 `* * * * *`과 정리 `15 0 * * *`는 그대로 둔다.
2. PR의 `worker` 검사가 통과하면 머지하고 3장 1번으로 Worker를 배포한다.
3. 되돌린 배포도 최대 15분 반영을 기다린 뒤 위 확인 방법으로 2분마다 도는지 본다.

## 4. Supabase Auth 설정 · 사람

Authentication → URL Configuration의 **Site URL**에 운영 Pages 원점을 끝 슬래시 없이 넣는다. Redirect URLs에는 같은 원점의 정확한 `/login`, `/install`, `/reset-password`를 등록한다. Email OTP 길이는 6자리, 만료는 600초, Token verifications는 IP당 5분에 10회로 설정한다. Google 제공자를 사용할 때는 Google OAuth 클라이언트에도 Supabase 콘솔에 표시된 콜백 URI를 등록한다.

홈 화면 앱의 6자리 코드는 Worker가 메일(Gmail SMTP, 설정이 없으면 Resend)로 보내고 DB에서 회원별로 10분·오답 5회·일회 사용을 강제한다. 올바른 코드가 소비된 뒤에만 Worker가 기존 회원용 Auth 해시를 발급하고 홈 화면 앱이 `verifyOtp(type=email)`로 세션을 받는다. 코드 메일 양식은 Worker 배포물에 포함된다. 운영에서 코드 발송과 시험 푸시를 확인하려면 두 T61 마이그레이션, Worker의 `WEB_ORIGIN`·`SUPABASE_URL`·`SUPABASE_SECRET_KEY`, 메일 항목(`SMTP_USER`·`SMTP_PASSWORD`), `VAPID_PRIVATE_KEY`·`VAPID_PUBLIC_KEY` 및 일치하는 Pages의 `VITE_VAPID_PUBLIC_KEY`가 필요하다.

이메일 제공자를 활성화하고 Custom SMTP에 Gmail SMTP(호스트 `smtp.gmail.com`, 포트 465, 사용자 `shipandping.app@gmail.com`, 비밀번호는 그 계정의 앱 비밀번호, 발신 주소도 같은 Gmail 주소)를 설정한다. 2026-12-05에 Resend 시험 모드 제한 때문에 Resend SMTP에서 이 설정으로 바꿨다. Email Templates에서 `supabase/templates/`의 `confirmation.html`, `magic-link.html`, `recovery.html`을 각각 Confirm signup, Magic link, Reset password에 적용한다. 세 양식의 `{{ .ConfirmationURL }}`은 앱이 요청한 복귀 경로를 보존한다.

### SUPABASE_SECRET_KEY 교체 때 영향 · 사람

Worker는 이 키를 DB 호출에만 쓰지 않고 코드 확인값과 메일 주소 해시에도 섞는다(T190·T194). 키를 바꿔 Worker에 다시 넣으면 그 순간부터 아래가 달라진다. 키 자체는 로그와 DB에 남지 않는다.

| 대상 | 영향 | 사용자가 할 일 |
|---|---|---|
| 진행 중 회원 코드(홈 화면 앱·메일 코드 로그인) | 확인값이 바뀌어 이미 보낸 코드가 맞지 않는다 | 새 코드를 받는다 |
| 진행 중 가입 코드(새 주소) | 주소 해시가 바뀌어 보낸 코드를 찾지 못한다 | 새 코드를 받는다 |
| 메일 주소별 1분 간격과 하루 5통 기록 | 새 해시로 세어 그날 기록이 처음부터 다시 시작한다 | 없음. 그날 한 주소가 최대 5통을 더 받을 수 있다 |
| PC 승인 요청(T32) | 진행 중 요청은 처음부터 다시 시작한다 | 다시 요청한다 |

바뀌지 않는 것: 접속 주소별 하루 새 주소 5개와 서비스 전체 하루 40통은 키를 섞지 않은 값으로 세어 그대로 이어진다. 회원 비밀번호·세션과 수집 키도 그대로다. 그래서 교체는 사용자가 적은 시간에 하고, 직후 코드 로그인 실패 문의가 오면 새 코드를 받게 안내한다.

T194 배포 때 한 번: 접속 주소 제한을 IPv6 /64 묶음으로 세기 시작해 IPv6 접속의 그날 접속 주소별 기록이 처음부터 다시 시작한다. IPv4 기록은 그대로다.

### Worker 메일을 Gmail SMTP로 바꾸기 · 사람

Resend 계정이 시험 모드라 Worker가 Resend로 보내는 장애 알림·설치 안내·로그인 코드 메일은 계정 주인 주소로만 나간다(운영 로그 "You can only send testing emails to your own email address"). 도메인을 사지 않기로 했으므로(2026-12-05 사용자 결정) Worker도 Supabase Auth와 같은 Gmail 계정으로 보낸다. T103 PR이 병합된 뒤 아래 순서로 진행한다.

1. `shipandping.app@gmail.com`으로 로그인해 Google 계정 → 보안 → 2단계 인증이 켜져 있는지 확인하고, **앱 비밀번호**를 Worker 전용으로 새로 만든다(이름 예: `ship-and-ping-worker`). Supabase Auth용 앱 비밀번호와 따로 두면 한쪽만 폐기할 수 있다. 화면에 나온 16자리는 한 번만 보이므로 바로 다음 단계에 쓴다.
2. 레포의 `worker/` 폴더에서 아래 두 명령을 차례로 실행하고, 물어보면 값을 직접 붙여 넣는다. 값은 명령줄·파일·채팅에 적지 않는다.
   ```sh
   npx --yes wrangler@4.173.1 secret put SMTP_USER --env production      # shipandping.app@gmail.com
   npx --yes wrangler@4.173.1 secret put SMTP_PASSWORD --env production  # 1번의 앱 비밀번호(공백 없이)
   ```
   대시보드로 하려면 Workers & Pages → `ship-and-ping-ingest` → Settings → Variables and Secrets → Add → Secret에 같은 이름으로 넣는다.
3. 기존 `MAIL_FROM`이 `onboarding@resend.dev`면 Worker는 이 주소를 무시하고 `SMTP_USER`를 발신 주소로 쓴다. 다른 주소를 쓰려면 Gmail 설정 → 계정 → "다른 주소에서 메일 보내기"에 먼저 등록해야 한다. 등록하지 않은 주소는 Gmail이 로그인 주소로 바꿔 보낸다. 보낸 사람 이름은 항상 "쉽앤핑"이다.
4. GitHub Actions → **Deploy to Cloudflare** → `main`, `worker`로 Worker를 배포한다(3장 1번). 비밀값은 배포마다 다시 넣지 않아도 유지된다.
5. 확인: 계정 주인이 아닌 시험 메일 주소로 가입한 계정에서 이메일 알림을 켠 뒤 **알림 설정 → 시험 알림 보내기**를 누르고 다음 분에 받은편지함을 본다. **설치 안내 메일 받기** 버튼도 한 번 눌러 받는다. 보낸 사람이 `쉽앤핑 <shipandping.app@gmail.com>`이고 한글 제목·본문이 깨지지 않는지 확인한다. 실패하면 Workers & Pages → Logs에서 `smtp refused at auth with 535`(앱 비밀번호 오류), `smtp connect failed`, `smtp no reply at …` 같은 단계·응답 코드만 확인한다. 로그에는 비밀번호·받는 사람·본문을 남기지 않는다.
6. 되돌리기: `npx --yes wrangler@4.173.1 secret delete SMTP_PASSWORD --env production`을 실행하면 다음 요청부터 Resend로 돌아간다. 앱 비밀번호가 새면 Google 계정에서 그 앱 비밀번호를 폐기하고 1~2번을 다시 한다.

**제한 사항**

- Cloudflare Workers는 TCP 소켓(`connect()`)으로 포트 25에 연결할 수 없고 Cloudflare IP 대역·사설 주소에도 연결할 수 없다. 465(암묵적 TLS, `secureTransport: "on"`)는 막혀 있지 않으며 `fetch`·`scheduled` 처리 안에서 소켓을 열 수 있다. [Cloudflare TCP sockets](https://developers.cloudflare.com/workers/runtime-apis/tcp-sockets/) 열린 소켓은 요청당 동시 연결 수 한도에 포함되므로 Worker는 메일 한 통마다 연결을 열고 QUIT 후 닫는다. 서버 응답을 15초 안에 받지 못하면 실패로 처리한다.
- 무료 Gmail 계정은 하루 약 500통(또는 한 메일에 받는 사람 500명)을 넘기면 1~24시간 동안 보내지 못한다. [Gmail 발송 한도](https://support.google.com/mail/answer/22839) Supabase Auth 메일과 Worker 메일이 이 한도를 함께 쓴다. Worker 알림 메일은 이미 UTC 하루 90통·회원당 20통으로 제한되어 있고([Worker README](../worker/README.md#알림-발송과-슬랙-연결)), 한도에 걸리면 Gmail이 응답 코드로 거절하므로 Resend가 거절했을 때와 같이 발송 실패로 기록된다(설치 안내·로그인 코드는 예약을 돌려놓는다).
- 보낸 메일은 Gmail 계정의 보낸편지함에도 남는다. 개인정보처리방침 5장의 메일 발송 업체는 Google LLC(Gmail)로 적었다.

## 5. 운영 확인 · 사람

- [ ] 운영자 개인 메일이 아닌 시험 메일 주소로 가입한 뒤 확인 링크가 요청 번호를 포함한 `/login/approve`로, 재설정 링크가 `/reset-password`로 돌아오는지 확인하고 새 비밀번호로 로그인한다.
- [ ] Pages에서 `/login`과 로그인 후 앱 상세를 직접 새로고침한다. 문서 응답이 200이고 CSP의 `connect-src`에는 실제 Supabase·Worker 원점만 있는지 확인한다. 시험 계정으로 이메일 링크와 Google 로그인을 각각 마친다.
- [ ] 시험 앱을 연결해 요청을 한 번 보낸 뒤 첫 기록 도착 시각과 기능 이름이 표시되는지 확인한다.
- [ ] 알림 설정에서 시험 Slack 채널을 연결하고 시험 알림 수신을 확인한다. 메일 알림은 4장 "Worker 메일을 Gmail SMTP로 바꾸기" 5번처럼 시험 메일 주소의 수신함에서 확인한다.
- [ ] **C5**. 회원 트래픽과 분리한 시험 구간에서 T10의 `batch()` 형식으로 현재 시각·새 묶음 ID를 사용한다. 요청 100건을 담은 ASCII JSON을 공백으로 채워 정확히 65,536바이트로 만든다. 시험 앱의 수집 키로 `POST /v1/ingest`를 두 번 보내고 매번 202, accepted 100, dropped 0을 확인한다. Worker 대시보드의 Metrics에서 같은 UTC 구간의 HTTP CPU Time과 CPU 초과 오류를 확인한다. 다른 호출과 섞이거나 두 호출의 CPU를 판별할 수 없으면 C5를 보류한다. 두 요청 각각 10ms 이내인지 확인하고 배포 버전·UTC 시각·측정치만 기록한다. 로컬 HTTP 왕복 시간에는 DB 대기가 포함된다. [T10 시험 입력](../scripts/t10-scenario.mjs) · [기존 측정 결과](verification/2026-11-26-T10.md)
- [ ] 마지막으로 폐기 가능한 시험 계정의 회원 설정에서 이메일을 확인하고 탈퇴한다. 로그인 세션 종료, 기존 수집 키의 401, Auth 계정 및 소유 앱 삭제를 확인한다.

## 6. 이전 배포로 복구 · 사람

배포 전에 정상 Worker 버전과 정상 Pages 프로덕션 배포 ID를 기록한다. 장애가 난 구성 요소부터 복구한다.

- **Pages** — 프로젝트 → Deployments에서 직전 정상 production 배포의 메뉴 → Rollback to this deployment를 선택한다. 운영 주소의 새로고침과 로그인을 다시 확인한다.
- **Worker** — Worker → Deployments에서 정상 버전의 메뉴 → Rollback을 선택한다. 적용된 버전, Cron 식, 바인딩 이름과 시험 앱의 수집 응답을 확인한다. [Worker 롤백](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)
- Supabase 데이터·스키마와 외부 OAuth·SMTP 설정은 각각 관리한다. 먼저 이전 Worker와 현재 RPC의 호환성을 확인하고, DB 복원이 필요하면 별도 승인과 백업을 사용한다.

## 7. 외부 확인(probe) Worker 배포 · 사람

외부 확인은 수집 Worker와 분리된 Worker `ship-and-ping-probe`가 맡는다. 설정은 [wrangler.probe.toml](../worker/wrangler.probe.toml), 코드는 [external-probe.mjs](../worker/src/external-probe.mjs)다. 공개 주소가 없고(`workers_dev = false`) Cron `* * * * *` 하나로 매분 실행된다. 실행마다 `claim_external_probes`로 확인할 주소를 받아 호출하고 `finish_external_probes`로 결과를 저장한다.

### 7.1 비밀값 등록 (처음 한 번)

새 Worker이므로 첫 배포 전에 사용자가 아래 두 항목을 **Secret**으로 직접 등록한다. 값은 `ship-and-ping-ingest`에 등록한 것과 같다. 이후 배포에서는 다시 넣지 않는다.

| Worker 비밀 이름 | 가져올 곳 |
|---|---|
| `SUPABASE_URL` | 운영 프로젝트 URL |
| `SUPABASE_SECRET_KEY` | 같은 프로젝트의 서버 전용 Secret API key |

등록 방법은 둘 중 하나를 고른다.

- **터미널** — `worker/`에서 아래 두 명령을 차례로 실행하고 값을 붙여 넣는다. Worker가 아직 없으면 같은 이름으로 새로 만들지 묻는데, 만든다고 답한다.

  ```sh
  npx wrangler@4.173.1 secret put SUPABASE_URL --name ship-and-ping-probe
  npx wrangler@4.173.1 secret put SUPABASE_SECRET_KEY --name ship-and-ping-probe
  ```

  반드시 값을 직접 입력할 수 있는 **대화형 터미널**에서 실행한다. Claude Code의 `!` 실행처럼 입력을 받지 못하는 환경에서는 오류 없이 **빈 값**이 저장된다. 이 경우 배포는 통과하지만 매분 실행이 실패하므로 대화형 터미널에서 다시 등록한다.
- **Cloudflare 대시보드** — Workers & Pages → `ship-and-ping-probe` → Settings → Variables and Secrets → Add에서 유형을 Secret으로 골라 두 항목을 등록하고 적용한다. Worker가 아직 없으면 2장과 같이 같은 이름의 빈 Worker를 먼저 만든다.

값은 문서·커밋·대화 기록에 남기지 않는다. 둘 중 하나라도 없으면 배포가 `required secrets have not been set` 오류로 실패한다.

### 7.2 배포

1. 운영 Supabase에 `20261130000100_external_probes.sql`이 적용됐는지 확인한다. 적용 전에 배포하면 매분 실행이 RPC 오류로 실패한다.
2. 아래 명령을 실행하거나 GitHub Actions → **Deploy to Cloudflare** → Run workflow에서 `main`, `probe`를 선택한다. `main`이 아닌 ref에서는 작업이 건너뛰어진다.

   ```sh
   gh workflow run deploy.yml -R ship-and-ping/ship-and-ping-backend --ref main -f target=probe
   ```

3. 실행 화면에서 `production` 환경 승인을 마친다. 인증에는 수집 Worker와 같은 `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_WORKER_TOKEN`을 쓰므로 GitHub 설정을 추가할 필요는 없다.

### 7.3 무료 요금제 한도

| 항목 | 한도 | 현재 사용 |
|---|---|---|
| 계정 Cron | 5개 | 4개 (`ship-and-ping-ingest` 3개 — 매분 판정, 매일 정리, 매분 AI 조사(T112, T144에서 2분 → 1분) — `ship-and-ping-probe` 1개) |
| 계정 하루 요청 | 100,000 | Cron 예약 약 4,321회(판정 1,440 + 정리 1 + AI 조사 1,440 + probe 1,440)와 수집 요청 |
| 호출당 서브요청 | 50개 | 최대 38개 |

한 번의 실행은 12행까지 처리한다. 행마다 DNS 조회 2회와 HTTPS 호출 1회를 쓰고 RPC 2회가 더해져 12 × 3 + 2 = 38개다. 소유 확인을 마친 probe가 12개를 넘으면 남은 행은 다음 분으로 밀려 probe 하나의 확인 주기가 `ceil(N/12)`분으로 늘어난다. 소유 확인(실행당 최대 4행)도 같은 12칸 중 일부를 쓰므로 이 주기는 추정치이며 실제로는 더 길어질 수 있다. 예를 들어 30개면 약 3분마다 확인하는 것으로 추정한다. 같은 계정에 Cron을 추가할 때는 남은 1개를 확인한다. AI 조사 Cron(`*/1 * * * *`, T144 전에는 `*/2`)은 판정 Cron과 같은 시각에 돌지만 별도 트리거라 실행마다 서브요청을 따로 받아 ① 수집 뒤 ② 호출까지 최대 25개를 쓰고, 할 일이 없으면 `claim_ai_job` RPC 2개만 쓴다([Worker README](../worker/README.md#ai-조사-실행기)).

### 7.4 배포 후 확인

- [ ] Workers & Pages → `ship-and-ping-probe` → Settings에서 Triggers에 Cron `* * * * *` 1개, Variables and Secrets에 Secret 2개가 있는지 확인한다.
- [ ] Worker의 Logs에서 scheduled 실행이 매분 성공으로 끝나는지 확인한다. Supabase 대시보드 Logs → API Gateway에는 `POST /rest/v1/rpc/claim_external_probes`가 매분 200으로 남는다. 401이면 Secret 값을, 404이면 마이그레이션 적용을 다시 확인한다.
- [ ] Supabase SQL Editor에서 아래 두 조회를 실행한다. `private.external_results`는 API 역할에 권한이 없으므로 SQL Editor에서만 조회된다. 결과는 소유 확인을 마친 probe에만 쌓인다. 하루가 지난 결과는 즉시 사라지지 않고 다음 `claim_external_probes` 실행 때 지워진다. probe를 삭제해도 그 probe의 최근 결과는 이때까지 남을 수 있다. 따라서 등록된 probe가 없으면 첫 조회는 비어 있고, 둘째 조회에는 삭제한 probe의 최근 결과가 잠시 보일 수 있다.

  ```sql
  select verified, disabled, count(*), max(next_at) as next_at
  from public.external_probes group by verified, disabled;

  select status, error_kind, count(*), max(ended_at) as latest
  from private.external_results
  where ended_at > now() - interval '10 minutes'
  group by status, error_kind;
  ```

### 7.5 끄기와 복구

마이그레이션에는 down이 없다. 스키마는 그대로 두고 probe 실행만 끄는 방법을 권장한다. 둘 중 하나를 쓴다.

- **Cron 삭제** — Worker → Settings → Triggers에서 `* * * * *`를 삭제한다. 다시 켤 때는 7.2의 배포를 다시 실행한다.
- **probe 비활성화** — 끄기 전에 SQL Editor에서 아래 조회를 먼저 실행해 지금 켜져 있는 probe의 ID 목록을 보존한다. 이 목록이 없으면 원래 꺼져 있던 probe와 구분할 수 없어 되돌릴 수 없다.

  ```sql
  select id from public.external_probes where not disabled order by id;
  ```

  목록을 보존한 뒤 아래를 실행한다. Worker는 계속 실행되지만 이 시점에 있던 행은 받아 가지 않는다.

  ```sql
  update public.external_probes set disabled=true;
  ```

  이 명령은 실행 시점에 있던 행만 끈다. 끈 뒤에 회원이 새로 등록한 probe는 활성(`disabled=false`)으로 시작해 Worker가 다시 받아 간다. 새로 등록한 probe까지 실행되지 않게 하려면 Cron 삭제를 쓴다. 다시 켤 때는 보존한 ID의 행만 `disabled=false`로 되돌린다.

Worker 코드만 문제라면 6장과 같이 Worker → Deployments에서 정상 버전으로 Rollback한다.

probe를 끄면 새 결과가 쌓이지 않아 외부 확인으로 열린 문제는 자동으로 해결되지 않는다. 아래 조회로 남은 문제를 확인하고 필요하면 승인을 받아 직접 종료한다.

```sql
select id, app_id, feature_id, kind, opened_at
from public.incidents
where status='open' and metric_at_open->>'source'='external';
```

## 8. AI 비서 GitHub 앱 연결(T111) · 사람

설계는 [AI 비서 A단계 ADR](adr/2026-12-08-ai-agent-stage-a.md) 1·8절. 이 장의 비밀값은 배포 필수 목록에 넣지 않는다. 없으면 GitHub 연결만 503으로 꺼지고 기존 기능은 그대로다.

### 8.1 GitHub 앱 만들기 (처음 한 번)

ship-and-ping 조직 → Settings → Developer settings → GitHub Apps → **New GitHub App**.

| 칸 | 값 |
|---|---|
| GitHub App name | 예) `ShipAndPing AI`. 만든 뒤 앱 주소 `github.com/apps/{slug}`의 slug를 적어 둔다 |
| Homepage URL | `{WEB_ORIGIN}` |
| Callback URL | `{WEB_ORIGIN}/github/setup` |
| Expire user authorization tokens | 켬 |
| Request user authorization (OAuth) during installation | **켬**(설치 ID 소유 확인. 켜면 Setup URL은 쓰이지 않는다) |
| Webhook | Active 켬. URL `{Worker 주소}/github/webhook`, Secret은 무작위 32바이트 이상(예: `openssl rand -hex 32`) |
| Repository permissions | **Contents: Read-only, Metadata: Read-only**. 나머지는 모두 No access |
| Account permissions | 없음 |
| Subscribe to events | 고르지 않는다(installation·installation_repositories는 자동 전달) |
| Where can this GitHub App be installed | 시험 레포가 모두 조직에 있으면 Only on this account, 개인 계정 레포도 있으면 Any account(허용 목록이 서버에서 막는다) |

만든 뒤 **Generate a private key**로 받은 PEM을 로컬에서 PKCS#8로 바꾼다. 원본과 변환 파일 모두 레포에 넣지 않는다.

```sh
openssl pkcs8 -topk8 -nocrypt -in 받은파일.pem -out key-pkcs8.pem
```

### 8.2 값 넣기

| 위치 | 이름 | 값 |
|---|---|---|
| Worker `ship-and-ping-ingest` 비밀값(`npx wrangler@4.173.1 secret put 이름 --env production`) | `GITHUB_APP_ID` | 앱 설정 화면의 App ID |
| 〃 | `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET` | 앱 설정 화면의 Client ID와 새로 만든 Client secret |
| 〃 | `GITHUB_APP_PRIVATE_KEY` | `key-pkcs8.pem` 전체(`-----BEGIN PRIVATE KEY-----` 포함) |
| 〃 | `GITHUB_WEBHOOK_SECRET` | 8.1의 Webhook secret |
| `worker/wrangler.toml` `[env.production.vars]`(PR) | `GITHUB_APP_SLUG` | 8.1의 slug. 404 설치 삭제 전 `GET /app` 확인에도 쓴다 |
| 〃 | `AI_REPO_ALLOWLIST` | 허용할 레포의 숫자 id 쉼표 목록(`gh api repos/{owner}/{repo} --jq .id`). 각 id 옆에 레포 이름 주석. 비면 모든 레포를 거절한다 |
| GitHub 저장소 → Settings → Environments → production → **Variables** | `VITE_GITHUB_APP_SLUG` | 같은 slug. 비우면 앱 설정에 GitHub 연결 칸이 보이지 않는다 |

지금 운영 값(T118): `GITHUB_APP_SLUG = "shipandping-ai"`, `AI_REPO_ALLOWLIST = "1469897518,1489456135"`(ship-and-ping/ship-and-ping-backend, ship-and-ping/python-memo-sample — 예외 시험용 FastAPI 메모 앱, 비공개), `AI_MODEL = "gemini-3.5-flash-lite"`(T212, 가벼운 모델. 바꾸는 기준은 worker/README.md "모델과 무료 등급"), `AI_PAID_TIER`는 비워 둠(무료 등급이라 허용 목록 검사 유지). `VITE_GITHUB_APP_SLUG`도 `shipandping-ai`.

대시보드의 Worker 일반 변수(Variables)에는 넣지 않는다. 운영 배포가 `wrangler.toml` 값으로 덮어써서 다음 배포 때 지워진다.

### 8.3 적용 순서

1. Supabase 마이그레이션 `20261209000100_ai_stage_a.sql` 적용(운영 승인 후). 연결된 레포가 없으면 조사 대기열은 비어 있다.
2. 8.2의 Worker 비밀값과 `wrangler.toml` 값을 넣은 PR을 머지한 뒤 Worker 배포(3장 1번).
3. `VITE_GITHUB_APP_SLUG`를 넣고 Pages 배포.
4. T112 Worker(조사 Cron)는 그 뒤에 배포한다. 그 전에 쌓인 조사는 `queued`로 남아 체험 횟수를 붙잡는다. `skipped(stale)`로 끝내는 것은 `claim_ai_job`이므로, T112 Worker가 배포되어 `claim_ai_job`을 부르기 시작한 뒤에야 하루 넘게 쌓인 조사가 `skipped(stale)`가 되고 체험 횟수가 돌아온다.

### 8.4 확인

- 앱 설정 → **AI 원인 조사 · GitHub 연결** → GitHub에 설치하기 → Only select repositories로 허용 목록의 레포 하나 선택 → 쉽앤핑으로 돌아와 레포 고르기.
- 허용 목록에 없는 레포만 고르면 "시험 기간이라 아직 연결할 수 없어요"가 나와야 한다.
- GitHub 앱 설정 → Advanced → Recent Deliveries에서 웹훅 응답이 200(처리) 또는 202(무시)인지 본다. 401이면 웹훅 비밀값이 다르다.
- 연결 상태 확인(서비스 키 SQL):

  ```sql
  select installation_id, account_login, suspended_at from private.github_installations;
  select installation_id, repo_id, full_name from private.github_installation_repos;
  select reason, count(*) from private.ai_jobs where status in ('failed','skipped')
    and finished_at > now() - interval '1 day' group by reason;
  ```

### 8.5 끄기

- 연결만 막기: Worker 비밀값 `GITHUB_APP_CLIENT_SECRET`을 지우면 새 연결이 503이 된다. 조사까지 막으려면 `AI_REPO_ALLOWLIST`를 빈 값으로 바꾸는 PR을 배포한다(모든 레포 거절).
- GitHub 앱 자체를 지우면 설치 삭제 웹훅이 오지 않을 수 있고, 토큰 발급도 404가 아니라 401이 되어 설치 행이 자동으로 지워지지 않는다(일괄 삭제 방지와 같은 규칙). 조사는 토큰 발급 실패로 막혀 코드는 더 나가지 않는다. 회원의 "연결 끊기"는 그 앱의 연결(`app_repos`)과 보낸 사본·AI 보고서를 지우고, "기록도 지우기"를 고르면 조사 이력·활동 기록까지 지운다. 설치 행(`github_installations`·`github_installation_repos`, 계정 이름·레포 이름·id)은 남는다. 설치 행까지 지우려면 운영 승인 후 한 트랜잭션에서 `select private.ai_release_repos(installation_id, null) from private.github_installations;`(끊긴 앱마다 활동 한 줄, 진행 중 조사의 체험 횟수 돌려주기) 다음 `delete from private.github_installations;`를 실행한다. 설치·레포·연결·조사·보낸 사본·보고서가 cascade로 함께 지워지고 문제 기록과 알림은 남는다.
