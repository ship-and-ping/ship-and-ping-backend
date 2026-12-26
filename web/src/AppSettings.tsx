import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { CurrentAppName, LoadingRows } from "./Layout";
import { Copy } from "./Connect";
import { DrawCheck, ErrorState, GroupList, GroupRow, PageHead, TextField } from "./ui";
import { failureText } from "./net";
import { AiConnection } from "./AiConnection";
import { GithubConnect } from "./GithubConnect";
import { OriginLockPanel } from "./OriginLock";
import { useToast } from "./Toast";
import { displayText, sanitizeRoute } from "./normalize";
import { cleanFeatureField } from "./deep";
import { isStrong } from "./issue-prompt";
import { appAddressLabel, appAddressSettingsHelp, buildReplacementPrompt, keyWarning, validateApp } from "./domain";
import type { Gateway, KeySummary, Label, Snapshot } from "./data";

export function AppSettings({ api }: { api: Gateway }) {
  const { id = "" } = useParams();
  return <Settings key={id} id={id} api={api} />;
}

function Settings({ api, id }: { api: Gateway; id: string }) {
  const navigate = useNavigate();
  const setHeading = useContext(CurrentAppName);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [keys, setKeys] = useState<KeySummary[]>([]);
  const [attempt, reload] = useState(0);
  const [error, setError] = useState("");
  const showToast = useToast();
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [infoState, setInfoState] = useState<"idle" | "saving" | "saved">("idle");
  useEffect(() => {
    if (infoState !== "saved") return;
    const timer = setTimeout(() => setInfoState("idle"), 1500);
    return () => clearTimeout(timer);
  }, [infoState]);
  const [confirmation, setConfirmation] = useState("");
  const [deletion, setDeletion] = useState<"ready" | "pending" | "failed">("ready");
  const retryDelete = useRef<HTMLButtonElement>(null);
  const feedback = useRef<HTMLParagraphElement>(null);
  const loadFailed = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (busy) return;
    if (deletion === "failed") retryDelete.current?.focus();
    // 첫 불러오기 실패는 공통 오류 부품의 제목(h2)으로, 변경 실패는 양식 위 한 줄로 초점을 옮긴다.
    else if (error) (feedback.current ?? loadFailed.current)?.focus();
  }, [busy, deletion, error]);
  const [issued, setIssued] = useState<Partial<Record<KeySummary["kind"], {
    raw: string;
    copied: boolean;
  }>>>({});
  useEffect(() => {
    let active = true;
    Promise.all([api.snapshot(id), api.appKeys(id)])
      .then(([next, rows]) => {
        if (!active) return;
        setSnapshot(next);
        setHeading(next.app);
        setName(displayText(next.app.name));
        setUrl(displayText(next.app.url ?? ""));
        setKeys(rows);
      })
      .catch((cause) => {
        if (active) setError(failureText(cause, undefined, "app-settings.load"));
      });
    return () => {
      active = false;
    };
  }, [api, id, attempt, setHeading]);
  useEffect(() => {
    if (!Object.values(issued).some(key => !key.copied)) return;
    function unload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "";
    }
    function leave(event: MouseEvent) {
      const link = (event.target as Element).closest("a[href]");
      if (
        link &&
        !window.confirm("키를 아직 복사하지 않았어요. 화면을 떠날까요?")
      ) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
    window.addEventListener("beforeunload", unload);
    document.addEventListener("click", leave, true);
    return () => {
      window.removeEventListener("beforeunload", unload);
      document.removeEventListener("click", leave, true);
    };
  }, [issued]);
  async function change(work: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch {
      setError("변경을 마치지 못했어요. 다시 시도해 주세요.");
    } finally {
      setBusy(false);
    }
  }
  const visible = displayText(snapshot?.app.name ?? "");
  const deleteDisabled = busy || !confirmation || confirmation !== visible;
  return (
    // B4 앱 설정(T173): 판 안 상자 없이 구역 제목(19)으로 나누고, 강조 단추는 '앱 정보 저장' 하나. 앱 삭제는 선 하나 아래
    // T182(시안 추천): 입력하는 곳은 칸 안 이름표 입력칸(A), 다음 화면으로 가거나 켜고 끄는 곳은 묶음 목록 줄(B)
    <div className="sp-body narrow sp-flat sp-clay appset-page">
      <PageHead title="앱 설정" app={snapshot ? { id, name: snapshot.app.name } : undefined} trail={[["앱 설정"]]} />
      {/* 불러오기 실패는 다른 화면과 같은 공통 오류 부품으로(T148 제안 P1). 변경 실패는 양식 위 한 줄 그대로. */}
      {error && !snapshot && (
        <ErrorState level="h2" headingRef={loadFailed} title="앱 설정을 불러오지 못했어요" detail={error} retry={() => {
          setError("");
          reload(attempt + 1);
        }} />
      )}
      {error && snapshot && (
        <p role="alert" ref={feedback} tabIndex={-1}>
          {error}
        </p>
      )}
      {!snapshot && !error && <LoadingRows>앱 설정을 불러오는 중이에요.</LoadingRows>}
      {snapshot && (
        <fieldset className="settings-sections" disabled={busy}>
          <section className="panel">
            <h2>앱 정보</h2>
            <div className="sp-form-stack">
              <TextField id="appset-name" label="앱 이름" value={name} onChange={setName} />
              <TextField id="appset-url" label={appAddressLabel} optional="선택" type="url" placeholder="https://" value={url}
                onChange={setUrl} help={appAddressSettingsHelp} />
            </div>
            {/* 저장 버튼: 저장 중 → 체크와 저장했어요 → 원래 글자(T182). 같은 말의 토스트는 띄우지 않고 낭독기에는 상태 줄로 알린다 */}
            <div className="sp-form-actions">
            <button
              data-state={infoState}
              aria-busy={infoState === "saving"}
              onClick={() =>
                change(async () => {
                  const nextName =
                    name === visible ? snapshot.app.name : name.trim();
                  const nextUrl =
                    url === displayText(snapshot.app.url ?? "")
                      ? (snapshot.app.url ?? "")
                      : url.trim();
                  const invalid = validateApp(nextName, nextUrl);
                  if (invalid.name || invalid.url) {
                    setError(invalid.name || invalid.url || "");
                    return;
                  }
                  setInfoState("saving");
                  try {
                    await api.editApp(id, nextName, nextUrl);
                  } catch (cause) {
                    setInfoState("idle");
                    throw cause;
                  }
                  setInfoState("saved");
                  const app = { ...snapshot.app, name: nextName, url: nextUrl };
                  setSnapshot({ ...snapshot, app });
                  setHeading(app);
                  setName(displayText(nextName));
                  setUrl(displayText(nextUrl));
                  setConfirmation("");
                  setDeletion("ready");
                })
              }
            >
              {infoState === "saving" ? "저장하는 중" : infoState === "saved" ? <><DrawCheck />저장했어요</> : "앱 정보 저장"}
            </button>
            <span role="status" className="sp-vh">{infoState === "saved" ? "앱 정보를 저장했어요." : ""}</span>
            </div>
          </section>
          {api.originLock && <OriginLockPanel app={id} api={api.originLock} />}
          <section className="panel">
            <h2>기능 이름표</h2>
            <p>AI가 붙인 이름이에요. 고칠 것만 고치세요.</p>
            <details className="sp-more">
              <summary>자세히</summary>
              <p>주소 형태가 200개를 넘으면 새 주소를 ‘기타’로 모아요.</p>
            </details>
            {!snapshot.labels.some((l) => l.hidden) && (
              <p>숨긴 기능이 없어요.</p>
            )}
            {snapshot.labels
              .filter((l) => l.method !== "*")
              .map((l) => (
                <LabelEditor
                  key={l.method + " " + l.route}
                  label={l}
                  save={(name, hidden) =>
                    change(async () => {
                      const updated = { ...l, name: name ?? l.name, hidden };
                      const skipped = await api.save(id, [{ ...l, name, hidden }]);
                      if (skipped.length) {
                        setError("주소 형태가 200개를 넘어 기타로 모았어요.");
                        return;
                      }
                      setSnapshot({
                        ...snapshot,
                        labels: snapshot.labels.map((row) =>
                          row === l ? updated : row,
                        ),
                      });
                      showToast({ kind: "success", title: "기능 이름표를 저장했어요." });
                    })
                  }
                />
              ))}
          </section>
          {(["pub", "srv"] as const).map((kind) => {
            const title = kind === "srv" ? "서버 키" : "수집 키";
            const fresh = issued[kind];
            const markCopied = () => setIssued(current => fresh && current[kind] === fresh
              ? { ...current, [kind]: { ...fresh, copied: true } } : current);
            return (
              <section className="panel" key={kind}>
                <h2>{title}</h2>
                <p>새 키를 만들면 이전 키는 24시간 뒤에 멈춰요.</p>
                <details className="sp-more">
                  <summary>자세히</summary>
                  <p>24시간 안에 새 키로 배포하세요. 폐기하면 최대 5분 안에 이 키로 기록 받기가 멈춰요.</p>
                </details>
                {keys.some((k) => k.kind === kind) && <GroupList>{keys
                  .filter((k) => k.kind === kind)
                  .map((k) => (
                    <GroupRow key={k.id}
                      label={<code>{displayText(k.prefix, "key-prefix")}····</code>}
                      sub={k.expires_at && <>교체 중 · {new Date(k.expires_at).toLocaleString("ko-KR")}까지</>}
                      control={<button
                        className="sp-textbtn is-bad"
                        onClick={() => {
                          if (
                            window.confirm(
                              "폐기하면 최대 5분 안에 이 키로 기록 받기가 멈춰요. 폐기할까요?",
                            )
                          )
                            void change(async () => {
                              await api.revokeKey(id, k.id);
                              setKeys(keys.filter((row) => row.id !== k.id));
                              if (!k.expires_at) setIssued(current => {
                                const next = {...current};
                                delete next[k.kind];
                                return next;
                              });
                              showToast({ kind: "success", title: "키를 폐기했어요." });
                            });
                        }}
                      >
                        폐기
                      </button>}
                    />
                  ))}</GroupList>}
                <button
                  className="secondary"
                  onClick={() => {
                    if (
                      window.confirm(
                        "새 키를 만들면 이전 키는 24시간 뒤에 멈춰요. 재발급할까요?",
                      )
                    )
                      void change(async () => {
                        const raw = await api.issue(id, kind);
                        setIssued(current => ({...current,[kind]:{raw,copied:false}}));
                        setKeys(await api.appKeys(id));
                        showToast({ kind: "success", title: title + "를 재발급했어요.", detail: "새 키를 복사해 주세요." });
                      });
                  }}
                >
                  {title} 재발급
                </button>
                {fresh && (
                  <div className="key-instructions" key={fresh.raw}>
                    <h3>새 키로 교체하기</h3>
                    <p>이 화면을 떠나면 새 키를 다시 볼 수 없어요.</p>
                    <ol>
                      <li>아래 요청문을 복사해 내 코딩 AI에 붙여 넣어요.</li>
                      <li>안내에 따라 로컬과 배포 환경의 키를 바꿔요.</li>
                      <li>앱을 다시 배포하거나 재시작해요.</li>
                    </ol>
                    <p className="key-notice">{keyWarning}</p>
                    <Copy text={buildReplacementPrompt(fresh.raw)} title="키 교체 요청문 복사(새 키 포함)"
                      previewKey={fresh.raw} onCopy={markCopied} />
                    <p>직접 설정하려면 새 키만 복사하세요.</p>
                    <Copy text={fresh.raw} title={title + " 복사"} secret onCopy={markCopied} />
                  </div>
                )}
              </section>
            );
          })}
          <section className="panel">
            <h2>서버와 바깥 확인</h2>
            <p>앱 프로필과 추가 연결 요청문은 서버 상태에서, 바깥에서 확인할 주소는 외부 확인에서 관리해요.</p>
            {/* 다음 화면으로 가는 곳은 묶음 목록의 줄(시안 추천 B) */}
            <GroupList>
              <GroupRow label="서버 상태와 앱 프로필 보기" to={"/apps/" + encodeURIComponent(id) + "/server"} />
              <GroupRow label="외부 확인 주소 관리" to={"/apps/" + encodeURIComponent(id) + "/probes"} />
            </GroupList>
          </section>
          {api.aiKeys && <AiConnection app={id} api={api.aiKeys} />}
          {api.github && <GithubConnect app={id} api={api.github} />}
          {api.aiReport && <section className="panel" aria-labelledby="ai-activity-title">
            <h2 id="ai-activity-title">AI 활동 기록</h2>
            <p>AI가 읽은 파일, AI에게 보낸 때, 붙인 보고서를 모두 기록해요. 여기서 AI 조사를 바로 끌 수도 있어요.</p>
            <GroupList><GroupRow label="AI 활동 기록 보기" to={"/apps/" + encodeURIComponent(id) + "/ai-activity"} /></GroupList>
          </section>}
          <section className="panel sp-danger">
            <h2>앱 삭제</h2>
            <p>모든 기록이 바로 지워지고 되돌릴 수 없어요.</p>
            <p>
              “{visible}”를 똑같이 적어 주세요.{" "}
              {visible.includes("[가림]")
                ? "이름 일부가 [가림]으로 가려져 있어요. 화면에 보이는 그대로([가림] 포함) 입력해 주세요."
                : "화면에 보이는 그대로 입력해 주세요."}
            </p>
            <TextField id="appset-delete" label="앱 이름 다시 입력" autoComplete="off" value={confirmation}
              disabled={deletion !== "ready"} onChange={setConfirmation} />
            <button
              className="secondary danger"
              ref={retryDelete}
              disabled={deleteDisabled}
              aria-disabled={deleteDisabled}
              onClick={() =>
                change(async () => {
                  setDeletion("pending");
                  try {
                    await api.removeApp(id);
                  } catch {
                    setDeletion("failed");
                    throw Error("delete failed");
                  }
                  navigate("/apps", { replace: true });
                })
              }
            >
              {deletion === "failed" ? "다시 시도" : deletion === "pending" ? "앱 삭제 중" : "앱 삭제"}
            </button>
          </section>
        </fieldset>
      )}
    </div>
  );
}

function LabelEditor({
  label,
  save,
}: {
  label: Label;
  save: (name: string | undefined, hidden: boolean) => Promise<void>;
}) {
  const id = useId();
  const shown = displayText(label.name);
  const [name, setName] = useState(shown.includes("[가림]") ? "" : shown);
  const safeName = cleanFeatureField(name);
  const invalid = !safeName || safeName.includes("[가림]") || safeName === "이름 없는 기능"
    || [...safeName].length > 40 || isStrong(safeName);
  return (
    <div>
      <TextField id={"label-" + id} label={<>{displayText(label.method)} {displayText(sanitizeRoute(label.route))}{" "}기능 이름</>}
        value={name} placeholder="이름 없는 기능" onChange={setName} />
      {shown.includes("[가림]") && <p>가려진 내용이 있어요. 새 기능 이름을 입력해 주세요.</p>}
      <div className="actions">
        <button
          className="secondary"
          disabled={invalid || safeName === shown}
          onClick={() => save(safeName, label.hidden)}
        >
          이름 저장
        </button>
        <button
          className="secondary"
          onClick={() => save(undefined, !label.hidden)}
        >
          {label.hidden ? "숨긴 기능 되살리기" : "기능 숨기기"}
        </button>
      </div>
    </div>
  );
}
