from httpkit import HttpError
from store import pool


def create(room_id, slot):
    conn = pool.acquire()
    try:
        room = conn.execute("SELECT open FROM rooms WHERE id = ?", (room_id,)).fetchone()
        if room is None or not room["open"]:
            raise HttpError(409, "room is closed")
        cursor = conn.execute("INSERT OR IGNORE INTO bookings (room_id, slot) VALUES (?, ?)", (room_id, slot))
        conn.commit()
    finally:
        pool.release(conn)
    return {"id": cursor.lastrowid, "room_id": room_id, "slot": slot}
