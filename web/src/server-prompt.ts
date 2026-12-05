// 앱 프로필·서버 기록 계약. 언어와 관계없는 규칙과 언어별 메모를 나눠 두고,
// 추가 연결 요청문에는 모든 언어를, 연결 요청문에는 고른 앱 종류의 메모만 넣는다.

export type StackNotes = { timing?: string; inFlight?: string; startedAt?: string; memory?: string; sampler?: string };

// T107: macOS의 RSS(ps -o rss, process.memoryUsage().rss)는 메모리 압축 때 크게 줄어든다.
// Python 시험 ④에서 같은 프로세스가 239MB → 19.3MB로 찍혀 누수 판단이 깨졌다.
// top의 MEM은 압축된 메모리까지 센 phys_footprint(활동 모니터의 '메모리')라 줄지 않는다.
// 이 맥에서 같은 프로세스가 top MEM 1084M, ps RSS 41MB로 찍혔다. 언어와 관계없어 공통 메모리 줄에 한 번만 넣는다.
export const macMemoryRule = "macOS면 top -l 1 -pid <pid> -stats mem의 MEM(압축 포함)을 MB로 써(RSS는 압축 때 줄어 안 돼).";
const windowsMemory = (run: string) =>
  `Windows면 ${run}로 tasklist /fi "PID eq <pid>" /fo csv /nh 5번째 칸(따옴표·쉼표·K 제거)/1024야.`;

// '잘 모르겠어요'는 언어를 모르므로 언어와 관계없는 측정법만 준다.
export const anyStackMemory = [
  "리눅스면 /proc/self/statm 두 번째 값×페이지 크기/2**20(Node는 process.memoryUsage().rss)이야.",
  windowsMemory("셸"),
  "최대값(ru_maxrss)·힙 사용량은 쓰지 마.",
].join(" ");

export const serverStackNotes = {
  node: {
    timing: "Node는 첫 request 이벤트의 단조 시각을 저장하고 핸들러 진입 때 차이를 재. res.finish는 완료, writableFinished 전 close는 aborted야.",
    inFlight: "Node는 request마다 Map에 performance.now()를 넣고 finish/close에서 지워.",
    startedAt: "Node는 Math.floor(Date.now()/1000 - process.uptime())이고 cluster는 primary가 아니라 각 worker 안에서 계산해.",
    // The sampler below already measures both memory values (macOS: macMemoryRule).
    memory: "",
    sampler: 'Node — import os from "node:os"; setInterval(() => sendResources({process_mem_mb: process.memoryUsage().rss/2**20, mem_used_pct: 100*(1-os.freemem()/os.totalmem())}), 60000)',
  },
  spring: {
    timing: "Tomcat Valve는 request.getCoyoteRequest().getStartTime()을 사용하고 비동기 요청은 완료·오류·타임아웃 리스너에서 끝내.",
    inFlight: "Spring은 Valve에서 ConcurrentHashMap에 System.nanoTime()을 넣고 동기 finally나 비동기 종료 리스너에서 지워.",
    startedAt: "Spring은 ManagementFactory.getRuntimeMXBean().getStartTime()/1000이야.",
    memory: `JVM은 리눅스면 process_mem_mb = /proc/self/status의 VmRSS(kB)/1024(힙 사용량 아님), mem_used_pct = 100*(1 - os.getFreeMemorySize()/os.getTotalMemorySize())(아래 예시의 os)야. ${windowsMemory("ProcessBuilder")}`,
    sampler: "Java/Spring — @Scheduled(fixedRate=60000) void sample() { var os = ManagementFactory.getPlatformMXBean(com.sun.management.OperatingSystemMXBean.class); double cpu = os.getProcessCpuLoad(); sendResources(cpu >= 0 ? Map.of(\"process_cpu_pct\", 100*cpu) : Map.of()); } (스케줄링 활성화 여부 확인)",
  },
  python: {
    timing: "Python ASGI는 마지막 응답 본문 전송과 http.disconnect 메시지를 확인해.",
    inFlight: "Python ASGI는 요청 태스크별 dict에 time.monotonic()을 넣고 finally에서 지워.",
    startedAt: "Python은 워커 안에서 int(time.time())이고 gunicorn --preload는 post_fork 훅에서 정해.",
    memory: `Python은 표준 라이브러리로 리눅스면 process_mem_mb = int(open("/proc/self/statm").read().split()[1]) * os.sysconf("SC_PAGE_SIZE") / 2**20, mem_used_pct = /proc/meminfo의 100*(1 - MemAvailable/MemTotal)이야. ${windowsMemory("subprocess")} ru_maxrss는 최대값이고 단위도 macOS 바이트·리눅스 KB라 쓰지 마.`,
    sampler: 'Python — 백그라운드 루프에서 cpu, wall = time.process_time(), time.monotonic(); time.sleep(60); send_resources({"process_cpu_pct": min(100, 100*(time.process_time()-cpu)/(time.monotonic()-wall)/(os.cpu_count() or 1))})',
  },
  go: {
    timing: "Go는 응답 쓰기 오류와 요청 컨텍스트 취소를 확인해.",
    inFlight: "Go는 핸들러 진입 때 mutex로 보호한 map에 time.Now()를 넣고 defer에서 지워.",
    startedAt: "Go는 패키지 변수 var startedAt = time.Now().Unix()야.",
    memory: `Go는 리눅스면 process_mem_mb = /proc/self/statm 두 번째 값 * os.Getpagesize() / 2**20(runtime.MemStats는 RSS가 아님), mem_used_pct = /proc/meminfo의 100*(1 - MemAvailable/MemTotal)이야. ${windowsMemory("os/exec")}`,
    sampler: 'Go — var m runtime.MemStats; runtime.ReadMemStats(&m); prev := m.PauseTotalNs; ticker := time.NewTicker(time.Minute); defer ticker.Stop(); for range ticker.C { runtime.ReadMemStats(&m); sendResources(map[string]float64{"gc_pause_ms": float64(m.PauseTotalNs-prev)/1e6}); prev = m.PauseTotalNs }',
  },
} satisfies Record<string, Required<StackNotes>>;

