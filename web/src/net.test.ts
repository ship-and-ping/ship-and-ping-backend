// T149 예외 처리: 요청 시간 제한, 실패 종류별 안내 문장, Worker 응답이 JSON이 아닐 때.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { gateway } from "./data";
import { failureKind, failureText, REQUEST_TIMEOUT_MS, timedFetch } from "./net";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** 답을 영영 주지 않는 서버. signal이 끊기면 그 이유로 실패한다(브라우저 fetch와 같다). */
const silent: typeof fetch = (_input, init) => new Promise((_resolve, reject) => {
  init?.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
});

describe("timedFetch", () => {
  it("답이 없으면 20초에 끊고, 끊긴 이유를 시간 초과로 알아본다", async () => {
    vi.useFakeTimers();
    const pending = timedFetch(REQUEST_TIMEOUT_MS, silent)("https://db.invalid/rest/v1/apps");
    const settled = pending.then(() => "ok", error => error);
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS - 1);
    let done = false;
    void settled.then(() => { done = true; });
    await Promise.resolve();
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const error = await settled;
    expect(error.name).toBe("AbortError");
    expect(failureKind(error)).toBe("timeout");
  });

  it("부르는 쪽의 취소도 그대로 따르고, 그때는 시간 초과로 보지 않는다", async () => {
    const outer = new AbortController();
    const pending = timedFetch(REQUEST_TIMEOUT_MS, silent)("https://db.invalid", { signal: outer.signal });
    outer.abort(new DOMException("사용자 취소", "AbortError"));
    const error = await pending.catch(e => e);
    expect(error.message).toBe("사용자 취소");
    expect(failureKind(error)).not.toBe("timeout");
  });

  it("제때 온 답은 그대로 돌려주고 타이머를 남기지 않는다", async () => {
    vi.useFakeTimers();
    const base = vi.fn(async () => new Response("{}", { status: 200 }));
    const response = await timedFetch(1000, base)("https://db.invalid", { method: "POST" });
    expect(response.status).toBe(200);
    expect(base).toHaveBeenCalledWith("https://db.invalid", expect.objectContaining({ method: "POST", signal: expect.any(AbortSignal) }));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("Supabase 읽기가 멈추면 다시 시도로 늘어나지 않고 20초에 '시간 초과' 오류로 끝난다", async () => {
    vi.useFakeTimers();
    const base = vi.fn(silent);
    const client = createClient("https://db.invalid", "sb_publishable_fixture", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: timedFetch(REQUEST_TIMEOUT_MS, base) },
    });
    // 쿼리 빌더는 then을 부를 때 요청을 보낸다.
    const pending = client.from("apps").select("id").then(result => result);
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    const result = await pending;
    expect(result.status).toBe(0);
    expect(base).toHaveBeenCalledTimes(1);
    expect(failureText(result.error)).toBe("서버가 20초 넘게 답하지 않았어요. 잠시 뒤 다시 시도해 주세요.");
  });
});

describe("failureKind", () => {
  it.each([
    [{ status: 401 }, "session"],
    [{ code: "PGRST301", message: "JWT expired" }, "session"],
    [{ code: "PGRST303" }, "session"],
    [{ status: 403 }, "forbidden"],
    [{ code: "42501", message: "permission denied for table apps" }, "forbidden"],
    [{ code: "42501", message: "app access denied", status: 403 }, "forbidden"],
    // 우리 DB 함수는 '없거나 내 것이 아님'에도 42501을 쓴다(dismiss_incident 등). 권한이 아니라 없음으로 안내한다.
    [{ code: "42501", message: "incident unavailable", status: 403 }, "missing"],
    [{ code: "42501", message: "incident access denied", status: 403 }, "missing"],
    [{ code: "42501", message: "app access denied", status: 403 }, "forbidden"],
    [{ code: "42501", message: "app unavailable" }, "missing"],
    [{ code: "PGRST116", status: 406 }, "missing"],
    [{ status: 429 }, "limited"],
    [{ status: 500 }, "server"],
    [{ status: 503 }, "server"],
    [{ code: "57014", message: "canceling statement due to statement timeout" }, "server"],
    [{ status: 0, message: "TypeError: Failed to fetch" }, "offline"],
    [new TypeError("Failed to fetch"), "offline"],
    [new Error("데이터가 없어요"), "unknown"],
    [null, "unknown"],
  ] as const)("%j → %s", (error, kind) => {
    expect(failureKind(error, true)).toBe(kind);
  });

  it("기기가 오프라인이면 어떤 오류든 연결 안내를 먼저 한다", () => {
    expect(failureKind({ status: 503 }, false)).toBe("offline");
    expect(failureText({ status: 503 }, false)).toMatch(/인터넷 연결이 끊겼/);
  });

  it("안내 문장은 무엇이 잘못됐는지와 할 일을 함께 말하고 영어 원문을 담지 않는다", () => {
    for (const error of [{ status: 401 }, { status: 403 }, { status: 429 }, { status: 502 }, { status: 0 }, { code: "PGRST116" }, {}]) {
      const text = failureText(error, true);
      expect(text).toMatch(/주세요\.$/);
      expect(text).not.toMatch(/[A-Za-z]/);
    }
  });

  it("권한 없음은 읽기·저장 어디에도 맞게 '이 작업'으로 안내한다", () => {
    const text = failureText({ code: "42501", message: "permission denied for table notification_settings" }, true);
    expect(text).toBe("이 작업을 할 권한이 없어요. 로그인한 계정을 확인해 주세요.");
    expect(text).not.toMatch(/볼 권한/);
  });

  it("다른 기기에서 지워진 문제를 숨기면 계정 대신 '찾는 내용이 없어요'로 안내한다", () => {
    expect(failureText({ code: "42501", message: "incident unavailable", status: 403 }, true)).toMatch(/^찾는 내용이 없어요/);
  });
});

