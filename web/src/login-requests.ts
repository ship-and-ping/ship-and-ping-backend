import type { SupabaseClient } from "@supabase/supabase-js";

export interface LoginRequest { request_id: string; poll_secret: string; match_code: string; expires_at: string }
export interface Decision { status: string; local_consumed?: boolean; created_at?: string; client_info?: {browser:string; place:string} }

export function loginRequests(client: SupabaseClient, origin: string, send = fetch) {
  const base = origin + "/v1/login-requests";
  async function call<T>(path: string, init: RequestInit): Promise<T> {
    const result = await send(base + path, {...init, cache:"no-store", credentials:"omit", referrerPolicy:"no-referrer"});
    if (!result.ok) throw Object.assign(new Error("로그인 요청을 확인하지 못했어요."), {status:result.status});
    return result.json();
  }
  return {
    /** 가입 확인 메일과 PC 승인 요청을 만든다. 비밀번호 없는 메일 링크 로그인은 T99에서 뺐다. */
    create(email: string, password: string) {
      return call<LoginRequest>("", {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email,password}),signal:AbortSignal.timeout(10000)});
    },
    async poll(id: string, secret: string) {
      const result = await call<{status:string; token_hash?:string}>("/"+encodeURIComponent(id), {headers:{"X-Poll-Secret":secret}});
      if (result.status === "approved" && result.token_hash) {
        const {error} = await client.auth.verifyOtp({type:"magiclink",token_hash:result.token_hash});
        if (error) throw error;
      }
      return result.status;
    },
    async decide(id: string, action: "inspect"|"approve"|"deny"|"local", proof: string, code?: string, secret?: string) {
      const {data} = await client.auth.getSession();
      if (!data.session) throw new Error("메일 링크를 다시 열어 주세요.");
      const headers: Record<string,string> = {Authorization:"Bearer "+data.session.access_token,"X-Mail-Proof":proof};
      const path = "/"+encodeURIComponent(id);
      if (action === "inspect") return call<Decision>(path,{headers});
      headers["Content-Type"]="application/json";
      if (secret) headers["X-Poll-Secret"]=secret;
      return call<Decision>(path+"/approve",{method:"POST",headers,body:JSON.stringify({action,match_code:code})});
    },
  };
}

const storageKey = "ship-ping-login-request";
const uuid = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const issueRoute = new RegExp("^/apps/" + uuid + "/issues/" + uuid + "$", "i");
export function notificationIssuePath(value: unknown): string | null {
  return typeof value === "string" && issueRoute.test(value) ? value : null;
}
// 로그인 만료 뒤 '다시 로그인'으로 돌아올 수 있는 주소: 회원 화면(/apps 아래, /account)만.
// 쿼리·해시·다른 출처는 받지 않아 로그인 뒤 엉뚱한 곳으로 보내지 않는다(T150).
// 기능 이름 같은 칸은 퍼센트 인코딩으로 온다. 점은 받지 않아 '..' 같은 칸이 생기지 않는다.
const returnRoute = /^\/(?:apps(?:\/[A-Za-z0-9_%-]{1,200}){0,4}|account)$/;
export function returnPath(value: unknown): string | null {
  return typeof value === "string" && returnRoute.test(value) ? value : null;
}
export function remembered(): (LoginRequest & {issuePath?: string}) | undefined {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    if (saved && Date.parse(saved.expires_at)>Date.now()) return saved;
    localStorage.removeItem(storageKey);
  } catch { /* Browser storage can be disabled. */ }
}
export function remember(request: LoginRequest, issuePath?: string | null) {
  localStorage.setItem(storageKey, JSON.stringify({ ...request, issuePath: notificationIssuePath(issuePath) ?? undefined }));
}
export function takeRememberedRequest(id: string) {
  const saved = remembered();
  if (saved?.request_id !== id) return;
  localStorage.removeItem(storageKey);
  return saved;
}
