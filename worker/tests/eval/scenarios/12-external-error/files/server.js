import { pathToFileURL } from "node:url";
import { createApp } from "./http-kit.js";
import { findProduct, listProducts } from "./products.js";
import { usdToKrw } from "./rates.js";

export const app = createApp();

app.route("GET", "/api/products", () => listProducts());

app.route("GET", "/api/products/:id/price", async ({ params }) => {
  const product = findProduct(Number(params.id));
  const rate = await usdToKrw();
  return { id: product.id, name: product.name, krw: Math.round(product.usd * rate) };
});

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  app.server().listen(Number(process.env.PORT ?? 3000));
}
