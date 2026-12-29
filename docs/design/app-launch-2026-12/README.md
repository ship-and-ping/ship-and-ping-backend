# 앱을 켤 때, 느릴 때, 인터넷이 없을 때, 화면 오류, 설정 탭 (V2-T8, 2026-12-29)

사용자 요청: "디자인적으로 앱은 앱대로 해보자. 처음 앱을 들어갔을 때 로딩 화면과 기본적으로 갖춰야 하는 것들. 약간의 3D 같은 느낌도 줘".
사용자가 화면을 여러 차례 보고 **은은한 빛과 원래 두께의 아이콘 글자**를 골랐다. 기준은 [`reference/`](reference/README.md)의 HTML 세 개와 [`reference.png`](reference/reference.png)다.
설치한 앱(TWA·설치형 PWA)에서만 바뀐다. 브라우저 탭의 첫 그림, 소개, 로그인 화면은 origin/main과 픽셀까지 같다(아래 S2). 화면 오류 안내와 설정 탭은 이번 결정에서 바꾸지 않았다.
규칙은 [디자인 시스템 5.1절](../../design-system.md#51-앱을-켤-때의-시작-화면-v2-t8-앱-모드-전용).

## 다시 찍기

```
cd web
npm run build
node qa/t8-app-launch.mjs   # 비교: --base <origin/main 빌드 폴더> --frames-base <31291cb 빌드 폴더>
```

- 스크립트는 `vite.config.ts` 그대로 가짜 환경 값만 넣어 임시 폴더에 따로 빌드하고, Cloudflare Pages처럼 정적 파일·확장자 없는 주소·SPA 대체·`public/_headers`의 CSP를 붙여 연다. 인라인 스크립트나 style이 막히면 검사가 실패한다.
- 비교용 빌드는 같은 가짜 환경 값(`qa/t8-app-launch.mjs`의 `fixtureEnv`)으로 `npx vite build --outDir <폴더>`를 해당 판에서 돌려 만든다.
- 앱 모드는 Chrome의 `--app` 창으로 연다. 이 창은 안드로이드 앱처럼 `display-mode: standalone`이라 자바스크립트를 읽기 전 첫 그림도 실제 조건으로 그려진다(CDP 미디어 흉내로는 이 조건을 만들 수 없다).
- 데이터는 `qa/fixtures.mjs`의 가짜 값뿐이다. 결과 표와 그림 목록은 [`index.json`](index.json). `T8_ONLY=S1,cpu4`처럼 장면을 골라 돌릴 수 있다.

## 화면

| 장면 | 밝은 | 어두운 |
|---|---|---|
| 켜는 장면 낱장(0초 → 0.3초 → 0.7초 → 1.8초 → 넘어가기 60·120·180ms → 홈) | [launch-strip-390-light.png](launch-strip-390-light.png) | [launch-strip-390-dark.png](launch-strip-390-dark.png) |
| 켤 때(1.8초, 다 커져 떠오르며 돌아본 자세) | [launch-390-light.png](launch-390-light.png) | [launch-390-dark.png](launch-390-dark.png) |
| 6초 넘게 걸릴 때(자바스크립트를 막고 7초) | [slow-390-light.png](slow-390-light.png) | [slow-390-dark.png](slow-390-dark.png) |
| 인터넷 없이 켤 때 | [offline-390-light.png](offline-390-light.png) | [offline-390-dark.png](offline-390-dark.png) |
| 화면 오류(바꾸지 않음) | [error-390-light.png](error-390-light.png) | [error-390-dark.png](error-390-dark.png) |
| 설정 탭 정보 묶음(바꾸지 않음) | [settings-390-light.png](settings-390-light.png) | [settings-390-dark.png](settings-390-dark.png) |
| 설정 > 개인정보처리방침 | [settings-privacy-390-light.png](settings-privacy-390-light.png) | [settings-privacy-390-dark.png](settings-privacy-390-dark.png) |
| 설정 > 오픈소스 고지 | [settings-notices-390-light.png](settings-notices-390-light.png) | [settings-notices-390-dark.png](settings-notices-390-dark.png) |
| 폭 320 · 글자 200% | [느릴 때](slow-320-text200.png) · [오프라인](offline-320-text200.png) · [화면 오류](error-320-text200.png) · [설정](settings-320-text200.png) | |

낱장은 시작 화면의 CSS 애니메이션을 멈춰 정해진 시각으로 옮겨 찍었다(같은 시각이면 같은 그림이 나오게). 0초는 시작 그림과 같은 첫 그림이고 빛과 이름은 아직 투명하다. 실제 속도로 잰 값은 아래 검사 표에 있다.

## 기준에서 옮기며 바꾼 것

- 빛의 상대 색 표기(`rgb(from …)`)는 오래된 브라우저에서 안 되므로 색을 `r, g, b` 값으로 두고 `rgba(var(--g1), 알파)`로 풀었다. 그러데이션 멈춤 값은 기준 그대로다.
- 와이파이 빗금 둘레의 틈은 바탕색으로 칠하지 않고 SVG 마스크로 뚫었다(회색 빛 위에 테두리가 비치지 않게).
- 눈 깜빡임과 말풍선은 SVG 안 요소가 아니라 겹 요소째(`scale`, `translate`) 움직여 합성 단계에서 돌게 했다. 말풍선 점만 SVG 안에서 움직이고 6초 뒤에만 돈다.
- 느릴 때 말풍선 쪽을 올려다보는 돌아보기는 기준의 8~16도를 따르되, 6초에 켤 때의 돌아보기가 있는 각도(약 2도)에서 출발해 600ms 동안 12도로 옮긴 뒤 오가게 했다(바로 바꾸면 6도쯤 튄다). 같은 요소의 애니메이션은 같은 때 시작하므로 6초의 각도를 계산할 수 있고, 시험이 그 값을 확인한다.
- 동작 줄이기에서는 양을 커지게 하지 않고 시작 그림 크기 그대로 둔다(시작 그림에서 크기가 튀지 않게). 빛·이름·말풍선은 멈춘 채 보이고, 6초 뒤 바뀜과 넘어가기만 150ms 투명도 전환이다.
- 오프라인 화면의 돌아보기는 기준처럼 -7도에서 시작하지 않고 정면에서 시작한다(시작 그림 다음에 바로 이 화면이 올 수 있어서).
- 이름 SVG는 `aria-hidden`이다. 화면 낭독기는 상태 문장("쉽앤핑을 여는 중이에요") 하나만 듣는다.

## 안드로이드 시작 그림과 이어지는 근거

androidbrowserhelper 2.8.0(`android/app/build.gradle`)의 내려받은 jar를 `javap -c`로 풀어 확인했다.

| 단계 | 2.8.0이 하는 일 | 웹에서 맞춘 값 |
|---|---|---|
| 그림 크기 | `PwaWrapperSplashScreenStrategy.showSplashScreen`이 `Utils.convertDrawableToBitmap`으로 그림을 비트맵으로 만든다. 이 함수는 `Drawable.getIntrinsicWidth/Height` 크기로 그린다. 그림이 `drawable-xxhdpi`(밀도 3)에만 있어 기기 밀도 d에서 512 × d / 3 px, 곧 CSS px로 512 / 3 = 170.67 | `--lc-size: calc(512px / 3)` |
| 놓는 방식 | `LauncherActivity.getSplashImageScaleType`이 `ImageView.ScaleType.CENTER`를 돌려준다. `MATCH_PARENT` ImageView 가운데에 원래 크기로, 바탕은 `SPLASH_SCREEN_BACKGROUND_COLOR` | 화면 가운데(위아래 같은 `1fr` 칸), 바탕 `#efeeeb`·`#121417`(colors.xml과 시험으로 맞춤) |
| 그림 내용 | `drawable-xxhdpi/splash.png` = `m3b-clay-icon.svg`에서 바탕 판만 뺀 512 그림(`qa/t177-splash.mjs`) | 같은 SVG의 캐릭터 겹(`translate(36 -3.6) scale(2.2)`)을 겹마다 나눈 것. 몸 윤곽, 그림자·하이라이트·털 점의 자리와 크기, 눈의 자리가 원본과 같은지 시험이 본다. 기준 그림대로 눈이 조금 크고 작은 빛이 있으며 털 점은 옅다(0.15) |
| Chrome으로 넘김 | `makeSplashScreenParamsBundle`이 비트맵과 `KEY_SPLASH_SCREEN_SCALE_TYPE`(CENTER), 바탕색, 사라지는 시간(manifest 300ms)을 Chrome에 넘긴다. Chrome은 같은 그림을 같은 방식으로 보이다가 페이지가 그려지면 300ms 동안 사라지게 한다 | 그 아래에서 웹 시작 화면이 같은 자리에 이미 그려져 있다 |

기기마다 다를 수 있는 오차

- **세로 위치**: 첫 단계(앱 활동)는 `EdgeToEdgeController`가 감싼 창 전체(상태 표시줄·내비게이션 띠 포함)의 가운데에 그린다. 웹 화면의 가운데는 그 띠들을 뺀 영역의 가운데라, Chrome이 띠 아래까지 그리지 않는 기기에서는 (상태 표시줄 높이 - 내비게이션 띠 높이) / 2만큼 다르다. 흔한 값으로 제스처 띠 기기 약 0~4dp, 세 단추 띠 기기 약 12dp다. Chrome 단계와 웹 사이는 같은 영역의 가운데라 이 오차가 없다.
- **크기 반올림**: 비트맵 크기는 정수 px로 반올림되어 1 기기 px 안쪽이다.
- **밀도가 3이 아닌 기기**: xxhdpi 그림을 늘이거나 줄여 그려 테두리가 아주 조금 흐릴 수 있다. CSS 크기는 같다.
- 실제 기기와 TWA에서는 아직 확인하지 않았다(아래 재지 못한 것).

## 첫 화면 용량

`qa/t8-app-launch.mjs`가 같은 가짜 환경으로 빌드한 세 판을 잰 값(바이트). 바꾸기 전은 31291cb(지난 시작 화면).

| 파일 | origin/main | 바꾸기 전(31291cb) | 이 판 | 바꾸기 전보다 | 받는 곳 |
|---|---|---|---|---|---|
| `index.html` | 1,564 (gzip 700) | 4,854 (gzip 1,915) | 13,659 (gzip 4,341) | +8,805 (gzip +2,426) | 웹과 앱 모두. 브라우저 탭은 hidden이라 그리지 않고 JS가 지운다 |
| `first-paint.css` | 531 (gzip 419) | 7,757 (gzip 3,561) | 14,110 (gzip 5,542) | +6,353 (gzip +1,981) | 설치한 앱만 기다린다. 브라우저 탭은 `media`가 맞지 않아 그리기를 막지 않는다 |
| 합계 | | | | gzip 약 +4.4KB | origin/main보다는 gzip 약 +8.8KB |

늘어난 것의 대부분은 이름 SVG(원래 아이콘 글자 윤곽, gzip 약 2KB), 옆면 겹 여섯 장, 빛 그러데이션과 설명 주석이다. 몸 윤곽은 한 번만 두고 옆면 겹이 `<use>`로 함께 쓴다.

## CPU 4배에서 켜는 장면

Chrome `--app` 창에서 CDP `Emulation.setCPUThrottlingRate` 4로 두고, JS를 0.5초·로그인 확인을 2초 늦춰 켠다. 시작 화면이 보인 동안의 `requestAnimationFrame` 간격을 이 판과 바꾸기 전 판(31291cb)에서 번갈아 세 번씩 재 가운데 값을 쓴다(`index.json`의 `cpu4_launch_frames`).

| 판 | 보인 시간 | 프레임 | 초당 프레임 | 간격 p95 | 34ms 넘는 간격 | 가장 긴 간격 |
|---|---|---|---|---|---|---|
| 바꾸기 전(31291cb) | 2,658ms | 134 | 50.0 | 16.9ms | 4 | 200.0ms |
| 이 판 | 2,656ms | 124 | 46.3 | 16.8ms | 5 | 300.0ms |

- 같은 날 다섯 번 잰 범위: 이 판 초당 45.7~47.7, 바꾸기 전 48.2~50.3. 가장 긴 간격은 이 판 200~300ms, 바꾸기 전 150~217ms. p95는 두 판 모두 16.8~16.9ms, 34ms 넘는 간격은 이 판 5~6개, 바꾸기 전 4~5개.
- 긴 간격은 두 판 모두 앱 JS를 읽고 실행하는 동안 생긴다. 이 판은 첫 HTML과 CSS가 커져 그 시간이 조금 길다. 움직임은 모두 transform·opacity라 합성 단계에서 돌고, 이 값(rAF 간격)은 메인 스레드가 비는 정도를 잰 것이다.

## 고친 결함: 큰 글자에서 오프라인 화면의 양과 안내가 첫 화면 아래로 밀림

- 원인: `offline.css`의 `.offline`이 `min-height`만 있고 `grid-template-rows: 1fr auto 1fr`라서, 글자가 커져 아래 칸이 길어지면 위 칸도 같은 만큼 늘었다.
- 고침: `.offline`의 높이를 화면 높이로 정하고 그 안에서 스크롤한다. 안내 칸(시작 화면의 `.lc-note`, 오프라인의 `.offline-note`)은 높이 0으로 두고 글이 아래로 넘쳐 그려진다. 그래서 양은 가운데에 그대로 있고 안내 제목이 첫 화면에 보이며 나머지는 스크롤로 닿는다. 오프라인 파일이 바뀌어 `sw.js`의 저장 이름도 바뀌었다.
- 검사: 폭 320·글자 32px에서 양 전체와 안내 제목의 윗부분이 스크롤하지 않은 첫 화면 안에 있고, 단추는 스크롤하면 화면 안에 들어오는지 본다. 고치기 전 코드에서 오프라인은 양이 617~788px(화면 640px)이라 실패했고, 느릴 때와 화면 오류는 통과했다. 고친 뒤 셋 모두 통과한다.

## 오픈소스 고지

`web/public/third-party-notices.txt`에 빌드 묶음에 실제로 들어가는 React, react-dom, scheduler, react-router(·react-router-dom), @supabase/supabase-js와 그 하위 묶음(auth-js, functions-js, postgrest-js, realtime-js, phoenix, storage-js), iceberg-js, tslib의 이름·판·저장소와 라이선스 전문을 `node_modules`의 실제 파일 그대로 넣었다. 기존 qrcode.react(qrcodegen 포함) 고지는 그대로다.

- 시험(`v2-t8-app-launch.test.tsx`): `package-lock.json`의 운영 의존성마다 이름·판 줄과 라이선스 파일 전문이 고지에 있는지 본다. 브라우저 묶음에 들어가지 않는 `cookie`, `set-cookie-parser`(react-router의 서버 쪽 도구)만 이유와 함께 뺀다. 고치기 전 고지로는 14개가 실패한다.
- 화면 검사(`qa/t8-app-launch.mjs`): 빌드할 때 묶음에 든 모듈에서 패키지를 모아 고지에 모두 있는지 본다.

## 검사(재는 방법 M2, 상황 S1~S7)

전부 [`index.json`](index.json)의 `checks`에 있다. 2026-12-29 마지막 실행에서 81개 모두 통과했다.

| 번호 | 확인한 것 | 결과 |
|---|---|---|
| S1 | 자바스크립트와 로그인 확인을 1초씩 늦춰 켠다. 프레임마다 시작 화면을 적는다 | 첫 프레임은 화면 가운데 170.7px 칸(시작 그림과 같은 자리·크기). 빈 프레임 0. 약 0.53초에 1.55배(264px)까지 커진다. 같은 요소가 이어지고 튐 0(떠오르기 최대 10px). 홈이 그려진 프레임에 바로 넘어가 약 270ms 뒤 사라짐. CSP 위반 0. 밝은·어두운 |
| S2 | 같은 빌드를 브라우저 탭으로 `/`, `/login`, `/apps` | 시작 화면이 한 프레임도 보이지 않고 DOM에서 지워진다. origin/main 빌드와 첫 화면 픽셀 차이 0(밝은·어두운 6장) |
| S3 | 자바스크립트 파일 요청을 막고 7초 | 5.5초에는 숨어 있고 7초에는 조금 걸리고 있어요와 다시 시도(118×48), 말풍선이 보인다. 6초에 올려다볼 때 돌아보기 변화는 프레임당 0.44도 이하(튐 없음), 7초 각도 약 12도. 누르면 다시 열려 홈. 대비 6.8~15.2 |
| S4 | 한 번 연 뒤 네트워크를 끊고 다시 켜고 다시 잇는다 | 저장한 것은 오프라인 화면 파일 세 개뿐. 오프라인 안내가 나오고 주소 안 값(`?next=…`)이 화면·저장소에 없다. 연결되면 열려던 주소를 한 번만 다시 연다 |
| S5 | 서버가 화면 이동 요청에 500 | 오프라인 화면으로 바뀌지 않고 서버 응답(500)이 그대로 나온다 |
| S6 | 가짜 앱 이름을 글자가 아닌 값으로 답해 홈 목록을 그리다 멈추게 한다 | 문제가 생겼어요, 다시 열기·홈으로(48 이상). 오류 원문과 가짜 값이 화면·콘솔에 없다. 다시 열기 뒤 같은 오류로 돌아와도 한 번만 열린다 |
| S7 | 동작 줄이기를 켜고 켠다 | 기다리는 동안 움직임 0, 넘어가기는 `lc-leave` 150ms 하나. 6초 뒤 안내와 말풍선이 나오고 이름은 사라지며 양은 170.7px 그대로 |
| 설정 | 정보 묶음, 두 문서 화면 | 화면 버전 `YYYY.MM.DD-6자`, 두 문서에서 뒤로 가기로 설정에 돌아온다 |
| 200% | 폭 320, 기본 글자 32px | 느릴 때·오프라인·화면 오류·설정에서 가로 넘침과 잘림 0. 느릴 때·오프라인·화면 오류에서 양과 안내 제목이 첫 화면에 보이고 단추는 스크롤로 닿는다 |
| CPU 4배 | 위 표 | 34ms 넘는 간격이 바꾸기 전보다 3개 넘게 늘지 않는다 |
| 고지 | 빌드 묶음의 패키지 | 고지에 모두 있다 |

## 재지 못한 것

- 실제 안드로이드 기기의 TWA에서 시작 그림 → 웹 시작 화면이 이어지는 모습과 세로 오차. `android/`는 고치지 않았고 새 번들도 만들지 않았다. 웹만 배포되면 지금 앱(0.1.4)에도 그대로 적용된다.
- 화면 낭독기(TalkBack)로 상태 문장을 실제로 들어 본 것. 대신 시작 화면 요소를 다시 그리지 않고 이어받아 상태 문장 요소가 하나뿐이고 글이 바뀔 때만 바뀌는 것을 시험으로 확인했다.
- 노치·제스처 띠 안전 영역은 브라우저에서 흉내 낼 수 없어 CSS의 `env(safe-area-inset-*)` 사용만 확인했다.
- 실제 저사양 기기의 프레임. 위 CPU 4배 값은 데스크톱 크롬에서 흉내 낸 것이다.
