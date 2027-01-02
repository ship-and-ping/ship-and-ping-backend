import { carts } from "./carts.js";
import { HttpError } from "./http-kit.js";
import { stockOfMany } from "./stock.js";

export async function getCart(id) {
  const cart = carts.find(item => item.id === id);
  if (!cart) throw new HttpError(404, "cart not found");
  const left = await stockOfMany(cart.lines.map(line => line.itemId));
  const lines = cart.lines.map(line => ({ ...line, left: left[line.itemId] }));
  return { id: cart.id, lines };
}
