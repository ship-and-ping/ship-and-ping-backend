import { db } from "./db.js";

const PAGE_SIZE = 60;

export async function listOrders(buyer) {
  const orders = await db.ordersByBuyer(buyer, PAGE_SIZE);
  const items = await db.itemsByOrders(orders.map(order => order.id));
  const counts = new Map();
  for (const item of items) counts.set(item.order_id, (counts.get(item.order_id) ?? 0) + item.count);
  return orders.map(order => ({ ...order, itemCount: counts.get(order.id) ?? 0 }));
}
