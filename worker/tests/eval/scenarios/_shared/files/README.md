# 쉽앤핑 연결 시험용 python 예제 앱

로컬 전용 시험 레포(GitHub 없음). FastAPI 메모장(메모리 시드 5개).

## API
- `GET /` — HTML 목록
- `GET /api/notes` — 목록
- `POST /api/notes` — 추가 (`{"title": "...", "body": "..."}`)
- `GET /api/notes/{id}` — 하나 (없으면 404)

## 실행 (레포 루트에서)
```sh
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
.venv/bin/uvicorn main:app --port 3200
```

## 요청 생성기 (다른 터미널, 표준 라이브러리만)
```sh
python3 scripts/traffic.py                 # 기본 http://localhost:3200
python3 scripts/traffic.py http://localhost:3200
```
