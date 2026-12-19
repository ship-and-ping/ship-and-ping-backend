import { describe, expect, it } from "vitest";
import { buildConnectPrompt } from "./domain";
import { appStacks, stackKind, type AppStack } from "./stack-prompt";

const pub = "sp_pub_" + "a".repeat(64);
const srv = "sp_srv_" + "b".repeat(64);
const base = "https://collect.example.test";
const prompt = (stack: AppStack, key = stack === "browser" ? pub : srv) => buildConnectPrompt(key, base, stack);
// T85 이전의 하나짜리 요청문 길이(서버 키 기준). 종류별 요청문은 이보다 짧아야 한다.
const BEFORE_LENGTH = 6964;

const stackOnly: Record<string, string[]> = {
  nextjs: ["instrumentation.ts", "request.signal", "after()"],
  node: ["res.finish", "writableFinished"],
  spring: ["getCoyoteRequest().getStartTime()", "@Scheduled"],
  python: ["post_fork", "http.disconnect"],
  go: ["time.Now().Unix()", "runtime.ReadMemStats"],
};

describe("앱 종류별 연결 요청문", () => {
  it("고를 수 있는 종류와 기본값", () => {
    expect(appStacks.map(s => s.id)).toEqual(["unknown", "nextjs", "node", "spring", "python", "browser", "other"]);
    expect(appStacks[0].label).toBe("잘 모르겠어요 — AI가 판단");
    expect(buildConnectPrompt(srv, base)).toBe(prompt("unknown"));
  });

  it.each(appStacks.map(s => s.id))("%s: 공통 핵심을 앞쪽 목록에 담고 키 문구를 유지한다", stack => {
    const text = prompt(stack);
    expect([...text].length).toBeLessThan(BEFORE_LENGTH);
    const common = text.indexOf("[공통 규칙]");
    expect(common).toBeGreaterThan(0);
    for (const rule of [
      '"https://collect.example.test/v1/ingest"',
      '"https://collect.example.test/v1/feature-map"',
      "보내지 말 것",
      "65536바이트·100건",
      "aborted",
      "timeout",
      "TypeError",
      "queue_ms는 잴 수 있을 때만",
      "커밋한 뒤 빌드",
      "시작할 때마다 보내도 돼",
      "User-Agent를 ship-and-ping-<언어>/<버전>",
      "403이고 본문이 error code: 1010이면 User-Agent 문제",
      "화면에서 고친 기능 이름은 바뀌지 않아",
      "SHIP_AND_PING_KEY",
      ".gitignore",
      // T90: .env를 저절로 읽지 않는 언어(Python 등)에서 키를 못 읽는 일을 막는다.
      "코드나 커밋에 남지 않았는지 검색",
      "멈추고 나에게 물어봐",
      "쉽앤핑 수집 주소(INGEST_URL)는 예외",
      "app_version에는 배포한 git 커밋 짧은 해시(없으면 배포 버전 번호)를 넣고, 서버 시작 시각이나 무작위 값은 쓰지 마세요",
    ]) expect(text).toContain(rule);
    // T90 수정1: dotenv 안내는 서버 키 요청문에만 넣고, 배포 예시에는 서버·브라우저 쪽을 함께 둔다.
    if (stack === "browser") expect(text).not.toContain("python-dotenv");
    else expect(text).toContain("서버가 .env를 읽는지 보고, 레포에 읽는 방법이 없으면 python-dotenv 같은");
    expect(text).toContain("Vercel·Cloudflare·직접 서버 등");
    expect(text.indexOf("error_kind")).toBeGreaterThan(common);
    expect(text.match(/sp_(?:pub|srv)_\w+/g)).toEqual([stack === "browser" ? pub : srv]);
  });

  it.each(Object.keys(stackOnly))("%s 설명은 그 종류에만 들어간다", stack => {
    for (const other of appStacks.map(s => s.id)) {
      const text = prompt(other);
      const own = other === stack || (stack === "go" && other === "other");
      for (const phrase of stackOnly[stack]) {
        if (own) expect(text, `${other}에 ${phrase}`).toContain(phrase);
        else expect(text, `${other}에 ${phrase}가 없어야 함`).not.toContain(phrase);
      }
    }
  });

  it("잘 모르겠어요는 판단표와 공통 규칙만 준다", () => {
    const text = prompt("unknown");
    for (const sign of ["next.config", "package.json", "pom.xml", "build.gradle", "requirements.txt", "pyproject.toml", "go.mod", "@supabase/supabase-js"])
      expect(text).toContain(sign);
    expect(text).toContain("판단한 종류를 한 줄로 먼저 알려 줘");
  });

  it("Next.js는 서버 전용 키와 시작·종료 한계를 분명히 한다", () => {
    const text = prompt("nextjs");
    expect(text).toContain("NEXT_PUBLIC_ 접두사를 붙이지 마");
    expect(text).toContain("route.ts");
    expect(text).toContain("register()");
    expect(text).toContain("SIGTERM");
    expect(text).toContain("VERCEL_GIT_COMMIT_SHA");
    expect(text).toContain("이 서버 키는 서버에서만 사용해");
  });

  it("서버가 있는 종류에는 서버 기록 계약을 그대로 넣는다", () => {
    for (const stack of ["unknown", "nextjs", "node", "spring", "python", "other"] as const) {
      const text = prompt(stack);
      for (const rule of [
        "배치당 최대 4회 재시도하고 그래도 실패하면 버려",
        "서버 표본은 측정 후 90초가 지났거나 Retry-After가 남은 시간보다 길면 재시도하지 말고 버려",
        "메모리에는 서버 표본 60개, 기록 100배치까지만 보관해. 각 상한을 넘으면 오래된 것부터 버려",
        "폐기할 때마다 버린 배치 수와 기록 건수만 집계해",
        "SSE(응답 Content-Type이 text/event-stream), WebSocket Upgrade 요청, 롱폴링으로 표시한 라우트는 이 표에서만 빼고 요청 완료 기록은 계속 보내",
        "모든 표본의 resources에 같은 값을 process_started_at으로 넣어",
        "모듈 import 시점에 정하지 마",
        "timeout_ms",
        "resources_sampled_at",
        "plan은 free/paid/unknown",
      ]) expect(text, `${stack}: ${rule}`).toContain(rule);
    }
  });

  it("브라우저만인 앱에는 서버 기록·확인 주소를 넣지 않는다", () => {
    const text = prompt("browser");
    expect(text).toContain("쓰기 전용 키");
    expect(text).toContain("keepalive");
    expect(text).toContain('platform은 "browser"');
    for (const absent of ["resources", "process_started_at", "process_mem_mb", "mem_used_pct", "/.well-known", "sp_srv_"])
      expect(text).not.toContain(absent);
  });

  // T94: 실제 Python 앱 연결 시험에서 메모리를 아예 보내지 않았다. 두 메모리 값을 꼭 보내라고 하고 언어별 측정법을 준다.
  it("서버가 있는 종류에는 앱 메모리와 서버 메모리를 꼭 보내라고 하고 그 언어의 측정법을 한 줄로 준다", () => {
    const measure = {
      nextjs: "process.memoryUsage().rss", node: "process.memoryUsage().rss",
      spring: "/proc/self/status의 VmRSS", python: "/proc/self/statm", other: "/proc/self/statm",
    } as const;
    for (const [stack, how] of Object.entries(measure) as [keyof typeof measure, string][]) {
      const text = prompt(stack);
      expect(text, stack).toContain("메모리: process_mem_mb(앱 프로세스의 지금 RSS, MB)는 누수 조사에 쓰니 매 표본에 꼭 넣고, mem_used_pct(서버 전체 %)는 잴 수 없으면 빼도 돼");
      expect(text, stack).toContain("process_mem_mb는 0 이상 MB");
      expect(text, stack).toContain(how);
    }
    // Next.js 방법은 queue_ms를 빼라고 하므로 queue_ms 측정 규칙과 부딪히지 않게 넣지 않는다.
    expect(prompt("nextjs")).not.toContain("X-Request-Start");
    for (const stack of ["unknown", "node", "spring", "python", "other"] as const) expect(prompt(stack), stack).toContain("X-Request-Start");
    // 최대 사용량(ru_maxrss)은 줄지 않고, 단위도 macOS는 바이트·리눅스는 KB라 현재 값이 아니다.
    expect(prompt("python")).toContain("ru_maxrss는 최대값이고 단위도 macOS 바이트·리눅스 KB라 쓰지 마");
    expect(prompt("unknown")).toContain("메모리: process_mem_mb");
  });

  // 수정3: /proc는 리눅스에만 있다. Mac·Windows 개발 서버에서도 표준 라이브러리만으로 RSS를 잴 수 있게 한다.
  // T107: macOS의 ps RSS는 메모리 압축 때 크게 줄어(시험 ④ 239MB → 19.3MB, 같은 프로세스) 누수 판단을 깼다.
  // macOS는 압축된 메모리까지 세는 top의 MEM(활동 모니터의 메모리)을 쓴다.
  it("macOS·Windows에서 표준 도구만 쓰는 메모리 측정법을 언어마다 준다", () => {
    for (const stack of ["unknown", "nextjs", "node", "spring", "python", "other"] as const)
      expect(prompt(stack), stack).toContain("macOS면 top -l 1 -pid <pid> -stats mem의 MEM(압축 포함)을 MB로 써(RSS는 압축 때 줄어 안 돼)");
    const run = { unknown: "셸", python: "subprocess", spring: "ProcessBuilder", other: "os/exec" } as const;
    for (const [stack, how] of Object.entries(run) as [keyof typeof run, string][])
      expect(prompt(stack), stack).toContain(`Windows면 ${how}로 tasklist /fi "PID eq <pid>" /fo csv /nh`);
    // 예전 안내(리눅스가 아니면 ps RSS)는 macOS에서 잡음을 만들었으니 남기지 않는다.
    for (const stack of ["python", "spring", "other"] as const) expect(prompt(stack), stack).not.toContain("ps -o rss");
    // '잘 모르겠어요'는 언어를 모르니 리눅스 방법도 언어와 관계없이 준다.
    expect(prompt("unknown")).toContain("리눅스면 /proc/self/statm 두 번째 값×페이지 크기/2**20");
    expect(prompt("unknown")).toContain("최대값(ru_maxrss)·힙 사용량은 쓰지 마");
    // 브라우저만인 앱에는 서버 메모리 안내가 없다.
    expect(prompt("browser")).not.toContain("top -l 1");
  });

  it("서버 기록은 수집 서버가 실제로 받는 조건을 알려 준다", () => {
    // worker prepare_ingest와 DB ingest_batch는 서버 키·platform server·객체 resources가 아니면 묶음 전체를 400으로 거절한다.
    for (const stack of ["unknown", "spring", "python"] as const)
      expect(prompt(stack)).toContain('resources는 서버 키로 platform: "server"인 묶음에서만 받아. 공개 키로 보내거나 platform이 다르거나 resources가 객체가 아니면 묶음 전체가 400 invalid batch로 거절돼');
    expect(prompt("python")).toContain("수집 서버는 모르는 필드를 거절하지 않고 빼고, 응답의 dropped_resource_fields에 그 이름을 알려");
    const withPublic = buildConnectPrompt(pub, base, "unknown");
    expect(withPublic).toContain("지금 키는 공개 키라서 서버 기록은 보내지 마");
    expect(prompt("unknown")).not.toContain("지금 키는 공개 키라서");
  });

  // T107: 시험 ②의 외부 호출이 날씨 API였는데 고를 kind가 없었다.
  it("서비스 kind에 날씨(weather)가 있다", () => {
    for (const stack of ["unknown", "python"] as const)
      expect(prompt(stack)).toContain("서비스 kind는 map/payment/ai/mail/storage/weather/other야");
  });

  it("DB 확인용 주소는 선택 사항이라고 분명히 한다", () => {
    for (const stack of ["nextjs", "spring", "unknown"] as const)
      expect(prompt(stack)).toContain("확인용 주소(선택)");
  });

  it("키는 앱 종류 하나로 정해지고 모를 때만 화면에서 고른다", () => {
    expect(Object.fromEntries(appStacks.map(s => [s.id, stackKind(s.id)]))).toEqual({
      unknown: undefined, nextjs: "srv", node: "srv", spring: "srv", python: "srv", browser: "pub", other: "srv",
    });
  });

  it("종류와 키가 어긋난 요청문은 만들지 않는다", () => {
    expect(() => buildConnectPrompt(srv, base, "browser")).toThrow("앱 종류와 키 종류가 맞지 않아요");
    for (const stack of ["nextjs", "node", "spring", "python", "other"] as const)
      expect(() => buildConnectPrompt(pub, base, stack), stack).toThrow("앱 종류와 키 종류가 맞지 않아요");
    expect(buildConnectPrompt(pub, base, "unknown")).toContain(pub);
    expect(buildConnectPrompt(srv, base, "unknown")).toContain(srv);
  });

  it("빌드 환경 변수 접두사를 허락하는 문장은 공개 키 요청문에만 들어간다", () => {
    const allow = "이 키는 공개 키라 빌드 환경 변수 접두사";
    expect(prompt("browser")).toContain(allow);
    for (const stack of appStacks.map(s => s.id).filter(s => s !== "browser")) {
      const text = prompt(stack);
      expect(text, stack).toContain("sp_srv_");
      expect(text, stack).not.toContain(allow);
      expect(text, stack).not.toContain("VITE_SHIP_AND_PING_KEY");
      expect(text, stack).not.toContain("붙여도 돼");
    }
    expect(buildConnectPrompt(pub, base, "unknown")).not.toContain(allow);
  });

  it("기본 화면(잘 모르겠어요 + 공개 키) 요청문도 길이 상한 안이다", () => {
    const text = buildConnectPrompt(pub, base, "unknown");
    expect([...text].length).toBeLessThan(BEFORE_LENGTH);
    expect(text).toContain("'내 앱 종류'에서 서버 언어를 골라");
    expect(text).not.toContain("'서버 있음'을 골라");
  });

  it("브라우저만은 빌드 도구가 없는 앱의 버전·공개 키 두는 곳을 알려 준다", () => {
    const text = prompt("browser");
    expect(text).toContain("빌드 도구가 없는 앱이면 배포 버전 번호(또는 커밋 해시)를 설정 파일 상수로");
    expect(text).toContain("빌드 도구가 없는 앱이면 공개 키를 설정 파일에 둬도 돼");
  });

  it("잘 모르겠어요 + 서버 키 요청문은 브라우저 전용 앱이면 멈추고 공개 키를 다시 받으라고 한다", () => {
    const stop = "브라우저 코드에서만 도는 앱이라고 판단되면 이 서버 키를 쓰지 말고 멈춰서 나에게 공개 키를 다시 받으라고 말해";
    expect(prompt("unknown")).toContain(stop);
    expect(buildConnectPrompt(pub, base, "unknown")).not.toContain(stop);
    for (const stack of ["nextjs", "node", "spring", "python", "other"] as const) expect(prompt(stack), stack).not.toContain(stop);
    expect(prompt("browser")).not.toContain(stop);
  });

  it("공개 키 요청문만 웹 주소 출처 제한을 알려 준다", () => {
    const origin = "앱 설정에서 ‘이 웹 주소에서 온 기록만 받기’를 켜면";
    expect(prompt("browser")).toContain(origin);
    expect(buildConnectPrompt(pub, base, "unknown")).toContain(origin);
    // 출처 검사는 기록 전송에만 걸린다. 앱 주소 칸은 필터가 아니다.
    expect(prompt("browser")).toContain("기능 이름·프로필 전송은 상관없어");
    expect(prompt("browser")).not.toContain("앱 주소를 등록했으면");
    for (const stack of ["unknown", "nextjs", "node", "spring", "python", "other"] as const) expect(prompt(stack), stack).not.toContain(origin);
  });

  it("판단표는 Next.js Pages Router와 src/app 구조를 다룬다", () => {
    const text = prompt("unknown");
    for (const sign of ["src/app", "pages/api"]) expect(text).toContain(sign);
    expect(prompt("nextjs")).toContain("pages/api");
  });

  it.each(["nextjs", "spring", "browser"] as const)("%s 요청문 스냅샷", stack => {
    expect(prompt(stack)).toMatchSnapshot();
  });
});
