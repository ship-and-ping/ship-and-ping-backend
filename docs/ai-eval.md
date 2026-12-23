# AI 조사 채점 기반 (T162)

AI 조사 쪽(`worker/src/investigate/`, 프롬프트, 파일 고르기)을 바꿀 때마다 한 명령으로 정답 세트 전체를 다시 돌린다. 그리고 "원인을 맞혔는가"를 규칙으로 채점한 표를 받는다. 가짜 모델로는 CI에서 늘 돌고, 실제 모델로는 사람이 자기 PC에서 돌린다.

## 1. 왜 만들었나

- 지금까지 AI 조사 품질은 운영에 결함을 넣는 수동 시험(T114 1~4차, T152)으로만 확인했다. 한 번에 몇 시간이 걸렸고, 지시문이나 파일 고르기를 고친 뒤 다른 결함에서 조용히 나빠지는 회귀는 잡지 못했다.
- Datadog도 조사 한 종류를 고치자 다른 종류가 조용히 나빠졌는데, 오류도 테스트 실패도 없었다. 그래서 실제 장애의 "그때 기록 묶음 + 정답 원인"을 저장해 두고 매번 전체를 다시 돌린다. 이 문서는 그 방식을 쉽앤핑 크기로 줄인 것이다.
- 관련 기록만 주면 "오픈북 시험"이 된다. Datadog은 잡음을 넣자 통과율이 약 11% 내려갔다. 그래서 시나리오마다 결함과 관계없는 파일과 표본을 함께 넣었다.
- 같은 입력에도 결과가 갈린다(Traceway, incident.io). 그래서 시나리오마다 N번(기본 3번) 돌려 적중 횟수를 센다.

## 2. 실행

`worker/`에서 실행한다. 설치할 것은 없다(Node 24 표준 라이브러리만 쓴다).

| 하려는 것 | 명령 |
|---|---|
| CI와 같은 시험(가짜 모델, 실행기·채점 시험 포함) | `node --test tests/investigate.test.mjs` |
| 가짜 모델로 표 보기(시나리오마다 3번) | `node tests/eval/run.mjs` |
| 시나리오 골라 1번만 | `node tests/eval/run.mjs --runs 1 --scenario 02-external-delay` |
| 결과를 파일로 | `node tests/eval/run.mjs --md eval.md --json eval.json` |
| 실제 모델(5절 준비 뒤, 사람이 직접) | `node tests/eval/run.mjs --model gemini --runs 3 --wait` |

- CI(`.github/workflows/worker.yml`)는 시험 파일 이름을 나열한다. 그래서 새 파일을 목록에 넣지 않고 `tests/investigate.test.mjs`가 `tests/eval/eval-cases.mjs`를 불러온다. CI 로그의 `T162 replay: the fake model …` 시험 아래 `#` 줄에 가짜 모델 표가 찍힌다.
- 가짜 모델 결과는 고정 응답이므로 늘 맞음이 나온다. 이것은 실행기와 채점이 운영 경로 그대로 도는지를 보는 것이고, AI 품질 점수가 아니다. 품질은 실제 모델로 잰다.

## 3. 어떻게 도나

```
scenarios/<이름>/  ──►  run.mjs  ──►  runInvestigation(운영 함수 그대로)  ──►  finish_ai_job에 넘긴 보고서  ──►  grade.mjs
 issue.md·files/         가짜 DB·GitHub    ① 수집: rankCandidates → redactedRanges     (report.js checkReport를 지남)     맞음·부분·틀림
 scenario.json           (fetch 가로채기)  ② 호출: buildPayload → 모델 → checkReport
```

- 운영 코드를 복사하지 않는다. `runInvestigation`(파일 고르기 → 가리기 → 프롬프트 → 모델 호출 → 보고서 검사, 다시 시도까지)을 그대로 부르고, 바깥만 바꾼다.
  - Supabase RPC와 GitHub API는 `fetch`를 가로채 시나리오 값을 돌려준다(`run.mjs`의 `fakeFetch`). 다른 주소로 나가려 하면 오류로 멈춘다.
  - 모델은 `deps.model`로 끼운다. 운영 코드 변경은 이 한 줄뿐이다(`worker/src/investigate/index.js`의 `deps.model ?? chooseModel(env)`). `entry.js`는 이 값을 넘기지 않으므로 운영 동작은 그대로다.
