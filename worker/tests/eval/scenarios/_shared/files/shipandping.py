# 발췌(eval 잡음용): python-memo-sample 253e4f8의 shipandping.py 120~210행만 옮겼다.
# 수집 주소·키 읽기 부분은 넣지 않았다. 결함과 관계없는 모니터링 미들웨어다.
def _error_class(exc):
    name = type(exc).__name__
    return name if name.endswith(("Error", "Exception", "Fault")) else None


class ShipAndPingMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not _KEY:
            return await self.app(scope, receive, send)

        start = time.monotonic()
        token = object()
        state = {"done": False, "status": 0, "acc": [0.0], "stream": False}
        loop = asyncio.get_running_loop()

        def record(error_kind=None, error_message=None):
            if state["done"]:
                return
            state["done"] = True
            status = state["status"]
            rec = {
                "type": "request",
                "route": _route_pattern(scope),
                "method": scope.get("method", ""),
                "status": status,
                "duration_ms": int((time.monotonic() - start) * 1000),
                "timeout_ms": TIMEOUT_MS,
                "ts": _iso(),
            }
            ext = int(state["acc"][0])
            if ext:
                rec["external_ms"] = min(ext, 600000)
            if error_kind is None:
                if status >= 500:
                    error_kind = f"http_{status}"
                elif status == 422:
                    error_kind = "validation"
            if error_kind:
                rec["error_kind"] = error_kind
            if error_message:
                rec["error_message"] = error_message
            _add_record(rec)

        def untrack():
            with _in_flight_lock:
                _in_flight.pop(token, None)

        with _in_flight_lock:
            _in_flight[token] = (start, lambda: record("aborted"))
        timer = loop.call_later(TIMEOUT_MS / 1000, lambda: record("timeout"))
        ctx_token = _external_ms.set(state["acc"])

        async def wrapped_receive():
            msg = await receive()
            if msg["type"] == "http.disconnect":
                record("aborted")
            return msg

        async def wrapped_send(msg):
            if msg["type"] == "http.response.start":
                state["status"] = msg["status"]
                for k, v in msg.get("headers", []):
                    if k.lower() == b"content-type" and v.lower().startswith(b"text/event-stream"):
                        state["stream"] = True
                        untrack()
            await send(msg)
            if msg["type"] == "http.response.body" and not msg.get("more_body", False):
                record()

        try:
            await self.app(scope, wrapped_receive, wrapped_send)
        except asyncio.CancelledError:
            record("aborted")
            raise
        except Exception as exc:
            if not state["status"]:
                state["status"] = 500
            record("http_500", _error_class(exc))
            raise
        finally:
            timer.cancel()
            _external_ms.reset(ctx_token)
            untrack()
            if not state["done"]:  # 본문 없이 끝난 경우
                record()
