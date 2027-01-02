export async function startPayment(itemId, amount) {
  const url = new URL("/v1/payments", process.env.PAYMENT_SERVICE_URL);
  const response = await fetch(url, { method: "POST", body: JSON.stringify({ itemId, amount }) });
  if (!response.ok) throw new Error("payment service returned " + response.status);
  return response.json();
}
