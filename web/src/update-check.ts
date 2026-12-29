import { useEffect, useState } from "react";

/**
 * 새 버전 알림(T90).
 *
 * 쉽앤핑 웹은 한 번 연 탭을 오래 쓰는 단일 페이지 앱이라, 배포 뒤에도 열린 탭과 설치한 앱(TWA)은
 * 메모리에 올라온 옛 JS를 계속 쓴다. 연결 요청문 같은 글이 JS 안에 있어서 옛 요청문이 복사됐다.
 * 서비스 워커(public/sw.js)의 fetch 처리기는 화면 이동 요청만 네트워크 먼저로 받고, 네트워크가 실패한 때만 저장해 둔
 * 오프라인 화면을 준다(V2-T8). index.html과 앱 JS는 저장하지 않으므로 서비스 워커 갱신으로는 열린 탭의 옛 JS가 풀리지 않는다.
 *
 * 빌드할 때마다 새 빌드 ID를 JS(__BUILD_ID__)와 /version.json 양쪽에 넣고(vite.config.ts),
 * 화면이 열려 있는 동안 /version.json을 캐시 없이 읽어 다르면 새로고침 안내를 띄운다.
 * 개발 서버와 시험은 "dev"라 확인하지 않는다.
 */
declare const __BUILD_ID__: string;

export const currentBuild: string = typeof __BUILD_ID__ === "string" ? __BUILD_ID__ : "dev";
export const versionPath = "/version.json";
const everyMs = 5 * 60_000;

/** 배포된 빌드 ID. 읽지 못하거나 형식이 다르면(예: 주소가 index.html로 떨어짐) undefined. */
export async function deployedBuild(fetcher: typeof fetch = fetch): Promise<string | undefined> {
  try {
    const response = await fetcher(versionPath, { cache: "no-store" });
    if (!response.ok) return undefined;
    const body: unknown = await response.json();
    const build = (body as { build?: unknown } | null)?.build;
    return typeof build === "string" && /^[\w.-]{1,64}$/.test(build) ? build : undefined;
  } catch {
    return undefined;
  }
}

/** 지금 화면보다 새 빌드가 배포됐는지. 처음 열 때, 화면으로 돌아올 때, 보이는 동안 5분마다 확인한다. */
export function useNewVersion(current = currentBuild, read: () => Promise<string | undefined> = deployedBuild) {
  const [found, setFound] = useState(false);
  useEffect(() => {
    if (current === "dev" || found) return;
    let active = true;
    let running = false;
    async function check() {
      if (running || document.visibilityState === "hidden") return;
      running = true;
      try {
        const build = await read();
        if (active && build && build !== current) setFound(true);
      } finally {
        running = false;
      }
    }
    const onVisible = () => void check();
    void check();
    const timer = window.setInterval(onVisible, everyMs);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [current, read, found]);
  return found;
}

/**
 * 설정 탭에 보이는 화면 버전(V2-T8). 빌드 ID(vite.config.ts) 앞부분은 빌드 시각(36진수)이라 서울 날짜로 읽고 뒤 난수 6자를 붙인다.
 * 안드로이드 앱 버전(versionName)은 웹에서 알 수 없어 '화면 버전'이라고만 부른다. 개발 서버와 시험은 "개발판".
 */
export function buildLabel(build = currentBuild) {
  const [time, tag, extra] = build.split("-");
  const at = parseInt(time, 36);
  if (build === "dev") return "개발판";
  if (!tag || extra !== undefined || !/^[0-9a-z]+$/.test(time) || !(at > Date.UTC(2020, 0, 1))) return build;
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
  return day.replaceAll("-", ".") + "-" + tag;
}
