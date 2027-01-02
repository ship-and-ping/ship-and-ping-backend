import os
import tempfile

from lib import call, finish, load, p50, serve

# REPRO_DISK: 작은 디스크를 붙인 폴더를 주면 실제로 가득 찰 때까지 내보낸다(측정용). 없으면 남은 파일만 센다.
folder = os.environ.get("REPRO_DISK") or tempfile.mkdtemp(dir=".")
os.environ["EXPORT_DIR"] = folder
app = load().app
base = serve(app.server())
results = [call(base, "POST", "/api/exports/2026-11") for _ in range(int(os.environ.get("REPRO_COUNT", "12")))]
entries = call(base, "GET", "/api/entries/2026-11")
left = [name for name in os.listdir(folder) if name.endswith(".csv")]
size = sum(os.path.getsize(os.path.join(folder, name)) for name in left)
failed = [n for n, item in enumerate(results) if item["status"] >= 500]
if not failed and any(item["json"]["rows"] != 4000 or item["json"]["csv"].count("\n") != 4001 for item in results):
    raise SystemExit(2)
finish(bool(left) or bool(failed), total=len(results), failures=len(failed), first_failure=failed[0] + 1 if failed else None,
       errors=sorted(set(app.errors)), files_left=len(left), bytes_left=size, p50_ms=p50(results), entries_status=entries["status"])
