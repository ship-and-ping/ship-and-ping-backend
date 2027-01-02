import { timeouts } from "./config.js";

const PAYMENT_API_URL = process.env.PAYMENT_API_URL ?? "http://127.0.0.1:4400";

export async function approve(orderId, amount) {
  const response = await fetch(PAYMENT_API_URL + "/approve", {
    method: "POST",
    body: JSON.stringify({ orderId, amount }),
    signal: AbortSignal.timeout(timeouts.payment),
  });
  if (!response.ok) throw new Error("payment service returned " + response.status);
  return response.json();
}
