import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ASSETLINKS_PACKAGE as PACKAGE, ASSETLINKS_PLACEHOLDERS as PLACEHOLDERS, checkAssetLinks } from "./assetlinks";

// 디지털 자산 링크: 안드로이드 앱(TWA, android/)이 주소창 없이 열리려면 이 파일이 실제 JSON으로 배포돼야 한다.
// 경로는 web/ 기준이다(sw.test.ts와 같음).
const SITE = "https://ship-and-ping.pages.dev";
const UPLOAD = Array(32).fill("AB").join(":");
const PLAY = Array(32).fill("CD").join(":");

const source = readFileSync("public/.well-known/assetlinks.json", "utf8");
const statements = JSON.parse(source);
const withPrints = (prints: unknown[]) =>
  JSON.stringify([{ ...statements[0], target: { ...statements[0].target, sha256_cert_fingerprints: prints } }]);

it("assetlinks.json은 안드로이드 앱 하나에 모든 주소 처리를 맡기는 문장 배열이다", () => {
  expect(Array.isArray(statements)).toBe(true);
  expect(statements).toHaveLength(1);
  expect(statements[0].relation).toEqual(["delegate_permission/common.handle_all_urls"]);
  expect(statements[0].target.namespace).toBe("android_app");
  expect(statements[0].target.package_name).toBe(PACKAGE);
  expect(Object.keys(statements[0].target).sort()).toEqual(["namespace", "package_name", "sha256_cert_fingerprints"]);
});

// 첫 업로드(2026-12-05) 뒤 두 지문을 채웠다. 순서는 업로드 키, Play 앱 서명 키(docs/android-twa.md).
const REAL_UPLOAD = "7F:15:8F:6D:F3:D1:A5:2B:DC:24:22:48:0C:2D:96:0B:21:66:3D:46:85:2A:D0:F1:0E:55:DF:65:1C:DA:94:70";
const REAL_PLAY = "9F:09:00:38:C5:71:BF:5A:80:46:09:C8:AC:58:35:EA:A5:F5:4A:A3:D0:01:88:1A:A1:78:CC:30:35:05:49:04";

it("레포의 assetlinks.json은 실제 지문 둘(업로드 키, Play 앱 서명 키)로 Pages 빌드 검사를 통과한다", () => {
  expect(checkAssetLinks(source)).toBe("filled");
  expect(statements[0].target.sha256_cert_fingerprints).toEqual([REAL_UPLOAD, REAL_PLAY]);
});

it("지문 두 자리는 자리표시자 둘이거나 대문자 콜론 SHA-256 둘이어야 한다", () => {
  expect(checkAssetLinks(withPrints(PLACEHOLDERS))).toBe("placeholders");
  expect(checkAssetLinks(withPrints([UPLOAD, PLAY]))).toBe("filled");
});

it("자리표시자와 실제 지문이 섞이면 배포 전에 막는다", () => {
  expect(() => checkAssetLinks(withPrints([UPLOAD, PLACEHOLDERS[1]]))).toThrow(/mixes placeholders/);
  expect(() => checkAssetLinks(withPrints([PLACEHOLDERS[0], PLAY]))).toThrow(/mixes placeholders/);
});

it("지문 형식·개수·중복과 패키지가 틀리면 막는다", () => {
  expect(() => checkAssetLinks(withPrints([UPLOAD.toLowerCase(), PLAY]))).toThrow();
  expect(() => checkAssetLinks(withPrints([UPLOAD.replaceAll(":", ""), PLAY]))).toThrow();
  expect(() => checkAssetLinks(withPrints([UPLOAD]))).toThrow(/two distinct/);
  expect(() => checkAssetLinks(withPrints([UPLOAD, UPLOAD]))).toThrow(/two distinct/);
  const other = [{ ...statements[0], target: { ...statements[0].target, package_name: "com.example.app" } }];
  expect(() => checkAssetLinks(JSON.stringify(other))).toThrow(/one handle_all_urls/);
});

it("Pages 빌드(vite.config.ts)가 dist의 assetlinks.json을 검사한다", () => {
  expect(readFileSync("vite.config.ts", "utf8")).toContain('checkAssetLinks(readFileSync(resolve(dir!, ".well-known/assetlinks.json"), "utf8"))');
});

