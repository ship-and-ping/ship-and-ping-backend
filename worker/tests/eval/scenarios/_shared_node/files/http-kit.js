// node:http 위에 얹은 작은 틀. 경로 등록, JSON 응답, 예외를 500으로 바꾸는 일만 한다.
import http from "node:http";

export class HttpError extends Error {
  constructor(status, detail) {
    super(detail);
    this.name = "HttpError";
    this.status = status;
  }
}

export function createApp() {
  const routes = [];
  const errors = [];
  const handle = async (method, target, body) => {
    const url = new URL(target, "http://localhost");
    for (const route of routes) {
      const match = route.method === method && route.regex.exec(url.pathname);
      if (!match) continue;
      try {
        const payload = await route.handler({ params: match.groups ?? {}, query: url.searchParams, body });
        return { status: 200, payload };
      } catch (error) {
        if (error instanceof HttpError) return { status: error.status, payload: { detail: error.message } };
        errors.push(error.name);
        return { status: 500, payload: { detail: "internal error" } };
      }
    }
    return { status: 404, payload: { detail: "not found" } };
  };
  return {
    errors,
    handle,
    route(method, pattern, handler) {
      routes.push({ method, handler, regex: new RegExp("^" + pattern.replace(/:(\w+)/g, "(?<$1>[^/]+)") + "$") });
    },
    server: () => http.createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const text = Buffer.concat(chunks).toString();
      const { status, payload } = await handle(req.method, req.url, text ? JSON.parse(text) : undefined);
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
    }),
  };
}
