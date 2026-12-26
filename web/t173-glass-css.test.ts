import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { sheepSize, sheepWidth } from "./src/sheep-size";

// T173 서리 유리 B4 2단계 나. 남은 앱 안 화면의 배치 규칙과, 2단계 가 검수에서 넘어온 내 앱 줄 폭 계산을 지킨다.
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const ui = strip(readFileSync("src/styles/ui.css", "utf8"));
const tokens = strip(readFileSync("src/styles/tokens.css", "utf8"));
const shell = strip(readFileSync("src/styles/app-shell.css", "utf8"));
const read = (file: string) => readFileSync("src/" + file, "utf8");

/** 선택자 하나의 선언 본문. 같은 선택자가 여럿이면 순서대로 모두 돌려준다. */
function bodies(css: string, selector: string) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return Array.from(css.matchAll(new RegExp("(?:^|[}\\s,])" + escaped + "\\s*\\{([^}]*)\\}", "g")), m => m[1]);
}
const space = new Map(Array.from(tokens.matchAll(/--sp-space-(\d+):\s*(\d+)px/g), ([, k, v]) => [k, Number(v)] as const));
/** `12px`, `var(--sp-space-3)`, `calc(-1 * var(--sp-space-2))`를 px 수로. */
function px(value: string): number {
  const v = value.trim();
  const plain = /^(-?\d+(?:\.\d+)?)px$/.exec(v);
  if (plain) return Number(plain[1]);
  const token = /^var\(--sp-space-(\d+)\)$/.exec(v);
  if (token && space.has(token[1])) return space.get(token[1])!;
  const neg = /^calc\(-1 \* (var\(--sp-space-\d+\))\)$/.exec(v);
  if (neg) return -px(neg[1]);
  throw new Error("px로 못 바꿈: " + v);
}
const prop = (body: string, name: string) => {
  const m = new RegExp("(?:^|[;\\s])" + name + ":\\s*([^;]+);").exec(body);
  if (!m) throw new Error(name + " 없음: " + body);
  return m[1].trim();
};

