import type { SupabaseClient } from "@supabase/supabase-js";

/** 가린 사본 보관 기간(일). DB의 private.ai_payload_retention()과 같은 값이다(사용자 승인 2026-12-08). */
export const payloadRetentionDays = 14;
export const githubInstallationsPage = "https://github.com/settings/installations";
const stateKey = "ship-ping-github-state";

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

/** 연결 시작 때 넣은 state(무작위 값 + 앱 ID)를 한 번만 꺼낸다. 맞지 않으면 null. */
export function takeGithubState(state: string | null, storage: Storage = sessionStorage): string | null {
  let saved: { state?: unknown; app?: unknown } | null = null;
  try {
    saved = JSON.parse(storage.getItem(stateKey) ?? "null");
    storage.removeItem(stateKey);
  } catch { return null; }
  if (!state || typeof saved?.state !== "string" || saved.state !== state || typeof saved.app !== "string") return null;
  return saved.app;
}

export function githubConnect(client: SupabaseClient, origin: string, slug: string) {
  async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
    const { data, error } = await client.rpc(name, args);
    if (error) throw Error(name + " failed");
    return data as T;
  }
  return {
    /** GitHub 설치 화면 주소. state는 이 탭의 sessionStorage에만 둔다. */
    installUrl(app: string, storage: Storage = sessionStorage) {
      const state = randomState();
      storage.setItem(stateKey, JSON.stringify({ state, app }));
      return `https://github.com/apps/${encodeURIComponent(slug)}/installations/new?state=${state}`;
    },
    async link(code: string, installationId: string): Promise<{ repos: number }> {
      const { data } = await client.auth.getSession();
      if (!data.session) throw Error("login_required");
      let response: Response;
      try {
        response = await fetch(origin + "/v1/github/link", {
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
