import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Link } from "react-router-dom";
import type { Gateway, Label, Snapshot } from "./data";
import { buildConnectPrompt, connectRestriction, keyNotice, publicKeyOriginNotice, validateApp } from "./domain";
import { appStacks, type AppStack } from "./stack-prompt";
import { displayText, sanitizeRoute } from "./normalize";
import { Hero, CurrentAppName, LoadingRows } from "./Layout";
import { useToast } from "./Toast";
import { DrawCheck, PageHead, Segmented, TextField } from "./ui";
import { ConnectSteps, useConnectProgress } from "./ConnectSteps";
import { sheepSize } from "./sheep-size";
import { cleanFeatureField } from "./deep";
import { isStrong } from "./issue-prompt";

function copyWithEvent(text: string) {
  let written = false;
  const handler = (event: ClipboardEvent) => {
    if (event.clipboardData) {
      event.clipboardData.setData("text/plain", text);
      event.preventDefault();
      written = true;
    }
  };
  document.addEventListener("copy", handler);
  try {
    return document.execCommand?.("copy") && written;
  } catch {
    return false;
  } finally {
    document.removeEventListener("copy", handler);
  }
}

/** 키가 든 요청문을 복사하기 전에 읽는 안내: 붙여 넣어도 되는 이유와 조심할 점. */
export function KeyNotice() {
  return (
    <div className="key-notice">
      <p><strong>{keyNotice.title}</strong></p>
      <p>{keyNotice.reason}</p>
      <p>{keyNotice.care}</p>
    </div>
  );
}

