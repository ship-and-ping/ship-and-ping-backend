import { pathToFileURL } from "node:url";
import { createApp } from "./http-kit.js";
import { listCoupons } from "./coupons.js";
import { nearbyStores } from "./stores.js";

export const app = createApp();

app.route("GET", "/api/coupons", () => listCoupons());

app.route("GET", "/api/stores/nearby", ({ query }) => nearbyStores(query.get("from") ?? "station"));

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  app.server().listen(Number(process.env.PORT ?? 3000));
}
