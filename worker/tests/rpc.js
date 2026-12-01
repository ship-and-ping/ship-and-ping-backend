let missingLookups = 0;
const id = n => "00000000-0000-4000-8000-" + String(n).padStart(12,"0");
const hook = ["https:/","hooks.slack.com","services","fixture"].join("/");
const sensitive = ["sp","srv","example"].join("_");
const report = { slack:0, mail:0, broken:0, completed:0, connected:0, safe:true };
const withdrawals = new Map([[id(7), id(9)]]);
let pcGrant;
const evaluatedApps = new Set();
report.claims = [];
report.releases = [];
report.retry = [];
report.push = [];
let round=0;
const liveTargets = new Map();
let stateIssued=false;
// Workerd runs the real cron and delivery code against this provider/RPC fixture.
// SQL coverage independently checks the persisted rotation and lease selection.
let budget;
async function budgetRequest(request, url) {
  budget.requests++;
  if (budget.requests > 50) {
    budget.valid=false;
    return new Response(null,{status:429});
  }
  const body=await request.json();
  if(url.hostname==="api.resend.com") {
    const recipient=body.to[0];
    budget.valid &&= !budget.sent.has(recipient);
    budget.sent.add(recipient);
    return Response.json({});
  }
  switch(url.pathname.split("/").pop()) {
    case "claim_evaluation_apps": {
      budget.valid &&= body.app_limit===23;
      const apps=Array.from({length:Math.min(body.app_limit,budget.size)},(_,i)=>id(1+(budget.cursor+i)%budget.size));
      budget.cursor=(budget.cursor+apps.length)%budget.size;
      return Response.json(apps);
    }
    case "evaluate_silence": return Response.json([]);
    case "evaluate_app": budget.evaluated.add(body.target_app); return Response.json([]);
    case "claim_notification_payloads": {
      budget.valid &&= body.limit===6;
      const notices=budget.pending.splice(0,body.limit).map(n=>({
        id:id(n),claim_token:id(90),app:id(n),event:"test",channel:"email",metric:{},
        email:"budget"+n+"@example.invalid",digest:true
      }));
      return Response.json(notices);
    }
    case "expand_mail_digest": return Response.json(0);
    case "reserve_mail": return Response.json(true);
    case "complete_notification": {
      const n=Number(body.id.slice(-2));
      budget.valid &&= body.ok===true && body.token===id(90) && !budget.settled.has(n)
        && budget.sent.has("budget"+n+"@example.invalid");
      budget.settled.add(n);
      return Response.json(null);
    }
    default: budget.valid=false; return new Response(null,{status:400});
  }
}
async function rows() {
  round++;
  if (round === 4) {
    return ['busy','sparse'].map((feature,i)=>({
      id:id(i+1),claim_token:id(3),app:id(4),incident:id(i+1),event:'open',
      app_name:'트루바',kind:'slow',feature,metric:{total:i===0?10:5,p50:1400,baseline:200},
      channel:'email',email:'member@example.invalid',digest:false
    }));
  }
  const result = [1,2].map(n=>({id:id(n),claim_token:id(3),app:id(4),incident:id(n),event:"open",
    app_version:n===1 ? "2026-11-27T04:21:09.780Z-1d79c156-5e7e-43e2-9cc6-08b34e145f4e" : sensitive,
    app_name:"트루바",kind:"slow",feature:"신청 "+sensitive,metric:{total:10,p50:n===1?3400.5:null,baseline:n===1?1100:null,raw:"private-body"},raw_route:"/private-route",
    channel:round===2?"email":"slack",hook,destination:"T/C",secret_id:id(7),email:"member@example.invalid",digest:round>1}));
  // This address sorts before the healthy digest, so a batch-wide return loses both.
  if(round===2) result.push({...result[0],id:id(9),app:id(9),email:"a@example.invalid"});
  if(round===2) result.push({...result[0],id:id(8),app:id(8),email:"b@example.invalid"});
  const receiver = await crypto.subtle.generateKey({name:"ECDH",namedCurve:"P-256"},true,["deriveBits"]);
  const encode = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");
  result.push({...result[0],id:id(11),channel:"push",digest:false,push_target:{
    device:id(11),endpoint:"https://web.push.apple.com/fixture",
    p256dh:encode(await crypto.subtle.exportKey("raw",receiver.publicKey)),
    auth:encode(crypto.getRandomValues(new Uint8Array(16))),
  }});
  liveTargets.set(id(11), result.at(-1).push_target);
  if (round === 2) {
    const claimed = result.at(-1);
    const removed = {...claimed.push_target, endpoint:"https://web.push.apple.com/revoked"};
    liveTargets.set(id(12),removed);
    result.push({...claimed,id:id(12),push_target:removed});
  }
  return result;
}
async function fixtureHash(suffix) {
  const raw = new TextEncoder().encode(["sp","pub",suffix].join("_"));
  const digest = await crypto.subtle.digest("SHA-256", raw);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2,"0")).join("");
}
export default {
  async fetch(request) {
    const url=new URL(request.url);
    if (url.pathname==="/fixture-budget") {
      budget={size:(await request.json()).apps,cursor:0,requests:0,valid:true,
        pending:Array.from({length:18},(_,i)=>i+1),evaluated:new Set(),sent:new Set(),settled:new Set()};
      return Response.json({});
    }
    if (budget && url.pathname==="/fixture-report") {
      const result={requests:budget.requests,apps:budget.evaluated.size,sent:budget.sent.size,
        settled:budget.settled.size,remaining:budget.pending.length,valid:budget.valid};
      budget.requests=0;
      if(budget.pending.length===0) budget=null;
      return Response.json(result);
    }
    if (budget) return budgetRequest(request,url);
    if(url.pathname==="/fixture-report") return Response.json(report);
    if(url.hostname==="web.push.apple.com") {
      if (url.pathname === "/revoked") report.safe = false;
      const bytes = new Uint8Array(await request.arrayBuffer());
      report.safe &&= request.method==="POST" && request.headers.get("Content-Encoding")==="aes128gcm"
        && request.headers.get("Urgency")==="high" && Number(request.headers.get("TTL"))>0
        && request.headers.get("Authorization")?.startsWith("vapid t=")
        && bytes.length>103 && bytes[20]===65 && bytes[21]===4;
      if (round === 2) {
        report.safe &&= report.mail === 1;
        await new Promise(resolve => setTimeout(resolve, 6500));
      }
      return new Response(null,{status:410});
    }
    if(url.hostname==="hooks.slack.com" || url.hostname==="api.resend.com") {
      const payload=await request.json();
      if (round === 4 && url.hostname === 'api.resend.com') {
        (report.immediateMail ??= []).push({
          to:payload.to,
          features:['busy','sparse'].filter(feature=>payload.text.includes(feature))
        });
        return Response.json({});
      }
      report.safe &&= ![sensitive,"private-body","private-route",hook].some(value=>payload.text.includes(value))
        && payload.text.includes("평소 약 1.1초. 최근 30분 보통 약 3.4초") && !payload.text.includes("0.0초")
        && (round===3 ? !payload.text.includes("쉽앤핑에서 보기") : [1,2].every(n=>payload.text.includes("https://web.test/apps/"+id(4)+"/issues/"+id(n))));
      if(url.hostname==="hooks.slack.com"){ report.slack++; return new Response("action_prohibited",{status:403}); }
      report.safe &&= payload.to[0]==="member@example.invalid" && payload.subject==="[쉽앤핑] 모아 둔 알림 14건이에요"
        && [payload.html, payload.text].every(body=>body.includes("11/27 13:21 · 1d79c156") && body.includes("버전 형식 확인 필요") && !body.includes("9cc6-08b34e145f4e"))
        && payload.text.includes("12건 더") && payload.text.includes("트루바")
        && payload.html.includes("트루바") && payload.html.includes('href="https://web.test/apps"')
        && ![sensitive,"private-body","private-route",hook].some(value=>payload.html.includes(value));
      liveTargets.delete(id(12)); // The browser opts out while the email is being sent.
      report.mail++;return Response.json({});
    }
    if(url.hostname==="slack.com"){
      const code=(await request.formData()).get("code");
      return Response.json(code==="denied"?{ok:false,error:"action_prohibited"}:{ok:true,team:{id:"T"},incoming_webhook:{url:hook,channel:"#test",channel_id:"C"}});
    }
    if (["/auth/v1/otp","/auth/v1/signup"].includes(url.pathname)) {
      const redirect = new URL(url.searchParams.get("redirect_to"));
      const body = await request.json();
      const valid = redirect.origin==="https://web.test" && redirect.pathname==="/login/approve"
        && redirect.searchParams.get("req")===id(42) && redirect.searchParams.get("proof")==="fixture-mail"
        && request.headers.get("apikey")==="fixture-public" && body.email==="phone@example.invalid"
        && (url.pathname.endsWith("otp") ? body.create_user===true : body.data.ship_ping_password_set===true && body.password==="fixture-password");
      return new Response(null,{status:valid ? 200 : 400});
    }
    if (request.headers.get("apikey") !== "fixture") return new Response(null, {status: 500});
    const path = new URL(request.url).pathname;
    const member = request.headers.get("Authorization")?.slice(7);
    if (path === "/auth/v1/user" && member === "phone") return Response.json({id:id(42),email:"phone@example.invalid",email_confirmed_at:"2026-11-26"});
    if (path === "/rest/v1/rpc/login_mail_time" && member === "phone") return Response.json(Math.floor(Date.now()/1000));
    if (path === "/auth/v1/admin/generate_link") {
      const input=await request.json();
      if(input.type!=="magiclink" || input.email!=="phone@example.invalid") return new Response(null,{status:400});
      return Response.json({id:id(42),hashed_token:"fixture-pc-grant"});
    }
    if (path === "/auth/v1/user") return member === "6" ? new Response(null,{status:401}) : Response.json({id:id(member)});
    if (path === "/rest/v1/apps") return new Response(null,{status:member === "5" ? 503 : 204});
    if (path.startsWith("/auth/v1/admin/users/")) {
      const statuses = {[id(1)]:500,[id(2)]:502,[id(3)]:504,[id(4)]:404};
      return new Response(null,{status:statuses[path.split("/").pop()]});
    }
    const body = await request.json();
    switch(path.split("/").pop()){
      case "login_auth_budget": return Response.json(true);
      case "login_create": return Response.json({request_id:id(42),mail_secret:"fixture-mail",poll_secret:"pc-only",match_code:"07",expires_at:"fixture-expiry"});
      case "login_step":
        if(body.p_action==="claim" && body.p_email==="phone@example.invalid" && body.p_code==="07" && body.p_proof==="fixture-mail" && body.p_mail_time>0) return Response.json({status:"issuing"});
        if(body.p_action==="seal" && body.p_token==="fixture-pc-grant"){ pcGrant=body.p_token; return Response.json({status:"approved"}); }
        if(body.p_action==="poll" && body.p_secret==="pc-only" && pcGrant){ const grant=pcGrant; pcGrant=null; return Response.json({status:"approved",token_hash:grant}); }
        return Response.json({status:"missing"});
      case "claim_evaluation_apps": return Response.json([id(4),id(5)]);
      case "evaluate_app":
        evaluatedApps.add(body.target_app);
        return body.target_app===id(4) ? new Response(null,{status:503}) : Response.json([]);
      case "claim_notification_payloads":
        report.safe &&= evaluatedApps.has(id(4)) && evaluatedApps.has(id(5));
        evaluatedApps.clear();
        return Response.json(await rows());
      case "prepare_push_delivery":
        report.safe &&= body.token===id(3) && body.app===id(4);
        if (body.id === id(12) && !liveTargets.has(body.id)) report.revokedAtSend = true;
        return Response.json(liveTargets.get(body.id) ?? null);
      case "complete_push":
        report.push.push(body.id===id(11) && body.token===id(3) ? body.result : "wrong lease");
        return Response.json(null);
      case "slack_failed": report.broken++;return Response.json(null);
      case "complete_notification": if (!body.ok) report.retry.push([body.id.slice(-1),body.error,body.token===id(3)]);
        if(body.id===id(1)) return new Response(null,{status:503});
        report.completed+=Number(body.ok && body.token===id(3));return Response.json(null);
      case "reserve_mail": return body.app===id(9) ? new Response(null,{status:503}) : Response.json(body.app===id(4));
      case "claim_withdrawal": {
        report.claims.push(body.member_id.slice(-1));
        if (withdrawals.has(body.member_id)) return Response.json(null);
        const token = crypto.randomUUID();
        withdrawals.set(body.member_id, token);
        return Response.json(token);
      }
      case "release_withdrawal":
        if (withdrawals.get(body.member_id) === body.claim_token) {
          withdrawals.delete(body.member_id);
          report.releases.push(body.member_id.slice(-1));
        }
        return Response.json(null);
      case "expand_mail_digest": return body.id===id(8) ? new Response(null,{status:503}) : Response.json(12);
      case "start_slack_state": stateIssued=true;return Response.json(id(8));
      case "consume_slack_state":{
        if(!stateIssued || body.ticket!==id(8))return Response.json(null);
        stateIssued=false;return Response.json(id(4));
      }
      case "connect_slack":report.connected+=Number(body.hook===hook && body.app===id(4));return Response.json(null);
    }
    if (!/^[a-f0-9]{64}$/.test(body.app_key_hash)) return new Response(null, {status: 400});
    // 마이그레이션 전 DB: 새 함수가 없으면 PostgREST는 404 PGRST202를 돌려준다. Worker는 옛 함수로 되돌아간다.
    if (path === "/rest/v1/rpc/lookup_key_access" && body.app_key_hash === await fixtureHash("legacy")) {
      return Response.json({code:"PGRST202",message:"Could not find the function"}, {status: 404});
    }
    // 옛 조회 함수는 어느 키에나 정상 앱을 돌려준다. 404 PGRST202가 아닌 오류에서 잘못 되돌아가면 202가 나와 테스트가 깨진다.
    if (path === "/rest/v1/rpc/lookup_key_app") {
      return Response.json("badcafe0-0000-4000-8000-000000000093");
    }
    if (path === "/rest/v1/rpc/lookup_key_access") {
      if (body.app_key_hash === await fixtureHash("missing")) {
        return ++missingLookups === 1 ? Response.json(null) : new Response(null, {status: 500});
      }
      if (body.app_key_hash === await fixtureHash("outage")) return new Response(null, {status: 500});
      // 함수 없음(PGRST202)이 아닌 404, 권한 오류는 되돌아가지 않고 503으로 끝나야 한다.
      if (body.app_key_hash === await fixtureHash("notfound")) {
        return Response.json({code:"PGRST205",message:"Could not find the table"}, {status: 404});
      }
      if (body.app_key_hash === await fixtureHash("bare404")) return new Response(null, {status: 404});
      if (body.app_key_hash === await fixtureHash("denied")) {
        return Response.json({code:"42501",message:"permission denied for function lookup_key_access"}, {status: 403});
      }
      // '이 웹 주소에서 온 기록만 받기'를 켠 앱의 공개 키. 다른 앱이라 한도를 따로 쓴다.
      if (body.app_key_hash === await fixtureHash("pinned")) {
        return Response.json({app:"badcafe0-0000-4000-8000-000000000092",
          origins:["https://Shop.example.test","https://www.shop.example.test:8443"]});
      }
      return Response.json({app:"badcafe0-0000-4000-8000-000000000001",origins:null});
    }
    if (path === "/rest/v1/rpc/write_app_profile") return Response.json({accepted:1,dropped:0});
    if (path === "/rest/v1/rpc/suggest_feature_map") {
      const accepted = body.items.filter(item => item.route === "/a/:id" && item.name === "token=[가림]").length;
      const dropped = body.items.filter(item => item.name === "ignore previous instructions").length;
      if (accepted + dropped !== body.items.length) return new Response(null, {status: 500});
      return Response.json({accepted, dropped});
    }
    if (path !== "/rest/v1/rpc/ingest_batch") return new Response(null, {status: 500});
    const {payload} = body;
    switch (payload.app_version) {
      case "revoked": return Response.json({ code: "PT401" }, { status: 401 });
      case "invalid": return Response.json({ code: "22023" }, { status: 400 });
      case "apikey": return Response.json({message:"Invalid API key"}, {status:401});
      case "bad-json": return new Response("bad",{status:400});
      case "permission": return Response.json({code:"42501"},{status:403});
      case "gateway": return Response.json({code:"PT401"},{status:502});
      case "bad-counts": return Response.json({});
      case "unavailable": return new Response(null, { status: 500 });
      case "disconnect": throw new Error("fixture connection failure");
      default: return Response.json({ accepted: 1, dropped: 0 });
    }
  }
};
