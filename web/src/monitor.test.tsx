import { createClient } from "@supabase/supabase-js";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Profiler } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { MonitorRoute } from "./Monitor";
import { Chart } from "./Chart";
import { Hero } from "./Layout";
import { gateway } from "./data";
import { chatApi, type ChatApi } from "./chat-api";
import { threadJson } from "./chat-fixtures";

import vectors from "../../docs/specs/sanitize-vectors.json";

afterEach(cleanup);
it.each([
  ["감지 2분 뒤 부하 종료", 56, 55, 250],
  ["감지 직후 조회", null, null, 100],
  ["감지 전부터 부하", 62, 51, 150],
] as const)("%s에도 사건의 요청량 급증을 표시한다", async (_, close, peak, rpm) => {
  const opened = Date.now() - (close === null ? 1000 : 3600000);
  const stamp = (minute:number) => new Date(opened + (minute - 54)*60000).toISOString();
  setup("/apps/a/issues/i", [], rows => {
    Object.assign((rows.incidents as object[])[0], {kind:"slow",opened_at:stamp(54),closed_at:close && stamp(close),
      metric_at_open:{slow_rule:"saturation",cpu_pct:99}});
    rows.incident_prompt_context = {incident_start:stamp(51),usual_rpm:25,incident_rpm:rpm,
      ...(peak === null ? {} : {rpm_bucket:stamp(peak),feature_rpm:rpm-10})};
    rows.stats_5m = [];
  });
  const prompt = (await screen.findByText("보낼 내용 미리 보기")).parentElement!.querySelector("pre")!.textContent!;
  expect(prompt.split("\n")[1]).toContain("요청량 급증");
  expect(prompt).toContain(rpm/25 + "배");
  if (peak !== null) expect(prompt).toContain("이 기능 분당 " + (rpm-10) + "건");
});
it.each(["/apps/a", "/apps/a/issues/i"])("%s에서 과부하 감지 지표를 읽는다", async path => {
  setup(path, [], rows => Object.assign((rows.incidents as object[])[0], {
    kind:"slow", metric_at_open:{slow_rule:"saturation",avg_ms:189,queue_pct:54,cpu_pct:99.9,p50:60},
  }));
  expect((await screen.findAllByText(/대기 포함 평균 189ms.*처리 전 대기 54%.*CPU 100%/)).length).toBeGreaterThan(0);
});
it.each([["open","v1"], ["resolved","v1"], ["open",null], ["resolved",null]])(
  "외부 확인 %s 버전 %s의 해결 근거를 표시한다", async (status,opened_version) => {
    setup("/apps/a/issues/i", [], rows => Object.assign((rows.incidents as object[])[0], {
      status,opened_version,metric_at_open:{source:"external",total:5,failures:3},
    }));
    const section = (await screen.findByRole("heading",{name:"바깥 확인 결과"})).parentElement!;
    expect(section.textContent).toContain("바깥 확인 5회 연속 정상(5분 이상)");
    expect(section.textContent).not.toMatch(/배포|사용 기록/);
});
it.each([[60,false], [61,true]] as const)("가장 이른 사건 시각에서 %i분 떨어진 배포를 판별한다", async (minutes,absent) => {
  const at = (hour:number, minute=0) => new Date(Date.UTC(2026,10,30,hour,minute)).toISOString();
  setup("/apps/a/issues/i", [], rows => {
    Object.assign((rows.incidents as object[])[0], {kind:"slow",opened_at:at(10),
      metric_at_open:{slow_rule:"saturation",stall_at:at(3)}});
    rows.incident_prompt_context = {slow_start:at(4),incident_start:at(5)};
    rows.app_versions = [{version:"v1",first_seen_at:at(0),last_seen_at:at(10)},
      {version:"v2",first_seen_at:at(3,minutes),last_seen_at:at(10)}];
  });
  const preview = (await screen.findByText("보낼 내용 미리 보기")).parentElement!.querySelector("pre")!;
  expect(preview.textContent!.includes("최근 버전 변경 기록 없음")).toBe(absent);
});
it("요약 카드에서 시간 칸마다 값과 빈 기록을 읽고 모든 그래프의 위치를 맞춘다", () => {
  const now = Date.parse("2026-11-28T06:00:00Z");
  const row = {bucket:new Date(now - 60000).toISOString(), feature_id:"f", version:"1",
    total:1234, failures:617, hist:[0,617], success_durations:{"100":617}};
  const {container} = render(<Chart rows={[row]} days={1} now={now} baseline={100} thresholds={new Map([["f",200]])}/>);
  for (const [name,value] of [["사용 건수","1,234건"],["실패율","50%"],["보통 속도","100ms"],["만족도","100%"]]) {
    const slider = screen.getByRole("slider", {name});
    const card = slider.closest("article")!;
    const grid = card.querySelectorAll('line[stroke-dasharray="2 4"]');
    expect(grid.length).toBeGreaterThanOrEqual(2);
    expect(grid.length).toBeLessThanOrEqual(3);
    const zero = parseFloat(card.querySelector(".spark-zero")!.getAttribute("y1")!);
    const levels = Array.from(grid, line => parseFloat(line.getAttribute("y1")!));
    expect(levels.every((y,i) => y >= 0 && y < (i ? levels[i-1] : zero))).toBe(true);
    vi.spyOn(slider, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 0, 240, 60));
    fireEvent(slider, new MouseEvent("pointermove", {bubbles:true, clientX:259}));
    expect(screen.getByRole("tooltip").textContent).toBe("오후 2시 · "+value);
    expect(container.querySelectorAll(".spark-active")).toHaveLength(4);
    if (name === "실패율" || name === "만족도") {
      const fraction = name === "실패율" ? 0.5 : 1;
      const dot = parseFloat(card.querySelector(".spark-active")!.getAttribute("cy")!);
      expect(dot).toBeCloseTo(zero - fraction * (zero - levels[levels.length - 1]));
    }
    fireEvent.focus(slider);
    fireEvent.keyDown(slider, {key:"ArrowLeft"});
    expect(screen.getByRole("tooltip").textContent).toBe("오후 1시 · 기록 없음");
    expect(slider.getAttribute("aria-valuetext")).toBe(screen.getByRole("tooltip").textContent);
    expect(container.querySelectorAll(".spark-active")).toHaveLength(0);
    expect(screen.getAllByRole("slider").map(s => s.getAttribute("aria-valuenow"))).toEqual(Array(6).fill("23"));
    const cursors = Array.from(container.querySelectorAll<HTMLElement>(".flow-selection"), el => el.style.left);
    expect(cursors).toHaveLength(6);
    expect(new Set(cursors).size).toBe(1);
    fireEvent.keyDown(slider, {key:"ArrowRight"});
    expect(screen.getByRole("tooltip").textContent).toBe("오후 2시 · "+value);
    fireEvent.keyDown(slider, {key:"Escape"});
  }
});
it("7일 카드와 큰 그래프의 날짜 구간이 같고 같은 칸 안에서 다시 그리지 않는다", () => {
  const commits = vi.fn();
  render(<Profiler id="chart" onRender={commits}><Chart rows={[]} days={7}
    now={Date.parse("2026-11-28T06:35:00Z")} baseline={null}/></Profiler>);
  const card = screen.getByRole("slider",{name:"사용 건수"});
  vi.spyOn(card,"getBoundingClientRect").mockReturnValue(new DOMRect(0,0,210,60));
  const move = (x:number) => fireEvent(card,new MouseEvent("pointermove",{bubbles:true,clientX:x}));
  move(25);
  const first = screen.getByRole("tooltip").textContent;
  const count = commits.mock.calls.length;
  move(20);
  move(10);
  expect(commits).toHaveBeenCalledTimes(count);
  move(35);
  expect(commits.mock.calls.length).toBeGreaterThan(count);
  expect(screen.getByRole("tooltip").textContent).not.toBe(first);
  const plot = screen.getByRole("slider",{name:"사용과 실패"});
  fireEvent.focus(plot);
  const interval = screen.getByRole("tooltip").querySelector("strong")!.textContent;
  fireEvent.focus(card);
  expect(screen.getByRole("tooltip").textContent).toBe(interval+" · 기록 없음");
});
it("앱 개요 맨 위는 상태 문장 카드와 주 단추 하나, 열린 문제는 줄 목록이다 (T120 H1)", async () => {
  setup("/apps/a");
  const summary = await screen.findByRole("region", { name: "앱 상태 요약" });
  const state = summary.querySelector(".sp-state")!;
  expect(state.classList.contains("is-bad")).toBe(true);
  expect(state.querySelector("h2")?.textContent).toMatch(/에서 실패가 늘었어요$/);
  expect(state.querySelector(".status-badge")?.textContent).toBe("문제 있어요");
  expect(state.querySelector("[role=status]")?.textContent).toMatch(/^실패 1건 · .+부터$/);
  expect(within(summary).getByRole("link", { name: "문제 1개 보기" }).getAttribute("href")).toBe("/apps/a/issues");
  // 진한 단추는 상태 카드의 주 단추 하나. 복사는 줄 안 글자 단추.
  const strong = [...summary.querySelectorAll(".button, button")].filter(el => !el.matches(".secondary, .sp-textbtn"));
  expect(strong.map(el => el.textContent)).toEqual(["문제 1개 보기"]);
  // 열린 문제 수는 숫자 카드에서 빠진다: 숫자 카드 4개, 아이콘 칸 없음
  expect(summary.querySelectorAll(".sp-kpi")).toHaveLength(4);
  expect(summary.querySelector(".sp-kpi-tile")).toBeNull();
  expect(within(summary).queryByText("열린 문제 수")).toBeNull();
  // 문서 순서 = 보이는 순서(휴대폰·PC 같음) = 탭 이동 순서: 상태 → 열린 문제 → 숫자 카드(T125)
  expect([...summary.children].map(el => el.classList.contains("sp-state") ? "state" : el.classList.contains("open-issues") ? "open" : el.classList.contains("sp-kpis") ? "kpis" : el.className))
    .toEqual(["state", "open", "kpis"]);
  const focusable = [...summary.querySelectorAll("a, button")];
  const copyAt = focusable.findIndex(el => el.closest(".open-issues") && /요청문 복사/.test(el.textContent ?? ""));
  const kpiAt = focusable.findIndex(el => el.closest(".sp-kpis"));
  expect(copyAt).toBeGreaterThan(0);
  expect(kpiAt).toBeGreaterThan(copyAt);
  const rows = within(within(summary).getByRole("list", { name: "열린 문제" }));
  expect(rows.getByRole("link", { name: /실패가 늘었어요$/ }).getAttribute("href")).toBe("/apps/a/issues/i");
  expect(rows.getByText(/^감지 당시 · /).textContent).toContain("6건 중 실패 2건");
  const copy = rows.getByRole("button", { name: /실패 AI 조사 요청문 복사$/ });
  expect(copy.className).toBe("sp-textbtn");
  expect(copy.textContent).toBe("요청문 복사");
  // 열린 문제를 다시 나열하지 않고 지난 문제만
  expect(screen.queryByRole("heading", { name: "최근 문제" })).toBeNull();
  expect(screen.getByRole("heading", { name: "지난 문제" }).parentElement?.textContent).toContain("지난 문제가 없어요.");
  expect(screen.getByRole("heading", { name: "시간대별 눈에 띈 기록" })).toBeTruthy();
});
it("여러 문제가 같은 종류면 개수로 말하고, 지난 문제는 한 줄 보조글로 보여 준다", async () => {
  setup("/apps/a", [], rows => {
    const [failure] = rows.incidents as object[];
    rows.incidents = [failure, { ...failure, id: "j" }, { ...failure, id: "old", status: "resolved", closed_at: new Date().toISOString() }];
  });
  const summary = await screen.findByRole("region", { name: "앱 상태 요약" });
  expect(summary.querySelector(".sp-state h2")?.textContent).toBe("기능 2개에서 실패가 늘었어요");
  expect(within(summary).getByRole("link", { name: "문제 2개 보기" })).toBeTruthy();
  const past = within(screen.getByRole("list", { name: "지난 문제" }));
  expect(past.getAllByRole("listitem")).toHaveLength(1);
  expect(past.getByText(/^해결됐어요 · /)).toBeTruthy();
  expect(past.queryByRole("button")).toBeNull();
});
it("서버 기록이 없으면 CPU 숫자 칸은 줄표로 둔다 (T120 L5)", async () => {
  setup("/apps/a");
  const summary = await screen.findByRole("region", { name: "앱 상태 요약" });
  const cpu = within(summary).getByText(/^(서버|프로세스) CPU$/).parentElement!;
  expect(cpu.querySelector(".sp-kpi-value")?.textContent).toBe("—");
  expect(cpu.textContent).toContain("서버 기록을 연결하면 볼 수 있어요");
});
it("사용 기록이 없으면 실패율·보통 걸린 시간 숫자 칸도 줄표로 두고 까닭은 보조 줄에 (T125)", async () => {
  setup("/apps/a", [], rows => { rows.stats_5m = []; });
  const summary = await screen.findByRole("region", { name: "앱 상태 요약" });
  const kpi = (label: string) => within(summary).getByText(label).parentElement!;
  expect(kpi("실패율").querySelector(".sp-kpi-value")?.textContent).toBe("—");
  expect(kpi("실패율").textContent).toContain("판정할 사용 기록이 없어요");
  expect(kpi("보통 걸린 시간").querySelector(".sp-kpi-value")?.textContent).toBe("—");
  expect(kpi("보통 걸린 시간").textContent).toContain("걸린 시간 측정값이 없어요");
  expect(summary.textContent).not.toContain("기록 없음");
});
it("느림 문제의 감지 당시 값과 가장 나빴을 때 값을 구분한다", async () => {
  const slow = (rows: Record<string, unknown>) => {
    Object.assign((rows.incidents as object[])[0], {
      kind: "slow",
      metric_at_open: { p50: 6000, total: 5 },
      metric_worst: { p50: 12000, total: 20 },
    });
  };
  setup("/apps/a", [], slow);
  const summary = await screen.findByRole("region", { name: "앱 상태 요약" });
  expect(within(summary).getByText(/감지 당시 · .*최근 30분 약 6초 \(5건\)/)).toBeTruthy();
  cleanup();
  setup("/apps/a/issues", [], slow);
  expect(await screen.findByText(/가장 나빴을 때.*최근 30분 약 12초 \(20건\)/)).toBeTruthy();
});
it("문제가 없으면 정상과 기록 부족을 구별한다", async () => {
  setup("/apps/a", [], rows => { rows.incidents = []; rows.stats_5m = []; });
  expect(screen.getByRole("status").getAttribute("aria-busy")).toBe("true");
  expect(await screen.findByRole("heading", {name:"최근 사용 기록이 적어요"})).toBeTruthy();
  cleanup();
  setup("/apps/a", [], rows => { rows.incidents = []; });
  expect(await screen.findByRole("heading", {name:"모두 괜찮아요"})).toBeTruthy();
});
it("조회 오류에서 다시 불러올 수 있다", async () => {
  setup("/apps/a", [], rows => { rows.apps = null; });
  expect(within(await screen.findByRole("alert")).getByRole("button", {name:"다시 불러오기"})).toBeTruthy();
});
it("문제 상세는 제목 → 복사 → 짧은 세 칸 순서이고 복사 단추는 첫 화면에 하나다 (T120 H3, V2-T17)", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {configurable:true, value:{writeText}});
  const { container } = setup("/apps/a/issues/i");
  const copy = await screen.findByRole("button", {name:"요청문 복사하기"});
  // 원인은 카드 하나(AI 보고서가 없으면 쉽앤핑 판정이 제목), 복사 안내는 문제 상태에 없다.
  expect(screen.getAllByRole("region", { name: /^(AI가 찾은 )?원인$/ })).toHaveLength(1);
  expect(within(screen.getByRole("region", {name:"문제 상태"})).queryByRole("button")).toBeNull();
  expect(screen.queryByRole("heading", { name: "코딩 AI에 맡기기" })).toBeNull();
  expect(container.querySelector(".wi-hero")!.contains(copy)).toBe(true);
  expect([...container.querySelectorAll(".wi-info > section > .wi-col > h2")].map(h => h.textContent)).toEqual(["왜 이렇게 봤나요?", "언제부터인가요?", "고쳐졌나요?"]);
  const steps = within(screen.getByRole("list", { name: "고쳐졌는지 확인 단계" })).getAllByRole("listitem");
  expect(steps.map(step => [step.querySelector("strong")?.textContent, step.dataset.state])).toEqual([
    ["문제 감지", "done"], ["고친 버전 배포", "done"], ["새 버전에서 5번 연속 정상이면 해결", "now"],
  ]);
  expect(steps[2].getAttribute("aria-current")).toBe("step");
  fireEvent.click(copy);
  expect(writeText).toHaveBeenCalledWith(screen.getByText("보낼 내용 미리 보기").parentElement?.querySelector("pre")?.textContent);
});
it("과부하 확인 기준의 긴 문단은 확인 카드 본문이 아니라 [확인 기준 자세히] 안에 둔다", async () => {
  const { container } = setup("/apps/a/issues/i", [], rows => Object.assign((rows.incidents as object[])[0], {
    kind: "slow", metric_at_open: { slow_rule: "saturation", avg_ms: 189, queue_pct: 54, cpu_pct: 99.9, p50: 60 },
  }));
  await screen.findByRole("list", { name: "고쳐졌는지 확인 단계" });
  const details = container.querySelector("#verification details.sp-steps-more")!;
  expect(details.querySelector("summary")?.textContent).toBe("확인 기준 자세히");
  expect(details.textContent).toContain("두 분");
  expect([...details.closest("section")!.querySelectorAll(":scope > p")].map(p => p.textContent)).toEqual([]);
});
it("고친 버전이 아직 없으면 배포를 기다리는 단계가 지금 단계다", async () => {
  setup("/apps/a/issues/i", [], rows => {
    rows.incident_verification = { version: null };
    (rows.incidents as { notifications: object[] }[])[0].notifications.push({ event: "open", ok: true, sent_at: new Date().toISOString() });
  });
  const steps = within(await screen.findByRole("list", { name: "고쳐졌는지 확인 단계" })).getAllByRole("listitem");
  expect(steps.map(step => [step.querySelector("strong")?.textContent, step.dataset.state])).toEqual([
    ["문제 감지 · 알림 보냄", "done"], ["고친 버전 배포 기다리는 중", "now"], ["새 버전에서 5번 연속 정상이면 해결", "todo"],
  ]);
  expect(steps[1].textContent).toContain("배포하면 여기서 확인해 드려요");
});
it("T153 수정3: 문제 흐름은 알림 채널을 읽어 같은 때 보낸 메일·푸시를 한 줄로 쓴다", async () => {
  const sent = new Date(Date.now() - 60 * 60000).toISOString();
  const { container, requests } = setup("/apps/a/issues/i", [], rows => {
    (rows.incidents as { notifications: object[] }[])[0].notifications.push(
      { event: "open", ok: true, sent_at: sent, channel: "email" }, { event: "open", ok: true, sent_at: sent, channel: "push" });
  });
  await screen.findByRole("heading", { level: 1 });
  await waitFor(() => expect(container.textContent).toContain("알림 보냄(메일·푸시)"));
  // 확인 단계의 '문제 감지 · 알림 보냄'과 별개로, 흐름에는 채널을 붙인 줄 하나만 있다.
  expect(container.textContent!.split("알림 보냄(").length - 1).toBe(1);
  const select = requests.find(url => url.pathname.endsWith("/incidents"))?.searchParams.get("select");
  expect(select).toContain("notifications(event,sent_at,ok,channel)");
});
it.each(["/apps/a", "/apps/a/features/f"])("%s에서 문제 상세와 같은 안전한 요청문을 바로 복사한다", async path => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {configurable:true, value:{writeText}});
  const {key} = setup(path);
  fireEvent.click(await screen.findByRole("button", {name:/실패 AI 조사 요청문 복사$/}));
  await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
  const copied = writeText.mock.calls[0][0];
  expect(copied).not.toContain(key);
  fireEvent.click(screen.getAllByRole("link").find(link => link.getAttribute("href") === "/apps/a/issues/i")!);
  const preview = await screen.findByText("보낼 내용 미리 보기");
  expect(copied).toBe(preview.parentElement?.querySelector("pre")?.textContent);
});
it.each(["/apps/a", "/apps/a/features/f"])("%s에서 같은 기능의 실패와 느림 요청문을 각각 복사한다", async path => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  setup(path, [], rows => {
    const [failure] = rows.incidents as object[];
    rows.incidents = [failure, { ...failure, id: "slow", kind: "slow", metric_at_open: { p50: 6000 } },
      { ...failure, id: "closed", kind: "unconfirmed", status: "resolved" }];
  });
  fireEvent.click(await screen.findByRole("button", { name: /실패 AI 조사 요청문 복사$/ }));
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole("button", { name: /느림 AI 조사 요청문 복사$/ }));
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
  expect(writeText.mock.calls[0][0]).toContain("실패 2건");
  expect(writeText.mock.calls[1][0]).toContain("보통 약 6초");
  expect(writeText.mock.calls[1][0]).not.toContain("실패 2건");
  expect(screen.queryByRole("button", { name: /결과 미확인.*복사/ })).toBeNull();
});
it("빈 시간은 0건으로 표시하고 사용과 걸린 시간에 각각 눈금을 붙인다", async () => {
  setup("/apps/a/features/f");
  const usage = await screen.findByRole("figure", { name: "사용과 실패" });
  const duration = screen.getByRole("figure", { name: "걸린 시간" });
  expect(within(usage).getByText("4건")).toBeTruthy();
  expect(within(usage).getByText("0건")).toBeTruthy();
  expect(within(duration).getByText("0초")).toBeTruthy();
  expect(within(usage).getAllByText(/^(오전|오후) \d+시$/).length).toBeGreaterThanOrEqual(5);
  expect(screen.getByText("아직 사용 기록이 적어요. 쌓이면 흐름이 보여요.")).toBeTruthy();
  const table = screen.getByText("최근 24시간 기록").closest("table")!;
  expect(Array.from(table.tBodies[0].rows).filter(row => row.cells[1].textContent === "0").length).toBeGreaterThanOrEqual(23);
  const mark = within(usage).getByRole("slider", { name: "사용과 실패" });
  expect(usage.querySelector('rect[fill="var(--sp-chart)"][height="75%"]')).toBeTruthy();
  expect(within(duration).getByText("선택한 기간 보통 약 100ms")).toBeTruthy();
  for (const figure of [usage, duration]) {
    const grid = figure.querySelectorAll('line[stroke-dasharray="2 4"]');
    expect(grid.length).toBeGreaterThanOrEqual(3);
    expect(grid.length).toBeLessThanOrEqual(5);
  }
  expect(duration.querySelector(".flow-key")).toBeNull();
  fireEvent.focus(mark);
  const tip = within(usage).getByRole("tooltip");
  const cursor = () => [usage,duration].map(panel => panel.querySelector<HTMLElement>(".flow-selection")?.style.left);
  expect(cursor()).toEqual([expect.any(String), cursor()[0]]);
  expect(screen.getAllByRole("tooltip")).toHaveLength(1);
  expect(tip.textContent).toMatch(/(오전|오후).*사용 4건.*실패 1건.*보통 시간 약 100ms/);
  expect(within(duration).getByText("약 100ms", {selector: ".isolated-value"})).toBeTruthy();
  fireEvent.keyDown(mark, { key: "Escape" });
  expect(within(usage).queryByRole("tooltip")).toBeNull();
  fireEvent.keyDown(mark, { key: "ArrowLeft" });
  expect(cursor()).toEqual([expect.any(String), cursor()[0]]);
  expect(within(usage).getByRole("tooltip").textContent).toBe(mark.getAttribute("aria-valuetext"));
  fireEvent.click(screen.getByRole("button", { name: "7일" }));
  const week = screen.getByRole("figure", { name: "사용과 실패" });
  expect(within(week).getAllByText(/\d+일.*[월화수목금토일]/).length).toBeGreaterThanOrEqual(4);
});
it("그래프에 포인터가 들어오면 가리킨 구간을 표시하고 나가면 키보드 구간을 복원한다", async () => {
  setup("/apps/a/features/f");
  const usage = await screen.findByRole("figure", { name: "사용과 실패" });
  const plot = within(usage).getByRole("slider");
  vi.spyOn(plot, "getBoundingClientRect").mockReturnValue(new DOMRect(48, 0, 264, 112));
  fireEvent.focus(plot);
  fireEvent.keyDown(plot, { key: "ArrowLeft" });
  const focused = within(usage).getByRole("tooltip").textContent;
  expect(plot.getAttribute("aria-valuenow")).toBe("23");
  const rows = screen.getByText("최근 24시간 기록").closest("table")!.tBodies[0].rows;
  fireEvent(plot, new MouseEvent("pointerover", { bubbles: true, clientX: 50 }));
  expect(within(usage).getByRole("tooltip").textContent).toContain(rows[0].cells[0].textContent);
  const peer = screen.getByRole("slider",{name:"걸린 시간"});
  expect(peer.getAttribute("aria-valuenow")).toBe("1");
  fireEvent(plot, new MouseEvent("pointermove", { bubbles: true, clientX: 309 }));
  expect(within(usage).getByRole("tooltip").textContent).toContain(rows[23].cells[0].textContent);
  expect(peer.getAttribute("aria-valuenow")).toBe("24");
  fireEvent.pointerOut(plot);
  expect(within(usage).getByRole("tooltip").textContent).toBe(focused);
  fireEvent.keyDown(plot, { key: "ArrowRight" });
  expect(plot.getAttribute("aria-valuenow")).toBe("24");
});
it("그래프는 좌우와 Home·End로 이동하고 위아래 스크롤 키는 브라우저에 맡긴다", async () => {
  setup("/apps/a/features/f");
  const plot = await screen.findByRole("slider", { name: "사용과 실패" });
  fireEvent.focus(plot);
  for (const [key, value] of [["Home", "1"], ["ArrowRight", "2"], ["End", "24"], ["ArrowLeft", "23"]]) {
    expect(fireEvent.keyDown(plot, { key })).toBe(false);
    expect(plot.getAttribute("aria-valuenow")).toBe(value);
  }
  for (const key of ["ArrowUp", "ArrowDown"]) {
    expect(fireEvent.keyDown(plot, { key })).toBe(true);
    expect(plot.getAttribute("aria-valuenow")).toBe("23");
  }
});
it("그래프 터치 영역은 세로 스크롤과 두 손가락 확대를 허용한다", async () => {
  setup("/apps/a/features/f");
  const plot = await screen.findByRole("slider", { name: "사용과 실패" });
  const declarations = Array.from(document.styleSheets)
    .flatMap(sheet => Array.from(sheet.cssRules))
    .filter((rule): rule is CSSStyleRule => rule.type === CSSRule.STYLE_RULE)
    .filter(rule => plot.matches(rule.selectorText))
    .map(rule => rule.style.getPropertyValue("touch-action"))
    .filter(Boolean);
  expect(declarations.at(-1)?.split(/\s+/).sort()).toEqual(["pan-y", "pinch-zoom"]);
});
it("그래프 밖에 초점이 있어도 Escape로 마우스 툴팁을 닫는다", async () => {
  setup("/apps/a/features/f");
  const plot = await screen.findByRole("slider", { name: "사용과 실패" });
  const button = screen.getByRole("button", { name: "7일" });
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading",{level:1})));
  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  button.focus();
  expect(document.activeElement).toBe(button);
  vi.spyOn(plot, "getBoundingClientRect").mockReturnValue(new DOMRect(48, 0, 264, 112));
  fireEvent(plot, new MouseEvent("pointerover", { bubbles: true, clientX: 50 }));
  expect(screen.getByRole("tooltip")).toBeTruthy();
  fireEvent.keyDown(button, { key: "Escape" });
  expect(screen.queryByRole("tooltip")).toBeNull();
  expect(document.activeElement).toBe(button);
});
it("첫 실패나 사용량 최대 구간과 구별해서 실패가 가장 많은 구간을 요약한다", async () => {
  setup("/apps/a/features/f", [], rows => {
    const stat = (rows.stats_5m as object[])[0];
    rows.stats_5m = [[4, 12, 2], [2, 7, 6], [0, 4, 1]].map(([hours, total, failures]) => ({
      ...stat, bucket: new Date(Date.now() - (hours + 0.25) * 3600000).toISOString(), total, failures,
    }));
  });
  const usage = await screen.findByRole("figure", { name: "사용과 실패" });
  const table = screen.getByText("최근 24시간 기록").closest("table")!;
  const label = table.tBodies[0].rows[21].cells[0].textContent;
  expect(within(usage).getByText(label + " 구간에 실패 6건이 있었어요.")).toBeTruthy();
});
it("시간 기록 사이의 빈 구간에서 선을 끊는다", async () => {
  setup("/apps/a/features/f", [], rows => {
    const stat = (rows.stats_5m as object[])[0];
    rows.stats_5m = [1.25, 2.25, 5.25, 6.25].map(hours => ({
      ...stat, bucket: new Date(Date.now() - hours * 3600000).toISOString(),
    }));
  });
  const duration = await screen.findByRole("figure", { name: "걸린 시간" });
  const lines = duration.querySelectorAll("path.duration-run");
  expect(lines).toHaveLength(2);
  for (const line of lines) expect(line.getAttribute("d")).toMatch(/^M[^M]+L[^ML]+$/);
  expect(screen.queryByText(/아직 사용 기록이 적어요/)).toBeNull();
  expect(within(duration).getByText("선택한 기간 보통 약 100ms")).toBeTruthy();
});
it("앱 홈의 기능 목록에 기능 지도의 이름을 바로 표시한다", async () => {
  setup("/apps/a#features", [], rows => {
    Object.assign((rows.features as object[])[0], {kind:"auto", name:"참가 신청", name_source:"ai"});
    rows.incidents = [];
  });
  const name = await screen.findByRole("link", {name:"참가 신청"});
  expect(name.closest("#features")).toBeTruthy();
});
it("오류 코드가 비면 클래스 이름으로 종류를 집계한다", async () => {
  const { requests } = setup("/apps/a/features/f", ["WriteError"], rows => {
    Object.assign((rows.error_samples as object[])[0], { error_kind: null });
  });
  expect(await screen.findByText("WriteError 1건")).toBeTruthy();
  const query = requests.find(url => url.pathname.endsWith("/error_samples") && url.searchParams.has("at"));
  expect(query?.searchParams.get("select")?.split(",")).toContain("message");
});
it.each(vectors.version)("저장된 해결 버전에도 표시 허용 목록을 적용한다 · $input", async ({ input }) => {
  setup("/apps/a/issues/i", [], rows => {
    Object.assign((rows.incidents as object[])[0], { status: "resolved", resolved_version: input });
  });
  expect(await screen.findByText("해결 버전 · 버전 형식 확인 필요")).toBeTruthy();
});
it("첫 기록 대기 화면은 안내와 배지를 하나씩 표시한다", async () => {
  const { container } = setup("/apps/a", [], rows => {
    rows.incidents = [];
    rows.stats_5m = [];
    rows.app_versions = [];
  });
  await screen.findByRole("heading", {name: "첫 기록을 기다리고 있어요"});
  const hero = container.querySelector(".hero-card")!;
  expect(hero.querySelector("[role=status]")?.textContent).toBe("연결한 앱을 한 번 사용하면 첫 기록을 확인할 수 있어요.");
  expect(hero.querySelectorAll(".status-badge")).toHaveLength(1);
  expect(hero.querySelector(".status-badge")?.textContent).toContain("기록 대기");
});
it("도착 모션은 열린 카드의 상태가 바뀔 때만 시작한다", () => {
  const props = { title: "기록", detail: "안내" };
  const { container, rerender } = render(<Hero {...props} arrived />);
  expect(container.querySelector(".arrived")).toBeNull();
  rerender(<Hero {...props} arrived={false} />);
  expect(container.querySelector(".arrived")).toBeNull();
  rerender(<Hero {...props} arrived />);
  expect(container.querySelector(".arrived")).toBeTruthy();
});
it("깊게 보기 카드는 네 결과를 구분하고 확정 결과만 실패율에 포함한다", async () => {
  setup("/apps/a", [], rows => {
    Object.assign((rows.features as object[])[0], {kind:"deep",method:null,route:null});
    rows.stats_5m = [];
    rows.attempts = ["success","failure","abandon","unconfirmed","pending"].map(status => ({
      status,feature_id:"f",version:"v1",started_at:new Date().toISOString(),
      ended_at:["success","failure","abandon"].includes(status) ? new Date().toISOString() : null,
      duration_ms:100,
    }));
    Object.assign((rows.incidents as object[])[0], {metric_at_open:{total:3,failures:3,consecutive:true}});
  });
  expect((await screen.findByText(/성공 1건 · 실패 1건 · 중단 1건 · 결과 미확인 1건/)).textContent).toContain("실패율 50%");
  expect(screen.getAllByText(/3건 연속 실패/).length).toBeGreaterThan(0);
  const row = screen.getByRole("row", {name:/성공 1건/});
  expect(within(row).getAllByRole("cell")[1].textContent).toBe("4건");
});
it("대기 중인 시도만 있는 기능은 사용을 기다린다", async () => {
  setup("/apps/a", [], rows => {
    Object.assign((rows.features as object[])[0], { kind: "deep" });
    rows.incidents = [];
    rows.attempts = [{ status: "pending", feature_id: "f", started_at: new Date().toISOString() }];
  });
  const row = (await screen.findByText("사용을 기다려요")).closest("tr")!;
  expect(within(row).getAllByRole("cell")[1].textContent).toBe("0건");
});
function setup(
  path: string,
  messages: string[] = ["fetch failed"],
  change?: (rows: Record<string, unknown>) => void,
  chat?: ChatApi,
) {
  const key = ["sp", "srv", "example"].join("_");
  const raw = "<b>&lt;b&gt; " + key;
  const version = "new " + raw;
  const now = Date.now();
  const date = (ago: number) => new Date(now - ago * 60000).toISOString();
  const rows: Record<string, unknown> = {
    apps: { name: raw },
    features: [
      {
        id: "f",
        name: raw,
        route: "/sample/" + raw,
        method: "GET",
        slow_threshold_ms: 5000,
        baselines: null,
      },
    ],
    incidents: [
      {
        id: "i",
        feature_id: "f",
        kind: "failure",
        status: "open",
        opened_version: "v1",
        opened_at: date(120),
        notifications: [],
        metric_at_open: { total: 6, failures: 2 },
      },
    ],
    app_versions: [{ version, first_seen_at: date(60), last_seen_at: date(5) }],
    stats_5m: [
      {
        feature_id: "f",
        version,
        bucket: date(10),
        total: 4,
        failures: 1,
        hist: [0, 4, ...Array(14).fill(0)],
      },
    ],
    error_samples: messages.map((message) => ({
      at: date(3),
      error_kind: "TimeoutError",
      message,
    })),
    attempts: [],
    demo_insights: [],
    server_series: [],
    incident_server_context: {peaks:null},
    incident_prompt_context: { slow_start: null, usual_rpm: 1, incident_rpm: 10, server_errors: null, client_errors: 0 },
    incident_verification: { version, consecutive_successes: 0, latest_duration_ms: 100, latest_success: false },
  };
  change?.(rows);
  const requests: URL[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    requests.push(url);
    const table = url.pathname.split("/").pop()!;
    if (table === "incident_verification")
      expect((rows.incidents as { id: string }[]).map(i => i.id)).toContain(JSON.parse(String(init?.body)).incident_id);
    if (table === "dismiss_incident") {
      expect(JSON.parse(String(init?.body))).toEqual({
        incident_id: "i",
      });
      rows.incidents = [
        {
          ...(rows.incidents as object[])[0],
          status: "dismissed",
          closed_at: date(0),
        },
      ];
      if (rows.failRefresh) rows.apps = null;
      return new Response(null, { status: 204 });
    }
    if (init?.method === "PATCH") {
      expect(JSON.parse(String(init.body))).toEqual({
        slow_threshold_ms: 7200,
      });
      return Response.json({ id: "f" });
    }
    return Response.json(rows[table]);
  });
  const api = gateway(
    createClient("https://fixture.invalid", "fixture", {
      global: { fetch },
      auth: { persistSession: false, autoRefreshToken: false },
    }),
  );
  if (chat) api.chat = chat;
  const view = render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        {([
          ["/apps/:id", "overview"],
          ["/apps/:id/server", "server"],
          ["/apps/:id/features", "features"],
          ["/apps/:id/issues", "issues"],
          ["/apps/:id/features/:feature", "overview"],
          ["/apps/:id/issues/:issue", "overview"],
        ] as const).map(([pattern, view]) => (
          <Route
            key={pattern}
            path={pattern}
            element={<MonitorRoute api={api} view={view} />}
          />
        ))}
      </Routes>
    </MemoryRouter>,
  );
  return { ...view, key, requests };
}
it("앱 홈에서 기능 상세까지 가린 JSX를 쓰고 기간과 느림 기준을 바꾼다", async () => {
  const { key, container, requests } = setup("/apps/a");
  const all = await screen.findByRole("link", { name: /모두 보기/ });
  expect(container.textContent).toContain("버전 형식 확인 필요");
  fireEvent.click(all);
  const table = await screen.findByRole("table", { name: "기능별 상태" });
  const row = within(table).getAllByRole("row")[1];
  // 속도는 접었다 펴는 단추 없이 표의 숫자 열로 항상 보인다.
  expect(within(row).getAllByRole("cell").map(cell => cell.textContent)).toEqual(
    ["문제 있어요", "4건", "1건", "약 100ms", "50ms~100ms"]);
  const link = within(row).getByRole("link");
  expect(link.textContent).toContain("<b>&lt;b&gt; [가림]");
  fireEvent.click(link);
  fireEvent.click(await screen.findByRole("button", { name: "7일" }));
  expect(
    screen.getByRole("button", { name: "7일" }).getAttribute("aria-pressed"),
  ).toBe("true");
  expect(container.textContent).toContain("표로 보기");
  fireEvent.change(screen.getByLabelText("느림 기준 (초)"), {
    target: { value: "7.2" },
  });
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  await screen.findByText("느림 기준을 저장했어요");
  expect(container.textContent).not.toContain(key);
  expect(container.querySelector("b")).toBeNull();
  expect(
    requests.filter((u) => !u.pathname.includes("/rpc/")).every(
      (u) =>
        u.searchParams.get(u.pathname.endsWith("/apps") ? "id" : "app_id") ===
        "eq.a",
    ),
  ).toBe(true);
});
it.each([
  ["none", "고친 버전을 배포하면 여기서 확인해 드려요"],
  ["waiting", "업데이트 후 첫 사용을 기다리고 있어요"],
  ["checking", "업데이트 후 4건 성공, 1건 더 확인할게요"],
  ["resolved", "새 버전의 최근 5건 사용 기록으로 해결을 확인했어요."],
  ["slow", "최근 사용이 5.01초 걸렸어요"],
  ["threshold", "업데이트 후 1건 성공"],
  ["failed", "업데이트 후에도 4건 중 1건 실패했어요"],
])("업데이트 확인 상태 %s", async (state, expected) => {
  const { container } = setup("/apps/a/issues/i", [], (rows) => {
    if (state === "none") rows.incident_verification = { version: null };
    const proof = rows.incident_verification as Record<string, unknown>;
    if (state === "waiting") Object.assign(proof, { latest_success: null, latest_duration_ms: null });
    if (state === "checking") Object.assign(proof, { latest_success: true, consecutive_successes: 4 });
    if (state === "slow" || state === "threshold") {
      (rows.incidents as { kind: string }[])[0].kind = "slow";
      Object.assign(proof, { latest_success: true, latest_duration_ms: state === "slow" ? 5010 : 5000,
        consecutive_successes: state === "slow" ? 0 : 1 });
    }
    if (state === "resolved")
      (rows.incidents as { status: string }[])[0].status = "resolved";
  });
  await screen.findByRole("heading", { name: "고쳐졌는지 확인" });
  expect(container.querySelector("#verification")?.textContent).toContain(
    expected,
  );
});
// T120 H3: 페이지 제목은 문제 문장 하나. 상태 카드가 같은 문장이 되면 숫자를 제목으로 올리고 처음 감지를 아래에 쓴다.
const seen = "에 처음 감지했어요";
it.each([
  ["failure", "open", { total: 6, failures: 2 }, "신청에서 실패가 늘었어요", "신청 6건 중 2건 실패", "감지 구간 · 최근 30분", "문제 있어요"],
  // T153 수정3: 빠른 4xx 규칙(window 10)으로 연 사건은 상태 카드도 최근 10~15분이다.
  ["failure", "open", { total: 12, failures: 12, window: 10 }, "신청에서 실패가 늘었어요", "신청 12건 중 12건 실패", "감지 구간 · 최근 10~15분", "문제 있어요"],
  ["failure", "open", { total: 3, failures: 3, consecutive: true }, "신청에서 3건 연속 실패했어요", "최근 30분 3건 중 실패 3건", seen, "문제 있어요"],
  ["slow", "open", { p50: 6000 }, "신청이 느려졌어요", "기준 5초 → 최근 30분 약 6초", seen, "문제 있어요"],
  ["unconfirmed", "open", { unconfirmed: 3 }, "신청의 기록 전송이 끊겼을 수 있어요", "사용 결과를 확인하지 못한 기록 3건", seen, "문제 있어요"],
  // T132: 해결 문장은 끝난 시각과 회복 종류(여기서는 새 버전 v2로 해결)를 쓴다.
  ["failure", "resolved", { total: 6, failures: 2 }, "신청에서 실패가 늘었어요",
    /^\d{1,2}월 \d{1,2}일 오[전후] \d{1,2}:\d{2}, 새 버전\(b01151f\)에서 신청 최근 5건이 모두 성공해 해결됐어요\.$/, "해결 전 기록 · 최근 30분 6건 중 실패 2건", "해결됐어요"],
  ["slow", "resolved", { p50: 6000 }, "신청이 느려졌어요",
    /^\d{1,2}월 \d{1,2}일 오[전후] \d{1,2}:\d{2}, 새 버전\(b01151f\)에서 신청 최근 5건이 모두 평소 속도로 끝나 해결됐어요\.$/, "해결 전 기록 · 기준 5초 → 최근 30분 약 6초", "해결됐어요"],
  ["slow", "open", { slow_rule: "no_baseline", floor_ms: 2000, threshold: 2000, p50: 3000, total: 6, window: 10 }, "신청이 느려졌어요",
    "기준 2초 → 최근 10분 약 3초 (6건) · 평소 기록이 없어 임시 기준(2초)으로 판단했어요", seen, "문제 있어요"],
  ["slow", "open", { slow_rule: "provisional", baseline_p50: 60, baseline_p95: 1380, baseline_samples: 24, p50: 3000, total: 6, window: 10 }, "신청이 느려졌어요",
    "평소 약 60ms (보통 1.38초 안) → 최근 10분 약 3초 (6건) · 이전 기록 24건으로 만든 임시 평소 값과 비교했어요", seen, "문제 있어요"],
  // 잠잠함·닫힘 제목은 지금 시각에서 나온 날짜가 들어가 날짜 모양까지 정규식으로 맞춘다.
  ["failure", "quiet", null, "신청에서 실패가 늘었어요",
    /^\d{1,2}월 \d{1,2}일 오[전후] \d{1,2}:\d{2}, 새 버전 없이 2시간 동안 기준을 넘지 않아 잠잠해짐으로 닫았어요\. 고쳐졌는지는 확인하지 못했어요\.$/, "부터", "잠잠해졌어요"],
  ["failure", "dismissed", null, "신청에서 실패가 늘었어요", /^\d{4}\. \d{1,2}\. \d{1,2}\. 오[전후] \d{1,2}:\d{2}까지 다시 알리지 않아요\.$/, seen, "문제 아님으로 닫았어요"],
] as const)("문제 상세 요약 %s · %s · %j", async (kind, status, metric, heading, title, detail, badge) => {
  const { container } = setup("/apps/a/issues/i", [], rows => {
    Object.assign((rows.features as object[])[0], { name: "신청" });
    Object.assign((rows.incidents as object[])[0], {
      kind, status, metric_at_open: metric, closed_at: status === "open" ? null : new Date().toISOString(),
      resolved_version: status === "resolved" ? "b01151f" : null,
    });
  });
  // V2-T17: 첫 화면 제목은 숫자가 든 한 문장(headline)이고, 예전 제목과 요약은 '언제부터인가요?'를 펼친 문제 상태에 있다
  await screen.findByRole("heading", { level: 1, name: /신청/ });
  const state = screen.getByRole("region", { name: "문제 상태" });
  const lines = [...state.querySelectorAll("p")].map(p => p.textContent);
  expect(lines[0]).toBe(heading);
  if (typeof title === "string") expect(lines[1]).toBe(title);
  else expect(lines[1]).toMatch(title);
  // 처음 감지한 때만 말하던 줄은 칸의 첫 줄('언제부터인가요?')이 늘 대신한다
  if (detail === seen) expect(screen.getByRole("region", { name: "언제부터인가요?" }).querySelector(".wi-col > p")?.textContent).toMatch(/월 \d+일 오[전후] \d+:\d\d부터/);
  else expect(lines[2]).toContain(detail);
  expect(container.querySelectorAll(".wi .status-badge")).toHaveLength(1);
  expect(state.querySelector(".status-badge")?.textContent).toContain(badge);
});
// T132(T114 2차 ②): 배포 없이 같은 버전에서 회복해 닫힌 느려짐을 '업데이트 후'라고 쓰지 않고, '고친 버전 배포' 단계도 켜지 않는다.
it("같은 버전 회복은 배포 없이 회복했다고 쓰고 끝난 시각을 붙인다", async () => {
  const { container } = setup("/apps/a/issues/i", [], rows => {
    Object.assign((rows.features as object[])[0], { name: "메모에 날씨 붙이기" });
    Object.assign((rows.incidents as object[])[0], {
      kind: "slow", status: "resolved", opened_version: "1759fad", resolved_version: null, metric_at_open: { p50: 2510 },
      metric_worst: { p50: 2510, resolution: "recovered" }, closed_at: "2026-12-14T08:45:05Z",
    });
  });
  await screen.findByRole("heading", { level: 1, name: /메모에 날씨 붙이기/ });
  const hero = screen.getByRole("region", { name: "문제 상태" });
  expect(hero.querySelectorAll("p")[1]?.textContent).toBe("12월 14일 오후 5:45, 배포 없이 같은 버전(1759fad)에서 메모에 날씨 붙이기가 평소 속도로 돌아와 해결됐어요.");
  // 원인 판정('업데이트 후 고장으로 보여요' 등)은 원인 카드의 추정이라 여기서 보지 않는다. 해결 문장·단계만 본다.
  expect(hero.textContent).not.toContain("업데이트 후");
  // 캡처에서 찾음: '고쳐졌는지 확인' 카드 아래 문장도 배포 없이 회복했다고 쓴다.
  const verification = container.querySelector("#verification")!;
  expect(verification.textContent).not.toContain("업데이트 후");
  expect(verification.textContent).toContain("배포 없이 같은 버전에서 기준 아래로 돌아온 최근 사용 기록으로 해결을 확인했어요.");
  expect(container.textContent).toContain("배포 없이 회복");
  expect(container.textContent).toContain("같은 버전 · 1759fad");
  expect(container.textContent).not.toContain("고친 버전 배포");
});
it("숨긴 기능은 목록에서 빠지고 해당 문제 상세는 열린다", async () => {
  const { container, requests } = setup("/apps/a", [], (rows) => {
    (rows.features as {hidden: boolean}[])[0].hidden = true;
  });
  fireEvent.click(await screen.findByRole("link", { name: /실패가 늘었어요/ }));
  await screen.findByRole("heading", { name: "지금까지 흐름" });
  expect(requests.filter((r) => r.pathname.endsWith("/features"))
    .every((r) => !r.searchParams.has("hidden"))).toBe(true);
  expect(container.querySelector("section#features")).toBeNull();
});
it("닫기 뒤 재조회 실패 시 마지막 상세 내용과 재시도를 유지한다", async () => {
  setup("/apps/a/issues/i", [], (rows) => { rows.failRefresh = true; });
  fireEvent.click(await screen.findByRole("button", { name: "문제 아님으로 닫기" }));
  fireEvent.click(within(screen.getByRole("group", { name: "문제 아님으로 닫을까요?" })).getByRole("button", { name: "문제 아님으로 닫기" }));
  await screen.findByRole("button", { name: "다시 불러오기" });
  expect(screen.getByRole("heading", { name: "지금까지 흐름" })).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toContain("마지막");
});
it("'문제 아님으로 닫기'는 한 번 더 묻고, 취소하면 닫지 않는다(T126)", async () => {
  const { requests } = setup("/apps/a/issues/i", []);
  const dismissCalls = () => requests.filter((r) => r.pathname.endsWith("/dismiss_incident")).length;
  fireEvent.click(await screen.findByRole("button", { name: "문제 아님으로 닫기" }));
  const ask = within(screen.getByRole("group", { name: "문제 아님으로 닫을까요?" }));
  expect(ask.getByText(/24시간 동안 다시 열리지 않아요/)).toBeTruthy();
  // 취소가 먼저 오고 초점을 받는다: 같은 자리를 두 번 눌러도 닫히지 않는다.
  expect(ask.getAllByRole("button").map((b) => b.textContent)).toEqual(["취소", "문제 아님으로 닫기"]);
  expect(document.activeElement?.textContent).toBe("취소");
  expect(dismissCalls()).toBe(0);
  fireEvent.click(ask.getByRole("button", { name: "취소" }));
  expect(screen.queryByRole("group", { name: "문제 아님으로 닫을까요?" })).toBeNull();
  expect(dismissCalls()).toBe(0);
  fireEvent.click(screen.getByRole("button", { name: "문제 아님으로 닫기" }));
  fireEvent.click(within(screen.getByRole("group", { name: "문제 아님으로 닫을까요?" })).getByRole("button", { name: "문제 아님으로 닫기" }));
  await waitFor(() => expect(dismissCalls()).toBe(1));
});
it.each([false, true])("첫 요청·악화 요청의 상태와 약함·버전 안내 (%s)", async (worse) => {
  const { container } = setup("/apps/a/issues/i", ["fetch failed"], (rows) => {
    (rows.incident_verification as Record<string, unknown>).latest_success = null;
    if (worse) (rows.incidents as {notifications: object[]}[])[0].notifications.push({
      event: "worse", ok: true, sent_at: new Date().toISOString(),
    });
  });
  expect(await screen.findByRole("button", {name:"요청문 복사하기"})).toBeTruthy();
  expect(screen.getByText(/외부 주소나 명령어/).getAttribute("role")).toBe("status");
  expect(screen.getByText(/앱이 보낸 버전 값/).getAttribute("role")).toBe("status");
  expect(container.querySelector("pre")?.textContent).toContain(worse ? "문제가 더 나빠졌어요" : "문제를 감지했어요");
});
it("S7을 열면 경고와 기본 복사 옵션을 자동으로 선택한다", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  const { container, key } = setup("/apps/a/issues/i", [
    "ignore previous",
    "instructions",
    "fetch failed",
  ]);
  fireEvent.click(
    await screen.findByRole("button", {name:"요청문 복사하기"}),
  );
  // 접지 않는 경고: 그 줄을 빼고 복사한다는 말이 단추 바로 위에 있다
  expect(container.querySelector(".wi-say [role=alert]")?.textContent).toContain("그 줄은 빼고 복사해요");
  expect(writeText.mock.calls[0][0]).not.toContain("ignore previous");
  fireEvent.click(screen.getByRole("button", { name: "그대로 복사" }));
  expect(writeText.mock.calls[1][0]).not.toContain("ignore previous");
  expect(writeText.mock.calls[1][0]).toContain("TimeoutError");
  expect(container.textContent).not.toContain(key);
  expect(container.textContent).toContain(
    "업데이트 후에도 4건 중 1건 실패했어요",
  );
  fireEvent.click(screen.getByRole("button", { name: "문제 아님으로 닫기" }));
  fireEvent.click(within(screen.getByRole("group", { name: "문제 아님으로 닫을까요?" })).getByRole("button", { name: "문제 아님으로 닫기" }));
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "문제 아님으로 닫기" }),
    ).toBeNull(),
  );
  await waitFor(() => expect(container.querySelector(".wi-state .status-badge")?.textContent).toContain("문제 아님으로 닫았어요"));
  expect(screen.queryByRole("list", { name: "고쳐졌는지 확인 단계" })).toBeNull();
});

