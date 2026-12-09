import assert from "node:assert/strict";
import { test, beforeEach } from "node:test";
import {
  allowedRepo, appJwt, installationToken, tokenFailure, verifyOwnApp, verifySignature, serveGithub,
} from "../src/github.js";

// 시험용 키와 값은 실행마다 새로 만든다. 실제 비밀값은 어디에도 없다.
const pair = await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true, ["sign", "verify"]);
const pkcs8 = Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString("base64");
const pem = "-----BEGIN PRIVATE KEY-----\n" + pkcs8.match(/.{1,64}/g).join("\n") + "\n-----END PRIVATE KEY-----\n";
const webhookSecret = "test-webhook-" + crypto.randomUUID();

const env = () => ({
  GITHUB_APP_ID: "1234", GITHUB_APP_SLUG: "ship-and-ping-ai", GITHUB_APP_CLIENT_ID: "Iv1.test",
  GITHUB_APP_CLIENT_SECRET: "client-" + crypto.randomUUID(), GITHUB_APP_PRIVATE_KEY: pem,
  GITHUB_WEBHOOK_SECRET: webhookSecret, AI_REPO_ALLOWLIST: "9001,9002",
  SUPABASE_URL: "https://db.test", SUPABASE_SECRET_KEY: "service-" + crypto.randomUUID(), WEB_ORIGIN: "https://web.test",
});

let calls;
let routes;
beforeEach(() => {
  calls = [];
  routes = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = input instanceof Request ? input.url : String(input);
    const body = init.body == null ? undefined : JSON.parse(init.body);
    calls.push({ url, method: init.method ?? "GET", headers: new Headers(init.headers), body });
    const route = routes.find(([match]) => url.startsWith(match));
    if (!route) throw new Error("unexpected fetch " + url);
    const [, status, json] = route;
    return Response.json(typeof json === "function" ? json(body, url) : json, { status });
  };
});
const on = (prefix, status, json) => routes.push([prefix, status, json]);
const rpcCalls = name => calls.filter(c => c.url === "https://db.test/rest/v1/rpc/" + name);

test("allow list is fail-closed and compares numeric repo ids only", () => {
  assert.equal(allowedRepo(9001, env()), true);
  assert.equal(allowedRepo(9003, env()), false);
  assert.equal(allowedRepo("9001", env()), false, "string ids from users are not compared");
  assert.equal(allowedRepo(9001, { ...env(), AI_REPO_ALLOWLIST: "" }), false, "empty list rejects all");
  assert.equal(allowedRepo(9001, { ...env(), AI_REPO_ALLOWLIST: undefined }), false, "missing list rejects all");
  assert.equal(allowedRepo(9001, { ...env(), AI_REPO_ALLOWLIST: "9001,team/app" }), false, "one bad entry rejects all");
  assert.equal(allowedRepo(9001, { ...env(), AI_REPO_ALLOWLIST: " 9001 , 9002 " }), true, "spaces tolerated");
  for (const paid of ["1", "TRUE", "yes", "true "]) {
    assert.equal(allowedRepo(77, { ...env(), AI_PAID_TIER: paid }), false, "paid tier needs exactly \"true\": " + paid);
  }
  assert.equal(allowedRepo(77, { ...env(), AI_PAID_TIER: "true" }), true);
});

test("allow list accepts every id in the production two-repo value", () => {
  const prod = { ...env(), AI_REPO_ALLOWLIST: "1469897518,1489456135" };
  assert.equal(allowedRepo(1469897518, prod), true, "first id");
  assert.equal(allowedRepo(1489456135, prod), true, "second id");
  assert.equal(allowedRepo(1489456136, prod), false, "neighbouring id");
  assert.equal(allowedRepo(9001, prod), false);
});

test("app JWT is RS256, issued by the app id, valid under ten minutes", async () => {
  const jwt = await appJwt(env(), 1_000_000);
  const [head, claims, signature] = jwt.split(".");
  const decode = part => JSON.parse(Buffer.from(part, "base64url").toString());
  assert.deepEqual(decode(head), { alg: "RS256", typ: "JWT" });
  const body = decode(claims);
  assert.equal(body.iss, "1234");
  assert.equal(body.iat, 1_000_000 - 60);
  assert.ok(body.exp - body.iat <= 600);
  assert.ok(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", pair.publicKey, Buffer.from(signature, "base64url"),
    new TextEncoder().encode(head + "." + claims)));
});