export const profileRules = `앱 프로필: 앱 코드를 보고 같은 쉽앤핑 수집 주소의 POST /v1/profile에 같은 키의 인증 헤더로 JSON을 보내. 보낼 때마다 전체를 덮어써. 값이 바뀔 때만 보내기 어려우면 시작할 때마다 보내도 돼(같은 값이면 쉽앤핑이 기록을 바꾸지 않아). 모르는 값(로컬에서만 실행하면 hosting)은 빼.
예시 {"language":"Java","framework":"Spring","hosting":"Render","plan":"free","cpu_cores":1,"memory_gb":0.5,"database":"postgres","services":[{"feature":"결제","kind":"payment","name":"Stripe"}],"deploy":"Git push","rollback":"이전 릴리스 다시 배포","metrics":"호스팅 대시보드의 서버 지표 확인"}
plan은 free/paid/unknown, database는 postgres/mysql/sqlite/mongo/none/other, 서비스 kind는 map/payment/ai/mail/storage/weather/other야. 이름 40자, rollback 80자, metrics 120자 이내 한 줄, 서비스 40개까지이고 한글·영문·숫자·공백 위주의 표시 이름만 써. 예시에 없는 필드는 거절돼. 비밀값·키·토큰·연결 문자열·URL·이메일·IP·사용자 ID는 넣지 말고, 호스팅 정보는 확인할 수 있는 값만 보내고 유료 서비스를 추가하지 마.`;

export const checkAddressRule = "확인용 주소(선택): 서버와 DB가 있고 앱 설정에 외부 확인 주소를 등록할 때만 만들고, 건너뛰어도 연결엔 문제없어. 만들면 인증 없는 읽기 전용 HTTPS GET 주소에서 실제 기능과 같은 경로로 가벼운 DB 조회를 한 번 하고, 개인 정보 없이 짧게 응답하고, X-App-Version 응답 헤더에 실제 배포 버전을 넣어. 앱 설정에 등록한 뒤 설정에 표시된 토큰만 담은 /.well-known/ship-and-ping.txt를 같은 호스트에 배포해(토큰은 이 요청문에 없어).";

function line(parts: (string | undefined)[]) {
  return parts.filter(Boolean).join(" ");
}

