import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { sheepFillBox, sheepFootY, sheepScale, sheepShadowY, sheepSize, sheepVars, sheepWidth } from "./src/sheep-size";

// T172 서리 유리 B4 2단계 가. 1단계 검수에서 넘어온 토큰 시험과 양 크기 표를 지킨다.
const tokens = readFileSync("src/styles/tokens.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const ui = readFileSync("src/styles/ui.css", "utf8");

/** `{`부터 짝이 맞는 `}`까지의 본문. */
function block(css: string, head: RegExp) {
  const m = head.exec(css);
  if (!m) throw new Error("블록 없음: " + head);
  let depth = 1, i = m.index + m[0].length;
  const start = i;
  while (depth > 0 && i < css.length) { if (css[i] === "{") depth++; else if (css[i] === "}") depth--; i++; }
  return css.slice(start, i - 1);
}
const vars = (body: string) => new Map(Array.from(body.matchAll(/(--sp-[\w-]+)\s*:\s*([^;]+);/g), ([, k, v]) => [k, v.trim()] as const));

/** Sheep.tsx 몸 경로의 위·좌·우 끝. 호(A)는 중심을 구해 따라가며 재서 볼록한 부분까지 넣는다. */
function bodyBounds() {
  const d = /const body =\s*"([^"]+)"/.exec(readFileSync("src/Sheep.tsx", "utf8"))?.[1];
  if (!d) throw new Error("몸 경로 없음");
  const t = d.match(/[MACZ]|-?\d+(?:\.\d+)?/g) ?? [];
  const xs: number[] = [], ys: number[] = [];
  const add = (px: number, py: number) => { xs.push(px); ys.push(py); };
  let i = 0, cmd = "", x = 0, y = 0;
  const num = () => Number(t[i++]);
  while (i < t.length) {
    if (/[MACZ]/.test(t[i])) cmd = t[i++];
    if (cmd === "Z") continue;
    if (cmd === "M") { x = num(); y = num(); add(x, y); }
    else if (cmd === "C") { num(); num(); num(); num(); x = num(); y = num(); add(x, y); }
    else if (cmd === "A") {
      const r = num(); num(); num(); const large = num(), sweep = num(); const x1 = num(), y1 = num();
      // SVG 끝점 표기를 중심 표기로 바꾼다(회전 없음, 두 반지름 같음)
      const hx = (x - x1) / 2, hy = (y - y1) / 2, h2 = hx * hx + hy * hy;
      const k = (large !== sweep ? 1 : -1) * Math.sqrt(Math.max(0, (r * r - h2) / h2));
      const cx = (x + x1) / 2 + k * hy, cy = (y + y1) / 2 - k * hx;
      const a0 = Math.atan2(y - cy, x - cx);
      let da = Math.atan2(y1 - cy, x1 - cx) - a0;
      if (sweep && da < 0) da += 2 * Math.PI;
      if (!sweep && da > 0) da -= 2 * Math.PI;
      for (let s = 0; s <= 200; s++) { const a = a0 + da * s / 200; add(cx + r * Math.cos(a), cy + r * Math.sin(a)); }
      x = x1; y = y1;
    }
  }
  return { top: Math.min(...ys), left: Math.min(...xs), right: Math.max(...xs) };
}