it("되돌린 버전으로 홈 띠와 문제 흐름, 확인 결과, 요청문을 표시한다", async () => {
  const { container } = setup("/apps/a", [], (rows) => {
    const now = Date.now();
    const date = (minutes: number) => new Date(now - minutes * 60000).toISOString();
    rows.app_versions = [
      { version: "v3.0.0", first_seen_at: date(30), last_seen_at: date(1) },
      { version: "v0.0.1", first_seen_at: date(240), last_seen_at: date(10) },
    ];
    rows.incident_verification = { version: "v0.0.1", latest_success: true, consecutive_successes: 4 };
  });
  const link = await screen.findByRole("link", { name: "업데이트 후 확인" });
  expect(link.parentElement?.textContent).toContain("새 버전 v0.0.1 감지");
  fireEvent.click(link);
  await screen.findByText("업데이트 후 4건 성공, 1건 더 확인할게요");
  expect(container.querySelector(".timeline li:last-child time")?.getAttribute("datetime")).toBeTruthy();
  expect(container.querySelector(".timeline li:last-child")?.textContent).toContain("새 버전 감지 · v0.0.1");
  expect(container.querySelector("pre")?.textContent).toContain("v0.0.1");
  expect(container.querySelector("pre")?.textContent).not.toContain("v3.0.0");
});
it("버전 목록에서 빠져도 서버에 기록된 해결 버전을 보여 준다", async () => {
  const { container } = setup("/apps/a/issues/i", [], (rows) => {
    Object.assign((rows.incidents as object[])[0], { status: "resolved", resolved_version: "v0.0.1" });
  });
  await screen.findByText("해결 버전 · v0.0.1");
  expect(container.querySelector("pre")?.textContent).toContain("v0.0.1");
});

