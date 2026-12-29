import {Blob as NodeBlob} from "node:buffer";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {IDBFactory} from "fake-indexeddb";
import {expect,it,vi} from "vitest";
const source = readFileSync("public/sw.js","utf8").replaceAll("\r\n","\n");
const origin = "https://ship-and-ping.pages.dev";
const id = "12345678-1234-1234-1234-123456789abc";
const path = "/apps/"+id+"/issues/"+id;
function worker(script = source, indexedDB = new IDBFactory()) {
  const events = new Map<string,(event:unknown) => void>();
  const client = {postMessage:vi.fn()};
  const clients = {matchAll:vi.fn().mockResolvedValue([client]),openWindow:vi.fn()};
  const showNotification = vi.fn();
  const unsubscribe = vi.fn(async () => true);
  const getSubscription = vi.fn(async (): Promise<{unsubscribe: typeof unsubscribe} | null> => ({unsubscribe}));
  runInNewContext(script,{URL,indexedDB,self:{location:{origin},clients,registration:{
    showNotification,getNotifications:async () => [],pushManager:{getSubscription}},
    addEventListener:(name:string,fn:(value:unknown)=>void) => events.set(name,fn)}});
  return {client,clients,showNotification,unsubscribe,getSubscription,async command(command:string) {
    const reply = {postMessage:vi.fn()};
    await this.dispatch("message",{data:command,ports:[reply]});
    return reply.postMessage.mock.calls[0][0];
  },async dispatch(name:string,event:object) {
    let done;
    await events.get(name)!({...event,waitUntil:(promise:Promise<unknown>) => {done=promise;}});
    await done;
  }};
}
it("shows the payload and opens its exact issue on a click",async () => {
  const sw = worker();
  await sw.dispatch("push",{data:{json:() => ({url:path,title:"문제 알림",body:"속도 변화"})}});
  const [title,options] = sw.showNotification.mock.calls[0];
  expect(title).toBe("문제 알림");
  expect(options.body).toBe("속도 변화");
  expect(sw.client.postMessage).not.toHaveBeenCalled();
  expect(sw.clients.matchAll).not.toHaveBeenCalled();
  sw.clients.matchAll.mockResolvedValue([]);
  await sw.dispatch("notificationclick",{notification:{data:options.data,close:vi.fn()}});
  expect(sw.clients.openWindow).toHaveBeenCalledWith(origin+path);
  const focus = vi.fn();
  sw.clients.matchAll.mockResolvedValue([{url:origin+path,focus}]);
  await sw.dispatch("notificationclick",{notification:{data:options.data,close:vi.fn()}});
  expect(focus).toHaveBeenCalledOnce();
  expect(sw.clients.openWindow).toHaveBeenCalledTimes(1);
});
async function checkExternalDestination(script: string) {
  const sw = worker(script);
  sw.clients.matchAll.mockResolvedValue([]);
  await sw.dispatch("notificationclick",{notification:{data:{url:"https://example.org"+path},close:vi.fn()}});
  expect(sw.clients.openWindow).not.toHaveBeenCalled();
}
it("opens only application routes at the app origin", async () => {
  await checkExternalDestination(source);
});
it("detects a missing origin check in an isolated worker copy", async () => {
  const copy = source.replace("url.origin === self.location.origin &&","true &&");
  expect(copy).not.toBe(source);
  await expect(checkExternalDestination(copy)).rejects.toThrow();
});

async function checkPrivatePush(script: string) {
  const sw = worker(script);
  await sw.dispatch("push",{data:{json:() => ({title:"예제",body:"본문",url:path})}});
  expect(sw.showNotification).toHaveBeenCalledOnce();
  expect(sw.client.postMessage).not.toHaveBeenCalled();
}

