# 쉽앤핑 안드로이드 앱(TWA)

쉽앤핑 웹(https://ship-and-ping.pages.dev)을 그대로 여는 안드로이드 앱이다. 구글 공식 [Trusted Web Activity](https://developer.chrome.com/docs/android/trusted-web-activity) 방식이며, 구글 공식 라이브러리 `com.google.androidbrowserhelper:androidbrowserhelper`로 `android/` Gradle 프로젝트를 직접 작성했다(Bubblewrap이 만드는 프로젝트와 같은 구조, 자바 코드 없음). 플레이 비공개 테스트(테스터 12명·14일)용이다.

| 항목 | 값 |
|---|---|
| 패키지 | `com.shipandping.app` (플레이 콘솔에 만든 앱, 바꿀 수 없음) |
| 시작 주소 | `https://ship-and-ping.pages.dev/apps` (대시보드. 로그인 전이면 웹이 `/login`으로 보냄) |
| 상태 표시줄 / 스플래시 배경 | `#261b40` / `#FAF9FC` (웹 manifest `theme_color` / `background_color`) |
| 아이콘 | `web/public`의 `icon-wordmark-192.png`(일반), `icon-wordmark-maskable-512.png`(Android 8 이상 적응형) |
| 버전 | `versionCode 1`, `versionName 0.1.0` (`android/app/build.gradle`) |
| SDK | `compileSdk`·`targetSdk` 36, `minSdk` 21, Android Gradle Plugin 8.13.1, Gradle 8.14.3, JDK 17 |
| 서명 | Play 앱 서명. 우리는 업로드 키만 가진다. 키는 **레포 밖**에 두고 서명 설정을 Gradle 파일에 넣지 않는다. |

## 준비물 (Windows)

1. [Android Studio](https://developer.android.com/studio) 최신 안정판. 내장 JDK(17 이상)와 Android SDK Platform 36을 SDK Manager에서 설치한다.
2. 이 레포를 받은 폴더. Android Studio에서 **File > Open**으로 `android` 폴더를 연다. 처음 열면 Gradle wrapper가 `gradle/wrapper/gradle-wrapper.properties`의 Gradle 8.14.3과 의존성을 받는다. Gradle을 따로 설치할 필요가 없다 — 명령줄에서도 `android` 폴더에서 `.\gradlew.bat`(macOS·Linux는 `./gradlew`)을 쓴다.
   - wrapper 파일(`gradlew`, `gradlew.bat`, `gradle/wrapper/gradle-wrapper.jar`)은 Gradle 공식 저장소 태그 [`v8.14.3`](https://github.com/gradle/gradle/tree/v8.14.3)의 파일 그대로다. `gradle-wrapper.jar`의 SHA-256은 `7d3a4ac4de1c32b59bc6a4eb8ecb8e612ccd0cf1ae1e99f66902da64df296172`이고, Gradle 공식 값 `https://services.gradle.org/distributions/gradle-8.14.3-wrapper.jar.sha256`과 같아야 한다. 확인: `certutil -hashfile android\gradle\wrapper\gradle-wrapper.jar SHA256`.
   - wrapper를 바꿀 때는 `.\gradlew.bat wrapper --gradle-version <버전>`으로 만들고 위 해시 확인을 다시 한다.
3. 키스토어를 둘 레포 밖 폴더. 예: `C:\keys\`.

## 업로드 키 만들기 (처음 한 번, 사용자가 직접)

1. Android Studio 메뉴 **Build > Generate Signed App Bundle or APK…** → **Android App Bundle** → Next.
2. **Key store path** 옆 **Create new…**:
   - Key store path: `C:\keys\shipandping-upload.jks` (레포 밖. 레포 안에 두면 안 된다. `.gitignore`에 `*.jks`·`*.keystore`가 있지만 경로 자체를 밖에 둔다.)
   - Password / Key password: 사용자가 정해 **비밀번호 관리자에만** 보관한다. 문서·커밋·채팅·에이전트에 적지 않는다.
   - Alias: `upload`, Validity: 25년 이상, Certificate: 이름 정도만 채운다.
3. 키스토어 파일은 비밀번호 관리자 첨부나 외장 저장소에 **백업**한다. 잃어버리면 플레이 콘솔에서 업로드 키 재설정을 요청해야 한다.
4. 업로드 키 지문(SHA-256)을 확인한다. 지문은 비밀이 아니다. Android Studio 내장 JDK의 `keytool`로:

   ```powershell
   & "C:\Program Files\Android\Android Studio\jbr\bin\keytool.exe" -list -v -keystore C:\keys\shipandping-upload.jks -alias upload
   ```

   비밀번호를 물으면 직접 입력한다(명령줄 인자 `-storepass`로 넘기지 않는다). 출력의 `SHA256:` 줄(`AB:CD:…` 32바이트)을 아래 [assetlinks 갱신](#assetlinks-갱신)에 쓴다.

## 빌드 (서명된 AAB)

1. **Build > Generate Signed App Bundle or APK…** → Android App Bundle → 위 키스토어·alias `upload`, 비밀번호 입력. "Remember passwords"는 켜지 않는다.
2. Build variant `release` → Create.
3. 결과: `android\app\release\app-release.aab`. 레포 밖(예: `C:\builds\shipandping\0.1.0-1.aab`)으로 옮겨 둔다. `android/.gitignore`가 `*.aab`·`app/release/`를 무시한다.

명령줄로 할 때(서명 없이 묶기만): `gradlew.bat bundleRelease` → `app\build\outputs\bundle\release\app-release.aab`. 이 파일은 서명이 없으므로 플레이에 올리려면 위 마법사로 만든다.

## 플레이 콘솔에 올리기 (첫 번째)

1. 테스트 및 출시 > 테스트 > **비공개 테스트** 트랙 → 새 버전 만들기 → AAB 업로드.
2. Play 앱 서명은 첫 업로드에서 켜진다(구글이 앱 서명 키를 만든다).
3. **설정 > 앱 무결성 > 앱 서명** 에서 "앱 서명 키 인증서"의 SHA-256을 복사한다. 같은 화면에 "업로드 키 인증서" 지문도 있다 — 위 `keytool` 출력과 같은지 확인한다.
4. [assetlinks 갱신](#assetlinks-갱신)을 끝까지(구글 API 확인 포함) 한 뒤 테스터에게 공개한다. 이 순서를 지키지 않으면 앱이 열릴 때 위에 주소창(Custom Tab)이 보인다.

## assetlinks 갱신

`web/public/.well-known/assetlinks.json`의 자리표시자 두 개를 실제 지문으로 **한 PR에서 함께** 바꾼다. 업로드 키 지문을 먼저 알아도 Play 앱 서명 키 지문이 나올 때(첫 AAB 업로드 뒤)까지 기다린다.

> 첫 업로드 2026-12-05, 두 지문 채움(업로드 키 `7F:15:…:94:70`, Play 앱 서명 키 `9F:09:…:49:04`).

| 자리표시자 | 넣을 값 | 어디서 |
|---|---|---|
| `REPLACE_WITH_UPLOAD_KEY_SHA256` | 업로드 키 SHA-256 | `keytool -list` 출력, 또는 플레이 콘솔 > 앱 무결성 > "업로드 키 인증서" |
| `REPLACE_WITH_PLAY_APP_SIGNING_KEY_SHA256` | 앱 서명 키 인증서 SHA-256 | 플레이 콘솔 > 앱 무결성 > "앱 서명 키 인증서" |

- 형식은 대문자 16진수 두 자리씩 콜론으로 이은 32바이트(`AB:CD:…:EF`)다.
- 플레이에서 받은 앱은 Play 앱 서명 키로, 직접 설치한 개발 빌드는 업로드 키로 서명되므로 둘 다 넣는다.
- **자리표시자와 실제 지문이 섞이면 배포되지 않는다.** `web/assetlinks.ts`의 `checkAssetLinks`가 "자리표시자 둘" 또는 "실제 지문 둘"만 통과시키고, Pages 빌드(`npm run build -- --mode pages`, `web/vite.config.ts`)와 `web/assetlinks.test.ts`가 이를 부른다. 그래서 PR CI와 배포 워크플로 둘 다 섞인 상태에서 실패한다. 형식·패키지 이름·지문 개수·중복도 같은 함수가 확인한다.

배포 후 아래 확인은 **필수**다. 하나라도 틀리면 테스터에게 공개하지 않는다.

1. `https://ship-and-ping.pages.dev/.well-known/assetlinks.json` 이 `content-type: application/json`으로 JSON을 주고, 지문 두 개가 플레이 콘솔 값과 같다. (T98 전에는 파일이 없어 `_redirects`의 `/* /index.html 200` SPA 대체가 `text/html`로 200을 주고 있었다. Pages는 실제 파일을 `_redirects`보다 먼저 내보내고, `web/pages-headers.ts`가 이 경로에 `Content-Type: application/json`을 붙인다. web CI가 `dist/.well-known/assetlinks.json`과 헤더를 확인한다.)
2. 구글 Digital Asset Links API로 확인한다. 응답의 `statements`에 `com.shipandping.app` 문장이 있고, `target.androidApp.certificate.sha256Fingerprint`에 두 지문이 모두 나와야 한다. 오류(`debugString`에 `ERROR`)가 있으면 고친다. 구글 쪽 캐시 때문에 바로 반영되지 않으면 몇 분 뒤 다시 본다.

   ```
   https://digitalassetlinks.googleapis.com/v1/statements:list?source.web.site=https://ship-and-ping.pages.dev&relation=delegate_permission/common.handle_all_urls
   ```

3. 기기에서: `adb shell pm get-app-links com.shipandping.app` 결과가 `verified`이고, 앱을 열었을 때 위에 주소창이 없다.

## 버전 올리기

1. `android/app/build.gradle`의 `versionCode`를 1 올린다(플레이는 같은 번호를 다시 받지 않는다). 사용자에게 보이는 `versionName`은 `0.1.1`처럼 올린다.
2. PR로 검토받고, 위 [빌드](#빌드-서명된-aab)로 AAB를 만들어 같은 트랙에 새 버전으로 올린다.
3. 웹만 바뀐 경우 앱을 다시 올릴 필요가 없다. 앱은 웹을 그대로 연다.

## 알림(웹 푸시)

- 웹은 표준 Web Push(서비스 워커 `web/public/sw.js` + `pushManager.subscribe`)를 쓴다. TWA는 기기의 Chrome이 웹을 그리므로 서비스 워커·푸시 구독이 그대로 동작한다.
- `AndroidManifest.xml`에 **알림 위임**(`DelegationService` + `SMALL_ICON`)을 넣었다. 웹의 알림이 Chrome 이름이 아니라 "쉽앤핑" 앱 이름·아이콘으로 뜨고, 웹의 `Notification.requestPermission()`이 앱의 안드로이드 알림 권한으로 연결된다. Android 13 이상용 `POST_NOTIFICATIONS` 권한과, 그 권한 창을 띄우는 `NotificationPermissionRequestActivity`도 선언했다(Bubblewrap 템플릿과 같다. 이 활동이 없으면 권한 창 없이 거절된다).
- TWA 안에서 웹은 `display-mode: standalone`으로 보여 `web/src/push.ts`의 `standalone()`이 참이 된다 → 설치된 앱과 같은 알림 켜기 흐름을 탄다.
- **아직 실기기 확인 전이다.** 비공개 테스트 첫 설치 후 확인할 것: (1) 앱에서 알림 켜기 → 안드로이드 권한 창이 뜬다, (2) 테스트 알림이 "쉽앤핑" 이름·종 모양 아이콘으로 뜬다, (3) 알림을 누르면 앱에서 해당 문제 화면이 열린다. 기본 브라우저가 Chrome이 아니면(삼성 인터넷 등) 위임 동작이 다를 수 있다 — 그때 결과를 이 문서에 적는다.

## 파일

| 경로 | 내용 |
|---|---|
| `android/settings.gradle`, `android/build.gradle`, `android/gradle.properties` | Gradle 설정 |
| `android/gradlew`, `android/gradlew.bat`, `android/gradle/wrapper/` | Gradle 8.14.3 wrapper(공식 태그 그대로), `android/.gitattributes`가 줄바꿈을 고정 |
| `web/assetlinks.ts` | assetlinks 검사(Pages 빌드·테스트 공용, 섞인 지문 차단) |
| `android/app/build.gradle` | 패키지·버전·SDK·의존성 |
| `android/app/src/main/AndroidManifest.xml` | 시작 활동, 시작 주소·색·스플래시, 주소 링크(`autoVerify`), 알림 위임 |
| `android/app/src/main/res/values/strings.xml` | 앱 이름, 시작 주소, 앱→사이트 자산 링크 |
| `android/app/src/main/res/values/colors.xml` | 웹 manifest와 같은 색 |
| `web/public/.well-known/assetlinks.json` | 사이트→앱 자산 링크(지문 두 자리) |
| `web/assetlinks.test.ts` | assetlinks 형식·패키지, 안드로이드 설정과 웹 manifest 일치 |
