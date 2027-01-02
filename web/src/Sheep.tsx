import { useCallback, useEffect, useId, useLayoutEffect, useRef, type AnimationEvent, type CSSProperties } from "react";
import { workingStatuses, type AiJobStatus } from "./ai-report-api";
import { sheepFillBox, sheepFootY, sheepScale, sheepShadowY } from "./sheep-size";

/**
 * 쉽앤핑 캐릭터 M3 B 보슬보슬 마시멜로, 클레이(T161 확정, T163 적용).
 * 원본: docs/design/mascot-2026-12/m3b-clay*.svg. 몸·색·3D 값은 원본 그대로이고 상태는 눈 모양으로만 바꾼다.
 * 크게 한 번 나오는 곳은 인라인 <Sheep>, 58px 이하나 여러 번 나오는 곳은 흐림 필터 비용이 없는 PNG <SheepImage>를 쓴다.
 */
export type MascotFace = "normal" | "alert" | "look" | "happy";

/** 상태를 전할 때 읽어 줄 글. 색·표정만으로 상태를 전하지 않는다. */
export const faceLabel: Record<MascotFace, string> = {
  normal: "괜찮아요",
  alert: "문제 있어요",
  look: "AI가 원인을 조사하는 중이에요",
  happy: "해결됐어요",
};

/** 문제 열림 = 문제 눈, AI 조사 진행 중 = 조사 중 눈, 해결 = 웃는 눈, 그 밖 = 평소. */
export function mascotFace({ incident, ai }: { incident?: string; ai?: AiJobStatus | null }): MascotFace {
  if (incident === "resolved") return "happy";
  if (incident !== "open") return "normal";
  return ai && workingStatuses.includes(ai) ? "look" : "alert";
}

const body =
  "M68 67 A9.5 9.5 0 0 1 84 63 A9.5 9.5 0 0 1 100 62 A9.5 9.5 0 0 1 116 63 A9.5 9.5 0 0 1 132 67 A9.5 9.5 0 0 1 139 80 A9.5 9.5 0 0 1 140 96 A9.5 9.5 0 0 1 140 112 A9.5 9.5 0 0 1 140 128 A9.5 9.5 0 0 1 139 144 A9.5 9.5 0 0 1 132 157 C122 165 78 165 68 157 A9.5 9.5 0 0 1 61 144 A9.5 9.5 0 0 1 60 128 A9.5 9.5 0 0 1 60 112 A9.5 9.5 0 0 1 60 96 A9.5 9.5 0 0 1 61 80 A9.5 9.5 0 0 1 68 67 Z";

/** 원본 200×200 판에서 캐릭터와 바닥 그림자 흐림, 핑 고리가 드는 부분만 자른 창. PNG도 같은 창으로 내보낸다. */
export const mascotViewBox = "40 50 120 140";

function Eyes({ face }: { face: MascotFace }) {
  if (face === "alert") return <g className="sheep-eye">
    <g fill="#2E2347"><circle cx="88" cy="109" r="9" /><circle cx="112" cy="109" r="9" /></g>
    <g fill="#FFFFFF"><circle cx="85" cy="106" r="2.8" /><circle cx="109" cy="106" r="2.8" /></g>
  </g>;
  if (face === "look") return <g className="sheep-eye" fill="#2E2347">
    <ellipse cx="93" cy="102" rx="5.5" ry="8" /><ellipse cx="117" cy="102" rx="5.5" ry="8" />
  </g>;
  if (face === "happy") return <g className="sheep-eye" fill="none" stroke="#2E2347" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M81 114 Q88 101 95 114" /><path d="M105 114 Q112 101 119 114" />
  </g>;
  return <g className="sheep-eye" fill="#2E2347">
    <ellipse cx="88" cy="110" rx="5.5" ry="8.5" /><ellipse cx="112" cy="110" rx="5.5" ry="8.5" />
  </g>;
}

