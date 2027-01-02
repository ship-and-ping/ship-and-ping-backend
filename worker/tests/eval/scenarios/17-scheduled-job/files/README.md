# 판매자 정산 서버

- `app.py`: 주소와 처리 함수
- `settlement.py`: 달마다 판매자에게 줄 돈을 모은다
- `sales.py`: 판매 기록
- `ops/crontab.txt`: 작업 시간표. 정산은 매시 10분에 `POST /jobs/settlement`를 부른다.
