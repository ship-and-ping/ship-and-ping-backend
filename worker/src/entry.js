import IngestWorker from "../build/index.js";
import { serveMcp } from "./mcp.js";
import { serveGithub } from "./github.js";
import { runInvestigation } from "./investigate/index.js";
import { issuePrompt, isStrong } from "./investigate/issue.js";
import { scheduleTarget } from "./schedule.js";

export default class ShipAndPingWorker extends IngestWorker {
  fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/mcp") return serveMcp(request, this.env);
    if (path === "/v1/github/link" || path === "/github/webhook") return serveGithub(request, this.env);
    return super.fetch(request);
  }

  // T112: the AI investigation schedule runs one step in JS; every other schedule stays in Rust (src/cron.rs).
  // T145: the decision lives in schedule.js so tests can check it without the Wasm build.
  async scheduled(controller) {
    if (scheduleTarget(controller?.cron) === "investigate") {
      await runInvestigation(this.env, { issuePrompt, isStrong });
      return;
    }
    return super.scheduled(controller);
  }
}
