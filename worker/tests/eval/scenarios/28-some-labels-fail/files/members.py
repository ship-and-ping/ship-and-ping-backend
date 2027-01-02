from httpkit import HttpError

NAMES = ["도라지", "민들레", "수국", "작약", "들국화", "봄이🌷", "라일락", "모란"]
MEMBERS = [{"id": n + 1, "name": NAMES[n % len(NAMES)], "seat": n + 1} for n in range(40)]


def find(member_id):
    for item in MEMBERS:
        if item["id"] == member_id:
            return item
    raise HttpError(404, "member not found")
