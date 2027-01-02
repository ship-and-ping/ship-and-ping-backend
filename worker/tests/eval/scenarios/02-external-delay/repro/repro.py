import os
import time

from lib import RESOLVED, finish, p50, stub

slow = {"on": False}


def weather(path):
    time.sleep(1.2 if slow["on"] else 0.02)
    return 200, {"sky": "맑음"}


os.environ["WEATHER_API_URL"] = stub(weather)
from legacy import client  # noqa: E402

main, call = client()
usual = [call("GET", "/api/notes/1/weather") for _ in range(5)]
if any(item["status"] != 200 for item in usual):
    raise SystemExit(2)
slow["on"] = not RESOLVED
during = [call("GET", "/api/notes/1/weather") for _ in range(3)]
notes = [call("GET", "/api/notes") for _ in range(5)]
finish(p50(during) > p50(usual) * 5 + 200, usual_p50_ms=p50(usual), p50_ms=p50(during), list_p50_ms=p50(notes))
