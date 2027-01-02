// 다른 서버에 있는 DB를 흉내 낸다. 조회 하나마다 왕복 시간이 든다.
const ROUND_TRIP_MS = 4;
const orders = Array.from({ length: 200 }, (_, n) => ({ id: n + 1, buyer: 1 + n % 2, total: 9000 + n * 10 }));
const items = orders.flatMap(order => [1, 2, 3].map(n => ({ order_id: order.id, name: "반찬 " + n, count: n })));

export const stats = { queries: 0 };

async function query(run) {
  stats.queries += 1;
  await new Promise(resolve => setTimeout(resolve, ROUND_TRIP_MS));
  return run();
}

export const db = {
  ordersByBuyer: (buyer, limit) => query(() => orders.filter(row => row.buyer === buyer).slice(0, limit)),
  itemsByOrder: orderId => query(() => items.filter(row => row.order_id === orderId)),
  itemsByOrders: orderIds => query(() => items.filter(row => orderIds.includes(row.order_id))),
  orderById: id => query(() => orders.find(row => row.id === id)),
};
