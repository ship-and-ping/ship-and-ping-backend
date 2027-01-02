import type { SupabaseClient } from "@supabase/supabase-js";
import { aiKeys } from "./ai-keys";
import { githubConnect, type GithubApi } from "./github-api";
import { aiReportApi, type AiReportApi } from "./ai-report-api";
import { chatApi, type ChatApi } from "./chat-api";
import { loginRequests, type LoginRequest } from "./login-requests";

import { loadMonitor, type Feature, type Incident, type Monitor } from "./monitor-data";
import { profileAccess } from "./server-data";
import type { DeepFeature, Definitions, FirstResult } from "./deep";
import { resultKinds } from "./deep";
import { changePushPrivacy, closePushNotifications, configuredKey, currentSubscription, fingerprint, notifyPushChange, PushCleanupError } from "./push";
import { withPushLock } from "./push-lock";
import { failureText, timedFetch } from "./net";

interface CleanupTarget {
  id?: string;
  member: string | null;
  endpoint?: string | null;
  proof?: string;
  deleted?: boolean;
}
interface PushRegistration {
  registerPush(app: string, sub: PushSubscriptionJSON, agent: string): Promise<void>;
  removeEndpoint(endpoint: string): Promise<void>;
}
interface AppRow {
  url?: string | null;
  id: string;
  name: string;
  created_at: string;
  first_record_at: string | null;
}
export interface OriginLock {
  enabled: boolean;
  origins: string[];
}
export interface AppSummary extends AppRow {
  issues: number;
  last: string | null;
  /** 열린 문제. issues를 세는 요청에 함께 받아 첫 화면에서 그 문제로 바로 간다(V2-T19) */
  open?: OpenIssue[];
}
export interface OpenIssue { incident: Incident; feature?: Feature }
export interface Label {
  id: string | null;
  method: string;
  route: string;
  name: string;
  hidden: boolean;
}
export interface Snapshot {
  app: AppRow;
  labels: Label[];
}
export interface ExternalProbe {
  id: string; feature_id: string; url: string; verified: boolean; disabled: boolean; token: string;
}
export interface Gateway {
  probes?: {
    list(app: string): Promise<ExternalProbe[]>;
    add(app: string, feature: string, url: string): Promise<void>;
    remove(app: string, id: string): Promise<void>;
  };
  profiles?: ReturnType<typeof profileAccess>;
  aiKeys?: ReturnType<typeof aiKeys>;
  /** AI 원인 조사용 GitHub 앱 연결. 앱 slug(VITE_GITHUB_APP_SLUG)가 없는 빌드에서는 비어 있다. */
  github?: GithubApi;
  /** AI 원인 보고서·보낸 내용·활동 기록(T113). GitHub 연결과 같은 빌드에서만 켠다. */
  aiReport?: AiReportApi;
  /** AI 비서 대화창(B2). chat_thread RPC가 없으면 화면이 대화창을 숨긴다(ADR 2026-12-27 8.4). */
  chat?: ChatApi;
  account():Promise<{ email: string; joined: string; method: string; hasPassword?: boolean }>;
  withdraw(origin: string): Promise<"done" | "failed" | "limited" | "unknown" | "unauthorized" | "login_required">;
  checkAccount(): Promise<"exists" | "deleted" | "unknown">;
  appKeys(id: string): Promise<KeySummary[]>;
  editApp(id: string, name: string, url: string): Promise<void>;
  // '이 웹 주소에서 온 기록만 받기'. 앱 목록 조회와 따로 읽어, 열이 없는 옛 DB에서도 다른 화면이 깨지지 않는다.
  originLock?: {
    get(app: string): Promise<OriginLock>;
    save(app: string, lock: OriginLock): Promise<void>;
  };
  removeApp(id: string): Promise<void>;
  revokeKey(app: string, key: string): Promise<void>;
  deepFeatures(app: string): Promise<DeepFeature[]>;
  saveDeep(app: string, fields: Definitions, request: string): Promise<DeepFeature>;
  deleteDeep(app: string, feature: string): Promise<void>;
  deepCounts(app: string, feature: string): Promise<number[]>;
  firstResult(app: string, feature: string): Promise<FirstResult | null>;
  settings(app: string): Promise<AlertSettings>;
  devices(): Promise<PushDevice[]>;
  removeDevice(id: string): Promise<void>;
  withPushRegistration<T>(action: (operations: PushRegistration) => Promise<T>): Promise<T>;
  pushEnabled(app: string, enabled: boolean): Promise<void>;
  testPush(app: string, device: string): Promise<boolean>;
  emailSetting(app: string, enabled: boolean): Promise<void>;
  disconnectSlack(app: string): Promise<void>;
  testSlack(app: string): Promise<boolean>;
  slack(
    path: "install" | "callback",
    origin: string,
    params: Record<string, string>,
  ): Promise<{ url?: string; state?: string; app?: string }>;
  monitor(app: string, feature?: string, issue?: string, days?: number): Promise<Monitor>;
  threshold(app: string, feature: string, ms: number): Promise<void>;
  dismiss(issue: string): Promise<void>;
  session(): Promise<string | null>;
  listen(fn: (id: string | null, recovery?: boolean) => void): () => void;
  /** Google 로그인을 시작한다. 메일 링크 로그인은 T99에서 뺐다. */
  login(): Promise<void>;
  sendInstallMail(): Promise<"sent" | "limited">;
  pushReady(): Promise<boolean>;
  requestLoginCode(email: string): Promise<void>;
  verifyLoginCode(email: string, code: string): Promise<void>;
  requests?: ReturnType<typeof loginRequests>;
  passwordLogin(email: string, password: string): Promise<void>;
  signup(email: string, password: string): Promise<void | LoginRequest>;
  requestReset(email: string): Promise<void>;
  reauthenticate(): Promise<void>;
  updatePassword(password: string, nonce?: string): Promise<void>;
  logout(options?: { accountDeleted?: boolean; deviceOnly?: boolean }): Promise<void>;
  firstVisit(): Promise<boolean>;
  apps(): Promise<AppSummary[]>;
  create(name: string, url: string): Promise<string>;
  issue(id: string, kind: "pub" | "srv"): Promise<string>;
  snapshot(id: string): Promise<Snapshot>;
  save(id: string, labels: (Omit<Label, "name"> & {name?: string})[]): Promise<Pick<Label, "method" | "route">[]>;
}
export interface KeySummary {
  id: string;
  kind: "pub" | "srv";
  prefix: string;
  expires_at: string | null;
}
export interface AlertSettings {
  push?: boolean;
  subscribed?: boolean;
  email: boolean;
  channel: string | null;
  connected: boolean;
  broken: boolean;
}

