# T76 작업 보고

PR [#73](https://github.com/ship-and-ping/ship-and-ping-backend/pull/73) · 브랜치 `feat/T76-redesign-a` · 병합하지 않음.

**먼저 알아야 할 것**: 화면 캡처가 없어요. 실행 가드가 캡처 스크립트(`npm run qa:t76 after`)를 막아 화면을 눈으로 확인하지 못했고, 소스 대조와 자동 테스트로만 검증했어요. 스킬 점검도 같은 이유로 모두 소스 기준이에요. 병합 전에 사람이 스크립트를 한 번 돌려 봐야 해요([확인 기록](README.md)).

## 주소 (옛 주소 → 새 주소)

| 페이지 | 옛 주소 | 새 주소 |
|---|---|---|
| 내 앱 | `/apps` | 같음 |
| 앱 개요 | `/apps/:id` | 같음 |
| 문제 목록 | `/apps/:id#issues` | `/apps/:id/issues` (자동 이동) |
| 문제 상세 | `/apps/:id/issues/:issue` (`#verification` 포함) | 같음 |
| 기능 목록 | `/apps/:id#features` | `/apps/:id/features` (자동 이동) |
| 기능 상세 | `/apps/:id/features/:feature` | 같음 |
| 깊게 볼 기능 | `/apps/:id/features/deep/:tracking` | 같음 |
| 서버 상태 | 앱 홈 그래프 아래 구역, 앱 설정의 앱 프로필 | `/apps/:id/server` |
| 외부 확인 | 앱 설정 안의 구역 | `/apps/:id/probes` (앱 설정에 링크) |
| 알림 설정 | `/apps/:id/notifications`, `/apps/notifications` | 같음 |
| 앱 설정 · 연결 | `/apps/:id/settings` · `/apps/:id/connect` | 같음 |
| 내 계정 | `/account` | 같음 |
| 더보기(휴대폰) | 머리말의 [메뉴] 단추 | `/apps/:id/more` |

알림 메일·푸시의 문제 링크(`/apps/:id/issues/:issue`)는 주소가 그대로라 끊기지 않아요.

## 공통 부품

`web/src/ui.tsx` + `web/src/styles/ui.css`

| 부품 | 이름 | 바꿔 넣은 곳 |
|---|---|---|
| 현재 위치 줄 + 제목 | `PageHead` | 모든 회원 페이지의 `<h1>`과 "홈으로" 링크, 제목 위 작은 머리표 |
| 카드 | `Card` (`.sp-card`, 기존 `.panel`과 같은 모양) | 개요·문제·기능·서버·문제 상세의 구역 |
| 숫자 카드 | `StatRow`, `StatCard` | 개요의 열린 문제 수·사용·실패율·보통 걸린 시간·서버 CPU |
| 상태 배지 | `StatePill`, `StatusBadge` | 앱 카드, 기능 표, 문제 줄, 알림 설정의 글리프 배지(⚠ ✓ ◷) |
| 표 | `.sp-table` | 기능 목록(옛 줄 목록), 버전 비교 표 |
| 문제 줄 | `IssueRows` | 개요의 최근 문제, 문제 목록 |
| 거르기 단추 | `Chips` | 문제 목록, 기능 목록 |
| 빈 화면 | `EmptyState` | 문제 없음, 기능 없음, 서버 기록 없음 |
| 로딩 | `LoadingState` | 기록 불러오는 중 |
| 오류 | `ErrorState` | 기록 불러오기 실패 |

## 글자 단계와 정렬 규칙

| 토큰 | 크기 | 쓰는 곳 |
|---|---|---|
| `--sp-type-page` | 22px | 페이지 제목 |
| `--sp-type-card` | 18px | 카드 제목 |
| `--sp-type-body` | 16px | 본문·버튼·입력·표의 칸 |
| `--sp-type-sub` | 14px | 보조글·표 머리·메뉴 |
| `--sp-type-caption` | 13px | 시각·배지·현재 위치 줄·그래프 눈금 |
| `--sp-type-num` | 28px (휴대폰 24px) | 숫자 카드의 큰 값 |

- 글은 왼쪽, 표의 숫자 열은 오른쪽 + 같은 자릿수 폭 + 천 단위 구분
- 카드 안 제목·본문·버튼의 왼쪽 시작선 일치, 카드 안쪽 20px(휴대폰 16px)·카드 사이 16px(12px)·구역 사이 24px
- 한 줄 길이 65자, 카드 안에 카드 금지, 둥근 상자 한쪽 색 막대 금지
- `ui.css`에 토큰 아닌 `font-size`가 있으면 `web/ui-css.test.ts`가 실패

자세한 규칙은 [디자인 시스템 11장](../../../design-system.md).

## 스킬별로 확인한 것과 바꾼 것

| 스킬 | 어떻게 썼나 | 확인한 것 | 바꾼 결정 |
|---|---|---|---|
| ui-ux-pro-max | 검색 스크립트는 인터프리터 실행이라 돌리지 않고 규칙 문서(`quick-reference.md`)를 읽음 | 정보 구조, 내비게이션, 글자 단계, 표 | 글자 단계 고정(`font-scale`), 숫자 열 `tabular-nums`(`number-tabular`), 한 줄 65자(`line-length`), 1024px 이상 사이드바·아래 탭 최상위만(`adaptive-navigation`, `bottom-nav-top-level`), 위쪽 탭 줄 제거(`avoid-mixed-patterns`), 현재 위치 줄(`breadcrumb-web`), 빈 화면에 다음 행동(`empty-states`), 이모지 아이콘 금지 |
| frontend-design | 구현 방향 정하는 데 사용 | 시안 A가 방향을 고정하므로 남는 선택만 | 카드마다 같은 그림자를 두지 않고 테두리만, 어두운 메뉴 한 곳만 강하게, 제목 위 작은 머리표("앱 홈"·"기능 상세") 삭제, 장식용 움직임 없음, 개요에서 같은 숫자를 두 번 보여 주던 시안의 '기능별 사용 막대' 생략 |
| impeccable | 실행 파일은 돌리지 않고 `craft-floor`·`operate`·`audit` 기준 문서로 소스 점검 | 금지 항목, 겹친 카드, 아이콘, 브라우저 기본 표면, 큰 글자, 색 토큰 | 한쪽 색 막대 3곳 제거(메뉴 현재 항목·알림 경고·키 안내), 카드 속 색 상자 3종을 선·간격으로(열린 문제 카드·판단 근거·숫자 타일), 남은 글리프를 SVG로, 글 선택 색·메뉴 스크롤바·체크 색 지정, 메뉴 폭과 아래 탭 높이를 rem으로, 어두운 메뉴의 색을 토큰으로, 제목 줄바꿈 균형 |
| break-ui | 토글 대신 캡처 스크립트의 `worst` 장면에 최악 사례 데이터를 넣고, 깨짐은 CSS에서 추론 | 긴 앱·기능 이름, 끊기지 않는 영문, 한 글자 이름, 0건, 900만 건, 서버 기록 없음, 글자 200%(재확인 필요: 이전 캡처는 확대가 적용되지 않아 원본과 같았음. 스크립트를 고쳤고 매니저 재캡처 전까지 미확인) | 1359px 이하에서 2단을 한 단으로(표 숫자 열 넘침), 개요 표에서 '평소' 열 생략, 표 든 카드는 가로 넘침 시 스크롤, 말줄임되는 앱 이름에 `title`, 버전 표 숫자에 천 단위 구분, 숫자 카드 최소 폭을 rem으로 |
| mobile-native | 소스 점검. 실제 휴대폰 확인은 못 함 | 가리킴 표시, 누름 표시, 화면 높이, 입력 확대, 안전 영역, 길게 누르기 | 가리킴을 `(hover: hover) and (pointer: fine)`으로, 탭·메뉴·줄에 `:active`, 터치 기기에서 선택 칸 16px, `viewport-fit=cover` 추가와 좌우 여백 정리, 메뉴 글자 선택 방지, `touch-action: manipulation` |

고치지 않고 둔 것: `theme-color`는 한 값(#261B40)이라 휴대폰 밝은 테마의 흰 머리말과 색이 달라요. 설치 앱 매니페스트·브랜드와 맞춘 기존 결정이라 그대로 뒀어요. 속도 변화 문장의 화살표(↗ ↘)도 기존 문구라 그대로예요.

## 바꾼 주요 파일

| 파일 | 내용 |
|---|---|
| `web/src/ui.tsx`, `web/src/styles/ui.css` | 새 공통 부품과 회원 화면 스타일 |
| `web/src/Layout.tsx` | 왼쪽 메뉴, 휴대폰 머리말, 아래 탭, 더보기 |
| `web/src/App.tsx` | 새 주소, 외부 확인·더보기 페이지 |
| `web/src/Monitor.tsx` | 개요·문제 목록·기능 목록·서버 상태·기능 상세·문제 상세 배치 |
| `web/src/incident-view.ts` | `Monitor.tsx`에 있던 문제 문구·요청문 입력 계산을 원문 그대로 옮김 |
| `web/src/Chart.tsx` | 페이지마다 필요한 부분만 그리는 `show` 옵션 |
| `web/src/styles/tokens.css`, `dashboard.css`, `app.css` | 토큰 추가, 옛 틀 스타일 삭제 |
| `web/src/AppSettings.tsx`, `Notifications.tsx`, `Account.tsx`, `Connect.tsx`, `DeepPage.tsx` | 현재 위치 줄, 배지·아이콘 교체 |
| `web/src/routes.test.tsx`, `web/ui-css.test.ts` | 새 테스트 |
| `web/qa/t76-redesign.mjs` | 캡처 스크립트(실행은 못 함) |
| `docs/design-system.md` | 11장 추가 |

## 결과

- `npm test`: 27개 파일 3,176건 통과 (새 테스트 39건)
- `npm run lint`, `npm run build`: 통과
- PR #73 CI: docs·secrets·web 통과
- main 병합(T72·T74): `issue-prompt.ts`·`incident-diagnosis.ts`·`monitor-data.ts`는 main과 차이 없음

## 병합 전 수정

- 글자 200% 캡처: 초기화 스크립트 대신 화면이 그려진 뒤 `html { font-size: 200% }`를 넣고, 루트 글자가 32px인지 검사해요. 이전 `-200` 캡처는 확대가 안 된 것이라 재캡처가 필요해요.
- 휴대폰 내 앱 머리말에 전체 알림 설정(`/apps/notifications`) 종 단추를 추가했어요.
- 열린 문제 상세의 아래 고정 '요청문 복사'를 아래 탭 바로 위에 되살렸고, 본문 아래 여백에 그 높이를 더했어요.
- 실패율: 1% 미만은 소수 첫째(0.1% 미만은 둘째) 자리, 0.01% 미만은 '0.01% 미만'. 개요·버전 비교 표·결과 줄에 같이 적용했어요.
- 닫힌 '자세히' 카드의 격자 간격을 없애고 위아래 안쪽을 줄였어요.
- 웹 테스트 3,183건·린트·빌드 통과.

## 남은 것

- 캡처와 눈으로 보는 확인(가장 큰 빈틈). 정렬·간격은 그려 봐야 확정돼요
- 실제 휴대폰에서 아래 탭·홈 표시줄·가로 방향 확인(`viewport-fit=cover`를 새로 켬)
- gitleaks가 이 기기에 없어 로컬 검사는 패턴 검색으로 대신했어요(CI의 gitleaks는 통과)
- reviewflow 리뷰는 보조 에이전트 금지 지시 때문에 돌리지 않았어요
- 휴대폰에서 기능 표를 줄 목록으로 바꾸면 화면 낭독기의 표 역할이 사라져요(줄마다 요약 문장으로 대신함)
