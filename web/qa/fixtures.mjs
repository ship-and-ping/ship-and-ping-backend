const at = "2026-11-25T09:00:00Z";
export const now = "2026-11-25T09:10:00Z";
export const exampleEmail = "demo@example.invalid";
const user = { id: "qa-member", email:exampleEmail, created_at:at, app_metadata:{provider:"email"}, user_metadata: { ship_ping_visited: true, ship_ping_password_set: true } };
// 캡처 스크립트 pressButton의 진단 줄(T193). Windows PowerShell 창에서 잘리지 않게 120자 안으로 줄이고,
// 덮은 요소는 태그와 class 앞 두 개만 남긴다. 덮은 요소가 없으면 covered는 null이다.
export const pressLineMax = 120;
// elementFromPoint는 탭 막대 안의 a·svg를 잡는다. 덮은 요소는 이 묶음 가운데 가장 가까운 조상으로 올려 적는다(T193 수정 1).
export const coverOwnerSelector = "nav, header, aside, dialog, [role=dialog], [role=navigation]";
export function pressFallbackLine(info, cause) {
  const head = "QA_PRESS_FALLBACK";
  if (!info || info.detached) return fit(`${head} detached ${firstLine(cause)}`);
  const by = info.covered ? [info.covered.tag, ...(info.covered.cls ?? []).slice(0,2)].join(".").slice(0,48) : "none";
  const flags = `dis${info.disabled ? 1 : 0}${info.ariaDisabled ? " aria" : ""}`;
  const box = `box ${(info.box ?? []).join(",")}`;
  const vp = `vp ${(info.viewport ?? []).join("x")} y${info.scroll?.[1] ?? "?"}`;
  // 문서 높이(sh)와 스크롤하는 요소(sc): y0일 때 문서가 더 내려가지 않는지, 다른 요소가 스크롤하는지 가린다.
  const doc = info.doc ? ` sh${info.doc.height} sc${info.doc.scroller}` : "";
  return fit(`${head} by ${by} ${flags} ${box} ${vp}${doc} ${firstLine(cause)}`);
}
function firstLine(cause) {
  return String(cause ?? "").split("\n")[0].replace(/\s+/g," ").trim();
}
function fit(line) {
  return line.length <= pressLineMax ? line.trimEnd() : line.slice(0,pressLineMax - 1) + "…";
}

