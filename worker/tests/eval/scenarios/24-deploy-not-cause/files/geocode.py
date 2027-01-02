import json
import os
import urllib.parse
import urllib.request

from httpkit import HttpError

GEOCODE_API_URL = os.environ.get("GEOCODE_API_URL", "http://127.0.0.1:4300")


def locate(address):
    url = GEOCODE_API_URL + "/search?q=" + urllib.parse.quote(address)
    try:
        with urllib.request.urlopen(url, timeout=8) as response:
            point = json.load(response)
    except (OSError, ValueError):
        raise HttpError(502, "geocode service unavailable")
    return {"lat": point["lat"], "lng": point["lng"]}
