// T182 박스 안 디자인 1단계: 클레이 재질, 공통 부품(칸 안 이름표 입력칸 · 한 줄 선택 · 묶음 목록), 연결 단계 상태.
// 기준 시안 docs/design/inner-2026-12/index.html(PR #165) 추천 탭.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { useState } from "react";
import { Connect } from "./Connect";
import { chooseFirstHint, connectStepsKey } from "./ConnectSteps";
import { OriginLockPanel } from "./OriginLock";
import { originLockCopy } from "./domain";
import { ToastProvider } from "./Toast";
import { GroupList, GroupRow, Segmented, TextField } from "./ui";
import type { Gateway, Snapshot } from "./data";
import tokensCss from "./styles/tokens.css?raw";
import clayCss from "./styles/clay.css?raw";
import uiCss from "./styles/ui.css?raw";
import appShellCss from "./styles/app-shell.css?raw";
import appThemeCss from "./styles/app-theme.css?raw";

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); localStorage.clear(); });

const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

describe("클레이 재질 토큰", () => {
  it("밝은·어두운 모드 모두 판 바탕, 위 안쪽 밝은 테두리, 아래 안쪽 그림자, 바깥 그림자, 눌림을 정의한다", () => {
    // :root(밝은) · [data-theme="dark"] · prefers-color-scheme: dark 세 덩어리
    const css = strip(tokensCss);
    const dark = css.indexOf('[data-theme="dark"] {');
    const media = css.indexOf("@media (prefers-color-scheme: dark)");
    const blocks = [css.slice(0, dark), css.slice(dark, media), css.slice(media, css.indexOf("@supports"))];
    expect(dark).toBeGreaterThan(0);
    expect(media).toBeGreaterThan(dark);
    for (const block of blocks)
      for (const name of ["--sp-clay", "--sp-clay-hi", "--sp-clay-lo", "--sp-clay-shadow", "--sp-clay-press", "--sp-clay-well", "--sp-clay-field"])
        expect(block).toMatch(new RegExp(name + ":"));
    expect(blocks[0]).toMatch(/--sp-clay: #F4F2ED;/);
  });
  it("회원 화면의 판·메뉴 판·머리·아래 탭은 클레이 면이고 흐림을 쓰지 않는다", () => {
    const shell = strip(uiCss + appShellCss + appThemeCss);
    expect(shell).not.toMatch(/backdrop-filter:\s*var\(--sp-glass-filter\)/);
    expect(shell).not.toMatch(/var\(--sp-glass\)|var\(--sp-float\)/);
    expect(strip(uiCss)).toMatch(/\.sp-side, \.sp-main\.workspace \{\s*background: var\(--sp-clay\); box-shadow: var\(--sp-clay-panel\);/);
    expect(strip(appThemeCss)).toMatch(/--app-bar: var\(--sp-clay\);/);
  });
  it("움직임은 동작 줄이기에서 모두 꺼지고, 3D 회전·기울기가 없다", () => {
    const css = strip(clayCss);
    const reduce = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    // T184: 단추 규칙은 틀 밖 로그인·휴대폰 알림 켜기 화면도 받아 :is(.sp-shell, .pub-page, .install-page)로 묶였다
    for (const selector of [".sp-seg-thumb", ".sp-input-box", ".sp-cstep-dot .chk", ":is(.sp-shell, .pub-page, .install-page) .sp-clay button"]) expect(reduce).toContain(selector);
    expect(reduce).toMatch(/transition: none/);
    expect(reduce).toMatch(/\.sp-draw-check path[^{]*\{ animation: none; \}/);
    expect(css).not.toMatch(/rotate[XYZ3]?\(|perspective|skew/);
    expect(css).not.toMatch(/transition:\s*all/);
  });
});

describe("클레이 판 위 대비(WCAG): 글자 4.5:1, 그래픽 3:1 이상", () => {
  // 손으로 적은 값 없이 tokens.css의 모드별 값과 clay.css가 실제로 쓰는 변수를 읽어 계산한다(T182 수정 2).
  // 토큰이나 부품의 색 변수가 바뀌면 이 시험도 바뀐 값으로 다시 계산한다.
  const tokens = strip(tokensCss);
  const darkAt = tokens.indexOf('[data-theme="dark"] {');
  const mediaAt = tokens.indexOf("@media (prefers-color-scheme: dark)");
  const light = tokens.slice(0, darkAt);
  // 어두운 덩어리에 없는 변수는 밝은 :root 값을 물려받는다
  const modes: Record<string, string[]> = {
    light: [light],
    dark: [tokens.slice(darkAt, mediaAt), light],
    "시스템 어두운": [tokens.slice(mediaAt, tokens.indexOf("@supports", mediaAt)), light],
  };
  const declared = (blocks: string[], name: string) => {
    for (const block of blocks) {
      const found = block.match(new RegExp("(?:^|[\\s;{])" + name + ":\\s*([^;]+);"));
      if (found) return found[1].trim();
    }
    throw new Error(name + " 토큰이 없어요");
  };
  type Rgba = [number, number, number, number];
  const color = (blocks: string[], name: string): Rgba => {
    const value = declared(blocks, name);
    const ref = value.match(/^var\((--[\w-]+)\)$/);
    if (ref) return color(blocks, ref[1]);
    const hexed = value.match(/^#([0-9a-f]{6})$/i);
    if (hexed) return [...[0, 2, 4].map(i => parseInt(hexed[1].slice(i, i + 2), 16)), 1] as Rgba;
    const rgba = value.match(/^rgba?\(([^)]+)\)$/);
    if (rgba) { const [r, g, b, a = 1] = rgba[1].split(",").map(Number); return [r, g, b, a]; }
    throw new Error(name + " 값을 색으로 읽지 못했어요: " + value);
  };
  // clay.css에서 선택자 규칙 안 속성이 쓰는 첫 색 변수
  const clay = strip(clayCss);
  const uses = (selector: string, prop: string) => {
    const at = clay.indexOf(selector + " {");
    if (at < 0) throw new Error("clay.css에 " + selector + " 규칙이 없어요");
    const body = clay.slice(clay.indexOf("{", at) + 1, clay.indexOf("}", at));
    const found = body.match(new RegExp("(?:^|[\\s;])" + prop + ":[^;]*?var\\((--[\\w-]+)\\)"));
    if (!found) throw new Error(selector + "의 " + prop + "에 색 변수가 없어요");
    return found[1];
  };
  const lin = (c: number) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const lum = (rgb: number[]) => 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
  const ratio = (a: number[], b: number[]) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  // 반투명 색은 놓이는 바탕과 섞는다. 바탕도 반투명이면 판(--sp-clay) 위에 먼저 놓는다.
  const over = (fg: Rgba, bg: number[]) => fg.slice(0, 3).map((c, i) => c * fg[3] + bg[i] * (1 - fg[3]));

  // T184(2단계)에서 칸·단추 규칙의 범위를 로그인·휴대폰 알림 켜기 화면까지 넓혔다(:is(.sp-shell, .pub-page, .install-page))
  const at = ":is(.sp-shell, .pub-page, .install-page)";
  const input = { box: uses(".sp-input-box", "background"), label: uses(at + " .sp-input-label", "color"), value: uses(at + " .sp-input .sp-input-box > .sp-input-control.sp-input-control", "color") };
  const seg = { trough: uses(".sp-seg", "background"), thumb: uses(".sp-seg-thumb", "background"), ink: uses(".sp-shell .sp-clay .sp-seg > button, .sp-shell .sp-seg > button", "color") };
  const primary = at + " .sp-clay button:not(.secondary, .sp-textbtn, .sp-cstep-did, .danger, .sp-input-icon), " + at + " .sp-clay .button:not(.secondary)";
  const secondary = at + " .sp-clay button.secondary:not(.danger)";
  // T192: 복사했어요와 저장했어요가 같은 초록 규칙(올라온 초록)을 쓴다
  const done = at + ' .sp-clay button:is([data-state="saved"], [data-state="done"]):not(.sp-textbtn, .sp-seg > button)';
  const did = ".sp-shell .sp-clay button.sp-cstep-did, .sp-shell button.sp-cstep-did";
  const rows: [string, string, string, number][] = [
    ["본문 글자 / 판", "--sp-ink", "--sp-clay", 4.5],
    ["설명 글자 / 판", "--sp-ink-2", "--sp-clay", 4.5],
    ["가장 옅은 글자 / 판", "--sp-ink-3", "--sp-clay", 4.5],
    ["이름표 / 입력칸", input.label, input.box, 4.5],
    ["도움말 / 판", uses(at + " .sp-input-help", "color"), "--sp-clay", 4.5],
    ["입력값 / 입력칸", input.value, input.box, 4.5],
    ["오류 이름표 / 입력칸", uses(".sp-input.is-err .sp-input-label", "color"), input.box, 4.5],
    ["오류 글자 / 판", uses(at + " .sp-input-help.is-err", "color"), "--sp-clay", 4.5],
    ["글자 단추 / 판", uses(at + " .sp-clay .sp-textbtn", "color"), "--sp-clay", 4.5],
    ["했어요 / 판", uses(did, "color"), "--sp-clay", 4.5],
    ["묶음 목록 값 / 묶음 목록", uses(".sp-row-value", "color"), uses(".sp-group-list", "background"), 4.5],
    ["보조 단추 글자 / 옅은 강조 바탕", uses(secondary, "color"), uses(secondary, "background"), 4.5],
    ["주 단추 글자 / 주 단추", uses(primary, "color"), uses(primary, "background"), 4.5],
    ["한 줄 선택 글자 / 오목 바탕", seg.ink, seg.trough, 4.5],
    ["한 줄 선택 글자 / 고른 쪽", seg.ink, seg.thumb, 4.5],
    ["복사했어요 글자 / 초록 단추", uses(done, "color"), uses(done, "background"), 4.5],
    ["단계 설명 / 판", uses(".sp-shell .sp-cstep-sub", "color"), "--sp-clay", 4.5],
    ["끝난 단계 이름 / 판", uses('.sp-csteps [data-state="done"] .sp-cstep-name', "color"), "--sp-clay", 4.5],
    ["도착 상태 줄 초록 글자 / 판", "--sp-ok-ink", "--sp-clay", 4.5],
    ["오류 테두리 / 입력칸", uses(".sp-input.is-err .sp-input-box", "box-shadow"), input.box, 3],
    ["오류 칸 초점 고리 / 판", "--sp-accent", "--sp-clay", 3],
    ["입력칸 테두리 / 판", "--sp-clay-edge", "--sp-clay", 3],
    ["지금 단계 고리 / 판", uses('.sp-csteps [data-state="now"] .ring', "stroke"), "--sp-clay", 3],
    ["남음 점선 고리 / 판", uses(".sp-cstep-dot .ring", "stroke"), "--sp-clay", 3],
    ["끝남 체크 / 채운 동그라미", uses(".sp-cstep-dot .chk", "stroke"), uses('.sp-csteps [data-state="done"] .ring', "fill"), 3],
    // T192 필수 짝(docs/design/clay-depth-2026-12 README 1장): 보조 단추 경계, 지금 메뉴 줄, 고른 쪽, 입력칸 테두리, 오류, 초점
    ["보조 단추 테두리 / 판", "--sp-clay-sec-ring", "--sp-clay", 3],
    ["지금 메뉴 줄 막대 / 올라온 면", "--sp-accent", "--sp-clay-raised", 3],
    ["한 줄 선택 고른 쪽 테두리 / 홈", "--sp-clay-thumb-ring", seg.trough, 3],
    ["초점 테두리 / 판", "--sp-accent", "--sp-clay", 3],
    ["초점 테두리 / 밝아진 칸", "--sp-accent", "--sp-clay-focus-bg", 3],
    ["이름표 / 밝아진 칸", "--sp-accent-ink", "--sp-clay-focus-bg", 4.5],
    ["보조 단추 글자 / 판", uses(secondary, "color"), "--sp-clay", 4.5],
  ];
  it("오류 칸 초점은 오류 테두리 바깥에 판 색 간격을 두고 강조색 고리를 더한다", () => {
    expect(clay).toMatch(/\.sp-input\.is-err \.sp-input-box:focus-within \{ box-shadow: 0 0 0 2px var\(--sp-bad\), 0 0 0 4px var\(--sp-clay\), 0 0 0 6px var\(--sp-accent\)/);
    // 초점 없는 오류 칸 규칙에는 강조색 고리가 없다
    expect(clay).not.toMatch(/\.sp-input\.is-err \.sp-input-box \{[^}]*--sp-accent/);
  });
  it.each(Object.entries(modes))("%s 모드", (_mode, blocks) => {
    const plate = over(color(blocks, "--sp-clay"), [255, 255, 255]);
    for (const [name, fg, bg, min] of rows) {
      const back = over(color(blocks, bg), plate);
      expect(ratio(over(color(blocks, fg), back), back), `${name} (${fg} / ${bg})`).toBeGreaterThanOrEqual(min);
    }
  });
  // T192 높이 단계(A): 파인 칸 < 판 < 올라온 면 순으로 밝기가 다르다. 3:1 기준이 걸리는 짝은 아니라(참고) 시안 값이 줄지 않는지만 본다.
  // 시안 값(밝음/어두움): 판 대 파인 칸 1.13/1.18, 파인 칸 대 올라온 목록 1.23/1.39
  it.each(Object.entries(modes))("%s 모드: 파인 칸은 판보다 어둡고 올라온 면은 판보다 밝다", (_mode, blocks) => {
    const plate = over(color(blocks, "--sp-clay"), [255, 255, 255]);
    const sunk = over(color(blocks, input.box), plate);
    const raised = over(color(blocks, uses(".sp-group-list", "background")), plate);
    expect(lum(sunk)).toBeLessThan(lum(plate));
    expect(lum(raised)).toBeGreaterThan(lum(plate));
    expect(ratio(plate, sunk), "판 / 파인 칸").toBeGreaterThanOrEqual(1.1);
    expect(ratio(raised, sunk), "올라온 면 / 파인 칸").toBeGreaterThanOrEqual(1.2);
    // 한 줄 선택 홈도 파인 칸과 같은 높이 -1
    expect(lum(over(color(blocks, seg.trough), plate))).toBeLessThan(lum(plate));
  });
});

describe("칸 안 이름표 입력칸", () => {
  function Field(props: Partial<Parameters<typeof TextField>[0]>) {
    const [value, setValue] = useState("");
    return <TextField id="f" label="앱 이름" value={value} onChange={setValue} {...props} />;
  }
  it("이름표가 칸 안에 있고, 비었을 때만 data-empty, '선택'과 도움말이 칸의 설명이다", () => {
    const { container } = render(<Field optional="선택" help="1~40자로 적어 주세요." />);
    const input = screen.getByLabelText("앱 이름") as HTMLInputElement;
    expect(input.closest(".sp-input-box")?.querySelector("label")?.textContent).toBe("앱 이름");
    expect(container.querySelector(".sp-input")?.hasAttribute("data-empty")).toBe(true);
    expect(input.getAttribute("aria-describedby")!.split(" ").map(id => document.getElementById(id)?.textContent))
      .toEqual(["선택", "1~40자로 적어 주세요."]);
    fireEvent.change(input, { target: { value: "모임모아" } });
    expect(container.querySelector(".sp-input")?.hasAttribute("data-empty")).toBe(false);
  });
  it("오류는 칸 테두리와 칸 아래 한 줄로, 도움말 자리를 바꿔 나타난다", () => {
    const { container } = render(<Field help="1~40자로 적어 주세요." error="앱 이름을 적어 주세요(1~40자)" />);
    const input = screen.getByLabelText("앱 이름");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(container.querySelector(".sp-input.is-err")).toBeTruthy();
    expect(document.getElementById(input.getAttribute("aria-describedby")!)?.textContent).toBe("앱 이름을 적어 주세요(1~40자)");
    expect(screen.queryByText("1~40자로 적어 주세요.")).toBeNull();
    // 흔들기 없이 나타나기만: 오류 줄 움직임은 투명도뿐
    expect(strip(clayCss)).toMatch(/@keyframes sp-appear \{ from \{ opacity: 0; \} \}/);
  });
  it("여러 줄 칸도 같은 이름표와 설명을 쓴다", () => {
    render(<Field multiline label="허용할 웹 주소" optional="한 줄에 하나, 최대 5개" />);
    const area = screen.getByRole("textbox", { name: "허용할 웹 주소" });
    expect(area.tagName).toBe("TEXTAREA");
    expect(document.getElementById(area.getAttribute("aria-describedby")!)?.textContent).toBe("한 줄에 하나, 최대 5개");
  });
});

describe("한 줄 선택", () => {
  function Seg({ start }: { start?: "a" | "b" | "c" }) {
    const [value, setValue] = useState(start);
    return <Segmented label="보기" options={[["a", "하나"], ["b", "둘"], ["c", "셋"]] as const} value={value} onChange={setValue} />;
  }
  const buttons = () => within(screen.getByRole("group", { name: "보기" })).getAllByRole("button");
  const pressed = () => buttons().map(b => b.getAttribute("aria-pressed"));
  it("고른 단추만 aria-pressed이고, Tab은 고른 단추 하나로만 들어온다", () => {
    render(<Seg start="b" />);
    expect(pressed()).toEqual(["false", "true", "false"]);
    expect(buttons().map(b => b.tabIndex)).toEqual([-1, 0, -1]);
  });
  it("아무것도 고르지 않았으면 첫 단추로 들어오고 바탕은 숨는다", () => {
    const { container } = render(<Seg />);
    expect(buttons().map(b => b.tabIndex)).toEqual([0, -1, -1]);
    expect(container.querySelector(".sp-seg-thumb")?.hasAttribute("data-shown")).toBe(false);
  });
  it("화살표·Home·End로 옮기며 고르고 초점도 따라간다(끝에서 처음으로 돈다)", () => {
    const { container } = render(<Seg start="a" />);
    buttons()[0].focus();
    fireEvent.keyDown(buttons()[0], { key: "ArrowRight" });
    expect(pressed()).toEqual(["false", "true", "false"]);
    expect(document.activeElement).toBe(buttons()[1]);
    // 고른 쪽 바탕은 CSS 변수로 옮겨 간다(transform 미끄러짐)
    expect((container.querySelector(".sp-seg") as HTMLElement).style.getPropertyValue("--seg-i")).toBe("1");
    fireEvent.keyDown(buttons()[1], { key: "End" });
    expect(pressed()).toEqual(["false", "false", "true"]);
    fireEvent.keyDown(buttons()[2], { key: "ArrowRight" });
    expect(pressed()).toEqual(["true", "false", "false"]);
    expect(document.activeElement).toBe(buttons()[0]);
    fireEvent.keyDown(buttons()[0], { key: "ArrowLeft" });
    expect(pressed()).toEqual(["false", "false", "true"]);
    fireEvent.keyDown(buttons()[2], { key: "Home" });
    expect(pressed()).toEqual(["true", "false", "false"]);
    expect(buttons().map(b => b.tabIndex)).toEqual([0, -1, -1]);
  });
  it("누르는 단추 자체가 터치 최소 44 이상이다(오목 바탕 여백은 그 바깥)", () => {
    const css = strip(clayCss);
    const rule = css.slice(css.indexOf(".sp-shell .sp-clay .sp-seg > button, .sp-shell .sp-seg > button {"));
    expect(rule.slice(0, rule.indexOf("}"))).toMatch(/min-height: var\(--sp-touch\);/);
    expect(Number(strip(tokensCss).match(/--sp-touch: (\d+)px;/)![1])).toBeGreaterThanOrEqual(44);
    // 다른 규칙이 한 줄 선택 단추 높이를 다시 낮추지 않는다
    expect(css).not.toMatch(/\.sp-seg > button[^{]*\{[^}]*min-height: (?!var\(--sp-touch\))/);
  });
  it("고른 쪽 바탕은 transform으로 200ms 미끄러지고, 동작 줄이기면 바로 옮겨 간다", () => {
    const css = strip(clayCss);
    expect(css).toMatch(/\.sp-seg-thumb \{[^}]*transform: translateX\(calc\(var\(--seg-i\) \* 100%\)\);[^}]*transition: transform var\(--sp-dur-swap\)/);
    expect(strip(tokensCss)).toMatch(/--sp-dur-swap: 200ms;/);
  });
});

describe("묶음 목록 줄", () => {
  it("이름은 왼쪽, 값·스위치·화살표는 오른쪽. 링크 줄은 줄 전체가 링크다", () => {
    render(<MemoryRouter><GroupList title="연결 키" footer="새 키를 만들면 이전 키는 24시간 뒤에 멈춰요.">
      <GroupRow label="이 웹 주소에서 온 기록만 받기" htmlFor="sw" control={<input id="sw" type="checkbox" className="sp-switch" />} />
      <GroupRow label="서버 상태와 앱 프로필 보기" to="/apps/a/server" />
      <GroupRow label="수집 키" value="pub_7Kq2····" />
    </GroupList></MemoryRouter>);
    expect(screen.getByRole("checkbox", { name: "이 웹 주소에서 온 기록만 받기" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "서버 상태와 앱 프로필 보기" }).getAttribute("href")).toBe("/apps/a/server");
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getByText("pub_7Kq2····").className).toBe("sp-row-value");
  });
});

describe("연결 4단계: 하나 하면 바뀌는 형식", () => {
  const pub = "sp_pub_" + "0".repeat(64);
  const app = { id: "a", name: "모임모아", url: "", created_at: new Date().toISOString(), first_record_at: null } as Snapshot["app"];
  function api(arrived: () => boolean) {
    return {
      snapshot: vi.fn(async () => ({ app: { ...app, first_record_at: arrived() ? new Date().toISOString() : null }, labels: [] })),
      issue: vi.fn(async () => pub),
      save: vi.fn(async () => []),
    } as unknown as Gateway;
  }
  function show(gateway: Gateway) {
    return render(<MemoryRouter><ToastProvider><Connect api={gateway} id="a" ingest="https://ingest.example" initialKey={pub} /></ToastProvider></MemoryRouter>);
  }
  const steps = () => within(screen.getByRole("region", { name: "연결 4단계" })).getAllByRole("listitem");
  const states = () => steps().map(li => li.getAttribute("data-state"));
  it("복사 성공 → 1단계 끝, 했어요 → 다음 단계, 새로고침 뒤에도 기억한다", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const first = show(api(() => false));
    await screen.findByRole("region", { name: "연결 4단계" });
    expect(states()).toEqual(["now", "todo", "todo", "todo"]);
    expect(steps()[0].getAttribute("aria-current")).toBe("step");
    // 했어요는 지금 단계가 2·3단계일 때만
    expect(screen.queryByRole("button", { name: /했어요/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "브라우저만" }));
    fireEvent.click(await screen.findByRole("button", { name: "연결 요청문 복사(키 포함)" }));
    await waitFor(() => expect(states()).toEqual(["done", "now", "todo", "todo"]));
    // 화면 낭독기에는 끝남·지금을 글로 읽힌다
    expect(steps()[0].textContent).toContain(", 끝남");
    expect(await screen.findByText("1단계 끝남. 2단계 코딩 AI 대화창에 붙여넣기, 지금.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "2단계 코딩 AI 대화창에 붙여넣기, 했어요" }));
    expect(states()).toEqual(["done", "done", "now", "todo"]);
    // 사라진 단추 대신 다음 했어요로 초점이 옮겨 간다
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "3단계 바뀐 코드 확인 후 배포, 했어요" }));
    expect(JSON.parse(localStorage.getItem(connectStepsKey("a"))!)).toEqual({ copied: true, did: 1 });
    first.unmount();
    // 새로고침(다시 그리기) 뒤에도 앱 id 키로 기억한다
    show(api(() => false));
    await screen.findByRole("region", { name: "연결 4단계" });
    expect(states()).toEqual(["done", "done", "now", "todo"]);
    fireEvent.click(screen.getByRole("button", { name: "3단계 바뀐 코드 확인 후 배포, 했어요" }));
    expect(states()).toEqual(["done", "done", "done", "now"]);
    // 4단계는 사용자가 표시하지 않는다
    expect(screen.queryByRole("button", { name: /했어요/ })).toBeNull();
    // 처음부터
    fireEvent.click(screen.getByRole("button", { name: "처음부터" }));
    expect(states()).toEqual(["now", "todo", "todo", "todo"]);
  });
  it("첫 기록이 들어오면 4단계가 저절로 끝나고 맨 위 상태 줄이 바뀐다", async () => {
    let arrived = false;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    show(api(() => arrived));
    await act(async () => {});
    expect(screen.getByRole("heading", { name: "첫 기록을 기다리고 있어요" })).toBeTruthy();
    expect(states()).toEqual(["now", "todo", "todo", "todo"]);
    arrived = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(screen.getByRole("heading", { name: "기록이 도착했어요" })).toBeTruthy();
    expect(states()).toEqual(["done", "done", "done", "done"]);
    // 상태 줄은 기분이 relieved라 양이 happy 반응을 하고, 글자색은 부드럽게 바뀐다
    expect(document.querySelector(".hero-card.is-line")?.getAttribute("data-mood")).toBe("relieved");
    expect(strip(clayCss)).toMatch(/section\.hero-card\.is-line h2 \{ transition: color 320ms ease; \}/);
  });
  it("저장소가 막혀도 화면 안에서는 단계가 넘어간다", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    show(api(() => false));
    fireEvent.click(await screen.findByRole("button", { name: "브라우저만" }));
    fireEvent.click(await screen.findByRole("button", { name: "연결 요청문 복사(키 포함)" }));
    await waitFor(() => expect(states()).toEqual(["done", "now", "todo", "todo"]));
  });
  it("탐색 랜드마크가 아니라 제목으로 이름 붙인 구역이다", async () => {
    show(api(() => false));
    const rail = await screen.findByRole("region", { name: "연결 4단계" });
    expect(rail.tagName).toBe("SECTION");
    expect(document.getElementById(rail.getAttribute("aria-labelledby")!)?.tagName).toBe("H2");
    expect(screen.queryByRole("navigation", { name: /연결 4단계/ })).toBeNull();
  });
  it.each([
    ["깨진 JSON", "{copied:", ["now", "todo", "todo", "todo"]],
    ["did가 범위 위(5)", JSON.stringify({ copied: true, did: 5 }), ["done", "done", "done", "now"]],
    ["did가 범위 아래(-1)", JSON.stringify({ copied: true, did: -1 }), ["done", "now", "todo", "todo"]],
    ["did가 문자열", JSON.stringify({ copied: true, did: "two" }), ["done", "now", "todo", "todo"]],
    ["copied 없이 did만", JSON.stringify({ did: 2 }), ["now", "todo", "todo", "todo"]],
    ["copied가 참이 아닌 글자", JSON.stringify({ copied: "true", did: 1 }), ["now", "todo", "todo", "todo"]],
    ["객체가 아닌 값", "7", ["now", "todo", "todo", "todo"]],
  ])("저장된 값이 %s여도 화면이 깨지지 않고 안전한 단계로 시작한다", async (_name, saved, expected) => {
    localStorage.setItem(connectStepsKey("a"), saved);
    show(api(() => false));
    await screen.findByRole("region", { name: "연결 4단계" });
    expect(states()).toEqual(expected);
    expect(steps().filter(li => li.getAttribute("aria-current") === "step")).toHaveLength(1);
  });
  it("저장소 읽기가 던져도 처음부터 시작한다", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    show(api(() => false));
    await screen.findByRole("region", { name: "연결 4단계" });
    expect(states()).toEqual(["now", "todo", "todo", "todo"]);
  });
  it("다른 앱 id의 진행은 섞이지 않는다", async () => {
    const other = JSON.stringify({ copied: true, did: 2 });
    localStorage.setItem(connectStepsKey("b"), other);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    show(api(() => false));
    await screen.findByRole("region", { name: "연결 4단계" });
    expect(states()).toEqual(["now", "todo", "todo", "todo"]);
    fireEvent.click(screen.getByRole("button", { name: "브라우저만" }));
    fireEvent.click(await screen.findByRole("button", { name: "연결 요청문 복사(키 포함)" }));
    await waitFor(() => expect(states()).toEqual(["done", "now", "todo", "todo"]));
    expect(JSON.parse(localStorage.getItem(connectStepsKey("a"))!)).toEqual({ copied: true, did: 0 });
    expect(localStorage.getItem(connectStepsKey("b"))).toBe(other);
  });
  it("자동 복사가 막혀 키 포함 전문 칸에서 손으로 복사하면 1단계가 끝난다. 가려진 미리 보기 복사는 치지 않는다", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) } });
    show(api(() => false));
    fireEvent.click(await screen.findByRole("button", { name: "브라우저만" }));
    fireEvent.click(await screen.findByRole("button", { name: "연결 요청문 복사(키 포함)" }));
    await screen.findByText(/자동 복사가 막혔어요/);
    const field = screen.getByLabelText("연결 요청문 복사(키 포함) 전문");
    // 키가 •••• 로 가려진 글은 붙여 넣어도 연결되지 않으니 1단계로 치지 않는다
    fireEvent.copy(field);
    expect(states()).toEqual(["now", "todo", "todo", "todo"]);
    fireEvent.click(screen.getByRole("button", { name: "키 포함해서 보기" }));
    fireEvent.copy(screen.getByLabelText("연결 요청문 복사(키 포함) 전문"));
    expect(states()).toEqual(["done", "now", "todo", "todo"]);
    expect(screen.getByRole("button", { name: "2단계 코딩 AI 대화창에 붙여넣기, 했어요" })).toBeTruthy();
  });
  it("요청문 복사 단추는 체크와 함께 1.5초 '복사했어요'로 바뀌었다 돌아오고 토스트를 띄우지 않는다", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const view = show(api(() => false));
    fireEvent.click(await screen.findByRole("button", { name: "브라우저만" }));
    const copy = await screen.findByRole("button", { name: "연결 요청문 복사(키 포함)" });
    vi.useFakeTimers();
    await act(async () => { fireEvent.click(copy); });
    expect(copy.textContent).toBe("복사했어요");
    expect(copy.querySelector(".sp-draw-check")).toBeTruthy();
    expect(view.container.querySelectorAll(".toast-region > *")).toHaveLength(0);
    await act(async () => { vi.advanceTimersByTime(1499); });
    expect(copy.textContent).toBe("복사했어요");
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(copy.textContent).toBe("연결 요청문 복사(키 포함)");
  });
});

