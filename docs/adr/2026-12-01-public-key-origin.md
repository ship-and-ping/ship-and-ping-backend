# 공개 키(sp_pub_) 남용 완화: 등록한 웹 주소의 출처만 받기

- 날짜: 2026-12-01
- 상태: 채택 (T92)
- 구현: `supabase/migrations/20261201000100_security_hardening.sql`(`public.lookup_key_access`), `worker/src/limits.rs`(`app_origin`·`origin_allowed`), `worker/src/endpoint.rs`(수집 경로), `web/src/domain.ts`·`web/src/Connect.tsx`(안내)
- 테스트: `worker/src/limits.rs` 단위 테스트, `worker/tests/http.rs`(Origin 없음·다른 출처·http·같은 출처), `supabase/tests/rpc_audit.sql`(권한), `web/src/connect-prompt.test.ts`, `web/src/onboarding.test.tsx`

## 왜

브라우저만 쓰는 앱은 공개 키(`sp_pub_`)를 번들에 넣는다. 누구나 개발자 도구로 키를 볼 수 있으므로, 다른 사람이 그 키로 가짜 실패 기록을 보내 거짓 알림(문제 열림·메일·푸시)을 띄우거나 앱별 수집 한도(분당 20묶음·하루 2,000묶음)를 먼저 써 버려 진짜 기록을 막을 수 있다. 공개 키는 "쓰기 전용"이라 읽기는 못 하지만, 알림 서비스에서는 쓰기만으로도 피해가 난다.

## 선택

1. **앱에 웹 주소가 있으면, 그 앱의 공개 키 요청은 `Origin`이 그 주소의 출처일 때만 받는다.**
   - 출처는 `scheme://host[:port]`다. 주소의 경로·쿼리·조각은 보지 않고, 기본 포트(443)는 생략, 호스트는 소문자·punycode로 맞춘다(`url::Url::origin`). `https://shop.test/app`을 등록하면 `https://shop.test`에서 온 요청만 받는다.
   - `Origin`이 없거나 `null`이거나 다르면 **403 `origin denied`**. 앱별 한도를 쓰기 전에 거절해, 다른 사이트에서 보낸 요청이 이 앱의 한도를 깎지 못한다.
   - 브라우저는 GET·HEAD가 아닌 요청에 늘 `Origin`을 붙인다(fetch, keepalive fetch, `sendBeacon` 모두). 그래서 정상 브라우저 수집은 영향이 없다.
2. **주소가 없으면 지금처럼 받는다.** 웹 주소는 선택 입력이고 휴대폰 앱·서버 앱은 주소가 없거나 무관하다. 연결 화면의 공개 키 안내에 "웹 주소를 적으면 그 주소에서 온 기록만 받아요"를 넣어 켜는 방법을 알린다.
3. **서버 키(`sp_srv_`)는 보지 않는다.** 서버 키는 비밀이라 서버에서만 쓰고, 서버 요청에는 `Origin`이 없다. DB가 서버 키에는 주소를 돌려주지 않는다(`lookup_key_access`의 `case when k.kind='pub'`).
4. **어디서 검사하나 — Worker.** `Origin`은 HTTP 헤더라 DB까지 가지 않는다. Worker가 키 조회 때 `public.lookup_key_access(hash)`로 `{app, url}`을 함께 받고, isolate 캐시(5분)에 출처를 같이 둔다. 추가 DB 왕복은 없다. 주소를 바꾸면 최대 5분 뒤에 반영된다.
5. **수집 한도는 그대로 둔다.** 이미 앱별 분당 20묶음·하루 2,000묶음(isolate 단위 근사치, `worker/src/limits.rs`)이 공개 키에도 걸려 있다. 묶음당 기록 100건 상한과 함께, 한 isolate에서 가짜 기록이 분당 2,000건을 넘지 못한다. 이번에 확인만 하고 숫자는 바꾸지 않았다.

### 버린 선택

- **CORS로 막기**: `Access-Control-Allow-Origin`을 앱 출처로 좁혀도 `sendBeacon`·`no-cors` 요청은 서버에 도착해 저장된다. CORS는 응답 읽기만 막으므로 수집 남용에는 효과가 없다. 응답 헤더는 지금처럼 `*`로 둔다.
- **공개 키에 서명·토큰 교환 붙이기**: 브라우저만 쓰는 앱에는 비밀을 둘 곳이 없어 결국 같은 문제로 돌아온다.
- **주소가 없으면 공개 키를 막기**: 지금 연결된 앱 대부분이 주소 없이 쓰고 있어 기록이 끊긴다.
- **localhost 자동 허용**: 개발 중 로컬 기록이 운영 그래프에 섞이고, 가짜 기록을 보낼 쉬운 문도 된다. 대신 연결 요청문에 "로컬에서 시험하려면 앱 주소를 잠시 비워 두라고 알려 줘"를 넣었다.

## 남은 위험

- **`Origin`은 브라우저 밖에서 꾸밀 수 있다.** curl이나 스크립트는 `Origin: https://shop.test`를 그냥 붙인다. 이 완화는 "다른 웹사이트에 키를 심어 방문자 브라우저로 보내기"와 "아무 생각 없이 복사한 키로 보내기"를 막을 뿐, 의도적인 공격자를 막지 못한다. 그런 공격은 앱별 한도·묶음 크기 상한·문제 판정의 최소 건수(실패 5건 이상 등)로 피해 폭만 줄인다.
- **한도는 isolate 단위 근사치다.** 여러 isolate가 동시에 받으면 앱별 한도가 그 수만큼 늘어난다.
- **주소 변경은 최대 5분 늦게 반영된다**(키 조회 캐시).
- **주소를 등록하면 다른 출처의 정상 기록도 거절된다.** 미리보기 배포 주소(`*.vercel.app` 등), 주소를 바꾼 뒤 옛 도메인, 로컬 개발 기록이 403이 된다. 여러 출처를 허용하는 목록은 필요해지면 따로 정한다.
- **배포 순서**: Worker가 새 RPC `lookup_key_access`를 부르므로 **DB 마이그레이션을 먼저** 적용하고 Worker를 배포한다. 옛 Worker가 쓰는 `lookup_key_app`은 남겨 두어 DB를 먼저 올려도 끊기지 않는다. 반대 순서면 새 Worker의 첫 키 조회가 503이 된다.
