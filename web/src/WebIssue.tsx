/**
 * 웹 문제 화면(V2-T17). 첫 화면에는 제목 한 문장, 원인 한 문장, 요청문 복사하기, AI에게 물어보기, 양, 막대, 짧은 세 칸만 둔다.
 * 나머지 정보와 기능은 세 칸의 글자 단추를 누르면 그 자리에서 펼쳐진다. 넓은 화면에서는 세 칸 아래 전체 폭에 한 칸씩 보인다(V2-T18). 기준 시안은 docs/design/web-issue-screen-2027-01/reference.
 * 제목, 원인, 막대 계산(issue-scene.ts)과 양, 막대 부품(IssueScene.tsx), 색(styles/scene.css)은 앱 모드 문제 화면과 같은 것을 쓴다.
 */
import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { AiReport, useAiReport, VerdictCard } from "./AiReport";
import { aiInjectionWarning, type AiReportApi } from "./ai-report-api";
import { Chat } from "./Chat";
import type { ChatApi } from "./chat-api";
import { Copy } from "./Connect";
import { Outcomes, Samples, status as statusName, StatusBadge, Timeline } from "./IncidentSummary";
import { closedAt, commaCount, commaDetails, day, details, dismissAsk, dismissScope, dismissWarn, issueContext, observedAt, recoveryKind, recoveryText, route, time, title, versionWord, when } from "./incident-view";
import { useChatReady, useKeepFocus, useOnline } from "./issue-hooks";
import {
  buildIssuePrompt, displayVersion, externalRecoveryRule, heartbeatResolution, queueDescription, saturationRecoveryRule,
  volumeComparison, volumeQuietMessage, volumeRecoveringMessage, volumeUnverifiedMessage,
} from "./issue-prompt";
import { appVerdict, causeLine, hasOtherOpen, headline, issueBars, type SceneSky } from "./issue-scene";
import { SceneBars, SceneSheep } from "./IssueScene";
import { StaleNote, WebScene } from "./HomeScene";
import { failurePeriod, notificationEvents, summarize, type Feature, type Incident, type Monitor } from "./monitor-data";
import { displayText, stepName } from "./normalize";
import { IncidentServerSummary } from "./ServerIncident";
import { faceLabel, mascotFace, Sheep } from "./Sheep";
import { sheepSize, sheepVars } from "./sheep-size";
import { Icon } from "./ui";
import "./styles/web-issue.css";

/** 웹 문제 화면의 뿌리. 상태를 모르면 none이라 하늘을 칠하지 않는다. */
export function WebIssueScene({ sky, children }: { sky?: SceneSky | "none"; children: ReactNode }) {
  return <WebScene sky={sky} className="wi">{children}</WebScene>;
}

/** 지워졌거나 내 것이 아니어서 없는 문제. 다시 불러와도 나오지 않으므로 목록으로 돌아가게 한다. */
export function WebIssueMissing({ base }: { base: string }) {
  const heading = useRef<HTMLHeadingElement>(null);
  // 보던 문제가 지워져 바뀌면 초점 있던 단추도 사라진다. 갈 곳 잃은 초점만 제목으로 옮긴다
  useEffect(() => { if (document.activeElement === document.body) heading.current?.focus({ preventScroll: true }); }, []);
  return <WebIssueScene>
    <section className="wi-hero" aria-labelledby="wi-title">
      <span className="ax-hero-sheep" style={sheepVars(sheepSize.issueWeb, sheepSize.issueWeb)}><Sheep fill /></span>
      <div className="wi-say">
        <h1 id="wi-title" ref={heading} tabIndex={-1}><span>문제 기록을</span> <span>찾지 못했어요</span></h1>
        <p className="wi-why">이미 정리된 문제일 수 있어요.</p>
        <div className="wi-go"><div className="ax-cta"><Link className="ax-btn" to={base + "/issues"}>문제 목록 보기</Link></div></div>
      </div>
    </section>
  </WebIssueScene>;
}

/**
 * 그 자리에서 펼치고 접는 칸. 늘 그려 두고 높이만 CSS 전환으로 바꿔서 도중에 다시 눌러도 지금 높이에서 이어진다.
 * 키보드로 누르면(click의 detail이 0) 기다리지 않게 바로 바뀐다. 접힌 내용은 inert라 초점과 화면 낭독기가 들어가지 않는다.
 */
