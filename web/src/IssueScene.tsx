/**
 * 문제 화면의 움직이는 부품(V2-T16). 양과 막대는 웹 문제 화면(WebIssue.tsx)도 함께 쓰고, 아래에서 올라오는 판은 앱 모드만 쓴다.
 * 기준 시안은 docs/design/issue-screen-2027-01/reference/issue-screen.html, 함께 쓰는 색과 모양은 styles/scene.css, 앱 배치는 styles/app-scene.css.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode, type Ref } from "react";
import type { Bars } from "./issue-scene";
import { holdGaze, Sheep, type MascotFace } from "./Sheep";
import { sheepSize, sheepVars } from "./sheep-size";
import { Icon } from "./ui";
import "./styles/scene.css";
import "./styles/app-scene.css";

const calm = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/* ---------- 양 ---------- */

/**
 * 누르면 한 번 뛰고 약하게 진동한다. 단추 이름은 안의 그림이 읽어 주는 지금 상태 그대로다.
 * 화면을 밀거나 막대를 읽는 동안(reading)에는 뛰지 않는다. hops는 복사처럼 밖에서 뛰게 할 때 올리는 수다.
 */
export function SceneSheep({ face, eyes, label, hops = 0, reading = false, size = sheepSize.issueScene }: {
  face: MascotFace; eyes: MascotFace; label: string; hops?: number; reading?: boolean; size?: number;
}) {
  const [taps, setTaps] = useState(0);
  const from = useRef<{ x: number; y: number } | null>(null);
  return <button type="button" className="ax-hero-sheep" style={sheepVars(size, size)}
    onPointerDown={e => { from.current = { x: e.clientX, y: e.clientY }; }}
    // 누르고 있을 때의 되풀이 입력은 한 번으로 친다
    onKeyDown={e => { from.current = null; if (e.repeat && e.key === "Enter") e.preventDefault(); }}
    onClick={e => {
      const start = from.current;
      from.current = null;
      if (reading || (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) || calm()) return;
      setTaps(n => n + 1);
      navigator.vibrate?.(8);
    }}>
    <Sheep face={face} eyes={eyes} fill label={label} hop={taps + hops} />
  </button>;
}

/* ---------- 막대 ---------- */

/**
 * 좌우로 끌면 그 시각 값이 따라온다. 세로 끌기는 CSS(touch-action: pan-y)가 브라우저에 맡겨 스크롤과 새로고침이 그대로 된다.
 * hover를 주면(웹) 마우스는 누르지 않고 올리기만 해도 읽고, 막대를 벗어날 때 놓는다. 진동은 손가락으로 읽는 앱에서만 쓴다.
 */
export function SceneBars({ data, onRead, hover = false }: { data: Bars; /** 읽는 막대가 나쁜지. 놓으면 null */ onRead: (bad: boolean | null) => void; hover?: boolean }) {
  const box = useRef<HTMLDivElement>(null), tip = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(-1);
  const { bars } = data;
  const last = bars.length - 1;
  const now = at < 0 ? -1 : Math.min(at, last);
  // 놓은 뒤에도 말풍선이 글자를 지닌 채 옅어지게 마지막 글자를 남긴다
  const said = useRef("");
  if (now >= 0) said.current = bars[now].label;

  const show = useCallback((next: number) => {
    const n = Math.max(0, Math.min(last, next));
    setAt(n);
    onRead(bars[n].tone === "bad");
    const r = box.current?.getBoundingClientRect();
    if (r) holdGaze({ x: r.left + (n + .5) * r.width / bars.length, y: r.top + r.height / 2 });
  }, [bars, last, onRead]);
  const end = useCallback(() => { setAt(-1); onRead(null); holdGaze(null); }, [onRead]);
  useEffect(() => () => holdGaze(null), []);
  useLayoutEffect(() => {
    if (now < 0 || !box.current || !tip.current) return;
    if (!hover && !calm()) navigator.vibrate?.(4);
    const width = box.current.clientWidth, own = tip.current.offsetWidth;
    tip.current.style.left = Math.max(0, Math.min(width - own, (now + .5) * width / bars.length - own / 2)) + "px";
  }, [now, bars.length, hover]);

  const under = (e: PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    return Math.floor((e.clientX - r.left) / r.width * bars.length);
  };
  const over = (e: PointerEvent) => hover && e.pointerType === "mouse";
  function key(e: KeyboardEvent) {
    const from = now < 0 ? last : now;
    const next = { ArrowLeft: from - 1, ArrowDown: from - 1, ArrowRight: from + 1, ArrowUp: from + 1, Home: 0, End: last }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    show(next);
  }
  const read = now < 0 ? last : now;
  return <div className="ax-chart">
    <div ref={tip} className={"ax-tip" + (now < 0 ? "" : " is-on")} aria-hidden="true">{said.current}</div>
    <div ref={box} className={"ax-bars" + (now < 0 ? "" : " is-reading")} role="slider" tabIndex={0} aria-label={data.name}
      aria-valuemin={0} aria-valuemax={last} aria-valuenow={read} aria-valuetext={bars[read].label}
      onPointerDown={e => { if (e.button) return; e.currentTarget.setPointerCapture?.(e.pointerId); show(under(e)); }}
      onPointerMove={e => { if (over(e) || e.currentTarget.hasPointerCapture?.(e.pointerId)) show(under(e)); }}
      // 마우스는 단추를 떼도 아직 막대 위다. 벗어날 때 놓는다
      onPointerUp={e => { if (!over(e)) end(); }} onPointerLeave={e => { if (over(e) && !e.currentTarget.hasPointerCapture?.(e.pointerId)) end(); }} onPointerCancel={end} onBlur={end} onKeyDown={key}>
      {bars.map((bar, n) => <i key={bar.at} className={"is-" + bar.tone + (n === now ? " is-at" : "")}
        style={{ "--size": bar.size, "--i": n } as React.CSSProperties} />)}
    </div>
    <div className="ax-axis" aria-hidden="true"><span>{data.from}</span><span>{data.to}</span></div>
  </div>;
}

