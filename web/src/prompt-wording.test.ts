import { describe, expect, it } from "vitest";
import { buildIssuePrompt, type IssueInput } from "./issue-prompt";
import type { PromptContext } from "./monitor-data";

// T89: 2026-11-30 Python·브라우저 예제 앱 시험 피드백. 요청문은 사건 종류와 앱 종류에 맞는 말만 한다.
const opened = "2026-11-30T05:20:00Z";
const context: PromptContext = { slow_start: null, usual_rpm: 2, incident_rpm: 2, server_errors: 0, client_errors: 0 };
const base: IssueInput = { feature: "할 일 열기", route: "/data/todos/{id}.json", method: "GET", opened, kind: "failure",
  related: [], errors: [], versions: ["ab12345", "bc12345"], hadPreviousVersion: true, versionFirstSeen: "2026-11-29T10:00:00Z" };
const build = (extra: Partial<IssueInput> = {}, ctx: Partial<PromptContext> = {}) =>
  buildIssuePrompt({ ...base, ...extra, context: { ...context, ...ctx } });
const request = (text: string) => text.split("\n").find(l => l.startsWith("요청: "));
const serverCheck = /top -b|vmstat|free -m|클라우드 콘솔/;
const sample = (error_kind: string) => ({ at: "2026-11-30T05:19:00Z", http_status: 0, error_kind, message: null });

describe("사건 종류에 맞는 요청 문장", () => {
  it("실패만 있는 문제는 느려짐을 묻지 않는다", () => {
    expect(request(build().text)).toBe("요청: 위 기능이 왜 실패하는지 코드를 조사해 원인을 설명하고 고쳐 줘.");
    expect(build().text).not.toMatch(/느려지/);
  });
  it("느림만 있는 문제는 실패를 묻지 않는다", () => {
    const { text } = build({ kind: "slow", p50: 900, baseline: 100 });
    expect(request(text)).toBe("요청: 위 기능이 왜 느려지는지 코드를 조사해 원인을 설명하고 고쳐 줘.");
    expect(text).not.toMatch(/실패하는지/);
  });
  it("느리면서 실패도 섞이면 둘 다 묻는다", () => {
    expect(request(build({ kind: "slow", failures: 3, total: 40 }).text))
      .toBe("요청: 위 기능이 왜 느려지고 일부 요청은 실패하는지 코드를 조사해 원인을 설명하고 고쳐 줘.");
    expect(request(build({ kind: "slow" }, { server_errors: 2 }).text)).toContain("왜 느려지고 일부 요청은 실패하는지");
  });
  it("시간 초과로 실패한 문제는 시간 초과로 실패했다고 묻는다", () => {
    expect(request(build({ errors: [sample("timeout")] }).text)).toContain("왜 시간 초과로 실패하는지");
    expect(request(build({ errors: [sample("timeout"), sample("timeout"), sample("server")] }).text)).toContain("왜 시간 초과로 실패하는지");
  });
  it("오류 예시 중 시간 초과가 절반 이하면 일반 실패로 묻고 일부 시간 초과를 덧붙인다", () => {
    const errors = [sample("timeout"), ...Array.from({ length: 4 }, () => sample("server"))];
    expect(request(build({ errors }).text)).toBe("요청: 위 기능이 왜 실패하고 일부는 시간 초과되는지 코드를 조사해 원인을 설명하고 고쳐 줘.");
    expect(request(build({ errors: [sample("timeout"), sample("server")] }).text)).toContain("왜 실패하고 일부는 시간 초과되는지");
  });
});

describe("테스트 유무를 모르는 레포", () => {
  it.each([
    ["코드 오류", { repeated_server_error: true }],
    ["설정·인증", { auth_spike: true, key_changed: true }],
    ["종류 불명", {}],
  ] as const)("%s 판단 순서는 테스트가 없을 때 직접 호출로 확인하게 한다", (_, ctx) => {
    const { text } = build({}, ctx);
    expect(text).not.toMatch(/회귀 테스트를 실행해|인증 테스트를 실행해 줘|가설 하나씩 테스트를 실행/);
    expect(text).toMatch(/테스트가 있으면 .*없으면 .*직접 (호출|보내)/);
  });
});

