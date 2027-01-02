import tracemalloc

from legacy import client
from lib import finish, p50

main, call = client()
warm = [call("GET", "/api/notes") for _ in range(50)]


def held():
    """main.py를 거쳐 잡혀 있는 메모리만 센다(시험 도구가 쓰는 메모리는 뺀다)."""
    mine = tracemalloc.Filter(True, "*/main.py", all_frames=True)
    return sum(item.size for item in tracemalloc.take_snapshot().filter_traces([mine]).statistics("filename"))


tracemalloc.start(8)
start = held()
for _ in range(150):
    call("GET", "/api/notes")
grown = held() - start
tracemalloc.stop()
last = [call("GET", "/api/notes") for _ in range(20)]
if any(item["status"] != 200 for item in warm + last):
    raise SystemExit(2)
# 요청 150번 뒤에도 남는 메모리가 요청 수를 따라 늘면 증상이다.
finish(grown > 30_000, grown_bytes=grown, first_p50_ms=p50(warm), last_p50_ms=p50(last))
