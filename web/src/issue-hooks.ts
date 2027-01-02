/** 앱과 웹의 문제 화면이 함께 쓰는 상태 읽기. */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { ChatApi } from "./chat-api";

/** ms가 지나도 그대로 그려져 있으면 참. 뼈대는 0.3초, 늦어진다는 안내는 2초에 쓴다. */
export function useLate(ms = 300) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), ms);
    return () => clearTimeout(timer);
  }, [ms]);
  return late;
}

/** 읽은 지 1분이 지난 화면으로 돌아오면 다시 읽는다. 오래된 기록으로 괜찮다고 말하지 않게 한다(V2-T19). */
export function useReturn(run: () => unknown, at: number) {
  const latest = useRef({ run, at });
  useEffect(() => { latest.current = { run, at }; });
  useEffect(() => {
    const back = () => { if (document.visibilityState === "visible" && latest.current.at && Date.now() - latest.current.at > 60_000) void latest.current.run(); };
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, []);
}

/**
 * 화면의 기록(at에 읽음)이 지금 상태라고 말해도 되는지(V2-T19). 읽기에 실패했거나 인터넷이 끊겼으면 아니다.
 * 다시 연결돼도 새로 읽을 때까지는 끊기기 전 기록이라 아니다. 1분 넘게 지난 화면으로 돌아왔을 때도 그렇다.
 * 돌아오면 바로 다시 읽는 화면이 많아, 1초 안에 읽히면 말을 바꾸지 않아 깜빡이지 않게 한다.
 */
export function useFresh(at: number, failed: boolean) {
  const online = useOnline();
  const [doubt, setDoubt] = useState(0), latest = useRef(at);
  useEffect(() => { latest.current = at; });
  useEffect(() => { if (!online) setDoubt(Date.now()); }, [online]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const back = () => {
      const now = Date.now();
      if (document.visibilityState !== "visible" || !latest.current || now - latest.current <= 60_000) return;
      clearTimeout(timer);
      timer = setTimeout(() => setDoubt(now), 1000);
    };
    document.addEventListener("visibilitychange", back);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", back); };
  }, []);
  return online && !failed && at >= doubt;
}

/** 지금 인터넷에 연결돼 있는지. */
export function useOnline() {
  const [online, setOnline] = useState(() => navigator.onLine !== false);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine !== false);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  return online;
}

/**
 * 보고 있는 동안 상태(state)가 바뀌며 초점이 있던 단추가 사라지면 제목으로 초점을 옮긴다(V2-T18).
 * 그러지 않으면 초점이 문서 처음으로 돌아가 키보드와 화면 낭독기 사용자가 자리를 잃는다. 초점이 살아 있으면 건드리지 않는다.
 */
export function useKeepFocus(state: string, title: RefObject<HTMLElement | null>) {
  const last = useRef<Element | null>(null), was = useRef(state);
  useEffect(() => {
    const on = (e: FocusEvent) => { last.current = e.target as Element; };
    document.addEventListener("focusin", on);
    return () => document.removeEventListener("focusin", on);
  }, []);
  useLayoutEffect(() => {
    if (was.current === state) return;
    was.current = state;
    if (last.current && !last.current.isConnected && (!document.activeElement || document.activeElement === document.body)) title.current?.focus({ preventScroll: true });
  }, [state, title]);
}

/**
 * 대화창을 쓸 수 있을 때만 '물어보기' 줄을 보인다(웹 앱 개요의 ChatEntry와 같은 규칙).
 * onFail은 읽지 못했을 때의 값이다. 웹은 true를 주어 단추를 남기고, 펼친 대화창이 실패와 다시 불러오기를 보여 준다.
 */
export function useChatReady(api: ChatApi | undefined, app: string, incident: string | undefined, onFail = false) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setReady(false);
    if (!api || !incident) return;
    let live = true;
    api.thread(app, incident).then(t => { if (live) setReady(Boolean(t && (t.enabled || t.messages.length))); }, () => { if (live) setReady(onFail); });
    return () => { live = false; };
  }, [api, app, incident, onFail]);
  return ready;
}