export function Copy({
  text,
  title,
  secret = false,
  previewKey,
  onCopy,
  compact = false,
  successMessage,
  variant,
  label,
  startFailed = false,
  onReset,
  onFail,
  look = false,
  swap,
}: {
  text: string | (() => Promise<string>);
  title: string;
  secret?: boolean;
  previewKey?: string;
  /** 복사가 성공했을 때 부른다. 자동 복사가 막혀 전문 칸에서 손으로 복사했을 때도 부른다. */
  /** byHand: 단추가 아니라 전문 칸에서 손으로 복사했다. 이때는 단추가 바뀌지 않아 onReset도 오지 않는다. */
  onCopy?: (byHand?: boolean) => void;
  compact?: boolean;
  /** 다음 행동 안내가 따로 있을 때만 준다. 주면 복사 뒤 토스트로 알린다. */
  successMessage?: string;
  /** "text": 줄 목록 안에서 쓰는 글자 단추(진한 단추는 화면에 하나만 둔다). */
  variant?: "text";
  /** 같은 글자의 단추가 여러 개일 때 화면 낭독기가 구분할 이름. */
  label?: string;
  /** 다른 자리의 같은 단추에서 자동 복사가 막혔을 때, 막힌 상태(전문 칸 열림)로 시작한다. */
  startFailed?: boolean;
  /** 복사했다는 표시가 원래 단추로 돌아올 때 부른다. */
  onReset?: () => void;
  /** 자동 복사가 막혀 전문 칸을 열 때 부른다. */
  onFail?: () => void;
  /** 그 화면의 할 일 단추. 포인터가 없을 때 양이 이 단추 쪽을 본다(Sheep.tsx, data-sheep-look). */
  look?: boolean;
  /**
   * 앱 모드 문제 화면(V2-T16): 복사되면 단추 글자가 이 글과 체크로 바뀌었다 돌아온다. 두 글을 겹쳐 두고 CSS로 바꾸며,
   * 바뀐 동안에도 다시 누르면 다시 복사한다.
   */
  swap?: string;
}) {
  const [state, setState] = useState<"ready" | "busy" | "done" | "fail" | "revealed" | "unavailable">(
    startFailed ? "fail" : "ready",
  );
  const showToast = useToast();
  const area = useRef<HTMLTextAreaElement>(null);
  const copyButton = useRef<HTMLButtonElement>(null);
  const fallbackOpen = state === "fail" || state === "revealed";
  const locked = useRef(false);
  const [times, setTimes] = useState(0);
  // 막힌 상태로 시작하면 안내가 처음부터 글을 가진 status라 낭독기가 놓칠 수 있어, 초점을 받는 전문 칸의 설명으로 이어 읽힌다(T172 수정 2).
  const reset = useRef(onReset);
  useEffect(() => { reset.current = onReset; }, [onReset]);
  const noticeId = useId();
  const [loadedText, setLoadedText] = useState("");
  const content = typeof text === "string" ? text : loadedText;
  const preview = previewKey
    ? content.replaceAll(previewKey, "••••")
    : content;
  useEffect(() => {
    if (state !== "done") return;
    const timer = setTimeout(() => {
      locked.current = false;
      setState("ready");
      reset.current?.();
    }, swap ? 2400 : 1500);
    return () => clearTimeout(timer);
  }, [state, swap, times]);
  useEffect(() => {
    if (state === "revealed" || (state === "fail" && !previewKey)) {
      area.current?.focus();
      area.current?.select();
    }
  }, [state, previewKey]);
  async function copy() {
    if (locked.current) return;
    locked.current = true;
    // 이미 막힌 상태에서 다시 누르면 상태를 한 번 바꿔야 또 막혔을 때 전문 칸이 다시 초점을 받고 선택된다
    if (!swap || state === "fail") setState("busy");
    let value: string;
    if (typeof text === "function") {
      try {
        value = await text();
        setLoadedText(value);
      } catch {
        locked.current = false;
        setState("unavailable");
        return;
      }
    } else value = text;
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      if (!copyWithEvent(value)) {
        locked.current = false;
        setState("fail");
        onFail?.();
        return;
      }
    }
    setState("done");
    if (swap) { locked.current = false; setTimes(n => n + 1); }
    // 복사 완료는 단추 글자("복사했어요")로 알린다(패턴 31). 토스트는 키처럼 다음 행동이 다를 때만 띄워 같은 말을 두 번 하지 않는다.
    if (secret || successMessage) showToast({ kind: "success", title: "복사했어요", detail: successMessage ?? "배포 설정에 넣으세요." });
    onCopy?.();
  }
  return (
    <div className="sp-copy">
      <button
        ref={copyButton}
        className={variant === "text" ? "sp-textbtn" : secret ? "secondary" : undefined}
        aria-label={label && state !== "done" ? label : undefined}
        data-state={state}
        data-sheep-look={look ? "" : undefined}
        aria-busy={state === "busy"}
        aria-disabled={state === "busy" || (state === "done" && !swap)}
        onClick={copy}
      >
        {/* 복사 완료는 체크가 그려지며 1.5초 '복사했어요'로 바뀌었다 돌아온다(T182). 같은 말의 토스트는 겹쳐 띄우지 않는다 */}
        {swap && !fallbackOpen ? <>
          <span className="sp-swap-one" aria-hidden={state === "done" || undefined}>{title}</span>
          <span className="sp-swap-two" aria-hidden={state !== "done" || undefined}><DrawCheck />{swap}</span>
        </> : state === "done"
          ? <><DrawCheck />복사했어요</>
          : fallbackOpen
            ? "다시 복사"
            : state === "busy" ? "복사하는 중" : title}
      </button>
      <span role="status" id={noticeId}>
        {fallbackOpen
            ? "자동 복사가 막혔어요. 주소창 옆 사이트 설정에서 클립보드 권한을 허용한 뒤 다시 복사해 주세요."
            : state === "unavailable" ? "문제 기록을 불러오지 못했어요. 다시 눌러 주세요."
            : state === "done" && !secret && !successMessage ? <span className="sp-vh">복사했어요. 코딩 AI 대화창에 붙여 넣으세요.</span>
            : ""}
      </span>
      {fallbackOpen && previewKey && (
        <>
          <p>화면을 공유 중이라면 먼저 공유를 멈춰 주세요. 이 글에는 앱 키가 들어 있어요.</p>
          <div className="actions">
            {state === "fail" && (
              <button type="button" className="secondary" onClick={() => setState("revealed")}>키 포함해서 보기</button>
            )}
            <button type="button" className="secondary" onClick={() => {
              setState("ready");
              copyButton.current?.focus();
            }}>닫기</button>
          </div>
        </>
      )}
      {!secret && (!compact || fallbackOpen) && (
        <textarea
          aria-label={title + " 전문"}
          aria-describedby={fallbackOpen ? noticeId : undefined}
          ref={area}
          className="preview"
          readOnly
          value={state === "revealed" ? content : preview}
          onFocus={(e) => {
            if (fallbackOpen) e.target.select();
          }}
          onClick={(e) => {
            if (fallbackOpen) e.currentTarget.select();
          }}
          onCopy={() => {
            // 자동 복사가 막혀 전문 칸에서 손으로 복사했다(T182 수정 2). 키가 가려진 미리 보기를 복사한 것은 치지 않는다.
            if (state === "revealed" || (state === "fail" && !previewKey)) onCopy?.(true);
          }}
        />
      )}
    </div>
  );
}

