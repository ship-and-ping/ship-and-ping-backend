"""표준 라이브러리만 쓰는 작은 웹 틀. 경로 등록, JSON 응답, 예외를 500으로 바꾸는 일만 한다."""
import json
import re
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit


class HttpError(Exception):
    def __init__(self, status, detail):
        super().__init__(detail)
        self.status = status
        self.detail = detail


class Request:
    def __init__(self, method, path, query, body):
        self.method = method
        self.path = path
        self.query = query
        self.body = body


class App:
    def __init__(self):
        self.routes = []
        self.errors = []

    def route(self, method, pattern):
        regex = re.compile("^" + re.sub(r":(\w+)", r"(?P<\1>[^/]+)", pattern) + "$")

        def register(handler):
            self.routes.append((method, regex, handler))
            return handler

        return register

    def handle(self, method, target, body=None):
        parts = urlsplit(target)
        query = {key: values[0] for key, values in parse_qs(parts.query).items()}
        for route_method, regex, handler in self.routes:
            match = regex.match(parts.path)
            if route_method != method or not match:
                continue
            try:
                return 200, handler(Request(method, parts.path, query, body), **match.groupdict())
            except HttpError as error:
                return error.status, {"detail": error.detail}
            except Exception as error:
                self.errors.append(type(error).__name__)
                return 500, {"detail": "internal error"}
        return 404, {"detail": "not found"}

    def server(self, port=0):
        app = self

        class Handler(BaseHTTPRequestHandler):
            def reply(self):
                size = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(size)) if size else None
                status, payload = app.handle(self.command, self.path, body)
                data = json.dumps(payload, ensure_ascii=False).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            do_GET = do_POST = do_PUT = do_DELETE = reply

            def log_message(self, *args):
                pass

        return ThreadingHTTPServer(("127.0.0.1", port), Handler)


def main(app):
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    app.server(port).serve_forever()
