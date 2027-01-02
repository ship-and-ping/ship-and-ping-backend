import os
import sqlite3
import threading
from pathlib import Path

_local = threading.local()


def connect():
    if not hasattr(_local, "conn"):
        _local.conn = sqlite3.connect(os.environ.get("PARCEL_DB", "parcels.db"))
        _local.conn.row_factory = sqlite3.Row
    return _local.conn


def init():
    connect().executescript(Path(__file__).with_name("schema.sql").read_text(encoding="utf-8"))
