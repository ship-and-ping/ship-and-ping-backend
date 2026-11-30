import { useEffect, useRef, useState } from "react";
import { Icon } from "./ui";

export const deviceLogoutNotice = "이 기기에서 알림 내용은 가려지지만, 다시 로그인하기 전까지 '쉽앤핑 알림이 있어요' 표시가 올 수 있어요.";

export function LogoutButton({ logout, failed = false }: {
  logout: (deviceOnly?: boolean) => Promise<void>;
  failed?: boolean;
}) {
  const [error, setError] = useState(failed);
  const [busy, setBusy] = useState(false);
  const retry = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (error && !busy) retry.current?.focus();
  }, [error,busy]);
  async function attempt(deviceOnly = false) {
    setBusy(true);
    try {
      await logout(deviceOnly);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return <>
    {error && <p role="alert">로그아웃을 끝내지 못했어요. 인터넷 연결 후 다시 시도해 주세요.</p>}
    <button ref={retry} className="secondary" disabled={busy} onClick={() => attempt()}>
      <Icon name="out" />{busy ? "로그아웃하는 중" : error ? "다시 시도" : "로그아웃"}
    </button>
    {error && <>
      <p>{deviceLogoutNotice}</p>
      <button className="secondary" disabled={busy} onClick={() => attempt(true)}>
        그래도 이 기기에서 로그아웃
      </button>
    </>}
  </>;
}
