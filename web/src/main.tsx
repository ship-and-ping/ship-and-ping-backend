import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { createClient } from "@supabase/supabase-js";
import { App } from "./App";
import { gateway } from "./data";
import { httpsOrigin } from "./domain";
import { timedFetch } from "./net";
import "./styles/tokens.css";
import "./styles/app.css";
import "./styles/ui.css";
import "./styles/clay.css";
import "./styles/sheep-motion.css";
import { startPwa } from "./push";
import { appMode, markAppMode } from "./app-mode";
import { LaunchGate, takeLaunch } from "./launch";
import { ScreenErrorBoundary } from "./ScreenError";

startPwa();
// iOS Safari는 touchstart 듣기가 없는 화면에서 누름(:active)을 붙이지 않는다. 클레이 단추의 누름(T192, 90ms에 2px 내려감)이
// 손가락이 닿는 순간 보이도록 빈 듣기를 하나 둔다. passive라 스크롤을 막지 않는다. 두 번 누르기 확대 대기는 ui.css touch-action: manipulation이 없앤다.
document.addEventListener("touchstart", () => {}, { passive: true });
// 첫 렌더 전에 앱 모드(TWA·설치형 PWA)를 판정해 <html data-app-mode>를 붙인다(app-mode.ts).
markAppMode();

function start() {
  const {
    VITE_SUPABASE_URL: url,
    VITE_SUPABASE_PUBLISHABLE_KEY: key,
    VITE_INGEST_URL: ingest,
  } = import.meta.env;
  if (url && key?.startsWith("sb_publishable_") && ingest) {
    try {
      const endpoint = httpsOrigin(ingest);
      return (
        <BrowserRouter>
          <App
            api={gateway(createClient(httpsOrigin(url), key, { global: { fetch: timedFetch() } }), endpoint)}
            ingest={endpoint}
          />
        </BrowserRouter>
      );
    } catch {
      /* 설정 오류는 개발용 안내로 표시한다. */
    }
  }
  return (
    <main className="public">
      <h1>웹 실행 설정이 필요해요</h1>
      <p>
        web/.env.example을 web/.env.local로 복사하고 아래 값을 채운 뒤 개발
        서버를 다시 시작하세요.
      </p>
      <ul>
        {[
          "VITE_SUPABASE_URL",
          "VITE_SUPABASE_PUBLISHABLE_KEY",
          "VITE_INGEST_URL",
        ].map((k) => (
          <li key={k}>
            <code>{k}</code>
          </li>
        ))}
      </ul>
    </main>
  );
}
// 앱을 켤 때의 시작 화면(index.html #launch, V2-T8). 앱 모드면 React는 #root 안 새 칸에 그려 시작 화면을 그대로 이어받고,
// 브라우저 탭이면 시작 화면을 지우고 예전처럼 #root에 바로 그린다. 앱 모드를 TWA referrer로만 안 때도 시작 화면 CSS를 쓰게 한다.
const host = document.getElementById("root")!;
const app = appMode();
const launch = takeLaunch(app);
if (app) document.querySelector<HTMLLinkElement>('link[href="/first-paint.css"]')?.setAttribute("media", "all");
let mount = host;
if (launch) {
  mount = document.createElement("div");
  host.append(mount);
}
// 오류 경계가 잡은 오류는 React가 원문을 콘솔에 남긴다. 원문에 사용자 데이터가 섞일 수 있어 고정 문장만 남긴다.
createRoot(mount, { onCaughtError: () => console.error("화면을 그리다 멈췄어요.") }).render(
  <LaunchGate active={app}>
    <ScreenErrorBoundary home={app ? "/apps" : "/"}>{start()}</ScreenErrorBoundary>
  </LaunchGate>,
);
