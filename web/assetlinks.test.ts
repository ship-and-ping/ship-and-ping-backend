import { existsSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

// 디지털 자산 링크: 안드로이드 앱(TWA, android/)이 주소창 없이 열리려면 이 파일이 실제 JSON으로 배포돼야 한다.
// 경로는 web/ 기준이다(sw.test.ts와 같음).
const PACKAGE = "com.shipandping.app";
const SITE = "https://ship-and-ping.pages.dev";
// 지문은 사용자가 Android Studio에서 업로드 키를 만든 뒤, Play 앱 서명 키는 첫 AAB를 올린 뒤 채운다(docs/android-twa.md).
const PLACEHOLDERS = ["REPLACE_WITH_UPLOAD_KEY_SHA256", "REPLACE_WITH_PLAY_APP_SIGNING_KEY_SHA256"];
const FINGERPRINT = /^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/;

const statements = JSON.parse(readFileSync("public/.well-known/assetlinks.json", "utf8"));

it("assetlinks.json은 안드로이드 앱 하나에 모든 주소 처리를 맡기는 문장 배열이다", () => {
  expect(Array.isArray(statements)).toBe(true);
  expect(statements).toHaveLength(1);
  expect(statements[0].relation).toEqual(["delegate_permission/common.handle_all_urls"]);
  expect(statements[0].target.namespace).toBe("android_app");
  expect(statements[0].target.package_name).toBe(PACKAGE);
  expect(Object.keys(statements[0].target).sort()).toEqual(["namespace", "package_name", "sha256_cert_fingerprints"]);
});

it("업로드 키와 Play 앱 서명 키 지문 두 자리가 있고, 채운 값은 대문자 콜론 SHA-256 형식이다", () => {
  const prints: string[] = statements[0].target.sha256_cert_fingerprints;
  expect(prints).toHaveLength(2);
  expect(new Set(prints).size).toBe(2);
  for (const print of prints) {
    expect(PLACEHOLDERS.includes(print) || FINGERPRINT.test(print), print).toBe(true);
  }
});

// web/만 복사해 도는 검사(scripts/verify-local.sh)에는 android/가 없으므로 레포 전체일 때만 맞춰 본다.
const gradle = "../android/app/build.gradle";
const inRepo = existsSync(gradle);

it.skipIf(!inRepo)("안드로이드 앱의 패키지·사이트·시작 주소가 assetlinks와 같다", () => {
  expect(readFileSync(gradle, "utf8")).toContain(`applicationId "${PACKAGE}"`);
  expect(readFileSync("../android/app/src/main/AndroidManifest.xml", "utf8")).toContain('android:host="ship-and-ping.pages.dev"');
  const values = readFileSync("../android/app/src/main/res/values/strings.xml", "utf8");
  expect(values).toContain(`<string name="launchUrl">${SITE}/apps</string>`);
  expect(values).toContain(`\\"site\\": \\"${SITE}\\"`);
});

it.skipIf(!inRepo)("앱 상태 표시줄·스플래시 색이 웹 manifest와 같다", () => {
  const web = JSON.parse(readFileSync("public/manifest.webmanifest", "utf8"));
  const colors = readFileSync("../android/app/src/main/res/values/colors.xml", "utf8").toLowerCase();
  expect(colors).toContain(`<color name="colorprimary">${web.theme_color.toLowerCase()}</color>`);
  expect(colors).toContain(`<color name="backgroundcolor">${web.background_color.toLowerCase()}</color>`);
});
