"""기존 메모 앱 시나리오(01~05)를 패키지 설치 없이 부르기 위한 대역. FastAPI 전체가 아니라 그 앱이 쓰는 부분만 있다."""
import inspect
import re


class HTTPException(Exception):
    def __init__(self, status_code, detail=None):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


class Response:
    def __init__(self):
        self.headers = {}


class Depends:
    def __init__(self, dependency):
        self.dependency = dependency


class _Router:
    def __init__(self):
        self.dependencies = []


class FastAPI:
    def __init__(self, title="", lifespan=None):
        self.router = _Router()
        self.routes = []

    def add_middleware(self, *args, **kwargs):
        pass

    def _add(self, method, path, status_code=200, response_class=None):
        regex = re.compile("^" + re.sub(r"\{(\w+)\}", r"(?P<\1>[^/]+)", path) + "$")

        def register(handler):
            self.routes.append((method, regex, status_code, handler))
            return handler

        return register

    def get(self, path, **options):
        return self._add("GET", path, **options)

    def post(self, path, **options):
        return self._add("POST", path, **options)

    def call(self, method, path, body=None):
        for route_method, regex, status, handler in self.routes:
            match = regex.match(path)
            if route_method != method or not match:
                continue
            response = Response()
            for item in self.router.dependencies:
                item.dependency(response)
            values = {}
            for name, parameter in inspect.signature(handler).parameters.items():
                if name in match.groupdict():
                    values[name] = parameter.annotation(match[name])
                else:
                    try:
                        values[name] = parameter.annotation(**(body or {}))
                    except TypeError as error:
                        return 422, {"detail": str(error)}
            try:
                return status, handler(**values)
            except HTTPException as error:
                return error.status_code, {"detail": error.detail}
        return 404, {"detail": "Not Found"}
