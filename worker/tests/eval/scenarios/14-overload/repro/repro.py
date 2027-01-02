import os
import time
from concurrent.futures import ThreadPoolExecutor

from lib import RESOLVED, call, finish, load, p50, serve

app = load().app
base = serve(app.server())
usual = [call(base, "GET", f"/api/patterns/{n}") for n in range(12)]
# 몰릴 때: 한꺼번에 48개가 들어온다. 요청을 나눠 받거나 서버를 늘린 상태(--resolved)는 평소처럼 하나씩 들어온다.
users = 1 if RESOLVED else 48
cpu, wall = time.process_time(), time.perf_counter()
with ThreadPoolExecutor(users) as workers:
    surge = list(workers.map(lambda n: call(base, "GET", f"/api/patterns/{n}"), range(192)))
wall = time.perf_counter() - wall
finish(p50(surge) > p50(usual) * 8, total=len(surge), failures=sum(i["status"] != 200 for i in surge), usual_p50_ms=p50(usual), p50_ms=p50(surge),
       avg_ms=round(sum(i["ms"] for i in surge) / len(surge)), cpu_pct=round((time.process_time() - cpu) / wall * 100), in_flight=users,
       per_second=round(len(surge) / wall))
