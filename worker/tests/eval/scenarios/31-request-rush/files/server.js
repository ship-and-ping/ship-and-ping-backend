import { pathToFileURL } from "node:url";
import { createApp } from "./http-kit.js";
import { planRoute } from "./route.js";
import { stops } from "./stops.js";

export const app = createApp();

app.route("GET", "/api/stops", () => stops.map(({ id, name }) => ({ id, name })));

app.route("GET", "/api/routes/:from/:to", ({ params }) => planRoute(Number(params.from), Number(params.to)));

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  app.server().listen(Number(process.env.PORT ?? 3000));
}
