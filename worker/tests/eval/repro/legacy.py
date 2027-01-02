"""기존 메모 앱 시나리오(01~05)용. 대역 FastAPI로 부르고, REPRO_REAL=1이면 설치된 진짜 FastAPI로 부른다."""
import os
import sys
import time
from pathlib import Path

from lib import load

here = Path(__file__).parent
sys.path.insert(0, str(here / "monitor"))
if not os.environ.get("REPRO_REAL"):
    sys.path.insert(0, str(here / "stubs"))


def client():
    """(main 모듈, 부르는 함수). 부르는 함수는 {status, ms, json, error}를 준다."""
    main = load("main")
    if os.environ.get("REPRO_REAL"):
        from fastapi.testclient import TestClient

        web = TestClient(main.app)

        def send(method, path, body):
            response = web.request(method, path, json=body)
            return response.status_code, response.json()
    else:
        send = main.app.call

    def call(method, path, body=None):
        started = time.perf_counter()
        error = None
        try:
            status, payload = send(method, path, body)
        except Exception as raised:
            status, payload, error = 500, None, type(raised).__name__
        return {"status": status, "ms": (time.perf_counter() - started) * 1000, "json": payload, "error": error}

    return main, call
