import os
import tempfile

from lib import call, finish, load, p50, serve

os.environ["ROOM_DB"] = os.path.join(tempfile.mkdtemp(dir="."), "rooms.db")
app = load().app
base = serve(app.server())
usual = [call(base, "GET", "/api/rooms") for _ in range(10)]
closed = [call(base, "POST", "/api/bookings", {"room_id": 3, "slot": f"c{n}"}) for n in range(4)]
after = [call(base, "GET", "/api/rooms") for _ in range(3)] + [call(base, "POST", "/api/bookings", {"room_id": 1, "slot": "a1"})]
failed = [item for item in after if item["status"] >= 500]
if any(item["status"] != 200 for item in usual):
    raise SystemExit(2)
finish(bool(failed), total=len(after), failures=len(failed), errors=sorted(set(app.errors)), closed_statuses=sorted({i["status"] for i in closed}),
       usual_p50_ms=p50(usual), p50_ms=p50(after))
