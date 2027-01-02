from httpkit import App, main
import cache
import prices

app = App()


@app.route("GET", "/api/prices")
def get_prices(request):
    item = request.query.get("item", "배추")
    days = int(request.query.get("days", 7))
    key = cache.cache_key(request.path, request.query)
    return cache.get_or_make(key, lambda: prices.average(item, days))


@app.route("GET", "/api/items")
def list_items(request):
    return prices.ITEMS


if __name__ == "__main__":
    main(app)
