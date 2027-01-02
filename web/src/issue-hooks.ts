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
