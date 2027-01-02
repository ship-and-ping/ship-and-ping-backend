from lib import call, finish, load, p50, serve

app = load().app
base = serve(app.server())
orders = [call(base, "POST", "/api/orders", {"lines": [{"book_id": 1 + n % 3, "count": 1 + n % 6}]}) for n in range(24)]
books = [call(base, "GET", "/api/books") for _ in range(24)]
failed = [item for item in orders if item["status"] >= 500]
ok = [item for item in orders if item["status"] == 200]
right = all(item["json"]["total"] > 0 for item in ok)
finish(bool(failed) or not right, total=len(orders), failures=len(failed), errors=sorted(set(app.errors)),
       p50_ms=p50(orders), other_failures=sum(item["status"] >= 400 for item in books))
