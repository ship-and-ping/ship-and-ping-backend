from lib import call, finish, load, p50, serve

app = load().app
base = serve(app.server())
results = [call(base, "GET", f"/api/members/{n}/label") for n in range(1, 41)]
plain = bytes.fromhex(results[0]["json"]["label"]).decode("cp949")
if not plain.startswith("도라지 님 / 1번 자리"):
    raise SystemExit(2)
failed = [item for item in results if item["status"] >= 500]
finish(bool(failed), total=len(results), failures=len(failed), errors=sorted(set(app.errors)), p50_ms=p50(results))
