from datetime import datetime, timezone

from httpkit import App, HttpError, main
import db
import parcels

app = App()


@app.route("GET", "/api/parcels/search")
def search_parcels(request):
    phone = request.query.get("phone", "")
    if not phone:
        raise HttpError(400, "phone is required")
    return parcels.search_by_phone(phone)


@app.route("GET", "/api/parcels/:parcel_id")
def get_parcel(request, parcel_id):
    return parcels.find(int(parcel_id))


@app.route("POST", "/api/parcels")
def add_parcel(request):
    body = request.body or {}
    return parcels.add(body["phone"], body["address"], datetime.now(timezone.utc).isoformat())


if __name__ == "__main__":
    db.init()
    main(app)