// notes가 비어 있으면 언어와 관계없는 규칙만 남는다.
// queueMs가 false면(Next.js처럼 queue_ms를 빼라고 한 종류) queue_ms 측정 규칙을 넣지 않는다.
export function serverRecordRules(notes: StackNotes[], { queueMs = true } = {}) {
  const pick = (part: keyof StackNotes) => notes.map(note => note[part]);
  return [
    "서버 기록(지속 실행하는 서버만, 서버리스면 생략):",
    "- 매분 서버 키로 records: []와 새 batch_id를 가진 독립 배치에 최상위 resources 객체와 resources_sampled_at(측정한 순간, RFC 3339, 재시도해도 유지)을 넣어 보내. 요청이 없는 분에도 보내고, 요청 기록 큐와는 분리해. resources는 서버 키로 platform: \"server\"인 묶음에서만 받아. 공개 키로 보내거나 platform이 다르거나 resources가 객체가 아니면 묶음 전체가 400 invalid batch로 거절돼.",
    "- resources는 숫자만: process_cpu_pct·system_cpu_pct·steal_pct·mem_used_pct는 0~100(CPU 측정값이 -1이면 생략), process_mem_mb는 0 이상 MB, gc_pause_ms는 지난 1분 정지 시간 합계, event_loop_lag_ms는 지연(ms), busy_threads와 db_pool_in_use/db_pool_max는 실제 개수야. 측정할 수 없는 필드는 빼고 값이 없으면 {}로 살아 있음만 알려. 수집 서버는 모르는 필드를 거절하지 않고 빼고, 응답의 dropped_resource_fields에 그 이름을 알려.",
    line([
      "- 메모리: process_mem_mb(앱 프로세스의 지금 RSS, MB)는 누수 조사에 쓰니 매 표본에 꼭 넣고, mem_used_pct(서버 전체 %)는 잴 수 없으면 빼도 돼.",
      ...pick("memory"),
      macMemoryRule,
    ]),
    "- 요청의 DB·외부 호출 시간을 잴 수 있으면 request에 db_ms와 external_ms를 누적 ms 정수(0~600000)로 넣어. 대상 이름·주소·쿼리·본문은 보내지 마.",
    queueMs && line([
      "- queue_ms(수신~핸들러 시작)는 duration_ms에 더하지 마. 신뢰하는 프록시가 외부 입력을 덮어쓴 X-Request-Start(nginx t=초.밀리초, Heroku는 Unix 밀리초)를 우선하고, 없거나 미래·10분 초과면 프레임워크의 요청별 수신 시각을 써. 헤더 원문은 보내지 마.",
      ...pick("timing"),
    ]),
    "- 요청마다 timeout_ms(설정된 응답 기한, 모르면 10000)를 넣고, 기한 타이머·끊김(aborted)·응답 완료 중 먼저 관측한 결과만 한 번 기록해. 기한 초과는 늦은 200도 timeout이고, 응답 코드가 없으면 status 0, ts는 그 관측 시각이야. 기록을 위해 사용자 연결을 끊지는 마.",
    "- 전송 실패를 조용히 버리지 말고 상태 코드와 횟수만 집계해. 429는 Retry-After, 일시 오류는 지수 백오프로 같은 batch_id로 배치당 최대 4회 재시도하고 그래도 실패하면 버려. 서버 표본은 측정 후 90초가 지났거나 Retry-After가 남은 시간보다 길면 재시도하지 말고 버려. 메모리에는 서버 표본 60개, 기록 100배치까지만 보관해. 각 상한을 넘으면 오래된 것부터 버려. 폐기할 때마다 버린 배치 수와 기록 건수만 집계해.",
    line([
      "- 처리 중 요청은 시작 때 로컬 표에 단조 시각을 넣고 완료·취소 때 한 번만 지워. SSE(응답 Content-Type이 text/event-stream), WebSocket Upgrade 요청, 롱폴링으로 표시한 라우트는 이 표에서만 빼고 요청 완료 기록은 계속 보내. 매분 표 크기를 in_flight, 가장 이른 시작부터 지난 ms를 oldest_in_flight_ms로 보내(비면 둘 다 0). 요청 식별자와 원문은 보내지 마.",
      ...pick("inFlight"),
    ]),
    line([
      "- 표본을 보내는 워커 프로세스가 시작될 때(fork 뒤) 시작 시각을 epoch 초 정수로 한 번만 구해 두고, sendResources가 모든 표본의 resources에 같은 값을 process_started_at으로 넣어. 모듈 import 시점에 정하지 마. 미리 로드한 뒤 fork하면 워커가 같은 값을 물려받아 재시작을 구분하지 못해.",
      ...pick("startedAt"),
    ]),
    "- 정상 종료(shutdown) 때 새 요청 수신을 멈추고, 남은 처리 중 요청을 완료 기록과 중복되지 않게 aborted로 한 번씩 기록한 뒤 남은 배치를 즉시 보내고 제한 시간 안에서 결과를 기다려.",
    "- 스케줄러는 서버 시작 때 한 개만 등록하고 전송 오류가 사용자 요청을 막지 않게 해." +
      (notes.some(note => note.sampler) ? " 아래 예시의 sendResources는 독립 서버 표본 배치 전송 함수야." : ""),
    ...pick("sampler"),
  ].filter(Boolean).join("\n");
}

export const serverInstructions = [
  profileRules,
  checkAddressRule,
  serverRecordRules(Object.values(serverStackNotes)),
].join("\n");

export const extraConnectPrompt = `이미 연결한 쉽앤핑 앱에 앱 프로필과 서버 기록만 추가해 줘. 기존 연결·키·기능 이름·기록 전송은 그대로 두고, 설정된 수집 주소와 환경 변수에서 인증을 재사용해. 키를 표시하거나 재발급하지 마.

${serverInstructions}`;
