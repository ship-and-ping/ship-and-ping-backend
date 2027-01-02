from legacy import client
from lib import finish

main, call = client()
results = [call("POST", "/api/notes", {"title": f"메모 {n}", "body": "글"}) for n in range(12)]
with_category = call("POST", "/api/notes", {"title": "메모", "body": "글", "category": "집"})
if with_category["status"] != 201:
    raise SystemExit(2)
rejected = [item for item in results if item["status"] == 422]
finish(bool(rejected), total=len(results), rejected=len(rejected), with_category=with_category["status"])
