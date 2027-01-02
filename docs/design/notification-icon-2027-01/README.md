# 알림 아이콘 양 (V2-T9, 2027-01-02)

안드로이드 상태 표시줄과 알림 목록의 작은 아이콘을 종에서 쉽앤핑 양으로 바꿨다. 파일은 `android/app/src/main/res/drawable/ic_notification_icon.xml`이다.

## 그림을 고친 이유

원본은 `docs/design/mascot-2026-12/m3b-mono.svg`다. 윤곽을 그대로 24px로 줄이면 몽글 하나의 튀어나온 높이가 1px보다 작아 모서리가 둥근 네모로 보였다. 그래서 작은 크기에 맞게 네 가지를 고쳤다.

| 항목 | 원본 | 알림 아이콘 |
|---|---|---|
| 몽글 개수 | 위 4개, 양옆 6개씩 | 위 3개, 양옆 2개씩 |
| 아래쪽 | 거의 평평한 곡선 | 둥근 곡선 |
| 눈 너비와 높이 | 24px로 줄이면 2.6 × 3.8 | 3 × 5 |
| 눈 사이 | 24px로 줄이면 2.2 | 2 |

투명 바탕에 흰색 path 하나이고 눈 두 개는 evenOdd 구멍이다. 24dp 판에서 잰 여백은 위 1.8, 아래 2.1, 양옆 2.7이다.

## 크기별 비교

왼쪽은 24px를 7배로 키운 것이고, 오른쪽으로 24, 36, 48, 72, 96px다. 위 줄이 예전 종, 아래 줄이 양이다. 24px에서 눈 가운데는 완전히 뚫려 있고 두 눈 사이에는 꽉 찬 2px가 남는다.

![예전 종과 새 양 비교](compare-bell-sheep.png)

## 안드로이드 16 에뮬레이터 캡처

0.1.5 debug 앱을 새 AVD에 설치하고 찍었다.

| 화면 | 밝은 화면 | 어두운 화면 |
|---|---|---|
| 상태 표시줄 | ![밝은 상태 표시줄](status-bar-light.png) | ![어두운 상태 표시줄](status-bar-dark.png) |
| 알림 목록 | ![밝은 알림 목록](shade-light.png) | ![어두운 알림 목록](shade-dark.png) |

`adb shell cmd notification post -i @com.shipandping.app:drawable/ic_notification_icon`은 이 이미지에서 `invalid icon`으로 거절됐다. 대신 설치한 debug 앱의 사용자로 `app_process`를 실행해, 매니페스트의 `SMALL_ICON`이 가리키는 리소스로 알림을 띄웠다. 실제 웹 푸시가 아니라 시험용 알림이다.
