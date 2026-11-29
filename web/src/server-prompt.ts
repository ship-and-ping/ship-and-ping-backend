export const serverInstructions = `앱 코드를 보고 같은 쉽앤핑 수집 주소의 POST /v1/profile에 기존 앱 키 인증 헤더로 JSON을 보내 줘. 연결할 때 한 번, 값이 바뀔 때만 전체 프로필을 덮어써. 알 수 없는 값은 생략해.
예시 {"language":"Java","framework":"Spring","hosting":"Render","plan":"free","cpu_cores":1,"memory_gb":0.5,"database":"postgres","services":[{"feature":"결제","kind":"payment","name":"Stripe"}],"deploy":"Git push","rollback":"이전 릴리스 다시 배포","metrics":"호스팅 대시보드의 서버 지표 확인"}
plan은 free/paid/unknown, database는 postgres/mysql/sqlite/mongo/none/other, 서비스 kind는 map/payment/ai/mail/storage/other야. 이름은 40자, rollback은 80자, metrics는 120자 이내 한 줄로 작성해. 서비스는 40개까지야. 한글·영문·숫자·공백 위주의 표시 이름만 써. 비밀값, 키, 토큰, 연결 문자열, URL, 이메일, IP, 사용자 ID를 프로필에 넣지 마. 호스팅 정보는 확인할 수 있는 값만 보내고 유료 서비스를 추가하지 마.
서버가 있으면 1분마다 기존 sp-1 배치의 최상위에 resources 객체를 넣어. 요청이 없는 분에도 records: []와 resources를 보낸다. 기존 batch_id·버전·platform: "server"·sent_at 규칙과 서버 키를 그대로 써. 브라우저에서는 서버 지표나 살아 있음 신호를 만들지 마. 지속 실행할 서버가 없으면 해당 단계를 생략해.
숫자만 전송해. process_cpu_pct, system_cpu_pct, steal_pct, mem_used_pct는 0~100, gc_pause_ms는 지난 1분 정지 시간 합계, event_loop_lag_ms는 지연(ms), busy_threads와 db_pool_in_use/db_pool_max는 실제 개수야. 측정할 수 없는 필드는 생략하고 값이 없으면 {}로 살아 있음만 알려 줘. 요청의 DB·외부 호출 시간을 잴 수 있으면 request에 db_ms와 external_ms를 누적 ms 정수(0~600000)로 넣어. 대상 이름·주소·쿼리·본문은 보내지 마.
요청 수신부터 종료까지 duration_ms, 수신부터 핸들러 시작까지 queue_ms를 정수 ms로 보내. 두 구간을 더하지 마. 신뢰하는 프록시가 외부 입력을 덮어쓴 X-Request-Start를 우선해(nginx t=초.밀리초, Heroku는 Unix 밀리초). 없거나 미래·10분 초과면 프레임워크의 요청별 수신 시각을 써. 그것도 없으면 queue_ms를 생략하고 핸들러 시간만 보내. 헤더 원문은 보내지 마.
Node는 첫 request 이벤트의 단조 시각을 저장하고 핸들러 진입 때 차이를 재. res.finish는 완료, writableFinished 전 close는 aborted야. Tomcat Valve는 request.getCoyoteRequest().getStartTime()을 사용하고 비동기 요청은 완료·오류·타임아웃 리스너에서 끝내. Python ASGI는 마지막 응답 본문 전송과 disconnect, Go는 응답 쓰기 오류와 요청 컨텍스트 취소를 확인해.
새 계측은 요청마다 timeout_ms(설정된 응답 기한, 모르면 10000)를 넣어. 응답 기한 타이머, 끊김, 응답 완료 중 먼저 관측한 결과만 한 번 기록해. 끊김은 aborted, 기한 초과는 timeout을 error_kind에 넣고 응답 코드가 없으면 status 0이야. 늦은 200도 timeout이야. ts는 종료·끊김·기한 초과를 관측한 시각이야. 브라우저는 요청 시작부터 응답 본문 완료까지 재고 서버 대기는 생략해. 기록을 위해 사용자 연결을 끊지는 마.
부하 중에도 resources는 요청 기록 큐에서 분리해. 매분 서버 키로 records: []와 새 batch_id를 가진 독립 배치를 보내. 전송 실패를 조용히 버리지 말고 상태 코드와 횟수만 집계해. 429는 Retry-After, 일시 오류는 지수 백오프로 같은 batch_id를 재시도해. 일반 기록은 최종 JSON의 UTF-8 크기 65536바이트, 100건 이하로 나누고 각 조각에 별도 batch_id를 써. CPU 측정값이 -1이면 그 필드를 생략해. 응답의 dropped_resource_fields는 누락된 필드 이름이야.
1분 표본마다 측정한 순간을 RFC 3339 형식으로 배치 최상위 resources_sampled_at에 넣어. 전송이 지연되거나 재시도해도 이 시각을 유지해. 시각이 없으면 처리 중 요청 증가 판정에 그 표본을 쓰지 않아.
처리 중 요청은 시작 때 로컬 표에 단조 시각을 넣고 완료·취소 때 한 번만 제거해. 매분 표 크기를 in_flight, 가장 이른 시작부터 지난 ms를 oldest_in_flight_ms로 보내. 비어 있으면 둘 다 0이야. Node는 request마다 Map에 performance.now()를 넣고 finish/close에서 지워. Spring은 Valve에서 ConcurrentHashMap에 System.nanoTime()을 넣고 동기 finally나 비동기 종료 리스너에서 지워. Python ASGI는 요청 태스크별 dict에 time.monotonic()을 넣고 finally에서 지워. Go는 핸들러 진입 때 mutex로 보호한 map에 time.Now()를 넣고 defer에서 지워. 요청 식별자와 원문은 전송하지 마.
정상 종료(shutdown) 때 새 요청 수신을 멈추고 종료 기한까지 남은 처리 중 요청을 aborted로 한 번씩 기록해. 완료 콜백과 중복되지 않게 하고 남은 배치를 즉시 전송한 뒤 제한 시간 안에서 전송 결과를 기다려.
아래 예시에서 sendResources는 독립 서버 표본 배치 전송 함수야. 서버 시작 때 스케줄러 한 개만 등록하고 전송 오류가 사용자 요청을 막지 않게 해.
Node — import {totalmem, freemem} from "node:os"; setInterval(() => sendResources({mem_used_pct: 100 * (1 - freemem()/totalmem())}), 60000)
Java/Spring — @Scheduled(fixedRate=60000) void sample() { var os = ManagementFactory.getPlatformMXBean(com.sun.management.OperatingSystemMXBean.class); double cpu = os.getProcessCpuLoad(); sendResources(cpu >= 0 ? Map.of("process_cpu_pct", 100*cpu) : Map.of()); } (스케줄링 활성화 여부 확인)
Python — 백그라운드 루프에서 cpu, wall = time.process_time(), time.monotonic(); time.sleep(60); send_resources({"process_cpu_pct": min(100, 100*(time.process_time()-cpu)/(time.monotonic()-wall)/(os.cpu_count() or 1))})
Go — var m runtime.MemStats; runtime.ReadMemStats(&m); prev := m.PauseTotalNs; ticker := time.NewTicker(time.Minute); defer ticker.Stop(); for range ticker.C { runtime.ReadMemStats(&m); sendResources(map[string]float64{"gc_pause_ms": float64(m.PauseTotalNs-prev)/1e6}); prev = m.PauseTotalNs }`;

export const extraConnectPrompt = `이미 연결한 쉽앤핑 앱에 앱 프로필과 서버 기록만 추가해 줘. 기존 연결·키·기능 이름·기록 전송은 그대로 두고, 설정된 수집 주소와 환경 변수에서 인증을 재사용해. 키를 표시하거나 재발급하지 마.

${serverInstructions}`;