/**
 * 양 움직임 '생동'(사용자 선택 2026-12-24, B5 시안 origin/design/T170-glass-b5 docs/design/glass-2026-12/b5.html).
 * 겹은 그림자(.sh-gpos > .sh-ground) / 떠오르기(.sh-float) > 기울기(.sh-lean) > 반응(.sh-react) > 숨쉬기(.sh-breath)이고
 * 서로 다른 겹이라 덮어쓰지 않는다. 숨쉬기·떠오르기·반응은 styles/sheep-motion.css, 시선 기울기는 아래 JS가 맡는다.
 * SVG 안의 겹이라 CSS px는 200판 단위와 같다. 그래서 B5의 "양 크기 대비 %"는 200판 단위로 옮겼다(5% = 10).
 */
const lively = { eye: 8, lean: 4, shift: 6 } as const;

/** 표정이 바뀔 때 몸 반응. 해결 = 한 번 통통, 문제 = 뒤로 물러났다 돌아옴(B5 happy · back). 처음 그릴 때는 반응하지 않는다 */
type SheepReact = "happy" | "back";
const reactionFor = (face: MascotFace): SheepReact | null => face === "happy" ? "happy" : face === "alert" ? "back" : null;

type SheepParts = { lean: SVGGElement; eyes: SVGGElement; hi: SVGGElement; breath: SVGGElement; float: SVGGElement; ground: SVGGElement };
const live = new Map<HTMLElement, SheepParts>();
let pointer: { x: number; y: number } | null = null;
/** 화면이 정한 볼 곳(문제 화면에서 막대를 읽는 동안). 포인터보다 먼저다. */
let held: { x: number; y: number } | null = null;
let frame = 0;
let touchTimer = 0;
let observer: IntersectionObserver | null = null;
let goals: MutationObserver | null = null;

const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * 포인터가 없을 때 볼 곳: 그 화면의 할 일 단추(data-sheep-look, B5 goalOf). 없으면 정면.
 * 웹 문제 상세는 PC 본문 단추와 휴대폰 고정 단추가 둘 다 표시를 가지므로, 화면에 그려진(크기가 있는) 첫 단추를 본다.
 */
function lookTarget(): { x: number; y: number } | null {
  for (const goal of document.querySelectorAll<HTMLElement>("[data-sheep-look]")) {
    const g = goal.getBoundingClientRect();
    if (g.width || g.height) return { x: g.left + g.width / 2, y: g.top + g.height / 2 };
  }
  return null;
}

