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
// 뒤에 합류한 화면도 '만드는 중' 알림을 받도록 알림 받을 함수를 함께 둔다.
type Running = { work: Promise<FirstApp>; making: boolean; notify: Set<() => void> };
const running = new WeakMap<Gateway, Running>();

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

/** 같은 브라우저의 탭끼리 차례를 지키는 자물쇠 이름 */
export const firstAppLock = "ship-ping-first-app";

/**
 * 목록 읽기, 첫 방문 표시 읽기, 만들기를 한 차례 안에서 한다.
 * 목록·첫 방문 읽기가 실패하면 약속을 거절해 내 앱 확인 화면이 다시 시도 안내를 보이고, 만들기 실패만 failed로 바꾼다.
 */
async function land(api: Gateway, making: () => void): Promise<FirstApp> {
  const apps = await api.apps();
  const first = await api.firstVisit();
  if (!first) return { kind: "list" };
  const same = apps.find((app) => app.name === firstAppName);
  if (same) return { kind: "found", id: same.id, arrived: !!same.first_record_at };
  if (apps.length) return { kind: "list" };
  making();
  return make(api);
}

/**
 * 로그인 직후 갈 곳을 정하고, 처음 로그인했고 앱이 0개면 첫 앱을 하나만 만든다.
 * 같은 브라우저의 다른 탭과는 Web Locks로 차례를 지킨다. 첫 방문 표시 읽기까지 자물쇠 안에서 하므로,
 * 뒤 탭은 앞 탭이 앱을 다 만든 뒤에 목록을 읽어 빈 내 앱을 잠깐 보지 않는다.
 * Web Locks가 없는 브라우저는 만들기 직전 다시 읽기만으로 막는다. 다른 기기와 동시에 만드는 경우는 서버 쪽 막기가 없어 둘이 생길 수 있다.
 * making은 실제로 만들기를 시작할 때 한 번 불린다(이미 시작했으면 바로 불린다).
 */
export function makeFirstApp(api: Gateway, making: () => void = () => {}): Promise<FirstApp> {
  const current = running.get(api);
  if (current) {
    current.notify.add(making);
    if (current.making) making();
    return current.work;
  }
  const entry: Running = { work: Promise.resolve({ kind: "list" }), making: false, notify: new Set([making]) };
  const started = () => {
    entry.making = true;
    entry.notify.forEach((tell) => tell());
  };
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  // await가 request의 약속 안 약속을 풀어 FirstApp 하나로 만든다. 자물쇠는 land가 끝날 때 풀린다.
  const viaLock = async (manager: LockManager): Promise<FirstApp> => await manager.request(firstAppLock, () => land(api, started));
  entry.work = (locks ? viaLock(locks) : land(api, started)).finally(() => running.delete(api));
  running.set(api, entry);
  return entry.work;
}
