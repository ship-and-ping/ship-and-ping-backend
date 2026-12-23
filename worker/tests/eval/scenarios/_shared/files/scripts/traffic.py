"""2초마다 메모장 API 세 개를 번갈아 호출하는 요청 생성기 (표준 라이브러리만 사용).

사용법: python3 scripts/traffic.py [대상 주소]   (기본 http://localhost:3200)
"""

import argparse
import json
import time
import urllib.error
import urllib.request


def call(method, url, data=None):
    body = json.dumps(data).encode() if data is not None else None
    req = urllib.request.Request(url, data=body, method=method)
    if body is not None:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=5) as res:
            return res.status
    except urllib.error.HTTPError as e:
        return e.code
    except Exception as e:  # 서버가 아직 안 떴을 때 등
        return f"error: {e}"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("base", nargs="?", default="http://localhost:3200")
    args = parser.parse_args()
    base = args.base.rstrip("/")

    i = 0
    while True:
        step = i % 3
        if step == 0:
            method, url, data = "GET", f"{base}/api/notes", None
        elif step == 1:
            method, url, data = "POST", f"{base}/api/notes", {"title": f"자동 메모 {i}", "body": "traffic.py"}
        else:
            method, url, data = "GET", f"{base}/api/notes/{(i // 3) % 7 + 1}", None
        print(f"{method} {url} -> {call(method, url, data)}", flush=True)
        i += 1
        time.sleep(2)


if __name__ == "__main__":
    main()
