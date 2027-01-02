from db import connect
from httpkit import HttpError


def normalize_phone(value):
    return "".join(ch for ch in value if ch.isdigit())


def search_by_phone(phone, limit=20):
    rows = connect().execute(
        "SELECT id, address, status, created_at FROM parcels"
        " WHERE replace(replace(receiver_phone, '-', ''), ' ', '') = ?"
        " ORDER BY id DESC LIMIT ?",
        (normalize_phone(phone), limit),
    )
    return [dict(row) for row in rows]


def find(parcel_id):
    row = connect().execute("SELECT * FROM parcels WHERE id = ?", (parcel_id,)).fetchone()
    if row is None:
        raise HttpError(404, "parcel not found")
    return dict(row)


def add(phone, address, now):
    conn = connect()
    with conn:
        cursor = conn.execute(
            "INSERT INTO parcels (receiver_phone, address, status, created_at) VALUES (?, ?, 'ready', ?)",
            (normalize_phone(phone), address, now),
        )
    return find(cursor.lastrowid)
