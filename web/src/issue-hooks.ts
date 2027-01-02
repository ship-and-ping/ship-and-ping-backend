/** 앱과 웹의 문제 화면이 함께 쓰는 상태 읽기. */
import { useEffect, useState } from "react";
import type { ChatApi } from "./chat-api";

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

/** 대화창을 쓸 수 있을 때만 '물어보기' 줄을 보인다(웹 앱 개요의 ChatEntry와 같은 규칙). */
export function useChatReady(api: ChatApi | undefined, app: string, incident: string | undefined) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setReady(false);
    if (!api || !incident) return;
    let live = true;
    api.thread(app, incident).then(t => { if (live) setReady(Boolean(t && (t.enabled || t.messages.length))); }, () => undefined);
    return () => { live = false; };
  }, [api, app, incident]);
  return ready;
}