describe("실패 단서 콘솔 기록", () => {
  afterEach(() => vi.restoreAllMocks());

  it("code·status·이름·부른 곳만 남기고 메시지·details·hint는 남기지 않는다", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = Object.assign(new Error("duplicate key value (email)=(owner@example.invalid)"), {
      code: "23505", status: 409, details: "Key (email)=(owner@example.invalid) already exists.", hint: "sb_secret_fixture",
    });
    const text = failureText(error, true, "notifications.save");
    expect(text).toBe("잠시 뒤 다시 시도해 주세요. 계속되면 새로고침해 주세요.");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][1]).toEqual({ where: "notifications.save", kind: "unknown", code: "23505", status: 409, name: "Error" });
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toMatch(/owner@example|duplicate|sb_secret_/);
  });

  it("코드 자리에 긴 글이나 다른 값이 오면 남기지 않는다", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    failureText({ code: "token=abc def", status: "x", name: { secret: 1 } }, true);
    expect(warn.mock.calls[0][1]).toEqual({ where: "request", kind: "unknown", code: undefined, status: undefined, name: undefined });
  });
});

describe("gateway 실패 경로", () => {
  const session = { auth: { getSession: async () => ({ data: { session: { access_token: "fixture" } }, error: null }) } };

  it("슬랙 연결 응답이 JSON이 아니어도(앞단 502 HTML) 영어 구문 오류 대신 한국어 안내를 던진다", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>Bad gateway</html>", { status: 502 })));
    const api = gateway(session as unknown as SupabaseClient);
    const error = await api.slack("install", "https://worker.invalid", { app: "a" }).catch(e => e);
    expect(error.message).toBe("서버에 일시적인 문제가 있어요. 잠시 뒤 다시 시도해 주세요.");
    expect(error.status).toBe(502);
  });

  it("슬랙 연결이 Worker의 한국어 이유로 실패하면 그 문장을 그대로 보인다", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "연결 시간이 지났어요. 다시 시작해 주세요." }, { status: 403 })));
    const api = gateway(session as unknown as SupabaseClient);
    await expect(api.slack("callback", "https://worker.invalid", {})).rejects.toThrow("연결 시간이 지났어요. 다시 시작해 주세요.");
  });

  it("슬랙 연결 요청이 네트워크에서 끊기면 연결 안내를 던진다", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    const api = gateway(session as unknown as SupabaseClient);
    await expect(api.slack("install", "https://worker.invalid", {})).rejects.toThrow(/연결을 확인한 뒤/);
  });

  it("DB 읽기 실패에 응답 상태를 붙여 세션 만료를 알아볼 수 있다", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ code: "PGRST303", message: "JWT expired" }, { status: 401 })));
    const client = createClient("https://db.invalid", "sb_publishable_fixture", { auth: { persistSession: false, autoRefreshToken: false } });
    const error = await gateway(client).settings("app").catch(e => e);
    expect(error.status).toBe(401);
    expect(failureKind(error, true)).toBe("session");
  });

  it("행이 없을 때(.single) 상태를 붙여 '찾는 내용이 없어요'로 안내한다", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned" }, { status: 406 })));
    const client = createClient("https://db.invalid", "sb_publishable_fixture", { auth: { persistSession: false, autoRefreshToken: false } });
    const error = await gateway(client).editApp("app", "이름", "").catch(e => e);
    expect(failureText(error, true)).toMatch(/^찾는 내용이 없어요/);
  });
});