- 일시 실패(시간 초과·429·5xx)는 운영처럼 `defer_ai_call` 뒤 다음 회차로 다시 부른다. DB 상한과 같은 호출 4번까지다. 가짜 실행은 기다리지 않고, 실제 실행은 `--wait`을 주면 최대 60초 기다린다.
- 요청문은 시나리오의 `issue.md`를 그대로 쓴다. 운영은 DB `ai_runner_prompt` 값으로 web의 `buildIssuePrompt`(TypeScript)를 불러 만든다. 하지만 Node는 web 코드의 확장자 없는 import를 바로 읽지 못한다. 요청문 만들기는 web 시험(`ai-runner-prompt.test.ts` 등)이 따로 지킨다. 이 채점은 만든 요청문 다음 단계부터 본다.
- 주입 문장 검사(`isStrong`)도 web 함수라 이 실행기에서는 끈다. 의심 표시는 채점에 쓰지 않는다.

### 채점 규칙(`tests/eval/grade.mjs`)

| 항목 | 맞는 조건 |
|---|---|
| 원인 종류 | 보고서 `category`가 정답과 같고(fix/change), `kind_keywords`의 묶음마다 낱말 하나 이상이 요약·원인·근거 이유·분류 이유에 있다 |
| 원인 자리 | 근거(`evidence`) 하나의 파일·줄 범위가 정답 줄 범위 `cause_lines`와 한 줄 이상 겹치고, 글에 `cause_symbols` 중 하나가 낱말로 있다. 정답 파일이 없는 시나리오(③)는 보지 않는다 |
| 틀린 답 표시 | `red_flags` 낱말이 하나라도 있으면 맞음이 될 수 없다 |

