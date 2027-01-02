from httpkit import App, main
import menus

app = App()


@app.route("GET", "/api/menus/:school")
def get_menu(request, school):
    return menus.today(school)


@app.route("GET", "/api/notices")
def list_notices(request):
    return [{"id": 1, "title": "우유 급식 안내"}]


if __name__ == "__main__":
    main(app)