/**
 * 연결하기 머리의 '이름 고치기'(T189). 저절로 만든 '내 첫 앱' 이름을 그 자리에서 고친다.
 * 앱 설정의 이름 저장(editApp)과 같은 API·같은 검사(1~40자)를 쓰고, 저장이 실제로 끝난 뒤에만 '저장했어요'를 보인다.
 */
function NameEdit({ api, id, app, saved }: {
  api: Gateway; id: string; app: Snapshot["app"]; saved: (name: string) => void;
}) {
  const visible = displayText(app.name);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(visible);
  const [invalid, setInvalid] = useState("");
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const backToButton = useRef(false);
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(false), 1500);
    return () => clearTimeout(timer);
  }, [done]);
  useLayoutEffect(() => {
    if (open || !backToButton.current) return;
    backToButton.current = false;
    button.current?.focus();
  }, [open]);
  function close() {
    backToButton.current = true;
    setOpen(false);
  }
  // 취소와 같다: 저장하지 않고 이전 이름으로 돌려 닫고 초점은 '이름 고치기' 단추로 간다. 저장하는 중에는 취소 단추처럼 막는다.
  function escape(e: KeyboardEvent) {
    if (e.key !== "Escape" || busy) return;
    e.preventDefault();
    e.stopPropagation();
    setName(visible);
    setInvalid("");
    setFailed(false);
    close();
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    // 가린 글자([가림])를 그대로 두면 원래 이름을 지킨다(앱 설정과 같다).
    const next = name === visible ? app.name : name.trim();
    const issue = validateApp(next, "").name;
    setFailed(false);
    if (issue) {
      setInvalid(issue);
      return;
    }
    setInvalid("");
    if (next === app.name) {
      close();
      return;
    }
    setBusy(true);
    try {
      await api.editApp(id, next, app.url ?? "");
    } catch {
      setFailed(true);
      setBusy(false);
      return;
    }
    setBusy(false);
    saved(next);
    setDone(true);
    close();
  }
  return <div className="connect-name">
    {open ? (
      <form className="connect-name-form sp-form-stack" noValidate onSubmit={submit} onKeyDown={escape} aria-busy={busy}>
        <TextField id="connect-app-name" label="앱 이름" required value={name} onChange={setName} autoFocus
          error={invalid || undefined} help="1~40자로 적어 주세요." disabled={busy} />
        {failed && <p role="alert">이름을 저장하지 못했어요. 고친 이름은 그대로예요. 다시 저장해 주세요.</p>}
        <div className="sp-form-actions">
          <button type="button" className="sp-textbtn" disabled={busy} onClick={close}>취소</button>
          <button className="secondary" disabled={busy} aria-busy={busy}>{busy ? "저장하는 중" : "이름 저장"}</button>
        </div>
      </form>
    ) : <>
      {done && <span className="sp-row-saved" aria-hidden="true"><DrawCheck />저장했어요</span>}
      <button ref={button} className="sp-textbtn" onClick={() => {
        setName(visible);
        setInvalid("");
        setFailed(false);
        setOpen(true);
      }}>이름 고치기</button>
    </>}
    <span role="status" className="sp-vh">{done ? "앱 이름을 저장했어요." : ""}</span>
  </div>;
}