test("installation token is narrowed to one repo with read permissions and checked by id", async () => {
  on("https://api.github.com/app/installations/55/access_tokens", 201,
    { token: "ghs_test", repositories: [{ id: 9001, full_name: "team/renamed" }] });
  const result = await installationToken(env(), 55, 9001);
  assert.deepEqual(result, { ok: true, token: "ghs_test", fullName: "team/renamed" });
  assert.deepEqual(calls[0].body, { repository_ids: [9001], permissions: { contents: "read", metadata: "read" } });
  assert.match(calls[0].headers.get("authorization"), /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
});

test("a token for another or several repos is refused", async () => {
  on("https://api.github.com/app/installations/55/access_tokens", 201,
    { token: "ghs_test", repositories: [{ id: 9002, full_name: "team/web" }] });
  assert.deepEqual(await installationToken(env(), 55, 9001), { ok: false, status: 201, reason: "repo_mismatch" });
  routes = [];
  on("https://api.github.com/app/installations/55/access_tokens", 201,
    { token: "ghs_test", repositories: [{ id: 9001, full_name: "a/b" }, { id: 9002, full_name: "a/c" }] });
  assert.equal((await installationToken(env(), 55, 9001)).reason, "repo_mismatch");
});

test("token failures map to fail_ai_job arguments; 404 deletes only after GET /app matches", async () => {
  for (const [status, reason] of [[401, "github_auth"], [403, "github_forbidden"], [422, "github_config"]]) {
    routes = [];
    on("https://api.github.com/app/installations/55/access_tokens", status, {});
    const failed = await installationToken(env(), 55, 9001);
    assert.deepEqual(await tokenFailure(env(), failed), { reason, http_status: status, app_verified: false, retry: false });
  }
  routes = [];
  on("https://api.github.com/app/installations/55/access_tokens", 503, {});
  assert.equal((await tokenFailure(env(), await installationToken(env(), 55, 9001))).retry, true, "5xx is retried, not failed");

  routes = [];
  on("https://api.github.com/app/installations/55/access_tokens", 404, {});
  on("https://api.github.com/app", 200, { id: 1234, slug: "ship-and-ping-ai" });
  assert.deepEqual(await tokenFailure(env(), await installationToken(env(), 55, 9001)),
    { reason: "uninstalled", http_status: 404, app_verified: true, retry: false });

  routes = [];
  on("https://api.github.com/app/installations/55/access_tokens", 404, {});
  on("https://api.github.com/app", 200, { id: 1234, slug: "someone-elses-app" });
  assert.deepEqual(await tokenFailure(env(), await installationToken(env(), 55, 9001)),
    { reason: "github_auth", http_status: 404, app_verified: false, retry: false }, "wrong app key never deletes installs");
});

test("verifyOwnApp needs both the app id and the slug from wrangler.toml", async () => {
  on("https://api.github.com/app", 200, { id: 1234, slug: "ship-and-ping-ai" });
  assert.equal(await verifyOwnApp(env()), true);
  assert.equal(await verifyOwnApp({ ...env(), GITHUB_APP_SLUG: "" }), false);
});

async function sign(body, secret = webhookSecret) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return "sha256=" + Buffer.from(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body))).toString("hex");
}
function hook(event, payload, { signature, delivery = crypto.randomUUID(), raw } = {}) {
  const body = raw ?? JSON.stringify(payload);
  return (async () => new Request("https://worker.test/github/webhook", {
    method: "POST", body,
    headers: { "X-GitHub-Event": event, "X-GitHub-Delivery": delivery, "X-Hub-Signature-256": signature ?? await sign(body) },
  }))();
}

test("webhook signature is verified with HMAC-SHA256", async () => {
  const body = "{\"a\":1}";
  assert.equal(await verifySignature(webhookSecret, new TextEncoder().encode(body), await sign(body)), true);
  assert.equal(await verifySignature(webhookSecret, new TextEncoder().encode(body), await sign(body, "other")), false);
  assert.equal(await verifySignature(webhookSecret, new TextEncoder().encode(body), "sha1=abc"), false);
  const response = await serveGithub(await hook("installation", {}, { signature: await sign("{}", "wrong") }), env());
  assert.equal(response.status, 401);
  assert.equal(calls.length, 0);
});