/* ---------- 아래에서 올라오는 판 ---------- */

/** 닫힌 뒤 내용을 지우기까지. app-scene.css의 --scene-sheet-dur(420ms)보다 조금 길다. */
const clearAfter = 460;
const closeDistance = 90, closeSpeed = .5;
/**
 * 판이 열리거나 칸이 바뀐 사이에 방금 누른 그 자리를 이 간격(ms, px) 안에 또 누르면 앞 화면을 두 번 누른 것이다. 줄의 자리가 겹쳐 '더 알아보기'가
 * 다른 칸을 열고 '문제 아님으로 닫기'가 확인 없이 닫혔다(V2-T18). 되돌리기 어려운 확인 칸은 더 길게 막는다.
 * 다른 자리를 빨리 누른 것과 키보드(detail 0)는 막지 않는다.
 */
const settleTap = 350, settleAlert = 700, samePlace = 40;

/**
 * 판은 늘 그려 두고 open으로 자리만 바꾼다. 그래서 올라오거나 내려가는 도중에도 CSS 전환이 지금 자리에서 이어진다.
 * 높이는 안의 내용(ResizeObserver)에 맞춘다. 내용이 화면보다 길면 안에서 스크롤하고, 맨 위에서 아래로 끌 때만 판이 따라온다.
 */
