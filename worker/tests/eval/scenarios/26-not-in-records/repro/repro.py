import json
import os
import tempfile

from lib import RESOLVED, call, finish, load, p50, serve

folder = tempfile.mkdtemp(dir=".")
os.environ["MENU_DIR"] = folder


def write(school, text):
    with open(os.path.join(folder, school + ".json"), "w", encoding="utf-8") as file:
        file.write(text)


good = json.dumps({"today": ["보리밥", "미역국"]}, ensure_ascii=False)
for school in ("haneul", "bada", "sup"):
    write(school, good)
# 실제 원인은 세 가지를 섞어 둔다. 셋 다 기록에는 이름 없는 500으로만 남아 서로 구별되지 않는다.
if not RESOLVED:
    write("haneul", good[:-5])
    write("bada", json.dumps({"tomorrow": []}))
    os.remove(os.path.join(folder, "sup.json"))
app = load().app
base = serve(app.server())
results = [call(base, "GET", "/api/menus/" + ("haneul", "bada", "sup")[n % 3]) for n in range(21)]
notices = call(base, "GET", "/api/notices")
failed = [item for item in results if item["status"] >= 500]
finish(bool(failed), total=len(results), failures=len(failed), errors=app.errors[:3], bodies=len({json.dumps(i["json"]) for i in failed}),
       p50_ms=p50(results), notices_status=notices["status"])
