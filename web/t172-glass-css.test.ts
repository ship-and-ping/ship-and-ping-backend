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
    expect(sheepSize).toEqual({ mineFirstPc: 120, mineFirstPhone: 100, mineOkPc: 90, mineOkPhone: 80, mineBadPc: 80, issuePc: 92, issuePhone: 70 });
  });
  it("시안 200 판 크기를 앱 그림(키운 양의 138×161 창)의 폭으로 바꾼다", () => {
    expect(sheepWidth(200)).toBe(138);
    expect(sheepWidth(sheepSize.issuePhone)).toBe(48);
    expect(sheepVars(sheepSize.mineOkPc, sheepSize.mineOkPhone)).toEqual({ "--sheep-pc": "62px", "--sheep-phone": "55px" });
  });
  it("양 크기 '라': 몸은 발밑, 그림자는 그 중심 기준 1.3배이고 키운 몸 위 끝이 창 안에 든다", () => {
    expect([sheepScale, sheepFootY, sheepShadowY]).toEqual([1.3, 163, 176]);
    // 몸 위 끝(200판 y 62)을 발밑 기준으로 키운 자리
    const top = sheepFootY - (sheepFootY - 62) * sheepScale;
    expect(top).toBeGreaterThanOrEqual(sheepFillBox.y);
    // 몸 좌우(60~140)도 창 안
    expect(100 - 40 * sheepScale).toBeGreaterThanOrEqual(sheepFillBox.x);
    expect(100 + 40 * sheepScale).toBeLessThanOrEqual(sheepFillBox.x + sheepFillBox.w);
    // 원래 창과 같은 6:7 비율
    expect(sheepFillBox.w / sheepFillBox.h).toBeCloseTo(120 / 140, 2);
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
