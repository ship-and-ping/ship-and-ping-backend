import { startPayment } from "../../../lib/payment.js";

export async function POST(request) {
  const { itemId, amount } = await request.json();
  if (!itemId || !amount) return Response.json({ detail: "itemId and amount are required" }, { status: 400 });
  const payment = await startPayment(itemId, amount);
  return Response.json({ itemId, paymentId: payment.id });
}