it.skipIf(!existsSync("../android/app/src/main/AndroidManifest.xml"))(
  "Android 13 이상 알림 권한 요청 활동과 알림 위임 서비스를 선언한다",
  () => {
    const manifest = readFileSync("../android/app/src/main/AndroidManifest.xml", "utf8");
    expect(manifest).toContain('android:name="com.google.androidbrowserhelper.trusted.NotificationPermissionRequestActivity"');
    expect(manifest).toContain('android:name="com.google.androidbrowserhelper.trusted.DelegationService"');
    expect(manifest).toContain('android:name="android.permission.POST_NOTIFICATIONS"');
  },
);

// T109: androidbrowserhelper 2.8.0이 코드에서 직접 켜고 끄거나 띄우는 컴포넌트. 매니페스트에 없으면
// PackageManager.setComponentEnabledSetting 등이 IllegalArgumentException을 던져 앱이 실행 즉시 죽는다.
// LauncherActivity.launchTwa() 267줄 → ManageDataLauncherActivity.addSiteSettingsShortcut() 387·393줄
// (태그 android-browser-helper-2.8.0). 라이브러리를 올리면 이 목록을 새 소스와 다시 맞춘다.
const LIBRARY_COMPONENTS = [
  "com.google.androidbrowserhelper.trusted.LauncherActivity",
  "com.google.androidbrowserhelper.trusted.ManageDataLauncherActivity",
  "com.google.androidbrowserhelper.trusted.DelegationService",
  "com.google.androidbrowserhelper.trusted.NotificationPermissionRequestActivity",
  "androidx.core.content.FileProvider",
];

