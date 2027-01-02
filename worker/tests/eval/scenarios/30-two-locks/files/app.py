from httpkit import App, main
import wallets

app = App()


@app.route("GET", "/api/wallets/:wallet_id")
def get_wallet(request, wallet_id):
    return wallets.WALLETS[int(wallet_id)]


@app.route("POST", "/api/gifts")
def send_gift(request):
    body = request.body or {}
    return wallets.send(int(body["from"]), int(body["to"]), int(body["points"]))


if __name__ == "__main__":
    main(app)
