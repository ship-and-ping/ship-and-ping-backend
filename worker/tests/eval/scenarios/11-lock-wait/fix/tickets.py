import os
import sqlite3

from httpkit import HttpError
import notify

DB_PATH = os.environ.get("TICKET_DB", "tickets.db")


def connect():
    conn = sqlite3.connect(DB_PATH, timeout=2.0, isolation_level=None)
    conn.row_factory = sqlite3.Row
    return conn


def init():
    conn = connect()
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS shows (id INTEGER PRIMARY KEY, title TEXT, seats_left INTEGER);
        CREATE TABLE IF NOT EXISTS tickets (id INTEGER PRIMARY KEY, show_id INTEGER, buyer TEXT);
        INSERT OR IGNORE INTO shows VALUES (1, '봄 공연', 500), (2, '여름 공연', 500);
        """
    )
    conn.close()


def list_shows():
    conn = connect()
    try:
        return [dict(row) for row in conn.execute("SELECT * FROM shows ORDER BY id")]
    finally:
        conn.close()


def buy(show_id, buyer):
    conn = connect()
    try:
        conn.execute("BEGIN IMMEDIATE")
        show = conn.execute("SELECT seats_left FROM shows WHERE id = ?", (show_id,)).fetchone()
        if show is None or show["seats_left"] < 1:
            conn.execute("ROLLBACK")
            raise HttpError(409, "sold out")
        conn.execute("UPDATE shows SET seats_left = seats_left - 1 WHERE id = ?", (show_id,))
        cursor = conn.execute("INSERT INTO tickets (show_id, buyer) VALUES (?, ?)", (show_id, buyer))
        conn.execute("COMMIT")
        notify.ticket_bought(show_id, cursor.lastrowid)
        return {"id": cursor.lastrowid, "show_id": show_id}
    finally:
        conn.close()
