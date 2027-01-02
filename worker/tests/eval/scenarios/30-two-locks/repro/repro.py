from concurrent.futures import ThreadPoolExecutor

from lib import call, finish, load, p50, serve

app = load().app
base = serve(app.server())
alone = call(base, "POST", "/api/gifts", {"from": 3, "to": 4, "points": 10})
if alone["status"] != 200:
    raise SystemExit(2)
results = []
# 두 사람이 서로에게 같은 때 보내는 일을 세 번 한다.
for _ in range(3):
    with ThreadPoolExecutor(2) as workers:
        results += workers.map(lambda pair: call(base, "POST", "/api/gifts", {"from": pair[0], "to": pair[1], "points": 10}), [(1, 2), (2, 1)])
reads = [call(base, "GET", "/api/wallets/3") for _ in range(5)]
total = sum(call(base, "GET", f"/api/wallets/{n}")["json"]["points"] for n in range(1, 5))
if total != 40000:
    raise SystemExit(2)
failed = [item for item in results if item["status"] >= 500]
finish(bool(failed), total=len(results), failures=len(failed), errors=sorted(set(app.errors)), alone_ms=round(alone["ms"]),
       p50_ms=p50(results), read_p50_ms=p50(reads))
