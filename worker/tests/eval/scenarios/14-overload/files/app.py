from httpkit import App, main
import pattern

app = App()


@app.route("GET", "/api/patterns/:seed")
def get_pattern(request, seed):
    return {"seed": int(seed), "rows": pattern.render(int(seed))}


@app.route("GET", "/api/health")
def health(request):
    return {"ok": True}


if __name__ == "__main__":
    main(app)
