import { pathToFileURL } from "node:url";
import { getCart } from "./cart.js";
import { createApp } from "./http-kit.js";
import { stockOf } from "./stock.js";

export const app = createApp();

app.route("GET", "/api/carts/:id", ({ params }) => getCart(Number(params.id)));

app.route("GET", "/api/items/:id/stock", async ({ params }) => ({ id: Number(params.id), left: await stockOf(Number(params.id)) }));

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  app.server().listen(Number(process.env.PORT ?? 3000));
}