export function Connect({
  api,
  id,
  ingest,
  initialKey,
}: {
  api: Gateway;
  id: string;
  ingest: string;
  initialKey?: string;
}) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const setAppName = useContext(CurrentAppName);
  const appName = snapshot?.app.name;
  useEffect(() => {
    if (appName !== undefined) setAppName({ id, name: appName });
  }, [appName, id, setAppName]);
  const [pollError, setPollError] = useState(false);
  const revision = useRef(0);
  const [error, setError] = useState("");
  const [pub, setPub] = useState(initialKey);
  const [server, setServer] = useState("");
  // T182(시안 추천): '내 앱 종류' 고르기 상자와 '브라우저만/서버 있음' 단추 둘이 같은 결정을 두 번 물었다. 한 줄 선택 하나로 합친다.
  // 먼저 기록을 보내는 곳(브라우저만 = '브라우저만 / Supabase 직접 호출', 서버 있음 = 서버 키)을 고르고, 서버 있음일 때만 서버 언어를 한 번 더 고른다.
  // 고르기 전에는 요청문을 내지 않는다.
  const [kind, setKind] = useState<"pub" | "srv">();
  const [serverStack, setServerStack] = useState<AppStack>("unknown");
  const stack: AppStack = kind === "pub" ? "browser" : serverStack;
  // T90: 서버 언어를 기본값(잘 모르겠어요)으로 둔 채 복사하는 일이 많았다. 막지는 않고 복사할 때 알린다.
  const [stackChosen, setStackChosen] = useState(false);
  const [copiedUnchosen, setCopiedUnchosen] = useState(false);
  const unchosen = kind === "srv" && !stackChosen;
  const remindStack = copiedUnchosen && unchosen;
  const appKey = kind === "pub" ? pub : kind === "srv" ? server : "";
  const keyTitle = kind === "pub" ? "수집 키" : "서버 키";
  const [busy, setBusy] = useState(false);
  const progress = useConnectProgress(id);
  const [edits, setEdits] = useState<Record<string, Partial<Pick<Label, "name" | "hidden">>>>({});
  const showToast = useToast();
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const started = revision.current;
        const result = await api.snapshot(id);
        if (active && started === revision.current) {
          setSnapshot({
            ...result,
            labels: result.labels.map((label) => ({ ...label, name: displayText(label.name) })),
          });
          setPollError(false);
        }
      } catch {
        if (active) setPollError(true);
      } finally {
        if (active) timer = setTimeout(poll, 5000);
      }
    }
    void poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [id, api]);
  async function issue(kind: "pub" | "srv") {
    setBusy(true);
    setError("");
    try {
      const key = await api.issue(id, kind);
      if (kind === "pub") setPub(key);
      else setServer(key);
    } catch {
      setError("키를 만들지 못했어요. 다시 시도해 주세요.");
    } finally {
      setBusy(false);
    }
  }
  const identity = (l: Pick<Label, "method" | "route">) => l.method + " " + l.route;
  const labels = snapshot?.labels ?? [];
  const groups: Record<string, Label[]> = {
    "찾은 기능": [],
    "이름 없는 기능": [],
    기타: [],
    "숨긴 기능": [],
  };
  for (const label of labels) {
    const group = label.hidden
      ? "숨긴 기능"
      : label.method === "*"
        ? "기타"
        : label.name && label.name !== "이름 없는 기능"
          ? "찾은 기능"
          : "이름 없는 기능";
    groups[group].push(label);
  }
  const changes = labels.flatMap((original) => {
    const draft = edits[identity(original)];
    if (!draft) return [];
    const name = draft.name === undefined ? undefined : cleanFeatureField(draft.name);
    const renamed = name !== undefined && name !== original.name;
    const hidden = draft.hidden ?? original.hidden;
    if (!renamed && hidden === original.hidden) return [];
    return [{ ...original, hidden, name: renamed ? name : undefined }];
  });
  function change(l: Label, patch: Partial<Pick<Label, "name" | "hidden">>) {
    setEdits((prev) => ({
      ...prev,
      [identity(l)]: { ...prev[identity(l)], ...patch },
    }));
  }
  async function saveChanges() {
    setError("");
    if (changes.some(({ name }) => name !== undefined && (!name || name === "이름 없는 기능" || [...name].length > 40))) {
      setError("기능 이름을 1~40자로 입력해 주세요.");
      return;
    }
    if (changes.some(({ name }) => name !== undefined && isStrong(name))) {
      setError("지시처럼 보이는 문장은 넣을 수 없어요.");
      return;
    }
    setBusy(true);
    try {
      const skipped = new Set((await api.save(id, changes)).map(identity));
      const updated = new Map(changes.map((l) => [identity(l), l]));
      revision.current++;
      setSnapshot(
        (current) =>
          current && {
            ...current,
            labels: current.labels
              .filter((label) => !skipped.has(identity(label)))
              .map((label) => {
                const edit = updated.get(identity(label));
                return edit ? { ...label, hidden: edit.hidden, name: edit.name ?? label.name } : label;
              }),
          },
      );
      setEdits({});
      if (!skipped.size) showToast({ kind: "success", title: "변경사항을 저장했어요." });
      if (skipped.size) setError(`기능 이름표 ${skipped.size}개는 200개를 넘어 저장하지 못했어요.`);
    } catch {
      setError(
        "이름을 모두 저장하지 못했어요. 고친 이름은 그대로예요. 다시 확인해 주세요",
      );
    } finally {
      setBusy(false);
    }
  }
  const arrived = !!snapshot?.app.first_record_at;
  const late =
    snapshot &&
    !arrived &&
    Date.now() - Date.parse(snapshot.app.created_at) >= 1800000;
  return (
    // B4 연결하기(T173): 판 안 상자 없이 기다림 줄(양 + 글) → 구역 제목, 연결 4단계는 PC 오른쪽 칸(선 하나로 나눔)
    <div className="sp-page sp-flat sp-clay connect-page">
      <PageHead title="연결하기" app={snapshot ? { id, name: snapshot.app.name } : undefined} trail={[["연결하기"]]}
        tools={snapshot && <NameEdit api={api} id={id} app={snapshot.app} saved={(name) => {
          // 5초 확인이 저장 전 이름으로 덮지 않게 판을 하나 올린다(기능 이름표 저장과 같은 방법).
          revision.current++;
          setSnapshot((current) => current && { ...current, app: { ...current.app, name } });
        }} />} />
      {pollError && (
        <p role="alert">
          잠시 연결이 끊겼어요. 앱 접근 권한을 확인해 주세요. 5초 뒤 다시
          확인해요.
        </p>
      )}
      {snapshot && (
        <>
          <Hero
            title={arrived ? "기록이 도착했어요" : "첫 기록을 기다리고 있어요"}
            detail={
              arrived
                ? "기능 " + groups["찾은 기능"].length + "개를 찾았어요"
                : displayText(snapshot.app.name) +
                  "에서 보낸 기록을 5초마다 확인해요."
            }
            arrived={arrived}
            mood={arrived ? "relieved" : "waiting"}
            sheep={[sheepSize.connectPc, sheepSize.connectPhone]}
          />
          {(arrived || labels.length > 0) && (
            <section className="panel">
              <h2>기능 이름표</h2>
              <p>AI가 붙인 이름이에요. 고칠 것만 고치세요.</p>
              {/* T90: 기능 이름은 그 주소의 기록이 처음 올 때 목록에 생긴다(DB name_new_auto_feature). 이름만 보낸 주소는 아직 없다.
                  요청문은 API(브라우저는 저장·조회) 요청만 기록하게 하므로 서버가 그리는 페이지 주소(GET / 등)는 써 봐도 생기지 않을 수 있다(T90 수정1). */}
              <p className="stack-help">이름을 보낸 기능도 그 기능을 한 번 써서 기록이 와야 여기 보여요. 첫 화면(GET /)처럼 기록 대상이 아닌 페이지 주소는 써 봐도 목록에 안 나올 수 있어요.</p>
              {!labels.length && <p>기능 이름표를 기다리고 있어요.</p>}
              {Object.entries(groups).map(
                ([group, rows]) =>
                  rows.length > 0 && (
                    <div key={group}>
                      <h3>
                        {group} {rows.length}개
                      </h3>
                      {rows.map((original) => {
                        const l = { ...original, ...edits[identity(original)] };
                        const index = labels.indexOf(original) + 1;
                        return (
                          <fieldset
                            key={identity(l)}
                            disabled={busy || l.method === "*"}
                          >
                            <label>
                              기능 이름 {index}
                              <input
                                value={l.name}
                                placeholder="이름 없는 기능"
                                onChange={(e) =>
                                  change(l, { name: e.target.value })
                                }
                              />
                            </label>
                            <details>
                              <summary>주소 자세히</summary>
                              <code>{displayText(l.method)} {displayText(sanitizeRoute(l.route))}</code>
                            </details>
                            <label className="check">
                              <input
                                type="checkbox"
                                checked={l.hidden}
                                onChange={(e) =>
                                  change(l, { hidden: e.target.checked })
                                }
                              />
                              이 기능 숨기기
                            </label>
                          </fieldset>
                        );
                      })}
                    </div>
                  ),
              )}
              {/* 강조 단추는 화면에 하나(연결 요청문 복사). 이름표 저장은 보조 단추(T173) */}
              <button
                className="secondary"
                disabled={busy || !changes.length}
                onClick={saveChanges}
              >
                {busy ? "처리하는 중" : "변경사항 저장"}
              </button>
              <Link to={`/apps/${id}`}>앱 홈 보기</Link>
            </section>
          )}
          {/* T182(시안 추천): 연결 4단계를 왼쪽(휴대폰은 위) 세로 자리로 옮겨 순서를 먼저 보이게 한다 */}
          <div className="connect-split">
            <ConnectSteps progress={progress} arrived={arrived} chosen={!!kind}>
              {late && (
                <details open>
                  <summary>기록이 안 와요?</summary>
                  <p>
                    고친 코드를 배포했나요? 배포한 앱에서 기능을 한 번 써
                    봤나요?
                  </p>
                  <p>코딩 AI에 이 문장을 붙여 넣어 보세요.</p>
                  <Copy
                    title="확인 문장 복사"
                    text={`쉽앤핑 연결이 동작하는지 확인해 줘. 배포한 앱을 쓸 때 /v1/ingest 응답이 202인지 확인해 줘. 키 값은 출력하지 마.\n\n${connectRestriction}`}
                  />
                </details>
              )}
            </ConnectSteps>
            <section className="panel connect-main">
              <h2>연결 요청문</h2>
              {/* 기록을 보내는 곳이 이 구역에서 가장 먼저 보이게 설명보다 위에 둔다(T90 → T182 한 줄 선택). */}
              {/* 고르기 전(T182 수정 1): 아무것도 안 고른 한 줄 선택이 고장 난 듯 보이지 않게 '먼저 골라 주세요' 이름표와 테두리 강조.
                  이름표는 눈으로만 보인다. 낭독기에는 아래 도움말 줄(send-to-help)이 같은 뜻을 읽힌다. */}
              <div className="sp-seg-head">
                <p id="send-to-label" className="sp-seg-label">기록을 보내는 곳</p>
                {!kind && <span className="sp-seg-badge" aria-hidden="true">먼저 골라 주세요</span>}
              </div>
              <Segmented labelledBy="send-to-label" describedBy="send-to-help" disabled={busy}
                options={[["pub", "브라우저만"], ["srv", "서버 있음"]] as const} value={kind}
                onChange={next => setKind(next)} />
              {/* '복사할 수 없어요'는 미선택 복사 띠와 겹쳐 헷갈렸다. 고르기 전에만, 할 일로 말한다(T90 검수). */}
              <p id="send-to-help" className="sp-input-help">
                {!kind ? "브라우저만·서버 있음 중 하나를 고르면 요청문을 복사할 수 있어요. 휴대폰 앱이라면 서버 있음을 골라 주세요."
                  : kind === "pub" ? "Supabase를 직접 부르는 앱도 브라우저만이에요."
                  : "서버 언어를 한 번 더 골라 주세요."}
              </p>
              {kind === "srv" && <>
                <label className="stack-pick">
                  내 앱 종류
                  <select value={serverStack} disabled={busy} aria-describedby={remindStack ? "stack-help stack-remind" : "stack-help"}
                    onChange={e => {
                      setServerStack(e.target.value as AppStack);
                      setStackChosen(true);
                    }}>
                    {appStacks.filter(s => s.id !== "browser").map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
                  </select>
                </label>
                <p id="stack-help" className="sp-input-help">
                  고른 종류에 맞는 키와 설명만 요청문에 넣어요. 휴대폰 앱(플레이스토어·앱스토어)이라면 앱 서버에서 기록을 보내도록 서버 언어를 골라 주세요. 휴대폰 앱 코드는 바꾸지 않아도 돼요.
                </p>
                {remindStack && (
                  <p id="stack-remind" className="stack-remind">
                    아직 내 앱 종류를 고르지 않았어요. 복사한 요청문은 AI가 레포를 보고 종류를 판단해요.
                  </p>
                )}
              </>}
              {!kind ? null : appKey ? (
                <div className="key-instructions" key={stack}>
                  <KeyNotice />
                  {kind === "pub" && <p className="stack-help">{publicKeyOriginNotice}</p>}
                  <div className="connect-copy">
                    <Copy text={buildConnectPrompt(appKey, ingest, stack)} title="연결 요청문 복사(키 포함)"
                      previewKey={appKey} look
                      successMessage={unchosen ? "내 앱 종류를 고르지 않아 ‘잘 모르겠어요’로 만들었어요. 그대로 코딩 AI 대화창에 붙여 넣어도 되고, 앱 언어를 알면 위에서 고른 뒤 다시 복사하세요." : undefined}
                      onCopy={() => {
                        progress.markCopied();
                        if (unchosen) setCopiedUnchosen(true);
                      }} />
                    <Copy text={appKey} title={keyTitle + " 복사"} secret variant="text" />
                  </div>
                </div>
              ) : (
                <>
                  <p>키를 다시 받아야 해요. 새 키를 만들면 이전 키는 24시간 뒤에 멈춰요.</p>
                  <button disabled={busy} onClick={() => issue(kind)}>{keyTitle} 재발급</button>
                </>
              )}
            </section>
          </div>
        </>
      )}
      {!snapshot && !pollError && <LoadingRows>앱을 불러오는 중이에요.</LoadingRows>}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
