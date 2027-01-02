# 쉽앤핑 안드로이드 앱(TWA)

쉽앤핑 웹(https://ship-and-ping.pages.dev)을 그대로 여는 안드로이드 앱이다. 구글 공식 [Trusted Web Activity](https://developer.chrome.com/docs/android/trusted-web-activity) 방식이며, 구글 공식 라이브러리 `com.google.androidbrowserhelper:androidbrowserhelper`로 `android/` Gradle 프로젝트를 직접 작성했다(Bubblewrap이 만드는 프로젝트와 같은 구조, 자바 코드 없음). 플레이 비공개 테스트(테스터 12명·14일)용이다.

| 항목 | 값 |
|---|---|
| 패키지 | `com.shipandping.app` (플레이 콘솔에 만든 앱, 바꿀 수 없음) |
| 시작 주소 | `https://ship-and-ping.pages.dev/apps` (대시보드. 로그인 전이면 웹이 `/login`으로 보냄) |
| 상태 표시줄 / 스플래시 배경 | 밝은 기기 `#efeeeb` / `#efeeeb`, 어두운 기기 `#121417` / `#121417` (T171 서리 유리 B4. `values/colors.xml`·`values-night/colors.xml`, 웹 manifest `theme_color` / `background_color`와 tokens.css의 `--sp-bg`). 내비게이션 띠도 같은 색. 0.1.3까지는 밤하늘 테마 `#070f22` / `#0d1f3d`, 0.1.2까지는 `#261b40` / `#FAF9FC` |
| 스플래시 그림 | `drawable-xxhdpi/splash.png` 512×512, 투명 바탕에 캐릭터만(글자·둥근 판 없음, T177). `web/qa/t177-splash.mjs`가 `docs/design/mascot-2026-12/m3b-clay-icon.svg`에서 바탕 판만 빼 런처 전경층과 같은 배치로 만든다. 0.1.3까지는 보라 워드마크였다. 그 그림을 만들던 `scripts/splash-from-wordmark.py`는 새 그림을 덮어쓰지 않도록 지웠다(T177 수정 1회차) |
| 아이콘 | 캐릭터 M3 B 보슬보슬 클레이(T163, [기록](개선-기록/mascot-2026-12.md)). Android 8 이상 적응형: 배경층 연보라 그라데이션 vector `drawable/ic_launcher_background.xml`, 전경층 432px PNG `drawable-nodpi/ic_launcher_foreground_image.png`, Android 13 테마 아이콘용 단색 층 `drawable/ic_launcher_monochrome.xml`. Android 7 이하는 `mipmap-xxxhdpi/ic_launcher.png`(192). 그림은 `web/qa/t163-mascot-assets.mjs`가 `docs/design/mascot-2026-12/m3b-clay-icon.svg`에서 만든다. 0.1.3까지 쓰던 퍼플 바탕 `@color/iconBackground` `#261b40`은 어두운 판 선택지로 남겨 두었다 |
| 알림 아이콘 | `drawable/ic_notification_icon.xml`. 상태 표시줄과 알림 목록에 쓰는 흰색 단색 양(V2-T9, [비교 그림](design/notification-icon-2027-01/README.md)). `docs/design/mascot-2026-12/m3b-mono.svg`의 윤곽과 눈을 24dp에 맞게 단순하게 고쳤다. 0.1.4까지는 종 모양이었다 |
| 버전 | `versionCode 6`, `versionName 0.1.5` (`android/app/build.gradle`) |
| SDK | `compileSdk`·`targetSdk` 36, `minSdk` 24 (Android 7.0 이상), Android Gradle Plugin 8.13.1, Gradle 8.14.3, JDK 17 |
| 의존성 | `androidbrowserhelper` 2.8.0 → `androidx.browser` 1.10.0(정식판), `androidx.core` 1.17.0(compileSdk 36·AGP 8.9.1 이상 필요, 위 조합으로 충족) |
| 서명 | Play 앱 서명. 우리는 업로드 키만 가진다. 키 파일은 **레포 밖**에 두고, 경로·비밀번호는 git이 무시하는 `android/keystore.properties`에 사용자가 직접 적는다([자동 서명](#keystoreproperties-만들기-자동-서명)). 이 파일이 없으면 서명 없는 번들을 만든다. |

### 업로드 기록

| 날짜 | 버전 | 결과 |
|---|---|---|
| 2026-12-05 | `versionCode 1` / `0.1.0`, `minSdk 21` | **거절**: "Play 자동 보호를 사용하려면 최소 SDK 버전이 24 이상이어야 합니다." → `minSdk 24`, `androidbrowserhelper` 2.6.2 → 2.8.0(알파 `androidx.browser` 1.9.0-alpha04 제거) |
| | `versionCode 2` / `0.1.1`, `minSdk 24` | 비공개 테스트 배포. **실행 즉시 종료**([실행 즉시 종료(T109)](#실행-즉시-종료t109)) |
| | `versionCode 3` / `0.1.2` | `ManageDataLauncherActivity` 선언. 비공개 테스트에 올라감. 웹이 밤하늘 테마로 바뀐 뒤 퍼플 상태 표시줄·흰 내비게이션 띠·흰 스플래시가 남음 |
| | `versionCode 4` / `0.1.3` | 밤하늘 테마 색(상태 표시줄 `#070f22`, 내비게이션 띠·스플래시 `#0d1f3d`)과 투명 바탕 스플래시 그림(T147). 다시 올릴 번들 |
| | `versionCode 5` / `0.1.4` | 캐릭터 런처 아이콘(T163)과 서리 유리 색(상태 표시줄·내비게이션 띠·스플래시 밝은 기기 `#efeeeb`, 어두운 기기 `#121417`, T171)과 캐릭터 스플래시 그림(T177)을 처음 싣는 번들. 출시는 사용자가 따로 정한다 |
| 2026-12-25 | `versionCode 5` / `0.1.4` | T177·T178 반영 번들을 비공개 테스트(Alpha)에 올려 검토 제출. `0.1.3`을 대체 |
| | `versionCode 6` / `0.1.5` | 알림 아이콘을 종에서 양으로 바꾼 번들(V2-T9). 아직 올리지 않았다 |

`versionCode 1`은 거절됐더라도 플레이가 번호를 기억할 수 있으므로 2부터 쓴다.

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
   - Password / Key password: 사용자가 정해 **비밀번호 관리자에만** 보관한다. 문서·커밋·채팅·에이전트에 적지 않는다(자기 PC의 git이 무시하는 `android/keystore.properties`에만 예외로 적는다).
   - Alias: `upload`, Validity: 25년 이상, Certificate: 이름 정도만 채운다.
3. 키스토어 파일은 비밀번호 관리자 첨부나 외장 저장소에 **백업**한다. 잃어버리면 플레이 콘솔에서 업로드 키 재설정을 요청해야 한다.
4. 업로드 키 지문(SHA-256)을 확인한다. 지문은 비밀이 아니다. Android Studio 내장 JDK의 `keytool`로:

   ```powershell
   & "C:\Program Files\Android\Android Studio\jbr\bin\keytool.exe" -list -keystore C:\keys\shipandping-upload.jks -alias upload
   ```

   비밀번호를 물으면 직접 입력한다(명령줄 인자 `-storepass`로 넘기지 않는다). 출력의 `SHA-256` 인증서 지문(`AB:CD:…` 32바이트)을 아래 [assetlinks 갱신](#assetlinks-갱신)에 쓴다.

   > **`-v`를 붙이지 않는다.** 한국어 Windows에서 `-list -v`는 keytool의 한국어 출력 버그로 오류가 나며 멈춘다(2026-12-05 확인). `-v` 없이도 SHA-256 지문은 나온다. 자세한 인증서 정보가 꼭 필요하면 영어 출력으로 돌린다: `... keytool.exe -J-Duser.language=en -list -v -keystore C:\keys\shipandping-upload.jks -alias upload`.

## keystore.properties 만들기 (자동 서명)

`android/keystore.properties`가 있으면 `bundleRelease`가 업로드 키로 **자동 서명**한다. 없으면 예전처럼 서명 없는 번들을 만든다(`android/app/build.gradle`). 이 파일은 레포 `.gitignore`의 `keystore.properties` 줄 때문에 커밋되지 않는다 — 그래도 `git status`에 보이지 않는지 한 번 확인한다. 비밀번호는 사용자가 직접 적고, 문서·커밋·채팅·에이전트에 붙이지 않는다.

Windows 메모장으로 만들기:

1. 메모장을 열고 아래 네 줄을 적는다. `<...>` 자리는 직접 채운다.

   ```properties
   storeFile=C:/keys/shipandping-upload.jks
   storePassword=<키스토어 비밀번호>
   keyAlias=upload
   keyPassword=<키 비밀번호>
   ```

   - **경로는 `/`로 쓴다**(`C:/keys/...`). properties 파일에서 `\`는 이스케이프 문자라 `C:\keys\...`로 쓰면 경로가 깨진다. 꼭 `\`를 쓰려면 `C:\\keys\\shipandping-upload.jks`처럼 두 번 쓴다. 상대 경로는 `android/` 폴더 기준이지만 키는 레포 밖에 두므로 절대 경로를 쓴다.
   - 비밀번호에 `\`가 들어 있으면 `\\`로 적는다. 줄 끝 공백은 무시된다.
2. **파일 > 다른 이름으로 저장** → 위치는 레포의 `android` 폴더(예: `C:\work\ship-and-ping-backend\android`), **파일 형식: 모든 파일 (\*.\*)**, 파일 이름 `keystore.properties`, 인코딩 UTF-8 → 저장. 파일 형식을 "텍스트 문서"로 두면 `keystore.properties.txt`가 되어 서명되지 않는다. 확인: `dir android\keystore.properties`.
3. 네 값 중 하나라도 비면 빌드가 "android/keystore.properties 에 … 값이 없습니다"로 멈춘다. 비밀번호가 틀리면 `bundleRelease`가 키스토어를 열지 못해 실패한다.

## 빌드 (서명된 AAB)

PowerShell에서 레포의 `android` 폴더로 가서 한 줄로 만든다(`keystore.properties`가 있어야 서명된다):

```powershell
cd C:\work\ship-and-ping-backend\android
.\gradlew.bat bundleRelease
```

- 결과: `android\app\build\outputs\bundle\release\app-release.aab`. 레포 밖(예: `C:\builds\shipandping\0.1.1-2.aab`)으로 옮겨 둔다. `android/.gitignore`가 `*.aab`·`build/`를 무시한다.
- 서명됐는지 확인: `& "C:\Program Files\Android\Android Studio\jbr\bin\jarsigner.exe" -verify C:\builds\shipandping\0.1.1-2.aab` → `jar verified.` (서명 없으면 `jar is unsigned.`)
- `JAVA_HOME`이 없다는 오류가 나면 먼저 `$env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"`를 실행한다. SDK 위치 오류는 Android Studio로 `android` 폴더를 한 번 열면 `local.properties`가 생겨 해결된다.

`keystore.properties` 없이 Android Studio 마법사를 쓸 수도 있다: **Build > Generate Signed App Bundle or APK…** → Android App Bundle → 키스토어·alias `upload`·비밀번호 입력("Remember passwords"는 끔) → `release` → Create. 결과는 `android\app\release\app-release.aab`.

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

1. `android/app/build.gradle`의 `versionCode`를 1 올린다(플레이는 같은 번호를 다시 받지 않는다. 거절된 번들의 번호도 다시 쓰지 않는다). 사용자에게 보이는 `versionName`도 올린다(지금 `6` / `0.1.5` → 다음은 `7` / `0.1.6`). `web/assetlinks.test.ts`가 `minSdk` 24 미만·알파 의존성으로 되돌아가는 것을 막는다.
2. PR로 검토받고 병합된 main을 받은 뒤, 위 [빌드](#빌드-서명된-aab)의 `.\gradlew.bat bundleRelease`로 AAB를 만들어 같은 트랙에 새 버전으로 올린다. 올린 결과는 위 [업로드 기록](#업로드-기록)에 한 줄 적는다.
3. 웹만 바뀐 경우 앱을 다시 올릴 필요가 없다. 앱은 웹을 그대로 연다.

## 실행 즉시 종료(T109)

0.1.1(`versionCode 2`)을 Play에서 받아 열면 바로 "쉽앤핑 앱에 버그가 있어 앱을 종료했습니다"가 뜨며 앱이 죽었다(2026-12-07, 삼성 휴대폰과 에뮬레이터).

```
FATAL EXCEPTION: main
Process: com.shipandping.app
Unable to start activity ComponentInfo{com.shipandping.app/com.google.androidbrowserhelper.trusted.LauncherActivity}
Caused by: java.lang.IllegalArgumentException: Component class p0.d does not exist in com.shipandping.app
  at android.app.ApplicationPackageManager.setComponentEnabledSetting
  at com.google.androidbrowserhelper.trusted.LauncherActivity.onCreate
```

- **원인**: `androidbrowserhelper` 2.8.0의 `LauncherActivity.launchTwa()`는 매번 끝에서 `ManageDataLauncherActivity.addSiteSettingsShortcut()`을 부른다(태그 `android-browser-helper-2.8.0`, `LauncherActivity.java` 267줄). 이 메서드는 Android 7.1(API 25) 이상에서 브라우저가 사이트 설정을 지원하면 `ManageDataLauncherActivity`를 켜고, 지원하지 않으면 끈다. 어느 쪽이든 `PackageManager.setComponentEnabledSetting`을 부른다(`ManageDataLauncherActivity.java` 387·393줄). 우리 매니페스트에는 이 활동 선언이 없어 PackageManager가 `IllegalArgumentException`을 던졌다. Bubblewrap 템플릿은 이 활동을 기본으로 선언하는데, 매니페스트를 손으로 옮기면서 빠졌다.
- **`p0.d`는 R8이 붙인 이름일 뿐이다**: 0.1.1의 `mapping.txt`에 `com.google.androidbrowserhelper.trusted.ManageDataLauncherActivity -> p0.d`가 있다. 매니페스트에 선언되지 않은 클래스라 R8이 이름을 바꿨다. R8을 끈 debug 빌드에서도 같은 호출이 같은 예외를 던질 것이다(원래 클래스 이름이 메시지에 나올 뿐). keep 규칙을 추가해도 해결되지 않는다.
- **수정(0.1.2)**: `AndroidManifest.xml`에 Bubblewrap 템플릿과 같은 `ManageDataLauncherActivity` 선언(`exported=false`, `MANAGE_SPACE_URL` = 시작 주소)과 `application`의 `android:manageSpaceActivity`를 넣었다. 선언된 활동은 R8이 이름을 바꾸지 않는다. 덤으로 앱 정보의 "저장공간 관리"와 홈 아이콘 길게 누르기의 "사이트 설정" 바로가기가 브라우저의 사이트 설정을 연다.
- **재발 방지 검사**: `web/assetlinks.test.ts`의 "라이브러리가 켜고 끄거나 띄우는 컴포넌트를 모두 매니페스트에 선언한다"가 라이브러리 코드에서 직접 다루는 컴포넌트 목록과 매니페스트 선언을 맞춰 본다. 고치기 전 매니페스트에서는 실패하고, 고친 뒤에는 통과한다. 라이브러리 버전을 올리면 새 소스에서 `setComponentEnabledSetting`, `new ComponentName(`, `new Intent(context, …class)`를 찾아 목록을 다시 맞춘다.
- **기기 확인 방법**: release(R8 켬) APK를 로컬에서만 디버그 키로 서명해 설치하고 `adb shell am start -n com.shipandping.app/com.google.androidbrowserhelper.trusted.LauncherActivity` → `adb logcat -b crash -d`에 `FATAL EXCEPTION`이 없고 웹 화면이 뜨는지 본다. 크롬을 켠 상태와 `adb shell pm disable-user com.android.chrome` 상태(끝나면 `adb shell pm enable com.android.chrome`) 둘 다 확인한다. 크롬을 끄면 사이트 설정을 지원하지 않는 쪽(끄기) 경로를 탄다. 0.1.1 스택을 원래 이름으로 되돌리려면 `retrace`에 그 빌드의 `mapping.txt`를 넣는다. 업로드한 번들의 `mapping.txt`는 Play Console에도 올려 두면 비정상 종료 기록이 원래 이름으로 보인다.

## 알림(웹 푸시)

- 웹은 표준 Web Push(서비스 워커 `web/public/sw.js` + `pushManager.subscribe`)를 쓴다. TWA는 기기의 Chrome이 웹을 그리므로 서비스 워커·푸시 구독이 그대로 동작한다.
- `AndroidManifest.xml`에 **알림 위임**(`DelegationService` + `SMALL_ICON`)을 넣었다. 웹의 알림이 Chrome 이름이 아니라 "쉽앤핑" 앱 이름·아이콘으로 뜨고, 웹의 `Notification.requestPermission()`이 앱의 안드로이드 알림 권한으로 연결된다. Android 13 이상용 `POST_NOTIFICATIONS` 권한과, 그 권한 창을 띄우는 `NotificationPermissionRequestActivity`도 선언했다(Bubblewrap 템플릿과 같다. 이 활동이 없으면 권한 창 없이 거절된다).
- TWA 안에서 웹은 `display-mode: standalone`으로 보여 `web/src/push.ts`의 `standalone()`이 참이 된다 → 설치된 앱과 같은 알림 켜기 흐름을 탄다.
- **아직 실기기 확인 전이다.** 비공개 테스트 첫 설치 후 확인할 것: (1) 앱에서 알림 켜기 → 안드로이드 권한 창이 뜬다, (2) 테스트 알림이 "쉽앤핑" 이름·양 모양 아이콘으로 뜬다, (3) 알림을 누르면 앱에서 해당 문제 화면이 열린다. 기본 브라우저가 Chrome이 아니면(삼성 인터넷 등) 위임 동작이 다를 수 있다 — 그때 결과를 이 문서에 적는다.

## 파일

| 경로 | 내용 |
|---|---|
| `android/settings.gradle`, `android/build.gradle`, `android/gradle.properties` | Gradle 설정 |
| `android/gradlew`, `android/gradlew.bat`, `android/gradle/wrapper/` | Gradle 8.14.3 wrapper(공식 태그 그대로), `android/.gitattributes`가 줄바꿈을 고정 |
| `web/assetlinks.ts` | assetlinks 검사(Pages 빌드·테스트 공용, 섞인 지문 차단) |
| `android/app/build.gradle` | 패키지·버전·SDK·의존성, `keystore.properties`가 있을 때만 붙는 release 서명 |
| `android/keystore.properties` | **커밋하지 않음.** 사용자가 직접 만드는 업로드 키 경로·비밀번호(레포 `.gitignore`) |
| `android/app/src/main/AndroidManifest.xml` | 시작 활동, 시작 주소·색·스플래시, 주소 링크(`autoVerify`), 알림 위임, 사이트 설정(`ManageDataLauncherActivity`) |
| `android/app/src/main/res/values/strings.xml` | 앱 이름, 시작 주소, 앱→사이트 자산 링크 |
| `android/app/src/main/res/values/colors.xml` | 웹 manifest와 같은 색 |
| `web/public/.well-known/assetlinks.json` | 사이트→앱 자산 링크(지문 두 자리) |
| `web/assetlinks.test.ts` | assetlinks 형식·패키지, 안드로이드 설정과 웹 manifest 일치, minSdk 24 이상·알파 의존성 없음·조건부 서명, 라이브러리가 다루는 컴포넌트 선언 |
