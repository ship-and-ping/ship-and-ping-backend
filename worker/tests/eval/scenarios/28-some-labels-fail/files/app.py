from httpkit import App, main
import labels
import members

app = App()


@app.route("GET", "/api/members")
def list_members(request):
    return [{"id": item["id"], "name": item["name"]} for item in members.MEMBERS]


@app.route("GET", "/api/members/:member_id/label")
def get_label(request, member_id):
    return {"label": labels.label(members.find(int(member_id)))}


if __name__ == "__main__":
    main(app)
