import { carts } from "./carts.js";
import { HttpError } from "./http-kit.js";
import { stockOf } from "./stock.js";

export async function getCart(id) {
  const cart = carts.find(item => item.id === id);
  if (!cart) throw new HttpError(404, "cart not found");
  const lines = [];
  for (const line of cart.lines) {
    lines.push({ ...line, left: await stockOf(line.itemId) });
  }
  return { id: cart.id, lines };
}
