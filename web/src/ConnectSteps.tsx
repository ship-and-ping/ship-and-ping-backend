// 연결하기의 연결 4단계(T182, 시안 docs/design/inner-2026-12/index.html 추천 탭 보완판 cd2541e).
// 남음은 점선 동그라미, 지금은 강조색 실선과 굵은 글자, 끝남은 채운 동그라미 안 체크. 하나 하면 다음 단계로 강조가 옮겨 간다.
// 1단계: 요청문 복사 성공(자동 복사가 막혀 키 포함 전문 칸에서 손으로 복사한 것도 포함, T182 수정 2). 2·3단계: 앱이 알 방법이 없어 줄 끝 '했어요'로 사용자가 표시. 4단계: 첫 기록이 들어오면 저절로.
// 1~3단계 진행은 브라우저 저장소에 앱 id 키로 기억한다(DB 칼럼을 늘리지 않는다). 저장소가 막히면 이 화면 안에서만 기억한다.
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";

export const connectSteps = [
  ["연결 요청 복사", "요청문 복사 단추를 누르면 체크돼요"],
  ["코딩 AI 대화창에 붙여넣기", ""],
  ["바뀐 코드 확인 후 배포", ""],
  ["배포한 앱 한 번 써 보기", "첫 기록이 들어오면 저절로 체크돼요"],
] as const;
const word = { done: "끝남", now: "지금", todo: "남음" } as const;

type Progress = { copied: boolean; did: number };
export const connectStepsKey = (app: string) => "sp-connect-steps:" + app;

function read(app: string): Progress {
  try {
    const saved = JSON.parse(localStorage.getItem(connectStepsKey(app)) ?? "null") as Partial<Progress> | null;
    if (saved && typeof saved === "object")
      return { copied: saved.copied === true, did: Math.min(2, Math.max(0, Number(saved.did) || 0)) };
  } catch { /* 저장소가 막혔거나 값이 깨졌다: 처음부터 */ }
  return { copied: false, did: 0 };
}
function write(app: string, progress: Progress) {
  try {
    localStorage.setItem(connectStepsKey(app), JSON.stringify(progress));
  } catch { /* 이 화면 안에서만 기억 */ }
}

/** 이 앱의 1~3단계 진행. markCopied는 요청문 복사가 성공했을 때 부른다. */
export function useConnectProgress(app: string) {
  const [progress, setProgress] = useState(() => read(app));
  const update = useCallback((next: (current: Progress) => Progress) => setProgress(current => {
    const value = next(current);
    write(app, value);
    return value;
  }), [app]);
  const markCopied = useCallback(() => update(current => current.copied ? current : { ...current, copied: true }), [update]);
  const markDid = useCallback(() => update(current => current.copied ? { ...current, did: Math.min(2, current.did + 1) } : current), [update]);
  const reset = useCallback(() => update(() => ({ copied: false, did: 0 })), [update]);
  return { ...progress, markCopied, markDid, reset };
}

/** 지금 단계 번호(0부터). 첫 기록이 들어왔으면 4(모두 끝남): 기록이 왔다는 것이 앞 단계를 다 했다는 뜻이다. */
export function currentStep(progress: Progress, arrived: boolean) {
  if (arrived) return 4;
  if (!progress.copied) return 0;
  return 1 + progress.did;
}

/** 기록을 보내는 곳을 고르기 전에는 복사 단추가 없으니 1단계 설명이 그 단추 대신 고를 일을 말한다(T182 수정 1). */
export const chooseFirstHint = "먼저 기록을 보내는 곳을 골라 주세요";

export function ConnectSteps({ progress, arrived, chosen = true, children }: {
  progress: ReturnType<typeof useConnectProgress>; arrived: boolean; chosen?: boolean; children?: ReactNode;
}) {
  const now = currentStep(progress, arrived);
  const rail = useRef<HTMLElement>(null);
  const shown = useRef(now);
  const [live, setLive] = useState("");
  const moveFocus = useRef(false);
  const titleId = useId();
  useEffect(() => {
    const before = shown.current;
    shown.current = now;
    if (now === before) return;
    if (now > before)
      setLive(now < 4 ? `${now}단계 끝남. ${now + 1}단계 ${connectSteps[now][0]}, 지금.` : "4단계 끝남. 연결을 마쳤어요.");
    else setLive("처음부터. 1단계 " + connectSteps[0][0] + ", 지금.");
    if (!moveFocus.current) return;
    moveFocus.current = false;
    // '했어요'를 누르면 그 단추가 사라진다. 다음 '했어요'가 있으면 그리로, 없으면 단계 제목으로 초점을 옮겨 잃지 않는다.
    const next = rail.current?.querySelector<HTMLElement>(".sp-cstep-did") ?? rail.current?.querySelector<HTMLElement>("h2");
    next?.focus();
  }, [now]);
  // 이동 링크 묶음이 아닌 진행 목록이라 탐색 랜드마크(nav) 대신 제목으로 이름 붙인 구역으로 둔다(T182 수정 2)
  return <section ref={rail} className="sp-csteps-rail" aria-labelledby={titleId}>
    <h2 id={titleId} tabIndex={-1}>연결 4단계</h2>
    <ol className="sp-csteps">
      {connectSteps.map(([name, sub], i) => {
        const state = i < now ? "done" : i === now ? "now" : "todo";
        return <li key={name} data-state={state} aria-current={state === "now" ? "step" : undefined}>
          <span className="sp-cstep-dot" aria-hidden="true">
            <svg viewBox="0 0 22 22"><circle className="ring" cx="11" cy="11" r="9.5" /><path className="chk" d="m6.8 11.3 2.9 2.9 5.5-5.6" pathLength={1} /></svg>
          </span>
          <span className="sp-cstep-text">
            <span className="sp-cstep-name">{name}<span className="sp-vh">, {word[state]}</span></span>
            {sub && state !== "done" && <span className="sp-cstep-sub">{i === 0 && !chosen ? chooseFirstHint : sub}</span>}
          </span>
          {state === "now" && (i === 1 || i === 2)
            ? <button type="button" className="sp-cstep-did" aria-label={`${i + 1}단계 ${name}, 했어요`}
                onClick={() => { moveFocus.current = true; progress.markDid(); }}>했어요</button>
            : <span />}
        </li>;
      })}
    </ol>
    {now > 0 && now < 4 && <button type="button" className="sp-textbtn sp-csteps-reset"
      onClick={() => { moveFocus.current = true; progress.reset(); }}>처음부터</button>}
    <p className="sp-vh" aria-live="polite">{live}</p>
    {children}
  </section>;
}
