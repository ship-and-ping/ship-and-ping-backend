# T82 앱 아이콘을 영문 워드마크로 교체

홈 화면·알림·브라우저 탭 아이콘을 양 캐릭터에서 영문 워드마크 "Ship & Ping"으로 바꿨다. 앱 안 화면의 양 캐릭터(`Sheep.tsx`, 설치 안내의 `/sheep-192.png`)는 그대로다.

## 전후 비교

| 쓰이는 곳 | 전 | 후 |
|---|---|---|
| iOS 홈 화면 (180) | ![전](before/apple-touch-icon-180.png) | ![후](after/apple-touch-icon-v2-180.png) |
| 알림·Android (192) | ![전](before/sheep-192.png) | ![후](after/icon-wordmark-192.png) |
| 설치 화면 (512) | <img src="before/sheep-512.png" width="256" alt="전"> | <img src="after/icon-wordmark-512.png" width="256" alt="후"> |
| Android 마스크용 (512) | <img src="before/sheep-maskable-512.png" width="256" alt="전"> | <img src="after/icon-wordmark-maskable-512.png" width="256" alt="후"> |
| 브라우저 탭 (32) | 없음 | ![후](after/favicon-32.png) |
| 브라우저 탭 (16) | 없음 | ![후](after/favicon-16.png) |

32px을 8배로 키운 모습: ![favicon 8배](after/favicon-32-zoom8x.png)

## 만든 방법

원본은 `docs/design/brand/ship-and-ping-wordmark.png`(512×512, 배경 `#22143B`). macOS 기본 도구 `sips`만 썼다.

| 결과 파일 (`web/public/`) | 크기 | 만든 방법 |
|---|---|---|
| `icon-wordmark-512.png` | 512 | 글자 묶음이 원본에서 27px 아래로 치우쳐 있어, 글자 중심 기준 458×458로 자른 뒤 배경색으로 512까지 채워 가운데로 옮겼다. 글자 크기는 원본과 같다. |
| `icon-wordmark-192.png` | 192 | 위 512를 줄임. manifest와 푸시 알림 아이콘에 쓴다. |
| `apple-touch-icon-v2.png` | 180 | 위 512를 줄임. |
| `icon-wordmark-maskable-512.png` | 512 | 위 512를 70%(358)로 줄이고 배경색으로 512까지 채웠다. 글자 묶음의 모서리까지 거리가 약 196px로, 안전 영역(지름 80% 원, 반지름 204.8px) 안에 든다. |
| `favicon-32.png`, `favicon-16.png` | 32, 16 | 여백을 뺀 458×458 조각(글자가 가로의 97%)을 줄였다. 32px에서는 "Ship& Ping"이 읽히고, 16px에서는 글자 모양과 민트색 점으로 구분되는 정도다. |

## 캐시

옛 파일 이름(`apple-touch-icon.png`, `sheep-512.png`, `sheep-maskable.png`)은 지우고 새 이름을 썼다. `sheep-192.png`는 설치 안내 화면 안의 캐릭터 그림으로 계속 쓰여 남겼다. 이미 홈 화면에 추가한 iOS 기기는 아이콘을 다시 받지 않으므로, 지웠다가 다시 추가해야 새 아이콘이 보인다.