test("webhook bodies over 64KB are refused before parsing", async () => {
  const raw = JSON.stringify({ action: "deleted", installation: { id: 1 }, pad: "x".repeat(70_000) });
  const response = await serveGithub(await hook("installation", null, { raw }), env());
  assert.equal(response.status, 413);
  assert.equal(calls.length, 0);
});

test("installation deleted and suspend events pass only the needed fields", async () => {
  on("https://db.test/rest/v1/rpc/github_installation_event", 200, "deleted");
  const response = await serveGithub(await hook("installation", {
    action: "deleted", installation: { id: 55, updated_at: "2026-12-08T00:00:00Z", suspended_at: null, account: { login: "x" } },
    repositories: [{ id: 9001, full_name: "team/app" }],
  }), env());
  assert.equal(response.status, 200);
  assert.deepEqual(rpcCalls("github_installation_event")[0].body, {
    p_event: "installation", p_action: "deleted",
    p_installation: { id: 55, updated_at: "2026-12-08T00:00:00Z", suspended_at: null }, p_repos: null,
  });
  assert.equal(rpcCalls("github_installation_event")[0].headers.get("apikey").startsWith("service-"), true);
});

test("added repos are filtered by the allow list; removed repos pass by id", async () => {
  on("https://db.test/rest/v1/rpc/github_installation_event", 200, "ok");
  await serveGithub(await hook("installation_repositories", {
    action: "added", installation: { id: 55, updated_at: "2026-12-08T00:00:00Z" },
    repositories_added: [{ id: 9001, full_name: "team/app" }, { id: 7777, full_name: "team/private" }],
  }), env());
  assert.deepEqual(rpcCalls("github_installation_event")[0].body.p_repos, [{ id: 9001, full_name: "team/app" }]);
  await serveGithub(await hook("installation_repositories", {
    action: "added", installation: { id: 55 }, repositories_added: [{ id: 7777, full_name: "team/private" }],
  }), env());
  assert.equal(rpcCalls("github_installation_event").length, 1, "nothing allowed, nothing stored");
  await serveGithub(await hook("installation_repositories", {
    action: "removed", installation: { id: 55 }, repositories_removed: [{ id: 7777, full_name: "team/private" }],
  }), env());
  assert.deepEqual(rpcCalls("github_installation_event")[1].body.p_repos, [{ id: 7777 }], "removal is never filtered");
});

test("other events are acknowledged and a repeated delivery is not reprocessed", async () => {
  on("https://db.test/rest/v1/rpc/github_installation_event", 200, "updated");
  assert.equal((await serveGithub(await hook("push", { installation: { id: 1 } }), env())).status, 202);
  const payload = { action: "suspend", installation: { id: 55, updated_at: "2026-12-08T00:00:00Z", suspended_at: "2026-12-08T00:00:00Z" } };
  const delivery = crypto.randomUUID();
  assert.equal((await serveGithub(await hook("installation", payload, { delivery }), env())).status, 200);
  assert.equal((await serveGithub(await hook("installation", payload, { delivery }), env())).status, 200);
  assert.equal(rpcCalls("github_installation_event").length, 1);
});

function link(body, token = "Bearer session-token") {
  return new Request("https://worker.test/v1/github/link", {
    method: "POST", body: JSON.stringify(body),
    headers: { "Content-Type": "application/json", Authorization: token, Origin: "https://web.test" },
  });
}
function linkRoutes({ installations = [{ id: 55, account: { login: "team", type: "Organization" }, suspended_at: null, updated_at: "2026-12-08T00:00:00Z" }],
  repos = [{ id: 9001, full_name: "team/app", default_branch: "main" }, { id: 7777, full_name: "team/other", default_branch: "main" }], rpc = [200, { repos: 1 }] } = {}) {
  on("https://db.test/auth/v1/user", 200, { id: "00000000-0000-4000-a000-000000000001", email_confirmed_at: "2026-12-01T00:00:00Z" });
  on("https://github.com/login/oauth/access_token", 200, { access_token: "ghu_user" });
  on("https://api.github.com/user/installations", 200, { total_count: installations.length, installations });
  on("https://api.github.com/app/installations/55/access_tokens", 201, { token: "ghs_list" });
  on("https://api.github.com/installation/repositories", 200, { total_count: repos.length, repositories: repos });
  on("https://db.test/rest/v1/rpc/link_github_installation", ...rpc);
}

