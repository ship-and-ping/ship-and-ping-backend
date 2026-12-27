import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { Sheep } from "./Sheep";

const motionCss = import.meta.glob<string>("./styles/sheep-motion.css", { query: "?raw", import: "default", eager: true })["./styles/sheep-motion.css"];

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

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
    // 반응이 없는 표정으로 바뀌면 하던 반응을 끝까지 둔다(중간에 지우면 한 프레임에 원래 자리로 튄다, T176)
    rerender(<Sheep face="look" />);
    expect(root().getAttribute("data-react")).toBe("back");
    ended("sheep-react-back");
    expect(root().hasAttribute("data-react")).toBe(false);
  });

  it("반응 도중 표정이 다시 바뀌면 getComputedStyle의 지금 transform에서 이어 시작한다(T176, B5)", () => {
    const now = "matrix(1.02, 0, 0, 0.98, 0, -12)";
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) =>
      (el as Element).classList?.contains("sh-react") ? ({ transform: now, animationName: "sheep-react-happy" } as CSSStyleDeclaration) : real(el, pseudo));
    const { container, rerender } = render(<Sheep face="normal" />);
    const root = () => container.querySelector<HTMLElement>(".sheep")!;
    const react = () => container.querySelector<SVGGElement>(".sh-react")!;
    // 반응이 없을 때 시작하면 처음 모양(none)에서
    rerender(<Sheep face="happy" />);
    expect(react().style.getPropertyValue("--sheep-react-from")).toBe("none");
    // 통통 도중 문제로 바뀌면 그 순간 모양에서 물러남을 시작한다
    rerender(<Sheep face="alert" />);
    expect(root().getAttribute("data-react")).toBe("back");
    expect(react().style.getPropertyValue("--sheep-react-from")).toBe(now);
    // 물러남 도중 통통으로 바뀌어도 그 순간 모양에서 이어 시작한다
    rerender(<Sheep face="happy" />);
    expect(root().getAttribute("data-react")).toBe("happy");
    expect(react().style.getPropertyValue("--sheep-react-from")).toBe(now);
  });

  it("같은 반응이 다시 시작되면 data-react를 한 번 떼고 스타일을 다시 읽은 뒤 다시 붙인다(T179)", () => {
    // jsdom은 애니메이션을 돌리지 않으므로 재생 자체 대신 떼고, 읽고, 붙이는 순서까지만 본다
    const reads: string[] = [];
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => {
      if (!(el as Element).classList?.contains("sh-react")) return real(el, pseudo);
      const host = (el as Element).closest<HTMLElement>(".sheep")!;
      return {
        get transform() { return "none"; },
        get animationName() { reads.push(host.dataset.react ?? "absent"); return "none"; },
      } as CSSStyleDeclaration;
    });
    const { container, rerender } = render(<Sheep face="normal" />);
    const root = container.querySelector<HTMLElement>(".sheep")!;
    rerender(<Sheep face="happy" />);
    expect(root.dataset.react).toBe("happy");
    // 통통이 끝나기 전에 평소를 거쳐 다시 해결로: data-react 값은 happy 그대로라 떼지 않으면 처음부터 다시 돌지 않는다
    rerender(<Sheep face="normal" />);
    expect(root.dataset.react).toBe("happy");
    const seen = new MutationObserver(() => {});
    seen.observe(root, { attributes: true, attributeFilter: ["data-react"], attributeOldValue: true });
    reads.length = 0;
    rerender(<Sheep face="happy" />);
    const before = seen.takeRecords().map(r => r.oldValue);
    seen.disconnect();
    // 첫 기록은 happy를 뗀 것(이전 값 happy), 둘째는 비어 있던 자리에 다시 붙인 것(이전 값 없음)
    expect(before).toEqual(["happy", null]);
    expect(root.dataset.react).toBe("happy");
    // 스타일을 다시 읽은 때는 떼어 둔 사이다
    expect(reads).toEqual(["absent"]);
  });
});

/** 가짜 IntersectionObserver. 만든 것과 부른 것을 모두 남긴다 */
class FakeIO {
  static made: FakeIO[] = [];
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
  cb: (entries: Partial<IntersectionObserverEntry>[]) => void;
  constructor(cb: (entries: Partial<IntersectionObserverEntry>[]) => void) { this.cb = cb; FakeIO.made.push(this); }
}

