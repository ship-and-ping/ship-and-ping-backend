"""재현 시험 공용 도우미(V2-T14). 표준 라이브러리만 쓴다.

재현 시험은 `python3 repro.py <앱 폴더> [--resolved]`로 돈다.
끝낼 때: 증상이 없으면 0, 증상이 재현되면 10, 시험이 준비되지 않았으면 그 밖의 값.
파이썬과 Node는 잡지 못한 오류에도 1로 끝나므로 증상에는 따로 10을 쓴다.
"""
import importlib
import json
import statistics
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

APP_DIR = sys.argv[1]
RESOLVED = "--resolved" in sys.argv[2:]
sys.path.insert(0, APP_DIR)


def load(name="app"):
    return importlib.import_module(name)


def serve(server):
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return f"http://127.0.0.1:{server.server_address[1]}"


def stub(reply):
    """가짜 바깥 서비스. reply(path)는 (상태, 몸통)을 돌려준다."""

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            status, payload = reply(self.path)
            data = json.dumps(payload, ensure_ascii=False).encode()
            self.send_response(status)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        do_POST = do_GET

        def log_message(self, *args):
            pass

    return serve(ThreadingHTTPServer(("127.0.0.1", 0), Handler))


def call(base, method, path, body=None, timeout=30):
    data = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(base + path, data=data, method=method)
    started = time.perf_counter()
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            status, raw = response.status, response.read()
    except urllib.error.HTTPError as error:
        status, raw = error.code, error.read()
    return {"status": status, "ms": (time.perf_counter() - started) * 1000, "json": json.loads(raw or b"null")}


def p50(results):
    return round(statistics.median(item["ms"] for item in results), 1)


def finish(symptom, **measured):
    """symptom이 참이면 증상 재현(10), 거짓이면 정상(0)."""
    print("측정 " + json.dumps(measured, ensure_ascii=False), flush=True)
    sys.stdout.flush()
    import os
    os._exit(10 if symptom else 0)
