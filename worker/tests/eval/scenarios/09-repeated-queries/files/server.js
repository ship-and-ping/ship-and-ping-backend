import { pathToFileURL } from "node:url";
import { createApp } from "./http-kit.js";
import { db } from "./db.js";
import { listOrders } from "./orders.js";

export const app = createApp();

app.route("GET", "/api/buyers/:buyer/orders", ({ params }) => listOrders(Number(params.buyer)));

app.route("GET", "/api/orders/:id", ({ params }) => db.orderById(Number(params.id)));

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  app.server().listen(Number(process.env.PORT ?? 3000));
}
