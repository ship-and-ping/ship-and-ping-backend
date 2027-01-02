from httpkit import App, main
import tickets

app = App()
tickets.init()


@app.route("GET", "/api/shows")
def list_shows(request):
    return tickets.list_shows()


@app.route("POST", "/api/tickets")
def buy_ticket(request):
    body = request.body or {}
    return tickets.buy(int(body["show_id"]), body["buyer"])


if __name__ == "__main__":
    main(app)
