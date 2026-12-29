import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";

/**
 * 앱을 켤 때의 시작 화면(V2-T8). 그림과 움직임은 index.html의 #launch와 public/first-paint.css가 맡는다.
 *
 * JS가 뜨면 React는 이 요소를 다시 그리지 않고 그대로 이어받는다. 다시 그리면 CSS 애니메이션이 처음부터 돌아 양이 튀고,
 * 화면 낭독기가 상태 문장을 한 번 더 읽는다. 그래서 React는 #root 안 새 칸에 그리고(main.tsx), 이 파일은
 * 시작 화면 요소의 data-state와 상태 문장만 바꾼다. 로그인 확인 중, 내 앱 확인 중, 로그인 확인 실패가 이 화면을 붙잡는다.
 *
 * 붙잡는 곳이 하나도 없으면 최소 표시 시간 없이 곧바로 넘어간다(240ms, 동작 줄이기 150ms). 넘어가는 동안 아래 화면을 누를 수 있다.
 * 앱 모드가 아니면(브라우저 탭) 시작 화면을 지우고 아무것도 붙잡지 않아 화면은 예전 그대로다.
 */

export const lateAfterMs = 6000;
export const leaveMs = 240;
export const leaveReducedMs = 150;
export const launchSay = {
  open: "쉽앤핑을 여는 중이에요",
  late: "조금 걸리고 있어요",
  failed: "로그인 상태를 확인하지 못했어요",
} as const;

type Kind = "open" | "failed";
type Shown = { el: HTMLElement; origin: number };

let template: HTMLElement | null = null;
let adopted: Shown | null = null;

/** 애니메이션이 이미 얼마나 돌았는지로 시작 화면이 그려진 때를 알아낸다. 동작 줄이기면 문서가 열린 때(0)로 본다. */
function startedAt(el: HTMLElement) {
  const running = el.querySelector<HTMLElement>(".lc-float")?.getAnimations?.()[0]?.currentTime;
  return typeof running === "number" ? Math.max(0, performance.now() - running) : 0;
}

/**
 * main.tsx가 React보다 먼저 부른다. 앱 모드면 시작 화면을 이어받을 준비를 하고 그 요소를 돌려준다.
 * 앱 모드가 아니면 요소를 지워 브라우저 탭의 DOM을 예전과 같게 둔다.
 */
export function takeLaunch(on: boolean, doc: Document = document): HTMLElement | null {
  const el = doc.getElementById("launch");
  template = null;
  adopted = null;
  if (!el) return null;
  if (!on) {
    el.remove();
    return null;
  }
  template = el.cloneNode(true) as HTMLElement;
  adopted = { el, origin: startedAt(el) };
  return el;
}

const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const displayed = (el: HTMLElement) => el.isConnected && getComputedStyle(el).display !== "none";

type Gate = { covers: boolean; hold: (kind: Kind) => () => void };
const LaunchContext = createContext<Gate | null>(null);

export function LaunchGate({ active, children }: { active: boolean; children: ReactNode }) {
  const holds = useRef(new Map<symbol, Kind>());
  const shown = useRef<Shown | null>(active ? adopted : null);
  const leaving = useRef(0);
  const lateTimer = useRef(0);
  const [, setTick] = useState(0);
  const covers = active && template !== null;
  const hold = useCallback((kind: Kind) => {
    const id = Symbol(kind);
    holds.current.set(id, kind);
    setTick(n => n + 1);
    return () => {
      holds.current.delete(id);
      setTick(n => n + 1);
    };
  }, []);
  const gate = useMemo(() => ({ covers, hold }), [covers, hold]);

  // 자식의 레이아웃 효과(붙잡기)가 먼저 돌고 이 효과가 매번 뒤에 돈다. 그래서 같은 커밋에서 하나를 놓고 다른 하나를 잡아도 사이에 넘어가지 않는다.
  useLayoutEffect(() => {
    const current = shown.current;
    if (!active) {
      current?.el.remove();
      shown.current = null;
      return;
    }
    const kinds = [...holds.current.values()];
    if (!kinds.length) {
      if (!current || current.el.dataset.state === "leaving") return;
      clearTimeout(lateTimer.current);
      if (!displayed(current.el)) {
        current.el.remove();
        shown.current = null;
        return;
      }
      current.el.dataset.state = "leaving";
      current.el.setAttribute("aria-hidden", "true");
      leaving.current = window.setTimeout(() => {
        current.el.remove();
        if (shown.current === current) shown.current = null;
      }, (reduced() ? leaveReducedMs : leaveMs) + 20);
      return;
    }
    let next = current;
    if (next && next.el.dataset.state === "leaving") {
      // 넘어가는 도중 다시 붙잡으면(로그인 직후 내 앱 확인 등) 지우지 않고 되돌린다.
      clearTimeout(leaving.current);
      delete next.el.dataset.state;
      next.el.removeAttribute("aria-hidden");
    } else if (!next && template) {
      const el = template.cloneNode(true) as HTMLElement;
      (document.getElementById("root") ?? document.body).prepend(el);
      next = { el, origin: performance.now() };
    }
    if (!next) return;
    shown.current = next;
    const failed = kinds.includes("failed");
    if (failed) next.el.dataset.state = "failed";
    else if (next.el.dataset.state === "failed") delete next.el.dataset.state;
    const say = next.el.querySelector(".lc-say");
    const late = performance.now() - next.origin >= lateAfterMs;
    const text = failed ? launchSay.failed : late ? launchSay.late : launchSay.open;
    // 글이 같으면 건드리지 않는다. 바뀔 때만 화면 낭독기가 한 번 읽는다.
    if (say && say.textContent !== text) say.textContent = text;
    clearTimeout(lateTimer.current);
    if (!failed && !late) {
      const target = next;
      lateTimer.current = window.setTimeout(() => {
        const node = target.el.querySelector(".lc-say");
        if (shown.current === target && target.el.dataset.state === undefined && node) node.textContent = launchSay.late;
      }, lateAfterMs - (performance.now() - next.origin));
    }
  });
  useEffect(() => () => {
    clearTimeout(lateTimer.current);
    clearTimeout(leaving.current);
  }, []);
  return <LaunchContext.Provider value={gate}>{children}</LaunchContext.Provider>;
}

/**
 * 시작 화면을 붙잡는다. 시작 화면이 있으면 참을 돌려주고, 부르는 쪽은 아무것도 그리지 않는다.
 * 브라우저 탭이나 시험처럼 시작 화면이 없으면 거짓이라 부르는 쪽이 예전 글을 그대로 그린다.
 */
export function useLaunchHold(kind: Kind = "open") {
  const gate = useContext(LaunchContext);
  const covers = gate?.covers ?? false;
  const hold = gate?.hold;
  useLayoutEffect(() => (covers && hold ? hold(kind) : undefined), [covers, hold, kind]);
  return covers;
}
