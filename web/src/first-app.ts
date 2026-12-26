import type { Gateway } from "./data";

/** 처음 로그인한 회원에게 저절로 만들어 주는 앱 이름(T189, 시안 B 1단계). 연결하기 머리에서 고친다. */
export const firstAppName = "내 첫 앱";

export type FirstApp =
  | { kind: "made"; id: string; key?: string }
  | { kind: "found"; id: string; arrived: boolean }
  | { kind: "list" }
  | { kind: "failed"; error?: string };

/**
 * 앱 만들기 실패를 앱 등록 화면의 기존 안내 문구로 바꾼다. 앱 등록 화면과 첫 앱 자동 만들기가 같이 쓴다.
 * 회원당 3개 한도는 null: 등록 화면이 목록을 다시 읽어 한도 안내를 그린다.
 */
export function createFailure(cause: unknown): string | null {
  const message = cause && typeof cause === "object" && "message" in cause ? cause.message : "";
  if (message === "beta capacity reached") return "베타 정원이 찼어요";
  if (message === "app limit reached") return null;
  return "앱 등록 결과를 확인하지 못했어요. 내 앱 목록을 먼저 확인해 주세요.";
}

// 같은 탭 안의 중복(StrictMode 이중 실행, 다시 그리기)은 진행 중인 약속 하나를 나눠 쓴다.
const running = new WeakMap<Gateway, Promise<FirstApp>>();

async function make(api: Gateway): Promise<FirstApp> {
  try {
    // 만들기 직전에 목록을 다시 읽는다. 다른 탭·기기가 먼저 만들었으면 새로 만들지 않는다.
    const apps = await api.apps();
    const same = apps.find((app) => app.name === firstAppName);
    if (same) return { kind: "found", id: same.id, arrived: !!same.first_record_at };
    if (apps.length) return { kind: "list" };
    const id = await api.create(firstAppName, "");
    let key: string | undefined;
    try {
      key = await api.issue(id, "pub");
    } catch {
      /* 연결하기 화면에서 키 발급을 다시 시도한다(앱 등록과 같다). */
    }
    return { kind: "made", id, key };
  } catch (cause) {
    return { kind: "failed", error: createFailure(cause) ?? undefined };
  }
}

/**
 * 첫 앱을 하나만 만든다. 같은 브라우저의 다른 탭과는 Web Locks로 차례를 지켜, 뒤 탭은 앞 탭이 만든 앱을 목록에서 찾는다.
 * Web Locks가 없는 브라우저는 다시 읽기만으로 막는다. 다른 기기와 동시에 만드는 경우는 서버 쪽 막기가 없어 둘이 생길 수 있다.
 */
export function makeFirstApp(api: Gateway): Promise<FirstApp> {
  const current = running.get(api);
  if (current) return current;
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  // await가 request의 약속 안 약속을 풀어 FirstApp 하나로 만든다. 자물쇠는 make가 끝날 때 풀린다.
  const viaLock = async (manager: LockManager): Promise<FirstApp> => await manager.request("ship-ping-first-app", () => make(api));
  const start = locks ? viaLock(locks) : make(api);
  const work = start
    .catch((): FirstApp => ({ kind: "failed", error: createFailure(undefined) ?? undefined }))
    .finally(() => running.delete(api));
  running.set(api, work);
  return work;
}
