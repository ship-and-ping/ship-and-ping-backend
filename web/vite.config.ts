import react from "@vitejs/plugin-react";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadEnv, type Plugin } from "vite";
import { defineConfig } from "vitest/config";
import { checkAssetLinks } from "./assetlinks";
import { renderPagesHeaders } from "./pages-headers";
import { checkPrivacy } from "./privacy";

function pagesHeaders(): Plugin {
  return {
    name: "pages-security-headers",
    apply: "build",
    writeBundle({ dir }) {
      const env = loadEnv("pages", process.cwd());
      if (!env.VITE_SUPABASE_PUBLISHABLE_KEY?.startsWith("sb_publishable_")) {
        throw new Error("Check VITE_SUPABASE_PUBLISHABLE_KEY");
      }
      const path = resolve(dir!, "_headers");
      writeFileSync(path, renderPagesHeaders(readFileSync(path, "utf8"), env));
      // 지문을 하나만 채운 assetlinks.json은 배포하지 않는다(web/assetlinks.ts).
      checkAssetLinks(readFileSync(resolve(dir!, ".well-known/assetlinks.json"), "utf8"));
      // 문의 이메일 같은 자리표시자가 남은 개인정보처리방침은 배포하지 않는다(web/privacy.ts).
      checkPrivacy(readFileSync(resolve(dir!, "privacy.html"), "utf8"));
    },
  };
}

// 새 버전 알림(src/update-check.ts): 빌드마다 다른 ID를 JS와 /version.json에 함께 넣는다.
// 같은 커밋을 다시 빌드해도 환경 변수가 바뀌었을 수 있어 커밋 해시 대신 빌드 시각과 난수를 쓴다.
function versionFile(build: string): Plugin {
  return {
    name: "ship-ping-version-file",
    apply: "build",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "version.json", source: JSON.stringify({ build }) + "\n" });
    },
  };
}

export default defineConfig(({ mode, command }) => {
  const build = command === "build" ? Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8) : "dev";
  return {
  define: { __BUILD_ID__: JSON.stringify(build) },
  plugins: [
    react(),
    versionFile(build),
    ...(mode === "pages" ? [pagesHeaders()] : []),
  ],
  build: { rollupOptions: { output: { manualChunks: { supabase: ["@supabase/supabase-js"] } } } },
  // 테스트에서만 DB 마이그레이션을 ?raw로 읽어 웹 상수와 같은지 본다(github-connect.test.tsx 보관 기간).
  // T130: ai_runner_prompt 응답 모양 계약(pgTAP 파일 안 $shape$ 블록)도 ai-runner-prompt.test.ts가 같은 방식으로 읽는다.
  ...(mode === "test"
    ? { server: { fs: { allow: [".", "../supabase/migrations", "../supabase/tests"] } } }
    : {}),
  // ?raw는 CSS 순서·특이도 테스트(MonitorToolbar.test.tsx)가 글자로만 읽는다. 일반 import는 계속 비운다.
  test: { environment: "jsdom", css: { include: [/\/styles\/chart\.css$/, /\/styles\/[\w-]+\.css\?raw$/] } },
  };
});