export interface PushDevice {
  id: string;
  endpoint: string;
  vapid_fingerprint: string | null;
  current_session: boolean;
  user_agent: string;
  created_at: string;
}

function value<T>(result: { data: T | null; error: unknown; status?: number }): NonNullable<T> {
  if (result.error || result.data == null) {
    const error = result.error ?? new Error("데이터가 없어요");
    // 화면이 세션 만료(401)·권한(403)·서버 오류(5xx)를 구분해 안내하도록 응답 상태를 오류에 붙인다(net.ts failureKind).
    if (typeof error === "object" && result.status !== undefined && !("status" in error))
      Object.assign(error, { status: result.status });
    throw error;
  }
  return result.data;
}
/** Worker 직접 호출. 브라우저 fetch에는 시간 제한이 없어 Supabase 클라이언트와 같은 제한을 붙인다(T149). */
const workerFetch = timedFetch();
/** 응답 본문이 JSON이 아니어도(502 HTML 등) 던지지 않는다. */
async function jsonOrNull(response: Response): Promise<Record<string, unknown> | null> {
  return response.json().then(body => body && typeof body === "object" ? body : null, () => null);
}
export function gateway(client: SupabaseClient, origin?: string): Gateway {
  const requests = origin ? loginRequests(client,origin) : undefined;
  async function installCodeRequest(path:string, body:{email:string;code?:string}) {
    if (!origin) throw Error("코드 로그인 설정이 필요해요.");
    const response = await workerFetch(origin+"/v1/install-code"+path, {
      method:"POST",credentials:"omit",redirect:"error",cache:"no-store",
      headers:{"Content-Type":"application/json"},body:JSON.stringify(body),
    });
    if (!response.ok) {
      // T190: 코드를 맞힌 뒤 계정 단계에서 실패하면 Worker가 503과 함께 같은 코드로 다시 할지 알려 준다.
      let reason: unknown;
      try { reason = ((await response.json()) as {error?:unknown} | null)?.error; } catch { reason = undefined; }
      throw Object.assign(Error("코드를 확인하지 못했어요."),{status:response.status,reason});
    }
    return response;
  }
  const columns = "id,name,url,created_at,first_record_at";
  let withdrawalToken: string | undefined;
  // A fast Auth redirect can finish before React mounts the route listener.
  let initialRecovery: string | undefined;
  const earlyListener = globalThis.location?.pathname === "/reset-password"
    ? client.auth.onAuthStateChange((event, session) => {
        if (event === "PASSWORD_RECOVERY") initialRecovery = session?.user.id;
        if (!session) initialRecovery = undefined;
      }).data.subscription : undefined;
  async function removeEndpoint(endpoint: string) {
    const {error} = await client.from("push_subscriptions").delete().eq("endpoint",endpoint);
    if (error) throw error;
  }
  async function registerPush(app: string, sub: PushSubscriptionJSON, agent: string) {
    const member = observedMember ?? read(lastMemberKey,null);
    const proof = await subscriptionProof(sub);
    const {data,error} = await client.rpc("register_push", {app,p_endpoint:sub.endpoint,
      p_key:sub.keys?.p256dh,p_auth:sub.keys?.auth,p_agent:agent,p_fingerprint:await fingerprint(configuredKey()?.buffer)});
    if (error || !data) throw error ?? Error("기기 등록 실패");
    write(registeredKey,JSON.stringify({member,endpoint:sub.endpoint,proof}));
    notifyPushChange();
  }
  const lastMemberKey = "ship-ping-last-member";
  const cleanupKey = "ship-ping-push-cleanup";
  const registeredKey = "ship-ping-browser-push";
  let observedMember: string | null | undefined;
  let pending: string | null = null;
  function read(key: string, fallback: string | null) {
    try { return localStorage.getItem(key); } catch { return fallback; }
  }
  function write(key: string, value: string | null) {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key,value);
    } catch { /* Web Locks still protects this tab's in-memory marker. */ }
  }
  function saveTarget(target: CleanupTarget | null) {
    pending = target && JSON.stringify(target);
    write(cleanupKey,pending);
  }
  async function subscriptionProof(sub: PushSubscriptionJSON) {
    const keys = sub.keys;
    if (!keys?.p256dh || !keys.auth) throw new PushCleanupError();
    const proof = await fingerprint(new TextEncoder()
      .encode([sub.endpoint,keys.p256dh,keys.auth].join("\n")).buffer);
    if (!proof) throw new PushCleanupError();
    return proof;
  }
  async function snapshot() {
    const sub = await currentSubscription();
    return sub ? {endpoint:sub.endpoint,proof:await subscriptionProof({...sub.toJSON(),endpoint:sub.endpoint})} : {endpoint:null};
  }
  async function checkTarget(target: CleanupTarget, remove: boolean) {
    const result = await client.rpc("cleanup_push_target",{
      p_member:target.member,p_endpoint:target.endpoint ?? null,proof:target.proof,p_remove:remove,
    }).abortSignal(AbortSignal.timeout(5000));
    if (result.error || !["owned","other","missing"].includes(result.data)) throw new PushCleanupError();
    return result.data;
  }
  // Runs only under the origin-wide lock. Keep the target after any failure,
  // including when unsubscribe succeeded and discarded the browser keys.
  async function finishCleanup(destination: () => string | null, captured?: ReturnType<typeof snapshot>) {
    const raw = read(cleanupKey,pending);
    if (!raw) return;
    const member = read(lastMemberKey,null);
    const target: CleanupTarget = raw === "1" ? {member}
      : /^[0-9a-f]{64}$/.test(raw) ? {member,endpoint:null,proof:raw} : JSON.parse(raw);
    if (target.endpoint === undefined) {
      Object.assign(target,await (captured ?? snapshot()));
      saveTarget(target);
    }
    if (target.proof && target.member) {
      const state = await checkTarget(target,false).catch(async error => {
        await closePushNotifications();
        throw error;
      });
      if (state !== "other") await closePushNotifications();
      if (state === "owned" || (target.deleted && state === "missing")) {
        const sub = await currentSubscription();
        if (sub && (!target.endpoint || target.endpoint === sub.endpoint) && await subscriptionProof({...sub.toJSON(),endpoint:sub.endpoint}) === target.proof
            && !await sub.unsubscribe()) throw new PushCleanupError();
        if (state === "owned") await checkTarget(target,true);
      }
    } else {
      await closePushNotifications();
    }
    const recorded = read(lastMemberKey,null);
    if (!recorded || recorded === target.member) write(lastMemberKey,destination());
    const registered = read(registeredKey,null);
    if (registered) {
      const binding: CleanupTarget = JSON.parse(registered);
      if (binding.member === target.member && binding.proof === target.proof) write(registeredKey,null);
    }
    saveTarget(null);
    notifyPushChange();
  }
  function cleanFor(previous: string | null, user: string | null, deleted = false) {
    const recorded = read(lastMemberKey,previous);
    if (recorded && previous !== recorded) return Promise.resolve();
    let captured: ReturnType<typeof snapshot> | undefined;
    if (!read(cleanupKey,pending)) {
      const registered = read(registeredKey,null);
      const binding: CleanupTarget | null = registered && JSON.parse(registered);
      if (binding && binding.member === previous) {
        saveTarget({...binding,id:crypto.randomUUID(),deleted});
      } else {
        saveTarget({id:crypto.randomUUID(),member:previous,deleted});
        captured = snapshot();
        // The lock can be queued behind another tab when this read fails.
        void captured.catch(() => {});
      }
    }
    const marker = read(cleanupKey,pending);
    return withPushLock(async () => {
      // The pending server cleanup remains useful even if the worker is
      // unavailable. An unsuccessful device recovery leaves its lock intact.
      if (user) await recoverLockedPush(user).catch(() => {});
      if (marker !== read(cleanupKey,pending)) return;
      await finishCleanup(() => user === null ? null : observedMember ?? user,captured);
    })
      .catch(() => { /* Keep the durable marker for startup or explicit opt-in. */ });
  }
  // Re-read auth under the cross-tab lock. A queued SIGNED_IN callback may
  // belong to the session that just completed a device-only logout.
  async function recoverLockedPush(user?: string) {
    const {data, error} = await client.auth.getSession();
    if (error) throw error;
    if (data.session && (!user || data.session.user.id === user)) {
      await changePushPrivacy("recover-push");
    }
  }
  async function signOutLocally() {
    const { error } = await client.auth.signOut({ scope: "local" });
    if (error) {
      const remaining = await client.auth.getSession();
      if (remaining.error || remaining.data.session) throw error;
    }
    withdrawalToken = undefined;
  }
  return {
    requests,
    probes: {
      async list(app) {
        return value(await client.from("external_probes").select("id,feature_id,url,verified,disabled,token").eq("app_id",app).order("url"));
      },
      async add(app,feature,url) {
        value(await client.rpc("register_external_probe",{target_app:app,target_feature:feature,address:url}));
      },
      async remove(app,id) {
        const {error} = await client.from("external_probes").delete().eq("app_id",app).eq("id",id);
        if (error) throw error;
      },
    },
    aiKeys: origin ? aiKeys(client, origin) : undefined,
    github: origin && import.meta.env.VITE_GITHUB_APP_SLUG
      ? githubConnect(client, origin, import.meta.env.VITE_GITHUB_APP_SLUG) : undefined,
    aiReport: origin && import.meta.env.VITE_GITHUB_APP_SLUG ? aiReportApi(client) : undefined,
    chat: origin ? chatApi(client, origin) : undefined,
    withPushRegistration(action) {
      return withPushLock(async () => {
        try {
          await recoverLockedPush();
          await finishCleanup(() => observedMember ?? read(lastMemberKey,null));
        }
        catch { throw new PushCleanupError(); }
        return action({registerPush,removeEndpoint});
      });
    },
    profiles: profileAccess(client),
    async account() {
      const { data: { user } } = await client.auth.getUser();
      if (!user?.email) throw Error("로그인이 필요해요");
      const methods = [
        ...(user.app_metadata.provider === "google" ? ["Google"] : []),
        ...(user.user_metadata.ship_ping_password_set === true ? ["이메일과 비밀번호"] : []),
      ];
      return { email: user.email, joined: user.created_at,
        hasPassword: user.user_metadata.ship_ping_password_set === true,
        method: methods.join(", ") || "이메일 인증" };
    },
    async withdraw(origin) {
      const missingSessionResult = withdrawalToken ? "unauthorized" : "login_required";
      const { data } = await client.auth.getSession();
      if (!data.session) return missingSessionResult;
      withdrawalToken = data.session.access_token;
      try {
        const response = await fetch(origin + "/v1/account/delete", {
          method:"POST", headers:{Authorization:"Bearer " + withdrawalToken, "Content-Type":"application/json"},
          body:"{}", signal:AbortSignal.timeout(30000),
        });
        if (response.status === 401) {
          const refreshed = await client.auth.refreshSession();
          if (refreshed.data.user) return "failed";
          if (refreshed.error?.code === "user_not_found") return "done";
          const {error} = await client.auth.getUser(withdrawalToken);
          if (error?.code === "user_not_found") return "done";
          const invalidSession = ["refresh_token_not_found", "refresh_token_already_used", "session_not_found", "session_expired"];
          const missingSession = refreshed.error?.name === "AuthSessionMissingError"
            || invalidSession.includes(refreshed.error?.code ?? "");
          return missingSession ? missingSessionResult : "unknown";
        }
        if (response.status === 429) return "limited";
        if ([502,504].includes(response.status)) return "unknown";
        if (!response.ok) return "failed";
        return (await response.json()).deleted === true ? "done" : "unknown";
      } catch { return "unknown"; }
    },
    async checkAccount() {
      const session = await client.auth.refreshSession();
      if (session.data.user) return "exists";
      if (!withdrawalToken) return "unknown";
      const {error} = await client.auth.getUser(withdrawalToken);
      return error?.code === "user_not_found" ? "deleted" : "unknown";
    },
    async appKeys(id) {
      return value(await client.from("app_key_list").select("id,kind,prefix,expires_at")
        .eq("app_id",id).is("revoked_at",null).or("expires_at.is.null,expires_at.gt." + new Date().toISOString()));
    },
    async editApp(id,name,url) {
      value(await client.from("apps").update({name,url:url || null}).eq("id",id).select("id").single());
    },
    originLock: {
      async get(app) {
        const row = value(await client.from("apps").select("origin_lock,allowed_origins").eq("id",app).single()) as
          { origin_lock: boolean; allowed_origins: string[] | null };
        return {enabled: row.origin_lock === true, origins: row.allowed_origins ?? []};
      },
      async save(app, lock) {
        value(await client.from("apps").update({origin_lock:lock.enabled,allowed_origins:lock.origins})
          .eq("id",app).select("id").single());
      },
    },
    async removeApp(id) {
      value(await client.from("apps").delete().eq("id",id).select("id").single());
    },
    async revokeKey(app,key) {
      const result = await client.rpc("revoke_app_key",{p_app:app,p_key:key});
      if (result.error) throw result.error;
    },
    async deepFeatures(app) {
      return value(await client.from("features").select("id,feature_key,create_request_id,name,start:start_definition,success:success_definition")
        .eq("app_id", app).eq("kind","deep").order("created_at"));
    },
    async saveDeep(app, fields, request) {
      return value(await client.rpc("save_deep_feature", {p_app:app,p_feature:null,p_request_id:request,p_name:fields.name,p_start:fields.start,p_success:fields.success})
        .select("id,feature_key,name,start:start_definition,success:success_definition").single<DeepFeature>());
    },
    async deleteDeep(app, feature) {
      const { error } = await client.rpc("delete_deep_feature", { p_app: app, p_feature: feature });
      if (error) throw error;
    },
    async deepCounts(app, feature) {
      return Promise.all(resultKinds.map(async ([status]) => {
        const { count, error } = await client.from("attempts").select("attempt_id", { count: "exact", head: true })
          .eq("app_id", app).eq("feature_id", feature).eq("status", status);
        if (error || count == null) throw error ?? Error("결과 집계 실패");
        return count;
      }));
    },
    async firstResult(app, feature) {
      const result = await client.from("attempts").select("status,duration_ms")
        .eq("app_id",app).eq("feature_id",feature).not("ended_at","is",null)
        .order("result_received_at").order("attempt_id").limit(1).maybeSingle<FirstResult>();
      if (result.error) throw result.error;
      return result.data;
    },
    async settings(app) {
      return value(await client.rpc("notification_settings", { app }));
    },
    async devices() {
      return value(await client.rpc("list_push_devices"));
    },
    async removeDevice(id) {
      const {error} = await client.from("push_subscriptions").delete().eq("id",id);
      if (error) throw error;
    },
    async pushEnabled(app, enabled) {
      const {error} = await client.rpc("set_push_enabled",{app,enabled});
      if (error) throw error;
    },
    async testPush(app, device) {
      return value(await client.rpc("queue_test_push",{app,device}));
    },
    async emailSetting(app, enabled) {
      const { error } = await client.rpc("set_notification_email", {
        app,
        enabled,
      });
      if (error) throw error;
    },
    async disconnectSlack(app) {
      const { error } = await client.rpc("disconnect_slack", { app });
      if (error) throw error;
    },
    async testSlack(app) {
      return value(await client.rpc("queue_test_notification", { app }));
    },
    async slack(path, origin, params) {
      const { data } = await client.auth.getSession();
      if (!data.session) throw new Error("로그인이 필요해요.");
      let response: Response;
      try {
        response = await workerFetch(origin + "/v1/slack/" + path, {
          method: "POST",
          headers: {
            Authorization: "Bearer " + data.session.access_token,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(params),
        });
      } catch (error) { throw new Error(failureText(error, undefined, "slack." + path)); }
      const payload = await jsonOrNull(response);
      // Worker는 실패 이유를 한국어 한 문장(error)으로 준다. 본문이 JSON이 아니면(앞단 502 HTML 등) 상태로 고른다.
      if (!response.ok) {
        const reason = typeof payload?.error === "string" && /[가-힣]/.test(payload.error) ? payload.error : failureText({ status: response.status }, undefined, "slack." + path);
        throw Object.assign(new Error(reason), { status: response.status });
      }
      if (!payload) throw new Error(failureText({ status: 502 }, undefined, "slack." + path));
      return payload as { url?: string; state?: string; app?: string };
    },
    monitor: (app, feature, issue, days) => loadMonitor(client, app, feature, issue, days),
    async threshold(app, feature, ms) {
      value(
        await client
          .from("features")
          .update({ slow_threshold_ms: ms })
          .eq("app_id", app)
          .eq("id", feature)
          .select("id")
          .single(),
      );
    },
    async dismiss(issue) {
      const { error } = await client.rpc("dismiss_incident", {
        incident_id: issue,
      });
      if (error) throw error;
    },
    async session() {
      const { data, error } = await client.auth.getSession();
      if (error) throw error;
      return data.session?.user.id ?? null;
    },
    listen(fn) {
      const { data } = client.auth.onAuthStateChange((event, session) => {
        const user = session?.user.id ?? null;
        const recorded = read(lastMemberKey,observedMember ?? null);
        const previous = observedMember === undefined ? recorded : observedMember;
        const initialSignOut = observedMember === undefined && !user && event === "INITIAL_SESSION";
        if (!user) write("ship-ping-install-complete",null);
        observedMember = user;
        if (read(cleanupKey,pending) || (previous === recorded && (previous !== user || initialSignOut))) {
          void cleanFor(recorded,user);
        } else if (user && (event === "SIGNED_IN" || event === "INITIAL_SESSION")) {
          void withPushLock(() => recoverLockedPush(user)).catch(() => {});
        }
        fn(user, event === "PASSWORD_RECOVERY");
      });
      earlyListener?.unsubscribe();
      if (initialRecovery) {
        fn(initialRecovery, true);
        initialRecovery = undefined;
      }
      return () => data.subscription.unsubscribe();
    },
    async passwordLogin(email, password) {
      const { error } = await client.auth.signInWithPassword({ email, password });
      if (error) throw error;
    },
    async signup(email, password) {
      const request = await requests?.create(email,password).catch(() => undefined);
      if (request) return request;
      const { error } = await client.auth.signUp({ email, password, options: {
        emailRedirectTo: location.origin + "/login", data: { ship_ping_password_set: true },
      } });
      if (error && error.code !== "user_already_exists" && error.code !== "email_exists") throw error;
      return request;
    },
    async requestReset(email) {
      const { error } = await client.auth.resetPasswordForEmail(email, {
        redirectTo: location.origin + "/reset-password",
      });
      if (error && error.code !== "user_not_found") throw error;
    },
    async reauthenticate() {
      const { error } = await client.auth.reauthenticate();
      if (error) throw error;
    },
    async updatePassword(password, nonce) {
      const { error } = await client.auth.updateUser({ password, nonce, data: { ship_ping_password_set: true } });
      if (error) throw error;
    },
    async pushReady() {
      if (!origin || !import.meta.env.VITE_VAPID_PUBLIC_KEY) return false;
      const response = await workerFetch(origin + "/v1/push-config",{redirect:"error"});
      if (!response.ok) throw Error("푸시 설정 확인 실패");
      return (await response.json()).public_key === import.meta.env.VITE_VAPID_PUBLIC_KEY;
    },
    async sendInstallMail() {
      const {data,error} = await client.auth.getSession();
      if (error || !origin || !data.session) throw Error("로그인이 필요해요.");
      const response = await workerFetch(origin + "/v1/install-mail", {
        method:"POST", redirect:"error", headers:{Authorization:"Bearer " + data.session.access_token},
      });
      if (response.status === 429) return "limited";
      if (!response.ok) throw Error("발송 실패");
      return "sent";
    },
    async requestLoginCode(email) {
      await installCodeRequest("",{email});
    },
    async verifyLoginCode(email, code) {
      const response = await installCodeRequest("/verify",{email,code});
      const {token_hash} = await response.json();
      const {error} = await client.auth.verifyOtp({token_hash,type:"email"});
      if (error) throw error;
    },
    async login() {
      const { error } = await client.auth.signInWithOAuth({
        provider: "google",
        options: { redirectTo: location.origin + "/login" },
      });
      if (error) throw error;
    },
    async logout({accountDeleted, deviceOnly} = {}) {
      const {data, error: sessionError} = await client.auth.getSession();
      const previous = observedMember ?? read(lastMemberKey,null) ?? data.session?.user.id ?? null;
      await cleanFor(previous,null,accountDeleted);
      if (deviceOnly) {
        await withPushLock(async () => {
          await changePushPrivacy("lock-push");
          await signOutLocally();
        });
      } else {
        if (sessionError) throw sessionError;
        const token = data.session?.access_token ?? withdrawalToken;
        if (token) {
          // This sends POST /logout?scope=local with the user's JWT, without
          // changing SDK storage or notifying other tabs.
          const {error} = await client.auth.admin.signOut(token,"local");
          if (error && error.code !== "session_not_found" && error.code !== "user_not_found") throw error;
        }
        await signOutLocally();
      }
    },
    async firstVisit() {
      const { data, error } = await client.auth.getUser();
      if (error || !data.user) throw error ?? new Error("로그인이 필요해요");
      if (data.user.user_metadata.ship_ping_visited === true) return false;
      const updated = await client.auth.updateUser({
        data: { ship_ping_visited: true },
      });
      if (updated.error) throw updated.error;
      return true;
    },
    async apps() {
      const apps = value(
        await client.from("apps").select(columns).order("created_at"),
      );
      return Promise.all(
        apps.map(async (app) => {
          const [issues, versions] = await Promise.all([
            client
              .from("incidents")
              .select("id,feature_id,kind,status,opened_at,closed_at,opened_version,resolved_version,metric_at_open,metric_worst,features(id,name,method,route,slow_threshold_ms)", { count: "exact" })
              .eq("app_id", app.id)
              .eq("status", "open")
              // 개수는 count가 세므로 아주 많아도 첫 화면이 무거워지지 않게 50개만 받는다.
              // 종류 이름순이면 실패, 기록 끊김, 느림, 미확인이라 급한 종류가 잘리지 않는다(home-scene.ts의 sureFirst)
              .order("kind")
              .order("opened_at", { ascending: false })
              .order("id")
              .limit(50)
              .returns<(Omit<Incident, "notifications"> & { features: Omit<Feature, "baselines"> | null })[]>(),
            client
              .from("app_versions")
              .select("last_seen_at")
              .eq("app_id", app.id)
              .order("last_seen_at", { ascending: false })
              .limit(1),
          ]);
          if (issues.error) throw issues.error;
          return {
            ...app,
            issues: issues.count ?? 0,
            open: (issues.data ?? []).map(({ features, ...incident }) => ({
              incident: { ...incident, notifications: [] },
              ...(features && { feature: { ...features, baselines: null } }),
            })),
            last: value(versions)[0]?.last_seen_at ?? app.first_record_at,
          };
        }),
      );
    },
    async create(name, url) {
      return value(
        await client
          .from("apps")
          .insert({ name, url: url || null })
          .select("id")
          .single<{ id: string }>(),
      ).id;
    },
    async issue(id, kind) {
      const key = value(await client.rpc("issue_key", { app_id: id, kind }));
      if (
        typeof key !== "string" ||
        !new RegExp("^sp_" + kind + "_[0-9a-f]{64}$").test(key)
      )
        throw new Error("키 발급 오류");
      return key;
    },
    async snapshot(id) {
      const [appResult, featuresResult] = await Promise.all([
        client.from("apps").select(columns).eq("id", id).single(),
        client
          .from("features")
          .select("id,method,route,name,hidden,name_source")
          .eq("app_id", id)
          .eq("kind", "auto")
          .order("created_at"),
      ]);
      const labels: Label[] = value(featuresResult).map((f) => ({
        id: f.id, method: f.method, route: f.route, hidden: f.hidden,
        name: f.method === "*" ? "기타" : f.name_source === "route" ? "" : f.name,
      }));
      return { app: value(appResult), labels };
    },
    async save(id, labels) {
      const result = await client.rpc("confirm_feature_names", {
        p_app_id: id,
        p_items: labels.map(({ method, route, name, hidden }) => ({
          method,
          route,
          name,
          hidden,
        })),
      });
      return value(result);
    },
  };
}