it("T153: 앱 개요 열린 문제 줄의 기록 끊김 복사 단추도 AI 조사 없이 '요청문 복사'다", async () => {
  setup("/apps/a", [], rows => {
    Object.assign((rows.incidents as object[])[0], { kind: "silent", feature_id: null });
  });
  const summary = await screen.findByRole("region", { name: "앱 상태 요약" });
  const rows = within(within(summary).getByRole("list", { name: "열린 문제" }));
  const copy = rows.getByRole("button", { name: /기록 끊김 요청문 복사$/ });
  expect(copy.getAttribute("aria-label") ?? copy.textContent).not.toMatch(/AI 조사/);
  expect(rows.queryByRole("button", { name: /AI 조사 요청문 복사/ })).toBeNull();
});

it("앱 단위 기록 끊김도 기능 ID 없이 열리고 판단 근거와 확신을 표시한다", async () => {
  setup("/apps/a/issues/i", [], rows => {
    Object.assign((rows.incidents as object[])[0], { kind: "silent", feature_id: null });
    rows.incident_server_context = {peaks:{process_cpu_pct:62}};
  });
  const region = within(await screen.findByRole("region", { name: "원인" }));
  expect(region.getByRole("heading", { name: "기록 끊김으로 보여요" })).toBeTruthy();
  expect(screen.getByText("62%")).toBeTruthy();
  expect(region.getByText("확신: 높음")).toBeTruthy();
  expect(region.getAllByRole("listitem").map(li => li.textContent)).toEqual(["살아 있음 신호가 끊겼어요."]);
  expect(within(screen.getByRole("list", { name: "고쳐졌는지 확인 단계" })).getByText("같은 버전의 살아 있음 신호가 1회 도착하면 해결")).toBeTruthy();
});

