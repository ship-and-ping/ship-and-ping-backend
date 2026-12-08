// T111: GitHub 앱 연결(docs/adr/2026-12-08-ai-agent-stage-a.md 1·8절).
// 앱 JWT(RS256)·웹훅 HMAC은 WebCrypto로 처리한다. 토큰·코드·비밀값은 저장하거나 로그에 남기지 않는다.

const api = "https://api.github.com";
const githubHeaders = {
  Accept: "application/vnd.github+json",
  "X-GitHub-Api-Version": "2022-11-28",
  "User-Agent": "ship-and-ping",
};
const timeout = () => AbortSignal.timeout(5000);
const encoder = new TextEncoder();
const bytesToBase64Url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)))
  .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const text64 = value => bytesToBase64Url(encoder.encode(JSON.stringify(value)));
const json = (body, status = 200, headers = {}) => Response.json(body, {
  status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers },
});

/**
 * 무료 등급 허용 목록(ADR 8). GitHub가 준 숫자 repo_id만 비교한다.
 * 변수가 없거나, 비었거나, 숫자가 아닌 항목이 하나라도 있으면 모두 거절한다.
 * AI_PAID_TIER가 정확히 "true"일 때만 목록 검사를 건너뛴다.
 */
export function allowedRepo(repoId, env) {
  if (!Number.isSafeInteger(repoId) || repoId <= 0) return false;
  if (env?.AI_PAID_TIER === "true") return true;
  const raw = typeof env?.AI_REPO_ALLOWLIST === "string" ? env.AI_REPO_ALLOWLIST : "";
  const items = raw.split(",").map(item => item.trim());
  if (!raw.trim() || items.some(item => !/^[1-9]\d{0,15}$/.test(item))) return false;
  return items.includes(String(repoId));
}

const configured = env => ["GITHUB_APP_ID", "GITHUB_APP_PRIVATE_KEY", "SUPABASE_URL", "SUPABASE_SECRET_KEY"]
  .every(name => typeof env?.[name] === "string" && env[name].trim());

let keyCache;
async function privateKey(env) {
  if (keyCache?.pem === env.GITHUB_APP_PRIVATE_KEY) return keyCache.key;
  // WebCrypto는 PKCS#8만 읽는다(ADR 1.4: GitHub의 PKCS#1 파일은 사용자가 한 번 변환해 넣는다).
  const body = env.GITHUB_APP_PRIVATE_KEY.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(body), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  keyCache = { pem: env.GITHUB_APP_PRIVATE_KEY, key };
  return key;
}

/** 앱 JWT. 시계 오차를 감안해 60초 앞에서 시작하고 9분 뒤 끝난다. */
export async function appJwt(env, now = Math.floor(Date.now() / 1000)) {
  const unsigned = text64({ alg: "RS256", typ: "JWT" }) + "." +
    text64({ iat: now - 60, exp: now + 540, iss: String(env.GITHUB_APP_ID).trim() });
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", await privateKey(env), encoder.encode(unsigned));
  return unsigned + "." + bytesToBase64Url(signature);
}

async function asApp(env, path, init = {}) {
  return fetch(api + path, {
    ...init, redirect: "error", signal: timeout(),
    headers: { ...githubHeaders, Authorization: "Bearer " + await appJwt(env), ...init.headers },
  });
}

/**
 * 조사 한 건용 설치 토큰: 그 레포 하나·읽기로 좁혀 받고, 응답 repositories가 정확히 그 repo_id 하나일 때만 쓴다.
 * fullName은 GitHub 주소 조립에 쓸 이름이다(job에 저장된 이름이 아니라 이 응답 값, ADR 7.1).
 */
