/**
 * 앱 홈, 앱 개요, 웹 첫 화면, 웹 개요가 함께 쓰는 부품(V2-T19). 양, 막대, 단추는 문제 화면의 것(IssueScene.tsx)을 그대로 쓴다.
 * 기준 시안은 docs/design/home-overview-2027-01/reference/unify.html, 첫 문장의 판단은 home-scene.ts.
 */
import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { Link } from "react-router-dom";
import type { Scene } from "./home-scene";
import { useLate, useOnline } from "./issue-hooks";
import type { Bars, SceneSky } from "./issue-scene";
import { SceneBars, SceneSheep } from "./IssueScene";
import { sheepSize } from "./sheep-size";
import { Icon } from "./ui";
import "./styles/web-scene.css";

/** 웹의 하늘 바탕 화면 뿌리. 하늘은 메뉴 뒤까지 화면 폭을 채운다. 상태를 모르면 none이라 칠하지 않는다. */
export function WebScene({ sky = "none", className = "", children }: { sky?: SceneSky | "none"; className?: string; children: ReactNode }) {
  return <div className={"monitor ws" + (className && " " + className)}>
    <div className={"ax-sky is-" + sky} aria-hidden="true" />
    <div className="wi-in">{children}</div>
  </div>;
}

/** 웹에서 이미 받은 내용이 있는데 새로 읽지 못했을 때. 지우지 않고 맨 위에 알린다. */
export function StaleNote({ online, error, at, retry }: { online: boolean; error: string; at: number; retry: () => void }) {
  if (online && !error) return null;
  return <div className="ax-warn wi-stale" role={online ? "alert" : "status"}><Icon name="wait" size={18} />
    <span>{online ? "새 기록을 불러오지 못했어요. " + error : "인터넷이 끊겼어요."} 아래는 마지막으로 {at ? new Date(at).toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Seoul" }) + "에 " : ""}확인한 내용이에요.</span>
    {online && <button type="button" className="wi-link" onClick={retry}>다시 불러오기</button>}</div>;
}

/** 2초가 지나도 받지 못하면 늦어지고 있다는 것과 할 일을 말한다. 다시 시도하는 횟수와 간격은 그대로다. */
export function LateNote() {
  const late = useLate(2000), online = useOnline();
  return <p className="late-note" role="status">{!late ? "" : online ? "평소보다 오래 걸리고 있어요. 인터넷 연결을 확인해 주세요. 계속 불러오는 중이에요."
    : "인터넷이 끊겼어요. 다시 연결하면 저절로 불러와요."}</p>;
}

/** 보고 있는 동안 첫 문장이 바뀌면 화면 낭독기에 한 번 알린다. 처음 열 때는 제목으로 읽히므로 비워 둔다. */
function Changed({ text }: { text: string }) {
  const first = useRef(text);
  const [said, setSaid] = useState("");
  useEffect(() => { if (first.current !== text) { first.current = text; setSaid(text); } }, [text]);
  return <p role="status" className="sp-vh">{said}</p>;
}

/**
 * 맨 위의 양, 한 문장, 보조 한 줄, 진한 단추, 막대. 앱은 가운데 한 줄, 웹은 넓으면 글이 왼쪽이다.
 * 제목 단계만 다르다: 앱은 제목 줄이 h1이라 h2, 웹은 이 문장이 h1이다.
 */
export function SceneHero({ scene, web = false, small = false, chart, heading, note, children }: {
  scene: Scene; web?: boolean; /** 막대가 함께 있는 앱 개요는 양이 작다 */ small?: boolean; chart?: Bars | null; heading?: Ref<HTMLHeadingElement>; note?: ReactNode; children?: ReactNode;
}) {
  // 막대를 읽는 동안의 눈은 문제 화면과 같은 규칙이다
  const [reading, setReading] = useState<boolean | null>(null);
  const { head, tone } = scene;
  const face = tone === "ok" ? "happy" : tone === "bad" ? "alert" : "normal";
  const size = web ? sheepSize.issueWeb : small ? sheepSize.overviewScene : sheepSize.issueScene;
  const sheep = <SceneSheep face={face} eyes={reading == null ? face : reading ? "alert" : "normal"} label={scene.label} reading={reading != null} size={size} />;
  const title = <>{head.lead && <><span>{head.lead}</span>{" "}</>}<span><b>{head.strong}</b>{head.tail}</span></>;
  const mood = tone === "ok" ? " is-ok" : tone === "bad" ? " is-bad" : "";
  const go = scene.action && <div className="ax-cta"><Link className="ax-btn" to={scene.action.to}>{scene.action.label}</Link></div>;
  const bars = chart && <SceneBars key={chart.name} data={chart} onRead={setReading} hover={web} />;
  const changed = <Changed text={[head.lead, head.strong + head.tail].join(" ")} />;
  return web ? <>
    <section className={"wi-hero" + mood} aria-labelledby="scene-title">
      {sheep}
      <div className="wi-say">
        <h1 id="scene-title" ref={heading} tabIndex={-1}>{title}</h1>
        {scene.why && <p className="wi-why">{scene.why}</p>}
        {note}
        {(go || children) && <div className="wi-go">{go}{children}</div>}
      </div>
    </section>
    {bars}{changed}
  </> : <>
    <section className={"ax-hero" + mood} aria-labelledby="scene-title">
      {sheep}
      <h2 id="scene-title" ref={heading} tabIndex={-1}>{title}</h2>
      {scene.why && <p className="ax-why">{scene.why}</p>}
      {note}
      {go}{children}
      {bars}
    </section>
    {changed}
  </>;
}
