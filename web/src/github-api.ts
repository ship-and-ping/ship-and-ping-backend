import type { SupabaseClient } from "@supabase/supabase-js";
import { timedFetch } from "./net";

/**
 * 가린 사본 보관 기간(일). DB의 private.ai_payload_retention()과 같은 값이다(사용자 승인 2026-12-08).
 * github-connect.test.tsx가 마이그레이션을 읽어 둘이 같은지 확인한다.
 */
export const payloadRetentionDays = 14;
export const githubInstallationsPage = "https://github.com/settings/installations";
const stateKey = "ship-ping-github-state";
const callbackKey = "ship-ping-github-callback";
// GitHub의 사용자 인증 code는 10분 안에 써야 한다.
const callbackLife = 10 * 60_000;
const callbackFields = ["code", "installation_id", "setup_action", "state"];

/** 로그아웃 상태로 설치 콜백에 오면 이 탭에 잠깐 맡겨 두고, 로그인 뒤 githubCallbackPath로 이어 간다. */
export function saveGithubCallback(search: string, storage: Storage = sessionStorage) {
  const args = new URLSearchParams(search), kept = new URLSearchParams();
  for (const name of callbackFields) { const value = args.get(name); if (value) kept.set(name, value); }
  try { storage.setItem(callbackKey, JSON.stringify({ at: Date.now(), search: kept.toString() })); } catch { /* 이어 가지 못하면 다시 시작 안내 */ }
}

/** 맡겨 둔 콜백이 10분 안이고 code·state가 있으면 이어 갈 주소. 지우지는 않는다(GithubSetup이 지운다). */
export function githubCallbackPath(storage: Storage = sessionStorage): string | null {
  try {
    const saved = JSON.parse(storage.getItem(callbackKey) ?? "null") as { at?: unknown; search?: unknown } | null;
    if (typeof saved?.at !== "number" || typeof saved.search !== "string" || Date.now() - saved.at > callbackLife) return null;
    const args = new URLSearchParams(saved.search);
    return args.get("code") && args.get("state") ? "/github/setup?" + saved.search : null;
  } catch { return null; }
}

export function clearGithubCallback(storage: Storage = sessionStorage) {
  try { storage.removeItem(callbackKey); } catch { /* 저장소를 못 쓰면 남은 것도 없다 */ }
}

export interface GithubRepo { installation_id: number; repo_id: number; full_name: string }
export interface GithubConnection {
  installations: { installation_id: number; account: string; type: "User" | "Organization"; suspended: boolean }[];
  repos: GithubRepo[];
  chosen: { repo_id: number; full_name: string; enabled: boolean; linked_at: string } | null;
}
export interface AiUsage { trial_limit: number; trial_used: number; trial_left: number; today_used: number; owner_daily_cap: number }
export type LinkError = "not_allowed" | "other_account" | "not_your_installation" | "too_many_repos" | "code_invalid"
  | "login_required" | "not_configured" | "unavailable";

const linkErrors: LinkError[] = ["not_allowed", "other_account", "not_your_installation", "too_many_repos", "code_invalid",
  "login_required", "not_configured"];

function randomState() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
}

/** 로그아웃·탈퇴 때 이 탭에 남은 설치 state와 맡겨 둔 콜백을 지운다. 다음 사람이 이어 가지 못하게 한다. */
export function clearGithubSession(storage: Storage = sessionStorage) {
  try { storage.removeItem(stateKey); storage.removeItem(callbackKey); } catch { /* 저장소를 못 쓰면 남은 것도 없다 */ }
}

/**
 * 연결 시작 때 넣은 state(무작위 값 + 앱 ID + 시작한 쉽앤핑 사용자 ID)를 한 번만 꺼낸다.
 * 값이 다르거나 지금 로그인한 사용자가 시작한 사람이 아니면 null.
 */
export function takeGithubState(state: string | null, user: string | null, storage: Storage = sessionStorage): string | null {
  let saved: { state?: unknown; app?: unknown; user?: unknown } | null = null;
  try {
    saved = JSON.parse(storage.getItem(stateKey) ?? "null");
    storage.removeItem(stateKey);
  } catch { return null; }
  if (!state || typeof saved?.state !== "string" || saved.state !== state || typeof saved.app !== "string") return null;
  if (!user || saved.user !== user) return null;
  return saved.app;
}

export function githubConnect(client: SupabaseClient, origin: string, slug: string) {
  async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
    const { data, error } = await client.rpc(name, args);
    if (error) throw Error(name + " failed");
    return data as T;
  }
  return {
    /** GitHub 설치 화면 주소. state는 시작한 사용자 ID와 함께 이 탭의 sessionStorage에만 둔다. */
    async installUrl(app: string, storage: Storage = sessionStorage) {
      const { data } = await client.auth.getSession();
      const user = data.session?.user.id;
      if (!user) throw Error("login_required");
      const state = randomState();
      storage.setItem(stateKey, JSON.stringify({ state, app, user }));
      return `https://github.com/apps/${encodeURIComponent(slug)}/installations/new?state=${state}`;
    },
    async link(code: string, installationId: string): Promise<{ repos: number }> {
      const { data } = await client.auth.getSession();
      if (!data.session) throw Error("login_required");
      let response: Response;
      try {
        // 시간 제한(T149): 응답이 멈추면 '연결 중'에 갇히지 않고 'unavailable' 안내로 끝난다.
        response = await timedFetch()(origin + "/v1/github/link", {
          method: "POST", redirect: "error",
          headers: { Authorization: "Bearer " + data.session.access_token, "Content-Type": "application/json" },
          body: JSON.stringify({ code, installation_id: installationId }),
        });
      } catch { throw Error("unavailable"); }
      const body = await response.json().catch(() => null) as { repos?: number; error?: string } | null;
      if (!response.ok) {
        const code = linkErrors.find(item => item === body?.error);
        throw Error(code ?? "unavailable");
      }
      return { repos: Number(body?.repos ?? 0) };
    },
    connection: (app: string) => rpc<GithubConnection>("list_ai_repos", { p_app: app }),
    choose: (app: string, repo: number) => rpc<void>("choose_ai_repo", { p_app: app, p_repo: repo }),
    setEnabled: (app: string, enabled: boolean) => rpc<void>("set_ai_enabled", { p_app: app, p_enabled: enabled }),
    unlink: (app: string, deleteRecords: boolean) => rpc<void>("unlink_ai_repo", { p_app: app, p_delete_records: deleteRecords }),
    usage: () => rpc<AiUsage>("ai_usage", {}),
  };
}
export type GithubApi = ReturnType<typeof githubConnect>;