export async function installationToken(env, installationId, repoId) {
  let response;
  try {
    response = await asApp(env, `/app/installations/${encodeURIComponent(installationId)}/access_tokens`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repository_ids: [repoId], permissions: { contents: "read", metadata: "read" } }),
    });
  } catch {
    return { ok: false, status: 0, reason: "github_unavailable" };
  }
  if (response.status !== 201) return { ok: false, status: response.status, reason: statusReason(response.status) };
  const body = await response.json().catch(() => null);
  const repos = Array.isArray(body?.repositories) ? body.repositories : [];
  if (typeof body?.token !== "string" || repos.length !== 1 || repos[0]?.id !== repoId || typeof repos[0]?.full_name !== "string") {
    return { ok: false, status: 201, reason: "repo_mismatch" };
  }
  return { ok: true, token: body.token, fullName: repos[0].full_name };
}

function statusReason(status) {
  if (status === 404) return "uninstalled";
  if (status === 401) return "github_auth";
  if (status === 403) return "github_forbidden";
  if (status === 422) return "github_config";
  return "github_unavailable";
}

/**
 * 404 보호장치(ADR 1.5): GET /app이 우리 앱(GITHUB_APP_ID와 wrangler.toml의 GITHUB_APP_SLUG 둘 다)일 때만 참.
 * 다른 앱의 키·id 쌍이 비밀값에 잘못 들어가면 모든 설치가 404가 되지만 slug가 달라 삭제로 가지 않는다.
 */
export async function verifyOwnApp(env) {
  if (!env?.GITHUB_APP_SLUG) return false;
  try {
    const response = await asApp(env, "/app");
    if (response.status !== 200) return false;
    const app = await response.json();
    return String(app?.id) === String(env.GITHUB_APP_ID).trim() && app?.slug === env.GITHUB_APP_SLUG;
  } catch {
    return false;
  }
}

/**
 * installationToken 실패를 fail_ai_job 인자로 바꾼다(T112가 그대로 넘긴다).
 * retry가 참이면 실패로 끝내지 않고 다음 회차에 다시 한다(5xx·네트워크).
 */
export async function tokenFailure(env, result) {
  if (result.reason === "github_unavailable") {
    return { reason: "github_unavailable", http_status: result.status || null, app_verified: false, retry: true };
  }
  if (result.reason === "uninstalled") {
    const verified = await verifyOwnApp(env);
    return verified ? { reason: "uninstalled", http_status: 404, app_verified: true, retry: false }
      : { reason: "github_auth", http_status: 404, app_verified: false, retry: false };
  }
  return { reason: result.reason, http_status: result.status, app_verified: false, retry: false };
}

/** X-Hub-Signature-256 검사. crypto.subtle.verify는 상수 시간으로 비교한다. */
export async function verifySignature(secret, body, header) {
  const match = /^sha256=([0-9a-f]{64})$/.exec(header ?? "");
  if (!secret || !match) return false;
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const signature = Uint8Array.from(match[1].match(/../g), pair => parseInt(pair, 16));
  return crypto.subtle.verify("HMAC", key, signature, body);
}

