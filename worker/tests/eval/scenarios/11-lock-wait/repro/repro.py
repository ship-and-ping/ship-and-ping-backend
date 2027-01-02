import os
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor

from lib import call, finish, load, p50, serve, stub


def message(path):
    time.sleep(0.6)
    return 200, {"ok": True}


os.environ["TICKET_DB"] = os.path.join(tempfile.mkdtemp(dir="."), "tickets.db")
os.environ["MESSAGE_API_URL"] = stub(message)
app = load().app
base = serve(app.server())
alone = call(base, "POST", "/api/tickets", {"show_id": 1, "buyer": "a"})
if alone["status"] != 200:
    raise SystemExit(2)
with ThreadPoolExecutor(8) as workers:
    results = list(workers.map(lambda n: call(base, "POST", "/api/tickets", {"show_id": 1 + n % 2, "buyer": f"b{n}"}), range(8)))
shows = [call(base, "GET", "/api/shows") for _ in range(5)]
failed = [item for item in results if item["status"] >= 500]
finish(bool(failed), total=len(results), failures=len(failed), errors=sorted(set(app.errors)), alone_ms=round(alone["ms"]),
       p50_ms=p50(results), max_ms=round(max(item["ms"] for item in results)), read_p50_ms=p50(shows))
