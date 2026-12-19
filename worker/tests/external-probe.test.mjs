import test from "node:test";
import assert from "node:assert/strict";
import { runProbe, checkUrl, publicAddress, runBatch, probeRpc, RPC_TIMEOUT_MS } from "../src/external-probe.mjs";

// T149: DB 호출이 멈추거나 실패해도 회차가 끝나고, 무엇이 실패했는지 로그에 남는다(키·주소 없이).
test("probe RPC carries a timeout, logs only the function and status, and rejects failures", async () => {
  const env = { SUPABASE_URL: "https://db.invalid", SUPABASE_SECRET_KEY: "fixture-not-a-key" };
  const seen = [];
  const logged = [];
  const original = console.error;
  console.error = line => logged.push(String(line));
  try {
    const ok = probeRpc(env, async (_url, init) => { seen.push(init); return Response.json([{ id: "1" }]); });
    assert.deepEqual(await ok("claim_external_probes", {}), [{ id: "1" }]);
    assert.ok(seen[0].signal instanceof AbortSignal);
    assert.equal(RPC_TIMEOUT_MS, 10000);

    const down = probeRpc(env, async () => new Response("bad gateway", { status: 502 }));
    await assert.rejects(down("finish_external_probes", { results: [] }), /502/);

    const hung = probeRpc(env, async () => { throw new DOMException("timed out", "TimeoutError"); });
    await assert.rejects(hung("claim_external_probes", {}), { name: "TimeoutError" });

    assert.deepEqual(logged, [
      "probe_rpc_error rpc=finish_external_probes status=502",
      "probe_rpc_error rpc=claim_external_probes reason=TimeoutError",
    ]);
    assert.ok(logged.every(line => !line.includes("fixture-not-a-key") && !line.includes("db.invalid")));
  } finally { console.error = original; }
});

test("only public HTTPS names and standard port", () => {
  for (const url of ["http://example.org", "https://127.1", "https://[::1]", "https://169.254.169.254", "https://localhost", "https://example.org:8443", "https://x.local", "https://u:p@example.org", "https://example.org/?key=x"]) assert.throws(() => checkUrl(url));
  for (const ip of ["0.0.0.0","10.1.2.3","127.0.0.1","169.254.169.254","100.64.0.1","172.16.0.1","192.168.0.1","::1","fe80::1","fc00::1","::ffff:10.1.2.3","2002:a00::1","2001::1"]) assert.equal(publicAddress(ip),false,ip);
});
const row = { id: "1", lease: "x", url: "https://example.org/ready", token: "abc", verified: false, timeout_ms: 10000 };
function transport(requests) {
  return async (url, options) => {
    requests.push({url:String(url), options});
    if (String(url).startsWith("https://cloudflare-dns.com/")) return Response.json({Status:0,Answer:String(url).endsWith("AAAA") ? [] : [{type:1,data:"93.184.216.34"}]});
    return new Response("abc");
  };
}
test("pending claims only fetch proof; active GET sends no credentials and never follows redirects", async () => {
  const requests = [];
  await runProbe(row,transport(requests));
  assert.equal(requests.at(-1).url,"https://example.org/.well-known/ship-and-ping.txt");
  assert.ok(requests.every(r=>!r.url.endsWith("/ready")));
  await runProbe({...row,verified:true},transport(requests));
  const {url,options} = requests.at(-1);
  assert.equal(url,row.url);
  assert.equal(options.redirect,"manual");
  assert.equal(options.credentials,"omit");
  assert.deepEqual([...new Headers(options.headers).keys()],["user-agent"]);
  assert.match(new Headers(options.headers).get("user-agent"),/^ShipAndPing\/[0-9a-f]{64}$/);
});
test("private DNS answer stops before any target fetch", async () => {
  const requests = [];
  const result = await runProbe({...row,verified:true},async url=>{
    requests.push(String(url));
    return Response.json({Status:0,Answer:[{type:1,data:"10.1.2.3"}]});
  });
  assert.equal(result.result,"skipped");
  assert.ok(requests.every(url=>url.startsWith("https://cloudflare-dns.com/")));
});
test("proof must match and a target deadline becomes timeout", async () => {
  const dns = transport([]);
  const send = (url,options) => String(url).startsWith("https://cloudflare-dns.com/") ? dns(url,options) :
    Promise.resolve(new Response("wrong-token"));
  assert.equal((await runProbe(row,send)).result,"pending");
  assert.equal((await runProbe({...row,verified:true,timeout_ms:5},(url,options)=>
    String(url).startsWith("https://cloudflare-dns.com/") ? dns(url,options) :
      new Promise((_,reject)=>options.signal.addEventListener("abort",()=>reject(Error("deadline"))))
  )).result,"timeout");
});
test("DB and DNS included in invocation budget", async () => {
  const calls = [];
  let writes = 0;
  await runBatch(async name => { if(name==="claim_external_probes") return Array(60).fill(row); writes++; },transport(calls));
  assert.equal(writes,1);
  assert.ok(calls.length>0 && calls.length+2<=50);
});

test("NXDOMAIN on an owned hostname records a DNS failure", async () => {
  const result = await runProbe({...row, verified:true}, async () => Response.json({Status:3}));
  assert.equal(result.result, "failure");
  assert.equal(result.error_kind, "dns");
});

test("only the probe response supplies a deployment version", async () => {
  const dns = transport([]);
  for (const [version, expected] of [[null,null], ["aB0._+-","aB0._+-"], ["v 1",null], ["a/b",null], ["a".repeat(65),null]]) {
    const result = await runProbe({...row, verified:true}, (url, options) =>
      String(url).startsWith("https://cloudflare-dns.com/") ? dns(url, options) :
        new Response(null, {headers:version ? {"X-App-Version":version} : {}}));
    assert.equal(result.version, expected);
  }
});

test("transport failures distinguish TLS, connection refusal and opaque network errors", async () => {
  const dns = transport([]);
  for (const [code, kind] of [["CERT_HAS_EXPIRED","tls"], ["ECONNREFUSED","connection_refused"], ["UNKNOWN","connect"]]) {
    const result = await runProbe({...row,verified:true}, async (url,options) => {
      if (String(url).startsWith("https://cloudflare-dns.com/")) return dns(url,options);
      throw new TypeError("fetch failed", {cause:Object.assign(new Error(), {code})});
    });
    assert.equal(result.result,"failure");
    assert.equal(result.error_kind,kind);
  }
});
