import {afterEach,describe,expect,it} from "vitest";
import {cleanup,fireEvent,render,screen,within} from "@testing-library/react";
import {Chart} from "./Chart";
import {IncidentServerSummary} from "./ServerIncident";
import {buildConnectPrompt} from "./domain";
import {ProfileSettings} from "./ProfileSettings";
import {anyStackMemory,checkAddressRule,extraConnectPrompt,profileRules,serverInstructions,serverRecordRules,serverStackNotes} from "./server-prompt";

afterEach(cleanup);
describe("앱 서버 기록",() => {
  const base = {rows:[], days:1, now:Date.UTC(2026,10,28), baseline:null};
  it("keeps missing minutes empty and shares the selected slot",() => {
    render(<Chart {...base} resources={[{slot:1,peaks:{process_cpu_pct:0,mem_used_pct:64,process_mem_mb:512.5,gc_pause_ms:8}}]}/>);
    const panel = screen.getByRole("region",{name:"서버 상태"});
    const cpu = within(panel).getByRole("slider",{name:"프로세스 CPU"});
    fireEvent.focus(cpu);
    expect(cpu.getAttribute("aria-valuetext")).toContain("기록 없음");
    fireEvent.keyDown(cpu,{key:"ArrowRight"});
    expect(cpu.getAttribute("aria-valuetext")).toContain("0%");
    expect(within(panel).getByRole("slider",{name:"메모리 사용률"}).getAttribute("aria-valuetext")).toContain("64%");
    expect(within(panel).getByRole("slider",{name:"앱 메모리"}).getAttribute("aria-valuetext")).toContain("512.5MB");
    expect(screen.getByRole("slider",{name:"사용 건수"}).getAttribute("aria-valuenow")).toBe("2");
  });
  it("explains how to connect when the chart has no samples",() => {
    render(<Chart {...base}/>);
    expect(screen.getByText("추가 연결 요청문으로 서버 상태도 볼 수 있어요")).toBeTruthy();
  });
  it("shows the incident's measured peak and omits unmeasured fields",() => {
    render(<IncidentServerSummary context={{since:"",until:"",peaks:{steal_pct:0}}}/>);
    expect(screen.getByText("0%")).toBeTruthy();
    expect(screen.queryByText("GC 정지 시간")).toBeNull();
  });
  it("includes the same contract in both prompts and keeps the additional prompt key-free",() => {
    const key = "sp_srv_" + "a".repeat(64);
    // 연결 요청문은 고른 앱 종류의 언어 메모만, 추가 연결 요청문은 모든 언어를 담는다.
    for (const [stack, notes] of [["unknown", [{memory: anyStackMemory}]], ["spring", [serverStackNotes.spring]], ["node", [serverStackNotes.node]]] as const)
      expect(buildConnectPrompt(key,"https://example.org",stack)).toContain(
        [profileRules, checkAddressRule, serverRecordRules([...notes])].join("\n"));
    expect(extraConnectPrompt).toContain(serverInstructions);
    expect(serverInstructions).toContain("배치당 최대 4회 재시도하고 그래도 실패하면 버려");
    expect(serverInstructions).toContain("서버 표본은 측정 후 90초가 지났거나 Retry-After가 남은 시간보다 길면 재시도하지 말고 버려");
    expect(serverInstructions).toContain("메모리에는 서버 표본 60개, 기록 100배치까지만 보관해. 각 상한을 넘으면 오래된 것부터 버려");
    expect(serverInstructions).toContain("폐기할 때마다 버린 배치 수와 기록 건수만 집계해");
    expect(serverInstructions).toContain("SSE(응답 Content-Type이 text/event-stream), WebSocket Upgrade 요청, 롱폴링으로 표시한 라우트는 이 표에서만 빼고 요청 완료 기록은 계속 보내");
    expect(serverInstructions).toContain("모든 표본의 resources에 같은 값을 process_started_at으로 넣어");
    for (const start of ["Math.floor(Date.now()/1000 - process.uptime())","ManagementFactory.getRuntimeMXBean().getStartTime()/1000",
      "int(time.time())","time.Now().Unix()"]) expect(serverInstructions).toContain(start);
    // A value fixed at import time is inherited by workers forked after a preload.
    for (const fork of ["워커 프로세스가 시작될 때(fork 뒤)","모듈 import 시점에 정하지 마",
      "cluster는 primary가 아니라 각 worker 안에서 계산해","gunicorn --preload는 post_fork 훅에서 정해"])
      expect(serverInstructions).toContain(fork);
    expect(serverInstructions).not.toContain("모듈 로드 때");
    expect(extraConnectPrompt).not.toMatch(/sp_(pub|srv)_|https?:\/\//);
    expect(extraConnectPrompt).toMatchSnapshot();
  });
  // T107: 시험 ②의 날씨 API를 프로필에 '날씨'로 보이게 한다.
  it("shows service kinds in Korean, including weather",async () => {
    const access = {read: async () => ({services:[{feature:"메모 날씨",kind:"weather",name:"Open Meteo"},{feature:"결제",kind:"payment",name:"Stripe"}]}), remove: async () => {}};
    render(<ProfileSettings id="app" access={access}/>);
    expect(await screen.findByText("Open Meteo (날씨)")).toBeTruthy();
    expect(screen.getByText("Stripe (결제)")).toBeTruthy();
  });
});
