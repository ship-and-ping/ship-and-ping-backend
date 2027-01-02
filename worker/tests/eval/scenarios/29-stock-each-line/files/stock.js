const STOCK_API_URL = process.env.STOCK_API_URL ?? "http://127.0.0.1:4400";

async function ask(ids) {
  const response = await fetch(STOCK_API_URL + "/stock?ids=" + ids.join(","));
  return response.json();
}

export async function stockOf(id) {
  return (await ask([id]))[id];
}

export function stockOfMany(ids) {
  return ask(ids);
}
