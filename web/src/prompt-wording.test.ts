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