it.skipIf(!existsSync("../android/app/src/main/AndroidManifest.xml"))(
  "라이브러리가 켜고 끄거나 띄우는 컴포넌트를 모두 매니페스트에 선언한다(T109 실행 즉시 종료)",
  () => {
    const manifest = readFileSync("../android/app/src/main/AndroidManifest.xml", "utf8");
    const declared = [...manifest.matchAll(/<(?:activity|service|provider|receiver)\s[^>]*?android:name="([^"]+)"/g)].map((m) => m[1]);
    for (const name of LIBRARY_COMPONENTS) expect(declared).toContain(name);
    expect(manifest).toContain('android:manageSpaceActivity="com.google.androidbrowserhelper.trusted.ManageDataLauncherActivity"');
    expect(manifest).toMatch(/trusted\.MANAGE_SPACE_URL"\s+android:value="@string\/launchUrl"/);
  },
);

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

// Play 콘솔이 minSdk 21 번들을 거절했다(Play 자동 보호는 minSdk 24 이상). 다시 내려가지 않게 막는다.
// 이미 올린 번호를 다시 쓰지 않게 6보다 작아지면 안 된다(V2-T9 알림 아이콘, docs/android-twa.md "버전 올리기").
it.skipIf(!inRepo)("minSdk 24 이상, 알파가 아닌 TWA 라이브러리, 여섯 번째 업로드 버전", () => {
  const text = readFileSync(gradle, "utf8");
  expect(Number(text.match(/minSdk (\d+)/)?.[1])).toBeGreaterThanOrEqual(24);
  expect(text).toContain('implementation "com.google.androidbrowserhelper:androidbrowserhelper:2.8.0"');
  expect(text).not.toMatch(/(alpha|beta|rc)\d*"/);
  expect(Number(text.match(/versionCode (\d+)/)?.[1])).toBeGreaterThanOrEqual(6);
  expect(text).toContain('versionName "0.1.5"');
});

// keystore.properties가 있을 때만 release 서명을 쓰고, 파일 자체는 커밋되지 않는다.
it.skipIf(!inRepo)("release 서명은 android/keystore.properties가 있을 때만 붙고 그 파일은 git에서 빠진다", () => {
  const text = readFileSync(gradle, "utf8");
  expect(text).toContain('rootProject.file("keystore.properties")');
  expect(text).toMatch(/if \(keystorePropertiesFile\.exists\(\)\)/);
  for (const key of ["storeFile", "storePassword", "keyAlias", "keyPassword"]) {
    expect(text).toContain(`keystoreProperties["${key}"]`);
  }
  expect(text).toMatch(/signingConfig = signingConfigs\.release/);
  const ignore = readFileSync("../.gitignore", "utf8").split(/\r?\n/);
  expect(ignore).toContain("keystore.properties");
  expect(ignore).toContain("*.jks");
});

it.skipIf(!inRepo)("앱 상태 표시줄·스플래시 색이 웹 manifest와 같다", () => {
  const web = JSON.parse(readFileSync("public/manifest.webmanifest", "utf8"));
  const colors = readFileSync("../android/app/src/main/res/values/colors.xml", "utf8").toLowerCase();
  expect(colors).toContain(`<color name="colorprimary">${web.theme_color.toLowerCase()}</color>`);
  expect(colors).toContain(`<color name="backgroundcolor">${web.background_color.toLowerCase()}</color>`);
});

// T171: 설치형 앱의 시작 화면·상태 표시줄도 B4 바탕을 쓴다. 매니페스트는 색을 하나만 받아 밝은 바탕, 안드로이드는 어두운 모드 기기에서 어두운 바탕.
it.skipIf(!inRepo)("매니페스트와 안드로이드 색이 tokens.css의 --sp-bg와 같다", () => {
  const web = JSON.parse(readFileSync("public/manifest.webmanifest", "utf8"));
  const tokens = readFileSync("src/styles/tokens.css", "utf8");
  const bgs = [...tokens.matchAll(/--sp-bg:\s*(#[0-9a-fA-F]{6});/g)].map((m) => m[1].toLowerCase());
  const light = bgs[0];
  const dark = bgs.find((v) => v !== light);
  expect(light).toBe("#efeeeb");
  expect(dark).toBe("#121417");
  expect(web.theme_color.toLowerCase()).toBe(light);
  expect(web.background_color.toLowerCase()).toBe(light);
  const night = readFileSync("../android/app/src/main/res/values-night/colors.xml", "utf8").toLowerCase();
  expect(night).toContain(`<color name="colorprimary">${dark}</color>`);
  expect(night).toContain(`<color name="backgroundcolor">${dark}</color>`);
});

// T163: 캐릭터 아이콘 바탕은 연보라 판(기본). 어두운 판을 고르면 @color/iconBackground(#261b40)로 되돌릴 수 있게 색은 남긴다.
it.skipIf(!inRepo)("적응형 런처 아이콘은 연보라 판·캐릭터 전경·단색 층을 쓰고 상태 표시줄 색과 따로 간다", () => {
  const colors = readFileSync("../android/app/src/main/res/values/colors.xml", "utf8").toLowerCase();
  const icon = readFileSync("../android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml", "utf8");
  const board = readFileSync("../android/app/src/main/res/drawable/ic_launcher_background.xml", "utf8").toUpperCase();
  expect(colors).toContain('<color name="iconbackground">#261b40</color>');
  expect(icon).toContain('<background android:drawable="@drawable/ic_launcher_background" />');
  expect(icon).toContain('<foreground android:drawable="@drawable/ic_launcher_foreground" />');
  expect(icon).toContain('<monochrome android:drawable="@drawable/ic_launcher_monochrome" />');
  expect(board).toContain("#FFF6F1FD");
  expect(board).toContain("#FFE2D7F4");
});

it.skipIf(!inRepo)("안드로이드 문서의 버전 표기가 build.gradle과 같다", () => {
  const text = readFileSync(gradle, "utf8");
  const code = text.match(/versionCode (\d+)/)?.[1];
  const name = text.match(/versionName "([^"]+)"/)?.[1];
  const doc = readFileSync("../docs/android-twa.md", "utf8");
  expect(doc).toContain(`| 버전 | \`versionCode ${code}\`, \`versionName ${name}\` `);
  expect(doc).toContain(`지금 \`${code}\` / \`${name}\``);
  expect(doc).toContain(`| \`versionCode ${code}\` / \`${name}\` |`);
});

// V2-T9: 안드로이드는 작은 알림 아이콘의 투명도만 쓰고 색은 시스템이 칠한다. 불투명 바탕이 들어가면 네모 한 칸으로 보인다.
// 그래서 투명 바탕에 흰색 path 하나만 두고, 몽글 윤곽 하나와 눈 두 개만 evenOdd로 그린다.
// 직선 명령과 상대 좌표를 받지 않는 것은 네모 바탕을 막고 가장자리 여백을 좌표로 바로 재려는 것이다.
const NOTIFICATION_ICON = "../android/app/src/main/res/drawable/ic_notification_icon.xml";
const notificationIconProblems = (xml: string): string[] => {
  const problems: string[] = [];
  const body = xml.replace(/<!--[\s\S]*?-->/g, "");
  const tags = [...body.matchAll(/<([a-zA-Z][\w:-]*)/g)].map((m) => m[1]);
  if (tags.join() !== "vector,path") problems.push(`vector 안에 path 하나만 둔다: ${tags.join()}`);
  const attrs = new Map([...body.matchAll(/android:(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
  const allowed = ["width", "height", "viewportWidth", "viewportHeight", "fillColor", "fillType", "pathData"];
  for (const name of attrs.keys()) if (!allowed.includes(name)) problems.push(`쓰지 않는 속성: ${name}`);
  for (const name of ["width", "height"]) if (attrs.get(name) !== "24dp") problems.push(`${name}는 24dp`);
  for (const name of ["viewportWidth", "viewportHeight"]) if (attrs.get(name) !== "24") problems.push(`${name}는 24`);
  for (const [, color] of body.matchAll(/android:fillColor="([^"]*)"/g)) {
    if (!/^#(?:FF)?FFFFFF$/i.test(color)) problems.push(`불투명 흰색이 아닌 색: ${color}`);
  }
  if (!attrs.has("fillColor")) problems.push("fillColor가 없다");
  if (attrs.get("fillType") !== "evenOdd") problems.push("눈은 evenOdd 구멍으로 뚫는다");
  const data = attrs.get("pathData") ?? "";
  if (/[^MACZ\d.,\s]/.test(data)) problems.push("pathData는 절대 좌표 M, A, C, Z만 쓴다");
  const shapes = data.split("Z").filter((part) => part.trim());
  if (shapes.length !== 3) problems.push(`윤곽 하나와 눈 두 개여야 한다: ${shapes.length}개`);
  // 두 눈이 겹치면 evenOdd가 그 자리를 다시 칠한다
  const [left, right] = shapes.slice(1).map((eye) => [...eye.matchAll(/([\d.]+),[\d.]+(?=\s*(?:A|$))/g)].map((m) => Number(m[1])));
  if (!left?.length || !right?.length || Math.max(...left) >= Math.min(...right)) problems.push("두 눈이 떨어져 있지 않다");
  // 아래 곡선은 양 끝과 제어점 높이로 가장 낮은 곳을 재어 판 밖으로 잘리지 않게 한다
  for (const [, y0, y1, y2, y3] of data.matchAll(/,([\d.]+)\s*C[\d.]+,([\d.]+)\s+[\d.]+,([\d.]+)\s+[\d.]+,([\d.]+)/g)) {
    const [a, b, c, d] = [y0, y1, y2, y3].map(Number);
    const lowest = Math.max(...Array.from({ length: 101 }, (_, i) => i / 100).map((t) => (1 - t) ** 3 * a + 3 * (1 - t) ** 2 * t * b + 3 * (1 - t) * t ** 2 * c + t ** 3 * d));
    if (lowest > 22.5) problems.push(`아래 곡선이 너무 낮다: ${lowest.toFixed(1)}`);
  }
  // 호는 끝점만 본다. 굽은 부분의 여백은 docs/design/notification-icon-2027-01의 그림으로 확인했다
  for (const [, command, args] of data.matchAll(/([MAC])([^MACZ]*)/g)) {
    const numbers = (args.match(/[\d.]+/g) ?? []).map(Number);
    const points = command === "C" ? numbers.slice(-2) : numbers.slice(command === "A" ? 5 : 0);
    if (points.length !== 2 || points.some((n) => !(n >= 2 && n <= 22))) problems.push(`가장자리 여백 2를 벗어난 점: ${command}${args}`);
  }
  return problems;
};

it.skipIf(!inRepo)("알림 아이콘은 투명 바탕에 흰색 하나, 눈 두 개가 뚫린 24dp 양이다", () => {
  expect(notificationIconProblems(readFileSync(NOTIFICATION_ICON, "utf8"))).toEqual([]);
  expect(readFileSync("../android/app/src/main/AndroidManifest.xml", "utf8")).toMatch(
    /trusted\.SMALL_ICON"\s+android:resource="@drawable\/ic_notification_icon"/,
  );
});

it.skipIf(!inRepo)("알림 아이콘에 다른 색이나 불투명 바탕이 들어가면 검사가 잡는다", () => {
  const good = readFileSync(NOTIFICATION_ICON, "utf8");
  const square = '<path android:fillColor="#FFFFFFFF" android:pathData="M0,0h24v24h-24z" />';
  const broken: [string, string, RegExp][] = [
    ["보라색", good.replace("#FFFFFFFF", "#FF7C5CFC"), /불투명 흰색이 아닌 색/],
    ["반투명 흰색", good.replace("#FFFFFFFF", "#80FFFFFF"), /불투명 흰색이 아닌 색/],
    ["흰 네모 바탕 path", good.replace("<path", `${square}\n    <path`), /path 하나만/],
    ["같은 path 안의 네모 바탕", good.replace('pathData="', 'pathData="M0,0h24v24h-24z '), /절대 좌표/],
    ["눈이 메워진 윤곽", good.replace('fillType="evenOdd"', 'fillType="nonZero"'), /evenOdd/],
    ["같은 자리에 겹쳐 메워진 두 눈", good.replace("M13,12.5A1.5,2.5 0 1 0 16,12.5A1.5,2.5 0 1 0 13,12.5Z", "M8,12.5A1.5,2.5 0 1 0 11,12.5A1.5,2.5 0 1 0 8,12.5Z"), /두 눈/],
    ["판 밖으로 잘리는 아래 곡선", good.replace("C19,23.6 5,23.6", "C19,30 5,30"), /아래 곡선/],
    ["가장자리에 붙은 점", good.replaceAll("9.3,3.9", "9.3,0.5"), /가장자리 여백/],
    ["색을 덮는 tint", good.replace("<vector", '<vector android:tint="#FF000000"'), /쓰지 않는 속성: tint/],
  ];
  for (const [name, xml, reason] of broken) {
    expect(xml, name).not.toBe(good);
    expect(notificationIconProblems(xml).join("\n"), name).toMatch(reason);
  }
});

// T178: XML 주석 안에는 "--"를 쓸 수 없고 "-"로 끝나도 안 된다. T171이 colors.xml 주석에 CSS 변수 이름을 적어
// release 빌드의 mergeReleaseResources가 멈췄다. 맥에는 안드로이드 빌드가 없으니 android/ 아래 XML을 모두 훑어
// 여기서 막는다. 빌드 산출물 폴더(build, .gradle)는 건너뛴다.
// 로컬 생성 폴더(android/.gitignore의 .idea·.gradle·.cxx·captures·build·app/release)는 레포와 상관없으니 훑지 않는다.
// git ls-files 대신 이름으로 거르는 것은 git이 없는 환경에서도 시험이 돌게 하려는 것이다(T179)
const skipDir = (name: string) => name.startsWith(".") || ["build", "captures", "release"].includes(name);
const listXml = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return skipDir(entry.name) ? [] : listXml(path);
    return entry.name.endsWith(".xml") ? [path] : [];
  });

it.skipIf(!inRepo)("android/ 아래 XML 주석에는 '--'가 없다", () => {
  const files = listXml("../android");
  expect(files).toContain(join("../android", "app/src/main/res/values/colors.xml"));
  expect(files).toContain(join("../android", "app/src/main/res/values-night/colors.xml"));
  expect(files.filter((f) => /[\\/](\.[^\\/]+|build|captures|release)[\\/]/.test(f))).toEqual([]);
  const bad = files.flatMap((file) =>
    [...readFileSync(file, "utf8").matchAll(/<!--([\s\S]*?)-->/g)]
      .filter((m) => m[1].includes("--") || m[1].endsWith("-"))
      .map((m) => `${file}: ${m[0].slice(0, 80)}`),
  );
  expect(bad).toEqual([]);
});