describe("T176 양 움직임 등록·멈춤·시작 시점·시선", () => {
  const frames: FrameRequestCallback[] = [];
  const flush = () => frames.splice(0).forEach(f => f(0));
  beforeEach(() => {
    FakeIO.made = [];
    frames.length = 0;
    vi.stubGlobal("IntersectionObserver", FakeIO);
    vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => frames.push(f));
    vi.stubGlobal("cancelAnimationFrame", () => {});
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

  it("양 둘을 붙였다 떼면 관찰자는 하나로 observe 둘, unobserve 둘, 마지막에 disconnect", () => {
    const a = render(<Sheep />), b = render(<Sheep />);
    expect(FakeIO.made).toHaveLength(1);
    const io = FakeIO.made[0];
    const [ea, eb] = [a.container, b.container].map(c => c.querySelector<HTMLElement>(".sheep")!);
    expect(io.observe.mock.calls.map(c => c[0])).toEqual([ea, eb]);
    // 화면 밖으로 나간 양만 멈춘다
    act(() => io.cb([{ target: ea, isIntersecting: false }]));
    expect(ea.dataset.paused).toBe("1");
    expect(eb.dataset.paused).toBeUndefined();
    a.unmount();
    expect(io.unobserve).toHaveBeenCalledWith(ea);
    expect(io.disconnect).not.toHaveBeenCalled();
    b.unmount();
    expect(io.unobserve).toHaveBeenCalledWith(eb);
    expect(io.disconnect).toHaveBeenCalledTimes(1);
  });

  it("탭이 숨으면(visibilitychange) 모든 양에 data-paused, 돌아오면 지운다", () => {
    let hidden = false;
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
    onTestFinished(() => { delete (document as { hidden?: boolean }).hidden; });
    const { container } = render(<><Sheep /><Sheep /></>);
    const all = [...container.querySelectorAll<HTMLElement>(".sheep")];
    hidden = true;
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    for (const el of all) expect(el.dataset.paused).toBe("1");
    hidden = false;
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    for (const el of all) expect(el.dataset.paused).toBeUndefined();
  });

  it("양마다 시작 시점이 다르다: 숨쉬기 0~-4초, 떠오르기와 그림자는 0~-5초 같은 값", () => {
    const rolls = [0.1, 0.5, 0.9, 0.3];
    vi.spyOn(Math, "random").mockImplementation(() => rolls.shift() ?? 0);
    const { container } = render(<><Sheep /><Sheep fill /></>);
    const delays = [...container.querySelectorAll(".sheep")].map(el => ({
      breath: el.querySelector<SVGGElement>(".sh-breath")!.style.animationDelay,
      float: el.querySelector<SVGGElement>(".sh-float")!.style.animationDelay,
      ground: el.querySelector<SVGGElement>(".sh-ground")!.style.animationDelay,
    }));
    expect(delays).toEqual([
      { breath: "-0.4s", float: "-2.5s", ground: "-2.5s" },
      { breath: "-3.6s", float: "-1.5s", ground: "-1.5s" },
    ]);
  });

  /** 양은 왼쪽 위 0~100, 할 일 단추는 오른쪽 멀리 */
  function boxes() {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (this.hasAttribute("data-sheep-look")) return { left: 600, top: 40, width: 40, height: 20, right: 640, bottom: 60, x: 600, y: 40, toJSON() {} } as DOMRect;
      return { left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON() {} } as DOMRect;
    });
  }

  it("포인터가 없으면 data-sheep-look 단추 쪽을 보고, 표시가 없으면 정면", () => {
    boxes();
    const { container, rerender } = render(<><Sheep /><button type="button" data-sheep-look="">요청문 복사</button></>);
    flush();
    const eyes = () => container.querySelector<SVGGElement>(".sh-eyes")!.style.transform;
    expect(eyes()).toMatch(/^translate\(8\.00px,-0\.0\dpx\)$/);
    expect(container.querySelector<SVGGElement>(".sh-hi")!.style.transform).toMatch(/^translate\(-4\.00px,/);
    expect(container.querySelector<SVGGElement>(".sh-lean")!.style.transform).toBe("translateX(6.00px) skewX(-4.00deg)");
    rerender(<><Sheep /><button type="button">요청문 복사</button></>);
    act(() => { window.dispatchEvent(new Event("scroll")); });
    flush();
    expect(eyes()).toBe("");
  });

  it("터치는 누른 곳을 보다가 1.2초 뒤 다시 할 일 단추 쪽으로", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    boxes();
    const { container } = render(<><Sheep /><button type="button" data-sheep-look="">요청문 복사</button></>);
    flush();
    const eyes = () => container.querySelector<SVGGElement>(".sh-eyes")!.style.transform;
    const down = Object.assign(new Event("pointerdown"), { pointerType: "touch", clientX: -500, clientY: 52 });
    act(() => { window.dispatchEvent(down); });
    flush();
    expect(eyes()).toMatch(/^translate\(-8\.00px,/);
    act(() => { vi.advanceTimersByTime(1200); });
    flush();
    expect(eyes()).toMatch(/^translate\(8\.00px,/);
  });

  it("양이 먼저 그려지고 할 일 단추가 나중에 생기면 스크롤이나 포인터 없이도 그 단추를 본다(T179)", async () => {
    boxes();
    const { container, rerender } = render(<><Sheep /><button type="button">요청문 복사</button></>);
    flush();
    const eyes = () => container.querySelector<SVGGElement>(".sh-eyes")!.style.transform;
    expect(eyes()).toBe("");
    // 키 발급이 끝나 단추가 새로 생긴다
    rerender(<><Sheep /><button type="button">요청문 복사</button><button type="button" data-sheep-look="">복사</button></>);
    await act(async () => {});
    flush();
    expect(eyes()).toMatch(/^translate\(8\.00px,/);
    // 단추가 빠지면 정면으로
    rerender(<><Sheep /><button type="button">요청문 복사</button></>);
    await act(async () => {});
    flush();
    expect(eyes()).toBe("");
    // 있던 단추에 표시만 붙어도 다시 본다
    rerender(<><Sheep /><button type="button" data-sheep-look="">요청문 복사</button></>);
    await act(async () => {});
    flush();
    expect(eyes()).toMatch(/^translate\(8\.00px,/);
  });

  it("할 일 단추와 상관없는 DOM 변화로는 다시 계산하지 않고, 한 프레임에 여러 번 불려도 한 번만 계산한다", async () => {
    boxes();
    const { rerender } = render(<><Sheep /><p>가</p></>);
    flush();
    rerender(<><Sheep /><p>가</p><p>나</p></>);
    await act(async () => {});
    expect(frames).toHaveLength(0);
    act(() => { window.dispatchEvent(new Event("resize")); window.dispatchEvent(new Event("resize")); window.dispatchEvent(new Event("scroll")); });
    expect(frames).toHaveLength(1);
  });

  it("창 크기가 바뀌면 그려진 단추를 다시 찾는다(PC 단추와 휴대폰 고정 단추가 뒤바뀔 때)", () => {
    let wide = true;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const zero = { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON() {} } as DOMRect;
      if (this.id === "pc") return wide ? { ...zero, left: 600, top: 40, width: 40, height: 20 } : zero;
      if (this.id === "phone") return wide ? zero : { ...zero, left: -500, top: 40, width: 40, height: 20 };
      return { ...zero, width: 100, height: 100, right: 100, bottom: 100 };
    });
    const { container } = render(<><Sheep /><button id="pc" type="button" data-sheep-look="">PC</button><button id="phone" type="button" data-sheep-look="">휴대폰</button></>);
    flush();
    const eyes = () => container.querySelector<SVGGElement>(".sh-eyes")!.style.transform;
    expect(eyes()).toMatch(/^translate\(8\.00px,/);
    wide = false;
    act(() => { window.dispatchEvent(new Event("resize")); });
    flush();
    expect(eyes()).toMatch(/^translate\(-8\.00px,/);
  });

  it("양이 모두 빠지면 resize 구독과 단추 관찰을 끊는다", () => {
    const off = vi.spyOn(window, "removeEventListener");
    const disconnect = vi.spyOn(MutationObserver.prototype, "disconnect");
    const a = render(<Sheep />), b = render(<Sheep />);
    a.unmount();
    expect(off.mock.calls.some(c => c[0] === "resize")).toBe(false);
    expect(disconnect).not.toHaveBeenCalled();
    b.unmount();
    expect(off.mock.calls.filter(c => c[0] === "resize")).toHaveLength(1);
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it("동작 줄이기면 할 일 단추가 있어도 정면", () => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("reduce"), media: q, addEventListener() {}, removeEventListener() {} }));
    boxes();
    const { container } = render(<><Sheep /><button type="button" data-sheep-look="">요청문 복사</button></>);
    flush();
    expect(container.querySelector<SVGGElement>(".sh-eyes")!.style.transform).toBe("");
    expect(container.querySelector<SVGGElement>(".sh-lean")!.style.transform).toBe("");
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