describe("T182 수정 1: 연결하기 고르기 전 안내", () => {
  const pub = "sp_pub_" + "0".repeat(64);
  const app = { id: "a", name: "모임모아", url: "", created_at: new Date().toISOString(), first_record_at: null } as Snapshot["app"];
  const gateway = {
    snapshot: vi.fn(async () => ({ app, labels: [] })),
    issue: vi.fn(async () => pub),
    save: vi.fn(async () => []),
  } as unknown as Gateway;
  it("고르기 전에는 1단계 설명이 고를 일을 말하고, 한 줄 선택은 테두리 강조와 '먼저 골라 주세요' 이름표를 단다", async () => {
    const { container } = render(<MemoryRouter><ToastProvider><Connect api={gateway} id="a" ingest="https://ingest.example" initialKey={pub} /></ToastProvider></MemoryRouter>);
    const rail = await screen.findByRole("region", { name: "연결 4단계" });
    const first = within(rail).getAllByRole("listitem")[0];
    expect(first.textContent).toContain(chooseFirstHint);
    expect(first.textContent).not.toContain("요청문 복사 단추를 누르면 체크돼요");
    // 고르기 전에는 가리킬 복사 단추가 없다
    expect(screen.queryByRole("button", { name: "연결 요청문 복사(키 포함)" })).toBeNull();
    const group = screen.getByRole("group", { name: "기록을 보내는 곳" });
    expect(group.hasAttribute("data-unchosen")).toBe(true);
    expect(container.querySelector(".sp-seg-badge")?.textContent).toBe("먼저 골라 주세요");
    fireEvent.click(screen.getByRole("button", { name: "브라우저만" }));
    await screen.findByRole("button", { name: "연결 요청문 복사(키 포함)" });
    expect(first.textContent).toContain("요청문 복사 단추를 누르면 체크돼요");
    expect(group.hasAttribute("data-unchosen")).toBe(false);
    expect(container.querySelector(".sp-seg-badge")).toBeNull();
  });
  it("고르기 전 테두리 강조는 CSS에 있고 고르면 사라진다(data-unchosen에만 건다)", () => {
    expect(strip(clayCss)).toMatch(/\.sp-seg\[data-unchosen\] \{ box-shadow: 0 0 0 2px var\(--sp-accent\)/);
  });
});

describe("T182 수정 1: 앱 설정 폭 하나, 단추 정렬 하나, 긴 문단 접기", () => {
  const css = strip(clayCss);
  it("구역 안 모든 것(입력칸 묶음 · 입력칸 · 묶음 목록 · 스위치 줄 · 단추 줄)이 같은 최대 폭 변수를 쓴다", () => {
    expect(css).toMatch(/\.sp-shell \.appset-page \{ --sp-appset-w: 35rem; \}/);
    expect(css).toMatch(/\.sp-shell \.appset-page \.settings-sections > \.panel > \* \{ max-width: var\(--sp-appset-w\); \}/);
    expect(css).toMatch(/\.sp-shell \.appset-page \.sp-form-stack, \.sp-shell \.appset-page \.sp-form-actions, \.sp-shell \.appset-page \.sp-group \{ max-width: var\(--sp-appset-w\); \}/);
  });
  it("주 단추와 보조 단추가 같은 규칙으로 왼쪽에서 시작한다(휴대폰도 같다)", () => {
    expect(css).toMatch(/\.sp-shell \.appset-page \.sp-form-actions, \.sp-shell \.appset-page \.actions \{ justify-content: flex-start; \}/);
    expect(css).toMatch(/\.sp-shell \.appset-page \.sp-form-actions > button \{ flex: none; \}/);
  });
  it("기록 받는 웹 주소는 첫 문장과 칸 아래 한 줄만 보이고 긴 설명은 '자세히' 안에 있다", async () => {
    const api = { get: vi.fn(async () => ({ enabled: false, origins: [] })), save: vi.fn(async () => {}) };
    const { container } = render(<ToastProvider><OriginLockPanel app="a" api={api} /></ToastProvider>);
    await screen.findByRole("checkbox", { name: "이 웹 주소에서 온 기록만 받기" });
    const panel = container.querySelector("section")!;
    expect(panel.querySelector(":scope > p")?.textContent).toBe(originLockCopy.lead);
    expect(container.querySelector(".key-notice")).toBeNull();
    const more = container.querySelector("details.sp-more")!;
    expect(more.hasAttribute("open")).toBe(false);
    expect(more.querySelector("summary")?.textContent).toBe("자세히");
    for (const text of [originLockCopy.intro, originLockCopy.help, originLockCopy.warning]) expect(more.textContent).toContain(text);
    expect(container.querySelector(".sp-input-help")?.textContent).toBe(originLockCopy.helpLine + " " + originLockCopy.warningLine);
  });
});
