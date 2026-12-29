# 앱을 켤 때, 느릴 때, 인터넷이 없을 때, 화면 오류, 설정 탭 (V2-T8, 2026-12-29)

사용자 요청: "디자인적으로 앱은 앱대로 해보자. 처음 앱을 들어갔을 때 로딩 화면과 기본적으로 갖춰야 하는 것들. 약간의 3D 같은 느낌도 줘".
설치한 앱(TWA·설치형 PWA)에서만 바뀐다. 브라우저 탭의 첫 그림, 소개, 로그인 화면은 origin/main과 픽셀까지 같다(아래 S2). 화면 오류 안내만 웹과 앱이 함께 쓴다.
규칙은 [디자인 시스템 5.1절](../../design-system.md#51-앱을-켤-때의-시작-화면-v2-t8-앱-모드-전용).

## 다시 찍기

```
cd web
npm run build
node qa/t8-app-launch.mjs                 # origin/main과 첫 화면을 비교하려면 --base <origin/main을 같은 방법으로 빌드한 폴더>
```

- 스크립트는 `vite.config.ts` 그대로 가짜 환경 값만 넣어 임시 폴더에 따로 빌드하고, Cloudflare Pages처럼 정적 파일·확장자 없는 주소·SPA 대체·`public/_headers`의 CSP를 붙여 연다. 인라인 스크립트나 style이 막히면 검사가 실패한다.
- 앱 모드는 Chrome의 `--app` 창으로 연다. 이 창은 안드로이드 앱처럼 `display-mode: standalone`이라 자바스크립트를 읽기 전 첫 그림도 실제 조건으로 그려진다(CDP 미디어 흉내로는 이 조건을 만들 수 없다).
- 데이터는 `qa/fixtures.mjs`의 가짜 값뿐이다. 결과 표와 그림 목록은 [`index.json`](index.json).
- 윈도우와 리눅스에서 같다. 이 기기 Chrome이 없으면 Playwright Chromium으로 연다.

## 화면

| 장면 | 밝은 | 어두운 |
|---|---|---|
| 켜는 장면 낱장(0초 → 2.7초 → 넘어가기 60·120·180ms → 홈) | [launch-strip-390-light.png](launch-strip-390-light.png) | [launch-strip-390-dark.png](launch-strip-390-dark.png) |
| 켤 때(1.8초, 떠오르며 왼쪽을 돌아본 자세) | [launch-390-light.png](launch-390-light.png) | [launch-390-dark.png](launch-390-dark.png) |
| 느릴 때(자바스크립트를 막고 7초) | [slow-390-light.png](slow-390-light.png) | [slow-390-dark.png](slow-390-dark.png) |
| 인터넷 없이 켤 때 | [offline-390-light.png](offline-390-light.png) | [offline-390-dark.png](offline-390-dark.png) |
| 화면 오류 | [error-390-light.png](error-390-light.png) | [error-390-dark.png](error-390-dark.png) |
| 설정 탭 정보 묶음 | [settings-390-light.png](settings-390-light.png) | [settings-390-dark.png](settings-390-dark.png) |
| 설정 > 개인정보처리방침 | [settings-privacy-390-light.png](settings-privacy-390-light.png) | [settings-privacy-390-dark.png](settings-privacy-390-dark.png) |
| 설정 > 오픈소스 고지 | [settings-notices-390-light.png](settings-notices-390-light.png) | [settings-notices-390-dark.png](settings-notices-390-dark.png) |
| 폭 320 · 글자 200% | [느릴 때](slow-320-text200.png) · [오프라인](offline-320-text200.png) · [화면 오류](error-320-text200.png) · [설정](settings-320-text200.png) | |

낱장은 시작 화면의 CSS 애니메이션을 멈춰 정해진 시각으로 옮겨 찍었다(같은 시각이면 같은 그림이 나오게). 실제 속도로 잰 값은 아래 검사 표에 있다.

## 안드로이드 시작 그림과 이어지는 근거

androidbrowserhelper 2.8.0(`android/app/build.gradle`)의 내려받은 jar를 `javap -c`로 풀어 확인했다.

| 단계 | 2.8.0이 하는 일 | 웹에서 맞춘 값 |
|---|---|---|
| 그림 크기 | `PwaWrapperSplashScreenStrategy.showSplashScreen`이 `Utils.convertDrawableToBitmap`으로 그림을 비트맵으로 만든다. 이 함수는 `Drawable.getIntrinsicWidth/Height` 크기로 그린다. 그림이 `drawable-xxhdpi`(밀도 3)에만 있어 기기 밀도 d에서 512 × d / 3 px, 곧 CSS px로 512 / 3 = 170.67 | `--lc-size: calc(512px / 3)` |
| 놓는 방식 | `LauncherActivity.getSplashImageScaleType`이 `ImageView.ScaleType.CENTER`를 돌려준다. `MATCH_PARENT` ImageView 가운데에 원래 크기로, 바탕은 `SPLASH_SCREEN_BACKGROUND_COLOR` | 화면 가운데(위아래 같은 `1fr` 칸), 바탕 `#efeeeb`·`#121417`(colors.xml과 시험으로 맞춤) |
| 그림 내용 | `drawable-xxhdpi/splash.png` = `m3b-clay-icon.svg`에서 바탕 판만 뺀 512 그림(`qa/t177-splash.mjs`) | 같은 SVG의 캐릭터 겹(`translate(36 -3.6) scale(2.2)`)을 겹마다 나눈 것. 모양이 같은지 시험이 본다 |
| Chrome으로 넘김 | `makeSplashScreenParamsBundle`이 비트맵과 `KEY_SPLASH_SCREEN_SCALE_TYPE`(CENTER), 바탕색, 사라지는 시간(manifest 300ms)을 Chrome에 넘긴다. Chrome은 같은 그림을 같은 방식으로 보이다가 페이지가 그려지면 300ms 동안 사라지게 한다 | 그 아래에서 웹 시작 화면이 같은 자리에 이미 그려져 있다 |

기기마다 다를 수 있는 오차

- **세로 위치**: 첫 단계(앱 활동)는 `EdgeToEdgeController`가 감싼 창 전체(상태 표시줄·내비게이션 띠 포함)의 가운데에 그린다. 웹 화면의 가운데는 그 띠들을 뺀 영역의 가운데라, Chrome이 띠 아래까지 그리지 않는 기기에서는 (상태 표시줄 높이 - 내비게이션 띠 높이) / 2만큼 다르다. 흔한 값으로 제스처 띠 기기 약 0~4dp, 세 단추 띠 기기 약 12dp다. Chrome 단계와 웹 사이는 같은 영역의 가운데라 이 오차가 없다.
- **크기 반올림**: 비트맵 크기는 정수 px로 반올림되어 1 기기 px 안쪽이다.
- **밀도가 3이 아닌 기기**: xxhdpi 그림을 늘이거나 줄여 그려 테두리가 아주 조금 흐릴 수 있다. CSS 크기는 같다.
- 실제 기기와 TWA에서는 아직 확인하지 않았다(아래 재지 못한 것).

## 첫 화면 용량

`qa/t8-app-launch.mjs`가 같은 가짜 환경으로 빌드한 두 판을 잰 값(바이트).

| 파일 | origin/main | 이 판 | 늘어난 양 | 받는 곳 |
|---|---|---|---|---|
| `index.html` | 1,564 (gzip 700) | 4,854 (gzip 1,913) | +3,290 (gzip +1,213) | 웹과 앱 모두. 브라우저 탭은 hidden이라 그리지 않는다 |
| `first-paint.css` | 531 (gzip 419) | 7,757 (gzip 3,561) | +7,226 (gzip +3,142) | 설치한 앱만 기다린다. 브라우저 탭은 `media`가 맞지 않아 그리기를 막지 않는다 |
| 합계(앱) | | | gzip 약 +4.4KB | |

## 검사(재는 방법 M2, 상황 S1~S7)

전부 [`index.json`](index.json)의 `checks`에 있다. 2026-12-29 실행에서 72개 모두 통과했다.

| 번호 | 확인한 것 | 결과 |
|---|---|---|
| S1 | 자바스크립트와 로그인 확인을 1초씩 늦춰 켠다. 프레임마다 시작 화면을 적는다 | 첫 프레임부터 양이 화면 가운데 170.7px 칸에 있다. 빈 프레임 0. 기다리는 동안 같은 요소가 이어져 떠오르기 높이가 튄 프레임 0(최대 6px). 홈이 그려진 프레임에 바로 넘어가기 시작해 약 270ms 뒤 사라짐(지우는 타이머 260ms, 프레임 단위 측정). CSP 위반 0 |
| S2 | 같은 빌드를 브라우저 탭으로 `/`, `/login`, `/apps` | 시작 화면이 한 프레임도 보이지 않고 DOM에서 지워진다. origin/main 빌드와 픽셀 차이 0(밝은·어두운 6장) |
| S3 | 자바스크립트 파일 요청을 막고 7초 | 5.5초에는 숨어 있고 7초에는 조금 걸리고 있어요와 다시 시도(118×48)가 보인다. 누르면 다시 열려 홈이 나온다. 대비 6.8~15.2 |
| S4 | 한 번 연 뒤 네트워크를 끊고 다시 켜고 다시 잇는다 | 저장한 것은 오프라인 화면 파일 네 개뿐. 오프라인 안내가 나오고 주소 안 값(`?next=…`)이 화면·저장소에 없다. 연결되면 열려던 주소를 한 번만 다시 연다 |
| S5 | 서버가 화면 이동 요청에 500 | 오프라인 화면으로 바뀌지 않고 서버 응답(500)이 그대로 나온다 |
| S6 | 가짜 앱 이름을 글자가 아닌 값으로 답해 홈 목록을 그리다 멈추게 한다 | 문제가 생겼어요, 다시 열기·홈으로(48 이상). 오류 원문과 가짜 값이 화면·콘솔에 없다. 다시 열기 뒤 같은 오류로 돌아와도 한 번만 열린다 |
| S7 | 동작 줄이기를 켜고 켠다 | 기다리는 동안 움직임 0, 넘어가기는 `lc-leave` 150ms 하나. 동작 줄이기에서도 6초 뒤 느릴 때 안내가 나온다 |
| 설정 | 정보 묶음, 두 문서 화면 | 화면 버전 `YYYY.MM.DD-6자`, 두 문서에서 뒤로 가기로 설정에 돌아온다 |
| 200% | 폭 320, 기본 글자 32px | 느릴 때·오프라인·화면 오류·설정에서 가로 넘침과 잘림 0 |

## 재지 못한 것

- 실제 안드로이드 기기의 TWA에서 시작 그림 → 웹 시작 화면이 이어지는 모습과 세로 오차. `android/`는 고치지 않았고 새 번들도 만들지 않았다. 웹만 배포되면 지금 앱(0.1.4)에도 그대로 적용된다.
- 화면 낭독기(TalkBack)로 상태 문장을 실제로 들어 본 것. 대신 시작 화면 요소를 다시 그리지 않고 이어받아 상태 문장 요소가 하나뿐이고 글이 바뀔 때만 바뀌는 것을 시험으로 확인했다.
- 노치·제스처 띠 안전 영역은 브라우저에서 흉내 낼 수 없어 CSS의 `env(safe-area-inset-*)` 사용만 확인했다.
