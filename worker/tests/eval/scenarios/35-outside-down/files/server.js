import { pathToFileURL } from "node:url";
import { createApp } from "./http-kit.js";
import { beaches, findBeach } from "./beaches.js";
import { guide } from "./guide.js";
import { tideOf } from "./tide.js";

export const app = createApp();

app.route("GET", "/api/beaches", () => beaches);

app.route("GET", "/api/beaches/:id/tide", async ({ params }) => {
  const beach = findBeach(Number(params.id));
  return { ...beach, ...(await tideOf(beach.code)) };
});

app.route("GET", "/api/guide", () => guide);

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  app.server().listen(Number(process.env.PORT ?? 3000));
}