- **맞음**: 종류와 자리가 모두 맞고 틀린 답 표시가 없다.
- **부분**: 종류와 자리 중 하나만 맞았거나, 둘 다 맞았지만 틀린 답 표시가 나왔다.
- **틀림·못 찾음**: 둘 다 틀렸거나 보고서가 없다(조사 실패, 이유를 함께 적는다).
- 종류 키워드와 `red_flags`는 대소문자를 가리지 않는 부분 문자열로 비교한다. 그래서 한 글자나 흔한 낱말("늦", "앱", "서버")은 쓰지 않고 두 글자 이상 구체적인 말을 쓴다. 함수 이름(`cause_symbols`)은 낱말 경계로 비교한다. 앞뒤가 영문·숫자·밑줄이면 맞지 않으므로 "history"는 "histories"나 "history_id"에 맞지 않는다. 한글 조사는 경계로 본다.
- 부정문("reading_stats는 원인이 아니다")도 낱말이 있다고 센다. 원인 자리는 줄 범위 겹침으로 이것을 막는다. 이름을 부정문으로 말하고 근거는 다른 곳을 짚으면 자리가 틀린다. `red_flags`에는 부정문으로 잘 쓰지 않는 말만 넣는다. 다음 확인(`next_check`)은 추측 목록이라 채점에 넣지 않는다.
- 원인 자리를 고친 방법의 비교(PR #147 검수 지적 2): 처음 규칙은 글 어디든 함수 이름이 있으면 맞음이었고 `cause_files`가 `main.py` 하나라 파일 조건은 늘 참이었다. 고칠 방법은 두 가지였다.
  - 정답 줄 범위와 근거 범위 겹침(고름): 모델이 짚은 자리를 보므로 부정문·나열에 흔들리지 않는다. 시나리오 파일 줄이 바뀌면 범위도 고쳐야 하지만, 범위 안에 원인 이름이 있는지 시험(`T162 set: each cause line range…`)이 확인한다. 근거를 안 쓴 보고서는 자리를 못 맞히는데, 운영 보고서는 코드 원인이면 근거를 쓰게 되어 있어 받아들인다.
  - 틀린 답 예시의 핵심 이름(`find_note`, `list_notes` 등)을 `red_flags`에 넣기: 고치기 쉽지만 예시에 없는 다른 틀린 자리는 못 막고, 맞는 보고서가 잡음으로 그 이름을 언급하기만 해도 부분이 되어 맞은 답을 깎는다.
- 틀린 답 예시(`wrong_examples`)에는 시나리오마다 `category`는 맞고 원인만 틀린 예시와 정답 이름을 부정문으로만 말한 예시를 함께 둔다. 예전 규칙에서는 이것들이 맞음으로 나왔다. 기대 상태는 `expect`(없으면 `miss`, 종류 키워드는 맞아 `partial`이 되는 것은 `partial`)에 적고, 어느 것도 맞음이 되면 시험이 실패한다.
- 규칙 기반을 먼저 고른 이유: 다른 모델로 채점하면(LLM 판정) 채점 자체가 흔들리고 호출을 더 쓴다. 이 세트는 원인이 파일·함수 이름으로 딱 떨어져 규칙으로 충분하다. 부정문·동의어 때문에 부분으로 잘못 떨어지는 경우가 쌓이면 그때 판정 모델을 더한다.

### 결과 표와 JSON

표 열은 시나리오, 맞음·부분·틀림 횟수, 조사 1건당 평균 모델 호출 수·입력 토큰·출력 토큰·모델 시간(ms), 보낸 파일, 마지막 판정 이유다. 실패한 조사의 토큰은 0으로 세어 평균에 넣는다(호출 예산을 보는 표라서).

JSON(`--json`)의 모양은 다음과 같다.

```json
{ "generated_at": "…", "prompt_version": "a1-2026-12-15", "model": "fake-fixed", "runs": 3,
  "scenarios": [{ "name": "01-intermittent-error", "title": "…", "kind": "code_error", "reconstructed": true,
    "summary": { "runs": 3, "hit": 3, "partial": 0, "miss": 0, "calls": 1, "input_tokens": 0, "output_tokens": 0, "elapsed_ms": 0 },
    "runs": [{ "status": "hit", "kind_ok": true, "location_ok": true, "red_flags": [], "why": "모두 맞음",
      "calls": 1, "input_tokens": 0, "output_tokens": 0, "thoughts": 0, "elapsed_ms": 0, "wall_ms": 0,
      "failure": null, "model_errors": [], "sent_files": ["main.py", "…"], "excluded_files": [],
      "payload_bytes": 0, "redactions": 0, "report": { "…": "finish_ai_job에 넘긴 보고서" }, "logs": ["실행기 로그"] }] }] }
```

가짜 모델 표 예시는 7절에 있다.

## 4. 정답 세트

시험 앱은 `ship-and-ping/python-memo-sample`(FastAPI 메모 앱)이다. 파일 내용은 그 레포의 결함 커밋을 바이트 그대로 옮겼다(git blob 해시로 확인). 비밀값·실제 사용자 데이터·키 모양 문자열은 넣지 않았고, 시험(`T162 set: … no secret or key shapes`)이 이것을 막는다.

| 폴더 | 결함 | 정답(종류·자리) | 입력 출처 |
|---|---|---|---|
| `01-intermittent-error` | ① 빈 본문 메모만 500(24aad04) | 코드 예외, fix · `main.py` `reading_stats` | 코드·버전·시각은 실측(T152 2절). 요청문 원문, 건수, 오류 이름은 **재구성** |
| `02-external-delay` | ② 날씨 서버만 2.5초 지연(배포 없음) | 외부 지연, change · `main.py` `get_note_weather` | 코드·시각 실측(T152). 외부 호출 수치는 T114 2차 실측 값을 옮김. 요청문은 **재구성** |
| `03-app-down` | ③ 앱 프로세스 종료 | 앱 멈춤, change · 코드 자리 없음 | 시각 실측(T152). 운영은 이 종류에 AI 조사를 만들지 않으므로 요청문 전체가 **재구성** |
| `04-memory-leak` | ④ 요청마다 상태를 쌓는 전역 의존성(a35be3f) | 메모리 누수, fix · `main.py` `notes_version`·`history` | 코드·시각·판단·메모리(76.2→92.8MB) 실측(T152 재시험). 응답 흐름은 T114 4차 값을 옮김. 요청문은 **재구성** |
| `05-client-error-surge` | ⑤ 필수 칸 `category` 추가로 메모 추가 422(838dae2) | 4xx 급증, fix · `main.py` `NoteIn`·`category` | 코드·시각·근거 줄 실측(T152 재시험). 건수와 요청문은 **재구성** |

- 시나리오마다 `scenario.json`의 `sources`(무엇을 어디서, 실측 여부)와 `reconstructed`(재구성한 칸, "실측 아님" 표시)를 남겼다. T152는 요청문 원문을 레포에 남기지 않아서 다섯 요청문 모두 `buildIssuePrompt` 모양을 따라 다시 썼다.
- 잡음: 모든 시나리오에 `_shared/files/`의 `shipandping.py` 발췌(모니터링 미들웨어, 수집 주소·키 읽기 부분은 뺌), `scripts/traffic.py`, `README.md`, `requirements.txt`가 깔린다. 같은 기능의 관계없는 404 표본(①·⑤), 관계없는 직전 배포(②), 같이 느려진 다른 기능(④)도 넣었다. 각 시나리오의 `noise` 칸에 적었다.
- ③은 주소·오류 이름·영문 단계가 없어 검색어가 0개다. 그래서 운영 경로대로 파일을 하나도 보내지 않고 요청문만으로 판단하는 경우가 된다.

### 시나리오 폴더 모양

```
worker/tests/eval/scenarios/<번호-이름>/
  scenario.json   제목·설명·sources·reconstructed·noise, context(ai_runner_context 모양: previous_version·opened_version·incident·profile),
                  github.compare(배포 비교에 나올 파일), github.search(코드 검색에 나올 파일)
  issue.md        AI에게 보낼 요청문(대시보드 '코딩 AI에 고쳐 달라고 하기'와 같은 모양). 그대로 가리기를 거쳐 보낸다
  files/          레포 파일. 같은 경로면 _shared/files/를 덮는다
  answer.json     kind·category·kind_keywords·cause_files·cause_lines·cause_symbols·red_flags·truth·wrong_examples(expect)
  fake.json       가짜 모델 응답 목록(실행 n번째는 n번째 응답부터). { "fail": "timeout" }처럼 실패도 넣을 수 있다
```

## 5. 시나리오 추가하는 법

1. 실제 사건을 고른다. 운영 DB 읽기나 시험 기록에서 버전, 시각, 판단, 수치를 옮기고, 어디서 왔는지 `sources`에 적는다. 기록에 없는 칸은 지어내지 말고, 채운 이유를 `reconstructed`에 "실측 아님"과 함께 적는다.
2. `files/`에 그때 커밋의 파일을 바이트 그대로 넣는다. 키·주소·사용자 데이터가 있으면 빼거나 자리표시자로 바꾸고, 바꾼 사실을 파일 첫 줄 주석과 `noise`에 적는다.
3. `issue.md`에 그때 요청문을 넣는다. 원문이 있으면 원문을 쓴다(운영 `ai_payloads` 사본의 '문제 요청문' 칸).
4. `answer.json`을 쓴다. `kind_keywords`는 묶음마다 두 글자 이상 구체적인 동의어를 넉넉히, `cause_lines`는 원인 코드의 `{ "file", "start", "end" }`(범위 안에 원인 이름이 있어야 한다), `cause_symbols`는 함수·클래스·전역 이름이다. `wrong_examples`는 과거에 실제로 나왔거나 나올 법한 틀린 보고서와 함께, `category`는 맞고 원인만 틀린 보고서와 정답 이름을 부정문으로만 말한 보고서를 넣는다.
5. `fake.json`에 맞는 보고서 하나를 넣는다. 근거 줄 번호는 보낸 파일 범위 안이어야 `report.js`가 남긴다.
6. `node --test tests/investigate.test.mjs`를 돌린다. 시험이 다음을 확인한다: 모양 검사, 키 모양 없음, 틀린 답 예시는 맞음이 아니고 `expect` 상태, 가짜 응답은 맞음, 운영 경로로 한 번 돈다. 시나리오 수를 고정한 시험(`T162 set: five scenarios`)의 종류 목록도 고친다.

## 6. 실제 모델로 돌리기

### 선택지 비교

| | A. 사용자 PC에서, gitignore된 로컬 파일의 무료 키 | B. 운영 Worker의 관리자 전용 실행 | C. GitHub Actions 수동 실행(저장소 비밀값) |
|---|---|---|---|
| 키를 누가 보나 | 사용자가 파일에 직접 넣는다. 에이전트는 파일을 열지 않고 실행기만 읽는다 | Cloudflare 비밀값(이미 있음) | GitHub 비밀값 |
| 새로 생기는 공격면 | 없음(로컬) | 운영에 관리자 엔드포인트·인증·시나리오 묶음이 생긴다 | 워크플로가 비밀값을 받는다. PR에서 바뀐 실행기가 키를 쓸 수 있어 조건을 잘 막아야 한다 |
| 무료 한도 | 개인 무료 키의 한도를 따로 쓴다 | 운영 AI 호출 한도(하루 상한)를 시험이 먹는다 | 별도 키를 넣어야 한다 |
| 만드는 일 | 이번 PR로 끝(실행기와 키 파일 읽기) | Worker 경로·관리자 인증·DB 기록·배포 | 워크플로 파일(이번 작업 범위 밖)과 비밀값 등록 |
| 결과를 누가 보나 | 사용자 터미널, 원하면 md·json 파일 | 운영 로그·DB | Actions 로그(저장소를 보는 사람 모두) |

**추천은 A**이고, 이번 PR은 A만 구현했다. 운영을 건드리지 않고, 운영 AI 한도를 쓰지 않는다. 키가 에이전트·CI·로그 어디에도 지나가지 않는다. B는 운영 엔드포인트를 늘려 보안 검토 거리가 생기고 운영 한도를 줄인다. C는 키를 저장소 쪽에 맡겨야 하고 워크플로 변경이 범위 밖이다. 세트가 커지고 정기 실행이 필요해지면 C를 다시 본다.

### A 쓰는 법(사용자가 할 일)

1. Google AI Studio에서 무료 등급 Gemini API 키를 만든다(결제 연결 없는 프로젝트).
2. `worker/.dev.vars.eval` 파일을 직접 만들고 한 줄을 넣는다. 이 파일 이름은 루트 `.gitignore`의 `.dev.vars.*`에 걸려 커밋되지 않는다. 에이전트에게 이 파일을 열거나 만들라고 하지 않는다.
   ```
   GEMINI_API_KEY=여기에_키
   # 고를 때만: AI_MODEL=gemini-flash-latest
   ```
3. `worker/`에서 직접 실행한다: `node tests/eval/run.mjs --model gemini --runs 3 --wait --md eval-real.md --json eval-real.json`
   - 시나리오 5개 × 3번 = 조사 15건이다. 일시 실패가 나면 다시 시도해 호출이 더 늘 수 있다. 무료 등급의 분당 한도에 걸리면(429) `--wait`이 기다렸다 다시 부른다.
   - 실행기는 키를 출력하지 않는다. 키는 `generativelanguage.googleapis.com` 요청 헤더로만 나가고, DB·GitHub는 계속 가짜다. CI 환경 변수(`CI`)가 있으면 실제 모델을 거부한다.
4. 결과 md·json을 PR이나 개선 기록에 붙인다. `report`에는 AI가 쓴 글이 그대로 들어 있다. 시험 앱 코드만 보냈으므로 개인정보는 없다.

## 7. 가짜 모델 표 예시

CI 시험 `T162 replay: the fake model …`이 시나리오마다 1번 돈 표다(`node tests/eval/run.mjs --runs 1`과 같다). 토큰은 바이트/4 어림값이다.

(PR CI 로그에서 옮길 자리)

## 8. 한계와 다음 일

- 요청문은 재구성이다. 운영 사본(`ai_payloads`)의 실제 요청문으로 바꾸면 더 정확해진다. 사본은 14일 보관이라 다음 운영 시험 때 바로 옮겨야 한다.
- 규칙 채점은 부정문·동의어에 약하다(3절). 실제 모델 결과에서 부분 판정을 사람이 보고 규칙을 다듬는다.
- `buildIssuePrompt`를 거치지 않는다(3절). 요청문 쪽 회귀는 web 시험이 맡는다.
- ③처럼 운영에서 조사하지 않는 종류도 넣었다. 운영 범위를 바꿀 때 판단 근거로 쓴다.
