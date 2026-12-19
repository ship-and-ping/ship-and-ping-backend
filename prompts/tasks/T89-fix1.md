# T89 수정1 — PR #131 검수 지적 (push까지, 머지 금지)

너는 작업 에이전트(Claude Code)다. 이 작업 폴더는 브랜치 `fix/T89-incident-prompt-wording`(PR #131)다. `git fetch origin && git status`로 origin과 같은지 먼저 본다. 비밀값 보지 않기. 셸 변수·명령 치환·인터프리터 `-c` 대신 경로를 그대로 쓰고 Read·Write·Edit 도구를 사용한다(커밋 메시지는 Write로 파일에 쓰고 `git commit -F`). 지시문 원문은 `prompts/tasks/T89.md`. 검수 원문: `/Users/gimtaehyeong/orca/workspaces/ship-and-ping-backend/ship-and-ping-T89-review/.am-review/review.json`(읽기만).

## 고칠 것
1. (중간) 판단 순서: client(4xx 급증) 판단이 traffic 판단보다 앞이라, 요청이 3배로 늘면서 4xx도 함께 급증한 봇·재시도 사건도 '바뀐 경로·파일 · 높음'이 된다. traffic 판단을 먼저 두거나 두 조건이 겹치면 판단 후보 줄에 둘 다 보이게 하는 등 다른 선택지와 비교해 고르고, 겹치는 경우를 시험으로 고정한다.
2. (낮음) 근거 문장 '평소 드물던'과 제목이 no_baseline(평소값 없음)과 400·422에서 어긋나는 점을 맞춘다.
3. (낮음) failure_rule → clientSurge 연결을 확인하는 시험을 더한다.
4. (낮음) timeout 하나만 있어도 '왜 시간 초과로 실패하는지'가 되는 기준이 맞는지 보고, 일부만 timeout이면 일반 실패 문구가 맞다면 기준을 고친다.
5. MCP get_incident 간극(ai_incident에 failure_rule·server_connected 없음)은 이번 PR에서 고치지 않는다. 기능 명세나 개선 기록에 '알려진 차이, 후속 작업에서 마이그레이션으로'라고 한 줄 남긴다.

`cd web && npm test`, push 후 `gh pr checks 131` 통과 → worker_done(항목별 처리, 새 head 40자리, 시험 결과).
