// Two DNS queries and one HTTPS GET per row, plus claim and finish RPCs.
const batchSize = 12;
class RestrictedAddress extends Error {}

export function checkUrl(value) {
  const url = new URL(value);
  if (!/^https:\/\/[a-z0-9.-]+(?::443)?(?:\/[a-z0-9/_~.-]*)?$/i.test(value) ||
      url.protocol !== "https:" || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,63}$/i.test(url.hostname) ||
      /\.(?:local|internal|localhost|test|invalid|onion|arpa)$/.test(url.hostname)) throw new RestrictedAddress("Unsupported address");
  return url;
}

export function publicAddress(value) {
  if (value.includes(":")) {
    // Accept global unicast only. Exclude transition and special-use ranges.
    try {
      const ip = new URL("https://[" + value + "]").hostname.slice(1,-1);
      const [prefix, subnet] = ip.split(":");
      if (prefix === "2001" && (parseInt(subnet || "0",16) < 0x200 || subnet === "db8")) return false;
      return /^[23][a-f0-9]{3}:/.test(ip) &&
        !/^(?:2002:|3fff:)/.test(ip);
    } catch { return false; }
  }
  const parts = value.split(".");
  if (parts.length !== 4 || parts.some(x => !/^\d{1,3}$/.test(x) || Number(x)>255)) return false;
  const [a,b,c] = parts.map(Number);
  return !(a===0 || a===10 || a===127 || a>=224 || a===100 && b>=64 && b<=127 ||
    a===169 && b===254 || a===172 && b>=16 && b<=31 || a===192 && (b===168 || b===0 && (c===0 || c===2) || b===88 && c===99) ||
    a===198 && (b===18 || b===19 || b===51 && c===100) || a===203 && b===0 && c===113);
}

async function checkDns(host, send, signal) {
  let addresses = 0;
  for (const type of ["A","AAAA"]) {
    const response = await send("https://cloudflare-dns.com/dns-query?name="+host+"&type="+type,
      {headers:{accept:"application/dns-json"},redirect:"error",signal});
    if (!response.ok) throw Error("DNS unavailable");
    const records = await response.json();
    if (records.Status !== 0 || records.TC) throw Error("Incomplete DNS response");
    for (const answer of records.Answer ?? []) {
      if (answer.type === 5) continue;
      if (![1,28].includes(answer.type)) throw Error("Unexpected DNS record");
      if (!publicAddress(answer.data)) throw new RestrictedAddress("Restricted address");
      addresses++;
    }
  }
  if (!addresses) throw Error("No public address");
}

async function readPrefix(response, proof) {
  if (!response.body) return "";
  const reader = response.body.getReader({mode:"byob"});
  const decoder = new TextDecoder();
  let remaining = 4096;
  let text = "";
  try {
    while (remaining) {
      const {done,value} = await reader.read(new Uint8Array(remaining));
      if (done) return text + (proof ? decoder.decode() : "");
      remaining -= value.byteLength;
      if (proof) text += decoder.decode(value,{stream:true});
    }
    // Oversized ownership documents cannot prove control.
    return "";
  } finally { await reader.cancel(); }
}

export async function runProbe(row, send = fetch) {
  const ticket = {id:row.id,lease:row.lease};
  const controller = new AbortController();
  let timer = setTimeout(() => controller.abort(),3000);
  let started = Date.now();
  let phase = "dns";
  let version = null;
  try {
    const url = checkUrl(row.url);
    await checkDns(url.hostname,send,controller.signal);
    if (!row.verified) url.pathname = "/.well-known/ship-and-ping.txt";
    const digest = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(row.token));
    const hash = Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,"0")).join("");
    started = Date.now();
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(),row.timeout_ms);
    phase = "connect";
    const response = await send(url,{method:"GET",headers:{"User-Agent":"ShipAndPing/"+hash},
      credentials:"omit",redirect:"manual",cache:"no-store",signal:controller.signal});
    const header = response.headers.get("X-App-Version");
    if (header && /^[A-Za-z0-9._+-]{1,64}$/.test(header)) version = header;
    const body = await readPrefix(response,!row.verified);
    const ms = Date.now()-started;
    if (!row.verified) return {...ticket,result:response.ok && body.split(/\r?\n/).some(line => line.trim()===row.token) ? "verified" : "pending"};
    const result = controller.signal.aborted || ms>=row.timeout_ms ? "timeout" : response.ok ? "success" : "failure";
    return {...ticket,result,ms,version,error_kind:result==="failure" ? "http" : result==="timeout" ? "timeout" : null};
  } catch (error) {
    if (!row.verified) return {...ticket,result:"pending"};
    if (error instanceof RestrictedAddress) return {...ticket,result:"skipped"};
    const detail = [error.message,error.code,error.cause?.code,error.cause?.message].join(" ");
    let kind = phase;
    if (phase==="connect") {
      if (controller.signal.aborted) kind = "timeout";
      else if (/tls|ssl|certificat|cert_|handshake/i.test(detail)) kind = "tls";
      else if (/ECONNREFUSED|connection refused/i.test(detail)) kind = "connection_refused";
    }
    return {...ticket,result:kind==="timeout" ? "timeout" : "failure",error_kind:kind,version,ms:Date.now()-started};
  } finally { clearTimeout(timer); }
}

export async function runBatch(rpc, send = fetch) {
  const jobs = (await rpc("claim_external_probes",{})).slice(0,batchSize);
  const results = [];
  for (let i=0;i<jobs.length;i+=4) {
    results.push(...await Promise.all(jobs.slice(i,i+4).map(row=>runProbe(row,send))));
  }
  if (results.length) await rpc("finish_external_probes",{results});
}

/** DB 호출 한 번의 최대 대기(T149). 응답이 멈추면 이번 회차가 끝나지 않고 잡은 확인 임대도 늦게 풀린다. */
export const RPC_TIMEOUT_MS = 10000;

export function probeRpc(env, send = fetch) {
  return async (name,args) => {
    let response;
    try {
      response = await send(new URL("/rest/v1/rpc/"+name,env.SUPABASE_URL),{
        method:"POST",redirect:"error",headers:{apikey:env.SUPABASE_SECRET_KEY,"Content-Type":"application/json"},
        body:JSON.stringify(args),signal:AbortSignal.timeout(RPC_TIMEOUT_MS)
      });
    } catch (error) {
      // 함수 이름과 오류 이름만 남긴다(키·주소 없음).
      console.error(`probe_rpc_error rpc=${name} reason=${error?.name ?? "unknown"}`);
      throw error;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      console.error(`probe_rpc_error rpc=${name} status=${response.status}`);
      throw Error("Probe RPC failed: "+response.status);
    }
    return name==="claim_external_probes" ? response.json() : undefined;
  };
}

export default {
  async scheduled(_event,env) {
    await runBatch(probeRpc(env));
  }
};
