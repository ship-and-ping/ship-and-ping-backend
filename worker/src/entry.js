import IngestWorker from "../build/index.js";
import { serveMcp } from "./mcp.js";
import { serveGithub } from "./github.js";
import { runInvestigation } from "./investigate/index.js";
import { issuePrompt, isStrong } from "./investigate/issue.js";
import { scheduleTarget } from "./schedule.js";
import { serveChat } from "./chat/index.js";
import { shapeToolData } from "./read-tools.js";

export default class ShipAndPingWorker extends IngestWorker {
  fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/mcp") return serveMcp(request, this.env);
    if (path === "/v1/github/link" || path === "/github/webhook") return serveGithub(request, this.env);
    // T199 AI 비서 대화(docs/adr/2026-12-27-ai-chat-stage-b.md 8.2). web/src를 부르는 함수는 여기서 넘겨 시험에서 바꿀 수 있게 한다.
    if (path === "/v1/chat/ask") {
      return serveChat(request, this.env, { isStrong, shapeToolData, waitUntil: promise => this.ctx?.waitUntil?.(promise) });
    }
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
