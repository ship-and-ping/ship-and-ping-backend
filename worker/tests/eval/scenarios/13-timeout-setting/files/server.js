import { pathToFileURL } from "node:url";
import { createApp } from "./http-kit.js";
import { approve } from "./payment.js";

export const app = createApp();

app.route("GET", "/api/flowers", () => [{ id: 1, name: "튤립", price: 3000 }]);

app.route("POST", "/api/payments", async ({ body }) => {
  const result = await approve(body.orderId, body.amount);
  return { orderId: body.orderId, approved: result.approved };
});

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  app.server().listen(Number(process.env.PORT ?? 3000));
}