function useFold(start = false) {
  const [state, setState] = useState({ open: start, instant: true });
  return { ...state, set: setState, toggle: (e: MouseEvent) => { const instant = e.detail === 0; setState(now => ({ open: !now.open, instant })); } };
}
type FoldState = ReturnType<typeof useFold>;
function FoldButton({ fold, id, show, hide, className = "" }: { fold: FoldState; id: string; show: string; hide: string; className?: string }) {
  return <button type="button" className={"wi-link " + className} aria-expanded={fold.open} aria-controls={id} onClick={fold.toggle}>{fold.open ? hide : show}</button>;
}
function Fold({ fold, id, children }: { fold: FoldState; id: string; children: ReactNode }) {
  return <div id={id} className={"wi-fold" + (fold.open ? " is-open" : "") + (fold.instant ? " is-instant" : "")} inert={!fold.open}>
    <div className="wi-fold-in"><div className="wi-fold-body">{children}</div></div>
  </div>;
}

const dateOf = (at: string) => new Date(at).toLocaleDateString("ko-KR", { month: "long", day: "numeric", timeZone: "Asia/Seoul" });
const clockOf = (at: string | number) => new Date(at).toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Seoul" });
function sinceLine(i: Incident) {
  const from = dateOf(i.opened_at) + " " + clockOf(i.opened_at) + "부터";
  if (!i.closed_at) return from + "예요.";
  const to = (dateOf(i.closed_at) === dateOf(i.opened_at) ? "" : dateOf(i.closed_at) + " ") + clockOf(i.closed_at);
  // 해결이 아니면 닫은 때가 문제가 끝난 때는 아니다
  return i.status === "resolved" ? from + " " + to + "까지였어요." : from + "예요. " + to + "에 닫았어요.";
}

