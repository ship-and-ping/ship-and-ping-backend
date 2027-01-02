from httpkit import App, main
import refunds

app = App()


@app.route("POST", "/api/refunds/quote")
def quote_refund(request):
    body = request.body or {}
    return refunds.refund(int(body["amount"]), int(body["days"]))


@app.route("GET", "/api/courses")
def list_courses(request):
    return [{"id": 1, "title": "수채화 첫걸음", "price": 90000}]


if __name__ == "__main__":
    main(app)
