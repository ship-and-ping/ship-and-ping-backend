import os
import tempfile

from lib import call, finish, load, p50, serve

ROWS = int(os.environ.get("REPRO_ROWS", "300000"))
os.environ["PARCEL_DB"] = os.path.join(tempfile.mkdtemp(dir="."), "parcels.db")
app = load().app
db = load("db")
db.init()
conn = db.connect()
with conn:
    conn.executemany("INSERT INTO parcels (receiver_phone, address, status, created_at) VALUES (?, ?, 'done', ?)",
                     ((f"000{n % 90000:08d}", f"시험로 {n % 400}", f"2026-{1 + n % 12:02d}-01") for n in range(ROWS)))
base = serve(app.server())
search = [call(base, "GET", f"/api/parcels/search?phone=000-{n:04d}-{n:04d}") for n in range(1, 16)]
single = [call(base, "GET", f"/api/parcels/{n * 7}") for n in range(1, 16)]
failures = sum(item["status"] != 200 for item in search)
found = sum(len(item["json"]) for item in search)
# 같은 DB에서 한 줄을 찾는 조회보다 크게 느리면 증상이다. 기기 속도와 상관없게 비율로 본다.
slow = p50(search) > max(15, p50(single) * 8)
finish(slow or failures > 0, total=len(search), failures=failures, found=found, p50_ms=p50(search), one_row_p50_ms=p50(single), rows=ROWS)
