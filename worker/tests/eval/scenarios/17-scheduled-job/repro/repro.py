from lib import call, finish, load, p50, serve

app = load().app
base = serve(app.server())
november = [call(base, "POST", "/jobs/settlement", {"date": f"2026-11-{day:02d}"}) for day in range(25, 31)]
december = [call(base, "POST", "/jobs/settlement", {"date": f"2026-12-{day:02d}"}) for day in (1, 2, 31)]
if any(item["status"] != 200 for item in november):
    raise SystemExit(2)
failed = [item for item in december if item["status"] >= 500]
wrong = [item for item in december if item["status"] == 200 and item["json"] != {"가람": 16560, "누리": 24840}]
finish(bool(failed or wrong), november_failures=0, total=len(december), failures=len(failed), errors=sorted(set(app.errors)), p50_ms=p50(december))
