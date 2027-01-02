"""수집을 하지 않는 대역. 시나리오의 shipandping.py는 일부만 옮긴 글이라 불러올 수 없다."""
from contextlib import nullcontext


def start(**kwargs):
    pass


def stop():
    pass


external_call = nullcontext


class ShipAndPingMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        await self.app(scope, receive, send)
