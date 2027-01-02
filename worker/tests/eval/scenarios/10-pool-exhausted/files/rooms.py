from store import pool


def list_rooms():
    conn = pool.acquire()
    try:
        return [dict(row) for row in conn.execute("SELECT id, name, open FROM rooms ORDER BY id")]
    finally:
        pool.release(conn)
