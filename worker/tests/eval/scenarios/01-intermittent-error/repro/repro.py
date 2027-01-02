from legacy import client
from lib import finish

main, call = client()
main.notes.append({"id": 6, "title": "제목만", "body": ""})
results = [call("GET", f"/api/notes/{1 + n % 6}") for n in range(24)]
failed = [item for item in results if item["status"] >= 500]
if any(item["status"] != 200 for n, item in enumerate(results) if n % 6 != 5):
    raise SystemExit(2)
finish(bool(failed), total=len(results), failures=len(failed), errors=sorted({item["error"] for item in failed}))
