# T81 추가 — 새 느려짐 판정 기준(provisional·no_baseline) 문구

매니저입니다. T83(PR #78, 별도 작업자)이 느려짐 판정에 slow_rule 두 값을 추가했어요: 'provisional'(평소 기록이 부족해 이전 성공 기록 N건(baseline_samples)으로 만든 임시 평소 값과 비교)과 'no_baseline'(평소 기록이 없어 최근 10분 성공 5건 이상·중앙값 2초 이상, metric_at_open.floor_ms=2000). 이 작업 범위(웹 요청문·진단)에서 함께 처리해 주세요: (1) web의 slow_rule 타입(monitor-data.ts 등)에 두 값 추가, (2) 요청문·문제 상세 문구 — no_baseline: '평소 기록이 없어 임시 기준(2초)으로 판단했어요', provisional: '이전 기록 N건으로 만든 임시 평소 값과 비교했어요', (3) 테스트. DB 파일은 건드리지 마세요.
