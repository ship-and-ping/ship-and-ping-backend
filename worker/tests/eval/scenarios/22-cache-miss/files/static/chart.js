export async function loadPrices(item, days) {
  const url = `/api/prices?item=${encodeURIComponent(item)}&days=${days}&ts=${Date.now()}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error("prices " + response.status);
  return response.json();
}
