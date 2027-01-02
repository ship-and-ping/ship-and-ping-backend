from httpkit import App, HttpError, main
import catalog
import orders

app = App()


@app.route("GET", "/api/books")
def list_books(request):
    return catalog.list_books()


@app.route("POST", "/api/orders")
def create_order(request):
    lines = (request.body or {}).get("lines")
    if not lines:
        raise HttpError(400, "lines is required")
    return orders.create(lines)


@app.route("GET", "/api/orders/:order_id")
def get_order(request, order_id):
    return orders.find(int(order_id))


if __name__ == "__main__":
    main(app)
