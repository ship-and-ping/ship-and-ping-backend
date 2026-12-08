import IngestWorker from "../build/index.js";
import { serveMcp } from "./mcp.js";
import { serveGithub } from "./github.js";

export default class ShipAndPingWorker extends IngestWorker {
  fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/mcp") return serveMcp(request, this.env);
    if (path === "/v1/github/link" || path === "/github/webhook") return serveGithub(request, this.env);
    return super.fetch(request);
  }
}
