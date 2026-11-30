import { useEffect, useState } from "react";

export const periodName = (days:number) => days === 7 ? "7일" : days === 1 ? "24시간" : "1시간";

/** 마지막 갱신 뒤 지난 시간. 1분이 넘으면 분, 1시간이 넘으면 시간으로 줄인다. */
export function refreshAge(ms:number) {
  const s = Math.floor(Math.max(0, ms) / 1000);
  if (s < 5) return "방금 갱신";
  if (s < 60) return s + "초 전 갱신";
  if (s < 3600) return Math.floor(s / 60) + "분 전 갱신";
  return Math.floor(s / 3600) + "시간 전 갱신";
}

/**
 * 페이지 오른쪽 위 도구 줄.
 * 기간은 테두리 없는 알약 탭(고른 것만 채움), 새로고침은 아이콘 버튼으로 "N초 전 갱신"과 한 묶음,
 * 자동 갱신은 테두리 없는 작은 메뉴로 그 뒤에 붙인다. 상자 테두리를 없애 가볍게 보이게 한다.
 */
export function MonitorToolbar({days, onPeriod, interval, onInterval, refresh, busy, updated}: {
  days:number; onPeriod:(days:number) => void; interval:number; onInterval:(seconds:number) => void;
  refresh:() => void; busy:boolean; updated:number;
}) {
  const [clock,setClock] = useState(Date.now);
  useEffect(() => {
    const tick = window.setInterval(() => setClock(Date.now()),1000);
    return () => window.clearInterval(tick);
  }, []);
  return <div className="monitor-toolbar">
    <div className="range-control" role="group" aria-label="조회 기간">
      {[1/24,1,7].map(n => <button key={n} type="button" disabled={busy} aria-pressed={days === n}
        onClick={() => onPeriod(n)}>{periodName(n)}</button>)}
    </div>
    <div className="refresh-status">
      <button type="button" className="refresh-button" onClick={refresh} disabled={busy} aria-busy={busy}
        aria-label="새로고침" title="새로고침">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M20 5v6h-6M4 19v-6h6M5.2 9a7 7 0 0 1 11.6-3L20 10M4 14l3.2 4A7 7 0 0 0 19 15"/>
        </svg>
      </button>
      <span className="refresh-age">{refreshAge(clock - updated)}</span>
      <select className="auto-control" aria-label="자동 새로고침" value={interval}
        onChange={e => onInterval(Number(e.target.value))}>
        <option value={0}>자동 끔</option><option value={30}>자동 30초</option>
        <option value={60}>자동 1분</option><option value={300}>자동 5분</option>
      </select>
    </div>
  </div>;
}
