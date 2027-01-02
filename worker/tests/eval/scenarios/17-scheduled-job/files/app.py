from datetime import date

from httpkit import App, main
import settlement

app = App()


@app.route("POST", "/jobs/settlement")
def run_settlement(request):
    body = request.body or {}
    today = date.fromisoformat(body["date"]) if body.get("date") else date.today()
    return settlement.run(today)


@app.route("POST", "/jobs/cleanup")
def run_cleanup(request):
    return {"removed": 0}


if __name__ == "__main__":
    main(app)