it("detects a worker that contacts an open window while handling push", async () => {
  await checkPrivatePush(source);
  const mutant = source.replace("  let notice;", "  (await self.clients.matchAll())[0].postMessage('fixture');\n  let notice;");
  expect(mutant).not.toBe(source);
  await expect(checkPrivatePush(mutant)).rejects.toThrow();
});

const privatePayload = {title:"고객 앱 · 결제",body:"실패 48건",url:path};
async function checkLockedPush(script: string) {
  const db = new IDBFactory();
  expect(await worker(script, db).command("lock-push")).toBe(true);
  const restarted = worker(script, db);
  restarted.unsubscribe.mockRejectedValue(Error("offline"));
  const json = vi.fn(() => privatePayload);
  await restarted.dispatch("push",{data:{json}});
  expect(restarted.showNotification).toHaveBeenCalledExactlyOnceWith(
    "쉽앤핑 알림이 있어요 — 로그인해서 확인하세요",{icon:"/icon-mascot-192.png"});
  expect(json).not.toHaveBeenCalled();
  expect(restarted.unsubscribe).toHaveBeenCalledOnce();
}
it("masks a locked push after worker restart even when unsubscribe is offline", async () => {
  await checkLockedPush(source);
  const mutant = source.replace("if (locked !== false)", "if (false)");
  expect(mutant).not.toBe(source);
  await expect(checkLockedPush(mutant)).rejects.toThrow();
});

it.each([false,true])("keeps the lock until login cleanup confirms unsubscribe or absence (%s)", async absent => {
  const sw = worker();
  expect(await sw.command("lock-push")).toBe(true);
  sw.unsubscribe.mockResolvedValue(false);
  expect(await sw.command("recover-push")).toBe(false);
  await sw.dispatch("push",{data:{json:() => privatePayload}});
  expect(sw.showNotification.mock.calls[0][0]).toBe("쉽앤핑 알림이 있어요 — 로그인해서 확인하세요");
  sw.unsubscribe.mockClear().mockResolvedValue(true);
  if (absent) sw.getSubscription.mockResolvedValue(null);
  expect(await sw.command("recover-push")).toBe(true);
  expect(sw.unsubscribe).toHaveBeenCalledTimes(absent ? 0 : 1);
  await sw.dispatch("push",{data:{json:() => privatePayload}});
  expect(sw.showNotification.mock.calls[1][0]).toBe(privatePayload.title);
});

it.each(["/account","/apps/"+id+"/notifications","//example.org"+path])("ignores non-issue destinations (%s)",async url => {
  const sw = worker();
  await sw.dispatch("notificationclick",{notification:{data:{url},close:vi.fn()}});
  expect(sw.clients.openWindow).not.toHaveBeenCalled();
});

