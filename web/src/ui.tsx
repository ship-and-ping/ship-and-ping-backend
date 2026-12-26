// 회원 화면이 함께 쓰는 부품. 글자 크기·정렬·간격은 styles/ui.css 한 곳에서 정한다.
import { createContext, useContext, useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { Link } from "react-router-dom";
import { displayText } from "./normalize";
import { isSessionText } from "./net";

const paths = {
  home: "M4 11 12 4l8 7v9h-5v-6H9v6H4Z",
  alert: "M12 4 3 20h18Z M12 10v5 M12 17.5v.5",
  list: "M4 6h16 M4 12h16 M4 18h16",
  server: "M4 5h16v6H4Z M4 13h16v6H4Z M8 8h.01 M8 16h.01",
  globe: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z M3 12h18 M12 3c3 3 3 15 0 18 M12 3c-3 3-3 15 0 18",
  bell: "M6 16h12l-1.5-2.5V10a4.5 4.5 0 0 0-9 0v3.5Z M10 19.5h4",
  gear: "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z M12 3v3 M12 18v3 M3 12h3 M18 12h3 M5.6 5.6l2.1 2.1 M16.3 16.3l2.1 2.1 M18.4 5.6l-2.1 2.1 M7.7 16.3l-2.1 2.1",
  user: "M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z M4 21a8 8 0 0 1 16 0",
  out: "M10 4H5v16h5 M15 8l4 4-4 4 M19 12H9",
  go: "M9 5l7 7-7 7",
  back: "M15 5l-7 7 7 7",
  down: "M6 9l6 6 6-6",
  // 앱 바꾸기(B4): 위아래 화살표. 펼치는 목록이 아니라 다른 앱으로 바꾸는 단추임을 알린다(T172).
  updown: "M8 9l4-4 4 4 M8 15l4 4 4-4",
  ok: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z M8 12.5l3 3 5-6",
  wait: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z M12 7v5l3 2",
  more: "M5 12h.01 M12 12h.01 M19 12h.01",
  apps: "M4 4h7v7H4Z M13 4h7v7h-7Z M4 13h7v7H4Z M13 13h7v7h-7Z",
  users: "M9 5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z M2.5 20a6.5 6.5 0 0 1 13 0 M16 5.5a3.5 3.5 0 0 1 0 6.5 M18 14.5a6.5 6.5 0 0 1 3.5 5.5",
  x: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z M9 9l6 6 M15 9l-6 6",
  minus: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z M8 12h8",
  check: "M5 12.5l4.5 4.5L19 7.5",
  refresh: "M20 11a8 8 0 1 0-2.3 5.7 M20 4v7h-7",
  // 앱 모드 아이콘(T127 M6·H2). gear는 빛살이라 해(밝은 모드)로 읽혀, 앱의 설정 탭은 톱니 있는 cog, 앱 설정은 조절 막대 tune을 쓴다.
  cog: "M9.93 4.79 9.92 2.22h4.16l-.01 2.57A7.5 7.5 0 0 1 15.64 5.44l1.81-1.83 2.94 2.94-1.83 1.81A7.5 7.5 0 0 1 19.21 9.93l2.57-.01v4.16l-2.57-.01A7.5 7.5 0 0 1 18.56 15.64l1.83 1.81-2.94 2.94-1.81-1.83A7.5 7.5 0 0 1 14.07 19.21l.01 2.57H9.92l.01-2.57A7.5 7.5 0 0 1 8.36 18.56l-1.81 1.83-2.94-2.94 1.83-1.81A7.5 7.5 0 0 1 4.79 14.07l-2.57.01V9.92l2.57.01A7.5 7.5 0 0 1 5.44 8.36L3.61 6.55l2.94-2.94 1.81 1.83A7.5 7.5 0 0 1 9.93 4.79Z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z",
  tune: "M4 7h9 M17 7h3 M4 17h3 M11 17h9 M15 5v4 M9 15v4",
  lock: "M6 11h12v9H6Z M8.5 11V8a3.5 3.5 0 0 1 7 0v3",
};
export type IconName = keyof typeof paths;
export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return <svg className="sp-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth={size <= 16 ? 2 : 1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}

/** 왼쪽 메뉴가 알고 있는 지금 앱. 페이지가 앱 이름을 아직 모를 때 현재 위치 줄이 이 값을 쓴다. */
export const ShellApp = createContext<{ id: string; name: string } | undefined>(undefined);
/**
 * 웹 부품이 앱 틀(안드로이드 앱·설치형 PWA, AppMode.tsx의 AppPage) 안에 그려지는지. 참일 때만 앱에 맞는 문구·동작으로 바꾼다.
 * 브라우저 화면에서는 늘 거짓이라 웹 화면은 그대로다(T128).
 */
export const InAppFrame = createContext(false);
/**
 * 로그인이 만료됐을 때 이 기기에서 로그아웃하고 로그인 화면으로 보낸다. 로그인 뒤에는 지금 주소로 돌아온다.
 * App.tsx의 AppRoutes가 채운다(지금 주소도 거기서 안다). 비어 있으면(부품만 그린 시험 등) '다시 로그인' 단추를 그리지 않는다.
 */
export const Relogin = createContext<(() => void) | null>(null);

/** 로그인 만료 안내 곁의 '다시 로그인' 단추. */
export function ReloginButton({ className }: { className?: string }) {
  const relogin = useContext(Relogin);
  if (!relogin) return null;
  return <button type="button" className={className} onClick={relogin}>다시 로그인</button>;
}

type Crumb = [label: string, to?: string];
/** 현재 위치 줄(내 앱 › 앱 › 페이지)과 페이지 제목, 오른쪽 도구. */
export function PageHead({ title, app, trail = [], tools, headingRef }: {
  title: string; app?: { id: string; name: string } | null; trail?: Crumb[]; tools?: ReactNode; headingRef?: Ref<HTMLHeadingElement>;
}) {
  const known = useContext(ShellApp);
  const current = app === null ? undefined : app ?? known;
  const base = current && "/apps/" + encodeURIComponent(current.id);
  const crumbs: Crumb[] = [["내 앱", "/apps"], ...(current ? [[displayText(current.name), base] as Crumb] : []), ...trail];
  if (crumbs.length === 1 && title === "내 앱") crumbs.length = 0;
  return <header className="sp-head">
    <div className="sp-head-text">
      {crumbs.length > 0 && <nav className="sp-crumb" aria-label="현재 위치"><ol>
        {crumbs.map(([label, to], index) => <li key={index}>
          {index < crumbs.length - 1 && to ? <Link to={to}>{label}</Link> : <span aria-current="page">{label}</span>}
          {index < crumbs.length - 1 && <Icon name="go" size={12} />}
        </li>)}
      </ol></nav>}
      <h1 ref={headingRef} tabIndex={-1}>{title}</h1>
    </div>
    {tools}
  </header>;
}

/** 카드: 제목 + 보조 설명 + 본문. 제목·본문·버튼의 왼쪽 시작선이 같다. */
export function Card({ title, sub, action, lead, children, className = "", ...rest }: {
  title?: ReactNode; sub?: ReactNode; action?: ReactNode; lead?: ReactNode; children?: ReactNode; className?: string;
  id?: string; "aria-label"?: string;
}) {
  return <section className={"sp-card " + className} {...rest}>
    {title && (sub || action ? <header className="sp-card-head"><h2>{title}</h2>{sub && <small>{sub}</small>}{action}</header> : <h2>{title}</h2>)}
    {lead && <p className="sp-lead">{lead}</p>}
    {children}
  </section>;
}

/** 숫자 카드: 이름, 큰 숫자, 한 줄 설명, 아이콘(없으면 아이콘 칸도 없다). `to`가 있으면 카드 전체가 그 페이지로 간다. */
export function StatCard({ label, value, note, icon, tone, to }: {
  label: string; value: string; note?: string; icon?: IconName; tone?: "bad"; to?: string;
}) {
  const id = useId();
  const match = value.match(/^(.*?\d)([^\d.,\s]+)$/);
  return <div className={"sp-kpi" + (tone ? " is-" + tone : "")}>
    <dt id={id}>{label}</dt>
    <dd className="sp-kpi-value sp-num">{match ? <>{match[1]}<small>{match[2]}</small></> : value}</dd>
    {(note || to) && <dd className="sp-kpi-note">{to
      ? <Link id={id + "n"} to={to} aria-labelledby={id + " " + id + "n"}>{note ?? "자세히 보기"}</Link> : note}</dd>}
    {icon && <dd className="sp-kpi-tile" aria-hidden="true"><Icon name={icon} /></dd>}
  </div>;
}
export function StatRow({ children, label }: { children: ReactNode; label?: string }) {
  return <dl className="sp-kpis" aria-label={label}>{children}</dl>;
}

const pill = { bad: ["alert", "문제 있어요"], ok: ["ok", "괜찮아요"], wait: ["wait", "사용을 기다려요"] } as const;
/** 상태 배지: 아이콘 모양과 글자를 함께 써서 색에만 기대지 않는다. */
export function StatePill({ state, children, className = "", icon }: {
  state: "bad" | "ok" | "wait"; children?: ReactNode; className?: string; icon?: IconName;
}) {
  return <span className={"sp-pill " + state + (className ? " " + className : "")}>
    <Icon name={icon ?? pill[state][0]} size={15} />{children ?? pill[state][1]}</span>;
}

/**
 * 목록 위 거르기 단추 묶음.
 * 앱 틀에서는 한 줄 가로 밀기라(app-shell.css) 뒤쪽 단추가 기본 선택이면(열린 문제 0건 → '전체') 화면 밖에서 잘린다.
 * 처음 그릴 때와 선택이 바뀔 때 선택 단추를 보이는 곳으로 민다. 이미 보이면 움직이지 않는다(nearest).
 * 처음 그릴 때와 동작 줄이기에서는 바로, 그 밖에는 부드럽게(T129). 웹은 줄바꿈이라 늘 보여 그대로다.
 */
export function Chips<T extends string>({ label, options, value, onChange }: {
  label: string; options: readonly (readonly [T, string, number])[]; value: T; onChange: (next: T) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const shown = useRef<T>(undefined);
  useEffect(() => {
    const changed = shown.current !== undefined && shown.current !== value;
    shown.current = value;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    box.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.scrollIntoView?.(
      { inline: "nearest", block: "nearest", behavior: changed && !reduce ? "smooth" : "auto" });
  }, [value]);
  return <div ref={box} className="sp-chips" role="group" aria-label={label}>
    {options.map(([key, name, count]) => <button key={key} type="button" className="sp-chip" aria-pressed={value === key}
      onClick={() => onChange(key)}>{name} <span className="sp-num">{count}</span></button>)}
  </div>;
}

/* =====================================================================
   T182 박스 안 공통 부품(시안 docs/design/inner-2026-12/index.html 추천 탭). 모양은 styles/clay.css.
   입력은 칸 안 이름표(A), 설정과 정보는 묶음 목록(B), 고르기는 애플식 한 줄 선택.
   ===================================================================== */

/**
 * 칸 안 이름표 입력칸: 높이 56, 이름표는 칸 안 위 작은 글자, 비었고 초점이 없을 때만 이름표가 칸 가운데 본문 크기로 내려온다.
 * optional은 칸 안 오른쪽 위 작은 글자('선택' 등), help는 칸 아래 한 줄. error가 있으면 테두리와 그 한 줄이 오류로 바뀐다(흔들지 않는다).
 */
export function TextField({ id, label, value, onChange, optional, help, error, alertError = false, describedBy: extraDescribedBy,
  end, multiline = false, rows = 3, inputRef, ...rest }: {
  id: string; label: ReactNode;
  /**
   * 값이 없으면(undefined) 비제어 칸이다(T184). 로그인 양식처럼 FormData·form.reset()으로 값을 다루는 곳에서 쓴다.
   * 이름표 자리(비었는지)는 입력·초점 잃음·양식 reset 때 칸 값을 보고 정한다.
   */
  value?: string; onChange?: (value: string) => void;
  optional?: string; help?: ReactNode; error?: string;
  /** 오류 한 줄을 role="alert"로 읽힌다. 제출 뒤 오류 칸으로 초점을 옮기는 로그인 양식용(T184). */
  alertError?: boolean;
  /** 칸 밖의 설명 문단 id. 칸 아래 한 줄보다 앞에 읽힌다. */
  describedBy?: string;
  /** 칸 안 오른쪽 끝 아이콘 단추(비밀번호 보기 등). 단추에 sp-input-icon을 붙인다. */
  end?: ReactNode;
  multiline?: boolean; rows?: number;
  inputRef?: Ref<HTMLInputElement>;
  type?: string; placeholder?: string; required?: boolean; autoComplete?: string; disabled?: boolean;
  name?: string; inputMode?: "numeric" | "email" | "text"; pattern?: string; maxLength?: number; minLength?: number;
  readOnly?: boolean; autoFocus?: boolean;
}) {
  const helpId = id + "-help";
  const optId = id + "-opt";
  const controlled = value !== undefined;
  const own = useRef<HTMLInputElement | null>(null);
  const [blank, setBlank] = useState(true);
  useEffect(() => {
    const form = own.current?.form;
    if (controlled || !form) return;
    const reset = () => setBlank(true);
    form.addEventListener("reset", reset);
    return () => form.removeEventListener("reset", reset);
  }, [controlled]);
  const empty = controlled ? !value : blank;
  const describedBy = [extraDescribedBy ?? "", optional ? optId : "", error || help ? helpId : ""].filter(Boolean).join(" ") || undefined;
  const common = {
    id, ...(controlled ? { value } : {}), "aria-invalid": error ? true : undefined, "aria-describedby": describedBy,
    className: "sp-input-control",
  };
  function setRef(node: HTMLInputElement | null) {
    own.current = node;
    if (typeof inputRef === "function") inputRef(node);
    else if (inputRef) (inputRef as { current: HTMLInputElement | null }).current = node;
  }
  function changed(text: string) {
    if (!controlled) setBlank(!text);
    onChange?.(text);
  }
  return <div className={"sp-input" + (error ? " is-err" : "") + (multiline ? " is-multi" : "") + (end ? " has-end" : "")}
    data-empty={empty ? "" : undefined}>
    <div className="sp-input-box">
      <label htmlFor={id} className="sp-input-label">{label}</label>
      {optional && <span id={optId} className="sp-input-opt">{optional}</span>}
      {multiline
        ? <textarea {...common} rows={rows} placeholder={rest.placeholder} disabled={rest.disabled}
            onChange={(e) => changed(e.target.value)} />
        : <input {...common} ref={setRef} {...rest} onChange={(e) => changed(e.target.value)}
            onBlur={controlled ? undefined : (e) => setBlank(!e.target.value)} />}
      {end && <span className="sp-input-end">{end}</span>}
    </div>
    {(error || help) && <p id={helpId} key={error ? "err" : "help"} className={"sp-input-help" + (error ? " is-err" : "")}
      role={error && alertError ? "alert" : undefined}>
      {error && <Icon name="alert" size={16} />}<span>{error || help}</span>
    </p>}
  </div>;
}

/**
 * 칸 안 이름표 고르기 칸(T184): TextField와 같은 칸(높이 56, 이름표는 칸 안 위)에 고르기 상자와 오른쪽 아래 화살표.
 * 늘 값이 골라져 있어 이름표는 위에 머문다.
 */
export function SelectField({ id, label, value, onChange, disabled, children }: {
  id: string; label: ReactNode; value: string; onChange: (value: string) => void; disabled?: boolean; children: ReactNode;
}) {
  return <div className="sp-input is-select">
    <div className="sp-input-box">
      <label htmlFor={id} className="sp-input-label">{label}</label>
      <select id={id} className="sp-input-control" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>{children}</select>
      <span className="sp-input-chev" aria-hidden="true"><Icon name="down" size={18} /></span>
    </div>
  </div>;
}

/**
 * 애플식 한 줄 선택. 고른 쪽 바탕이 미끄러져 옮겨 간다. 아무것도 고르지 않은 상태(value 없음)도 된다.
 * 단추마다 aria-pressed를 두고, 묶음 안에서는 화살표·Home·End로 옮기며 고른다(초점은 고른 단추 하나만 Tab으로 받는다).
 */
export function Segmented<T extends string>({ label, labelledBy, options, value, onChange, disabled, describedBy, id }: {
  label?: string; labelledBy?: string; options: readonly (readonly [T, string])[]; value?: T; onChange: (next: T) => void;
  disabled?: boolean; describedBy?: string; id?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const index = options.findIndex(([key]) => key === value);
  function move(event: KeyboardEvent) {
    const keys: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
    const from = Math.max(0, options.findIndex(([key]) => key === (event.target as HTMLElement).dataset.key));
    let next: number | undefined;
    if (event.key in keys) next = (from + keys[event.key] + options.length) % options.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = options.length - 1;
    if (next === undefined) return;
    event.preventDefault();
    onChange(options[next][0]);
    box.current?.querySelectorAll<HTMLButtonElement>("button")[next]?.focus();
  }
  return <div ref={box} id={id} className="sp-seg" role="group" aria-label={label} aria-labelledby={labelledBy}
    aria-describedby={describedBy} onKeyDown={move} data-unchosen={index < 0 ? "" : undefined}
    style={{ "--seg-n": options.length, "--seg-i": Math.max(0, index) } as CSSProperties}>
    <span className="sp-seg-thumb" aria-hidden="true" data-shown={index >= 0 ? "" : undefined} />
    {options.map(([key, name], i) => <button key={key} type="button" data-key={key} aria-pressed={value === key}
      tabIndex={i === Math.max(0, index) ? 0 : -1} disabled={disabled} onClick={() => onChange(key)}>{name}</button>)}
  </div>;
}

/** 묶음 목록: 줄을 둥근 상자 하나에 모으고 줄 사이에 얇은 선. 제목은 상자 위, 설명은 상자 아래 한 줄. */
export function GroupList({ title, footer, children, className = "" }: {
  title?: ReactNode; footer?: ReactNode; children: ReactNode; className?: string;
}) {
  return <div className={"sp-group " + className}>
    {title && <p className="sp-group-title">{title}</p>}
    <ul className="sp-group-list">{children}</ul>
    {footer && <p className="sp-group-foot">{footer}</p>}
  </div>;
}

/**
 * 묶음 목록 한 줄: 이름은 왼쪽, 값·스위치·단추·화살표는 오른쪽. to가 있으면 줄 전체가 그 화면으로 가는 링크(화살표).
 * control이 스위치면 htmlFor로 줄 이름을 그 스위치의 이름표로 쓴다.
 */
export function GroupRow({ label, sub, value, control, to, htmlFor }: {
  label: ReactNode; sub?: ReactNode; value?: ReactNode; control?: ReactNode; to?: string; htmlFor?: string;
}) {
  const id = useId();
  const text = <span className="sp-row-text">
    {htmlFor ? <label htmlFor={htmlFor} className="sp-row-name">{label}</label> : <span id={id + "n"} className="sp-row-name">{label}</span>}
    {sub && <small id={id + "s"}>{sub}</small>}
  </span>;
  // 링크 줄(T184): 링크 이름은 줄 이름만, 작은 글자와 값은 설명으로 읽힌다(앱 이름 링크에 받을 곳 요약이 붙어 길어지지 않게)
  if (to) return <li className="sp-row"><Link className="sp-row-link" to={to} aria-labelledby={id + "n"}
    aria-describedby={[sub ? id + "s" : "", value ? id + "v" : ""].filter(Boolean).join(" ") || undefined}>{text}
    {value && <span id={id + "v"} className="sp-row-value">{value}</span>}<Icon name="go" size={18} /></Link></li>;
  return <li className="sp-row">{text}{value && <span className="sp-row-value">{value}</span>}{control}</li>;
}

/** 단추 글자 앞에 그려지는 체크(복사했어요·저장했어요). 동작 줄이기면 바로 보인다. */
export function DrawCheck() {
  return <svg className="sp-draw-check" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" pathLength={1} /></svg>;
}

/** 빈 화면: 무슨 상태인지와 다음에 할 일을 함께 알려 준다. */
export function EmptyState({ title, detail, action, icon = "wait" }: {
  title: string; detail?: ReactNode; action?: ReactNode; icon?: IconName;
}) {
  return <div className="sp-empty"><span className="sp-empty-icon" aria-hidden="true"><Icon name={icon} size={24} /></span>
    <h2>{title}</h2>{detail && <p>{detail}</p>}{action}</div>;
}
/** 로딩: 페이지 뼈대 자리를 미리 잡아 내용이 와도 흔들리지 않는다. */
export function LoadingState({ title, children }: { title?: string; children?: ReactNode }) {
  return <section className="sp-loading monitor-loading" role="status" aria-busy="true">
    {title ? <h1>{title}</h1> : children}
    <div aria-hidden="true" /><div aria-hidden="true" /><div aria-hidden="true" />
  </section>;
}
/**
 * 오류: 무엇이 안 됐는지와 다시 시도 단추.
 * level: 페이지 제목(PageHead의 h1)이 이미 있는 화면은 "h2"로 둬 제목이 둘이 되지 않게 한다.
 * detail이 로그인 만료 문장이면 '다시 로그인'을 주 행동으로, 다시 불러오기를 보조로 둔다(T149 제안 P4).
 */
export function ErrorState({ title, detail, retry, retryLabel = "다시 불러오기", level = "h1", headingRef, children }: {
  title: string; detail?: string; retry: () => void; retryLabel?: string; level?: "h1" | "h2";
  /** 실패가 늦게 나타나는 화면은 이 제목으로 초점을 옮긴다(다시 불러오기 단추가 사라지며 초점을 잃지 않게). */
  headingRef?: Ref<HTMLHeadingElement>; children?: ReactNode;
}) {
  const Heading = level;
  const session = isSessionText(detail);
  return <section className="sp-error load-state" role="alert">
    <span className="sp-empty-icon" aria-hidden="true"><Icon name="alert" size={24} /></span>
    <Heading ref={headingRef} tabIndex={-1}>{title}</Heading>{detail && <p>{detail}</p>}
    <div className="sp-actions">
      {session && <ReloginButton />}
      <button className={session ? "secondary" : undefined} onClick={retry}>{retryLabel}</button>{children}
    </div>
  </section>;
}