describe("4xx 급증", () => {
  const surge = { clientSurge: true, total: 12, failures: 11 } as const;
  it("배포 직후 시작하면 바뀐 파일·경로부터 보라고 하고 종류 불명·서버 점검을 쓰지 않는다", () => {
    const { text, diagnosis } = build({ ...surge, versionFirstSeen: "2026-11-30T05:15:00Z" });
    expect(diagnosis.type).toBe("client");
    expect(diagnosis.confidence).toBe("높음");
    expect(text).toContain("바뀐 경로·파일 문제로 보여요 · 확신: 높음");
    expect(text).toContain("판단 순서: 배포 직후 시작했으니 바뀐 파일·경로부터 봐 줘.");
    expect(text).toContain("요청: 위 기능이 왜 평소와 달리 4xx 응답을 많이 돌려주는지");
    expect(text).not.toMatch(/종류 불명|확신: 낮음/);
    expect(text).not.toMatch(serverCheck);
  });
  it("최근 배포가 없으면 그 사실을 말하고 바뀐 파일·경로와 부르는 쪽을 보게 한다", () => {
    const { text, diagnosis } = build(surge);
    expect(diagnosis.confidence).toBe("보통");
    expect(diagnosis.reasons).toContain("사건 시작 전 30분 안에 새 버전이 관측되지 않았어요.");
    expect(text).toContain("새 버전은 관측되지 않았지만 최근에 바뀐 파일·경로부터 봐 줘");
    expect(text).not.toMatch(serverCheck);
  });
  it("4xx 급증 표시가 없는 실패는 예전 판단을 그대로 쓴다", () => {
    expect(build().diagnosis.type).toBe("unknown");
  });
  // PR #131 검수: 재시도 루프·봇이 잘못된 요청을 쏟아 이 기능 요청도 3배로 늘면 비정상 트래픽 판단이 사라졌다.
  it("요청도 3배로 늘었으면 4xx 판단을 지키되 확신을 낮추고 비정상 트래픽 후보와 재시도 점검을 함께 준다", () => {
    const { text, diagnosis } = build({ ...surge, versionFirstSeen: "2026-11-30T05:15:00Z" },
      { single_feature_spike: true, client_spike: true });
    expect(diagnosis.type).toBe("client");
    expect(diagnosis.confidence).toBe("보통");
    expect(text).toContain("바뀐 경로·파일 문제로 보여요 · 확신: 보통");
    expect(text).toContain("이 기능만 분당 요청이 3배 이상 늘어 재시도 반복·봇 같은 비정상 트래픽일 수도 있어요.");
    expect(text).toContain("판단 후보: 비정상 트래픽 — 이 기능만 요청이 3배 이상 늘었어. rg -n 'retry|backoff'");
    expect(text).toContain("판단 순서: 배포 직후 시작했으니 바뀐 파일·경로부터 봐 줘.");
    expect(text).toContain("앱 로그에서 한두 출처에 몰렸는지(봇·부하 시험) 확인해.");
  });
  // T150(T89 검수 낮음): 서버 없이 브라우저에서 도는 앱에는 '앱 로그'가 없다.
  it("브라우저만 쓰는 앱의 비정상 트래픽 후보는 앱 로그 대신 브라우저 네트워크 탭과 API·호스팅 요청 기록을 보게 한다", () => {
    const { text } = build({ ...surge, versionFirstSeen: "2026-11-30T05:15:00Z" },
      { single_feature_spike: true, client_spike: true, server_connected: false });
    const line = text.split("\n").find(l => l.startsWith("판단 후보: 비정상 트래픽"));
    expect(line).toContain("브라우저 개발자 도구의 네트워크 탭에서 한 화면이 같은 요청을 되풀이하는지 확인해.");
    expect(line).toContain("API·호스팅 쪽 요청 기록에서 확인해.");
    expect(line).not.toContain("앱 로그");
    // 서버 연결 여부를 모르면(예전 기록) 앱 로그 문장을 그대로 쓴다.
    expect(build({ ...surge }, { single_feature_spike: true, client_spike: true }).text).toContain("앱 로그에서 한두 출처에 몰렸는지");
  });
  it("요청이 늘지 않은 4xx 급증에는 비정상 트래픽 후보 줄이 없다", () => {
    expect(build({ ...surge, versionFirstSeen: "2026-11-30T05:15:00Z" }).text).not.toContain("판단 후보: 비정상 트래픽");
  });
  it("근거 문장은 평소 기록 유무에 맞춘다", () => {
    expect(build({ ...surge, clientBasis: "usual" }).diagnosis.reasons[0])
      .toBe("4xx 응답 비율이 이 기능의 평소 비율보다 크게 늘어 요청의 절반 이상이 됐어요.");
    expect(build({ ...surge, clientBasis: "no_baseline" }).diagnosis.reasons[0])
      .toBe("평소 기록이 없는 기능에서 4xx 응답이 요청의 절반 이상을 차지했어요.");
    expect(build(surge).text).not.toMatch(/평소 드물던/);
  });
  it("400·422처럼 경로가 아닌 4xx는 요청 형식·검사 변경으로 보고, 404는 경로·파일로 본다", () => {
    const recent = { ...surge, versionFirstSeen: "2026-11-30T05:15:00Z" };
    const shape = build({ ...recent, clientStatus: 422 });
    expect(shape.text).toContain("바뀐 요청 형식·검사 문제로 보여요 · 확신: 높음");
    expect(shape.text).toContain("가장 많이 돌려준 상태 코드: HTTP 422.");
    expect(shape.text).toContain("판단 순서: 배포 직후 시작했으니 최근에 바뀐 요청 검사(필수 값·형식·스키마)");
    expect(shape.text).not.toMatch(/경로·파일 문제|지워지거나 이름이 바뀐 라우트/);
    expect(build({ ...surge, clientStatus: 400 }).text).toContain("판단 순서: 새 버전은 관측되지 않았지만 최근에 바뀐 요청 검사");
    const path = build({ ...recent, clientStatus: 404 });
    expect(path.text).toContain("바뀐 경로·파일 문제로 보여요 · 확신: 높음");
    expect(path.text).toContain("가장 많이 돌려준 상태 코드: HTTP 404.");
  });
});

describe("서버 없는 브라우저 앱", () => {
  it("판단이 서버 점검으로 떨어져도 top·vmstat 대신 브라우저 네트워크 탭을 보게 한다", () => {
    const { text } = build({}, { server_connected: false });
    expect(text).not.toMatch(serverCheck);
    expect(text).toContain("서버 없이 브라우저에서 도는 앱이라 서버에 접속해서 확인할 필요는 없어.");
    expect(text).toContain("네트워크 탭에서 이 기능 경로(/data/todos/{id}.json)의 실패한 요청과 배포된 파일부터 봐.");
  });
  it("서버 계측 앱은 예전처럼 서버에서 직접 확인하게 한다", () => {
    expect(build({}, { server_connected: true }).text).toContain("top -b -n1, vmstat 1 5, free -m");
  });
  it("브라우저 앱의 4xx 급증도 서버 점검 없이 바뀐 파일·경로부터 보게 한다", () => {
    const { text } = build({ clientSurge: true, versionFirstSeen: "2026-11-30T05:15:00Z" }, { server_connected: false });
    expect(text).toContain("바뀐 파일·경로부터 봐 줘");
    expect(text).not.toMatch(serverCheck);
  });
});
