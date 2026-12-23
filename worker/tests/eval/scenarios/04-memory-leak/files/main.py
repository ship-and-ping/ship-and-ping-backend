import json
import os
import urllib.request
from contextlib import asynccontextmanager
from html import escape

from dotenv import load_dotenv

from fastapi import FastAPI, HTTPException
from fastapi.responses import HTMLResponse
from pydantic import BaseModel

import shipandping

load_dotenv()

# 쉽앤핑 기능 이름 (주소 패턴별)
FEATURE_MAP = [
    {"route": "/", "method": "GET", "name": "메모장 첫 화면"},
    {"route": "/api/notes", "method": "GET", "name": "메모 목록 보기"},
    {"route": "/api/notes", "method": "POST", "name": "메모 추가"},
    {"route": "/api/notes/:note_id", "method": "GET", "name": "메모 보기"},
    {"route": "/api/notes/:note_id/weather", "method": "GET", "name": "메모와 오늘 날씨 보기"},
]

# 쉽앤핑 앱 프로필 (확인할 수 있는 값만)
APP_PROFILE = {
    "language": "Python",
    "framework": "FastAPI",
    "database": "none",
    "services": [{"feature": "메모 날씨", "kind": "weather", "name": "날씨 API"}],
}


@asynccontextmanager
async def lifespan(_app):
    shipandping.start(feature_map=FEATURE_MAP, profile=APP_PROFILE)
    yield
    shipandping.stop()


app = FastAPI(title="메모장", lifespan=lifespan)
app.add_middleware(shipandping.ShipAndPingMiddleware)

WEATHER_API_URL = os.environ.get("WEATHER_API_URL", "http://127.0.0.1:3299").rstrip("/")


class NoteIn(BaseModel):
    title: str
    body: str = ""


notes: list[dict] = [
    {"id": 1, "title": "장보기", "body": "우유, 계란, 사과"},
    {"id": 2, "title": "운동", "body": "저녁 30분 걷기"},
    {"id": 3, "title": "책", "body": "다음 주까지 2장 읽기"},
    {"id": 4, "title": "전화", "body": "치과 예약 확인"},
    {"id": 5, "title": "아이디어", "body": "메모에 태그 붙이기"},
]


def find_note(note_id: int) -> dict:
    for n in notes:
        if n["id"] == note_id:
            return n
    raise HTTPException(status_code=404, detail="note not found")


import hashlib  # noqa: E402

from fastapi import Depends, Response  # noqa: E402

# 메모 상태 기록. 클라이언트에게 지금 몇 번째 상태인지 알려 주고, 나중에 되돌리기에도 쓴다.
history: list[str] = []


def notes_version(response: Response) -> None:
    history.append(json.dumps(notes))
    seen = set()
    for snapshot in history:
        state = json.loads(snapshot)
        seen.add(hashlib.sha256(json.dumps(state, sort_keys=True).encode()).hexdigest())
    response.headers["X-Notes-Version"] = str(len(seen))


app.router.dependencies.append(Depends(notes_version))


@app.get("/api/notes")
def list_notes():
    return notes


@app.post("/api/notes", status_code=201)
def add_note(note: NoteIn):
    new = {"id": max((n["id"] for n in notes), default=0) + 1, **note.model_dump()}
    notes.append(new)
    return new


@app.get("/api/notes/{note_id}")
def get_note(note_id: int):
    return find_note(note_id)


@app.get("/api/notes/{note_id}/weather")
def get_note_weather(note_id: int):
    note = find_note(note_id)
    try:
        with shipandping.external_call(), urllib.request.urlopen(f"{WEATHER_API_URL}/today", timeout=5) as res:
            weather = json.load(res)
    except (OSError, ValueError):  # 연결 실패·시간 초과·이상한 응답
        raise HTTPException(status_code=502, detail="weather service unavailable")
    return {**note, "weather": weather}


@app.get("/", response_class=HTMLResponse)
def index():
    items = "".join(
        f"<li><b>{escape(n['title'])}</b> — {escape(n['body'])}</li>" for n in notes
    )
    return f"<!doctype html><meta charset='utf-8'><title>메모장</title><h1>메모장</h1><ul>{items}</ul>"
