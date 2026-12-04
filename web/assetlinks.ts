// 디지털 자산 링크(public/.well-known/assetlinks.json) 검사. Pages 빌드(vite.config.ts)와 web/assetlinks.test.ts가 함께 쓴다.
export const ASSETLINKS_PACKAGE = "com.shipandping.app";
// 지문은 업로드 키와 Play 앱 서명 키를 둘 다 알게 된 뒤 한 번에 채운다(docs/android-twa.md).
export const ASSETLINKS_PLACEHOLDERS = ["REPLACE_WITH_UPLOAD_KEY_SHA256", "REPLACE_WITH_PLAY_APP_SIGNING_KEY_SHA256"];
const FINGERPRINT = /^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/;

// 자리표시자 두 개 그대로이거나, 실제 지문 두 개만 통과한다. 하나만 채운 상태로 배포하면
// 플레이에서 받은 앱과 직접 설치한 앱 중 한쪽만 검증돼 주소창이 보이므로 막는다.
export function checkAssetLinks(text: string): "placeholders" | "filled" {
  const statements = JSON.parse(text);
  const target = Array.isArray(statements) && statements.length === 1 ? statements[0]?.target : undefined;
  if (
    JSON.stringify(statements[0]?.relation) !== JSON.stringify(["delegate_permission/common.handle_all_urls"]) ||
    target?.namespace !== "android_app" ||
    target.package_name !== ASSETLINKS_PACKAGE ||
    JSON.stringify(Object.keys(target).sort()) !== JSON.stringify(["namespace", "package_name", "sha256_cert_fingerprints"])
  ) {
    throw new Error(`assetlinks.json must hold one handle_all_urls statement for ${ASSETLINKS_PACKAGE}`);
  }
  const prints: unknown = target.sha256_cert_fingerprints;
  if (!Array.isArray(prints) || prints.length !== 2 || new Set(prints).size !== 2) {
    throw new Error("assetlinks.json needs two distinct fingerprints (upload key, Play app signing key)");
  }
  if (prints.every((print) => ASSETLINKS_PLACEHOLDERS.includes(print))) return "placeholders";
  if (prints.every((print) => typeof print === "string" && FINGERPRINT.test(print))) return "filled";
  throw new Error("assetlinks.json mixes placeholders and real fingerprints: fill both SHA-256 values before deploying");
}