describe("내 앱 줄 글 칸 폭은 지금 규칙으로 잰다(T172 검수 낮음 '131px 계산')", () => {
  // 휴대폰 390 폭. 글자는 휴대폰 목록 보조 글 15px, 한 글자를 1em로 넉넉히 잡는다.
  const viewport = 390, em = 15;
  // 휴대폰 틀의 판 가장자리(ui.css 휴대폰 :root)
  const edge = px(/--sp-shell-gap:\s*(\d+px)/.exec(ui.slice(ui.indexOf("@media (max-width: 1023px)")))![1]);
  // 휴대폰 본문 판 안쪽 여백: 아래 탭·머리와 같은 칸의 .sp-main.workspace 규칙
  const panel = bodies(ui, ".sp-main.workspace").find(body => /margin: var\(--sp-space-2\) max\(/.test(body))!;
  const panelPad = px(prop(panel, "padding").split(" ")[1]);
  // 줄: 기본 규칙의 좌우 안쪽·바깥 여백, 휴대폰 규칙의 칸 사이
  const row = bodies(ui, ".mine-row").find(body => /padding:/.test(body))!;
  const rowPad = px(prop(row, "padding").split(" ")[1]);
  const rowOut = px(prop(row, "margin-inline"));
  const rowGap = px(prop(bodies(ui, ".mine-row").find(body => /min-height: 64px/.test(body))!, "gap"));
  const lead = px(prop(bodies(ui, ".mine-lead").find(body => /width:/.test(body))!, "width"));
  const endGap = px(prop(bodies(ui, ".mine-end")[0], "gap"));
  // 오른쪽 끝 화살표 크기는 App.tsx의 Icon size
  const arrow = Number(/<span className=\{"mine-end"[^\n]*<Icon name="go" size=\{(\d+)\}/.exec(read("App.tsx"))![1]);
  // 열린 문제가 가장 많을 때의 끝 글(두 자리). 0개면 글이 없어 칸이 더 넓다.
  const endText = "문제 99개".length * em;
  const cell = viewport - 2 * edge - 2 * panelPad - 2 * rowOut - 2 * rowPad - lead - rowGap - (endText + endGap + arrow) - rowGap;

  it("규칙에서 읽은 값이 지금 배치와 같다", () => {
    expect({ edge, panelPad, rowPad, rowOut, rowGap, lead, endGap, arrow }).toEqual(
      { edge: 12, panelPad: 20, rowPad: 8, rowOut: -8, rowGap: 12, lead: 40, endGap: 8, arrow: 16 });
    // 2단계 가에서 손으로 적은 131px보다 넓다(끝 글을 1em로 넉넉히 잡아도)
    expect(cell).toBeGreaterThanOrEqual(131);
  });
  it("상태와 가장 긴 시각 글의 끊기지 않는 마디가 모두 그 칸 안에 든다", () => {
    const longest = ["문제 있어요", "기록을 기다려요", "·\u00a0마지막 기록 2026. 12. 20.", "·\u00a0마지막 기록 23시간 전", "·\u00a0기록 없음"];
    for (const text of longest) for (const piece of text.split(" ")) expect([piece, piece.length * em <= cell]).toEqual([piece, true]);
  });
});

describe("T173 판 안 상자 줄이기(sp-flat)", () => {
  it("구역 제목은 19/26/600이다", () => {
    expect(tokens).toMatch(/--sp-type-card:\s*1\.1875rem;/);
    expect(tokens).toMatch(/--sp-weight-bold:\s*600;/);
    expect(ui).toMatch(/\.sp-shell h2 \{ line-height: calc\(26 \/ 19\); \}/);
  });
  it("sp-flat 화면의 카드는 바탕·테두리·모서리·안쪽 여백 없이 구역으로만 나뉜다", () => {
    const body = bodies(ui, ".sp-shell .sp-flat > .sp-loading")[0];
    expect(body).toMatch(/padding: 0; background: none; border: 0; border-radius: 0; box-shadow: none;/);
    expect(ui).toMatch(/\.sp-shell \.sp-flat \.panel, \.sp-shell \.sp-flat \.sp-card, \.sp-shell \.sp-flat \.usage-panel\.metrics-board,/);
  });
  it.each([
    ["기능 · 서버 상태", "Monitor.tsx", /view === "features" \|\| view === "server"\) \? " sp-flat"/],
    ["외부 확인", "App.tsx", /className="sp-page sp-flat probes-page"/],
    // 앱 등록·앱 설정·연결하기는 T182에서 클레이 부품(sp-clay)을 함께 붙였다. 판 안 상자 줄이기(sp-flat)는 그대로다.
    ["앱 등록", "App.tsx", /className="narrow sp-flat sp-clay register-page"/],
    // 알림 설정·내 계정은 T184(박스 안 2단계)에서 sp-clay를 붙였다.
    ["알림 설정", "Notifications.tsx", /className="sp-page sp-flat sp-clay noti-page"/],
    ["앱 설정", "AppSettings.tsx", /className="sp-body narrow sp-flat sp-clay appset-page"/],
    ["내 계정", "Account.tsx", /className="sp-body narrow sp-flat sp-clay account-page"/],
    ["연결하기", "Connect.tsx", /className="sp-page sp-flat sp-clay connect-page"/],
    ["깊게 추적", "DeepPage.tsx", /className="narrow deep-page sp-flat"/],
  ])("%s 화면은 sp-flat 감싸개를 쓴다", (_, file, pattern) => {
    expect(read(file)).toMatch(pattern);
  });
  it("되돌릴 수 없는 구역(앱 삭제 · 로그아웃과 탈퇴 · 기능 삭제)은 선 하나 아래에 둔다", () => {
    expect(ui).toMatch(/\.sp-shell \.sp-flat \.sp-danger \{ padding-top: var\(--sp-space-5\); border-top: 1px solid var\(--sp-line\); \}/);
    expect(read("AppSettings.tsx")).toMatch(/<section className="panel sp-danger">\s*<h2>앱 삭제<\/h2>/);
    expect(read("Account.tsx")).toMatch(/<div className="actions sp-danger">\s*<LogoutButton/);
    expect(read("DeepPage.tsx")).toMatch(/<section className="panel sp-danger">/);
    expect(ui).toMatch(/\.sp-shell button\.secondary\.danger \{ background: transparent; color: var\(--sp-bad-ink\);/);
  });
  it("누른 거르기 단추는 진한 채움이 아니라 옅은 강조색이다(강조 채움은 주 단추 하나)", () => {
    const pressed = bodies(ui, ".sp-chip[aria-pressed=\"true\"]").at(-1)!;
    expect(pressed).toMatch(/background: var\(--sp-accent-soft\); color: var\(--sp-accent-ink\);/);
  });
  it("누른 거르기 단추는 강조 글자색 2px 테두리로 안 누른 단추와 그래픽 3:1 넘게 구별된다(수정 1회차)", () => {
    const pressed = bodies(ui, ".sp-chip[aria-pressed=\"true\"]").at(-1)!;
    expect(prop(pressed, "border-color")).toBe("var(--sp-accent-ink)");
    expect(prop(pressed, "box-shadow")).toBe("inset 0 0 0 1px var(--sp-accent-ink)");
    expect(pressed).not.toMatch(/gradient|blur/);
    // 강조 글자색과 바탕(밝음 #EFEEEB, 어두움 #121417) 대비
    const lum = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
        .map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    const inks = Array.from(tokens.matchAll(/--sp-accent-ink:\s*(#[0-9A-Fa-f]{6})/g), m => m[1]);
    const bgs = Array.from(tokens.matchAll(/--sp-bg:\s*(#[0-9A-Fa-f]{6})/g), m => m[1]);
    expect(ratio(inks[0], bgs[0])).toBeGreaterThan(3);
    expect(ratio(inks[1], bgs[1])).toBeGreaterThan(3);
  });
  it("깊게 추적 마지막 '삭제 확인'은 .danger만(옅은 빨강 바탕)이라 앞 '기능 삭제' 보조 단추와 모양이 다르다(수정 1회차)", () => {
    const deep = read("DeepPage.tsx");
    expect(deep).toMatch(/<button className="danger" disabled=\{busy\} aria-busy=\{busy\} onClick=\{remove\}>\{busy \? "삭제 중" : "삭제 확인"\}/);
    expect(deep).toMatch(/className="secondary danger" onClick=\{\(\) => setConfirmDelete\(true\)\}>기능 삭제/);
    // T184: 회원 탈퇴는 강조 단추가 아니라 위험 글자 단추(빨간 글자, 바탕 없음). 들어가기와 마지막 확인 모두
    const account = read("Account.tsx");
    expect(account).toMatch(/className="sp-textbtn is-bad"\s*onClick=\{\(\) => setStage\("confirm"\)\}/);
    expect(account).toMatch(/className="sp-textbtn is-bad"\s*disabled=\{!email \|\| input !== email\}/);
    expect(account).not.toMatch(/className="danger"/);
  });
  it("알림 설정의 받을 곳은 한 단 줄 목록이고 줄 사이를 선 하나로 나눈다", () => {
    expect(ui).toMatch(/\.sp-shell \.sp-flat \.dashboard-channels \{ grid-template-columns: minmax\(0, 1fr\); gap: 0; \}/);
    expect(ui).toMatch(/\.sp-shell \.sp-flat \.dashboard-channels > \.panel \{ padding-block: var\(--sp-space-5\); border-bottom: 1px solid var\(--sp-line\); \}/);
  });
  it("목록 보조 글은 PC 14 · 휴대폰 15 단계(--sp-type-sub)를 쓴다", () => {
    expect(tokens).toMatch(/--sp-type-sub:\s*\.875rem;/);
    expect(ui).toMatch(/--sp-type-sub: \.9375rem;/);
    expect(ui).toMatch(/\.sp-shell \.sp-flat \.sp-feature-table tbody th p, \.sp-shell \.sp-flat \.sp-row-summary \{ font-size: var\(--sp-type-sub\);/);
  });
});

describe("T173 강조 단추는 화면에 하나", () => {
  it.each([
    ["외부 확인: 주소 삭제·새로고침은 보조", "ExternalChecks.tsx", [/className="secondary danger"[^\n]*>주소 삭제/, /className="secondary"[^\n]*>확인 상태 새로고침/]],
    ["알림 설정: 슬랙 추가·다시 불러오기는 보조", "Notifications.tsx", [/className="secondary" disabled=\{busy\} onClick=\{\(\) => act\("connect"/, /className="secondary" onClick=\{reload\}/]],
    ["앱 푸시 줄의 단추는 모두 보조", "PushChannel.tsx", [/className="secondary"[^\n]*>쉽앤핑 설치/, /className="secondary"[^\n]*>푸시 다시 켜기/, /className="secondary"[^\n]*>시험 푸시 보내기/, /className="secondary"[^\n]*>푸시 켜기/]],
    ["앱 설정: AI 조회 키 발급은 보조", "AiConnection.tsx", [/className="secondary" disabled=\{busy \|\| !keys/]],
    ["앱 설정: GitHub 설치·레포 연결은 보조", "GithubConnect.tsx", [/className="secondary"[^\n]*>GitHub에 설치하기/, /className="secondary" disabled=\{busy \|\| !picked\}/]],
    ["앱 설정: 웹 주소 설정 저장은 보조", "OriginLock.tsx", [/className="secondary" disabled=\{busy\} onClick=\{\(\) => void save\(\)\}/]],
    ["연결하기: 이름표 저장은 보조", "Connect.tsx", [/className="secondary"\s*disabled=\{busy \|\| !changes\.length\}/]],
    ["깊게 추적: 삭제는 위험 보조", "DeepPage.tsx", [/className="secondary danger"[^\n]*>기능 삭제/]],
  ] as const)("%s", (_, file, patterns) => {
    const source = read(file);
    for (const pattern of patterns) expect(source).toMatch(pattern);
  });
});

describe("T173 양 크기와 기다림 줄", () => {
  it("연결하기 기다림·도착은 B5 양 크기 표 1.25배 열(PC 70 · 휴대폰 60)을 sheep-size.ts에서 쓴다", () => {
    expect([sheepSize.connectPc, sheepSize.connectPhone]).toEqual([70, 60]);
    expect([sheepWidth(sheepSize.connectPc), sheepWidth(sheepSize.connectPhone)]).toEqual([50, 43]);
    expect(read("Connect.tsx")).toMatch(/sheep=\{\[sheepSize\.connectPc, sheepSize\.connectPhone\]\}/);
    expect(read("DeepPage.tsx")).toMatch(/sheep=\{\[sheepSize\.connectPc, sheepSize\.connectPhone\]\}/);
  });
  it("기다림 줄은 카드가 아니라 왼쪽 양 + 오른쪽 글 두 줄이고 양은 --sheep-pc · --sheep-phone 폭이다", () => {
    expect(ui).toMatch(/\.sp-shell section\.hero-card\.is-line \{[^}]*display: flex;[^}]*background: none; border: 0; border-radius: 0; box-shadow: none;/);
    expect(ui).toMatch(/\.sp-shell section\.hero-card\.is-line > \.sheep \{ position: static; flex: none; width: var\(--sheep-pc\); margin: 0; \}/);
    expect(ui).toMatch(/\.sp-shell section\.hero-card\.is-line > \.sheep \{ width: var\(--sheep-phone\); \}/);
  });
});

describe("T173 앱 모드 같은 값", () => {
  it("앱 모드 구역 제목(설정 탭 등)도 19/26/600 본문색이다", () => {
    expect(shell).toMatch(/\[data-app-mode\] \.ax-sec h2 \{ font-size: 1\.1875rem; line-height: calc\(26 \/ 19\); font-weight: 600;[^}]*color: var\(--app-ink\); \}/);
  });
  it("앱 모드 설정 탭의 로그아웃은 선 하나 아래에 둔다", () => {
    expect(shell).toMatch(/\[data-app-mode\] \.ax-block\.ax-logout \{[^}]*border-top: 1px solid var\(--app-line\);/);
  });
});