// V2-T8: 인터넷 없이 켤 때. 화면 이동 요청만 네트워크 먼저, 네트워크가 실패한 때만 저장한 오프라인 화면.
const offlineFiles = ["/offline.html","/offline.css","/offline.js","/offline-sheep.svg"];
async function sha(files: string[]) {
  const data = files.map(file => readFileSync("public"+file,"utf8").replaceAll("\r\n","\n")).join("");
  const digest = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(data));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2,"0")).join("").slice(0,10);
}
function fakeCaches(names: string[] = []) {
  const stores = new Map<string,Map<string,Response>>(names.map(name => [name,new Map()]));
  return {stores,
    open:vi.fn(async (name:string) => {
      if (!stores.has(name)) stores.set(name,new Map());
      return {put:vi.fn(async (key:string,value:Response) => void stores.get(name)!.set(key,value))};
    }),
    keys:vi.fn(async () => [...stores.keys()]),
    delete:vi.fn(async (name:string) => stores.delete(name)),
    match:vi.fn(async (key:string,options:{cacheName:string}) => stores.get(options.cacheName)?.get(key)?.clone()),
  };
}
type FetchStub = (input: string | Request, init?: RequestInit) => Promise<Response>;
function offlineWorker(fetcher: FetchStub, caches = fakeCaches(), extra: Record<string,unknown> = {}) {
  const events = new Map<string,(event:Record<string,unknown>) => unknown>();
  const skipWaiting = vi.fn(async () => {});
  const enable = vi.fn(async () => {});
  const fetchMock = vi.fn(fetcher);
  runInNewContext(source,{URL,URLPattern:extra.URLPattern,Response,indexedDB:new IDBFactory(),caches,fetch:fetchMock,self:{location:{origin},skipWaiting,
    clients:{claim:vi.fn(async () => {})},registration:{navigationPreload:{enable}},
    addEventListener:(name:string,fn:(event:Record<string,unknown>)=>unknown) => events.set(name,fn)}});
  return {caches,fetch:fetchMock,skipWaiting,enable,
    async lifecycle(name:string,event:Record<string,unknown> = {}) {
      let done: unknown;
      events.get(name)!({...event,waitUntil:(promise:Promise<unknown>) => { done = promise; }});
      await done;
    },
    async request(url:string,{mode = "cors",method = "GET",preloadResponse}: {mode?:string;method?:string;preloadResponse?:Promise<Response|undefined>} = {}) {
      let answer: Promise<Response> | undefined;
      events.get("fetch")!({request:{url,mode,method},preloadResponse:preloadResponse ?? Promise.resolve(undefined),
        respondWith:(promise:Promise<Response>) => { answer = promise; }});
      return answer;
    }};
}
const ok = (body = "page") => new Response(body,{status:200});
async function cacheName() { return "ship-ping-offline-"+await sha(offlineFiles); }

it("V2-T8: the offline cache name carries a hash of the offline files, so a changed page replaces the old copy", async () => {
  expect(source).toContain('const offlineCache = "'+await cacheName()+'";');
  expect(source).toContain('const offlinePage = "/offline.html";');
  expect(source).toContain('const offlineFiles = [offlinePage, '+offlineFiles.slice(1).map(f => '"'+f+'"').join(", ")+"];");
});

it("V2-T8: install saves only the offline files, fresh from the network", async () => {
  const sw = offlineWorker(async () => ok());
  await sw.lifecycle("install");
  expect(sw.skipWaiting).toHaveBeenCalledOnce();
  expect(sw.fetch.mock.calls.map(call => call[0]).sort()).toEqual([...offlineFiles].sort());
  for (const call of sw.fetch.mock.calls) expect(call[1]).toEqual({cache:"reload"});
  expect([...sw.caches.stores.keys()]).toEqual([await cacheName()]);
  expect([...sw.caches.stores.get(await cacheName())!.keys()].sort()).toEqual([...offlineFiles].sort());
});

it("V2-T8: a failed save does not block install (and so push keeps working)", async () => {
  for (const fetcher of [async () => { throw TypeError("offline"); }, async () => new Response("",{status:404})]) {
    const sw = offlineWorker(fetcher);
    await expect(sw.lifecycle("install")).resolves.toBeUndefined();
    expect(sw.skipWaiting).toHaveBeenCalledOnce();
  }
  const broken = offlineWorker(async () => ok(), fakeCaches(), {URLPattern});
  await expect(broken.lifecycle("install",{addRoutes:() => { throw TypeError("unsupported"); }})).resolves.toBeUndefined();
});

it("V2-T8: a page that came through a redirect is stored as a plain copy so it can answer a navigation", async () => {
  const redirected = {ok:true,redirected:true,status:200,statusText:"OK",headers:new Headers({"content-type":"text/html"}),
    blob:async () => new NodeBlob(["offline"])};
  const sw = offlineWorker(async () => redirected as unknown as Response);
  await sw.lifecycle("install");
  const saved = sw.caches.stores.get(await cacheName())!.get("/offline.html")!;
  expect(saved.redirected).toBe(false);
  expect(await saved.text()).toBe("offline");
});

