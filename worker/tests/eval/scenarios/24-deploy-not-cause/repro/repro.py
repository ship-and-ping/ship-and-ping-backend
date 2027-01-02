import os
import time

from lib import RESOLVED, call, finish, load, p50, serve, stub

slow = {"on": False}


def geocode(path):
    time.sleep(1.8 if slow["on"] else 0.045)
    return 200, {"lat": 37.5, "lng": 127.0}


os.environ["GEOCODE_API_URL"] = stub(geocode)
app = load().app
base = serve(app.server())
usual = [call(base, "GET", f"/api/places/{1 + n % 2}/location") for n in range(8)]
slow["on"] = not RESOLVED  # 바깥 서비스가 회복된 상태가 --resolved다
during = [call(base, "GET", f"/api/places/{1 + n % 2}/location") for n in range(5)]
about = [call(base, "GET", "/api/about") for _ in range(5)]
finish(p50(during) > p50(usual) * 5 + 200, total=len(during), failures=sum(i["status"] != 200 for i in during), usual_p50_ms=p50(usual),
       p50_ms=p50(during), about_p50_ms=p50(about))