async function rpc(env, name, args) {
  const response = await fetch(new URL("/rest/v1/rpc/" + name, env.SUPABASE_URL), {
    method: "POST", redirect: "error", signal: timeout(),
    headers: { apikey: env.SUPABASE_SECRET_KEY, "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  const body = await response.json().catch(() => null);
  return { ok: response.ok, status: response.status, body };
}

async function readLimited(request, limit) {
  const declared = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(declared) && declared > limit) return null;
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

// 같은 전달(X-GitHub-Delivery)을 이 실행 인스턴스에서 다시 처리하지 않는다. 인스턴스가 바뀌어 다시 와도
// DB 함수가 updated_at 비교·행 추가/삭제라 결과가 같다(ADR 1.3).
const seen = new Set();
function firstDelivery(id) {
  if (seen.has(id)) return false;
  seen.add(id);
  if (seen.size > 200) seen.delete(seen.values().next().value);
  return true;
}

const installationFields = installation => ({
  id: installation.id,
  updated_at: typeof installation.updated_at === "string" ? installation.updated_at : null,
  suspended_at: typeof installation.suspended_at === "string" ? installation.suspended_at : null,
});

async function webhook(request, env) {
  if (request.method !== "POST") return json({ error: "method" }, 405);
  if (!env.GITHUB_WEBHOOK_SECRET || !env.SUPABASE_URL || !env.SUPABASE_SECRET_KEY) return json({ error: "not_configured" }, 503);
  const body = await readLimited(request, 65536);
  if (!body) return json({ error: "too_large" }, 413);
  if (!await verifySignature(env.GITHUB_WEBHOOK_SECRET, body, request.headers.get("X-Hub-Signature-256"))) {
    return json({ error: "signature" }, 401);
  }
  const event = request.headers.get("X-GitHub-Event");
  if (event !== "installation" && event !== "installation_repositories") return json({ ignored: true }, 202);
  let payload;
  try {
    payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
  } catch {
    return json({ error: "invalid" }, 400);
  }
  const installation = payload?.installation;
  if (!Number.isSafeInteger(installation?.id) || typeof payload.action !== "string") return json({ error: "invalid" }, 400);
  let repos = null;
  if (event === "installation_repositories") {
    if (payload.action === "added") {
      repos = (Array.isArray(payload.repositories_added) ? payload.repositories_added : [])
        .filter(repo => allowedRepo(repo?.id, env) && typeof repo.full_name === "string")
        .map(repo => ({ id: repo.id, full_name: repo.full_name }));
      if (!repos.length) return json({ ignored: true }, 202);
    } else if (payload.action === "removed") {
      repos = (Array.isArray(payload.repositories_removed) ? payload.repositories_removed : [])
        .filter(repo => Number.isSafeInteger(repo?.id)).map(repo => ({ id: repo.id }));
    } else {
      return json({ ignored: true }, 202);
    }
  } else if (!["deleted", "suspend", "unsuspend"].includes(payload.action)) {
    return json({ ignored: true }, 202);
  }
  const delivery = request.headers.get("X-GitHub-Delivery") ?? "";
  if (/^[0-9a-f-]{36}$/i.test(delivery) && !firstDelivery(delivery)) return json({ duplicate: true }, 200);
  const stored = await rpc(env, "github_installation_event", {
    p_event: event, p_action: payload.action, p_installation: installationFields(installation), p_repos: repos,
  }).catch(() => ({ ok: false, status: 0 }));
  if (!stored.ok) {
    seen.delete(delivery);
    console.error(`github_webhook_error status=${stored.status} event=${event} action=${payload.action}`);
    return json({ error: "unavailable" }, 503);
  }
  return json({ result: stored.body }, 200);
}

function cors(env) {
  return env.WEB_ORIGIN ? {
    "Access-Control-Allow-Origin": env.WEB_ORIGIN, "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization", "Access-Control-Max-Age": "600", Vary: "Origin",
  } : {};
}

async function githubPages(url, token, key) {
  const items = [];
  for (let page = 1; page <= 3; page++) {
    const response = await fetch(`${url}${url.includes("?") ? "&" : "?"}per_page=100&page=${page}`, {
      redirect: "error", signal: timeout(), headers: { ...githubHeaders, Authorization: "Bearer " + token },
    });
    if (response.status !== 200) return { ok: false, status: response.status };
    const body = await response.json();
    const rows = Array.isArray(body?.[key]) ? body[key] : [];
    items.push(...rows);
    if (rows.length < 100) return { ok: true, items, total: body?.total_count ?? items.length };
  }
  return { ok: true, items, total: Infinity };
}

/**
 * 웹 /github/setup이 넘긴 code·installation_id로 설치를 연결한다(ADR 1.2·1.3).
 * ① Supabase 세션 → ② code를 사용자 토큰으로 바꿔 /user/installations에 그 설치가 있는지 확인(토큰은 이 함수 안에서만)
 * → ③ 메타데이터 읽기 토큰으로 설치 레포 목록 → ④ 허용 목록 → ⑤ link_github_installation.
 */
async function linkInstallation(request, env) {
  const headers = cors(env);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (request.method !== "POST") return json({ error: "method" }, 405, headers);
  if (!configured(env) || !env.GITHUB_APP_CLIENT_ID || !env.GITHUB_APP_CLIENT_SECRET) return json({ error: "not_configured" }, 503, headers);
  const auth = request.headers.get("Authorization") ?? "";
  if (!/^Bearer [\w.-]{10,4096}$/.test(auth)) return json({ error: "login_required" }, 401, headers);
  const raw = await readLimited(request, 4096);
  let input;
  try { input = JSON.parse(new TextDecoder().decode(raw ?? new Uint8Array())); } catch { input = null; }
  const code = input?.code, id = input?.installation_id;
  if (typeof code !== "string" || !/^[\w-]{1,100}$/.test(code) || typeof id !== "string" || !/^[1-9]\d{0,15}$/.test(id)) {
    return json({ error: "invalid" }, 400, headers);
  }
  const installationId = Number(id);
  try {
    const session = await fetch(new URL("/auth/v1/user", env.SUPABASE_URL), {
      redirect: "error", signal: timeout(), headers: { apikey: env.SUPABASE_SECRET_KEY, Authorization: auth },
    });
    const user = session.status === 200 ? await session.json() : null;
    if (typeof user?.id !== "string" || !user.email_confirmed_at) return json({ error: "login_required" }, 401, headers);

    const exchange = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST", redirect: "error", signal: timeout(),
      headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": githubHeaders["User-Agent"] },
      body: JSON.stringify({ client_id: env.GITHUB_APP_CLIENT_ID, client_secret: env.GITHUB_APP_CLIENT_SECRET, code }),
    });
    const userToken = exchange.ok ? (await exchange.json())?.access_token : null;
    if (typeof userToken !== "string") return json({ error: "code_invalid" }, 400, headers);
    const visible = await githubPages(api + "/user/installations", userToken, "installations");
    if (!visible.ok) return json({ error: "github_unavailable" }, 502, headers);
    const installation = visible.items.find(item => item?.id === installationId);
    if (!installation) return json({ error: "not_your_installation" }, 403, headers);

    const listing = await asApp(env, `/app/installations/${installationId}/access_tokens`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ permissions: { metadata: "read" } }),
    });
    const listToken = listing.status === 201 ? (await listing.json())?.token : null;
    if (typeof listToken !== "string") return json({ error: "github_unavailable" }, 502, headers);
    const repos = await githubPages(api + "/installation/repositories", listToken, "repositories");
    if (!repos.ok) return json({ error: "github_unavailable" }, 502, headers);
    if (repos.total > 300) return json({ error: "too_many_repos" }, 409, headers);
    const allowed = repos.items.filter(repo => allowedRepo(repo?.id, env) && typeof repo.full_name === "string")
      .map(repo => ({ id: repo.id, full_name: repo.full_name,
        default_branch: typeof repo.default_branch === "string" ? repo.default_branch : null }));
    if (!allowed.length) return json({ error: "not_allowed" }, 403, headers);

    const account = installation.account ?? {};
    const stored = await rpc(env, "link_github_installation", {
      p_owner: user.id, p_installation: installationId,
      p_account: { login: account.login, type: account.type,
        suspended_at: installation.suspended_at ?? null, updated_at: installation.updated_at ?? null },
      p_repos: allowed,
    });
    if (!stored.ok) {
      if (stored.body?.code === "42501") return json({ error: "other_account" }, 409, headers);
      console.error(`github_link_error status=${stored.status}`);
      return json({ error: "unavailable" }, 503, headers);
    }
    return json({ ok: true, repos: allowed.length }, 200, headers);
  } catch {
    console.error("github_link_error status=0");
    return json({ error: "unavailable" }, 503, headers);
  }
}

/** entry.js가 /v1/github/link와 /github/webhook을 여기로 보낸다. */
export function serveGithub(request, env) {
  const path = new URL(request.url).pathname;
  if (path === "/github/webhook") return webhook(request, env);
  return linkInstallation(request, env);
}