export function SceneTray({ open, view, label, alert = false, onClose, children }: {
  open: boolean; /** 안에 보이는 칸 이름. 바뀌면 맨 위부터 보이고 초점을 옮긴다 */ view: string;
  label: string; /** 한 번 더 묻는 칸이면 alertdialog */ alert?: boolean; onClose: () => void; children: ReactNode;
}) {
  const tray = useRef<HTMLDivElement>(null), scroller = useRef<HTMLDivElement>(null), inner = useRef<HTMLDivElement>(null);
  // 끌어서 닫으면 기록이 한 칸 돌아오기 전에 먼저 내려간다
  const [dropped, setDropped] = useState(false);
  const shown = open && !dropped;
  const [filled, setFilled] = useState(open);
  if (shown && !filled) setFilled(true);
  useEffect(() => { if (!open) setDropped(false); }, [open]);
  useEffect(() => {
    if (shown) return;
    const timer = setTimeout(() => setFilled(false), clearAfter);
    return () => clearTimeout(timer);
  }, [shown]);
  useEffect(() => {
    if (!shown) return;
    const key = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [shown, onClose]);

  const fit = useCallback(() => {
    const t = tray.current, s = scroller.current;
    if (!t || !s) return;
    t.style.height = s.offsetTop + s.offsetHeight + "px";
    const long = s.scrollHeight > s.clientHeight + 1;
    s.dataset.scroll = long ? s.scrollTop <= 0 ? "top" : "on" : "off";
  }, []);
  useLayoutEffect(() => {
    const t = tray.current;
    if (!filled || !t || !inner.current || typeof ResizeObserver !== "function") return;
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(inner.current);
    window.addEventListener("resize", fit);
    return () => { watch.disconnect(); window.removeEventListener("resize", fit); t.style.height = ""; };
  }, [filled, fit]);
  // views는 판이 열리거나 칸이 바뀐 횟수, from은 같은 자리를 잇달아 누르기 시작한 때의 횟수다. 둘이 다르면 앞 화면을 보고 누른 것이다.
  // 화면이 바뀐 뒤 지난 시간으로 재면 기기가 바빠 늦게 그릴 때 놓친다. 누른 때(timeStamp)끼리 견준다.
  const views = useRef(0), from = useRef(0), limit = useRef(settleTap);
  useEffect(() => {
    let last = { x: 0, y: 0, at: -Infinity };
    const on = (e: globalThis.PointerEvent) => {
      const same = e.timeStamp - last.at < limit.current && Math.hypot(e.clientX - last.x, e.clientY - last.y) < samePlace;
      if (!same) from.current = views.current;
      last = { x: e.clientX, y: e.clientY, at: e.timeStamp };
    };
    document.addEventListener("pointerdown", on, true);
    return () => document.removeEventListener("pointerdown", on, true);
  }, []);
  const again = (e: MouseEvent) => e.detail > 0 && from.current !== views.current;
  useLayoutEffect(() => { limit.current = alert ? settleAlert : settleTap; }, [alert]);
  useLayoutEffect(() => {
    if (!shown) return;
    views.current++;
    if (scroller.current) scroller.current.scrollTop = 0;
    inner.current?.querySelector<HTMLElement>("a[href], button")?.focus({ preventScroll: true });
  }, [shown, view]);

  const drag = useRef<{ id: number; y: number; from: number; at: number; lastY: number; lastAt: number; speed: number; moving: boolean } | null>(null);
  const dragged = useRef(false);
  function down(e: PointerEvent<HTMLDivElement>) {
    dragged.current = false;
    if (e.button || !e.isPrimary) return;
    const target = e.target as Element;
    // 글을 쓰거나 마우스로 고르는 곳에서는 판을 끌지 않는다
    if (target.closest("textarea, input, select") || (e.pointerType === "mouse" && target.closest("pre"))) return;
    if (scroller.current!.scrollTop > 0 && scroller.current!.contains(target)) return;
    drag.current = { id: e.pointerId, y: e.clientY, from: 0, at: e.timeStamp, lastY: e.clientY, lastAt: e.timeStamp, speed: 0, moving: false };
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current, t = tray.current;
    if (!d || !t || d.id !== e.pointerId) return;
    if (!d.moving) {
      if (Math.abs(e.clientY - d.y) <= 6) return;
      d.moving = dragged.current = true;
      // 올라오는 도중에 잡으면 지금 보이는 자리에서 이어 끈다
      const matrix = getComputedStyle(t).transform;
      d.from = matrix && matrix !== "none" ? new DOMMatrixReadOnly(matrix).m42 : 0;
      d.y = e.clientY;
      t.setPointerCapture?.(e.pointerId);
      t.classList.add("is-dragging");
    }
    if (e.timeStamp > d.lastAt) d.speed = (e.clientY - d.lastY) / (e.timeStamp - d.lastAt);
    d.lastY = e.clientY;
    d.lastAt = e.timeStamp;
    const y = d.from + e.clientY - d.y;
    t.style.transform = "translateY(" + (y > 0 ? y : y * .15) + "px)";
  }
  function up(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current, t = tray.current;
    drag.current = null;
    if (!d?.moving || !t) return;
    const moved = e.clientY - d.y;
    // 멈췄다가 놓으면 튕긴 것으로 보지 않는다
    const flung = e.timeStamp - d.lastAt < 80 && d.speed > closeSpeed;
    t.classList.remove("is-dragging");
    t.style.transform = "";
    if (e.type === "pointerup" && moved > 0 && (moved > closeDistance || flung)) { setDropped(true); onClose(); }
  }
  return <>
    <div className={"ax-dim" + (shown ? " is-on" : "")} aria-hidden="true" onClick={e => { if (shown && !again(e)) onClose(); }} />
    <div ref={tray} className={"ax-tray" + (shown ? " is-open" : "")} role={alert ? "alertdialog" : "dialog"} aria-modal="true" aria-label={label}
      aria-hidden={shown ? undefined : true} inert={!shown}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
      onClickCapture={e => { if (dragged.current || again(e)) { dragged.current = false; e.preventDefault(); e.stopPropagation(); } }}>
      <button type="button" className="ax-grab" aria-label="닫기" onClick={onClose} />
      <div ref={scroller} className="ax-tray-scroll" onScroll={fit}>
        <div ref={inner} className="ax-tray-in">{filled && <div key={view} className="ax-pane">{children}</div>}</div>
      </div>
    </div>
  </>;
}

/** 판 첫 칸의 한 줄. */
export function TrayRow({ label, note, onClick, ref }: { label: string; note?: ReactNode; onClick: () => void; ref?: Ref<HTMLButtonElement> }) {
  return <button ref={ref} type="button" className="ax-trow" onClick={onClick}>
    <span>{label}</span><small>{note}<Icon name="go" size={18} /></small>
  </button>;
}
/** 판 안 둘째 칸: 뒤로 단추와 제목. */
export function TrayPane({ title, back, children }: { title: string; back: () => void; children: ReactNode }) {
  return <>
    <button type="button" className="ax-tback" onClick={back}><Icon name="back" size={18} />뒤로</button>
    <h2>{title}</h2>
    {children}
  </>;
}
