import type { CSSProperties } from "react";

/**
 * 화면마다 양 크기(T172). 값은 B5 시안 "양 크기" 표의 1.25배 열이다
 * (docs/design/glass-2026-12/b5.html, origin/design/T170-glass-b5).
 * 상자 크기는 이 1.25배 열로 정했고 양 몸은 아래 '라'로 더 키운다. 바꿀 때는 이 표만 고친다.
 *
 * 표의 숫자는 시안의 200×200 판 크기다. 앱 그림(Sheep)은 그 판에서 키운 양이 드는 창(sheepFillBox)만 잘라 그리므로
 * 같은 양 크기가 되려면 그림 폭 = 표 값 × 창 폭 / 200 이다(sheepWidth).
 */
export const sheepSize = {
  /** 내 앱 처음(앱 없음) PC · 휴대폰. 양 아래에 글이 오는 세로 배치 */
  mineFirstPc: 120,
  mineFirstPhone: 100,
  /** 내 앱 다 괜찮음 PC · 휴대폰 */
  mineOkPc: 90,
  mineOkPhone: 80,
  /** 내 앱 문제 있음 PC. 휴대폰은 B4대로 요약 문장만 */
  mineBadPc: 80,
  /** 앱 모드 문제 화면 가운데 양(V2-T16). 시안의 양 몸 폭 104px에 맞춘 값 */
  issueScene: 184,
  /** 웹 문제 화면의 양(V2-T17). PC와 휴대폰 시안 모두 양 몸 폭이 130px이라 한 값 */
  issueWeb: 226,
  /** 연결하기 기다림·도착 PC · 휴대폰. 제목 줄 왼쪽에 양, 오른쪽에 글 두 줄(B4 wait-line). 깊게 추적의 첫 결과 기다림·도착도 같은 값(T173) */
  connectPc: 70,
  connectPhone: 60,
  /** 소개 첫 판 오른쪽 장면 PC · 휴대폰(T174). B4 장면 양 300 · 150의 1.25배 열 */
  landingPc: 375,
  landingPhone: 176,
  /** 로그인 · 회원 가입 · 비밀번호 찾기 · 로그인 승인 카드 PC · 휴대폰(T174). PC는 카드 왼쪽 소개 칸 위, 휴대폰은 카드 맨 위 한 줄 왼쪽 */
  authPc: 210,
  authPhone: 64,
} as const;

/**
 * 양 크기 결정 '라'(사용자 선택, 2026-12-24): 상자는 위 1.25배 그대로, 양 그림 위쪽 빈 공간(200판 y 53 위)을 쓰도록
 * 몸을 발밑 기준 1.3배로 키운다. 몸은 발밑(200판 y 163, 81.5%), 그림자는 그 중심(y 176, 88%)을 기준으로 키운다.
 * 몸 윗변은 반지름 9.5 호라 꼭짓점(y 62)보다 볼록해 실제 위 끝이 y 약 58.1이다. 좌우 끝도 호 때문에 x 약 55.6~144.4다.
 * 1.3배 때 그 위 끝은 y 약 26.6이라 아래 창(위 끝 y 23) 안에 든다.
 * 움직임 '생동'(T175)의 떠오르기·숨쉬기가 겹치면 위 끝이 y 약 13.9까지 올라가 창 위로 약 9 나간다.
 * 창은 그대로 두고 overflow: visible로 보인다(styles/sheep-motion.css 머리 주석에 계산이 있다).
 */
export const sheepScale = 1.3;
export const sheepFootY = 163;
export const sheepShadowY = 176;
/** 키운 양이 드는 창(200판 단위). 원래 창(40 50 120 140)과 같은 6:7 비율로 위·옆을 넓혔고 아래 끝(y 191)은 그대로다 */
export const sheepFillBox = { x: 28, y: 23, w: 144, h: 168 } as const;

/** 시안 판 크기 → 앱 그림 폭(px). 키운 양(sheepFillBox) 기준 */
export const sheepWidth = (size: number) => Math.round(size * sheepFillBox.w / 200);

/** PC와 휴대폰 크기를 CSS 변수로 넘긴다. 화면 폭에 따라 어느 쪽을 쓸지는 CSS가 고른다(ui.css --sheep-pc, --sheep-phone). */
export const sheepVars = (pc: number, phone: number) =>
  ({ "--sheep-pc": sheepWidth(pc) + "px", "--sheep-phone": sheepWidth(phone) + "px" }) as CSSProperties;
