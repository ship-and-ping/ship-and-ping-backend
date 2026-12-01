# T92 수정 1 — PR #82 검수 지적 반영 (브랜치 fix/T92-security-hardening, 머지 금지)

너는 작업 에이전트(Claude Code)다. 같은 브랜치에 커밋, 일반 push → worker_done. **병합·운영 DB 적용·배포 금지.**
셸 변수·명령 치환·인터프리터 실행 대신 경로를 그대로 쓰고 Read·Write·Edit 도구를 사용하세요(커밋 메시지는 Write로 파일에 쓰고 `git commit -F`). check-deliverables.sh·로컬 DB 명령은 가드에 막히니 CI로 확인. 가드에 막히면 `orca orchestration ask`. 테스트 먼저.

## 먼저 읽기
검수 보고: `/private/tmp/claude-501/-Users-gimtaehyeong-orca-workspaces-ship-and-ping-backend-ship-and-ping-T92-review/3f9068b4-28e2-44ac-87ab-e527be71eb76/scratchpad/T92-review.md`
(참고: 운영 DB 확인 결과 지금 "공개 키 + 앱 주소 있음" 앱은 0개라 당장 깨질 앱은 없음 — 그래도 앞으로를 위해 아래처럼 바꾼다.)

## 고칠 것
1. [중간 M1] **앱 주소를 그대로 수집 필터로 쓰지 않는다.** 앱 주소는 지금까지 "선택·아무 링크(랜딩·스토어 링크 가능)"였다. 대신 앱 설정에 **따로 켜는 설정**을 만든다: "이 웹 주소에서 온 기록만 받기"(기본 꺼짐) + 허용 출처 목록(최대 5개, https 출처만, `https://example.com`·`https://www.example.com`처럼 각각 적음). 켜져 있고 목록이 있을 때만 공개 키 기록의 Origin을 검사한다. 화면 문구·명세(141행 부근)·연결 화면 안내를 이 동작에 맞게.
2. [중간 M2] Origin 검사는 **기록 전송(/v1/ingest)에만** 건다. `/v1/feature-map`·`/v1/profile`은 AI가 터미널에서 보내는 경우가 있으므로 검사하지 않는다(서버 키 경로와 같이). 테스트.
3. [낮음 L1] www/apex·포트·대소문자는 정규화해 비교(스킴+호스트+포트, 소문자). Capacitor·Electron 등 비-https 출처는 허용 목록에 넣을 수 없음을 화면에 안내(켜면 그런 앱은 기록이 거절된다는 경고).
4. 배포 순서 내성: 검수 지적처럼 Worker가 먼저 올라가면 lookup_key_access가 없어 503 → 수집 전면 장애. Worker가 새 RPC 호출 실패(404 함수 없음) 시 **옛 lookup 경로로 되돌아가게** 해서 어느 순서로 배포해도 수집이 멈추지 않게.
5. 점검표 인용 nit 수정.

## 보고 (worker_done)
지적별 고친 내용, 새 테스트, CI(gh pr checks 82), 배포 순서 결론.
