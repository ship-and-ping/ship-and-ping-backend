import { db } from "./db.js";

const PAGE_SIZE = 60;

export async function listOrders(buyer) {
  const orders = await db.ordersByBuyer(buyer, PAGE_SIZE);
  const result = [];
  for (const order of orders) {
    const items = await db.itemsByOrder(order.id);
    result.push({ ...order, itemCount: items.reduce((sum, item) => sum + item.count, 0) });
  }
  return result;
}
