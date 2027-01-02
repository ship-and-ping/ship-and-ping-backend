import time

_items = {}
TTL_SECONDS = 300


def cache_key(path, query):
    return path + "?" + "&".join(f"{name}={value}" for name, value in sorted(query.items()) if name != "ts")


def get_or_make(key, make):
    now = time.monotonic()
    hit = _items.get(key)
    if hit and hit[0] > now:
        return hit[1]
    value = make()
    _items[key] = (now + TTL_SECONDS, value)
    return value
