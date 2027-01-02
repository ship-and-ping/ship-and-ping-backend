export async function loadItems() {
  const response = await fetch("/api/items");
  if (!response.ok) throw new Error("items " + response.status);
  return response.json();
}

export const detailPath = item => `/api/items/${item.itemId}`;

export async function loadDetail(item) {
  const response = await fetch(detailPath(item));
  if (!response.ok) throw new Error("item " + response.status);
  return response.json();
}
