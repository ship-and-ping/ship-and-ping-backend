import os

from pool import ConnectionPool

pool = ConnectionPool(os.environ.get("ROOM_DB", "rooms.db"))


def init():
    conn = pool.acquire()
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS rooms (id INTEGER PRIMARY KEY, name TEXT, open INTEGER);
        CREATE TABLE IF NOT EXISTS bookings (id INTEGER PRIMARY KEY, room_id INTEGER, slot TEXT, UNIQUE (room_id, slot));
        INSERT OR IGNORE INTO rooms VALUES (1, '창가', 1), (2, '큰방', 1), (3, '조용한방', 0);
        """
    )
    conn.commit()
    pool.release(conn)