export async function mockPage(page, state, member, origin) {
  if (member) await page.addInitScript(user => {
    localStorage.setItem("sb-example-auth-token", JSON.stringify({
      user, access_token: "qa-local-only", refresh_token: "qa-local-only",
      expires_at: 2100000000, token_type: "bearer",
    }));
  }, user);
  // arriving: 첫 기록을 기다리다가 돌려준 arrive()를 부른 뒤부터 첫 기록이 온 앱으로 답한다(T148 제안 P6, 대기 → 도착 전환).
  let arrived = false;
  const isWaiting = () => ["waiting","prompt","masked","rename"].includes(state) || (state === "arriving" && !arrived);
  // long: 극단값(T127 break-ui) — 공백 없는 40자 앱 이름(DB 상한), 긴 기능 이름, 다섯 자리 건수의 실패 문제.
  const long = state === "long";
  const problem = ["failure","slow","unconfirmed","resolved","silent","long"].includes(state);
  const feature = { id: "apply", name: long ? "모임 신청서 제출과 결제 확인까지 이어지는 전체 흐름" : "모임 신청", kind: "auto", method: "POST",
    route: "/events/:id", hidden: false, name_source: "confirmed", baselines: null, slow_threshold_ms: 5000 };
  const metric = long ? { total: 123456, failures: 12345, baseline: 1100, p50: 3400, unconfirmed: 3 }
    : { total: 20, failures: 6, baseline: 1100, p50: 3400, unconfirmed: 3 };
  // silent(살아 있음 신호 끊김)은 기능이 아니라 앱 전체 문제라 feature_id가 없다.
  const incident = { id: "example", feature_id: state === "silent" ? null : "apply", kind: state === "resolved" || long ? "failure" : state,
    status: state === "resolved" ? "resolved" : "open", opened_at: at, opened_version: "1.0",
    closed_at: state === "resolved" ? now : null, resolved_version: state === "resolved" ? "1.1" : null,
    metric_at_open: metric, metric_worst: metric, notifications: [] };
  const matchCode = "07";
  let loginStatus = ["expired","denied"].includes(state) ? state : "pending";
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin === origin) return route.continue();
    if (url.origin === "https://ingest.ship-and-ping.invalid" && url.pathname.startsWith("/v1/login-requests")) {
      if (url.pathname === "/v1/login-requests") {
        loginStatus = ["expired","denied"].includes(state) ? state : "pending";
        return route.fulfill({json:{request_id:"qa-request",poll_secret:"fixture-only",match_code:matchCode,expires_at:"2026-11-25T09:20:00Z"}});
      }
      if (route.request().headers()["x-poll-secret"] && route.request().method() === "GET")
        return route.fulfill({json:{status:loginStatus}});
      if (loginStatus !== "pending")
        return route.fulfill({json:{status:loginStatus === "expired" ? "expired" : "used"}});
      if (url.pathname.endsWith("/approve")) {
        const {action, match_code} = route.request().postDataJSON();
        switch (action) {
          case "approve": loginStatus = match_code === matchCode ? "approved" : "mismatch"; break;
          case "deny": loginStatus = "denied"; break;
          case "local":
            loginStatus = "used";
            return route.fulfill({json:{status:loginStatus,local_consumed:true}});
          default: throw Error("Unknown QA login action: " + action);
        }
        return route.fulfill({json:{status:loginStatus}});
      }
      return route.fulfill({json:{status:"pending",created_at:now,client_info:{browser:"Edge",place:"KR"}}});
    }
    if (url.href === "https://ingest.ship-and-ping.invalid/v1/account/delete") {
      if (state === "deleting") return;
      if (state === "failed") return route.fulfill({status:500,json:{deleted:false}});
      return route.fulfill({json:{deleted:true}});
    }
    if (url.href === "https://ingest.ship-and-ping.invalid/v1/slack/install" && state === "unconfigured")
      return route.fulfill({status:503,json:{error:"슬랙 연결이 아직 준비되지 않았어요."}});
    if (url.origin !== "https://example.supabase.co") return route.abort();
    if (state === "reauth" && url.pathname === "/auth/v1/user" && route.request().method() === "PUT")
      return route.fulfill({status:403,json:{error_code:"reauthentication_needed",message:"Reauthentication needed"}});
    if (url.pathname.startsWith("/auth/v1/")) return route.fulfill({ json: user });
    if (!url.pathname.startsWith("/rest/v1/")) return route.abort();
    if (state === "loading") return;
    if (state === "error") return route.fulfill({ status: 400, json: { message: "QA offline" } });
    const name = url.pathname.split("/").pop();
    if (name === "set_notification_email" && state === "email-saving") return;
    // AI 비서 대화창(B2): 서버(B1) 배포 전처럼 함수가 없다고 답해 기존 장면에서는 대화창이 숨는다. 대화 장면은 qa/b2-chat.mjs가 덮어쓴다.
    if (name === "chat_thread")
      return route.fulfill({ status: 404, json: { code: "PGRST202", message: "Could not find the function public.chat_thread" } });
    if (name === "issue_key") return route.fulfill({json:"sp_" + route.request().postDataJSON().kind + "_" + "0".repeat(64)});
    const single = route.request().headers().accept?.includes("vnd.pgrst.object");
    const waiting = isWaiting();
    const app = { id: "demo", name: long ? "MoimMoaBookingServiceProductionAPIv2Beta" : "모임모아", first_record_at: waiting ? null : at, created_at: at };
    const rows = {
      apps: single ? app : state === "empty" ? [] : [app],
      features: waiting || url.searchParams.get("kind") === "eq.deep" ? [] : [feature],
      app_versions: waiting ? [] : [{ version: "1.0", first_seen_at: at, last_seen_at: at }],
      incidents: problem ? [incident] : [],
      stats_5m: waiting ? [] : [{ feature_id: "apply", version: "1.0", bucket: at, total: long ? 123456 : 20,
        failures: state === "failure" ? 6 : long ? 12345 : 0, hist: long ? [0,0,0,0,111111] : [0,0,0,0,14] }],
      feature_map_suggestions: [], error_samples: [], attempts: [], app_key_list: [], demo_insights: [],
      notification_settings: { email: true, connected: false, broken: false, channel: null, push:true, subscribed:false },
      list_push_devices: [],
      // 앱 설정 AI 연결(T56). 목록에는 키 값이 오지 않고 id만 온다. 실제 키 모양이 아닌 가짜 이름표만 쓴다.
      list_ai_keys: [{ id: "qa-ai-key-label", created_at: at, expires_at: "2027-03-24T00:00:00Z", last_used_at: null }],
      server_series: waiting ? [] : [{slot:0, peaks:{process_cpu_pct:28, mem_used_pct:62, gc_pause_ms:13}}],
      incident_verification: { version: null, consecutive_successes: 0 },
      incident_server_context: {since:at, until:now, peaks:{process_cpu_pct:28}},
      incident_prompt_context: { slow_start: state === "slow" ? at : null, usual_rpm: 1, incident_rpm: 4,
        client_errors: 0, server_errors: state === "failure" ? 6 : long ? 12345 : 0 },
    };
    if (!Object.hasOwn(rows, name)) throw Error("Missing QA fixture: " + name);
    if (name === "stats_5m" && ["many","few","cluster"].includes(state)) {
      const hours = state === "few" ? [2, 9, 18] : Array.from({ length: 24 }, (_, i) => i);
      rows.stats_5m = hours.map(hour => {
        const total = state === "few" ? 1 : 8 + (hour * 7) % 17;
        const failures = state === "cluster" && hour >= 3 && hour <= 5 ? 10 - 2 * (hour - 3) : 0;
        const hist = Array(16).fill(0);
        hist[state === "few" ? 1 : (hour % 4) + 2] = total;
        return { feature_id: "apply", version: "1.0", total, failures, hist,
          bucket: new Date(Date.parse(now) - hour * 3600000 - 300000).toISOString() };
      });
    }
    return route.fulfill({ json: rows[name], headers: { "content-range": "*/" + Number(problem && state !== "resolved"),
      // 캡처 서버(127.0.0.1)와 가짜 Supabase는 출처가 달라, 노출을 허락하지 않으면 브라우저가 count를 0으로 읽는다.
      "access-control-expose-headers": "content-range" } });
  });
  return { arrive() { arrived = true; } };
}