describe("tokens.css 어두운 모드와 흐림 대체 규칙", () => {
  const dark = vars(block(tokens, /\[data-theme="dark"\]\s*\{/));
  const media = vars(block(block(tokens, /@media \(prefers-color-scheme: dark\)\s*\{/), /:root:not\(\[data-theme="light"\]\)\s*\{/));
  it("기기 설정 어두운 모드의 바탕은 B4 어두운 바탕 #121417이다", () => {
    expect(media.get("--sp-bg")).toBe("#121417");
    expect(dark.get("--sp-bg")).toBe("#121417");
  });
  it("기기 설정 어두운 모드는 [data-theme=dark]와 같은 이름·같은 값을 쓴다(한쪽만 고치면 실패)", () => {
    expect([...media.keys()].sort()).toEqual([...dark.keys()].sort());
    for (const [name, value] of dark) expect([name, media.get(name)]).toEqual([name, value]);
  });
  it("흐림을 못 쓰는 브라우저와 투명도 줄이기에서는 유리·뜨는 판이 불투명 면으로 물러나고 흐림을 끈다", () => {
    for (const head of [/@supports not \(\(backdrop-filter: blur\(1px\)\) or \(-webkit-backdrop-filter: blur\(1px\)\)\)\s*\{/,
      /@media \(prefers-reduced-transparency: reduce\)\s*\{/]) {
      const body = block(tokens, head);
      // 밝은·어두운·기기 설정 어두운 모드 세 곳 모두에 걸린다
      expect(body).toMatch(/:root, \[data-theme="dark"\], :root:not\(\[data-theme="light"\]\)\s*\{/);
      const set = vars(body);
      expect(set.get("--sp-glass")).toBe("var(--sp-glass-solid)");
      expect(set.get("--sp-float")).toBe("var(--sp-glass-solid)");
      expect(set.get("--sp-glass-filter")).toBe("none");
    }
  });
});

describe("양 크기(B5 양 크기 표의 1.25배 열)", () => {
  it("화면마다 1.25배 열 값을 한곳에 둔다", () => {
    expect(sheepSize).toEqual({ mineFirstPc: 120, mineFirstPhone: 100, mineOkPc: 90, mineOkPhone: 80, mineBadPc: 80, issuePc: 92, issuePhone: 70,
      // T173: 연결하기 기다림·도착(B5 표 70 · 60)
      connectPc: 70, connectPhone: 60,
      // T174: 소개 첫 판(375 · 176), 로그인 카드(210 · 64)
      landingPc: 375, landingPhone: 176, authPc: 210, authPhone: 64 });
  });
  it("시안 200 판 크기를 앱 그림(키운 양의 144×168 창)의 폭으로 바꾼다", () => {
    expect(sheepWidth(200)).toBe(144);
    expect(sheepWidth(sheepSize.issuePhone)).toBe(50);
    expect(sheepVars(sheepSize.mineOkPc, sheepSize.mineOkPhone)).toEqual({ "--sheep-pc": "65px", "--sheep-phone": "58px" });
  });
  it("양 크기 '라': 몸은 발밑, 그림자는 그 중심 기준 1.3배이고 키운 몸이 호의 볼록한 부분까지 창 안에 든다", () => {
    expect([sheepScale, sheepFootY, sheepShadowY]).toEqual([1.3, 163, 176]);
    const { top, left, right } = bodyBounds();
    // 윗변 호는 꼭짓점(y 62)보다 약 4 위까지 볼록하다
    expect(top).toBeCloseTo(58.09, 1);
    const grow = (v: number, at: number) => at - (at - v) * sheepScale;
    expect(grow(top, sheepFootY)).toBeGreaterThanOrEqual(sheepFillBox.y);
    expect(grow(left, 100)).toBeGreaterThanOrEqual(sheepFillBox.x);
    expect(grow(right, 100)).toBeLessThanOrEqual(sheepFillBox.x + sheepFillBox.w);
    // 원래 창과 같은 6:7 비율, 가운데 x 100이고 아래 끝 y 191은 고치기 전 창과 같다
    expect(sheepFillBox.w / sheepFillBox.h).toBeCloseTo(120 / 140, 5);
    expect(sheepFillBox.x + sheepFillBox.w / 2).toBe(100);
    expect(sheepFillBox.y + sheepFillBox.h).toBe(191);
  });
  it("화면 쪽 CSS는 그 변수로만 양 폭을 정한다", () => {
    expect(ui).toMatch(/\.mine-sum > \.sheep, \.issue-head > \.sheep \{[^}]*width: var\(--sheep-pc\);/);
    expect(ui).toMatch(/\.mine-sum > \.sheep, \.issue-head > \.sheep \{ width: var\(--sheep-phone\); \}/);
  });
});

describe("1단계 검수에서 넘어온 배치 문제", () => {
  it("휴대폰 복사 판 뒤에 바탕색 바닥을 깔아 아래 탭과의 틈으로 본문이 비치지 않는다", () => {
    const rule = ui.match(/\.issue-dock::before \{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toMatch(/position: absolute; z-index: -1;/);
    expect(rule).toMatch(/background: linear-gradient\(to bottom, transparent, var\(--sp-bg\)/);
    // 바닥은 화면 맨 아래(아래 탭 뒤)까지 내려간다
    expect(rule).toMatch(/bottom: calc\(-1 \* \(var\(--sp-tabbar\) \+ 2 \* var\(--sp-shell-gap\)/);
  });
  it("본문 판 밖 고정 자리는 격자 칸을 차지하지 않는다", () => {
    expect(ui).toMatch(/\.sp-dock-slot \{ display: contents; \}/);
  });
  it("960 폭 2단에서 오른쪽 칸은 17.5rem 아래로 줄지 않는다", () => {
    const wide = block(ui, /@media \(min-width: 1200px\)\s*\{/);
    expect(wide).toMatch(/\.sp-grid-21 \{ grid-template-columns: minmax\(0, 1fr\) minmax\(17\.5rem, 20rem\); \}/);
    expect(wide).toMatch(/\.sp-grid-side \{ grid-template-columns: minmax\(0, 1fr\) 17\.5rem; \}/);
    expect(ui).toMatch(/@media \(max-width: 1199px\) \{\s*\.sp-grid-21, \.sp-grid-side \{ grid-template-columns: minmax\(0, 1fr\); \}/);
  });
});

describe("PR #157 검수 수정 1회차", () => {
  it("복사 판이 본문 밖으로 나가 죽은 옛 규칙(본문 끝 대체 배치·main 기준 여백·main 기준 숨김)을 지웠다", () => {
    expect(ui).not.toMatch(/\.issue-dock:has\(textarea\)/);
    expect(ui).not.toMatch(/\.sp-main\.workspace:has\(\.issue-dock\)/);
    expect(ui).not.toMatch(/\.sp-main:has\(\.issue-dock\)/);
    expect(ui).toMatch(/\.has-tabs:has\(\.issue-dock\) \.sp-main\.workspace \{ margin-bottom:/);
  });
  it("내 앱 줄의 상태와 시각은 낱말 안에서 끊지 않되 칸이 좁으면 줄을 바꿔 오른쪽 열린 문제 칸과 겹치지 않는다(T172 수정 2)", () => {
    expect(ui).toMatch(/\.mine-tx small > span \{ word-break: keep-all; overflow-wrap: anywhere; \}/);
    expect(ui).not.toMatch(/\.mine-tx small > span \{[^}]*nowrap/);
    expect(ui).toMatch(/\.mine-tx \{ flex: 1; min-width: 0; display: grid; \}/);
    expect(ui).toMatch(/\.mine-end \{[^}]*flex: none;/);
  });
  it("문제 있음과 가장 긴 시각 글도 휴대폰 390 폭의 글 칸(약 131px) 안에서 덩어리째 줄이 바뀌고 가운뎃점은 시각 앞에 붙는다(T172 수정 2)", () => {
    const app = readFileSync("src/App.tsx", "utf8");
    // 가운뎃점은 상태 칸 밖 앞 줄 끝이 아니라 시각 덩어리 첫머리에 끊기지 않는 빈칸으로 붙는다.
    expect(app).not.toMatch(/\{" · "\}<span className="mine-when">/);
    expect(app).toMatch(/\{" "\}<span className="mine-when">\{"·\\u00a0"\}/);
    // keep-all이라 줄은 빈칸에서만 바뀐다. 휴대폰 글자 15px로 한 글자를 1em로 넉넉히 잡아도 끊기지 않는 마디가 칸보다 좁다.
    const cell = 131, em = 15;
    const longest = ["문제 있어요", "·\u00a0마지막 기록 2026. 12. 20.", "·\u00a0마지막 기록 23시간 전"];
    for (const text of longest) for (const piece of text.split(" ")) expect(piece.length * em).toBeLessThanOrEqual(cell);
  });
});

describe("PR #157 검수 수정 3회차", () => {
  it("가운뎃점과 시각 글은 칸 폭을 넘지 않는 인라인 블록 한 덩어리라 빈칸에서 갈리지 않고 덩어리째 다음 줄로 내려간다(T172 수정 3)", () => {
    expect(ui).toMatch(/\.mine-tx small > \.mine-when \{ display: inline-block; max-width: 100%; \}/);
    // 칸보다 긴 덩어리는 안에서 끊겨야 오른쪽 열린 문제 칸을 덮지 않으므로 nowrap을 두지 않고 줄바꿈 규칙을 그대로 받는다.
    expect(ui).not.toMatch(/\.mine-when \{[^}]*nowrap/);
    expect(ui).toMatch(/\.mine-tx small > span \{ word-break: keep-all; overflow-wrap: anywhere; \}/);
    expect(ui).toMatch(/\.mine-tx \{ flex: 1; min-width: 0; display: grid; \}/);
    expect(ui).toMatch(/\.mine-end \{[^}]*flex: none;/);
    // 가운뎃점은 덩어리 안 첫머리에 있어 상태 뒤 빈칸에서만 줄이 바뀐다.
    const app = readFileSync("src/App.tsx", "utf8");
    expect(app).toMatch(/\{" "\}<span className="mine-when">\{"·\\u00a0"\}/);
  });
});
