import { useEffect, useState } from "react";
import type { Gateway, OriginLock } from "./data";
import { maxAllowedOrigins, originLockCopy, parseAllowedOrigins } from "./domain";
import { useToast } from "./Toast";

// 앱 설정의 '이 웹 주소에서 온 기록만 받기'(기본 꺼짐). 앱 정보의 앱 주소와는 따로 저장한다.
export function OriginLockPanel({ app, api }: { app: string; api: NonNullable<Gateway["originLock"]> }) {
  const showToast = useToast();
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    api.get(app)
      .then((lock) => {
        if (!active) return;
        setEnabled(lock.enabled);
        setText(lock.origins.join("\n"));
        setLoaded(true);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [api, app]);
  async function save() {
    const parsed = parseAllowedOrigins(text);
    if (parsed.error) return setError(parsed.error);
    if (enabled && !parsed.origins.length) return setError("받을 웹 주소를 하나 이상 적어 주세요.");
    const lock: OriginLock = { enabled, origins: parsed.origins };
    setBusy(true);
    setError("");
    try {
      await api.save(app, lock);
      setText(lock.origins.join("\n"));
      showToast({ kind: "success", title: "기록 받는 웹 주소 설정을 저장했어요." });
    } catch {
      setError("저장하지 못했어요. 다시 시도해 주세요.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel">
      <h2>기록 받는 웹 주소</h2>
      <p>{originLockCopy.intro}</p>
      {failed ? (
        <p role="alert">이 설정을 불러오지 못했어요.</p>
      ) : !loaded ? (
        <p role="status">불러오는 중</p>
      ) : (
        <>
          <label className="check">
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            이 웹 주소에서 온 기록만 받기
          </label>
          <label>
            허용할 웹 주소 (한 줄에 하나, 최대 {maxAllowedOrigins}개)
            <textarea
              rows={3}
              aria-describedby="origin-lock-help"
              placeholder={"https://example.com\nhttps://www.example.com"}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </label>
          <small id="origin-lock-help">{originLockCopy.help}</small>
          <p className="key-notice">{originLockCopy.warning}</p>
          {error && <p role="alert">{error}</p>}
          <button disabled={busy} onClick={() => void save()}>
            웹 주소 설정 저장
          </button>
        </>
      )}
    </section>
  );
}
