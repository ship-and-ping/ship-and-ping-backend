-- T93: 허용 출처의 포트를 1~65535로 제한한다.
-- 20261201000100_security_hardening.sql의 제약은 포트 자리에 다섯 자리 수(65536~99999)도 받았다.
-- 화면은 URL 해석이 막지만 API로 직접 넣으면 Worker가 그 출처를 버리고, 남은 출처가 없으면 검사가 꺼진다.
-- 포트 부분만 바꾸고 나머지 조건(최대 5개·null 없음·https 소문자 출처·:443 생략·중복 없음)은 그대로 둔다.
alter table public.apps
 drop constraint apps_allowed_origins,
 add constraint apps_allowed_origins check (
  cardinality(allowed_origins) <= 5
  and array_position(allowed_origins, null) is null
  and (cardinality(allowed_origins) = 0 or (
   (array_to_string(allowed_origins, ' ') || ' ')
    ~ '^(https://[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*(:([1-9][0-9]{0,3}|[1-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-5]))? )+$'
   and (array_to_string(allowed_origins, ' ') || ' ') !~ ':443 '
   -- 같은 출처를 두 번 적지 않는다(앞뒤 공백으로 감싼 목록에서 같은 낱말이 다시 나오면 중복).
   and (' ' || array_to_string(allowed_origins, ' ') || ' ') !~ ' ([^ ]+) (.* )?\1 '
  ))
 );
