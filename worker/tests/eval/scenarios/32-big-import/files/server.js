import { pathToFileURL } from "node:url";
import { createApp } from "./http-kit.js";
import { importWords, saved } from "./importer.js";

export const app = createApp();

app.route("GET", "/api/words", () => ({ total: saved.length, first: saved.slice(0, 20) }));

app.route("POST", "/api/words/import", ({ body }) => importWords(body?.text));

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  app.server().listen(Number(process.env.PORT ?? 3000));
}
