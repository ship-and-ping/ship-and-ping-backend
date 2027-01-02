import os
from urllib.parse import quote

from lib import call, finish, load, p50, serve

os.environ["TRADE_ROWS"] = os.environ.get("REPRO_ROWS", "400000")
app = load().app
prices = load("prices")
base = serve(app.server())
made = []
average = prices.average
prices.average = lambda *args: (made.append(args), average(*args))[1]
items = [quote(name) for name in prices.ITEMS[:2]]
first = [call(base, "GET", f"/api/prices?item={name}&days=7&ts=1") for name in items]
again = [call(base, "GET", f"/api/prices?item={items[n % 2]}&days=7&ts={100 + n}") for n in range(12)]
other = call(base, "GET", f"/api/prices?item={items[0]}&days=30&ts=5")
if any(item["status"] != 200 for item in first + again) or other["json"]["days"] != 30:
    raise SystemExit(2)
finish(len(made) > 3, total=len(again), computed=len(made), p50_ms=p50(again), first_ms=p50(first), rows=int(os.environ["TRADE_ROWS"]))