export function WebIssue({ app, base, data, feature: f, issue: i, ai, chat, error, updated, retry, dismiss }: {
  app: string; base: string; data: Monitor; feature: Feature; issue: Incident; ai?: AiReportApi; chat?: ChatApi;
  /** 새 기록을 불러오지 못한 이유. 빈 글이면 실패 없음 */ error: string; /** 마지막으로 읽은 시각 */ updated: number;
  retry: () => void; dismiss: () => Promise<void>;
}) {
  const { hash } = useLocation();
  const online = useOnline();
  const [feedback, setFeedback] = useState(""), [failed, setFailed] = useState(""), [busy, setBusy] = useState(false), [dismissed, setDismissed] = useState(false), [asking, setAsking] = useState(false);
  // 막대를 읽는 동안의 눈, 복사한 동안의 웃음과 뛰기는 앱 모드 문제 화면과 같은 규칙이다.
  const [reading, setReading] = useState<boolean | null>(null);
  const [smiling, setSmiling] = useState(false);
  const [hops, setHops] = useState(0);
  const why = useFold(), since = useFold(), ask = useFold();
  // 앱 개요의 '업데이트 후 확인' 링크(#verification)는 확인 과정을 펼친 채로 연다
  const fix = useFold(hash === "#verification");
  const showFix = fix.set;
  useEffect(() => { if (hash === "#verification") showFix({ open: true, instant: true }); }, [hash, showFix]);
  const [talking, setTalking] = useState(false);
  if (ask.open && !talking) setTalking(true);

  const cancelAsk = useRef<HTMLButtonElement>(null), openAsk = useRef<HTMLButtonElement>(null), fixed = useRef<HTMLElement>(null);
  // 확인을 열면 취소로, 취소로 닫으면 다시 '문제 아님으로 닫기' 단추로 초점을 돌린다(초점이 사라지지 않게, T127).
  const wasAsking = useRef(false);
  useEffect(() => {
    if (asking) cancelAsk.current?.focus();
    else if (wasAsking.current) openAsk.current?.focus();
    wasAsking.current = asking;
  }, [asking]);

  // 단추가 화면 맨 아래에 있으면 그 밑의 안내는 가린다. 보일 만큼만 올린다
  const failedAt = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (failed) failedAt.current?.scrollIntoView?.({ block: "nearest" }); }, [failed]);

  const heading = useRef<HTMLHeadingElement>(null), info = useRef<HTMLDivElement>(null);
  // 안내 띠의 다시 불러오기도 성공하면 띠와 함께 사라진다
  useKeepFocus([i.status, !error, online].join(), heading);
  // 세 칸이 나란할 때는 펼친 내용이 모두 아래 전체 폭에 놓인다. 길게 쌓이지 않게 하나를 펴면 나머지를 접는다.
  // 한 줄 배치에서는 위 칸이 접히면 누른 자리가 밀려 올라가므로 그대로 둔다.
  // 칸을 접어 문서가 짧아지면 스크롤이 당겨져 누른 단추가 밀려난다. 지금 보이는 곳까지는 길이를 지키고 위로 올라가는 만큼 돌려준다
  const held = useRef(Infinity), spot = useRef(0), view = useRef(0);
  const keepPlace = () => {
    const box = info.current;
    if (!box) return;
    const need = window.scrollY + window.innerHeight - document.documentElement.scrollHeight + box.offsetHeight + 1;
    spot.current = window.scrollY;
    view.current = window.innerHeight;
    if (need < held.current) { held.current = need; box.style.minHeight = Math.max(0, need) + "px"; }
  };
  useEffect(() => {
    // 창 크기가 바뀌면 지키던 길이를 새 창에 맞춰 다시 잰다. 한 번에 풀면 문서가 짧아져 화면이 165~469px 밀렸다(V2-T19).
    // 창이 커지면 브라우저가 먼저 스크롤을 당기므로 보던 자리(spot)를 기준으로 재고 되돌린다
    const refit = () => {
      const box = info.current;
      if (held.current === Infinity || !box) return;
      // 창이 커지면 브라우저가 문서 끝까지 스크롤을 당긴다. 그때만 보던 자리로 되돌리고,
      // 휴대폰에서 스크롤하는 동안 주소창이 접혀 창 높이가 바뀐 것이면 사용자가 옮긴 자리를 따른다
      const pulled = window.scrollY < spot.current && window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 1;
      const y = pulled ? spot.current : window.scrollY;
      spot.current = y;
      view.current = window.innerHeight;
      held.current = Infinity;
      if (!(y > 0)) { box.style.minHeight = ""; return; }
      // 문서가 창보다 짧으면 scrollHeight가 창 높이로 나와 덜 잰다. 먼저 창보다 길게 늘린 뒤 잰다
      box.style.minHeight = box.offsetHeight + window.innerHeight + "px";
      held.current = y + window.innerHeight - document.documentElement.scrollHeight + box.offsetHeight + 1;
      box.style.minHeight = Math.max(0, held.current) + "px";
      if (window.scrollY !== y) window.scrollTo({ top: y, behavior: "instant" });
    };
    const onScroll = () => { if (held.current !== Infinity) (view.current === window.innerHeight ? keepPlace : refit)(); };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", refit);
    return () => { window.removeEventListener("scroll", onScroll); window.removeEventListener("resize", refit); };
  }, []);
  const one = (mine: FoldState) => ({ ...mine, toggle: (e: MouseEvent) => {
    held.current = Infinity;
    keepPlace();
    if (!mine.open && info.current && getComputedStyle(info.current).gridTemplateColumns.split(" ").length > 1)
      for (const other of [why, since, fix]) if (other !== mine && other.open) other.set({ open: false, instant: e.detail === 0 });
    mine.toggle(e);
  } });

  const ctx = useMemo(() => issueContext(data, f, i), [data, f, i]);
  const prompt = useMemo(() => buildIssuePrompt(ctx.input), [ctx]);
  const chart = useMemo(() => issueBars(data, f, i), [data, f, i]);
  // 원인 문장, 원인 카드, 양 표정이 같은 조사 상태를 쓴다. 앱 전체 수신 끊김(silent)은 코드 조사를 하지 않는다(ADR 2.3).
  const reports = i.kind === "silent" ? undefined : ai;
  const read = useAiReport(reports, i.id);
  const chatReady = useChatReady(chat, app, i.id, true);
  const open = i.status === "open";
  useEffect(() => { if (!open) setSmiling(false); }, [open]);

  const { proof, version, fresh, after, streak, duration, slow, again, metric, input } = ctx;
  const otherOpen = hasOtherOpen(i, data.incidents);
  const solved = i.status === "resolved" && !otherOpen;
  const head = headline(i, f, otherOpen);
  const diagnosis = prompt.diagnosis;
  const cause = causeLine({ incident: i, ctx, verdict: appVerdict(diagnosis).title, known: diagnosis.type !== "unknown",
    low: diagnosis.confidence === "낮음", ai: reports ? read : undefined, otherOpen, list: "문제 목록" });
  const face = solved || open ? mascotFace({ incident: i.status, ai: read.state?.status }) : "normal";

  function verificationMessage() {
    if (input.externalIncident) return externalRecoveryRule + (i.status === "resolved" ? "으로 해결을 확인했어요." : "인지 확인하고 있어요.");
    if (input.saturation) return (i.status === "resolved" ? "과부하가 풀린 것을 확인했어요. " : "") + saturationRecoveryRule;
    if (proof?.volume_quiet) return volumeQuietMessage;
    if (proof?.volume_recovering) return volumeRecoveringMessage;
    if (proof?.volume_unverified) return volumeUnverifiedMessage;
    if (i.kind === "silent") return i.status === "resolved" ? "살아 있음 신호가 다시 도착했어요." : "다음 살아 있음 신호를 기다리고 있어요.";
    // 배포로 해결·같은 버전 회복을 나눠 쓰고 끝난 시각을 붙인다(T132, 앱 모드 closedText와 같은 recoveryText).
    if (i.status === "resolved") return input.stall ? (i.closed_at ? closedAt(i) + ", " : "") + "완료 흐름이 돌아와 해결됐어요." : recoveryText(i, f.name, true);
    if (version == null) return "고친 버전을 배포하면 여기서 확인해 드려요";
    if (proof?.latest_success == null) return "업데이트 후 첫 사용을 기다리고 있어요";
    if (slow) return "업데이트 후에도 최근 사용이 " + time(duration ?? null) + " 걸렸어요.";
    if (!proof.latest_success) {
      return after.failures
        ? "업데이트 후에도 " + commaCount(after.eligible) + "건 중 " + commaCount(after.failures) + "건 실패했어요"
        : "업데이트 후 최근 사용이 실패했어요";
    }
    return "업데이트 후 " + streak + "건 성공, " +
      (streak < 5 ? 5 - streak + "건 더 확인할게요" : "해결 판정을 기다리고 있어요");
  }
  /** '고쳐졌나요?' 칸의 굵은 한 줄과 보조 한 줄. */
  function fixedLine(): [now: string, note: string] {
    if (i.status === "resolved") return otherOpen ? ["이 문제는 해결됐어요", "다른 문제가 아직 열려 있어요."] : [head.strong, cause.text];
    if (i.status === "quiet") return ["확인하지 못했어요", proof?.volume_unverified ? "요청량이 돌아오지 않았어요." : "새 버전 없이 잠잠해졌어요."];
    if (i.status === "dismissed") return ["더 확인하지 않아요", "문제 아님으로 닫은 문제예요."];
    if (i.kind === "silent") return ["다음 신호를 기다리는 중이에요", "신호가 다시 오면 해결로 바꿔 드려요."];
    if (input.externalIncident) return ["바깥 응답을 확인하는 중이에요", "다시 응답하면 해결로 바꿔 드려요."];
    if (proof?.volume_recovering) return ["새 버전에서 확인하는 중이에요", "요청량이 돌아와 다시 세고 있어요."];
    if (proof?.volume_quiet || proof?.volume_unverified) return ["아직 확인하지 못했어요", "이용이 줄어 조금 더 지켜봐야 해요."];
    if (input.saturation) return ["과부하가 풀리는지 보는 중이에요", "풀리면 해결로 바꿔 드려요."];
    if (input.stall) return ["완료 흐름을 보는 중이에요", "흐름이 돌아오면 해결로 바꿔 드려요."];
    if (version == null) return ["새 버전을 기다리는 중이에요", "배포하면 쉽앤핑이 확인해 드려요."];
    return [again ? "새 버전에서도 아직 그래요" : "새 버전에서 확인하는 중이에요",
      again ? "고친 뒤 다시 배포해 주세요." : Math.min(5, streak) + "번 연속 정상이에요. 5번이면 해결이에요."];
  }

  const events = [
    { at: i.opened_at, text: i.opened_version ? versionWord(i.opened_version) + "에서 처음 감지했어요" : "배포 버전 정보가 없는 바깥 확인에서 처음 감지했어요" },
    ...notificationEvents(i.notifications),
  ];
  const observed = fresh && observedAt(fresh, i);
  if (fresh && observed && (!i.closed_at || Date.parse(observed) <= Date.parse(i.closed_at)))
    events.push({ at: observed, text: "새 버전 감지 · " + displayVersion(fresh.version) });
  if (i.closed_at) events.push({ at: i.closed_at, text: (proof?.volume_unverified ? "해결 여부 확인 못 함" : statusName[i.status]) +
    (i.resolved_version != null ? " · " + versionWord(i.resolved_version) : "") });

  const hasFailureCounts = i.kind === "failure" && metric?.total != null && metric.failures != null;
  function summaryTitle() {
    if (input.externalIncident) return verificationMessage();
    if (proof?.volume_quiet) return "조용해짐 — 같은 부하에서 확인 필요";
    if (proof?.volume_unverified) return "해결 여부 확인 못 함";
    if (proof?.volume_recovering) return "요청량 회복 · 새 버전 확인 중";
    if (input.saturation && i.status === "resolved") return "과부하가 풀렸어요";
    if (i.status === "resolved") return verificationMessage();
    if (i.status === "quiet") return recoveryText(i, f.name, true);
    if (input.stall || input.interruptions) return displayText(f.name) + "의 응답이 잠시 멈췄어요";
    if (hasFailureCounts && !i.metric_at_open?.consecutive)
      return displayText(f.name) + " " + Number(metric.total).toLocaleString("ko-KR") + "건 중 " + Number(metric.failures).toLocaleString("ko-KR") + "건 실패";
    return title(f, i);
  }
  function summaryDetail() {
    if (i.status === "dismissed" && i.closed_at)
      return when(new Date(Date.parse(i.closed_at) + day).toISOString()) + "까지 다시 알리지 않아요.";
    if (i.status === "resolved") return "해결 전 기록 · " + commaDetails(details(i, metric, f));
    if (input.stall) return (input.stall.window_seconds ?? 10) + "초 동안 완료 " + input.stall.completed + "건 · 확신 " + (input.stall.confidence === "high" ? "높음" : "낮음");
    if (input.interruptions) return "10초 동안 완료 응답 0건 · 끊김 또는 시간 초과 " + input.interruptions + "건";
    if (i.kind === "unconfirmed" && metric?.unconfirmed != null)
      return "사용 결과를 확인하지 못한 기록 " + commaCount(metric.unconfirmed) + "건";
    return hasFailureCounts && !i.metric_at_open?.consecutive ? "감지 구간 · " + failurePeriod(metric) : commaDetails(details(i, metric, f));
  }
  async function close() {
    if (busy) return;
    setBusy(true);
    setFailed("");
    try {
      await dismiss();
      setDismissed(true);
      setFeedback("문제 아님으로 닫았어요");
      // 누른 단추가 사라지므로 초점을 칸 제목으로 옮긴다
      fixed.current?.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
    } catch {
      setFailed("닫지 못했어요. 다시 시도해 주세요.");
      // 기다리는 동안 칸을 접었으면 다시 펴서 실패를 보인다
      showFix(now => now.open ? now : { open: true, instant: true });
    } finally {
      setBusy(false);
    }
  }
  const queue = queueDescription(input.queueMs, input.queuePct);
  // 5건 연속 확인으로 해결을 판정하는 문제만 진행 표시를 보여 준다. 과부하·바깥 확인·신호 끊김은 기준이 달라 글로만 알린다.
  const counted = open && i.kind !== "silent" && version != null && !input.externalIncident && !input.saturation &&
    !proof?.volume_quiet && !proof?.volume_recovering && !proof?.volume_unverified;
  const confirmed = Math.min(5, Math.max(0, streak));
  const named = title(f, i), stateTitle = summaryTitle(), stateDetail = summaryDetail();
  // 앱과 같은 쉬운 말. 요청문의 원문은 그대로다
  const verdict = { title: appVerdict(diagnosis).title, confidence: diagnosis.confidence, reasons: diagnosis.reasons };
  // 고쳐졌는지 확인 3단계(sp-steps): 감지 → 고친 버전(또는 복구) → 확인 기준. 끝난 단계는 체크, 지금 단계는 진한 원.
  // 같은 버전에서 회복했으면 고친 버전 배포가 없었다(T132). 그 단계는 '배포 없이 회복'으로 쓴다.
  const sameVersion = recoveryKind(i) === "same_version";
  const deployFix = !input.externalIncident && i.kind !== "silent" && !sameVersion;
  const deployed = i.status === "resolved" || (deployFix && version != null);
  const notified = i.notifications.some(n => n.ok);
  const steps: { state: "done" | "now" | "todo"; label: string; sub?: ReactNode }[] = [
    { state: "done", label: notified ? "문제 감지 · 알림 보냄" : "문제 감지", sub: when(i.opened_at) },
    { state: deployed ? "done" : "now",
      label: input.externalIncident ? "바깥 응답 복구" : i.kind === "silent" ? "수집기 전송 재개" : input.stall ? "완료 흐름 회복"
        : sameVersion ? "배포 없이 회복" : deployed ? "고친 버전 배포" : "고친 버전 배포 기다리는 중",
      sub: sameVersion ? (i.opened_version ? "같은 버전 · " + displayVersion(i.opened_version) : undefined)
        : deployFix && version != null ? (i.status === "resolved" ? "해결 버전" : "확인 버전") + " · " + displayVersion(version)
        : deployFix && i.status !== "resolved" ? "배포하면 여기서 확인해 드려요" : undefined },
    { state: i.status === "resolved" ? "done" : deployed ? "now" : "todo",
      label: input.externalIncident ? externalRecoveryRule : i.kind === "silent" ? heartbeatResolution
        : sameVersion ? "같은 버전에서 10분 넘게 기준 아래이고 최근 사용이 정상" : input.saturation ? "완료된 두 분에서 연속으로 과부하 해소 확인" : input.stall ? "2분 동안 평소 절반 이상의 완료량과 끊김 0건을 확인" : input.openingRpm != null && input.openingRpm >= 2
        ? "새 버전에서 5번 연속 정상인지와 요청량을 함께 확인" : "새 버전에서 5번 연속 정상이면 해결" },
  ];
  const volume = !input.externalIncident && !input.saturation && input.openingRpm != null ? volumeComparison(input.openingRpm, input.currentRpm) : "";
  // AI가 원인을 찾았는데 규칙 판정의 '원인을 가릴 수 없어요'를 곁에 두면 서로 어긋난다. 보고서가 있으면 무엇을 보고 추정했는지 말한다
  const seen = read.finished?.report.evidence.length;
  const whyLine = seen == null ? verdict.reasons[0] : seen ? "AI가 코드 " + seen + "곳을 보고 추정했어요." : "AI가 근거로 든 코드 줄은 없어요.";
  const evidence = seen ?? verdict.reasons.length;
  const [fixNow, fixNote] = fixedLine();
  const copied = (byHand?: boolean) => { if (byHand) return; setSmiling(true); setHops(n => n + 1); };
  const calmDown = () => setSmiling(false);

  return <WebIssueScene sky={solved ? "clear" : "dusk"}>
    <StaleNote online={online} error={error} at={updated} retry={retry} />
    <nav className="wi-crumb" aria-label="현재 위치"><Link to={base + "/issues"}>문제</Link></nav>
    <section className={"wi-hero" + (solved ? " is-ok" : open ? " is-bad" : "")} aria-labelledby="wi-title">
      {/* 표정이 '조사 중'처럼 글에 없는 사실도 전하므로 장식이 아니라 대체 문구를 단다(T163) */}
      <SceneSheep face={face} eyes={reading != null ? reading ? "alert" : "normal" : open && smiling ? "happy" : face}
        label={open ? faceLabel[face] : statusName[i.status]} hops={hops} reading={reading != null} size={sheepSize.issueWeb} />
      <div className="wi-say">
        <h1 id="wi-title" ref={heading} tabIndex={-1}><span>{head.lead}</span> <span><b>{head.strong}</b>{head.tail}</span></h1>
        <p className="wi-why">{cause.text}{cause.unsure && <>{cause.text && " "}<strong>{cause.unsure}</strong></>}</p>
        {/* 접으면 안 되는 경고: 지시처럼 보이는 문장 */}
        {prompt.strongCount > 0 && <p className="ax-warn" role="alert"><Icon name="alert" size={18} />
          <span>오류 기록에 지시처럼 보이는 문장이 {prompt.strongCount}줄 있어요. 그 줄은 빼고 복사해요.</span></p>}
        {read.finished?.injection_suspected && <p className="ax-warn" role="alert"><Icon name="alert" size={18} /><span>{aiInjectionWarning}</span></p>}
        <div className="wi-go">
          <div className="ax-cta">{open
            ? <Copy compact look text={prompt.text} title="요청문 복사하기" swap="코딩 AI에 붙여 넣으세요" onCopy={copied} onReset={calmDown} onFail={calmDown} />
            : <Link className="ax-btn" to={base + "/issues"}>확인했어요</Link>}</div>
          {/* 대화 서버가 없거나 꺼져 있으면 그리지 않는다(ADR 2026-12-27 8.1) */}
          {chat && chatReady && <FoldButton fold={ask} id="wi-ask" show="AI에게 물어보기" hide="대화 접기" className="wi-ask" />}
        </div>
      </div>
    </section>
    {chat && chatReady && <Fold fold={ask} id="wi-ask">{talking && <Chat api={chat} app={app} incident={i.id} face={mascotFace({ incident: i.status })} issuePrompt={prompt.text} />}</Fold>}
    {chart && <SceneBars data={chart} onRead={setReading} hover />}
    {/* 보고 있는 동안 상태가 바뀌면 화면 낭독기에도 알린다 */}
    <p role="status" className="sp-vh">{open ? "" : statusName[i.status]}</p>
    <div className="wi-info" ref={info}>
      <section aria-labelledby="wi-why-title">
        <div className="wi-col"><h2 id="wi-why-title">왜 이렇게 봤나요?</h2>
        <p>{whyLine}</p>
        <FoldButton fold={one(why)} id="wi-why" show={evidence ? "근거 " + evidence + "개 보기" : "조사 내용 보기"} hide={evidence ? "근거 접기" : "조사 내용 접기"} /></div>
        <Fold fold={why} id="wi-why">
          {/* 보고서가 없어도 요청문은 그대로다. */}
          {reports ? <AiReport api={reports} app={app} incident={i.id} verdict={verdict} read={read} /> : <VerdictCard verdict={verdict} />}
          <section aria-labelledby="wi-prompt-title" className="wi-prompt">
            <h3 id="wi-prompt-title">코딩 AI에 고쳐 달라고 하기</h3>
            <p>요청문에 원인과 근거가 들어가요. 비밀 키는 들어가지 않고, 이메일·전화번호 같은 개인정보는 가린 뒤 복사돼요.</p>
            {/* 열린 문제의 복사 단추는 첫 화면에 하나. 끝난 문제는 첫 화면 단추가 '확인했어요'라 여기서 복사한다 */}
            {!open && <Copy compact text={prompt.text} title="요청문 복사하기" />}
            <p>코딩 AI가 바꾼 코드는 배포 전에 한 번 확인해 주세요.</p>
            {prompt.invalid && <p role="status">앱이 보낸 버전 값이 형식에 맞지 않아 가렸어요.</p>}
            {prompt.strongCount > 0
              ? <p>오류 기록에 지시처럼 보이는 문장이 {prompt.strongCount}줄 있어요. 앱 사용자가 일부러 넣었을 수 있어요.</p>
              : prompt.weakCount > 0 && <p role="status">외부 주소나 명령어가 들어간 오류 기록이 {prompt.weakCount}줄 있어요. 보통은 정상 오류 메시지라 그대로 넣어요.</p>}
            {prompt.lines.map((s, n) => prompt.levels[n] !== "normal" &&
              <p key={n}><mark>{prompt.levels[n] === "strong" ? "강함" : "약함"} · {s}</mark></p>)}
            <details>
              <summary>보낼 내용 미리 보기</summary>
              <pre tabIndex={0}>{prompt.text}</pre>
              {prompt.strongCount > 0 && <details>
                <summary>그대로 복사할 내용</summary>
                <pre tabIndex={0}>{buildIssuePrompt(input, true).text}</pre>
              </details>}
            </details>
            {prompt.strongCount > 0 && <><p>그대로 복사하면 강함으로 표시한 줄도 데이터 블록에 포함돼요.</p>
              <Copy compact text={buildIssuePrompt(input, true).text} title="그대로 복사" /></>}
          </section>
        </Fold>
      </section>
      <section aria-labelledby="wi-since-title">
        <div className="wi-col"><h2 id="wi-since-title">언제부터인가요?</h2>
        <p>{sinceLine(i)}</p>
        <FoldButton fold={one(since)} id="wi-since" show="서버 기록 보기" hide="서버 기록 접기" /></div>
        <Fold fold={since} id="wi-since">
          <section aria-label="문제 상태" className="wi-state">
            <StatusBadge state={i.status} />
            <p><strong>{named}</strong></p>
            {stateTitle !== named && <p>{stateTitle}</p>}
            <p>{stateDetail}</p>
            {queue && <p>{queue}</p>}
          </section>
          <IncidentServerSummary context={data.serverContext} />
          {f.kind === "deep" && <section aria-labelledby="wi-deep-title"><h3 id="wi-deep-title">문제 감지 구간부터의 결과</h3>
            <Outcomes comma stats={summarize(data.stats.filter(r => r.feature_id === f.id && Date.parse(r.bucket) <= Date.parse(i.closed_at ?? new Date(data.now).toISOString())))} /></section>}
          <section aria-labelledby="wi-flow-title"><h3 id="wi-flow-title">지금까지 흐름</h3>
            <Timeline events={events.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).map(event => ({ ...event, date: when(event.at) }))} /></section>
          <details className="sp-details">
            <summary>자세히<span className="sp-details-hint">{[route(f) && "기능 주소", stepName(data.step) && "실패한 단계",
              data.samples.length ? "최근 오류 예시 " + Math.min(5, data.samples.length) + "개" : "오류 예시 없음"].filter(Boolean).join(", ")}</span></summary>
            <p className="sp-mono">{route(f)}</p>
            {stepName(data.step) && <p>실패한 단계 · {stepName(data.step)}</p>}
            <Samples data={data} />
          </details>
        </Fold>
      </section>
      <section id="verification" ref={fixed} aria-labelledby="wi-fix-title">
        <div className="wi-col"><h2 id="wi-fix-title" tabIndex={-1}>고쳐졌나요?</h2>
        <p className="wi-now">{fixNow}</p>
        <p>{fixNote}</p>
        <FoldButton fold={one(fix)} id="wi-fix" show="확인 과정 보기" hide="확인 과정 접기" />
          <p role="status" className="sp-feedback">{feedback}</p></div>
        <Fold fold={fix} id="wi-fix">
          {(open || i.status === "resolved" || proof?.volume_unverified) && <section aria-labelledby="wi-steps-title">
            <h3 id="wi-steps-title">{input.externalIncident ? "바깥 확인 결과" : i.kind === "silent" ? "신호 복구 확인" : "고쳐졌는지 확인"}</h3>
            <ol className="sp-steps" aria-label="고쳐졌는지 확인 단계">{steps.map((step, n) => <li key={n} data-state={step.state}
              aria-current={step.state === "now" ? "step" : undefined}>
              <span className="sp-step-mark" aria-hidden="true">{step.state === "done" ? <Icon name="check" size={16} /> : n + 1}</span>
              <div><strong>{step.label}</strong>{step.sub && <small>{step.sub}</small>}</div>
              {step.state === "done" && <span className="sp-vh">끝남</span>}
            </li>)}</ol>
            {/* 과부하 확인 기준은 긴 문단이라 3단계 줄이 요약하고 원문은 [확인 기준 자세히]에 둔다. */}
            {!(input.saturation && open) && <p>{i.status === "resolved" && i.kind !== "silent" && !input.externalIncident && !input.saturation
              ? (sameVersion ? "배포 없이 같은 버전에서 기준 아래로 돌아온 최근 사용 기록으로 해결을 확인했어요." : "새 버전의 최근 5건 사용 기록으로 해결을 확인했어요.")
              : verificationMessage()}</p>}
            {counted && <div className="sp-meter-row">
              <span className="sp-meter" role="img" aria-label={"5건 중 " + confirmed + "건 확인"}><span style={{ width: confirmed * 20 + "%" }} /></span>
              <small className="sp-num">{confirmed} / 5건</small>
            </div>}
            {(volume || (input.saturation && open)) && <details className="sp-steps-more"><summary>확인 기준 자세히</summary>
              {input.saturation && open && <p>{verificationMessage()}</p>}{volume && <p>{volume}</p>}</details>}
          </section>}
          {open && !dismissed && <section className="sp-dismiss" aria-label="문제 아님으로 닫기">
            {/* 실수로 실제 문제를 닫지 않게 한 번 더 묻는다. 앱 모드 판과 같은 문구·순서(취소 먼저, T126). */}
            {asking ? <div role="group" aria-labelledby="dismiss-ask" aria-describedby="dismiss-warn">
              <p id="dismiss-ask"><strong>{dismissAsk}</strong></p>
              <p id="dismiss-warn">{dismissWarn(i.kind)}</p>
              <div className="sp-dismiss-actions">
                <button ref={cancelAsk} type="button" className="secondary" aria-disabled={busy} onClick={() => { if (!busy) { setAsking(false); setFailed(""); } }}>취소</button>
                <button type="button" className="secondary" aria-disabled={busy} aria-busy={busy} onClick={close}>{busy ? "닫는 중" : "문제 아님으로 닫기"}</button>
              </div>
              {/* 누른 단추 바로 아래. 세 칸의 머리에 두면 화면 밖이라 실패한 줄 모른다 */}
              <p ref={failedAt} role="status" className="sp-feedback wi-failed">{failed}</p>
            </div> : <>
              <p>닫으면 {dismissScope(i.kind)}</p>
              <button ref={openAsk} type="button" className="secondary" onClick={() => setAsking(true)}>문제 아님으로 닫기</button>
            </>}
          </section>}
        </Fold>
      </section>
    </div>
  </WebIssueScene>;
}
