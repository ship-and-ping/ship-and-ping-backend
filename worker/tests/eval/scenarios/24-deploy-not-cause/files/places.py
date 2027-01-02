from httpkit import HttpError

PLACES = {
    1: {"id": 1, "name": "골목 국수", "address": "시험시 가로 1"},
    2: {"id": 2, "name": "언덕 빵집", "address": "시험시 나로 22"},
}


def find(place_id):
    if place_id not in PLACES:
        raise HttpError(404, "place not found")
    return PLACES[place_id]
