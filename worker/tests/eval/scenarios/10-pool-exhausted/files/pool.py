import queue
import sqlite3


class PoolTimeoutError(Exception):
    pass


class ConnectionPool:
    def __init__(self, path, size=4, wait=2.0):
        self.wait = wait
        self.idle = queue.Queue()
        for _ in range(size):
            conn = sqlite3.connect(path, check_same_thread=False)
            conn.row_factory = sqlite3.Row
            self.idle.put(conn)

    def acquire(self):
        try:
            return self.idle.get(timeout=self.wait)
        except queue.Empty:
            raise PoolTimeoutError("no idle connection") from None

    def release(self, conn):
        conn.rollback()
        self.idle.put(conn)
