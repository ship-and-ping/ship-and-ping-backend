import { useId, type CSSProperties } from "react";
import { workingStatuses, type AiJobStatus } from "./ai-report-api";
import { sheepFillBox, sheepFootY, sheepScale, sheepShadowY } from "./sheep-size";

/**
 * 쉽앤핑 캐릭터 M3 B 보슬보슬 마시멜로, 클레이(T161 확정, T163 적용).
 * 원본: docs/design/mascot-2026-12/m3b-clay*.svg. 몸·색·3D 값은 원본 그대로이고 상태는 눈 모양으로만 바꾼다.
 * 크게 한 번 나오는 곳은 인라인 <Sheep>, 58px 이하나 여러 번 나오는 곳은 흐림 필터 비용이 없는 PNG <SheepImage>를 쓴다.
 */
export type MascotFace = "normal" | "alert" | "look" | "happy";

/** 상태를 전할 때 읽어 줄 글. 색·표정만으로 상태를 전하지 않는다. */
export const faceLabel: Record<MascotFace, string> = {
  normal: "괜찮아요",
  alert: "문제 있어요",
  look: "AI가 원인을 조사하는 중이에요",
  happy: "해결됐어요",
};

/** 문제 열림 = 문제 눈, AI 조사 진행 중 = 조사 중 눈, 해결 = 웃는 눈, 그 밖 = 평소. */
export function mascotFace({ incident, ai }: { incident?: string; ai?: AiJobStatus | null }): MascotFace {
  if (incident === "resolved") return "happy";
  if (incident !== "open") return "normal";
  return ai && workingStatuses.includes(ai) ? "look" : "alert";
}

const body =
  "M68 67 A9.5 9.5 0 0 1 84 63 A9.5 9.5 0 0 1 100 62 A9.5 9.5 0 0 1 116 63 A9.5 9.5 0 0 1 132 67 A9.5 9.5 0 0 1 139 80 A9.5 9.5 0 0 1 140 96 A9.5 9.5 0 0 1 140 112 A9.5 9.5 0 0 1 140 128 A9.5 9.5 0 0 1 139 144 A9.5 9.5 0 0 1 132 157 C122 165 78 165 68 157 A9.5 9.5 0 0 1 61 144 A9.5 9.5 0 0 1 60 128 A9.5 9.5 0 0 1 60 112 A9.5 9.5 0 0 1 60 96 A9.5 9.5 0 0 1 61 80 A9.5 9.5 0 0 1 68 67 Z";

/** 원본 200×200 판에서 캐릭터와 바닥 그림자 흐림, 핑 고리가 드는 부분만 자른 창. PNG도 같은 창으로 내보낸다. */
export const mascotViewBox = "40 50 120 140";

function Eyes({ face }: { face: MascotFace }) {
  if (face === "alert") return <g className="sheep-eye">
    <g fill="#2E2347"><circle cx="88" cy="109" r="9" /><circle cx="112" cy="109" r="9" /></g>
    <g fill="#FFFFFF"><circle cx="85" cy="106" r="2.8" /><circle cx="109" cy="106" r="2.8" /></g>
  </g>;
  if (face === "look") return <g className="sheep-eye" fill="#2E2347">
    <ellipse cx="93" cy="102" rx="5.5" ry="8" /><ellipse cx="117" cy="102" rx="5.5" ry="8" />
  </g>;
  if (face === "happy") return <g className="sheep-eye" fill="none" stroke="#2E2347" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M81 114 Q88 101 95 114" /><path d="M105 114 Q112 101 119 114" />
  </g>;
  return <g className="sheep-eye" fill="#2E2347">
    <ellipse cx="88" cy="110" rx="5.5" ry="8.5" /><ellipse cx="112" cy="110" rx="5.5" ry="8.5" />
  </g>;
}

/**
 * fill: 양 크기 결정 '라'(sheep-size.ts). 몸을 발밑 기준, 그림자를 그 중심 기준으로 1.3배 키우고 넓힌 창으로 그린다.
 * label: 표정이 상태를 전할 때(문제 상세 머리) 읽어 줄 글. 없으면 장식으로 숨긴다.
 */
export function Sheep({ face = "normal", fill = false, label }: { face?: MascotFace; fill?: boolean; label?: boolean }) {
  // 한 화면에 여럿 그려도 그라데이션·흐림 ID가 겹치지 않게 한다.
  const id = "m3b" + useId().replace(/[^A-Za-z0-9_-]/g, "");
  const grow = (y: number) => fill ? `translate(100 ${y}) scale(${sheepScale}) translate(-100 -${y})` : undefined;
  const box = fill ? sheepFillBox : { x: 40, y: 50, w: 120, h: 140 };
  return (
    <span aria-hidden={label ? undefined : true} role={label ? "img" : undefined} aria-label={label ? faceLabel[face] : undefined}
      className="sheep" data-face={face}>
      <svg xmlns="http://www.w3.org/2000/svg" viewBox={fill ? `${box.x} ${box.y} ${box.w} ${box.h}` : mascotViewBox} width={box.w} height={box.h} aria-hidden="true">
        <defs>
          <radialGradient id={id + "-g"} cx="0.38" cy="0.3" r="0.82">
            <stop offset="0" stopColor="#FFFFFF" /><stop offset="0.42" stopColor="#F1EAFB" />
            <stop offset="0.8" stopColor="#C8B6EA" /><stop offset="1" stopColor="#A28DD3" />
          </radialGradient>
          <filter id={id + "-b"} x="-50%" y="-80%" width="200%" height="260%"><feGaussianBlur stdDeviation="4" /></filter>
        </defs>
        <circle className="sheep-pings" cx="100" cy="112" r="56" fill="none" stroke="#76E7C4" strokeWidth="4" opacity="0" />
        <g className="sheep-sheep">
          <ellipse cx="100" cy="176" rx="44" ry="7" fill="#261B40" opacity="0.26" filter={`url(#${id}-b)`} transform={grow(sheepShadowY)} />
          <g transform={grow(sheepFootY)}>
            <path d={body} fill={`url(#${id}-g)`} />
            <ellipse cx="78" cy="84" rx="10" ry="16" fill="#FFFFFF" opacity="0.85" filter={`url(#${id}-b)`} />
            <g fill="#FFFFFF" opacity="0.3"><circle cx="120" cy="88" r="9" /><circle cx="124" cy="138" r="10" /><circle cx="78" cy="144" r="9" /></g>
            <Eyes face={face} />
          </g>
        </g>
      </svg>
    </span>
  );
}

/**
 * 같은 그림을 미리 내보낸 PNG(48px 기준 1·2·3배, web/public/mascot/). 흐림 필터를 다시 그리지 않는다.
 * label을 주면 상태를 읽어 주고, 없으면 장식으로 숨긴다.
 */
export function SheepImage({ face = "normal", size = 48, label }: { face?: MascotFace; size?: number; label?: boolean | string }) {
  const file = (scale: number) => `/mascot/m3b-${face}-${48 * scale}.png`;
  const alt = label === true ? faceLabel[face] : label || "";
  return <img className="sheep sheep-img" data-face={face} src={file(1)} srcSet={`${file(2)} 2x, ${file(3)} 3x`}
    width={size} height={Math.round(size * 140 / 120)} style={{ "--sheep-size": size + "px" } as CSSProperties} alt={alt} aria-hidden={alt ? undefined : true} decoding="async" />;
}