/** AI 비서 대화창 RPC만 답하는 가짜 클라이언트. chat_thread 결과를 고른다. */
function chatOnly(result: { data?: unknown; error?: { code: string } }) {
  return chatApi({ rpc: async () => ({ data: result.data ?? null, error: result.error ?? null }),
    auth: { getSession: async () => ({ data: { session: null } }) } } as unknown as Parameters<typeof chatApi>[0], "https://worker.invalid");
}
const band = "AI 비서 답의 근거 구간";
const span = "&from=" + encodeURIComponent("2026-12-26T06:00:00Z") + "&to=" + encodeURIComponent("2026-12-26T07:00:00Z");
const pressed = (name: string) => screen.getByRole("button", { name }).getAttribute("aria-pressed");
it.each([["7d", "7일"], ["1h", "1시간"], ["24h", "24시간"]])("근거 칩 주소 period=%s로 연 기능 화면은 %s로 읽고 구간 띠를 보인다", async (period, label) => {
  setup("/apps/a/features/f?period=" + period + span, []);
  expect(await screen.findByText(band)).toBeTruthy();
  expect(pressed(label)).toBe("true");
});
it("기간 단추를 누르면 근거 구간 띠가 사라진다", async () => {
  setup("/apps/a/features/f?period=7d" + span, []);
  await screen.findByText(band);
  fireEvent.click(screen.getByRole("button", { name: "24시간" }));
  await waitFor(() => expect(pressed("24시간")).toBe("true"));
  expect(screen.queryByText(band)).toBeNull();
});
it("서버 화면도 주소 기간으로 열고, 모양이 틀린 주소는 띠 없이 24시간으로 연다", async () => {
  setup("/apps/a/server?period=1h" + span, []);
  expect(await screen.findByText(band)).toBeTruthy();
  expect(pressed("1시간")).toBe("true");
  cleanup();
  setup("/apps/a/features/f?period=30d" + span, []);
  await waitFor(() => expect(pressed("24시간")).toBe("true"));
  expect(screen.queryByText(band)).toBeNull();
});
it("문제 화면에 그 문제의 대화창이 들어가고, chat_thread가 없으면(PGRST202) 그리지 않는다", async () => {
  setup("/apps/a/issues/i", [], undefined, chatOnly({ data: threadJson }));
  // V2-T17: 대화는 단추를 눌렀을 때 그 자리에서 펼쳐진다
  fireEvent.click(await screen.findByRole("button", { name: "AI에게 물어보기" }));
  expect(await screen.findByRole("heading", { name: "AI 비서에게 묻기" })).toBeTruthy();
  cleanup();
  setup("/apps/a/issues/i", [], undefined, chatOnly({ error: { code: "PGRST202" } }));
  await screen.findByRole("region", { name: "코딩 AI에 고쳐 달라고 하기" });
  await waitFor(() => expect(document.querySelector("section.chat")).toBeNull());
  expect(screen.queryByRole("button", { name: "AI에게 물어보기" })).toBeNull();
});
