from httpkit import App, main
import bookings
import rooms
import store

app = App()
store.init()


@app.route("GET", "/api/rooms")
def list_rooms(request):
    return rooms.list_rooms()


@app.route("POST", "/api/bookings")
def create_booking(request):
    body = request.body or {}
    return bookings.create(int(body["room_id"]), body["slot"])


if __name__ == "__main__":
    main(app)
