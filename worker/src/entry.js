import IngestWorker from "../build/index.js";
import { serveMcp } from "./mcp.js";
import { serveGithub } from "./github.js";
import { INVESTIGATE_CRON, runInvestigation } from "./investigate/index.js";
import { issuePrompt, isStrong } from "./investigate/issue.js";

export default class ShipAndPingWorker extends IngestWorker {
  fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/mcp") return serveMcp(request, this.env);
    if (path === "/v1/github/link" || path === "/github/webhook") return serveGithub(request, this.env);
    return super.fetch(request);
  }

  // T112: the AI investigation schedule runs one step in JS; every other schedule stays in Rust (src/cron.rs).
  async scheduled(controller) {
    if (controller?.cron === INVESTIGATE_CRON) {
      await runInvestigation(this.env, { issuePrompt, isStrong });
      return;
    }
    return super.scheduled(controller);
  }
}