test("link checks the session, proves installation ownership with OAuth, and stores allowed repos", async () => {
  linkRoutes();
  const response = await serveGithub(link({ code: "abc123", installation_id: "55" }), env());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("access-control-allow-origin"), "https://web.test");
  assert.equal(calls[0].headers.get("authorization"), "Bearer session-token");
  const exchange = calls.find(c => c.url.startsWith("https://github.com/login/oauth/access_token"));
  assert.equal(exchange.body.code, "abc123");
  assert.equal(calls.find(c => c.url.startsWith("https://api.github.com/user/installations")).headers.get("authorization"), "Bearer ghu_user");
  assert.deepEqual(rpcCalls("link_github_installation")[0].body, {
    p_owner: "00000000-0000-4000-a000-000000000001", p_installation: 55,
    p_account: { login: "team", type: "Organization", suspended_at: null, updated_at: "2026-12-08T00:00:00Z" },
    p_repos: [{ id: 9001, full_name: "team/app", default_branch: "main" }],
  });
  const listing = calls.find(c => c.url.startsWith("https://api.github.com/app/installations/55/access_tokens"));
  assert.deepEqual(listing.body, { permissions: { metadata: "read" } }, "listing token cannot read code");
});

test("link refuses an installation the GitHub user cannot see", async () => {
  linkRoutes({ installations: [{ id: 66, account: { login: "me", type: "User" } }] });
  const response = await serveGithub(link({ code: "abc123", installation_id: "55" }), env());
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, "not_your_installation");
  assert.equal(rpcCalls("link_github_installation").length, 0);
});

test("link without a session or with bad input never reaches GitHub", async () => {
  on("https://db.test/auth/v1/user", 401, {});
  assert.equal((await serveGithub(link({ code: "abc", installation_id: "55" }), env())).status, 401);
  assert.equal((await serveGithub(link({ code: "abc", installation_id: "55" }, ""), env())).status, 401);
  assert.equal((await serveGithub(link({ code: "abc", installation_id: "55; drop" }), env())).status, 400);
  assert.equal(calls.filter(c => c.url.includes("github.com")).length, 0);
});

test("link reports when no repo passes the allow list or another account owns the installation", async () => {
  linkRoutes({ repos: [{ id: 7777, full_name: "team/other" }] });
  let response = await serveGithub(link({ code: "abc", installation_id: "55" }), env());
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, "not_allowed");
  routes = [];
  linkRoutes({ rpc: [403, { code: "42501", message: "installation linked to another account" }] });
  response = await serveGithub(link({ code: "abc", installation_id: "55" }), env());
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, "other_account");
});

test("link is unavailable until the GitHub app secrets exist", async () => {
  const response = await serveGithub(link({ code: "abc", installation_id: "55" }), { ...env(), GITHUB_APP_PRIVATE_KEY: undefined });
  assert.equal(response.status, 503);
  assert.equal(calls.length, 0);
});

test("CORS preflight is limited to the web origin", async () => {
  const response = await serveGithub(new Request("https://worker.test/v1/github/link", { method: "OPTIONS" }), env());
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("access-control-allow-origin"), "https://web.test");
});

test("no secret or token value is written to the console", async () => {
  const logged = [];
  const original = { error: console.error, log: console.log, warn: console.warn };
  for (const k of Object.keys(original)) console[k] = (...args) => logged.push(args.join(" "));
  try {
    linkRoutes({ rpc: [500, { message: "boom" }] });
    await serveGithub(link({ code: "abc", installation_id: "55" }), env());
  } finally { Object.assign(console, original); }
  for (const line of logged) assert.doesNotMatch(line, /ghu_user|ghs_list|session-token|service-|client-/);
});
