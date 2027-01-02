import { pathToFileURL } from "node:url";
import { arrivals } from "./arrivals.js";
import { createApp } from "./http-kit.js";

export const app = createApp();

app.route("GET", "/api/stations/:station/arrivals", ({ params }) => arrivals(params.station));

app.route("GET", "/api/stations", () => [{ id: "north", name: "북쪽 역" }, { id: "south", name: "남쪽 역" }]);

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  app.server().listen(Number(process.env.PORT ?? 3000));
}
