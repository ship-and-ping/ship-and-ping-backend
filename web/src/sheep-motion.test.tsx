import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { Sheep } from "./Sheep";

const motionCss = import.meta.glob<string>("./styles/sheep-motion.css", { query: "?raw", import: "default", eager: true })["./styles/sheep-motion.css"];

afterEach(cleanup);

const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

/** 맨 바깥 @media 묶음을 괄호 짝으로 잘라 낸다. 남은 것이 미디어 밖 규칙이다 */
function splitMedia(css: string) {
  const blocks: { query: string; body: string }[] = [];
  let outside = "";
  let i = 0;
  while (i < css.length) {
    const at = css.indexOf("@media", i);
    if (at < 0) { outside += css.slice(i); break; }
    outside += css.slice(i, at);
    const open = css.indexOf("{", at);
    let depth = 1, j = open + 1;
    for (; j < css.length && depth; j++) depth += css[j] === "{" ? 1 : css[j] === "}" ? -1 : 0;
    blocks.push({ query: css.slice(at + 6, open).trim(), body: css.slice(open + 1, j - 1) });
    i = j;
  }
  return { outside, blocks };
}

// T175: 양 움직임 '생동'(B5). 그림자 / 떠오르기 > 기울기 > 반응 > 숨쉬기 겹으로 나눠 서로 덮어쓰지 않는다.
describe("T175 양 움직임 겹 구조", () => {
  for (const fill of [false, true]) it(`겹 순서가 B5와 같다(fill=${fill})`, () => {
    const { container } = render(<Sheep face="normal" fill={fill} />);
    const svg = container.querySelector(".sheep svg")!;
    // 그림자는 떠오르기 겹 밖이라 땅에 붙어 있고, 2.5%(200판 5) 내려 둔다.
    const gpos = svg.querySelector(":scope > .sh-gpos")!;
    expect(gpos.getAttribute("transform")).toBe("translate(0 5)");
    expect(gpos.querySelector(":scope > .sh-ground > ellipse")).not.toBeNull();
    const chain = svg.querySelector(":scope > .sh-float > .sh-lean > .sh-react > .sh-breath")!;
    expect(chain).not.toBeNull();
    expect(svg.querySelector(".sh-float .sh-ground")).toBeNull();
    // 몸·흰 반사·눈은 숨쉬기 겹 안. CSS 겹에는 transform 속성을 두지 않는다(CSS transform이 덮어쓰므로 1.3배는 안쪽 g에)
    for (const cls of ["sh-float", "sh-lean", "sh-react", "sh-breath", "sh-ground"])
      expect(svg.querySelector("." + cls)!.hasAttribute("transform")).toBe(false);
    expect(chain.querySelector("path")).not.toBeNull();
    expect(chain.querySelector(".sh-hi > ellipse")).not.toBeNull();
    expect(chain.querySelector(".sh-eyes .sheep-eye")).not.toBeNull();
    // 예전 도착 통통이 그림자까지 들어 올리던 겹은 없다
    expect(svg.querySelector(".sheep-sheep")).toBeNull();
  });

  it("양 크기 '라' 창(28 23 144 168)은 그대로다", () => {
    const { container } = render(<Sheep fill />);
    expect(container.querySelector(".sheep svg")!.getAttribute("viewBox")).toBe("28 23 144 168");
  });

  it("처음 그릴 때는 반응하지 않고, 해결이면 통통·문제면 물러남을 한 번 하고 지운다", () => {
    const { container, rerender } = render(<Sheep face="normal" />);
    const root = () => container.querySelector(".sheep")!;
    expect(root().hasAttribute("data-react")).toBe(false);
    rerender(<Sheep face="happy" />);
    expect(root().getAttribute("data-react")).toBe("happy");
    // jsdom의 AnimationEvent는 animationName을 받지 않아 이름을 직접 붙인다
    const ended = (animationName: string) => {
      const e = new Event("animationend", { bubbles: true });
      Object.defineProperty(e, "animationName", { value: animationName });
      fireEvent(container.querySelector(".sh-react")!, e);
    };
    ended("sheep-float");
    expect(root().getAttribute("data-react")).toBe("happy");
    ended("sheep-react-happy");
    expect(root().hasAttribute("data-react")).toBe(false);
    rerender(<Sheep face="alert" />);
    expect(root().getAttribute("data-react")).toBe("back");
    rerender(<Sheep face="look" />);
    expect(root().hasAttribute("data-react")).toBe(false);
  });
});

describe("T175 양 움직임 CSS", () => {
  const css = stripComments(motionCss);
  const { outside, blocks } = splitMedia(css);
  const moving = blocks.find(b => /prefers-reduced-motion:\s*no-preference/.test(b.query))!;
  const reduce = blocks.find(b => /prefers-reduced-motion:\s*reduce/.test(b.query))!;

  it("움직임은 동작 줄이기가 아닐 때만 돌고, 동작 줄이기면 모든 겹의 animation을 끈다", () => {
    expect(moving).toBeDefined();
    expect(reduce).toBeDefined();
    // 미디어 밖과 동작 줄이기 안에는 animation 값이 none뿐이다
    for (const part of [outside, reduce.body])
      for (const m of part.matchAll(/animation(?:-name)?\s*:\s*([^;}]+)/g)) expect(m[1].trim()).toBe("none");
    const off = reduce.body.match(/([^{}]+)\{\s*animation:\s*none/)![1];
    for (const cls of [".sh-breath", ".sh-float", ".sh-ground", ".sh-react"]) expect(off).toContain(cls);
    // 시선(JS가 쓰는 transform)도 정면으로
    expect(reduce.body).toMatch(/\.sh-lean[^{]*\.sh-eyes[^{]*\.sh-hi[^{]*\{[^}]*transform:\s*none\s*!important/);
  });

  it("B5 생동 값: 떠오르기 5%(200판 10)·4.2초, 그림자 12% 작아지고 .68, 숨쉬기 3.6초", () => {
    expect(moving.body).toMatch(/\.sh-float\s*\{\s*animation:\s*sheep-float 4\.2s/);
    expect(moving.body).toMatch(/\.sh-ground\s*\{\s*animation:\s*sheep-ground 4\.2s/);
    expect(moving.body).toMatch(/\.sh-breath\s*\{\s*animation:\s*sheep-breath 3\.6s/);
    expect(moving.body).toMatch(/@keyframes sheep-float\s*\{\s*50%\s*\{\s*transform:\s*translateY\(-10px\)/);
    expect(moving.body).toMatch(/@keyframes sheep-ground\s*\{\s*50%\s*\{\s*transform:\s*scale\(\.88\);\s*opacity:\s*\.68/);
    expect(moving.body).toMatch(/@keyframes sheep-breath\s*\{\s*50%\s*\{\s*transform:\s*scale\(\.99,\s*1\.02\)/);
    expect(moving.body).toMatch(/animation-play-state:\s*paused/);
  });

  it("transform·opacity만 움직이고 3D 회전·발광이 없다", () => {
    const frames = [...css.matchAll(/@keyframes[^{]+\{((?:[^{}]*\{[^}]*\})*)\s*\}/g)];
    expect(frames.length).toBe(5);
    for (const [, body] of frames)
      for (const [, prop] of body.matchAll(/([a-z-]+)\s*:/g)) expect(["transform", "opacity", "animation-timing-function"]).toContain(prop);
    expect(css).not.toMatch(/rotate[XYZ3]|perspective|translate3d|filter|box-shadow|drop-shadow/);
  });
});
