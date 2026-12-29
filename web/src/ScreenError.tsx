import { Component, useEffect, useRef, type ReactNode } from "react";
import { SheepImage } from "./Sheep";
import "./styles/screen-error.css";

/**
 * 화면 오류 안내(V2-T8). 화면을 그리다 오류가 나면 빈 화면 대신 이 안내를 보인다. 앱 모드와 브라우저 탭이 함께 쓴다.
 * 오류 원문과 사용자 데이터는 화면에도 기록에도 남기지 않는다(main.tsx의 onCaughtError도 고정 문장만 남긴다).
 * 다시 열기는 사용자가 누를 때만 화면을 새로 연다. 같은 오류로 돌아와도 이 안내가 다시 나올 뿐 저절로 되풀이하지 않는다.
 */
export class ScreenErrorBoundary extends Component<{ home: string; reload?: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? <ScreenError home={this.props.home} reload={this.props.reload} /> : this.props.children;
  }
}

export function ScreenError({ home, reload = () => location.reload() }: { home: string; reload?: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);
  return (
    <main className="screen-error" id="main">
      <SheepImage face="alert" size={96} />
      <h1 ref={heading} tabIndex={-1}>문제가 생겼어요</h1>
      <p role="alert">화면을 그리다 멈췄어요. 다시 열어도 같으면 홈으로 가 주세요.</p>
      <div className="screen-error-actions">
        <button type="button" className="screen-error-btn" onClick={reload}>다시 열기</button>
        <a className="screen-error-btn is-quiet" href={home}>홈으로</a>
      </div>
    </main>
  );
}
