import { pathToFileURL } from "node:url";
import { createApp } from "./http-kit.js";
import { listWalks } from "./walks.js";

export const app = createApp();

app.route("GET", "/api/walks", () => listWalks());

app.route("GET", "/api/tips", () => [{ id: 1, text: "물을 챙기세요" }]);

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  app.server().listen(Number(process.env.PORT ?? 3000));
}
