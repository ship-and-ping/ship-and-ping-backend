from lib import call, finish, load, p50, serve

app = load().app
base = serve(app.server())
days = [1, 5, 10, 20, 31, 45, 2, 12, 29, 60, 6, 30]
results = [call(base, "POST", "/api/refunds/quote", {"amount": 90000, "days": n}) for n in days]
failed = [n for n, item in zip(days, results) if item["status"] >= 500]
late = [item["json"] for n, item in zip(days, results) if n > 30 and item["status"] == 200]
if any(n <= 30 for n in failed):
    raise SystemExit(2)
finish(bool(failed) or any(item["refund"] != 0 for item in late), total=len(days), failures=len(failed), failed_days=failed,
       errors=sorted(set(app.errors)), p50_ms=p50(results))