/** 시선: 포인터(없으면 할 일 단추) 쪽으로 눈·흰 반사(반대로, 시차)·몸 기울기. rAF로 모아 요소 style에 직접 쓴다(React를 다시 그리지 않음) */
function gazeAll() {
  frame = 0;
  const off = reducedMotion();
  const at = off ? null : held ?? pointer ?? lookTarget();
  live.forEach((p, el) => {
    if (off || !at || el.dataset.paused) {
      p.lean.style.transform = p.eyes.style.transform = p.hi.style.transform = "";
      return;
    }
    const r = el.getBoundingClientRect();
    const dx = at.x - (r.left + r.width / 2), dy = at.y - (r.top + r.height * .52), dist = Math.hypot(dx, dy) || 1;
    const k = Math.min(1, dist / (r.width * 3)); // 가까우면 조금만
    const nx = dx / dist * k, ny = dy / dist * k;
    p.eyes.style.transform = `translate(${(nx * lively.eye).toFixed(2)}px,${(ny * lively.eye * .7).toFixed(2)}px)`;
    p.hi.style.transform = `translate(${(-nx * lively.eye * .5).toFixed(2)}px,${(-ny * lively.eye * .35).toFixed(2)}px)`;
    p.lean.style.transform = `translateX(${(nx * lively.shift).toFixed(2)}px) skewX(${(-nx * lively.lean).toFixed(2)}deg)`;
  });
}
const queueGaze = () => { if (!frame && typeof requestAnimationFrame === "function") frame = requestAnimationFrame(gazeAll); };
/** 양이 볼 곳을 잡아 두거나(점) 놓는다(null). 포인터가 없는 키보드에서도 같은 눈 움직임을 쓴다. */
export function holdGaze(at: { x: number; y: number } | null) {
  if (!at && !held) return;
  held = at;
  queueGaze();
}
function onMove(e: PointerEvent) {
  if (e.pointerType !== "mouse") return;
  pointer = { x: e.clientX, y: e.clientY };
  queueGaze();
}
/** 터치는 누른 곳을 1.2초 봤다가 할 일 단추(없으면 정면)로 */
function onDown(e: PointerEvent) {
  if (e.pointerType === "mouse") return;
  pointer = { x: e.clientX, y: e.clientY };
  queueGaze();
  clearTimeout(touchTimer);
  touchTimer = window.setTimeout(() => { pointer = null; queueGaze(); }, 1200);
}
function onLeave() { pointer = null; queueGaze(); }
/** 탭이 숨으면 모든 양을, 화면 밖으로 나간 양은 그 양만 멈춘다(data-paused → animation-play-state) */
function setPaused(el: HTMLElement, outOfView = el.dataset.out === "1") {
  el.dataset.out = outOfView ? "1" : "0";
  if (document.hidden || outOfView) el.dataset.paused = "1";
  else delete el.dataset.paused;
}
function onVisibility() { live.forEach((_, el) => setPaused(el)); }
/** 할 일 단추가 늦게 생기거나 빠지거나 표시가 바뀔 때(연결하기의 키 발급 뒤 등). 다른 DOM 변화로는 다시 계산하지 않는다 */
const hasGoal = (n: Node) => n instanceof Element && (n.matches("[data-sheep-look]") || !!n.querySelector("[data-sheep-look]"));
function onGoals(records: MutationRecord[]) {
  if (records.some(r => r.type === "attributes" || [...r.addedNodes].some(hasGoal) || [...r.removedNodes].some(hasGoal))) queueGaze();
}

function register(el: HTMLElement, parts: SheepParts) {
  if (!live.size) {
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerdown", onDown, { passive: true });
    document.documentElement.addEventListener("pointerleave", onLeave);
    window.addEventListener("scroll", queueGaze, { passive: true });
    // 창 크기가 바뀌면 PC 단추와 휴대폰 고정 단추 중 그려진 쪽이 뒤바뀔 수 있다
    window.addEventListener("resize", queueGaze, { passive: true });
    if (typeof MutationObserver === "function") {
      goals = new MutationObserver(onGoals);
      goals.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-sheep-look"] });
    }
    document.addEventListener("visibilitychange", onVisibility);
    if (typeof IntersectionObserver === "function")
      observer = new IntersectionObserver(entries => entries.forEach(e => setPaused(e.target as HTMLElement, !e.isIntersecting)));
  }
  live.set(el, parts);
  // 화면의 양들이 같은 박자로 숨쉬지 않게 양마다 시작 시점을 흩는다(B5: 숨쉬기 0~-4초, 떠오르기·그림자 0~-5초 같은 값).
  // 동작 줄이기에서는 CSS가 animation을 끄므로 지연은 아무 일도 하지 않는다
  const breath = -(Math.random() * 4).toFixed(2) + "s", float = -(Math.random() * 5).toFixed(2) + "s";
  parts.breath.style.animationDelay = breath;
  parts.float.style.animationDelay = parts.ground.style.animationDelay = float;
  setPaused(el, false);
  observer?.observe(el);
  queueGaze(); // 포인터가 없어도 처음부터 할 일 단추를 보게
}
function unregister(el: HTMLElement) {
  live.delete(el);
  observer?.unobserve(el);
  if (live.size) return;
  window.removeEventListener("pointermove", onMove);
  window.removeEventListener("pointerdown", onDown);
  document.documentElement.removeEventListener("pointerleave", onLeave);
  window.removeEventListener("scroll", queueGaze);
  window.removeEventListener("resize", queueGaze);
  goals?.disconnect();
  goals = null;
  document.removeEventListener("visibilitychange", onVisibility);
  observer?.disconnect();
  observer = null;
  clearTimeout(touchTimer);
  if (frame) cancelAnimationFrame(frame);
  frame = 0;
  pointer = null;
  held = null;
}

