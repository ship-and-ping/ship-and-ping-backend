import { useEffect, useState } from "react";
import type { Gateway, OriginLock } from "./data";
import { maxAllowedOrigins, originLockCopy, parseAllowedOrigins } from "./domain";
import { useToast } from "./Toast";
import { GroupList, GroupRow, TextField } from "./ui";

// 앱 설정의 '이 웹 주소에서 온 기록만 받기'(기본 꺼짐). 앱 정보의 앱 주소와는 따로 저장한다.
export function OriginLockPanel({ app, api }: { app: string; api: NonNullable<Gateway["originLock"]> }) {
  const showToast = useToast();
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [savedOrigins, setSavedOrigins] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    api.get(app)
      .then((lock) => {
        if (!active) return;
        setEnabled(lock.enabled);
        setText(lock.origins.join("\n"));
        setSavedOrigins(lock.origins);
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
    // 켤 때만 형식이 막는다. 끌 때는 목록을 쓰지 않으므로 끄기는 저장하고, 잘못된 목록 대신 저장된 목록을 그대로 둔다.
    if (parsed.error && enabled) return setError(parsed.error);
    if (enabled && !parsed.origins.length) return setError("받을 웹 주소를 하나 이상 적어 주세요.");
    const keepSaved = Boolean(parsed.error);
    const lock: OriginLock = { enabled, origins: keepSaved ? savedOrigins : parsed.origins };
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api.save(app, lock);
      setSavedOrigins(lock.origins);
      if (keepSaved) setNotice(`설정을 껐어요. ${parsed.error} 목록은 바꾸지 않았어요.`);
      else setText(lock.origins.join("\n"));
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
      <p>{originLockCopy.lead}</p>
      {failed ? (
        <p role="alert">이 설정을 불러오지 못했어요.</p>
      ) : !loaded ? (
        <p role="status">불러오는 중이에요.</p>
      ) : (
        <>
          {/* T182(시안 추천 B): 켜고 끄는 곳은 묶음 목록 줄의 스위치, 적는 곳은 칸 안 이름표 입력칸 */}
          <GroupList>
            <GroupRow label="이 웹 주소에서 온 기록만 받기" htmlFor="origin-lock-on"
              control={<input id="origin-lock-on" className="sp-switch" type="checkbox" checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)} />} />
          </GroupList>
          <TextField id="origin-lock" multiline label="허용할 웹 주소" optional={`한 줄에 하나, 최대 ${maxAllowedOrigins}개`}
            placeholder={"https://example.com\nhttps://www.example.com"} value={text} onChange={setText}
            help={<>{originLockCopy.helpLine} {originLockCopy.warningLine}</>} />
          {/* 긴 설명은 접어 둔다(시안 추천: 문단은 첫 문장만) */}
          <details className="sp-more">
            <summary>자세히</summary>
            <p>{originLockCopy.intro}</p>
            <p>{originLockCopy.help}</p>
            <p>{originLockCopy.warning}</p>
          </details>
          {error && <p role="alert">{error}</p>}
          {notice && <p role="status">{notice}</p>}
          <button className="secondary" disabled={busy} onClick={() => void save()}>
            웹 주소 설정 저장
          </button>
        </>
      )}
    </section>
  );
}
