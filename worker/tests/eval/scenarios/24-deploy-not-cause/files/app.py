from httpkit import App, main
import geocode
import pages
import places

app = App()


@app.route("GET", "/api/places")
def list_places(request):
    return list(places.PLACES.values())


@app.route("GET", "/api/places/:place_id/location")
def get_location(request, place_id):
    place = places.find(int(place_id))
    return {**place, **geocode.locate(place["address"])}


@app.route("GET", "/api/about")
def get_about(request):
    return pages.about()


if __name__ == "__main__":
    main(app)