/**
 * fill: 양 크기 결정 '라'(sheep-size.ts). 몸을 발밑 기준, 그림자를 그 중심 기준으로 1.3배 키우고 넓힌 창으로 그린다.
 * label: 표정이 상태를 전할 때(문제 상세 머리) 읽어 줄 글. 글자를 주면 그 글을 읽는다. 없으면 장식으로 숨긴다.
 * hop: 수가 바뀔 때마다 표정과 상관없이 한 번 뛴다(양을 누르거나 요청문을 복사했을 때). 동작 줄이기에서는 뛰지 않는다.
 * eyes: 눈만 잠깐 바꾼다(막대를 읽거나 복사한 동안). 상태가 바뀐 것이 아니라 몸 반응과 읽어 줄 글은 face를 따른다.
 */
export function Sheep({ face = "normal", eyes: eyesFace = face, fill = false, label, hop = 0 }: {
  face?: MascotFace; eyes?: MascotFace; fill?: boolean; label?: boolean | string; hop?: number;
}) {
  // 한 화면에 여럿 그려도 그라데이션·흐림 ID가 겹치지 않게 한다.
  const id = "m3b" + useId().replace(/[^A-Za-z0-9_-]/g, "");
  const grow = (y: number) => fill ? `translate(100 ${y}) scale(${sheepScale}) translate(-100 -${y})` : undefined;
  const box = fill ? sheepFillBox : { x: 40, y: 50, w: 120, h: 140 };
  const root = useRef<HTMLSpanElement>(null);
  const lean = useRef<SVGGElement>(null);
  const eyes = useRef<SVGGElement>(null);
  const hi = useRef<SVGGElement>(null);
  const breath = useRef<SVGGElement>(null);
  const float = useRef<SVGGElement>(null);
  const ground = useRef<SVGGElement>(null);
  const reactG = useRef<SVGGElement>(null);
  useEffect(() => {
    const el = root.current;
    if (!el || !lean.current || !eyes.current || !hi.current || !breath.current || !float.current || !ground.current) return;
    register(el, { lean: lean.current, eyes: eyes.current, hi: hi.current, breath: breath.current, float: float.current, ground: ground.current });
    return () => unregister(el);
  }, []);
  // 표정이 바뀌면 반응(data-react)을 붙이고, 반응 애니메이션이 끝나면 지운다. 처음 그릴 때는 반응하지 않는다.
  // data-react는 React가 그리지 않고 여기서 직접 붙인다. 그래야 새 반응을 붙이기 전에 하던 반응의 지금 모양을 읽을 수 있다.
  const react = useCallback((kind: SheepReact | null) => {
    const el = root.current, g = reactG.current;
    // 반응이 없는 표정(평소·조사 중)이면 하던 반응을 끝까지 둔다. 중간에 지우면 한 프레임에 원래 자리로 튄다
    if (!kind || !el || !g) return;
    // 반응 도중이면 getComputedStyle의 지금 transform에서 이어 시작한다(B5 react). keyframes 0%가 이 값을 쓴다
    const from = el.dataset.react ? getComputedStyle(g).transform : "";
    g.style.setProperty("--sheep-react-from", from && from !== "none" ? from : "none");
    // 같은 반응이라도 처음부터 다시 돌게 한 번 떼고 스타일을 다시 계산한 뒤 붙인다
    delete el.dataset.react;
    void getComputedStyle(g).animationName;
    el.dataset.react = kind;
  }, []);
  const seen = useRef(face), hopped = useRef(hop);
  useLayoutEffect(() => {
    if (seen.current === face) return;
    seen.current = face;
    react(reactionFor(face));
  }, [face, react]);
  useLayoutEffect(() => {
    if (hopped.current === hop) return;
    hopped.current = hop;
    if (!reducedMotion()) react("happy");
  }, [hop, react]);
  const endReact = (e: AnimationEvent) => { if (e.animationName.startsWith("sheep-react") && root.current) delete root.current.dataset.react; };
  return (
    <span ref={root} aria-hidden={label ? undefined : true} role={label ? "img" : undefined} aria-label={typeof label === "string" ? label : label ? faceLabel[face] : undefined}
      className="sheep" data-face={face} onAnimationEnd={endReact}>
      <svg xmlns="http://www.w3.org/2000/svg" viewBox={fill ? `${box.x} ${box.y} ${box.w} ${box.h}` : mascotViewBox} width={box.w} height={box.h} aria-hidden="true">
        <defs>
          <radialGradient id={id + "-g"} cx="0.38" cy="0.3" r="0.82">
            <stop offset="0" stopColor="#FFFFFF" /><stop offset="0.42" stopColor="#F1EAFB" />
            <stop offset="0.8" stopColor="#C8B6EA" /><stop offset="1" stopColor="#A28DD3" />
          </radialGradient>
          <filter id={id + "-b"} x="-50%" y="-80%" width="200%" height="260%"><feGaussianBlur stdDeviation="4" /></filter>
        </defs>
        <circle className="sheep-pings" cx="100" cy="112" r="56" fill="none" stroke="#76E7C4" strokeWidth="4" opacity="0" />
        {/* 그림자는 떠오르기 겹 밖이라 땅에 붙어 있다. 200판 기준 5(B5 2.5%) 내려 발밑과 늘 틈이 있게 한다 */}
        <g className="sh-gpos" transform="translate(0 5)">
          <g ref={ground} className="sh-ground">
            <ellipse cx="100" cy="176" rx="44" ry="7" fill="#261B40" opacity="0.26" filter={`url(#${id}-b)`} transform={grow(sheepShadowY)} />
          </g>
        </g>
        <g ref={float} className="sh-float"><g ref={lean} className="sh-lean"><g ref={reactG} className="sh-react"><g ref={breath} className="sh-breath">
          <g transform={grow(sheepFootY)}>
            <path d={body} fill={`url(#${id}-g)`} />
            <g ref={hi} className="sh-hi"><ellipse cx="78" cy="84" rx="10" ry="16" fill="#FFFFFF" opacity="0.85" filter={`url(#${id}-b)`} /></g>
            <g fill="#FFFFFF" opacity="0.3"><circle cx="120" cy="88" r="9" /><circle cx="124" cy="138" r="10" /><circle cx="78" cy="144" r="9" /></g>
            <g ref={eyes} className="sh-eyes"><Eyes face={eyesFace} /></g>
          </g>
        </g></g></g></g>
      </svg>
    </span>
  );
}

/**
 * 같은 그림을 미리 내보낸 PNG(48px 기준 1·2·3배, web/public/mascot/). 흐림 필터를 다시 그리지 않는다.
 * label을 주면 상태를 읽어 주고, 없으면 장식으로 숨긴다.
 */
export function SheepImage({ face = "normal", size = 48, label }: { face?: MascotFace; size?: number; label?: boolean | string }) {
  const file = (scale: number) => `/mascot/m3b-${face}-${48 * scale}.png`;
  const alt = label === true ? faceLabel[face] : label || "";
  return <img className="sheep sheep-img" data-face={face} src={file(1)} srcSet={`${file(2)} 2x, ${file(3)} 3x`}
    width={size} height={Math.round(size * 140 / 120)} style={{ "--sheep-size": size + "px" } as CSSProperties} alt={alt} aria-hidden={alt ? undefined : true} decoding="async" />;
}