it("V2-T8: where supported, only navigations and the offline files reach the worker", async () => {
  const sw = offlineWorker(async () => ok(), fakeCaches(), {URLPattern});
  const addRoutes = vi.fn(async () => {});
  await sw.lifecycle("install",{addRoutes});
  const [rules] = addRoutes.mock.calls[0] as unknown as [{condition:Record<string,unknown>;source:string}[]];
  expect(rules[0]).toEqual({condition:{requestMode:"navigate"},source:"fetch-event"});
  expect(rules[1].source).toBe("fetch-event");
  expect(rules.at(-1)).toEqual({condition:{not:{requestMode:"navigate"}},source:"network"});
});

it("V2-T8: navigations go to the network first and the server's answer is used as is, even 404 or 500", async () => {
  for (const status of [200,404,500]) {
    const sw = offlineWorker(async () => new Response("server "+status,{status}));
    const answer = await sw.request(origin+"/apps",{mode:"navigate"});
    expect(answer!.status).toBe(status);
    expect(await answer!.text()).toBe("server "+status);
    expect(sw.caches.match).not.toHaveBeenCalled();
  }
  const preloaded = offlineWorker(async () => { throw Error("not used"); });
  const answer = await preloaded.request(origin+"/apps",{mode:"navigate",preloadResponse:Promise.resolve(ok("preloaded"))});
  expect(await answer!.text()).toBe("preloaded");
  expect(preloaded.fetch).not.toHaveBeenCalled();
});

it("V2-T8 S4: only a failed network request gets the saved offline page", async () => {
  const caches = fakeCaches([await cacheName()]);
  caches.stores.get(await cacheName())!.set("/offline.html",ok("offline page"));
  const sw = offlineWorker(async () => { throw TypeError("Failed to fetch"); },caches);
  const answer = await sw.request(origin+"/login?code=fixture",{mode:"navigate"});
  expect(await answer!.text()).toBe("offline page");
  const preloadFailed = offlineWorker(async () => { throw TypeError("Failed to fetch"); },caches);
  expect(await (await preloadFailed.request(origin+"/apps",{mode:"navigate",preloadResponse:Promise.reject(TypeError("offline"))}))!.text()).toBe("offline page");
  // Nothing saved yet: the browser shows its own network error instead of a blank page from us.
  const empty = offlineWorker(async () => { throw TypeError("Failed to fetch"); });
  await expect(empty.request(origin+"/apps",{mode:"navigate"})).rejects.toThrow("Failed to fetch");
});

it("V2-T8: API calls, app files, index.html and other sites are left to the browser and never saved", async () => {
  const sw = offlineWorker(async () => ok());
  for (const url of [origin+"/assets/index-abc.js",origin+"/version.json",origin+"/index.html","https://fixture.supabase.co/rest/v1/apps",
    "https://fixture.supabase.co/auth/v1/token"]) {
    expect(await sw.request(url),url).toBeUndefined();
  }
  expect(await sw.request(origin+"/apps",{mode:"navigate",method:"POST"})).toBeUndefined();
  expect(sw.caches.open).not.toHaveBeenCalled();
  expect(source.match(/cache\.put\(/g)).toHaveLength(1);
  const caches = fakeCaches([await cacheName()]);
  caches.stores.get(await cacheName())!.set("/offline.css",ok("saved css"));
  const offline = offlineWorker(async () => { throw TypeError("offline"); },caches);
  expect(await (await offline.request(origin+"/offline.css"))!.text()).toBe("saved css");
});

it("V2-T8: activate deletes old offline copies only and turns on navigation preload", async () => {
  const current = await cacheName();
  const sw = offlineWorker(async () => ok(),fakeCaches([current,"ship-ping-offline-0000000000","ship-ping-push-device","another-cache"]));
  await sw.lifecycle("activate");
  expect([...sw.caches.stores.keys()].sort()).toEqual(["another-cache",current]);
  expect(sw.enable).toHaveBeenCalledOnce();
});
